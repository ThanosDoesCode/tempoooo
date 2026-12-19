-- Read-only badge for the verified, onboarded account supplied by the server.
CREATE FUNCTION public.account_notification_badge_v1(_caller uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  badge jsonb;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Invalid notification badge caller' USING ERRCODE = '22023';
  END IF;

  -- The CASE keeps validation and both counts in one snapshot. The aggregate
  -- only runs for a real account, with the trusted caller in both row filters.
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM public.profiles WHERE id = _caller
  ) THEN (
    WITH active AS MATERIALIZED (
      SELECT i.id, i.expires_at
      FROM public.challenge_invitations i
      JOIN public.challenges c ON c.id = i.challenge_id
      WHERE i.invited_user_id = _caller
        AND i.accepted_at IS NULL
        AND i.revoked_at IS NULL
        AND i.expires_at > pg_catalog.statement_timestamp()
    )
    SELECT pg_catalog.jsonb_build_object(
      'count', (SELECT count(*) FROM active) + (
        SELECT count(*)
        FROM public.account_notification_events e
        WHERE e.recipient_user_id = _caller
          AND e.read_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM active a
            WHERE e.event_type = 'challenge_invitation_received' AND e.invitation_id = a.id
          )
      ),
      'asOf', pg_catalog.statement_timestamp(),
      'nextExpiry', (SELECT min(expires_at) FROM active)
    )
  ) END INTO badge;

  IF badge IS NULL THEN
    RAISE EXCEPTION 'Invalid notification badge caller' USING ERRCODE = '22023';
  END IF;
  RETURN badge;
END;
$$;

REVOKE ALL ON FUNCTION public.account_notification_badge_v1(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_notification_badge_v1(uuid) TO service_role;
