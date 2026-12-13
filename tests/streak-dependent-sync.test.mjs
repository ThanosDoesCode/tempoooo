import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import * as query from "@tanstack/react-query";
import { clearAccountScopedBrowserData } from "../src/lib/browser-data.ts";
import { resetUserScopedQueries } from "../src/lib/query-cancellation.ts";
import * as streakModel from "../src/lib/streak-model.ts";
import { captureSourceScope, refreshRunStreak } from "../src/lib/source-sync.ts";
import { accountReadFixture, presentationComponent } from "./presentation-component-fixture.mjs";

const owner = "owner-a";
const week = "2026-11-16";
const frozenKey = (user = owner) => ["streak-frozen", user, week];
const legsKey = (user = owner) => ["streak-run-legs", user, week];

function deferred() {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
}

function fixture(t) {
  const calls = [];
  const fetchSignals = [];
  const client = new query.QueryClient({ defaultOptions: { queries: { retry: false } } });
  const auth = accountReadFixture(owner);
  let user = owner;
  let closed = false;
  let target = null;
  let head = null;
  let respond;
  const options = new Map();
  const priorOnline = query.onlineManager.isOnline();
  const priorFocus = query.focusManager.isFocused();
  query.onlineManager.setOnline(true);
  query.focusManager.setFocused(true);
  client.mount();
  client.setQueryData(["authenticated-user"], { id: owner });
  const stops = [];
  t.after(() => {
    stops.forEach((stop) => stop());
    client.unmount();
    client.clear();
    query.onlineManager.setOnline(priorOnline);
    query.focusManager.setFocused(priorFocus);
  });
  const response = (kind) => {
    if (kind === "recompute_streak")
      return {
        data: {
          current: 0,
          best: 0,
          this_week: {
            week_start: week,
            week_end: "2026-11-22",
            run_active: true,
            run_state: closed ? "closed" : "open",
            train_active: true,
            train_state: "open",
          },
          recent_weeks: [],
        },
        error: null,
      };
    if (kind === "streak_weeks")
      return {
        data: target === null ? null : { train_target_workouts: target, eat_required_days: 5 },
        error: null,
      };
    return {
      data: ["challenge1", "challenge2"].map((source_challenge_id) => ({
        source_challenge_id,
        settlement_state: closed ? "completed" : "pending",
      })),
      error: null,
    };
  };
  function request(kind) {
    let signal;
    const chain = {
      select: () => chain,
      eq: () => chain,
      abortSignal(nextSignal) {
        signal = nextSignal;
        return chain;
      },
      maybeSingle: () => chain,
      then(resolve, reject) {
        calls.push(kind);
        fetchSignals.push(signal);
        return Promise.resolve(respond?.(kind) ?? response(kind)).then(resolve, reject);
      },
    };
    return chain;
  }
  const hooks = presentationComponent("src/lib/streak.ts", {
    "@tanstack/react-query": {
      ...query,
      useQuery(option) {
        options.set(option.queryKey[0], option);
        return { data: client.getQueryData(option.queryKey) };
      },
    },
    "@/integrations/supabase/client": { supabase: { rpc: request, from: request } },
    "./auth": { ...auth, useAuth: () => ({ user: user ? { id: user } : null }) },
    "./store": { useBulkMeta: () => ({ bulkId: null }) },
    "./bulk-training-sessions": { useCompletedSessionDates: () => ({}) },
    "./bulk-progress-query": { useBulkProgressNutrition: () => ({}) },
    "./bulk-progress": {},
    "./challenge": {
      useMyChallenge: () => ({}),
      useWeekTargets: () => ({}),
      useTravelPauses: () => ({}),
      useActivitySummary: () => ({}),
    },
    "./streak-model": streakModel,
  });
  function subscribe(options) {
    const observer = new query.QueryObserver(client, options);
    const stop = observer.subscribe(() => {});
    stops.push(stop);
    return stop;
  }
  async function mount({ activeHead = true, frozen = false } = {}) {
    head = hooks.streakQueryOptions(user);
    const data = await client.fetchQuery(head);
    if (activeHead) subscribe(head);
    hooks.useThisWeekRingProgress(data.thisWeek);
    for (const root of ["streak-run-legs", ...(frozen ? ["streak-frozen"] : [])]) {
      const option = options.get(root);
      await client.fetchQuery(option);
      subscribe(option);
    }
    calls.length = 0;
    fetchSignals.length = 0;
  }
  return {
    calls,
    client,
    fetchSignals,
    mount,
    response,
    get head() {
      return head;
    },
    progress() {
      return hooks.useThisWeekRingProgress(client.getQueryData(head.queryKey)?.thisWeek ?? null);
    },
    switchAccount(next) {
      clearAccountScopedBrowserData(null, null);
      resetUserScopedQueries(client);
      user = next;
      auth.observeAuthIdentity(next);
      client.setQueryData(["authenticated-user"], { id: next });
    },
    onRequest(next) {
      respond = next;
    },
    commit(nextTarget = target) {
      closed = true;
      target = nextTarget;
      calls.push("server committed");
      return response("recompute_streak");
    },
    subscribe,
    refresh: () => refreshRunStreak(client, captureSourceScope(client, user)),
  };
}

test("a successful authoritative recompute commits before the Run-leg read", async (t) => {
  const f = fixture(t);
  await f.mount();
  f.onRequest((kind) => (kind === "recompute_streak" ? f.commit() : undefined));
  await f.refresh();
  await setImmediate();
  assert.deepEqual(f.calls, ["recompute_streak", "server committed", "streak_week_run_legs"]);
  assert.equal(f.progress().run.completed, 2);
});

test("a late authoritative success refreshes fresh Run legs only after it commits", async (t) => {
  const f = fixture(t);
  await f.mount();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const gate = deferred();
  f.onRequest((kind) => (kind === "recompute_streak" ? gate.promise : undefined));
  const bounded = f.refresh();
  await setImmediate();
  assert.deepEqual(f.calls, ["recompute_streak"]);
  t.mock.timers.tick(8_000);
  await bounded;
  await setImmediate();
  const atDeadline = [...f.calls];
  const pendingProgress = f.progress().run.completed;
  gate.resolve(f.commit());
  await setImmediate();
  assert.deepEqual(
    {
      atDeadline,
      pendingProgress,
      eventualProgress: f.progress().run.completed,
      order: f.calls,
    },
    {
      atDeadline: ["recompute_streak"],
      pendingProgress: 0,
      eventualProgress: 2,
      order: ["recompute_streak", "server committed", "streak_week_run_legs"],
    },
  );
});

test("a materialized frozen target refreshes only after the parent recompute", async (t) => {
  const f = fixture(t);
  await f.mount({ frozen: true });
  const oldWeek = ["streak-frozen", owner, "2026-11-09"];
  const otherOwner = frozenKey("owner-b");
  f.client.setQueryData(oldWeek, { trainTarget: 1 });
  f.client.setQueryData(otherOwner, { trainTarget: 8 });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const gate = deferred();
  assert.equal(f.client.getQueryData(frozenKey()).trainTarget, null);
  f.onRequest((kind) => (kind === "recompute_streak" ? gate.promise : undefined));
  const bounded = f.refresh();
  await setImmediate();
  t.mock.timers.tick(8_000);
  await bounded;
  assert.deepEqual(f.calls, ["recompute_streak"]);
  assert.equal(f.progress().train.target, null);
  gate.resolve(f.commit(4));
  await setImmediate();
  assert.deepEqual(f.calls, [
    "recompute_streak",
    "server committed",
    "streak_week_run_legs",
    "streak_weeks",
  ]);
  assert.equal(f.progress().train.target, 4);
  assert.equal(f.client.getQueryState(oldWeek).isInvalidated, false);
  assert.equal(f.client.getQueryState(otherOwner).isInvalidated, false);
});

test("rejection never starts dependent reads and a successful retry reconciles without another write", async (t) => {
  const f = fixture(t);
  await f.mount({ frozen: true });
  const error = new Error("recompute transport failed");
  f.onRequest((kind) => (kind === "recompute_streak" ? { data: null, error } : undefined));
  await f.refresh();
  assert.deepEqual(f.calls, ["recompute_streak"]);
  assert.equal(f.client.getQueryState(f.head.queryKey).error, error);
  assert.equal(f.progress().run.completed, 0);
  assert.equal(f.progress().train.target, null);

  f.onRequest((kind) => (kind === "recompute_streak" ? f.commit(3) : undefined));
  await f.client.refetchQueries({ queryKey: f.head.queryKey }, { throwOnError: true });
  await setImmediate();
  assert.deepEqual(f.calls, [
    "recompute_streak",
    "recompute_streak",
    "server committed",
    "streak_week_run_legs",
    "streak_weeks",
  ]);
  assert.equal(f.progress().run.completed, 2);
  assert.equal(f.progress().train.target, 3);
});

for (const paused of [false, true]) {
  test(`an ${paused ? "already paused" : "offline"} recompute refreshes dependencies only after reconnect and success`, async (t) => {
    const f = fixture(t);
    await f.mount();
    query.onlineManager.setOnline(false);
    if (paused) {
      await f.client.refetchQueries({ queryKey: f.head.queryKey });
      assert.equal(f.client.getQueryState(f.head.queryKey).fetchStatus, "paused");
    }

    const gate = deferred();
    f.onRequest((kind) => (kind === "recompute_streak" ? gate.promise : undefined));
    await f.refresh();
    assert.deepEqual(f.calls, []);
    assert.equal(f.progress().run.completed, 0);
    assert.equal(f.client.getQueryState(legsKey()).isInvalidated, false);
    query.onlineManager.setOnline(true);
    await setImmediate();
    assert.deepEqual(f.calls, ["recompute_streak"]);
    assert.equal(f.progress().run.completed, 0);
    gate.resolve(f.commit());
    await setImmediate();
    assert.deepEqual(f.calls, ["recompute_streak", "server committed", "streak_week_run_legs"]);
    assert.equal(f.progress().run.completed, 2);
  });
}

test("an inactive cached recompute leaves active legs alone until the head is observed again", async (t) => {
  const f = fixture(t);
  await f.mount({ activeHead: false });
  const gate = deferred();
  f.onRequest((kind) => (kind === "recompute_streak" ? gate.promise : undefined));
  await f.refresh();
  assert.deepEqual(f.calls, []);
  assert.equal(f.client.getQueryState(f.head.queryKey).isInvalidated, true);
  assert.equal(f.client.getQueryState(legsKey()).isInvalidated, false);
  f.subscribe(f.head);
  await setImmediate();
  assert.deepEqual(f.calls, ["recompute_streak"]);
  gate.resolve(f.commit());
  await setImmediate();
  assert.deepEqual(f.calls, ["recompute_streak", "server committed", "streak_week_run_legs"]);
  assert.equal(f.progress().run.completed, 2);
});

test("coincident write acknowledgements share one recompute and one dependent read", async (t) => {
  const f = fixture(t);
  await f.mount();
  f.onRequest((kind) => (kind === "recompute_streak" ? f.commit() : undefined));
  await Promise.all([f.refresh(), f.refresh()]);
  await setImmediate();
  assert.deepEqual(f.calls, ["recompute_streak", "server committed", "streak_week_run_legs"]);
  assert.equal(f.progress().run.completed, 2);
});

test("a later write supersedes an earlier in-flight recompute without publishing from its late response", async (t) => {
  const f = fixture(t);
  await f.mount();
  const old = deferred();
  const fresh = deferred();
  const oldPayload = f.response("recompute_streak");
  f.onRequest((kind) => (kind === "recompute_streak" ? old.promise : undefined));
  const first = f.refresh();
  await setImmediate();
  f.onRequest((kind) => (kind === "recompute_streak" ? fresh.promise : undefined));
  const second = f.refresh();
  await setImmediate();
  assert.deepEqual(f.calls, ["recompute_streak", "recompute_streak"]);
  assert.equal(f.fetchSignals[0].aborted, true);
  old.resolve(oldPayload);
  await setImmediate();
  assert.deepEqual(f.calls, ["recompute_streak", "recompute_streak"]);
  assert.equal(f.progress().run.completed, 0);
  fresh.resolve(f.commit());
  await Promise.all([first, second]);
  await setImmediate();
  assert.deepEqual(f.calls, [
    "recompute_streak",
    "recompute_streak",
    "server committed",
    "streak_week_run_legs",
  ]);
  assert.equal(f.progress().run.completed, 2);
});

for (const replacement of ["owner-b", owner]) {
  test(`a late response does not cross an A → B${replacement === owner ? " → A" : ""} visit boundary`, async (t) => {
    const f = fixture(t);
    await f.mount({ frozen: true });
    const old = deferred();
    f.onRequest((kind) => (kind === "recompute_streak" ? old.promise : undefined));
    const pending = f.refresh();
    await setImmediate();
    assert.deepEqual(f.calls, ["recompute_streak"]);
    f.switchAccount("owner-b");
    if (replacement === owner) f.switchAccount(owner);
    assert.equal(f.client.getQueryData(f.head.queryKey), undefined);
    assert.equal(f.client.getQueryData(legsKey()), undefined);
    assert.equal(f.client.getQueryData(frozenKey()), undefined);
    const replacementLegs = [{ source_challenge_id: "replacement", settlement_state: "pending" }];
    f.client.setQueryData(legsKey(replacement), replacementLegs);
    f.client.setQueryData(frozenKey(replacement), { trainTarget: 7 });

    old.resolve(f.commit(4));
    await pending;
    await setImmediate();
    assert.equal(f.fetchSignals[0].aborted, true);
    assert.deepEqual(f.calls, ["recompute_streak", "server committed"]);
    assert.equal(f.client.getQueryData(f.head.queryKey), undefined);
    assert.deepEqual(f.client.getQueryData(legsKey(replacement)), replacementLegs);
    assert.deepEqual(f.client.getQueryData(frozenKey(replacement)), { trainTarget: 7 });
    assert.equal(f.client.getQueryState(legsKey(replacement)).isInvalidated, false);
  });
}
