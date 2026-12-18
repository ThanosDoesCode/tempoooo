-- Phase 4C: explicit recognition consent; no automatic publication or backfill.
-- Backend creation defaults OFF. Never remove requester-bound authorization on rollback.
CREATE TABLE private.community_recognition_capability (
  id boolean PRIMARY KEY DEFAULT true CHECK (id), enabled boolean NOT NULL DEFAULT false
);
INSERT INTO private.community_recognition_capability VALUES (true, false);
CREATE TABLE private.community_recognition_catalogue (
  code text PRIMARY KEY, version integer NOT NULL CHECK (version=1),
  name text NOT NULL, kind text NOT NULL CHECK (kind IN ('run','ride')),
  threshold numeric NOT NULL CHECK (threshold>0), unit text NOT NULL CHECK (unit IN ('runs','rides','km'))
);
INSERT INTO private.community_recognition_catalogue VALUES
('running.first-steps',1,'First steps','run',1,'runs'),
('running.finding-pace',1,'Finding pace','run',25,'km'),
('running.road-runner',1,'Road runner','run',100,'km'),
('running.going-further',1,'Going further','run',250,'km'),
('running.endurance',1,'Endurance','run',500,'km'),
('running.thousand-club',1,'Thousand club','run',1000,'km'),
('cycling.first-ride',1,'First ride','ride',1,'rides'),
('cycling.on-wheels',1,'On wheels','ride',50,'km'),
('cycling.explorer',1,'Explorer','ride',250,'km'),
('cycling.long-road',1,'Long road','ride',500,'km'),
('cycling.road-veteran',1,'Road veteran','ride',1000,'km'),
('cycling.tour-legend',1,'Tour legend','ride',5000,'km');
CREATE TABLE private.community_recognition_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  code text NOT NULL REFERENCES private.community_recognition_catalogue(code),
  challenge_id uuid NOT NULL, range_start date NOT NULL, as_of date NOT NULL,
  timezone text NOT NULL, version integer NOT NULL, disclosure text NOT NULL CHECK (disclosure IN ('generic','named')),
  preview jsonb NOT NULL, expires_at timestamptz NOT NULL,
  consumed_at timestamptz, CHECK (isfinite(expires_at))
);
CREATE INDEX community_recognition_intents_owner_idx ON private.community_recognition_intents(owner_id,expires_at);
CREATE TABLE private.community_recognition_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  code text NOT NULL REFERENCES private.community_recognition_catalogue(code),
  -- Deliberately retain original Challenge identity on source deletion: this is a consent tombstone.
  challenge_id uuid NOT NULL, range_start date NOT NULL, as_of date NOT NULL,
  timezone text NOT NULL, version integer NOT NULL,
  disclosure text NOT NULL CHECK (disclosure IN ('generic','named')), public_claim jsonb NOT NULL,
  published_at timestamptz NOT NULL CHECK (isfinite(published_at)),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','withdrawn','retracted')),
  ended_at timestamptz, UNIQUE(owner_id,code,challenge_id),
  CHECK ((state='active')=(ended_at IS NULL))
);
CREATE INDEX community_recognition_active_scope_idx ON private.community_recognition_posts(challenge_id,owner_id) WHERE state='active';
CREATE TABLE private.community_recognition_receipts (
  recognition_id uuid NOT NULL REFERENCES private.community_recognition_posts(id) ON DELETE CASCADE,
  -- Relationship FK cascades remove receipts on account/profile erasure. No fanout auth-row locks.
  relationship_id uuid NOT NULL REFERENCES public.community_relationships(id) ON DELETE CASCADE,
  viewer_id uuid NOT NULL, requester_id uuid NOT NULL, request_id uuid NOT NULL,
  accepted_at timestamptz NOT NULL CHECK (isfinite(accepted_at)),
  PRIMARY KEY(recognition_id,viewer_id)
);
CREATE INDEX community_recognition_receipts_viewer_idx ON private.community_recognition_receipts(viewer_id,recognition_id);
CREATE INDEX community_recognition_receipts_relationship_idx ON private.community_recognition_receipts(relationship_id);
CREATE TABLE private.community_recognition_requests (
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL, operation text NOT NULL CHECK (operation IN ('publish','withdraw')),
  argument_id uuid NOT NULL, post_id uuid NOT NULL REFERENCES private.community_recognition_posts(id) ON DELETE CASCADE,
  PRIMARY KEY(owner_id,request_id)
);
ALTER TABLE private.community_activity_events ADD COLUMN recognition_id uuid UNIQUE
  REFERENCES private.community_recognition_posts(id) ON DELETE CASCADE;
ALTER TABLE private.community_activity_events DROP CONSTRAINT community_event_one_source,
  ADD CONSTRAINT community_event_one_source CHECK (num_nonnulls(workout_session_id,challenge_activity_id,recognition_id)=1);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['community_recognition_capability','community_recognition_catalogue','community_recognition_intents',
    'community_recognition_posts','community_recognition_receipts','community_recognition_requests'] LOOP
    EXECUTE format('ALTER TABLE private.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON private.%I FROM PUBLIC,anon,authenticated',t);
    EXECUTE format('GRANT ALL ON private.%I TO service_role',t);
  END LOOP;
END $$;

CREATE FUNCTION private.community_recognition_actor() RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE caller uuid:=auth.uid();
BEGIN
  IF caller IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE='42501'; END IF;
  -- Account erasure precedes private-table cascades; never wait for owner FK after a post lock.
  PERFORM 1 FROM auth.users WHERE id=caller FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Account unavailable' USING ERRCODE='42501'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(caller::text,4404));
  RETURN caller;
END $$;
-- Distinct from the owner-wide action lock (4404). Never acquire Challenge/pair/account
-- locks AFTER this boundary. Membership loss already owns its tuple and only needs this lock.
CREATE FUNCTION private.community_recognition_revocation_lock(_owner uuid,_challenge uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' AS $$
  SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'community-recognition-revocation:'||_owner::text||':'||_challenge::text,4405));
$$;
CREATE FUNCTION private.community_recognition_scope(_owner uuid,_challenge uuid,_zone text) RETURNS date
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE start_day date;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=_zone)
    OR _zone IS NULL THEN RAISE EXCEPTION 'Invalid timezone' USING ERRCODE='22023'; END IF;
  -- Only the source serialization boundary, NOT a lock on every membership.
  SELECT start_date INTO start_day FROM public.challenges WHERE id=_challenge FOR UPDATE;
  IF start_day IS NULL THEN RAISE EXCEPTION 'Selected Challenge is unavailable' USING ERRCODE='42501'; END IF;
  RETURN start_day;
END $$;
CREATE FUNCTION private.community_recognition_context_valid(_owner uuid,_challenge uuid,_start date) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  WITH latest AS (SELECT max(joined_at) AS instant FROM public.challenge_members WHERE user_id=_owner)
  SELECT EXISTS(SELECT 1 FROM public.challenges WHERE id=_challenge AND start_date=_start)
    AND (SELECT count(*) FROM public.challenge_members m,latest l WHERE m.user_id=_owner AND m.joined_at=l.instant)=1
    AND EXISTS(SELECT 1 FROM public.challenge_members m,latest l
      WHERE m.user_id=_owner AND m.challenge_id=_challenge AND m.joined_at=l.instant);
$$;
CREATE FUNCTION private.community_recognition_eligible(_owner uuid,_challenge uuid,_code text,_start date,_asof date)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT CASE WHEN d.unit='km' THEN coalesce(sum(a.distance_km),0)>=d.threshold ELSE count(a.id)>=d.threshold END
  FROM private.community_recognition_catalogue d LEFT JOIN public.challenge_activities a
    ON a.challenge_id=_challenge AND a.user_id=_owner AND a.activity_type::text=CASE d.kind WHEN 'run' THEN 'run' ELSE 'cycle' END
    AND a.activity_date BETWEEN _start AND _asof AND a.distance_km>0 AND a.distance_km<='1000'::numeric
  WHERE d.code=_code GROUP BY d.unit,d.threshold;
$$;
CREATE FUNCTION private.community_recognition_claim(_code text,_disclosure text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT CASE WHEN _disclosure='generic' THEN jsonb_build_object('disclosure','generic','copy','Shared a fitness milestone')
    ELSE jsonb_build_object('disclosure','named','code',d.code,'name',d.name,'category',d.kind,
      'threshold',d.threshold,'unit',d.unit,'scope','Recorded in the selected current Challenge') END
  FROM private.community_recognition_catalogue d WHERE code=_code;
$$;
CREATE FUNCTION public.preview_community_recognition(_code text,_challenge uuid,_timezone text,_disclosure text DEFAULT 'generic')
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE caller uuid:=private.community_recognition_actor(); first_day date; today date; intent private.community_recognition_intents;
BEGIN
  IF NOT coalesce((SELECT enabled FROM private.community_recognition_capability WHERE id FOR SHARE),false)
    THEN RAISE EXCEPTION 'Recognition sharing is not available' USING ERRCODE='42501'; END IF;
  IF _disclosure IS NULL OR _disclosure NOT IN ('generic','named')
    OR NOT EXISTS (SELECT 1 FROM private.community_recognition_catalogue WHERE code=_code)
    THEN RAISE EXCEPTION 'Unsupported recognition' USING ERRCODE='22023'; END IF;
  DELETE FROM private.community_recognition_intents WHERE owner_id=caller AND expires_at<=clock_timestamp();
  IF (SELECT count(*) FROM private.community_recognition_intents WHERE owner_id=caller AND consumed_at IS NULL)>=5
    THEN RAISE EXCEPTION 'Too many previews; wait for an existing preview to expire' USING ERRCODE='22023'; END IF;
  first_day:=private.community_recognition_scope(caller,_challenge,_timezone);
  PERFORM private.community_recognition_revocation_lock(caller,_challenge);
  today:=(clock_timestamp() AT TIME ZONE _timezone)::date;
  IF NOT private.community_recognition_context_valid(caller,_challenge,first_day)
    THEN RAISE EXCEPTION 'Selected Challenge is unavailable or ambiguous' USING ERRCODE='42501'; END IF;
  IF NOT coalesce(private.community_recognition_eligible(caller,_challenge,_code,first_day,today),false)
    THEN RAISE EXCEPTION 'Milestone is not available' USING ERRCODE='22023'; END IF;
  IF EXISTS (SELECT 1 FROM private.community_recognition_posts WHERE owner_id=caller AND code=_code AND challenge_id=_challenge)
    THEN RAISE EXCEPTION 'Milestone was already shared' USING ERRCODE='22023'; END IF;
  INSERT INTO private.community_recognition_intents(owner_id,code,challenge_id,range_start,as_of,timezone,version,disclosure,preview,expires_at)
    VALUES(caller,_code,_challenge,first_day,today,_timezone,1,_disclosure,private.community_recognition_claim(_code,_disclosure),clock_timestamp()+interval '10 minutes')
    RETURNING * INTO intent;
  RETURN jsonb_build_object('intent_id',intent.id,'expires_at',intent.expires_at,'preview',intent.preview);
END $$;
CREATE FUNCTION private.community_recognition_outcome(_post uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object('event_id',p.event_id,'state',p.state) FROM private.community_recognition_posts p WHERE p.id=_post AND p.owner_id=auth.uid();
$$;
CREATE FUNCTION public.publish_community_recognition(_intent uuid,_request uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE caller uuid:=private.community_recognition_actor(); prior private.community_recognition_requests;
  i private.community_recognition_intents; p private.community_recognition_posts; start_day date;
BEGIN
  IF _request IS NULL OR _intent IS NULL THEN RAISE EXCEPTION 'Invalid request' USING ERRCODE='22023'; END IF;
  SELECT * INTO prior FROM private.community_recognition_requests WHERE owner_id=caller AND request_id=_request;
  IF FOUND THEN
    IF prior.operation<>'publish' OR prior.argument_id<>_intent THEN RAISE EXCEPTION 'Request token already used' USING ERRCODE='22023'; END IF;
    RETURN private.community_recognition_outcome(prior.post_id);
  END IF;
  IF NOT coalesce((SELECT enabled FROM private.community_recognition_capability WHERE id FOR SHARE),false)
    THEN RAISE EXCEPTION 'Recognition sharing is not available' USING ERRCODE='42501'; END IF;
  SELECT * INTO i FROM private.community_recognition_intents WHERE id=_intent AND owner_id=caller;
  IF NOT FOUND THEN RAISE EXCEPTION 'Preview unavailable' USING ERRCODE='22023'; END IF;
  start_day:=private.community_recognition_scope(caller,i.challenge_id,i.timezone);
  SELECT * INTO i FROM private.community_recognition_intents WHERE id=_intent AND owner_id=caller FOR UPDATE;
  PERFORM private.community_recognition_revocation_lock(caller,i.challenge_id);
  -- Fresh ONE-statement decision after Challenge/intent/revocation waits. Other-Challenge
  -- membership INSERT/UPDATE is not locked: selected membership is checked in this snapshot.
  WITH observed AS MATERIALIZED (SELECT clock_timestamp() AS instant), valid AS MATERIALIZED (
    SELECT o.instant FROM observed o
    WHERE i.expires_at>o.instant AND i.consumed_at IS NULL AND i.range_start=start_day
      AND i.as_of=(o.instant AT TIME ZONE i.timezone)::date
      AND EXISTS(SELECT 1 FROM private.community_recognition_catalogue d WHERE d.code=i.code AND d.version=i.version)
      AND i.preview=private.community_recognition_claim(i.code,i.disclosure)
      AND private.community_recognition_context_valid(caller,i.challenge_id,i.range_start)
      AND coalesce(private.community_recognition_eligible(caller,i.challenge_id,i.code,i.range_start,i.as_of),false)
  ), post AS (
    INSERT INTO private.community_recognition_posts(owner_id,code,challenge_id,range_start,as_of,timezone,version,disclosure,public_claim,published_at)
    SELECT caller,i.code,i.challenge_id,i.range_start,i.as_of,i.timezone,i.version,i.disclosure,i.preview,v.instant FROM valid v RETURNING *
  ), audience AS (
    INSERT INTO private.community_recognition_receipts(recognition_id,relationship_id,viewer_id,requester_id,request_id,accepted_at)
    SELECT captured.id,r.id,CASE WHEN r.requester_id=caller THEN r.recipient_id ELSE r.requester_id END,r.requester_id,r.request_id,r.responded_at
    FROM post captured JOIN public.community_relationships r ON caller IN (r.requester_id,r.recipient_id)
    WHERE r.status='accepted' AND r.responded_at IS NOT NULL AND isfinite(r.responded_at) AND r.responded_at<=captured.published_at
      AND NOT private.community_is_blocked(r.requester_id,r.recipient_id)
  ) INSERT INTO private.community_activity_events(id,recognition_id,published_at)
    SELECT event_id,id,published_at FROM post RETURNING recognition_id INTO p.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Preview changed or expired; preview again' USING ERRCODE='22023'; END IF;
  SELECT * INTO p FROM private.community_recognition_posts WHERE owner_id=caller AND code=i.code AND challenge_id=i.challenge_id;
  UPDATE private.community_recognition_intents SET consumed_at=clock_timestamp() WHERE id=i.id;
  INSERT INTO private.community_recognition_requests VALUES(caller,_request,'publish',i.id,p.id);
  -- Durable request provenance replaces the consumed preview; expired leftovers are at most five/account.
  DELETE FROM private.community_recognition_intents WHERE id=i.id;
  RETURN private.community_recognition_outcome(p.id);
END $$;
CREATE FUNCTION public.community_recognition_status(_code text,_challenge uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE caller uuid:=auth.uid(); result jsonb;
BEGIN
  IF caller IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE='42501'; END IF;
  SELECT private.community_recognition_outcome(id) INTO result FROM private.community_recognition_posts
    WHERE owner_id=caller AND code=_code AND challenge_id=_challenge;
  RETURN coalesce(result,jsonb_build_object('state','unshared'));
END $$;
-- One canonical bounded owner-status read shared by every milestone action on the page.
CREATE FUNCTION public.list_my_community_recognition_status(_challenge uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE='42501'; END IF;
  RETURN (SELECT jsonb_agg(jsonb_build_object('code',d.code,'state',coalesce(p.state,'unshared'),'event_id',p.event_id) ORDER BY d.code)
    FROM private.community_recognition_catalogue d LEFT JOIN private.community_recognition_posts p
      ON p.code=d.code AND p.owner_id=auth.uid() AND p.challenge_id=_challenge);
END $$;
CREATE FUNCTION public.withdraw_community_recognition(_event uuid,_request uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE caller uuid:=private.community_recognition_actor(); prior private.community_recognition_requests; p private.community_recognition_posts;
BEGIN
  IF _event IS NULL OR _request IS NULL THEN RAISE EXCEPTION 'Invalid request' USING ERRCODE='22023'; END IF;
  SELECT * INTO prior FROM private.community_recognition_requests WHERE owner_id=caller AND request_id=_request;
  IF FOUND THEN
    IF prior.operation<>'withdraw' OR prior.argument_id<>_event THEN RAISE EXCEPTION 'Request token already used' USING ERRCODE='22023'; END IF;
    RETURN private.community_recognition_outcome(prior.post_id);
  END IF;
  SELECT * INTO p FROM private.community_recognition_posts WHERE event_id=_event AND owner_id=caller FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Post unavailable' USING ERRCODE='42501'; END IF;
  UPDATE private.community_recognition_posts SET state='withdrawn',ended_at=clock_timestamp() WHERE id=p.id AND state='active';
  DELETE FROM private.community_flames WHERE event_id=p.event_id;
  INSERT INTO private.community_recognition_requests VALUES(caller,_request,'withdraw',_event,p.id);
  RETURN private.community_recognition_outcome(p.id);
END $$;

CREATE FUNCTION private.community_revalidate_recognition(_challenge uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  -- No aggregate on the overwhelmingly common no-active-post recording path.
  IF NOT EXISTS (SELECT 1 FROM private.community_recognition_posts WHERE challenge_id=_challenge AND state='active') THEN RETURN; END IF;
  PERFORM 1 FROM public.challenges WHERE id=_challenge FOR UPDATE;
  PERFORM 1 FROM private.community_recognition_posts WHERE challenge_id=_challenge AND state='active' ORDER BY id FOR UPDATE;
  -- Group identical frozen scopes, not one full scan per claim, friend or feed row.
  WITH scopes AS MATERIALIZED (
    SELECT DISTINCT owner_id,range_start,as_of FROM private.community_recognition_posts WHERE challenge_id=_challenge AND state='active'
  ), totals AS MATERIALIZED (
    SELECT s.owner_id,s.range_start,s.as_of,
      coalesce(sum(a.distance_km) FILTER (WHERE a.activity_type='run'),0) AS run_km,
      coalesce(sum(a.distance_km) FILTER (WHERE a.activity_type='cycle'),0) AS ride_km,
      count(a.id) FILTER (WHERE a.activity_type='run') AS runs,
      count(a.id) FILTER (WHERE a.activity_type='cycle') AS rides
    FROM scopes s LEFT JOIN public.challenge_activities a ON a.challenge_id=_challenge AND a.user_id=s.owner_id
      AND a.activity_date BETWEEN s.range_start AND s.as_of AND a.distance_km>0 AND a.distance_km<=1000
    GROUP BY s.owner_id,s.range_start,s.as_of
  ) UPDATE private.community_recognition_posts p SET state='retracted',ended_at=clock_timestamp()
  FROM totals t,private.community_recognition_catalogue d
  WHERE p.challenge_id=_challenge AND p.state='active' AND p.owner_id=t.owner_id AND p.range_start=t.range_start AND p.as_of=t.as_of AND d.code=p.code
    AND (NOT EXISTS (SELECT 1 FROM public.challenges c WHERE c.id=p.challenge_id AND c.start_date=p.range_start)
      OR NOT EXISTS (SELECT 1 FROM public.challenge_members m WHERE m.challenge_id=p.challenge_id AND m.user_id=p.owner_id)
      OR p.version<>d.version OR p.public_claim IS DISTINCT FROM private.community_recognition_claim(p.code,p.disclosure)
      OR CASE d.unit WHEN 'runs' THEN t.runs WHEN 'rides' THEN t.rides ELSE CASE d.kind WHEN 'run' THEN t.run_km ELSE t.ride_km END END <d.threshold);
  DELETE FROM private.community_flames f USING private.community_recognition_posts p
    WHERE f.event_id=p.event_id AND p.challenge_id=_challenge AND p.state<>'active';
END $$;
CREATE FUNCTION private.community_recognition_activity_changed() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE ch uuid;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NOT EXISTS (SELECT 1 FROM recognition_old o FULL JOIN recognition_new n USING(id)
      WHERE o.id IS NULL OR n.id IS NULL OR (o.user_id,o.challenge_id,o.activity_type,o.activity_date,o.distance_km)
        IS DISTINCT FROM (n.user_id,n.challenge_id,n.activity_type,n.activity_date,n.distance_km)) THEN RETURN NULL; END IF;
    FOR ch IN SELECT challenge_id FROM recognition_old UNION SELECT challenge_id FROM recognition_new ORDER BY 1 LOOP
      PERFORM private.community_revalidate_recognition(ch);
    END LOOP;
  ELSIF TG_OP='DELETE' THEN
    FOR ch IN SELECT DISTINCT challenge_id FROM recognition_old ORDER BY 1 LOOP
      PERFORM private.community_revalidate_recognition(ch);
    END LOOP;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER community_recognition_activity_update AFTER UPDATE ON public.challenge_activities
  REFERENCING OLD TABLE AS recognition_old NEW TABLE AS recognition_new FOR EACH STATEMENT
  EXECUTE FUNCTION private.community_recognition_activity_changed();
CREATE TRIGGER community_recognition_activity_delete AFTER DELETE ON public.challenge_activities
  REFERENCING OLD TABLE AS recognition_old FOR EACH STATEMENT
  EXECUTE FUNCTION private.community_recognition_activity_changed();
CREATE FUNCTION private.community_recognition_membership_lost() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF TG_OP='UPDATE' AND (OLD.user_id,OLD.challenge_id) IS NOT DISTINCT FROM (NEW.user_id,NEW.challenge_id) THEN RETURN NEW; END IF;
  -- No parent/account/pair lock after the child tuple: cancellation cascades parent -> child.
  -- A first publication also uses this boundary, so an empty-post early return is not safe.
  PERFORM private.community_recognition_revocation_lock(OLD.user_id,OLD.challenge_id);
  PERFORM 1 FROM private.community_recognition_posts WHERE owner_id=OLD.user_id AND challenge_id=OLD.challenge_id AND state='active' ORDER BY id FOR UPDATE;
  UPDATE private.community_recognition_posts SET state='retracted',ended_at=clock_timestamp()
    WHERE owner_id=OLD.user_id AND challenge_id=OLD.challenge_id AND state='active';
  DELETE FROM private.community_flames f USING private.community_recognition_posts p
    WHERE f.event_id=p.event_id AND p.owner_id=OLD.user_id AND p.challenge_id=OLD.challenge_id AND p.state<>'active';
  RETURN coalesce(NEW,OLD);
END $$;
CREATE TRIGGER community_recognition_membership_delete AFTER DELETE OR UPDATE ON public.challenge_members
  FOR EACH ROW EXECUTE FUNCTION private.community_recognition_membership_lost();
CREATE FUNCTION private.community_recognition_scope_changed() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF TG_OP='DELETE' OR NEW.id IS DISTINCT FROM OLD.id OR NEW.start_date IS DISTINCT FROM OLD.start_date THEN
    PERFORM private.community_revalidate_recognition(OLD.id);
  END IF;
  RETURN coalesce(NEW,OLD);
END $$;
CREATE TRIGGER community_recognition_scope_change AFTER DELETE OR UPDATE ON public.challenges
  FOR EACH ROW EXECUTE FUNCTION private.community_recognition_scope_changed();

CREATE VIEW private.community_recognition_event_details WITH (security_barrier=true) AS
SELECT e.id,p.owner_id AS actor_user_id,u.username,'recognition'::text AS event_type,e.published_at,p.public_claim
FROM private.community_recognition_posts p JOIN private.community_activity_events e ON e.recognition_id=p.id
JOIN public.profiles u ON u.id=p.owner_id JOIN public.challenges c ON c.id=p.challenge_id AND c.start_date=p.range_start
WHERE p.state='active' AND e.published_at<=statement_timestamp()
  AND p.public_claim=private.community_recognition_claim(p.code,p.disclosure)
  AND EXISTS(SELECT 1 FROM private.community_recognition_catalogue d WHERE d.code=p.code AND d.version=p.version)
  AND EXISTS (SELECT 1 FROM public.challenge_members m WHERE m.challenge_id=p.challenge_id AND m.user_id=p.owner_id)
  AND (p.owner_id=auth.uid() OR EXISTS (
    SELECT 1 FROM private.community_recognition_receipts receipt JOIN public.community_relationships r ON r.id=receipt.relationship_id
    WHERE receipt.recognition_id=p.id AND receipt.viewer_id=auth.uid()
      AND r.requester_id=receipt.requester_id AND r.request_id=receipt.request_id AND r.status='accepted'
      AND r.responded_at=receipt.accepted_at AND r.responded_at<=p.published_at
      AND r.pair_low=least(p.owner_id,auth.uid()) AND r.pair_high=greatest(p.owner_id,auth.uid())
      AND NOT private.community_is_blocked(p.owner_id,auth.uid())
  ));
REVOKE ALL ON private.community_recognition_event_details FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION private.community_recognition_dto(_event uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object('id',e.id,'actor_user_id',e.actor_user_id,'username',e.username,'event_type',e.event_type,'published_at',e.published_at)
    || e.public_claim FROM private.community_recognition_event_details e WHERE e.id=_event;
$$;
CREATE FUNCTION public.get_community_activity_event_v3(_event uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE='42501'; END IF;
  SELECT to_jsonb(e) INTO result FROM public.get_community_activity_event_v2(_event) e;
  result:=coalesce(result,private.community_recognition_dto(_event));
  IF result IS NULL THEN RETURN NULL; END IF;
  RETURN result||jsonb_build_object('flame_count',(SELECT count(*) FROM private.community_flames WHERE event_id=_event),
    'has_flame',EXISTS(SELECT 1 FROM private.community_flames WHERE event_id=_event AND user_id=auth.uid()));
END $$;
CREATE FUNCTION public.list_community_activity_events_v3(
  _before_published_at timestamptz DEFAULT NULL,_before_id uuid DEFAULT NULL,_limit integer DEFAULT 20,
  _include_run_ride boolean DEFAULT false,_include_recognition boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE='42501'; END IF;
  IF _limit IS NULL OR _limit NOT BETWEEN 1 AND 50 OR _include_run_ride IS NULL OR _include_recognition IS NULL
    OR (_before_published_at IS NULL)<>(_before_id IS NULL) OR (_before_published_at IS NOT NULL AND NOT isfinite(_before_published_at))
    THEN RAISE EXCEPTION 'Invalid feed arguments' USING ERRCODE='22023'; END IF;
  WITH allowed AS (
    SELECT id,published_at,to_jsonb(e) AS payload FROM private.community_activity_event_details_v2 e
      WHERE event_type='workout' OR _include_run_ride
    UNION ALL SELECT id,published_at,private.community_recognition_dto(id) FROM private.community_recognition_event_details WHERE _include_recognition
  ), candidates AS MATERIALIZED (
    SELECT * FROM allowed WHERE _before_published_at IS NULL OR (published_at,id)<(_before_published_at,_before_id)
    ORDER BY published_at DESC,id DESC LIMIT _limit+1
  ), page AS MATERIALIZED (
    SELECT * FROM candidates ORDER BY published_at DESC,id DESC LIMIT _limit
  ), flames AS (
    SELECT event_id,count(*) AS count,bool_or(user_id=auth.uid()) AS reacted FROM private.community_flames JOIN page ON id=event_id GROUP BY event_id
  ) SELECT jsonb_build_object('events',coalesce((SELECT jsonb_agg(payload||jsonb_build_object('flame_count',coalesce(f.count,0),'has_flame',coalesce(f.reacted,false)) ORDER BY p.published_at DESC,p.id DESC)
    FROM page p LEFT JOIN flames f ON f.event_id=p.id),'[]'::jsonb),
    'next_cursor',CASE WHEN (SELECT count(*) FROM candidates)>_limit THEN
      (SELECT jsonb_build_object('id',id,'published_at',published_at) FROM page ORDER BY published_at,id LIMIT 1) ELSE NULL END) INTO result;
  RETURN result;
END $$;
CREATE OR REPLACE FUNCTION private.community_can_read_event(_event uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS(SELECT 1 FROM private.community_activity_event_details_v2 WHERE id=_event)
    OR EXISTS(SELECT 1 FROM private.community_recognition_event_details WHERE id=_event);
$$;
CREATE OR REPLACE FUNCTION public.set_community_flame(_event uuid,_enabled boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE caller uuid:=auth.uid(); actor uuid; post uuid;
BEGIN
  IF caller IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE='42501'; END IF;
  IF _event IS NULL OR _enabled IS NULL THEN RAISE EXCEPTION 'Invalid flame arguments' USING ERRCODE='22023'; END IF;
  SELECT actor_user_id INTO actor FROM private.community_activity_event_details_v2 WHERE id=_event;
  IF actor IS NULL THEN SELECT actor_user_id INTO actor FROM private.community_recognition_event_details WHERE id=_event; END IF;
  IF actor IS NULL THEN RAISE EXCEPTION 'Event unavailable' USING ERRCODE='42501'; END IF;
  -- Match owner-erasure ordering, then graph -> post; never post -> Challenge or post -> pair.
  PERFORM 1 FROM auth.users WHERE id=caller FOR KEY SHARE;
  IF actor<>caller THEN PERFORM private.community_lock_pair(actor); END IF;
  SELECT id INTO post FROM private.community_recognition_posts WHERE event_id=_event FOR UPDATE;
  IF NOT private.community_can_read_event(_event) THEN RAISE EXCEPTION 'Event unavailable' USING ERRCODE='42501'; END IF;
  IF _enabled THEN INSERT INTO private.community_flames(event_id,user_id) VALUES(_event,caller) ON CONFLICT DO NOTHING;
  ELSE DELETE FROM private.community_flames WHERE event_id=_event AND user_id=caller; END IF;
  RETURN _enabled;
END $$;

-- Default EXECUTE is PUBLIC in PostgreSQL: explicitly close every new private helper.
DO $$ DECLARE f record; BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='private' AND p.proname IN ('community_recognition_actor','community_recognition_scope','community_recognition_eligible',
    'community_recognition_revocation_lock','community_recognition_context_valid','community_recognition_claim','community_recognition_outcome','community_revalidate_recognition','community_recognition_activity_changed',
    'community_recognition_membership_lost','community_recognition_scope_changed','community_recognition_dto') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role',f.signature);
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.preview_community_recognition(text,uuid,text,text),public.publish_community_recognition(uuid,uuid),
  public.community_recognition_status(text,uuid),public.list_my_community_recognition_status(uuid),public.withdraw_community_recognition(uuid,uuid),public.get_community_activity_event_v3(uuid),
  public.list_community_activity_events_v3(timestamptz,uuid,integer,boolean,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.preview_community_recognition(text,uuid,text,text),public.publish_community_recognition(uuid,uuid),
  public.community_recognition_status(text,uuid),public.list_my_community_recognition_status(uuid),public.withdraw_community_recognition(uuid,uuid),public.get_community_activity_event_v3(uuid),
  public.list_community_activity_events_v3(timestamptz,uuid,integer,boolean,boolean) TO authenticated,service_role;
