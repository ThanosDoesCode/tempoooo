type BrowserStorage = Pick<Storage, "key" | "length" | "removeItem">;

const ACCOUNT_SCOPED_LOCAL_PREFIXES = [
  "tempo:bulk-workout-draft:",
  "training-draft:",
  "tempo:history-edit:",
];
const ACCOUNT_SCOPED_SESSION_PREFIXES = ["challenge-activity-draft:"];
let draftRevision = 0;

/** Callbacks from an editor opened before logout cannot recreate its cleared drafts. */
export function captureAccountDraftGuard() {
  const revision = draftRevision;
  return () => revision === draftRevision;
}

export const historyDraftKey = (userId: string, profileId: string, date: string) =>
  `tempo:history-edit:${userId}:${profileId}:${date}`;

function removeByPrefix(storage: BrowserStorage | null | undefined, prefixes: string[]) {
  if (!storage) return;
  try {
    const matches: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key && prefixes.some((prefix) => key.startsWith(prefix))) matches.push(key);
    }
    matches.forEach((key) => storage.removeItem(key));
  } catch {
    // Browser storage may be unavailable in restrictive/private modes.
  }
}

function availableStorage(name: "localStorage" | "sessionStorage") {
  try {
    return typeof window === "undefined" ? null : window[name];
  } catch {
    return null;
  }
}

/** Remove private drafts on a real account change without touching Supabase auth storage. */
export function clearAccountScopedBrowserData(
  local: BrowserStorage | null | undefined = availableStorage("localStorage"),
  session: BrowserStorage | null | undefined = availableStorage("sessionStorage"),
) {
  draftRevision++;
  removeByPrefix(local, ACCOUNT_SCOPED_LOCAL_PREFIXES);
  removeByPrefix(session, ACCOUNT_SCOPED_SESSION_PREFIXES);
  try {
    local?.removeItem("saved-credentials");
  } catch {
    // This obsolete credential key is best-effort cleanup only.
  }
}
