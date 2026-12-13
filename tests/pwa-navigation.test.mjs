import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { PULL_REFRESH_THRESHOLD, pullGesture } from "../src/lib/pull-to-refresh.ts";
import {
  canDismissStartupScreen,
  resolveStartupPhase,
  shouldArmStartupDeadline,
  STARTUP_DEADLINE_MS,
  StartupTimeoutError,
  withStartupDeadline,
} from "../src/lib/startup.ts";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("PWA launch cover follows real session and route readiness", async () => {
  const [root, styles] = await Promise.all([read("src/routes/__root.tsx"), read("src/styles.css")]);

  assert.match(root, /className="tempo-startup" role="status" aria-label="Loading Tempo"/);
  assert.match(root, /className="tempo-startup-mark">T</);
  assert.match(root, /readStartupSession\(\)/);
  assert.match(root, /state\.status === "pending"/);
  assert.match(root, /data-tempo-ready=\{startupCoverVisible \? undefined : "true"\}/);
  assert.match(root, /new StartupLifecycle\(\)/);
  assert.doesNotMatch(root, /requestAnimationFrame/);
  assert.match(root, /snapshot.phase === "restoring"/);
  assert.match(root, /Tempo couldn&apos;t start/);
  assert.match(root, />\s*Retry\s*</);
  assert.doesNotMatch(root, /location\.reload/);
  assert.match(
    styles,
    /\.tempo-startup[\s\S]*position: fixed;[\s\S]*background: var\(--color-background\)/,
  );
  assert.match(styles, /env\(safe-area-inset-top\)/);
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.tempo-startup-ring/);

  assert.equal(
    canDismissStartupScreen({
      sessionRestored: false,
      routePending: false,
      pathname: "/challenge",
      sessionUserId: null,
    }),
    false,
  );
  assert.equal(
    canDismissStartupScreen({
      sessionRestored: true,
      routePending: true,
      pathname: "/challenge",
      sessionUserId: "user-a",
    }),
    false,
  );
  assert.equal(
    canDismissStartupScreen({
      sessionRestored: true,
      routePending: false,
      pathname: "/auth",
      sessionUserId: "user-a",
    }),
    false,
  );
  assert.equal(
    canDismissStartupScreen({
      sessionRestored: true,
      routePending: false,
      pathname: "/challenge",
      sessionUserId: "user-a",
    }),
    true,
  );
  assert.equal(
    canDismissStartupScreen({
      sessionRestored: true,
      routePending: false,
      pathname: "/auth",
      sessionUserId: null,
    }),
    true,
  );
  for (const pathname of ["/challenge", "/profile", "/bulk", "/bulk/training"]) {
    assert.equal(
      resolveStartupPhase({
        startupComplete: true,
        sessionRestored: true,
        routePending: true,
        pathname,
        sessionUserId: "user-a",
      }),
      "ready",
    );
  }
});

test("startup state always leaves restoring after settled data or its deadline", () => {
  const restoring = {
    sessionRestored: true,
    routePending: true,
    pathname: "/challenge",
    sessionUserId: "user-a",
  };
  assert.equal(resolveStartupPhase(restoring), "restoring");
  assert.ok(STARTUP_DEADLINE_MS > 0 && STARTUP_DEADLINE_MS <= 15_000);
  assert.equal(resolveStartupPhase({ ...restoring, recoverableError: true }), "recoverable-error");

  // Core/no-membership, active Goal, inactive Goal and legacy memberships all
  // resolve at the route layer; optional membership shape is not a loading flag.
  for (const accountState of ["core", "public-goal", "inactive-goal", "legacy"]) {
    assert.equal(
      resolveStartupPhase({
        sessionRestored: true,
        routePending: false,
        pathname: accountState === "core" ? "/challenge" : "/bulk",
        sessionUserId: "user-a",
      }),
      "ready",
    );
  }

  assert.equal(
    resolveStartupPhase({
      sessionRestored: true,
      routePending: false,
      pathname: "/auth",
      sessionUserId: null,
    }),
    "signed-out",
  );
});

test("the cold-start deadline also covers routes after local session restoration", () => {
  assert.equal(
    shouldArmStartupDeadline({
      startupComplete: false,
      sessionRestored: false,
      recoverableError: false,
    }),
    true,
  );
  assert.equal(
    shouldArmStartupDeadline({
      startupComplete: false,
      sessionRestored: true,
      recoverableError: false,
    }),
    true,
  );
  assert.equal(
    shouldArmStartupDeadline({
      startupComplete: true,
      sessionRestored: true,
      recoverableError: false,
    }),
    false,
  );
});

test("delayed startup reads remain restoring only until they settle", async () => {
  let sessionRestored = false;
  let profileResolved = false;
  let membershipsResolved = false;
  let routePending = true;
  assert.equal(
    resolveStartupPhase({
      sessionRestored,
      routePending,
      pathname: "/challenge",
      sessionUserId: null,
    }),
    "restoring",
  );

  await Promise.resolve(); // delayed auth response
  sessionRestored = true;
  assert.equal(
    resolveStartupPhase({
      sessionRestored,
      routePending,
      pathname: "/challenge",
      sessionUserId: "user-a",
    }),
    "restoring",
  );

  await Promise.resolve(); // delayed profile response
  profileResolved = true;
  routePending = !(profileResolved && membershipsResolved);
  assert.equal(
    resolveStartupPhase({
      sessionRestored,
      routePending,
      pathname: "/challenge",
      sessionUserId: "user-a",
    }),
    "restoring",
  );

  await Promise.resolve(); // delayed membership response
  membershipsResolved = true;
  routePending = !(profileResolved && membershipsResolved);
  assert.notEqual(
    resolveStartupPhase({
      sessionRestored,
      routePending,
      pathname: "/challenge",
      sessionUserId: "user-a",
    }),
    "restoring",
  );
});

test("a never-settling startup read becomes a recoverable timeout", async () => {
  let cancelled = false;
  await assert.rejects(
    withStartupDeadline(
      new Promise(() => undefined),
      "memberships",
      () => {
        cancelled = true;
      },
      5,
    ),
    (error) => error instanceof StartupTimeoutError && error.phase === "memberships",
  );
  assert.equal(cancelled, true);
});

test("pull-to-refresh ignores tiny, horizontal and mid-scroll gestures", () => {
  assert.equal(pullGesture({ x: 0, y: 0 }, { x: 0, y: 10 }, 0).distance, 0);
  assert.equal(pullGesture({ x: 0, y: 0 }, { x: 40, y: 20 }, 0).cancelled, true);
  assert.equal(pullGesture({ x: 0, y: 0 }, { x: 0, y: 200 }, 10).distance, 0);
  const ready = pullGesture({ x: 0, y: 0 }, { x: 4, y: 150 }, 0);
  assert.equal(ready.ready, true);
  assert.ok(ready.distance >= PULL_REFRESH_THRESHOLD);
});

test("pull-to-refresh uses increasing resistance and cancels below its release threshold", () => {
  const short = pullGesture({ x: 0, y: 0 }, { x: 0, y: 80 }, 0);
  const medium = pullGesture({ x: 0, y: 0 }, { x: 0, y: 160 }, 0);
  const long = pullGesture({ x: 0, y: 0 }, { x: 0, y: 240 }, 0);
  assert.equal(short.ready, false);
  assert.equal(medium.ready, true);
  assert.ok(medium.distance - short.distance > long.distance - medium.distance);
});

test("refresh revalidates data without a destructive browser reload", async () => {
  const [source, root] = await Promise.all([
    read("src/components/PullToRefresh.tsx"),
    read("src/routes/__root.tsx"),
  ]);
  assert.match(source, /refreshActiveContent\(/);
  assert.match(
    await read("src/lib/pull-to-refresh.ts"),
    /query\.fetch\(undefined, \{ cancelRefetch: false \}\)/,
  );
  assert.match(source, /refreshBulk\(\)/);
  assert.doesNotMatch(source, /router\.invalidate\(\)/);
  assert.match(source, /a, button, input, textarea, select/);
  assert.match(source, /translate3d\(0, \$\{distance\}px, 0\)/);
  assert.match(source, /PULL_REFRESH_HOLD_DISTANCE/);
  assert.match(source, /aria-busy=\{status === "refreshing"\}/);
  assert.match(source, /role="status" aria-live="polite"/);
  assert.doesNotMatch(source, /Updated/);
  assert.doesNotMatch(source, /location\.reload/);
  assert.doesNotMatch(source, /setStartup|tempoReady|tempo-startup/);
  assert.match(root, /startupCoverVisible = snapshot.phase === "restoring"/);
  assert.doesNotMatch(root, /delete document\.documentElement\.dataset\["tempoReady"\]/);
  assert.doesNotMatch(await read("src/routes/index.tsx"), /location\.reload/);
  const styles = await read("src/styles.css");
  assert.match(styles, /overscroll-behavior-y: contain/);
  assert.match(styles, /\.tempo-pull-surface[\s\S]*transition: transform 220ms/);
  assert.match(
    styles,
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.tempo-pull-surface[\s\S]*transition: none/,
  );
});

test("Tempo navigation exposes optional fitness areas only after persisted activation", async () => {
  const manifest = JSON.parse(await read("public/manifest.webmanifest"));
  assert.equal(manifest.name, "Tempo");
  assert.equal(manifest.short_name, "Tempo");
  // start_url controls the launch URL on platforms that honour it (Android/Chrome/desktop): Today.
  // (iOS standalone restores the last-visited URL regardless; manifest.id does not change that.)
  assert.equal(manifest.start_url, "/today");
  assert.equal(manifest.display, "standalone");
  assert.deepEqual(
    manifest.icons.map(({ src, sizes }) => ({ src, sizes })),
    [
      { src: "/icons/challenge-192.png", sizes: "192x192" },
      { src: "/icons/challenge-512.png", sizes: "512x512" },
    ],
  );
  const root = await read("src/routes/__root.tsx");
  assert.match(root, /apple-mobile-web-app-capable", content: "yes"/);
  assert.match(root, /apple-mobile-web-app-title", content: "Tempo"/);
  assert.match(root, /apple-mobile-web-app-status-bar-style", content: "black-translucent"/);
  assert.match(root, /rel: "apple-touch-icon"[\s\S]*sizes: "180x180"[\s\S]*apple-touch-icon\.png/);
  const index = await read("src/routes/index.tsx");
  assert.match(index, /if \(data\.session\) throw redirect\(\{ to: "\/today", replace: true \}\)/);
  assert.match(index, /component: WelcomePage/);
  assert.doesNotMatch(index, /window\.location/);
  const [shell, nav] = await Promise.all([
    read("src/components/AppShell.tsx"),
    read("src/lib/main-navigation.ts"),
  ]);
  assert.deepEqual(
    [...nav.matchAll(/label: "([^"]+)", to:/g)].map((m) => m[1]),
    ["Today", "Challenge", "Community", "Progress"],
  );
  assert.match(shell, /aria-label=\{item\.label\}/);
  assert.match(shell, /min-h-11/);
  assert.doesNotMatch(shell, /label: "Bulk"/);
  assert.match(shell, /mainTabForPath\(pathname\)/);
  assert.match(shell, /active=\{activeTab === item\.tab\}/);
  assert.equal((shell.match(/fixed inset-x-0 bottom-0/g) ?? []).length, 1);
  assert.doesNotMatch(shell, /sticky top-0/);
  assert.doesNotMatch(shell, /pendingTo|setPendingTo|selectedArea|activeProduct/);
  assert.match(shell, /router\.status === "pending"/);
  assert.doesNotMatch(shell, /Sharing|Shared Bulk|\/bulk\/access/);
  const guard = await read("src/routes/_authenticated/bulk/route.tsx");
  assert.match(guard, /bulkOwnerQueryOptions/);
  assert.match(guard, /ensureQueryData/);
  assert.match(guard, /prefetchBulk/);
  assert.match(guard, /if \(!preferred\)/);
  assert.match(guard, /clearBulk\(\)/);
  assert.match(guard, /redirect\(\{ to: "\/bulk-access-denied", replace: true \}\)/);
  const onboarding = await read("src/routes/_authenticated/bulk-onboarding.tsx");
  assert.match(onboarding, /supabase\.rpc\("complete_goal_onboarding"/);
  assert.match(onboarding, /Create my goal plan/);
  assert.match(onboarding, /bulkOwnerQueryOptions/);
  const denied = await read("src/routes/_authenticated/bulk-access-denied.tsx");
  assert.match(denied, /Goal plan required/);
  assert.match(denied, /Goal is optional/);
});

test("default landing resolves to Today; deep links and notification destinations preserved", async () => {
  const [index, today, guard] = await Promise.all([
    read("src/routes/index.tsx"),
    read("src/routes/_authenticated/today.tsx"),
    read("src/routes/_authenticated/route.tsx"),
  ]);
  // Signed-in root → /today, and /today → the Today daily screen for fitness users (Challenge only
  // remains the fallback for challenge-only "core" accounts that have no daily screen).
  assert.match(index, /if \(data\.session\) throw redirect\(\{ to: "\/today", replace: true \}\)/);
  assert.match(today, /throw redirect\(\{ to: "\/bulk", replace: true \}\)/);
  assert.match(today, /accountProductMode\(memberships\) === "core"[\s\S]*to: "\/challenge"/);
  // Deep links / notification destinations are preserved through the auth guard.
  assert.match(guard, /rememberDestination\(destination\)/);
  assert.match(guard, /sanitizeDestination\(location\.href\)/);
  assert.match(
    guard,
    /redirect\(\{\s*to: "\/auth",\s*search: destination \? \{ redirect: destination \} : \{\},\s*replace: true/,
  );
});

test("bottom navbar is modestly taller with lifted items and preserved safe area + touch targets", async () => {
  const shell = await read("src/components/AppShell.tsx");
  const bar = shell.match(/grid max-w-lg [^`]*pt-2\.5/)[0];
  // Fitness = 4 slots (Today, Challenge, +, Community, Progress); Challenge-only (core) = 2 (Challenge, +).
  // Equal horizontal distribution either way, never an empty slot.
  assert.match(bar, /grid-cols-5/);
  assert.match(bar, /coreNav \? "grid-cols-3" : "grid-cols-5"/);
  assert.match(bar, /items-start/); // items anchored to the top of the bar
  assert.match(bar, /pt-2\.5/); // top gap unchanged, so items are not pushed down
  // Measured: pt-2.5 + pb-1rem lifts items (16px breathing room below vs 8px) while the bar grows
  // 71→79px — items stay at 15px from the top instead of dropping to 19px (pt-3.5 regressed that).
  assert.match(bar, /pb-\[max\(1rem,env\(safe-area-inset-bottom\)\)\]/); // taller + safe area preserved
  assert.match(shell, /h-\[52px\] w-\[52px\] place-items-center rounded-full bg-primary/); // + prominence
  assert.match(shell, /min-h-11/); // 44px+ touch targets
});

test("product areas expose distinct contextual destinations and preserve legacy/public data paths", async () => {
  const [shell, nav, more, today, productNavigation, progress, profile] = await Promise.all([
    read("src/components/AppShell.tsx"),
    read("src/lib/main-navigation.ts"),
    read("src/routes/_authenticated/bulk/more.tsx"),
    read("src/routes/_authenticated/bulk/index.tsx"),
    read("src/lib/product-navigation.ts"),
    read("src/routes/_authenticated/bulk/progress.tsx"),
    read("src/routes/_authenticated/profile.tsx"),
  ]);
  // The three bottom tabs (+ is an action); Training/Meals/Goal/Check-In/Payments/You are not tabs.
  assert.deepEqual(
    [...nav.matchAll(/label: "([^"]+)", to:/g)].map((m) => m[1]),
    ["Today", "Challenge", "Community", "Progress"],
  );
  assert.doesNotMatch(nav, /label: "(Training|Meals|Goal|Check-In|Payments)"/);
  assert.doesNotMatch(more, /to="\/bulk\/(?:progress|check-in)"/);
  assert.match(more, /NutritionTargetsEditor/);
  assert.doesNotMatch(more, /Weekly check-ins|LineChart/);
  assert.doesNotMatch(more, /Progress history/);
  assert.doesNotMatch(more, /to: "\/bulk\/(?:history|training\/history)"/);
  // Progress is a bottom tab; its sub-screens are reached from Progress's in-page rows.
  assert.match(nav, /to: "\/bulk\/progress"/);
  assert.match(progress, /to="\/bulk\/check-in"/);
  // Goal settings (/bulk/more) is reached from the Settings screen now.
  assert.match(await read("src/routes/_authenticated/profile_.settings.tsx"), /to: "\/bulk\/more"/);
  assert.match(productNavigation, /pathname\.startsWith\("\/bulk\/prs"\)/);
  assert.doesNotMatch(shell, /location\.reload/);
  assert.doesNotMatch(shell, /hash: "(?:plan|presets)"/);

  // Today is logging only: the public Training card lives in the Training area.
  assert.match(today, /plan\.data\?\.name/);
  assert.doesNotMatch(today, /WORKOUT_TYPES\.map|MEAL_PLANS/);

  assert.match(shell, /hasFitnessTools/);
  assert.doesNotMatch(shell, /PUBLIC_BULK_NAV|LEGACY_BULK_NAV/);
});

test("authenticated routes keep the document title fixed to Tempo", async () => {
  const routeRoot = new URL("../src/routes/_authenticated/", import.meta.url);
  const routeFiles = (await readdir(routeRoot, { recursive: true })).filter((file) =>
    file.endsWith(".tsx"),
  );

  for (const file of routeFiles) {
    const source = await read(`src/routes/_authenticated/${file}`);
    const documentTitles = [...source.matchAll(/\{\s*title:\s*"([^"]+)"\s*\}/g)].map(
      (match) => match[1],
    );
    const previewTitles = [
      ...source.matchAll(/property:\s*"og:title",\s*content:\s*"([^"]+)"/g),
    ].map((match) => match[1]);
    assert.ok(
      documentTitles.every((title) => title === "Tempo"),
      `${file} overrides the document title with ${documentTitles.join(", ")}`,
    );
    assert.ok(
      previewTitles.every((title) => title === "Tempo"),
      `${file} overrides the preview title with ${previewTitles.join(", ")}`,
    );
  }

  const root = await read("src/routes/__root.tsx");
  assert.match(root, /\{ title: "Tempo" \}/);
  assert.match(root, /property: "og:title", content: "Tempo"/);
  assert.match(root, /name: "twitter:title", content: "Tempo"/);
  assert.match(
    root,
    /property: "og:image"[\s\S]*content: "https:\/\/trexavlaka\.lovable\.app\/icons\/challenge-512\.png"/,
  );
  assert.doesNotMatch(root, /id-preview-|lean bulk tracker/i);
  const index = await read("src/routes/index.tsx");
  assert.match(index, /\{ title: "Tempo" \}/);
  assert.doesNotMatch(index, /lean bulk tracker/i);
});

test("navigation prefetch removes avoidable sequential reads", async () => {
  const challenge = await read("src/lib/challenge.ts");
  assert.match(challenge, /challenges!inner/);
  assert.match(challenge, /accountAuthorization\(userId, check\)/);
  const auth = await read("src/lib/auth.ts");
  assert.match(auth, /function accountAuthorization[\s\S]*?auth\.getSession\(\)/);
  assert.doesNotMatch(
    challenge,
    /auth\.getUser\(\)[\s\S]*challenge_members[\s\S]*\.from\("challenges"\)/,
  );
  const store = await read("src/lib/store.ts");
  assert.match(store, /export function prefetchBulk/);
  assert.match(store, /Promise\.all\(\[/);
  const home = await read("src/routes/_authenticated/challenge/index.tsx");
  assert.match(home, /prefetchQuery\(weeksQueryOptions/);
  assert.match(home, /prefetchQuery\(paymentsQueryOptions/);
  const root = await read("src/routes/__root.tsx");
  assert.match(root, /authenticatedUserChanged\(previousUserId\.current, nextUserId\)/);
  assert.match(root, /resetUserScopedQueries\(queryClient\)/);
  assert.doesNotMatch(root, /removeQueries\(/);
});

test("Bulk History uses stored snapshots and labels legacy meal limitations", async () => {
  const source = await read("src/routes/_authenticated/bulk/history.tsx");
  assert.match(source, /day\?\.mealSnapshot \?\? configuredPlan/);
  assert.match(source, /Plan foods only/);
  assert.match(source, /Plan foods only · individual meals weren’t recorded/);
  assert.match(source, /No workout was logged/);
  assert.match(source, /No nutrition was logged/);
});

test("OneSignal worker remains push-only without private application caching", async () => {
  const worker = await read("public/OneSignalSDKWorker.js");
  assert.match(worker, /OneSignalSDK\.sw\.js/);
  assert.doesNotMatch(worker, /addEventListener\s*\(\s*["']fetch/);
  assert.doesNotMatch(worker, /caches\./);
});
