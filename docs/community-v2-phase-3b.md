# Community V2 Phase 3B — gated activity feed

This frontend is disabled unless `VITE_COMMUNITY_FEED_ENABLED` is exactly the string `"true"`.
It is independent of the existing leaderboard flag. No environment configuration is changed.
Only enable after the reviewed Phase 1 and Phase 3A backend contracts are deployed and verified.
No database/SQL, push notifications, Run/Ride publication or historical backfill is added here.

## UI and data

Friends has a compact activity section alongside the existing leaderboard and connections.
Plans remains Coming soon. Search/requests/profile/removal/block controls are preserved.
The disabled feed mounts no observers and makes no RPC calls, even on manual fetch/mutation.
Enabled feed uses only `list_community_activity_events` and `set_community_flame`, never friends'
private session tables. A local typed RPC boundary avoids changing generated schema declarations.

The runtime parser returns only the reviewed safe DTO fields; extra properties are dropped.
Cards show the handle (or honest missing-handle fallback), completed-workout status, recorded date,
saved session duration, relative publication time and flame state/count. Recorded dates are formatted
in UTC to preserve date-only meaning. “Shared” describes publication, not verified physical occurrence.
Phase 3A's same-day logging/physical occurrence limitation still applies.

Pagination passes the exact server publication timestamp string and UUID, preserving timestamp
precision. Pages default to 20 rows, overlapping IDs render once, and repeated cursors stop paging.
No timers, realtime subscriptions, background polling, new routes or dependencies are added.

## Privacy and reactions

Keys use `["community", authenticatedUserId, "feed"]`, covered by existing account-change cleanup.
Reads consume AbortSignal and reuse the auth-generation/relationship-revision guard before and after
transport. Unmounted data is immediately eligible for GC. Focus/reconnect/mount revalidate without
showing cached rows during revalidation; any read/parse failure clears protected payloads and shows
retry. Privacy transitions hide rows, cancel/reset active feed observers and invalidate fresh reads
alongside the leaderboard. Even a failed relationship request clears data, since it may have committed.

The existing relationship helper names are retained for compatibility; their protected cleanup now
includes both leaderboard and feed. Friend management and notification refresh semantics are unchanged.

Reactions send desired boolean state. A synchronous UI lock and per-client/account feed lock
span the mutation AND its acknowledged refresh. Different-event reactions are rejected while busy
rather than racing separate refresh/error paths. No optimistic counts or automatic mutation retries.

Each feed read captures an account-scoped feed generation in addition to the existing auth and
relationship guard. While a write is pending, observer reads are disabled and even manual reads
cannot dispatch an RPC. On acknowledgement, the generation advances again; overlapping/paused
reads are cancelled with `revert:false` and reset before reads reopen. An explicit fresh fetch is
then awaited, including without active observers. No pre-write retryer can satisfy that refresh.
Failure/uncertainty closes the read fence, cancels and resets overlapping reads, then invalidates
without background refetch before releasing the account lock. Auth/relationship invalidation keeps
its existing cleanup and rejects old mutation work rather than touching a newer account snapshot.

The live component subscribes to the existing onlineManager. Offline or paused reads hide events
and remove reaction/pagination controls immediately. Its effect cancels/resets those reads, so
cancellation cannot revert to a protected pre-pause cache. Reconnect starts a new server read;
pending/error states remain hidden until successful validation. This uses no new dependency,
network polling or application subscription to server data.

## Verification scope and limitations

Focused tests use real TanStack Query clients/observers with mock RPC transports that deliberately
ignore abort. They cover gates, parsing, cursors/deduplication, reactions, failures, account switching,
logout, relationship revision/cancellation, server-denied revalidation and presentation contracts.
320/375/390/430 tests inspect responsive markup and 44px target classes; they are not physical-device
or browser layout measurements. Real iPhone/PWA and screen-reader testing remains necessary before
enabling this feature. No shared Supabase endpoint was contacted for UI verification.

Server authorization is checked on fresh requests. Without subscriptions/polling, a revocation on
another device cannot instantly erase content already delivered to this device: focus/reconnect,
remount or explicit refresh revalidates, and failures immediately hide/clear it. An already-delivered
response or downloaded content cannot be retroactively revoked by the frontend.

The complete existing app suite includes isolated PGlite migration/security fixtures. Running that
suite executes SQL only in those local test databases; no operational migration runner or remote
migration was invoked. Backend SQL files and both disabled-by-default environment gates are preserved.

## Previous candidate verification (before these review corrections)

- Feed-only tests: 26/26; combined feed, leaderboard and existing Community tests: 82/82.
- Full suite: 1,931/1,935 passed, with only the four documented date-dependent Progress failures
  in `tests/phase-6-progress.test.mjs`. Those source/fixture files were not changed.
- TypeScript, production build, changed-file ESLint, Prettier and whitespace checks passed.
- Phase 3A migration is byte-identical to committed HEAD. Index is empty; no commit/push occurred.

Conservative refresh currently clears the feed and restarts its first page after a reaction; it
prioritizes a newly authorized server snapshot over retaining the user's loaded-page position.
Relative publication labels update when the component renders/refetches, without an extra timer.
Physical-device/browser measurements and live-backend integration remain outside this gated review.

## Independent-review correction verification

- Feed tests: **41/41**; combined Community/feed/leaderboard regressions: **97/97**.
- Final default `npm test`: **1,945/1,950**, including the four known Progress failures and one
  additional notification timing failure (Disable -> Enable, exhausted). That unchanged test still
  rendered Updating after its fixed 40ms sleep instead of Temporarily unavailable.
- The unchanged notification file passed **42/42** on isolated rerun. A complete run with
  `node --test --test-concurrency=2 tests/*.test.mjs` passed **1,946/1,950**, with only the known four
  Progress failures. This supports timing/load sensitivity but does not prove a diagnosis or fix.
  Both full-run logs are retained; notification code and fixtures were not altered.
- TypeScript, production build, changed-file ESLint, Prettier and whitespace checks passed.
- New tests use deferred transports, real query observers, focus/reconnect triggers and controlled
  onlineManager transitions. Live-component fixtures exercise the actual offline clearing effect.
  Cancellation cannot restore cleared cached data; online pagination retains authorized loaded rows.

The account lock is local to this QueryClient/account, including different events. It may keep all
reactions busy during a long write or refresh. Already-dispatched server mutations can still commit
after logout; guards protect responses/cache, not server rollback. No instantaneous cross-device
revocation is claimed. Existing device/browser and same-day source-time limitations remain.
