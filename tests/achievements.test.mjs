import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { performance } from "node:perf_hooks";
import { ACHIEVEMENTS } from "../src/lib/achievement-catalogue.ts";
import {
  deriveAchievements,
  strengthMilestoneEvidence,
  enduranceMilestoneEvidence,
  nextAchievement,
} from "../src/lib/achievements.ts";
import { collectCompletedWorkouts } from "../src/lib/goal-metrics.ts";
import { recordedLegacyWorkouts } from "../src/lib/workout-history.ts";
import { presentationComponent } from "./presentation-component-fixture.mjs";

const asOf = "2026-12-10";
const ready = (values = {}, dates = {}) => ({
  state: "ready",
  message: "",
  evidence: { scope: "Test recorded history", values, dates },
});
const both = (metric, value) =>
  deriveAchievements({
    strength: ready({ workouts: 0, activeWeeks: 0, [metric]: value }),
    endurance: ready({ runs: 0, rides: 0, runKm: 0, rideKm: 0, [metric]: value }),
  });
const row = (id, type, day, km, sec = null, user = "me") => ({
  id,
  user_id: user,
  activity_type: type,
  activity_date: day,
  distance_km: km,
  duration_seconds: sec,
  created_at: `${day}T12:00Z`,
  equivalent_km: 99999,
  qualifying_equivalent_km: 88888,
});

test("catalogue has 24 unique stable identifiers and every approved threshold", () => {
  assert.equal(ACHIEVEMENTS.length, 24);
  assert.equal(new Set(ACHIEVEMENTS.map((a) => a.id)).size, 24);
  for (const a of ACHIEVEMENTS)
    assert.ok(a.category && a.description && a.icon && a.unit && a.metric && a.threshold > 0);
  const thresholds = (c) => ACHIEVEMENTS.filter((a) => a.category === c).map((a) => a.threshold);
  assert.deepEqual(thresholds("strength"), [1, 10, 25, 50, 100, 250]);
  assert.deepEqual(thresholds("running"), [1, 25, 100, 250, 500, 1000]);
  assert.deepEqual(thresholds("cycling"), [1, 50, 250, 500, 1000, 5000]);
  assert.deepEqual(thresholds("consistency"), [4, 12, 26, 52, 12, 26]);
  assert.equal(ACHIEVEMENTS.find((a) => a.id === "strength.first-rep").name, "First rep");
  assert.equal(ACHIEVEMENTS.find((a) => a.id === "cycling.tour-legend").name, "Tour legend");
});
for (const definition of ACHIEVEMENTS) {
  for (const offset of [-1, 0, 1])
    test(`${definition.id} threshold ${offset < 0 ? "below" : offset ? "above" : "equal"}`, () => {
      const result = both(definition.metric, definition.threshold + offset).items.find(
        (a) => a.id === definition.id,
      );
      if (definition.metric === "longestTrainingStreak") {
        assert.equal(result.state, "unavailable");
        assert.equal(result.progress, null);
        return;
      }
      assert.equal(result.state, offset < 0 ? "locked" : "unlocked");
      assert.equal(result.progress, definition.threshold + offset);
      assert.ok(result.percent <= 100);
      assert.equal(result.recordedDate, null, "no invented completion date from a counter alone");
    });
}
test("successful empty history is locked, pending/paused/failed history is unavailable, sources independent", () => {
  const zero = deriveAchievements({
    strength: ready({ workouts: 0, activeWeeks: 0 }),
    endurance: ready({ runs: 0, rides: 0, runKm: 0, rideKm: 0 }),
  });
  assert.equal(zero.summary.total, 22);
  assert.equal(zero.summary.unlocked, 0);
  assert.equal(zero.summary.unsupported, 2);
  for (const state of ["offline", "loading", "not-ready", "error", "unavailable"]) {
    const r = deriveAchievements({
      strength: ready({ workouts: 10, activeWeeks: 4 }),
      endurance: { state, message: "Unavailable history" },
    });
    assert.equal(r.summary, null);
    assert.equal(r.items.find((a) => a.id === "strength.building-momentum").state, "unlocked");
    assert.ok(
      r.items
        .filter((a) => a.category === "running" || a.category === "cycling")
        .every((a) => a.progress === null && a.state === "unavailable"),
    );
  }
});
test("canonical workout counting keeps same-day sessions and Legacy policy, excludes drafts/active, needs no weighted sets", () => {
  const sessions = [
    { id: "a", status: "completed", workoutDate: "2026-10-01" },
    { id: "b", status: "completed", workoutDate: "2026-10-01" },
    { id: "a", status: "completed", workoutDate: "2026-10-01" },
    { id: "c", status: "in_progress", workoutDate: "2026-10-01" },
  ];
  const data = {
    workouts: {
      "2026-10-01": { date: "2026-10-01", entries: [{ exercise: "Bodyweight", reps: [8] }] },
      "2026-10-02": {
        date: "2026-10-02",
        status: "draft",
        entries: [{ exercise: "Press", reps: [8] }],
      },
      "2026-10-03": { date: "2026-10-03", entries: [{ exercise: "Press", reps: [] }] },
    },
  };
  const records = collectCompletedWorkouts({
    sessions,
    legacyWorkouts: recordedLegacyWorkouts(data),
  });
  assert.equal(records.length, 3);
  const e = strengthMilestoneEvidence(records, asOf);
  assert.equal(e.values.workouts, 3);
  assert.equal(e.values.activeWeeks, 1);
  assert.equal(e.dates["strength.first-rep"], "2026-10-01");
});
test("active weeks are non-consecutive Monday buckets, not goals or a fabricated longest training streak", () => {
  const records = collectCompletedWorkouts({
    sessions: ["2026-09-01", "2026-09-02", "2026-09-21", "2026-10-12", "2026-11-02"].map(
      (workoutDate, i) => ({ id: String(i), status: "completed", workoutDate }),
    ),
  });
  const e = strengthMilestoneEvidence(records, asOf);
  assert.equal(e.values.activeWeeks, 4);
  assert.equal(e.dates["consistency.showing-up"], "2026-11-02");
  const r = deriveAchievements({
    strength: { state: "ready", message: "", evidence: e },
    endurance: ready({}),
  });
  assert.equal(r.items.find((a) => a.id === "consistency.showing-up").state, "unlocked");
  for (const current of [0, 2, 52])
    for (const best of [12, 26, 100]) {
      const candidate = both("longestTrainingStreak", Math.max(current, best));
      assert.equal(
        candidate.items.find((a) => a.id === "consistency.discipline").state,
        "unavailable",
        "composite best/current cannot prove a training-only streak",
      );
    }
});
test("raw activity evidence separates types, dedupes IDs, includes untimed distance and excludes other users/invalid values", () => {
  const rows = [
    row("r", "run", "2026-10-01", 24.99),
    row("r2", "run", "2026-10-02", 0.01),
    row("c", "cycle", "2026-10-03", 50),
    row("invalid", "run", "2026-10-03", Infinity),
    row("negative", "cycle", "2026-10-03", -1),
    row("zero", "run", "2026-10-03", 0),
    row("other", "run", "2026-10-03", 500, null, "other"),
  ];
  const e = enduranceMilestoneEvidence(
    [...rows, rows[0]],
    "me",
    { start: "2026-10-01", end: asOf },
    "challenge-a",
  );
  assert.deepEqual(e.values, { runs: 2, rides: 1, runKm: 25, rideKm: 50 });
  assert.equal(e.dates["running.finding-pace"], "2026-10-02");
  assert.equal(e.dates["cycling.on-wheels"], "2026-10-03");
  assert.equal(e.sourceId, "challenge-a");
  assert.match(e.scope, /Current Challenge.*not lifetime/);
});
test("deletion/correction/imports recompute milestones and recorded support dates without permanent unlocks", () => {
  const a = collectCompletedWorkouts({
    sessions: [{ id: "a", status: "completed", workoutDate: "2026-10-01" }],
  });
  const evidence = strengthMilestoneEvidence(a, asOf);
  assert.equal(evidence.values.workouts, 1);
  assert.equal(strengthMilestoneEvidence([], asOf).values.workouts, 0);
  const rows = [row("a", "run", "2026-10-01", 20), row("b", "run", "2026-10-02", 10)];
  const range = { start: "2026-10-01", end: asOf };
  const original = enduranceMilestoneEvidence(rows, "me", range, "a");
  assert.equal(original.values.runKm, 30);
  const corrected = enduranceMilestoneEvidence(
    [{ ...rows[0], distance_km: 5 }, rows[1]],
    "me",
    range,
    "a",
  );
  assert.equal(corrected.values.runKm, 15);
  assert.equal(corrected.dates["running.finding-pace"], undefined);
  const imported = enduranceMilestoneEvidence(
    [row("old", "run", "2026-10-01", 25), ...rows],
    "me",
    range,
    "a",
  );
  assert.equal(imported.dates["running.finding-pace"], "2026-10-01");
  assert.deepEqual(
    enduranceMilestoneEvidence(rows, "me", range, "a"),
    original,
    "idempotent and deterministic",
  );
});
test("Challenge changes never combine old totals with a new scope", () => {
  const range = { start: "2026-10-01", end: asOf };
  const a = enduranceMilestoneEvidence([row("a", "run", "2026-10-01", 100)], "me", range, "a");
  const b = enduranceMilestoneEvidence([], "me", range, "b");
  assert.equal(a.values.runKm, 100);
  assert.equal(b.values.runKm, 0);
  assert.equal(b.sourceId, "b");
  assert.equal(b.dates["running.finding-pace"], undefined);
});
test("next milestone and overall summary include only supported calculated evidence", () => {
  const r = both("workouts", 25);
  assert.equal(
    nextAchievement(r.items.filter((a) => a.category === "strength")).name,
    "Half century",
  );
  assert.equal(r.summary.total, 22);
  assert.equal(r.summary.unsupported, 2);
  assert.equal(nextAchievement(r.items.filter((a) => a.metric === "longestTrainingStreak")), null);
});
function collection(model) {
  const { AchievementCollection } = presentationComponent(
    "src/components/AchievementCollection.tsx",
    {
      "./ui-kit": {
        Card: ({ children, className }) =>
          React.createElement(
            "section",
            { className: `card-surface p-4 ${className ?? ""}` },
            children,
          ),
      },
      "@/lib/achievement-catalogue": {
        ACHIEVEMENT_CATEGORIES: [
          { id: "strength", name: "Strength" },
          { id: "running", name: "Running" },
          { id: "cycling", name: "Cycling" },
          { id: "consistency", name: "Consistency" },
        ],
      },
      "@/lib/achievements": { nextAchievement },
    },
  );
  return renderToStaticMarkup(
    React.createElement(AchievementCollection, {
      ...model,
      onRetryStrength() {},
      onRetryEndurance() {},
    }),
  );
}
export function achievementMarkup() {
  const sources = {
    strength: ready({ workouts: 10, activeWeeks: 4 }),
    endurance: {
      state: "ready",
      message: "",
      evidence: enduranceMilestoneEvidence(
        [row("a", "run", "2026-10-01", 25)],
        "me",
        { start: "2026-10-01", end: asOf },
        "challenge-a",
      ),
    },
  };
  return collection({ ...deriveAchievements(sources), sources });
}
test("actual collection has accessible states/progress, explicit Challenge scope and no fabricated unavailable progress", () => {
  const html = achievementMarkup();
  assert.match(html, /Unlocked/);
  assert.match(html, /Locked/);
  assert.match(html, /Unavailable/);
  assert.match(html, /role="progressbar"/);
  assert.match(html, /aria-label="Building momentum progress"/);
  assert.match(html, /Current Challenge.*not lifetime/);
  assert.match(html, /training-streak milestones unavailable/);
  const sources = {
    strength: ready({ workouts: 1, activeWeeks: 1 }),
    endurance: { state: "offline", message: "Offline history" },
  };
  const offline = collection({ ...deriveAchievements(sources), sources });
  assert.doesNotMatch(offline, /% of supported/);
  assert.match(offline, /Overall progress is unavailable/);
  assert.match(offline, /Offline — no validated history/);
});
test("large-history aggregation measurement", (t) => {
  const records = collectCompletedWorkouts({
    sessions: Array.from({ length: 5000 }, (_, i) => ({
      id: String(i),
      status: "completed",
      workoutDate: `2026-10-${String((i % 28) + 1).padStart(2, "0")}`,
    })),
  });
  const rows = Array.from({ length: 5000 }, (_, i) =>
    row(String(i), i % 2 ? "run" : "cycle", "2026-10-01", 1),
  );
  const start = performance.now();
  const strength = strengthMilestoneEvidence(records, asOf);
  const e = enduranceMilestoneEvidence(rows, "me", { start: "2026-10-01", end: asOf }, "a");
  assert.equal(strength.values.workouts, 5000);
  assert.equal(e.values.runKm, 2500);
  t.diagnostic(`5000 workouts + 5000 activities: ${(performance.now() - start).toFixed(1)} ms`);
});
