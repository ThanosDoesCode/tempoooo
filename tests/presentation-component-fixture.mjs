import * as query from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);

// Run the authored presentation primitive, not a copy of its markup or prop handling.
export function presentationComponent(file, modules = {}, globals = {}) {
  const context = {
    crypto: globalThis.crypto,
    ...globals,
    exports: {},
    require(name) {
      if (modules[name])
        return name === "@tanstack/react-router"
          ? { useRouter: () => undefined, ...modules[name] }
          : modules[name];
      if (name === "@/lib/in-app-back" || name === "./in-app-back")
        return require("../src/lib/in-app-back.ts");
      if (name === "@/lib/overlay-history") return require("../src/lib/overlay-history.ts");
      if (name === "@/components/ui/dialog-root")
        return modules["@radix-ui/react-dialog"] ?? require("@radix-ui/react-dialog");
      if (name === "./NavigationOverlay" || name === "@/components/NavigationOverlay")
        return presentationComponent(
          "src/components/NavigationOverlay.tsx",
          {
            ...modules,
            "@tanstack/react-router": {
              useRouter: () => undefined,
              ...modules["@tanstack/react-router"],
            },
          },
          globals,
        );
      if (name === "@/components/UnsavedSettingsDialog")
        return presentationComponent("src/components/UnsavedSettingsDialog.tsx", modules, globals);
      if (name === "./workout-plan-copy" || name === "@/lib/workout-plan-copy")
        return require("../src/lib/workout-plan-copy.ts");
      if (name === "./StreakHeadline" || name === "@/components/StreakHeadline")
        return presentationComponent("src/components/StreakHeadline.tsx", modules, globals);
      if (name === "@/components/SignOutButton")
        return presentationComponent("src/components/SignOutButton.tsx", modules, globals);
      if (name === "./MealDeleteDialog") return { MealDeleteDialog: "MealDeleteDialog" };
      if (
        [
          "@/lib/personal-records",
          "@/lib/strength-estimates",
          "@/lib/endurance-records",
          "@/lib/private-history-readiness",
        ].includes(name)
      )
        return require(`../src/lib/${name.split("/").at(-1)}.ts`);
      if (name === "./private-history-readiness.ts")
        return require("../src/lib/private-history-readiness.ts");
      if (name === "./exercise-records.ts" || name === "@/lib/exercise-records")
        return require("../src/lib/exercise-records.ts");
      if (name === "@/components/ExerciseRecordSummary")
        return presentationComponent(
          "src/components/ExerciseRecordSummary.tsx",
          {
            ...modules,
            "@/lib/calc": modules["@/lib/calc"] ?? require("../src/lib/calc.ts"),
          },
          globals,
        );
      if (name === "@/lib/browser-data") return require("../src/lib/browser-data.ts");
      if (name === "@/lib/startup") return require("../src/lib/startup.ts");
      if (name === "@/lib/workout-completion-sync")
        return require("../src/lib/workout-completion-sync.ts");
      if (name === "@/lib/account-notification-badge-query")
        return { accountNotificationBadgeEnabled: false };
      if (name === "./account-notification-badge.ts")
        return require("../src/lib/account-notification-badge.ts");
      if (name === "@/lib/account-notification-history-feature")
        return { accountNotificationHistoryEnabled: false };
      if (name === "@/lib/account-notification-history") return {};
      if (
        name === "./account-notification-page.ts" ||
        name === "./account-notification-history-cache.ts"
      )
        return require(`../src/lib/${name.slice(2)}`);
      if (name === "./useNotificationAction")
        return presentationComponent(
          "src/components/useNotificationAction.ts",
          { ...modules, "@/lib/auth": modules["@/lib/auth"] ?? accountReadFixture() },
          globals,
        );
      if (name === "@/lib/account-notification-sync" || name === "./account-notification-sync.ts")
        return require("../src/lib/account-notification-sync.ts");
      if (name === "@/lib/source-sync" || name === "./source-sync.ts")
        return require("../src/lib/source-sync.ts");
      if (name === "@/lib/source-query-keys" || name === "./source-query-keys.ts")
        return require("../src/lib/source-query-keys.ts");
      if (name === "@/lib/query-cancellation") return require("../src/lib/query-cancellation.ts");
      if (name === "./query-pagination")
        return presentationComponent("src/lib/query-pagination.ts");
      if (name === "@/lib/utils") return presentationComponent("src/lib/utils.ts");
      if (name === "./BackControl" || name === "@/components/BackControl")
        return presentationComponent("src/components/BackControl.tsx", modules, globals);
      if (name === "./MainPageHeader" || name === "@/components/MainPageHeader")
        return presentationComponent(
          "src/components/MainPageHeader.tsx",
          {
            "./NotificationBell": { NotificationBell: "NotificationBell" },
            "./ProfileButton": { ProfileButton: "ProfileButton" },
            ...modules,
          },
          globals,
        );
      if (name === "@/components/TodayStreak") return { TodayStreak: "TodayStreak" };
      if (name === "@/components/TodayUpcoming") return { TodayUpcoming: "TodayUpcoming" };
      if (name === "@/lib/planner-start")
        return presentationComponent("src/lib/planner-start.ts", modules, globals);
      if (name === "./ChallengeParticipant" || name === "@/components/ChallengeParticipant")
        return presentationComponent("src/components/ChallengeParticipant.tsx", modules, globals);
      return require(name);
    },
  };
  vm.runInNewContext(
    ts.transpileModule(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText,
    context,
  );
  return context.exports;
}

// Use the authored account-read boundary while letting presentation fixtures supply a local user.
export function accountReadFixture(userId = "fixture-account") {
  const auth = presentationComponent("src/lib/auth.ts", {
    react: {},
    "@tanstack/react-query": query,
    "@/integrations/supabase/client": {
      supabase: {
        auth: {
          getSession: async () => ({
            data: { session: { user: { id: userId }, access_token: `fixture-${userId}` } },
            error: null,
          }),
        },
      },
    },
    "@/lib/browser-data": {},
    "@/lib/network-errors": {},
    "./in-app-back": { observeNavigationIdentity() {} },
  });
  auth.observeAuthIdentity(userId);
  return { ...auth, useAuth: () => ({ user: { id: userId }, ready: true }) };
}
