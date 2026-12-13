import * as query from "@tanstack/react-query";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readRetryDelay, shouldRetryRead } from "../src/lib/network-errors.ts";
import { presentationComponent } from "./presentation-component-fixture.mjs";

export const A = "11111111-1111-4111-8111-111111111111";
export const B = "22222222-2222-4222-8222-222222222222";
export const C = "33333333-3333-4333-8333-333333333333";
export const row = (id, km = 0, rank = 1, position = 1) => ({
  user_id: id,
  username: "abcdefghijklmnopqrst",
  distance_km: km,
  rank,
  position,
});
export function page(owner = A, type = "run", timezone = "UTC", extra = {}) {
  return {
    activity_type: type,
    timezone,
    week_start: "2026-11-23",
    week_end: "2026-11-29",
    participants: 2,
    rows: [row(owner === B ? C : B, 7.25, 1, 1), row(owner, 6.99, 2, 2)],
    self: {
      ...row(owner, 6.99, 2, 2),
      distance_to_next_rank_km: 0.27,
      distance_to_break_tie_km: null,
    },
    next_cursor: null,
    ...extra,
  };
}

export function leaderboardFixture(t, { enabled = true, retryNetworkErrors = false } = {}) {
  const client = new query.QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  t?.after(() => client.clear());
  let userId = A;
  const calls = [];
  let respond = (call) => ({
    data: page(call.userId, call.args._activity_type, call.args._timezone),
    error: null,
  });
  const supabase = {
    rpc(name, args) {
      const request = (signal) => {
        const call = { name, args, signal, userId };
        calls.push(call);
        // Deliberately ignore abort at the transport level to exercise identity/revision guards.
        return Promise.resolve(respond(call));
      };
      return {
        abortSignal: request,
        then(resolve, reject) {
          return request().then(resolve, reject);
        },
      };
    },
  };
  const network = retryNetworkErrors
    ? { readRetryDelay, shouldRetryRead }
    : { readRetryDelay: () => 0, shouldRetryRead: () => false };
  const auth = presentationComponent("src/lib/auth.ts", {
    react: {},
    "@tanstack/react-query": query,
    "@/integrations/supabase/client": { supabase },
    "@/lib/browser-data": {},
    "@/lib/network-errors": network,
    "./in-app-back": { observeNavigationIdentity() {} },
  });
  auth.observeAuthIdentity(userId);
  const community = presentationComponent("src/lib/community-query.ts", {
    "@tanstack/react-query": query,
    "@/integrations/supabase/client": { supabase },
    "./network-errors": network,
    "./auth": auth,
  });
  const api = presentationComponent("src/lib/community-leaderboard.ts", {
    "@tanstack/react-query": query,
    "./auth": auth,
    "@/integrations/supabase/client": { supabase },
    "./community-features": { communityLeaderboardEnabled: enabled },
    "./community-query": community,
    "./network-errors": network,
  });
  return {
    api,
    community,
    auth,
    client,
    calls,
    options(type = "run", zone = "UTC", owner = userId, privacy = false) {
      return {
        ...api.communityLeaderboardOptions(client, owner, type, zone, privacy),
        gcTime: Infinity,
      };
    },
    respond(fn) {
      respond = fn;
    },
    switchUser(id) {
      userId = id;
      auth.observeAuthIdentity(id);
    },
  };
}

export const queryState = (data = page(), extra = {}) => ({
  data: { pages: [data], pageParams: [null] },
  isPending: false,
  isFetching: false,
  isFetchingNextPage: false,
  isError: false,
  error: null,
  hasNextPage: false,
  refetch: async () => {},
  fetchNextPage: async () => {},
  ...extra,
});
export function panelModules(api) {
  return {
    "@/lib/auth": {},
    "@tanstack/react-query": {},
    "@/lib/community-features": { communityLeaderboardEnabled: false },
    "@/lib/community-query": {},
    "@/lib/community-leaderboard": api,
  };
}
export function panelMarkup(props = {}) {
  const f = leaderboardFixture();
  const component = presentationComponent("src/components/CommunityLeaderboard.tsx", {
    ...panelModules(f.api),
    react: React,
  });
  const markup = renderToStaticMarkup(
    React.createElement(component.CommunityLeaderboardPanel, {
      userId: A,
      type: "run",
      timezone: "UTC",
      query: queryState(),
      onTypeChange() {},
      ...props,
    }),
  );
  f.client.clear();
  return markup;
}
