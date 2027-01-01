import type {
  PositionRequirement,
  TeamPosition,
  TeamQualificationLevel,
  TeamRosterMember,
  TeamScheduleAssignments,
} from "../../../api/authTypes";
import { countScheduleAssignmentsForMember, getCellMemberIds, getCellPrimaryMemberId } from "./scheduleRoster";
import { getRequiredCount, type ScheduleSlotColumn } from "./scheduleRequirements";
import {
  buildScheduleMemberPickerMembers,
  computeLevelBalanceBoost,
  getManualScheduleAssignmentIssue,
  type ScheduleMemberRecommendationStats,
  type ScheduleMemberPickerMember,
} from "./scheduleMemberPickerUtils";
import { servingFrequencyTargetReached } from "../memberPreferences";

export type AutoFillEntry = {
  occurrenceId: string;
  columnKey: string;
  positionId: string;
  memberId: string;
};

export type AutoFillSlot = {
  occurrenceId: string;
  columnKey: string;
};

export type AutoFillPlan = {
  entries: AutoFillEntry[];
  unfilledSlots: AutoFillSlot[];
};

export type BuildAutoFillPlanArgs = {
  /** Chronological, matches how spacing/distance is interpreted elsewhere. */
  occurrences: { occurrenceId: string; startsAt?: string }[];
  columns: ScheduleSlotColumn[];
  requirementsByOccurrence: Map<string, PositionRequirement[]>;
  /** The schedule's current (persisted) assignments — never mutated here. */
  assignments: TeamScheduleAssignments | undefined;
  members: TeamRosterMember[];
  positions: TeamPosition[];
  qualificationLevels: TeamQualificationLevel[];
  duplicateFirstNames: Set<string>;
  /** Existing hard-block check (archived / not on team / positionIds / blockout / already assigned per persisted state). */
  getAssignmentIssue: (
    memberId: string,
    occurrenceId: string,
    positionId: string,
  ) => string;
  /**
   * Existing soft warning (e.g. marked unavailable on intake) — soft for the
   * manual picker, but treated as a hard block here (see isBlockedForAutoFill
   * below): auto-fill never surfaces the warning for review, so it must not
   * silently place someone who raised it.
   */
  getServiceAvailabilityWarning: (memberId: string, occurrenceId: string) => string;
  /** Existing cross-team double-booking check. Auto-fill excludes these outright rather than confirming, unlike interactive assignment. */
  getCrossTeamConflictWarning: (memberId: string, occurrenceId: string) => string;
};

type AutoFillCandidateRowsArgs = {
  members: TeamRosterMember[];
  positionId: string;
  occurrenceId: string;
  duplicateFirstNames: Set<string>;
  usedMemberIds: Set<string>;
  excludeMemberIds?: string[];
  getAssignmentIssue: (memberId: string, occurrenceId: string, positionId: string) => string;
  getServiceAvailabilityWarning: (memberId: string, occurrenceId: string) => string;
  getCrossTeamConflictWarning: (memberId: string, occurrenceId: string) => string;
  recommendationStats?: Map<string, ScheduleMemberRecommendationStats>;
  includeUnqualifiedMembers?: boolean;
};

/** One hard eligibility boundary for Auto-fill and replacement recommendations. */
export const getAutoFillCandidateIssue = ({
  memberId,
  occurrenceId,
  positionId,
  usedMemberIds,
  getAssignmentIssue,
  getServiceAvailabilityWarning,
  getCrossTeamConflictWarning,
}: Pick<AutoFillCandidateRowsArgs, "occurrenceId" | "positionId" | "usedMemberIds" | "getAssignmentIssue" | "getServiceAvailabilityWarning" | "getCrossTeamConflictWarning"> & { memberId: string }) =>
  getAssignmentIssue(memberId, occurrenceId, positionId) ||
  (usedMemberIds.has(memberId) ? "Already assigned in this service" : "") ||
  (getCrossTeamConflictWarning(memberId, occurrenceId) ? "Cross-team conflict" : "") ||
  getServiceAvailabilityWarning(memberId, occurrenceId);

/** The manual picker's existing order with Auto-fill's hard eligibility rules. */
export const buildAutoFillCandidateRows = ({
  members,
  positionId,
  occurrenceId,
  duplicateFirstNames,
  usedMemberIds,
  excludeMemberIds = [],
  getAssignmentIssue,
  getServiceAvailabilityWarning,
  getCrossTeamConflictWarning,
  recommendationStats,
  includeUnqualifiedMembers = false,
}: AutoFillCandidateRowsArgs): ScheduleMemberPickerMember[] => {
  const excluded = new Set(excludeMemberIds);
  return buildScheduleMemberPickerMembers({
    members: members.filter((member) => !excluded.has(member.memberId)),
    positionId,
    assignmentQuery: "",
    currentPrimaryMemberId: "",
    hasPrimaryAssignee: false,
    duplicateFirstNames,
    getIssue: (memberId) => getAutoFillCandidateIssue({
      memberId,
      occurrenceId,
      positionId,
      usedMemberIds,
      getAssignmentIssue,
      getServiceAvailabilityWarning,
      getCrossTeamConflictWarning,
    }),
    recommendationStats,
    filterByQuery: false,
    includeUnqualifiedMembers,
  });
};

export type ReplacementCandidateRecommendation = {
  member: TeamRosterMember;
  availabilityAnswer: "available" | "unavailable" | undefined;
  lastServedDate?: string;
  assignmentCount: number;
  servingFrequencyTargetReached?: boolean;
  desiresPosition: boolean;
};

export type ReplacementCandidateReviewOption = ReplacementCandidateRecommendation & {
  recommendationEligible: boolean;
  manualAssignmentAllowed: boolean;
  issue: string;
  qualificationStatus?: string;
};

export type ReplacementCandidateReview = {
  recommended: ReplacementCandidateReviewOption[];
  reviewOnly: ReplacementCandidateReviewOption[];
};

/**
 * Builds a bounded, ranked advisory list using Auto-fill's existing eligibility
 * and picker ordering. The returned candidates are snapshots; callers must
 * still use the normal assignment or invitation action, which revalidates.
 */
const buildReplacementCandidateReviewRows = ({
  occurrence,
  column,
  columns,
  requirements,
  assignments,
  occurrences,
  members,
  positions,
  qualificationLevels,
  duplicateFirstNames,
  getAssignmentIssue,
  getServiceAvailabilityWarning,
  getAvailabilityAnswer,
  getCrossTeamConflictWarning,
  getLastServedDate,
  originalMemberId,
}: {
  occurrence: { occurrenceId: string; startsAt?: string };
  column: ScheduleSlotColumn;
  columns: ScheduleSlotColumn[];
  requirements: PositionRequirement[];
  assignments: TeamScheduleAssignments | undefined;
  occurrences: { occurrenceId: string; startsAt?: string }[];
  members: TeamRosterMember[];
  positions: TeamPosition[];
  qualificationLevels: TeamQualificationLevel[];
  duplicateFirstNames: Set<string>;
  getAssignmentIssue: (memberId: string, occurrenceId: string, positionId: string) => string;
  getServiceAvailabilityWarning: (memberId: string, occurrenceId: string) => string;
  getAvailabilityAnswer: (memberId: string, occurrenceId: string) => "available" | "unavailable" | undefined;
  getCrossTeamConflictWarning: (memberId: string, occurrenceId: string) => string;
  getLastServedDate: (memberId: string) => string | undefined;
  originalMemberId: string;
}): ReplacementCandidateReviewOption[] => {
  const occurrenceIndex = occurrences.findIndex((item) => item.occurrenceId === occurrence.occurrenceId);
  const occurrenceDate = occurrence.startsAt ? new Date(occurrence.startsAt) : undefined;
  const targetDate = occurrenceDate && !Number.isNaN(occurrenceDate.getTime()) ? occurrenceDate : undefined;
  const assignedCount = new Map<string, number>();
  const nearestDistance = new Map<string, number>();
  const assignedDates = new Map<string, Date[]>();
  occurrences.forEach((item, index) => {
    const row = assignments?.[item.occurrenceId] || {};
    const date = item.startsAt ? new Date(item.startsAt) : undefined;
    const validDate = date && !Number.isNaN(date.getTime()) ? date : undefined;
    Object.values(row).forEach((cell) => {
      getCellMemberIds(cell).forEach((memberId) => {
        assignedCount.set(memberId, (assignedCount.get(memberId) || 0) + 1);
        if (occurrenceIndex >= 0) {
          const distance = Math.abs(index - occurrenceIndex);
          nearestDistance.set(memberId, Math.min(nearestDistance.get(memberId) ?? Infinity, distance));
        }
        if (validDate) {
          const dates = assignedDates.get(memberId) || [];
          dates.push(validDate);
          assignedDates.set(memberId, dates);
        }
      });
    });
  });
  const stats = new Map<string, ScheduleMemberRecommendationStats>();
  const siblingIds = columns
    .filter((item) => item.positionId === column.positionId && item.columnKey !== column.columnKey)
    .map((item) => getCellPrimaryMemberId(assignments?.[occurrence.occurrenceId]?.[item.columnKey]))
    .filter((memberId): memberId is string => Boolean(memberId));
  const position = positions.find((item) => item.positionId === column.positionId);
  const levelBalanceBoost = position
    ? computeLevelBalanceBoost({
        position,
        requiredCountForOccurrence: getRequiredCount(requirements, column.positionId),
        siblingAssignedMemberIds: siblingIds,
        members,
        qualificationLevels,
      })
    : new Map<string, boolean>();
  members.forEach((member) => {
    stats.set(member.memberId, {
      assignmentCount: assignedCount.get(member.memberId) || 0,
      nearestAssignmentDistance: nearestDistance.get(member.memberId) ?? null,
      servingFrequencyTargetReached: servingFrequencyTargetReached({
        servingFrequency: member.servingFrequency,
        occurrenceDate: targetDate,
        assignedDates: assignedDates.get(member.memberId) || [],
      }),
      levelBalanceBoost: levelBalanceBoost.get(member.memberId),
    });
  });
  const usedMemberIds = new Set(
    Object.entries(assignments?.[occurrence.occurrenceId] || {})
      .filter(([cellKey]) => cellKey !== column.columnKey)
      .flatMap(([, cell]) => getCellMemberIds(cell)),
  );
  const rows = buildAutoFillCandidateRows({
    members,
    positionId: column.positionId,
    occurrenceId: occurrence.occurrenceId,
    duplicateFirstNames,
    usedMemberIds,
    excludeMemberIds: [originalMemberId],
    getAssignmentIssue,
    getServiceAvailabilityWarning,
    getCrossTeamConflictWarning,
    recommendationStats: stats,
  });
  const qualificationAreaId = position?.qualificationAreaId;
  return rows.map((row) => {
    const qualifications = (row.member.qualifications || []).filter((qualification) =>
      qualification.areaId === qualificationAreaId,
    );
    const inTraining = qualifications.some((qualification) => qualification.status === "in_training");
    const completedLevel = qualifications
      .filter((qualification) => qualification.status === "completed")
      .map((qualification) => qualification.levelId
        ? qualificationLevels.find((level) => level.levelId === qualification.levelId)
        : undefined)
      .filter((level): level is TeamQualificationLevel => Boolean(level))
      .sort((left, right) => right.rank - left.rank)[0];
    const expired = qualifications.some((qualification) => qualification.status === "expired");
    const issue = row.issue || "";
    const getAssignmentIssueText = getAssignmentIssue(row.member.memberId, occurrence.occurrenceId, column.positionId);
    return {
      member: row.member,
      availabilityAnswer: getAvailabilityAnswer(row.member.memberId, occurrence.occurrenceId),
      lastServedDate: getLastServedDate(row.member.memberId),
      assignmentCount: row.recommendationStats?.assignmentCount || 0,
      servingFrequencyTargetReached: row.recommendationStats?.servingFrequencyTargetReached,
      desiresPosition: row.desiresPosition,
      recommendationEligible: row.eligible,
      manualAssignmentAllowed: !getManualScheduleAssignmentIssue(getAssignmentIssueText),
      issue,
      qualificationStatus: inTraining
        ? "In training"
        : completedLevel?.name || (expired ? "Qualification expired" : undefined),
    };
  });
};

export const buildReplacementCandidateRecommendations = (args: {
  occurrence: { occurrenceId: string; startsAt?: string };
  column: ScheduleSlotColumn;
  columns: ScheduleSlotColumn[];
  requirements: PositionRequirement[];
  assignments: TeamScheduleAssignments | undefined;
  occurrences: { occurrenceId: string; startsAt?: string }[];
  members: TeamRosterMember[];
  positions: TeamPosition[];
  qualificationLevels: TeamQualificationLevel[];
  duplicateFirstNames: Set<string>;
  getAssignmentIssue: (memberId: string, occurrenceId: string, positionId: string) => string;
  getServiceAvailabilityWarning: (memberId: string, occurrenceId: string) => string;
  getAvailabilityAnswer: (memberId: string, occurrenceId: string) => "available" | "unavailable" | undefined;
  getCrossTeamConflictWarning: (memberId: string, occurrenceId: string) => string;
  getLastServedDate: (memberId: string) => string | undefined;
  originalMemberId: string;
  limit?: number;
}): ReplacementCandidateRecommendation[] => buildReplacementCandidateReviewRows(args)
  .filter((row) => row.recommendationEligible)
  .slice(0, Math.max(0, args.limit ?? 5));

export const buildReplacementCandidateReview = (args: {
  occurrence: { occurrenceId: string; startsAt?: string };
  column: ScheduleSlotColumn;
  columns: ScheduleSlotColumn[];
  requirements: PositionRequirement[];
  assignments: TeamScheduleAssignments | undefined;
  occurrences: { occurrenceId: string; startsAt?: string }[];
  members: TeamRosterMember[];
  positions: TeamPosition[];
  qualificationLevels: TeamQualificationLevel[];
  duplicateFirstNames: Set<string>;
  getAssignmentIssue: (memberId: string, occurrenceId: string, positionId: string) => string;
  getServiceAvailabilityWarning: (memberId: string, occurrenceId: string) => string;
  getAvailabilityAnswer: (memberId: string, occurrenceId: string) => "available" | "unavailable" | undefined;
  getCrossTeamConflictWarning: (memberId: string, occurrenceId: string) => string;
  getLastServedDate: (memberId: string) => string | undefined;
  originalMemberId: string;
  limit?: number;
  reviewLimit?: number;
}): ReplacementCandidateReview => {
  const rows = buildReplacementCandidateReviewRows(args);
  return {
    recommended: rows.filter((row) => row.recommendationEligible).slice(0, Math.max(0, args.limit ?? 5)),
    reviewOnly: rows.filter((row) => !row.recommendationEligible).slice(0, Math.max(0, args.reviewLimit ?? 3)),
  };
};

/**
 * Fill every empty slot in a schedule using the same recommendation ranking
 * as the manual "Recommended" picker (eligibility, fairness, spacing, level
 * balance, desired position), greedily and occurrence-by-occurrence. Within
 * an occurrence, the scarcest positions (fewest eligible, not-yet-used
 * candidates) are filled first so a rare position doesn't lose its only
 * eligible person to a well-supplied one filled earlier. Slots with no
 * eligible candidate are left empty and reported in `unfilledSlots` for the
 * scheduler to finish by hand — there is no backtracking or swap repair.
 *
 * On top of that shared ranking, this also hard-avoids picking someone for
 * back-to-back occurrences (see the `nearestAssignmentDistance !== 1` check
 * below) whenever a non-adjacent alternative exists, even if the ranking
 * would otherwise prefer them on fairness grounds.
 */
export const buildAutoFillPlan = ({
  occurrences,
  columns,
  requirementsByOccurrence,
  assignments,
  members,
  positions,
  qualificationLevels,
  duplicateFirstNames,
  getAssignmentIssue,
  getServiceAvailabilityWarning,
  getCrossTeamConflictWarning,
}: BuildAutoFillPlanArgs): AutoFillPlan => {
  const positionById = new Map(positions.map((position) => [position.positionId, position]));
  const occurrenceIndexById = new Map(
    occurrences.map((occurrence, index) => [occurrence.occurrenceId, index]),
  );

  // Fairness/spacing state, seeded from the schedule as it exists today and
  // updated as picks are made through the pass.
  const runningAssignmentCount = new Map<string, number>();
  members.forEach((member) => {
    runningAssignmentCount.set(
      member.memberId,
      countScheduleAssignmentsForMember(assignments, member.memberId),
    );
  });
  const assignedOccurrenceIndices = new Map<string, number[]>();
  const assignedDates = new Map<string, Date[]>();
  const usedInOccurrence = new Map<string, Set<string>>();
  occurrences.forEach((occurrence) => {
    const row = assignments?.[occurrence.occurrenceId];
    const used = new Set<string>();
    usedInOccurrence.set(occurrence.occurrenceId, used);
    if (!row) return;
    const occurrenceIndex = occurrenceIndexById.get(occurrence.occurrenceId) ?? 0;
    const occurrenceDate = occurrence.startsAt
      ? new Date(occurrence.startsAt)
      : undefined;
    Object.values(row).forEach((cell) => {
      getCellMemberIds(cell).forEach((memberId) => {
        used.add(memberId);
        const indices = assignedOccurrenceIndices.get(memberId) || [];
        indices.push(occurrenceIndex);
        assignedOccurrenceIndices.set(memberId, indices);
        if (occurrenceDate && !Number.isNaN(occurrenceDate.getTime())) {
          const dates = assignedDates.get(memberId) || [];
          dates.push(occurrenceDate);
          assignedDates.set(memberId, dates);
        }
      });
    });
  });

  const entries: AutoFillEntry[] = [];
  const unfilledSlots: AutoFillSlot[] = [];

  occurrences.forEach((occurrence) => {
    const occurrenceId = occurrence.occurrenceId;
    const requirements = requirementsByOccurrence.get(occurrenceId);
    const occurrenceAssignments = assignments?.[occurrenceId] || {};
    const used = usedInOccurrence.get(occurrenceId) || new Set<string>();
    const occurrenceIndex = occurrenceIndexById.get(occurrenceId) ?? 0;
    const occurrenceDate = occurrence.startsAt
      ? new Date(occurrence.startsAt)
      : undefined;

    const emptyColumns = columns.filter(
      (column) =>
        column.slot < getRequiredCount(requirements, column.positionId) &&
        !getCellPrimaryMemberId(occurrenceAssignments[column.columnKey]),
    );
    if (emptyColumns.length === 0) return;

    // Auto-fill's hard-block check for one candidate/position in this
    // occurrence: the usual eligibility rules, plus (unlike the manual
    // picker) a service-availability warning is treated as disqualifying.
    // The manual picker can show that warning live and let a human decide to
    // proceed anyway; a one-click bulk fill has no one in the loop to see it,
    // and nothing in the grid shows the warning after the cell is filled — so
    // silently placing someone who marked themselves unavailable would be an
    // invisible, unreviewable surprise. Leaving the slot unfilled instead
    // routes it into the normal "assign this one by hand" path.
    // Fill the scarcest (hardest to staff) positions in this occurrence first.
    const scarcity = (column: ScheduleSlotColumn) =>
      buildAutoFillCandidateRows({
        members,
        positionId: column.positionId,
        occurrenceId,
        duplicateFirstNames,
        usedMemberIds: used,
        getAssignmentIssue,
        getServiceAvailabilityWarning,
        getCrossTeamConflictWarning,
      }).filter((row) => row.eligible).length;
    const orderedColumns = [...emptyColumns].sort((a, b) => scarcity(a) - scarcity(b));

    orderedColumns.forEach((column) => {
      const position = positionById.get(column.positionId);
      const requiredCount = getRequiredCount(requirements, column.positionId);

      const siblingAssignedMemberIds = columns
        .filter(
          (sibling) =>
            sibling.positionId === column.positionId &&
            sibling.columnKey !== column.columnKey &&
            sibling.slot < requiredCount,
        )
        .map((sibling) => getCellPrimaryMemberId(occurrenceAssignments[sibling.columnKey]))
        .filter((memberId): memberId is string => Boolean(memberId))
        .concat(
          entries
            .filter(
              (entry) =>
                entry.occurrenceId === occurrenceId &&
                entry.positionId === column.positionId &&
                entry.columnKey !== column.columnKey,
            )
            .map((entry) => entry.memberId),
        );

      const levelBoosts = position
        ? computeLevelBalanceBoost({
            position,
            requiredCountForOccurrence: requiredCount,
            siblingAssignedMemberIds,
            members,
            qualificationLevels,
          })
        : new Map<string, boolean>();

      const recommendationStats = new Map<string, ScheduleMemberRecommendationStats>();
      members.forEach((member) => {
        const indices = assignedOccurrenceIndices.get(member.memberId) || [];
        const nearestAssignmentDistance = indices.length
          ? Math.min(...indices.map((index) => Math.abs(index - occurrenceIndex)))
          : null;
        recommendationStats.set(member.memberId, {
          assignmentCount: runningAssignmentCount.get(member.memberId) || 0,
          nearestAssignmentDistance,
          servingFrequencyTargetReached: servingFrequencyTargetReached({
            servingFrequency: member.servingFrequency,
            occurrenceDate:
              occurrenceDate && !Number.isNaN(occurrenceDate.getTime())
                ? occurrenceDate
                : undefined,
            assignedDates: assignedDates.get(member.memberId) || [],
          }),
          levelBalanceBoost: levelBoosts.get(member.memberId),
        });
      });

      const rows = buildAutoFillCandidateRows({
        members,
        positionId: column.positionId,
        occurrenceId,
        duplicateFirstNames,
        usedMemberIds: used,
        getAssignmentIssue,
        getServiceAvailabilityWarning,
        getCrossTeamConflictWarning,
        recommendationStats,
      });

      // After serving preference, the shared ranking checks fairness (fewest
      // total assignments) before spacing. Someone significantly behind on
      // overall assignments can therefore still rank first immediately after
      // being picked and land on consecutive occurrences. The manual picker
      // has a human reviewing "Recommended" before confirming; auto-fill has
      // no one reviewing it, so it must not do this on its own. Skip straight
      // past anyone who'd be back-to-back (the immediately adjacent
      // occurrence) as long as a non-adjacent eligible alternative exists.
      const eligibleRows = rows.filter((row) => row.eligible);
      const picked =
        eligibleRows.find((row) => row.recommendationStats?.nearestAssignmentDistance !== 1) ??
        eligibleRows[0];
      if (!picked) {
        unfilledSlots.push({ occurrenceId, columnKey: column.columnKey });
        return;
      }

      const memberId = picked.member.memberId;
      entries.push({ occurrenceId, columnKey: column.columnKey, positionId: column.positionId, memberId });
      used.add(memberId);
      runningAssignmentCount.set(memberId, (runningAssignmentCount.get(memberId) || 0) + 1);
      const indices = assignedOccurrenceIndices.get(memberId) || [];
      indices.push(occurrenceIndex);
      assignedOccurrenceIndices.set(memberId, indices);
      if (occurrenceDate && !Number.isNaN(occurrenceDate.getTime())) {
        const dates = assignedDates.get(memberId) || [];
        dates.push(occurrenceDate);
        assignedDates.set(memberId, dates);
      }
    });
  });

  return { entries, unfilledSlots };
};
