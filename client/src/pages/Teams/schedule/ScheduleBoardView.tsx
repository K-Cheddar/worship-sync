import { useContext, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Users } from "lucide-react";
import Button from "@/components/Button/Button";
import Menu from "@/components/Menu/Menu";
import { cn } from "@/utils/cnHelper";
import type {
  TeamRosterMember,
  TeamScheduleCellAssignment,
  TeamScheduleOccurrence,
} from "../../../api/authTypes";
import {
  formatOccurrenceTiming,
  isOccurrenceToday,
  type SharedOccurrenceTiming,
} from "@/utils/teamScheduleOccurrences";
import type {
  OccurrenceFill,
  ScheduleAssignmentFilter,
  ScheduleSlotColumn,
} from "./scheduleRequirements";
import ScheduleBoardCell from "./ScheduleBoardCell";
import type { TeamScheduleAssignmentResponse } from "./scheduleResponseState";
import type { ServicePlanMicrophone } from "../../../types/servicePlan";
import type { ServiceEquipment } from "../../../types/servicePlan";
import type { ScheduleEquipmentHolder } from "./ScheduleEquipmentSelect";
import ScheduleFillBadge from "./ScheduleFillBadge";
import ScheduleOccurrenceDateButton from "./ScheduleOccurrenceDateButton";
import ScheduleOccurrenceRibbon from "./ScheduleOccurrenceRibbon";
import { ScheduleAssignmentContext } from "./ScheduleAssignmentContext";
import {
  scheduleTodayBorderClassName,
  scheduleUpNextBorderClassName,
} from "./scheduleUtils";

const BOARD_CARD_MIN_WIDTH_PX = 288;
const BOARD_CARD_GAP_PX = 16;

export const getBoardColumnCount = (availableWidth: number, cardCount: number) =>
  Math.max(
    1,
    Math.min(
      Math.max(cardCount, 1),
      Math.floor(
        (availableWidth + BOARD_CARD_GAP_PX) /
        (BOARD_CARD_MIN_WIDTH_PX + BOARD_CARD_GAP_PX),
      ),
    ),
  );

/** The per-occurrence cell data ScheduleBoardView consumes from buildGridCellProps. */
type BoardCellData = {
  occurrenceDate: string;
  slot: number;
  requiredCount: number;
  isSlotEnabled: boolean;
  isAdditionalPosition: boolean;
  assignmentCell?: TeamScheduleCellAssignment;
  assignmentResponse?: TeamScheduleAssignmentResponse;
  isMemberHighlighted: boolean;
  isActiveSlot: boolean;
  justFilled?: boolean;
  isFilterMatch?: boolean;
  allMembers: TeamRosterMember[];
  duplicateFirstNames: Set<string>;
  canEdit: boolean;
  microphones?: ServicePlanMicrophone[];
  microphoneIds?: string[];
  microphoneHolders?: ReadonlyMap<string, ScheduleEquipmentHolder[]>;
  microphonesLoading?: boolean;
  microphonesUnavailable?: boolean;
  savingMicrophone?: boolean;
  onMicrophoneChange?: (microphoneIds: string[]) => void;
  iems?: ServiceEquipment[];
  iemIds?: string[];
  iemHoldersByIem?: ReadonlyMap<string, ScheduleEquipmentHolder[]>;
  savingIem?: boolean;
  onIemChange?: (iemIds: string[]) => void;
  iemLoading?: boolean;
  iemUnavailable?: boolean;
};

type BoardOccurrenceGroup = {
  serviceId: string;
  serviceName: string;
  occurrences: TeamScheduleOccurrence[];
  sharedTiming: SharedOccurrenceTiming;
};

type ScheduleBoardViewProps = {
  groups: BoardOccurrenceGroup[];
  columns: ScheduleSlotColumn[];
  teamName: string;
  timeZone: string;
  canEdit: boolean;
  nextUpcomingOccurrenceId: string | null;
  fillByOccurrence: Map<string, OccurrenceFill>;
  assignmentFilter: ScheduleAssignmentFilter;
  /** Whether this card's positions are shown, including its individual toggle. */
  isExpanded: (occurrenceId: string) => boolean;
  onToggleExpanded: (occurrenceId: string) => void;
  serviceArchivedById: (serviceId: string) => boolean;
  onOpenServiceSummary: (occurrenceId: string) => void;
  getAdditionalPositionOptions: (occurrenceId: string) => {
    positionId: string;
    label: string;
  }[];
  buildCellProps: (
    occurrence: TeamScheduleOccurrence,
    column: ScheduleSlotColumn,
    rowTone: string,
  ) => BoardCellData;
};

/**
 * Per-service card layout: one card per occurrence, each listing only the
 * positions that occurrence actually needs, including optional slots enabled for
 * that date. Cards reuse buildGridCellProps + the shared assignment
 * context, so assignment, shadows, and the picker behave exactly like the tables.
 *
 * Each card's date, service, team, and fill summary stay visible; only the
 * positions list collapses, so a collapsed card still reads as a quick overview.
 * The soonest upcoming service gets a thin orange border plus an absolutely
 * positioned "Up next" marker that never shifts the surrounding cards. Other
 * same-day services get a sky "Today" marker instead (Up next wins when both).
 *
 * Cards size to their content (w-fit) inside a round-robin masonry so taller
 * cards do not stretch shorter neighbors; column count still requires room for
 * a readable minimum width before adding another column.
 */
const ScheduleBoardView = ({
  groups,
  columns,
  teamName,
  timeZone,
  canEdit,
  nextUpcomingOccurrenceId,
  fillByOccurrence,
  assignmentFilter,
  isExpanded,
  onToggleExpanded,
  serviceArchivedById,
  onOpenServiceSummary,
  getAdditionalPositionOptions,
  buildCellProps,
}: ScheduleBoardViewProps) => {
  const handlersRef = useContext(ScheduleAssignmentContext);
  const boardRef = useRef<HTMLDivElement>(null);
  const [boardWidth, setBoardWidth] = useState(0);
  const filterActive = assignmentFilter !== "all";
  const occurrences = groups.flatMap((group) =>
    group.occurrences.map((occurrence) => {
      const allRows = columns.flatMap((column) => {
        const cellProps = buildCellProps(occurrence, column, "");
        if (!cellProps.isSlotEnabled) return [];
        return [{ column, cellProps }];
      });
      const rows = filterActive
        ? allRows.filter(({ cellProps }) => cellProps.isFilterMatch)
        : allRows;
      return { occurrence, group, rows };
    }),
  ).filter((item) => !filterActive || item.rows.length > 0);
  const columnCount = getBoardColumnCount(boardWidth, occurrences.length);
  const boardColumnWidthClassName =
    columnCount === 1 ? "w-full md:w-fit" : "w-fit";

  useLayoutEffect(() => {
    const board = boardRef.current;
    if (!board) return;
    const updateWidth = () => setBoardWidth(board.clientWidth);

    updateWidth();
    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver(updateWidth);
    observer.observe(board);
    return () => observer.disconnect();
  }, []);

  const renderCard = ({ occurrence, group, rows }: (typeof occurrences)[number]) => {
    const additionalPositionOptions = getAdditionalPositionOptions(occurrence.occurrenceId);
    const serviceArchived = serviceArchivedById(group.serviceId);
    const occurrenceTiming = formatOccurrenceTiming(occurrence, timeZone);
    const expanded = isExpanded(occurrence.occurrenceId);
    const fill = fillByOccurrence.get(occurrence.occurrenceId);
    const isNextUpcoming =
      occurrence.occurrenceId === nextUpcomingOccurrenceId;
    const isToday = !isNextUpcoming && isOccurrenceToday(occurrence, timeZone);
    let markerBorderClassName = "border-transparent";
    if (isNextUpcoming) {
      markerBorderClassName = scheduleUpNextBorderClassName;
    } else if (isToday) {
      markerBorderClassName = scheduleTodayBorderClassName;
    }
    return (
      <section
        key={occurrence.occurrenceId}
        data-testid="schedule-board-card"
        className={cn(
          // Always render the border so colouring the marker card never
          // shifts layout. Single-column boards fill narrow screens and size to
          // content on desktop; multi-column masonry keeps cards content-sized.
          "relative flex max-w-full break-inside-avoid flex-col rounded-xl border bg-gray-950/60",
          boardColumnWidthClassName,
          markerBorderClassName,
        )}
      >
        <ScheduleOccurrenceRibbon
          isNextUpcoming={isNextUpcoming}
          isToday={isToday}
        />
        <div className="space-y-1.5 px-3 py-2.5">
          <div className="flex items-center gap-2">
            <ScheduleOccurrenceDateButton
              label={occurrenceTiming}
              ariaLabel={`View and copy assignments for ${group.serviceName} on ${occurrenceTiming}`}
              className={cn(
                "min-w-0 w-auto flex-1",
              )}
              onClick={() => onOpenServiceSummary(occurrence.occurrenceId)}
            />
            {!filterActive ? (
              <Button
                type="button"
                variant="tertiary"
                svg={ChevronDown}
                iconSize="lg"
                padding="p-1"
                aria-expanded={expanded}
                aria-label={`${expanded ? "Collapse" : "Expand"} ${group.serviceName} on ${occurrenceTiming}`}
                onClick={() => onToggleExpanded(occurrence.occurrenceId)}
                className={cn(
                  "shrink-0 text-gray-300 [&_svg]:transition-transform motion-reduce:[&_svg]:transition-none",
                  expanded && "[&_svg]:rotate-180",
                )}
              />
            ) : null}
          </div>
          <p className="flex items-center gap-1.5 truncate text-xs text-gray-400">
            <span className="truncate">{group.serviceName}</span>
            {serviceArchived ? (
              <span className="shrink-0 text-gray-500">· Archived</span>
            ) : null}
          </p>
          <div className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-gray-400">
            <Users className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="truncate">{teamName}</span>
            {fill ? (
              <ScheduleFillBadge
                filled={fill.filled}
                required={fill.required}
                showLabel
                className="ml-auto"
              />
            ) : null}
            {filterActive ? (
              <span className="ml-auto shrink-0 text-xs font-normal normal-case tracking-normal text-cyan-100">
                {rows.length} {rows.length === 1 ? "match" : "matches"}
              </span>
            ) : null}
          </div>
        </div>
        <div className={cn(expanded || filterActive ? "block" : "hidden")}>
          <div className="flex flex-col divide-y divide-gray-800/60 border-t border-gray-800/60 px-3 py-2">
            {rows.length > 0 ? (
              rows.map(({ column, cellProps }) => (
                <ScheduleBoardCell
                  key={column.columnKey}
                  occurrenceId={occurrence.occurrenceId}
                  occurrenceName={occurrence.name}
                  occurrenceDate={cellProps.occurrenceDate}
                  columnKey={column.columnKey}
                  positionId={column.positionId}
                  positionLabel={column.label}
                  positionIcon={column.position.icon}
                  positionArchived={Boolean(column.position.archivedAt)}
                  assignmentCell={cellProps.assignmentCell}
                  assignmentResponse={cellProps.assignmentResponse}
                  isMemberHighlighted={cellProps.isMemberHighlighted}
                  isActiveSlot={cellProps.isActiveSlot}
                  isAdditionalPosition={cellProps.isAdditionalPosition}
                  justFilled={cellProps.justFilled}
                  isAssignmentFilterMatch={filterActive && cellProps.isFilterMatch}
                  allMembers={cellProps.allMembers}
                  duplicateFirstNames={cellProps.duplicateFirstNames}
                  canEdit={cellProps.canEdit}
                  microphones={cellProps.microphones}
                  microphoneIds={cellProps.microphoneIds}
                  microphoneHolders={cellProps.microphoneHolders}
                  microphonesLoading={cellProps.microphonesLoading}
                  microphonesUnavailable={cellProps.microphonesUnavailable}
                  savingMicrophone={cellProps.savingMicrophone}
                  onMicrophoneChange={cellProps.onMicrophoneChange}
                  iems={cellProps.iems}
                  iemIds={cellProps.iemIds}
                  iemHoldersByIem={cellProps.iemHoldersByIem}
                  savingIem={cellProps.savingIem}
                  onIemChange={cellProps.onIemChange}
                  iemLoading={cellProps.iemLoading}
                  iemUnavailable={cellProps.iemUnavailable}
                />
              ))
            ) : (
              <p className="px-2.5 py-3 text-center text-xs text-gray-500">
                No positions required for this service.
              </p>
            )}
            {canEdit && additionalPositionOptions.length > 0 ? (
              <div className="px-2.5 py-2">
                <Menu
                  align="start"
                  menuItems={additionalPositionOptions.map((option) => ({
                    text: `Add ${option.label}`,
                    onClick: () =>
                      void handlersRef?.current?.addAdditionalPosition({
                        serviceId: occurrence.occurrenceId,
                        positionId: option.positionId,
                      }),
                  }))}
                  TriggeringButton={
                    <Button type="button" variant="tertiary" className="text-xs">
                      Add position
                    </Button>
                  }
                />
              </div>
            ) : null}
          </div>
        </div>
      </section>
    );
  };

  // Deal cards round-robin so each row stays chronological left-to-right while
  // columns stack independently instead of inheriting a taller card's row height.
  if (filterActive && occurrences.length === 0) {
    return (
      <p role="status" className="mt-3 rounded-md border border-gray-700 px-3 py-2 text-sm text-gray-300">
        No assignments match this filter. Select All assignments to clear it.
      </p>
    );
  }

  const cardColumns = Array.from({ length: columnCount }, () =>
    [] as (typeof occurrences)[number][],
  );
  occurrences.forEach((item, index) => {
    cardColumns[index % columnCount].push(item);
  });

  return (
    <div className="pt-3">
      <div ref={boardRef} className="flex items-start gap-4">
        {cardColumns.map((cardColumn, columnIndex) => (
          <div
            key={columnIndex}
            className={cn(
              "flex min-w-0 max-w-full flex-col gap-4",
              boardColumnWidthClassName,
            )}
          >
            {cardColumn.map(renderCard)}
          </div>
        ))}
      </div>
    </div>
  );
};

export default ScheduleBoardView;
