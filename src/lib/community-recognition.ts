import { queryOptions, onlineManager, type QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { communityRecognitionEnabled } from "./community-features";
import {
  communityKey,
  communityLeaderboardGuard,
  communityRecognitionStatusKey,
} from "./community-query";
import { changeCommunityFeed, communityFeedReadGuard } from "./community-feed";
import {
  parseRecognitionClaim,
  recognitionCodes,
  type RecognitionClaim,
} from "./community-recognition-claim";
export type RecognitionOutcome = { state: "active" | "withdrawn" | "retracted"; event_id: string };
export type RecognitionStatus = RecognitionOutcome | { state: "unshared" };
export type RecognitionPreview = {
  intent_id: string;
  expires_at: string;
  preview: RecognitionClaim;
};
const rpc = supabase.rpc.bind(supabase) as unknown as (
  name: string,
  args: Record<string, unknown>,
) => {
  abortSignal(signal: AbortSignal): PromiseLike<{ data: unknown; error: unknown }>;
};
const object = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const uuid = (v: unknown): v is string =>
  typeof v === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
function available() {
  if (!communityRecognitionEnabled) throw new Error("Recognition sharing is not available.");
}
function outcome(value: unknown): RecognitionOutcome {
  const d = object(value);
  if (!uuid(d["event_id"]) || !["active", "withdrawn", "retracted"].includes(String(d["state"])))
    throw new Error("Could not verify sharing status.");
  return { event_id: d["event_id"], state: d["state"] as RecognitionOutcome["state"] };
}
const statusKey = communityRecognitionStatusKey;
export const recognitionStatusOptions = (
  client: QueryClient,
  user: string,
  code: string,
  challenge: string,
) =>
  queryOptions({
    queryKey: [...statusKey(user), challenge],
    enabled: communityRecognitionEnabled,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    select: (states: Record<string, RecognitionStatus>) => {
      const state = states[code];
      if (!state) throw new Error("Unsupported recognition.");
      return state;
    },
    queryFn: async ({ signal }): Promise<Record<string, RecognitionStatus>> => {
      available();
      const check = communityFeedReadGuard(client, user, signal);
      check();
      const { data, error } = await rpc("list_my_community_recognition_status", {
        _challenge: challenge,
      }).abortSignal(signal);
      check();
      if (error) throw error;
      if (!Array.isArray(data) || data.length !== recognitionCodes.length)
        throw new Error("Could not verify sharing status.");
      const states: Record<string, RecognitionStatus> = {};
      for (const row of data) {
        const r = object(row);
        if (
          typeof r["code"] !== "string" ||
          !recognitionCodes.includes(r["code"]) ||
          states[r["code"]]
        )
          throw new Error("Could not verify sharing status.");
        states[r["code"]] = r["state"] === "unshared" ? { state: "unshared" } : outcome(r);
      }
      return states;
    },
  });
export async function previewCommunityRecognition(
  client: QueryClient,
  user: string,
  code: string,
  challenge: string,
  disclosure: "generic" | "named",
  signal: AbortSignal,
): Promise<RecognitionPreview> {
  available();
  if (!onlineManager.isOnline()) throw new Error("Reconnect before preparing a preview.");
  const check = communityLeaderboardGuard(client, user, signal);
  check();
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // The server independently validates IANA names and derives the current local day.
  const { data, error } = await rpc("preview_community_recognition", {
    _code: code,
    _challenge: challenge,
    _timezone: timezone,
    _disclosure: disclosure,
  }).abortSignal(signal);
  check();
  if (error) throw error;
  const d = object(data);
  if (
    !uuid(d["intent_id"]) ||
    typeof d["expires_at"] !== "string" ||
    !Number.isFinite(Date.parse(d["expires_at"]))
  )
    throw new Error("Could not verify preview.");
  const preview = parseRecognitionClaim(object(d["preview"]));
  if (
    preview.disclosure !== disclosure ||
    (preview.disclosure === "named" && preview.code !== code)
  )
    throw new Error("Preview disclosure changed.");
  return { intent_id: d["intent_id"], expires_at: d["expires_at"], preview };
}
export async function publishCommunityRecognition(
  client: QueryClient,
  user: string,
  intent: string,
  request: string,
  onAcknowledged?: (data: RecognitionOutcome) => void,
) {
  available();
  const result = await changeCommunityFeed(
    client,
    user,
    `recognition:${intent}`,
    async (signal, check) => {
      const { data, error } = await rpc("publish_community_recognition", {
        _intent: intent,
        _request: request,
      }).abortSignal(signal);
      check();
      if (error) throw error;
      return outcome(data);
    },
    onAcknowledged,
  );
  return result;
}
export async function withdrawCommunityRecognition(
  client: QueryClient,
  user: string,
  event: string,
  request: string,
) {
  available();
  const result = await changeCommunityFeed(
    client,
    user,
    `withdraw:${event}`,
    async (signal, check) => {
      const { data, error } = await rpc("withdraw_community_recognition", {
        _event: event,
        _request: request,
      }).abortSignal(signal);
      check();
      if (error) throw error;
      return outcome(data);
    },
  );
  return result;
}

/** Tokens only, scoped to this QueryClient/account/Challenge/claim. Account reset clears initialData. */
export type RecognitionRecovery = { intent_id: string; request_id: string };
export const recognitionRecoveryOptions = (user: string, challenge: string, code: string) =>
  queryOptions({
    queryKey: [...communityKey(user), "recognition-recovery", challenge, code] as const,
    enabled: false,
    initialData: null as RecognitionRecovery | null,
    gcTime: Infinity,
    queryFn: () => null as RecognitionRecovery | null,
  });
export function saveRecognitionRecovery(
  client: QueryClient,
  user: string,
  challenge: string,
  code: string,
  value: RecognitionRecovery | null,
) {
  communityLeaderboardGuard(client, user, new AbortController().signal)();
  client.setQueryData(recognitionRecoveryOptions(user, challenge, code).queryKey, value);
}
