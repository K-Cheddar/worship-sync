import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { ChevronLeft, ChevronRight, Plus, Search, TriangleAlert, X } from "lucide-react";
import Button from "../../../components/Button/Button";
import MemberAvatar from "../../../components/MemberAvatar/MemberAvatar";
import {
  MemberNameWithIndicator,
  useCurrentMemberId,
} from "../components/CurrentUserMemberIndicator";
import Input from "../../../components/Input/Input";
import SearchInput from "../../../components/Input/SearchInput";
import { cn } from "@/utils/cnHelper";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/Popover";
import type { TeamRosterCandidate, TeamRosterMember, TeamScheduleGuest } from "../../../api/authTypes";
import type { TeamScheduleShadowKind } from "../../../api/authTypes";
import { emptyDuplicateFirstNames } from "../teamsConstants";
import { scheduleMemberName, shadowKindLabel } from "../teamsUtils";
import MemberAssignmentSubmenu, {
  type MemberAssignmentActionIssues,
} from "./MemberAssignmentSubmenu";
import {
  shouldShowScheduleMemberPositionGroupDivider,
  type ScheduleMemberPickerMember,
  type ScheduleMemberRecommendationStats,
} from "./scheduleMemberPickerUtils";
import ScheduleQuickMemberForm, { type ScheduleQuickMemberSubmit } from "./ScheduleQuickMemberForm";
import ScheduleMemberPositionGroupDivider from "./ScheduleMemberPositionGroupDivider";
import { useScheduleMemberPicker } from "./useScheduleMemberPicker";
import { WantsThisIcon } from "./WantsThisIndicator";

type MemberAssignmentAction = "replace" | TeamScheduleShadowKind;
type PickerMenuView =
  | "members"
  | "occupiedActions"
  | "assignmentActions"
  | "createMember"
  | "createGuest"
  | "recentGuests"
  | "swapConfirmation";
type PickerPopoverSide = "top" | "right" | "bottom" | "left";

const readPopoverSide = (node: Element | null): PickerPopoverSide | null => {
  const side = node?.getAttribute("data-side");
  if (side === "top" || side === "right" || side === "bottom" || side === "left") {
    return side;
  }
  return null;
};

export type ScheduleAssignmentSwapRecommendation = {
  swapId: string;
  candidateMemberId: string;
  currentMemberId?: string;
  candidateLabel: string;
  currentMemberLabel: string;
  sourcePositionLabel: string;
  targetPositionLabel: string;
};

/**
 * Non-blocking caution (e.g. the member marked this service unavailable on
 * intake). They can still be picked — this just flags it.
 */
const WarningBadge = ({ label }: { label: string }) => (
  <span
    title={label}
    aria-hidden
    className="inline-flex shrink-0 items-center rounded-full bg-amber-500/20 p-1 text-amber-200"
  >
    <TriangleAlert className="h-3 w-3" aria-hidden />
  </span>
);

/** Stable empty default so an omitted currentShadows prop doesn't churn renders. */
const emptyShadows: { memberId: string; kind: TeamScheduleShadowKind; label: string }[] =
  [];
const emptyGuestIds = new Set<string>();

const assignmentActionLabel: Record<MemberAssignmentAction, string> = {
  replace: "Find a sub",
  shadow: "Add shadow",
  reverse_shadow: "Add reverse shadow",
};

const OccupiedAssignmentActions = ({
  currentAssigneeLabel,
  currentAssigneeMemberId,
  currentAssigneeIsGuest,
  currentAssigneeIsSelf,
  onSelect,
  onClearAssignment,
  onMoreOptions,
}: {
  currentAssigneeLabel: string;
  currentAssigneeMemberId?: string;
  currentAssigneeIsGuest: boolean;
  currentAssigneeIsSelf: boolean;
  onSelect: (action: MemberAssignmentAction) => void;
  onClearAssignment?: () => void;
  onMoreOptions: () => void;
}) => (
  <div className="p-1">
    <div
      className="border-b border-gray-700 px-2 py-1.5"
      aria-label={`Current assignee, ${currentAssigneeLabel}${currentAssigneeIsSelf ? ", You" : ""}`}
    >
      <p className="text-[10px] font-semibold uppercase tracking-wide text-orange-300/90">
        Current assignee
      </p>
      <p className="mt-0.5 wrap-break-word text-sm font-semibold text-white">
        <MemberNameWithIndicator
          name={currentAssigneeLabel}
          memberId={currentAssigneeIsGuest ? undefined : currentAssigneeMemberId}
          className="w-full"
          nameClassName="whitespace-normal wrap-break-word"
        />
      </p>
    </div>
    <p className="px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-gray-500">
      What do you want to do?
    </p>
    {(Object.keys(assignmentActionLabel) as MemberAssignmentAction[]).map((action) => (
      <button
        key={action}
        type="button"
        role="menuitem"
        className="flex w-full cursor-pointer flex-col rounded px-2 py-1.5 text-left text-sm font-medium text-gray-100 hover:bg-gray-800"
        onMouseDown={(event) => {
          event.preventDefault();
          onSelect(action);
        }}
      >
        {assignmentActionLabel[action]}
      </button>
    ))}
    {onClearAssignment ? (
      <>
        <div className="my-1 h-px bg-gray-700" role="separator" />
        <button
          type="button"
          role="menuitem"
          className="flex w-full cursor-pointer rounded px-2 py-1.5 text-left text-sm font-medium text-rose-200 hover:bg-gray-800"
          onMouseDown={(event) => {
            event.preventDefault();
            onClearAssignment();
          }}
        >
          Clear assignment
        </button>
      </>
    ) : null}
    <button
      type="button"
      role="menuitem"
      className="mt-1 flex w-full cursor-pointer rounded px-2 py-1.5 text-left text-sm font-medium text-gray-400 hover:bg-gray-800 hover:text-gray-100"
      onMouseDown={(event) => {
        event.preventDefault();
        onMoreOptions();
      }}
    >
      More options
    </button>
  </div>
);

type ScheduleAssignmentPickerProps = {
  open: boolean;
  anchorEl: HTMLElement | null;
  label: string;
  positionId: string;
  positionName: string;
  members: TeamRosterMember[];
  assignmentQuery: string;
  onAssignmentQueryChange: (query: string) => void;
  currentPrimaryMemberId: string;
  currentAssigneeLabel: string;
  currentAssigneeIsGuest?: boolean;
  hasCurrentAssignee?: boolean;
  duplicateFirstNames?: Set<string>;
  recommendationStats?: Map<string, ScheduleMemberRecommendationStats>;
  getIssue: (memberId: string) => string;
  getAssignmentActionIssues?: (memberId: string) => MemberAssignmentActionIssues;
  getWarning?: (memberId: string) => string;
  onSelectMember: (memberId: string) => void;
  onAssignmentAction?: (memberId: string, action: MemberAssignmentAction) => void;
  swapRecommendations?: ScheduleAssignmentSwapRecommendation[];
  onApplySwapRecommendation?: (
    recommendation: ScheduleAssignmentSwapRecommendation,
  ) => void;
  onCreateMember?: ScheduleQuickMemberSubmit;
  candidateDirectory?: readonly TeamRosterCandidate[];
  rosterMembersComplete?: boolean;
  churchId?: string;
  teamId?: string;
  teamName?: string;
  recentGuests?: TeamScheduleGuest[];
  editableGuestIds?: Set<string>;
  getGuestWarning?: (guestId: string) => string;
  onAssignGuest?: (
    guest: Omit<TeamScheduleGuest, "guestId"> & { guestId?: string },
  ) => Promise<void> | void;
  onEditGuest?: (guest: TeamScheduleGuest) => Promise<void> | void;
  onRemoveGuest?: (guestId: string) => Promise<boolean | void> | boolean | void;
  onClearAssignment?: () => void;
  onClose?: () => void;
  /** Shadows currently on the active cell, offered for one-tap removal. */
  currentShadows?: { memberId: string; kind: TeamScheduleShadowKind; label: string }[];
  onRemoveShadow?: (memberId: string, kind: TeamScheduleShadowKind) => void;
  pendingSubmenu?: {
    memberId: string;
    title: string;
    issues: MemberAssignmentActionIssues;
    onBack: () => void;
    onReplace: () => void;
    onAddShadow: () => void;
    onAddReverseShadow: () => void;
  } | null;
  inputRef?: React.RefObject<HTMLInputElement | null>;
};

const ScheduleAssignmentPicker = memo(({
  open,
  anchorEl,
  label,
  positionId,
  positionName,
  members,
  assignmentQuery,
  onAssignmentQueryChange,
  currentPrimaryMemberId,
  currentAssigneeLabel,
  currentAssigneeIsGuest = false,
  hasCurrentAssignee,
  duplicateFirstNames,
  recommendationStats,
  getIssue,
  getAssignmentActionIssues,
  getWarning,
  onSelectMember,
  onAssignmentAction,
  swapRecommendations = [],
  onApplySwapRecommendation,
  onCreateMember,
  candidateDirectory = [],
  rosterMembersComplete = true,
  churchId = "",
  teamId = "",
  teamName = "",
  recentGuests = [],
  editableGuestIds = emptyGuestIds,
  getGuestWarning,
  onAssignGuest,
  onEditGuest,
  onRemoveGuest,
  onClearAssignment,
  onClose,
  currentShadows = emptyShadows,
  onRemoveShadow,
  pendingSubmenu,
  inputRef: externalInputRef,
}: ScheduleAssignmentPickerProps) => {
  const selfMemberId = useCurrentMemberId();
  const listboxId = useId();
  const internalInputRef = useRef<HTMLInputElement>(null);
  const inputRef = externalInputRef || internalInputRef;
  const anchorProxyRef = useRef<HTMLSpanElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const listScrollRef = useRef<HTMLDivElement>(null);
  const keyboardHighlightScrollRef = useRef<number | null>(null);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);
  const [menuView, setMenuView] = useState<PickerMenuView>("members");
  const [memberPickerAction, setMemberPickerAction] =
    useState<MemberAssignmentAction | null>(null);
  // Prefer the last placed side to keep view transitions stable, while still
  // allowing collision handling to choose another side when the content grows.
  const [preferredSide, setPreferredSide] = useState<PickerPopoverSide | null>(null);
  const [activeSubmenuMemberId, setActiveSubmenuMemberId] = useState<string | null>(null);
  const [activeSwapRecommendation, setActiveSwapRecommendation] =
    useState<ScheduleAssignmentSwapRecommendation | null>(null);
  const [guestDraft, setGuestDraft] = useState({
    guestId: "",
    name: "",
    email: "",
    phone: "",
    note: "",
  });
  const [assigningGuest, setAssigningGuest] = useState(false);
  const [editingGuest, setEditingGuest] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const duplicateFirstNameKeys = duplicateFirstNames || emptyDuplicateFirstNames;
  const currentAssigneeIsSelf = Boolean(
    !currentAssigneeIsGuest &&
      currentPrimaryMemberId &&
      currentPrimaryMemberId === selfMemberId,
  );
  const currentAssigneePresent =
    hasCurrentAssignee ?? Boolean(currentPrimaryMemberId);

  const { positionMembers } = useScheduleMemberPicker({
    members,
    positionId,
    assignmentQuery,
    currentPrimaryMemberId,
    duplicateFirstNames: duplicateFirstNameKeys,
    getIssue,
    getAssignmentActionIssues,
    getWarning,
    recommendationStats,
    canCreateMember: Boolean(onCreateMember),
  });

  const formatMemberLabel = (member: TeamRosterMember) =>
    scheduleMemberName(member, duplicateFirstNameKeys);

  const activeSubmenuMember = activeSubmenuMemberId
    ? members.find((member) => member.memberId === activeSubmenuMemberId)
    : undefined;

  const assignmentActionIssues =
    activeSubmenuMemberId && getAssignmentActionIssues
      ? getAssignmentActionIssues(activeSubmenuMemberId)
      : null;

  const updateAnchorRect = useCallback(() => {
    if (!anchorEl) {
      setAnchorRect((current) => current === null ? current : null);
      return;
    }
    const nextRect = anchorEl.getBoundingClientRect();
    setAnchorRect((current) => {
      if (
        current &&
        Math.abs(current.top - nextRect.top) < 0.5 &&
        Math.abs(current.left - nextRect.left) < 0.5 &&
        Math.abs(current.width - nextRect.width) < 0.5 &&
        Math.abs(current.height - nextRect.height) < 0.5
      ) {
        return current;
      }
      return nextRect;
    });
  }, [anchorEl]);

  useLayoutEffect(() => {
    updateAnchorRect();
  }, [updateAnchorRect, open]);

  useEffect(() => {
    if (!open || !anchorEl) return undefined;
    const ownerWindow = anchorEl.ownerDocument.defaultView;
    if (!ownerWindow) return undefined;
    const handleReposition = (event: Event) => {
      const content = contentRef.current;
      if (
        content &&
        event.target instanceof ownerWindow.Node &&
        content.contains(event.target)
      ) {
        return;
      }
      updateAnchorRect();
    };
    const handleResize = () => updateAnchorRect();
    ownerWindow.addEventListener("scroll", handleReposition, true);
    ownerWindow.addEventListener("resize", handleResize);
    return () => {
      ownerWindow.removeEventListener("scroll", handleReposition, true);
      ownerWindow.removeEventListener("resize", handleResize);
    };
  }, [anchorEl, open, updateAnchorRect]);

  useEffect(() => {
    if (!open) {
      setMenuView("members");
      setMemberPickerAction(null);
      setPreferredSide(null);
      setActiveSubmenuMemberId(null);
      setActiveSwapRecommendation(null);
      setHighlightedIndex(0);
      keyboardHighlightScrollRef.current = null;
      setGuestDraft({ guestId: "", name: "", email: "", phone: "", note: "" });
      setAssigningGuest(false);
      setEditingGuest(false);
      return;
    }
  }, [open]);

  const occupiedActionMenuAvailable =
    Boolean(currentAssigneePresent) &&
    Boolean(onAssignmentAction) &&
    Boolean(getAssignmentActionIssues);

  useEffect(() => {
    if (!open) return;
    setMenuView(occupiedActionMenuAvailable ? "occupiedActions" : "members");
    setMemberPickerAction(null);
    setActiveSubmenuMemberId(null);
    setActiveSwapRecommendation(null);
    setEditingGuest(false);
  }, [anchorEl, occupiedActionMenuAvailable, open]);

  useLayoutEffect(() => {
    if (!open) return;
    const side = readPopoverSide(contentRef.current);
    if (side) setPreferredSide(side);
  }, [menuView, open]);

  useLayoutEffect(() => {
    if (!open || !anchorRect || preferredSide) return undefined;
    let frame = 0;
    let attempts = 0;
    const captureSide = () => {
      const side = readPopoverSide(contentRef.current);
      if (side) {
        setPreferredSide(side);
        return;
      }
      attempts += 1;
      if (attempts >= 12) return;
      frame = window.requestAnimationFrame(captureSide);
    };
    frame = window.requestAnimationFrame(captureSide);
    return () => window.cancelAnimationFrame(frame);
  }, [open, anchorRect, preferredSide]);

  useEffect(() => {
    setHighlightedIndex(0);
  }, [assignmentQuery, positionMembers.length]);

  useEffect(() => {
    if (pendingSubmenu) {
      setMenuView("assignmentActions");
      setActiveSubmenuMemberId(pendingSubmenu.memberId);
    }
  }, [pendingSubmenu]);

  const resetMenuView = useCallback(() => {
    setMenuView(occupiedActionMenuAvailable ? "occupiedActions" : "members");
    setMemberPickerAction(null);
    setActiveSubmenuMemberId(null);
    setActiveSwapRecommendation(null);
    setEditingGuest(false);
  }, [occupiedActionMenuAvailable]);

  const runAssignmentAction = (memberId: string, action: MemberAssignmentAction) => {
    onAssignmentAction?.(memberId, action);
    resetMenuView();
  };

  const openAssignmentActions = (memberId: string) => {
    setActiveSubmenuMemberId(memberId);
    setMemberPickerAction(null);
    setMenuView("assignmentActions");
  };

  const openMemberPickerForAction = (action: MemberAssignmentAction) => {
    onAssignmentQueryChange("");
    setMemberPickerAction(action);
    setMenuView("members");
  };

  const openMoreOptions = () => {
    setMemberPickerAction(null);
    setMenuView("members");
  };

  const openCreateMember = () => {
    setMenuView("createMember");
  };

  const openCreateGuest = () => {
    setGuestDraft({
      guestId: "",
      name: assignmentQuery.trim(),
      email: "",
      phone: "",
      note: "",
    });
    setMenuView("createGuest");
  };

  const openRecentGuests = () => {
    setMenuView("recentGuests");
  };

  const openEditGuest = (guest: TeamScheduleGuest) => {
    setGuestDraft({
      guestId: guest.guestId,
      name: guest.name,
      email: guest.email || "",
      phone: guest.phone || "",
      note: guest.note || "",
    });
    setEditingGuest(true);
    setMenuView("createGuest");
  };

  const openSwapConfirmation = (
    recommendation: ScheduleAssignmentSwapRecommendation,
  ) => {
    setActiveSwapRecommendation(recommendation);
    setMenuView("swapConfirmation");
  };

  const assignGuest = async (
    guest: Omit<TeamScheduleGuest, "guestId"> & { guestId?: string },
  ) => {
    if (!onAssignGuest || assigningGuest) return;
    setAssigningGuest(true);
    try {
      await onAssignGuest(guest);
      resetMenuView();
      setGuestDraft({ guestId: "", name: "", email: "", phone: "", note: "" });
    } catch {
      // The parent owns the operator-facing error toast. Keep this form open so
      // the guest details can be corrected or retried without retyping them.
    } finally {
      setAssigningGuest(false);
    }
  };

  const submitCreateGuest = async () => {
    const name = guestDraft.name.trim();
    if (!name) return;
    if (editingGuest && onEditGuest) {
      setAssigningGuest(true);
      try {
        await onEditGuest({
          guestId: guestDraft.guestId,
          name,
          ...(guestDraft.email.trim() ? { email: guestDraft.email.trim() } : {}),
          ...(guestDraft.phone.trim() ? { phone: guestDraft.phone.trim() } : {}),
          ...(guestDraft.note.trim() ? { note: guestDraft.note.trim() } : {}),
        });
        resetMenuView();
        setGuestDraft({ guestId: "", name: "", email: "", phone: "", note: "" });
      } catch {
        // The parent owns the operator-facing error toast.
      } finally {
        setAssigningGuest(false);
      }
      return;
    }
    await assignGuest({
      ...(guestDraft.guestId ? { guestId: guestDraft.guestId } : {}),
      name,
      ...(guestDraft.email.trim() ? { email: guestDraft.email.trim() } : {}),
      ...(guestDraft.phone.trim() ? { phone: guestDraft.phone.trim() } : {}),
      ...(guestDraft.note.trim() ? { note: guestDraft.note.trim() } : {}),
    });
  };

  const removeGuest = async () => {
    if (!onRemoveGuest || !guestDraft.guestId || assigningGuest) return;
    setAssigningGuest(true);
    try {
      const removed = await onRemoveGuest(guestDraft.guestId);
      if (removed === false) return;
      resetMenuView();
      setGuestDraft({ guestId: "", name: "", email: "", phone: "", note: "" });
    } catch {
      // Keep the editor open so the removal can be retried.
    } finally {
      setAssigningGuest(false);
    }
  };

  const getSelectedActionIssue = (memberId: string) => {
    if (!memberPickerAction || !getAssignmentActionIssues) return "";
    const issues = getAssignmentActionIssues(memberId);
    const issueKey =
      memberPickerAction === "reverse_shadow"
        ? "reverseShadow"
        : memberPickerAction === "replace"
          ? "replace"
          : memberPickerAction;
    return issues[issueKey];
  };
  const selectableRows = positionMembers.filter(
    (row) => row.eligible && !getSelectedActionIssue(row.member.memberId),
  );
  const trimmedQuery = assignmentQuery.trim();
  const directAssignmentRows = selectableRows.filter((row) => {
    if (!currentPrimaryMemberId || !getAssignmentActionIssues) return true;
    return !getAssignmentActionIssues(row.member.memberId).replace;
  });
  // Recommendations are reserved for fully available people. Cautioned rows
  // remain selectable below them, where an operator can make an intentional choice.
  const recommendationRows = directAssignmentRows.filter((row) => !row.warning);
  const showRecommendations =
    menuView === "members" && !trimmedQuery && recommendationRows.length > 0;
  const recommendedRows = showRecommendations ? recommendationRows.slice(0, 3) : [];
  const recommendedMemberIds = new Set(
    recommendedRows.map((row) => row.member.memberId),
  );
  const visibleSelectableRows =
    recommendedRows.length > 0
      ? selectableRows.filter(
        (row) => !recommendedMemberIds.has(row.member.memberId),
      )
      : selectableRows;
  const showSwapRecommendations =
    menuView === "members" &&
    !trimmedQuery &&
    Boolean(currentPrimaryMemberId) &&
    swapRecommendations.length > 0 &&
    Boolean(onApplySwapRecommendation);

  let guestSubmitLabel = editingGuest
    ? "Save changes"
    : currentAssigneePresent
    ? "Replace & assign"
    : "Add & assign";
  if (assigningGuest) guestSubmitLabel = "Assigning…";
  // Guest memberIds are guestIds — skip the person already in this slot so they
  // are not offered again under Recent guests.
  const visibleRecentGuests = recentGuests
    .filter((guest) => guest.guestId !== currentPrimaryMemberId)
    .slice(0, 5);
  const currentGuest = recentGuests.find(
    (guest) => guest.guestId === currentPrimaryMemberId,
  );
  const matchingGuests = trimmedQuery
    ? recentGuests.filter((guest) =>
      guest.guestId !== currentPrimaryMemberId &&
      [guest.name, guest.email, guest.phone, guest.note].some((value) =>
        String(value || "").toLocaleLowerCase().includes(trimmedQuery.toLocaleLowerCase()),
      ),
    )
    : [];
  const selectGuest = (guest: TeamScheduleGuest) => {
    if (currentAssigneePresent) {
      setGuestDraft({
        guestId: guest.guestId,
        name: guest.name,
        email: guest.email || "",
        phone: guest.phone || "",
        note: guest.note || "",
      });
      setEditingGuest(false);
      setMenuView("createGuest");
      return;
    }
    void assignGuest(guest);
  };
  const showRecentGuestsEntry =
    menuView === "members" &&
    !trimmedQuery &&
    Boolean(onAssignGuest) &&
    visibleRecentGuests.length > 0;

  const showClearAssignmentOption =
    currentAssigneePresent &&
    !trimmedQuery &&
    menuView === "members" &&
    Boolean(onClearAssignment);

  const showClearShadowOptions =
    currentShadows.length > 0 &&
    !trimmedQuery &&
    menuView === "members" &&
    Boolean(onRemoveShadow);

  const showCurrentAssigneeRow =
    currentAssigneePresent &&
    menuView === "members" &&
    !pendingSubmenu;

  const showCreateOption = Boolean(onCreateMember) && !memberPickerAction;

  const showListContent =
    menuView === "occupiedActions" ||
    menuView === "assignmentActions" ||
    menuView === "createMember" ||
    menuView === "createGuest" ||
    menuView === "recentGuests" ||
    menuView === "swapConfirmation" ||
    Boolean(pendingSubmenu) ||
    selectableRows.length > 0 ||
    matchingGuests.length > 0 ||
    showSwapRecommendations ||
    showCreateOption ||
    showClearAssignmentOption ||
    showClearShadowOptions ||
    showCurrentAssigneeRow ||
    Boolean(onAssignGuest);

  const pickerOpen = open && Boolean(anchorRect);

  const handleSelectRow = (memberId: string, usesSubmenu: boolean) => {
    if (memberPickerAction) {
      runAssignmentAction(memberId, memberPickerAction);
      return;
    }
    if (usesSubmenu) {
      openAssignmentActions(memberId);
      return;
    }
    onSelectMember(memberId);
  };

  const renderSelectableRow = (
    row: ScheduleMemberPickerMember,
    index: number,
    rows: ScheduleMemberPickerMember[],
    keyPrefix = "",
  ) => {
    const memberLabel = formatMemberLabel(row.member);
    const optionIndex = selectableRows.findIndex(
      (item) => item.member.memberId === row.member.memberId,
    );
    const highlighted = optionIndex === highlightedIndex;
    const showPositionGroupDivider =
      shouldShowScheduleMemberPositionGroupDivider(rows, index, positionId);
    const key = `${keyPrefix}${row.member.memberId}`;

    if (row.usesSubmenu && !memberPickerAction) {
      return (
        <div key={key}>
          {showPositionGroupDivider ? (
            <ScheduleMemberPositionGroupDivider />
          ) : null}
          <div className="flex items-center gap-1">
          <button
            role="option"
            data-picker-option-index={optionIndex}
            aria-selected={highlighted}
            type="button"
            className={cn(
              "flex min-h-[32px] min-w-0 flex-1 cursor-pointer items-center gap-2 rounded px-2 py-1 text-left text-sm text-gray-100 hover:bg-gray-800",
              highlighted && "bg-gray-800",
            )}
            onMouseDown={(event) => {
              event.preventDefault();
              openAssignmentActions(row.member.memberId);
            }}
          >
            <MemberAvatar
              profileImageUrl={row.member.profileImageUrl}
              memberName={`${row.member.firstName} ${row.member.lastName}`}
              className="h-7 w-7"
            />
            <span className="min-w-0 flex-1">
              <MemberNameWithIndicator
                name={memberLabel}
                memberId={row.member.memberId}
                className="w-full"
                nameClassName="font-medium"
              />
              {row.warning ? (
                <span className="mt-0.5 block truncate text-xs text-amber-200">
                  {row.warning}
                </span>
              ) : null}
            </span>
            {row.warning ? <WarningBadge label={row.warning} /> : null}
            {row.desiresPosition ? <WantsThisIcon /> : null}
            <ChevronRight className="h-4 w-4 shrink-0 text-gray-400" aria-hidden />
          </button>
          </div>
        </div>
      );
    }

    return (
      <div key={key}>
        {showPositionGroupDivider ? (
          <ScheduleMemberPositionGroupDivider />
        ) : null}
        <div className="flex items-center gap-1">
        <button
          role="option"
          data-picker-option-index={optionIndex}
          aria-selected={highlighted}
          type="button"
          className={cn(
            "flex min-h-[32px] min-w-0 flex-1 cursor-pointer items-center gap-2 rounded px-2 py-1 text-left text-sm font-medium text-gray-100 hover:bg-gray-800",
            highlighted && "bg-gray-800",
          )}
          onMouseDown={(event) => {
            event.preventDefault();
            handleSelectRow(row.member.memberId, false);
          }}
        >
          <MemberAvatar
            profileImageUrl={row.member.profileImageUrl}
            memberName={`${row.member.firstName} ${row.member.lastName}`}
            className="h-7 w-7"
          />
          <span className="min-w-0 flex-1">
            <MemberNameWithIndicator
              name={memberLabel}
              memberId={row.member.memberId}
              className="w-full"
            />
            {row.warning ? (
              <span className="mt-0.5 block truncate text-xs font-normal text-amber-200">
                {row.warning}
              </span>
            ) : null}
          </span>
          {row.warning ? <WarningBadge label={row.warning} /> : null}
          {row.desiresPosition ? <WantsThisIcon /> : null}
        </button>
        </div>
      </div>
    );
  };

  const moveKeyboardHighlight = (nextIndex: number) => {
    if (nextIndex === highlightedIndex) return;
    keyboardHighlightScrollRef.current = nextIndex;
    setHighlightedIndex(nextIndex);
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveKeyboardHighlight(
        Math.min(
          highlightedIndex + 1,
          Math.max(selectableRows.length + matchingGuests.length - 1, 0),
        ),
      );
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveKeyboardHighlight(Math.max(highlightedIndex - 1, 0));
      return;
    }
    if (
      event.key === "Enter" &&
      menuView === "members" &&
      !trimmedQuery &&
      currentAssigneePresent &&
      onClearAssignment
    ) {
      event.preventDefault();
      onClearAssignment();
      return;
    }
    if (
      event.key === "Enter" &&
      menuView === "members" &&
      (selectableRows.length > 0 || matchingGuests.length > 0)
    ) {
      event.preventDefault();
      if (highlightedIndex < selectableRows.length) {
        const row = selectableRows[highlightedIndex];
        if (row) handleSelectRow(row.member.memberId, row.usesSubmenu);
      } else {
        const guest = matchingGuests[highlightedIndex - selectableRows.length];
        if (guest) selectGuest(guest);
      }
    }
  };

  useLayoutEffect(() => {
    if (listScrollRef.current) listScrollRef.current.scrollTop = 0;
  }, [menuView]);

  useLayoutEffect(() => {
    if (keyboardHighlightScrollRef.current !== highlightedIndex) return;
    keyboardHighlightScrollRef.current = null;
    const list = listScrollRef.current;
    const highlightedOption = list?.querySelector<HTMLElement>(
      `[data-picker-option-index="${highlightedIndex}"]`,
    );
    if (!list || !highlightedOption) return;
    const listBounds = list.getBoundingClientRect();
    const optionBounds = highlightedOption.getBoundingClientRect();
    if (optionBounds.top < listBounds.top) {
      list.scrollTop -= listBounds.top - optionBounds.top;
    } else if (optionBounds.bottom > listBounds.bottom) {
      list.scrollTop += optionBounds.bottom - listBounds.bottom;
    }
  }, [highlightedIndex]);

  if (!open || !anchorRect) return null;

  return (
    <Popover open={pickerOpen} modal={false}>
      <PopoverAnchor asChild>
        <span
          ref={anchorProxyRef}
          data-testid="schedule-assignment-anchor-proxy"
          aria-hidden
          className="pointer-events-none fixed z-40"
          style={{
            top: anchorRect.top,
            left: anchorRect.left,
            width: anchorRect.width,
            height: anchorRect.height,
          }}
        />
      </PopoverAnchor>
      <PopoverContent
        ref={contentRef}
        id={listboxId}
        data-schedule-assignment-menu
        aria-label={menuView === "createMember" ? "Add new member" : undefined}
        role={menuView === "createMember" ? "dialog" : menuView === "members" ? "listbox" : "menu"}
        align="start"
        side={preferredSide ?? "bottom"}
        sideOffset={4}
        avoidCollisions
        collisionPadding={8}
        className={cn(
          "relative z-50 min-w-48 overflow-hidden rounded-md border border-gray-700 bg-gray-900 p-0 shadow-xl",
          menuView === "createMember" ? "w-80 max-w-[calc(100vw-1rem)]" : "max-w-xs w-max",
        )}
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        {(menuView !== "occupiedActions" && menuView !== "createMember") || onClose ? <div className="border-b border-gray-800 p-2">
          <div className="flex min-w-0 items-center gap-1">
            {menuView !== "occupiedActions" && menuView !== "createMember" ? <div className="relative flex min-w-0 flex-1 items-stretch">
              <SearchInput
                inputRef={inputRef}
                label={label}
                hideLabel
                role="combobox"
                aria-label={label}
                aria-autocomplete="list"
                aria-controls={listboxId}
                aria-expanded={pickerOpen}
                className="min-w-0 flex-1"
                inputClassName="h-8 min-h-0 max-md:min-h-0 rounded-md border border-gray-800 bg-gray-950 py-1 pl-9 pr-8 text-sm text-white focus:border-gray-600 focus:outline-none"
                value={assignmentQuery}
                onChange={(value) => {
                  onAssignmentQueryChange(value);
                  setHighlightedIndex(0);
                  keyboardHighlightScrollRef.current = null;
                  if (listScrollRef.current) listScrollRef.current.scrollTop = 0;
                  setMenuView("members");
                  setActiveSubmenuMemberId(null);
                  setActiveSwapRecommendation(null);
                }}
                onKeyDown={handleInputKeyDown}
              />
              <div className="pointer-events-none absolute inset-y-0 left-2 flex items-center">
                <Search className="h-4 w-4 text-neutral-400" aria-hidden />
              </div>
            </div> : <span className="min-w-0 flex-1" />}
            {onClose ? (
              <Button
                type="button"
                variant="tertiary"
                svg={X}
                iconSize="sm"
                padding="p-1"
                className="shrink-0 text-gray-400 hover:text-white"
                aria-label="Close assignee picker"
                onMouseDown={(event) => {
                  event.preventDefault();
                  onClose();
                }}
              />
            ) : null}
          </div>
        </div> : null}
        <div ref={listScrollRef} data-testid="schedule-assignment-options" className={cn(
          "scrollbar-portal overflow-x-hidden overflow-y-auto",
          menuView === "createMember" ? "max-h-[min(38rem,calc(100dvh-4rem))]" : "max-h-[min(24rem,55dvh)]",
        )}>
          {menuView === "occupiedActions" ? (
            <OccupiedAssignmentActions
              currentAssigneeLabel={currentAssigneeLabel}
              currentAssigneeMemberId={currentPrimaryMemberId}
              currentAssigneeIsGuest={currentAssigneeIsGuest}
              currentAssigneeIsSelf={currentAssigneeIsSelf}
              onSelect={openMemberPickerForAction}
              onClearAssignment={onClearAssignment}
              onMoreOptions={openMoreOptions}
            />
          ) : pendingSubmenu && menuView === "assignmentActions" ? (
            <MemberAssignmentSubmenu
              title={pendingSubmenu.title}
              memberId={pendingSubmenu.memberId}
              issues={pendingSubmenu.issues}
              onBack={pendingSubmenu.onBack}
              onReplace={pendingSubmenu.onReplace}
              onAddShadow={pendingSubmenu.onAddShadow}
              onAddReverseShadow={pendingSubmenu.onAddReverseShadow}
            />
          ) : menuView === "assignmentActions" &&
            activeSubmenuMemberId &&
            activeSubmenuMember &&
            assignmentActionIssues ? (
            <MemberAssignmentSubmenu
              title={`Assign ${formatMemberLabel(activeSubmenuMember)}`}
              memberId={activeSubmenuMember.memberId}
              issues={assignmentActionIssues}
              onBack={resetMenuView}
              onReplace={() => runAssignmentAction(activeSubmenuMemberId, "replace")}
              onAddShadow={() => runAssignmentAction(activeSubmenuMemberId, "shadow")}
              onAddReverseShadow={() =>
                runAssignmentAction(activeSubmenuMemberId, "reverse_shadow")
              }
            />
          ) : menuView === "createMember" ? (
            onCreateMember ? <ScheduleQuickMemberForm
              churchId={churchId}
              teamName={teamName}
              positionName={positionName}
              initialName={assignmentQuery}
              members={members}
              candidateDirectory={candidateDirectory}
              rosterMembersComplete={rosterMembersComplete}
              onSubmit={onCreateMember}
              onCancel={resetMenuView}
              onSuccess={resetMenuView}
            /> : null
          ) : menuView === "createGuest" ? (
            <form
              className="space-y-2 p-2"
              onSubmit={(event) => {
                event.preventDefault();
                void submitCreateGuest();
              }}
            >
                <p className="px-1 text-xs font-semibold text-gray-300">
                  {editingGuest ? "Edit guest" : "Add guest"}
                </p>
                <p className="px-1 text-xs text-gray-500">
                  This person will only appear on the schedule.
                </p>
              {!editingGuest && currentAssigneePresent ? (
                <p className="px-1 text-xs text-amber-200">
                  This will replace {currentAssigneeLabel} in this slot.
                </p>
              ) : null}
              <Input
                autoFocus
                hideLabel
                label="Guest name"
                placeholder="Name"
                inputClassName="border-gray-700 bg-gray-950 focus:border-gray-500"
                value={guestDraft.name}
                onChange={(value) =>
                  setGuestDraft((draft) => ({ ...draft, name: String(value) }))
                }
              />
              <Input
                hideLabel
                label="Guest email"
                placeholder="Email (optional)"
                inputClassName="border-gray-700 bg-gray-950 focus:border-gray-500"
                value={guestDraft.email}
                onChange={(value) =>
                  setGuestDraft((draft) => ({ ...draft, email: String(value) }))
                }
              />
              <Input
                hideLabel
                label="Guest phone"
                placeholder="Phone (optional)"
                inputClassName="border-gray-700 bg-gray-950 focus:border-gray-500"
                value={guestDraft.phone}
                onChange={(value) =>
                  setGuestDraft((draft) => ({ ...draft, phone: String(value) }))
                }
              />
              <Input
                hideLabel
                label="Guest note"
                placeholder="Note (optional)"
                inputClassName="border-gray-700 bg-gray-950 focus:border-gray-500"
                value={guestDraft.note}
                onChange={(value) =>
                  setGuestDraft((draft) => ({ ...draft, note: String(value) }))
                }
              />
              {positionName ? (
                <p className="px-1 text-xs text-gray-500">Position: {positionName}</p>
              ) : null}
              <div className="flex items-center justify-between gap-2 pt-1">
                {editingGuest && onRemoveGuest ? (
                  <Button
                    type="button"
                    variant="destructive"
                    padding="px-2 py-1"
                    className="text-xs"
                    disabled={assigningGuest}
                    onClick={() => {
                      void removeGuest();
                    }}
                  >
                    Remove from schedule
                  </Button>
                ) : <span />}
                <Button
                  type="button"
                  variant="tertiary"
                  padding="px-2 py-1"
                  className="text-xs"
                  onMouseDown={(event) => {
                    event.preventDefault();
                    resetMenuView();
                  }}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  padding="px-3 py-1"
                  className="text-xs"
                  disabled={!guestDraft.name.trim() || assigningGuest}
                  isLoading={assigningGuest}
                >
                  {guestSubmitLabel}
                </Button>
              </div>
            </form>
          ) : menuView === "recentGuests" ? (
            <div className="p-1">
              <Button
                type="button"
                variant="tertiary"
                svg={ChevronLeft}
                iconSize="sm"
                padding="px-2 py-1"
                className="mb-1 text-xs"
                onMouseDown={(event) => {
                  event.preventDefault();
                  resetMenuView();
                }}
              >
                Back
              </Button>
              <p className="px-2 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-wide text-violet-200">
                Recent guests
              </p>
              {visibleRecentGuests.map((guest) => (
                <div key={guest.guestId} className="flex min-w-0 items-center gap-1">
                  <button
                    type="button"
                    role="menuitem"
                    disabled={assigningGuest}
                    className="flex min-h-[32px] min-w-0 flex-1 items-center gap-2 rounded px-2 py-1 text-left text-sm text-gray-100 hover:bg-gray-800 disabled:opacity-60"
                    onMouseDown={(event) => {
                      event.preventDefault();
                      if (currentAssigneePresent) {
                        setGuestDraft({
                          guestId: guest.guestId,
                          name: guest.name,
                          email: guest.email || "",
                          phone: guest.phone || "",
                          note: guest.note || "",
                        });
                        setEditingGuest(false);
                        setMenuView("createGuest");
                        return;
                      }
                      void assignGuest(guest);
                    }}
                  >
                    <span className="min-w-0 flex-1 truncate font-medium">{guest.name}</span>
                    <span className="shrink-0 rounded-full border border-violet-400/40 bg-violet-500/15 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-violet-200">
                      Guest
                    </span>
                  </button>
                  {editableGuestIds.has(guest.guestId) && onEditGuest ? (
                    <Button
                      type="button"
                      variant="tertiary"
                      padding="px-2 py-1"
                      className="shrink-0 text-xs text-violet-200"
                      aria-label={`Edit ${guest.name}`}
                      onMouseDown={(event) => {
                        event.preventDefault();
                        openEditGuest(guest);
                      }}
                    >
                      Edit
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          ) : menuView === "swapConfirmation" && activeSwapRecommendation ? (
            <div className="space-y-3 p-2">
              <Button
                type="button"
                variant="tertiary"
                svg={ChevronLeft}
                iconSize="sm"
                padding="px-2 py-1"
                className="text-xs"
                onMouseDown={(event) => {
                  event.preventDefault();
                  resetMenuView();
                }}
              >
                Back
              </Button>
              <div className="px-1">
                <p className="text-xs font-semibold uppercase tracking-wide text-cyan-200">
                  Recommended swap
                </p>
                <p className="mt-1 text-sm font-semibold text-white">
                  This will make 2 changes.
                </p>
                <ol className="mt-2 list-decimal space-y-1 pl-4 text-xs text-gray-300">
                  <li>
                    Move <MemberNameWithIndicator
                      name={activeSwapRecommendation.currentMemberLabel}
                      memberId={activeSwapRecommendation.currentMemberId}
                    /> from{" "}
                    {activeSwapRecommendation.targetPositionLabel} to{" "}
                    {activeSwapRecommendation.sourcePositionLabel}
                  </li>
                  <li>
                    Assign <MemberNameWithIndicator
                      name={activeSwapRecommendation.candidateLabel}
                      memberId={activeSwapRecommendation.candidateMemberId}
                    /> to{" "}
                    {activeSwapRecommendation.targetPositionLabel}
                  </li>
                </ol>
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="tertiary"
                  padding="px-2 py-1"
                  className="text-xs"
                  onMouseDown={(event) => {
                    event.preventDefault();
                    resetMenuView();
                  }}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  padding="px-3 py-1"
                  className="text-xs"
                  onMouseDown={(event) => {
                    event.preventDefault();
                    onApplySwapRecommendation?.(activeSwapRecommendation);
                  }}
                >
                  Apply swap
                </Button>
              </div>
            </div>
          ) : (
            <div className="p-1">
              {showListContent ? (
                <>
                  {showCurrentAssigneeRow ? (
                    <div
                      className="mb-1 border-b border-gray-600 px-2 py-1.5"
                      aria-label={`Current assignee, ${currentAssigneeLabel}${currentAssigneeIsSelf ? ", You" : ""}`}
                    >
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-orange-300/90">
                        Current assignee
                      </p>
                      <div className="mt-0.5 flex items-center gap-1.5">
                        <p className="wrap-break-word text-sm font-semibold text-white">
                          <MemberNameWithIndicator
                            name={currentAssigneeLabel}
                            memberId={currentAssigneeIsGuest ? undefined : currentPrimaryMemberId}
                            className="min-w-0"
                            nameClassName="whitespace-normal wrap-break-word"
                          />
                        </p>
                        {currentAssigneeIsGuest ? (
                          <>
                            <span className="rounded-full border border-violet-400/40 bg-violet-500/15 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-violet-200">
                              Guest
                            </span>
                            {currentGuest && editableGuestIds.has(currentGuest.guestId) && onEditGuest ? (
                              <Button
                                type="button"
                                variant="tertiary"
                                padding="px-1.5 py-0.5"
                                className="text-[10px] text-violet-200"
                                aria-label={`Edit ${currentGuest.name}`}
                                onMouseDown={(event) => {
                                  event.preventDefault();
                                  openEditGuest(currentGuest);
                                }}
                              >
                                Edit
                              </Button>
                            ) : null}
                          </>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                  {showClearAssignmentOption ? (
                    <Button
                      type="button"
                      variant="tertiary"
                      padding="px-2 py-1"
                      className="w-full justify-start text-sm font-medium text-rose-200 hover:bg-gray-800"
                      onMouseDown={(event) => {
                        event.preventDefault();
                        onClearAssignment?.();
                      }}
                    >
                      Clear assignment
                    </Button>
                  ) : null}
                  {showClearShadowOptions
                    ? currentShadows.map((shadow) => (
                      <Button
                        key={`${shadow.kind}-${shadow.memberId}`}
                        type="button"
                        variant="tertiary"
                        padding="px-2 py-1"
                        className="w-full justify-start text-sm font-medium text-rose-200 hover:bg-gray-800"
                        onMouseDown={(event) => {
                          event.preventDefault();
                          onRemoveShadow?.(shadow.memberId, shadow.kind);
                        }}
                      >
                        Remove {shadowKindLabel(shadow.kind).toLowerCase()}: {" "}
                        <MemberNameWithIndicator
                          name={shadow.label}
                          memberId={shadow.memberId}
                        />
                      </Button>
                    ))
                    : null}
                  {recommendedRows.length > 0 ? (
                    <div
                      role="group"
                      aria-label="Recommended"
                      className={cn(
                        (showCurrentAssigneeRow || showClearAssignmentOption) && "mt-1",
                      )}
                    >
                      <p className="px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-cyan-200">
                        Recommended
                      </p>
                      {recommendedRows.map((row, index) =>
                        renderSelectableRow(
                          row,
                          index,
                          recommendedRows,
                          "recommended-",
                        ),
                      )}
                    </div>
                  ) : null}
                  {matchingGuests.length > 0 ? (
                    <div role="group" aria-label="Guests" className="mt-1 border-t border-gray-800 pt-1">
                      <p className="px-2 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-wide text-violet-200">
                        Guests
                      </p>
                      {matchingGuests.map((guest, index) => {
                        const warning = getGuestWarning?.(guest.guestId) || "";
                        return (
                          <div key={`guest-${guest.guestId}`} className="flex min-w-0 items-center gap-1">
                            <button
                              type="button"
                              role="option"
                              data-picker-option-index={selectableRows.length + index}
                              aria-selected={selectableRows.length + index === highlightedIndex}
                              disabled={assigningGuest}
                              className="flex min-h-[32px] min-w-0 flex-1 items-center gap-2 rounded px-2 py-1 text-left text-sm text-gray-100 hover:bg-gray-800 disabled:opacity-60"
                              onMouseDown={(event) => {
                                event.preventDefault();
                                selectGuest(guest);
                              }}
                            >
                              <span className="min-w-0 flex-1">
                                <span className="block truncate font-medium">{guest.name}</span>
                                {warning ? <span className="mt-0.5 block truncate text-xs text-amber-200">{warning}</span> : null}
                              </span>
                              <span className="shrink-0 rounded-full border border-violet-400/40 bg-violet-500/15 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-violet-200">Guest</span>
                            </button>
                            {editableGuestIds.has(guest.guestId) && onEditGuest ? (
                              <Button type="button" variant="tertiary" padding="px-2 py-1" className="shrink-0 text-xs text-violet-200" aria-label={`Edit ${guest.name}`} onMouseDown={(event) => { event.preventDefault(); openEditGuest(guest); }}>Edit</Button>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                  {visibleSelectableRows.length > 0 ? (
                    <div
                      className={cn(
                        recommendedRows.length > 0 && "mt-1 border-t border-gray-800 pt-1",
                      )}
                    >
                      {recommendedRows.length > 0 ? (
                        <p className="px-2 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-wide text-gray-500">
                          All available members
                        </p>
                      ) : null}
                      {visibleSelectableRows.map((row, index) =>
                        renderSelectableRow(row, index, visibleSelectableRows),
                      )}
                    </div>
                  ) : null}
                  {showSwapRecommendations ? (
                    <div
                      className={cn(
                        "mt-1 border-t border-gray-800 px-1 pb-1 pt-2",
                        recommendedRows.length === 0 &&
                        visibleSelectableRows.length === 0 &&
                        !showCurrentAssigneeRow &&
                        !showClearAssignmentOption &&
                        "mt-0 border-t-0 pt-1",
                      )}
                    >
                      <p className="px-1 pb-1 text-[10px] font-semibold uppercase tracking-wide text-amber-200">
                        Possible swaps
                      </p>
                      {swapRecommendations.map((recommendation) => (
                        <button
                          key={recommendation.swapId}
                          type="button"
                          className="flex min-w-0 w-full flex-col rounded px-2 py-1.5 text-left hover:bg-gray-800"
                          onMouseDown={(event) => {
                            event.preventDefault();
                            openSwapConfirmation(recommendation);
                          }}
                        >
                          <span className="flex w-full min-w-0 items-center gap-1 text-sm font-medium text-gray-100">
                            <span className="shrink-0">Move</span>
                            <span className="min-w-0 truncate">
                              <MemberNameWithIndicator
                                name={recommendation.currentMemberLabel}
                                memberId={recommendation.currentMemberId}
                                className="w-full"
                              />
                            </span>
                            <span className="shrink-0">to</span>
                            <span className="min-w-0 truncate">
                              {recommendation.sourcePositionLabel}
                            </span>
                          </span>
                          <span className="flex w-full min-w-0 items-center gap-1 text-xs text-gray-400">
                            <span className="shrink-0">Assign</span>
                            <span className="min-w-0 truncate">
                              <MemberNameWithIndicator
                                name={recommendation.candidateLabel}
                                memberId={recommendation.candidateMemberId}
                                className="w-full"
                              />
                            </span>
                            <span className="shrink-0">here</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                  {showCreateOption ? (
                    <div
                      className={cn(
                        "px-2 pb-1 pt-2 text-xs text-gray-400",
                        (selectableRows.length > 0 || showSwapRecommendations) &&
                        "mt-1 border-t border-gray-800",
                      )}
                    >
                      <Button
                        type="button"
                        variant="tertiary"
                        svg={Plus}
                        iconSize="sm"
                        color="#22d3ee"
                        padding="px-2 py-1"
                        className="mt-1 w-full justify-start text-sm font-medium text-cyan-300 hover:bg-gray-800"
                        onClick={openCreateMember}
                      >
                        Add new member
                      </Button>
                    </div>
                  ) : null}
                  {onAssignGuest ? (
                    <div
                      className={cn(
                        "px-1 pb-1 pt-1",
                        (selectableRows.length > 0 ||
                          showSwapRecommendations ||
                          showCreateOption) &&
                        "mt-1 border-t border-gray-800",
                      )}
                    >
                      {showRecentGuestsEntry ? (
                        <button
                          type="button"
                          className="flex min-w-0 w-full items-center gap-2 rounded px-2 py-1 text-left text-sm font-medium text-violet-200 hover:bg-gray-800"
                          onMouseDown={(event) => {
                            event.preventDefault();
                            openRecentGuests();
                          }}
                        >
                          <span className="min-w-0 flex-1 truncate">Recent guests</span>
                          <ChevronRight
                            className="h-4 w-4 shrink-0 text-violet-300/80"
                            aria-hidden
                          />
                        </button>
                      ) : null}
                      <Button
                        type="button"
                        variant="tertiary"
                        svg={Plus}
                        iconSize="sm"
                        color="#c4b5fd"
                        padding="px-2 py-1"
                        className="w-full justify-start text-sm font-medium text-violet-200 hover:bg-gray-800"
                        onMouseDown={(event) => {
                          event.preventDefault();
                          openCreateGuest();
                        }}
                      >
                        Add guest
                      </Button>
                    </div>
                  ) : null}
                </>
              ) : (
                <p className="px-2 py-1 text-xs text-gray-500">
                  No eligible members.
                </p>
              )}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
});
ScheduleAssignmentPicker.displayName = "ScheduleAssignmentPicker";

export default ScheduleAssignmentPicker;
