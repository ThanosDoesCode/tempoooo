import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as query from "@tanstack/react-query";
import { parseRecognitionClaim, recognitionCodes } from "../src/lib/community-recognition-claim.ts";
import { presentationComponent } from "./presentation-component-fixture.mjs";
import { accountUI, deferred } from "./account-ui-fixture.mjs";
import { leaderboardFixture, A, B, C } from "./community-leaderboard-fixture.mjs";
const clean = (x) => JSON.parse(JSON.stringify(x));
const generic = { disclosure: "generic", copy: "Shared a fitness milestone" };
const post = {
  event_type: "recognition",
  id: C,
  actor_user_id: B,
  username: "friend",
  published_at: "2026-12-12T10:00:00.123456+00:00",
  flame_count: 0,
  has_flame: false,
  ...generic,
};
const page = (events = []) => ({ events, next_cursor: null });
const tick = async () => {
  for (let i = 0; i < 8; i++) await setImmediate();
};
function fixture(t, enabled = true, rides = false) {
  const f = leaderboardFixture(t),
    calls = [];
  let respond = (name) => ({
    data:
      name === "publish_community_recognition" || name === "withdraw_community_recognition"
        ? { event_id: C, state: "active" }
        : name === "list_my_community_recognition_status"
          ? recognitionCodes.map((code) => ({ code, state: "unshared" }))
          : name === "preview_community_recognition"
            ? { intent_id: C, expires_at: "2026-12-12T10:10:00Z", preview: generic }
            : page(),
    error: null,
  });
  const supabase = {
    rpc(name, args) {
      return {
        abortSignal(signal) {
          calls.push({ name, args: clean(args), signal });
          return Promise.resolve(respond(name, args));
        },
      };
    },
  };
  const modules = {
    "@tanstack/react-query": query,
    "@/integrations/supabase/client": { supabase },
    "./community-query": f.community,
    "./community-features": {
      communityFeedEnabled: true,
      communityRecognitionEnabled: enabled,
      communityRunRideEnabled: rides,
    },
    "./community-recognition-claim": { parseRecognitionClaim, recognitionCodes },
  };
  const feed = presentationComponent("src/lib/community-feed.ts", modules, {
    AbortController,
    Map,
    Set,
    WeakMap,
    Date,
    Intl,
  });
  const api = presentationComponent(
    "src/lib/community-recognition.ts",
    { ...modules, "./community-feed": feed },
    { AbortController, Intl },
  );
  return { ...f, feed, api, calls, respond: (fn) => (respond = fn) };
}
const dialog = Object.fromEntries(
  ["Dialog", "DialogContent", "DialogTitle", "DialogDescription"].map((n) => [n, n]),
);
test("recognition requires exact true beneath feed gate, independent of Run/Ride and leaderboard", () => {
  const js = ts.transpileModule(
    readFileSync("src/lib/community-features.ts", "utf8").replaceAll("import.meta.env", "env"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS } },
  ).outputText;
  for (const feed of ["true", "false"])
    for (const recognition of [undefined, "TRUE", "1", true, "true"])
      for (const rides of ["true", "false"]) {
        const ctx = {
          exports: {},
          env: {
            VITE_COMMUNITY_FEED_ENABLED: feed,
            VITE_COMMUNITY_RECOGNITION_ENABLED: recognition,
            VITE_COMMUNITY_RUN_RIDE_ENABLED: rides,
          },
        };
        vm.runInNewContext(js, ctx);
        assert.equal(
          ctx.exports.communityRecognitionEnabled,
          feed === "true" && recognition === "true",
        );
      }
});
test("disabled recognition makes no status, preview or mutation calls", async (t) => {
  const f = fixture(t, false);
  const options = f.api.recognitionStatusOptions(f.client, A, "running.first-steps", B);
  assert.equal(options.enabled, false);
  await assert.rejects(f.client.fetchQuery(options));
  await assert.rejects(
    f.api.previewCommunityRecognition(
      f.client,
      A,
      "running.first-steps",
      B,
      "generic",
      new AbortController().signal,
    ),
  );
  await assert.rejects(f.api.publishCommunityRecognition(f.client, A, C, C));
  await assert.rejects(f.api.withdrawCommunityRecognition(f.client, A, C, C));
  assert.equal(f.calls.length, 0);
});
test("generic v3 parser strips private selectors and never fabricates activity times", (t) => {
  const f = fixture(t);
  const parsed = f.feed.parseCommunityFeed(
    page([
      {
        ...post,
        code: "running.thousand-club",
        threshold: 1000,
        challenge_id: B,
        activity_date: "1900-01-01",
        notes: "PRIVATE",
      },
    ]),
    false,
    true,
  );
  assert.deepEqual(clean(parsed), page([post]));
  assert.equal("activity_date" in parsed.events[0], false);
  assert.throws(() => f.feed.parseCommunityFeed(page([post]), true, false));
});
test("named disclosures match catalogue; tampered name, threshold and scope reject", () => {
  const named = {
    disclosure: "named",
    code: "running.finding-pace",
    name: "Finding pace",
    category: "run",
    threshold: 25,
    unit: "km",
    scope: "Recorded in the selected current Challenge",
  };
  assert.deepEqual(clean(parseRecognitionClaim(named)), named);
  for (const change of [
    { name: "Private exercise" },
    { threshold: 26 },
    { category: "ride" },
    { scope: "Lifetime" },
    { code: "strength.first-rep" },
  ])
    assert.throws(() => parseRecognitionClaim({ ...named, ...change }));
});
test("v3 query key separates capabilities and sends filtering arguments with untouched cursor precision", async (t) => {
  const f = fixture(t, true, false);
  const opts = f.feed.communityFeedOptions(f.client, A);
  assert.deepEqual(clean(opts.queryKey), [
    "community",
    A,
    "feed",
    "v3",
    { runRide: false, recognition: true },
  ]);
  await f.client.fetchInfiniteQuery(opts);
  assert.deepEqual(f.calls[0].args, {
    _limit: 20,
    _include_run_ride: false,
    _include_recognition: true,
  });
  assert.equal(f.calls[0].name, "list_community_activity_events_v3");
});
test("authoritative publication plus refresh failure reports saved, never sends another mutation", async (t) => {
  const f = fixture(t);
  f.respond((name) =>
    name === "publish_community_recognition"
      ? { data: { event_id: C, state: "active" }, error: null }
      : { data: null, error: { code: "NETWORK" } },
  );
  const result = await f.api.publishCommunityRecognition(f.client, A, C, B);
  assert.equal(result.data.state, "active");
  assert.equal(result.refreshFailed, true);
  assert.equal(f.calls.filter((c) => c.name === "publish_community_recognition").length, 1);
  assert.deepEqual(f.calls[0].args, { _intent: C, _request: B });
});
test("failed publication retains no protected payload and does not report success", async (t) => {
  const f = fixture(t);
  f.respond(() => ({ data: null, error: { code: "22023" } }));
  await assert.rejects(f.api.publishCommunityRecognition(f.client, A, C, B));
  assert.equal(f.calls.length, 1);
  for (const q of f.client.getQueryCache().findAll({ queryKey: ["community", A, "feed"] }))
    assert.equal(q.state.data, undefined);
});
for (const type of ["switch", "relationship"])
  test(`${type} during publication or post-ack read cannot restore feed`, async (t) => {
    const f = fixture(t),
      wait = deferred();
    f.respond((name) =>
      name === "publish_community_recognition"
        ? { data: { event_id: C, state: "active" }, error: null }
        : wait.promise,
    );
    const result = f.api.publishCommunityRecognition(f.client, A, C, B);
    await tick();
    if (type === "switch") {
      f.switchUser(B);
      await f.client.resetQueries();
    } else await f.community.withCommunityLeaderboardChange(f.client, A, async () => {});
    wait.resolve({ data: page([post]), error: null });
    await assert.rejects(result);
    for (const q of f.client.getQueryCache().findAll({ queryKey: ["community", A, "feed"] }))
      assert.equal(q.state.data, undefined);
  });
test("share/withdraw and flames use the same account-wide mutation lock", async (t) => {
  const f = fixture(t),
    wait = deferred();
  f.respond(() => wait.promise);
  const share = f.api.publishCommunityRecognition(f.client, A, C, B);
  await tick();
  await assert.rejects(f.feed.setCommunityFlame(f.client, A, B, true), /wait/);
  await assert.rejects(f.api.withdrawCommunityRecognition(f.client, A, B, C), /wait/);
  wait.resolve({ data: null, error: { code: "NETWORK" } });
  await assert.rejects(share);
  assert.equal(f.calls.length, 1);
});
test("read begun during sharing is cancelled and cannot replace fresh acknowledgement state", async (t) => {
  const f = fixture(t),
    write = deferred(),
    old = deferred();
  let count = 0;
  f.respond((name) =>
    name === "publish_community_recognition"
      ? write.promise
      : ++count === 1
        ? old.promise
        : { data: page([{ ...post, flame_count: 7 }]), error: null },
  );
  const initial = f.client.fetchInfiniteQuery(f.feed.communityFeedOptions(f.client, A));
  initial.catch(() => {});
  await tick();
  const share = f.api.publishCommunityRecognition(f.client, A, C, B);
  await tick();
  await assert.rejects(f.client.fetchInfiniteQuery(f.feed.communityFeedOptions(f.client, A)));
  old.resolve({ data: page([post]), error: null });
  await initial.catch(() => {});
  write.resolve({ data: { event_id: C, state: "active" }, error: null });
  await share;
  assert.equal(
    f.client.getQueryData(f.feed.communityFeedVersionKey(A)).pages[0].events[0].flame_count,
    7,
  );
});
for (const width of [320, 375, 390, 430])
  test(`recognition cards preserve mobile safe DTO and 44px actions at ${width}px`, () => {
    const { CommunityActivityFeedPanel } = presentationComponent(
      "src/components/CommunityActivityFeed.tsx",
      {
        react: {},
        "@tanstack/react-query": {},
        "@/lib/auth": {},
        "@/lib/community-features": {},
        "@/lib/community-query": {},
        "@/lib/community-recognition": {},
        "@/components/ui/dialog": dialog,
        "@/lib/community-feed": {
          communityEventTitle: (e) => e.copy,
          communityEventMetrics: () => "",
          communityPublicationTime: () => "Just now",
        },
      },
    );
    // Inspect authored React structure; this is a layout contract, not physical viewport verification.
    const ui = accountUI(
      "src/components/CommunityActivityFeed.tsx",
      "CommunityActivityFeedPanel",
      {
        "@tanstack/react-query": {},
        "@/lib/auth": {},
        "@/lib/community-features": {},
        "@/lib/community-query": {},
        "@/lib/community-recognition": {},
        "@/components/ui/dialog": dialog,
        "@/lib/community-feed": {
          communityEventTitle: (e) => e.copy,
          communityEventMetrics: () => "",
          communityPublicationTime: () => "Just now",
        },
      },
      { events: [post], userId: B, onFlame() {}, onWithdraw() {}, onRetry() {}, onMore() {} },
    );
    assert.ok(CommunityActivityFeedPanel);
    assert.match(ui.text(), /Shared a fitness milestone/);
    assert.doesNotMatch(ui.text(), /2026-12-12|1900|undefined/);
    assert.equal(ui.find("time").length, 1);
    assert.ok(ui.find("button").every((b) => b.props.className.includes("min-h-11")));
  });

function shareUI({
  status = { state: "unshared" },
  client = new query.QueryClient(),
  statusFlags = {},
  clock = () => Date.now(),
  publish = async () => ({ data: { event_id: C, state: "active" }, refreshFailed: false }),
  preview = async () => ({ intent_id: C, expires_at: "2099-12-12T10:10:00Z", preview: generic }),
} = {}) {
  const calls = [];
  const api = {
    recognitionStatusOptions: () => ({ key: "status" }),
    recognitionRecoveryOptions: (user, ch, code) => ({
      key: "recovery",
      queryKey: ["community", user, "recognition-recovery", ch, code],
    }),
    saveRecognitionRecovery: (client, user, ch, code, value) =>
      client.setQueryData(["community", user, "recognition-recovery", ch, code], value),
    previewCommunityRecognition: async (...args) => {
      calls.push({ kind: "preview", args });
      return preview(...args);
    },
    publishCommunityRecognition: async (...args) => {
      calls.push({ kind: "publish", args });
      const result = await publish(...args);
      args[4]?.(result.data);
      return result;
    },
  };
  const ui = accountUI(
    "src/components/CommunityRecognitionShareDialog.tsx",
    "ShareAccount",
    {
      "@/lib/auth": {},
      "@/lib/community-features": {},
      "@/lib/community-recognition": api,
      "@/components/ui/dialog": dialog,
      "@/lib/community-query": { communityPrivacyOptions: () => ({ key: "privacy" }) },
      "@/lib/community-feed": { communityFeedMutationOptions: () => ({ key: "mutation" }) },
      "@tanstack/react-query": {
        onlineManager: query.onlineManager,
        useQueryClient: () => client,
        useQuery: (o) =>
          o.key === "status"
            ? {
                data: status,
                isPending: false,
                isError: false,
                isFetching: false,
                fetchStatus: "idle",
                refetch: async () => {},
                ...statusFlags,
              }
            : o.key === "recovery"
              ? { data: client.getQueryData(o.queryKey) ?? null }
              : { data: 0 },
      },
    },
    { user: A, challenge: B, code: "running.first-steps" },
    { AbortController, crypto: globalThis.crypto, Date: { now: clock, parse: Date.parse } },
  );
  return { ui, calls, client };
}
test("preview defaults generic; switching bundle requires another exact server preview", async () => {
  const { ui, calls } = shareUI({
    preview: async (...args) => ({
      intent_id: C,
      expires_at: "2099-12-12T10:10:00Z",
      preview:
        args[4] === "named"
          ? {
              disclosure: "named",
              code: "running.first-steps",
              name: "First steps",
              category: "run",
              threshold: 1,
              unit: "runs",
              scope: "Recorded in the selected current Challenge",
            }
          : generic,
    }),
  });
  ui.button("Share milestone").props.onClick();
  await ui.flush();
  assert.equal(calls[0].args[4], "generic");
  ui.button("Include milestone name").props.onClick();
  await ui.flush();
  assert.equal(calls[1].args[4], "named");
  assert.match(ui.text(), /name reveals the milestone threshold/);
  assert.equal(calls.filter((c) => c.kind === "publish").length, 0);
});
test("uncertain confirmation retains same request and prevents changing disclosure", async () => {
  let count = 0;
  const { ui, calls } = shareUI({
    publish: async () => {
      if (!count++) throw Error("NETWORK");
      return { data: { event_id: C, state: "active" }, refreshFailed: true };
    },
  });
  ui.button("Share milestone").props.onClick();
  await ui.flush();
  await ui.button("Confirm share").props.onClick();
  await ui.flush();
  assert.match(ui.text(), /Retry this same request/);
  assert.equal(
    ui.find("button").some((b) => b.props.children === "Include milestone name"),
    false,
  );
  await ui.button("Retry same sharing request").props.onClick();
  await ui.flush();
  const writes = calls.filter((c) => c.kind === "publish");
  assert.equal(writes.length, 2);
  assert.equal(writes[0].args[3], writes[1].args[3]);
  assert.equal(writes[0].args[2], writes[1].args[2]);
  assert.match(ui.text(), /Shared; activity could not be refreshed/);
});
test("already-shared and withdrawn are authoritative owner states without another creation call", () => {
  for (const state of ["active", "withdrawn", "retracted"]) {
    const { ui, calls } = shareUI({ status: { event_id: C, state } });
    assert.equal(
      ui.find("button").some((b) => b.props.children === "Share milestone"),
      false,
    );
    assert.equal(calls.length, 0);
  }
});

test("all milestone owner-status observers deduplicate one canonical bounded read", async (t) => {
  const f = fixture(t),
    wait = deferred();
  f.respond(() => wait.promise);
  const observers = recognitionCodes.map(
    (code) =>
      new query.QueryObserver(f.client, f.api.recognitionStatusOptions(f.client, A, code, B)),
  );
  const unsubs = observers.map((o) => o.subscribe(() => {}));
  t.after(() => unsubs.forEach((u) => u()));
  await tick();
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].name, "list_my_community_recognition_status");
  wait.resolve({
    data: recognitionCodes.map((code) => ({ code, state: "unshared" })),
    error: null,
  });
  await tick();
  assert.ok(observers.every((o) => o.getCurrentResult().data.state === "unshared"));
});

test("blocked disclosure selection cannot change a confirmable generic intent", async (t) => {
  const { ui, calls } = shareUI();
  ui.button("Share milestone").props.onClick();
  await ui.flush();
  query.onlineManager.setOnline(false);
  t.after(() => query.onlineManager.setOnline(true));
  const named = ui.button("Include milestone name");
  assert.equal(named.props.disabled, true);
  named.props.onClick();
  await ui.flush();
  assert.equal(calls.filter((c) => c.kind === "preview").length, 1);
  assert.equal(ui.button("Generic").props["aria-pressed"], true);
  assert.equal(ui.button("Confirm share").props.disabled, true);
  query.onlineManager.setOnline(true);
  await ui.flush();
  await ui.button("Confirm share").props.onClick();
  await ui.flush();
  assert.equal(calls.find((c) => c.kind === "publish").args[2], C);
});
test("disclosure changes immediately invalidate old intent; delayed/aborted responses never restore it", async () => {
  const first = deferred(),
    second = deferred();
  let count = 0;
  const { ui, calls } = shareUI({
    preview: () => (++count === 1 ? first.promise : second.promise),
  });
  ui.button("Share milestone").props.onClick();
  await ui.flush();
  ui.button("Include milestone name").props.onClick();
  await ui.flush();
  assert.equal(calls[0].args[5].aborted, true);
  assert.equal(ui.button("Confirm share").props.disabled, true);
  second.resolve({
    intent_id: B,
    expires_at: "2099-12-12T10:10:00Z",
    preview: {
      disclosure: "named",
      code: "running.first-steps",
      name: "First steps",
      category: "run",
      threshold: 1,
      unit: "runs",
      scope: "Recorded in the selected current Challenge",
    },
  });
  await ui.flush();
  first.resolve({ intent_id: C, expires_at: "2099-12-12T10:10:00Z", preview: generic });
  await ui.flush();
  await ui.button("Confirm share").props.onClick();
  await ui.flush();
  assert.equal(calls.find((c) => c.kind === "publish").args[2], B);
});
test("cancel/reopen is an independent generic action and rejects old late named preview", async () => {
  const delayed = deferred();
  let count = 0;
  const { ui, calls } = shareUI({
    preview: async (...args) => {
      if (++count === 2) return delayed.promise;
      return { intent_id: C, expires_at: "2099-12-12T10:10:00Z", preview: generic };
    },
  });
  ui.button("Share milestone").props.onClick();
  await ui.flush();
  ui.button("Include milestone name").props.onClick();
  await ui.flush();
  ui.button("Cancel").props.onClick();
  ui.button("Share milestone").props.onClick();
  await ui.flush();
  delayed.resolve({
    intent_id: B,
    expires_at: "2099-12-12T10:10:00Z",
    preview: {
      disclosure: "named",
      code: "running.first-steps",
      name: "First steps",
      category: "run",
      threshold: 1,
      unit: "runs",
      scope: "Recorded in the selected current Challenge",
    },
  });
  await ui.flush();
  assert.equal(calls.filter((c) => c.kind === "preview").at(-1).args[4], "generic");
  assert.equal(ui.button("Generic").props["aria-pressed"], true);
  await ui.button("Confirm share").props.onClick();
  await ui.flush();
  assert.equal(calls.find((c) => c.kind === "publish").args[2], C);
});
test("expired preview cannot initiate a write; an uncertain expired request survives unmount and retains tokens", async () => {
  let now = Date.parse("2026-12-12T10:00:00Z");
  const client = new query.QueryClient();
  const opts = {
    client,
    clock: () => now,
    preview: async () => ({ intent_id: C, expires_at: "2026-12-12T10:01:00Z", preview: generic }),
  };
  const expired = shareUI(opts);
  expired.ui.button("Share milestone").props.onClick();
  await expired.ui.flush();
  now += 120000;
  await expired.ui.button("Confirm share").props.onClick();
  await expired.ui.flush();
  assert.equal(
    expired.calls.some((c) => c.kind === "publish"),
    false,
  );
  now = Date.parse("2026-12-12T10:00:00Z");
  const original = shareUI({
    ...opts,
    publish: async () => {
      throw Error("NETWORK");
    },
  });
  original.ui.button("Share milestone").props.onClick();
  await original.ui.flush();
  await original.ui.button("Confirm share").props.onClick();
  await original.ui.flush();
  const token = original.calls.find((c) => c.kind === "publish").args[3];
  original.ui.dispose();
  now += 120000;
  const reopened = shareUI(opts);
  reopened.ui.button("Resolve previous sharing request").props.onClick();
  await reopened.ui.flush();
  assert.equal(reopened.calls.filter((c) => c.kind === "preview").length, 0);
  await reopened.ui.button("Retry same sharing request").props.onClick();
  await reopened.ui.flush();
  assert.equal(reopened.calls.find((c) => c.kind === "publish").args[3], token);
  client.clear();
});
test("named preview for another valid milestone is rejected before consent", async (t) => {
  const f = fixture(t);
  f.respond(() => ({
    data: {
      intent_id: C,
      expires_at: "2099-12-12T10:10:00Z",
      preview: {
        disclosure: "named",
        code: "running.finding-pace",
        name: "Finding pace",
        category: "run",
        threshold: 25,
        unit: "km",
        scope: "Recorded in the selected current Challenge",
      },
    },
    error: null,
  }));
  await assert.rejects(
    f.api.previewCommunityRecognition(
      f.client,
      A,
      "running.first-steps",
      B,
      "named",
      new AbortController().signal,
    ),
    /disclosure changed/,
  );
});
test("account reset clears navigation recovery; token never crosses to another account", async (t) => {
  const f = fixture(t),
    key = f.api.recognitionRecoveryOptions(A, B, "running.first-steps");
  await f.client.fetchQuery({ ...key, enabled: undefined }).catch(() => {});
  f.api.saveRecognitionRecovery(f.client, A, B, "running.first-steps", {
    intent_id: C,
    request_id: B,
  });
  assert.ok(f.client.getQueryData(key.queryKey));
  f.switchUser(B);
  const { resetUserScopedQueries } = await import("../src/lib/query-cancellation.ts");
  await resetUserScopedQueries(f.client);
  assert.equal(f.client.getQueryData(key.queryKey), undefined);
  assert.throws(() =>
    f.api.saveRecognitionRecovery(f.client, A, B, "running.first-steps", {
      intent_id: C,
      request_id: B,
    }),
  );
  assert.equal(
    f.client.getQueryData(f.api.recognitionRecoveryOptions(B, B, "running.first-steps").queryKey),
    undefined,
  );
});
for (const drop of ["ack", "feed", "status"])
  test(`acknowledged write releases account lock when ${drop} refresh goes offline`, async (t) => {
    const f = fixture(t),
      statusWait = deferred(),
      feedWait = deferred();
    query.onlineManager.setOnline(true);
    t.after(() => query.onlineManager.setOnline(true));
    let statusCount = 0;
    f.respond((name) => {
      if (name === "publish_community_recognition")
        return { data: { event_id: C, state: "active" }, error: null };
      if (name === "list_my_community_recognition_status") {
        statusCount++;
        return statusCount > 1 && drop === "feed"
          ? { data: recognitionCodes.map((code) => ({ code, state: "unshared" })), error: null }
          : statusWait.promise;
      }
      return drop === "status" ? { data: page(), error: null } : feedWait.promise;
    });
    const observer = new query.QueryObserver(
      f.client,
      f.api.recognitionStatusOptions(f.client, A, "running.first-steps", B),
    );
    const stop = observer.subscribe(() => {});
    t.after(stop);
    await tick();
    let ack = false;
    const result = f.api.publishCommunityRecognition(f.client, A, C, B, () => {
      ack = true;
      if (drop === "ack") query.onlineManager.setOnline(false);
    });
    await tick();
    if (drop !== "ack") query.onlineManager.setOnline(false);
    const saved = await result;
    assert.equal(ack, true);
    assert.equal(saved.data.state, "active");
    assert.equal(saved.refreshFailed, true);
    assert.equal(f.client.getQueryData(f.feed.communityFeedMutationOptions(A).queryKey), false);
    assert.equal(observer.getCurrentResult().data, undefined);
    statusWait.resolve({
      data: recognitionCodes.map((code) => ({ code, state: "unshared" })),
      error: null,
    });
    feedWait.resolve({ data: page([post]), error: null });
    await tick();
    assert.equal(observer.getCurrentResult().data, undefined);
    for (const q of f.client.getQueryCache().findAll({ queryKey: ["community", A, "feed"] }))
      assert.equal(q.state.data, undefined);
    assert.ok(statusCount >= 1);
  });
test("initial no-cache status response cannot supply acknowledged state after a successful publication", async (t) => {
  const f = fixture(t),
    old = deferred();
  let reads = 0;
  f.respond((name) =>
    name === "publish_community_recognition"
      ? { data: { event_id: C, state: "active" }, error: null }
      : name === "list_my_community_recognition_status"
        ? ++reads === 1
          ? old.promise
          : {
              data: recognitionCodes.map((code) =>
                code === "running.first-steps"
                  ? { code, event_id: C, state: "active" }
                  : { code, state: "unshared" },
              ),
              error: null,
            }
        : { data: page(), error: null },
  );
  const observer = new query.QueryObserver(
    f.client,
    f.api.recognitionStatusOptions(f.client, A, "running.first-steps", B),
  );
  const stop = observer.subscribe(() => {});
  t.after(stop);
  await tick();
  const saved = await f.api.publishCommunityRecognition(f.client, A, C, B);
  assert.equal(saved.refreshFailed, false);
  assert.equal(reads, 2);
  old.resolve({ data: recognitionCodes.map((code) => ({ code, state: "unshared" })), error: null });
  await tick();
  assert.equal(observer.getCurrentResult().data.state, "active");
});

test("cancelled owner-status retryer cannot strand navigation recovery behind an initial pending state", async () => {
  const client = new query.QueryClient(),
    token = B;
  client.setQueryData(["community", A, "recognition-recovery", B, "running.first-steps"], {
    intent_id: C,
    request_id: token,
  });
  const { ui, calls } = shareUI({ client, statusFlags: { isPending: true, isFetching: false } });
  const button = ui.button("Resolve previous sharing request");
  assert.equal(button.props.disabled, false);
  button.props.onClick();
  await ui.flush();
  await ui.button("Retry same sharing request").props.onClick();
  await ui.flush();
  assert.equal(calls.find((c) => c.kind === "publish").args[3], token);
  client.clear();
});
