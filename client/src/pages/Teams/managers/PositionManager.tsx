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
import Modal from "../../../components/Modal/Modal";
import { GlobalInfoContext } from "../../../context/globalInfo";
import { useToast } from "../../../context/toastContext";
import {
  archiveTeamPosition,
  archiveTeamCategory,
  assignTeamPositionCategory,
  createTeamCategory,
  createTeamPosition,
  deleteTeamCategory,
  deleteTeamPosition,
  getServicePlanMicrophones,
  getServiceEquipment,
  updateTeamPosition,
  renameTeamCategory,
  reorderTeamCategories,
  reviewTeamCategory,
} from "../../../api/auth";
import type { TeamCategory, TeamLeadershipDirectoryAssignment, TeamRecord, TeamPosition } from "../../../api/authTypes";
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
import { countLeadershipAssignmentsForScopes, leadershipResourceChangeWarning } from "../teamLeadershipWarnings";

type PositionDraft = {
  name: string;
  description: string;
  icon: PositionIcon | "";
  qualificationAreaId: string;
  defaultMicrophoneId: string;
  defaultIemId: string;
};

type PositionActionTarget = {
  churchId: string;
  position: TeamPosition;
};

type CategoryActionTarget = {
  churchId: string;
  category: TeamCategory;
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
  leadershipAssignments?: TeamLeadershipDirectoryAssignment[] | null;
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
  leadershipAssignments,
  onSaved,
  onArchived,
  onRemoved,
  onReordered,
  onImported,
}: PositionManagerProps) => {
  const context = useContext(GlobalInfoContext);
  const { showToast } = useToast();
  const churchId = context?.churchId || "";
  const activeChurchIdRef = useRef(churchId);
  activeChurchIdRef.current = churchId;
  const defaultMicrophoneLabelId = useId();
  const sensors = useSensors();
  const activeTeams = useMemo(() => teams.filter(isActive), [teams]);
  const editableTeams = useMemo(
    () => activeTeams.filter((team) => canEditTeam(team.teamId)),
    [activeTeams, canEditTeam],
  );
  const [selectedTeamId, setSelectedTeamId] = useState("");
  const [editing, setEditing] = useState<TeamPosition | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [deleting, setDeleting] = useState<PositionActionTarget | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [archivePositionTarget, setArchivePositionTarget] = useState<PositionActionTarget | null>(null);
  const [archivePositionBusy, setArchivePositionBusy] = useState(false);
  const [archiveCategoryTarget, setArchiveCategoryTarget] = useState<CategoryActionTarget | null>(null);
  const [draft, setDraft] = useState<PositionDraft>({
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
  const [showCategoryManager, setShowCategoryManager] = useState(false);
  const [categoryTeamSelection, setCategoryTeamSelection] = useState("");
  const [newCategoryName, setNewCategoryName] = useState("");
  const [editingCategoryId, setEditingCategoryId] = useState("");
  const [editingCategoryName, setEditingCategoryName] = useState("");
  const [confirmDeleteCategoryId, setConfirmDeleteCategoryId] = useState("");
  const [categoryActionBusy, setCategoryActionBusy] = useState("");
  const [positionCategoryBusy, setPositionCategoryBusy] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const { returnTo, finishEditing } = useTeamsReturnNavigation();
  const { requestDiscardAction } = useTeamsNavigationGuard();
  const pendingEditPositionIdRef = useRef<string | null>(null);

  useEffect(() => {
    setEditing(null);
    setDeleting(null);
    setDeleteBusy(false);
    setArchivePositionTarget(null);
    setArchivePositionBusy(false);
    setArchiveCategoryTarget(null);
    setCategoryActionBusy("");
    setConfirmDeleteCategoryId("");
    setShowCategoryManager(false);
  }, [churchId]);

  const positionLeadershipCount = (positionId: string) => countLeadershipAssignmentsForScopes(
    leadershipAssignments,
    [{ type: "position", id: positionId }],
  );
  const categoryLeadershipCount = (category: TeamCategory) => countLeadershipAssignmentsForScopes(
    leadershipAssignments,
    [
      { type: "category", id: category.categoryId },
      ...positions
        .filter((position) => position.teamId === category.teamId && position.categoryId === category.categoryId)
        .map((position) => ({ type: "position" as const, id: position.positionId })),
    ],
  );

  const applyTeamId = useCallback((nextTeamId: string) => {
    setSelectedTeamId(nextTeamId);
  }, []);

  useTeamsTeamSearchParam(
    activeTeams.map((team) => team.teamId),
    applyTeamId,
  );

  // Default the selected team to the first active team once teams load.
  const teamId = selectedTeamId || activeTeams[0]?.teamId || "";
  const creationTeamId = canEditTeam(teamId)
    ? teamId
    : editableTeams[0]?.teamId || "";
  const positionTeamId = editing?.teamId || creationTeamId;
  const categoryTeamId = editableTeams.some((team) => team.teamId === categoryTeamSelection)
    ? categoryTeamSelection
    : creationTeamId;
  const teamCategories = (data.teamCategories || [])
    .filter((category) => category.teamId === positionTeamId)
    .sort((left, right) =>
      (left.status === "archived" ? 1 : 0) - (right.status === "archived" ? 1 : 0) ||
      left.order - right.order,
    );
  const managedCategories = (data.teamCategories || [])
    .filter((category) => category.teamId === categoryTeamId)
    .sort((left, right) =>
      (left.status === "archived" ? 1 : 0) - (right.status === "archived" ? 1 : 0) ||
      left.order - right.order,
    );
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
      name: "",
      description: "",
      icon: "",
      qualificationAreaId: "",
      defaultMicrophoneId: "",
      defaultIemId: "",
    });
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
    if (!deleting || !canEditTeam(deleting.position.teamId)) return;
    const ownerChurchId = deleting.churchId;
    const position = deleting.position;
    if (ownerChurchId !== churchId) {
      setDeleting(null);
      return;
    }
    if (position.positionId.startsWith("local-")) {
      onRemoved(position.positionId);
      setDeleting(null);
      return;
    }
    setDeleteBusy(true);
    onRemoved(position.positionId);
    try {
      await deleteTeamPosition(ownerChurchId, position.positionId);
      if (activeChurchIdRef.current !== ownerChurchId) return;
      setDeleting(null);
    } catch (error) {
      if (activeChurchIdRef.current !== ownerChurchId) return;
      showApiErrorToast(showToast, error, "Could not delete this position.");
      onSaved(position);
    } finally {
      if (activeChurchIdRef.current === ownerChurchId) setDeleteBusy(false);
    }
  };

  const confirmArchivePosition = async () => {
    if (!archivePositionTarget || !canEditTeam(archivePositionTarget.position.teamId) || archivePositionBusy) return;
    const { churchId: ownerChurchId, position } = archivePositionTarget;
    if (ownerChurchId !== churchId) {
      setArchivePositionTarget(null);
      return;
    }
    setArchivePositionBusy(true);
    const archivedPosition = { ...position, archivedAt: new Date().toISOString() };
    onSaved(archivedPosition);
    try {
      await archiveTeamPosition(ownerChurchId, position.positionId);
      if (activeChurchIdRef.current !== ownerChurchId) return;
      setArchivePositionTarget(null);
      finishEditing(reset);
    } catch (error) {
      if (activeChurchIdRef.current !== ownerChurchId) return;
      showApiErrorToast(showToast, error, "Could not archive this position.");
      onSaved(position);
    } finally {
      if (activeChurchIdRef.current === ownerChurchId) setArchivePositionBusy(false);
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
  const draftDiffersFromSaved = editing
    ? JSON.stringify(draft) !==
    JSON.stringify({
      name: editing.name,
      description: editing.description || "",
      icon: editing.icon || "",
      qualificationAreaId: editing.qualificationAreaId || "",
      defaultMicrophoneId: editing.defaultMicrophoneId || "",
      defaultIemId: editing.defaultIemId || "",
    })
    : JSON.stringify(draft) !==
    JSON.stringify({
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
  const categoryDraftPending = Boolean(
    (showCategoryManager && newCategoryName.trim()) || editingCategoryId,
  );
  useTeamsUnsavedChanges(hasPendingChanges || categoryDraftPending || Boolean(categoryActionBusy) || positionCategoryBusy);

  const openPositionEditor = useCallback((position: TeamPosition) => {
    if (!canEditTeam(position.teamId)) return;
    editorSessionRef.current += 1;
    setShowFilters(false);
    setEditing(position);
    setSelectedTeamId(position.teamId);
    setShowCreate(true);
    setDraft({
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

  const saveCategoryName = async () => {
    if (!categoryTeamId || !canEditTeam(categoryTeamId) || !newCategoryName.trim() || categoryActionBusy) return;
    setCategoryActionBusy("create");
    try {
      await createTeamCategory(churchId, { teamId: categoryTeamId, name: newCategoryName.trim() });
      setNewCategoryName("");
      await onArchived();
      showToast("Category created.", "success");
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not create this category.");
    } finally {
      setCategoryActionBusy("");
    }
  };

  const saveCategoryRename = async (category: TeamCategory) => {
    if (!editingCategoryName.trim() || categoryActionBusy || !canEditTeam(category.teamId)) return;
    setCategoryActionBusy(`rename:${category.categoryId}`);
    try {
      await renameTeamCategory(churchId, category.categoryId, {
        name: editingCategoryName.trim(),
        expectedRevision: category.revision,
      });
      setEditingCategoryId("");
      setEditingCategoryName("");
      await onArchived();
      showToast("Category renamed.", "success");
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not rename this category.");
    } finally {
      setCategoryActionBusy("");
    }
  };

  const markCategoryReviewed = async (category: TeamCategory) => {
    if (categoryActionBusy || !category.reviewRequired || !canEditTeam(category.teamId)) return;
    setCategoryActionBusy(`review:${category.categoryId}`);
    try {
      await reviewTeamCategory(churchId, category.categoryId, category.revision);
      await onArchived();
      showToast("Category marked as reviewed.", "success");
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not update this category.");
    } finally {
      setCategoryActionBusy("");
    }
  };

  const moveCategory = async (category: TeamCategory, offset: -1 | 1) => {
    if (category.status !== "active" || categoryActionBusy || !canEditTeam(category.teamId)) return;
    const active = managedCategories.filter((item) => item.status === "active");
    const index = active.findIndex((item) => item.categoryId === category.categoryId);
    const nextIndex = index + offset;
    if (index < 0 || nextIndex < 0 || nextIndex >= active.length) return;
    const ordered = [...active];
    [ordered[index], ordered[nextIndex]] = [ordered[nextIndex], ordered[index]];
    setCategoryActionBusy("reorder");
    try {
      await reorderTeamCategories(churchId, {
        teamId: category.teamId,
        categoryIds: ordered.map((item) => item.categoryId),
        expectedRevisions: Object.fromEntries(active.map((item) => [item.categoryId, item.revision])),
      });
      await onArchived();
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not reorder categories.");
    } finally {
      setCategoryActionBusy("");
    }
  };

  const archiveCategory = (category: TeamCategory) => {
    if (categoryActionBusy || !canEditTeam(category.teamId)) return;
    setArchiveCategoryTarget({ churchId, category });
  };

  const confirmArchiveCategory = async () => {
    if (!archiveCategoryTarget || categoryActionBusy || !canEditTeam(archiveCategoryTarget.category.teamId)) return;
    const { churchId: ownerChurchId, category } = archiveCategoryTarget;
    if (ownerChurchId !== churchId) {
      setArchiveCategoryTarget(null);
      return;
    }
    setCategoryActionBusy(`archive:${category.categoryId}`);
    try {
      await archiveTeamCategory(ownerChurchId, category.categoryId, category.revision);
      if (activeChurchIdRef.current !== ownerChurchId) return;
      setArchiveCategoryTarget(null);
      await onArchived();
      if (activeChurchIdRef.current !== ownerChurchId) return;
      showToast("Category archived.", "success");
    } catch (error) {
      if (activeChurchIdRef.current !== ownerChurchId) return;
      showApiErrorToast(showToast, error, "Move or unassign its active positions before archiving.");
    } finally {
      if (activeChurchIdRef.current === ownerChurchId) setCategoryActionBusy("");
    }
  };

  const removeCategory = async (category: TeamCategory) => {
    if (categoryActionBusy || !canEditTeam(category.teamId)) return;
    if (confirmDeleteCategoryId !== category.categoryId) {
      setConfirmDeleteCategoryId(category.categoryId);
      return;
    }
    const ownerChurchId = churchId;
    setCategoryActionBusy(`delete:${category.categoryId}`);
    try {
      await deleteTeamCategory(ownerChurchId, category.categoryId, category.revision);
      if (activeChurchIdRef.current !== ownerChurchId) return;
      setConfirmDeleteCategoryId("");
      await onArchived();
      if (activeChurchIdRef.current !== ownerChurchId) return;
      showToast("Category removed.", "success");
    } catch (error) {
      if (activeChurchIdRef.current !== ownerChurchId) return;
      showApiErrorToast(showToast, error, "This category is still referenced by a position.");
    } finally {
      if (activeChurchIdRef.current === ownerChurchId) setCategoryActionBusy("");
    }
  };

  const changePositionCategory = async (categoryId: string) => {
    if (!editing || editing.positionId.startsWith("local-") || positionCategoryBusy) return;
    const nextCategoryId = categoryId || null;
    const currentCategoryId = editing.categoryId || null;
    if (nextCategoryId === currentCategoryId) return;
    setPositionCategoryBusy(true);
    try {
      const response = await assignTeamPositionCategory(churchId, editing.positionId, {
        categoryId: nextCategoryId,
        expectedCategoryId: currentCategoryId,
      });
      onSaved(response.position);
      setEditing(response.position);
      showToast("Position category updated.", "success");
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not update this position's category.");
    } finally {
      setPositionCategoryBusy(false);
    }
  };

  const activePositionCount = (categoryId: string) => positions.filter((position) =>
    position.teamId === categoryTeamId && position.categoryId === categoryId && isActive(position),
  ).length;
  const allPositionReferenceCount = (categoryId: string) => positions.filter((position) =>
    position.teamId === categoryTeamId && position.categoryId === categoryId,
  ).length;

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
          if (!creationTeamId) return;
          requestDiscardAction(() => {
            setShowFilters(false);
            setSelectedTeamId(creationTeamId);
            reset();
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
              {editableTeams.length ? (
                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant="tertiary"
                    aria-expanded={showCategoryManager}
                    onClick={() => {
                      if (showCategoryManager) {
                        requestDiscardAction(() => {
                          setShowCategoryManager(false);
                          setNewCategoryName("");
                          setEditingCategoryId("");
                          setEditingCategoryName("");
                        });
                      } else {
                        setCategoryTeamSelection(creationTeamId);
                        setShowCategoryManager(true);
                      }
                    }}
                  >
                    {showCategoryManager ? "Close categories" : "Manage categories"}
                  </Button>
                </div>
              ) : null}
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
                {showCategoryManager && categoryTeamId ? (
                  <section aria-label="Position categories" className="mb-5 space-y-3 rounded-md border border-gray-700 p-3">
                    <div>
                      <h3 className="font-semibold text-white">Position categories</h3>
                      <p className="mt-1 text-sm text-gray-300">Categories organize positions within one team.</p>
                    </div>
                    <Select
                      label="Team"
                      value={categoryTeamId}
                      onChange={setCategoryTeamSelection}
                      options={editableTeams.map((team) => ({ value: team.teamId, label: team.name }))}
                      disabled={Boolean(categoryActionBusy)}
                    />
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                      <div className="min-w-0 flex-1">
                        <Input
                          label="New category"
                          value={newCategoryName}
                          onChange={(value) => setNewCategoryName(String(value))}
                          disabled={Boolean(categoryActionBusy)}
                        />
                      </div>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => void saveCategoryName()}
                        disabled={!newCategoryName.trim() || Boolean(categoryActionBusy)}
                        isLoading={categoryActionBusy === "create"}
                      >
                        Add category
                      </Button>
                    </div>
                    {managedCategories.length ? (
                      <ol className="space-y-2">
                        {managedCategories.map((category, index) => {
                          const activeReferences = activePositionCount(category.categoryId);
                          const allReferences = allPositionReferenceCount(category.categoryId);
                          const activeCount = managedCategories.filter((item) => item.status === "active").length;
                          const isRenaming = editingCategoryId === category.categoryId;
                          const busy = Boolean(categoryActionBusy);
                          return (
                            <li key={category.categoryId} className="flex flex-col gap-2 border-t border-gray-700 pt-2 sm:flex-row sm:items-center sm:justify-between">
                              <div className="min-w-0 flex-1">
                                {isRenaming ? (
                                  <div className="flex flex-wrap items-end gap-2">
                                    <div className="min-w-0 flex-1">
                                      <Input label="Category name" value={editingCategoryName} onChange={(value) => setEditingCategoryName(String(value))} disabled={busy} />
                                    </div>
                                    <Button type="button" variant="secondary" onClick={() => void saveCategoryRename(category)} disabled={!editingCategoryName.trim() || busy} isLoading={categoryActionBusy === `rename:${category.categoryId}`}>Save</Button>
                                    <Button type="button" variant="tertiary" onClick={() => { setEditingCategoryId(""); setEditingCategoryName(""); }} disabled={busy}>Cancel</Button>
                                  </div>
                                ) : (
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                    <span className="font-medium text-white">{category.name}</span>
                                    <span className="text-xs text-gray-400">
                                      {category.status === "archived" ? "Archived" : `${activeReferences} active ${activeReferences === 1 ? "position" : "positions"}`}
                                    </span>
                                    {category.reviewRequired ? <span className="text-xs text-amber-300">Review legacy label</span> : null}
                                  </div>
                                )}
                                {category.reviewRequired ? <p className="mt-1 text-xs text-gray-400">A similar legacy label was kept separate. Confirm whether these categories should be combined.</p> : null}
                                {category.status === "archived" && allReferences ? <p className="mt-1 text-xs text-gray-400">Archived positions still refer to this category.</p> : null}
                              </div>
                              {!isRenaming ? (
                                <div className="flex flex-wrap items-center gap-1">
                                  {category.status === "active" ? (
                                    <>
                                      <Button type="button" variant="tertiary" aria-label={`Move ${category.name} up`} onClick={() => void moveCategory(category, -1)} disabled={busy || index === 0}>↑</Button>
                                      <Button type="button" variant="tertiary" aria-label={`Move ${category.name} down`} onClick={() => void moveCategory(category, 1)} disabled={busy || index >= activeCount - 1}>↓</Button>
                                      <Button type="button" variant="tertiary" onClick={() => { setEditingCategoryId(category.categoryId); setEditingCategoryName(category.name); }} disabled={busy}>Rename</Button>
                                      {category.reviewRequired ? <Button type="button" variant="tertiary" onClick={() => void markCategoryReviewed(category)} disabled={busy} isLoading={categoryActionBusy === `review:${category.categoryId}`}>Mark reviewed</Button> : null}
                                  <Button type="button" variant="tertiary" onClick={() => archiveCategory(category)} disabled={busy || activeReferences > 0} isLoading={categoryActionBusy === `archive:${category.categoryId}`}>Archive</Button>
                                    </>
                                  ) : confirmDeleteCategoryId === category.categoryId ? (
                                    <>
                                      <span className="text-xs text-gray-300">
                                        Remove this empty category?
                                        {leadershipResourceChangeWarning("deleted", "category", categoryLeadershipCount(category)) ? ` ${leadershipResourceChangeWarning("deleted", "category", categoryLeadershipCount(category))}` : ""}
                                      </span>
                                      <Button type="button" variant="destructive" onClick={() => void removeCategory(category)} disabled={busy || allReferences > 0} isLoading={categoryActionBusy === `delete:${category.categoryId}`}>Remove</Button>
                                      <Button type="button" variant="tertiary" onClick={() => setConfirmDeleteCategoryId("")} disabled={busy}>Cancel</Button>
                                    </>
                                  ) : (
                                    <Button type="button" variant="tertiary" onClick={() => void removeCategory(category)} disabled={busy || allReferences > 0}>Remove</Button>
                                  )}
                                </div>
                              ) : null}
                            </li>
                          );
                        })}
                      </ol>
                    ) : (
                      <p className="text-sm text-gray-300">No categories yet. Add one to group positions.</p>
                    )}
                    <p className="text-xs text-gray-400">Move or unassign active positions before archiving. Categories with position history can’t be removed.</p>
                  </section>
                ) : null}
                {teamPositions.length === 0 ? (
                  <p className="text-sm text-gray-300">No positions match the current filters.</p>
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
                      : () => setArchivePositionTarget({ churchId, position: editing })
                  }
                  onDelete={() => setDeleting({ churchId, position: editing })}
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
        <p className="text-xs text-gray-400">
          Adding to{" "}
          <span className="font-semibold text-gray-200">
            {activeTeams.find((team) => team.teamId === positionTeamId)?.name ||
              "a team"}
          </span>
          .
        </p>
        <Input label="Name" value={draft.name} onChange={(name) => setDraft((d) => ({ ...d, name: String(name) }))} />
        {editing ? (
          <div>
            <Select
              label="Category (optional)"
              value={editing.categoryId || ""}
              onChange={(value) => void changePositionCategory(value)}
              options={[
                { value: "", label: "No category" },
                ...teamCategories.map((category) => ({
                  value: category.categoryId,
                  label: category.status === "archived" ? `${category.name} (archived)` : category.name,
                  disabled: category.status === "archived",
                })),
                ...(editing.categoryId && !teamCategories.some((category) => category.categoryId === editing.categoryId)
                  ? [{ value: editing.categoryId, label: "Unrecognized category" }]
                  : []),
              ]}
              disabled={positionCategoryBusy || !canEditCurrent}
            />
            <p className="mt-1 text-xs text-gray-400">
              Category changes save immediately and keep this position’s schedule and qualifications.
            </p>
            {positionCategoryBusy ? <p role="status" className="mt-1 text-xs text-gray-300">Updating category…</p> : null}
          </div>
        ) : null}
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
            {teamId ? (
              <TeamsCrossSectionLink
                to={buildTeamsQualificationsPath(teamId)}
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
                      pathname: buildTeamsPositionsPath(teamId),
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
          {teamQualificationAreaOptions.length === 0 && teamId ? (
            <p className="mt-1 text-xs text-amber-200/90">
              No qualification areas on this team yet. Use Edit qualifications to add one.
            </p>
          ) : null}
        </div>
      </CreatePanel>
      <DeleteModal
        isOpen={Boolean(deleting && deleting.churchId === churchId)}
        onClose={() => setDeleting(null)}
        onConfirm={() => void confirmDelete()}
        itemName={deleting?.position.name}
        isConfirming={deleteBusy}
        message="Permanently delete the position"
        impacts={deleting?.churchId === churchId ? [
          ...describeDeletionImpacts("position", deleting.position.positionId, data),
          leadershipResourceChangeWarning("deleted", "position", positionLeadershipCount(deleting.position.positionId)),
        ].filter((impact): impact is string => Boolean(impact)) : undefined}
        warningMessage="This cannot be undone. Archive instead if you only want to hide it."
      />
      <Modal
        isOpen={Boolean(archivePositionTarget && archivePositionTarget.churchId === churchId)}
        onClose={() => setArchivePositionTarget(null)}
        title={`Archive ${archivePositionTarget?.position.name || "position"}?`}
        description="Archiving stops this position's leadership assignments from granting access."
        size="sm"
        busy={archivePositionBusy}
      >
        {archivePositionTarget?.churchId === churchId ? <div className="space-y-4 text-sm text-gray-200">
          {leadershipResourceChangeWarning("archived", "position", positionLeadershipCount(archivePositionTarget.position.positionId)) ? (
            <p className="rounded-md border border-amber-700/60 bg-amber-950/25 p-3 text-amber-100" role="status">
              {leadershipResourceChangeWarning("archived", "position", positionLeadershipCount(archivePositionTarget.position.positionId))}
            </p>
          ) : <p>Archiving hides this position while keeping its history.</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" disabled={archivePositionBusy} onClick={() => setArchivePositionTarget(null)}>Cancel</Button>
            <Button type="button" isLoading={archivePositionBusy} disabled={archivePositionBusy} onClick={() => void confirmArchivePosition()}>Archive position</Button>
          </div>
        </div> : null}
      </Modal>
      <Modal
        isOpen={Boolean(archiveCategoryTarget && archiveCategoryTarget.churchId === churchId)}
        onClose={() => { if (!categoryActionBusy) setArchiveCategoryTarget(null); }}
        title={`Archive ${archiveCategoryTarget?.category.name || "category"}?`}
        description="Archiving stops leadership assignments in this category and its positions from granting access."
        size="sm"
        busy={Boolean(categoryActionBusy)}
      >
        {archiveCategoryTarget?.churchId === churchId ? <div className="space-y-4 text-sm text-gray-200">
          {leadershipResourceChangeWarning("archived", "category", categoryLeadershipCount(archiveCategoryTarget.category)) ? (
            <p className="rounded-md border border-amber-700/60 bg-amber-950/25 p-3 text-amber-100" role="status">
              {leadershipResourceChangeWarning("archived", "category", categoryLeadershipCount(archiveCategoryTarget.category))}
            </p>
          ) : <p>Archiving hides this category while keeping its history.</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" disabled={Boolean(categoryActionBusy)} onClick={() => setArchiveCategoryTarget(null)}>Cancel</Button>
            <Button type="button" isLoading={Boolean(categoryActionBusy)} disabled={Boolean(categoryActionBusy)} onClick={() => void confirmArchiveCategory()}>Archive category</Button>
          </div>
        </div> : null}
      </Modal>
    </>
  );
};

export default PositionManager;
