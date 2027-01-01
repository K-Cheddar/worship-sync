import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createScheduleCommunicationContentSnapshot, scheduleCommunicationContentForCoverage } from "./scheduleCommunicatedState.js";
import {
  acceptScheduleAssignmentEmail,
  acceptLateScheduleAssignmentEmailReceipt,
  acceptedScheduleAssignmentCoveragePatch,
  claimScheduleAssignmentEmail,
  confirmScheduleAssignmentEmailDispatch,
  finishScheduleAssignmentEmail,
  isScheduleAssignmentCoverageAccepted,
  isScheduleAssignmentCoverageAcceptedForChannel,
  isAuthorizedInitialPublicationChannelHandoff,
  rearmSuppressedScheduleAssignmentEmailForManual,
  scheduleAssignmentEmailIdentity,
  scheduleAssignmentReservationRows,
  claimScheduleAssignmentReservations,
  updateScheduleAssignmentReservationState,
} from "./scheduleAssignmentEmailDelivery.js";
import { recoverExpiredSchedulingEmailLease } from "./schedulingEmailIntentLifecycle.js";

const hashValue = (value) => createHash("sha256").update(String(value)).digest("hex");

test("coverage projection preserves dispatch order and content identity excludes delivery metadata", () => {
  const coverage = { occurrenceId: "service", coverageOccurrenceId: "service", cellKey: "camera::0",
    assignmentGeneration: "generation-1" };
  const base = { recipientId: "member", channel: "email", purpose: "schedule_assignment_email_notification",
    templateVersion: "schedule-assignment-email-v1", messageFingerprint: hashValue("schedule message"),
    assignments: [{ recipientId: "member", occurrenceId: "service", cellKey: "camera::0",
      positionId: "camera", positionName: "Camera 1", assignmentGeneration: "generation-1" }] };
  const first = scheduleCommunicationContentForCoverage({ ...createScheduleCommunicationContentSnapshot(base),
    dispatchedAt: "2026-12-01T10:00:00.000Z" }, coverage);
  const later = scheduleCommunicationContentForCoverage({ ...createScheduleCommunicationContentSnapshot(base),
    dispatchedAt: "2026-12-01T11:00:00.000Z", acceptedAt: "2026-12-01T12:00:00.000Z" }, coverage);
  assert.equal(first.dispatchedAt, "2026-12-01T10:00:00.000Z");
  assert.equal(later.dispatchedAt, "2026-12-01T11:00:00.000Z");
  assert.equal(first.contentFingerprint, later.contentFingerprint,
    "dispatch and provider receipt metadata do not change communicated content identity");
});

test("older accepted assignment receipts cannot replace accepted removals for email or SMS", () => {
  const coverage = { occurrenceId: "service", coverageOccurrenceId: "service", cellKey: "camera::0",
    assignmentGeneration: "generation-1" };
  for (const channel of ["email", "sms"]) {
    const makeContent = ({ purpose, assignmentStatus = "assigned", positionName = "Camera 1", dispatchedAt }) => {
      const snapshot = createScheduleCommunicationContentSnapshot({ recipientId: "member", channel, purpose,
        templateVersion: `${channel}-v1`, messageFingerprint: hashValue(`${channel}|${purpose}|${positionName}`),
        assignments: [{ recipientId: "member", occurrenceId: "service", cellKey: "camera::0",
          positionId: "camera", positionName, assignmentGeneration: "generation-1", assignmentStatus }] });
      return scheduleCommunicationContentForCoverage({ ...snapshot, dispatchedAt }, coverage);
    };
    const removal = makeContent({ purpose: "schedule_change_assignment_removal", assignmentStatus: "removed",
      dispatchedAt: "2026-12-01T11:00:00.000Z" });
    const olderAssignment = makeContent({ purpose: "schedule_assignment_email_notification",
      dispatchedAt: "2026-12-01T10:00:00.000Z" });
    const current = { assignmentGeneration: "generation-1", communicatedContentByChannel: { [channel]: removal } };
    const result = acceptedScheduleAssignmentCoveragePatch({ current, recipientId: "member", channel,
      purpose: olderAssignment.purpose, event: "schedule.assigned", intentId: `intent-${channel}`,
      attemptId: `attempt-${channel}`, providerMessageId: `provider-${channel}`,
      acceptedAt: "2026-12-01T12:00:00.000Z", communicationContent: olderAssignment });
    const resultingContent = result.communicatedContentByChannel?.[channel] || current.communicatedContentByChannel[channel];
    assert.equal(resultingContent.contentFingerprint, removal.contentFingerprint);
    assert.equal(resultingContent.assignment.assignmentStatus, "removed");
    assert.equal(result.acceptedReceipts.length, 1, "late provider acceptance remains recorded as a receipt");
  }
});

test("different content with missing or equal dispatch timestamps does not invent an order", () => {
  const coverage = { occurrenceId: "service", coverageOccurrenceId: "service", cellKey: "camera::0",
    assignmentGeneration: "generation-1" };
  const makeContent = (positionName, dispatchedAt) => {
    const snapshot = createScheduleCommunicationContentSnapshot({ recipientId: "member", channel: "email",
      purpose: "schedule_assignment_email_notification", templateVersion: "email-v1",
      messageFingerprint: hashValue(positionName), assignments: [{ recipientId: "member", occurrenceId: "service",
        cellKey: "camera::0", positionId: "camera", positionName, assignmentGeneration: "generation-1" }] });
    return scheduleCommunicationContentForCoverage({ ...snapshot, ...(dispatchedAt ? { dispatchedAt } : {}) }, coverage);
  };
  for (const [currentContent, incoming] of [
    [makeContent("Current", "2026-12-01T11:00:00.000Z"), makeContent("Incoming", "2026-12-01T11:00:00.000Z")],
    [makeContent("Current", "2026-12-01T11:00:00.000Z"), makeContent("Incoming", "")],
    [makeContent("Current", ""), makeContent("Incoming", "2026-12-01T12:00:00.000Z")],
  ]) {
    const result = acceptedScheduleAssignmentCoveragePatch({ current: { assignmentGeneration: "generation-1",
      communicatedContentByChannel: { email: currentContent } }, recipientId: "member", channel: "email",
    purpose: incoming.purpose, event: "schedule.assigned", intentId: hashValue(JSON.stringify(incoming)),
    providerMessageId: hashValue(incoming.contentFingerprint), acceptedAt: "2026-12-01T13:00:00.000Z",
    communicationContent: incoming });
    assert.equal((result.communicatedContentByChannel?.email || currentContent).contentFingerprint,
      currentContent.contentFingerprint);
  }
});

test("assignment coverage stays channel-specific while retaining legacy email evidence", () => {
  const smsAccepted = { status: "sent", recipientId: "member-a", acceptedMembers: ["member-a"], acceptedChannels: ["sms"] };
  assert.equal(isScheduleAssignmentCoverageAcceptedForChannel(smsAccepted, "member-a", "sms"), true);
  assert.equal(isScheduleAssignmentCoverageAcceptedForChannel(smsAccepted, "member-a", "email"), false);
  const bothAccepted = { ...smsAccepted, acceptedChannels: ["sms", "email"] };
  assert.equal(isScheduleAssignmentCoverageAcceptedForChannel(bothAccepted, "member-a", "email"), true);
  assert.equal(isScheduleAssignmentCoverageAcceptedForChannel({ status: "sent" }, "legacy-member", "email"), true);
});

const createMemoryFirestore = () => {
  const documents = new Map();
  let previousTransaction = Promise.resolve();
  const makeRef = (collection, id) => ({
    collection, id,
    async get() {
      const value = documents.get(`${collection}/${id}`);
      return { exists: value !== undefined, id, data: () => value && structuredClone(value) };
    },
    async set(value, options = {}) {
      const key = `${collection}/${id}`;
      documents.set(key, options.merge ? { ...(documents.get(key) || {}), ...structuredClone(value) } : structuredClone(value));
    },
    async create(value) {
      const key = `${collection}/${id}`;
      if (documents.has(key)) throw new Error("already exists");
      documents.set(key, structuredClone(value));
    },
  });
  return {
    collection: (collection) => ({ doc: (id) => makeRef(collection, id) }),
    async runTransaction(operation) {
      const prior = previousTransaction;
      let release;
      previousTransaction = new Promise((resolve) => { release = resolve; });
      await prior;
      try {
        const writes = [];
        const transaction = {
          get: async (ref) => {
            const value = documents.get(`${ref.collection}/${ref.id}`);
            return { exists: value !== undefined, id: ref.id, data: () => value && structuredClone(value) };
          },
          set: (ref, value, options = {}) => writes.push({ kind: "set", ref, value, options }),
          create: (ref, value) => writes.push({ kind: "create", ref, value }),
        };
        const result = await operation(transaction);
        for (const write of writes) {
          const key = `${write.ref.collection}/${write.ref.id}`;
          if (write.kind === "create" && documents.has(key)) throw new Error("already exists");
          documents.set(key, write.kind === "set" && write.options.merge
            ? { ...(documents.get(key) || {}), ...structuredClone(write.value) }
            : structuredClone(write.value));
        }
        return result;
      } finally {
        release();
      }
    },
  };
};

const makeIntent = (overrides = {}) => ({
  churchId: "church",
  scheduleId: "schedule",
  recipientEmail: "volunteer@example.com",
  recipientId: "member",
  status: "ready",
  attemptCount: 0,
  ...overrides,
});

const makeCoverage = (db, id = "slot") => [{
  ref: db.collection("notificationDeliveries").doc(id),
  id,
  deliveryKey: `schedule.assigned:${id}`,
  occurrenceId: "service",
  cellKey: "position::0",
}];

const timestamp = () => "2026-11-30T12:00:00.000Z";
const now = () => new Date(timestamp());

test("overlapping manual or automatic claims cannot both acquire the same assignment slot", async () => {
  const db = createMemoryFirestore();
  const coverageRows = makeCoverage(db);
  const firstRef = db.collection("notificationIntents").doc("first");
  const secondRef = db.collection("notificationIntents").doc("second");
  await firstRef.set(makeIntent());
  await secondRef.set(makeIntent());

  const claim = (ref, claimToken) => claimScheduleAssignmentEmail({ db, ref, coverageRows,
    recipientId: "member", claimToken, timestamp, now, leaseMs: 60_000 });
  const results = await Promise.all([claim(firstRef, "claim-one"), claim(secondRef, "claim-two")]);

  assert.equal(results.filter((row) => row.terminal === "claimed").length, 1);
  assert.equal(results.filter((row) => row.terminal === "in_progress").length, 1);
  const coverage = await coverageRows[0].ref.get();
  assert.equal(coverage.data().status, "sending");
});

test("transactional assignment reservations serialize cross-channel overlap and permit later reviewed updates", async () => {
  const db = createMemoryFirestore();
  const makeRows = (occurrenceId = "service") => scheduleAssignmentReservationRows({
    churchId: "church", scheduleId: "schedule", memberId: "member", hashValue,
    collections: { notificationDeliveries: "notificationDeliveries" }, db,
    slots: [{ occurrenceId, logicalOccurrenceId: occurrenceId === "service" ? "service-lineage" : `${occurrenceId}-lineage`, cellKey: "camera::0",
      assignmentGeneration: "generation-1" }],
  });
  const rows = makeRows();
  const acceptedEvidenceRef = db.collection("notificationDeliveries").doc("accepted-coverage-evidence");
  const acceptedEvidence = { acceptedReceipts: [{ intentId: "accepted-intent", channel: "email",
    purpose: "schedule_change", providerMessageId: "prior-provider-acceptance", acceptedAt: timestamp() }],
  communicatedContentByChannel: { email: { providerAccepted: true, contentFingerprint: hashValue("prior accepted content") } } };
  await acceptedEvidenceRef.set(acceptedEvidence);
  let arrivals = 0;
  let release;
  const barrier = new Promise((resolve) => { release = resolve; });
  const claim = async (ownerOperationId, channel) => {
    arrivals += 1;
    if (arrivals === 2) release();
    await barrier;
    return claimScheduleAssignmentReservations({ db, rows, ownerOperationId,
      intentId: ownerOperationId, channel, purpose: "schedule_change", timestamp,
      state: "authorized" });
  };
  const [emailClaim, smsClaim] = await Promise.all([claim("review-email", "email"), claim("review-sms", "sms")]);
  assert.equal([emailClaim, smsClaim].filter(Boolean).length, 1,
    "a shared assignment row lets exactly one simultaneous cross-channel authorization through");
  const winner = emailClaim ? "review-email" : "review-sms";
  await updateScheduleAssignmentReservationState({ db, rows, ownerOperationId: winner,
    intentId: winner, state: "accepted", timestamp: timestamp() });
  assert.equal(await claimScheduleAssignmentReservations({ db, rows, ownerOperationId: "later-reviewed-change",
    intentId: "later-reviewed-change", channel: "email", purpose: "schedule_change", timestamp,
    state: "preparing" }), true, "a freshly reviewed update may acquire an accepted responsibility");
  await updateScheduleAssignmentReservationState({ db, rows, ownerOperationId: "later-reviewed-change",
    intentId: "later-reviewed-change", state: "authorized", timestamp: timestamp() });
  const afterReviewedUpdate = (await rows[0].ref.get()).data();
  assert.equal(afterReviewedUpdate.ownerOperationId, "later-reviewed-change");
  assert.deepEqual((await acceptedEvidenceRef.get()).data(), acceptedEvidence,
    "acquiring a reservation for a new reviewed operation leaves the existing accepted communication ledger intact");
  const nonoverlappingRows = makeRows("different-service");
  assert.equal(await claimScheduleAssignmentReservations({ db, rows: nonoverlappingRows,
    ownerOperationId: "nonoverlapping-change", intentId: "nonoverlapping-change",
    channel: "sms", purpose: "schedule_change", timestamp, state: "preparing" }), true);
});

test("email provider gate owns the shared assignment reservation through acceptance", async () => {
  const db = createMemoryFirestore();
  const ref = db.collection("notificationIntents").doc("intent");
  const coverageRows = makeCoverage(db).map((row) => ({ ...row, logicalOccurrenceId: "service-lineage",
    positionId: "camera", assignmentGeneration: "generation-1", assignmentCreatedAt: timestamp() }));
  const reservationRows = scheduleAssignmentReservationRows({ churchId: "church", scheduleId: "schedule",
    memberId: "member", slots: coverageRows, hashValue,
    collections: { notificationDeliveries: "notificationDeliveries" }, db });
  await ref.set(makeIntent({ intentType: "schedule_assignment_email_notification", channel: "email" }));
  const claim = await claimScheduleAssignmentEmail({ db, ref, coverageRows, recipientId: "member",
    claimToken: "send-claim", timestamp, now });
  assert.equal(claim.terminal, "claimed");
  const confirmed = await confirmScheduleAssignmentEmailDispatch({ db, ref, coverageRows: claim.toSendRows,
    claimToken: "send-claim", reservationRows, reservationOwnerOperationId: "initial-operation",
    reservationIntentId: "initial-operation", now });
  assert.equal(confirmed, true);
  assert.equal((await reservationRows[0].ref.get()).data().state, "sending");
  assert.equal(await claimScheduleAssignmentReservations({ db, rows: reservationRows,
    ownerOperationId: "overlapping-sms", intentId: "overlapping-sms", channel: "sms",
    purpose: "schedule_change", timestamp, state: "authorized" }), false);
  assert.equal(await acceptScheduleAssignmentEmail({ db, ref, coverageRows: claim.toSendRows, recipientId: "member",
    claimToken: "send-claim", providerMessageId: "provider-1", timestamp,
    reservationRows, reservationOwnerOperationId: "initial-operation", reservationIntentId: "initial-operation" }), true);
  const acceptedReservation = (await reservationRows[0].ref.get()).data();
  assert.equal(acceptedReservation.state, "accepted");
  assert.equal(acceptedReservation.acceptedAt, timestamp());
  assert.equal(await claimScheduleAssignmentReservations({ db, rows: reservationRows,
    ownerOperationId: "later-reviewed-change", intentId: "later-reviewed-change", channel: "sms",
    purpose: "schedule_change", timestamp, state: "preparing" }), true);
  const subsequentReservation = (await reservationRows[0].ref.get()).data();
  assert.equal(subsequentReservation.state, "preparing");
  assert.equal(subsequentReservation.acceptedAt, acceptedReservation.acceptedAt,
    "a subsequent reviewed operation retains the earlier acceptance timestamp");
});

test("dual-channel publication allows only a verified accepted opposite-channel handoff", async () => {
  const db = createMemoryFirestore();
  const rows = scheduleAssignmentReservationRows({ churchId: "church", scheduleId: "schedule", memberId: "member",
    slots: [{ occurrenceId: "service", logicalOccurrenceId: "service-lineage", cellKey: "camera::0",
      assignmentGeneration: "generation-1" }], hashValue,
    collections: { notificationDeliveries: "notificationDeliveries" }, db });
  const [row] = rows;
  const ownerOperationId = "automatic-publication";
  const emailFromSms = { ownerOperationId, intentId: ownerOperationId, channel: "sms",
    purpose: "schedule_initial_notification", state: "accepted", assignmentGeneration: "generation-1",
    acceptedAt: timestamp() };
  const smsFromEmail = { ...emailFromSms, channel: "email",
    purpose: "schedule_assignment_email_notification" };
  const emailHandoff = { ownerOperationId, intentId: ownerOperationId, channel: "email",
    purpose: "schedule_assignment_email_notification", explicitlyAuthorizedBothChannels: true };
  const smsHandoff = { ownerOperationId, intentId: ownerOperationId, channel: "sms",
    purpose: "schedule_initial_notification", explicitlyAuthorizedBothChannels: true };

  assert.equal(isAuthorizedInitialPublicationChannelHandoff(emailFromSms, row, emailHandoff), true);
  assert.equal(isAuthorizedInitialPublicationChannelHandoff(smsFromEmail, row, smsHandoff), true);
  assert.equal(isAuthorizedInitialPublicationChannelHandoff({ ...emailFromSms, state: "unknown" }, row, emailHandoff), false);
  assert.equal(isAuthorizedInitialPublicationChannelHandoff({ ...emailFromSms, assignmentGeneration: "old-generation" }, row, emailHandoff), false);
  assert.equal(isAuthorizedInitialPublicationChannelHandoff({ ...emailFromSms, ownerOperationId: "other-operation" }, row, emailHandoff), false);
  assert.equal(isAuthorizedInitialPublicationChannelHandoff(emailFromSms, row,
    { ...emailHandoff, explicitlyAuthorizedBothChannels: false }), false);
  assert.equal(isAuthorizedInitialPublicationChannelHandoff(emailFromSms, row,
    { ...emailHandoff, explicitlyAuthorizedBothChannels: true, channel: "sms" }), false,
  "SMS-only authorization cannot cover email delivery");

  await row.ref.set(emailFromSms);
  assert.equal(await claimScheduleAssignmentReservations({ db, rows, ownerOperationId, intentId: ownerOperationId,
    channel: "email", purpose: "schedule_assignment_email_notification", timestamp, state: "preparing" }), false,
  "email-only authorization cannot take over an accepted SMS reservation");
  assert.equal(await claimScheduleAssignmentReservations({ db, rows, ownerOperationId, intentId: ownerOperationId,
    channel: "email", purpose: "schedule_assignment_email_notification", timestamp, state: "preparing",
    explicitlyAuthorizedBothChannels: true }), true,
  "a verified both-channel publication may prepare the remaining email delivery");
  assert.equal((await row.ref.get()).data().channel, "email");
  assert.equal((await row.ref.get()).data().state, "preparing");
  assert.equal(await claimScheduleAssignmentReservations({ db, rows, ownerOperationId, intentId: ownerOperationId,
    channel: "sms", purpose: "schedule_initial_notification", timestamp, state: "sending",
    explicitlyAuthorizedBothChannels: true }), false,
  "the second channel cannot take over while the first channel owns a live preparation");
});

test("concurrent automatic initial channels serialize through the shared reservation", async () => {
  const db = createMemoryFirestore();
  const rows = scheduleAssignmentReservationRows({ churchId: "church", scheduleId: "schedule", memberId: "member",
    slots: [{ occurrenceId: "service", logicalOccurrenceId: "service-lineage", cellKey: "camera::0",
      assignmentGeneration: "generation-1" }], hashValue,
    collections: { notificationDeliveries: "notificationDeliveries" }, db });
  const ownerOperationId = "automatic-publication";
  let arrived = 0;
  let release;
  const barrier = new Promise((resolve) => { release = resolve; });
  const claim = async (channel, purpose) => {
    arrived += 1;
    if (arrived === 2) release();
    await barrier;
    return claimScheduleAssignmentReservations({ db, rows, ownerOperationId, intentId: ownerOperationId,
      channel, purpose, state: "preparing", timestamp, explicitlyAuthorizedBothChannels: true });
  };
  const [email, sms] = await Promise.all([
    claim("email", "schedule_assignment_email_notification"),
    claim("sms", "schedule_initial_notification"),
  ]);
  assert.equal([email, sms].filter(Boolean).length, 1,
    "the channel that wins the transaction owns the live reservation; the other retries after it settles");
  const reservation = (await rows[0].ref.get()).data();
  assert.equal(reservation.state, "preparing");
  assert.equal(reservation.channel, email ? "email" : "sms");
});

test("email provider gate admits an explicitly authorized initial SMS acceptance only for the same assignment generation", async () => {
  const makeGate = async ({ acceptedGeneration = "generation-1", explicitlyAuthorizedBothChannels }) => {
    const db = createMemoryFirestore();
    const intentRef = db.collection("notificationIntents").doc("email-intent");
    const coverageRows = makeCoverage(db).map((coverage) => ({ ...coverage,
      logicalOccurrenceId: "service-lineage", assignmentGeneration: "generation-1" }));
    const reservationRows = scheduleAssignmentReservationRows({ churchId: "church", scheduleId: "schedule",
      memberId: "member", slots: [{ occurrenceId: "service", logicalOccurrenceId: "service-lineage",
        cellKey: "position::0", assignmentGeneration: "generation-1" }], hashValue,
      collections: { notificationDeliveries: "notificationDeliveries" }, db });
    await intentRef.set(makeIntent({ status: "sending", claimToken: "email-claim",
      sendLeaseExpiresAt: "2026-11-30T12:01:00.000Z" }));
    await coverageRows[0].ref.set({ status: "sending", claimToken: "email-claim",
      sendLeaseExpiresAt: "2026-11-30T12:01:00.000Z" });
    await reservationRows[0].ref.set({ ownerOperationId: "publication-action", intentId: "publication-action",
      channel: "sms", purpose: "schedule_initial_notification", state: "accepted",
      assignmentGeneration: acceptedGeneration, acceptedAt: timestamp() });
    return confirmScheduleAssignmentEmailDispatch({ db, ref: intentRef, coverageRows, claimToken: "email-claim",
      reservationRows, reservationOwnerOperationId: "publication-action", reservationIntentId: "publication-action",
      reservationChannel: "email", reservationPurpose: "schedule_assignment_email_notification",
      explicitlyAuthorizedBothChannels, now });
  };

  assert.equal(await makeGate({ explicitlyAuthorizedBothChannels: false }), false,
    "email-only or unverified settings cannot pass an accepted SMS reservation");
  assert.equal(await makeGate({ acceptedGeneration: "previous-generation", explicitlyAuthorizedBothChannels: true }), false,
    "a receipt for a prior assignment generation cannot authorize delivery for the current one");
  assert.equal(await makeGate({ explicitlyAuthorizedBothChannels: true }), true,
    "the provider gate allows the second initial channel after exact-generation SMS acceptance");
});

test("repeated recovery cannot regress accepted, uncertain, retryable, or active reservations", async () => {
  const db = createMemoryFirestore();
  const states = ["accepted", "unknown", "review_required", "sending", "retryable_failure", "authorized"];
  const rows = states.map((state, index) => ({
    ...scheduleAssignmentReservationRows({ churchId: "church", scheduleId: "schedule", memberId: "member",
      slots: [{ occurrenceId: "service", cellKey: `camera::${index}`, assignmentGeneration: `generation-${index}` }],
      hashValue, collections: { notificationDeliveries: "notificationDeliveries" }, db })[0],
    originalState: state,
  }));
  await Promise.all(rows.map((row) => row.ref.set({ ownerOperationId: "operation", intentId: "operation",
    state: row.originalState, acceptedAt: row.originalState === "accepted" ? timestamp() : null,
    updatedAt: timestamp(), claimToken: row.originalState === "sending" ? "active-claim" : undefined })));

  for (let attempt = 0; attempt < 2; attempt += 1) {
    await claimScheduleAssignmentReservations({ db, rows, ownerOperationId: "operation", intentId: "operation",
      channel: "email", purpose: "schedule_change", state: "authorized", timestamp, now });
    await updateScheduleAssignmentReservationState({ db, rows, ownerOperationId: "operation", intentId: "operation",
      state: "authorized", timestamp: timestamp() });
  }

  const current = await Promise.all(rows.map(async (row) => (await row.ref.get()).data()));
  assert.deepEqual(current.map((row) => row.state), states,
    "recovering an operation leaves accepted, uncertain, active, retryable, and queued authorization states intact");
  assert.equal(current[0].acceptedAt, timestamp());
  assert.equal(current[3].claimToken, "active-claim");
});

test("concurrent dispatch confirmation assigns one reservation owner", async () => {
  const db = createMemoryFirestore();
  const ref = db.collection("notificationIntents").doc("concurrent-intent");
  const coverageRows = makeCoverage(db).map((row) => ({ ...row, logicalOccurrenceId: "service-lineage",
    assignmentGeneration: "generation-1" }));
  const reservationRows = scheduleAssignmentReservationRows({ churchId: "church", scheduleId: "schedule",
    memberId: "member", slots: coverageRows, hashValue,
    collections: { notificationDeliveries: "notificationDeliveries" }, db });
  await ref.set(makeIntent({ status: "sending", claimToken: "send-claim", sendLeaseExpiresAt: "2026-11-30T12:01:00.000Z" }));
  await coverageRows[0].ref.set({ status: "sending", claimToken: "send-claim", sendLeaseExpiresAt: "2026-11-30T12:01:00.000Z" });
  await reservationRows[0].ref.set({ ownerOperationId: "first-operation", intentId: "first-operation",
    state: "authorized", channel: "email", purpose: "schedule_change" });
  const confirm = (ownerOperationId) => confirmScheduleAssignmentEmailDispatch({ db, ref,
    coverageRows, claimToken: "send-claim", reservationRows, reservationOwnerOperationId: ownerOperationId,
    reservationIntentId: ownerOperationId, reservationChannel: "email", reservationPurpose: "schedule_change", now });

  const results = await Promise.all([confirm("first-operation"), confirm("second-operation")]);
  assert.equal(results.filter(Boolean).length, 1);
  const reservation = (await reservationRows[0].ref.get()).data();
  assert.equal(reservation.ownerOperationId, results[0] ? "first-operation" : "second-operation");
  assert.equal(reservation.state, "sending");
});

test("expired email lease recovery protects the reservation and late acceptance cannot replace a newer owner", async () => {
  const db = createMemoryFirestore();
  const ref = db.collection("notificationIntents").doc("interrupted-intent");
  const coverageRows = makeCoverage(db).map((row) => ({ ...row, logicalOccurrenceId: "service-lineage",
    assignmentGeneration: "generation-1" }));
  const reservationRows = scheduleAssignmentReservationRows({ churchId: "church", scheduleId: "schedule",
    memberId: "member", slots: coverageRows, hashValue,
    collections: { notificationDeliveries: "notificationDeliveries" }, db });
  await ref.set(makeIntent({ status: "sending", claimToken: "old-claim",
    sendLeaseExpiresAt: "2026-11-30T11:59:00.000Z", failureClassification: null }));
  await coverageRows[0].ref.set({ status: "sending", claimToken: "old-claim", recipientId: "member",
    assignmentGeneration: "generation-1" });
  await reservationRows[0].ref.set({ ownerOperationId: "old-operation", intentId: "old-operation",
    state: "sending", channel: "email", purpose: "schedule_assignment_email_notification" });
  const recovered = await recoverExpiredSchedulingEmailLease({ db, ref, coverageRefs: coverageRows.map((row) => row.ref),
    reservationRows, reservationOwnerOperationId: "old-operation", reservationIntentId: "old-operation",
    timestamp, now: () => new Date(timestamp()) });
  assert.equal(recovered.recovered, true);
  assert.equal((await reservationRows[0].ref.get()).data().state, "unknown");

  await reservationRows[0].ref.set({ ownerOperationId: "new-operation", intentId: "new-operation",
    state: "authorized", channel: "sms", purpose: "schedule_change" });
  assert.equal(await acceptScheduleAssignmentEmail({ db, ref, coverageRows, recipientId: "member",
    claimToken: "old-claim", providerMessageId: "late-accepted", timestamp,
    reservationRows, reservationOwnerOperationId: "old-operation", reservationIntentId: "old-operation" }), true);
  const reservation = (await reservationRows[0].ref.get()).data();
  assert.equal(reservation.ownerOperationId, "new-operation");
  assert.equal(reservation.intentId, "new-operation");
  assert.equal(reservation.state, "authorized");
  assert.equal((await coverageRows[0].ref.get()).data().acceptedReceipts[0].providerMessageId, "late-accepted",
    "late acceptance remains historical evidence even when another operation owns the reservation");
});

test("authorization cleanup cannot release a preparing reservation after its operation commits", async () => {
  const db = createMemoryFirestore();
  const rows = scheduleAssignmentReservationRows({ churchId: "church", scheduleId: "schedule", memberId: "member",
    slots: [{ occurrenceId: "service", cellKey: "camera::0", assignmentGeneration: "generation-1" }],
    hashValue, collections: { notificationDeliveries: "notificationDeliveries" }, db });
  const operationRef = db.collection("teamSchedulingActions").doc("committed-operation");
  await rows[0].ref.set({ ownerOperationId: operationRef.id, intentId: operationRef.id, state: "preparing" });
  await operationRef.set({ actionId: operationRef.id, state: "pending", operationType: "schedule_change" });

  await updateScheduleAssignmentReservationState({ db, rows, ownerOperationId: operationRef.id,
    intentId: operationRef.id, state: "released", onlyFromStates: ["preparing"],
    blockIfActionExistsRef: operationRef, timestamp: timestamp() });
  assert.equal((await rows[0].ref.get()).data().state, "preparing",
    "failure cleanup rechecks the committed action before releasing its reservations");

  const anotherOperationRows = scheduleAssignmentReservationRows({ churchId: "church", scheduleId: "schedule",
    memberId: "another-member", slots: [{ occurrenceId: "service", cellKey: "camera::1", assignmentGeneration: "generation-1" }],
    hashValue, collections: { notificationDeliveries: "notificationDeliveries" }, db });
  await anotherOperationRows[0].ref.set({ ownerOperationId: "another-operation", intentId: "another-operation",
    state: "authorized" });
  await updateScheduleAssignmentReservationState({ db, rows: anotherOperationRows,
    ownerOperationId: "failed-operation", intentId: "failed-operation", state: "released",
    onlyFromStates: ["preparing"], timestamp: timestamp() });
  const otherOwner = (await anotherOperationRows[0].ref.get()).data();
  assert.equal(otherOwner.ownerOperationId, "another-operation");
  assert.equal(otherOwner.state, "authorized",
    "cleanup for a failed confirmation cannot release another operation's reservation");
});

test("a late provider acceptance repairs an expired uncertain intent and assignment coverage", async () => {
  const db = createMemoryFirestore();
  const ref = db.collection("notificationIntents").doc("intent");
  const coverageRows = makeCoverage(db).map((row) => ({ ...row, logicalOccurrenceId: "service-lineage",
    positionId: "camera", assignmentGeneration: "generation-1", assignmentCreatedAt: "2026-11-30T10:00:00.000Z" }));
  const communicationContentSnapshot = createScheduleCommunicationContentSnapshot({
    recipientId: "member", channel: "email", purpose: "schedule_assignment_email_notification",
    templateVersion: "schedule-assignment-email-v1", messageFingerprint: hashValue("exact rendered message"),
    assignments: [{ recipientId: "member", assignmentGeneration: "generation-1",
      assignmentCreatedAt: "2026-11-30T10:00:00.000Z", occurrenceId: "service", logicalOccurrenceId: "service-lineage",
      cellKey: "position::0", positionId: "camera", positionName: "Camera 1", serviceName: "Sunday Service",
      serviceDate: "2026-12-13", startsAt: "2026-12-13T15:00:00.000Z" }],
  });
  await ref.set(makeIntent({ status: "sending", channel: "email", intentType: "schedule_assignment_email_notification",
    communicationContentSnapshot: { ...communicationContentSnapshot, dispatchedAt: "2026-11-30T11:55:00.000Z" },
    claimToken: "original-claim", sendLeaseExpiresAt: "2026-11-30T11:59:00.000Z", assignmentCoverage: [{ id: "slot" }] }));
  await coverageRows[0].ref.set({ status: "sending", claimToken: "original-claim", recipientId: "member",
    assignmentGeneration: "generation-1" });

  const recovery = await claimScheduleAssignmentEmail({ db, ref, coverageRows,
    recipientId: "member", claimToken: "replacement-claim", timestamp, now });
  assert.equal(recovery.terminal, "review");
  assert.equal((await ref.get()).data().status, "unknown");
  assert.equal((await coverageRows[0].ref.get()).data().status, "unknown");
  assert.equal((await coverageRows[0].ref.get()).data().communicatedContentByChannel, undefined,
    "an uncertain provider result does not advance communicated state");

  const accepted = await acceptScheduleAssignmentEmail({ db, ref, coverageRows, recipientId: "member",
    claimToken: "original-claim", providerMessageId: "provider-123", timestamp });
  assert.equal(accepted, true);
  const intent = (await ref.get()).data();
  const coverage = (await coverageRows[0].ref.get()).data();
  assert.equal(intent.status, "sent");
  assert.equal(intent.providerMessageId, "provider-123");
  assert.equal(coverage.status, "sent");
  assert.deepEqual(coverage.acceptedMembers, ["member"]);
  assert.equal(coverage.communicatedContentByChannel.email.assignment.startsAt, "2026-12-13T15:00:00.000Z",
    "late acceptance retains the actual historical content, not a later schedule reconstruction");
  assert.equal(coverage.communicatedContentByChannel.email.assignment.positionName, "Camera 1");
  assert.match(coverage.communicatedContentByChannel.email.contentFingerprint, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(coverage.communicatedContentByChannel).includes("exact rendered message"), false);
  assert.equal(JSON.stringify(coverage.communicatedContentByChannel).includes("volunteer@example.com"), false);
});

test("one accepted email records compact content for every assignment it covered", async () => {
  const db = createMemoryFirestore();
  const ref = db.collection("notificationIntents").doc("multi-assignment-intent");
  const coverageRows = ["first", "second"].map((id, index) => ({
    ...makeCoverage(db, id)[0], occurrenceId: `service-${index + 1}`,
    logicalOccurrenceId: `service-lineage-${index + 1}`, cellKey: `camera::${index}`,
    positionId: "camera", assignmentGeneration: `generation-${index + 1}`,
    assignmentCreatedAt: `2026-11-30T10:0${index}:00.000Z`,
  }));
  const communicationContentSnapshot = createScheduleCommunicationContentSnapshot({
    recipientId: "member", channel: "email", purpose: "schedule_assignment_email_notification",
    templateVersion: "schedule-assignment-email-v1", messageFingerprint: hashValue("two service assignment email"),
    assignments: coverageRows.map((row, index) => ({ recipientId: "member", occurrenceId: row.occurrenceId,
      logicalOccurrenceId: row.logicalOccurrenceId, cellKey: row.cellKey, positionId: row.positionId,
      positionName: index ? "Audio" : "Camera 1", serviceName: index ? "Evening Service" : "Sunday Service",
      serviceDate: index ? "2026-12-20" : "2026-12-13", startsAt: index
        ? "2026-12-20T23:00:00.000Z" : "2026-12-13T15:00:00.000Z",
      assignmentGeneration: row.assignmentGeneration, assignmentCreatedAt: row.assignmentCreatedAt })),
  });
  await ref.set(makeIntent({ status: "sending", channel: "email", intentType: "schedule_assignment_email_notification",
    claimToken: "multi-claim", communicationContentSnapshot: { ...communicationContentSnapshot,
      dispatchedAt: "2026-11-30T11:55:00.000Z" } }));
  await Promise.all(coverageRows.map((row) => row.ref.set({ status: "sending", claimToken: "multi-claim",
    recipientId: "member", assignmentGeneration: row.assignmentGeneration })));

  assert.equal(await acceptScheduleAssignmentEmail({ db, ref, coverageRows, recipientId: "member",
    claimToken: "multi-claim", providerMessageId: "two-service-provider-message", timestamp }), true);
  const first = (await coverageRows[0].ref.get()).data().communicatedContentByChannel.email.assignment;
  const second = (await coverageRows[1].ref.get()).data().communicatedContentByChannel.email.assignment;
  assert.equal(first.serviceName, "Sunday Service");
  assert.equal(first.positionName, "Camera 1");
  assert.equal(second.serviceName, "Evening Service");
  assert.equal(second.positionName, "Audio");
});


test("a late authenticated email receipt resolves uncertainty without reopening a terminal invitation", async () => {
  const db = createMemoryFirestore();
  const ref = db.collection("notificationIntents").doc("replacement-intent");
  const coverageRows = makeCoverage(db, "replacement-slot").map((row) => ({ ...row, event: "schedule.replacement_invited" }));
  const write = async (replacementState) => {
    await ref.set(makeIntent({ intentType: "replacement_request", replacementState, status: "unknown",
      claimToken: "uncertain-claim", providerDispatchClaimedAt: timestamp(), providerDispatchClaimToken: "uncertain-claim" }));
    await coverageRows[0].ref.set({ intentId: ref.id, status: "unknown", claimToken: "uncertain-claim", acceptedMembers: [] });
  };

  await write("delivery_review_required");
  const adopted = await acceptLateScheduleAssignmentEmailReceipt({ db, ref, coverageRows, recipientId: "member",
    providerMessageId: "resend-accepted-1", timestamp,
    resolveIntentPatch: ({ intent }) => ["accepted", "declined", "expired", "canceled", "obsolete"].includes(intent.replacementState)
      ? {} : { replacementState: "awaiting_response" },
  });
  assert.equal(adopted, true);
  assert.equal((await ref.get()).data().status, "sent");
  assert.equal((await ref.get()).data().replacementState, "awaiting_response");
  assert.equal((await coverageRows[0].ref.get()).data().event, "schedule.replacement_invited");
  assert.deepEqual((await coverageRows[0].ref.get()).data().acceptedMembers, ["member"]);
  assert.equal(await acceptLateScheduleAssignmentEmailReceipt({ db, ref, coverageRows, recipientId: "member",
    providerMessageId: "resend-accepted-1", timestamp }), true, "duplicate provider evidence is idempotent");
  assert.equal(await acceptLateScheduleAssignmentEmailReceipt({ db, ref, coverageRows, recipientId: "member",
    providerMessageId: "different-message", timestamp }), false, "a conflicting provider ID is ignored");

  await write("canceled");
  assert.equal(await acceptLateScheduleAssignmentEmailReceipt({ db, ref, coverageRows, recipientId: "member",
    providerMessageId: "resend-accepted-late", timestamp,
    resolveIntentPatch: ({ intent }) => ["accepted", "declined", "expired", "canceled", "obsolete"].includes(intent.replacementState)
      ? {} : { replacementState: "awaiting_response" },
  }), true);
  assert.equal((await ref.get()).data().status, "sent", "provider acceptance remains durable evidence");
  assert.equal((await ref.get()).data().replacementState, "canceled", "a late receipt cannot reopen a resolved invitation");
});

test("expired intent or assignment leases cannot authorize provider dispatch", async () => {
  const now = () => new Date("2026-11-30T12:00:00.000Z");
  for (const expiredLease of ["intent", "coverage"]) {
    const db = createMemoryFirestore();
    const ref = db.collection("notificationIntents").doc(`expired-${expiredLease}`);
    const coverageRows = makeCoverage(db, `expired-${expiredLease}-slot`);
    const lease = "2026-11-30T11:59:59.999Z";
    await ref.set(makeIntent({ status: "sending", claimToken: "paused-worker",
      sendLeaseExpiresAt: expiredLease === "intent" ? lease : "2026-11-30T12:01:00.000Z" }));
    await coverageRows[0].ref.set({ status: "sending", claimToken: "paused-worker",
      sendLeaseExpiresAt: expiredLease === "coverage" ? lease : "2026-11-30T12:01:00.000Z" });

    const confirmed = await confirmScheduleAssignmentEmailDispatch({ db, ref, coverageRows,
      claimToken: "paused-worker", now });
    assert.equal(confirmed, false, `${expiredLease} lease expiry must fence a manual send without an action claim`);
    assert.equal((await ref.get()).data().providerDispatchClaimedAt, undefined);
    assert.equal((await coverageRows[0].ref.get()).data().providerDispatchClaimedAt, undefined);
  }
});

test("a failed transactional authorization check fences provider dispatch", async () => {
  const db = createMemoryFirestore();
  const ref = db.collection("notificationIntents").doc("authorization-fence");
  const coverageRows = makeCoverage(db, "authorization-fence-slot");
  await ref.set(makeIntent({ status: "sending", claimToken: "authorization-claim",
    sendLeaseExpiresAt: "2026-11-30T12:01:00.000Z" }));
  await coverageRows[0].ref.set({ status: "sending", claimToken: "authorization-claim",
    sendLeaseExpiresAt: "2026-11-30T12:01:00.000Z" });

  assert.equal(await confirmScheduleAssignmentEmailDispatch({ db, ref, coverageRows,
    claimToken: "authorization-claim", validateDispatch: async ({ transaction }) => {
      assert.ok(transaction);
      return false;
    } }), false);
  assert.equal((await ref.get()).data().providerDispatchClaimedAt, undefined);
  assert.equal((await coverageRows[0].ref.get()).data().providerDispatchClaimedAt, undefined);
});

test("each claim authorizes one provider dispatch while safe retries keep stable idempotency", async () => {
  const db = createMemoryFirestore();
  const ref = db.collection("notificationIntents").doc("retryable-intent");
  const coverageRows = makeCoverage(db, "retryable-slot");
  const providerIdempotencyKey = "stable-provider-payload-key";
  let currentTime = new Date("2026-11-30T12:00:00.000Z");
  const now = () => new Date(currentTime);
  await ref.set(makeIntent({ idempotencyKey: "stable-logical-id", providerIdempotencyKey }));

  const firstClaim = await claimScheduleAssignmentEmail({ db, ref, coverageRows, recipientId: "member",
    claimToken: "attempt-one", timestamp, now, leaseMs: 60_000 });
  assert.equal(firstClaim.terminal, "claimed");
  assert.equal(await confirmScheduleAssignmentEmailDispatch({ db, ref, coverageRows,
    claimToken: "attempt-one", now }), true);
  assert.equal(await confirmScheduleAssignmentEmailDispatch({ db, ref, coverageRows,
    claimToken: "attempt-one", now }), false, "a second confirmation cannot reauthorize the same attempt");
  assert.equal((await ref.get()).data().providerDispatchClaimToken, "attempt-one");

  await finishScheduleAssignmentEmail({ db, ref, coverageRows, claimToken: "attempt-one",
    status: "retryable_failure", failureClassification: "provider_rejected_retryable",
    nextAttemptAt: "2026-11-30T12:01:00.000Z", safeToRetryUntil: "2026-12-01T12:00:00.000Z", timestamp });
  assert.equal((await claimScheduleAssignmentEmail({ db, ref, coverageRows, recipientId: "member",
    claimToken: "attempt-two-early", timestamp, now, leaseMs: 60_000 })).terminal, "retry_later");

  currentTime = new Date("2026-11-30T12:01:01.000Z");
  const retryClaim = await claimScheduleAssignmentEmail({ db, ref, coverageRows, recipientId: "member",
    claimToken: "attempt-two", timestamp, now, leaseMs: 60_000 });
  assert.equal(retryClaim.terminal, "claimed", "a safe provider rejection permits a later retry");
  assert.equal(await confirmScheduleAssignmentEmailDispatch({ db, ref, coverageRows,
    claimToken: "attempt-two", now }), true);
  assert.equal(await confirmScheduleAssignmentEmailDispatch({ db, ref, coverageRows,
    claimToken: "attempt-two", now }), false);
  assert.equal((await ref.get()).data().providerIdempotencyKey, providerIdempotencyKey,
    "a retry uses a new claim token but the same provider idempotency identity");
  assert.equal((await coverageRows[0].ref.get()).data().providerDispatchClaimToken, "attempt-two");

  await finishScheduleAssignmentEmail({ db, ref, coverageRows, claimToken: "attempt-two",
    status: "failed", failureClassification: "provider_rejected", timestamp });
  const definitiveRetry = await claimScheduleAssignmentEmail({ db, ref, coverageRows, recipientId: "member",
    claimToken: "attempt-three", timestamp, now, leaseMs: 60_000, allowKnownFailedRetry: true });
  assert.equal(definitiveRetry.terminal, "claimed", "a definitive provider rejection permits an authorized manual retry");
  assert.equal(await confirmScheduleAssignmentEmailDispatch({ db, ref, coverageRows,
    claimToken: "attempt-three", now }), true);
  assert.equal((await ref.get()).data().providerIdempotencyKey, providerIdempotencyKey);
});

test("accepted holder evidence survives a shared-address reassignment and uncertain new delivery", async () => {
  const db = createMemoryFirestore();
  const email = "shared@example.com";
  const coverageRows = makeCoverage(db, "shared-address-slot");
  await coverageRows[0].ref.set({ status: "sent", recipient: email, recipientId: "volunteer-a",
    providerMessageId: "accepted-for-a" });
  const ref = db.collection("notificationIntents").doc("volunteer-b-intent");
  await ref.set(makeIntent({ recipientEmail: email, recipientId: "volunteer-b" }));

  const claimed = await claimScheduleAssignmentEmail({ db, ref, coverageRows, recipientId: "volunteer-b",
    claimToken: "volunteer-b-attempt", timestamp, now, leaseMs: 60_000 });
  assert.equal(claimed.terminal, "claimed", "a new slot holder gets a legitimate delivery attempt");
  let coverage = (await coverageRows[0].ref.get()).data();
  assert.deepEqual(coverage.acceptedMembers, ["volunteer-a"],
    "legacy holder acceptance is materialized before the row moves to the new holder");
  assert.equal(isScheduleAssignmentCoverageAccepted(coverage, "volunteer-a"), true,
    "a later sending status cannot hide the previous holder's accepted email");
  assert.equal(isScheduleAssignmentCoverageAccepted(coverage, "volunteer-b"), false);

  await finishScheduleAssignmentEmail({ db, ref, coverageRows, claimToken: "volunteer-b-attempt",
    status: "unknown", failureClassification: "provider_outcome_uncertain", timestamp });
  coverage = (await coverageRows[0].ref.get()).data();
  assert.equal(coverage.status, "unknown");
  assert.equal(isScheduleAssignmentCoverageAccepted(coverage, "volunteer-a"), true,
    "uncertain delivery to the new holder preserves the accepted evidence for the former holder");
  assert.equal(isScheduleAssignmentCoverageAccepted(coverage, "volunteer-b"), false);
});

test("manual authorization can rearm only pre-dispatch suppression", async () => {
  const db = createMemoryFirestore();
  const ref = db.collection("notificationIntents").doc("intent");
  await ref.set(makeIntent({ status: "suppressed", suppressionReason: "schedule_unpublished" }));
  const rearmed = await rearmSuppressedScheduleAssignmentEmailForManual({ db, ref,
    deliveryAuthorization: { kind: "manual", actorUid: "leader" }, timestamp, now });
  assert.equal(rearmed, true);
  assert.equal((await ref.get()).data().status, "ready");

  await ref.set(makeIntent({ status: "suppressed", suppressionReason: "assignment_coverage_already_accepted" }));
  const acceptedCoverageRearmed = await rearmSuppressedScheduleAssignmentEmailForManual({ db, ref,
    deliveryAuthorization: { kind: "manual", actorUid: "leader" }, timestamp, now });
  assert.equal(acceptedCoverageRearmed, false);
  assert.equal((await ref.get()).data().status, "suppressed");
});

test("manual recovery retries only a provider-rejected request inside its safe retry window", async () => {
  const db = createMemoryFirestore();
  const ref = db.collection("notificationIntents").doc("intent");
  await ref.set(makeIntent({ status: "suppressed", suppressionReason: "schedule_unpublished",
    providerDispatchClaimedAt: "2026-11-30T11:58:00.000Z", failureClassification: "provider_rejected_retryable",
    safeToRetryUntil: "2026-12-01T11:59:00.000Z", attemptCount: 1 }));
  const retryable = await rearmSuppressedScheduleAssignmentEmailForManual({ db, ref,
    deliveryAuthorization: { kind: "manual", actorUid: "leader" }, timestamp, now });
  assert.equal(retryable, true);
  assert.equal((await ref.get()).data().status, "retryable_failure");

  await ref.set(makeIntent({ status: "suppressed", suppressionReason: "schedule_unpublished",
    providerDispatchClaimedAt: "2026-11-30T11:58:00.000Z", failureClassification: "provider_rejected_retryable",
    safeToRetryUntil: "2026-11-30T11:59:00.000Z", attemptCount: 1 }));
  const expired = await rearmSuppressedScheduleAssignmentEmailForManual({ db, ref,
    deliveryAuthorization: { kind: "manual", actorUid: "leader" }, timestamp, now });
  assert.equal(expired, false);
  assert.equal((await ref.get()).data().status, "review_required");

  await ref.set(makeIntent({ status: "suppressed", suppressionReason: "schedule_unpublished",
    providerDispatchClaimedAt: "2026-11-30T11:58:00.000Z", failureClassification: "provider_outcome_uncertain",
    safeToRetryUntil: "2026-12-01T11:59:00.000Z", attemptCount: 1 }));
  const uncertain = await rearmSuppressedScheduleAssignmentEmailForManual({ db, ref,
    deliveryAuthorization: { kind: "manual", actorUid: "leader" }, timestamp, now });
  assert.equal(uncertain, false);
  assert.equal((await ref.get()).data().status, "review_required");
});

test("partial coverage sends only uncovered slots and holder identity follows assignment changes", async () => {
  const db = createMemoryFirestore();
  const firstCoverage = makeCoverage(db, "first-slot")[0];
  const secondCoverage = makeCoverage(db, "second-slot")[0];
  await firstCoverage.ref.set({ status: "sent", recipientId: "member", acceptedMembers: ["member"] });
  const ref = db.collection("notificationIntents").doc("expanded-intent");
  await ref.set(makeIntent());

  const claimed = await claimScheduleAssignmentEmail({ db, ref,
    coverageRows: [firstCoverage, secondCoverage], recipientId: "member",
    claimToken: "partial-claim", timestamp, now });
  assert.equal(claimed.terminal, "claimed");
  assert.deepEqual(claimed.toSendRows.map((row) => row.id), ["second-slot"]);
  assert.equal(isScheduleAssignmentCoverageAccepted((await firstCoverage.ref.get()).data(), "member"), true);
  assert.equal(isScheduleAssignmentCoverageAccepted((await firstCoverage.ref.get()).data(), "new-holder"), false);
  assert.equal(isScheduleAssignmentCoverageAccepted({ status: "sent" }, "legacy-holder"), true,
    "legacy ledger rows remain historical acceptance evidence");

  const oldIdentity = scheduleAssignmentEmailIdentity({ churchId: "church", scheduleId: "schedule",
    memberId: "old-holder", email: "shared@example.com", slots: [{ occurrenceId: "service", cellKey: "position::0" }], hashValue });
  const newIdentity = scheduleAssignmentEmailIdentity({ churchId: "church", scheduleId: "schedule",
    memberId: "new-holder", email: "shared@example.com", slots: [{ occurrenceId: "service", cellKey: "position::0" }], hashValue });
  assert.notEqual(oldIdentity.intentId, newIdentity.intentId,
    "shared addresses retain separate member identities when a slot changes holders");
});

test("generation-aware email identity stays stable per assignment and retains generation in the delivery ledger", async () => {
  const baseSlot = { occurrenceId: "service", cellKey: "position::0" };
  const legacyIdentity = scheduleAssignmentEmailIdentity({ churchId: "church", scheduleId: "schedule",
    memberId: "member", email: "member@example.com", slots: [baseSlot], hashValue });
  const generationOneSlot = { ...baseSlot, assignmentGeneration: "generation-one",
    assignmentCreatedAt: "2026-11-30T10:00:00.000Z" };
  const generationTwoSlot = { ...baseSlot, assignmentGeneration: "generation-two",
    assignmentCreatedAt: "2026-12-01T10:00:00.000Z" };
  const generationOneIdentity = scheduleAssignmentEmailIdentity({ churchId: "church", scheduleId: "schedule",
    memberId: "member", email: "member@example.com", slots: [generationOneSlot], hashValue });
  const sameGenerationIdentity = scheduleAssignmentEmailIdentity({ churchId: "church", scheduleId: "schedule",
    memberId: "member", email: "member@example.com", slots: [generationOneSlot], hashValue });
  const generationTwoIdentity = scheduleAssignmentEmailIdentity({ churchId: "church", scheduleId: "schedule",
    memberId: "member", email: "member@example.com", slots: [generationTwoSlot], hashValue });
  assert.notEqual(generationOneIdentity.intentId, legacyIdentity.intentId,
    "legacy and generation-aware intents have distinct deterministic identities");
  assert.equal(generationOneIdentity.intentId, sameGenerationIdentity.intentId,
    "retries for the same generation retain their logical identity");
  assert.equal(generationOneIdentity.providerIdempotencyKey, sameGenerationIdentity.providerIdempotencyKey,
    "retries preserve the provider idempotency key");
  assert.notEqual(generationOneIdentity.intentId, generationTwoIdentity.intentId,
    "a genuinely new assignment generation receives its own delivery identity");

  const db = createMemoryFirestore();
  const ref = db.collection("notificationIntents").doc("generation-aware-intent");
  const coverageRows = makeCoverage(db, "generation-aware-slot").map((row) => ({
    ...row, assignmentGeneration: generationOneSlot.assignmentGeneration,
    assignmentCreatedAt: generationOneSlot.assignmentCreatedAt,
  }));
  await ref.set(makeIntent({ assignmentCoverage: [{ id: coverageRows[0].id,
    occurrenceId: "service", cellKey: "position::0", assignmentGeneration: generationOneSlot.assignmentGeneration,
    assignmentCreatedAt: generationOneSlot.assignmentCreatedAt }] }));
  const claimed = await claimScheduleAssignmentEmail({ db, ref, coverageRows, recipientId: "member",
    claimToken: "generation-claim", timestamp, now, leaseMs: 60_000 });
  assert.equal(claimed.terminal, "claimed");
  assert.equal(await confirmScheduleAssignmentEmailDispatch({ db, ref, coverageRows,
    claimToken: "generation-claim", now }), true);
  assert.equal(await acceptScheduleAssignmentEmail({ db, ref, coverageRows, recipientId: "member",
    claimToken: "generation-claim", providerMessageId: "generation-provider-id", timestamp }), true);
  const intent = (await ref.get()).data();
  const coverage = (await coverageRows[0].ref.get()).data();
  assert.equal(intent.assignmentCoverage[0].assignmentGeneration, generationOneSlot.assignmentGeneration);
  assert.equal(intent.assignmentCoverage[0].assignmentCreatedAt, generationOneSlot.assignmentCreatedAt);
  assert.equal(coverage.assignmentGeneration, generationOneSlot.assignmentGeneration);
  assert.equal(coverage.assignmentCreatedAt, generationOneSlot.assignmentCreatedAt);
  assert.equal(isScheduleAssignmentCoverageAcceptedForChannel(coverage, "member", "email"), true);
});
