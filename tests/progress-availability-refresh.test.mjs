import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import * as query from "@tanstack/react-query";
import { accountUI, deferred } from "./account-ui-fixture.mjs";
import { presentationComponent } from "./presentation-component-fixture.mjs";
import * as readiness from "../src/lib/private-history-readiness.ts";
import * as pull from "../src/lib/pull-to-refresh.ts";
import * as calc from "../src/lib/calc.ts";
import * as periods from "../src/lib/progress-period.ts";
import * as core from "../src/lib/progress-model-core.ts";
import * as presentation from "../src/lib/progress-presentation.ts";
import * as endurance from "../src/lib/endurance-progress.ts";
import * as personal from "../src/lib/personal-records.ts";
import * as history from "../src/lib/workout-history.ts";
import * as goals from "../src/lib/goal-metrics.ts";
import { clearAccountScopedBrowserData } from "../src/lib/browser-data.ts";
import { resetUserScopedQueries } from "../src/lib/query-cancellation.ts";
import { leaderboardFixture } from "./community-leaderboard-fixture.mjs";

const good = (data) => ({ status: "success", fetchStatus: "idle", data, dataUpdatedAt: 1 });
const wait = async (condition) => {
  for (let i = 0; i < 50 && !condition(); i++) await setImmediate();
  assert.ok(condition(), "expected observer transition");
};

function realQueries(t) {
  const client = new query.QueryClient({ defaultOptions: { queries: { retry: false } } });
  const cleanups = [];
  query.onlineManager.setOnline(true);
  client.mount();
  t.after(() => {
    cleanups.forEach((cleanup) => cleanup());
    client.unmount();
    client.clear();
    query.onlineManager.setOnline(true);
  });
  return {
    client,
    watch(queryKey, queryFn, options = {}) {
      const o = new query.QueryObserver(client, {
        queryKey,
        queryFn,
        staleTime: Infinity,
        ...options,
      });
      cleanups.push(o.subscribe(() => {}));
      return o;
    },
  };
}

function progress(
  t,
  view,
  {
    challenge = good({ id: "c" }),
    weeks = good([]),
    weight = good([]),
    food = good([]),
    mode = "public",
  } = {},
) {
  const read = (o) => o.getCurrentResult?.() ?? o;
  const store = {
    useBulkMeta: () => ({ bulkId: "p" }),
    useAppData: () => ({
      targets: { calories: 2500, startWeight: 70, targetWeight: 75 },
      days: {},
      workouts: {},
      photos: [],
    }),
  };
  const membership = { useMemberships: () => good([]), bulkPlanModeFor: () => mode };
  const model = presentationComponent("src/lib/progress-model.ts", {
    react: { useMemo: (f) => f() },
    "./private-history-readiness.ts": readiness,
    "./bulk-access.ts": membership,
    "./bulk-progress-query.ts": {
      useBulkWeights: () => read(weight),
      useBulkProgressNutrition: () => read(food),
      useBulkProgressPhotoCount: () => good(0),
    },
    "./bulk-training-sessions.ts": { useCompletedBulkTrainingSessions: () => good([]) },
    "./calc.ts": calc,
    "./goal-metrics.ts": goals,
    "./workout-history.ts": history,
    "./personal-records.ts": personal,
    "./progress-model-core.ts": core,
    "./progress-period.ts": periods,
    "./store.ts": store,
  });
  const ui = accountUI(view, "Route", {
    "@/lib/store": store,
    "@/lib/bulk-access": membership,
    "@/lib/auth": { useAuth: () => ({ user: { id: "me" } }) },
    "@/lib/challenge": { useMyChallenge: () => read(challenge), useWeeks: () => read(weeks) },
    "@/lib/progress-model": model,
    "@/lib/progress-view": {
      useProgressPeriod: () => [3, () => {}],
      useProgressSections: () => ({
        sections: ["endurance", "strength", "body"],
        hasChallenge: !!read(challenge).data,
      }),
      useTrackedLifts: () => [[]],
    },
    "@/lib/progress-period": {
      ...periods,
      progressRange: () => ({ start: "2026-10-01", end: "2026-12-13" }),
    },
    "@/lib/progress-presentation": presentation,
    "@/lib/progress-model-core": core,
    "@/lib/endurance-progress": endurance,
    "@/lib/private-history-readiness": readiness,
    "@/lib/calc": calc,
    "@/components/ProgressChrome": {
      ProgressHeader: "header",
      PeriodPicker: "picker",
      ProgressNav: "nav",
      ProgressRow: "row",
      Sparkline: "svg",
    },
    "@/components/ui-kit": { Card: "article", DataError: ({ message }) => message },
    "@/components/ProgressChartTooltip": {},
    recharts: new Proxy({}, { get: (_, name) => String(name) }),
  });
  t.after(() => ui.dispose());
  return ui;
}

const overview = "src/routes/_authenticated/bulk/progress.tsx";
const body = "src/routes/_authenticated/bulk/progress_.body.tsx";
const foodDetail = "src/routes/_authenticated/bulk/progress_.body_.food.tsx";

function pullUI(
  t,
  client,
  {
    pathname = () => "/challenge",
    refreshBulk = async () => false,
    refresh = pull.refreshActiveContent,
    clock = { setTimeout, clearTimeout },
  } = {},
) {
  const listeners = new Map();
  const signals = [];
  const toasts = [];
  const ui = accountUI(
    "src/components/PullToRefresh.tsx",
    "PullToRefresh",
    {
      "@tanstack/react-query": { ...query, useQueryClient: () => client },
      "@tanstack/react-router": { useLocation: () => ({ pathname: pathname() }) },
      "@/lib/store": { refreshBulk },
      "@/lib/pull-to-refresh": {
        ...pull,
        refreshActiveContent(...args) {
          signals.push(args[2]);
          return refresh(...args);
        },
      },
      sonner: { toast: { message: (message) => toasts.push(message) } },
    },
    { children: "page" },
    {
      window: { scrollY: 0, ...clock },
      AbortController,
      document: {
        addEventListener: (name, fn) => listeners.set(name, fn),
        removeEventListener: (name) => listeners.delete(name),
      },
      Element: class {},
    },
  );
  t.after(() => ui.dispose());
  function touch(name, clientY = 0, clientX = 0) {
    listeners.get(`touch${name}`)({ touches: [{ clientX, clientY }], preventDefault() {} });
  }
  function gesture() {
    ui.render();
    touch("start");
    touch("move", 300);
    touch("end");
  }
  const surface = () => ui.nodes().find((node) => node.props?.className === "tempo-pull-surface");
  return {
    ui,
    gesture,
    touch,
    signals,
    toasts,
    listeners,
    busy: () => surface().props["aria-busy"],
    phase() {
      if (surface().props["aria-busy"]) return "refreshing";
      if (surface().props.style.transition === "none") return "pulling";
      const indicator = ui.nodes().find((node) => node.props?.style?.opacity != null);
      return indicator.props.style.opacity > 0 ? "settling" : "idle";
    },
    status: () => ui.nodes().find((node) => node.props?.role === "status")?.props.children,
  };
}

function settleClock() {
  const scheduled = new Map();
  let id = 0;
  return {
    setTimeout(callback, delay) {
      scheduled.set(++id, { callback, delay });
      return id;
    },
    clearTimeout(timer) {
      scheduled.delete(timer);
    },
    count: () => scheduled.size,
    capture() {
      assert.equal(scheduled.size, 1);
      const [[timer, { callback, delay }]] = scheduled;
      assert.equal(delay, 220);
      return () => {
        // Also invoke cleared callbacks to exercise an already-dispatched callback.
        scheduled.delete(timer);
        callback();
      };
    },
  };
}

test("an obsolete settle timer cannot end a newer pull below the threshold", async (t) => {
  const { client } = realQueries(t);
  const clock = settleClock();
  const first = deferred();
  const second = deferred();
  let calls = 0;
  const view = pullUI(t, client, {
    clock,
    refresh: () => (++calls === 1 ? first.promise : second.promise),
  });
  view.gesture();
  first.resolve("pending");
  await wait(() => view.phase() === "settling");
  const oldTimer = clock.capture();
  view.touch("start");
  view.touch("move", 90);
  assert.equal(view.phase(), "pulling");
  oldTimer();
  const whilePulling = {
    phase: view.phase(),
    busy: view.busy(),
    calls,
    announcement: view.status(),
  };
  view.touch("move", 300);
  view.touch("end");
  assert.equal(view.phase(), "refreshing");
  assert.equal(view.status(), "Refreshing content");
  assert.equal(calls, 2);
  second.resolve("refreshed");
  await wait(() => view.phase() === "settling");
  clock.capture()();
  assert.equal(view.phase(), "idle");
  assert.equal(view.status(), "Content refreshed");
  t.diagnostic(JSON.stringify({ whilePulling }));
  assert.deepEqual(whilePulling, {
    phase: "pulling",
    busy: false,
    calls: 1,
    announcement: "Refresh not yet confirmed. Pull down to check again.",
  });
});

test("an obsolete settle timer cannot admit a third gesture while a newer refresh shares the real read", async (t) => {
  const { client, watch } = realQueries(t);
  const clock = settleClock();
  const gate = deferred();
  let reads = 0;
  const observer = watch(["bulk-weight-entries", "p"], () => (++reads, gate.promise), {
    initialData: [70],
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const view = pullUI(t, client, { clock });
  view.gesture();
  t.mock.timers.tick(pull.PULL_REFRESH_DEADLINE_MS);
  await wait(() => view.phase() === "settling");
  const oldTimer = clock.capture();
  view.gesture();
  assert.equal(view.phase(), "refreshing");
  assert.equal(view.busy(), true);
  assert.equal(view.signals.length, 2);
  const second = view.signals[1];
  oldTimer();
  const afterOldTimer = { phase: view.phase(), busy: view.busy(), announcement: view.status() };
  view.gesture();
  const afterThirdGesture = { helpers: view.signals.length, reads, secondAborted: second.aborted };
  gate.resolve([74]);
  await wait(() => view.status() === "Content refreshed");
  assert.deepEqual(observer.getCurrentResult().data, [74]);
  assert.equal(view.phase(), "settling");
  clock.capture()();
  assert.equal(view.phase(), "idle");
  assert.equal(view.busy(), false);
  assert.equal(view.status(), "Content refreshed");
  t.diagnostic(JSON.stringify({ afterOldTimer, afterThirdGesture }));

  assert.deepEqual(afterOldTimer, {
    phase: "refreshing",
    busy: true,
    announcement: "Refreshing content",
  });
  assert.deepEqual(afterThirdGesture, { helpers: 2, reads: 1, secondAborted: false });
});

for (const kind of ["tap", "horizontal drag", "short pull", "touch cancellation"]) {
  test(`a ${kind} during settlement returns to idle and allows the next full pull`, async (t) => {
    const { client } = realQueries(t);
    const clock = settleClock();
    const view = pullUI(t, client, { clock, refresh: async () => "refreshed" });
    view.gesture();
    await wait(() => view.phase() === "settling");
    const oldTimer = clock.capture();
    view.touch("start");
    if (kind === "horizontal drag") view.touch("move", 25, 300);
    if (kind === "short pull" || kind === "touch cancellation") view.touch("move", 90);
    view.touch(kind === "touch cancellation" ? "cancel" : "end");
    assert.equal(view.signals.length, 1);
    oldTimer();
    if (kind === "short pull") {
      assert.equal(view.phase(), "settling", "only the short pull's own timer can settle it");
      clock.capture()();
    }
    assert.equal(clock.count(), 0);
    assert.equal(view.phase(), "idle");
    assert.equal(view.busy(), false);
    view.gesture();
    assert.equal(view.signals.length, 2);
    assert.equal(view.phase(), "refreshing");
    await wait(() => view.status() === "Content refreshed");
  });
}

test("navigation drops a prior timer and ignores a replaced attempt's late outcome", async (t) => {
  const { client } = realQueries(t);
  const clock = settleClock();
  const obsolete = deferred();
  const current = deferred();
  let pathname = "/bulk/progress";
  const replies = [Promise.resolve("pending"), obsolete.promise, current.promise];
  const view = pullUI(t, client, {
    clock,
    pathname: () => pathname,
    refresh: () => replies.shift(),
  });
  view.gesture();
  await wait(() => view.phase() === "settling");
  const oldTimer = clock.capture();
  view.gesture();
  const oldSignal = view.signals[1];
  assert.equal(clock.count(), 0);
  pathname = "/challenge";
  assert.equal(view.phase(), "idle");
  assert.equal(view.status(), "");
  assert.equal(oldSignal.aborted, true);
  view.gesture();
  oldTimer();
  obsolete.resolve("failed");
  await setImmediate();
  assert.equal(view.phase(), "refreshing");
  assert.equal(view.busy(), true);
  assert.equal(view.status(), "Refreshing content");
  assert.equal(view.signals[2].aborted, false);
  assert.equal(view.toasts.length, 1, "only the original pending outcome announced a toast");
  current.resolve("refreshed");
  await wait(() => view.status() === "Content refreshed");
});

test("unmount clears a settle timer, aborts an active attempt and suppresses late feedback", async (t) => {
  const { client } = realQueries(t);
  const clock = settleClock();
  const settling = pullUI(t, client, { clock, refresh: async () => "refreshed" });
  settling.gesture();
  await wait(() => settling.phase() === "settling");
  const oldTimer = clock.capture();
  settling.ui.dispose();
  assert.equal(clock.count(), 0);
  assert.equal(settling.listeners.size, 0);
  oldTimer();
  assert.equal(settling.phase(), "settling", "the discarded callback did not publish idle");

  const gate = deferred();
  const active = pullUI(t, client, { clock, refresh: () => gate.promise });
  active.gesture();
  active.ui.dispose();
  assert.equal(active.signals[0].aborted, true);
  assert.equal(active.listeners.size, 0);
  gate.resolve("failed");
  await setImmediate();
  assert.deepEqual(active.toasts, []);
  assert.equal(clock.count(), 0);
});

test("cold paused Overview Endurance announces offline, then reports only verified empty history", async (t) => {
  const { watch } = realQueries(t);
  query.onlineManager.setOnline(false);
  let reads = 0;
  const weeks = watch(["challenge-weeks", "c", "me"], async () => (++reads, []));
  const view = progress(t, overview, { weeks });
  const offline = view.text();
  assert.equal(weeks.getCurrentResult().fetchStatus, "paused");
  assert.equal(reads, 0);
  query.onlineManager.setOnline(true);
  await wait(() => weeks.getCurrentResult().isSuccess);
  assert.match(offline, /Offline/);
  assert.doesNotMatch(offline, /Log a run or ride/);
  assert.match(view.text(), /Log a run or ride/);
  assert.equal(reads, 1);
});

test("Body and Food do not report empty records when their independent reads pause or fail", async (t) => {
  const { watch } = realQueries(t);
  const gate = deferred();
  const food = watch(["bulk-progress-summary", "nutrition", "p"], () => gate.promise);
  query.onlineManager.setOnline(false);
  const weight = watch(["bulk-weight-entries", "p"], async () => []);
  const bodyView = progress(t, body, { weight, food });
  const foodView = progress(t, foodDetail, { food });
  gate.reject(new Error("second page unavailable"));
  await wait(() => food.getCurrentResult().isError);
  const markup = bodyView.text() + foodView.text();
  assert.match(markup, /Offline/);
  assert.match(markup, /Could not load complete history/);
  assert.doesNotMatch(markup, /No weigh-ins yet|No days logged yet|No logged days yet/);
});

test("pull-to-refresh reports a query rejection even with last-known-good owner data", async (t) => {
  const { client, watch } = realQueries(t);
  const reader = watch(
    ["bulk-weight-entries", "p"],
    async () => {
      throw new Error("network");
    },
    { initialData: [72] },
  );
  const ui = pullUI(t, client);
  ui.gesture();
  await wait(() => reader.getCurrentResult().isError);
  await setImmediate();
  assert.equal(reader.getCurrentResult().data[0], 72);
  assert.match(ui.status(), /Refresh failed/);
});

test("paused pull-to-refresh never announces verification or launches a snapshot read offline", async (t) => {
  const { client, watch } = realQueries(t);
  let reads = 0;
  let snapshots = 0;
  const reader = watch(["bulk-training-sessions", "completed", "p"], async () => (++reads, []), {
    initialData: [],
  });
  query.onlineManager.setOnline(false);
  const ui = pullUI(t, client, {
    pathname: () => "/bulk/progress",
    refreshBulk: async () => (++snapshots, true),
  });
  ui.gesture();
  await setImmediate();
  assert.equal(reads, 0);
  assert.equal(reader.getCurrentResult().fetchStatus, "paused");
  assert.match(ui.status(), /Offline/);
  assert.equal(snapshots, 0);
  query.onlineManager.setOnline(true);
  await wait(() => reader.getCurrentResult().fetchStatus === "idle");
  assert.equal(reads, 1);
  assert.match(ui.status(), /Offline/);
  ui.gesture();
  await wait(() => ui.status() === "Content refreshed");
  assert.deepEqual([reads, snapshots], [2, 1]);
});

test("Overview renders the initial Challenge read and retries only the missing weekly history", async (t) => {
  const { watch } = realQueries(t);
  const challengeReply = deferred();
  const weeksReply = deferred();
  const challenge = watch(["challenge", "me"], () => challengeReply.promise);
  let reads = 0;
  let succeed = false;
  const weeks = watch(
    ["challenge-weeks", "c", "me"],
    () => {
      reads++;
      return succeed
        ? [
            {
              user_id: "me",
              week_number: 1,
              week_start: "2026-12-07",
              week_end: "2026-12-13",
              equivalent_km: 12,
              target_km: 10,
              paused: false,
            },
          ]
        : weeksReply.promise;
    },
    { enabled: false },
  );
  const view = progress(t, overview, { challenge, weeks, mode: "legacy" });
  assert.match(view.text(), /Loading progress/);
  assert.doesNotMatch(view.text(), /No challenge yet|Log a run or ride/);
  assert.equal(reads, 0);
  challengeReply.resolve({ id: "c" });
  await wait(() => challenge.getCurrentResult().isSuccess);
  // Equivalent to the existing dependent weeks hook enabling after Challenge arrives.
  weeks.setOptions({ ...weeks.options, enabled: true });
  assert.match(view.text(), /Loading progress/);
  weeksReply.reject(new Error("week rows failed"));
  await wait(() => weeks.getCurrentResult().isError);
  assert.match(view.text(), /Progress unavailable/);
  assert.doesNotMatch(view.text(), /Log a run or ride/);
  succeed = true;
  view.button("Retry Endurance").props.onClick();
  await wait(() => weeks.getCurrentResult().isSuccess);
  assert.match(view.text(), /12.0 km/);
  assert.equal(reads, 2);

  succeed = false;
  await weeks.refetch();
  assert.match(view.text(), /12.0 km/);
  assert.match(view.text(), /Refresh failed/);
  query.onlineManager.setOnline(false);
  void weeks.refetch();
  assert.match(view.text(), /Offline. Showing previously loaded private history/);
  assert.match(view.text(), /12.0 km/);
});

test("Food remains verified while Body fails, including a confirmed zero-calorie day", async (t) => {
  const { watch } = realQueries(t);
  const weight = watch(["bulk-weight-entries", "p"], async () => {
    throw Error("offline weight");
  });
  const food = watch(["bulk-progress-summary", "nutrition", "p"], async () => [
    { logDate: "2026-12-08", calories: 0, protein: 0, targetCalories: 2000 },
  ]);
  await wait(() => weight.getCurrentResult().isError && food.getCurrentResult().isSuccess);
  const view = progress(t, body, { weight, food });
  assert.match(view.text(), /Could not load complete history/);
  assert.match(view.text(), /0kcal a day/);
  assert.doesNotMatch(view.text(), /No weigh-ins yet|No days logged yet/);
  const home = progress(t, overview, { weight, food });
  assert.match(home.text(), /BodyProgress unavailable/);
  assert.match(home.text(), /Food0 of 1/);
});

test("repeated gestures and duplicate observers share one read, excluding inactive and disabled keys", async (t) => {
  const { client, watch } = realQueries(t);
  const gate = deferred();
  let reads = 0;
  const key = ["bulk-weight-entries", "p"];
  const queryFn = () => (++reads, gate.promise);
  const o = watch(key, queryFn, { initialData: [70] });
  watch(key, queryFn);
  watch(["disabled"], () => assert.fail("disabled read"), { enabled: false });
  await client.fetchQuery({ queryKey: ["inactive"], queryFn: () => [] });
  const start = pullUI(t, client);
  start.gesture();
  start.gesture();
  assert.equal(reads, 1);
  assert.equal(start.status(), "Refreshing content");
  gate.resolve([71]);
  await wait(() => start.status() === "Content refreshed");
  assert.equal(o.getCurrentResult().data[0], 71);
});

test("the deadline ends the gesture, late reads still publish and a newer gesture joins them", async (t) => {
  const { client, watch } = realQueries(t);
  let snapshots = 0;
  let reads = 0;
  const gate = deferred();
  const snapshot = deferred();
  const o = watch(["bulk-weight-entries", "p"], () => (++reads, gate.promise), {
    initialData: [70],
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p = pullUI(t, client, {
    pathname: () => "/bulk/progress",
    refreshBulk: () => (++snapshots, snapshot.promise),
  });
  p.gesture();
  t.mock.timers.tick(pull.PULL_REFRESH_DEADLINE_MS ?? 8_000);
  await wait(() => /not yet confirmed/.test(p.status()));
  assert.equal(o.getCurrentResult().fetchStatus, "fetching");
  assert.deepEqual(o.getCurrentResult().data, [70]);
  p.gesture();
  assert.equal(p.status(), "Refreshing content");
  assert.deepEqual([reads, snapshots], [1, 1]);
  gate.resolve([72]);
  await wait(() => o.getCurrentResult().data[0] === 72);
  assert.equal(p.status(), "Refreshing content");
  snapshot.resolve(true);
  await wait(() => p.status() === "Content refreshed");
  assert.deepEqual([reads, snapshots], [1, 1]);
});

test("going offline during a refresh stops UI waiting, and a late server result does not rewrite the announcement", async (t) => {
  const { client, watch } = realQueries(t);
  let reads = 0;
  const reply = deferred();
  const reader = watch(["bulk-weight-entries", "p"], () => (++reads, reply.promise), {
    initialData: [70],
  });
  const view = pullUI(t, client);
  view.gesture();
  query.onlineManager.setOnline(false);
  await wait(() => /Offline/.test(view.status()));
  assert.equal(reads, 1);
  assert.deepEqual(reader.getCurrentResult().data, [70]);
  query.onlineManager.setOnline(true);
  reply.resolve([73]);
  await wait(() => reader.getCurrentResult().data[0] === 73);
  assert.match(view.status(), /Offline/);
  assert.equal(reads, 1);
});

for (const replacement of ["B", "A"]) {
  test(`an old refresh cannot overwrite the next gesture after A → B${replacement === "A" ? " → A" : ""}`, async (t) => {
    const { client, watch } = realQueries(t);
    const old = deferred();
    const next = deferred();
    client.setQueryData(["bulk-weight-entries", "A"], [70]);
    const oldObserver = watch(["bulk-weight-entries", "A"], ({ signal }) => {
      assert.equal(signal.aborted, false);
      return old.promise;
    });
    client.setQueryData(["authenticated-user"], { id: "A" });
    let path = "/bulk/progress";
    const view = pullUI(t, client, { pathname: () => path });
    view.gesture();
    const switchTo = (id) => {
      clearAccountScopedBrowserData(null, null);
      resetUserScopedQueries(client);
      client.setQueryData(["authenticated-user"], { id });
    };
    switchTo("B");
    if (replacement === "A") switchTo("A");
    oldObserver.setOptions({ ...oldObserver.options, enabled: false });
    path = "/bulk/progress/body";
    const current = watch(["bulk-weight-entries", replacement, "latest"], () => next.promise, {
      initialData: [71],
    });
    view.gesture();
    old.resolve([65]);
    await setImmediate();
    assert.equal(view.status(), "Refreshing content");
    assert.equal(view.busy(), true);
    assert.deepEqual(
      view.signals.map((signal) => signal.aborted),
      [true, false],
    );
    assert.equal(client.getQueryData(["bulk-weight-entries", "A"]), undefined);
    next.resolve([72]);
    await wait(() => view.status() === "Content refreshed");
    assert.deepEqual(current.getCurrentResult().data, [72]);
  });
}

test("a pull uses existing protected leaderboard authorization and cannot publish a revoked friend", async (t) => {
  query.onlineManager.setOnline(true);
  const f = leaderboardFixture(t);
  const o = new query.InfiniteQueryObserver(f.client, f.options());
  const stop = o.subscribe(() => {});
  t.after(stop);
  await wait(() => o.getCurrentResult().isSuccess);
  const payload = o.getCurrentResult().data;
  assert.ok(payload.pages[0].rows.length > 0);
  f.respond(() => ({ data: null, error: { code: "42501", message: "authorization revoked" } }));
  const view = pullUI(t, f.client, { pathname: () => "/community" });
  view.gesture();
  await wait(() => /Refresh failed/.test(view.status()));
  assert.equal(o.getCurrentResult().data, undefined);
  assert.equal(f.calls.length, 2);
});
