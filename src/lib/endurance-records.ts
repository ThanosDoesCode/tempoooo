import { endOfMonth, format, parseISO, addDays, startOfMonth, addMonths } from "date-fns";
import type { Activity } from "./challenge.ts";
import { runningPeriodStats, cyclingPeriodStats, rawWeeklyDistance } from "./endurance-progress.ts";
import type { ProgressRange } from "./progress-period.ts";

/** Complete, caller-authorized Challenge scope only; no account-lifetime or physical-time claims. */
export function eligiblePrivateActivities(
  activities: Activity[],
  userId: string,
  range: ProgressRange & { start: string },
) {
  return [
    ...new Map(
      activities
        .filter(
          (a) =>
            a.user_id === userId &&
            a.activity_date >= range.start &&
            a.activity_date <= range.end &&
            Number.isFinite(Number(a.distance_km)) &&
            Number(a.distance_km) > 0,
        )
        .map((a) => [a.id, a]),
    ).values(),
  ].map((a) => ({
    ...a,
    duration_seconds:
      a.duration_seconds != null &&
      Number.isFinite(Number(a.duration_seconds)) &&
      Number(a.duration_seconds) > 0
        ? a.duration_seconds
        : null,
  }));
}

export function privateEnduranceRecords(
  activities: Activity[],
  userId: string,
  range: ProgressRange & { start: string },
) {
  const rows = eligiblePrivateActivities(activities, userId, range);
  const run = runningPeriodStats(rows, userId, range);
  const ride = cyclingPeriodStats(rows, userId, range);
  const modeRecords = (type: "run" | "cycle") => {
    const source = rows
      .filter((a) => a.activity_type === type)
      .sort((a, b) => a.activity_date.localeCompare(b.activity_date) || a.id.localeCompare(b.id));
    const longest =
      [...source].sort((a, b) => Number(b.distance_km) - Number(a.distance_km))[0] ?? null;
    const timed =
      type === "run"
        ? run.points.map((p) => ({ ...p, metric: p.pace }))
        : ride.points.map((p) => ({ ...p, metric: p.speed }));
    const fastest =
      [...timed].sort((a, b) => (type === "run" ? a.metric - b.metric : b.metric - a.metric))[0] ??
      null;
    const weeks = rawWeeklyDistance(rows, userId, range, type).bars.filter(
      (w) =>
        w.date >= range.start && format(addDays(parseISO(w.date), 6), "yyyy-MM-dd") < range.end,
    );
    const months = new Map<string, number>();
    for (
      let month = startOfMonth(parseISO(range.start));
      format(month, "yyyy-MM-dd") < range.end;
      month = addMonths(month, 1)
    ) {
      const start = format(month, "yyyy-MM-dd");
      if (start >= range.start && format(endOfMonth(month), "yyyy-MM-dd") < range.end)
        months.set(start, 0);
    }
    for (const a of source) {
      const start = `${a.activity_date.slice(0, 7)}-01`;
      if (start < range.start || format(endOfMonth(parseISO(start)), "yyyy-MM-dd") >= range.end)
        continue;
      months.set(start, (months.get(start) ?? 0) + Number(a.distance_km));
    }
    return {
      longest,
      fastest,
      totalKm: type === "run" ? run.distanceKm : ride.distanceKm,
      bestWeek:
        [...weeks].sort((a, b) => b.distanceKm - a.distanceKm || a.date.localeCompare(b.date))[0] ??
        null,
      bestMonth:
        [...months]
          .map(([date, distanceKm]) => ({ date, distanceKm }))
          .sort((a, b) => b.distanceKm - a.distanceKm || a.date.localeCompare(b.date))[0] ?? null,
    };
  };
  return { scope: range, run: modeRecords("run"), ride: modeRecords("cycle") };
}
