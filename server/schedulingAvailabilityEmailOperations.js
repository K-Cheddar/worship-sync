import crypto from "node:crypto";
import { publishedScheduleNotificationChannelIncludes, resolveAvailabilityNotificationChannel,
  resolveEffectiveSchedulingSettings, schedulingActionIdFor, schedulingSettingsIdFor } from "./schedulingCycles.js";
import { finalizeSchedulingEmail, readSchedulingEmailPages as readPages,
  readSchedulingLeaderMemberships, suppressUnclaimedSchedulingEmail } from "./schedulingEmailIntentLifecycle.js";

const EMAIL_DISPATCH_BATCH_SIZE = 50;
const EMAIL_DISPATCH_CONCURRENCY = 4;
const AUTOMATED_EMAIL_PURPOSES = new Set([
  "availability_request",
  "availability_follow_up",
  "leader_summary",
]);
const INTENT_STATUSES = [
  "ready",
  "sending",
  "sent",
  "failed",
  "suppressed",
  "unknown",
  "review_required",
  "retryable_failure",
];

const unique = (items) => [...new Set(items.filter(Boolean))];

const mapWithConcurrency = async (items, concurrency, mapper) => {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
};

export const createSchedulingAvailabilityEmailOperations = ({
  COLLECTIONS,
  requireFirestore,
  getDoc,
  getUserByUid,
  getMembershipForUser,
  normalizeEmail,
  resolveMemberAddress,
  normalizeNotificationPreferences,
  isNotificationEnabled,
  assertTeamIntakeFormIsOpen,
  assertTeamIntakeFormResponseDeadline,
  prepareAvailabilityNotificationRecipients,
  getTeamAvailabilityScopeRecords,
  isMemberWithinTeamAvailabilityScope,
  hashValue,
  sendEmail,
  emailDeliveryConfigured,
  automaticEmailDeliveryEnabled,
  renderAvailabilityRequestEmail,
  renderAvailabilityReminderEmail,
  renderAvailabilitySummaryEmail,
  appBaseUrl,
}) => {
  const notificationIdentity = ({ churchId, cycleId, formId, recipientId, purpose }) => {
    const logicalIdentity = [churchId, cycleId, formId, recipientId, purpose, "email"].join("|");
    const idempotencyKey = hashValue(logicalIdentity);
    return {
      logicalIdentity,
      idempotencyKey,
      intentId: hashValue(`${churchId}|notification-intent|${idempotencyKey}`),
      providerIdempotencyKey: hashValue(`resend|${logicalIdentity}`),
    };
  };

  const purposePages = ({ db, churchId, cycleId, formId, purpose, statuses = INTENT_STATUSES }) => readPages(
    db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", churchId)
      .where("cycleId", "==", cycleId)
      .where("formId", "==", formId)
      .where("intentType", "==", purpose)
      .where("channel", "==", "email")
      .where("status", "in", statuses),
  );

  const readInitialAction = (cycleId) => getDoc(COLLECTIONS.teamSchedulingActions,
    schedulingActionIdFor(cycleId, "availability_email_delivery"));
  const initialWorkPending = (action) => !action ||
    ["planned", "pending", "claimed", "retryable_failure"].includes(action.state);

  const getAcceptedInitialContact = async ({ churchId, cycleId, formId, recipientId }) => {
    const db = requireFirestore?.();
    if (!db || !recipientId) return { status: "none", acceptedAt: "" };
    const emailIdentity = notificationIdentity({ churchId, cycleId, formId, recipientId, purpose: "availability_request" });
    const [emailSnapshot, smsSnapshot] = await Promise.all([
      db.collection(COLLECTIONS.notificationIntents).doc(emailIdentity.intentId).get(),
      db.collection(COLLECTIONS.notificationIntents).where("churchId", "==", churchId)
        .where("formId", "==", formId).where("recipientId", "==", recipientId)
        .where("intentType", "==", "availability_request").where("channel", "==", "sms").limit(100).get(),
    ]);
    const intents = [];
    if (emailSnapshot.exists) intents.push({ intentId: emailSnapshot.id, ...emailSnapshot.data() });
    intents.push(...smsSnapshot.docs.map((doc) => ({ intentId: doc.id, ...doc.data() })));
    const acceptedTimes = [];
    let uncertain = false;
    let pending = false;
    for (const intent of intents) {
      if (intent.channel === "email") {
        if (intent.status === "sent") {
          const acceptedAt = Date.parse(intent.providerAcceptedAt || intent.sentAt || "");
          if (Number.isFinite(acceptedAt)) acceptedTimes.push(acceptedAt);
          else uncertain = true;
        } else if (["unknown", "review_required"].includes(intent.status)) uncertain = true;
        else if (["ready", "sending", "retryable_failure"].includes(intent.status)) pending = true;
        continue;
      }
      if (intent.channel !== "sms") continue;
      const attemptIds = [...new Set([intent.providerAcceptedAttemptId, intent.attemptId].filter(Boolean))];
      const attempts = await Promise.all(attemptIds.map((attemptId) => getDoc(COLLECTIONS.smsDeliveryAttempts, attemptId)));
      const acceptedAttempt = attempts.find((attempt) => attempt &&
        (attempt.outcome === "confirmed" || attempt.providerMessageId || ["accepted", "sent", "delivered"].includes(attempt.status)));
      if (intent.status === "sent" || acceptedAttempt) {
        const acceptedAt = Date.parse(intent.providerAcceptedAt || intent.sentAt || acceptedAttempt?.acceptedAt || acceptedAttempt?.sentAt || "");
        if (Number.isFinite(acceptedAt)) acceptedTimes.push(acceptedAt);
        else uncertain = true;
      } else if (["unknown", "sending", "review_required"].includes(intent.status) || attempts.some((attempt) => attempt?.outcome === "unknown")) {
        uncertain = true;
      } else if (["ready", "retryable_failure"].includes(intent.status)) pending = true;
    }
    if (acceptedTimes.length) return { status: "accepted", acceptedAt: new Date(Math.max(...acceptedTimes)).toISOString() };
    if (uncertain) return { status: "uncertain", acceptedAt: "" };
    return { status: pending ? "pending" : "none", acceptedAt: "" };
  };

  const resolveSubmission = async ({ recipient, churchId, formId, memberId }) => {
    const submissionId = recipient?.submissionId ||
      `teamIntakeSubmission_${hashValue(recipient?.recipientId || "").slice(0, 32)}`;
    const submission = submissionId ? await getDoc(COLLECTIONS.teamIntakeSubmissions, submissionId) : null;
    const validApplied = Boolean(submission && submission.status === "applied" &&
      submission.churchId === churchId && submission.formId === formId &&
      (submission.appliedMemberId || submission.memberId) === memberId && submission.submittedAt);
    return {
      submission,
      responded: validApplied || Boolean(recipient?.respondedAt) || submission?.status === "new",
      applied: validApplied,
      metadataNeedsReview: Boolean(recipient?.respondedAt || submission) && !validApplied,
    };
  };

  const readCurrentAuthorization = async ({ churchId, teamId, cycle, formId, purpose }) => {
    const db = requireFirestore?.();
    if (!db) return { eligible: false, reason: "Durable email delivery state is unavailable." };
    const [church, defaults, team, override, savedCycle, form] = await Promise.all([
      getDoc(COLLECTIONS.churches, churchId),
      getDoc(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId })),
      getDoc(COLLECTIONS.teams, teamId),
      getDoc(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId, teamId })),
      getDoc(COLLECTIONS.teamSchedulingCycles, cycle.cycleId),
      getDoc(COLLECTIONS.teamIntakeForms, formId),
    ]);
    if (!church || church.archivedAt || !defaults?.availabilityAutomationEnabled) {
      return { eligible: false, reason: "Church availability automation is disabled." };
    }
    if (defaults.availabilityEmailDeliveryEnabled !== true) {
      return { eligible: false, reason: "Automatic availability email is disabled for this church." };
    }
    if (!team || team.churchId !== churchId || team.archivedAt) {
      return { eligible: false, reason: "Team is archived or unavailable." };
    }
    const effective = resolveEffectiveSchedulingSettings({ defaults, override: override || { mode: "inherit" } });
    if (!effective.enabled) return { eligible: false, reason: "Availability automation is disabled for this team." };
    if (purpose !== "leader_summary" &&
        !publishedScheduleNotificationChannelIncludes(resolveAvailabilityNotificationChannel({ defaults, override, purpose }), "email")) {
      return { eligible: false, reason: "Email is not selected for this availability purpose." };
    }
    if (!savedCycle || savedCycle.churchId !== churchId || savedCycle.teamId !== teamId || !savedCycle.automationEnabled) {
      return { eligible: false, reason: "The saved cycle is no longer active." };
    }
    if (!form || form.churchId !== churchId || form.purpose !== "team_availability" ||
        (form.schedulingCycleId && form.schedulingCycleId !== cycle.cycleId) || !form.active || form.archivedAt) {
      return { eligible: false, reason: "The availability form is closed or unavailable." };
    }
    try {
      assertTeamIntakeFormIsOpen(form);
      assertTeamIntakeFormResponseDeadline(form, church.serviceTimeZone || "UTC");
    } catch {
      return { eligible: false, reason: "The availability form is closed or unavailable." };
    }
    return { eligible: true, church, defaults, team, form: { formId, ...form }, effective };
  };

  const getFormRoster = async ({ churchId, teamId, form }) => {
    const db = requireFirestore?.();
    if (!db) throw new Error("Durable availability data is unavailable.");
    const recipientQuery = db.collection(COLLECTIONS.teamIntakeRecipients)
      .where("churchId", "==", churchId)
      .where("formId", "==", form.formId);
    const recipients = [];
    for await (const docs of readPages(recipientQuery)) recipients.push(...docs.map((doc) => ({ recipientId: doc.id, ...doc.data() }))
      .filter((recipient) => recipient.churchId === churchId && recipient.formId === form.formId && recipient.memberId));
    const members = (await mapWithConcurrency(unique(recipients.map((row) => row.memberId)), EMAIL_DISPATCH_CONCURRENCY, async (memberId) => {
      const member = await getDoc(COLLECTIONS.teamRosterMembers, memberId);
      return member ? { memberId, ...member } : null;
    })).filter(Boolean);
    const scope = await getTeamAvailabilityScopeRecords({ form, members });
    const targetTeamForm = { ...form, teamIds: [teamId] };
    const memberById = new Map(members.map((member) => [member.memberId, member]));
    return mapWithConcurrency(recipients, EMAIL_DISPATCH_CONCURRENCY, async (recipient) => {
      const member = memberById.get(recipient.memberId);
      const inTargetScope = Boolean(member && member.churchId === churchId && !member.archivedAt &&
        isMemberWithinTeamAvailabilityScope({
          form: targetTeamForm,
          member,
          teams: scope.teams,
          positions: scope.positions,
        }));
      const response = member && inTargetScope
        ? await resolveSubmission({ recipient, churchId, formId: form.formId, memberId: member.memberId })
        : { responded: false, applied: false, metadataNeedsReview: false, submission: null };
      return { recipient, member, inTargetScope, ...response };
    });
  };

  const getEmailAddress = async ({ member, userId = member?.userId, membership: suppliedMembership, category }) => {
    const membership = userId
      ? suppliedMembership || await getMembershipForUser(userId, member?.churchId)
      : null;
    if (userId && (!membership || membership.status !== "active")) {
      return { eligible: false, reason: "account_not_active", membership };
    }
    if (membership && !isNotificationEnabled(category,
      normalizeNotificationPreferences(membership.notifications)[category])) {
      return { eligible: false, reason: "email_preference_disabled", membership };
    }
    const user = userId ? await getUserByUid(userId) : null;
    if ((userId && !user) || user?.disabled === true || user?.disabledAt || user?.archivedAt) {
      return { eligible: false, reason: "account_not_active", membership };
    }
    const address = member
      ? resolveMemberAddress(member, () => ({ email: user?.primaryEmail || user?.email || "" }))
      : { email: user?.primaryEmail || user?.email || "", reachable: true };
    const email = normalizeEmail(address.email || "");
    if (!address.reachable || !email || email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { eligible: false, reason: "email_contact_unavailable", membership };
    }
    return { eligible: true, email, membership, user };
  };

  const prepareVolunteerRows = async ({ churchId, formId, rows, purpose, scopeData }) => {
    const preparedRows = [];
    const members = unique(rows.map((row) => row.member?.memberId).filter(Boolean));
    for (let offset = 0; offset < members.length; offset += 500) {
      const prepared = await prepareAvailabilityNotificationRecipients({
        churchId,
        formId,
        memberIds: members.slice(offset, offset + 500),
        purpose: purpose === "availability_follow_up" ? "availability_reminder" : "availability_request",
        audienceType: "not_contacted",
        actorUid: "scheduling-automation",
        channel: "email",
        ...(scopeData ? { scopeData } : {}),
      });
      preparedRows.push(...(prepared.results || []));
    }
    return new Map(preparedRows.map((row) => [row.memberId, row]));
  };

  const makeCounts = () => ({
    recipientCount: 0,
    emailEligibleCount: 0,
    noEmailContactCount: 0,
    preferenceSkippedCount: 0,
    acceptedCount: 0,
    failedCount: 0,
    suppressedCount: 0,
    retryableFailureCount: 0,
    uncertainCount: 0,
    pendingCount: 0,
    intentCount: 0,
    responsesReceived: 0,
    responsesOutstanding: 0,
    volunteersRequested: 0,
    initialNotificationUncertainCount: 0,
    initialNotificationNotAcceptedCount: 0,
    lateInitialNotificationSkippedCount: 0,
    responseMetadataReviewCount: 0,
  });

  const preview = async ({ churchId, teamId, cycle, formId, purpose, now = () => new Date() }) => {
    const counts = makeCounts();
    if (!AUTOMATED_EMAIL_PURPOSES.has(purpose)) return { eligible: false, reason: "Unsupported email purpose.", ...counts };
    const db = requireFirestore?.();
    if (!db || !formId) return { eligible: false, reason: "A form and personalized requests must be prepared first.", ...counts };
    const auth = await readCurrentAuthorization({ churchId, teamId, cycle, formId, purpose });
    if (!auth.eligible) return { eligible: false, reason: auth.reason, ...counts };
    const roster = await getFormRoster({ churchId, teamId, form: auth.form });
    const eligibleRows = roster.filter((row) => row.inTargetScope && !row.recipient.revokedAt);
    counts.responseMetadataReviewCount = eligibleRows.filter((row) => row.metadataNeedsReview).length;
    if (purpose === "leader_summary") {
      if (counts.responseMetadataReviewCount > 0) {
        return { eligible: false, purpose, ...counts,
          reason: "Response records need review before summary counts are available." };
      }
      counts.volunteersRequested = unique(eligibleRows.map((row) => row.member.memberId)).length;
      counts.responsesReceived = unique(eligibleRows.filter((row) => row.applied).map((row) => row.member.memberId)).length;
      counts.responsesOutstanding = Math.max(0, counts.volunteersRequested - counts.responsesReceived);
      const uniqueLeaders = await readSchedulingLeaderMemberships({ db, collection: COLLECTIONS.memberships, churchId, teamId });
      for (const [userId, membership] of uniqueLeaders) {
        const email = await getEmailAddress({ userId, membership, category: "scheduleResponses" });
        if (email.eligible) counts.emailEligibleCount += 1;
        else if (email.reason === "email_preference_disabled" || email.reason === "account_not_active") counts.preferenceSkippedCount += 1;
        else counts.noEmailContactCount += 1;
      }
      counts.recipientCount = uniqueLeaders.size;
      return { eligible: true, purpose, ...counts,
        reason: counts.emailEligibleCount ? "Current team leaders are eligible for the summary." : "No team leaders have eligible email." };
    }
    let unanswered = eligibleRows.filter((row) => !row.responded && !row.metadataNeedsReview);
    counts.recipientCount = unanswered.length;
    if (purpose === "availability_follow_up") {
      const initialAction = await readInitialAction(cycle.cycleId);
      const initialStates = await mapWithConcurrency(unanswered, EMAIL_DISPATCH_CONCURRENCY, async (row) =>
        getAcceptedInitialContact({ churchId, cycleId: cycle.cycleId, formId,
          recipientId: row.recipient.recipientId }));
      const intervalMs = Math.max(1, Number(cycle.effectiveConfiguration?.followUpAfterDays || 3)) * 24 * 60 * 60 * 1000;
      const deadlineAt = Date.parse(cycle.deadlines?.availabilityResponse?.dueAt || "");
      const eligibleIds = new Set();
      initialStates.forEach((contact, index) => {
        const acceptedAt = Date.parse(contact?.acceptedAt || "");
        if (contact?.status === "accepted" && Number.isFinite(acceptedAt)) {
          const dueAt = acceptedAt + intervalMs;
          if (dueAt >= deadlineAt) counts.lateInitialNotificationSkippedCount += 1;
          else if (now().getTime() < dueAt) counts.pendingCount += 1;
          else eligibleIds.add(unanswered[index].recipient.recipientId);
        } else if (contact?.status === "uncertain") {
          counts.initialNotificationUncertainCount += 1;
        } else if (contact?.status === "pending" || initialWorkPending(initialAction)) {
          counts.pendingCount += 1;
        } else if (initialAction?.state === "review_required") {
          counts.initialNotificationUncertainCount += 1;
        } else {
          counts.initialNotificationNotAcceptedCount += 1;
        }
      });
      unanswered = unanswered.filter((row) => eligibleIds.has(row.recipient.recipientId));
    }
    const candidates = purpose === "availability_follow_up" ? unanswered : eligibleRows.filter((row) => !row.responded);
    const membershipCache = new Map();
    for (const row of candidates) {
      if (!row.member?.memberId) continue;
      if (row.responded || row.recipient.revokedAt) continue;
      const userId = row.member.userId;
      if (userId && !membershipCache.has(userId)) {
        membershipCache.set(userId, await getMembershipForUser(userId, churchId));
      }
      const address = await getEmailAddress({ member: row.member, membership: membershipCache.get(userId), category: "availabilityRequests" });
      if (address.eligible) counts.emailEligibleCount += 1;
      else if (address.reason === "email_contact_unavailable") counts.noEmailContactCount += 1;
      else counts.preferenceSkippedCount += 1;
    }
    return { eligible: true, purpose, ...counts,
      reason: purpose === "availability_follow_up"
        ? "Only unanswered, previously notified volunteers can receive a reminder."
        : "Only active, unanswered availability requests can receive an initial email." };
  };

  const deliver = async ({ churchId, teamId, cycle, formId, operationId, runId, purpose, action,
    now = () => new Date() }) => {
    const db = requireFirestore?.();
    const counts = makeCounts();
    const blocked = (reason) => ({ blocked: true, completed: false, reason, ...counts });
    if (!AUTOMATED_EMAIL_PURPOSES.has(purpose)) return blocked("The automated email purpose is unsupported.");
    if (!automaticEmailDeliveryEnabled) return blocked("The server automatic email gate is disabled.");
    const providerConfigured = typeof emailDeliveryConfigured === "function" ? emailDeliveryConfigured() : emailDeliveryConfigured;
    if (!providerConfigured || typeof sendEmail !== "function") return blocked("Resend automatic email delivery is not configured.");
    const renderer = purpose === "availability_request" ? renderAvailabilityRequestEmail
      : purpose === "availability_follow_up" ? renderAvailabilityReminderEmail
        : renderAvailabilitySummaryEmail;
    if (typeof renderer !== "function" || !db || !cycle?.cycleId || !formId || !operationId) {
      return { reviewRequired: true, completed: false, reason: "Durable email delivery state is unavailable.", ...counts };
    }
    const deliveryAuthorization = action?.deliveryAuthorization;
    if (!deliveryAuthorization || !["automatic", "catch_up"].includes(deliveryAuthorization.kind) ||
        !Number.isFinite(Date.parse(deliveryAuthorization.authorizedAt || "")) ||
        !Number.isFinite(Date.parse(deliveryAuthorization.activationBoundaryAt || ""))) {
      return { reviewRequired: true, completed: false, lifecycle: "waiting_for_catch_up_authorization",
        reason: "This action needs explicit administrator authorization before catch-up delivery.", ...counts };
    }
    const timeNow = () => now().getTime();
    const timestamp = () => now().toISOString();
    const currentAuthorization = async () => readCurrentAuthorization({ churchId, teamId, cycle, formId, purpose });
    const initialAuthorization = await currentAuthorization();
    if (!initialAuthorization.eligible) return blocked(initialAuthorization.reason);
    const form = initialAuthorization.form;
    const roster = await getFormRoster({ churchId, teamId, form });
    const eligibleRoster = roster.filter((row) => row.inTargetScope && !row.recipient.revokedAt);
    const membershipCache = new Map();
    const membershipFor = async (userId) => {
      if (!userId) return null;
      if (!membershipCache.has(userId)) membershipCache.set(userId, await getMembershipForUser(userId, churchId));
      return membershipCache.get(userId);
    };
    let volunteerCandidates = [];
    let leaderCandidates = [];
    let deferUntil = null;
    let initialUncertain = 0;
    let responseMetadataReview = eligibleRoster.filter((row) => row.metadataNeedsReview).length;
    counts.responseMetadataReviewCount = responseMetadataReview;
    if (purpose === "leader_summary" && responseMetadataReview > 0) {
      return { reviewRequired: true, completed: false, lifecycle: "response_metadata_review_required",
        reason: "Response records need review before summary counts are available.", ...counts };
    }
    if (purpose === "leader_summary") {
      counts.volunteersRequested = unique(eligibleRoster.map((row) => row.member.memberId)).length;
      counts.responsesReceived = unique(eligibleRoster.filter((row) => row.applied).map((row) => row.member.memberId)).length;
      counts.responsesOutstanding = Math.max(0, counts.volunteersRequested - counts.responsesReceived);
      const leadersByUserId = await readSchedulingLeaderMemberships({ db, collection: COLLECTIONS.memberships, churchId, teamId });
      for (const [userId, membership] of leadersByUserId) {
        const address = await getEmailAddress({ userId, membership, category: "scheduleResponses" });
        if (address.eligible) leaderCandidates.push({ userId, membership, email: address.email });
        else if (address.reason === "email_contact_unavailable") counts.noEmailContactCount += 1;
        else counts.preferenceSkippedCount += 1;
      }
      counts.recipientCount = leadersByUserId.size;
    } else {
      const unanswered = eligibleRoster.filter((row) => !row.responded && !row.metadataNeedsReview);
      counts.recipientCount = unanswered.length;
      let eligibleReminderRows = unanswered;
      if (purpose === "availability_follow_up") {
        const minimumIntervalMs = Math.max(1, Number(cycle.effectiveConfiguration?.followUpAfterDays || 3)) * 24 * 60 * 60 * 1000;
        const expiryAt = Date.parse(cycle.deadlines?.availabilityResponse?.dueAt || "");
        const initialAction = await readInitialAction(cycle.cycleId);
        const initialStatuses = await mapWithConcurrency(unanswered, EMAIL_DISPATCH_CONCURRENCY, async (row) => {
          const contact = await getAcceptedInitialContact({ churchId, cycleId: cycle.cycleId, formId,
            recipientId: row.recipient.recipientId });
          if (contact.status === "accepted") {
            const acceptedAt = Date.parse(contact.acceptedAt || "");
            if (!Number.isFinite(acceptedAt)) return { row, status: "uncertain" };
            const earliestAt = acceptedAt + minimumIntervalMs;
            if (earliestAt >= expiryAt) return { row, status: "too_late" };
            if (timeNow() < earliestAt) return { row, status: "deferred", nextAt: earliestAt };
            return { row, status: "eligible", acceptedAt };
          }
          if (contact.status === "uncertain") return { row, status: "uncertain" };
          if (contact.status === "pending") {
            return { row, status: "waiting_initial", nextAt: timeNow() + 60_000 };
          }
          if (initialWorkPending(initialAction)) return { row, status: "waiting_initial", nextAt: timeNow() + 60_000 };
          if (initialAction?.state === "review_required") return { row, status: "uncertain" };
          return { row, status: "not_accepted" };
        });
        eligibleReminderRows = [];
        for (const state of initialStatuses) {
          if (state.status === "eligible") eligibleReminderRows.push(state.row);
          else if (state.status === "deferred" || state.status === "waiting_initial") {
            deferUntil = deferUntil === null ? state.nextAt : Math.min(deferUntil, state.nextAt);
          } else if (state.status === "uncertain") initialUncertain += 1;
          else if (state.status === "too_late") counts.lateInitialNotificationSkippedCount += 1;
          else counts.initialNotificationNotAcceptedCount += 1;
        }
        counts.initialNotificationUncertainCount = initialUncertain;
      }
      const preparedByMemberId = await prepareVolunteerRows({ churchId, formId, rows: eligibleReminderRows, purpose });
      for (const row of eligibleReminderRows) {
        const prepared = preparedByMemberId.get(row.member.memberId);
        if (!prepared?.recipient || !prepared.publicUrl || prepared.recipient.revokedAt || prepared.recipient.respondedAt) continue;
        const membership = await membershipFor(row.member.userId);
        const address = await getEmailAddress({ member: prepared.member || row.member, membership, category: "availabilityRequests" });
        if (address.eligible) volunteerCandidates.push({ ...prepared, member: prepared.member || row.member,
          recipient: prepared.recipient, email: address.email });
        else if (address.reason === "email_contact_unavailable") counts.noEmailContactCount += 1;
        else counts.preferenceSkippedCount += 1;
      }
    }

    const emailCandidates = purpose === "leader_summary" ? leaderCandidates : volunteerCandidates;
    const allEligibleIdentityIds = new Set(purpose === "leader_summary"
      ? leaderCandidates.map((candidate) => candidate.userId)
      : volunteerCandidates.map((candidate) => candidate.recipient.recipientId));
    counts.emailEligibleCount = emailCandidates.length;

    const periodDate = new Date(`${cycle.periodId}-01T12:00:00.000Z`);
    const periodLabel = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(periodDate);
    const formatLocalDate = (value) => {
      const date = String(value || "");
      return /^\d{4}-\d{2}-\d{2}$/.test(date)
        ? new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })
            .format(new Date(`${date}T12:00:00.000Z`))
        : "the requested date";
    };
    const responseDeadline = formatLocalDate(form.responseDeadline || form.endDate || cycle.deadlines?.availabilityResponse?.localDate);
    const preparationDeadline = formatLocalDate(cycle.deadlines?.preparation?.localDate);
    const teamName = initialAuthorization.team.name || "Team";
    const makeEmail = async (candidate, freshCandidate, summaryCounts) => {
      if (purpose === "availability_request") return renderAvailabilityRequestEmail({
        churchName: initialAuthorization.church.name || "WorshipSync",
        teamName,
        periodLabel,
        responseDeadline,
        memberFirstName: String(freshCandidate.member.firstName || "").trim(),
        availabilityUrl: freshCandidate.publicUrl,
      });
      if (purpose === "availability_follow_up") return renderAvailabilityReminderEmail({
        churchName: initialAuthorization.church.name || "WorshipSync",
        teamName,
        periodLabel,
        responseDeadline,
        memberFirstName: String(freshCandidate.member.firstName || "").trim(),
        availabilityUrl: freshCandidate.publicUrl,
      });
      return renderAvailabilitySummaryEmail({
        churchName: initialAuthorization.church.name || "WorshipSync",
        teamName,
        periodLabel,
        volunteersRequested: summaryCounts.volunteersRequested,
        responsesReceived: summaryCounts.responsesReceived,
        responsesOutstanding: summaryCounts.responsesOutstanding,
        responseDeadline,
        preparationDeadline,
        reviewUrl: `${appBaseUrl}/#/teams`,
      });
    };

    const suppressUnclaimedIntent = ({ ref, reason }) =>
      suppressUnclaimedSchedulingEmail({ db, ref, reason, timestamp });
    const intentRefs = [];
    for (const candidate of emailCandidates) {
      const recipientId = purpose === "leader_summary" ? candidate.userId : candidate.recipient.recipientId;
      const memberId = purpose === "leader_summary" ? null : candidate.member.memberId;
      const identity = notificationIdentity({ churchId, cycleId: cycle.cycleId, formId, recipientId, purpose });
      const ref = db.collection(COLLECTIONS.notificationIntents).doc(identity.intentId);
      const created = await db.runTransaction(async (transaction) => {
        const existing = await transaction.get(ref);
        if (existing.exists) {
          const current = existing.data();
          if (current.channel !== "email" || current.churchId !== churchId || current.cycleId !== cycle.cycleId ||
              current.formId !== formId || current.recipientId !== recipientId || current.intentType !== purpose ||
              current.idempotencyKey !== identity.idempotencyKey) return { reviewRequired: true };
          return { created: false, status: current.status };
        }
        transaction.create(ref, {
          intentId: identity.intentId,
          churchId,
          intentType: purpose,
          sourceType: "scheduling_cycle",
          sourceId: cycle.cycleId,
          sourceVersion: formId,
          cycleId: cycle.cycleId,
          memberId,
          recipientId,
          formId,
          operationId,
          createdByRunId: runId,
          channel: "email",
          idempotencyKey: identity.idempotencyKey,
          providerIdempotencyKey: identity.providerIdempotencyKey,
          status: "ready",
          attemptCount: 0,
          createdByAutomation: true,
          deliveryAuthorization: action.deliveryAuthorization,
          createdAt: timestamp(),
          updatedAt: timestamp(),
        });
        return { created: true, status: "ready" };
      });
      if (created.reviewRequired || !INTENT_STATUSES.includes(created.status)) {
        return { reviewRequired: true, completed: false, reason: "An email intent identity is occupied by unrelated delivery data.", ...counts };
      }
      if (["ready", "sending", "retryable_failure"].includes(created.status)) {
        intentRefs.push({ ref, candidate, recipientId, memberId, identity });
      }
    }

    for await (const page of purposePages({ db, churchId, cycleId: cycle.cycleId, formId, purpose,
      statuses: ["ready", "retryable_failure", "sending"] })) {
      await mapWithConcurrency(page, EMAIL_DISPATCH_CONCURRENCY, async (doc) => {
        const intent = doc.data();
        if (intent.status !== "sending") {
          if (!allEligibleIdentityIds.has(intent.recipientId)) {
            await suppressUnclaimedIntent({ ref: doc.ref, reason: "recipient_no_longer_eligible" });
          }
          return;
        }
        if (Date.parse(intent.sendLeaseExpiresAt || "") > timeNow()) return;
        await db.runTransaction(async (transaction) => {
          const fresh = await transaction.get(doc.ref);
          if (!fresh.exists || fresh.data().status !== "sending" || Date.parse(fresh.data().sendLeaseExpiresAt || "") > timeNow()) return;
          transaction.set(doc.ref, { status: "unknown", failureClassification: "interrupted_after_dispatch_claim",
            reviewReason: "The prior process stopped after the provider call may have begun.", updatedAt: timestamp() }, { merge: true });
        });
      });
    }

    const finalizeIntent = ({ ref, claimToken, patch }) =>
      finalizeSchedulingEmail({ db, ref, claimToken, patch, timestamp });

    const freshVolunteerCandidate = async (candidate) => {
      const prepared = await prepareVolunteerRows({ churchId, formId,
        rows: [{ member: candidate.member }], purpose,
        scopeData: null });
      const fresh = prepared.get(candidate.member.memberId);
      if (!fresh?.recipient || fresh.recipient.revokedAt || fresh.recipient.respondedAt || !fresh.publicUrl || !fresh.member) {
        return { eligible: false, reason: "recipient_no_longer_eligible" };
      }
      const response = await resolveSubmission({ recipient: fresh.recipient, churchId, formId, memberId: fresh.member.memberId });
      if (response.metadataNeedsReview) return { eligible: false, reason: "response_metadata_needs_review" };
      if (response.responded) return { eligible: false, reason: "volunteer_responded" };
      if (purpose === "availability_follow_up") {
        const contact = await getAcceptedInitialContact({ churchId, cycleId: cycle.cycleId, formId,
          recipientId: fresh.recipient.recipientId });
        const acceptedAt = Date.parse(contact.acceptedAt || "");
        const interval = Math.max(1, Number(cycle.effectiveConfiguration?.followUpAfterDays || 3)) * 24 * 60 * 60 * 1000;
        if (contact.status !== "accepted" || !Number.isFinite(acceptedAt)) {
          return { eligible: false, reason: contact.status === "uncertain"
            ? "initial_notification_uncertain" : "initial_notification_not_accepted" };
        }
        const followUpAt = acceptedAt + interval;
        const deadlineAt = Date.parse(cycle.deadlines?.availabilityResponse?.dueAt || "");
        if (!Number.isFinite(deadlineAt) || followUpAt >= deadlineAt) return { eligible: false, reason: "initial_notification_too_late" };
        if (timeNow() < followUpAt) return { eligible: false, reason: "follow_up_interval_not_elapsed" };
      }
      const address = await getEmailAddress({ member: fresh.member, category: "availabilityRequests" });
      if (!address.eligible) return { eligible: false, reason: address.reason };
      return { eligible: true, member: fresh.member, recipient: fresh.recipient, publicUrl: fresh.publicUrl,
        email: address.email };
    };

    const freshLeaderCandidate = async (candidate) => {
      const membership = await getMembershipForUser(candidate.userId, churchId);
      if (!membership || membership.status !== "active" ||
          (membership.role !== "admin" && membership.permissions?.teamScopes?.[teamId] !== "edit")) {
        return { eligible: false, reason: "leader_no_longer_authorized" };
      }
      const address = await getEmailAddress({ userId: candidate.userId, membership, category: "scheduleResponses" });
      if (!address.eligible) return { eligible: false, reason: address.reason };
      return { eligible: true, email: address.email, volunteersRequested: counts.volunteersRequested,
        responsesReceived: counts.responsesReceived, responsesOutstanding: counts.responsesOutstanding };
    };

    const deliverOne = async ({ ref, candidate, recipientId, identity }) => {
      const freshAuthorization = await currentAuthorization();
      if (!freshAuthorization.eligible) return { blocked: freshAuthorization.reason };
      const freshCandidate = purpose === "leader_summary"
        ? await freshLeaderCandidate(candidate)
        : await freshVolunteerCandidate(candidate);
      if (!freshCandidate.eligible) {
        await suppressUnclaimedIntent({ ref, reason: freshCandidate.reason });
        return { suppressed: true };
      }
      const destinationFingerprint = hashValue(freshCandidate.email);
      const claimToken = crypto.randomUUID();
      const claimed = await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists) return { terminal: "missing" };
        const current = snapshot.data();
        if (current.status === "sent") return { terminal: "sent" };
        if (["unknown", "review_required"].includes(current.status)) return { terminal: "review" };
        if (["failed", "suppressed"].includes(current.status)) return { terminal: current.status };
        if (current.status === "sending") {
          if (Date.parse(current.sendLeaseExpiresAt || "") > timeNow()) return { terminal: "in_progress" };
          transaction.set(ref, { status: "unknown", failureClassification: "interrupted_after_dispatch_claim",
            reviewReason: "The prior process stopped after the provider call may have begun.", updatedAt: timestamp() }, { merge: true });
          return { terminal: "review" };
        }
        if (current.status === "retryable_failure" && Date.parse(current.nextAttemptAt || "") > timeNow()) {
          return { terminal: "retry_later", nextAttemptAt: current.nextAttemptAt };
        }
        if (current.status === "retryable_failure" && Date.parse(current.safeToRetryUntil || "") <= timeNow()) {
          transaction.set(ref, { status: "review_required", reviewReason: "The provider idempotency window expired before a safe retry.", updatedAt: timestamp() }, { merge: true });
          return { terminal: "review" };
        }
        if (!(current.status === "ready" || current.status === "retryable_failure") || Number(current.attemptCount || 0) >= 3) {
          transaction.set(ref, { status: "review_required", reviewReason: "The email intent exceeded its safe retry limit.", updatedAt: timestamp() }, { merge: true });
          return { terminal: "review" };
        }
        if (current.destinationFingerprint && current.destinationFingerprint !== destinationFingerprint) {
          transaction.set(ref, { status: "review_required", reviewReason: "The recipient address changed after this email was queued.", updatedAt: timestamp() }, { merge: true });
          return { terminal: "review" };
        }
        const sentAt = timestamp();
        transaction.set(ref, {
          status: "sending",
          claimToken,
          destinationFingerprint,
          firstAttemptAt: current.firstAttemptAt || sentAt,
          attemptCount: Number(current.attemptCount || 0) + 1,
          sendStartedAt: sentAt,
          sendLeaseExpiresAt: new Date(timeNow() + 5 * 60 * 1000).toISOString(),
          lastProcessorRunId: runId,
          updatedAt: sentAt,
        }, { merge: true });
        return { claimed: true };
      });
      if (claimed.terminal) return claimed;
      const finalAuthorization = await currentAuthorization();
      if (!finalAuthorization.eligible) {
        await db.runTransaction(async (transaction) => {
          const snapshot = await transaction.get(ref);
          if (snapshot.exists && snapshot.data().status === "sending" && snapshot.data().claimToken === claimToken) {
            transaction.set(ref, { status: "ready", claimToken: null, sendLeaseExpiresAt: null,
              destinationFingerprint: null, attemptCount: Math.max(0, Number(snapshot.data().attemptCount || 1) - 1),
              updatedAt: timestamp() }, { merge: true });
          }
        });
        return { blocked: finalAuthorization.reason };
      }
      const finalCandidate = purpose === "leader_summary"
        ? await freshLeaderCandidate(candidate)
        : await freshVolunteerCandidate(candidate);
      if (!finalCandidate.eligible) {
        await finalizeIntent({ ref, claimToken, patch: { status: "suppressed", suppressionReason: finalCandidate.reason,
          failureClassification: null } });
        return { suppressed: true };
      }
      if (finalCandidate.email !== freshCandidate.email) {
        await finalizeIntent({ ref, claimToken, patch: { status: "review_required",
          reviewReason: "The recipient address changed before dispatch; review the current contact before sending.",
          failureClassification: "destination_changed" } });
        return { terminal: "review" };
      }
      const message = await makeEmail(candidate, finalCandidate, finalCandidate);
      const subject = purpose === "availability_request"
        ? `${periodLabel} availability — ${teamName}`
        : purpose === "availability_follow_up"
          ? `Reminder: ${periodLabel} availability — ${teamName}`
          : `${periodLabel} availability update — ${teamName}`;
      try {
        const providerResponse = await sendEmail({
          to: finalCandidate.email,
          subject,
          textBody: message.text,
          htmlBody: message.html,
          tags: { category: purpose, source: "scheduling_automation" },
          idempotencyKey: identity.providerIdempotencyKey,
          requireProviderAcceptance: true,
          timeoutMs: 25_000,
        });
        const providerMessageId = String(providerResponse?.id || "").trim();
        if (!providerMessageId) {
          await finalizeIntent({ ref, claimToken, patch: { status: "unknown", failureClassification: "missing_provider_receipt",
            reviewReason: "The provider response did not include an acceptance receipt." } });
          return { terminal: "review" };
        }
        const acceptedAt = timestamp();
        await finalizeIntent({ ref, claimToken, patch: { status: "sent", providerMessageId,
          providerAcceptedAt: acceptedAt, sentAt: acceptedAt, failureClassification: null, reviewReason: null } });
        return { terminal: "sent" };
      } catch (error) {
        const statusCode = Number(error?.statusCode || error?.status || error?.response?.status || 0);
        if (statusCode === 429) {
          const retryAt = new Date(timeNow() + 60_000).toISOString();
          const currentIntent = await ref.get();
          const firstAttemptAt = currentIntent.exists ? currentIntent.data().firstAttemptAt : timestamp();
          const safeToRetryUntil = new Date(Date.parse(firstAttemptAt || timestamp()) + 23 * 60 * 60 * 1000).toISOString();
          await finalizeIntent({ ref, claimToken, patch: { status: "retryable_failure", nextAttemptAt: retryAt,
            safeToRetryUntil, failureClassification: "provider_rejected_retryable",
            lastError: "Email provider asked the sender to retry later." } });
          return { terminal: "retry_later", nextAttemptAt: retryAt };
        }
        const definiteRejection = statusCode >= 400 && statusCode < 500 && statusCode !== 409;
        await finalizeIntent({ ref, claimToken, patch: {
          status: definiteRejection ? "failed" : "unknown",
          failureClassification: definiteRejection ? "provider_rejected" : "provider_outcome_uncertain",
          reviewReason: definiteRejection ? null : "The provider outcome could not be confirmed; automatic resend is held.",
          lastError: definiteRejection ? "The email provider rejected the request." : "Email outcome could not be confirmed.",
        } });
        return { terminal: definiteRejection ? "failed" : "review" };
      }
    };

    const batch = intentRefs.slice(0, EMAIL_DISPATCH_BATCH_SIZE);
    const outcomes = await mapWithConcurrency(batch, EMAIL_DISPATCH_CONCURRENCY, deliverOne);
    const blockedOutcome = outcomes.find((outcome) => outcome?.blocked);
    let earliestRetry;
    const counterByStatus = { sent: "acceptedCount", failed: "failedCount", suppressed: "suppressedCount",
      retryable_failure: "retryableFailureCount", unknown: "uncertainCount", review_required: "uncertainCount",
      ready: "pendingCount", sending: "pendingCount" };
    for await (const page of purposePages({ db, churchId, cycleId: cycle.cycleId, formId, purpose })) {
      for (const doc of page) {
        const row = doc.data();
        counts.intentCount += 1;
        counts[counterByStatus[row.status]] += 1;
        if (["ready", "sending", "retryable_failure"].includes(row.status)) {
          const retry = row.nextAttemptAt || row.sendLeaseExpiresAt;
          if (retry && (!earliestRetry || retry < earliestRetry)) earliestRetry = retry;
        }
      }
    }
    if (blockedOutcome) return { blocked: true, completed: false, reason: blockedOutcome.blocked, ...counts };
    if (counts.pendingCount || counts.retryableFailureCount) {
      const retryAt = earliestRetry || new Date(timeNow() + 30_000).toISOString();
      return { completed: false, retryAt, ...counts, lifecycle: `${purpose}_pending` };
    }
    if (deferUntil && deferUntil > timeNow()) {
      return { completed: false, retryAt: new Date(deferUntil).toISOString(), ...counts,
        lifecycle: "waiting_for_initial_acceptance_interval" };
    }
    if (initialUncertain > 0 || counts.uncertainCount > 0 || responseMetadataReview > 0) {
      return { reviewRequired: true, completed: false, ...counts,
        reason: initialUncertain > 0
          ? "An initial email outcome is uncertain, so no reminder was sent to that volunteer."
          : responseMetadataReview > 0
            ? "A response record needs review before the notification can be completed."
            : "At least one email outcome is uncertain and needs review." };
    }
    if (purpose === "leader_summary" && emailCandidates.length === 0) {
      return { skipped: true, completed: true, lifecycle: "no_eligible_leaders",
        reason: "No active team leaders have an eligible email preference and contact.", ...counts };
    }
    if (purpose === "availability_follow_up" && emailCandidates.length === 0) {
      return { skipped: true, completed: true, lifecycle: "no_eligible_nonresponders",
        reason: counts.lateInitialNotificationSkippedCount > 0
          ? "The initial notification was accepted too late to allow the full follow-up interval before the response deadline."
          : "No eligible nonresponders have an accepted initial email and eligible contact.", ...counts };
    }
    return { completed: true, lifecycle: `${purpose}_complete`, ...counts };
  };

  return { deliver, preview, getAcceptedInitialContact };
};
