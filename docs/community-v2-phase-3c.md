# Community V2 Phase 3C: newly logged Run/Ride feed

Repository-only candidate. No remote database, migration runner, feature activation, commit,
push or deployment is part of this work. Existing Phase 1 and Phase 3A migrations are unchanged.

## Product meaning

"Logged a run" / "Logged a ride" means a newly authenticated source insert observed by the
server. It does not establish physical occurrence, GPS verification, actual start/end time, or
exact friendship acceptance commit time. Existing Challenge recording, qualification, evidence,
scoring, auditing, notifications and Planner linking are unchanged. Raw distance is shared;
Challenge equivalent/qualifying kilometres are not.

The automatic friends-only policy captures only friendships visibly accepted in the capture
statement snapshot whose recorded acceptance calendar date is BEFORE the observed logging day.
Same-day acceptance is excluded. Both dates use the validated stored Challenge timezone captured
at insertion. This reduces same-day ambiguity but cannot verify a user's selected date or physical
activity. Legitimate late/backdated logs stay private. A physically old activity entered with today's
date can still qualify: there is no independent occurrence evidence. Distinct source UUIDs cannot
deduplicate the same physical activity.

## Capture, identity and correction

`20261211120000_community_run_ride_publication.sql` adds:

- Private RLS-enabled logging lifecycles: source UUID, authenticated owner, server clock observation,
  validated timezone, observed local date, admission decision and permanent retraction timestamp.
- Private RLS-enabled friendship receipts: source UUID, viewer, relationship, requester identity and
  actor-scoped request UUID. Viewer/source and relationship-leading indexes accompany the PK.
- Nullable unique Challenge source on the existing thin event index. Exactly one of workout/session
  or Challenge/activity source must exist. Existing workout unique FK and publication are preserved.

An AFTER INSERT trigger uses one data-modifying CTE to capture the observation, admission, accepted
friendship receipts and publication. Invalid timezone becomes null context/withheld admission, not
an exception from Community. Existing Challenge validation may itself reject malformed timezone
contexts; this migration does not relax that behavior. The private observed timestamp never uses
client-suppliable `created_at`, editable dates or `updated_at` as occurrence evidence.

No existing rows are scanned for publication, and UPDATE has no admission path. A pre-migration,
backdated or otherwise withheld source remains withheld after edits. Trusted imports without an
authenticated actor are not admitted. There is no separate current-day authenticated import path:
a new authorized current-day insert is semantically a newly logged activity, regardless of which
client submits it. Reserved Strava fields do not establish provenance.

BEFORE UPDATE permanently retracts on type/date/distance/duration or identity changes, deleting the
event and flames transactionally. Private-note/evidence-only edits keep sharing state. ON UPDATE
CASCADE source/lifecycle/receipt FKs preserve previously permitted source rekey operations, while
retraction survives the rekey. ON DELETE CASCADE removes lifecycle, receipts, events and flames.
Deletion/reinsertion is a genuinely new source insertion, with a NEW random event identity and
fresh receipts; old reactions and visibility never return. Existing unrelated source FKs may still
restrict rekeying, exactly as before. Unique source references deduplicate publication, not two
separately saved source rows. No client publisher or explicit publish RPC exists.

## Authorization and lifecycle identity

Request IDs are unique only within the requesting actor (`private.community_send_receipts` has
PK(actor_id,request_id)). Run/Ride receipts therefore bind requester_user_id as well as relationship
and request IDs. Current accepted status, correct pair, recorded acceptance boundary and both-direction
blocking are checked for every list/detail/known-ID/flame access. A reverse-direction reuse cannot
match an older receipt. Same-requester retries cannot restart a consumed lifecycle.

All new tables have RLS enabled, no PUBLIC/anon/authenticated access, and service-role grants only.
New private views/helpers are not client callable. Public v2 RPCs use auth.uid(), SECURITY DEFINER,
empty search_path and authenticated/service-role execute grants; no supplied viewer or actor.
Current graph authorization lives in the safe private views, independent of frontend cache checks.
Privileged service-role/manual writes remain trusted administrative boundaries.

### Workout receipt requester hardening

The unapplied Phase 3C migration adds nullable `requester_user_id` to the existing private workout
receipt table. The private start-capture helper records `r.requester_id` in the SAME CTE statement
snapshot as relationship ID and request UUID. The existing authorization view now also requires
`r.requester_id = receipt.requester_user_id`, preserving its owner/self branch and every existing
pair, timestamp, accepted-status, blocking, completion, ownership and retraction condition.
The helper retains its noncanonical-owner skip, SECURITY DEFINER, empty search_path and private
execute revocations; table grants/RLS and public API/DTO contracts remain intact. Committed Phase 1
and Phase 3A migration files are unchanged.

There is NO backfill from current relationships, send receipts or notifications. Actual pre-hardening
receipts stay NULL and fail closed for friend access, even if the current graph happens to match.
This deliberately withholds old shared-workout visibility where provenance is unknown; original
sources, event UUIDs, private owner history, reactions and owner/self feed access are preserved.
Old in-progress sessions resume/finish normally with their original NULL receipts and never recapture
friendship eligibility. New starts capture complete identity. This is API-shape compatible, not an
assertion that old friend visibility remains identical.

Migration-boundary tests create completed sources/reactions and an in-progress session with the real
Phase 3A capture helper BEFORE the new field exists. Post-migration tests verify NULL provenance,
source/event/reaction preservation, owner access, denial across v1/v2 list/detail/both flame actions,
no recapture on resume/finish, and owner date/time correction/deletion. Reversed token reuse is tested
in both original requester directions using explicit trusted timestamp-overlap fixtures. These tests
prove denial predicates, NOT real multi-session exploit reproduction. Real PostgreSQL verification
remains mandatory before backend release. Rollback must NEVER restore requester-blind authorization.

### Phase 5 follow-up: notification request-lifecycle deduplication

Community notification keys currently omit requester identity: the unique event index/dedupe key
use relationship ID, request UUID and kind. On a reverse-direction pending request reusing that UUID,
the notification trigger's same-request-ID early return can suppress the received event; later accepted
event insertion can collide with the old direction. This is a separate notification lifecycle issue,
not an inbox RLS bypass. No notification migration, trigger, rendering or behavior is changed here.
Phase 5 must review actor-bound lifecycle deduplication and its old-row compatibility independently.
Current graph state or collision-prone notification history must not be used to fill old workout
requester identity.

## API and frontend compatibility

Existing `list_community_activity_events` and `get_community_activity_event` definitions remain unchanged and return workouts only. The internal workout
view intentionally tightens requester identity without changing its output columns. New `_v2` list/detail RPCs return workout/run/ride
DTOs using the same paired timestamp/UUID descending cursor and bounded page/page-level flame query.
`set_community_flame(_event,_enabled)` retains its external signature/idempotent desired-state
semantics and pair lock/recheck, extending actor lookup and authorization to both source contexts.

Allowlist: event/actor UUIDs, safe username, kind, recorded date, preserved workout occurred_at
(or NULL for Run/Ride), server publication time, recorded duration, raw Run/Ride distance, valid
run pace or ride speed, flame count and own reaction. No Challenge/source row IDs, notes, evidence,
URLs, GPS/location, verification identifiers, qualification values, bodyweight, nutrition or money.
Unknown timing stays NULL and the card says timing/pace/speed unavailable.

`VITE_COMMUNITY_RUN_RIDE_ENABLED` requires EXACT `"true"` beneath the existing feed gate. Both are
unchanged/disabled by default; no environment files are changed. Disabled capability retains the
v1 RPC/key. Enabled uses the v2 RPC and `["community",account,"feed","v2"]`. Existing feed-prefix
account/relationship cancellation/reset covers both versions. Missing v2 backend fails closed;
there is no silent fallback claiming mixed data is available. The gate controls reads, not capture.

The discriminated union/parser explicitly strips extra response fields. Same component renders all
three variants, with raw distance, duration and min/km or km/h for Run/Ride, and unchanged workout
occurrence semantics. Dates stay calendar dates; relative time says "Shared". No private source
lookups, new routes, dependencies, polling, timers or subscriptions were added.

Existing Phase 3B auth/relationship generation guards, account-wide mutation lock, no optimistic
counts/retries, cancellation with revert:false/reset, fresh post-ack read and paused/offline hiding
remain intact. Versioned observer tests exercise cancellation and failure cleanup. Uncertain writes
may have committed; refresh does not automatically retry them. Already-delivered cross-device data
cannot instantly be erased; fresh server revalidation is required on focus/reconnect/remount/refresh.

## Locks, performance and verification limits

Existing Challenge BEFORE writer lock and guards remain untouched. Community takes no pair locks
on insert; capture is set-based. Receipt relationship FKs acquire key-share locks and can wait behind
existing graph FOR UPDATE operations. Current graph writers do not acquire the Challenge writer
lock; no new cycle was identified in the inspected paths. Source update/deletion holds source locks
then lifecycle/event/flame locks. Flames keep the existing pair lock before authorization and event
FK insertion; there is no source writer waiting on that pair lock. Arbitrary future RPC transactions
and lock upgrades must be reviewed separately.

These are code-path/lock-order observations, not real concurrent PostgreSQL measurements. MVCC
visibility (including uncommitted acceptance), waiting FK rechecks, deadlocks and overlapping source
correction/flame races need real multi-connection PostgreSQL integration before backend release.
PGlite uses one local connection and cannot substantiate those claims.

One lifecycle/event per eligible log plus up to one receipt per eligible friend means O(logs*friends)
write amplification. The existing published_at/id pagination index remains. Local tests capture
1,000 friends set-wise, verify relationship index use with EXPLAIN, and exercise 1,000 historical
source/index fixtures plus bounded pagination EXPLAIN ANALYZE. Those trusted scale/history fixtures
are not production backfill. Bounded response sizes do not prove bounded scan work; inspect plans
and representative cardinalities on isolated PostgreSQL before adding further indexes. No production
latency claim is made.

## Deployment and rollback (not executed)

Prerequisites: verify the actual target catalog/ACLs and migration ledger independently, including
Community graph, Phase 1 and Phase 3A. Repository history does not prove shared deployment. Keep
both existing flags and the new capability off. Review/apply the new migration once, transactionally,
after prerequisites. Plain CREATE statements mean manual replay is NOT idempotent. Do not edit or
replay already-applied migrations.

ALTER event table/unique/FK/check validation takes locks and may scan existing events; plan a suitable
window and lock timeout from actual cardinality. New tables are initially empty. There is no backfill
or push worker deployment. INSTALLING THIS MIGRATION IMMEDIATELY STARTS BACKEND CAPTURE for new
eligible logs, even with frontend flags off. That is a release-time sharing/consent decision.

After independent database and privacy review, deploy compatible frontend with gates still off,
then explicitly approve activation. Old frontend/v1 RPCs remain workout-only. Frontend rollback
or disabling the Run/Ride flag is safe without dropping backend storage. To stop NEW backend capture,
a separately approved operational action must disable the insert trigger; retain retraction, access
checks, receipts and existing workout protections. Do not blindly down-migrate/drop shared event
storage or restore the old flame authorization while mixed events remain.

Release disclosure must say automatic friends-only sharing of newly logged eligible runs/rides,
recorded rather than independently verified dates/timing, same-day friendship exclusion, conservative
late-log exclusions, permanent public-field correction retraction, and cross-device cache limitations.
No release/activation is authorized by this local implementation task.
