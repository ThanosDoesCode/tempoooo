export const plannerKey = (profileId: string | null) => ["planned-activities", profileId] as const;
export const streakKey = (userId: string | null) => ["streak", userId] as const;
export const streakRunLegsKey = (userId: string | null) => ["streak-run-legs", userId] as const;
export const streakFrozenKey = (userId: string | null) => ["streak-frozen", userId] as const;
export const bulkTodayKey = (profileId: string | null) => ["bulk-today", profileId] as const;
export const bulkTodayQueryKey = (profileId: string | null, today: string) =>
  [...bulkTodayKey(profileId), today] as const;
export const bulkNutritionProgressKey = (profileId: string) =>
  ["bulk-progress-summary", "nutrition", profileId] as const;
