import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  closestCenter,
  DndContext,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { useLocation, useSearchParams } from "react-router-dom";
import Input from "../../../components/Input/Input";
import Button from "../../../components/Button/Button";
import Select from "../../../components/Select/Select";
import EntityIconBadge from "../../../components/icons/EntityIconBadge";
import { ServicePlanMicrophoneIcon } from "../../../components/ServicePlanMicrophoneIcon";
import { ServiceEquipmentIcon, getServiceEquipmentSubtypeLabel } from "../../../components/ServiceEquipmentIcon";
import TextArea from "../../../components/TextArea/TextArea";
import DeleteModal from "../../../components/Modal/DeleteModal";
import { GlobalInfoContext } from "../../../context/globalInfo";
import { useToast } from "../../../context/toastContext";
import {
  archiveTeamPosition,
  createTeamPosition,
  deleteTeamPosition,
  getServicePlanMicrophones,
  getServiceEquipment,
  updateTeamPosition,
} from "../../../api/auth";
import type { TeamRecord, TeamPosition } from "../../../api/authTypes";
import type { ServiceEquipment, ServicePlanMicrophone } from "../../../types/servicePlan";
import generateRandomId from "../../../utils/generateRandomId";
import CreatePanel from "../CreatePanel";
import PortableDataActions from "../../../components/PortableDataTransfer/PortableDataActions";
import {
  EntityListFilterPanel,
  EntityListFilterFooter,
  EntityListFilterToolbar,
  type EntityListFilterState,
} from "../components/EntityListFilters";
import EntityRow from "../components/EntityRow";
import TeamOwnershipField from "../components/TeamOwnershipField";
import TeamsCrossSectionLink from "../components/TeamsCrossSectionLink";
import TeamsReturnToolbar from "../components/TeamsReturnToolbar";
import TeamsSectionReturnPrompt from "../components/TeamsSectionReturnPrompt";
import SortablePositionRow from "../components/SortablePositionRow";
import FormActionButtons from "../components/FormActionButtons";
import EntityFormDangerActions from "../components/EntityFormDangerActions";
import EntityIconPicker from "@/components/icons/EntityIconPicker";
import type { PositionIcon } from "../../../components/icons/iconTypes";
import { useSensors } from "../../../utils/dndUtils";
import { showApiErrorToast } from "../../../utils/apiErrorToast";
import {
  describeDeletionImpacts,
  isActive,
  positionMatchesListQuery,
  resolveTeamCreationSelection,
} from "../teamsUtils";
import {
  TEAMS_POSITION_EDIT_SEARCH_PARAM,
  TEAMS_SECTION_PATHS,
  buildTeamsPositionEditPath,
  buildTeamsPositionsPath,
  buildTeamsQualificationsPath,
} from "../teamsReturnNavigation";
import { useTeamsReturnNavigation } from "../hooks/useTeamsReturnNavigation";
import { useTeamsUnsavedChanges } from "../hooks/useTeamsUnsavedChanges";
import { useTeamsNavigationGuard } from "../TeamsNavigationGuardContext";
import { useTeamsTeamSearchParam } from "../hooks/useTeamsTeamSearchParam";
import type { TeamsData } from "../types";

type PositionDraft = {
  teamId: string;
  name: string;
  description: string;
  icon: PositionIcon | "";
  qualificationAreaId: string;
  defaultMicrophoneId: string;
  defaultIemId: string;
};

// Key used to track an in-flight save for the create form, which has no
// position id yet. Existing positions are tracked by their own positionId.
const CREATE_SAVING_KEY = "__create__";

// Radix Select forbids an empty-string item value, so "no area picked" needs
// its own sentinel distinct from the draft's real (empty-string) value.
const NO_QUALIFICATION_AREA_VALUE = "__none__";

type PositionManagerProps = {
  positions: TeamPosition[];
  teams: TeamRecord[];
  data: TeamsData;
  canEditTeam: (teamId: string) => boolean;
  onSaved: (position: TeamPosition, replaceId?: string) => void;
  onArchived: () => void;
  onRemoved: (positionId: string) => void;
  onReordered: (teamId: string, orderedPositionIds: string[]) => void;
  onImported?: () => void | Promise<void>;
};

const PositionManager = ({
  positions,
  teams,
  data,
  canEditTeam,
  onSaved,
  onArchived,
  onRemoved,
  onReordered,
  onImported,
}: PositionManagerProps) => {
  const context = useContext(GlobalInfoContext);
  const { showToast } = useToast();
  const churchId = context?.churchId || "";
  const defaultMicrophoneLabelId = useId();
  const sensors = useSensors();
  const activeTeams = useMemo(() => teams.filter(isActive), [teams]);
  const editableTeams = useMemo(
    () => activeTeams.filter((team) => canEditTeam(team.teamId)),
    [activeTeams, canEditTeam],
  );
  const [selectedTeamId, setSelectedTeamId] = useState("");
  const [createBaselineTeamId, setCreateBaselineTeamId] = useState("");
  const [editing, setEditing] = useState<TeamPosition | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [deleting, setDeleting] = useState<TeamPosition | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [draft, setDraft] = useState<PositionDraft>({
    teamId: "",
    name: "",
    description: "",
    icon: "",
    qualificationAreaId: "",
    defaultMicrophoneId: "",
    defaultIemId: "",
  });
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const editorSessionRef = useRef(0);
  const saveDraftSnapshotsRef = useRef(new Map<string, PositionDraft>());
  const [microphones, setMicrophones] = useState<ServicePlanMicrophone[]>([]);
  const [iems, setIems] = useState<ServiceEquipment[]>([]);
  // Positions with a save currently in flight, keyed by positionId (or
  // CREATE_SAVING_KEY for a new position). Tracking per-editor keeps the Save
  // spinner on the position actually saving and lets editing continue
  // back-to-back while a background save resolves.
  const [savingIds, setSavingIds] = useState<Set<string>>(() => new Set());
  const [listQuery, setListQuery] = useState("");
  const [listFilters, setListFilters] = useState<EntityListFilterState>({
    teamIds: [],
    includeArchived: false,
  });
  const [showFilters, setShowFilters] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const { returnTo, finishEditing } = useTeamsReturnNavigation();
  const { requestDiscardAction } = useTeamsNavigationGuard();
  const pendingEditPositionIdRef = useRef<string | null>(null);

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
  const creationTeamId = editing
    ? editing.teamId
    : editableTeams.some((team) => team.teamId === draft.teamId)
      ? draft.teamId
      : "";
  const positionTeamId = editing?.teamId || creationTeamId;
  const canEditCurrent = editing
    ? canEditTeam(editing.teamId)
    : Boolean(creationTeamId && canEditTeam(creationTeamId));
  const positionTeamUsesMicrophones = Boolean(
    activeTeams.find((team) => team.teamId === positionTeamId)
      ?.usesMicrophoneAssignments,
  );
  const positionTeamUsesIems = Boolean(activeTeams.find((team) => team.teamId === positionTeamId)?.usesIemAssignments);
  const selectedDefaultMicrophone = microphones.find(
    (microphone) => microphone.id === draft.defaultMicrophoneId,
  );
  const selectedDefaultIem = iems.find((iem) => iem.id === draft.defaultIemId);
  const storedMicrophoneOption = draft.defaultMicrophoneId && !selectedDefaultMicrophone
    ? [{ value: draft.defaultMicrophoneId, textValue: "Saved microphone", label: "Saved microphone" }]
    : [];
  const storedIemOption = draft.defaultIemId && !selectedDefaultIem
    ? [{ value: draft.defaultIemId, textValue: "Saved IEM", label: "Saved IEM" }]
    : [];
  const teamQualificationAreaOptions = useMemo(
    () =>
    data.qualificationAreas
        .filter((area) => area.teamId === positionTeamId && isActive(area))
        .map((area) => ({
          label: <span className="inline-flex items-center gap-2"><EntityIconBadge icon={area.icon || "Award"} className="size-5 shrink-0" iconClassName="size-3" /><span>{area.name}</span></span>,
          value: area.areaId,
        })),
    [data.qualificationAreas, positionTeamId],
  );

  const teamPositions = positions.filter((position) =>
    (listFilters.teamIds.length === 0 || listFilters.teamIds.includes(position.teamId)) &&
    (listFilters.includeArchived || isActive(position)),
  );
  const filteredTeamPositions = useMemo(
    () =>
      teamPositions.filter((position) => positionMatchesListQuery(position, listQuery)),
    [teamPositions, listQuery],
  );

  // Reordering acts on the full team list, so disable it while a search filter
  // is narrowing what's shown.
  const reorderTeamId = listFilters.teamIds.length === 1
    ? listFilters.teamIds[0]
    : "";
  const canReorder =
    Boolean(reorderTeamId && canEditTeam(reorderTeamId)) &&
    !listQuery.trim() &&
    teamPositions.length > 1;

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!reorderTeamId || !canEditTeam(reorderTeamId)) return;
      if (!over || active.id === over.id) return;
      const ids = teamPositions.map((position) => position.positionId);
      const oldIndex = ids.indexOf(String(active.id));
      const newIndex = ids.indexOf(String(over.id));
      if (oldIndex === -1 || newIndex === -1) return;
      onReordered(reorderTeamId, arrayMove(ids, oldIndex, newIndex));
    },
    [canEditTeam, onReordered, reorderTeamId, teamPositions],
  );

  const reset = () => {
    editorSessionRef.current += 1;
    setEditing(null);
    setShowCreate(false);
    setDraft({
      teamId: "",
      name: "",
      description: "",
      icon: "",
      qualificationAreaId: "",
      defaultMicrophoneId: "",
      defaultIemId: "",
    });
    setCreateBaselineTeamId("");
  };

  useEffect(() => {
    if (!churchId) {
      setMicrophones([]);
      return undefined;
    }
    let cancelled = false;
    getServicePlanMicrophones(churchId)
      .then((result) => {
        if (!cancelled) setMicrophones(result.microphones);
      })
      .catch(() => {
        if (!cancelled) setMicrophones([]);
      });
    return () => {
      cancelled = true;
    };
  }, [churchId]);
  useEffect(() => {
    if (!churchId) return undefined;
    let cancelled = false;
    Promise.resolve().then(() => getServiceEquipment(churchId)).then((result) => {
      if (!cancelled) setIems(result.equipment.filter((item) => item.category === "iem"));
    }).catch(() => { if (!cancelled) setIems([]); });
    return () => { cancelled = true; };
  }, [churchId]);

  const cancelEditing = () => {
    requestDiscardAction(reset);
  };

  const returnToOrigin = () => {
    requestDiscardAction(() => finishEditing(reset));
  };

  const confirmDelete = async () => {
    if (!deleting || !canEditTeam(deleting.teamId)) return;
    const position = deleting;
    if (position.positionId.startsWith("local-")) {
      onRemoved(position.positionId);
      setDeleting(null);
      return;
    }
    setDeleteBusy(true);
    onRemoved(position.positionId);
    try {
      await deleteTeamPosition(churchId, position.positionId);
      setDeleting(null);
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not delete this position.");
      onSaved(position);
    } finally {
      setDeleteBusy(false);
    }
  };

  const submit = async () => {
    const positionTeamId = editing?.teamId || creationTeamId;
    if (!positionTeamId) {
      showToast("Create a team first, then add its positions.", "neutral");
      return;
    }
    if (!canEditTeam(positionTeamId)) return;
    const wasEditing = editing;
    const savingKey = wasEditing?.positionId ?? CREATE_SAVING_KEY;
    // Ignore a repeat submit for the same editor while its save is pending —
    // this prevents a fast double-click on "Create" from making duplicates.
    if (savingIds.has(savingKey)) return;
    const editorSession = editorSessionRef.current;
    const submittedDraft = draft;
    saveDraftSnapshotsRef.current.set(savingKey, submittedDraft);
    setSavingIds((prev) => new Set(prev).add(savingKey));
    const localPositionId = wasEditing?.positionId || `local-position-${generateRandomId()}`;
    const payload = {
      name: draft.name.trim(),
      description: draft.description || "",
      icon: draft.icon || "",
      qualificationAreaId: draft.qualificationAreaId || undefined,
      ...(draft.defaultMicrophoneId
        ? { defaultMicrophoneId: draft.defaultMicrophoneId }
        : {}),
      ...(draft.defaultIemId ? { defaultIemId: draft.defaultIemId } : {}),
      teamId: positionTeamId,
    };
    const optimisticPosition: TeamPosition = {
      churchId,
      positionId: localPositionId,
      teamId: positionTeamId,
      name: payload.name,
      description: payload.description,
      icon: payload.icon,
      qualificationAreaId: payload.qualificationAreaId,
      defaultMicrophoneId: payload.defaultMicrophoneId || null,
      defaultIemId: payload.defaultIemId || null,
      archivedAt: wasEditing?.archivedAt || null,
    };
    const savedRecord = wasEditing
      ? { ...wasEditing, ...optimisticPosition }
      : optimisticPosition;
    onSaved(savedRecord);
    try {
      const response = wasEditing
        ? await updateTeamPosition(churchId, wasEditing.positionId, payload)
        : await createTeamPosition(churchId, payload);
      onSaved(response.position, wasEditing ? undefined : localPositionId);
      const hiddenByCurrentFilters = (
        listFilters.teamIds.length > 0 && !listFilters.teamIds.includes(positionTeamId)
      ) || !positionMatchesListQuery(response.position, listQuery);
      if (!wasEditing && hiddenByCurrentFilters) {
        showToast("Position created, but hidden by the current filters.", "neutral");
      }
      if (editorSessionRef.current === editorSession) {
        if (wasEditing) {
          setEditing((current) =>
            current?.positionId === wasEditing.positionId ? response.position : current,
          );
        } else {
          setEditing((current) => (current === null ? response.position : current));
        }
        if (JSON.stringify(draftRef.current) === JSON.stringify(submittedDraft)) {
          const savedDraft: PositionDraft = {
            teamId: response.position.teamId,
            name: response.position.name,
            description: response.position.description || "",
            icon: response.position.icon || "",
            qualificationAreaId: response.position.qualificationAreaId || "",
            defaultMicrophoneId: response.position.defaultMicrophoneId || "",
            defaultIemId: response.position.defaultIemId || "",
          };
          draftRef.current = savedDraft;
          setDraft(savedDraft);
        }
      }
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not save this position.");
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
  // position currently open, so a background save elsewhere never spins or
  // disables this button.
  const currentEditorKey = editing ? editing.positionId : CREATE_SAVING_KEY;
  const isSavingCurrent = savingIds.has(currentEditorKey);
  const draftDiffersFromSaved = !showCreate
    ? false
    : editing
    ? JSON.stringify(draft) !==
    JSON.stringify({
      teamId: editing.teamId,
      name: editing.name,
      description: editing.description || "",
      icon: editing.icon || "",
      qualificationAreaId: editing.qualificationAreaId || "",
      defaultMicrophoneId: editing.defaultMicrophoneId || "",
      defaultIemId: editing.defaultIemId || "",
    })
    : JSON.stringify(draft) !==
    JSON.stringify({
      teamId: createBaselineTeamId,
      name: "",
      description: "",
      icon: "",
      qualificationAreaId: "",
      defaultMicrophoneId: "",
      defaultIemId: "",
    });
  const pendingSaveDraft = saveDraftSnapshotsRef.current.get(currentEditorKey);
  const hasPendingChanges = draftDiffersFromSaved && !(
    isSavingCurrent &&
    pendingSaveDraft &&
    JSON.stringify(draft) === JSON.stringify(pendingSaveDraft)
  );
  useTeamsUnsavedChanges(hasPendingChanges);

  const openPositionEditor = useCallback((position: TeamPosition) => {
    if (!canEditTeam(position.teamId)) return;
    editorSessionRef.current += 1;
    setShowFilters(false);
    setEditing(position);
    setShowCreate(true);
    setDraft({
      teamId: position.teamId,
      name: position.name,
      description: position.description || "",
      icon: position.icon || "",
      qualificationAreaId: position.qualificationAreaId || "",
      defaultMicrophoneId: position.defaultMicrophoneId || "",
      defaultIemId: position.defaultIemId || "",
    });
  }, [canEditTeam]);

  const selectPosition = useCallback((position: TeamPosition) => {
    if (!canEditTeam(position.teamId)) return;
    if (editing?.positionId === position.positionId) return;
    requestDiscardAction(() => openPositionEditor(position));
  }, [canEditTeam, editing?.positionId, openPositionEditor, requestDiscardAction]);

  useEffect(() => {
    const editPositionId = searchParams.get(TEAMS_POSITION_EDIT_SEARCH_PARAM)?.trim();
    if (!editPositionId) return;
    pendingEditPositionIdRef.current = editPositionId;
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete(TEAMS_POSITION_EDIT_SEARCH_PARAM);
    setSearchParams(nextParams, { replace: true, state: location.state });
  }, [location.state, searchParams, setSearchParams]);

  useEffect(() => {
    const editPositionId = pendingEditPositionIdRef.current;
    if (!editPositionId) return;
    const position = positions.find((item) => item.positionId === editPositionId);
    if (!position) return;
    pendingEditPositionIdRef.current = null;
    if (!canEditTeam(position.teamId)) return;
    openPositionEditor(position);
  }, [canEditTeam, openPositionEditor, positions]);

  const positionRowProps = (position: TeamPosition) => ({
    title: position.name,
    subtitleLabel: teams.find((team) => team.teamId === position.teamId)?.name,
    subtitle: position.description || undefined,
    icon: position.icon,
    archived: Boolean(position.archivedAt),
    compact: true,
    canEdit: canEditTeam(position.teamId),
    onTitleClick: () => selectPosition(position),
  });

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
            setDraft({
              teamId: defaultCreationTeamId,
              name: "",
              description: "",
              icon: "",
              qualificationAreaId: "",
              defaultMicrophoneId: "",
              defaultIemId: "",
            });
            setCreateBaselineTeamId(defaultCreationTeamId);
            setShowCreate(true);
          });
        }}
        canEdit={Boolean(editableTeams.length)}
        keepCreateActionVisible
        title={editing ? "Edit position" : "Create position"}
        sectionTitle="Positions"
        description="Define roles and position requirements."
        createLabel="Create position"
        listHeaderActions={<PortableDataActions type="positions" onImported={onImported} />}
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
              <EntityListFilterToolbar
                entityLabel="Positions"
                query={listQuery}
                onQueryChange={setListQuery}
                filters={listFilters}
                onFiltersChange={setListFilters}
                filtersOpen={showFilters}
                onFiltersOpenChange={setShowFilters}
              />
            </div>
          )
        }
        asideOpen={showFilters}
        asideTitle="Filter positions"
        asideHeaderActions={
          <Button variant="tertiary" onClick={() => setShowFilters(false)}>Close</Button>
        }
        aside={<EntityListFilterPanel entityLabel="positions" filters={listFilters} onFiltersChange={setListFilters} teamOptions={activeTeams.map((team) => ({ id: team.teamId, label: team.name }))} />}
        asideFooter={<EntityListFilterFooter filters={listFilters} onClear={() => setListFilters({ teamIds: [], includeArchived: false })} onClose={() => setShowFilters(false)} />}
        list={
          <>
            {activeTeams.length === 0 ? (
              <TeamsSectionReturnPrompt
                message="Create a team first — positions belong to a team."
                originSection={TEAMS_SECTION_PATHS.positions}
              />
            ) : (
              <>
                {teamPositions.length === 0 ? (
                  <p className="text-sm text-gray-300">No positions match the current filters.</p>
                ) : null}
                {editableTeams.length === 0 ? (
                  <p className="text-sm text-gray-300">You don&apos;t have permission to add positions to any active team.</p>
                ) : null}
                {teamPositions.length > 0 && filteredTeamPositions.length === 0 ? (
                  <p className="text-sm text-gray-300">No matches.</p>
                ) : null}
                {canReorder ? (
                  <DndContext
                    sensors={sensors}
                    collisionDetection={closestCenter}
                    onDragEnd={handleDragEnd}
                  >
                    <SortableContext
                      items={teamPositions.map((position) => position.positionId)}
                      strategy={verticalListSortingStrategy}
                    >
                      {filteredTeamPositions.map((position) => (
                        <SortablePositionRow
                          key={position.positionId}
                          id={position.positionId}
                          {...positionRowProps(position)}
                        />
                      ))}
                    </SortableContext>
                  </DndContext>
                ) : (
                  filteredTeamPositions.map((position) => (
                    <EntityRow
                      key={position.positionId}
                      {...positionRowProps(position)}
                    />
                  ))
                )}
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
                  archiveLabel="Archive position"
                  deleteLabel="Delete position"
                  menuLabel="Position actions"
                  onArchive={
                    editing.archivedAt
                      ? undefined
                      : async () => {
                        const archivedPosition = {
                          ...editing,
                          archivedAt: new Date().toISOString(),
                        };
                        onSaved(archivedPosition);
                        try {
                          if (!canEditTeam(editing.teamId)) return;
                          await archiveTeamPosition(churchId, editing.positionId);
                          finishEditing(reset);
                        } catch (error) {
                          showApiErrorToast(showToast, error, "Could not archive this position.");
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
            entityLabel="position"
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
          onChange={(teamId) => setDraft((current) => ({
            ...current,
            teamId,
            qualificationAreaId: "",
            defaultMicrophoneId: "",
            defaultIemId: "",
          }))}
        />
        <Input label="Name" value={draft.name} onChange={(name) => setDraft((d) => ({ ...d, name: String(name) }))} />
        <EntityIconPicker context="position" value={draft.icon || ""} onChange={(icon) => setDraft((d) => ({ ...d, icon }))} />
        <TextArea label="Description" value={draft.description || ""} textareaClassName="min-h-24" onChange={(description) => setDraft((d) => ({ ...d, description }))} />
        {positionTeamUsesMicrophones ? (
          <div>
            <p
              id={defaultMicrophoneLabelId}
              className="p-1 text-sm font-semibold"
            >
              Default microphone:
            </p>
            <Select
              value={draft.defaultMicrophoneId || ""}
              onChange={(value) => setDraft((current) => ({ ...current, defaultMicrophoneId: value }))}
              aria-labelledby={defaultMicrophoneLabelId} placeholder="No default microphone" selectClassName="w-full justify-between"
              selectedValueLabel={selectedDefaultMicrophone ? <span className="inline-flex min-w-0 items-center gap-2"><ServicePlanMicrophoneIcon microphone={selectedDefaultMicrophone} color={selectedDefaultMicrophone.color} className="size-4 shrink-0" /><span className="truncate">{selectedDefaultMicrophone.name}</span></span> : draft.defaultMicrophoneId ? "Saved microphone" : "No default microphone"}
              options={[{ value: "", label: "No default microphone" }, ...storedMicrophoneOption, ...microphones.map((microphone) => ({ value: microphone.id, textValue: microphone.name, label: <span className="inline-flex min-w-0 items-center gap-2"><ServicePlanMicrophoneIcon microphone={microphone} color={microphone.color} className="size-4 shrink-0" /><span className="truncate">{microphone.name}</span></span> }))]}
            />
            <p className="mt-1 text-xs text-gray-400">
              Applied to this position&apos;s slots when a new schedule is created.
              You can change any date&apos;s microphone in the schedule.
            </p>
          </div>
        ) : null}
        {positionTeamUsesIems ? (
          <div>
            <p className="p-1 text-sm font-semibold">Default IEM:</p>
            <Select
              value={draft.defaultIemId || ""}
              onChange={(value) => setDraft((current) => ({ ...current, defaultIemId: value }))}
              aria-label="Default IEM" placeholder="No default IEM" selectClassName="w-full justify-between"
              selectedValueLabel={selectedDefaultIem ? <span className="inline-flex min-w-0 items-center gap-2"><ServiceEquipmentIcon equipment={selectedDefaultIem} color={selectedDefaultIem.color} className="size-4 shrink-0" /><span className="truncate">{selectedDefaultIem.name}</span></span> : draft.defaultIemId ? "Saved IEM" : "No default IEM"}
              options={[{ value: "", label: "No default IEM" }, ...storedIemOption, ...iems.map((iem) => ({ value: iem.id, textValue: iem.name, label: <span className="inline-flex min-w-0 items-center gap-2"><ServiceEquipmentIcon equipment={iem} color={iem.color} className="size-4 shrink-0" /><span className="truncate">{iem.name}</span><span className="ml-auto text-xs text-gray-400">{getServiceEquipmentSubtypeLabel(iem.subtype)}</span></span> }))]}
            />
            <p className="mt-1 text-xs text-gray-400">Applied to this position&apos;s slots when a new schedule is created.</p>
          </div>
        ) : null}
        <div>
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div className="min-w-0 flex-1">
              <Select
                label="Qualification area (optional)"
                value={draft.qualificationAreaId || NO_QUALIFICATION_AREA_VALUE}
                onChange={(value) =>
                  setDraft((d) => ({
                    ...d,
                    qualificationAreaId: value === NO_QUALIFICATION_AREA_VALUE ? "" : value,
                  }))
                }
                options={[
                  { label: "None", value: NO_QUALIFICATION_AREA_VALUE },
                  ...teamQualificationAreaOptions,
                ]}
              />
            </div>
            {positionTeamId ? (
              <TeamsCrossSectionLink
                to={buildTeamsQualificationsPath(positionTeamId)}
                returnTo={
                  editing
                    ? {
                      label: "Back to position",
                      pathname: buildTeamsPositionEditPath(
                        editing.positionId,
                        editing.teamId,
                      ),
                    }
                    : {
                      label: "Back to positions",
                      pathname: buildTeamsPositionsPath(positionTeamId),
                    }
                }
                className="mb-1 shrink-0"
              >
                Edit qualifications
              </TeamsCrossSectionLink>
            ) : null}
          </div>
          <p className="mt-1 text-xs text-gray-400">
            When this position needs more than one person per service, auto-fill uses this
            area&apos;s levels to avoid pairing two lowest-level people together.
          </p>
          {teamQualificationAreaOptions.length === 0 && positionTeamId ? (
            <p className="mt-1 text-xs text-amber-200/90">
              No qualification areas on this team yet. Use Edit qualifications to add one.
            </p>
          ) : null}
        </div>
      </CreatePanel>
      <DeleteModal
        isOpen={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        onConfirm={() => void confirmDelete()}
        itemName={deleting?.name}
        isConfirming={deleteBusy}
        message="Permanently delete the position"
        impacts={deleting ? describeDeletionImpacts("position", deleting.positionId, data) : undefined}
        warningMessage="This cannot be undone. Archive instead if you only want to hide it."
      />
    </>
  );
};

export default PositionManager;
