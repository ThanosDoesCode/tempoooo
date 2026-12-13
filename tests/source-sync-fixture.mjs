import * as query from "@tanstack/react-query";
import * as plannerModel from "../src/lib/planner.ts";
import * as streakModel from "../src/lib/streak-model.ts";
import * as types from "../src/lib/types.ts";
import * as goalMetrics from "../src/lib/goal-metrics.ts";
import * as network from "../src/lib/network-errors.ts";
import { accountReadFixture, presentationComponent } from "./presentation-component-fixture.mjs";

export const tick = () => new Promise(setImmediate);

export function sourceObservers(t, userId = "owner") {
  const calls = [];
  const client = new query.QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["authenticated-user"], { id: userId });
  t.after(() => client.clear());
  const state = {
    workoutStatus: "in_progress",
    sleep: 6,
    distance: 4,
    activity: true,
    trainClosed: false,
    eatClosed: false,
    left: false,
    plannerError: false,
  };
  function row(profile) {
    return {
      id: "planned-workout",
      activity_type: "workout",
      planned_date: "2026-10-03",
      workout_session_id: state.workoutStatus ? "session1" : null,
      bulk_training_sessions: state.workoutStatus ? { status: state.workoutStatus } : null,
      bulk_profile_id: profile,
    };
  }
  function activityRow(profile) {
    return {
      id: "planned-run",
      activity_type: "run",
      planned_date: "2026-10-03",
      challenge_activity_id: state.activity ? "activity1" : null,
      challenge_activities: state.activity
        ? { distance_km: state.distance, duration_seconds: 1200 }
        : null,
      bulk_profile_id: profile,
    };
  }
  function request(table, selectArgs = {}) {
    const filters = { ...selectArgs };
    let single = false;
    const chain = {
      select(columns) {
        filters.columns = columns;
        return chain;
      },
      eq(key, value) {
        filters[key] = value;
        return chain;
      },
      gte: () => chain,
      lte: () => chain,
      order: () => chain,
      limit: () => chain,
      abortSignal: () => chain,
      maybeSingle() {
        single = true;
        return chain;
      },
      then(resolve, reject) {
        calls.push([table, filters.bulk_profile_id ?? filters._profile ?? userId, filters]);
        if (state.plannerError && table === "planned_activities")
          return Promise.resolve({
            data: null,
            error: Object.assign(new Error("Fixture read failed"), { status: 400 }),
          }).then(resolve, reject);
        const profile = filters.bulk_profile_id ?? filters._profile;
        const plannerRows = [row(profile), activityRow(profile)];
        const data =
          table === "planned_activities"
            ? single
              ? (plannerRows.find((r) => r.id === filters.id) ?? null)
              : plannerRows
            : table === "planner_upcoming"
              ? plannerRows.filter(
                  (r) =>
                    r.bulk_training_sessions?.status !== "completed" && !r.challenge_activity_id,
                )
              : table === "recompute_streak"
                ? {
                    current: 0,
                    best: 0,
                    this_week: {
                      week_start: "2026-09-28",
                      week_end: "2026-10-04",
                      train_active: true,
                      train_state: state.trainClosed ? "closed" : "open",
                      eat_active: true,
                      eat_state: state.eatClosed ? "closed" : "open",
                      run_active: true,
                      run_state: state.left ? "skipped" : "open",
                    },
                    recent_weeks: [],
                  }
                : table === "bulk_days" && single
                  ? { payload: { sleepHours: state.sleep } }
                  : single
                    ? null
                    : [];
        return Promise.resolve({ data, error: null }).then(resolve, reject);
      },
    };
    return chain;
  }
  const auth = accountReadFixture(userId);
  const modules = {
    "@tanstack/react-query": query,
    "@/integrations/supabase/client": { supabase: { from: request, rpc: request } },
    "@/lib/network-errors": { ...network, developmentErrorDiagnostic() {} },
    "./network-errors": network,
    "./planner": plannerModel,
    "./auth": auth,
    "./store": {},
    "./bulk-training-sessions": {},
    "./bulk-progress-query": {},
    "./bulk-progress": {},
    "./challenge": {},
    "./streak-model": streakModel,
    "./types": types,
    "./goal-metrics": goalMetrics,
  };
  const planner = presentationComponent("src/lib/planner-query.ts", modules);
  const streak = presentationComponent("src/lib/streak.ts", modules);
  const today = presentationComponent("src/lib/bulk-today-query.ts", modules);

  async function watch(options, active = true, seed) {
    if (seed === undefined) await client.fetchQuery(options);
    else client.setQueryData(options.queryKey, seed);
    if (active) {
      const observer = new query.QueryObserver(
        client,
        seed === undefined ? options : { ...options, staleTime: Infinity },
      );
      t.after(observer.subscribe(() => {}));
    }
    return () => client.getQueryData(options.queryKey);
  }
  return { client, calls, state, planner, streak, today, watch, auth };
}
