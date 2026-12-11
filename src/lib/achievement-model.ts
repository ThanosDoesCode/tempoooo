import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "./auth";
import { iso } from "./calc.ts";
import { useProgressMode } from "./progress-model.ts";
import { useAppData } from "./store";
import { useCompletedBulkTrainingSessions } from "./bulk-training-sessions";
import { progressEndInstant } from "./progress-period.ts";
import { recordedLegacyWorkouts } from "./workout-history.ts";
import { collectCompletedWorkouts } from "./goal-metrics.ts";
import { useMyChallenge, useEnduranceActivities } from "./challenge";
import { privateHistoryReadiness } from "./private-history-readiness.ts";
import { achievementLegacyHistoryOptions } from "./achievement-query";
import {
  deriveAchievements,
  strengthMilestoneEvidence,
  enduranceMilestoneEvidence,
  type AchievementSource,
} from "./achievements.ts";

const waiting = (r: ReturnType<typeof privateHistoryReadiness>): AchievementSource => ({
  state: r.state === "ready" ? "not-ready" : r.state,
  message: r.message || "Complete history is not ready yet.",
});
/** Mounted only on the private collection. No achievement cache, polling, writes or Today reads. */
export function useAchievements() {
  const { user } = useAuth();
  const { mode, bulkId } = useProgressMode();
  const stored = useAppData();
  const asOf = iso(new Date());
  const sessions = useCompletedBulkTrainingSessions(
    mode === "public" ? bulkId : null,
    null,
    progressEndInstant(),
  );
  const legacyQuery = useQuery({
    ...achievementLegacyHistoryOptions(bulkId, user?.id),
    enabled: !!bulkId && !!user && !stored && mode !== "none",
  });
  // The existing store publishes only a successful full snapshot. It is profile-selected by BulkLayout.
  const legacy = stored
    ? { ready: true as const, state: "ready" as const, message: "", error: null }
    : privateHistoryReadiness(legacyQuery);
  const normalized = privateHistoryReadiness(sessions);
  const challenge = useMyChallenge();
  const challengeReadiness = privateHistoryReadiness(challenge);
  const range = useMemo(
    () =>
      challengeReadiness.ready && challenge.data
        ? { start: challenge.data.start_date, end: asOf }
        : null,
    [challengeReadiness.ready, challenge.data, asOf],
  );
  const activities = useEnduranceActivities(
    challengeReadiness.ready ? challenge.data?.id : undefined,
    range,
  );
  const activityReadiness = privateHistoryReadiness(activities);
  const strength: AchievementSource = useMemo(() => {
    if (!user || mode === "none" || !bulkId)
      return {
        state: "not-ready",
        message: "Select your fitness profile to load private history.",
      };
    if (!legacy.ready) return waiting(legacy);
    if (mode === "public" && !normalized.ready) return waiting(normalized);
    const data = stored ?? legacyQuery.data!;
    const records = collectCompletedWorkouts({
      sessions: mode === "public" ? sessions.data! : [],
      legacyWorkouts: recordedLegacyWorkouts(data),
    });
    return {
      state: "ready",
      evidence: strengthMilestoneEvidence(records, asOf),
      message: [legacy.message, mode === "public" ? normalized.message : ""]
        .filter(Boolean)
        .join(" "),
    };
  }, [
    user,
    mode,
    bulkId,
    legacy.ready,
    legacy.message,
    normalized.ready,
    normalized.state,
    normalized.message,
    stored,
    legacyQuery.data,
    sessions.data,
    asOf,
  ]);
  const endurance: AchievementSource = useMemo(() => {
    if (!user) return { state: "not-ready", message: "Sign in to load your private history." };
    if (!challengeReadiness.ready) return waiting(challengeReadiness);
    if (!challenge.data || !range)
      return {
        state: "unavailable",
        message:
          "No current Challenge. Running and cycling milestones need current-Challenge history.",
      };
    if (!activityReadiness.ready) return waiting(activityReadiness);
    return {
      state: "ready",
      evidence: enduranceMilestoneEvidence(activities.data!, user.id, range, challenge.data.id),
      message: [challengeReadiness.message, activityReadiness.message].filter(Boolean).join(" "),
    };
  }, [
    user,
    challengeReadiness.ready,
    challengeReadiness.state,
    challengeReadiness.message,
    challenge.data,
    range,
    activityReadiness.ready,
    activityReadiness.state,
    activityReadiness.message,
    activities.data,
  ]);
  const collection = useMemo(
    () => deriveAchievements({ strength, endurance }),
    [strength, endurance],
  );
  return {
    ...collection,
    sources: { strength, endurance },
    retryStrength: () => (!stored && !legacy.ready ? legacyQuery.refetch() : sessions.refetch()),
    retryEndurance: () => (challengeReadiness.error ? challenge.refetch() : activities.refetch()),
  };
}
