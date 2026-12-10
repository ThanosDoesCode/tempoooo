-- Community V2 Phase 3A: only explicitly admitted, new normalized workout lifecycles.
-- No backfill, Run/Ride hooks, client publisher, or changes to source RLS/grants.
CREATE TABLE private.community_workout_lifecycles (
  workout_session_id uuid PRIMARY KEY REFERENCES public.bulk_training_sessions(id)
    ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  owner_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  start_observed_at timestamptz NOT NULL CHECK (isfinite(start_observed_at)),
  completion_observed_at timestamptz CHECK (isfinite(completion_observed_at)),
  retracted_at timestamptz CHECK (isfinite(retracted_at))
);
CREATE TABLE private.community_workout_receipts (
  workout_session_id uuid NOT NULL REFERENCES private.community_workout_lifecycles(workout_session_id) ON DELETE CASCADE,
  viewer_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  relationship_id uuid NOT NULL REFERENCES public.community_relationships(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  PRIMARY KEY (workout_session_id, viewer_user_id)
);
REVOKE ALL ON private.community_workout_lifecycles, private.community_workout_receipts
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON private.community_workout_lifecycles, private.community_workout_receipts TO service_role;
ALTER TABLE private.community_workout_lifecycles ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.community_workout_receipts ENABLE ROW LEVEL SECURITY;

-- Reverse lookup for a viewer's authorized sessions; PK serves known-event checks.
CREATE INDEX community_workout_receipts_viewer_idx
  ON private.community_workout_receipts(viewer_user_id, workout_session_id);
CREATE INDEX community_workout_receipts_relationship_idx
  ON private.community_workout_receipts(relationship_id);
CREATE INDEX community_workout_lifecycles_owner_idx
  ON private.community_workout_lifecycles(owner_user_id, workout_session_id);
CREATE INDEX community_activity_events_page_idx
  ON private.community_activity_events(published_at DESC, id DESC);

CREATE FUNCTION private.community_capture_workout_start(_session uuid, _profile uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE caller uuid := auth.uid();
BEGIN
  -- Community eligibility must not tighten existing workout authorization.
  -- A noncanonical owner can still start an authorized workout privately.
  IF caller IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.bulk_profiles p JOIN public.bulk_members m ON m.bulk_profile_id = p.id
    WHERE p.id = _profile AND p.owner_id = caller AND m.user_id = caller AND m.role = 'owner'
  ) THEN RETURN; END IF;

  -- This ONE statement's MVCC snapshot is the start boundary, before source INSERT.
  -- Uncommitted acceptance is excluded. No pair locks while holding workout locks:
  -- subsequent revocation/new request IDs are checked on EVERY read/write instead.
  -- The deferred FK makes admission and the source/exercises/sets one atomic unit.
  WITH lifecycle AS (
    INSERT INTO private.community_workout_lifecycles(workout_session_id, owner_user_id, start_observed_at)
    VALUES (_session, caller, clock_timestamp()) RETURNING *
  )
  INSERT INTO private.community_workout_receipts(workout_session_id, viewer_user_id, relationship_id, request_id)
  SELECT l.workout_session_id,
    CASE WHEN r.requester_id = caller THEN r.recipient_id ELSE r.requester_id END, r.id, r.request_id
  FROM lifecycle l JOIN public.community_relationships r
    ON (r.requester_id = caller OR r.recipient_id = caller)
  WHERE r.status = 'accepted' AND r.responded_at IS NOT NULL AND isfinite(r.responded_at)
    AND r.responded_at <= l.start_observed_at
    AND NOT private.community_is_blocked(r.requester_id, r.recipient_id);
END;
$$;
REVOKE ALL ON FUNCTION private.community_capture_workout_start(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- Preserve existing start/repeat bodies, locks, snapshots and grants. Only reserve
-- the new server UUID and admit it before INSERT. Resume returns before admission.
CREATE OR REPLACE FUNCTION public.start_bulk_training_session(_plan_day uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  caller uuid := (SELECT auth.uid());
  chosen record;
  existing_id uuid;
  result_id uuid;
BEGIN
  IF caller IS NULL OR _plan_day IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT p.bulk_profile_id, p.id AS plan_id, p.name AS plan_name,
    d.id AS day_id, d.name AS day_name, d.day_order
  INTO chosen
  FROM public.bulk_training_plan_days d
  JOIN public.bulk_training_plans p ON p.id = d.plan_id
  JOIN public.bulk_members m ON m.bulk_profile_id = p.bulk_profile_id
  WHERE d.id = _plan_day AND p.active AND m.user_id = caller AND m.role = 'owner'
  FOR SHARE OF p, d;
  IF chosen.plan_id IS NULL THEN RAISE EXCEPTION 'Active workout day not found'; END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(chosen.bulk_profile_id::text || ':active-workout', 0)
  );
  SELECT s.id INTO existing_id FROM public.bulk_training_sessions s
  WHERE s.bulk_profile_id = chosen.bulk_profile_id AND s.status = 'in_progress';
  IF existing_id IS NOT NULL THEN RETURN existing_id; END IF;

  IF NOT EXISTS (SELECT 1 FROM public.bulk_training_plan_exercises e WHERE e.plan_day_id = chosen.day_id)
    THEN RAISE EXCEPTION 'Workout day has no exercises'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.bulk_training_plan_exercises pe
    LEFT JOIN public.bulk_exercises e ON e.id=pe.exercise_id
    WHERE pe.plan_day_id=chosen.day_id AND e.id IS NULL
  ) THEN RAISE EXCEPTION 'Workout day contains an unavailable exercise'; END IF;

  result_id := gen_random_uuid();
  PERFORM private.community_capture_workout_start(result_id, chosen.bulk_profile_id);
  INSERT INTO public.bulk_training_sessions(
    id,bulk_profile_id,training_plan_id,source_plan_day_id,plan_name_snapshot,
    workout_day_name_snapshot,workout_day_order_snapshot
  ) VALUES (
    result_id,chosen.bulk_profile_id,chosen.plan_id,chosen.day_id,chosen.plan_name,
    chosen.day_name,chosen.day_order
  ) RETURNING id INTO result_id;

  INSERT INTO public.bulk_training_session_exercises(
    session_id,source_plan_exercise_id,source_exercise_id,exercise_name_snapshot,
    exercise_order,execution_mode,is_bodyweight,target_sets,target_rep_min,target_rep_max,notes_snapshot
  )
  SELECT result_id, pe.id, pe.exercise_id, pe.exercise_name, pe.exercise_order,
    pe.intended_unilateral_mode, e.is_bodyweight, pe.sets, pe.rep_min, pe.rep_max, pe.notes
  FROM public.bulk_training_plan_exercises pe
  JOIN public.bulk_exercises e ON e.id = pe.exercise_id
  WHERE pe.plan_day_id = chosen.day_id
  ORDER BY pe.exercise_order;

  INSERT INTO public.bulk_training_session_sets(session_exercise_id,set_order,is_extra)
  SELECT se.id, n, false
  FROM public.bulk_training_session_exercises se
  CROSS JOIN LATERAL pg_catalog.generate_series(1,se.target_sets) n
  WHERE se.session_id = result_id;
  RETURN result_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.repeat_completed_bulk_training_session(_session uuid, _workout_date date)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  caller uuid := (SELECT auth.uid()); source public.bulk_training_sessions;
  result_id uuid; exercise public.bulk_training_session_exercises; exercise_id uuid;
BEGIN
  IF caller IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
  IF _workout_date IS NULL OR _workout_date<CURRENT_DATE-1 OR _workout_date>CURRENT_DATE+1 THEN
    RAISE EXCEPTION 'Invalid local workout date' USING ERRCODE='22023';
  END IF;
  SELECT s.* INTO source FROM public.bulk_training_sessions s
  JOIN public.bulk_profiles p ON p.id=s.bulk_profile_id
  JOIN public.bulk_members m ON m.bulk_profile_id=p.id
  WHERE s.id=_session AND s.status='completed'
    AND p.owner_id=caller AND m.user_id=caller AND m.role='owner'
  FOR SHARE OF s;
  IF source.id IS NULL THEN RAISE EXCEPTION 'Completed workout not found' USING ERRCODE='42501'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(source.bulk_profile_id::text || ':active-workout',0)
  );
  IF EXISTS (SELECT 1 FROM public.bulk_training_sessions WHERE bulk_profile_id=source.bulk_profile_id AND status='in_progress') OR
    EXISTS (SELECT 1 FROM public.bulk_workouts WHERE bulk_profile_id=source.bulk_profile_id AND payload->>'status'='draft') THEN
    RAISE EXCEPTION 'Finish or discard your active workout before repeating this workout'
      USING ERRCODE='55000', DETAIL='active_workout_exists';
  END IF;
  result_id := gen_random_uuid();
  PERFORM private.community_capture_workout_start(result_id, source.bulk_profile_id);
  INSERT INTO public.bulk_training_sessions(
    id,bulk_profile_id,training_plan_id,source_plan_day_id,plan_name_snapshot,
    workout_day_name_snapshot,workout_day_order_snapshot,workout_date,bodyweight_kg
  ) VALUES (
    result_id,source.bulk_profile_id,source.training_plan_id,source.source_plan_day_id,source.plan_name_snapshot,
    source.workout_day_name_snapshot,source.workout_day_order_snapshot,_workout_date,
    (SELECT weight_kg FROM public.bulk_weight_entries WHERE bulk_profile_id=source.bulk_profile_id
      AND log_date<=_workout_date ORDER BY log_date DESC LIMIT 1)
  ) RETURNING id INTO result_id;
  FOR exercise IN SELECT * FROM public.bulk_training_session_exercises WHERE session_id=source.id ORDER BY exercise_order LOOP
    INSERT INTO public.bulk_training_session_exercises(
      session_id,source_plan_exercise_id,source_exercise_id,exercise_name_snapshot,
      exercise_order,execution_mode,is_bodyweight,target_sets,target_rep_min,target_rep_max,notes_snapshot
    ) VALUES (
      result_id,exercise.source_plan_exercise_id,exercise.source_exercise_id,exercise.exercise_name_snapshot,
      exercise.exercise_order,exercise.execution_mode,exercise.is_bodyweight,
      exercise.target_sets,exercise.target_rep_min,exercise.target_rep_max,exercise.notes_snapshot
    ) RETURNING id INTO exercise_id;
    -- Logged reps/RPE are performances, not prescriptions. Leave them empty so
    -- the unchanged active validator never treats the repeated sets as complete.
    INSERT INTO public.bulk_training_session_sets(
      session_exercise_id,set_order,is_extra,set_type,bilateral_weight,left_weight,right_weight
    ) SELECT exercise_id,set_order,is_extra,set_type,bilateral_weight,left_weight,right_weight
      FROM public.bulk_training_session_sets WHERE session_exercise_id=exercise.id ORDER BY set_order;
  END LOOP;
  RETURN result_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.repeat_legacy_bulk_workout(_day date, _workout_date date)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  caller uuid := (SELECT auth.uid()); source public.bulk_workouts;
  result_id uuid; exercise_id uuid; entry jsonb; position integer:=0;
  reps integer[]; load numeric; bw boolean; library_id text;
BEGIN
  IF caller IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
  IF _workout_date IS NULL OR _workout_date<CURRENT_DATE-1 OR _workout_date>CURRENT_DATE+1 THEN
    RAISE EXCEPTION 'Invalid local workout date' USING ERRCODE='22023';
  END IF;
  SELECT w.* INTO source FROM public.bulk_workouts w
  JOIN public.bulk_profiles p ON p.id=w.bulk_profile_id
  JOIN public.bulk_members m ON m.bulk_profile_id=p.id
  WHERE w.bulk_profile_id=private.current_bulk_profile() AND w.day=_day
    AND (w.payload->>'status'='completed' OR w.payload->>'status' IS NULL)
    AND p.owner_id=caller AND m.user_id=caller AND m.role='owner'
  FOR SHARE OF w;
  IF source.id IS NULL THEN RAISE EXCEPTION 'Completed workout not found' USING ERRCODE='42501'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(source.bulk_profile_id::text || ':active-workout',0));
  IF EXISTS (SELECT 1 FROM public.bulk_training_sessions WHERE bulk_profile_id=source.bulk_profile_id AND status='in_progress') OR
    EXISTS (SELECT 1 FROM public.bulk_workouts WHERE bulk_profile_id=source.bulk_profile_id AND payload->>'status'='draft') THEN
    RAISE EXCEPTION 'Finish or discard your active workout before repeating this workout' USING ERRCODE='55000',DETAIL='active_workout_exists';
  END IF;
  result_id := gen_random_uuid();
  PERFORM private.community_capture_workout_start(result_id, source.bulk_profile_id);
  INSERT INTO public.bulk_training_sessions(id,bulk_profile_id,plan_name_snapshot,workout_day_name_snapshot,
    workout_day_order_snapshot,workout_date,bodyweight_kg)
  VALUES (result_id,source.bulk_profile_id,'Original Tempo program',source.payload->>'type',
    CASE source.payload->>'type' WHEN 'Legs' THEN 2 WHEN 'Arms & Shoulders' THEN 3 ELSE 1 END,_workout_date,
    (SELECT weight_kg FROM public.bulk_weight_entries WHERE bulk_profile_id=source.bulk_profile_id AND log_date<=_workout_date ORDER BY log_date DESC LIMIT 1))
  RETURNING id INTO result_id;
  FOR entry IN SELECT value FROM jsonb_array_elements(source.payload->'entries') LOOP
    SELECT array_agg(value::integer) INTO reps FROM jsonb_array_elements_text(entry->'reps') WHERE value IS NOT NULL AND value::integer>0;
    IF cardinality(reps) IS NULL THEN CONTINUE; END IF;
    IF jsonb_array_length(entry->'reps')>10 OR (SELECT max(r) FROM unnest(reps) r)>100 THEN
      RAISE EXCEPTION 'This legacy prescription exceeds the normalized plan limits; it has not been changed'
        USING ERRCODE='22023';
    END IF;
    IF entry->>'loadMode'='assisted' OR coalesce((entry->>'assistance')::numeric,0)>0 THEN
      RAISE EXCEPTION 'This legacy assisted workout cannot be repeated in the normalized logger' USING ERRCODE='22023';
    END IF;
    position:=position+1;
    bw := entry->>'bodyweight' IS NOT NULL OR entry->>'loadMode' IN ('bodyweight','added');
    bw := coalesce(bw,false);
    load := CASE WHEN bw THEN coalesce((entry->>'addedWeight')::numeric,0) ELSE (entry->>'weight')::numeric END;
    SELECT id INTO library_id FROM public.bulk_exercises WHERE name=entry->>'exercise'
      AND (is_system OR owner_id=caller) ORDER BY is_system DESC,id LIMIT 1;
    INSERT INTO public.bulk_training_session_exercises(session_id,source_exercise_id,exercise_name_snapshot,
      exercise_order,execution_mode,is_bodyweight,target_sets,target_rep_min,target_rep_max,notes_snapshot)
    VALUES (result_id,library_id,entry->>'exercise',position,'bilateral',bw,
      jsonb_array_length(entry->'reps'),
      (SELECT min(r) FROM unnest(reps) r),
      (SELECT max(r) FROM unnest(reps) r),entry->>'notes')
    RETURNING id INTO exercise_id;
    INSERT INTO public.bulk_training_session_sets(session_exercise_id,set_order,bilateral_weight)
    SELECT exercise_id,n,load FROM pg_catalog.generate_series(1,jsonb_array_length(entry->'reps')) n;
  END LOOP;
  IF position=0 THEN RAISE EXCEPTION 'This workout has no logged exercises' USING ERRCODE='22023'; END IF;
  RETURN result_id;
END;
$function$;

-- This trigger observes the existing successful completion transaction, not a
-- second mutation. A missing lifecycle (old/imported/directly inserted source) is private.
CREATE FUNCTION private.community_observe_workout_completion()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE lifecycle private.community_workout_lifecycles;
BEGIN
  IF OLD.status = 'completed' AND (
    NEW.workout_date IS DISTINCT FROM OLD.workout_date OR NEW.started_at IS DISTINCT FROM OLD.started_at
    OR NEW.completed_at IS DISTINCT FROM OLD.completed_at OR NEW.status IS DISTINCT FROM OLD.status
    OR NEW.bulk_profile_id IS DISTINCT FROM OLD.bulk_profile_id
  ) THEN
    UPDATE private.community_workout_lifecycles SET retracted_at = coalesce(retracted_at, clock_timestamp())
      WHERE workout_session_id = NEW.id;
    DELETE FROM private.community_activity_events WHERE workout_session_id = NEW.id;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'in_progress' OR NEW.status <> 'completed' THEN RETURN NEW; END IF;
  SELECT * INTO lifecycle FROM private.community_workout_lifecycles
    WHERE workout_session_id = NEW.id FOR UPDATE;
  IF lifecycle.workout_session_id IS NULL OR lifecycle.completion_observed_at IS NOT NULL
    OR lifecycle.retracted_at IS NOT NULL THEN RETURN NEW; END IF;
  -- Finish remains valid even when ambiguous source timing makes sharing unsafe.
  UPDATE private.community_workout_lifecycles SET completion_observed_at = clock_timestamp()
    WHERE workout_session_id = NEW.id;
  IF auth.uid() IS DISTINCT FROM lifecycle.owner_user_id
    OR NOT EXISTS (SELECT 1 FROM public.bulk_profiles p WHERE p.id = NEW.bulk_profile_id
      AND p.owner_id = lifecycle.owner_user_id)
    -- Start/repeat accept a date without its timezone. Do not treat that choice
    -- as occurrence evidence: only the observed start's UTC day may be shared.
    OR NEW.workout_date IS DISTINCT FROM (lifecycle.start_observed_at AT TIME ZONE 'UTC')::date
    OR NEW.started_at IS NULL OR NEW.completed_at IS NULL
    OR NOT isfinite(NEW.started_at) OR NOT isfinite(NEW.completed_at)
    OR NEW.completed_at <= NEW.started_at OR NEW.completed_at > clock_timestamp()
    THEN RETURN NEW; END IF;
  INSERT INTO private.community_activity_events(workout_session_id, published_at)
    VALUES (NEW.id, clock_timestamp()) ON CONFLICT (workout_session_id) DO NOTHING;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.community_observe_workout_completion()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER community_workout_completion AFTER UPDATE ON public.bulk_training_sessions
  FOR EACH ROW EXECUTE FUNCTION private.community_observe_workout_completion();

-- Same Phase 1 allowlist/column types. All existing list/detail/flame/RLS paths
-- use this private view, so known IDs cannot bypass the receipt and live graph.
CREATE OR REPLACE VIEW private.community_workout_event_details WITH (security_barrier = true) AS
  WITH authorized_sessions AS (
    SELECT l.workout_session_id FROM private.community_workout_lifecycles l
      WHERE l.owner_user_id = auth.uid()
    UNION ALL
    SELECT receipt.workout_session_id FROM private.community_workout_receipts receipt
    JOIN private.community_workout_lifecycles l ON l.workout_session_id = receipt.workout_session_id
    JOIN public.community_relationships r ON r.id = receipt.relationship_id AND r.request_id = receipt.request_id
    WHERE receipt.viewer_user_id = auth.uid() AND l.owner_user_id <> auth.uid()
      AND r.status = 'accepted' AND r.responded_at IS NOT NULL AND isfinite(r.responded_at)
      AND r.responded_at <= l.start_observed_at
      AND r.pair_low = least(l.owner_user_id, auth.uid()) AND r.pair_high = greatest(l.owner_user_id, auth.uid())
      AND NOT private.community_is_blocked(l.owner_user_id, auth.uid())
  )
  SELECT e.id, p.owner_id AS actor_user_id, u.username, 'workout'::text AS event_type,
    s.workout_date AS activity_date, s.completed_at AS occurred_at, e.published_at,
    extract(epoch FROM (s.completed_at - s.started_at))::bigint AS duration_seconds,
    l.start_observed_at AS eligible_since
  FROM authorized_sessions a
  JOIN private.community_activity_events e ON e.workout_session_id = a.workout_session_id
  JOIN public.bulk_training_sessions s ON s.id = e.workout_session_id
  JOIN public.bulk_profiles p ON p.id = s.bulk_profile_id
  JOIN public.profiles u ON u.id = p.owner_id
  JOIN private.community_workout_lifecycles l ON l.workout_session_id = s.id AND l.owner_user_id = p.owner_id
  WHERE l.retracted_at IS NULL AND l.completion_observed_at IS NOT NULL
    AND s.status = 'completed' AND s.completed_at IS NOT NULL
    AND isfinite(s.started_at) AND isfinite(s.completed_at) AND s.completed_at > s.started_at
    AND s.completed_at <= e.published_at AND e.published_at <= statement_timestamp();
REVOKE ALL ON private.community_workout_event_details FROM PUBLIC, anon, authenticated, service_role;
