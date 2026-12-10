# Community V2 Phase 3A: safe normalized workout publication

Repository-only implementation. No shared/live database was accessed, no migration was applied
remotely, no feature flag was enabled, and there is no feed/flame UI or notification integration.
The Phase 1 migration remains unchanged and is a required, currently unapplied shared-schema
prerequisite. Phase 2's leaderboard stays disabled.

## Admission and publication

`20261202120000_community_workout_publication.sql` adds two private, RLS-enabled tables:

- `community_workout_lifecycles`: source session PK/FK, authenticated owner, server-observed start,
  nullable first completion observation and permanent retraction timestamp. Source FK is deferred
  until transaction commit, allowing capture immediately before source INSERT. Source deletion
  cascades. Owner FK references auth.users. Every stored timestamp must be finite.
- `community_workout_receipts`: session, viewer, relationship ID and request lifecycle ID only.
  PK(session,viewer), cascading FKs to the lifecycle, auth.users and relationship. No activity
  payload, exercise data, private notes, profile fields or copied friendship dates are stored.

Only the existing trusted `start_bulk_training_session`, `repeat_completed_bulk_training_session`
and `repeat_legacy_bulk_workout` RPCs call the new private capture function. Their previous
validation, source snapshots, advisory locks, set/exercise copying, return values and grants
remain intact. They reserve a new server UUID, capture, then INSERT that same UUID. The date-aware
start wrapper already delegates to the base start, so both clients use this admission boundary.
Resuming an active workout returns its existing UUID before capture: no recapture on resume.

Repeating a saved workout creates a NEW normalized in-progress session with empty performance
reps/RPE, as before. Only completing that new session can publish; the old normalized or Legacy
source is never published/backfilled by the repeat. Merely writing/importing Legacy JSON, raw
normalized history, or Planner intentions/links does not call admission and never publishes.
A real newly started normalized session may publish independently of a Planner link.

A single source AFTER UPDATE trigger observes the first in_progress -> completed edge. The source
row is already locked by Finish. It locks the lifecycle, records completion once, and inserts into
the Phase 1 thin index using its existing UNIQUE(workout_session_id) key. Finish itself is unchanged.
Missing admission, an already observed/retracted lifecycle, wrong owner, or invalid/ambiguous
source timing produces no event. It does not reject an otherwise valid workout completion.
Publication errors roll back the same Finish transaction; there is no asynchronous second save.
Existing pre-migration in-progress sessions have no admission and remain unshared after Finish.
No migration backfill or generic INSERT trigger exists.

### Recorded-date publication safeguard

Workout recording has a local calendar-date contract, not a verified occurrence-time contract:
`startBulkTrainingSession` builds the device-local YYYY-MM-DD and sends it to
`start_bulk_training_session_for_date`; both repeat RPCs also accept a date. Those RPCs validate
against the database session's `CURRENT_DATE +/- 1`, but receive/persist no start timezone.
`started_at` is a server `timestamptz` defaulting to transaction `now()`. The separate time-correction
RPC receives a timezone only when correcting history; it cannot establish the original start zone.
Challenge, nutrition and streak timezone values are not proof of this workout's device timezone.

At first completion, the publisher requires `workout_date` to equal the private server-observed
start's UTC calendar day, using explicit `AT TIME ZONE 'UTC'`. It does not derive eligibility from
the editable source `started_at`, the selected date, Finish's day, or the database session timezone.
A mismatched date still saves and finishes normally, but gets no event. Completion is observed
before this check, so retrying cannot publish later. Existing completed-date/time correction
permanently retracts the lifecycle even when correcting a withheld date to the UTC start day.
No workout validation, stored date, history, bodyweight, source data or public RPC contract changes.

This UTC-day consistency gate does not verify physical exercise occurrence or infer an exact local
timezone. Legitimate device-local starts can remain private: at 00:30 UTC, Los Angeles may still
show the previous date; at 23:30 UTC, Stockholm or Kiritimati may show the next date. Both are
withheld when their recorded local date differs from the observed UTC date. Older direct starts
use the database `CURRENT_DATE`, so a non-UTC session default or a transaction crossing UTC midnight
before capture can also be withheld. Midnight crossed during a session is not itself disqualifying:
the comparison uses Start, not Finish. Unknown local
timezone is not guessed from a Challenge or other feature. Exact local-day support would need a
separately reviewed start-time timezone contract; this phase does not introduce one.

## Authorization and concurrency

The capture function derives the owner from auth.uid() and verifies both profile ownership and
owner membership for Community admission only. If those conditions fail, it returns without
capturing anything; the existing public workout authorization still decides whether the workout
can start. An already authorized noncanonical owner continues privately, including at completion.
Clients, anon and service_role cannot execute this private function directly.
The trigger function is similarly private. New private tables have no client grants/policies;
service_role has the existing private-storage maintenance model's ALL privileges. Existing source
RLS and grants are unchanged. All new functions are SECURITY DEFINER with empty search_path and
fully qualified application objects. Existing public feed/detail/flame signatures are unchanged.

The capture's ONE data-modifying CTE and INSERT SELECT use one MVCC snapshot. That statement,
immediately before source insertion, is the server-observed lifecycle boundary; it is not the
client tap time, transaction start time, or editable started_at. Only committed accepted,
finite-timestamp, unblocked relationship/request lifecycles visible at that boundary get receipts.
The observed wall-clock timestamp is recorded for diagnostics/conservative validation, but cannot
manufacture a receipt. In particular, transaction-start-based responded_at alone is insufficient.

- Acceptance uncommitted at the boundary: absent from the capture snapshot, no receipt, even if it
  commits before the workout INSERT/completion. Acceptance committed first may be captured.
- Removal/blocking uncommitted at capture: a receipt may be captured from the prior committed
  version. Once revocation commits, every subsequent fresh read/write denies access.
- Acceptance/removal after capture cannot add a receipt. Remove/re-accept changes request_id, so a
  new friendship cannot use a previous lifecycle's receipt even if its timestamp is backdated.
- No friendship pair locks are acquired during start. This avoids taking many pair locks while
  holding workout/plan locks and introduces no pair/workout lock inversion. Receipt FKs take the
  normal parent key-share locks; non-key status/request updates remain compatible.

The replacement security-barrier details view starts with indexed self sessions UNION ALL indexed
viewer receipts. Each friend branch joins the CURRENT matching relationship ID AND request_id,
validates accepted status, correct participants, finite acceptance no later than observed start,
and checks both block directions. It then verifies the current source, unchanged owner, lifecycle
completion and non-retraction. All Phase 1 list/detail/flame authorization and RLS use this view;
a known event UUID, cached actor ID or flame never bypasses it. Response fields remain exactly:

`id, actor_user_id, username, event_type, activity_date, occurred_at, published_at,
duration_seconds, flame_count, has_flame`

No exercise names, sets, source IDs, bodyweight, private notes, nutrition, evidence, payments,
financial data, plan/workout names or reactor identities are exposed. Unrelated accounts see no
rows. Self access needs admission and a valid event but no friendship receipt.

Flame mutation retains Phase 1's graph pair lock followed by a fresh authorization SELECT. Graph
writers take that same lock. At READ COMMITTED, the VOLATILE PL/pgSQL operation's post-lock SELECT
gets a new snapshot, so a committed removal while waiting is rechecked. A concurrent source
retraction/deletion either cascades an earlier flame or makes its FK insert fail; no orphan flame
can survive. Duplicate Finish calls serialize on the source row; unique event/session and flame
PKs protect retries. The receipt capture does not add a per-friend network round trip.

PostgreSQL references: [MVCC/isolation](https://www.postgresql.org/docs/18/transaction-iso.html),
[function snapshots](https://www.postgresql.org/docs/18/xfunc-volatility.html).

These are transaction visibility guarantees, not retroactive revocation of already-delivered data.
A read already in flight can use its pre-revocation statement snapshot. A deliberately long-lived
REPEATABLE READ transaction also retains its older snapshot. Normal PostgREST requests must use
fresh READ COMMITTED transactions. Cached/downloaded data on other devices cannot be erased by
SQL; a later feed UI must clear/revalidate on relationship/account changes and not present cached
protected data after failed revalidation. No such UI is shipped in this phase.

## Corrections, deletion and retries

Any UPDATE of a previously completed source that changes workout_date, started_at, completed_at,
status or bulk_profile_id permanently marks the admission retracted and deletes its event.
Flames cascade through the event FK. Reversing the correction, retrying Finish, or unrelated updates
never republishes. Same-value timestamp/date saves do not retract. Corrections of nonsensitive
set/bodyweight metadata do not change sharing state or expose that metadata. Source deletion
cascades lifecycle/receipts and event/flames. The private start helper has no resume/upsert path
that could erase a retraction or refresh an audience.

## Performance and local evidence

Capture is O(accepted friends), with one private receipt per eligible viewer per new workout.
This intentionally trades small authorization storage for exact request-lifecycle consent. A
1,000-friend local PGlite fixture measures the real start RPC, verifies exactly 1,000 receipts,
and exercises the actual authorized view and public reads. Timing is printed by the test and is
not a production latency claim. No artificial maximum friend count silently truncates consent.

The existing accepted requester/recipient and block-direction indexes serve capture/graph checks.
New indexes support viewer->session, relationship->receipt, owner->session and publication-time/UUID
pagination; existing session/event uniqueness and flame PKs serve known-event lookup and page
reaction aggregation.
Local EXPLAIN ANALYZE/BUFFERS verifies indexed receipt lookups and prints the authorized feed plan.
A relationship-leading receipt index supports relationship deletion's existing cascading FK;
its regression test verifies the chosen index and that deletion still removes the receipts.
The view's two authorization branches avoid an all-users event scan as the authorization starting
point. Feed output remains the existing bounded 20-row default (max 50), paired keyset cursor and
limit+1 lookahead. Sorting/filtering still costs work proportional to a viewer's authorized history;
production-scale history distributions and real PostgreSQL plans must be measured before feed UI
release. There are no per-friend/profile HTTP calls or raw other-user source SELECT grants.

## Local verification and unresolved release checks

`tests/community-workout-publication-database.test.mjs` applies all repository migrations to an
isolated PGlite database, seeding an active session immediately before this migration. All new
publication cases use actual production start/Finish/relationship RPCs; privileged fixtures are
explicitly limited to adversarial corruption, historical imports and large-graph setup. The old
Phase 1 test's historical event helper now seeds private lifecycle/receipts as trusted test-only
fixtures, preserving its DTO, RLS, pagination and temporal tests. It does not simulate production
publication. No Phase 1 SQL was rewritten (its SHA-256 is regression checked).

PGlite is one connection and serializes execution. The Mac has libpq client tools but no postgres
server executable; Docker's daemon is not running. Therefore true multi-session lock/snapshot races
were NOT tested. Before shared deployment/publication, run these cases on isolated PostgreSQL:

1. Hold accept uncommitted; start in a second session; commit accept before/after start commits.
   No receipt/access should result. Reverse order (accept committed before capture) should admit.
2. Hold remove or either-direction block while another session captures; commit, then check all
   list/detail/flame paths. A stale captured receipt must not grant access after commit.
3. Remove/re-request/accept while start is open, including a transaction whose now() precedes
   start; only the lifecycle actually captured and still current can grant access.
4. Hold the graph pair lock, start a flame call, commit removal/block in the lock owner, and
   release it. The waiting flame's post-lock fresh read must deny access.
5. Simultaneous Finish calls; Finish vs time correction/delete; flame insert vs retraction/delete.
   At most one event may survive, corrections must remove flames, and no deadlock/orphan may occur.
6. Repeat at higher isolation levels: fail/serialize or deny as appropriate; never promise fresh
   revocation inside a deliberately old transaction snapshot.

Serial ordering, validation failures, explicit transaction rollback, and a failure AFTER the
publication trigger are covered locally. These do not replace the multi-session checks above.

## Deployment prerequisites and rollback

No live catalog was queried. Repository contracts (including owner membership, immutable request
lifecycle identifiers, standard READ COMMITTED RPCs, private schema privileges and RLS) must be
compared to the target catalog before deployment. Phase 1 must be applied and verified first;
Phase 3A must not be used to replay a divergent/manual migration ledger. Verify definitions of all
three replaced start/repeat RPCs match the repository baseline: replacing a newer live body would
lose live-only changes. No other workout function, source grant/policy, Challenge or notification
function is replaced.

This is a one-time forward migration, not a manually replayable idempotent script: CREATE TABLE,
FUNCTION, INDEX and TRIGGER collide on replay. Apply transactionally only after independent
review and concurrency verification. New tables are empty; CREATE INDEX on the existing empty
Phase 1 event index and CREATE TRIGGER/function replacement require normal catalog/table locks.
Do not apply while long workout/schema transactions are holding locks; use an approved maintenance
window and lock timeout. No existing source/user history is rewritten.

Rollback must be a reviewed forward migration: first revoke public feed/detail/flame execution
and disable the publisher. Restore exact original start/repeat bodies, then preserve/export new
authorization records and index events before removing dependent private objects. Restore the old
private view only while public access remains disabled; do not re-enable its weaker timestamp-only
authorization for retained Phase 3A events. Do not DROP CASCADE any source or auth
object. Do not leave publishing enabled with the old timestamp-only view or leave receipts in use
with an incompatible authorizer. A privacy-safe emergency shutdown is disabling publication AND
revoking all public feed/detail/flame execution until reviewed; source workout execution must stay
available. No rollback SQL was executed or added in this phase.

## Verification results after the recorded-date privacy correction

- Publication database tests: **40/40 passed** (all 27 accepted tests plus 13 date/privacy cases).
  New coverage includes date-aware start, both repeat paths with previous/future dates, successful
  private Finish, retries/corrections, UTC/local boundaries, editable source timestamps and a
  completion on a later day. Boundary fixtures simulate trusted clocks only in the isolated test DB.
  The accepted ownership case executes the original start RPC before this migration, then verifies
  that a noncanonical owner still starts/finishes privately afterwards without admission.
  The relationship lookup uses `community_workout_receipts_relationship_idx` in EXPLAIN ANALYZE;
  the same test confirms relationship deletion still cascades its receipts.
- Focused Community publication/foundation/graph/notification, set-order, session and history run:
  **153/153 passed**.
- Full `npm test`: **1,905 passed / 1,909 total**, four failures, zero skipped. All four are existing
  `tests/phase-6-progress.test.mjs` presentation cases with fixed September 1, 2026 performances
  falling outside the runtime's current rolling three-month period. An untouched `git archive` of
  HEAD `a919f286807f5965c4cadac4b47d9ed898342bc5` reproduced the exact same four failures (**37/41**
  in that file). No Progress source/fixtures were changed to conceal those failures.
- `npx tsc --noEmit`, `npm run build`, changed-test ESLint, changed Markdown/test Prettier and
  `git diff --check` passed. SQL is validated by database execution and separate whitespace checks;
  the repository has no SQL Prettier parser. The index remains empty.
- Mechanical comparison of all three replaced RPC bodies against their original migration bodies
  confirmed that only server UUID reservation, private admission and explicit INSERT of that UUID
  differ. Existing validation/exercise/set/history logic and RPC grants are preserved.
- True multi-session PostgreSQL concurrency remains unverified, as detailed above. Independent
  review and those local multi-session checks are prerequisites before shared deployment.
