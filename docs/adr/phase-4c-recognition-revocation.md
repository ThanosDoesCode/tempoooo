# ADR: Recognition revocation and acknowledged-write recovery

Status: locally implemented candidate; native PostgreSQL schedules verified; final independent review pending.
Date: 12 December 2026. Baseline: `b8d15914377206959ba5dc9996f05167059ef732`.

## Context and supported writers

Recognition is an explicitly consented post, not a permanent achievement unlock or proof of physical
performance. Existing activity ownership and Challenge identity stay immutable. The final effective
`public.guard_activity` is in `20260906203135_29222c8c-372a-43b8-acaa-6b8731640d9b.sql`;
its trigger was created in the initial schema. It rejects both identity transfers even with a
service-role caller; no RLS bypass disables it. Current form writes create/update raw activities,
the detail route deletes them, and Planner links their IDs after a successful save. No supported
production cross-scope transfer/import writer was found. Source rekeys remain subject to existing
FK rules. SQL which disables integrity triggers is outside this product contract.

## 1. Revocation without reversing parent/child locks

**Problem.** The previous membership AFTER trigger locked Challenge after deleting a membership.
Pending cancellation locks Challenge first, then deletes memberships through a cascade. Each can
wait for the other. On an empty future Challenge the existing streak freeze performs no writes,
so the added parent lock creates a new dependency even when recognition creation is OFF.

**Computer science concept.** This is a wait-for cycle, commonly called a deadlock. Transactions keep
locks until they finish. Sorting locks later cannot undo an incompatible lock acquired earlier.
BEFORE ROW does not mean before PostgreSQL has locked the target row.

**Decision and code.** In the unapplied `20261212120000_community_recognition.sql`, add a dedicated
owner/Challenge advisory transaction lock using a distinct hash prefix and seed 4405. Publication acquires Challenge,
then intent, then revocation, then creates the post/receipts. Membership loss already owns its
membership tuple and acquires only revocation then posts. It does not acquire Challenge afterward.
The existing owner-wide action lock (4404), auth and friendship-pair locks are not used by this
membership hook. It retracts and deletes flames transactionally, including for a first publication
racing with a leave. Leave/rejoin never restores a tombstone.

**Alternatives.** Reusing publication's owner-wide lock would introduce a possible three-way cycle
with cancellation. Removing all serialization or skipping empty-post scopes could miss first
publication and let a later rejoin restore access. Changing the public leave/cancel writer contract
is larger than recognition and was not approved. A new revocation table could work but requires
additional row lifecycle/FK cleanup; a separate advisory key needs no extra stored data. The hash is a contention key, not an authorization identity; collisions can add contention and are not treated as an access grant.

**Tests and limits.** PGlite checks permanent member-loss retraction/restoration, sequential
leave/cancel, profile/auth cascades and private helper privileges. The prepared psql runner compares
baseline, exact reviewed candidate and resolution using the same two independent sessions and
observed blocking PIDs. Native PostgreSQL 17.12 execution reproduced the historical deadlock and
completed the baseline and corrected schedules. This verifies the specific fix, not universal deadlock freedom.

## 2. A fresh decision after waiting

**Problem.** Memberships can be inserted or have `joined_at` changed in another Challenge while a
confirmation waits. A lock on Challenge A does not lock those other rows. A preview is also not a
certificate that the same scope/date is still valid ten minutes later.

**Concept.** Time-of-check/time-of-use and database snapshot consistency. A read can be correct when
performed but too old when later used to authorize a write.

**Decision.** After all relevant waits, one publication statement observes server time and checks
latest/unique membership, frozen start, catalogue/version/copy, local-day cutoff, intent expiry and
source threshold. `community_recognition_context_valid` is a plain snapshot reader, not another
parent-lock acquisition. Audience capture uses the same statement snapshot and requester-bound
lifecycle receipts. Source correction is still serialized by the existing Challenge writer lock;
publication does not request activity/member tuple locks after taking that boundary.

**Trade-off.** A concurrent new membership committed after the decision snapshot does not rewrite a
post's original selected scope. Globally locking every membership would cost more and add deadlock
edges. The declared display timezone determines the observed local date; it is not verified physical
location. Real midnight crossover is not simulated by pretending a client cutoff is trusted.

**Evidence.** Existing/new PGlite tests reject stale scope/day/catalogue consent, ambiguous latest
membership, inserted latest membership and `joined_at` changes. The psql harness prepares a barrier
that holds revocation while another connection changes the latest membership before final capture.
Both INSERT and UPDATE schedules passed on native PostgreSQL 17.12 after the observed lock wait.

## 3. Preview requests must not arrive out of order

**Problem.** The former UI could change the selected bundle while blocked but retain the old intent.
A slow previous request could also arrive after a new selection, cancellation or unmount.

**Concept.** Async race conditions and generation fencing. Completion order is not request order.
Transport cancellation is useful but cannot be the only check because a server/transport may finish
anyway.

**Decision.** `CommunityRecognitionShareDialog.tsx` synchronously clears the confirmable ref when
selection changes, increments a generation, aborts the old request and checks generation/open/alive/
AbortSignal on completion. Both client API and UI check selected disclosure and named achievement
code. Blocked controls cannot change selection. Independent reopen resets generic. Expiry prevents
new submission, but does not prevent resolving a previously consented uncertain request.

**Alternatives.** Disabling selection until every request finishes is simpler but less responsive;
we instead permit replacing a pending preview safely. Trusting only React state leaves a short
batched-render window; the synchronous ref closes that window. Timers alone are insufficient after
mobile suspension, so confirmation also checks time immediately before submission.

**Evidence.** Authored UI handlers are tested for blocked controls, late/aborted responses,
cancel/reopen, mismatched named codes, expiry and recovery after unmount. Named-width fixtures check
markup contracts; actual Safari/iPhone geometry/touch behavior remains unverified.

## 4. Recovery tokens belong to an account

**Problem.** A component ref disappears on navigation, losing the original retry token. A fresh
request can conflict with a server transaction whose response was lost.

**Concept.** Idempotency and identity-scoped state. A retry should repeat one request, not create a
second action. Server acknowledgement and transport acknowledgement are different events.

**Decision.** Keep only intent/request UUIDs in a disabled QueryClient entry under account + Challenge

- catalogue code, with initialData null and no GC during SPA navigation. No public/private preview
  payload is written to persistent storage. Account reset clears the entry. An uncertain reopen offers
  the same request, without pretending a fresh generic preview was its original consent. The server
  looks up durable request outcomes before checking intent expiry or creation capability.

**Trade-off.** Hard reload clears this in-memory recovery entry. Fresh owner status and server claim
uniqueness still prevent duplicate posts; an unknown outstanding operation may need another explicit
status check. Durable browser storage was rejected because it adds retention/account cleanup risk.
Existing server idempotency remains authoritative across devices; client state never authorizes
publication or proves a post exists.

**Evidence.** UI unmount/reopen preserves the token after expiry, account reset removes it, another
account cannot save/reuse it, and backend retries recover the original event/state while creation
is disabled. No mutation is automatically retried.

## 5. A saved write must not become an endless paused refresh

**Problem.** TanStack Query can pause a read while offline. Awaiting that read without a bound can
hold the shared mutation lock indefinitely after the write has already committed. Invalidation
alone may also reuse an initial no-cache status fetch that started before the write.

**Concept.** Separate transaction acknowledgement from cache synchronization; fence stale reads and
bound resource lifetime. Invalidating a key is not equivalent to cancelling its current transport.

**Decision.** `community-feed.ts` keeps the existing single account-wide mutation boundary. Feed and
owner-status reads share its generation. Cancel with `revert:false`, reset before/after the write,
then start fresh authorized reads. `revalidateCommunityRead` observes offline/paused state and has
one 10-second deadline. Failure clears/cancels protected data and releases the boundary, returning
the known write outcome with `refreshFailed`. Recognition APIs no longer perform a separate,
potentially reused owner-status refresh outside the boundary. An acknowledgement callback can
show “Shared; refreshing activity” before read completion.

**Alternatives.** Optimistic counts/state can lie after server rejection; retrying the mutation to
refresh risks duplicates; background polling adds unnecessary traffic. The chosen design performs
reads only and uses the existing focus/reconnect/manual recovery behavior. Cancellation errors
from another account/relationship still fail closed rather than returning private old-account data.

**Evidence.** Real QueryClient/QueryObserver tests use deferred transports, an initial no-cache
status request, post-ack feed/status offline transitions and late responses. They assert confirmed
outcomes, lock release, cleared payloads, no reused stale status, no duplicate write and fresh reads
before recovery. Prior feed cancellation/reaction/offline tests continue to run.

## Performance and baseline risks

The 2,000-activity fixture measures note-only update, predicate-changing distance update with no
active recognition, and grouped correction with six claims. No speculative indexes were added.
PGlite costs are not production server latency. Membership loss cannot skip the revocation boundary
merely because no post is currently visible.

Existing activity tuple -> Challenge locking, arbitrary multi-row statement lock order, parent
cascades and streak/notification FK locks are baseline risks, not proven fixed by this ADR. The
existing guards and source-writer architecture are unchanged. Multi-statement administrative work
that disables integrity triggers is not a supported transfer protocol. Known PostgreSQL errors
40001/40P01 must be reported/rolled back, never treated as success.

## Native PostgreSQL verification — 12 December 2026

The user installed PostgreSQL 17 through Homebrew. Preflight and actual server query both verified
**PostgreSQL 17.12 (Homebrew), server_version_num 170012**, aarch64, Apple clang 21.0.0, 64-bit.
Node was v24.20.0. Default transaction isolation was **read committed**. No Homebrew service was
started and no dependencies were installed during verification. This is not a verified production
server version; match the shared server major separately before release.

```sh
TEMPO_PG_BIN="$(brew --prefix postgresql@17)/bin" node scripts/test-community-recognition-postgres.mjs --check
TEMPO_PG_BIN="$(brew --prefix postgresql@17)/bin" node scripts/test-community-recognition-postgres.mjs > /private/tmp/tempo-recognition-real-postgres.log 2>&1
```

The default reviewed source is the exact hash-checked snapshot in
`tests/fixtures/community-recognition-reviewed.sql`. It is historical test data, never part of the
production migration runner. It preserves the independently reviewed unapplied migration bytes so
the harness does not depend on a Desktop artifact being retained. Alternatively pass
`--reviewed-migration` with that exact raw SQL. The baseline uses committed HEAD migrations; the
runner requires the approved baseline HEAD, so an eventual commit needs an explicit reviewed
baseline update before reusing it.

The runner rejects inherited PG/database credential variables without printing their values, and
accepts no host/URL option. It creates a new empty cluster under a generated `/private/tmp` root,
uses only its own Unix socket, disables TCP listeners, uses fake auth/storage fixtures and no env
files. Each session has a distinct server PID and bounded statement/lock waits; deterministic
barriers observe `pg_blocking_pids`/`pg_locks`. It applies migrations only to its own newly created
fixture databases. A marker guards cleanup of only its own processes/temporary root. Preflight never
creates a cluster. No installation, remote call, migration runner or production connection is hidden
in the harness.

### Actual results and synchronization

The final native run completed **38 cases**, observing **32 lock waits** and recording **36 final-state
snapshots** plus transaction acknowledgements and server error logs. The run lasted from
17:09:44Z through cleanup at 17:10:04Z. Exact logs are in the requested Desktop verification artifact.

- Baseline leave/cancel: cancel PID 19807 waited for leave PID 19809; both committed.
- Historical reviewed candidate: leave PID 21030 waited for cancel PID 21028, whose cascade then
  closed the dependency cycle. PostgreSQL raised **40P01**. This was an actual two-session deadlock,
  not a fabricated timestamp fixture or an expected authorization rejection.
- Corrected candidate: cancel PID 22249 waited for leave PID 22251; both committed without deadlock.
- Both commit orders passed for correction, membership loss/restoration, withdrawal/flame,
  removal/publication, source delete/rekey/bulk/date changes and account/profile erasure/publication.
  Latest-membership INSERT and UPDATE while publication waited were rejected from the fresh snapshot.
- Duplicate confirmations preserved one outcome. Reverse-direction re-friending with a reused token
  did not restore known-ID/flame access. Source/publication rollbacks and an explicit later retry
  preserved atomicity and idempotency. Blocking before final audience capture withheld friend access.
- Multi-Challenge bulk correction versus flame passed with existing immutable source identity guards.
- Actual service cancellation with a remaining activity rejected with **P0001 / Not authenticated**
  in baseline, historical and corrected variants: the pre-existing source DELETE guard sees empty
  auth.uid() on the service-only explicit-caller RPC. Rows remained unchanged. Both cancellation/
  publication orderings rolled back that expected rejection without losing the valid post. This is
  a verified pre-existing writer limitation, not a recognition defect, and was not repaired here.
- Three successful cascade cases were **sequential**, not concurrency claims: two account erasures
  after relationship removal, and Challenge deletion after source removal. The remaining three
  baseline service-cancellation compatibility checks were also sequential. All other 32 cases used
  independent sessions with held transactions/barriers. Successful Challenge deletion retained the
  permanent recognition tombstone; auth erasure removed owner-scoped state.

### Harness corrections, without weakening authorization

Native execution exposed test infrastructure assumptions that PGlite did not exercise:

1. Each bootstrap/migration file must run in a single transaction (`psql --single-transaction`,
   ON_ERROR_STOP), because existing migrations use LOCK TABLE. This affects disposable fixtures only.
2. Void RPC output becomes JSON null explicitly; blank psql output is not treated as a missing row.
3. The empty pgpass fixture uses mode 0600. No credentials are loaded.
4. Friendship removal's existing FOR UPDATE conflicts with the receipt FK's KEY SHARE while
   publication is uncommitted. The harness now observes that wait, commits publication, then lets
   removal finish and verifies revoked access. Waiting for removal before releasing publication
   was an impossible test schedule, not a production deadlock.
5. Logs now include server configuration, transaction commands and allowlisted final source/post/
   receipt/flame/request states. Added rollback, lifecycle, baseline cascade and both-order coverage.

No production SQL or frontend correction was necessary from these native results. The historical
fixture and current production migration hashes remain identical to their reviewed versions.

### What these tests mean

`initdb` creates brand-new system tables in a generated temporary directory. `pg_ctl` starts only
that cluster, with TCP disabled and a private Unix socket. Fake auth/storage and repository SQL are
loaded into three fresh databases. Cleanup stops that exact server and deletes its marked root;
there is no connection to an existing/shared database. The final root
`/private/tmp/tempo-recognition-pg-fCnn2n` was stopped and removed.

Independent psql processes have independent backend PIDs and transaction snapshots. A single
connection cannot reproduce two transactions holding conflicting locks. Barriers deliberately hold
one transaction at the critical boundary; `pg_blocking_pids` and `pg_locks` confirm the second really
waits before the first commits/rolls back. These are coordinated race schedules, not random load.

PostgreSQL builds a wait-for graph when lock waits exceed deadlock_timeout (250ms here). A cycle
means neither transaction can proceed; PostgreSQL aborts one statement/transaction with SQLSTATE
**40P01 (deadlock_detected)**. The application must roll back, not claim success. Bounded lock_timeout
(5s) and statement_timeout (8s) prevent an unobserved hang; a timeout is not a passed deadlock test.
Expected 22023 eligibility and 42501 authorization rejections are asserted separately.

Unit/behavior tests exercise isolated logic and UI/query state. Database integration tests exercise
functions, triggers, constraints and authorization in a database. Concurrency integration tests add
independent transactions and deliberately chosen interleavings. PGlite remains valuable for broad
contracts, but cannot substitute for this native multi-session lock evidence.

Passing these schedules proves only their asserted outcomes under PostgreSQL 17.12 READ COMMITTED.
It does not prove universal deadlock freedom, production schema parity, arbitrary bulk-DML ordering,
real midnight rollover, SERIALIZABLE behavior, crash recovery, scale/latency, or iPhone layout. Account/
profile erasure was concurrent in both orders; successful Challenge deletion with no remaining
source was sequential; cancellation with source was rejected consistently with baseline. Existing
source tuple/parent/FK lock risks outside the recorded schedules remain out of scope.

## Unchanged release restrictions

No shared schema verification, remote operations, operational migration execution, feature
activation, assistant-installed dependencies, commits or deployment occurred. Backend creation and frontend recognition
remain OFF. Native verification passed for the recorded schedules; shared-schema/migration-ledger compatibility, physical
mobile/PWA checks and independent review remain mandatory. Preserve the four dated Progress failures
for Phase 5A and all unrelated notification/cache/Hook follow-ups. Never roll back to requester-blind
authorization or erase tombstones to permit re-sharing.

## Verification checks after harness corrections

Focused regressions: 1,057/1,057 across 48 files. Complete suite: 2,269/2,274; four known date-dependent
Progress failures and one known intermittent notification timing failure. The notification file
passed 42/42 on an unchanged isolated rerun and passed in the focused run. TypeScript, production
build, candidate-file ESLint, Prettier and whitespace checks passed. Full native logs, prior failed
harness attempts, source hashes and exact diffs are preserved in
`~/Desktop/tempo-phase4c-postgres-verification.txt`. These test failures were reported, not repaired
or removed from this task's result.
