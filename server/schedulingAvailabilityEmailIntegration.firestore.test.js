import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { planSchedulingCycle, resolveEffectiveSchedulingSettings, schedulingActionIdFor, schedulingCycleIdFor,
  schedulingSettingsIdFor } from "./schedulingCycles.js";
import { createSchedulingCycleHandlers } from "./schedulingCycleHandlers.js";
import { deliveryKey } from "./notificationLedger.js";
import { publishedScheduleAssignmentSnapshotHash } from "./schedulingPublishedScheduleNotification.js";
import { claimManualPublishedScheduleEmail, releaseManualPublishedScheduleEmail } from "./publishedScheduleManualDeliveryFence.js";
import { teamScheduleChangeBaselineId } from "./teamScheduleChangeTracking.js";
import {
  acceptScheduleAssignmentEmail,
  acceptLateScheduleAssignmentEmailReceipt,
  claimScheduleAssignmentReservations,
  confirmScheduleAssignmentEmailDispatch,
  isScheduleAssignmentCoverageAccepted,
  scheduleAssignmentReservationRows,
  updateScheduleAssignmentReservationState,
} from "./scheduleAssignmentEmailDelivery.js";

const enabled = (process.env.WORSHIPSYNC_SERVER_TEST_MODE === "emulator" && Boolean(process.env.FIRESTORE_EMULATOR_HOST));

const deleteChurchRows = async (db, collection, churchId) => {
  const rows = await db.collection(collection).where("churchId", "==", churchId).limit(1000).get();
  await Promise.all(rows.docs.map((row) => row.ref.delete()));
};

test("live scheduling creates the availability request, emails once, and recovers from a repeated run", { skip: !enabled }, async () => {
  process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
  process.env.SCHEDULING_AUTOMATION_EMAIL_ENABLED = "true";
  process.env.SCHEDULE_BULK_DISPATCH_ENABLED = "true";
  process.env.SCHEDULE_BULK_DISPATCH_SEGMENTS_PER_SECOND = "1000";
  process.env.SCHEDULE_BULK_DISPATCH_POLL_INTERVAL_MS = "1000";
  process.env.FIREBASE_PROJECT_ID = "demo-worshipsync";
  process.env.FIREBASE_CLIENT_EMAIL = "scheduling-email-test@demo-worshipsync.iam.gserviceaccount.com";
  process.env.FIREBASE_PRIVATE_KEY = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  }).privateKey;
  // Keep dotenv from supplying a live Realtime Database to this Firestore-only fixture.
  process.env.FIREBASE_DATABASE_URL = "";
  process.env.VITE_FIREBASE_DATABASE_URL = "";

  const { authHandlers, authRuntimeInfo, COLLECTIONS, runSchedulingAutomationProcessor,
    seedChurchServiceTimesForServerTests, setAuthReadObserverForServerTests, setSendEmailForServerTests } = await import("../authService.js");
  const { getFirestore } = await import("firebase-admin/firestore");
  assert.equal(authRuntimeInfo.hasFirestore, true);
  const db = getFirestore();
  const suffix = randomUUID();
  const churchId = `scheduling-email-church-${suffix}`;
  const teamId = `scheduling-email-team-${suffix}`;
  const positionId = `scheduling-email-position-${suffix}`;
  const positionedMemberId = `scheduling-email-positioned-${suffix}`;
  const noEmailMemberId = `scheduling-email-no-contact-${suffix}`;
  const directEmailMemberIds = Array.from({ length: 51 }, (_, index) => `scheduling-email-direct-${suffix}-${index}`);
  const settingsId = schedulingSettingsIdFor({ churchId });
  const namespace = `scheduling-email-${suffix}`;
  let currentTime = new Date("2026-11-27T15:00:00.000Z");
  let activeFormId = "";
  let activeCycleId = "";
  let reminderMutationAttempted = false;
  let responseInjectedDuringReminder = false;
  let responseInjectedMemberId = "";
  const recordAppliedResponse = async (memberId) => {
    const recipientId = `teamIntakeRecipient_${createHash("sha256").update(`${activeFormId}:${memberId}`).digest("hex").slice(0, 32)}`;
    const recipientRef = db.collection(COLLECTIONS.teamIntakeRecipients).doc(recipientId);
    const recipientSnapshot = await recipientRef.get();
    assert.equal(recipientSnapshot.exists, true);
    const submissionId = `teamIntakeSubmission_${createHash("sha256").update(recipientId).digest("hex").slice(0, 32)}`;
    const submittedAt = currentTime.toISOString();
    await Promise.all([
      recipientRef.set({ submissionId, respondedAt: submittedAt, updatedAt: submittedAt }, { merge: true }),
      db.collection(COLLECTIONS.teamIntakeSubmissions).doc(submissionId).set({
        submissionId, churchId, formId: activeFormId, memberId, appliedMemberId: memberId,
        status: "applied", submittedAt, availability: "unavailable",
      }),
    ]);
  };
  const collectionNames = [
    COLLECTIONS.notificationIntents,
    COLLECTIONS.memberships,
    COLLECTIONS.teamIntakeSubmissions,
    COLLECTIONS.teamIntakeRecipients,
    COLLECTIONS.teamIntakeForms,
    COLLECTIONS.teamAvailabilityFormCreationGuards,
    COLLECTIONS.teamSchedulingActions,
    COLLECTIONS.teamSchedulingCycles,
    COLLECTIONS.teamSchedules,
    COLLECTIONS.teamPositions,
    COLLECTIONS.teamRosterMembers,
    COLLECTIONS.teams,
    COLLECTIONS.teamSchedulingAutomationSettings,
    COLLECTIONS.churches,
  ];
  const providerCalls = [];
  const acceptedByIdempotencyKey = new Map();
  setSendEmailForServerTests(async (payload) => {
    providerCalls.push(payload);
    if (payload.tags?.category === "availability_follow_up" && !reminderMutationAttempted) {
      reminderMutationAttempted = true;
      const readyIntents = await db.collection(COLLECTIONS.notificationIntents)
        .where("churchId", "==", churchId).where("cycleId", "==", activeCycleId)
        .where("formId", "==", activeFormId).where("intentType", "==", "availability_follow_up")
        .where("channel", "==", "email").where("status", "==", "ready").limit(5).get();
      const pending = readyIntents.docs.find((doc) => doc.data().memberId);
      if (pending) {
        responseInjectedMemberId = pending.data().memberId;
        await recordAppliedResponse(responseInjectedMemberId);
        responseInjectedDuringReminder = true;
      }
    }
    if (acceptedByIdempotencyKey.has(payload.idempotencyKey)) {
      return { id: acceptedByIdempotencyKey.get(payload.idempotencyKey) };
    }
    const id = `resend-test-${acceptedByIdempotencyKey.size + 1}`;
    acceptedByIdempotencyKey.set(payload.idempotencyKey, id);
    return { id };
  });

  try {
    await db.collection(COLLECTIONS.churches).doc(churchId).set({
      churchId,
      name: "Demo Church",
      status: "active",
      serviceTimeZone: "UTC",
      intakeFormDefaults: { team_availability: {} },
    });
    await db.collection(COLLECTIONS.teams).doc(teamId).set({
      teamId,
      churchId,
      name: "Media Team",
      memberIds: [noEmailMemberId, ...directEmailMemberIds],
      archivedAt: null,
    });
    await db.collection(COLLECTIONS.teamPositions).doc(positionId).set({
      positionId,
      churchId,
      teamId,
      name: "Camera",
      archivedAt: null,
    });
    await db.collection(COLLECTIONS.teamRosterMembers).doc(positionedMemberId).set({
      memberId: positionedMemberId,
      churchId,
      firstName: "Alex",
      lastName: "Position",
      email: "alex.position@example.com",
      positionIds: [positionId],
      archivedAt: null,
      teamMemberships: {},
    });
    await db.collection(COLLECTIONS.teamRosterMembers).doc(noEmailMemberId).set({
      memberId: noEmailMemberId,
      churchId,
      firstName: "Taylor",
      lastName: "NoContact",
      email: "",
      positionIds: [],
      archivedAt: null,
      teamMemberships: { [teamId]: { teamId, status: "active", active: true } },
    });
    await Promise.all(directEmailMemberIds.map((memberId, index) => db.collection(COLLECTIONS.teamRosterMembers).doc(memberId).set({
      memberId,
      churchId,
      firstName: `Direct${index}`,
      lastName: "Member",
      email: `scheduling-direct-${suffix}-${index}@example.com`,
      positionIds: [],
      archivedAt: null,
      teamMemberships: {},
    })));
    await db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(settingsId).set({
      settingsId,
      churchId,
      teamId: null,
      scopeType: "church_defaults",
      settings: {
        frequency: "monthly",
        preparationDay: 24,
        availabilityRequestLeadDays: 60,
        followUpAfterDays: 3,
        leaderSummaryAfterDays: 3,
        availabilityResponseLeadDays: 14,
        localExecutionTime: "09:00",
        publicationPolicy: "manual",
      },
      availabilityAutomationEnabled: true,
      availabilityFormCreationEnabled: true,
      availabilityAutomationActivatedAt: "2026-11-01T00:00:00.000Z",
      availabilityEmailDeliveryEnabled: true,
      availabilityEmailDeliveryActivatedAt: "2026-11-01T00:00:00.000Z",
      availabilityEmailDeliveryDisabledAt: null,
      availabilitySmsDeliveryEnabled: false,
      revision: 1,
    });
    seedChurchServiceTimesForServerTests({
      churchId,
      services: [{
        id: "sabbath-service",
        serviceId: "sabbath-service",
        churchId,
        name: "Sabbath Service",
        reccurence: "weekly",
        dayOfWeek: 6,
        time: "10:00",
        positionRequirements: [{ positionId, count: 1 }],
      }],
    });

    const run = (mode = "live", targetPeriodId = "2027-02") => runSchedulingAutomationProcessor({
      mode,
      churchId,
      teamId,
      periodId: targetPeriodId,
      limit: 10,
      processorStateNamespace: namespace,
      now: () => new Date(currentTime),
    });
    const dryRun = await run("dry-run");
    const requestPreview = dryRun.actions.find((action) => action.actionType === "availability_request")
      ?.availabilityPreview;
    assert.deepEqual({
      formAction: requestPreview?.formAction,
      recipientCount: requestPreview?.recipientCount,
      emailEligibleCount: requestPreview?.emailEligibleCount,
      noEmailContactCount: requestPreview?.noEmailContactCount,
    }, {
      formAction: "create",
      recipientCount: 53,
      emailEligibleCount: 52,
      noEmailContactCount: 1,
    });
    for (const collection of [COLLECTIONS.teamSchedulingCycles, COLLECTIONS.teamIntakeForms,
      COLLECTIONS.teamIntakeRecipients, COLLECTIONS.notificationIntents, COLLECTIONS.teamSchedulingActions]) {
      assert.equal((await db.collection(collection).where("churchId", "==", churchId).get()).size, 0,
        `dry-run must not write to ${collection}`);
    }
    assert.equal(providerCalls.length, 0, "dry-run must not call the email provider");

    const first = await run();
    const firstActionRows = (await db.collection(COLLECTIONS.teamSchedulingActions).where("churchId", "==", churchId).get())
      .docs.map((doc) => ({ actionType: doc.data().actionType, state: doc.data().state,
        lastError: doc.data().lastError, result: doc.data().result }));
    assert.equal(first.summary.completed, 1, JSON.stringify({ summary: first.summary, actions: firstActionRows }));
    assert.equal(first.summary.claimed, 2, JSON.stringify({ summary: first.summary, actions: firstActionRows }));

    const cycles = await db.collection(COLLECTIONS.teamSchedulingCycles).where("churchId", "==", churchId).get();
    const forms = await db.collection(COLLECTIONS.teamIntakeForms).where("churchId", "==", churchId).get();
    assert.equal(cycles.size, 1);
    assert.equal(forms.size, 1);
    const cycle = cycles.docs[0].data();
    activeCycleId = cycle.cycleId;
    const form = forms.docs[0].data();
    activeFormId = form.formId;
    assert.equal(form.teamIds[0], teamId);
    assert.equal(form.startDate, "2027-02-01");
    assert.equal(form.endDate, "2027-02-28");
    assert.equal(form.responseDeadline, cycle.deadlines.availabilityResponse.localDate);
    assert.ok(form.availabilityOccurrences.some((occurrence) => occurrence.serviceId === "sabbath-service"));

    const recipients = await db.collection(COLLECTIONS.teamIntakeRecipients)
      .where("churchId", "==", churchId).where("formId", "==", form.formId).get();
    assert.equal(recipients.size, 53);
    assert.ok(recipients.docs.every((doc) => doc.data().recipientTokenCiphertext && doc.data().recipientTokenHash));
    const byMember = new Map(recipients.docs.map((doc) => [doc.data().memberId, { recipientId: doc.id, ...doc.data() }]));
    assert.ok(byMember.has(positionedMemberId), "position-based team eligibility must create a recipient");
    assert.ok(byMember.has(noEmailMemberId), "lack of email must not exclude the availability request");
    assert.equal(await authHandlers.isAvailabilityRecipientInFormScope({
      churchId, formId: form.formId, recipientId: byMember.get(noEmailMemberId).recipientId, memberId: noEmailMemberId,
    }), true);
    const credentialsByRecipientId = new Map(recipients.docs.map((doc) => [doc.id, {
      recipientTokenHash: doc.data().recipientTokenHash,
      recipientTokenCiphertext: doc.data().recipientTokenCiphertext,
    }]));

    const intents = await db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", churchId).where("formId", "==", form.formId).get();
    assert.equal(intents.size, 52);
    const allIntentRows = intents.docs.map((doc) => doc.data());
    const sentIntents = allIntentRows.filter((row) => row.status === "sent");
    assert.equal(sentIntents.length, 50);
    assert.ok(sentIntents.every((intent) => intent.channel === "email" && intent.providerMessageId));
    assert.ok(sentIntents.every((intent) => !Object.hasOwn(intent, "publicUrl")));
    assert.ok(allIntentRows.some((intent) => intent.memberId === positionedMemberId));
    assert.equal(providerCalls.length, 50);
    assert.ok(providerCalls.every((call) => /February 2027 availability/.test(call.subject)));
    assert.ok(providerCalls.every((call) => /\/a\//.test(call.textBody) && call.idempotencyKey));

    const actions = await db.collection(COLLECTIONS.teamSchedulingActions).where("churchId", "==", churchId).get();
    const requestAction = actions.docs.map((doc) => doc.data()).find((action) => action.actionType === "availability_request");
    const deliveryAction = actions.docs.map((doc) => doc.data()).find((action) => action.actionType === "availability_email_delivery");
    assert.equal(requestAction.state, "completed");
    assert.equal(deliveryAction.state, "retryable_failure");
    assert.equal(deliveryAction.result.acceptedCount, 50);
    assert.equal(deliveryAction.result.pendingCount, 2);
    assert.equal(deliveryAction.result.noEmailContactCount, 1);
    assert.equal(deliveryAction.result.uncertainCount, 0);

    // Simulate a previously queued intent whose member no longer has email.
    // It must not disappear from reconciliation merely because current audience
    // discovery excludes that member.
    const queued = intents.docs.find((doc) => doc.data().status === "ready").data();
    const obsoleteRef = db.collection(COLLECTIONS.notificationIntents).doc(`obsolete-${suffix}`);
    await obsoleteRef.set({ ...queued, intentId: obsoleteRef.id, memberId: noEmailMemberId,
      recipientId: byMember.get(noEmailMemberId).recipientId, idempotencyKey: `obsolete-${suffix}` });
    currentTime = new Date("2026-11-27T15:01:00.000Z");
    const continued = await run();
    assert.equal(continued.summary.claimed, 1);
    assert.equal(continued.summary.completed, 1);
    assert.equal(providerCalls.length, 52);
    assert.ok(providerCalls.some((call) => /alex\.position@example\.com/.test(call.to)));
    const completedDelivery = (await db.collection(COLLECTIONS.teamSchedulingActions)
      .where("churchId", "==", churchId).get()).docs.map((doc) => doc.data())
      .find((action) => action.actionType === "availability_email_delivery");
    assert.equal(completedDelivery.state, "completed");
    assert.equal(completedDelivery.result.acceptedCount, 52);
    assert.equal((await obsoleteRef.get()).data().status, "suppressed");
    assert.equal(completedDelivery.result.suppressedCount, 1);
    await obsoleteRef.delete();

    const repeated = await run();
    assert.equal(repeated.summary.claimed, 0);
    assert.equal(providerCalls.length, 52);
    assert.equal((await db.collection(COLLECTIONS.teamIntakeForms).where("churchId", "==", churchId).get()).size, 1);
    assert.equal((await db.collection(COLLECTIONS.notificationIntents).where("churchId", "==", churchId).get()).size, 52);
    const finalRecipients = await db.collection(COLLECTIONS.teamIntakeRecipients)
      .where("churchId", "==", churchId).where("formId", "==", form.formId).get();
    assert.equal(finalRecipients.size, credentialsByRecipientId.size);
    for (const row of finalRecipients.docs) {
      assert.deepEqual({
        recipientTokenHash: row.data().recipientTokenHash,
        recipientTokenCiphertext: row.data().recipientTokenCiphertext,
      }, credentialsByRecipientId.get(row.id));
    }

    // The response contract counts applied submissions, including an all-unavailable response.
    await recordAppliedResponse(directEmailMemberIds[0]);
    await recordAppliedResponse(directEmailMemberIds[1]);

    // More than 500 unrelated, historical SMS rows must not exhaust a targeted email-purpose query.
    const manualSmsRows = Array.from({ length: 501 }, (_, index) => ({
      intentId: `manual-sms-${suffix}-${index}`,
      churchId,
      formId: activeFormId,
      cycleId: cycle.cycleId,
      intentType: "availability_request",
      sourceType: "manual",
      status: "sent",
      recipientId: `manual-recipient-${index}`,
      createdAt: currentTime.toISOString(),
    }));
    await Promise.all(manualSmsRows.map((row) => db.collection(COLLECTIONS.notificationIntents).doc(row.intentId).set(row)));

    currentTime = new Date("2026-11-29T15:01:00.000Z");
    const earlyReminderRun = await run();
    assert.equal(earlyReminderRun.summary.claimed, 1);
    assert.equal(earlyReminderRun.summary.waitingForDelivery, 1);
    assert.equal(providerCalls.length, 52, "the configured interval must elapse after actual initial acceptance");
    const waitingReminder = (await db.collection(COLLECTIONS.teamSchedulingActions).where("churchId", "==", churchId).get())
      .docs.map((doc) => doc.data()).find((action) => action.actionType === "availability_follow_up");
    assert.equal(waitingReminder.state, "retryable_failure");
    assert.equal(waitingReminder.nextAttemptAt, "2026-11-30T15:00:00.000Z");

    currentTime = new Date("2026-11-30T15:01:00.000Z");
    const reminderRun = await run();
    assert.equal(reminderRun.summary.completed, 1);
    assert.equal(responseInjectedDuringReminder, true, "a response arriving after intent creation must suppress an unsent reminder");
    const reminderIntents = await db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", churchId).where("cycleId", "==", cycle.cycleId)
      .where("formId", "==", activeFormId).where("intentType", "==", "availability_follow_up")
      .where("channel", "==", "email").get();
    const reminderRows = reminderIntents.docs.map((doc) => doc.data());
    assert.equal(reminderRows.filter((row) => row.status === "sent").length, 49);
    assert.equal(reminderRows.filter((row) => row.status === "suppressed").length, 1);
    assert.equal(reminderRows.find((row) => row.memberId === responseInjectedMemberId)?.status, "suppressed");
    const reminderAction = (await db.collection(COLLECTIONS.teamSchedulingActions).where("churchId", "==", churchId).get())
      .docs.map((doc) => doc.data()).find((action) => action.actionType === "availability_follow_up");
    assert.equal(reminderAction.state, "completed");
    assert.equal(reminderAction.result.acceptedCount, 49);
    const acceptedBeforeRepeat = providerCalls.length;
    await Promise.all([run(), run()]);
    assert.equal(providerCalls.length, acceptedBeforeRepeat, "repeated concurrent reminder runs must not duplicate accepted sends");

    const eligibleLeaders = [
      { uid: `admin-${suffix}`, email: `admin-${suffix}@example.com`, role: "admin",
        permissions: { teamScopes: { [teamId]: "edit" } }, notifications: { scheduleResponses: "on" } },
      { uid: `lead-${suffix}`, email: `lead-${suffix}@example.com`, role: "member",
        permissions: { teamScopes: { [teamId]: "edit" } }, notifications: { scheduleResponses: "default" } },
      { uid: `muted-lead-${suffix}`, email: `muted-${suffix}@example.com`, role: "member",
        permissions: { teamScopes: { [teamId]: "edit" } }, notifications: { scheduleResponses: "off" } },
      { uid: `other-team-lead-${suffix}`, email: `other-${suffix}@example.com`, role: "member",
        permissions: { teamScopes: { [`other-team-${suffix}`]: "edit" } }, notifications: { scheduleResponses: "on" } },
      { uid: `global-editor-${suffix}`, email: `global-${suffix}@example.com`, role: "member",
        permissions: { teams: "edit", teamScopes: {} }, notifications: { scheduleResponses: "on" } },
    ];
    await Promise.all(eligibleLeaders.flatMap((leader) => [
      db.collection(COLLECTIONS.users).doc(leader.uid).set({ uid: leader.uid, primaryEmail: leader.email, email: leader.email, disabled: false }),
      db.collection(COLLECTIONS.memberships).doc(`${churchId}_${leader.uid}`).set({
        churchId, userId: leader.uid, role: leader.role, status: "active",
        permissions: leader.permissions, notifications: leader.notifications,
      }),
    ]));
    currentTime = new Date("2026-12-01T15:00:00.000Z");
    const summaryRun = await Promise.all([run(), run()]);
    assert.equal(summaryRun.reduce((sum, result) => sum + result.summary.completed, 0), 1);
    const summaryIntents = await db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", churchId).where("cycleId", "==", cycle.cycleId)
      .where("formId", "==", activeFormId).where("intentType", "==", "leader_summary")
      .where("channel", "==", "email").get();
    const summaryRows = summaryIntents.docs.map((doc) => doc.data());
    assert.equal(summaryRows.filter((row) => row.status === "sent").length, 2);
    assert.deepEqual(new Set(summaryRows.map((row) => row.recipientId)),
      new Set([`admin-${suffix}`, `lead-${suffix}`]));
    const summaryAction = (await db.collection(COLLECTIONS.teamSchedulingActions).where("churchId", "==", churchId).get())
      .docs.map((doc) => doc.data()).find((action) => action.actionType === "leader_summary");
    assert.equal(summaryAction.state, "completed");
    assert.equal(summaryAction.result.volunteersRequested, 53);
    assert.equal(summaryAction.result.responsesReceived, 3);
    assert.equal(summaryAction.result.responsesOutstanding, 50);
    const summaryEmails = providerCalls.filter((call) => call.tags?.category === "leader_summary");
    assert.equal(summaryEmails.length, 2);
    assert.ok(summaryEmails.every((call) => /Volunteers requested:\s*53/.test(call.textBody)));
    assert.ok(summaryEmails.every((call) => /Responses received:\s*3/.test(call.textBody)));
    assert.ok(summaryEmails.every((call) => /Responses outstanding:\s*50/.test(call.textBody)));
    assert.ok(summaryEmails.every((call) => call.textBody.includes("/#/teams")));
    assert.ok(summaryEmails.every((call) => !call.textBody.includes("/a/")));

    const preservedManualSms = await db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", churchId).get();
    const smsRows = preservedManualSms.docs.filter((doc) => doc.data().sourceType === "manual");
    assert.equal(smsRows.length, 501);
    assert.ok(smsRows.every((doc) => !Object.hasOwn(doc.data(), "channel")));

    const beforeDeadlineChecks = providerCalls.length;
    const currentDefaults = (await db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(settingsId).get()).data();
    const effective = resolveEffectiveSchedulingSettings({ defaults: currentDefaults, override: { mode: "inherit" } });
    const seedCycle = async (periodId, seededFormId, { reminderState = "pending", responseDeadlineLocalDate,
      followUpDueAt = currentTime.toISOString() } = {}) => {
      const planned = planSchedulingCycle({ churchId, teamId, periodId, serviceTimeZone: "UTC", effective,
        createdAt: currentTime.toISOString(), createdBy: null });
      if (responseDeadlineLocalDate) {
        planned.cycle.deadlines.availabilityResponse = {
          ...planned.cycle.deadlines.availabilityResponse,
          localDate: responseDeadlineLocalDate,
          dueAt: "2026-12-22T00:00:00.000Z",
        };
      }
      planned.cycle.automationEnabled = true;
      planned.cycle.availabilityFormCreationEnabled = true;
      planned.cycle.activationBoundaryAt = currentDefaults.availabilityAutomationActivatedAt;
      planned.cycle.availabilityFormIds = [seededFormId];
      const actionsForCycle = planned.actions.map((action) => {
        if (["availability_request", "availability_email_delivery"].includes(action.actionType)) {
          return { ...action, state: "completed", enabled: false, relatedFormId: seededFormId };
        }
        if (action.actionType === "availability_follow_up") {
          return { ...action, state: reminderState, enabled: reminderState === "pending",
            dueAt: followUpDueAt,
            relatedFormId: seededFormId,
            deliveryAuthorization: { kind: "catch_up", authorizedAt: currentTime.toISOString(),
              activationBoundaryAt: currentDefaults.availabilityEmailDeliveryActivatedAt, authorizedBy: `admin-${suffix}` } };
        }
        if (action.actionType === "leader_summary") return { ...action, state: "completed", enabled: false };
        return action;
      });
      const responseDeadline = planned.cycle.deadlines.availabilityResponse.localDate;
      const form = {
        formId: seededFormId, churchId, purpose: "team_availability", active: true, archivedAt: null,
        schedulingCycleId: planned.cycle.cycleId, teamIds: [teamId], startDate: planned.cycle.periodStart,
        endDate: planned.cycle.periodEnd, responseDeadline,
        enabledFields: ["availability"], availabilityOccurrences: [{ occurrenceId: `occ-${seededFormId}`, startsAt: "2027-01-01T10:00:00.000Z" }],
      };
      await Promise.all([
        db.collection(COLLECTIONS.teamSchedulingCycles).doc(planned.cycle.cycleId).set(planned.cycle),
        db.collection(COLLECTIONS.teamIntakeForms).doc(seededFormId).set(form),
        ...actionsForCycle.map((action) => db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId).set(action)),
      ]);
      return { cycle: planned.cycle, actions: actionsForCycle, form };
    };

    // A late but accepted initial request cannot trigger an immediate reminder when the full interval will not fit.
    currentTime = new Date("2026-12-20T15:00:00.000Z");
    const lateFormId = `late-form-${suffix}`;
    const late = await seedCycle("2027-03", lateFormId, { responseDeadlineLocalDate: "2026-12-21" });
    const lateMemberId = `late-member-${suffix}`;
    const lateRecipientId = `teamIntakeRecipient_${createHash("sha256").update(`${lateFormId}:${lateMemberId}`).digest("hex").slice(0, 32)}`;
    const teamSnapshot = await db.collection(COLLECTIONS.teams).doc(teamId).get();
    await Promise.all([
      db.collection(COLLECTIONS.teams).doc(teamId).set({ memberIds: [...(teamSnapshot.data().memberIds || []), lateMemberId] }, { merge: true }),
      db.collection(COLLECTIONS.teamRosterMembers).doc(lateMemberId).set({
        memberId: lateMemberId, churchId, firstName: "Late", lastName: "Acceptance", email: `late-${suffix}@example.com`,
        archivedAt: null, positionIds: [], teamMemberships: { [teamId]: { teamId, status: "active", active: true } },
      }),
      db.collection(COLLECTIONS.teamIntakeRecipients).doc(lateRecipientId).set({
        recipientId: lateRecipientId, churchId, formId: lateFormId, memberId: lateMemberId, revokedAt: null,
      }),
    ]);
    // A reminder can be claimed while the initial worker is still preparing this recipient.
    const initialActionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(
      late.actions.find((action) => action.actionType === "availability_email_delivery").actionId);
    await initialActionRef.update({ state: "claimed", claimExpiresAt: "2026-12-20T15:05:00.000Z" });
    await run("live", "2027-03");
    const reminderRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(
      late.actions.find((action) => action.actionType === "availability_follow_up").actionId);
    assert.equal((await reminderRef.get()).data().state, "retryable_failure");
    assert.equal(providerCalls.length, beforeDeadlineChecks);
    await initialActionRef.update({ state: "completed" });
    currentTime = new Date("2026-12-20T15:01:00.000Z");
    const initialLogicalIdentity = [churchId, late.cycle.cycleId, lateFormId, lateRecipientId, "availability_request", "email"].join("|");
    const initialIdempotencyKey = createHash("sha256").update(initialLogicalIdentity).digest("hex");
    const initialIntentId = createHash("sha256").update(`${churchId}|notification-intent|${initialIdempotencyKey}`).digest("hex");
    await db.collection(COLLECTIONS.notificationIntents).doc(initialIntentId).set({
      intentId: initialIntentId, churchId, cycleId: late.cycle.cycleId, formId: lateFormId,
      recipientId: lateRecipientId, memberId: lateMemberId, intentType: "availability_request",
      channel: "email", idempotencyKey: initialIdempotencyKey, status: "sent",
      providerMessageId: `late-initial-${suffix}`, providerAcceptedAt: "2026-12-20T15:00:00.000Z",
      sentAt: "2026-12-20T15:00:00.000Z",
    });
    const lateResult = await run("live", "2027-03");
    assert.equal(lateResult.summary.skipped, 1);
    assert.equal(providerCalls.length, beforeDeadlineChecks);
    const lateAction = (await db.collection(COLLECTIONS.teamSchedulingActions).doc(
      late.actions.find((action) => action.actionType === "availability_follow_up").actionId).get()).data();
    assert.equal(lateAction.state, "skipped");
    assert.equal(lateAction.result.lateInitialNotificationSkippedCount, 1);

    // A cycle past its response deadline is held before the sender runs.
    const expired = await seedCycle("2026-12", `expired-form-${suffix}`);
    const expiredResult = await run("live", "2026-12");
    assert.ok(expiredResult.summary.skipped >= 1);
    assert.equal(providerCalls.length, beforeDeadlineChecks);
    const expiredAction = (await db.collection(COLLECTIONS.teamSchedulingActions).doc(
      expired.actions.find((action) => action.actionType === "availability_follow_up").actionId).get()).data();
    assert.equal(expiredAction.state, "skipped");

    // A malformed or mismatched submission must hold a leader summary so it
    // cannot report an authoritative response total from incomplete metadata.
    const reviewMemberId = noEmailMemberId;
    const reviewRecipientId = byMember.get(reviewMemberId).recipientId;
    const invalidSubmissionId = `invalid-submission-${suffix}`;
    const recipientRef = db.collection(COLLECTIONS.teamIntakeRecipients).doc(reviewRecipientId);
    await Promise.all([
      recipientRef.set({ submissionId: invalidSubmissionId }, { merge: true }),
      db.collection(COLLECTIONS.teamIntakeSubmissions).doc(invalidSubmissionId).set({
        submissionId: invalidSubmissionId, churchId, formId: `different-form-${suffix}`,
        memberId: reviewMemberId, appliedMemberId: reviewMemberId, status: "applied",
        submittedAt: currentTime.toISOString(), availability: "unavailable",
      }),
    ]);
    const beforeMetadataReview = providerCalls.length;
    const summaryActionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(summaryAction.actionId);
    await summaryActionRef.set({ state: "pending", enabled: true, dueAt: currentTime.toISOString(),
      relatedFormId: activeFormId }, { merge: true });
    const metadataReviewPreview = await run("dry-run", "2027-02");
    const previewAction = metadataReviewPreview.actions.find((action) => action.actionType === "leader_summary");
    assert.equal(previewAction?.availabilityPreview?.eligible, false);
    assert.equal(previewAction?.availabilityPreview?.responseMetadataReviewCount, 1);
    assert.equal(providerCalls.length, beforeMetadataReview, "dry-run must not dispatch an email");
    const metadataReviewResult = await run("live", "2027-02");
    assert.equal(metadataReviewResult.summary.reviewRequired, 1);
    assert.equal(providerCalls.length, beforeMetadataReview, "ambiguous response metadata must block the summary before dispatch");
    const heldSummary = (await summaryActionRef.get()).data();
    assert.equal(heldSummary.state, "review_required");
    assert.equal(heldSummary.result.lifecycle, "response_metadata_review_required");
    const heldIntents = await db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", churchId).where("cycleId", "==", cycle.cycleId)
      .where("formId", "==", activeFormId).where("intentType", "==", "leader_summary")
      .where("channel", "==", "email").get();
    assert.equal(heldIntents.size, summaryRows.length, "the held run must not create more logical summary intents");

    const raceFormId = `preference-form-${suffix}`;
    const race = await seedCycle("2027-04", raceFormId);
    const linkedMembers = directEmailMemberIds.slice(0, 12);
    const membershipRef = (memberId) => db.collection(COLLECTIONS.memberships).doc(`${churchId}_${memberId}`);
    for (const memberId of linkedMembers) {
      await Promise.all([
        db.collection(COLLECTIONS.teamRosterMembers).doc(memberId).update({ userId: memberId }),
        db.collection(COLLECTIONS.users).doc(memberId).set({ uid: memberId, email: `${memberId}@example.com` }),
        membershipRef(memberId).set({ churchId, userId: memberId, status: "active", role: "member" }),
      ]);
    }
    const prepared = await authHandlers.prepareAvailabilityNotificationRecipients({ churchId, formId: raceFormId,
      memberIds: linkedMembers, purpose: "availability_request", channel: "email", actorUid: "test" });
    const ordered = prepared.results.sort((a, b) => a.recipientId < b.recipientId ? -1 : 1);
    const [muted, removed] = ordered.slice(-2);
    let changed;
    setSendEmailForServerTests(async (payload) => {
      changed ||= Promise.all([
        membershipRef(muted.memberId).update({ "notifications.availabilityRequests": "off" }),
        membershipRef(removed.memberId).update({ status: "inactive" }),
      ]);
      await changed;
      return { id: payload.idempotencyKey };
    });
    const delivery = race.actions.find((action) => action.actionType === "availability_email_delivery");
    const deliveryRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(delivery.actionId);
    await deliveryRef.update({ state: "pending", enabled: true, dueAt: currentTime.toISOString(),
      deliveryAuthorization: { kind: "automatic", authorizedAt: currentTime.toISOString(),
        activationBoundaryAt: currentDefaults.availabilityEmailDeliveryActivatedAt } });
    await run("live", "2027-04");
    const delivered = (await deliveryRef.get()).data();
    assert.equal(delivered.result.acceptedCount, 10);
    const evidence = await db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", churchId).where("formId", "==", raceFormId).get();
    const reasons = new Map(evidence.docs.map((doc) => [doc.data().memberId, doc.data().suppressionReason]));
    assert.equal(reasons.get(muted.memberId), "email_preference_disabled");
    assert.equal(reasons.get(removed.memberId), "account_not_active");
  } finally {
    setSendEmailForServerTests(null);
    await Promise.all(directEmailMemberIds.slice(0, 12).map((id) => db.collection(COLLECTIONS.users).doc(id).delete()));
    await Promise.all(collectionNames.map((collection) => deleteChurchRows(db, collection, churchId)));
  }
});

test("automatic draft preparation uses the saved schedule model and notifies leaders independently", { skip: !enabled }, async (t) => {
  process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
  process.env.SCHEDULING_AUTOMATION_EMAIL_ENABLED = "true";
  process.env.FIREBASE_PROJECT_ID = "demo-worshipsync";
  process.env.FIREBASE_CLIENT_EMAIL = "scheduling-email-test@demo-worshipsync.iam.gserviceaccount.com";
  process.env.FIREBASE_PRIVATE_KEY = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  }).privateKey;
  process.env.FIREBASE_DATABASE_URL = "";
  process.env.VITE_FIREBASE_DATABASE_URL = "";

  const { COLLECTIONS, runSchedulingAutomationProcessor, seedChurchServiceTimesForServerTests,
    setSendEmailForServerTests } = await import("../authService.js");
  const { buildTeamSchedulePeriod } = await import("../client/src/pages/Teams/schedule/teamSchedulePeriod.ts");
  const { setDraftPreparationCheckpointForServerTests } = await import("./schedulingDraftPreparation.js");
  const { makeSlotKey } = await import("../client/src/pages/Teams/schedule/scheduleRequirements.ts");
  const { getFirestore } = await import("firebase-admin/firestore");
  const db = getFirestore();
  const suffix = randomUUID();
  const churchId = `draft-prep-church-${suffix}`;
  const teamId = `draft-prep-team-${suffix}`;
  const positionId = `draft-prep-position-${suffix}`;
  const leaderId = `draft-prep-leader-${suffix}`;
  const volunteerId = `draft-prep-volunteer-${suffix}`;
  const leaderUid = `draft-prep-user-${suffix}`;
  const settingsId = schedulingSettingsIdFor({ churchId });
  const namespace = `draft-prep-${suffix}`;
  let currentTime = new Date("2026-11-27T15:00:00.000Z");
  let failFirstDraftNotification = true;
  const providerCalls = [];
  const extraUserIds = [];
  const collectionNames = [COLLECTIONS.notificationIntents, COLLECTIONS.memberships,
    COLLECTIONS.teamSchedulingActions, COLLECTIONS.teamSchedulingCycles, COLLECTIONS.teamSchedules,
    COLLECTIONS.teamPositions, COLLECTIONS.teamRosterMembers, COLLECTIONS.teams, COLLECTIONS.teamScheduleOccurrenceOwners,
    COLLECTIONS.teamSchedulingAutomationSettings, COLLECTIONS.churches];
  setSendEmailForServerTests(async (payload) => {
    providerCalls.push(payload);
    if (payload.tags?.category === "draft_ready_notification" && failFirstDraftNotification) {
      failFirstDraftNotification = false;
      throw Object.assign(new Error("controlled temporary provider backoff"), { statusCode: 429 });
    }
    return { id: payload.idempotencyKey };
  });
  try {
    await db.collection(COLLECTIONS.churches).doc(churchId).set({
      churchId, name: "Draft Demo Church", status: "active", serviceTimeZone: "UTC",
    });
    await db.collection(COLLECTIONS.teams).doc(teamId).set({
      teamId, churchId, name: "Media Team", memberIds: [leaderId, volunteerId], archivedAt: null,
    });
    await db.collection(COLLECTIONS.teamPositions).doc(positionId).set({
      positionId, churchId, teamId, name: "Camera", archivedAt: null,
    });
    await db.collection(COLLECTIONS.teamRosterMembers).doc(leaderId).set({
      memberId: leaderId, churchId, userId: leaderUid, firstName: "Morgan", lastName: "Leader",
      email: "morgan@example.com", positionIds: [], archivedAt: null,
      teamMemberships: { [teamId]: { teamId, status: "active", active: true, isTeamLead: true } },
    });
    await db.collection(COLLECTIONS.teamRosterMembers).doc(volunteerId).set({
      memberId: volunteerId, churchId, firstName: "Casey", lastName: "Volunteer",
      email: "casey@example.com", positionIds: [positionId], servingFrequency: "as_needed",
      recurringAvailability: { weeksOfMonth: [], includeLastWeekOfMonth: false },
      archivedAt: null, teamMemberships: { [teamId]: { teamId, status: "active", active: true } },
    });
    await db.collection(COLLECTIONS.users).doc(leaderUid).set({
      uid: leaderUid, email: "morgan@example.com", primaryEmail: "morgan@example.com",
    });
    await db.collection(COLLECTIONS.memberships).doc(`${churchId}_${leaderUid}`).set({
      churchId, userId: leaderUid, status: "active", role: "member",
      notifications: { scheduleResponses: "default" },
    });
    await db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(settingsId).set({
      settingsId, churchId, teamId: null, scopeType: "church_defaults",
      settings: {
        frequency: "monthly", preparationDay: 24, availabilityRequestLeadDays: 60,
        followUpAfterDays: 3, leaderSummaryAfterDays: 3, availabilityResponseLeadDays: 14,
        localExecutionTime: "09:00", publicationPolicy: "manual",
      },
      availabilityAutomationEnabled: true,
      availabilityFormCreationEnabled: false,
      availabilityAutomationActivatedAt: "2026-11-01T00:00:00.000Z",
      availabilityEmailDeliveryEnabled: true,
      availabilityEmailDeliveryActivatedAt: "2026-11-01T00:00:00.000Z",
      automaticDraftPreparationEnabled: true,
      automaticDraftPreparationActivatedAt: "2026-11-01T00:00:00.000Z",
      revision: 1,
    });
    const service = {
      id: "sabbath-service", serviceId: "sabbath-service", churchId, name: "Sabbath Service",
      reccurence: "weekly", dayOfWeek: 6, time: "10:00",
      positionRequirements: [{ positionId, count: 1 }],
    };
    seedChurchServiceTimesForServerTests({ churchId, services: [service] });

    const run = (mode, periodId = "2026-12") => runSchedulingAutomationProcessor({ mode, churchId, teamId, periodId,
      logger: { info() {}, error() {} },
      limit: 10, processorStateNamespace: namespace, now: () => new Date(currentTime) });
    const preview = await run("dry-run");
    const prepPreview = preview.actions.find((action) => action.actionType === "prepare_schedule_draft");
    assert.equal(prepPreview?.preparationPreview?.dryRun, true);
    assert.equal(prepPreview?.preparationPreview?.scheduleAction, "create");
    assert.equal((await db.collection(COLLECTIONS.teamSchedules).where("churchId", "==", churchId).get()).size, 0);
    assert.equal(providerCalls.length, 0);

    const preparedRuns = await Promise.all([run("execute"), run("execute")]);
    const cycles = await db.collection(COLLECTIONS.teamSchedulingCycles).where("churchId", "==", churchId).get();
    assert.equal(cycles.size, 1);
    const cycle = cycles.docs[0].data();
    const cycleActionRows = await db.collection(COLLECTIONS.teamSchedulingActions)
      .where("cycleId", "==", cycle.cycleId).get();
    const actionIdFor = (actionType) => cycleActionRows.docs.find((doc) => doc.data().actionType === actionType)?.id;
    const prepActionId = actionIdFor("prepare_schedule_draft");
    const prepRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(prepActionId);
    const preparedAction = (await prepRef.get()).data();
    assert.equal(preparedAction.state, "completed", JSON.stringify({ summaries: preparedRuns.map((result) => result.summary), action: preparedAction }));
    assert.equal(preparedAction.result.lifecycle, "draft_prepared");
    assert.equal(preparedAction.result.publication, "manual");
    assert.equal(preparedAction.result.scheduleAction, "created");
    assert.ok(preparedAction.result.generatedAssignments > 0);
    assert.equal(preparedAction.result.unfilledPositions, 0);
    const scheduleRows = await db.collection(COLLECTIONS.teamSchedules).where("churchId", "==", churchId).get();
    assert.equal(scheduleRows.size, 1);
    const schedule = scheduleRows.docs[0].data();
    assert.equal(schedule.published, false);
    assert.equal(schedule.occurrences.length, 4);
    assert.equal(Object.values(schedule.assignments).flatMap((row) => Object.values(row)).length, 4);
    assert.equal(providerCalls.length, 0, "execute mode must not dispatch the leader email");
    assert.equal(preparedRuns.reduce((sum, result) => sum + result.summary.claimed, 0), 1,
      "concurrent processors must claim the preparation action only once");

    currentTime = new Date("2026-11-27T15:01:00.000Z");
    await run("live");
    const notificationActionId = actionIdFor("draft_ready_notification");
    const notificationRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(notificationActionId);
    const failedNotification = (await notificationRef.get()).data();
    assert.equal(failedNotification.state, "retryable_failure");
    assert.equal(failedNotification.result.acceptedCount, 0);
    assert.equal(providerCalls.length, 1);
    assert.equal((await prepRef.get()).data().attemptCount, preparedAction.attemptCount,
      "a notification failure must not rerun Auto-fill");

    currentTime = new Date(Date.parse(failedNotification.nextAttemptAt) + 1000);
    await run("live");
    const notification = (await notificationRef.get()).data();
    assert.equal(notification.state, "completed");
    assert.equal(notification.result.acceptedCount, 1);
    assert.equal(providerCalls.length, 2);
    assert.match(providerCalls[0].subject, /December 2026 Media Team schedule is ready for review/);
    assert.match(providerCalls[1].textBody, /Assignments filled: 4 of 4/);
    assert.match(providerCalls[1].textBody, /publish when it is ready/i);
    assert.match(providerCalls[1].textBody, /scheduleId=/);
    const intents = await db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", churchId).where("intentType", "==", "draft_ready_notification").get();
    assert.equal(intents.size, 1);
    assert.equal(intents.docs[0].data().status, "sent");
    assert.equal((await db.collection(COLLECTIONS.teamSchedules).doc(schedule.scheduleId).get()).data().published, false);

    const attemptsBeforeRepeat = (await prepRef.get()).data().attemptCount;
    await run("live");
    assert.equal(providerCalls.length, 2, "accepted notification must not be sent again");
    assert.equal((await prepRef.get()).data().attemptCount, attemptsBeforeRepeat, "notification retry must not rerun Auto-fill");
    assert.equal((await db.collection(COLLECTIONS.teamSchedules).where("churchId", "==", churchId).get()).size, 1);

    currentTime = new Date("2026-12-25T15:00:00.000Z");
    const januaryPeriod = buildTeamSchedulePeriod({
      services: [service], positions: [{ positionId, churchId, teamId, name: "Camera", archivedAt: null }],
      teamId, schedules: [], startDate: "2027-01-01", endDate: "2027-01-31", timeZone: "UTC",
    });
    const existingScheduleId = `manually-started-january-draft-${suffix}`;
    const legacyOccurrenceId = "legacy-january-camera-row";
    const existingScheduleAssignments = {
      [legacyOccurrenceId]: {
        [makeSlotKey(positionId, 0)]: { primaryMemberId: volunteerId, shadows: [] },
      },
    };
    await db.collection(COLLECTIONS.teamSchedules).doc(existingScheduleId).set({
      scheduleId: existingScheduleId, churchId, teamId, name: "January Draft", source: "manual",
      startDate: "2027-01-01", endDate: "2027-01-31", serviceIds: januaryPeriod.serviceIds,
      occurrences: januaryPeriod.occurrences.map((occurrence, index) => ({
        ...occurrence,
        ...(index === 0 ? { occurrenceId: legacyOccurrenceId, logicalOccurrenceId: null } : {}),
        positionRequirements: januaryPeriod.requirementsByOccurrence.get(occurrence.occurrenceId) || [],
      })),
      assignments: existingScheduleAssignments, guests: [], microphoneAssignments: {}, iemAssignments: {},
      additionalPositionSlots: {}, published: false, archivedAt: null,
    });
    await Promise.all([run("execute", "2027-01"), run("execute", "2027-01")]);
    const januaryCycle = (await db.collection(COLLECTIONS.teamSchedulingCycles)
      .where("churchId", "==", churchId).where("periodId", "==", "2027-01").get()).docs[0]?.data();
    assert.ok(januaryCycle, "the next cycle must be discoverable after the preparation date");
    const januaryActions = await db.collection(COLLECTIONS.teamSchedulingActions)
      .where("cycleId", "==", januaryCycle.cycleId).get();
    const januaryPreparation = januaryActions.docs.map((doc) => doc.data())
      .find((action) => action.actionType === "prepare_schedule_draft");
    assert.equal(januaryPreparation?.state, "completed");
    assert.equal(januaryPreparation.result.scheduleAction, "reused");
    assert.equal(januaryPreparation.result.preservedAssignments, 1);
    assert.equal(januaryPreparation.result.generatedAssignments, januaryPeriod.occurrences.length - 1);
    const savedJanuary = (await db.collection(COLLECTIONS.teamSchedules).doc(existingScheduleId).get()).data();
    assert.deepEqual(savedJanuary.assignments[legacyOccurrenceId][makeSlotKey(positionId, 0)],
      { primaryMemberId: volunteerId, shadows: [] }, "pre-existing manual assignments must be preserved");
    assert.equal(savedJanuary.published, false);
    assert.equal(Object.values(savedJanuary.assignments).flatMap((row) => Object.values(row)).length,
      januaryPeriod.occurrences.length);
    assert.equal((await db.collection(COLLECTIONS.teamSchedules).where("churchId", "==", churchId).get()).size, 2,
      "preparation must reuse the partial draft instead of creating a sibling schedule");
    assert.equal(providerCalls.length, 2, "execute-only preparation must remain independent of email delivery");

    const settingsRef = db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(settingsId);
    const memberships = db.collection(COLLECTIONS.memberships);
    const phase4IntentRows = (operationId) => db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", churchId).where("operationId", "==", operationId).get();
    const actionRefFor = (periodId, type = "prepare_schedule_draft") => db.collection(COLLECTIONS.teamSchedulingActions)
      .doc(schedulingActionIdFor(schedulingCycleIdFor({ churchId, teamId, periodId }), type));
    const scheduleRefFor = (id) => db.collection(COLLECTIONS.teamSchedules).doc(id);
    const assignedCount = (doc) => Object.values(doc.assignments || {}).flatMap(Object.values).length;

    await t.test("email disable during dispatch stops later sends and reactivation requires explicit catch-up", async () => {
      const editorIds = ["admin", "editor"].map((role) => role + "-" + suffix);
      extraUserIds.push(...editorIds);
      const seed = db.batch();
      // Exercise audience discovery beyond the old first-500 membership window.
      for (let index = 0; index < 499; index += 1) {
        const userId = "000-member-" + suffix + "-" + index;
        seed.set(memberships.doc(churchId + "_" + userId), { churchId, userId, role: "member", status: "active" });
      }
      await seed.commit();
      await Promise.all(editorIds.flatMap((userId, index) => [
        db.collection(COLLECTIONS.users).doc(userId).set({ uid: userId, email: userId + "@example.com" }),
        memberships.doc(churchId + "_" + userId).set({ churchId, userId, status: "active",
          role: index === 0 ? "admin" : "member",
          ...(index === 0 ? {} : { permissions: { teamScopes: { [teamId]: "edit" } } }) }),
      ]));
      const januaryNotification = actionRefFor("2027-01", "draft_ready_notification");
      const initialCalls = providerCalls.length;
      setSendEmailForServerTests(async (payload) => {
        providerCalls.push(payload);
        if (providerCalls.length === initialCalls + 1) await settingsRef.update({ availabilityEmailDeliveryEnabled: false });
        return { id: payload.idempotencyKey };
      });
      await run("live", "2027-01");
      assert.equal(providerCalls.length, initialCalls + 1);
      const afterDisable = await phase4IntentRows(januaryNotification.id);
      assert.equal(afterDisable.size, 3);
      const accepted = afterDisable.docs.find((doc) => doc.data().status === "sent");
      assert.ok(accepted?.data().providerMessageId);
      assert.equal(afterDisable.docs.filter((doc) => doc.data().status === "ready").length, 2);

      currentTime = new Date("2026-12-25T15:10:00.000Z");
      const activationBoundaryAt = currentTime.toISOString();
      await settingsRef.update({ availabilityEmailDeliveryEnabled: true, availabilityEmailDeliveryActivatedAt: activationBoundaryAt });
      const pending = afterDisable.docs.filter((doc) => doc.data().status === "ready");
      const removedUid = pending[0].data().recipientId;
      await memberships.doc(churchId + "_" + removedUid).update({ status: "inactive" });
      await pending[0].ref.update({ status: "retryable_failure", nextAttemptAt: "2026-12-25T15:11:00.000Z" });
      await run("live", "2027-01");
      assert.equal(providerCalls.length, initialCalls + 1);
      const held = (await januaryNotification.get()).data();
      assert.equal(held.state, "review_required");
      assert.equal(held.requiresCatchUpAuthorization, true);
      assert.equal(held.deliveryAuthorization, null);

      const { authorizeSchedulingEmailCatchUp } = createSchedulingCycleHandlers({
        COLLECTIONS, requireFirestore: () => db, nowIso: () => currentTime.toISOString(),
        assertCsrf: () => {},
        requireAdminSession: () => ({ uid: editorIds[0] }),
        httpError: (statusCode, message) => Object.assign(new Error(message), { statusCode }),
        getDoc: async (collection, id) => (await db.collection(collection).doc(id).get()).data(),
      });
      const response = { statusCode: 200, body: null,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; } };
      await authorizeSchedulingEmailCatchUp({ params: { churchId, teamId, actionId: januaryNotification.id },
        body: { confirmed: true } }, response);
      assert.equal(response.statusCode, 200, JSON.stringify(response.body));
      assert.deepEqual(response.body.action.deliveryAuthorization, { kind: "catch_up", authorizedAt: activationBoundaryAt,
        activationBoundaryAt, authorizedBy: editorIds[0] });
      await run("live", "2027-01");
      const reconciled = (await januaryNotification.get()).data();
      assert.equal(reconciled.state, "completed");
      assert.equal(reconciled.result.acceptedCount, 2);
      assert.equal(reconciled.result.suppressedCount, 1);
      assert.equal(providerCalls.length, initialCalls + 2);
      assert.equal((await pending[0].ref.get()).data().status, "suppressed");
      assert.deepEqual((await accepted.ref.get()).data(), accepted.data());
      await run("live", "2027-01");
      assert.equal(providerCalls.length, initialCalls + 2);
    });

    let month = 2;
    const scenario = (name, verify, { mode = "execute" } = {}) => t.test(name, async () => {
      const periodDate = new Date(Date.UTC(2027, month++ - 1, 1));
      const periodId = periodDate.toISOString().slice(0, 7);
      currentTime = new Date(Date.UTC(periodDate.getUTCFullYear(), periodDate.getUTCMonth() - 1, 26, 15));
      const actionRef = actionRefFor(periodId);
      const onCheckpoint = (phase, callback, batchOffset = 0) => {
        setDraftPreparationCheckpointForServerTests(async (checkpoint) => {
          if (checkpoint.action.actionId !== actionRef.id || checkpoint.phase !== phase ||
              (phase === "before_assignment_batch" && checkpoint.offset !== batchOffset)) return;
          setDraftPreparationCheckpointForServerTests(null);
          await callback({ ...checkpoint, ref: scheduleRefFor(checkpoint.scheduleId) });
        });
      };
      await verify({ periodId, actionRef, onCheckpoint, start: () => run(mode, periodId) });
    });

    await scenario("more than 500 historical schedules leave current creation and assignment available", async ({ actionRef, start }) => {
      for (let offset = 0; offset < 505; offset += 250) {
        const batch = db.batch();
        for (let index = offset; index < Math.min(offset + 250, 505); index += 1) {
          const id = "historical-" + suffix + "-" + index;
          batch.set(scheduleRefFor(id), { scheduleId: id, churchId, teamId, published: true,
            startDate: "2020-01-01", endDate: "2020-01-31", occurrences: [], archivedAt: null });
        }
        await batch.commit();
      }
      await start();
      const action = (await actionRef.get()).data();
      assert.equal(action.state, "completed", JSON.stringify(action));
      assert.ok(action.result.generatedAssignments > 0);
    });

    const publishPatch = () => ({ published: true, publishedAt: currentTime.toISOString(), updatedByUid: leaderUid });
    await scenario("a manually created published owner wins after Auto-fill computes", async ({ actionRef, onCheckpoint, start }) => {
      const manualId = "published-owner-" + suffix;
      let periodStart;
      onCheckpoint("planned", async ({ cycle, occurrences }) => {
        periodStart = cycle.periodStart;
        await scheduleRefFor(manualId).set({ churchId, teamId, scheduleId: manualId,
          startDate: cycle.periodStart, endDate: cycle.periodEnd, occurrences, assignments: {}, ...publishPatch() });
      });
      await start();
      const action = (await actionRef.get()).data();
      assert.notEqual(action.state, "completed");
      assert.equal(assignedCount((await scheduleRefFor(manualId).get()).data()), 0);
      const siblings = await db.collection(COLLECTIONS.teamSchedules).where("churchId", "==", churchId)
        .where("teamId", "==", teamId).where("startDate", "==", periodStart).get();
      assert.deepEqual(siblings.docs.map((doc) => doc.id), [manualId]);
    });

    await scenario("publication after schedule creation prevents the first assignment batch", async ({ actionRef, onCheckpoint, start }) => {
      let savedRef;
      onCheckpoint("before_assignment_batch", async ({ ref }) => {
        savedRef = ref;
        assert.equal((await ref.get()).data().published, false);
        await ref.update(publishPatch());
      });
      await start();
      assert.ok(savedRef);
      const saved = (await savedRef.get()).data();
      assert.equal(saved.published, true);
      assert.equal(assignedCount(saved), 0);
      assert.equal((await actionRef.get()).data().state, "review_required");
    });

    await scenario("an assignment changed by a leader is preserved", async ({ actionRef, onCheckpoint, start }) => {
      let savedRef;
      let manualAssignment;
      onCheckpoint("before_assignment_batch", async ({ ref, occurrences }) => {
        savedRef = ref;
        manualAssignment = { [occurrences[0].occurrenceId]: {
          [makeSlotKey(positionId, 0)]: { primaryMemberId: leaderId, shadows: [] },
        } };
        await db.collection(COLLECTIONS.teamRosterMembers).doc(leaderId).update({ positionIds: [positionId] });
        await ref.update({ assignments: manualAssignment });
      });
      try {
        await start();
      } finally {
        await db.collection(COLLECTIONS.teamRosterMembers).doc(leaderId).update({ positionIds: [] });
      }
      const action = (await actionRef.get()).data();
      assert.equal(action.state, "completed", JSON.stringify(action));
      assert.equal(action.result.preservedAssignments, 1);
      const saved = (await savedRef.get()).data();
      assert.deepEqual(saved.assignments[Object.keys(manualAssignment)[0]], Object.values(manualAssignment)[0]);
      assert.equal(assignedCount(saved), action.result.requiredPositions);
    });

    const volunteerRef = db.collection(COLLECTIONS.teamRosterMembers).doc(volunteerId);
    const teamRef = db.collection(COLLECTIONS.teams).doc(teamId);
    for (const [name, mutate, restore] of [
      ["availability marked unavailable", (row) => volunteerRef.update({ serviceAvailability: { [row.occurrenceId]: "unavailable" } }),
        () => volunteerRef.update({ serviceAvailability: {} })],
      ["Time Off added", (row) => volunteerRef.update({ blockoutDates: [{ startDate: row.serviceDate, endDate: row.serviceDate }] }),
        () => volunteerRef.update({ blockoutDates: [] })],
      ["removed from the team", () => teamRef.update({ memberIds: [leaderId] }),
        () => teamRef.update({ memberIds: [leaderId, volunteerId] })],
      ["archived", () => volunteerRef.update({ archivedAt: currentTime.toISOString() }),
        () => volunteerRef.update({ archivedAt: null })],
      ["lost position eligibility", () => volunteerRef.update({ positionIds: [] }),
        () => volunteerRef.update({ positionIds: [positionId] })],
    ]) {
      await scenario("volunteer " + name + " after Auto-fill aborts the batch", async ({ actionRef, onCheckpoint, start }) => {
        let savedRef;
        onCheckpoint("before_assignment_batch", async ({ ref, occurrences }) => {
          savedRef = ref;
          await mutate(occurrences[0]);
        });
        try {
          await start();
          assert.ok(savedRef);
          assert.equal(assignedCount((await savedRef.get()).data()), 0);
          assert.equal((await actionRef.get()).data().state, "retryable_failure");
        } finally {
          await restore();
        }
      });
    }

    await scenario("changed staffing requirements invalidate the computed plan", async ({ actionRef, onCheckpoint, start }) => {
      let savedRef;
      onCheckpoint("before_assignment_batch", async ({ ref }) => {
        savedRef = ref;
        seedChurchServiceTimesForServerTests({ churchId,
          services: [{ ...service, positionRequirements: [{ positionId, count: 2 }] }] });
      });
      try {
        await start();
        assert.ok(savedRef);
        assert.equal(assignedCount((await savedRef.get()).data()), 0);
        assert.equal((await actionRef.get()).data().state, "retryable_failure");
      } finally {
        seedChurchServiceTimesForServerTests({ churchId, services: [service] });
      }
    });

    await scenario("cross-team assignment committed after planning blocks the stale proposal", async ({ actionRef, onCheckpoint, start }) => {
      let savedRef;
      const competingId = "competing-schedule-" + suffix;
      onCheckpoint("before_assignment_batch", async ({ ref, cycle, occurrences }) => {
        savedRef = ref;
        await scheduleRefFor(competingId).set({
          churchId, teamId: "another-team-" + suffix, scheduleId: competingId, published: false,
          startDate: cycle.periodStart, endDate: cycle.periodEnd, occurrences,
          assignments: { [occurrences[0].occurrenceId]: {
            "other-position::0": { primaryMemberId: volunteerId, shadows: [] },
          } },
        });
      });
      await start();
      assert.ok(savedRef);
      assert.equal(assignedCount((await savedRef.get()).data()), 0);
      assert.equal(assignedCount((await scheduleRefFor(competingId).get()).data()), 1);
      assert.notEqual((await actionRef.get()).data().state, "completed");
    });

    await scenario("a replacement worker reclaims a lease and fences a stale schedule write", async ({ actionRef, onCheckpoint, start }) => {
      let recovery;
      onCheckpoint("planned", async () => {
        const expired = new Date(currentTime.getTime() + 14 * 60_000);
        currentTime = expired;
        recovery = await start();
      });
      const stale = await start();
      assert.equal(recovery?.summary.expiredClaimsRecovered, 1);
      assert.equal(stale.summary.staleClaims, 1);
      const action = (await actionRef.get()).data();
      assert.equal(action.state, "completed");
      assert.equal(action.attemptCount, 2);
      assert.equal(assignedCount((await scheduleRefFor(action.relatedScheduleId).get()).data()), action.result.requiredPositions);
    });

    for (const draftChange of ["published", "archived"]) {
      await scenario("a " + draftChange + " draft suppresses its previously queued email", async ({ periodId, start, actionRef }) => {
        await start();
        const prepared = (await actionRef.get()).data();
        const ref = scheduleRefFor(prepared.relatedScheduleId);
        const draftNotification = actionRefFor(periodId, "draft_ready_notification");
        const callsBefore = providerCalls.length;
        setSendEmailForServerTests(async (payload) => {
          providerCalls.push(payload);
          throw Object.assign(new Error("controlled retryable rejection"), { statusCode: 429 });
        });
        await run("live", periodId);
        assert.equal((await draftNotification.get()).data().state, "retryable_failure");
        const queued = await phase4IntentRows(draftNotification.id);
        assert.ok(queued.size > 0);
        assert.ok(queued.docs.every((doc) => doc.data().status === "retryable_failure"));
        await ref.update(draftChange === "published" ? publishPatch() : { archivedAt: currentTime.toISOString() });
        currentTime = new Date(currentTime.getTime() + 61_000);
        await run("live", periodId);
        assert.equal(providerCalls.length, callsBefore + queued.size);
        assert.ok((await phase4IntentRows(draftNotification.id)).docs.every((doc) => doc.data().status === "suppressed"));
        assert.equal((await draftNotification.get()).data().state, "skipped");
      });
    }

    await scenario("expired sending intent stays visible after the entire audience becomes ineligible", async ({ periodId, start }) => {
      await start();
      const draftNotification = actionRefFor(periodId, "draft_ready_notification");
      const firstCall = providerCalls.length;
      let priorIntent;
      let recovered;
      let duringRecovery;
      setSendEmailForServerTests(async (payload) => {
        providerCalls.push(payload);
        assert.equal(providerCalls.length, firstCall + 1);
        const rows = await phase4IntentRows(draftNotification.id);
        priorIntent = rows.docs.find((doc) => doc.data().status === "sending");
        assert.ok(priorIntent);
        for (const doc of rows.docs) {
          await memberships.doc(churchId + "_" + doc.data().recipientId).update({
            notifications: { scheduleResponses: "off" },
          });
        }
        currentTime = new Date(currentTime.getTime() + 14 * 60_000);
        recovered = await run("live", periodId);
        duringRecovery = (await priorIntent.ref.get()).data();
        return { id: "late-provider-acceptance" };
      });
      await run("live", periodId);
      assert.equal(recovered?.summary.expiredClaimsRecovered, 1);
      assert.equal(duringRecovery.status, "unknown");
      assert.equal(duringRecovery.failureClassification, "interrupted_after_dispatch_claim");
      const action = (await draftNotification.get()).data();
      assert.equal(action.state, "review_required");
      assert.equal(action.result.uncertainCount, 1);
      const rows = await phase4IntentRows(draftNotification.id);
      assert.equal(rows.docs.filter((doc) => doc.data().status === "suppressed").length, rows.size - 1);
      assert.equal((await priorIntent.ref.get()).data().providerMessageId, "late-provider-acceptance");
      await run("live", periodId);
      assert.equal(providerCalls.length, firstCall + 1);
    });

    await scenario("later recipients are checked against current permissions, account, contact, and preference", async ({ periodId, start }) => {
      await start();
      const newLeaders = ["first", "role", "account", "contact", "preference"].map((label) => label + "-" + suffix);
      extraUserIds.push(...newLeaders);
      await Promise.all(newLeaders.flatMap((userId) => [
        db.collection(COLLECTIONS.users).doc(userId).set({ uid: userId, email: userId + "@example.com" }),
        memberships.doc(churchId + "_" + userId).set({ churchId, userId, status: "active", role: "admin" }),
      ]));
      const notification = actionRefFor(periodId, "draft_ready_notification");
      const initialCalls = providerCalls.length;
      setSendEmailForServerTests(async (payload) => {
        providerCalls.push(payload);
        const pending = (await phase4IntentRows(notification.id)).docs.filter((doc) => doc.data().status === "ready");
        if (providerCalls.length === initialCalls + 1) {
          assert.equal(pending.length, 4);
          const [role, account, contact, preference] = pending.map((doc) => doc.data().recipientId);
          await Promise.all([
            memberships.doc(churchId + "_" + role).update({ role: "member" }),
            db.collection(COLLECTIONS.users).doc(account).update({ disabled: true }),
            db.collection(COLLECTIONS.users).doc(contact).update({ email: "" }),
            memberships.doc(churchId + "_" + preference).update({ notifications: { scheduleResponses: "off" } }),
          ]);
        }
        return { id: payload.idempotencyKey };
      });
      await run("live", periodId);
      assert.equal(providerCalls.length, initialCalls + 1);
      const result = (await notification.get()).data();
      assert.equal(result.state, "completed");
      assert.equal(result.result.acceptedCount, 1);
      assert.equal(result.result.suppressedCount, 4);
      const rows = await phase4IntentRows(notification.id);
      assert.deepEqual(rows.docs.filter((doc) => doc.data().status === "suppressed")
        .map((doc) => doc.data().suppressionReason).sort(), [
        "account_not_active", "email_contact_unavailable", "email_preference_disabled", "leader_no_longer_authorized",
      ]);
    });

    await scenario("publication between assignment batches preserves the committed batch", async ({ actionRef, onCheckpoint, start }) => {
      const manyPositions = [];
      const extraMembers = [];
      const batch = db.batch();
      for (let index = 0; index < 34; index += 1) {
        const extraPositionId = "extra-position-" + suffix + "-" + index;
        const memberId = "extra-volunteer-" + suffix + "-" + index;
        manyPositions.push({ positionId: extraPositionId, count: 1 });
        extraMembers.push(memberId);
        batch.set(db.collection(COLLECTIONS.teamPositions).doc(extraPositionId), {
          positionId: extraPositionId, name: extraPositionId, churchId, teamId, archivedAt: null,
        });
        batch.set(db.collection(COLLECTIONS.teamRosterMembers).doc(memberId), {
          memberId, churchId, firstName: "Volunteer " + index, positionIds: [extraPositionId],
          archivedAt: null, servingFrequency: "as_needed",
          recurringAvailability: { weeksOfMonth: [], includeLastWeekOfMonth: false },
        });
      }
      batch.update(teamRef, { memberIds: [leaderId, volunteerId, ...extraMembers] });
      await batch.commit();
      seedChurchServiceTimesForServerTests({ churchId, services: [{ ...service, positionRequirements: manyPositions }] });
      let publishedRef;
      onCheckpoint("before_assignment_batch", async ({ ref }) => {
        publishedRef = ref;
        assert.equal(assignedCount((await ref.get()).data()), 100);
        await ref.update(publishPatch());
      }, 100);
      await start();
      assert.ok(publishedRef);
      assert.equal((await actionRef.get()).data().state, "review_required");
      assert.equal((await publishedRef.get()).data().published, true);
      assert.equal(assignedCount((await publishedRef.get()).data()), 100);
    });

    await scenario("lease recovery resumes after a durable assignment batch and rejects the interrupted worker", async ({
      actionRef, onCheckpoint, start,
    }) => {
      let recovered;
      let assignmentsBeforeRecovery;
      onCheckpoint("before_assignment_batch", async ({ ref }) => {
        assignmentsBeforeRecovery = (await ref.get()).data().assignments;
        assert.equal(assignedCount({ assignments: assignmentsBeforeRecovery }), 100);
        currentTime = new Date(currentTime.getTime() + 14 * 60_000);
        recovered = await start();
      }, 100);
      const stale = await start();
      assert.equal(recovered?.summary.expiredClaimsRecovered, 1);
      assert.equal(stale.summary.staleClaims, 1);
      const action = (await actionRef.get()).data();
      assert.equal(action.state, "completed");
      assert.equal(action.result.preservedAssignments, 100);
      assert.ok(action.result.generatedAssignments > 0);
      const saved = (await scheduleRefFor(action.relatedScheduleId).get()).data();
      assert.equal(assignedCount(saved), action.result.requiredPositions);
      for (const [occurrenceId, cells] of Object.entries(assignmentsBeforeRecovery)) {
        for (const [slot, assignment] of Object.entries(cells)) {
          assert.deepEqual(saved.assignments[occurrenceId][slot], assignment);
        }
      }
    });
  } finally {
    setDraftPreparationCheckpointForServerTests(null);
    setSendEmailForServerTests(null);
    await Promise.all([leaderUid, ...extraUserIds].map((userId) => db.collection(COLLECTIONS.users).doc(userId).delete()));
    await Promise.all(collectionNames.map((collection) => deleteChurchRows(db, collection, churchId)));
  }
});

test("published schedule email prepares durably, groups private assignments, reconciles manual sends, and is idempotent", { skip: !enabled, timeout: 180_000 }, async (t) => {
  process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
  process.env.SCHEDULING_AUTOMATION_EMAIL_ENABLED = "true";
  process.env.SCHEDULE_BULK_DISPATCH_ENABLED = "true";
  process.env.SCHEDULE_BULK_DISPATCH_SEGMENTS_PER_SECOND = "1000";
  process.env.SCHEDULE_BULK_DISPATCH_POLL_INTERVAL_MS = "1000";
  process.env.FIREBASE_PROJECT_ID = "demo-worshipsync";
  process.env.FIREBASE_CLIENT_EMAIL = "published-schedule-email-test@demo-worshipsync.iam.gserviceaccount.com";
  process.env.FIREBASE_PRIVATE_KEY = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  }).privateKey;
  process.env.FIREBASE_DATABASE_URL = "";
  process.env.VITE_FIREBASE_DATABASE_URL = "";
  const twilioTestEnvKeys = ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_WEBHOOK_AUTH_TOKENS_JSON",
    "TWILIO_INBOUND_CALLBACK_URL", "TWILIO_STATUS_CALLBACK_URL", "AUTH_VOLUNTEER_PORTAL_SECRET"];
  const previousTwilioTestEnv = new Map(twilioTestEnvKeys.map((key) => [key, process.env[key]]));
  process.env.AUTH_VOLUNTEER_PORTAL_SECRET = `phase3c3-offline-test-secret-${"x".repeat(40)}`;
  const { configureTwilioTestEnvironment, createReadyChurchMessagingConfig } =
    await import("./testSmsConfiguration.js");
  configureTwilioTestEnvironment();

  const { authHandlers, authRuntimeInfo, COLLECTIONS, runSchedulingAutomationProcessor,
    seedSmsConsentForServerTests, setAuthReadObserverForServerTests, setSendEmailForServerTests,
    startScheduleInitialSmsBatchDispatcher, stopScheduleInitialSmsBatchDispatcher } =
    await import("../authService.js");
  const { getFirestore } = await import("firebase-admin/firestore");
  const { createFakeSmsProvider, setSmsProviderForServerTests } = await import("./smsProvider.js");
  assert.equal(authRuntimeInfo.hasFirestore, true);
  const db = getFirestore();
  const suffix = randomUUID();
  const churchId = `published-email-church-${suffix}`;
  const teamId = `published-email-team-${suffix}`;
  const scheduleId = `published-email-schedule-${suffix}`;
  const positionId = `published-email-position-${suffix}`;
  const alexId = `published-email-alex-${suffix}`;
  const samId = `published-email-sam-${suffix}`;
  const accountlessId = `published-email-accountless-${suffix}`;
  const noEmailId = `published-email-no-contact-${suffix}`;
  const guestId = `published-email-guest-${suffix}`;
  const preferenceId = `published-email-preference-${suffix}`;
  const preferenceUserId = `published-email-user-${suffix}`;
  const retryChangeId = `published-email-retry-change-${suffix}`;
  const retryChangeUserId = `published-email-retry-user-${suffix}`;
  const adminUserId = `published-email-admin-${suffix}`;
  const contactChangeId = `published-email-contact-change-${suffix}`;
  const uncertainId = `published-email-uncertain-${suffix}`;
  const archivedId = `published-email-archived-${suffix}`;
  const removedId = `published-email-removed-${suffix}`;
  const actionId = `published-email-action-${suffix}`;
  const namespace = `published-email-processor-${suffix}`;
  const activationAt = "2026-11-01T00:00:00.000Z";
  let now = new Date("2026-11-30T16:00:00.000Z");
  const settingsId = schedulingSettingsIdFor({ churchId });
  const providerCalls = [];
  const acceptedProviderCalls = [];
  const rateLimitedRecipients = new Set();
  let unpublishOnNextSend = null;
  let manualProviderGate = null;
  let manualProviderEntered = null;
  let manualProviderEnteredCount = 0;
  let manualProviderExpectedCalls = Number.POSITIVE_INFINITY;
  let releaseManualProvider = null;
  let releaseConcurrentProvider = null;
  const uncertainManualEmails = new Set();
  const collectionNames = [COLLECTIONS.notificationIntents, COLLECTIONS.notificationDeliveries,
    COLLECTIONS.teamSchedulingActions, COLLECTIONS.teamSchedulingCycles, COLLECTIONS.teamSchedules,
    COLLECTIONS.teamPositions, COLLECTIONS.teamRosterMembers, COLLECTIONS.teams,
    COLLECTIONS.teamScheduleChangeBaselines,
    COLLECTIONS.teamSchedulingAutomationSettings, COLLECTIONS.teamSchedulePublicationEvents,
    COLLECTIONS.securityEvents, COLLECTIONS.churches, COLLECTIONS.memberships];
  const hashValue = (value) => createHash("sha256").update(String(value)).digest("hex");

  setSendEmailForServerTests(async (payload) => {
    providerCalls.push(payload);
    if (payload.tags?.source === "manual_schedule_send" && manualProviderGate) {
      manualProviderEnteredCount += 1;
      if (manualProviderEnteredCount >= manualProviderExpectedCalls) manualProviderEntered?.();
      await manualProviderGate;
    }
    if (uncertainManualEmails.delete(payload.to)) throw new Error("Provider connection timed out after dispatch began.");
    if (["alex@example.com", "retry-change@example.com"].includes(payload.to) &&
        !rateLimitedRecipients.has(payload.to)) {
      rateLimitedRecipients.add(payload.to);
      const error = new Error("Temporary provider rate limit.");
      error.statusCode = 429;
      throw error;
    }
    if (payload.to === "uncertain@example.com") throw new Error("Provider connection timed out after dispatch began.");
    if (unpublishOnNextSend && payload.to === "alex@example.com") {
      const target = unpublishOnNextSend;
      unpublishOnNextSend = null;
      await Promise.all([
        db.collection(COLLECTIONS.teamSchedules).doc(target.scheduleId).update({ published: false }),
        db.collection(COLLECTIONS.teamSchedulingActions).doc(target.actionId).update({
          state: "pending", enabled: true, cancelRequestedAt: now.toISOString(),
          claimToken: null, claimOwner: null, claimedAt: null, claimExpiresAt: null,
          updatedAt: now.toISOString(),
        }),
      ]);
    }
    acceptedProviderCalls.push(payload);
    return { id: `accepted-${acceptedProviderCalls.length}` };
  });
  try {
    const team = { teamId, churchId, name: "Media Team", memberIds: [alexId, samId, accountlessId, noEmailId,
      preferenceId, contactChangeId, uncertainId, archivedId, removedId, retryChangeId], archivedAt: null };
    const schedule = {
      scheduleId, churchId, teamId, name: "December Schedule", published: true, archivedAt: null,
      startDate: "2026-12-01", endDate: "2026-12-15", serviceIds: ["first", "second"],
      occurrences: [
        { occurrenceId: "first", serviceId: "first", name: "Sunday Gathering", serviceDate: "2026-12-06", startsAt: "2026-12-06T15:00:00.000Z" },
        { occurrenceId: "second", serviceId: "second", name: "Christmas Rehearsal", serviceDate: "2026-12-13", startsAt: "2026-12-13T19:00:00.000Z" },
      ],
      assignments: {
        first: {
          [`${positionId}::1`]: { primaryMemberId: alexId },
          [`${positionId}::2`]: { primaryMemberId: samId },
          [`${positionId}::3`]: { primaryMemberId: noEmailId },
          [`${positionId}::4`]: { primaryMemberId: guestId },
          [`${positionId}::5`]: { primaryMemberId: preferenceId },
          [`${positionId}::6`]: { primaryMemberId: contactChangeId },
          [`${positionId}::7`]: { primaryMemberId: uncertainId },
          [`${positionId}::8`]: { primaryMemberId: archivedId },
          [`${positionId}::9`]: { primaryMemberId: removedId },
          [`${positionId}::10`]: { primaryMemberId: retryChangeId },
        },
        second: {
          [`${positionId}::1`]: { primaryMemberId: alexId },
          [`${positionId}::2`]: { primaryMemberId: accountlessId },
          [`${positionId}::3`]: { primaryMemberId: samId },
        },
      },
      guests: [{ guestId, name: "Casey Guest", email: "casey.guest@example.com" }],
      responses: { first: { [`${positionId}::1`]: { memberId: alexId, response: "accepted", respondedAt: "2026-11-29T12:00:00.000Z" } } },
    };
    const refs = [
      db.collection(COLLECTIONS.churches).doc(churchId).set({ churchId, name: "Grace Church", status: "active", serviceTimeZone: "UTC" }),
      db.collection(COLLECTIONS.teams).doc(teamId).set(team),
      db.collection(COLLECTIONS.teamPositions).doc(positionId).set({ positionId, churchId, teamId, name: "Camera", archivedAt: null }),
      db.collection(COLLECTIONS.teamSchedules).doc(scheduleId).set(schedule),
      db.collection(COLLECTIONS.teamRosterMembers).doc(alexId).set({ memberId: alexId, churchId, firstName: "Alex", lastName: "Volunteer", email: "alex@example.com", archivedAt: null }),
      db.collection(COLLECTIONS.teamRosterMembers).doc(samId).set({ memberId: samId, churchId, firstName: "Sam", lastName: "Manual", email: "sam@example.com", archivedAt: null }),
      db.collection(COLLECTIONS.teamRosterMembers).doc(accountlessId).set({ memberId: accountlessId, churchId,
        firstName: "Taylor", lastName: "Accountless", email: "accountless@example.com", archivedAt: null }),
      db.collection(COLLECTIONS.teamRosterMembers).doc(noEmailId).set({ memberId: noEmailId, churchId, firstName: "No", lastName: "Contact", email: "", archivedAt: null }),
      db.collection(COLLECTIONS.teamRosterMembers).doc(preferenceId).set({ memberId: preferenceId, churchId,
        userId: preferenceUserId, firstName: "Preference", lastName: "Volunteer", email: "preference@example.com",
        teamMemberships: { [teamId]: { teamId, status: "active", active: true } }, archivedAt: null }),
      db.collection(COLLECTIONS.users).doc(preferenceUserId).set({ uid: preferenceUserId,
        primaryEmail: "preference@example.com", email: "preference@example.com", disabled: false }),
      db.collection(COLLECTIONS.users).doc(adminUserId).set({ uid: adminUserId,
        primaryEmail: "automation-admin@example.com", email: "automation-admin@example.com",
        displayName: "Automation Admin", disabled: false }),
      db.collection(COLLECTIONS.memberships).doc(`${churchId}_${preferenceUserId}`).set({ churchId,
        userId: preferenceUserId, status: "active", notifications: { scheduleAssignments: "on" } }),
      db.collection(COLLECTIONS.memberships).doc(`${churchId}_${adminUserId}`).set({ churchId,
        userId: adminUserId, role: "admin", controllerAccess: "full", appAccess: "full", status: "active",
        permissions: { teams: "edit", services: "edit", teamScopes: {} } }),
      db.collection(COLLECTIONS.teamRosterMembers).doc(retryChangeId).set({ memberId: retryChangeId, churchId,
        userId: retryChangeUserId, firstName: "Retry", lastName: "Change", email: "retry-change@example.com",
        teamMemberships: { [teamId]: { teamId, status: "active", active: true } }, archivedAt: null }),
      db.collection(COLLECTIONS.users).doc(retryChangeUserId).set({ uid: retryChangeUserId,
        primaryEmail: "retry-change@example.com", email: "retry-change@example.com", disabled: false }),
      db.collection(COLLECTIONS.memberships).doc(`${churchId}_${retryChangeUserId}`).set({ churchId,
        userId: retryChangeUserId, status: "active", notifications: { scheduleAssignments: "on" } }),
      db.collection(COLLECTIONS.teamRosterMembers).doc(contactChangeId).set({ memberId: contactChangeId,
        churchId, firstName: "Contact", lastName: "Changed", email: "contact-old@example.com", archivedAt: null }),
      db.collection(COLLECTIONS.teamRosterMembers).doc(uncertainId).set({ memberId: uncertainId,
        churchId, firstName: "Uncertain", lastName: "Outcome", email: "uncertain@example.com", archivedAt: null }),
      db.collection(COLLECTIONS.teamRosterMembers).doc(archivedId).set({ memberId: archivedId,
        churchId, firstName: "Archived", lastName: "Volunteer", email: "archived@example.com", archivedAt: null }),
      db.collection(COLLECTIONS.teamRosterMembers).doc(removedId).set({ memberId: removedId,
        churchId, firstName: "Removed", lastName: "Volunteer", email: "removed@example.com", archivedAt: null }),
      db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(settingsId).set({
        settingsId, churchId, teamId: null, scopeType: "church_defaults",
        settings: { frequency: "monthly", preparationDay: 20, availabilityRequestLeadDays: 14,
          followUpAfterDays: 3, leaderSummaryAfterDays: 3, availabilityResponseLeadDays: 3,
          localExecutionTime: "09:00", publicationPolicy: "manual" },
        availabilityAutomationEnabled: true, availabilityAutomationActivatedAt: activationAt,
        availabilityFormCreationEnabled: false,
        availabilityEmailDeliveryEnabled: true, availabilityEmailDeliveryActivatedAt: activationAt,
        automaticPublishedScheduleNotificationsEnabled: true,
        automaticPublishedScheduleNotificationsActivatedAt: activationAt,
        automaticDraftPreparationEnabled: false, availabilitySmsDeliveryEnabled: false,
        revision: 1,
      }),
    ];
    await Promise.all(refs);

    const action = {
      actionId, churchId, teamId, scheduleId, cycleId: "", periodId: "2026-12",
      actionType: "published_schedule_assignment_notification", enabled: true, state: "pending",
      attemptCount: 0, dueAt: now.toISOString(), nextAttemptAt: now.toISOString(),
      assignmentSnapshotHash: publishedScheduleAssignmentSnapshotHash(schedule, hashValue),
      notificationActivationBoundaryAt: activationAt,
      availabilityAutomationActivationBoundaryAt: activationAt,
      availabilityEmailActivationBoundaryAt: activationAt,
      publicationTransitionAt: now.toISOString(), createdAt: now.toISOString(), updatedAt: now.toISOString(),
    };
    await db.collection(COLLECTIONS.teamSchedulingActions).doc(actionId).set(action);
    const manualKey = deliveryKey({ recipient: "sam@example.com", event: "schedule.assigned", subject: scheduleId,
      occurrence: `first#${positionId}::2` });
    await db.collection(COLLECTIONS.notificationDeliveries).doc(hashValue(`${churchId}|${manualKey}`)).set({
      churchId, deliveryKey: manualKey, recipient: "sam@example.com", event: "schedule.assigned",
      subject: scheduleId, occurrence: `first#${positionId}::2`, createdAt: now.toISOString(),
    });

    const run = (mode, limit = 10, periodId = "2026-12") => runSchedulingAutomationProcessor({ mode, churchId, teamId, periodId, limit,
      processorStateNamespace: namespace, now: () => new Date(now) });
    const dryRun = await run("dry-run");
    assert.ok(dryRun.actions.some((row) => row.actionType === "published_schedule_assignment_notification"));
    assert.equal((await db.collection(COLLECTIONS.notificationIntents).where("operationId", "==", actionId).get()).size, 0,
      "dry run is read-only");
    assert.equal(providerCalls.length, 0);

    const prepared = await run("execute");
    assert.ok(prepared.summary.claimed >= 1);
    assert.equal(providerCalls.length, 0, "execute prepares intents without provider delivery");
    const preparedRows = await db.collection(COLLECTIONS.notificationIntents).where("operationId", "==", actionId).get();
    assert.equal(preparedRows.size, 11);
    assert.ok(preparedRows.docs.every((doc) => doc.data().channel === "email" && doc.data().status === "ready"));

    const replacementClaimToken = `replacement-${suffix}`;
    await db.collection(COLLECTIONS.teamSchedulingActions).doc(actionId).update({
      state: "claimed", claimToken: replacementClaimToken,
      claimExpiresAt: new Date(now.getTime() + 5 * 60_000).toISOString(),
    });
    const staleDelivery = await authHandlers.deliverAutomatedPublishedScheduleNotification({
      churchId, teamId,
      action: { ...action, state: "claimed", claimToken: `stale-${suffix}` },
      claimToken: `stale-${suffix}`, mode: "live", now: () => new Date(now),
    });
    assert.equal(staleDelivery.blocked, true);
    assert.ok(preparedRows.docs.every((doc) => doc.data().status === "ready"),
      "a stale processor claim cannot suppress intents owned by a replacement claim");
    await db.collection(COLLECTIONS.teamSchedulingActions).doc(actionId).update({
      state: "pending", claimToken: null, claimOwner: null, claimedAt: null, claimExpiresAt: null,
    });

    await Promise.all([
      db.collection(COLLECTIONS.memberships).doc(`${churchId}_${preferenceUserId}`)
        .update({ "notifications.scheduleAssignments": "off" }),
      db.collection(COLLECTIONS.teamRosterMembers).doc(archivedId)
        .update({ archivedAt: now.toISOString() }),
      db.collection(COLLECTIONS.teams).doc(teamId).update({
        memberIds: team.memberIds.filter((memberId) => memberId !== removedId),
      }),
    ]);
    await db.collection(COLLECTIONS.teamRosterMembers).doc(contactChangeId)
      .update({ email: "contact-new@example.com" });

    const manualFence = await claimManualPublishedScheduleEmail({
      db, collections: COLLECTIONS, actionId, actorUid: "leader-demo",
      httpError: (statusCode, message) => Object.assign(new Error(message), { statusCode }),
      now: () => new Date(now),
    });
    assert.ok(manualFence?.claimToken);
    await run("live");
    assert.equal(providerCalls.length, 0, "a concurrent manual send owns the same durable action fence");
    const fencedIntents = await db.collection(COLLECTIONS.notificationIntents).where("operationId", "==", actionId).get();
    assert.ok(fencedIntents.docs.every((doc) => doc.data().status === "ready"),
      "the manual-send fence holds ready intents without suppressing them");
    await releaseManualPublishedScheduleEmail({ db, claim: manualFence, now: () => new Date(now) });
    const releasedAction = await db.collection(COLLECTIONS.teamSchedulingActions).doc(actionId).get();
    assert.equal(releasedAction.data().state, "pending");
    assert.equal(releasedAction.data().manualDeliveryInProgress, null);

    const observedRosterReads = [];
    setAuthReadObserverForServerTests(({ type, collectionName, id }) => {
      if (type === "getDoc" && collectionName === COLLECTIONS.teamRosterMembers) observedRosterReads.push(id);
    });
    let liveRuns;
    try { liveRuns = await Promise.all([run("live"), run("live")]); }
    finally { setAuthReadObserverForServerTests(null); }
    assert.ok(observedRosterReads.length <= 3 * team.memberIds.length,
      `dispatch should load one full roster plus targeted recipient reads; observed ${observedRosterReads.length} roster reads for ${team.memberIds.length} members`);
    t.diagnostic(`Phase 5A roster-read measurement: ${observedRosterReads.length} targeted roster reads for ${team.memberIds.length} assigned members (limit ${3 * team.memberIds.length}; repeated full-roster loading would scale with recipients × roster size).`);
    const actionAfterLive = await db.collection(COLLECTIONS.teamSchedulingActions).doc(actionId).get();
    const intentsAfterLive = await db.collection(COLLECTIONS.notificationIntents).where("operationId", "==", actionId).get();
    assert.equal(actionAfterLive.data().state, "retryable_failure",
      `a provider 429 schedules an idempotent retry without losing other recipient results: ${JSON.stringify({
        state: actionAfterLive.data().state,
        result: actionAfterLive.data().result,
        providerCalls: providerCalls.map((call) => call.to),
        intentStates: intentsAfterLive.docs.map((doc) => ({
          status: doc.data().status,
          suppressionReason: doc.data().suppressionReason || null,
          failureClassification: doc.data().failureClassification || null,
        })),
      })}`);
    assert.equal(providerCalls.length, 5, "the first live pass attempts each currently eligible recipient once");
    now = new Date(now.getTime() + 60_000);
    const retryChangeIntent = await db.collection(COLLECTIONS.notificationIntents).doc(
      preparedRows.docs.find((doc) => doc.data().recipientId === retryChangeId).id,
    ).get();
    assert.equal(retryChangeIntent.data().status, "retryable_failure");
    await db.collection(COLLECTIONS.memberships).doc(`${churchId}_${retryChangeUserId}`)
      .update({ "notifications.scheduleAssignments": "off" });
    const retryRun = await run("live");
    assert.ok(retryRun.summary.reviewRequired >= 1,
      "a changed destination remains visible for review after the retryable recipient is handled");
    assert.equal(providerCalls.length, 6, "only Alex is retried; the now-ineligible retry recipient is suppressed");
    assert.equal(acceptedProviderCalls.length, 3, "Alex, Sam, and the accountless roster member each have one accepted send");
    assert.equal(new Set(providerCalls.filter((call) => call.to === "alex@example.com")
      .map((call) => call.idempotencyKey)).size, 1, "the retry keeps the original provider idempotency key");
    assert.ok(providerCalls.every((call) => call.tags?.type === "schedule_assigned"), "the published schedule action dispatches email only");
    const alexEmail = providerCalls.find((call) => call.to === "alex@example.com");
    assert.ok(alexEmail);
    assert.match(alexEmail.textBody, /Sunday Gathering/);
    assert.match(alexEmail.textBody, /Christmas Rehearsal/);
    assert.match(alexEmail.textBody, /schedule-response/);
    assert.doesNotMatch(alexEmail.textBody, /casey\.guest@example\.com|Sam Manual/);
    const accountlessEmail = providerCalls.find((call) => call.to === "accountless@example.com");
    assert.ok(accountlessEmail);
    assert.equal(providerCalls.some((call) => call.to === "casey.guest@example.com"), false,
      "guest assignments retain the existing manual notification policy");
    assert.match(accountlessEmail.textBody, /Christmas Rehearsal/);
    assert.match(accountlessEmail.textBody, /schedule-response/);
    assert.doesNotMatch(accountlessEmail.textBody, /Alex Volunteer|alex@example\.com|Casey Guest/);

    const finalRows = await db.collection(COLLECTIONS.notificationIntents).where("operationId", "==", actionId).get();
    const statusByMember = new Map(finalRows.docs.map((doc) => [doc.data().memberId, doc.data()]));
    assert.equal(statusByMember.get(alexId).status, "sent");
    assert.equal(statusByMember.get(guestId).status, "suppressed");
    assert.equal(statusByMember.get(guestId).suppressionReason, "guest_assignment_unsupported");
    assert.equal(statusByMember.get(accountlessId).status, "sent");
    assert.equal(statusByMember.get(samId).status, "sent");
    assert.equal(statusByMember.get(noEmailId).status, "suppressed");
    assert.equal(statusByMember.get(noEmailId).suppressionReason, "email_contact_unavailable");
    assert.equal(statusByMember.get(preferenceId).status, "suppressed");
    assert.equal(statusByMember.get(preferenceId).suppressionReason, "email_preference_disabled");
    assert.equal(statusByMember.get(retryChangeId).status, "suppressed");
    assert.equal(statusByMember.get(retryChangeId).suppressionReason, "email_preference_disabled");
    assert.equal(statusByMember.get(contactChangeId).status, "review_required");
    assert.equal(statusByMember.get(contactChangeId).failureClassification, "destination_changed");
    assert.equal(statusByMember.get(uncertainId).status, "unknown");
    assert.equal(statusByMember.get(uncertainId).failureClassification, "provider_outcome_uncertain");
    assert.equal(statusByMember.get(archivedId).status, "suppressed");
    assert.equal(statusByMember.get(archivedId).suppressionReason, "assignment_not_current");
    assert.equal(statusByMember.get(removedId).status, "suppressed");
    assert.equal(statusByMember.get(removedId).suppressionReason, "assignment_not_current");
    const integrationLedgerRows = await db.collection(COLLECTIONS.notificationDeliveries).where("churchId", "==", churchId).get();
    const acceptedLedgerRows = integrationLedgerRows.docs.map((doc) => doc.data())
      .filter((row) => row.status === "sent" && Array.isArray(row.acceptedMembers));
    assert.equal(acceptedLedgerRows.length, 4,
      "accepted automatic emails are recorded in the manual schedule ledger alongside nonterminal coverage reservations");
    assert.ok(integrationLedgerRows.docs.some((doc) => doc.data().deliveryKey === manualKey),
      "the pre-existing manual schedule delivery remains in the ledger");
    assert.equal(acceptedLedgerRows.some((row) => row.recipientId === contactChangeId), false,
      "a changed destination is held for review without creating accepted ledger coverage");

    const samEmail = providerCalls.find((call) => call.to === "sam@example.com");
    assert.ok(samEmail);
    assert.match(samEmail.textBody, /Christmas Rehearsal/);
    assert.doesNotMatch(samEmail.textBody, /Sunday Gathering/,
      "the email excludes the first service already covered by a manual delivery");
    const samSnapshot = statusByMember.get(samId).communicationContentSnapshot;
    assert.equal(samSnapshot.assignments.length, 1, "automatic email captures only the claimed uncovered assignment");
    assert.equal(samSnapshot.assignments[0].occurrenceId, "second");
    assert.equal(samSnapshot.assignments[0].cellKey, `${positionId}::3`);
    assert.equal(samSnapshot.templateVersion, "schedule-assignment-email-v1");
    assert.equal(samSnapshot.messageFingerprint, statusByMember.get(samId).messageFingerprint);
    assert.ok(samSnapshot.dispatchedAt, "the exact content snapshot carries the provider dispatch time");
    const samCoverage = acceptedLedgerRows.find((row) => row.recipientId === samId &&
      row.occurrence === `second#${positionId}::3`);
    assert.ok(samCoverage.communicatedContentByChannel?.email, JSON.stringify({ samSnapshot, samCoverage }));
    assert.equal(samCoverage.communicatedContentByChannel.email.assignment.occurrenceId, "second");
    assert.equal(samCoverage.communicatedContentByChannel.email.dispatchedAt, samSnapshot.dispatchedAt);

    const uncertainIntentRef = db.collection(COLLECTIONS.notificationIntents).doc(statusByMember.get(uncertainId).intentId);
    const uncertainIntentBeforeReceipt = (await uncertainIntentRef.get()).data();
    const uncertainSnapshot = uncertainIntentBeforeReceipt.communicationContentSnapshot;
    assert.ok(uncertainSnapshot?.assignments?.length, "uncertain provider work retains its exact dispatched content");
    assert.ok(uncertainSnapshot.dispatchedAt);
    const uncertainEmail = providerCalls.find((call) => call.to === "uncertain@example.com");
    assert.ok(uncertainEmail);
    assert.match(uncertainEmail.textBody, /Sunday Gathering/);
    const uncertainCoverageRows = uncertainIntentBeforeReceipt.assignmentCoverage.map((slot) => ({
      ...slot,
      ref: db.collection(COLLECTIONS.notificationDeliveries).doc(slot.id),
      event: "schedule.assigned",
    }));
    assert.equal(await acceptLateScheduleAssignmentEmailReceipt({ db, ref: uncertainIntentRef,
      coverageRows: uncertainCoverageRows, recipientId: uncertainId,
      providerMessageId: "late-uncertain-provider-acceptance", timestamp: () => now.toISOString() }), true);
    const lateAcceptedIntent = (await uncertainIntentRef.get()).data();
    assert.deepEqual(lateAcceptedIntent.communicationContentSnapshot, uncertainSnapshot);
    const lateAcceptedCoverage = (await uncertainCoverageRows[0].ref.get()).data();
    assert.equal(lateAcceptedCoverage.communicatedContentByChannel.email.dispatchedAt, uncertainSnapshot.dispatchedAt);
    assert.equal(lateAcceptedCoverage.communicatedContentByChannel.email.assignment.positionName,
      uncertainSnapshot.assignments[0].positionName);

    const acceptedAttemptCount = providerCalls.length;
    await run("live");
    assert.equal(providerCalls.length, acceptedAttemptCount, "accepted email intents are not resent on a repeated processor run");
    assert.equal((await db.collection(COLLECTIONS.teamSchedules).doc(scheduleId).get()).data().responses.first[`${positionId}::1`].response,
      "accepted", "notification delivery leaves volunteer responses unchanged");

    const samIntentRef = db.collection(COLLECTIONS.notificationIntents).doc(statusByMember.get(samId).intentId);
    const historicalSamSnapshot = (await samIntentRef.get()).data().communicationContentSnapshot;
    await db.collection(COLLECTIONS.teamSchedules).doc(scheduleId).update({
      occurrences: schedule.occurrences.map((row) => row.occurrenceId === "second"
        ? { ...row, startsAt: "2026-12-13T20:00:00.000Z" } : row),
    });
    assert.deepEqual((await samIntentRef.get()).data().communicationContentSnapshot, historicalSamSnapshot,
      "later schedule edits do not reconstruct or mutate accepted historical communication");
    await db.collection(COLLECTIONS.teamSchedules).doc(scheduleId).update({ occurrences: schedule.occurrences });

    const makePublishedAction = (publishedSchedule) => {
      const publishedActionId = hashValue(`${churchId}|published_schedule_assignment_email|${publishedSchedule.scheduleId}`);
      return { ...action, actionId: publishedActionId, scheduleId: publishedSchedule.scheduleId,
        assignmentSnapshotHash: publishedScheduleAssignmentSnapshotHash(publishedSchedule, hashValue),
        state: "pending", enabled: true, attemptCount: 0, claimToken: null, claimOwner: null,
        claimedAt: null, claimExpiresAt: null, cancelRequestedAt: null,
        createdAt: now.toISOString(), updatedAt: now.toISOString(), nextAttemptAt: now.toISOString(),
        result: { lifecycle: "awaiting_published_schedule_notification" } };
    };

    const reservationScheduleId = `${scheduleId}-reservation-integration`;
    const reservationMemberIds = ["email-overlap", "sms-overlap", "reservation-free"]
      .map((label) => `${label}-${suffix}`);
    const reservationCellKeys = reservationMemberIds.map((_, index) => `${positionId}::${100 + index}`);
    await db.collection(COLLECTIONS.teams).doc(teamId).update({ memberIds: [
      ...team.memberIds, ...reservationMemberIds,
    ] });
    await Promise.all(reservationMemberIds.map((memberId, index) =>
      db.collection(COLLECTIONS.teamRosterMembers).doc(memberId).set({ memberId, churchId,
        firstName: `Reservation${index}`, lastName: "Volunteer", email: `${memberId}@example.com`, archivedAt: null })));
    const reservationSchedule = {
      ...schedule, scheduleId: reservationScheduleId, name: "Reservation Integration Schedule", published: true,
      occurrences: [{ occurrenceId: "reservation-service", serviceId: "reservation-service",
        name: "Reservation Service", serviceDate: "2099-01-04", startsAt: "2099-01-04T15:00:00.000Z" }],
      assignments: { "reservation-service": Object.fromEntries(reservationMemberIds.map((memberId, index) =>
        [reservationCellKeys[index], { primaryMemberId: memberId }])) }, guests: [], responses: {},
    };
    const reservationAction = makePublishedAction(reservationSchedule);
    const reservationClaimToken = `reservation-action-${suffix}`;
    const claimedReservationAction = { ...reservationAction, state: "claimed", claimToken: reservationClaimToken,
      claimExpiresAt: new Date(now.getTime() + 5 * 60_000).toISOString() };
    await Promise.all([
      db.collection(COLLECTIONS.teamSchedules).doc(reservationScheduleId).set(reservationSchedule),
      db.collection(COLLECTIONS.teamSchedulingActions).doc(reservationAction.actionId).set(claimedReservationAction),
    ]);
    const reservationRowsFor = (memberId, cellKey) => scheduleAssignmentReservationRows({ churchId, scheduleId: reservationScheduleId,
      memberId, slots: [{ occurrenceId: "reservation-service", cellKey }], hashValue,
      collections: COLLECTIONS, db, schedule: reservationSchedule });
    const emailOverlapRows = reservationRowsFor(reservationMemberIds[0], reservationCellKeys[0]);
    const smsOverlapRows = reservationRowsFor(reservationMemberIds[1], reservationCellKeys[1]);
    for (const [rows, ownerOperationId, channel] of [
      [emailOverlapRows, `schedule-change-email-${suffix}`, "email"],
      [smsOverlapRows, `schedule-change-sms-${suffix}`, "sms"],
    ]) {
      assert.equal(await claimScheduleAssignmentReservations({ db, rows, ownerOperationId, intentId: ownerOperationId,
        channel, purpose: "schedule_change", state: "preparing", timestamp: now.toISOString(), now: () => new Date(now) }), true);
      await updateScheduleAssignmentReservationState({ db, rows, ownerOperationId, intentId: ownerOperationId,
        state: "authorized", timestamp: now.toISOString() });
    }
    const reservationProviderStart = providerCalls.length;
    const deliverReservationAction = () => authHandlers.deliverAutomatedPublishedScheduleNotification({
      churchId, teamId, action: claimedReservationAction, claimToken: reservationClaimToken,
      mode: "live", runId: `reservation-run-${suffix}`, now: () => new Date(now),
    });
    const blockedOverlaps = await deliverReservationAction();
    assert.equal(providerCalls.length, reservationProviderStart + 1,
      "the nonoverlapping published assignment proceeds while both reserved assignments remain held");
    assert.deepEqual(new Set(providerCalls.slice(reservationProviderStart).map((call) => call.to)),
      new Set([`${reservationMemberIds[2]}@example.com`]));
    assert.equal(blockedOverlaps.emailResult.pendingCount, 2);
    const reservationIntents = await db.collection(COLLECTIONS.notificationIntents)
      .where("operationId", "==", reservationAction.actionId).get();
    const reservationIntentByMember = new Map(reservationIntents.docs.map((doc) => [doc.data().memberId, doc.data()]));
    assert.equal(reservationIntentByMember.get(reservationMemberIds[0]).status, "ready",
      "an email reservation conflict does not claim or consume the automatic email intent");
    assert.equal(reservationIntentByMember.get(reservationMemberIds[1]).status, "ready",
      "an SMS reservation conflict does not claim or consume the automatic email intent");
    assert.equal(reservationIntentByMember.get(reservationMemberIds[2]).status, "sent");
    assert.equal((await emailOverlapRows[0].ref.get()).data().ownerOperationId, `schedule-change-email-${suffix}`);
    assert.equal((await smsOverlapRows[0].ref.get()).data().ownerOperationId, `schedule-change-sms-${suffix}`);

    await updateScheduleAssignmentReservationState({ db, rows: emailOverlapRows,
      ownerOperationId: `schedule-change-email-${suffix}`, intentId: `schedule-change-email-${suffix}`,
      state: "failed", timestamp: now.toISOString() });
    await updateScheduleAssignmentReservationState({ db, rows: smsOverlapRows,
      ownerOperationId: `schedule-change-sms-${suffix}`, intentId: `schedule-change-sms-${suffix}`,
      state: "failed", timestamp: now.toISOString() });
    const afterReservationsSettled = await deliverReservationAction();
    assert.equal(afterReservationsSettled.emailResult.acceptedCount, 3);
    assert.equal(providerCalls.length, reservationProviderStart + 3,
      "automatic email resumes the two responsibilities after their schedule-change reservations settle");
    assert.deepEqual(new Set(providerCalls.slice(reservationProviderStart).map((call) => call.to)),
      new Set(reservationMemberIds.map((memberId) => `${memberId}@example.com`)));
    const settledReservationIntents = await db.collection(COLLECTIONS.notificationIntents)
      .where("operationId", "==", reservationAction.actionId).get();
    assert.ok(settledReservationIntents.docs.every((doc) => doc.data().status === "sent"));

    const unpublishedSchedule = { ...schedule, scheduleId: `${scheduleId}-unpublished` };
    const unpublishedAction = makePublishedAction(unpublishedSchedule);
    await Promise.all([
      db.collection(COLLECTIONS.teamSchedules).doc(unpublishedSchedule.scheduleId).set(unpublishedSchedule),
      db.collection(COLLECTIONS.teamSchedulingActions).doc(unpublishedAction.actionId).set(unpublishedAction),
    ]);
    await run("execute");
    const callsBeforeUnpublish = providerCalls.length;
    await db.collection(COLLECTIONS.teamSchedules).doc(unpublishedSchedule.scheduleId).update({ published: false });
    await run("live");
    assert.equal(providerCalls.length, callsBeforeUnpublish, "unpublishing suppresses every prepared message before provider dispatch");
    const unpublishedRows = await db.collection(COLLECTIONS.notificationIntents)
      .where("operationId", "==", unpublishedAction.actionId).get();
    assert.ok(unpublishedRows.docs.length > 0);
    assert.ok(unpublishedRows.docs.every((doc) => doc.data().status === "suppressed"));

    const changedSchedule = { ...schedule, scheduleId: `${scheduleId}-changed`, source: "generated-period" };
    const changedAction = makePublishedAction(changedSchedule);
    await Promise.all([
      db.collection(COLLECTIONS.teamSchedules).doc(changedSchedule.scheduleId).set(changedSchedule),
      db.collection(COLLECTIONS.teamSchedulingActions).doc(changedAction.actionId).set(changedAction),
    ]);
    await run("execute");
    const changedAssignments = structuredClone(changedSchedule.assignments);
    changedAssignments.first[`${positionId}::1`] = { primaryMemberId: samId };
    await db.collection(COLLECTIONS.teamSchedules).doc(changedSchedule.scheduleId).update({ assignments: changedAssignments });
    const expiredAt = new Date(now.getTime() - 1_000).toISOString();
    await db.collection(COLLECTIONS.teamSchedulingActions).doc(changedAction.actionId).update({
      state: "claimed", claimToken: "expired-publication-claim", claimOwner: "interrupted-run",
      claimedAt: expiredAt, claimExpiresAt: expiredAt,
    });
    const callsBeforeStaleSchedule = providerCalls.length;
    const recoveredStaleAction = await run("live");
    assert.ok(recoveredStaleAction.summary.expiredClaimsRecovered >= 1,
      "the processor recovers an expired claim before reconciling assignment changes");
    assert.equal(providerCalls.length, callsBeforeStaleSchedule,
      "a changed assignment snapshot suppresses stale prepared messages before provider dispatch");
    const changedRows = await db.collection(COLLECTIONS.notificationIntents)
      .where("operationId", "==", changedAction.actionId).get();
    assert.ok(changedRows.docs.length > 0);
    assert.ok(changedRows.docs.every((doc) => doc.data().status === "suppressed"));
    assert.equal((await db.collection(COLLECTIONS.teamSchedules).doc(changedSchedule.scheduleId).get())
      .data().responses.first[`${positionId}::1`].response, "accepted",
    "assignment reconciliation does not clear a previously saved response");

    const boundarySchedule = { ...schedule, scheduleId: `${scheduleId}-boundary` };
    const boundaryAction = makePublishedAction(boundarySchedule);
    await Promise.all([
      db.collection(COLLECTIONS.teamSchedules).doc(boundarySchedule.scheduleId).set(boundarySchedule),
      db.collection(COLLECTIONS.teamSchedulingActions).doc(boundaryAction.actionId).set(boundaryAction),
    ]);
    await run("execute");
    await db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(settingsId).update({
      automaticPublishedScheduleNotificationsActivatedAt: new Date(now.getTime() + 60_000).toISOString(),
      availabilityEmailDeliveryActivatedAt: new Date(now.getTime() + 60_000).toISOString(),
    });
    const callsBeforeBoundaryChange = providerCalls.length;
    await run("live");
    assert.equal(providerCalls.length, callsBeforeBoundaryChange,
      "activation boundary changes suppress prepared notifications before provider dispatch");
    const boundaryRows = await db.collection(COLLECTIONS.notificationIntents)
      .where("operationId", "==", boundaryAction.actionId).get();
    assert.ok(boundaryRows.docs.length > 0);
    assert.ok(boundaryRows.docs.every((doc) => doc.data().status === "suppressed"));

    const duringSendScheduleId = `${scheduleId}-during-send`;
    const duringSendSchedule = { ...schedule, scheduleId: duringSendScheduleId,
      assignments: { first: { [`${positionId}::1`]: { primaryMemberId: alexId } } } };
    const duringSendAction = makePublishedAction(duringSendSchedule);
    await Promise.all([
      db.collection(COLLECTIONS.teamSchedules).doc(duringSendScheduleId).set(duringSendSchedule),
      db.collection(COLLECTIONS.teamSchedulingActions).doc(duringSendAction.actionId).set(duringSendAction),
    ]);
    await db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(settingsId).update({
      automaticPublishedScheduleNotificationsActivatedAt: activationAt,
      availabilityEmailDeliveryActivatedAt: activationAt,
    });
    await run("execute");
    unpublishOnNextSend = { scheduleId: duringSendScheduleId, actionId: duringSendAction.actionId };
    const callsBeforeInFlightUnpublish = providerCalls.length;
    await run("live");
    assert.equal(providerCalls.length, callsBeforeInFlightUnpublish + 1,
      "the send already in flight may finish when the schedule is unpublished");
    const inFlightRows = await db.collection(COLLECTIONS.notificationIntents)
      .where("operationId", "==", duringSendAction.actionId).get();
    assert.equal(inFlightRows.size, 1);
    assert.equal(inFlightRows.docs[0].data().status, "sent",
      "an authoritative provider acceptance is retained after an in-flight unpublish");
    await run("live");
    assert.equal(providerCalls.length, callsBeforeInFlightUnpublish + 1,
      "unpublishing prevents an in-flight accepted notification from being resent");

    const routeScheduleId = `${scheduleId}-publication-route`;
    const routeServiceStart = new Date(Date.now() + 60 * 60_000);
    const routeSchedule = { ...schedule, scheduleId: routeScheduleId, published: false,
      occurrences: [{ ...schedule.occurrences[0], serviceDate: routeServiceStart.toISOString().slice(0, 10),
        startsAt: routeServiceStart.toISOString() }],
      source: "generated-period", generatedPeriodKey: "controlled-publication-recovery",
      assignments: { first: { [`${positionId}::1`]: { primaryMemberId: alexId } } } };
    await db.collection(COLLECTIONS.teamSchedules).doc(routeScheduleId).set(routeSchedule);
    const adminSession = { auth: { sessionKind: "human", userId: adminUserId, churchId, issuedAt: Date.now() },
      destroy: (callback) => callback?.() };
    const makeResponse = () => ({ statusCode: 200, payload: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.payload = payload; return this; } });
    const authMeResponse = makeResponse();
    await authHandlers.getAuthMe({ params: {}, headers: {}, session: adminSession, body: {}, query: {} }, authMeResponse);
    assert.equal(authMeResponse.statusCode, 200, JSON.stringify(authMeResponse.payload));
    assert.equal(authMeResponse.payload.sessionKind, "human");
    const publicationResponse = makeResponse();
    await authHandlers.publishTeamSchedule({
      params: { churchId, scheduleId: routeScheduleId },
      headers: { "x-csrf-token": authMeResponse.payload.csrfToken },
      session: adminSession, body: {}, query: {},
    }, publicationResponse);
    assert.equal(publicationResponse.statusCode, 200, JSON.stringify(publicationResponse.payload));
    assert.equal(publicationResponse.payload.schedule.published, true);
    const publicationBaselineRef = db.collection(COLLECTIONS.teamScheduleChangeBaselines)
      .doc(teamScheduleChangeBaselineId(churchId, routeScheduleId));
    const publicationBaseline = await publicationBaselineRef.get();
    assert.equal(publicationBaseline.exists, true,
      "the first publication persists its schedule change baseline in the same transaction");
    assert.equal(publicationBaseline.data().source, "publication");
    assert.equal(publicationBaseline.data().assignmentSlots.length, 1);
    assert.equal(JSON.stringify(publicationBaseline.data()).includes("alex@example.com"), false,
      "the responsibility baseline stores no volunteer contact information");
    const getScheduleChangeRoute = async (targetScheduleId, details = false) => {
      const response = makeResponse();
      const handler = details ? authHandlers.getTeamScheduleChangeDetails : authHandlers.getTeamScheduleChangeSummary;
      await handler({ params: { churchId, scheduleId: targetScheduleId }, headers: {}, session: adminSession,
        body: {}, query: {} }, response);
      return response;
    };
    const initialChangeSummary = await getScheduleChangeRoute(routeScheduleId);
    assert.equal(initialChangeSummary.statusCode, 200, JSON.stringify(initialChangeSummary.payload));
    assert.equal(initialChangeSummary.payload.state, "ready");
    assert.equal(initialChangeSummary.payload.initialized, false);
    assert.equal(initialChangeSummary.payload.summary.changeCount, 0,
      "a new publication starts with no outstanding schedule differences");
    const scopedReadOnlySession = { auth: { sessionKind: "human", userId: preferenceUserId, churchId } };
    const deniedChangeSummary = makeResponse();
    await authHandlers.getTeamScheduleChangeSummary({
      params: { churchId, scheduleId: routeScheduleId }, headers: {}, session: scopedReadOnlySession, body: {}, query: {},
    }, deniedChangeSummary);
    assert.equal(deniedChangeSummary.statusCode, 403,
      "schedule change summaries require current Team edit access");
    const crossTenantChangeSummary = makeResponse();
    await authHandlers.getTeamScheduleChangeSummary({
      params: { churchId: `other-${churchId}`, scheduleId: routeScheduleId },
      headers: {}, session: adminSession, body: {}, query: {},
    }, crossTenantChangeSummary);
    assert.equal(crossTenantChangeSummary.statusCode, 404,
      "a schedule change route cannot read a schedule from another church");
    const routeActionId = hashValue(`${churchId}|published_schedule_assignment_email|${routeScheduleId}`);
    const durablePublicationAction = await db.collection(COLLECTIONS.teamSchedulingActions).doc(routeActionId).get();
    assert.equal(durablePublicationAction.exists, true,
      "the Firestore publication transaction persists the notification action before the next processor run");
    assert.equal(durablePublicationAction.data().state, "pending");
    assert.equal(durablePublicationAction.data().cycleId, "");
    assert.equal((await db.collection(COLLECTIONS.notificationIntents).where("operationId", "==", routeActionId).get()).size, 0,
      "publication does not call the provider or prepare notification intents inside its transaction");
    const callsBeforeRecoveredPublication = providerCalls.length;
    now = new Date();
    const recoveredPublicationPrepare = await run("execute");
    assert.ok(recoveredPublicationPrepare.summary.claimed >= 1,
      "a later bounded processor invocation discovers the durable publication action");
    assert.equal(providerCalls.length, callsBeforeRecoveredPublication,
      "execute recovers publication work without provider delivery");
    const routeIntents = await db.collection(COLLECTIONS.notificationIntents)
      .where("operationId", "==", routeActionId).get();
    assert.equal(routeIntents.size, 1);
    assert.equal(routeIntents.docs[0].data().status, "ready");
    await run("live");
    assert.equal(providerCalls.length, callsBeforeRecoveredPublication + 1,
      "live delivery resumes from the durable publication operation");
    const callsBeforeChangeRead = providerCalls.length;
    const currentPublishedRouteSchedule = (await db.collection(COLLECTIONS.teamSchedules).doc(routeScheduleId).get()).data();
    const reassignedCellKey = `${positionId}::1`;
    const revisedScheduleAt = new Date().toISOString();
    await db.collection(COLLECTIONS.teamSchedules).doc(routeScheduleId).update({
      assignments: { ...currentPublishedRouteSchedule.assignments,
        first: { ...currentPublishedRouteSchedule.assignments.first,
          [reassignedCellKey]: { primaryMemberId: samId } } },
      primaryAssignmentCreatedAt: { ...(currentPublishedRouteSchedule.primaryAssignmentCreatedAt || {}),
        first: { ...(currentPublishedRouteSchedule.primaryAssignmentCreatedAt?.first || {}),
          [reassignedCellKey]: revisedScheduleAt } },
      updatedAt: revisedScheduleAt,
    });
    const reassignmentSummary = await getScheduleChangeRoute(routeScheduleId);
    assert.equal(reassignmentSummary.statusCode, 200, JSON.stringify(reassignmentSummary.payload));
    assert.equal(reassignmentSummary.payload.summary.categoryCounts.reassignedSlots, 1);
    const reassignmentDetails = await getScheduleChangeRoute(routeScheduleId, true);
    assert.equal(reassignmentDetails.statusCode, 200, JSON.stringify(reassignmentDetails.payload));
    assert.equal(JSON.stringify(reassignmentDetails.payload).includes("alex@example.com"), false,
      "change details never return volunteer contact destinations");
    const reassignmentDetail = reassignmentDetails.payload.details.find((row) => row.category === "assignment_reassigned");
    assert.ok(reassignmentDetail, "read-only details report the saved reassignment");
    assert.equal(reassignmentDetail.affectedPeople.find((person) => person.memberId === alexId).name, "Alex Volunteer");
    assert.ok(reassignmentDetail.before.communicationEvidence.some((row) => row.state === "provider_accepted" && row.channel === "email"),
      "details match the former holder's exact previously accepted assignment generation");
    assert.equal(providerCalls.length, callsBeforeChangeRead,
      "summary and details reads never authorize or dispatch another notification");

    const samProposal = reassignmentDetails.payload.proposals.find((row) => row.memberId === samId);
    assert.ok(samProposal, "a newly assigned active roster volunteer receives a recipient-focused initial proposal");
    assert.equal(samProposal.channels.email.eligible, true,
      "the server checks current team membership, contact, preference and email readiness for the selected channel");
    assert.equal(JSON.stringify(reassignmentDetails.payload).includes("sam@example.com"), false,
      "the review exposes no raw contact destinations");
    const reviewPost = async ({ body, session = adminSession, csrfToken = authMeResponse.payload.csrfToken,
      targetChurchId = churchId } = {}) => {
      const response = makeResponse();
      await authHandlers.prepareTeamScheduleChangeReview({
        params: { churchId: targetChurchId, scheduleId: routeScheduleId },
        headers: { "x-csrf-token": csrfToken }, session, body, query: {},
      }, response);
      return response;
    };
    const confirmChangeReview = async (reviewToken, handler = authHandlers.confirmTeamScheduleChangeReview) => {
      const response = makeResponse();
      await handler({ params: { churchId, scheduleId: routeScheduleId },
        headers: { "x-csrf-token": authMeResponse.payload.csrfToken }, session: adminSession,
        body: { reviewToken }, query: {} }, response);
      return response;
    };
    const listChangeOperations = async () => {
      const response = makeResponse();
      await authHandlers.getTeamScheduleChangeOperations({ params: { churchId, scheduleId: routeScheduleId },
        headers: {}, session: adminSession, body: {}, query: {} }, response);
      return response;
    };
    const routeActionIntentsBeforeReview = await db.collection(COLLECTIONS.notificationIntents)
      .where("operationId", "==", routeActionId).get();
    const occurrenceBeforeReview = currentPublishedRouteSchedule.occurrences[0];
    const movedStart = new Date(Date.parse(occurrenceBeforeReview.startsAt) + 30 * 60_000).toISOString();
    await db.collection(COLLECTIONS.teamSchedules).doc(routeScheduleId).update({
      occurrences: [{ ...occurrenceBeforeReview, startsAt: movedStart }], updatedAt: new Date().toISOString(),
    });
    const staleReview = await reviewPost({ body: { channel: "email", memberIds: [samId],
      reviewContextFingerprint: reassignmentDetails.payload.reviewContextFingerprint } });
    assert.equal(staleReview.statusCode, 409,
      "a service-time edit after details load invalidates the reviewed proposal before preparation");
    assert.equal(providerCalls.length, callsBeforeChangeRead,
      "rejecting a stale review never invokes the provider");
    const refreshedReassignmentDetails = await getScheduleChangeRoute(routeScheduleId, true);
    assert.equal(refreshedReassignmentDetails.statusCode, 200, JSON.stringify(refreshedReassignmentDetails.payload));
    const refreshedSamProposal = refreshedReassignmentDetails.payload.proposals.find((row) => row.memberId === samId);
    assert.ok(refreshedSamProposal.items.some((item) => item.currentAssignments.some((row) => row.startsAt === movedStart)),
      "the refreshed selected scope binds the current saved service time");
    assert.notEqual(refreshedReassignmentDetails.payload.reviewContextFingerprint,
      reassignmentDetails.payload.reviewContextFingerprint,
      "a meaningful service-time change produces a new review context fingerprint");
    const preparedChangeReview = await reviewPost({ body: { channel: "email", memberIds: [samId],
      reviewContextFingerprint: refreshedReassignmentDetails.payload.reviewContextFingerprint } });
    assert.equal(preparedChangeReview.statusCode, 200, JSON.stringify(preparedChangeReview.payload));
    assert.equal(preparedChangeReview.payload.state, "prepared_review");
    assert.equal(preparedChangeReview.payload.messageSent, false);
    assert.deepEqual(preparedChangeReview.payload.selectedMemberIds, [samId],
      "the prepared contract includes only the explicitly selected volunteer");
    assert.match(preparedChangeReview.payload.previews[0].body, /Sunday Gathering/);
    const expectedMovedTime = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", hour: "numeric", minute: "2-digit" })
      .format(new Date(movedStart));
    assert.ok(preparedChangeReview.payload.previews[0].body.includes(expectedMovedTime),
      "the preview uses the refreshed actual current service time");
    assert.equal(JSON.stringify(preparedChangeReview.payload).includes("sam@example.com"), false);
    assert.ok(preparedChangeReview.payload.reviewToken.length > 20,
      "the prepared scope is represented by a signed short-lived review token");
    assert.equal(providerCalls.length, callsBeforeChangeRead,
      "preparing a change review never dispatches a message");
    assert.equal((await db.collection(COLLECTIONS.notificationIntents)
      .where("operationId", "==", routeActionId).get()).size, routeActionIntentsBeforeReview.size,
    "preparing a review creates no delivery intents or assignment coverage");
    const scopedCsrfResponse = makeResponse();
    await authHandlers.getAuthMe({ params: {}, headers: {}, session: scopedReadOnlySession, body: {}, query: {} }, scopedCsrfResponse);
    assert.equal(scopedCsrfResponse.statusCode, 200, JSON.stringify(scopedCsrfResponse.payload));
    const deniedReviewPrepare = await reviewPost({ session: scopedReadOnlySession,
      csrfToken: scopedCsrfResponse.payload.csrfToken,
      body: { channel: "email", memberIds: [samId],
        reviewContextFingerprint: refreshedReassignmentDetails.payload.reviewContextFingerprint } });
    assert.equal(deniedReviewPrepare.statusCode, 403,
      "preparing a schedule review rechecks current Team edit permission");
    const crossTenantReviewPrepare = await reviewPost({ targetChurchId: `other-${churchId}`,
      body: { channel: "email", memberIds: [samId],
        reviewContextFingerprint: refreshedReassignmentDetails.payload.reviewContextFingerprint } });
    assert.equal(crossTenantReviewPrepare.statusCode, 404,
      "review preparation cannot authorize a cross-tenant schedule reference");

    const staleConfirmationReview = await reviewPost({ body: { channel: "email", memberIds: [samId],
      reviewContextFingerprint: refreshedReassignmentDetails.payload.reviewContextFingerprint } });
    assert.equal(staleConfirmationReview.statusCode, 200, JSON.stringify(staleConfirmationReview.payload));
    const staleSchedule = (await db.collection(COLLECTIONS.teamSchedules).doc(routeScheduleId).get()).data();
    const staleOccurrence = staleSchedule.occurrences[0];
    const staleTime = new Date(Date.parse(staleOccurrence.startsAt) + 15 * 60_000).toISOString();
    await db.collection(COLLECTIONS.teamSchedules).doc(routeScheduleId).update({
      occurrences: [{ ...staleOccurrence, startsAt: staleTime }], updatedAt: new Date().toISOString(),
    });
    const staleConfirmation = await confirmChangeReview(staleConfirmationReview.payload.reviewToken);
    assert.equal(staleConfirmation.statusCode, 409,
      "confirmation rejects an exact signed review after the schedule content changes");
    assert.equal(providerCalls.length, callsBeforeChangeRead,
      "a stale confirmation cannot send or create provider work");
    const currentChangeDetails = await getScheduleChangeRoute(routeScheduleId, true);
    assert.equal(currentChangeDetails.statusCode, 200, JSON.stringify(currentChangeDetails.payload));
    const currentSamProposal = currentChangeDetails.payload.proposals.find((row) => row.memberId === samId);
    assert.ok(currentSamProposal?.items.some((item) => item.currentAssignments.some((row) => row.startsAt === staleTime)));
    const [currentChangeReview, concurrentChangeReview] = await Promise.all([
      reviewPost({ body: { channel: "email", memberIds: [samId],
        reviewContextFingerprint: currentChangeDetails.payload.reviewContextFingerprint } }),
      reviewPost({ body: { channel: "email", memberIds: [samId],
        reviewContextFingerprint: currentChangeDetails.payload.reviewContextFingerprint } }),
    ]);
    assert.equal(currentChangeReview.statusCode, 200, JSON.stringify(currentChangeReview.payload));
    assert.equal(concurrentChangeReview.statusCode, 200, JSON.stringify(concurrentChangeReview.payload));
    const changeReviewToken = currentChangeReview.payload.reviewToken;
    const concurrentChangeReviewToken = concurrentChangeReview.payload.reviewToken;
    assert.notEqual(changeReviewToken, concurrentChangeReviewToken,
      "independent review preparations mint distinct signed tokens for the same outstanding change");
    const scheduleDocumentRef = db.collection(COLLECTIONS.teamSchedules).doc(routeScheduleId);
    const documentReferencePrototype = Object.getPrototypeOf(scheduleDocumentRef);
    const originalDocumentGet = Object.getOwnPropertyDescriptor(documentReferencePrototype, "get");
    assert.equal(typeof originalDocumentGet?.value, "function",
      "the emulator document read boundary is available for one-shot transient failure injection");
    let failScheduleReadOnce = true;
    Object.defineProperty(documentReferencePrototype, "get", { ...originalDocumentGet,
      value: async function (...args) {
        if (failScheduleReadOnce && this.path === scheduleDocumentRef.path) {
          failScheduleReadOnce = false;
          throw Object.assign(new Error("temporary Firestore schedule read failure"), { code: 14 });
        }
        return originalDocumentGet.value.apply(this, args);
      } });
    const revalidationArgs = { churchId, scheduleId: routeScheduleId, actorUid: adminUserId, memberId: samId,
      reviewToken: changeReviewToken, operationId: "temporary-revalidation-retry",
      responseUrl: `${process.env.APP_BASE_URL || "https://worshipsync.net"}/#/my-schedule` };
    try {
      const transientRevalidation = await authHandlers.revalidateScheduleChangeRecipient(revalidationArgs);
      assert.equal(transientRevalidation.eligible, false);
      assert.equal(transientRevalidation.outcome, "retryable",
        "a temporary Firestore lookup outage does not become confirmed ineligibility");
      const recoveredRevalidation = await authHandlers.revalidateScheduleChangeRecipient(revalidationArgs);
      assert.equal(recoveredRevalidation.eligible, true,
        "the same authorized recipient succeeds when the transient lookup recovers");
    } finally {
      Object.defineProperty(documentReferencePrototype, "get", originalDocumentGet);
    }
    let concurrentConfirmationArrivals = 0;
    let releaseConcurrentConfirmations;
    const concurrentConfirmationBarrier = new Promise((resolve) => { releaseConcurrentConfirmations = resolve; });
    const confirmAfterBarrier = async (reviewToken) => {
      concurrentConfirmationArrivals += 1;
      if (concurrentConfirmationArrivals === 2) releaseConcurrentConfirmations();
      await concurrentConfirmationBarrier;
      return confirmChangeReview(reviewToken);
    };
    const [confirmedChangeOne, confirmedChangeTwo] = await Promise.all([
      confirmAfterBarrier(changeReviewToken), confirmAfterBarrier(concurrentChangeReviewToken),
    ]);
    const concurrentConfirmations = [confirmedChangeOne, confirmedChangeTwo];
    assert.deepEqual(concurrentConfirmations.map((result) => result.statusCode).sort(), [200, 409],
      `different review tokens for the same scope serialize to one authorization and one conflict: ${JSON.stringify(concurrentConfirmations.map((result) => result.payload))}`);
    const authorizedChange = concurrentConfirmations.find((result) => result.statusCode === 200);
    const rejectedChange = concurrentConfirmations.find((result) => result.statusCode === 409);
    const authorizedChangeReviewToken = confirmedChangeOne.statusCode === 200
      ? changeReviewToken : concurrentChangeReviewToken;
    assert.match(rejectedChange.payload.errorMessage, /already reserved/i);
    assert.equal(authorizedChange.payload.operation.progress.queued, 1);
    assert.equal(providerCalls.length, callsBeforeChangeRead,
      "confirmation persists work without making an inline provider call");
    const changeOperationId = authorizedChange.payload.operation.operationId;
    const changeActionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(changeOperationId);
    const durableChangeAction = await changeActionRef.get();
    assert.equal(durableChangeAction.exists, true);
    assert.equal(durableChangeAction.data().operationType, "schedule_change");
    assert.equal(durableChangeAction.data().recipientScopes.length, 1,
      "durable authorization preserves the exact selected recipient subset");
    assert.equal(JSON.stringify(durableChangeAction.data()).includes("sam@example.com"), false,
      "durable authorization stores destination fingerprints rather than contact addresses");
    const recoveredChange = await confirmChangeReview(authorizedChangeReviewToken, authHandlers.recoverTeamScheduleChangeOperation);
    assert.equal(recoveredChange.statusCode, 200, JSON.stringify(recoveredChange.payload));
    assert.equal(recoveredChange.payload.found, true,
      "the signed review recovers an already-authorized operation after a lost confirmation response");
    assert.equal(recoveredChange.payload.operation.operationId, changeOperationId);
    await changeActionRef.update({ dueAt: now.toISOString() });
    const fakeNow = now;
    now = new Date();
    try { await run("live", 10, "2026-12"); }
    finally { now = fakeNow; }
    const deliveredChange = await changeActionRef.get();
    assert.equal(deliveredChange.data().state, "completed",
      `the existing scheduling processor completes the accepted schedule-change email action: ${JSON.stringify(deliveredChange.data().result)}`);
    assert.equal(deliveredChange.data().result.progress.accepted, 1, JSON.stringify(deliveredChange.data().result));
    const changeEmail = providerCalls.find((call) => call.tags?.source === "manual_schedule_change" && call.to === "sam@example.com");
    assert.ok(changeEmail, "the isolated provider receives the explicitly confirmed update email");
    assert.match(changeEmail.textBody, /Schedule has been updated|schedule has been updated/i);
    assert.match(changeEmail.textBody, /schedule-response/,
      "initial assignment updates reuse secure accept and decline response links");
    assert.ok(changeEmail.idempotencyKey);
    const acceptedChangeDetail = await getScheduleChangeRoute(routeScheduleId, true);
    assert.equal(acceptedChangeDetail.statusCode, 200, JSON.stringify(acceptedChangeDetail.payload));
    assert.equal(acceptedChangeDetail.payload.proposals.some((row) => row.memberId === samId), false,
      "authoritative provider acceptance resolves the recipient's exact schedule differences");
    const changeHistory = await listChangeOperations();
    assert.equal(changeHistory.statusCode, 200, JSON.stringify(changeHistory.payload));
    assert.equal(changeHistory.payload.operations[0].operationId, changeOperationId);
    assert.equal(changeHistory.payload.operations[0].recipients[0].status, "accepted");
    assert.equal(JSON.stringify(changeHistory.payload).includes("sam@example.com"), false,
      "operation history does not expose destination addresses");

    const multiRecipientIds = Array.from({ length: 11 }, (_, index) => `published-email-multi-${suffix}-${index}`);
    const multiRecipientCells = multiRecipientIds.map((memberId, index) => ({
      memberId, cellKey: `${positionId}::${20 + index}`,
      createdAt: new Date(now.getTime() + index + 1).toISOString(),
    }));
    const multiTeam = (await db.collection(COLLECTIONS.teams).doc(teamId).get()).data();
    const multiScheduleBefore = (await db.collection(COLLECTIONS.teamSchedules).doc(routeScheduleId).get()).data();
    const multiOccurrence = multiScheduleBefore.occurrences.find((row) => row.occurrenceId === "first");
    const multiStart = new Date(Date.parse(multiOccurrence.startsAt) + 15 * 60_000).toISOString();
    const multiUpdatedAt = new Date(now.getTime() + 1_000).toISOString();
    const multiAssignments = { ...(multiScheduleBefore.assignments.first || {}),
      [`${positionId}::2`]: { primaryMemberId: accountlessId },
      ...Object.fromEntries(multiRecipientCells.map(({ memberId, cellKey }) => [cellKey, { primaryMemberId: memberId }])) };
    const multiCreatedAt = { ...(multiScheduleBefore.primaryAssignmentCreatedAt?.first || {}),
      [`${positionId}::2`]: multiUpdatedAt,
      ...Object.fromEntries(multiRecipientCells.map(({ cellKey, createdAt }) => [cellKey, createdAt])) };
    await Promise.all([
      db.collection(COLLECTIONS.teams).doc(teamId).update({ memberIds: [...new Set([
        ...(multiTeam.memberIds || []), ...multiRecipientIds,
      ])] }),
      ...multiRecipientIds.map((memberId, index) => db.collection(COLLECTIONS.teamRosterMembers).doc(memberId).set({
        memberId, churchId, firstName: `Change${index}`, lastName: "Volunteer",
        email: `change-${index}@example.com`, archivedAt: null,
      })),
      db.collection(COLLECTIONS.teamSchedules).doc(routeScheduleId).update({
        occurrences: multiScheduleBefore.occurrences.map((row) => row.occurrenceId === "first"
          ? { ...row, startsAt: multiStart } : row),
        assignments: { ...multiScheduleBefore.assignments, first: multiAssignments },
        primaryAssignmentCreatedAt: { ...(multiScheduleBefore.primaryAssignmentCreatedAt || {}), first: multiCreatedAt },
        updatedAt: multiUpdatedAt,
      }),
    ]);
    const multiDetails = await getScheduleChangeRoute(routeScheduleId, true);
    assert.equal(multiDetails.statusCode, 200, JSON.stringify(multiDetails.payload));
    // Sam's prior accepted proposal is already resolved and should not reappear
    // in a later review. The active multi-recipient change remains independent.
    const multiSelectedIds = [alexId, accountlessId, ...multiRecipientIds];
    assert.deepEqual(new Set(multiDetails.payload.proposals.map((row) => row.memberId)), new Set(multiSelectedIds),
      "the durable regression covers thirteen active recipient proposals while a prior accepted proposal stays resolved");
    const multiReview = await reviewPost({ body: { channel: "email", memberIds: multiSelectedIds,
      reviewContextFingerprint: multiDetails.payload.reviewContextFingerprint } });
    assert.equal(multiReview.statusCode, 200, JSON.stringify(multiReview.payload));
    const multiConfirmation = await confirmChangeReview(multiReview.payload.reviewToken);
    assert.equal(multiConfirmation.statusCode, 200, JSON.stringify(multiConfirmation.payload));
    const multiOperationId = multiConfirmation.payload.operation.operationId;
    const multiActionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(multiOperationId);
    const callsBeforeMultiEmail = providerCalls.length;
    const fakeNowBeforeMultiEmail = now;
    now = new Date();
    try { await run("live", 10, "2026-12"); }
    finally { now = fakeNowBeforeMultiEmail; }
    const partiallyDelivered = (await multiActionRef.get()).data();
    assert.equal(partiallyDelivered.result.progress.accepted, 12, JSON.stringify(partiallyDelivered.result));
    assert.equal(partiallyDelivered.result.progress.queued, 1, JSON.stringify(partiallyDelivered.result));
    assert.equal(providerCalls.length, callsBeforeMultiEmail + 12,
      "the shared live run budget stops a thirteen-recipient operation after twelve actual provider deliveries");
    const reservationsBeforeRecovery = await db.collection(COLLECTIONS.notificationDeliveries)
      .where("ownerOperationId", "==", multiOperationId).get();
    const acceptedReservationIdsBeforeRecovery = reservationsBeforeRecovery.docs
      .filter((doc) => doc.data().state === "accepted").map((doc) => doc.id).sort();
    const queuedReservationIdsBeforeRecovery = reservationsBeforeRecovery.docs
      .filter((doc) => doc.data().state === "authorized").map((doc) => doc.id).sort();
    assert.ok(acceptedReservationIdsBeforeRecovery.length > 0);
    assert.ok(queuedReservationIdsBeforeRecovery.length > 0,
      "the queued recipient retains an authorized reservation before recovery");
    const partiallyRecovered = await confirmChangeReview(multiReview.payload.reviewToken,
      authHandlers.recoverTeamScheduleChangeOperation);
    assert.equal(partiallyRecovered.statusCode, 200, JSON.stringify(partiallyRecovered.payload));
    const reservationsAfterRecovery = await db.collection(COLLECTIONS.notificationDeliveries)
      .where("ownerOperationId", "==", multiOperationId).get();
    assert.deepEqual(reservationsAfterRecovery.docs.filter((doc) => doc.data().state === "accepted")
      .map((doc) => doc.id).sort(), acceptedReservationIdsBeforeRecovery,
      "recovering a partially completed operation does not reacquire its accepted responsibilities");
    assert.deepEqual(reservationsAfterRecovery.docs.filter((doc) => doc.data().state === "authorized")
      .map((doc) => doc.id).sort(), queuedReservationIdsBeforeRecovery,
      "the queued responsibility remains authorized and recoverable");
    const repeatedRecovery = await confirmChangeReview(multiReview.payload.reviewToken,
      authHandlers.recoverTeamScheduleChangeOperation);
    assert.equal(repeatedRecovery.statusCode, 200, JSON.stringify(repeatedRecovery.payload));
    const reservationsAfterRepeatedRecovery = await db.collection(COLLECTIONS.notificationDeliveries)
      .where("ownerOperationId", "==", multiOperationId).get();
    assert.deepEqual(reservationsAfterRepeatedRecovery.docs.map((doc) => doc.data().state).sort(),
      reservationsAfterRecovery.docs.map((doc) => doc.data().state).sort(),
      "repeated recovery is idempotent and cannot regress accepted or queued reservation state");
    const fakeNowBeforeMultiEmailRecovery = now;
    now = new Date(Date.parse(partiallyDelivered.nextAttemptAt || new Date().toISOString()));
    try { await run("live", 10, "2026-12"); }
    finally { now = fakeNowBeforeMultiEmailRecovery; }
    const fullyDelivered = (await multiActionRef.get()).data();
    assert.equal(fullyDelivered.state, "completed", JSON.stringify(fullyDelivered.result));
    assert.equal(fullyDelivered.result.progress.accepted, 13, JSON.stringify(fullyDelivered.result));
    assert.equal(providerCalls.length, callsBeforeMultiEmail + 13,
      "a later processor invocation resumes the one queued recipient without repeating accepted messages");
    const multiEmailRecipients = new Set(providerCalls.slice(callsBeforeMultiEmail)
      .map((call) => call.to));
    assert.deepEqual(multiEmailRecipients, new Set([
      "alex@example.com", "accountless@example.com",
      ...multiRecipientIds.map((_, index) => `change-${index}@example.com`),
    ]));

    const smsPhoneNumber = "+19545551239";
    const samSmsPhone = "+19545551240";
    const accountlessSmsPhone = "+19545551241";
    await Promise.all([
      db.collection(COLLECTIONS.teamRosterMembers).doc(alexId).update({ phoneNumber: smsPhoneNumber }),
      db.collection(COLLECTIONS.teamRosterMembers).doc(samId).update({ phoneNumber: samSmsPhone }),
      db.collection(COLLECTIONS.teamRosterMembers).doc(accountlessId).update({ phoneNumber: accountlessSmsPhone }),
      db.collection(COLLECTIONS.churchMessagingConfigs).doc(churchId)
        .set(createReadyChurchMessagingConfig({ churchId })),
    ]);
    await Promise.all([smsPhoneNumber, samSmsPhone, accountlessSmsPhone].map((phoneNumber) =>
      seedSmsConsentForServerTests({ churchId, phoneNumber, status: "opted_in" })));
    let multiSmsProviderCall = 0;
    const smsProvider = createFakeSmsProvider({ sendMessage: async () => ({
      providerMessageId: `SM_schedule_change_${suffix}_${++multiSmsProviderCall}`, status: "accepted",
    }) });
    setSmsProviderForServerTests(smsProvider);
    const smsScheduleBeforeEdit = (await db.collection(COLLECTIONS.teamSchedules).doc(routeScheduleId).get()).data();
    const smsOccurrence = smsScheduleBeforeEdit.occurrences.find((row) => row.occurrenceId === "first");
    const smsStartsAt = new Date(Date.parse(smsOccurrence.startsAt) + 30 * 60_000).toISOString();
    const smsEditAt = new Date(now.getTime() + 2_000).toISOString();
    await db.collection(COLLECTIONS.teamSchedules).doc(routeScheduleId).update({
      occurrences: smsScheduleBeforeEdit.occurrences.map((row) => row.occurrenceId === "first"
        ? { ...row, startsAt: smsStartsAt } : row),
      assignments: { ...smsScheduleBeforeEdit.assignments,
        first: { ...(smsScheduleBeforeEdit.assignments.first || {}),
          [`${positionId}::30`]: { primaryMemberId: alexId },
          [`${positionId}::31`]: { primaryMemberId: samId },
          [`${positionId}::32`]: { primaryMemberId: accountlessId } } },
      primaryAssignmentCreatedAt: { ...(smsScheduleBeforeEdit.primaryAssignmentCreatedAt || {}), first: {
        ...(smsScheduleBeforeEdit.primaryAssignmentCreatedAt?.first || {}),
        [`${positionId}::30`]: smsEditAt, [`${positionId}::31`]: smsEditAt, [`${positionId}::32`]: smsEditAt,
      } },
      updatedAt: smsEditAt,
    });
    const smsChangeDetails = await getScheduleChangeRoute(routeScheduleId, true);
    assert.equal(smsChangeDetails.statusCode, 200, JSON.stringify(smsChangeDetails.payload));
    const smsAlexProposal = smsChangeDetails.payload.proposals.find((row) => row.memberId === alexId);
    assert.ok(smsAlexProposal, `a later schedule edit creates new SMS-reviewable work after the email acceptance: ${JSON.stringify({
      summary: smsChangeDetails.payload.summary, proposalMemberIds: smsChangeDetails.payload.proposals.map((row) => row.memberId),
      blocked: smsChangeDetails.payload.blocked, detailCategories: smsChangeDetails.payload.details.map((row) => row.category),
      smsStartsAt, previousStartsAt: smsOccurrence.startsAt,
    })}`);
    assert.ok(smsAlexProposal.items.some((item) => item.kind === "initial_assignment"),
      "the SMS fixture covers a restored current assignment after an accepted historical removal");
    assert.equal(smsAlexProposal.channels.sms.eligible, true,
      "the server checks configured church SMS, current phone uniqueness, and recorded consent");
    const smsSelectedIds = [alexId, samId, accountlessId];
    assert.ok(smsSelectedIds.every((memberId) => smsChangeDetails.payload.proposals.some((row) => row.memberId === memberId)),
      `the durable SMS review contains all three independently changed recipients: ${JSON.stringify(smsChangeDetails.payload.proposals.map((row) => row.memberId))}`);
    const preparedSmsReview = await reviewPost({ body: { channel: "sms", memberIds: smsSelectedIds,
      reviewContextFingerprint: smsChangeDetails.payload.reviewContextFingerprint } });
    assert.equal(preparedSmsReview.statusCode, 200, JSON.stringify(preparedSmsReview.payload));
    assert.equal(preparedSmsReview.payload.channel, "sms");
    assert.equal(preparedSmsReview.payload.messageSent, false);
    assert.equal(smsProvider.calls.length, 0, "preparing the text preview never contacts the SMS provider");
    const confirmedSmsReview = await confirmChangeReview(preparedSmsReview.payload.reviewToken);
    assert.equal(confirmedSmsReview.statusCode, 200, JSON.stringify(confirmedSmsReview.payload));
    assert.equal(confirmedSmsReview.payload.operation.state, "sms_queued");
    assert.equal(confirmedSmsReview.payload.operation.progress.queued, 3);
    const smsOperationId = confirmedSmsReview.payload.operation.operationId;
    const smsActionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(smsOperationId);
    const smsActionBeforeDispatch = await smsActionRef.get();
    assert.equal(smsActionBeforeDispatch.exists, true);
    assert.equal(smsActionBeforeDispatch.data().channel, "sms");
    assert.equal(smsActionBeforeDispatch.data().state, "sms_queued");
    assert.equal(JSON.stringify(smsActionBeforeDispatch.data()).includes(smsPhoneNumber), false,
      "durable SMS authorization stores no raw destination phone number");
    const smsBatchSnapshot = await db.collection(COLLECTIONS.notificationBatches).doc(smsOperationId).get();
    assert.equal(smsBatchSnapshot.data().status, "approved",
      "confirmation durably approves the existing schedule batch for background dispatch");
    assert.equal(smsProvider.calls.length, 0,
      "explicit confirmation queues durable SMS work without making an inline provider call");
    try {
      startScheduleInitialSmsBatchDispatcher();
      const intentSnapshot = await db.collection(COLLECTIONS.notificationIntents)
        .where("operationId", "==", smsOperationId).get();
      assert.equal(intentSnapshot.size, 3, "the approved batch contains three durable schedule-change intents");
      const sendDeadline = Date.now() + 15_000;
      let sentIntents = [];
      while (Date.now() < sendDeadline) {
        const current = await db.collection(COLLECTIONS.notificationIntents)
          .where("operationId", "==", smsOperationId).get();
        sentIntents = current.docs.map((doc) => doc.data());
        if (sentIntents.length === 3 && sentIntents.every((intent) => intent.status === "sent")) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.equal(sentIntents.length, 3);
      assert.ok(sentIntents.every((intent) => intent.status === "sent"), JSON.stringify(sentIntents.map((intent) => ({
        memberId: intent.memberId, status: intent.status, failure: intent.lastErrorCode || "", outcome: intent.outcome || "",
      }))));
      assert.equal(smsProvider.calls.length, 3, "the existing SMS dispatcher sends every explicitly approved recipient");
      assert.deepEqual(new Set(smsProvider.calls.map((call) => call.to)),
        new Set([smsPhoneNumber, samSmsPhone, accountlessSmsPhone]));
      for (const call of smsProvider.calls) {
        assert.match(call.body, /Schedule has been updated|schedule has been updated/i);
        assert.match(call.body, /View your schedule: https?:\/\/\S+\/s#v_[A-Za-z0-9_-]{32}/,
          "each schedule-change SMS retains the existing secure personal schedule link");
      }
      const alexSms = smsProvider.calls.find((call) => call.to === smsPhoneNumber);
      assert.match(alexSms.body, /Confirm or decline:/,
        "a restored assignment includes response actions only for the newly approved current assignment");
      const samSms = smsProvider.calls.find((call) => call.to === samSmsPhone);
      assert.match(samSms.body, /Confirm or decline:/,
        "a schedule-change SMS can answer assignments in its signed operation scope");
      const samSmsIntent = sentIntents.find((intent) => intent.memberId === samId);
      const samResponseToken = samSms.body.match(/schedule-response\/([^?\s]+)/)?.[1];
      assert.ok(samResponseToken, "the SMS includes its signed response link");
      const samResponseContext = makeResponse();
      await authHandlers.getAssignmentResponseContext({ query: { token: samResponseToken }, headers: {} }, samResponseContext);
      assert.equal(samResponseContext.statusCode, 200, JSON.stringify(samResponseContext.payload));
      const approvedSamSlots = samSmsIntent.scheduleChangeAssignments
        .filter((slot) => slot.assignmentStatus === "assigned")
        .map((slot) => `${slot.occurrenceId}#${slot.cellKey}`).sort();
      assert.deepEqual(samResponseContext.payload.assignments
        .map((slot) => `${slot.occurrenceId}#${slot.cellKey}`).sort(), approvedSamSlots,
      "the public response page lists only current assignments authorized by this schedule-change operation");
      assert.ok(!samResponseContext.payload.assignments.some((slot) =>
        slot.occurrenceId === "second" && slot.cellKey === `${positionId}::3`),
      "the change link does not expose Sam's unrelated existing service assignment");
      const unrelatedSamResponseBefore = smsScheduleBeforeEdit.responses?.second?.[`${positionId}::3`]?.response || "pending";
      const samResponseWrite = makeResponse();
      await authHandlers.respondToAssignmentByToken({ body: { token: samResponseToken, response: "accepted" }, headers: {} }, samResponseWrite);
      assert.equal(samResponseWrite.statusCode, 200, JSON.stringify(samResponseWrite.payload));
      const scheduleAfterScopedResponse = (await db.collection(COLLECTIONS.teamSchedules).doc(routeScheduleId).get()).data();
      assert.equal(scheduleAfterScopedResponse.responses?.second?.[`${positionId}::3`]?.response || "pending",
        unrelatedSamResponseBefore, "answering the consolidated change link leaves unrelated assignments untouched");
      for (const sentIntent of sentIntents) {
        assert.match(sentIntent.providerMessageId, new RegExp(`^SM_schedule_change_${suffix}_`));
        const acceptedSmsCoverage = await db.collection(COLLECTIONS.notificationDeliveries)
          .doc(sentIntent.assignmentCoverage[0].id).get();
        const communicatedSms = acceptedSmsCoverage.data()?.communicatedContentByChannel?.sms;
        assert.ok(communicatedSms?.messageFingerprint && communicatedSms?.acceptedAt,
          "provider acceptance stores the dispatched SMS content fingerprint and acceptance time against its assignment coverage");
      }
      const smsOperationStatus = makeResponse();
      await authHandlers.getTeamScheduleChangeOperation({ params: { churchId, scheduleId: routeScheduleId,
        operationId: smsOperationId }, headers: {}, session: adminSession, body: {}, query: { refresh: "true" } },
      smsOperationStatus);
      assert.equal(smsOperationStatus.statusCode, 200, JSON.stringify(smsOperationStatus.payload));
      assert.equal(smsOperationStatus.payload.operation.progress.accepted, 3);
      assert.ok(smsOperationStatus.payload.operation.recipients.every((row) => row.status === "accepted"));
      assert.equal(JSON.stringify(smsOperationStatus.payload).includes(smsPhoneNumber), false,
        "SMS operation history never returns the recipient phone number");
      const acceptedSmsDetails = await getScheduleChangeRoute(routeScheduleId, true);
      assert.equal(acceptedSmsDetails.statusCode, 200, JSON.stringify(acceptedSmsDetails.payload));
      assert.ok(smsSelectedIds.every((memberId) => !acceptedSmsDetails.payload.proposals.some((row) => row.memberId === memberId)),
        "authoritative SMS provider acceptance resolves each recipient's exact reviewed schedule difference");
    } finally {
      await stopScheduleInitialSmsBatchDispatcher();
      setSmsProviderForServerTests(null);
    }

    const providerCallsBeforeRepublish = providerCalls.length;
    const unpublishResponse = makeResponse();
    await authHandlers.unpublishTeamSchedule({ params: { churchId, scheduleId: routeScheduleId },
      headers: { "x-csrf-token": authMeResponse.payload.csrfToken }, session: adminSession, body: {}, query: {} }, unpublishResponse);
    assert.equal(unpublishResponse.statusCode, 200, JSON.stringify(unpublishResponse.payload));
    assert.deepEqual((await publicationBaselineRef.get()).data(), publicationBaseline.data(),
      "unpublishing retains the original publication baseline");
    const republishResponse = makeResponse();
    await authHandlers.publishTeamSchedule({ params: { churchId, scheduleId: routeScheduleId },
      headers: { "x-csrf-token": authMeResponse.payload.csrfToken }, session: adminSession, body: {}, query: {} }, republishResponse);
    assert.equal(republishResponse.statusCode, 200, JSON.stringify(republishResponse.payload));
    assert.deepEqual((await publicationBaselineRef.get()).data(), publicationBaseline.data(),
      "republishing does not reset the original publication boundary");
    assert.equal((await db.collection(COLLECTIONS.notificationIntents)
      .where("operationId", "==", routeActionId).get()).size, 1,
    "republishing does not create duplicate initial-assignment delivery work");
    assert.equal(providerCalls.length, providerCallsBeforeRepublish,
      "republishing does not send a schedule-change notification");
    const deleteResponse = makeResponse();
    await authHandlers.deleteTeamSchedule({ params: { churchId, scheduleId: routeScheduleId },
      headers: { "x-csrf-token": authMeResponse.payload.csrfToken }, session: adminSession, body: {}, query: {} }, deleteResponse);
    assert.equal(deleteResponse.statusCode, 200, JSON.stringify(deleteResponse.payload));
    assert.equal((await publicationBaselineRef.get()).exists, false,
      "permanent schedule deletion removes its change baseline");

    const legacyScheduleId = `${scheduleId}-legacy-change-baseline`;
    await db.collection(COLLECTIONS.teamSchedules).doc(legacyScheduleId).set({
      ...routeSchedule, scheduleId: legacyScheduleId, published: true,
      updatedAt: "2026-11-15T12:00:00.000Z",
    });
    const legacyBaselineRef = db.collection(COLLECTIONS.teamScheduleChangeBaselines)
      .doc(teamScheduleChangeBaselineId(churchId, legacyScheduleId));
    assert.equal((await legacyBaselineRef.get()).exists, false);
    const legacyInitialSummaries = await Promise.all([
      getScheduleChangeRoute(legacyScheduleId),
      getScheduleChangeRoute(legacyScheduleId),
    ]);
    legacyInitialSummaries.forEach((response) =>
      assert.equal(response.statusCode, 200, JSON.stringify(response.payload)));
    const legacyInitialSummary = legacyInitialSummaries.find((response) => response.payload.initialized === true);
    assert.ok(legacyInitialSummary,
      "concurrent first reviews create one forward-only baseline while the competing read reuses it");
    assert.equal(legacyInitialSummaries.filter((response) => response.payload.initialized === true).length, 1);
    legacyInitialSummaries.forEach((response) => assert.equal(response.payload.summary.changeCount, 0));
    assert.equal(legacyInitialSummary.payload.initialized, true);
    assert.equal(legacyInitialSummary.payload.summary.baselineSource, "legacy_initialization");
    assert.equal(legacyInitialSummary.payload.summary.changeCount, 0,
      "first review of a historical schedule establishes a forward-only baseline without a backlog");
    const legacyBaseline = (await legacyBaselineRef.get()).data();
    const legacySchedule = (await db.collection(COLLECTIONS.teamSchedules).doc(legacyScheduleId).get()).data();
    await db.collection(COLLECTIONS.teamSchedules).doc(legacyScheduleId).update({
      assignments: { ...legacySchedule.assignments,
        first: { ...legacySchedule.assignments.first,
          [reassignedCellKey]: { primaryMemberId: samId } } },
      updatedAt: new Date().toISOString(),
    });
    const legacyAfterEdit = await getScheduleChangeRoute(legacyScheduleId);
    assert.equal(legacyAfterEdit.statusCode, 200, JSON.stringify(legacyAfterEdit.payload));
    assert.equal(legacyAfterEdit.payload.summary.categoryCounts.reassignedSlots, 1);
    assert.equal((await legacyBaselineRef.get()).data().assignmentSlots[0].memberId,
      legacyBaseline.assignmentSlots[0].memberId, "legacy baseline remains the immutable before-state");

    const sendManualRoute = async (targetScheduleId, reviewToken = "") => {
      const response = makeResponse();
      await authHandlers.sendTeamSchedule({ params: { churchId, scheduleId: targetScheduleId },
        headers: { "x-csrf-token": authMeResponse.payload.csrfToken }, session: adminSession,
        body: reviewToken ? { reviewToken } : {}, query: {} }, response);
      return response;
    };
    const reviewManualRoute = async (targetScheduleId, memberIds = [], reviewId = "") => {
      const response = makeResponse();
      await authHandlers.reviewTeamScheduleEmail({ params: { churchId, scheduleId: targetScheduleId },
        headers: { "x-csrf-token": authMeResponse.payload.csrfToken }, session: adminSession,
        body: { memberIds, ...(reviewId ? { reviewId } : {}) }, query: {} }, response);
      return response;
    };
    const authorizeManualRoute = async (targetScheduleId, reviewToken) => {
      const response = makeResponse();
      await authHandlers.authorizeTeamScheduleEmail({ params: { churchId, scheduleId: targetScheduleId },
        headers: { "x-csrf-token": authMeResponse.payload.csrfToken }, session: adminSession,
        body: { reviewToken }, query: {} }, response);
      return response;
    };
    const recoverManualRoute = async (targetScheduleId, reviewToken) => {
      const response = makeResponse();
      await authHandlers.recoverTeamScheduleEmailOperation({ params: { churchId, scheduleId: targetScheduleId },
        headers: { "x-csrf-token": authMeResponse.payload.csrfToken }, session: adminSession,
        body: { reviewToken }, query: {} }, response);
      return response;
    };
    const emailOperationsRoute = async (targetScheduleId) => {
      const response = makeResponse();
      await authHandlers.getTeamScheduleEmailOperations({ params: { churchId, scheduleId: targetScheduleId },
        headers: {}, session: adminSession, body: {}, query: {} }, response);
      return response;
    };
    const emailOperationDetailRoute = async (targetScheduleId, operationId, refresh = false) => {
      const response = makeResponse();
      await authHandlers.getTeamScheduleEmailOperation({ params: { churchId, scheduleId: targetScheduleId, operationId },
        headers: {}, session: adminSession, body: {}, query: refresh ? { refresh: "true" } : {} }, response);
      return response;
    };

    const concurrentAuthorizationScheduleId = `${scheduleId}-concurrent-authorization`;
    await db.collection(COLLECTIONS.teamSchedules).doc(concurrentAuthorizationScheduleId).set({
      ...routeSchedule, scheduleId: concurrentAuthorizationScheduleId, published: true,
      occurrences: [{ ...routeSchedule.occurrences[0], serviceDate: "2099-04-05", startsAt: "2099-04-05T15:00:00.000Z" }],
      assignments: { first: { [reassignedCellKey]: { primaryMemberId: alexId } } },
      responses: {},
    });
    const [authorizationReviewOne, authorizationReviewTwo] = await Promise.all([
      reviewManualRoute(concurrentAuthorizationScheduleId, [alexId], `concurrent-review-one-${suffix}`),
      reviewManualRoute(concurrentAuthorizationScheduleId, [alexId], `concurrent-review-two-${suffix}`),
    ]);
    assert.equal(authorizationReviewOne.statusCode, 200, JSON.stringify(authorizationReviewOne.payload));
    assert.equal(authorizationReviewTwo.statusCode, 200, JSON.stringify(authorizationReviewTwo.payload));
    const concurrentAuthorizations = await Promise.all([
      authorizeManualRoute(concurrentAuthorizationScheduleId, authorizationReviewOne.payload.reviewToken),
      authorizeManualRoute(concurrentAuthorizationScheduleId, authorizationReviewTwo.payload.reviewToken),
    ]);
    assert.equal(concurrentAuthorizations.filter((response) => response.statusCode === 200).length, 1,
      "serializable active-operation discovery allows only one overlapping authorization");
    assert.equal(concurrentAuthorizations.filter((response) => response.statusCode === 409).length, 1,
      "the competing authorization fails closed after observing the first queued operation");
    const concurrentActiveOperations = await db.collection(COLLECTIONS.teamSchedulingActions)
      .where("churchId", "==", churchId).where("scheduleId", "==", concurrentAuthorizationScheduleId)
      .where("actionType", "==", "manual_schedule_assignment_email").get();
    assert.equal(concurrentActiveOperations.size, 1);
    await concurrentActiveOperations.docs[0].ref.update({ state: "canceled", enabled: false,
      claimToken: null, claimOwner: null, claimedAt: null, claimExpiresAt: null,
      nextAttemptAt: null, lastError: "Settled after the authorization concurrency assertion." });

    const originalSettings = (await db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(settingsId).get()).data();
    await db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(settingsId).update({
      automaticPublishedScheduleNotificationsEnabled: false,
    });
    const manualSharedScheduleId = `${scheduleId}-manual-shared`;
    const manualSharedSchedule = { ...schedule, scheduleId: manualSharedScheduleId, name: "Manual Shared Schedule",
      occurrences: [schedule.occurrences[0]], assignments: { first: {
        [`${positionId}::1`]: { primaryMemberId: alexId },
        [`${positionId}::2`]: { primaryMemberId: accountlessId },
        [`${positionId}::4`]: { primaryMemberId: guestId },
      } }, guests: [{ guestId, name: "Casey Guest", email: "manual-shared@example.com" }], responses: {} };
    await Promise.all([
      db.collection(COLLECTIONS.teamSchedules).doc(manualSharedScheduleId).set(manualSharedSchedule),
      db.collection(COLLECTIONS.teamRosterMembers).doc(alexId).update({ email: "manual-shared@example.com" }),
      db.collection(COLLECTIONS.teamRosterMembers).doc(accountlessId).update({ email: "manual-shared@example.com" }),
    ]);
    const scopedReviewScheduleId = `${scheduleId}-scoped-review`;
    await db.collection(COLLECTIONS.teamSchedules).doc(scopedReviewScheduleId).set({
      ...manualSharedSchedule,
      scheduleId: scopedReviewScheduleId,
      assignments: { first: {
        [`${positionId}::1`]: { primaryMemberId: alexId },
        [`${positionId}::2`]: { primaryMemberId: accountlessId },
      } },
      guests: [],
    });
    const scopedReview = await reviewManualRoute(scopedReviewScheduleId, [alexId]);
    assert.equal(scopedReview.statusCode, 200, JSON.stringify(scopedReview.payload));
    assert.deepEqual(scopedReview.payload.selectedMemberIds, [alexId]);
    assert.equal(scopedReview.payload.channelAvailable, true);
    assert.ok(scopedReview.payload.reviewToken);
    assert.equal(scopedReview.payload.recipients.find((row) => row.memberId === alexId).eligible, true);
    assert.equal(scopedReview.payload.recipients.some((row) => Object.hasOwn(row, "email")), false,
      "the review projection does not expose email addresses");
    const callsBeforeScopedSend = acceptedProviderCalls.length;
    const providerCallsBeforeScopedSend = providerCalls.length;
    const tamperedScopedReview = await sendManualRoute(scopedReviewScheduleId, `${scopedReview.payload.reviewToken}x`);
    assert.equal(tamperedScopedReview.statusCode, 409);
    assert.equal(acceptedProviderCalls.length, callsBeforeScopedSend,
      "the legacy synchronous endpoint rejects the new durable review token without dispatching");
    const tamperedQueue = await authorizeManualRoute(scopedReviewScheduleId, `${scopedReview.payload.reviewToken}x`);
    assert.equal(tamperedQueue.statusCode, 409);
    assert.equal(providerCalls.length, providerCallsBeforeScopedSend,
      "a modified review credential cannot queue or dispatch messages");
    const scopedQueue = await authorizeManualRoute(scopedReviewScheduleId, scopedReview.payload.reviewToken);
    assert.equal(scopedQueue.statusCode, 200, JSON.stringify(scopedQueue.payload));
    assert.equal(scopedQueue.payload.operation.progress.queued, 1);
    assert.equal(providerCalls.length, providerCallsBeforeScopedSend,
      "confirmation creates durable work without calling the provider inline");
    const durableScopedOperation = await db.collection(COLLECTIONS.teamSchedulingActions)
      .doc(scopedQueue.payload.operation.operationId).get();
    assert.equal(durableScopedOperation.exists, true);
    assert.equal(durableScopedOperation.data().recipientScopes.length, 1,
      "the durable action preserves the reviewed recipient scope even when another person is assigned");
    assert.equal(JSON.stringify(durableScopedOperation.data()).includes("manual-shared@example.com"), false,
      "the durable action stores an HMAC destination fingerprint rather than an email address");
    await db.collection(COLLECTIONS.teamSchedulingActions).doc(durableScopedOperation.id)
      .update({ dueAt: now.toISOString() });
    await run("live");
    const scopedStatus = await emailOperationsRoute(scopedReviewScheduleId);
    assert.equal(scopedStatus.statusCode, 200, JSON.stringify(scopedStatus.payload));
    assert.equal(scopedStatus.payload.operations[0].progress.accepted, 1);
    assert.equal(scopedStatus.payload.operations[0].recipients[0].status, "accepted");
    assert.equal(JSON.stringify(scopedStatus.payload).includes("manual-shared@example.com"), false,
      "operation status does not expose recipient email addresses");
    assert.equal(acceptedProviderCalls.slice(callsBeforeScopedSend).some((call) => call.to === "manual-shared@example.com"), true);

    const adminMembershipRef = db.collection(COLLECTIONS.memberships).doc(`${churchId}_${adminUserId}`);
    const laterSchedule = (targetScheduleId, name, assignments, assignmentTimes) => ({
      ...schedule,
      scheduleId: targetScheduleId,
      name,
      startDate: "2099-01-01",
      endDate: "2099-01-31",
      occurrences: [{ ...schedule.occurrences[0], serviceDate: "2099-01-04", startsAt: "2099-01-04T15:00:00.000Z" }],
      assignments: { first: assignments },
      primaryAssignmentCreatedAt: { first: assignmentTimes },
      guests: [],
      responses: {},
    });

    const partialCoverageScheduleId = `${scheduleId}-manual-partial-coverage`;
    const partialCells = [21, 22, 23].map((index) => `${positionId}::${index}`);
    await db.collection(COLLECTIONS.teamSchedules).doc(partialCoverageScheduleId).set(laterSchedule(
      partialCoverageScheduleId,
      "Manual partial coverage",
      Object.fromEntries(partialCells.map((cellKey) => [cellKey, { primaryMemberId: alexId }])),
      Object.fromEntries(partialCells.map((cellKey) => [cellKey, now.toISOString()])),
    ));
    const partialReview = await reviewManualRoute(partialCoverageScheduleId, [alexId]);
    assert.equal(partialReview.statusCode, 200, JSON.stringify(partialReview.payload));
    const partialQueue = await authorizeManualRoute(partialCoverageScheduleId, partialReview.payload.reviewToken);
    assert.equal(partialQueue.statusCode, 200, JSON.stringify(partialQueue.payload));
    const partialActionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(partialQueue.payload.operation.operationId);
    let partialAction = (await partialActionRef.get()).data();
    const approvedScope = partialAction.recipientScopes[0];
    assert.equal(approvedScope.slots.length, 3);
    assert.ok(approvedScope.intentId);
    const externallyCoveredSlot = approvedScope.slots[0];
    assert.ok(externallyCoveredSlot.coverageId);
    await db.collection(COLLECTIONS.notificationDeliveries).doc(externallyCoveredSlot.coverageId).set({
      churchId, status: "sent", recipientId: alexId, acceptedMembers: [alexId], acceptedChannels: ["email"],
      channel: "email", event: "schedule.assigned", intentId: `other-operation-${suffix}`,
      providerMessageId: `other-provider-message-${suffix}`, sentAt: now.toISOString(),
    });
    const repeatedBeforeProcessing = await authorizeManualRoute(partialCoverageScheduleId, partialReview.payload.reviewToken);
    assert.equal(repeatedBeforeProcessing.statusCode, 200, JSON.stringify(repeatedBeforeProcessing.payload));
    assert.equal(repeatedBeforeProcessing.payload.operation.operationId, partialQueue.payload.operation.operationId,
      "repeated confirmation returns the same durable action before delivery starts");
    assert.equal((await db.collection(COLLECTIONS.teamSchedulingActions)
      .where("scheduleId", "==", partialCoverageScheduleId).get()).size, 1,
    "idempotent confirmation creates only one action");
    const callsBeforeReducedDelivery = providerCalls.length;
    await partialActionRef.update({ dueAt: now.toISOString() });
    await run("live", 10, "2099-01");
    assert.equal(providerCalls.length, callsBeforeReducedDelivery + 1,
      "the reduced two-assignment email is dispatched once");
    partialAction = (await partialActionRef.get()).data();
    const reducedScope = partialAction.recipientScopes[0];
    assert.notEqual(reducedScope.deliveryIntentId, approvedScope.intentId,
      "the actual reduced-scope intent identity is persisted separately from the approved prediction");
    assert.equal(reducedScope.coveredAssignmentKeys.length, 1,
      "the operation retains the assignment covered by another authorized delivery");
    assert.equal(reducedScope.deliverySlots.length, 2,
      "the actual durable delivery scope contains only the two uncovered assignments");
    assert.equal(reducedScope.deliveryAssignmentKeys.length, 2);
    const partialStatus = await emailOperationsRoute(partialCoverageScheduleId);
    assert.equal(partialStatus.statusCode, 200, JSON.stringify(partialStatus.payload));
    assert.equal(partialStatus.payload.operations[0].state, "completed");
    assert.equal(partialStatus.payload.operations[0].recipients[0].status, "accepted");
    assert.equal(partialStatus.payload.operations[0].recipients[0].approvedAssignmentCount, 3);
    assert.equal(partialStatus.payload.operations[0].recipients[0].alreadyCoveredAssignmentCount, 1);
    assert.equal(partialStatus.payload.operations[0].recipients[0].deliveryAssignmentCount, 2);
    const repeatedAfterProcessing = await authorizeManualRoute(partialCoverageScheduleId, partialReview.payload.reviewToken);
    assert.equal(repeatedAfterProcessing.statusCode, 200, JSON.stringify(repeatedAfterProcessing.payload));
    assert.equal(repeatedAfterProcessing.payload.operation.operationId, partialQueue.payload.operation.operationId,
      "repeated confirmation after delivery recovers the completed action without fresh-scope validation");
    const expiredReviewPayload = JSON.parse(Buffer.from(partialReview.payload.reviewToken.split(".")[0], "base64url").toString());
    expiredReviewPayload.expiresAt = Date.now() - 1;
    const expiredReviewEncoded = Buffer.from(JSON.stringify(expiredReviewPayload)).toString("base64url");
    const expiredReviewToken = `${expiredReviewEncoded}.${createHmac("sha256", process.env.AUTH_SESSION_SECRET)
      .update(expiredReviewEncoded).digest("base64url")}`;
    const recoveredAfterExpiry = await recoverManualRoute(partialCoverageScheduleId, expiredReviewToken);
    assert.equal(recoveredAfterExpiry.statusCode, 200, JSON.stringify(recoveredAfterExpiry.payload));
    assert.equal(recoveredAfterExpiry.payload.found, true);
    assert.equal(recoveredAfterExpiry.payload.operation.operationId, partialQueue.payload.operation.operationId,
      "an expired signed review recovers an already-authorized operation but cannot authorize new work");

    const fullyCoveredScheduleId = `${scheduleId}-manual-fully-covered`;
    const fullyCoveredCells = [24, 25].map((index) => `${positionId}::${index}`);
    await db.collection(COLLECTIONS.teamSchedules).doc(fullyCoveredScheduleId).set(laterSchedule(
      fullyCoveredScheduleId,
      "Manual full coverage",
      Object.fromEntries(fullyCoveredCells.map((cellKey) => [cellKey, { primaryMemberId: alexId }])),
      Object.fromEntries(fullyCoveredCells.map((cellKey) => [cellKey, now.toISOString()])),
    ));
    const fullyCoveredReview = await reviewManualRoute(fullyCoveredScheduleId, [alexId]);
    assert.equal(fullyCoveredReview.statusCode, 200, JSON.stringify(fullyCoveredReview.payload));
    const fullyCoveredQueue = await authorizeManualRoute(fullyCoveredScheduleId, fullyCoveredReview.payload.reviewToken);
    assert.equal(fullyCoveredQueue.statusCode, 200, JSON.stringify(fullyCoveredQueue.payload));
    const fullyCoveredActionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(fullyCoveredQueue.payload.operation.operationId);
    const fullyCoveredAction = (await fullyCoveredActionRef.get()).data();
    const fullyCoveredScope = fullyCoveredAction.recipientScopes[0];
    await Promise.all(fullyCoveredScope.slots.map((slot) => db.collection(COLLECTIONS.notificationDeliveries)
      .doc(slot.coverageId).set({ churchId, status: "sent", recipientId: alexId, acceptedMembers: [alexId],
        acceptedChannels: ["email"], channel: "email", event: "schedule.assigned", sentAt: now.toISOString() })));
    const callsBeforeAlreadyCovered = providerCalls.length;
    await fullyCoveredActionRef.update({ dueAt: now.toISOString() });
    await run("live", 10, "2099-01");
    assert.equal(providerCalls.length, callsBeforeAlreadyCovered,
      "all covered assignments complete without another provider call");
    const fullyCoveredStatus = await emailOperationsRoute(fullyCoveredScheduleId);
    assert.equal(fullyCoveredStatus.payload.operations[0].state, "completed");
    assert.equal(fullyCoveredStatus.payload.operations[0].progress.alreadyCovered, 1);
    assert.equal(fullyCoveredStatus.payload.operations[0].progress.accepted, 0);
    assert.equal(fullyCoveredStatus.payload.operations[0].recipients[0].alreadyCoveredAssignmentCount, 2);

    const permissionReviewScheduleId = `${scheduleId}-durable-permission-recheck`;
    await db.collection(COLLECTIONS.teamSchedules).doc(permissionReviewScheduleId).set(laterSchedule(
      permissionReviewScheduleId,
      "Durable permission recheck",
      { [`${positionId}::1`]: { primaryMemberId: alexId } },
      { [`${positionId}::1`]: now.toISOString() },
    ));
    const permissionReview = await reviewManualRoute(permissionReviewScheduleId, [alexId]);
    assert.equal(permissionReview.statusCode, 200, JSON.stringify(permissionReview.payload));
    const permissionQueue = await authorizeManualRoute(permissionReviewScheduleId, permissionReview.payload.reviewToken);
    assert.equal(permissionQueue.statusCode, 200, JSON.stringify(permissionQueue.payload));
    const permissionActionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(permissionQueue.payload.operation.operationId);
    await permissionActionRef.update({ dueAt: now.toISOString() });
    const beforePermissionRecheck = providerCalls.length;
    await adminMembershipRef.update({ role: "member", "permissions.teams": "view" });
    await run("live", 10, "2099-01");
    await adminMembershipRef.update({ role: "admin", "permissions.teams": "edit" });
    const permissionStatus = await emailOperationsRoute(permissionReviewScheduleId);
    assert.equal(permissionStatus.payload.operations[0].recipients[0].status, "suppressed",
      "durable delivery suppresses a queued recipient after the operator loses send permission");
    assert.equal(providerCalls.length, beforePermissionRecheck,
      "a queued operation does not call the provider after permission is revoked");

    const batchMemberIds = Array.from({ length: 14 }, (_, index) => `published-email-batch-${index}-${suffix}`);
    const batchAssignmentCells = Object.fromEntries(batchMemberIds.map((memberId, index) =>
      [`${positionId}::${index + 1}`, { primaryMemberId: memberId }]));
    const batchAssignmentTimes = Object.fromEntries(batchMemberIds.map((memberId, index) =>
      [`${positionId}::${index + 1}`, now.toISOString()]));
    const batchScheduleId = `${scheduleId}-durable-batch`;
    const batchSchedule = laterSchedule(batchScheduleId, "Durable batched email", batchAssignmentCells, batchAssignmentTimes);
    const currentTeamSnapshot = await db.collection(COLLECTIONS.teams).doc(teamId).get();
    const currentTeamMemberIds = currentTeamSnapshot.data().memberIds || [];
    await db.collection(COLLECTIONS.teams).doc(teamId).update({ memberIds: [...new Set([...currentTeamMemberIds, ...batchMemberIds])] });
    await Promise.all([
      db.collection(COLLECTIONS.teamSchedules).doc(batchScheduleId).set(batchSchedule),
      ...batchMemberIds.map((memberId, index) => db.collection(COLLECTIONS.teamRosterMembers).doc(memberId).set({
        memberId, churchId, firstName: `Batch${index + 1}`, lastName: "Volunteer",
        email: `manual-batch-${suffix}-${index + 1}@example.com`, archivedAt: null,
      })),
    ]);
    const batchReview = await reviewManualRoute(batchScheduleId, batchMemberIds);
    assert.equal(batchReview.statusCode, 200, JSON.stringify(batchReview.payload));
    assert.equal(batchReview.payload.selectedMemberIds.length, 14);
    const batchQueue = await authorizeManualRoute(batchScheduleId, batchReview.payload.reviewToken);
    assert.equal(batchQueue.statusCode, 200, JSON.stringify(batchQueue.payload));
    assert.equal(batchQueue.payload.operation.progress.queued, 14);
    const batchActionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(batchQueue.payload.operation.operationId);
    await batchActionRef.update({ dueAt: now.toISOString() });
    const batchRecipients = new Set(batchMemberIds.map((_, index) => `manual-batch-${suffix}-${index + 1}@example.com`));
    const batchCalls = () => providerCalls.filter((call) => batchRecipients.has(call.to));
    await run("live", 10, "2099-01");
    assert.equal(batchCalls().length, 12,
      "the first worker batch sends the existing per-action maximum and keeps the remaining recipients queued");
    const firstBatchMetrics = (await batchActionRef.get()).data().result;
    assert.ok(firstBatchMetrics.recipientRevalidations <= 12,
      `a 14-recipient operation validates only its 12-recipient due batch (${firstBatchMetrics.recipientRevalidations})`);
    assert.ok(firstBatchMetrics.intentOutcomeReads <= 24,
      `intent reconciliation is bounded to candidate and result rows (${firstBatchMetrics.intentOutcomeReads})`);
    let batchStatus = await emailOperationsRoute(batchScheduleId);
    assert.equal(batchStatus.payload.operations[0].state, "retryable_failure",
      "remaining queued recipients are not picked up in the same processor invocation");
    assert.equal(batchStatus.payload.operations[0].progress.accepted, 12);
    assert.equal(batchStatus.payload.operations[0].progress.queued, 2);
    const acceptedBeforeIneligibility = batchStatus.payload.operations[0].recipients
      .find((row) => row.status === "accepted");
    assert.ok(acceptedBeforeIneligibility);
    const teamBeforeAcceptedMemberRemoval = (await db.collection(COLLECTIONS.teams).doc(teamId).get()).data();
    await db.collection(COLLECTIONS.teams).doc(teamId).update({
      memberIds: teamBeforeAcceptedMemberRemoval.memberIds.filter((memberId) => memberId !== acceptedBeforeIneligibility.memberId),
    });
    const queuedRecipientsBeforeNextBatch = batchStatus.payload.operations[0].recipients.filter((row) => row.status === "queued");
    assert.equal(queuedRecipientsBeforeNextBatch.length, 2);
    const recipientChangedBeforeNextBatch = queuedRecipientsBeforeNextBatch[0];
    const assignmentChangedBeforeNextBatch = queuedRecipientsBeforeNextBatch[1];
    const changedContact = `changed-after-review-${suffix}@example.com`;
    await db.collection(COLLECTIONS.teamRosterMembers).doc(recipientChangedBeforeNextBatch.memberId)
      .update({ email: changedContact });
    const batchScheduleRef = db.collection(COLLECTIONS.teamSchedules).doc(batchScheduleId);
    const batchScheduleBeforeAssignmentChange = (await batchScheduleRef.get()).data();
    const changedCellKey = Object.entries(batchScheduleBeforeAssignmentChange.assignments.first)
      .find(([, cell]) => cell.primaryMemberId === assignmentChangedBeforeNextBatch.memberId)?.[0];
    assert.ok(changedCellKey);
    const changedAt = now.toISOString();
    await batchScheduleRef.update({
      assignments: { ...batchScheduleBeforeAssignmentChange.assignments, first: {
        ...batchScheduleBeforeAssignmentChange.assignments.first,
        [changedCellKey]: { primaryMemberId: samId },
      } },
      primaryAssignmentCreatedAt: { ...batchScheduleBeforeAssignmentChange.primaryAssignmentCreatedAt, first: {
        ...batchScheduleBeforeAssignmentChange.primaryAssignmentCreatedAt.first,
        [changedCellKey]: changedAt,
      } },
    });
    now = new Date(now.getTime() + 31_000);
    await run("live", 10, "2099-01");
    const secondBatchMetrics = (await batchActionRef.get()).data().result;
    assert.ok(secondBatchMetrics.recipientRevalidations <= 2,
      `terminal accepted recipients are not revalidated in the next pass (${secondBatchMetrics.recipientRevalidations})`);
    assert.ok(secondBatchMetrics.intentOutcomeReads <= 4,
      `terminal outcomes are not reread in the next pass (${secondBatchMetrics.intentOutcomeReads})`);
    batchStatus = await emailOperationsRoute(batchScheduleId);
    assert.equal(batchCalls().length, 12,
      "the next worker batch suppresses recipients whose contact or assignment changed after approval");
    assert.equal(batchStatus.payload.operations[0].progress.accepted, 12);
    assert.equal(batchStatus.payload.operations[0].progress.suppressed, 2);
    assert.equal(providerCalls.some((call) => call.to === changedContact), false,
      "a changed post-review email address never receives the queued message");
    assert.equal(batchStatus.payload.operations[0].recipients.find((row) => row.memberId === assignmentChangedBeforeNextBatch.memberId)?.reason,
      "assignment_changed_before_dispatch");
    assert.equal(batchStatus.payload.operations[0].state, "completed");
    assert.equal(batchStatus.payload.operations[0].recipients
      .find((row) => row.memberId === acceptedBeforeIneligibility.memberId)?.status, "accepted",
    "removing an already accepted recipient from the team cannot rewrite their historical outcome");
    await run("live", 10, "2099-01");
    assert.equal(batchCalls().length, 12, "replaying a completed batch operation does not duplicate provider sends");

    const mixedRetryMemberIds = Array.from({ length: 25 }, (_, index) =>
      `published-email-mixed-retry-${index}-${suffix}`);
    const mixedRetryCells = Object.fromEntries(mixedRetryMemberIds.map((memberId, index) =>
      [`${positionId}::${index + 40}`, { primaryMemberId: memberId }]));
    const mixedRetryScheduleId = `${scheduleId}-mixed-future-and-immediate`;
    const mixedRetrySchedule = { ...laterSchedule(mixedRetryScheduleId, "Mixed retry timing", mixedRetryCells,
      Object.fromEntries(Object.keys(mixedRetryCells).map((cellKey) => [cellKey, now.toISOString()]))),
      startDate: "2099-03-01", endDate: "2099-03-31",
      occurrences: [{ ...schedule.occurrences[0], serviceDate: "2099-03-07", startsAt: "2099-03-07T15:00:00.000Z" }] };
    const teamBeforeMixedRetry = (await db.collection(COLLECTIONS.teams).doc(teamId).get()).data();
    await db.collection(COLLECTIONS.teams).doc(teamId).update({
      memberIds: [...new Set([...(teamBeforeMixedRetry.memberIds || []), ...mixedRetryMemberIds])],
    });
    await Promise.all([
      db.collection(COLLECTIONS.teamSchedules).doc(mixedRetryScheduleId).set(mixedRetrySchedule),
      ...mixedRetryMemberIds.map((memberId, index) => db.collection(COLLECTIONS.teamRosterMembers).doc(memberId).set({
        memberId, churchId, firstName: `Mixed${index + 1}`, lastName: "Volunteer",
        email: `manual-mixed-retry-${suffix}-${index + 1}@example.com`, archivedAt: null,
      })),
    ]);
    const mixedRetryReview = await reviewManualRoute(mixedRetryScheduleId, mixedRetryMemberIds);
    assert.equal(mixedRetryReview.statusCode, 200, JSON.stringify(mixedRetryReview.payload));
    const mixedRetryQueue = await authorizeManualRoute(mixedRetryScheduleId, mixedRetryReview.payload.reviewToken);
    assert.equal(mixedRetryQueue.statusCode, 200, JSON.stringify(mixedRetryQueue.payload));
    const mixedRetryActionRef = db.collection(COLLECTIONS.teamSchedulingActions)
      .doc(mixedRetryQueue.payload.operation.operationId);
    const mixedRetryAction = (await mixedRetryActionRef.get()).data();
    const futureRetryAt = new Date(now.getTime() + 60 * 60_000).toISOString();
    const activeLeaseAt = new Date(now.getTime() + 2 * 60_000).toISOString();
    const seededOutcomes = mixedRetryAction.recipientScopes.map((scope, index) => ({
      memberId: scope.memberId,
      status: index < 11 ? "waitingToRetry" : index === 11 ? "processing" : "queued",
      nextAttemptAt: index < 11 ? futureRetryAt : "",
      leaseExpiresAt: index === 11 ? activeLeaseAt : "",
      reason: "",
      approvedAssignmentCount: scope.slots.length,
      alreadyCoveredAssignmentCount: 0,
      deliveryAssignmentCount: 0,
      acceptedAssignmentCount: 0,
      suppressedAssignmentCount: 0,
      uncertainAssignmentCount: 0,
    }));
    await mixedRetryActionRef.update({ dueAt: now.toISOString(), nextAttemptAt: now.toISOString(),
      result: { ...(mixedRetryAction.result || {}), recipientOutcomes: seededOutcomes,
        progress: { total: 25, accepted: 0, alreadyCovered: 0, queued: 13, processing: 1,
          waitingToRetry: 11, suppressed: 0, failed: 0, needsReview: 0 } } });
    const mixedRetryEmails = new Set(mixedRetryMemberIds.map((_, index) => `manual-mixed-retry-${suffix}-${index + 1}@example.com`));
    const callsBeforeMixedRetry = providerCalls.length;
    await run("live", 10, "2099-03");
    const firstMixedRetryAction = (await mixedRetryActionRef.get()).data();
    assert.equal(providerCalls.filter((call) => mixedRetryEmails.has(call.to)).length, 12,
      "the run-level email budget processes immediately queued recipients even when earlier recipients wait for retry");
    assert.equal(firstMixedRetryAction.result.progress.queued, 1);
    assert.equal(firstMixedRetryAction.result.progress.waitingToRetry, 11);
    assert.equal(firstMixedRetryAction.result.progress.processing, 1,
      "an active recipient lease remains in progress while unrelated queued recipients are processed");
    assert.equal(firstMixedRetryAction.nextAttemptAt, new Date(now.getTime() + 30_000).toISOString(),
      "remaining immediate work is scheduled before an unrelated future retry or active lease");
    now = new Date(now.getTime() + 31_000);
    await run("live", 10, "2099-03");
    const secondMixedRetryAction = (await mixedRetryActionRef.get()).data();
    assert.equal(providerCalls.filter((call) => mixedRetryEmails.has(call.to)).length, 13,
      "the remaining queued recipient becomes eligible on the next processor invocation");
    assert.equal(secondMixedRetryAction.result.progress.queued, 0);
    assert.equal(secondMixedRetryAction.nextAttemptAt, activeLeaseAt,
      "once immediate work is drained, the active lease expiry is respected ahead of a later retry");
    assert.equal(providerCalls.length, callsBeforeMixedRetry + 13);

    const bulkMemberIds = Array.from({ length: 200 }, (_, index) => `published-email-bulk-${index}-${suffix}`);
    const bulkCells = Object.fromEntries(bulkMemberIds.map((memberId, index) =>
      [`${positionId}::${index + 100}`, { primaryMemberId: memberId }]));
    const bulkTimes = Object.fromEntries(Object.keys(bulkCells).map((cellKey) => [cellKey, now.toISOString()]));
    const bulkScheduleId = `${scheduleId}-durable-bulk-200`;
    const bulkSchedule = { ...laterSchedule(bulkScheduleId, "Durable 200-recipient email", bulkCells, bulkTimes),
      startDate: "2099-02-01", endDate: "2099-02-28",
      occurrences: [{ ...schedule.occurrences[0], serviceDate: "2099-02-07", startsAt: "2099-02-07T15:00:00.000Z" }] };
    const teamBeforeBulk = (await db.collection(COLLECTIONS.teams).doc(teamId).get()).data();
    await db.collection(COLLECTIONS.teams).doc(teamId).update({
      memberIds: [...new Set([...(teamBeforeBulk.memberIds || []), ...bulkMemberIds])],
    });
    await Promise.all([
      db.collection(COLLECTIONS.teamSchedules).doc(bulkScheduleId).set(bulkSchedule),
      ...bulkMemberIds.map((memberId, index) => db.collection(COLLECTIONS.teamRosterMembers).doc(memberId).set({
        memberId, churchId, firstName: `Bulk${index + 1}`, lastName: "Volunteer",
        email: `manual-bulk-${suffix}-${index + 1}@example.com`, archivedAt: null,
      })),
    ]);
    const bulkReview = await reviewManualRoute(bulkScheduleId, bulkMemberIds);
    assert.equal(bulkReview.statusCode, 200, JSON.stringify(bulkReview.payload));
    assert.equal(bulkReview.payload.selectedMemberIds.length, 200,
      "leaders can authorize the full supported audience in one review");
    const bulkQueue = await authorizeManualRoute(bulkScheduleId, bulkReview.payload.reviewToken);
    assert.equal(bulkQueue.statusCode, 200, JSON.stringify(bulkQueue.payload));
    const bulkActionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(bulkQueue.payload.operation.operationId);
    await bulkActionRef.update({ dueAt: now.toISOString() });
    const bulkAddresses = new Set(bulkMemberIds.map((_, index) => `manual-bulk-${suffix}-${index + 1}@example.com`));
    const callsBeforeBulk = providerCalls.length;
    await run("live", 10, "2099-02");
    assert.equal(providerCalls.filter((call) => bulkAddresses.has(call.to)).length, 12,
      "a 200-recipient operation dispatches one bounded 12-recipient batch per processor run");
    const bulkActionResult = (await bulkActionRef.get()).data().result;
    assert.equal(bulkActionResult.recipientRevalidations, 12,
      "only the selected due batch receives full recipient validation");
    assert.ok(bulkActionResult.intentOutcomeReads <= 24,
      `candidate and final intent reads remain bounded for a 200-recipient operation (${bulkActionResult.intentOutcomeReads})`);
    assert.equal(providerCalls.length - callsBeforeBulk, 12);
    const bulkStatus = await emailOperationsRoute(bulkScheduleId);
    assert.equal(bulkStatus.payload.operations[0].progress.total, 200);
    assert.equal(bulkStatus.payload.operations[0].progress.accepted, 12);
    assert.equal(bulkStatus.payload.operations[0].progress.queued, 188);

    const uncertainScheduleId = `${scheduleId}-durable-uncertain`;
    await db.collection(COLLECTIONS.teamSchedules).doc(uncertainScheduleId).set(laterSchedule(
      uncertainScheduleId,
      "Durable uncertain outcome",
      { [`${positionId}::1`]: { primaryMemberId: uncertainId } },
      { [`${positionId}::1`]: now.toISOString() },
    ));
    const uncertainReview = await reviewManualRoute(uncertainScheduleId, [uncertainId]);
    assert.equal(uncertainReview.statusCode, 200, JSON.stringify(uncertainReview.payload));
    const uncertainQueue = await authorizeManualRoute(uncertainScheduleId, uncertainReview.payload.reviewToken);
    assert.equal(uncertainQueue.statusCode, 200, JSON.stringify(uncertainQueue.payload));
    await db.collection(COLLECTIONS.teamSchedulingActions).doc(uncertainQueue.payload.operation.operationId)
      .update({ dueAt: now.toISOString() });
    const callsBeforeUncertainOperation = providerCalls.length;
    await run("live", 10, "2099-01");
    const uncertainStatus = await emailOperationsRoute(uncertainScheduleId);
    assert.equal(uncertainStatus.payload.operations[0].state, "review_required");
    assert.equal(uncertainStatus.payload.operations[0].progress.needsReview, 1,
      "an uncertain provider outcome is held for review rather than automatically resent");
    assert.equal(providerCalls.length, callsBeforeUncertainOperation + 1);
    await run("live", 10, "2099-01");
    assert.equal(providerCalls.length, callsBeforeUncertainOperation + 1,
      "a review-needed outcome cannot produce another automatic provider attempt");
    const uncertainOperationId = uncertainQueue.payload.operation.operationId;
    const uncertainActionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(uncertainOperationId);
    const uncertainAction = (await uncertainActionRef.get()).data();
    const uncertainScope = uncertainAction.recipientScopes[0];
    const uncertainSlot = uncertainScope.slots[0];
    const uncertainCoverageRef = db.collection(COLLECTIONS.notificationDeliveries).doc(uncertainSlot.coverageId);
    await uncertainCoverageRef.set({ acceptedMembers: [uncertainId], acceptedChannels: ["sms"],
      acceptedReceipts: [{ channel: "sms", purpose: "schedule_initial_notification", event: "schedule.assigned",
        recipientId: uncertainId, providerMessageId: "unrelated-sms-acceptance", acceptedAt: now.toISOString() }] }, { merge: true });
    const unresolvedAfterUnrelatedAcceptance = await emailOperationDetailRoute(
      uncertainScheduleId, uncertainOperationId, true);
    assert.equal(unresolvedAfterUnrelatedAcceptance.statusCode, 200, JSON.stringify(unresolvedAfterUnrelatedAcceptance.payload));
    assert.equal(unresolvedAfterUnrelatedAcceptance.payload.operation.progress.needsReview, 1,
      "accepted SMS evidence cannot resolve an uncertain email outcome for the same assignment");
    const overlappingIntentId = `published-email-overlap-accepted-${suffix}`;
    const overlappingIntentRef = db.collection(COLLECTIONS.notificationIntents).doc(overlappingIntentId);
    await overlappingIntentRef.set({ intentId: overlappingIntentId, churchId, teamId,
      scheduleId: uncertainScheduleId, sourceId: uncertainScheduleId, sourceType: "team_schedule",
      recipientId: uncertainId, memberId: uncertainId, channel: "email",
      intentType: "schedule_assignment_email_notification", status: "sending",
      claimToken: `overlap-${suffix}`, createdAt: now.toISOString(), updatedAt: now.toISOString() });
    const overlappingAccepted = await acceptScheduleAssignmentEmail({ db, ref: overlappingIntentRef,
      coverageRows: [{ ref: uncertainCoverageRef, event: "schedule.assigned",
        occurrenceId: uncertainSlot.occurrenceId, cellKey: uncertainSlot.cellKey,
        assignmentGeneration: uncertainSlot.assignmentGeneration,
        assignmentCreatedAt: uncertainSlot.assignmentCreatedAt }],
      recipientId: uncertainId, claimToken: `overlap-${suffix}`,
      providerMessageId: `overlap-accepted-${suffix}`, timestamp: () => now.toISOString() });
    assert.equal(overlappingAccepted, true,
      "the overlapping operation records provider acceptance in the exact assignment coverage row");
    const callsBeforeEvidenceRefresh = providerCalls.length;
    const reconciledOverlap = await emailOperationDetailRoute(uncertainScheduleId, uncertainOperationId, true);
    assert.equal(reconciledOverlap.statusCode, 200, JSON.stringify(reconciledOverlap.payload));
    assert.equal(reconciledOverlap.payload.operation.state, "completed");
    assert.equal(reconciledOverlap.payload.operation.progress.needsReview, 0);
    assert.equal(reconciledOverlap.payload.operation.progress.alreadyCovered, 1,
      "authoritative email acceptance from the overlapping operation resolves the original review state");
    assert.equal(reconciledOverlap.payload.operation.recipients[0].status, "alreadyCovered");
    assert.equal(providerCalls.length, callsBeforeEvidenceRefresh,
      "detailed reconciliation records coverage without authorizing another provider attempt");
    manualProviderEnteredCount = 0;
    manualProviderExpectedCalls = 3;
    const manualProviderEnteredPromise = new Promise((resolve) => { manualProviderEntered = resolve; });
    manualProviderGate = new Promise((resolve) => { releaseManualProvider = resolve; });
    const providerCallsBeforeManual = providerCalls.length;
    const firstManualSendPromise = sendManualRoute(manualSharedScheduleId);
    await Promise.race([manualProviderEnteredPromise, new Promise((resolve) => setTimeout(resolve, 5_000))]);
    assert.ok(manualProviderEnteredCount >= 3,
      "all manual recipients reach the provider gate before the overlapping-send check");
    const overlappingManualSend = await sendManualRoute(manualSharedScheduleId);
    assert.equal(overlappingManualSend.statusCode, 200, JSON.stringify(overlappingManualSend.payload));
    assert.equal(providerCalls.length - providerCallsBeforeManual, 3,
      "manual assignment claims serialize overlapping requests across each member slot");
    await adminMembershipRef.update({ role: "member", "permissions.teams": "view" });
    const revokedOperatorSend = await sendManualRoute(manualSharedScheduleId);
    assert.equal(revokedOperatorSend.statusCode, 403,
      "a second request observes an operator permission change during an in-flight manual send");
    await adminMembershipRef.update({ role: "admin", "permissions.teams": "edit" });
    await db.collection(COLLECTIONS.teamSchedules).doc(manualSharedScheduleId).update({ published: false });
    releaseManualProvider();
    const firstManualSend = await firstManualSendPromise;
    manualProviderGate = null;
    manualProviderEntered = null;
    assert.equal(firstManualSend.statusCode, 200, JSON.stringify(firstManualSend.payload));
    assert.equal(firstManualSend.payload.notified + overlappingManualSend.payload.notified, 3,
      "each roster member and the schedule guest keep a separate personalized message");
    const manualMessages = providerCalls.slice(providerCallsBeforeManual);
    assert.equal(manualMessages.length, 3);
    assert.ok(manualMessages.every((message) => message.to === "manual-shared@example.com"));
    const manualRecipientIds = manualMessages.map((message) => {
      const match = message.textBody.match(/\/schedule-response\/([^\s?]+)/);
      assert.ok(match);
      return Buffer.from(decodeURIComponent(match[1]).split(".")[2], "base64url").toString();
    });
    assert.deepEqual(new Set(manualRecipientIds), new Set([alexId, accountlessId, guestId]));
    const manualIntentQuery = await db.collection(COLLECTIONS.notificationIntents)
      .where("operationId", "==", hashValue(`${churchId}|published_schedule_assignment_email|${manualSharedScheduleId}`)).get();
    const manualIntents = manualIntentQuery.docs.filter((doc) => doc.data().intentType === "schedule_assignment_email_notification");
    assert.equal(manualIntents.length, 3);
    assert.ok(manualIntents.every((doc) => doc.data().status === "sent" && doc.data().deliveryAuthorization.kind === "manual"));
    const manualCoverage = await db.collection(COLLECTIONS.notificationDeliveries)
      .where("subject", "==", manualSharedScheduleId).get();
    assert.equal(manualCoverage.size, 3);
    assert.ok(manualCoverage.docs.every((doc) => doc.data().status === "sent" && doc.data().acceptedMembers?.length === 1));
    await db.collection(COLLECTIONS.teamSchedules).doc(manualSharedScheduleId).update({ published: true });
    const callsBeforeManualRepeat = providerCalls.length;
    const manualRepeat = await sendManualRoute(manualSharedScheduleId);
    assert.equal(manualRepeat.statusCode, 200, JSON.stringify(manualRepeat.payload));
    assert.equal(manualRepeat.payload.alreadyNotified, 3);
    assert.equal(providerCalls.length, callsBeforeManualRepeat,
      "manual delivery remains deduplicated when automation is disabled and after prior acceptance");

    const reassignedScheduleId = `${scheduleId}-reassigned-shared`;
    const reassignedEmail = "reassigned-shared@example.com";
    const reassignedSchedule = { ...schedule, scheduleId: reassignedScheduleId, name: "Reassigned Shared Schedule",
      occurrences: [schedule.occurrences[0]],
      assignments: { first: { [`${positionId}::1`]: { primaryMemberId: alexId } } }, guests: [], responses: {} };
    await Promise.all([
      db.collection(COLLECTIONS.teamSchedules).doc(reassignedScheduleId).set(reassignedSchedule),
      db.collection(COLLECTIONS.teamRosterMembers).doc(alexId).update({ email: reassignedEmail }),
      db.collection(COLLECTIONS.teamRosterMembers).doc(samId).update({ email: reassignedEmail }),
    ]);
    const beforeAcceptedHolderSend = providerCalls.length;
    const acceptedHolderSend = await sendManualRoute(reassignedScheduleId);
    assert.equal(acceptedHolderSend.statusCode, 200, JSON.stringify(acceptedHolderSend.payload));
    assert.equal(providerCalls.length, beforeAcceptedHolderSend + 1,
      "the original holder receives a provider-accepted assignment email");
    const reassignedDeliveryRows = await db.collection(COLLECTIONS.notificationDeliveries)
      .where("subject", "==", reassignedScheduleId).get();
    assert.equal(reassignedDeliveryRows.size, 1);
    const reassignedDeliveryRef = reassignedDeliveryRows.docs[0].ref;
    assert.equal(isScheduleAssignmentCoverageAccepted(reassignedDeliveryRows.docs[0].data(), alexId), true);

    await db.collection(COLLECTIONS.teamSchedules).doc(reassignedScheduleId).update({
      assignments: { first: { [`${positionId}::1`]: { primaryMemberId: samId } } },
    });
    uncertainManualEmails.add(reassignedEmail);
    const beforeNewHolderSend = providerCalls.length;
    const uncertainNewHolderSend = await sendManualRoute(reassignedScheduleId);
    assert.equal(uncertainNewHolderSend.statusCode, 200, JSON.stringify(uncertainNewHolderSend.payload));
    assert.equal(providerCalls.length, beforeNewHolderSend + 1,
      "a reassigned holder sharing the same email gets a distinct, legitimate dispatch attempt");
    const reassignedOperationId = hashValue(`${churchId}|published_schedule_assignment_email|${reassignedScheduleId}`);
    const uncertainHolderIntent = (await db.collection(COLLECTIONS.notificationIntents)
      .where("operationId", "==", reassignedOperationId).get())
      .docs.find((doc) => doc.data().recipientId === samId);
    assert.equal(uncertainHolderIntent.data().status, "unknown");
    const deliveryAfterUncertainHolder = (await reassignedDeliveryRef.get()).data();
    assert.equal(deliveryAfterUncertainHolder.status, "unknown");
    assert.ok(deliveryAfterUncertainHolder.acceptedMembers.includes(alexId),
      "the new holder's uncertain outcome leaves the original holder's acceptance durable");
    assert.equal(isScheduleAssignmentCoverageAccepted(deliveryAfterUncertainHolder, alexId), true);
    assert.equal(isScheduleAssignmentCoverageAccepted(deliveryAfterUncertainHolder, samId), false);

    await db.collection(COLLECTIONS.teamSchedules).doc(reassignedScheduleId).update({
      assignments: { first: { [`${positionId}::1`]: { primaryMemberId: alexId } } },
    });
    const beforeOriginalHolderRepeat = providerCalls.length;
    await sendManualRoute(reassignedScheduleId);
    assert.equal(providerCalls.length, beforeOriginalHolderRepeat,
      "restoring the original holder does not send a duplicate after a different holder's uncertain attempt");

    await db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(settingsId).update({
      automaticPublishedScheduleNotificationsEnabled: originalSettings.automaticPublishedScheduleNotificationsEnabled,
    });
    await db.collection(COLLECTIONS.teamRosterMembers).doc(alexId).update({ email: "alex@example.com" });
    await db.collection(COLLECTIONS.teamRosterMembers).doc(accountlessId).update({ email: "accountless@example.com" });

    const manualAutomaticScheduleId = `${scheduleId}-manual-automatic`;
    const manualAutomaticSchedule = { ...schedule, scheduleId: manualAutomaticScheduleId, name: "Manual And Automatic",
      occurrences: [schedule.occurrences[0]], assignments: { first: {
        [`${positionId}::1`]: { primaryMemberId: alexId },
      } }, guests: [], responses: {} };
    const manualAutomaticAction = makePublishedAction(manualAutomaticSchedule);
    await Promise.all([
      db.collection(COLLECTIONS.teamSchedules).doc(manualAutomaticScheduleId).set(manualAutomaticSchedule),
      db.collection(COLLECTIONS.teamSchedulingActions).doc(manualAutomaticAction.actionId).set(manualAutomaticAction),
    ]);
    await run("execute");
    manualProviderEnteredCount = 0;
    manualProviderExpectedCalls = 1;
    const concurrentProviderEnteredPromise = new Promise((resolve) => { manualProviderEntered = resolve; });
    manualProviderGate = new Promise((resolve) => { releaseConcurrentProvider = resolve; });
    const providerCallsBeforeConcurrent = providerCalls.length;
    const manualConcurrentPromise = sendManualRoute(manualAutomaticScheduleId);
    await concurrentProviderEnteredPromise;
    await run("live");
    assert.equal(providerCalls.length, providerCallsBeforeConcurrent + 1,
      "automatic processing cannot dispatch while the manual action fence is held");
    releaseConcurrentProvider();
    const manualConcurrentResult = await manualConcurrentPromise;
    manualProviderGate = null;
    manualProviderEntered = null;
    assert.equal(manualConcurrentResult.statusCode, 200, JSON.stringify(manualConcurrentResult.payload));
    await run("live");
    assert.equal(providerCalls.length, providerCallsBeforeConcurrent + 1,
      "the automatic pass reconciles the manual provider receipt and accepted assignment coverage");
    const completedActionManualRepeat = await sendManualRoute(manualAutomaticScheduleId);
    assert.equal(completedActionManualRepeat.statusCode, 200);
    assert.equal(completedActionManualRepeat.payload.alreadyNotified, 1);
    assert.equal(providerCalls.length, providerCallsBeforeConcurrent + 1,
      "manual delivery stays deduplicated after the automatic action completes");

    const expiredScheduleId = `${scheduleId}-expired-ineligible`;
    const expiredServiceStart = new Date(Date.now() + 60 * 60_000);
    const expiredServiceDate = expiredServiceStart.toISOString().slice(0, 10);
    const expiredSchedule = { ...schedule, scheduleId: expiredScheduleId, startDate: expiredServiceDate,
      endDate: expiredServiceDate, occurrences: [{ ...schedule.occurrences[0], serviceDate: expiredServiceDate,
        startsAt: expiredServiceStart.toISOString() }],
      assignments: { first: { [`${positionId}::2`]: { primaryMemberId: accountlessId } } }, guests: [], responses: {} };
    const expiredAction = makePublishedAction(expiredSchedule);
    await Promise.all([
      db.collection(COLLECTIONS.teamSchedules).doc(expiredScheduleId).set(expiredSchedule),
      db.collection(COLLECTIONS.teamSchedulingActions).doc(expiredAction.actionId).set(expiredAction),
    ]);
    await run("execute");
    const expiredIntentQuery = await db.collection(COLLECTIONS.notificationIntents)
      .where("operationId", "==", expiredAction.actionId).get();
    assert.equal(expiredIntentQuery.size, 1);
    const expiredIntentDoc = expiredIntentQuery.docs[0];
    const expiredIntentRef = db.collection(COLLECTIONS.notificationIntents).doc(expiredIntentDoc.id);
    const originalClaimToken = `interrupted-${suffix}`;
    const expiredIntentAt = new Date(now.getTime() - 60_000).toISOString();
    const expiredCoverageRefs = expiredIntentDoc.data().assignmentCoverage.map((slot) =>
      db.collection(COLLECTIONS.notificationDeliveries).doc(slot.id));
    await expiredIntentRef.update({ status: "sending", claimToken: originalClaimToken,
      sendLeaseExpiresAt: expiredIntentAt, failureClassification: null });
    await Promise.all(expiredCoverageRefs.map((ref) => ref.set({ status: "sending", claimToken: originalClaimToken,
        sendLeaseExpiresAt: expiredIntentAt }, { merge: true })));
    await Promise.all([
      db.collection(COLLECTIONS.teamRosterMembers).doc(accountlessId).update({ archivedAt: now.toISOString() }),
      db.collection(COLLECTIONS.teamSchedules).doc(expiredScheduleId).update({ published: false }),
      db.collection(COLLECTIONS.teamSchedulingActions).doc(expiredAction.actionId).update({ state: "claimed",
        claimToken: `expired-action-${suffix}`, claimOwner: "interrupted-run", claimExpiresAt: expiredIntentAt }),
    ]);
    const callsBeforeExpiredRecovery = providerCalls.length;
    const expiredRecovery = await run("live");
    assert.ok(expiredRecovery.summary.reviewRequired >= 1);
    assert.equal(providerCalls.length, callsBeforeExpiredRecovery);
    assert.equal((await expiredIntentRef.get()).data().status, "unknown",
      "an expired send is recovered before recipient eligibility and publication reconciliation");
    assert.equal((await expiredCoverageRefs[0].get()).data().status, "unknown");
    assert.equal((await db.collection(COLLECTIONS.teamSchedulingActions).doc(expiredAction.actionId).get()).data().state,
      "review_required", "unpublication does not hide an unresolved provider outcome");
    const expiredCoverageSnapshots = await Promise.all(expiredCoverageRefs.map((ref) => ref.get()));
    const acceptedLateReceipt = await acceptScheduleAssignmentEmail({ db, ref: expiredIntentRef,
      coverageRows: expiredIntentDoc.data().assignmentCoverage.map((slot, index) => ({ ...slot,
        ref: expiredCoverageRefs[index], deliveryKey: expiredCoverageSnapshots[index].data().deliveryKey,
      })), recipientId: accountlessId, claimToken: originalClaimToken,
      providerMessageId: "late-provider-acceptance", timestamp: () => now.toISOString() });
    assert.equal(acceptedLateReceipt, true);
    assert.equal((await expiredIntentRef.get()).data().status, "sent");
    assert.equal((await expiredCoverageRefs[0].get()).data().status, "sent");
    await db.collection(COLLECTIONS.teamRosterMembers).doc(accountlessId).update({ archivedAt: null });

    const manualUncertainScheduleId = `${scheduleId}-manual-uncertain`;
    const manualUncertainSchedule = { ...schedule, scheduleId: manualUncertainScheduleId,
      occurrences: [schedule.occurrences[0]],
      assignments: { first: { [`${positionId}::7`]: { primaryMemberId: uncertainId } } }, guests: [], responses: {} };
    await db.collection(COLLECTIONS.teamSchedules).doc(manualUncertainScheduleId).set(manualUncertainSchedule);
    const callsBeforeManualUncertain = providerCalls.length;
    const uncertainManualFirst = await sendManualRoute(manualUncertainScheduleId);
    assert.equal(uncertainManualFirst.statusCode, 200, JSON.stringify(uncertainManualFirst.payload));
    assert.equal(uncertainManualFirst.payload.reviewRequiredCount, 1);
    const uncertainManualSecond = await sendManualRoute(manualUncertainScheduleId);
    assert.equal(uncertainManualSecond.statusCode, 200, JSON.stringify(uncertainManualSecond.payload));
    assert.equal(uncertainManualSecond.payload.reviewRequiredCount, 1);
    assert.equal(providerCalls.length, callsBeforeManualUncertain + 1,
      "an uncertain manual outcome remains visible and an ordinary repeated Send does not resend it");
    const manualUncertainIntent = (await db.collection(COLLECTIONS.notificationIntents)
      .where("operationId", "==", hashValue(`${churchId}|published_schedule_assignment_email|${manualUncertainScheduleId}`)).get())
      .docs.find((doc) => doc.data().intentType === "schedule_assignment_email_notification");
    assert.equal(manualUncertainIntent.data().status, "unknown");

    const expiredManualActionId = `${actionId}-expired-manual-${suffix}`;
    const expiredManualIntentId = `${expiredManualActionId}-intent`;
    const expiredManualCoverageId = `${expiredManualActionId}-coverage`;
    const expiredManualAction = { ...expiredAction, actionId: expiredManualActionId, state: "claimed",
      enabled: true, claimToken: `manual-claim-${suffix}`, claimExpiresAt: expiredIntentAt,
      manualDeliveryInProgress: { claimToken: `manual-claim-${suffix}`, startedAt: expiredIntentAt, claimExpiresAt: expiredIntentAt } };
    const expiredManualIntent = { churchId, teamId, scheduleId: expiredScheduleId, operationId: expiredManualActionId,
      intentType: "schedule_assignment_email_notification", channel: "email", recipientId: accountlessId,
      status: "sending", claimToken: `manual-send-${suffix}`, sendLeaseExpiresAt: expiredIntentAt,
      assignmentCoverage: [{ id: expiredManualCoverageId, occurrenceId: "first", cellKey: `${positionId}::2` }] };
    await Promise.all([
      db.collection(COLLECTIONS.teamSchedulingActions).doc(expiredManualActionId).set(expiredManualAction),
      db.collection(COLLECTIONS.notificationIntents).doc(expiredManualIntentId).set(expiredManualIntent),
      db.collection(COLLECTIONS.notificationDeliveries).doc(expiredManualCoverageId).set({
        churchId, deliveryKey: "expired-manual-coverage", status: "sending",
        claimToken: expiredManualIntent.claimToken, sendLeaseExpiresAt: expiredIntentAt,
      }),
    ]);
    const expiredManualIntentRef = db.collection(COLLECTIONS.notificationIntents).doc(expiredManualIntentId);
    const expiredManualCoverageRows = [{ id: expiredManualCoverageId,
      ref: db.collection(COLLECTIONS.notificationDeliveries).doc(expiredManualCoverageId),
      deliveryKey: "expired-manual-coverage", occurrenceId: "first", cellKey: `${positionId}::2` }];
    assert.equal(await confirmScheduleAssignmentEmailDispatch({ db, ref: expiredManualIntentRef,
      coverageRows: expiredManualCoverageRows, claimToken: expiredManualIntent.claimToken,
      now: () => new Date(now) }), false,
    "a paused manual worker cannot dispatch after its intent and slot leases expire without an action claim");
    assert.equal((await expiredManualIntentRef.get()).data().providerDispatchClaimedAt, undefined);
    const callsBeforeManualLeaseRecovery = providerCalls.length;
    await run("live");
    assert.equal((await db.collection(COLLECTIONS.teamSchedulingActions).doc(expiredManualActionId).get()).data().state,
      "review_required");
    assert.equal((await db.collection(COLLECTIONS.notificationIntents).doc(expiredManualIntentId).get()).data().status,
      "unknown");
    assert.equal((await db.collection(COLLECTIONS.notificationDeliveries).doc(expiredManualCoverageId).get()).data().status,
      "unknown");
    assert.equal(providerCalls.length, callsBeforeManualLeaseRecovery,
      "an expired manual fence parks its durable delivery claim without provider retry");

    const pastFutureScheduleId = `${scheduleId}-past-and-future`;
    const upcomingServiceStart = new Date(Date.now() + 60 * 60_000);
    const upcomingServiceDate = upcomingServiceStart.toISOString().slice(0, 10);
    const pastFutureSchedule = { ...schedule, scheduleId: pastFutureScheduleId,
      startDate: upcomingServiceDate, endDate: upcomingServiceDate,
      occurrences: [
        { ...schedule.occurrences[0], occurrenceId: "past", name: "Past Rehearsal", startsAt: "2026-11-20T15:00:00.000Z" },
        { ...schedule.occurrences[0], serviceDate: upcomingServiceDate, startsAt: upcomingServiceStart.toISOString() },
      ], assignments: { past: { [`${positionId}::1`]: { primaryMemberId: alexId } },
        first: { [`${positionId}::1`]: { primaryMemberId: alexId } } }, guests: [], responses: {} };
    const pastFutureAction = makePublishedAction(pastFutureSchedule);
    await Promise.all([
      db.collection(COLLECTIONS.teamSchedules).doc(pastFutureScheduleId).set(pastFutureSchedule),
      db.collection(COLLECTIONS.teamSchedulingActions).doc(pastFutureAction.actionId).set(pastFutureAction),
    ]);
    await run("execute");
    const callsBeforePastFuture = providerCalls.length;
    await run("live");
    assert.equal(providerCalls.length, callsBeforePastFuture + 1);
    const upcomingOnlyEmail = providerCalls.at(-1);
    assert.match(upcomingOnlyEmail.textBody, /Sunday Gathering/);
    assert.doesNotMatch(upcomingOnlyEmail.textBody, /Past Rehearsal/,
      "past services are excluded while future assignments remain eligible");

    const allPastScheduleId = `${scheduleId}-all-past`;
    const allPastSchedule = { ...schedule, scheduleId: allPastScheduleId,
      occurrences: [{ ...schedule.occurrences[0], occurrenceId: "past-only", name: "Old Service",
        startsAt: "2026-11-20T15:00:00.000Z" }],
      assignments: { "past-only": { [`${positionId}::2`]: { primaryMemberId: accountlessId } } }, guests: [], responses: {} };
    const allPastAction = makePublishedAction(allPastSchedule);
    await Promise.all([
      db.collection(COLLECTIONS.teamSchedules).doc(allPastScheduleId).set(allPastSchedule),
      db.collection(COLLECTIONS.teamSchedulingActions).doc(allPastAction.actionId).set(allPastAction),
    ]);
    await run("execute");
    const callsBeforeAllPast = providerCalls.length;
    await run("live");
    assert.equal(providerCalls.length, callsBeforeAllPast);
    const allPastIntent = (await db.collection(COLLECTIONS.notificationIntents)
      .where("operationId", "==", allPastAction.actionId).get()).docs[0].data();
    assert.equal(allPastIntent.status, "suppressed");
    assert.equal(allPastIntent.suppressionReason, "no_upcoming_assignments");

    const noTimeScheduleId = `${scheduleId}-missing-service-time`;
    const noTimeSchedule = { ...schedule, scheduleId: noTimeScheduleId,
      occurrences: [{ ...schedule.occurrences[0], occurrenceId: "undated", startsAt: "not-an-instant" }],
      assignments: { undated: { [`${positionId}::1`]: { primaryMemberId: alexId } } }, guests: [], responses: {} };
    const noTimeAction = makePublishedAction(noTimeSchedule);
    await Promise.all([
      db.collection(COLLECTIONS.teamSchedules).doc(noTimeScheduleId).set(noTimeSchedule),
      db.collection(COLLECTIONS.teamSchedulingActions).doc(noTimeAction.actionId).set(noTimeAction),
    ]);
    await run("execute");
    const callsBeforeMissingTime = providerCalls.length;
    await run("live");
    assert.equal(providerCalls.length, callsBeforeMissingTime);
    const noTimeIntent = (await db.collection(COLLECTIONS.notificationIntents)
      .where("operationId", "==", noTimeAction.actionId).get()).docs[0].data();
    assert.equal(noTimeIntent.status, "suppressed");
    assert.equal(noTimeIntent.suppressionReason, "service_time_unavailable");

    const delayedScheduleId = `${scheduleId}-delayed-past`;
    const serviceStartsAt = new Date(now.getTime() + 60_000).toISOString();
    const delayedSchedule = { ...schedule, scheduleId: delayedScheduleId,
      occurrences: [{ ...schedule.occurrences[0], occurrenceId: "delayed", startsAt: serviceStartsAt }],
      assignments: { delayed: { [`${positionId}::1`]: { primaryMemberId: alexId } } }, guests: [], responses: {} };
    const delayedAction = makePublishedAction(delayedSchedule);
    await Promise.all([
      db.collection(COLLECTIONS.teamSchedules).doc(delayedScheduleId).set(delayedSchedule),
      db.collection(COLLECTIONS.teamSchedulingActions).doc(delayedAction.actionId).set(delayedAction),
    ]);
    await run("execute");
    now = new Date(Date.parse(serviceStartsAt) + 1_000);
    const callsBeforeDelayed = providerCalls.length;
    await run("live");
    assert.equal(providerCalls.length, callsBeforeDelayed,
      "a delayed live invocation does not send after the service starts");
    const delayedIntent = (await db.collection(COLLECTIONS.notificationIntents)
      .where("operationId", "==", delayedAction.actionId).get()).docs[0].data();
    assert.equal(delayedIntent.status, "suppressed");
    assert.equal(delayedIntent.suppressionReason, "no_upcoming_assignments");

    now = new Date(Date.parse(serviceStartsAt) + 60_000);
    const limitScheduleId = `${scheduleId}-slot-limit`;
    const tooManySlots = Object.fromEntries(Array.from({ length: 401 }, (_, index) =>
      [`${positionId}::${index}`, { primaryMemberId: alexId }]));
    const limitSchedule = { ...schedule, scheduleId: limitScheduleId, occurrences: [schedule.occurrences[0]],
      assignments: { first: tooManySlots }, guests: [], responses: {} };
    const limitAction = makePublishedAction(limitSchedule);
    await Promise.all([
      db.collection(COLLECTIONS.teamSchedules).doc(limitScheduleId).set(limitSchedule),
      db.collection(COLLECTIONS.teamSchedulingActions).doc(limitAction.actionId).set(limitAction),
    ]);
    await run("execute");
    const limitIntents = await db.collection(COLLECTIONS.notificationIntents)
      .where("operationId", "==", limitAction.actionId).get();
    assert.equal(limitIntents.size, 0,
      "the actual 401 assignment cells exceed the limit even though they share one position ID");
    const limitResponse = await sendManualRoute(limitScheduleId);
    assert.equal(limitResponse.statusCode, 409,
      "manual sending returns an actionable conflict before creating delivery work for an oversized schedule");
  } finally {
    setAuthReadObserverForServerTests(null);
    releaseManualProvider?.();
    releaseConcurrentProvider?.();
    manualProviderGate = null;
    manualProviderEntered = null;
    setSendEmailForServerTests(null);
    await Promise.all([preferenceUserId, adminUserId, retryChangeUserId]
      .map((userId) => db.collection(COLLECTIONS.users).doc(userId).delete()));
    await Promise.all(collectionNames.map((collection) => deleteChurchRows(db, collection, churchId)));
    for (const [key, value] of previousTwilioTestEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
