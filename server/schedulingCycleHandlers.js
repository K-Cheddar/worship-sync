import { serializeAuthError } from "./authErrorResponse.js";
import { calendarDateInTimeZone } from "../shared/teamScheduleOccurrences.ts";
import { canAuthorizeHistoricalEmail, evaluateAvailabilityRequestTiming } from "../shared/schedulingAutomationPolicy.ts";
import {
  DEFAULT_SCHEDULING_AUTOMATION_SETTINGS,
  normalizePublishedScheduleNotificationChannel,
  publishedScheduleNotificationChannelIncludes,
  SchedulingCycleValidationError,
  normalizeSchedulingAutomationSettings,
  planSchedulingCycle,
  resolveAssignmentNotificationChannel,
  resolveAvailabilityNotificationChannel,
  resolveEffectiveSchedulingSettings,
  schedulingActionIdFor,
  schedulingCycleIdFor,
  schedulingSettingsIdFor,
} from "./schedulingCycles.js";

const memorySchedulingQueues = new Map();

const withMemorySchedulingLock = async (churchId, operation) => {
  const key = String(churchId || "");
  const previous = memorySchedulingQueues.get(key) || Promise.resolve();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const current = previous.then(() => gate);
  memorySchedulingQueues.set(key, current);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (memorySchedulingQueues.get(key) === current) memorySchedulingQueues.delete(key);
  }
};

const actorUid = (actor) => String(actor?.user?.uid || actor?.uid || "").trim() || null;
const revisionNumber = (value, label = "Settings revision") => {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) {
    throw new SchedulingCycleValidationError(`${label} is invalid. Reload settings and try again.`);
  }
  return number;
};

export const createSchedulingCycleHandlers = ({
  COLLECTIONS,
  assertCsrf,
  addSecurityEvent = async () => {},
  getDoc,
  httpError,
  nowIso,
  requireAdminSession,
  requireTeamsEditForTeamSession,
  requireFirestore,
  setDoc,
  getSmsDeliveryReadiness = async () => ({
    smsMessagingReady: false,
    smsMessagingReadinessMessage: "Church SMS messaging is not configured and ready.",
    smsServerGateEnabled: false,
    smsServerGateReadinessMessage: "The automatic SMS server gate is off.",
  }),
}) => {
  const defaultsId = (churchId) => schedulingSettingsIdFor({ churchId });
  const overrideId = (churchId, teamId) => schedulingSettingsIdFor({ churchId, teamId });
  const cycleId = (churchId, teamId, periodId) => schedulingCycleIdFor({ churchId, teamId, periodId });

  const readChurch = async (churchId) => {
    const church = await getDoc(COLLECTIONS.churches, churchId);
    if (!church) throw httpError(404, "Church not found.");
    return church;
  };

  const readTeam = async (churchId, teamId) => {
    const team = await getDoc(COLLECTIONS.teams, teamId);
    if (!team || team.churchId !== churchId || team.archivedAt) {
      throw httpError(404, "Team not found.");
    }
    return team;
  };

  const authorizeScope = async (req, churchId, teamId = "") => {
    if (!churchId) throw httpError(400, "Church is required.");
    const actor = teamId
      ? await requireTeamsEditForTeamSession(req, churchId, teamId)
      : await requireAdminSession(req, churchId);
    const [church, team] = await Promise.all([
      readChurch(churchId),
      teamId ? readTeam(churchId, teamId) : Promise.resolve(null),
    ]);
    return { actor, church, team };
  };

  const readSettings = async (churchId, teamId) => {
    const [rawDefaults, rawOverride] = await Promise.all([
      getDoc(COLLECTIONS.teamSchedulingAutomationSettings, defaultsId(churchId)),
      teamId ? getDoc(COLLECTIONS.teamSchedulingAutomationSettings, overrideId(churchId, teamId)) : null,
    ]);
    const defaults = rawDefaults || {
      settingsId: defaultsId(churchId),
      churchId,
      scopeType: "church_defaults",
      settings: DEFAULT_SCHEDULING_AUTOMATION_SETTINGS,
      availabilityAutomationEnabled: false,
      availabilityFormCreationEnabled: false,
      availabilityAutomationActivatedAt: null,
      availabilityAutomationDisabledAt: null,
      availabilityFormCreationActivatedAt: null,
      availabilityFormCreationDisabledAt: null,
      availabilityEmailDeliveryEnabled: false,
      availabilityEmailDeliveryActivatedAt: null,
      availabilityEmailDeliveryDisabledAt: null,
      availabilitySmsDeliveryEnabled: false,
      automaticPublishedScheduleNotificationsEnabled: false,
      automaticPublishedScheduleNotificationsActivatedAt: null,
      automaticPublishedScheduleNotificationsDisabledAt: null,
      publishedScheduleNotificationChannel: "off",
      publishedScheduleNotificationChannelRevision: 0,
      availabilityRequestNotificationChannel: "off",
      availabilityFollowUpNotificationChannel: "off",
      availabilityRequestNotificationChannelRevision: 0,
      availabilityFollowUpNotificationChannelRevision: 0,
      automaticSmsDeliveryEnabled: false,
      automaticSmsDeliveryActivatedAt: null,
      automaticSmsDeliveryDisabledAt: null,
      automaticSmsDeliveryAuthorizedBy: null,
      automaticSmsDeliveryAuthorizedAt: null,
      automaticSmsDeliveryAuthorizationRevision: 0,
      automaticAssignmentConfirmationFollowUpsEnabled: false,
      automaticAssignmentConfirmationFollowUpsActivatedAt: null,
      automaticAssignmentConfirmationFollowUpsDisabledAt: null,
      assignmentConfirmationFollowUpNotificationChannel: "off",
      assignmentConfirmationFollowUpNotificationChannelRevision: 0,
      automaticUpcomingServiceRemindersEnabled: false,
      automaticUpcomingServiceRemindersActivatedAt: null,
      automaticUpcomingServiceRemindersDisabledAt: null,
      upcomingServiceReminderNotificationChannel: "off",
      upcomingServiceReminderNotificationChannelRevision: 0,
      automaticDraftPreparationEnabled: false,
      automaticDraftPreparationActivatedAt: null,
      automaticDraftPreparationDisabledAt: null,
      notificationDeliveryEnabled: false,
      notificationDeliveryActivatedAt: null,
      notificationDeliveryDisabledAt: null,
      revision: 0,
      createdAt: null,
      updatedAt: null,
    };
    const override = teamId ? rawOverride || {
      settingsId: overrideId(churchId, teamId),
      churchId,
      teamId,
      scopeType: "team_override",
      mode: "inherit",
      revision: 0,
      settings: null,
      automaticDraftPreparationMode: "inherit",
      automaticPublishedScheduleNotificationsMode: "inherit",
      publishedScheduleNotificationChannelMode: "inherit",
      publishedScheduleNotificationChannel: null,
      availabilityRequestNotificationChannelMode: "inherit",
      availabilityRequestNotificationChannel: null,
      availabilityFollowUpNotificationChannelMode: "inherit",
      availabilityFollowUpNotificationChannel: null,
      automaticAssignmentConfirmationFollowUpsMode: "inherit",
      automaticAssignmentConfirmationFollowUpAfterDays: null,
      assignmentConfirmationFollowUpNotificationChannelMode: "inherit",
      assignmentConfirmationFollowUpNotificationChannel: null,
      assignmentConfirmationFollowUpNotificationChannelRevision: 0,
      automaticUpcomingServiceRemindersMode: "inherit",
      automaticUpcomingServiceReminderAfterDays: null,
      upcomingServiceReminderNotificationChannelMode: "inherit",
      upcomingServiceReminderNotificationChannel: null,
      upcomingServiceReminderNotificationChannelRevision: 0,
      automaticUpcomingServiceRemindersActivatedAt: null,
      automaticUpcomingServiceRemindersDisabledAt: null,
      createdAt: null,
      updatedAt: null,
    } : null;
    for (const [purpose, field] of [
      ["availability_request", "availabilityRequestNotificationChannel"],
      ["availability_follow_up", "availabilityFollowUpNotificationChannel"],
    ]) {
      if (!Object.hasOwn(defaults, field)) {
        defaults[field] = resolveAvailabilityNotificationChannel({ defaults, purpose });
      }
    }
    const effective = resolveEffectiveSchedulingSettings({ defaults, override });
    const availabilityNotificationChannels = {
      availabilityRequest: resolveAvailabilityNotificationChannel({ defaults, override, purpose: "availability_request" }),
      availabilityFollowUp: resolveAvailabilityNotificationChannel({ defaults, override, purpose: "availability_follow_up" }),
    };
    const assignmentNotificationChannels = {
      assignmentConfirmationFollowUp: resolveAssignmentNotificationChannel({ defaults, override,
        purpose: "assignment_confirmation_follow_up" }),
      upcomingServiceReminder: resolveAssignmentNotificationChannel({ defaults, override,
        purpose: "upcoming_service_reminder" }),
    };
    return { defaults, override, effective, availabilityNotificationChannels, assignmentNotificationChannels };
  };

  const sendError = (res, error, fallback) => res
    .status(error?.statusCode || 500)
    .json(serializeAuthError(error, { errorMessage: error?.message || fallback }));

  const recordSettingsAudit = async ({ actor, churchId, teamId, revision, type = "", details = {} }) => {
    try {
      await addSecurityEvent({
        type: type || (teamId ? "team_scheduling_override_updated" : "church_scheduling_defaults_updated"),
        churchId,
        userId: actorUid(actor),
        details: { teamId: teamId || null, revision, ...details },
      });
    } catch (error) {
      console.error("Could not record scheduling settings audit event.", error);
    }
  };

  const saveRevisionedSettings = async ({ collection, id, churchId, teamId, expectedRevision, buildNext }) => {
    const db = requireFirestore();
    const currentTime = nowIso();
    if (db) {
      const ref = db.collection(collection).doc(id);
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const current = snapshot.exists ? snapshot.data() : null;
        const actualRevision = Number(current?.revision || 0);
        if (actualRevision !== expectedRevision) {
          throw httpError(409, "Scheduling settings changed in another session. Reload them before saving.");
        }
        const next = buildNext(current, actualRevision + 1, currentTime);
        for (const field of ["publishedScheduleNotificationChannel", "publishedScheduleNotificationChannelRevision",
          "publishedScheduleNotificationChannelUpdatedAt", "automaticSmsDeliveryEnabled",
          "automaticSmsDeliveryActivatedAt", "automaticSmsDeliveryDisabledAt",
          "automaticSmsDeliveryAuthorizedBy", "automaticSmsDeliveryAuthorizedAt", "automaticSmsDeliveryAuthorizationRevision"]) {
          if (!Object.hasOwn(next, field) && Object.hasOwn(current || {}, field)) next[field] = current[field];
        }
        for (const field of ["availabilityRequestNotificationChannel", "availabilityFollowUpNotificationChannel",
          "availabilityRequestNotificationChannelRevision", "availabilityFollowUpNotificationChannelRevision",
          "availabilityRequestNotificationChannelUpdatedAt", "availabilityFollowUpNotificationChannelUpdatedAt"]) {
          if (!Object.hasOwn(next, field) && Object.hasOwn(current || {}, field)) next[field] = current[field];
        }
        for (const field of ["assignmentConfirmationFollowUpNotificationChannel", "assignmentConfirmationFollowUpNotificationChannelRevision",
          "assignmentConfirmationFollowUpNotificationChannelUpdatedAt", "upcomingServiceReminderNotificationChannel",
          "upcomingServiceReminderNotificationChannelRevision", "upcomingServiceReminderNotificationChannelUpdatedAt"]) {
          if (!Object.hasOwn(next, field) && Object.hasOwn(current || {}, field)) next[field] = current[field];
        }
        transaction.set(ref, next, { merge: false });
        return next;
      });
    }
    return withMemorySchedulingLock(churchId, async () => {
      const current = await getDoc(collection, id);
      const actualRevision = Number(current?.revision || 0);
      if (actualRevision !== expectedRevision) {
        throw httpError(409, "Scheduling settings changed in another session. Reload them before saving.");
      }
      const next = buildNext(current, actualRevision + 1, currentTime);
      for (const field of ["publishedScheduleNotificationChannel", "publishedScheduleNotificationChannelRevision",
        "publishedScheduleNotificationChannelUpdatedAt", "automaticSmsDeliveryEnabled",
        "automaticSmsDeliveryActivatedAt", "automaticSmsDeliveryDisabledAt",
        "automaticSmsDeliveryAuthorizedBy", "automaticSmsDeliveryAuthorizedAt", "automaticSmsDeliveryAuthorizationRevision"]) {
        if (!Object.hasOwn(next, field) && Object.hasOwn(current || {}, field)) next[field] = current[field];
      }
      for (const field of ["availabilityRequestNotificationChannel", "availabilityFollowUpNotificationChannel",
        "availabilityRequestNotificationChannelRevision", "availabilityFollowUpNotificationChannelRevision",
        "availabilityRequestNotificationChannelUpdatedAt", "availabilityFollowUpNotificationChannelUpdatedAt"]) {
        if (!Object.hasOwn(next, field) && Object.hasOwn(current || {}, field)) next[field] = current[field];
      }
      for (const field of ["assignmentConfirmationFollowUpNotificationChannel", "assignmentConfirmationFollowUpNotificationChannelRevision",
        "assignmentConfirmationFollowUpNotificationChannelUpdatedAt", "upcomingServiceReminderNotificationChannel",
        "upcomingServiceReminderNotificationChannelRevision", "upcomingServiceReminderNotificationChannelUpdatedAt"]) {
        if (!Object.hasOwn(next, field) && Object.hasOwn(current || {}, field)) next[field] = current[field];
      }
      await setDoc(collection, id, next, { merge: false });
      return next;
    });
  };

  const getSchedulingAutomation = async (req, res) => {
    try {
      const churchId = String(req.params.churchId || "").trim();
      const teamId = String(req.query?.teamId || "").trim();
      const { church, team } = await authorizeScope(req, churchId, teamId);
      const { defaults, override, effective, availabilityNotificationChannels, assignmentNotificationChannels } = await readSettings(churchId, teamId);
      const smsDeliveryReadiness = await getSmsDeliveryReadiness(churchId);
      const periodId = String(req.query?.period || "").trim();
      const savedCycle = teamId && /^\d{4}-(0[1-9]|1[0-2])$/.test(periodId)
        ? await getDoc(COLLECTIONS.teamSchedulingCycles, cycleId(churchId, teamId, periodId))
        : null;
      const savedActions = savedCycle?.plannedActionIds?.length
        ? (await Promise.all(savedCycle.plannedActionIds.map((id) => getDoc(COLLECTIONS.teamSchedulingActions, id)))).filter(Boolean)
        : [];
      const includeActivity = String(req.query?.includeActivity || "true") !== "false";
      const db = includeActivity ? requireFirestore?.() : null;
      const summaryNow = Date.parse(nowIso());
      const summaryStart = new Date(summaryNow - 30 * 24 * 60 * 60 * 1000).toISOString();
      const summaryEnd = new Date(summaryNow + 30 * 24 * 60 * 60 * 1000).toISOString();
      let reminderRows = [];
      let reminderSummaryTruncated = false;
      if (db) {
        let reminderQuery = db.collection(COLLECTIONS.teamSchedulingActions)
          .where("churchId", "==", churchId)
          .where("actionType", "==", "upcoming_service_reminder")
          .where("dueAt", ">=", summaryStart)
          .where("dueAt", "<=", summaryEnd)
          .orderBy("dueAt", "asc");
        if (teamId) reminderQuery = reminderQuery.where("teamId", "==", teamId);
        const reminderSnapshot = await reminderQuery.limit(501).get();
        reminderRows = reminderSnapshot.docs.slice(0, 500).map((doc) => doc.data());
        reminderSummaryTruncated = reminderSnapshot.size > 500;
      }
      const queuedRows = reminderRows.filter((row) => row.enabled === true &&
        ["pending", "retryable_failure", "claimed"].includes(row.state));
      const sumAssignments = (rows, field = "authorizedCellKeys") => rows.reduce((sum, row) =>
        sum + (field === "authorizedCellKeys" ? (Array.isArray(row.authorizedCellKeys) ? row.authorizedCellKeys.length : 0)
          : Number(row.result?.[field] || 0)), 0);
      const completedRows = reminderRows.filter((row) => row.state === "completed");
      const skippedRows = reminderRows.filter((row) => row.state === "skipped");
      const retryableRows = reminderRows.filter((row) => row.state === "retryable_failure");
      const uncertainRows = reminderRows.filter((row) => row.state === "review_required" || Number(row.result?.uncertainCount || 0) > 0);
      const reasonCounts = new Map();
      for (const row of reminderRows) {
        const reason = String(row.result?.reason || row.lastError || "").trim();
        if (reason) reasonCounts.set(reason, (reasonCounts.get(reason) || 0) + 1);
      }
      const upcomingServiceReminderSummary = {
        windowDays: 30,
        truncated: reminderSummaryTruncated,
        nextDueAt: queuedRows.map((row) => row.dueAt).filter((value) => Number.isFinite(Date.parse(value || "")))
          .sort((left, right) => Date.parse(left) - Date.parse(right))[0] || null,
        queuedMessageCount: queuedRows.length,
        queuedRecipientCount: queuedRows.length,
        queuedAssignmentCount: sumAssignments(queuedRows),
        providerAcceptedMessageCount: completedRows.reduce((sum, row) => sum + Number(row.result?.messageCount || 0), 0),
        providerAcceptedAssignmentCount: sumAssignments(completedRows, "acceptedAssignmentCount"),
        suppressedMessageCount: skippedRows.length,
        suppressedAssignmentCount: skippedRows.reduce((sum, row) => sum +
          Number(row.result?.suppressedAssignmentCount || row.authorizedCellKeys?.length || 0), 0),
        retryableMessageCount: retryableRows.length,
        uncertainMessageCount: uncertainRows.length,
        commonReasons: [...reasonCounts].map(([reason, count]) => ({ reason, count }))
          .sort((left, right) => right.count - left.count).slice(0, 3),
      };
      return res.json({
        success: true,
        churchId,
        team: team ? { teamId: team.teamId, name: team.name } : null,
        serviceTimeZone: church.serviceTimeZone || null,
        defaults,
        override,
        effective,
        availabilityNotificationChannels,
        assignmentNotificationChannels,
        ...smsDeliveryReadiness,
        savedCycle,
        savedActions,
        ...(includeActivity ? { upcomingServiceReminderSummary } : {}),
      });
    } catch (error) {
      return sendError(res, error, "Could not load scheduling settings.");
    }
  };

  const getSchedulingCycle = async (req, res) => {
    try {
      const churchId = String(req.params.churchId || "").trim();
      const teamId = String(req.params.teamId || "").trim();
      const periodId = String(req.params.periodId || "").trim();
      await authorizeScope(req, churchId, teamId);
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodId)) {
        throw httpError(400, "Choose a valid monthly schedule period.");
      }
      const savedCycle = await getDoc(COLLECTIONS.teamSchedulingCycles, cycleId(churchId, teamId, periodId));
      const savedActions = savedCycle?.plannedActionIds?.length
        ? (await Promise.all(savedCycle.plannedActionIds.map((id) => getDoc(COLLECTIONS.teamSchedulingActions, id)))).filter(Boolean)
        : [];
      return res.json({ success: true, savedCycle, savedActions });
    } catch (error) {
      return sendError(res, error, "Could not load this scheduling cycle.");
    }
  };

  const previewSchedulingCycle = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = String(req.params.churchId || "").trim();
      const teamId = String(req.body?.teamId || "").trim();
      const periodId = String(req.body?.periodId || "").trim();
      const { actor, church } = await authorizeScope(req, churchId, teamId);
      const { defaults, override, effective: savedEffective } = await readSettings(churchId, teamId);
      let effective = savedEffective;
      if (req.body?.draftDefaults !== undefined || req.body?.draftOverride !== undefined) {
        const nextDefaults = req.body?.draftDefaults !== undefined
          ? { ...defaults, settings: normalizeSchedulingAutomationSettings(req.body.draftDefaults) }
          : defaults;
        const draftOverride = req.body?.draftOverride !== undefined
          ? req.body.draftOverride
          : override;
        if (!draftOverride || !["inherit", "customize", "disabled"].includes(draftOverride.mode)) {
          throw httpError(400, "Choose a valid team scheduling setting.");
        }
        effective = resolveEffectiveSchedulingSettings({ defaults: nextDefaults, override: draftOverride });
      }
      const planned = planSchedulingCycle({
        churchId,
        teamId,
        periodId,
        serviceTimeZone: church.serviceTimeZone,
        effective,
        createdAt: nowIso(),
        createdBy: actorUid(actor),
      });
      const existing = await getDoc(COLLECTIONS.teamSchedulingCycles, planned.cycle.cycleId);
      const requestAction = planned.actions.find((action) => action.actionType === "availability_request");
      const requestTiming = requestAction ? evaluateAvailabilityRequestTiming({
        dueAt: requestAction.dueAt,
        responseExpiresAt: planned.cycle.deadlines.availabilityResponse?.dueAt,
        responseDeadlineLocalDate: planned.cycle.deadlines.availabilityResponse?.localDate,
        serviceTimeZone: church.serviceTimeZone || "UTC",
        activationAt: defaults.availabilityAutomationActivatedAt,
        now: new Date(),
      }) : null;
      return res.json({
        success: true,
        preview: { cycle: planned.cycle, actions: planned.actions, requestTiming },
        savedCycle: existing,
        isUnsavedPreview: req.body?.draftDefaults !== undefined || req.body?.draftOverride !== undefined,
      });
    } catch (error) {
      return sendError(res, error, "Could not preview this scheduling cycle.");
    }
  };

  const saveChurchSchedulingDefaults = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = String(req.params.churchId || "").trim();
      const actor = await requireAdminSession(req, churchId);
      await readChurch(churchId);
      const settings = normalizeSchedulingAutomationSettings(req.body?.settings);
      const requestChannel = req.body?.availabilityRequestNotificationChannel;
      const followUpChannel = req.body?.availabilityFollowUpNotificationChannel;
      const confirmationChannel = req.body?.assignmentConfirmationFollowUpNotificationChannel;
      const reminderChannel = req.body?.upcomingServiceReminderNotificationChannel;
      for (const [channel, label] of [[requestChannel, "Initial availability requests"],
        [followUpChannel, "Availability follow-ups"],
        [confirmationChannel, "Assignment confirmation follow-ups"],
        [reminderChannel, "Upcoming service reminders"]]) {
        if (channel !== undefined && !["off", "email", "sms", "both"].includes(channel)) {
          throw httpError(400, `${label} must use Off, Email, SMS, or Both.`);
        }
      }
      const expectedRevision = revisionNumber(req.body?.revision);
      const id = defaultsId(churchId);
      const saved = await saveRevisionedSettings({
        collection: COLLECTIONS.teamSchedulingAutomationSettings,
        id,
        churchId,
        expectedRevision,
        buildNext: (current, revision, timestamp) => {
          const reminderTimingChanged = !current ||
            Number(current.settings?.upcomingServiceReminderAfterDays ?? 7) !== settings.upcomingServiceReminderAfterDays ||
            String(current.settings?.localExecutionTime || "09:00") !== settings.localExecutionTime;
          const nextRequestChannel = requestChannel ?? current?.availabilityRequestNotificationChannel ??
            (current?.availabilityEmailDeliveryEnabled === true ? "email" : "off");
          const nextFollowUpChannel = followUpChannel ?? current?.availabilityFollowUpNotificationChannel ??
            (current?.availabilityEmailDeliveryEnabled === true ? "email" : "off");
          const nextConfirmationChannel = confirmationChannel ?? current?.assignmentConfirmationFollowUpNotificationChannel ??
            (current?.automaticAssignmentConfirmationFollowUpsEnabled === true ? "email" : "off");
          const nextReminderChannel = reminderChannel ?? current?.upcomingServiceReminderNotificationChannel ??
            (current?.automaticUpcomingServiceRemindersEnabled === true ? "email" : "off");
          return ({
          ...(current?.createdAt ? { createdAt: current.createdAt } : { createdAt: timestamp }),
          settingsId: id,
          churchId,
          teamId: null,
          scopeType: "church_defaults",
          settings,
          availabilityAutomationEnabled: current?.availabilityAutomationEnabled === true,
          availabilityFormCreationEnabled: current?.availabilityFormCreationEnabled === true,
          availabilityFormCreationActivatedAt: current?.availabilityFormCreationActivatedAt || null,
          availabilityFormCreationDisabledAt: current?.availabilityFormCreationDisabledAt || null,
          availabilityAutomationActivatedAt: current?.availabilityAutomationActivatedAt || null,
          availabilityAutomationDisabledAt: current?.availabilityAutomationDisabledAt || null,
          availabilityEmailDeliveryEnabled: current?.availabilityEmailDeliveryEnabled === true,
          availabilityEmailDeliveryActivatedAt: current?.availabilityEmailDeliveryActivatedAt || null,
          availabilityEmailDeliveryDisabledAt: current?.availabilityEmailDeliveryDisabledAt || null,
          availabilityRequestNotificationChannel: nextRequestChannel,
          availabilityFollowUpNotificationChannel: nextFollowUpChannel,
          availabilityRequestNotificationChannelRevision: Number(current?.availabilityRequestNotificationChannelRevision || 0) +
            (nextRequestChannel === resolveAvailabilityNotificationChannel({ defaults: current, purpose: "availability_request" }) ? 0 : 1),
          availabilityFollowUpNotificationChannelRevision: Number(current?.availabilityFollowUpNotificationChannelRevision || 0) +
            (nextFollowUpChannel === resolveAvailabilityNotificationChannel({ defaults: current, purpose: "availability_follow_up" }) ? 0 : 1),
          availabilityRequestNotificationChannelUpdatedAt: nextRequestChannel === resolveAvailabilityNotificationChannel({ defaults: current, purpose: "availability_request" })
            ? current?.availabilityRequestNotificationChannelUpdatedAt || timestamp : timestamp,
          availabilityFollowUpNotificationChannelUpdatedAt: nextFollowUpChannel === resolveAvailabilityNotificationChannel({ defaults: current, purpose: "availability_follow_up" })
            ? current?.availabilityFollowUpNotificationChannelUpdatedAt || timestamp : timestamp,
          assignmentConfirmationFollowUpNotificationChannel: nextConfirmationChannel,
          assignmentConfirmationFollowUpNotificationChannelRevision: Number(current?.assignmentConfirmationFollowUpNotificationChannelRevision || 0) +
            (nextConfirmationChannel === resolveAssignmentNotificationChannel({ defaults: current, purpose: "assignment_confirmation_follow_up" }) ? 0 : 1),
          assignmentConfirmationFollowUpNotificationChannelUpdatedAt: nextConfirmationChannel === resolveAssignmentNotificationChannel({ defaults: current, purpose: "assignment_confirmation_follow_up" })
            ? current?.assignmentConfirmationFollowUpNotificationChannelUpdatedAt || timestamp : timestamp,
          upcomingServiceReminderNotificationChannel: nextReminderChannel,
          upcomingServiceReminderNotificationChannelRevision: Number(current?.upcomingServiceReminderNotificationChannelRevision || 0) +
            (nextReminderChannel === resolveAssignmentNotificationChannel({ defaults: current, purpose: "upcoming_service_reminder" }) ? 0 : 1),
          upcomingServiceReminderNotificationChannelUpdatedAt: nextReminderChannel === resolveAssignmentNotificationChannel({ defaults: current, purpose: "upcoming_service_reminder" })
            ? current?.upcomingServiceReminderNotificationChannelUpdatedAt || timestamp : timestamp,
          availabilitySmsDeliveryEnabled: false,
          automaticPublishedScheduleNotificationsEnabled: current?.automaticPublishedScheduleNotificationsEnabled === true,
          automaticPublishedScheduleNotificationsActivatedAt: current?.automaticPublishedScheduleNotificationsActivatedAt || null,
          automaticPublishedScheduleNotificationsDisabledAt: current?.automaticPublishedScheduleNotificationsDisabledAt || null,
          automaticAssignmentConfirmationFollowUpsEnabled: current?.automaticAssignmentConfirmationFollowUpsEnabled === true,
          automaticAssignmentConfirmationFollowUpsActivatedAt: current?.automaticAssignmentConfirmationFollowUpsActivatedAt || null,
          automaticAssignmentConfirmationFollowUpsDisabledAt: current?.automaticAssignmentConfirmationFollowUpsDisabledAt || null,
          automaticUpcomingServiceRemindersEnabled: current?.automaticUpcomingServiceRemindersEnabled === true,
          upcomingServiceReminderTimingUpdatedAt: reminderTimingChanged ? timestamp :
            current?.upcomingServiceReminderTimingUpdatedAt || current?.updatedAt || current?.createdAt || timestamp,
          automaticUpcomingServiceRemindersActivatedAt: current?.automaticUpcomingServiceRemindersActivatedAt || null,
          automaticUpcomingServiceRemindersDisabledAt: current?.automaticUpcomingServiceRemindersDisabledAt || null,
          automaticDraftPreparationEnabled: current?.automaticDraftPreparationEnabled === true,
          automaticDraftPreparationActivatedAt: current?.automaticDraftPreparationActivatedAt || null,
          automaticDraftPreparationDisabledAt: current?.automaticDraftPreparationDisabledAt || null,
          notificationDeliveryEnabled: current?.notificationDeliveryEnabled === true,
          notificationDeliveryActivatedAt: current?.notificationDeliveryActivatedAt || null,
          notificationDeliveryDisabledAt: current?.notificationDeliveryDisabledAt || null,
          revision,
          updatedAt: timestamp,
          audit: { updatedBy: actorUid(actor) },
          });
        },
      });
      await recordSettingsAudit({ actor, churchId, revision: saved.revision,
        details: { availabilityRequestNotificationChannel: saved.availabilityRequestNotificationChannel,
          availabilityRequestNotificationChannelRevision: saved.availabilityRequestNotificationChannelRevision,
          availabilityFollowUpNotificationChannel: saved.availabilityFollowUpNotificationChannel,
          availabilityFollowUpNotificationChannelRevision: saved.availabilityFollowUpNotificationChannelRevision,
          assignmentConfirmationFollowUpNotificationChannel: saved.assignmentConfirmationFollowUpNotificationChannel,
          assignmentConfirmationFollowUpNotificationChannelRevision: saved.assignmentConfirmationFollowUpNotificationChannelRevision,
          upcomingServiceReminderNotificationChannel: saved.upcomingServiceReminderNotificationChannel,
          upcomingServiceReminderNotificationChannelRevision: saved.upcomingServiceReminderNotificationChannelRevision } });
      return res.json({ success: true, defaults: saved });
    } catch (error) {
      return sendError(res, error, "Could not save church scheduling defaults.");
    }
  };

  const saveTeamSchedulingOverride = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = String(req.params.churchId || "").trim();
      const teamId = String(req.params.teamId || "").trim();
      const { actor } = await authorizeScope(req, churchId, teamId);
      const mode = req.body?.mode;
      if (!["inherit", "customize", "disabled"].includes(mode)) {
        throw httpError(400, "Choose inherited, customized, or disabled scheduling settings.");
      }
      const settings = mode === "customize"
        ? normalizeSchedulingAutomationSettings(req.body?.settings)
        : null;
      const draftPreparationMode = req.body?.automaticDraftPreparationMode;
      if (draftPreparationMode !== undefined && !["inherit", "disabled"].includes(draftPreparationMode)) {
        throw httpError(400, "Choose inherited draft preparation or disable it for this team.");
      }
      const publishedNotificationsMode = req.body?.automaticPublishedScheduleNotificationsMode;
      if (publishedNotificationsMode !== undefined && !["inherit", "disabled"].includes(publishedNotificationsMode)) {
        throw httpError(400, "Choose inherited published schedule notifications or disable them for this team.");
      }
      const publishedChannelMode = req.body?.publishedScheduleNotificationChannelMode;
      if (publishedChannelMode !== undefined && !["inherit", "override"].includes(publishedChannelMode)) {
        throw httpError(400, "Choose inherited published schedule channels or set a team override.");
      }
      const publishedChannel = req.body?.publishedScheduleNotificationChannel;
      if (publishedChannel !== undefined && !["off", "email", "sms", "both"].includes(publishedChannel)) {
        throw httpError(400, "Choose Off, Email, SMS, or Both for this team's published schedule notifications.");
      }
      const requestChannelMode = req.body?.availabilityRequestNotificationChannelMode;
      const requestChannel = req.body?.availabilityRequestNotificationChannel;
      const followUpChannelMode = req.body?.availabilityFollowUpNotificationChannelMode;
      const followUpChannel = req.body?.availabilityFollowUpNotificationChannel;
      if (requestChannelMode !== undefined && !["inherit", "override"].includes(requestChannelMode)) {
        throw httpError(400, "Choose inherited initial availability request channels or set a team override.");
      }
      if (followUpChannelMode !== undefined && !["inherit", "override"].includes(followUpChannelMode)) {
        throw httpError(400, "Choose inherited availability follow-up channels or set a team override.");
      }
      for (const [channel, label] of [[requestChannel, "Initial availability requests"],
        [followUpChannel, "Availability follow-ups"]]) {
        if (channel !== undefined && channel !== null && !["off", "email", "sms", "both"].includes(channel)) {
          throw httpError(400, `${label} must use Off, Email, SMS, or Both.`);
        }
      }
      const confirmationFollowUpsMode = req.body?.automaticAssignmentConfirmationFollowUpsMode;
      if (confirmationFollowUpsMode !== undefined && !["inherit", "customize", "disabled"].includes(confirmationFollowUpsMode)) {
        throw httpError(400, "Choose inherited, customized, or disabled assignment confirmation follow-ups.");
      }
      const confirmationFollowUpAfterDays = req.body?.automaticAssignmentConfirmationFollowUpAfterDays;
      if (confirmationFollowUpsMode === "customize" &&
          (!Number.isInteger(Number(confirmationFollowUpAfterDays)) || Number(confirmationFollowUpAfterDays) < 1 || Number(confirmationFollowUpAfterDays) > 14)) {
        throw httpError(400, "Team confirmation follow-up timing must be a whole number from 1 to 14 days.");
      }
      const confirmationChannelMode = req.body?.assignmentConfirmationFollowUpNotificationChannelMode;
      const confirmationChannel = req.body?.assignmentConfirmationFollowUpNotificationChannel;
      const reminderChannelMode = req.body?.upcomingServiceReminderNotificationChannelMode;
      const reminderChannel = req.body?.upcomingServiceReminderNotificationChannel;
      for (const [channelMode, label] of [[confirmationChannelMode, "confirmation follow-up"], [reminderChannelMode, "service reminder"]]) {
        if (channelMode !== undefined && !["inherit", "override"].includes(channelMode)) {
          throw httpError(400, `Choose inherited or team-specific ${label} channels.`);
        }
      }
      for (const [channel, label] of [[confirmationChannel, "Assignment confirmation follow-ups"],
        [reminderChannel, "Upcoming service reminders"]]) {
        if (channel !== undefined && channel !== null && !["off", "email", "sms", "both"].includes(channel)) {
          throw httpError(400, `${label} must use Off, Email, SMS, or Both.`);
        }
      }
      const upcomingServiceRemindersMode = req.body?.automaticUpcomingServiceRemindersMode;
      if (upcomingServiceRemindersMode !== undefined && !["inherit", "customize", "disabled"].includes(upcomingServiceRemindersMode)) {
        throw httpError(400, "Choose inherited, customized, or disabled upcoming service reminders.");
      }
      const upcomingServiceReminderAfterDays = req.body?.automaticUpcomingServiceReminderAfterDays;
      if (upcomingServiceRemindersMode === "customize" &&
          (!Number.isInteger(Number(upcomingServiceReminderAfterDays)) || Number(upcomingServiceReminderAfterDays) < 1 || Number(upcomingServiceReminderAfterDays) > 14)) {
        throw httpError(400, "Team service reminder timing must be a whole number from 1 to 14 days.");
      }
      const expectedRevision = revisionNumber(req.body?.revision);
      const id = overrideId(churchId, teamId);
      const saved = await saveRevisionedSettings({
        collection: COLLECTIONS.teamSchedulingAutomationSettings,
        id,
        churchId,
        teamId,
        expectedRevision,
        buildNext: (current, revision, timestamp) => {
          const nextConfirmationMode = confirmationFollowUpsMode || current?.automaticAssignmentConfirmationFollowUpsMode || "inherit";
          const previousConfirmationMode = current?.automaticAssignmentConfirmationFollowUpsMode || "inherit";
          const wasConfirmationEnabled = previousConfirmationMode !== "disabled";
          const isConfirmationEnabled = nextConfirmationMode !== "disabled";
          const nextReminderMode = upcomingServiceRemindersMode || current?.automaticUpcomingServiceRemindersMode || "inherit";
          const previousReminderMode = current?.automaticUpcomingServiceRemindersMode || "inherit";
          const wasReminderEnabled = previousReminderMode !== "disabled";
          const isReminderEnabled = nextReminderMode !== "disabled";
          const reminderTimingChanged = nextReminderMode !== previousReminderMode ||
            (nextReminderMode === "customize" && Number(upcomingServiceReminderAfterDays ??
              current?.automaticUpcomingServiceReminderAfterDays ?? 7) !== Number(current?.automaticUpcomingServiceReminderAfterDays ?? 7));
          const nextRequestChannelMode = requestChannelMode || current?.availabilityRequestNotificationChannelMode || "inherit";
          const nextRequestChannel = nextRequestChannelMode === "override"
            ? normalizePublishedScheduleNotificationChannel(requestChannel ?? current?.availabilityRequestNotificationChannel, "off") : null;
          const nextFollowUpChannelMode = followUpChannelMode || current?.availabilityFollowUpNotificationChannelMode || "inherit";
          const nextFollowUpChannel = nextFollowUpChannelMode === "override"
            ? normalizePublishedScheduleNotificationChannel(followUpChannel ?? current?.availabilityFollowUpNotificationChannel, "off") : null;
          const previousRequestChannel = current?.availabilityRequestNotificationChannelMode === "override"
            ? current.availabilityRequestNotificationChannel || "off" : null;
          const previousFollowUpChannel = current?.availabilityFollowUpNotificationChannelMode === "override"
            ? current.availabilityFollowUpNotificationChannel || "off" : null;
          const nextConfirmationChannelMode = confirmationChannelMode || current?.assignmentConfirmationFollowUpNotificationChannelMode || "inherit";
          const nextConfirmationChannel = nextConfirmationChannelMode === "override"
            ? normalizePublishedScheduleNotificationChannel(confirmationChannel ?? current?.assignmentConfirmationFollowUpNotificationChannel, "off") : null;
          const previousConfirmationChannel = current?.assignmentConfirmationFollowUpNotificationChannelMode === "override"
            ? current.assignmentConfirmationFollowUpNotificationChannel || "off" : null;
          const nextReminderChannelMode = reminderChannelMode || current?.upcomingServiceReminderNotificationChannelMode || "inherit";
          const nextReminderChannel = nextReminderChannelMode === "override"
            ? normalizePublishedScheduleNotificationChannel(reminderChannel ?? current?.upcomingServiceReminderNotificationChannel, "off") : null;
          const previousReminderChannel = current?.upcomingServiceReminderNotificationChannelMode === "override"
            ? current.upcomingServiceReminderNotificationChannel || "off" : null;
          return ({
          ...(current?.createdAt ? { createdAt: current.createdAt } : { createdAt: timestamp }),
          settingsId: id,
          churchId,
          teamId,
          scopeType: "team_override",
          mode,
          settings,
          automaticDraftPreparationMode: draftPreparationMode || current?.automaticDraftPreparationMode || "inherit",
          automaticPublishedScheduleNotificationsMode: publishedChannelMode
            ? "inherit" : publishedNotificationsMode || current?.automaticPublishedScheduleNotificationsMode || "inherit",
          publishedScheduleNotificationChannelMode: publishedChannelMode || current?.publishedScheduleNotificationChannelMode || "inherit",
          publishedScheduleNotificationChannel: (publishedChannelMode || current?.publishedScheduleNotificationChannelMode) === "override"
            ? normalizePublishedScheduleNotificationChannel(publishedChannel ?? current?.publishedScheduleNotificationChannel, "off")
            : null,
          availabilityRequestNotificationChannelMode: nextRequestChannelMode,
          availabilityRequestNotificationChannel: nextRequestChannel,
          availabilityRequestNotificationChannelRevision: Number(current?.availabilityRequestNotificationChannelRevision || 0) +
            (previousRequestChannel === nextRequestChannel && (current?.availabilityRequestNotificationChannelMode || "inherit") === nextRequestChannelMode ? 0 : 1),
          availabilityRequestNotificationChannelUpdatedAt: previousRequestChannel === nextRequestChannel &&
            (current?.availabilityRequestNotificationChannelMode || "inherit") === nextRequestChannelMode
            ? current?.availabilityRequestNotificationChannelUpdatedAt || timestamp : timestamp,
          availabilityFollowUpNotificationChannelMode: nextFollowUpChannelMode,
          availabilityFollowUpNotificationChannel: nextFollowUpChannel,
          availabilityFollowUpNotificationChannelRevision: Number(current?.availabilityFollowUpNotificationChannelRevision || 0) +
            (previousFollowUpChannel === nextFollowUpChannel && (current?.availabilityFollowUpNotificationChannelMode || "inherit") === nextFollowUpChannelMode ? 0 : 1),
          availabilityFollowUpNotificationChannelUpdatedAt: previousFollowUpChannel === nextFollowUpChannel &&
            (current?.availabilityFollowUpNotificationChannelMode || "inherit") === nextFollowUpChannelMode
            ? current?.availabilityFollowUpNotificationChannelUpdatedAt || timestamp : timestamp,
          automaticAssignmentConfirmationFollowUpsMode: nextConfirmationMode,
          automaticAssignmentConfirmationFollowUpAfterDays: nextConfirmationMode === "customize"
            ? Number(confirmationFollowUpAfterDays ?? current?.automaticAssignmentConfirmationFollowUpAfterDays ?? 3)
            : null,
          assignmentConfirmationFollowUpNotificationChannelMode: nextConfirmationChannelMode,
          assignmentConfirmationFollowUpNotificationChannel: nextConfirmationChannel,
          assignmentConfirmationFollowUpNotificationChannelRevision: Number(current?.assignmentConfirmationFollowUpNotificationChannelRevision || 0) +
            (previousConfirmationChannel === nextConfirmationChannel && (current?.assignmentConfirmationFollowUpNotificationChannelMode || "inherit") === nextConfirmationChannelMode ? 0 : 1),
          assignmentConfirmationFollowUpNotificationChannelUpdatedAt: previousConfirmationChannel === nextConfirmationChannel &&
            (current?.assignmentConfirmationFollowUpNotificationChannelMode || "inherit") === nextConfirmationChannelMode
            ? current?.assignmentConfirmationFollowUpNotificationChannelUpdatedAt || timestamp : timestamp,
          automaticAssignmentConfirmationFollowUpsActivatedAt: isConfirmationEnabled
            ? (!wasConfirmationEnabled ? timestamp : current?.automaticAssignmentConfirmationFollowUpsActivatedAt || null)
            : current?.automaticAssignmentConfirmationFollowUpsActivatedAt || null,
          automaticAssignmentConfirmationFollowUpsDisabledAt: isConfirmationEnabled
            ? null : (wasConfirmationEnabled ? timestamp : current?.automaticAssignmentConfirmationFollowUpsDisabledAt || timestamp),
          automaticUpcomingServiceRemindersMode: nextReminderMode,
          upcomingServiceReminderNotificationChannelMode: nextReminderChannelMode,
          upcomingServiceReminderNotificationChannel: nextReminderChannel,
          upcomingServiceReminderNotificationChannelRevision: Number(current?.upcomingServiceReminderNotificationChannelRevision || 0) +
            (previousReminderChannel === nextReminderChannel && (current?.upcomingServiceReminderNotificationChannelMode || "inherit") === nextReminderChannelMode ? 0 : 1),
          upcomingServiceReminderNotificationChannelUpdatedAt: previousReminderChannel === nextReminderChannel &&
            (current?.upcomingServiceReminderNotificationChannelMode || "inherit") === nextReminderChannelMode
            ? current?.upcomingServiceReminderNotificationChannelUpdatedAt || timestamp : timestamp,
          upcomingServiceReminderTimingUpdatedAt: reminderTimingChanged ? timestamp :
            current?.upcomingServiceReminderTimingUpdatedAt || current?.updatedAt || current?.createdAt || timestamp,
          automaticUpcomingServiceReminderAfterDays: nextReminderMode === "customize"
            ? Number(upcomingServiceReminderAfterDays ?? current?.automaticUpcomingServiceReminderAfterDays ?? 7)
            : null,
          automaticUpcomingServiceRemindersActivatedAt: isReminderEnabled
            ? (!wasReminderEnabled ? timestamp : current?.automaticUpcomingServiceRemindersActivatedAt || null)
            : current?.automaticUpcomingServiceRemindersActivatedAt || null,
          automaticUpcomingServiceRemindersDisabledAt: isReminderEnabled
            ? null : (wasReminderEnabled ? timestamp : current?.automaticUpcomingServiceRemindersDisabledAt || timestamp),
          revision,
          updatedAt: timestamp,
          audit: { updatedBy: actorUid(actor) },
        });
        },
      });
      await recordSettingsAudit({ actor, churchId, teamId, revision: saved.revision,
        details: { automaticPublishedScheduleNotificationsMode: saved.automaticPublishedScheduleNotificationsMode,
          publishedScheduleNotificationChannelMode: saved.publishedScheduleNotificationChannelMode,
          publishedScheduleNotificationChannel: saved.publishedScheduleNotificationChannel,
          automaticAssignmentConfirmationFollowUpsMode: saved.automaticAssignmentConfirmationFollowUpsMode,
          automaticAssignmentConfirmationFollowUpAfterDays: saved.automaticAssignmentConfirmationFollowUpAfterDays,
          assignmentConfirmationFollowUpNotificationChannelMode: saved.assignmentConfirmationFollowUpNotificationChannelMode,
          assignmentConfirmationFollowUpNotificationChannel: saved.assignmentConfirmationFollowUpNotificationChannel,
          assignmentConfirmationFollowUpNotificationChannelRevision: saved.assignmentConfirmationFollowUpNotificationChannelRevision,
          automaticUpcomingServiceRemindersMode: saved.automaticUpcomingServiceRemindersMode,
          automaticUpcomingServiceReminderAfterDays: saved.automaticUpcomingServiceReminderAfterDays,
          upcomingServiceReminderNotificationChannelMode: saved.upcomingServiceReminderNotificationChannelMode,
          upcomingServiceReminderNotificationChannel: saved.upcomingServiceReminderNotificationChannel,
          upcomingServiceReminderNotificationChannelRevision: saved.upcomingServiceReminderNotificationChannelRevision,
          availabilityRequestNotificationChannelMode: saved.availabilityRequestNotificationChannelMode,
          availabilityRequestNotificationChannel: saved.availabilityRequestNotificationChannel,
          availabilityRequestNotificationChannelRevision: saved.availabilityRequestNotificationChannelRevision,
          availabilityFollowUpNotificationChannelMode: saved.availabilityFollowUpNotificationChannelMode,
          availabilityFollowUpNotificationChannel: saved.availabilityFollowUpNotificationChannel,
          availabilityFollowUpNotificationChannelRevision: saved.availabilityFollowUpNotificationChannelRevision } });
      return res.json({ success: true, override: saved });
    } catch (error) {
      return sendError(res, error, "Could not save team scheduling settings.");
    }
  };

  const setAvailabilityAutomation = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = String(req.params.churchId || "").trim();
      const actor = await requireAdminSession(req, churchId);
      const church = await readChurch(churchId);
      const enabled = req.body?.enabled;
      const formCreationEnabled = req.body?.formCreationEnabled;
      if (typeof enabled !== "boolean" || (formCreationEnabled !== undefined && typeof formCreationEnabled !== "boolean")) {
        throw httpError(400, "Choose whether church availability automation and form creation are enabled.");
      }
      const teamId = String(req.body?.teamId || "").trim();
      const periodId = String(req.body?.periodId || "").trim();
      let selectedPeriodStarted = false;
      let selectedCycleActions = [];
      if (enabled && (!teamId || !periodId)) {
        throw httpError(400, "Review a team and monthly cycle before enabling church-wide automation.");
      }
      if (teamId || periodId) {
        if (!teamId || !/^\d{4}-(0[1-9]|1[0-2])$/.test(periodId)) {
          throw httpError(400, "Choose a valid team and monthly period for the activation review.");
        }
        await readTeam(churchId, teamId);
        const localToday = calendarDateInTimeZone(new Date(), church.serviceTimeZone || "UTC");
        selectedPeriodStarted = `${periodId}-01` <= localToday;
        const selectedCycle = await getDoc(COLLECTIONS.teamSchedulingCycles, cycleId(churchId, teamId, periodId));
        if (selectedCycle?.plannedActionIds?.length) {
          selectedCycleActions = (await Promise.all(selectedCycle.plannedActionIds.map((actionId) =>
            getDoc(COLLECTIONS.teamSchedulingActions, actionId),
          ))).filter(Boolean).map(({ actionId, actionType, localDate, localTime, state }) => ({
            actionId, actionType, localDate, localTime, state,
          }));
        } else if (enabled) {
          const { effective } = await readSettings(churchId, teamId);
          const preview = planSchedulingCycle({
            churchId, teamId, periodId, serviceTimeZone: church.serviceTimeZone,
            effective, createdAt: nowIso(), createdBy: actorUid(actor),
          });
          selectedCycleActions = preview.actions.map(({ actionId, actionType, localDate, localTime, state }) => ({
            actionId, actionType, localDate, localTime, state,
          }));
        }
      }
      const expectedRevision = revisionNumber(req.body?.revision);
      const id = defaultsId(churchId);
      const timestamp = nowIso();
      const saved = await saveRevisionedSettings({
        collection: COLLECTIONS.teamSchedulingAutomationSettings,
        id,
        churchId,
        expectedRevision,
        buildNext: (current, revision, updatedAt) => {
          const nextFormCreationEnabled = typeof formCreationEnabled === "boolean"
            ? formCreationEnabled
            : current?.availabilityFormCreationEnabled === true;
          const newlyActivating = enabled && (!current?.availabilityAutomationEnabled ||
            (nextFormCreationEnabled && !current?.availabilityFormCreationEnabled));
          if (newlyActivating && selectedPeriodStarted && req.body?.confirmAlreadyStarted !== true) {
            throw httpError(409, "This scheduling period has started. Review its timeline and confirm before enabling automation.");
          }
          return {
          ...(current?.createdAt ? { createdAt: current.createdAt } : { createdAt: updatedAt }),
          settingsId: id,
          churchId,
          teamId: null,
          scopeType: "church_defaults",
          settings: current?.settings || DEFAULT_SCHEDULING_AUTOMATION_SETTINGS,
          availabilityAutomationEnabled: enabled,
          availabilityFormCreationEnabled: nextFormCreationEnabled,
          availabilityFormCreationActivatedAt: nextFormCreationEnabled
            ? (current?.availabilityFormCreationEnabled ? current.availabilityFormCreationActivatedAt || updatedAt : updatedAt)
            : null,
          availabilityFormCreationDisabledAt: nextFormCreationEnabled ? null : updatedAt,
          availabilityAutomationActivatedAt: enabled ? (current?.availabilityAutomationEnabled ? current.availabilityAutomationActivatedAt || updatedAt : updatedAt) : null,
          availabilityAutomationDisabledAt: enabled ? null : updatedAt,
          // Saving cycle activation cannot change the independent delivery switch.
          availabilityEmailDeliveryEnabled: current?.availabilityEmailDeliveryEnabled === true,
          availabilityEmailDeliveryActivatedAt: current?.availabilityEmailDeliveryActivatedAt || null,
          availabilityEmailDeliveryDisabledAt: current?.availabilityEmailDeliveryDisabledAt || null,
          availabilitySmsDeliveryEnabled: false,
          automaticPublishedScheduleNotificationsEnabled: current?.automaticPublishedScheduleNotificationsEnabled === true,
          automaticPublishedScheduleNotificationsActivatedAt: current?.automaticPublishedScheduleNotificationsActivatedAt || null,
          automaticPublishedScheduleNotificationsDisabledAt: current?.automaticPublishedScheduleNotificationsDisabledAt || null,
          automaticAssignmentConfirmationFollowUpsEnabled: current?.automaticAssignmentConfirmationFollowUpsEnabled === true,
          automaticAssignmentConfirmationFollowUpsActivatedAt: current?.automaticAssignmentConfirmationFollowUpsActivatedAt || null,
          automaticAssignmentConfirmationFollowUpsDisabledAt: current?.automaticAssignmentConfirmationFollowUpsDisabledAt || null,
          automaticUpcomingServiceRemindersEnabled: current?.automaticUpcomingServiceRemindersEnabled === true,
          automaticUpcomingServiceRemindersActivatedAt: current?.automaticUpcomingServiceRemindersActivatedAt || null,
          automaticUpcomingServiceRemindersDisabledAt: current?.automaticUpcomingServiceRemindersDisabledAt || null,
          automaticDraftPreparationEnabled: current?.automaticDraftPreparationEnabled === true,
          automaticDraftPreparationActivatedAt: current?.automaticDraftPreparationActivatedAt || null,
          automaticDraftPreparationDisabledAt: current?.automaticDraftPreparationDisabledAt || null,
          notificationDeliveryEnabled: current?.notificationDeliveryEnabled === true,
          notificationDeliveryActivatedAt: current?.notificationDeliveryActivatedAt || null,
          notificationDeliveryDisabledAt: current?.notificationDeliveryDisabledAt || null,
          revision,
          updatedAt,
          audit: { updatedBy: actorUid(actor) },
          };
        },
      });
      await recordSettingsAudit({ actor, churchId, revision: saved.revision,
        type: "church_availability_automation_activation_updated",
        details: {
          availabilityAutomationEnabled: saved.availabilityAutomationEnabled === true,
          availabilityFormCreationEnabled: saved.availabilityFormCreationEnabled === true,
          availabilityEmailDeliveryEnabled: saved.availabilityEmailDeliveryEnabled === true,
          availabilitySmsDeliveryEnabled: false,
        } });
      return res.json({ success: true, defaults: saved, activationImpact: {
        churchWide: true,
        selectedTeamId: teamId || null,
        selectedPeriodId: periodId || null,
        selectedPeriodStarted,
        upcomingActions: selectedCycleActions,
        notificationDeliveryEnabled: saved.notificationDeliveryEnabled === true,
      } });
    } catch (error) {
      return sendError(res, error, "Could not update availability automation.");
    }
  };

  const setAvailabilityEmailDelivery = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = String(req.params.churchId || "").trim();
      const actor = await requireAdminSession(req, churchId);
      await readChurch(churchId);
      const enabled = req.body?.enabled;
      if (typeof enabled !== "boolean") throw httpError(400, "Choose whether automatic availability email is enabled.");
      if (enabled && req.body?.confirmed !== true) {
        throw httpError(409, "Confirm that automatic availability email should be sent to eligible volunteers.");
      }
      const expectedRevision = revisionNumber(req.body?.revision);
      const id = defaultsId(churchId);
      const saved = await saveRevisionedSettings({
        collection: COLLECTIONS.teamSchedulingAutomationSettings,
        id,
        churchId,
        expectedRevision,
        buildNext: (current, revision, timestamp) => {
          if (enabled && !current?.availabilityAutomationEnabled) {
            throw httpError(409, "Enable church availability automation before enabling email delivery.");
          }
          return {
            ...(current?.createdAt ? { createdAt: current.createdAt } : { createdAt: timestamp }),
            settingsId: id,
            churchId,
            teamId: null,
            scopeType: "church_defaults",
            settings: current?.settings || DEFAULT_SCHEDULING_AUTOMATION_SETTINGS,
            availabilityAutomationEnabled: current?.availabilityAutomationEnabled === true,
            availabilityFormCreationEnabled: current?.availabilityFormCreationEnabled === true,
            availabilityAutomationActivatedAt: current?.availabilityAutomationActivatedAt || null,
            availabilityAutomationDisabledAt: current?.availabilityAutomationDisabledAt || null,
            availabilityEmailDeliveryEnabled: enabled,
            availabilityEmailDeliveryActivatedAt: enabled
              ? (current?.availabilityEmailDeliveryEnabled ? current.availabilityEmailDeliveryActivatedAt || timestamp : timestamp)
              : null,
            availabilityEmailDeliveryDisabledAt: enabled ? null : timestamp,
            availabilitySmsDeliveryEnabled: false,
            automaticPublishedScheduleNotificationsEnabled: current?.automaticPublishedScheduleNotificationsEnabled === true,
            automaticPublishedScheduleNotificationsActivatedAt: current?.automaticPublishedScheduleNotificationsActivatedAt || null,
            automaticPublishedScheduleNotificationsDisabledAt: current?.automaticPublishedScheduleNotificationsDisabledAt || null,
            automaticAssignmentConfirmationFollowUpsEnabled: current?.automaticAssignmentConfirmationFollowUpsEnabled === true,
            automaticAssignmentConfirmationFollowUpsActivatedAt: current?.automaticAssignmentConfirmationFollowUpsActivatedAt || null,
            automaticAssignmentConfirmationFollowUpsDisabledAt: current?.automaticAssignmentConfirmationFollowUpsDisabledAt || null,
            automaticUpcomingServiceRemindersEnabled: current?.automaticUpcomingServiceRemindersEnabled === true,
            automaticUpcomingServiceRemindersActivatedAt: current?.automaticUpcomingServiceRemindersActivatedAt || null,
            automaticUpcomingServiceRemindersDisabledAt: current?.automaticUpcomingServiceRemindersDisabledAt || null,
            automaticDraftPreparationEnabled: current?.automaticDraftPreparationEnabled === true,
            automaticDraftPreparationActivatedAt: current?.automaticDraftPreparationActivatedAt || null,
            automaticDraftPreparationDisabledAt: current?.automaticDraftPreparationDisabledAt || null,
            notificationDeliveryEnabled: current?.notificationDeliveryEnabled === true,
            notificationDeliveryActivatedAt: current?.notificationDeliveryActivatedAt || null,
            notificationDeliveryDisabledAt: current?.notificationDeliveryDisabledAt || null,
            revision,
            updatedAt: timestamp,
            audit: { updatedBy: actorUid(actor) },
          };
        },
      });
      await recordSettingsAudit({ actor, churchId, revision: saved.revision,
        type: enabled ? "church_availability_email_delivery_enabled" : "church_availability_email_delivery_disabled",
        details: { availabilityEmailDeliveryEnabled: enabled, availabilitySmsDeliveryEnabled: false } });
      return res.json({ success: true, defaults: saved, availabilitySmsDeliveryEnabled: false });
    } catch (error) {
      return sendError(res, error, "Could not update automatic availability email.");
    }
  };

  const setAutomaticDraftPreparation = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = String(req.params.churchId || "").trim();
      const actor = await requireAdminSession(req, churchId);
      await readChurch(churchId);
      const enabled = req.body?.enabled;
      if (typeof enabled !== "boolean") throw httpError(400, "Choose whether automatic draft preparation is enabled.");
      const expectedRevision = revisionNumber(req.body?.revision);
      const id = defaultsId(churchId);
      const saved = await saveRevisionedSettings({
        collection: COLLECTIONS.teamSchedulingAutomationSettings,
        id,
        churchId,
        expectedRevision,
        buildNext: (current, revision, timestamp) => {
          if (enabled && current?.availabilityAutomationEnabled !== true) {
            throw httpError(409, "Enable church availability automation before enabling automatic draft preparation.");
          }
          return ({
          ...(current?.createdAt ? { createdAt: current.createdAt } : { createdAt: timestamp }),
          settingsId: id,
          churchId,
          teamId: null,
          scopeType: "church_defaults",
          settings: current?.settings || DEFAULT_SCHEDULING_AUTOMATION_SETTINGS,
          availabilityAutomationEnabled: current?.availabilityAutomationEnabled === true,
          availabilityFormCreationEnabled: current?.availabilityFormCreationEnabled === true,
          availabilityFormCreationActivatedAt: current?.availabilityFormCreationActivatedAt || null,
          availabilityFormCreationDisabledAt: current?.availabilityFormCreationDisabledAt || null,
          availabilityAutomationActivatedAt: current?.availabilityAutomationActivatedAt || null,
          availabilityAutomationDisabledAt: current?.availabilityAutomationDisabledAt || null,
          availabilityEmailDeliveryEnabled: current?.availabilityEmailDeliveryEnabled === true,
          availabilityEmailDeliveryActivatedAt: current?.availabilityEmailDeliveryActivatedAt || null,
          availabilityEmailDeliveryDisabledAt: current?.availabilityEmailDeliveryDisabledAt || null,
          availabilitySmsDeliveryEnabled: false,
          automaticPublishedScheduleNotificationsEnabled: current?.automaticPublishedScheduleNotificationsEnabled === true,
          automaticPublishedScheduleNotificationsActivatedAt: current?.automaticPublishedScheduleNotificationsActivatedAt || null,
          automaticPublishedScheduleNotificationsDisabledAt: current?.automaticPublishedScheduleNotificationsDisabledAt || null,
            automaticAssignmentConfirmationFollowUpsEnabled: current?.automaticAssignmentConfirmationFollowUpsEnabled === true,
            automaticAssignmentConfirmationFollowUpsActivatedAt: current?.automaticAssignmentConfirmationFollowUpsActivatedAt || null,
            automaticAssignmentConfirmationFollowUpsDisabledAt: current?.automaticAssignmentConfirmationFollowUpsDisabledAt || null,
            automaticUpcomingServiceRemindersEnabled: current?.automaticUpcomingServiceRemindersEnabled === true,
            automaticUpcomingServiceRemindersActivatedAt: current?.automaticUpcomingServiceRemindersActivatedAt || null,
            automaticUpcomingServiceRemindersDisabledAt: current?.automaticUpcomingServiceRemindersDisabledAt || null,
          automaticDraftPreparationEnabled: enabled,
          automaticDraftPreparationActivatedAt: enabled
            ? (current?.automaticDraftPreparationEnabled ? current.automaticDraftPreparationActivatedAt || timestamp : timestamp)
            : null,
          automaticDraftPreparationDisabledAt: enabled ? null : timestamp,
          notificationDeliveryEnabled: current?.notificationDeliveryEnabled === true,
          notificationDeliveryActivatedAt: current?.notificationDeliveryActivatedAt || null,
          notificationDeliveryDisabledAt: current?.notificationDeliveryDisabledAt || null,
          revision,
          updatedAt: timestamp,
          audit: { updatedBy: actorUid(actor) },
          });
        },
      });
      await recordSettingsAudit({ actor, churchId, revision: saved.revision,
        type: enabled ? "automatic_draft_preparation_enabled" : "automatic_draft_preparation_disabled",
        details: { automaticDraftPreparationEnabled: enabled } });
      return res.json({ success: true, defaults: saved });
    } catch (error) {
      return sendError(res, error, "Could not update automatic draft preparation.");
    }
  };

  const setAutomaticPublishedScheduleNotifications = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = String(req.params.churchId || "").trim();
      const actor = await requireAdminSession(req, churchId);
      await readChurch(churchId);
      const legacyEnabled = req.body?.enabled;
      if (legacyEnabled !== undefined && typeof legacyEnabled !== "boolean") {
        throw httpError(400, "Choose whether published schedule notifications are enabled.");
      }
      if (legacyEnabled === undefined && req.body?.channel === undefined) {
        throw httpError(400, "Choose Off, Email, SMS, or Both for published schedule notifications.");
      }
      if (req.body?.channel !== undefined && !["off", "email", "sms", "both"].includes(req.body.channel)) {
        throw httpError(400, "Choose Off, Email, SMS, or Both for published schedule notifications.");
      }
      const channel = normalizePublishedScheduleNotificationChannel(
        req.body?.channel ?? (legacyEnabled ? "email" : "off"), "off");
      const selectsEmail = publishedScheduleNotificationChannelIncludes(channel, "email");
      if (channel !== "off" && req.body?.confirmed !== true) {
        throw httpError(409, "Confirm the selected channels for newly published schedules.");
      }
      const expectedRevision = revisionNumber(req.body?.revision);
      const id = defaultsId(churchId);
      const saved = await saveRevisionedSettings({
        collection: COLLECTIONS.teamSchedulingAutomationSettings,
        id,
        churchId,
        expectedRevision,
        buildNext: (current, revision, timestamp) => {
          if (selectsEmail && current?.availabilityAutomationEnabled !== true) {
            throw httpError(409, "Enable church scheduling automation before enabling published schedule notifications.");
          }
          if (selectsEmail && current?.availabilityEmailDeliveryEnabled !== true) {
            throw httpError(409, "Enable automatic email delivery before enabling published schedule notifications.");
          }
          const currentChannel = normalizePublishedScheduleNotificationChannel(current?.publishedScheduleNotificationChannel,
            current?.automaticPublishedScheduleNotificationsEnabled === true ? "email" : "off");
          const previouslySelectedEmail = publishedScheduleNotificationChannelIncludes(currentChannel, "email");
          return {
            ...(current?.createdAt ? { createdAt: current.createdAt } : { createdAt: timestamp }),
            settingsId: id,
            churchId,
            teamId: null,
            scopeType: "church_defaults",
            settings: current?.settings || DEFAULT_SCHEDULING_AUTOMATION_SETTINGS,
            availabilityAutomationEnabled: current?.availabilityAutomationEnabled === true,
            availabilityFormCreationEnabled: current?.availabilityFormCreationEnabled === true,
            availabilityFormCreationActivatedAt: current?.availabilityFormCreationActivatedAt || null,
            availabilityFormCreationDisabledAt: current?.availabilityFormCreationDisabledAt || null,
            availabilityAutomationActivatedAt: current?.availabilityAutomationActivatedAt || null,
            availabilityAutomationDisabledAt: current?.availabilityAutomationDisabledAt || null,
            availabilityEmailDeliveryEnabled: current?.availabilityEmailDeliveryEnabled === true,
            availabilityEmailDeliveryActivatedAt: current?.availabilityEmailDeliveryActivatedAt || null,
            availabilityEmailDeliveryDisabledAt: current?.availabilityEmailDeliveryDisabledAt || null,
            availabilitySmsDeliveryEnabled: false,
            automaticPublishedScheduleNotificationsEnabled: selectsEmail,
            automaticPublishedScheduleNotificationsActivatedAt: selectsEmail
              ? (previouslySelectedEmail
                ? current.automaticPublishedScheduleNotificationsActivatedAt || timestamp
                : timestamp)
              : null,
            automaticPublishedScheduleNotificationsDisabledAt: selectsEmail ? null : (previouslySelectedEmail ? timestamp : current?.automaticPublishedScheduleNotificationsDisabledAt || timestamp),
            publishedScheduleNotificationChannel: channel,
            publishedScheduleNotificationChannelRevision: Number(current?.publishedScheduleNotificationChannelRevision || 0) + (currentChannel === channel ? 0 : 1),
            publishedScheduleNotificationChannelUpdatedAt: currentChannel === channel ? current?.publishedScheduleNotificationChannelUpdatedAt || timestamp : timestamp,
            automaticAssignmentConfirmationFollowUpsEnabled: current?.automaticAssignmentConfirmationFollowUpsEnabled === true,
            automaticAssignmentConfirmationFollowUpsActivatedAt: current?.automaticAssignmentConfirmationFollowUpsActivatedAt || null,
            automaticAssignmentConfirmationFollowUpsDisabledAt: current?.automaticAssignmentConfirmationFollowUpsDisabledAt || null,
            automaticUpcomingServiceRemindersEnabled: current?.automaticUpcomingServiceRemindersEnabled === true,
            automaticUpcomingServiceRemindersActivatedAt: current?.automaticUpcomingServiceRemindersActivatedAt || null,
            automaticUpcomingServiceRemindersDisabledAt: current?.automaticUpcomingServiceRemindersDisabledAt || null,
            automaticDraftPreparationEnabled: current?.automaticDraftPreparationEnabled === true,
            automaticDraftPreparationActivatedAt: current?.automaticDraftPreparationActivatedAt || null,
            automaticDraftPreparationDisabledAt: current?.automaticDraftPreparationDisabledAt || null,
            notificationDeliveryEnabled: current?.notificationDeliveryEnabled === true,
            notificationDeliveryActivatedAt: current?.notificationDeliveryActivatedAt || null,
            notificationDeliveryDisabledAt: current?.notificationDeliveryDisabledAt || null,
            revision,
            updatedAt: timestamp,
            audit: { updatedBy: actorUid(actor) },
          };
        },
      });
      await recordSettingsAudit({
        actor,
        churchId,
        revision: saved.revision,
        type: channel === "off" ? "published_schedule_notifications_disabled" : "published_schedule_notification_channels_updated",
        details: {
          automaticPublishedScheduleNotificationsEnabled: saved.automaticPublishedScheduleNotificationsEnabled === true,
          publishedScheduleNotificationChannel: channel,
          publishedScheduleNotificationChannelRevision: saved.publishedScheduleNotificationChannelRevision,
          availabilityAutomationEnabled: saved.availabilityAutomationEnabled === true,
          availabilityEmailDeliveryEnabled: saved.availabilityEmailDeliveryEnabled === true,
          availabilitySmsDeliveryEnabled: false,
        },
      });
      return res.json({ success: true, defaults: saved, availabilitySmsDeliveryEnabled: false });
    } catch (error) {
      return sendError(res, error, "Could not update published schedule notifications.");
    }
  };

  const setAutomaticSmsDeliveryAuthorization = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = String(req.params.churchId || "").trim();
      const actor = await requireAdminSession(req, churchId);
      await readChurch(churchId);
      const enabled = req.body?.enabled;
      if (typeof enabled !== "boolean") throw httpError(400, "Choose whether automatic schedule SMS is authorized.");
      if (enabled && req.body?.confirmed !== true) {
        throw httpError(409, "Confirm that new published schedules may send SMS to eligible volunteers.");
      }
      const expectedRevision = revisionNumber(req.body?.revision);
      const id = defaultsId(churchId);
      const saved = await saveRevisionedSettings({ collection: COLLECTIONS.teamSchedulingAutomationSettings,
        id, churchId, expectedRevision,
        buildNext: (current, revision, timestamp) => ({
          ...(current || {}), settingsId: id, churchId, teamId: null, scopeType: "church_defaults",
          automaticSmsDeliveryEnabled: enabled,
          automaticSmsDeliveryActivatedAt: enabled
            ? (current?.automaticSmsDeliveryEnabled === true ? current.automaticSmsDeliveryActivatedAt || timestamp : timestamp)
            : null,
          automaticSmsDeliveryDisabledAt: enabled ? null : timestamp,
          automaticSmsDeliveryAuthorizedBy: enabled ? actorUid(actor) : null,
          automaticSmsDeliveryAuthorizedAt: enabled
            ? (current?.automaticSmsDeliveryEnabled === true
              ? current.automaticSmsDeliveryAuthorizedAt || current.automaticSmsDeliveryActivatedAt || timestamp : timestamp)
            : null,
          automaticSmsDeliveryAuthorizationRevision: Number(current?.automaticSmsDeliveryAuthorizationRevision || 0) + 1,
          revision, updatedAt: timestamp,
          audit: { ...(current?.audit || {}), updatedBy: actorUid(actor) },
        }),
      });
      await recordSettingsAudit({ actor, churchId, revision: saved.revision,
        type: enabled ? "automatic_schedule_sms_authorized" : "automatic_schedule_sms_authorization_revoked",
        details: { automaticSmsDeliveryEnabled: enabled,
          automaticSmsDeliveryAuthorizedBy: saved.automaticSmsDeliveryAuthorizedBy,
          automaticSmsDeliveryAuthorizedAt: saved.automaticSmsDeliveryAuthorizedAt,
          automaticSmsDeliveryActivatedAt: saved.automaticSmsDeliveryActivatedAt,
          automaticSmsDeliveryAuthorizationRevision: saved.automaticSmsDeliveryAuthorizationRevision } });
      return res.json({ success: true, defaults: saved });
    } catch (error) {
      return sendError(res, error, "Could not update automatic SMS authorization.");
    }
  };

  const setAssignmentConfirmationFollowUps = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = String(req.params.churchId || "").trim();
      const actor = await requireAdminSession(req, churchId);
      await readChurch(churchId);
      const enabled = req.body?.enabled;
      if (typeof enabled !== "boolean") throw httpError(400, "Choose whether assignment confirmation follow-ups are enabled.");
      if (enabled && req.body?.confirmed !== true) {
        throw httpError(409, "Confirm that eligible volunteers should receive assignment confirmation follow-ups through the selected channels.");
      }
      const expectedRevision = revisionNumber(req.body?.revision);
      const id = defaultsId(churchId);
      const saved = await saveRevisionedSettings({
        collection: COLLECTIONS.teamSchedulingAutomationSettings,
        id,
        churchId,
        expectedRevision,
        buildNext: (current, revision, timestamp) => {
          if (enabled && current?.availabilityAutomationEnabled !== true) {
            throw httpError(409, "Enable church scheduling automation before enabling assignment confirmation follow-ups.");
          }
          const channel = resolveAssignmentNotificationChannel({ defaults: current,
            purpose: "assignment_confirmation_follow_up" });
          const emailAuthorized = publishedScheduleNotificationChannelIncludes(channel, "email") &&
            current?.availabilityEmailDeliveryEnabled === true;
          const smsAuthorized = publishedScheduleNotificationChannelIncludes(channel, "sms") &&
            current?.automaticSmsDeliveryEnabled === true && Boolean(current?.automaticSmsDeliveryAuthorizedBy);
          if (enabled && !emailAuthorized && !smsAuthorized) {
            throw httpError(409, "Enable an authorized email or SMS channel before enabling assignment confirmation follow-ups.");
          }
          return {
            ...(current || {}),
            settingsId: id,
            churchId,
            teamId: null,
            scopeType: "church_defaults",
            settings: normalizeSchedulingAutomationSettings(current?.settings || {}),
            automaticAssignmentConfirmationFollowUpsEnabled: enabled,
            automaticAssignmentConfirmationFollowUpsActivatedAt: enabled
              ? (current?.automaticAssignmentConfirmationFollowUpsEnabled
                ? current.automaticAssignmentConfirmationFollowUpsActivatedAt || timestamp
                : timestamp)
              : null,
            automaticAssignmentConfirmationFollowUpsDisabledAt: enabled ? null : timestamp,
            revision,
            updatedAt: timestamp,
            audit: { ...(current?.audit || {}), updatedBy: actorUid(actor) },
          };
        },
      });
      await recordSettingsAudit({ actor, churchId, revision: saved.revision,
        type: enabled ? "assignment_confirmation_follow_ups_enabled" : "assignment_confirmation_follow_ups_disabled",
        details: { automaticAssignmentConfirmationFollowUpsEnabled: enabled,
          automaticAssignmentConfirmationFollowUpsActivatedAt: saved.automaticAssignmentConfirmationFollowUpsActivatedAt,
          assignmentConfirmationFollowUpAfterDays: saved.settings.assignmentConfirmationFollowUpAfterDays } });
      return res.json({ success: true, defaults: saved });
    } catch (error) {
      return sendError(res, error, "Could not update assignment confirmation follow-ups.");
    }
  };

  const setUpcomingServiceReminders = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = String(req.params.churchId || "").trim();
      const actor = await requireAdminSession(req, churchId);
      await readChurch(churchId);
      const enabled = req.body?.enabled;
      if (typeof enabled !== "boolean") throw httpError(400, "Choose whether upcoming service reminders are enabled.");
      if (enabled && req.body?.confirmed !== true) {
        throw httpError(409, "Confirm that eligible volunteers should receive upcoming service reminders through the selected channels.");
      }
      const expectedRevision = revisionNumber(req.body?.revision);
      const id = defaultsId(churchId);
      const saved = await saveRevisionedSettings({
        collection: COLLECTIONS.teamSchedulingAutomationSettings,
        id,
        churchId,
        expectedRevision,
        buildNext: (current, revision, timestamp) => {
          if (enabled && current?.availabilityAutomationEnabled !== true) {
            throw httpError(409, "Enable church scheduling automation before enabling upcoming service reminders.");
          }
          const channel = resolveAssignmentNotificationChannel({ defaults: current,
            purpose: "upcoming_service_reminder" });
          const emailAuthorized = publishedScheduleNotificationChannelIncludes(channel, "email") &&
            current?.availabilityEmailDeliveryEnabled === true;
          const smsAuthorized = publishedScheduleNotificationChannelIncludes(channel, "sms") &&
            current?.automaticSmsDeliveryEnabled === true && Boolean(current?.automaticSmsDeliveryAuthorizedBy);
          if (enabled && !emailAuthorized && !smsAuthorized) {
            throw httpError(409, "Enable an authorized email or SMS channel before enabling upcoming service reminders.");
          }
          return {
            ...(current || {}),
            settingsId: id,
            churchId,
            teamId: null,
            scopeType: "church_defaults",
            settings: normalizeSchedulingAutomationSettings(current?.settings || {}),
            automaticUpcomingServiceRemindersEnabled: enabled,
            automaticUpcomingServiceRemindersActivatedAt: enabled
              ? (current?.automaticUpcomingServiceRemindersEnabled
                ? current.automaticUpcomingServiceRemindersActivatedAt || timestamp
                : timestamp)
              : null,
            automaticUpcomingServiceRemindersDisabledAt: enabled ? null : timestamp,
            revision,
            updatedAt: timestamp,
            audit: { ...(current?.audit || {}), updatedBy: actorUid(actor) },
          };
        },
      });
      await recordSettingsAudit({ actor, churchId, revision: saved.revision,
        type: enabled ? "upcoming_service_reminders_enabled" : "upcoming_service_reminders_disabled",
        details: { automaticUpcomingServiceRemindersEnabled: enabled,
          automaticUpcomingServiceRemindersActivatedAt: saved.automaticUpcomingServiceRemindersActivatedAt,
          upcomingServiceReminderAfterDays: saved.settings.upcomingServiceReminderAfterDays } });
      return res.json({ success: true, defaults: saved });
    } catch (error) {
      return sendError(res, error, "Could not update upcoming service reminders.");
    }
  };

  const authorizeSchedulingEmailCatchUp = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = String(req.params.churchId || "").trim();
      const teamId = String(req.params.teamId || "").trim();
      const actionId = String(req.params.actionId || "").trim();
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(actionId)) throw httpError(400, "Scheduling action is invalid.");
      if (req.body?.confirmed !== true) throw httpError(409, "Confirm this specific catch-up notification before authorizing it.");
      const actor = await requireAdminSession(req, churchId);
      const [church, team, { defaults, override, effective }] = await Promise.all([
        readChurch(churchId), readTeam(churchId, teamId), readSettings(churchId, teamId),
      ]);
      if (church.archivedAt || !defaults.availabilityAutomationEnabled || !defaults.availabilityEmailDeliveryEnabled || !effective.enabled) {
        throw httpError(409, "Church email delivery and team scheduling automation must be enabled before catch-up authorization.");
      }
      const db = requireFirestore();
      if (!db) throw httpError(503, "Durable scheduling state is unavailable.");
      const actionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(actionId);
      const preview = await actionRef.get();
      if (!preview.exists) throw httpError(404, "Scheduling action not found.");
      const previewAction = preview.data();
      if (previewAction.churchId !== churchId || previewAction.teamId !== teamId ||
          !["availability_email_delivery", "availability_follow_up", "leader_summary", "draft_ready_notification"].includes(previewAction.actionType)) {
        throw httpError(404, "Scheduling action not found.");
      }
      const cycleRef = db.collection(COLLECTIONS.teamSchedulingCycles).doc(previewAction.cycleId);
      if (previewAction.actionType === "draft_ready_notification") {
        if (!canAuthorizeHistoricalEmail(previewAction)) {
          throw httpError(409, "This draft notification has no supported catch-up authorization requirement.");
        }
        const scheduleId = String(previewAction.relatedScheduleId || "");
        if (!scheduleId) throw httpError(409, "The prepared draft is no longer available.");
        const scheduleRef = db.collection(COLLECTIONS.teamSchedules).doc(scheduleId);
        const prepareRef = db.collection(COLLECTIONS.teamSchedulingActions)
          .doc(schedulingActionIdFor(previewAction.cycleId, "prepare_schedule_draft"));
        const result = await db.runTransaction(async (transaction) => {
          const [actionSnapshot, currentCycleSnapshot, currentScheduleSnapshot, defaultsSnapshot, overrideSnapshot,
            churchSnapshot, teamSnapshot, prepareSnapshot, unresolvedSends] = await Promise.all([
            transaction.get(actionRef), transaction.get(cycleRef), transaction.get(scheduleRef),
            transaction.get(db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(defaultsId(churchId))),
            transaction.get(db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(overrideId(churchId, teamId))),
            transaction.get(db.collection(COLLECTIONS.churches).doc(churchId)),
            transaction.get(db.collection(COLLECTIONS.teams).doc(teamId)),
            transaction.get(prepareRef),
            transaction.get(db.collection(COLLECTIONS.notificationIntents)
              .where("churchId", "==", churchId).where("operationId", "==", actionId)
              .where("status", "in", ["sending", "unknown", "review_required"]).limit(1)),
          ]);
          if (!actionSnapshot.exists || !currentCycleSnapshot.exists || !currentScheduleSnapshot.exists ||
              !defaultsSnapshot.exists || !churchSnapshot.exists || !teamSnapshot.exists) {
            throw httpError(409, "The draft notification changed. Reload before authorizing catch-up.");
          }
          if (!unresolvedSends.empty) throw httpError(409, "A previous draft notification attempt needs review.");
          const prepare = prepareSnapshot.data();
          if (prepare?.state !== "completed" || (prepare.relatedScheduleId || prepare.result?.scheduleId) !== scheduleId) {
            throw httpError(409, "The schedule preparation action is not complete.");
          }
          const action = actionSnapshot.data();
          const currentCycle = currentCycleSnapshot.data();
          const currentSchedule = currentScheduleSnapshot.data();
          const currentDefaults = defaultsSnapshot.data();
          const currentOverride = overrideSnapshot.data();
          const currentEffective = resolveEffectiveSchedulingSettings({ defaults: currentDefaults, override: currentOverride || { mode: "inherit" } });
          const currentTeam = teamSnapshot.data();
          if (action.churchId !== churchId || action.teamId !== teamId || action.cycleId !== previewAction.cycleId ||
              action.actionType !== "draft_ready_notification" || !canAuthorizeHistoricalEmail(action) ||
              churchSnapshot.data().archivedAt || currentTeam.archivedAt || currentTeam.churchId !== churchId ||
              action.relatedScheduleId !== scheduleId || currentSchedule.published !== false || currentSchedule.archivedAt ||
              currentSchedule.churchId !== churchId || currentSchedule.teamId !== teamId ||
              currentCycle.churchId !== churchId || currentCycle.teamId !== teamId || !currentCycle.automationEnabled ||
              currentCycle.automaticDraftPreparationEnabled !== true ||
              currentCycle.automaticDraftPreparationActivationBoundaryAt !== currentDefaults.automaticDraftPreparationActivatedAt ||
              !currentDefaults.availabilityAutomationEnabled || currentDefaults.availabilityEmailDeliveryEnabled !== true ||
              !currentEffective.enabled || (currentOverride?.automaticDraftPreparationMode || "inherit") === "disabled" ||
              currentDefaults.automaticDraftPreparationEnabled !== true) {
            throw httpError(409, "The church, team, draft, or notification action is no longer eligible.");
          }
          const activationBoundaryAt = currentDefaults.availabilityEmailDeliveryActivatedAt || "";
          const activationBoundary = Date.parse(activationBoundaryAt);
          if (!Number.isFinite(activationBoundary) || !(Date.parse(action.dueAt || "") < activationBoundary)) {
            throw httpError(409, "This draft notification does not predate email activation.");
          }
          const timestamp = nowIso();
          const authorization = { kind: "catch_up", authorizedAt: timestamp, activationBoundaryAt, authorizedBy: actorUid(actor) };
          const patch = { state: "pending", enabled: true, deliveryAuthorization: authorization,
            requiresCatchUpAuthorization: false, lastError: null, updatedAt: timestamp,
            audit: { ...(action.audit || {}), updatedBy: actorUid(actor) } };
          transaction.set(actionRef, patch, { merge: true });
          return { actionId, ...action, ...patch };
        });
        await recordSettingsAudit({ actor, churchId, teamId, revision: defaults.revision,
          type: "scheduling_email_catch_up_authorized", details: { actionId, actionType: result.actionType, cycleId: result.cycleId } });
        return res.json({ success: true, action: result });
      }
      const requestRef = db.collection(COLLECTIONS.teamSchedulingActions)
        .doc(schedulingActionIdFor(previewAction.cycleId, "availability_request"));
      const cycleSnapshot = await cycleRef.get();
      if (!cycleSnapshot.exists) throw httpError(409, "The scheduling cycle is no longer available.");
      const cycle = cycleSnapshot.data();
      let formId = String(previewAction.relatedFormId || cycle.availabilityFormIds?.[0] || "");
      if (!formId) {
        const requestId = schedulingActionIdFor(previewAction.cycleId, "availability_request");
        const request = await getDoc(COLLECTIONS.teamSchedulingActions, requestId);
        formId = String(request?.relatedFormId || "");
      }
      if (!formId) throw httpError(409, "Create or select the cycle's availability form before authorizing catch-up.");
      const formRef = db.collection(COLLECTIONS.teamIntakeForms).doc(formId);
      const timestamp = nowIso();
      const result = await db.runTransaction(async (transaction) => {
        const [actionSnapshot, currentCycleSnapshot, formSnapshot, defaultsSnapshot, overrideSnapshot, churchSnapshot, teamSnapshot, requestSnapshot] = await Promise.all([
          transaction.get(actionRef), transaction.get(cycleRef), transaction.get(formRef),
          transaction.get(db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(defaultsId(churchId))),
          transaction.get(db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(overrideId(churchId, teamId))),
          transaction.get(db.collection(COLLECTIONS.churches).doc(churchId)),
          transaction.get(db.collection(COLLECTIONS.teams).doc(teamId)),
          transaction.get(requestRef),
        ]);
        if (!actionSnapshot.exists || !currentCycleSnapshot.exists || !formSnapshot.exists) throw httpError(409, "The scheduling action or form changed. Reload before authorizing catch-up.");
        const action = actionSnapshot.data();
        const currentCycle = currentCycleSnapshot.data();
        const form = formSnapshot.data();
        const currentRequest = requestSnapshot.exists ? requestSnapshot.data() : null;
        const associatedFormId = action.relatedFormId || currentCycle.availabilityFormIds?.[0] || currentRequest?.relatedFormId || "";
        const currentDefaults = defaultsSnapshot.exists ? defaultsSnapshot.data() : defaults;
        const currentOverride = overrideSnapshot.exists ? overrideSnapshot.data() : override;
        const currentEffective = resolveEffectiveSchedulingSettings({ defaults: currentDefaults, override: currentOverride || { mode: "inherit" } });
        if (action.churchId !== churchId || action.teamId !== teamId || action.cycleId !== previewAction.cycleId ||
            action.actionType !== previewAction.actionType || action.state === "claimed" ||
            ["completed", "skipped", "canceled", "permanent_failure"].includes(action.state) || associatedFormId !== formId) {
          throw httpError(409, "This scheduling action is no longer eligible for catch-up authorization.");
        }
        const legacyUnsupported = action.result?.reason === "notification_delivery_disabled" && action.result?.waitingForDelivery === true;
        const predatesActivation = Date.parse(action.dueAt || "") < Date.parse(currentDefaults.availabilityEmailDeliveryActivatedAt || "");
        if (!canAuthorizeHistoricalEmail(action) || !(legacyUnsupported || (action.requiresCatchUpAuthorization && predatesActivation))) {
          throw httpError(409, "This action has no recorded catch-up authorization requirement.");
        }
        if (!churchSnapshot.exists || churchSnapshot.data().archivedAt || !teamSnapshot.exists ||
            teamSnapshot.data().churchId !== churchId || teamSnapshot.data().archivedAt ||
            !currentDefaults.availabilityAutomationEnabled || !currentDefaults.availabilityEmailDeliveryEnabled || !currentEffective.enabled ||
            !currentCycle.automationEnabled || form.churchId !== churchId || form.purpose !== "team_availability" ||
            form.schedulingCycleId && form.schedulingCycleId !== action.cycleId || !form.active || form.archivedAt) {
          throw httpError(409, "The church, team, cycle, or availability form is no longer eligible.");
        }
        const deadline = Date.parse(currentCycle.deadlines?.availabilityResponse?.dueAt || "");
        if (!Number.isFinite(deadline) || deadline <= Date.parse(timestamp) ||
            !form.responseDeadline || calendarDateInTimeZone(timestamp, churchSnapshot.data().serviceTimeZone || "UTC") > form.responseDeadline) {
          throw httpError(409, "The availability response deadline has passed.");
        }
        const authorization = {
          kind: "catch_up",
          authorizedAt: timestamp,
          activationBoundaryAt: currentDefaults.availabilityEmailDeliveryActivatedAt || timestamp,
          authorizedBy: actorUid(actor),
        };
        const patch = {
          state: action.state === "retryable_failure" ? "retryable_failure" : "pending",
          enabled: true,
          deliveryAuthorization: authorization,
          requiresCatchUpAuthorization: false,
          lastError: null,
          updatedAt: timestamp,
          audit: { ...(action.audit || {}), updatedBy: actorUid(actor) },
        };
        transaction.set(actionRef, patch, { merge: true });
        return { actionId, ...action, ...patch };
      });
      await recordSettingsAudit({ actor, churchId, teamId, revision: defaults.revision,
        type: "scheduling_email_catch_up_authorized", details: { actionId, actionType: result.actionType, cycleId: result.cycleId } });
      return res.json({ success: true, action: result });
    } catch (error) {
      return sendError(res, error, "Could not authorize this scheduling notification.");
    }
  };

  const authorizeSchedulingDraftPreparation = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = String(req.params.churchId || "").trim();
      const teamId = String(req.params.teamId || "").trim();
      const actionId = String(req.params.actionId || "").trim();
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(actionId)) throw httpError(400, "Scheduling action is invalid.");
      if (req.body?.confirmed !== true) throw httpError(409, "Confirm this specific schedule preparation before authorizing it.");
      const actor = await requireAdminSession(req, churchId);
      const [{ defaults, override, effective }, church, team] = await Promise.all([
        readSettings(churchId, teamId), readChurch(churchId), readTeam(churchId, teamId),
      ]);
      if (church.archivedAt || !defaults.availabilityAutomationEnabled ||
          defaults.automaticDraftPreparationEnabled !== true ||
          (override?.automaticDraftPreparationMode || "inherit") === "disabled" || !effective.enabled) {
        throw httpError(409, "Church scheduling and automatic draft preparation must be enabled before authorizing this cycle.");
      }
      const db = requireFirestore();
      if (!db) throw httpError(503, "Durable scheduling state is unavailable.");
      const actionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(actionId);
      const preview = await actionRef.get();
      if (!preview.exists) throw httpError(404, "Scheduling action not found.");
      const previewAction = preview.data();
      if (previewAction.churchId !== churchId || previewAction.teamId !== teamId ||
          previewAction.actionType !== "prepare_schedule_draft") {
        throw httpError(404, "Scheduling action not found.");
      }
      const cycleRef = db.collection(COLLECTIONS.teamSchedulingCycles).doc(previewAction.cycleId);
      const cycleSnapshot = await cycleRef.get();
      if (!cycleSnapshot.exists) throw httpError(409, "The scheduling cycle is no longer available.");
      const cycle = cycleSnapshot.data();
      const schedules = await db.collection(COLLECTIONS.teamSchedules)
        .where("churchId", "==", churchId).where("teamId", "==", teamId).limit(501).get();
      if (schedules.size > 500) throw httpError(409, "Schedule review exceeded its safe read limit. Review this cycle in the schedule workspace.");
      const alreadyPublished = schedules.docs.some((doc) => {
        const schedule = doc.data();
        if (schedule.archivedAt || schedule.published === false) return false;
        if (String(schedule.startDate || "") <= previewAction.periodEnd && String(schedule.endDate || "") >= previewAction.periodStart) return true;
        return (schedule.occurrences || []).some((occurrence) => {
          const date = occurrence.serviceDate || (occurrence.startsAt
            ? calendarDateInTimeZone(occurrence.startsAt, church.serviceTimeZone || "UTC") : "");
          return date >= previewAction.periodStart && date <= previewAction.periodEnd;
        });
      });
      if (alreadyPublished) throw httpError(409, "A published schedule already covers this period. Review it in the schedule workspace.");
      const timestamp = nowIso();
      const result = await db.runTransaction(async (transaction) => {
        const [actionSnapshot, currentCycleSnapshot, defaultsSnapshot, overrideSnapshot,
          churchSnapshot, teamSnapshot] = await Promise.all([
          transaction.get(actionRef), transaction.get(cycleRef),
          transaction.get(db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(defaultsId(churchId))),
          transaction.get(db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(overrideId(churchId, teamId))),
          transaction.get(db.collection(COLLECTIONS.churches).doc(churchId)),
          transaction.get(db.collection(COLLECTIONS.teams).doc(teamId)),
        ]);
        if (!actionSnapshot.exists || !currentCycleSnapshot.exists || !churchSnapshot.exists || !teamSnapshot.exists) {
          throw httpError(409, "The scheduling action changed. Reload before authorizing preparation.");
        }
        const action = actionSnapshot.data();
        const currentCycle = currentCycleSnapshot.data();
        const currentDefaults = defaultsSnapshot.exists ? defaultsSnapshot.data() : defaults;
        const currentOverride = overrideSnapshot.exists ? overrideSnapshot.data() : override;
        const currentEffective = resolveEffectiveSchedulingSettings({ defaults: currentDefaults, override: currentOverride || { mode: "inherit" } });
        const deadline = Date.parse(currentCycle.deadlines?.availabilityResponse?.dueAt || "");
        const localToday = calendarDateInTimeZone(timestamp, churchSnapshot.data().serviceTimeZone || "UTC");
        if (action.churchId !== churchId || action.teamId !== teamId || action.cycleId !== previewAction.cycleId ||
            action.actionType !== "prepare_schedule_draft" || action.state !== "review_required" ||
            action.requiresPreparationAuthorization !== true ||
            ["completed", "skipped", "canceled", "permanent_failure", "claimed"].includes(action.state)) {
          throw httpError(409, "This preparation action no longer needs authorization.");
        }
        if (churchSnapshot.data().archivedAt || !currentDefaults.availabilityAutomationEnabled ||
            currentDefaults.automaticDraftPreparationEnabled !== true ||
            (currentOverride?.automaticDraftPreparationMode || "inherit") === "disabled" ||
            !currentEffective.enabled || teamSnapshot.data().churchId !== churchId || teamSnapshot.data().archivedAt ||
            !currentCycle.automationEnabled) {
          throw httpError(409, "Church, team, or cycle settings no longer allow preparation.");
        }
        if (!Number.isFinite(deadline) || deadline > Date.parse(timestamp) || String(currentCycle.periodEnd || "") < localToday) {
          throw httpError(409, "The response deadline must pass before preparation, and the schedule period must still be open.");
        }
        const authorization = { kind: "manual", authorizedAt: timestamp, authorizedBy: actorUid(actor),
          activationBoundaryAt: currentDefaults.automaticDraftPreparationActivatedAt || null };
        const patch = { state: action.state === "retryable_failure" ? "retryable_failure" : "pending",
          enabled: true, preparationAuthorization: authorization, requiresPreparationAuthorization: false,
          lastError: null, updatedAt: timestamp, audit: { ...(action.audit || {}), updatedBy: actorUid(actor) } };
        transaction.set(actionRef, patch, { merge: true });
        transaction.set(cycleRef, {
          automaticDraftPreparationEnabled: true,
          automaticDraftPreparationActivationBoundaryAt: currentDefaults.automaticDraftPreparationActivatedAt || null,
          updatedAt: timestamp,
        }, { merge: true });
        return { actionId, ...action, ...patch };
      });
      await recordSettingsAudit({ actor, churchId, teamId, revision: defaults.revision,
        type: "scheduling_draft_preparation_authorized", details: { actionId, cycleId: result.cycleId } });
      return res.json({ success: true, action: result });
    } catch (error) {
      return sendError(res, error, "Could not authorize this schedule preparation.");
    }
  };

  const ensureSchedulingCycle = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = String(req.params.churchId || "").trim();
      const teamId = String(req.params.teamId || "").trim();
      const periodId = String(req.body?.periodId || "").trim();
      const { actor, church } = await authorizeScope(req, churchId, teamId);
      const planned = planSchedulingCycle({
        churchId,
        teamId,
        periodId,
        serviceTimeZone: church.serviceTimeZone,
        effective: await readSettings(churchId, teamId).then(({ effective }) => effective),
        createdAt: nowIso(),
        createdBy: actorUid(actor),
      });
      const cycle = planned.cycle;
      const db = requireFirestore();
      let result;
      if (db) {
        result = await db.runTransaction(async (transaction) => {
          const cycleRef = db.collection(COLLECTIONS.teamSchedulingCycles).doc(cycle.cycleId);
          const existing = await transaction.get(cycleRef);
          if (existing.exists) {
            const saved = { cycleId: existing.id, ...existing.data() };
            return { cycle: saved, actionsCreated: false };
          }
          const defaultsRef = db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(defaultsId(churchId));
          const overrideRef = db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(overrideId(churchId, teamId));
          const [defaultSnapshot, overrideSnapshot] = await Promise.all([
            transaction.get(defaultsRef), transaction.get(overrideRef),
          ]);
          const defaults = defaultSnapshot.exists ? defaultSnapshot.data() : {
            settings: DEFAULT_SCHEDULING_AUTOMATION_SETTINGS,
            revision: 0,
          };
          const override = overrideSnapshot.exists ? overrideSnapshot.data() : { mode: "inherit", revision: 0 };
          const effective = resolveEffectiveSchedulingSettings({ defaults, override });
          if (!effective.enabled) throw httpError(409, "Scheduling automation is disabled for this team.");
          const fresh = planSchedulingCycle({
            churchId,
            teamId,
            periodId,
            serviceTimeZone: church.serviceTimeZone,
            effective,
            createdAt: nowIso(),
            createdBy: actorUid(actor),
          });
          transaction.create(cycleRef, fresh.cycle);
          fresh.actions.forEach((action) => transaction.create(
            db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId), action,
          ));
          return { cycle: fresh.cycle, actionsCreated: true };
        });
      } else {
        result = await withMemorySchedulingLock(churchId, async () => {
          const existing = await getDoc(COLLECTIONS.teamSchedulingCycles, cycle.cycleId);
          if (existing) return { cycle: existing, actionsCreated: false };
          const { effective } = await readSettings(churchId, teamId);
          if (!effective.enabled) throw httpError(409, "Scheduling automation is disabled for this team.");
          const fresh = planSchedulingCycle({
            churchId, teamId, periodId, serviceTimeZone: church.serviceTimeZone,
            effective, createdAt: nowIso(), createdBy: actorUid(actor),
          });
          await setDoc(COLLECTIONS.teamSchedulingCycles, fresh.cycle.cycleId, fresh.cycle);
          for (const action of fresh.actions) {
            await setDoc(COLLECTIONS.teamSchedulingActions, action.actionId, action);
          }
          return { cycle: fresh.cycle, actionsCreated: true };
        });
      }
      return res.json({ success: true, ...result });
    } catch (error) {
      return sendError(res, error, "Could not create this scheduling cycle.");
    }
  };

  return {
    getSchedulingAutomation,
    getSchedulingCycle,
    previewSchedulingCycle,
    saveChurchSchedulingDefaults,
    saveTeamSchedulingOverride,
    setAvailabilityAutomation,
    setAvailabilityEmailDelivery,
    setAutomaticDraftPreparation,
    setAutomaticPublishedScheduleNotifications,
    setAutomaticSmsDeliveryAuthorization,
    setAssignmentConfirmationFollowUps,
    setUpcomingServiceReminders,
    authorizeSchedulingEmailCatchUp,
    authorizeSchedulingDraftPreparation,
    ensureSchedulingCycle,
  };
};
