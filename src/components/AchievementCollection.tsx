import type { ReactNode } from "react";
import { Dumbbell, Footprints, Bike, CalendarDays, Flame, Trophy } from "lucide-react";
import { Card } from "./ui-kit";
import { ACHIEVEMENT_CATEGORIES, type AchievementIcon } from "@/lib/achievement-catalogue";
import {
  nextAchievement,
  type Achievement,
  type AchievementSource,
  type deriveAchievements,
} from "@/lib/achievements";

const icons: Record<AchievementIcon, typeof Dumbbell> = {
  dumbbell: Dumbbell,
  footprints: Footprints,
  bike: Bike,
  calendar: CalendarDays,
  flame: Flame,
};
const number = (n: number) => n.toLocaleString("en-GB", { maximumFractionDigits: 2 });
export function AchievementCollection({
  items,
  summary,
  sources,
  onRetryStrength,
  onRetryEndurance,
  shareAction,
}: {
  items: Achievement[];
  summary: ReturnType<typeof deriveAchievements>["summary"];
  sources: { strength: AchievementSource; endurance: AchievementSource };
  onRetryStrength: () => unknown;
  onRetryEndurance: () => unknown;
  shareAction?: (achievement: Achievement) => ReactNode;
}) {
  return (
    <div className="min-w-0 space-y-5">
      <Card className="space-y-2">
        <Trophy aria-hidden="true" className="h-5 w-5 text-primary" />
        {summary ? (
          <>
            <p className="text-lg font-semibold">
              {summary.unlocked} of {summary.total} supported achievements
            </p>
            <p className="text-sm text-muted-foreground">
              {summary.percent}% of supported milestones · {summary.unsupported} training-streak
              milestones unavailable
            </p>
          </>
        ) : (
          <>
            <p className="font-semibold">Your private milestones</p>
            <p className="text-sm text-muted-foreground">
              Overall progress is unavailable until all supported categories have complete evidence.
            </p>
          </>
        )}
        <p className="text-xs text-muted-foreground">
          Derived from recorded history. Corrections, deletions and imports can change these
          results. Nothing is shared automatically or permanently unlocked.
        </p>
      </Card>
      {ACHIEVEMENT_CATEGORIES.map((category) => {
        const entries = items.filter((a) => a.category === category.id);
        const source =
          category.id === "running" || category.id === "cycling"
            ? sources.endurance
            : sources.strength;
        const next = nextAchievement(entries);
        return (
          <section
            key={category.id}
            aria-labelledby={`achievements-${category.id}`}
            className="min-w-0 space-y-3"
          >
            <h2 id={`achievements-${category.id}`} className="text-lg font-semibold">
              {category.name}
            </h2>
            <p className="break-words text-xs text-muted-foreground">
              {source.state === "ready" ? source.evidence.scope : source.message}
            </p>
            {source.state !== "ready" ? (
              <div
                role={source.state === "error" ? "alert" : "status"}
                className="rounded-xl bg-card p-3 text-sm"
              >
                <p>
                  {source.state === "error"
                    ? "History could not be loaded."
                    : source.state === "unavailable"
                      ? "Source unavailable."
                      : source.state === "offline"
                        ? "Offline — no validated history yet."
                        : "History is not ready yet."}
                </p>
                {source.state === "error" ? (
                  <button
                    type="button"
                    className="mt-1 min-h-11 min-w-11 font-medium text-primary"
                    onClick={() =>
                      void (category.id === "running" || category.id === "cycling"
                        ? onRetryEndurance()
                        : onRetryStrength())
                    }
                  >
                    Retry history
                  </button>
                ) : null}
              </div>
            ) : (
              <>
                {source.message ? (
                  <p role="status" className="text-sm text-muted-foreground">
                    {source.message}
                  </p>
                ) : null}
                {next ? (
                  <p className="break-words text-sm">
                    Next milestone: <strong>{next.name}</strong> · {number(next.progress!)} /{" "}
                    {number(next.threshold)} {next.unit}
                  </p>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    All supported milestones in this category reached.
                  </p>
                )}
              </>
            )}
            <div className="grid min-w-0 grid-cols-1 gap-3 min-[375px]:grid-cols-2 min-[768px]:grid-cols-3">
              {entries.map((achievement) => (
                <div key={achievement.id} className="min-w-0 space-y-2">
                  <AchievementCard achievement={achievement} />
                  {source.state === "ready" ? shareAction?.(achievement) : null}
                </div>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
function AchievementCard({ achievement: a }: { achievement: Achievement }) {
  const Icon = icons[a.icon];
  const status =
    a.state === "unlocked" ? "Unlocked" : a.state === "locked" ? "Locked" : "Unavailable";
  return (
    <Card className="min-w-0 space-y-2 p-3">
      <div className="flex min-w-0 items-start justify-between gap-2">
        <Icon aria-hidden="true" className="h-5 w-5 shrink-0 text-muted-foreground" />
        <span className="text-xs font-medium">{status}</span>
      </div>
      <h3 className="break-words text-sm font-semibold">{a.name}</h3>
      <p className="break-words text-xs text-muted-foreground">{a.description}</p>
      {a.progress == null ? (
        <p className="break-words text-xs text-muted-foreground">{a.reason}</p>
      ) : (
        <>
          <p className="num break-words text-sm">
            {number(a.progress)} / {number(a.threshold)} {a.unit}
          </p>
          <div
            role="progressbar"
            aria-label={`${a.name} progress`}
            aria-valuemin={0}
            aria-valuemax={a.threshold}
            aria-valuenow={Math.min(a.progress, a.threshold)}
            aria-valuetext={`${number(a.progress)} of ${number(a.threshold)} ${a.unit}; ${status}`}
            className="h-1.5 overflow-hidden rounded-full bg-elevated"
          >
            <div className="h-full rounded-full bg-primary" style={{ width: `${a.percent}%` }} />
          </div>
          {a.recordedDate ? (
            <p className="break-words text-xs text-muted-foreground">
              Reached in recorded history: {a.recordedDate}
            </p>
          ) : null}
        </>
      )}
    </Card>
  );
}
