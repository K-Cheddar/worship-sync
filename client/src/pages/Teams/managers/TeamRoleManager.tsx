import { useCallback, useContext, useMemo, useRef, useState } from "react";
import Button from "../../../components/Button/Button";
import Input from "../../../components/Input/Input";
import TextArea from "../../../components/TextArea/TextArea";
import EntityIconPicker from "@/components/icons/EntityIconPicker";
import DeleteModal from "../../../components/Modal/DeleteModal";
import { GlobalInfoContext } from "../../../context/globalInfo";
import { useToast } from "../../../context/toastContext";
import {
  archiveTeamRole,
  createTeamRole,
  deleteTeamRole,
  updateTeamRole,
  type TeamRolePayload,
} from "../../../api/auth";
import type { TeamRecord, TeamRole } from "../../../api/authTypes";
import generateRandomId from "../../../utils/generateRandomId";
import CreatePanel from "../CreatePanel";
import {
  EntityListFilterPanel,
  EntityListFilterFooter,
  EntityListFilterToolbar,
  type EntityListFilterState,
} from "../components/EntityListFilters";
import EntityRow from "../components/EntityRow";
import TeamOwnershipField from "../components/TeamOwnershipField";
import TeamsReturnToolbar from "../components/TeamsReturnToolbar";
import TeamsSectionReturnPrompt from "../components/TeamsSectionReturnPrompt";
import FormActionButtons from "../components/FormActionButtons";
import EntityFormDangerActions from "../components/EntityFormDangerActions";
import { showApiErrorToast } from "../../../utils/apiErrorToast";
import { isActive, resolveTeamCreationSelection, roleMatchesListQuery } from "../teamsUtils";
import { TEAMS_SECTION_PATHS } from "../teamsReturnNavigation";
import { useTeamsReturnNavigation } from "../hooks/useTeamsReturnNavigation";
import { useTeamsUnsavedChanges } from "../hooks/useTeamsUnsavedChanges";
import { useTeamsNavigationGuard } from "../TeamsNavigationGuardContext";
import { useTeamsTeamSearchParam } from "../hooks/useTeamsTeamSearchParam";

// Key used to track an in-flight save for the create form, which has no role id
// yet. Existing roles are tracked by their own roleId.
const CREATE_SAVING_KEY = "__create__";

type TeamRoleManagerProps = {
  roles: TeamRole[];
  teams: TeamRecord[];
  canEditTeam: (teamId: string) => boolean;
  onSaved: (role: TeamRole, replaceId?: string) => void;
  onArchived: () => void;
  onRemoved: (roleId: string) => void;
};

const TeamRoleManager = ({
  roles,
  teams,
  canEditTeam,
  onSaved,
  onArchived,
  onRemoved,
}: TeamRoleManagerProps) => {
  const context = useContext(GlobalInfoContext);
  const { showToast } = useToast();
  const churchId = context?.churchId || "";
  const activeTeams = useMemo(() => teams.filter(isActive), [teams]);
  const editableTeams = useMemo(
    () => activeTeams.filter((team) => canEditTeam(team.teamId)),
    [activeTeams, canEditTeam],
  );
  const [selectedTeamId, setSelectedTeamId] = useState("");
  const [createBaselineTeamId, setCreateBaselineTeamId] = useState("");
  const [editing, setEditing] = useState<TeamRole | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [deleting, setDeleting] = useState<TeamRole | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [draft, setDraft] = useState<TeamRolePayload>({
    teamId: "",
    name: "",
    description: "",
    icon: "",
  });
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const editorSessionRef = useRef(0);
  const saveDraftSnapshotsRef = useRef(new Map<string, TeamRolePayload>());
  // Roles with a save currently in flight, keyed by roleId (or CREATE_SAVING_KEY
  // for a new role). Tracking per-editor keeps the Save spinner on the role
  // actually saving and lets editing continue back-to-back in the background.
  const [savingIds, setSavingIds] = useState<Set<string>>(() => new Set());
  const [listQuery, setListQuery] = useState("");
  const [listFilters, setListFilters] = useState<EntityListFilterState>({ teamIds: [], includeArchived: false });
  const [showFilters, setShowFilters] = useState(false);
  const { returnTo, finishEditing } = useTeamsReturnNavigation();
  const { requestDiscardAction } = useTeamsNavigationGuard();

  const applyTeamId = useCallback((nextTeamId: string) => {
    setSelectedTeamId(nextTeamId);
  }, []);

  useTeamsTeamSearchParam(
    activeTeams.map((team) => team.teamId),
    applyTeamId,
  );

  const defaultCreationTeamId = resolveTeamCreationSelection(
    selectedTeamId,
    listFilters.teamIds,
    editableTeams.map((team) => team.teamId),
  );
  const creationTeamId = showCreate
    ? (editableTeams.some((team) => team.teamId === draft.teamId) ? draft.teamId : "")
    : defaultCreationTeamId;
  const canEditCurrent = editing
    ? canEditTeam(editing.teamId)
    : Boolean(creationTeamId && canEditTeam(creationTeamId));
  const teamRoles = roles.filter((role) =>
    (listFilters.teamIds.length === 0 || listFilters.teamIds.includes(role.teamId)) &&
    (listFilters.includeArchived || isActive(role)),
  );
  const filteredTeamRoles = useMemo(
    () => teamRoles.filter((role) => roleMatchesListQuery(role, listQuery)),
    [teamRoles, listQuery],
  );

  const reset = () => {
    editorSessionRef.current += 1;
    setEditing(null);
    setShowCreate(false);
    setDraft({ teamId: "", name: "", description: "", icon: "" });
    setCreateBaselineTeamId("");
  };

  const cancelEditing = () => {
    requestDiscardAction(reset);
  };

  const returnToOrigin = () => {
    requestDiscardAction(() => finishEditing(reset));
  };

  const openRoleEditor = (role: TeamRole) => {
    if (!canEditTeam(role.teamId)) return;
    editorSessionRef.current += 1;
    setShowFilters(false);
    setEditing(role);
    setShowCreate(true);
    setDraft({
      teamId: role.teamId,
      name: role.name,
      description: role.description || "",
      icon: role.icon || "",
    });
  };

  const selectRole = (role: TeamRole) => {
    if (!canEditTeam(role.teamId)) return;
    if (editing?.roleId === role.roleId) return;
    requestDiscardAction(() => openRoleEditor(role));
  };

  const confirmDelete = async () => {
    if (!deleting || !canEditTeam(deleting.teamId)) return;
    const role = deleting;
    if (role.roleId.startsWith("local-")) {
      onRemoved(role.roleId);
      setDeleting(null);
      return;
    }
    setDeleteBusy(true);
    onRemoved(role.roleId);
    try {
      await deleteTeamRole(churchId, role.roleId);
      setDeleting(null);
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not delete this role.");
      onSaved(role);
    } finally {
      setDeleteBusy(false);
    }
  };

  const submit = async () => {
    const roleTeamId = editing?.teamId || creationTeamId;
    if (!roleTeamId) {
      showToast("Create a team first, then add its roles.", "neutral");
      return;
    }
    if (!canEditTeam(roleTeamId)) return;
    const wasEditing = editing;
    const savingKey = wasEditing?.roleId ?? CREATE_SAVING_KEY;
    // Ignore a repeat submit for the same editor while its save is pending —
    // this prevents a fast double-click on "Create" from making duplicates.
    if (savingIds.has(savingKey)) return;
    const editorSession = editorSessionRef.current;
    const submittedDraft = draft;
    saveDraftSnapshotsRef.current.set(savingKey, submittedDraft);
    setSavingIds((prev) => new Set(prev).add(savingKey));
    const localRoleId = wasEditing?.roleId || `local-role-${generateRandomId()}`;
    const payload: TeamRolePayload = {
      teamId: roleTeamId,
      name: draft.name.trim(),
      description: draft.description || "",
      icon: draft.icon || "",
    };
    const optimisticRole: TeamRole = {
      churchId,
      roleId: localRoleId,
      teamId: roleTeamId,
      name: payload.name,
      description: payload.description,
      icon: payload.icon,
      archivedAt: wasEditing?.archivedAt || null,
    };
    const savedRecord = wasEditing
      ? { ...wasEditing, ...optimisticRole }
      : optimisticRole;
    onSaved(savedRecord);
    try {
      const response = wasEditing
        ? await updateTeamRole(churchId, wasEditing.roleId, payload)
        : await createTeamRole(churchId, payload);
      onSaved(response.role, wasEditing ? undefined : localRoleId);
      if (editorSessionRef.current === editorSession) {
        if (wasEditing) {
          setEditing((current) =>
            current?.roleId === wasEditing.roleId ? response.role : current,
          );
        } else {
          setEditing((current) => (current === null ? response.role : current));
        }
        if (JSON.stringify(draftRef.current) === JSON.stringify(submittedDraft)) {
          const savedDraft: TeamRolePayload = {
            teamId: response.role.teamId,
            name: response.role.name,
            description: response.role.description || "",
            icon: response.role.icon || "",
          };
          draftRef.current = savedDraft;
          setDraft(savedDraft);
        }
      }
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not save this role.");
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

  // The panel shows one editor at a time; its Save state reflects only the role
  // currently open, so a background save elsewhere never spins or disables it.
  const currentEditorKey = editing ? editing.roleId : CREATE_SAVING_KEY;
  const isSavingCurrent = savingIds.has(currentEditorKey);
  // The list view has no draft to protect. Without this guard, the initial
  // empty draft (teamId "") differs from the first active team and makes every
  // navigation into this section look dirty before the operator edits anything.
  const draftDiffersFromSaved = !showCreate
    ? false
    : editing
      ? JSON.stringify(draft) !==
      JSON.stringify({
        teamId: editing.teamId,
        name: editing.name,
        description: editing.description || "",
        icon: editing.icon || "",
      })
      : JSON.stringify(draft) !==
      JSON.stringify({ teamId: createBaselineTeamId, name: "", description: "", icon: "" });
  const pendingSaveDraft = saveDraftSnapshotsRef.current.get(currentEditorKey);
  const hasPendingChanges = draftDiffersFromSaved && !(
    isSavingCurrent &&
    pendingSaveDraft &&
    JSON.stringify(draft) === JSON.stringify(pendingSaveDraft)
  );
  useTeamsUnsavedChanges(hasPendingChanges);

  return (
    <>
      <CreatePanel
        open={showCreate}
        onOpenCreate={() => {
          if (!defaultCreationTeamId) return;
          requestDiscardAction(() => {
            setShowFilters(false);
            editorSessionRef.current += 1;
            setEditing(null);
            setDraft({ teamId: defaultCreationTeamId, name: "", description: "", icon: "" });
            setCreateBaselineTeamId(defaultCreationTeamId);
            setShowCreate(true);
          });
        }}
        canEdit={Boolean(editableTeams.length)}
        keepCreateActionVisible
        title={editing ? "Edit role" : "Create role"}
        sectionTitle="Team roles"
        description="Define team roles for members."
        createLabel="Create role"
        scrollableList
        listToolbar={
          activeTeams.length === 0 ? (
            returnTo && !showCreate ? (
              <TeamsReturnToolbar returnTo={returnTo} onBack={() => finishEditing()} />
            ) : null
          ) : (
            <div className="space-y-3">
              {returnTo && !showCreate ? (
                <TeamsReturnToolbar returnTo={returnTo} onBack={() => finishEditing()} />
              ) : null}
              <EntityListFilterToolbar entityLabel="Roles" query={listQuery} onQueryChange={setListQuery} filters={listFilters} onFiltersChange={setListFilters} filtersOpen={showFilters} onFiltersOpenChange={setShowFilters} />
            </div>
          )
        }
        asideOpen={showFilters}
        asideTitle="Filter roles"
        asideHeaderActions={<Button variant="tertiary" onClick={() => setShowFilters(false)}>Close</Button>}
        aside={<EntityListFilterPanel entityLabel="roles" filters={listFilters} onFiltersChange={setListFilters} teamOptions={activeTeams.map((team) => ({ id: team.teamId, label: team.name }))} />}
        asideFooter={<EntityListFilterFooter filters={listFilters} onClear={() => setListFilters({ teamIds: [], includeArchived: false })} onClose={() => setShowFilters(false)} />}
        list={
          <>
            {activeTeams.length === 0 ? (
              <TeamsSectionReturnPrompt
                message="Create a team first — roles belong to a team."
                originSection={TEAMS_SECTION_PATHS.roles}
              />
            ) : (
              <>
                {teamRoles.length === 0 ? (
                  <p className="text-sm text-gray-300">No roles match the current filters.</p>
                ) : null}
                {editableTeams.length === 0 ? (
                  <p className="text-sm text-gray-300">You don&apos;t have permission to add roles to any active team.</p>
                ) : null}
                {teamRoles.length > 0 && filteredTeamRoles.length === 0 ? (
                  <p className="text-sm text-gray-300">No matches.</p>
                ) : null}
                {filteredTeamRoles.map((role) => (
                  <EntityRow
                    key={role.roleId}
                    title={role.name}
                    subtitleLabel={teams.find((team) => team.teamId === role.teamId)?.name}
                    subtitle={role.description || undefined}
                    icon={role.icon || "ShieldCheck"}
                    archived={Boolean(role.archivedAt)}
                    compact
                    canEdit={canEditTeam(role.teamId)}
                    onTitleClick={() => selectRole(role)}
                  />
                ))}
              </>
            )}
          </>
        }
        formHeaderActions={
          editing || returnTo ? (
            <TeamsReturnToolbar returnTo={returnTo} onBack={returnToOrigin}>
              {editing ? (
                <EntityFormDangerActions
                  archived={Boolean(editing.archivedAt)}
                  canEdit={canEditCurrent}
                  archiveLabel="Archive role"
                  deleteLabel="Delete role"
                  menuLabel="Role actions"
                  onArchive={
                    editing.archivedAt
                      ? undefined
                      : async () => {
                        if (!canEditTeam(editing.teamId)) return;
                        const archivedRole = {
                          ...editing,
                          archivedAt: new Date().toISOString(),
                        };
                        onSaved(archivedRole);
                        try {
                          await archiveTeamRole(churchId, editing.roleId);
                          finishEditing(reset);
                        } catch (error) {
                          showApiErrorToast(showToast, error, "Could not archive this role.");
                          onSaved(editing);
                        }
                      }
                  }
                  onDelete={() => setDeleting(editing)}
                />
              ) : null}
            </TeamsReturnToolbar>
          ) : null
        }
        formFooter={
          <FormActionButtons
            pinFooter
            entityLabel="role"
            isCreate={!editing}
            isSaving={isSavingCurrent}
            onSave={() => void submit()}
            onCancel={cancelEditing}
            hasPendingChanges={hasPendingChanges}
            disabled={!canEditCurrent || !draft.name.trim() || isSavingCurrent}
          />
        }
      >
        <TeamOwnershipField
          teams={editing ? teams.filter((team) => team.teamId === editing.teamId) : editableTeams}
          value={editing?.teamId || (editableTeams.some((team) => team.teamId === draft.teamId) ? draft.teamId : "")}
          disabled={Boolean(editing) || isSavingCurrent}
          onChange={(teamId) => setDraft((current) => ({ ...current, teamId }))}
        />
        <Input
          label="Name"
          value={draft.name}
          onChange={(name) => setDraft((current) => ({ ...current, name: String(name) }))}
        />
        <EntityIconPicker context="team" value={draft.icon || ""} fallbackIcon="ShieldCheck" onChange={(icon) => setDraft((current) => ({ ...current, icon }))} />
        <TextArea
          label="Description"
          value={draft.description || ""}
          textareaClassName="min-h-20"
          onChange={(description) =>
            setDraft((current) => ({ ...current, description }))
          }
        />
      </CreatePanel>
      <DeleteModal
        isOpen={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        onConfirm={() => void confirmDelete()}
        itemName={deleting?.name}
        isConfirming={deleteBusy}
        message="Permanently delete the role"
        warningMessage="This cannot be undone. Archive instead if you only want to hide it."
      />
    </>
  );
};

export default TeamRoleManager;
