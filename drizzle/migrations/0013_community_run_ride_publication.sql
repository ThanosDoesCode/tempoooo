-- Community Phase 3C: newly LOGGED Run/Ride events, never verified physical occurrence.
-- Additive, no backfill. Installing this migration starts capture even with UI gates disabled.
ALTER TABLE private.community_activity_events
  ALTER COLUMN workout_session_id DROP NOT NULL,
  ADD COLUMN challenge_activity_id uuid UNIQUE REFERENCES public.challenge_activities(id)
    ON UPDATE CASCADE ON DELETE CASCADE,
  ADD CONSTRAINT community_event_one_source CHECK (num_nonnulls(workout_session_id, challenge_activity_id) = 1);

CREATE TABLE private.community_run_ride_lifecycles (
  challenge_activity_id uuid PRIMARY KEY REFERENCES public.challenge_activities(id) ON UPDATE CASCADE ON DELETE CASCADE,
  owner_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  observed_at timestamptz NOT NULL CHECK (isfinite(observed_at)),
  logging_timezone text,
  observed_day date,
  admitted boolean NOT NULL,
  retracted_at timestamptz CHECK (isfinite(retracted_at)),
  CHECK ((logging_timezone IS NULL) = (observed_day IS NULL)),
  CHECK (NOT admitted OR observed_day IS NOT NULL)
);
CREATE TABLE private.community_run_ride_receipts (
  challenge_activity_id uuid NOT NULL REFERENCES private.community_run_ride_lifecycles(challenge_activity_id)
    ON UPDATE CASCADE ON DELETE CASCADE,
  viewer_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  relationship_id uuid NOT NULL REFERENCES public.community_relationships(id) ON DELETE CASCADE,
  requester_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  PRIMARY KEY (challenge_activity_id, viewer_user_id)
);
REVOKE ALL ON private.community_run_ride_lifecycles, private.community_run_ride_receipts FROM PUBLIC, anon, authenticated;
GRANT ALL ON private.community_run_ride_lifecycles, private.community_run_ride_receipts TO service_role;
ALTER TABLE private.community_run_ride_lifecycles ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.community_run_ride_receipts ENABLE ROW LEVEL SECURITY;
CREATE INDEX community_run_ride_lifecycles_owner_idx ON private.community_run_ride_lifecycles(owner_user_id, challenge_activity_id);
CREATE INDEX community_run_ride_receipts_viewer_idx ON private.community_run_ride_receipts(viewer_user_id, challenge_activity_id);
CREATE INDEX community_run_ride_receipts_relationship_idx ON private.community_run_ride_receipts(relationship_id);

CREATE FUNCTION private.community_observe_run_ride_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE caller uuid := auth.uid(); zone text;
BEGIN
  -- Do not admit trusted imports without a user, forged actors, or non-Run/Ride sources.
  -- Existing source validation/RLS still decide whether the activity itself can be saved.
  IF caller IS NULL OR caller IS DISTINCT FROM NEW.user_id OR NEW.activity_type NOT IN ('run','cycle')
    THEN RETURN NEW; END IF;
  SELECT c.timezone INTO zone FROM public.challenges c
    WHERE c.id = NEW.challenge_id AND EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name=c.timezone);
  -- A single statement captures the observation and the visible accepted graph.
  -- No pair locks while holding the existing Challenge writer lock.
  WITH observed AS MATERIALIZED (SELECT clock_timestamp() AS instant), lifecycle AS (
    INSERT INTO private.community_run_ride_lifecycles
      (challenge_activity_id,owner_user_id,observed_at,logging_timezone,observed_day,admitted)
    SELECT NEW.id,caller,o.instant,zone,(o.instant AT TIME ZONE zone)::date,
      coalesce(NEW.activity_date=(o.instant AT TIME ZONE zone)::date,false)
    FROM observed o RETURNING *
  ), receipts AS (
    INSERT INTO private.community_run_ride_receipts
      (challenge_activity_id,viewer_user_id,relationship_id,requester_user_id,request_id)
    SELECT l.challenge_activity_id,CASE WHEN r.requester_id=caller THEN r.recipient_id ELSE r.requester_id END,
      r.id,r.requester_id,r.request_id
    FROM lifecycle l JOIN public.community_relationships r ON caller IN (r.requester_id,r.recipient_id)
    WHERE l.admitted AND r.status='accepted' AND r.responded_at IS NOT NULL AND isfinite(r.responded_at)
      AND r.responded_at<=l.observed_at
      AND (r.responded_at AT TIME ZONE l.logging_timezone)::date<l.observed_day
      AND NOT private.community_is_blocked(r.requester_id,r.recipient_id)
  )
  INSERT INTO private.community_activity_events(challenge_activity_id,published_at)
    SELECT challenge_activity_id,clock_timestamp() FROM lifecycle WHERE admitted
    ON CONFLICT (challenge_activity_id) DO NOTHING;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.community_observe_run_ride_insert() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER community_run_ride_insert AFTER INSERT ON public.challenge_activities
  FOR EACH ROW EXECUTE FUNCTION private.community_observe_run_ride_insert();

CREATE FUNCTION private.community_retract_run_ride() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.challenge_id IS DISTINCT FROM OLD.challenge_id OR NEW.activity_type IS DISTINCT FROM OLD.activity_type
    OR NEW.activity_date IS DISTINCT FROM OLD.activity_date OR NEW.distance_km IS DISTINCT FROM OLD.distance_km
    OR NEW.duration_seconds IS DISTINCT FROM OLD.duration_seconds THEN
    -- BEFORE UPDATE preserves the tombstone even on source rekey. FKs cascade the new key;
    -- no UPDATE path can create admission, a new event identity, or restore flames.
    UPDATE private.community_run_ride_lifecycles SET retracted_at=coalesce(retracted_at,clock_timestamp())
      WHERE challenge_activity_id=OLD.id;
    DELETE FROM private.community_activity_events WHERE challenge_activity_id=OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.community_retract_run_ride() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER community_run_ride_retract BEFORE UPDATE ON public.challenge_activities
  FOR EACH ROW EXECUTE FUNCTION private.community_retract_run_ride();

CREATE VIEW private.community_run_ride_event_details WITH (security_barrier = true) AS
  WITH authorized_sources AS (
    SELECT l.challenge_activity_id FROM private.community_run_ride_lifecycles l WHERE l.owner_user_id=auth.uid()
    UNION ALL
    SELECT receipt.challenge_activity_id FROM private.community_run_ride_receipts receipt
    JOIN private.community_run_ride_lifecycles l USING (challenge_activity_id)
    JOIN public.community_relationships r ON r.id=receipt.relationship_id AND r.request_id=receipt.request_id
      AND r.requester_id=receipt.requester_user_id
    WHERE receipt.viewer_user_id=auth.uid() AND l.owner_user_id<>auth.uid()
      AND r.status='accepted' AND r.responded_at IS NOT NULL AND isfinite(r.responded_at)
      AND r.responded_at<=l.observed_at
      AND (r.responded_at AT TIME ZONE l.logging_timezone)::date<l.observed_day
      AND r.pair_low=least(l.owner_user_id,auth.uid()) AND r.pair_high=greatest(l.owner_user_id,auth.uid())
      AND NOT private.community_is_blocked(l.owner_user_id,auth.uid())
  )
  SELECT e.id,l.owner_user_id AS actor_user_id,u.username,
    CASE a.activity_type WHEN 'run' THEN 'run' ELSE 'ride' END::text AS event_type,
    a.activity_date,NULL::timestamptz AS occurred_at,e.published_at,a.duration_seconds::bigint,
    a.distance_km,
    CASE WHEN a.activity_type='run' AND a.duration_seconds>0 THEN nullif(round(a.duration_seconds::numeric/a.distance_km,2),0) END AS pace_seconds_per_km,
    CASE WHEN a.activity_type='cycle' AND a.duration_seconds>0 THEN nullif(round(a.distance_km*3600/a.duration_seconds,2),0) END AS speed_kmh
  FROM authorized_sources allowed
  JOIN private.community_run_ride_lifecycles l USING (challenge_activity_id)
  JOIN public.challenge_activities a ON a.id=l.challenge_activity_id AND a.user_id=l.owner_user_id
  JOIN private.community_activity_events e ON e.challenge_activity_id=a.id
  JOIN public.profiles u ON u.id=l.owner_user_id
  WHERE l.admitted AND l.retracted_at IS NULL AND e.published_at<=statement_timestamp();
REVOKE ALL ON private.community_run_ride_event_details FROM PUBLIC, anon, authenticated, service_role;

-- Keep both workout-only v1 RPC contracts unchanged. Workout authorization is tightened below.
CREATE VIEW private.community_activity_event_details_v2 WITH (security_barrier = true) AS
  SELECT w.id,w.actor_user_id,w.username,w.event_type,w.activity_date,w.occurred_at,w.published_at,w.duration_seconds,
    NULL::numeric AS distance_km,NULL::numeric AS pace_seconds_per_km,NULL::numeric AS speed_kmh
  FROM private.community_workout_event_details w
  UNION ALL SELECT * FROM private.community_run_ride_event_details;
REVOKE ALL ON private.community_activity_event_details_v2 FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.community_can_read_event(_event uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM private.community_activity_event_details_v2 WHERE id=_event);
$$;
-- Existing execute grants and event/flame RLS policies remain intact.

CREATE FUNCTION public.get_community_activity_event_v2(_event uuid)
RETURNS TABLE(id uuid, actor_user_id uuid, username text, event_type text, activity_date date,
  occurred_at timestamptz, published_at timestamptz, duration_seconds bigint,distance_km numeric,
  pace_seconds_per_km numeric,speed_kmh numeric,flame_count bigint,has_flame boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE='42501'; END IF;
  RETURN QUERY SELECT e.*,
    (SELECT count(*) FROM private.community_flames f WHERE f.event_id=e.id),
    EXISTS(SELECT 1 FROM private.community_flames f WHERE f.event_id=e.id AND f.user_id=auth.uid())
  FROM private.community_activity_event_details_v2 e WHERE e.id=_event;
END;
$$;
REVOKE ALL ON FUNCTION public.get_community_activity_event_v2(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_community_activity_event_v2(uuid) TO authenticated, service_role;

CREATE FUNCTION public.list_community_activity_events_v2(
  _before_published_at timestamptz DEFAULT NULL, _before_id uuid DEFAULT NULL, _limit integer DEFAULT 20
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501'; END IF;
  IF _limit IS NULL OR _limit NOT BETWEEN 1 AND 50
    OR (_before_published_at IS NULL) <> (_before_id IS NULL)
    OR (_before_published_at IS NOT NULL AND NOT isfinite(_before_published_at)) THEN
    RAISE EXCEPTION 'Invalid feed arguments' USING ERRCODE = '22023';
  END IF;
  WITH candidates AS MATERIALIZED (
    SELECT e.* FROM private.community_activity_event_details_v2 e
    WHERE (_before_published_at IS NULL OR (e.published_at, e.id) < (_before_published_at, _before_id))
    ORDER BY e.published_at DESC, e.id DESC LIMIT _limit + 1
  ), page AS MATERIALIZED (
    SELECT * FROM candidates ORDER BY published_at DESC, id DESC LIMIT _limit
  ), flames AS (
    SELECT f.event_id, count(*) AS flame_count, bool_or(f.user_id = auth.uid()) AS has_flame
    FROM private.community_flames f JOIN page p ON p.id = f.event_id GROUP BY f.event_id
  )
  SELECT jsonb_build_object(
    'events', coalesce((SELECT jsonb_agg(jsonb_build_object(
      'id', p.id, 'actor_user_id', p.actor_user_id, 'username', p.username, 'event_type', p.event_type,
      'activity_date', p.activity_date, 'occurred_at', p.occurred_at, 'published_at', p.published_at,
      'duration_seconds', p.duration_seconds, 'distance_km', p.distance_km,
      'pace_seconds_per_km', p.pace_seconds_per_km, 'speed_kmh', p.speed_kmh,
      'flame_count', coalesce(f.flame_count, 0), 'has_flame', coalesce(f.has_flame, false)
    ) ORDER BY p.published_at DESC, p.id DESC) FROM page p LEFT JOIN flames f ON f.event_id = p.id), '[]'::jsonb),
    'next_cursor', CASE WHEN (SELECT count(*) FROM candidates) > _limit THEN (
      SELECT jsonb_build_object('published_at', p.published_at, 'id', p.id)
      FROM page p ORDER BY p.published_at, p.id LIMIT 1
    ) ELSE NULL END
  ) INTO result;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.list_community_activity_events_v2(timestamptz,uuid,integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_community_activity_events_v2(timestamptz,uuid,integer)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.set_community_flame(_event uuid, _enabled boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE caller uuid := auth.uid(); actor uuid;
BEGIN
  IF caller IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501'; END IF;
  IF _event IS NULL OR _enabled IS NULL THEN
    RAISE EXCEPTION 'Invalid flame arguments' USING ERRCODE = '22023'; END IF;
  SELECT e.actor_user_id INTO actor FROM private.community_activity_event_details_v2 e WHERE e.id = _event;
  IF actor IS NULL THEN RAISE EXCEPTION 'Event unavailable' USING ERRCODE = '42501'; END IF;
  -- Serialize with the existing remove/block writers, then recheck authorization.
  IF actor <> caller THEN PERFORM private.community_lock_pair(actor); END IF;
  IF NOT private.community_can_read_event(_event) THEN
    RAISE EXCEPTION 'Event unavailable' USING ERRCODE = '42501'; END IF;
  IF _enabled THEN
    INSERT INTO private.community_flames(event_id,user_id) VALUES (_event,caller) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM private.community_flames WHERE event_id = _event AND user_id = caller;
  END IF;
  RETURN _enabled;
END;
$$;
REVOKE ALL ON FUNCTION public.set_community_flame(uuid,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_community_flame(uuid,boolean) TO authenticated, service_role;

-- Bind workout receipts to the original requester in the SAME capture snapshot.
-- No backfill: unknown legacy provenance stays NULL and private to owner.
-- Never roll back to requester-blind authorization; public APIs retain their shapes.
ALTER TABLE private.community_workout_receipts
  ADD COLUMN requester_user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE;

CREATE OR REPLACE FUNCTION private.community_capture_workout_start(_session uuid, _profile uuid)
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
  INSERT INTO private.community_workout_receipts(workout_session_id, viewer_user_id, relationship_id, requester_user_id, request_id)
  SELECT l.workout_session_id,
    CASE WHEN r.requester_id = caller THEN r.recipient_id ELSE r.requester_id END, r.id, r.requester_id, r.request_id
  FROM lifecycle l JOIN public.community_relationships r
    ON (r.requester_id = caller OR r.recipient_id = caller)
  WHERE r.status = 'accepted' AND r.responded_at IS NOT NULL AND isfinite(r.responded_at)
    AND r.responded_at <= l.start_observed_at
    AND NOT private.community_is_blocked(r.requester_id, r.recipient_id);
END;
$$;
REVOKE ALL ON FUNCTION private.community_capture_workout_start(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE VIEW private.community_workout_event_details WITH (security_barrier = true) AS
  WITH authorized_sessions AS (
    SELECT l.workout_session_id FROM private.community_workout_lifecycles l
      WHERE l.owner_user_id = auth.uid()
    UNION ALL
    SELECT receipt.workout_session_id FROM private.community_workout_receipts receipt
    JOIN private.community_workout_lifecycles l ON l.workout_session_id = receipt.workout_session_id
    JOIN public.community_relationships r ON r.id = receipt.relationship_id AND r.request_id = receipt.request_id
      AND r.requester_id = receipt.requester_user_id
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
