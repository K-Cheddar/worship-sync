import type {
  PositionRequirement,
  TeamPosition,
  TeamScheduleCellAssignment,
  TeamScheduleOccurrence,
  TeamService,
} from "../../../api/authTypes";
import {
  readAssignmentResponse,
  readCellPrimaryMemberId,
  type TeamScheduleAssignmentResponse,
} from "./scheduleResponseState";

/**
 * Schedule slot keying + position-requirement resolution.
 *
 * Every assignment uses an explicit slot key: `${positionId}::${slot}`.
 * Slot 0 is explicit too, so malformed or bare ids fail fast instead of being
 * treated as legacy data.
 */
export const SLOT_KEY_SEPARATOR = "::";

export const makeSlotKey = (positionId: string, slot: number): string =>
  `${positionId}${SLOT_KEY_SEPARATOR}${slot}`;

export const parseSlotKey = (
  key: string,
): { positionId: string; slot: number } | null => {
  const raw = String(key ?? "");
  const idx = raw.lastIndexOf(SLOT_KEY_SEPARATOR);
  if (idx === -1) return null;
  const base = raw.slice(0, idx);
  const slot = Number.parseInt(raw.slice(idx + SLOT_KEY_SEPARATOR.length), 10);
  if (!base || !Number.isInteger(slot) || slot < 0) {
    return null;
  }
  return { positionId: base, slot };
};

/** Drop blank/zero entries and dedupe by position. */
export const sanitizePositionRequirements = (
  value?: PositionRequirement[] | null,
): PositionRequirement[] => {
  if (!Array.isArray(value)) return [];
  const byPosition = new Map<string, PositionRequirement>();
  for (const req of value) {
    const positionId = String(req?.positionId || "").trim();
    if (!positionId) continue;
    const count = Math.floor(Number(req?.count));
    if (!Number.isFinite(count) || count < 1) continue;
    const minLevelId = req?.minLevelId ? String(req.minLevelId) : undefined;
    byPosition.set(positionId, {
      positionId,
      count,
      ...(minLevelId ? { minLevelId } : {}),
    });
  }
  return [...byPosition.values()];
};

/**
 * Resolve the position requirements that apply to one occurrence, by precedence:
 *   1. the occurrence's own override
 *   2. the service's default requirements
 *   3. optional legacy fallback: every team position, one slot each
 */
export const resolveOccurrenceRequirements = ({
  occurrence,
  service,
  teamPositionIds,
  fallbackToAllTeamPositions = true,
}: {
  occurrence?: Pick<TeamScheduleOccurrence, "positionRequirements"> | null;
  service?: Pick<TeamService, "positionRequirements"> | null;
  teamPositionIds: string[];
  /** Keep legacy saved schedules readable; generated periods should pass false. */
  fallbackToAllTeamPositions?: boolean;
}): PositionRequirement[] => {
  // Requirements can reference positions from several teams (a service may be run by
  // more than one team), so scope them to this schedule's team.
  const teamPositionIdSet = new Set(teamPositionIds);
  const scope = (reqs: PositionRequirement[]) =>
    reqs.filter((req) => teamPositionIdSet.has(req.positionId));
  const occurrenceRequirements = sanitizePositionRequirements(
    occurrence?.positionRequirements,
  );
  if (occurrenceRequirements.length) return scope(occurrenceRequirements);
  const serviceRequirements = sanitizePositionRequirements(
    service?.positionRequirements,
  );
  if (serviceRequirements.length) return scope(serviceRequirements);
  return fallbackToAllTeamPositions
    ? teamPositionIds.map((positionId) => ({ positionId, count: 1 }))
    : [];
};

/** How many slots a position needs for a given requirement set. */
export const getRequiredCount = (
  requirements: PositionRequirement[] | undefined,
  positionId: string,
): number =>
  requirements?.find((req) => req.positionId === positionId)?.count ?? 0;

export type ScheduleSlotColumn = {
  /** Storage/assignment key: makeSlotKey(positionId, slot). */
  columnKey: string;
  position: Pick<
    TeamPosition,
    "positionId" | "name" | "icon" | "groupId" | "archivedAt"
  >;
  positionId: string;
  /** 0-based slot index within the position. */
  slot: number;
  /** Max slots needed for this position across the whole schedule. */
  totalSlots: number;
  label: string;
};

export type OccurrenceFill = {
  filled: number;
  /** Baseline required primary slots for this occurrence. */
  required: number;
  /** Filled slots whose holder has accepted. Subset of `filled`. */
  accepted: number;
  /** Slots with a primary holder who has not responded. Subset of `filled`. */
  awaitingResponse: number;
  /** Staffing slots without a primary holder. */
  unassigned: number;
  /** Staffing slots whose primary holder declined — assigned, but not covered. */
  declined: number;
};

export type SchedulePrimaryAssignmentStatus =
  | "unassigned"
  | "declined"
  | "awaiting-response"
  | "accepted";

export type ScheduleAssignmentFilter =
  | "all"
  | "open"
  | SchedulePrimaryAssignmentStatus;

/** Status always belongs to the current primary holder; shadows do not staff a slot. */
export const getPrimaryAssignmentStatus = (
  assignment: TeamScheduleCellAssignment | string | undefined,
  responseRecord: TeamScheduleAssignmentResponse | undefined,
): SchedulePrimaryAssignmentStatus => {
  const memberId = readCellPrimaryMemberId(assignment);
  if (!memberId) return "unassigned";
  const response = readAssignmentResponse(responseRecord, memberId);
  if (response === "accepted") return "accepted";
  if (response === "declined") return "declined";
  return "awaiting-response";
};

/** Core requirements exclude optional slots enabled for an individual date. */
export const isRequiredOccurrenceSlot = (
  column: Pick<ScheduleSlotColumn, "positionId" | "slot">,
  requirements: PositionRequirement[] | undefined,
): boolean => column.slot < getRequiredCount(requirements, column.positionId);

/** Shared status-filter semantics for the toolbar, grid, and service board. */
export const matchesScheduleAssignmentFilter = (
  filter: ScheduleAssignmentFilter,
  status: SchedulePrimaryAssignmentStatus,
  isStaffingSlot: boolean,
): boolean => {
  if (filter === "all") return true;
  if (!isStaffingSlot) return false;
  if (filter === "open") {
    return status === "unassigned" || status === "declined";
  }
  return status === filter;
};

const additionalSlotKeySet = (
  additionalSlotKeys?: ReadonlySet<string> | readonly string[],
): ReadonlySet<string> | null => {
  if (!additionalSlotKeys) return null;
  return additionalSlotKeys instanceof Set
    ? additionalSlotKeys
    : new Set(additionalSlotKeys);
};

/**
 * Whether a slot counts as a staffing need for one occurrence: a baseline
 * requirement slot, or a slot the scheduler explicitly added for this date via
 * `additionalPositionSlots`. Same guard the grid, board, and Who's Serving
 * summary use when deciding a cell is in play.
 */
export const isOccurrenceStaffingSlot = (
  column: Pick<ScheduleSlotColumn, "columnKey" | "positionId" | "slot">,
  requirements: PositionRequirement[] | undefined,
  additionalSlotKeys?: ReadonlySet<string> | readonly string[],
): boolean => {
  if (column.slot < getRequiredCount(requirements, column.positionId)) {
    return true;
  }
  const keys = additionalSlotKeySet(additionalSlotKeys);
  return Boolean(keys?.has(column.columnKey));
};

/**
 * How many staffing slots an occurrence has and how many are filled. Counts
 * baseline requirement slots and occurrence-added `additionalPositionSlots`
 * with the same enablement guard the grid and board render with, so every
 * schedule layout shows an identical fill indicator.
 *
 * **A declined slot is not filled.** Before accept/decline existed, "assigned"
 * and "covered" were the same thing. They are not any more, and counting a
 * decline as filled is worse than counting nothing — an owner scanning for gaps
 * would skip the one service that actually has one. A *pending* slot still
 * counts: someone is on it, there is just no confirmation yet, which `accepted`
 * reports separately.
 */
export const computeOccurrenceFill = (
  columns: ScheduleSlotColumn[],
  requirements: PositionRequirement[] | undefined,
  assignmentsForOccurrence:
    | Record<string, TeamScheduleCellAssignment>
    | undefined,
  responsesForOccurrence?: Record<string, TeamScheduleAssignmentResponse>,
  additionalSlotKeys?: ReadonlySet<string> | readonly string[],
): OccurrenceFill => {
  let filled = 0;
  let required = 0;
  let accepted = 0;
  let awaitingResponse = 0;
  let unassigned = 0;
  let declined = 0;
  const additionalKeys = additionalSlotKeySet(additionalSlotKeys);
  columns.forEach((column) => {
    if (!isOccurrenceStaffingSlot(column, requirements, additionalKeys || undefined)) return;
    required += 1;
    const status = getPrimaryAssignmentStatus(
      assignmentsForOccurrence?.[column.columnKey],
      responsesForOccurrence?.[column.columnKey],
    );
    switch (status) {
      case "unassigned":
        unassigned += 1;
        return;
      case "declined":
        declined += 1;
        return;
      case "accepted":
        accepted += 1;
        filled += 1;
        return;
      case "awaiting-response":
        awaitingResponse += 1;
        filled += 1;
        return;
    }
  });
  return { filled, required, accepted, awaitingResponse, unassigned, declined };
};

/** Sum occurrence-level fill data without changing grouped-service identity. */
export const aggregateOccurrenceFill = (
  occurrences: Iterable<OccurrenceFill>,
): OccurrenceFill => {
  const total: OccurrenceFill = {
    filled: 0,
    required: 0,
    accepted: 0,
    awaitingResponse: 0,
    unassigned: 0,
    declined: 0,
  };
  for (const fill of occurrences) {
    total.filled += fill.filled;
    total.required += fill.required;
    total.accepted += fill.accepted;
    total.awaitingResponse += fill.awaitingResponse;
    total.unassigned += fill.unassigned;
    total.declined += fill.declined;
  }
  return total;
};

/**
 * Build the union of slot columns across every occurrence. A position gets as many
 * columns as the largest core requirement, plus any additional slots actually
 * added to a date. Unused positions intentionally stay out of view.
 * Column order follows the
 * team's position order, with any extra required positions appended.
 */
export const buildScheduleColumns = ({
  occurrences,
  requirementsByOccurrence,
  additionalPositionSlots,
  positions,
  teamPositionIds,
}: {
  occurrences: { occurrenceId: string }[];
  requirementsByOccurrence: Map<string, PositionRequirement[]>;
  additionalPositionSlots?: Record<string, string[]>;
  positions: Pick<
    TeamPosition,
    "positionId" | "name" | "icon" | "groupId" | "archivedAt"
  >[];
  teamPositionIds: string[];
}): ScheduleSlotColumn[] => {
  const maxCountByPosition = new Map<string, number>();
  occurrences.forEach((occurrence) => {
    const requirements =
      requirementsByOccurrence.get(occurrence.occurrenceId) || [];
    requirements.forEach((req) => {
      maxCountByPosition.set(
        req.positionId,
        Math.max(maxCountByPosition.get(req.positionId) || 0, req.count),
      );
    });
    const requirementByPosition = new Map(
      requirements.map((requirement) => [requirement.positionId, requirement]),
    );
    (additionalPositionSlots?.[occurrence.occurrenceId] || []).forEach(
      (slotKey) => {
        const slot = parseSlotKey(slotKey);
        const requirement = slot && requirementByPosition.get(slot.positionId);
        if (!slot || slot.slot < (requirement?.count || 0)) {
          return;
        }
        maxCountByPosition.set(
          slot.positionId,
          Math.max(maxCountByPosition.get(slot.positionId) || 0, slot.slot + 1),
        );
      },
    );
  });

  const orderedPositionIds: string[] = [];
  const seen = new Set<string>();
  const pushPosition = (positionId: string) => {
    if (seen.has(positionId) || !maxCountByPosition.has(positionId)) return;
    seen.add(positionId);
    orderedPositionIds.push(positionId);
  };
  teamPositionIds.forEach(pushPosition);
  [...maxCountByPosition.keys()].forEach(pushPosition);

  const positionById = new Map(
    positions.map((position) => [position.positionId, position]),
  );
  const columns: ScheduleSlotColumn[] = [];
  orderedPositionIds.forEach((positionId) => {
    const position = positionById.get(positionId);
    if (!position) return;
    const totalSlots = maxCountByPosition.get(positionId) || 0;
    for (let slot = 0; slot < totalSlots; slot += 1) {
      columns.push({
        columnKey: makeSlotKey(positionId, slot),
        position,
        positionId,
        slot,
        totalSlots,
        label: totalSlots > 1 ? `${position.name} ${slot + 1}` : position.name,
      });
    }
  });
  return columns;
};
