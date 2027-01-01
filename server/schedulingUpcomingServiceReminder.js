import { randomUUID } from "node:crypto";
import { resolveOccurrenceIdentity } from "../shared/teamScheduleOccurrences.ts";
import { readAssignmentCellHolderId, readAssignmentResponse } from "./scheduleResponses.js";
import { schedulingSettingsIdFor } from "./schedulingCycles.js";
import {
  acceptScheduleAssignmentEmail,
  claimScheduleAssignmentEmail,
  confirmScheduleAssignmentEmailDispatch,
  finishScheduleAssignmentEmail,
  isScheduleAssignmentCoverageAccepted,
  scheduleAssignmentCoverageRows,
  scheduleAssignmentEmailIdentity,
} from "./scheduleAssignmentEmailDelivery.js";
import { recoverExpiredSchedulingEmailLease, suppressUnclaimedSchedulingEmail } from "./schedulingEmailIntentLifecycle.js";
import { evaluateUpcomingServiceReminderSpacing, resolveUpcomingServiceReminderAuthorization,
  upcomingServiceReminderDeliveryDeadlineAt, upcomingServiceReminderDeliveryWindowOpen,
  upcomingServiceReminderDueAt } from "./schedulingUpcomingServiceReminderPolicy.js";

const PURPOSE = "upcoming_service_reminder";
const COVERAGE_EVENT = "schedule.upcoming_service_reminder";
const SMS_COVERAGE_EVENT = `${COVERAGE_EVENT}.sms`;
const MAX_SLOTS = 80;
const SEND_LEASE_MS = 5 * 60_000;
const SAFE_RETRY_WINDOW_MS = 23 * 60 * 60_000;
const SPACING_MS = 24 * 60 * 60_000;
const MAX_RELATED_INITIAL_INTENTS = 100;
const MAX_RELATED_COVERAGE_READS = 200;
const INITIAL_ASSIGNMENT_EVENT = "schedule.assigned";
const CONFIRMATION_FOLLOW_UP_EVENT = "schedule.assignment_confirmation_follow_up";
const clean = (value) => String(value ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
const validEmail = (value) => {
  const email = String(value || "").trim().toLowerCase();
  return email && email.length <= 320 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "";
};
const stableValue = (value) => Array.isArray(value) ? value.map(stableValue) : value && typeof value === "object"
  ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])])) : value;
const coverageIdsFor = (coverageByCell, cellKey) => {
  const value = coverageByCell?.[cellKey];
  return [...new Set((Array.isArray(value) ? value : [value]).filter(Boolean).map(String))];
};

const resolveTimingChange = ({ action, defaults, override, church, now }) => {
  const dueMs = Date.parse(action.dueAt || "");
  if (!Number.isFinite(dueMs) || !action.currentAuthorizedDueAt) return null;
  const defaultsTimingAt = defaults.upcomingServiceReminderTimingUpdatedAt || defaults.updatedAt || defaults.createdAt || "";
  const teamTimingAt = override?.upcomingServiceReminderTimingUpdatedAt || override?.updatedAt || override?.createdAt || "";
  const changedSinceDiscovery = (current, previous) => {
    const currentMs = Date.parse(current || "");
    const previousMs = Date.parse(previous || "");
    return Number.isFinite(currentMs) && Number.isFinite(previousMs) && currentMs > previousMs && currentMs <= dueMs;
  };
  if (!changedSinceDiscovery(defaultsTimingAt, action.settingsTimingUpdatedAt) &&
      !changedSinceDiscovery(teamTimingAt, action.teamSettingsTimingUpdatedAt)) return null;
  const authorization = resolveUpcomingServiceReminderAuthorization({ defaults, override, dueAt: action.currentAuthorizedDueAt });
  const currentDueAt = upcomingServiceReminderDueAt({ serviceDate: action.serviceDate, leadDays: authorization.leadDays,
    localTime: defaults.settings?.localExecutionTime || "09:00", timeZone: church.serviceTimeZone || "UTC" });
  if (!currentDueAt) return { reviewRequired: true,
    reason: "The updated reminder timing does not resolve to a valid local delivery instant." };
  if (currentDueAt === action.currentAuthorizedDueAt) return null;
  return Date.parse(currentDueAt) > now().getTime()
    ? { retryAt: currentDueAt, reason: "Reminder timing changed before dispatch; the action will be refreshed for its new due time." }
    : { movedIntoPast: true, reason: "Reminder timing changed before dispatch and moved the due time into the past; automatic catch-up is not authorized." };
};

/** One action covers one volunteer and one canonical logical service occurrence. */
export const createSchedulingUpcomingServiceReminderOperation = ({
  COLLECTIONS, requireFirestore, getDoc, getUserByUid, getMembershipForUser,
  normalizeEmail, resolveMemberAddress, normalizeNotificationPreferences,
  isNotificationEnabled, hashValue, isValidPortableTimeZone, sendEmail,
  emailDeliveryConfigured, automaticEmailDeliveryEnabled, renderScheduleAssignmentEmail,
  buildAssignmentResponseUrl, dispatchSchedulingSms = async () => ({ blocked: true,
    reason: "Automatic assignment SMS delivery is unavailable." }), appBaseUrl,
}) => {
  const stamp = (now) => now().toISOString();
  const actionRefFor = (db, action) => db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId);
  const get = async (collection, id) => id ? getDoc(collection, id) : null;
  const reminderRows = ({ db, action, email, slots, event = COVERAGE_EVENT, schedule = null }) => scheduleAssignmentCoverageRows({
    churchId: action.churchId, scheduleId: action.scheduleId, recipientEmail: email,
    memberId: action.recipientId, slots: slots.map((slot) => ({ ...slot,
      coverageOccurrenceId: action.logicalOccurrenceId })), hashValue, collections: COLLECTIONS,
    db, event, coverageRecipient: action.recipientId, schedule,
  });
  const identityFor = ({ action, email, slots }) => scheduleAssignmentEmailIdentity({
    churchId: action.churchId, scheduleId: action.scheduleId, memberId: action.recipientId, email,
    purpose: PURPOSE, hashValue,
    slots: slots.map((slot) => ({ occurrenceId: action.logicalOccurrenceId, cellKey: slot.cellKey })),
  });
  const actionClaimIsCurrent = (saved, claimToken, now) => saved?.state === "claimed" &&
    saved.claimToken === claimToken && Date.parse(saved.claimExpiresAt || "") > now().getTime();

  const readRelatedCoverage = async ({ db, action, schedule, memberId, slots, email, transaction = null }) => {
    const activeCellKeys = new Set(slots.map((slot) => slot.cellKey));
    const allowedOccurrencesByCell = new Map([...activeCellKeys].map((key) => [key, new Set()]));
    const occurrences = (schedule.occurrences || []).filter((occurrence) => {
      const identity = resolveOccurrenceIdentity(occurrence, action.serviceTimeZone);
      return identity?.logicalOccurrenceId === action.logicalOccurrenceId &&
        JSON.stringify(identity.serviceIds) === JSON.stringify(action.serviceIds || []) &&
        (identity.groupId || null) === (action.groupId || null);
    });
    for (const occurrence of occurrences) {
      for (const cellKey of activeCellKeys) {
        if (readAssignmentCellHolderId(schedule.assignments?.[occurrence.occurrenceId]?.[cellKey]) === memberId) {
          allowedOccurrencesByCell.get(cellKey).add(occurrence.occurrenceId);
        }
      }
    }
    const candidateById = new Map();
    const addCandidate = (id, event, cellKey, occurrenceId = "", acceptedAt = "", assignmentGeneration = "",
      assignmentCreatedAt = "") => {
      if (!id || !activeCellKeys.has(cellKey)) return;
      const allowed = allowedOccurrencesByCell.get(cellKey);
      if (occurrenceId && !allowed?.has(occurrenceId)) return;
      const current = candidateById.get(String(id)) || { id: String(id), event, cellKey, acceptedAt: "" };
      if (current.event !== event || current.cellKey !== cellKey) return;
      if (current.assignmentGeneration && assignmentGeneration && current.assignmentGeneration !== assignmentGeneration) return;
      if (acceptedAt && (!current.acceptedAt || Date.parse(acceptedAt) > Date.parse(current.acceptedAt))) current.acceptedAt = acceptedAt;
      candidateById.set(String(id), { ...current, ...(occurrenceId ? { occurrenceId } : {}),
        ...(assignmentGeneration ? { assignmentGeneration, assignmentCreatedAt } : {}) });
    };
    for (const [cellKey] of Object.entries(action.initialCoverageByCell || {})) {
      if (!activeCellKeys.has(cellKey)) continue;
      for (const id of coverageIdsFor(action.initialCoverageByCell, cellKey)) addCandidate(id, INITIAL_ASSIGNMENT_EVENT, cellKey);
    }
    for (const [cellKey] of Object.entries(action.followUpCoverageByCell || {})) {
      if (!activeCellKeys.has(cellKey)) continue;
      for (const id of coverageIdsFor(action.followUpCoverageByCell, cellKey)) addCandidate(id, CONFIRMATION_FOLLOW_UP_EVENT, cellKey);
    }

    const initialIntentQuery = db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", action.churchId)
      .where("sourceId", "==", action.scheduleId)
      .where("sourceType", "==", "team_schedule")
      .where("recipientId", "==", memberId)
      .where("intentType", "==", "schedule_assignment_email_notification")
      .where("channel", "==", "email")
      .limit(MAX_RELATED_INITIAL_INTENTS + 1);
    const initialSmsIntentQuery = db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", action.churchId)
      .where("sourceId", "==", action.scheduleId)
      .where("sourceType", "==", "team_schedule")
      .where("memberId", "==", memberId)
      .where("intentType", "==", "schedule_initial_notification")
      .where("channel", "==", "sms")
      .limit(MAX_RELATED_INITIAL_INTENTS + 1);
    const confirmationSmsIntentQuery = db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", action.churchId)
      .where("sourceId", "==", action.scheduleId)
      .where("sourceType", "==", "team_schedule")
      .where("memberId", "==", memberId)
      .where("intentType", "==", "assignment_confirmation_follow_up")
      .where("channel", "==", "sms")
      .limit(MAX_RELATED_INITIAL_INTENTS + 1);
    const [initialIntentSnapshot, initialSmsIntentSnapshot, confirmationSmsIntentSnapshot] = await Promise.all([
      initialIntentQuery, initialSmsIntentQuery, confirmationSmsIntentQuery,
    ]
      .map((query) => transaction ? transaction.get(query) : query.get()));
    if (initialIntentSnapshot.size + initialSmsIntentSnapshot.size + confirmationSmsIntentSnapshot.size > MAX_RELATED_INITIAL_INTENTS) return {
      overflow: true,
      reason: "This volunteer has more than 100 accepted initial schedule records for this schedule; review notification history before preparing a reminder.",
    };
    for (const document of initialIntentSnapshot.docs) {
      const intent = document.data();
      if (intent.churchId !== action.churchId || intent.scheduleId !== action.scheduleId ||
          intent.recipientId !== memberId || intent.intentType !== "schedule_assignment_email_notification" ||
          intent.channel !== "email") continue;
      for (const coverage of intent.assignmentCoverage || []) {
        const cellKey = String(coverage?.cellKey || "");
        const occurrenceId = String(coverage?.coverageOccurrenceId || coverage?.occurrenceId || "");
        if (intent.coverageEvent && intent.coverageEvent !== INITIAL_ASSIGNMENT_EVENT) continue;
        addCandidate(coverage?.id, INITIAL_ASSIGNMENT_EVENT, cellKey, occurrenceId,
          intent.status === "sent" ? intent.providerAcceptedAt || intent.sentAt || "" : "",
          coverage?.assignmentGeneration || "", coverage?.assignmentCreatedAt || "");
      }
    }
    for (const document of initialSmsIntentSnapshot.docs) {
      const intent = document.data();
      if (intent.churchId !== action.churchId || intent.sourceId !== action.scheduleId ||
          intent.sourceType !== "team_schedule" || intent.memberId !== memberId ||
          intent.intentType !== "schedule_initial_notification" || intent.channel !== "sms") continue;
      for (const coverage of intent.assignmentCoverage || []) {
        const cellKey = String(coverage?.cellKey || "");
        const occurrenceId = String(coverage?.occurrenceId || "");
        if (intent.status !== "sent" || !activeCellKeys.has(cellKey)) continue;
        addCandidate(coverage?.id, INITIAL_ASSIGNMENT_EVENT, cellKey, occurrenceId,
          intent.providerAcceptedAt || intent.sentAt || "", coverage?.assignmentGeneration || "",
          coverage?.assignmentCreatedAt || "");
      }
    }
    for (const document of confirmationSmsIntentSnapshot.docs) {
      const intent = document.data();
      if (intent.churchId !== action.churchId || intent.sourceId !== action.scheduleId ||
          intent.sourceType !== "team_schedule" || intent.memberId !== memberId ||
          intent.intentType !== "assignment_confirmation_follow_up" || intent.channel !== "sms") continue;
      const event = intent.automaticAuthorization?.coverageEvent || `${CONFIRMATION_FOLLOW_UP_EVENT}.sms`;
      if (intent.status !== "sent" || event !== `${CONFIRMATION_FOLLOW_UP_EVENT}.sms`) continue;
      for (const coverage of intent.assignmentCoverage || []) {
        const cellKey = String(coverage?.cellKey || "");
        const occurrenceId = String(coverage?.occurrenceId || "");
        addCandidate(coverage?.id, event, cellKey, occurrenceId,
          intent.providerAcceptedAt || intent.sentAt || "", coverage?.assignmentGeneration || "",
          coverage?.assignmentCreatedAt || "");
      }
    }
    const followUpRows = [];
    for (const [cellKey, occurrenceIds] of allowedOccurrencesByCell) {
      for (const occurrenceId of occurrenceIds) {
        const assignmentCreatedAt = String(schedule.primaryAssignmentCreatedAt?.[occurrenceId]?.[cellKey] || "");
        followUpRows.push({ occurrenceId, cellKey, coverageOccurrenceId: occurrenceId,
          ...(assignmentCreatedAt ? { assignmentCreatedAt,
            assignmentGeneration: hashValue(JSON.stringify([memberId, assignmentCreatedAt])) } : {}) });
      }
    }
    const derivedFollowUpRows = scheduleAssignmentCoverageRows({ db, collections: COLLECTIONS,
      churchId: action.churchId, scheduleId: action.scheduleId, recipientEmail: email, memberId,
      slots: followUpRows, hashValue, event: CONFIRMATION_FOLLOW_UP_EVENT, coverageRecipient: memberId, schedule });
    for (const row of derivedFollowUpRows) addCandidate(row.id, CONFIRMATION_FOLLOW_UP_EVENT, row.cellKey,
      row.occurrenceId, "", row.assignmentGeneration || "", row.assignmentCreatedAt || "");
    const derivedFollowUpSmsRows = scheduleAssignmentCoverageRows({ db, collections: COLLECTIONS,
      churchId: action.churchId, scheduleId: action.scheduleId, recipientEmail: memberId, memberId,
      slots: followUpRows, hashValue, event: `${CONFIRMATION_FOLLOW_UP_EVENT}.sms`, coverageRecipient: memberId, schedule });
    for (const row of derivedFollowUpSmsRows) addCandidate(row.id, `${CONFIRMATION_FOLLOW_UP_EVENT}.sms`,
      row.cellKey, row.occurrenceId, "", row.assignmentGeneration || "", row.assignmentCreatedAt || "");
    if (candidateById.size > MAX_RELATED_COVERAGE_READS) return {
      overflow: true,
      reason: "Related delivery history for this volunteer exceeds the 200-record safe reminder check; review the schedule email history.",
    };
    const evidenceRows = [...candidateById.values()];
    const snapshots = await Promise.all(evidenceRows.map(({ id }) => {
      const ref = db.collection(COLLECTIONS.notificationDeliveries).doc(id);
      return transaction ? transaction.get(ref) : ref.get();
    }));
    const byCell = new Map([...activeCellKeys].map((key) => [key, []]));
    evidenceRows.forEach((candidate, index) => {
      const snapshot = snapshots[index];
      if (!snapshot.exists) return;
      const row = snapshot.data();
      const expectedOccurrences = allowedOccurrencesByCell.get(candidate.cellKey);
      const exactCoverage = [...(expectedOccurrences || [])].some((occurrenceId) => {
        if (row.occurrence !== `${occurrenceId}#${candidate.cellKey}`) return false;
        const currentCreatedAt = String(schedule.primaryAssignmentCreatedAt?.[occurrenceId]?.[candidate.cellKey] || "");
        const sourceGeneration = candidate.assignmentGeneration || row.assignmentGeneration || "";
        const sourceCreatedAt = candidate.assignmentCreatedAt || row.assignmentCreatedAt || "";
        if (!sourceGeneration) return !currentCreatedAt && !row.assignmentGeneration;
        return Boolean(currentCreatedAt && sourceCreatedAt === currentCreatedAt &&
          sourceGeneration === hashValue(JSON.stringify([memberId, currentCreatedAt])) &&
          (!row.assignmentGeneration || row.assignmentGeneration === sourceGeneration));
      });
      if (row.churchId !== action.churchId || row.subject !== action.scheduleId || row.event !== candidate.event || !exactCoverage ||
          !isScheduleAssignmentCoverageAccepted(row, memberId)) return;
      const timestamp = candidate.acceptedAt ||
        ((row.recipientId || row.memberId) === memberId ? row.providerAcceptedAt || row.sentAt || "" : "");
      byCell.get(candidate.cellKey).push({ event: candidate.event, acceptedAt: timestamp, row });
    });
    return { byCell, overflow: false };
  };

  const readAuthorization = async ({ db, action, claimToken, now, knownIntent = null, channel = "email" }) => {
    const [church, defaults, team, override, savedAction, schedule, member] = await Promise.all([
      get(COLLECTIONS.churches, action.churchId),
      get(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId: action.churchId })),
      get(COLLECTIONS.teams, action.teamId),
      get(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId: action.churchId, teamId: action.teamId })),
      get(COLLECTIONS.teamSchedulingActions, action.actionId),
      get(COLLECTIONS.teamSchedules, action.scheduleId),
      get(COLLECTIONS.teamRosterMembers, action.recipientId),
    ]);
    if (!actionClaimIsCurrent(savedAction, claimToken, now)) return { eligible: false, claimLost: true,
      reason: "The service reminder claim is no longer current." };
    if (!church || church.archivedAt || (church.status && church.status !== "active") ||
        !team || team.churchId !== action.churchId || team.archivedAt ||
        !schedule || schedule.churchId !== action.churchId || schedule.teamId !== action.teamId ||
        schedule.archivedAt || schedule.published !== true || !schedule.publishedAt ||
        schedule.publishedAt !== action.publicationAt) return { eligible: false, obsolete: true,
      reason: "The schedule is no longer actively published for this team." };
    const effectiveAuthorization = resolveUpcomingServiceReminderAuthorization({ defaults, override, dueAt: action.dueAt });
    const requestedChannels = action.selectedChannels || { email: true, sms: false };
    const selectedChannels = {
      email: requestedChannels.email === true && effectiveAuthorization.selectedChannels?.email === true,
      sms: requestedChannels.sms === true && effectiveAuthorization.selectedChannels?.sms === true,
    };
    if (!defaults || (!selectedChannels.email && !selectedChannels.sms) ||
        defaults.automaticUpcomingServiceRemindersActivatedAt !== action.reminderActivationBoundaryAt ||
        defaults.availabilityAutomationActivatedAt !== action.automationActivationBoundaryAt ||
        (selectedChannels.email && defaults.availabilityEmailDeliveryActivatedAt !== action.emailActivationBoundaryAt) ||
        (selectedChannels.sms && defaults.automaticSmsDeliveryActivatedAt !== action.automaticSmsActivationBoundaryAt) ||
        Number(defaults.upcomingServiceReminderNotificationChannelRevision || 0) !== Number(action.channelSettingsRevision || 0) ||
        Number(override?.upcomingServiceReminderNotificationChannelRevision || 0) !== Number(action.teamChannelSettingsRevision || 0) ||
        (override?.automaticUpcomingServiceRemindersMode || "inherit") !== action.teamReminderMode ||
        (override?.automaticUpcomingServiceRemindersActivatedAt || defaults.automaticUpcomingServiceRemindersActivatedAt) !== action.teamActivationBoundaryAt) {
      return { eligible: false, obsolete: true, reason: "Upcoming service reminder authorization changed." };
    }
    if (!isValidPortableTimeZone(church.serviceTimeZone) || church.serviceTimeZone !== action.serviceTimeZone) {
      return { eligible: false, reviewRequired: true, reason: "The church timezone changed or is invalid." };
    }
    const knownIntentId = knownIntent?.id || knownIntent?.intentId || "";
    const reminderIntent = knownIntentId === savedAction.reminderIntentId ? knownIntent :
      savedAction.reminderIntentId ? await get(COLLECTIONS.notificationIntents, savedAction.reminderIntentId) : null;
    if (!reminderIntent?.providerDispatchClaimedAt) {
      const timingChange = resolveTimingChange({ action: savedAction, defaults, override, church, now });
      if (timingChange?.reviewRequired) return { eligible: false, reviewRequired: true, reason: timingChange.reason };
      if (timingChange?.retryAt) return { eligible: false, waitingForTimingRefresh: true,
        retryAt: timingChange.retryAt, reason: timingChange.reason };
      if (timingChange?.movedIntoPast) return { eligible: false, timingMovedIntoPast: true, reason: timingChange.reason };
    }
    const memberId = action.recipientId;
    if (!member || member.churchId !== action.churchId || member.archivedAt ||
        ["inactive", "archived"].includes(member.status) || !Array.isArray(team.memberIds) ||
        !team.memberIds.includes(memberId) || (member.teamMemberships?.[action.teamId] &&
          (member.teamMemberships[action.teamId].active === false || member.teamMemberships[action.teamId].status === "inactive"))) {
      return { eligible: false, obsolete: true, reason: "The volunteer is no longer active on this team." };
    }
    let user = null;
    if (member.userId) {
      const [membership, currentUser] = await Promise.all([
        getMembershipForUser(member.userId, action.churchId), getUserByUid(member.userId),
      ]);
      if (!membership || membership.status !== "active" || !currentUser || currentUser.disabled === true ||
          currentUser.disabledAt || currentUser.archivedAt || !isNotificationEnabled("scheduleAssignments",
            normalizeNotificationPreferences(membership.notifications).scheduleAssignments)) {
        return { eligible: false, obsolete: true, reason: "The volunteer account or schedule email preference is no longer eligible." };
      }
      user = currentUser;
    }
    const address = resolveMemberAddress(member, () => ({ email: user?.primaryEmail || user?.email || "" }));
    const email = validEmail(normalizeEmail(address?.email || ""));
    const emailEligible = Boolean(address?.reachable && email);

    const requestedCellKeys = new Set((action.authorizedCellKeys || []).map(String));
    if (!requestedCellKeys.size || requestedCellKeys.size > MAX_SLOTS) return { eligible: false, reviewRequired: true,
      reason: "The service reminder assignment set exceeds the safe limit." };
    const occurrenceRows = (schedule.occurrences || []).map((occurrence) => ({
      occurrence, identity: resolveOccurrenceIdentity(occurrence, church.serviceTimeZone),
    })).filter(({ identity }) => identity?.logicalOccurrenceId === action.logicalOccurrenceId &&
      JSON.stringify(identity.serviceIds) === JSON.stringify(action.serviceIds || []) &&
      (identity.groupId || null) === (action.groupId || null));
    if (!occurrenceRows.length) return { eligible: false, obsolete: true,
      reason: "The service occurrence was removed or changed." };
    const validServiceStarts = occurrenceRows.map(({ occurrence }) => Date.parse(occurrence.startsAt || "")).filter(Number.isFinite);
    if (!validServiceStarts.length) return { eligible: false, obsolete: true,
      reason: "The service occurrence has no valid start time." };
    const serviceStartAt = new Date(Math.min(...validServiceStarts)).toISOString();
    const deliveryDeadlineAt = upcomingServiceReminderDeliveryDeadlineAt({ dueAt: action.dueAt, serviceStartAt });
    if (!upcomingServiceReminderDeliveryWindowOpen({ dueAt: action.dueAt, serviceStartAt, now: now() })) {
      return { eligible: false, expired: true, deliveryDeadlineAt,
        reason: "The reminder delivery window has closed; no new provider request may be started." };
    }
    const occurrenceById = new Map(occurrenceRows.map(({ occurrence }) => [occurrence.occurrenceId, occurrence]));
    const candidates = [];
    for (const [occurrenceId, cells] of Object.entries(schedule.assignments || {})) {
      const occurrence = occurrenceById.get(occurrenceId);
      if (!occurrence) continue;
      const identity = resolveOccurrenceIdentity(occurrence, church.serviceTimeZone);
      if (identity?.logicalOccurrenceId !== action.logicalOccurrenceId) continue;
      const startsAt = Date.parse(occurrence.startsAt || "");
      if (!Number.isFinite(startsAt) || startsAt <= now().getTime()) continue;
      for (const [cellKey, cell] of Object.entries(cells || {})) {
        if (!requestedCellKeys.has(cellKey) || readAssignmentCellHolderId(cell) !== memberId) continue;
        const positionId = String(cellKey).split("::")[0];
        const response = readAssignmentResponse(schedule.responses?.[occurrenceId]?.[cellKey], memberId).response;
        if (response === "declined") continue;
        const assignmentCreatedAt = String(schedule.primaryAssignmentCreatedAt?.[occurrenceId]?.[cellKey] || "");
        candidates.push({ occurrenceId, cellKey, cell, occurrence, positionId, response,
          responseRecord: schedule.responses?.[occurrenceId]?.[cellKey] || null,
          ...(assignmentCreatedAt ? { assignmentCreatedAt,
            assignmentGeneration: hashValue(JSON.stringify([memberId, assignmentCreatedAt])) } : {}) });
      }
    }
    const positionIds = [...new Set(candidates.map((slot) => slot.positionId))];
    const positions = await Promise.all(positionIds.map((id) => get(COLLECTIONS.teamPositions, id)));
    const positionById = new Map(positionIds.map((id, index) => [id, positions[index]]).filter(([, row]) => Boolean(row)));
    const uniqueSlotMap = new Map();
    for (const slot of candidates) {
      const next = { ...slot, position: positionById.get(slot.positionId) };
      const previous = uniqueSlotMap.get(slot.cellKey);
      if (!previous || (next.response === "pending" && previous.response !== "pending") ||
          Date.parse(next.occurrence.startsAt || "") < Date.parse(previous.occurrence.startsAt || "")) {
        uniqueSlotMap.set(slot.cellKey, { ...previous, ...next,
          response: next.response === "pending" || previous?.response === "pending" ? "pending" : "accepted" });
      } else if (next.response === "pending") previous.response = "pending";
    }
    const uniqueSlots = [...uniqueSlotMap.values()].filter((slot) => slot.position &&
      slot.position.churchId === action.churchId && slot.position.teamId === action.teamId && !slot.position.archivedAt);
    if (!uniqueSlots.length) return { eligible: false, obsolete: true,
      reason: "No current upcoming assignments remain eligible." };
    if (uniqueSlots.length > MAX_SLOTS) return { eligible: false, reviewRequired: true,
      reason: "The service reminder contains too many assignment positions." };

    const rows = reminderRows({ db, action, email, slots: uniqueSlots, schedule,
      event: channel === "sms" ? SMS_COVERAGE_EVENT : COVERAGE_EVENT });
    const [reminderSnapshots, relatedCoverage] = await Promise.all([
      Promise.all(rows.map((row) => row.ref.get())),
      readRelatedCoverage({ db, action, schedule, memberId, slots: uniqueSlots, email }),
    ]);
    if (relatedCoverage.overflow) return { eligible: false, reviewRequired: true,
      reason: relatedCoverage.reason };
    const covered = [];
    let retryAt = "";
    let spacingSuppressedCount = 0;
    const nowMs = now().getTime();
    for (let index = 0; index < uniqueSlots.length; index += 1) {
      const slot = uniqueSlots[index];
      const reminderAccepted = isScheduleAssignmentCoverageAccepted(
        reminderSnapshots[index].exists ? reminderSnapshots[index].data() : null, memberId);
      if (reminderAccepted) continue;
      const relatedRows = relatedCoverage.byCell.get(slot.cellKey) || [];
      if (slot.response === "pending") {
        const hasInitialEvidence = relatedRows.some((row) => row.event === INITIAL_ASSIGNMENT_EVENT);
        if (!hasInitialEvidence) continue;
      }
      const latestRelated = relatedRows.filter((row) => ![COVERAGE_EVENT, SMS_COVERAGE_EVENT].includes(row.event) &&
        Number.isFinite(Date.parse(row.acceptedAt || "")))
        .sort((left, right) => Date.parse(right.acceptedAt) - Date.parse(left.acceptedAt))[0];
      const spacing = evaluateUpcomingServiceReminderSpacing({ acceptedAt: latestRelated?.acceptedAt,
        now: now(), serviceStartAt: slot.occurrence.startsAt, minimumSpacingMs: SPACING_MS });
      if (!spacing.eligible) {
        if (spacing.suppressed) spacingSuppressedCount += 1;
        if (spacing.retryAt && (!retryAt || Date.parse(spacing.retryAt) > Date.parse(retryAt))) retryAt = spacing.retryAt;
        continue;
      }
      covered.push(slot);
    }
    if (retryAt && Date.parse(retryAt) >= Date.parse(deliveryDeadlineAt)) return { eligible: false,
      expired: true, deliveryDeadlineAt, reason: "Related delivery spacing extends beyond the reminder delivery deadline." };
    if (retryAt) return { eligible: false, waitingForSpacing: true, retryAt,
      reason: "A related automatic email was accepted within the last 24 hours." };
    if (!covered.length) return { eligible: false, obsolete: true, spacingSuppressedCount,
      reason: spacingSuppressedCount ? "The service is within 24 hours and a related automatic email was sent recently." :
        "No assignment remains eligible for a reminder." };
    const firstName = clean(member.firstName || "").split(/\s+/)[0];
    return { eligible: true, action: savedAction, church, defaults, override, team, schedule, member, email,
      firstName, slots: covered, allSlots: uniqueSlots, emailEligible,
      selectedChannels: { email: selectedChannels.email && emailEligible, sms: selectedChannels.sms },
      messageSourceFingerprint: hashValue(JSON.stringify(stableValue({
        churchName: church.name || "", teamName: team.name || "", firstName, email,
        slots: covered.map((slot) => [slot.occurrenceId, slot.cellKey, slot.occurrence.startsAt,
          slot.occurrence.name, slot.position.name || slot.position.label, slot.response, slot.assignmentGeneration || ""]),
      }))), spacingRetryAt: retryAt, spacingSuppressedCount, serviceStartAt, deliveryDeadlineAt };
  };

  const makeMessage = async ({ current, action, intent, now, slots }) => {
    const byCell = new Map();
    for (const slot of slots) {
      const key = slot.cellKey;
      const previous = byCell.get(key);
      const whenValue = Date.parse(slot.occurrence.startsAt || "");
      const assignment = previous || { serviceName: clean(slot.occurrence.name) || "Service",
        startsAt: slot.occurrence.startsAt, positionNames: [], responseStatus: slot.response };
      assignment.positionNames.push(clean(slot.position.name || slot.position.label) || "Volunteer position");
      if (!previous || (Number.isFinite(whenValue) && whenValue < Date.parse(previous.startsAt || ""))) {
        assignment.serviceName = clean(slot.occurrence.name) || "Service";
        assignment.startsAt = slot.occurrence.startsAt;
      }
      if (slot.response === "pending") assignment.responseStatus = "pending";
      byCell.set(key, assignment);
    }
    const assignments = [...byCell.values()].map((row) => {
      const date = new Date(row.startsAt);
      const when = Number.isFinite(date.getTime()) ? date.toLocaleString("en-US", {
        timeZone: current.church.serviceTimeZone, weekday: "long", month: "long", day: "numeric",
        year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
      }) : "Date and time to be confirmed";
      return { serviceName: row.serviceName, when, positionName: [...new Set(row.positionNames)].sort().join(", "),
        teamName: clean(current.team.name || ""), responseStatus: row.responseStatus };
    });
    const expiresAt = Date.parse(intent.createdAt || stamp(now)) + 120 * 24 * 60 * 60 * 1000;
    if (!Number.isFinite(expiresAt) || expiresAt <= now().getTime()) return null;
    const reviewUrl = buildAssignmentResponseUrl({ churchId: action.churchId,
      scheduleId: action.scheduleId, memberId: action.recipientId }, "", expiresAt);
    const rendered = await renderScheduleAssignmentEmail({
      churchName: clean(current.church.name) || "WorshipSync", memberFirstName: current.firstName,
      assignments, acceptUrl: "", declineUrl: "", reviewUrl, serviceReminder: true,
      scheduleUrl: `${appBaseUrl}/#/my-schedule`,
    });
    return { subject: assignments.some((row) => row.responseStatus === "pending")
      ? "Review your upcoming service assignment" : "Your upcoming service reminder", ...rendered };
  };

  const saveIntent = async ({ db, action, claimToken, identity, current, slots, runId, now }) => {
    const actionRef = actionRefFor(db, action);
    const ref = db.collection(COLLECTIONS.notificationIntents).doc(identity.intentId);
    const coverageRows = reminderRows({ db, action, email: current.email, slots, schedule: current.schedule });
    const slotSnapshotHash = hashValue(JSON.stringify(stableValue(slots.map((slot) => [slot.occurrenceId, slot.cellKey,
      slot.assignmentGeneration || ""]))));
    const contentSourceFingerprint = current.messageSourceFingerprint;
    return db.runTransaction(async (transaction) => {
      const [actionSnapshot, intentSnapshot] = await Promise.all([transaction.get(actionRef), transaction.get(ref)]);
      if (!actionSnapshot.exists || actionSnapshot.data().state !== "claimed" || actionSnapshot.data().claimToken !== claimToken) return { stale: true };
      const savedAction = actionSnapshot.data();
      if (savedAction.reminderIntentId && savedAction.reminderIntentId !== ref.id) {
        const previousRef = db.collection(COLLECTIONS.notificationIntents).doc(savedAction.reminderIntentId);
        const previousSnapshot = await transaction.get(previousRef);
        if (previousSnapshot.exists) {
          const previous = previousSnapshot.data();
          if (previous.providerDispatchClaimedAt || ["sending", "unknown", "review_required"].includes(previous.status)) return { conflict: true };
          if (["ready", "retryable_failure"].includes(previous.status)) transaction.set(previousRef, {
            status: "suppressed", suppressionReason: "recipient_contact_changed_before_provider_attempt",
            failureClassification: "destination_changed_before_provider_attempt", updatedAt: stamp(now),
          }, { merge: true });
        }
      }
      if (intentSnapshot.exists) {
        const existing = intentSnapshot.data();
        if (existing.churchId !== action.churchId || existing.teamId !== action.teamId ||
            existing.scheduleId !== action.scheduleId || existing.recipientId !== action.recipientId ||
            existing.intentType !== PURPOSE || existing.channel !== "email" ||
            existing.idempotencyKey !== identity.idempotencyKey ||
            existing.providerIdempotencyKey !== identity.providerIdempotencyKey) return { conflict: true };
        transaction.set(ref, { messageSourceFingerprint: contentSourceFingerprint,
          assignedSlotSnapshotHash: slotSnapshotHash, updatedAt: stamp(now) }, { merge: true });
      } else {
        transaction.create(ref, {
          churchId: action.churchId, teamId: action.teamId, scheduleId: action.scheduleId,
          sourceId: action.scheduleId, sourceType: "team_schedule", operationId: action.actionId,
          intentType: PURPOSE, channel: "email", recipientType: "roster_member", recipientId: action.recipientId,
          memberId: action.recipientId, recipientEmail: current.email, idempotencyKey: identity.idempotencyKey,
          providerIdempotencyKey: identity.providerIdempotencyKey, coverageHash: identity.coverageHash,
          coverageEvent: COVERAGE_EVENT, assignmentCoverage: coverageRows.map((row) => ({ id: row.id,
            occurrenceId: row.occurrenceId, coverageOccurrenceId: row.coverageOccurrenceId, cellKey: row.cellKey,
            ...(row.logicalOccurrenceId ? { logicalOccurrenceId: row.logicalOccurrenceId } : {}),
            ...(row.positionId ? { positionId: row.positionId } : {}),
            ...(row.assignmentGeneration ? { assignmentGeneration: row.assignmentGeneration,
              assignmentCreatedAt: row.assignmentCreatedAt } : {}) })),
          assignedSlotSnapshotHash: slotSnapshotHash, messageSourceFingerprint: contentSourceFingerprint,
          messageFingerprint: "", deliveryAuthorization: { kind: "automatic",
            activationBoundaryAt: action.activationBoundaryAt }, status: "ready", attemptCount: 0,
          createdByAutomation: true, createdByRunId: runId || null,
          createdAt: stamp(now), updatedAt: stamp(now),
        });
      }
      transaction.set(actionRef, { reminderIntentId: ref.id, updatedAt: stamp(now) }, { merge: true });
      return { ref, intentId: ref.id, coverageRows };
    });
  };

  const validateDispatch = async ({ db, transaction, action, claimToken, current, email, intentCreatedAt, expectedSlotKeys,
    expectedMessageFingerprint, now, coverageRows, providerAttempted = false,
    onReviewRequired = () => {}, onTimingChange = () => {}, onSpacing = () => {} }) => {
    const actionRef = actionRefFor(db, action);
    const refs = [
      actionRef,
      db.collection(COLLECTIONS.churches).doc(action.churchId),
      db.collection(COLLECTIONS.teams).doc(action.teamId),
      db.collection(COLLECTIONS.teamSchedules).doc(action.scheduleId),
      db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(schedulingSettingsIdFor({ churchId: action.churchId })),
      db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(schedulingSettingsIdFor({ churchId: action.churchId, teamId: action.teamId })),
      db.collection(COLLECTIONS.teamRosterMembers).doc(action.recipientId),
      ...coverageRows.map((row) => row.ref),
    ];
    const positionIds = [...new Set(expectedSlotKeys.map((key) => key.split("#")[1]?.split("::")[0]).filter(Boolean))];
    refs.push(...positionIds.map((id) => db.collection(COLLECTIONS.teamPositions).doc(id)));
    const memberSnapshot = await transaction.get(db.collection(COLLECTIONS.teamRosterMembers).doc(action.recipientId));
    const member = memberSnapshot.exists ? memberSnapshot.data() : null;
    if (member?.userId) refs.push(db.collection(COLLECTIONS.memberships).doc(`${action.churchId}_${member.userId}`),
      db.collection(COLLECTIONS.users).doc(member.userId));
    const uniqueRefs = [...new Map(refs.map((ref) => [ref.path, ref])).values()];
    const snapshots = await Promise.all(uniqueRefs.map((ref) => transaction.get(ref)));
    const values = new Map(uniqueRefs.map((ref, index) => [ref.path, snapshots[index].exists ? snapshots[index].data() : null]));
    values.set(db.collection(COLLECTIONS.teamRosterMembers).doc(action.recipientId).path, member);
    const read = (collection, id) => values.get(db.collection(collection).doc(id).path) || null;
    const church = read(COLLECTIONS.churches, action.churchId);
    const team = read(COLLECTIONS.teams, action.teamId);
    const schedule = read(COLLECTIONS.teamSchedules, action.scheduleId);
    const defaults = read(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId: action.churchId }));
    const override = read(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId: action.churchId, teamId: action.teamId }));
    const savedAction = read(COLLECTIONS.teamSchedulingActions, action.actionId);
    if (!church || church.archivedAt || (church.status && church.status !== "active") ||
        !team || team.archivedAt || team.churchId !== action.churchId ||
        !schedule || schedule.archivedAt || schedule.churchId !== action.churchId || schedule.teamId !== action.teamId ||
        schedule.published !== true || schedule.publishedAt !== action.publicationAt ||
        !defaults || !resolveUpcomingServiceReminderAuthorization({ defaults, override, dueAt: action.dueAt }).eligible ||
        defaults.automaticUpcomingServiceRemindersActivatedAt !== action.reminderActivationBoundaryAt ||
        defaults.availabilityAutomationActivatedAt !== action.automationActivationBoundaryAt ||
        defaults.availabilityEmailDeliveryActivatedAt !== action.emailActivationBoundaryAt ||
        !isValidPortableTimeZone(church.serviceTimeZone) || church.serviceTimeZone !== action.serviceTimeZone ||
        (override?.automaticUpcomingServiceRemindersMode || "inherit") !== action.teamReminderMode ||
        (override?.automaticUpcomingServiceRemindersActivatedAt || defaults.automaticUpcomingServiceRemindersActivatedAt) !== action.teamActivationBoundaryAt ||
        !actionClaimIsCurrent(savedAction, claimToken, now) || savedAction.cancelRequestedAt) return false;
    if (!providerAttempted) {
      const timingChange = resolveTimingChange({ action, defaults, override, church, now });
      if (timingChange) {
        onTimingChange(timingChange);
        return false;
      }
    }
    const configured = typeof emailDeliveryConfigured === "function" ? emailDeliveryConfigured() : emailDeliveryConfigured;
    if (!automaticEmailDeliveryEnabled || !configured) return false;
    if (!member || member.churchId !== action.churchId || member.archivedAt || ["inactive", "archived"].includes(member.status) ||
        !Array.isArray(team.memberIds) || !team.memberIds.includes(action.recipientId) ||
        (member.teamMemberships?.[action.teamId] &&
          (member.teamMemberships[action.teamId].active === false || member.teamMemberships[action.teamId].status === "inactive"))) return false;
    let user = null;
    if (member.userId) {
      const membership = read(COLLECTIONS.memberships, `${action.churchId}_${member.userId}`);
      user = read(COLLECTIONS.users, member.userId);
      if (!membership || membership.status !== "active" || !user || user.disabled === true || user.disabledAt || user.archivedAt ||
          !isNotificationEnabled("scheduleAssignments", normalizeNotificationPreferences(membership.notifications).scheduleAssignments)) return false;
    }
    const address = resolveMemberAddress(member, () => ({ email: user?.primaryEmail || user?.email || "" }));
    if (!address?.reachable || validEmail(normalizeEmail(address.email || "")) !== email) return false;
    const occurrences = new Map((schedule.occurrences || []).map((row) => [row.occurrenceId, row]));
    const matchingStarts = [...occurrences.values()].filter((occurrence) => {
      const identity = resolveOccurrenceIdentity(occurrence, church.serviceTimeZone);
      return identity?.logicalOccurrenceId === action.logicalOccurrenceId &&
        JSON.stringify(identity.serviceIds) === JSON.stringify(action.serviceIds || []) &&
        (identity.groupId || null) === (action.groupId || null);
    }).map((occurrence) => Date.parse(occurrence.startsAt || "")).filter(Number.isFinite);
    if (!matchingStarts.length) return false;
    const serviceStartAt = new Date(Math.min(...matchingStarts)).toISOString();
    if (!upcomingServiceReminderDeliveryWindowOpen({ dueAt: action.dueAt, serviceStartAt, now: now() })) return false;
    const slotMap = new Map();
    for (const [occurrenceId, cells] of Object.entries(schedule.assignments || {})) {
      const occurrence = occurrences.get(occurrenceId);
      const identity = resolveOccurrenceIdentity(occurrence, church.serviceTimeZone);
      if (identity?.logicalOccurrenceId !== action.logicalOccurrenceId ||
          JSON.stringify(identity.serviceIds) !== JSON.stringify(action.serviceIds || []) ||
          (identity.groupId || null) !== (action.groupId || null) ||
          !Number.isFinite(Date.parse(occurrence?.startsAt || "")) || Date.parse(occurrence.startsAt) <= now().getTime()) continue;
      for (const [cellKey, cell] of Object.entries(cells || {})) {
        if (!action.authorizedCellKeys?.includes(cellKey) || readAssignmentCellHolderId(cell) !== action.recipientId ||
            readAssignmentResponse(schedule.responses?.[occurrenceId]?.[cellKey], action.recipientId).response === "declined") continue;
        const position = read(COLLECTIONS.teamPositions, String(cellKey).split("::")[0]);
        if (!position || position.archivedAt || position.churchId !== action.churchId || position.teamId !== action.teamId) continue;
        const response = readAssignmentResponse(schedule.responses?.[occurrenceId]?.[cellKey], action.recipientId).response;
        const previous = slotMap.get(cellKey);
        const assignmentCreatedAt = String(schedule.primaryAssignmentCreatedAt?.[occurrenceId]?.[cellKey] || "");
        const next = { occurrenceId, cellKey, occurrence, position, response,
          ...(assignmentCreatedAt ? { assignmentCreatedAt,
            assignmentGeneration: hashValue(JSON.stringify([action.recipientId, assignmentCreatedAt])) } : {}) };
        if (!previous || (response === "pending" && previous.response !== "pending") ||
            Date.parse(occurrence.startsAt || "") < Date.parse(previous.occurrence.startsAt || "")) {
          slotMap.set(cellKey, { ...previous, ...next,
            response: response === "pending" || previous?.response === "pending" ? "pending" : "accepted" });
        } else if (response === "pending") previous.response = "pending";
      }
    }
    const relatedCoverage = await readRelatedCoverage({ db, action, schedule, memberId: action.recipientId,
      slots: [...slotMap.values()], email, transaction });
    if (relatedCoverage.overflow) {
      onReviewRequired(relatedCoverage.reason);
      return false;
    }
    const reminderCoverageByKey = new Map(coverageRows.map((row) => [row.cellKey,
      values.get(row.ref.path)]));
    const currentSlots = [...slotMap.values()].filter((slot) => {
      if (isScheduleAssignmentCoverageAccepted(reminderCoverageByKey.get(slot.cellKey), action.recipientId)) return false;
      const relatedRows = relatedCoverage.byCell.get(slot.cellKey) || [];
      if (slot.response === "pending" && !relatedRows.some((row) => row.event === INITIAL_ASSIGNMENT_EVENT)) return false;
      const latestRelated = relatedRows.filter((row) => Number.isFinite(Date.parse(row.acceptedAt || "")))
        .sort((left, right) => Date.parse(right.acceptedAt) - Date.parse(left.acceptedAt))[0];
      const spacing = evaluateUpcomingServiceReminderSpacing({ acceptedAt: latestRelated?.acceptedAt,
        now: now(), serviceStartAt: slot.occurrence.startsAt, minimumSpacingMs: SPACING_MS });
      if (!spacing.eligible && (spacing.retryAt || spacing.suppressed)) onSpacing?.(spacing);
      return spacing.eligible;
    });
    const currentKeys = currentSlots.map((slot) => `${slot.occurrenceId}#${slot.cellKey}`).sort();
    if (JSON.stringify(currentKeys) !== JSON.stringify([...expectedSlotKeys].sort())) return false;
    const currentFingerprint = hashValue(JSON.stringify(stableValue({
      churchName: church.name || "", teamName: team.name || "", firstName: clean(member.firstName || "").split(/\s+/)[0], email,
      slots: currentSlots.map((slot) => [slot.occurrenceId, slot.cellKey, slot.occurrence.startsAt,
        slot.occurrence.name, slot.position.name || slot.position.label, slot.response, slot.assignmentGeneration || ""]),
    })));
    const sourceFingerprint = currentFingerprint;
    const rendered = await makeMessage({ current: { church, team, firstName: clean(member.firstName || "").split(/\s+/)[0] },
      action, intent: { createdAt: intentCreatedAt }, now, slots: currentSlots });
    return Boolean(rendered && hashValue(JSON.stringify([rendered.subject, rendered.text, rendered.html])) === expectedMessageFingerprint &&
      sourceFingerprint === current.messageSourceFingerprint);
  };

  const deliverEmail = async ({ churchId, teamId, action, claimToken, mode, runId, now = () => new Date() }) => {
    const db = requireFirestore?.();
    if (!db) return { blocked: true, reason: "Durable service reminder delivery is unavailable." };
    const actionRef = actionRefFor(db, action);
    let priorIntent = action.reminderIntentId ? await get(COLLECTIONS.notificationIntents, action.reminderIntentId) : null;
    if (priorIntent?.status === "sending") {
      const coverageRefs = (priorIntent.assignmentCoverage || []).map((slot) => slot?.id
        ? db.collection(COLLECTIONS.notificationDeliveries).doc(slot.id) : null).filter(Boolean);
      const recovered = await recoverExpiredSchedulingEmailLease({ db,
        ref: db.collection(COLLECTIONS.notificationIntents).doc(action.reminderIntentId),
        actionRef, actionClaimToken: claimToken, coverageRefs, timestamp: () => stamp(now), now });
      if (recovered.stale) return { blocked: true, reason: "The service reminder claim is no longer current." };
      if (recovered.active) return { blocked: true, retryAt: recovered.leaseExpiresAt,
        reason: "The provider call is still being reconciled." };
      priorIntent = await get(COLLECTIONS.notificationIntents, action.reminderIntentId);
    }
    if (priorIntent?.status === "sent") return { completed: true, acceptedCount: 1,
      acceptedAssignmentCount: priorIntent.assignmentCoverage?.length || 0, recipientCount: 1,
      assignmentCount: priorIntent.assignmentCoverage?.length || 0 };
    if (priorIntent && ["unknown", "review_required", "failed"].includes(priorIntent.status)) return {
      reviewRequired: true, reason: priorIntent.reviewReason || priorIntent.lastError || "The provider outcome needs review.",
      uncertainCount: 1, recipientCount: 1, assignmentCount: priorIntent.assignmentCoverage?.length || 0 };
    const current = await readAuthorization({ db, action, claimToken, now, knownIntent: priorIntent });
    if (!current.eligible) {
      if (current.claimLost) return { blocked: true, reason: current.reason };
      if (current.waitingForSpacing) return { retryAt: current.retryAt, recipientCount: 1,
        assignmentCount: action.authorizedCellKeys?.length || 0, reason: current.reason };
      if (current.waitingForTimingRefresh) return { retryAt: current.retryAt, recipientCount: 1,
        assignmentCount: action.authorizedCellKeys?.length || 0, reason: current.reason };
      if (current.timingMovedIntoPast) {
        if (priorIntent && ["ready", "retryable_failure"].includes(priorIntent.status)) await suppressUnclaimedSchedulingEmail({
          db, ref: db.collection(COLLECTIONS.notificationIntents).doc(action.reminderIntentId),
          reason: "timing_change_moved_due_into_past", timestamp: () => stamp(now), actionRef,
          actionClaimToken: claimToken, now });
        return { skipped: true, suppressedAssignmentCount: action.authorizedCellKeys?.length || 0,
          recipientCount: 1, assignmentCount: action.authorizedCellKeys?.length || 0, reason: current.reason };
      }
      if (current.reviewRequired) {
        if (priorIntent && ["ready", "retryable_failure"].includes(priorIntent.status) && !priorIntent.providerDispatchClaimedAt) {
          await db.runTransaction(async (transaction) => {
            const [actionSnapshot, intentSnapshot] = await Promise.all([
              transaction.get(actionRef), transaction.get(db.collection(COLLECTIONS.notificationIntents).doc(action.reminderIntentId)),
            ]);
            if (!actionClaimIsCurrent(actionSnapshot.exists ? actionSnapshot.data() : null, claimToken, now) || !intentSnapshot.exists) return;
            const saved = intentSnapshot.data();
            if (["ready", "retryable_failure"].includes(saved.status) && !saved.providerDispatchClaimedAt) {
              transaction.set(db.collection(COLLECTIONS.notificationIntents).doc(action.reminderIntentId), {
                status: "review_required", reviewReason: current.reason,
                failureClassification: "related_delivery_history_overflow", updatedAt: stamp(now),
              }, { merge: true });
            }
          });
        }
        return { reviewRequired: true, reason: current.reason, recipientCount: 1,
          assignmentCount: action.authorizedCellKeys?.length || 0 };
      }
      if (priorIntent && ["ready", "retryable_failure"].includes(priorIntent.status)) await suppressUnclaimedSchedulingEmail({
        db, ref: db.collection(COLLECTIONS.notificationIntents).doc(action.reminderIntentId),
        reason: current.reason || "service_reminder_no_longer_eligible", timestamp: () => stamp(now),
        actionRef, actionClaimToken: claimToken, now });
      return { skipped: true, suppressedAssignmentCount: action.authorizedCellKeys?.length || 0,
        recipientCount: 1, assignmentCount: action.authorizedCellKeys?.length || 0, reason: current.reason };
    }
    if (current.action.churchId !== churchId || current.action.teamId !== teamId) return { blocked: true,
      reason: "The service reminder scope changed." };
    const identity = identityFor({ action, email: current.email, slots: current.slots });
    if (priorIntent && action.reminderIntentId !== identity.intentId && priorIntent.providerDispatchClaimedAt) return {
      reviewRequired: true, reason: "The recipient address changed after a provider attempt; review delivery history before retrying.", uncertainCount: 1 };
    const prepared = await saveIntent({ db, action, claimToken, identity, current, slots: current.slots, runId, now });
    if (prepared.stale || prepared.conflict) return { blocked: true, reviewRequired: Boolean(prepared.conflict),
      reason: prepared.conflict ? "The prior reminder has a potentially accepted provider outcome." : "The reminder claim changed." };
    const intentSnapshot = await prepared.ref.get();
    if (!intentSnapshot.exists) return { blocked: true, reason: "The service reminder intent could not be prepared." };
    let intent = { ...intentSnapshot.data(), ref: prepared.ref };
    if (intent.status === "sent") return { completed: true, acceptedCount: 1,
      acceptedAssignmentCount: intent.assignmentCoverage?.length || 0, recipientCount: 1,
      assignmentCount: intent.assignmentCoverage?.length || 0 };
    if (["unknown", "review_required"].includes(intent.status)) return { reviewRequired: true,
      reason: intent.reviewReason || "The provider outcome needs review.", uncertainCount: 1 };
    const render = async (authorization, slots) => makeMessage({ current: authorization, action, intent, now, slots });
    const fingerprint = async (authorization, slots, sendClaimToken = null) => {
      const message = await render(authorization, slots);
      if (!message) return { unsafe: true };
      const value = hashValue(JSON.stringify([message.subject, message.text, message.html]));
      if (intent.messageFingerprint && intent.messageFingerprint !== value && intent.providerDispatchClaimedAt) return { changedAfterAttempt: true };
      if (intent.messageFingerprint !== value) {
        const saved = await db.runTransaction(async (transaction) => {
          const [actionSnapshot, intentSaved] = await Promise.all([transaction.get(actionRef), transaction.get(prepared.ref)]);
          if (!actionSnapshot.exists || actionSnapshot.data().state !== "claimed" || actionSnapshot.data().claimToken !== claimToken ||
              !intentSaved.exists || intentSaved.data().providerDispatchClaimedAt ||
              (sendClaimToken ? intentSaved.data().status !== "sending" || intentSaved.data().claimToken !== sendClaimToken : intentSaved.data().status !== "ready")) return false;
          transaction.set(prepared.ref, { messageFingerprint: value, messageSourceFingerprint: authorization.messageSourceFingerprint,
            assignmentSnapshotHash: hashValue(JSON.stringify(stableValue(slots.map((slot) => [slot.occurrenceId,
              slot.cellKey, slot.occurrence.startsAt, slot.occurrence.name, slot.position.name || slot.position.label, slot.response])))),
            updatedAt: stamp(now) }, { merge: true });
          return true;
        });
        if (!saved) return { changed: true };
        intent.messageFingerprint = value;
        intent.messageSourceFingerprint = authorization.messageSourceFingerprint;
      }
      return { message, value };
    };
    if (mode !== "live") {
      const rendered = await fingerprint(current, current.slots);
      if (rendered.unsafe || rendered.changedAfterAttempt) return { reviewRequired: true,
        reason: "The reminder payload could not be safely refreshed.", uncertainCount: 1 };
      if (rendered.changed) return { blocked: true, reason: "The reminder changed while it was being prepared." };
      return { preparedOnly: true, recipientCount: 1, assignmentCount: current.slots.length,
        lifecycle: "upcoming_service_reminder_prepared" };
    }
    const configured = typeof emailDeliveryConfigured === "function" ? emailDeliveryConfigured() : emailDeliveryConfigured;
    if (!automaticEmailDeliveryEnabled || !configured || typeof sendEmail !== "function") return { blocked: true,
      reason: !automaticEmailDeliveryEnabled ? "The SCHEDULING_AUTOMATION_EMAIL_ENABLED server gate is off." :
        "Automatic email delivery is not configured on this server." };
    const sendClaimToken = randomUUID();
    const claimed = await claimScheduleAssignmentEmail({ db, ref: prepared.ref, actionRef, actionClaimToken: claimToken,
      coverageRows: prepared.coverageRows, recipientId: action.recipientId, claimToken: sendClaimToken,
      timestamp: () => stamp(now), now, leaseMs: SEND_LEASE_MS });
    if (claimed.terminal !== "claimed") return { blocked: true, reviewRequired: claimed.terminal === "review",
      retryAt: claimed.nextAttemptAt || claimed.leaseExpiresAt, reason: `Service reminder delivery is ${claimed.terminal}.` };
    const claimedKeys = claimed.toSendRows.map((row) => `${row.occurrenceId}#${row.cellKey}`).sort();
    const fresh = await readAuthorization({ db, action, claimToken, now, knownIntent: intent });
    const claimedKeySet = new Set(claimedKeys);
    const dispatchSlots = fresh.eligible ? fresh.slots.filter((slot) => claimedKeySet.has(`${slot.occurrenceId}#${slot.cellKey}`)) : [];
    if (!fresh.eligible || fresh.email !== current.email || !dispatchSlots.length ||
        dispatchSlots.length !== claimedKeys.length) {
      await finishScheduleAssignmentEmail({ db, ref: prepared.ref, coverageRows: claimed.toSendRows,
        claimToken: sendClaimToken, actionRef, actionClaimToken: claimToken, now,
        status: fresh.claimLost ? "unknown" : fresh.reviewRequired ? "review_required" :
          fresh.waitingForTimingRefresh ? "ready" : "suppressed",
        failureClassification: fresh.claimLost ? "action_claim_lost_before_dispatch" : fresh.reviewRequired
          ? "related_delivery_history_overflow" : fresh.waitingForTimingRefresh
            ? "reminder_timing_changed_before_dispatch" : "eligibility_changed_before_dispatch",
        reviewReason: fresh.reason || "The assignment or recipient changed before dispatch.", timestamp: () => stamp(now) });
      if (fresh.reviewRequired) return { reviewRequired: true, recipientCount: 1,
        assignmentCount: current.slots.length, reason: fresh.reason };
      if (fresh.waitingForTimingRefresh) return { retryAt: fresh.retryAt, recipientCount: 1,
        assignmentCount: current.slots.length, reason: fresh.reason };
      if (fresh.timingMovedIntoPast) return { skipped: true, suppressedAssignmentCount: current.slots.length,
        recipientCount: 1, assignmentCount: current.slots.length, reason: fresh.reason };
      return fresh.claimLost ? { blocked: true, reason: fresh.reason } : { skipped: true,
        suppressedAssignmentCount: current.slots.length, recipientCount: 1, assignmentCount: current.slots.length };
    }
    const dispatchCurrent = { ...fresh, slots: dispatchSlots,
      messageSourceFingerprint: hashValue(JSON.stringify(stableValue({
        churchName: fresh.church.name || "", teamName: fresh.team.name || "", firstName: fresh.firstName, email: fresh.email,
        slots: dispatchSlots.map((slot) => [slot.occurrenceId, slot.cellKey, slot.occurrence.startsAt,
          slot.occurrence.name, slot.position.name || slot.position.label, slot.response, slot.assignmentGeneration || ""]),
      }))) };
    const refreshed = await fingerprint(dispatchCurrent, dispatchSlots, sendClaimToken);
    if (refreshed.unsafe || refreshed.changedAfterAttempt || refreshed.changed) {
      await finishScheduleAssignmentEmail({ db, ref: prepared.ref, coverageRows: claimed.toSendRows,
        claimToken: sendClaimToken, actionRef, actionClaimToken: claimToken, now,
        status: refreshed.changedAfterAttempt ? "review_required" : "ready",
        failureClassification: refreshed.changedAfterAttempt ? "payload_changed_after_provider_attempt" : "message_refresh_failed_before_dispatch",
        reviewReason: refreshed.changedAfterAttempt ? "The reminder payload changed after a provider attempt." :
          "The reminder message could not be refreshed before dispatch.", timestamp: () => stamp(now) });
      return refreshed.changedAfterAttempt ? { reviewRequired: true, uncertainCount: 1,
        reason: "The reminder changed after a provider attempt." } : { retryAt: new Date(now().getTime() + 1000).toISOString(),
        reason: "The reminder changed while preparing dispatch." };
    }
    const slotKeys = dispatchSlots.map((slot) => `${slot.occurrenceId}#${slot.cellKey}`).sort();
    let dispatchReviewReason = "";
    let dispatchTimingChange = null;
    let dispatchSpacing = null;
    const dispatchConfirmed = await confirmScheduleAssignmentEmailDispatch({ db, ref: prepared.ref,
      coverageRows: claimed.toSendRows, actionRef, actionClaimToken: claimToken,
      claimToken: sendClaimToken, now,
      validateDispatch: ({ transaction, intent: dispatchIntent }) => validateDispatch({ db, transaction, action, claimToken, current: dispatchCurrent,
        email: fresh.email, intentCreatedAt: intent.createdAt, expectedSlotKeys: slotKeys, expectedMessageFingerprint: refreshed.value,
        now, coverageRows: claimed.toSendRows, providerAttempted: Boolean(dispatchIntent?.providerDispatchClaimedAt),
        onReviewRequired: (reason) => { dispatchReviewReason = reason; },
        onTimingChange: (resolution) => { dispatchTimingChange = resolution; },
        onSpacing: (spacing) => {
          if (!dispatchSpacing || Date.parse(spacing.retryAt || 0) > Date.parse(dispatchSpacing.retryAt || 0)) dispatchSpacing = spacing;
        } }) });
    if (!dispatchConfirmed) {
      await finishScheduleAssignmentEmail({ db, ref: prepared.ref, coverageRows: claimed.toSendRows,
        claimToken: sendClaimToken, actionRef, actionClaimToken: claimToken, now,
        status: dispatchReviewReason ? "review_required" : dispatchTimingChange?.retryAt || dispatchSpacing?.retryAt ? "ready" : "suppressed",
        failureClassification: dispatchReviewReason ? "related_delivery_history_overflow" : dispatchTimingChange
          ? "reminder_timing_changed_before_dispatch" : dispatchSpacing
            ? "reminder_spacing_changed_before_dispatch" : "eligibility_changed_before_dispatch",
        reviewReason: dispatchReviewReason || dispatchTimingChange?.reason || dispatchSpacing?.reason ||
          "The volunteer, schedule, assignment, or authorization changed before dispatch.", timestamp: () => stamp(now) });
      if (dispatchReviewReason) return { reviewRequired: true, recipientCount: 1,
        assignmentCount: current.slots.length, reason: dispatchReviewReason };
      if (dispatchTimingChange?.retryAt) return { retryAt: dispatchTimingChange.retryAt, recipientCount: 1,
        assignmentCount: current.slots.length, reason: dispatchTimingChange.reason };
      if (dispatchTimingChange?.movedIntoPast) return { skipped: true,
        suppressedAssignmentCount: current.slots.length, recipientCount: 1,
        assignmentCount: current.slots.length, reason: dispatchTimingChange.reason };
      if (dispatchSpacing?.retryAt) return { retryAt: dispatchSpacing.retryAt, recipientCount: 1,
        assignmentCount: current.slots.length, reason: "A related automatic assignment notification was accepted within the last 24 hours." };
      if (dispatchSpacing?.suppressed) return { skipped: true, suppressedAssignmentCount: current.slots.length,
        recipientCount: 1, assignmentCount: current.slots.length,
        reason: "The service is within 24 hours and a related automatic assignment notification was sent recently." };
      return { skipped: true, suppressedAssignmentCount: current.slots.length, recipientCount: 1, assignmentCount: current.slots.length };
    }
    const dispatchServiceStartAt = fresh.serviceStartAt;
    if (!upcomingServiceReminderDeliveryWindowOpen({ dueAt: action.dueAt,
      serviceStartAt: dispatchServiceStartAt, now: now() })) {
      await finishScheduleAssignmentEmail({ db, ref: prepared.ref, coverageRows: claimed.toSendRows,
        claimToken: sendClaimToken, actionRef, actionClaimToken: claimToken, now, status: "suppressed",
        failureClassification: "reminder_delivery_window_closed_before_provider_call",
        reviewReason: "The reminder delivery window closed before the provider request started.",
        clearProviderDispatchClaim: true, timestamp: () => stamp(now) });
      return { skipped: true, suppressedAssignmentCount: current.slots.length, recipientCount: 1,
        assignmentCount: current.slots.length, reason: "The reminder delivery window closed before the provider request started." };
    }
    try {
      const response = await sendEmail({ to: fresh.email, subject: refreshed.message.subject, textBody: refreshed.message.text,
        htmlBody: refreshed.message.html, tags: { type: PURPOSE, source: "scheduling_automation" },
        idempotencyKey: identity.providerIdempotencyKey, requireProviderAcceptance: true, timeoutMs: 25_000 });
      const providerMessageId = String(response?.id || "").trim();
      if (!providerMessageId) {
        await finishScheduleAssignmentEmail({ db, ref: prepared.ref, coverageRows: claimed.toSendRows,
          claimToken: sendClaimToken, status: "unknown", failureClassification: "missing_provider_receipt",
          reviewReason: "The provider response did not include an acceptance receipt.", timestamp: () => stamp(now) });
        return { reviewRequired: true, uncertainCount: 1, reason: "The provider acceptance receipt is missing." };
      }
      const accepted = await acceptScheduleAssignmentEmail({ db, ref: prepared.ref, coverageRows: claimed.toSendRows,
        recipientId: action.recipientId, claimToken: sendClaimToken, providerMessageId, timestamp: () => stamp(now) });
      return accepted ? { completed: true, acceptedCount: 1, acceptedAssignmentCount: claimed.toSendRows.length,
        recipientCount: 1, assignmentCount: current.slots.length } : { reviewRequired: true, uncertainCount: 1,
        reason: "Provider acceptance could not be reconciled with reminder coverage." };
    } catch (error) {
      const status = Number(error?.statusCode || error?.status || error?.response?.status || 0);
      if (status === 429) {
        const firstAttemptAt = intent.firstAttemptAt || stamp(now);
        const retryAt = new Date(now().getTime() + 60_000).toISOString();
        await finishScheduleAssignmentEmail({ db, ref: prepared.ref, coverageRows: claimed.toSendRows,
          claimToken: sendClaimToken, status: "retryable_failure", nextAttemptAt: retryAt,
          safeToRetryUntil: new Date(Date.parse(firstAttemptAt) + SAFE_RETRY_WINDOW_MS).toISOString(),
          failureClassification: "provider_rejected_retryable", lastError: "The email provider asked the sender to retry later.",
          timestamp: () => stamp(now) });
        return { retryAt, retryableFailureCount: 1, recipientCount: 1, assignmentCount: current.slots.length };
      }
      const rejected = status >= 400 && status < 500 && status !== 409;
      await finishScheduleAssignmentEmail({ db, ref: prepared.ref, coverageRows: claimed.toSendRows,
        claimToken: sendClaimToken, status: rejected ? "failed" : "unknown",
        failureClassification: rejected ? "provider_rejected" : "provider_outcome_uncertain",
        reviewReason: rejected ? null : "The provider outcome could not be confirmed; automatic resend is held.",
        lastError: rejected ? "The email provider rejected the request." : "Email outcome could not be confirmed.",
        timestamp: () => stamp(now) });
      return rejected ? { failed: true, reviewRequired: true, failedCount: 1,
        reason: "The email provider rejected the reminder; review the intent before another send.", recipientCount: 1,
        assignmentCount: current.slots.length } : { reviewRequired: true, uncertainCount: 1,
        reason: "The provider outcome could not be confirmed." };
    }
  };

  const deliver = async ({ churchId, teamId, action, claimToken, mode, runId, now = () => new Date(), smsRunContext = null }) => {
    const selected = action.selectedChannels || { email: true, sms: false };
    if (!selected.email && !selected.sms) return { completed: true, skipped: true,
      reason: "No upcoming service reminder channel is selected." };
    const db = requireFirestore?.();
    if (!db) return { blocked: true, reason: "Durable service reminder delivery is unavailable." };
    const outcomes = [];
    if (selected.email) {
      try {
        outcomes.push(await deliverEmail({ churchId, teamId, action, claimToken, mode, runId, now }));
      } catch (error) {
        outcomes.push({ blocked: true, retryAt: new Date(now().getTime() + 30_000).toISOString(),
          reason: error?.message || "Upcoming service reminder email delivery could not be completed." });
      }
    }
    if (selected.sms) {
      const smsIntent = action.smsReminderIntentId
        ? await get(COLLECTIONS.notificationIntents, action.smsReminderIntentId) : null;
      if (smsIntent?.status === "sent") {
        outcomes.push({ completed: true, acceptedCount: 1,
          acceptedAssignmentCount: smsIntent.assignmentCoverage?.length || 0 });
      } else {
        const smsAuthorization = await readAuthorization({ db, action, claimToken, now, channel: "sms" });
        if (smsAuthorization.waitingForSpacing) {
          outcomes.push({ completed: false, blocked: true, workDeferred: true, retryAt: smsAuthorization.retryAt,
            reason: smsAuthorization.reason || "A related automatic assignment notification was accepted within the last 24 hours." });
        } else if (smsAuthorization.eligible && smsAuthorization.selectedChannels?.sms) {
          const slots = smsAuthorization.slots.map((slot) => {
            const assignmentCreatedAt = String(smsAuthorization.schedule.primaryAssignmentCreatedAt?.[slot.occurrenceId]?.[slot.cellKey] || "");
            return { ...slot, logicalOccurrenceId: action.logicalOccurrenceId,
              positionId: slot.positionId || String(slot.cellKey).split("::")[0],
              ...(assignmentCreatedAt ? { assignmentCreatedAt,
                assignmentGeneration: hashValue(JSON.stringify([action.recipientId, assignmentCreatedAt])) } : {}),
            };
          });
          const first = [...slots].sort((left, right) => Date.parse(left.occurrence.startsAt) - Date.parse(right.occurrence.startsAt))[0];
          const date = first?.occurrence?.startsAt ? new Date(first.occurrence.startsAt).toLocaleDateString("en-US", {
            timeZone: smsAuthorization.church.serviceTimeZone, weekday: "short", month: "short", day: "numeric",
          }) : action.serviceDate || "an upcoming date";
          const confirmedCount = slots.filter((slot) => slot.response === "accepted").length;
          const pendingCount = slots.filter((slot) => slot.response === "pending").length;
          const statusText = pendingCount && confirmedCount
            ? `Your assignments include ${confirmedCount} confirmed and ${pendingCount} awaiting your response.`
            : pendingCount ? "Please review and respond to your upcoming assignments."
              : `Reminder of your ${confirmedCount || slots.length} confirmed upcoming assignment${(confirmedCount || slots.length) === 1 ? "" : "s"}.`;
          const body = `${clean(smsAuthorization.church.name) || "Your church"}: ${clean(first?.occurrence?.name) || "Upcoming service"} on ${date}. ${statusText}`;
          try {
            outcomes.push(await dispatchSchedulingSms({ churchId, teamId, action, claimToken,
              purpose: PURPOSE, slots, messageBody: body, mode, runId, now, smsRunContext }));
          } catch (error) {
            outcomes.push({ blocked: true, retryAt: new Date(now().getTime() + 30_000).toISOString(),
              reason: error?.message || "Upcoming service reminder SMS delivery could not be completed." });
          }
        } else if (smsAuthorization.claimLost) outcomes.push({ blocked: true, reason: smsAuthorization.reason });
        else if (smsAuthorization.reviewRequired) outcomes.push({ reviewRequired: true, reason: smsAuthorization.reason });
        else outcomes.push({ completed: true, skipped: true, reason: smsAuthorization.reason ||
          "Automatic SMS is no longer authorized for this reminder." });
      }
    }
    const isTerminal = (result) => result.completed === true || result.skipped === true || result.reviewRequired === true;
    const retryTimes = outcomes.map((result) => Date.parse(result.retryAt || "")).filter(Number.isFinite);
    const complete = outcomes.every(isTerminal);
    const merged = Object.assign({}, ...outcomes);
    const emailOutcome = selected.email ? outcomes[0] : null;
    const smsOutcome = selected.sms ? outcomes[selected.email ? 1 : 0] : null;
    return { ...merged, completed: complete && !outcomes.some((result) => result.reviewRequired),
      reviewRequired: outcomes.some((result) => result.reviewRequired),
      skipped: outcomes.every((result) => result.skipped === true),
      preparedOnly: outcomes.some((result) => result.preparedOnly === true),
      blocked: outcomes.some((result) => result.blocked === true),
      retryableFailure: outcomes.some((result) => result.retryableFailure === true),
      ...(retryTimes.length ? { retryAt: new Date(Math.min(...retryTimes)).toISOString() } : {}),
      reason: outcomes.map((result) => result.reason).filter(Boolean).join(" ").slice(0, 300) || "",
      assignmentCount: Math.max(...outcomes.map((result) => Number(result.assignmentCount || result.acceptedAssignmentCount || 0)), 0),
      recipientCount: outcomes.some((result) => Number(result.recipientCount || result.smsRecipientCount || 0) > 0) ? 1 : 0,
      acceptedCount: outcomes.reduce((sum, result) => sum + Number(result.acceptedCount || result.smsAcceptedCount || 0), 0),
      acceptedAssignmentCount: outcomes.reduce((sum, result) => sum + Number(result.acceptedAssignmentCount || 0), 0),
      suppressedAssignmentCount: outcomes.reduce((sum, result) => sum + Number(result.suppressedAssignmentCount || 0), 0),
      emailAcceptedCount: Number(emailOutcome?.acceptedCount || 0),
      emailPendingCount: Number(emailOutcome?.pendingCount || (emailOutcome && !isTerminal(emailOutcome) ? 1 : 0)),
      emailFailedCount: Number(emailOutcome?.failedCount || 0),
      emailRetryableFailureCount: Number(emailOutcome?.retryableFailureCount || 0),
      emailUncertainCount: Number(emailOutcome?.uncertainCount || 0),
      emailReviewRequiredCount: emailOutcome?.reviewRequired ? 1 : 0,
      smsAcceptedCount: Number(smsOutcome?.smsAcceptedCount || smsOutcome?.acceptedCount || 0),
      smsPendingCount: Number(smsOutcome?.smsPendingCount ?? (smsOutcome && !isTerminal(smsOutcome) ? 1 : 0)),
      smsFailedCount: Number(smsOutcome?.smsFailedCount || smsOutcome?.failedCount || 0),
      smsRetryableFailureCount: Number(smsOutcome?.smsRetryableFailureCount || smsOutcome?.retryableFailureCount || 0),
      smsUncertainCount: Number(smsOutcome?.smsUncertainCount || smsOutcome?.uncertainCount || 0),
      smsReviewRequiredCount: Number(smsOutcome?.smsReviewRequiredCount || (smsOutcome?.reviewRequired ? 1 : 0)),
      smsSegmentCount: Number(smsOutcome?.smsSegmentCount || 0),
      smsAcceptedSegmentCount: Number(smsOutcome?.smsAcceptedSegmentCount || 0),
      failedCount: outcomes.reduce((sum, result) => sum + Number(result.failedCount || result.smsFailedCount || 0), 0),
      uncertainCount: outcomes.reduce((sum, result) => sum + Number(result.uncertainCount || result.smsUncertainCount || 0), 0),
      retryableFailureCount: outcomes.reduce((sum, result) => sum + Number(result.retryableFailureCount || result.smsRetryableFailureCount || 0), 0),
    };
  };

  return { deliver };
};
