import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { captureAuthIdentity } from "@/lib/auth";
import { captureSourceScope } from "@/lib/source-sync";

const empty = { pending: null, error: null, notice: null };
type ActionState = {
  visit: number;
  pending: string | null;
  error: string | null;
  notice: string | null;
};

/** Notification actions own their feedback and lock for one mounted account visit. */
export function useNotificationAction() {
  const client = useQueryClient();
  const visit = captureAuthIdentity();
  const active = useRef<{ visit: number } | null>(null);
  const [state, setState] = useState<ActionState>({ visit, ...empty });
  useEffect(
    () => () => {
      active.current = null;
    },
    [],
  );

  const begin = (id: string, owner?: string) => {
    if (captureAuthIdentity() !== visit || active.current?.visit === visit) return null;
    const scope = captureSourceScope(client, owner);
    if (!scope.isCurrent()) return null;
    const operation = { visit };
    active.current = operation;
    setState({ visit, ...empty, pending: id });
    const isCurrent = () =>
      active.current === operation && captureAuthIdentity() === visit && scope.isCurrent();
    const update = (patch: Partial<typeof state>) => {
      if (isCurrent()) setState((previous) => ({ ...previous, ...patch }));
    };
    return {
      scope,
      isCurrent,
      setError: (error: string) => update({ error }),
      setNotice: (notice: string) => update({ notice }),
      finish() {
        if (!isCurrent()) return;
        update({ pending: null });
        active.current = null;
      },
    };
  };
  return { ...(state.visit === visit ? state : empty), begin };
}
