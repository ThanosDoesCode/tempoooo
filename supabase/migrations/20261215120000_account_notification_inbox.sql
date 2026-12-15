-- Optional chronological inbox projection. The existing readers and index remain available.
CREATE FUNCTION public.account_notification_page_v1(
  _caller uuid, _page_size integer DEFAULT 20, _cursor jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  anchor_time timestamptz;
  anchor_id uuid;
BEGIN
  IF _caller IS NULL OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = _caller) THEN
    RAISE EXCEPTION 'Invalid notification inbox caller' USING ERRCODE = '22023';
  END IF;
  IF _page_size IS NULL OR _page_size NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'Invalid notification inbox page size' USING ERRCODE = '22023';
  END IF;
  IF _cursor IS NOT NULL THEN
    IF pg_catalog.jsonb_typeof(_cursor) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Invalid notification inbox cursor' USING ERRCODE = '22023';
    END IF;
    IF (_cursor - ARRAY['version','createdAt','id']) <> '{}'::jsonb
      OR _cursor->'version' IS DISTINCT FROM '1'::jsonb
      OR pg_catalog.jsonb_typeof(_cursor->'createdAt') IS DISTINCT FROM 'string'
      OR pg_catalog.jsonb_typeof(_cursor->'id') IS DISTINCT FROM 'string'
      OR (_cursor->>'createdAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]([.][0-9]{1,6})?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$'
      OR (_cursor->>'id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'Invalid notification inbox cursor' USING ERRCODE = '22023';
    END IF;
    anchor_time := (_cursor->>'createdAt')::timestamptz;
    anchor_id := (_cursor->>'id')::uuid;
  END IF;

  RETURN (
    WITH candidates AS MATERIALIZED (
      SELECT e.id, e.recipient_user_id, e.actor_user_id, e.actor_username, e.event_type,
             e.challenge_id, e.invitation_id, e.community_relationship_id,
             e.community_request_id, e.created_at, e.read_at
      FROM public.account_notification_events e
      WHERE e.recipient_user_id = _caller
        AND (anchor_time IS NULL OR (e.created_at, e.id) < (anchor_time, anchor_id))
      ORDER BY e.created_at DESC, e.id DESC
      LIMIT _page_size + 1
    ), page AS MATERIALIZED (
      SELECT * FROM candidates ORDER BY created_at DESC, id DESC LIMIT _page_size
    ), boundary AS (
      SELECT count(*) > _page_size AS more FROM candidates
    )
    SELECT pg_catalog.jsonb_build_object(
      'items', (
        SELECT COALESCE(pg_catalog.jsonb_agg(
          pg_catalog.to_jsonb(p) || pg_catalog.jsonb_build_object(
            'invitation_expires_at', COALESCE(pg_catalog.to_jsonb(i.expires_at), '""'::jsonb),
            'invitation_pending', i.id IS NOT NULL AND i.accepted_at IS NULL AND i.revoked_at IS NULL
          ) ORDER BY p.created_at DESC, p.id DESC
        ), '[]'::jsonb)
        FROM page p LEFT JOIN public.challenge_invitations i ON i.id = p.invitation_id
      ),
      'hasMore', boundary.more,
      'nextCursor', CASE WHEN boundary.more THEN (
        SELECT pg_catalog.jsonb_build_object('version', 1, 'createdAt', p.created_at, 'id', p.id)
        FROM page p ORDER BY p.created_at ASC, p.id ASC LIMIT 1
      ) END
    ) FROM boundary
  );
END;
$$;

REVOKE ALL ON FUNCTION public.account_notification_page_v1(uuid, integer, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_notification_page_v1(uuid, integer, jsonb)
  TO service_role;
