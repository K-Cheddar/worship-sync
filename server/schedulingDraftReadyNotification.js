import crypto from "node:crypto";
import { resolveEffectiveSchedulingSettings, schedulingSettingsIdFor } from "./schedulingCycles.js";

const DELIVERY_CONCURRENCY = 4;
const MAX_ATTEMPTS = 3;
const SEND_LEASE_MS = 5 * 60 * 1000;
const SAFE_RETRY_WINDOW_MS = 23 * 60 * 60 * 1000;

export const createSchedulingDraftReadyNotificationOperation = ({
  COLLECTIONS,
  requireFirestore,
  getDoc,
  getUserByUid,
  getMembershipForUser,
  listMembershipsForChurch,
  normalizeEmail,
  resolveMemberAddress,
  normalizeNotificationPreferences,
  isNotificationEnabled,
  hashValue,
  mapWithConcurrency,
  sendEmail,
  emailDeliveryConfigured,
  automaticEmailDeliveryEnabled,
  renderDraftReadyNotificationEmail,
  appBaseUrl,
}) => {
  const timestamp = (now) => now().toISOString();
  const intentIdentity = ({ churchId, cycleId, scheduleId, userId }) => {
    const logicalIdentity = [churchId, cycleId, scheduleId, userId, "draft_ready_notification", "email"].join("|");
    const idempotencyKey = hashValue(logicalIdentity);
    return {
      idempotencyKey,
      providerIdempotencyKey: hashValue(`resend|${logicalIdentity}`),
      intentId: hashValue(`${churchId}|notification-intent|${idempotencyKey}`),
    };
  };

  const hasTeamEditAccess = (membership, teamId) => membership?.role === "admin" ||
    membership?.permissions?.teamScopes?.[teamId] === "edit";

  const readCurrentAuthorization = async ({ churchId, teamId, cycle, scheduleId }) => {
    const db = requireFirestore?.();
    if (!db) return { eligible: false, reason: "Durable notification state is unavailable." };
    const [church, defaults, team, override, savedCycle, schedule] = await Promise.all([
      getDoc(COLLECTIONS.churches, churchId),
      getDoc(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId })),
      getDoc(COLLECTIONS.teams, teamId),
      getDoc(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId, teamId })),
      getDoc(COLLECTIONS.teamSchedulingCycles, cycle.cycleId),
      getDoc(COLLECTIONS.teamSchedules, scheduleId),
    ]);
    if (!church || church.archivedAt || !defaults?.availabilityAutomationEnabled ||
        defaults.automaticDraftPreparationEnabled !== true) {
      return { eligible: false, reason: "Church scheduling or draft preparation is disabled." };
    }
    if (!team || team.churchId !== churchId || team.archivedAt ||
        (override?.automaticDraftPreparationMode || "inherit") === "disabled") {
      return { eligible: false, reason: "The team is archived or automatic draft preparation is disabled for this team." };
    }
    const effective = resolveEffectiveSchedulingSettings({ defaults, override: override || { mode: "inherit" } });
    if (!effective.enabled || !savedCycle || savedCycle.churchId !== churchId || savedCycle.teamId !== teamId ||
        !savedCycle.automationEnabled || !savedCycle.automaticDraftPreparationEnabled ||
        savedCycle.automaticDraftPreparationActivationBoundaryAt !== defaults.automaticDraftPreparationActivatedAt) {
      return { eligible: false, reason: "The scheduling cycle is no longer eligible for automatic preparation." };
    }
    if (!schedule || schedule.churchId !== churchId || schedule.teamId !== teamId || schedule.archivedAt ||
        schedule.published !== false) {
      return { eligible: false, reason: "The schedule is no longer an unpublished draft for this team." };
    }
    return { eligible: true, church, defaults, team, cycle: savedCycle, schedule };
  };

  const readInitialAudience = async ({ churchId, teamId, team }) => {
    const leadersByUserId = new Map();
    for (const membership of (await listMembershipsForChurch(churchId) || [])) {
      if (membership.status === "active" && membership.userId && hasTeamEditAccess(membership, teamId)) {
        leadersByUserId.set(membership.userId, { userId: membership.userId, memberId: null });
      }
    }
    const memberIds = [...new Set((team.memberIds || []).filter(Boolean))];
    const members = await mapWithConcurrency(memberIds, DELIVERY_CONCURRENCY, async (memberId) => {
      const member = await getDoc(COLLECTIONS.teamRosterMembers, memberId);
      if (!member || member.churchId !== churchId || member.archivedAt ||
          member.teamMemberships?.[teamId]?.isTeamLead !== true || !member.userId) return null;
      return { ...member, memberId };
    });
    for (const member of members.filter(Boolean)) {
      const existing = leadersByUserId.get(member.userId);
      leadersByUserId.set(member.userId, { userId: member.userId, memberId: existing?.memberId || member.memberId });
    }
    return [...leadersByUserId.values()];
  };

  const readEligibleLeader = async ({ churchId, teamId, leader }) => {
    const [membership, user, member] = await Promise.all([
      getMembershipForUser(leader.userId, churchId),
      getUserByUid(leader.userId),
      leader.memberId ? getDoc(COLLECTIONS.teamRosterMembers, leader.memberId) : null,
    ]);
    if (!membership || membership.status !== "active" || !user || user.disabled === true || user.disabledAt || user.archivedAt) {
      return { eligible: false, reason: "account_not_active" };
    }
    const isTeamLead = Boolean(member && member.churchId === churchId && !member.archivedAt &&
      member.userId === leader.userId && member.teamMemberships?.[teamId]?.isTeamLead === true);
    if (!hasTeamEditAccess(membership, teamId) && !isTeamLead) {
      return { eligible: false, reason: "leader_no_longer_authorized" };
    }
    const preference = normalizeNotificationPreferences(membership.notifications).scheduleResponses;
    if (!isNotificationEnabled("scheduleResponses", preference)) return { eligible: false, reason: "email_preference_disabled" };
    const address = member
      ? resolveMemberAddress(member, () => ({ email: user.primaryEmail || user.email || "" }))
      : { email: user.primaryEmail || user.email || "", reachable: true };
    const email = normalizeEmail(address?.email || "");
    if (!email || address?.reachable === false) return { eligible: false, reason: "email_contact_unavailable" };
    return { eligible: true, email, membership, member };
  };

  const deliver = async ({ churchId, teamId, cycle, action, preparationResult, now = () => new Date(), runId }) => {
    const db = requireFirestore?.();
    const counts = { recipientCount: 0, emailEligibleCount: 0, acceptedCount: 0, suppressedCount: 0,
      noEmailContactCount: 0, preferenceSkippedCount: 0, failedCount: 0, pendingCount: 0,
      retryableFailureCount: 0, uncertainCount: 0 };
    const blocked = (reason) => ({ blocked: true, completed: false, reason, ...counts });
    if (!automaticEmailDeliveryEnabled) return blocked("The server automatic email gate is disabled.");
    const providerConfigured = typeof emailDeliveryConfigured === "function" ? emailDeliveryConfigured() : emailDeliveryConfigured;
    if (!providerConfigured || typeof sendEmail !== "function") return blocked("Email delivery is not configured on this server.");
    if (!db || typeof renderDraftReadyNotificationEmail !== "function") return blocked("Durable notification delivery is unavailable.");
    const authorization = action?.deliveryAuthorization;
    if (!authorization || !["automatic", "catch_up"].includes(authorization.kind) ||
        !Number.isFinite(Date.parse(authorization.authorizedAt || "")) ||
        !Number.isFinite(Date.parse(authorization.activationBoundaryAt || ""))) {
      return { reviewRequired: true, completed: false, reason: "This draft notification needs explicit email authorization.", ...counts };
    }
    const initial = await readCurrentAuthorization({ churchId, teamId, cycle, scheduleId: action.relatedScheduleId });
    if (!initial.eligible) return blocked(initial.reason);
    if (!preparationResult || preparationResult.scheduleId !== action.relatedScheduleId ||
        Number(preparationResult.requiredPositions) < 0 || Number(preparationResult.filledPositions) < 0) {
      return { reviewRequired: true, completed: false, reason: "Saved preparation results are unavailable for this draft notification.", ...counts };
    }
    const leaders = await readInitialAudience({ churchId, teamId, team: initial.team });
    counts.recipientCount = leaders.length;
    const candidates = await mapWithConcurrency(leaders, DELIVERY_CONCURRENCY, async (leader) => {
      const result = await readEligibleLeader({ churchId, teamId, leader });
      if (result.eligible) return { leader, ...result };
      if (result.reason === "email_contact_unavailable") counts.noEmailContactCount += 1;
      else counts.preferenceSkippedCount += 1;
      return null;
    });
    const eligibleCandidates = candidates.filter(Boolean);
    counts.emailEligibleCount = eligibleCandidates.length;
    if (!eligibleCandidates.length) {
      return { completed: true, skipped: true, lifecycle: "no_eligible_leaders", reason: "No authorized leader has an eligible email preference and contact.", ...counts };
    }

    const periodDate = new Date(`${cycle.periodId}-01T12:00:00.000Z`);
    const periodLabel = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(periodDate);
    const scheduleUrl = `${appBaseUrl}/#/teams-and-services/schedules?teamId=${encodeURIComponent(teamId)}&scheduleId=${encodeURIComponent(action.relatedScheduleId)}`;
    const message = await renderDraftReadyNotificationEmail({
      churchName: initial.church.name || "WorshipSync",
      teamName: initial.team.name || "Team",
      periodLabel,
      filledPositions: Number(preparationResult.filledPositions || 0),
      requiredPositions: Number(preparationResult.requiredPositions || 0),
      unfilledPositions: Number(preparationResult.unfilledPositions || 0),
      reviewUrl: scheduleUrl,
    });
    const pending = [];
    const at = timestamp(now);
    for (const candidate of eligibleCandidates) {
      const identity = intentIdentity({ churchId, cycleId: cycle.cycleId, scheduleId: action.relatedScheduleId, userId: candidate.leader.userId });
      const ref = db.collection(COLLECTIONS.notificationIntents).doc(identity.intentId);
      const created = await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (snapshot.exists) {
          const current = snapshot.data();
          if (current.churchId !== churchId || current.cycleId !== cycle.cycleId || current.scheduleId !== action.relatedScheduleId ||
              current.recipientId !== candidate.leader.userId || current.intentType !== "draft_ready_notification" ||
              current.channel !== "email" || current.idempotencyKey !== identity.idempotencyKey) return { reviewRequired: true };
          return { status: current.status };
        }
        transaction.create(ref, {
          intentId: identity.intentId, churchId, cycleId: cycle.cycleId, scheduleId: action.relatedScheduleId,
          sourceType: "team_schedule_draft", sourceId: action.relatedScheduleId, sourceVersion: cycle.cycleId,
          intentType: "draft_ready_notification", channel: "email", recipientId: candidate.leader.userId,
          memberId: candidate.leader.memberId || null, operationId: action.actionId, createdByRunId: runId || null,
          idempotencyKey: identity.idempotencyKey, providerIdempotencyKey: identity.providerIdempotencyKey,
          deliveryAuthorization: authorization, status: "ready", attemptCount: 0, createdByAutomation: true,
          createdAt: at, updatedAt: at,
        });
        return { status: "ready" };
      });
      if (created.reviewRequired) return { reviewRequired: true, completed: false, reason: "A draft notification identity is occupied by unrelated delivery data.", ...counts };
      if (["ready", "retryable_failure", "sending"].includes(created.status)) pending.push({ ref, candidate, identity });
      else if (created.status === "sent") counts.acceptedCount += 1;
      else if (created.status === "suppressed") counts.suppressedCount += 1;
      else if (created.status === "failed") counts.failedCount += 1;
      else if (["unknown", "review_required"].includes(created.status)) counts.uncertainCount += 1;
    }

    let earliestRetry = null;
    const outcomes = await mapWithConcurrency(pending, DELIVERY_CONCURRENCY, async ({ ref, candidate, identity }) => {
      const freshAuth = await readCurrentAuthorization({ churchId, teamId, cycle, scheduleId: action.relatedScheduleId });
      if (!freshAuth.eligible) return { blocked: freshAuth.reason };
      const freshCandidate = await readEligibleLeader({ churchId, teamId, leader: candidate.leader });
      if (!freshCandidate.eligible) {
        await db.runTransaction(async (transaction) => {
          const snapshot = await transaction.get(ref);
          if (snapshot.exists && ["ready", "retryable_failure"].includes(snapshot.data().status)) {
            transaction.set(ref, { status: "suppressed", suppressionReason: freshCandidate.reason,
              nextAttemptAt: null, updatedAt: timestamp(now) }, { merge: true });
          }
        });
        return { suppressed: true };
      }
      const claimToken = crypto.randomUUID();
      const nowMs = now().getTime();
      const claimed = await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists) return { terminal: "missing" };
        const current = snapshot.data();
        if (current.status === "sent") return { terminal: "sent" };
        if (["unknown", "review_required", "failed", "suppressed"].includes(current.status)) return { terminal: current.status };
        if (current.status === "sending") {
          if (Date.parse(current.sendLeaseExpiresAt || "") > nowMs) return { terminal: "pending", nextAttemptAt: current.sendLeaseExpiresAt };
          transaction.set(ref, { status: "unknown", failureClassification: "interrupted_after_dispatch_claim",
            reviewReason: "The previous process stopped after the provider call may have begun.", updatedAt: timestamp(now) }, { merge: true });
          return { terminal: "unknown" };
        }
        if (current.status === "retryable_failure" && Date.parse(current.nextAttemptAt || "") > nowMs) {
          return { terminal: "pending", nextAttemptAt: current.nextAttemptAt };
        }
        if (current.status === "retryable_failure" && Date.parse(current.safeToRetryUntil || "") <= nowMs) {
          transaction.set(ref, { status: "review_required", reviewReason: "The provider idempotency window expired before a safe retry.", updatedAt: timestamp(now) }, { merge: true });
          return { terminal: "review_required" };
        }
        if (!(current.status === "ready" || current.status === "retryable_failure") || Number(current.attemptCount || 0) >= MAX_ATTEMPTS) {
          transaction.set(ref, { status: "review_required", reviewReason: "The draft notification exceeded its safe retry limit.", updatedAt: timestamp(now) }, { merge: true });
          return { terminal: "review_required" };
        }
        const destinationFingerprint = hashValue(freshCandidate.email);
        if (current.destinationFingerprint && current.destinationFingerprint !== destinationFingerprint) {
          transaction.set(ref, { status: "review_required", reviewReason: "The leader email address changed after the notification was queued.", updatedAt: timestamp(now) }, { merge: true });
          return { terminal: "review_required" };
        }
        transaction.set(ref, { status: "sending", claimToken, destinationFingerprint,
          firstAttemptAt: current.firstAttemptAt || timestamp(now), attemptCount: Number(current.attemptCount || 0) + 1,
          sendStartedAt: timestamp(now), sendLeaseExpiresAt: new Date(nowMs + SEND_LEASE_MS).toISOString(),
          lastProcessorRunId: runId || null, updatedAt: timestamp(now) }, { merge: true });
        return { claimed: true };
      });
      if (claimed.terminal) return claimed;
      const finalAuth = await readCurrentAuthorization({ churchId, teamId, cycle, scheduleId: action.relatedScheduleId });
      const finalCandidate = finalAuth.eligible
        ? await readEligibleLeader({ churchId, teamId, leader: candidate.leader })
        : { eligible: false, reason: finalAuth.reason };
      const finalize = async (patch) => db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists || snapshot.data().status !== "sending" || snapshot.data().claimToken !== claimToken) return false;
        transaction.set(ref, { ...patch, claimToken: null, sendLeaseExpiresAt: null, updatedAt: timestamp(now) }, { merge: true });
        return true;
      });
      if (!finalCandidate.eligible) {
        await finalize({ status: "suppressed", suppressionReason: finalCandidate.reason, nextAttemptAt: null });
        return { suppressed: true };
      }
      if (finalCandidate.email !== freshCandidate.email) {
        await finalize({ status: "review_required", reviewReason: "The leader email address changed before dispatch.", failureClassification: "destination_changed" });
        return { terminal: "review_required" };
      }
      try {
        const response = await sendEmail({ to: finalCandidate.email,
          subject: `${periodLabel} ${freshAuth.team.name || "Team"} schedule is ready for review`,
          textBody: message.text, htmlBody: message.html,
          tags: { category: "draft_ready_notification", source: "scheduling_automation" },
          idempotencyKey: identity.providerIdempotencyKey, requireProviderAcceptance: true, timeoutMs: 25_000 });
        const providerMessageId = String(response?.id || "").trim();
        if (!providerMessageId) {
          await finalize({ status: "unknown", failureClassification: "missing_provider_receipt",
            reviewReason: "The provider response did not include an acceptance receipt." });
          return { terminal: "unknown" };
        }
        await finalize({ status: "sent", providerMessageId, providerAcceptedAt: timestamp(now), sentAt: timestamp(now),
          failureClassification: null, reviewReason: null });
        return { terminal: "sent" };
      } catch (error) {
        const statusCode = Number(error?.statusCode || error?.status || error?.response?.status || 0);
        if (statusCode === 429) {
          const retryAt = new Date(now().getTime() + 60_000).toISOString();
          const current = await ref.get();
          const firstAttemptAt = current.exists ? current.data().firstAttemptAt : timestamp(now);
          await finalize({ status: "retryable_failure", nextAttemptAt: retryAt,
            safeToRetryUntil: new Date(Date.parse(firstAttemptAt || timestamp(now)) + SAFE_RETRY_WINDOW_MS).toISOString(),
            failureClassification: "provider_rejected_retryable", lastError: "Email provider asked the sender to retry later." });
          return { terminal: "retryable_failure", nextAttemptAt: retryAt };
        }
        const rejected = statusCode >= 400 && statusCode < 500 && statusCode !== 409;
        await finalize({ status: rejected ? "failed" : "unknown",
          failureClassification: rejected ? "provider_rejected" : "provider_outcome_uncertain",
          ...(rejected ? {} : { reviewReason: "The provider outcome could not be confirmed; automatic resend is held." }),
          lastError: rejected ? "The email provider rejected the request." : "Email outcome could not be confirmed." });
        return { terminal: rejected ? "failed" : "unknown" };
      }
    });
    const blockedOutcome = outcomes.find((outcome) => outcome?.blocked);
    for (const outcome of outcomes) {
      if (outcome?.terminal === "sent") counts.acceptedCount += 1;
      else if (outcome?.terminal === "failed") counts.failedCount += 1;
      else if (outcome?.terminal === "suppressed" || outcome?.suppressed) counts.suppressedCount += 1;
      else if (outcome?.terminal === "unknown" || outcome?.terminal === "review_required") counts.uncertainCount += 1;
      else if (outcome?.terminal === "retryable_failure") {
        counts.retryableFailureCount += 1;
        earliestRetry = !earliestRetry || outcome.nextAttemptAt < earliestRetry ? outcome.nextAttemptAt : earliestRetry;
      } else if (outcome?.terminal === "pending") {
        counts.pendingCount += 1;
        const retryAt = outcome.nextAttemptAt || null;
        earliestRetry = retryAt && (!earliestRetry || retryAt < earliestRetry) ? retryAt : earliestRetry;
      }
    }
    if (blockedOutcome) return blocked(blockedOutcome.blocked);
    if (counts.pendingCount || counts.retryableFailureCount) return { completed: false,
      retryAt: earliestRetry || new Date(now().getTime() + 30_000).toISOString(), lifecycle: "draft_ready_notification_pending", ...counts };
    if (counts.uncertainCount) return { reviewRequired: true, completed: false,
      reason: "At least one draft notification has an uncertain provider outcome and needs review.", ...counts };
    return { completed: true, lifecycle: "draft_ready_notification_complete", ...counts };
  };

  return { deliver };
};
