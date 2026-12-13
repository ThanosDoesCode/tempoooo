import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import * as query from "@tanstack/react-query";
import { readRetryDelay, shouldRetryRead } from "../src/lib/network-errors.ts";
import { accountUI, deferred } from "./account-ui-fixture.mjs";
import {
  A,
  B,
  C,
  page,
  row,
  leaderboardFixture,
  panelModules,
} from "./community-leaderboard-fixture.mjs";
import { resetUserScopedQueries } from "../src/lib/query-cancellation.ts";

const componentFile = "src/components/CommunityLeaderboard.tsx";

async function until(check) {
  for (let attempt = 0; attempt < 80 && !check(); attempt++) await setImmediate();
  assert.ok(check(), "Expected observer state did not arrive");
}

function mounted(t, respond, optionsOverride) {
  const f = leaderboardFixture(t, optionsOverride);
  if (respond) f.respond(respond);
  query.onlineManager.setOnline(true);
  f.client.mount();
  const options = f.options();
  const observer = new query.InfiniteQueryObserver(f.client, options);
  const stop = observer.subscribe(() => {});
  t.after(() => {
    stop();
    f.client.unmount();
    query.onlineManager.setOnline(true);
  });
  const panel = (online) =>
    accountUI(componentFile, "CommunityLeaderboardPanel", panelModules(f.api), {
      userId: A,
      type: "run",
      timezone: "UTC",
      query: observer.getCurrentResult(),
      online,
      onTypeChange() {},
    }).text();
  return { ...f, initial: options, observer, panel, stop };
}

function mountLive(t, f) {
  const ui = accountUI(componentFile, "CommunityLeaderboardLive", {
    "@/lib/auth": { useAuth: () => ({ user: { id: A } }) },
    "@tanstack/react-query": {
      onlineManager: query.onlineManager,
      useQueryClient: () => f.client,
      useQuery: (options) => ({
        data: f.client.getQueryData(options.queryKey) ?? options.initialData,
      }),
      useInfiniteQuery: (options) => {
        f.observer.setOptions({ ...options, gcTime: Infinity });
        return f.observer.getCurrentResult();
      },
    },
    "@/lib/community-features": { communityLeaderboardEnabled: true },
    "@/lib/community-query": f.community,
    "@/lib/community-leaderboard": { ...f.api, communityTimezone: () => "UTC" },
  });
  ui.render();
  t.after(() => ui.dispose());
  return ui;
}

test("actual paused rankings retain prior authorized rows in the observer but the panel must withhold them", async (t) => {
  const f = mounted(t);
  await until(() => f.observer.getCurrentResult().isSuccess);
  const cached = f.client.getQueryData(f.initial.queryKey);
  assert.match(f.panel(true), /@abcdefghijklmnopqrst/);
  query.onlineManager.setOnline(false);
  const offlineBeforeRefetch = f.panel(false);
  const pending = f.observer.refetch();
  await until(() => f.observer.getCurrentResult().fetchStatus === "paused");
  const paused = f.observer.getCurrentResult();
  const visible = f.panel(false);
  t.diagnostic(
    JSON.stringify({
      before: { cacheRows: cached.pages[0].rows.length },
      offlineBeforeRefetch,
      paused: {
        status: paused.status,
        fetchStatus: paused.fetchStatus,
        isFetching: paused.isFetching,
        cacheRows: f.client.getQueryData(f.initial.queryKey)?.pages[0].rows.length ?? 0,
        visible,
      },
    }),
  );
  await f.client.cancelQueries({ queryKey: f.initial.queryKey });
  await pending;
  assert.doesNotMatch(offlineBeforeRefetch, /@abcdefghijklmnopqrst|No rankings yet/);
  assert.doesNotMatch(visible, /@abcdefghijklmnopqrst|No rankings yet/);
  assert.match(visible, /Offline or reconnecting/);
});

test("an authorization failure with prior rankings clears the protected query payload", async (t) => {
  const f = mounted(t);
  await until(() => f.observer.getCurrentResult().isSuccess);
  f.respond(() => ({ data: null, error: { code: "42501" } }));
  await f.observer.refetch();
  assert.match(f.panel(true), /Could not load weekly rankings/);
  assert.doesNotMatch(f.panel(true), /@abcdefghijklmnopqrst|No rankings yet/);
  t.diagnostic(
    JSON.stringify({
      status: f.observer.getCurrentResult().status,
      retainedRows: f.client.getQueryData(f.initial.queryKey)?.pages[0].rows.length ?? 0,
      visible: f.panel(true),
    }),
  );
  assert.equal(f.client.getQueryData(f.initial.queryKey), undefined);
});

test("an old mounted observer cannot use an A key on a later visit to A", async (t) => {
  const f = mounted(t);
  await until(() => f.observer.getCurrentResult().isSuccess);
  const originalCalls = f.calls.length;
  f.switchUser(B);
  resetUserScopedQueries(f.client);
  f.switchUser(A);
  resetUserScopedQueries(f.client);
  await f.observer.refetch();
  t.diagnostic(
    JSON.stringify({
      callsBefore: originalCalls,
      callsAfter: f.calls.length,
      retainedRows: f.client.getQueryData(f.initial.queryKey)?.pages[0].rows.length ?? 0,
    }),
  );
  assert.equal(f.calls.length, originalCalls);
  assert.equal(f.client.getQueryData(f.initial.queryKey), undefined);
  const current = f.options();
  await f.client.fetchInfiniteQuery(current);
  assert.equal(f.client.getQueryData(current.queryKey).pages[0].self.user_id, A);
});

test("old relationship cleanup cannot release a pending privacy operation from a new visit", async (t) => {
  const f = leaderboardFixture(t);
  const enter = () => {
    const started = deferred(),
      hold = deferred();
    const result = f.community
      .withCommunityLeaderboardChange(f.client, A, async () => {
        started.resolve();
        await hold.promise;
      })
      .catch((error) => error);
    return { started, hold, result };
  };
  const old = enter();
  await old.started.promise;
  f.switchUser(B);
  resetUserScopedQueries(f.client);
  f.switchUser(A);
  resetUserScopedQueries(f.client);
  const latest = enter();
  await latest.started.promise;
  const privacy = f.community.communityPrivacyOptions(A).queryKey;
  old.hold.resolve();
  assert.ok(query.isCancelledError(await old.result));
  const pending = f.client.getQueryData(privacy);
  latest.hold.resolve();
  await latest.result;
  t.diagnostic(JSON.stringify({ newVisitOperationsPendingAfterOldCleanup: pending }));
  assert.equal(pending, 1);
});

test("the mounted leaderboard distinguishes initial loading, a verified ranking and a verified empty response", async (t) => {
  const first = deferred();
  const f = mounted(t, () => first.promise);
  const live = mountLive(t, f);
  assert.match(live.text(), /Loading weekly rankings/);
  assert.doesNotMatch(live.text(), /No rankings yet|@abcdefghijklmnopqrst/);
  first.resolve({ data: page(), error: null });
  await until(() => f.observer.getCurrentResult().isSuccess);
  assert.match(live.text(), /@abcdefghijklmnopqrst/);
  f.respond(() => ({
    data: page(A, "run", "UTC", { participants: 0, rows: [], self: null }),
    error: null,
  }));
  await f.observer.refetch();
  assert.match(live.text(), /No rankings yet/);
});

for (const denied of [false, true]) {
  test(`mounted reconnect requires a fresh read and keeps prior friend data unavailable, denial=${denied}`, async (t) => {
    const f = mounted(t);
    const live = mountLive(t, f);
    await until(() => f.observer.getCurrentResult().isSuccess);
    const ride = f.options("ride").queryKey;
    const ownerHistory = ["bulk-training-sessions", "completed", A];
    f.client.setQueryData(ride, { pages: [page(A, "ride")], pageParams: [null] });
    f.client.setQueryData(ownerHistory, { savedWorkouts: 3 });
    assert.match(live.text(), /@abcdefghijklmnopqrst/);

    const earlier = deferred();
    f.respond(() => earlier.promise);
    const oldRequest = f.observer.refetch();
    const oldSignal = f.calls.at(-1).signal;
    query.onlineManager.setOnline(false);
    assert.equal(oldSignal.aborted, true);
    assert.equal(f.client.getQueryData(f.initial.queryKey), undefined);
    assert.equal(f.client.getQueryData(ride), undefined);
    assert.deepEqual(f.client.getQueryData(ownerHistory), { savedWorkouts: 3 });
    assert.match(live.text(), /Offline or reconnecting/);
    assert.doesNotMatch(live.text(), /@abcdefghijklmnopqrst|No rankings yet|Refresh rankings/);

    const fresh = deferred();
    f.respond(() => fresh.promise);
    const beforeReconnect = f.calls.length;
    query.onlineManager.setOnline(true);
    assert.doesNotMatch(live.text(), /@abcdefghijklmnopqrst|No rankings yet/);
    await until(() => f.calls.length > beforeReconnect);
    earlier.resolve({ data: page(), error: null });
    await oldRequest;
    assert.equal(f.client.getQueryData(f.initial.queryKey), undefined);
    assert.doesNotMatch(live.text(), /@abcdefghijklmnopqrst|No rankings yet/);

    const next = page(A, "run", "UTC", {
      rows: [{ ...row(B, 5, 1, 1), username: "verified_friend" }],
    });
    fresh.resolve(denied ? { data: null, error: { code: "42501" } } : { data: next, error: null });
    if (denied) {
      await until(() => f.observer.getCurrentResult().isError);
      assert.equal(f.client.getQueryData(f.initial.queryKey), undefined);
      assert.match(live.text(), /Could not load weekly rankings/);
      assert.doesNotMatch(live.text(), /@abcdefghijklmnopqrst|No rankings yet/);
      f.respond(() => ({ data: next, error: null }));
      await f.observer.refetch();
    } else {
      await until(() => f.observer.getCurrentResult().isSuccess);
      assert.equal(f.calls.length, beforeReconnect + 1);
    }
    assert.match(live.text(), /@verified_friend/);
    assert.doesNotMatch(live.text(), /@abcdefghijklmnopqrst/);
  });
}

test("idle offline-to-online transition clears cached results before the fresh request starts", async (t) => {
  const f = mounted(t);
  const live = mountLive(t, f);
  await until(() => f.observer.getCurrentResult().isSuccess);
  const fresh = deferred();
  f.respond(() => fresh.promise);
  query.onlineManager.setOnline(false);
  query.onlineManager.setOnline(true); // No intervening React render or effect.
  assert.doesNotMatch(live.text(), /@abcdefghijklmnopqrst|No rankings yet/);
  assert.equal(f.client.getQueryData(f.initial.queryKey), undefined);
  await until(() => f.calls.length === 2);
  fresh.resolve({ data: page(), error: null });
  await until(() => f.observer.getCurrentResult().isSuccess);
  assert.match(live.text(), /@abcdefghijklmnopqrst/);
});

test("a paginated retry pausing while online cannot restore old pages before focus revalidation", async (t) => {
  const initialPage = page(A, "run", "UTC", {
    next_cursor: { user_id: A, distance_km: 6.99 },
  });
  const f = mounted(t, () => ({ data: initialPage, error: null }));
  const live = mountLive(t, f);
  await until(() => f.observer.getCurrentResult().isSuccess);
  t.after(() => query.focusManager.setFocused(undefined));
  query.focusManager.setFocused(false);
  f.observer.setOptions({ ...f.initial, retry: 1, retryDelay: 0 });
  f.respond(() => ({ data: null, error: new Error("Temporary next-page failure") }));
  const next = f.observer.fetchNextPage();
  await next;
  assert.equal(query.onlineManager.isOnline(), true);
  assert.equal(f.client.getQueryData(f.initial.queryKey), undefined);
  assert.doesNotMatch(live.text(), /@abcdefghijklmnopqrst/);
  f.respond(() => ({
    data: page(A, "run", "UTC", { participants: 0, rows: [], self: null }),
    error: null,
  }));
  query.focusManager.setFocused(true);
  await until(() => f.observer.getCurrentResult().isSuccess);
  assert.equal(f.calls.at(-1).args._after_user, undefined);
  assert.match(live.text(), /No rankings yet/);
  assert.doesNotMatch(live.text(), /@abcdefghijklmnopqrst/);
});

for (const [action, rpc] of [
  ["remove", "remove_community_friend"],
  ["block", "block_community_user"],
]) {
  test(`the actual ${action} RPC fence withholds the previous rankings and ignores a late page`, async (t) => {
    const f = mounted(t);
    const live = mountLive(t, f);
    await until(() => f.observer.getCurrentResult().isSuccess);
    const stale = deferred();
    const change = deferred();
    f.respond((call) => (call.name === rpc ? change.promise : stale.promise));
    const old = f.observer.refetch();
    const operation = f.community.withCommunityLeaderboardChange(f.client, A, () =>
      f.community.changeCommunityRelationship(action, { user_id: B, request_id: A }),
    );
    await until(() => f.calls.some((call) => call.name === rpc));
    assert.match(live.text(), /Updating connections/);
    assert.equal(f.client.getQueryData(f.initial.queryKey), undefined);
    stale.resolve({ data: page(), error: null });
    await old;
    assert.doesNotMatch(live.text(), /@abcdefghijklmnopqrst/);
    f.respond(() => ({
      data: page(A, "run", "UTC", { participants: 1, rows: [row(A)] }),
      error: null,
    }));
    change.resolve({ error: null });
    await operation;
    live.render(); // Consume the settled privacy counter and re-enable the mounted observer.
    await until(() => f.observer.getCurrentResult().isSuccess);
    assert.match(live.text(), /You/);
    assert.doesNotMatch(live.text(), /@abcdefghijklmnopqrst/);
  });
}

test("switching Run and Ride after offline recovery only shows the freshly authorized mode", async (t) => {
  const f = mounted(t);
  const live = mountLive(t, f);
  await until(() => f.observer.getCurrentResult().isSuccess);
  const oldRide = page(A, "ride", "UTC", {
    rows: [{ ...row(B, 25, 1, 1), username: "old_ride_friend" }],
  });
  f.client.setQueryData(f.options("ride").queryKey, { pages: [oldRide], pageParams: [null] });
  query.onlineManager.setOnline(false);
  live.button("Ride").props.onClick();
  assert.match(live.text(), /Offline or reconnecting/);
  assert.doesNotMatch(live.text(), /old_ride_friend|@abcdefghijklmnopqrst/);
  const fresh = deferred();
  f.respond(() => fresh.promise);
  query.onlineManager.setOnline(true);
  await until(() => f.calls.at(-1)?.args._activity_type === "ride");
  assert.doesNotMatch(live.text(), /old_ride_friend|@abcdefghijklmnopqrst|No rankings yet/);
  fresh.resolve({
    data: page(A, "ride", "UTC", {
      rows: [{ ...row(B, 26, 1, 1), username: "new_ride_friend" }],
    }),
    error: null,
  });
  await until(() => f.observer.getCurrentResult().isSuccess);
  assert.match(live.text(), /@new_ride_friend/);
  assert.doesNotMatch(live.text(), /old_ride_friend|@abcdefghijklmnopqrst/);
});

const retryError = { message: "Failed to fetch", status: 0 };
const previouslyAuthorized = page(A, "run", "UTC", {
  rows: [{ ...row(B, 7.25), username: "revoked_friend" }],
  next_cursor: { user_id: B, distance_km: 7.25 },
});
const currentlyAuthorized = page(A, "run", "UTC", {
  rows: [{ ...row(C, 4), username: "current_friend" }],
});

function retryFixture(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  query.focusManager.setFocused(true);
  assert.equal(shouldRetryRead(0, retryError), true);
  const f = mounted(t, () => ({ data: previouslyAuthorized, error: null }), {
    retryNetworkErrors: true,
  });
  t.after(() => query.focusManager.setFocused(undefined));
  const state = () => {
    const { status, fetchStatus, data, dataUpdatedAt } = f.client.getQueryState(f.initial.queryKey);
    return {
      status,
      fetchStatus,
      dataUpdatedAt,
      pages: data?.pages.map((item) => item.rows.map((rank) => rank.username)) ?? [],
      visible: f.panel(true),
    };
  };
  return { ...f, state };
}

for (const operation of ["pagination", "full refresh"]) {
  test(`an online and focused ${operation} failure never retries with pre-failure pages`, async (t) => {
    const f = retryFixture(t);
    await until(() => f.observer.getCurrentResult().isSuccess);
    if (operation === "full refresh") {
      f.respond(() => ({ data: currentlyAuthorized, error: null }));
      await f.observer.fetchNextPage();
      assert.equal(f.client.getQueryData(f.initial.queryKey).pages.length, 2);
    }
    const error = deferred();
    const recovery = deferred();
    f.respond((call) =>
      call.args._after_user ? error.promise : { data: previouslyAuthorized, error: null },
    );
    const load = operation === "full refresh" ? f.observer.refetch() : f.observer.fetchNextPage();
    await until(() => f.calls.at(-1)?.args._after_user === B);
    error.resolve({ data: null, error: retryError });
    await until(() => f.observer.getCurrentResult().failureCount > 0);
    const cleared = f.state();
    assert.equal(f.client.getQueryData(f.initial.queryKey), undefined);
    assert.equal(cleared.dataUpdatedAt, 0);
    assert.doesNotMatch(cleared.visible, /@revoked_friend|No rankings yet/);

    // The friendship changes remotely. Only the RPC fixture response changes; the local
    // privacy counter and relationship revision are intentionally untouched.
    f.respond(() => recovery.promise);
    const callsBefore = f.calls.length;
    t.mock.timers.tick(readRetryDelay(0));
    await setImmediate();
    const extraArgs = f.calls.slice(callsBefore).map((call) => ({
      after: call.args._after_user ?? null,
    }));
    recovery.resolve({ data: currentlyAuthorized, error: null });
    await load;
    const settled = f.state();
    t.diagnostic(JSON.stringify({ operation, cleared, extraArgs, settled }));
    assert.deepEqual(settled.pages, []);
    assert.doesNotMatch(settled.visible, /@revoked_friend|No rankings yet/);
    assert.deepEqual(extraArgs, []);
    assert.match(settled.visible, /Could not load weekly rankings/);

    f.respond(() => ({ data: currentlyAuthorized, error: null }));
    await f.observer.refetch();
    assert.equal(f.calls.at(-1).args._after_user, undefined);
    assert.equal(f.calls.at(-1).args._after_distance, undefined);
    assert.deepEqual(f.state().pages, [["current_friend"]]);
    assert.match(f.state().visible, /@current_friend/);
    assert.doesNotMatch(f.state().visible, /@revoked_friend/);
  });
}

for (const action of ["cancel", "unmount"]) {
  test(`${action} after a page error cannot revert to the pre-fetch protected snapshot`, async (t) => {
    const f = retryFixture(t);
    await until(() => f.observer.getCurrentResult().isSuccess);
    const error = deferred();
    const recovery = deferred();
    f.respond(() => error.promise);
    const load = f.observer.fetchNextPage();
    error.resolve({ data: null, error: retryError });
    await until(() => f.observer.getCurrentResult().failureCount > 0);
    assert.equal(f.client.getQueryData(f.initial.queryKey), undefined);
    f.respond(() => recovery.promise);
    const callsBefore = f.calls.length;
    t.mock.timers.tick(readRetryDelay(0));
    await setImmediate();
    const retryStarted = f.calls.length > callsBefore;
    if (action === "cancel") await f.client.cancelQueries({ queryKey: f.initial.queryKey });
    else f.stop();
    const afterCancellation = f.state();
    recovery.resolve({ data: currentlyAuthorized, error: null });
    await load;
    t.diagnostic(JSON.stringify({ action, retryStarted, afterCancellation, settled: f.state() }));
    assert.deepEqual(afterCancellation.pages, []);
    assert.doesNotMatch(afterCancellation.visible, /@revoked_friend/);
    assert.equal(f.client.getQueryData(f.initial.queryKey), undefined);
    assert.equal(retryStarted, false);
  });

  test(`${action} at the cache-clear notification cannot restore protected pages`, async (t) => {
    const f = retryFixture(t);
    await until(() => f.observer.getCurrentResult().isSuccess);
    const entry = f.client.getQueryCache().find({ queryKey: f.initial.queryKey });
    const error = deferred();
    f.respond(() => error.promise);
    const load = f.observer.fetchNextPage();
    let cancelled;
    let observed;
    const stop = f.client.getQueryCache().subscribe((event) => {
      if (
        cancelled ||
        event.type !== "updated" ||
        event.query !== entry ||
        event.query.state.data !== undefined
      )
        return;
      cancelled = true;
      if (action === "cancel") void f.client.cancelQueries({ queryKey: f.initial.queryKey });
      else f.stop();
      observed = f.state();
    });
    t.after(stop);
    error.resolve({ data: null, error: retryError });
    await load;
    t.diagnostic(
      JSON.stringify({ action, touchedInFlight: cancelled, observed, settled: f.state() }),
    );
    assert.equal(cancelled, true);
    assert.deepEqual(observed.pages, []);
    assert.equal(f.client.getQueryData(f.initial.queryKey), undefined);
    if (action === "cancel") assert.doesNotMatch(observed.visible, /@revoked_friend/);
  });
}
