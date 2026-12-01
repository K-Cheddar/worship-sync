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
import { evaluateUpcomingServiceReminderSpacing, resolveUpcomingServiceReminderAuthorization } from "./schedulingUpcomingServiceReminderPolicy.js";

const PURPOSE = "upcoming_service_reminder";
const COVERAGE_EVENT = "schedule.upcoming_service_reminder";
const MAX_SLOTS = 80;
const SEND_LEASE_MS = 5 * 60_000;
const SAFE_RETRY_WINDOW_MS = 23 * 60 * 60_000;
const SPACING_MS = 24 * 60 * 60_000;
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

/** One action covers one volunteer and one canonical logical service occurrence. */
export const createSchedulingUpcomingServiceReminderOperation = ({
  COLLECTIONS, requireFirestore, getDoc, getUserByUid, getMembershipForUser,
  normalizeEmail, resolveMemberAddress, normalizeNotificationPreferences,
  isNotificationEnabled, hashValue, isValidPortableTimeZone, sendEmail,
  emailDeliveryConfigured, automaticEmailDeliveryEnabled, renderScheduleAssignmentEmail,
  buildAssignmentResponseUrl, appBaseUrl,
}) => {
  const stamp = (now) => now().toISOString();
  const actionRefFor = (db, action) => db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId);
  const get = async (collection, id) => id ? getDoc(collection, id) : null;
  const reminderRows = ({ db, action, email, slots }) => scheduleAssignmentCoverageRows({
    churchId: action.churchId, scheduleId: action.scheduleId, recipientEmail: email,
    memberId: action.recipientId, slots: slots.map((slot) => ({ ...slot,
      coverageOccurrenceId: action.logicalOccurrenceId })), hashValue, collections: COLLECTIONS,
    db, event: COVERAGE_EVENT, coverageRecipient: action.recipientId,
  });
  const identityFor = ({ action, email, slots }) => scheduleAssignmentEmailIdentity({
    churchId: action.churchId, scheduleId: action.scheduleId, memberId: action.recipientId, email,
    purpose: PURPOSE, hashValue,
    slots: slots.map((slot) => ({ occurrenceId: action.logicalOccurrenceId, cellKey: slot.cellKey })),
  });
  const actionClaimIsCurrent = (saved, claimToken, now) => saved?.state === "claimed" &&
    saved.claimToken === claimToken && Date.parse(saved.claimExpiresAt || "") > now().getTime();

  const readAuthorization = async ({ db, action, claimToken, now }) => {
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
    if (!defaults || !resolveUpcomingServiceReminderAuthorization({ defaults, override, dueAt: action.dueAt }).eligible ||
        defaults.automaticUpcomingServiceRemindersActivatedAt !== action.reminderActivationBoundaryAt ||
        defaults.availabilityAutomationActivatedAt !== action.automationActivationBoundaryAt ||
        defaults.availabilityEmailDeliveryActivatedAt !== action.emailActivationBoundaryAt ||
        (override?.automaticUpcomingServiceRemindersMode || "inherit") !== action.teamReminderMode ||
        (override?.automaticUpcomingServiceRemindersActivatedAt || defaults.automaticUpcomingServiceRemindersActivatedAt) !== action.teamActivationBoundaryAt) {
      return { eligible: false, obsolete: true, reason: "Upcoming service reminder authorization changed." };
    }
    if (!isValidPortableTimeZone(church.serviceTimeZone) || church.serviceTimeZone !== action.serviceTimeZone) {
      return { eligible: false, reviewRequired: true, reason: "The church timezone changed or is invalid." };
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
    if (!address?.reachable || !email) return { eligible: false, obsolete: true,
      reason: "The volunteer has no current email address." };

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
        candidates.push({ occurrenceId, cellKey, cell, occurrence, positionId, response,
          responseRecord: schedule.responses?.[occurrenceId]?.[cellKey] || null });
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

    const rows = reminderRows({ db, action, email, slots: uniqueSlots });
    const initialIds = action.initialCoverageByCell || {};
    const followUpIds = action.followUpCoverageByCell || {};
    const evidenceIds = uniqueSlots.flatMap((slot) => [
      ...coverageIdsFor(initialIds, slot.cellKey), ...coverageIdsFor(followUpIds, slot.cellKey),
    ]);
    const [reminderSnapshots, evidenceSnapshots] = await Promise.all([
      Promise.all(rows.map((row) => row.ref.get())),
      Promise.all(evidenceIds.map((id) => db.collection(COLLECTIONS.notificationDeliveries).doc(id).get())),
    ]);
    const evidenceById = new Map(evidenceIds.map((id, index) => [id,
      evidenceSnapshots[index].exists ? evidenceSnapshots[index].data() : null]));
    const covered = [];
    let retryAt = "";
    let spacingSuppressedCount = 0;
    const nowMs = now().getTime();
    for (let index = 0; index < uniqueSlots.length; index += 1) {
      const slot = uniqueSlots[index];
      const reminderAccepted = isScheduleAssignmentCoverageAccepted(
        reminderSnapshots[index].exists ? reminderSnapshots[index].data() : null, memberId);
      if (reminderAccepted) continue;
      if (slot.response === "pending") {
        const hasInitialEvidence = coverageIdsFor(initialIds, slot.cellKey).some((id) => {
          const initial = evidenceById.get(id);
          return initial?.status === "sent" && initial.event === "schedule.assigned" &&
            isScheduleAssignmentCoverageAccepted(initial, memberId);
        });
        if (!hasInitialEvidence) continue;
      }
      const latestRelated = [...coverageIdsFor(initialIds, slot.cellKey), ...coverageIdsFor(followUpIds, slot.cellKey)]
        .map((id) => evidenceById.get(id))
        .filter((row) => row?.status === "sent" && Number.isFinite(Date.parse(row.providerAcceptedAt || row.sentAt || "")))
        .sort((left, right) => Date.parse(right.providerAcceptedAt || right.sentAt) - Date.parse(left.providerAcceptedAt || left.sentAt))[0];
      const acceptedAt = Date.parse(latestRelated?.providerAcceptedAt || latestRelated?.sentAt || "");
      const spacing = evaluateUpcomingServiceReminderSpacing({ acceptedAt: latestRelated?.providerAcceptedAt || latestRelated?.sentAt,
        now: now(), serviceStartAt: slot.occurrence.startsAt, minimumSpacingMs: SPACING_MS });
      if (!spacing.eligible) {
        if (spacing.suppressed) spacingSuppressedCount += 1;
        if (spacing.retryAt && (!retryAt || Date.parse(spacing.retryAt) > Date.parse(retryAt))) retryAt = spacing.retryAt;
        continue;
      }
      covered.push(slot);
    }
    if (retryAt) return { eligible: false, waitingForSpacing: true, retryAt,
      reason: "A related automatic email was accepted within the last 24 hours." };
    if (!covered.length) return { eligible: false, obsolete: true, spacingSuppressedCount,
      reason: spacingSuppressedCount ? "The service is within 24 hours and a related automatic email was sent recently." :
        "No assignment remains eligible for a reminder." };
    const firstName = clean(member.firstName || "").split(/\s+/)[0];
    return { eligible: true, action: savedAction, church, defaults, override, team, schedule, member, email,
      firstName, slots: covered, allSlots: uniqueSlots, messageSourceFingerprint: hashValue(JSON.stringify(stableValue({
        churchName: church.name || "", teamName: team.name || "", firstName, email,
        slots: covered.map((slot) => [slot.occurrenceId, slot.cellKey, slot.occurrence.startsAt,
          slot.occurrence.name, slot.position.name || slot.position.label, slot.response]),
      }))), spacingRetryAt: retryAt, spacingSuppressedCount };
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
    const coverageRows = reminderRows({ db, action, email: current.email, slots });
    const slotSnapshotHash = hashValue(JSON.stringify(stableValue(slots.map((slot) => [slot.occurrenceId, slot.cellKey]))));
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
            occurrenceId: row.occurrenceId, coverageOccurrenceId: row.coverageOccurrenceId, cellKey: row.cellKey })),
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
    expectedMessageFingerprint, now, coverageRows }) => {
    const actionRef = actionRefFor(db, action);
    const evidenceIds = [...new Set([
      ...Object.keys(action.initialCoverageByCell || {}).flatMap((key) => coverageIdsFor(action.initialCoverageByCell, key)),
      ...Object.keys(action.followUpCoverageByCell || {}).flatMap((key) => coverageIdsFor(action.followUpCoverageByCell, key)),
    ])];
    const refs = [
      actionRef,
      db.collection(COLLECTIONS.churches).doc(action.churchId),
      db.collection(COLLECTIONS.teams).doc(action.teamId),
      db.collection(COLLECTIONS.teamSchedules).doc(action.scheduleId),
      db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(schedulingSettingsIdFor({ churchId: action.churchId })),
      db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(schedulingSettingsIdFor({ churchId: action.churchId, teamId: action.teamId })),
      db.collection(COLLECTIONS.teamRosterMembers).doc(action.recipientId),
      ...coverageRows.map((row) => row.ref),
      ...evidenceIds.map((id) => db.collection(COLLECTIONS.notificationDeliveries).doc(id)),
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
        const next = { occurrenceId, cellKey, occurrence, position, response };
        if (!previous || (response === "pending" && previous.response !== "pending") ||
            Date.parse(occurrence.startsAt || "") < Date.parse(previous.occurrence.startsAt || "")) {
          slotMap.set(cellKey, { ...previous, ...next,
            response: response === "pending" || previous?.response === "pending" ? "pending" : "accepted" });
        } else if (response === "pending") previous.response = "pending";
      }
    }
    const reminderCoverageByKey = new Map(coverageRows.map((row) => [row.cellKey,
      values.get(row.ref.path)]));
    const currentSlots = [...slotMap.values()].filter((slot) => {
      if (isScheduleAssignmentCoverageAccepted(reminderCoverageByKey.get(slot.cellKey), action.recipientId)) return false;
      const evidenceIdsForCell = [...coverageIdsFor(action.initialCoverageByCell, slot.cellKey),
        ...coverageIdsFor(action.followUpCoverageByCell, slot.cellKey)];
      const latestRelated = evidenceIdsForCell.map((id) => values.get(db.collection(COLLECTIONS.notificationDeliveries).doc(id).path))
        .filter((row) => row?.status === "sent" && Number.isFinite(Date.parse(row.providerAcceptedAt || row.sentAt || "")))
        .sort((left, right) => Date.parse(right.providerAcceptedAt || right.sentAt) - Date.parse(left.providerAcceptedAt || left.sentAt))[0];
      const spacing = evaluateUpcomingServiceReminderSpacing({ acceptedAt: latestRelated?.providerAcceptedAt || latestRelated?.sentAt,
        now: now(), serviceStartAt: slot.occurrence.startsAt, minimumSpacingMs: SPACING_MS });
      return spacing.eligible;
    });
    const currentKeys = currentSlots.map((slot) => `${slot.occurrenceId}#${slot.cellKey}`).sort();
    if (JSON.stringify(currentKeys) !== JSON.stringify([...expectedSlotKeys].sort())) return false;
    for (const slot of currentSlots) {
      if (slot.response === "pending") {
        const hasInitialEvidence = coverageIdsFor(action.initialCoverageByCell, slot.cellKey).some((id) => {
          const evidence = values.get(db.collection(COLLECTIONS.notificationDeliveries).doc(id).path);
          return evidence?.status === "sent" && evidence.event === "schedule.assigned" &&
            isScheduleAssignmentCoverageAccepted(evidence, action.recipientId);
        });
        if (!hasInitialEvidence) return false;
      }
    }
    const currentFingerprint = hashValue(JSON.stringify(stableValue({
      churchName: church.name || "", teamName: team.name || "", firstName: clean(member.firstName || "").split(/\s+/)[0], email,
      slots: currentSlots.map((slot) => [slot.occurrenceId, slot.cellKey, slot.occurrence.startsAt,
        slot.occurrence.name, slot.position.name || slot.position.label, slot.response]),
    })));
    const sourceFingerprint = currentFingerprint;
    const rendered = await makeMessage({ current: { church, team, firstName: clean(member.firstName || "").split(/\s+/)[0] },
      action, intent: { createdAt: intentCreatedAt }, now, slots: currentSlots });
    return Boolean(rendered && hashValue(JSON.stringify([rendered.subject, rendered.text, rendered.html])) === expectedMessageFingerprint &&
      sourceFingerprint === current.messageSourceFingerprint);
  };

  const deliver = async ({ churchId, teamId, action, claimToken, mode, runId, now = () => new Date() }) => {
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
    const current = await readAuthorization({ db, action, claimToken, now });
    if (!current.eligible) {
      if (current.claimLost) return { blocked: true, reason: current.reason };
      if (current.waitingForSpacing) return { retryAt: current.retryAt, recipientCount: 1,
        assignmentCount: action.authorizedCellKeys?.length || 0, reason: current.reason };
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
    const fresh = await readAuthorization({ db, action, claimToken, now });
    const claimedKeySet = new Set(claimedKeys);
    const dispatchSlots = fresh.eligible ? fresh.slots.filter((slot) => claimedKeySet.has(`${slot.occurrenceId}#${slot.cellKey}`)) : [];
    if (!fresh.eligible || fresh.email !== current.email || !dispatchSlots.length ||
        dispatchSlots.length !== claimedKeys.length) {
      await finishScheduleAssignmentEmail({ db, ref: prepared.ref, coverageRows: claimed.toSendRows,
        claimToken: sendClaimToken, actionRef, actionClaimToken: claimToken, now,
        status: fresh.claimLost ? "unknown" : "suppressed", failureClassification: fresh.claimLost
          ? "action_claim_lost_before_dispatch" : "eligibility_changed_before_dispatch",
        reviewReason: fresh.reason || "The assignment or recipient changed before dispatch.", timestamp: () => stamp(now) });
      return fresh.claimLost ? { blocked: true, reason: fresh.reason } : { skipped: true,
        suppressedAssignmentCount: current.slots.length, recipientCount: 1, assignmentCount: current.slots.length };
    }
    const dispatchCurrent = { ...fresh, slots: dispatchSlots,
      messageSourceFingerprint: hashValue(JSON.stringify(stableValue({
        churchName: fresh.church.name || "", teamName: fresh.team.name || "", firstName: fresh.firstName, email: fresh.email,
        slots: dispatchSlots.map((slot) => [slot.occurrenceId, slot.cellKey, slot.occurrence.startsAt,
          slot.occurrence.name, slot.position.name || slot.position.label, slot.response]),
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
    const dispatchConfirmed = await confirmScheduleAssignmentEmailDispatch({ db, ref: prepared.ref,
      coverageRows: claimed.toSendRows, actionRef, actionClaimToken: claimToken,
      claimToken: sendClaimToken, now,
      validateDispatch: ({ transaction }) => validateDispatch({ db, transaction, action, claimToken, current: dispatchCurrent,
        email: fresh.email, intentCreatedAt: intent.createdAt, expectedSlotKeys: slotKeys, expectedMessageFingerprint: refreshed.value,
        now, coverageRows: claimed.toSendRows }) });
    if (!dispatchConfirmed) {
      await finishScheduleAssignmentEmail({ db, ref: prepared.ref, coverageRows: claimed.toSendRows,
        claimToken: sendClaimToken, actionRef, actionClaimToken: claimToken, now, status: "suppressed",
        failureClassification: "eligibility_changed_before_dispatch",
        reviewReason: "The volunteer, schedule, assignment, or authorization changed before dispatch.", timestamp: () => stamp(now) });
      return { skipped: true, suppressedAssignmentCount: current.slots.length, recipientCount: 1, assignmentCount: current.slots.length };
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

  return { deliver };
};
