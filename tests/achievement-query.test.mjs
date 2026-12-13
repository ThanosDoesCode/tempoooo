import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import * as query from "@tanstack/react-query";
import * as network from "../src/lib/network-errors.ts";
import * as pages from "../src/lib/query-pagination.ts";
import * as activities from "../src/lib/challenge-activity-data.ts";
import * as dates from "date-fns";
import * as achievements from "../src/lib/achievements.ts";
import * as goals from "../src/lib/goal-metrics.ts";
import * as history from "../src/lib/workout-history.ts";
import * as calc from "../src/lib/calc.ts";
import * as periods from "../src/lib/progress-period.ts";
import { privateHistoryReadiness } from "../src/lib/private-history-readiness.ts";
import { resetUserScopedQueries } from "../src/lib/query-cancellation.ts";
import { presentationComponent } from "./presentation-component-fixture.mjs";

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};
async function until(fn) {
  for (let i = 0; i < 100 && !fn(); i++) await setImmediate();
  assert.ok(fn());
}
function fixture({ cap = 200, fail = false, hold = null } = {}) {
  const calls = [];
  let userId = "a";
  const rows = Array.from({ length: 405 }, (_, i) => ({
    day: dates.format(dates.addDays(new Date(2025, 0, 1), i), "yyyy-MM-dd"),
    payload: { entries: [{ exercise: "Bodyweight", reps: [8] }] },
  }));
  const supabase = {
    auth: {
      getSession: async () => ({
        data: {
          session: userId ? { user: { id: userId }, access_token: `fixture-${userId}` } : null,
        },
        error: null,
      }),
    },
    from(table) {
      let cursor = null;
      const call = { table, filters: [], fields: null, signal: null };
      const q = {
        select(fields) {
          call.fields = fields;
          return q;
        },
        eq(k, v) {
          call.filters.push([k, v]);
          return q;
        },
        gt(k, v) {
          cursor = v;
          return q;
        },
        order() {
          return q;
        },
        limit() {
          return q;
        },
        maybeSingle() {
          return q;
        },
        setHeader(key, value) {
          assert.equal(key, "Authorization");
          assert.equal(value, `Bearer fixture-${userId}`);
          return q;
        },
        abortSignal(signal) {
          call.signal = signal;
          return q;
        },
        then(resolve, reject) {
          calls.push(call);
          return Promise.resolve(hold?.promise)
            .then(() =>
              fail
                ? { data: null, error: new Error("history page failed") }
                : {
                    data:
                      table === "challenge_members"
                        ? { challenges: { id: `challenge-${userId}`, start_date: "2026-01-01" } }
                        : rows.filter((r) => !cursor || r.day > cursor).slice(0, cap),
                    error: null,
                  },
            )
            .then(resolve, reject);
        },
      };
      return q;
    },
  };
  const auth = presentationComponent("src/lib/auth.ts", {
    react: {},
    "@tanstack/react-query": query,
    "@/integrations/supabase/client": { supabase },
    "@/lib/browser-data": {},
    "@/lib/network-errors": network,
    "./in-app-back": { observeNavigationIdentity() {} },
  });
  auth.observeAuthIdentity("a");
  const api = presentationComponent("src/lib/achievement-query.ts", {
    "@tanstack/react-query": query,
    "@/integrations/supabase/client": { supabase },
    "./auth": auth,
    "./query-pagination": pages,
    "./network-errors": network,
  });
  const challenge = presentationComponent("src/lib/challenge.ts", {
    "date-fns": dates,
    "@tanstack/react-query": query,
    "@/integrations/supabase/client": { supabase },
    "./auth": auth,
    "./challenge-activity-data": activities,
    "./privileged-rpcs.functions": {},
  });
  return {
    api,
    challenge,
    calls,
    auth,
    setUser(id) {
      userId = id;
      auth.observeAuthIdentity(id);
    },
  };
}
function client(t) {
  const c = new query.QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  c.mount();
  t.after(() => {
    c.unmount();
    c.clear();
    query.onlineManager.setOnline(true);
  });
  return c;
}
test("bounded Legacy history exhausts short caps, scopes owner/account and never reads photos/targets/days", async (t) => {
  const f = fixture({ cap: 37 });
  const c = client(t);
  const data = await c.fetchQuery(f.api.achievementLegacyHistoryOptions("profile-a", "a"));
  assert.equal(Object.keys(data.workouts).length, 405);
  assert.equal(f.calls.length, 12);
  assert.ok(
    f.calls.every(
      (call) =>
        call.table === "bulk_workouts" &&
        call.fields === "day,payload" &&
        call.filters.some(([k, v]) => k === "bulk_profile_id" && v === "profile-a") &&
        call.signal,
    ),
  );
});
test("Legacy read errors fail, never return a partial empty success", async (t) => {
  const f = fixture({ fail: true });
  const c = client(t);
  await assert.rejects(
    c.fetchQuery({ ...f.api.achievementLegacyHistoryOptions("profile-a", "a"), retry: false }),
    /history page failed/,
  );
});
for (const next of ["b", null])
  test(`late Legacy and membership reads cannot repopulate after ${next ?? "logout"}`, async (t) => {
    for (const source of ["legacy", "membership"]) {
      const hold = deferred(),
        f = fixture({ hold }),
        c = client(t);
      const options =
        source === "legacy"
          ? f.api.achievementLegacyHistoryOptions("profile-a", "a")
          : f.challenge.myChallengeQueryOptions(undefined, "a");
      const settled = c.fetchQuery({ ...options, retry: false }).catch((e) => e);
      await until(() => f.calls.length > 0);
      f.setUser(next);
      hold.resolve();
      assert.ok(query.isCancelledError(await settled));
      assert.equal(c.getQueryData(options.queryKey), undefined);
    }
  });
test("membership observers share one canonical account key; auth switch and membership errors fail closed", async (t) => {
  const f = fixture(),
    c = client(t);
  const options = f.challenge.myChallengeQueryOptions(undefined, "a");
  const a = new query.QueryObserver(c, options),
    b = new query.QueryObserver(c, options);
  const off = a.subscribe(() => {}),
    offB = b.subscribe(() => {});
  t.after(() => {
    off();
    offB();
  });
  await c.fetchQuery(options);
  assert.equal(f.calls.length, 1);
  f.setUser("b");
  await resetUserScopedQueries(c);
  assert.equal(c.getQueryData(options.queryKey), undefined);
  const other = f.challenge.myChallengeQueryOptions(undefined, "b");
  assert.notDeepEqual(options.queryKey, other.queryKey);
  assert.equal((await c.fetchQuery(other)).id, "challenge-b");
});
test("initial offline query stays unavailable and validated private cache recovers honestly", async (t) => {
  const f = fixture(),
    c = client(t);
  query.onlineManager.setOnline(false);
  const options = f.api.achievementLegacyHistoryOptions("profile-a", "a");
  const o = new query.QueryObserver(c, options);
  const off = o.subscribe(() => {});
  t.after(off);
  assert.equal(privateHistoryReadiness(o.getCurrentResult()).state, "offline");
  assert.equal(f.calls.length, 0);
  query.onlineManager.setOnline(true);
  await until(() => o.getCurrentResult().status === "success");
  assert.equal(privateHistoryReadiness(o.getCurrentResult()).ready, true);
  query.onlineManager.setOnline(false);
  const pending = o.refetch();
  void pending.catch(() => {});
  await until(() => o.getCurrentResult().fetchStatus === "paused");
  assert.match(privateHistoryReadiness(o.getCurrentResult()).message, /previously loaded/);
  query.onlineManager.setOnline(true);
  await pending;
});

function modelFixture() {
  let user = { id: "a" },
    stored = { workouts: {} },
    legacyState = { status: "pending", fetchStatus: "idle" },
    sessionState = { status: "success", fetchStatus: "idle", data: [] },
    challengeState = {
      status: "success",
      fetchStatus: "idle",
      data: { id: "challenge-a", start_date: "2026-01-01" },
    },
    activityState = { status: "pending", fetchStatus: "paused" };
  const calls = [];
  const api = presentationComponent("src/lib/achievement-model.ts", {
    react: { useMemo: (fn) => fn() },
    "@tanstack/react-query": {
      useQuery(options) {
        calls.push(["legacy", options.enabled]);
        return legacyState;
      },
    },
    "./auth": { useAuth: () => ({ user }) },
    "./calc.ts": calc,
    "./progress-model.ts": {
      useProgressMode: () => ({ mode: "public", bulkId: user ? `profile-${user.id}` : null }),
    },
    "./store": { useAppData: () => stored },
    "./bulk-training-sessions": { useCompletedBulkTrainingSessions: () => sessionState },
    "./progress-period.ts": periods,
    "./workout-history.ts": history,
    "./goal-metrics.ts": goals,
    "./challenge": {
      useMyChallenge: () => challengeState,
      useEnduranceActivities(id, range) {
        calls.push(["activity", id, range]);
        return activityState;
      },
    },
    "./private-history-readiness.ts": { privateHistoryReadiness },
    "./achievement-query": { achievementLegacyHistoryOptions: () => ({}) },
    "./achievements.ts": achievements,
  });
  return {
    read: () => api.useAchievements(),
    calls,
    set(values) {
      if ("user" in values) user = values.user;
      if ("stored" in values) stored = values.stored;
      if (values.legacy) legacyState = values.legacy;
      if (values.sessions) sessionState = values.sessions;
      if (values.challenge) challengeState = values.challenge;
      if (values.activities) activityState = values.activities;
    },
  };
}
test("model readiness is independent and an existing complete snapshot causes no duplicate Legacy history fetch", () => {
  const f = modelFixture();
  const r = f.read();
  assert.equal(r.sources.strength.state, "ready");
  assert.equal(r.sources.endurance.state, "offline");
  assert.equal(r.summary, null);
  assert.equal(r.items.find((a) => a.id === "strength.first-rep").state, "locked");
  assert.deepEqual(f.calls[0], ["legacy", false]);
  f.set({ activities: { status: "success", fetchStatus: "idle", data: [] } });
  assert.equal(f.read().summary.total, 22);
});
test("model withholds partial history, follows Challenge changes, logout and no-Challenge availability", () => {
  const f = modelFixture();
  f.set({ stored: null, legacy: { status: "pending", fetchStatus: "paused" } });
  assert.equal(f.read().sources.strength.state, "offline");
  f.set({
    legacy: { status: "success", fetchStatus: "idle", data: { workouts: {} } },
    challenge: {
      status: "success",
      fetchStatus: "idle",
      data: { id: "challenge-b", start_date: "2026-10-01" },
    },
    activities: { status: "pending", fetchStatus: "idle", data: undefined },
  });
  const changed = f.read();
  assert.equal(changed.sources.strength.state, "ready");
  assert.equal(changed.sources.endurance.state, "not-ready");
  assert.equal(f.calls.at(-1)[1], "challenge-b");
  f.set({ challenge: { status: "success", fetchStatus: "idle", data: null } });
  assert.equal(f.read().sources.endurance.state, "unavailable");
  f.set({ user: null });
  const loggedOut = f.read();
  assert.ok(loggedOut.items.every((a) => a.state === "unavailable"));
  assert.equal(loggedOut.summary, null);
});

test("membership lookup failure is not a successful no-Challenge result and a mismatched local account cannot read", async (t) => {
  const failing = fixture({ fail: true }),
    c = client(t);
  await assert.rejects(
    c.fetchQuery({ ...failing.challenge.myChallengeQueryOptions(undefined, "a"), retry: false }),
    /history page failed/,
  );
  const mismatch = fixture();
  mismatch.auth.observeAuthIdentity("b");
  const options = mismatch.challenge.myChallengeQueryOptions(undefined, "b");
  await assert.rejects(
    options.queryFn({ signal: new AbortController().signal }),
    query.isCancelledError,
  );
  assert.equal(mismatch.calls.length, 0);
});
test("existing workout/activity invalidations include bounded achievement caches", async (t) => {
  const f = fixture(),
    c = client(t);
  const options = f.api.achievementLegacyHistoryOptions("profile-a", "a");
  await c.fetchQuery(options);
  await c.invalidateQueries({ queryKey: ["bulk-training-sessions"], refetchType: "none" });
  assert.equal(c.getQueryState(options.queryKey).isInvalidated, true);
});
