import type {
  PositionRequirement,
  TeamRosterMember,
  TeamScheduleCellAssignment,
  TeamScheduleShadowKind,
} from "../../../api/authTypes";
import {
  getCellPrimaryMemberId,
  getCellShadowAssignments,
  scheduleMemberName,
  shadowKindLabel,
} from "../teamsUtils";
import {
  isOccurrenceStaffingSlot,
  type ScheduleSlotColumn,
} from "./scheduleRequirements";

/** A single assigned person on a position, primary slot or shadow. */
export type OccurrenceSummaryMember = {
  memberId: string;
  name: string;
  kind: "primary" | TeamScheduleShadowKind;
};

export type OccurrenceSummaryPosition = {
  positionId: string;
  name: string;
  groupId?: string;
  categoryId?: string | null;
  /** Staffing target for this position on the occurrence (baseline + added slots). */
  requiredCount: number;
  /** Primary assignees first (in slot order), then shadows. */
  members: OccurrenceSummaryMember[];
};

/**
 * Positions clustered for display/export. Stable category IDs define migrated
 * groups; legacy group labels remain a display-only fallback during cutover.
 */
export type OccurrenceSummaryGroup = {
  key: string;
  positions: OccurrenceSummaryPosition[];
};

export const OCCURRENCE_EMPTY_SLOT_LABEL = "TBD";

/**
 * Collapse the per-slot schedule columns into per-position assignment summaries
 * for one occurrence, resolving member names and grouping by position group.
 * Includes baseline requirement slots and any occurrence-added
 * `additionalPositionSlots`.
 */
export const buildOccurrenceSummaryGroups = ({
  columns,
  requirements,
  assignmentsRow,
  members,
  duplicateFirstNames,
  additionalSlotKeys,
}: {
  columns: ScheduleSlotColumn[];
  requirements: PositionRequirement[] | undefined;
  assignmentsRow: Record<string, TeamScheduleCellAssignment> | undefined;
  members: TeamRosterMember[];
  duplicateFirstNames: Set<string>;
  additionalSlotKeys?: ReadonlySet<string> | readonly string[];
}): OccurrenceSummaryGroup[] => {
  const memberById = new Map(
    members.map((member) => [member.memberId, member]),
  );
  const nameOf = (memberId: string) =>
    scheduleMemberName(memberById.get(memberId), duplicateFirstNames);

  const seen = new Set<string>();
  const positions: OccurrenceSummaryPosition[] = [];
  for (const column of columns) {
    if (seen.has(column.positionId)) continue;
    seen.add(column.positionId);

    const staffingColumns = columns.filter(
      (candidate) =>
        candidate.positionId === column.positionId &&
        isOccurrenceStaffingSlot(candidate, requirements, additionalSlotKeys),
    );
    if (staffingColumns.length === 0) continue;

    const primaries: OccurrenceSummaryMember[] = [];
    const shadows: OccurrenceSummaryMember[] = [];
    staffingColumns.forEach((slotColumn) => {
      const cell = assignmentsRow?.[slotColumn.columnKey];
      const primaryId = getCellPrimaryMemberId(cell);
      if (primaryId) {
        primaries.push({
          memberId: primaryId,
          name: nameOf(primaryId),
          kind: "primary",
        });
      }
      getCellShadowAssignments(cell).forEach((shadow) => {
        shadows.push({
          memberId: shadow.memberId,
          name: nameOf(shadow.memberId),
          kind: shadow.kind,
        });
      });
    });

    positions.push({
      positionId: column.positionId,
      name: column.position.name,
      groupId: column.position.categoryName || column.position.groupId,
      categoryId: column.position.categoryId,
      requiredCount: staffingColumns.length,
      members: [...primaries, ...shadows],
    });
  }

  const groups: OccurrenceSummaryGroup[] = [];
  positions.forEach((position) => {
    const key = position.categoryId
      ? `category:${position.categoryId}`
      : position.groupId
        ? `legacy-group:${position.groupId}`
      : `solo:${position.positionId}`;
    const last = groups[groups.length - 1];
    // Display names can change; the stable identity controls migrated groups.
    if (last && last.key === key && (position.categoryId || position.groupId)) {
      last.positions.push(position);
    } else {
      groups.push({ key, positions: [position] });
    }
  });
  return groups;
};

/** "Kevin" for a primary, "Sam (shadow)" / "Sam (reverse shadow)" for a shadow. */
export const formatSummaryMemberToken = (member: OccurrenceSummaryMember) =>
  member.kind === "primary"
    ? member.name
    : `${member.name} (${shadowKindLabel(member.kind).toLowerCase()})`;

export const formatOccurrencePositionLine = (
  position: OccurrenceSummaryPosition,
) => {
  const tokens = position.members.map(formatSummaryMemberToken);
  return `${position.name}: ${tokens.length ? tokens.join(", ") : OCCURRENCE_EMPTY_SLOT_LABEL}`;
};

export const formatOccurrenceDateLabel = (startsAt: string, timeZone = "UTC") =>
  new Date(startsAt).toLocaleString(undefined, {
    timeZone,
    weekday: "short",
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });

/**
 * Render the WhatsApp-friendly schedule message: a title line, a blank line,
 * then one line per position.
 */
export const formatOccurrenceMessage = ({
  startsAt,
  groups,
  timeZone = "UTC",
}: {
  startsAt: string;
  groups: OccurrenceSummaryGroup[];
  timeZone?: string;
}): string => {
  const lines: string[] = [
    `Schedule for ${formatOccurrenceDateLabel(startsAt, timeZone)}`,
    "",
  ];
  groups.forEach((group) => {
    group.positions.forEach((position) => {
      lines.push(formatOccurrencePositionLine(position));
    });
  });
  return lines.join("\n");
};
