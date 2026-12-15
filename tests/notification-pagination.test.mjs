import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import * as query from "@tanstack/react-query";
import * as dto from "../src/lib/account-notification-page.ts";
import * as network from "../src/lib/network-errors.ts";
import * as models from "../src/lib/account-notification-model.ts";
import * as cache from "../src/lib/account-notification-history-cache.ts";
import { refreshAcknowledgedNotifications } from "../src/lib/account-notification-sync.ts";
import * as pull from "../src/lib/pull-to-refresh.ts";
import { resetUserScopedQueries } from "../src/lib/query-cancellation.ts";
import { accountReadFixture, presentationComponent } from "./presentation-component-fixture.mjs";
import { accountUI, deferred } from "./account-ui-fixture.mjs";

const id = (number) => `12345678-0000-4000-8000-${String(number).padStart(12, "0")}`;
const A = id(10001);
const B = id(10002);
const time = (micros) => `2026-12-01T10:00:00.${String(micros).padStart(6, "0")}+00:00`;
const row = (n, owner = A, extra = {}) => ({
  id: id(n),
  recipient_user_id: owner,
  actor_user_id: id(20_000),
  actor_username: "fixture_actor",
  event_type: "friend_request_received",
  challenge_id: null,
  invitation_id: null,
  community_relationship_id: id(30_000),
  community_request_id: id(40_000 + n),
  created_at: time(Math.floor(n / 2)),
  read_at: null,
  invitation_expires_at: "",
  invitation_pending: false,
  ...extra,
});
const cursorFor = (r) => ({ version: 1, createdAt: r.created_at, id: r.id });
function response(data, cursor = null, size = 20) {
  const offset = cursor ? data.findIndex((r) => r.id === cursor.id) + 1 : 0;
  const items = data.slice(offset, offset + size);
  const hasMore = offset + size < data.length;
  return { items, hasMore, nextCursor: hasMore ? cursorFor(items.at(-1)) : null };
}
function rows(n, owner = A) {
  return Array.from({ length: n }, (_, i) => row(n - i, owner));
}
const plain = (value) => JSON.parse(JSON.stringify(value));
async function until(predicate) {
  for (let turn = 0; turn < 90; turn++) {
    if (predicate()) return;
    await setImmediate();
  }
  assert.ok(predicate(), "Expected observable query state");
}
async function settle() {
  for (let turn = 0; turn < 10; turn++) await setImmediate();
}

function fixture(t, { enabled = true, count = 41 } = {}) {
  const client = new query.QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  client.mount();
  const auth = accountReadFixture(A);
  let owner = A;
  const invitations = { data: [], fetchStatus: "idle", isLoading: false, isError: false };
  const calls = [];
  let read = ({ cursor }) => response(rows(count, owner), cursor);
  let current;
  const q = {
    ...query,
    useQueryClient: () => client,
    useInfiniteQuery(opts) {
      if (!current) {
        const observer = new query.InfiniteQueryObserver(client, opts);
        current = { observer, close: observer.subscribe(() => {}) };
      } else current.observer.setOptions(opts);
      return current.observer.getCurrentResult();
    },
  };
  const modules = {
    "@tanstack/react-query": q,
    "./auth": { ...auth, useAuth: () => ({ user: owner ? { id: owner } : null, ready: true }) },
    "./challenge-invitations": { useChallengeInvitations: () => invitations },
    "./account-notification-history-feature": { accountNotificationHistoryEnabled: enabled },
    "./privileged-rpcs.functions": {
      readAccountNotificationPage: async ({ data, signal }) => {
        assert.equal(data.expectedUserId, owner);
        calls.push({ data: plain(data), signal });
        return read(data);
      },
    },
    "./network-errors": network,
    "./account-notification-page.ts": dto,
    "./account-notification-history-cache.ts": cache,
  };
  const file = "src/lib/account-notification-history.ts";
  const opts = presentationComponent(file, modules).notificationHistoryOptions;
  const view = accountUI(file, "usePaginatedNotificationInbox", modules);
  const close = () => {
    current?.close();
    current = undefined;
  };
  t.after(async () => {
    view.dispose();
    close();
    await settle();
    await client.cancelQueries();
    client.unmount();
    client.clear();
    query.onlineManager.setOnline(true);
  });
  return {
    client,
    view,
    opts,
    calls,
    invitations,
    settled: () => client.getQueryState(opts(owner ?? undefined).queryKey)?.fetchStatus === "idle",
    key: () => opts(owner ?? undefined).queryKey,
    observer: () => current.observer,
    remount() {
      view.remount();
      close();
    },
    switch(next) {
      owner = next;
      auth.observeAuthIdentity(next);
      resetUserScopedQueries(client);
    },
    read(handler) {
      read = handler;
    },
  };
}

test("precise and stable page contract rejects malformed, repeated, incomplete and foreign data", () => {
  const data = rows(41);
  assert.deepEqual(dto.parseNotificationPage(response(data), A, 20, null), response(data));
  assert.deepEqual(
    dto.parseNotificationPage(response(data, cursorFor(data[19])), A, 20, cursorFor(data[19]))
      .items,
    data.slice(20, 40),
  );
  for (const bad of [
    response(data),
    { ...response(data), items: [] },
    { ...response(data), nextCursor: cursorFor(data[0]) },
  ])
    assert.throws(() => dto.parseNotificationPage(bad, A, 20, cursorFor(data[0])));
  assert.throws(() => dto.parseNotificationPage(response(rows(21, B)), A, 20, null));
  const spaced = [row(4, A, { created_at: time(45) }), row(5, A, { created_at: time(44) })];
  assert.deepEqual(dto.parseNotificationPage(response(spaced), A, 20, null).items, spaced);
  assert.throws(() => dto.parseNotificationPage(response([...spaced].reverse()), A, 20, null));
  for (const cursor of [
    { version: 1, id: id(1) },
    { ...cursorFor(data[0]), version: 2 },
    { ...cursorFor(data[0]), createdAt: "2026-02-31T12:00:00Z" },
  ])
    assert.throws(() =>
      dto.notificationPageInput.parse({ expectedUserId: A, pageSize: 20, cursor }),
    );
  for (const size of [0, 51, 2.4])
    assert.throws(() =>
      dto.notificationPageInput.parse({ expectedUserId: A, pageSize: size, cursor: null }),
    );
});

test("disabled paginated query makes no optional RPC even if manually invoked", async (t) => {
  const f = fixture(t, { enabled: false });
  assert.equal(f.opts(A).enabled, false);
  await assert.rejects(f.client.fetchInfiniteQuery(f.opts(A)), /history unavailable/);
  assert.equal(f.calls.length, 0);
});

test("one page initially, duplicate clicks coalesce, later failure retains rows and retries same cursor", async (t) => {
  const f = fixture(t);
  const held = deferred();
  f.view.render();
  await until(() => f.observer().getCurrentResult().isSuccess);
  const initial = f.view.render();
  assert.equal(initial.events.data.length, 20);
  assert.equal(f.calls.length, 1);
  f.read(() => held.promise);
  initial.pagination.loadMore();
  initial.pagination.loadMore();
  await until(() => f.calls.length === 2);
  assert.equal(f.view.render().pagination.loadingMore, true);
  held.reject(new Error("fetch failed"));
  await until(() => f.observer().getCurrentResult().isFetchNextPageError);
  const failed = f.view.render();
  assert.equal(failed.events.data.length, 20);
  assert.equal(failed.pagination.laterFailure, true);
  assert.equal(failed.pagination.canLoad, true);
  f.read(({ cursor }) => response(rows(41), cursor));
  failed.pagination.loadMore();
  await until(() => f.view.render().events.data.length === 40);
  assert.deepEqual(f.calls[1].data.cursor, f.calls[2].data.cursor);
  f.view.render().pagination.loadMore();
  await until(() => f.view.render().events.data.length === 41);
  assert.equal(f.view.render().pagination.hasMore, false);
  assert.equal(f.calls.length, 4);
});

test("offline initial is unknown, reconnect verifies, authorization denial clears prior pages", async (t) => {
  const f = fixture(t);
  query.onlineManager.setOnline(false);
  assert.equal(f.view.render().pagination.offline, true);
  assert.equal(f.view.render().events.data, undefined);
  assert.equal(f.calls.length, 0);
  query.onlineManager.setOnline(true);
  await until(() => f.view.render().events.data?.length === 20);
  assert.equal(f.view.render().pagination.verified, true);
  query.onlineManager.setOnline(false);
  assert.equal(f.view.render().pagination.canLoad, false);
  assert.equal(f.view.render().pagination.stale, true);
  query.onlineManager.setOnline(true);
  f.read(() => {
    throw new Error("Unauthorized: Invalid token");
  });
  f.view.render().pagination.loadMore();
  await until(() => f.view.render().events.isError);
  assert.equal(f.view.render().events.data, undefined);
  assert.equal(f.client.getQueryData(f.key()), undefined);
});

for (const sequence of [[B], [B, A], [null]]) {
  test(`late history response cannot cross ${sequence.map((n) => (n === A ? "A" : n === B ? "B" : "logout")).join(" to ")}`, async (t) => {
    const f = fixture(t);
    const held = deferred();
    const oldKey = f.key();
    f.read(() => held.promise);
    f.view.render();
    await until(() => f.calls.length === 1);
    for (const next of sequence) f.switch(next);
    const owner = sequence.at(-1);
    f.read(() => response(rows(1, owner)));
    f.view.render();
    if (owner) await until(() => f.view.render().events.data?.length === 1);
    held.resolve(response(rows(40)));
    await setImmediate();
    assert.equal(f.calls[0].signal.aborted, true);
    assert.equal(f.client.getQueryData(oldKey), undefined);
    assert.deepEqual(plain(f.view.render().events.data ?? []), owner ? rows(1, owner) : []);
  });
}

test("acknowledged writes verify only page one and fence a cancelled older-page transport", async (t) => {
  const f = fixture(t, { count: 70 });
  f.view.render();
  await until(() => f.view.render().events.data?.length === 20);
  f.view.render().pagination.loadMore();
  await until(() => f.view.render().events.data?.length === 40);
  const old = deferred();
  const fresh = deferred();
  f.read(({ cursor }) => (cursor ? old.promise : fresh.promise));
  f.view.render().pagination.loadMore();
  await until(() => f.calls.length === 3);
  const result = refreshAcknowledgedNotifications(f.client, { userId: A, isCurrent: () => true });
  await until(() => f.calls.length === 4);
  assert.equal(f.calls[2].signal.aborted, true);
  assert.equal(f.calls[3].data.cursor, null);
  assert.equal(f.view.render().events.data.length, 20);
  assert.equal(f.view.render().pagination.reset, true);
  old.resolve(response(rows(70), f.calls[2].data.cursor));
  fresh.resolve(response(rows(70).map((r) => ({ ...r, read_at: time(70) }))));
  assert.equal(await result, true);
  assert.equal(f.view.render().events.data.length, 20);
  assert.ok(f.view.render().events.data.every((r) => r.read_at === time(70)));
  f.read(() => response(rows(70)));
  assert.equal(
    await pull.refreshActiveContent(f.client, () => true, new AbortController().signal),
    "refreshed",
  );
  assert.equal(f.calls.length, 5);
});

async function loadPages(f, pages) {
  f.view.render();
  await until(() => f.view.render().events.data?.length === 20);
  for (let n = 2; n <= pages; n++) {
    f.view.render().pagination.loadMore();
    await until(() => f.client.getQueryData(f.key()).pages.length === n && f.settled());
  }
}
const pullNow = (f, isCurrent = () => true) =>
  pull.refreshActiveContent(f.client, isCurrent, new AbortController().signal);
function observed(t, f, label) {
  const { pagination } = f.view.render();
  const state = f.client.getQueryState(f.key());
  const seen = {
    pages: state?.data?.pages.length ?? 0,
    verified: pagination.verified,
    stale: pagination.stale,
    offline: pagination.offline,
    canLoad: pagination.canLoad,
    cursors: f.calls.map(({ data }) => data.cursor?.id ?? null),
  };
  t.diagnostic(
    JSON.stringify({ label, ...seen, requests: f.calls.length, updatedAt: state?.dataUpdatedAt }),
  );
  return seen;
}

test("mounted offline pull keeps three loaded pages until reconnect verifies page one", async (t) => {
  const f = fixture(t, { count: 70 });
  await loadPages(f, 3);
  query.onlineManager.setOnline(false);
  const listeners = new Map();
  const outcomes = [];
  const view = accountUI(
    "src/components/PullToRefresh.tsx",
    "PullToRefresh",
    {
      "@tanstack/react-query": { ...query, useQueryClient: () => f.client },
      "@tanstack/react-router": { useLocation: () => ({ pathname: "/notifications" }) },
      "@/lib/store": {},
      "@/lib/pull-to-refresh": pull,
      sonner: { toast: { message: (message) => outcomes.push(message) } },
    },
    { children: "page" },
    {
      window: { scrollY: 0, setTimeout: () => 0, clearTimeout() {} },
      AbortController,
      document: {
        addEventListener: (name, fn) => listeners.set(name, fn),
        removeEventListener: (name) => listeners.delete(name),
      },
      Element: class {},
    },
  );
  t.after(() => view.dispose());
  view.render();
  for (const [name, clientY] of [
    ["start", 0],
    ["move", 300],
    ["end", 300],
  ])
    listeners.get(`touch${name}`)({ touches: [{ clientX: 0, clientY }], preventDefault() {} });
  await until(() => outcomes.length);
  assert.deepEqual(outcomes, ["Offline. Reconnect to refresh."]);
  await settle();
  const offline = observed(t, f, "offline pull");
  assert.equal(offline.pages, 3);
  assert.equal(offline.offline && offline.stale && !offline.verified, true);
  assert.equal(f.calls.length, 3);
  query.onlineManager.setOnline(true);
  await until(() => f.calls.length === 4 && f.settled());
  const online = observed(t, f, "reconnected");
  assert.equal(online.cursors[3], null);
  assert.equal(online.pages, 1);
  assert.equal(online.verified, true);
});

test("offline pull does not cancel or misreport an already paused older-page read", async (t) => {
  const f = fixture(t, { count: 70 });
  await loadPages(f, 2);
  query.onlineManager.setOnline(false);
  void f.observer().fetchNextPage();
  assert.equal(f.client.getQueryState(f.key()).fetchStatus, "paused");
  assert.equal(await pullNow(f), "offline");
  await settle();
  assert.equal(observed(t, f, "paused older page").pages, 2);
  query.onlineManager.setOnline(true);
  await until(() => f.settled());
  const resumed = observed(t, f, "older page resumed");
  assert.equal(resumed.pages, 3);
  assert.equal(resumed.verified, false);
});

test("pull blocked by another paused read keeps loaded history", async (t) => {
  const f = fixture(t, { count: 70 });
  await loadPages(f, 3);
  query.focusManager.setFocused(false);
  t.after(() => query.focusManager.setFocused(undefined));
  const other = new query.QueryObserver(f.client, {
    queryKey: ["other-read"],
    queryFn: async () => {
      throw new Error("fetch failed");
    },
    retry: 1,
    retryDelay: 0,
  });
  t.after(other.subscribe(() => {}));
  while (other.getCurrentResult().fetchStatus !== "paused")
    await new Promise((resolve) => setTimeout(resolve, 1));
  const held = deferred();
  f.read(() => held.promise);
  assert.equal(await pullNow(f), "paused");
  await settle();
  assert.equal(observed(t, f, "paused pull").pages, 3);
  held.reject(new Error("fetch failed"));
  await until(() => f.settled());
  assert.equal(observed(t, f, "paused pull later failed").pages, 3);
});

for (const surface of ["pull", "Refresh history"]) {
  test(`offline transition during ${surface} preparation keeps loaded history`, async (t) => {
    const f = fixture(t, { count: 70 });
    await loadPages(f, 3);
    const held = deferred();
    f.read(() => held.promise);
    if (surface === "pull") f.view.render().pagination.loadMore();
    const refreshing = surface === "pull" ? pullNow(f) : f.view.render().events.refetch();
    query.onlineManager.setOnline(false);
    if (surface === "pull") assert.equal(await refreshing, "offline");
    await settle();
    assert.equal(observed(t, f, `${surface} interrupted`).pages, 3);
    held.reject(new Error("fetch failed"));
    f.read(({ cursor }) => response(rows(70), cursor));
    query.onlineManager.setOnline(true);
    await refreshing;
    await until(() => f.settled());
    assert.ok(observed(t, f, `${surface} reconnected`).pages === (surface === "pull" ? 1 : 3));
  });

  test(`online ${surface} verifies one page, and failure keeps loaded history`, async (t) => {
    const f = fixture(t, { count: 70 });
    await loadPages(f, 3);
    const refresh = async () =>
      surface === "pull" ? pullNow(f) : void (await f.view.render().events.refetch());
    f.read(() => {
      throw new Error("fetch failed");
    });
    const failure = await refresh();
    if (surface === "pull") assert.equal(failure, "failed");
    const failed = observed(t, f, `${surface} failed`);
    assert.equal(failed.pages, 3);
    assert.equal(failed.stale && !failed.verified && !failed.canLoad, true);
    assert.equal(f.view.render().events.isError, true);
    const old = deferred();
    f.read(({ cursor }) => (cursor ? old.promise : response(rows(71))));
    await refresh();
    const fresh = observed(t, f, `${surface} succeeded`);
    assert.deepEqual(fresh.cursors.slice(3), [null, null]);
    assert.equal(fresh.pages, 1);
    assert.equal(fresh.verified && !fresh.stale, true);
    assert.equal(f.view.render().pagination.reset, true);
    // A pull also supersedes an older page already in flight. Its late response stays fenced.
    f.view.render().pagination.loadMore();
    await until(() => f.calls.length === 6);
    assert.equal(await pullNow(f), "refreshed");
    old.resolve(response(rows(71), f.calls[5].data.cursor));
    await setImmediate();
    assert.equal(f.calls[5].signal.aborted, true);
    assert.equal(observed(t, f, "late older response").pages, 1);
  });
}

test("account switch during pull preparation never reads or retains the old account", async (t) => {
  const f = fixture(t, { count: 70 });
  await loadPages(f, 3);
  const held = deferred();
  const oldKey = f.key();
  f.read(() => held.promise);
  f.view.render().pagination.loadMore();
  let current = true;
  const refreshing = pullNow(f, () => current);
  current = false;
  f.switch(B);
  f.read(() => response(rows(1, B)));
  assert.equal(await refreshing, "obsolete");
  await until(() => f.view.render().events.data?.length === 1);
  held.resolve(response(rows(70), f.calls[3].data.cursor));
  await setImmediate();
  assert.equal(f.client.getQueryData(oldKey), undefined);
  assert.deepEqual(
    f.calls.slice(3).map(({ data }) => data.expectedUserId),
    [A, B],
  );
  assert.equal(observed(t, f, "new account").verified, true);
});

test("offline acknowledged write drops obsolete pages and a later pull cannot confirm them", async (t) => {
  const f = fixture(t, { count: 70 });
  await loadPages(f, 3);
  query.onlineManager.setOnline(false);
  const scope = { userId: A, isCurrent: () => true };
  assert.equal(await refreshAcknowledgedNotifications(f.client, scope), false);
  assert.equal(await pullNow(f), "offline");
  await settle();
  const offline = observed(t, f, "offline acknowledgement");
  assert.equal(offline.pages, 1);
  assert.equal(offline.stale && !offline.verified && !offline.canLoad, true);
  assert.equal(f.client.getQueryState(f.key()).isInvalidated, true);
  assert.equal(f.calls.length, 3);
  query.onlineManager.setOnline(true);
  await until(() => f.calls.length === 4 && f.settled());
  assert.equal(observed(t, f, "acknowledgement verified").verified, true);
});

test("a pull superseded by an acknowledged write never claims its cancelled read refreshed", async (t) => {
  const f = fixture(t, { count: 70 });
  await loadPages(f, 3);
  const voluntary = deferred();
  const acknowledged = deferred();
  f.read(() => voluntary.promise);
  const refreshing = pullNow(f);
  await until(() => f.calls.length === 4);
  f.read(() => acknowledged.promise);
  const scope = { userId: A, isCurrent: () => true };
  const written = refreshAcknowledgedNotifications(f.client, scope);
  assert.equal(await refreshing, "failed");
  assert.equal(f.calls[3].signal.aborted, true);
  const pending = observed(t, f, "write superseded pull");
  assert.equal(pending.pages === 1 && pending.stale && !pending.verified, true);
  acknowledged.resolve(response(rows(70)));
  assert.equal(await written, true);
  assert.equal(observed(t, f, "write verified").verified, true);
});

test("older pages never renew the first-page proof through age, retry, reconnect or remount", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = fixture(t, { count: 41 });
  await loadPages(f, 1);
  assert.equal(observed(t, f, "fresh first page").verified, true);
  const first = f.client.getQueryData(f.key()).pages[0];
  const proof = f.client.getQueryState(f.key()).dataUpdatedAt;
  t.mock.timers.tick(31_000);
  const aged = observed(t, f, "aged first page");
  assert.equal(aged.stale && !aged.verified && aged.canLoad, true);

  // Cancelling restores the old proof and its age.
  f.read(() => deferred().promise);
  f.view.render().pagination.loadMore();
  await f.client.cancelQueries({ queryKey: f.key() });
  assert.equal(f.client.getQueryState(f.key()).dataUpdatedAt, proof);
  assert.equal(observed(t, f, "cancelled older page").verified, false);

  f.read(() => {
    throw new Error("fetch failed");
  });
  f.view.render().pagination.loadMore();
  await until(() => f.view.render().pagination.laterFailure);
  f.read(({ cursor }) => response(rows(41), cursor));
  f.view.render().pagination.loadMore();
  await until(() => f.client.getQueryData(f.key()).pages.length === 2 && f.settled());
  const appended = observed(t, f, "older page after retry");
  assert.equal(f.client.getQueryData(f.key()).pages[0], first);
  assert.ok(f.client.getQueryState(f.key()).dataUpdatedAt > proof);
  assert.ok(appended.cursors.slice(1).every(Boolean));
  assert.equal(appended.verified, false);
  assert.equal(appended.stale, true);

  f.view.render().pagination.loadMore();
  await until(() => f.client.getQueryData(f.key()).pages.length === 3 && f.settled());
  assert.equal(f.view.render().pagination.hasMore, false);
  const terminal = observed(t, f, "terminal page");
  assert.equal(terminal.stale && !terminal.verified, true);
  const requests = f.calls.length;
  query.onlineManager.setOnline(false);
  query.onlineManager.setOnline(true);
  await setImmediate();
  const reconnected = observed(t, f, "reconnected history");
  f.remount();
  const remounted = observed(t, f, "remounted history");
  for (const seen of [reconnected, remounted])
    assert.equal(seen.pages === 3 && seen.stale && !seen.verified, true);
  assert.equal(f.calls.length, requests);

  await f.view.render().events.refetch();
  const refreshed = observed(t, f, "first page revalidated");
  assert.equal(refreshed.pages === 1 && refreshed.verified && !refreshed.stale, true);
  assert.equal(f.calls.length, requests + 1);
  f.remount();
  assert.equal(observed(t, f, "ordinary warm reuse").verified, true);
  assert.equal(f.calls.length, requests + 1);
});

test("an older page cannot erase an invalidation that arrived while it was loading", async (t) => {
  const f = fixture(t);
  await loadPages(f, 1);
  const held = deferred();
  f.read(() => held.promise);
  f.view.render().pagination.loadMore();
  await until(() => f.calls.length === 2);
  await f.client.invalidateQueries({ queryKey: f.key(), refetchType: "none" });
  held.resolve(response(rows(41), f.calls[1].data.cursor));
  await until(() => f.settled());
  const seen = observed(t, f, "invalidated during older page");
  assert.equal(seen.pages, 2);
  assert.equal(seen.stale && !seen.verified, true);
});

test("a verified empty first page stays verified without extra reads", async (t) => {
  const f = fixture(t, { count: 0 });
  f.view.render();
  await until(() => f.view.render().events.data);
  const empty = observed(t, f, "empty first page");
  assert.equal(empty.verified && !empty.stale, true);
  assert.equal(f.view.render().pagination.hasMore, false);
  assert.equal(f.calls.length, 1);
});

test("Inbox chooses one history hook and exposes truthful empty, hidden-page, offline and later-page states", () => {
  for (const enabled of [false, true]) {
    let which = [];
    let history;
    const invitation = { invitation_id: id(192), expires_at: time(33) };
    const invitations = { data: [invitation], fetchStatus: "idle" };
    const pagination = {
      verified: false,
      hasMore: true,
      canLoad: true,
      canRefresh: true,
      loadMore: () => which.push("click"),
    };
    const events = {
      get data() {
        return history;
      },
      isError: false,
      isLoading: false,
      refetch: () => {},
    };
    const inbox = () => ({ events, invitations });
    const ui = accountUI(
      "src/components/AccountNotificationInbox.tsx",
      "AccountNotificationInbox",
      {
        "@/lib/account-notification-history-feature": {
          accountNotificationHistoryEnabled: enabled,
        },
        "@/lib/account-notification-history": {
          usePaginatedNotificationInbox() {
            which.push("paged");
            return { ...inbox(), pagination };
          },
        },
        "@/lib/account-notifications": {
          useNotificationInbox() {
            which.push("full");
            return inbox();
          },
        },
        "@/lib/account-notification-model": models,
        "@/integrations/supabase/client": { supabase: {} },
        "@tanstack/react-query": { useQueryClient: () => new query.QueryClient() },
        "./ChallengeInvitations": { ChallengeInvitationList: "InviteList" },
      },
    );
    history = [
      row(1, A, {
        event_type: "challenge_invitation_received",
        invitation_id: invitation.invitation_id,
      }),
    ];
    assert.equal(ui.find("article").length, 0);
    assert.doesNotMatch(ui.text(), /caught up/);
    if (enabled) {
      ui.button("Load more").props.onClick();
      assert.equal(which.at(-1), "click");
      invitations.data = undefined;
      history = [];
      pagination.hasMore = false;
      assert.doesNotMatch(ui.text(), /caught up/);
      pagination.verified = true;
      assert.doesNotMatch(ui.text(), /caught up/);
      invitations.data = [];
      assert.match(ui.text(), /caught up/);
      pagination.offline = true;
      pagination.verified = false;
      assert.match(ui.text(), /Reconnect to verify/);
      assert.doesNotMatch(ui.text(), /caught up/);
    }
    assert.ok(which.filter((v) => v !== "click").every((v) => v === (enabled ? "paged" : "full")));
    ui.dispose();
  }
});

test("versioned server function rejects anonymous and forged requests and sends an uncached verified scalar", async () => {
  let viewer = A;
  let shape = response(rows(21));
  const calls = [];
  const headers = [];
  const server = presentationComponent("src/lib/privileged-rpcs.server.ts", {
    "@/integrations/supabase/client.server": {
      supabaseAdmin: {
        rpc: async (name, args) => {
          calls.push([name, plain(args)]);
          return { data: shape, error: null };
        },
      },
    },
  });
  const auth = {};
  const api = presentationComponent("src/lib/privileged-rpcs.functions.ts", {
    "@/integrations/supabase/auth-middleware": { requireSupabaseAuth: auth },
    "@tanstack/react-start/server": { setResponseHeader: (...values) => headers.push(values) },
    "./privileged-rpcs.server": server,
    "@tanstack/react-start": {
      createServerFn({ method }) {
        let validate;
        const builder = {
          middleware([guard]) {
            assert.equal(guard, auth);
            return builder;
          },
          inputValidator(fn) {
            validate = fn;
            return builder;
          },
          handler(fn) {
            return async (data) => {
              if (!viewer) throw new Error("Unauthorized: missing session");
              assert.equal(method, "POST");
              return fn({ context: { userId: viewer }, data: validate(data) });
            };
          },
        };
        return builder;
      },
    },
  }).readAccountNotificationPage;
  const input = { expectedUserId: A, pageSize: 20, cursor: null };
  assert.deepEqual(plain(await api(input)), shape);
  assert.deepEqual(calls, [
    ["account_notification_page_v1", { _caller: A, _page_size: 20, _cursor: null }],
  ]);
  assert.deepEqual(headers, [["Cache-Control", "private, no-store"]]);
  await assert.rejects(api({ ...input, _caller: B }));
  await assert.rejects(api({ ...input, expectedUserId: B }), /account changed/);
  assert.equal(calls.length, 1);
  shape = [shape];
  await assert.rejects(api(input));
  viewer = null;
  await assert.rejects(api(input), /Unauthorized/);
  assert.equal(calls.length, 2);
});
