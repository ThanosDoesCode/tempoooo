import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient, onlineManager } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import { communityRecognitionEnabled } from "@/lib/community-features";
import {
  recognitionStatusOptions,
  recognitionRecoveryOptions,
  saveRecognitionRecovery,
  previewCommunityRecognition,
  publishCommunityRecognition,
  type RecognitionPreview,
  type RecognitionRecovery,
  type RecognitionOutcome,
} from "@/lib/community-recognition";
import { communityPrivacyOptions } from "@/lib/community-query";
import { communityFeedMutationOptions } from "@/lib/community-feed";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import type { Achievement } from "@/lib/achievements";
const button = "min-h-11 rounded-xl border border-border px-3 text-sm disabled:opacity-50";
export function CommunityRecognitionShare({
  achievement,
  challenge,
}: {
  achievement: Achievement;
  challenge: string;
}) {
  const { user } = useAuth();
  if (
    !communityRecognitionEnabled ||
    !user ||
    achievement.state !== "unlocked" ||
    !["running", "cycling"].includes(achievement.category)
  )
    return null;
  return (
    <ShareAccount
      key={`${user.id}:${challenge}:${achievement.id}`}
      user={user.id}
      challenge={challenge}
      code={achievement.id}
    />
  );
}
export function ShareAccount({
  user,
  challenge,
  code,
}: {
  user: string;
  challenge: string;
  code: string;
}) {
  const client = useQueryClient();
  const status = useQuery(recognitionStatusOptions(client, user, code, challenge));
  const recoveryOptions = recognitionRecoveryOptions(user, challenge, code);
  const recovery = useQuery(recoveryOptions);
  const privacy = useQuery(communityPrivacyOptions(user)),
    mutation = useQuery(communityFeedMutationOptions(user));
  const online = useSyncExternalStore(
    onlineManager.subscribe,
    () => onlineManager.isOnline(),
    () => true,
  );
  const blocked = !online || privacy.data > 0 || mutation.data || status.fetchStatus === "paused";
  const [open, setOpen] = useState(false),
    [disclosure, setDisclosure] = useState<"generic" | "named">("generic");
  const [preview, setPreview] = useState<RecognitionPreview | null>(null),
    [preparing, setPreparing] = useState(false),
    [writing, setWriting] = useState(false);
  const [error, setError] = useState<string | null>(null),
    [notice, setNotice] = useState<string | null>(null);
  const alive = useRef(true),
    opened = useRef(false),
    writingRef = useRef(false),
    generation = useRef(0);
  const selected = useRef<"generic" | "named">("generic"),
    previewRef = useRef<RecognitionPreview | null>(null),
    controller = useRef<AbortController | null>(null);
  const putPreview = (value: RecognitionPreview | null) => {
    previewRef.current = value;
    setPreview(value);
  };
  const invalidatePreview = () => {
    generation.current++;
    controller.current?.abort();
    previewRef.current = null;
  };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      opened.current = false;
      controller.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (!preview) return;
    const expire = () => {
      if (
        previewRef.current?.intent_id === preview.intent_id &&
        Date.now() >= Date.parse(preview.expires_at)
      ) {
        previewRef.current = null;
        setPreview(null);
        setError("Preview expired. Prepare a fresh preview before sharing.");
      }
    };
    const timer = window.setTimeout(
      expire,
      Math.max(0, Date.parse(preview.expires_at) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [preview]);
  const clearRecovery = () => saveRecognitionRecovery(client, user, challenge, code, null);
  useEffect(() => {
    if (
      recovery.data &&
      status.data &&
      status.data.state !== "unshared" &&
      !status.isFetching &&
      !status.isError
    ) {
      try {
        saveRecognitionRecovery(client, user, challenge, code, null);
      } catch {
        /* Account/relationship cleanup may already have reset this observer. */
      }
    }
  }, [
    client,
    user,
    challenge,
    code,
    recovery.data,
    status.data,
    status.isFetching,
    status.isError,
  ]);
  const getPreview = async (kind: "generic" | "named") => {
    if (blocked || writingRef.current || client.getQueryData(recoveryOptions.queryKey)) return;
    invalidatePreview();
    const ticket = generation.current;
    selected.current = kind;
    setDisclosure(kind);
    putPreview(null);
    setError(null);
    setPreparing(true);
    const abort = new AbortController();
    controller.current = abort;
    try {
      const value = await previewCommunityRecognition(
        client,
        user,
        code,
        challenge,
        kind,
        abort.signal,
      );
      if (
        !alive.current ||
        !opened.current ||
        abort.signal.aborted ||
        generation.current !== ticket
      )
        return;
      if (
        value.preview.disclosure !== selected.current ||
        (value.preview.disclosure === "named" && value.preview.code !== code)
      )
        throw new Error("Preview disclosure changed. Preview again.");
      if (Date.parse(value.expires_at) <= Date.now())
        throw new Error("Preview expired. Preview again.");
      putPreview(value);
    } catch (e) {
      if (alive.current && opened.current && !abort.signal.aborted && generation.current === ticket)
        setError(e instanceof Error ? e.message : "Preview could not be loaded.");
    } finally {
      if (alive.current && generation.current === ticket) setPreparing(false);
    }
  };
  const close = () => {
    if (writingRef.current) return;
    opened.current = false;
    invalidatePreview();
    putPreview(null);
    setPreparing(false);
    selected.current = "generic";
    setDisclosure("generic");
    setError(null);
    setOpen(false);
  };
  const begin = () => {
    if (blocked || writingRef.current) return;
    opened.current = true;
    setOpen(true);
    selected.current = "generic";
    setDisclosure("generic");
    putPreview(null);
    setError(null);
    if (!client.getQueryData(recoveryOptions.queryKey)) void getPreview("generic");
  };
  const confirm = async () => {
    if (blocked || writingRef.current) return;
    let pending = client.getQueryData(recoveryOptions.queryKey) as
      RecognitionRecovery | null | undefined;
    if (!pending) {
      const p = previewRef.current;
      if (
        !p ||
        p.preview.disclosure !== selected.current ||
        (p.preview.disclosure === "named" && p.preview.code !== code)
      )
        return;
      if (Date.parse(p.expires_at) <= Date.now()) {
        putPreview(null);
        setError("Preview expired. Prepare a fresh preview before sharing.");
        return;
      }
      pending = { intent_id: p.intent_id, request_id: crypto.randomUUID() };
      saveRecognitionRecovery(client, user, challenge, code, pending);
    }
    writingRef.current = true;
    setWriting(true);
    setError(null);
    let confirmed: RecognitionOutcome | undefined;
    const acknowledged = (data: RecognitionOutcome) => {
      confirmed = data;
      try {
        clearRecovery();
      } catch {
        /* Auth cleanup has priority over the old account recovery cache. */
      }
      if (alive.current)
        setNotice(
          data.state === "active"
            ? "Shared; refreshing activity…"
            : "This post is no longer shared.",
        );
    };
    try {
      const result = await publishCommunityRecognition(
        client,
        user,
        pending.intent_id,
        pending.request_id,
        acknowledged,
      );
      try {
        clearRecovery();
      } catch {
        /* Account switch already clears recovery. */
      }
      if (alive.current) {
        setNotice(
          result.data.state === "active"
            ? result.refreshFailed
              ? "Shared; activity could not be refreshed."
              : "Shared with your current friends."
            : "This post is no longer shared.",
        );
        putPreview(null);
        opened.current = false;
        setOpen(false);
      }
    } catch (e) {
      if (confirmed) {
        if (alive.current)
          setNotice(
            confirmed.state === "active"
              ? "Shared; activity could not be refreshed."
              : "This post is no longer shared.",
          );
        return;
      }
      const sqlCode = e && typeof e === "object" && "code" in e ? String(e.code) : "";
      const rejected = ["22023", "23505", "42501"].includes(sqlCode);
      if (rejected) {
        try {
          clearRecovery();
        } catch {
          /* Never repopulate another account during cleanup. */
        }
        previewRef.current = null;
      }
      if (alive.current) {
        if (rejected) setPreview(null);
        setError(
          rejected
            ? "Sharing was not saved. Check status or prepare a fresh preview."
            : "Could not confirm sharing. Retry this same request or check status; do not create another post.",
        );
      }
    } finally {
      writingRef.current = false;
      if (alive.current) setWriting(false);
    }
  };
  const pending = !!recovery.data;
  const saved =
    status.data && !status.isError && !status.isFetching && status.data.state !== "unshared";
  const expired = !!preview && Date.parse(preview.expires_at) <= Date.now();
  return (
    <div className="min-w-0 space-y-2">
      {saved ? (
        <p className="text-xs text-muted-foreground">
          {status.data?.state === "active"
            ? "Shared with friends"
            : status.data?.state === "withdrawn"
              ? "Sharing removed"
              : "Sharing unavailable after a history change"}
        </p>
      ) : (
        <button
          className={button}
          disabled={
            (!pending && (status.isPending || status.isError || status.isFetching)) ||
            writing ||
            blocked
          }
          onClick={begin}
        >
          {pending ? "Resolve previous sharing request" : "Share milestone"}
        </button>
      )}
      {(status.isError ||
        (status.isPending && !status.isFetching && status.fetchStatus !== "paused")) && (
        <button className={button} onClick={() => void status.refetch()}>
          Check sharing availability
        </button>
      )}
      {notice && (
        <p role="status" className="break-words text-xs">
          {notice}
        </p>
      )}
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!value) close();
        }}
      >
        <DialogContent className="[&>button:last-child]:min-h-11 [&>button:last-child]:min-w-11 max-h-[85dvh] w-[calc(100%-2rem)] overflow-y-auto rounded-2xl p-4">
          <DialogTitle>Share milestone</DialogTitle>
          <DialogDescription>
            Share a new post with your current friends. Future friends will not see it. Recorded
            activity is self-reported.
          </DialogDescription>
          {pending ? (
            <p role="status" className="text-sm">
              Resolve your earlier sharing request using the original request. A new preview is not
              required for this recovery.
            </p>
          ) : (
            <>
              <div role="group" aria-label="Public disclosure" className="flex flex-wrap gap-2">
                {(["generic", "named"] as const).map((kind) => (
                  <button
                    key={kind}
                    aria-pressed={disclosure === kind}
                    disabled={writing || blocked}
                    className={button}
                    onClick={() => {
                      if (!blocked && !writingRef.current) void getPreview(kind);
                    }}
                  >
                    {kind === "generic" ? "Generic" : "Include milestone name"}
                  </button>
                ))}
              </div>
              {disclosure === "named" && (
                <p className="text-sm text-muted-foreground">
                  The name reveals the milestone threshold. Your exact total and private activity
                  details stay private.
                </p>
              )}
            </>
          )}
          {!online && <p role="status">Reconnect before previewing or sharing.</p>}
          {preparing && !preview && <p role="status">Preparing exact preview…</p>}
          {preview && !pending && (
            <div className="min-w-0 break-words rounded-xl bg-muted p-3">
              <p className="font-medium">
                {preview.preview.disclosure === "generic"
                  ? preview.preview.copy
                  : preview.preview.name}
              </p>
              {preview.preview.disclosure === "named" && (
                <p>
                  {preview.preview.threshold} {preview.preview.unit} · {preview.preview.scope}
                </p>
              )}
            </div>
          )}
          {error && (
            <p role="alert" className="break-words text-sm">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button className={button} disabled={writing} onClick={close}>
              Cancel
            </button>
            <button
              className={`${button} bg-primary text-primary-foreground`}
              disabled={
                writing ||
                blocked ||
                (!pending && (!preview || expired || preview.preview.disclosure !== disclosure))
              }
              onClick={() => void confirm()}
            >
              {writing ? "Sharing…" : pending ? "Retry same sharing request" : "Confirm share"}
            </button>
            {error && (
              <>
                <button className={button} disabled={writing} onClick={() => void status.refetch()}>
                  Check status
                </button>
                {!pending && (
                  <button
                    className={button}
                    disabled={writing || blocked}
                    onClick={() => void getPreview(disclosure)}
                  >
                    Preview again
                  </button>
                )}
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
