import { memo, type ReactNode } from "react";
import { cn } from "@/utils/cnHelper";
import {
  scheduleCellPaddingClassName,
  scheduleAssignmentCellColumnClassName,
  scheduleGridLeftBorderClassName,
  schedulePositionColumnClassName,
} from "./scheduleUtils";

type ScheduleAssignmentCellProps = {
  children: ReactNode;
  rowTone?: string;
  highlighted?: boolean;
  /** Briefly true right after auto-fill places someone here, for a fade-in pulse. */
  justFilled?: boolean;
  axisHighlightClassName?: string;
  /** undefined means no status filter; false keeps context visible but muted. */
  assignmentFilterMatch?: boolean;
};

const ScheduleAssignmentCell = memo(({
  children,
  rowTone,
  highlighted = false,
  justFilled = false,
  axisHighlightClassName,
  assignmentFilterMatch,
}: ScheduleAssignmentCellProps) => {
  return (
    <td
      className={cn(
        schedulePositionColumnClassName,
        scheduleAssignmentCellColumnClassName,
        scheduleCellPaddingClassName,
        "align-middle transition-colors duration-700",
        scheduleGridLeftBorderClassName,
        rowTone,
        axisHighlightClassName,
        highlighted && "bg-amber-400/15 outline outline-amber-300/50",
        justFilled && "bg-cyan-400/15 outline outline-cyan-300/40",
        assignmentFilterMatch === true && "bg-cyan-300/10 ring-2 ring-inset ring-cyan-300/80",
        assignmentFilterMatch === false && "opacity-60",
      )}
      data-assignment-filter-match={assignmentFilterMatch === undefined ? undefined : String(assignmentFilterMatch)}
    >
      {children}
    </td>
  );
});
ScheduleAssignmentCell.displayName = "ScheduleAssignmentCell";

export default ScheduleAssignmentCell;
