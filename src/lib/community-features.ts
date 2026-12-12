// Enable only after the reviewed Phase 1 migration is applied and verified.
// No DEV, query-string, localStorage or missing-backend fallback enables this.
export const communityLeaderboardEnabled =
  import.meta.env.VITE_COMMUNITY_LEADERBOARD_ENABLED === "true";

// Separate opt-in: enable only after reviewed workout publication/backend deployment.
export const communityFeedEnabled = import.meta.env.VITE_COMMUNITY_FEED_ENABLED === "true";

// Independent capability: old clients keep the workout-only contract until backend approval.
export const communityRunRideEnabled =
  communityFeedEnabled && import.meta.env.VITE_COMMUNITY_RUN_RIDE_ENABLED === "true";

// Manual recognition is independent of Run/Ride activity cards and defaults OFF.
export const communityRecognitionEnabled =
  communityFeedEnabled && import.meta.env.VITE_COMMUNITY_RECOGNITION_ENABLED === "true";
