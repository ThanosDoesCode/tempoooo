import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import * as query from "@tanstack/react-query";
import { clearAccountScopedBrowserData } from "../src/lib/browser-data.ts";
import * as source from "../src/lib/source-sync.ts";
import * as synchronization from "../src/lib/account-notification-sync.ts";
import * as models from "../src/lib/account-notification-model.ts";
import { resetUserScopedQueries } from "../src/lib/query-cancellation.ts";
import { accountReadFixture, presentationComponent } from "./presentation-component-fixture.mjs";
import { accountUI, deferred } from "./account-ui-fixture.mjs";

const A = "owner-a";
const B = "owner-b";
const invitation = {
  invitation_id: "fixture-invite",
  challenge_id: "fixture-challenge",
  challenge_name: "Fixture Challenge",
  inviter_username: "fixture_sender",
  weekly_target_km: 15,
  duration_weeks: 8,
  expires_at: "2030-01-08T12:00:00Z",
};

const event = (id, owner) => ({
  id,
  recipient_user_id: owner,
  challenge_id: "fixture-challenge",
  event_type: "challenge_invitation_accepted",
  created_at: "2026-12-14T12:00:00Z",
  read_at: null,
});
async function until(predicate) {
  for (let turn = 0; turn < 80; turn++) {
    if (predicate()) return;
    await setImmediate();
  }
  assert.ok(predicate(), "Expected an observable lifecycle transition");
}

function fixture(t) {
  const calls = [];
  const client = new query.QueryClient({
    defaultOptions: { queries: { gcTime: Infinity, retry: false } },
  });
  client.mount();
  const auth = accountReadFixture(A);
  let owner = A;
  const useAuth = () => ({ user: owner ? { id: owner } : null, ready: true });
  client.setQueryData(["authenticated-user"], { id: owner });
  const switchTo = (next) => {
    owner = next;
    auth.observeAuthIdentity(next);
    clearAccountScopedBrowserData(null, null);
    resetUserScopedQueries(client);
    client.setQueryData(["authenticated-user"], { id: next });
  };
  const action = (name) => {
    const reply = deferred();
    calls.push({ name, owner, reply });
    return reply.promise;
  };
  const viewModules = {
    "@/lib/auth": { ...auth, useAuth },
    "@tanstack/react-query": { ...query, useQueryClient: () => client },
    "@/lib/source-sync": source,
    "@/lib/account-notification-sync": synchronization,
    "@tanstack/react-router": {
      useNavigate: () => async (target) => calls.push({ name: "navigate", owner, target }),
    },
    "@/lib/privileged-rpcs.functions": {
      acceptChallengeInvitationById: () => action("accept"),
      declineChallengeInvitation: () => action("decline"),
    },
  };
  const observe = (key, read, initial) => {
    client.setQueryData(key, initial);
    const observer = new query.QueryObserver(client, {
      queryKey: key,
      queryFn: read,
      staleTime: Infinity,
    });
    t.after(observer.subscribe(() => {}));
    return observer;
  };
  const inviteResult = { data: [invitation], isLoading: false, isError: false };
  const notificationRows = { data: [event("notification-a", A)], isLoading: false, isError: false };
  const invitationUI = () =>
    accountUI(
      "src/components/ChallengeInvitations.tsx",
      "ChallengeInvitationList",
      {
        ...viewModules,
        "@/lib/challenge-invitations": {},
        "@/components/ChallengeInvitationDetails": {
          ChallengeInvitationDetails: "InvitationDetails",
        },
      },
      { inbox: true, invitations: inviteResult },
    );
  const inboxUI = () =>
    accountUI("src/components/AccountNotificationInbox.tsx", "AccountNotificationInbox", {
      ...viewModules,
      "./ChallengeInvitations": { ChallengeInvitationList: "ChallengeInvitations" },
      "@/lib/account-notifications": {
        useNotificationInbox: () => ({ events: notificationRows, invitations: inviteResult }),
      },
      "@/lib/account-notification-model": models,
      "@/integrations/supabase/client": { supabase: { rpc: () => action("mark-read") } },
    });
  t.after(() => {
    client.unmount();
    client.clear();
  });
  return {
    calls,
    client,
    auth,
    useAuth,
    switchTo,
    viewModules,
    observe,
    inviteResult,
    notificationRows,
    invitationUI,
    inboxUI,
    action,
  };
}

test("accepted invitation releases pending and navigates after a held Challenge reader reaches its reconciliation deadline", async (t) => {
  const f = fixture(t);
  const timers = new Map();
  t.mock.method(query.timeoutManager, "setTimeout", (callback, delay) => {
    assert.equal(delay, 8_000);
    const handle = Symbol("sync-deadline");
    timers.set(handle, callback);
    return handle;
  });
  t.mock.method(query.timeoutManager, "clearTimeout", (handle) => timers.delete(handle));
  const held = deferred();
  const challenge = f.observe(["challenge", A], () => held.promise, {});
  const streak = f.observe(["streak", A, "current"], async () => ({ rev: 2 }), { rev: 1 });
  const ui = f.invitationUI();
  ui.button("Accept").props.onClick();
  f.calls[0].reply.resolve({});
  await until(() => challenge.getCurrentResult().isFetching);
  assert.equal(ui.button("Working").props.disabled, true);
  await until(() => streak.getCurrentResult().data.rev === 2);
  // Fire the real bounded helper's deadline, without resolving the held Challenge transport.
  for (const timeout of [...timers.values()]) timeout();
  await ui.flush();
  assert.ok(
    f.calls.some((item) => item.name === "navigate"),
    "acknowledgement must not wait on the held Challenge transport",
  );
  assert.equal(ui.button("Accept").props.disabled, false);
  assert.equal(challenge.getCurrentResult().isFetching, true);
  assert.equal(f.calls.filter((item) => item.name === "accept").length, 1);
  held.resolve({});
});

test("decline acknowledges once and leaves a sync notice after the last invitation disappears", async (t) => {
  const f = fixture(t);
  const inbox = f.inboxUI();
  const invitations = f.invitationUI();
  const invites = f.observe(
    ["challenge-invitations", "mine", A],
    async () => {
      f.inviteResult.data = [];
      return [];
    },
    [invitation],
  );
  const failed = f.observe(
    ["account-notifications", A, "history"],
    async () => {
      await until(() => invites.getCurrentResult().data.length === 0);
      throw new Error("offline fixture");
    },
    [],
  );
  assert.equal(inbox.find("ChallengeInvitations").length, 1);
  invitations.button("Decline").props.onClick();
  f.calls[0].reply.resolve({});
  await until(() => failed.getCurrentResult().isError);
  await invitations.flush();
  assert.equal(f.calls.filter((item) => item.name === "decline").length, 1);
  assert.doesNotMatch(invitations.text(), /could not be declined/i);
  assert.match(invitations.text(), /Invitation declined. Refresh to sync notifications/);
  assert.equal(
    inbox.find("ChallengeInvitations").length,
    1,
    "the notice owner must stay mounted in Inbox",
  );
});

for (const kind of ["inbox", "invitation"]) {
  for (const returnToA of [false, true]) {
    test(`${kind} discards a held acknowledgement across A to ${returnToA ? "B to A" : "B"} without unlocking its replacement`, async (t) => {
      const f = fixture(t);
      const oldLabel = kind === "inbox" ? "Open Challenge" : "Accept";
      const inFlight = kind === "inbox" ? oldLabel : "Working";
      const ui = kind === "inbox" ? f.inboxUI() : f.invitationUI();
      const invalidations = t.mock.method(f.client, "invalidateQueries");
      ui.button(oldLabel).props.onClick();
      assert.equal(ui.button(inFlight).props.disabled, true);
      f.switchTo(B);
      if (returnToA) f.switchTo(A);
      const replacementOwner = returnToA ? A : B;
      f.notificationRows.data = [event("notification-new", replacementOwner)];
      if (kind === "invitation")
        f.inviteResult.data = [{ ...invitation, invitation_id: "new-invite" }];
      await ui.flush();
      if (inboxButtonIsDisabled(ui, oldLabel)) {
        // Preserve the fact that the old candidate can leave the pending lock in place.
        f.calls[0].reply.resolve({ data: true });
        await ui.flush();
        assert.fail("the old visit retained the action lock after the identity changed");
      }
      ui.button(oldLabel).props.onClick();
      assert.equal(f.calls.length, 2);
      f.calls[0].reply.resolve({ data: true });
      await ui.flush();
      assert.equal(ui.button(inFlight).props.disabled, true);
      assert.equal(invalidations.mock.callCount(), 0);
      assert.equal(
        f.calls.some((item) => item.name === "navigate"),
        false,
      );
      assert.doesNotMatch(ui.text(), /refresh to sync|could not/i);
      f.calls[1].reply.resolve({ data: true });
      await ui.flush();
      assert.equal(f.calls.filter((item) => item.name === "navigate").length, 1);
    });
  }
}
function inboxButtonIsDisabled(ui, label) {
  return (
    ui.find("button").some((node) => node.props.disabled) &&
    (label === "Accept" || ui.button(label).props.disabled)
  );
}

for (const returnToA of [false, true]) {
  test(`Community refuses held relationship acknowledgement before refresh after A to ${returnToA ? "B to A" : "B"}`, async (t) => {
    const f = fixture(t);
    const invalidations = t.mock.method(f.client, "invalidateQueries");
    const api = presentationComponent("src/lib/community-query.ts", {
      "@/integrations/supabase/client": {
        supabase: { rpc: async () => f.action("community-accept") },
      },
      "@tanstack/react-query": query,
      "./auth": f.auth,
      "./network-errors": {},
      "./source-sync.ts": source,
      "./account-notification-sync.ts": synchronization,
    });
    let refreshes = 0;
    const ui = accountUI(
      "src/components/Community.tsx",
      "CommunityActions",
      {
        ...f.viewModules,
        "@/lib/community-query": {
          ...api,
          refreshCommunity(...args) {
            refreshes++;
            return api.refreshCommunity(...args);
          },
        },
        "./ui/alert-dialog": {},
        "./ui/drawer": {},
        "./ui/tabs": {},
        "./MainPageHeader": {},
        "./CommunityActivityFeed": {},
        "./CommunityLeaderboard": {},
        "./HistoryBackLink": {},
        "./ui-kit": {},
      },
      {
        person: {
          user_id: "friend",
          username: "case_user",
          relationship_state: "incoming_pending",
          request_id: "fixture-token",
        },
      },
    );
    ui.button("Accept").props.onClick();
    await until(() => f.calls.length === 1);
    f.switchTo(B);
    if (returnToA) f.switchTo(A);
    f.calls[0].reply.resolve({ error: null });
    await ui.flush();
    assert.equal(refreshes, 0);
    assert.equal(invalidations.mock.callCount(), 0);
    assert.doesNotMatch(ui.text(), /Friend request accepted/);
  });
}
