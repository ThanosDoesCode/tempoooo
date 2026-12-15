import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import * as query from "@tanstack/react-query";
import * as badge from "../src/lib/account-notification-badge.ts";
import * as network from "../src/lib/network-errors.ts";
import { refreshAcknowledgedNotifications } from "../src/lib/account-notification-sync.ts";
import { resetUserScopedQueries } from "../src/lib/query-cancellation.ts";
import { refreshActiveContent } from "../src/lib/pull-to-refresh.ts";
import { accountReadFixture, presentationComponent } from "./presentation-component-fixture.mjs";
import { accountUI, deferred } from "./account-ui-fixture.mjs";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const serverTime = Date.parse("2026-12-14T20:00:00Z");
const dto = (count, expires = null) => ({
  count,
  asOf: new Date(serverTime).toISOString(),
  nextExpiry: expires === null ? null : new Date(serverTime + expires).toISOString(),
});
const plain = (value) => JSON.parse(JSON.stringify(value));
async function until(predicate) {
  for (let i = 0; i < 80; i++) {
    if (predicate()) return;
    await setImmediate();
  }
  assert.ok(predicate(), "Expected an observable query transition");
}
function clock() {
  let monotonic = 100;
  let wall = 70_000_000; // Deliberately skewed relative to the authoritative clock.
  let timer = 0;
  const timers = new Map();
  const wake = new EventTarget();
  return {
    now: () => ({ monotonic, wall }),
    setTimer(fn, delay) {
      timers.set(++timer, { fn, delay });
      return timer;
    },
    clearTimer: (id) => timers.delete(id),
    onWake(fn) {
      wake.addEventListener("wake", fn);
      return () => wake.removeEventListener("wake", fn);
    },
    advance(ms, wallMs = ms) {
      monotonic += ms;
      wall += wallMs;
    },
    timers,
    fire() {
      const [id, value] = timers.entries().next().value;
      timers.delete(id);
      value.fn();
    },
    wake: () => wake.dispatchEvent(new Event("wake")),
  };
}
test("scalar badge decoder accepts exact safe totals and timezone-aware microseconds only", () => {
  assert.deepEqual(
    badge.parseAccountNotificationBadge(dto(Number.MAX_SAFE_INTEGER)),
    dto(Number.MAX_SAFE_INTEGER),
  );
  assert.equal(
    badge.parseAccountNotificationBadge({
      count: 101,
      asOf: "2026-12-14T20:00:00.000001Z",
      nextExpiry: "2026-12-14T21:00:00.000002+01:00",
    }).count,
    101,
  );
  for (const bad of [
    null,
    undefined,
    [],
    {},
    [dto(4)],
    ...[-1, 0.1, 2 ** 53, "12", NaN, Infinity, null].map((count) => ({ ...dto(0), count })),
    { ...dto(0), recipient: A },
    {
      ...dto(0),
      asOf: "2026-02-29T20:00:00Z",
    },
    { ...dto(0), asOf: "2026-12-14T20:00:00" },
    { ...dto(0), nextExpiry: "infinity" },
    dto(0, 0),
    dto(0, -1),
  ])
    assert.throws(() => badge.parseAccountNotificationBadge(bad), /Invalid notification badge/);
});

test("timer clamps, re-arms after early callbacks, survives a backwards wall clock and cleans up", () => {
  const c = clock();
  const duration = badge.MAX_BADGE_TIMER_MS + 5_000;
  const start = c.now();
  c.advance(500);
  const proof = badge.badgeSnapshot(dto(120, duration), start, c.now());
  let expired = 0;
  const dispose = badge.watchBadgeExpiry(proof, () => expired++, c);
  assert.equal(c.timers.values().next().value.delay, badge.MAX_BADGE_TIMER_MS);
  c.fire(); // Timer fires early; never mark expired from the callback alone.
  assert.equal(expired, 0);
  assert.equal(c.timers.values().next().value.delay, badge.MAX_BADGE_TIMER_MS);
  c.advance(badge.MAX_BADGE_TIMER_MS, -1000);
  c.fire();
  assert.equal(c.timers.values().next().value.delay, 4500);
  c.advance(4499);
  c.wake();
  assert.equal(expired, 0);
  c.advance(1);
  c.fire();
  assert.equal(expired, 1);
  c.wake();
  assert.equal(expired, 1);
  assert.equal(c.timers.size, 0);
  dispose();
});
test("suspension or forward wall correction expires conservatively; proof expired at receipt never starts a timer", () => {
  const c = clock();
  const start = c.now();
  const snapshot = badge.badgeSnapshot(dto(1, 400), start, c.now());
  let expired = 0;
  const close = badge.watchBadgeExpiry(snapshot, () => expired++, c);
  c.advance(0, 400);
  c.wake();
  assert.equal(expired, 1);
  close();
  const arrivedLate = badge.badgeSnapshot(dto(2, 400), start, c.now());
  assert.equal(arrivedLate.expiredAtReceipt, true);
  assert.equal(
    badge.watchBadgeExpiry(arrivedLate, () => expired++, c),
    undefined,
  );
  assert.equal(c.timers.size, 0);

  const stillFresh = badge.badgeSnapshot(dto(2, 400), c.now(), c.now());
  const dispose = badge.watchBadgeExpiry(stillFresh, () => expired++, c);
  assert.equal(c.timers.size, 1);
  dispose();
  c.advance(500);
  c.wake();
  assert.equal(c.timers.size, 0);
  assert.equal(expired, 1);
});

function fixture(t, { enabled = true, read = async () => dto(2) } = {}) {
  const time = clock();
  const calls = [];
  const client = new query.QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  client.mount();
  const auth = accountReadFixture(A);
  let owner = A;
  const useAuth = () => ({ user: owner ? { id: owner } : null, ready: true });
  const switchTo = (next) => {
    const changed = next !== owner;
    owner = next;
    auth.observeAuthIdentity(next);
    if (changed) resetUserScopedQueries(client);
  };
  const doc = new EventTarget();
  const win = new EventTarget();
  let current;
  const api = {
    readAccountNotificationBadge: async ({ data, signal }) => {
      assert.equal(data.expectedUserId, owner, "new transports belong to the current account");
      calls.push({ owner, signal });
      return read({ owner, signal });
    },
  };
  const modules = {
    "./auth": { ...auth, useAuth },
    "@tanstack/react-query": {
      ...query,
      useQueryClient: () => client,
      useQuery: (opts) => {
        if (!current) {
          const observer = new query.QueryObserver(client, { ...opts, gcTime: Infinity });
          current = { observer, close: observer.subscribe(() => {}) };
        } else current.observer.setOptions({ ...opts, gcTime: Infinity });
        return current.observer.getCurrentResult();
      },
    },
    "./privileged-rpcs.functions": api,
    "./network-errors": network,
    "./account-notification-badge-feature": { accountNotificationBadgeEnabled: enabled },
    "./account-notification-badge": {
      ...badge,
      badgeClock: time.now,
      badgeSnapshot: (value, start) => badge.badgeSnapshot(value, start, time.now()),
      badgeRemaining: (snapshot) => badge.badgeRemaining(snapshot, time.now()),
    },
  };
  const file = "src/lib/account-notification-badge-query.ts";
  const opts = presentationComponent(file, { ...modules, react: {} }).accountBadgeOptions;
  const view = accountUI(
    file,
    "useAccountNotificationBadge",
    modules,
    {},
    {
      window: win,
      document: doc,
      setTimeout: time.setTimer,
      clearTimeout: time.clearTimer,
    },
  );
  const dispose = () => {
    view.dispose();
    current?.close();
    current = undefined;
  };
  const remount = () => {
    current?.close();
    current = undefined;
    view.remount();
  };
  t.after(() => {
    dispose();
    client.unmount();
    client.clear();
    query.onlineManager.setOnline(true);
  });
  return {
    client,
    calls,
    auth,
    switchTo,
    time,
    view,
    opts,
    dispose,
    remount,
    observer: () => current.observer,
    respond: (handler) => {
      read = handler;
    },
    focus: () => win.dispatchEvent(new Event("focus")),
  };
}

test("idle invalidation stays stale after cancelled revalidation and remount until a successful read", async (t) => {
  const f = fixture(t, { read: async () => dto(12) });
  f.view.render();
  await until(() => f.observer().getCurrentResult().isSuccess);
  assert.deepEqual(plain(f.view.render()), { state: "confirmed", count: 12 });
  const { queryKey } = f.opts(A);
  const old = deferred();
  f.respond(() => old.promise);
  await f.client.invalidateQueries({ queryKey, refetchType: "none" });
  assert.equal(f.observer().getCurrentResult().fetchStatus, "idle");
  assert.equal(f.observer().getCurrentResult().isStale, true);
  const invalidated = plain(f.view.render());
  const verification = f.observer().refetch();
  await until(() => f.calls.length === 2);
  await f.client.cancelQueries({ queryKey });
  await verification;
  assert.equal(f.client.getQueryState(queryKey).isInvalidated, true);
  old.resolve(dto(99));
  await setImmediate();
  const reverted = plain(f.view.render());
  const fresh = deferred();
  f.respond(() => fresh.promise);
  f.remount();
  assert.deepEqual(plain(f.view.render()), { state: "stale", count: 12 });
  await until(() => f.calls.length === 3);
  fresh.resolve(dto(3));
  await until(() => f.observer().getCurrentResult().data.badge.count === 3);
  assert.deepEqual(plain(f.view.render()), { state: "confirmed", count: 3 });
  assert.deepEqual(
    [invalidated, reverted],
    [
      { state: "stale", count: 12 },
      { state: "stale", count: 12 },
    ],
  );
});

test("cancelling a read started before explicit invalidation cannot restore confirmation", async (t) => {
  const f = fixture(t);
  f.view.render();
  await until(() => f.observer().getCurrentResult().isSuccess);
  const { queryKey } = f.opts(A);
  const pending = deferred();
  f.respond(() => pending.promise);
  const verification = f.observer().refetch();
  await until(() => f.calls.length === 2);
  await f.client.invalidateQueries({ queryKey, refetchType: "none" });
  await f.client.cancelQueries({ queryKey });
  await verification;
  assert.equal(
    f.client.getQueryState(queryKey).isInvalidated,
    false,
    "TanStack reverted the pre-invalidation flag",
  );
  pending.resolve(dto(99));
  await setImmediate();
  assert.deepEqual(plain(f.view.render()), { state: "stale", count: 2 });
  f.respond(async () => dto(2));
  await f.observer().refetch();
  assert.deepEqual(plain(f.view.render()), { state: "confirmed", count: 2 });
});

test("ordinary elapsed staleTime alone does not classify an idle verified badge as invalidated", async (t) => {
  const f = fixture(t);
  f.view.render();
  await until(() => f.observer().getCurrentResult().isSuccess);
  const { queryKey } = f.opts(A);
  f.client.setQueryData(queryKey, (proof) => proof, { updatedAt: Date.now() - 31_000 });
  assert.equal(f.observer().getCurrentResult().isStale, true);
  assert.equal(f.client.getQueryState(queryKey).isInvalidated, false);
  assert.deepEqual(plain(f.view.render()), { state: "confirmed", count: 2 });
});

test("acknowledgement interrupted offline stays stale through cancellation and pending reconnect", async (t) => {
  const f = fixture(t);
  f.view.render();
  await until(() => f.observer().getCurrentResult().isSuccess);
  const prior = deferred();
  f.respond(() => prior.promise);
  const sync = refreshAcknowledgedNotifications(f.client, { userId: A, isCurrent: () => true });
  await until(() => f.calls.length === 2);
  query.onlineManager.setOnline(false);
  assert.equal(await sync, false);
  await f.client.cancelQueries({ queryKey: f.opts(A).queryKey });
  assert.deepEqual(plain(f.view.render()), { state: "stale", count: 2 });
  const verified = deferred();
  f.respond(() => verified.promise);
  query.onlineManager.setOnline(true);
  await until(() => f.calls.length === 3);
  prior.resolve(dto(99));
  assert.deepEqual(plain(f.view.render()), { state: "stale", count: 2 });
  verified.resolve(dto(5));
  await until(() => f.observer().getCurrentResult().data.badge.count === 5);
  assert.deepEqual(plain(f.view.render()), { state: "confirmed", count: 5 });
});

test("wall-only expiry remains sticky after backward correction, cancellation and remount", async (t) => {
  const f = fixture(t, { read: async () => dto(12, 300) });
  f.view.render();
  await until(() => f.observer().getCurrentResult().isSuccess);
  assert.deepEqual(plain(f.view.render()), { state: "confirmed", count: 12 });
  const late = deferred();
  f.respond(() => late.promise);
  f.time.advance(0, 340);
  f.focus();
  await until(() => f.calls.length === 2);
  assert.deepEqual(plain(f.view.render()), { state: "stale", count: 12 });
  f.time.advance(0, -400);
  await f.client.cancelQueries({ queryKey: f.opts(A).queryKey });
  assert.deepEqual(plain(f.view.render()), { state: "stale", count: 12 });
  // Keep the focus observer policy unchanged, but isolate remount from its normal new read.
  query.onlineManager.setOnline(false);
  f.remount();
  assert.deepEqual(plain(f.view.render()), { state: "stale", count: 12 });
  assert.equal(f.time.timers.size, 0, "an expired proof must never be re-armed");
  late.resolve(dto(99));
  const replacement = deferred();
  f.respond(() => replacement.promise);
  query.onlineManager.setOnline(true);
  await until(() => f.calls.length === 3);
  replacement.resolve(dto(12, 300));
  await until(() => !f.observer().getCurrentResult().isFetching);
  assert.deepEqual(plain(f.view.render()), { state: "confirmed", count: 12 });
  assert.equal(f.time.timers.size, 1);
});

test("remount preserves expired proof when cancellation also reverts the invalidation flag", async (t) => {
  const f = fixture(t, { read: async () => dto(12, 300) });
  f.view.render();
  await until(() => f.observer().getCurrentResult().isSuccess);
  f.view.render();
  const pending = deferred();
  f.respond(() => pending.promise);
  const verification = f.observer().refetch();
  await until(() => f.calls.length === 2);
  f.time.advance(0, 340);
  f.focus();
  assert.equal(f.calls.length, 2, "expiry coalesces with the in-flight transport");
  assert.equal(f.client.getQueryState(f.opts(A).queryKey).isInvalidated, true);
  f.time.advance(0, -400);
  await f.client.cancelQueries({ queryKey: f.opts(A).queryKey });
  await verification;
  assert.equal(f.client.getQueryState(f.opts(A).queryKey).isInvalidated, false);
  f.remount();
  assert.deepEqual(plain(f.view.render()), { state: "stale", count: 12 });
  assert.equal(f.time.timers.size, 0);
  assert.equal(f.calls.length, 2, "remount did not duplicate the expired proof's scheduled read");
  pending.resolve(dto(99));
  f.respond(async () => dto(12, 300));
  await f.observer().refetch();
  assert.deepEqual(plain(f.view.render()), { state: "confirmed", count: 12 });
});
test("default-off options make no optional RPC even when refetch is called manually", async (t) => {
  const f = fixture(t, { enabled: false });
  assert.equal(f.opts(A).enabled, false);
  await assert.rejects(f.client.fetchQuery(f.opts(A)), /badge unavailable/);
  assert.equal(f.calls.length, 0);
  const gate = readFileSync(
    new URL("../src/lib/account-notification-badge-feature.ts", import.meta.url),
    "utf8",
  );
  assert.match(gate, /VITE_ACCOUNT_NOTIFICATION_BADGE_ENABLED === "true"/);
});

test("enabled bell reports unknown when the optional database function is missing", async (t) => {
  const f = fixture(t, {
    read: async () => {
      throw new Error("Could not find the function public.account_notification_badge_v1");
    },
  });
  assert.deepEqual(plain(f.view.render()), { state: "unknown" });
  await until(() => f.observer().getCurrentResult().isError);
  assert.deepEqual(plain(f.view.render()), { state: "unknown" });
  assert.equal(f.calls.length, 1);
});

test("enabled bell reads once and distinguishes verified zero, fresh cached value, error and authorization failure", async (t) => {
  const f = fixture(t, { read: async () => dto(0) });
  assert.deepEqual(plain(f.view.render()), { state: "unknown" });
  await until(() => f.observer().getCurrentResult().isSuccess);
  assert.deepEqual(plain(f.view.render()), { state: "confirmed", count: 0 });
  assert.equal(f.calls.length, 1);
  const second = new query.QueryObserver(f.client, { ...f.opts(A), gcTime: Infinity });
  t.after(second.subscribe(() => {}));
  assert.equal(second.getCurrentResult().data.badge.count, 0);
  assert.equal(f.calls.length, 1);
  f.respond(async () => dto(120));
  await f.observer().refetch();
  assert.deepEqual(plain(f.view.render()), { state: "confirmed", count: 120 });
  f.respond(async () => {
    throw new Error("temporary fixture read failure");
  });
  await f.observer().refetch();
  assert.deepEqual(plain(f.view.render()), { state: "stale", count: 120 });
  f.respond(async () => {
    throw new Error("Unauthorized: Invalid token");
  });
  await f.observer().refetch();
  assert.deepEqual(plain(f.view.render()), { state: "unknown" });
  assert.equal(f.client.getQueryData(f.opts(A).queryKey), undefined);
  f.respond(async () => [{ count: 0 }]);
  await f.observer().refetch();
  assert.deepEqual(
    plain(f.view.render()),
    { state: "unknown" },
    "malformed and missing data cannot restore old count",
  );
});

test("offline proof goes stale, expires without a request, and reconnect forces a verified read inside staleTime", async (t) => {
  const f = fixture(t, { read: async () => dto(4, 800) });
  f.view.render();
  await until(() => f.observer().getCurrentResult().isSuccess);
  assert.deepEqual(plain(f.view.render()), { state: "confirmed", count: 4 });
  query.onlineManager.setOnline(false);
  assert.deepEqual(plain(f.view.render()), { state: "stale", count: 4 });
  f.time.advance(800);
  f.time.fire();
  assert.equal(f.calls.length, 1);
  assert.equal(f.client.getQueryState(f.opts(A).queryKey).isInvalidated, true);
  const wait = deferred();
  f.respond(() => wait.promise);
  query.onlineManager.setOnline(true);
  await until(() => f.calls.length === 2);
  assert.deepEqual(plain(f.view.render()), { state: "stale", count: 4 });
  wait.resolve(dto(3));
  await until(() => f.observer().getCurrentResult().data.badge.count === 3);
  assert.deepEqual(plain(f.view.render()), { state: "confirmed", count: 3 });
  query.onlineManager.setOnline(false);
  query.onlineManager.setOnline(true);
  await until(() => f.calls.length === 3);
  assert.equal(f.client.getQueryState(f.opts(A).queryKey).isInvalidated, false);
});

test("online expiry refetches once and keeps the last confirmed value after failure without a retry loop", async (t) => {
  const f = fixture(t, { read: async () => dto(4, 200) });
  f.view.render();
  await until(() => f.observer().getCurrentResult().isSuccess);
  f.view.render();
  f.respond(async () => {
    throw new Error("fixture unavailable");
  });
  f.time.advance(200);
  f.focus();
  await until(() => f.observer().getCurrentResult().isError);
  assert.deepEqual(plain(f.view.render()), { state: "stale", count: 4 });
  f.focus();
  assert.equal(f.time.timers.size, 0);
  assert.equal(f.calls.length, 2);
});

test("expiry during an in-flight response cannot renew old proof or start a loop", async (t) => {
  const f = fixture(t, { read: async () => dto(4, 300) });
  f.view.render();
  await until(() => f.observer().getCurrentResult().isSuccess);
  f.view.render();
  const wait = deferred();
  f.respond(() => wait.promise);
  const refreshing = f.observer().refetch();
  await until(() => f.calls.length === 2);
  f.time.advance(300);
  f.time.fire();
  assert.deepEqual(plain(f.view.render()), { state: "stale", count: 4 });
  wait.resolve(dto(5, 200));
  await refreshing;
  assert.deepEqual(plain(f.view.render()), { state: "stale", count: 5 });
  f.focus();
  assert.equal(f.calls.length, 2);
  assert.equal(f.time.timers.size, 0);
});

for (const visits of [[B], [B, A], [null]]) {
  test(`late ignored-abort badge cannot publish after A → ${visits.join(" → ") || "logout"}`, async (t) => {
    const delayed = deferred();
    const f = fixture(t, { read: () => delayed.promise });
    f.view.render();
    await until(() => f.calls.length === 1);
    const oldKey = f.opts(A).queryKey;
    for (const viewer of visits) f.switchTo(viewer);
    assert.ok(f.calls[0].signal.aborted);
    delayed.resolve(dto(812));
    await setImmediate();
    assert.equal(f.client.getQueryData(oldKey), undefined);
    f.respond(async () => dto(7));
    assert.deepEqual(plain(f.view.render()), { state: "unknown" });
    if (visits.at(-1)) {
      await until(() => f.observer().getCurrentResult().isSuccess);
      assert.deepEqual(plain(f.view.render()), { state: "confirmed", count: 7 });
    }
  });
}

test("same-account token refresh preserves proof and pull-to-refresh revalidates the active badge", async (t) => {
  const f = fixture(t);
  f.view.render();
  await until(() => f.observer().getCurrentResult().isSuccess);
  f.switchTo(A);
  assert.deepEqual(plain(f.view.render()), { state: "confirmed", count: 2 });
  assert.equal(f.calls.length, 1);
  f.respond(async () => dto(3));
  assert.equal(
    await refreshActiveContent(f.client, () => true, new AbortController().signal),
    "refreshed",
  );
  assert.deepEqual(plain(f.view.render()), { state: "confirmed", count: 3 });
});

test("acknowledged writes cancel an initial badge read and only allow the post-write count", async (t) => {
  const delayed = deferred();
  const f = fixture(t, { read: () => delayed.promise });
  f.view.render();
  await until(() => f.calls.length === 1);
  f.respond(async () => dto(12));
  assert.equal(
    await refreshAcknowledgedNotifications(f.client, {
      userId: A,
      isCurrent: f.auth.captureAccountGuard(A),
    }),
    true,
  );
  assert.equal(f.calls.length, 2);
  assert.ok(f.calls[0].signal.aborted);
  delayed.resolve(dto(900));
  await setImmediate();
  assert.deepEqual(plain(f.view.render()), { state: "confirmed", count: 12 });
});

for (const visits of [[B], [B, A]]) {
  test(`deferred acknowledgement from the prior visit cannot invalidate after A → ${visits.join(" → ")}`, async (t) => {
    const f = fixture(t);
    f.view.render();
    await until(() => f.observer().getCurrentResult().isSuccess);
    const scope = { userId: A, isCurrent: f.auth.captureAccountGuard(A) };
    for (const viewer of visits) f.switchTo(viewer);
    f.view.render();
    await until(() => f.observer().getCurrentResult().isSuccess);
    assert.equal(await refreshAcknowledgedNotifications(f.client, scope, true), false);
    assert.equal(f.calls.length, 2);
  });
}

test("authored bell gates old and new readers independently and preserves exact accessible overflow", () => {
  const visible = [
    "/bulk",
    "/today",
    "/challenge",
    "/community",
    "/bulk/progress",
    "/progress",
    "/profile",
    "/you",
  ];
  const hidden = [
    "/bulk/training",
    "/notifications",
    "/profile/notifications",
    "/profile//",
    "/community/someone",
  ];
  for (const enabled of [false, true]) {
    let path,
      oldReads = 0,
      newReads = 0;
    let current = { state: "confirmed", count: 1603 };
    const view = accountUI("src/components/NotificationBell.tsx", "NotificationBell", {
      "@tanstack/react-router": { useLocation: () => ({ pathname: path }) },
      "@/lib/account-notifications": {
        useNotificationInbox: () => {
          oldReads++;
          return { badgeCount: 1603 };
        },
      },
      "@/lib/account-notification-badge-query": {
        accountNotificationBadgeEnabled: enabled,
        useAccountNotificationBadge() {
          newReads++;
          return current;
        },
      },
    });
    try {
      for (path of hidden) assert.equal(view.find("Link").length, 0);
      assert.deepEqual([oldReads, newReads], [0, 0]);
      for (const route of visible)
        for (path of [route, route + "/"]) {
          const [link] = view.find("Link");
          assert.equal(link.props["aria-label"], "Notifications, 1603 unread");
          assert.equal(link.props.children[1].props.children, "99+");
        }
      assert.deepEqual([oldReads, newReads], enabled ? [0, 16] : [16, 0]);
      if (enabled) {
        path = "/bulk";
        current = { state: "stale", count: 1603 };
        assert.match(
          view.find("Link")[0].props["aria-label"],
          /last confirmed 1603 unread, may be out of date/,
        );
        assert.equal(view.text(), "~99+");
        current = { state: "unknown" };
        assert.equal(view.text(), "—");
        current = { state: "confirmed", count: 0 };
        assert.equal(view.find("span").length, 0);
      }
    } finally {
      view.dispose();
    }
  }
});

test("badge handler accepts only verified expected account, emits private no-store, and validates scalar without fallback", async () => {
  const responseHeaders = [];
  const calls = [];
  const middleware = Symbol("auth");
  let owner = A;
  let response = dto(213);
  const server = presentationComponent("src/lib/privileged-rpcs.server.ts", {
    "@/integrations/supabase/client.server": {
      supabaseAdmin: {
        async rpc(fn, args) {
          calls.push([fn, plain(args)]);
          return { data: response, error: null };
        },
      },
    },
  });
  const api = presentationComponent("src/lib/privileged-rpcs.functions.ts", {
    "./privileged-rpcs.server": server,
    "@/integrations/supabase/auth-middleware": { requireSupabaseAuth: middleware },
    "@tanstack/react-start/server": {
      setResponseHeader: (...header) => responseHeaders.push(header),
    },
    "@tanstack/react-start": {
      createServerFn({ method }) {
        let parse;
        const builder = {
          middleware([auth]) {
            assert.equal(auth, middleware);
            return builder;
          },
          inputValidator(fn) {
            parse = fn;
            return builder;
          },
          handler(fn) {
            return async (data) => {
              if (!owner) throw new Error("Unauthorized: missing session");
              if (fn.toString().includes("readAccountNotificationBadgeFor"))
                assert.equal(method, "POST");
              return fn({ context: { userId: owner }, data: parse?.(data) });
            };
          },
        };
        return builder;
      },
    },
  });
  assert.deepEqual(plain(await api.readAccountNotificationBadge({ expectedUserId: A })), response);
  assert.deepEqual(calls, [["account_notification_badge_v1", { _caller: A }]]);
  assert.deepEqual(responseHeaders, [["Cache-Control", "private, no-store"]]);
  await assert.rejects(api.readAccountNotificationBadge({ expectedUserId: B }), /account changed/);
  await assert.rejects(api.readAccountNotificationBadge({ expectedUserId: A, recipient: B }));
  await assert.rejects(api.readAccountNotificationBadge({ expectedUserId: "bad" }));
  assert.equal(calls.length, 1);
  response = [dto(213)];
  await assert.rejects(
    api.readAccountNotificationBadge({ expectedUserId: A }),
    /Invalid notification badge/,
  );
  owner = null;
  await assert.rejects(api.readAccountNotificationBadge({ expectedUserId: A }), /Unauthorized/);
  assert.equal(calls.length, 2);
});
