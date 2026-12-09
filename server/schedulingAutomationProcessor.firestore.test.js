process.env.FIREBASE_PROJECT_ID = "";
process.env.FIREBASE_CLIENT_EMAIL = "";
process.env.FIREBASE_PRIVATE_KEY = "";

import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { createSchedulingAutomationProcessor } from "./schedulingAutomationProcessor.js";
import { planSchedulingCycle, resolveEffectiveSchedulingSettings, schedulingSettingsIdFor } from "./schedulingCycles.js";
import { combinePublishedScheduleNotificationResults } from "./schedulingPublishedScheduleNotification.js";

const enabled = (process.env.WORSHIPSYNC_SERVER_TEST_MODE === "emulator" && Boolean(process.env.FIRESTORE_EMULATOR_HOST));
const COLLECTIONS = {
  churches: "churches",
  teams: "teams",
  teamSchedules: "teamSchedules",
  teamSchedulingAutomationSettings: "teamSchedulingAutomationSettings",
  teamSchedulingCycles: "teamSchedulingCycles",
  teamSchedulingActions: "teamSchedulingActions",
    teamSchedulingProcessorState: "teamSchedulingProcessorState",
};
const settings = {
  frequency: "monthly",
  preparationDay: 24,
  availabilityRequestLeadDays: 60,
  followUpAfterDays: 3,
  leaderSummaryAfterDays: 3,
  availabilityResponseLeadDays: 14,
  localExecutionTime: "09:00",
  publicationPolicy: "manual",
};
const fixedNow = () => new Date("2026-12-01T16:00:00.000Z");

const createFixture = async (suffix) => {
  const app = initializeApp({ projectId: "demo-worshipsync" }, `scheduling-processor-${suffix}`);
  const db = getFirestore(app);
  const churchId = `processor-church-${suffix}`;
  const teamId = `processor-team-${suffix}`;
  const settingsId = schedulingSettingsIdFor({ churchId });
  const activationAt = "2026-11-24T14:00:00.000Z";
  await db.collection(COLLECTIONS.churches).doc(churchId).set({ churchId, status: "active", serviceTimeZone: "America/New_York" });
  await db.collection(COLLECTIONS.teams).doc(teamId).set({ teamId, churchId, name: "Media", archivedAt: null });
  await db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(settingsId).set({
    settingsId, churchId, teamId: null, scopeType: "church_defaults", settings,
    availabilityAutomationEnabled: true, availabilityFormCreationEnabled: true,
    availabilityAutomationActivatedAt: activationAt, notificationDeliveryEnabled: false, revision: 1,
  });
  const cleanup = async () => {
    for (const collection of [COLLECTIONS.teamSchedulingActions, COLLECTIONS.teamSchedulingCycles,
      COLLECTIONS.teamSchedulingAutomationSettings, COLLECTIONS.teams]) {
      const rows = await db.collection(collection).where("churchId", "==", churchId).get();
      await Promise.all(rows.docs.map((doc) => doc.ref.delete()));
    }
    const cursorRows = await db.collection(COLLECTIONS.teamSchedulingProcessorState).where("namespace", "==", suffix).get();
    await Promise.all(cursorRows.docs.map((doc) => doc.ref.delete()));
    await db.collection(COLLECTIONS.churches).doc(churchId).delete();
    await db.terminate();
    await deleteApp(app);
  };
  return { app, db, churchId, teamId, activationAt, namespace: suffix, cleanup };
};

const processorFor = ({ db, createAvailabilityRequest, now = fixedNow, limits, processorStateNamespace = "global" }) => createSchedulingAutomationProcessor({
  firestore: db,
  collections: COLLECTIONS,
  createAvailabilityRequest,
  now,
  limits,
  processorStateNamespace,
  logger: { info() {}, error() {} },
});

const scopedRun = (fixture, processor, mode = "execute") => processor.run({
  mode,
  churchId: fixture.churchId,
  teamId: fixture.teamId,
  periodId: "2027-02",
  limit: 10,
});

test("Firestore processor dry run is read-only and concurrent runs create one cycle and claim once", { skip: !enabled }, async () => {
  const fixture = await createFixture(randomUUID());
  let calls = 0;
  let markProviderEntered;
  const providerEntered = new Promise((resolve) => { markProviderEntered = resolve; });
  let releaseProvider;
  const providerGate = new Promise((resolve) => { releaseProvider = resolve; });
  let firstRun;
  const processor = processorFor({
    db: fixture.db,
    processorStateNamespace: fixture.namespace,
    createAvailabilityRequest: async (requestOptions = {}) => {
      if (requestOptions.dryRun) return { formId: "preview-form-id", recipientCount: 4, skippedRecipientCount: 1 };
      calls += 1;
      markProviderEntered();
      await providerGate;
      return { formId: "stable-form-id", recipientCount: 4, skippedRecipientCount: 1 };
    },
  });
  try {
    const dryRun = await scopedRun(fixture, processor, "dry-run");
    assert.equal(dryRun.summary.cyclesCreated, 1);
    assert.equal(dryRun.actions.length, 6);
    assert.equal((await fixture.db.collection(COLLECTIONS.teamSchedulingCycles).where("churchId", "==", fixture.churchId).get()).size, 0);
    assert.equal((await fixture.db.collection(COLLECTIONS.teamSchedulingActions).where("churchId", "==", fixture.churchId).get()).size, 0);

    firstRun = scopedRun(fixture, processor);
    await providerEntered;
    const second = await scopedRun(fixture, processor);
    assert.equal(second.skipped, true, "the second run starts after the first has entered its provider callback");
    releaseProvider();
    const first = await firstRun;
    const cycles = await fixture.db.collection(COLLECTIONS.teamSchedulingCycles).where("churchId", "==", fixture.churchId).get();
    const actionRows = await fixture.db.collection(COLLECTIONS.teamSchedulingActions).where("churchId", "==", fixture.churchId).get();
    assert.equal(calls, 1, JSON.stringify({ calls, first: first.summary, second: second.summary,
      actions: actionRows.docs.map((doc) => ({ actionType: doc.data().actionType, state: doc.data().state,
        claimTokenPresent: Boolean(doc.data().claimToken), lastError: doc.data().lastError })) }));
    assert.equal(cycles.size, 1);
    assert.equal(actionRows.size, 8);
    const request = actionRows.docs.map((doc) => doc.data()).find((action) => action.actionType === "availability_request");
    assert.equal(request.state, "completed");
    assert.equal(request.relatedFormId, "stable-form-id");
    assert.equal(cycles.docs[0].data().availabilityFormIds[0], "stable-form-id");
    assert.equal(first.summary.completed + second.summary.completed, 1);
    assert.equal(first.summary.waitingForDelivery + second.summary.waitingForDelivery, 0);
    assert.equal(first.summary.reviewRequired + second.summary.reviewRequired, 0);
    assert.notEqual(first.skipped, true);
    const waitingActions = actionRows.docs.map((doc) => doc.data()).filter((action) =>
      ["availability_follow_up", "leader_summary"].includes(action.actionType));
    assert.equal(waitingActions.length, 2);
    assert.ok(waitingActions.every((action) => action.state === "pending" && action.enabled === false));

    const leaseRef = fixture.db.collection(COLLECTIONS.teamSchedulingProcessorState)
      .doc(`${fixture.namespace}-execution-lease`);
    const releasedLease = await leaseRef.get();
    assert.equal(releasedLease.data().state, "released");
    await leaseRef.set({ namespace: fixture.namespace, state: "claimed", leaseToken: "expired-token",
      runId: "expired-run", leaseUntil: "2026-11-30T00:00:00.000Z" });
    const recovered = await scopedRun(fixture, processor);
    assert.equal(recovered.expiredExecutionLeaseRecovered, true);
    assert.equal((await leaseRef.get()).data().state, "released");
  } finally {
    releaseProvider();
    await firstRun?.catch(() => undefined);
    await fixture.cleanup();
  }
});

test("Firestore processor preserves partial Both-channel progress and the terminal channel review state", { skip: !enabled }, async () => {
  const fixture = await createFixture(randomUUID());
  let currentTime = fixedNow();
  let smsIsPending = true;
  const action = {
    actionId: `published-both-${fixture.namespace}`, churchId: fixture.churchId, teamId: fixture.teamId,
    periodId: "2027-02", cycleId: "", actionType: "published_schedule_assignment_notification",
    dueAt: "2026-12-01T15:00:00.000Z", nextAttemptAt: null, enabled: true, state: "pending",
    attemptCount: 0, notificationChannels: { email: true, sms: true },
  };
  const reviewAction = { ...action, actionId: `${action.actionId}-review` };
  const actionRef = fixture.db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId);
  await actionRef.set(action);
  const reviewActionRef = fixture.db.collection(COLLECTIONS.teamSchedulingActions).doc(reviewAction.actionId);
  await reviewActionRef.set(reviewAction);
  const processor = createSchedulingAutomationProcessor({
    firestore: fixture.db, collections: COLLECTIONS,
    createAvailabilityRequest: async () => ({ formId: "unused" }),
    deliverPublishedScheduleNotification: async ({ action: currentAction, now }) => {
      const needsEmailReview = currentAction.actionId === reviewAction.actionId;
      return combinePublishedScheduleNotificationResults({
      emailSelected: true,
      smsSelected: true,
      email: { completed: !needsEmailReview, reviewRequired: needsEmailReview, acceptedCount: 4,
        lifecycle: needsEmailReview ? "published_schedule_email_review_required" : "published_schedule_email_complete" },
      sms: smsIsPending
        ? { completed: false, retryAt: new Date(now().getTime() + 30_000).toISOString(),
          smsPendingCount: 1, smsAcceptedCount: 2, smsAcceptedSegmentCount: 2,
          lifecycle: "published_schedule_sms_pending" }
        : { completed: true, smsPendingCount: 0, smsAcceptedCount: 4, smsAcceptedSegmentCount: 4,
          lifecycle: "published_schedule_sms_complete" },
      });
    },
    now: () => new Date(currentTime), processorStateNamespace: fixture.namespace,
    logger: { info() {}, error() {} },
  });
  try {
    await processor.run({ mode: "live", churchId: fixture.churchId, teamId: fixture.teamId,
      periodId: "2027-02", limit: 10 });
    let saved = (await actionRef.get()).data();
    assert.equal(saved.state, "retryable_failure");
    assert.equal(saved.result.lifecycle, "published_schedule_notifications_pending");
    assert.equal(saved.result.emailCompleted, true);
    assert.equal(saved.result.emailLifecycle, "published_schedule_email_complete");
    assert.equal(saved.result.emailAcceptedCount, 4);
    assert.equal(saved.result.smsCompleted, false);
    assert.equal(saved.result.smsPendingCount, 1);
    assert.equal(saved.result.smsAcceptedCount, 2);
    assert.deepEqual(saved.result.reviewRequiredChannels, []);
    const reviewPending = (await reviewActionRef.get()).data();
    assert.equal(reviewPending.state, "retryable_failure");
    assert.equal(reviewPending.result.emailReviewRequired, true);
    assert.deepEqual(reviewPending.result.reviewRequiredChannels, ["email"]);
    assert.equal(reviewPending.result.smsCompleted, false);

    currentTime = new Date(Date.parse(saved.nextAttemptAt) + 1000);
    smsIsPending = false;
    await processor.run({ mode: "live", churchId: fixture.churchId, teamId: fixture.teamId,
      periodId: "2027-02", limit: 10 });
    saved = (await actionRef.get()).data();
    assert.equal(saved.state, "completed");
    assert.equal(saved.result.emailAcceptedCount, 4, "accepted email evidence survives the later SMS completion");
    assert.equal(saved.result.smsCompleted, true);
    assert.equal(saved.result.smsPendingCount, 0);
    assert.equal(saved.result.smsAcceptedCount, 4);
    const reviewFinal = (await reviewActionRef.get()).data();
    assert.equal(reviewFinal.state, "review_required");
    assert.equal(reviewFinal.result.emailReviewRequired, true);
    assert.deepEqual(reviewFinal.result.reviewRequiredChannels, ["email"]);
    assert.equal(reviewFinal.result.smsCompleted, true);
  } finally {
    await fixture.cleanup();
  }
});

test("Firestore processor reclaims an expired action lease and fences the stale owner", { skip: !enabled }, async () => {
  const fixture = await createFixture(randomUUID());
  let currentTime = fixedNow();
  let calls = 0;
  let releaseFirst;
  const firstOperation = new Promise((resolve) => { releaseFirst = resolve; });
  const processor = processorFor({
    db: fixture.db,
    now: () => new Date(currentTime),
    createAvailabilityRequest: async () => {
      calls += 1;
      if (calls === 1) await firstOperation;
      return { formId: "stable-form-id", recipientCount: 4 };
    },
  });
  try {
    const firstRun = scopedRun(fixture, processor);
    for (let attempt = 0; attempt < 40 && calls === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(calls, 1);
    currentTime = new Date(currentTime.getTime() + 14 * 60 * 1000);
    const replacement = await scopedRun(fixture, processor);
    releaseFirst();
    const stale = await firstRun;
    assert.equal(calls, 2);
    assert.equal(replacement.summary.completed, 1);
    assert.equal(stale.summary.staleClaims, 1);
    const actions = await fixture.db.collection(COLLECTIONS.teamSchedulingActions).where("churchId", "==", fixture.churchId).get();
    const request = actions.docs.map((doc) => doc.data()).find((action) => action.actionType === "availability_request");
    assert.equal(request.state, "completed");
    assert.equal(request.claimToken, null);
    assert.equal(request.claimOwner, null);
  } finally {
    releaseFirst?.();
    await fixture.cleanup();
  }
});

test("an isolated expired claim is recovered without cycle discovery", { skip: !enabled }, async () => {
  const fixture = await createFixture(randomUUID());
  const now = fixedNow();
  let calls = 0;
  const defaults = (await fixture.db.collection(COLLECTIONS.teamSchedulingAutomationSettings)
    .doc(schedulingSettingsIdFor({ churchId: fixture.churchId })).get()).data();
  const planned = planSchedulingCycle({ churchId: fixture.churchId, teamId: fixture.teamId,
    periodId: "2027-01", serviceTimeZone: "America/New_York",
    effective: resolveEffectiveSchedulingSettings({ defaults, override: { mode: "inherit" } }),
    createdAt: now.toISOString(), createdBy: null });
  planned.cycle.automationEnabled = true;
  planned.cycle.availabilityFormCreationEnabled = true;
  planned.cycle.activationBoundaryAt = fixture.activationAt;
  const request = planned.actions.find((action) => action.actionType === "availability_request");
  Object.assign(request, { enabled: true, state: "claimed", claimToken: "expired-owner-token",
    claimOwner: "previous-run", claimedAt: "2026-12-01T14:00:00.000Z",
    dueAt: "2026-11-25T14:00:00.000Z", claimExpiresAt: "2026-12-01T15:00:00.000Z", attemptCount: 1 });
  await fixture.db.collection(COLLECTIONS.teamSchedulingCycles).doc(planned.cycle.cycleId).set(planned.cycle);
  await Promise.all(planned.actions.map((action) => fixture.db.collection(COLLECTIONS.teamSchedulingActions)
    .doc(action.actionId).set(action)));
  const processor = processorFor({ db: fixture.db, now: () => now,
    processorStateNamespace: fixture.namespace,
    limits: { churches: 10, teamsPerChurch: 10, maxTeamScopesPerRun: 10, cyclesPerRun: 10,
      actionsPerRun: 10, claimLeaseMs: 300000, maxAttempts: 5, budgetMs: 480000, lookAheadMonths: 0 },
    createAvailabilityRequest: async () => { calls += 1; return { formId: "isolated-form" }; } });
  try {
    const result = await processor.run({ mode: "execute", limit: 10 });
    const saved = (await fixture.db.collection(COLLECTIONS.teamSchedulingActions).doc(request.actionId).get()).data();
    assert.equal(calls, 1);
    assert.equal(result.summary.cyclesCreated, 0);
    assert.equal(result.summary.expiredClaimsRecovered, 1, JSON.stringify({ summary: result.summary,
      dueActionsDiscovered: result.summary.dueActionsDiscovered,
      saved: { state: saved.state, attemptCount: saved.attemptCount, claimExpiresAt: saved.claimExpiresAt } }));
    assert.equal(saved.state, "completed");
    assert.equal(saved.attemptCount, 2);
  } finally {
    await fixture.cleanup();
  }
});

test("cycle discovery stops at its per-run cycle budget and reports remaining work", { skip: !enabled }, async () => {
  const fixture = await createFixture(randomUUID());
  const processor = processorFor({ db: fixture.db, now: fixedNow,
    processorStateNamespace: fixture.namespace,
    limits: { churches: 10, teamsPerChurch: 10, maxTeamScopesPerRun: 10, cyclesPerRun: 1,
      actionsPerRun: 10, claimLeaseMs: 300000, maxAttempts: 5, budgetMs: 480000, lookAheadMonths: 4 },
    createAvailabilityRequest: async () => ({ skipped: true, reason: "test result" }) });
  try {
    const result = await processor.run({ mode: "execute", limit: 10 });
    const cycles = await fixture.db.collection(COLLECTIONS.teamSchedulingCycles)
      .where("churchId", "==", fixture.churchId).get();
    assert.equal(result.summary.cyclesCreated, 1);
    assert.equal(result.summary.discoveryIncomplete, true);
    assert.equal(cycles.size, 1);
  } finally {
    await fixture.cleanup();
  }
});

test("team discovery resumes after a full page before advancing its church cursor", { skip: !enabled }, async () => {
  const fixture = await createFixture(randomUUID());
  await Promise.all(["processor-extra-a", "processor-extra-b"].map((teamId) =>
    fixture.db.collection(COLLECTIONS.teams).doc(`${teamId}-${fixture.namespace}`).set({
      teamId: `${teamId}-${fixture.namespace}`, churchId: fixture.churchId, name: "Media", archivedAt: null,
    })));
  const processor = processorFor({ db: fixture.db, now: fixedNow,
    processorStateNamespace: fixture.namespace,
    limits: { churches: 10, teamsPerChurch: 1, maxTeamScopesPerRun: 10, cyclesPerRun: 10,
      actionsPerRun: 10, claimLeaseMs: 300000, maxAttempts: 5, budgetMs: 480000, lookAheadMonths: 0 },
    createAvailabilityRequest: async () => ({ skipped: true, reason: "test result" }) });
  try {
    const first = await processor.run({ mode: "execute", limit: 10 });
    const second = await processor.run({ mode: "execute", limit: 10 });
    const third = await processor.run({ mode: "execute", limit: 10 });
    assert.equal(first.summary.teamsExamined, 1);
    assert.equal(second.summary.teamsExamined, 1);
    assert.equal(third.summary.teamsExamined, 1);
    assert.equal(first.summary.discoveryIncomplete, true);
    assert.equal(second.summary.discoveryIncomplete, true);
    assert.equal(third.summary.discoveryIncomplete, false);
  } finally {
    await fixture.cleanup();
  }
});

test("cycle rediscovery preserves retry timing and exhausts repeated transient failures", { skip: !enabled }, async () => {
  const fixture = await createFixture(randomUUID());
  let currentTime = fixedNow();
  let calls = 0;
  const processor = processorFor({ db: fixture.db, now: () => new Date(currentTime),
    processorStateNamespace: fixture.namespace,
    limits: { churches: 10, teamsPerChurch: 10, maxTeamScopesPerRun: 10, cyclesPerRun: 10,
      actionsPerRun: 10, claimLeaseMs: 300000, maxAttempts: 3, budgetMs: 480000, lookAheadMonths: 4 },
    createAvailabilityRequest: async () => {
      calls += 1;
      throw Object.assign(new Error("temporary Firestore failure"), { code: "UNAVAILABLE" });
    } });
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await scopedRun(fixture, processor);
      const cycleId = (await fixture.db.collection(COLLECTIONS.teamSchedulingCycles)
        .where("churchId", "==", fixture.churchId).get()).docs[0].id;
      const cycle = (await fixture.db.collection(COLLECTIONS.teamSchedulingCycles).doc(cycleId).get()).data();
      const cycleActions = await Promise.all(cycle.plannedActionIds.map((id) =>
        fixture.db.collection(COLLECTIONS.teamSchedulingActions).doc(id).get()));
      const requestSnapshot = cycleActions.find((snapshot) => snapshot.data()?.actionType === "availability_request");
      const request = requestSnapshot.data();
      if (attempt < 2) {
        assert.equal(request.state, "retryable_failure");
        assert.ok(request.nextAttemptAt);
        currentTime = new Date(Date.parse(request.nextAttemptAt) + 1000);
      }
    }
    const actions = await fixture.db.collection(COLLECTIONS.teamSchedulingActions).where("churchId", "==", fixture.churchId).get();
    const request = actions.docs.map((doc) => doc.data()).find((action) => action.actionType === "availability_request");
    assert.equal(calls, 3);
    assert.equal(request.state, "review_required");
    assert.equal(request.attemptCount, 3);
    assert.equal(request.nextAttemptAt, null);
  } finally {
    await fixture.cleanup();
  }
});

test("email rediscovery preserves a future retry and an active claim across live and non-delivery runs", { skip: !enabled }, async () => {
  const fixture = await createFixture(randomUUID());
  const defaultsRef = fixture.db.collection(COLLECTIONS.teamSchedulingAutomationSettings)
    .doc(schedulingSettingsIdFor({ churchId: fixture.churchId }));
  await defaultsRef.set({ availabilityEmailDeliveryEnabled: true,
    availabilityEmailDeliveryActivatedAt: fixture.activationAt }, { merge: true });
  const defaults = (await defaultsRef.get()).data();
  const planned = planSchedulingCycle({ churchId: fixture.churchId, teamId: fixture.teamId,
    periodId: "2027-02", serviceTimeZone: "America/New_York",
    effective: resolveEffectiveSchedulingSettings({ defaults, override: { mode: "inherit" } }),
    createdAt: fixedNow().toISOString(), createdBy: null });
  Object.assign(planned.cycle, { automationEnabled: true, availabilityFormCreationEnabled: true,
    activationBoundaryAt: fixture.activationAt });
  const request = planned.actions.find((action) => action.actionType === "availability_request");
  Object.assign(request, { state: "completed", enabled: false, relatedFormId: "existing-form" });
  const email = planned.actions.find((action) => action.actionType === "availability_email_delivery");
  Object.assign(email, { state: "retryable_failure", enabled: true, relatedFormId: "existing-form",
    nextAttemptAt: "2026-12-01T17:00:00.000Z", attemptCount: 2, lastError: "provider retry",
    deliveryAuthorization: { kind: "automatic", authorizedAt: fixture.activationAt,
      activationBoundaryAt: fixture.activationAt, authorizedBy: null } });
  await fixture.db.collection(COLLECTIONS.teamSchedulingCycles).doc(planned.cycle.cycleId).set(planned.cycle);
  await Promise.all(planned.actions.map((action) => fixture.db.collection(COLLECTIONS.teamSchedulingActions)
    .doc(action.actionId).set(action)));
  let sends = 0;
  const processor = createSchedulingAutomationProcessor({ firestore: fixture.db, collections: COLLECTIONS,
    createAvailabilityRequest: async () => { throw new Error("must not recreate form"); },
    deliverAvailabilityEmails: async () => { sends += 1; return { completed: true }; },
    automaticEmailDeliveryEnabled: true, emailDeliveryConfigured: true, now: fixedNow,
    processorStateNamespace: fixture.namespace, logger: { info() {}, error() {} } });
  const ref = fixture.db.collection(COLLECTIONS.teamSchedulingActions).doc(email.actionId);
  try {
    await scopedRun(fixture, processor, "live");
    let saved = (await ref.get()).data();
    assert.equal(saved.enabled, true);
    assert.equal(saved.nextAttemptAt, email.nextAttemptAt);
    assert.equal(saved.attemptCount, 2);
    assert.equal(saved.lastError, "provider retry");
    await scopedRun(fixture, processor, "execute");
    saved = (await ref.get()).data();
    assert.equal(saved.enabled, true);
    assert.equal(saved.nextAttemptAt, email.nextAttemptAt);
    await ref.set({ state: "claimed", claimToken: "owner-token", claimOwner: "owner",
      claimExpiresAt: "2026-12-01T17:00:00.000Z" }, { merge: true });
    await scopedRun(fixture, processor, "live");
    saved = (await ref.get()).data();
    assert.equal(saved.enabled, true);
    assert.equal(saved.state, "claimed");
    assert.equal(saved.claimToken, "owner-token");
    assert.equal(saved.claimExpiresAt, "2026-12-01T17:00:00.000Z");
    assert.equal(sends, 0);
  } finally {
    await fixture.cleanup();
  }
});

test("an availability email exception does not prevent its selected SMS channel from running", { skip: !enabled }, async () => {
  const fixture = await createFixture(randomUUID());
  const defaultsRef = fixture.db.collection(COLLECTIONS.teamSchedulingAutomationSettings)
    .doc(schedulingSettingsIdFor({ churchId: fixture.churchId }));
  await defaultsRef.set({ availabilityEmailDeliveryEnabled: true,
    availabilityEmailDeliveryActivatedAt: fixture.activationAt,
    availabilityRequestNotificationChannel: "both", availabilityRequestNotificationChannelRevision: 1,
    availabilityFollowUpNotificationChannel: "both", availabilityFollowUpNotificationChannelRevision: 1,
    automaticSmsDeliveryEnabled: true, automaticSmsDeliveryActivatedAt: fixture.activationAt,
    automaticSmsDeliveryAuthorizedAt: fixture.activationAt, automaticSmsDeliveryAuthorizedBy: "admin-a",
    automaticSmsDeliveryAuthorizationRevision: 1 }, { merge: true });
  const defaults = (await defaultsRef.get()).data();
  const planned = planSchedulingCycle({ churchId: fixture.churchId, teamId: fixture.teamId,
    periodId: "2027-02", serviceTimeZone: "America/New_York",
    effective: resolveEffectiveSchedulingSettings({ defaults, override: { mode: "inherit" } }),
    createdAt: fixedNow().toISOString(), createdBy: null });
  Object.assign(planned.cycle, { automationEnabled: true, availabilityFormCreationEnabled: true,
    activationBoundaryAt: fixture.activationAt, availabilityFormIds: ["existing-form"] });
  const request = planned.actions.find((action) => action.actionType === "availability_request");
  Object.assign(request, { state: "completed", enabled: false, relatedFormId: "existing-form" });
  const emailAction = planned.actions.find((action) => action.actionType === "availability_email_delivery");
  Object.assign(emailAction, { state: "pending", enabled: true, relatedFormId: "existing-form",
    dueAt: new Date(fixedNow().getTime() - 60_000).toISOString(),
    deliveryAuthorization: { kind: "automatic", authorizedAt: fixture.activationAt,
      activationBoundaryAt: fixture.activationAt, authorizedBy: null } });
  for (const action of planned.actions.filter((row) => ["availability_follow_up", "leader_summary"].includes(row.actionType))) {
    Object.assign(action, { state: "completed", enabled: false });
  }
  await fixture.db.collection(COLLECTIONS.teamSchedulingCycles).doc(planned.cycle.cycleId).set(planned.cycle);
  await Promise.all(planned.actions.map((action) => fixture.db.collection(COLLECTIONS.teamSchedulingActions)
    .doc(action.actionId).set(action)));
  let emailCalls = 0;
  let smsCalls = 0;
  const processor = createSchedulingAutomationProcessor({ firestore: fixture.db, collections: COLLECTIONS,
    createAvailabilityRequest: async () => { throw new Error("must not recreate form"); },
    deliverAvailabilityEmails: async () => { emailCalls += 1; throw new Error("Email provider temporarily unavailable."); },
    deliverAvailabilitySms: async () => { smsCalls += 1; return { completed: true, smsAcceptedCount: 1 }; },
    automaticEmailDeliveryEnabled: true, emailDeliveryConfigured: true,
    now: fixedNow, processorStateNamespace: fixture.namespace, logger: { info() {}, error() {} } });
  try {
    await processor.run({ mode: "live", churchId: fixture.churchId,
      teamId: fixture.teamId, periodId: "2027-02", limit: 10 });
    assert.equal(emailCalls, 1);
    assert.equal(smsCalls, 1);
    const saved = (await fixture.db.collection(COLLECTIONS.teamSchedulingActions).doc(emailAction.actionId).get()).data();
    assert.equal(saved.state, "retryable_failure");
    assert.ok(saved.nextAttemptAt);
    assert.equal(saved.result.channels.sms.smsAcceptedCount, 1);
  } finally {
    await fixture.cleanup();
  }
});

test("an expired claim at the attempt limit is disabled for leader review", { skip: !enabled }, async () => {
  const fixture = await createFixture(randomUUID());
  const now = fixedNow();
  const defaults = (await fixture.db.collection(COLLECTIONS.teamSchedulingAutomationSettings)
    .doc(schedulingSettingsIdFor({ churchId: fixture.churchId })).get()).data();
  const planned = planSchedulingCycle({ churchId: fixture.churchId, teamId: fixture.teamId,
    periodId: "2027-02", serviceTimeZone: "America/New_York",
    effective: resolveEffectiveSchedulingSettings({ defaults, override: { mode: "inherit" } }),
    createdAt: now.toISOString(), createdBy: null });
  planned.cycle.automationEnabled = true;
  planned.cycle.availabilityFormCreationEnabled = true;
  planned.cycle.activationBoundaryAt = fixture.activationAt;
  const request = planned.actions.find((action) => action.actionType === "availability_request");
  Object.assign(request, { enabled: true, state: "claimed", claimToken: "exhausted-owner",
    claimOwner: "interrupted-run", claimedAt: "2026-12-01T14:00:00.000Z",
    claimExpiresAt: "2026-12-01T15:00:00.000Z", attemptCount: 5 });
  await fixture.db.collection(COLLECTIONS.teamSchedulingCycles).doc(planned.cycle.cycleId).set(planned.cycle);
  await Promise.all(planned.actions.map((action) => fixture.db.collection(COLLECTIONS.teamSchedulingActions)
    .doc(action.actionId).set(action)));
  let calls = 0;
  const processor = processorFor({ db: fixture.db, now: () => now,
    limits: { churches: 10, teamsPerChurch: 10, maxTeamScopesPerRun: 10, cyclesPerRun: 10,
      actionsPerRun: 10, claimLeaseMs: 300000, maxAttempts: 5, budgetMs: 480000, lookAheadMonths: 0 },
    createAvailabilityRequest: async () => { calls += 1; return { formId: "should-not-run" }; } });
  try {
    const result = await processor.run({ mode: "execute", churchId: fixture.churchId,
      teamId: fixture.teamId, periodId: "2027-02", limit: 10 });
    const saved = (await fixture.db.collection(COLLECTIONS.teamSchedulingActions).doc(request.actionId).get()).data();
    assert.equal(calls, 0);
    assert.equal(saved.state, "review_required");
    assert.equal(saved.enabled, false);
    assert.equal(saved.attemptCount, 5);
    assert.equal(result.summary.reviewRequired, 1);
  } finally {
    await fixture.cleanup();
  }
});

test("existing due work is processed before a constrained discovery budget", { skip: !enabled }, async () => {
  const fixture = await createFixture(randomUUID());
  const baseTime = fixedNow();
  let actionStarted = false;
  const now = () => new Date(baseTime.getTime() + (actionStarted ? 3000 : 0));
  const defaults = (await fixture.db.collection(COLLECTIONS.teamSchedulingAutomationSettings)
    .doc(schedulingSettingsIdFor({ churchId: fixture.churchId })).get()).data();
  const planned = planSchedulingCycle({ churchId: fixture.churchId, teamId: fixture.teamId,
    periodId: "2027-02", serviceTimeZone: "America/New_York",
    effective: resolveEffectiveSchedulingSettings({ defaults, override: { mode: "inherit" } }),
    createdAt: baseTime.toISOString(), createdBy: null });
  planned.cycle.automationEnabled = true;
  planned.cycle.availabilityFormCreationEnabled = true;
  planned.cycle.activationBoundaryAt = fixture.activationAt;
  const request = planned.actions.find((action) => action.actionType === "availability_request");
  Object.assign(request, { enabled: true, state: "pending", dueAt: baseTime.toISOString() });
  await fixture.db.collection(COLLECTIONS.teamSchedulingCycles).doc(planned.cycle.cycleId).set(planned.cycle);
  await Promise.all(planned.actions.map((action) => fixture.db.collection(COLLECTIONS.teamSchedulingActions)
    .doc(action.actionId).set(action)));
  let calls = 0;
  const processor = processorFor({ db: fixture.db, now,
    limits: { churches: 10, teamsPerChurch: 10, maxTeamScopesPerRun: 10, cyclesPerRun: 10,
      actionsPerRun: 10, claimLeaseMs: 300000, maxAttempts: 5, budgetMs: 2000, lookAheadMonths: 0 },
    createAvailabilityRequest: async () => {
      calls += 1;
      actionStarted = true;
      return { formId: "due-action-form" };
    } });
  try {
    const result = await processor.run({ mode: "execute", churchId: fixture.churchId,
      teamId: fixture.teamId, periodId: "2027-02", limit: 10 });
    assert.equal(calls, 1);
    assert.equal(result.summary.completed, 1);
    assert.equal(result.summary.discoveryIncomplete, true);
  } finally {
    await fixture.cleanup();
  }
});
