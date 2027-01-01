import crypto from "node:crypto";
import { resolveEffectiveSchedulingSettings, schedulingActionIdFor, schedulingSettingsIdFor } from "./schedulingCycles.js";
import { finalizeSchedulingEmail, readSchedulingEmailPages, readSchedulingLeaderMemberships } from "./schedulingEmailIntentLifecycle.js";

const DELIVERY_CONCURRENCY = 4;
const MAX_ATTEMPTS = 3;
// Sequential dispatch limits work that can already be in flight when email is disabled.
const MAX_DISPATCHES_PER_RUN = 12;
const SEND_LEASE_MS = 5 * 60 * 1000;
const SAFE_RETRY_WINDOW_MS = 23 * 60 * 60 * 1000;
const transactionReader = (transaction, db) => async (collection, id) => {
  const snapshot = await transaction.get(db.collection(collection).doc(id));
  return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
};

export const createSchedulingDraftReadyNotificationOperation = ({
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

  const readCurrentAuthorization = async ({ churchId, teamId, cycle, action, claimToken, now, read = getDoc }) => {
    const scheduleId = action.relatedScheduleId;
    const [church, defaults, team, override, savedCycle, schedule, savedAction, preparation] = await Promise.all([
      read(COLLECTIONS.churches, churchId),
      read(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId })),
      read(COLLECTIONS.teams, teamId),
      read(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId, teamId })),
      read(COLLECTIONS.teamSchedulingCycles, cycle.cycleId),
      read(COLLECTIONS.teamSchedules, scheduleId),
      read(COLLECTIONS.teamSchedulingActions, action.actionId),
      read(COLLECTIONS.teamSchedulingActions, schedulingActionIdFor(cycle.cycleId, "prepare_schedule_draft")),
    ]);
    if (savedAction?.state !== "claimed" || !claimToken || savedAction.claimToken !== claimToken ||
        !(Date.parse(savedAction.claimExpiresAt || "") > now().getTime())) {
      return { eligible: false, reason: "The draft notification claim is no longer current." };
    }
    if (savedAction.churchId !== churchId || savedAction.teamId !== teamId ||
        savedAction.cycleId !== cycle.cycleId || savedAction.relatedScheduleId !== scheduleId ||
        savedAction.actionType !== "draft_ready_notification" || preparation?.state !== "completed" ||
        (preparation.relatedScheduleId || preparation.result?.scheduleId) !== scheduleId ||
        !schedule || schedule.churchId !== churchId || schedule.teamId !== teamId || schedule.archivedAt ||
        schedule.published !== false || !church || church.archivedAt || !team || team.churchId !== churchId || team.archivedAt) {
      return { eligible: false, obsolete: true, reason: "The prepared schedule is no longer an active unpublished draft for this team." };
    }
    if (!defaults?.availabilityAutomationEnabled || defaults.automaticDraftPreparationEnabled !== true) {
      return { eligible: false, team, reason: "Church scheduling or draft preparation is disabled." };
    }
    if ((override?.automaticDraftPreparationMode || "inherit") === "disabled") {
      return { eligible: false, team, reason: "Automatic draft preparation is disabled for this team." };
    }
    const effective = resolveEffectiveSchedulingSettings({ defaults, override: override || { mode: "inherit" } });
    if (!effective.enabled || !savedCycle || savedCycle.churchId !== churchId || savedCycle.teamId !== teamId ||
        !savedCycle.automationEnabled || !savedCycle.automaticDraftPreparationEnabled ||
        savedCycle.automaticDraftPreparationActivationBoundaryAt !== defaults.automaticDraftPreparationActivatedAt) {
      return { eligible: false, team, reason: "The scheduling cycle is no longer eligible for automatic preparation." };
    }
    if (defaults.availabilityEmailDeliveryEnabled !== true) {
      return { eligible: false, team, reason: "Automatic email delivery is disabled for this church." };
    }
    const boundary = defaults.availabilityEmailDeliveryActivatedAt;
    const authorization = savedAction.deliveryAuthorization;
    const boundaryMs = Date.parse(boundary || "");
    const dueMs = Date.parse(savedAction.dueAt || "");
    const authorizedAt = Date.parse(authorization?.authorizedAt || "");
    if (!authorization || authorization.activationBoundaryAt !== boundary || !Number.isFinite(boundaryMs) ||
        !Number.isFinite(dueMs) || !(authorizedAt >= boundaryMs) ||
        !(authorization.kind === "automatic" && dueMs >= boundaryMs ||
          authorization.kind === "catch_up" && dueMs < boundaryMs && String(authorization.authorizedBy || "").trim())) {
      return { eligible: false, team, catchUp: true,
        reason: "This draft notification predates email activation and needs explicit administrator catch-up authorization." };
    }
    return { eligible: true, church, team, authorization };
  };

  const readInitialAudience = async ({ db, churchId, teamId, team }) => {
    const memberships = await readSchedulingLeaderMemberships({ db, collection: COLLECTIONS.memberships, churchId, teamId });
    const leadersByUserId = new Map([...memberships.keys()].map((userId) => [userId, { userId, memberId: null }]));
    const memberIds = [...new Set((team.memberIds || []).filter(Boolean))];
    for (let offset = 0; offset < memberIds.length; offset += 200) {
      const members = await mapWithConcurrency(memberIds.slice(offset, offset + 200), DELIVERY_CONCURRENCY, async (memberId) => {
        const member = await getDoc(COLLECTIONS.teamRosterMembers, memberId);
        if (!member || member.churchId !== churchId || member.archivedAt ||
            member.teamMemberships?.[teamId]?.isTeamLead !== true || !member.userId) return null;
        return { userId: member.userId, memberId };
      });
      for (const leader of members.filter(Boolean)) {
        if (!leadersByUserId.get(leader.userId)?.memberId) leadersByUserId.set(leader.userId, leader);
      }
    }
    return [...leadersByUserId.values()];
  };

  const readEligibleLeader = async ({ churchId, teamId, team, leader, read = getDoc }) => {
    const [membership, user, member] = await Promise.all([
      getMembershipForUser(leader.userId, churchId, read),
      getUserByUid(leader.userId, read),
      leader.memberId ? read(COLLECTIONS.teamRosterMembers, leader.memberId) : null,
    ]);
    if (!membership || membership.status !== "active" || !user || user.disabled === true || user.disabledAt || user.archivedAt) {
      return { eligible: false, reason: "account_not_active" };
    }
    const currentMember = member && member.churchId === churchId && !member.archivedAt &&
      member.userId === leader.userId && (team.memberIds || []).includes(leader.memberId) ? member : null;
    const teamMembership = currentMember?.teamMemberships?.[teamId];
    const isTeamLead = teamMembership?.isTeamLead === true && teamMembership.active !== false &&
      (!teamMembership.status || teamMembership.status === "active");
    if (!hasTeamEditAccess(membership, teamId) && !isTeamLead) {
      return { eligible: false, reason: "leader_no_longer_authorized" };
    }
    const preference = normalizeNotificationPreferences(membership.notifications).scheduleResponses;
    if (!isNotificationEnabled("scheduleResponses", preference)) return { eligible: false, reason: "email_preference_disabled" };
    const address = isTeamLead
      ? resolveMemberAddress(currentMember, () => ({ email: user.primaryEmail || user.email || "" }))
      : { email: user.primaryEmail || user.email || "", reachable: true };
    const email = normalizeEmail(address?.email || "");
    if (!email || email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || address?.reachable === false) {
      return { eligible: false, reason: "email_contact_unavailable" };
    }
    return { eligible: true, email, membership, member };
  };

  const deliver = async ({ churchId, teamId, cycle, action, claimToken, preparationResult, now = () => new Date(), runId }) => {
    const db = requireFirestore?.();
    const counts = { recipientCount: 0, emailEligibleCount: 0, acceptedCount: 0, suppressedCount: 0,
      noEmailContactCount: 0, preferenceSkippedCount: 0, failedCount: 0, pendingCount: 0,
      retryableFailureCount: 0, uncertainCount: 0, intentCount: 0, sendingCount: 0 };
    const stamp = () => timestamp(now);
    if (!db) return { blocked: true, completed: false, reason: "Durable notification delivery is unavailable.", ...counts };
    const authInput = { churchId, teamId, cycle, action, claimToken, now };
    const initial = await readCurrentAuthorization(authInput);
    const serverReady = () => automaticEmailDeliveryEnabled && typeof sendEmail === "function" &&
      typeof renderDraftReadyNotificationEmail === "function" &&
      (typeof emailDeliveryConfigured === "function" ? emailDeliveryConfigured() : emailDeliveryConfigured);
    const validResult = preparationResult?.scheduleId === action.relatedScheduleId &&
      Number.isFinite(preparationResult.requiredPositions) && preparationResult.requiredPositions >= 0 &&
      Number.isFinite(preparationResult.filledPositions) && preparationResult.filledPositions >= 0;
    const identityFor = (userId) => intentIdentity({ churchId, cycleId: cycle.cycleId,
      scheduleId: action.relatedScheduleId, userId });
    const collection = db.collection(COLLECTIONS.notificationIntents);
    const intentQuery = collection.where("churchId", "==", churchId).where("operationId", "==", action.actionId);
    const matchesIntent = (doc, row, identity) => row.recipientId && doc.id === identity.intentId &&
      row.churchId === churchId && row.cycleId === cycle.cycleId && row.scheduleId === action.relatedScheduleId &&
      row.operationId === action.actionId && row.intentType === "draft_ready_notification" && row.channel === "email" &&
      row.idempotencyKey === identity.idempotencyKey && row.providerIdempotencyKey === identity.providerIdempotencyKey;

    let message;
    let identityConflict = false;
    const periodLabel = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" })
      .format(new Date(cycle.periodId + "-01T12:00:00.000Z"));
    if (initial.eligible && serverReady() && validResult) {
      const leaders = await readInitialAudience({ db, churchId, teamId, team: initial.team });
      counts.recipientCount = leaders.length;
      for (let offset = 0; offset < leaders.length; offset += 50) {
        await mapWithConcurrency(leaders.slice(offset, offset + 50), DELIVERY_CONCURRENCY, async (leader) => {
          const candidate = await readEligibleLeader({ churchId, teamId, team: initial.team, leader });
          if (!candidate.eligible) {
            if (candidate.reason === "email_contact_unavailable") counts.noEmailContactCount += 1;
            else counts.preferenceSkippedCount += 1;
            return;
          }
          counts.emailEligibleCount += 1;
          const identity = identityFor(leader.userId);
          const ref = collection.doc(identity.intentId);
          const valid = await db.runTransaction(async (transaction) => {
            const snapshot = await transaction.get(ref);
            if (snapshot.exists) return matchesIntent(snapshot, snapshot.data(), identity);
            const current = await readCurrentAuthorization({ ...authInput, read: transactionReader(transaction, db) });
            if (!current.eligible) return true;
            transaction.create(ref, {
              ...identity, churchId, cycleId: cycle.cycleId, scheduleId: action.relatedScheduleId,
              sourceType: "team_schedule_draft", sourceId: action.relatedScheduleId, sourceVersion: cycle.cycleId,
              intentType: "draft_ready_notification", channel: "email", recipientId: leader.userId,
              memberId: leader.memberId, operationId: action.actionId, createdByRunId: runId || null,
              deliveryAuthorization: current.authorization, status: "ready", attemptCount: 0, createdByAutomation: true,
              createdAt: stamp(), updatedAt: stamp(),
            });
            return true;
          });
          if (!valid) identityConflict = true;
        });
      }
      const reviewUrl = appBaseUrl + "/#/teams-and-services/schedules?teamId=" + encodeURIComponent(teamId) +
        "&scheduleId=" + encodeURIComponent(action.relatedScheduleId);
      message = await renderDraftReadyNotificationEmail({
        churchName: initial.church.name || "WorshipSync",
        teamName: initial.team.name || "Team",
        periodLabel, reviewUrl,
        filledPositions: preparationResult.filledPositions,
        requiredPositions: preparationResult.requiredPositions,
        unfilledPositions: Number(preparationResult.unfilledPositions || 0),
      });
    }

    const deliverOne = async (doc, allowDispatch) => {
      const ref = doc.ref;
      const identity = identityFor(doc.data().recipientId);
      const intentClaim = crypto.randomUUID();
      const decision = await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists) return null;
        const current = snapshot.data();
        if (!matchesIntent(snapshot, current, identity)) return { identityConflict: true };
        const nowMs = now().getTime();
        const update = (patch) => transaction.set(ref, { ...patch, updatedAt: stamp() }, { merge: true });
        if (current.status === "sending") {
          if (!(Date.parse(current.sendLeaseExpiresAt || "") > nowMs)) {
            update({ status: "unknown", failureClassification: "interrupted_after_dispatch_claim",
              reviewReason: "The previous process stopped after the provider call may have begun." });
          }
          return null;
        }
        if (!["ready", "retryable_failure"].includes(current.status)) return null;
        const read = transactionReader(transaction, db);
        const auth = await readCurrentAuthorization({ ...authInput, read });
        if (auth.obsolete) {
          update({ status: "suppressed", suppressionReason: "draft_no_longer_eligible", nextAttemptAt: null });
          return auth;
        }
        if (!auth.team) return auth;
        const candidate = await readEligibleLeader({ churchId, teamId, team: auth.team, read,
          leader: { userId: current.recipientId, memberId: current.memberId } });
        if (!candidate.eligible) {
          update({ status: "suppressed", suppressionReason: candidate.reason, nextAttemptAt: null });
          return auth.eligible ? null : auth;
        }
        if (!auth.eligible) return auth;
        if (!allowDispatch || !message || !serverReady()) return null;
        if (current.status === "retryable_failure" && Date.parse(current.nextAttemptAt || "") > nowMs) return null;
        if ((current.status === "retryable_failure" && !(Date.parse(current.safeToRetryUntil || "") > nowMs)) ||
            Number(current.attemptCount || 0) >= MAX_ATTEMPTS) {
          update({ status: "review_required", reviewReason: "The draft notification exceeded its safe retry window or attempt limit." });
          return null;
        }
        const destinationFingerprint = hashValue(candidate.email);
        if (current.destinationFingerprint && current.destinationFingerprint !== destinationFingerprint) {
          update({ status: "review_required", failureClassification: "destination_changed",
            reviewReason: "The leader email address changed after the notification was queued." });
          return null;
        }
        const firstAttemptAt = current.firstAttemptAt || stamp();
        update({ status: "sending", claimToken: intentClaim, destinationFingerprint, firstAttemptAt,
          attemptCount: Number(current.attemptCount || 0) + 1, sendStartedAt: stamp(),
          sendLeaseExpiresAt: new Date(nowMs + SEND_LEASE_MS).toISOString(),
          deliveryAuthorization: auth.authorization, lastProcessorRunId: runId || null });
        return { email: candidate.email, firstAttemptAt, teamName: auth.team.name || "Team", previous: current };
      });
      if (!decision?.email) return decision;
      const finalize = (patch) => finalizeSchedulingEmail({ db, ref, claimToken: intentClaim, patch, timestamp: stamp });

      // The claim transaction protects the eligibility reads through commit. Recheck
      // after commit too, so a concurrent disable committed while the claim was
      // being acknowledged is observed before calling the provider.
      const finalCheck = await db.runTransaction(async (transaction) => {
        const read = transactionReader(transaction, db);
        const auth = await readCurrentAuthorization({ ...authInput, read });
        if (!auth.eligible) return auth;
        const [snapshot, candidate] = await Promise.all([transaction.get(ref),
          readEligibleLeader({ churchId, teamId, team: auth.team, read,
            leader: { userId: decision.previous.recipientId, memberId: decision.previous.memberId } })]);
        if (!snapshot.exists || snapshot.data().status !== "sending" ||
            snapshot.data().claimToken !== intentClaim || !(Date.parse(snapshot.data().sendLeaseExpiresAt) > now().getTime())) {
          return { eligible: false, reason: "The draft notification delivery claim is no longer current." };
        }
        return { ...auth, candidate };
      }, { readOnly: true });
      if (!finalCheck.eligible || !serverReady()) {
        const { previous } = decision;
        await finalize(finalCheck.obsolete
          ? { status: "suppressed", suppressionReason: "draft_no_longer_eligible", nextAttemptAt: null }
          : { status: previous.status, attemptCount: previous.attemptCount || 0,
              firstAttemptAt: previous.firstAttemptAt || null, destinationFingerprint: previous.destinationFingerprint || null,
              sendStartedAt: previous.sendStartedAt || null });
        return finalCheck.eligible ? null : finalCheck;
      }
      if (!finalCheck.candidate.eligible) {
        await finalize({ status: "suppressed", suppressionReason: finalCheck.candidate.reason, nextAttemptAt: null });
        return null;
      }
      if (finalCheck.candidate.email !== decision.email) {
        await finalize({ status: "review_required", failureClassification: "destination_changed",
          reviewReason: "The leader email address changed before dispatch." });
        return null;
      }
      let response;
      try {
        response = await sendEmail({ to: decision.email,
          subject: periodLabel + " " + decision.teamName + " schedule is ready for review",
          textBody: message.text, htmlBody: message.html,
          tags: { category: "draft_ready_notification", source: "scheduling_automation" },
          idempotencyKey: identity.providerIdempotencyKey, requireProviderAcceptance: true, timeoutMs: 25_000 });
      } catch (error) {
        const statusCode = Number(error?.statusCode || error?.status || error?.response?.status || 0);
        if (statusCode === 429) {
          await finalize({ status: "retryable_failure", nextAttemptAt: new Date(now().getTime() + 60_000).toISOString(),
            safeToRetryUntil: new Date(Date.parse(decision.firstAttemptAt) + SAFE_RETRY_WINDOW_MS).toISOString(),
            failureClassification: "provider_rejected_retryable", lastError: "Email provider asked the sender to retry later." });
          return { dispatched: true };
        }
        const rejected = statusCode >= 400 && statusCode < 500 && statusCode !== 409;
        await finalize({ status: rejected ? "failed" : "unknown",
          failureClassification: rejected ? "provider_rejected" : "provider_outcome_uncertain",
          reviewReason: rejected ? null : "The provider outcome could not be confirmed; automatic resend is held." });
        return { dispatched: true };
      }
      const providerMessageId = String(response?.id || "").trim();
      if (providerMessageId) {
        const acceptedAt = stamp();
        await finalize({ status: "sent", providerMessageId, providerAcceptedAt: acceptedAt, sentAt: acceptedAt,
          failureClassification: null, reviewReason: null, nextAttemptAt: null });
      } else {
        await finalize({ status: "unknown", failureClassification: "missing_provider_receipt",
          reviewReason: "The provider response did not include an acceptance receipt." });
      }
      return { dispatched: true };
    };

    let authorizationIssue = initial.eligible ? null : initial;
    let remainingDispatch = MAX_DISPATCHES_PER_RUN;
    for await (const page of readSchedulingEmailPages(intentQuery)) {
      const work = page.filter((doc) => {
        const row = doc.data();
        if (row.status === "sending") return !(Date.parse(row.sendLeaseExpiresAt || "") > now().getTime());
        // Reconcile obsolete recipients even when dispatch is deferred. Bound the
        // provider work separately from the durable reconciliation scan.
        return ["ready", "retryable_failure"].includes(row.status);
      });
      for (const doc of work) {
        const allowDispatch = remainingDispatch > 0 && !authorizationIssue && !identityConflict;
        const outcome = await deliverOne(doc, allowDispatch);
        if (outcome?.dispatched) remainingDispatch -= 1;
        if (outcome?.identityConflict) identityConflict = true;
        if (outcome?.eligible === false) authorizationIssue = outcome;
      }
    }

    const counterByStatus = { sent: "acceptedCount", failed: "failedCount", suppressed: "suppressedCount",
      retryable_failure: "retryableFailureCount", unknown: "uncertainCount", review_required: "uncertainCount",
      ready: "pendingCount", sending: "pendingCount" };
    let earliestRetry = null;
    let activeSendRetry = null;
    for await (const page of readSchedulingEmailPages(intentQuery)) {
      for (const doc of page) {
        const row = doc.data();
        if (!matchesIntent(doc, row, identityFor(row.recipientId)) || !counterByStatus[row.status]) {
          identityConflict = true;
          continue;
        }
        counts.intentCount += 1;
        counts[counterByStatus[row.status]] += 1;
        if (row.status === "sending") counts.sendingCount += 1;
        if (row.status === "sending" && (!activeSendRetry || row.sendLeaseExpiresAt < activeSendRetry)) {
          activeSendRetry = row.sendLeaseExpiresAt;
        }
        const retryAt = row.status === "sending" ? row.sendLeaseExpiresAt
          : row.status === "retryable_failure" ? row.nextAttemptAt
          : row.status === "ready" ? new Date(now().getTime() + 30_000).toISOString() : null;
        if (retryAt && (!earliestRetry || retryAt < earliestRetry)) earliestRetry = retryAt;
      }
    }
    const review = (reason) => ({ reviewRequired: true, completed: false, reason, ...counts });
    if (identityConflict) return review("A draft notification identity is occupied by unrelated delivery data.");
    const uncertain = () => review("At least one draft notification has an uncertain provider outcome and needs review.");
    if (authorizationIssue?.obsolete && !activeSendRetry) {
      return counts.uncertainCount ? uncertain() : { completed: true, skipped: true, reason: authorizationIssue.reason, ...counts };
    }
    if (authorizationIssue?.catchUp && !activeSendRetry) {
      return counts.uncertainCount ? uncertain() : { catchUpRequired: true, completed: false, reason: authorizationIssue.reason, ...counts };
    }
    if ((authorizationIssue && !authorizationIssue.obsolete && !authorizationIssue.catchUp || !serverReady()) &&
        !activeSendRetry) {
      return counts.uncertainCount ? uncertain() : { blocked: true, completed: false,
        reason: authorizationIssue?.reason || "Email delivery is not configured on this server.", ...counts };
    }
    if (!validResult && !authorizationIssue) return review("Saved preparation results are unavailable for this draft notification.");
    if (counts.pendingCount || counts.retryableFailureCount) {
      return { completed: false, retryAt: authorizationIssue && activeSendRetry ||
          earliestRetry || new Date(now().getTime() + 30_000).toISOString(),
        lifecycle: "draft_ready_notification_pending", ...counts };
    }
    if (counts.uncertainCount) return uncertain();
    if (!counts.intentCount) {
      return { completed: true, skipped: true, lifecycle: "no_eligible_leaders",
        reason: "No authorized leader has an eligible email preference and contact.", ...counts };
    }
    return { completed: true, lifecycle: "draft_ready_notification_complete", ...counts };
  };

  return { deliver };
};
