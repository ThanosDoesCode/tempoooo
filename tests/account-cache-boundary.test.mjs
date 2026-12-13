import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import * as query from "@tanstack/react-query";
import * as network from "../src/lib/network-errors.ts";
import * as pagination from "../src/lib/query-pagination.ts";
import * as types from "../src/lib/types.ts";
import * as bulkMode from "../src/lib/bulk-mode.ts";
import { authenticatedUserChanged, resetUserScopedQueries } from "../src/lib/query-cancellation.ts";
import { presentationComponent } from "./presentation-component-fixture.mjs";
import { deferred } from "./account-ui-fixture.mjs";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

async function until(check) {
  for (let i = 0; i < 50 && !check(); i++) await setImmediate();
  assert.ok(check(), "Expected observer transition did not arrive");
}

function inboxFixture(t) {
  let viewer = A;
  let sessionUser = A;
  let read = async (viewer) => [{ fixtureOwner: viewer }];
  const calls = [];
  const client = new query.QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.after(() => client.clear());
  const auth = presentationComponent("src/lib/auth.ts", {
    react: {},
    "@tanstack/react-query": query,
    "@/integrations/supabase/client": {
      supabase: {
        auth: {
          getSession: async () => ({
            data: {
              session: sessionUser
                ? { user: { id: sessionUser }, access_token: `fixture-${sessionUser}` }
                : null,
            },
            error: null,
          }),
        },
      },
    },
    "@/lib/browser-data": {},
    "@/lib/network-errors": network,
    "./in-app-back": { observeNavigationIdentity() {} },
  });
  auth.observeAuthIdentity(A);
  const api = presentationComponent("src/lib/account-notifications.ts", {
    "@tanstack/react-query": query,
    "./auth": auth,
    "./challenge-invitations": {},
    "./network-errors": network,
    "./account-notification-model": {},
    "./privileged-rpcs.functions": {
      listAccountNotifications: (input) => {
        calls.push({ viewer, input });
        return read(viewer);
      },
    },
  });
  const switchTo = (next) => {
    const previous = viewer;
    viewer = next;
    sessionUser = next;
    auth.observeAuthIdentity(next);
    if (authenticatedUserChanged(previous, next)) return resetUserScopedQueries(client);
  };
  return {
    client,
    calls,
    auth,
    options: (id) => ({ ...api.accountNotificationsQueryOptions(id), gcTime: Infinity }),
    switchTo,
    setSessionUser(id) {
      sessionUser = id;
    },
    respond(fn) {
      read = fn;
    },
  };
}

test("account reset clears a subscribed inbox without reading the replacement account into the old key", async (t) => {
  const f = inboxFixture(t);
  const old = f.options(A);
  const observer = new query.QueryObserver(f.client, old);
  t.after(observer.subscribe(() => {}));
  await until(() => observer.getCurrentResult().isSuccess);
  assert.equal(observer.getCurrentResult().data[0].fixtureOwner, A);
  await f.switchTo(B);
  assert.equal(f.client.getQueryData(old.queryKey), undefined);
  assert.equal(observer.getCurrentResult().data, undefined);
  assert.deepEqual(
    f.calls.map(({ viewer }) => viewer),
    [A],
  );
  await observer.refetch();
  assert.deepEqual(
    f.calls.map(({ viewer }) => viewer),
    [A],
  );
  const current = f.options(B);
  assert.equal((await f.client.fetchQuery(current))[0].fixtureOwner, B);
});

for (const sequence of [[B, A], [null]]) {
  test(`inbox transport response ignores abort and is rejected across ${sequence[0] ? "A/B/A" : "logout"}`, async (t) => {
    const f = inboxFixture(t);
    const held = deferred();
    f.respond(() => held.promise);
    const old = f.options(A);
    // Invoke the authored read without TanStack's promise cancellation, modeling a transport that
    // resolves despite abort. Cancellation of the observer alone does not verify this guard.
    const request = old.queryFn({ signal: new AbortController().signal });
    const result = assert.rejects(request, query.isCancelledError);
    for (const id of sequence) await f.switchTo(id);
    held.resolve([{ fixtureOwner: A }]);
    await result;
    assert.equal(f.client.getQueryData(old.queryKey), undefined);
  });
}

function legacyStore() {
  const signing = deferred();
  const started = deferred();
  let payload = 111;
  let first = true;
  const supabase = {
    from(table) {
      let cursor;
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        order() {
          return this;
        },
        limit() {
          return this;
        },
        gt(_, id) {
          cursor = id;
          return this;
        },
        maybeSingle() {
          return Promise.resolve({ data: { payload: { calories: payload } }, error: null });
        },
        then(resolve) {
          return Promise.resolve({
            data:
              table === "bulk_photos" && !cursor
                ? [
                    {
                      id: `photo-${payload}`,
                      taken_on: "2026-01-01",
                      weight: null,
                      front_path: `photo-${payload}`,
                    },
                  ]
                : [],
            error: null,
          }).then(resolve);
        },
      };
    },
    storage: {
      from: () => ({
        createSignedUrls(paths) {
          if (first) {
            first = false;
            started.resolve();
            return signing.promise;
          }
          return Promise.resolve({
            data: paths.map((path) => ({ path, signedUrl: `fixture:${path}` })),
          });
        },
      }),
    },
  };
  const api = presentationComponent("src/lib/store.ts", {
    react: { useSyncExternalStore: (_, snapshot) => snapshot() },
    "@/integrations/supabase/client": { supabase },
    "@/lib/private-image-upload": {},
    "./workout-save": { createSaveQueue: () => () => {} },
    "./query-pagination": pagination,
    "./types": types,
  });
  return {
    api,
    signing,
    started,
    changePayload: () => {
      payload = 222;
    },
  };
}

test("legacy snapshot from the previous visit cannot publish after A/B/A while photo signing is pending", async () => {
  const f = legacyStore();
  const stale = f.api.loadBulk("profile-a", "owner");
  await f.started.promise;
  f.api.clearBulk();
  f.api.selectBulk("profile-b", "owner");
  f.api.clearBulk();
  f.changePayload();
  await f.api.loadBulk("profile-a", "owner");
  f.signing.resolve({ data: [{ path: "photo-111", signedUrl: "fixture:stale" }] });
  await stale;
  assert.equal(f.api.useAppData().targets.calories, 222);
  assert.equal(f.api.useAppData().photos[0].front, "fixture:photo-222");
});

test("back-to-back resets leave the final account's fresh cache intact after superseded requests settle", async (t) => {
  const f = inboxFixture(t);
  const first = deferred();
  const second = deferred();
  f.respond(() => first.promise);
  const pendingA = f.client.fetchQuery(f.options(A)).catch((error) => error);
  f.switchTo(B);
  f.respond(() => second.promise);
  const pendingB = f.client.fetchQuery(f.options(B)).catch((error) => error);
  f.switchTo(A);
  f.respond(async () => [{ fixtureOwner: A, fresh: true }]);
  const current = f.options(A);
  await f.client.fetchQuery(current);
  first.resolve([{ fixtureOwner: A }]);
  second.resolve([{ fixtureOwner: B }]);
  for (const result of await Promise.all([pendingA, pendingB]))
    assert.ok(query.isCancelledError(result));
  await setImmediate();
  assert.deepEqual(f.client.getQueryData(current.queryKey), [{ fixtureOwner: A, fresh: true }]);
  assert.equal(f.client.getQueryData(f.options(B).queryKey), undefined);
});

test("real root cache cleanup clears every omitted family offline with an active observer", async (t) => {
  const f = inboxFixture(t);
  const roots = [
    "bulk-today",
    "bulk-training-plans",
    "workout-templates",
    "workout-template",
    "goal-settings-dashboard",
    "planned-activities",
    "notification-settings",
  ];
  let reads = 0;
  const observers = roots.map((root) => {
    const queryKey = [root, A];
    f.client.setQueryData(queryKey, `${root}:private`);
    const observer = new query.QueryObserver(f.client, {
      queryKey,
      staleTime: Infinity,
      queryFn: async () => ++reads,
    });
    t.after(observer.subscribe(() => {}));
    return observer;
  });
  const old = f.options(A);
  f.client.setQueryData(old.queryKey, [{ fixtureOwner: A }]);
  const inbox = new query.QueryObserver(f.client, old);
  t.after(inbox.subscribe(() => {}));
  query.onlineManager.setOnline(false);
  t.after(() => query.onlineManager.setOnline(true));
  const paused = inbox.refetch().catch(() => undefined);
  assert.equal(inbox.getCurrentResult().fetchStatus, "paused");
  assert.equal(inbox.getCurrentResult().data[0].fixtureOwner, A); // Ordinary owner offline use.
  f.switchTo(B);
  await paused;
  assert.equal(inbox.getCurrentResult().data, undefined);
  for (const observer of observers) {
    assert.equal(observer.getCurrentResult().data, undefined);
    assert.equal(f.client.getQueryData(observer.options.queryKey), undefined);
  }
  assert.equal(f.client.getQueryData(old.queryKey), undefined);
  assert.equal(reads, 0);
  assert.equal(f.calls.length, 0);
  query.onlineManager.setOnline(true);
  f.respond(async () => {
    throw new Error("fixture offline recovery failed");
  });
  await assert.rejects(f.client.fetchQuery(f.options(B)), /fixture offline recovery failed/);
  assert.equal(f.client.getQueryData(f.options(B).queryKey), undefined);
});

test("shared Challenge detail isolates viewers and rejects a former viewer before the transport", async (t) => {
  const f = inboxFixture(t);
  const calls = [];
  const api = presentationComponent("src/lib/challenge.ts", {
    "./auth": f.auth,
    "@tanstack/react-query": query,
    "./privileged-rpcs.functions": {},
    "./challenge-activity-data": {},
    "@/integrations/supabase/client": {
      supabase: {
        from: () => {
          let authorization;
          return {
            select() {
              return this;
            },
            eq() {
              return this;
            },
            abortSignal() {
              return this;
            },
            setHeader(name, value) {
              assert.equal(name, "Authorization");
              authorization = value;
              return this;
            },
            maybeSingle() {
              const viewer = authorization?.replace("Bearer fixture-", "");
              calls.push(viewer);
              return Promise.resolve({ data: { id: "shared", viewer }, error: null });
            },
          };
        },
      },
    },
  });
  const old = api.activityQueryOptions("shared", A);
  await f.client.fetchQuery(old);
  // The SDK may already have the new session before the application's auth callback.
  f.setSessionUser(B);
  await assert.rejects(
    old.queryFn({ signal: new AbortController().signal }),
    query.isCancelledError,
  );
  assert.deepEqual(calls, [A]);
  f.switchTo(B);
  const current = api.activityQueryOptions("shared", B);
  assert.notDeepEqual(old.queryKey, current.queryKey);
  await assert.rejects(
    old.queryFn({ signal: new AbortController().signal }),
    query.isCancelledError,
  );
  assert.equal((await f.client.fetchQuery(current)).viewer, B);
  assert.deepEqual(calls, [A, B]);
  assert.equal(f.client.getQueryData(old.queryKey), undefined);
  const disabled = api.myChallengeQueryOptions("shared");
  assert.equal(disabled.enabled, false);
  assert.deepEqual([...disabled.queryKey], ["challenge", "account", null, "shared"]);
  await assert.rejects(disabled.queryFn(), query.isCancelledError);
  assert.notDeepEqual(
    api.myChallengeQueryOptions("shared", B).queryKey,
    api.myChallengeQueryOptions(undefined, B).queryKey,
  );
});

test("route and mounted membership reads share one explicitly scoped request", async (t) => {
  const f = inboxFixture(t);
  const calls = [];
  const api = presentationComponent("src/lib/bulk-access.ts", {
    "./auth": f.auth,
    "./bulk-mode": bulkMode,
    "./network-errors": network,
    "@tanstack/react-query": query,
    "@/integrations/supabase/client": {
      supabase: {
        from: (table) => ({
          select() {
            return this;
          },
          eq(field, id) {
            calls.push({ table, field, id });
            return this;
          },
          abortSignal() {
            return Promise.resolve({ data: [], error: null });
          },
        }),
      },
    },
  });
  const routeOptions = api.bulkOwnerQueryOptions(A);
  await Promise.all([
    f.client.ensureQueryData(routeOptions),
    f.client.fetchQuery(api.bulkOwnerQueryOptions(A)),
  ]);
  assert.deepEqual(calls, [{ table: "bulk_members", field: "user_id", id: A }]);
  f.switchTo(B);
  assert.equal(f.client.getQueryData(routeOptions.queryKey), undefined);
  await f.client.ensureQueryData(api.bulkOwnerQueryOptions(B));
  assert.deepEqual(calls.at(-1), { table: "bulk_members", field: "user_id", id: B });
  assert.equal(api.bulkOwnerQueryOptions().enabled, false);
});

test("invitation reads bind the account to the authenticated transport and same-account refresh retains cache", async (t) => {
  const f = inboxFixture(t);
  const calls = [];
  let owner = A;
  const api = presentationComponent("src/lib/challenge-invitations.ts", {
    "./auth": f.auth,
    "./network-errors": network,
    "./privileged-rpcs.functions": {
      async listMyChallengeInvitations({ data }) {
        calls.push(data.expectedUserId);
        if (data.expectedUserId !== owner) throw new Error("Wrong authenticated viewer");
        return [{ fixtureOwner: owner }];
      },
    },
  });
  assert.equal(api.challengeInvitationsQueryOptions().enabled, false);
  const old = api.challengeInvitationsQueryOptions(A);
  await f.client.fetchQuery(old);
  f.switchTo(A);
  assert.equal((await f.client.fetchQuery(old))[0].fixtureOwner, A);
  assert.deepEqual(calls, [A]);
  // Credential mismatch even before the listener observes the transition fails at the server.
  owner = B;
  await assert.rejects(
    old.queryFn({ signal: new AbortController().signal }),
    /Wrong authenticated viewer/,
  );
  f.switchTo(B);
  await assert.rejects(
    old.queryFn({ signal: new AbortController().signal }),
    query.isCancelledError,
  );
  const current = api.challengeInvitationsQueryOptions(B);
  assert.equal((await f.client.fetchQuery(current))[0].fixtureOwner, B);
  assert.deepEqual(calls, [A, A, B]);
});

test("History drafts recover for the same owner but ambiguous older keys are never read and logout purges both", () => {
  const data = presentationComponent("src/lib/browser-data.ts");
  const map = new Map();
  const localStorage = {
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i],
    setItem: (key, value) => map.set(key, value),
    getItem: (key) => map.get(key),
    removeItem: (key) => map.delete(key),
  };
  const draft = presentationComponent(
    "src/lib/workout-draft.ts",
    { "./types.ts": types },
    { localStorage },
  );
  const day = "2026-01-01";
  const key = data.historyDraftKey(A, "profile", day);
  const legacy = `tempo:history-edit:profile:${day}`;
  const workout = { date: day, type: "Chest & Back", entries: [] };
  draft.cacheWorkoutDraft(legacy, workout);
  assert.equal(draft.readWorkoutDraft(key, day), null);
  assert.equal(draft.cacheWorkoutDraft(key, workout), true);
  assert.equal(draft.readWorkoutDraft(key, day).date, day);
  assert.equal(draft.readWorkoutDraft(data.historyDraftKey(B, "profile", day), day), null);
  localStorage.setItem("tempo:progress-period-months", "3");
  localStorage.setItem("sb-fixture-auth-token", "managed");
  data.clearAccountScopedBrowserData(localStorage, null);
  assert.deepEqual([...map.keys()], ["tempo:progress-period-months", "sb-fixture-auth-token"]);
});
