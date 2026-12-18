import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  LoaderCircle,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserRound,
} from "lucide-react";
import Button from "../../../components/Button/Button";
import Checkbox from "../../../components/Checkbox/Checkbox";
import Input from "../../../components/Input/Input";
import Modal from "../../../components/Modal/Modal";
import Select from "../../../components/Select/Select";
import { useToast } from "../../../context/toastContext";
import {
  getTeamLeadershipAssignments,
  listChurchMembers,
  listTeamLeadershipDirectory,
  mutateTeamLeadershipAssignment,
} from "../../../api/auth";
import type {
  ChurchMemberRow,
  TeamLeadershipAssignmentsResponse,
  TeamLeadershipDirectoryAssignment,
  TeamLeadershipDirectoryResponse,
  TeamLeadershipScope,
} from "../../../api/authTypes";
import { useTeamsPage } from "../TeamsPageContext";
import { TeamsLeadershipPageSkeleton } from "../teamsPageSkeletons";
import { showApiErrorToast, getApiErrorMessage, getApiErrorStatus } from "../../../utils/apiErrorToast";
import { cn } from "../../../utils/cnHelper";

type ScopeOption = {
  key: string;
  scope: TeamLeadershipScope;
  teamId: string;
  teamName: string;
  name: string;
  typeLabel: string;
  depth: number;
  active: boolean;
  available: boolean;
};

type DirectoryState = {
  churchId: string;
  directory: TeamLeadershipDirectoryResponse | null;
  members: ChurchMemberRow[];
  loading: boolean;
  error: unknown | null;
};

type DetailState = {
  membershipId: string;
  response: TeamLeadershipAssignmentsResponse | null;
  loading: boolean;
  error: unknown | null;
};

type LeadershipRemovalTarget = {
  churchId: string;
  assignment: TeamLeadershipDirectoryAssignment;
  operationId: string;
};

const EMPTY_DIRECTORY_STATE: DirectoryState = {
  churchId: "",
  directory: null,
  members: [],
  loading: false,
  error: null,
};

const scopeKey = (scope: TeamLeadershipScope) => `${scope.type}:${scope.id}`;

const isArchived = (resource: {
  status?: string;
  archivedAt?: string | null;
  deletedAt?: string | null;
  active?: boolean;
}) => Boolean(
  resource.status === "archived" || resource.status === "deleted" ||
  resource.status === "inactive" || resource.archivedAt || resource.deletedAt ||
  resource.active === false,
);

const scopeTypeLabel = (type: TeamLeadershipScope["type"]) =>
  type === "team" ? "Team" : type === "category" ? "Category" : "Position";

const memberName = (member?: ChurchMemberRow) =>
  member?.user?.displayName?.trim() || member?.user?.primaryEmail?.trim() ||
  member?.user?.email?.trim() || "Church member";

const presetLabel = (presetId: string) =>
  presetId === "team-leader" ? "Team Leader" :
    presetId === "category-leader" ? "Category Leader" :
      presetId === "position-leader" ? "Position Leader" : "Leadership assignment";

const makeOperationId = () =>
  typeof globalThis.crypto?.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : `lead-${Date.now()}-${Math.random().toString(36).slice(2)}`;

const makeScopeOptions = (
  teams: ReturnType<typeof useTeamsPage>["pageData"]["teams"],
  categories: NonNullable<ReturnType<typeof useTeamsPage>["pageData"]["teamCategories"]>,
  positions: ReturnType<typeof useTeamsPage>["pageData"]["positions"],
  assignments: TeamLeadershipDirectoryAssignment[],
  includeArchived: boolean,
): ScopeOption[] => {
  const categoryById = new Map(categories.map((category) => [category.categoryId, category]));
  const options: ScopeOption[] = [];
  const orderedTeams = [...teams].sort((a, b) => a.name.localeCompare(b.name));

  orderedTeams.forEach((team) => {
    const teamActive = !isArchived(team);
    if (includeArchived || teamActive) {
      options.push({
        key: scopeKey({ type: "team", id: team.teamId }),
        scope: { type: "team", id: team.teamId },
        teamId: team.teamId,
        teamName: team.name,
        name: team.name,
        typeLabel: "Team",
        depth: 0,
        active: teamActive,
        available: true,
      });
    }

    const teamCategories = categories
      .filter((category) => category.teamId === team.teamId)
      .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
    const teamPositions = positions
      .filter((position) => position.teamId === team.teamId)
      .sort((a, b) => (a.order || 0) - (b.order || 0) || a.name.localeCompare(b.name));

    teamCategories.forEach((category) => {
      const categoryActive = teamActive && !isArchived(category);
      if (includeArchived || categoryActive) {
        options.push({
          key: scopeKey({ type: "category", id: category.categoryId }),
          scope: { type: "category", id: category.categoryId },
          teamId: team.teamId,
          teamName: team.name,
          name: category.name,
          typeLabel: "Category",
          depth: 1,
          active: categoryActive,
          available: true,
        });
      }

      teamPositions.filter((position) => position.categoryId === category.categoryId)
        .forEach((position) => {
          const positionActive = categoryActive && !isArchived(position);
          if (includeArchived || positionActive) {
            options.push({
              key: scopeKey({ type: "position", id: position.positionId }),
              scope: { type: "position", id: position.positionId },
              teamId: team.teamId,
              teamName: team.name,
              name: position.name,
              typeLabel: "Position",
              depth: 2,
              active: positionActive,
              available: true,
            });
          }
        });
    });

    teamPositions.filter((position) => !position.categoryId || !categoryById.has(position.categoryId))
      .forEach((position) => {
        const parentCategory = position.categoryId ? categoryById.get(position.categoryId) : null;
        const positionActive = teamActive && (!parentCategory || !isArchived(parentCategory)) && !isArchived(position);
        if (includeArchived || positionActive) {
          options.push({
            key: scopeKey({ type: "position", id: position.positionId }),
            scope: { type: "position", id: position.positionId },
            teamId: team.teamId,
            teamName: team.name,
            name: position.name,
            typeLabel: "Position",
            depth: parentCategory ? 2 : 1,
            active: positionActive,
            available: true,
          });
        }
      });
  });

  const known = new Set(options.map(({ key }) => key));
  if (includeArchived) {
    assignments.forEach((assignment) => {
      const key = scopeKey(assignment.scope);
      if (known.has(key)) return;
      options.push({
        key,
        scope: assignment.scope,
        teamId: "",
        teamName: "Unavailable scope",
        name: "Archived or moved resource",
        typeLabel: scopeTypeLabel(assignment.scope.type),
        depth: 0,
        active: false,
        available: false,
      });
      known.add(key);
    });
  }

  return options;
};

const capabilityLabel = (capability: string) => {
  const labels: Record<string, string> = {
    "teams.view": "View team",
    "teams.roster.view": "View roster",
    "teams.participation.manage": "Manage participation",
    "teams.qualifications.manage": "Manage qualifications",
    "teams.training.manage": "Manage training",
    "teams.availability.view": "View availability",
    "teams.schedule.viewPublished": "View published schedules",
    "teams.schedule.viewDraft": "View draft schedules",
    "teams.schedule.assignments.create": "Add schedule assignments",
    "teams.schedule.assignments.edit": "Edit schedule assignments",
    "teams.schedule.assignments.remove": "Remove schedule assignments",
    "teams.schedule.generate": "Generate schedules",
    "teams.schedule.publish": "Publish schedules",
    "teams.replacements.manage": "Manage replacements",
    "teams.shadows.manage": "Manage shadow assignments",
    "teams.categories.manage": "Manage categories",
    "teams.positions.manage": "Manage positions",
  };
  return labels[capability] || capability;
};

const TeamsLeadershipPageForChurch = () => {
  const {
    churchId,
    pageData,
    loading: teamsLoading,
    canManageTeamLeadership,
    refresh: refreshTeams,
  } = useTeamsPage();
  const { showToast } = useToast();
  const activeChurchIdRef = useRef(churchId);
  activeChurchIdRef.current = churchId;
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const isCurrentChurch = (ownerChurchId: string) =>
    mountedRef.current && activeChurchIdRef.current === ownerChurchId;
  const [directoryState, setDirectoryState] = useState(EMPTY_DIRECTORY_STATE);
  const [reloadVersion, setReloadVersion] = useState(0);
  const [showArchived, setShowArchived] = useState(false);
  const [selectedScopeKey, setSelectedScopeKey] = useState("");
  const [selectedMembershipId, setSelectedMembershipId] = useState("");
  const [detailReloadVersion, setDetailReloadVersion] = useState(0);
  const [detailState, setDetailState] = useState<DetailState>({
    membershipId: "",
    response: null,
    loading: false,
    error: null,
  });
  const [assignOpen, setAssignOpen] = useState(false);
  const [assignSearch, setAssignSearch] = useState("");
  const [assignMembershipId, setAssignMembershipId] = useState("");
  const [assignScopeKeys, setAssignScopeKeys] = useState<string[]>([]);
  const [completedAssignScopeKeys, setCompletedAssignScopeKeys] = useState<Set<string>>(() => new Set());
  const [assignError, setAssignError] = useState("");
  const [assignProgress, setAssignProgress] = useState("");
  const [assigning, setAssigning] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<LeadershipRemovalTarget | null>(null);
  const [removeError, setRemoveError] = useState("");
  const [removing, setRemoving] = useState(false);
  const pendingAssignmentOperations = useRef(new Map<string, { assignmentId: string; operationId: string }>());

  useEffect(() => {
    if (!churchId || !canManageTeamLeadership) {
      setDirectoryState({ ...EMPTY_DIRECTORY_STATE, churchId });
      return;
    }
    let current = true;
    setDirectoryState((previous) => ({
      churchId,
      directory: previous.churchId === churchId ? previous.directory : null,
      members: previous.churchId === churchId ? previous.members : [],
      loading: true,
      error: null,
    }));
    Promise.all([listTeamLeadershipDirectory(churchId), listChurchMembers(churchId)])
      .then(([directory, memberResponse]) => {
        if (!current) return;
        setDirectoryState({
          churchId,
          directory,
          members: (memberResponse.members || []).filter((member) => member.status === "active"),
          loading: false,
          error: null,
        });
      })
      .catch((error: unknown) => {
        if (!current) return;
        setDirectoryState({ churchId, directory: null, members: [], loading: false, error });
        showApiErrorToast(showToast, error, "Could not load leadership.");
      });
    return () => { current = false; };
  }, [canManageTeamLeadership, churchId, reloadVersion, showToast]);

  const currentDirectory = directoryState.churchId === churchId ? directoryState : EMPTY_DIRECTORY_STATE;
  const directory = currentDirectory.directory;
  const assignments = useMemo(() => directory?.assignments || [], [directory?.assignments]);
  const members = currentDirectory.members;
  const memberById = useMemo(
    () => new Map(members.map((member) => [member.membershipId, member])),
    [members],
  );
  const eligibleMembershipIds = useMemo(
    () => new Set((directory?.eligibleMemberships || []).map(({ membershipId }) => membershipId)),
    [directory?.eligibleMemberships],
  );
  const eligibleMembers = useMemo(() => members
    .filter((member) => eligibleMembershipIds.has(member.membershipId))
    .sort((a, b) => memberName(a).localeCompare(memberName(b))), [eligibleMembershipIds, members]);
  const allScopeOptions = useMemo(
    () => makeScopeOptions(pageData.teams, pageData.teamCategories || [], pageData.positions, assignments, true),
    [assignments, pageData.positions, pageData.teamCategories, pageData.teams],
  );
  const scopeOptions = useMemo(
    () => allScopeOptions.filter((option) => showArchived || option.active),
    [allScopeOptions, showArchived],
  );
  const activeScopeOptions = useMemo(
    () => allScopeOptions.filter((option) => option.active && option.available),
    [allScopeOptions],
  );
  const selectedScope = scopeOptions.find((option) => option.key === selectedScopeKey) ||
    scopeOptions.find((option) => option.active) || scopeOptions[0] || null;
  const scopeByKey = useMemo(
    () => new Map(allScopeOptions.map((option) => [option.key, option])),
    [allScopeOptions],
  );
  const membershipAssignments = useMemo(() => {
    const grouped = new Map<string, TeamLeadershipDirectoryAssignment[]>();
    assignments.forEach((assignment) => {
      const current = grouped.get(assignment.membershipId) || [];
      current.push(assignment);
      grouped.set(assignment.membershipId, current);
    });
    return grouped;
  }, [assignments]);
  const selectedScopeAssignments = assignments.filter((assignment) =>
    selectedScope && scopeKey(assignment.scope) === selectedScope.key,
  );
  const selectedLeaderMembershipId = selectedMembershipId && eligibleMembershipIds.has(selectedMembershipId)
    ? selectedMembershipId
    : assignments[0]?.membershipId || "";

  useEffect(() => {
    if (!churchId || !selectedLeaderMembershipId || !canManageTeamLeadership) {
      setDetailState({ membershipId: "", response: null, loading: false, error: null });
      return;
    }
    let current = true;
    setDetailState((previous) => ({
      membershipId: selectedLeaderMembershipId,
      response: previous.membershipId === selectedLeaderMembershipId ? previous.response : null,
      loading: true,
      error: null,
    }));
    getTeamLeadershipAssignments(churchId, selectedLeaderMembershipId)
      .then((response) => {
        if (current) setDetailState({ membershipId: selectedLeaderMembershipId, response, loading: false, error: null });
      })
      .catch((error: unknown) => {
        if (!current) return;
        setDetailState({ membershipId: selectedLeaderMembershipId, response: null, loading: false, error });
        showApiErrorToast(showToast, error, "Could not load this leader's access.");
      });
    return () => { current = false; };
  }, [canManageTeamLeadership, churchId, selectedLeaderMembershipId, detailReloadVersion, showToast]);

  const visibleDetail = detailState.membershipId === selectedLeaderMembershipId ? detailState : {
    membershipId: selectedLeaderMembershipId,
    response: null,
    loading: Boolean(selectedLeaderMembershipId),
    error: null,
  };

  const reloadDirectory = useCallback(() => {
    setReloadVersion((version) => version + 1);
  }, []);

  const openAssignment = useCallback(() => {
    setAssignSearch("");
    setAssignMembershipId("");
    setAssignScopeKeys(selectedScope?.active ? [selectedScope.key] : []);
    setCompletedAssignScopeKeys(new Set());
    setAssignError("");
    setAssignProgress("");
    setAssignOpen(true);
  }, [selectedScope]);

  const toggleAssignScope = (key: string, checked: boolean) => {
    setAssignScopeKeys((current) => checked
      ? [...new Set([...current, key])]
      : current.filter((item) => item !== key));
  };

  const visibleCandidates = eligibleMembers.filter((member) => {
    const query = assignSearch.trim().toLowerCase();
    return !query || memberName(member).toLowerCase().includes(query) ||
      (member.user?.email || "").toLowerCase().includes(query);
  });
  const assignableScopes = assignScopeKeys.flatMap((key) => {
    const scope = activeScopeOptions.find((option) => option.key === key);
    return scope ? [scope] : [];
  });
  const selectedMemberExistingScopeKeys = new Set(
    (membershipAssignments.get(assignMembershipId) || []).map((assignment) => scopeKey(assignment.scope)),
  );
  const newAssignScopes = assignableScopes.filter((scope) =>
    !selectedMemberExistingScopeKeys.has(scope.key) && !completedAssignScopeKeys.has(scope.key),
  );

  const saveAssignments = async () => {
    if (!directory || !assignMembershipId || !newAssignScopes.length || assigning) return;
    const ownerChurchId = churchId;
    const membershipId = assignMembershipId;
    const scopes = [...newAssignScopes];
    const eligibleMembership = directory.eligibleMemberships.find(({ membershipId }) => membershipId === assignMembershipId);
    if (!eligibleMembership) {
      setAssignError("This church member is no longer eligible for leadership. Refresh and try again.");
      return;
    }
    setAssigning(true);
    setAssignError("");
    let expectedPermissionRevision = eligibleMembership.permissionsRevision;
    const savedScopes: typeof scopes = [];
    let failedScope: (typeof scopes)[number] | null = null;
    let unattemptedScopes: typeof scopes = [];
    try {
      for (let index = 0; index < scopes.length; index += 1) {
        if (!isCurrentChurch(ownerChurchId)) return;
        const scopeOption = scopes[index];
        failedScope = scopeOption;
        unattemptedScopes = scopes.slice(index + 1);
        const operationKey = `${ownerChurchId}:${membershipId}:${scopeOption.key}`;
        let operation = pendingAssignmentOperations.current.get(operationKey);
        if (!operation) {
          operation = { assignmentId: `lead-ui-${makeOperationId()}`, operationId: makeOperationId() };
          pendingAssignmentOperations.current.set(operationKey, operation);
        }
        setAssignProgress(`Assigning ${index + 1} of ${scopes.length} scopes…`);
        const result = await mutateTeamLeadershipAssignment(ownerChurchId, membershipId, {
          action: "assign",
          assignmentId: operation.assignmentId,
          operationId: operation.operationId,
          presetId: scopeOption.scope.type === "team" ? "team-leader" :
            scopeOption.scope.type === "category" ? "category-leader" : "position-leader",
          scope: scopeOption.scope,
          expectedPermissionRevision,
        });
        if (!isCurrentChurch(ownerChurchId)) return;
        expectedPermissionRevision = result.permissionsRevision;
        savedScopes.push(scopeOption);
        failedScope = null;
        pendingAssignmentOperations.current.delete(operationKey);
        setCompletedAssignScopeKeys((current) => new Set([...current, scopeOption.key]));
        if (result.status === "already-applied") {
          const current = await getTeamLeadershipAssignments(ownerChurchId, membershipId);
          if (!isCurrentChurch(ownerChurchId)) return;
          expectedPermissionRevision = current.permissionsRevision;
        }
      }
      if (!isCurrentChurch(ownerChurchId)) return;
      setAssignOpen(false);
      setSelectedMembershipId(membershipId);
      if (scopes[0]) setSelectedScopeKey(scopes[0].key);
      setAssignMembershipId("");
      showToast(scopes.length === 1 ? "Leadership assignment saved." : "Leadership assignments saved.", "success");
      setCompletedAssignScopeKeys(new Set());
      reloadDirectory();
      setDetailReloadVersion((version) => version + 1);
    } catch (error) {
      if (!isCurrentChurch(ownerChurchId)) return;
      const scopeName = (scope: (typeof scopes)[number]) => scope.name;
      const failureMessage = getApiErrorMessage(error, "Could not save leadership assignments.");
      const savedScopeKeys = new Set([
        ...completedAssignScopeKeys,
        ...savedScopes.map((scope) => scope.key),
      ]);
      const savedScopeNames = [...savedScopeKeys].map((key) =>
        activeScopeOptions.find((scope) => scope.key === key)?.name || key,
      );
      const savedMessage = savedScopeNames.length
        ? `Saved: ${savedScopeNames.join(", ")}. `
        : "Saved: none. ";
      const failedMessage = failedScope
        ? `Failed or needs confirmation: ${scopeName(failedScope)} (${failureMessage}). `
        : `Failed: ${failureMessage}. `;
      const unattemptedMessage = unattemptedScopes.length
        ? `Not attempted: ${unattemptedScopes.map(scopeName).join(", ")}. `
        : "Not attempted: none. ";
      const feedback = `${savedMessage}${failedMessage}${unattemptedMessage}Retry to continue; saved assignments will not be submitted again.`;
      setAssignError(feedback);
      showToast("Some leadership assignments need attention. Review the details and retry.", "error");
      reloadDirectory();
      setDetailReloadVersion((version) => version + 1);
    } finally {
      if (isCurrentChurch(ownerChurchId)) {
        setAssigning(false);
        setAssignProgress("");
      }
    }
  };

  const removeAssignment = async () => {
    if (!removeTarget || !directory || removing) return;
    const target = removeTarget;
    if (target.churchId !== churchId) return;
    setRemoving(true);
    setRemoveError("");
    try {
      await mutateTeamLeadershipAssignment(target.churchId, target.assignment.membershipId, {
        action: "remove",
        assignmentId: target.assignment.assignmentId,
        expectedAssignmentFingerprint: target.assignment.assignmentFingerprint,
        expectedPermissionRevision: target.assignment.permissionsRevision,
        operationId: target.operationId,
      });
      if (!isCurrentChurch(target.churchId)) return;
      setRemoveTarget(null);
      showToast("Leadership assignment removed.", "success");
      reloadDirectory();
      setDetailReloadVersion((version) => version + 1);
    } catch (error) {
      if (!isCurrentChurch(target.churchId)) return;
      if (getApiErrorStatus(error) === 409) setRemoveTarget(null);
      setRemoveError(getApiErrorMessage(error, "Could not remove this leadership assignment."));
      showApiErrorToast(showToast, error, "Could not remove this leadership assignment.");
      reloadDirectory();
      setDetailReloadVersion((version) => version + 1);
    } finally {
      if (isCurrentChurch(target.churchId)) setRemoving(false);
    }
  };

  const selectedMember = memberById.get(selectedLeaderMembershipId);
  const leadershipEffectiveAccess = (visibleDetail.response?.effectiveAccess || [])
    .filter((access) => access.leadershipAssignmentIds.length > 0);
  const effectiveByScope = leadershipEffectiveAccess.reduce<Map<string, typeof leadershipEffectiveAccess>>((groups, access) => {
    const key = scopeKey(access.scope);
    const current = groups.get(key) || [];
    current.push(access);
    groups.set(key, current);
    return groups;
  }, new Map());
  const archivedScopeCount = allScopeOptions.filter((option) => !option.active).length;
  const scopeSelectOptions = scopeOptions.map((option) => ({
    value: option.key,
    label: `${option.teamName && option.teamName !== option.name ? `${option.teamName} · ` : ""}${option.name} · ${option.typeLabel}${option.active ? "" : " · Archived"}`,
    textValue: `${option.teamName} ${option.name} ${option.typeLabel}`,
  }));

  if (!canManageTeamLeadership) {
    return (
      <main className="flex min-h-64 items-center justify-center p-6 text-center text-sm text-gray-300">
        Only church administrators can manage team leadership.
      </main>
    );
  }
  if (teamsLoading || (currentDirectory.loading && !directory)) return <TeamsLeadershipPageSkeleton />;

  return (
    <main className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 sm:p-4" data-testid="teams-leadership-page">
      <header className="flex flex-col gap-3 border-b border-gray-700/80 pb-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-white">Leadership</h1>
          <p className="mt-0.5 text-sm text-gray-400">Review leaders and access by Team, Category, and Position.</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="secondary" svg={RefreshCw} iconSize="sm" onClick={() => { reloadDirectory(); void refreshTeams(); }} disabled={currentDirectory.loading}>
            Refresh
          </Button>
          <Button svg={Plus} onClick={openAssignment} disabled={!activeScopeOptions.length || currentDirectory.loading}>
            Assign leader
          </Button>
        </div>
      </header>

      {currentDirectory.error ? (
        <div className="flex flex-col gap-2 rounded-md border border-amber-700/60 bg-amber-950/25 p-3 text-sm text-amber-100 sm:flex-row sm:items-center sm:justify-between" role="alert">
          <span>{getApiErrorMessage(currentDirectory.error, "Could not load leadership assignments.")}</span>
          <Button variant="secondary" onClick={reloadDirectory} disabled={currentDirectory.loading}>Try again</Button>
        </div>
      ) : null}
      {pageData.truncated ? (
        <div className="flex items-start gap-2 rounded-md border border-amber-700/60 bg-amber-950/25 p-3 text-sm text-amber-100" role="status">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <p>Some team resources could not be loaded. Refresh Teams data before assigning leaders.</p>
        </div>
      ) : null}

      <div className="grid min-h-0 gap-3 lg:grid-cols-[minmax(14rem,0.72fr)_minmax(0,1.25fr)] xl:grid-cols-[minmax(14rem,0.72fr)_minmax(19rem,1.15fr)_minmax(17rem,0.95fr)]">
        <aside className="min-w-0 rounded-lg border border-gray-700 bg-gray-900/60 p-3" aria-label="Leadership scopes">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-white">Scopes</h2>
              <p className="text-xs text-gray-400">Choose a Team, Category, or Position.</p>
            </div>
            {archivedScopeCount > 0 ? (
              <Button variant="tertiary" className="px-2 py-1 text-xs" onClick={() => setShowArchived((value) => !value)}>
                {showArchived ? "Hide archived" : "Show archived"}
              </Button>
            ) : null}
          </div>
          <div className="mb-3 lg:hidden">
            <Select
              label="Filter by scope"
              value={selectedScope?.key || ""}
              onChange={setSelectedScopeKey}
              options={scopeSelectOptions}
              disabled={!scopeSelectOptions.length}
            />
          </div>
          <nav className="hidden max-h-[65vh] min-w-0 flex-col gap-0.5 overflow-y-auto lg:flex" aria-label="Team leadership scope tree">
            {scopeOptions.map((option) => {
              const leaderCount = assignments.filter((assignment) => scopeKey(assignment.scope) === option.key).length;
              const selected = selectedScope?.key === option.key;
              return (
                <button
                  key={option.key}
                  type="button"
                  aria-current={selected ? "true" : undefined}
                  onClick={() => setSelectedScopeKey(option.key)}
                  style={{ paddingLeft: `${10 + option.depth * 14}px` }}
                  className={cn(
                    "flex min-h-9 min-w-0 items-center gap-2 rounded-md border px-2 py-1.5 text-left text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300",
                    selected ? "border-cyan-400/40 bg-cyan-500/15 text-white" : "border-transparent text-gray-200 hover:border-gray-700 hover:bg-gray-800",
                    !option.active && "text-amber-100/80",
                  )}
                >
                  {option.depth > 0 ? <ChevronRight className="size-3 shrink-0 text-gray-500" aria-hidden="true" /> : <ShieldCheck className="size-3.5 shrink-0 text-cyan-300" aria-hidden="true" />}
                  <span className="min-w-0 flex-1 truncate">{option.name}</span>
                  {!option.active ? <span className="shrink-0 text-[10px] text-amber-300">Archived</span> : null}
                  {leaderCount ? <span className="shrink-0 rounded-full bg-gray-700 px-1.5 py-0.5 text-[10px] text-gray-200">{leaderCount}</span> : null}
                </button>
              );
            })}
            {!scopeOptions.length ? <p className="px-2 py-4 text-sm text-gray-400">No leadership scopes available.</p> : null}
          </nav>
        </aside>

        <section className="min-w-0 rounded-lg border border-gray-700 bg-gray-900/60 p-3" aria-labelledby="leadership-scope-title">
          <div className="mb-3 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 id="leadership-scope-title" className="truncate text-base font-semibold text-white">
                {selectedScope?.name || "Leadership assignments"}
              </h2>
              {selectedScope ? <p className="mt-0.5 truncate text-xs text-gray-400">{selectedScope.teamName}{selectedScope.typeLabel !== "Team" ? ` · ${selectedScope.typeLabel}` : ""}</p> : null}
            </div>
            <Button variant="secondary" svg={Plus} iconSize="sm" className="shrink-0" disabled={!selectedScope?.active || pageData.truncated} onClick={openAssignment}>
              Add leader
            </Button>
          </div>

          {selectedScope && !selectedScope.active && selectedScopeAssignments.length ? (
            <div className="mb-3 flex gap-2 rounded-md border border-amber-700/60 bg-amber-950/25 p-2.5 text-xs text-amber-100" role="status">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <p>This scope is archived or moved. Its leadership grants no longer match an active resource. Remove old assignments here.</p>
            </div>
          ) : null}

          {selectedScope && !selectedScope.active ? (
            <p className="mb-3 text-xs text-gray-400">Archived scopes can be reviewed and cleaned up, but they can’t receive new leaders.</p>
          ) : null}

          <div className="mb-2 hidden grid-cols-[minmax(0,1fr)_auto] gap-3 px-2 text-[10px] font-semibold uppercase tracking-wide text-gray-500 md:grid">
            <span>Leader</span><span>Assignment</span>
          </div>
          <div className="space-y-1.5">
            {selectedScopeAssignments.map((assignment) => {
              const person = memberById.get(assignment.membershipId);
              const displayName = memberName(person);
              const overlapping = (membershipAssignments.get(assignment.membershipId)?.length || 0) > 1;
              const selected = selectedLeaderMembershipId === assignment.membershipId;
              return (
                <div key={assignment.assignmentId} className={cn(
                  "flex min-w-0 items-center gap-2 rounded-md border p-2",
                  selected ? "border-cyan-400/40 bg-cyan-950/30" : "border-gray-800 bg-gray-950/35",
                )}>
                  <button type="button" onClick={() => setSelectedMembershipId(assignment.membershipId)} aria-pressed={selected} className="flex min-w-0 flex-1 items-center gap-2 rounded text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-cyan-950 text-xs font-semibold text-cyan-200" aria-hidden="true">{displayName.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-white">{displayName}</span>
                      <span className="block truncate text-xs text-gray-400">{presetLabel(assignment.presetId)} · {assignment.grantCount} permissions</span>
                    </span>
                    {overlapping ? <span className="hidden shrink-0 rounded-full border border-amber-500/40 bg-amber-950/40 px-2 py-0.5 text-[10px] text-amber-200 sm:inline-flex">Overlap</span> : null}
                  </button>
                  <span className="hidden shrink-0 text-xs text-gray-400 md:inline">{assignment.presetVersion ? `v${assignment.presetVersion}` : ""}</span>
                  <Button
                    variant="tertiary"
                    svg={Trash2}
                    iconSize="sm"
                    className="shrink-0 px-2 py-1 text-gray-300 hover:text-red-200"
                    aria-label={`Remove ${displayName} as ${presetLabel(assignment.presetId)} from ${selectedScope?.name || "this scope"}`}
                    disabled={removing || currentDirectory.loading}
                    onClick={() => {
                      setRemoveError("");
                      setRemoveTarget({ churchId, assignment, operationId: makeOperationId() });
                    }}
                  />
                </div>
              );
            })}
            {!selectedScopeAssignments.length && selectedScope ? (
              <div className="rounded-md border border-dashed border-gray-700 px-3 py-6 text-center">
                <UserRound className="mx-auto size-5 text-gray-500" aria-hidden="true" />
                <p className="mt-2 text-sm font-medium text-gray-200">No leaders assigned</p>
                <p className="mt-1 text-xs text-gray-400">Add one or more leaders for this {selectedScope.typeLabel.toLowerCase()}.</p>
                {selectedScope.active ? <Button variant="textLink" className="mt-1" disabled={pageData.truncated} onClick={openAssignment}>Assign the first leader</Button> : null}
              </div>
            ) : null}
            {!selectedScope ? (
              <div className="rounded-md border border-dashed border-gray-700 px-3 py-6 text-center text-sm text-gray-300">
                Create a team before assigning team leadership.
              </div>
            ) : null}
          </div>
        </section>

        <aside className="min-w-0 rounded-lg border border-gray-700 bg-gray-900/60 p-3" aria-labelledby="leadership-access-title">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div>
              <h2 id="leadership-access-title" className="text-sm font-semibold text-white">Effective access</h2>
              <p className="text-xs text-gray-400">From this person’s current grants.</p>
            </div>
            {selectedMember ? <span className="max-w-32 truncate rounded-full bg-gray-800 px-2 py-1 text-[10px] text-gray-300" title={memberName(selectedMember)}>{memberName(selectedMember)}</span> : null}
          </div>
          <div>
            {visibleDetail.loading ? (
              <p className="flex items-center gap-2 py-4 text-sm text-gray-300" role="status"><LoaderCircle className="size-4 animate-spin" aria-hidden="true" />Loading access…</p>
            ) : null}
            {visibleDetail.error ? (
              <div className="space-y-2 rounded-md border border-amber-700/50 bg-amber-950/20 p-3 text-sm text-amber-100" role="alert">
                <p>{getApiErrorMessage(visibleDetail.error, "Could not load this leader’s access.")}</p>
                <Button variant="secondary" onClick={() => setDetailReloadVersion((version) => version + 1)}>Try again</Button>
              </div>
            ) : null}
            {!selectedLeaderMembershipId ? <p className="py-4 text-sm text-gray-400">Select a leader to review their effective access.</p> : null}
            {visibleDetail.response && !visibleDetail.loading ? (
              <div className="space-y-3">
                <section className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-400">Leadership assignments</h3>
                  {(membershipAssignments.get(selectedLeaderMembershipId) || []).map((assignment) => {
                    const scope = scopeByKey.get(scopeKey(assignment.scope));
                    const detailAssignment = visibleDetail.response?.assignments.find((row) => row.assignmentId === assignment.assignmentId);
                    return (
                      <div key={assignment.assignmentId} className="flex items-start gap-2 rounded-md border border-gray-800 bg-gray-950/35 p-2">
                        {detailAssignment?.active ? <Check className="mt-0.5 size-3.5 shrink-0 text-emerald-300" aria-hidden="true" /> : <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-300" aria-hidden="true" />}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-medium text-gray-100">{scope?.name || "Archived or moved resource"} · {scopeTypeLabel(assignment.scope.type)}</p>
                          <p className="mt-0.5 text-[10px] text-gray-400">{presetLabel(assignment.presetId)} · {detailAssignment?.effectiveGrantCount ?? 0} of {assignment.grantCount} active</p>
                        </div>
                      </div>
                    );
                  })}
                  {!membershipAssignments.get(selectedLeaderMembershipId)?.length ? <p className="text-xs text-gray-400">No current leadership assignments.</p> : null}
                </section>
                <section className="space-y-2 border-t border-gray-800 pt-3">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-400">Capabilities by scope</h3>
                  {[...effectiveByScope.entries()].map(([key, scopeAccess]) => {
                    const scope = scopeByKey.get(key);
                    return (
                      <div key={key} className="rounded-md border border-gray-800 bg-gray-950/35 p-2">
                        <div className="flex items-start justify-between gap-2">
                          <p className="min-w-0 truncate text-xs font-semibold text-gray-100">{scope?.name || "Current scope"} · {scopeTypeLabel(scopeAccess[0].scope.type)}</p>
                          {scopeAccess.some((item) => item.grantCount > 1) ? <span className="shrink-0 text-[10px] text-amber-300">Overlap</span> : null}
                        </div>
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {[...new Set(scopeAccess.map((item) => capabilityLabel(item.capability)))].map((label) => <span key={label} className="rounded-full bg-cyan-950/70 px-2 py-0.5 text-[10px] text-cyan-100">{label}</span>)}
                        </div>
                        {scopeAccess.some((item) => item.directGrantIds.length > 0) ? <p className="mt-1 text-[10px] text-amber-200">Some access is also granted independently.</p> : null}
                      </div>
                    );
                  })}
                  {!leadershipEffectiveAccess.length ? <p className="rounded-md border border-dashed border-gray-700 p-3 text-xs text-gray-400">No active leadership capabilities. Other account permissions are unchanged.</p> : null}
                </section>
                <p className="border-t border-gray-800 pt-2 text-[10px] leading-relaxed text-gray-400">Leadership does not add Services planning, notifications, church membership administration, or unrelated roster access.</p>
              </div>
            ) : null}
          </div>
        </aside>
      </div>

      <Modal
        isOpen={assignOpen}
        onClose={() => { if (!assigning) { setAssignOpen(false); setAssignError(""); } }}
        title="Assign leader"
        description="Choose a church member and one or more leadership scopes."
        size="lg"
        busy={assigning}
        contentClassName="max-md:max-h-[calc(95vh-1rem)]"
      >
        <div className="space-y-4 text-gray-200">
          <div className="grid gap-4 md:grid-cols-[minmax(14rem,0.85fr)_minmax(0,1.15fr)]">
            <section className="min-w-0 space-y-2">
              <h3 className="text-sm font-semibold text-white">Church member</h3>
              <Input label="Search people" type="search" value={assignSearch} onChange={(value) => setAssignSearch(String(value))} placeholder="Search by name" disabled={assigning} />
              <div className="max-h-56 space-y-1 overflow-y-auto rounded-md border border-gray-700 p-1" role="list" aria-label="Eligible church members">
                {visibleCandidates.map((member) => {
                  const selected = assignMembershipId === member.membershipId;
                  return (
                    <button key={member.membershipId} type="button" aria-pressed={selected} onClick={() => {
                      if (assignMembershipId !== member.membershipId) setCompletedAssignScopeKeys(new Set());
                      setAssignMembershipId(member.membershipId);
                    }} disabled={assigning} className={cn("flex min-h-10 w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300", selected ? "bg-cyan-950 text-white" : "text-gray-200 hover:bg-gray-800")}>
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-gray-700 text-[10px] font-semibold text-gray-100" aria-hidden="true">{memberName(member).split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}</span>
                      <span className="min-w-0 flex-1 truncate">{memberName(member)}</span>
                      {selected ? <Check className="size-4 shrink-0 text-cyan-300" aria-hidden="true" /> : null}
                    </button>
                  );
                })}
                {!visibleCandidates.length ? <p className="px-2 py-4 text-center text-xs text-gray-400">No eligible church members match this search.</p> : null}
              </div>
            </section>
            <section className="min-w-0 space-y-2">
              <h3 className="text-sm font-semibold text-white">Leadership scopes</h3>
              <div className="max-h-72 space-y-1 overflow-y-auto rounded-md border border-gray-700 p-2">
                {activeScopeOptions.map((option) => {
                  const alreadyAssigned = selectedMemberExistingScopeKeys.has(option.key);
                  const checked = assignScopeKeys.includes(option.key);
                  return (
                    <Checkbox
                      key={option.key}
                      label={<span className="min-w-0"><span className="block truncate">{option.teamName} · {option.name}</span><span className="block text-[10px] text-gray-400">{option.typeLabel} Leader{alreadyAssigned ? " · Already assigned" : ""}</span></span>}
                      checked={checked}
                      disabled={assigning || alreadyAssigned}
                      onCheckedChange={(next) => toggleAssignScope(option.key, next)}
                      className="rounded px-1 py-1 hover:bg-gray-800"
                    />
                  );
                })}
                {!activeScopeOptions.length ? <p className="px-2 py-4 text-center text-xs text-gray-400">No active scopes are available.</p> : null}
              </div>
            </section>
          </div>
          <div className="rounded-md border border-cyan-700/50 bg-cyan-950/25 p-3 text-xs leading-relaxed text-cyan-50">
            {newAssignScopes.length ? `${newAssignScopes.length} scope${newAssignScopes.length === 1 ? "" : "s"} selected. Each assignment is saved with its full preset in one transaction.` : "Select one or more scopes to continue."}
            <p className="mt-1 text-cyan-100/75">Team leaders can publish schedules for their Team. Category and Position leaders stay within their scope. Services planning and notifications remain separate.</p>
          </div>
          {assigning ? <p role="status" aria-live="polite" className="text-sm text-cyan-100">{assignProgress || "Saving leadership assignments…"}</p> : null}
          {assignError ? <p className="rounded border border-amber-700/60 bg-amber-950/30 p-2 text-sm text-amber-100" role="alert">{assignError}</p> : null}
          <div className="flex flex-col-reverse gap-2 border-t border-gray-700 pt-3 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={() => setAssignOpen(false)} disabled={assigning}>Cancel</Button>
            <Button onClick={() => void saveAssignments()} isLoading={assigning} disabled={assigning || !assignMembershipId || !newAssignScopes.length || Boolean(pageData.truncated)}>
              Assign {newAssignScopes.length ? `${newAssignScopes.length} scope${newAssignScopes.length === 1 ? "" : "s"}` : "leader"}
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={Boolean(removeTarget)}
        onClose={() => { if (!removing) { setRemoveTarget(null); setRemoveError(""); } }}
        title="Remove leadership assignment"
        description="Remove one scoped leadership preset while preserving all other permissions."
        size="sm"
        busy={removing}
      >
        {removeTarget ? (
          <div className="space-y-3 text-sm text-gray-200">
            <p>Remove <strong className="text-white">{memberName(memberById.get(removeTarget.assignment.membershipId))}</strong> as {presetLabel(removeTarget.assignment.presetId)} for <strong className="text-white">{scopeByKey.get(scopeKey(removeTarget.assignment.scope))?.name || "this scope"}</strong>?</p>
            {(membershipAssignments.get(removeTarget.assignment.membershipId)?.length || 0) > 1 ? <p className="rounded-md border border-amber-700/50 bg-amber-950/20 p-2 text-xs text-amber-100">Other leadership assignments for this person remain active.</p> : null}
            {removeError ? <p className="rounded border border-red-700/60 bg-red-950/30 p-2 text-sm text-red-100" role="alert">{removeError}</p> : null}
            <div className="flex flex-col-reverse gap-2 border-t border-gray-700 pt-3 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={() => { setRemoveTarget(null); setRemoveError(""); }} disabled={removing}>Cancel</Button>
              <Button variant="destructive" svg={Trash2} onClick={() => void removeAssignment()} isLoading={removing} disabled={removing}>Remove assignment</Button>
            </div>
          </div>
        ) : null}
      </Modal>
    </main>
  );
};

const TeamsLeadershipPage = () => {
  const { churchId } = useTeamsPage();
  return <TeamsLeadershipPageForChurch key={churchId || "no-church"} />;
};

export default TeamsLeadershipPage;
