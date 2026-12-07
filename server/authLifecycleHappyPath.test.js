/**
 * Auth lifecycle happy paths for invite preview/accept and pairing redeem.
 * Uses the in-memory auth store only (forces empty Firebase env like teamsApi).
 */
process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
process.env.FIREBASE_PROJECT_ID = "";
process.env.FIREBASE_CLIENT_EMAIL = "";
process.env.FIREBASE_PRIVATE_KEY = "";
process.env.RESEND_API_KEY = "";

import test from "node:test";
import assert from "node:assert/strict";

const {
  authHandlers,
  COLLECTIONS,
  canSeedHumanBearerAuthForServerTests,
  getDoc,
  queryDocs,
  setDoc,
  seedActiveHumanBearerForServerTests,
  seedPendingInviteForServerTests,
  seedRosterMemberForServerTests,
  setSendEmailForServerTests,
  setVerifyIdTokenForServerTests,
} = await import("../authService.js");
import { volunteerIdentityClaimId } from "./volunteerIdentity.js";

const createSession = () => ({
  destroy(callback) {
    callback?.();
  },
  regenerate(callback) {
    delete this.auth;
    callback?.();
  },
});

const createReq = ({
  params = {},
  headers = {},
  session = createSession(),
  body = {},
  query = {},
} = {}) => ({
  params,
  headers,
  session,
  body,
  query,
});

const createRes = () => {
  const res = {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
    set() {
      return this;
    },
    setHeader() {
      return this;
    },
  };
  return res;
};

const skipUnlessInMemoryAuth = (t) => {
  if (!canSeedHumanBearerAuthForServerTests()) {
    t.skip("Auth happy-path tests seed in-memory auth only.");
    return true;
  }
  return false;
};

const createAdminContext = async (suffix) => {
  const session = createSession();
  const seedReq = createReq({ session });
  const { humanApiToken, churchId } = await seedActiveHumanBearerForServerTests(
    {
      req: seedReq,
      userId: `happy_admin_${suffix}`,
      email: `happy-admin-${suffix}@example.com`,
      churchId: `happy_church_${suffix}`,
      role: "admin",
      appAccess: "full",
    },
  );
  await setDoc(
    COLLECTIONS.churches,
    churchId,
    { serviceTimeZone: "UTC" },
    { merge: true },
  );
  const meRes = createRes();
  await authHandlers.getAuthMe(
    createReq({
      session,
      headers: { authorization: `Bearer ${humanApiToken}` },
    }),
    meRes,
  );
  return {
    churchId,
    headers: {
      authorization: `Bearer ${humanApiToken}`,
      "x-csrf-token": String(meRes.payload?.csrfToken || ""),
    },
    session,
  };
};

const callHandler = async (
  handler,
  { context, params = {}, body = {}, query = {} },
) => {
  const res = createRes();
  await handler(
    createReq({
      params: { churchId: context.churchId, ...params },
      headers: context.headers,
      session: context.session,
      body,
      query,
    }),
    res,
  );
  return res;
};

test("getInvitePreview returns church name for a pending invite", async (t) => {
  if (skipUnlessInMemoryAuth(t)) return;

  const { token, churchName } = await seedPendingInviteForServerTests({
    churchId: "happy_invite_preview_church",
    churchName: "Happy Preview Church",
    email: "preview-invitee@example.com",
    token: "happy-preview-token-1",
  });

  const res = createRes();
  await authHandlers.getInvitePreview(createReq({ query: { token } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload?.success, true);
  assert.equal(res.payload?.churchName, churchName);
});

test("Controller None invite preserves independent permissions through acceptance and bootstrap", async (t) => {
  if (skipUnlessInMemoryAuth(t)) return;

  const email = "accept-invitee@example.com";
  const churchId = "happy_invite_accept_church";
  const teamId = "happy_invite_worship_team";
  const secondTeamId = "happy_invite_av_team";
  await setDoc(COLLECTIONS.teams, teamId, {
    teamId,
    churchId,
    name: "Worship",
    memberIds: [],
  });
  await setDoc(COLLECTIONS.teams, secondTeamId, {
    teamId: secondTeamId,
    churchId,
    name: "AV",
    memberIds: [],
  });
  await setDoc(COLLECTIONS.teams, "happy_invite_foreign_team", {
    teamId: "happy_invite_foreign_team",
    churchId: "another_church",
    name: "Foreign team",
    memberIds: [],
  });
  const accessAdminSession = createSession();
  const { humanApiToken: accessAdminToken } =
    await seedActiveHumanBearerForServerTests({
      req: createReq({ session: accessAdminSession }),
      userId: "happy_admin_member_scope_update",
      email: "happy-admin-member-scope-update@example.com",
      churchId,
      role: "admin",
      appAccess: "full",
    });
  const accessAdminMe = createRes();
  await authHandlers.getAuthMe(
    createReq({
      session: accessAdminSession,
      headers: { authorization: `Bearer ${accessAdminToken}` },
    }),
    accessAdminMe,
  );
  const accessAdminContext = {
    churchId,
    session: accessAdminSession,
    headers: {
      authorization: `Bearer ${accessAdminToken}`,
      "x-csrf-token": String(accessAdminMe.payload?.csrfToken || ""),
    },
  };
  let inviteToken = "";
  setSendEmailForServerTests(async (payload) => {
    if (inviteToken) return;
    inviteToken = decodeURIComponent(
      `${payload.textBody} ${payload.htmlBody}`.match(
        /invite\?token=([^&\s"')]+)/,
      )[1],
    );
  });
  const createdInvite = await callHandler(authHandlers.createInvite, {
    context: accessAdminContext,
    params: { churchId },
    body: {
      email,
      role: "member",
      controllerAccess: "none",
      appAccess: "full",
      permissions: {
        teams: "none",
        services: "view",
        teamScopes: { [teamId]: "edit", [secondTeamId]: "edit" },
      },
    },
  });
  assert.equal(createdInvite.statusCode, 200);
  const inviteId = createdInvite.payload?.invite?.inviteId;
  assert.ok(inviteId);
  assert.ok(inviteToken);
  const pendingInvite = await getDoc(COLLECTIONS.invites, inviteId);
  assert.deepEqual(pendingInvite?.permissions, {
    teams: "none",
    services: "view",
    teamScopes: { [teamId]: "edit", [secondTeamId]: "edit" },
    boards: { moderate: false },
  });

  const updatedInvite = await callHandler(authHandlers.updateInviteAccess, {
    context: accessAdminContext,
    params: { inviteId },
    body: {
      role: "member",
      controllerAccess: "none",
      appAccess: "full",
      permissions: {
        teams: "none",
        services: "view",
        teamScopes: {
          [teamId]: "edit",
          [secondTeamId]: "edit",
          "foreign-or-stale-team": "edit",
          happy_invite_foreign_team: "edit",
        },
      },
    },
  });
  assert.equal(updatedInvite.statusCode, 200);
  assert.deepEqual(updatedInvite.payload?.invite?.permissions, {
    teams: "none",
    services: "view",
    teamScopes: { [teamId]: "edit", [secondTeamId]: "edit" },
    boards: { moderate: false },
  });

  setVerifyIdTokenForServerTests(async (idToken) => {
    assert.equal(idToken, "test-id-token");
    return {
      uid: "firebase_uid_accept_1",
      email,
      name: "Invite Acceptor",
    };
  });

  try {
    const session = createSession();
    const res = createRes();
    await authHandlers.acceptInvite(
      createReq({ session, body: { token: inviteToken, idToken: "test-id-token" } }),
      res,
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.payload?.success, true);
    assert.equal(res.payload?.email, email);
    assert.equal(res.payload?.churchId, churchId);

    const acceptedMembership = await getDoc(
      COLLECTIONS.memberships,
      `${churchId}_firebase_uid_accept_1`,
    );
    assert.deepEqual(acceptedMembership?.permissions, {
      teams: "none",
      services: "view",
      teamScopes: { [teamId]: "edit", [secondTeamId]: "edit" },
      boards: { moderate: false },
    });
    assert.equal(acceptedMembership?.controllerAccess, "none");
    assert.equal(acceptedMembership?.appAccess, "member");
    const memberUpdate = await callHandler(authHandlers.updateMemberAccess, {
      context: accessAdminContext,
      params: { userId: "firebase_uid_accept_1" },
      body: {
        accessRevision: (await callHandler(authHandlers.listChurchMembers, { context: accessAdminContext }))
          .payload.members.find((member) => member.userId === "firebase_uid_accept_1").accessRevision,
        controllerAccess: "none",
        appAccess: "full",
        permissions: {
          teams: "none",
          services: "view",
          teamScopes: {
            [teamId]: "edit",
            [secondTeamId]: "edit",
            "foreign-or-stale-team": "edit",
            happy_invite_foreign_team: "edit",
          },
        },
      },
    });
    assert.equal(memberUpdate.statusCode, 200);
    const updatedMembership = await getDoc(
      COLLECTIONS.memberships,
      `${churchId}_firebase_uid_accept_1`,
    );
    assert.deepEqual(updatedMembership?.permissions, {
      teams: "none",
      services: "view",
      teamScopes: { [teamId]: "edit", [secondTeamId]: "edit" },
      boards: { moderate: false },
    });
    session.auth = {
      sessionKind: "human",
      userId: "firebase_uid_accept_1",
      churchId,
      issuedAt: Date.now(),
    };
    const bootstrapRes = createRes();
    await authHandlers.getAuthMe(createReq({ session }), bootstrapRes);
    assert.deepEqual(bootstrapRes.payload?.permissions, {
      teams: "none",
      services: "view",
      teamScopes: { [teamId]: "edit", [secondTeamId]: "edit" },
      boards: { moderate: false },
    });
    assert.equal(bootstrapRes.payload?.controllerAccess, "none");
    assert.equal(bootstrapRes.payload?.appAccess, "member");
    const unchecked = await callHandler(authHandlers.updateMemberAccess, {
      context: accessAdminContext,
      params: { userId: "firebase_uid_accept_1" },
      body: {
        accessRevision: (await callHandler(authHandlers.listChurchMembers, { context: accessAdminContext }))
          .payload.members.find((member) => member.userId === "firebase_uid_accept_1").accessRevision,
        appAccess: "member",
        permissions: { teams: "none", services: "none", teamScopes: {} },
      },
    });
    assert.equal(unchecked.statusCode, 200);
    assert.deepEqual(
      (await getDoc(
        COLLECTIONS.memberships,
        `${churchId}_firebase_uid_accept_1`,
      ))?.permissions,
      { teams: "none", services: "none", teamScopes: {}, boards: { moderate: false } },
    );
  } finally {
    setVerifyIdTokenForServerTests(null);
    setSendEmailForServerTests(null);
  }
});

test("pending invite access updates race safely with acceptance", async (t) => {
  if (skipUnlessInMemoryAuth(t)) return;
  const context = await createAdminContext("invite_access_race");
  const email = "invite-access-race@example.com";
  const token = "invite-access-race-token";
  const { inviteId } = await seedPendingInviteForServerTests({
    churchId: context.churchId,
    email,
    token,
    controllerAccess: "none",
    permissions: { teams: "none", services: "none", teamScopes: {} },
  });
  setVerifyIdTokenForServerTests(async () => ({
    uid: "invite_access_race_user",
    email,
    name: "Race Recipient",
  }));
  const sentEmails = [];
  setSendEmailForServerTests(async (message) => {
    sentEmails.push(message);
  });

  const updatePromise = callHandler(authHandlers.updateInviteAccess, {
    context,
    params: { inviteId },
    body: {
      role: "member",
      controllerAccess: "none",
      permissions: { teams: "none", services: "edit", teamScopes: {} },
    },
  });
  const acceptResponse = createRes();
  const acceptPromise = authHandlers.acceptInvite(
    createReq({ body: { token, idToken: "race-id-token" } }),
    acceptResponse,
  );
  const [updateResponse] = await Promise.all([updatePromise, acceptPromise]);

  assert.equal(acceptResponse.statusCode, 200);
  const acceptedInvite = await getDoc(COLLECTIONS.invites, inviteId);
  const acceptedMembership = await getDoc(
    COLLECTIONS.memberships,
    `${context.churchId}_invite_access_race_user`,
  );
  assert.equal(acceptedInvite?.status, "accepted");
  assert.equal(acceptedMembership?.controllerAccess, "none");
  assert.equal(acceptedMembership?.appAccess, "member");
  assert.deepEqual(acceptedMembership?.permissions, acceptedInvite?.permissions);
  if (updateResponse.statusCode === 200) {
    assert.equal(acceptedMembership?.permissions?.services, "edit");
  } else {
    assert.equal(updateResponse.statusCode, 400);
    assert.equal(acceptedMembership?.permissions?.services, "none");
  }

  const notification = sentEmails.find((message) =>
    String(message.subject || "").includes("accepted a WorshipSync invite"),
  );
  assert.ok(notification, "acceptance should notify the church admin");
  const acceptedServicesLine =
    acceptedMembership?.permissions?.services === "edit"
      ? "Services: Edit services and plans"
      : "Services: No service access";
  assert.ok(String(notification.textBody).includes(acceptedServicesLine));
});

test("acceptInvite rejects when idToken email does not match the invite", async (t) => {
  if (skipUnlessInMemoryAuth(t)) return;

  const { token } = await seedPendingInviteForServerTests({
    churchId: "happy_invite_mismatch_church",
    email: "expected@example.com",
    token: "happy-mismatch-token-1",
  });

  setVerifyIdTokenForServerTests(async () => ({
    uid: "firebase_uid_mismatch",
    email: "other@example.com",
  }));

  try {
    const res = createRes();
    await authHandlers.acceptInvite(
      createReq({ body: { token, idToken: "mismatch-id-token" } }),
      res,
    );
    assert.equal(res.statusCode, 403);
    assert.match(String(res.payload?.errorMessage || ""), /different email/i);
  } finally {
    setVerifyIdTokenForServerTests(null);
  }
});

test("church removal unlinks only that church and the account can rejoin on a new roster record", async (t) => {
  if (skipUnlessInMemoryAuth(t)) return;
  const admin = await createAdminContext("remove_member_links");
  const userId = "removed_roster_account_rejoin";
  const email = "removed-roster-account@example.com";
  const membershipId = `${admin.churchId}_${userId}`;
  await setDoc(COLLECTIONS.users, userId, {
    uid: userId,
    email,
    primaryEmail: email,
    normalizedEmail: email,
  });
  await setDoc(COLLECTIONS.memberships, membershipId, {
    membershipId,
    churchId: admin.churchId,
    userId,
    role: "member",
    status: "active",
  });

  const memberAId = "removed_roster_member_a";
  const memberBId = "removed_roster_member_b";
  const churchB = "removal_scope_church_b";
  await seedRosterMemberForServerTests({
    memberId: memberAId,
    churchId: admin.churchId,
    userId,
    invitedAt: "invite-a",
  });
  await setDoc(COLLECTIONS.teamRosterMembers, memberAId, {
    linkedAt: "linked-a",
    updatedAt: "member-revision-a",
    blockoutDates: [{ startDate: "2099-01-01", endDate: "2099-01-02" }],
  }, { merge: true });
  await seedRosterMemberForServerTests({
    memberId: memberBId,
    churchId: churchB,
    userId,
    invitedAt: "invite-b",
  });
  await setDoc(COLLECTIONS.teamRosterMembers, memberBId, {
    linkedAt: "linked-b",
    updatedAt: "member-revision-b",
    blockoutDates: [{ startDate: "2099-02-01", endDate: "2099-02-02" }],
  }, { merge: true });

  const scheduleId = "removal_preserves_historical_schedule";
  const schedule = {
    scheduleId,
    churchId: admin.churchId,
    published: true,
    assignments: { occurrence: { lead: memberAId } },
    responses: { occurrence: { lead: { memberId: memberAId, response: "accepted" } } },
    guests: [{ guestId: "removal_guest", name: "Guest" }],
  };
  await setDoc(COLLECTIONS.teamSchedules, scheduleId, schedule);
  const claimA = volunteerIdentityClaimId(admin.churchId, userId);
  const claimB = volunteerIdentityClaimId(churchB, userId);
  await setDoc(COLLECTIONS.teamVolunteerIdentityClaims, claimA, {
    churchId: admin.churchId,
    userId,
    memberId: memberAId,
    source: "legacy-test",
  });
  await setDoc(COLLECTIONS.teamVolunteerIdentityClaims, claimB, {
    churchId: churchB,
    userId,
    memberId: memberBId,
    source: "legacy-test",
  });

  const removal = createRes();
  await authHandlers.removeMember(
    createReq({
      params: { churchId: admin.churchId, userId },
      headers: admin.headers,
      session: admin.session,
    }),
    removal,
  );
  assert.equal(removal.statusCode, 200);

  const removedMemberA = await getDoc(COLLECTIONS.teamRosterMembers, memberAId);
  assert.equal(removedMemberA.userId, "");
  assert.equal(removedMemberA.linkedAt, "");
  assert.equal(removedMemberA.invitedAt, "");
  assert.equal(removedMemberA.updatedByUid, "happy_admin_remove_member_links");
  assert.deepEqual(removedMemberA.blockoutDates, [
    { startDate: "2099-01-01", endDate: "2099-01-02" },
  ]);
  const preservedSchedule = await getDoc(COLLECTIONS.teamSchedules, scheduleId);
  assert.deepEqual(preservedSchedule.assignments, schedule.assignments);
  assert.deepEqual(preservedSchedule.responses, schedule.responses);
  assert.deepEqual(preservedSchedule.guests, schedule.guests);
  assert.equal((await getDoc(COLLECTIONS.memberships, membershipId)).status, "removed");
  assert.equal((await getDoc(COLLECTIONS.users, userId)).uid, userId);
  assert.equal((await getDoc(COLLECTIONS.teamRosterMembers, memberBId)).userId, userId);
  assert.equal(await getDoc(COLLECTIONS.teamVolunteerIdentityClaims, claimA), null);
  assert.equal((await getDoc(COLLECTIONS.teamVolunteerIdentityClaims, claimB)).memberId, memberBId);

  const removalEvents = await queryDocs(COLLECTIONS.securityEvents, [
    { field: "churchId", value: admin.churchId },
    { field: "targetUserId", value: userId },
  ]);
  assert.ok(removalEvents.some((event) => event.type === "member_removed"));
  assert.ok(removalEvents.some((event) => event.type === "team_member_account_links_cleared"));

  const rejoinMember = await seedRosterMemberForServerTests({
    memberId: "removed_roster_member_after_rejoin",
    churchId: admin.churchId,
    invitedAt: "new-invite",
  });
  const { token } = await seedPendingInviteForServerTests({
    churchId: admin.churchId,
    email,
    memberId: rejoinMember.memberId,
    token: "removed-roster-account-rejoin-token",
    inviteId: "removed-roster-account-rejoin-invite",
  });
  setVerifyIdTokenForServerTests(async () => ({ uid: userId, email }));
  try {
    const accepted = createRes();
    await authHandlers.acceptInvite(
      createReq({ body: { token, idToken: "rejoin-test-id-token" } }),
      accepted,
    );
    assert.equal(accepted.statusCode, 200);
    assert.equal((await getDoc(COLLECTIONS.memberships, membershipId)).status, "active");
    assert.equal((await getDoc(COLLECTIONS.teamRosterMembers, memberAId)).userId, "");
    assert.equal((await getDoc(COLLECTIONS.teamRosterMembers, rejoinMember.memberId)).userId, userId);
    const rejoinLinkEvents = await queryDocs(COLLECTIONS.securityEvents, [
      { field: "churchId", value: admin.churchId },
      { field: "memberId", value: rejoinMember.memberId },
    ]);
    assert.ok(rejoinLinkEvents.some((event) =>
      event.type === "team_member_linked" && event.source === "invite",
    ));
  } finally {
    setVerifyIdTokenForServerTests(null);
  }
});

test("accepting a roster invitation fails safely when an old roster link already exists", async (t) => {
  if (skipUnlessInMemoryAuth(t)) return;
  const churchId = "invite_with_old_roster_link_church";
  const userId = "invite_with_old_roster_link_user";
  const email = "old-roster-link@example.com";
  const oldMemberId = "invite_old_roster_link_member";
  const invitedMember = await seedRosterMemberForServerTests({
    memberId: "invite_new_roster_link_member",
    churchId,
    invitedAt: "pending-invite",
  });
  await seedRosterMemberForServerTests({
    memberId: oldMemberId,
    churchId,
    userId,
    invitedAt: "old-invite",
  });
  await setDoc(COLLECTIONS.teamRosterMembers, oldMemberId, {
    linkedAt: "old-link",
  }, { merge: true });
  const { token, inviteId } = await seedPendingInviteForServerTests({
    churchId,
    email,
    memberId: invitedMember.memberId,
    token: "invite-old-roster-link-token",
    inviteId: "invite-old-roster-link-id",
  });
  setVerifyIdTokenForServerTests(async () => ({ uid: userId, email }));
  try {
    const accepted = createRes();
    await authHandlers.acceptInvite(
      createReq({ body: { token, idToken: "old-roster-link-test-id-token" } }),
      accepted,
    );
    assert.equal(accepted.statusCode, 409);
    assert.match(accepted.payload.errorMessage, /already linked to more than one roster member|correct the links/i);
    assert.equal(await getDoc(COLLECTIONS.memberships, `${churchId}_${userId}`), null);
    assert.equal((await getDoc(COLLECTIONS.invites, inviteId)).status, "pending");
    assert.equal((await getDoc(COLLECTIONS.teamRosterMembers, oldMemberId)).userId, userId);
    assert.equal((await getDoc(COLLECTIONS.teamRosterMembers, invitedMember.memberId)).userId, "");
  } finally {
    setVerifyIdTokenForServerTests(null);
  }
});

test("a post-commit audit logger failure does not turn membership removal into a failed response", async (t) => {
  if (skipUnlessInMemoryAuth(t)) return;
  const admin = await createAdminContext("remove_member_audit_logger_failure");
  const userId = "remove_member_audit_logger_failure_target";
  const email = "audit-target@example.com";
  const membershipId = `${admin.churchId}_${userId}`;
  await setDoc(COLLECTIONS.users, userId, { uid: userId, email });
  await setDoc(COLLECTIONS.memberships, membershipId, {
    membershipId,
    churchId: admin.churchId,
    userId,
    role: "member",
    status: "active",
  });
  const member = await seedRosterMemberForServerTests({
    memberId: "remove_member_audit_logger_failure_member",
    churchId: admin.churchId,
    invitedAt: "pending-invite",
  });
  const linked = createRes();
  await authHandlers.linkTeamRosterMember(
    createReq({
      params: { churchId: admin.churchId, memberId: member.memberId },
      headers: admin.headers,
      session: admin.session,
      body: { userId },
    }),
    linked,
  );
  assert.equal(linked.statusCode, 200);

  const request = createReq({
    params: { churchId: admin.churchId, userId },
    headers: admin.headers,
    session: admin.session,
  });
  const originalConsoleLog = console.log;
  let firstRemoval;
  try {
    console.log = () => {
      throw new Error("simulated post-commit log sink failure");
    };
    firstRemoval = createRes();
    await authHandlers.removeMember(request, firstRemoval);
  } finally {
    console.log = originalConsoleLog;
  }

  assert.equal(firstRemoval.statusCode, 200);
  assert.equal((await getDoc(COLLECTIONS.memberships, membershipId)).status, "removed");
  const removedMember = await getDoc(COLLECTIONS.teamRosterMembers, member.memberId);
  assert.equal(removedMember.userId, "");
  assert.equal(removedMember.linkedAt, "");
  const claimId = volunteerIdentityClaimId(admin.churchId, userId);
  assert.equal(await getDoc(COLLECTIONS.teamVolunteerIdentityClaims, claimId), null);
  const eventsAfterCommit = await queryDocs(COLLECTIONS.securityEvents, [
    { field: "churchId", value: admin.churchId },
    { field: "targetUserId", value: userId },
  ]);
  assert.equal(eventsAfterCommit.filter((event) => event.type === "member_removed").length, 1);
  assert.equal(eventsAfterCommit.filter((event) => event.type === "team_member_account_links_cleared").length, 1);

  const retry = createRes();
  await authHandlers.removeMember(request, retry);
  assert.equal(retry.statusCode, 404);
  assert.equal((await getDoc(COLLECTIONS.memberships, membershipId)).status, "removed");
  const eventsAfterRetry = await queryDocs(COLLECTIONS.securityEvents, [
    { field: "churchId", value: admin.churchId },
    { field: "targetUserId", value: userId },
  ]);
  assert.equal(eventsAfterRetry.length, eventsAfterCommit.length);
  assert.equal((await getDoc(COLLECTIONS.teamRosterMembers, member.memberId)).userId, "");
});

test("workstation create then redeem issues a credential", async (t) => {
  if (skipUnlessInMemoryAuth(t)) return;

  const context = await createAdminContext("ws_cred");
  const createResPayload = await callHandler(
    authHandlers.createWorkstationPairing,
    {
      context,
      body: { label: "Booth PC", appAccess: "full", platformType: "electron" },
    },
  );
  assert.equal(createResPayload.statusCode, 200);
  assert.equal(createResPayload.payload?.success, true);
  const pairingToken = createResPayload.payload?.pairing?.token;
  assert.ok(pairingToken);

  const redeemRes = createRes();
  await authHandlers.redeemWorkstationPairing(
    createReq({ body: { token: pairingToken } }),
    redeemRes,
  );
  assert.equal(redeemRes.statusCode, 200);
  assert.equal(redeemRes.payload?.success, true);
  assert.ok(redeemRes.payload?.credential);
  assert.ok(redeemRes.payload?.device);
  assert.equal(redeemRes.payload?.sessionEstablished, undefined);
  const deviceId = redeemRes.payload.device.deviceId;
  assert.equal((await getDoc(COLLECTIONS.workstationDevices, deviceId)).deviceRevision, 1);
  const revoked = await callHandler(authHandlers.revokeWorkstation, {
    context,
    params: { deviceId },
  });
  assert.equal(revoked.statusCode, 202);
  assert.equal(revoked.payload?.authorizationPropagation?.status, "pending");
  const deviceAfterRevocation = await getDoc(COLLECTIONS.workstationDevices, deviceId);
  assert.equal(deviceAfterRevocation.status, "revoked");
  assert.equal(deviceAfterRevocation.deviceRevision, 2);
  const workstationEvents = await queryDocs(COLLECTIONS.authorizationOutbox, [
    { field: "churchId", value: context.churchId },
    { field: "kind", value: "device" },
  ]);
  assert.deepEqual(workstationEvents.map((item) => item.revision).sort(), [1, 2]);
});

test("workstation self-unlink reports pending authorization propagation", async (t) => {
  if (skipUnlessInMemoryAuth(t)) return;

  const context = await createAdminContext("ws_unlink_pending");
  const createResponse = await callHandler(authHandlers.createWorkstationPairing, {
    context,
    body: { label: "Booth PC", appAccess: "full", platformType: "electron" },
  });
  const redeemResponse = await callHandler(authHandlers.redeemWorkstationPairing, {
    context,
    body: { token: createResponse.payload?.pairing?.token },
  });
  assert.equal(redeemResponse.statusCode, 200);
  const deviceId = redeemResponse.payload?.device?.deviceId;
  const workstationToken = redeemResponse.payload?.credential;
  assert.ok(deviceId);
  assert.ok(workstationToken);

  const unlinkResponse = createRes();
  await authHandlers.unlinkWorkstation(createReq({
    params: { deviceId },
    headers: { "x-workstation-token": workstationToken },
  }), unlinkResponse);

  assert.equal(unlinkResponse.statusCode, 202);
  assert.equal(unlinkResponse.payload?.authorizationPropagation?.status, "pending");
  assert.equal((await getDoc(COLLECTIONS.workstationDevices, deviceId)).status, "revoked");
});

test("workstation redeem with platformType web establishes a session", async (t) => {
  if (skipUnlessInMemoryAuth(t)) return;

  const context = await createAdminContext("ws_web");
  const createResPayload = await callHandler(
    authHandlers.createWorkstationPairing,
    {
      context,
      body: { label: "Web Booth", appAccess: "view", platformType: "web" },
    },
  );
  assert.equal(createResPayload.statusCode, 200);
  const pairingToken = createResPayload.payload?.pairing?.token;
  assert.ok(pairingToken);

  const redeemRes = createRes();
  await authHandlers.redeemWorkstationPairing(
    createReq({
      session: createSession(),
      body: { token: pairingToken, platformType: "web" },
    }),
    redeemRes,
  );
  assert.equal(redeemRes.statusCode, 200);
  assert.equal(redeemRes.payload?.success, true);
  assert.equal(redeemRes.payload?.sessionEstablished, true);
  assert.ok(redeemRes.payload?.bootstrap?.authenticated);
  assert.equal(redeemRes.payload?.bootstrap?.sessionKind, "workstation");

  const recoveredSession = createSession();
  const meRes = createRes();
  await authHandlers.getAuthMe(
    createReq({
      session: recoveredSession,
      headers: {
        "x-workstation-token": redeemRes.payload?.credential,
      },
    }),
    meRes,
  );
  assert.equal(meRes.statusCode, 200);
  assert.equal(meRes.payload?.authenticated, true);
  assert.equal(meRes.payload?.sessionKind, "workstation");
  assert.equal(recoveredSession.auth?.sessionKind, "workstation");
});

test("a paired workstation can view saved Service Plans but not edit them", async (t) => {
  if (skipUnlessInMemoryAuth(t)) return;

  const context = await createAdminContext("ws_service_plans");
  const saved = await callHandler(authHandlers.saveServicePlan, {
    context,
    params: { planKey: "svc1@2026-09-06" },
    body: {
      serviceId: "svc1",
      date: "2026-09-06",
      name: "Sunday Service",
      sections: [
        {
          id: "worship",
          name: "Worship",
          elements: [
            {
              id: "welcome",
              type: "free",
              title: { blocks: [{ type: "paragraph", spans: [{ text: "Welcome" }] }] },
              assignedName: "Avery Volunteer",
              assignedMemberId: "member-1",
              assignees: [
                { id: "assignee-1", name: "Avery Volunteer", memberId: "member-1" },
              ],
            },
          ],
        },
      ],
    },
  });
  assert.equal(saved.statusCode, 200);

  const createResPayload = await callHandler(
    authHandlers.createWorkstationPairing,
    {
      context,
      body: { label: "Booth iPad", appAccess: "view", platformType: "web" },
    },
  );
  const pairingToken = createResPayload.payload?.pairing?.token;
  assert.ok(pairingToken);

  const workstationSession = createSession();
  const redeemRes = createRes();
  await authHandlers.redeemWorkstationPairing(
    createReq({
      session: workstationSession,
      body: { token: pairingToken, platformType: "web" },
    }),
    redeemRes,
  );
  assert.equal(redeemRes.statusCode, 200);
  // Default pairing: no Teams roster access (member PII), read-only Service Plans.
  assert.deepEqual(redeemRes.payload?.bootstrap?.permissions, {
    teams: "none",
    services: "view",
    teamScopes: {},
  });
  assert.equal(
    redeemRes.payload?.bootstrap?.device?.serviceWorkspaceAccess,
    false,
  );

  const listRes = createRes();
  await authHandlers.listServicePlans(
    createReq({
      session: workstationSession,
      params: { churchId: context.churchId },
    }),
    listRes,
  );
  assert.equal(listRes.statusCode, 200);
  assert.equal(listRes.payload?.success, true);
  assert.deepEqual(
    listRes.payload?.servicePlans?.map((plan) => plan.planKey),
    ["svc1@2026-09-06"],
  );

  const getRes = createRes();
  await authHandlers.getServicePlan(
    createReq({
      session: workstationSession,
      params: { churchId: context.churchId, planKey: "svc1@2026-09-06" },
    }),
    getRes,
  );
  assert.equal(getRes.statusCode, 200);
  assert.equal(getRes.payload?.servicePlan?.planKey, "svc1@2026-09-06");
  const planElement = getRes.payload?.servicePlan?.sections?.[0]?.elements?.[0];
  assert.equal(planElement?.assignees, undefined);
  assert.equal(planElement?.assignedName, undefined);
  assert.equal(planElement?.assignedMemberId, undefined);

  const assignmentsRes = createRes();
  await authHandlers.getServicePlanAssignments(
    createReq({
      session: workstationSession,
      params: { churchId: context.churchId, planKey: "svc1@2026-09-06" },
    }),
    assignmentsRes,
  );
  assert.equal(assignmentsRes.statusCode, 200);
  assert.deepEqual(assignmentsRes.payload?.assignments, []);

  // Default workstations cannot edit plans (no booth grant), even with CSRF.
  const saveRes = createRes();
  await authHandlers.saveServicePlan(
    createReq({
      session: workstationSession,
      headers: {
        "x-csrf-token": String(redeemRes.payload?.bootstrap?.csrfToken || ""),
      },
      params: { churchId: context.churchId, planKey: "svc1@2026-09-06" },
      body: {
        serviceId: "svc1",
        date: "2026-09-06",
        name: "Edited by workstation",
        sections: [],
      },
    }),
    saveRes,
  );
  assert.equal(saveRes.statusCode, 403);

  const teamsBootstrapRes = createRes();
  await authHandlers.getTeamsBootstrap(
    createReq({
      session: workstationSession,
      params: { churchId: context.churchId },
    }),
    teamsBootstrapRes,
  );
  assert.equal(teamsBootstrapRes.statusCode, 403);
});

test("a booth workstation can edit service plans and load Teams view data", async (t) => {
  if (skipUnlessInMemoryAuth(t)) return;

  const context = await createAdminContext("ws_booth");
  const saved = await callHandler(authHandlers.saveServicePlan, {
    context,
    params: { planKey: "svc1@2026-09-07" },
    body: {
      serviceId: "svc1",
      date: "2026-09-07",
      name: "Sunday Service",
      sections: [],
    },
  });
  assert.equal(saved.statusCode, 200);

  const createResPayload = await callHandler(
    authHandlers.createWorkstationPairing,
    {
      context,
      body: {
        label: "Booth PC",
        appAccess: "full",
        platformType: "web",
        serviceWorkspaceAccess: true,
      },
    },
  );
  const pairingToken = createResPayload.payload?.pairing?.token;
  assert.ok(pairingToken);
  assert.equal(createResPayload.payload?.pairing?.serviceWorkspaceAccess, true);

  const workstationSession = createSession();
  const redeemRes = createRes();
  await authHandlers.redeemWorkstationPairing(
    createReq({
      session: workstationSession,
      body: { token: pairingToken, platformType: "web" },
    }),
    redeemRes,
  );
  assert.equal(redeemRes.statusCode, 200);
  assert.deepEqual(redeemRes.payload?.bootstrap?.permissions, {
    teams: "view",
    services: "edit",
    teamScopes: {},
  });
  assert.equal(
    redeemRes.payload?.bootstrap?.device?.serviceWorkspaceAccess,
    true,
  );

  const csrf = String(redeemRes.payload?.bootstrap?.csrfToken || "");
  assert.ok(csrf);

  const saveRes = createRes();
  await authHandlers.saveServicePlan(
    createReq({
      session: workstationSession,
      headers: { "x-csrf-token": csrf },
      params: { churchId: context.churchId, planKey: "svc1@2026-09-07" },
      body: {
        serviceId: "svc1",
        date: "2026-09-07",
        name: "Edited on booth",
        sections: [],
        baseRevision: saved.payload?.servicePlan?.revision ?? 1,
      },
    }),
    saveRes,
  );
  assert.equal(saveRes.statusCode, 200);
  assert.equal(saveRes.payload?.servicePlan?.name, "Edited on booth");
  assert.match(
    String(saveRes.payload?.servicePlan?.updatedByUid || ""),
    /^workstation:/,
  );

  const teamsBootstrapRes = createRes();
  await authHandlers.getTeamsBootstrap(
    createReq({
      session: workstationSession,
      params: { churchId: context.churchId },
    }),
    teamsBootstrapRes,
  );
  assert.equal(teamsBootstrapRes.statusCode, 200);
  assert.equal(teamsBootstrapRes.payload?.success, true);

  // Mic chips: booth may write assignment maps without Teams edit.
  const team = await callHandler(authHandlers.createTeam, {
    context,
    body: { name: "Worship", memberIds: [] },
  });
  const teamId = team.payload.team.teamId;
  await callHandler(authHandlers.updateTeam, {
    context,
    params: { teamId },
    body: { name: "Worship", memberIds: [], usesMicrophoneAssignments: true },
  });
  await callHandler(authHandlers.saveServicePlanMicrophones, {
    context,
    body: {
      microphones: [
        {
          id: "mic-lead",
          name: "Lead vocal",
          type: "Handheld",
          color: "#22d3ee",
        },
      ],
      audiences: [],
    },
  });
  const position = await callHandler(authHandlers.createTeamPosition, {
    context,
    body: { name: "Lead", teamId, defaultMicrophoneId: "mic-lead" },
  });
  const positionId = position.payload.position.positionId;
  const occurrenceId = "svc1@2026-09-07T10:00:00.000Z";
  const schedule = await callHandler(authHandlers.createTeamSchedule, {
    context,
    body: {
      name: "September",
      teamId,
      startDate: "2026-09-07",
      endDate: "2026-09-07",
      serviceIds: ["svc1"],
      occurrences: [
        {
          occurrenceId,
          serviceId: "svc1",
          name: "Sunday",
          startsAt: "2026-09-07T10:00:00.000Z",
          positionRequirements: [{ positionId, count: 1 }],
        },
      ],
    },
  });
  assert.equal(schedule.statusCode, 200);
  const scheduleId = schedule.payload.schedule.scheduleId;

  const micRes = createRes();
  await authHandlers.updateTeamScheduleAssignmentMicrophones(
    createReq({
      session: workstationSession,
      headers: { "x-csrf-token": csrf },
      params: { churchId: context.churchId, scheduleId },
      body: {
        serviceId: occurrenceId,
        positionSlotKey: `${positionId}::0`,
        microphoneIds: ["mic-lead"],
      },
    }),
    micRes,
  );
  assert.equal(micRes.statusCode, 200);
  assert.deepEqual(
    micRes.payload?.schedule?.microphoneAssignments?.[occurrenceId]?.[
      `${positionId}::0`
    ],
    ["mic-lead"],
  );
  assert.match(
    String(micRes.payload?.schedule?.updatedByUid || ""),
    /^workstation:/,
  );

  // Still no general Teams edit (e.g. create schedule) from the booth.
  const blockedSchedule = createRes();
  await authHandlers.createTeamSchedule(
    createReq({
      session: workstationSession,
      headers: { "x-csrf-token": csrf },
      params: { churchId: context.churchId },
      body: {
        name: "Should fail",
        teamId,
        startDate: "2026-09-14",
        endDate: "2026-09-14",
        serviceIds: ["svc1"],
        occurrences: [
          {
            occurrenceId: "svc1@2026-09-14T10:00:00.000Z",
            serviceId: "svc1",
            name: "Sunday",
            startsAt: "2026-09-14T10:00:00.000Z",
            positionRequirements: [{ positionId, count: 1 }],
          },
        ],
      },
    }),
    blockedSchedule,
  );
  assert.ok(
    blockedSchedule.statusCode === 401 || blockedSchedule.statusCode === 403,
    `expected auth denial, got ${blockedSchedule.statusCode}`,
  );
});

test("display create then redeem issues a credential", async (t) => {
  if (skipUnlessInMemoryAuth(t)) return;

  const context = await createAdminContext("display");
  const createResPayload = await callHandler(
    authHandlers.createDisplayPairing,
    {
      context,
      body: { label: "Auditorium Projector", surfaceType: "projector" },
    },
  );
  assert.equal(createResPayload.statusCode, 200);
  assert.equal(createResPayload.payload?.success, true);
  const pairingToken = createResPayload.payload?.pairing?.token;
  assert.ok(pairingToken);

  const redeemRes = createRes();
  await authHandlers.redeemDisplayPairing(
    createReq({ body: { token: pairingToken } }),
    redeemRes,
  );
  assert.equal(redeemRes.statusCode, 200);
  assert.equal(redeemRes.payload?.success, true);
  assert.ok(redeemRes.payload?.credential);
  assert.ok(redeemRes.payload?.device);
  const deviceId = redeemRes.payload.device.deviceId;
  assert.equal((await getDoc(COLLECTIONS.displayDevices, deviceId)).deviceRevision, 1);
  const revoked = await callHandler(authHandlers.revokeDisplayDevice, {
    context,
    params: { deviceId },
  });
  assert.equal(revoked.statusCode, 202);
  assert.equal(revoked.payload?.authorizationPropagation?.status, "pending");
  const deviceAfterRevocation = await getDoc(COLLECTIONS.displayDevices, deviceId);
  assert.equal(deviceAfterRevocation.status, "revoked");
  assert.equal(deviceAfterRevocation.deviceRevision, 2);
  const displayEvents = await queryDocs(COLLECTIONS.authorizationOutbox, [
    { field: "churchId", value: context.churchId },
    { field: "kind", value: "device" },
  ]);
  assert.deepEqual(displayEvents.map((item) => item.revision).sort(), [1, 2]);
});

test("bootstrap normalizes legacy appAccess and prefers explicit controllerAccess", async (t) => {
  if (skipUnlessInMemoryAuth(t)) return;

  for (const [index, appAccess, expected] of [
    [0, "member", "none"],
    [1, "view", "view"],
    [2, "music", "music"],
    [3, "full", "full"],
  ]) {
    const userId = `legacy_access_${index}`;
    const churchId = `legacy_access_church_${index}`;
    await setDoc(COLLECTIONS.teams, `worship_${index}`, {
      teamId: `worship_${index}`, churchId, name: "Worship",
    });
    const session = createSession();
    const { humanApiToken } = await seedActiveHumanBearerForServerTests({
      req: createReq({ session }),
      userId,
      email: `legacy-${index}@example.com`,
      churchId,
      role: "member",
      appAccess,
      permissions: {
        teams: "none",
        services: "view",
        teamScopes: { [`worship_${index}`]: "edit" },
      },
    });
    if (index === 0) {
      await setDoc(COLLECTIONS.memberships, `${churchId}_${userId}`, {
        controllerAccess: "none",
        appAccess: "full",
      }, { merge: true });
    }
    const bootstrap = createRes();
    await authHandlers.getAuthMe(createReq({
      session,
      headers: { authorization: `Bearer ${humanApiToken}` },
    }), bootstrap);
    assert.equal(bootstrap.statusCode, 200);
    assert.equal(bootstrap.payload?.controllerAccess, expected);
    assert.deepEqual(bootstrap.payload?.permissions, {
      teams: "none",
      services: "view",
      teamScopes: { [`worship_${index}`]: "edit" },
      boards: { moderate: false },
    });
    if (index === 0) assert.equal(bootstrap.payload?.appAccess, "member");
  }

  const adminUserId = "legacy_access_admin";
  const adminChurchId = "legacy_access_admin_church";
  await setDoc(COLLECTIONS.teams, "worship_admin", { teamId: "worship_admin", churchId: adminChurchId, name: "Worship" });
  const adminSession = createSession();
  const { humanApiToken } = await seedActiveHumanBearerForServerTests({
    req: createReq({ session: adminSession }),
    userId: adminUserId,
    email: "legacy-admin@example.com",
    churchId: adminChurchId,
    role: "admin",
    controllerAccess: "none",
    permissions: { teams: "none", services: "none", teamScopes: { worship_admin: "edit" } },
  });
  const adminBootstrap = createRes();
  await authHandlers.getAuthMe(createReq({
    session: adminSession,
    headers: { authorization: `Bearer ${humanApiToken}` },
  }), adminBootstrap);
  assert.equal(adminBootstrap.payload?.controllerAccess, "full");
  assert.deepEqual(adminBootstrap.payload?.permissions, {
    teams: "edit",
    services: "edit",
    teamScopes: { worship_admin: "edit" },
    boards: { moderate: false },
  });
});
