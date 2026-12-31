import { useCallback, useContext, useEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import { Camera, UserPlus, X } from "lucide-react";
import { useLocation, useNavigate, useNavigationType, useSearchParams } from "react-router-dom";
import Button from "../../../components/Button/Button";
import { DropdownMenuItem } from "../../../components/ui/DropdownMenu";
import Checkbox from "../../../components/Checkbox/Checkbox";
import Input from "../../../components/Input/Input";
import Select from "../../../components/Select/Select";
import SearchableSelect from "../../../components/SearchableSelect";
import TextArea from "../../../components/TextArea/TextArea";
import DeleteModal from "../../../components/Modal/DeleteModal";
import Modal from "../../../components/Modal/Modal";
import RecordSmsConsentModal from "./RecordSmsConsentModal";
import VolunteerPersonalAccessControls from "./VolunteerPersonalAccessControls";
import BirthDateField from "../components/BirthDateField";
import { getBirthDateValidationError } from "../../../utils/birthDate";
import {
  formatUsPhoneInput,
  formatUsPhoneNumber,
  normalizeUsPhoneNumberForComparison,
} from "../../../utils/phoneNumber";
import { buildShareablePublicPathUrl } from "../../../utils/environment";
import FormActionButtons from "../components/FormActionButtons";
import EntityFormDangerActions from "../components/EntityFormDangerActions";
import { GlobalInfoContext } from "../../../context/globalInfo";
import { useToast } from "../../../context/toastContext";
import {
  archiveTeamRosterMember,
  createTeamRosterMember,
  deleteTeamRosterMember,
  inviteTeamRosterMember,
  linkTeamRosterMember,
  listChurchMembers,
  unlinkTeamRosterMember,
  updateTeamRosterMember,
  removeTeamRosterMemberFromTeam,
  type TeamRosterCandidate,
  type TeamMemberTeamProfile,
  type TeamRosterMemberPayload,
} from "../../../api/auth";
import type {
  ChurchMemberRow,
  TeamPosition,
  TeamRecord,
  TeamRosterMember,
} from "../../../api/authTypes";
import type { MenuItemType } from "../../../types";
import generateRandomId from "../../../utils/generateRandomId";
import CreatePanel from "../CreatePanel";
import PortableDataActions from "../../../components/PortableDataTransfer/PortableDataActions";
import AddTeamMembersDialog from "../components/AddTeamMembersDialog";
import {
  MemberFilterPanel,
  MemberListFilterToolbar,
  MEMBER_FILTER_PANEL_ID,
} from "../components/MemberListFilters";
import TeamsCrossSectionLink from "../components/TeamsCrossSectionLink";
import TeamsReturnToolbar from "../components/TeamsReturnToolbar";
import TeamMemberProfileEditor, {
  type TeamMemberProfileEditorStatus,
} from "./TeamMemberProfileEditor";
import MemberTeamProfileFields from "./MemberTeamProfileFields";
import MemberServiceAvailabilityEditor from "./MemberServiceAvailabilityEditor";
import EntityMultiSelect from "../EntityMultiSelect";
import EntityRow from "../components/EntityRow";
import {
  CurrentUserMemberIndicator,
  useCurrentMemberId,
} from "../components/CurrentUserMemberIndicator";
import { MemberAssignmentsDetails } from "../components/MemberAssignmentsSummary";
import MemberAvatar from "../../../components/MemberAvatar/MemberAvatar";
import BlockoutDatesField from "../components/BlockoutDatesField";
import { showApiErrorToast } from "../../../utils/apiErrorToast";
import { uploadImageToCloudinary } from "../../../containers/Media/utils/cloudinaryUpload";
import { deleteCloudinaryAsset } from "../../../utils/cloudinaryUtils";
import {
  countMemberAssignmentsOnTeam,
  describeDeletionImpacts,
  memberMatchesListQuery,
  memberName,
  normalizeSafeRosterMember,
  sortTeamRosterMembersAlphabetically,
} from "../teamsUtils";
import { getMemberListAssignments } from "../memberListAssignments";
import { hasMemberContactInfo } from "../memberContactInfo";
import {
  TEAMS_MEMBER_EDIT_SEARCH_PARAM,
  TEAMS_MEMBER_LIST_TEAM_FILTER_PARAM,
  TEAMS_TEAM_SEARCH_PARAM,
  TEAMS_SECTION_PATHS,
  buildSectionReturnTo,
  buildTeamsMemberEditPath,
  buildTeamsPositionEditPath,
} from "../teamsReturnNavigation";
import { useTeamsReturnNavigation } from "../hooks/useTeamsReturnNavigation";
import { useTeamsUnsavedChanges } from "../hooks/useTeamsUnsavedChanges";
import { useTeamsNavigationGuard } from "../TeamsNavigationGuardContext";
import {
  countActiveMemberListFilters,
  emptyMemberListFilters,
  memberMatchesListFilters,
} from "../teamsSelectors";
import type { TeamsData } from "../types";
import {
  DEFAULT_SERVING_FREQUENCY,
  emptyRecurringAvailability,
  isMinorOnDate,
  recurringAvailabilityWeekOptions,
  servingFrequencyOptions,
} from "../memberPreferences";

// Key used to track an in-flight save for the create form, which has no member
// id yet. Existing members are tracked by their own memberId.
const CREATE_SAVING_KEY = "__create__";
const MAX_PROFILE_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * Membership lives on `team.memberIds`, so a member's teams have to be read off
 * the team list rather than the member. A `teamMemberships` entry counts too:
 * holding a role on a team is a form of belonging to it.
 *
 * Sorted so a draft built here compares cleanly against one the operator has
 * been toggling, whose selection order is arbitrary.
 */
const readMemberTeamIds = (member: TeamRosterMember, teams: TeamRecord[]) =>
  Array.from(
    new Set([
      ...teams
        .filter((team) => (team.memberIds || []).includes(member.memberId))
        .map((team) => team.teamId),
      ...Object.keys(member.teamMemberships || {}),
    ]),
  ).sort();

const getManagedTeamsForMember = (
  member: TeamRosterMember,
  teams: TeamRecord[],
) => member.archivedAt ? [] : teams
  .filter((team) => !team.archivedAt && (team.memberIds || []).includes(member.memberId))
  .sort((left, right) =>
    left.name.localeCompare(right.name, undefined, { sensitivity: "base" }) ||
    left.teamId.localeCompare(right.teamId),
  );

const sameIdSet = (left: string[], right: string[]) => {
  const leftIds = new Set(left);
  const rightIds = new Set(right);
  return leftIds.size === rightIds.size && [...leftIds].every((id) => rightIds.has(id));
};

/**
 * The editor's draft for a member, or a blank one for the create form. Kept in
 * one place because the same shape is needed to seed the form, to reset it, and
 * to decide whether anything is unsaved.
 */
const buildMemberDraft = (
  member: TeamRosterMember | null,
  teamIds: string[],
): TeamRosterMemberPayload => ({
  title: member?.title || "",
  firstName: member?.firstName || "",
  lastName: member?.lastName || "",
  email: member?.email || "",
  phoneNumber: formatUsPhoneNumber(member?.phoneNumber),
  birthDate: member?.birthDate || null,
  isMinor: Boolean(member?.isMinor),
  servingFrequency: member?.servingFrequency || DEFAULT_SERVING_FREQUENCY,
  recurringAvailability:
    member?.recurringAvailability || emptyRecurringAvailability(),
  positionIds: member?.positionIds || [],
  desiredPositionIds: member?.desiredPositionIds || [],
  teamIds,
  teamMemberships: member?.teamMemberships || {},
  qualifications: member?.qualifications || [],
  blockoutDates: member?.blockoutDates || [],
  notes: member?.notes || "",
  profileImageUrl: member?.profileImageUrl || "",
  profileImagePublicId: member?.profileImagePublicId || "",
});

type MemberManagerProps = {
  members: TeamRosterMember[];
  isLoading?: boolean;
  positions: TeamPosition[];
  data: TeamsData;
  canEdit: boolean;
  canEditAllTeams?: boolean;
  canManageMemberLifecycle?: boolean;
  candidateRosterDataReady?: boolean;
  candidateRosterScopeKey?: string;
  canEditMember?: (member: TeamRosterMember) => boolean;
  teamProfileReadyMemberIds?: ReadonlySet<string>;
  serviceTimeZone?: string;
  serviceTimeZoneStatus?: "loading" | "ready" | "error";
  onSaved: (member: TeamRosterMember, replaceId?: string) => void;
  onIdentityChanged?: () => void;
  /** Applies rosters the server changed by joining this member to a team. */
  onTeamSaved: (team: TeamRecord) => void;
  onArchived: () => void;
  onRemoved: (memberId: string) => void;
  onImported?: () => void | Promise<void>;
  onSmsConsentRecorded?: () => Promise<void> | void;
  onSmsEligibilityRefresh?: (memberId: string, phoneNumber: string, previousPhoneNumber: string) => Promise<void>;
  onScopedProfileSaved?: (memberId: string) => void | Promise<void>;
  onRosterMutationReconcile?: (memberIds: string[]) => void | Promise<void>;
};

const MemberManager = ({
  members,
  isLoading = false,
  positions,
  data,
  canEdit,
  canEditAllTeams = true,
  canManageMemberLifecycle = true,
  candidateRosterDataReady = true,
  candidateRosterScopeKey = "",
  canEditMember: canEditMemberProp,
  teamProfileReadyMemberIds,
  serviceTimeZone = "",
  serviceTimeZoneStatus = "loading",
  onSaved,
  onIdentityChanged,
  onTeamSaved,
  onArchived,
  onRemoved,
  onImported,
  onSmsConsentRecorded,
  onSmsEligibilityRefresh,
  onScopedProfileSaved,
  onRosterMutationReconcile,
}: MemberManagerProps) => {
  const context = useContext(GlobalInfoContext);
  const selfMemberId = useCurrentMemberId();
  const { showToast, removeToast } = useToast();
  const churchId = context?.churchId || "";
  const currentChurchIdRef = useRef(churchId);
  currentChurchIdRef.current = churchId;
  const currentUserId = context?.userId || "";
  const canEditMember = useCallback(
    (member: TeamRosterMember) =>
      canEdit && (canEditMemberProp ? canEditMemberProp(member) : true),
    [canEdit, canEditMemberProp],
  );
  /**
   * Inviting and listing church accounts both hit admin-only endpoints
   * (`createInvite`, `listChurchMembers` — both `requireAdminSession`). `canEdit`
   * includes Teams editors, so gating those controls on it alone would show a
   * non-admin an invite that 403s and a picker that is always empty.
   * Account linking stays on `canEditAllTeams`: scoped Team managers do not
   * receive account-linking authority.
   */
  const isChurchAdmin = context?.role === "admin";
  const [smsEligibilityRefreshState, setSmsEligibilityRefreshState] = useState<Record<string, {
    churchId: string;
    phoneNumber: string;
    previousPhoneNumber: string;
    status: "checking" | "error";
  }>>({});
  const smsEligibilityRefreshVersionsRef = useRef(new Map<string, number>());
  const refreshSmsEligibility = useCallback(async (member: TeamRosterMember, previousPhoneNumber: string) => {
    if (!onSmsEligibilityRefresh) return;
    const requestKey = `${churchId}:${member.memberId}`;
    const version = (smsEligibilityRefreshVersionsRef.current.get(requestKey) || 0) + 1;
    smsEligibilityRefreshVersionsRef.current.set(requestKey, version);
    const phoneNumber = member.phoneNumber || "";
    setSmsEligibilityRefreshState((current) => ({
      ...current,
      [requestKey]: { churchId, phoneNumber, previousPhoneNumber, status: "checking" },
    }));
    try {
      await onSmsEligibilityRefresh(member.memberId, phoneNumber, previousPhoneNumber);
      if (smsEligibilityRefreshVersionsRef.current.get(requestKey) === version) {
        setSmsEligibilityRefreshState((current) => {
          const next = { ...current };
          delete next[requestKey];
          return next;
        });
      }
    } catch {
      if (smsEligibilityRefreshVersionsRef.current.get(requestKey) === version) {
        setSmsEligibilityRefreshState((current) => ({
          ...current,
          [requestKey]: { churchId, phoneNumber, previousPhoneNumber, status: "error" },
        }));
      }
    }
  }, [churchId, onSmsEligibilityRefresh]);
  const getCurrentSmsEligibility = (member: TeamRosterMember) => {
    const eligibility = data.smsEligibilityByMemberId?.[member.memberId];
    if (
      !eligibility ||
      normalizeUsPhoneNumberForComparison(eligibility.phoneNumber) !==
        normalizeUsPhoneNumberForComparison(member.phoneNumber)
    ) return undefined;
    return eligibility;
  };
  const hasUnresolvedSmsEligibilityRefresh = (member: TeamRosterMember) => {
    const refreshState = smsEligibilityRefreshState[`${churchId}:${member.memberId}`];
    return Boolean(
      refreshState?.churchId === churchId &&
      normalizeUsPhoneNumberForComparison(refreshState.phoneNumber) ===
        normalizeUsPhoneNumberForComparison(member.phoneNumber),
    );
  };
  const [isUpdatingLink, setIsUpdatingLink] = useState(false);
  const [isInviting, setIsInviting] = useState(false);
  const [churchAccounts, setChurchAccounts] = useState<ChurchMemberRow[]>([]);
  const [showAccountPicker, setShowAccountPicker] = useState(false);
  const [editing, setEditing] = useState<TeamRosterMember | null>(null);
  const canEditActiveMember = editing
    ? canEdit && editing.churchId === churchId && canEditMember(editing)
    : canEdit;
  const [showCreate, setShowCreate] = useState(false);
  const [showAddMembers, setShowAddMembers] = useState(false);
  const [removeFromTeamBusy, setRemoveFromTeamBusy] = useState(false);
  const [removeFromTeamTarget, setRemoveFromTeamTarget] = useState<{
    member: TeamRosterMember;
    team: TeamRecord;
  } | null>(null);
  const [deleting, setDeleting] = useState<TeamRosterMember | null>(null);
  const [recordingSmsConsentFor, setRecordingSmsConsentFor] = useState<TeamRosterMember | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [draft, setDraftState] = useState<TeamRosterMemberPayload>(() =>
    buildMemberDraft(null, []),
  );
  const draftRevisionRef = useRef(0);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const setDraft = useCallback((next: SetStateAction<TeamRosterMemberPayload>) => {
    draftRevisionRef.current += 1;
    setDraftState(next);
  }, []);
  const activeEditorSessionRef = useRef(0);
  const profileImageSelectionRevisionRef = useRef(0);
  const returnToListAfterContextualCreateRef = useRef(false);
  const saveDraftSnapshotsRef = useRef(new Map<string, {
    draft: TeamRosterMemberPayload;
    pendingImage: File | null;
    imageRevision: number;
  }>());
  const [savedMembershipBaseline, setSavedMembershipBaseline] = useState<{
    memberId: string;
    teamIds: string[];
  } | null>(null);
  const [profileImageUploading, setProfileImageUploading] = useState(false);
  const [pendingProfileImage, setPendingProfileImage] = useState<File | null>(null);
  const [pendingProfileImagePreviewUrl, setPendingProfileImagePreviewUrl] =
    useState("");
  const profileImageInputRef = useRef<HTMLInputElement>(null);
  const profileImageSelectionToastIdRef = useRef<string | null>(null);
  useEffect(() => {
    return () => {
      if (pendingProfileImagePreviewUrl) {
        URL.revokeObjectURL(pendingProfileImagePreviewUrl);
      }
    };
  }, [pendingProfileImagePreviewUrl]);
  const derivedMinorStatus = isMinorOnDate(draft.birthDate);
  // Members with a save currently in flight, keyed by memberId (or
  // CREATE_SAVING_KEY for a new member). Tracking per-editor keeps the Save
  // spinner on the member actually saving and lets editing continue back-to-back
  // in the background.
  const [savingIds, setSavingIds] = useState<Set<string>>(() => new Set());
  const [availabilityHasPendingChanges, setAvailabilityHasPendingChanges] = useState(false);
  const [availabilitySavingMemberId, setAvailabilitySavingMemberId] = useState("");
  const [listQuery, setListQuery] = useState("");
  const [listFilters, setListFilters] = useState(emptyMemberListFilters);
  const [draftListFilters, setDraftListFilters] = useState(emptyMemberListFilters);
  const [showFilters, setShowFilters] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  const { returnTo, finishEditing } = useTeamsReturnNavigation();
  const { requestDiscardAction } = useTeamsNavigationGuard();
  const lastAppliedEditIdentityRef = useRef<{
    churchId: string; memberId: string; teamId: string;
  } | null>(null);
  const lastAppliedListTeamFilterRef = useRef("");
  const pendingEditIdentityRef = useRef<typeof lastAppliedEditIdentityRef.current>(null);
  const consumedCreateLocationKeyRef = useRef<string | null>(null);
  const [scopedTeamId, setScopedTeamId] = useState("");
  const [scopedProfileStatus, setScopedProfileStatus] =
    useState<TeamMemberProfileEditorStatus | null>(null);
  const [editRouteError, setEditRouteError] = useState("");
  const routeEditMemberId = searchParams.get(TEAMS_MEMBER_EDIT_SEARCH_PARAM)?.trim() || "";
  const routeTeamId = searchParams.get(TEAMS_TEAM_SEARCH_PARAM)?.trim() || "";
  const routeFilterTeamId = searchParams.get(TEAMS_MEMBER_LIST_TEAM_FILTER_PARAM)?.trim() || "";

  // The list filter has its own URL key; `teamId` remains the member editor's
  // restricted-profile context. Resolve filters only from this church's team
  // projection (scoped managers receive only teams they may manage).
  useEffect(() => {
    if (isLoading) return;
    const knownTeam = routeFilterTeamId
      ? data.teams.find((team) => team.teamId === routeFilterTeamId)
      : undefined;
    // During a church switch the previous projection can remain rendered for a
    // short time. Wait for its replacement instead of consuming the new URL.
    if (knownTeam && knownTeam.churchId !== churchId) return;
    const filterIdentity = `${churchId}:${routeFilterTeamId}:${knownTeam?.archivedAt ? "archived" : knownTeam ? "active" : "missing"}`;
    if (lastAppliedListTeamFilterRef.current === filterIdentity) return;
    const requestedTeam = routeFilterTeamId
      ? data.teams.find((team) => team.teamId === routeFilterTeamId && team.churchId === churchId && !team.archivedAt)
      : undefined;
    if (routeFilterTeamId && !requestedTeam) {
      lastAppliedListTeamFilterRef.current = filterIdentity;
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete(TEAMS_MEMBER_LIST_TEAM_FILTER_PARAM);
      setSearchParams(nextParams, { replace: true, state: location.state });
      return;
    }
    lastAppliedListTeamFilterRef.current = filterIdentity;
    setListQuery("");
    setListFilters({ ...emptyMemberListFilters(), teamIds: requestedTeam ? [requestedTeam.teamId] : [] });
    setDraftListFilters({ ...emptyMemberListFilters(), teamIds: requestedTeam ? [requestedTeam.teamId] : [] });
  }, [churchId, data.teams, isLoading, routeFilterTeamId, searchParams, location.state, setSearchParams]);

  const updateMemberEditRoute = useCallback((memberId: string, teamId: string) => {
    const nextParams = new URLSearchParams(searchParams);
    if (memberId) nextParams.set(TEAMS_MEMBER_EDIT_SEARCH_PARAM, memberId);
    else nextParams.delete(TEAMS_MEMBER_EDIT_SEARCH_PARAM);
    if (teamId) nextParams.set(TEAMS_TEAM_SEARCH_PARAM, teamId);
    else nextParams.delete(TEAMS_TEAM_SEARCH_PARAM);
    setSearchParams(nextParams, { replace: true, state: location.state });
  }, [location.state, searchParams, setSearchParams]);

  const openMemberEditor = useCallback(
    (member: TeamRosterMember, requestedTeamId = "") => {
      if (currentChurchIdRef.current !== churchId || member.churchId !== churchId) return;
      activeEditorSessionRef.current += 1;
      profileImageSelectionRevisionRef.current += 1;
      const availableTeams = canEditAllTeams
        ? []
        : getManagedTeamsForMember(member, data.teams);
      const selectedTeamId = canEditAllTeams
        ? requestedTeamId
        : availableTeams.find((team) => team.teamId === requestedTeamId)?.teamId ||
          availableTeams[0]?.teamId ||
          "";
      const editRouteTeamId = canEditAllTeams
        ? requestedTeamId || routeTeamId
        : selectedTeamId;
      setScopedTeamId(selectedTeamId);
      setAvailabilityHasPendingChanges(false);
      setAvailabilitySavingMemberId("");
      setScopedProfileStatus(null);
      setEditRouteError("");
      lastAppliedEditIdentityRef.current = {
        churchId, memberId: member.memberId, teamId: editRouteTeamId,
      };
      pendingEditIdentityRef.current = null;
      updateMemberEditRoute(member.memberId, editRouteTeamId);
      setShowFilters(false);
      setPendingProfileImage(null);
      setPendingProfileImagePreviewUrl("");
      setEditing(member);
      returnToListAfterContextualCreateRef.current = false;
      setShowCreate(true);
      const teamIds = readMemberTeamIds(member, data.teams);
      setSavedMembershipBaseline({ memberId: member.memberId, teamIds });
      setDraft(buildMemberDraft(member, teamIds));
    },
    [canEditAllTeams, churchId, data.teams, routeTeamId, setDraft, updateMemberEditRoute],
  );

  const selectMember = useCallback((member: TeamRosterMember) => {
    if (editing?.memberId === member.memberId) return;
    requestDiscardAction(() => openMemberEditor(member, scopedTeamId || routeTeamId || routeFilterTeamId));
  }, [editing?.memberId, openMemberEditor, requestDiscardAction, routeFilterTeamId, routeTeamId, scopedTeamId]);

  useEffect(() => {
    pendingEditIdentityRef.current = routeEditMemberId
      ? { churchId, memberId: routeEditMemberId, teamId: routeTeamId }
      : null;
    if (!routeEditMemberId) setEditRouteError("");
  }, [canEdit, churchId, isLoading, routeEditMemberId, routeTeamId]);

  useEffect(() => {
    const state = location.state as {
      teamsCreateMember?: {
        teamId?: string;
        searchName?: string;
        returnToListAfterSave?: boolean;
      };
    } | null;
    const createRequest = state?.teamsCreateMember;
    const teamId = createRequest?.teamId;
    if (!teamId || !canEdit || consumedCreateLocationKeyRef.current === location.key) return;
    if (!data.teams.some((team) => team.teamId === teamId && !team.archivedAt)) return;
    consumedCreateLocationKeyRef.current = location.key;
    lastAppliedEditIdentityRef.current = null;
    pendingEditIdentityRef.current = null;
    activeEditorSessionRef.current += 1;
    profileImageSelectionRevisionRef.current += 1;
    setEditing(null);
    returnToListAfterContextualCreateRef.current = createRequest?.returnToListAfterSave === true;
    setSavedMembershipBaseline(null);
    const nameParts = (createRequest?.searchName || "").trim().split(/\s+/).filter(Boolean);
    const firstName = nameParts.shift() || "";
    setDraft({
      ...buildMemberDraft(null, [teamId]),
      firstName,
      lastName: nameParts.join(" "),
    });
    setShowCreate(true);
    navigate(`${location.pathname}${location.search}`, { replace: true, state: { ...(state || {}), teamsCreateMember: undefined } });
  }, [canEdit, data.teams, location.key, location.pathname, location.search, location.state, navigate, setDraft]);

  useEffect(() => {
    if (!showCreate) return;
    setShowFilters(false);
  }, [showCreate]);

  const closeFilters = useCallback(() => {
    setShowFilters(false);
  }, []);

  const applyListFilters = useCallback((filters: typeof listFilters) => {
    const previousTeamIds = listFilters.teamIds;
    setListFilters(filters);
    setDraftListFilters(filters);
    if (JSON.stringify(previousTeamIds) !== JSON.stringify(filters.teamIds)) setListQuery("");
    const nextParams = new URLSearchParams(searchParams);
    const nextTeamFilterId = filters.teamIds.length === 1 ? filters.teamIds[0] : "";
    if (nextTeamFilterId) nextParams.set(TEAMS_MEMBER_LIST_TEAM_FILTER_PARAM, nextTeamFilterId);
    else nextParams.delete(TEAMS_MEMBER_LIST_TEAM_FILTER_PARAM);
    const nextTeam = nextTeamFilterId ? data.teams.find((team) => team.teamId === nextTeamFilterId) : undefined;
    lastAppliedListTeamFilterRef.current = `${churchId}:${nextTeamFilterId}:${nextTeam?.archivedAt ? "archived" : nextTeam ? "active" : "missing"}`;
    setSearchParams(nextParams, { replace: true, state: location.state });
  }, [churchId, data.teams, listFilters.teamIds, location.state, searchParams, setSearchParams]);

  const clearFilters = useCallback(() => {
    applyListFilters(emptyMemberListFilters());
  }, [applyListFilters]);

  const handleFiltersOpenChange = useCallback(
    (next: boolean) => {
      if (next) {
        setDraftListFilters(listFilters);
        setShowFilters(true);
        return;
      }
      closeFilters();
    },
    [closeFilters, listFilters],
  );

  useEffect(() => {
    if (!showFilters) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeFilters();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [closeFilters, showFilters]);

  const positionsById = useMemo(
    () => new Map(data.positions.map((position) => [position.positionId, position])),
    [data.positions],
  );
  const positionTeamIdById = useMemo(
    () =>
      new Map(positions.map((position) => [position.positionId, position.teamId])),
    [positions],
  );
  const teamNameById = useMemo(
    () => new Map(data.teams.map((team) => [team.teamId, team.name])),
    [data.teams],
  );
  const teamsById = useMemo(
    () => new Map(data.teams.map((team) => [team.teamId, team])),
    [data.teams],
  );
  const teamIdsByMemberId = useMemo(() => {
    const teamIds = new Map<string, string[]>();
    data.teams.forEach((team) => {
      (team.memberIds || []).forEach((memberId) => {
        const memberTeamIds = teamIds.get(memberId) || [];
        memberTeamIds.push(team.teamId);
        teamIds.set(memberId, memberTeamIds);
      });
    });
    return teamIds;
  }, [data.teams]);
  const memberAssignmentsById = useMemo(
    () =>
      new Map(
        members.map((member) => [
          member.memberId,
          getMemberListAssignments(
            member,
            teamIdsByMemberId.get(member.memberId) || [],
            teamsById,
            positionsById,
          ),
        ]),
      ),
    [members, positionsById, teamIdsByMemberId, teamsById],
  );
  const activeFilterCount = countActiveMemberListFilters(listFilters);
  // Teams the member belongs to right now, i.e. before anything in this draft.
  const joinedTeamIds = useMemo(
    () => editing
      ? savedMembershipBaseline?.memberId === editing.memberId
        ? savedMembershipBaseline.teamIds
        : readMemberTeamIds(editing, data.teams)
      : [],
    [data.teams, editing, savedMembershipBaseline],
  );

  const membersInListScope = useMemo(
    () =>
      listFilters.includeArchived
        ? members
        : members.filter((member) => !member.archivedAt),
    [listFilters.includeArchived, members],
  );

  const filteredMembers = useMemo(
    () =>
      sortTeamRosterMembersAlphabetically(
        members.filter((member) => {
          const assignments = memberAssignmentsById.get(member.memberId) || [];
          const positionNames = assignments
            .map((assignment) => assignment.positionName)
            .filter(Boolean) as string[];
          const teamNames = assignments.map((assignment) => assignment.teamName);
          if (!memberMatchesListQuery(member, listQuery, positionNames, teamNames)) {
            return false;
          }
          return memberMatchesListFilters(member, listFilters, teamsById);
        }),
      ),
    [members, listQuery, listFilters, memberAssignmentsById, teamsById],
  );
  const contextualTeam = listFilters.teamIds.length === 1
    ? data.teams.find((team) => team.teamId === listFilters.teamIds[0]) || null
    : null;
  const canManageContextualTeam = Boolean(
    contextualTeam && contextualTeam.churchId === churchId && !contextualTeam.archivedAt && canEdit &&
    data.teams.some((team) => team.teamId === contextualTeam.teamId),
  );

  const createMemberForContextualTeam = (searchName: string) => {
    if (!contextualTeam || !canManageContextualTeam) return;
    const teamId = contextualTeam.teamId;
    requestDiscardAction(() => {
      setShowAddMembers(false);
      navigate(location.pathname + location.search, {
        state: { teamsCreateMember: { teamId, searchName, returnToListAfterSave: true } },
      });
    });
  };

  const handleTeamRosterAdded = (
    team: TeamRecord,
    safeMember: TeamRosterCandidate & Pick<TeamRosterMember, "churchId">,
  ) => {
    onTeamSaved?.(team);
    const currentMember = members.find((item) => item.memberId === safeMember.memberId);
    // Roster endpoints intentionally return a safe projection. Keep the full
    // global profile already in the directory and overlay only returned values.
    onSaved(currentMember
      ? { ...currentMember, ...safeMember }
      : normalizeSafeRosterMember(safeMember));
  };
  const isScopedTeamManager = canEdit && !canEditAllTeams;
  const managedVisibleMemberIds = useMemo(
    () => new Set(
      data.teams
        .filter((team) => !team.archivedAt)
        .flatMap((team) => team.memberIds || []),
    ),
    [data.teams],
  );
  const memberGroups = useMemo(() => {
    if (!isScopedTeamManager) {
      return [{ key: "all", label: "", members: filteredMembers }];
    }
    return [
      {
        key: "managed",
        label: "Your teams",
        members: filteredMembers.filter((member) => managedVisibleMemberIds.has(member.memberId)),
      },
      {
        key: "other",
        label: "Other members",
        members: filteredMembers.filter((member) => !managedVisibleMemberIds.has(member.memberId)),
      },
    ];
  }, [filteredMembers, isScopedTeamManager, managedVisibleMemberIds]);
  const isScopedMemberEditing = Boolean(editing && !canEditAllTeams);
  const scopedTeamOptions = useMemo(
    () => editing && !canEditAllTeams
      ? getManagedTeamsForMember(editing, data.teams)
      : [],
    [canEditAllTeams, data.teams, editing],
  );
  const scopedTeam = scopedTeamOptions.find((team) => team.teamId === scopedTeamId) || null;
  const scopedInitialProfile = useMemo<TeamMemberTeamProfile | undefined>(() => {
    if (
      !editing ||
      !scopedTeam ||
      !teamProfileReadyMemberIds?.has(editing.memberId) ||
      !Array.isArray(editing.positionIds) ||
      !Array.isArray(editing.desiredPositionIds) ||
      !Array.isArray(editing.qualifications) ||
      !editing.teamMemberships ||
      typeof editing.teamMemberships !== "object" ||
      Array.isArray(editing.teamMemberships)
    ) return undefined;

    const positionsById = new Map(data.positions.map((position) => [position.positionId, position]));
    const allPositionIds = [...editing.positionIds, ...editing.desiredPositionIds];
    if (allPositionIds.some((positionId) => {
      const position = positionsById.get(positionId);
      return typeof positionId !== "string" || !position ||
        position.positionId !== positionId || position.churchId !== churchId || !position.teamId;
    })) return undefined;
    const areasById = new Map(data.qualificationAreas.map((area) => [area.areaId, area]));
    if (editing.qualifications.some((qualification) => {
      if (!qualification || typeof qualification !== "object" || Array.isArray(qualification)) return true;
      const area = areasById.get(qualification.areaId);
      const level = qualification.levelId
        ? data.qualificationLevels.find((item) => item.levelId === qualification.levelId)
        : null;
      return typeof qualification.qualificationId !== "string" || !qualification.qualificationId.trim() ||
        typeof qualification.areaId !== "string" || !area || area.churchId !== churchId ||
        qualification.teamId !== area.teamId ||
        (qualification.levelId && (!level || level.churchId !== churchId || level.areaId !== area.areaId)) ||
        (qualification.status !== undefined && !["in_training", "completed", "expired"].includes(qualification.status)) ||
        (qualification.completedAt !== undefined && typeof qualification.completedAt !== "string") ||
        (qualification.expiresAt !== undefined && typeof qualification.expiresAt !== "string") ||
        (qualification.notes !== undefined && typeof qualification.notes !== "string");
    })) return undefined;

    const teamId = scopedTeam.teamId;
    const membership = editing.teamMemberships[teamId];
    if (membership && (
      typeof membership !== "object" ||
      Array.isArray(membership) ||
      (membership.teamId !== undefined && membership.teamId !== teamId)
    )) return undefined;
    if (membership?.isTeamLead !== undefined && typeof membership.isTeamLead !== "boolean") return undefined;
    if (membership?.roleId !== undefined && membership.roleId !== null && membership.roleId !== "" &&
        (typeof membership.roleId !== "string" || !data.teamRoles.some((role) =>
          role.roleId === membership.roleId && role.teamId === teamId && role.churchId === churchId))) {
      return undefined;
    }

    return {
      teamId,
      positionIds: editing.positionIds.filter((positionId) =>
        positionsById.get(positionId)?.teamId === teamId),
      desiredPositionIds: editing.desiredPositionIds.filter((positionId) =>
        positionsById.get(positionId)?.teamId === teamId),
      membership: {
        ...(membership?.roleId ? { roleId: membership.roleId } : {}),
        isTeamLead: membership?.isTeamLead === true,
      },
      qualifications: editing.qualifications.filter((qualification) =>
        qualification.teamId === teamId),
    };
  }, [churchId, data.positions, data.qualificationAreas, data.qualificationLevels, data.teamRoles,
    editing, scopedTeam, teamProfileReadyMemberIds]);
  const scopedProfileIdentity = editing && scopedTeam
    ? `${churchId}:${scopedTeam.teamId}:${editing.memberId}`
    : "";
  const currentScopedProfileStatus = scopedProfileStatus?.identity === scopedProfileIdentity
    ? scopedProfileStatus
    : null;

  const getMembershipStatus = (member: TeamRosterMember) => {
    if (member.teamMembershipStatus) return member.teamMembershipStatus;
    if (!canEditAllTeams || data.truncated === true) return "unknown" as const;
    const activeTeams = data.teams.filter((team) => !team.archivedAt);
    if (!activeTeams.every((team) => Array.isArray(team.memberIds))) return "unknown" as const;
    return activeTeams.some((team) => team.memberIds?.includes(member.memberId))
      ? "assigned" as const
      : "none" as const;
  };

  const handleScopedTeamChange = useCallback((nextTeamId: string) => {
    if (!editing || nextTeamId === scopedTeamId) return;
    if (!scopedTeamOptions.some((team) => team.teamId === nextTeamId)) return;
    requestDiscardAction(() => {
      const member = members.find((candidate) => candidate.memberId === editing.memberId) || editing;
      openMemberEditor(member, nextTeamId);
    });
  }, [editing, members, openMemberEditor, requestDiscardAction, scopedTeamId, scopedTeamOptions]);
  const reset = () => {
    if (profileImageSelectionToastIdRef.current) {
      removeToast(profileImageSelectionToastIdRef.current);
      profileImageSelectionToastIdRef.current = null;
    }
    activeEditorSessionRef.current += 1;
    profileImageSelectionRevisionRef.current += 1;
    returnToListAfterContextualCreateRef.current = false;
    setEditing(null);
    setShowCreate(false);
    setScopedTeamId("");
    setAvailabilityHasPendingChanges(false);
    setAvailabilitySavingMemberId("");
    setScopedProfileStatus(null);
    setEditRouteError("");
    lastAppliedEditIdentityRef.current = null;
    pendingEditIdentityRef.current = null;
    setSavedMembershipBaseline(null);
    setDraft(buildMemberDraft(null, []));
    setProfileImageUploading(false);
    setPendingProfileImage(null);
    setPendingProfileImagePreviewUrl("");
  };

  const uploadProfileImage = async (file: File) => {
    if (!canEditActiveMember || !file.type.startsWith("image/")) {
      showToast("Choose an image file.", "error");
      return;
    }
    if (file.size > MAX_PROFILE_IMAGE_BYTES) {
      showToast("Profile images must be 5 MB or smaller.", "error");
      return;
    }
    profileImageSelectionRevisionRef.current += 1;
    setPendingProfileImage(file);
    setPendingProfileImagePreviewUrl(URL.createObjectURL(file));
    if (profileImageSelectionToastIdRef.current) {
      removeToast(profileImageSelectionToastIdRef.current);
    }
    profileImageSelectionToastIdRef.current = showToast(
      "Profile image selected. Save the member to upload it.",
      "success",
    );
  };

  const cancelEditing = () => {
    requestDiscardAction(() => {
      reset();
      updateMemberEditRoute("", "");
    });
  };

  const returnToOrigin = () => {
    if (isSavingCurrent) return;
    requestDiscardAction(() => finishEditing(reset));
  };

  const confirmDelete = async () => {
    if (!canEdit || (deleting && !canEditMember(deleting))) return;
    if (!deleting) return;
    const member = deleting;
    if (member.memberId.startsWith("local-")) {
      onRemoved(member.memberId);
      setDeleting(null);
      return;
    }
    setDeleteBusy(true);
    onRemoved(member.memberId);
    try {
      await deleteTeamRosterMember(churchId, member.memberId);
      setDeleting(null);
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not delete this member.");
      onSaved(member);
    } finally {
      setDeleteBusy(false);
    }
  };

  const confirmRemoveFromSelectedTeam = async () => {
    const target = removeFromTeamTarget;
    const currentTeam = target ? data.teams.find((team) => team.teamId === target.team.teamId) : null;
    if (!target || !currentTeam || currentTeam.churchId !== churchId || currentTeam.archivedAt || !canEdit || removeFromTeamBusy) return;
    if (!currentTeam.memberIds?.includes(target.member.memberId)) {
      setRemoveFromTeamTarget(null);
      return;
    }
    setRemoveFromTeamBusy(true);
    try {
      const result = await removeTeamRosterMemberFromTeam(churchId, currentTeam.teamId, target.member.memberId);
      onTeamSaved?.(result.team);
      const currentMember = members.find((item) => item.memberId === target.member.memberId) || target.member;
      const mergedMember = { ...currentMember, ...result.member };
      onSaved(mergedMember, mergedMember.memberId);
      setRemoveFromTeamTarget(null);
      void onRosterMutationReconcile?.([target.member.memberId]);
      showToast(`Removed ${memberName(currentMember)} from ${currentTeam.name}.`, "success");
    } catch (error) {
      showApiErrorToast(showToast, error, `Could not remove this member from ${currentTeam.name}.`);
    } finally {
      setRemoveFromTeamBusy(false);
    }
  };

  // Fetched only when the operator asks for the picker. Linking someone else is
  // rare next to claiming your own record, so loading the church's accounts on
  // every member open would be a request paid for on the common path and used
  // on the uncommon one.
  useEffect(() => {
    // Also loaded for an already-linked member, so the panel can name the
    // address notifications will actually go to. Linked members are the
    // minority, so this stays off the common path.
    if (!isChurchAdmin) return;
    if (!churchId || (!showAccountPicker && !editing?.userId)) return;
    let cancelled = false;
    void listChurchMembers(churchId)
      .then((result) => {
        if (!cancelled) setChurchAccounts(result.members || []);
      })
      .catch(() => {
        // Non-fatal: "This is me" still works without the picker.
      });
    return () => {
      cancelled = true;
    };
  }, [churchId, showAccountPicker, editing?.userId, isChurchAdmin]);

  // Close the picker when moving between members so it never carries one
  // member's selection UI onto another.
  useEffect(() => {
    setShowAccountPicker(false);
  }, [editing?.memberId]);

  const linkedUserIds = useMemo(
    () =>
      new Set(
        members
          .map((member) => member.userId)
          .filter((userId): userId is string => Boolean(userId)),
      ),
    [members],
  );

  /**
   * The member record this account has already claimed, if any.
   *
   * An account may hold at most one member per church, so once this is set
   * "This is me" would fail on every other member. Hiding it there keeps a
   * self-claim offer from appearing on all sixty people in a roster the
   * operator is only managing on someone else's behalf.
   */
  const selfLinkedMember = useMemo(
    () =>
      currentUserId
        ? members.find((member) => member.userId === currentUserId)
        : undefined,
    [members, currentUserId],
  );

  /**
   * The address a linked member is actually reachable at.
   *
   * Read from the account rather than copied onto the member: an account email
   * can change, and a copy would silently go stale while still looking
   * authoritative. The member's own email stays the fallback for people who
   * have no account.
   */
  const linkedAccountEmail = useMemo(() => {
    if (!editing?.userId) return "";
    const row = churchAccounts.find((item) => item.userId === editing.userId);
    return row?.user?.email || "";
  }, [churchAccounts, editing?.userId]);

  /**
   * Mirrors the server's check so a typo is caught before a save round-trip
   * rather than coming back as a toast. Deliberately permissive for the same
   * reason the server is: over-strict patterns reject valid real addresses, and
   * a wrong address costs a bounced notification, not a broken roster.
   */
  const emailError = useMemo(() => {
    const value = (draft.email || "").trim();
    if (!value) return "";
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
      ? ""
      : "Enter a valid email address.";
  }, [draft.email]);

  /**
   * An invite can only go to the address already stored on the member, since
   * that is what the server reads. A typed-but-unsaved change would otherwise
   * mail the previous address while the form showed the new one.
   */
  const canInviteMember = useMemo(() => {
    const saved = (editing?.email || "").trim().toLowerCase();
    if (!saved) return false;
    return (draft.email || "").trim().toLowerCase() === saved;
  }, [editing?.email, draft.email]);

  const linkableAccounts = useMemo(
    () =>
      churchAccounts
        .filter(
          (row) =>
            row.status === "active" &&
            row.userId &&
            row.userId !== currentUserId &&
            !linkedUserIds.has(row.userId),
        )
        .map((row) => ({
          label:
            row.user?.displayName || row.user?.email || row.userId,
          value: row.userId,
        })),
    [churchAccounts, currentUserId, linkedUserIds],
  );

  /**
   * Emails a member an invite bound to their record, so accepting it both
   * creates their account and links it here — no address matching involved.
   */
  const inviteMemberToAccount = async (member: TeamRosterMember) => {
    if (!canEdit || !canEditMember(member) || isInviting || !member.email) return;
    setIsInviting(true);
    try {
      await inviteTeamRosterMember(churchId, {
        email: member.email,
        memberId: member.memberId,
      });
      const next: TeamRosterMember = {
        ...member,
        invitedAt: new Date().toISOString(),
      };
      onSaved(next);
      setEditing((current) =>
        current?.memberId === member.memberId ? next : current,
      );
      showToast(`Invite sent to ${member.email}.`);
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not send the invite.");
    } finally {
      setIsInviting(false);
    }
  };

  const copySmsOptInLink = async () => {
    if (!navigator.clipboard?.writeText) {
      showToast("Couldn't copy the text message consent link.", "error");
      return;
    }

    try {
      const url = buildShareablePublicPathUrl(
        `/sms-opt-in/${encodeURIComponent(churchId)}`,
      );
      await navigator.clipboard.writeText(url);
      showToast("Text message consent link copied.");
    } catch {
      showToast("Couldn't copy the text message consent link.", "error");
    }
  };

  /**
   * Claims or releases this member record for the signed-in account.
   *
   * Not optimistic: a wrong link routes another person's schedule, so the list
   * is only updated once the server confirms. The cost is a brief spinner on an
   * action taken a handful of times per member, which is the right trade.
   */
  const updateMemberLink = async (
    member: TeamRosterMember,
    action: "link" | "unlink",
    targetUserId?: string,
  ) => {
    if (!canEditAllTeams || !canEditMember(member) || isUpdatingLink) return;
    setIsUpdatingLink(true);
    try {
      if (action === "link") {
        await linkTeamRosterMember(churchId, member.memberId, targetUserId);
      } else {
        await unlinkTeamRosterMember(churchId, member.memberId);
      }
      const next: TeamRosterMember = {
        ...member,
        userId:
          action === "link" ? targetUserId || currentUserId : undefined,
      };
      onSaved(next);
      // The open panel renders from `editing`, not from the list, so it has to
      // be advanced too — otherwise the status text and buttons keep showing
      // the pre-link state until the member is reopened.
      setEditing((current) =>
        current?.memberId === member.memberId ? next : current,
      );
      setShowAccountPicker(false);
      onIdentityChanged?.();
      showToast(
        action === "link"
          ? targetUserId && targetUserId !== currentUserId
            ? "Linked to that account."
            : "Linked to your account."
          : "Unlinked from the account.",
      );
    } catch (error) {
      showApiErrorToast(
        showToast,
        error,
        action === "link"
          ? "Could not link this member to your account."
          : "Could not unlink this member.",
      );
    } finally {
      setIsUpdatingLink(false);
    }
  };

  const submit = async () => {
    if (!canEditActiveMember) return;
    const birthdayError = getBirthDateValidationError(draft.birthDate);
    if (birthdayError) {
      showToast(birthdayError, "neutral");
      return;
    }
    const wasEditing = editing;
    const savingKey = wasEditing?.memberId ?? CREATE_SAVING_KEY;
    // Ignore a repeat submit for the same editor while its save is pending —
    // this prevents a fast double-click on "Create" from making duplicates.
    if (
      savingIds.has(savingKey) ||
      (wasEditing && availabilitySavingMemberId === wasEditing.memberId)
    ) return;
    const editorSession = activeEditorSessionRef.current;
    const submittedDraftRevision = draftRevisionRef.current;
    const submittedImageRevision = profileImageSelectionRevisionRef.current;
    saveDraftSnapshotsRef.current.set(savingKey, {
      draft,
      pendingImage: pendingProfileImage,
      imageRevision: submittedImageRevision,
    });
    setSavingIds((prev) => new Set(prev).add(savingKey));
    if (profileImageSelectionToastIdRef.current) {
      removeToast(profileImageSelectionToastIdRef.current);
      profileImageSelectionToastIdRef.current = null;
    }
    const membershipChanged = wasEditing
      ? !sameIdSet(draft.teamIds || [], joinedTeamIds)
      : true;
    let body: TeamRosterMemberPayload = {
      ...draft,
      blockoutDates: draft.blockoutDates.filter(
        (range) => range.startDate || range.endDate,
      ),
    };
    if (wasEditing) {
      body.expectedUpdatedAt = wasEditing.updatedAt || "";
    }
    if (wasEditing && membershipChanged) {
      body = {
        ...body,
        teamIds: draft.teamIds || [],
        baseTeamIds: joinedTeamIds,
      };
    } else if (wasEditing) {
      // Keep the server's current roster when this save only changes member
      // details or positions. An omitted teamIds field is a no-op for roster
      // membership, while the server still adds teams required by positions.
      delete body.teamIds;
      delete body.baseTeamIds;
    }
    const previousProfileImagePublicId = wasEditing?.profileImagePublicId || "";
    const profileImageToUpload = pendingProfileImage;
    let profileImageUploadFailed = false;
    let uploadedProfileImagePublicId = "";
    try {
      if (profileImageToUpload) {
        setProfileImageUploading(true);
        try {
          const uploaded = await uploadImageToCloudinary(
            profileImageToUpload,
            context?.uploadPreset || "bpqu4ma5",
            "portable-media",
            {},
            { folder: `member-profiles/${churchId || "unassigned"}` },
          );
          uploadedProfileImagePublicId = uploaded.public_id;
          body = {
            ...body,
            profileImageUrl: uploaded.secure_url,
            profileImagePublicId: uploaded.public_id,
          };
        } catch (error) {
          profileImageUploadFailed = true;
          showApiErrorToast(
            showToast,
            error,
            "The member will be saved, but the profile image could not be uploaded.",
          );
        } finally {
          setProfileImageUploading(false);
        }
      }

      const localMemberId =
        wasEditing?.memberId || `local-member-${generateRandomId()}`;
      const optimisticMember: TeamRosterMember = {
        churchId,
        memberId: localMemberId,
        title: body.title?.trim() || "",
        firstName: body.firstName.trim(),
        lastName: body.lastName.trim(),
        email: (body.email || "").trim().toLowerCase(),
        phoneNumber: (body.phoneNumber || "").trim(),
        birthDate: body.birthDate || null,
        isMinor: Boolean(body.isMinor),
        servingFrequency: body.servingFrequency || DEFAULT_SERVING_FREQUENCY,
        recurringAvailability:
          body.recurringAvailability || emptyRecurringAvailability(),
        positionIds: body.positionIds,
        desiredPositionIds: body.desiredPositionIds || [],
        teamMemberships: body.teamMemberships || {},
        qualifications: body.qualifications || [],
        blockoutDates: body.blockoutDates,
        notes: body.notes || "",
        profileImageUrl: body.profileImageUrl || "",
        profileImagePublicId: body.profileImagePublicId || "",
        archivedAt: wasEditing?.archivedAt || null,
      };
      const savedRecord = wasEditing
        ? { ...wasEditing, ...optimisticMember }
        : optimisticMember;
      onSaved(savedRecord);
      let response = wasEditing
        ? await updateTeamRosterMember(churchId, wasEditing.memberId, body)
        : await createTeamRosterMember(churchId, body);
      const finalMember: TeamRosterMember = {
        ...response.member,
        // Keep the editor's image fields authoritative when an older server
        // response omits optional profile-image fields.
        profileImageUrl:
          body.profileImageUrl !== undefined
            ? body.profileImageUrl
            : response.member.profileImageUrl || "",
        profileImagePublicId:
          body.profileImagePublicId !== undefined
            ? body.profileImagePublicId
            : response.member.profileImagePublicId || "",
      };
      // The response's team documents may still be waiting for the parent page
      // to propagate them back through props. Overlay them locally before
      // deriving the saved membership baseline.
      const teamsAfterSave = response.teams?.length
        ? response.teams.reduce((currentTeams, savedTeam) => {
            const index = currentTeams.findIndex(
              (team) => team.teamId === savedTeam.teamId,
            );
            if (index < 0) return [...currentTeams, savedTeam];
            return currentTeams.map((team, teamIndex) =>
              teamIndex === index ? savedTeam : team,
            );
          }, data.teams)
        : data.teams;
      const finalTeamIds = response.membershipTeamIds ||
        readMemberTeamIds(finalMember, teamsAfterSave);
      const profileImagePublicIdToDelete =
        previousProfileImagePublicId &&
        previousProfileImagePublicId !== body.profileImagePublicId
          ? previousProfileImagePublicId
          : "";
      if (profileImagePublicIdToDelete) {
        void deleteCloudinaryAsset(profileImagePublicIdToDelete, "image", churchId);
      }
      const submittedEditorIsUnchanged =
        activeEditorSessionRef.current === editorSession &&
        draftRevisionRef.current === submittedDraftRevision &&
        profileImageSelectionRevisionRef.current === submittedImageRevision;
      if (submittedEditorIsUnchanged) {
        if (!profileImageUploadFailed) {
          setPendingProfileImage(null);
          setPendingProfileImagePreviewUrl("");
        }
        const savedDraft = buildMemberDraft(finalMember, finalTeamIds);
        draftRef.current = savedDraft;
        setDraftState(savedDraft);
      }
      if (!wasEditing) {
        onSaved(finalMember, localMemberId);
      } else {
        // Reconcile the optimistic list record with the server response after
        // the member update has committed, even if the optional image upload
        // failed.
        onSaved(finalMember, wasEditing.memberId);
      }
      if (
        normalizeUsPhoneNumberForComparison(wasEditing?.phoneNumber) !==
        normalizeUsPhoneNumberForComparison(finalMember.phoneNumber)
      ) {
        void refreshSmsEligibility(finalMember, wasEditing?.phoneNumber || "");
      }
      // The server reconciles `team.memberIds` from the teams (and positions)
      // this save asked for. Apply the rosters it changed now so the Teams tab
      // and schedule reflect the join or removal right away, rather than
      // waiting for the next stale-focus bootstrap.
      response.teams?.forEach((team) => onTeamSaved(team));
      if (profileImageUploadFailed) {
        showToast("You can choose the image again and save to retry.", "error");
      }
      // Saving commits data; Back or Cancel is responsible for leaving this editor.
      if (activeEditorSessionRef.current === editorSession) {
        setSavedMembershipBaseline({
          memberId: finalMember.memberId,
          teamIds: finalTeamIds,
        });
      }
      if (wasEditing) {
        // The operator may have switched to a different member while this save
        // was in flight. Only refresh the selected record if they're still on
        // the one we just saved, so the panel never rebinds to a stale member.
        if (activeEditorSessionRef.current === editorSession) {
          setEditing((current) =>
            current?.memberId === wasEditing.memberId ? finalMember : current,
          );
        }
      } else {
        // Newly created: adopt the saved record so a subsequent Save updates it
        // instead of creating a duplicate — but only if the create form is still
        // the active editor and the operator hasn't selected another member.
        const created = finalMember;
        if (activeEditorSessionRef.current === editorSession) {
          setEditing((current) => (current === null ? created : current));
          if (
            returnToListAfterContextualCreateRef.current &&
            submittedEditorIsUnchanged &&
            !profileImageUploadFailed
          ) reset();
        }
      }
    } catch (error) {
      if (uploadedProfileImagePublicId) {
        void deleteCloudinaryAsset(uploadedProfileImagePublicId, "image", churchId);
      }
      showApiErrorToast(showToast, error, "Could not save this member.");
      onArchived();
    } finally {
      saveDraftSnapshotsRef.current.delete(savingKey);
      setSavingIds((prev) => {
        const next = new Set(prev);
        next.delete(savingKey);
        return next;
      });
    }
  };

  // The panel shows one editor at a time; its Save state reflects only the
  // member currently open, so a background save elsewhere never spins or
  // disables it.
  const currentEditorKey = editing ? editing.memberId : CREATE_SAVING_KEY;
  const isSavingCurrent = savingIds.has(currentEditorKey) ||
    availabilitySavingMemberId === currentEditorKey;
  const draftDiffersFromSaved =
    JSON.stringify({ ...draft, teamIds: [...(draft.teamIds || [])].sort() }) !==
      JSON.stringify(buildMemberDraft(editing, joinedTeamIds)) ||
    Boolean(pendingProfileImage || pendingProfileImagePreviewUrl);
  const pendingSaveSnapshot = saveDraftSnapshotsRef.current.get(currentEditorKey);
  const hasPendingChanges = draftDiffersFromSaved && !(
    isSavingCurrent &&
    pendingSaveSnapshot &&
    JSON.stringify(pendingSaveSnapshot.draft) === JSON.stringify(draft) &&
    pendingSaveSnapshot.pendingImage === pendingProfileImage &&
    pendingSaveSnapshot.imageRevision === profileImageSelectionRevisionRef.current
  );
  useTeamsUnsavedChanges(
    isScopedMemberEditing
      ? Boolean(currentScopedProfileStatus?.hasPendingChanges)
      : hasPendingChanges || availabilityHasPendingChanges,
    isScopedMemberEditing
      ? Boolean(currentScopedProfileStatus?.saving)
      : availabilitySavingMemberId === currentEditorKey,
  );

  useEffect(() => {
    const requested = pendingEditIdentityRef.current;
    if (!requested || requested.churchId !== churchId) return;
    const applied = lastAppliedEditIdentityRef.current;
    if (applied?.churchId === churchId && applied.memberId === requested.memberId &&
      applied.teamId === requested.teamId) {
      pendingEditIdentityRef.current = null;
      return;
    }
    if (isLoading) return;
    const member = members.find((item) => item.memberId === requested.memberId);
    // The Teams provider can still expose its previous projection during the
    // first render of a church switch. Wait for this church's data to arrive.
    if (member && member.churchId !== churchId) return;
    pendingEditIdentityRef.current = null;
    if (!member) {
      setEditRouteError("This member is no longer available in the Teams directory.");
      return;
    }
    if (!canEdit || !canEditMember(member)) {
      setEditRouteError("This member is not available for editing with your current team access.");
      return;
    }
    const availableTeams = canEditAllTeams ? [] : getManagedTeamsForMember(member, data.teams);
    const selectedTeamId = canEditAllTeams ? requested.teamId :
      availableTeams.find((team) => team.teamId === requested.teamId)?.teamId || availableTeams[0]?.teamId || "";
    if (applied?.churchId === churchId && applied.memberId === member.memberId &&
      applied.teamId === selectedTeamId) {
      updateMemberEditRoute(member.memberId, selectedTeamId);
      return;
    }
    const openDestination = () => openMemberEditor(member, requested.teamId);
    // Browser history is already confirmed by TeamsNavigationGuard's POP guard.
    // Initial links and a new church have no current draft to replace.
    if ((!applied && !showCreate) || (applied && applied.churchId !== churchId) || navigationType === "POP") {
      openDestination();
      return;
    }
    // Restore the current editor's URL while confirmation is pending so Stay,
    // refresh, and the next navigation all retain the same editor identity.
    updateMemberEditRoute(applied?.memberId || "", applied?.teamId || "");
    requestDiscardAction(openDestination);
  }, [canEdit, canEditAllTeams, canEditMember, churchId, data.teams, isLoading, members, navigationType,
    openMemberEditor, requestDiscardAction, routeEditMemberId, routeTeamId, showCreate, updateMemberEditRoute]);

  const teamIdsForPositions = useCallback(
    (positionIds: string[]) =>
      Array.from(
        new Set(
          positionIds
            .map((positionId) => positionTeamIdById.get(positionId))
            .filter(Boolean) as string[],
        ),
      ),
    [positionTeamIdById],
  );

  const draftTeamIds = useMemo(() => draft.teamIds || [], [draft.teamIds]);
  // Membership is explicit now, so the teams that can hold a role are exactly
  // the teams selected below — including ones a position just added.
  const teamNamesFor = useCallback(
    (teamIds: string[]) =>
      teamIds
        .map((teamId) => teamNameById.get(teamId))
        .filter(Boolean) as string[],
    [teamNameById],
  );
  // Surface both directions so neither is a surprise on save.
  const teamsBeingJoined = teamNamesFor(
    draftTeamIds.filter((teamId) => !joinedTeamIds.includes(teamId)),
  );
  const teamIdsBeingLeft = joinedTeamIds.filter(
    (teamId) => !draftTeamIds.includes(teamId),
  );

  /**
   * Teams the member is still on but no longer has a position for, because this
   * draft removed their last one. Membership is add-only on the server, so
   * without a nudge here they would sit on the roster forever as an unassignable
   * row. Deliberate roster-only membership is real (trainees, shadow assignees),
   * so this offers the removal rather than doing it.
   */
  const teamsWithNoPositionsLeft = useMemo(() => {
    if (!editing) return [];
    const stillHasPosition = new Set(teamIdsForPositions(draft.positionIds));
    return teamIdsForPositions(editing.positionIds || [])
      .filter(
        (teamId) =>
          !stillHasPosition.has(teamId) &&
          draftTeamIds.includes(teamId) &&
          joinedTeamIds.includes(teamId),
      )
      .map((teamId) => ({
        teamId,
        name: teamNameById.get(teamId) || "this team",
        assignmentCount: countMemberAssignmentsOnTeam(
          editing.memberId,
          teamId,
          data.schedules,
        ),
      }));
  }, [
    data.schedules,
    draft.positionIds,
    draftTeamIds,
    editing,
    joinedTeamIds,
    teamIdsForPositions,
    teamNameById,
  ]);

  const teamOptions = useMemo(
    () =>
      data.teams.map((team) => ({
        id: team.teamId,
        label: team.name,
        icon: team.icon,
        archived: Boolean(team.archivedAt),
      })),
    [data.teams],
  );

  /**
   * Applying a team selection keeps the draft self-consistent: leaving a team
   * drops the positions and the role that only made sense while on it. Nothing
   * is saved until Save, so this stays reversible with Cancel.
   */
  const applyTeamSelection = (teamIds: string[]) => {
    setDraft((current) => {
      const nextTeamIds = new Set(teamIds);
      const teamMemberships = { ...(current.teamMemberships || {}) };
      Object.keys(teamMemberships).forEach((teamId) => {
        if (!nextTeamIds.has(teamId)) delete teamMemberships[teamId];
      });
      return {
        ...current,
        teamIds: [...teamIds].sort(),
        positionIds: current.positionIds.filter((positionId) => {
          const teamId = positionTeamIdById.get(positionId);
          return !teamId || nextTeamIds.has(teamId);
        }),
        teamMemberships,
      };
    });
  };

  /**
   * Choosing a position joins its team: eligibility for a team's position is
   * gated on belonging to that team, so the two cannot disagree. Unchecking a
   * position deliberately does not leave the team — see
   * `teamsWithNoPositionsLeft`.
   */
  const applyPositionSelection = (positionIds: string[]) => {
    setDraft((current) => ({
      ...current,
      positionIds,
      teamIds: Array.from(
        new Set([...(current.teamIds || []), ...teamIdsForPositions(positionIds)]),
      ).sort(),
    }));
  };
  const handleScopedEditorStateChange = useCallback((status: TeamMemberProfileEditorStatus) => {
    setScopedProfileStatus((current) =>
      current?.identity === status.identity &&
      current.loading === status.loading &&
      current.saving === status.saving &&
      current.hasPendingChanges === status.hasPendingChanges &&
      current.save === status.save
        ? current
        : status,
    );
  }, []);
  const handleScopedProfileSaved = useCallback((memberId: string) => {
    void onScopedProfileSaved?.(memberId);
  }, [onScopedProfileSaved]);
  const handleAvailabilitySavingChange = useCallback((saving: boolean) => {
    setAvailabilitySavingMemberId(saving ? editing?.memberId || "" : "");
  }, [editing?.memberId]);
  const handleAvailabilitySaved = useCallback((savedMember: TeamRosterMember) => {
    const currentMember = data.members.find((member) => member.memberId === savedMember.memberId) ?? savedMember;
    const updatedAt = savedMember.updatedAt || currentMember.updatedAt;
    onSaved({
      ...currentMember,
      serviceAvailability: savedMember.serviceAvailability,
      updatedAt,
    }, savedMember.memberId);
    setEditing((current) =>
      current?.memberId === savedMember.memberId
        ? { ...current, serviceAvailability: savedMember.serviceAvailability, updatedAt }
        : current,
    );
  }, [data.members, onSaved]);
  let memberEditorTitle = "Create member";
  if (editing) {
    memberEditorTitle = isScopedMemberEditing ? memberName(editing) : "Edit member";
  }

  return (
    <>
      <CreatePanel
        open={showCreate}
        onOpenCreate={() => {
          if (canManageContextualTeam && contextualTeam) {
            requestDiscardAction(() => {
              if (showCreate) {
                reset();
                updateMemberEditRoute("", "");
              }
              setShowAddMembers(true);
            });
            return;
          }
          requestDiscardAction(() => {
            const nextParams = new URLSearchParams(searchParams);
            nextParams.delete(TEAMS_MEMBER_EDIT_SEARCH_PARAM);
            nextParams.delete(TEAMS_TEAM_SEARCH_PARAM);
            setSearchParams(nextParams, { replace: true, state: location.state });
            setShowFilters(false);
            reset();
            activeEditorSessionRef.current += 1;
            setShowCreate(true);
          });
        }}
        canEdit={canEdit}
        title={memberEditorTitle}
        sectionTitle={
          <>
            Members{" "}
            <span className="text-sm font-normal text-gray-400">
              ({filteredMembers.length}
              {listQuery || activeFilterCount > 0
                ? ` of ${membersInListScope.length}`
                : ""}
              )
            </span>
          </>
        }
        description="Keep roster details and availability current."
        createLabel={canManageContextualTeam ? "Add members" : "Create member"}
        listHeaderActions={canEdit ? (
          <PortableDataActions
            type="members"
            teams={data.teams}
            destinationTeamId={contextualTeam?.teamId}
            onImported={onImported}
            menuLabel="More member actions"
            additionalActions={canManageContextualTeam ? (
              <DropdownMenuItem onSelect={() => createMemberForContextualTeam("")}>
                Create new member
              </DropdownMenuItem>
            ) : null}
          />
        ) : null}
        keepCreateActionVisible
        scrollableList
        listToolbar={
          <div className="space-y-3">
            {returnTo && !showCreate ? (
              <TeamsReturnToolbar returnTo={returnTo} onBack={returnToOrigin} backDisabled={isSavingCurrent} />
            ) : null}
            {editRouteError ? <p role="alert" className="text-sm text-red-300">{editRouteError}</p> : null}
            {members.length > 0 ? (
              <MemberListFilterToolbar
                data={data}
                listQuery={listQuery}
                onListQueryChange={setListQuery}
                filters={listFilters}
                onFiltersChange={applyListFilters}
                filtersOpen={showFilters}
                onFiltersOpenChange={handleFiltersOpenChange}
                onClearFilters={clearFilters}
              />
            ) : null}
          </div>
        }
        asideOpen={showFilters}
        asideId={MEMBER_FILTER_PANEL_ID}
        asideTitle="Filter members"
        asideHeaderActions={
          <Button
            type="button"
            variant="tertiary"
            svg={X}
            iconSize="sm"
            padding="p-0.5"
            className="shrink-0 text-gray-400 hover:text-white"
            aria-label="Close filters"
            onClick={closeFilters}
          />
        }
        aside={
          <MemberFilterPanel
            data={data}
            value={draftListFilters}
            onChange={applyListFilters}
          />
        }
        asideFooter={
          <div className="shrink-0 border-t border-gray-700/50 bg-gray-950/45 px-4 py-3">
            <div className="flex gap-3">
              <Button
                type="button"
                variant="secondary"
                className="flex-1 justify-center"
                disabled={activeFilterCount === 0}
                onClick={clearFilters}
              >
                Clear all
              </Button>
              <Button
                type="button"
                variant="cta"
                svg={X}
                iconSize="sm"
                className="flex-1 justify-center"
                onClick={closeFilters}
              >
                Close
              </Button>
            </div>
          </div>
        }
        list={
          <>
            {members.length === 0 ? <p className="text-sm text-gray-300">No members yet.</p> : null}
            {members.length > 0 && filteredMembers.length === 0 ? (
              canManageContextualTeam && contextualTeam ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-700 bg-gray-950/40 p-4">
                  <p className="min-w-0 text-sm text-gray-300">No active members match {contextualTeam.name}.</p>
                  <Button type="button" variant="secondary" svg={UserPlus} onClick={() => setShowAddMembers(true)}>Add members</Button>
                </div>
              ) : (
                <p className="text-sm text-gray-300">
                  {membersInListScope.length === 0 && !listQuery && activeFilterCount === 0
                    ? "Archived members are hidden. Open Filter to show them."
                    : "No matches."}
                </p>
              )
            ) : null}
            {memberGroups.map((group) => (
              <section key={group.key} className="space-y-1.5">
                {group.label ? (
                  <h3 className="px-1 pt-2 text-xs font-semibold text-gray-300">
                    {group.label} <span className="font-normal text-gray-500">({group.members.length})</span>
                  </h3>
                ) : null}
                {group.members.map((member) => {
                  const assignments = memberAssignmentsById.get(member.memberId) || [];
                  const canEditCurrentMember = canEdit && canEditMember(member);
                  const membershipStatus = getMembershipStatus(member);
                  let emptyAssignmentLabel = "Team assignments unavailable";
                  if (membershipStatus === "none") {
                    emptyAssignmentLabel = "No team assigned";
                  } else if (isScopedTeamManager && membershipStatus === "assigned") {
                    emptyAssignmentLabel = "Not in your managed teams";
                  }
                  return (
                    <EntityRow
                      key={member.memberId}
                      compact
                      title={memberName(member)}
                      editButtonAriaLabel={
                        member.memberId === selfMemberId
                          ? `Edit ${memberName(member)}, You`
                          : undefined
                      }
                      headerBadge={<CurrentUserMemberIndicator memberId={member.memberId} />}
                      details={
                        <MemberAssignmentsDetails
                          assignments={assignments}
                          memberName={memberName(member)}
                          emptyLabel={emptyAssignmentLabel}
                        />
                      }
                      detailsInteractive
                      subtitle={
                        canEditAllTeams && canEditCurrentMember && !hasMemberContactInfo(member)
                          ? "No contact info"
                          : undefined
                      }
                      leadingVisual={
                        <MemberAvatar
                          profileImageUrl={member.profileImageUrl}
                          memberName={memberName(member)}
                          className="h-8 w-8"
                        />
                      }
                      archived={Boolean(member.archivedAt)}
                      selected={editing?.memberId === member.memberId}
                      canEdit={canEditCurrentMember}
                      onTitleClick={() => selectMember(member)}
                    />
                  );
                })}
              </section>
            ))}
          </>
        }
        formHeaderActions={
          showCreate && (editing || returnTo) ? (
            <TeamsReturnToolbar returnTo={returnTo} onBack={returnToOrigin} backDisabled={isSavingCurrent}>
              {editing ? (
                <EntityFormDangerActions
                  archived={Boolean(editing.archivedAt)}
                  canEdit={(canEditActiveMember && canManageMemberLifecycle) || Boolean(
                    canManageContextualTeam && !editing.archivedAt && contextualTeam?.memberIds?.includes(editing.memberId),
                  )}
                  archiveLabel="Archive member"
                  deleteLabel="Delete member"
                  menuLabel="Member actions"
                  additionalItems={[
                    ...(canManageContextualTeam && !editing.archivedAt && contextualTeam?.memberIds?.includes(editing.memberId)
                      ? [{ text: `Remove from ${contextualTeam.name}`, variant: "destructive" as const, onClick: () => {
                        const member = editing;
                        const team = contextualTeam;
                        requestDiscardAction(() => {
                          reset();
                          updateMemberEditRoute("", "");
                          setRemoveFromTeamTarget({ member, team });
                        });
                      } }]
                      : []),
                    ...(isChurchAdmin &&
                      canEditActiveMember &&
                      !editing.archivedAt &&
                      !hasUnresolvedSmsEligibilityRefresh(editing) &&
                      getCurrentSmsEligibility(editing)?.status === "consent_needed" &&
                      isValidSmsPhone(editing.phoneNumber)
                      ? [{ text: "Record text message consent", onClick: () => setRecordingSmsConsentFor(editing) }]
                      : []),
                    ...(canEditActiveMember && canManageMemberLifecycle ? [
                    {
                      text: "Copy text message consent link",
                      onClick: () => void copySmsOptInLink(),
                    },
                    {
                      text: "Open text message consent page",
                      onClick: () => {
                        window.open(
                          buildShareablePublicPathUrl(
                            `/sms-opt-in/${encodeURIComponent(churchId)}`,
                          ),
                          "_blank",
                          "noopener,noreferrer",
                        );
                      },
                    },
                    ] : []),
                  ] satisfies MenuItemType[]}
                  onArchive={
                    !canManageMemberLifecycle || editing.archivedAt
                      ? undefined
                      : async () => {
                        if (!canEditActiveMember) return;
                        const archivedMember = {
                          ...editing,
                          archivedAt: new Date().toISOString(),
                        };
                        onSaved(archivedMember);
                        try {
                          await archiveTeamRosterMember(churchId, editing.memberId);
                          finishEditing(reset);
                        } catch (error) {
                          showApiErrorToast(showToast, error, "Could not archive this member.");
                          onSaved(editing);
                        }
                      }
                  }
                  onDelete={canManageMemberLifecycle ? () => setDeleting(editing) : undefined}
                />
              ) : null}
            </TeamsReturnToolbar>
          ) : null
        }
        formFooter={
          isScopedMemberEditing ? (
            <div className="flex shrink-0 justify-end gap-2 border-t border-gray-700/50 bg-gray-950/45 px-4 py-3">
              <Button
                type="button"
                variant="secondary"
                disabled={Boolean(currentScopedProfileStatus?.saving)}
                onClick={cancelEditing}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                isLoading={Boolean(currentScopedProfileStatus?.saving)}
                disabled={
                  !canEditActiveMember ||
                  !scopedTeam ||
                  !currentScopedProfileStatus ||
                  currentScopedProfileStatus.loading ||
                  currentScopedProfileStatus.saving ||
                  !currentScopedProfileStatus.hasPendingChanges
                }
                onClick={() => currentScopedProfileStatus?.save()}
              >
                Save profile
              </Button>
            </div>
          ) : canEditActiveMember ? (
            <FormActionButtons
              pinFooter
              entityLabel="member"
              isCreate={!editing}
              isSaving={isSavingCurrent}
              onSave={() => void submit()}
              onCancel={cancelEditing}
              hasPendingChanges={hasPendingChanges || availabilityHasPendingChanges}
              hasPendingSaveChanges={hasPendingChanges}
              disabled={
                !canEditActiveMember ||
                !draft.firstName.trim() ||
                !draft.lastName.trim() ||
                // The server rejects a malformed address, so blocking here turns
                // a failed round-trip into an inline message.
                Boolean(emailError) ||
                isSavingCurrent ||
                profileImageUploading ||
                (!editing && !canEditAllTeams && (draft.teamIds || []).length === 0)
              }
            />
          ) : null
        }
      >
        {isScopedMemberEditing ? (
          scopedTeam && canEditActiveMember ? (
            <TeamMemberProfileEditor
              key={`${churchId}:${editing?.memberId}:${scopedTeam.teamId}`}
              churchId={churchId}
              team={scopedTeam}
              teams={scopedTeamOptions}
              member={editing}
              initialProfile={scopedInitialProfile}
              positions={data.positions}
              roles={data.teamRoles}
              qualificationAreas={data.qualificationAreas}
              qualificationLevels={data.qualificationLevels}
              onTeamChange={handleScopedTeamChange}
              onEditorStateChange={handleScopedEditorStateChange}
              onSaved={handleScopedProfileSaved}
            />
          ) : (
            <p role="alert" className="text-sm text-amber-200">
              Team profile access is no longer available for this member. Go back and refresh the Teams directory.
            </p>
          )
        ) : (
          <>
        <fieldset disabled={!canEditActiveMember} className="space-y-2 rounded-md border border-gray-700 bg-gray-950/40 p-3 pt-0">
          <legend className="px-1 text-sm font-semibold">
            Member details{" "}
            {editing ? <CurrentUserMemberIndicator memberId={editing.memberId} /> : null}
          </legend>
          <div className="grid gap-3 sm:grid-cols-[minmax(0,0.5fr)_minmax(0,1fr)_minmax(0,1fr)]">
            <Input
              label="Title"
              placeholder="e.g. Dr."
              value={draft.title || ""}
              onChange={(title) => setDraft((d) => ({ ...d, title: String(title) }))}
            />
            <Input label="First name" value={draft.firstName} onChange={(firstName) => setDraft((d) => ({ ...d, firstName: String(firstName) }))} />
            <Input label="Last name" value={draft.lastName} onChange={(lastName) => setDraft((d) => ({ ...d, lastName: String(lastName) }))} />
          </div>
          {/* Optional: existing members have no address, and requiring one would
            block saving them. Used for notifications only — never to identify
            which account this member is. */}
          {/*
          One effective address per person, never two.

          Linked: the account email is it. They control it and can change it,
          whereas an admin-typed copy would go stale while still looking
          authoritative — and sending to both would mean checking two inboxes.
          So the editable field is hidden rather than left looking meaningful.

          Unlinked: this field is the only way to reach them.

          Reaching an additional person (a parent for a teen volunteer) is a
          real need, but it belongs in a deliberate additional-recipients
          feature, not in an ambiguous second field.
        */}
          {editing?.userId ? (
            <div className="flex flex-col gap-1">
              <span className="text-sm text-gray-300">Email</span>
              <span className="text-sm">
                {linkedAccountEmail || "From their account"}
              </span>
              <span className="text-xs text-gray-400">
                Comes from their account. Unlink to set an address here instead.
              </span>
            </div>
          ) : (
              <Input
              label="Email"
              type="email"
              value={draft.email || ""}
              errorText={emailError}
              onChange={(email) =>
                setDraft((d) => ({ ...d, email: String(email) }))
              }
            />
          )}
          <Input
            label="Mobile"
            type="tel"
            autoComplete="tel"
            inputMode="tel"
            value={draft.phoneNumber || ""}
            onChange={(phoneNumber) =>
              setDraft((d) => ({
                ...d,
                phoneNumber: formatUsPhoneInput(String(phoneNumber)),
              }))
            }
          />
          {editing ? (() => {
            const refreshState = smsEligibilityRefreshState[`${churchId}:${editing.memberId}`];
            const refreshStateMatches = refreshState?.churchId === churchId &&
              normalizeUsPhoneNumberForComparison(refreshState.phoneNumber) ===
                normalizeUsPhoneNumberForComparison(editing.phoneNumber);
            const eligibility = getCurrentSmsEligibility(editing);
            if (refreshStateMatches && refreshState?.status === "checking") {
              return <p role="status" className="text-xs text-gray-300">Checking text message status…</p>;
            }
            if (refreshStateMatches && refreshState?.status === "error") {
              return (
                <div className="flex items-center gap-2 text-xs text-amber-200" role="alert">
                  <span>Could not check text message status.</span>
                  <Button variant="tertiary" padding="p-0" onClick={() => void refreshSmsEligibility(editing, refreshState.previousPhoneNumber)}>
                    Try again
                  </Button>
                </div>
              );
            }
            if (!eligibility) {
              return refreshStateMatches
                ? <p role="status" className="text-xs text-gray-300">Checking text message status…</p>
                : null;
            }
            return (
              <p role="status" className="text-xs text-gray-300">
                Text message status: {smsEligibilityLabel(eligibility.status)}
              </p>
            );
          })() : null}
          {/* Account link. Separate from the email above on purpose: an address is
            a contact detail, the link is an identity, and one never implies the
            other. Only shown for saved members — there is nothing to link yet
            while creating one. */}
          {editing && canEditAllTeams ? (
            <div className="flex flex-col gap-2 text-sm">
              <div className="flex flex-wrap items-center gap-3">
                {/* Naming the other account would need it on the roster payload;
                  the picker's list is only loaded on demand, so reading from it
                  here would show a name sometimes and not others. */}
                <span className="text-gray-300">
                  {/* The address itself is shown by the Email block above, so
                    this only says whose account it is. */}
                  {editing.userId
                    ? editing.userId === currentUserId
                      ? "Linked to your account."
                      : "Linked to their account."
                    : editing.invitedAt
                      ? "Invite sent. Not linked until they accept."
                      : "Not linked to an account."}
                </span>
                {editing.userId ? (
                  <Button
                    variant="tertiary"
                    disabled={!canEditActiveMember || isUpdatingLink}
                    isLoading={isUpdatingLink}
                    onClick={() => void updateMemberLink(editing, "unlink")}
                  >
                    Unlink
                  </Button>
                ) : selfLinkedMember ? (
                  // Someone else's record and this account is already claimed:
                  // the remaining path is inviting them to make their own.
                  null
                ) : (
                  // Offered only while this account has claimed no one. With a
                  // claim already made the server would reject this, so showing
                  // it would be an action guaranteed to fail.
                  <Button
                    variant="tertiary"
                    disabled={!canEditActiveMember || isUpdatingLink}
                    isLoading={isUpdatingLink}
                    onClick={() => void updateMemberLink(editing, "link")}
                  >
                    This is me
                  </Button>
                )}
              </div>
              {/* Only accounts already in this church are offered — the server
                refuses anything else, so showing more would only produce
                errors. Accounts already linked to another member are excluded
                rather than shown and rejected. */}
              {!editing.userId && canEditActiveMember && isChurchAdmin ? (
                showAccountPicker ? (
                  <SearchableSelect
                    variant="dark"
                    label="Link an account"
                    value=""
                    placeholder="Choose an account…"
                    options={linkableAccounts}
                    onChange={(userId) => {
                      if (!userId) return;
                      void updateMemberLink(editing, "link", userId);
                    }}
                  />
                ) : (
                  <Button
                    variant="textLink"
                    padding="p-0"
                    disabled={isUpdatingLink}
                    onClick={() => setShowAccountPicker(true)}
                  >
                    Link an account
                  </Button>
                )
              ) : null}
              {/* For someone who has no account at all.
                Always rendered rather than hidden behind having an address: a
                roster that has never collected emails would show this nowhere,
                so the action would look like it does not exist. Disabled with
                the reason is discoverable; absent is not.
                The invite sends to the *saved* address, so an unsaved edit
                blocks it too — otherwise it would quietly mail the old one. */}
              {!editing.userId && canEditActiveMember && isChurchAdmin ? (
                <div className="flex flex-col gap-1">
                  <Button
                    variant="textLink"
                    padding="p-0"
                    disabled={isInviting || !canInviteMember}
                    isLoading={isInviting}
                    onClick={() => void inviteMemberToAccount(editing)}
                  >
                    Invite them to create an account
                  </Button>
                  {canInviteMember ? null : (
                    <span className="text-xs text-gray-400">
                      {editing.email
                        ? "Save your email change first."
                        : "Add an email above and save to invite them."}
                    </span>
                  )}
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="flex flex-col gap-2">
            <span className="text-sm font-semibold">Profile image</span>
            <span className="text-xs text-gray-400">
              Public image used when this member appears in the roster and schedules.
            </span>
            <div className="flex flex-wrap items-center gap-3">
            {pendingProfileImagePreviewUrl || draft.profileImageUrl ? (
              <img
                src={pendingProfileImagePreviewUrl || draft.profileImageUrl}
                  alt={`${draft.firstName || "Member"} profile`}
                  className="h-16 w-16 rounded-full object-cover"
                />
              ) : (
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-gray-700 text-gray-300">
                  <Camera aria-hidden="true" size={22} />
                </div>
              )}
              {canEditAllTeams ? <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="tertiary"
                  svg={Camera}
                  isLoading={profileImageUploading}
                  disabled={!canEditActiveMember || profileImageUploading}
                  onClick={() => profileImageInputRef.current?.click()}
                >
                  {draft.profileImageUrl ? "Replace image" : "Choose image"}
                </Button>
              {pendingProfileImagePreviewUrl || draft.profileImageUrl ? (
                  <Button
                    type="button"
                    variant="textLink"
                    disabled={!canEditActiveMember || profileImageUploading}
                  onClick={() => {
                    profileImageSelectionRevisionRef.current += 1;
                    setPendingProfileImage(null);
                    setPendingProfileImagePreviewUrl("");
                    setDraft((current) => ({
                      ...current,
                      profileImageUrl: "",
                      profileImagePublicId: "",
                    }));
                  }}
                  >
                    Remove
                  </Button>
                ) : null}
              </div> : null}
              {canEditAllTeams ? <input
                ref={profileImageInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                aria-label="Profile image upload"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void uploadProfileImage(file);
                }}
              /> : null}
            </div>
          </div>
          <BirthDateField
            label="Birthday"
            value={draft.birthDate}
            onChange={(birthDate) =>
              setDraft((current) => ({
                ...current,
                birthDate,
                isMinor: isMinorOnDate(birthDate) ?? Boolean(current.isMinor),
              }))
            }
          />
          <Checkbox
            label={(
              <span className="flex flex-col gap-0.5">
                <span>Minor</span>
                <span className="text-xs text-gray-400">
                  {derivedMinorStatus === null
                    ? "Hides their last name from generated credits."
                    : "Set automatically when the birth year is provided."}
                </span>
              </span>
            )}
            checked={derivedMinorStatus ?? Boolean(draft.isMinor)}
            disabled={derivedMinorStatus !== null}
            onCheckedChange={(isMinor) =>
              setDraft((current) => ({ ...current, isMinor }))
            }
          />
        </fieldset>
        <fieldset disabled={!canEditActiveMember} className="space-y-2 rounded-md border border-gray-700 bg-gray-950/40 p-3 pt-0">
          <legend className="px-1 text-sm font-semibold">Scheduling preferences</legend>
          <div className="flex flex-col gap-1">
            <Select
            label="Serving frequency"
              value={draft.servingFrequency || DEFAULT_SERVING_FREQUENCY}
              options={servingFrequencyOptions}
              onChange={(servingFrequency) =>
                setDraft((current) => ({
                  ...current,
                  servingFrequency:
                    servingFrequency as TeamRosterMember["servingFrequency"],
                }))
              }
            />
            <span className="text-xs text-gray-400">
              Used as a preference for recommendations and auto-fill, not as a
              scheduling limit.
            </span>
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold">Recurring availability</legend>
            <p className="text-xs text-gray-400">
              Leave every week unchecked if this member can serve any week. Selected weeks are a scheduling limit.
            </p>
            <div className="grid gap-2 sm:grid-cols-3">
              {recurringAvailabilityWeekOptions.map((option) => {
                const selectedWeeks = draft.recurringAvailability?.weeksOfMonth || [];
                const checked = selectedWeeks.includes(option.value);
                return (
                  <Checkbox
                    key={option.value}
                    label={option.label}
                    checked={checked}
                    onCheckedChange={(nextChecked) =>
                      setDraft((current) => {
                        const currentAvailability =
                          current.recurringAvailability || emptyRecurringAvailability();
                        const weeksOfMonth = nextChecked
                          ? [...currentAvailability.weeksOfMonth, option.value].sort()
                          : currentAvailability.weeksOfMonth.filter(
                            (week) => week !== option.value,
                          );
                        return {
                          ...current,
                          recurringAvailability: {
                            ...currentAvailability,
                            weeksOfMonth,
                          },
                        };
                      })
                    }
                  />
                );
              })}
              <Checkbox
                label="Last week"
                checked={Boolean(draft.recurringAvailability?.includeLastWeekOfMonth)}
                onCheckedChange={(includeLastWeekOfMonth) =>
                  setDraft((current) => ({
                    ...current,
                    recurringAvailability: {
                      ...(current.recurringAvailability || emptyRecurringAvailability()),
                      includeLastWeekOfMonth,
                    },
                  }))
                }
              />
            </div>
          </fieldset>
        </fieldset>
        {editing && canEditAllTeams ? (
          <MemberServiceAvailabilityEditor
            key={`service-availability:${churchId}:${editing.memberId}`}
            churchId={churchId}
            member={editing}
            services={data.services}
            schedules={data.schedules}
            timeZone={serviceTimeZone}
            timeZoneStatus={serviceTimeZoneStatus}
            disabled={!canEditActiveMember}
            onDirtyChange={setAvailabilityHasPendingChanges}
            onSavingChange={handleAvailabilitySavingChange}
            onSaved={handleAvailabilitySaved}
          />
        ) : null}
        <EntityMultiSelect
          label="Teams"
          description="Rosters this member belongs to. Choosing a position below adds its team automatically."
          options={teamOptions}
          value={draftTeamIds}
          onChange={applyTeamSelection}
          emptyText="No teams yet."
        />
        <MemberTeamProfileFields
          key={`${showCreate ? "open" : "closed"}-${editing?.memberId || "create-member"}`}
          teams={data.teams}
          positions={positions}
          roles={data.teamRoles}
          qualificationAreas={data.qualificationAreas}
          qualificationLevels={data.qualificationLevels}
          selectedTeamIds={draftTeamIds}
          positionIds={draft.positionIds || []}
          desiredPositionIds={draft.desiredPositionIds || []}
          teamMemberships={draft.teamMemberships || {}}
          qualifications={draft.qualifications || []}
          disabled={!canEditActiveMember}
          defaultFirstLevelOnAdd
          renderPositionAction={canEdit ? (option) => {
            const teamIdForPosition = positionTeamIdById.get(option.id);
            if (!teamIdForPosition) return null;
            return (
              <TeamsCrossSectionLink
                to={buildTeamsPositionEditPath(option.id, teamIdForPosition)}
                returnTo={editing
                  ? {
                    label: "Back to member",
                    pathname: buildTeamsMemberEditPath(editing.memberId),
                  }
                  : buildSectionReturnTo(TEAMS_SECTION_PATHS.members)}
                aria-label={`Edit ${option.label}`}
              >
                Edit
              </TeamsCrossSectionLink>
            );
          } : undefined}
          beforeDesiredPositions={(
            <>
              {teamsBeingJoined.length > 0 ? (
                <p className="rounded-md border border-cyan-500/30 bg-cyan-950/20 px-3 py-2 text-xs text-cyan-100/90">
                  Saving will add {draft.firstName.trim() || "this member"} to{" "}
                  <span className="font-semibold">{formatTeamNameList(teamsBeingJoined)}</span>.
                </p>
              ) : null}
              {teamIdsBeingLeft.length > 0 ? (
                <div className="rounded-md border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100/90">
                  <p>
                    Saving will remove {draft.firstName.trim() || "this member"} from{" "}
                    <span className="font-semibold">{formatTeamNameList(teamNamesFor(teamIdsBeingLeft))}</span>.
                  </p>
                  {editing ? teamIdsBeingLeft.map((teamId) => {
                    const assignmentCount = countMemberAssignmentsOnTeam(
                      editing.memberId,
                      teamId,
                      data.schedules,
                    );
                    if (!assignmentCount) return null;
                    return (
                      <p key={teamId} className="mt-1">
                        They are still assigned {assignmentCount === 1 ? "once" : `${assignmentCount} times`}{" "}
                        on {teamNameById.get(teamId) || "that team"} schedules. Those assignments stay as they are.
                      </p>
                    );
                  }) : null}
                </div>
              ) : null}
              {teamsWithNoPositionsLeft.map((team) => (
                <div key={team.teamId} className="rounded-md border border-amber-400/40 bg-amber-500/10 p-3">
                  <p className="text-sm font-semibold text-amber-100">No {team.name} positions left</p>
                  <p className="mt-0.5 text-xs text-amber-100/80">
                    They stay on the {team.name} roster and can still be shadowed in.
                    {team.assignmentCount
                      ? ` They are assigned ${team.assignmentCount === 1 ? "once" : `${team.assignmentCount} times`} on ${team.name} schedules.`
                      : ""}
                  </p>
                  <div className="mt-2">
                    <Button
                      type="button"
                      variant="secondary"
                      svg={X}
                      iconSize="sm"
                      padding="px-2 py-1"
                      onClick={() => applyTeamSelection(draftTeamIds.filter((teamId) => teamId !== team.teamId))}
                    >
                      Remove from {team.name}
                    </Button>
                  </div>
                </div>
              ))}
            </>
          )}
          onPositionIdsChange={applyPositionSelection}
          onDesiredPositionIdsChange={(desiredPositionIds) =>
            setDraft((current) => ({ ...current, desiredPositionIds }))}
          onRoleChange={(teamId, roleId, roleLabel) => setDraft((current) => {
            const teamMemberships = { ...(current.teamMemberships || {}) };
            const existing = teamMemberships[teamId] || { teamId };
            teamMemberships[teamId] = { ...existing, roleId, roleLabel };
            return { ...current, teamMemberships };
          })}
          onQualificationsChange={(qualifications) =>
            setDraft((current) => ({ ...current, qualifications }))}
        />
        <BlockoutDatesField
          key={editing?.memberId ?? "new-member"}
          variant="admin"
          label="Blockout dates"
          showNotes
          emptyLabel="No blockout dates added."
          value={draft.blockoutDates}
          onChange={(blockoutDates) =>
            setDraft((current) => ({ ...current, blockoutDates }))
          }
        />
        <TextArea label="Notes" value={draft.notes || ""} textareaClassName="min-h-24" onChange={(notes) => setDraft((d) => ({ ...d, notes }))} />
        {isChurchAdmin && editing && !editing.archivedAt ? <VolunteerPersonalAccessControls key={`${churchId}:${editing.memberId}`} churchId={churchId} memberId={editing.memberId} /> : null}
          </>
        )}
      </CreatePanel>
      <DeleteModal
        isOpen={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        onConfirm={() => void confirmDelete()}
        itemName={deleting ? memberName(deleting) : undefined}
        isConfirming={deleteBusy}
        message="Permanently delete the member"
        impacts={deleting ? describeDeletionImpacts("member", deleting.memberId, data) : undefined}
        warningMessage="This cannot be undone. Archive instead if you only want to hide them."
      />
      {contextualTeam && canManageContextualTeam ? (
        <AddTeamMembersDialog
          open={showAddMembers}
          churchId={churchId}
          team={contextualTeam}
          members={canEditAllTeams ? members : data.teamRosterCandidateDirectory}
          rosterMembersComplete={candidateRosterDataReady && data.rosterMembersComplete}
          rosterLoading={isLoading || !candidateRosterDataReady}
          rosterScopeKey={candidateRosterScopeKey}
          onClose={() => setShowAddMembers(false)}
          onAdded={handleTeamRosterAdded}
          onBatchAdded={(memberIds) => onRosterMutationReconcile?.(memberIds)}
          onCreateNew={createMemberForContextualTeam}
        />
      ) : null}
      <Modal
        isOpen={Boolean(removeFromTeamTarget)}
        onClose={() => { if (!removeFromTeamBusy) setRemoveFromTeamTarget(null); }}
        title={`Remove from ${removeFromTeamTarget?.team.name || "team"}?`}
        busy={removeFromTeamBusy}
      >
        <div className="space-y-3 text-sm text-gray-200">
          <p>This removes {removeFromTeamTarget ? memberName(removeFromTeamTarget.member) : "this member"} from {removeFromTeamTarget?.team.name || "the selected team"}. Their member record is not deleted.</p>
          <p>Their positions, desired positions, team role, and qualifications for this team are removed where applicable. Existing schedule assignments stay in place and can be reassigned separately.</p>
          <p>Membership and assignments for other teams are unaffected.</p>
          <div className="flex justify-end gap-2 border-t border-gray-700/60 pt-3">
            <Button type="button" variant="tertiary" disabled={removeFromTeamBusy} onClick={() => setRemoveFromTeamTarget(null)}>Cancel</Button>
            <Button type="button" variant="destructive" isLoading={removeFromTeamBusy} disabled={!removeFromTeamTarget} onClick={() => void confirmRemoveFromSelectedTeam()}>Remove from team</Button>
          </div>
        </div>
      </Modal>
      {recordingSmsConsentFor ? (
        <RecordSmsConsentModal
          churchId={churchId}
          member={recordingSmsConsentFor}
          onClose={() => setRecordingSmsConsentFor(null)}
          onSaved={onSmsConsentRecorded || (() => undefined)}
        />
      ) : null}
    </>
  );
};

const isValidSmsPhone = (value: string | null | undefined) => {
  const digits = String(value || "").replace(/\D/g, "");
  const national = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(national);
};

const smsEligibilityLabel = (status: string) => {
  if (status === "enabled") return "Enabled";
  if (status === "opted_out") return "Opted out";
  if (status === "no_mobile") return "No valid mobile number";
  return "Consent needed";
};

const formatTeamNameList = (names: string[]) => {
  if (names.length <= 1) return names.join("");
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
};

export default MemberManager;
