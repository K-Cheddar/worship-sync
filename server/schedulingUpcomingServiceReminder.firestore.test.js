process.env.FIREBASE_PROJECT_ID = "";
process.env.FIREBASE_CLIENT_EMAIL = "";
process.env.FIREBASE_PRIVATE_KEY = "";

import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { resolveOccurrenceIdentity } from "../shared/teamScheduleOccurrences.ts";
import { renderScheduleAssignmentEmail } from "../email-templates/renderEmail.tsx";
import { createSchedulingAutomationProcessor } from "./schedulingAutomationProcessor.js";
import { createSchedulingUpcomingServiceReminderOperation } from "./schedulingUpcomingServiceReminder.js";
import { scheduleAssignmentCoverageRows } from "./scheduleAssignmentEmailDelivery.js";
import { primaryAssignmentCreatedAtForChange } from "./schedulingAssignmentTiming.js";
import { schedulingSettingsIdFor } from "./schedulingCycles.js";

const enabled = (process.env.WORSHIPSYNC_SERVER_TEST_MODE === "emulator" && Boolean(process.env.FIRESTORE_EMULATOR_HOST));
const COLLECTIONS = {
  churches: "churches", teams: "teams", teamSchedules: "teamSchedules", teamPositions: "teamPositions",
  teamRosterMembers: "teamRosterMembers", memberships: "memberships", users: "users",
  notificationIntents: "notificationIntents", notificationDeliveries: "notificationDeliveries",
  teamSchedulingAutomationSettings: "teamSchedulingAutomationSettings", teamSchedulingActions: "teamSchedulingActions",
  teamSchedulingCycles: "teamSchedulingCycles", teamSchedulingProcessorState: "teamSchedulingProcessorState",
};
const hashValue = (value) => createHash("sha256").update(String(value)).digest("hex");
const nowForProcessor = () => new Date("2026-12-01T16:00:00.000Z");
const dueNow = () => new Date("2026-12-05T15:00:00.000Z");
const activatedAt = "2026-11-20T14:00:00.000Z";
const automationActivatedAt = "2026-11-01T13:00:00.000Z";
const emailActivatedAt = "2026-11-15T14:00:00.000Z";

test("primary assignment creation timestamps retain unchanged cells and timestamp new or reassigned holders", () => {
  const created = "2026-11-25T15:00:00.000Z";
  const changed = "2026-12-01T15:00:00.000Z";
  const result = primaryAssignmentCreatedAtForChange({
    previousAssignments: { sunday: { "sound::sunday": "member-a", "slides::sunday": "member-b", "camera::sunday": "member-c" } },
    assignments: { sunday: { "sound::sunday": "member-d", "slides::sunday": "member-b", "new::sunday": "member-a" } },
    previousCreatedAt: { sunday: { "sound::sunday": created, "slides::sunday": created,
      "camera::sunday": created, "legacy::sunday": undefined } },
    changedAt: changed,
  });
  assert.deepEqual(result, { sunday: { "sound::sunday": changed, "slides::sunday": created, "new::sunday": changed } });
  assert.deepEqual(primaryAssignmentCreatedAtForChange({ assignments: { sunday: { "sound::sunday": "member-a" } },
    changedAt: created, initializeMissing: true }), { sunday: { "sound::sunday": created } });
  assert.deepEqual(primaryAssignmentCreatedAtForChange({
    previousAssignments: { sunday: { "sound::sunday": "member-a" } },
    assignments: { sunday: { "sound::sunday": "member-a" } }, changedAt: changed,
  }), {}, "legacy assignments without metadata remain unknown instead of using a schedule edit time");
});

test("assignment delivery identities include purpose event and assignment generation", () => {
  const db = { collection: () => ({ doc: (id) => ({ id }) }) };
  const slot = { occurrenceId: "sunday", logicalOccurrenceId: "sunday", cellKey: "sound::0", positionId: "sound" };
  const schedule = { primaryAssignmentCreatedAt: { sunday: { "sound::0": "2026-11-25T15:00:00.000Z" } } };
  const email = scheduleAssignmentCoverageRows({ churchId: "church", scheduleId: "schedule", memberId: "member",
    recipientEmail: "member@example.test", slots: [slot], schedule, hashValue, collections: COLLECTIONS, db })[0];
  const followUpSms = scheduleAssignmentCoverageRows({ churchId: "church", scheduleId: "schedule", memberId: "member",
    recipientEmail: "member", coverageRecipient: "member", slots: [slot], schedule, hashValue,
    collections: COLLECTIONS, db, event: "schedule.assignment_confirmation_follow_up.sms" })[0];
  const reminderSms = scheduleAssignmentCoverageRows({ churchId: "church", scheduleId: "schedule", memberId: "member",
    recipientEmail: "member", coverageRecipient: "member", slots: [slot], schedule, hashValue,
    collections: COLLECTIONS, db, event: "schedule.upcoming_service_reminder.sms" })[0];
  const recreatedSchedule = { primaryAssignmentCreatedAt: { sunday: { "sound::0": "2026-12-01T15:00:00.000Z" } } };
  const recreated = scheduleAssignmentCoverageRows({ churchId: "church", scheduleId: "schedule", memberId: "member",
    recipientEmail: "member@example.test", slots: [slot], schedule: recreatedSchedule, hashValue,
    collections: COLLECTIONS, db })[0];
  assert.match(email.deliveryKey, /schedule\.assigned/);
  assert.match(followUpSms.deliveryKey, /schedule\.assignment_confirmation_follow_up\.sms/);
  assert.match(reminderSms.deliveryKey, /schedule\.upcoming_service_reminder\.sms/);
  assert.notEqual(followUpSms.id, reminderSms.id);
  assert.notEqual(email.id, recreated.id, "the same holder and cell gets a new identity after removal and recreation");
  assert.equal(email.assignmentGeneration, hashValue(JSON.stringify(["member", schedule.primaryAssignmentCreatedAt.sunday["sound::0"]])));
});

const createFixture = async (suffix, { startsAt = "2026-12-12T14:00:00.000Z", assignments, responses, occurrence, occurrences } = {}) => {
  const app = initializeApp({ projectId: "demo-worshipsync" }, `upcoming-reminder-${suffix}`);
  const db = getFirestore(app);
  const churchId = `reminder-church-${suffix}`;
  const teamId = `reminder-team-${suffix}`;
  const scheduleId = `reminder-schedule-${suffix}`;
  const memberId = `reminder-member-${suffix}`;
  const settingsId = schedulingSettingsIdFor({ churchId });
  const overrideId = schedulingSettingsIdFor({ churchId, teamId });
  const event = occurrence || occurrences?.[0] || { occurrenceId: `service-${suffix}`, serviceId: "worship-service", serviceIds: ["worship-service"],
    serviceDate: "2026-12-12", startsAt, name: "Sunday Worship" };
  const occurrenceId = event.occurrenceId;
  const scheduleOccurrences = occurrences || [event];
  const normalizedAssignments = assignments || { [occurrenceId]: { "sound::saturday": memberId } };
  const normalizedResponses = responses || {};
  const publishedAt = "2026-11-25T15:00:00.000Z";
  const defaults = {
    churchId, teamId: null, scopeType: "church_defaults", settings: {
      frequency: "monthly", preparationDay: 24, availabilityRequestLeadDays: 14,
      followUpAfterDays: 3, assignmentConfirmationFollowUpAfterDays: 3,
      upcomingServiceReminderAfterDays: 7, leaderSummaryAfterDays: 3,
      availabilityResponseLeadDays: 3, localExecutionTime: "09:00", publicationPolicy: "manual",
    },
    availabilityAutomationEnabled: true, availabilityAutomationActivatedAt: automationActivatedAt,
    availabilityEmailDeliveryEnabled: true, availabilityEmailDeliveryActivatedAt: emailActivatedAt,
    automaticUpcomingServiceRemindersEnabled: true, automaticUpcomingServiceRemindersActivatedAt: activatedAt,
    revision: 2, createdAt: "2026-11-20T14:00:00.000Z", updatedAt: "2026-11-20T14:00:00.000Z",
    upcomingServiceReminderTimingUpdatedAt: "2026-11-20T14:00:00.000Z",
  };
  const primaryAssignmentCreatedAt = Object.fromEntries(Object.entries(normalizedAssignments).map(([id, cells]) =>
    [id, Object.fromEntries(Object.keys(cells || {}).map((cellKey) => [cellKey, publishedAt]))]));
  await Promise.all([
    db.collection(COLLECTIONS.churches).doc(churchId).set({ churchId, name: "Grace Church", status: "active",
      serviceTimeZone: "America/New_York", serviceTimeZoneRevision: "legacy", createdAt: "2026-11-01T13:00:00.000Z" }),
    db.collection(COLLECTIONS.teams).doc(teamId).set({ teamId, churchId, name: "Media", memberIds: [memberId] }),
    db.collection(COLLECTIONS.teamRosterMembers).doc(memberId).set({ memberId, churchId, firstName: "Alex",
      email: "alex@example.test", status: "active" }),
    db.collection(COLLECTIONS.teamPositions).doc("sound").set({ positionId: "sound", churchId, teamId, name: "Sound" }),
    db.collection(COLLECTIONS.teamPositions).doc("slides").set({ positionId: "slides", churchId, teamId, name: "Slides" }),
    db.collection(COLLECTIONS.teamSchedules).doc(scheduleId).set({ scheduleId, churchId, teamId,
      startDate: event.serviceDate || "2026-12-12", endDate: event.serviceDate || "2026-12-12",
      published: true, publishedAt, updatedAt: "2026-11-25T15:00:00.000Z", occurrences: scheduleOccurrences,
      assignments: normalizedAssignments, primaryAssignmentCreatedAt, responses: normalizedResponses }),
    db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(settingsId).set(defaults),
    db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(overrideId).set({ churchId, teamId,
      scopeType: "team_override", mode: "disabled", automaticUpcomingServiceRemindersMode: "inherit",
      createdAt: "2026-11-20T14:00:00.000Z", updatedAt: "2026-11-20T14:00:00.000Z",
      upcomingServiceReminderTimingUpdatedAt: "2026-11-20T14:00:00.000Z" }),
  ]);
  const cleanup = async () => {
    for (const collection of Object.values(COLLECTIONS)) {
      const rows = await db.collection(collection).where("churchId", "==", churchId).get().catch(() => ({ docs: [] }));
      await Promise.all(rows.docs.map((doc) => doc.ref.delete()));
    }
    await db.collection(COLLECTIONS.teamSchedules).doc(scheduleId).delete().catch(() => {});
    await db.collection(COLLECTIONS.teamRosterMembers).doc(memberId).delete().catch(() => {});
    await db.collection(COLLECTIONS.teamPositions).doc("sound").delete().catch(() => {});
    await db.collection(COLLECTIONS.teamPositions).doc("slides").delete().catch(() => {});
    await db.collection(COLLECTIONS.teams).doc(teamId).delete().catch(() => {});
    await db.collection(COLLECTIONS.churches).doc(churchId).delete().catch(() => {});
    await db.terminate();
    await deleteApp(app);
  };
  return { app, db, churchId, teamId, scheduleId, memberId, settingsId, overrideId, publishedAt, event, defaults, cleanup };
};

const createReminderAction = async (fixture, { cellKeys = ["sound::saturday"], initialCoverageByCell = {},
  followUpCoverageByCell = {}, recipientId = fixture.memberId, claimAt = dueNow(),
  dueAt = "2026-12-05T14:00:00.000Z" } = {}) => {
  const logical = resolveOccurrenceIdentity(fixture.event, "America/New_York");
  const actionId = `reminder-action-${randomUUID()}`;
  const action = {
    actionId, churchId: fixture.churchId, teamId: fixture.teamId, cycleId: "", periodId: "2026-12",
    actionType: "upcoming_service_reminder", scheduleId: fixture.scheduleId, recipientId,
    logicalOccurrenceId: logical.logicalOccurrenceId, occurrenceId: fixture.event.occurrenceId,
    serviceIds: logical.serviceIds, groupId: logical.groupId || null, serviceDate: logical.serviceDate,
    serviceStartAt: fixture.event.startsAt, serviceTimeZone: "America/New_York", dueAt,
    leadDays: 7, publicationAt: fixture.publishedAt,
    reminderActivationBoundaryAt: activatedAt, automationActivationBoundaryAt: automationActivatedAt,
    emailActivationBoundaryAt: emailActivatedAt, teamReminderMode: "inherit", teamActivationBoundaryAt: activatedAt,
    activationBoundaryAt: activatedAt, authorizedCellKeys: cellKeys, initialCoverageByCell,
    followUpCoverageByCell, state: "claimed", enabled: true, claimToken: "action-claim-token",
    claimedAt: claimAt.toISOString(), claimExpiresAt: new Date(claimAt.getTime() + 5 * 60_000).toISOString(),
    attemptCount: 1,
  };
  await fixture.db.collection(COLLECTIONS.teamSchedulingActions).doc(actionId).set(action);
  return action;
};

const authorizeReminderSms = async (fixture, action, channel = "sms") => {
  const settingsRef = fixture.db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(fixture.settingsId);
  await settingsRef.set({ automaticSmsDeliveryEnabled: true,
    automaticSmsDeliveryActivatedAt: activatedAt, automaticSmsDeliveryAuthorizedAt: activatedAt,
    automaticSmsDeliveryAuthorizedBy: "sms-admin", automaticSmsDeliveryAuthorizationRevision: 1,
    upcomingServiceReminderNotificationChannel: channel, upcomingServiceReminderNotificationChannelRevision: 1,
  }, { merge: true });
  const nextAction = { ...action, selectedChannels: { email: channel === "both", sms: true },
    automaticSmsActivationBoundaryAt: activatedAt, channelSettingsRevision: 1, teamChannelSettingsRevision: 0 };
  await fixture.db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId).set({
    selectedChannels: nextAction.selectedChannels, automaticSmsActivationBoundaryAt: activatedAt,
    channelSettingsRevision: 1, teamChannelSettingsRevision: 0,
  }, { merge: true });
  return nextAction;
};

const seedRelatedSmsAcceptance = async (fixture, { purpose, acceptedAt,
  assignmentCreatedAtOverride, assignmentGenerationOverride } = {}) => {
  const initial = purpose === "initial";
  const intentType = initial ? "schedule_initial_notification" : "assignment_confirmation_follow_up";
  const event = initial ? "schedule.assigned" : "schedule.assignment_confirmation_follow_up.sms";
  const cellKey = "sound::saturday";
  const schedule = (await fixture.db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleId).get()).data();
  const currentCreatedAt = String(schedule.primaryAssignmentCreatedAt?.[fixture.event.occurrenceId]?.[cellKey] || "");
  const assignmentCreatedAt = assignmentCreatedAtOverride ?? currentCreatedAt;
  const assignmentGeneration = assignmentGenerationOverride ?? (assignmentCreatedAt
    ? hashValue(JSON.stringify([fixture.memberId, assignmentCreatedAt])) : "");
  const row = scheduleAssignmentCoverageRows({ churchId: fixture.churchId, scheduleId: fixture.scheduleId,
    recipientEmail: fixture.memberId, memberId: fixture.memberId,
    slots: [{ occurrenceId: fixture.event.occurrenceId, cellKey,
      ...(assignmentCreatedAt ? { assignmentCreatedAt, assignmentGeneration } : {}) }], hashValue, collections: COLLECTIONS,
    db: fixture.db, event, coverageRecipient: fixture.memberId, schedule })[0];
  await row.ref.set({ churchId: fixture.churchId, teamId: fixture.teamId, deliveryKey: row.deliveryKey,
    recipientId: fixture.memberId, memberId: fixture.memberId, event, subject: fixture.scheduleId,
    occurrence: `${fixture.event.occurrenceId}#${cellKey}`, occurrenceId: fixture.event.occurrenceId,
    cellKey, ...(assignmentGeneration ? { assignmentGeneration, assignmentCreatedAt } : {}),
    status: "sent", channel: "sms", acceptedMembers: [fixture.memberId], providerAcceptedAt: acceptedAt });
  const intentId = `${purpose}-sms-accepted-${randomUUID()}`;
  await fixture.db.collection(COLLECTIONS.notificationIntents).doc(intentId).set({
    intentId, churchId: fixture.churchId, teamId: fixture.teamId, scheduleId: fixture.scheduleId,
    sourceId: fixture.scheduleId, sourceType: "team_schedule", recipientId: fixture.memberId,
    memberId: fixture.memberId, intentType, channel: "sms", status: "sent",
    providerMessageId: `${purpose}-sms-provider`, providerAcceptedAt: acceptedAt,
    automaticAuthorization: { coverageEvent: event },
    assignmentCoverage: [{ id: row.id, occurrenceId: fixture.event.occurrenceId, cellKey,
      ...(assignmentGeneration ? { assignmentGeneration, assignmentCreatedAt } : {}) }],
  });
};

const instrumentFirestoreReads = (db, metrics, onTransactionGet = null) => {
  const wrapDocument = (reference) => new Proxy(reference, { get(target, property) {
    if (property === "get") return async (...args) => {
      if (metrics) metrics.directDocumentReads += 1;
      return target.get(...args);
    };
    const value = Reflect.get(target, property, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const wrapQuery = (query) => new Proxy(query, { get(target, property) {
    if (property === "get") return async (...args) => {
      const snapshot = await target.get(...args);
      if (metrics) metrics.queryDocumentReads += Number(snapshot.size || 0);
      return snapshot;
    };
    const value = Reflect.get(target, property, target);
    if (typeof value !== "function") return value;
    return (...args) => wrapQuery(value.apply(target, args));
  } });
  const wrapCollection = (collection) => new Proxy(collection, { get(target, property) {
    if (property === "doc") return (...args) => wrapDocument(target.doc(...args));
    const value = Reflect.get(target, property, target);
    if (typeof value !== "function") return value;
    return (...args) => wrapQuery(value.apply(target, args));
  } });
  return new Proxy(db, { get(target, property) {
    if (property === "collection") return (name) => wrapCollection(target.collection(name));
    if (property === "runTransaction") return (updateFunction, options) => target.runTransaction((transaction) => {
      const instrumentedTransaction = new Proxy(transaction, { get(transactionTarget, transactionProperty) {
        if (transactionProperty === "get") return async (reference) => {
          const snapshot = await transactionTarget.get(reference);
          if (metrics) metrics.transactionDocumentReads += Array.isArray(snapshot) ? snapshot.length :
            Number.isFinite(snapshot?.size) ? snapshot.size : 1;
          const replacement = onTransactionGet ? await onTransactionGet(reference, snapshot) : null;
          return replacement || snapshot;
        };
        if (transactionProperty === "getAll") return async (...references) => {
          const snapshots = await transactionTarget.getAll(...references);
          if (metrics) metrics.transactionDocumentReads += snapshots.length;
          return snapshots;
        };
        const value = Reflect.get(transactionTarget, transactionProperty, transactionTarget);
        return typeof value === "function" ? value.bind(transactionTarget) : value;
      } });
      return updateFunction(instrumentedTransaction);
    }, options);
    const value = Reflect.get(target, property, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
};

const operationFor = (fixture, { sendEmail = async () => ({ id: "provider-accepted" }), readMetrics = null,
  onTransactionGet = null, getUserByUid = async () => null, getMembershipForUser = async () => null,
  isNotificationEnabled = () => true, dispatchSchedulingSms = async () => ({ completed: true,
    smsAcceptedCount: 1, smsAcceptedSegmentCount: 1 }), emailDeliveryConfigured = true,
  automaticEmailDeliveryEnabled = true } = {}) => {
  const db = readMetrics || onTransactionGet ? instrumentFirestoreReads(fixture.db, readMetrics, onTransactionGet) : fixture.db;
  return createSchedulingUpcomingServiceReminderOperation({
    COLLECTIONS,
    requireFirestore: () => db,
    getDoc: async (collection, id) => {
      const snapshot = await fixture.db.collection(collection).doc(id).get();
      if (readMetrics) readMetrics.directDocumentReads += 1;
      return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
    },
    getUserByUid,
    getMembershipForUser,
    normalizeEmail: (value) => String(value || "").trim().toLowerCase(),
    resolveMemberAddress: (member) => ({ email: member.email, reachable: Boolean(member.email) }),
    normalizeNotificationPreferences: (value) => value || {},
    isNotificationEnabled,
    hashValue,
    isValidPortableTimeZone: () => true,
    sendEmail,
    emailDeliveryConfigured,
    automaticEmailDeliveryEnabled,
    renderScheduleAssignmentEmail,
    buildAssignmentResponseUrl: () => "https://example.test/respond/signed-token",
    dispatchSchedulingSms,
    appBaseUrl: "https://example.test",
  });
};

const processorFor = (fixture, { now = nowForProcessor, namespace = randomUUID(), deliverUpcomingServiceReminder = async () => ({ completed: true }),
  deliverAssignmentConfirmationFollowUp = async () => ({ completed: true }), firestore = fixture.db, limits } = {}) => ({
  namespace,
  processor: createSchedulingAutomationProcessor({ firestore, collections: COLLECTIONS,
    createAvailabilityRequest: async () => ({ formId: "unused" }), deliverUpcomingServiceReminder,
    deliverAssignmentConfirmationFollowUp, now, processorStateNamespace: namespace,
    ...(limits ? { limits } : {}), logger: { info() {}, error() {} } }),
});

const cleanupProcessorState = async (fixture, namespace) => {
  const states = await fixture.db.collection(COLLECTIONS.teamSchedulingProcessorState)
    .where("namespace", "==", namespace).get();
  await Promise.all(states.docs.map((doc) => doc.ref.delete()));
};

test("reminder discovery prepares standalone durable actions without cycle, SMS, or provider work", { skip: !enabled }, async () => {
  const fixture = await createFixture(randomUUID());
  const namespace = randomUUID();
  try {
    const processor = createSchedulingAutomationProcessor({
      firestore: fixture.db, collections: COLLECTIONS, createAvailabilityRequest: async () => ({ formId: "unused" }),
      deliverUpcomingServiceReminder: async () => { throw new Error("No reminder is due yet."); },
      now: nowForProcessor, processorStateNamespace: namespace, logger: { info() {}, error() {} },
    });
    const dryRun = await processor.run({ mode: "dry-run", limit: 10 });
    assert.equal(dryRun.summary.reminderActionsEligible, 1);
    assert.equal((await fixture.db.collection(COLLECTIONS.teamSchedulingActions).where("churchId", "==", fixture.churchId).get()).size, 0);
    const execute = await processor.run({ mode: "execute", limit: 10 });
    const reminders = await fixture.db.collection(COLLECTIONS.teamSchedulingActions)
      .where("churchId", "==", fixture.churchId).where("actionType", "==", "upcoming_service_reminder").get();
    assert.equal(reminders.size, 1);
    assert.equal(reminders.docs[0].data().dueAt, "2026-12-05T14:00:00.000Z");
    assert.equal(reminders.docs[0].data().cycleId, "");
    assert.equal(reminders.docs[0].data().state, "pending");
    assert.equal(execute.summary.reminderActionsPrepared, 1);
  } finally {
    const states = await fixture.db.collection(COLLECTIONS.teamSchedulingProcessorState).where("namespace", "==", namespace).get();
    await Promise.all(states.docs.map((doc) => doc.ref.delete()));
    await fixture.cleanup();
  }
});

test("future reminder timing refreshes church defaults, local time, and team inheritance consistently", { skip: !enabled }, async () => {
  const fixture = await createFixture(randomUUID());
  const { processor, namespace } = processorFor(fixture, { now: nowForProcessor });
  try {
    await processor.run({ mode: "execute", limit: 10, churchId: fixture.churchId, teamId: fixture.teamId });
    let actionSnapshot = await fixture.db.collection(COLLECTIONS.teamSchedulingActions)
      .where("churchId", "==", fixture.churchId).where("actionType", "==", "upcoming_service_reminder").get();
    assert.equal(actionSnapshot.size, 1);
    const original = actionSnapshot.docs[0].data();
    assert.equal(original.dueAt, "2026-12-05T14:00:00.000Z");

    const retryIntentId = `${original.actionId}-retry-intent`;
    await fixture.db.collection(COLLECTIONS.teamSchedulingActions).doc(original.actionId).set({
      state: "retryable_failure", nextAttemptAt: original.dueAt, reminderIntentId: retryIntentId,
    }, { merge: true });
    await fixture.db.collection(COLLECTIONS.notificationIntents).doc(retryIntentId).set({
      churchId: fixture.churchId, scheduleId: fixture.scheduleId, recipientId: fixture.memberId,
      intentType: "upcoming_service_reminder", channel: "email", status: "retryable_failure",
      createdAt: "2026-12-01T15:00:00.000Z", updatedAt: "2026-12-01T15:00:00.000Z",
    });

    let defaultsRef = fixture.db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(fixture.settingsId);
    let defaultsSnapshot = await defaultsRef.get();
    let defaults = defaultsSnapshot.data();
    await defaultsRef.set({ ...defaults,
      settings: { ...defaults.settings, upcomingServiceReminderAfterDays: 3, localExecutionTime: "10:30" },
      revision: 3, updatedAt: "2026-12-01T17:00:00.000Z",
      upcomingServiceReminderTimingUpdatedAt: "2026-12-01T17:00:00.000Z",
    });
    await processor.run({ mode: "execute", limit: 10, churchId: fixture.churchId, teamId: fixture.teamId });
    actionSnapshot = await fixture.db.collection(COLLECTIONS.teamSchedulingActions).doc(original.actionId).get();
    assert.equal(actionSnapshot.data().dueAt, "2026-12-09T15:30:00.000Z");
    assert.equal(actionSnapshot.data().nextAttemptAt, "2026-12-09T15:30:00.000Z");
    assert.equal(actionSnapshot.data().leadDays, 3);
    assert.equal(actionSnapshot.data().reminderLocalExecutionTime, "10:30");
    assert.equal(actionSnapshot.data().defaultsRevision, 3);

    defaultsSnapshot = await defaultsRef.get();
    defaults = defaultsSnapshot.data();
    await defaultsRef.set({ ...defaults,
      settings: { ...defaults.settings, upcomingServiceReminderAfterDays: 7, localExecutionTime: "09:00" },
      revision: 4, updatedAt: "2026-12-01T18:00:00.000Z",
      upcomingServiceReminderTimingUpdatedAt: "2026-12-01T18:00:00.000Z",
    });
    await processor.run({ mode: "execute", limit: 10, churchId: fixture.churchId, teamId: fixture.teamId });
    actionSnapshot = await fixture.db.collection(COLLECTIONS.teamSchedulingActions).doc(original.actionId).get();
    assert.equal(actionSnapshot.data().dueAt, "2026-12-05T14:00:00.000Z");
    assert.equal(actionSnapshot.data().nextAttemptAt, "2026-12-05T14:00:00.000Z");
    assert.equal(actionSnapshot.data().leadDays, 7);
    assert.equal(actionSnapshot.data().reminderLocalExecutionTime, "09:00");

    const overrideRef = fixture.db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(fixture.overrideId);
    const overrideSnapshot = await overrideRef.get();
    const override = overrideSnapshot.data();
    await overrideRef.set({ ...override,
      automaticUpcomingServiceRemindersMode: "customize", automaticUpcomingServiceReminderAfterDays: 3,
      revision: 1, updatedAt: "2026-12-01T19:00:00.000Z",
      upcomingServiceReminderTimingUpdatedAt: "2026-12-01T19:00:00.000Z",
    });
    await processor.run({ mode: "execute", limit: 10, churchId: fixture.churchId, teamId: fixture.teamId });
    actionSnapshot = await fixture.db.collection(COLLECTIONS.teamSchedulingActions).doc(original.actionId).get();
    assert.equal(actionSnapshot.data().dueAt, "2026-12-09T14:00:00.000Z");
    assert.equal(actionSnapshot.data().leadDays, 3);
    assert.equal(actionSnapshot.data().teamReminderMode, "customize");

    await overrideRef.set({ ...override, automaticUpcomingServiceRemindersMode: "inherit",
      revision: 2, updatedAt: "2026-12-01T20:00:00.000Z",
      upcomingServiceReminderTimingUpdatedAt: "2026-12-01T20:00:00.000Z",
    });
    await processor.run({ mode: "execute", limit: 10, churchId: fixture.churchId, teamId: fixture.teamId });
    actionSnapshot = await fixture.db.collection(COLLECTIONS.teamSchedulingActions).doc(original.actionId).get();
    assert.equal(actionSnapshot.data().dueAt, "2026-12-05T14:00:00.000Z");
    assert.equal(actionSnapshot.data().leadDays, 7);
    assert.equal(actionSnapshot.data().teamReminderMode, "inherit");
  } finally {
    await cleanupProcessorState(fixture, namespace);
    await fixture.cleanup();
  }
});

test("already-due work keeps its due time while a future action shifted into the past is skipped", { skip: !enabled }, async () => {
  const recoveryFixture = await createFixture(`due-${randomUUID()}`);
  const recoveryNs = randomUUID();
  let currentTime = new Date("2026-12-01T16:00:00.000Z");
  const recoveryProcessor = processorFor(recoveryFixture, { now: () => new Date(currentTime), namespace: recoveryNs,
    deliverUpcomingServiceReminder: async () => ({ preparedOnly: true }) }).processor;
  const shiftedFixture = await createFixture(`shift-${randomUUID()}`);
  const shiftedNs = randomUUID();
  let shiftedTime = new Date("2026-12-01T16:00:00.000Z");
  const shiftedProcessor = processorFor(shiftedFixture, { now: () => new Date(shiftedTime),
    namespace: shiftedNs, deliverUpcomingServiceReminder: async () => ({ preparedOnly: true }) }).processor;
  try {
    await recoveryProcessor.run({ mode: "execute", limit: 10, churchId: recoveryFixture.churchId, teamId: recoveryFixture.teamId });
    let recoveryActions = await recoveryFixture.db.collection(COLLECTIONS.teamSchedulingActions)
      .where("churchId", "==", recoveryFixture.churchId).where("actionType", "==", "upcoming_service_reminder").get();
    assert.equal(recoveryActions.docs[0].data().dueAt, "2026-12-05T14:00:00.000Z");
    const defaultsRef = recoveryFixture.db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(recoveryFixture.settingsId);
    let defaults = (await defaultsRef.get()).data();
    await defaultsRef.set({ ...defaults, settings: { ...defaults.settings, upcomingServiceReminderAfterDays: 3 },
      revision: 3, updatedAt: "2026-12-07T16:00:00.000Z", upcomingServiceReminderTimingUpdatedAt: "2026-12-07T16:00:00.000Z" });
    currentTime = new Date("2026-12-07T16:00:00.000Z");
    await recoveryProcessor.run({ mode: "execute", limit: 10, churchId: recoveryFixture.churchId, teamId: recoveryFixture.teamId });
    recoveryActions = await recoveryFixture.db.collection(COLLECTIONS.teamSchedulingActions)
      .where("churchId", "==", recoveryFixture.churchId).where("actionType", "==", "upcoming_service_reminder").get();
    assert.equal(recoveryActions.docs[0].data().dueAt, "2026-12-05T14:00:00.000Z");
    assert.equal(recoveryActions.docs[0].data().leadDays, 7);

    defaults = (await shiftedFixture.db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(shiftedFixture.settingsId).get()).data();
    await shiftedFixture.db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(shiftedFixture.settingsId).set({
      ...defaults, settings: { ...defaults.settings, upcomingServiceReminderAfterDays: 3 }, revision: 3,
      updatedAt: "2026-12-01T17:00:00.000Z", upcomingServiceReminderTimingUpdatedAt: "2026-12-01T17:00:00.000Z",
    });
    await shiftedProcessor.run({ mode: "execute", limit: 10, churchId: shiftedFixture.churchId, teamId: shiftedFixture.teamId });
    let shiftedActions = await shiftedFixture.db.collection(COLLECTIONS.teamSchedulingActions)
      .where("churchId", "==", shiftedFixture.churchId).where("actionType", "==", "upcoming_service_reminder").get();
    assert.equal(shiftedActions.docs[0].data().dueAt, "2026-12-09T14:00:00.000Z");
    defaults = (await shiftedFixture.db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(shiftedFixture.settingsId).get()).data();
    await shiftedFixture.db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(shiftedFixture.settingsId).set({
      ...defaults, settings: { ...defaults.settings, upcomingServiceReminderAfterDays: 7 }, revision: 4,
      updatedAt: "2026-12-07T16:00:00.000Z", upcomingServiceReminderTimingUpdatedAt: "2026-12-07T16:00:00.000Z",
    });
    shiftedTime = new Date("2026-12-10T16:00:00.000Z");
    const skipped = await shiftedProcessor.run({ mode: "execute", limit: 10, churchId: shiftedFixture.churchId, teamId: shiftedFixture.teamId });
    shiftedActions = await shiftedFixture.db.collection(COLLECTIONS.teamSchedulingActions)
      .where("churchId", "==", shiftedFixture.churchId).where("actionType", "==", "upcoming_service_reminder").get();
    assert.equal(shiftedActions.docs[0].data().state, "skipped");
    assert.match(shiftedActions.docs[0].data().lastError, /moved this future due time into the past/);
    assert.equal(skipped.summary.reminderActionsLateSkipped, 1);
  } finally {
    await cleanupProcessorState(recoveryFixture, recoveryNs);
    await cleanupProcessorState(shiftedFixture, shiftedNs);
    await recoveryFixture.cleanup();
    await shiftedFixture.cleanup();
  }
});

test("fourteen-day lead reminders are found at the local horizon and recover within 72 hours", { skip: !enabled }, async () => {
  const suffix = randomUUID();
  const eventId = `service-${suffix}`;
  const fixture = await createFixture(suffix, {
    occurrence: { occurrenceId: eventId, serviceId: "worship-service", serviceIds: ["worship-service"],
      serviceDate: "2026-12-15", startsAt: "2026-12-15T14:00:00.000Z", name: "Tuesday Worship" },
  });
  const namespace = randomUUID();
  try {
    const defaultsRef = fixture.db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(fixture.settingsId);
    const defaults = (await defaultsRef.get()).data();
    await defaultsRef.set({ ...defaults,
      settings: { ...defaults.settings, upcomingServiceReminderAfterDays: 14 }, revision: 3,
      upcomingServiceReminderTimingUpdatedAt: "2026-11-20T14:00:00.000Z",
    });
    const { processor } = processorFor(fixture, { namespace, now: nowForProcessor,
      deliverUpcomingServiceReminder: async () => ({ preparedOnly: true }) });
    const result = await processor.run({ mode: "execute", limit: 10, churchId: fixture.churchId, teamId: fixture.teamId });
    const actions = await fixture.db.collection(COLLECTIONS.teamSchedulingActions).where("churchId", "==", fixture.churchId)
      .where("actionType", "==", "upcoming_service_reminder").get();
    assert.equal(result.summary.reminderSchedulesExamined, 1);
    assert.equal(actions.size, 1);
    assert.equal(actions.docs[0].data().dueAt, "2026-12-01T14:00:00.000Z");
    assert.equal(actions.docs[0].data().leadDays, 14);
  } finally {
    await cleanupProcessorState(fixture, namespace);
    await fixture.cleanup();
  }
});

test("schedule discovery continues after a bounded 100-document page without skipping assignments", { skip: !enabled }, async () => {
  const fixture = await createFixture(randomUUID());
  const namespace = randomUUID();
  try {
    const extraSchedules = Array.from({ length: 100 }, (_value, index) => {
      const scheduleId = `reminder-page-${String(index).padStart(3, "0")}-${randomUUID()}`;
      return { scheduleId, churchId: fixture.churchId, teamId: fixture.teamId,
        startDate: "2026-12-12", endDate: "2026-12-12", published: true,
        publishedAt: fixture.publishedAt, updatedAt: "2026-11-25T15:00:00.000Z",
        occurrences: [{ occurrenceId: `page-occurrence-${index}`, serviceId: "worship-service",
          serviceIds: ["worship-service"], serviceDate: "2026-12-12", startsAt: "2026-12-12T14:00:00.000Z" }],
        assignments: { [`page-occurrence-${index}`]: { "sound::saturday": fixture.memberId } },
        primaryAssignmentCreatedAt: { [`page-occurrence-${index}`]: { "sound::saturday": fixture.publishedAt } },
      };
    });
    await Promise.all(extraSchedules.map((schedule) => fixture.db.collection(COLLECTIONS.teamSchedules)
      .doc(schedule.scheduleId).set(schedule)));
    const { processor } = processorFor(fixture, { namespace, now: nowForProcessor,
      deliverUpcomingServiceReminder: async () => ({ preparedOnly: true }) });
    const first = await processor.run({ mode: "execute", limit: 10, churchId: fixture.churchId, teamId: fixture.teamId });
    assert.equal(first.summary.reminderSchedulesExamined, 100);
    assert.equal(first.summary.reminderDiscoveryIncomplete, true);
    assert.equal(first.summary.reminderSchedulePagesDeferred, 1);
    let actions = await fixture.db.collection(COLLECTIONS.teamSchedulingActions).where("churchId", "==", fixture.churchId)
      .where("actionType", "==", "upcoming_service_reminder").get();
    assert.equal(actions.size, 100);

    const second = await processor.run({ mode: "execute", limit: 10, churchId: fixture.churchId, teamId: fixture.teamId });
    assert.equal(second.summary.reminderSchedulesExamined, 1);
    assert.equal(second.summary.reminderDiscoveryIncomplete, false);
    actions = await fixture.db.collection(COLLECTIONS.teamSchedulingActions).where("churchId", "==", fixture.churchId)
      .where("actionType", "==", "upcoming_service_reminder").get();
    assert.equal(actions.size, 101);
  } finally {
    await cleanupProcessorState(fixture, namespace);
    await fixture.cleanup();
  }
});

test("confirmation follow-ups run before reminders when both are due in one processor invocation", { skip: !enabled }, async () => {
  const fixture = await createFixture(randomUUID());
  const namespace = randomUUID();
  const order = [];
  try {
    await fixture.db.collection(COLLECTIONS.teamSchedulingActions).doc(`follow-up-${fixture.churchId}`).set({
      actionId: `follow-up-${fixture.churchId}`, churchId: fixture.churchId, teamId: fixture.teamId,
      cycleId: "", periodId: "2026-12", actionType: "assignment_confirmation_follow_up",
      dueAt: "2026-12-05T14:00:00.000Z", nextAttemptAt: null,
      state: "pending", enabled: true, attemptCount: 0, createdAt: "2026-12-01T12:00:00.000Z",
    });
    const { processor } = processorFor(fixture, { namespace, now: dueNow,
      deliverAssignmentConfirmationFollowUp: async () => { order.push("follow-up"); return { completed: true }; },
      deliverUpcomingServiceReminder: async () => { order.push("reminder"); return { completed: true }; },
    });
    const result = await processor.run({ mode: "live", limit: 10, churchId: fixture.churchId, teamId: fixture.teamId });
    assert.deepEqual(order, ["follow-up", "reminder"]);
    assert.equal(result.summary.completed, 2);
  } finally {
    await cleanupProcessorState(fixture, namespace);
    await fixture.cleanup();
  }
});

test("more than 200 unrelated schedule notification records do not block a current reminder", { skip: !enabled }, async () => {
  const fixture = await createFixture(randomUUID());
  const namespace = randomUUID();
  const now = dueNow;
  let calls = 0;
  let deliveryResult = null;
  const readMetrics = { directDocumentReads: 0, transactionDocumentReads: 0, queryDocumentReads: 0 };
  try {
    await fixture.db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleId).set({ responses: {
      [fixture.event.occurrenceId]: { "sound::saturday": { memberId: fixture.memberId, response: "accepted" } },
    } }, { merge: true });
    const historyTypes = ["schedule_assignment_email_notification", "assignment_confirmation_follow_up",
      "upcoming_service_reminder", "manual_schedule_update"];
    const history = Array.from({ length: 220 }, (_value, index) => fixture.db
      .collection(COLLECTIONS.notificationIntents).doc(`history-${fixture.churchId}-${index}`).set({
        churchId: fixture.churchId, teamId: fixture.teamId, scheduleId: fixture.scheduleId,
        sourceId: fixture.scheduleId, sourceType: "team_schedule", recipientId: `historical-member-${index}`,
        intentType: historyTypes[index % historyTypes.length], channel: "email", status: "sent",
        createdAt: `2026-11-${String(1 + (index % 28)).padStart(2, "0")}T12:00:00.000Z`,
      }));
    await Promise.all(history);
    const operation = operationFor(fixture, { readMetrics,
      sendEmail: async () => { calls += 1; return { id: "history-test-accepted" }; } });
    const { processor } = processorFor(fixture, { namespace, now,
      firestore: instrumentFirestoreReads(fixture.db, readMetrics),
      deliverUpcomingServiceReminder: async (args) => {
        deliveryResult = await operation.deliver(args);
        return deliveryResult;
      } });
    const result = await processor.run({ mode: "live", limit: 10, churchId: fixture.churchId, teamId: fixture.teamId });
    assert.equal(result.summary.completed, 1, JSON.stringify({ summary: result.summary, deliveryResult }));
    assert.equal(calls, 1);
    assert.ok(readMetrics.queryDocumentReads < 220, JSON.stringify(readMetrics));
    const actions = await fixture.db.collection(COLLECTIONS.teamSchedulingActions).where("churchId", "==", fixture.churchId)
      .where("actionType", "==", "upcoming_service_reminder").get();
    assert.equal(actions.size, 1);
    assert.equal(actions.docs[0].data().state, "completed");
  } finally {
    await cleanupProcessorState(fixture, namespace);
    await fixture.cleanup();
  }
});

test("a genuinely excessive current-holder initial-email history returns an actionable review reason", { skip: !enabled }, async () => {
  const fixture = await createFixture(randomUUID());
  try {
    await Promise.all(Array.from({ length: 101 }, (_value, index) => fixture.db
      .collection(COLLECTIONS.notificationIntents).doc(`member-history-${fixture.churchId}-${index}`).set({
        churchId: fixture.churchId, teamId: fixture.teamId, scheduleId: fixture.scheduleId,
        sourceId: fixture.scheduleId, sourceType: "team_schedule", recipientId: fixture.memberId,
        intentType: "schedule_assignment_email_notification", channel: "email", status: "sent",
      })));
    const action = await createReminderAction(fixture);
    let calls = 0;
    const operation = operationFor(fixture, { sendEmail: async () => { calls += 1; return { id: "unsafe" }; } });
    const result = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
      action, claimToken: action.claimToken, mode: "live", runId: "history-overflow", now: dueNow });
    assert.equal(result.reviewRequired, true, JSON.stringify(result));
    assert.match(result.reason, /more than 100 accepted initial schedule records/);
    assert.equal(calls, 0);
  } finally {
    await fixture.cleanup();
  }
});

test("discovery deduplicates combined occurrences and includes upcoming services across schedule months", { skip: !enabled }, async () => {
  const suffix = randomUUID();
  const memberId = `reminder-member-${suffix}`;
  const firstGroup = { occurrenceId: `group:holiday@2027-01-04`, groupId: "holiday", serviceId: "service-a",
    serviceIds: ["service-a", "service-b"], serviceDate: "2027-01-04", startsAt: "2027-01-04T14:00:00.000Z", name: "Combined Worship" };
  const secondGroup = { occurrenceId: `service-b@2027-01-04`, groupId: "holiday", serviceId: "service-b",
    serviceIds: ["service-a", "service-b"], serviceDate: "2027-01-04", startsAt: "2027-01-04T14:00:00.000Z", name: "Combined Worship" };
  const oneTime = { occurrenceId: `one-time@2027-01-08`, serviceId: "one-time-service", serviceIds: ["one-time-service"],
    serviceDate: "2027-01-08", startsAt: "2027-01-08T14:00:00.000Z", name: "One-time Service", scheduleKind: "one_time" };
  const fixture = await createFixture(suffix, { occurrence: firstGroup, occurrences: [firstGroup, secondGroup, oneTime],
    assignments: { [firstGroup.occurrenceId]: { "sound::jan": memberId },
      [secondGroup.occurrenceId]: { "slides::jan": memberId }, [oneTime.occurrenceId]: { "sound::jan": memberId } } });
  const processorNow = () => new Date("2026-12-28T13:00:00.000Z");
  const namespace = randomUUID();
  try {
    await fixture.db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleId).set({
      startDate: "2026-12-12", endDate: "2027-01-08",
    }, { merge: true });
    const processor = createSchedulingAutomationProcessor({
      firestore: fixture.db, collections: COLLECTIONS, createAvailabilityRequest: async () => ({ formId: "unused" }),
      deliverUpcomingServiceReminder: async () => ({ completed: true }),
      now: processorNow, processorStateNamespace: namespace, logger: { info() {}, error() {} },
    });
    const execute = await processor.run({ mode: "execute", limit: 10 });
    const reminders = await fixture.db.collection(COLLECTIONS.teamSchedulingActions)
      .where("churchId", "==", fixture.churchId).where("actionType", "==", "upcoming_service_reminder").get();
    assert.equal(execute.summary.reminderActionsPrepared, 2);
    assert.equal(reminders.size, 2);
    const grouped = reminders.docs.map((doc) => doc.data()).find((row) => row.groupId === "holiday");
    assert.deepEqual(grouped.serviceIds, ["service-a", "service-b"]);
    assert.equal(grouped.dueAt, "2026-12-28T14:00:00.000Z");
    assert.deepEqual(grouped.authorizedCellKeys, ["slides::jan", "sound::jan"]);
    const single = reminders.docs.map((doc) => doc.data()).find((row) => row.serviceIds.includes("one-time-service"));
    assert.equal(single.serviceDate, "2027-01-08");
    assert.equal(single.dueAt, "2027-01-01T14:00:00.000Z");
  } finally {
    const states = await fixture.db.collection(COLLECTIONS.teamSchedulingProcessorState).where("namespace", "==", namespace).get();
    await Promise.all(states.docs.map((doc) => doc.ref.delete()));
    await fixture.cleanup();
  }
});

test("late recovery uses primary assignment creation metadata, not unrelated schedule edits", { skip: !enabled }, async () => {
  for (const scenario of ["published-after-due", "assignment-after-due", "unrelated-schedule-edit"]) {
    const fixture = await createFixture(`${scenario}-${randomUUID()}`);
    const namespace = randomUUID();
    try {
      if (scenario === "published-after-due") {
        await fixture.db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleId).set({
          publishedAt: "2026-12-05T15:00:00.000Z", updatedAt: "2026-12-05T15:00:00.000Z",
        }, { merge: true });
      } else if (scenario === "assignment-after-due") {
        await fixture.db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleId).set({
          primaryAssignmentCreatedAt: { [fixture.event.occurrenceId]: { "sound::saturday": "2026-12-06T15:00:00.000Z" } },
        }, { merge: true });
      } else {
        await fixture.db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleId).set({
          updatedAt: "2026-12-06T15:00:00.000Z",
        }, { merge: true });
      }
      const processor = createSchedulingAutomationProcessor({
        firestore: fixture.db, collections: COLLECTIONS, createAvailabilityRequest: async () => ({ formId: "unused" }),
        deliverUpcomingServiceReminder: async () => ({ preparedOnly: true }),
        now: () => new Date("2026-12-07T16:00:00.000Z"), processorStateNamespace: namespace,
        logger: { info() {}, error() {} },
      });
      const result = await processor.run({ mode: "execute", limit: 10 });
      const reminders = await fixture.db.collection(COLLECTIONS.teamSchedulingActions)
        .where("churchId", "==", fixture.churchId).where("actionType", "==", "upcoming_service_reminder").get();
      assert.equal(reminders.size, scenario === "unrelated-schedule-edit" ? 1 : 0, scenario);
      if (scenario === "assignment-after-due") assert.equal(result.summary.reminderActionsLateSkipped, 1);
    } finally {
      const states = await fixture.db.collection(COLLECTIONS.teamSchedulingProcessorState).where("namespace", "==", namespace).get();
      await Promise.all(states.docs.map((doc) => doc.ref.delete()));
      await fixture.cleanup();
    }
  }
});

test("an existing due action recovers after a missed invocation within the service window", { skip: !enabled }, async () => {
  const fixture = await createFixture(randomUUID());
  const namespace = randomUUID();
  let currentTime = new Date("2026-12-01T16:00:00.000Z");
  const dispatched = [];
  try {
    const processor = createSchedulingAutomationProcessor({
      firestore: fixture.db, collections: COLLECTIONS, createAvailabilityRequest: async () => ({ formId: "unused" }),
      deliverUpcomingServiceReminder: async ({ action, mode }) => {
        dispatched.push({ actionId: action.actionId, mode });
        return { completed: true, acceptedCount: 1, acceptedAssignmentCount: 1 };
      }, now: () => new Date(currentTime), processorStateNamespace: namespace, logger: { info() {}, error() {} },
    });
    const prepared = await processor.run({ mode: "execute", limit: 10 });
    assert.equal(prepared.summary.reminderActionsPrepared, 1);
    currentTime = new Date("2026-12-07T16:00:00.000Z");
    const recovered = await processor.run({ mode: "live", limit: 10 });
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].mode, "live");
    assert.equal(recovered.summary.completed, 1);
    const actions = await fixture.db.collection(COLLECTIONS.teamSchedulingActions)
      .where("churchId", "==", fixture.churchId).where("actionType", "==", "upcoming_service_reminder").get();
    assert.equal(actions.size, 1);
    assert.equal(actions.docs[0].data().state, "completed");
  } finally {
    const states = await fixture.db.collection(COLLECTIONS.teamSchedulingProcessorState).where("namespace", "==", namespace).get();
    await Promise.all(states.docs.map((doc) => doc.ref.delete()));
    await fixture.cleanup();
  }
});

test("execute mode prepares a due reminder intent without contacting the provider", { skip: !enabled }, async () => {
  const suffix = randomUUID();
  const occurrenceId = `service-${suffix}`;
  const memberId = `reminder-member-${suffix}`;
  const fixture = await createFixture(suffix, {
    responses: { [occurrenceId]: { "sound::saturday": { memberId, response: "accepted" } } },
    occurrence: { occurrenceId, serviceId: "worship-service", serviceIds: ["worship-service"],
      serviceDate: "2026-12-12", startsAt: "2026-12-12T14:00:00.000Z", name: "Sunday Worship" },
  });
  const namespace = randomUUID();
  let providerCalls = 0;
  try {
    const operation = operationFor(fixture, { sendEmail: async () => { providerCalls += 1; return { id: "unexpected" }; } });
    const processor = createSchedulingAutomationProcessor({
      firestore: fixture.db, collections: COLLECTIONS, createAvailabilityRequest: async () => ({ formId: "unused" }),
      deliverUpcomingServiceReminder: operation.deliver,
      now: dueNow, processorStateNamespace: namespace, logger: { info() {}, error() {} },
    });
    const run = await processor.run({ mode: "execute", limit: 10 });
    assert.equal(providerCalls, 0);
    assert.equal(run.summary.waitingForDelivery, 1);
    const intents = await fixture.db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", fixture.churchId).get();
    assert.equal(intents.size, 1);
    assert.equal(intents.docs[0].data().status, "ready");
    const actions = await fixture.db.collection(COLLECTIONS.teamSchedulingActions)
      .where("churchId", "==", fixture.churchId).where("actionType", "==", "upcoming_service_reminder").get();
    assert.equal(actions.docs[0].data().state, "pending");
  } finally {
    const states = await fixture.db.collection(COLLECTIONS.teamSchedulingProcessorState).where("namespace", "==", namespace).get();
    await Promise.all(states.docs.map((doc) => doc.ref.delete()));
    await fixture.cleanup();
  }
});

test("live reminder sends one grouped email for accepted and evidenced pending positions", { skip: !enabled }, async () => {
  const suffix = randomUUID();
  const occurrenceId = `service-${suffix}`;
  const memberId = `reminder-member-${suffix}`;
  const fixture = await createFixture(suffix, {
    assignments: { [occurrenceId]: { "sound::saturday": memberId, "slides::saturday": memberId,
      "sound::late": memberId } },
    responses: { [occurrenceId]: {
      "sound::saturday": { memberId, response: "accepted", respondedAt: "2026-11-30T15:00:00.000Z" },
      "slides::saturday": { memberId, response: "pending" },
      "sound::late": { memberId, response: "declined", respondedAt: "2026-11-30T15:00:00.000Z" },
    } },
    occurrence: { occurrenceId, serviceId: "worship-service", serviceIds: ["worship-service"],
      serviceDate: "2026-12-12", startsAt: "2026-12-12T14:00:00.000Z", name: "Sunday Worship" },
  });
  try {
    const evidenceId = `initial-evidence-${suffix}`;
    const assignmentCreatedAt = fixture.publishedAt;
    const assignmentGeneration = hashValue(JSON.stringify([memberId, assignmentCreatedAt]));
    await fixture.db.collection(COLLECTIONS.notificationDeliveries).doc(evidenceId).set({ churchId: fixture.churchId,
      status: "sent", event: "schedule.assigned", recipientId: memberId, acceptedMembers: [memberId],
      subject: fixture.scheduleId,
      occurrence: `${fixture.event.occurrenceId}#slides::saturday`,
      occurrenceId: fixture.event.occurrenceId, cellKey: "slides::saturday",
      assignmentCreatedAt, assignmentGeneration,
      providerAcceptedAt: "2026-11-30T15:00:00.000Z" });
    const action = await createReminderAction(fixture, {
      recipientId: memberId, cellKeys: ["sound::saturday", "slides::saturday", "sound::late"],
      initialCoverageByCell: { "slides::saturday": [evidenceId] },
    });
    const sent = [];
    const operation = operationFor(fixture, { sendEmail: async (payload) => {
      sent.push(payload);
      return { id: "provider-reminder-1" };
    } });
    const result = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
      action, claimToken: action.claimToken, mode: "live", runId: "run-1", now: dueNow });
    assert.equal(result.completed, true, JSON.stringify(result));
    assert.equal(result.acceptedAssignmentCount, 2);
    assert.equal(sent.length, 1);
    assert.match(sent[0].textBody, /Confirmed/);
    assert.match(sent[0].textBody, /Confirmation needed/);
    assert.match(sent[0].textBody, /Review & Respond/);
    assert.doesNotMatch(sent[0].textBody, /Decline/);
    const schedule = await fixture.db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleId).get();
    assert.equal(schedule.data().responses[occurrenceId]["sound::saturday"].response, "accepted");
    assert.equal(schedule.data().responses[occurrenceId]["slides::saturday"].response, "pending");
    assert.equal(schedule.data().responses[occurrenceId]["sound::late"].response, "declined");
    const reminderLedger = await fixture.db.collection(COLLECTIONS.notificationDeliveries)
      .where("churchId", "==", fixture.churchId).where("event", "==", "schedule.upcoming_service_reminder").get();
    assert.equal(reminderLedger.size, 2);
    assert.deepEqual(new Set(reminderLedger.docs.map((doc) => doc.data().occurrence)), new Set([
      `${action.logicalOccurrenceId}#sound::saturday`, `${action.logicalOccurrenceId}#slides::saturday`,
    ]));
    await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
      action: { ...action, ...(await fixture.db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId).get()).data() },
      claimToken: action.claimToken, mode: "live", runId: "run-2", now: dueNow });
    assert.equal(sent.length, 1, "An accepted reminder must not replay.");
  } finally {
    await fixture.cleanup();
  }
});

test("SMS-only service reminders do not require email eligibility or provider configuration", { skip: !enabled }, async () => {
  const suffix = randomUUID();
  const occurrenceId = `service-${suffix}`;
  const memberId = `reminder-member-${suffix}`;
  const fixture = await createFixture(suffix, {
    responses: { [occurrenceId]: { "sound::saturday": { memberId, response: "accepted" } } },
    occurrence: { occurrenceId, serviceId: "worship-service", serviceIds: ["worship-service"],
      serviceDate: "2026-12-12", startsAt: "2026-12-12T14:00:00.000Z", name: "Sunday Worship" },
  });
  try {
    await fixture.db.collection(COLLECTIONS.teamRosterMembers).doc(fixture.memberId).update({ email: "" });
    const savedAction = await createReminderAction(fixture);
    const action = await authorizeReminderSms(fixture, savedAction);
    let smsCalls = 0;
    let emailCalls = 0;
    const operation = operationFor(fixture, {
      emailDeliveryConfigured: false,
      automaticEmailDeliveryEnabled: false,
      sendEmail: async () => { emailCalls += 1; throw new Error("Email must not be needed for SMS-only work."); },
      dispatchSchedulingSms: async ({ messageBody, slots }) => {
        smsCalls += 1;
        assert.match(messageBody, /Sunday Worship/);
        assert.match(messageBody, /confirmed upcoming assignment/i);
        assert.equal(slots.length, 1);
        return { completed: true, smsAcceptedCount: 1, smsAcceptedSegmentCount: 1 };
      },
    });
    const result = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
      action, claimToken: action.claimToken, mode: "live", runId: "sms-only-reminder", now: dueNow });
    assert.equal(result.completed, true, JSON.stringify(result));
    assert.equal(result.smsAcceptedCount, 1);
    assert.equal(smsCalls, 1);
    assert.equal(emailCalls, 0);
  } finally {
    await fixture.cleanup();
  }
});

test("a reminder email failure does not prevent its selected SMS channel", { skip: !enabled }, async () => {
  const suffix = randomUUID();
  const occurrenceId = `service-${suffix}`;
  const memberId = `reminder-member-${suffix}`;
  const fixture = await createFixture(suffix, {
    responses: { [occurrenceId]: { "sound::saturday": { memberId, response: "accepted" } } },
    occurrence: { occurrenceId, serviceId: "worship-service", serviceIds: ["worship-service"],
      serviceDate: "2026-12-12", startsAt: "2026-12-12T14:00:00.000Z", name: "Sunday Worship" },
  });
  try {
    const savedAction = await createReminderAction(fixture);
    const action = await authorizeReminderSms(fixture, savedAction, "both");
    let smsCalls = 0;
    let emailCalls = 0;
    const operation = operationFor(fixture, {
      sendEmail: async () => { emailCalls += 1; throw new Error("Email provider unavailable."); },
      dispatchSchedulingSms: async () => {
        smsCalls += 1;
        return { completed: true, smsAcceptedCount: 1, smsAcceptedSegmentCount: 1 };
      },
    });
    const result = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
      action, claimToken: action.claimToken, mode: "live", runId: "both-channel-reminder", now: dueNow });
    assert.equal(smsCalls, 1, JSON.stringify(result));
    assert.equal(emailCalls, 1);
    assert.equal(result.smsAcceptedCount, 1);
    assert.ok(result.emailUncertainCount || result.emailReviewRequiredCount || result.reviewRequired,
      "the email outcome remains independently visible for review");
  } finally {
    await fixture.cleanup();
  }
});

test("SMS reminders honor accepted initial and confirmation SMS spacing evidence", { skip: !enabled }, async () => {
  for (const purpose of ["initial", "confirmation"]) {
    const suffix = `${purpose}-${randomUUID()}`;
    const occurrenceId = `service-${suffix}`;
    const memberId = `reminder-member-${suffix}`;
    const fixture = await createFixture(suffix, {
      responses: { [occurrenceId]: { "sound::saturday": { memberId, response: "accepted" } } },
      occurrence: { occurrenceId, serviceId: "worship-service", serviceIds: ["worship-service"],
        serviceDate: "2026-12-12", startsAt: "2026-12-12T14:00:00.000Z", name: "Sunday Worship" },
    });
    try {
      const action = await createReminderAction(fixture);
      const authorizedAction = await authorizeReminderSms(fixture, action);
      await seedRelatedSmsAcceptance(fixture, { purpose, acceptedAt: "2026-12-05T09:00:00.000Z" });
      let smsCalls = 0;
      const operation = operationFor(fixture, { dispatchSchedulingSms: async () => {
        smsCalls += 1;
        return { completed: true, smsAcceptedCount: 1 };
      } });
      const result = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
        action: authorizedAction, claimToken: authorizedAction.claimToken, mode: "live",
        runId: `sms-spacing-${purpose}`, now: dueNow });
      assert.equal(result.retryAt, "2026-12-06T09:00:00.000Z", JSON.stringify(result));
      assert.equal(smsCalls, 0, `${purpose} acceptance must defer the reminder before dispatch`);
    } finally {
      await fixture.cleanup();
    }
  }
});

test("an accepted initial SMS from a prior assignment generation cannot authorize or space a reminder", { skip: !enabled }, async () => {
  const suffix = randomUUID();
  const occurrenceId = `service-${suffix}`;
  const memberId = `reminder-member-${suffix}`;
  const fixture = await createFixture(suffix, {
    occurrence: { occurrenceId, serviceId: "worship-service", serviceIds: ["worship-service"],
      serviceDate: "2026-12-12", startsAt: "2026-12-12T14:00:00.000Z", name: "Sunday Worship" },
  });
  try {
    const action = await createReminderAction(fixture);
    const authorizedAction = await authorizeReminderSms(fixture, action);
    await seedRelatedSmsAcceptance(fixture, { purpose: "initial", acceptedAt: "2026-12-05T13:00:00.000Z",
      assignmentCreatedAtOverride: "2026-11-24T15:00:00.000Z" });
    let smsCalls = 0;
    const operation = operationFor(fixture, { dispatchSchedulingSms: async () => {
      smsCalls += 1;
      return { completed: true, smsAcceptedCount: 1 };
    } });
    const result = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
      action: authorizedAction, claimToken: authorizedAction.claimToken, mode: "live",
      runId: "stale-assignment-generation", now: dueNow });
    assert.equal(smsCalls, 0, JSON.stringify(result));
    assert.equal(result.retryAt, undefined,
      "a stale acceptance cannot trigger 24-hour spacing for a removed and recreated assignment");
  } finally {
    await fixture.cleanup();
  }
});

test("a reminder's accepted email does not suppress its selected SMS channel", { skip: !enabled }, async () => {
  const suffix = randomUUID();
  const occurrenceId = `service-${suffix}`;
  const memberId = `reminder-member-${suffix}`;
  const fixture = await createFixture(suffix, {
    responses: { [occurrenceId]: { "sound::saturday": { memberId, response: "accepted" } } },
    occurrence: { occurrenceId, serviceId: "worship-service", serviceIds: ["worship-service"],
      serviceDate: "2026-12-12", startsAt: "2026-12-12T14:00:00.000Z", name: "Sunday Worship" },
  });
  try {
    const action = await createReminderAction(fixture);
    const authorizedAction = await authorizeReminderSms(fixture, action, "both");
    let smsCalls = 0;
    let emailCalls = 0;
    const operation = operationFor(fixture, {
      sendEmail: async () => { emailCalls += 1; return { id: "accepted-reminder-email" }; },
      dispatchSchedulingSms: async () => {
        smsCalls += 1;
        return { completed: true, smsAcceptedCount: 1, smsAcceptedSegmentCount: 1 };
      },
    });
    const result = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
      action: authorizedAction, claimToken: authorizedAction.claimToken, mode: "live",
      runId: "same-purpose-channel-independent", now: dueNow });
    assert.equal(emailCalls, 1);
    assert.equal(smsCalls, 1, JSON.stringify(result));
    assert.equal(result.emailAcceptedCount, 1);
    assert.equal(result.smsAcceptedCount, 1);
  } finally {
    await fixture.cleanup();
  }
});

test("shared email addresses retain separate volunteer identities and private assignment content", { skip: !enabled }, async () => {
  const suffix = randomUUID();
  const occurrenceId = `service-${suffix}`;
  const firstMemberId = `reminder-member-${suffix}`;
  const secondMemberId = `reminder-member-second-${suffix}`;
  const fixture = await createFixture(suffix, {
    assignments: { [occurrenceId]: { "sound::saturday": firstMemberId, "slides::saturday": secondMemberId } },
    responses: { [occurrenceId]: {
      "sound::saturday": { memberId: firstMemberId, response: "accepted" },
      "slides::saturday": { memberId: secondMemberId, response: "accepted" },
    } },
    occurrence: { occurrenceId, serviceId: "worship-service", serviceIds: ["worship-service"],
      serviceDate: "2026-12-12", startsAt: "2026-12-12T14:00:00.000Z", name: "Sunday Worship" },
  });
  const namespace = randomUUID();
  try {
    await Promise.all([
      fixture.db.collection(COLLECTIONS.teams).doc(fixture.teamId).set({ memberIds: [firstMemberId, secondMemberId] }, { merge: true }),
      fixture.db.collection(COLLECTIONS.teamRosterMembers).doc(secondMemberId).set({ memberId: secondMemberId,
        churchId: fixture.churchId, firstName: "Rae", email: "alex@example.test", status: "active" }),
    ]);
    const sent = [];
    const operation = operationFor(fixture, { sendEmail: async (payload) => {
      sent.push(payload);
      return { id: `provider-${sent.length}` };
    } });
    const processor = createSchedulingAutomationProcessor({
      firestore: fixture.db, collections: COLLECTIONS, createAvailabilityRequest: async () => ({ formId: "unused" }),
      deliverUpcomingServiceReminder: (request) => operation.deliver(request),
      now: dueNow, processorStateNamespace: namespace, logger: { info() {}, error() {} },
    });
    const run = await processor.run({ mode: "live", limit: 10 });
    assert.equal(run.summary.completed, 2);
    assert.equal(sent.length, 2);
    const byPosition = new Map(sent.map((payload) => [payload.textBody.includes("Sound") ? "sound" : "slides", payload.textBody]));
    assert.match(byPosition.get("sound"), /Sound/);
    assert.doesNotMatch(byPosition.get("sound"), /Slides/);
    assert.match(byPosition.get("slides"), /Slides/);
    assert.doesNotMatch(byPosition.get("slides"), /Sound/);
    const intents = await fixture.db.collection(COLLECTIONS.notificationIntents).where("churchId", "==", fixture.churchId).get();
    assert.equal(intents.size, 2);
    assert.deepEqual(new Set(intents.docs.map((doc) => doc.data().recipientId)), new Set([firstMemberId, secondMemberId]));
  } finally {
    const states = await fixture.db.collection(COLLECTIONS.teamSchedulingProcessorState).where("namespace", "==", namespace).get();
    await Promise.all(states.docs.map((doc) => doc.ref.delete()));
    await fixture.db.collection(COLLECTIONS.teamRosterMembers).doc(secondMemberId).delete().catch(() => {});
    await fixture.cleanup();
  }
});

test("pending assignments without accepted initial email evidence are not reminded", { skip: !enabled }, async () => {
  const suffix = randomUUID();
  const occurrenceId = `service-${suffix}`;
  const fixture = await createFixture(suffix, {
    assignments: { [occurrenceId]: { "sound::saturday": `reminder-member-${suffix}` } },
    responses: { [occurrenceId]: { "sound::saturday": { memberId: `reminder-member-${suffix}`, response: "pending" } } },
    occurrence: { occurrenceId, serviceId: "worship-service", serviceIds: ["worship-service"],
      serviceDate: "2026-12-12", startsAt: "2026-12-12T14:00:00.000Z", name: "Sunday Worship" },
  });
  try {
    const action = await createReminderAction(fixture);
    let calls = 0;
    const operation = operationFor(fixture, { sendEmail: async () => { calls += 1; return { id: "unexpected" }; } });
    const result = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
      action, claimToken: action.claimToken, mode: "live", runId: "pending-without-evidence", now: dueNow });
    assert.equal(result.skipped, true);
    assert.equal(calls, 0);
    assert.equal((await fixture.db.collection(COLLECTIONS.notificationIntents).where("churchId", "==", fixture.churchId).get()).size, 0);
    const schedule = await fixture.db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleId).get();
    assert.equal(schedule.data().responses[occurrenceId]["sound::saturday"].response, "pending");
  } finally {
    await fixture.cleanup();
  }
});

test("a response decline and unpublication before dispatch suppress the queued reminder", { skip: !enabled }, async () => {
  const suffix = randomUUID();
  const occurrenceId = `service-${suffix}`;
  const fixture = await createFixture(suffix, {
    assignments: { [occurrenceId]: { "sound::saturday": `reminder-member-${suffix}` } },
    responses: { [occurrenceId]: { "sound::saturday": { memberId: `reminder-member-${suffix}`, response: "accepted" } } },
    occurrence: { occurrenceId, serviceId: "worship-service", serviceIds: ["worship-service"],
      serviceDate: "2026-12-12", startsAt: "2026-12-12T14:00:00.000Z", name: "Sunday Worship" },
  });
  try {
    const action = await createReminderAction(fixture);
    await fixture.db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleId).set({
      responses: { [occurrenceId]: { "sound::saturday": { memberId: fixture.memberId, response: "declined",
        respondedAt: "2026-12-05T14:59:00.000Z" } },
    } }, { merge: true });
    let calls = 0;
    const operation = operationFor(fixture, { sendEmail: async () => { calls += 1; return { id: "unexpected" }; } });
    const declined = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
      action, claimToken: action.claimToken, mode: "live", runId: "declined", now: dueNow });
    assert.equal(declined.skipped, true);
    assert.equal(calls, 0);
    assert.equal((await fixture.db.collection(COLLECTIONS.notificationIntents).where("churchId", "==", fixture.churchId).get()).size, 0);

    await fixture.db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleId).set({
      responses: { [occurrenceId]: { "sound::saturday": { memberId: fixture.memberId, response: "accepted" } } },
      published: false,
    }, { merge: true });
    const unpublished = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
      action, claimToken: action.claimToken, mode: "live", runId: "unpublished", now: dueNow });
    assert.equal(unpublished.skipped, true);
    assert.equal(calls, 0);
  } finally {
    await fixture.cleanup();
  }
});

test("a response decline observed by the final dispatch transaction suppresses provider calls", { skip: !enabled }, async () => {
  const suffix = randomUUID();
  const occurrenceId = `service-${suffix}`;
  const fixture = await createFixture(suffix, {
    assignments: { [occurrenceId]: { "sound::saturday": `reminder-member-${suffix}` } },
    responses: { [occurrenceId]: { "sound::saturday": { memberId: `reminder-member-${suffix}`, response: "accepted" } } },
    occurrence: { occurrenceId, serviceId: "worship-service", serviceIds: ["worship-service"],
      serviceDate: "2026-12-12", startsAt: "2026-12-12T14:00:00.000Z", name: "Sunday Worship" },
  });
  try {
    const action = await createReminderAction(fixture);
    let changed = false;
    let calls = 0;
    const schedulePath = `${COLLECTIONS.teamSchedules}/${fixture.scheduleId}`;
    const operation = operationFor(fixture, {
      sendEmail: async () => { calls += 1; return { id: "must-not-send" }; },
      onTransactionGet: async (reference, snapshot) => {
        if (changed || reference.path !== schedulePath) return null;
        changed = true;
        const schedule = snapshot.data();
        return new Proxy(snapshot, { get(target, property) {
          if (property === "data") return () => ({ ...schedule,
            responses: { ...schedule.responses,
              [occurrenceId]: { ...schedule.responses?.[occurrenceId],
                "sound::saturday": { memberId: fixture.memberId, response: "declined",
                  respondedAt: "2026-12-05T14:59:59.000Z" } } },
          });
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        } });
      },
    });
    const result = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
      action, claimToken: action.claimToken, mode: "live", runId: "dispatch-race", now: dueNow });
    assert.equal(changed, true);
    assert.equal(calls, 0);
    assert.equal(result.skipped, true, JSON.stringify(result));
    const schedule = await fixture.db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleId).get();
    assert.equal(schedule.data().responses[occurrenceId]["sound::saturday"].response, "accepted",
      "the test changes only the final transaction's authoritative snapshot");
  } finally {
    await fixture.cleanup();
  }
});

test("a rendered service-detail change at the dispatch fence suppresses stale content", { skip: !enabled }, async () => {
  const suffix = randomUUID();
  const occurrenceId = `service-${suffix}`;
  const fixture = await createFixture(suffix, {
    assignments: { [occurrenceId]: { "sound::saturday": `reminder-member-${suffix}` } },
    responses: { [occurrenceId]: { "sound::saturday": { memberId: `reminder-member-${suffix}`, response: "accepted" } } },
    occurrence: { occurrenceId, serviceId: "worship-service", serviceIds: ["worship-service"],
      serviceDate: "2026-12-12", startsAt: "2026-12-12T14:00:00.000Z", name: "Sunday Worship" },
  });
  try {
    const action = await createReminderAction(fixture);
    let changed = false;
    let calls = 0;
    const schedulePath = `${COLLECTIONS.teamSchedules}/${fixture.scheduleId}`;
    const operation = operationFor(fixture, {
      sendEmail: async () => { calls += 1; return { id: "stale-payload" }; },
      onTransactionGet: async (reference, snapshot) => {
        if (changed || reference.path !== schedulePath) return null;
        changed = true;
        const schedule = snapshot.data();
        const occurrences = schedule.occurrences.map((row) => ({ ...row, name: "Rescheduled Service Details" }));
        return new Proxy(snapshot, { get(target, property) {
          if (property === "data") return () => ({ ...schedule, occurrences });
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        } });
      },
    });
    const result = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
      action, claimToken: action.claimToken, mode: "live", runId: "content-fence", now: dueNow });
    assert.equal(changed, true);
    assert.equal(calls, 0);
    assert.equal(result.skipped, true, JSON.stringify(result));
  } finally {
    await fixture.cleanup();
  }
});

test("delivery uses the current contact and current assignment holder", { skip: !enabled }, async () => {
  const suffix = randomUUID();
  const occurrenceId = `service-${suffix}`;
  const fixture = await createFixture(suffix, {
    assignments: { [occurrenceId]: { "sound::saturday": `reminder-member-${suffix}` } },
    responses: { [occurrenceId]: { "sound::saturday": { memberId: `reminder-member-${suffix}`, response: "accepted" } } },
    occurrence: { occurrenceId, serviceId: "worship-service", serviceIds: ["worship-service"],
      serviceDate: "2026-12-12", startsAt: "2026-12-12T14:00:00.000Z", name: "Sunday Worship" },
  });
  try {
    const contactAction = await createReminderAction(fixture);
    await fixture.db.collection(COLLECTIONS.teamRosterMembers).doc(fixture.memberId).set({ email: "new-address@example.test" }, { merge: true });
    const sent = [];
    const operation = operationFor(fixture, { sendEmail: async (payload) => {
      sent.push(payload);
      return { id: "current-contact" };
    } });
    const contactResult = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
      action: contactAction, claimToken: contactAction.claimToken, mode: "live", runId: "current-contact", now: dueNow });
    assert.equal(contactResult.completed, true, JSON.stringify(contactResult));
    assert.equal(sent[0].to, "new-address@example.test");

    const reassignedAction = await createReminderAction(fixture, { recipientId: fixture.memberId });
    await fixture.db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleId).set({
      assignments: { [occurrenceId]: { "sound::saturday": "new-current-holder" } },
    }, { merge: true });
    const reassigned = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
      action: reassignedAction, claimToken: reassignedAction.claimToken, mode: "live", runId: "reassigned", now: dueNow });
    assert.equal(reassigned.skipped, true);
    assert.equal(sent.length, 1);
  } finally {
    await fixture.cleanup();
  }
});

test("linked volunteers with schedule email disabled are suppressed", { skip: !enabled }, async () => {
  const suffix = randomUUID();
  const occurrenceId = `service-${suffix}`;
  const fixture = await createFixture(suffix, {
    assignments: { [occurrenceId]: { "sound::saturday": `reminder-member-${suffix}` } },
    responses: { [occurrenceId]: { "sound::saturday": { memberId: `reminder-member-${suffix}`, response: "accepted" } } },
    occurrence: { occurrenceId, serviceId: "worship-service", serviceIds: ["worship-service"],
      serviceDate: "2026-12-12", startsAt: "2026-12-12T14:00:00.000Z", name: "Sunday Worship" },
  });
  try {
    await fixture.db.collection(COLLECTIONS.teamRosterMembers).doc(fixture.memberId).set({ userId: "linked-user" }, { merge: true });
    await fixture.db.collection(COLLECTIONS.users).doc("linked-user").set({ churchId: fixture.churchId,
      uid: "linked-user", email: "alex@example.test", disabled: false });
    await fixture.db.collection(COLLECTIONS.memberships).doc(`${fixture.churchId}_linked-user`).set({
      churchId: fixture.churchId, uid: "linked-user", status: "active", notifications: { scheduleAssignments: false },
    });
    const action = await createReminderAction(fixture);
    let calls = 0;
    const operation = operationFor(fixture, { sendEmail: async () => { calls += 1; return { id: "unexpected" }; },
      getUserByUid: async () => ({ uid: "linked-user", email: "alex@example.test", disabled: false }),
      getMembershipForUser: async () => ({ status: "active", notifications: { scheduleAssignments: false } }),
      isNotificationEnabled: (_category, enabledPreference) => enabledPreference !== false });
    const result = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
      action, claimToken: action.claimToken, mode: "live", runId: "preference-disabled", now: dueNow });
    assert.equal(result.skipped, true);
    assert.equal(calls, 0);
  } finally {
    await fixture.cleanup();
  }
});

test("service reminders enforce spacing after related provider acceptance", { skip: !enabled }, async () => {
  const suffix = randomUUID();
  const occurrenceId = `service-${suffix}`;
  const fixture = await createFixture(suffix, {
    assignments: { [occurrenceId]: { "sound::saturday": `reminder-member-${suffix}` } },
    responses: { [occurrenceId]: { "sound::saturday": { memberId: `reminder-member-${suffix}`, response: "accepted" } } },
    occurrence: { occurrenceId, serviceId: "worship-service", serviceIds: ["worship-service"],
      serviceDate: "2026-12-12", startsAt: "2026-12-12T14:00:00.000Z", name: "Sunday Worship" },
  });
  try {
    const evidenceId = `initial-evidence-${suffix}`;
    const assignmentCreatedAt = fixture.publishedAt;
    const assignmentGeneration = hashValue(JSON.stringify([fixture.memberId, assignmentCreatedAt]));
    await fixture.db.collection(COLLECTIONS.notificationDeliveries).doc(evidenceId).set({ churchId: fixture.churchId,
      status: "sent", event: "schedule.assigned", recipientId: fixture.memberId, acceptedMembers: [fixture.memberId],
      subject: fixture.scheduleId,
      occurrence: `${fixture.event.occurrenceId}#sound::saturday`,
      occurrenceId: fixture.event.occurrenceId, cellKey: "sound::saturday",
      assignmentCreatedAt, assignmentGeneration,
      providerAcceptedAt: "2026-12-05T09:00:00.000Z" });
    const action = await createReminderAction(fixture, { initialCoverageByCell: { "sound::saturday": [evidenceId] } });
    let calls = 0;
    const operation = operationFor(fixture, { sendEmail: async () => { calls += 1; return { id: "too-soon" }; } });
    const result = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
      action, claimToken: action.claimToken, mode: "live", runId: "spacing", now: dueNow });
    assert.equal(result.retryAt, "2026-12-06T09:00:00.000Z", JSON.stringify(result));
    assert.equal(result.retryAt, "2026-12-06T09:00:00.000Z");
    assert.equal(calls, 0);
  } finally {
    await fixture.cleanup();
  }
});

test("newly accepted initial and confirmation follow-up deliveries after preparation impose current spacing", { skip: !enabled }, async () => {
  for (const relatedEvent of ["schedule.assigned", "schedule.assignment_confirmation_follow_up"]) {
    const suffix = `${relatedEvent.replaceAll(".", "-")}-${randomUUID()}`;
    const occurrenceId = `service-${suffix}`;
    const fixture = await createFixture(suffix, {
      assignments: { [occurrenceId]: { "sound::saturday": `reminder-member-${suffix}` } },
      responses: { [occurrenceId]: { "sound::saturday": { memberId: `reminder-member-${suffix}`, response: "accepted" } } },
      occurrence: { occurrenceId, serviceId: "worship-service", serviceIds: ["worship-service"],
        serviceDate: "2026-12-12", startsAt: "2026-12-12T14:00:00.000Z", name: "Sunday Worship" },
    });
    try {
      const action = await createReminderAction(fixture);
      let calls = 0;
      const operation = operationFor(fixture, { sendEmail: async () => { calls += 1; return { id: "unexpected" }; } });
      const prepared = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
        action, claimToken: action.claimToken, mode: "execute", runId: "prepare-before-related", now: dueNow });
      assert.equal(prepared.preparedOnly, true, JSON.stringify(prepared));

      const scheduleSnapshot = await fixture.db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleId).get();
      const currentSchedule = scheduleSnapshot.data();
      const assignmentCreatedAt = String(currentSchedule.primaryAssignmentCreatedAt?.[occurrenceId]?.["sound::saturday"] || "");
      const assignmentGeneration = hashValue(JSON.stringify([fixture.memberId, assignmentCreatedAt]));
      const coverage = scheduleAssignmentCoverageRows({ churchId: fixture.churchId, scheduleId: fixture.scheduleId,
        recipientEmail: "alex@example.test", memberId: fixture.memberId,
        slots: [{ occurrenceId, cellKey: "sound::saturday", assignmentCreatedAt, assignmentGeneration }],
        schedule: currentSchedule, hashValue, collections: COLLECTIONS, db: fixture.db,
        event: relatedEvent, coverageRecipient: relatedEvent === "schedule.assigned" ? "alex@example.test" : fixture.memberId })[0];
      const acceptedAt = "2026-12-05T15:00:00.000Z";
      await coverage.ref.set({ churchId: fixture.churchId, status: "sent", event: relatedEvent,
        recipientId: fixture.memberId, acceptedMembers: [fixture.memberId], subject: fixture.scheduleId,
        occurrence: `${occurrenceId}#sound::saturday`, occurrenceId, cellKey: "sound::saturday",
        assignmentCreatedAt, assignmentGeneration, providerAcceptedAt: acceptedAt });
      if (relatedEvent === "schedule.assigned") {
        await fixture.db.collection(COLLECTIONS.notificationIntents).doc(`late-initial-${suffix}`).set({
          churchId: fixture.churchId, teamId: fixture.teamId, scheduleId: fixture.scheduleId,
          sourceId: fixture.scheduleId, sourceType: "team_schedule", recipientId: fixture.memberId,
          intentType: "schedule_assignment_email_notification", channel: "email", status: "sent",
          providerAcceptedAt: acceptedAt,
          assignmentCoverage: [{ id: coverage.id, occurrenceId, coverageOccurrenceId: occurrenceId,
            cellKey: "sound::saturday", assignmentCreatedAt, assignmentGeneration }],
        });
      }
      const delayed = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
        action, claimToken: action.claimToken, mode: "live", runId: `live-after-${relatedEvent}`, now: dueNow });
      assert.equal(delayed.retryAt, "2026-12-06T15:00:00.000Z", JSON.stringify(delayed));
      assert.equal(calls, 0);
    } finally {
      await fixture.cleanup();
    }
  }
});

test("delivery deadline suppresses queued and retryable work but preserves uncertain provider outcomes", { skip: !enabled }, async () => {
  for (const status of ["no-intent", "ready", "retryable_failure", "unknown", "sent"]) {
    const fixture = await createFixture(`deadline-${status}-${randomUUID()}`);
    try {
      const deadline = new Date("2026-12-08T14:00:00.000Z");
      const action = await createReminderAction(fixture, { claimAt: deadline, dueAt: "2026-12-05T14:00:00.000Z" });
      let intentId = "";
      if (status !== "no-intent") {
        intentId = `deadline-intent-${status}-${randomUUID()}`;
        action.reminderIntentId = intentId;
        await fixture.db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId).set({
          reminderIntentId: intentId,
        }, { merge: true });
        await fixture.db.collection(COLLECTIONS.notificationIntents).doc(intentId).set({
          churchId: fixture.churchId, teamId: fixture.teamId, scheduleId: fixture.scheduleId,
          recipientId: fixture.memberId, intentType: "upcoming_service_reminder", channel: "email",
          status: status === "no-intent" ? "ready" : status,
          createdAt: "2026-12-05T14:00:00.000Z", updatedAt: "2026-12-05T14:00:00.000Z",
          ...(status === "retryable_failure" ? { nextAttemptAt: deadline.toISOString() } : {}),
          ...(["unknown", "sent"].includes(status) ? { providerDispatchClaimedAt: "2026-12-05T15:00:00.000Z" } : {}),
          ...(status === "sent" ? { providerAcceptedAt: "2026-12-05T15:00:01.000Z" } : {}),
        });
      }
      let calls = 0;
      const operation = operationFor(fixture, { sendEmail: async () => { calls += 1; return { id: "late" }; } });
      const result = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
        action, claimToken: action.claimToken, mode: "live", runId: `deadline-${status}`, now: () => deadline });
      assert.equal(calls, 0, status);
      if (status === "unknown") {
        assert.equal(result.reviewRequired, true);
        assert.equal((await fixture.db.collection(COLLECTIONS.notificationIntents).doc(intentId).get()).data().status, "unknown");
      } else if (status === "sent") {
        assert.equal(result.completed, true, "late provider acceptance remains authoritative");
        assert.equal((await fixture.db.collection(COLLECTIONS.notificationIntents).doc(intentId).get()).data().status, "sent");
      } else {
        assert.equal(result.skipped, true, JSON.stringify(result));
        if (intentId) assert.equal((await fixture.db.collection(COLLECTIONS.notificationIntents).doc(intentId).get()).data().status, "suppressed");
      }
    } finally {
      await fixture.cleanup();
    }
  }
});

test("spacing that would resume beyond the useful reminder window is suppressed", { skip: !enabled }, async () => {
  const fixture = await createFixture(randomUUID());
  try {
    const occurrenceId = fixture.event.occurrenceId;
    await fixture.db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleId).set({
      responses: { [occurrenceId]: { "sound::saturday": { memberId: fixture.memberId, response: "accepted" } } },
    }, { merge: true });
    const evidenceId = `spacing-cross-deadline-${randomUUID()}`;
    const assignmentCreatedAt = fixture.publishedAt;
    const assignmentGeneration = hashValue(JSON.stringify([fixture.memberId, assignmentCreatedAt]));
    await fixture.db.collection(COLLECTIONS.notificationDeliveries).doc(evidenceId).set({
      churchId: fixture.churchId, subject: fixture.scheduleId, event: "schedule.assigned", status: "sent",
      recipientId: fixture.memberId, acceptedMembers: [fixture.memberId],
      occurrence: `${occurrenceId}#sound::saturday`, providerAcceptedAt: "2026-12-07T20:00:00.000Z",
      occurrenceId, cellKey: "sound::saturday", assignmentCreatedAt, assignmentGeneration,
    });
    const action = await createReminderAction(fixture, { initialCoverageByCell: { "sound::saturday": [evidenceId] },
      claimAt: new Date("2026-12-08T12:00:00.000Z") });
    let calls = 0;
    const operation = operationFor(fixture, { sendEmail: async () => { calls += 1; return { id: "too-late" }; } });
    const result = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
      action, claimToken: action.claimToken, mode: "live", runId: "spacing-window", now: () => new Date("2026-12-08T12:00:00.000Z") });
    assert.equal(result.skipped, true, JSON.stringify(result));
    assert.match(result.reason, /spacing extends beyond the reminder delivery deadline/);
    assert.equal(calls, 0);
  } finally {
    await fixture.cleanup();
  }
});

test("the final transactional dispatch fence rejects a reminder when its window closes", { skip: !enabled }, async () => {
  const fixture = await createFixture(randomUUID());
  let currentTime = dueNow();
  const deadline = new Date("2026-12-08T14:00:00.000Z");
  let calls = 0;
  try {
    await fixture.db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleId).set({ responses: {
      [fixture.event.occurrenceId]: { "sound::saturday": { memberId: fixture.memberId, response: "accepted" } },
    } }, { merge: true });
    const action = await createReminderAction(fixture, { claimAt: currentTime });
    await fixture.db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId).set({
      claimExpiresAt: new Date(deadline.getTime() + 5 * 60_000).toISOString(),
    }, { merge: true });
    const schedulePath = fixture.db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleId).path;
    const operation = operationFor(fixture, {
      onTransactionGet: (reference) => {
        if (reference.path === schedulePath) currentTime = deadline;
        return null;
      },
      sendEmail: async () => { calls += 1; return { id: "must-not-start" }; },
    });
    const result = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
      action, claimToken: action.claimToken, mode: "live", runId: "deadline-at-final-fence",
      now: () => new Date(currentTime) });
    assert.equal(result.skipped, true, JSON.stringify(result));
    assert.equal(calls, 0);
    const intentSnapshot = await fixture.db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", fixture.churchId).get();
    assert.equal(intentSnapshot.size, 1);
    assert.equal(intentSnapshot.docs[0].data().status, "suppressed");
    assert.equal(intentSnapshot.docs[0].data().providerDispatchClaimedAt || null, null);
  } finally {
    await fixture.cleanup();
  }
});

test("a timing update between discovery and final dispatch defers the provider call to the refreshed due time", { skip: !enabled }, async () => {
  const fixture = await createFixture(randomUUID());
  const namespace = randomUUID();
  let updateSettingsAtFence = false;
  let settingsChanged = false;
  let providerCalls = 0;
  try {
    await fixture.db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleId).set({ responses: {
      [fixture.event.occurrenceId]: { "sound::saturday": { memberId: fixture.memberId, response: "accepted" } },
    } }, { merge: true });
    const defaultsRef = fixture.db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(fixture.settingsId);
    const operation = operationFor(fixture, {
      onTransactionGet: async (reference) => {
        if (updateSettingsAtFence && !settingsChanged && reference.path === defaultsRef.path) {
          settingsChanged = true;
          const current = (await defaultsRef.get()).data();
          return { exists: true, data: () => ({ ...current,
            settings: { ...current.settings, upcomingServiceReminderAfterDays: 3 }, revision: 3,
            updatedAt: "2026-12-04T15:00:00.000Z",
            upcomingServiceReminderTimingUpdatedAt: "2026-12-04T15:00:00.000Z",
          }) };
        }
        return null;
      },
      sendEmail: async () => { providerCalls += 1; return { id: "must-wait-for-new-due" }; },
    });
    const { processor } = processorFor(fixture, { namespace, now: dueNow,
      deliverUpcomingServiceReminder: async (args) => {
        updateSettingsAtFence = true;
        return operation.deliver(args);
      } });
    const result = await processor.run({ mode: "live", limit: 10, churchId: fixture.churchId, teamId: fixture.teamId });
    const current = (await defaultsRef.get()).data();
    await defaultsRef.set({ ...current,
      settings: { ...current.settings, upcomingServiceReminderAfterDays: 3 }, revision: 3,
      updatedAt: "2026-12-04T15:00:00.000Z",
      upcomingServiceReminderTimingUpdatedAt: "2026-12-04T15:00:00.000Z",
    });
    assert.equal(settingsChanged, true);
    assert.equal(providerCalls, 0);
    assert.equal(result.summary.retryableFailures, 1, JSON.stringify(result.summary));
    const actionSnapshot = await fixture.db.collection(COLLECTIONS.teamSchedulingActions)
      .where("churchId", "==", fixture.churchId).where("actionType", "==", "upcoming_service_reminder").get();
    assert.equal(actionSnapshot.size, 1);
    assert.equal(actionSnapshot.docs[0].data().state, "retryable_failure");
    assert.equal(actionSnapshot.docs[0].data().nextAttemptAt, "2026-12-09T14:00:00.000Z");
    const intentSnapshot = await fixture.db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", fixture.churchId).get();
    assert.equal(intentSnapshot.size, 1);
    assert.equal(intentSnapshot.docs[0].data().status, "ready");
  } finally {
    await cleanupProcessorState(fixture, namespace);
    await fixture.cleanup();
  }
});

test("immutable initial acceptance survives a later failed attempt and reassignment", { skip: !enabled }, async () => {
  const suffix = randomUUID();
  const occurrenceId = `service-${suffix}`;
  const fixture = await createFixture(suffix, {
    assignments: { [occurrenceId]: { "sound::saturday": `reminder-member-${suffix}` } },
    responses: { [occurrenceId]: { "sound::saturday": { memberId: `reminder-member-${suffix}`, response: "pending" } } },
    occurrence: { occurrenceId, serviceId: "worship-service", serviceIds: ["worship-service"],
      serviceDate: "2026-12-12", startsAt: "2026-12-12T14:00:00.000Z", name: "Sunday Worship" },
  });
  try {
    const evidenceId = `immutable-acceptance-${suffix}`;
    const assignmentCreatedAt = fixture.publishedAt;
    const assignmentGeneration = hashValue(JSON.stringify([fixture.memberId, assignmentCreatedAt]));
    await fixture.db.collection(COLLECTIONS.notificationDeliveries).doc(evidenceId).set({
      churchId: fixture.churchId, subject: fixture.scheduleId, event: "schedule.assigned", status: "failed",
      recipientId: "previous-holder", acceptedMembers: [fixture.memberId],
      occurrence: `${occurrenceId}#sound::saturday`, providerAcceptedAt: "2026-11-30T15:00:00.000Z",
      occurrenceId, cellKey: "sound::saturday", assignmentCreatedAt, assignmentGeneration,
      failureClassification: "later_attempt_failed",
    });
    const action = await createReminderAction(fixture, { initialCoverageByCell: { "sound::saturday": [evidenceId] } });
    const sent = [];
    const operation = operationFor(fixture, { sendEmail: async (payload) => { sent.push(payload); return { id: "accepted-current-holder" }; } });
    const result = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
      action, claimToken: action.claimToken, mode: "live", runId: "immutable-evidence", now: dueNow });
    assert.equal(result.completed, true, JSON.stringify(result));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, "alex@example.test");
    assert.match(sent[0].textBody, /Confirmation needed/);
  } finally {
    await fixture.cleanup();
  }
});

test("measures targeted Firestore reads for one live reminder recipient", { skip: !enabled }, async (t) => {
  const suffix = randomUUID();
  const occurrenceId = `service-${suffix}`;
  const memberId = `reminder-member-${suffix}`;
  const fixture = await createFixture(suffix, {
    responses: { [occurrenceId]: { "sound::saturday": { memberId, response: "accepted" } } },
    occurrence: { occurrenceId, serviceId: "worship-service", serviceIds: ["worship-service"],
      serviceDate: "2026-12-12", startsAt: "2026-12-12T14:00:00.000Z", name: "Sunday Worship" },
  });
  try {
    const action = await createReminderAction(fixture);
    const readMetrics = { directDocumentReads: 0, transactionDocumentReads: 0, queryDocumentReads: 0 };
    const operation = operationFor(fixture, { readMetrics });
    const result = await operation.deliver({ churchId: fixture.churchId, teamId: fixture.teamId,
      action, claimToken: action.claimToken, mode: "live", runId: "read-measurement", now: dueNow });
    assert.equal(result.completed, true, JSON.stringify(result));
    const total = readMetrics.directDocumentReads + readMetrics.transactionDocumentReads + readMetrics.queryDocumentReads;
    t.diagnostic(`one recipient; ${JSON.stringify(readMetrics)}; total counted document reads ${total}`);
    assert.ok(total <= 100, `Expected targeted single-recipient reads below 100, observed ${total}.`);
  } finally {
    await fixture.cleanup();
  }
});

test("overlapping live reminder attempts claim coverage once", { skip: !enabled }, async () => {
  const suffix = randomUUID();
  const occurrenceId = `service-${suffix}`;
  const memberId = `reminder-member-${suffix}`;
  const fixture = await createFixture(suffix, {
    assignments: { [occurrenceId]: { "sound::saturday": memberId } },
    responses: { [occurrenceId]: { "sound::saturday": { memberId, response: "accepted" } } },
    occurrence: { occurrenceId, serviceId: "worship-service", serviceIds: ["worship-service"],
      serviceDate: "2026-12-12", startsAt: "2026-12-12T14:00:00.000Z", name: "Sunday Worship" },
  });
  try {
    const action = await createReminderAction(fixture, { recipientId: memberId });
    let calls = 0;
    const operation = operationFor(fixture, { sendEmail: async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 75));
      return { id: "provider-concurrent-1" };
    } });
    const request = { churchId: fixture.churchId, teamId: fixture.teamId, action,
      claimToken: action.claimToken, mode: "live", now: dueNow };
    const results = await Promise.all([operation.deliver({ ...request, runId: "run-a" }),
      operation.deliver({ ...request, runId: "run-b" })]);
    assert.equal(calls, 1, JSON.stringify(results));
    assert.ok(results.some((result) => result.completed));
    const intents = await fixture.db.collection(COLLECTIONS.notificationIntents).where("churchId", "==", fixture.churchId).get();
    assert.equal(intents.size, 1);
    assert.equal(intents.docs[0].data().intentType, "upcoming_service_reminder");
    assert.equal(intents.docs[0].data().status, "sent");
  } finally {
    await fixture.cleanup();
  }
});
