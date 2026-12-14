import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import * as query from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import * as progress from "../src/lib/progress-period.ts";
import * as enduranceModel from "../src/lib/endurance-progress.ts";
import * as calc from "../src/lib/calc.ts";
import * as mode from "../src/lib/bulk-mode.ts";
import * as activityData from "../src/lib/challenge-activity-data.ts";
import * as network from "../src/lib/network-errors.ts";
import * as types from "../src/lib/types.ts";
import * as pull from "../src/lib/pull-to-refresh.ts";
import { resetUserScopedQueries } from "../src/lib/query-cancellation.ts";
import { accountUI, deferred, textOf, walk } from "./account-ui-fixture.mjs";
import { presentationComponent } from "./presentation-component-fixture.mjs";

const endurance = "/bulk/progress/endurance";
const profile = "profile-fixture";
const account = "account-fixture";
const range = { start: "2024-01-01", end: "2024-03-31" };
const fixtureSizes = [
  [
    "empty",
    0,
    0,
    0,
    0,
    { selects: 5, rows: 1, bytes: 73, signs: 0, paths: 0, signBytes: 0, pathBytes: 0 },
  ],
  [
    "small",
    28,
    12,
    4,
    3,
    { selects: 9, rows: 48, bytes: 13442, signs: 1, paths: 9, signBytes: 1933, pathBytes: 328 },
  ],
  [
    "large",
    730,
    205,
    104,
    120,
    {
      selects: 13,
      rows: 1160,
      bytes: 292484,
      signs: 2,
      paths: 360,
      signBytes: 77282,
      pathBytes: 13082,
    },
  ],
];
const date = (index) => new Date(Date.UTC(2024, 0, index + 1)).toISOString().slice(0, 10);
const key = (index) => String(index).padStart(8, "0");
const bytes = (data) => Buffer.byteLength(JSON.stringify(data));
const identity = (id = account) => ({ id });
const compatibilityTable = (table) => table.startsWith("bulk_") && table !== "bulk_members";

function snapshotTables(days, workouts, notes, photos) {
  const photo = (i, angle) => "fixture-profile/" + key(i) + "/" + angle + ".jpg";
  return {
    bulk_targets: [
      { bulk_profile_id: profile, payload: { calories: 2600, protein: 140, weeklyWorkoutGoal: 3 } },
    ],
    bulk_days: Array.from({ length: days }, (_, i) => ({
      bulk_profile_id: profile,
      day: date(i),
      payload: {
        date: date(i),
        calories: 2500 + (i % 200),
        protein: 142,
        carbs: 310,
        fat: 81,
        weight: 75 + i / 100,
        sleepHours: 7.6,
        gym: i % 2 === 0,
        note: "Synthetic day note",
      },
    })),
    bulk_workouts: Array.from({ length: workouts }, (_, i) => {
      const day = date(days - workouts + i);
      return {
        bulk_profile_id: profile,
        day,
        payload: {
          date: day,
          status: "completed",
          type: "Workout A",
          entries: Array.from({ length: 6 }, (_, e) => ({
            exercise: "Lift " + e,
            weight: 25,
            reps: [8, 9, 10],
            note: "Synthetic exercise log",
          })),
        },
      };
    }),
    bulk_week_notes: Array.from({ length: notes }, (_, i) => ({
      bulk_profile_id: profile,
      week_start: date(i * 7),
      note: "Synthetic weekly check-in. ".repeat(5),
    })),
    bulk_photos: Array.from({ length: photos }, (_, i) => ({
      bulk_profile_id: profile,
      id: key(i),
      taken_on: date(i * 6),
      weight: 75,
      front_path: photo(i, "front"),
      side_path: photo(i, "side"),
      back_path: photo(i, "back"),
    })),
  };
}

function activity(i, owner = account) {
  return {
    id: "00000000-0000-4000-8000-" + String(i).padStart(12, "0"),
    challenge_id: "challenge",
    user_id: owner,
    activity_type: i % 2 ? "cycle" : "run",
    distance_km: i % 2 ? 10 : 2,
    duration_seconds: 900,
    activity_date: date(i),
    created_at: date(i) + "T12:00:00Z",
  };
}

function recordingTransport(tables) {
  const calls = [];
  const controls = { beforeRead: async () => {}, activityCap: 7 };
  const fixture = {
    from(table) {
      const filters = [];
      const sorting = [];
      let limit = Infinity,
        singleton = false,
        fields,
        cursor,
        signal,
        authorization;
      const request = {
        eq(col, value) {
          filters.push((row) => row[col] === value);
          return request;
        },
        gt(col, value) {
          filters.push((row) => row[col] > value);
          return request;
        },
        gte(col, value) {
          filters.push((row) => row[col] >= value);
          return request;
        },
        lte(col, value) {
          filters.push((row) => row[col] <= value);
          return request;
        },
        order(col, { ascending = true } = {}) {
          sorting.push([col, ascending]);
          return request;
        },
        limit(value) {
          limit = value;
          return request;
        },
        select(value) {
          fields = value;
          return request;
        },
        maybeSingle() {
          singleton = true;
          return request;
        },
        abortSignal(value) {
          signal = value;
          return request;
        },
        setHeader(key, value) {
          assert.equal(key, "Authorization");
          authorization = value;
          return request;
        },
        or(value) {
          const match =
            /^activity_date.lt.([^,]+),and\(activity_date.eq.\1,created_at.lt.([^,]+)\),and\(activity_date.eq.\1,created_at.eq.\2,id.gt.([^)]+)\)$/.exec(
              value,
            );
          assert.ok(match, "expected the authored day/time/id cursor");
          const [, day, time, id] = match;
          cursor = { activity_date: day, created_at: time, id };
          assert.equal(value, activityData.activityCursorFilter(cursor));
          filters.push(
            (row) =>
              row.activity_date < day ||
              (row.activity_date === day &&
                (row.created_at < time || (row.created_at === time && row.id > id))),
          );
          return request;
        },
        async then(resolve, reject) {
          try {
            const rows = tables[table].filter((row) => filters.every((filter) => filter(row)));
            rows.sort((a, b) => {
              for (const [col, ascending] of sorting) {
                const order = a[col].localeCompare(b[col]);
                if (order) return ascending ? order : -order;
              }
              return 0;
            });
            const fieldsList = fields
              .split(/,(?![^()]*\))/)
              .map((field) => field.trim().split("(")[0].split("!")[0]);
            const page = rows
              .slice(
                0,
                Math.min(limit, table === "challenge_activities" ? controls.activityCap : Infinity),
              )
              .map((row) => Object.fromEntries(fieldsList.map((col) => [col, row[col] ?? null])));
            const data = singleton ? (page[0] ?? null) : page;
            const call = {
              type: "select",
              table,
              rows: page.length,
              bytes: bytes(data),
              cursor,
              signal,
              authorization,
            };
            calls.push(call);
            await controls.beforeRead(call);
            resolve({ data, error: null });
          } catch (error) {
            reject(error);
          }
        },
      };
      return request;
    },
    storage: {
      from(bucket) {
        assert.equal(bucket, "bulk-progress-photos");
        return {
          async createSignedUrls(paths, lifetime) {
            assert.equal(lifetime, 3600);
            const data = paths.map((path) => ({
              path,
              signedUrl: "https://fixture.invalid/" + path + "?token=" + "x".repeat(90),
            }));
            const call = {
              type: "sign",
              table: bucket,
              rows: paths.length,
              requestPathBytes: bytes(paths),
              bytes: bytes(data),
            };
            calls.push(call);
            await controls.beforeRead(call);
            return { data, error: null };
          },
        };
      },
    },
  };
  return { calls, controls, fixture };
}

function metrics(calls) {
  const totals = { selects: 0, rows: 0, bytes: 0, signs: 0, paths: 0, signBytes: 0, pathBytes: 0 };
  for (const call of calls) {
    if (call.type === "select") {
      totals.selects++;
      totals.rows += call.rows;
      totals.bytes += call.bytes;
    } else {
      totals.signs++;
      totals.paths += call.rows;
      totals.signBytes += call.bytes;
      totals.pathBytes += call.requestPathBytes;
    }
  }
  return totals;
}

const noHistory = metrics([]);
const routeFile = "src/routes/_authenticated/bulk/route.tsx";
async function until(predicate) {
  for (let attempt = 0; attempt < 75; attempt++) {
    if (predicate()) return;
    await setImmediate();
  }
  assert.ok(predicate(), "Expected an observable lifecycle transition");
}

function setup(
  t,
  {
    history = [0, 0, 0, 0],
    product = "public",
    rows = Array.from({ length: 25 }, (_, i) => activity(i)),
    noChallenge = false,
  } = {},
) {
  let user = account,
    pathname = endurance;
  const membership = (id, bulkId, status) => ({
    user_id: id,
    bulk_profile_id: bulkId,
    role: "owner",
    bulk_profiles: { owner_id: id, allow_editor: false, goal_status: status },
  });
  const challenge = {
    id: "challenge",
    start_date: range.start,
    status: "active",
    cycling_ratio: 3,
  };
  const tables = {
    ...snapshotTables(...history),
    bulk_members:
      product === "core"
        ? []
        : [membership(account, profile, product === "legacy" ? null : "active")],
    challenge_members: noChallenge
      ? []
      : [{ user_id: account, joined_at: "2024-01-01", challenges: challenge }],
    challenge_activities: rows,
  };
  const { calls, controls, fixture } = recordingTransport(tables);
  const scope = [];
  const redirects = [];
  const sessionReads = [];
  const pending = new Set();
  const client = new query.QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  client.mount();
  t.after(() => {
    client.unmount();
    client.clear();
  });
  const auth = presentationComponent("src/lib/auth.ts", {
    react: {},
    "@tanstack/react-query": query,
    "@/lib/browser-data": {},
    "@/lib/network-errors": network,
    "@/integrations/supabase/client": {
      supabase: {
        auth: {
          async getSession() {
            sessionReads.push(user);
            return {
              data: {
                session: user ? { user: identity(user), access_token: "fixture-" + user } : null,
              },
              error: null,
            };
          },
        },
      },
    },
    "./in-app-back": { observeNavigationIdentity() {} },
  });
  auth.observeAuthIdentity(user);
  auth.useAuth = () => ({ user: user ? identity(user) : null, ready: true });
  const lib = presentationComponent(
    "src/lib/store.ts",
    {
      react: { useSyncExternalStore: (_, snapshot) => snapshot() },
      "@/integrations/supabase/client": { supabase: fixture },
      "@/lib/private-image-upload": {},
      "./workout-save": { createSaveQueue: () => () => {} },
      "./types": types,
    },
    {
      window: {
        setTimeout() {
          return 1;
        },
      },
    },
  );
  const store = { ...lib };
  for (const name of ["prefetchBulk", "loadBulk", "refreshBulk", "selectBulk"]) {
    store[name] = (...args) => {
      scope.push([name, ...args]);
      const value = lib[name](...args);
      if (value?.then) {
        pending.add(value);
        void value.then(
          () => pending.delete(value),
          () => pending.delete(value),
        );
      }
      return value;
    };
  }
  const access = presentationComponent("src/lib/bulk-access.ts", {
    "@tanstack/react-query": {
      ...query,
      useQuery: (opts) => ({
        ...client.getQueryState(opts.queryKey),
        isLoading: !client.getQueryState(opts.queryKey)?.data,
      }),
    },
    "@/integrations/supabase/client": { supabase: fixture },
    "./auth": auth,
    "./bulk-mode": mode,
    "./network-errors": network,
  });
  // Keep the real membership options except for the retention timer in this disposable client.
  const ownerOptions = access.bulkOwnerQueryOptions;
  access.bulkOwnerQueryOptions = (id) => ({ ...ownerOptions(id), gcTime: Infinity });
  const challengeAPI = presentationComponent("src/lib/challenge.ts", {
    "@tanstack/react-query": query,
    "@/integrations/supabase/client": { supabase: fixture },
    "./auth": auth,
    "./challenge-activity-data": activityData,
    "./privileged-rpcs.functions": {},
  });
  const modules = {
    "@/lib/store": store,
    "@/lib/bulk-access": access,
    "@/lib/auth": auth,
    "@/components/PageSkeleton": { PageSkeleton: "PageSkeleton" },
    "@/components/QueryCancellationRecovery": {},
    "@/lib/network-errors": { ...network, developmentErrorDiagnostic() {} },
  };
  const guard = presentationComponent(routeFile, {
    ...modules,
    react: {},
    "@/components/AppShell": {},
    "@/components/ui-kit": {},
    "@tanstack/react-router": {
      createFileRoute: () => (options) => options,
      redirect: (options) => options,
    },
  }).Route.beforeLoad;
  const layout = accountUI(routeFile, "Route", {
    ...modules,
    "@tanstack/react-router": {
      Outlet: "Outlet",
      useLocation: () => ({ pathname }),
      useNavigate: () => (options) => redirects.push(options.to),
    },
  });
  t.after(() => layout.dispose());
  const settle = async () => {
    while (pending.size) await Promise.allSettled([...pending]);
  };
  const load = (path = endurance, controller = new AbortController()) =>
    guard({
      location: { pathname: path },
      context: { user: identity(user), queryClient: client },
      abortController: controller,
    });
  const enter = async (path = endurance) => {
    await load(path);
    pathname = path;
    layout.render();
    await settle();
    return layout.render();
  };
  const watch = (options) => {
    const observer = new query.QueryObserver(client, { ...options, gcTime: Infinity });
    const close = observer.subscribe(() => {});
    t.after(close);
    return { observer, close };
  };
  const scan = (id = user) => ({
    ...challengeAPI.enduranceActivitiesQueryOptions("challenge", range, id),
    retry: false,
  });
  const switchTo = async (id) => {
    user = id;
    auth.observeAuthIdentity(id);
    lib.clearBulk();
    await resetUserScopedQueries(client);
  };
  return {
    client,
    scope,
    redirects,
    sessionReads,
    calls,
    controls,
    renderPath(path) {
      pathname = path;
      return layout.render();
    },
    store,
    access,
    challengeAPI,
    enter,
    load,
    settle,
    layout,
    watch,
    scan,
    tables,
    switchTo,
    membership,
    auth,
    pathname: () => pathname,
    historyMetrics: () =>
      metrics(calls.filter(({ table, type }) => type === "sign" || compatibilityTable(table))),
    counts: () =>
      Object.fromEntries(
        [...new Set(calls.map(({ table }) => table))].map((table) => [
          table,
          calls.filter((call) => call.table === table).length,
        ]),
      ),
  };
}

for (const [label, days, workouts, notes, photos, expectedHistory] of fixtureSizes) {
  for (const product of ["public", "legacy"]) {
    test(`cold ${product} Endurance keeps exact D1 ${label} history on its subsequent full-history route only`, async (t) => {
      const f = setup(t, { history: [days, workouts, notes, photos], product });
      assert.equal((await f.enter()).type, "Outlet");
      assert.equal(
        mode.accountProductMode(f.client.getQueryData(["bulk-memberships", account])),
        product,
      );
      const member = f.watch(f.access.bulkOwnerQueryOptions(account));
      const challenge = f.watch(f.challengeAPI.myChallengeQueryOptions(undefined, account));
      await until(() => challenge.observer.getCurrentResult().isSuccess);
      const activities = f.watch(f.scan());
      await until(() => activities.observer.getCurrentResult().isSuccess);
      const actual = activities.observer.getCurrentResult().data;
      assert.deepEqual(
        JSON.parse(JSON.stringify(actual.map((row) => row.id))),
        Array.from({ length: 25 }, (_, i) => activity(24 - i).id),
      );
      const runs = enduranceModel.runningPeriodStats(actual, account, range);
      const rides = enduranceModel.cyclingPeriodStats(actual, account, range);
      assert.deepEqual(
        [runs.runs, runs.distanceKm, runs.pace, rides.rides, rides.distanceKm, rides.speed],
        [13, 26, 450, 12, 120, 40],
      );
      const cold = f.historyMetrics();
      const coldSnapshot = f.store.useAppData();
      const coldCalls = f.calls.length;
      const coldSessionReads = f.sessionReads.length;
      const legitimate = metrics(
        f.calls.filter(
          ({ table }) => table === "challenge_activities" || table === "challenge_members",
        ),
      );
      t.diagnostic(
        JSON.stringify({
          kind: "cold",
          label,
          product,
          inventory: f.counts(),
          history: cold,
          memberships: metrics(f.calls.filter(({ table }) => table === "bulk_members")),
          legitimate,
          localSessionReads: coldSessionReads,
          output: [
            runs.runs,
            runs.distanceKm,
            runs.pace,
            rides.rides,
            rides.distanceKm,
            rides.speed,
          ],
          calls: f.scope,
          dataIds: actual.map(({ id }) => id),
        }),
      );
      assert.equal(
        await pull.refreshActiveContent(
          f.client,
          () => true,
          new AbortController().signal,
          f.store.refreshBulk,
        ),
        "refreshed",
      );
      const refreshHistory = metrics(
        f.calls
          .slice(coldCalls)
          .filter(({ table, type }) => type === "sign" || compatibilityTable(table)),
      );
      t.diagnostic(
        JSON.stringify({
          kind: "refresh",
          localSessionReads: f.sessionReads.length - coldSessionReads,
          label,
          product,
          history: refreshHistory,
          legitimate: metrics(
            f.calls
              .slice(coldCalls)
              .filter(
                ({ table }) => table === "challenge_activities" || table === "challenge_members",
              ),
          ),
          memberships: metrics(
            f.calls.slice(coldCalls).filter(({ table }) => table === "bulk_members"),
          ),
        }),
      );
      assert.equal(member.observer.getCurrentResult().status, "success");
      const beforeFull = f.calls.length;
      assert.equal((await f.enter("/bulk/progress/strength")).type, "Outlet");
      const snapshot = f.store.useAppData();
      const subsequent = metrics(f.calls.slice(beforeFull));
      assert.equal(Object.keys(snapshot.days).length, days);
      assert.equal(Object.keys(snapshot.workouts).length, workouts);
      assert.equal(Object.keys(snapshot.weekNotes).length, notes);
      assert.equal(snapshot.photos.length, photos);
      const warmCalls = f.calls.length;
      await f.enter(endurance);
      await f.enter("/bulk/progress/strength");
      assert.equal(f.store.useAppData(), snapshot);
      assert.equal(
        f.calls.length,
        warmCalls,
        "warm back and repeated navigation reuse the loaded profile",
      );
      assert.equal(
        await pull.refreshActiveContent(
          f.client,
          () => true,
          new AbortController().signal,
          f.store.refreshBulk,
        ),
        "refreshed",
      );
      const warmRefresh = metrics(
        f.calls
          .slice(warmCalls)
          .filter(({ table, type }) => type === "sign" || compatibilityTable(table)),
      );
      t.diagnostic(
        JSON.stringify({
          kind: "subsequent",
          label,
          product,
          history: subsequent,
          warmHistory: noHistory,
          warmRefresh,
          confirmed: snapshot.targets.calories,
        }),
      );
      assert.deepEqual(cold, noHistory);
      assert.equal(coldSnapshot, null);
      assert.deepEqual(refreshHistory, noHistory);
      assert.deepEqual(subsequent, expectedHistory);
      assert.deepEqual(warmRefresh, expectedHistory);
    });
  }
}

test("the generated Endurance ancestry bypasses the Overview leaf, and actual router intent still loads other destinations", async (t) => {
  const tree = readFileSync(new URL("../src/routeTree.gen.ts", import.meta.url), "utf8");
  assert.match(
    tree,
    /id: '\/progress_\/endurance',\s+path: '\/progress\/endurance',\s+getParentRoute: \(\) => AuthenticatedBulkRouteRoute/,
  );
  const f = setup(t, { history: [28, 12, 4, 3] });
  const root = createRootRoute();
  const fitness = createRoute({
    getParentRoute: () => root,
    path: "bulk",
    beforeLoad: ({ location, abortController }) => f.load(location.pathname, abortController),
  });
  const routes = ["/", "progress", "progress/endurance", "training"].map((path) =>
    createRoute({ getParentRoute: () => fitness, path }),
  );
  const router = createRouter({
    routeTree: root.addChildren([fitness.addChildren(routes)]),
    history: createMemoryHistory({ initialEntries: ["/bulk"] }),
    defaultPreload: "intent",
    defaultPreloadStaleTime: 30_000,
  });
  await router.load();
  t.diagnostic(
    JSON.stringify({
      kind: "initial-router",
      location: router.state.location.pathname,
      matches: router.state.matches.map(({ routeId, status, error }) => ({
        routeId,
        status,
        error: error?.stack ?? error,
      })),
      inventory: f.counts(),
    }),
  );
  f.renderPath("/bulk");
  assert.equal(f.renderPath("/bulk").type, "Outlet");
  assert.deepEqual(f.historyMetrics(), noHistory);
  const matches = await router.preloadRoute({ to: endurance });
  assert.equal(matches.at(-1).routeId, endurance);
  await f.settle();
  t.diagnostic(
    JSON.stringify({
      kind: "router-intent",
      inventory: f.counts(),
      history: f.historyMetrics(),
      calls: f.scope,
    }),
  );
  assert.deepEqual(f.historyMetrics(), noHistory);
  await router.navigate({ to: endurance });
  assert.equal(f.renderPath(router.state.location.pathname).type, "Outlet");
  await router.preloadRoute({ to: "/bulk/training" });
  await f.settle();
  assert.deepEqual(f.historyMetrics(), fixtureSizes[1].at(-1));
  assert.equal(
    f.store.useAppData(),
    null,
    "preload starts reads without publishing a full snapshot",
  );
  await router.navigate({ to: "/bulk/training" });
  f.renderPath(router.state.location.pathname);
  await f.settle();
  assert.equal(f.renderPath("/bulk/training").type, "Outlet");
  assert.equal(f.store.useAppData().photos.length, 3);
  assert.deepEqual(f.historyMetrics(), fixtureSizes[1].at(-1));
});

test("exact Endurance with a trailing slash stays metadata-only; sibling, descendant and full-history paths keep hydration", async (t) => {
  const f = setup(t);
  for (const path of [
    "/bulk",
    "/bulk/",
    "/bulk/progress/achievements",
    endurance,
    endurance + "/",
  ]) {
    assert.equal((await f.enter(path)).type, "Outlet");
    assert.deepEqual(f.historyMetrics(), noHistory);
  }
  for (const path of [
    endurance + "/details",
    endurance + "-other",
    "/bulk/progress",
    "/bulk/history",
    "/bulk/progress/photos",
  ]) {
    f.store.clearBulk();
    const before = f.calls.length;
    assert.equal((await f.enter(path)).type, "Outlet");
    assert.deepEqual(metrics(f.calls.slice(before)), fixtureSizes[0].at(-1));
  }
  const warm = f.calls.length;
  const snapshot = f.store.useAppData();
  await f.enter(endurance);
  assert.equal(f.calls.length, warm, "Progress to Endurance reuses the already confirmed profile");
  assert.equal(f.store.useAppData(), snapshot);
});

test("Core deep links are still denied after membership, without touching history or Challenge", async (t) => {
  const f = setup(t, { product: "core" });
  for (const path of [endurance, endurance + "/"]) {
    await assert.rejects(
      f.load(path),
      (error) => error.to === "/bulk-access-denied" && error.replace === true,
    );
    assert.equal(f.renderPath(path), null);
  }
  assert.equal(f.redirects.at(-1), "/bulk-access-denied");
  assert.deepEqual(f.counts(), { bulk_members: 1 });
  assert.equal(f.store.useAppData(), null);
});

test("public owner priority and a subsequent different Legacy profile never inherit the old store", async (t) => {
  const f = setup(t);
  f.tables.bulk_members.unshift(
    f.membership(account, "legacy-profile", null),
    f.membership(account, "inactive-profile", "inactive"),
  );
  await f.enter("/bulk/progress");
  assert.equal(f.store.getBulkId(), profile);
  assert.equal(f.store.useAppData().targets.calories, 2600);
  f.client.removeQueries({ queryKey: ["bulk-memberships", account] });
  f.tables.bulk_members.pop();
  await f.enter(endurance);
  assert.equal(f.store.getBulkId(), "legacy-profile");
  assert.equal(f.store.useAppData(), null);
  assert.deepEqual(f.historyMetrics(), fixtureSizes[0].at(-1));
});

test("unrelated full snapshot preload can complete while Endurance renders as metadata-only", async (t) => {
  const f = setup(t, { history: [28, 12, 4, 3] });
  const hold = deferred();
  f.controls.beforeRead = ({ table }) => (table === "bulk_targets" ? hold.promise : undefined);
  t.after(() => hold.resolve());
  await f.load("/bulk/progress/photos");
  await until(() => f.calls.some(({ table }) => table === "bulk_targets"));
  await f.load(endurance);
  assert.equal(
    f.renderPath(endurance).type,
    "PageSkeleton",
    "metadata selection commits in its own effect",
  );
  assert.equal(f.renderPath(endurance).type, "Outlet");
  assert.equal(f.store.useAppData(), null);
  t.diagnostic(
    JSON.stringify({
      kind: "concurrent",
      pendingCompatibility: f.historyMetrics(),
      helpers: f.scope,
    }),
  );
  assert.equal(f.scope.filter(([name]) => name === "prefetchBulk").length, 1);
  hold.resolve();
  await f.settle();
  assert.equal(f.store.useAppData(), null);
  assert.equal((await f.enter("/bulk/progress/photos")).type, "Outlet");
  assert.equal(f.store.useAppData().photos.length, 3);
  assert.deepEqual(f.historyMetrics(), fixtureSizes[1].at(-1));
});

for (const [label, visits] of [
  ["different account", ["replacement"]],
  ["A to B to A", ["replacement", account]],
  ["logout", [null]],
  ["route abort", []],
]) {
  test(`late membership cannot select metadata after ${label}`, async (t) => {
    const f = setup(t);
    const hold = deferred();
    f.controls.beforeRead = () => hold.promise;
    t.after(() => hold.resolve());
    const controller = new AbortController();
    const attempt = assert.rejects(f.load(endurance, controller), query.isCancelledError);
    await until(() => f.calls.length === 1);
    const [{ signal }] = f.calls;
    assert.ok(signal && !signal.aborted);
    if (!visits.length) controller.abort();
    for (const visitor of visits) await f.switchTo(visitor);
    hold.resolve();
    await attempt;
    assert.equal(f.store.getBulkId(), null);
    assert.equal(f.store.useAppData(), null);
    assert.deepEqual(f.historyMetrics(), noHistory);
    if (visits.length) assert.ok(signal.aborted, "account reset also aborts the query transport");
    if (visits.length === 2) {
      f.controls.beforeRead = async () => {};
      assert.equal((await f.enter(endurance)).type, "Outlet");
      assert.equal(f.store.getBulkId(), profile);
      assert.equal(f.counts().bulk_members, 2);
    }
    if (visits.length === 1 && visits[0]) {
      f.tables.bulk_members.push(f.membership(visits[0], "replacement-profile", "active"));
      assert.equal((await f.enter(endurance)).type, "Outlet");
      assert.equal(f.store.getBulkId(), "replacement-profile");
      assert.equal(f.store.useAppData(), null);
    }
  });
}

test("unverified offline and failed membership resolution never open Endurance as empty", async (t) => {
  const f = setup(t);
  query.onlineManager.setOnline(false);
  t.after(() => query.onlineManager.setOnline(true));
  const options = f.access.bulkOwnerQueryOptions(account);
  const attempt = assert.rejects(f.load(), /Membership unavailable/);
  await until(() => f.client.getQueryState(options.queryKey)?.fetchStatus === "paused");
  assert.equal(f.renderPath(endurance).type, "PageSkeleton");
  assert.deepEqual(f.counts(), {});
  f.controls.beforeRead = async () => {
    throw new Error("Membership unavailable");
  };
  query.onlineManager.setOnline(true);
  await attempt;
  assert.equal(f.renderPath(endurance).type, "PageSkeleton", "router owns the guard error");
  assert.equal(f.store.getBulkId(), null);
  assert.deepEqual(f.counts(), { bulk_members: 1 });
});

function activityView(t, f) {
  const challenge = f.watch(f.challengeAPI.myChallengeQueryOptions(undefined, account));
  let activities;
  const view = accountUI("src/routes/_authenticated/bulk/progress_.endurance.tsx", "Route", {
    "@/lib/auth": f.auth,
    "@/lib/challenge": {
      ...f.challengeAPI,
      useMyChallenge: () => challenge.observer.getCurrentResult(),
      useEnduranceActivities(id, requestedRange) {
        if (!id) return { status: "pending", fetchStatus: "idle" };
        assert.equal(id, "challenge");
        assert.deepEqual({ ...requestedRange }, range);
        activities ??= f.watch(f.scan());
        return activities.observer.getCurrentResult();
      },
    },
    "@/lib/progress-view": { useProgressPeriod: () => ["all", () => {}], chartAxis: {} },
    "@/lib/progress-period": {
      ...progress,
      progressRange: () => ({ start: null, end: range.end }),
      previousProgressRange: () => null,
    },
    "@/lib/calc": calc,
    "@/lib/endurance-progress": enduranceModel,
    "@/components/ProgressChrome": {
      ProgressHeader: "ProgressHeader",
      PeriodPicker: "PeriodPicker",
      ProgressNav: "ProgressNav",
    },
    "@/components/ui-kit": { Card: "Card", DataError: "DataError" },
    recharts: Object.fromEntries(
      ["Line", "LineChart", "ResponsiveContainer", "Tooltip", "XAxis", "YAxis"].map((name) => [
        name,
        name,
      ]),
    ),
  });
  t.after(() => view.dispose());
  return { view, challenge, activity: () => activities?.observer };
}

test("no Challenge and verified empty are different UI states, with no activity request for the former", async (t) => {
  const absent = setup(t, { noChallenge: true });
  const absentView = activityView(t, absent);
  await until(() => absentView.challenge.observer.getCurrentResult().isSuccess);
  assert.match(absentView.view.text(), /No challenge yet/);
  assert.deepEqual(absent.counts(), { challenge_members: 1 });

  const empty = setup(t, { rows: [] });
  const emptyView = activityView(t, empty);
  await until(() => emptyView.challenge.observer.getCurrentResult().isSuccess);
  emptyView.view.render();
  await until(() => emptyView.activity().getCurrentResult().isSuccess);
  assert.match(emptyView.view.text(), /No runs yet/);
  emptyView.view.button("Ride").props.onClick();
  assert.match(emptyView.view.text(), /No rides yet/);
  assert.deepEqual(empty.counts(), { challenge_members: 1, challenge_activities: 1 });
});

test("Endurance fails closed on a later page error and shows only confirmed owner history during offline refresh", async (t) => {
  const f = setup(t);
  const screen = activityView(t, f);
  const hold = deferred();
  t.after(() => hold.resolve());
  f.controls.beforeRead = async ({ cursor }) => {
    if (cursor) {
      await hold.promise;
      throw new Error("Second page failed");
    }
  };
  await until(() => screen.challenge.observer.getCurrentResult().isSuccess);
  assert.match(screen.view.text(), /Loading complete history/);
  await until(() => f.calls.some(({ cursor }) => cursor));
  assert.equal(screen.activity().getCurrentResult().data, undefined);
  hold.resolve();
  await until(() => screen.activity().getCurrentResult().isError);
  const [error] = screen.view.find("DataError");
  assert.match(error.props.message, /Could not load your activities/);
  assert.doesNotMatch(screen.view.text(), /No runs yet/);
  f.controls.beforeRead = async () => {};
  error.props.onRetry();
  await until(() => screen.activity().getCurrentResult().isSuccess);
  const before = f.calls.length;
  query.onlineManager.setOnline(false);
  t.after(() => query.onlineManager.setOnline(true));
  const refresh = screen.activity().refetch();
  await until(() => screen.activity().getCurrentResult().fetchStatus === "paused");
  assert.match(screen.view.text(), /Offline. Showing previously loaded private history/);
  assert.match(screen.view.text(), /26.0 kmRunning distance/);
  screen.view.button("Ride").props.onClick();
  assert.match(screen.view.text(), /120.0 kmCycling distance/);
  assert.equal(f.calls.length, before);
  query.onlineManager.setOnline(true);
  await refresh;
  assert.deepEqual(f.historyMetrics(), noHistory);
});

test("logout aborts delayed activity hydration even when the transport delivers a late first page", async (t) => {
  const f = setup(t);
  const hold = deferred();
  f.controls.beforeRead = () => hold.promise;
  t.after(() => hold.resolve());
  const options = f.scan();
  const result = assert.rejects(f.client.fetchQuery(options), query.isCancelledError);
  await until(() => f.calls.length === 1);
  const guard = assert.rejects(
    options.queryFn({ signal: new AbortController().signal }),
    query.isCancelledError,
  );
  await until(() => f.calls.length === 2);
  assert.equal(f.calls[0].authorization, "Bearer fixture-" + account);
  await f.switchTo(null);
  hold.resolve();
  await Promise.all([result, guard]);
  assert.ok(f.calls[0].signal.aborted);
  assert.equal(f.client.getQueryData(options.queryKey), undefined);
  assert.equal(f.calls.length, 2, "obsolete reads do not request the second page");
});

test("the authored Endurance pull gesture refreshes active data without populating a cold snapshot", async (t) => {
  const f = setup(t);
  await f.enter(endurance);
  const screen = activityView(t, f);
  await until(() => screen.challenge.observer.getCurrentResult().isSuccess);
  screen.view.render();
  await until(() => screen.activity().getCurrentResult().isSuccess);
  const listeners = new Map();
  const ui = accountUI(
    "src/components/PullToRefresh.tsx",
    "PullToRefresh",
    {
      "@tanstack/react-query": { ...query, useQueryClient: () => f.client },
      "@tanstack/react-router": { useLocation: () => ({ pathname: f.pathname() }) },
      "@/lib/store": f.store,
      "@/lib/pull-to-refresh": pull,
      "@/lib/source-sync": { captureSourceScope: () => ({ isCurrent: () => true }) },
      sonner: { toast: { message() {} } },
    },
    { children: "page" },
    {
      window: { scrollY: 0, setTimeout: () => 1, clearTimeout() {} },
      AbortController,
      Element: class {},
      document: {
        addEventListener: (name, listener) => listeners.set(name, listener),
        removeEventListener: (name) => listeners.delete(name),
      },
    },
  );
  t.after(() => ui.dispose());
  const before = f.calls.length;
  ui.render();
  for (const [name, y] of [
    ["touchstart", 0],
    ["touchmove", 300],
    ["touchend", 300],
  ]) {
    listeners.get(name)({ touches: [{ clientY: y, clientX: 0 }], preventDefault() {} });
  }
  await until(() =>
    [...walk(ui.render())].some(
      (node) => node.props.role === "status" && textOf(node) === "Content refreshed",
    ),
  );
  assert.equal(f.calls.length - before, 6);
  assert.deepEqual(f.historyMetrics(), noHistory);
  assert.equal(f.store.useAppData(), null);
});

test("paused first activity read shows offline status until a complete empty result is confirmed", async (t) => {
  const f = setup(t, { rows: [] });
  const screen = activityView(t, f);
  await until(() => screen.challenge.observer.getCurrentResult().isSuccess);
  query.onlineManager.setOnline(false);
  t.after(() => query.onlineManager.setOnline(true));
  assert.match(screen.view.text(), /Offline. Connect to load complete history/);
  assert.doesNotMatch(screen.view.text(), /No runs yet/);
  assert.deepEqual(f.counts(), { challenge_members: 1 });
  query.onlineManager.setOnline(true);
  await until(() => screen.activity().getCurrentResult().isSuccess);
  assert.match(screen.view.text(), /No runs yet/);
});
