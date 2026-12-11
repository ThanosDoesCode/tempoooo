export type AchievementCategory = "strength" | "running" | "cycling" | "consistency";
export type AchievementMetric =
  "workouts" | "runs" | "runKm" | "rides" | "rideKm" | "activeWeeks" | "longestTrainingStreak";
export type AchievementIcon = "dumbbell" | "footprints" | "bike" | "calendar" | "flame";
export type AchievementDefinition = {
  id: string;
  category: AchievementCategory;
  name: string;
  description: string;
  icon: AchievementIcon;
  metric: AchievementMetric;
  threshold: number;
  unit: "workouts" | "runs" | "rides" | "km" | "weeks";
};

/** Product thresholds only; no source access, unlock storage, or implied physical verification. */
export const ACHIEVEMENTS: readonly AchievementDefinition[] = [
  ...(
    [
      ["first-rep", "First rep", 1],
      ["building-momentum", "Building momentum", 10],
      ["dedicated", "Dedicated", 25],
      ["half-century", "Half century", 50],
      ["century-club", "Century club", 100],
      ["iron-legacy", "Iron legacy", 250],
    ] as const
  ).map(([id, name, threshold]) => ({
    id: `strength.${id}`,
    category: "strength" as const,
    name,
    threshold,
    metric: "workouts" as const,
    unit: "workouts" as const,
    icon: "dumbbell" as const,
    description: `Complete ${threshold} ${threshold === 1 ? "workout" : "workouts"} in your recorded workout history.`,
  })),
  {
    id: "running.first-steps",
    category: "running",
    name: "First steps",
    description: "Log your first run in this Challenge.",
    icon: "footprints",
    metric: "runs",
    threshold: 1,
    unit: "runs",
  },
  ...(
    [
      ["finding-pace", "Finding pace", 25],
      ["road-runner", "Road runner", 100],
      ["going-further", "Going further", 250],
      ["endurance", "Endurance", 500],
      ["thousand-club", "Thousand club", 1000],
    ] as const
  ).map(([id, name, threshold]) => ({
    id: `running.${id}`,
    category: "running" as const,
    name,
    threshold,
    metric: "runKm" as const,
    unit: "km" as const,
    icon: "footprints" as const,
    description: `Record ${threshold.toLocaleString("en-GB")} raw running km in this Challenge.`,
  })),
  {
    id: "cycling.first-ride",
    category: "cycling",
    name: "First ride",
    description: "Log your first ride in this Challenge.",
    icon: "bike",
    metric: "rides",
    threshold: 1,
    unit: "rides",
  },
  ...(
    [
      ["on-wheels", "On wheels", 50],
      ["explorer", "Explorer", 250],
      ["long-road", "Long road", 500],
      ["road-veteran", "Road veteran", 1000],
      ["tour-legend", "Tour legend", 5000],
    ] as const
  ).map(([id, name, threshold]) => ({
    id: `cycling.${id}`,
    category: "cycling" as const,
    name,
    threshold,
    metric: "rideKm" as const,
    unit: "km" as const,
    icon: "bike" as const,
    description: `Record ${threshold.toLocaleString("en-GB")} raw cycling km in this Challenge.`,
  })),
  ...(
    [
      ["showing-up", "Showing up", 4],
      ["habit-builder", "Habit builder", 12],
      ["committed", "Committed", 26],
      ["one-year", "One year", 52],
    ] as const
  ).map(([id, name, threshold]) => ({
    id: `consistency.${id}`,
    category: "consistency" as const,
    name,
    threshold,
    metric: "activeWeeks" as const,
    unit: "weeks" as const,
    icon: "calendar" as const,
    description: `Record completed workouts in ${threshold} Monday–Sunday weeks. They need not be consecutive.`,
  })),
  ...(
    [
      ["discipline", "Discipline", 12],
      ["unstoppable", "Unstoppable", 26],
    ] as const
  ).map(([id, name, threshold]) => ({
    id: `consistency.${id}`,
    category: "consistency" as const,
    name,
    threshold,
    metric: "longestTrainingStreak" as const,
    unit: "weeks" as const,
    icon: "flame" as const,
    description: `A historical training-only streak of ${threshold} weeks. This source is not available yet.`,
  })),
];
export const ACHIEVEMENT_CATEGORIES: readonly { id: AchievementCategory; name: string }[] = [
  { id: "strength", name: "Strength" },
  { id: "running", name: "Running" },
  { id: "cycling", name: "Cycling" },
  { id: "consistency", name: "Consistency" },
];
