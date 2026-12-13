import * as queryCore from "@tanstack/react-query";
import * as network from "../src/lib/network-errors.ts";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import assert from "node:assert/strict";
import { presentationComponent } from "./presentation-component-fixture.mjs";
import { privateHistoryReadiness } from "../src/lib/private-history-readiness.ts";

function fixture({
  failSets = false,
  apiCap = 1000,
  auth = { captureAuthIdentity: () => 0, assertCurrentAuthIdentity() {} },
  beforeRead = () => {},
} = {}) {
  const tables = {
    bulk_training_sessions: [],
    bulk_training_session_exercises: [],
    bulk_training_session_sets: [],
  };
  const calls = [];
  for (let i = 0; i < 206; i++) {
    const id = `session-${String(i).padStart(4, "0")}`;
    const timestamp = new Date(Date.UTC(2026, 0, i + 1, 10)).toISOString();
    tables.bulk_training_sessions.push({
      id,
      bulk_profile_id: i === 205 ? "other-owner" : "owner",
      training_plan_id: "plan",
      plan_name_snapshot: "Saved program",
      workout_day_name_snapshot: "Upper A",
      workout_day_order_snapshot: 1,
      status: "completed",
      started_at: timestamp,
      completed_at: timestamp,
      updated_at: timestamp,
      workout_date: timestamp.slice(0, 10),
      bodyweight_kg: 70,
    });
    for (let e = 1; e <= 2; e++) {
      const exerciseId = id + ":" + e;
      tables.bulk_training_session_exercises.push({
        id: exerciseId,
        session_id: id,
        exercise_name_snapshot: "Exercise " + e,
        exercise_order: e,
        execution_mode: "bilateral",
        is_bodyweight: false,
        target_sets: 8,
        target_rep_min: 8,
        target_rep_max: 12,
        notes_snapshot: null,
      });
      for (let s = 1; s <= 8; s++)
        tables.bulk_training_session_sets.push({
          // Deliberately oppose UUID/cursor order and canonical set order.
          id: exerciseId + ":" + (9 - s),
          session_exercise_id: exerciseId,
          set_order: s,
          is_extra: false,
          is_complete: true,
          set_type: "normal",
          rpe: 8,
          bilateral_weight: 20,
          bilateral_reps: 10,
          left_weight: null,
          left_reps: null,
          right_weight: null,
          right_reps: null,
        });
    }
  }
  const supabase = {
    from(table) {
      const filters = [];
      let limit = 1000,
        ascending = true,
        order = "id";
      const query = {
        abortSignal() {
          return query;
        },
        select() {
          return query;
        },
        eq(column, value) {
          filters.push((row) => row[column] === value);
          return query;
        },
        gt(column, value) {
          filters.push((row) => row[column] > value);
          return query;
        },
        gte(column, value) {
          filters.push((row) => row[column] >= value);
          return query;
        },
        lt(column, value) {
          filters.push((row) => row[column] < value);
          return query;
        },
        lte(column, value) {
          filters.push((row) => row[column] <= value);
          return query;
        },
        in(column, values) {
          calls.push({ table, inSize: values.length });
          filters.push((row) => values.includes(row[column]));
          return query;
        },
        order(column, options) {
          order = column;
          ascending = options?.ascending !== false;
          return query;
        },
        limit(value) {
          limit = value;
          return query;
        },
        then(resolve, reject) {
          calls.push({ table, limit });
          const rows = tables[table]
            .filter((row) => filters.every((filter) => filter(row)))
            .sort((a, b) => (ascending ? 1 : -1) * String(a[order]).localeCompare(String(b[order])))
            .slice(0, Math.min(limit, apiCap));
          return Promise.resolve(beforeRead(table))
            .then(() =>
              failSets && table === "bulk_training_session_sets"
                ? { data: null, error: new Error("Snapshot read failed") }
                : { data: rows, error: null },
            )
            .then(resolve, reject);
        },
      };
      return query;
    },
  };
  const api = presentationComponent("src/lib/bulk-training-sessions.ts", {
    "./auth": auth,
    "@tanstack/react-query": { queryOptions: (options) => options, useQuery() {} },
    "@/integrations/supabase/client": { supabase },
    "./network-errors": { readRetryDelay: () => 0, shouldRetryRead: () => false },
  });
  return { api, calls };
}

test("completed history hydrates every snapshot beyond the response cap with bounded owner-scoped cursor pages", async () => {
  const { api, calls } = fixture();
  const rows = await api
    .completedBulkTrainingSessionsQueryOptions("owner", "2000-01-01", "2999-12-31")
    .queryFn();
  assert.equal(rows.length, 205);
  assert.equal(new Set(rows.map((s) => s.id)).size, 205);
  assert.equal(rows[0].id, "session-0204");
  assert.ok(
    rows.every(
      (s) =>
        s.bulkProfileId === "owner" &&
        s.exercises.length === 2 &&
        s.exercises.every((e) => e.sets.length === 8),
    ),
  );
  assert.equal(
    rows.reduce((sum, s) => sum + s.exercises.reduce((n, e) => n + e.sets.length, 0), 0),
    3280,
  );
  assert.deepEqual(
    Array.from(rows[0].exercises[0].sets, (s) => s.order),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
  assert.ok(calls.filter((c) => c.limit != null).every((c) => c.limit === 200));
  assert.ok(calls.filter((c) => c.inSize != null).every((c) => c.inSize <= 50));
  assert.ok(
    calls.filter((c) => c.table === "bulk_training_sessions" && c.limit != null).length >= 2,
  );
});

test("history reads propagate snapshot errors instead of silently returning incomplete totals; date counts keep user isolation", async () => {
  const failing = fixture({ failSets: true });
  await assert.rejects(
    failing.api
      .completedBulkTrainingSessionsQueryOptions("owner", "2000-01-01", "2999-12-31")
      .queryFn(),
    /Snapshot read failed/,
  );
  const { api } = fixture();
  const counts = await api
    .completedSessionDatesQueryOptions("owner", "2000-01-01", "2999-12-31")
    .queryFn();
  assert.equal(counts.length, 205);
  assert.equal(new Set(counts.map((s) => s.id)).size, 205);
  assert.ok(counts.every((s) => s.id !== "session-0205"));
  const other = await api
    .completedBulkTrainingSessionsQueryOptions("other-owner", "2000-01-01", "2999-12-31")
    .queryFn();
  assert.equal(other.length, 1);
  assert.equal(other[0].bulkProfileId, "other-owner");
});

test("All-time workout snapshots exhaust short server-capped pages with no fabricated start date", async () => {
  const { api, calls } = fixture({ apiCap: 73 });
  const rows = await api
    .completedBulkTrainingSessionsQueryOptions("owner", null, "2027-01-01")
    .queryFn();
  assert.equal(rows.length, 205);
  assert.ok(
    rows.every(
      (session) =>
        session.exercises.length === 2 &&
        session.exercises.every((exercise) => exercise.sets.length === 8),
    ),
  );
  assert.equal(new Set(rows.map((row) => row.id)).size, 205);
  assert.ok(
    calls.filter((call) => call.table === "bulk_training_sessions" && call.limit).length >= 4,
  );
});

function actualAuth() {
  return presentationComponent("src/lib/auth.ts", {
    react: {},
    "@tanstack/react-query": queryCore,
    "@/integrations/supabase/client": { supabase: {} },
    "@/lib/browser-data": {},
    "@/lib/network-errors": network,
    "./in-app-back": { observeNavigationIdentity() {} },
  });
}
for (const next of ["account-b", null])
  test(`late complete-history transport fails closed after ${next ?? "logout"}`, async (t) => {
    const auth = actualAuth();
    auth.observeAuthIdentity("account-a");
    let release,
      started = false;
    const held = new Promise((resolve) => (release = resolve));
    const { api } = fixture({
      auth,
      beforeRead: () => {
        started = true;
        return held;
      },
    });
    const client = new queryCore.QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    t.after(() => client.clear());
    const options = api.completedBulkTrainingSessionsQueryOptions(
      "owner",
      null,
      "2999-12-31",
      "account-a",
    );
    const request = client.fetchQuery(options);
    const settled = request.catch((error) => error);
    while (!started) await setImmediate();
    auth.observeAuthIdentity(next);
    release();
    assert.ok(queryCore.isCancelledError(await settled));
    assert.equal(client.getQueryData(options.queryKey), undefined);
  });
test("active old observer cannot refetch history under a switched account; same-account token refresh remains valid", async (t) => {
  const auth = actualAuth();
  auth.observeAuthIdentity("account-a");
  const { api } = fixture({ auth });
  const client = new queryCore.QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  t.after(() => client.clear());
  const options = api.completedBulkTrainingSessionsQueryOptions(
    "owner",
    null,
    "2999-12-31",
    "account-a",
  );
  const observer = new queryCore.QueryObserver(client, options);
  const unsubscribe = observer.subscribe(() => {});
  t.after(unsubscribe);
  await client.fetchQuery(options);
  auth.observeAuthIdentity("account-a");
  assert.equal((await client.fetchQuery({ ...options, staleTime: 0 })).length, 205);
  auth.observeAuthIdentity("account-b");
  await client.cancelQueries();
  await client.resetQueries();
  assert.equal(client.getQueryData(options.queryKey), undefined);
  assert.notDeepEqual(
    options.queryKey,
    api.completedBulkTrainingSessionsQueryOptions("owner", null, "2999-12-31", "account-b")
      .queryKey,
  );
});
test("AbortSignal stops child hydration even if transport ignores abort", async () => {
  const auth = actualAuth();
  auth.observeAuthIdentity("a");
  const controller = new AbortController();
  let reads = 0;
  const { api } = fixture({
    auth,
    beforeRead: () => {
      if (++reads === 2) controller.abort();
    },
  });
  await assert.rejects(
    api
      .completedBulkTrainingSessionsQueryOptions("owner", null, "2999-12-31", "a")
      .queryFn({ signal: controller.signal }),
    queryCore.isCancelledError,
  );
  assert.equal(reads, 2);
});

test("measure realistic complete-history request counts without per-exercise N+1", async (t) => {
  for (const apiCap of [1000, 37]) {
    const { api, calls } = fixture({ apiCap });
    const rows = await api
      .completedBulkTrainingSessionsQueryOptions("owner", null, "2999-12-31")
      .queryFn();
    const requests = calls.filter((c) => c.limit);
    assert.equal(rows.length, 205);
    assert.equal(rows.flatMap((s) => s.exercises).flatMap((e) => e.sets).length, 3280);
    assert.ok(requests.length < 205);
    t.diagnostic(
      `205 sessions / 410 exercises / 3280 sets, transport cap ${apiCap}: ${requests.length} requests`,
    );
  }
});

for (const failingTable of ["bulk_training_sessions", "bulk_training_session_sets"]) {
  test(`an interrupted ${failingTable} page never replaces complete workout history`, async (t) => {
    let count = 0;
    let fail = true;
    const { api } = fixture({
      apiCap: 37,
      beforeRead(table) {
        if (table === failingTable && ++count === 2 && fail) {
          throw new Error("Page 2 interrupted");
        }
      },
    });
    const client = new queryCore.QueryClient();
    const options = api.completedBulkTrainingSessionsQueryOptions("owner", null, "2999-12-31");
    const observer = new queryCore.QueryObserver(client, options);
    const stop = observer.subscribe(() => {});
    t.after(() => {
      stop();
      client.clear();
    });

    await observer.refetch();
    const initialError = observer.getCurrentResult();
    assert.equal(initialError.error.message, "Page 2 interrupted");
    assert.equal(client.getQueryData(options.queryKey), undefined);
    assert.equal(privateHistoryReadiness(initialError).ready, false);
    assert.equal(count, 2);

    fail = false;
    count = 0;
    const verified = await observer.refetch();
    assert.equal(verified.data.length, 205);
    assert.ok(
      verified.data.every((row) => row.exercises.every((exercise) => exercise.sets.length === 8)),
    );
    assert.ok(count > 2);
    assert.equal(privateHistoryReadiness(verified).ready, true);

    fail = true;
    count = 0;
    const failedRefresh = await observer.refetch();
    const readiness = privateHistoryReadiness(failedRefresh);
    assert.equal(failedRefresh.status, "error");
    assert.equal(count, 2);
    assert.equal(failedRefresh.data, verified.data);
    assert.equal(failedRefresh.dataUpdatedAt, verified.dataUpdatedAt);
    assert.equal(readiness.ready, true);
    assert.match(readiness.message, /Refresh failed/);
  });
}
