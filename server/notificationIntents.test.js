import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import {
  AUTOMATIC_NOTIFICATION_SENDS_DISABLED,
  AUTOMATIC_SMS_DELIVERY_ENABLED,
  createNotificationIntentHandlers,
  createNotificationIntent,
  NOTIFICATION_SEND_STALE_AFTER_MS,
  NOTIFICATION_INTENT_TYPES,
} from "./notificationIntents.js";
import { createSmsStatusWebhookHandler } from "./smsStatusWebhook.js";
import { smsConsentIdForChurchPhone } from "./smsConsent.js";
import { measureSmsMessage } from "./smsMessage.js";
import { acceptScheduleAssignmentEmail, scheduleAssignmentCoverageRows } from "./scheduleAssignmentEmailDelivery.js";
import {
  getScheduleAssignedMemberIds,
  getScheduleMemberAssignments,
} from "./scheduleInitialSms.js";
import { approveReviewedScheduleBatch, executeReviewedNotificationBatch } from "./notificationBatches.js";
import { schedulingActionIdFor, schedulingCycleIdFor, schedulingSettingsIdFor } from "./schedulingCycles.js";
import { publishedScheduleAssignmentSnapshotHash } from "./schedulingPublishedScheduleNotification.js";
import { createSchedulingAutomationProcessor } from "./schedulingAutomationProcessor.js";
import { createScheduleSmsRunBudget } from "./scheduleSmsDispatchBudget.js";
import { createReadyChurchMessagingConfig } from "./testSmsConfiguration.js";
import { resolveOccurrenceIdentity } from "../shared/teamScheduleOccurrences.ts";

const testHashValue = (value) => `h_${Buffer.from(String(value)).toString("hex")}`;

const firestoreEmulatorAvailable = (process.env.WORSHIPSYNC_SERVER_TEST_MODE === "emulator" && Boolean(process.env.FIRESTORE_EMULATOR_HOST));
const firestoreEmulatorProjectId = "demo-worshipsync";

const createHarness = ({
  providerSend,
  firestore = false,
  firestoreDb = null,
  sharedCollections = null,
  requireTeamsEdit,
  authorizeSchedule,
  authorizeScheduleActor,
  authorizeCustomMember,
  authorizeMessagingHistory,
  scheduleBulkDispatchReady = false,
  assertCsrf,
  authorizeAvailabilityForm,
  isAvailabilityRecipientInFormScope,
  validateReplacementCandidate,
  beforeSetDoc,
  resolveAvailabilityNotificationContext,
  resolveScheduleNotificationContext,
  prepareScheduleInitialSmsRecipients,
  isUniqueSmsMemberPhone,
  getAvailabilityEmailInitialAcceptance,
  automaticSmsDeliveryEnabled,
  scheduleSmsDispatchConfig,
  logger = { info() {}, warn() {}, error() {} },
} = {}) => {
  const collections = sharedCollections || new Map();
  const storeFor = (collection) => {
    if (!collections.has(collection)) collections.set(collection, new Map());
    return collections.get(collection);
  };
  const hashValue = (value) => `h_${Buffer.from(String(value)).toString("hex")}`;
  let nextId = 0;
  let providerCalls = 0;
  const queryCalls = [];
  const nowIso = () => new Date().toISOString();
  const responseDeadline = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const churchId = "church_a";
  const phoneNumber = "+14155550123";
  const form = {
    formId: "form_a", churchId, name: "October availability", startDate: "2026-10-01",
    endDate: "2026-10-31", responseDeadline, active: true,
    enabledFields: ["availability"], teamIds: [], availabilityOccurrences: [{ occurrenceId: "occ_1" }],
  };
  const recipient = {
    recipientId: "recipient_a", churchId, formId: form.formId, memberId: "member_a",
    respondedAt: null, revokedAt: null,
  };
  const schedule = {
    scheduleId: "schedule_a", churchId, teamId: "team_a", name: "October rota",
    updatedAt: "2026-09-25T10:00:00.000Z", sentAt: null,
    occurrences: [{
      occurrenceId: "occ_1",
      serviceId: "service_1",
      name: "Sunday service",
      startsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    }],
    assignments: {},
  };
  const member = { memberId: "member_a", churchId, firstName: "Rae", lastName: "Rivera", phoneNumber };
  const config = createReadyChurchMessagingConfig({ churchId, senderPhoneNumber: "+14155550999" });
  storeFor("churches").set(churchId, { churchId, name: "First Church" });
  storeFor("teamSchedules").set(schedule.scheduleId, schedule);
  storeFor("teamIntakeForms").set(form.formId, form);
  storeFor("teamIntakeRecipients").set(recipient.recipientId, recipient);
  storeFor("teamRosterMembers").set(member.memberId, member);
  storeFor("teamRosterMembers").set("member_b", { memberId: "member_b", churchId, firstName: "Casey", lastName: "Candidate", phoneNumber });
  storeFor("teamPositions").set("position", { positionId: "position", churchId, teamId: "team_a", name: "Worship" });
  storeFor("churchMessagingConfigs").set(churchId, config);
  storeFor("smsConsents").set(smsConsentIdForChurchPhone(churchId, phoneNumber), {
    consentId: smsConsentIdForChurchPhone(churchId, phoneNumber), churchId, phoneNumber,
    status: "opted_in", verifiedAt: nowIso(), consentedAt: nowIso(),
  });
  const provider = {
    async sendMessage(input) {
      providerCalls += 1;
      if (providerSend) return providerSend(input);
      return { providerMessageId: `SM${providerCalls}`, status: "accepted" };
    },
  };
  let transactionTail = Promise.resolve();
  const db = {
    collection: (collection) => {
      const filters = [];
      let ordering = null;
      let maxResults = 100;
      const query = {
        doc: (id) => ({ collection, id }),
        where(field, op, value) { filters.push({ field, op, value }); return query; },
        orderBy(field, direction) { ordering = { field, direction }; return query; },
        limit(value) { maxResults = value; return query; },
        startAfter(snapshot) { query.cursorId = snapshot?.id || ""; return query; },
        async get() {
          let rows = [...storeFor(collection).entries()].map(([id, data]) => ({ id, ...data }));
          rows = rows.filter((item) => filters.every(({ field, op, value }) =>
            op === "in" ? value.includes(item[field]) : op === ">" ? item[field] > value : item[field] === value));
          if (ordering) {
            const direction = ordering.direction === "desc" ? -1 : 1;
            rows.sort((left, right) => (left[ordering.field] - right[ordering.field]) * direction);
          }
          const cursorIndex = query.cursorId ? rows.findIndex((row) => row.id === query.cursorId) : -1;
          const docs = rows.slice(cursorIndex + 1, cursorIndex + 1 + maxResults).map((row) => ({ id: row.id, data: () => {
            const { id: _id, ...data } = row;
            return data;
          } }));
          return { docs, size: docs.length, empty: docs.length === 0 };
        },
      };
      return query;
    },
    runTransaction: (callback) => {
      const run = transactionTail.then(() => callback({
        get: async (ref) => {
          const value = storeFor(ref.collection).get(ref.id);
          return { exists: Boolean(value), id: ref.id, data: () => value };
        },
        set: (ref, value, options = {}) => {
          const prior = storeFor(ref.collection).get(ref.id) || {};
          storeFor(ref.collection).set(ref.id, options.merge ? { ...prior, ...value } : value);
        },
        delete: (ref) => storeFor(ref.collection).delete(ref.id),
        create: (ref, value) => {
          if (storeFor(ref.collection).has(ref.id)) throw new Error("already exists");
          storeFor(ref.collection).set(ref.id, value);
        },
      }));
      transactionTail = run.then(() => undefined, () => undefined);
      return run;
    },
  };
  const getDoc = async (collection, id) => {
    if (firestoreDb) {
      const snapshot = await firestoreDb.collection(collection).doc(id).get();
      return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
    }
    return storeFor(collection).get(id) || null;
  };
  const handler = createNotificationIntentHandlers({
    COLLECTIONS: {
      notificationIntents: "notificationIntents", smsDeliveryAttempts: "smsDeliveryAttempts",
      notificationBatches: "notificationBatches", teamIntakeForms: "teamIntakeForms",
      teamIntakeRecipients: "teamIntakeRecipients",
      notificationDeliveryFences: "notificationDeliveryFences",
      notificationDeliveries: "notificationDeliveries",
      teamSchedules: "teamSchedules", teamRosterMembers: "teamRosterMembers", churches: "churches",
      teams: "teams",
    churchMessagingConfigs: "churchMessagingConfigs", smsConsents: "smsConsents",
    teamPositions: "teamPositions", teamSchedulingAutomationSettings: "teamSchedulingAutomationSettings",
    teamSchedulingActions: "teamSchedulingActions", teamSchedulingCycles: "teamSchedulingCycles",
    },
    assertCsrf: assertCsrf || (async () => undefined),
    createId: (prefix) => `${prefix}_${++nextId}`,
    getDoc,
    deleteDoc: async (collection, id) => {
      storeFor(collection).delete(id);
      if (firestoreDb) await firestoreDb.collection(collection).doc(id).delete();
    },
    hashValue,
    httpError: (statusCode, message) => Object.assign(new Error(message), { statusCode }),
    nowIso,
    queryDocs: async (collection, filters = [], options = {}) => {
      queryCalls.push({ collection, filters, limit: options.limit || 0 });
      const rows = firestoreDb
        ? (await firestoreDb.collection(collection).get()).docs.map((snapshot) => ({ id: snapshot.id, ...snapshot.data() }))
        : [...storeFor(collection).values()];
      const matched = rows.filter((item) => filters.every((filter) => filter.op === "in"
        ? filter.value.includes(item[filter.field]) : item[filter.field] === filter.value));
      return options.limit ? matched.slice(0, options.limit) : matched;
    },
    requireFirestore: () => firestoreDb || (firestore ? db : null),
    requireTeamsEdit: requireTeamsEdit || (async () => ({ user: { uid: "admin_a" } })),
    ...(authorizeCustomMember ? { authorizeCustomMember } : {}),
    ...(authorizeMessagingHistory ? { authorizeMessagingHistory } : {}),
    ...(authorizeSchedule ? { authorizeSchedule } : {}),
    authorizeScheduleActor: authorizeScheduleActor || (async ({ churchId: targetChurchId, scheduleId }) => ({
      admin: { user: { uid: "admin_a" } },
      scoped: false,
      schedule: await getDoc("teamSchedules", scheduleId),
      churchId: targetChurchId,
    })),
    scheduleBulkDispatchReady,
    ...(automaticSmsDeliveryEnabled !== undefined ? { automaticSmsDeliveryEnabled } : {}),
    ...(scheduleSmsDispatchConfig ? { scheduleSmsDispatchConfig } : {}),
    logger,
    authorizeAvailabilityForm: authorizeAvailabilityForm || (async () => {
      throw Object.assign(new Error("Availability form access required."), { statusCode: 403 });
    }),
    isAvailabilityRecipientInFormScope: isAvailabilityRecipientInFormScope || (async () => true),
    isUniqueSmsMemberPhone: isUniqueSmsMemberPhone || (async () => false),
    getSmsConsentForChurchPhone: async (id, phone) => id === churchId
      ? getDoc("smsConsents", smsConsentIdForChurchPhone(id, phone)) : null,
    prepareAvailabilityNotificationRecipients: async ({ memberIds, purpose, audienceType }) => {
      const currentForm = storeFor("teamIntakeForms").get(form.formId);
      return {
        form: currentForm,
        results: memberIds.map((memberId) => {
          const currentRecipient = storeFor("teamIntakeRecipients").get(recipient.recipientId);
          const exclusionReason = memberId !== member.memberId
            ? "Volunteer is outside this form's team scope."
            : currentRecipient?.revokedAt
              ? "Request was revoked."
              : currentRecipient?.respondedAt && !(purpose === "availability_request" && audienceType === "specific")
                ? "Availability response already received."
                : purpose === "availability_reminder" && !currentRecipient
                  ? "No individual intake request exists."
                  : "";
          return {
            memberId,
            recipientId: currentRecipient?.recipientId || recipient.recipientId,
            recipient: currentRecipient || recipient,
            member: memberId === member.memberId ? member : null,
            form: currentForm,
            churchName: "First Church",
            publicUrl: "https://www.worshipsync.net/a/secure-token",
            phoneNumber,
            maskedPhoneNumber: "••• ••• 0123",
            eligibilityStatus: "enabled",
            eligible: !exclusionReason,
            exclusionReason,
          };
        }),
      };
    },
    resolveAvailabilityNotificationContext: resolveAvailabilityNotificationContext || (async (intent) => ({
      form: storeFor("teamIntakeForms").get(intent.formId),
      recipient: storeFor("teamIntakeRecipients").get(intent.recipientId),
      member: storeFor("teamRosterMembers").get(intent.memberId),
      church: storeFor("churches").get(churchId),
      publicUrl: "https://www.worshipsync.net/a/secure-token",
    })),
    ...(getAvailabilityEmailInitialAcceptance ? { getAvailabilityEmailInitialAcceptance } : {}),
    resolveScheduleNotificationContext: resolveScheduleNotificationContext || (async (intent) => {
      const currentSchedule = storeFor("teamSchedules").get(intent.sourceId);
      const currentMember = storeFor("teamRosterMembers").get(intent.memberId);
      if (intent.intentType === "schedule_initial_notification") return {
        schedule: currentSchedule,
        member: currentMember,
        church: storeFor("churches").get(churchId),
        assignments: getScheduleMemberAssignments({ schedule: currentSchedule, memberId: intent.memberId, positions: [...storeFor("teamPositions").values()] }),
        serviceTimeZone: "America/Los_Angeles",
        responseUrl: "https://www.worshipsync.net/schedule-response/secure-token",
      };
      return {
        schedule: currentSchedule,
        member: currentMember,
        church: storeFor("churches").get(churchId),
        occurrence: currentSchedule.occurrences[0],
        serviceName: "Sunday service",
        positionName: "Worship",
        responseUrl: "https://www.worshipsync.net/schedule-response/secure-token",
      };
    }),
    prepareScheduleInitialSmsRecipients: prepareScheduleInitialSmsRecipients || (async ({ churchId: targetChurchId, schedule: currentSchedule }) =>
      getScheduleAssignedMemberIds(currentSchedule).map((memberId) => {
        const currentMember = storeFor("teamRosterMembers").get(memberId);
        const assignments = getScheduleMemberAssignments({ schedule: currentSchedule, memberId, positions: [...storeFor("teamPositions").values()] });
        return {
          memberId,
          member: currentMember,
          memberName: `${currentMember?.firstName || ""} ${currentMember?.lastName || ""}`.trim() || "Roster member",
          assignments,
          exclusionKind: "",
          eligibilityStatus: currentMember?.archivedAt ? "no_mobile" : "enabled",
          phoneNumber: currentMember?.archivedAt ? "" : currentMember?.phoneNumber || "",
          eligible: Boolean(currentMember && !currentMember.archivedAt && assignments.length),
          exclusionReason: currentMember?.archivedAt ? "Archived roster members cannot receive schedule SMS." : "",
        };
      })),
    validateReplacementCandidate: validateReplacementCandidate || (async ({ churchId: targetChurchId, scheduleId, occurrenceId, cellKey, memberId }) => {
      const candidate = storeFor("teamRosterMembers").get(memberId);
      const currentSchedule = storeFor("teamSchedules").get(scheduleId);
      if (targetChurchId !== churchId || scheduleId !== schedule.scheduleId || !currentSchedule || !candidate || candidate.archivedAt || candidate.serviceAvailability?.[occurrenceId] === "unavailable") {
        throw Object.assign(new Error("Candidate is not eligible for this church schedule."), { statusCode: 409 });
      }
      const cell = currentSchedule.assignments?.[occurrenceId]?.[cellKey];
      const holderId = typeof cell === "string" ? cell : cell?.primaryMemberId || "";
      const response = currentSchedule.responses?.[occurrenceId]?.[cellKey]?.response;
      if ((holderId && response !== "declined") || memberId === holderId) throw Object.assign(new Error("Replacement candidate is not eligible."), { statusCode: 409 });
      return { schedule: currentSchedule, member: candidate, occurrence: currentSchedule.occurrences.find((item) => item.occurrenceId === occurrenceId), church: storeFor("churches").get(churchId), position: { name: "Worship" }, holderId };
    }),
    smsProviderFactory: () => provider,
    validateTwilioStatusCallbackUrl: () => "https://example.test/status",
    setDoc: async (collection, id, data, { merge = false } = {}) => {
      if (beforeSetDoc) await beforeSetDoc(collection, id, data, { storeFor, getDoc });
      const current = storeFor(collection).get(id) || {};
      storeFor(collection).set(id, merge ? { ...current, ...data } : { ...data });
      if (firestoreDb) await firestoreDb.collection(collection).doc(id).set(data, { merge });
    },
  });
  const makeResponse = () => ({
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  });
  const preview = async (overrides = {}) => {
    const res = makeResponse();
    await handler.prepareAvailabilityBatch({
      params: { churchId },
      body: { intentType: "availability_request", formId: form.formId, memberIds: [member.memberId], requestKey: `request-${nextId++}`, ...overrides },
    }, res);
    const batch = res.payload?.batch;
    const intentId = batch?.intentIds?.[0];
    return { res, batch, intent: intentId ? await getDoc("notificationIntents", intentId) : null };
  };
  const send = async (intentId, targetChurchId = churchId) => {
    const res = makeResponse();
    const intent = await getDoc("notificationIntents", intentId);
    await handler.sendIntent({ params: { churchId: targetChurchId, intentId }, body: { confirmed: true, approvalVersion: intent?.approvalSnapshot?.approvalVersion || "" } }, res);
    return res;
  };
  const dispatch = async (batchId, confirmed = true, acknowledgedUncertainMemberIds = []) => {
    const res = makeResponse();
    const batch = await getDoc("notificationBatches", batchId);
    await handler.dispatchAvailabilityBatch({ params: { churchId, batchId }, body: { confirmed, approvalVersion: batch?.reviewVersion || "", acknowledgedUncertainMemberIds } }, res);
    return res;
  };
  const abandon = async (batchId) => {
    const res = makeResponse();
    await handler.abandonAvailabilityBatch({ params: { churchId, batchId }, body: {} }, res);
    return res;
  };
  const seedFirestore = async () => {
    if (!firestoreDb) throw new Error("A Firestore database is required to seed the emulator harness.");
    for (const [collection, rows] of collections) {
      for (const [id, data] of rows) await firestoreDb.collection(collection).doc(id).set(data);
    }
  };
  return { collections, storeFor, getDoc, db, handler, makeResponse, preview, send, dispatch, abandon, seedFirestore, schedule, form, recipient, member, phoneNumber, churchId, queryCalls, get providerCalls() { return providerCalls; } };
};

const seedAutomaticScheduleSmsHarness = ({ serverGate = false, providerSend, logger, firestoreDb,
  recipientCount = 1, scheduleCount = 1, recipientsPerSchedule = recipientCount,
  recipientEligible = true } = {}) => {
  const fixedNow = new Date();
  const serviceStartsAt = new Date(fixedNow.getTime() + 18 * 24 * 60 * 60 * 1000).toISOString();
  const serviceDate = serviceStartsAt.slice(0, 10);
  const teamId = "team_a";
  const baseSchedule = createHarness().schedule;
  const schedules = Array.from({ length: scheduleCount }, (_, scheduleIndex) => {
    const scheduleId = scheduleIndex === 0 ? baseSchedule.scheduleId : `${baseSchedule.scheduleId}_${scheduleIndex + 1}`;
    const serviceName = scheduleIndex === 0 ? "Sunday service" : `Sunday service ${scheduleIndex + 1}`;
    const firstMemberIndex = scheduleIndex * recipientsPerSchedule;
    const assignedCount = Math.max(0, Math.min(recipientsPerSchedule, recipientCount - firstMemberIndex));
    const assignments = Object.fromEntries(Array.from({ length: assignedCount }, (_, slotIndex) => {
      const memberIndex = firstMemberIndex + slotIndex;
      return [`position::${slotIndex}`, memberIndex === 0 ? "member_a" : `member_${memberIndex + 1}`];
    }));
    return {
      ...baseSchedule, scheduleId, published: true, updatedAt: fixedNow.toISOString(),
      occurrences: [{ occurrenceId: "occ_1", serviceId: "service_1", serviceDate, name: serviceName, startsAt: serviceStartsAt }],
      assignments: { occ_1: assignments },
    };
  });
  const schedule = schedules[0];
  const members = Array.from({ length: recipientCount }, (_, memberIndex) => {
    const memberId = memberIndex === 0 ? "member_a" : `member_${memberIndex + 1}`;
    const phoneNumber = memberIndex === 0 ? "+14155550123" : `+1415555${String(1000 + memberIndex).padStart(4, "0")}`;
    return { memberId, phoneNumber, firstName: memberIndex === 0 ? "Rae" : `Volunteer${memberIndex + 1}`,
      lastName: `Member${memberIndex + 1}` };
  });
  let h;
  h = createHarness({
    firestore: true,
    ...(firestoreDb ? { firestoreDb } : {}),
    ...(providerSend ? { providerSend } : {}),
    ...(logger ? { logger } : {}),
    automaticSmsDeliveryEnabled: serverGate,
    scheduleBulkDispatchReady: serverGate,
    scheduleSmsDispatchConfig: {
      enabled: serverGate, maxRecipientsPerRun: 10,
      maxConcurrentProviderRequests: 1, segmentsPerSecond: 100,
      readinessMessage: "SMS dispatch is unavailable in this test.",
    },
    resolveScheduleNotificationContext: async ({ memberId, sourceId }) => {
      const currentSchedule = h.storeFor("teamSchedules").get(sourceId) || schedule;
      return {
      schedule: currentSchedule,
      member: h.storeFor("teamRosterMembers").get(memberId),
      church: h.storeFor("churches").get(h.churchId),
      assignments: [{ occurrenceId: "occ_1", serviceDate, serviceName: currentSchedule.occurrences[0].name,
        positions: [{ positionId: "position", positionName: "Worship" }],
        startsAt: serviceStartsAt, response: "unanswered" }],
      serviceTimeZone: "UTC",
      responseUrl: `https://www.worshipsync.net/s#v_${String(members.findIndex((member) => member.memberId === memberId) + 1).padStart(32, "a")}`,
    }; },
    prepareScheduleInitialSmsRecipients: async ({ schedule: currentSchedule }) => Object.entries(currentSchedule.assignments?.occ_1 || {}).map(([cellKey, memberId]) => {
      const member = h.storeFor("teamRosterMembers").get(memberId);
      return {
        memberId, member, memberName: `${member?.firstName || "Volunteer"} ${member?.lastName || "Member"}`,
        phoneNumber: member?.phoneNumber,
        assignments: [{ occurrenceId: "occ_1", serviceDate, serviceName: currentSchedule.occurrences[0].name,
          positions: [{ positionId: String(cellKey).split("::")[0], positionName: "Worship" }],
          startsAt: serviceStartsAt }],
        eligibilityStatus: recipientEligible ? "enabled" : "opted_out",
        exclusionKind: recipientEligible ? "" : "opted_out",
        eligible: recipientEligible,
      };
    }),
    isUniqueSmsMemberPhone: async () => true,
  });
  const channelRevision = 3;
  const activationBoundaryAt = "2026-01-01T00:00:00.000Z";
  const authorizedAt = new Date(fixedNow.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const actionId = "published_action_sms_test";
  const claimToken = "current_claim_token";
  const authorization = {
    kind: "church_admin", publicationEventId: "publication_event_sms_test",
    authorizedBy: "admin_a", authorizedAt, activationBoundaryAt,
    authorizationRevision: 2, churchSettingsRevision: 8, teamSettingsRevision: 0,
    channelSettingsRevision: channelRevision, effectiveChannel: "sms",
  };
  const hashValue = (value) => `h_${Buffer.from(String(value)).toString("hex")}`;
  const defaultsId = schedulingSettingsIdFor({ churchId: h.churchId });
  for (const item of schedules) h.storeFor("teamSchedules").set(item.scheduleId, item);
  h.storeFor("teams").set(teamId, { teamId, churchId: h.churchId, memberIds: members.map((member) => member.memberId) });
  for (const member of members) {
    h.storeFor("teamRosterMembers").set(member.memberId, { ...member, churchId: h.churchId });
    const consentId = smsConsentIdForChurchPhone(h.churchId, member.phoneNumber);
    h.storeFor("smsConsents").set(consentId, { consentId, churchId: h.churchId, phoneNumber: member.phoneNumber,
      status: "opted_in", verifiedAt: fixedNow.toISOString(), consentedAt: fixedNow.toISOString() });
  }
  h.storeFor("teamSchedulingAutomationSettings").set(defaultsId, {
    churchId: h.churchId, revision: 8, availabilityAutomationEnabled: true,
    availabilityAutomationActivatedAt: activationBoundaryAt,
    publishedScheduleNotificationChannel: "sms", publishedScheduleNotificationChannelRevision: channelRevision,
    automaticSmsDeliveryEnabled: true, automaticSmsDeliveryActivatedAt: activationBoundaryAt,
    automaticSmsDeliveryAuthorizedAt: authorizedAt, automaticSmsDeliveryAuthorizedBy: "admin_a",
    automaticSmsDeliveryAuthorizationRevision: authorization.authorizationRevision,
  });
  const actions = schedules.map((currentSchedule, scheduleIndex) => {
    const currentActionId = scheduleIndex === 0 ? actionId : `${actionId}_${scheduleIndex + 1}`;
    const currentAuthorization = { ...authorization,
      publicationEventId: scheduleIndex === 0 ? authorization.publicationEventId
        : `${authorization.publicationEventId}_${scheduleIndex + 1}` };
    const action = {
      actionId: currentActionId, churchId: h.churchId, teamId, scheduleId: currentSchedule.scheduleId,
      actionType: "published_schedule_assignment_notification", state: "claimed", claimToken,
      claimExpiresAt: new Date(fixedNow.getTime() + 5 * 60_000).toISOString(),
      assignmentSnapshotHash: publishedScheduleAssignmentSnapshotHash(currentSchedule, hashValue),
      availabilityAutomationActivationBoundaryAt: activationBoundaryAt,
      notificationChannels: { email: false, sms: true },
      notificationSettingsRevision: { church: 8, team: 0, channel: channelRevision },
      publicationEventId: currentAuthorization.publicationEventId,
      publicationTransitionAt: fixedNow.toISOString(),
      smsAuthorization: currentAuthorization,
    };
    h.storeFor("teamSchedulingActions").set(currentActionId, action);
    return action;
  });
  return { h, fixedNow, teamId, schedule, schedules, members, action: actions[0], actions, claimToken, authorization };
};

const seedAutomaticAvailabilitySmsHarness = ({ purpose = "availability_request", channel = "sms",
  serverGate = true, providerSend, getAvailabilityEmailInitialAcceptance, firestoreDb = null,
  beforeSetDoc, beforeAvailabilityContext, uniquePhone = true, isUniqueSmsMemberPhone,
  manualAvailabilityAccess = false } = {}) => {
  const fixedNow = new Date();
  const churchId = "church_a";
  const teamId = "team_a";
  const formId = "form_a";
  const cycleId = "cycle_availability_sms";
  const dueAt = new Date(fixedNow.getTime() - 60_000).toISOString();
  const activationAt = new Date(fixedNow.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const responseDeadlineAt = new Date(fixedNow.getTime() + 14 * 24 * 60 * 60 * 1000).toISOString();
  const responseDeadlineDate = responseDeadlineAt.slice(0, 10);
  let h;
  h = createHarness({ firestore: true, ...(firestoreDb ? { firestoreDb } : {}), providerSend, beforeSetDoc,
    automaticSmsDeliveryEnabled: serverGate, scheduleBulkDispatchReady: serverGate,
    ...(manualAvailabilityAccess ? { authorizeAvailabilityForm: async () => ({
      admin: { user: { uid: "admin_a" } }, scoped: false,
    }) } : {}),
    ...(beforeAvailabilityContext ? { resolveAvailabilityNotificationContext: async (intent) => {
      const context = { form: h.storeFor("teamIntakeForms").get(intent.formId),
        recipient: h.storeFor("teamIntakeRecipients").get(intent.recipientId),
        member: h.storeFor("teamRosterMembers").get(intent.memberId),
        church: h.storeFor("churches").get(churchId), publicUrl: "https://www.worshipsync.net/a/secure-token" };
      await beforeAvailabilityContext({ intent, context, storeFor: h.storeFor });
      return context;
    } } : {}),
    isUniqueSmsMemberPhone: isUniqueSmsMemberPhone || (async () => uniquePhone),
    ...(getAvailabilityEmailInitialAcceptance ? { getAvailabilityEmailInitialAcceptance } : {}),
    scheduleSmsDispatchConfig: { enabled: serverGate, maxRecipientsPerRun: 10,
      maxConcurrentProviderRequests: 1, segmentsPerSecond: 100,
      readinessMessage: "SMS dispatch is unavailable in this test." } });
  const form = { ...h.form, responseDeadline: responseDeadlineDate, endDate: responseDeadlineDate,
    schedulingCycleId: cycleId, purpose: "team_availability" };
  const cycle = {
    cycleId, churchId, teamId, periodId: "2027-01", automationEnabled: true,
    availabilityFormIds: [formId], effectiveConfiguration: { followUpAfterDays: 3 },
    deadlines: {
      availabilityRequest: { dueAt }, availabilityFollowUp: { dueAt },
      availabilityResponse: { dueAt: responseDeadlineAt, localDate: responseDeadlineDate },
    },
  };
  const actionType = purpose === "availability_follow_up" ? "availability_follow_up" : "availability_email_delivery";
  const actionId = schedulingActionIdFor(cycleId, actionType);
  const claimToken = `claim_${purpose}`;
  const action = {
    actionId, churchId, teamId, cycleId, periodId: cycle.periodId, actionType,
    dueAt, state: "claimed", enabled: true, claimToken,
    claimExpiresAt: new Date(fixedNow.getTime() + 5 * 60_000).toISOString(),
    relatedFormId: formId,
  };
  const settingsId = schedulingSettingsIdFor({ churchId });
  h.storeFor("churches").set(churchId, { churchId, name: "First Church", status: "active", serviceTimeZone: "UTC" });
  h.storeFor("teams").set(teamId, { teamId, churchId, memberIds: [h.member.memberId], status: "active" });
  h.storeFor("teamIntakeForms").set(formId, form);
  h.storeFor("teamSchedulingCycles").set(cycleId, cycle);
  h.storeFor("teamSchedulingAutomationSettings").set(settingsId, {
    settingsId, churchId, revision: 8, availabilityAutomationEnabled: true,
    availabilityEmailDeliveryEnabled: channel === "email" || channel === "both",
    automaticSmsDeliveryEnabled: true, automaticSmsDeliveryActivatedAt: activationAt,
    automaticSmsDeliveryAuthorizedAt: activationAt, automaticSmsDeliveryAuthorizedBy: "admin_a",
    automaticSmsDeliveryAuthorizationRevision: 2,
    availabilityRequestNotificationChannel: channel,
    availabilityRequestNotificationChannelRevision: 1,
    availabilityFollowUpNotificationChannel: channel,
    availabilityFollowUpNotificationChannelRevision: 1,
  });
  h.storeFor("teamSchedulingActions").set(actionId, action);
  if (purpose === "availability_follow_up") {
    const initialActionId = schedulingActionIdFor(cycleId, "availability_email_delivery");
    h.storeFor("teamSchedulingActions").set(initialActionId, {
      actionId: initialActionId, churchId, teamId, cycleId, actionType: "availability_email_delivery",
      dueAt, state: "completed", enabled: false, relatedFormId: formId,
    });
  }
  return { h, fixedNow, churchId, teamId, cycleId, formId, form, cycle, action, claimToken, activationAt };
};

const dispatchAutomaticAvailabilitySms = (seed, mode = "live", smsRunContext = null) => seed.h.handler.dispatchAvailabilityAutomatically({
  churchId: seed.churchId, teamId: seed.teamId, cycle: seed.cycle, formId: seed.formId,
  purpose: seed.action.actionType === "availability_follow_up" ? "availability_follow_up" : "availability_request",
  action: seed.action, claimToken: seed.claimToken, mode, runId: "availability-test-run",
  now: () => seed.fixedNow, smsRunContext,
});

test("automatic availability SMS sends one durable period-and-deadline request and fences repeats", async () => {
  const seed = seedAutomaticAvailabilitySmsHarness();
  const first = await dispatchAutomaticAvailabilitySms(seed);
  assert.equal(first.smsAcceptedCount, 1, JSON.stringify(first));
  assert.equal(seed.h.providerCalls, 1);
  const [intent] = [...seed.h.storeFor("notificationIntents").values()];
  assert.equal(intent.status, "sent");
  assert.match(intent.message, /January 2027/);
  assert.match(intent.message, /Reply by/);
  assert.match(intent.message, /\/a\/secure-token/);
  assert.match(intent.message, /Reply STOP to opt out/);
  assert.equal([...seed.h.storeFor("notificationDeliveryFences").values()][0]?.status, "accepted");
  const second = await dispatchAutomaticAvailabilitySms(seed);
  assert.equal(second.smsAcceptedCount, 1);
  assert.equal(seed.h.providerCalls, 1, "the same recipient and purpose cannot be sent twice");
});

test("reviewed manual and automatic availability SMS share the recipient-purpose duplicate fence", async () => {
  const manualFirst = seedAutomaticAvailabilitySmsHarness({ manualAvailabilityAccess: true });
  const manualReview = await manualFirst.h.preview({ requestKey: "manual-before-automatic" });
  assert.equal(manualReview.res.statusCode, 200, JSON.stringify(manualReview.res.payload));
  assert.equal(manualReview.batch.summary.eligible, 1);
  const manualSent = await manualFirst.h.dispatch(manualReview.batch.batchId);
  assert.equal(manualSent.statusCode, 200, JSON.stringify(manualSent.payload));
  assert.equal(manualFirst.h.providerCalls, 1);
  const autoAfterManual = await dispatchAutomaticAvailabilitySms(manualFirst);
  assert.equal(autoAfterManual.smsAcceptedCount, 1);
  assert.equal(manualFirst.h.providerCalls, 1, "manual acceptance is visible to the automatic path");

  const automaticFirst = seedAutomaticAvailabilitySmsHarness({ manualAvailabilityAccess: true });
  const automatic = await dispatchAutomaticAvailabilitySms(automaticFirst);
  assert.equal(automatic.smsAcceptedCount, 1);
  const manualAfterAuto = await automaticFirst.h.preview({ requestKey: "manual-after-automatic" });
  assert.equal(manualAfterAuto.res.statusCode, 200, JSON.stringify(manualAfterAuto.res.payload));
  assert.equal(manualAfterAuto.batch.summary.eligible, 0);
  assert.equal(manualAfterAuto.batch.recipients[0].status, "excluded");
  assert.equal(automaticFirst.h.providerCalls, 1, "automatic acceptance blocks a duplicate manual initial request");
});

test("manual availability follow-up acceptance blocks the automatic follow-up identity", async () => {
  const seed = seedAutomaticAvailabilitySmsHarness({ manualAvailabilityAccess: true });
  const initial = await dispatchAutomaticAvailabilitySms(seed);
  assert.equal(initial.smsAcceptedCount, 1);
  const manualReminder = await seed.h.preview({ intentType: "availability_reminder",
    audienceType: "nonresponders", requestKey: "manual-reminder-before-automatic" });
  assert.equal(manualReminder.res.statusCode, 200, JSON.stringify(manualReminder.res.payload));
  assert.equal(manualReminder.batch.summary.eligible, 1);
  const sent = await seed.h.dispatch(manualReminder.batch.batchId);
  assert.equal(sent.statusCode, 200, JSON.stringify(sent.payload));
  assert.equal(seed.h.providerCalls, 2);

  const followUpActionId = schedulingActionIdFor(seed.cycleId, "availability_follow_up");
  seed.action = { ...seed.action, actionId: followUpActionId, actionType: "availability_follow_up" };
  seed.h.storeFor("teamSchedulingActions").set(followUpActionId, seed.action);
  const automaticReminder = await dispatchAutomaticAvailabilitySms(seed);
  assert.equal(automaticReminder.smsAcceptedCount, 1);
  assert.equal(seed.h.providerCalls, 2, "the explicit manual reminder round remains the only sent reminder");
});

test("concurrent automatic availability SMS dispatches claim one provider attempt", async () => {
  const seed = seedAutomaticAvailabilitySmsHarness();
  const results = await Promise.all([
    dispatchAutomaticAvailabilitySms(seed),
    dispatchAutomaticAvailabilitySms(seed),
  ]);
  assert.equal(seed.h.providerCalls, 1);
  assert.equal(results.reduce((count, result) => count + Number(result.smsAcceptedCount || 0), 0), 1);
});

test("concurrent reviewed manual and automatic availability SMS dispatches reach one provider call", async () => {
  const seed = seedAutomaticAvailabilitySmsHarness({ manualAvailabilityAccess: true });
  const manualReview = await seed.h.preview({ requestKey: "concurrent-manual-automatic" });
  assert.equal(manualReview.batch.summary.eligible, 1);
  const [manual, automatic] = await Promise.all([
    seed.h.dispatch(manualReview.batch.batchId),
    dispatchAutomaticAvailabilitySms(seed),
  ]);
  assert.equal(manual.statusCode, 200, JSON.stringify(manual.payload));
  assert.ok([0, 1].includes(automatic.smsAcceptedCount), JSON.stringify(automatic));
  assert.equal(seed.h.providerCalls, 1);
});

test("availability SMS rechecks phone and consent after recipient preparation", async () => {
  for (const change of ["phone", "consent"]) {
    const seed = seedAutomaticAvailabilitySmsHarness({ beforeAvailabilityContext: ({ storeFor }) => {
      if (change === "phone") {
        storeFor("teamRosterMembers").get("member_a").phoneNumber = "+14155550987";
      } else {
        storeFor("smsConsents").get(smsConsentIdForChurchPhone("church_a", "+14155550123")).status = "opted_out";
      }
    } });
    const result = await dispatchAutomaticAvailabilitySms(seed);
    assert.equal(seed.h.providerCalls, 0, `${change} changes before dispatch prevent the provider call`);
    assert.equal(result.smsExcludedCount, 1, JSON.stringify(result));
  }
});

test("availability SMS stops after the authoritative response deadline", async () => {
  const seed = seedAutomaticAvailabilitySmsHarness();
  const yesterday = new Date(seed.fixedNow.getTime() - 24 * 60 * 60 * 1000);
  seed.cycle.deadlines.availabilityResponse.dueAt = yesterday.toISOString();
  seed.cycle.deadlines.availabilityResponse.localDate = yesterday.toISOString().slice(0, 10);
  seed.form.responseDeadline = yesterday.toISOString().slice(0, 10);
  seed.form.endDate = seed.form.responseDeadline;
  seed.h.storeFor("teamSchedulingCycles").set(seed.cycleId, seed.cycle);
  seed.h.storeFor("teamIntakeForms").set(seed.formId, seed.form);
  const result = await dispatchAutomaticAvailabilitySms(seed);
  assert.equal(seed.h.providerCalls, 0);
  assert.notEqual(result.smsAcceptedCount, 1);
});

test("availability SMS consent is church-specific", async () => {
  const seed = seedAutomaticAvailabilitySmsHarness();
  const churchConsentId = smsConsentIdForChurchPhone("church_a", "+14155550123");
  seed.h.storeFor("smsConsents").delete(churchConsentId);
  const otherChurchConsentId = smsConsentIdForChurchPhone("church_b", "+14155550123");
  seed.h.storeFor("smsConsents").set(otherChurchConsentId, {
    consentId: otherChurchConsentId, churchId: "church_b", phoneNumber: "+14155550123",
    status: "opted_in", verifiedAt: new Date().toISOString(),
  });
  const result = await dispatchAutomaticAvailabilitySms(seed);
  assert.equal(seed.h.providerCalls, 0);
  assert.equal(result.smsMissingConsentCount, 1);
});

test("Firestore availability and published-schedule SMS share the ten-recipient processor budget", { skip: !firestoreEmulatorAvailable }, async () => {
  await clearFirestoreEmulator();
  const app = initializeApp({ projectId: firestoreEmulatorProjectId }, `availability-schedule-sms-budget-${randomUUID()}`);
  const db = getFirestore(app);
  try {
  const scheduleSeed = seedAutomaticScheduleSmsHarness({ serverGate: true, recipientCount: 10, firestoreDb: db });
  const availabilitySeed = seedAutomaticAvailabilitySmsHarness({ firestoreDb: db });
  const shared = scheduleSeed.h;
  for (const [collection, rows] of availabilitySeed.h.collections) {
    for (const [id, value] of rows) {
      if (collection === "teamSchedulingAutomationSettings") {
        const existing = shared.storeFor(collection).get(id) || {};
        shared.storeFor(collection).set(id, { ...value, ...existing,
          availabilityEmailDeliveryEnabled: value.availabilityEmailDeliveryEnabled,
          availabilityRequestNotificationChannel: value.availabilityRequestNotificationChannel,
          availabilityRequestNotificationChannelRevision: value.availabilityRequestNotificationChannelRevision,
          availabilityFollowUpNotificationChannel: value.availabilityFollowUpNotificationChannel,
          availabilityFollowUpNotificationChannelRevision: value.availabilityFollowUpNotificationChannelRevision,
        });
      } else if (collection === "teams") {
        const existing = shared.storeFor(collection).get(id) || {};
        shared.storeFor(collection).set(id, { ...existing, ...value,
          memberIds: [...new Set([...(existing.memberIds || []), ...(value.memberIds || [])])] });
      } else if (["teamIntakeForms", "teamIntakeRecipients", "teamSchedulingCycles", "teamSchedulingActions"].includes(collection)) {
        shared.storeFor(collection).set(id, value);
      } else if (!shared.storeFor(collection).has(id)) shared.storeFor(collection).set(id, value);
    }
  }
  availabilitySeed.h = shared;
  await shared.seedFirestore();
  const sharedContext = shared.handler.createAutomaticScheduleSmsRunContext();
  const availability = await dispatchAutomaticAvailabilitySms(availabilitySeed, "live", sharedContext);
  assert.equal(availability.smsAcceptedCount, 1, JSON.stringify({ availability,
    settings: shared.storeFor("teamSchedulingAutomationSettings").get(schedulingSettingsIdFor({ churchId: shared.churchId })),
    action: shared.storeFor("teamSchedulingActions").get(availabilitySeed.action.actionId) }));
  const schedule = await shared.handler.dispatchAutomatically({
    churchId: shared.churchId, teamId: scheduleSeed.teamId, scheduleId: scheduleSeed.schedule.scheduleId,
    action: scheduleSeed.action, claimToken: scheduleSeed.claimToken, mode: "live",
    now: () => scheduleSeed.fixedNow, smsRunContext: sharedContext,
  });
  assert.equal(schedule.smsAcceptedCount, 9, JSON.stringify({ schedule,
    scheduleAction: shared.storeFor("teamSchedulingActions").get(scheduleSeed.action.actionId),
    recipientCount: scheduleSeed.action.smsAuthorization && shared.storeFor("teamSchedules").get(scheduleSeed.schedule.scheduleId)?.assignments }));
  assert.equal(schedule.workDeferred, true);
  const firstBudget = sharedContext.smsBudget.snapshot();
  assert.equal(firstBudget.reservedRecipients, 10);
  assert.ok(firstBudget.reservedSegments <= 30);
  assert.equal(shared.providerCalls, 10);
  assert.equal((await db.collection("smsDeliveryAttempts").get()).size, 10,
    "budget-deferred work has no provider attempt record");

  const nextInvocation = shared.handler.createAutomaticScheduleSmsRunContext();
  const resumed = await shared.handler.dispatchAutomatically({
    churchId: shared.churchId, teamId: scheduleSeed.teamId, scheduleId: scheduleSeed.schedule.scheduleId,
    action: scheduleSeed.action, claimToken: scheduleSeed.claimToken, mode: "live",
    now: () => scheduleSeed.fixedNow, smsRunContext: nextInvocation,
  });
  assert.equal(resumed.smsAcceptedCount, 10, "the second summary includes the nine previously accepted recipients");
  assert.equal(shared.providerCalls, 11);
  assert.equal((await db.collection("smsDeliveryAttempts").get()).size, 11);
  } finally {
    await deleteApp(app);
  }
});

test("availability channel Both can pair an SMS request with a prior email request; SMS-only does not", async () => {
  for (const channel of ["both", "sms"]) {
    const seed = seedAutomaticAvailabilitySmsHarness({ channel });
    seed.h.storeFor("notificationIntents").set("accepted_email_initial", {
      intentId: "accepted_email_initial", churchId: seed.churchId,
      sourceType: "team_intake_recipient", sourceId: seed.h.recipient.recipientId,
      intentType: "availability_request", channel: "email", status: "sent",
      formId: seed.formId, recipientId: seed.h.recipient.recipientId, memberId: seed.h.member.memberId,
      providerAcceptedAt: new Date(seed.fixedNow.getTime() - 60_000).toISOString(),
    });
    const result = await dispatchAutomaticAvailabilitySms(seed);
    assert.equal(seed.h.providerCalls, channel === "both" ? 1 : 0);
    assert.equal(result.smsAcceptedCount, channel === "both" ? 1 : 0);
    assert.equal(result.smsExcludedCount, channel === "sms" ? 1 : 0);
  }
});

test("availability follow-up SMS requires a prior accepted initial request and preserves channel timing", async () => {
  const acceptedAt = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString();
  const seed = seedAutomaticAvailabilitySmsHarness({ purpose: "availability_follow_up", channel: "sms",
    getAvailabilityEmailInitialAcceptance: async () => ({ acceptedAt }) });
  const result = await dispatchAutomaticAvailabilitySms(seed);
  assert.equal(result.smsAcceptedCount, 1);
  assert.equal(seed.h.providerCalls, 1);
  const [intent] = [...seed.h.storeFor("notificationIntents").values()];
  assert.equal(intent.intentType, "availability_reminder");
  assert.match(intent.message, /reminder/i);
});

test("accepted initial SMS supplies contact evidence for a later SMS follow-up", async () => {
  const seed = seedAutomaticAvailabilitySmsHarness();
  const initial = await dispatchAutomaticAvailabilitySms(seed);
  assert.equal(initial.smsAcceptedCount, 1);
  const initialIntent = [...seed.h.storeFor("notificationIntents").values()][0];
  const acceptedAt = new Date(seed.fixedNow.getTime() - 4 * 24 * 60 * 60 * 1000).toISOString();
  initialIntent.sentAt = acceptedAt;
  seed.h.storeFor("notificationIntents").set(initialIntent.intentId, initialIntent);
  const initialAttempt = seed.h.storeFor("smsDeliveryAttempts").get(initialIntent.attemptId);
  seed.h.storeFor("smsDeliveryAttempts").set(initialAttempt.attemptId, { ...initialAttempt, acceptedAt });
  seed.h.storeFor("teamSchedulingActions").set(seed.action.actionId, { ...seed.action,
    state: "completed", enabled: false, claimToken: null, claimExpiresAt: null });
  const followUpActionId = schedulingActionIdFor(seed.cycleId, "availability_follow_up");
  seed.action = { ...seed.action, actionId: followUpActionId, actionType: "availability_follow_up" };
  seed.h.storeFor("teamSchedulingActions").set(followUpActionId, seed.action);
  const followUp = await dispatchAutomaticAvailabilitySms(seed);
  assert.equal(followUp.smsAcceptedCount, 1);
  assert.equal(seed.h.providerCalls, 2);
});

test("execute prepares availability SMS, while dry-run and pre-authorization cycles create no intents", async () => {
  const executeSeed = seedAutomaticAvailabilitySmsHarness({ serverGate: false });
  const execute = await dispatchAutomaticAvailabilitySms(executeSeed, "execute");
  assert.equal(execute.preparedOnly, true);
  assert.equal(execute.smsPreparedCount, 1);
  assert.equal(executeSeed.h.providerCalls, 0);
  assert.equal([...executeSeed.h.storeFor("notificationIntents").values()][0]?.status, "ready");

  const dryRunSeed = seedAutomaticAvailabilitySmsHarness();
  const dryRun = await dispatchAutomaticAvailabilitySms(dryRunSeed, "dry-run");
  assert.equal(dryRun.dryRun, true);
  assert.equal(dryRunSeed.h.storeFor("notificationIntents").size, 0);
  assert.equal(dryRunSeed.h.providerCalls, 0);

  const oldSeed = seedAutomaticAvailabilitySmsHarness();
  oldSeed.h.storeFor("teamSchedulingAutomationSettings").get(schedulingSettingsIdFor({ churchId: oldSeed.churchId })).automaticSmsDeliveryActivatedAt =
    new Date(oldSeed.fixedNow.getTime() + 60_000).toISOString();
  const oldCycle = await dispatchAutomaticAvailabilitySms(oldSeed);
  assert.equal(oldCycle.lifecycle, "availability_sms_historical_backfill_withheld");
  assert.equal(oldSeed.h.storeFor("notificationIntents").size, 0);
  assert.equal(oldSeed.h.providerCalls, 0);
});

test("responded, revoked, and shared-number availability recipients never reach the provider", async () => {
  for (const state of ["responded", "revoked", "shared"]) {
    const seed = seedAutomaticAvailabilitySmsHarness({ uniquePhone: state !== "shared" });
    const recipient = seed.h.storeFor("teamIntakeRecipients").get(seed.h.recipient.recipientId);
    if (state === "responded") recipient.respondedAt = new Date().toISOString();
    if (state === "revoked") recipient.revokedAt = new Date().toISOString();
    const result = await dispatchAutomaticAvailabilitySms(seed);
    assert.equal(seed.h.providerCalls, 0);
    if (state === "shared") assert.equal(result.smsSharedNumberCount, 1, JSON.stringify(result));
    else assert.equal(result.smsExcludedCount, 1, JSON.stringify(result));
  }
});

test("uncertain automatic availability SMS is not retried as a duplicate", async () => {
  const seed = seedAutomaticAvailabilitySmsHarness({
    providerSend: async () => { throw Object.assign(new Error("Provider response lost."), { code: "ECONNRESET" }); },
  });
  const first = await dispatchAutomaticAvailabilitySms(seed);
  assert.equal(first.smsUncertainCount, 1);
  assert.equal(seed.h.providerCalls, 1);
  const second = await dispatchAutomaticAvailabilitySms(seed);
  assert.equal(second.smsUncertainCount, 1);
  assert.equal(seed.h.providerCalls, 1);
});

test("Firestore emulator stores automatic availability SMS delivery evidence and reuses it", { skip: !firestoreEmulatorAvailable }, async () => {
  await clearFirestoreEmulator();
  const app = initializeApp({ projectId: firestoreEmulatorProjectId }, `availability-sms-${randomUUID()}`);
  const db = getFirestore(app);
  try {
    const seed = seedAutomaticAvailabilitySmsHarness({ firestoreDb: db });
    await seed.h.seedFirestore();
    const first = await dispatchAutomaticAvailabilitySms(seed);
    assert.equal(first.smsAcceptedCount, 1);
    assert.equal(seed.h.providerCalls, 1);
    const intents = await db.collection("notificationIntents").get();
    assert.equal(intents.size, 1);
    assert.equal(intents.docs[0].data().status, "sent");
    const attempts = await db.collection("smsDeliveryAttempts").get();
    assert.equal(attempts.size, 1);
    const second = await dispatchAutomaticAvailabilitySms(seed);
    assert.equal(second.smsAcceptedCount, 1);
    assert.equal(seed.h.providerCalls, 1);
  } finally {
    await deleteApp(app);
  }
});

test("Firestore manual and automatic availability sends share one live duplicate fence", { skip: !firestoreEmulatorAvailable }, async () => {
  await clearFirestoreEmulator();
  const app = initializeApp({ projectId: firestoreEmulatorProjectId }, `availability-sms-overlap-${randomUUID()}`);
  const db = getFirestore(app);
  try {
    const seed = seedAutomaticAvailabilitySmsHarness({ firestoreDb: db, manualAvailabilityAccess: true });
    await seed.h.seedFirestore();
    const manualReview = await seed.h.preview({ requestKey: "firestore-manual-before-auto" });
    assert.equal(manualReview.res.statusCode, 200, JSON.stringify(manualReview.res.payload));
    assert.equal(manualReview.batch.summary.eligible, 1);
    const [manual, automatic] = await Promise.all([
      seed.h.dispatch(manualReview.batch.batchId),
      dispatchAutomaticAvailabilitySms(seed),
    ]);
    assert.equal(manual.statusCode, 200, JSON.stringify(manual.payload));
    assert.ok([0, 1].includes(automatic.smsAcceptedCount), JSON.stringify(automatic));
    assert.equal(seed.h.providerCalls, 1, "reviewed and automatic sends compete through one Firestore fence");
    const fenceRows = await db.collection("notificationDeliveryFences").get();
    assert.equal(fenceRows.size, 1);
    assert.equal(fenceRows.docs[0].data().status, "accepted");
    await dispatchAutomaticAvailabilitySms(seed);
    assert.equal(seed.h.providerCalls, 1, "repeated processor dispatch does not repeat accepted work");
  } finally {
    await deleteApp(app);
  }
});

test("Firestore automatic availability dispatch rechecks consent immediately before provider call", { skip: !firestoreEmulatorAvailable }, async () => {
  await clearFirestoreEmulator();
  const app = initializeApp({ projectId: firestoreEmulatorProjectId }, `availability-sms-consent-recheck-${randomUUID()}`);
  const db = getFirestore(app);
  try {
    const consentId = smsConsentIdForChurchPhone("church_a", "+14155550123");
    let uniquenessChecks = 0;
    const seed = seedAutomaticAvailabilitySmsHarness({ firestoreDb: db,
      isUniqueSmsMemberPhone: async ({ transaction } = {}) => {
        uniquenessChecks += 1;
        if (uniquenessChecks === 4) {
          assert.ok(transaction, "the dispatch-time consent change must use its active Firestore transaction");
          transaction.update(db.collection("smsConsents").doc(consentId), { status: "opted_out" });
        }
        return true;
      },
    });
    await seed.h.seedFirestore();
    const result = await dispatchAutomaticAvailabilitySms(seed);
    assert.ok(uniquenessChecks >= 4, `expected dispatch-time consent revalidation; checks=${uniquenessChecks}`);
    assert.equal(seed.h.providerCalls, 0);
    assert.notEqual(result.smsAcceptedCount, 1);
    assert.equal((await db.collection("smsConsents").doc(consentId).get()).data().status, "opted_out");
  } finally {
    await deleteApp(app);
  }
});

const seedReplacementVacancy = (h, holderId = "member_c") => {
  const schedule = h.storeFor("teamSchedules").get(h.schedule.scheduleId) || h.schedule;
  const startsAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  const respondedAt = new Date(Date.now() - 60 * 1000).toISOString();
  if (!h.storeFor("teamRosterMembers").has(holderId)) {
    h.storeFor("teamRosterMembers").set(holderId, {
      memberId: holderId, churchId: h.churchId, firstName: "Jordan", lastName: "Holder", phoneNumber: h.phoneNumber,
    });
  }
  const updated = {
    ...schedule,
    occurrences: schedule.occurrences.map((occurrence) => occurrence.occurrenceId === "occ_1"
      ? { ...occurrence, startsAt } : occurrence),
    assignments: { ...(schedule.assignments || {}), occ_1: { ...(schedule.assignments?.occ_1 || {}),
      "position::0": { primaryMemberId: holderId } } },
    responses: { ...(schedule.responses || {}), occ_1: { ...(schedule.responses?.occ_1 || {}),
      "position::0": { memberId: holderId, response: "declined", respondedAt } } },
  };
  h.storeFor("teamSchedules").set(h.schedule.scheduleId, updated);
  return updated;
};

test("reviewed batch persistence omits a missing optional exclusion reason", async () => {
  let intent = {
    intentId: "intent-legacy", churchId: "church_a", batchId: "batch-legacy", sourceType: "custom_message",
    intentType: "custom_message", memberId: "member_a", status: "preview",
    approvalSnapshot: { approvalVersion: "approval-v1", expiresAt: Date.now() + 60_000 },
  };
  const batch = {
    batchId: "batch-legacy", churchId: "church_a", intentIds: [intent.intentId],
    recipients: [{ memberId: "member_a", intentId: intent.intentId, status: "preview", approvalVersion: "approval-v1", segmentCount: 1 }],
  };
  const result = await executeReviewedNotificationBatch({
    batch,
    getIntent: async () => intent,
    matchesSource: (current) => current.sourceType === "custom_message",
    isStaleSending: () => false,
    markUnknownAfterInterruption: async (current) => current,
    sendReviewedIntent: async () => {
      intent = { ...intent, status: "sent", outcome: "confirmed" };
      return { success: true };
    },
    nowIso: () => new Date().toISOString(),
  });
  assert.equal(Object.hasOwn(result.recipients[0], "exclusionReason"), false);
  assert.doesNotThrow(() => JSON.stringify(result));
});

for (const firestore of [false, true]) {
  test(`custom message uses reviewed intents and a separate durable operation (${firestore ? "transaction fake" : "memory"})`, async () => {
    const h = createHarness({ firestore });
    const prepare = async (requestKey) => {
      const res = h.makeResponse();
      await h.handler.prepareCustomBatch({ params: { churchId: h.churchId }, body: {
        memberIds: [h.member.memberId], message: "Practice Friday.", requestKey,
      } }, res);
      assert.equal(res.statusCode, 200, res.payload?.errorMessage);
      return res.payload.batch;
    };
    const first = await prepare("operation-one");
    assert.equal(h.providerCalls, 0);
    assert.equal(first.message, "Practice Friday. Reply STOP to opt out.");
    assert.equal(first.summary.eligible, 1);
    assert.match(first.recipients[0].destinationFingerprint, /^[a-f0-9]{64}$/);
    assert.match(first.recipients[0].approvalBindingFingerprint, /^[a-f0-9]{64}$/);
    assert.equal(JSON.stringify(first).includes(h.phoneNumber), false);
    assert.equal((await prepare("operation-one")).batchId, first.batchId);
    const sent = await h.dispatch(first.batchId);
    assert.equal(sent.statusCode, 200, sent.payload?.errorMessage);
    assert.equal(h.providerCalls, 1);
    assert.equal((await h.dispatch(first.batchId)).statusCode, 409);
    assert.equal(h.providerCalls, 1);
    const second = await prepare("operation-two");
    assert.notEqual(second.batchId, first.batchId);
    assert.equal(second.recipients[0].destinationFingerprint, first.recipients[0].destinationFingerprint);
    assert.equal(second.recipients[0].approvalBindingFingerprint, first.recipients[0].approvalBindingFingerprint);
    assert.equal((await h.dispatch(second.batchId)).statusCode, 200);
    assert.equal(h.providerCalls, 2);
    const consentId = smsConsentIdForChurchPhone(h.churchId, h.phoneNumber);
    const currentConsent = h.storeFor("smsConsents").get(consentId);
    h.storeFor("smsConsents").set(consentId, { ...currentConsent, consentedAt: "2026-10-22T12:00:00.000Z" });
    const consentChanged = await prepare("operation-three");
    assert.equal(consentChanged.recipients[0].destinationFingerprint, second.recipients[0].destinationFingerprint);
    assert.notEqual(consentChanged.recipients[0].approvalBindingFingerprint, second.recipients[0].approvalBindingFingerprint);
    assert.equal(h.providerCalls, 2);
    const history = h.makeResponse();
    await h.handler.listMessageHistory({ params: { churchId: h.churchId }, query: {} }, history);
    assert.equal(history.statusCode, 200, history.payload?.errorMessage);
    assert.equal(history.payload.entries.filter((entry) => entry.messageType === "custom_message").length, 2);
  });
}

test("custom message preparation needs no feature switch and rejects foreign or archived members", async () => {
  const h = createHarness();
  const prepare = async (memberId) => {
    const res = h.makeResponse();
    await h.handler.prepareCustomBatch({ params: { churchId: h.churchId }, body: {
      memberIds: [memberId], message: "Practice Friday.", requestKey: randomUUID(),
    } }, res);
    return res;
  };
  const prepared = await prepare(h.member.memberId);
  assert.equal(prepared.statusCode, 200, prepared.payload?.errorMessage);
  assert.equal(prepared.payload.enabled, undefined);
  assert.equal(prepared.payload.batch.summary.eligible, 1);
  assert.equal(h.providerCalls, 0);
  h.storeFor("teamRosterMembers").set("foreign", { memberId: "foreign", churchId: "other", phoneNumber: h.phoneNumber });
  assert.equal((await prepare("foreign")).statusCode, 403);
  h.storeFor("teamRosterMembers").set("archived", { memberId: "archived", churchId: h.churchId, archivedAt: "now", phoneNumber: h.phoneNumber });
  assert.equal((await prepare("archived")).statusCode, 403);
});

test("custom direct send requires explicit confirmation and accepts an approved operation", async () => {
  const h = createHarness();
  const prepared = h.makeResponse();
  await h.handler.prepareCustomBatch({ params: { churchId: h.churchId }, body: {
    memberIds: [h.member.memberId], message: "Practice Friday.", requestKey: "direct-reviewed-send",
  } }, prepared);
  assert.equal(prepared.statusCode, 200, prepared.payload?.errorMessage);
  const intentId = prepared.payload.batch.intentIds[0];
  const intent = await h.getDoc("notificationIntents", intentId);
  const unconfirmed = h.makeResponse();
  await h.handler.sendIntent({ params: { churchId: h.churchId, intentId }, body: {
    approvalVersion: intent.approvalSnapshot.approvalVersion,
  } }, unconfirmed);
  assert.equal(unconfirmed.statusCode, 400);
  assert.equal(h.providerCalls, 0);
  const sent = await h.send(intentId);
  assert.equal(sent.statusCode, 200, sent.payload?.errorMessage);
  assert.equal(h.providerCalls, 1);
  assert.equal((await h.send(intentId)).statusCode, 409);
  assert.equal(h.providerCalls, 1);
});

test("custom batch pre-provider failure is reported as not sent and the same approval can recover", async () => {
  let failAuthorizationAtCall = 0;
  let authorizationCalls = 0;
  const assertFirestoreSerializable = (value, path = "notification batch") => {
    if (value === undefined) throw new TypeError(`${path} must not contain undefined`);
    if (Array.isArray(value)) {
      value.forEach((item, index) => assertFirestoreSerializable(item, `${path}[${index}]`));
    } else if (value && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        assertFirestoreSerializable(item, `${path}.${key}`);
      }
    }
  };
  const h = createHarness({
    beforeSetDoc: (collection, _id, data) => {
      if (collection === "notificationBatches") assertFirestoreSerializable(data);
    },
    authorizeCustomMember: async () => {
      authorizationCalls += 1;
      if (failAuthorizationAtCall && authorizationCalls === failAuthorizationAtCall) {
        throw new TypeError("Cannot read properties of undefined (reading 'x-csrf-token')");
      }
      return { admin: { user: { uid: "admin_a" } }, scoped: false };
    },
  });
  const prepared = h.makeResponse();
  await h.handler.prepareCustomBatch({ params: { churchId: h.churchId }, body: {
    memberIds: [h.member.memberId], message: "Practice Friday.", requestKey: "pre-provider-recovery",
  } }, prepared);
  assert.equal(prepared.statusCode, 200, prepared.payload?.errorMessage);
  const batchId = prepared.payload.batch.batchId;
  const intentId = prepared.payload.batch.intentIds[0];
  const approvalVersion = prepared.payload.batch.recipients[0].approvalVersion;
  authorizationCalls = 0;
  failAuthorizationAtCall = 2; // Batch authorization succeeds; per-intent authorization fails before claim.

  const failed = await h.dispatch(batchId);
  assert.equal(failed.statusCode, 500);
  assert.equal(failed.payload.outcome, "not_sent");
  assert.equal(failed.payload.errorMessage, "Could not send this message.");
  assert.doesNotMatch(failed.payload.errorMessage, /Cannot read properties/);
  assert.equal(h.providerCalls, 0);
  const untouchedIntent = await h.getDoc("notificationIntents", intentId);
  assert.equal(untouchedIntent.status, "preview");
  assert.equal(untouchedIntent.attemptId, undefined);
  const retryableBatch = await h.getDoc("notificationBatches", batchId);
  assert.equal(retryableBatch.status, "prepared");
  assert.equal(retryableBatch.reviewVersion, prepared.payload.batch.approvalVersion);
  assert.equal(retryableBatch.recipients[0].approvalVersion, approvalVersion);
  assert.equal((await h.getDoc("notificationIntents", intentId)).approvalSnapshot.approvalVersion, approvalVersion);

  failAuthorizationAtCall = 0;
  const recovered = await h.dispatch(batchId);
  assert.equal(recovered.statusCode, 200, recovered.payload?.errorMessage);
  assert.equal(recovered.payload.batch.summary.sent, 1);
  assert.equal(h.providerCalls, 1);
  const sentIntent = await h.getDoc("notificationIntents", intentId);
  assert.equal(sentIntent.status, "sent");
  assert.equal(sentIntent.approvalSnapshot.approvalVersion, approvalVersion);
  const sentBatch = await h.getDoc("notificationBatches", batchId);
  assert.equal(sentBatch.status, "sent");
  assert.equal(sentBatch.recipients[0].approvalVersion, approvalVersion);
  const ownedAttempt = await h.getDoc("smsDeliveryAttempts", sentIntent.attemptId);
  assert.equal(ownedAttempt.notificationIntentId, intentId);
  assert.equal(ownedAttempt.batchId, batchId);
  assert.equal(ownedAttempt.providerCallStarted, true);
  assert.equal(ownedAttempt.outcome, "confirmed");
  assert.equal((await h.dispatch(batchId)).statusCode, 409);
  assert.equal(h.providerCalls, 1, "a completed approval replay does not duplicate the provider request");
});

test("a missing attempt at the provider-start gate stays uncertain and cannot be retried", async () => {
  const sharedCollections = new Map([["smsDeliveryAttempts", new Map()]]);
  const h = createHarness({
    sharedCollections,
    authorizeCustomMember: async () => ({ admin: { user: { uid: "admin_a" } }, scoped: false }),
    beforeSetDoc: async (collection, id, data) => {
      if (collection === "smsDeliveryAttempts" && data.providerCallStarted === true) {
        sharedCollections.get("smsDeliveryAttempts").delete(id);
        throw new Error("The attempt record disappeared before the provider gate.");
      }
    },
  });
  const prepared = h.makeResponse();
  await h.handler.prepareCustomBatch({ params: { churchId: h.churchId }, body: {
    memberIds: [h.member.memberId], message: "Practice Friday.", requestKey: "missing-attempt-is-uncertain",
  } }, prepared);
  assert.equal(prepared.statusCode, 200, prepared.payload?.errorMessage);
  const intentId = prepared.payload.batch.intentIds[0];

  const first = await h.send(intentId);
  assert.equal(first.statusCode, 500);
  assert.equal(first.payload.outcome, "unknown");
  assert.equal(h.providerCalls, 0);
  assert.equal(await h.getDoc("smsDeliveryAttempts", (await h.getDoc("notificationIntents", intentId)).attemptId), null);
  const uncertainIntent = await h.getDoc("notificationIntents", intentId);
  assert.equal(uncertainIntent.status, "unknown");
  assert.equal(uncertainIntent.outcome, "unknown");

  const replay = await h.send(intentId);
  assert.equal(replay.statusCode, 409);
  assert.equal(replay.payload.outcome, "unknown");
  assert.equal(h.providerCalls, 0, "uncertain outcome blocks a second provider call");
});

test("custom message accepts 500 unique recipients after deduplicating IDs", async () => {
  const h = createHarness();
  const memberIds = Array.from({ length: 500 }, (_, index) => `bulk-member-${index + 1}`);
  for (const [index, memberId] of memberIds.entries()) {
    h.storeFor("teamRosterMembers").set(memberId, {
      ...h.member, memberId, firstName: `Volunteer${index + 1}`, phoneNumber: h.phoneNumber,
    });
  }
  const prepared = h.makeResponse();
  await h.handler.prepareCustomBatch({ params: { churchId: h.churchId }, body: {
    memberIds: [...memberIds, memberIds[0], memberIds[499]],
    message: "Practice Friday.", requestKey: "exact-500-unique-members",
  } }, prepared);
  assert.equal(prepared.statusCode, 200, prepared.payload?.errorMessage);
  assert.equal(prepared.payload.batch.selectedMemberIds.length, 500);
  assert.equal(prepared.payload.batch.recipients.length, 500);
  assert.equal(prepared.payload.batch.summary.eligible, 500);
  assert.equal(h.storeFor("notificationIntents").size, 500);
  assert.equal(h.providerCalls, 0);
});

test("custom message rejects 501 unique recipients before reserving a batch or intents", async () => {
  const h = createHarness();
  const memberIds = Array.from({ length: 501 }, (_, index) => `too-many-${index + 1}`);
  const rejected = h.makeResponse();
  await h.handler.prepareCustomBatch({ params: { churchId: h.churchId }, body: {
    memberIds, message: "Practice Friday.", requestKey: "reject-501-members",
  } }, rejected);
  assert.equal(rejected.statusCode, 400);
  assert.equal(rejected.payload.errorMessage, "Select 500 or fewer volunteers, then try again.");
  assert.equal(h.storeFor("notificationBatches").size, 0);
  assert.equal(h.storeFor("notificationIntents").size, 0);
  assert.equal(h.providerCalls, 0);
});

test("availability SMS preparation rejects an oversized selected audience before reserving a batch", async () => {
  const h = createHarness();
  const rejected = h.makeResponse();
  await h.handler.prepareAvailabilityBatch({ params: { churchId: h.churchId }, body: {
    intentType: "availability_request", formId: h.form.formId,
    memberIds: Array.from({ length: 501 }, (_, index) => `availability-${index + 1}`),
    requestKey: "reject-large-availability-audience",
  } }, rejected);
  assert.equal(rejected.statusCode, 400);
  assert.equal(rejected.payload.errorMessage, "Select 500 or fewer volunteers, then try again.");
  assert.equal(h.storeFor("notificationBatches").size, 0);
  assert.equal(h.storeFor("notificationIntents").size, 0);
  assert.equal(h.providerCalls, 0);
});

test("custom batch authorization exceptions are not exposed as delivery explanations", async () => {
  let failAuthorization = false;
  const h = createHarness({
    authorizeCustomMember: async () => {
      if (failAuthorization) throw new TypeError("Cannot read properties of undefined (reading 'x-csrf-token')");
      return { admin: { user: { uid: "admin_a" } }, scoped: false };
    },
  });
  const prepared = h.makeResponse();
  await h.handler.prepareCustomBatch({ params: { churchId: h.churchId }, body: {
    memberIds: [h.member.memberId], message: "Practice Friday.", requestKey: "safe-batch-error",
  } }, prepared);
  assert.equal(prepared.statusCode, 200, prepared.payload?.errorMessage);
  failAuthorization = true;

  const failed = await h.dispatch(prepared.payload.batch.batchId);
  assert.equal(failed.statusCode, 500);
  assert.equal(failed.payload.errorMessage, "Could not send this message batch.");
  assert.doesNotMatch(failed.payload.errorMessage, /Cannot read properties/);
  assert.equal((await h.getDoc("notificationBatches", prepared.payload.batch.batchId)).status, "prepared");
  assert.equal(h.providerCalls, 0);
});

for (const firestore of [false, true]) {
  test(`custom dispatch refuses an expired approval without reaching the provider (${firestore ? "transaction fake" : "memory"})`, async () => {
    const h = createHarness({ firestore });
    const prepared = h.makeResponse();
    await h.handler.prepareCustomBatch({ params: { churchId: h.churchId }, body: {
      memberIds: [h.member.memberId], message: "Practice Friday.", requestKey: `expired-${firestore}`,
    } }, prepared);
    assert.equal(prepared.statusCode, 200, prepared.payload?.errorMessage);
    const intentId = prepared.payload.batch.intentIds[0];
    const intent = await h.getDoc("notificationIntents", intentId);
    intent.approvalSnapshot.expiresAt = Date.now() - 1;
    h.storeFor("notificationIntents").set(intentId, intent);
    const result = await h.dispatch(prepared.payload.batch.batchId);
    assert.equal(result.statusCode, 200, result.payload?.errorMessage);
    assert.equal(h.providerCalls, 0);
    const latestIntent = await h.getDoc("notificationIntents", intentId);
    assert.equal(latestIntent.status, "preview");
    assert.equal(latestIntent.approvalSnapshot, null);
    assert.equal(result.payload.batch.summary.eligible, 0);
  });
}

test("custom message provider uncertainty fences replay of the same operation", async () => {
  const h = createHarness({ providerSend: async () => {
    throw new Error("provider timeout");
  } });
  const prepared = h.makeResponse();
  await h.handler.prepareCustomBatch({ params: { churchId: h.churchId }, body: {
    memberIds: [h.member.memberId], message: "Practice Friday.", requestKey: "unknown-outcome",
  } }, prepared);
  assert.equal(prepared.statusCode, 200, prepared.payload?.errorMessage);
  const first = await h.dispatch(prepared.payload.batch.batchId);
  assert.equal(first.statusCode, 200);
  assert.equal(h.providerCalls, 1);
  assert.equal(first.payload.batch.summary.uncertain, 1);
  assert.equal((await h.dispatch(prepared.payload.batch.batchId)).statusCode, 200);
  assert.equal(h.providerCalls, 1);
});

for (const firestore of [false, true]) {
  test(`legacy pending attempt without a start marker cannot be resent (${firestore ? "transaction fake" : "memory"})`, async () => {
    const h = createHarness({ firestore });
    const { intent } = await h.preview();
    const legacyAttemptId = "legacy-pending-attempt";
    h.storeFor("notificationIntents").set(intent.intentId, {
      ...intent, status: "failed", attemptId: legacyAttemptId,
    });
    h.storeFor("smsDeliveryAttempts").set(legacyAttemptId, {
      attemptId: legacyAttemptId,
      churchId: h.churchId,
      notificationIntentId: intent.intentId,
      memberId: intent.memberId,
      recipientId: intent.recipientId,
      sourceId: intent.sourceId,
      formId: intent.formId,
      intentType: intent.intentType,
      status: "pending",
    });
    const result = await h.send(intent.intentId);
    assert.equal(result.statusCode, 409);
    assert.equal(h.providerCalls, 0);
  });
}

for (const firestore of [false, true]) {
  test(`custom message allows a deliberate new batch after a definitive failure (${firestore ? "transaction fake" : "memory"})`, async () => {
    let rejectFirstAttempt = true;
    const h = createHarness({ firestore, providerSend: async () => {
      if (rejectFirstAttempt) {
        rejectFirstAttempt = false;
        throw Object.assign(new Error("The SMS provider rejected this number."), { definitiveRejection: true, code: "21614" });
      }
      return { providerMessageId: "SM_custom_retry", status: "accepted" };
    } });
    const prepare = async (requestKey) => {
      const response = h.makeResponse();
      await h.handler.prepareCustomBatch({ params: { churchId: h.churchId }, body: {
        memberIds: [h.member.memberId], message: "Practice Friday.", requestKey,
      } }, response);
      assert.equal(response.statusCode, 200, response.payload?.errorMessage);
      return response.payload.batch;
    };
    const failedBatch = await prepare("custom-definitive-failure");
    const failed = await h.dispatch(failedBatch.batchId);
    assert.equal(failed.statusCode, 200, failed.payload?.errorMessage);
    assert.equal(failed.payload.batch.summary.failed, 1);
    assert.equal(h.providerCalls, 1);

    const retryBatch = await prepare("custom-deliberate-retry");
    assert.notEqual(retryBatch.batchId, failedBatch.batchId);
    assert.equal(retryBatch.summary.eligible, 1);
    const sent = await h.dispatch(retryBatch.batchId);
    assert.equal(sent.statusCode, 200, sent.payload?.errorMessage);
    assert.equal(sent.payload.batch.summary.sent, 1);
    assert.equal(h.providerCalls, 2);

    const history = h.makeResponse();
    await h.handler.listMessageHistory({ params: { churchId: h.churchId }, query: {} }, history);
    const customEntries = history.payload.entries.filter((entry) => entry.messageType === "custom_message");
    assert.equal(customEntries.length, 2);
    assert.deepEqual(new Set(customEntries.map((entry) => entry.status)), new Set(["failed", "accepted"]));
  });
}

test("custom review excludes members without consent or after STOP and sends nothing", async () => {
  const h = createHarness();
  const consentId = smsConsentIdForChurchPhone(h.churchId, h.phoneNumber);
  h.storeFor("smsConsents").delete(consentId);
  const prepare = async (key) => {
    const res = h.makeResponse();
    await h.handler.prepareCustomBatch({ params: { churchId: h.churchId }, body: {
      memberIds: [h.member.memberId], message: "Practice Friday.", requestKey: key,
    } }, res);
    return res;
  };
  const withoutConsent = await prepare("missing-consent");
  assert.equal(withoutConsent.statusCode, 200, withoutConsent.payload?.errorMessage);
  assert.equal(withoutConsent.payload.batch.summary.eligible, 0);
  assert.equal(withoutConsent.payload.batch.recipients[0].exclusionReason, "SMS consent is needed for this phone number.");
  h.storeFor("smsConsents").set(consentId, { consentId, churchId: h.churchId, phoneNumber: h.phoneNumber,
    status: "opted_out", optedOutAt: new Date().toISOString() });
  const optedOut = await prepare("opted-out");
  assert.equal(optedOut.statusCode, 200, optedOut.payload?.errorMessage);
  assert.equal(optedOut.payload.batch.summary.eligible, 0);
  assert.equal(optedOut.payload.batch.recipients[0].exclusionReason, "This phone number has opted out of SMS.");
  h.storeFor("teamRosterMembers").set("invalid_phone", {
    memberId: "invalid_phone", churchId: h.churchId, firstName: "Invalid", lastName: "Number", phoneNumber: "not a phone",
  });
  const invalidNumber = h.makeResponse();
  await h.handler.prepareCustomBatch({ params: { churchId: h.churchId }, body: {
    memberIds: ["invalid_phone"], message: "Practice Friday.", requestKey: "invalid-number",
  } }, invalidNumber);
  assert.equal(invalidNumber.statusCode, 200, invalidNumber.payload?.errorMessage);
  assert.equal(invalidNumber.payload.batch.summary.eligible, 0);
  assert.equal(invalidNumber.payload.batch.recipients[0].exclusionReason, "This volunteer does not have a valid mobile number.");
  assert.equal(h.providerCalls, 0);
});

test("custom dispatch rechecks church SMS configuration and returns an actionable reason", async () => {
  const h = createHarness();
  const prepared = h.makeResponse();
  await h.handler.prepareCustomBatch({ params: { churchId: h.churchId }, body: {
    memberIds: [h.member.memberId], message: "Practice Friday.", requestKey: "configuration-changed",
  } }, prepared);
  assert.equal(prepared.statusCode, 200, prepared.payload?.errorMessage);
  assert.equal(prepared.payload.batch.summary.eligible, 1);
  const config = h.storeFor("churchMessagingConfigs").get(h.churchId);
  h.storeFor("churchMessagingConfigs").set(h.churchId, { ...config, manualSmsEnabled: false });
  const blocked = await h.dispatch(prepared.payload.batch.batchId);
  assert.equal(blocked.statusCode, 200, JSON.stringify(blocked.payload));
  assert.equal(h.providerCalls, 0);
  assert.equal(blocked.payload.batch.summary.eligible, 0);
  assert.equal(blocked.payload.batch.summary.excluded, 1);
  assert.match(blocked.payload.batch.recipients[0].exclusionReason, /SMS messaging must be enabled and fully configured/);
});

test("custom review keeps two roster identities sharing one consented phone", async () => {
  const h = createHarness();
  const res = h.makeResponse();
  await h.handler.prepareCustomBatch({ params: { churchId: h.churchId }, body: {
    memberIds: [h.member.memberId, "member_b"], message: "Practice Friday.", requestKey: "shared-phone",
  } }, res);
  assert.equal(res.statusCode, 200, res.payload?.errorMessage);
  assert.equal(res.payload.batch.summary.eligible, 2);
  assert.equal(new Set(res.payload.batch.intentIds).size, 2);
  assert.equal((await h.dispatch(res.payload.batch.batchId)).statusCode, 200);
  assert.equal(h.providerCalls, 2);
});

test("unified history redacts form links while showing authorized custom content", async () => {
  const h = createHarness();
  const form = await h.preview();
  assert.equal(form.res.statusCode, 200, form.res.payload?.errorMessage);
  const custom = h.makeResponse();
  await h.handler.prepareCustomBatch({ params: { churchId: h.churchId }, body: {
    memberIds: [h.member.memberId], message: "Practice Friday.", requestKey: "history-custom",
  } }, custom);
  assert.equal(custom.statusCode, 200, custom.payload?.errorMessage);
  await h.dispatch(custom.payload.batch.batchId);
  const response = h.makeResponse();
  await h.handler.listMessageHistory({ params: { churchId: h.churchId }, query: {} }, response);
  assert.equal(response.statusCode, 200, response.payload?.errorMessage);
  const entries = response.payload.entries;
  assert.equal(entries.find((entry) => entry.messageType === "custom_message")?.summary, "Practice Friday. Reply STOP to opt out.");
  assert.doesNotMatch(JSON.stringify(entries.find((entry) => entry.messageType === "availability_request")), /secure-token/);
});

test("scoped history does not reveal another operator's custom message", async () => {
  let actorUid = "admin_a";
  const h = createHarness({
    authorizeCustomMember: async () => ({ admin: { user: { uid: actorUid } }, scoped: true }),
    authorizeMessagingHistory: async () => ({ admin: { user: { uid: actorUid } }, scoped: true }),
  });
  const prepared = h.makeResponse();
  await h.handler.prepareCustomBatch({ params: { churchId: h.churchId }, body: {
    memberIds: [h.member.memberId], message: "Private practice note.", requestKey: "scoped-note",
  } }, prepared);
  assert.equal(prepared.statusCode, 200, prepared.payload?.errorMessage);
  const dispatched = await h.dispatch(prepared.payload.batch.batchId);
  assert.equal(dispatched.statusCode, 200, JSON.stringify(dispatched.payload));
  assert.equal(h.providerCalls, 1, "the approved scoped administrator's current authorization matches the review");
  actorUid = "other_editor";
  const history = h.makeResponse();
  await h.handler.listMessageHistory({ params: { churchId: h.churchId }, query: {} }, history);
  assert.equal(history.statusCode, 200, history.payload?.errorMessage);
  assert.equal(history.payload.entries.length, 0);
});

for (const firestore of [false, true]) {
  test(`grouped schedule SMS is one reviewed intent per current roster member and remains gated (${firestore ? "transaction fake" : "memory"})`, async () => {
    const h = createHarness({ firestore });
    h.schedule.published = true;
    h.schedule.occurrences = [
      { occurrenceId: "occ_1", name: "Sunday service", serviceDate: "2026-10-04", startsAt: "2026-10-04T15:00:00.000Z" },
      { occurrenceId: "occ_2", name: "Combined service", serviceDate: "2026-10-11", startsAt: "2026-10-11T15:00:00.000Z", serviceIds: ["early", "late"], groupId: "combined" },
    ];
    h.storeFor("teamPositions").set("audio", { positionId: "audio", churchId: h.churchId, teamId: "team_a", name: "Audio" });
    const other = { memberId: "member_b", churchId: h.churchId, firstName: "Casey", lastName: "Candidate", phoneNumber: h.phoneNumber };
    h.storeFor("teamRosterMembers").set(other.memberId, other);
    h.schedule.assignments = {
      occ_1: { "position::0": h.member.memberId, "position::1": h.member.memberId, "audio::0": h.member.memberId },
      occ_2: { "position::0": h.member.memberId, "audio::0": other.memberId },
    };
    const getRecipients = async () => {
      const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
      await h.handler.getScheduleInitialSmsRecipients({ params: { churchId: h.churchId, scheduleId: h.schedule.scheduleId } }, res);
      return res;
    };
    const recipients = await getRecipients();
    assert.equal(recipients.statusCode, 200);
    assert.equal(recipients.payload.historyComplete, true);
    assert.equal(recipients.payload.recipients.length, 2, "two members sharing a phone remain separate recipients");
    assert.equal(recipients.payload.summary.eligible, 2);
    const prepare = async () => {
      const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
      await h.handler.prepareScheduleInitialSmsBatch({
        params: { churchId: h.churchId, scheduleId: h.schedule.scheduleId },
        body: { memberIds: [h.member.memberId, other.memberId] },
      }, res);
      return res;
    };
    const first = await prepare();
    assert.equal(first.statusCode, 200, JSON.stringify(first.payload));
    assert.equal(first.payload.batch.intentType, "schedule_initial_notification");
    assert.equal(first.payload.batch.recipients.length, 2);
    assert.equal(first.payload.batch.intentIds.length, 2);
    const groupedMessage = first.payload.batch.recipients.find((row) => row.memberId === h.member.memberId).message;
    assert.match(groupedMessage, /First Church: Your schedule is ready/);
    assert.match(groupedMessage, /Sunday service · Sun, Oct 4/);
    assert.match(groupedMessage, /Audio, Worship \(2\)/);
    assert.match(groupedMessage, /Combined service · Sun, Oct 11/);
    assert.equal((groupedMessage.match(/schedule-response\/secure-token/g) || []).length, 1);
    assert.equal(h.providerCalls, 0, "reviewing and persisting the batch never calls the provider");
    const stableIntentIds = [...first.payload.batch.intentIds].sort();
    const batchId = first.payload.batch.batchId;

    h.schedule.description = "unrelated note changed";
    h.schedule.updatedAt = "2026-10-12T12:00:00.000Z";
    const repeated = await prepare();
    assert.equal(repeated.statusCode, 200);
    assert.equal(repeated.payload.batch.batchId, batchId);
    assert.deepEqual([...repeated.payload.batch.intentIds].sort(), stableIntentIds, "the initial identity is stable across preparation retries and unrelated schedule metadata changes");

    const batchDetail = async () => {
      const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
      await h.handler.getAvailabilityBatch({ params: { churchId: h.churchId, batchId } }, res);
      return res;
    };
    const currentReview = await batchDetail();
    assert.equal(currentReview.statusCode, 200);
    assert.equal(currentReview.payload.batch.recipients.find((row) => row.memberId === h.member.memberId).eligible, true);
    h.schedule.assignments.occ_1["position::0"] = other.memberId;
    const staleReview = await batchDetail();
    const staleRecipient = staleReview.payload.batch.recipients.find((row) => row.memberId === h.member.memberId);
    assert.equal(staleRecipient.eligible, false);
    assert.equal(staleRecipient.sourceStale, true, "assignment changes invalidate the persisted approval before use");

    const firstIntent = h.storeFor("notificationIntents").get(stableIntentIds[0]);
    const attemptId = "attempt_accepted";
    h.storeFor("notificationIntents").set(firstIntent.intentId, {
      ...firstIntent, status: "sent", outcome: "confirmed", attemptId, providerAcceptedAttemptId: attemptId,
    });
    h.storeFor("smsDeliveryAttempts").set(attemptId, { attemptId, churchId: h.churchId, notificationIntentId: firstIntent.intentId, status: "accepted", outcome: "confirmed", providerMessageId: "SM_already_accepted" });
    const status = await getRecipients();
    const accepted = status.payload.recipients.find((row) => row.memberId === firstIntent.memberId);
    assert.equal(accepted.previousDeliveryStatus, "accepted");
    assert.equal(accepted.eligible, false);

    const dispatch = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
    await h.handler.dispatchAvailabilityBatch({ params: { churchId: h.churchId, batchId }, body: { confirmed: true, approvalVersion: repeated.payload.batch.approvalVersion } }, dispatch);
    assert.equal(dispatch.statusCode, 503);
    assert.match(dispatch.payload.errorMessage, /restart recovery/i);
    const singleSend = await h.send(stableIntentIds[1]);
    assert.equal(singleSend.statusCode, 503, "a grouped message cannot bypass the batch readiness gate through the single-intent route");
    assert.equal(h.providerCalls, 0);
  });

  test(`schedule SMS recipient history blocks unknown outcomes and allows only deliberate definitive-failure retry (${firestore ? "transaction fake" : "memory"})`, async () => {
    const h = createHarness({ firestore });
    h.schedule.published = true;
    h.schedule.assignments = { occ_1: { "position::0": h.member.memberId, "position::1": "member_b" } };
    h.storeFor("teamRosterMembers").set("member_b", { memberId: "member_b", churchId: h.churchId, firstName: "Casey", lastName: "Candidate", phoneNumber: h.phoneNumber });
    const batchId = `h_${Buffer.from(`${h.churchId}|notification-batch|schedule_initial_sms|${h.schedule.scheduleId}|initial`).toString("hex")}`;
    const hashValue = (value) => `h_${Buffer.from(String(value)).toString("hex")}`;
    const intentIdForMember = (memberId) => hashValue(`${h.churchId}|notification-intent|schedule_initial_notification|${h.schedule.scheduleId}|${memberId}|initial`);
    const acceptedId = intentIdForMember(h.member.memberId);
    const failedId = intentIdForMember("member_b");
    h.storeFor("notificationIntents").set(acceptedId, {
      intentId: acceptedId, churchId: h.churchId, sourceType: "team_schedule", sourceId: h.schedule.scheduleId,
      intentType: "schedule_initial_notification", memberId: h.member.memberId,
      idempotencyKey: `schedule_initial_notification|${h.schedule.scheduleId}|${h.member.memberId}|initial`,
      status: "unknown", outcome: "unknown",
    });
    h.storeFor("notificationIntents").set(failedId, {
      intentId: failedId, churchId: h.churchId, sourceType: "team_schedule", sourceId: h.schedule.scheduleId,
      intentType: "schedule_initial_notification", memberId: "member_b",
      idempotencyKey: `schedule_initial_notification|${h.schedule.scheduleId}|member_b|initial`,
      status: "failed", outcome: "failed",
    });
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
    await h.handler.getScheduleInitialSmsRecipients({ params: { churchId: h.churchId, scheduleId: h.schedule.scheduleId } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.payload.recipients.find((row) => row.memberId === h.member.memberId).eligible, false);
    const failed = res.payload.recipients.find((row) => row.memberId === "member_b");
    assert.equal(failed.previousDeliveryStatus, "failed");
    assert.equal(failed.eligible, true);
    assert.deepEqual(res.payload.selectedMemberIds, [], "a definitive failure is not selected automatically");
    assert.notEqual(batchId, "");
  });
}

for (const firestore of [false, true]) {
  test(`schedule authorization is rechecked after claim before provider (${firestore ? "transaction fake" : "memory"})`, async () => {
    let allowed = true;
    let checks = 0;
    const h = createHarness({ firestore, authorizeSchedule: async () => {
      checks += 1;
      if (!allowed) throw Object.assign(new Error("Teams edit access required"), { statusCode: 403 });
      // Preparation/review succeed; permission is lost on the final dispatch check.
      if (checks === 3) allowed = false;
      return { admin: { user: { uid: "manager" }, permissions: { teamScopes: { team_a: "edit" } } }, scoped: true };
    } });
    h.schedule.sentAt = "2026-10-01T00:00:00Z";
    h.schedule.assignments = { occ_1: { "position::0": h.member.memberId } };
    await h.handler.saveEventIntents({ churchId: h.churchId, schedule: h.schedule, intentType: "assignment_notification", entries: [{ memberId: h.member.memberId, occurrenceId: "occ_1", cellKey: "position::0" }] });
    const intent = [...h.storeFor("notificationIntents").values()][0];
    const preview = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
    await h.handler.getIntentPreview({ params: { churchId: h.churchId, intentId: intent.intentId } }, preview);
    assert.equal(preview.statusCode, 200);
    assert.doesNotMatch(preview.payload.preview.message, /secure-token/);
    assert.notEqual(preview.payload.preview.phoneNumberSnapshot, h.phoneNumber);
    assert.equal(h.providerCalls, 0);
    // First send authorization succeeds but the final read rejects.
    checks = 2;
    const result = await h.send(intent.intentId);
    assert.equal(result.statusCode, 403);
    assert.equal(h.providerCalls, 0);
    assert.equal(h.storeFor("notificationIntents").get(intent.intentId).status, "preview");
    assert.equal(h.storeFor("notificationIntents").get(intent.intentId).outcome, "not_sent");
    assert.ok(h.storeFor("notificationIntents").get(intent.intentId).approvalSnapshot.approvalVersion);
    assert.equal([...h.storeFor("smsDeliveryAttempts").values()][0].outcome, "not_sent");
  });

  test(`replacement resolution checks current source ownership (${firestore ? "transaction fake" : "memory"})`, async () => {
    let allowed = true;
    const h = createHarness({ firestore, authorizeSchedule: async () => {
      if (!allowed) throw Object.assign(new Error("Teams edit access required"), { statusCode: 403 });
      return { admin: { user: { uid: "manager" }, permissions: { teamScopes: { team_a: "edit" } } }, scoped: true };
    } });
    seedReplacementVacancy(h);
    const invoke = async (handler, input) => {
      const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
      await handler(input, res);
      return res;
    };
    const prepared = await invoke(h.handler.prepareReplacementInvitation, { params: { churchId: h.churchId }, body: { scheduleId: h.schedule.scheduleId, occurrenceId: "occ_1", cellKey: "position::0", memberId: "member_b" } });
    assert.equal(prepared.statusCode, 200);
    assert.equal(prepared.payload.intent.phoneNumberSnapshot, "");
    assert.ok(prepared.payload.intent.approvalVersion);
    assert.equal(h.providerCalls, 0);
    allowed = false;
    const params = { churchId: h.churchId, intentId: prepared.payload.intent.intentId };
    assert.equal((await invoke(h.handler.resolveReplacementInvitation, { params })).statusCode, 403);
    assert.equal(h.storeFor("notificationIntents").get(params.intentId).replacementResolvedAt, undefined);
    allowed = true;
    assert.equal((await invoke(h.handler.resolveReplacementInvitation, { params })).statusCode, 200);
  });
}

test("availability preview is church-scoped and does not call the provider", async () => {
  const h = createHarness();
  const { res, intent } = await h.preview();
  assert.equal(res.statusCode, 200);
  assert.equal(intent.status, "preview");
  assert.equal(h.providerCalls, 0);
  const wrongChurch = await h.send(intent.intentId, "church_b");
  assert.equal(wrongChurch.statusCode, 404);
  assert.equal(h.providerCalls, 0);
});

test("availability preparation rejects an unknown audience instead of silently defaulting", async () => {
  const h = createHarness();
  const { res, batch } = await h.preview({ audienceType: "unknown" });
  assert.equal(res.statusCode, 400);
  assert.equal(batch, undefined);
  assert.equal(h.storeFor("notificationBatches").size, 0);
});

test("a prepared batch is scoped to its selected form and recipients, and hides tokens from history", async () => {
  const h = createHarness();
  h.storeFor("teamIntakeRecipients").set(h.recipient.recipientId, {
    ...h.recipient,
    createdAt: "2026-09-01T00:00:00.000Z",
    recipientTokenHash: "private-hash",
    recipientTokenCiphertext: "private-ciphertext",
    createdByUid: "admin-1",
  });
  const { batch, intent } = await h.preview({ memberIds: [h.member.memberId, "other_member"] });
  assert.equal(batch.summary.requested, 2);
  assert.equal(batch.summary.eligible, 1);
  assert.equal(batch.summary.excluded, 1);
  assert.equal(batch.intentIds.length, 1);
  assert.equal(batch.recipients[0].message, "First Church: Please submit your October availability: https://www.worshipsync.net/a/secure-token Reply STOP to opt out.");
  assert.equal(batch.recipients[0].segmentCount, 1);
  assert.equal(measureSmsMessage(batch.recipients[0].message).segmentCount, 1);
  assert.deepEqual(batch.intakeRecipients, [{
    recipientId: h.recipient.recipientId,
    churchId: h.churchId,
    formId: h.form.formId,
    memberId: h.member.memberId,
    respondedAt: null,
    revokedAt: null,
    createdAt: "2026-09-01T00:00:00.000Z",
    createdBy: "admin-1",
  }]);
  assert.doesNotMatch(JSON.stringify(batch.intakeRecipients), /private-(hash|ciphertext)/);
  assert.equal(h.providerCalls, 0);

  const history = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
  await h.handler.listIntents({ params: { churchId: h.churchId }, query: { formId: h.form.formId } }, history);
  assert.equal(history.payload.intents[0].message, undefined);
  assert.doesNotMatch(history.payload.intents[0].messagePreview, /secure-token/);
  assert.equal(intent.batchId, batch.batchId);
});

test("an unsent prepared batch can be abandoned and cannot be sent afterward", async () => {
  const h = createHarness();
  const { batch } = await h.preview({ audienceType: "specific", requestKey: "abandon-prepared-batch" });

  const abandoned = await h.abandon(batch.batchId);
  assert.equal(abandoned.statusCode, 200, JSON.stringify(abandoned.payload));
  assert.equal(abandoned.payload.batch.status, "abandoned");
  assert.equal((await h.getDoc("notificationBatches", batch.batchId)).status, "abandoned");
  assert.equal(h.providerCalls, 0);

  const batchDispatch = await h.dispatch(batch.batchId);
  assert.equal(batchDispatch.statusCode, 409);
  assert.equal(h.providerCalls, 0);

  const intentDispatch = await h.send(batch.intentIds[0]);
  assert.equal(intentDispatch.statusCode, 409);
  assert.match(intentDispatch.payload.errorMessage, /review was discarded/i);
  assert.equal(h.providerCalls, 0);
});

test("a batch cannot be abandoned after a send has started", async () => {
  const h = createHarness();
  const { batch } = await h.preview({ requestKey: "do-not-abandon-sent-batch" });
  const dispatched = await h.dispatch(batch.batchId);
  assert.equal(dispatched.statusCode, 200);

  const abandoned = await h.abandon(batch.batchId);
  assert.equal(abandoned.statusCode, 409);
  assert.equal((await h.getDoc("notificationBatches", batch.batchId)).status, "sent");
  assert.equal(h.providerCalls, 1);
});

test("an intentional availability resend gets a new identity while retries preserve each send", async () => {
  const h = createHarness();
  const { batch: firstBatch } = await h.preview();
  const firstSend = await h.dispatch(firstBatch.batchId);
  assert.equal(firstSend.statusCode, 200);
  assert.equal(firstSend.payload.batch.summary.sent, 1);
  assert.equal(h.providerCalls, 1);
  const firstIntent = await h.getDoc("notificationIntents", firstBatch.intentIds[0]);

  const { batch: secondBatch } = await h.preview({ audienceType: "specific" });
  assert.equal(secondBatch.summary.eligible, 1);
  assert.notEqual(secondBatch.intentIds[0], firstBatch.intentIds[0]);
  const secondIntent = await h.getDoc("notificationIntents", secondBatch.intentIds[0]);
  assert.notEqual(secondIntent.idempotencyKey, firstIntent.idempotencyKey);
  assert.equal(secondIntent.message, firstIntent.message);

  const secondSend = await h.dispatch(secondBatch.batchId);
  assert.equal(secondSend.statusCode, 200);
  assert.equal(h.providerCalls, 2);
  assert.equal((await h.getDoc("notificationIntents", firstBatch.intentIds[0])).status, "sent");
  assert.equal((await h.getDoc("notificationIntents", secondBatch.intentIds[0])).status, "sent");
  const replay = await h.dispatch(secondBatch.batchId);
  assert.equal(replay.statusCode, 409);
  assert.equal(h.providerCalls, 2);
});

test("retrying preparation with the same batch key adopts the same intent", async () => {
  const h = createHarness();
  const first = await h.preview({ audienceType: "specific", requestKey: "same-operation" });
  const retry = await h.preview({ audienceType: "specific", requestKey: "same-operation" });
  assert.equal(retry.res.statusCode, 200);
  assert.equal(retry.batch.batchId, first.batch.batchId);
  assert.deepEqual(retry.batch.intentIds, first.batch.intentIds);
  assert.equal(h.storeFor("notificationIntents").size, 1);
  assert.equal(h.providerCalls, 0);
});

test("CSRF rejection happens before batch dispatch and the same prepared operation can be retried", async () => {
  let rejectCsrf = false;
  const h = createHarness({ assertCsrf: async () => {
    if (rejectCsrf) throw Object.assign(new Error("Could not verify this request."), {
      statusCode: 403,
      code: "AUTH_CSRF_MISMATCH",
    });
  } });
  const { batch } = await h.preview({ audienceType: "specific", requestKey: "csrf-recovery-operation" });
  rejectCsrf = true;
  const rejected = await h.dispatch(batch.batchId);
  assert.equal(rejected.statusCode, 403);
  assert.equal(rejected.payload.code, "AUTH_CSRF_MISMATCH");
  assert.equal((await h.getDoc("notificationBatches", batch.batchId)).status, "prepared");
  assert.equal((await h.getDoc("notificationIntents", batch.intentIds[0])).status, "preview");
  assert.equal(h.storeFor("smsDeliveryAttempts").size, 0);
  assert.equal(h.providerCalls, 0);

  rejectCsrf = false;
  const retried = await h.dispatch(batch.batchId);
  assert.equal(retried.statusCode, 200);
  assert.equal(retried.payload.batch.batchId, batch.batchId);
  assert.equal(retried.payload.batch.intentIds[0], batch.intentIds[0]);
  assert.equal(h.providerCalls, 1);
});

test("a new message after an uncertain result requires explicit duplicate-risk acknowledgment", async () => {
  let providerAttempt = 0;
  const h = createHarness({ providerSend: async () => {
    providerAttempt += 1;
    if (providerAttempt === 1) throw Object.assign(new Error("Provider timed out."), { code: "ETIMEDOUT" });
    return { providerMessageId: "SM_second_operation", status: "accepted" };
  } });
  const first = (await h.preview()).batch;
  const uncertain = await h.dispatch(first.batchId);
  assert.equal(uncertain.statusCode, 200);
  assert.equal(uncertain.payload.batch.summary.uncertain, 1);
  assert.equal(h.providerCalls, 1);

  const second = (await h.preview({ audienceType: "specific", requestKey: "deliberate-unknown-resend" })).batch;
  assert.equal(second.summary.eligible, 1);
  assert.equal(second.recipients[0].previousDeliveryStatus, "uncertain");
  const unacknowledged = await h.dispatch(second.batchId);
  assert.equal(unacknowledged.statusCode, 409);
  assert.equal(h.providerCalls, 1);
  assert.equal((await h.getDoc("notificationBatches", second.batchId)).status, "prepared");

  const acknowledged = await h.dispatch(second.batchId, true, [h.member.memberId]);
  assert.equal(acknowledged.statusCode, 200);
  assert.equal(acknowledged.payload.batch.summary.sent, 1);
  const savedAcknowledgment = await h.getDoc("notificationBatches", second.batchId);
  assert.deepEqual(savedAcknowledgment.uncertainOutcomeAcknowledgment.memberIds, [h.member.memberId]);
  assert.equal(savedAcknowledgment.uncertainOutcomeAcknowledgment.actorUid, "admin_a");
  assert.equal(h.providerCalls, 2);

  await h.dispatch(first.batchId);
  assert.equal(h.providerCalls, 2, "replaying the unknown operation must never invoke the provider again");
  assert.equal((await h.getDoc("notificationIntents", first.intentIds[0])).status, "unknown");
});

test("a newly uncertain earlier send is rechecked after the batch claim", async () => {
  let h;
  let injected = false;
  h = createHarness({ beforeSetDoc: async (collection, _id, data) => {
    if (injected || collection !== "notificationBatches" || data.status !== "dispatching") return;
    injected = true;
    h.storeFor("notificationIntents").set("late_unknown_intent", {
      intentId: "late_unknown_intent",
      churchId: h.churchId,
      formId: h.form.formId,
      recipientId: h.recipient.recipientId,
      memberId: h.member.memberId,
      sourceType: "team_intake_recipient",
      sourceId: h.recipient.recipientId,
      intentType: "availability_request",
      status: "unknown",
      batchId: "earlier_batch",
      createdAt: "2026-09-01T00:00:00.000Z",
    });
  } });

  const { batch } = await h.preview({ audienceType: "specific", requestKey: "uncertain-race-operation" });
  const firstDispatch = await h.dispatch(batch.batchId);
  assert.equal(injected, true);
  assert.equal(firstDispatch.statusCode, 200);
  assert.equal(h.providerCalls, 0, "the send must be stopped when earlier delivery becomes uncertain after preflight");
  assert.match(firstDispatch.payload.batch.recipients[0].exclusionReason, /became unconfirmed/i);

  const refreshed = await h.dispatch(batch.batchId);
  assert.equal(refreshed.statusCode, 409);
  assert.equal(h.providerCalls, 0);
  const acknowledged = await h.dispatch(batch.batchId, true, [h.member.memberId]);
  assert.equal(acknowledged.statusCode, 200);
  assert.equal(acknowledged.payload.batch.summary.sent, 1);
  assert.equal(h.providerCalls, 1);
});

test("an uncertain resend blocks a reminder despite an older accepted request", async () => {
  let providerAttempt = 0;
  const h = createHarness({ providerSend: async () => {
    providerAttempt += 1;
    if (providerAttempt === 2) throw Object.assign(new Error("Provider timed out."), { code: "ETIMEDOUT" });
    return { providerMessageId: `SM_${providerAttempt}`, status: "accepted" };
  } });

  const initialRequest = (await h.preview({ requestKey: "accepted-initial-request" })).batch;
  assert.equal((await h.dispatch(initialRequest.batchId)).payload.batch.summary.sent, 1);

  const reminderReview = (await h.preview({
    intentType: "availability_reminder",
    audienceType: "nonresponders",
    requestKey: "reminder-reviewed-before-uncertain-resend",
  })).batch;
  assert.equal(reminderReview.summary.eligible, 1);

  const uncertainResend = (await h.preview({
    audienceType: "specific",
    requestKey: "newer-uncertain-resend",
  })).batch;
  assert.equal((await h.dispatch(uncertainResend.batchId)).payload.batch.summary.uncertain, 1);
  assert.equal(h.providerCalls, 2);

  const blockedDispatch = await h.dispatch(reminderReview.batchId);
  assert.equal(blockedDispatch.statusCode, 409);
  assert.match(blockedDispatch.payload.errorMessage, /before sending a reminder/i);
  assert.equal(h.providerCalls, 2);
  assert.equal((await h.getDoc("notificationBatches", reminderReview.batchId)).status, "prepared");

  const nextReminder = await h.preview({
    intentType: "availability_reminder",
    audienceType: "nonresponders",
    requestKey: "reminder-after-uncertain-resend",
  });
  assert.equal(nextReminder.batch.summary.eligible, 0);
  assert.equal(nextReminder.batch.summary.excluded, 1);
  assert.match(nextReminder.batch.recipients[0].exclusionReason, /before preparing a reminder/i);
  assert.equal(h.providerCalls, 2);

  const directSend = await h.send(reminderReview.intentIds[0]);
  assert.equal(directSend.statusCode, 409);
  assert.match(directSend.payload.errorMessage, /before sending a reminder/i);
  assert.equal(h.providerCalls, 2);
});

test("forms with editable non-availability fields prepare form-response messages", async () => {
  const h = createHarness();
  const form = {
    ...h.form,
    enabledFields: ["firstName", "lastName", "email", "blockoutDates", "notes", "birthDate"],
  };
  h.storeFor("teamIntakeForms").set(form.formId, form);
  const { res, batch } = await h.preview();
  assert.equal(res.statusCode, 200);
  assert.equal(batch.summary.eligible, 1);
  assert.equal(batch.recipients[0].message, "First Church: Please complete the October availability form: https://www.worshipsync.net/a/secure-token Reply STOP to opt out.");
  assert.match(batch.recipients[0].message, /\/a\/secure-token/);
  assert.match(batch.recipients[0].message, /Reply STOP to opt out/);
  assert.doesNotMatch(batch.recipients[0].message, /submit your .*availability/);
  assert.equal(h.providerCalls, 0);
});

test("form reminders use reminder wording and remain scoped to the current form response", async () => {
  const h = createHarness();
  const form = {
    ...h.form,
    enabledFields: ["blockoutDates", "notes"],
    availabilityOccurrences: [],
  };
  h.storeFor("teamIntakeForms").set(form.formId, form);
  const initial = await h.preview();
  assert.equal(initial.batch.summary.eligible, 1);
  await h.dispatch(initial.batch.batchId);
  const { res, batch } = await h.preview({ intentType: "availability_reminder" });
  assert.equal(res.statusCode, 200);
  assert.equal(batch.reminderRound, 0);
  assert.equal(h.storeFor("teamIntakeForms").get(h.form.formId).reminderRound, undefined);
  assert.equal(batch.recipients[0].message, "First Church: Reminder: Please complete the October availability form: https://www.worshipsync.net/a/secure-token Reply STOP to opt out.");
  assert.equal(batch.recipients[0].segmentCount, 1);
  assert.equal(measureSmsMessage(batch.recipients[0].message).segmentCount, 1);
  assert.match(batch.recipients[0].message, /\/a\/secure-token/);
  assert.equal(h.providerCalls, 1);
});

test("batch preparation rejects forms without any editable personalized response fields before reserving a batch", async () => {
  const h = createHarness();
  h.storeFor("teamIntakeForms").set(h.form.formId, { ...h.form, enabledFields: ["firstName", "email"] });
  const { res } = await h.preview();
  assert.equal(res.statusCode, 409);
  assert.match(res.payload.errorMessage, /no response fields for an existing volunteer/i);
  assert.equal(h.storeFor("notificationBatches").size, 0);
  assert.equal(h.providerCalls, 0);
});

test("form history is newest-first, bounded, paginated, and redacts links on every row", async () => {
  const h = createHarness();
  const intents = h.storeFor("notificationIntents");
  for (let index = 0; index < 265; index += 1) {
    const id = `history_${String(index).padStart(3, "0")}`;
    intents.set(id, {
      intentId: id, churchId: h.churchId, intentType: "availability_request", channel: "sms",
      sourceType: "team_intake_recipient", sourceId: h.recipient.recipientId,
      formId: h.form.formId, recipientId: h.recipient.recipientId, memberId: h.member.memberId,
      idempotencyKey: id, status: index === 264 ? "failed" : "preview",
      message: `First Church: respond at https://example.test/a/private-${index}. Reply STOP.`,
      responseUrl: `https://example.test/a/private-${index}`,
      createdAt: new Date(Date.UTC(2026, 8, 1, 0, 0, index)).toISOString(),
      updatedAt: new Date().toISOString(),
      failureMessage: "Provider error contains no public details.",
    });
  }
  const loadPage = async (cursor = "") => {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
    await h.handler.listIntents({ params: { churchId: h.churchId }, query: { formId: h.form.formId, limit: "100", ...(cursor ? { cursor } : {}) } }, res);
    return res.payload;
  };
  const pages = [];
  let cursor = "";
  do {
    const page = await loadPage(cursor);
    pages.push(page);
    cursor = page.nextCursor;
  } while (cursor);
  assert.deepEqual(pages.map((page) => page.intents.length), [100, 100, 65]);
  const all = pages.flatMap((page) => page.intents);
  assert.equal(new Set(all.map((intent) => intent.intentId)).size, 265);
  assert.equal(all[0].intentId, "history_264");
  assert.doesNotMatch(JSON.stringify(all), /private-\d+/);
  assert.equal(all[0].message, undefined);
  assert.equal(all[0].responseUrl, undefined);
  assert.equal(all[0].approvalSnapshot, undefined);
});

test("church-wide form history keeps former recipients while scoped editors lose current access", async () => {
  const broad = createHarness({
    authorizeAvailabilityForm: async () => ({
      admin: { user: { uid: "teams_editor" } },
      scoped: false,
    }),
  });
  broad.storeFor("teamIntakeForms").set(broad.form.formId, {
    ...broad.form,
    purpose: "team_availability",
    teamIds: ["worship"],
  });
  const formerIntent = {
    intentId: "former_history",
    churchId: broad.churchId,
    intentType: "availability_request",
    channel: "sms",
    sourceType: "team_intake_recipient",
    sourceId: "former_recipient",
    recipientId: "former_recipient",
    memberId: "former_member",
    formId: broad.form.formId,
    status: "sent",
    createdAt: "2026-09-20T10:00:00.000Z",
  };
  broad.storeFor("notificationIntents").set(formerIntent.intentId, formerIntent);
  broad.storeFor("smsDeliveryAttempts").set("former_attempt", {
    attemptId: "former_attempt",
    churchId: broad.churchId,
    notificationIntentId: formerIntent.intentId,
    status: "delivered",
    outcome: "confirmed",
    createdAt: "2026-09-20T10:01:00.000Z",
  });
  broad.storeFor("notificationIntents").set("unrelated_form_history", {
    ...formerIntent,
    intentId: "unrelated_form_history",
    formId: "another_form",
  });

  const makeResponse = () => ({
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  });
  const broadHistory = makeResponse();
  await broad.handler.listIntents({
    params: { churchId: broad.churchId },
    query: { formId: broad.form.formId },
  }, broadHistory);
  assert.deepEqual(broadHistory.payload.intents.map(({ intentId }) => intentId), ["former_history"]);
  assert.equal(broadHistory.payload.intents[0].attemptStatus, "delivered");

  const scoped = createHarness({
    requireTeamsEdit: async () => { throw Object.assign(new Error("Teams Edit access required."), { statusCode: 403 }); },
    authorizeAvailabilityForm: async () => ({
      admin: { user: { uid: "worship_manager" } },
      scoped: true,
    }),
    isAvailabilityRecipientInFormScope: async ({ memberId }) => memberId === "current_member",
  });
  scoped.storeFor("teamIntakeForms").set(scoped.form.formId, {
    ...scoped.form,
    purpose: "team_availability",
    teamIds: ["worship"],
  });
  scoped.storeFor("notificationIntents").set("current_history", {
    ...formerIntent,
    intentId: "current_history",
    sourceId: "current_recipient",
    recipientId: "current_recipient",
    memberId: "current_member",
    status: "preview",
  });
  scoped.storeFor("notificationIntents").set(formerIntent.intentId, formerIntent);
  const scopedHistory = makeResponse();
  await scoped.handler.listIntents({
    params: { churchId: scoped.churchId },
    query: { formId: scoped.form.formId },
  }, scopedHistory);
  assert.deepEqual(scopedHistory.payload.intents.map(({ intentId }) => intentId), ["current_history"]);

  const formerPreview = makeResponse();
  await scoped.handler.getIntentPreview({
    params: { churchId: scoped.churchId, intentId: formerIntent.intentId },
    body: {},
  }, formerPreview);
  assert.equal(formerPreview.statusCode, 404);
  const formerSend = makeResponse();
  await scoped.handler.sendIntent({
    params: { churchId: scoped.churchId, intentId: formerIntent.intentId },
    body: { confirmed: true, approvalVersion: "stale" },
  }, formerSend);
  assert.equal(formerSend.statusCode, 404);
  assert.equal(scoped.providerCalls, 0);

  const wrongChurch = makeResponse();
  await broad.handler.listIntents({
    params: { churchId: "church_b" },
    query: { formId: broad.form.formId },
  }, wrongChurch);
  assert.equal(wrongChurch.statusCode, 404);
});

test("a response after reminder preparation blocks dispatch and keeps request history", async () => {
  const h = createHarness();
  const initial = await h.preview();
  await h.dispatch(initial.batch.batchId);
  const { batch, intent } = await h.preview({ intentType: "availability_reminder" });
  h.storeFor("teamIntakeRecipients").set(h.recipient.recipientId, {
    ...h.recipient, respondedAt: "2026-09-25T12:01:00.000Z", submissionId: "submission_a",
  });
  const dispatch = await h.dispatch(batch.batchId);
  assert.equal(dispatch.statusCode, 200);
  assert.equal(h.providerCalls, 1);
  assert.equal(h.storeFor("notificationIntents").get(intent.intentId).status, "preview");
  assert.match(dispatch.payload.batch.recipients[0].exclusionReason, /already responded/i);
});

test("bulk dispatch requires confirmation, sends exactly one selected batch, and blocks concurrent retry", async () => {
  const h = createHarness({ providerSend: async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { providerMessageId: "SM_batch", status: "accepted" };
  } });
  const { batch } = await h.preview({ memberIds: [h.member.memberId, "other_member"] });
  const noConfirmation = await h.dispatch(batch.batchId, false);
  assert.equal(noConfirmation.statusCode, 400);
  const results = await Promise.all([h.dispatch(batch.batchId), h.dispatch(batch.batchId)]);
  assert.deepEqual(results.map((result) => result.statusCode).sort(), [200, 409]);
  assert.equal(h.providerCalls, 1);
  assert.equal(h.storeFor("smsDeliveryAttempts").size, 1);
  assert.equal(h.storeFor("notificationIntents").size, 1);
  const completed = results.find((result) => result.statusCode === 200).payload.batch;
  assert.equal(completed.summary.sent, 1);
  assert.equal(completed.summary.alreadySent, 1);
  assert.equal(completed.summary.awaitingDispatch, 0);
});

test("a new operation does not overwrite an abandoned prepared batch", async () => {
  const h = createHarness();
  const oldBatch = (await h.preview()).batch;
  const newBatch = (await h.preview({ audienceType: "specific" })).batch;
  assert.notEqual(oldBatch.batchId, newBatch.batchId);
  assert.notEqual(oldBatch.intentIds[0], newBatch.intentIds[0]);
  assert.equal(h.storeFor("notificationBatches").get(oldBatch.batchId).status, "prepared");
  const oldDispatch = await h.dispatch(oldBatch.batchId);
  assert.equal(oldDispatch.statusCode, 200);
  assert.equal(h.providerCalls, 1);
  const currentDispatch = await h.dispatch(newBatch.batchId);
  assert.equal(currentDispatch.statusCode, 200);
  assert.equal(h.providerCalls, 2);
});

test("a concurrent approval makes one provider call and stores one attempt", async () => {
  const h = createHarness({ providerSend: async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { providerMessageId: "SM_concurrent", status: "accepted" };
  } });
  const { intent } = await h.preview();
  const results = await Promise.all([h.send(intent.intentId), h.send(intent.intentId)]);
  assert.deepEqual(results.map((result) => result.statusCode).sort(), [200, 409]);
  assert.equal(h.providerCalls, 1);
  assert.equal(h.storeFor("smsDeliveryAttempts").size, 1);
  assert.equal(h.storeFor("notificationDeliveries").size, 1);
});

test("an approved message version is fixed and source or phone changes require a new preview", async () => {
  const h = createHarness();
  const { intent } = await h.preview();
  const firstVersion = intent.approvalSnapshot.approvalVersion;
  h.storeFor("churches").set(h.churchId, { churchId: h.churchId, name: "Changed Church" });
  const stale = await h.send(intent.intentId);
  assert.equal(stale.statusCode, 409);
  assert.equal(h.providerCalls, 0);
  assert.equal(h.storeFor("notificationIntents").get(intent.intentId).approvalSnapshot, null);

  const previewRes = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
  await h.handler.getIntentPreview({ params: { churchId: h.churchId, intentId: intent.intentId }, body: {} }, previewRes);
  assert.equal(previewRes.statusCode, 200);
  assert.notEqual(previewRes.payload.preview.approvalVersion, firstVersion);
  assert.match(previewRes.payload.preview.message, /Changed Church/);

  h.storeFor("teamRosterMembers").set(h.member.memberId, { ...h.member, phoneNumber: "+14155550199" });
  const phoneChanged = await h.send(intent.intentId);
  assert.equal(phoneChanged.statusCode, 400);
  assert.equal(h.providerCalls, 0);
});

test("manual send responses and history projections never return private message or token fields", async () => {
  const h = createHarness();
  const { intent } = await h.preview();
  const sent = await h.send(intent.intentId);
  assert.equal(sent.statusCode, 200);
  assert.equal(sent.payload.intent.message, undefined);
  assert.equal(sent.payload.intent.responseUrl, undefined);
  assert.doesNotMatch(JSON.stringify(sent.payload), /secure-token/);

  const history = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
  await h.handler.listIntents({ params: { churchId: h.churchId }, query: { formId: h.form.formId } }, history);
  assert.equal(history.payload.intents[0].message, undefined);
  assert.equal(history.payload.intents[0].responseUrl, undefined);
  assert.doesNotMatch(JSON.stringify(history.payload), /secure-token/);
});

test("Firestore transaction claims prevent concurrent sends across requests", async () => {
  const h = createHarness({ firestore: true, providerSend: async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { providerMessageId: "SM_firestore_race", status: "accepted" };
  } });
  const { intent } = await h.preview();
  const results = await Promise.all([h.send(intent.intentId), h.send(intent.intentId)]);
  assert.deepEqual(results.map((result) => result.statusCode).sort(), [200, 409]);
  assert.equal(h.providerCalls, 1);
  assert.equal(h.storeFor("smsDeliveryAttempts").size, 1);
});

test("opt-out and changed source records block dispatch after preview", async () => {
  const h = createHarness();
  const { intent } = await h.preview();
  const consentId = smsConsentIdForChurchPhone(h.churchId, h.phoneNumber);
  h.storeFor("smsConsents").set(consentId, {
    ...h.storeFor("smsConsents").get(consentId), status: "opted_out", optedOutAt: "now",
  });
  const optedOut = await h.send(intent.intentId);
  assert.equal(optedOut.statusCode, 400);
  assert.equal(h.providerCalls, 0);

  const changedSource = createHarness();
  const initial = await changedSource.preview();
  await changedSource.dispatch(initial.batch.batchId);
  const { intent: second } = await changedSource.preview({ intentType: "availability_reminder" });
  changedSource.storeFor("teamIntakeForms").set(changedSource.form.formId, { ...changedSource.form, active: false });
  const changed = await changedSource.send(second.intentId);
  assert.equal(changed.statusCode, 409);
  assert.equal(changedSource.providerCalls, 1);
});

test("permission is checked again immediately before the provider send", async () => {
  let checks = 0;
  const h = createHarness({ requireTeamsEdit: async () => {
    checks += 1;
    if (checks > 3) throw Object.assign(new Error("Teams edit permission is required."), { statusCode: 403 });
    return { user: { uid: "admin_a" } };
  } });
  const { intent } = await h.preview();
  const result = await h.send(intent.intentId);
  assert.equal(result.statusCode, 403);
  assert.equal(checks, 4);
  assert.equal(h.providerCalls, 0);
  assert.equal(h.storeFor("smsDeliveryAttempts").values().next().value.outcome, "not_sent");
});

test("provider timeout is recorded as uncertain and cannot be retried", async () => {
  const h = createHarness({ providerSend: async () => {
    throw Object.assign(new Error("socket timed out"), { code: "ETIMEDOUT" });
  } });
  const { intent } = await h.preview();
  const first = await h.send(intent.intentId);
  const second = await h.send(intent.intentId);
  const savedIntent = h.storeFor("notificationIntents").get(intent.intentId);
  const attempt = [...h.storeFor("smsDeliveryAttempts").values()][0];
  assert.equal(first.statusCode, 202);
  assert.equal(first.payload.outcome, "unknown");
  assert.equal(second.statusCode, 409);
  assert.equal(savedIntent.status, "unknown");
  assert.equal(attempt.status, "pending");
  assert.equal(attempt.outcome, "unknown");
  assert.equal(attempt.failureCode, "ETIMEDOUT");
  assert.equal(attempt.failureMessage, "socket timed out");
  assert.equal(h.providerCalls, 1);
});

test("Twilio 21609 records its provider message and code as a definitive rejection", async () => {
  const h = createHarness({ providerSend: async () => {
    throw Object.assign(new Error("A statusCallback URL must be publicly accessible."), {
      code: 21609,
      statusCode: 400,
      definitiveRejection: true,
    });
  } });
  const { intent } = await h.preview();
  const result = await h.send(intent.intentId);
  const attempt = [...h.storeFor("smsDeliveryAttempts").values()][0];
  assert.equal(result.statusCode, 502);
  assert.equal(result.payload.outcome, "failed");
  assert.equal(attempt.status, "failed");
  assert.equal(attempt.outcome, "failed");
  assert.equal(attempt.failureCode, "21609");
  assert.equal(attempt.failureMessage, "A statusCallback URL must be publicly accessible.");
});

test("interrupted bulk dispatch marks in-flight attempts uncertain and can resume only untouched recipients", async () => {
  const h = createHarness();
  const intent = createNotificationIntent({
    churchId: h.churchId, intentType: "availability_request", sourceType: "team_intake_recipient",
    sourceId: h.recipient.recipientId, formId: h.form.formId, recipientId: h.recipient.recipientId,
    memberId: h.member.memberId, idempotencyKey: "interrupted-intent", message: "Preview only", now: "2026-09-25T10:00:00.000Z",
  });
  intent.intentId = "intent_interrupted";
  intent.batchId = "batch_interrupted";
  intent.status = "sending";
  intent.sendStartedAt = "2020-01-01T00:00:00.000Z";
  intent.attemptId = "attempt_interrupted";
  h.storeFor("notificationIntents").set(intent.intentId, intent);
  h.storeFor("smsDeliveryAttempts").set(intent.attemptId, { attemptId: intent.attemptId, churchId: h.churchId, notificationIntentId: intent.intentId, memberId: intent.memberId, recipientId: intent.recipientId, sourceId: intent.sourceId, status: "pending" });
  h.storeFor("notificationBatches").set("batch_interrupted", {
    batchId: "batch_interrupted", churchId: h.churchId, formId: h.form.formId,
    intentType: "availability_request", status: "dispatching", dispatchStartedAt: "2020-01-01T00:00:00.000Z",
    reviewVersion: "review-interrupted",
    intentIds: [intent.intentId], selectedMemberIds: [h.member.memberId],
    recipients: [{ memberId: h.member.memberId, memberName: "Rae Rivera", intentId: intent.intentId, status: "sending" }],
  });
  const res = await h.dispatch("batch_interrupted");
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.batch.status, "partial");
  assert.equal(h.storeFor("notificationIntents").get(intent.intentId).status, "unknown");
  assert.equal(h.storeFor("smsDeliveryAttempts").get(intent.attemptId).outcome, "unknown");
  assert.equal(h.providerCalls, 0);
});

test("other automatic notification purposes stay disabled while published schedule SMS has its own gate", async () => {
  const h = createHarness();
  assert.equal(AUTOMATIC_NOTIFICATION_SENDS_DISABLED, true);
  assert.equal(AUTOMATIC_SMS_DELIVERY_ENABLED, false);
  const unavailable = await h.handler.dispatchAutomatically();
  assert.equal(unavailable.blocked, true);
  assert.match(unavailable.reason, /durable published schedule SMS/i);
  const { intent } = await h.preview();
  await h.handler.saveEventIntents({
    churchId: h.churchId,
    schedule: h.schedule,
    intentType: "assignment_confirmation",
    entries: [{ memberId: h.member.memberId, occurrenceId: "occ_1", cellKey: "position::0" }],
  });
  assert.equal(intent.status, "preview");
  assert.equal(h.providerCalls, 0);
});

test("automatic published schedule SMS dry-run is read-only and execute prepares one durable intent without provider calls", async () => {
  const { h, fixedNow, teamId, schedule, action, claimToken, authorization } = seedAutomaticScheduleSmsHarness();

  const dryRun = await h.handler.dispatchAutomatically({ churchId: h.churchId, teamId,
    scheduleId: schedule.scheduleId, action, claimToken, mode: "dry-run", now: () => fixedNow });
  assert.equal(dryRun.completed, true, JSON.stringify(dryRun));
  assert.equal(dryRun.dryRun, true);
  assert.equal(dryRun.smsEligibleCount, 1);
  assert.equal(h.storeFor("notificationIntents").size, 0, "dry-run does not persist intents");
  assert.equal(h.providerCalls, 0);

  const liveBlocked = await h.handler.dispatchAutomatically({ churchId: h.churchId, teamId,
    scheduleId: schedule.scheduleId, action, claimToken, mode: "live", now: () => fixedNow });
  assert.equal(liveBlocked.blocked, true, "the server gate independently blocks provider dispatch");
  assert.match(liveBlocked.reason, /SCHEDULING_AUTOMATION_SMS_ENABLED/);
  assert.equal(h.providerCalls, 0);

  const execute = await h.handler.dispatchAutomatically({ churchId: h.churchId, teamId,
    scheduleId: schedule.scheduleId, action, claimToken, mode: "execute", now: () => fixedNow });
  assert.equal(execute.preparedOnly, true);
  assert.equal(execute.smsQueuedCount, 1);
  assert.equal(execute.smsSegmentCount, 1);
  assert.equal(h.providerCalls, 0, "execute prepares work without contacting the provider");
  assert.equal(h.storeFor("notificationIntents").size, 1);
  const [intent] = h.storeFor("notificationIntents").values();
  assert.equal(intent.status, "ready");
  assert.equal(intent.intentType, "schedule_initial_notification");
  assert.equal(intent.sourceType, "team_schedule");
  assert.equal(intent.sourceId, schedule.scheduleId);
  assert.equal(intent.memberId, "member_a");
  assert.equal(intent.approvalSnapshot, null, "automatic delivery does not fabricate a human review");
  assert.equal(intent.automaticAuthorization.authorizedBy, "admin_a");
  assert.equal(intent.automaticAuthorization.publicationEventId, authorization.publicationEventId);
  assert.equal(intent.message.includes("/s#v_"), true, "the private schedule response link is embedded only in the stored intent");

  const repeated = await h.handler.dispatchAutomatically({ churchId: h.churchId, teamId,
    scheduleId: schedule.scheduleId, action, claimToken, mode: "execute", now: () => fixedNow });
  assert.equal(repeated.smsQueuedCount, 1);
  assert.equal(h.storeFor("notificationIntents").size, 1, "retries reuse the stable schedule/member intent identity");
});

test("automatic SMS review-required evidence remains counted after the recipient becomes ineligible", async () => {
  const { h, fixedNow, teamId, schedule, action, claimToken } =
    seedAutomaticScheduleSmsHarness({ serverGate: true, recipientEligible: false });
  const intentId = `h_${Buffer.from(`${h.churchId}|notification-intent|schedule_initial_notification|${schedule.scheduleId}|member_a|initial`).toString("hex")}`;
  h.storeFor("notificationIntents").set(intentId, {
    intentId, churchId: h.churchId, intentType: "schedule_initial_notification",
    sourceType: "team_schedule", sourceId: schedule.scheduleId, memberId: "member_a",
    idempotencyKey: `schedule_initial_notification|${schedule.scheduleId}|member_a|initial`,
    status: "review_required", message: "Previous SMS needs review.",
    automaticAuthorization: { segmentCount: 1 },
  });
  const result = await h.handler.dispatchAutomatically({ churchId: h.churchId, teamId,
    scheduleId: schedule.scheduleId, action, claimToken, mode: "live", now: () => fixedNow });
  assert.equal(result.smsEligibleCount, 0);
  assert.equal(result.smsExcludedCount, 1);
  assert.equal(result.smsReviewRequiredCount, 1);
  assert.equal(result.reviewRequired, true);
  assert.equal(result.completed, false);
  assert.equal(h.providerCalls, 0);
});

test("live automatic schedule SMS uses the durable provider attempt and does not replay accepted delivery", async () => {
  const logs = [];
  const { h, fixedNow, teamId, schedule, action, claimToken } = seedAutomaticScheduleSmsHarness({
    serverGate: true, logger: { info() {}, warn(...args) { logs.push(args); }, error(...args) { logs.push(args); } },
  });
  const first = await h.handler.dispatchAutomatically({ churchId: h.churchId, teamId,
    scheduleId: schedule.scheduleId, action, claimToken, mode: "live", now: () => fixedNow });
  assert.equal(first.completed, true, JSON.stringify({ first, logs,
    intents: [...h.storeFor("notificationIntents").values()],
    attempts: [...h.storeFor("smsDeliveryAttempts").values()] }));
  assert.equal(first.smsAcceptedCount, 1);
  assert.equal(first.smsSegmentCount, 0, "pending estimated segments are cleared after provider acceptance");
  assert.equal(first.smsAcceptedSegmentCount, 1);
  assert.equal(h.providerCalls, 1);
  const intent = [...h.storeFor("notificationIntents").values()][0];
  assert.equal(intent.status, "sent");
  assert.equal(intent.deliveryAuthorization.kind, "automatic");
  assert.equal(intent.deliveryAuthorization.actionId, action.actionId);
  assert.equal(intent.approvedByUid, undefined, "automatic dispatch does not impersonate a manual approver");
  const communicatedSnapshot = intent.communicationContentSnapshot;
  assert.equal(communicatedSnapshot.channel, "sms");
  assert.equal(communicatedSnapshot.purpose, "schedule_initial_notification");
  assert.equal(communicatedSnapshot.templateVersion, "schedule-initial-sms-v1");
  assert.equal(communicatedSnapshot.messageFingerprint, testHashValue(String(intent.message)));
  assert.equal(communicatedSnapshot.assignments[0].serviceName, "Sunday service");
  assert.equal(communicatedSnapshot.assignments[0].positionName, "Worship");
  assert.equal(communicatedSnapshot.assignments[0].startsAt, schedule.occurrences[0].startsAt);
  assert.equal(JSON.stringify(communicatedSnapshot).includes(String(intent.message)), false,
    "the projection stores a message fingerprint and assignment facts, not the SMS body");
  assert.equal(JSON.stringify(communicatedSnapshot).includes("+14155550123"), false,
    "the projection does not duplicate the recipient phone number");
  const [attempt] = [...h.storeFor("smsDeliveryAttempts").values()];
  assert.equal(attempt.communicationContentSnapshot.messageFingerprint, communicatedSnapshot.messageFingerprint);
  const [delivery] = [...h.storeFor("notificationDeliveries").values()];
  assert.equal(delivery.communicatedContentByChannel.sms.assignment.serviceName, "Sunday service");
  assert.equal(delivery.communicatedContentByChannel.sms.assignment.positionName, "Worship");
  assert.equal(delivery.communicatedContentByChannel.sms.providerAccepted, true);

  const repeated = await h.handler.dispatchAutomatically({ churchId: h.churchId, teamId,
    scheduleId: schedule.scheduleId, action, claimToken, mode: "live", now: () => fixedNow });
  assert.equal(repeated.smsAcceptedCount, 1);
  assert.equal(h.providerCalls, 1, "accepted schedule/member identity is not sent again");
});

test("uncertain initial SMS keeps prepared content but does not advance accepted communicated state", async () => {
  const { h, fixedNow, teamId, schedule, action, claimToken } = seedAutomaticScheduleSmsHarness({
    serverGate: true,
    providerSend: async () => { throw Object.assign(new Error("Provider response was lost."), { code: "ECONNRESET" }); },
  });
  const result = await h.handler.dispatchAutomatically({ churchId: h.churchId, teamId,
    scheduleId: schedule.scheduleId, action, claimToken, mode: "live", now: () => fixedNow });
  assert.equal(result.smsUncertainCount, 1, JSON.stringify(result));
  const [intent] = [...h.storeFor("notificationIntents").values()];
  const [attempt] = [...h.storeFor("smsDeliveryAttempts").values()];
  assert.equal(intent.status, "unknown");
  assert.equal(intent.communicationContentSnapshot.templateVersion, "schedule-initial-sms-v1",
    "the actual dispatch content remains available for late provider reconciliation");
  assert.equal(attempt.communicationContentSnapshot.messageFingerprint, intent.communicationContentSnapshot.messageFingerprint);
  const acceptedProjection = [...h.storeFor("notificationDeliveries").values()]
    .find((delivery) => delivery.communicatedContentByChannel?.sms);
  assert.equal(acceptedProjection, undefined,
    "an uncertain provider outcome is not treated as accepted communication");
  assert.equal(h.providerCalls, 1);
});

test("automatic follow-up and reminder SMS protect active and uncertain provider attempts", async () => {
  for (const purpose of ["assignment_confirmation_follow_up", "upcoming_service_reminder"]) {
    for (const state of ["sending", "unknown"]) {
      const { h, fixedNow, teamId, schedule } = seedAutomaticScheduleSmsHarness({ serverGate: true });
      const actionId = `durable-${purpose}-${state}`;
      const claimToken = `claim-${purpose}-${state}`;
      const action = { actionId, churchId: h.churchId, teamId, scheduleId: schedule.scheduleId,
        recipientId: "member_a", actionType: purpose, state: "claimed", claimToken,
        selectedChannels: { email: false, sms: true } };
      const intentId = `h_${Buffer.from(`${h.churchId}|scheduling-assignment-sms|${actionId}|${purpose}`).toString("hex")}`;
      const attemptId = `attempt-${purpose}-${state}`;
      const intent = { intentId, churchId: h.churchId, teamId, scheduleId: schedule.scheduleId,
        sourceId: schedule.scheduleId, sourceType: "team_schedule", intentType: purpose, channel: "sms",
        memberId: "member_a", recipientId: "member_a", status: state, attemptId,
        sendStartedAt: fixedNow.toISOString(), sendLeaseExpiresAt: state === "sending"
          ? new Date(fixedNow.getTime() + 60_000).toISOString() : null,
        outcome: state === "unknown" ? "unknown" : "",
        automaticAuthorization: { kind: "automatic_scheduling", purpose, segmentCount: 1 },
      };
      const attempt = { attemptId, churchId: h.churchId, notificationIntentId: intentId,
        sourceId: schedule.scheduleId, intentType: purpose, memberId: "member_a", recipientId: "member_a",
        status: state === "unknown" ? "pending" : "pending", providerCallStarted: true,
        outcome: state === "unknown" ? "unknown" : undefined };
      h.storeFor("notificationIntents").set(intentId, intent);
      h.storeFor("smsDeliveryAttempts").set(attemptId, attempt);
      const result = await h.handler.dispatchSchedulingAssignmentSms({ churchId: h.churchId, teamId, action,
        claimToken, purpose, slots: [{ occurrenceId: "occ_1", logicalOccurrenceId: "current-occurrence",
          cellKey: "position::0", positionId: "position", response: "pending" }],
        messageBody: "Your assignment needs attention.", mode: "live", now: () => fixedNow });
      if (state === "sending") {
        assert.equal(result.workDeferred, true, JSON.stringify(result));
        assert.equal(result.reviewRequired, undefined);
      } else {
        assert.equal(result.reviewRequired, true, JSON.stringify(result));
        assert.equal(result.uncertainCount, 1);
      }
      assert.equal((await h.getDoc("notificationIntents", intentId)).status, state,
        "re-discovery preserves the existing active or uncertain intent state");
      assert.equal((await h.getDoc("smsDeliveryAttempts", attemptId)).providerCallStarted, true);
      assert.equal(h.providerCalls, 0, "protected attempt recovery cannot call the provider again");
    }
  }
});

test("automatic assignment SMS recovers only an expired attempt with a durable pre-provider false marker", async () => {
  for (const purpose of ["assignment_confirmation_follow_up", "upcoming_service_reminder"]) {
    const { h, fixedNow, teamId, schedule } = seedAutomaticScheduleSmsHarness({ serverGate: false });
    const actionId = `pre-provider-${purpose}`;
    const claimToken = `claim-${purpose}`;
    const action = { actionId, churchId: h.churchId, teamId, scheduleId: schedule.scheduleId,
      recipientId: "member_a", actionType: purpose, state: "claimed", claimToken,
      selectedChannels: { email: false, sms: true } };
    const intentId = `h_${Buffer.from(`${h.churchId}|scheduling-assignment-sms|${actionId}|${purpose}`).toString("hex")}`;
    const attemptId = `attempt-pre-provider-${purpose}`;
    const staleAt = new Date(fixedNow.getTime() - NOTIFICATION_SEND_STALE_AFTER_MS - 1_000).toISOString();
    h.storeFor("notificationIntents").set(intentId, { intentId, churchId: h.churchId, teamId,
      scheduleId: schedule.scheduleId, sourceId: schedule.scheduleId, sourceType: "team_schedule",
      intentType: purpose, channel: "sms", memberId: "member_a", recipientId: "member_a",
      status: "sending", attemptId, sendStartedAt: staleAt, sendLeaseExpiresAt: staleAt,
      providerDispatchClaimedAt: staleAt,
      automaticAuthorization: { kind: "automatic_scheduling", purpose, segmentCount: 1 } });
    h.storeFor("smsDeliveryAttempts").set(attemptId, { attemptId, churchId: h.churchId,
      notificationIntentId: intentId, sourceId: schedule.scheduleId, intentType: purpose,
      memberId: "member_a", recipientId: "member_a", status: "pending",
      providerCallStarted: false, createdAt: staleAt });
    const result = await h.handler.dispatchSchedulingAssignmentSms({ churchId: h.churchId, teamId, action,
      claimToken, purpose, slots: [{ occurrenceId: "occ_1", logicalOccurrenceId: "current-occurrence",
        cellKey: "position::0", positionId: "position", response: "pending" }],
      messageBody: "Your assignment needs attention.", mode: "live", now: () => fixedNow });
    assert.equal(result.blocked, true, `the disabled server gate stops after safe recovery: ${JSON.stringify(result)}`);
    const recoveredIntent = await h.getDoc("notificationIntents", intentId);
    const recoveredAttempt = await h.getDoc("smsDeliveryAttempts", attemptId);
    assert.equal(recoveredIntent.status, "preview");
    assert.equal(recoveredIntent.outcome, "not_sent");
    assert.equal(recoveredIntent.providerDispatchClaimedAt, null,
      "the old provider marker clears only because the persisted attempt proves the call never began");
    assert.equal(recoveredAttempt.outcome, "not_sent");
    assert.equal(recoveredAttempt.providerCallStarted, false);
    assert.equal(h.providerCalls, 0);
  }
});

test("an explicit manual schedule SMS review adopts a safe intent and clears stale automatic authorization", async () => {
  const { h, fixedNow, teamId, schedule, action, claimToken } = seedAutomaticScheduleSmsHarness({ serverGate: true });
  const preparedAutomatically = await h.handler.dispatchAutomatically({ churchId: h.churchId, teamId,
    scheduleId: schedule.scheduleId, action, claimToken, mode: "execute", now: () => fixedNow });
  assert.equal(preparedAutomatically.preparedOnly, true);
  const intentId = [...h.storeFor("notificationIntents").keys()][0];
  assert.ok(h.storeFor("notificationIntents").get(intentId).automaticAuthorization);
  const preparedManual = h.makeResponse();
  await h.handler.prepareScheduleInitialSmsBatch({
    params: { churchId: h.churchId, scheduleId: schedule.scheduleId },
    body: { memberIds: ["member_a"] },
  }, preparedManual);
  assert.equal(preparedManual.statusCode, 200, JSON.stringify(preparedManual.payload));
  assert.equal(preparedManual.payload.batch.summary.eligible, 1);
  const reviewedIntent = h.storeFor("notificationIntents").get(intentId);
  assert.equal(reviewedIntent.automaticAuthorization, null);
  assert.ok(reviewedIntent.approvalSnapshot?.approvalVersion,
    "the manual path records its own explicit approval after clearing automatic authorization");

  const dispatched = await h.dispatch(preparedManual.payload.batch.batchId);
  assert.equal(dispatched.statusCode, 200, JSON.stringify(dispatched.payload));
  for (let attempt = 0; attempt < 100 && h.providerCalls === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(h.providerCalls, 1);
  for (let attempt = 0; attempt < 100 && h.storeFor("notificationIntents").get(intentId).status !== "sent"; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(h.storeFor("notificationIntents").get(intentId).status, "sent");
  await h.handler.stopScheduleBatchDispatcher();
});

test("Firestore emulator persists automatic schedule SMS authorization and accepted attempt without replay", { skip: !firestoreEmulatorAvailable }, async () => {
  await clearFirestoreEmulator();
  const app = initializeApp({ projectId: firestoreEmulatorProjectId }, `published-schedule-sms-${randomUUID()}`);
  const db = getFirestore(app);
  try {
    const { h, fixedNow, teamId, schedule, action, claimToken, authorization } =
      seedAutomaticScheduleSmsHarness({ serverGate: true, firestoreDb: db });
    await h.seedFirestore();

    const first = await h.handler.dispatchAutomatically({ churchId: h.churchId, teamId,
      scheduleId: schedule.scheduleId, action, claimToken, mode: "live", now: () => fixedNow });
    assert.equal(first.completed, true, JSON.stringify(first));
    assert.equal(first.smsAcceptedCount, 1);
    assert.equal(h.providerCalls, 1);

    const intentId = `h_${Buffer.from(`${h.churchId}|notification-intent|schedule_initial_notification|${schedule.scheduleId}|member_a|initial`).toString("hex")}`;
    const intent = await h.getDoc("notificationIntents", intentId);
    assert.equal(intent.status, "sent");
    assert.equal(intent.automaticAuthorization.authorizedBy, authorization.authorizedBy);
    assert.equal(intent.automaticAuthorization.publicationEventId, authorization.publicationEventId);
    assert.equal(intent.approvalSnapshot, null);
    assert.equal(intent.deliveryAuthorization.kind, "automatic");
    assert.equal(intent.approvedByUid, undefined);
    assert.equal(intent.message.includes("/s#v_"), true);

    const attempt = await h.getDoc("smsDeliveryAttempts", intent.attemptId);
    assert.equal(attempt.status, "accepted");
    assert.equal(attempt.purpose, "schedule_initial_notification");
    assert.equal(attempt.messageCount, 1);
    const repeated = await h.handler.dispatchAutomatically({ churchId: h.churchId, teamId,
      scheduleId: schedule.scheduleId, action, claimToken, mode: "live", now: () => fixedNow });
    assert.equal(repeated.smsAcceptedCount, 1);
    assert.equal(h.providerCalls, 1, "durable accepted schedule/member identity is not sent again");
  } finally {
    await deleteApp(app);
  }
});

test("Firestore accepted initial schedule SMS creates one SMS-authorized assignment follow-up action", { skip: !firestoreEmulatorAvailable }, async () => {
  await clearFirestoreEmulator();
  const app = initializeApp({ projectId: firestoreEmulatorProjectId }, `assignment-follow-up-initial-sms-${randomUUID()}`);
  const db = getFirestore(app);
  const emailProviderCalls = [];
  let webhook;
  let callbackUrl = "";
  let providerAttemptCount = 0;
  try {
    const fixture = seedAutomaticScheduleSmsHarness({ serverGate: true, firestoreDb: db,
      providerSend: async ({ statusCallbackUrl, to }) => {
        callbackUrl = statusCallbackUrl;
        providerAttemptCount += 1;
        const response = { statusCode: 200,
          status(code) { this.statusCode = code; return this; },
          json(payload) { this.payload = payload; return this; } };
        const config = fixture.h.storeFor("churchMessagingConfigs").get(fixture.h.churchId);
        await webhook({ headers: {}, body: { MessageSid: `SM${providerAttemptCount}`,
          MessageStatus: "delivered", To: to, From: config.senderPhoneNumber,
          AccountSid: config.twilioAccountSid, MessagingServiceSid: config.messagingServiceId } }, response);
        assert.equal(response.statusCode, 200, JSON.stringify(response.payload));
        throw Object.assign(new Error("provider response lost after the signed acceptance callback"), { code: "ECONNRESET" });
      } });
    const { h, fixedNow, teamId, schedule, action, claimToken } = fixture;
    const settingsId = schedulingSettingsIdFor({ churchId: h.churchId });
    const activationBoundaryAt = "2026-01-01T00:00:00.000Z";
    h.storeFor("churches").set(h.churchId, { ...h.storeFor("churches").get(h.churchId),
      serviceTimeZone: "UTC" });
    h.storeFor("teamRosterMembers").set("member_a", { ...h.storeFor("teamRosterMembers").get("member_a"),
      email: "rae@example.com" });
    h.storeFor("teamSchedules").set(schedule.scheduleId, { ...schedule, published: true,
      publishedAt: activationBoundaryAt, teamId, churchId: h.churchId });
    h.storeFor("teamSchedulingAutomationSettings").set(settingsId, {
      ...h.storeFor("teamSchedulingAutomationSettings").get(settingsId),
      availabilityEmailDeliveryEnabled: true,
      availabilityEmailDeliveryActivatedAt: activationBoundaryAt,
      automaticAssignmentConfirmationFollowUpsEnabled: true,
      automaticAssignmentConfirmationFollowUpsActivatedAt: activationBoundaryAt,
      assignmentConfirmationFollowUpNotificationChannel: "both",
      assignmentConfirmationFollowUpNotificationChannelRevision: 1,
      assignmentConfirmationFollowUpNotificationChannelUpdatedAt: activationBoundaryAt,
      settings: { assignmentConfirmationFollowUpAfterDays: 3 },
    });
    await h.seedFirestore();
    webhook = createSmsStatusWebhookHandler({
      queryDocs: async () => [], getDoc: h.getDoc, requireFirestore: () => db,
      COLLECTIONS: { notificationIntents: "notificationIntents", smsDeliveryAttempts: "smsDeliveryAttempts",
        notificationDeliveries: "notificationDeliveries", teamSchedulingActions: "teamSchedulingActions",
        teamSchedulingAutomationSettings: "teamSchedulingAutomationSettings", churches: "churches",
        teams: "teams", teamSchedules: "teamSchedules" },
      setDoc: async () => undefined, nowIso: () => new Date().toISOString(),
      validateSignature: () => true, normalizeStatus: (value) => String(value || "").toLowerCase(),
      getCallbackUrl: () => callbackUrl, getAuthToken: () => "AC1",
      onAccepted: (...args) => h.handler.reconcileAcceptedSmsDelivery(...args),
    });

    const result = await h.handler.dispatchAutomatically({ churchId: h.churchId, teamId,
      scheduleId: schedule.scheduleId, action, claimToken, mode: "live", now: () => fixedNow });
    assert.equal(result.smsAcceptedCount, 1, JSON.stringify(result));
    const actions = await db.collection("teamSchedulingActions").where("churchId", "==", h.churchId).get();
    const followUps = actions.docs.map((doc) => ({ actionId: doc.id, ...doc.data() }))
      .filter((row) => row.actionType === "assignment_confirmation_follow_up");
    assert.equal(followUps.length, 1);
    assert.deepEqual(followUps[0].selectedChannels, { email: true, sms: true });
    assert.deepEqual(followUps[0].initialAcceptedChannels, ["sms"]);
    assert.equal(followUps[0].initialReceipts.length, 1);
    assert.equal(followUps[0].initialReceipts[0].channel, "sms");
    assert.equal(followUps[0].initialReceipts[0].providerMessageId, "SM1");
    assert.equal(followUps[0].initialAssignmentCoverage.length, 1);
    assert.equal(h.providerCalls, 1, "only the controlled initial SMS provider call runs");

    const { buildAcceptedAssignmentConfirmationFollowUpWork } =
      await import("./schedulingAssignmentConfirmationFollowUp.js");
    const hashValue = (value) => `h_${Buffer.from(String(value)).toString("hex")}`;
    const initialSmsCoverage = followUps[0].initialAssignmentCoverage[0];
    const emailCoverageRows = scheduleAssignmentCoverageRows({ churchId: h.churchId,
      scheduleId: schedule.scheduleId, recipientEmail: "rae@example.com", memberId: "member_a",
      slots: [{ ...initialSmsCoverage, occurrenceId: "occ_1", cellKey: "position::0" }], hashValue,
      collections: { notificationDeliveries: "notificationDeliveries" }, db,
    }).map((row) => ({ ...row, logicalOccurrenceId: initialSmsCoverage.logicalOccurrenceId,
      positionId: initialSmsCoverage.positionId,
      ...(initialSmsCoverage.assignmentGeneration ? { assignmentGeneration: initialSmsCoverage.assignmentGeneration,
        assignmentCreatedAt: initialSmsCoverage.assignmentCreatedAt || "" } : {}) }));
    const initialEmailIntentId = `initial-email-${randomUUID()}`;
    const initialEmailClaim = `initial-email-claim-${randomUUID()}`;
    const initialEmailRef = db.collection("notificationIntents").doc(initialEmailIntentId);
    await initialEmailRef.set({ intentId: initialEmailIntentId, churchId: h.churchId, teamId,
      scheduleId: schedule.scheduleId, sourceType: "team_schedule", sourceId: schedule.scheduleId,
      intentType: "schedule_assignment_email_notification", channel: "email", recipientType: "roster_member",
      recipientId: "member_a", memberId: "member_a", recipientEmail: "rae@example.com", status: "sending",
      claimToken: initialEmailClaim, assignmentCoverage: emailCoverageRows.map(({ ref, ...row }) => row),
      createdAt: fixedNow.toISOString(), updatedAt: fixedNow.toISOString() });
    await Promise.all(emailCoverageRows.map((row) => row.ref.set({ churchId: h.churchId,
      recipientId: "member_a", recipient: "rae@example.com", event: "schedule.assigned",
      subject: schedule.scheduleId, occurrence: `${row.occurrenceId}#${row.cellKey}`,
      status: "sending", claimToken: initialEmailClaim, createdAt: fixedNow.toISOString(),
      updatedAt: fixedNow.toISOString() }, { merge: true })));
    const acceptedEmail = await acceptScheduleAssignmentEmail({ db, ref: initialEmailRef,
      coverageRows: emailCoverageRows, recipientId: "member_a", claimToken: initialEmailClaim,
      providerMessageId: "EMAIL_INITIAL_1", timestamp: () => fixedNow.toISOString(),
      buildConfirmationFollowUpWork: (options) => buildAcceptedAssignmentConfirmationFollowUpWork({
        ...options, collections: { churches: "churches", teams: "teams", teamSchedules: "teamSchedules",
          teamSchedulingAutomationSettings: "teamSchedulingAutomationSettings", teamSchedulingActions: "teamSchedulingActions" },
        hashValue,
      }) });
    assert.equal(acceptedEmail, true);
    const mergedActions = await db.collection("teamSchedulingActions").where("churchId", "==", h.churchId).get();
    const mergedFollowUps = mergedActions.docs.map((doc) => doc.data())
      .filter((row) => row.actionType === "assignment_confirmation_follow_up");
    assert.equal(mergedFollowUps.length, 1,
      "accepted SMS and email receipts merge into the same logical follow-up action");
    assert.deepEqual(new Set(mergedFollowUps[0].initialAcceptedChannels), new Set(["email", "sms"]));
    assert.equal(mergedFollowUps[0].initialReceipts.length, 2);
    assert.equal(mergedFollowUps[0].initialAssignmentCoverage.length, 2,
      "channel-specific immutable coverage is retained for both accepted initial receipts");

    const mergedFollowUp = { actionId: (await db.collection("teamSchedulingActions")
      .where("churchId", "==", h.churchId).get()).docs
      .map((doc) => ({ actionId: doc.id, ...doc.data() }))
      .find((row) => row.actionType === "assignment_confirmation_follow_up").actionId,
      ...mergedFollowUps[0] };
    const claimedAction = { ...mergedFollowUp, state: "claimed", claimToken: "follow-up-claim",
      claimExpiresAt: new Date(fixedNow.getTime() + 5 * 60_000).toISOString(),
      dueAt: new Date(fixedNow.getTime() - 60_000).toISOString() };
    await db.collection("teamSchedulingActions").doc(claimedAction.actionId).set({
      state: claimedAction.state, claimToken: claimedAction.claimToken, claimExpiresAt: claimedAction.claimExpiresAt,
      dueAt: claimedAction.dueAt,
    }, { merge: true });
    const followUpSlots = [...new Map(claimedAction.initialAssignmentCoverage.map((row) => [`${row.occurrenceId}#${row.cellKey}`, {
      occurrenceId: row.occurrenceId, logicalOccurrenceId: row.logicalOccurrenceId,
      cellKey: row.cellKey, positionId: row.positionId, response: "pending",
    }])).values()];
    const smsResult = await h.handler.dispatchSchedulingAssignmentSms({ churchId: h.churchId, teamId,
      action: claimedAction, claimToken: claimedAction.claimToken,
      purpose: "assignment_confirmation_follow_up", slots: followUpSlots,
      messageBody: "Please confirm your current Worship assignment. Reply STOP to opt out.",
      mode: "live", now: () => fixedNow });
    assert.equal(smsResult.smsAcceptedCount, 1, JSON.stringify(smsResult));
    assert.equal(h.providerCalls, 2, "the initial SMS and its follow-up each reach the controlled provider once");
    const acceptedAction = (await db.collection("teamSchedulingActions").doc(claimedAction.actionId).get()).data();
    const sentFollowUp = await h.getDoc("notificationIntents", acceptedAction.smsFollowUpIntentId);
    assert.equal(sentFollowUp.status, "sent");
    assert.equal(sentFollowUp.channel, "sms");
    assert.equal(sentFollowUp.coverageEvent, "schedule.assignment_confirmation_follow_up.sms");
    assert.equal(sentFollowUp.automaticAuthorization.coverageEvent, sentFollowUp.coverageEvent);
    const followUpAttempt = await h.getDoc("smsDeliveryAttempts", sentFollowUp.attemptId);
    assert.equal(followUpAttempt.status, "delivered",
      "the signed callback records provider acceptance before the provider response is lost");
    const initialSmsDelivery = await db.collection("notificationDeliveries").doc(initialSmsCoverage.id).get();
    assert.equal(initialSmsDelivery.data().event, "schedule.assigned");
    assert.ok(initialSmsDelivery.data().acceptedReceipts.some((receipt) => receipt.channel === "sms" &&
      receipt.purpose === "schedule_initial_notification" && receipt.intentId === followUps[0].initialReceipts[0].intentId &&
      receipt.attemptId === followUps[0].initialReceipts[0].attemptId && receipt.providerMessageId === "SM1"),
    `the initial SMS ledger row stores provider acceptance against the exact delivery intent and attempt: ${JSON.stringify(initialSmsDelivery.data())}`);
    const followUpCoverage = sentFollowUp.assignmentCoverage[0];
    assert.notEqual(followUpCoverage.id, initialSmsCoverage.id,
      "follow-up SMS uses an event-specific ledger identity");
    const followUpDelivery = await db.collection("notificationDeliveries").doc(followUpCoverage.id).get();
    assert.equal(followUpDelivery.data().event, "schedule.assignment_confirmation_follow_up.sms");
    assert.deepEqual(followUpDelivery.data().acceptedChannels, ["sms"],
      "SMS acceptance does not fabricate an email acceptance on the same row");
    assert.ok(followUpDelivery.data().acceptedReceipts.some((receipt) => receipt.channel === "sms" &&
      receipt.purpose === "assignment_confirmation_follow_up" && receipt.intentId === sentFollowUp.intentId &&
      receipt.attemptId === followUpAttempt.attemptId && receipt.providerMessageId === "SM2"));

    const reminderNow = new Date(fixedNow.getTime() + 2 * 24 * 60 * 60 * 1000);
    // Model a reminder that becomes eligible after the 24-hour spacing window.
    // The webhook acceptance path uses wall-clock time, so age the durable prior
    // receipts consistently with the simulated reminder run time.
    const priorAssignmentAcceptedAt = new Date(fixedNow.getTime() - 4 * 24 * 60 * 60 * 1000).toISOString();
    const priorAssignmentIntentRefs = [followUps[0].initialReceipts[0].intentId, initialEmailIntentId, sentFollowUp.intentId]
      .map((intentId) => db.collection("notificationIntents").doc(intentId));
    const priorAssignmentIntentSnapshots = await Promise.all(priorAssignmentIntentRefs.map((ref) => ref.get()));
    await Promise.all(priorAssignmentIntentRefs.map((ref) => ref.set({
      providerAcceptedAt: priorAssignmentAcceptedAt, sentAt: priorAssignmentAcceptedAt,
    }, { merge: true })));
    const reminderSettingsSnapshot = await db.collection("teamSchedulingAutomationSettings").doc(settingsId).get();
    const reminderSettings = reminderSettingsSnapshot.data();
    await db.collection("teamSchedulingAutomationSettings").doc(settingsId).set({
      automaticUpcomingServiceRemindersEnabled: true,
      automaticUpcomingServiceRemindersActivatedAt: activationBoundaryAt,
      upcomingServiceReminderNotificationChannel: "sms",
      upcomingServiceReminderNotificationChannelRevision: 1,
      upcomingServiceReminderNotificationChannelUpdatedAt: activationBoundaryAt,
    }, { merge: true });
    const reminderActionId = `upcoming-reminder-${randomUUID()}`;
    const reminderClaimToken = `upcoming-reminder-claim-${randomUUID()}`;
    const logicalIdentity = resolveOccurrenceIdentity(schedule.occurrences[0], "UTC");
    const reminderDeadlineAt = new Date(Date.parse(schedule.occurrences[0].startsAt) - 24 * 60 * 60 * 1000).toISOString();
    const reminderAction = { actionId: reminderActionId, churchId: h.churchId, teamId,
      scheduleId: schedule.scheduleId, recipientId: "member_a", actionType: "upcoming_service_reminder", state: "claimed",
      claimToken: reminderClaimToken, claimExpiresAt: new Date(reminderNow.getTime() + 5 * 60_000).toISOString(),
      dueAt: new Date(fixedNow.getTime() - 60_000).toISOString(), publicationAt: activationBoundaryAt,
      deliveryDeadlineAt: reminderDeadlineAt, selectedChannels: { email: false, sms: true },
      defaultsRevision: Number(reminderSettings.revision || 0), teamOverrideRevision: 0,
      automaticSmsAuthorizationRevision: Number(reminderSettings.automaticSmsDeliveryAuthorizationRevision || 0),
      automaticSmsActivationBoundaryAt: reminderSettings.automaticSmsDeliveryActivatedAt };
    await db.collection("teamSchedulingActions").doc(reminderActionId).set(reminderAction);
    const reminderResult = await h.handler.dispatchSchedulingAssignmentSms({ churchId: h.churchId, teamId,
      action: reminderAction, claimToken: reminderClaimToken, purpose: "upcoming_service_reminder",
      slots: [{ occurrenceId: "occ_1", logicalOccurrenceId: logicalIdentity.logicalOccurrenceId,
        cellKey: "position::0", positionId: "position", response: "pending" }],
      messageBody: "Your upcoming Worship assignment is approaching.", mode: "live", now: () => reminderNow });
    assert.equal(reminderResult.smsAcceptedCount, 1, JSON.stringify(reminderResult));
    assert.equal(h.providerCalls, 3, "initial, confirmation, and upcoming reminder SMS each reach the provider once");
    const savedReminderAction = (await db.collection("teamSchedulingActions").doc(reminderActionId).get()).data();
    const sentReminder = await h.getDoc("notificationIntents", savedReminderAction.smsReminderIntentId);
    assert.equal(sentReminder.status, "sent");
    assert.equal(sentReminder.coverageEvent, "schedule.upcoming_service_reminder.sms");
    const reminderDelivery = await db.collection("notificationDeliveries").doc(sentReminder.assignmentCoverage[0].id).get();
    assert.equal(reminderDelivery.data().event, "schedule.upcoming_service_reminder.sms");
    assert.ok(reminderDelivery.data().acceptedReceipts.some((receipt) => receipt.channel === "sms" &&
      receipt.purpose === "upcoming_service_reminder" && receipt.intentId === sentReminder.intentId &&
      receipt.attemptId === sentReminder.attemptId));
    await Promise.all(priorAssignmentIntentRefs.map((ref, index) => {
      const previous = priorAssignmentIntentSnapshots[index].data();
      return ref.set({ providerAcceptedAt: previous.providerAcceptedAt, sentAt: previous.sentAt }, { merge: true });
    }));

    const { createSchedulingAssignmentConfirmationFollowUpOperation } =
      await import("./schedulingAssignmentConfirmationFollowUp.js");
    const readDoc = async (collection, id) => {
      const snapshot = await db.collection(collection).doc(id).get();
      return snapshot.exists ? snapshot.data() : null;
    };
    const actionWithSmsIntent = (await db.collection("teamSchedulingActions").doc(claimedAction.actionId).get()).data();
    const operation = createSchedulingAssignmentConfirmationFollowUpOperation({
      COLLECTIONS: {
        churches: "churches", teams: "teams", teamSchedules: "teamSchedules",
        teamSchedulingAutomationSettings: "teamSchedulingAutomationSettings",
        teamSchedulingActions: "teamSchedulingActions", notificationIntents: "notificationIntents",
        notificationDeliveries: "notificationDeliveries", teamPositions: "teamPositions",
        teamRosterMembers: "teamRosterMembers", memberships: "memberships", users: "users",
      },
      requireFirestore: () => db, getDoc: readDoc, getUserByUid: async () => null,
      getMembershipForUser: async () => null,
      normalizeEmail: (value) => String(value || "").trim().toLowerCase(),
      resolveMemberAddress: (member) => ({ email: member.email, reachable: Boolean(member.email) }),
      normalizeNotificationPreferences: () => ({ scheduleAssignments: true }),
      isNotificationEnabled: () => true,
      hashValue: (value) => `h_${Buffer.from(String(value)).toString("hex")}`,
      isValidPortableTimeZone: (timeZone) => {
        try { new Intl.DateTimeFormat("en-US", { timeZone }).format(0); return true; } catch { return false; }
      },
      sendEmail: async (payload) => {
        emailProviderCalls.push(payload);
        return { id: `initial-sms-email-follow-up-${emailProviderCalls.length}` };
      },
      emailDeliveryConfigured: true, automaticEmailDeliveryEnabled: true,
      renderScheduleAssignmentEmail: async (message) => ({ subject: `Please confirm your ${message.assignments.length} assignment`,
        text: `${message.churchName} ${message.assignments.map((row) => row.serviceName).join(", ")} ${message.reviewUrl}`,
        html: `<p>${message.churchName} ${message.assignments.map((row) => row.serviceName).join(", ")}</p>` }),
      buildAssignmentResponseUrl: () => "https://example.test/schedule-response/controlled-signed-token",
      dispatchSchedulingSms: (args) => h.handler.dispatchSchedulingAssignmentSms(args),
      appBaseUrl: "https://example.test",
    });
    const combinedResult = await operation.deliver({ churchId: h.churchId, teamId, action: actionWithSmsIntent,
      claimToken: claimedAction.claimToken, mode: "live", runId: "cross-channel-follow-up-test",
      now: () => fixedNow });
    assert.equal(combinedResult.completed, true, JSON.stringify(combinedResult));
    assert.equal(emailProviderCalls.length, 1,
      "the accepted SMS receipt supports a later authorized email follow-up on the same logical action");
    const actionAfterEmail = (await db.collection("teamSchedulingActions").doc(claimedAction.actionId).get()).data();
    const sentEmailFollowUp = await h.getDoc("notificationIntents", actionAfterEmail.followUpIntentId);
    assert.equal(sentEmailFollowUp.status, "sent");
    assert.equal(sentEmailFollowUp.channel, "email");
  } finally {
    await deleteApp(app);
  }
});

test("Firestore processor shares one ten-recipient SMS budget across schedules and resumes all 26 recipients exactly once", { skip: !firestoreEmulatorAvailable }, async () => {
  await clearFirestoreEmulator();
  const app = initializeApp({ projectId: firestoreEmulatorProjectId }, `published-schedule-sms-budget-${randomUUID()}`);
  const db = getFirestore(app);
  const providerCalls = [];
  let currentTime;
  const runContexts = [];
  try {
    const fixture = seedAutomaticScheduleSmsHarness({ serverGate: true, firestoreDb: db,
      recipientCount: 26, scheduleCount: 2, recipientsPerSchedule: 13,
      providerSend: async (input) => {
        providerCalls.push({ to: input.to, body: input.body, segmentCount: measureSmsMessage(input.body).segmentCount });
        return { providerMessageId: `SM_budget_${providerCalls.length}`, status: "accepted" };
      },
    });
    const { h, fixedNow, teamId, schedules, actions } = fixture;
    currentTime = fixedNow;
    await h.seedFirestore();
    for (const [index, action] of actions.entries()) {
      await db.collection("teamSchedulingActions").doc(action.actionId).set({
        ...action, state: "pending", enabled: true, claimToken: null, claimOwner: null,
        claimExpiresAt: null, attemptCount: 0, dueAt: new Date(fixedNow.getTime() - 60_000).toISOString(),
        nextAttemptAt: null, periodId: "2027-01", cycleId: "", result: null,
        actionOrder: index,
      });
    }
    const processor = createSchedulingAutomationProcessor({
      firestore: db,
      collections: {
        churches: "churches", teams: "teams", teamSchedules: "teamSchedules",
        teamSchedulingAutomationSettings: "teamSchedulingAutomationSettings",
        teamSchedulingCycles: "teamSchedulingCycles", teamSchedulingActions: "teamSchedulingActions",
        teamSchedulingProcessorState: "teamSchedulingProcessorState",
        notificationIntents: "notificationIntents", notificationDeliveries: "notificationDeliveries",
      },
      createAvailabilityRequest: async () => ({ formId: "unused" }),
      deliverPublishedScheduleNotification: ({ action, now, smsRunContext }) => h.handler.dispatchAutomatically({
        churchId: action.churchId, teamId: action.teamId, scheduleId: action.scheduleId,
        action, claimToken: action.claimToken, mode: "live", now, smsRunContext,
      }),
      createSmsRunContext: () => {
        const context = h.handler.createAutomaticScheduleSmsRunContext();
        runContexts.push(context);
        return context;
      },
      now: () => new Date(currentTime),
      processorStateNamespace: `published-sms-budget-${randomUUID()}`,
      logger: { info() {}, error() {} },
    });

    const invocationSendCounts = [];
    const invocationSegmentCounts = [];
    for (let invocation = 0; invocation < 3; invocation += 1) {
      const before = providerCalls.length;
      await processor.run({ mode: "live", churchId: h.churchId, teamId, periodId: "2027-01", limit: 10 });
      const sent = providerCalls.slice(before);
      invocationSendCounts.push(sent.length);
      invocationSegmentCounts.push(sent.reduce((total, item) => total + item.segmentCount, 0));
      const budget = runContexts.at(-1).smsBudget.snapshot();
      assert.ok(budget.reservedRecipients <= 10, JSON.stringify(budget));
      assert.ok(budget.reservedSegments <= 30, JSON.stringify(budget));
      assert.equal(sent.length, budget.reservedRecipients);
      assert.equal(invocationSegmentCounts.at(-1), budget.reservedSegments);
      const savedActions = await Promise.all(actions.map((action) =>
        db.collection("teamSchedulingActions").doc(action.actionId).get()));
      const states = savedActions.map((snapshot) => snapshot.data().state);
      if (invocation < 2) assert.ok(states.includes("retryable_failure"), JSON.stringify(states));
      if (invocation === 0) assert.ok(states.every((state) => state !== "skipped" && state !== "completed"));
      if (invocation === 1) assert.deepEqual(states.sort(), ["completed", "retryable_failure"]);
      if (invocation === 2) assert.deepEqual(states, ["completed", "completed"]);
      if (invocation < 2) currentTime = new Date(fixedNow.getTime() + (invocation + 1) * 31_000);
    }

    assert.deepEqual(invocationSendCounts, [10, 10, 6]);
    assert.deepEqual(invocationSegmentCounts, [10, 10, 6]);
    assert.equal(providerCalls.length, 26);
    const uniqueDeliveries = new Set(providerCalls.map((call) => `${call.to}|${call.body}`));
    assert.equal(uniqueDeliveries.size, 26, "each schedule/member message reached the provider once");
    assert.equal(new Set(providerCalls.map((call) => call.to)).size, 26,
      "the two schedules cover 26 distinct SMS recipients");
    const savedIntents = await db.collection("notificationIntents").get();
    const savedAttempts = await db.collection("smsDeliveryAttempts").get();
    assert.equal(savedIntents.size, 26);
    assert.equal(savedAttempts.size, 26);
    assert.ok(savedIntents.docs.every((doc) => doc.data().status === "sent"));
    assert.ok(savedAttempts.docs.every((doc) => doc.data().status === "accepted"));
    const finalActions = await Promise.all(actions.map((action) =>
      db.collection("teamSchedulingActions").doc(action.actionId).get()));
    assert.deepEqual(finalActions.map((snapshot) => snapshot.data().result.smsAcceptedCount), [13, 13]);
    assert.deepEqual(finalActions.map((snapshot) => snapshot.data().result.smsAcceptedSegmentCount), [13, 13]);
    assert.ok(finalActions.every((snapshot) => snapshot.data().result.smsPendingCount === 0));
    assert.equal(schedules.length, 2);
  } finally {
    await deleteApp(app);
  }
});

test("Firestore processor shares one SMS budget across published, availability, follow-up, and reminder work in one invocation", { skip: !firestoreEmulatorAvailable }, async () => {
  await clearFirestoreEmulator();
  const app = initializeApp({ projectId: firestoreEmulatorProjectId }, `mixed-scheduling-sms-budget-${randomUUID()}`);
  const db = getFirestore(app);
  const fixedNow = new Date();
  const churchId = "church_a";
  const teamId = "team_a";
  const periodId = "2027-01";
  const activationAt = new Date(fixedNow.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const cycleId = schedulingCycleIdFor({ churchId, teamId, periodId });
  const defaultsId = schedulingSettingsIdFor({ churchId });
  const overrideId = schedulingSettingsIdFor({ churchId, teamId });
  const dueAt = new Date(fixedNow.getTime() - 60_000).toISOString();
  const actionIds = {
    published: "mixed_published_schedule_sms",
    availability: schedulingActionIdFor(cycleId, "availability_follow_up"),
    followUp: "mixed_assignment_confirmation_follow_up_sms",
    reminder: "mixed_upcoming_service_reminder_sms",
  };
  const actions = [
    { actionId: actionIds.published, actionType: "published_schedule_assignment_notification",
      cycleId, scheduleId: "schedule_published", periodId },
    { actionId: actionIds.availability, actionType: "availability_follow_up",
      cycleId, relatedFormId: "form_a", periodId },
    { actionId: actionIds.followUp, actionType: "assignment_confirmation_follow_up",
      cycleId, scheduleId: "schedule_follow_up", periodId },
    { actionId: actionIds.reminder, actionType: "upcoming_service_reminder",
      cycleId: "", scheduleId: "schedule_reminder", periodId },
  ].map((action) => ({ ...action, churchId, teamId, state: "pending", enabled: true,
    dueAt, attemptCount: 0, result: null, lastError: null, claimToken: null, claimOwner: null,
    claimExpiresAt: null, nextAttemptAt: null }));
  const invoke = [];
  const contexts = [];
  const reserveFor = (purpose) => async ({ action, smsRunContext }) => {
    assert.ok(smsRunContext);
    if (!contexts.includes(smsRunContext)) contexts.push(smsRunContext);
    const accepted = smsRunContext.smsBudget.reserve(1);
    if (!accepted) return { completed: false, blocked: true, retryAt: new Date(fixedNow.getTime() + 30_000).toISOString() };
    invoke.push({ purpose, actionType: action.actionType, actionId: action.actionId, smsRunContext });
    return { completed: true, acceptedCount: 1, acceptedAssignmentCount: 1,
      recipientCount: 1, assignmentCount: 1, smsAcceptedCount: 1, smsAcceptedSegmentCount: 1,
      smsSegmentCount: 1 };
  };
  try {
    await db.collection("churches").doc(churchId).set({ churchId, status: "active", serviceTimeZone: "UTC" });
    await db.collection("teams").doc(teamId).set({ teamId, churchId, memberIds: [] });
    await db.collection("teamSchedulingAutomationSettings").doc(defaultsId).set({
      settingsId: defaultsId, churchId, scopeType: "church_defaults", revision: 1,
      availabilityAutomationEnabled: true, availabilityAutomationActivatedAt: activationAt,
      availabilityEmailDeliveryEnabled: false, availabilityFollowUpNotificationChannel: "sms",
      availabilityFollowUpNotificationChannelRevision: 1,
      automaticSmsDeliveryEnabled: true, automaticSmsDeliveryActivatedAt: activationAt,
      automaticSmsDeliveryAuthorizedAt: activationAt, automaticSmsDeliveryAuthorizedBy: "admin_a",
      automaticAssignmentConfirmationFollowUpsEnabled: true,
      automaticAssignmentConfirmationFollowUpsActivatedAt: activationAt,
      assignmentConfirmationFollowUpNotificationChannel: "sms",
      assignmentConfirmationFollowUpNotificationChannelRevision: 1,
      automaticUpcomingServiceRemindersEnabled: true,
      automaticUpcomingServiceRemindersActivatedAt: activationAt,
      upcomingServiceReminderNotificationChannel: "sms",
      upcomingServiceReminderNotificationChannelRevision: 1,
    });
    await db.collection("teamSchedulingAutomationSettings").doc(overrideId).set({
      settingsId: overrideId, churchId, teamId, mode: "inherit",
    });
    await db.collection("teamSchedulingCycles").doc(cycleId).set({
      cycleId, churchId, teamId, periodId, periodStart: "2027-01-01", periodEnd: "2027-01-31",
      automationEnabled: true, activationBoundaryAt: activationAt,
      availabilityFormIds: ["form_a"], plannedActionIds: actions.filter((action) => action.cycleId === cycleId)
        .map((action) => action.actionId),
      deadlines: { availabilityResponse: { dueAt: new Date(fixedNow.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString() } },
    });
    for (const action of actions) await db.collection("teamSchedulingActions").doc(action.actionId).set(action);

    const processor = createSchedulingAutomationProcessor({
      firestore: db,
      collections: {
        churches: "churches", teams: "teams", teamSchedules: "teamSchedules",
        teamSchedulingSettings: "teamSchedulingAutomationSettings",
        teamSchedulingAutomationSettings: "teamSchedulingAutomationSettings",
        teamSchedulingCycles: "teamSchedulingCycles", teamSchedulingActions: "teamSchedulingActions",
        teamSchedulingProcessorState: "teamSchedulingProcessorState",
      },
      createAvailabilityRequest: async () => ({ formId: "form_a" }),
      deliverAvailabilitySms: reserveFor("availability"),
      deliverPublishedScheduleNotification: reserveFor("published schedule"),
      deliverAssignmentConfirmationFollowUp: reserveFor("confirmation follow-up"),
      deliverUpcomingServiceReminder: reserveFor("upcoming reminder"),
      createSmsRunContext: () => {
        const smsRunContext = { smsBudget: createScheduleSmsRunBudget({ maxRecipients: 10, maxSegments: 30 }),
          audienceReadCache: new Map() };
        contexts.push(smsRunContext);
        return smsRunContext;
      },
      now: () => new Date(fixedNow),
      processorStateNamespace: `mixed-sms-budget-${randomUUID()}`,
      logger: { info() {}, error() {} },
    });

    const result = await processor.run({ mode: "live", churchId, teamId, periodId, limit: 10 });
    assert.equal(contexts.length, 1, "one processor invocation creates one shared SMS run context");
    assert.equal(result.summary.dueActionsDiscovered, 4, JSON.stringify(result.summary));
    assert.equal(result.summary.claimed, 4, JSON.stringify(result.summary));
    assert.equal(result.summary.completed, 4, JSON.stringify(result.summary));
    assert.deepEqual(new Set(invoke.map((row) => row.purpose)), new Set([
      "published schedule", "availability", "confirmation follow-up", "upcoming reminder",
    ]));
    assert.ok(invoke.every((row) => row.smsRunContext === contexts[0]), "all four work types receive the same context");
    assert.deepEqual(contexts[0].smsBudget.snapshot(), {
      reservedRecipients: 4, reservedSegments: 4, recipientLimit: 10, segmentLimit: 30,
    });
  } finally {
    await deleteApp(app);
  }
});

test("shared intents cover every requested volunteer notification event", () => {
  assert.deepEqual(NOTIFICATION_INTENT_TYPES, [
    "availability_request", "availability_reminder", "assignment_notification",
    "assignment_confirmation", "schedule_change", "replacement_request",
    "schedule_initial_notification", "schedule_assignment_email_notification",
    "assignment_confirmation_follow_up",
    "upcoming_service_reminder",
    "custom_message",
  ]);
  for (const intentType of NOTIFICATION_INTENT_TYPES) {
    assert.equal(createNotificationIntent({
      churchId: "church_a", intentType, sourceType: "team_schedule", sourceId: "schedule_a",
      memberId: "member_a", idempotencyKey: `${intentType}|one`, message: "Preview only", now: "now",
    }).status, "preview");
  }
});

test("schedule message history includes published email status without exposing send credentials", async () => {
  const h = createHarness();
  const scheduleId = h.schedule.scheduleId;
  const actionId = `h_${Buffer.from(`${h.churchId}|published_schedule_assignment_email|${scheduleId}`).toString("hex")}`;
  const defaultsId = schedulingSettingsIdFor({ churchId: h.churchId });
  const overrideId = schedulingSettingsIdFor({ churchId: h.churchId, teamId: h.schedule.teamId });
  h.storeFor("teamSchedulingAutomationSettings").set(defaultsId, {
    availabilityAutomationEnabled: true,
    automaticPublishedScheduleNotificationsEnabled: true,
    automaticPublishedScheduleNotificationsActivatedAt: "2026-01-01T00:00:00.000Z",
    availabilityEmailDeliveryEnabled: true,
  });
  h.storeFor("teamSchedulingAutomationSettings").set(overrideId, {
    automaticPublishedScheduleNotificationsMode: "inherit",
  });
  h.storeFor("teamSchedulingActions").set(actionId, {
    actionId, churchId: h.churchId, scheduleId, state: "pending", enabled: true,
    result: { emailEligibleCount: 1, acceptedCount: 0, pendingCount: 1 },
  });
  h.storeFor("notificationIntents").set("published-email-intent", {
    intentId: "published-email-intent", churchId: h.churchId, teamId: h.schedule.teamId,
    intentType: "schedule_assignment_email_notification", channel: "email", status: "ready",
    sourceType: "team_schedule", sourceId: scheduleId, operationId: actionId,
    memberId: h.member.memberId, recipientId: h.member.memberId, recipientEmail: "private@example.com",
    providerIdempotencyKey: "private-provider-key", occurrenceId: "occ_1", cellKey: "position::0",
    createdAt: "2026-11-30T16:00:00.000Z", updatedAt: "2026-11-30T16:00:00.000Z",
  });

  const response = h.makeResponse();
  await h.handler.listIntents({ params: { churchId: h.churchId }, query: { scheduleId } }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(response.payload.intents.length, 1);
  assert.equal(response.payload.intents[0].intentType, "schedule_assignment_email_notification");
  assert.equal(response.payload.intents[0].channel, "email");
  assert.equal(response.payload.intents[0].previewEligible, false);
  assert.equal(response.payload.intents[0].recipientEmail, undefined);
  assert.equal(response.payload.intents[0].providerIdempotencyKey, undefined);
  const publishedStatus = response.payload.publishedScheduleNotification;
  const { publicationReviewRevision, ...stablePublishedStatus } = publishedStatus;
  assert.equal(publishedStatus.effectiveChannelSource, "church");
  assert.equal(publishedStatus.emailServerGateEnabled, false);
  assert.equal(publishedStatus.emailProviderReady, false);
  assert.equal(publicationReviewRevision.churchId, h.churchId);
  assert.equal(publicationReviewRevision.teamId, h.schedule.teamId);
  assert.equal(publicationReviewRevision.scheduleId, scheduleId);
  assert.equal(publicationReviewRevision.scheduleUpdatedAt, h.schedule.updatedAt);
  assert.equal(publicationReviewRevision.hasExistingAction, true);
  assert.deepEqual(publicationReviewRevision.configuredChannels, { email: true, sms: false });
  assert.deepEqual(publicationReviewRevision.willQueueChannels, { email: false, sms: false });
  assert.deepEqual(stablePublishedStatus, {
    enabled: true,
    channels: { email: true, sms: false },
    effectiveChannel: "email",
    effectiveChannelSource: "church",
    emailServerGateEnabled: false,
    emailProviderReady: false,
    smsAuthorizationEnabled: false,
    smsServerGateEnabled: false,
    smsMessagingReady: true,
    smsMessagingReadinessMessage: "",
    published: true,
    actionState: "pending",
    lastError: "",
    result: { emailEligibleCount: 1, acceptedCount: 0, pendingCount: 1 },
    cancelRequestedAt: "",
    confirmationFollowUps: {
      enabled: false,
      eligibleAfterDays: 3,
      unansweredRecipientCount: 0,
      unansweredAssignmentCount: 0,
      queuedRecipientCount: 0,
      queuedAssignmentCount: 0,
      acceptedRecipientCount: 0,
      acceptedAssignmentCount: 0,
      suppressedRecipientCount: 0,
      suppressedAssignmentCount: 0,
      reviewRecipientCount: 0,
      reviewAssignmentCount: 0,
    },
  });
});

test("schedule communication coverage uses current assignment generation and only provider acceptance", async () => {
  const h = createHarness();
  const hash = (value) => `h_${Buffer.from(String(value)).toString("hex")}`;
  const scheduleId = h.schedule.scheduleId;
  const createdAt = "2026-12-01T12:00:00.000Z";
  const currentGeneration = hash(JSON.stringify([h.member.memberId, createdAt]));
  const priorGeneration = hash(JSON.stringify([h.member.memberId, "2026-11-01T12:00:00.000Z"]));
  h.schedule.assignments = { occ_1: {
    "position::0": { primaryMemberId: h.member.memberId },
    "position::1": { primaryMemberId: "member_b" },
    "position::2": { primaryMemberId: "member_c" },
  } };
  h.schedule.primaryAssignmentCreatedAt = { occ_1: {
    "position::0": createdAt,
    "position::1": createdAt,
    "position::2": createdAt,
  } };
  h.storeFor("teamSchedules").set(scheduleId, h.schedule);
  const ledger = h.storeFor("notificationDeliveries");
  ledger.set("prior-generation", {
    churchId: h.churchId, subject: scheduleId, event: "schedule.assigned",
    occurrence: `occ_1#position::0#${priorGeneration}`, status: "sent",
    assignmentGeneration: priorGeneration, recipientId: h.member.memberId,
    acceptedMembers: [h.member.memberId], acceptedChannels: ["email"],
  });
  ledger.set("current-generation", {
    churchId: h.churchId, subject: scheduleId, event: "schedule.assigned",
    occurrence: `occ_1#position::0#${currentGeneration}`, status: "sent",
    assignmentGeneration: currentGeneration, recipientId: h.member.memberId,
    acceptedMembers: [h.member.memberId], acceptedChannels: ["email"],
    acceptedReceipts: [{ memberId: h.member.memberId, channel: "email", providerMessageId: "mail-1",
      acceptedAt: "2026-12-02T12:00:00.000Z" }],
  });
  ledger.set("current-failure", {
    churchId: h.churchId, subject: scheduleId, event: "schedule.assigned",
    occurrence: `occ_1#position::1#${hash(JSON.stringify(["member_b", createdAt]))}`,
    assignmentGeneration: hash(JSON.stringify(["member_b", createdAt])),
    status: "failed", recipientId: "member_b", memberId: "member_b",
  });
  ledger.set("other-schedule", {
    churchId: h.churchId, subject: "different-schedule", event: "schedule.assigned",
    occurrence: `occ_1#position::2#${hash(JSON.stringify(["member_c", createdAt]))}`,
    status: "sent", recipientId: "member_c", acceptedMembers: ["member_c"], acceptedChannels: ["sms"],
  });

  const response = h.makeResponse();
  await h.handler.listIntents({ params: { churchId: h.churchId }, query: { scheduleId, includeCoverage: "true" } }, response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.payload.scheduleCoverage, {
    complete: true,
    issuesComplete: true,
    rows: [
      { memberId: h.member.memberId, occurrenceId: "occ_1", cellKey: "position::0", assignmentCreatedAt: createdAt,
        coverageState: "covered", acceptedChannels: ["email"], acceptedAt: "2026-12-02T12:00:00.000Z", deliveryStates: [], communicationIssues: [] },
      { memberId: "member_b", occurrenceId: "occ_1", cellKey: "position::1", assignmentCreatedAt: createdAt,
        coverageState: "failed", acceptedChannels: [], acceptedAt: "", deliveryStates: ["failed"], communicationIssues: [] },
      { memberId: "member_c", occurrenceId: "occ_1", cellKey: "position::2", assignmentCreatedAt: createdAt,
        coverageState: "not_contacted", acceptedChannels: [], acceptedAt: "", deliveryStates: [], communicationIssues: [] },
    ],
  });
  assert.deepEqual(h.queryCalls.filter(({ collection }) => collection === "notificationDeliveries").map(({ limit }) => limit), [1001]);
  assert.deepEqual(h.queryCalls.filter(({ collection, limit }) => collection === "notificationIntents" && limit === 1001).map(({ limit }) => limit), [1001]);
});

test("schedule coverage never attributes a grouped provider receipt to another recipient", async () => {
  const h = createHarness();
  const scheduleId = h.schedule.scheduleId;
  const createdAt = "2026-12-01T12:00:00.000Z";
  const generation = `h_${Buffer.from(JSON.stringify([h.member.memberId, createdAt])).toString("hex")}`;
  h.schedule.assignments = { occ_1: { "position::0": h.member.memberId } };
  h.schedule.primaryAssignmentCreatedAt = { occ_1: { "position::0": createdAt } };
  h.storeFor("teamSchedules").set(scheduleId, h.schedule);
  h.storeFor("notificationDeliveries").set("receipt-for-another-member", {
    churchId: h.churchId, subject: scheduleId, event: "schedule.assigned",
    occurrence: `occ_1#position::0#${generation}`, assignmentGeneration: generation,
    status: "sent", recipientId: h.member.memberId, acceptedMembers: [h.member.memberId, "member_b"],
    acceptedReceipts: [{ memberId: "member_b", channel: "email", providerMessageId: "mail-b",
      acceptedAt: "2026-12-02T12:00:00.000Z" }],
  });

  const response = h.makeResponse();
  await h.handler.listIntents({ params: { churchId: h.churchId }, query: { scheduleId, includeCoverage: "true" } }, response);

  assert.equal(response.statusCode, 200, response.payload?.errorMessage);
  const row = response.payload.scheduleCoverage.rows[0];
  assert.deepEqual(row.acceptedChannels, []);
  assert.equal(row.coverageState, "unknown", "ambiguous grouped evidence must stay unknown");
});

test("schedule coverage stops after 400 current assignments without querying delivery history", async () => {
  const h = createHarness();
  const scheduleId = h.schedule.scheduleId;
  h.schedule.assignments = { occ_1: Object.fromEntries(Array.from({ length: 401 }, (_, index) =>
    [`position-${index}::0`, h.member.memberId])) };
  h.storeFor("teamSchedules").set(scheduleId, h.schedule);

  const response = h.makeResponse();
  await h.handler.listIntents({ params: { churchId: h.churchId }, query: { scheduleId, includeCoverage: "true" } }, response);

  assert.equal(response.statusCode, 200, response.payload?.errorMessage);
  assert.equal(response.payload.scheduleCoverage.complete, false);
  assert.equal(response.payload.scheduleCoverage.reason, "too_many_assignments");
  assert.equal(response.payload.scheduleCoverage.rows.length, 0);
  assert.equal(h.queryCalls.some(({ collection }) => collection === "notificationDeliveries"), false);
});

test("schedule coverage reports incomplete when delivery history exceeds its read bound", async () => {
  const h = createHarness();
  const scheduleId = h.schedule.scheduleId;
  h.schedule.assignments = { occ_1: { "position::0": h.member.memberId } };
  h.storeFor("teamSchedules").set(scheduleId, h.schedule);
  const ledger = h.storeFor("notificationDeliveries");
  for (let index = 0; index < 1001; index += 1) {
    ledger.set(`old-delivery-${index}`, {
      churchId: h.churchId, subject: scheduleId, event: "schedule.assigned",
      occurrence: `old-occurrence-${index}#position::0`, status: "sent", recipientId: "old-member",
    });
  }

  const response = h.makeResponse();
  await h.handler.listIntents({ params: { churchId: h.churchId }, query: { scheduleId, includeCoverage: "true" } }, response);

  assert.equal(response.statusCode, 200, response.payload?.errorMessage);
  assert.equal(response.payload.scheduleCoverage.complete, false);
  assert.equal(response.payload.scheduleCoverage.reason, "too_many_delivery_records");
  assert.equal(response.payload.scheduleCoverage.rows[0].coverageState, "unknown");
  assert.deepEqual(h.queryCalls.filter(({ collection }) => collection === "notificationDeliveries").map(({ limit }) => limit), [1001]);
});

test("schedule coverage reconciles definitive failures by recipient, generation, purpose and channel", async () => {
  const h = createHarness();
  const scheduleId = h.schedule.scheduleId;
  const createdAt = "2026-12-01T12:00:00.000Z";
  const priorCreatedAt = "2026-11-01T12:00:00.000Z";
  const hash = (value) => `h_${Buffer.from(String(value)).toString("hex")}`;
  const rows = [
    ["intent-retry", "retry-member"],
    ["receipt-retry", "receipt-member"],
    ["sms-does-not-clear-email", "channel-member"],
    ["obsolete-generation", "generation-member"],
    ["uncertain", "uncertain-member"],
    ["callback-retry", "callback-member"],
  ];
  const assignments = Object.fromEntries(rows.map(([cellKey, memberId]) => [cellKey, memberId]));
  const assignmentTimes = Object.fromEntries(rows.map(([cellKey]) => [cellKey, createdAt]));
  h.schedule.assignments = { occ_1: assignments };
  h.schedule.primaryAssignmentCreatedAt = { occ_1: assignmentTimes };
  h.storeFor("teamSchedules").set(scheduleId, h.schedule);
  const generationFor = (memberId, assignmentCreatedAt = createdAt) => hash(JSON.stringify([memberId, assignmentCreatedAt]));
  const addLedger = (id, cellKey, memberId, channel, status, timestamp, extra = {}) => {
    const assignmentGeneration = generationFor(memberId);
    h.storeFor("notificationDeliveries").set(id, {
      churchId: h.churchId, subject: scheduleId, event: "schedule.assigned",
      occurrence: `occ_1#${cellKey}#${assignmentGeneration}`, occurrenceId: "occ_1", cellKey,
      assignmentGeneration, assignmentCreatedAt: createdAt, recipientId: memberId,
      channel, purpose: channel === "email" ? "schedule_assignment_email_notification" : "schedule_initial_notification",
      status, updatedAt: timestamp, ...extra,
    });
  };
  const addIntent = (id, cellKey, memberId, channel, status, timestamp, extra = {}) => {
    const assignmentGeneration = generationFor(memberId);
    h.storeFor("notificationIntents").set(id, {
      intentId: id, churchId: h.churchId, teamId: h.schedule.teamId, sourceType: "team_schedule", sourceId: scheduleId,
      intentType: channel === "email" ? "schedule_assignment_email_notification" : "schedule_initial_notification",
      channel, status, memberId, recipientId: memberId, occurrenceId: "occ_1", cellKey,
      assignmentGeneration, assignmentCreatedAt: createdAt, createdAt: timestamp, updatedAt: timestamp,
      ...extra,
    });
  };

  addLedger("email-intent-failure", "intent-retry", "retry-member", "email", "failed", "2026-12-02T12:00:00.000Z");
  addIntent("email-intent-success", "intent-retry", "retry-member", "email", "sent", "2026-12-03T12:00:00.000Z",
    { providerMessageId: "email-retry-accepted" });

  addLedger("email-receipt-failure", "receipt-retry", "receipt-member", "email", "failed", "2026-12-02T12:00:00.000Z");
  addLedger("email-receipt-success", "receipt-retry", "receipt-member", "email", "sent", "2026-12-04T12:00:00.000Z", {
    acceptedMembers: ["receipt-member"], acceptedChannels: ["email"],
    acceptedReceipts: [{ memberId: "receipt-member", channel: "email", purpose: "schedule_assignment_email_notification",
      event: "schedule.assigned", providerMessageId: "email-ledger-accepted", acceptedAt: "2026-12-04T12:00:00.000Z" }],
  });

  addLedger("email-channel-failure", "sms-does-not-clear-email", "channel-member", "email", "failed", "2026-12-02T12:00:00.000Z");
  addLedger("sms-channel-success", "sms-does-not-clear-email", "channel-member", "sms", "sent", "2026-12-04T12:00:00.000Z", {
    acceptedMembers: ["channel-member"], acceptedChannels: ["sms"],
    acceptedReceipts: [{ memberId: "channel-member", channel: "sms", purpose: "schedule_initial_notification",
      event: "schedule.assigned", attemptId: "sms-channel-attempt", providerMessageId: "sms-channel-accepted",
      acceptedAt: "2026-12-04T12:00:00.000Z" }],
  });

  const obsoleteGeneration = generationFor("generation-member", priorCreatedAt);
  h.storeFor("notificationDeliveries").set("obsolete-failure", {
    churchId: h.churchId, subject: scheduleId, event: "schedule.assigned",
    occurrence: `occ_1#obsolete-generation#${obsoleteGeneration}`, occurrenceId: "occ_1", cellKey: "obsolete-generation",
    assignmentGeneration: obsoleteGeneration, assignmentCreatedAt: priorCreatedAt, recipientId: "generation-member",
    channel: "email", purpose: "schedule_assignment_email_notification", status: "failed",
    updatedAt: "2026-12-02T12:00:00.000Z",
  });

  addIntent("uncertain-failure", "uncertain", "uncertain-member", "email", "unknown", "2026-12-02T12:00:00.000Z");
  addIntent("uncertain-later-acceptance", "uncertain", "uncertain-member", "email", "sent", "2026-12-04T12:00:00.000Z",
    { providerMessageId: "email-after-uncertain" });

  addIntent("sms-old-delivery-failure", "callback-retry", "callback-member", "sms", "failed", "2026-12-02T12:00:00.000Z",
    { attemptId: "sms-old-attempt" });
  addIntent("sms-callback-retry", "callback-retry", "callback-member", "sms", "sent", "2026-12-04T12:00:00.000Z",
    { attemptId: "sms-retry-attempt", providerMessageId: "sms-retry-accepted" });
  h.storeFor("smsDeliveryAttempts").set("sms-old-attempt", {
    attemptId: "sms-old-attempt", churchId: h.churchId, notificationIntentId: "sms-old-delivery-failure",
    status: "undelivered", outcome: "failed", updatedAt: "2026-12-02T12:00:00.000Z",
  });
  h.storeFor("smsDeliveryAttempts").set("sms-retry-attempt", {
    attemptId: "sms-retry-attempt", churchId: h.churchId, notificationIntentId: "sms-callback-retry",
    status: "delivered", outcome: "confirmed", updatedAt: "2026-12-04T12:00:00.000Z",
  });

  const response = h.makeResponse();
  await h.handler.listIntents({ params: { churchId: h.churchId }, query: { scheduleId, includeCoverage: "true" } }, response);

  assert.equal(response.statusCode, 200, response.payload?.errorMessage);
  const rowsByCell = new Map(response.payload.scheduleCoverage.rows.map((row) => [row.cellKey, row]));
  assert.deepEqual(rowsByCell.get("intent-retry").communicationIssues, [], "a later accepted email retry clears its ledger failure");
  assert.deepEqual(rowsByCell.get("receipt-retry").communicationIssues, [], "an accepted same-channel receipt clears its ledger failure");
  assert.deepEqual(rowsByCell.get("sms-does-not-clear-email").communicationIssues.map(({ category, channel }) => ({ category, channel })), [
    { category: "failed", channel: "email" },
  ], "accepted SMS does not clear an email failure");
  assert.deepEqual(rowsByCell.get("obsolete-generation").communicationIssues, [], "an obsolete holder generation is not a current issue");
  assert.deepEqual(rowsByCell.get("uncertain").communicationIssues.map(({ category, channel }) => ({ category, channel })), [
    { category: "needs_review", channel: "email" },
  ], "another accepted message does not clear an uncertain outcome");
  assert.deepEqual(rowsByCell.get("callback-retry").communicationIssues, [], "a later confirmed SMS delivery callback clears a definitive delivery failure");
});

test("schedule attention groups current issues by channel and keeps unresolved review evidence", async () => {
  const h = createHarness();
  const scheduleId = h.schedule.scheduleId;
  const createdAt = "2026-12-01T12:00:00.000Z";
  const generation = `h_${Buffer.from(JSON.stringify([h.member.memberId, createdAt])).toString("hex")}`;
  h.schedule.assignments = { occ_1: { "position::0": h.member.memberId } };
  h.schedule.primaryAssignmentCreatedAt = { occ_1: { "position::0": createdAt } };
  h.storeFor("teamSchedules").set(scheduleId, h.schedule);
  h.storeFor("notificationDeliveries").set("accepted-email", {
    churchId: h.churchId, subject: scheduleId, event: "schedule.assigned",
    occurrence: `occ_1#position::0#${generation}`, assignmentGeneration: generation,
    recipientId: h.member.memberId, acceptedMembers: [h.member.memberId], acceptedChannels: ["email"],
    acceptedReceipts: [{ memberId: h.member.memberId, channel: "email", providerMessageId: "mail-accepted",
      acceptedAt: "2026-12-02T12:00:00.000Z" }],
  });
  const seedIntent = (intentId, channel, status, updatedAt, attemptId = "") => h.storeFor("notificationIntents").set(intentId, {
    intentId, churchId: h.churchId, intentType: "assignment_confirmation_follow_up", channel, status,
    sourceType: "team_schedule", sourceId: scheduleId, sourceVersion: "", memberId: h.member.memberId,
    occurrenceId: "occ_1", cellKey: "position::0", assignmentGeneration: generation,
    assignmentCreatedAt: createdAt, updatedAt, createdAt: updatedAt, ...(attemptId ? { attemptId } : {}),
  });
  seedIntent("sms-undelivered", "sms", "sent", "2026-12-05T12:00:00.000Z", "attempt-undelivered");
  seedIntent("email-retry-failed", "email", "retryable_failure", "2026-12-03T12:00:00.000Z");
  seedIntent("email-retry-accepted", "email", "sent", "2026-12-04T12:00:00.000Z");
  seedIntent("email-needs-review", "email", "unknown", "2026-12-04T12:30:00.000Z");
  h.storeFor("smsDeliveryAttempts").set("attempt-undelivered", {
    attemptId: "attempt-undelivered", churchId: h.churchId, notificationIntentId: "sms-undelivered",
    status: "failed", outcome: "failed", updatedAt: "2026-12-05T12:00:00.000Z",
    createdAt: "2026-12-05T12:00:00.000Z",
  });
  const response = h.makeResponse();
  await h.handler.listIntents({ params: { churchId: h.churchId }, query: { scheduleId, includeCoverage: "true" } }, response);

  assert.equal(response.statusCode, 200, response.payload?.errorMessage);
  const row = response.payload.scheduleCoverage.rows[0];
  assert.deepEqual(row.acceptedChannels, ["email"]);
  assert.deepEqual(row.communicationIssues.map(({ category, channel, intentType }) => ({ category, channel, intentType })), [
    { category: "delivery_failed", channel: "sms", intentType: "assignment_confirmation_follow_up" },
    { category: "needs_review", channel: "email", intentType: "assignment_confirmation_follow_up" },
  ]);
});

test("schedule attention remains incomplete when SMS attempt history exceeds its bound", async () => {
  const h = createHarness();
  const scheduleId = h.schedule.scheduleId;
  const createdAt = "2026-12-01T12:00:00.000Z";
  h.schedule.assignments = { occ_1: { "position::0": h.member.memberId } };
  h.schedule.primaryAssignmentCreatedAt = { occ_1: { "position::0": createdAt } };
  h.storeFor("teamSchedules").set(scheduleId, h.schedule);
  h.storeFor("notificationIntents").set("many-attempts", {
    intentId: "many-attempts", churchId: h.churchId, intentType: "assignment_notification", channel: "sms",
    status: "unknown", sourceType: "team_schedule", sourceId: scheduleId, memberId: h.member.memberId,
    occurrenceId: "occ_1", cellKey: "position::0", attemptId: "attempt-300",
    updatedAt: "2026-12-03T12:00:00.000Z", createdAt: "2026-12-03T12:00:00.000Z",
  });
  for (let index = 0; index < 301; index += 1) {
    h.storeFor("smsDeliveryAttempts").set(`attempt-${index}`, {
      churchId: h.churchId, notificationIntentId: "many-attempts", status: "unknown",
      createdAt: `2026-12-${String(1 + (index % 5)).padStart(2, "0")}T12:00:00.000Z`,
    });
  }
  const response = h.makeResponse();
  await h.handler.listIntents({ params: { churchId: h.churchId }, query: { scheduleId, includeCoverage: "true" } }, response);
  assert.equal(response.statusCode, 200, response.payload?.errorMessage);
  assert.equal(response.payload.scheduleCoverage.issuesComplete, false);
  assert.equal(response.payload.scheduleCoverage.issuesReason, "too_many_history_records");
});

test("schedule history can narrowly page replacement invitations for Needs Attention", async () => {
  const h = createHarness();
  h.storeFor("notificationIntents").set("replacement-history", {
    intentId: "replacement-history", churchId: h.churchId,
    intentType: "replacement_request", channel: "sms", status: "unknown",
    sourceType: "team_schedule", sourceId: h.schedule.scheduleId,
    memberId: "candidate", originalMemberId: h.member.memberId,
    occurrenceId: "occ_1", cellKey: "position::0", createdAt: "2026-11-30T16:00:00.000Z",
  });
  h.storeFor("notificationIntents").set("other-message", {
    intentId: "other-message", churchId: h.churchId,
    intentType: "assignment_notification", channel: "sms", status: "sent",
    sourceType: "team_schedule", sourceId: h.schedule.scheduleId,
    memberId: h.member.memberId, occurrenceId: "occ_1", cellKey: "position::0",
    createdAt: "2026-11-30T17:00:00.000Z",
  });
  const response = h.makeResponse();
  await h.handler.listIntents({
    params: { churchId: h.churchId },
    query: { scheduleId: h.schedule.scheduleId, intentType: "replacement_request", limit: "100" },
  }, response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.payload.intents.map((intent) => intent.intentId), ["replacement-history"]);
  assert.equal(response.payload.intents[0].status, "unknown");

  h.queryCalls.length = 0;
  const scheduleHistory = h.makeResponse();
  await h.handler.listIntents({ params: { churchId: h.churchId }, query: { scheduleId: h.schedule.scheduleId, limit: "10" } }, scheduleHistory);
  assert.equal(scheduleHistory.statusCode, 200);
  assert.equal(scheduleHistory.payload.scheduleCoverage, undefined);
  assert.equal(h.queryCalls.some(({ collection }) => collection === "notificationDeliveries"), false);

  const memberHistory = h.makeResponse();
  await h.handler.listIntents({
    params: { churchId: h.churchId },
    query: { scheduleId: h.schedule.scheduleId, memberId: h.member.memberId, limit: "100" },
  }, memberHistory);
  assert.equal(memberHistory.statusCode, 200);
  assert.deepEqual(memberHistory.payload.intents.map((intent) => intent.intentId), ["other-message"]);
  assert.equal(memberHistory.payload.scheduleCoverage, undefined);
  assert.equal(memberHistory.payload.publishedScheduleNotification, undefined);

  const invalidMemberHistory = h.makeResponse();
  await h.handler.listIntents({
    params: { churchId: h.churchId }, query: { memberId: h.member.memberId },
  }, invalidMemberHistory);
  assert.equal(invalidMemberHistory.statusCode, 400);

  const invalid = h.makeResponse();
  await h.handler.listIntents({
    params: { churchId: h.churchId },
    query: { intentType: "assignment_notification" },
  }, invalid);
  assert.equal(invalid.statusCode, 400);
});

test("notification intent creation retains the original declining assignment holder", () => {
  const intent = createNotificationIntent({
    churchId: "church_a", intentType: "replacement_request", sourceType: "team_schedule",
    sourceId: "schedule_a", memberId: "replacement_member", originalMemberId: "declining_member",
    idempotencyKey: "replacement|one", message: "Preview only", now: "now",
  });
  assert.equal(intent.originalMemberId, "declining_member");
});

test("replacement invitations are manually prepared, specific, and limited to one candidate per vacancy", async () => {
  const h = createHarness();
  seedReplacementVacancy(h);
  const invoke = async (memberId) => {
    const res = h.handler.prepareReplacementInvitation
      ? { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } }
      : null;
    await h.handler.prepareReplacementInvitation({
      params: { churchId: h.churchId },
      body: { scheduleId: h.schedule.scheduleId, occurrenceId: "occ_1", cellKey: "position::0", memberId },
    }, res);
    return res;
  };
  const first = await invoke(h.member.memberId);
  assert.equal(first.statusCode, 200, first.payload?.errorMessage);
  assert.match(first.payload.intent.message, /Worship for Sunday service on /);
  assert.match(first.payload.intent.message, /Replacement invitation/i);
  assert.match(first.payload.intent.message, /Review & Respond: https:\/\/www\.worshipsync\.net\/schedule-response\//i);
  assert.match(first.payload.intent.message, /This is an invitation, not an assignment/i);
  assert.match(first.payload.intent.message, /Reply STOP to opt out/i);
  assert.equal(h.providerCalls, 0);
  const other = await invoke("member_b");
  assert.equal(other.statusCode, 409);
  const closed = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
  await h.handler.resolveReplacementInvitation({
    params: { churchId: h.churchId, intentId: first.payload.intent.intentId },
    body: {},
  }, closed);
  assert.equal(closed.statusCode, 200);
  const nextCandidate = await invoke("member_b");
  assert.equal(nextCandidate.statusCode, 200, nextCandidate.payload?.errorMessage);
  assert.equal(h.schedule.assignments.occ_1, undefined, "preparing an invite never assigns the candidate");
  assert.equal(h.providerCalls, 0);
});

test("declined assignments retain their holder, reject self-invites, and recheck vacancy and candidate state at send", async () => {
  const prepare = async (h, memberId) => {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
    await h.handler.prepareReplacementInvitation({ params: { churchId: h.churchId }, body: { scheduleId: h.schedule.scheduleId, occurrenceId: "occ_1", cellKey: "position::0", memberId } }, res);
    return res;
  };
  const declinedSchedule = (h) => seedReplacementVacancy(h);

  const h = createHarness();
  declinedSchedule(h);
  const selfInvite = await prepare(h, "member_c");
  assert.equal(selfInvite.statusCode, 409);
  const invitation = await prepare(h, "member_b");
  assert.equal(invitation.statusCode, 200, invitation.payload?.errorMessage);
  const saved = h.storeFor("notificationIntents").get(invitation.payload.intent.intentId);
  assert.equal(saved.originalMemberId, "member_c");
  const sent = await h.send(saved.intentId);
  assert.equal(sent.statusCode, 200, JSON.stringify(sent.payload));
  assert.equal(h.providerCalls, 1);

  for (const changedSchedule of [
    (current, candidateId) => ({ ...current, assignments: { occ_1: { "position::0": { primaryMemberId: candidateId } } } }),
    (current) => ({ ...current, responses: { occ_1: { "position::0": { memberId: current.assignments.occ_1["position::0"].primaryMemberId, response: "accepted" } } } }),
  ]) {
    const changed = createHarness();
    declinedSchedule(changed);
    const draft = await prepare(changed, "member_b");
    assert.equal(draft.statusCode, 200);
    const source = changed.storeFor("teamSchedules").get(changed.schedule.scheduleId);
    changed.storeFor("teamSchedules").set(changed.schedule.scheduleId, changedSchedule(source, "member_b"));
    const result = await changed.send(draft.payload.intent.intentId);
    assert.equal(result.statusCode, 409);
    assert.equal(changed.providerCalls, 0);
  }

  const unavailable = createHarness();
  declinedSchedule(unavailable);
  const draft = await prepare(unavailable, "member_b");
  assert.equal(draft.statusCode, 200);
  unavailable.storeFor("teamRosterMembers").set("member_b", { ...unavailable.storeFor("teamRosterMembers").get("member_b"), serviceAvailability: { occ_1: "unavailable" } });
  assert.equal((await unavailable.send(draft.payload.intent.intentId)).statusCode, 409);
  assert.equal(unavailable.providerCalls, 0);
});

test("replacement SMS safe retry preserves its reviewed body, credential, and original expiry", async () => {
  const providerPayloads = [];
  let rejectFirstAttempt = true;
  const h = createHarness({ providerSend: async (payload) => {
    providerPayloads.push(payload);
    if (rejectFirstAttempt) {
      rejectFirstAttempt = false;
      throw Object.assign(new Error("Twilio definitively rejected the request."), { definitiveRejection: true, code: "21614" });
    }
    return { providerMessageId: "SM_replacement_safe_retry", status: "accepted" };
  } });
  seedReplacementVacancy(h);
  const prepared = h.makeResponse();
  await h.handler.prepareReplacementInvitation({ params: { churchId: h.churchId }, body: {
    scheduleId: h.schedule.scheduleId, occurrenceId: "occ_1", cellKey: "position::0", memberId: "member_b", channel: "sms",
  } }, prepared);
  assert.equal(prepared.statusCode, 200, JSON.stringify(prepared.payload));
  const intentId = prepared.payload.intent.intentId;
  assert.equal((await h.send(intentId)).statusCode, 502);
  assert.equal(providerPayloads.length, 1);
  const firstSaved = await h.getDoc("notificationIntents", intentId);
  const firstAttemptId = firstSaved.attemptId;
  const expiresAt = firstSaved.expiresAt;
  const dispatchAuthorizationAt = firstSaved.dispatchAuthorizationAt;
  assert.equal(firstSaved.status, "failed");
  assert.ok(expiresAt);

  const freshPreview = h.makeResponse();
  await h.handler.getIntentPreview({ params: { churchId: h.churchId, intentId } }, freshPreview);
  assert.equal(freshPreview.statusCode, 200, JSON.stringify(freshPreview.payload));
  const retried = await h.send(intentId);
  assert.equal(retried.statusCode, 200, JSON.stringify(retried.payload));
  assert.equal(providerPayloads.length, 2);
  assert.equal(providerPayloads[1].to, providerPayloads[0].to);
  assert.equal(providerPayloads[1].body, providerPayloads[0].body,
    "the same reviewed response credential and SMS content are used on the safe retry");
  const secondSaved = await h.getDoc("notificationIntents", intentId);
  assert.equal(secondSaved.expiresAt, expiresAt);
  assert.equal(secondSaved.dispatchAuthorizationAt, dispatchAuthorizationAt);
  assert.notEqual(secondSaved.attemptId, firstAttemptId, "each provider call keeps its own durable attempt identity");
  assert.equal((await h.getDoc("smsDeliveryAttempts", firstAttemptId)).outcome, "failed");
  assert.equal((await h.getDoc("smsDeliveryAttempts", secondSaved.attemptId)).providerMessageId, "SM_replacement_safe_retry");

  const uncertain = createHarness({ providerSend: async () => { throw new Error("Provider timed out after receiving the request."); } });
  seedReplacementVacancy(uncertain);
  const uncertainPrepared = uncertain.makeResponse();
  await uncertain.handler.prepareReplacementInvitation({ params: { churchId: uncertain.churchId }, body: {
    scheduleId: uncertain.schedule.scheduleId, occurrenceId: "occ_1", cellKey: "position::0", memberId: "member_b", channel: "sms",
  } }, uncertainPrepared);
  const uncertainIntentId = uncertainPrepared.payload.intent.intentId;
  assert.equal((await uncertain.send(uncertainIntentId)).statusCode, 202);
  assert.equal((await uncertain.getDoc("notificationIntents", uncertainIntentId)).replacementState, "delivery_review_required");
  assert.equal((await uncertain.send(uncertainIntentId)).statusCode, 409);
  assert.equal(uncertain.providerCalls, 1, "uncertain SMS acceptance is never automatically retried");
});

test("replacement SMS dispatch rechecks church-specific consent, phone, and messaging identity", async () => {
  const mutations = [
    ["missing consent", (h) => h.storeFor("smsConsents").delete(smsConsentIdForChurchPhone(h.churchId, h.phoneNumber))],
    ["opted-out consent", (h) => { h.storeFor("smsConsents").get(smsConsentIdForChurchPhone(h.churchId, h.phoneNumber)).status = "opted_out"; }],
    ["changed phone", (h) => { h.storeFor("teamRosterMembers").set("member_b", {
      ...h.storeFor("teamRosterMembers").get("member_b"), phoneNumber: "+14155550987",
    }); }],
    ["consent at another church only", (h) => {
      h.storeFor("smsConsents").delete(smsConsentIdForChurchPhone(h.churchId, h.phoneNumber));
      const consentId = smsConsentIdForChurchPhone("church_b", h.phoneNumber);
      h.storeFor("smsConsents").set(consentId, { consentId, churchId: "church_b", phoneNumber: h.phoneNumber, status: "opted_in" });
    }],
    ["foreign church configuration", (h) => { h.storeFor("churchMessagingConfigs").set(h.churchId, {
      ...h.storeFor("churchMessagingConfigs").get(h.churchId), churchId: "church_b",
    }); }],
  ];
  for (const [label, mutate] of mutations) {
    const h = createHarness();
    seedReplacementVacancy(h);
    const prepared = h.makeResponse();
    await h.handler.prepareReplacementInvitation({ params: { churchId: h.churchId }, body: {
      scheduleId: h.schedule.scheduleId, occurrenceId: "occ_1", cellKey: "position::0", memberId: "member_b", channel: "sms",
    } }, prepared);
    assert.equal(prepared.statusCode, 200, `${label}: ${prepared.payload?.errorMessage || "preparation"}`);
    mutate(h);
    const result = await h.send(prepared.payload.intent.intentId);
    assert.ok(result.statusCode >= 400, `${label} must block the provider call`);
    assert.equal(h.providerCalls, 0, `${label} must not reach Twilio`);
    assert.notEqual((await h.getDoc("notificationIntents", prepared.payload.intent.intentId)).status, "sent");
  }
});

test("replacement SMS dispatch rechecks eligibility and permission after the attempt checkpoint", async () => {
  const mutations = [
    ["church-specific consent removal", (h) => {
      h.storeFor("smsConsents").delete(smsConsentIdForChurchPhone(h.churchId, h.phoneNumber));
    }],
    ["opt-out", (h) => {
      h.storeFor("smsConsents").get(smsConsentIdForChurchPhone(h.churchId, h.phoneNumber)).status = "opted_out";
    }],
    ["phone change", (h) => {
      h.storeFor("teamRosterMembers").set("member_b", {
        ...h.storeFor("teamRosterMembers").get("member_b"), phoneNumber: "+14155550987",
      });
    }],
    ["church SMS disablement", (h) => {
      h.storeFor("churchMessagingConfigs").set(h.churchId, {
        ...h.storeFor("churchMessagingConfigs").get(h.churchId), manualSmsEnabled: false,
      });
    }],
    ["candidate unavailability", (h) => {
      h.storeFor("teamRosterMembers").set("member_b", {
        ...h.storeFor("teamRosterMembers").get("member_b"), serviceAvailability: { occ_1: "unavailable" },
      });
    }],
  ];

  for (const [label, mutate] of mutations) {
    let h;
    let changed = false;
    h = createHarness({ beforeSetDoc: async (collection, _id, data) => {
      if (!changed && collection === "smsDeliveryAttempts" && data.phoneNumberSnapshot) {
        changed = true;
        mutate(h);
      }
    } });
    seedReplacementVacancy(h);
    const prepared = h.makeResponse();
    await h.handler.prepareReplacementInvitation({ params: { churchId: h.churchId }, body: {
      scheduleId: h.schedule.scheduleId, occurrenceId: "occ_1", cellKey: "position::0", memberId: "member_b", channel: "sms",
    } }, prepared);
    assert.equal(prepared.statusCode, 200, `${label}: ${prepared.payload?.errorMessage}`);
    const result = await h.send(prepared.payload.intent.intentId);
    assert.equal(changed, true, `${label} is changed after the first dispatch validation`);
    assert.ok(result.statusCode >= 400, `${label} must fail the final dispatch authorization`);
    assert.equal(h.providerCalls, 0, `${label} must not reach the provider`);
  }

  let authorized = true;
  let revokeAtCheckpoint = false;
  let changedPermission = false;
  let permissionHarness;
  permissionHarness = createHarness({
    requireTeamsEdit: async () => {
      if (!authorized) throw Object.assign(new Error("Teams edit access required."), { statusCode: 403 });
      return { user: { uid: "admin_a" } };
    },
    beforeSetDoc: async (collection, _id, data) => {
      if (!revokeAtCheckpoint && collection === "smsDeliveryAttempts" && data.phoneNumberSnapshot) {
        revokeAtCheckpoint = true;
        authorized = false;
      }
    },
  });
  seedReplacementVacancy(permissionHarness);
  const permissionPrepared = permissionHarness.makeResponse();
  await permissionHarness.handler.prepareReplacementInvitation({ params: { churchId: permissionHarness.churchId }, body: {
    scheduleId: permissionHarness.schedule.scheduleId, occurrenceId: "occ_1", cellKey: "position::0", memberId: "member_b", channel: "sms",
  } }, permissionPrepared);
  const permissionResult = await permissionHarness.send(permissionPrepared.payload.intent.intentId);
  changedPermission = revokeAtCheckpoint;
  assert.equal(changedPermission, true, "operator access is withdrawn after the earlier permission check");
  assert.equal(permissionResult.statusCode, 403);
  assert.equal(permissionHarness.providerCalls, 0, "revoked operator access must not reach the provider");

  let releaseClaimAtAuthorization = false;
  let claimHarness;
  claimHarness = createHarness({
    authorizeSchedule: async ({ churchId, schedule }) => {
      if (releaseClaimAtAuthorization) {
        releaseClaimAtAuthorization = false;
        const intent = [...claimHarness.storeFor("notificationIntents").values()]
          .find((row) => row.intentType === "replacement_request" && row.status === "sending");
        const claim = claimHarness.storeFor("notificationBatches").get(intent.vacancyClaimId);
        claimHarness.storeFor("notificationBatches").set(intent.vacancyClaimId, { ...claim, status: "released", releasedAt: new Date().toISOString() });
      }
      return { admin: { user: { uid: "admin_a" } }, scoped: false, schedule, churchId };
    },
    beforeSetDoc: async (collection, _id, data) => {
      if (collection === "smsDeliveryAttempts" && data.phoneNumberSnapshot) releaseClaimAtAuthorization = true;
    },
  });
  seedReplacementVacancy(claimHarness);
  const claimPrepared = claimHarness.makeResponse();
  await claimHarness.handler.prepareReplacementInvitation({ params: { churchId: claimHarness.churchId }, body: {
    scheduleId: claimHarness.schedule.scheduleId, occurrenceId: "occ_1", cellKey: "position::0", memberId: "member_b", channel: "sms",
  } }, claimPrepared);
  const claimResult = await claimHarness.send(claimPrepared.payload.intent.intentId);
  assert.ok(claimResult.statusCode >= 400, "the marker transaction rechecks the exact active claim after authorization");
  assert.equal(claimHarness.providerCalls, 0, "a released vacancy claim must not reach the provider");
});

for (const firestore of [false, true]) {
  test(`late replacement SMS provider acceptance cannot reopen cancellation or expiry (${firestore ? "transaction fake" : "memory"})`, async () => {
    const run = async (terminal) => {
      let signalProviderStarted;
      let releaseProvider;
      const providerStarted = new Promise((resolve) => { signalProviderStarted = resolve; });
      const providerGate = new Promise((resolve) => { releaseProvider = resolve; });
      const h = createHarness({ firestore, providerSend: async () => {
        signalProviderStarted();
        await providerGate;
        return { providerMessageId: `SM_late_${terminal}`, status: "accepted" };
      } });
      seedReplacementVacancy(h);
      const prepared = h.makeResponse();
      await h.handler.prepareReplacementInvitation({ params: { churchId: h.churchId }, body: {
        scheduleId: h.schedule.scheduleId, occurrenceId: "occ_1", cellKey: "position::0", memberId: "member_b", channel: "sms",
      } }, prepared);
      const intentId = prepared.payload.intent.intentId;
      const sending = h.send(intentId);
      await providerStarted;
      const current = await h.getDoc("notificationIntents", intentId);
      assert.equal(current.status, "sending");
      assert.equal((await h.getDoc("smsDeliveryAttempts", current.attemptId)).providerCallStarted, true);
      if (terminal === "canceled") {
        const closed = h.makeResponse();
        await h.handler.resolveReplacementInvitation({ params: { churchId: h.churchId, intentId }, body: {} }, closed);
        assert.equal(closed.statusCode, 409, "an active provider outcome must be reviewed before closing the invitation");
      } else {
        const schedule = await h.getDoc("teamSchedules", h.schedule.scheduleId);
        h.storeFor("teamSchedules").set(h.schedule.scheduleId, {
          ...schedule,
          occurrences: schedule.occurrences.map((occurrence) => occurrence.occurrenceId === "occ_1"
            ? { ...occurrence, startsAt: new Date(Date.now() - 1_000).toISOString() } : occurrence),
        });
      }
      releaseProvider();
      const result = await sending;
      assert.equal(result.statusCode, 200, JSON.stringify(result.payload));
      if (terminal === "canceled") {
        const closed = h.makeResponse();
        await h.handler.resolveReplacementInvitation({ params: { churchId: h.churchId, intentId }, body: {} }, closed);
        assert.equal(closed.statusCode, 200, JSON.stringify(closed.payload));
      }
      const reconciled = await h.getDoc("notificationIntents", intentId);
      assert.equal(reconciled.status, "sent", "provider evidence is retained");
      assert.equal(reconciled.replacementState, terminal);
      assert.equal((await h.getDoc("notificationBatches", reconciled.vacancyClaimId)).status, "released");
      assert.equal(h.providerCalls, 1);
    };
    await run("canceled");
    await run("expired");
  });
}

test("concurrent replacement preparation claims one vacancy and failed preparation releases its claim", async () => {
  const invoke = async (h, memberId) => {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
    await h.handler.prepareReplacementInvitation({ params: { churchId: h.churchId }, body: { scheduleId: h.schedule.scheduleId, occurrenceId: "occ_1", cellKey: "position::0", memberId } }, res);
    return res;
  };
  const h = createHarness();
  seedReplacementVacancy(h);
  const outcomes = await Promise.all([invoke(h, h.member.memberId), invoke(h, "member_b")]);
  assert.deepEqual(outcomes.map((item) => item.statusCode).sort(), [200, 409]);
  assert.equal(h.storeFor("notificationIntents").size, 1);

  let candidateChecks = 0;
  const interrupted = createHarness({ validateReplacementCandidate: async () => {
    candidateChecks += 1;
    if (candidateChecks === 2) throw Object.assign(new Error("Eligibility changed during preview."), { statusCode: 409 });
    const schedule = interrupted.storeFor("teamSchedules").get(interrupted.schedule.scheduleId);
    return { schedule, member: interrupted.member, occurrence: schedule.occurrences[0], church: { churchId: interrupted.churchId, name: "First Church" }, position: { name: "Worship" }, holderId: "member_c" };
  } });
  seedReplacementVacancy(interrupted);
  const failed = await invoke(interrupted, interrupted.member.memberId);
  assert.equal(failed.statusCode, 409);
  const claim = [...interrupted.storeFor("notificationBatches").values()][0];
  assert.equal(claim.status, "released");
  assert.equal(interrupted.storeFor("notificationIntents").size, 0);
});

for (const firestore of [false, true]) {
  test(`send claim checkpoints its attempt identity before provider work (${firestore ? "transaction fake" : "memory"})`, async () => {
    const h = createHarness({ firestore, providerSend: async () => {
      const sending = [...h.storeFor("notificationIntents").values()].find((intent) => intent.status === "sending");
      assert.ok(sending.attemptId);
      const attempt = h.storeFor("smsDeliveryAttempts").get(sending.attemptId);
      assert.equal(attempt.notificationIntentId, sending.intentId);
      assert.equal(attempt.status, "pending");
      return { providerMessageId: "SM_checkpoint", status: "accepted" };
    } });
    const { batch } = await h.preview();
    assert.equal((await h.dispatch(batch.batchId)).statusCode, 200);
    assert.equal(h.providerCalls, 1);
  });
}

test("availability dispatch cannot recover another church or feature's stale intent", async () => {
  for (const foreign of [{ churchId: "church_b" }, { sourceType: "team_schedule" }, { batchId: "other_batch" }]) {
    const h = createHarness();
    const { batch, intent } = await h.preview();
    h.storeFor("notificationIntents").set(intent.intentId, {
      ...intent, status: "sending", sendStartedAt: "2020-01-01T00:00:00.000Z", ...foreign,
    });
    const res = await h.dispatch(batch.batchId);
    assert.equal(res.statusCode, 200);
    assert.equal(h.storeFor("notificationIntents").get(intent.intentId).status, "sending");
    assert.equal(h.providerCalls, 0);
  }
});

test("batch consent withdrawal or expired individual approval never calls provider", async () => {
  for (const invalidate of [
    (h, intent) => { intent.approvalSnapshot.expiresAt = Date.now() - 1; },
    (h) => h.storeFor("smsConsents").delete(smsConsentIdForChurchPhone(h.churchId, h.phoneNumber)),
    (h) => { h.storeFor("smsConsents").get(smsConsentIdForChurchPhone(h.churchId, h.phoneNumber)).status = "pending"; },
  ]) {
    const h = createHarness({ firestore: true });
    const { batch, intent } = await h.preview();
    invalidate(h, intent);
    const result = await h.dispatch(batch.batchId);
    assert.equal(result.statusCode, 200);
    assert.equal(result.payload.batch.status, "partial");
    assert.equal(result.payload.batch.recipients[0].eligible, false);
    assert.equal(h.providerCalls, 0);
  }
});


test("accepted send with repeated intent-write failures retains SID and recovers without another provider call", async () => {
  let fail = true;
  const h = createHarness({ beforeSetDoc: async (collection, _id, data) => {
    if (fail && collection === "notificationIntents" && data.status === "sent") throw new Error("intent write unavailable");
  } });
  const { intent } = await h.preview();
  assert.equal((await h.send(intent.intentId)).statusCode, 500);
  const attempt = [...h.storeFor("smsDeliveryAttempts").values()][0];
  assert.equal(attempt.providerMessageId, "SM1");
  assert.equal(attempt.outcome, "confirmed");
  assert.equal(h.storeFor("notificationIntents").get(intent.intentId).status, "sending");
  assert.equal((await h.send(intent.intentId)).statusCode, 409);
  fail = false;
  h.storeFor("notificationIntents").get(intent.intentId).sendStartedAt = "2020-01-01";
  const res = { status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
  await h.handler.listIntents({ params: { churchId: h.churchId }, query: { formId: h.form.formId } }, res);
  assert.equal(res.payload.intents[0].status, "sent");
  assert.equal((await h.send(intent.intentId)).statusCode, 409);
  assert.equal(h.providerCalls, 1);
});

for (const firestore of [false, true]) {
  test(`callback before send-result persistence wins over provider timeout (${firestore ? "transaction" : "memory"})`, async () => {
    let h;
    h = createHarness({ firestore, providerSend: async ({ statusCallbackUrl }) => {
      const handler = createSmsStatusWebhookHandler({
        getDoc: h.getDoc, requireFirestore: () => firestore ? h.db : null,
        queryDocs: async () => [], nowIso: () => new Date().toISOString(),
        setDoc: async (collection, id, patch) => h.storeFor(collection).set(id, { ...h.storeFor(collection).get(id), ...patch }),
        validateSignature: () => true, normalizeStatus: (status) => status,
        getAuthToken: () => "test", getCallbackUrl: () => statusCallbackUrl,
      });
      const res = { status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
      const config = h.storeFor("churchMessagingConfigs").get(h.churchId);
      await handler({ headers: {}, body: { MessageSid: "SMearly", MessageStatus: "delivered", To: h.phoneNumber,
        From: config.senderPhoneNumber, AccountSid: config.twilioAccountSid,
        MessagingServiceSid: config.messagingServiceId } }, res);
      assert.equal(res.payload.updated, true);
      throw Object.assign(new Error("request timed out after acceptance"), { code: 21609 });
    } });
    const { intent } = await h.preview();
    const sent = await h.send(intent.intentId);
    assert.equal(sent.payload.success, true);
    assert.equal(sent.payload.attempt.status, "delivered");
    assert.equal(sent.payload.attempt.callbackToken, undefined);
    assert.equal(h.storeFor("notificationIntents").get(intent.intentId).status, "sent");
    assert.equal((await h.send(intent.intentId)).statusCode, 409);
    assert.equal(h.providerCalls, 1);
  });
}

test("arbitrary five-digit provider code remains unknown and blocked", async () => {
  const h = createHarness({ providerSend: async () => { throw Object.assign(new Error("lost reply"), { code: 21609 }); } });
  const { intent } = await h.preview();
  assert.equal((await h.send(intent.intentId)).payload.outcome, "unknown");
  assert.equal((await h.send(intent.intentId)).statusCode, 409);
  assert.equal(h.providerCalls, 1);
});

test("schedule confirmation commits promptly and concurrent browser approval dispatches one approved intent", async () => {
  let releaseProvider;
  const providerResult = new Promise((resolve) => { releaseProvider = resolve; });
  const h = createHarness({
    firestore: true,
    scheduleBulkDispatchReady: true,
    providerSend: async () => {
      return providerResult;
    },
  });
  h.schedule.published = true;
  h.schedule.assignments = { occ_1: { "position::0": h.member.memberId } };
  const preparedResponse = h.makeResponse();
  await h.handler.prepareScheduleInitialSmsBatch({
    params: { churchId: h.churchId, scheduleId: h.schedule.scheduleId },
    body: { memberIds: [h.member.memberId] },
  }, preparedResponse);
  assert.equal(preparedResponse.statusCode, 200, JSON.stringify(preparedResponse.payload));
  const prepared = preparedResponse.payload.batch;
  const [first, second] = await Promise.all([
    h.dispatch(prepared.batchId), h.dispatch(prepared.batchId),
  ]);
  assert.deepEqual([first.statusCode, second.statusCode], [200, 200]);
  const persisted = h.storeFor("notificationBatches").get(prepared.batchId);
  assert.equal(persisted.status, "approved");
  assert.equal(persisted.approval.reviewVersion, prepared.approvalVersion);
  assert.equal(persisted.approval.recipients[0].message, prepared.recipients[0].message);
  assert.equal(persisted.approval.actorUid, "admin_a");
  assert.equal(h.providerCalls, 0, "approval replies before awaiting the provider operation");

  for (let attempt = 0; attempt < 100 && h.providerCalls === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(h.providerCalls, 1);
  releaseProvider({ providerMessageId: "SM_approved_once", status: "accepted" });
  for (let attempt = 0; attempt < 100 && h.storeFor("notificationBatches").get(prepared.batchId).status !== "complete"; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(h.storeFor("notificationBatches").get(prepared.batchId).status, "complete");
  assert.equal(h.storeFor("notificationIntents").get(prepared.intentIds[0]).status, "sent");
  assert.equal(h.storeFor("smsDeliveryAttempts").size, 1);
  assert.equal(h.providerCalls, 1);
  const nextReview = h.makeResponse();
  await h.handler.prepareScheduleInitialSmsBatch({
    params: { churchId: h.churchId, scheduleId: h.schedule.scheduleId },
    body: { memberIds: [h.member.memberId] },
  }, nextReview);
  assert.equal(nextReview.statusCode, 200);
  const reopened = h.makeResponse();
  await h.handler.getScheduleInitialSmsRecipients({
    params: { churchId: h.churchId, scheduleId: h.schedule.scheduleId },
  }, reopened);
  assert.equal(reopened.statusCode, 200);
  assert.equal(reopened.payload.currentBatch, null);
  assert.equal(reopened.payload.recentBatches[0].status, "complete");
  assert.equal(reopened.payload.recentBatches[0].summary.accepted, 1);
  assert.equal(reopened.payload.recentBatches[0].selected, 1);
  await h.handler.stopScheduleBatchDispatcher();
});

test("approved schedule execution rechecks current consent and assignment before each provider call", async () => {
  for (const invalidate of [
    (h) => h.storeFor("smsConsents").set(smsConsentIdForChurchPhone(h.churchId, h.phoneNumber), {
      consentId: smsConsentIdForChurchPhone(h.churchId, h.phoneNumber), churchId: h.churchId,
      phoneNumber: h.phoneNumber, status: "opted_out", optedOutAt: "now",
    }),
    (h) => { h.schedule.assignments = { occ_1: { "position::0": "member_b" } }; },
    (h) => { h.schedule.published = false; },
  ]) {
    const h = createHarness({ firestore: true, scheduleBulkDispatchReady: true });
    h.schedule.published = true;
    h.schedule.assignments = { occ_1: { "position::0": h.member.memberId } };
    const preparedResponse = h.makeResponse();
    await h.handler.prepareScheduleInitialSmsBatch({
      params: { churchId: h.churchId, scheduleId: h.schedule.scheduleId },
      body: { memberIds: [h.member.memberId] },
    }, preparedResponse);
    assert.equal(preparedResponse.statusCode, 200, JSON.stringify(preparedResponse.payload));
    const approved = await h.dispatch(preparedResponse.payload.batch.batchId);
    assert.equal(approved.statusCode, 200);
    invalidate(h);
    for (let attempt = 0; attempt < 100 && h.storeFor("notificationBatches").get(approved.payload.batch.batchId).status === "approved"; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(h.providerCalls, 0);
    const intent = h.storeFor("notificationIntents").get(preparedResponse.payload.batch.intentIds[0]);
    assert.equal(intent.status, "preview");
    assert.equal(intent.approvalSnapshot, null);
    assert.equal(h.storeFor("notificationBatches").get(approved.payload.batch.batchId).status, "complete");
    await h.handler.stopScheduleBatchDispatcher();
  }
});

test("approved schedule execution may outlive preview expiry while preserving the reviewed message", async () => {
  const h = createHarness({ firestore: true, scheduleBulkDispatchReady: true });
  h.schedule.published = true;
  h.schedule.assignments = { occ_1: { "position::0": h.member.memberId } };
  const preparedResponse = h.makeResponse();
  await h.handler.prepareScheduleInitialSmsBatch({
    params: { churchId: h.churchId, scheduleId: h.schedule.scheduleId },
    body: { memberIds: [h.member.memberId] },
  }, preparedResponse);
  assert.equal(preparedResponse.statusCode, 200, JSON.stringify(preparedResponse.payload));
  const approved = await h.dispatch(preparedResponse.payload.batch.batchId);
  assert.equal(approved.statusCode, 200);
  const intent = h.storeFor("notificationIntents").get(preparedResponse.payload.batch.intentIds[0]);
  const approvedMessage = intent.message;
  intent.approvalSnapshot.expiresAt = Date.now() - 1;
  for (let attempt = 0; attempt < 100 && h.storeFor("notificationBatches").get(approved.payload.batch.batchId).status !== "complete"; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(h.providerCalls, 1);
  assert.equal(h.storeFor("notificationIntents").get(intent.intentId).message, approvedMessage);
  assert.equal(h.storeFor("notificationIntents").get(intent.intentId).status, "sent");
  await h.handler.stopScheduleBatchDispatcher();
});

test("worker startup resumes a persisted approved schedule batch and ignores unapproved drafts", async () => {
  const h = createHarness({ firestore: true, scheduleBulkDispatchReady: true });
  h.schedule.published = true;
  h.schedule.assignments = { occ_1: { "position::0": h.member.memberId } };
  const preparedResponse = h.makeResponse();
  await h.handler.prepareScheduleInitialSmsBatch({
    params: { churchId: h.churchId, scheduleId: h.schedule.scheduleId },
    body: { memberIds: [h.member.memberId] },
  }, preparedResponse);
  assert.equal(preparedResponse.statusCode, 200, JSON.stringify(preparedResponse.payload));
  const prepared = h.storeFor("notificationBatches").get(preparedResponse.payload.batch.batchId);
  const intent = h.storeFor("notificationIntents").get(prepared.intentIds[0]);
  const row = prepared.recipients[0];
  const approved = approveReviewedScheduleBatch({
    current: prepared,
    churchId: h.churchId,
    scheduleId: h.schedule.scheduleId,
    approvalVersion: prepared.reviewVersion,
    actorUid: "admin_a",
    approvedRecipients: [{
      memberId: row.memberId, memberName: row.memberName, assignments: row.assignments,
      intentId: row.intentId, status: "preview", eligible: true, exclusionReason: "",
      approvalVersion: intent.approvalSnapshot.approvalVersion,
      sourceFingerprint: intent.approvalSnapshot.sourceFingerprint,
      segmentCount: intent.approvalSnapshot.segmentCount,
      maskedPhoneNumber: row.maskedPhoneNumber,
      message: intent.message,
      phoneNumberSnapshot: intent.approvalSnapshot.phoneNumberSnapshot,
    }],
    now: new Date().toISOString(),
    httpError: (statusCode, message) => Object.assign(new Error(message), { statusCode }),
  });
  h.storeFor("notificationBatches").set(prepared.batchId, approved);
  h.storeFor("notificationBatches").set("unapproved-draft", {
    ...prepared, batchId: "unapproved-draft", scheduleId: "another-schedule", status: "prepared",
    recipients: [], intentIds: [], approval: null,
    dispatchPriorityAt: approved.dispatchPriorityAt + 1,
  });
  h.handler.startScheduleBatchDispatcher();
  for (let attempt = 0; attempt < 100 && h.storeFor("notificationBatches").get(prepared.batchId).status !== "complete"; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(h.providerCalls, 1);
  assert.equal(h.storeFor("notificationBatches").get(prepared.batchId).status, "complete");
  assert.equal(h.storeFor("notificationBatches").get("unapproved-draft").status, "prepared");
  await h.handler.stopScheduleBatchDispatcher();
});

test("scoped manager progress projection finds the approved batch without private phone or response-link data", async () => {
  let scoped = false;
  const h = createHarness({
    firestore: true,
    scheduleBulkDispatchReady: true,
    authorizeSchedule: async (_req, _churchId, schedule) => ({
      admin: { user: { uid: "admin_a" } }, scoped, schedule,
    }),
  });
  h.schedule.published = true;
  h.schedule.assignments = { occ_1: { "position::0": h.member.memberId } };
  const preparedResponse = h.makeResponse();
  await h.handler.prepareScheduleInitialSmsBatch({
    params: { churchId: h.churchId, scheduleId: h.schedule.scheduleId },
    body: { memberIds: [h.member.memberId] },
  }, preparedResponse);
  assert.equal(preparedResponse.statusCode, 200, JSON.stringify(preparedResponse.payload));
  assert.match(preparedResponse.payload.batch.recipients[0].message, /secure-token/);
  const approved = await h.dispatch(preparedResponse.payload.batch.batchId);
  assert.equal(approved.statusCode, 200);
  scoped = true;
  const progress = h.makeResponse();
  await h.handler.getScheduleInitialSmsRecipients({
    params: { churchId: h.churchId, scheduleId: h.schedule.scheduleId },
  }, progress);
  assert.equal(progress.statusCode, 200);
  assert.ok(progress.payload.currentBatch, "another authorized device can discover persisted approval");
  const projection = JSON.stringify(progress.payload.currentBatch);
  assert.doesNotMatch(projection, /secure-token/);
  assert.doesNotMatch(projection, /\+14155550123/);
  assert.match(projection, /0123/);
  await h.handler.stopScheduleBatchDispatcher();
});

test("approved schedule batch pauses when the original operator loses Team management access", async () => {
  let permitted = true;
  const h = createHarness({
    firestore: true,
    scheduleBulkDispatchReady: true,
    authorizeScheduleActor: async ({ scheduleId }) => {
      if (!permitted) throw Object.assign(new Error("Teams edit access required"), { statusCode: 403 });
      return { admin: { user: { uid: "admin_a" } }, scoped: false, schedule: await h.getDoc("teamSchedules", scheduleId) };
    },
  });
  h.schedule.published = true;
  h.schedule.assignments = { occ_1: { "position::0": h.member.memberId } };
  const preparedResponse = h.makeResponse();
  await h.handler.prepareScheduleInitialSmsBatch({
    params: { churchId: h.churchId, scheduleId: h.schedule.scheduleId },
    body: { memberIds: [h.member.memberId] },
  }, preparedResponse);
  assert.equal(preparedResponse.statusCode, 200, JSON.stringify(preparedResponse.payload));
  const approved = await h.dispatch(preparedResponse.payload.batch.batchId);
  assert.equal(approved.statusCode, 200);
  permitted = false;
  for (let attempt = 0; attempt < 100 && h.storeFor("notificationBatches").get(approved.payload.batch.batchId).status !== "paused"; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(h.storeFor("notificationBatches").get(approved.payload.batch.batchId).status, "paused");
  assert.equal(h.providerCalls, 0);
  await h.handler.stopScheduleBatchDispatcher();
});

test("revocation during an in-flight schedule send preserves acceptance and requires a new review before resuming", async () => {
  let permitted = true;
  let calls = 0;
  let resolveProvider;
  let notifyProviderStarted;
  const providerStarted = new Promise((resolve) => { notifyProviderStarted = resolve; });
  const firstProviderResponse = new Promise((resolve) => { resolveProvider = resolve; });
  let h;
  h = createHarness({
    firestore: true,
    scheduleBulkDispatchReady: true,
    authorizeScheduleActor: async ({ scheduleId }) => {
      if (!permitted) throw Object.assign(new Error("Teams edit access required"), { statusCode: 403 });
      return { admin: { user: { uid: "admin_a" } }, scoped: false, schedule: await h.getDoc("teamSchedules", scheduleId) };
    },
    providerSend: async () => {
      calls += 1;
      if (calls === 1) {
        notifyProviderStarted();
        return firstProviderResponse;
      }
      return { providerMessageId: `SM_revoked_${calls}`, status: "accepted" };
    },
  });
  h.schedule.published = true;
  h.schedule.assignments = { occ_1: { "position::0": h.member.memberId, "position::1": "member_b" } };
  const prepared = h.makeResponse();
  await h.handler.prepareScheduleInitialSmsBatch({
    params: { churchId: h.churchId, scheduleId: h.schedule.scheduleId },
    body: { memberIds: [h.member.memberId, "member_b"] },
  }, prepared);
  assert.equal(prepared.statusCode, 200, JSON.stringify(prepared.payload));
  const approved = await h.dispatch(prepared.payload.batch.batchId);
  assert.equal(approved.statusCode, 200);
  for (let attempt = 0; attempt < 100 && h.providerCalls === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(h.providerCalls, 1, "the approved batch enters its first provider call");
  await providerStarted;

  permitted = false;
  resolveProvider({ providerMessageId: "SM_accepted_before_revocation", status: "accepted" });
  for (let attempt = 0; attempt < 100 && h.storeFor("notificationBatches").get(approved.payload.batch.batchId).status !== "paused"; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(h.storeFor("notificationBatches").get(approved.payload.batch.batchId).status, "paused");
  assert.equal(h.storeFor("notificationIntents").get(prepared.payload.batch.intentIds[0]).status, "sent");
  assert.equal(h.providerCalls, 1, "the unsent second recipient pauses while accepted work is preserved");

  permitted = true;
  const staleApproval = await h.dispatch(approved.payload.batch.batchId);
  assert.equal(staleApproval.statusCode, 409, "restored access cannot resume the old approval directly");
  assert.match(staleApproval.payload.errorMessage, /Review the remaining messages again/);

  const freshReview = h.makeResponse();
  await h.handler.prepareScheduleInitialSmsBatch({
    params: { churchId: h.churchId, scheduleId: h.schedule.scheduleId },
    body: { memberIds: [h.member.memberId, "member_b"] },
  }, freshReview);
  assert.equal(freshReview.statusCode, 200, JSON.stringify(freshReview.payload));
  assert.notEqual(freshReview.payload.batch.approvalVersion, approved.payload.batch.approvalVersion);
  assert.equal(freshReview.payload.batch.intentIds.length, 1);
  const resumed = await h.dispatch(freshReview.payload.batch.batchId);
  assert.equal(resumed.statusCode, 200);
  for (let attempt = 0; attempt < 100 && h.storeFor("notificationBatches").get(freshReview.payload.batch.batchId).status !== "complete"; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(h.providerCalls, 2);
  assert.equal(calls, 2);
  assert.equal(h.storeFor("notificationIntents").get(prepared.payload.batch.intentIds[0]).status, "sent");
  await h.handler.stopScheduleBatchDispatcher();
});


for (const firestore of [false, true]) {
  test(`older accepted-attempt fence blocks another deliberately prepared claim (${firestore ? "transaction" : "memory"})`, async () => {
    const h = createHarness({ firestore });
    const { intent } = await h.preview();
    h.storeFor("notificationIntents").get(intent.intentId).providerAcceptedAttemptId = "older";
    assert.equal((await h.send(intent.intentId)).statusCode, 409);
    assert.equal(h.providerCalls, 0);
  });
}


for (const firestore of [false, true]) {
  test(`replacement preview cleanup cannot delete an intent accepted concurrently (${firestore ? "transaction" : "memory"})`, async () => {
    let h;
    let candidateChecks = 0;
    let releaseValidation;
    let signalValidation;
    const paused = new Promise((resolve) => { signalValidation = resolve; });
    const release = new Promise((resolve) => { releaseValidation = resolve; });
    h = createHarness({ firestore, validateReplacementCandidate: async () => {
      candidateChecks++;
      if (candidateChecks === 2) {
        signalValidation();
        await release;
      }
      const schedule = h.storeFor("teamSchedules").get(h.schedule.scheduleId);
      return { schedule, member: h.member, occurrence: schedule.occurrences[0],
        church: { churchId: h.churchId, name: "First Church" }, position: { name: "Worship" }, holderId: "member_c" };
    } });
    seedReplacementVacancy(h);
    const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } });
    const res = response();
    const preparing = h.handler.prepareReplacementInvitation({ params: { churchId: h.churchId }, body: { scheduleId: h.schedule.scheduleId, occurrenceId: "occ_1", cellKey: "position::0", memberId: h.member.memberId } }, res);
    await paused;
    const intentId = [...h.storeFor("notificationIntents").values()][0].intentId;
    try {
      const otherPreview = response();
      await h.handler.getIntentPreview({ params: { churchId: h.churchId, intentId } }, otherPreview);
      assert.equal(otherPreview.statusCode, 200);
      assert.equal((await h.send(intentId)).payload.success, true);
    } finally {
      releaseValidation();
    }
    await preparing;
    assert.equal(res.statusCode, 409);
    const retained = h.storeFor("notificationIntents").get(intentId);
    assert.equal(retained.status, "sent");
    assert.equal(retained.providerMessageId, "SM1");
    assert.equal((await h.send(intentId)).statusCode, 409);
    assert.equal(h.providerCalls, 1);
  });
}


for (const firestore of [false, true]) {
  test(`delayed preview cannot overwrite message history after another request sends (${firestore ? "transaction" : "memory"})`, async () => {
    let releaseValidation;
    let signalValidation;
    const validationPaused = new Promise((resolve) => { signalValidation = resolve; });
    const validationRelease = new Promise((resolve) => { releaseValidation = resolve; });
    let pauseNextValidation = false;
    let sentBody;
    let h;
    h = createHarness({ firestore,
      providerSend: async ({ body }) => { sentBody = body; return { providerMessageId: "SMpreviewRace", status: "accepted" }; },
      resolveAvailabilityNotificationContext: async (intent) => {
        if (pauseNextValidation) {
          pauseNextValidation = false;
          signalValidation();
          await validationRelease;
        }
        return {
          form: h.storeFor("teamIntakeForms").get(intent.formId),
          recipient: h.storeFor("teamIntakeRecipients").get(intent.recipientId),
          member: h.storeFor("teamRosterMembers").get(intent.memberId),
          church: h.storeFor("churches").get(h.churchId),
          publicUrl: "https://www.worshipsync.net/a/secure-token",
        };
      },
    });
    const { intent } = await h.preview();
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
    pauseNextValidation = true;
    const delayedPreview = h.handler.getIntentPreview({ params: { churchId: h.churchId, intentId: intent.intentId } }, res);
    await validationPaused;
    let sent;
    try {
      assert.equal((await h.send(intent.intentId)).payload.success, true);
      sent = structuredClone(h.storeFor("notificationIntents").get(intent.intentId));
      assert.equal(sent.message, sentBody);
      assert.equal(sent.status, "sent");
      h.form.name = "Changed form content after the send";
    } finally {
      releaseValidation();
    }
    await delayedPreview;
    assert.equal(res.statusCode, 409);
    assert.equal(res.payload.success, false);
    assert.deepEqual(h.storeFor("notificationIntents").get(intent.intentId), sent);
    assert.equal(h.providerCalls, 1);
  });
}

const clearFirestoreEmulator = async () => {
  const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
  const url = new URL(`http://${emulatorHost}`);
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(url.hostname), "Firestore cleanup is restricted to a local emulator host");
  const response = await fetch(`http://${emulatorHost}/emulator/v1/projects/${firestoreEmulatorProjectId}/databases/(default)/documents`, { method: "DELETE" });
  assert.equal(response.status, 200, "Firestore emulator database was cleared before the integration case");
};

for (const mode of ["memory restart", "Firestore emulator restart"]) {
  const useFirestore = mode.startsWith("Firestore");
  test(`custom SMS interruption is recovered from history and batch status (${mode})`, { skip: useFirestore && !firestoreEmulatorAvailable }, async () => {
    if (useFirestore) await clearFirestoreEmulator();
    const app = useFirestore ? initializeApp({ projectId: firestoreEmulatorProjectId }, `custom-interruption-${randomUUID()}`) : null;
    const db = app ? getFirestore(app) : null;
    let signalProviderStarted;
    const providerStarted = new Promise((resolve) => { signalProviderStarted = resolve; });
    const providerGate = new Promise(() => {}); // Simulate a process that never records the provider result.
    let firstProcess;
    try {
      firstProcess = createHarness({
        ...(db ? { firestoreDb: db } : {}),
        providerSend: async () => {
          signalProviderStarted();
          await providerGate;
          return { providerMessageId: "SM_unreachable", status: "accepted" };
        },
      });
      if (db) await firstProcess.seedFirestore();
      const prepared = firstProcess.makeResponse();
      await firstProcess.handler.prepareCustomBatch({ params: { churchId: firstProcess.churchId }, body: {
        memberIds: [firstProcess.member.memberId], message: "Practice Friday.", requestKey: `interrupted-${mode}`,
      } }, prepared);
      assert.equal(prepared.statusCode, 200, prepared.payload?.errorMessage);
      const batchId = prepared.payload.batch.batchId;
      const intentId = prepared.payload.batch.intentIds[0];

      void firstProcess.dispatch(batchId);
      await providerStarted;
      const inFlightIntent = await firstProcess.getDoc("notificationIntents", intentId);
      const inFlightAttempt = await firstProcess.getDoc("smsDeliveryAttempts", inFlightIntent.attemptId);
      assert.equal(inFlightIntent.status, "sending");
      assert.equal(inFlightAttempt.providerCallStarted, true);
      assert.equal(firstProcess.providerCalls, 1);

      const staleAt = new Date(Date.now() - NOTIFICATION_SEND_STALE_AFTER_MS - 1_000).toISOString();
      if (db) {
        await Promise.all([
          db.collection("notificationIntents").doc(intentId).set({ sendStartedAt: staleAt }, { merge: true }),
          db.collection("notificationBatches").doc(batchId).set({ dispatchStartedAt: staleAt }, { merge: true }),
        ]);
      } else {
        firstProcess.storeFor("notificationIntents").set(intentId, { ...inFlightIntent, sendStartedAt: staleAt });
        const savedBatch = await firstProcess.getDoc("notificationBatches", batchId);
        firstProcess.storeFor("notificationBatches").set(batchId, { ...savedBatch, dispatchStartedAt: staleAt });
      }

      const restarted = createHarness({
        ...(db ? { firestoreDb: db } : { sharedCollections: firstProcess.collections }),
        providerSend: async () => { throw new Error("A read after restart must not resend an uncertain message."); },
      });
      const history = restarted.makeResponse();
      await restarted.handler.listMessageHistory({ params: { churchId: restarted.churchId }, query: {} }, history);
      assert.equal(history.statusCode, 200, history.payload?.errorMessage);
      const entry = history.payload.entries.find((row) => row.historyId === batchId);
      assert.equal(entry.status, "unconfirmed");
      assert.equal(entry.recipients[0].status, "unknown");
      assert.equal(entry.recipients[0].outcome, "unknown");
      assert.equal((await restarted.getDoc("notificationIntents", intentId)).status, "unknown");
      assert.equal((await restarted.getDoc("smsDeliveryAttempts", inFlightIntent.attemptId)).outcome, "unknown");
      assert.equal((await restarted.getDoc("notificationBatches", batchId)).status, "partial");

      const detail = restarted.makeResponse();
      await restarted.handler.getAvailabilityBatch({ params: { churchId: restarted.churchId, batchId } }, detail);
      assert.equal(detail.statusCode, 200, detail.payload?.errorMessage);
      assert.equal(detail.payload.batch.status, "partial");
      assert.equal(detail.payload.batch.recipients[0].status, "unknown");
      assert.equal(detail.payload.batch.recipients[0].attemptOutcome, "unknown");
      assert.equal(firstProcess.providerCalls, 1);
      assert.equal(restarted.providerCalls, 0);
    } finally {
      if (app) await deleteApp(app);
    }
  });
}

test("Firestore emulator fences competing client sends with one provider request", { skip: !firestoreEmulatorAvailable }, async () => {
  await clearFirestoreEmulator();
  const projectId = firestoreEmulatorProjectId;
  const app = initializeApp({ projectId }, `notification-intent-race-${randomUUID()}`);
  const db = getFirestore(app);
  let signalProviderStarted;
  let releaseProvider;
  const providerStarted = new Promise((resolve) => { signalProviderStarted = resolve; });
  const providerGate = new Promise((resolve) => { releaseProvider = resolve; });
  try {
    const h = createHarness({
      firestoreDb: db,
      providerSend: async () => {
        signalProviderStarted();
        await providerGate;
        return { providerMessageId: "SM_emulator_race", status: "accepted" };
      },
    });
    await h.seedFirestore();
    const { intent } = await h.preview();
    const first = h.send(intent.intentId);
    const second = h.send(intent.intentId);
    await providerStarted;
    const fastest = await Promise.race([
      first.then((result) => ({ result })),
      second.then((result) => ({ result })),
    ]);
    assert.equal(fastest.result.statusCode, 409, "one competing request is rejected while the other owns the Firestore intent claim");
    releaseProvider();
    const results = await Promise.all([first, second]);
    assert.deepEqual(results.map((result) => result.statusCode).sort(), [200, 409]);
    assert.equal(h.providerCalls, 1);
    const savedIntent = await db.collection("notificationIntents").doc(intent.intentId).get();
    assert.equal(savedIntent.data().status, "sent");
    const attempts = await db.collection("smsDeliveryAttempts").where("notificationIntentId", "==", intent.intentId).get();
    assert.equal(attempts.size, 1);
  } finally {
    releaseProvider?.();
    await deleteApp(app);
  }
});

test("Firestore emulator fences competing custom batch dispatches with one provider request", { skip: !firestoreEmulatorAvailable }, async () => {
  await clearFirestoreEmulator();
  const app = initializeApp({ projectId: firestoreEmulatorProjectId }, `custom-batch-race-${randomUUID()}`);
  const db = getFirestore(app);
  let signalProviderStarted;
  let releaseProvider;
  const providerStarted = new Promise((resolve) => { signalProviderStarted = resolve; });
  const providerGate = new Promise((resolve) => { releaseProvider = resolve; });
  try {
    const h = createHarness({
      firestoreDb: db,
      providerSend: async () => {
        signalProviderStarted();
        await providerGate;
        return { providerMessageId: "SM_custom_batch_race", status: "accepted" };
      },
    });
    await h.seedFirestore();
    const prepared = h.makeResponse();
    await h.handler.prepareCustomBatch({ params: { churchId: h.churchId }, body: {
      memberIds: [h.member.memberId], message: "Practice Friday.", requestKey: "emulator-custom-race",
    } }, prepared);
    assert.equal(prepared.statusCode, 200, prepared.payload?.errorMessage);
    const batchId = prepared.payload.batch.batchId;
    const dispatches = [h.dispatch(batchId), h.dispatch(batchId)];
    const fastest = await Promise.race(dispatches.map((promise) => promise.then((result) => ({ result }))));
    if (fastest.result.statusCode !== 409) await providerStarted;
    releaseProvider();
    const results = await Promise.all(dispatches);
    assert.equal(h.providerCalls, 1);
    assert.ok(results.some((result) => result.statusCode === 409));
    const batch = await db.collection("notificationBatches").doc(batchId).get();
    assert.equal(batch.data().status, "sent");
    const attempts = await db.collection("smsDeliveryAttempts").where("batchId", "==", batchId).get();
    assert.equal(attempts.size, 1);
  } finally {
    releaseProvider?.();
    await deleteApp(app);
  }
});

test("Firestore emulator retains an uncertain custom attempt and never replays it", { skip: !firestoreEmulatorAvailable }, async () => {
  await clearFirestoreEmulator();
  const app = initializeApp({ projectId: firestoreEmulatorProjectId }, `custom-batch-recovery-${randomUUID()}`);
  const db = getFirestore(app);
  try {
    const h = createHarness({
      firestoreDb: db,
      providerSend: async () => { throw Object.assign(new Error("Provider response timed out."), { code: "ETIMEDOUT" }); },
    });
    await h.seedFirestore();
    const prepared = h.makeResponse();
    await h.handler.prepareCustomBatch({ params: { churchId: h.churchId }, body: {
      memberIds: [h.member.memberId], message: "Practice Friday.", requestKey: "emulator-custom-unknown",
    } }, prepared);
    assert.equal(prepared.statusCode, 200, prepared.payload?.errorMessage);
    const batchId = prepared.payload.batch.batchId;
    const first = await h.dispatch(batchId);
    assert.equal(first.statusCode, 200, first.payload?.errorMessage);
    assert.equal(first.payload.batch.summary.uncertain, 1);
    const status = h.makeResponse();
    await h.handler.getAvailabilityBatch({ params: { churchId: h.churchId, batchId } }, status);
    assert.equal(status.statusCode, 200, status.payload?.errorMessage);
    assert.equal(status.payload.batch.summary.uncertain, 1);
    assert.equal((await h.dispatch(batchId)).statusCode, 200);
    assert.equal(h.providerCalls, 1);
    const attempts = await db.collection("smsDeliveryAttempts").where("batchId", "==", batchId).get();
    assert.equal(attempts.size, 1);
    const history = h.makeResponse();
    await h.handler.listMessageHistory({ params: { churchId: h.churchId }, query: {} }, history);
    assert.equal(history.payload.entries.find((entry) => entry.historyId === batchId).status, "unconfirmed");
  } finally {
    await deleteApp(app);
  }
});

test("Firestore emulator persists a pre-provider custom failure as retryable and not sent", { skip: !firestoreEmulatorAvailable }, async () => {
  await clearFirestoreEmulator();
  const app = initializeApp({ projectId: firestoreEmulatorProjectId }, `custom-batch-preflight-${randomUUID()}`);
  const db = getFirestore(app);
  let failAuthorizationAtCall = 0;
  let authorizationCalls = 0;
  try {
    const h = createHarness({
      firestoreDb: db,
      authorizeCustomMember: async () => {
        authorizationCalls += 1;
        if (failAuthorizationAtCall && authorizationCalls === failAuthorizationAtCall) {
          throw new TypeError("Cannot read properties of undefined (reading 'x-csrf-token')");
        }
        return { admin: { user: { uid: "admin_a" } }, scoped: false };
      },
    });
    await h.seedFirestore();
    const prepared = h.makeResponse();
    await h.handler.prepareCustomBatch({ params: { churchId: h.churchId }, body: {
      memberIds: [h.member.memberId], message: "Practice Friday.", requestKey: "emulator-pre-provider-recovery",
    } }, prepared);
    assert.equal(prepared.statusCode, 200, prepared.payload?.errorMessage);
    const batchId = prepared.payload.batch.batchId;
    const intentId = prepared.payload.batch.intentIds[0];
    const approvalVersion = prepared.payload.batch.recipients[0].approvalVersion;
    authorizationCalls = 0;
    failAuthorizationAtCall = 2;

    const failed = await h.dispatch(batchId);
    assert.equal(failed.statusCode, 500);
    assert.equal(failed.payload.outcome, "not_sent");
    assert.equal(failed.payload.errorMessage, "Could not send this message.");
    assert.equal(h.providerCalls, 0);
    const savedBatch = await db.collection("notificationBatches").doc(batchId).get();
    const savedIntent = await db.collection("notificationIntents").doc(intentId).get();
    assert.equal(savedBatch.data().status, "prepared");
    assert.equal(savedBatch.data().reviewVersion, prepared.payload.batch.approvalVersion);
    assert.equal(savedBatch.data().recipients[0].approvalVersion, approvalVersion);
    assert.equal(savedIntent.data().status, "preview");
    assert.equal(savedIntent.data().attemptId, undefined);
    assert.equal(savedIntent.data().approvalSnapshot.approvalVersion, approvalVersion);
    assert.equal((await db.collection("smsDeliveryAttempts").where("batchId", "==", batchId).get()).size, 0);

    failAuthorizationAtCall = 0;
    const recovered = await h.dispatch(batchId);
    assert.equal(recovered.statusCode, 200, recovered.payload?.errorMessage);
    assert.equal(recovered.payload.batch.summary.sent, 1);
    assert.equal(h.providerCalls, 1);
    const sentBatch = await db.collection("notificationBatches").doc(batchId).get();
    const sentIntent = await db.collection("notificationIntents").doc(intentId).get();
    assert.equal(sentBatch.data().status, "sent");
    assert.equal(sentBatch.data().recipients[0].approvalVersion, approvalVersion);
    assert.equal(sentIntent.data().status, "sent");
    assert.equal(sentIntent.data().approvalSnapshot.approvalVersion, approvalVersion);
    assert.equal(sentIntent.data().batchId, batchId);
    assert.ok(sentIntent.data().attemptId);
    assert.equal((await h.dispatch(batchId)).statusCode, 409);
    assert.equal(h.providerCalls, 1);
    const attempts = await db.collection("smsDeliveryAttempts").where("batchId", "==", batchId).get();
    assert.equal(attempts.size, 1);
    assert.equal(attempts.docs[0].data().notificationIntentId, intentId);
    assert.equal(attempts.docs[0].data().attemptId, sentIntent.data().attemptId);
    assert.equal(attempts.docs[0].data().providerCallStarted, true);
    assert.equal(attempts.docs[0].data().outcome, "confirmed");
  } finally {
    await deleteApp(app);
  }
});

test("Firestore emulator commits repeated schedule confirmation before one approved batch starts", { skip: !firestoreEmulatorAvailable }, async () => {
  await clearFirestoreEmulator();
  const projectId = firestoreEmulatorProjectId;
  const app = initializeApp({ projectId }, `schedule-confirmation-${randomUUID()}`);
  const db = getFirestore(app);
  let signalProviderStarted;
  let releaseProvider;
  const providerStarted = new Promise((resolve) => { signalProviderStarted = resolve; });
  const providerGate = new Promise((resolve) => { releaseProvider = resolve; });
  let h;
  try {
    h = createHarness({
      firestoreDb: db,
      scheduleBulkDispatchReady: true,
      providerSend: async () => {
        signalProviderStarted();
        await providerGate;
        return { providerMessageId: "SM_emulator_approved", status: "accepted" };
      },
    });
    h.schedule.published = true;
    h.schedule.assignments = { occ_1: { "position::0": h.member.memberId } };
    await h.seedFirestore();
    const prepared = h.makeResponse();
    await h.handler.prepareScheduleInitialSmsBatch({
      params: { churchId: h.churchId, scheduleId: h.schedule.scheduleId },
      body: { memberIds: [h.member.memberId] },
    }, prepared);
    assert.equal(prepared.statusCode, 200, JSON.stringify(prepared.payload));

    const confirmations = await Promise.all([
      h.dispatch(prepared.payload.batch.batchId),
      h.dispatch(prepared.payload.batch.batchId),
    ]);
    assert.deepEqual(confirmations.map((result) => result.statusCode), [200, 200]);
    await providerStarted;
    assert.equal(h.providerCalls, 1);
    releaseProvider();
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const saved = await db.collection("notificationBatches").doc(prepared.payload.batch.batchId).get();
      if (saved.data()?.status === "complete") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const batch = await db.collection("notificationBatches").doc(prepared.payload.batch.batchId).get();
    assert.equal(batch.data().status, "complete");
    assert.equal(batch.data().approval.actorUid, "admin_a");
    const intent = await db.collection("notificationIntents").doc(prepared.payload.batch.intentIds[0]).get();
    assert.equal(intent.data().status, "sent");
    const attempts = await db.collection("smsDeliveryAttempts").where("notificationIntentId", "==", intent.id).get();
    assert.equal(attempts.size, 1);
    assert.equal(h.providerCalls, 1);
  } finally {
    releaseProvider?.();
    if (h) await h.handler.stopScheduleBatchDispatcher({ timeoutMs: 1000 });
    await deleteApp(app);
  }
});

test("Firestore emulator rechecks consent between schedule recipients after an in-flight acceptance", { skip: !firestoreEmulatorAvailable }, async () => {
  await clearFirestoreEmulator();
  const app = initializeApp({ projectId: firestoreEmulatorProjectId }, `schedule-consent-${randomUUID()}`);
  const db = getFirestore(app);
  let h;
  try {
    h = createHarness({
      firestoreDb: db,
      scheduleBulkDispatchReady: true,
      providerSend: async () => {
        await db.collection("smsConsents").doc(smsConsentIdForChurchPhone("church_a", "+14155550123")).update({
          status: "opted_out",
          optedOutAt: new Date().toISOString(),
        });
        return { providerMessageId: "SM_before_opt_out", status: "accepted" };
      },
    });
    h.schedule.published = true;
    h.schedule.assignments = { occ_1: { "position::0": h.member.memberId, "position::1": "member_b" } };
    await h.seedFirestore();
    const prepared = h.makeResponse();
    await h.handler.prepareScheduleInitialSmsBatch({
      params: { churchId: h.churchId, scheduleId: h.schedule.scheduleId },
      body: { memberIds: [h.member.memberId, "member_b"] },
    }, prepared);
    assert.equal(prepared.statusCode, 200, JSON.stringify(prepared.payload));
    const approved = await h.dispatch(prepared.payload.batch.batchId);
    assert.equal(approved.statusCode, 200);
    let batch;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      batch = await db.collection("notificationBatches").doc(prepared.payload.batch.batchId).get();
      if (["complete", "partial"].includes(batch.data()?.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const persisted = batch.data();
    assert.equal(h.providerCalls, 1, "the second recipient is revalidated after opt-out and never reaches the provider");
    assert.equal(persisted.recipients.filter((row) => row.status === "sent").length, 1);
    assert.equal(persisted.recipients.filter((row) => row.status === "excluded").length, 1);
    const consent = await db.collection("smsConsents").doc(smsConsentIdForChurchPhone("church_a", "+14155550123")).get();
    assert.equal(consent.data().status, "opted_out");
  } finally {
    if (h) await h.handler.stopScheduleBatchDispatcher({ timeoutMs: 1000 });
    await deleteApp(app);
  }
});

test("Firestore emulator preserves callback evidence through duplicate, delayed, and interrupted provider responses", { skip: !firestoreEmulatorAvailable }, async () => {
  await clearFirestoreEmulator();
  const projectId = firestoreEmulatorProjectId;
  const app = initializeApp({ projectId }, `notification-callback-race-${randomUUID()}`);
  const db = getFirestore(app);
  let callbackUrl = "";
  let webhook;
  let h;
  const invokeCallback = async (status) => {
    const res = h.makeResponse();
    await webhook({
      headers: { "x-twilio-signature": "emulator-test" },
      body: { MessageSid: "SM_emulator_callback", MessageStatus: status, To: h.phoneNumber,
        From: h.storeFor("churchMessagingConfigs").get(h.churchId).senderPhoneNumber,
        AccountSid: h.storeFor("churchMessagingConfigs").get(h.churchId).twilioAccountSid,
        MessagingServiceSid: h.storeFor("churchMessagingConfigs").get(h.churchId).messagingServiceId },
    }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.payload.success, true);
    return res.payload;
  };
  try {
    h = createHarness({
      firestoreDb: db,
      providerSend: async ({ statusCallbackUrl }) => {
        callbackUrl = statusCallbackUrl;
        await invokeCallback("delivered");
        throw Object.assign(new Error("Provider response was interrupted after acceptance."), { code: "ECONNRESET" });
      },
    });
    await h.seedFirestore();
    webhook = createSmsStatusWebhookHandler({
      queryDocs: async () => [],
      getDoc: h.getDoc,
      requireFirestore: () => db,
      COLLECTIONS: { smsDeliveryAttempts: "smsDeliveryAttempts", notificationIntents: "notificationIntents",
        notificationDeliveryFences: "notificationDeliveryFences" },
      setDoc: async () => undefined,
      nowIso: () => new Date().toISOString(),
      validateSignature: () => true,
      normalizeStatus: (value) => String(value || "").toLowerCase(),
      getCallbackUrl: () => callbackUrl,
      getAuthToken: () => "AC1",
    });
    const { intent } = await h.preview();
    const send = await h.send(intent.intentId);
    assert.equal(send.statusCode, 200, "the callback confirms acceptance despite the lost provider response");
    assert.equal(send.payload.success, true);
    assert.equal(send.payload.attempt.status, "delivered");
    assert.equal(h.providerCalls, 1);

    const duplicate = await invokeCallback("delivered");
    assert.equal(duplicate.updated, false, "a duplicate callback is idempotent");
    const delayed = await invokeCallback("sent");
    assert.equal(delayed.updated, false, "a delayed lower-rank callback cannot overwrite delivered state");

    const savedIntent = await db.collection("notificationIntents").doc(intent.intentId).get();
    assert.equal(savedIntent.data().status, "sent");
    const attempts = await db.collection("smsDeliveryAttempts").where("notificationIntentId", "==", intent.intentId).get();
    assert.equal(attempts.size, 1);
    assert.equal(attempts.docs[0].data().status, "delivered");
    assert.equal(attempts.docs[0].data().providerMessageId, "SM_emulator_callback");

    const restarted = createHarness({ firestoreDb: db });
    restarted.storeFor("notificationIntents").set(intent.intentId, savedIntent.data());
    const retry = await restarted.send(intent.intentId);
    assert.equal(retry.statusCode, 409);
    assert.equal(restarted.providerCalls, 0, "accepted work remains fenced after process restart");
  } finally {
    await deleteApp(app);
  }
});

test("compact personal SMS binds the reviewed URL/body to the provider and requires fresh review after replacement", async () => {
  for (const replaced of [false, true]) {
    let h;
    let active = true;
    const delivered = [];
    const url = `https://www.worshipsync.net/s#v_${"x".repeat(32)}`;
    const expiresAt = Date.now() + 90 * 24 * 60 * 60 * 1000;
    h = createHarness({ firestore: true, scheduleBulkDispatchReady: true,
      providerSend: async (input) => { delivered.push(input); return { providerMessageId: "SM_personal", status: "accepted" }; },
      resolveScheduleNotificationContext: async (intent, options = {}) => {
        if (!active || (options.responseUrlOverride && options.responseUrlOverride !== url)) {
          throw Object.assign(new Error("Personal access changed. Review again."), { statusCode: 409 });
        }
        return { schedule: h.schedule, member: h.member, church: { name: "First Church" },
          assignments: getScheduleMemberAssignments({ schedule: h.schedule, memberId: intent.memberId, positions: [...h.storeFor("teamPositions").values()] }),
          serviceTimeZone: "UTC", responseUrl: url, personalAccessExpiresAt: expiresAt };
      },
    });
    h.schedule.published = true;
    const upcomingNovember = new Date();
    upcomingNovember.setUTCMonth(10, 1);
    upcomingNovember.setUTCHours(10, 0, 0, 0);
    if (upcomingNovember.getTime() <= Date.now()) upcomingNovember.setUTCFullYear(upcomingNovember.getUTCFullYear() + 1);
    const novemberYear = upcomingNovember.getUTCFullYear();
    h.schedule.startDate = `${novemberYear}-11-01`; h.schedule.endDate = `${novemberYear}-11-30`;
    h.schedule.occurrences = h.schedule.occurrences.map((occurrence) => ({ ...occurrence, startsAt: upcomingNovember.toISOString() }));
    h.schedule.assignments = { occ_1: { "position::0": h.member.memberId } };
    const preparedResponse = h.makeResponse();
    await h.handler.prepareScheduleInitialSmsBatch({ params: { churchId: h.churchId, scheduleId: h.schedule.scheduleId },
      body: { memberIds: [h.member.memberId] } }, preparedResponse);
    assert.equal(preparedResponse.statusCode, 200, JSON.stringify(preparedResponse.payload));
    const batch = preparedResponse.payload.batch;
    const persisted = h.storeFor("notificationIntents").get(batch.intentIds[0]);
    const exactBody = persisted.message;
    assert.match(exactBody, /Your November volunteer schedule is ready/);
    assert.ok(exactBody.includes(url));
    assert.ok(!JSON.stringify(batch).includes(url));
    assert.equal(batch.recipients[0].segmentCount, measureSmsMessage(exactBody).segmentCount);
    active = !replaced;
    const approval = await h.dispatch(batch.batchId);
    if (replaced) {
      assert.equal(approval.statusCode, 409);
      assert.equal(delivered.length, 0);
    } else {
      assert.equal(approval.statusCode, 200);
      for (let attempt = 0; attempt < 100 && !delivered.length; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 5));
      assert.equal(delivered.length, 1);
      assert.equal(delivered[0].body, exactBody);
      await h.dispatch(batch.batchId);
      assert.equal(delivered.length, 1);
    }
    await h.handler.stopScheduleBatchDispatcher();
  }
});
