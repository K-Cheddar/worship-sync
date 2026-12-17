import type { ReactNode, RefObject } from "react";
import { ListFilter, MoreHorizontal, Redo2, Undo2 } from "lucide-react";
import Button from "../../../components/Button/Button";
import Menu from "../../../components/Menu/Menu";
import type { MenuItemType } from "../../../types";
import type { TeamSchedule } from "../../../api/authTypes";
import type { ScheduleAssignmentFilter } from "./scheduleRequirements";
import { isPersistedScheduleId } from "./scheduleNotificationHistory";
import "./scheduleToolbar.css";

export type ScheduleLifecycleStatus = "virtual" | "draft" | "published";

const ASSIGNMENT_FILTER_OPTIONS: { value: ScheduleAssignmentFilter; label: string }[] = [
  { value: "all", label: "All assignments" },
  { value: "open", label: "Open positions" },
  { value: "unassigned", label: "Unassigned" },
  { value: "declined", label: "Declined" },
  { value: "awaiting-response", label: "Awaiting response" },
  { value: "accepted", label: "Accepted" },
];

const LIFECYCLE_BANNER_CONTENT: Record<
  ScheduleLifecycleStatus,
  { heading: string; description: string; className: string }
> = {
  virtual: {
    heading: "Schedule preview",
    description: "Not saved yet · Make an assignment to start a draft",
    className: "border-slate-700 bg-slate-900/50 text-slate-100",
  },
  draft: {
    heading: "Draft schedule",
    description: "Not published · Not visible to volunteers",
    className: "border-amber-500/40 bg-amber-950/35 text-amber-50",
  },
  published: {
    heading: "Published schedule",
    description: "Visible to volunteers",
    className: "border-emerald-800/70 bg-emerald-950/20 text-emerald-50",
  },
};

export const resolveSchedulePublicationStatus = (
  schedule: Pick<TeamSchedule, "scheduleId" | "published"> | null | undefined,
): "draft" | "published" | undefined => {
  if (!schedule || !isPersistedScheduleId(schedule.scheduleId)) return undefined;
  return schedule.published === false ? "draft" : "published";
};

export const getScheduleWorkspacePublicationClassName = (
  publicationStatus: "draft" | "published" | undefined,
) => publicationStatus === "draft"
  ? "border-amber-500/50 bg-amber-950/20"
  : undefined;

type ScheduleToolbarProps = {
  membersControl?: ReactNode;
  canEdit: boolean;
  canUndo: boolean;
  canRedo: boolean;
  undoBlockedByPendingSave: boolean;
  redoBlockedByPendingSave: boolean;
  autoFilling: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  undoShortcut: { undo: string; redo: string };
  onUndo: () => void;
  onRedo: () => void;
  sendAction?: ReactNode;
  assignmentFilter: ScheduleAssignmentFilter;
  onAssignmentFilterChange: (filter: ScheduleAssignmentFilter) => void;
  menuItems: MenuItemType[];
  actionsTriggerRef: RefObject<HTMLButtonElement | null>;
  actionsDisabled?: boolean;
};

export const ScheduleToolbar = ({
  membersControl,
  canEdit,
  canUndo,
  canRedo,
  undoBlockedByPendingSave,
  redoBlockedByPendingSave,
  autoFilling,
  undoLabel,
  redoLabel,
  undoShortcut,
  onUndo,
  onRedo,
  sendAction,
  assignmentFilter,
  onAssignmentFilterChange,
  menuItems,
  actionsTriggerRef,
  actionsDisabled = false,
}: ScheduleToolbarProps) => (
  <div
    role="toolbar"
    aria-label="Team schedule toolbar"
    className="flex min-w-0 flex-wrap items-center justify-start gap-1.5 sm:justify-end"
  >
    <div
      role="group"
      aria-label="Schedule actions"
      className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 sm:flex-none sm:justify-end"
    >
      {membersControl}
      <Menu
        align="end"
        contentClassName="min-w-48"
        menuItems={ASSIGNMENT_FILTER_OPTIONS.map((option) => ({
          text: `${assignmentFilter === option.value ? "✓ " : ""}${option.label}`,
          onClick: () => onAssignmentFilterChange(option.value),
        }))}
        TriggeringButton={
          <Button
            type="button"
            variant="tertiary"
            svg={ListFilter}
            iconSize="sm"
            className="schedule-toolbar-icon-target"
            aria-label={`Assignment filter: ${ASSIGNMENT_FILTER_OPTIONS.find((option) => option.value === assignmentFilter)?.label || "All assignments"}`}
            aria-pressed={assignmentFilter !== "all"}
            title="Filter schedule assignments"
          />
        }
      />
      {canEdit ? (
        <div className="flex shrink-0 items-center gap-1" role="group" aria-label="Schedule editing history">
          <Button
            variant="tertiary"
            svg={Undo2}
            iconSize="sm"
            disabled={actionsDisabled || !canUndo || autoFilling || undoBlockedByPendingSave}
            className="schedule-toolbar-icon-target"
            onClick={onUndo}
            aria-label={undoLabel ? `Undo ${undoLabel}` : "Undo"}
            title={
              undoBlockedByPendingSave
                ? "Finish saving this assignment before undoing."
                : undoLabel
                  ? `Undo ${undoLabel} (${undoShortcut.undo})`
                  : `Nothing to undo (${undoShortcut.undo})`
            }
          />
          <Button
            variant="tertiary"
            svg={Redo2}
            iconSize="sm"
            disabled={actionsDisabled || !canRedo || autoFilling || redoBlockedByPendingSave}
            className="schedule-toolbar-icon-target"
            onClick={onRedo}
            aria-label={redoLabel ? `Redo ${redoLabel}` : "Redo"}
            title={
              redoBlockedByPendingSave
                ? "Finish saving this assignment before redoing."
                : redoLabel
                  ? `Redo ${redoLabel} (${undoShortcut.redo})`
                  : `Nothing to redo (${undoShortcut.redo})`
            }
          />
        </div>
      ) : null}
      {sendAction}
      <Menu
        align="end"
        menuItems={menuItems}
        TriggeringButton={
          <Button
            variant="tertiary"
            svg={MoreHorizontal}
            iconSize="sm"
            ref={actionsTriggerRef}
            aria-label="More schedule actions"
            disabled={actionsDisabled}
            className="schedule-toolbar-icon-target"
          />
        }
      />
    </div>
  </div>
);

export const SchedulePublicationBanner = ({
  lifecycleStatus,
  canEdit,
  isScheduleActionPending,
  isPublicationPending,
  onPublicationChange,
}: {
  lifecycleStatus?: ScheduleLifecycleStatus;
  canEdit: boolean;
  isScheduleActionPending: boolean;
  isPublicationPending: boolean;
  onPublicationChange: () => void;
}) => {
  const lifecycleBanner = lifecycleStatus ? LIFECYCLE_BANNER_CONTENT[lifecycleStatus] : null;
  if (!lifecycleBanner) return null;

  const isDraft = lifecycleStatus === "draft";
  const publicationButtonLabel = isPublicationPending
    ? isDraft ? "Publishing…" : "Unpublishing…"
    : isDraft ? "Publish" : "Unpublish";

  return (
    <div
      role="group"
      aria-label="Schedule status banner"
      className={`flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-md border px-3 py-2 text-sm ${lifecycleBanner.className}`}
    >
      <div
        role="status"
        aria-label="Schedule lifecycle status"
        className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5"
      >
        <strong className="shrink-0 font-semibold">{lifecycleBanner.heading}</strong>
        <span className="min-w-0 break-words text-current/80">{lifecycleBanner.description}</span>
      </div>
      {lifecycleStatus !== "virtual" && canEdit ? (
        <Button
          variant={isDraft ? "secondary" : "tertiary"}
          disabled={isScheduleActionPending}
          isLoading={isPublicationPending}
          onClick={onPublicationChange}
        >
          {publicationButtonLabel}
        </Button>
      ) : null}
    </div>
  );
};

export default ScheduleToolbar;
