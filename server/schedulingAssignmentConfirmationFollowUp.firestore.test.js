import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { assignmentConfirmationFollowUpDueAt, buildAcceptedAssignmentConfirmationFollowUpWork } from "./schedulingAssignmentConfirmationFollowUp.js";
import { DEFAULT_SCHEDULING_AUTOMATION_SETTINGS, schedulingSettingsIdFor } from "./schedulingCycles.js";
import { createSchedulingAssignmentConfirmationFollowUpOperation } from "./schedulingAssignmentConfirmationFollowUp.js";
import { acceptScheduleAssignmentEmail, scheduleAssignmentCoverageRows,
  scheduleAssignmentEmailIdentity } from "./scheduleAssignmentEmailDelivery.js";

const enabled = (process.env.WORSHIPSYNC_SERVER_TEST_MODE === "emulator" && Boolean(process.env.FIRESTORE_EMULATOR_HOST));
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
  const lightingPositionId = `assignment-follow-up-lighting-${suffix}`;
  const memberA = `assignment-follow-up-a-${suffix}`;
  const memberB = `assignment-follow-up-b-${suffix}`;
  const settingsId = schedulingSettingsIdFor({ churchId });
  const activationAt = "2026-03-01T00:00:00.000Z";
  const acceptedAt = "2026-03-07T15:00:00.000Z";
  const now = new Date("2026-03-10T16:00:00.000Z");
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
    lightingA: `${lightingPositionId}::1`,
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

  const makeInitialAcceptedEvidence = async (memberId, slots, providerMessageId, {
    intentSuffix = providerMessageId, recipientEmail = "shared@example.com", acceptedAt: receiptAt = acceptedAt,
  } = {}) => {
    const intentId = `initial-email-${memberId}-${intentSuffix}`;
    const claimToken = `${initialClaim}-${memberId}-${intentSuffix}`;
    const intentRef = db.collection(COLLECTIONS.notificationIntents).doc(intentId);
    const coverageRows = scheduleAssignmentCoverageRows({ churchId, scheduleId, recipientEmail,
      memberId, slots, hashValue, collections: COLLECTIONS, db });
    await intentRef.set({ intentId, churchId, teamId, scheduleId, sourceType: "team_schedule", sourceId: scheduleId,
      intentType: "schedule_assignment_email_notification", channel: "email", recipientType: "roster_member",
      recipientId: memberId, memberId, recipientEmail, status: "sending", claimToken,
      assignmentCoverage: coverageRows.map(({ ref, ...row }) => row),
      sendLeaseExpiresAt: new Date(now.getTime() + 300_000).toISOString(), createdAt: receiptAt,
      updatedAt: receiptAt });
    await Promise.all(coverageRows.map((row) => row.ref.set({ churchId, deliveryKey: row.deliveryKey,
      recipient: recipientEmail, recipientId: memberId, event: "schedule.assigned", subject: scheduleId,
      occurrence: `${row.occurrenceId}#${row.cellKey}`, status: "sending", claimToken,
      sendLeaseExpiresAt: new Date(now.getTime() + 300_000).toISOString(), createdAt: receiptAt, updatedAt: receiptAt }, { merge: true })));
    const accepted = await acceptScheduleAssignmentEmail({ db, ref: intentRef, coverageRows, recipientId: memberId,
      claimToken, providerMessageId, timestamp: () => receiptAt,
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
      db.collection(COLLECTIONS.teamPositions).doc(lightingPositionId).set({ positionId: lightingPositionId,
        churchId, teamId, name: "Lighting", label: "Lighting", archivedAt: null }),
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
    const legacyInitialIntentId = `initial-email-${memberA}-initial-provider-a`;
    const legacyFollowUpActionId = hashValue(`${churchId}|assignment_confirmation_follow_up|${legacyInitialIntentId}`);
    const legacyCoverageRows = scheduleAssignmentCoverageRows({ churchId, scheduleId,
      recipientEmail: "shared@example.com", memberId: memberA, slots: memberASlots,
      hashValue, collections: COLLECTIONS, db });
    const legacySeed = await db.runTransaction((transaction) => buildAcceptedAssignmentConfirmationFollowUpWork({
      transaction, db, intent: { intentId: legacyInitialIntentId, churchId, teamId, scheduleId,
        sourceId: scheduleId, sourceType: "team_schedule", intentType: "schedule_assignment_email_notification",
        channel: "email", recipientType: "roster_member", recipientId: memberA, memberId: memberA,
        recipientEmail: "shared@example.com" }, coverageRows: legacyCoverageRows, recipientId: memberA,
      acceptedAt, providerMessageId: "initial-provider-a", collections: COLLECTIONS, hashValue,
    }));
    assert.ok(legacySeed?.data);
    await db.collection(COLLECTIONS.teamSchedulingActions).doc(legacyFollowUpActionId).set({
      ...legacySeed.data, actionId: legacyFollowUpActionId,
    });
    const acceptedA = await makeInitialAcceptedEvidence(memberA, memberASlots, "initial-provider-a");
    const acceptedB = await makeInitialAcceptedEvidence(memberB, memberBSlots, "initial-provider-b");
    const scheduleRef = db.collection(COLLECTIONS.teamSchedules).doc(scheduleId);

    const assignmentsForB = (await scheduleRef.get()).data().assignments;
    assignmentsForB["upcoming-1"][keys.cameraA] = { primaryMemberId: memberB };
    await scheduleRef.update({ assignments: assignmentsForB });
    const acceptedBOverlap = await makeInitialAcceptedEvidence(memberB,
      [{ occurrenceId: "upcoming-1", cellKey: keys.cameraA }], "initial-provider-b-overlap");

    const assignmentsForA = (await scheduleRef.get()).data().assignments;
    assignmentsForA["upcoming-1"][keys.cameraA] = { primaryMemberId: memberA };
    assignmentsForA["upcoming-1"][keys.lightingA] = { primaryMemberId: memberA };
    await scheduleRef.update({ assignments: assignmentsForA });
    await db.collection(COLLECTIONS.teamRosterMembers).doc(memberA).update({ email: "alex-updated@example.com" });
    const acceptedAOverlap = await makeInitialAcceptedEvidence(memberA,
      [{ occurrenceId: "upcoming-1", cellKey: keys.cameraA },
        { occurrenceId: "upcoming-1", cellKey: keys.lightingA }], "initial-provider-a-overlap", {
        intentSuffix: "overlap", recipientEmail: "alex-updated@example.com", acceptedAt: "2026-03-08T15:00:00.000Z",
      });
    await db.collection(COLLECTIONS.teamRosterMembers).doc(memberA).update({ email: "shared@example.com" });

    const historicalCameraCoverage = scheduleAssignmentCoverageRows({ churchId, scheduleId,
      recipientEmail: "shared@example.com", memberId: memberA,
      slots: [{ occurrenceId: "upcoming-1", cellKey: keys.cameraA }], hashValue, collections: COLLECTIONS, db })[0];
    const historicalCameraEvidence = (await historicalCameraCoverage.ref.get()).data();
    assert.equal(historicalCameraEvidence.providerMessageId, "initial-provider-a",
      "the first accepted ledger receipt remains stable after overlapping holder notifications");
    assert.deepEqual(new Set(historicalCameraEvidence.acceptedReceipts.map((receipt) => receipt.providerMessageId)),
      new Set(["initial-provider-a", "initial-provider-b-overlap"]),
      "the shared ledger preserves each later holder receipt without replacing the first receipt");
    assert.deepEqual([...historicalCameraEvidence.acceptedMembers].sort(), [memberA, memberB].sort(),
      "the shared ledger retains both accepted member identities");
    assert.equal((await db.collection(COLLECTIONS.notificationIntents).doc(acceptedA.intentId).get()).data().providerMessageId,
      "initial-provider-a", "the original member's accepted intent receipt remains immutable");

    const followUpActions = await db.collection(COLLECTIONS.teamSchedulingActions)
      .where("churchId", "==", churchId).get();
    const onlyFollowUpActions = followUpActions.docs
      .filter((doc) => doc.data().actionType === "assignment_confirmation_follow_up");
    assert.equal(onlyFollowUpActions.length, 2,
      "overlapping initial notifications merge into one durable follow-up sequence per schedule member");
    const actionsByMember = new Map(onlyFollowUpActions.map((doc) => [doc.data().recipientId,
      { actionId: doc.id, ...doc.data() }]));
    const actionA = actionsByMember.get(memberA);
    const actionB = actionsByMember.get(memberB);
    assert.equal(actionA.dueAt, "2026-03-08T05:00:00.000Z",
      "the one-day delay lands at the start of the church-local DST transition date");
    assert.equal(actionA.periodId, "2026-03");
    assert.equal(actionA.initialAssignmentCoverage.length, 7,
      "the merged receipt retains each immutable source coverage row, including the email-address change");
    assert.equal(actionA.initialReceipts.length, 2);
    assert.deepEqual(new Set(actionA.initialReceipts.map((receipt) => receipt.intentId)),
      new Set([acceptedA.intentId, acceptedAOverlap.intentId]));
    assert.equal(actionB.initialAssignmentCoverage.length, 2);
    assert.equal(actionB.initialReceipts.length, 2);

    for (const action of [actionA, actionB]) {
      await db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId).update({ state: "pending",
        enabled: true, nextAttemptAt: action.dueAt });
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
    const refreshedByMember = new Map(refreshedFollowUps.map((doc) => [doc.data().recipientId, doc]));
    const preparedActionA = refreshedByMember.get(memberA);
    const preparedActionB = refreshedByMember.get(memberB);
    assert.ok(preparedActionA.data().followUpIntentId, JSON.stringify(preparedActionA.data()));
    assert.ok(preparedActionB.data().followUpIntentId, JSON.stringify(preparedActionB.data()));
    assert.notEqual(preparedActionA.data().followUpIntentId, preparedActionB.data().followUpIntentId,
      "same-address recipients retain separate follow-up identities");
    const intentARef = db.collection(COLLECTIONS.notificationIntents).doc(preparedActionA.data().followUpIntentId);
    const intentBRef = db.collection(COLLECTIONS.notificationIntents).doc(preparedActionB.data().followUpIntentId);
    const intentA = (await intentARef.get()).data();
    assert.equal(intentA.intentType, "assignment_confirmation_follow_up");
    assert.equal(intentA.channel, "email");
    assert.deepEqual(intentA.assignmentCoverage.map(({ occurrenceId, cellKey }) => `${occurrenceId}#${cellKey}`).sort(),
      [`upcoming-1#${keys.audioA}`, `upcoming-1#${keys.cameraA}`, `upcoming-1#${keys.lightingA}`].sort(),
      "only current pending upcoming assignments are grouped into the recipient's email");
    assert.equal(intentA.assignmentCoverage.length, 3,
      "the one follow-up intent covers the merged current pending assignments");
    assert.notEqual(intentA.idempotencyKey, (await intentBRef.get()).data().idempotencyKey,
      "different recipients sharing an email must not share a delivery identity");

    const respondedSchedule = { ...schedule, responses: { ...schedule.responses,
      "upcoming-1": { ...(schedule.responses["upcoming-1"] || {}),
        [keys.cameraB]: { memberId: memberB, response: "accepted", respondedAt: now.toISOString() } } } };
    await db.collection(COLLECTIONS.teamSchedules).doc(scheduleId).update({ responses: respondedSchedule.responses });
    const live = await runSchedulingAutomationProcessor({ mode: "live", churchId, teamId,
      periodId: "2026-03", limit: 10, processorStateNamespace: `follow-up-${suffix}`, now: () => now });
    assert.equal(live.summary.completed >= 1, true);
    assert.equal(providerCalls.length, 1,
      "merged accepted work sends one grouped follow-up per schedule member");
    assert.ok(providerCalls.every((payload) => payload.to === "shared@example.com"));
    assert.ok(providerCalls.every((payload) => payload.tags.type === "assignment_confirmation_follow_up"));
    const combinedBodies = providerCalls.map((payload) => payload.textBody).join("\n");
    for (const expected of ["Hi Alex,", "Demo Church", "Media Team", "Sunday Gathering", "Camera", "Audio", "Lighting", "Review & Respond"]) {
      assert.ok(combinedBodies.includes(expected), `provider payload includes ${expected}`);
    }
    assert.equal((combinedBodies.match(/Camera/g) || []).length, 1,
      "overlapping actions do not repeat a previously accepted assignment");
    assert.equal((combinedBodies.match(/Audio/g) || []).length, 1);
    assert.equal((combinedBodies.match(/Lighting/g) || []).length, 1);
    assert.doesNotMatch(combinedBodies, /Hi Blair|Accepted Service|Declined Service|Past Service/);
    assert.ok(providerCalls.every((payload) => /schedule-response\/[A-Za-z0-9_.%\-]+/.test(payload.textBody)),
      "the controlled provider receives signed Review & Respond links");
    const finalSchedule = (await db.collection(COLLECTIONS.teamSchedules).doc(scheduleId).get()).data();
    assert.deepEqual(finalSchedule.responses, respondedSchedule.responses,
      "follow-up delivery never changes assignment response state");
    const finalFollowUps = await db.collection(COLLECTIONS.teamSchedulingActions)
      .where("churchId", "==", churchId).get();
    const finalByMember = new Map(finalFollowUps.docs
      .filter((doc) => doc.data().actionType === "assignment_confirmation_follow_up")
      .map((doc) => [doc.data().recipientId, doc]));
    const finalActionA = finalByMember.get(memberA);
    const finalActionB = finalByMember.get(memberB);
    assert.equal((await intentBRef.get()).data().status, "suppressed");
    assert.equal(finalActionA.data().state, "completed");
    assert.equal(finalActionA.id, legacyFollowUpActionId,
      "the schedule/member canonical ID reuses Phase 5B initial-intent-keyed work");
    assert.equal(finalActionB.data().state, "skipped");
    const allCoverage = await db.collection(COLLECTIONS.notificationDeliveries)
      .where("churchId", "==", churchId).get();
    const followUpCoverage = allCoverage.docs.filter((doc) =>
      doc.data().event === "schedule.assignment_confirmation_follow_up");
    assert.equal(followUpCoverage.length, 3);
    assert.ok(followUpCoverage.every((doc) => doc.data().recipientId === memberA && doc.data().status === "sent"));

    const sentFollowUpIntents = [(await db.collection(COLLECTIONS.notificationIntents)
      .doc(finalActionA.data().followUpIntentId).get()).data()];
    assert.ok(sentFollowUpIntents.every((intent) => intent.status === "sent"));
    const actualCoverageKeys = new Set(sentFollowUpIntents.flatMap((intent) =>
      intent.assignmentCoverage.map(({ occurrenceId, cellKey }) => `${occurrenceId}#${cellKey}`)));
    assert.deepEqual([...actualCoverageKeys].sort(),
      [`upcoming-1#${keys.audioA}`, `upcoming-1#${keys.cameraA}`, `upcoming-1#${keys.lightingA}`].sort(),
      "accepted intent coverage is the disjoint union of assignments actually delivered");
    for (const intent of sentFollowUpIntents) {
      const actualIdentity = scheduleAssignmentEmailIdentity({ churchId, scheduleId, memberId: memberA,
        email: "shared@example.com", slots: intent.assignmentCoverage, purpose: "assignment_confirmation_follow_up", hashValue });
      assert.equal(intent.idempotencyKey, actualIdentity.idempotencyKey);
      assert.equal(intent.providerIdempotencyKey, actualIdentity.providerIdempotencyKey);
    }
    assert.deepEqual(sentFollowUpIntents.map((intent) => intent.messageFingerprint).sort(),
      providerCalls.map((payload) => hashValue(JSON.stringify([payload.subject, payload.textBody, payload.htmlBody]))).sort(),
      "message fingerprints identify the exact controlled payloads sent");

    const providerCallCount = providerCalls.length;
    await runSchedulingAutomationProcessor({ mode: "live", churchId, teamId, periodId: "2026-03", limit: 10,
      processorStateNamespace: `follow-up-${suffix}`, now: () => now });
    assert.equal(providerCalls.length, providerCallCount, "repeated runs do not resend accepted work");

    await db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(settingsId).set({
      assignmentConfirmationFollowUpNotificationChannel: "both",
      assignmentConfirmationFollowUpNotificationChannelRevision: 1,
      assignmentConfirmationFollowUpNotificationChannelUpdatedAt: activationAt,
      automaticSmsDeliveryEnabled: true, automaticSmsDeliveryActivatedAt: activationAt,
      automaticSmsDeliveryAuthorizedAt: activationAt, automaticSmsDeliveryAuthorizedBy: "controlled-test-admin",
      automaticSmsDeliveryAuthorizationRevision: 1,
    }, { merge: true });
    const acceptedEmailIntent = (await db.collection(COLLECTIONS.notificationIntents).doc(acceptedA.intentId).get()).data();
    const smsEligibleWork = await db.runTransaction((transaction) => buildAcceptedAssignmentConfirmationFollowUpWork({
      transaction, db, intent: { intentId: acceptedA.intentId, ...acceptedEmailIntent },
      coverageRows: acceptedA.coverageRows, recipientId: memberA, acceptedAt: acceptedEmailIntent.providerAcceptedAt,
      providerMessageId: acceptedEmailIntent.providerMessageId, collections: COLLECTIONS, hashValue,
    }));
    assert.equal(smsEligibleWork.ref.id, legacyFollowUpActionId,
      "a later channel receipt continues to resolve the completed legacy action");
    assert.deepEqual(smsEligibleWork.data.selectedChannels, { email: true, sms: true },
      "an accepted initial email can authorize a later SMS follow-up when both channels are selected");
    assert.equal(smsEligibleWork.data.initialReceipts[0].channel, "email");
    const terminalLegacyAction = (await db.collection(COLLECTIONS.teamSchedulingActions)
      .doc(legacyFollowUpActionId).get()).data();
    assert.equal(terminalLegacyAction.state, "completed", "late initial evidence never reopens terminal follow-up work");
    assert.ok(terminalLegacyAction.followUpIntentId, "completed follow-up payload identity remains attached");
  } finally {
    setSendEmailForServerTests(null);
    await Promise.all(collectionNames.map((collection) => db.collection(collection)
      .where("churchId", "==", churchId).limit(1000).get()
      .then((rows) => Promise.all(rows.docs.map((row) => row.ref.delete())))));
  }
});

test("transactional dispatch blocks content, contact, and response changes after message rendering", {
  skip: !enabled,
}, async () => {
  process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
  process.env.SCHEDULING_AUTOMATION_EMAIL_ENABLED = "true";
  process.env.FIREBASE_PROJECT_ID = "demo-worshipsync";
  const { COLLECTIONS } = await import("../authService.js");
  const { getFirestore } = await import("firebase-admin/firestore");
  const db = getFirestore();
  const nowValue = new Date("2026-11-30T16:00:00.000Z");
  const now = () => new Date(nowValue);
  const suffix = randomUUID();
  const activationAt = "2026-11-01T00:00:00.000Z";
  const scenarioNames = ["occurrence-time", "service-details", "position-label", "recipient-contact", "response-state"];
  const refs = [];
  const providerCalls = [];
  const getDoc = async (collection, id) => {
    const snapshot = await db.collection(collection).doc(id).get();
    return snapshot.exists ? snapshot.data() : null;
  };
  const makeOperation = (mutate) => createSchedulingAssignmentConfirmationFollowUpOperation({
    COLLECTIONS,
    requireFirestore: () => db,
    getDoc,
    getUserByUid: async () => null,
    getMembershipForUser: async () => null,
    normalizeEmail: (value) => String(value || "").trim().toLowerCase(),
    resolveMemberAddress: (member) => ({ email: member.email, reachable: true }),
    normalizeNotificationPreferences: () => ({ scheduleAssignments: true }),
    isNotificationEnabled: () => true,
    hashValue,
    isValidPortableTimeZone: (timeZone) => {
      try { new Intl.DateTimeFormat("en-US", { timeZone }).format(0); return true; } catch { return false; }
    },
    sendEmail: async (payload) => { providerCalls.push(payload); return { id: `stale-check-${providerCalls.length}` }; },
    emailDeliveryConfigured: true,
    automaticEmailDeliveryEnabled: true,
    renderScheduleAssignmentEmail: async (message) => {
      await mutate();
      const assignmentText = message.assignments.map((assignment) =>
        `${assignment.serviceName} ${assignment.when} ${assignment.positionName} ${assignment.teamName}`).join(" | ");
      return { text: `Hi ${message.memberFirstName}, ${message.churchName} ${assignmentText} ${message.reviewUrl}`,
        html: `<p>Hi ${message.memberFirstName}</p><p>${assignmentText}</p><a href="${message.reviewUrl}">Review</a>` };
    },
    buildAssignmentResponseUrl: () => "https://example.test/schedule-response/controlled-signed-token",
    appBaseUrl: "https://example.test",
  });

  try {
    for (const scenario of scenarioNames) {
      const churchId = `dispatch-check-${scenario}-${suffix}`;
      const teamId = `dispatch-check-team-${scenario}-${suffix}`;
      const scheduleId = `dispatch-check-schedule-${scenario}-${suffix}`;
      const memberId = `dispatch-check-member-${scenario}-${suffix}`;
      const positionId = `dispatch-check-position-${scenario}-${suffix}`;
      const actionId = `dispatch-check-action-${scenario}-${suffix}`;
      const initialIntentId = `dispatch-check-initial-${scenario}-${suffix}`;
      const claimToken = `dispatch-check-claim-${scenario}-${suffix}`;
      const occurrenceId = "service@2099-12-20";
      const cellKey = `${positionId}::0`;
      const settingsId = schedulingSettingsIdFor({ churchId });
      const scheduleRef = db.collection(COLLECTIONS.teamSchedules).doc(scheduleId);
      const memberRef = db.collection(COLLECTIONS.teamRosterMembers).doc(memberId);
      const positionRef = db.collection(COLLECTIONS.teamPositions).doc(positionId);
      const assignmentSlot = { occurrenceId, cellKey };
      const initialCoverage = scheduleAssignmentCoverageRows({ churchId, scheduleId,
        recipientEmail: `${memberId}@example.test`, memberId, slots: [assignmentSlot], hashValue,
        collections: COLLECTIONS, db })[0];
      const initialAcceptedAt = "2026-11-15T16:00:00.000Z";
      const providerMessageId = `initial-receipt-${scenario}`;
      const schedule = {
        churchId, teamId, scheduleId, published: true, publishedAt: activationAt, archivedAt: null,
        occurrences: [{ occurrenceId, name: "Sunday Gathering", serviceDate: "2099-12-20",
          startsAt: "2099-12-20T14:00:00.000Z" }],
        assignments: { [occurrenceId]: { [cellKey]: { primaryMemberId: memberId } } },
        responses: {},
      };
      refs.push(scheduleRef, memberRef, positionRef,
        db.collection(COLLECTIONS.churches).doc(churchId), db.collection(COLLECTIONS.teams).doc(teamId),
        db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(settingsId),
        db.collection(COLLECTIONS.notificationIntents).doc(initialIntentId), initialCoverage.ref,
        db.collection(COLLECTIONS.teamSchedulingActions).doc(actionId));
      await Promise.all([
        db.collection(COLLECTIONS.churches).doc(churchId).set({ churchId, name: "Dispatch Test Church",
          serviceTimeZone: "America/New_York", archivedAt: null }),
        db.collection(COLLECTIONS.teams).doc(teamId).set({ churchId, teamId, name: "Video Team",
          memberIds: [memberId], archivedAt: null }),
        memberRef.set({ churchId, memberId, firstName: "Casey", email: `${memberId}@example.test`, archivedAt: null }),
        positionRef.set({ churchId, teamId, positionId, name: "Camera", label: "Camera", archivedAt: null }),
        scheduleRef.set(schedule),
        db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(settingsId).set({ settingsId, churchId,
          teamId: null, settings: { ...DEFAULT_SCHEDULING_AUTOMATION_SETTINGS },
          availabilityAutomationEnabled: true, availabilityAutomationActivatedAt: activationAt,
          availabilityEmailDeliveryEnabled: true, availabilityEmailDeliveryActivatedAt: activationAt,
          automaticAssignmentConfirmationFollowUpsEnabled: true,
          automaticAssignmentConfirmationFollowUpsActivatedAt: activationAt }),
        db.collection(COLLECTIONS.notificationIntents).doc(initialIntentId).set({ intentId: initialIntentId,
          churchId, teamId, scheduleId, recipientId: memberId, memberId, recipientType: "roster_member",
          recipientEmail: `${memberId}@example.test`, intentType: "schedule_assignment_email_notification",
          channel: "email", status: "sent", providerMessageId, providerAcceptedAt: initialAcceptedAt,
          assignmentCoverage: [{ id: initialCoverage.id, occurrenceId, cellKey }] }),
        initialCoverage.ref.set({ churchId, deliveryKey: initialCoverage.deliveryKey,
          recipientId: memberId, memberId, recipient: `${memberId}@example.test`, event: "schedule.assigned",
          subject: scheduleId, occurrence: `${occurrenceId}#${cellKey}`, status: "sent",
          acceptedMembers: [memberId], providerMessageId, providerAcceptedAt: initialAcceptedAt }),
        db.collection(COLLECTIONS.teamSchedulingActions).doc(actionId).set({ actionId, churchId, teamId,
          scheduleId, actionType: "assignment_confirmation_follow_up", state: "claimed", enabled: true,
          claimToken, claimExpiresAt: new Date(nowValue.getTime() + 300_000).toISOString(), recipientId: memberId,
          initialIntentId, initialProviderMessageId: providerMessageId, initialAcceptedAt,
          initialAssignmentCoverage: [{ id: initialCoverage.id, occurrenceId, cellKey }],
          publicationAt: activationAt, serviceTimeZone: "America/New_York",
          followUpActivationBoundaryAt: activationAt, teamActivationBoundaryAt: activationAt,
          availabilityAutomationActivationBoundaryAt: activationAt, availabilityEmailActivationBoundaryAt: activationAt }),
      ]);

      let mutationApplied = false;
      const mutate = async () => {
        if (mutationApplied) return;
        mutationApplied = true;
        if (scenario === "occurrence-time") {
          await scheduleRef.update({ occurrences: [{ ...schedule.occurrences[0], startsAt: "2099-12-20T15:00:00.000Z" }] });
        } else if (scenario === "service-details") {
          await scheduleRef.update({ occurrences: [{ ...schedule.occurrences[0], name: "Changed Gathering" }] });
        } else if (scenario === "position-label") {
          await positionRef.update({ name: "Video", label: "Video" });
        } else if (scenario === "recipient-contact") {
          await memberRef.update({ email: "changed-contact@example.test" });
        } else {
          await scheduleRef.update({ responses: { [occurrenceId]: {
            [cellKey]: { memberId, response: "accepted", respondedAt: nowValue.toISOString() },
          } } });
        }
      };
      const action = (await db.collection(COLLECTIONS.teamSchedulingActions).doc(actionId).get()).data();
      const outcome = await makeOperation(mutate).deliver({ churchId, teamId, action, claimToken,
        mode: "live", now });
      assert.equal(outcome.skipped, true, `${scenario} changes must invalidate the rendered payload before dispatch`);
      const actionAfter = (await db.collection(COLLECTIONS.teamSchedulingActions).doc(actionId).get()).data();
      assert.ok(actionAfter.followUpIntentId, `${scenario} should retain the prepared intent after pre-dispatch suppression: ${JSON.stringify({ outcome, actionAfter })}`);
      const intentAfter = (await db.collection(COLLECTIONS.notificationIntents).doc(actionAfter.followUpIntentId).get()).data();
      assert.equal(intentAfter.status, "suppressed", `${scenario} leaves a durable pre-dispatch suppression`);
    }
    assert.equal(providerCalls.length, 0, "no stale payload reaches the controlled provider");
  } finally {
    await Promise.all([...new Map(refs.map((ref) => [ref.path, ref])).values()].map((ref) => ref.delete().catch(() => {})));
  }
});
