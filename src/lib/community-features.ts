// Enable only after the reviewed Phase 1 migration is applied and verified.
// No DEV, query-string, localStorage or missing-backend fallback enables this.
export const communityLeaderboardEnabled =
  import.meta.env.VITE_COMMUNITY_LEADERBOARD_ENABLED === "true";
