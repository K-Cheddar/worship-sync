import crypto from "node:crypto";
import {
  finalizeSchedulingEmail,
  suppressUnclaimedSchedulingEmail,
} from "./schedulingEmailIntentLifecycle.js";
import { deliveryKey } from "./notificationLedger.js";
import {
  getScheduleAssignedMemberIds,
  getScheduleMemberAssignments,
  mapWithConcurrency,
  scheduleSlotMemberId,
} from "./scheduleInitialSms.js";
import { schedulingSettingsIdFor } from "./schedulingCycles.js";

const MAX_RECIPIENTS = 200;
const MAX_SLOTS = 1000;
const MAX_INTENTS = 500;
const MAX_DISPATCHES_PER_RUN = 12;
const DISPATCH_CONCURRENCY = 4;
const SEND_LEASE_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 3;
const SAFE_RETRY_WINDOW_MS = 23 * 60 * 60 * 1000;

const stableValue = (value) => {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
  }
  return value;
};

export const publishedScheduleAssignmentSnapshotHash = (schedule, hashValue) => hashValue(JSON.stringify(stableValue({
  teamId: schedule?.teamId || "",
  assignments: schedule?.assignments || {},
  occurrences: schedule?.occurrences || [],
  guests: schedule?.guests || [],
})));

const clean = (value) => String(value ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
const validEmail = (value) => {
  const email = String(value || "").trim().toLowerCase();
  return email && email.length <= 320 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "";
};

export const createSchedulingPublishedScheduleNotificationOperation = ({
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
  const identityFor = ({ churchId, scheduleId, memberId }) => {
    const logical = [churchId, scheduleId, memberId, "schedule_assignment_email_notification", "email"].join("|");
    const idempotencyKey = hashValue(logical);
    return {
      intentId: hashValue(`${churchId}|notification-intent|${idempotencyKey}`),
      idempotencyKey,
      providerIdempotencyKey: hashValue(`resend|${logical}`),
    };
  };

  const operationIntents = async (db, action) => {
    const result = await db.collection(COLLECTIONS.notificationIntents)
      .where("operationId", "==", action.actionId).limit(MAX_INTENTS).get();
    return result.docs;
  };

  const suppressOperationIntents = async ({ db, action, reason, now }) => {
    const docs = await operationIntents(db, action);
    let suppressedCount = 0;
    for (const doc of docs) {
      const row = doc.data();
      if (row.churchId !== action.churchId || row.operationId !== action.actionId) continue;
      if (await suppressUnclaimedSchedulingEmail({ db, ref: doc.ref, reason, timestamp: () => stamp(now) })) {
        suppressedCount += 1;
      }
    }
    return { skipped: true, completed: true, suppressedCount, reason,
      lifecycle: "published_schedule_notification_suppressed" };
  };

  const readAuthorization = async ({ db, action, claimToken, now, schedule: scheduleOverride = null }) => {
    const [church, defaults, team, override, savedAction, schedule] = await Promise.all([
      getDoc(COLLECTIONS.churches, action.churchId),
      getDoc(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId: action.churchId })),
      getDoc(COLLECTIONS.teams, action.teamId),
      getDoc(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId: action.churchId, teamId: action.teamId })),
      getDoc(COLLECTIONS.teamSchedulingActions, action.actionId),
      scheduleOverride || getDoc(COLLECTIONS.teamSchedules, action.scheduleId),
    ]);
    if (savedAction?.state !== "claimed" || !claimToken || savedAction.claimToken !== claimToken ||
        !(Date.parse(savedAction.claimExpiresAt || "") > now().getTime())) {
      return { eligible: false, claimLost: true,
        reason: "The published schedule notification claim is no longer current." };
    }
    if (savedAction.manualDeliveryInProgress) {
      return { eligible: false, reviewRequired: true,
        reason: "A manual schedule email may have been interrupted. Review delivery history before automatic sending." };
    }
    if (savedAction.cancelRequestedAt) {
      return { eligible: false, obsolete: true, reason: "The schedule was unpublished before initial email delivery." };
    }
    if (!church || church.archivedAt || church.status && church.status !== "active" ||
        !team || team.churchId !== action.churchId || team.archivedAt ||
        !schedule || schedule.churchId !== action.churchId || schedule.teamId !== action.teamId || schedule.archivedAt ||
        schedule.published === false) {
      return { eligible: false, obsolete: true, reason: "The published schedule is no longer active for this team." };
    }
    if (!defaults || defaults.availabilityAutomationEnabled !== true ||
        defaults.automaticPublishedScheduleNotificationsEnabled !== true ||
        defaults.availabilityEmailDeliveryEnabled !== true ||
        defaults.automaticPublishedScheduleNotificationsActivatedAt !== action.notificationActivationBoundaryAt ||
        defaults.availabilityAutomationActivatedAt !== action.availabilityAutomationActivationBoundaryAt ||
        defaults.availabilityEmailDeliveryActivatedAt !== action.availabilityEmailActivationBoundaryAt) {
      return { eligible: false, obsolete: true, reason: "Published schedule email notifications or automatic email delivery are disabled." };
    }
    if ((override?.automaticPublishedScheduleNotificationsMode || "inherit") === "disabled") {
      return { eligible: false, obsolete: true, reason: "Published schedule email notifications are disabled for this team." };
    }
    if (!isValidPortableTimeZone(church.serviceTimeZone)) {
      return { eligible: false, reviewRequired: true, obsolete: true,
        reason: "Set a valid church time zone before sending this schedule." };
    }
    if (publishedScheduleAssignmentSnapshotHash(schedule, hashValue) !== action.assignmentSnapshotHash) {
      return { eligible: false, obsolete: true, reason: "Schedule assignments changed after publication. Use the manual schedule update workflow." };
    }
    return { eligible: true, church, defaults, team, override, schedule, savedAction };
  };

  const readRecipients = async ({ churchId, team, schedule, church }) => {
    const memberIds = getScheduleAssignedMemberIds(schedule);
    if (memberIds.length > MAX_RECIPIENTS) {
      return { reviewRequired: true, reason: "This schedule has more assigned volunteers than the safe notification limit.", recipients: [] };
    }
    const positionIds = [...new Set(Object.values(schedule.assignments || {}).flatMap((cells) =>
      Object.keys(cells || {}).map((cellKey) => String(cellKey).split("::")[0])))];
    if (positionIds.length > MAX_SLOTS) {
      return { reviewRequired: true, reason: "This schedule has more assignment slots than the safe notification limit.", recipients: [] };
    }
    const [members, positions] = await Promise.all([
      mapWithConcurrency(memberIds, DISPATCH_CONCURRENCY, (memberId) => getDoc(COLLECTIONS.teamRosterMembers, memberId)),
      mapWithConcurrency(positionIds, DISPATCH_CONCURRENCY, (positionId) => getDoc(COLLECTIONS.teamPositions, positionId)),
    ]);
    const memberById = new Map(members.filter(Boolean).map((member) => [member.memberId, member]));
    const guestById = new Map((schedule.guests || []).filter((guest) => guest?.guestId).map((guest) => [guest.guestId, guest]));
    const positionById = new Map(positions.filter(Boolean).map((position) => [position.positionId, position]));
    const activeTeamMember = (member) => Array.isArray(team.memberIds) && team.memberIds.includes(member.memberId) &&
      (!member.teamMemberships?.[team.teamId] ||
        (member.teamMemberships[team.teamId].active !== false && member.teamMemberships[team.teamId].status !== "inactive"));
    const slotsByMember = new Map();
    const occurrenceById = new Map((schedule.occurrences || []).map((occurrence) => [occurrence.occurrenceId, occurrence]));
    for (const [occurrenceId, cells] of Object.entries(schedule.assignments || {})) {
      const occurrence = occurrenceById.get(occurrenceId);
      if (!occurrence) continue;
      for (const [cellKey, cell] of Object.entries(cells || {})) {
        const memberId = scheduleSlotMemberId(cell);
        if (!memberId) continue;
        const positionId = String(cellKey).split("::")[0];
        const position = positionById.get(positionId);
        if (!position || position.churchId !== churchId || position.teamId !== schedule.teamId) continue;
        const slot = { occurrenceId, cellKey, occurrence, position };
        const slots = slotsByMember.get(memberId) || [];
        slots.push(slot);
        slotsByMember.set(memberId, slots);
      }
    }
    const recipients = await mapWithConcurrency(memberIds, DISPATCH_CONCURRENCY, async (memberId) => {
      const member = memberById.get(memberId);
      const guest = guestById.get(memberId);
      const slots = slotsByMember.get(memberId) || [];
      const assignments = getScheduleMemberAssignments({ schedule, memberId, positions });
      const matchingMember = member && member.churchId === churchId && !member.archivedAt &&
        (!member.status || !["inactive", "archived"].includes(member.status)) && activeTeamMember(member) && assignments.length;
      if (!matchingMember && guest && assignments.length && slots.length) {
        return { memberId, member, guest, slots, assignments, eligible: false, reason: "guest_assignment_unsupported" };
      }
      if ((!matchingMember && !guest) || !assignments.length || !slots.length) {
        return { memberId, member, guest, slots, assignments, eligible: false, reason: "assignment_not_current" };
      }
      let membership = null;
      let user = null;
      if (matchingMember && member.userId) {
        [membership, user] = await Promise.all([
          getMembershipForUser(member.userId, churchId),
          getUserByUid(member.userId),
        ]);
        if (!membership || membership.status !== "active" || !user || user.disabled === true || user.disabledAt || user.archivedAt) {
          return { memberId, member, guest, slots, assignments, membership, user,
            eligible: false, reason: "account_not_active" };
        }
        if (!isNotificationEnabled("scheduleAssignments",
          normalizeNotificationPreferences(membership.notifications).scheduleAssignments)) {
          return { memberId, member, guest, slots, assignments, membership, user,
            eligible: false, reason: "email_preference_disabled" };
        }
      }
      const addressSource = matchingMember ? member : { ...guest, memberId };
      const address = resolveMemberAddress(addressSource, () => ({ email: user?.primaryEmail || user?.email || "" }));
      const email = validEmail(normalizeEmail(address?.email || ""));
      if (!address?.reachable || !email) {
        return { memberId, member, guest, slots, assignments, membership, user,
          eligible: false, reason: "email_contact_unavailable" };
      }
      const firstName = clean(matchingMember ? member.firstName : guest.name).split(" ")[0] || "";
      return { memberId, member: matchingMember ? member : null, guest: matchingMember ? null : guest,
        slots, assignments, membership, user, firstName, email, eligible: true };
    });
    return { reviewRequired: false, recipients, church };
  };

  const manualDeliverySlots = async ({ churchId, scheduleId, email, slots }) => {
    const delivered = new Set();
    await mapWithConcurrency(slots, DISPATCH_CONCURRENCY, async (slot) => {
      const key = deliveryKey({ recipient: email, event: "schedule.assigned", subject: scheduleId,
        occurrence: `${slot.occurrenceId}#${slot.cellKey}` });
      const id = hashValue(`${churchId}|${key}`);
      if (await getDoc(COLLECTIONS.notificationDeliveries, id)) delivered.add(key);
    });
    return delivered;
  };

  const makeMessage = async ({ recipient, context, intent, assignments, now }) => {
    const timeZone = context.church.serviceTimeZone;
    const formatWhen = (assignment) => {
      const date = new Date(assignment.startsAt || "");
      if (!Number.isNaN(date.getTime())) {
        return date.toLocaleString("en-US", { timeZone, weekday: "long", month: "long", day: "numeric",
          hour: "numeric", minute: "2-digit", timeZoneName: "short" });
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(assignment.serviceDate || "")) {
        const localDate = new Date(`${assignment.serviceDate}T12:00:00.000Z`);
        return `${localDate.toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" })} (time to be confirmed)`;
      }
      return "Date and time to be confirmed";
    };
    const responseExpiresAt = Date.parse(intent.createdAt || "") + 120 * 24 * 60 * 60 * 1000;
    if (!Number.isFinite(responseExpiresAt) || responseExpiresAt <= now().getTime()) return null;
    const memberId = recipient.memberId;
    const tokenPayload = { churchId: context.schedule.churchId, scheduleId: context.schedule.scheduleId, memberId };
    const rendered = await renderScheduleAssignmentEmail({
      churchName: clean(context.church.name) || "WorshipSync",
      memberFirstName: recipient.firstName || "",
      scheduleUrl: `${appBaseUrl}/#/my-schedule`,
      acceptUrl: buildAssignmentResponseUrl(tokenPayload, "accepted", responseExpiresAt),
      declineUrl: buildAssignmentResponseUrl(tokenPayload, "declined", responseExpiresAt),
      assignments: assignments.map((assignment) => ({
        serviceName: clean(assignment.serviceName) || "Service",
        when: formatWhen(assignment),
        positionName: assignment.positionName,
        teamName: clean(context.team.name),
      })),
    });
    return {
      subject: assignments.length === 1
        ? `You are scheduled for ${clean(assignments[0].serviceName) || "a service"}`
        : `You are scheduled for ${assignments.length} services`,
      ...rendered,
    };
  };

  const prepareIntent = async ({ db, action, context, recipient, now, runId }) => {
    const identity = identityFor({ churchId: action.churchId, scheduleId: action.scheduleId, memberId: recipient.memberId });
    const ref = db.collection(COLLECTIONS.notificationIntents).doc(identity.intentId);
    const existing = await ref.get();
    if (existing.exists) {
      const row = existing.data();
      if (row.churchId !== action.churchId || row.scheduleId !== action.scheduleId ||
          row.recipientId !== recipient.memberId || row.operationId !== action.actionId ||
          row.intentType !== "schedule_assignment_email_notification" || row.channel !== "email" ||
          row.idempotencyKey !== identity.idempotencyKey || row.providerIdempotencyKey !== identity.providerIdempotencyKey) {
        return { conflict: true };
      }
      if (["sent", "unknown", "review_required", "failed", "suppressed"].includes(row.status)) return { existing: row, ref };
      return { existing: row, ref };
    }
    const assignmentsHash = hashValue(JSON.stringify(stableValue(recipient.assignments)));
    const slotsHash = hashValue(JSON.stringify(stableValue(recipient.slots.map((slot) => [slot.occurrenceId, slot.cellKey]))));
    const createdAt = stamp(now);
    await db.runTransaction(async (transaction) => {
      const actionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId);
      const [actionSnapshot, intentSnapshot] = await Promise.all([transaction.get(actionRef), transaction.get(ref)]);
      if (!actionSnapshot.exists || actionSnapshot.data().state !== "claimed" || actionSnapshot.data().claimToken !== action.claimToken || intentSnapshot.exists) return;
      transaction.create(ref, {
        ...identity,
        churchId: action.churchId,
        teamId: action.teamId,
        scheduleId: action.scheduleId,
        sourceType: "team_schedule",
        sourceId: action.scheduleId,
        sourceVersion: action.assignmentSnapshotHash,
        intentType: "schedule_assignment_email_notification",
        channel: "email",
        recipientId: recipient.memberId,
        memberId: recipient.memberId,
        recipientType: recipient.guest ? "guest" : "roster_member",
        recipientEmail: recipient.email || null,
        operationId: action.actionId,
        createdByRunId: runId || null,
        deliveryAuthorization: { kind: "automatic", activationBoundaryAt: action.notificationActivationBoundaryAt },
        assignmentSnapshotHash: assignmentsHash,
        assignedSlotSnapshotHash: slotsHash,
        messageFingerprint: "",
        status: "ready",
        attemptCount: 0,
        createdByAutomation: true,
        ...(recipient.eligible ? {} : { preparationEligibility: recipient.reason || "not_eligible" }),
        createdAt,
        updatedAt: createdAt,
      });
    });
    const saved = await ref.get();
    return { existing: saved.exists ? saved.data() : null, ref, identity };
  };

  const finalizeAcceptedWithLedger = async ({ db, ref, claimToken, intent, recipient, toSendSlots, now, providerMessageId }) => {
    const acceptedAt = stamp(now);
    const ledgerRows = toSendSlots.map((slot) => {
      const key = deliveryKey({ recipient: recipient.email, event: "schedule.assigned", subject: intent.scheduleId,
        occurrence: `${slot.occurrenceId}#${slot.cellKey}` });
      return { id: hashValue(`${intent.churchId}|${key}`), value: {
        deliveryKey: key, recipient: recipient.email, event: "schedule.assigned", subject: intent.scheduleId,
        occurrence: `${slot.occurrenceId}#${slot.cellKey}`, churchId: intent.churchId, createdAt: acceptedAt,
        source: "automatic_published_schedule_email",
      } };
    });
    return db.runTransaction(async (transaction) => {
      const current = await transaction.get(ref);
      const lateAcceptance = current.exists && current.data().status === "unknown" &&
        current.data().failureClassification === "interrupted_after_dispatch_claim";
      if (!current.exists || current.data().claimToken !== claimToken ||
          (current.data().status !== "sending" && !lateAcceptance)) return false;
      transaction.set(ref, { status: "sent", providerMessageId, providerAcceptedAt: acceptedAt, sentAt: acceptedAt,
        failureClassification: null, reviewReason: null, claimToken: null, sendLeaseExpiresAt: null,
        updatedAt: acceptedAt }, { merge: true });
      for (const row of ledgerRows) {
        transaction.set(db.collection(COLLECTIONS.notificationDeliveries).doc(row.id), row.value, { merge: true });
      }
      return true;
    });
  };

  const deliverOne = async ({ db, action, context, recipient, intentRow, runId, now }) => {
    const ref = intentRow.ref;
    const identity = identityFor({ churchId: action.churchId, scheduleId: action.scheduleId, memberId: recipient.memberId });
    const current = await readAuthorization({ db, action, claimToken: action.claimToken, now });
    if (!current.eligible) return { blocked: current.reason };
    const freshAudience = await readRecipients({ churchId: action.churchId, team: current.team,
      schedule: current.schedule, church: current.church });
    const freshRecipient = freshAudience.recipients?.find((row) => row.memberId === recipient.memberId);
    if (!freshRecipient?.eligible) {
      await suppressUnclaimedSchedulingEmail({ db, ref, reason: freshRecipient?.reason || "recipient_no_longer_assigned",
        timestamp: () => stamp(now) });
      return { suppressed: true };
    }
    if (intentRow.recipientEmail && freshRecipient.email !== intentRow.recipientEmail) {
      await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (snapshot.exists && ["ready", "retryable_failure"].includes(snapshot.data().status)) {
          transaction.set(ref, { status: "review_required", failureClassification: "destination_changed",
            reviewReason: "The recipient address changed before delivery. Review the current contact before sending.",
            updatedAt: stamp(now) }, { merge: true });
        }
      });
      return { review: true };
    }
    const assignmentsHash = hashValue(JSON.stringify(stableValue(freshRecipient.assignments)));
    const slotsHash = hashValue(JSON.stringify(stableValue(freshRecipient.slots.map((slot) => [slot.occurrenceId, slot.cellKey]))));
    if (assignmentsHash !== intentRow.assignmentSnapshotHash || slotsHash !== intentRow.assignedSlotSnapshotHash) {
      await suppressUnclaimedSchedulingEmail({ db, ref, reason: "assignment_changed_before_delivery", timestamp: () => stamp(now) });
      return { suppressed: true };
    }
    const manualSent = await manualDeliverySlots({ churchId: action.churchId, scheduleId: action.scheduleId,
      email: freshRecipient.email, slots: freshRecipient.slots });
    const toSendSlots = freshRecipient.slots.filter((slot) => !manualSent.has(deliveryKey({ recipient: freshRecipient.email,
      event: "schedule.assigned", subject: action.scheduleId, occurrence: `${slot.occurrenceId}#${slot.cellKey}` })));
    if (!toSendSlots.length) {
      await suppressUnclaimedSchedulingEmail({ db, ref, reason: "already_sent_manually", timestamp: () => stamp(now) });
      return { suppressed: true, manualSuppressed: freshRecipient.slots.length };
    }
    const assignmentGroups = new Map();
    for (const slot of toSendSlots) {
      const group = assignmentGroups.get(slot.occurrenceId) || {
        occurrenceId: slot.occurrenceId,
        serviceName: clean(slot.occurrence.name) || "Service",
        serviceDate: String(slot.occurrence.serviceDate || ""),
        startsAt: String(slot.occurrence.startsAt || ""),
        positionNames: [],
      };
      group.positionNames.push(clean(slot.position.name || slot.position.label) || "Volunteer position");
      assignmentGroups.set(slot.occurrenceId, group);
    }
    const assignments = [...assignmentGroups.values()].map((row) => ({
      ...row,
      positionName: [...new Set(row.positionNames)].sort().join(", "),
    }));
    const message = await makeMessage({ recipient: freshRecipient, context: current, intent: intentRow, assignments, now });
    if (!message) {
      await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (snapshot.exists && ["ready", "retryable_failure"].includes(snapshot.data().status)) {
          transaction.set(ref, { status: "review_required", failureClassification: "response_token_expired",
            reviewReason: "The response link expired before delivery. Review and send the schedule manually.",
            updatedAt: stamp(now) }, { merge: true });
        }
      });
      return { review: true };
    }
    const fingerprint = hashValue(JSON.stringify([message.subject, message.text, message.html]));
    if (intentRow.messageFingerprint && intentRow.messageFingerprint !== fingerprint) {
      await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (snapshot.exists && ["ready", "retryable_failure"].includes(snapshot.data().status)) {
          transaction.set(ref, { status: "review_required", failureClassification: "message_changed",
            reviewReason: "The email content changed after it was prepared. Review the schedule before sending.",
            updatedAt: stamp(now) }, { merge: true });
        }
      });
      return { review: true };
    }
    const claimToken = crypto.randomUUID();
    const claimed = await db.runTransaction(async (transaction) => {
      const actionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId);
      const [savedAction, savedIntent] = await Promise.all([transaction.get(actionRef), transaction.get(ref)]);
      if (!savedAction.exists || savedAction.data().state !== "claimed" || savedAction.data().claimToken !== action.claimToken ||
          savedAction.data().cancelRequestedAt || !savedIntent.exists) return { terminal: "stale" };
      const row = savedIntent.data();
      if (row.status === "sent") return { terminal: "sent" };
      if (["unknown", "review_required", "failed", "suppressed"].includes(row.status)) return { terminal: "review" };
      if (row.status === "sending") {
        if (Date.parse(row.sendLeaseExpiresAt || "") > now().getTime()) return { terminal: "in_progress" };
        transaction.set(ref, { status: "unknown", failureClassification: "interrupted_after_dispatch_claim",
          reviewReason: "The prior process stopped after the provider call may have begun.", updatedAt: stamp(now) }, { merge: true });
        return { terminal: "review" };
      }
      if (row.status === "retryable_failure" && Date.parse(row.nextAttemptAt || "") > now().getTime()) {
        return { terminal: "retry_later", nextAttemptAt: row.nextAttemptAt };
      }
      if (row.status === "retryable_failure" && Date.parse(row.safeToRetryUntil || "") <= now().getTime()) {
        transaction.set(ref, { status: "review_required", failureClassification: "retry_window_expired",
          reviewReason: "The safe email retry window expired before delivery.", updatedAt: stamp(now) }, { merge: true });
        return { terminal: "review" };
      }
      const attemptCount = Math.max(0, Number(row.attemptCount || 0));
      if (attemptCount >= MAX_ATTEMPTS) {
        transaction.set(ref, { status: "review_required", failureClassification: "attempt_limit_reached",
          reviewReason: "The email retry limit was reached.", updatedAt: stamp(now) }, { merge: true });
        return { terminal: "review" };
      }
      transaction.set(ref, { status: "sending", claimToken, sendLeaseExpiresAt: new Date(now().getTime() + SEND_LEASE_MS).toISOString(),
        attemptCount: attemptCount + 1, firstAttemptAt: row.firstAttemptAt || stamp(now),
        messageFingerprint: fingerprint, updatedAt: stamp(now), createdByRunId: runId || null }, { merge: true });
      return { terminal: "claimed" };
    });
    if (claimed.terminal !== "claimed") return claimed;
    const preDispatch = await readAuthorization({ db, action, claimToken: action.claimToken, now });
    if (!preDispatch.eligible) {
      await finalizeSchedulingEmail({ db, ref, claimToken, timestamp: () => stamp(now),
        patch: { status: "suppressed", suppressionReason: preDispatch.reason } });
      return { suppressed: true };
    }
    const beforeSendRecipient = await readRecipients({ churchId: action.churchId, team: preDispatch.team,
      schedule: preDispatch.schedule, church: preDispatch.church });
    const latest = beforeSendRecipient.recipients?.find((row) => row.memberId === recipient.memberId);
    if (!latest?.eligible || latest.email !== freshRecipient.email ||
        hashValue(JSON.stringify(stableValue(latest.assignments))) !== intentRow.assignmentSnapshotHash) {
      await finalizeSchedulingEmail({ db, ref, claimToken, timestamp: () => stamp(now),
        patch: { status: "suppressed", suppressionReason: latest?.reason || "recipient_or_assignment_changed" } });
      return { suppressed: true };
    }
    try {
      const providerResponse = await sendEmail({ to: latest.email, subject: message.subject, textBody: message.text,
        htmlBody: message.html, tags: { type: "schedule_assigned", source: "published_schedule_automation" },
        idempotencyKey: identity.providerIdempotencyKey, requireProviderAcceptance: true, timeoutMs: 25_000 });
      const providerMessageId = String(providerResponse?.id || "").trim();
      if (!providerMessageId) {
        await finalizeSchedulingEmail({ db, ref, claimToken, timestamp: () => stamp(now),
          patch: { status: "unknown", failureClassification: "missing_provider_receipt",
            reviewReason: "The provider response did not include an acceptance receipt." } });
        return { review: true };
      }
      const accepted = await finalizeAcceptedWithLedger({ db, ref, claimToken, intent: intentRow,
        recipient: latest, toSendSlots, now, providerMessageId });
      return accepted ? { accepted: true } : { review: true };
    } catch (error) {
      const statusCode = Number(error?.statusCode || error?.status || error?.response?.status || 0);
      if (statusCode === 429) {
        const retryAt = new Date(now().getTime() + 60_000).toISOString();
        const firstAttemptAt = intentRow.firstAttemptAt || stamp(now);
        const safeToRetryUntil = new Date(Date.parse(firstAttemptAt) + SAFE_RETRY_WINDOW_MS).toISOString();
        await finalizeSchedulingEmail({ db, ref, claimToken, timestamp: () => stamp(now),
          patch: { status: "retryable_failure", nextAttemptAt: retryAt, safeToRetryUntil,
            failureClassification: "provider_rejected_retryable", lastError: "Email provider asked the sender to retry later." } });
        return { retryAt };
      }
      const definiteRejection = statusCode >= 400 && statusCode < 500 && statusCode !== 409;
      await finalizeSchedulingEmail({ db, ref, claimToken, timestamp: () => stamp(now),
        patch: { status: definiteRejection ? "failed" : "unknown",
          failureClassification: definiteRejection ? "provider_rejected" : "provider_outcome_uncertain",
          reviewReason: definiteRejection ? null : "The provider outcome could not be confirmed; automatic resend is held.",
          lastError: definiteRejection ? "The email provider rejected the request." : "Email outcome could not be confirmed." } });
      return definiteRejection ? { failed: true } : { review: true };
    }
  };

  const deliver = async ({ churchId, teamId, action, claimToken, mode, runId, now = () => new Date() }) => {
    const db = requireFirestore?.();
    const counts = { recipientCount: 0, emailEligibleCount: 0, acceptedCount: 0, suppressedCount: 0,
      noEmailContactCount: 0, preferenceSkippedCount: 0, failedCount: 0, pendingCount: 0,
      retryableFailureCount: 0, uncertainCount: 0, intentCount: 0, sendingCount: 0, manualSuppressedCount: 0 };
    if (!db) return { blocked: true, completed: false, reason: "Durable notification delivery is unavailable.", ...counts };
    if (mode === "reconcile") return suppressOperationIntents({ db, action, reason: action.cancelRequestedAt
      ? "schedule_unpublished" : "published_schedule_notification_obsolete", now });
    const initial = await readAuthorization({ db, action, claimToken, now });
    if (!initial.eligible) {
      // A stale processor must not suppress intents owned by a replacement
      // claim. The current owner will revalidate and reconcile them safely.
      if (initial.claimLost) return { blocked: true, completed: false, reason: initial.reason, ...counts };
      const suppressed = await suppressOperationIntents({ db, action, reason: initial.reason, now });
      return initial.reviewRequired
        ? { ...suppressed, skipped: false, completed: false, reviewRequired: true }
        : suppressed;
    }
    const providerReady = automaticEmailDeliveryEnabled &&
      (typeof emailDeliveryConfigured === "function" ? emailDeliveryConfigured() : emailDeliveryConfigured) &&
      typeof sendEmail === "function" && typeof renderScheduleAssignmentEmail === "function";
    const audience = await readRecipients({ churchId, team: initial.team, schedule: initial.schedule, church: initial.church });
    if (audience.reviewRequired) return { reviewRequired: true, completed: false, reason: audience.reason, ...counts };
    counts.recipientCount = audience.recipients.length;
    for (const recipient of audience.recipients) {
      if (recipient.eligible) counts.emailEligibleCount += 1;
      else if (recipient.reason === "email_contact_unavailable") counts.noEmailContactCount += 1;
      else if (recipient.reason === "email_preference_disabled" || recipient.reason === "account_not_active") counts.preferenceSkippedCount += 1;
      else counts.suppressedCount += 1;
    }
    const prepared = await mapWithConcurrency(audience.recipients, DISPATCH_CONCURRENCY, async (recipient) =>
      prepareIntent({ db, action: { ...action, claimToken }, context: initial, recipient, now, runId }));
    if (prepared.some((row) => row.conflict)) {
      return { reviewRequired: true, completed: false, reason: "A notification intent identity is occupied by unrelated delivery data.", ...counts };
    }
    if (mode !== "live") {
      return { completed: false, preparedOnly: true, lifecycle: "published_schedule_notifications_prepared", ...counts };
    }
    if (!providerReady) {
      return { blocked: true, completed: false,
        reason: !automaticEmailDeliveryEnabled ? "The SCHEDULING_AUTOMATION_EMAIL_ENABLED server gate is off." :
          "Automatic email delivery is not configured on this server.", ...counts };
    }
    // The preview above counts audience exclusions. For live results, derive
    // skips from durable intents so each recipient is counted once.
    counts.suppressedCount = 0;
    const docs = await operationIntents(db, action);
    if (docs.length >= MAX_INTENTS) return { reviewRequired: true, completed: false,
      reason: "The notification exceeded its safe recipient limit.", ...counts };
    let remainingDispatches = MAX_DISPATCHES_PER_RUN;
    const retryTimes = [];
    let dispatchResults = [];
    const candidates = [];
    const currentByMember = new Map(audience.recipients.map((row) => [row.memberId, row]));
    const eligibilityCountedSeparately = (reason) => [
      "email_contact_unavailable", "email_preference_disabled", "account_not_active",
    ].includes(reason);
    for (const doc of docs) {
      const row = doc.data();
      if (row.churchId !== churchId || row.teamId !== teamId || row.scheduleId !== action.scheduleId || row.operationId !== action.actionId) continue;
      const current = currentByMember.get(row.recipientId);
      if (row.status === "sent") { counts.acceptedCount += 1; continue; }
      if (["unknown", "review_required"].includes(row.status)) { counts.uncertainCount += 1; continue; }
      if (row.status === "suppressed") {
        if (!eligibilityCountedSeparately(row.suppressionReason) || current?.eligible) counts.suppressedCount += 1;
        continue;
      }
      if (row.status === "failed") { counts.failedCount += 1; continue; }
      if (row.status === "sending") { counts.sendingCount += 1; continue; }
      if (!current?.eligible) {
        const reason = current?.reason || "recipient_no_longer_assigned";
        if (await suppressUnclaimedSchedulingEmail({ db, ref: doc.ref, reason, timestamp: () => stamp(now) }) &&
            !eligibilityCountedSeparately(reason)) counts.suppressedCount += 1;
        continue;
      }
      if (["ready", "retryable_failure"].includes(row.status)) candidates.push({ ref: doc.ref, row, recipient: current });
    }
    const batch = candidates.slice(0, remainingDispatches);
    dispatchResults = await mapWithConcurrency(batch, DISPATCH_CONCURRENCY, (candidate) =>
      deliverOne({ db, action: { ...action, claimToken }, context: initial, recipient: candidate.recipient,
        intentRow: { ...candidate.row, ref: candidate.ref }, runId, now }));
    remainingDispatches -= batch.length;
    for (const result of dispatchResults) {
      if (result?.accepted) counts.acceptedCount += 1;
      else if (result?.retryAt) { counts.retryableFailureCount += 1; retryTimes.push(result.retryAt); }
      else if (result?.review || result?.terminal === "review") counts.uncertainCount += 1;
      else if (result?.suppressed) counts.suppressedCount += 1;
      else if (result?.terminal === "in_progress" || result?.blocked) counts.pendingCount += 1;
      else if (result?.failed) counts.failedCount += 1;
      else if (result?.terminal === "retry_later" && result.nextAttemptAt) retryTimes.push(result.nextAttemptAt);
    }
    for (const candidate of candidates.slice(MAX_DISPATCHES_PER_RUN)) {
      counts.pendingCount += 1;
      if (candidate.row.nextAttemptAt) retryTimes.push(candidate.row.nextAttemptAt);
    }
    const latest = await operationIntents(db, action);
    counts.intentCount = latest.filter((doc) => doc.data().churchId === churchId && doc.data().operationId === action.actionId).length;
    const stillPending = latest.some((doc) => {
      const row = doc.data();
      return row.churchId === churchId && row.operationId === action.actionId &&
        ["ready", "sending", "retryable_failure"].includes(row.status);
    });
    if (stillPending || counts.pendingCount || counts.retryableFailureCount) {
      return { completed: false, retryAt: retryTimes.sort()[0] || new Date(now().getTime() + 30_000).toISOString(),
        lifecycle: "published_schedule_notifications_pending", ...counts };
    }
    if (counts.uncertainCount || counts.failedCount) {
      return { reviewRequired: true, completed: false,
        reason: "At least one schedule notification needs review.", ...counts };
    }
    return { completed: true, lifecycle: "published_schedule_notifications_complete", ...counts };
  };

  return { deliver, suppressOperationIntents };
};
