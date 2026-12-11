/** Canonical private queries have no synthetic initialData. Never equate !isLoading with success. */
export function privateHistoryReadiness(query: {
  status?: string;
  fetchStatus?: string;
  data?: unknown;
  dataUpdatedAt?: number;
  isPlaceholderData?: boolean;
  error?: unknown;
}) {
  const validated =
    query.data !== undefined &&
    !query.isPlaceholderData &&
    (query.status === "success" || (query.dataUpdatedAt ?? 0) > 0);
  if (validated)
    return {
      ready: true,
      state: "ready" as const,
      error: null,
      message:
        query.fetchStatus === "paused"
          ? "Offline. Showing previously loaded private history; reconnect to refresh."
          : query.status === "error"
            ? "Showing previously loaded private history. Refresh failed; try again."
            : "",
    };
  if (query.status === "error")
    return {
      ready: false,
      state: "error" as const,
      error: query.error ?? new Error("History could not be loaded"),
      message: "Could not load complete history. Please retry.",
    };
  return {
    ready: false,
    state:
      query.fetchStatus === "paused"
        ? ("offline" as const)
        : query.fetchStatus === "fetching"
          ? ("loading" as const)
          : ("not-ready" as const),
    error: null,
    message:
      query.fetchStatus === "paused"
        ? "Offline. Connect to load complete history."
        : query.fetchStatus === "fetching"
          ? "Loading complete history…"
          : "History is not ready yet. Connect or try again.",
  };
}
