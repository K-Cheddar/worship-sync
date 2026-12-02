import { useContext } from "react";
import { X } from "lucide-react";
import { cn } from "@/utils/cnHelper";
import Button from "../../../components/Button/Button";
import type { TeamScheduleShadowAssignment } from "../../../api/authTypes";
import { shadowKindLabel } from "../teamsUtils";
import { ScheduleAssignmentContext } from "./ScheduleAssignmentContext";
import {
  MemberNameWithIndicator,
  useCurrentMemberId,
} from "../components/CurrentUserMemberIndicator";

type ScheduleShadowChipProps = {
  occurrenceId: string;
  cellKey: string;
  positionId: string;
  shadow: TeamScheduleShadowAssignment;
  memberName: string;
  memberId?: string;
  canEdit: boolean;
  className?: string;
};

/**
 * A shadow / reverse-shadow assignee chip with an inline remove control. Shared by
 * every schedule layout (grid, transpose, board) so removing a shadow behaves
 * identically everywhere: the "×" dispatches commitShadowAssignment("remove")
 * through the shared assignment context — the same path the undo stack uses.
 */
const ScheduleShadowChip = ({
  occurrenceId,
  cellKey,
  positionId,
  shadow,
  memberName,
  memberId,
  canEdit,
  className,
}: ScheduleShadowChipProps) => {
  const selfMemberId = useCurrentMemberId();
  const handlersRef = useContext(ScheduleAssignmentContext);
  const label = `${shadowKindLabel(shadow.kind)}: ${memberName}`;
  const accessibleLabel = `${label}${memberId && memberId === selfMemberId ? ", You" : ""}`;

  const handleRemove = () => {
    void handlersRef?.current?.commitShadowAssignment({
      serviceId: occurrenceId,
      cellKey,
      basePositionId: positionId,
      memberId: shadow.memberId,
      shadowKind: shadow.kind,
      action: "remove",
    });
  };

  return (
    <span
      data-schedule-shadow-chip
      title={accessibleLabel}
      className={cn(
        "flex w-full min-w-0 max-w-full items-center gap-1 rounded-lg border border-amber-300/35 bg-amber-400/10 px-1.5 py-0.5 text-xs text-amber-50",
        className,
      )}
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0 overflow-hidden leading-tight">
        <MemberNameWithIndicator
          name={memberName}
          memberId={memberId}
          className="w-full min-w-0"
          nameClassName="min-w-[1ch] flex-1 truncate text-xs leading-[14px] text-amber-50"
          indicatorClassName="min-w-0 max-w-full shrink truncate whitespace-nowrap bg-cyan-300/10 px-1 py-0 text-[9px] leading-3 text-cyan-200"
        />
        <span
          data-schedule-shadow-kind
          title={shadowKindLabel(shadow.kind)}
          className="block min-w-0 max-w-full truncate text-[10px] leading-3 text-amber-200/80"
        >
          {shadowKindLabel(shadow.kind)}
        </span>
      </span>
      {canEdit ? (
        <Button
          type="button"
          variant="tertiary"
          svg={X}
          iconSize="sm"
          padding="p-0.5"
          data-schedule-shadow-remove
          aria-label={`Remove ${accessibleLabel}`}
          className="h-6 w-6 min-w-6 min-h-6 max-md:min-h-6 shrink-0 flex-none justify-center rounded text-amber-200/80 hover:bg-amber-400/20 hover:text-amber-50"
          onClick={handleRemove}
        />
      ) : null}
    </span>
  );
};

export default ScheduleShadowChip;
