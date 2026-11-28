import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as query from "@tanstack/react-query";
import { resetUserScopedQueries, authenticatedUserChanged } from "../src/lib/query-cancellation.ts";
import { accountUI, deferred } from "./account-ui-fixture.mjs";
import {
  A,
  B,
  C,
  page,
  row,
  leaderboardFixture,
  panelModules,
  panelMarkup,
  queryState,
} from "./community-leaderboard-fixture.mjs";

const clean = (value) => JSON.parse(JSON.stringify(value));
const signal = () => new AbortController().signal;
async function until(check) {
  for (let i = 0; i < 80 && !check(); i++) await setImmediate();
  assert.ok(check(), "Expected observer state did not arrive");
}
const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("feature gate defaults off and only the exact explicit build-time true enables it", () => {
  const code = ts.transpileModule(
    read("src/lib/community-features.ts").replaceAll("import.meta.env", "env"),
    {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    },
  ).outputText;
  for (const value of [undefined, "false", "1", "TRUE", true, "true"]) {
    const context = { env: { VITE_COMMUNITY_LEADERBOARD_ENABLED: value }, exports: {} };
    vm.runInNewContext(code, context);
    assert.equal(context.exports.communityLeaderboardEnabled, value === "true");
  }
});
test("disabled feature mounts no query observer and manual fetch cannot call the unavailable backend", async (t) => {
  const f = leaderboardFixture(t, { enabled: false });
  assert.equal(f.options().enabled, false);
  await assert.rejects(f.client.fetchInfiniteQuery(f.options()), /not available yet/);
  assert.equal(f.calls.length, 0);
  const ui = accountUI("src/components/CommunityLeaderboard.tsx", "CommunityLeaderboard", {
    ...panelModules(f.api),
    "@tanstack/react-query": {
      useInfiniteQuery() {
        throw new Error("unexpected observer");
      },
    },
  });
  assert.match(ui.text(), /coming soon/);
  assert.equal(ui.find("button").length, 0);
});
test("query keys isolate account, Run/Ride and canonical timezone; only reviewed RPC args are sent", async (t) => {
  const f = leaderboardFixture(t);
  assert.deepEqual(clean(f.options().queryKey), ["community", A, "leaderboard", "run", "UTC"]);
  assert.notDeepEqual(clean(f.options().queryKey), clean(f.options("ride").queryKey));
  assert.notDeepEqual(clean(f.options().queryKey), clean(f.options("run", "UTC", B).queryKey));
  assert.notDeepEqual(
    clean(f.options().queryKey),
    clean(f.options("run", "Europe/Stockholm").queryKey),
  );
  await f.client.fetchInfiniteQuery(f.options());
  await f.client.fetchInfiniteQuery(f.options("ride"));
  assert.equal(f.calls.length, 2);
  assert.deepEqual(
    f.calls.map((c) => clean(c.args)),
    [
      { _activity_type: "run", _timezone: "UTC", _limit: 20 },
      { _activity_type: "ride", _timezone: "UTC", _limit: 20 },
    ],
  );
  assert.ok(f.calls.every((c) => c.name === "community_weekly_leaderboard" && c.signal));
});
test("invalid or missing timezone disables and rejects a fetch without guessing UTC", async (t) => {
  const f = leaderboardFixture(t);
  assert.equal(f.api.communityTimezone("invalid/timezone"), null);
  assert.equal(f.options("run", null).enabled, false);
  assert.equal(f.options("run", "invalid/timezone").enabled, false);
  await assert.rejects(
    f.client.fetchInfiniteQuery(f.options("run", null)),
    /valid account and timezone/,
  );
  assert.equal(f.calls.length, 0);
  assert.equal(f.api.communityTimezone("Europe/Stockholm"), "Europe/Stockholm");
});
test("parser preserves server ranks, zero distances, decimal distances and own off-page summary", (t) => {
  const f = leaderboardFixture(t);
  const value = page(A, "run", "UTC", {
    rows: [row(B, 7.25, 1, 1), row(C, 7.25, 1, 2)],
    participants: 99,
    self: { ...row(A, 0, 99, 99), distance_to_next_rank_km: 7.26, distance_to_break_tie_km: null },
  });
  const parsed = f.api.parseCommunityLeaderboard(value, A, "run", "UTC");
  assert.deepEqual(clean(parsed), value);
  assert.equal(f.api.communityKm(0), "0");
  assert.equal(f.api.communityKm(7.25), "7.25");
  assert.equal(f.api.communityKm(0.01), "0.01");
});
test("malformed data, wrong account/mode/week and null payload fail instead of becoming empty rankings", (t) => {
  const f = leaderboardFixture(t);
  for (const value of [
    null,
    {},
    page(B),
    page(A, "ride"),
    page(A, "run", "Europe/Stockholm"),
    page(A, "run", "UTC", { week_start: "2026-11-24" }),
    page(A, "run", "UTC", { rows: [row(B, NaN)] }),
    page(A, "run", "UTC", { self: { ...page().self, distance_to_next_rank_km: 0 } }),
    page(A, "run", "UTC", { rows: Array.from({ length: 21 }, () => row(B)) }),
  ])
    assert.throws(() => f.api.parseCommunityLeaderboard(value, A, "run", "UTC"), /Invalid/);
});
test("missing RPC is an unavailable state without retries or fabricated rankings; network errors stay errors", async (t) => {
  const f = leaderboardFixture(t);
  for (const code of ["PGRST202", "42883"]) {
    f.respond(() => ({ data: null, error: { code } }));
    await assert.rejects(f.client.fetchInfiniteQuery(f.options()), (error) => {
      assert.equal(error.name, "CommunityLeaderboardUnavailable");
      assert.equal(f.options().retry(0, error), false);
      return true;
    });
  }
  f.respond(() => ({ data: null, error: new Error("network failed") }));
  await assert.rejects(f.client.fetchInfiniteQuery(f.options()), /network failed/);
  assert.equal(f.client.getQueryData(f.options().queryKey), undefined);
});
test("pagination sends exact server cursor and deduplicates overlapping live rows without recomputing rank", async (t) => {
  const f = leaderboardFixture(t);
  const first = page(A, "run", "UTC", {
    rows: [row(B, 7.25)],
    next_cursor: { user_id: B, distance_km: 7.25 },
  });
  f.respond((call) => ({ data: call.args._after_user ? page(A) : first, error: null }));
  const observer = new query.InfiniteQueryObserver(f.client, f.options());
  const stop = observer.subscribe(() => {});
  t.after(stop);
  await until(() => observer.getCurrentResult().isSuccess);
  await observer.fetchNextPage();
  assert.deepEqual(clean(f.calls[1].args), {
    _activity_type: "run",
    _timezone: "UTC",
    _limit: 20,
    _after_user: B,
    _after_distance: 7.25,
  });
  const rows = f.api.communityRankRows(observer.getCurrentResult().data.pages);
  assert.deepEqual(
    rows.map((r) => r.user_id),
    [B, A],
  );
  assert.equal(rows[0].rank, 1);
  assert.equal(observer.getCurrentResult().hasNextPage, false);
  assert.equal(f.options().getNextPageParam(first, [first], first.next_cursor), undefined);
});
test("week rollover between pages fails closed rather than mixing different weeks", (t) => {
  const f = leaderboardFixture(t);
  assert.throws(
    () =>
      f.options().select({
        pages: [page(), page(A, "run", "UTC", { week_start: "2026-11-30" })],
        pageParams: [null, {}],
      }),
    /week changed/,
  );
});
test("late response cannot pass identity guard even if transport ignores cancellation", async (t) => {
  const f = leaderboardFixture(t);
  const pending = deferred();
  f.respond(() => pending.promise);
  const request = f.options().queryFn({ signal: signal(), pageParam: null });
  f.switchUser(B);
  pending.resolve({ data: page(A), error: null });
  await assert.rejects(request, query.isCancelledError);
});
test("account cleanup clears Community entries, active old observers cannot refetch as the next account", async (t) => {
  const f = leaderboardFixture(t);
  const observer = new query.InfiniteQueryObserver(f.client, f.options());
  const stop = observer.subscribe(() => {});
  t.after(stop);
  await until(() => observer.getCurrentResult().isSuccess);
  f.client.setQueryData(["community", A, "profile", B], { private: "old account" });
  f.client.setQueryData(["public-unrelated"], "keep");
  f.switchUser(B);
  await resetUserScopedQueries(f.client);
  assert.equal(observer.getCurrentResult().data, undefined);
  assert.equal(f.client.getQueryData(["community", A, "profile", B]), undefined);
  assert.equal(f.calls.length, 1, "old A observer must not send a request as B");
  observer.setOptions(f.options());
  await until(() => observer.getCurrentResult().data?.pages[0].self.user_id === B);
  assert.equal(f.client.getQueryData(["public-unrelated"]), "keep");
  assert.ok(f.calls.every((call) => call.userId === A || call.userId === B));
});
test("in-flight account A response cannot repopulate caches after logout/switch", async (t) => {
  const f = leaderboardFixture(t);
  const held = deferred();
  f.respond(() => held.promise);
  const options = f.options();
  const request = f.client.fetchInfiniteQuery(options).catch((e) => e);
  f.switchUser(B);
  await resetUserScopedQueries(f.client);
  held.resolve({ data: page(A), error: null });
  assert.ok(query.isCancelledError(await request));
  await setImmediate();
  assert.equal(f.client.getQueryData(options.queryKey), undefined);
});
test("same-account token refresh keeps valid pending responses and cached results", async (t) => {
  const f = leaderboardFixture(t);
  const held = deferred();
  f.respond(() => held.promise);
  const request = f.client.fetchInfiniteQuery(f.options());
  f.switchUser(A);
  assert.equal(authenticatedUserChanged(A, A), false);
  held.resolve({ data: page(), error: null });
  assert.equal((await request).pages[0].self.user_id, A);
});
test("Community management reads also reject late prior-account responses", async (t) => {
  const f = leaderboardFixture(t);
  for (const create of [
    () => f.community.communityCountOptions(A),
    () => f.community.communitySearchOptions(A, "friend"),
    () => f.community.communityProfileOptions(A, B),
    () => f.community.communityListOptions(A, "friends"),
  ]) {
    f.switchUser(A);
    const held = deferred();
    f.respond(() => held.promise);
    const request = create().queryFn({ signal: signal(), pageParam: undefined });
    f.switchUser(B);
    held.resolve({ data: [], error: null });
    await assert.rejects(request, query.isCancelledError);
  }
});
for (const outcome of ["success", "network failure"]) {
  test(`relationship ${outcome} clears protected cache and active observers; failed refresh never restores revoked data`, async (t) => {
    const f = leaderboardFixture(t);
    const observer = new query.InfiniteQueryObserver(f.client, f.options());
    const stop = observer.subscribe(() => {});
    t.after(stop);
    await until(() => observer.getCurrentResult().isSuccess);
    f.client.setQueryData(f.options("ride").queryKey, {
      pages: [page(A, "ride")],
      pageParams: [null],
    });
    f.client.setQueryData(["community", B, "leaderboard", "run", "UTC"], "other account");
    const held = deferred();
    const operation = f.community
      .withCommunityLeaderboardChange(f.client, A, async () => {
        await held.promise;
        if (outcome === "network failure") throw new Error("response lost");
      })
      .catch((error) => error);
    assert.equal(f.client.getQueryData(f.options().queryKey), undefined);
    assert.equal(observer.getCurrentResult().data, undefined);
    assert.equal(f.client.getQueryData(f.options("ride").queryKey), undefined);
    await assert.rejects(
      f.options().queryFn({ signal: signal(), pageParam: null }),
      query.isCancelledError,
    );
    assert.equal(f.calls.length, 1, "no read during the pending mutation");
    f.respond(() => ({ data: null, error: new Error("revalidation failed") }));
    held.resolve();
    await operation;
    await until(() => observer.getCurrentResult().isError);
    assert.equal(observer.getCurrentResult().data, undefined);
    assert.equal(
      f.client.getQueryData(["community", B, "leaderboard", "run", "UTC"]),
      "other account",
    );
  });
}
test("a late pre-removal page is rejected by the relationship revision, not just abort support", async (t) => {
  const f = leaderboardFixture(t);
  const held = deferred();
  f.respond(() => held.promise);
  const readRequest = f.options().queryFn({ signal: signal(), pageParam: null });
  await f.community.withCommunityLeaderboardChange(f.client, A, async () => {});
  held.resolve({ data: page(), error: null });
  await assert.rejects(readRequest, query.isCancelledError);
});
test("privacy counter re-enables an active observer only after the final overlapping action and reads fresh rankings once", async (t) => {
  const f = leaderboardFixture(t);
  const observer = new query.InfiniteQueryObserver(f.client, f.options());
  const stop = observer.subscribe(() => {});
  t.after(stop);
  await until(() => observer.getCurrentResult().isSuccess);
  const privacy = new query.QueryObserver(f.client, f.community.communityPrivacyOptions(A));
  const stopPrivacy = privacy.subscribe((state) =>
    observer.setOptions(f.options("run", "UTC", A, state.data > 0)),
  );
  t.after(stopPrivacy);
  const one = deferred(),
    two = deferred();
  const first = f.community.withCommunityLeaderboardChange(f.client, A, () => one.promise);
  const second = f.community.withCommunityLeaderboardChange(f.client, A, () => two.promise);
  assert.equal(f.client.getQueryData(privacy.options.queryKey), 2);
  assert.equal(observer.getCurrentResult().data, undefined);
  f.respond(() => ({
    data: page(A, "run", "UTC", {
      participants: 1,
      rows: [row(A)],
      self: { ...row(A), distance_to_next_rank_km: null, distance_to_break_tie_km: null },
    }),
    error: null,
  }));
  one.resolve();
  await first;
  assert.equal(f.client.getQueryData(privacy.options.queryKey), 1);
  assert.equal(f.calls.length, 1);
  two.resolve();
  await second;
  await until(() => observer.getCurrentResult().isSuccess);
  assert.equal(f.client.getQueryData(privacy.options.queryKey), 0);
  assert.equal(f.calls.length, 2);
  assert.deepEqual(
    observer.getCurrentResult().data.pages[0].rows.map((r) => r.user_id),
    [A],
  );
});
test("account change during privacy clearing cannot run a stale relationship mutation as the next user", async (t) => {
  const f = leaderboardFixture(t);
  let mutated = false;
  const action = f.community.withCommunityLeaderboardChange(f.client, A, async () => {
    mutated = true;
  });
  f.switchUser(B);
  await assert.rejects(action, query.isCancelledError);
  assert.equal(mutated, false);
});

function panel(t, overrides = {}) {
  const f = leaderboardFixture(t);
  const props = {
    userId: A,
    type: "run",
    timezone: "UTC",
    query: queryState(),
    onTypeChange() {},
    ...(typeof overrides === "function" ? overrides(f) : overrides),
  };
  const ui = accountUI(
    "src/components/CommunityLeaderboard.tsx",
    "CommunityLeaderboardPanel",
    panelModules(f.api),
    props,
  );
  return { f, props, ui };
}
test("Run/Ride control is accessible and preserves real server values on switching", (t) => {
  const { props, ui } = panel(t);
  props.onTypeChange = (type) => {
    props.type = type;
    props.query = queryState(page(A, type));
  };
  assert.equal(ui.button("Run").props["aria-pressed"], true);
  ui.button("Ride").props.onClick();
  assert.equal(ui.button("Ride").props["aria-pressed"], true);
  assert.equal(ui.button("Run").props["aria-pressed"], false);
  assert.ok(ui.find("ol").some((n) => n.props["aria-label"] === "Cycling rankings"));
  assert.match(ui.text(), /7.25/);
});
test("own row is highlighted and own off-page rank is not fabricated from page position", (t) => {
  const { ui } = panel(t);
  assert.equal(ui.find("li").filter((n) => n.props["data-current-user"]).length, 1);
  const f = panel(t, {
    query: queryState(
      page(A, "run", "UTC", {
        rows: [row(B, 50, 1, 1)],
        participants: 99,
        self: {
          ...row(A, 0, 99, 99),
          distance_to_next_rank_km: 50.01,
          distance_to_break_tie_km: null,
        },
      }),
    ),
  });
  assert.match(f.ui.text(), /Your rank #99/);
  assert.match(f.ui.text(), /50.01 km to pass/);
});
test("ties, joint first and zero-distance participants are explained using server-provided metrics", (t) => {
  const { ui } = panel(t, {
    query: queryState(
      page(A, "run", "UTC", {
        rows: [row(A), row(B, 0, 1, 2)],
        self: { ...row(A), distance_to_next_rank_km: null, distance_to_break_tie_km: 0.01 },
      }),
    ),
  });
  assert.match(ui.text(), /Tied at #1/);
  assert.match(ui.text(), /0.01 km to break the tie/);
  assert.doesNotMatch(ui.text(), /in first place|to pass the next/);
  assert.match(ui.text(), /Equal distances share a rank/);
});
test("empty, loading, disabled-timezone, missing backend and network errors never masquerade as rankings", (t) => {
  assert.match(
    panel(t, {
      query: queryState(page(A, "run", "UTC", { participants: 0, rows: [], self: null })),
    }).ui.text(),
    /No rankings yet/,
  );
  for (const state of [
    { query: queryState(page(), { isPending: true, isFetching: true }) },
    { query: queryState(page(), { isFetching: true }) },
    { privacyPending: true },
    { timezone: null },
    { query: queryState(page(), { isError: true, error: new Error("network failure") }) },
  ])
    assert.equal(panel(t, state).ui.find("li").length, 0);
  const unavailable = panel(t, (f) => ({
    query: queryState(page(), {
      isError: true,
      error: new f.api.CommunityLeaderboardUnavailable(),
    }),
  })).ui;
  assert.match(unavailable.text(), /not available yet/);
  assert.equal(unavailable.find("li").length, 0);
});
test("load-more and refresh controls call existing query operations once", (t) => {
  let pages = 0,
    refreshes = 0;
  const { ui } = panel(t, {
    query: queryState(page(), {
      hasNextPage: true,
      fetchNextPage: () => pages++,
      refetch: () => refreshes++,
    }),
  });
  ui.button("Load more rankings").props.onClick();
  ui.button("Refresh rankings").props.onClick();
  assert.equal(pages, 1);
  assert.equal(refreshes, 1);
});
for (const width of [320, 375, 390, 430]) {
  test(`${width}px presentation keeps flexible usernames, two-decimal values and 44px controls`, () => {
    const markup = panelMarkup();
    assert.match(markup, /grid-cols-\[2rem_minmax\(0,1fr\)_auto\]/);
    assert.match(markup, /break-all/);
    assert.match(markup, /min-h-11/);
    assert.match(markup, /flex-wrap/);
    assert.match(markup, /7.25/);
    assert.doesNotMatch(markup, /min-w-\[|animate-|overflow-x-auto/);
  });
}
test("Community mounts leaderboard only in the Friends non-search area; management and Plans remain intact", () => {
  const source = read("src/components/Community.tsx");
  assert.match(source, /<CommunityLeaderboard \/>[\s\S]*<CommunityListSection kind="incoming"/);
  assert.match(source, /<CommunityPlansPlaceholder \/>/);
  assert.match(source, /withCommunityLeaderboardChange\(client, actor/);
  assert.doesNotMatch(
    read("src/lib/community-leaderboard.ts"),
    /\.from\(|equivalent_km|challenge_activity_summary/,
  );
});
