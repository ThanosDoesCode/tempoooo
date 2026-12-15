import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import * as query from "@tanstack/react-query";
import * as notifications from "../src/lib/account-notification-model.ts";
import * as network from "../src/lib/network-errors.ts";
import { authenticatedUserChanged, resetUserScopedQueries } from "../src/lib/query-cancellation.ts";
import { deferred, walk } from "./account-ui-fixture.mjs";
import { presentationComponent } from "./presentation-component-fixture.mjs";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const event = (id, event_type = "friend_request_received", extra = {}) => ({
  id,
  event_type,
  actor_username: "fixture_friend",
  created_at: "2026-01-01T10:00:00Z",
  read_at: null,
  ...extra,
});
const pendingInvite = (id) => ({ invitation_id: id, expires_at: "2099-01-01T00:00:00Z" });

async function until(check) {
  for (let i = 0; i < 80 && !check(); i++) await setImmediate();
  assert.ok(check(), "Expected observer transition");
}

function fixture(t) {
  const client = new query.QueryClient();
  const calls = [];
  const mounted = new Map();
  let active;
  let pathname = "/bulk/training";
  let owner = A;
  let response = (kind, id) => (kind === "inbox" ? [event(id)] : []);
  const react = {
    useState: (value) => [typeof value === "function" ? value() : value, () => {}],
    useRef: (current) => ({ current }),
    useEffect() {},
  };
  const reactQuery = {
    ...query,
    useQueryClient: () => client,
    useQuery(authoredOptions) {
      // The fixture owns disposal. Avoid retention timers on detached test queries, while
      // keeping the authored staleTime, retries, enabled state and query functions.
      const options = { ...authoredOptions, gcTime: Infinity };
      const key = JSON.stringify(options.queryKey);
      active.used.add(key);
      if (!active.observers.has(key)) {
        const observer = new query.QueryObserver(client, options);
        active.observers.set(key, { observer, dispose: observer.subscribe(() => {}) });
      }
      const { observer } = active.observers.get(key);
      observer.setOptions(options);
      return observer.getCurrentResult();
    },
  };
  const auth = presentationComponent("src/lib/auth.ts", {
    react,
    "@tanstack/react-query": query,
    "@/integrations/supabase/client": { supabase: {} },
    "@/lib/browser-data": {},
    "@/lib/network-errors": network,
    "./in-app-back": { observeNavigationIdentity() {} },
  });
  auth.observeAuthIdentity(owner);
  const authHooks = { ...auth, useAuth: () => ({ user: owner ? { id: owner } : null }) };
  const read =
    (kind) =>
    async ({ data: { expectedUserId } }) => {
      assert.equal(expectedUserId, owner, "transport belongs to the current account");
      calls.push({ kind, owner: expectedUserId });
      return response(kind, expectedUserId);
    };
  const transport = {
    listAccountNotifications: read("inbox"),
    listMyChallengeInvitations: read("invitations"),
  };
  const hooks = {
    react,
    "@tanstack/react-query": reactQuery,
    "./auth": authHooks,
    "./privileged-rpcs.functions": transport,
    "./network-errors": network,
  };
  const invitations = presentationComponent("src/lib/challenge-invitations.ts", hooks);
  const inbox = presentationComponent("src/lib/account-notifications.ts", {
    ...hooks,
    "./challenge-invitations": invitations,
    "./account-notification-model": notifications,
  });
  const bell = presentationComponent("src/components/NotificationBell.tsx", {
    "@tanstack/react-router": { Link: "Link", useLocation: () => ({ pathname }) },
    "lucide-react": { Bell: "Bell" },
    "@/lib/account-notifications": inbox,
  }).NotificationBell;
  const inboxPage = presentationComponent("src/routes/_authenticated/notifications.tsx", {
    "@tanstack/react-router": { createFileRoute: () => (opts) => opts },
    "@/components/AppShell": { AppShell: ({ children }) => children, PageHeader: bell },
    "@/components/AccountNotificationInbox": presentationComponent(
      "src/components/AccountNotificationInbox.tsx",
      {
        react,
        "@tanstack/react-query": reactQuery,
        "@tanstack/react-router": { useNavigate: () => () => {} },
        "./ChallengeInvitations": { ChallengeInvitationList: "ChallengeInvitations" },
        "@/lib/account-notifications": inbox,
        "@/lib/account-notification-model": notifications,
        "@/integrations/supabase/client": { supabase: {} },
      },
    ),
  }).Route.component;
  // Evaluate the authored components, retaining real subscriptions for only the query hooks
  // reached by each rendered consumer. This drives mount/unmount without a browser renderer.
  function render(name, component) {
    if (!mounted.has(name)) mounted.set(name, { observers: new Map() });
    const mount = mounted.get(name);
    active = mount;
    mount.used = new Set();
    const nodes = [...walk(component())];
    for (const [key, { dispose }] of mount.observers) {
      if (mount.used.has(key)) continue;
      dispose();
      mount.observers.delete(key);
    }
    active = undefined;
    return nodes;
  }
  t.after(() => {
    for (const mount of mounted.values()) {
      for (const { dispose } of mount.observers.values()) dispose();
    }
    client.clear();
  });
  const eventKey = (id = owner) => ["account-notifications", id];
  const inviteKey = (id = owner) => ["challenge-invitations", "mine", id];
  return {
    client,
    calls,
    auth,
    eventKey,
    inviteKey,
    bell(path = pathname) {
      pathname = path;
      const nodes = render("bell", bell);
      return {
        link: nodes.find((x) => x.type === "Link"),
        badge: nodes.find((x) => x.type === "span"),
      };
    },
    page() {
      pathname = "/notifications";
      return render("page", inboxPage);
    },
    keepInvitationsActive: () =>
      render("independent-invitations", () => {
        invitations.useChallengeInvitations();
      }),
    count: (key) =>
      client.getQueryCache().find({ queryKey: key, exact: true })?.getObserversCount() ?? 0,
    respond(handler) {
      response = handler;
    },
    switchTo(next) {
      const previous = owner;
      owner = next;
      auth.observeAuthIdentity(next);
      if (authenticatedUserChanged(previous, next)) resetUserScopedQueries(client);
    },
  };
}

test("a cold hidden Training bell mounts no notification observers and makes no requests", async (t) => {
  const f = fixture(t);
  assert.equal(f.bell("/bulk/training").link, undefined);
  await setImmediate();
  const actual = {
    inbox: f.count(f.eventKey()),
    invitations: f.count(f.inviteKey()),
    calls: f.calls.length,
  };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { inbox: 0, invitations: 0, calls: 0 });
  assert.equal(f.client.getQueryCache().getAll().length, 0);
});

test("exact visibility and one trailing slash preserve active subscriptions and the accessible link", async (t) => {
  const f = fixture(t);
  const visible = [
    "/bulk",
    "/today",
    "/challenge",
    "/community",
    "/bulk/progress",
    "/progress",
    "/profile",
    "/you",
  ];
  const hidden = [
    "/bulk/workout/session",
    "/onboarding",
    "/bulk-onboarding",
    "/challenge/new",
    "/profile/notifications",
    "/notifications",
    "/bulk/meals/add",
    "/bulk/training",
    "/bulk/progress/strength",
    "/bulk//",
  ];
  f.bell(visible[0]);
  await until(() => f.client.getQueryState(f.eventKey()).status === "success");
  for (const path of visible.flatMap((p) => [p, p + "/"])) {
    const { link, badge } = f.bell(path);
    assert.equal(link.props.to, "/notifications", path);
    assert.equal(link.props.preload, "intent", path);
    assert.equal(link.props["aria-label"], "Notifications, 1 unread", path);
    assert.equal(badge.props["aria-hidden"], "true", path);
    assert.equal(f.count(f.eventKey()), 1, path);
    assert.equal(f.count(f.inviteKey()), 1, path);
  }
  for (const path of hidden) {
    assert.equal(f.bell(path).link, undefined, path);
    assert.equal(f.count(f.eventKey()), 0, path);
    assert.equal(f.count(f.inviteKey()), 0, path);
  }
  assert.equal(f.calls.length, 2);
});

test("visible to hidden to visible releases observers, reuses fresh cache and refetches stale data", async (t) => {
  const f = fixture(t);
  f.bell("/bulk");
  await until(() => f.client.getQueryState(f.inviteKey()).status === "success");
  const cached = f.client.getQueryData(f.eventKey());
  f.bell("/bulk/training");
  assert.equal(f.count(f.eventKey()), 0);
  assert.equal(f.count(f.inviteKey()), 0);
  assert.equal(f.client.getQueryData(f.eventKey()), cached);
  f.bell("/bulk/progress");
  assert.equal(f.calls.length, 2);
  for (const key of [f.eventKey(), f.inviteKey()]) {
    const data = f.client.getQueryData(key);
    f.client.setQueryData(key, data, { updatedAt: Date.now() - 31_000 });
  }
  f.bell("/bulk/training");
  f.bell("/bulk");
  await until(
    () => f.calls.length === 4 && f.client.getQueryState(f.eventKey()).fetchStatus === "idle",
  );
  assert.equal(f.count(f.eventKey()), 1);
  assert.equal(f.count(f.inviteKey()), 1);
});

test("the active inbox keeps an authorized in-flight request after its header bell becomes hidden", async (t) => {
  const f = fixture(t);
  const reply = deferred();
  f.respond((kind) => (kind === "inbox" ? reply.promise : reply.promise.then(() => [])));
  f.bell("/bulk");
  await until(() => f.calls.length === 2);
  const nodes = f.page();
  f.bell("/notifications");
  assert.ok(nodes.some((x) => x.props["aria-label"] === "Loading notifications"));
  assert.equal(f.count(f.eventKey()), 1, "only the inbox consumer");
  assert.equal(f.count(f.inviteKey()), 1, "only the inbox consumer");
  assert.equal(f.client.getQueryState(f.eventKey()).fetchStatus, "fetching");
  assert.equal(f.calls.length, 2);
  reply.resolve([event("settled")]);
  await until(() => f.client.getQueryState(f.eventKey()).status === "success");
  assert.equal(f.client.getQueryData(f.eventKey())[0].id, "settled");
  assert.equal(f.page().filter((node) => node.type === "article").length, 1);
  assert.equal(f.calls.length, 2);
});

test("hiding the bell leaves a separate invitation-only consumer working", async (t) => {
  const f = fixture(t);
  const reply = deferred();
  f.respond((kind) => (kind === "invitations" ? reply.promise : []));
  f.keepInvitationsActive();
  f.bell("/bulk");
  await until(() => f.calls.length === 2);
  assert.equal(f.count(f.inviteKey()), 2);
  f.bell("/bulk/training");
  assert.equal(f.count(f.eventKey()), 0);
  assert.equal(f.count(f.inviteKey()), 1);
  reply.resolve([pendingInvite("existing")]);
  await until(() => f.client.getQueryState(f.inviteKey()).status === "success");
  assert.equal(f.client.getQueryData(f.inviteKey())[0].invitation_id, "existing");
  assert.equal(f.calls.length, 2);
});

for (const [label, sequence] of [
  ["A → B", [B]],
  ["A → B → A", [B, A]],
  ["logout", [null]],
]) {
  test(`late responses cannot restore a previous bell query after ${label}`, async (t) => {
    const f = fixture(t);
    const old = deferred();
    f.respond(() => old.promise);
    f.bell("/bulk");
    await until(() => f.calls.length === 2);
    f.bell("/bulk/training");
    for (const owner of sequence) f.switchTo(owner);
    f.respond((kind, owner) => (kind === "inbox" ? [event("current:" + owner)] : []));
    f.bell("/bulk");
    const replacement = sequence.at(-1);
    if (replacement) {
      await until(() => f.client.getQueryState(f.eventKey()).status === "success");
    } else {
      assert.equal(f.client.getQueryState(f.eventKey()).fetchStatus, "idle");
    }
    old.resolve([event("obsolete")]);
    await setImmediate();
    assert.deepEqual(
      f.calls.map(({ owner }) => owner),
      replacement ? [A, A, replacement, replacement] : [A, A],
    );
    assert.equal(
      f.client.getQueryData(f.eventKey())?.[0]?.id,
      replacement ? "current:" + replacement : undefined,
    );
    if (replacement !== A) assert.equal(f.client.getQueryData(f.eventKey(A)), undefined);
    if (!replacement) assert.equal(f.bell().link.props["aria-label"], "Notifications");
  });
}

test("same-user token refresh retains the revision and the warm badge even across hidden navigation", async (t) => {
  const f = fixture(t);
  f.bell("/bulk");
  await until(() => f.client.getQueryState(f.eventKey()).status === "success");
  const revision = f.auth.captureAuthIdentity();
  const data = f.client.getQueryData(f.eventKey());
  f.bell("/bulk/training");
  f.switchTo(A);
  assert.equal(f.auth.captureAuthIdentity(), revision);
  assert.equal(f.client.getQueryData(f.eventKey()), data);
  assert.equal(f.bell("/bulk").link.props["aria-label"], "Notifications, 1 unread");
  assert.equal(f.calls.length, 2);
});

test("loading and exhausted network retries keep the visible link and independent invitation count", async (t) => {
  const f = fixture(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const gate = deferred();
  f.respond((kind) => (kind === "inbox" ? gate.promise : [pendingInvite("pending")]));
  assert.equal(f.bell("/bulk").link.props["aria-label"], "Notifications");
  assert.equal(f.client.getQueryState(f.eventKey()).status, "pending");
  await until(() => f.client.getQueryState(f.inviteKey()).status === "success");
  gate.reject(new TypeError("Failed to fetch"));
  for (const attempt of [0, 1]) {
    await until(() => f.client.getQueryState(f.eventKey()).fetchFailureCount === attempt + 1);
    t.mock.timers.tick(network.readRetryDelay(attempt));
  }
  await until(() => f.client.getQueryState(f.eventKey()).status === "error");
  assert.equal(f.calls.filter(({ kind }) => kind === "inbox").length, 3);
  assert.equal(f.bell().link.props["aria-label"], "Notifications, 1 unread");
});

test("the visible badge retains actionable, expired, accepted and declined invitation and friend semantics", async (t) => {
  const f = fixture(t);
  const rows = [
    event("received", "challenge_invitation_received", { invitation_id: "pending" }),
    event("expired", "challenge_invitation_received", {
      invitation_id: "expired",
      read_at: "read",
    }),
    event("accepted", "challenge_invitation_accepted"),
    event("declined", "challenge_invitation_declined"),
    event("friend-request"),
    event("friend-accepted", "friend_request_accepted", { read_at: "read" }),
  ];
  f.respond((kind) =>
    kind === "inbox"
      ? rows
      : [
          pendingInvite("pending"),
          { invitation_id: "expired", expires_at: "2001-01-01T00:00:00Z" },
        ],
  );
  f.bell("/bulk");
  await until(
    () =>
      f.client.getQueryState(f.eventKey()).status === "success" &&
      f.client.getQueryState(f.inviteKey()).status === "success",
  );
  assert.equal(f.bell().link.props["aria-label"], "Notifications, 4 unread");
  // An actionable invite stays counted after its received event has a read receipt.
  f.client.setQueryData(
    f.eventKey(),
    rows.map((row) => (row.id === "received" ? { ...row, read_at: "read" } : row)),
  );
  assert.equal(f.bell().link.props["aria-label"], "Notifications, 4 unread");
  f.client.setQueryData(f.inviteKey(), []);
  assert.equal(f.bell().link.props["aria-label"], "Notifications, 3 unread");
  f.client.setQueryData(
    f.eventKey(),
    Array.from({ length: 101 }, (_, i) => event("unique-" + i)),
  );
  const capped = f.bell();
  assert.equal(capped.link.props["aria-label"], "Notifications, 101 unread");
  assert.equal(capped.badge.props.children, "99+");
  assert.deepEqual(f.calls, [
    { kind: "inbox", owner: A },
    { kind: "invitations", owner: A },
  ]);
});
