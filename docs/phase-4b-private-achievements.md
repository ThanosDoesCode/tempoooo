# Phase 4B — private derived achievements

## Scope and catalogue

`achievement-catalogue.ts` defines 24 stable IDs, names, descriptions, icons, metrics,
units and approved provisional thresholds. `achievements.ts` aggregates existing
canonical evidence and derives locked/unlocked/unavailable presentation without
persistent unlocks. `AchievementCollection` renders it; the private route is
`/bulk/progress/achievements`, reached from Progress Overview with contextual Back.
There is no primary-navigation addition, celebration, notification or publication.

22 definitions are supported. Discipline (12 weeks) and Unstoppable (26 weeks) remain
unavailable: the existing server streak's historical best is composite Train/Eat/Run,
and its frontend exposes only eight recent week tiles, not complete training-only
streak history. It cannot safely prove a historical training-only longest streak.
No current-streak substitute, inferred training streak, new RPC or second streak
engine is introduced. Their definitions remain visible with the explanation.

The overall summary counts the 22 supported milestones only and explicitly states
that two training-streak milestones are unavailable. It is withheld when any supported
category lacks complete evidence. No 24-achievement completion percentage is fabricated.
Next milestone is the next calculated locked definition in each supported category.

## Eligibility and dates

Strength reuses `collectCompletedWorkouts` and `recordedLegacyWorkouts`:
normalized status=completed counts once per session ID, including bodyweight sessions
and sessions finished with skipped sets under existing completion rules. Active sessions
are excluded. Non-draft Legacy logs with recorded positive reps qualify through the
existing adapter; empty/draft Legacy logs do not. Gym checkboxes are not achievements.
Two normalized workouts on one day count twice; Legacy and normalized rows are never
merged solely by date. This is the existing recorded-history policy, not proof of distinct
physical workouts or independently verified exercise success. Counts/goal/streak rules
elsewhere are unchanged.

Active weeks use the existing `groupWorkoutWeeks` Monday–Sunday bucketing over that same
completed-workout collection. One or more qualifying workouts makes an active week,
including the current week. Weeks need not be consecutive and do not imply that a
historical weekly goal was achieved. No present goal is extrapolated into past weeks.
The grouping helper is made generic over its existing date field; its math is unchanged.

Running/cycling reuse Phase 4A `eligiblePrivateActivities`, `runningPeriodStats` and
`cyclingPeriodStats`. The eligibility adapter is extracted unchanged from the record
helper so its authenticated-user/range/positive finite-distance/dedup rules cannot fork.
Missing duration does not invalidate recorded distance. Only raw distance enters progress;
Challenge equivalent/qualification fields never enter achievements. Distances are compared
at their stored 0.01 km precision to avoid floating-point threshold misses. Threshold
support dates are the first crossing in currently eligible recorded history, not actual
occurrence verification or artificial historical unlock timestamps. Current Challenge
start/end and raw recorded scope are visibly included; its ID remains internal to
evidence/query scoping. No account-lifetime endurance read.

Corrections, deletion and historical imports recompute evidence, progress and supporting
recorded dates. A previously unlocked derived milestone can become locked. No record is
written to retain it and no toast fires when opening, reconnecting or importing history.

## Reads, isolation and cost

The new route follows the existing bounded Bulk-entry pattern, so it selects the authorized
fitness profile without prefetching/signing photos or loading targets, nutrition or notes.
All existing historical routes retain full compatibility hydration. Today is unchanged.
If the complete profile-selected Legacy snapshot is already loaded, achievements reuses
its workout portion and does not issue another Legacy query. Otherwise the bounded
`bulk_workouts(day,payload)` query drains existing ascending keyset pages to empty. It is
keyed under registered `bulk-training-sessions` with profile/account identity and uses
AbortSignal plus pre/post-page auth revision checks. No new cache-reset root is needed.

Normalized sessions reuse the exact Phase 4A complete history query/key and hydration.
There is no per-achievement/per-exercise query, full PR derivation, persistent memo,
subscription, polling or new dependency. Current-Challenge activities reuse the exhaustive
Phase 4A Endurance reader to empty; its account/Challenge/range key prevents scope mixing.

`useMyChallenge` is now account-keyed, guarded by auth revision before/after session and
membership reads, and consumes AbortSignal. It still performs the same bounded membership
read and preserves RLS/scoring semantics; all its mounted consumers share one canonical
account key. Session-read errors are not mistaken for a successful absent Challenge.
An observed account mismatch fails closed even when a transport ignores cancellation.
Existing root account cancellation/reset continues to apply to `challenge` and
`bulk-training-sessions`. Source mutations use the existing root invalidations; a refreshed
Legacy store supersedes any disabled history-query cache on later entry.

Readiness uses the committed private-history helper independently for workout/Legacy,
Challenge lookup and activity data. Initial paused/disabled/failed reads cannot imply
locked zero-progress milestones. A successful empty result can. Validated private caches
remain usable during offline/error revalidation with an explicit notice. Current account
and Challenge identity must still match. No Community-style online-only access rule.

## Limitations and review

No training-only longest-streak contract exists; those two milestones require a separately
approved source/definition. Case/identity/load semantics remain in Phase 4A. Duplicate
transport IDs can be deduplicated; duplicate physical workouts under different IDs cannot
be proven. Recorded dates and logs are user-entered evidence, not GPS/lift verification.
The user still controls editing/removing history. This does not encourage daily attendance,
max-load attempts, extra volume or public competition. Physical iPhone/PWA checks remain
necessary beyond isolated responsive fixtures. No migrations, live operations or deployments.
