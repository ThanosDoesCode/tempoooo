# Community V2 Phase 2: gated Friends leaderboard

## Deployment state

The Phase 1 migration is **not applied to shared Supabase**. This frontend must not probe that
environment for the missing RPC. `VITE_COMMUNITY_LEADERBOARD_ENABLED` is a public build-time flag;
only the exact string `true` enables the feature. Missing, false, DEV mode, a query string and
localStorage do not enable it. No environment file or deployment setting is changed by this work.

With the flag off, Friends shows only a compact "Weekly rankings coming soon" placeholder.
No leaderboard query observer mounts. The query function also checks the gate, so a manual
refetch cannot bypass it. Existing friend management, search, profiles and Plans remain available.
Plans continues to display Coming soon. Nothing in this phase publishes activity or notifications.

To enable later, after a separately approved backend deployment:

1. Apply and verify the reviewed Phase 1 migration through the approved production process;
   first reconcile live-schema/migration-history assumptions in the Phase 1 document.
2. Verify `community_weekly_leaderboard(text,text,numeric,uuid,integer)` and its permissions,
   response contract and PostgREST schema-cache availability in the intended environment.
3. Set `VITE_COMMUNITY_LEADERBOARD_ENABLED=true` for that frontend build only, rebuild, and run
   the approved preview/release verification. A running build does not change when an environment
   variable is changed without rebuilding. Keep shared Preview off until its backend is ready.
4. Release only after approval. Roll back frontend exposure by unsetting the flag or setting it
   to false and rebuilding; no migration rollback is needed for disabling the frontend.

If an enabled build reaches a missing RPC (`PGRST202`/`42883`), it shows unavailable, does not retry
that error, and never presents fixture data or cached rankings as current. Other read failures
show a retry action. Backend diagnostics are not printed into the UI.

## Contract and UI

The only leaderboard data source is the Phase 1 RPC, with `_activity_type` run/ride, `_timezone`,
`_limit:20` and the optional paired `_after_distance`/`_after_user` server cursor. It sends no viewer
identity. The generated live Supabase schema is unchanged: a local, narrow typed call boundary
names only this unapplied RPC. Other RPC typings are not weakened.

The response is validated before caching: mode/timezone, calendar-week bounds, explicit nullable
self/cursor fields, UUIDs, public usernames, valid numeric ranks and supported two-decimal raw
distances. Malformed or missing data fails as an error rather than becoming an empty array.
Server fields are projected into explicit TypeScript shapes; there are no direct reads of another
user's Challenge/workout records or per-person profile lookups.

Friends' non-search area contains a compact card with Run/Ride buttons, server-provided week dates,
rank/username/raw-km rows, a highlighted You row, own-rank summary even outside the page, and
20-row pagination. Equal server ranks stay equal; the client never sorts or derives a rank.
Nearest-higher-rank and tie-breaking distances are distinct server fields. A joint leader sees
the tie message rather than an outright first-place claim. Zero distances remain visible.
Up to two decimal places are displayed, including 0.01 km overtake increments.

Device timezone is obtained and canonicalized with Intl. Failure disables the read and shows a
timezone error; UTC is not silently substituted. Week labels format the server's calendar dates
in UTC to prevent presentation shifts; they do not calculate an authoritative week on the client.
The current server contract uses recorded calendar dates, not reconstructed activity instants.

## Cache and revocation

Keys are `[community, authenticatedUserId, leaderboard, activityType, canonicalTimezone]`.
All Community roots are now included in the existing account-change cancel/reset path. Existing
Community reads and the leaderboard check the existing auth identity revision before and after
their request, including old active observers. Same-account token refresh does not change that
revision. A late prior-account response is rejected even if transport cancellation is ignored.

Relationship actions use a local cache-only pending counter and per-account read revision:

- Before the action, suspend leaderboard reads, cancel requests and reset every protected query
  in that account. Query.reset clears active observers too; removeQueries alone is insufficient.
- Recheck identity before issuing the relationship mutation and after its response. No stale
  action should start under the next account after asynchronous cache cleanup.
- After success **or failure**, clear again, advance the revision, release the pending counter
  and revalidate. A timed-out action might already have committed on the server.
- The counter handles overlapping actions. The cache-only query has no backend request. Other
  accounts and unrelated query roots are not cleared by a relationship action.
- Late pages from before the relationship change cannot repopulate cleared data. Relationship
  management and the existing same-account inbox invalidation retain their established RPCs.

The protected UI hides old rows during initial reads/refetches, pending relationship actions or
any query error, including a failed next-page fetch. No previous-data placeholder is used between
accounts or activity types. Inactive leaderboard queries are collected immediately (`gcTime:0`).
Mount, focus and reconnect always revalidate; an explicit Refresh action is available. There is
no background polling and no new startup query. Live pages are deduplicated by user ID without
re-ranking. A week change between pages is an error requiring refresh, not mixed-week advice.

Cross-device limits remain: there is no new realtime subscription. Removal/blocking elsewhere
is enforced server-side on subsequent requests, and focus/reconnect/refresh revalidates this UI,
but an already-visible foreground screen cannot instantly retract downloaded data. This phase
does not claim offline or real-time cache erasure. Existing Challenge permissions are unchanged.

## Verification

Tests use mock RPC fixtures exclusively and real TanStack clients/observers for cancellation,
reset, deduplication and late-response behavior. UI tests execute authored components/handlers.
The production feature gate stays off; no shared Supabase data is used for verification.
Local mobile fixtures exercise the authored card/styles at 320, 375, 390 and 430 pixels, with
long usernames and decimal values. These fixtures are not production data or a live backend test.
Physical iPhone/PWA verification after an approved backend/gate rollout remains necessary.
