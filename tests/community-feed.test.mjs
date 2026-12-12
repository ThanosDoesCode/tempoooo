import { parseRecognitionClaim, recognitionCodes } from "../src/lib/community-recognition-claim.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setImmediate } from "node:timers/promises";
import * as query from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { presentationComponent as authoredPresentation } from "./presentation-component-fixture.mjs";
import { accountUI as authoredAccountUI, deferred } from "./account-ui-fixture.mjs";
import { A, B, C, leaderboardFixture } from "./community-leaderboard-fixture.mjs";
import { resetUserScopedQueries } from "../src/lib/query-cancellation.ts";
const dialogModule = Object.fromEntries(
  ["Dialog", "DialogContent", "DialogTitle", "DialogDescription"].map((n) => [n, n]),
);
const recognitionModule = {
  withdrawCommunityRecognition: () => {
    throw new Error("Unexpected recognition write in legacy fixture");
  },
};
const presentationComponent = (file, modules = {}, globals = {}) =>
  authoredPresentation(
    file,
    {
      "@/components/ui/dialog": dialogModule,
      "@/lib/community-recognition": recognitionModule,
      ...modules,
    },
    globals,
  );
const accountUI = (file, name, modules = {}, ...rest) =>
  authoredAccountUI(
    file,
    name,
    {
      "@/components/ui/dialog": dialogModule,
      "@/lib/community-recognition": recognitionModule,
      ...modules,
    },
    ...rest,
  );
const clean = (x) => JSON.parse(JSON.stringify(x));
const event = (extra = {}) => ({
  id: C,
  actor_user_id: B,
  username: "friend_name",
  event_type: "workout",
  activity_date: "2026-12-10",
  occurred_at: "2026-12-10T09:00:00+00:00",
  published_at: "2026-12-10T09:01:00+00:00",
  duration_seconds: 3600,
  flame_count: 2,
  has_flame: false,
  ...extra,
});
const page = (events = [event()], next_cursor = null) => ({ events, next_cursor });
function fixture(t, enabled = true, mixed = false) {
  const f = leaderboardFixture(t);
  const calls = [];
  let respond = () => ({ data: page(), error: null });
  const api = presentationComponent(
    "src/lib/community-feed.ts",
    {
      "@tanstack/react-query": query,
      "@/integrations/supabase/client": {
        supabase: {
          rpc(name, args) {
            return {
              abortSignal(signal) {
                calls.push({ name, args: clean(args), signal });
                return Promise.resolve(respond(name, args));
              },
            };
          },
        },
      },
      "./community-features": {
        communityFeedEnabled: enabled,
        communityRunRideEnabled: enabled && mixed,
      },
      "./community-query": f.community,
      "./community-recognition-claim": { parseRecognitionClaim, recognitionCodes },
    },
    { AbortController, Set, Map, WeakMap, Date, Intl },
  );
  return {
    ...f,
    api,
    calls,
    respond: (fn) => (respond = fn),
    options: (uid = A) => ({ ...api.communityFeedOptions(f.client, uid), gcTime: Infinity }),
  };
}
const tick = async () => {
  for (let i = 0; i < 8; i++) await setImmediate();
};
test("feed gate requires exact true independently of leaderboard", () => {
  const code = ts.transpileModule(
    readFileSync("src/lib/community-features.ts", "utf8").replaceAll("import.meta.env", "env"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS } },
  ).outputText;
  for (const value of [undefined, "false", "TRUE", "1", true, "true"]) {
    const ctx = {
      exports: {},
      env: { VITE_COMMUNITY_FEED_ENABLED: value, VITE_COMMUNITY_LEADERBOARD_ENABLED: "false" },
    };
    vm.runInNewContext(code, ctx);
    assert.equal(ctx.exports.communityFeedEnabled, value === "true");
    assert.equal(ctx.exports.communityLeaderboardEnabled, false);
  }
});
test("disabled feed refuses manual read and flame calls without RPCs or observers", async (t) => {
  const f = fixture(t, false);
  assert.equal(f.options().enabled, false);
  await assert.rejects(f.client.fetchInfiniteQuery(f.options()), /not available/);
  await assert.rejects(f.api.setCommunityFlame(f.client, A, C, true), /not available/);
  assert.equal(f.calls.length, 0);
  const ui = accountUI("src/components/CommunityActivityFeed.tsx", "CommunityActivityFeed", {
    "@/lib/community-features": { communityFeedEnabled: false },
    "@/lib/auth": {},
    "@/lib/community-query": {},
    "@/lib/community-feed": f.api,
    "@tanstack/react-query": {
      useInfiniteQuery() {
        throw Error("observer mounted");
      },
    },
  });
  assert.equal(ui.text(), "");
});
test("safe DTO parsing strips unexpected private fields and preserves server values", (t) => {
  const f = fixture(t);
  const parsed = f.api.parseCommunityFeed(
    page([event({ bodyweight: 90, notes: "SECRET", sets: [1] })]),
  );
  assert.deepEqual(clean(parsed), page());
  assert.doesNotMatch(JSON.stringify(parsed), /SECRET|bodyweight|sets/);
  for (const extra of [
    { event_type: "run" },
    { flame_count: -1 },
    { has_flame: "true" },
    { activity_date: "2026-02-30" },
    { published_at: "invalid" },
    { actor_user_id: "forged" },
  ])
    assert.throws(() => f.api.parseCommunityFeed(page([event(extra)])));
});
test("empty and 20-row bounded pagination use exact paired timestamp/ID cursors", async (t) => {
  const f = fixture(t);
  let n = 0;
  f.respond((name, args) => {
    assert.equal(name, "list_community_activity_events");
    return {
      data: n++ ? page([]) : page([event()], { id: C, published_at: event().published_at }),
      error: null,
    };
  });
  const options = f.options();
  assert.deepEqual(clean(options.queryKey), ["community", A, "feed"]);
  const first = await f.client.fetchInfiniteQuery(options);
  await f.client.fetchInfiniteQuery({ ...options, initialPageParam: first.pages[0].next_cursor });
  assert.deepEqual(
    f.calls.map((c) => c.args),
    [{ _limit: 20 }, { _limit: 20, _before_published_at: event().published_at, _before_id: C }],
  );
  assert.ok(f.calls.every((c) => c.signal));
  assert.equal(options.getNextPageParam(page([]), [], null), undefined);
  assert.equal(
    options.getNextPageParam(first.pages[0], [first.pages[0]], first.pages[0].next_cursor),
    undefined,
  );
  assert.throws(() =>
    f.api.parseCommunityFeed(page([event()], { id: A, published_at: event().published_at })),
  );
});
test("overlapping feed pages never duplicate an event and retain first server state", (t) => {
  const f = fixture(t);
  assert.deepEqual(
    clean(f.api.communityFeedEvents([page(), page([event({ flame_count: 9 }), event({ id: A })])])),
    [event(), event({ id: A })],
  );
});
for (const error of [{ code: "42501" }, { code: "PGRST202" }, new Error("network failed")])
  test(`failed revalidation clears protected cached payload (${error.code ?? error.message})`, async (t) => {
    const f = fixture(t);
    await f.client.fetchInfiniteQuery(f.options());
    f.respond(() => ({ data: null, error }));
    await assert.rejects(f.client.fetchInfiniteQuery(f.options()));
    assert.equal(f.client.getQueryData(f.options().queryKey), undefined);
    f.respond(() => ({ data: page([]), error: null }));
    const recovered = await f.client.fetchInfiniteQuery(f.options());
    assert.equal(recovered.pages[0].events.length, 0);
  });
test("flame sends desired on/off state and locks repeated taps until server acknowledgement", async (t) => {
  const f = fixture(t);
  const wait = deferred();
  f.respond((name) =>
    name === "set_community_flame"
      ? wait.promise
      : { data: page([event({ has_flame: true, flame_count: 3 })]), error: null },
  );
  const pending = f.api.setCommunityFlame(f.client, A, C, true);
  await tick();
  await f.api.setCommunityFlame(f.client, A, C, true);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].args, { _event: C, _enabled: true });
  wait.resolve({ data: true, error: null });
  await pending;
  f.respond((name) => ({ data: name === "set_community_flame" ? false : page(), error: null }));
  await f.api.setCommunityFlame(f.client, A, C, false);
  assert.equal(f.calls.filter((c) => c.name === "set_community_flame").length, 2);
  assert.equal(f.calls.filter((c) => c.name === "set_community_flame")[1].args._enabled, false);
});
test("mutation failures clear cached events; recovery does not automatically retry a toggle", async (t) => {
  const f = fixture(t);
  await f.client.fetchInfiniteQuery(f.options());
  f.respond(() => ({ data: null, error: { code: "42501" } }));
  await assert.rejects(f.api.setCommunityFlame(f.client, A, C, true));
  assert.equal(f.client.getQueryData(f.options().queryKey), undefined);
  assert.equal(f.calls.filter((c) => c.name === "set_community_flame").length, 1);
  f.respond(() => ({ data: page(), error: null }));
  await f.client.fetchInfiniteQuery(f.options());
  assert.equal(f.calls.filter((c) => c.name === "set_community_flame").length, 1);
});
for (const next of [B, null])
  test(`account change/logout rejects late responses and clears active observers (${next})`, async (t) => {
    const f = fixture(t);
    const observer = new query.InfiniteQueryObserver(f.client, f.options());
    const unsub = observer.subscribe(() => {});
    t.after(unsub);
    await tick();
    const wait = deferred();
    f.respond(() => wait.promise);
    const request = observer.refetch();
    await tick();
    f.switchUser(next);
    await resetUserScopedQueries(f.client);
    wait.resolve({ data: page(), error: null });
    await request;
    await tick();
    assert.equal(observer.getCurrentResult().data, undefined);
    assert.equal(f.client.getQueryData(f.options().queryKey), undefined);
  });
for (const action of ["remove", "block"])
  test(`${action} clears active feed and rejects late responses even if transport ignores abort`, async (t) => {
    const f = fixture(t);
    await f.client.fetchInfiniteQuery(f.options());
    const observer = new query.InfiniteQueryObserver(f.client, f.options());
    const unsub = observer.subscribe(() => {});
    t.after(unsub);
    await tick();
    const wait = deferred();
    f.respond(() => wait.promise);
    const request = observer.refetch();
    await tick();
    const change = f.community.withCommunityLeaderboardChange(f.client, A, async () => {});
    await tick();
    assert.equal(observer.getCurrentResult().data, undefined);
    wait.resolve({ data: page(), error: { code: "42501" } });
    await change;
    await request;
    await tick();
    assert.equal(observer.getCurrentResult().data, undefined);
  });
test("account switch during mutation cannot restore another account's feed", async (t) => {
  const f = fixture(t);
  const wait = deferred();
  f.respond(() => wait.promise);
  const p = f.api.setCommunityFlame(f.client, A, C, true);
  await tick();
  f.switchUser(B);
  await resetUserScopedQueries(f.client);
  wait.resolve({ data: true, error: null });
  await assert.rejects(p);
  assert.equal(f.client.getQueryData(f.options(B).queryKey), undefined);
});
function panel(f, props = {}) {
  const api = presentationComponent("src/components/CommunityActivityFeed.tsx", {
    react: React,
    "lucide-react": { Flame: () => null },
    "@/lib/auth": {},
    "@/lib/community-features": { communityFeedEnabled: true },
    "@/lib/community-query": {},
    "@/lib/community-feed": f.api,
    "@tanstack/react-query": {},
  });
  return renderToStaticMarkup(
    React.createElement(api.CommunityActivityFeedPanel, {
      events: [event()],
      userId: A,
      onFlame() {},
      onRetry() {},
      onMore() {},
      ...props,
    }),
  );
}
for (const width of [320, 375, 390, 430])
  test(`mobile feed presentation contract ${width}px`, (t) => {
    const f = fixture(t);
    const html = panel(f, {
      events: [event({ username: "abcdefghijklmnopqrst", flame_count: 123456 })],
      hasNextPage: true,
    });
    assert.match(html, /@abcdefghijklmnopqrst/);
    assert.match(html, /Completed a workout/);
    assert.match(html, /10 Dec 2026/);
    assert.match(html, /1h 0m/);
    assert.match(html, /aria-pressed="false"/);
    assert.match(html, /Load more activity/);
    assert.match(html, /min-h-11/);
    assert.match(html, /flex-wrap/);
    assert.match(html, /break-all/);
    assert.doesNotMatch(html, /PRIVATE|bodyweight|exercise_name/);
  });
test("loading, privacy and error states hide cached events; empty feed stays honest", (t) => {
  const f = fixture(t);
  for (const props of [{ loading: true }, { privacyPending: true }, { error: "Unavailable" }])
    assert.doesNotMatch(panel(f, props), /@friend_name/);
  assert.match(panel(f, { events: [] }), /No activity yet/);
  assert.match(panel(f, { error: "Unavailable" }), /Retry activity/);
});
test("relative publication labels do not imply verified physical occurrence", (t) => {
  const f = fixture(t);
  assert.equal(
    f.api.communityPublicationTime(event().published_at, Date.parse(event().published_at) + 120000),
    "2m ago",
  );
  assert.match(panel(f), /Shared /);
});

test("nullable safe username remains honest without breaking the feed", (t) => {
  const f = fixture(t);
  assert.equal(
    f.api.parseCommunityFeed(page([event({ username: null })])).events[0].username,
    null,
  );
  assert.match(panel(f, { events: [event({ username: null })] }), /Tempo user/);
  assert.doesNotMatch(panel(f, { events: [event({ username: null })] }), /@null/);
});
test("successful reaction refetches authoritative count and own state for an active observer", async (t) => {
  const f = fixture(t);
  let reacted = false;
  f.respond((name, args) =>
    name === "set_community_flame"
      ? ((reacted = args._enabled), { data: reacted, error: null })
      : { data: page([event({ has_flame: reacted, flame_count: reacted ? 3 : 2 })]), error: null },
  );
  const observer = new query.InfiniteQueryObserver(f.client, f.options());
  const unsub = observer.subscribe(() => {});
  t.after(unsub);
  await tick();
  await f.api.setCommunityFlame(f.client, A, C, true);
  await tick();
  assert.equal(observer.getCurrentResult().data.pages[0].events[0].flame_count, 3);
  assert.equal(observer.getCurrentResult().data.pages[0].events[0].has_flame, true);
  await f.api.setCommunityFlame(f.client, A, C, false);
  await tick();
  assert.equal(observer.getCurrentResult().data.pages[0].events[0].flame_count, 2);
});
test("saved reaction with failed refresh clears data without a second mutation", async (t) => {
  const f = fixture(t);
  const observer = new query.InfiniteQueryObserver(f.client, f.options());
  const unsub = observer.subscribe(() => {});
  t.after(unsub);
  await tick();
  f.respond((name) =>
    name === "set_community_flame"
      ? { data: true, error: null }
      : { data: null, error: { code: "42501" } },
  );
  await assert.rejects(f.api.setCommunityFlame(f.client, A, C, true));
  await tick();
  assert.equal(observer.getCurrentResult().data, undefined);
  assert.equal(f.calls.filter((c) => c.name === "set_community_flame").length, 1);
});
test("a page started before a flame mutation cannot restore its old reaction state", async (t) => {
  const f = fixture(t);
  await f.client.fetchInfiniteQuery(f.options());
  const wait = deferred();
  f.respond(() => wait.promise);
  const old = f.client.fetchInfiniteQuery(f.options()).catch(() => {});
  await tick();
  f.respond((name) => ({
    data:
      name === "set_community_flame" ? true : page([event({ has_flame: true, flame_count: 3 })]),
    error: null,
  }));
  await f.api.setCommunityFlame(f.client, A, C, true);
  wait.resolve({ data: page(), error: null });
  await old;
  await tick();
  assert.equal(f.client.getQueryData(f.options().queryKey).pages[0].events[0].has_flame, true);
});
test("flame button exposes toggle state and invokes the chosen event callback", async (t) => {
  const f = fixture(t),
    calls = [];
  const ui = accountUI(
    "src/components/CommunityActivityFeed.tsx",
    "CommunityActivityFeedPanel",
    {
      "@/lib/community-features": {},
      "@/lib/auth": {},
      "@/lib/community-query": {},
      "@/lib/community-feed": f.api,
      "@tanstack/react-query": {},
    },
    {
      events: [event({ has_flame: true })],
      userId: A,
      onFlame: (e) => calls.push(e),
      onRetry() {},
      onMore() {},
    },
  );
  const button = ui.find("button").find((b) => b.props["aria-pressed"] === true);
  assert.ok(button);
  button.props.onClick();
  assert.equal(calls[0].id, C);
});

function mounted(t) {
  const f = fixture(t);
  query.onlineManager.setOnline(true);
  f.client.mount();
  t.after(() => {
    f.client.unmount();
    query.onlineManager.setOnline(true);
    query.focusManager.setFocused(undefined);
  });
  const observer = new query.InfiniteQueryObserver(f.client, f.options());
  const unsub = observer.subscribe(() => {});
  t.after(unsub);
  return { ...f, observer };
}
for (const trigger of ["refetch", "focus", "reconnect"])
  test(`a ${trigger} read attempted during a flame write cannot supply the post-acknowledgement snapshot`, async (t) => {
    const f = mounted(t);
    await tick();
    const write = deferred(),
      fresh = deferred();
    let acknowledged = false;
    f.respond((name) =>
      name === "set_community_flame"
        ? write.promise
        : acknowledged
          ? fresh.promise
          : { data: page(), error: null },
    );
    const operation = f.api.setCommunityFlame(f.client, A, C, true);
    await tick();
    const reads = f.calls.filter((c) => c.name === "list_community_activity_events").length;
    if (trigger === "refetch") await f.observer.refetch().catch(() => {});
    if (trigger === "focus") {
      query.focusManager.setFocused(false);
      query.focusManager.setFocused(true);
    }
    if (trigger === "reconnect") {
      query.onlineManager.setOnline(false);
      query.onlineManager.setOnline(true);
    }
    await tick();
    assert.equal(f.calls.filter((c) => c.name === "list_community_activity_events").length, reads);
    acknowledged = true;
    write.resolve({ data: true, error: null });
    await tick();
    assert.equal(
      f.calls.filter((c) => c.name === "list_community_activity_events").length,
      reads + 1,
    );
    assert.equal(f.observer.getCurrentResult().data, undefined);
    fresh.resolve({ data: page([event({ has_flame: true, flame_count: 3 })]), error: null });
    await operation;
    await tick();
    assert.equal(f.observer.getCurrentResult().data.pages[0].events[0].has_flame, true);
  });
test("pre-mutation transport and overlapping refetch cannot restore data after failed/uncertain mutation", async (t) => {
  const f = mounted(t);
  await tick();
  const old = deferred(),
    write = deferred();
  f.respond((name) => (name === "set_community_flame" ? write.promise : old.promise));
  const oldRead = f.observer.refetch().catch(() => {});
  await tick();
  const operation = f.api.setCommunityFlame(f.client, A, C, true);
  await tick();
  await f.observer.refetch().catch(() => {});
  write.resolve({ data: null, error: new Error("uncertain network failure") });
  await assert.rejects(operation);
  old.resolve({ data: page(), error: null });
  await oldRead;
  await tick();
  await f.client.cancelQueries({ queryKey: f.options().queryKey });
  assert.equal(f.observer.getCurrentResult().data, undefined);
  assert.equal(f.client.getQueryData(f.options().queryKey), undefined);
});
test("account-wide reaction lock prevents different events interfering, including during post-write refresh", async (t) => {
  const f = mounted(t);
  await tick();
  const write = deferred(),
    fresh = deferred();
  f.respond((name) => (name === "set_community_flame" ? write.promise : fresh.promise));
  const first = f.api.setCommunityFlame(f.client, A, C, true);
  await tick();
  await assert.rejects(f.api.setCommunityFlame(f.client, A, B, true), /wait/);
  write.resolve({ data: true, error: null });
  await tick();
  await assert.rejects(f.api.setCommunityFlame(f.client, A, B, true), /wait/);
  fresh.resolve({
    data: page([event({ has_flame: true, flame_count: 3 }), event({ id: B })]),
    error: null,
  });
  await first;
  f.respond((name) => ({
    data:
      name === "set_community_flame"
        ? true
        : page([
            event({ has_flame: true, flame_count: 3 }),
            event({ id: B, has_flame: true, flame_count: 3 }),
          ]),
    error: null,
  }));
  await f.api.setCommunityFlame(f.client, A, B, true);
  assert.equal(f.calls.filter((c) => c.name === "set_community_flame").length, 2);
  assert.ok(f.observer.getCurrentResult().data.pages[0].events.every((e) => e.has_flame));
});
for (const change of ["account", "relationship"])
  test(`${change} change during post-mutation refresh rejects the old snapshot`, async (t) => {
    const f = mounted(t);
    await tick();
    const fresh = deferred();
    f.respond((name) =>
      name === "set_community_flame" ? { data: true, error: null } : fresh.promise,
    );
    const operation = f.api.setCommunityFlame(f.client, A, C, true).catch((e) => e);
    await tick();
    if (change === "account") {
      f.switchUser(B);
      await resetUserScopedQueries(f.client);
    } else {
      f.respond(() => ({ data: null, error: { code: "42501" } }));
      await f.community.withCommunityLeaderboardChange(f.client, A, async () => {});
    }
    fresh.resolve({ data: page([event({ has_flame: true })]), error: null });
    const result = await operation;
    await tick();
    assert.ok(query.isCancelledError(result));
    assert.equal(f.client.getQueryData(f.options().queryKey), undefined);
  });
for (const denied of [false, true])
  test(`paused cached revalidation stays hidden through reconnect, denial=${denied}, then reveals only fresh success`, async (t) => {
    const f = mounted(t);
    await tick();
    assert.ok(f.observer.getCurrentResult().data);
    query.onlineManager.setOnline(false);
    const read = f.observer.refetch().catch(() => {});
    await tick();
    const paused = f.observer.getCurrentResult();
    assert.equal(paused.fetchStatus, "paused");
    assert.equal(f.api.communityFeedBlocked(paused, false), true);
    assert.doesNotMatch(panel(f, { paused: true }), /@friend_name/);
    assert.match(panel(f, { paused: true }), /Offline or reconnecting/);
    // Same clear used by the component's paused/offline effect. Cancellation must
    // not later revert to the pre-pause cache snapshot.
    await f.api.clearCommunityFeedReads(f.client, A);
    await read;
    await f.client.cancelQueries({ queryKey: f.options().queryKey });
    assert.equal(f.observer.getCurrentResult().data, undefined);
    const resumed = deferred();
    f.respond(() => resumed.promise);
    query.onlineManager.setOnline(true);
    await tick();
    assert.equal(f.api.communityFeedBlocked(f.observer.getCurrentResult(), true), true);
    resumed.resolve(
      denied
        ? { data: null, error: { code: "42501" } }
        : { data: page([event({ flame_count: 4 })]), error: null },
    );
    await tick();
    if (denied) {
      assert.equal(f.observer.getCurrentResult().data, undefined);
      f.respond(() => ({ data: page([event({ flame_count: 4 })]), error: null }));
      await f.observer.refetch();
    }
    assert.equal(f.api.communityFeedBlocked(f.observer.getCurrentResult(), true), false);
    assert.equal(f.observer.getCurrentResult().data.pages[0].events[0].flame_count, 4);
  });
test("offline reaction is rejected without transport and paused panel has no reaction/paging controls", async (t) => {
  const f = mounted(t);
  await tick();
  query.onlineManager.setOnline(false);
  const count = f.calls.length;
  await assert.rejects(f.api.setCommunityFlame(f.client, A, C, true), /Reconnect/);
  assert.equal(f.calls.length, count);
  const html = panel(f, { paused: true, hasNextPage: true });
  assert.doesNotMatch(html, /<button|@friend_name/);
});

for (const trigger of ["focus", "reconnect"])
  test(`a ${trigger} transport already in flight is discarded before the acknowledged reaction refresh`, async (t) => {
    const f = mounted(t);
    await tick();
    const old = deferred(),
      write = deferred(),
      fresh = deferred();
    let acknowledged = false;
    f.respond((name) =>
      name === "set_community_flame" ? write.promise : acknowledged ? fresh.promise : old.promise,
    );
    if (trigger === "focus") {
      query.focusManager.setFocused(false);
      query.focusManager.setFocused(true);
    } else {
      query.onlineManager.setOnline(false);
      query.onlineManager.setOnline(true);
    }
    await tick();
    const oldCall = f.calls.at(-1);
    assert.equal(oldCall.name, "list_community_activity_events");
    const operation = f.api.setCommunityFlame(f.client, A, C, true);
    await tick();
    assert.equal(oldCall.signal.aborted, true);
    acknowledged = true;
    write.resolve({ data: true, error: null });
    await tick();
    old.resolve({ data: page(), error: null });
    await tick();
    assert.equal(f.observer.getCurrentResult().data, undefined);
    fresh.resolve({ data: page([event({ has_flame: true, flame_count: 3 })]), error: null });
    await operation;
    await tick();
    assert.equal(f.observer.getCurrentResult().data.pages[0].events[0].has_flame, true);
  });
for (const denied of [true, false])
  test(`live feed offline effect clears cached observer data before reconnect recovery, denial=${denied}`, async (t) => {
    const f = mounted(t);
    await tick();
    const ui = accountUI(
      "src/components/CommunityActivityFeed.tsx",
      "CommunityActivityFeedLive",
      {
        "@/lib/community-features": { communityFeedEnabled: true },
        "@/lib/auth": {},
        "@/lib/community-feed": f.api,
        "@/lib/community-query": f.community,
        "@tanstack/react-query": {
          onlineManager: query.onlineManager,
          useQueryClient: () => f.client,
          useQuery: (options) => ({ data: options.initialData }),
          useInfiniteQuery: () => f.observer.getCurrentResult(),
        },
      },
      { userId: A },
    );
    t.after(() => ui.dispose());
    assert.equal(ui.render().props.children[0].props.events.length, 1);
    query.onlineManager.setOnline(false);
    const pending = f.observer.refetch().catch(() => {});
    await tick();
    await ui.flush();
    await pending;
    assert.equal(ui.render().props.children[0].props.paused, true);
    assert.equal(ui.render().props.children[0].props.events.length, 0);
    assert.equal(f.observer.getCurrentResult().data, undefined);
    const fresh = deferred();
    f.respond(() => fresh.promise);
    query.onlineManager.setOnline(true);
    await tick();
    await ui.flush();
    assert.equal(ui.render().props.children[0].props.events.length, 0);
    fresh.resolve(
      denied
        ? { data: null, error: { code: "42501" } }
        : { data: page([event({ flame_count: 5 })]), error: null },
    );
    await tick();
    await ui.flush();
    if (denied) {
      assert.equal(ui.render().props.children[0].props.events.length, 0);
      assert.ok(ui.render().props.children[0].props.error);
      f.respond(() => ({ data: page([event({ flame_count: 5 })]), error: null }));
      await f.observer.refetch();
      await ui.flush();
    }
    assert.equal(ui.render().props.children[0].props.events[0].flame_count, 5);
  });

test("online pagination keeps the authorized loaded page visible, but paused pagination does not", async (t) => {
  const f = fixture(t);
  f.respond(() => ({
    data: page([event()], { id: C, published_at: event().published_at }),
    error: null,
  }));
  const observer = new query.InfiniteQueryObserver(f.client, f.options());
  const unsub = observer.subscribe(() => {});
  t.after(unsub);
  await tick();
  const next = deferred();
  f.respond(() => next.promise);
  const request = observer.fetchNextPage();
  await tick();
  assert.equal(observer.getCurrentResult().isFetchingNextPage, true);
  assert.equal(f.api.communityFeedBlocked(observer.getCurrentResult(), true), false);
  assert.equal(
    f.api.communityFeedBlocked({ ...observer.getCurrentResult(), fetchStatus: "paused" }, false),
    true,
  );
  next.resolve({ data: page([]), error: null });
  await request;
});

const logged = (extra = {}) =>
  event({
    event_type: "run",
    occurred_at: null,
    distance_km: 5.1,
    duration_seconds: 1560,
    pace_seconds_per_km: 305.88,
    speed_kmh: null,
    ...extra,
  });
test("Run/Ride gate requires exact true beneath feed gate for every combination", () => {
  const code = ts.transpileModule(
    readFileSync("src/lib/community-features.ts", "utf8").replaceAll("import.meta.env", "env"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS } },
  ).outputText;
  for (const feed of [undefined, "false", "true"])
    for (const value of [undefined, "false", "TRUE", "1", true, "true"]) {
      const ctx = {
        exports: {},
        env: { VITE_COMMUNITY_FEED_ENABLED: feed, VITE_COMMUNITY_RUN_RIDE_ENABLED: value },
      };
      vm.runInNewContext(code, ctx);
      assert.equal(ctx.exports.communityRunRideEnabled, feed === "true" && value === "true");
    }
});
test("mixed parser allows only sanitized variants and never invents occurrence timestamps", (t) => {
  const f = fixture(t, true, true),
    run = logged(),
    ride = logged({
      id: A,
      event_type: "ride",
      distance_km: 7.86,
      pace_seconds_per_km: null,
      speed_kmh: 18.9,
    });
  const parsed = f.api.parseCommunityFeed(
    page([event(), { ...run, challenge_id: B, evidence: "SECRET", note: "SECRET" }, ride]),
    true,
  );
  assert.deepEqual(clean(parsed), page([event(), run, ride]));
  assert.doesNotMatch(JSON.stringify(parsed), /SECRET|challenge_id|note/);
  for (const change of [
    { occurred_at: event().occurred_at },
    { distance_km: -1 },
    { speed_kmh: 20 },
    { pace_seconds_per_km: Infinity },
    { duration_seconds: null },
    { event_type: "strava" },
    { event_type: "run", distance_km: "5.1" },
  ])
    assert.throws(() => f.api.parseCommunityFeed(page([logged(change)]), true));
  assert.throws(() => f.api.parseCommunityFeed(page([run])));
});
test("mixed request uses versioned RPC/key, exact cursors, and raw values", async (t) => {
  const f = fixture(t, true, true),
    row = logged({ published_at: "2026-12-10T09:01:00.123456+00:00" });
  f.respond(() => ({
    data: page([row], { published_at: row.published_at, id: row.id }),
    error: null,
  }));
  const options = f.options();
  assert.deepEqual(clean(options.queryKey), ["community", A, "feed", "v2"]);
  const first = await f.client.fetchInfiniteQuery(options);
  await f.client.fetchInfiniteQuery({ ...options, initialPageParam: first.pages[0].next_cursor });
  assert.ok(f.calls.every((c) => c.name === "list_community_activity_events_v2"));
  assert.equal(f.calls[1].args._before_published_at, row.published_at);
  assert.equal(first.pages[0].events[0].distance_km, 5.1);
  assert.equal(f.api.communityFeedEvents([page([row]), page([row])]).length, 1);
});
for (const width of [320, 375, 390, 430])
  test(`mixed run/ride mobile presentation contract ${width}px`, (t) => {
    const f = fixture(t, true, true),
      html = panel(f, {
        events: [
          logged(),
          logged({
            id: A,
            event_type: "ride",
            distance_km: 7.86,
            speed_kmh: 18.9,
            pace_seconds_per_km: null,
          }),
        ],
      });
    assert.match(html, /Logged a run/);
    assert.match(html, /Logged a ride/);
    assert.match(html, /5.1 km/);
    assert.match(html, /5:06 min\/km/);
    assert.match(html, /7.86 km/);
    assert.match(html, /18.9 km\/h/);
    assert.match(html, /min-w-0/);
    assert.match(html, /min-h-11/);
    assert.match(html, /break-words/);
    assert.doesNotMatch(html, /Counts as|verified|challenge_id|PRIVATE/);
  });
test("missing Run/Ride timing is honest and cannot produce fake metrics", (t) => {
  const f = fixture(t, true, true),
    row = logged({ duration_seconds: null, pace_seconds_per_km: null });
  assert.equal(f.api.parseCommunityFeed(page([row]), true).events[0].duration_seconds, null);
  const html = panel(f, { events: [row] });
  assert.match(html, /Time not recorded/);
  assert.match(html, /Pace unavailable/);
  assert.doesNotMatch(html, /NaN|Infinity|0 min/);
});
for (const change of ["remove", "block", "account", "logout"])
  test(`mixed and workout cache versions clear together on ${change}`, async (t) => {
    const f = fixture(t, true, true),
      pending = deferred();
    f.client.setQueryData(["community", A, "feed"], { pages: [page()], pageParams: [null] });
    await f.client.fetchInfiniteQuery(f.options());
    f.respond(() => pending.promise);
    const late = f.client.fetchInfiniteQuery(f.options()).catch((e) => e);
    await tick();
    if (change === "account" || change === "logout") {
      f.switchUser(change === "logout" ? null : B);
      await resetUserScopedQueries(f.client);
    } else {
      f.respond(() => ({ data: null, error: { code: "42501" } }));
      await f.community.withCommunityLeaderboardChange(f.client, A, async () => {});
    }
    pending.resolve({ data: page([logged()]), error: null });
    await late;
    await tick();
    assert.equal(f.client.getQueryData(["community", A, "feed"]), undefined);
    assert.equal(f.client.getQueryData(f.options().queryKey), undefined);
  });
test("mixed flame account lock discards overlapping reads and waits for fresh post-acknowledgement state", async (t) => {
  const f = fixture(t, true, true);
  f.client.mount();
  t.after(() => f.client.unmount());
  f.respond(() => ({ data: page([logged()]), error: null }));
  const observer = new query.InfiniteQueryObserver(f.client, f.options()),
    unsubscribe = observer.subscribe(() => {});
  t.after(unsubscribe);
  await tick();
  const stale = deferred(),
    write = deferred(),
    fresh = deferred();
  let ack = false;
  f.respond((name) =>
    name === "set_community_flame" ? write.promise : ack ? fresh.promise : stale.promise,
  );
  const old = observer.refetch().catch((e) => e);
  await tick();
  const mutation = f.api.setCommunityFlame(f.client, A, C, true);
  await tick();
  await assert.rejects(f.api.setCommunityFlame(f.client, A, B, true), /wait/);
  await observer.refetch().catch(() => {});
  stale.resolve({ data: page([logged()]), error: null });
  await old;
  ack = true;
  write.resolve({ data: true, error: null });
  await tick();
  assert.equal(observer.getCurrentResult().data, undefined);
  fresh.resolve({ data: page([logged({ has_flame: true, flame_count: 3 })]), error: null });
  await mutation;
  await tick();
  assert.equal(observer.getCurrentResult().data.pages[0].events[0].has_flame, true);
  assert.equal(f.calls.filter((c) => c.name === "set_community_flame").length, 1);
});
for (const denial of [false, true])
  test(`mixed offline/paused recovery requires fresh authorization, denial=${denial}`, async (t) => {
    const f = fixture(t, true, true);
    f.client.mount();
    t.after(() => {
      f.client.unmount();
      query.onlineManager.setOnline(true);
    });
    f.respond(() => ({ data: page([logged()]), error: null }));
    const observer = new query.InfiniteQueryObserver(f.client, f.options()),
      unsubscribe = observer.subscribe(() => {});
    t.after(unsubscribe);
    await tick();
    query.onlineManager.setOnline(false);
    const paused = observer.refetch().catch((e) => e);
    await tick();
    assert.equal(observer.getCurrentResult().fetchStatus, "paused");
    assert.ok(f.api.communityFeedBlocked(observer.getCurrentResult(), false));
    await f.api.clearCommunityFeedReads(f.client, A);
    await paused;
    assert.equal(observer.getCurrentResult().data, undefined);
    const fresh = deferred();
    f.respond(() => fresh.promise);
    query.onlineManager.setOnline(true);
    await tick();
    fresh.resolve(
      denial
        ? { data: null, error: { code: "42501" } }
        : { data: page([logged({ flame_count: 7 })]), error: null },
    );
    await tick();
    if (denial) {
      assert.equal(observer.getCurrentResult().data, undefined);
      assert.ok(f.api.communityFeedBlocked(observer.getCurrentResult(), true));
    } else assert.equal(observer.getCurrentResult().data.pages[0].events[0].flame_count, 7);
  });

for (const failure of ["PGRST202", "42501"])
  test(`mixed backend ${failure} clears both protected cache versions`, async (t) => {
    const f = fixture(t, true, true);
    await f.client.fetchInfiniteQuery(f.options());
    f.client.setQueryData(["community", A, "feed"], { pages: [page()], pageParams: [null] });
    f.respond(() => ({ data: null, error: { code: failure } }));
    await assert.rejects(f.client.fetchInfiniteQuery(f.options()));
    assert.equal(f.client.getQueryData(f.options().queryKey), undefined);
    assert.equal(f.client.getQueryData(["community", A, "feed"]), undefined);
  });
