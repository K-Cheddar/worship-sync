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
import { schedulingSettingsIdFor } from "./schedulingCycles.js";

const enabled = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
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
    revision: 2,
  };
  await Promise.all([
    db.collection(COLLECTIONS.churches).doc(churchId).set({ churchId, name: "Grace Church", status: "active",
      serviceTimeZone: "America/New_York" }),
    db.collection(COLLECTIONS.teams).doc(teamId).set({ teamId, churchId, name: "Media", memberIds: [memberId] }),
    db.collection(COLLECTIONS.teamRosterMembers).doc(memberId).set({ memberId, churchId, firstName: "Alex",
      email: "alex@example.test", status: "active" }),
    db.collection(COLLECTIONS.teamPositions).doc("sound").set({ positionId: "sound", churchId, teamId, name: "Sound" }),
    db.collection(COLLECTIONS.teamPositions).doc("slides").set({ positionId: "slides", churchId, teamId, name: "Slides" }),
    db.collection(COLLECTIONS.teamSchedules).doc(scheduleId).set({ scheduleId, churchId, teamId,
      startDate: event.serviceDate || "2026-12-12", endDate: event.serviceDate || "2026-12-12",
      published: true, publishedAt, updatedAt: "2026-11-25T15:00:00.000Z", occurrences: scheduleOccurrences,
      assignments: normalizedAssignments, responses: normalizedResponses }),
    db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(settingsId).set(defaults),
    db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(overrideId).set({ churchId, teamId,
      scopeType: "team_override", mode: "disabled", automaticUpcomingServiceRemindersMode: "inherit" }),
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

const createReminderAction = async (fixture, { cellKeys = ["sound::saturday"], initialCoverageByCell = {}, recipientId = fixture.memberId } = {}) => {
  const logical = resolveOccurrenceIdentity(fixture.event, "America/New_York");
  const actionId = `reminder-action-${randomUUID()}`;
  const action = {
    actionId, churchId: fixture.churchId, teamId: fixture.teamId, cycleId: "", periodId: "2026-12",
    actionType: "upcoming_service_reminder", scheduleId: fixture.scheduleId, recipientId,
    logicalOccurrenceId: logical.logicalOccurrenceId, occurrenceId: fixture.event.occurrenceId,
    serviceIds: logical.serviceIds, groupId: logical.groupId || null, serviceDate: logical.serviceDate,
    serviceStartAt: fixture.event.startsAt, serviceTimeZone: "America/New_York", dueAt: "2026-12-05T14:00:00.000Z",
    leadDays: 7, publicationAt: fixture.publishedAt,
    reminderActivationBoundaryAt: activatedAt, automationActivationBoundaryAt: automationActivatedAt,
    emailActivationBoundaryAt: emailActivatedAt, teamReminderMode: "inherit", teamActivationBoundaryAt: activatedAt,
    activationBoundaryAt: activatedAt, authorizedCellKeys: cellKeys, initialCoverageByCell,
    followUpCoverageByCell: {}, state: "claimed", enabled: true, claimToken: "action-claim-token",
    claimedAt: dueNow().toISOString(), claimExpiresAt: new Date(dueNow().getTime() + 5 * 60_000).toISOString(),
    attemptCount: 1,
  };
  await fixture.db.collection(COLLECTIONS.teamSchedulingActions).doc(actionId).set(action);
  return action;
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
      metrics.queryDocumentReads += Number(snapshot.size || 0);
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
          if (metrics) metrics.transactionDocumentReads += Array.isArray(snapshot) ? snapshot.length : 1;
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
  isNotificationEnabled = () => true } = {}) => {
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
    emailDeliveryConfigured: true,
    automaticEmailDeliveryEnabled: true,
    renderScheduleAssignmentEmail,
    buildAssignmentResponseUrl: () => "https://example.test/respond/signed-token",
    appBaseUrl: "https://example.test",
  });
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

test("late publication and late assignment creation are not backfilled", { skip: !enabled }, async () => {
  for (const scenario of ["published-after-due", "assignment-after-due"]) {
    const fixture = await createFixture(`${scenario}-${randomUUID()}`);
    const namespace = randomUUID();
    try {
      await fixture.db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleId).set(scenario === "published-after-due"
        ? { publishedAt: "2026-12-05T15:00:00.000Z", updatedAt: "2026-12-05T15:00:00.000Z" }
        : { updatedAt: "2026-12-06T15:00:00.000Z" }, { merge: true });
      const processor = createSchedulingAutomationProcessor({
        firestore: fixture.db, collections: COLLECTIONS, createAvailabilityRequest: async () => ({ formId: "unused" }),
        deliverUpcomingServiceReminder: async () => { throw new Error("Late work must not dispatch."); },
        now: () => new Date("2026-12-07T16:00:00.000Z"), processorStateNamespace: namespace,
        logger: { info() {}, error() {} },
      });
      const result = await processor.run({ mode: "execute", limit: 10 });
      const reminders = await fixture.db.collection(COLLECTIONS.teamSchedulingActions)
        .where("churchId", "==", fixture.churchId).where("actionType", "==", "upcoming_service_reminder").get();
      assert.equal(reminders.size, 0, scenario);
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
    await fixture.db.collection(COLLECTIONS.notificationDeliveries).doc(evidenceId).set({ churchId: fixture.churchId,
      status: "sent", event: "schedule.assigned", recipientId: memberId, acceptedMembers: [memberId],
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
    await fixture.db.collection(COLLECTIONS.notificationDeliveries).doc(evidenceId).set({ churchId: fixture.churchId,
      status: "sent", event: "schedule.assigned", recipientId: fixture.memberId, acceptedMembers: [fixture.memberId],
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
