import { createFileRoute } from "@tanstack/react-router";
import { AppShell, PageHeader } from "@/components/AppShell";
import { AchievementCollection } from "@/components/AchievementCollection";
import { CommunityRecognitionShare } from "@/components/CommunityRecognitionShareDialog";
import { useAchievements } from "@/lib/achievement-model";

export const Route = createFileRoute("/_authenticated/bulk/progress_/achievements")({
  head: () => ({ meta: [{ title: "Tempo" }] }),
  component: AchievementsPage,
});
function AchievementsPage() {
  const model = useAchievements();
  return (
    <AppShell>
      <PageHeader
        title="Achievements"
        subtitle="Your private collection"
        historyBack
        backTo="/bulk/progress"
        backLabel="Progress"
      />
      <AchievementCollection
        items={model.items}
        summary={model.summary}
        sources={model.sources}
        onRetryStrength={model.retryStrength}
        onRetryEndurance={model.retryEndurance}
        shareAction={(a) =>
          model.sources.endurance.state === "ready" && model.sources.endurance.evidence.sourceId ? (
            <CommunityRecognitionShare
              achievement={a}
              challenge={model.sources.endurance.evidence.sourceId}
            />
          ) : null
        }
      />
    </AppShell>
  );
}
