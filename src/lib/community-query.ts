import {
  CancelledError,
  infiniteQueryOptions,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { readRetryDelay, shouldRetryRead } from "./network-errors";
import { assertCurrentAuthIdentity, captureAuthIdentity } from "./auth";
import { captureSourceScope } from "./source-sync.ts";
import { refreshAcknowledgedNotifications } from "./account-notification-sync.ts";

export type CommunityPerson = {
  user_id: string;
  username: string;
  relationship_state: "none" | "outgoing_pending" | "incoming_pending" | "friends";
  /** Current request lifecycle, never a client-supplied actor identity. */
  request_id: string | null;
};
export type CommunityPeoplePage = { people: CommunityPerson[]; next_cursor: string | null };
export type CommunityList = "incoming" | "outgoing" | "friends" | "blocked";
export type CommunityAction =
  "send" | "accept" | "decline" | "cancel" | "remove" | "block" | "unblock";
export const communityKey = (userId: string | undefined) => ["community", userId] as const;
export const communityFeedKey = (userId: string | undefined) =>
  [...communityKey(userId), "feed"] as const;
export const communityRecognitionStatusKey = (userId: string) =>
  [...communityKey(userId), "recognition-status"] as const;
export const communityLeaderboardKey = (userId: string | undefined) =>
  [...communityKey(userId), "leaderboard"] as const;
const privacyKey = (userId: string | undefined) => [...communityKey(userId), "privacy-pending"];
const revisions = new WeakMap<QueryClient, Map<string, number>>();

/** Also protects old active observers when account cleanup starts refetching them. */
export function communityReadGuard(userId: string | undefined, signal: AbortSignal) {
  const revision = captureAuthIdentity();
  const check = () => assertCurrentAuthIdentity(revision, signal, userId ?? null);
  check();
  return check;
}

export const communityPrivacyOptions = (userId: string | undefined) =>
  queryOptions({
    queryKey: privacyKey(userId),
    enabled: false,
    initialData: 0,
    queryFn: () => 0,
  });

export function communityLeaderboardGuard(
  client: QueryClient,
  userId: string | undefined,
  signal: AbortSignal,
) {
  const checkIdentity = communityReadGuard(userId, signal);
  const revision = revisions.get(client)?.get(userId ?? "") ?? 0;
  const check = () => {
    checkIdentity();
    if (
      (client.getQueryData<number>(privacyKey(userId)) ?? 0) > 0 ||
      revision !== (revisions.get(client)?.get(userId ?? "") ?? 0)
    )
      throw new CancelledError();
  };
  check();
  return check;
}

export async function clearCommunityLeaderboard(client: QueryClient, userId: string) {
  let accounts = revisions.get(client);
  if (!accounts) revisions.set(client, (accounts = new Map()));
  accounts.set(userId, (accounts.get(userId) ?? 0) + 1);
  const filters = {
    predicate: (query: { queryKey: readonly unknown[] }) =>
      query.queryKey[0] === "community" &&
      query.queryKey[1] === userId &&
      ["leaderboard", "feed", "recognition-status"].includes(String(query.queryKey[2])),
  };
  const cancelled = client.cancelQueries(filters, { silent: true });
  // removeQueries alone can leave active observers holding their previous data.
  // reset() clears those observers without starting a read during the relationship mutation.
  for (const query of client.getQueryCache().findAll(filters)) query.reset();
  await cancelled;
}

export async function withCommunityLeaderboardChange<T>(
  client: QueryClient,
  userId: string,
  change: (checkIdentity: () => void) => Promise<T>,
): Promise<T> {
  const identity = captureAuthIdentity();
  const checkIdentity = () => assertCurrentAuthIdentity(identity, undefined, userId);
  checkIdentity();
  client.setQueryData<number>(privacyKey(userId), (count = 0) => count + 1);
  try {
    await clearCommunityLeaderboard(client, userId);
    checkIdentity();
    const result = await change(checkIdentity);
    checkIdentity();
    return result;
  } finally {
    // Clear again even on timeout, within the visit that owns the pending counter.
    if (identity === captureAuthIdentity()) {
      await clearCommunityLeaderboard(client, userId);
      if (identity === captureAuthIdentity()) {
        client.setQueryData<number>(privacyKey(userId), (count = 0) => Math.max(0, count - 1));
        await Promise.all([
          client.invalidateQueries({ queryKey: communityLeaderboardKey(userId) }),
          client.invalidateQueries({ queryKey: communityFeedKey(userId) }),
          client.invalidateQueries({ queryKey: communityRecognitionStatusKey(userId) }),
        ]);
      }
    }
  }
}
const readPolicy = { staleTime: 30_000, retry: shouldRetryRead, retryDelay: readRetryDelay };
export const normalizePeopleSearch = (query: string) =>
  query.trim().toLowerCase().replace(/^@/, "");
export const validPeopleSearch = (query: string) => /^[a-z0-9_]{2,20}$/.test(query);
export const communityBadgeLabel = (count: number) => (count > 9 ? "9+" : String(count));

export const communityCountOptions = (userId: string | undefined, enabled = true) =>
  queryOptions({
    queryKey: [...communityKey(userId), "incoming-count"],
    enabled: !!userId && enabled,
    ...readPolicy,
    queryFn: async ({ signal }) => {
      const check = communityReadGuard(userId, signal);
      const { data, error } = await supabase.rpc("community_incoming_count").abortSignal(signal);
      check();
      if (error) throw error;
      return data ?? 0;
    },
  });
export const useCommunityCount = (userId: string | undefined, enabled = true) =>
  useQuery(communityCountOptions(userId, enabled));

export const communitySearchOptions = (userId: string | undefined, input: string) => {
  const query = normalizePeopleSearch(input);
  return queryOptions({
    queryKey: [...communityKey(userId), "search", query],
    enabled: !!userId && validPeopleSearch(query),
    ...readPolicy,
    queryFn: async ({ signal }): Promise<CommunityPerson[]> => {
      const check = communityReadGuard(userId, signal);
      const { data, error } = await supabase
        .rpc("search_community_people", { _query: query })
        .abortSignal(signal);
      check();
      if (error) throw error;
      return (data ?? []) as CommunityPerson[];
    },
  });
};
export const communityProfileOptions = (userId: string | undefined, other: string) =>
  queryOptions({
    queryKey: [...communityKey(userId), "profile", other],
    enabled: !!userId,
    ...readPolicy,
    queryFn: async ({ signal }): Promise<CommunityPerson | null> => {
      const check = communityReadGuard(userId, signal);
      const { data, error } = await supabase
        .rpc("get_community_profile", { _user: other })
        .abortSignal(signal);
      check();
      if (error) throw error;
      return (data?.[0] ?? null) as CommunityPerson | null;
    },
  });
export const communityListOptions = (userId: string | undefined, kind: CommunityList) =>
  infiniteQueryOptions({
    queryKey: [...communityKey(userId), "list", kind],
    enabled: !!userId,
    ...readPolicy,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }): Promise<CommunityPeoplePage> => {
      const check = communityReadGuard(userId, signal);
      const { data, error } = await supabase
        .rpc("list_community_people", {
          _kind: kind,
          ...(pageParam ? { _after: pageParam } : {}),
        })
        .abortSignal(signal);
      check();
      if (error) throw error;
      return data as unknown as CommunityPeoplePage;
    },
    getNextPageParam: (lastPage: CommunityPeoplePage, _pages, lastCursor) => {
      const next = lastPage.next_cursor;
      return next && next !== lastCursor ? next : undefined;
    },
  });
/** Overlapping refreshes/pages may share a row, but the UI must never render it twice. */
export function communityPeople(pages: CommunityPeoplePage[] | undefined) {
  return [
    ...new Map(
      (pages ?? []).flatMap((page) => page.people).map((person) => [person.user_id, person]),
    ).values(),
  ];
}
const actionRPCs = {
  send: "send_community_friend_request",
  accept: "accept_community_friend_request",
  decline: "decline_community_friend_request",
  cancel: "cancel_community_friend_request",
  remove: "remove_community_friend",
} as const;
export async function changeCommunityRelationship(
  action: CommunityAction,
  person: CommunityPerson,
  requestId?: string,
) {
  if (action === "block" || action === "unblock") {
    const { error } = await supabase.rpc(
      action === "block" ? "block_community_user" : "unblock_community_user",
      { _user: person.user_id },
    );
    if (error) throw error;
    return;
  }
  const token = action === "send" ? requestId : person.request_id;
  if (!token) throw new Error("Request changed. Refresh and try again.");
  const { error } = await supabase.rpc(actionRPCs[action], {
    _user: person.user_id,
    _request_id: token,
  });
  if (error) throw error;
}
export async function refreshCommunity(client: QueryClient, userId: string) {
  // Keep relationship state and the same account's inbox/read state in sync.
  await Promise.all([
    client.invalidateQueries({ queryKey: communityKey(userId) }),
    // The same successful transaction can create or resolve in-app friend events.
    refreshAcknowledgedNotifications(client, captureSourceScope(client, userId)),
  ]);
}
