import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { createTeamsAuthHandlers } from "./teamsAuthHandlers.js";
import { createVolunteerContactIndex, volunteerContactIndexFields } from "./volunteerContactIndex.js";
import { smsConsentIdForChurchPhone } from "./smsConsent.js";
import { isNotificationEnabled, normalizeNotificationPreferences } from "./notificationPreferences.js";

const enabled = (process.env.WORSHIPSYNC_SERVER_TEST_MODE === "emulator" && Boolean(process.env.FIRESTORE_EMULATOR_HOST));
const projectId = "demo-worshipsync";
const collectionNames = {
  churches: "churches", teams: "teams", teamSchedules: "teamSchedules",
  teamRosterMembers: "teamRosterMembers", teamPositions: "teamPositions",
  smsConsents: "smsConsents", memberships: "memberships", users: "users",
  churchMessagingConfigs: "churchMessagingConfigs", teamSchedulingActions: "teamSchedulingActions",
  teamSchedulingAutomationSettings: "teamSchedulingAutomationSettings",
  notificationIntents: "notificationIntents", smsDeliveryAttempts: "smsDeliveryAttempts",
  notificationBatches: "notificationBatches", notificationDeliveries: "notificationDeliveries",
};

const clearEmulator = async () => {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  const url = new URL(`http://${host}`);
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(url.hostname),
    "Firestore cleanup is restricted to the local emulator host");
  const response = await fetch(`http://${host}/emulator/v1/projects/${projectId}/databases/(default)/documents`,
    { method: "DELETE" });
  assert.equal(response.status, 200);
};

test("schedule SMS recipient preparation reads assigned contacts and positions, reuses safe per-run reads, and honors all-channel preferences", { skip: !enabled }, async () => {
  await clearEmulator();
  const app = initializeApp({ projectId }, `schedule-sms-recipient-reads-${randomUUID()}`);
  const db = getFirestore(app);
  const churchId = "read-count-church";
  const teamId = "read-count-team";
  const scheduleId = "read-count-schedule-one";
  const secret = "phase7a2-contact-index-test-secret";
  const observedReads = [];
  const contactIndexReadCounts = { checks: 0, documents: 0 };
  const readDoc = async (collection, id) => {
    observedReads.push({ collection, id });
    const snapshot = await db.collection(collection).doc(id).get();
    return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
  };
  try {
    const primaryMembers = [
      { memberId: "assigned-email-only-off", userId: "email-only-off", phoneNumber: "+14155551001",
        notifications: { email: { scheduleAssignments: "off" } } },
      { memberId: "assigned-all-channel-off", userId: "all-channel-off", phoneNumber: "+14155551002",
        notifications: { scheduleAssignments: "off" } },
      { memberId: "assigned-accountless", phoneNumber: "+14155551003", notifications: {} },
    ];
    const unrelatedMembers = Array.from({ length: 40 }, (_, index) => ({
      memberId: `unrelated-${index}`, phoneNumber: `+1415566${String(1000 + index).padStart(4, "0")}`,
    }));
    const allMembers = [...primaryMembers, ...unrelatedMembers];
    await db.collection(collectionNames.churches).doc(churchId).set({
      churchId, name: "Read Count Church", status: "active", serviceTimeZone: "UTC",
    });
    await db.collection(collectionNames.teams).doc(teamId).set({
      teamId, churchId, memberIds: primaryMembers.map(({ memberId }) => memberId),
    });
    const startsAt = new Date(Date.now() + 20 * 24 * 60 * 60_000).toISOString();
    const scheduleFor = (targetScheduleId, suffix) => ({
      scheduleId: targetScheduleId, churchId, teamId, published: true,
      occurrences: [{ occurrenceId: "occurrence", name: `Service ${suffix}`, startsAt }],
      assignments: { occurrence: Object.fromEntries(primaryMembers.map((member, index) =>
        [`position-${index}::0`, member.memberId])) },
    });
    const schedules = [scheduleFor(scheduleId, "one"), scheduleFor("read-count-schedule-two", "two")];
    await Promise.all(schedules.map((schedule) =>
      db.collection(collectionNames.teamSchedules).doc(schedule.scheduleId).set(schedule)));
    for (let index = 0; index < primaryMembers.length; index += 1) {
      const positionId = `position-${index}`;
      await db.collection(collectionNames.teamPositions).doc(positionId).set({
        positionId, churchId, teamId, name: `Position ${index + 1}`,
      });
    }
    for (const [index, member] of allMembers.entries()) {
      const doc = { ...member, churchId, ...volunteerContactIndexFields({ ...member, churchId }, secret) };
      await db.collection(collectionNames.teamRosterMembers).doc(member.memberId).set(doc);
      if (index < primaryMembers.length) {
        const consentId = smsConsentIdForChurchPhone(churchId, member.phoneNumber);
        await db.collection(collectionNames.smsConsents).doc(consentId).set({
          consentId, churchId, phoneNumber: member.phoneNumber, status: "opted_in",
          verifiedAt: new Date().toISOString(), consentedAt: new Date().toISOString(),
        });
      }
      if (member.userId) {
        await db.collection(collectionNames.memberships).doc(`${churchId}_${member.userId}`).set({
          churchId, userId: member.userId, status: "active", notifications: member.notifications,
        });
        await db.collection(collectionNames.users).doc(member.userId).set({ uid: member.userId, disabled: false });
      }
    }
    const contactIndex = createVolunteerContactIndex({
      db, memberCollection: collectionNames.teamRosterMembers, secret,
    });
    const audit = await contactIndex.auditChurch(churchId);
    assert.equal(audit.complete, true);
    const getMembershipForUser = async (userId, targetChurchId) => {
      const row = await readDoc(collectionNames.memberships, `${targetChurchId}_${userId}`);
      return row;
    };
    const getUserByUid = (uid) => readDoc(collectionNames.users, uid);
    const handlers = createTeamsAuthHandlers({
      COLLECTIONS: collectionNames,
      scheduleIntakeSubmissionDigest: async () => undefined,
      appendIntakeSubmissionToTransaction: async () => undefined,
      persistTeamIntakeSubmission: async () => undefined,
      scheduleAssignmentResponseDigest: async () => undefined,
      addSecurityEvent: async () => undefined,
      assertCsrf: async () => undefined,
      createId: (prefix) => `${prefix}-test`,
      deleteDoc: async (collection, id) => db.collection(collection).doc(id).delete(),
      enforceRateLimit: () => true,
      getClientIp: () => "127.0.0.1",
      getDoc: readDoc,
      hashValue: (value) => String(value),
      httpError: (statusCode, message) => Object.assign(new Error(message), { statusCode }),
      listMembershipsForChurch: async () => [],
      normalizeEmail: (value) => String(value || "").trim().toLowerCase(),
      nowIso: () => new Date().toISOString(),
      queryDocs: async () => [],
      randomSecret: () => "test-secret",
      requireFirestore: () => db,
      getUserByUid,
      getMembershipForUser,
      getChurchById: (id) => readDoc(collectionNames.churches, id),
      getSmsConsentForChurchPhone: (id, phone) =>
        readDoc(collectionNames.smsConsents, smsConsentIdForChurchPhone(id, phone)),
      isUniqueSmsMemberPhone: async (identity) => {
        const result = await contactIndex.hasUniqueOwner(identity, "sms", identity.phoneNumber);
        contactIndexReadCounts.checks += 1;
        contactIndexReadCounts.documents += 2;
        return result;
      },
      normalizeNotificationPreferences,
      isNotificationEnabled,
      sendEmail: async () => ({ id: "not-sent" }),
      setDoc: async (collection, id, data, options = {}) =>
        db.collection(collection).doc(id).set(data, { merge: options.merge === true }),
      updateDocFields: async () => undefined,
      updateDocMapKeys: async () => undefined,
    });

    const runCache = new Map();
    const firstStart = observedReads.length;
    const first = await handlers.prepareScheduleInitialSmsRecipients({
      churchId, schedule: schedules[0], automatic: true, now: () => new Date(), runCache,
    });
    const firstDirectReads = observedReads.length - firstStart;
    assert.equal(first.length, 3);
    assert.equal(first.find((row) => row.memberId === "assigned-email-only-off").eligible, true,
      "an email-only preference does not silently mute schedule SMS");
    const allChannelOff = first.find((row) => row.memberId === "assigned-all-channel-off");
    assert.equal(allChannelOff.eligible, false);
    assert.match(allChannelOff.exclusionReason, /notification preferences/);
    assert.equal(first.find((row) => row.memberId === "assigned-accountless").eligible, true);
    assert.equal(firstDirectReads, 14, JSON.stringify(observedReads.slice(firstStart)));
    assert.equal(contactIndexReadCounts.checks, 3);
    assert.equal(contactIndexReadCounts.documents, 6);
    assert.ok(!observedReads.some(({ collection, id }) =>
      collection === collectionNames.teamRosterMembers && id.startsWith("unrelated-")));

    const secondStart = observedReads.length;
    const second = await handlers.prepareScheduleInitialSmsRecipients({
      churchId, schedule: schedules[1], automatic: true, now: () => new Date(), runCache,
    });
    const secondDirectReads = observedReads.length - secondStart;
    assert.equal(second.length, 3);
    assert.equal(secondDirectReads, 7, JSON.stringify(observedReads.slice(secondStart)));
    assert.equal(contactIndexReadCounts.checks, 3, "member/phone uniqueness checks are shared within a run");

    const nextRunStart = observedReads.length;
    await handlers.prepareScheduleInitialSmsRecipients({
      churchId, schedule: schedules[0], automatic: true, now: () => new Date(), runCache: new Map(),
    });
    const nextRunDirectReads = observedReads.length - nextRunStart;
    assert.equal(nextRunDirectReads, 14);
    assert.equal(contactIndexReadCounts.checks, 6, "each new processor run refreshes its uniqueness checks");
    assert.deepEqual([firstDirectReads + 6, secondDirectReads,
      firstDirectReads + 6 + secondDirectReads, nextRunDirectReads + 6], [20, 7, 27, 20]);
  } finally {
    await deleteApp(app);
  }
});
