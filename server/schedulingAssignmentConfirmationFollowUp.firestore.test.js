import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { assignmentConfirmationFollowUpDueAt, buildAcceptedAssignmentConfirmationFollowUpWork } from "./schedulingAssignmentConfirmationFollowUp.js";
import { DEFAULT_SCHEDULING_AUTOMATION_SETTINGS, schedulingSettingsIdFor } from "./schedulingCycles.js";
import { acceptScheduleAssignmentEmail, scheduleAssignmentCoverageRows } from "./scheduleAssignmentEmailDelivery.js";

const enabled = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const hashValue = (value) => createHash("sha256").update(String(value)).digest("hex");

test("assignment confirmation follow-up delay uses church-local calendar days across DST", () => {
  assert.equal(DEFAULT_SCHEDULING_AUTOMATION_SETTINGS.assignmentConfirmationFollowUpAfterDays, 3);
  assert.equal(assignmentConfirmationFollowUpDueAt({
    acceptedAt: "2026-03-07T15:00:00.000Z", days: 1, timeZone: "America/New_York",
  }), "2026-03-08T05:00:00.000Z");
  assert.equal(assignmentConfirmationFollowUpDueAt({
    acceptedAt: "2026-03-07T15:00:00.000Z", days: 3, timeZone: "America/New_York",
  }), "2026-03-10T04:00:00.000Z");
  assert.equal(assignmentConfirmationFollowUpDueAt({
    acceptedAt: "2026-03-07T15:00:00.000Z", days: 3, timeZone: "Invalid/Zone",
  }), "");
});

test("Firestore follow-up work uses accepted assignment evidence and revalidates responses before dispatch", { skip: !enabled }, async () => {
  process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
  process.env.SCHEDULING_AUTOMATION_EMAIL_ENABLED = "true";
  process.env.FIREBASE_PROJECT_ID = "demo-worshipsync";
  process.env.FIREBASE_CLIENT_EMAIL = "assignment-follow-up-test@demo-worshipsync.iam.gserviceaccount.com";
  process.env.FIREBASE_PRIVATE_KEY = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  }).privateKey;
  process.env.FIREBASE_DATABASE_URL = "";
  process.env.VITE_FIREBASE_DATABASE_URL = "";

  const { authHandlers, authRuntimeInfo, COLLECTIONS, runSchedulingAutomationProcessor,
    setSendEmailForServerTests } = await import("../authService.js");
  const { getFirestore } = await import("firebase-admin/firestore");
  assert.equal(authRuntimeInfo.hasFirestore, true);
  assert.equal(typeof authHandlers.deliverAutomatedAssignmentConfirmationFollowUp, "function");
  const db = getFirestore();
  const suffix = randomUUID();
  const churchId = `assignment-follow-up-church-${suffix}`;
  const teamId = `assignment-follow-up-team-${suffix}`;
  const scheduleId = `assignment-follow-up-schedule-${suffix}`;
  const cameraPositionId = `assignment-follow-up-camera-${suffix}`;
  const audioPositionId = `assignment-follow-up-audio-${suffix}`;
  const memberA = `assignment-follow-up-a-${suffix}`;
  const memberB = `assignment-follow-up-b-${suffix}`;
  const settingsId = schedulingSettingsIdFor({ churchId });
  const activationAt = "2026-03-01T00:00:00.000Z";
  const acceptedAt = "2026-03-07T15:00:00.000Z";
  const now = new Date("2026-03-08T16:00:00.000Z");
  const initialClaim = `initial-${suffix}`;
  const collectionNames = [COLLECTIONS.notificationIntents, COLLECTIONS.notificationDeliveries,
    COLLECTIONS.teamSchedulingActions, COLLECTIONS.teamSchedulingCycles, COLLECTIONS.teamSchedules,
    COLLECTIONS.teamPositions, COLLECTIONS.teamRosterMembers, COLLECTIONS.teams,
    COLLECTIONS.teamSchedulingAutomationSettings, COLLECTIONS.churches];
  const providerCalls = [];
  setSendEmailForServerTests(async (payload) => {
    providerCalls.push(payload);
    return { id: `follow-up-provider-${providerCalls.length}` };
  });

  const occurrences = [
    { occurrenceId: "upcoming-1", name: "Sunday Gathering", serviceDate: "2026-03-15", startsAt: "2026-03-15T14:00:00.000Z" },
    { occurrenceId: "upcoming-2", name: "Accepted Service", serviceDate: "2026-03-22", startsAt: "2026-03-22T14:00:00.000Z" },
    { occurrenceId: "upcoming-3", name: "Declined Service", serviceDate: "2026-03-29", startsAt: "2026-03-29T14:00:00.000Z" },
    { occurrenceId: "past", name: "Past Service", startsAt: "2026-02-22T14:00:00.000Z" },
  ];
  const keys = {
    cameraA: `${cameraPositionId}::1`, audioA: `${audioPositionId}::1`,
    acceptedA: `${cameraPositionId}::2`, declinedA: `${cameraPositionId}::3`,
    pastA: `${cameraPositionId}::5`, cameraB: `${cameraPositionId}::4`,
  };
  const schedule = {
    scheduleId, churchId, teamId, name: "March Schedule", published: true, publishedAt: activationAt,
    archivedAt: null, startDate: "2026-02-22", endDate: "2026-03-29", serviceIds: [], occurrences,
    assignments: {
      "upcoming-1": { [keys.cameraA]: { primaryMemberId: memberA }, [keys.audioA]: { primaryMemberId: memberA },
        [keys.cameraB]: { primaryMemberId: memberB } },
      "upcoming-2": { [keys.acceptedA]: { primaryMemberId: memberA } },
      "upcoming-3": { [keys.declinedA]: { primaryMemberId: memberA } },
      past: { [keys.pastA]: { primaryMemberId: memberA } },
    },
    responses: {
      "upcoming-2": { [keys.acceptedA]: { memberId: memberA, response: "accepted", respondedAt: "2026-03-06T12:00:00.000Z" } },
      "upcoming-3": { [keys.declinedA]: { memberId: memberA, response: "declined", respondedAt: "2026-03-06T12:00:00.000Z" } },
    },
  };

  const makeInitialAcceptedEvidence = async (memberId, slots, providerMessageId) => {
    const intentId = `initial-email-${memberId}`;
    const claimToken = `${initialClaim}-${memberId}`;
    const intentRef = db.collection(COLLECTIONS.notificationIntents).doc(intentId);
    const coverageRows = scheduleAssignmentCoverageRows({ churchId, scheduleId, recipientEmail: "shared@example.com",
      memberId, slots, hashValue, collections: COLLECTIONS, db });
    await intentRef.set({ intentId, churchId, teamId, scheduleId, sourceType: "team_schedule", sourceId: scheduleId,
      intentType: "schedule_assignment_email_notification", channel: "email", recipientType: "roster_member",
      recipientId: memberId, memberId, recipientEmail: "shared@example.com", status: "sending", claimToken,
      sendLeaseExpiresAt: new Date(now.getTime() + 300_000).toISOString(), createdAt: acceptedAt,
      updatedAt: acceptedAt });
    await Promise.all(coverageRows.map((row) => row.ref.set({ churchId, deliveryKey: row.deliveryKey,
      recipient: "shared@example.com", recipientId: memberId, event: "schedule.assigned", subject: scheduleId,
      occurrence: `${row.occurrenceId}#${row.cellKey}`, status: "sending", claimToken,
      sendLeaseExpiresAt: new Date(now.getTime() + 300_000).toISOString(), createdAt: acceptedAt, updatedAt: acceptedAt })));
    const accepted = await acceptScheduleAssignmentEmail({ db, ref: intentRef, coverageRows, recipientId: memberId,
      claimToken, providerMessageId, timestamp: () => acceptedAt,
      buildConfirmationFollowUpWork: (options) => buildAcceptedAssignmentConfirmationFollowUpWork({
        ...options, collections: COLLECTIONS, hashValue,
      }) });
    assert.equal(accepted, true);
    return { intentId, coverageRows };
  };

  try {
    await Promise.all([
      db.collection(COLLECTIONS.churches).doc(churchId).set({ churchId, name: "Demo Church",
        serviceTimeZone: "America/New_York", archivedAt: null }),
      db.collection(COLLECTIONS.teams).doc(teamId).set({ teamId, churchId, name: "Media Team",
        memberIds: [memberA, memberB], archivedAt: null }),
      db.collection(COLLECTIONS.teamPositions).doc(cameraPositionId).set({ positionId: cameraPositionId,
        churchId, teamId, name: "Camera", archivedAt: null }),
      db.collection(COLLECTIONS.teamPositions).doc(audioPositionId).set({ positionId: audioPositionId,
        churchId, teamId, name: "Audio", archivedAt: null }),
      db.collection(COLLECTIONS.teamRosterMembers).doc(memberA).set({ memberId: memberA, churchId,
        firstName: "Alex", email: "shared@example.com", archivedAt: null }),
      db.collection(COLLECTIONS.teamRosterMembers).doc(memberB).set({ memberId: memberB, churchId,
        firstName: "Blair", email: "shared@example.com", archivedAt: null }),
      db.collection(COLLECTIONS.teamSchedules).doc(scheduleId).set(schedule),
      db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(settingsId).set({ settingsId, churchId,
        teamId: null, scopeType: "church_defaults", settings: { ...DEFAULT_SCHEDULING_AUTOMATION_SETTINGS,
          preparationDay: 24, availabilityRequestLeadDays: 60, followUpAfterDays: 3,
          assignmentConfirmationFollowUpAfterDays: 1 },
        availabilityAutomationEnabled: true, availabilityAutomationActivatedAt: activationAt,
        availabilityEmailDeliveryEnabled: true, availabilityEmailDeliveryActivatedAt: activationAt,
        availabilityFormCreationEnabled: false, automaticAssignmentConfirmationFollowUpsEnabled: true,
        automaticAssignmentConfirmationFollowUpsActivatedAt: activationAt, revision: 1 }),
    ]);

    const memberASlots = [
      { occurrenceId: "upcoming-1", cellKey: keys.cameraA },
      { occurrenceId: "upcoming-1", cellKey: keys.audioA },
      { occurrenceId: "upcoming-2", cellKey: keys.acceptedA },
      { occurrenceId: "upcoming-3", cellKey: keys.declinedA },
      { occurrenceId: "past", cellKey: keys.pastA },
    ];
    const memberBSlots = [{ occurrenceId: "upcoming-1", cellKey: keys.cameraB }];
    const [acceptedA] = await Promise.all([
      makeInitialAcceptedEvidence(memberA, memberASlots, "initial-provider-a"),
      makeInitialAcceptedEvidence(memberB, memberBSlots, "initial-provider-b"),
    ]);
    const followUpActions = await db.collection(COLLECTIONS.teamSchedulingActions)
      .where("churchId", "==", churchId).get();
    const onlyFollowUpActions = followUpActions.docs
      .filter((doc) => doc.data().actionType === "assignment_confirmation_follow_up");
    assert.equal(onlyFollowUpActions.length, 2, "separate roster identities at the same email get separate durable work");
    const actionByMember = new Map(onlyFollowUpActions.map((doc) => [doc.data().recipientId, { actionId: doc.id, ...doc.data() }]));
    assert.equal(actionByMember.get(memberA).dueAt, "2026-03-08T05:00:00.000Z",
      "the one-day delay lands at the start of the church-local DST transition date");
    assert.equal(actionByMember.get(memberA).periodId, "2026-03");
    assert.equal(actionByMember.get(memberA).initialAssignmentCoverage.length, 5);
    assert.equal(actionByMember.get(memberA).initialIntentId, acceptedA.intentId);

    for (const memberId of [memberA, memberB]) {
      const action = actionByMember.get(memberId);
      await db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId).update({ state: "pending",
        enabled: true, dueAt: "2026-03-08T05:00:00.000Z", nextAttemptAt: "2026-03-08T05:00:00.000Z" });
    }
    const dryRun = await runSchedulingAutomationProcessor({ mode: "dry-run", churchId, teamId,
      periodId: "2026-03", limit: 10, processorStateNamespace: `follow-up-${suffix}`, now: () => now });
    assert.equal(dryRun.actions.some((row) => row.actionType === "assignment_confirmation_follow_up"), true);
    assert.equal(providerCalls.length, 0, "dry-run must not call the provider");
    assert.ok(onlyFollowUpActions.every((doc) => doc.data().state === "pending"), "dry-run leaves durable work untouched");

    const execute = await runSchedulingAutomationProcessor({ mode: "execute", churchId, teamId,
      periodId: "2026-03", limit: 10, processorStateNamespace: `follow-up-${suffix}`, now: () => now });
    assert.equal(providerCalls.length, 0, "execute prepares work without sending email");
    assert.ok(execute.summary.claimed >= 2);
    const refreshedActions = await db.collection(COLLECTIONS.teamSchedulingActions)
      .where("churchId", "==", churchId).get();
    const refreshedFollowUps = refreshedActions.docs.filter((doc) =>
      doc.data().actionType === "assignment_confirmation_follow_up");
    const actionA = refreshedFollowUps.find((doc) => doc.data().recipientId === memberA);
    const actionB = refreshedFollowUps.find((doc) => doc.data().recipientId === memberB);
    assert.ok(actionA.data().followUpIntentId);
    assert.ok(actionB.data().followUpIntentId);
    assert.notEqual(actionA.data().followUpIntentId, actionB.data().followUpIntentId,
      "same-address recipients retain separate follow-up identities");
    const intentARef = db.collection(COLLECTIONS.notificationIntents).doc(actionA.data().followUpIntentId);
    const intentBRef = db.collection(COLLECTIONS.notificationIntents).doc(actionB.data().followUpIntentId);
    const intentA = (await intentARef.get()).data();
    assert.equal(intentA.intentType, "assignment_confirmation_follow_up");
    assert.equal(intentA.channel, "email");
    assert.deepEqual(intentA.assignmentCoverage.map(({ occurrenceId, cellKey }) => `${occurrenceId}#${cellKey}`).sort(),
      [`upcoming-1#${keys.audioA}`, `upcoming-1#${keys.cameraA}`].sort(),
      "only current pending upcoming assignments are grouped into the recipient's email");
    assert.notEqual(intentA.idempotencyKey, (await intentBRef.get()).data().idempotencyKey,
      "different recipients sharing an email must not share a delivery identity");

    const respondedSchedule = { ...schedule, responses: { ...schedule.responses,
      "upcoming-1": { ...(schedule.responses["upcoming-1"] || {}),
        [keys.cameraB]: { memberId: memberB, response: "accepted", respondedAt: now.toISOString() } } } };
    await db.collection(COLLECTIONS.teamSchedules).doc(scheduleId).update({ responses: respondedSchedule.responses });
    const live = await runSchedulingAutomationProcessor({ mode: "live", churchId, teamId,
      periodId: "2026-03", limit: 10, processorStateNamespace: `follow-up-${suffix}`, now: () => now });
    assert.equal(live.summary.completed >= 1, true);
    assert.equal(providerCalls.length, 1, "the recipient who answered after preparation is suppressed before dispatch");
    assert.equal(providerCalls[0].to, "shared@example.com");
    assert.equal(providerCalls[0].tags.type, "assignment_confirmation_follow_up");
    assert.match(providerCalls[0].textBody, /Review & Respond/);
    assert.match(providerCalls[0].htmlBody, /schedule-response\//);
    assert.match(providerCalls[0].textBody, /Sunday Gathering/);
    assert.match(providerCalls[0].textBody, /Camera/);
    assert.match(providerCalls[0].textBody, /Audio/);
    assert.doesNotMatch(providerCalls[0].textBody, /Accepted Service|Declined Service|Past Service/);
    const finalSchedule = (await db.collection(COLLECTIONS.teamSchedules).doc(scheduleId).get()).data();
    assert.deepEqual(finalSchedule.responses, respondedSchedule.responses,
      "follow-up delivery never changes assignment response state");
    assert.equal((await intentARef.get()).data().status, "sent");
    assert.equal((await intentBRef.get()).data().status, "suppressed");
    const finalActionA = (await actionA.ref.get()).data();
    assert.equal(finalActionA.state, "completed");
    assert.equal(finalActionA.result.acceptedAssignmentCount, 2);
    assert.equal((await actionB.ref.get()).data().state, "skipped");
    const allCoverage = await db.collection(COLLECTIONS.notificationDeliveries)
      .where("churchId", "==", churchId).get();
    const followUpCoverage = allCoverage.docs.filter((doc) =>
      doc.data().event === "schedule.assignment_confirmation_follow_up");
    assert.equal(followUpCoverage.length, 2);
    assert.ok(followUpCoverage.every((doc) => doc.data().recipientId === memberA && doc.data().status === "sent"));

    const providerCallCount = providerCalls.length;
    await runSchedulingAutomationProcessor({ mode: "live", churchId, teamId, periodId: "2026-03", limit: 10,
      processorStateNamespace: `follow-up-${suffix}`, now: () => now });
    assert.equal(providerCalls.length, providerCallCount, "repeated runs do not resend accepted work");
  } finally {
    setSendEmailForServerTests(null);
    await Promise.all(collectionNames.map((collection) => db.collection(collection)
      .where("churchId", "==", churchId).limit(1000).get()
      .then((rows) => Promise.all(rows.docs.map((row) => row.ref.delete())))));
  }
});
