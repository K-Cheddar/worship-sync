import { randomUUID } from "node:crypto";
import { calendarDateInTimeZone } from "../shared/teamScheduleOccurrences.ts";
import { readAssignmentCellHolderId, readAssignmentResponse } from "./scheduleResponses.js";
import { firstInstantOfLocalDate, schedulingSettingsIdFor } from "./schedulingCycles.js";
import {
  acceptScheduleAssignmentEmail,
  claimScheduleAssignmentEmail,
  confirmScheduleAssignmentEmailDispatch,
  finishScheduleAssignmentEmail,
  isScheduleAssignmentCoverageAccepted,
  scheduleAssignmentCoverageRows,
  scheduleAssignmentEmailIdentity,
} from "./scheduleAssignmentEmailDelivery.js";
import { recoverExpiredSchedulingEmailLease } from "./schedulingEmailIntentLifecycle.js";

const MAX_FOLLOW_UP_SLOTS = 400;
const SEND_LEASE_MS = 5 * 60 * 1000;
const SAFE_RETRY_WINDOW_MS = 23 * 60 * 60 * 1000;
const PURPOSE = "assignment_confirmation_follow_up";
const COVERAGE_EVENT = "schedule.assignment_confirmation_follow_up";

const addCalendarDays = (date, days) => {
  const [year, month, day] = String(date || "").split("-").map(Number);
  if (!year || !month || !day) return "";
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return `${String(next.getUTCFullYear()).padStart(4, "0")}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(next.getUTCDate()).padStart(2, "0")}`;
};

const timestampValue = (value) => {
  const parsed = Date.parse(value || "");
  return Number.isFinite(parsed) ? parsed : NaN;
};

const laterBoundary = (values) => {
  const parsed = values.map((value) => ({ value, time: timestampValue(value) }))
    .filter((entry) => Number.isFinite(entry.time));
  return parsed.length ? parsed.sort((left, right) => right.time - left.time)[0].value : "";
};

export const assignmentConfirmationFollowUpDueAt = ({ acceptedAt, days, timeZone }) => {
  try {
    const acceptedDate = calendarDateInTimeZone(acceptedAt, timeZone);
    const dueDate = addCalendarDays(acceptedDate, days);
    return firstInstantOfLocalDate(dueDate, timeZone)?.toISOString() || "";
  } catch {
    return "";
  }
};

/**
 * Build the standalone, durable follow-up action inside the same Firestore
 * transaction that records provider acceptance for the initial email.
 */
export const buildAcceptedAssignmentConfirmationFollowUpWork = async ({
  transaction,
  db,
  intent,
  coverageRows,
  recipientId,
  acceptedAt,
  providerMessageId,
  collections,
  hashValue,
}) => {
  if (intent?.intentType !== "schedule_assignment_email_notification" || intent.channel !== "email" ||
      intent.recipientType !== "roster_member" || !intent.churchId || !intent.teamId || !intent.scheduleId || !recipientId ||
      !String(providerMessageId || "").trim() || !Number.isFinite(timestampValue(acceptedAt))) return null;

  const refs = {
    church: db.collection(collections.churches).doc(intent.churchId),
    team: db.collection(collections.teams).doc(intent.teamId),
    schedule: db.collection(collections.teamSchedules).doc(intent.scheduleId),
    defaults: db.collection(collections.teamSchedulingAutomationSettings)
      .doc(schedulingSettingsIdFor({ churchId: intent.churchId })),
    override: db.collection(collections.teamSchedulingAutomationSettings)
      .doc(schedulingSettingsIdFor({ churchId: intent.churchId, teamId: intent.teamId })),
  };
  const defaultsSnapshot = await transaction.get(refs.defaults);
  if (!defaultsSnapshot.exists) return null;
  const defaults = defaultsSnapshot.data();
  if (defaults.availabilityAutomationEnabled !== true || defaults.availabilityEmailDeliveryEnabled !== true ||
      defaults.automaticAssignmentConfirmationFollowUpsEnabled !== true) return null;
  const overrideSnapshot = await transaction.get(refs.override);
  const override = overrideSnapshot.exists ? overrideSnapshot.data() : {};
  const teamMode = override.automaticAssignmentConfirmationFollowUpsMode || "inherit";
  if (teamMode === "disabled") return null;
  const [churchSnapshot, teamSnapshot, scheduleSnapshot] = await Promise.all([
    transaction.get(refs.church), transaction.get(refs.team), transaction.get(refs.schedule),
  ]);
  if (!churchSnapshot.exists || !teamSnapshot.exists || !scheduleSnapshot.exists) return null;

  const church = churchSnapshot.data();
  const team = teamSnapshot.data();
  const schedule = scheduleSnapshot.data();
  if (church.archivedAt || team.churchId !== intent.churchId || team.archivedAt ||
      schedule.churchId !== intent.churchId || schedule.teamId !== intent.teamId || schedule.archivedAt ||
      schedule.published !== true || !schedule.publishedAt ||
      defaults.availabilityAutomationEnabled !== true || defaults.availabilityEmailDeliveryEnabled !== true ||
      defaults.automaticAssignmentConfirmationFollowUpsEnabled !== true) return null;

  const churchActivation = defaults.automaticAssignmentConfirmationFollowUpsActivatedAt || "";
  const masterActivation = defaults.availabilityAutomationActivatedAt || "";
  const emailActivation = defaults.availabilityEmailDeliveryActivatedAt || "";
  const teamActivation = override.automaticAssignmentConfirmationFollowUpsActivatedAt || churchActivation;
  if (![churchActivation, masterActivation, emailActivation, teamActivation]
    .every((value) => Number.isFinite(timestampValue(value)))) return null;
  const activationBoundaryAt = laterBoundary([churchActivation, masterActivation, emailActivation, teamActivation]);
  const publicationAt = timestampValue(schedule.publishedAt);
  if (!activationBoundaryAt || !Number.isFinite(publicationAt) ||
      timestampValue(acceptedAt) < timestampValue(activationBoundaryAt) || publicationAt < timestampValue(activationBoundaryAt)) return null;

  const timeZone = String(church.serviceTimeZone || "");
  const inheritedDelay = Number(defaults.settings?.assignmentConfirmationFollowUpAfterDays || 3);
  const customizedDelay = Number(override.automaticAssignmentConfirmationFollowUpAfterDays);
  const delayDays = teamMode === "customize" && Number.isInteger(customizedDelay)
    ? customizedDelay : inheritedDelay;
  if (!Number.isInteger(delayDays) || delayDays < 1 || delayDays > 14) return null;
  const dueAt = assignmentConfirmationFollowUpDueAt({ acceptedAt, days: delayDays, timeZone });
  if (!dueAt) return null;

  const acceptedCoverage = coverageRows.map((row) => ({ occurrenceId: row.occurrenceId, cellKey: row.cellKey, id: row.id }));
  if (!acceptedCoverage.length || acceptedCoverage.length > 400) return null;
  const firstDate = (schedule.occurrences || []).map((occurrence) => String(occurrence?.serviceDate || ""))
    .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)).sort()[0] || "";
  const actionId = hashValue(`${intent.churchId}|assignment_confirmation_follow_up|${intent.intentId}`);
  const ref = db.collection(collections.teamSchedulingActions).doc(actionId);
  return {
    ref,
    data: {
      actionId,
      churchId: intent.churchId,
      teamId: intent.teamId,
      scheduleId: intent.scheduleId,
      cycleId: "",
      periodId: firstDate.slice(0, 7),
      actionType: "assignment_confirmation_follow_up",
      enabled: true,
      state: "pending",
      dueAt,
      nextAttemptAt: dueAt,
      initialAcceptedAt: acceptedAt,
      initialIntentId: intent.intentId,
      initialProviderMessageId: providerMessageId || "",
      recipientId,
      recipientEmailAtInitialDelivery: String(intent.recipientEmail || ""),
      initialAssignmentCoverage: acceptedCoverage,
      publicationAt: schedule.publishedAt,
      serviceTimeZone: timeZone,
      followUpAfterDays: delayDays,
      followUpActivationBoundaryAt: churchActivation,
      teamActivationBoundaryAt: teamActivation || churchActivation,
      availabilityAutomationActivationBoundaryAt: masterActivation,
      availabilityEmailActivationBoundaryAt: emailActivation,
      attemptCount: 0,
      createdAt: acceptedAt,
      updatedAt: acceptedAt,
      result: { lifecycle: "assignment_confirmation_follow_up_queued", assignmentCount: acceptedCoverage.length },
    },
  };
};

const clean = (value) => String(value ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
const validEmail = (value) => {
  const email = String(value || "").trim().toLowerCase();
  return email && email.length <= 320 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "";
};
const stableValue = (value) => {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
  }
  return value;
};

/** Delayed one-time assignment confirmation email, run only by the existing scheduling processor. */
export const createSchedulingAssignmentConfirmationFollowUpOperation = ({
  COLLECTIONS,
  requireFirestore,
  getDoc,
  getUserByUid,
  getMembershipForUser,
  normalizeEmail,
  resolveMemberAddress,
  normalizeNotificationPreferences,
  isNotificationEnabled,
  hashValue,
  isValidPortableTimeZone,
  sendEmail,
  emailDeliveryConfigured,
  automaticEmailDeliveryEnabled,
  renderScheduleAssignmentEmail,
  buildAssignmentResponseUrl,
  appBaseUrl,
}) => {
  const stamp = (now) => now().toISOString();
  const actionRefFor = (db, action) => db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId);
  const operationIdentity = ({ action, recipient, slots }) => scheduleAssignmentEmailIdentity({
    churchId: action.churchId,
    scheduleId: action.scheduleId,
    memberId: action.recipientId,
    email: recipient.email,
    slots,
    purpose: PURPOSE,
    hashValue,
  });
  const followUpCoverageRows = ({ db, action, recipient, slots }) =>
    scheduleAssignmentCoverageRows({ churchId: action.churchId, scheduleId: action.scheduleId,
      recipientEmail: recipient.email, memberId: action.recipientId, slots, hashValue,
      collections: COLLECTIONS, db, event: COVERAGE_EVENT, coverageRecipient: action.recipientId });

  const messageSourceFingerprint = ({ church, team, member, email, slots }) => hashValue(JSON.stringify(stableValue({
    churchName: clean(church?.name) || "WorshipSync",
    serviceTimeZone: church?.serviceTimeZone || "",
    teamName: clean(team?.name || ""),
    firstName: clean(member?.firstName || "").split(/\s+/)[0],
    recipientEmail: validEmail(normalizeEmail(email || "")),
    assignments: slots.map((slot) => ({
      occurrenceId: slot.occurrenceId,
      cellKey: slot.cellKey,
      serviceName: clean(slot.occurrence?.name) || "Service",
      serviceDate: slot.occurrence?.serviceDate || "",
      startsAt: slot.occurrence?.startsAt || "",
      positionName: clean(slot.position?.name || slot.position?.label) || "Volunteer position",
      positionLabel: clean(slot.position?.label || ""),
      response: readAssignmentResponse(
        slot.responseRecord,
        slot.memberId,
      ).response,
    })),
  })));

  const readAuthorization = async ({ db, action, claimToken, now }) => {
    const [savedAction, church, team, schedule, defaults, override, initialIntent] = await Promise.all([
      getDoc(COLLECTIONS.teamSchedulingActions, action.actionId),
      getDoc(COLLECTIONS.churches, action.churchId),
      getDoc(COLLECTIONS.teams, action.teamId),
      getDoc(COLLECTIONS.teamSchedules, action.scheduleId),
      getDoc(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId: action.churchId })),
      getDoc(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId: action.churchId, teamId: action.teamId })),
      getDoc(COLLECTIONS.notificationIntents, action.initialIntentId),
    ]);
    if (savedAction?.state !== "claimed" || !claimToken || savedAction.claimToken !== claimToken ||
        !(Date.parse(savedAction.claimExpiresAt || "") > now().getTime())) {
      return { eligible: false, claimLost: true, reason: "The assignment follow-up claim is no longer current." };
    }
    if (savedAction.cancelRequestedAt) return { eligible: false, obsolete: true, reason: "The schedule was unpublished." };
    if (!church || church.archivedAt || !team || team.churchId !== action.churchId || team.archivedAt ||
        !schedule || schedule.churchId !== action.churchId || schedule.teamId !== action.teamId ||
        schedule.archivedAt || schedule.published !== true || schedule.publishedAt !== action.publicationAt) {
      return { eligible: false, obsolete: true, reason: "The schedule is no longer actively published for this team." };
    }
    const teamMode = override?.automaticAssignmentConfirmationFollowUpsMode || "inherit";
    const teamBoundary = override?.automaticAssignmentConfirmationFollowUpsActivatedAt ||
      defaults?.automaticAssignmentConfirmationFollowUpsActivatedAt || "";
    if (!defaults || defaults.availabilityAutomationEnabled !== true ||
        defaults.automaticAssignmentConfirmationFollowUpsEnabled !== true ||
        defaults.availabilityEmailDeliveryEnabled !== true || teamMode === "disabled" ||
        defaults.automaticAssignmentConfirmationFollowUpsActivatedAt !== action.followUpActivationBoundaryAt ||
        defaults.availabilityAutomationActivatedAt !== action.availabilityAutomationActivationBoundaryAt ||
        defaults.availabilityEmailDeliveryActivatedAt !== action.availabilityEmailActivationBoundaryAt ||
        teamBoundary !== action.teamActivationBoundaryAt ||
        Date.parse(schedule.publishedAt || "") < Date.parse(action.followUpActivationBoundaryAt || "") ||
        Date.parse(schedule.publishedAt || "") < Date.parse(action.teamActivationBoundaryAt || "")) {
      return { eligible: false, obsolete: true, reason: "Assignment confirmation follow-ups are no longer authorized for this delivery." };
    }
    if (!initialIntent || initialIntent.status !== "sent" || initialIntent.channel !== "email" ||
        initialIntent.intentType !== "schedule_assignment_email_notification" ||
        initialIntent.churchId !== action.churchId || initialIntent.teamId !== action.teamId ||
        initialIntent.scheduleId !== action.scheduleId || initialIntent.recipientId !== action.recipientId ||
        initialIntent.providerMessageId !== action.initialProviderMessageId ||
        Date.parse(initialIntent.providerAcceptedAt || "") !== Date.parse(action.initialAcceptedAt || "")) {
      return { eligible: false, obsolete: true, reviewRequired: true,
        reason: "The initial schedule email has no current provider-accepted evidence." };
    }
    if (!isValidPortableTimeZone(church.serviceTimeZone) || church.serviceTimeZone !== action.serviceTimeZone) {
      return { eligible: false, obsolete: true, reviewRequired: true,
        reason: "The church timezone changed or is invalid. Review the follow-up timing before sending." };
    }
    const memberId = action.recipientId;
    const member = await getDoc(COLLECTIONS.teamRosterMembers, memberId);
    if (!member || member.churchId !== action.churchId || member.archivedAt ||
        ["inactive", "archived"].includes(member.status) || !Array.isArray(team.memberIds) || !team.memberIds.includes(memberId) ||
        (member.teamMemberships?.[team.teamId] &&
          (member.teamMemberships[team.teamId].active === false || member.teamMemberships[team.teamId].status === "inactive"))) {
      return { eligible: false, obsolete: true, reason: "The volunteer is no longer active on this team." };
    }
    let user = null;
    if (member.userId) {
      const [membership, currentUser] = await Promise.all([
        getMembershipForUser(member.userId, action.churchId), getUserByUid(member.userId),
      ]);
      if (!membership || membership.status !== "active" || !currentUser || currentUser.disabled === true ||
          currentUser.disabledAt || currentUser.archivedAt) {
        return { eligible: false, obsolete: true, reason: "The volunteer account is no longer active." };
      }
      user = currentUser;
      if (!isNotificationEnabled("scheduleAssignments",
        normalizeNotificationPreferences(membership.notifications).scheduleAssignments)) {
        return { eligible: false, obsolete: true, reason: "Schedule email notifications are turned off for this account." };
      }
    }
    const address = resolveMemberAddress(member, () => ({ email: user?.primaryEmail || user?.email || "" }));
    const email = validEmail(normalizeEmail(address?.email || ""));
    if (!address?.reachable || !email) {
      return { eligible: false, obsolete: true, reason: "The volunteer has no current email address." };
    }

    const sourceRows = Array.isArray(action.initialAssignmentCoverage) ? action.initialAssignmentCoverage : [];
    if (!sourceRows.length || sourceRows.length > MAX_FOLLOW_UP_SLOTS) {
      return { eligible: false, obsolete: true, reviewRequired: true,
        reason: "The initial assignment coverage exceeds the safe follow-up limit." };
    }
    const sourceSnapshots = await Promise.all(sourceRows.map(({ id }) => db.collection(COLLECTIONS.notificationDeliveries).doc(id).get()));
    const occurrenceById = new Map((schedule.occurrences || []).map((row) => [row?.occurrenceId, row]));
    const pending = [];
    for (let index = 0; index < sourceRows.length; index += 1) {
      const source = sourceRows[index];
      const evidence = sourceSnapshots[index].exists ? sourceSnapshots[index].data() : null;
      const intentCoverage = Array.isArray(initialIntent.assignmentCoverage)
        ? initialIntent.assignmentCoverage.some((row) => row?.id === source.id &&
          row.occurrenceId === source.occurrenceId && row.cellKey === source.cellKey)
        : true;
      if (!intentCoverage || !evidence || evidence.status !== "sent" || evidence.event !== "schedule.assigned" ||
          !isScheduleAssignmentCoverageAccepted(evidence, memberId)) continue;
      const cell = schedule.assignments?.[source.occurrenceId]?.[source.cellKey];
      if (readAssignmentCellHolderId(cell) !== memberId) continue;
      const responseRecord = schedule.responses?.[source.occurrenceId]?.[source.cellKey];
      if (readAssignmentResponse(responseRecord, memberId).response !== "pending") continue;
      const occurrence = occurrenceById.get(source.occurrenceId);
      const startsAt = Date.parse(occurrence?.startsAt || "");
      if (!Number.isFinite(startsAt) || startsAt <= now().getTime()) continue;
      pending.push({ occurrenceId: source.occurrenceId, cellKey: source.cellKey, occurrence,
        responseRecord, memberId, positionId: String(source.cellKey || "").split("::")[0] });
    }
    if (!pending.length) return { eligible: false, obsolete: true,
      reason: "No upcoming assignments remain unanswered." };
    const positionIds = [...new Set(pending.map((row) => row.positionId))];
    const positions = await Promise.all(positionIds.map((positionId) => getDoc(COLLECTIONS.teamPositions, positionId)));
    const positionById = new Map(positionIds.map((positionId, index) => [positionId, positions[index]])
      .filter(([, row]) => Boolean(row)));
    const eligibleSlots = pending.filter((slot) => {
      const position = positionById.get(slot.positionId);
      return position && position.churchId === action.churchId && position.teamId === action.teamId && !position.archivedAt;
    }).map((slot) => ({ ...slot, position: positionById.get(slot.positionId) }));
    if (!eligibleSlots.length) return { eligible: false, obsolete: true,
      reason: "No current assignment positions remain eligible." };
    const priorFollowUpCoverage = followUpCoverageRows({ db, action, recipient: { email }, slots: eligibleSlots });
    const priorFollowUpSnapshots = await Promise.all(priorFollowUpCoverage.map((row) => row.ref.get()));
    const slots = eligibleSlots.filter((_slot, index) => !isScheduleAssignmentCoverageAccepted(
      priorFollowUpSnapshots[index].exists ? priorFollowUpSnapshots[index].data() : null,
      memberId,
    ));
    if (!slots.length) return { eligible: false, obsolete: true,
      reason: "No unanswered assignments remain outside accepted follow-up coverage." };
    const firstName = clean(member.firstName || "").split(/\s+/)[0];
    return { eligible: true, action: savedAction, church, team, schedule, defaults, override, member, email,
      firstName, slots,
      messageSourceFingerprint: messageSourceFingerprint({ church, team, member, email, slots }) };
  };

  // Re-read every authorization boundary in the dispatch transaction. The
  // preflight above prepares a useful message, while this transaction closes
  // the gap between that read and the irreversible provider call.
  const validateDispatch = async ({ db, transaction, action, recipientEmail, expectedSlotKeys,
    expectedMessageSourceFingerprint, now }) => {
    const sourceRows = Array.isArray(action.initialAssignmentCoverage) ? action.initialAssignmentCoverage : [];
    if (!sourceRows.length || sourceRows.length > MAX_FOLLOW_UP_SLOTS) return false;
    const memberId = action.recipientId;
    const memberRef = db.collection(COLLECTIONS.teamRosterMembers).doc(memberId);
    const refs = [
      db.collection(COLLECTIONS.churches).doc(action.churchId),
      db.collection(COLLECTIONS.teams).doc(action.teamId),
      db.collection(COLLECTIONS.teamSchedules).doc(action.scheduleId),
      db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(
        schedulingSettingsIdFor({ churchId: action.churchId })),
      db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(
        schedulingSettingsIdFor({ churchId: action.churchId, teamId: action.teamId })),
      db.collection(COLLECTIONS.notificationIntents).doc(action.initialIntentId),
      memberRef,
      ...sourceRows.map(({ id }) => db.collection(COLLECTIONS.notificationDeliveries).doc(id)),
    ];
    const followUpRows = followUpCoverageRows({ db, action, recipient: { email: recipientEmail },
      slots: sourceRows.map(({ occurrenceId, cellKey }) => ({ occurrenceId, cellKey })) });
    refs.push(...followUpRows.map((row) => row.ref));
    const sourcePositionIds = [...new Set(sourceRows.map(({ cellKey }) => String(cellKey || "").split("::")[0]).filter(Boolean))];
    refs.push(...sourcePositionIds.map((id) => db.collection(COLLECTIONS.teamPositions).doc(id)));
    const savedMember = (await transaction.get(memberRef));
    const member = savedMember.exists ? savedMember.data() : null;
    if (member?.userId) {
      refs.push(db.collection(COLLECTIONS.memberships).doc(`${action.churchId}_${member.userId}`));
      refs.push(db.collection(COLLECTIONS.users).doc(member.userId));
    }
    const uniqueRefs = [...new Map(refs.filter((ref) => ref.path !== memberRef.path)
      .map((ref) => [ref.path, ref])).values()];
    const snapshots = await Promise.all(uniqueRefs.map((ref) => transaction.get(ref)));
    const values = new Map(uniqueRefs.map((ref, index) => [ref.path,
      snapshots[index].exists ? snapshots[index].data() : null]));
    values.set(memberRef.path, savedMember.exists ? savedMember.data() : null);
    const read = (collection, id) => values.get(db.collection(collection).doc(id).path) || null;
    const church = read(COLLECTIONS.churches, action.churchId);
    const team = read(COLLECTIONS.teams, action.teamId);
    const schedule = read(COLLECTIONS.teamSchedules, action.scheduleId);
    const defaults = read(COLLECTIONS.teamSchedulingAutomationSettings,
      schedulingSettingsIdFor({ churchId: action.churchId }));
    const override = read(COLLECTIONS.teamSchedulingAutomationSettings,
      schedulingSettingsIdFor({ churchId: action.churchId, teamId: action.teamId }));
    const initialIntent = read(COLLECTIONS.notificationIntents, action.initialIntentId);
    const followUpCoverageBySlot = new Map(followUpRows.map((row) =>
      [`${row.occurrenceId}#${row.cellKey}`, read(COLLECTIONS.notificationDeliveries, row.id)]));
    const teamMode = override?.automaticAssignmentConfirmationFollowUpsMode || "inherit";
    const teamBoundary = override?.automaticAssignmentConfirmationFollowUpsActivatedAt ||
      defaults?.automaticAssignmentConfirmationFollowUpsActivatedAt || "";
    if (!church || church.archivedAt || !team || team.churchId !== action.churchId || team.archivedAt ||
        !schedule || schedule.churchId !== action.churchId || schedule.teamId !== action.teamId ||
        schedule.archivedAt || schedule.published !== true || schedule.publishedAt !== action.publicationAt ||
        !defaults || defaults.availabilityAutomationEnabled !== true ||
        defaults.automaticAssignmentConfirmationFollowUpsEnabled !== true ||
        defaults.availabilityEmailDeliveryEnabled !== true || teamMode === "disabled" ||
        defaults.automaticAssignmentConfirmationFollowUpsActivatedAt !== action.followUpActivationBoundaryAt ||
        defaults.availabilityAutomationActivatedAt !== action.availabilityAutomationActivationBoundaryAt ||
        defaults.availabilityEmailDeliveryActivatedAt !== action.availabilityEmailActivationBoundaryAt ||
        teamBoundary !== action.teamActivationBoundaryAt ||
        Date.parse(schedule.publishedAt || "") < Date.parse(action.followUpActivationBoundaryAt || "") ||
        Date.parse(schedule.publishedAt || "") < Date.parse(action.teamActivationBoundaryAt || "") ||
        !isValidPortableTimeZone(church.serviceTimeZone) || church.serviceTimeZone !== action.serviceTimeZone ||
        !initialIntent || initialIntent.status !== "sent" || initialIntent.channel !== "email" ||
        initialIntent.intentType !== "schedule_assignment_email_notification" ||
        initialIntent.churchId !== action.churchId || initialIntent.teamId !== action.teamId ||
        initialIntent.scheduleId !== action.scheduleId || initialIntent.recipientId !== memberId ||
        initialIntent.providerMessageId !== action.initialProviderMessageId ||
        Date.parse(initialIntent.providerAcceptedAt || "") !== Date.parse(action.initialAcceptedAt || "")) return false;

    if (!member || member.churchId !== action.churchId || member.archivedAt ||
        ["inactive", "archived"].includes(member.status) || !Array.isArray(team.memberIds) ||
        !team.memberIds.includes(memberId) || (member.teamMemberships?.[action.teamId] &&
          (member.teamMemberships[action.teamId].active === false || member.teamMemberships[action.teamId].status === "inactive"))) return false;
    let user = null;
    if (member.userId) {
      const membership = read(COLLECTIONS.memberships, `${action.churchId}_${member.userId}`);
      user = read(COLLECTIONS.users, member.userId);
      if (!membership || membership.status !== "active" || !user || user.disabled === true ||
          user.disabledAt || user.archivedAt || !isNotificationEnabled("scheduleAssignments",
            normalizeNotificationPreferences(membership.notifications).scheduleAssignments)) return false;
    }
    const address = resolveMemberAddress(member, () => ({ email: user?.primaryEmail || user?.email || "" }));
    if (!address?.reachable || validEmail(normalizeEmail(address.email || "")) !== recipientEmail) return false;

    const occurrenceById = new Map((schedule.occurrences || []).map((row) => [row?.occurrenceId, row]));
    const currentSlots = [];
    for (const source of sourceRows) {
      const evidence = read(COLLECTIONS.notificationDeliveries, source.id);
      const intentCoverage = Array.isArray(initialIntent?.assignmentCoverage)
        ? initialIntent.assignmentCoverage.some((row) => row?.id === source.id &&
          row.occurrenceId === source.occurrenceId && row.cellKey === source.cellKey)
        : true;
      if (!intentCoverage || !evidence || evidence.status !== "sent" || evidence.event !== "schedule.assigned" ||
          !isScheduleAssignmentCoverageAccepted(evidence, memberId)) continue;
      const cell = schedule.assignments?.[source.occurrenceId]?.[source.cellKey];
      const occurrence = occurrenceById.get(source.occurrenceId);
      if (readAssignmentCellHolderId(cell) !== memberId ||
          readAssignmentResponse(schedule.responses?.[source.occurrenceId]?.[source.cellKey], memberId).response !== "pending" ||
          !Number.isFinite(Date.parse(occurrence?.startsAt || "")) || Date.parse(occurrence.startsAt) <= now().getTime()) continue;
      const positionId = String(source.cellKey || "").split("::")[0];
      const position = read(COLLECTIONS.teamPositions, positionId);
      if (!position || position.churchId !== action.churchId || position.teamId !== action.teamId || position.archivedAt) continue;
      const followUpCoverage = followUpCoverageBySlot.get(`${source.occurrenceId}#${source.cellKey}`);
      if (isScheduleAssignmentCoverageAccepted(followUpCoverage, memberId)) continue;
      currentSlots.push({ occurrenceId: source.occurrenceId, cellKey: source.cellKey,
        occurrence, position, responseRecord: schedule.responses?.[source.occurrenceId]?.[source.cellKey], memberId });
    }
    const currentSlotKeys = currentSlots.map(({ occurrenceId, cellKey }) => `${occurrenceId}#${cellKey}`).sort();
    const savedSlotKeys = [...expectedSlotKeys].sort();
    const currentMessageSourceFingerprint = messageSourceFingerprint({ church, team, member,
      email: recipientEmail, slots: currentSlots });
    return JSON.stringify(currentSlotKeys) === JSON.stringify(savedSlotKeys) &&
      currentMessageSourceFingerprint === expectedMessageSourceFingerprint;
  };

  const buildMessage = async ({ context, slots, now, intent }) => {
    const groupByOccurrence = new Map();
    for (const slot of slots) {
      const row = groupByOccurrence.get(slot.occurrenceId) || {
        serviceName: clean(slot.occurrence.name) || "Service",
        startsAt: slot.occurrence.startsAt,
        serviceDate: slot.occurrence.serviceDate || "",
        positionNames: [],
      };
      row.positionNames.push(clean(slot.position.name || slot.position.label) || "Volunteer position");
      groupByOccurrence.set(slot.occurrenceId, row);
    }
    const assignments = [...groupByOccurrence.values()].map((row) => ({
      ...row,
      positionName: [...new Set(row.positionNames)].sort().join(", "),
    }));
    const expiresAt = Date.parse(intent.createdAt || stamp(now)) + 120 * 24 * 60 * 60 * 1000;
    if (!Number.isFinite(expiresAt) || expiresAt <= now().getTime()) return null;
    const when = (assignment) => {
      const date = new Date(assignment.startsAt || "");
      if (Number.isFinite(date.getTime())) return date.toLocaleString("en-US", {
        timeZone: context.church.serviceTimeZone, weekday: "long", month: "long", day: "numeric",
        hour: "numeric", minute: "2-digit", timeZoneName: "short",
      });
      return "Date and time to be confirmed";
    };
    const reviewUrl = buildAssignmentResponseUrl({ churchId: context.action.churchId,
      scheduleId: context.action.scheduleId, memberId: context.action.recipientId }, "", expiresAt);
    const rendered = await renderScheduleAssignmentEmail({
      churchName: clean(context.church.name) || "WorshipSync",
      memberFirstName: context.firstName,
      assignments: assignments.map((row) => ({ serviceName: row.serviceName, when: when(row),
        positionName: row.positionName, teamName: clean(context.team.name || "") })),
      acceptUrl: "",
      declineUrl: "",
      reviewUrl,
      confirmationFollowUp: true,
      scheduleUrl: `${appBaseUrl}/#/my-schedule`,
    });
    return { subject: "Please confirm your scheduled assignments", ...rendered };
  };

  const saveIntentAndBindAction = async ({ db, action, claimToken, identity, recipient, slots, now, runId }) => {
    const actionRef = actionRefFor(db, action);
    const intentRef = db.collection(COLLECTIONS.notificationIntents).doc(identity.intentId);
    const slotKeys = slots.map(({ occurrenceId, cellKey }) => [occurrenceId, cellKey]);
    const coverageRows = followUpCoverageRows({ db, action, recipient, slots });
    const assignmentSnapshotHash = hashValue(JSON.stringify(stableValue(slots.map((slot) => [
      slot.occurrenceId, slot.cellKey, slot.occurrence.name || "", slot.occurrence.startsAt || "",
      slot.position.name || slot.position.label || "",
    ]))));
    const assignedSlotSnapshotHash = hashValue(JSON.stringify(stableValue(slotKeys)));
    return db.runTransaction(async (transaction) => {
      const [actionSnapshot, intentSnapshot] = await Promise.all([transaction.get(actionRef), transaction.get(intentRef)]);
      if (!actionSnapshot.exists || actionSnapshot.data().state !== "claimed" || actionSnapshot.data().claimToken !== claimToken) return { stale: true };
      const currentAction = actionSnapshot.data();
      if (currentAction.followUpIntentId && currentAction.followUpIntentId !== intentRef.id) {
        const priorIntentSnapshot = await transaction.get(
          db.collection(COLLECTIONS.notificationIntents).doc(currentAction.followUpIntentId),
        );
        if (!priorIntentSnapshot.exists || priorIntentSnapshot.data().status !== "suppressed" ||
            (priorIntentSnapshot.data().providerDispatchClaimedAt &&
              priorIntentSnapshot.data().failureClassification !== "retry_suppressed_after_known_rejection")) {
          return { changedIntent: currentAction.followUpIntentId };
        }
      }
      if (intentSnapshot.exists) {
        const row = intentSnapshot.data();
        if (row.churchId !== action.churchId || row.teamId !== action.teamId || row.scheduleId !== action.scheduleId ||
            row.recipientId !== action.recipientId || row.intentType !== PURPOSE || row.channel !== "email" ||
            row.idempotencyKey !== identity.idempotencyKey || row.providerIdempotencyKey !== identity.providerIdempotencyKey) {
          return { conflict: true };
        }
      } else {
        transaction.create(intentRef, {
          ...identity,
          churchId: action.churchId,
          teamId: action.teamId,
          scheduleId: action.scheduleId,
          sourceType: "team_schedule",
          sourceId: action.scheduleId,
          sourceVersion: action.publicationAt,
          intentType: PURPOSE,
          channel: "email",
          recipientId: action.recipientId,
          memberId: action.recipientId,
          recipientType: "roster_member",
          recipientEmail: recipient.email,
          operationId: action.actionId,
          createdByRunId: runId || null,
          deliveryAuthorization: { kind: "automatic", activationBoundaryAt: action.followUpActivationBoundaryAt },
          assignmentSnapshotHash,
          assignedSlotSnapshotHash,
          assignmentCoverage: coverageRows.map(({ id, occurrenceId, cellKey }) => ({ id, occurrenceId, cellKey })),
          coverageEvent: COVERAGE_EVENT,
          messageFingerprint: "",
          status: "ready",
          attemptCount: 0,
          createdByAutomation: true,
          createdAt: stamp(now),
          updatedAt: stamp(now),
        });
      }
      transaction.set(actionRef, { followUpIntentId: intentRef.id,
        result: { lifecycle: "assignment_confirmation_follow_up_prepared", recipientCount: 1,
          assignmentCount: slots.length, unansweredRecipientCount: 1, unansweredAssignmentCount: slots.length },
        updatedAt: stamp(now) }, { merge: true });
      return { ref: intentRef, intentId: intentRef.id, coverageRows, assignmentSnapshotHash, assignedSlotSnapshotHash };
    });
  };

  const suppressReadyIntent = async ({ db, action, claimToken, intentRef, reason, now }) => {
    const actionRef = actionRefFor(db, action);
    return db.runTransaction(async (transaction) => {
      const [actionSnapshot, intentSnapshot] = await Promise.all([transaction.get(actionRef), transaction.get(intentRef)]);
      if (!actionSnapshot.exists || actionSnapshot.data().state !== "claimed" || actionSnapshot.data().claimToken !== claimToken ||
          !intentSnapshot.exists || !["ready", "retryable_failure"].includes(intentSnapshot.data().status)) return false;
      const intent = intentSnapshot.data();
      const knownRejectedRetry = intent.status === "retryable_failure" &&
        intent.failureClassification === "provider_rejected_retryable";
      if (intent.providerDispatchClaimedAt && !knownRejectedRetry) return false;
      transaction.set(intentRef, { status: "suppressed", suppressionReason: reason,
        failureClassification: knownRejectedRetry ? "retry_suppressed_after_known_rejection" : "eligibility_changed_before_dispatch",
        nextAttemptAt: null, updatedAt: stamp(now) }, { merge: true });
      return true;
    });
  };

  const deliver = async ({ churchId, teamId, action, claimToken, mode, runId, now = () => new Date() }) => {
    const db = requireFirestore?.();
    if (!db) return { blocked: true, reason: "Durable assignment follow-up delivery is unavailable." };
    const actionRef = actionRefFor(db, action);
    let priorIntent = action.followUpIntentId
      ? await getDoc(COLLECTIONS.notificationIntents, action.followUpIntentId) : null;
    if (priorIntent?.status === "sending") {
      const coverageRefs = (priorIntent.assignmentCoverage || []).map((slot) => slot?.id
        ? db.collection(COLLECTIONS.notificationDeliveries).doc(slot.id) : null).filter(Boolean);
      const recovered = await recoverExpiredSchedulingEmailLease({ db,
        ref: db.collection(COLLECTIONS.notificationIntents).doc(action.followUpIntentId),
        actionRef, actionClaimToken: claimToken, coverageRefs, timestamp: () => stamp(now), now });
      if (recovered.stale) return { blocked: true, reason: "The assignment follow-up claim is no longer current." };
      if (recovered.active) return { blocked: true, retryAt: recovered.leaseExpiresAt,
        reason: "The assignment follow-up provider call is still being reconciled." };
      priorIntent = await getDoc(COLLECTIONS.notificationIntents, action.followUpIntentId);
    }
    if (priorIntent?.status === "sent") return { completed: true, acceptedCount: 1,
      acceptedAssignmentCount: priorIntent.assignmentCoverage?.length || 0,
      recipientCount: 1, assignmentCount: priorIntent.assignmentCoverage?.length || 0 };
    if (priorIntent && ["unknown", "review_required", "failed"].includes(priorIntent.status)) {
      return { reviewRequired: true, reason: priorIntent.reviewReason || priorIntent.lastError ||
        "The prior follow-up provider outcome needs review.", uncertainCount: 1,
        recipientCount: 1, assignmentCount: priorIntent.assignmentCoverage?.length || 0 };
    }
    const current = await readAuthorization({ db, action, claimToken, now });
    if (!current.eligible) {
      if (current.claimLost) return { blocked: true, reason: current.reason };
      if (priorIntent && ["ready", "retryable_failure"].includes(priorIntent.status)) {
        await suppressReadyIntent({ db, action, claimToken,
          intentRef: db.collection(COLLECTIONS.notificationIntents).doc(action.followUpIntentId),
          reason: current.reason || "follow_up_no_longer_eligible", now });
      }
      return { skipped: !current.reviewRequired, reviewRequired: Boolean(current.reviewRequired), reason: current.reason,
        recipientCount: priorIntent ? 1 : 0, assignmentCount: 0,
        suppressedAssignmentCount: priorIntent?.assignmentCoverage?.length || action.initialAssignmentCoverage?.length || 0 };
    }
    if (current.action.churchId !== churchId || current.action.teamId !== teamId) {
      return { blocked: true, reason: "The assignment follow-up scope changed." };
    }
    const slots = current.slots.map(({ occurrenceId, cellKey }) => ({ occurrenceId, cellKey }));
    const identity = operationIdentity({ action, recipient: { email: current.email }, slots });
    if (priorIntent && current.action.followUpIntentId !== identity.intentId) {
      if (priorIntent.providerDispatchClaimedAt) {
        const intentRef = db.collection(COLLECTIONS.notificationIntents).doc(current.action.followUpIntentId);
        await db.runTransaction(async (transaction) => {
          const [actionSnapshot, intentSnapshot] = await Promise.all([transaction.get(actionRef), transaction.get(intentRef)]);
          if (actionSnapshot.exists && actionSnapshot.data().state === "claimed" && actionSnapshot.data().claimToken === claimToken && intentSnapshot.exists) {
            transaction.set(intentRef, { status: "review_required", failureClassification: "payload_changed_after_provider_attempt",
              reviewReason: "The follow-up destination or assignment content changed after a provider attempt. Review before sending again.",
              updatedAt: stamp(now) }, { merge: true });
          }
        });
        return { reviewRequired: true, reason: "The follow-up changed after a provider attempt and needs review.", uncertainCount: 1 };
      }
      await suppressReadyIntent({ db, action, claimToken,
        intentRef: db.collection(COLLECTIONS.notificationIntents).doc(current.action.followUpIntentId),
        reason: "follow_up_payload_changed_before_provider_attempt", now });
      priorIntent = null;
    }

    const prepared = await saveIntentAndBindAction({ db, action, claimToken, identity,
      recipient: { email: current.email }, slots: current.slots, now, runId });
    if (prepared.stale || prepared.conflict || prepared.changedIntent) return { blocked: true,
      reviewRequired: Boolean(prepared.conflict), reason: prepared.conflict
        ? "The follow-up identity is occupied by unrelated delivery data." : "The assignment follow-up claim changed." };
    const intentSnapshot = await prepared.ref.get();
    if (!intentSnapshot.exists) return { blocked: true, reason: "The follow-up intent could not be prepared." };
    let intentRow = { ...intentSnapshot.data(), ref: prepared.ref };
    if (["unknown", "review_required"].includes(intentRow.status)) return { reviewRequired: true,
      reason: intentRow.reviewReason || "The provider outcome needs review.", uncertainCount: 1 };
    if (intentRow.status === "sent") return { completed: true, acceptedCount: 1, acceptedAssignmentCount: intentRow.assignmentCoverage?.length || 0 };

    const renderFor = (authorization, slots) => buildMessage({
      context: { action, church: authorization.church, team: authorization.team,
        firstName: authorization.firstName },
      slots, now, intent: intentRow,
    });
    const persistFingerprint = async ({ fingerprint, slots, sendClaimToken = null }) => db.runTransaction(async (transaction) => {
      const [actionSnapshot, savedIntent] = await Promise.all([transaction.get(actionRef), transaction.get(prepared.ref)]);
      const saved = savedIntent.exists ? savedIntent.data() : null;
      if (!actionSnapshot.exists || actionSnapshot.data().state !== "claimed" || actionSnapshot.data().claimToken !== claimToken ||
          !saved || saved.providerDispatchClaimedAt ||
          (sendClaimToken
            ? saved.status !== "sending" || saved.claimToken !== sendClaimToken
            : saved.status !== "ready")) return false;
      transaction.set(prepared.ref, {
        messageFingerprint: fingerprint,
        assignmentSnapshotHash: hashValue(JSON.stringify(stableValue(slots.map((slot) => [
          slot.occurrenceId, slot.cellKey, slot.occurrence.name || "", slot.occurrence.startsAt || "",
          slot.position.name || slot.position.label || "",
        ])))),
        assignedSlotSnapshotHash: hashValue(JSON.stringify(stableValue(slots.map((slot) => [
          slot.occurrenceId, slot.cellKey,
        ])))),
        updatedAt: stamp(now),
      }, { merge: true });
      return true;
    });
    const fingerprintFor = async (authorization, slots, sendClaimToken = null) => {
      const renderedMessage = await renderFor(authorization, slots);
      if (!renderedMessage) return { unsafe: true };
      const fingerprint = hashValue(JSON.stringify([renderedMessage.subject, renderedMessage.text, renderedMessage.html]));
      if (intentRow.messageFingerprint && intentRow.messageFingerprint !== fingerprint && intentRow.providerDispatchClaimedAt) {
        return { attemptedPayloadChanged: true };
      }
      if (!intentRow.messageFingerprint || intentRow.messageFingerprint !== fingerprint) {
        const saved = await persistFingerprint({ fingerprint, slots, sendClaimToken });
        if (!saved) return { changed: true };
        intentRow.messageFingerprint = fingerprint;
      }
      return { rendered: renderedMessage, fingerprint };
    };

    if (mode !== "live") {
      const preparedMessage = await fingerprintFor(current, current.slots);
      if (preparedMessage.unsafe) return { reviewRequired: true,
        reason: "The response link could not be prepared safely.", uncertainCount: 1 };
      if (preparedMessage.attemptedPayloadChanged) return { reviewRequired: true,
        reason: "The follow-up email changed after a provider attempt.", uncertainCount: 1 };
      if (preparedMessage.changed) return { blocked: true, reason: "The follow-up changed while it was being refreshed." };
      return { preparedOnly: true, recipientCount: 1,
        assignmentCount: current.slots.length, unansweredRecipientCount: 1,
        unansweredAssignmentCount: current.slots.length, lifecycle: "assignment_confirmation_follow_up_prepared" };
    }
    const providerReady = automaticEmailDeliveryEnabled &&
      (typeof emailDeliveryConfigured === "function" ? emailDeliveryConfigured() : emailDeliveryConfigured) &&
      typeof sendEmail === "function";
    if (!providerReady) return { blocked: true, reason: !automaticEmailDeliveryEnabled
      ? "The SCHEDULING_AUTOMATION_EMAIL_ENABLED server gate is off."
      : "Automatic email delivery is not configured on this server.", recipientCount: 1, assignmentCount: current.slots.length };

    const coverageRows = prepared.coverageRows;
    const claimTokenForSend = randomUUID();
    const claimed = await claimScheduleAssignmentEmail({ db, ref: prepared.ref, actionRef,
      actionClaimToken: claimToken, coverageRows, recipientId: action.recipientId,
      claimToken: claimTokenForSend, timestamp: () => stamp(now), now, leaseMs: SEND_LEASE_MS });
    if (claimed.terminal === "sent") return { skipped: true, completed: true, acceptedCount: 0,
      suppressedAssignmentCount: current.slots.length, recipientCount: 1, assignmentCount: current.slots.length };
    if (claimed.terminal !== "claimed") return { blocked: true,
      reviewRequired: claimed.terminal === "review", reason: `Follow-up delivery is ${claimed.terminal}.`,
      retryAt: claimed.nextAttemptAt };

    if (claimed.toSendRows.length !== current.slots.length) {
      await finishScheduleAssignmentEmail({ db, ref: prepared.ref, coverageRows: claimed.toSendRows,
        claimToken: claimTokenForSend, actionRef, actionClaimToken: claimToken, now,
        status: "ready", failureClassification: "shared_coverage_changed_before_dispatch",
        reviewReason: null, nextAttemptAt: null, timestamp: () => stamp(now) });
      return { retryAt: new Date(now().getTime() + 1000).toISOString(), recipientCount: 1,
        assignmentCount: current.slots.length,
        reason: "Accepted assignment coverage changed while preparing the follow-up. Rechecking before dispatch." };
    }

    const latest = await readAuthorization({ db, action, claimToken, now });
    const latestSlotKeys = latest.eligible ? latest.slots.map(({ occurrenceId, cellKey }) => `${occurrenceId}#${cellKey}`).sort() : [];
    const expectedSlotKeys = claimed.toSendRows.map(({ occurrenceId, cellKey }) => `${occurrenceId}#${cellKey}`).sort();
    if (!latest.eligible || latest.email !== current.email || JSON.stringify(latestSlotKeys) !== JSON.stringify(expectedSlotKeys)) {
      await finishScheduleAssignmentEmail({ db, ref: prepared.ref, coverageRows: claimed.toSendRows,
        claimToken: claimTokenForSend, actionRef, actionClaimToken: claimToken, now,
        status: latest.claimLost ? "unknown" : "suppressed",
        failureClassification: latest.claimLost ? "action_claim_lost_before_dispatch" : "eligibility_changed_before_dispatch",
        reviewReason: latest.reason || "The volunteer responded or the assignment changed before provider dispatch.",
        timestamp: () => stamp(now) });
      return latest.claimLost ? { blocked: true, reason: latest.reason } : { skipped: true,
        suppressedAssignmentCount: current.slots.length, recipientCount: 1, assignmentCount: current.slots.length };
    }
    const latestSlotsByKey = new Map(latest.slots.map((slot) => [`${slot.occurrenceId}#${slot.cellKey}`, slot]));
    const dispatchSlots = claimed.toSendRows.map(({ occurrenceId, cellKey }) =>
      latestSlotsByKey.get(`${occurrenceId}#${cellKey}`));
    const dispatchMessage = await fingerprintFor(latest, dispatchSlots, claimTokenForSend);
    if (dispatchMessage.unsafe || dispatchMessage.attemptedPayloadChanged || dispatchMessage.changed) {
      await finishScheduleAssignmentEmail({ db, ref: prepared.ref, coverageRows: claimed.toSendRows,
        claimToken: claimTokenForSend, actionRef, actionClaimToken: claimToken, now,
        status: dispatchMessage.attemptedPayloadChanged ? "review_required" : "ready",
        failureClassification: dispatchMessage.attemptedPayloadChanged ? "payload_changed_after_provider_attempt" :
          "message_refresh_failed_before_dispatch",
        reviewReason: dispatchMessage.attemptedPayloadChanged
          ? "The follow-up email changed after a provider attempt. Review before sending again."
          : "The follow-up message could not be refreshed before provider dispatch.",
        nextAttemptAt: null, timestamp: () => stamp(now) });
      return dispatchMessage.attemptedPayloadChanged
        ? { reviewRequired: true, reason: "The follow-up email changed after a provider attempt.", uncertainCount: 1 }
        : { blocked: true, retryAt: new Date(now().getTime() + 1000).toISOString(),
          reason: "The follow-up message could not be refreshed before dispatch." };
    }
    const dispatchConfirmed = await confirmScheduleAssignmentEmailDispatch({ db, ref: prepared.ref,
      coverageRows: claimed.toSendRows, actionRef, actionClaimToken: claimToken,
      claimToken: claimTokenForSend, now,
      validateDispatch: ({ transaction }) => validateDispatch({ db, transaction, action,
        recipientEmail: latest.email, expectedSlotKeys,
        expectedMessageSourceFingerprint: latest.messageSourceFingerprint, now }) });
    if (!dispatchConfirmed) {
      await finishScheduleAssignmentEmail({ db, ref: prepared.ref, coverageRows: claimed.toSendRows,
        claimToken: claimTokenForSend, actionRef, actionClaimToken: claimToken, now,
        status: "suppressed", failureClassification: "eligibility_changed_before_dispatch",
        reviewReason: "The volunteer, assignment, or follow-up authorization changed before provider dispatch.",
        timestamp: () => stamp(now) });
      return { skipped: true, suppressedAssignmentCount: current.slots.length,
        recipientCount: 1, assignmentCount: current.slots.length };
    }
    try {
      const response = await sendEmail({ to: latest.email, subject: dispatchMessage.rendered.subject,
        textBody: dispatchMessage.rendered.text, htmlBody: dispatchMessage.rendered.html,
        tags: { type: PURPOSE, source: "scheduling_automation" },
        idempotencyKey: identity.providerIdempotencyKey, requireProviderAcceptance: true, timeoutMs: 25_000 });
      const providerMessageId = String(response?.id || "").trim();
      if (!providerMessageId) {
        await finishScheduleAssignmentEmail({ db, ref: prepared.ref, coverageRows: claimed.toSendRows,
          claimToken: claimTokenForSend, status: "unknown", failureClassification: "missing_provider_receipt",
          reviewReason: "The provider response did not include an acceptance receipt.", timestamp: () => stamp(now) });
        return { reviewRequired: true, reason: "The provider response did not include an acceptance receipt.", uncertainCount: 1 };
      }
      const accepted = await acceptScheduleAssignmentEmail({ db, ref: prepared.ref,
        coverageRows: claimed.toSendRows, recipientId: action.recipientId,
        claimToken: claimTokenForSend, providerMessageId, timestamp: () => stamp(now) });
      return accepted ? { completed: true, acceptedCount: 1, acceptedAssignmentCount: claimed.toSendRows.length,
        recipientCount: 1, assignmentCount: claimed.toSendRows.length } : { reviewRequired: true,
        reason: "Provider acceptance could not be reconciled with durable assignment coverage.", uncertainCount: 1 };
    } catch (error) {
      const status = Number(error?.statusCode || error?.status || error?.response?.status || 0);
      if (status === 429) {
        const firstAttemptAt = intentRow.firstAttemptAt || stamp(now);
        const safeToRetryUntil = new Date(Date.parse(firstAttemptAt) + SAFE_RETRY_WINDOW_MS).toISOString();
        const retryAt = new Date(now().getTime() + 60_000).toISOString();
        await finishScheduleAssignmentEmail({ db, ref: prepared.ref, coverageRows: claimed.toSendRows,
          claimToken: claimTokenForSend, status: "retryable_failure", nextAttemptAt: retryAt, safeToRetryUntil,
          failureClassification: "provider_rejected_retryable", lastError: "Email provider asked the sender to retry later.",
          timestamp: () => stamp(now) });
        return { retryAt, retryableFailureCount: 1, recipientCount: 1, assignmentCount: current.slots.length };
      }
      const rejected = status >= 400 && status < 500 && status !== 409;
      await finishScheduleAssignmentEmail({ db, ref: prepared.ref, coverageRows: claimed.toSendRows,
        claimToken: claimTokenForSend, status: rejected ? "failed" : "unknown",
        failureClassification: rejected ? "provider_rejected" : "provider_outcome_uncertain",
        reviewReason: rejected ? null : "The provider outcome could not be confirmed; automatic resend is held.",
        lastError: rejected ? "The email provider rejected the request." : "Email outcome could not be confirmed.",
        timestamp: () => stamp(now) });
      return rejected ? { failed: true, reviewRequired: true, failedCount: 1,
        reason: "The email provider rejected the follow-up. Review the intent before taking further action.",
        recipientCount: 1, assignmentCount: current.slots.length }
        : { reviewRequired: true, reason: "The provider outcome could not be confirmed.", uncertainCount: 1 };
    }
  };

  return { deliver };
};

