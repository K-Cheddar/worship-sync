import { buildAutoFillPlan } from "../client/src/pages/Teams/schedule/scheduleAutoFill.ts";
import { buildScheduleColumns, getRequiredCount } from "../client/src/pages/Teams/schedule/scheduleRequirements.ts";
import { getCellPrimaryMemberId, getDuplicateScheduleFirstNames, scheduleAssignmentIssue } from "../client/src/pages/Teams/schedule/scheduleRoster.ts";
import { hasUnavailableAvailabilityAnswer } from "../client/src/pages/Teams/schedule/serviceAvailability.ts";
import { findCrossTeamScheduleOccurrenceConflicts } from "../client/src/pages/Teams/schedule/scheduleConflicts.ts";
import { buildTeamSchedulePeriod } from "../client/src/pages/Teams/schedule/teamSchedulePeriod.ts";
import { omitRedundantGroupedMemberOccurrences } from "../client/src/pages/Teams/intakeAvailabilitySuggestion.ts";
import { matchOccurrencesByIdentity, resolveOccurrenceIdentity } from "../shared/teamScheduleOccurrences.ts";

let preparationCheckpointForServerTests = null;
export const setDraftPreparationCheckpointForServerTests = (checkpoint) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1" || !process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error("Draft preparation checkpoints require the Firestore server test environment.");
  }
  preparationCheckpointForServerTests = checkpoint;
};

const unique = (values) => [...new Set(values.filter(Boolean))];
export const MAX_PREPARATION_SCHEDULES = 500;
export const draftPreparationOverlapQuery = ({ db, collection, churchId, teamId, startDate, endDate }) => {
  let query = db.collection(collection).where("churchId", "==", churchId);
  if (teamId) query = query.where("teamId", "==", teamId);
  return query.where("endDate", ">=", startDate).where("startDate", "<=", endDate)
    .orderBy("endDate").orderBy("startDate").limit(MAX_PREPARATION_SCHEDULES + 1);
};
export const schedulePreparationShapeSignature = (schedule) => JSON.stringify([
  schedule.teamId,
  schedule.startDate || "",
  schedule.endDate || "",
  [...(schedule.serviceIds || [])].sort(),
  (schedule.occurrences || []).map((occurrence) => [
    occurrence.occurrenceId,
    occurrence.logicalOccurrenceId || "",
    occurrence.serviceId,
    [...(occurrence.serviceIds || [occurrence.serviceId])].sort(),
    occurrence.groupId || "",
    occurrence.startsAt || "",
    occurrence.serviceDate || "",
    [...(occurrence.positionRequirements || [])]
      .map((requirement) => [requirement.positionId, requirement.count, requirement.minLevelId || ""])
      .sort(([left], [right]) => String(left).localeCompare(String(right))),
  ]).sort(([left], [right]) => String(left).localeCompare(String(right))),
  Object.entries(schedule.additionalPositionSlots || {}).map(([occurrenceId, slots]) =>
    [occurrenceId, [...slots].sort()],
  ).sort(([left], [right]) => String(left).localeCompare(String(right))),
]);
const periodName = (date) => {
  const [year, month] = String(date || "").split("-").map(Number);
  return year && month ? new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" })
    .format(new Date(Date.UTC(year, month - 1, 1, 12))) : "Schedule";
};

const reviewError = (message) => {
  const error = new Error(message);
  error.safeMessage = message;
  error.reviewRequired = true;
  return error;
};

export const createSchedulingDraftPreparationOperation = ({
  COLLECTIONS,
  requireFirestore,
  getDoc,
  queryDocs,
  readChurchServiceTimes,
  mapWithConcurrency,
  generatedPeriodKeyFor,
  generatedPeriodScheduleId,
  scheduleOccurrenceOwnerDocumentId,
  persistTeamScheduleWithOccurrenceOwnership,
  updateTeamScheduleAssignmentsBatchInStore,
}) => async ({ churchId, teamId, cycle, action, claimToken, dryRun = false, now = () => new Date() }) => {
  const [church, team] = await Promise.all([
    getDoc(COLLECTIONS.churches, churchId),
    getDoc(COLLECTIONS.teams, teamId),
  ]);
  if (!church || church.archivedAt || !team || team.churchId !== churchId || team.archivedAt ||
      cycle?.churchId !== churchId || cycle?.teamId !== teamId || cycle?.cycleId !== action?.cycleId ||
      action?.actionType !== "prepare_schedule_draft") {
    throw reviewError("The church, team, or scheduling cycle is no longer eligible for draft preparation.");
  }
  const timeZone = church.serviceTimeZone || "UTC";
  const startDate = cycle.periodStart;
  const endDate = cycle.periodEnd;
  const db = requireFirestore();
  const readOverlaps = async (scope) => {
    const snapshot = await draftPreparationOverlapQuery({
      db, collection: COLLECTIONS.teamSchedules, churchId, startDate, endDate, ...scope,
    }).get();
    if (snapshot.size > MAX_PREPARATION_SCHEDULES) throw reviewError("The scheduling period exceeded its safe review limit.");
    return snapshot.docs.map((doc) => ({ ...doc.data(), scheduleId: doc.id }));
  };
  const [services, rawPositions, scheduleRows, qualificationLevels] = await Promise.all([
    readChurchServiceTimes(churchId),
    queryDocs(COLLECTIONS.teamPositions, [
      { field: "churchId", value: churchId }, { field: "teamId", value: teamId },
    ], { limit: 1001 }),
    readOverlaps({ teamId }),
    queryDocs(COLLECTIONS.teamQualificationLevels, [
      { field: "churchId", value: churchId },
    ], { limit: 501 }),
  ]);
  if (rawPositions.length > 1000 || qualificationLevels.length > 500) {
    throw reviewError("The team schedule inputs exceeded their safe review limits.");
  }
  const positions = rawPositions.filter((position) => position.teamId === teamId && !position.archivedAt);
  const activeServices = services.filter((service) => !service.archivedAt);
  const overlapSchedules = scheduleRows.filter((schedule) => !schedule.archivedAt);
  const publishedOverlap = overlapSchedules.find((schedule) => schedule.published !== false);
  if (publishedOverlap) return {
    skipped: true, reason: "A published schedule already satisfies this scheduling period.",
    scheduleId: publishedOverlap.scheduleId, scheduleAction: "published_schedule_reused",
  };
  const occurrencesForServices = (periodServices) => {
    const period = buildTeamSchedulePeriod({
      services: periodServices, positions, teamId, schedules: [], startDate, endDate, timeZone,
    });
    return omitRedundantGroupedMemberOccurrences(period.occurrences, periodServices, timeZone).map((occurrence) => ({
    ...occurrence,
    logicalOccurrenceId: occurrence.logicalOccurrenceId || resolveOccurrenceIdentity(occurrence, timeZone)?.logicalOccurrenceId,
    serviceIds: occurrence.serviceIds || resolveOccurrenceIdentity(occurrence, timeZone)?.serviceIds || [occurrence.serviceId],
    serviceDate: occurrence.serviceDate || resolveOccurrenceIdentity(occurrence, timeZone)?.serviceDate,
    positionRequirements: period.requirementsByOccurrence.get(occurrence.occurrenceId) || occurrence.positionRequirements || [],
    }));
  };
  const expectedOccurrences = occurrencesForServices(activeServices);
  if (!expectedOccurrences.length) return {
    skipped: true,
    reason: "No active service occurrences with staffing requirements were found for this team and period.",
    scheduleAction: "none",
    serviceOccurrencesConsidered: 0,
    requiredPositions: 0,
    preservedAssignments: 0,
    generatedAssignments: 0,
    unfilledPositions: 0,
  };

  const generatedPeriodKey = generatedPeriodKeyFor({ churchId, teamId, startDate, endDate });
  const generatedScheduleId = generatedPeriodScheduleId(generatedPeriodKey);
  // Legacy schedules with canonical ownership claims can still be found even
  // when their parent date range was imported incorrectly.
  const claims = await mapWithConcurrency(unique(expectedOccurrences.map((row) => row.logicalOccurrenceId)), 4,
    (id) => getDoc(COLLECTIONS.teamScheduleOccurrenceOwners, scheduleOccurrenceOwnerDocumentId(churchId, teamId, id)));
  const knownIds = new Set(scheduleRows.map((schedule) => schedule.scheduleId));
  const extraIds = unique([generatedScheduleId, ...claims.map((claim) => claim?.scheduleId)])
    .filter((id) => !knownIds.has(id));
  const extraSchedules = await mapWithConcurrency(extraIds, 4, async (id) => {
    const schedule = await getDoc(COLLECTIONS.teamSchedules, id);
    return schedule ? { ...schedule, scheduleId: id } : null;
  });
  const activeTeamSchedules = [...overlapSchedules, ...extraSchedules.filter((schedule) =>
    schedule?.churchId === churchId && schedule.teamId === teamId && !schedule.archivedAt)];
  const owningSchedules = [];
  for (const schedule of activeTeamSchedules) {
    const match = matchOccurrencesByIdentity(schedule.occurrences || [], expectedOccurrences, timeZone);
    if (match.ambiguousCurrentIds.size) {
      throw reviewError("A saved schedule has ambiguous occurrence identity; automatic preparation left it unchanged for leader review.");
    }
    const isCanonicalEmpty = schedule.scheduleId === generatedScheduleId &&
      schedule.generatedPeriodKey === generatedPeriodKey && (schedule.occurrences || []).length === 0;
    if (match.matches.size || isCanonicalEmpty) owningSchedules.push(schedule);
  }
  if (owningSchedules.length > 1) {
    throw reviewError("More than one saved schedule owns occurrences in this period; assignments were left unchanged for leader review.");
  }
  const selectedSchedule = owningSchedules[0] || null;
  if (selectedSchedule && overlapSchedules.some((schedule) => schedule.scheduleId !== selectedSchedule.scheduleId)) {
    throw reviewError("Other active schedules overlap this period; occurrence ownership needs leader review.");
  }
  if (!selectedSchedule && overlapSchedules.length) {
    throw reviewError("An existing team schedule overlaps this period without matching occurrence ownership; leader review is required.");
  }
  if (selectedSchedule && selectedSchedule.published !== false) return {
    skipped: true,
    reason: "A published schedule already satisfies this scheduling period.",
    scheduleId: selectedSchedule.scheduleId,
    scheduleAction: "published_schedule_reused",
    serviceOccurrencesConsidered: expectedOccurrences.length,
  };

  const memberIds = unique(team.memberIds || []);
  if (memberIds.length > 2000) throw reviewError("The team roster exceeded the safe preparation limit.");
  const members = (await mapWithConcurrency(memberIds, 4, async (memberId) => {
    const member = await getDoc(COLLECTIONS.teamRosterMembers, memberId);
    return member && member.churchId === churchId && member.memberId === memberId && !member.archivedAt
      ? member
      : null;
  })).filter(Boolean);

  const storedOccurrences = selectedSchedule?.occurrences || [];
  const identityMatch = matchOccurrencesByIdentity(storedOccurrences, expectedOccurrences, timeZone);
  if (identityMatch.ambiguousCurrentIds.size) throw reviewError("The selected draft's service identities cannot be reconciled safely.");
  const matchedTargetIds = new Set(identityMatch.matches.keys());
  const missingOccurrences = expectedOccurrences.filter((occurrence) => !matchedTargetIds.has(occurrence.occurrenceId));
  const serviceIds = unique([...(selectedSchedule?.serviceIds || []), ...expectedOccurrences.flatMap((occurrence) =>
    occurrence.serviceIds?.length ? occurrence.serviceIds : [occurrence.serviceId],
  )]);
  const scheduleId = selectedSchedule?.scheduleId || generatedScheduleId;
  const baseSchedule = selectedSchedule || {
    scheduleId, churchId, teamId,
    name: `${periodName(startDate)} Schedule`,
    startDate, endDate, serviceIds: [], occurrences: [], assignments: {}, guests: [],
    microphoneAssignments: {}, iemAssignments: {}, additionalPositionSlots: {},
    source: "generated-period", generatedPeriodKey, published: false, archivedAt: null,
  };
  const nextOccurrences = [...storedOccurrences, ...missingOccurrences].sort((left, right) =>
    String(left.startsAt || "").localeCompare(String(right.startsAt || "")) ||
    String(left.occurrenceId).localeCompare(String(right.occurrenceId)),
  );
  const shouldPersistSchedule = !selectedSchedule || missingOccurrences.length > 0 ||
    JSON.stringify([...(selectedSchedule.serviceIds || [])].sort()) !== JSON.stringify([...serviceIds].sort());
  const scheduleForPlan = {
    ...baseSchedule,
    scheduleId, churchId, teamId,
    startDate: selectedSchedule?.startDate || startDate,
    endDate: selectedSchedule?.endDate || endDate,
    serviceIds,
    occurrences: nextOccurrences,
    assignments: selectedSchedule?.assignments || {},
    additionalPositionSlots: selectedSchedule?.additionalPositionSlots || {},
    published: false,
  };
  const planPeriod = buildTeamSchedulePeriod({
    services: activeServices, positions, teamId, schedules: [scheduleForPlan], startDate, endDate, timeZone,
  });
  const occurrences = omitRedundantGroupedMemberOccurrences(planPeriod.occurrences, activeServices, timeZone);
  const requirementsByOccurrence = new Map(occurrences.map((occurrence) => [
    occurrence.occurrenceId,
    planPeriod.requirementsByOccurrence.get(occurrence.occurrenceId) || occurrence.positionRequirements || [],
  ]));
  const teamPositionIds = positions.map((position) => position.positionId);
  const columns = buildScheduleColumns({
    occurrences, requirementsByOccurrence, additionalPositionSlots: scheduleForPlan.additionalPositionSlots,
    positions, teamPositionIds,
  });
  const duplicateFirstNames = getDuplicateScheduleFirstNames(members);
  const crossTeamSchedules = await readOverlaps({});
  const crossTeamWarning = (memberId, occurrenceId) => findCrossTeamScheduleOccurrenceConflicts({
    schedule: scheduleForPlan,
    occurrenceId,
    memberId,
    schedules: crossTeamSchedules,
    teams: [team],
    timeZone,
  }).length ? "Cross-team conflict" : "";
  const autoFill = buildAutoFillPlan({
    occurrences, columns, requirementsByOccurrence,
    assignments: scheduleForPlan.assignments,
    members, positions,
    qualificationLevels: qualificationLevels.filter((level) => !level.archivedAt),
    duplicateFirstNames,
    getAssignmentIssue: (memberId, occurrenceId, positionId) => scheduleAssignmentIssue(
      members.find((member) => member.memberId === memberId),
      occurrences.find((occurrence) => occurrence.occurrenceId === occurrenceId),
      team, positionId, timeZone,
    ),
    getServiceAvailabilityWarning: (memberId, occurrenceId) => hasUnavailableAvailabilityAnswer(
      members.find((member) => member.memberId === memberId),
      occurrences.find((occurrence) => occurrence.occurrenceId === occurrenceId),
      timeZone,
    ) ? "Marked unavailable" : "",
    getCrossTeamConflictWarning: crossTeamWarning,
  });
  const requiredColumns = occurrences.flatMap((occurrence) => columns.filter((column) =>
    column.slot < getRequiredCount(requirementsByOccurrence.get(occurrence.occurrenceId), column.positionId),
  ).map((column) => ({ occurrenceId: occurrence.occurrenceId, columnKey: column.columnKey })));
  const requiredPositions = requiredColumns.length;
  const countFilled = (schedule) => requiredColumns.filter(({ occurrenceId, columnKey }) =>
    Boolean(getCellPrimaryMemberId(schedule.assignments?.[occurrenceId]?.[columnKey])),
  ).length;
  const initiallyFilled = countFilled(scheduleForPlan);
  if (dryRun) return {
    dryRun: true,
    eligible: true,
    scheduleId,
    scheduleAction: selectedSchedule ? "reuse" : "create",
    operationType: autoFill.entries.length ? "create_or_reuse_and_fill_open_positions" : "create_or_reuse_without_assignment_changes",
    serviceOccurrencesConsidered: occurrences.length,
    requiredPositions,
    preservedAssignments: initiallyFilled,
    proposedAssignments: autoFill.entries.length,
    unfilledPositions: autoFill.unfilledSlots.length,
    availabilityPolicy: "Current roster answers are used; unanswered occurrences remain neutral under manual Auto-fill rules.",
    publication: "manual",
  };

  const automationFence = {
    actionId: action.actionId,
    claimToken,
    cycleId: cycle.cycleId,
    churchId,
    teamId,
    activationBoundaryAt: cycle.automaticDraftPreparationActivationBoundaryAt,
    serviceTimeZone: timeZone,
    startDate,
    endDate,
    scheduleShapeSignature: schedulePreparationShapeSignature(scheduleForPlan),
    now,
  };
  const assertCurrentServiceRequirements = async () => {
    const latestServices = (await readChurchServiceTimes(churchId)).filter((service) => !service.archivedAt);
    const signature = schedulePreparationShapeSignature({
      teamId, occurrences: occurrencesForServices(latestServices),
    });
    if (signature !== originalRequirementsSignature) {
      const error = new Error("Service staffing changed during automatic preparation.");
      error.code = "ABORTED";
      error.retryable = true;
      throw error;
    }
  };
  const originalRequirementsSignature = schedulePreparationShapeSignature({ teamId, occurrences: expectedOccurrences });
  await preparationCheckpointForServerTests?.({ phase: "planned", scheduleId, occurrences, action, cycle });
  await assertCurrentServiceRequirements();
  let savedSchedule = scheduleForPlan;
  if (shouldPersistSchedule) {
    const payload = {
      ...scheduleForPlan,
      name: scheduleForPlan.name || `${periodName(startDate)} Schedule`,
      source: selectedSchedule?.source || "generated-period",
      ...(!selectedSchedule || selectedSchedule.source === "generated-period"
        ? { generatedPeriodKey: selectedSchedule?.generatedPeriodKey || generatedPeriodKey }
        : {}),
      published: false,
    };
    try {
      savedSchedule = await persistTeamScheduleWithOccurrenceOwnership({
        churchId, scheduleId, payload,
        adminUserId: "scheduling-automation",
        timeZone,
        existingSchedule: selectedSchedule,
        automationFence,
        requireUnpublished: true,
      });
    } catch (error) {
      if (error?.statusCode === 409 && /schedule changed/i.test(error.message || "")) {
        error.retryable = true;
        error.code = "ABORTED";
      }
      throw error;
    }
  }
  const savedOccurrenceIds = new Set((savedSchedule.occurrences || []).map((occurrence) => occurrence.occurrenceId));
  const changes = autoFill.entries.filter((entry) => savedOccurrenceIds.has(entry.occurrenceId)).map((entry) => ({
    serviceId: entry.occurrenceId,
    positionSlotKey: entry.columnKey,
    serviceDate: occurrences.find((occurrence) => occurrence.occurrenceId === entry.occurrenceId)?.serviceDate,
    expectedCell: "",
    assignment: { primaryMemberId: entry.memberId, shadows: [] },
  }));
  let generatedAssignments = 0;
  for (let offset = 0; offset < changes.length; offset += 100) {
    await preparationCheckpointForServerTests?.({ phase: "before_assignment_batch", scheduleId, occurrences, action, cycle, offset });
    await assertCurrentServiceRequirements();
    const result = await updateTeamScheduleAssignmentsBatchInStore({
      churchId, scheduleId, changes: changes.slice(offset, offset + 100),
      skipChangedCells: true,
      adminUserId: "scheduling-automation",
      automationFence,
    });
    generatedAssignments += result.accepted.length;
  }
  const finalSchedule = await getDoc(COLLECTIONS.teamSchedules, scheduleId);
  if (!finalSchedule || finalSchedule.churchId !== churchId || finalSchedule.teamId !== teamId ||
      finalSchedule.archivedAt || finalSchedule.published !== false) {
    throw reviewError("The draft changed or was published before preparation could be finalized.");
  }
  const finalFilled = countFilled(finalSchedule);
  return {
    scheduleId,
    scheduleAction: selectedSchedule ? "reused" : "created",
    serviceOccurrencesConsidered: occurrences.length,
    requiredPositions,
    preservedAssignments: Math.max(0, finalFilled - generatedAssignments),
    generatedAssignments,
    filledPositions: finalFilled,
    unfilledPositions: Math.max(0, requiredPositions - finalFilled),
    availabilityPolicy: "Current roster answers are used; unanswered occurrences remain neutral under manual Auto-fill rules.",
    publication: "manual",
  };
};

