interface ImportMetaEnv {
  readonly VITE_ACCOUNT_NOTIFICATION_HISTORY_ENABLED?: string;
  readonly VITE_ACCOUNT_NOTIFICATION_BADGE_ENABLED?: string;
  readonly VITE_COMMUNITY_RUN_RIDE_ENABLED: string | undefined;
  readonly VITE_COMMUNITY_RECOGNITION_ENABLED?: string;
  readonly VITE_COMMUNITY_FEED_ENABLED: string | undefined;
  readonly VITE_COMMUNITY_LEADERBOARD_ENABLED: string | undefined;
  readonly VITE_ONESIGNAL_APP_ID: string | undefined;
  readonly VITE_SUPABASE_URL: string | undefined;
  readonly VITE_SUPABASE_PUBLISHABLE_KEY: string | undefined;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
