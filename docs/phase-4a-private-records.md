# Private personal records — Phase 4A

Records remain derived from complete private source history. There is no PR table,
new write, migration, achievement unlock, Community event, notification, or Today
startup read. Historical source rows and prescribed progression rules are unchanged.

## Evidence and comparisons

`personal-records.ts` retains every eligible completed non-warmup set (normal,
failure, drop, extra), source/session/exercise occurrence/set identity and order,
recorded date, separate completion time, execution mode/side, saved bodyweight,
recorded load/reps, and comparison/volume convention. Legacy identifiers are JSON
positions and are not immutable after edits/reordering. Deleted normalized exercise
IDs remain unlinked source occurrences; same-name recreated exercises do not acquire
their records. Unicode letters/numbers remain in name matching.

A first observation is a baseline. Strictly greater external recorded load is a
weight improvement. More repetitions is compared at the same previously recorded
comparable load; a new load establishes that rep baseline. Exact ties do not improve.
Estimated reference uses recorded load at one rep and existing Epley at 2–10 reps;
invalid/nonfinite/zero loads and other rep counts are excluded. Bodyweight,
assistance-ambiguous and effective-bodyweight loads cannot create estimated maxima
or comparable external-weight/rep records. Their recorded rep history remains visible.
Every eligible set participates; latest estimate, best historical estimate, baseline
change and supporting set are separate values. No estimate verifies physical strength.

Improvement events compare each session's best results against complete earlier
history, once per metric/load. Calendar grouping uses recorded workout day; completion
timestamp/source IDs order ties. Date-only Legacy evidence does not establish physical
same-day order. Lifetime detection precedes display-period filtering. Baselines and
intermediate improvements inside the same session are not celebrated. Source-linked
History badges address exact sets; Legacy keys include entry position.

## Historical bases and volume

Legacy and normalized load/volume conventions are deliberately isolated rather than
silently combined by name. Legacy pair-volume multiplication is preserved; normalized
recorded load is not doubled. Legacy effective bodyweight cannot render as normalized
added load. The saved source values are not rewritten. Existing display/deep-link
resolvers preserve unambiguous aliases; ambiguous links do not choose an arbitrary row.

The existing normalized unilateral bodyweight discrepancy is characterized, not fixed:
with saved bodyweight 80 kg and 8 reps per side at zero external weight, the PR adapter
retains 640 kg·reps per side while completed-session volume remains zero. The session
formula is unchanged. PR volume is exercise-occurrence volume with its historical
basis, not a whole-workout achievement or mechanical work. Volume comparisons never
cross incompatible conventions. Matching L/R summaries require the same session;
equal values attained on different dates are not a simultaneous performance.

## Endurance scope

Run/Ride records reuse raw Endurance helpers. The existing Endurance query expands to
this Challenge's start (or an earlier requested comparison period), still exhaustively
paged, on Endurance entry only. No account-lifetime history claim, Challenge scoring
change, conversion, GPS/segment/split inference or RLS change is made. Longest/total
include untimed distance; fastest average includes only finite valid timing and shows
supporting distance/duration. Complete weeks are Monday–Sunday; complete months are
calendar months entirely inside available history and strictly before the as-of day.
Partial first/current buckets cannot set those records. Zero-activity complete weeks/months can show zero recorded kilometres; that is
recorded-history evidence, not proof of no physical activity or an improvement event.

## Reads, invalidation and limitations

Completed-session and Endurance reads use account/profile or account/Challenge query
keys, the existing auth revision fence, AbortSignal and page/child-read checks. Failed
older pages never return partial success. An old options closure cannot refetch under
a newer auth revision. Existing account-change cancellation/reset and session/activity
root invalidation still apply. Legacy edits/imports replace store data, recomputing the
shared model. Existing history correction/deletion invalidation roots are unchanged.
There is no unscoped memoization or per-exercise request. Event folding retains only
source occurrences supporting comparison maxima, avoiding repeated full-history work
for common histories; workloads with many distinct loads still require more state.

Optional post-Finish recognition is deliberately not included. The existing Finish
handler combines mutation and refresh acknowledgement, and this phase must not change
that flow. Progress/PR/History are read-only; reopening/correcting an old workout never
triggers a just-achieved celebration.

Intentional test-contract changes: no first-session improvement badges; same-weight
rep progress is not a weight PR; estimates above 10 reps are absent; new estimate
improvements are a separate event kind; calendar PR dates use workoutDate; unknown
bodyweight basis is labelled and not estimated; incompatible Legacy/normalized histories
remain separate. Existing four date-dependent Progress fixtures are preserved. Existing
notification timing failures are reported independently, not repaired here.

Physical iPhone/PWA testing remains required. Browser fixtures do not prove physical
occurrence, resolve historical load ambiguity, or deduplicate separately logged physical
workouts. No permanent unlock/publication semantics are introduced.

## Final review corrections

Private history readiness requires a successful canonical read, not `!isLoading`.
Initial pending/paused and disabled/not-ready queries do not derive Legacy-only records,
zero totals or No challenge states. A successful empty result is distinct. Previously
validated account-scoped private caches remain available during paused/error refreshes,
with an explicit freshness notice; these are not Community-style online-only reads.
The canonical queries do not use synthetic initialData. The Legacy store is null until
all snapshot pages succeed and publishes no non-null placeholder (verified with the
actual store loader). Its existing parent-route error boundary remains responsible for
snapshot load errors. Training History and Strength/Progress consumers respect readiness.

Name-only comparison identity uses NFC-normalized, trimmed exact names. Case, punctuation,
internal spacing and combining marks are retained. Search/display aliases never authorize
numeric comparison. Empty Legacy names get source-relative occurrence identities, and
unlinked normalized history stays isolated. Known IDs remain authoritative. Ambiguous
old-link prefixes are not resolved to an arbitrary first match. Record-list performance
counts use source session identity, deduplicating repeated occurrences and sides, while
retaining distinct same-day sessions and Legacy sources; workout-goal/streak counts are
unchanged.

Endurance alone now drains the existing keyset transport until an empty response, including
when a lower response cap removes the lookahead row; repeated cursors fail explicitly.
This adds a final empty read. The separate pre-existing recent-feed pagination contract
still assumes its `pageSize + 1` lookahead is delivered. No shared/live API row cap was
verified, and repository config does not establish one. Tests exercise caps 7, 20, 21
and 1000 against the actual Endurance fetch/page/collector path. No shared Challenge feed,
RLS, scoring or recording architecture is rewritten here.
