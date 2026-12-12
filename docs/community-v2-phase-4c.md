# Community Phase 4C — manual endurance recognition candidate

This is a local, default-off implementation candidate, not deployment approval. Nothing has been
applied to shared Supabase. No frontend or backend capability has been activated outside isolated
local tests. Phase 1, 3A and 3C committed migrations remain unchanged.

## Product and validation contract

Only the 12 committed running/cycling achievements are supported. The private catalogue and private
record calculations are unchanged. Strength, Legacy/composite workout counts, active weeks, records,
estimates, volume and the unsupported training-streak achievements have no sharing controls.

The server owns a 12-row allowlist with exact catalogue names, identifiers, units and thresholds;
local tests compare it with `achievement-catalogue.ts`. Eligibility uses caller-owned, positive raw
run/cycle distance within the selected Challenge start through the server-observed current calendar
day in the declared validated IANA timezone. Distance is numeric at persisted 0.01 km precision;
untimed eligible records count. There is no equivalent-distance, qualification, payment or scoring
filter. These are self-reported recorded milestones, not independently verified performances.

Preview and confirm independently validate membership and the latest selected Challenge. A tie in
latest `joined_at` is rejected. Public viewers do not need Challenge membership and never read raw
source rows. Original scope is frozen; changing the owner's current Challenge does not rewrite it.

## Consent, privacy and retention

A server-owned preview freezes the source Challenge, range start, asOf, declared timezone, catalogue
version and exact generic/named projection. Default generic copy is “Shared a fitness milestone”.
Its DTO has no catalogue code, name, category, threshold, supporting date or source identifiers.
Named consent includes only the approved name/code/category/threshold/unit and recorded-current-
Challenge wording. Names reveal thresholds; the UI explicitly explains this before confirmation.
Neither bundle includes exact totals, locations, evidence, Challenge name/opponent or private notes.

Previews expire after ten minutes. An owner-scoped advisory transaction lock makes the five-valid-
outstanding-intent quota transactional across previews/confirmations. On preview, expired intents
for that account are deleted. Successful consumption deletes its intent after storing the durable
request outcome. Consequently each account retains at most five unconsumed intent rows (possibly
expired until that account next previews or is erased); no scheduler/Edge Function is added. There
is no global time-based deletion guarantee for inactive accounts.

Durable requests and publication tombstones have no automatic TTL. They persist until account
erasure to prevent duplicate publication/resurrection. This is voluntary consent/idempotency state,
not an achievement unlock ledger. A single post is unique by owner + stable code + original
Challenge, including withdrawn/retracted posts; cutoff, disclosure, request ID or future catalogue
version cannot bypass that unique key. Intentional re-sharing is not supported. The durable token
binds operation and intent/event identity; same-token retries recover current authoritative state,
including when creation is disabled. A different bound operation rejects. Tokens are account-scoped.

Historical evidence may support an explicit newly published post now. Audience is captured at
confirmation, not preview/source date, in one statement snapshot with `clock_timestamp()`. Same-day
accepted friends may qualify. Each receipt records viewer, relationship, requester, token and
accepted-time provenance. New friends have no receipt. Every list/detail/flame read requires the
same current accepted requester-bound lifecycle, correct pair and no block in either direction.
Old automatic publication receipts are not reused or backfilled. Owner access also requires an
active valid post. Already-delivered cross-device data cannot be recalled; current reads are checked
server-side and local cached data is hidden during revalidation/offline/error states.

## Kill switch and APIs

`private.community_recognition_capability` is seeded false. Missing row also fails closed. Preview
and fresh confirmation take a shared row lock on the capability; a disable update linearizes after
in-flight authorized transactions finish. Owner status, withdrawal and existing publication request
recovery do not depend on creation being enabled. The service-only private capability is not exposed
as a client writer. Turning off a frontend flag is not an authorization boundary.

The migration adds recognition as a third, mutually exclusive source in the existing event table.
Existing source UUID uniqueness and cascade rules and the descending event index remain intact.
No automatic recognition publisher or historical backfill is installed.

New public contracts:

- `preview_community_recognition(_code text, _challenge uuid, _timezone text, _disclosure text)`.
- `publish_community_recognition(_intent uuid, _request uuid)`.
- `community_recognition_status(_code text, _challenge uuid)` for owner-only point recovery.
- `list_my_community_recognition_status(_challenge uuid)` for one canonical 12-row owner-status read.
- `withdraw_community_recognition(_event uuid, _request uuid)`.
- `get_community_activity_event_v3(_event uuid)`.
- `list_community_activity_events_v3(_before_published_at timestamptz, _before_id uuid, _limit int,
_include_run_ride boolean, _include_recognition boolean)`.

v1 remains workout-only; v2 remains workout/run/ride. Both signatures and public DTO shapes are
preserved. v3 filters authorized capabilities before cursor selection/ordering/lookahead/limit.
Timestamp/UUID cursors remain exact strings; recognition has no fabricated activity date or duration.
Flames retain the same public setter signature/boolean result, with post locking and final
recognition authorization. Private tables have RLS, no authenticated table grants and no direct
client private-helper grants. Public SECURITY DEFINER wrappers use empty search_path and auth.uid().

## Correction and withdrawal paths

AFTER STATEMENT activity UPDATE/DELETE transition-table triggers identify old/new scopes. Relevant
changes revalidate grouped frozen scopes after the full statement, not once per source row/friend/
feed result. The no-active-post path returns before aggregation. Note/evidence/duration-only changes
do not change raw milestone predicates and skip claim aggregation. INSERT is monotonic for these
threshold claims and never publishes or restores recognition.

A correction/deletion below the frozen threshold permanently retracts the post and transactionally
deletes its flames. Source ownership/type/date/Challenge/key changes are considered from both old
and new transition tables. Existing automatic activity-event correction/deletion is independent.
Member removal/reassignment permanently retracts the old owner's affected posts. Challenge deletion
or start/identity change revalidates/retracts the old scope. Source access/start consistency is also
checked on every read. Reversals or membership restoration cannot reactivate a tombstone.

Withdrawal is owner-only and idempotent, hides both owner/friend list/detail/flame access, deletes
flames, and preserves workouts, raw activities, private achievements and request provenance.
Original Challenge UUIDs remain in private tombstones after source deletion, deliberately without a
Challenge FK that could destroy the uniqueness/idempotency record. Owner auth-user FKs cascade
publication/intents/requests/events; receipt relationship FKs cascade on graph/account erasure.
Viewer/requester UUIDs are private provenance; they do not add fanout auth-row FK locks. Their
relationship FK provides erasure cleanup and current auth always requires that relationship.

## Lock decision (resolution candidate; native schedules verified)

The approved Phase 4C source contract keeps activity `user_id` and `challenge_id` immutable. The
actual existing guard rejects both changes for authenticated and service-role callers with an auth
identity; bypassing RLS is not bypassing a trigger. No production transfer/import writer that changes
these fields was found. Arbitrary SQL that disables integrity triggers is outside this contract.
Source `id` rekeying is different: it is allowed where existing FK dependencies permit it. Tests use
the actual guard and never disable it.

The reviewed candidate added membership-tuple -> Challenge locking, while pending cancellation
already locks Challenge -> membership through its FK cascade. An empty future Challenge isolates
this introduced cycle: the old streak-freeze loop has no iterations, but the reviewed membership
AFTER trigger still asks for Challenge FOR UPDATE, even with no recognition and creation OFF.

The resolution removes that parent-lock request. Publication takes its existing account/auth and
Challenge boundaries, then a **distinct owner/Challenge advisory revocation lock (4405)**. Membership
loss takes that dedicated lock after its existing tuple lock, then recognition posts, and never asks
for Challenge, owner-wide action or friendship-pair locks. It cannot simply skip empty scopes: a
first publication must serialize with an uncommitted leave to prevent later rejoin from restoring a
post the deletion never saw. This does not reuse the owner-wide action lock (4404) that publication
holds before Challenge.

After Challenge/intent/revocation waits, a single fresh publication statement checks the latest
membership across all Challenges, ambiguity, frozen start, catalogue/version/copy, consented local
day/expiry and raw source evidence. One Challenge lock does not serialize INSERT/UPDATE of every
other membership. The decision and audience use that final statement snapshot. A membership change
after the snapshot does not retroactively retarget the original claim; access loss still tombstones
it transactionally through the revocation boundary.

Source corrections retain Challenge -> posts, grouped after-statement validation and the no-active-
post aggregation fast path. Because source ownership/Challenge identity is immutable, supported bulk
activity writes already acquired the affected parent locks through their existing writer trigger;
sorting AFTER STATEMENT is **not** claimed to reorder pre-held locks or solve arbitrary bulk-DML
cycles. Existing activity tuple/Challenge and parent-cascade lock risks must be compared with the
baseline. Account/profile cascades, multi-row membership changes, graph FK checks, withdrawal/flame
post locks and duplicate requests remain mandatory real-server schedules, not assumed-safe edges.

See `docs/adr/phase-4c-recognition-revocation.md` for rationale, trade-offs, education and the exact
executed matrix. Native PostgreSQL **17.12 (Homebrew)**, Node v24.20.0 and READ COMMITTED
were verified on 12 December 2026 using independent psql processes and a disposable socket-only
cluster. All **38 cases** passed, including actual historical 40P01 reproduction and baseline/corrected
leave/cancel completion. Six cases were explicitly sequential compatibility/cascade checks; the other
32 used independent sessions and transaction barriers. Actual auth/profile erasure was raced in both
orders. Successful Challenge deletion after source removal was sequential. Service cancellation with
remaining activities rejected P0001 in all three variants through the existing source auth guard;
that pre-existing limitation was preserved, not repaired or counted as a deadlock. No production
source correction was needed. Harness transaction/void-output/barrier fixes and expanded schedules
are documented in the ADR. No Homebrew service or additional dependency installation was performed.
This verifies only recorded schedules, not production schema parity or universal deadlock freedom.

## Frontend integration and cache

Share appears only on complete, supported, unlocked achievements in the existing private page.
There are no PR/strength share actions or new routes/Today startup queries. Each status observer
shares one canonical account+Challenge query, selecting its own code from the same bounded result.
Preview and confirmation use existing accessible dialogs, generic default, exact server copy and
stable account-scoped QueryClient recovery tokens through uncertain responses and SPA unmount/remount. No preview payload is stored persistently. Explicit database rejections allow a fresh preview;
uncertain transport results retain the original token. Successful publication with failed refresh
is reported as saved with a refresh problem, never retried merely to refresh.

The v3 safe discriminated parser copies only allowlisted fields. Query identity includes API and
Run/Ride capability. Share/withdraw/flame share one account-wide mutation/read-generation fence,
not overlapping independent network locks. Auth generation, relationship revision, signal checks,
active-observer clearing, cancel-without-revert, post-ack fresh reads and paused/offline hiding remain.
Owner status/preview are also guarded against late old-account responses. No optimistic counts,
automatic mutation retries, polling, new subscriptions or global history reads were added.

`VITE_COMMUNITY_RECOGNITION_ENABLED` requires exactly `"true"` beneath the existing feed flag.
Run/Ride and leaderboard remain independent. No environment configuration was changed. When off,
recognition status/preview/mutation/v3 requests are not issued. Existing backend creation OFF does
not block owner status/withdrawal, regardless of UI availability. If rolling the UI back after
publication, retain an owner withdrawal UI or use a reviewed support path; do not drop the backend
withdrawal contract.

## Verification and release boundary

The current native logs and verification results are included verbatim in
`~/Desktop/tempo-phase4c-postgres-verification.txt`; earlier candidate evidence remains in the previous
review artifacts. Do not infer
production release readiness from local tests. The 320/375/390/430 named tests are authored markup/
interaction contracts, not actual iPhone/PWA screenshots or browser-layout measurements. Real
physical-device and viewport inspection remains required. Shared schema/function/grant/migration-
ledger compatibility must be verified before applying the migration. Native locking evidence is now
recorded for the tested schedules; it does not replace independent review or shared-schema checks.

No new source indexes were added speculatively: existing Challenge/owner/date and Community actor/
type/day indexes are measured in the isolated local tests. The 2,000-activity PGlite fixture measures
no-post note update and a grouped correction with six claims and emits an actual EXPLAIN. It does
not establish real PostgreSQL planner, latency, buffer or multi-session performance.

Preserve Phase 5 follow-ups: the four dated Progress failures, intermittent notification timing,
requester-bound notification deduplication, Challenge cache consumer audit, React Hook warnings,
prior Community shared-schema/concurrency/iPhone/PWA/disclosure/capture-activation release gates.
No related fixtures or notification behavior were repaired in this task.

Rollback must be forward-only after publication: turn creation OFF, retain withdrawal/status,
request outcomes, active authorization, permanent retraction and requester binding. Old v1/v2 clients
remain usable. Never reintroduce requester-blind receipts or delete tombstones to allow re-sharing.

## Consent and acknowledged-write resolution

Every independent open/cancel starts generic. Switching a permitted disclosure invalidates the old
intent synchronously, increments a generation and aborts its transport. Selected disclosure and
named code must match the exact server preview. Blocked controls cannot change selection. Expired
previews cannot initiate a new publication; an uncertain prior request may still retry its original
tokens because the database checks durable outcomes before expired-intent lookup.

Recovery stores **only intent/request UUIDs**, under account + Challenge + code in the existing
QueryClient. It survives SPA navigation/unmount, not a browser hard reload; no localStorage,
sessionStorage or global unscoped private payload is introduced. Account reset clears it. After a
hard reload, authoritative owner status and server uniqueness still prevent duplicate claims; an
unknown in-flight outcome may need a later explicit status check rather than a new mutation.

Share/withdraw/flame still use one account-wide mutation boundary. Owner-status reads now share its
write generation. Initial no-cache reads are cancelled without reverting payloads, reset before and
after acknowledgement, and freshly re-read. A post-acknowledgement read is bounded by offline/paused
detection and a 10-second single deadline; unavailable reads are cancelled/reset and the shared
lock is released. Confirmed outcomes stay confirmed even if refresh fails. Reconnect must obtain a
fresh authorized read before protected activity is shown; no mutation is automatically retried.

The 2,000-activity benchmark now includes a distance-predicate correction with no active posts,
in addition to note-only and grouped six-claim corrections. Exact execution logs are in the
resolution review artifact. These PGlite measurements are not production/PostgreSQL latency proof.

## Native verification validation totals

The 12 December native verification passed 38 cases on PostgreSQL 17.12. After harness/documentation
changes, focused regressions passed **1,057/1,057** across 48 files. Complete `npm test` passed
**2,269/2,274**: the four previously documented date-dependent Progress assertions plus the known
notification timing assertion (`Disable -> Enable (exhausted)`, expected “Temporarily unavailable”
while still “Updating”). That notification file passed **42/42** on an unchanged isolated rerun and
also passed in the focused run. No related fixtures were modified. TypeScript, production build,
candidate-file ESLint, Prettier and whitespace checks passed. These are actual local results, not a
claim that the full suite is green or that shared deployment is approved.
