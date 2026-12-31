import { useCallback, type Dispatch, type SetStateAction } from "react";
import { ChevronLeft, ChevronRight, Eraser, Pencil, Users } from "lucide-react";
import Button from "../../../components/Button/Button";
import Icon from "../../../components/Icon/Icon";
import { cn } from "@/utils/cnHelper";
import { formatBirthDate } from "@/utils/birthDate";
import type { TeamPosition, TeamRosterMember } from "../../../api/authTypes";
import EntityListSearch from "../components/EntityListSearch";
import MemberAvatar from "../../../components/MemberAvatar/MemberAvatar";
import MemberChip from "./MemberChip";
import ScheduleMembersPositionFilter from "./ScheduleMembersPositionFilter";
import ScheduleMembersSort from "./ScheduleMembersSort";
import ScheduleSlotContextHeader from "./ScheduleSlotContextHeader";
import { useScheduleMemberPicker } from "./useScheduleMemberPicker";
import {
  formatBlockoutDateRangeLabel,
  filterBlockoutDatesForScheduleRange,
  getScheduleMemberPositionNames,
  memberMatchesScheduleQuery,
  scheduleMemberName,
  sortScheduleMembersForPanel,
  type MemberServingHistory,
  type ScheduleMembersSort as ScheduleMembersSortState,
} from "../teamsUtils";
import ScheduleMemberPositionGroupDivider from "./ScheduleMemberPositionGroupDivider";
import {
  shouldShowScheduleMemberEligibilityGroupDivider,
  shouldShowScheduleMemberPositionGroupDivider,
  type ScheduleMemberRecommendationStats,
} from "./scheduleMemberPickerUtils";
import type { MemberAssignmentActionIssues } from "./MemberAssignmentSubmenu";
import {
  recurringAvailabilityLabel,
  resolveMemberMinorStatus,
  servingFrequencyLabel,
} from "../memberPreferences";

export type ScheduleMembersPanelMode = "browse" | "assign";

type ScheduleMembersPanelProps = {
  open: boolean;
  drawer?: boolean;
  expandedMemberIds: string[];
  onExpandedMemberIdsChange: Dispatch<SetStateAction<string[]>>;
  membersSort: ScheduleMembersSortState;
  onMembersSortChange: (sort: ScheduleMembersSortState) => void;
  onOpenChange: (open: boolean) => void;
  mode: ScheduleMembersPanelMode;
  activeTeamMembers: TeamRosterMember[];
  schedulePositions: TeamPosition[];
  scheduleStartDate?: string;
  scheduleEndDate?: string;
  scheduleAssignmentCounts: Map<string, number>;
  memberServingHistory: Map<string, MemberServingHistory>;
  recommendationStats?: Map<string, ScheduleMemberRecommendationStats>;
  duplicateFirstNames: Set<string>;
  highlightedMemberIdSet: Set<string>;
  onToggleHighlight: (memberId: string) => void;
  onClearHighlights: () => void;
  memberPositionFilterIds: string[];
  onMemberPositionFilterChange: (positionIds: string[]) => void;
  membersPanelQuery: string;
  onMembersPanelQueryChange: (query: string) => void;
  assignmentQuery: string;
  onAssignmentQueryChange: (query: string) => void;
  slotContext?: {
    positionLabel: string;
    occurrenceLabel: string;
    currentAssigneeLabel: string;
    positionId: string;
    currentPrimaryMemberId: string;
  };
  onClearSlot: () => void;
  onSelectMember: (memberId: string) => void;
  getIssue: (memberId: string) => string;
  getAssignmentActionIssues?: (memberId: string) => MemberAssignmentActionIssues;
  getWarning?: (memberId: string) => string;
  canEditMember?: (member: TeamRosterMember) => boolean;
  onEditMember?: (memberId: string) => void;
};

const ScheduleMembersPanel = ({
  open,
  drawer = false,
  expandedMemberIds,
  onExpandedMemberIdsChange,
  membersSort,
  onMembersSortChange,
  onOpenChange,
  mode,
  activeTeamMembers,
  schedulePositions,
  scheduleStartDate,
  scheduleEndDate,
  scheduleAssignmentCounts,
  memberServingHistory,
  recommendationStats,
  duplicateFirstNames,
  highlightedMemberIdSet,
  onToggleHighlight,
  onClearHighlights,
  memberPositionFilterIds,
  onMemberPositionFilterChange,
  membersPanelQuery,
  onMembersPanelQueryChange,
  assignmentQuery,
  onAssignmentQueryChange,
  slotContext,
  onClearSlot,
  onSelectMember,
  getIssue,
  getAssignmentActionIssues,
  getWarning,
  canEditMember,
  onEditMember,
}: ScheduleMembersPanelProps) => {
  const isAssignMode = mode === "assign" && Boolean(slotContext);
  const searchValue = isAssignMode ? assignmentQuery : membersPanelQuery;
  const onSearchChange = isAssignMode ? onAssignmentQueryChange : onMembersPanelQueryChange;
  const expandedMemberIdSet = new Set(expandedMemberIds);

  const toggleExpandedMember = useCallback((memberId: string) => {
    onExpandedMemberIdsChange((current) =>
      current.includes(memberId)
        ? current.filter((id) => id !== memberId)
        : [...current, memberId],
    );
  }, [onExpandedMemberIdsChange]);

  const renderMemberDetails = (member: TeamRosterMember) => {
    const positionNames = getScheduleMemberPositionNames(member, schedulePositions);
    const blockoutDates = filterBlockoutDatesForScheduleRange(
      member.blockoutDates,
      scheduleStartDate,
      scheduleEndDate,
    );
    const birthDate = formatBirthDate(member.birthDate);
    const servingHistory = memberServingHistory.get(member.memberId) || {
      recentAssignmentCount: 0,
    };

    return (
      <dl className="space-y-2">
        <div>
          <dt className="font-semibold text-gray-400">Positions</dt>
          <dd className="mt-0.5 text-gray-200">
            {positionNames.length > 0 ? positionNames.join(", ") : "None assigned"}
          </dd>
        </div>
        <div>
          <dt className="font-semibold text-gray-400">Unavailable dates</dt>
          <dd className="mt-0.5 text-gray-200">
            {blockoutDates.length > 0 ? (
              <ul className="space-y-1">
                {blockoutDates.map((range, index) => (
                  <li key={`${range.startDate}-${range.endDate}-${index}`}>
                    <span>{formatBlockoutDateRangeLabel(range)}</span>
                    {range.notes ? (
                      <span className="block text-gray-400">{range.notes}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              "None listed"
            )}
          </dd>
        </div>
        {birthDate ? (
          <div>
            <dt className="font-semibold text-gray-400">Birthday</dt>
            <dd className="mt-0.5 text-gray-200">{birthDate}</dd>
          </div>
        ) : null}
        <div>
          <dt className="font-semibold text-gray-400">Minor</dt>
          <dd className="mt-0.5 text-gray-200">
            {resolveMemberMinorStatus(member) ? "Yes" : "No"}
          </dd>
        </div>
        <div>
          <dt className="font-semibold text-gray-400">Serving history</dt>
          <dd className="mt-0.5 text-gray-200">
            Served {servingHistory.recentAssignmentCount} {servingHistory.recentAssignmentCount === 1 ? "time" : "times"} in the last month
          </dd>
        </div>
        <div>
          <dt className="font-semibold text-gray-400">Serving preference</dt>
          <dd className="mt-0.5 text-gray-200">
            {servingFrequencyLabel(member.servingFrequency)}
          </dd>
        </div>
        <div>
          <dt className="font-semibold text-gray-400">Recurring availability</dt>
          <dd className="mt-0.5 text-gray-200">
            {recurringAvailabilityLabel(member.recurringAvailability)}
          </dd>
        </div>
        {member.notes ? (
          <div>
            <dt className="font-semibold text-gray-400">Notes</dt>
            <dd className="mt-0.5 whitespace-pre-wrap text-gray-200">{member.notes}</dd>
          </div>
        ) : null}
        {canEditMember?.(member) ? (
          <div className="pt-1">
            <Button
              type="button"
              variant="tertiary"
              svg={Pencil}
              iconSize="sm"
              padding="px-2 py-1"
              className="text-xs"
              onClick={() => onEditMember?.(member.memberId)}
            >
              Edit member
            </Button>
          </div>
        ) : null}
      </dl>
    );
  };

  const assignPicker = useScheduleMemberPicker({
    members: activeTeamMembers,
    positionId: slotContext?.positionId || "",
    assignmentQuery,
    currentPrimaryMemberId: slotContext?.currentPrimaryMemberId || "",
    duplicateFirstNames,
    getIssue,
    getAssignmentActionIssues,
    getWarning,
    recommendationStats,
    filterByQuery: isAssignMode,
  });

  const browseMembers = sortScheduleMembersForPanel(
    activeTeamMembers.filter((member) => {
      const matchesPositionFilter =
        memberPositionFilterIds.length === 0 ||
        (member.positionIds || []).some((positionId) =>
          memberPositionFilterIds.includes(positionId),
        );
      if (!matchesPositionFilter) return false;
      return memberMatchesScheduleQuery(member, membersPanelQuery, duplicateFirstNames);
    }),
    membersSort,
    duplicateFirstNames,
    scheduleAssignmentCounts,
  );

  const renderBrowseList = () => {
    if (activeTeamMembers.length === 0) {
      return (
        <p className="text-sm text-gray-400">Choose a team with active members.</p>
      );
    }
    if (browseMembers.length === 0) {
      return <p className="text-sm text-gray-400">No matches.</p>;
    }
    return browseMembers.map((member) => {
      const positionNames = getScheduleMemberPositionNames(member, schedulePositions);
      return (
        <MemberChip
          key={member.memberId}
          label={scheduleMemberName(member, duplicateFirstNames)}
          memberId={member.memberId}
          avatar={
            <MemberAvatar
              profileImageUrl={member.profileImageUrl}
              memberName={`${member.firstName} ${member.lastName}`}
              className="h-8 w-8"
            />
          }
          subtitle={positionNames.length > 0 ? positionNames.join(", ") : undefined}
          assignmentCount={scheduleAssignmentCounts.get(member.memberId) || 0}
          lastServedDate={memberServingHistory.get(member.memberId)?.lastServedDate}
          highlighted={highlightedMemberIdSet.has(member.memberId)}
          expanded={expandedMemberIdSet.has(member.memberId)}
          showHighlightAction
          renderDetails={() => renderMemberDetails(member)}
          onToggleHighlight={() => onToggleHighlight(member.memberId)}
          onToggleExpand={() => toggleExpandedMember(member.memberId)}
        />
      );
    });
  };

  const renderAssignList = () => {
    if (!slotContext) return null;
    if (assignPicker.positionMembers.length === 0) {
      return <p className="text-sm text-gray-400">No members for this position.</p>;
    }

    return assignPicker.positionMembers.map((row, index) => {
      const positionNames = getScheduleMemberPositionNames(row.member, schedulePositions);
      const baseSubtitle =
        positionNames.length > 0 ? positionNames.join(", ") : undefined;
      const showPositionGroupDivider = shouldShowScheduleMemberPositionGroupDivider(
        assignPicker.positionMembers,
        index,
        slotContext.positionId,
      );
      const showEligibilityGroupDivider = shouldShowScheduleMemberEligibilityGroupDivider(
        assignPicker.positionMembers,
        index,
      );

      return (
        <div key={row.member.memberId}>
          {showPositionGroupDivider ? <ScheduleMemberPositionGroupDivider /> : null}
          {showEligibilityGroupDivider ? <ScheduleMemberPositionGroupDivider /> : null}
          <MemberChip
            label={scheduleMemberName(row.member, duplicateFirstNames)}
            memberId={row.member.memberId}
            avatar={
              <MemberAvatar
                profileImageUrl={row.member.profileImageUrl}
                memberName={`${row.member.firstName} ${row.member.lastName}`}
                className="h-8 w-8"
              />
            }
            subtitle={row.eligible ? baseSubtitle : row.issue}
            issue={row.eligible ? undefined : row.issue}
            warning={row.eligible ? row.warning || undefined : undefined}
            desiresPosition={row.desiresPosition}
            assignmentCount={scheduleAssignmentCounts.get(row.member.memberId) || 0}
            lastServedDate={memberServingHistory.get(row.member.memberId)?.lastServedDate}
            disabled={!row.eligible}
            expanded={expandedMemberIdSet.has(row.member.memberId)}
            renderDetails={() => renderMemberDetails(row.member)}
            onToggleExpand={() => toggleExpandedMember(row.member.memberId)}
            onSelect={() => {
              if (!row.eligible) return;
              onSelectMember(row.member.memberId);
            }}
          />
        </div>
      );
    });
  };

  return (
    <aside
      id="schedule-members-panel"
      data-schedule-members-panel
      className={cn(
        "relative flex min-h-0 shrink-0 flex-col self-stretch rounded-lg border bg-gray-950/60 transition-[width,border-color] duration-300 ease-in-out",
        open ? (drawer ? "h-full w-full" : "w-full lg:w-80") : "w-10",
        isAssignMode ? "border-orange-400/40" : "border-gray-700",
      )}
      aria-label="Members"
    >
      {!drawer ? (
        <Button
          type="button"
          variant="tertiary"
          padding="p-0"
          className={cn(
            "absolute left-0 top-1/2 z-20 flex size-8 min-h-0 max-md:min-h-0 shrink-0 items-center justify-center -translate-x-1/2 -translate-y-1/2 rounded-full border bg-gray-950 shadow-sm",
            isAssignMode ? "border-orange-400/40" : "border-gray-700",
          )}
          aria-expanded={open}
          aria-controls="schedule-members-panel"
          aria-label={open ? "Hide members" : "Show members"}
          title={open ? "Hide members" : "Show members"}
          onClick={() => onOpenChange(!open)}
        >
          {open ? (
            <ChevronRight className="size-4 shrink-0" aria-hidden />
          ) : (
            <ChevronLeft className="size-4 shrink-0" aria-hidden />
          )}
        </Button>
      ) : null}
      {open ? (
        <div className="flex min-h-0 w-full flex-1 flex-col overflow-hidden rounded-lg p-3">
          {isAssignMode && slotContext ? (
            <ScheduleSlotContextHeader
              positionLabel={slotContext.positionLabel}
              occurrenceLabel={slotContext.occurrenceLabel}
              currentAssigneeLabel={slotContext.currentAssigneeLabel}
              onDone={onClearSlot}
            />
          ) : drawer ? null : (
            <div className="shrink-0">
              <div className="flex items-center justify-center gap-2">
                <Icon
                  svg={Users}
                  size="sm"
                  className="shrink-0 text-orange-400"
                  alt=""
                />
                <p className="text-sm font-semibold text-white">Members</p>
              </div>
              <p className="mt-1 text-xs text-gray-300">
                Use the highlight icon to mark assignments on the grid. Open details with the info icon.
              </p>
            </div>
          )}

          {activeTeamMembers.length > 0 ? (
            <div className="mt-3 flex shrink-0 flex-col gap-2">
              <div className="flex gap-2">
                <ScheduleMembersPositionFilter
                  positions={schedulePositions}
                  value={memberPositionFilterIds}
                  onChange={onMemberPositionFilterChange}
                  className="min-w-0 flex-1"
                />
                {highlightedMemberIdSet.size > 0 ? (
                  <Button
                    type="button"
                    variant="tertiary"
                    padding="px-1 py-1"
                    svg={Eraser}
                    iconSize="sm"
                    className="shrink-0 text-amber-300 hover:text-amber-200"
                    aria-label="Clear all highlights"
                    title="Clear all highlights"
                    onClick={onClearHighlights}
                  />
                ) : null}
                {!isAssignMode ? (
                  <ScheduleMembersSort
                    value={membersSort}
                    onChange={onMembersSortChange}
                  />
                ) : null}
              </div>
              <EntityListSearch
                label={isAssignMode ? "Members to assign" : "Members"}
                value={searchValue}
                onChange={onSearchChange}
                clearable
              />
            </div>
          ) : null}

          <div className="scrollbar-variable mt-2 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
            {isAssignMode ? renderAssignList() : renderBrowseList()}
          </div>
        </div>
      ) : (
        <div className="flex h-full w-10 flex-col items-center py-3">
          <Icon svg={Users} size="sm" className="text-orange-400" alt="Members" />
        </div>
      )}
    </aside>
  );
};

export default ScheduleMembersPanel;
