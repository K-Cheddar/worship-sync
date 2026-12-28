import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useStore } from "react-redux";
import { Link2, MonitorPlay, MonitorX, MoreHorizontal, Plus } from "lucide-react";
import cn from "classnames";
import Menu from "../../components/Menu/Menu";
import { useElectronWindows } from "../../hooks/useElectronWindows";
import { isElectronDisplayWindowOpen } from "../../utils/isElectronDisplayWindowOpen";
import { getDisplayLabel } from "../../utils/displayUtils";
import { getWindowPlacementFailureMessage } from "../../utils/windowPlacementFeedback";
import { buildShareableHashRouterUrl } from "../../utils/environment";
import { DndContext, DragEndEvent } from "@dnd-kit/core";
import { SortableContext } from "@dnd-kit/sortable";
import { useSensors } from "../../utils/dndUtils";
import SortableDisplayOutputRow from "./SortableDisplayOutputRow";
import Button from "../../components/Button/Button";
import Input from "../../components/Input/Input";
import Select from "../../components/Select/Select";
import Toggle from "../../components/Toggle/Toggle";
import DeleteModal from "../../components/Modal/DeleteModal";
import Modal from "../../components/Modal/Modal";
import { useDispatch, useSelector } from "../../hooks";
import { GlobalInfoContext } from "../../context/globalInfo";
import {
  useActiveControllerId,
  useActiveControllerProfile,
  useHasActiveControllerContext,
} from "../../context/activeController";
import { useToast } from "../../context/toastContext";
import {
  addDisplayOutput,
  removeDisplayOutput,
  renameDisplayOutput,
  reorderDisplayOutputs,
  selectDisplayOutputs,
  setBoardTakeoverOutputId,
  setDisplayOutputEnabled,
  setDisplayOutputSettings,
} from "../../store/displayOutputsSlice";
import { selectControllerProfiles } from "../../store/controllerProfilesSlice";
import { clearRemoteOutputState, RootState } from "../../store/store";
import {
  DISPLAY_OUTPUT_TYPE_LABELS,
  DisplayOutput,
  DisplayOutputType,
  PUSH_OUTPUT_TYPES,
  getBoardCapableOutputs,
  getDisplayOutputScreenPath,
  isBuiltInOutputId,
  isPushOutputType,
  reorderVisibleOutputIds,
  resolveBoardTakeoverOutputId,
} from "../../utils/displayOutputs";
import {
  controllerOwnsOutput,
  getControllersClaimingOutput,
} from "../../utils/controllerProfiles";
import { writeDisplayOutputs } from "../../utils/displayOutputsWriter";
import { listDisplayDevices } from "../../api/auth";
import type { DisplayDeviceClient } from "../../api/authTypes";
import DisplayScreensSection from "./DisplayScreensSection";
import DisplayNameField from "./DisplayNameField";
import {
  getApplicableSettingKeys,
  resolveDisplaySettings,
  resolveMirrorRenderSettings,
  resolveOutputDefaults,
} from "../../utils/displaySettings";
import DisplayMirrorSources from "./DisplayMirrorSources";
import useControllerOutputAssignment from "./useControllerOutputAssignment";
import {
  createExplicitEmptyMirrorSetting,
  removeDisplayMirrorOutputReferences,
  writeExplicitEmptyDisplayMirrorSetting,
} from "../../utils/displayMirrorSettingsWriter";
import { updateDisplayMirrorSettingLocal } from "../../store/displayMirrorSettingsSlice";
import useDisplayMirrorSettings from "./useDisplayMirrorSettings";

type RegistrySortableContextProps = {
  enabled: boolean;
  items: string[];
  onDragEnd: (event: DragEndEvent) => void;
  children: ReactNode;
};

const RegistrySortableProvider = ({
  items,
  onDragEnd,
  children,
}: Omit<RegistrySortableContextProps, "enabled">) => {
  const sensors = useSensors();

  return (
    <DndContext onDragEnd={onDragEnd} sensors={sensors}>
      <SortableContext items={items}>{children}</SortableContext>
    </DndContext>
  );
};

const RegistrySortableContext = ({ enabled, ...props }: RegistrySortableContextProps) =>
  enabled ? <RegistrySortableProvider {...props} /> : <>{props.children}</>;

/** Route a screen opens to render a given output. */
const getScreenPath = getDisplayOutputScreenPath;


const SETTING_SAVE_ERROR =
  "Couldn't save that setting. Check your connection and try again.";

/** Boolean settings an operator flips per display. */
const SETTING_TOGGLES = [
  { key: "showClock" as const, label: "Clock" },
  { key: "showTimer" as const, label: "Timer" },
  { key: "showNextSlide" as const, label: "Next slide" },
  { key: "showBackground" as const, label: "Background" },
  { key: "localVideoAudioEnabled" as const, label: "Video sound" },
];

const TYPE_OPTIONS = PUSH_OUTPUT_TYPES.map((type) => ({
  value: type,
  label: DISPLAY_OUTPUT_TYPE_LABELS[type],
}));

type DisplayOutputsPanelProps = {
  /** Registry management is a separate route from a controller's assigned displays. */
  scope?: "controller" | "registry";
};

/**
 * Configurations tab: name, order, per-display settings, and screen links for
 * every output that can receive presentation content.
 */
const DisplayOutputsPanel = ({ scope = "controller" }: DisplayOutputsPanelProps) => {
  const dispatch = useDispatch();
  const store = useStore<RootState>();
  const { showToast } = useToast();
  const { firebaseDb, churchId, userId, access, sharedDataReady } = useContext(GlobalInfoContext) || {};
  const canConfigureDisplays = access === "full" || access === "music";
  const canConfigureDisplaysRef = useRef(canConfigureDisplays);
  canConfigureDisplaysRef.current = canConfigureDisplays;
  const persistenceOwnerRef = useRef({ firebaseDb, churchId, userId, access, sharedDataReady });
  persistenceOwnerRef.current = { firebaseDb, churchId, userId, access, sharedDataReady };
  const isCurrentPersistenceOwner = useCallback(
    (owner: {
      firebaseDb: typeof firebaseDb;
      churchId: typeof churchId;
      userId: typeof userId;
      access: typeof access;
      sharedDataReady: typeof sharedDataReady;
    }) =>
      persistenceOwnerRef.current.firebaseDb === owner.firebaseDb &&
      persistenceOwnerRef.current.churchId === owner.churchId &&
      persistenceOwnerRef.current.userId === owner.userId &&
      persistenceOwnerRef.current.access === owner.access &&
      persistenceOwnerRef.current.sharedDataReady === owner.sharedDataReady,
    [],
  );

  const outputs = useSelector(selectDisplayOutputs);
  const controllerProfiles = useSelector(selectControllerProfiles);
  const activeControllerId = useActiveControllerId();
  const activeControllerProfile = useActiveControllerProfile();
  const hasActiveControllerContext = useHasActiveControllerContext();
  const isRegistryManager = scope === "registry";
  const areControllerProfilesLoaded = useSelector(
    (state) => state.controllerProfiles?.isLoaded ?? false,
  );
  const { assignOutput, removeDeletedOutputAssignment, isPending } = useControllerOutputAssignment();
  const mirrorSettings = useDisplayMirrorSettings();
  // Before the first remote read, `outputs` is the shipped built-in list rather
  // than this church's registry. Persisting from that state overwrites real
  // names, order, and enabled flags — live routing — so nothing may write yet.
  const isRegistryLoaded = useSelector(
    (state) => state.displayOutputs?.isLoaded ?? false,
  );
  // The church-wide settings a monitor still falls back to until it is
  // configured, so the controls here match what the room renders.
  const legacyMonitorSettings = useSelector(
    (state) => state.undoable?.present?.preferences?.monitorSettings,
  );
  // Retired displays stay listed here: this is where the switch lives, so
  // hiding the row would make disabling a display a one-way trip.
  const pushOutputs = useMemo(
    () => outputs.filter((output) => isPushOutputType(output.type)),
    [outputs],
  );
  const isControllerView = hasActiveControllerContext && !isRegistryManager;
  const visibleOutputs = useMemo(
    () => isRegistryManager
      ? outputs
      : pushOutputs.filter((output) => controllerOwnsOutput(activeControllerProfile, output.id)),
    [activeControllerProfile, isRegistryManager, outputs, pushOutputs],
  );

  const boardCapableOutputs = useMemo(
    () => getBoardCapableOutputs(outputs),
    [outputs],
  );
  const boardTakeoverOutputId = useMemo(
    () => resolveBoardTakeoverOutputId(outputs),
    [outputs],
  );

  const pushOutputIds = useMemo(
    () => pushOutputs.map((output) => output.id),
    [pushOutputs],
  );

  const {
    isElectron,
    displays,
    windowStates,
    openWindow,
    closeWindow,
    openWindowOnDisplay,
    setWindowAlwaysOnTop,
  } = useElectronWindows();

  // Paired screens, so an operator can override settings for one screen from
  // here rather than walking to the machine.
  const [screens, setScreens] = useState<DisplayDeviceClient[]>([]);
  const refreshScreens = useCallback(async () => {
    if (!churchId) return;
    try {
      const response = await listDisplayDevices(churchId);
      setScreens(
        (response.displayDevices ?? []).filter(
          (device) => device.status !== "revoked",
        ),
      );
    } catch {
      // A screen list we cannot load must not block display setup.
      setScreens([]);
    }
  }, [churchId]);
  useEffect(() => {
    void refreshScreens();
  }, [refreshScreens]);
  const screensByOutputId = useMemo(() => {
    const map: Record<string, DisplayDeviceClient[]> = {};
    for (const screen of screens) {
      const key = screen.outputId || screen.surfaceType || "";
      if (!key) continue;
      (map[key] ??= []).push(screen);
    }
    return map;
  }, [screens]);

  const [newType, setNewType] = useState<DisplayOutputType>("projector");
  const [newName, setNewName] = useState("");
  const [existingOutputId, setExistingOutputId] = useState("");
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);
  const [addDialogStep, setAddDialogStep] = useState<"choices" | "create" | "existing">("choices");
  const [isAddingDisplay, setIsAddingDisplay] = useState(false);
  const [displayPendingRemoval, setDisplayPendingRemoval] =
    useState<DisplayOutput | null>(null);
  const pendingRemovalOwnerRef = useRef<typeof persistenceOwnerRef.current | null>(null);
  const [isRemovingDisplay, setIsRemovingDisplay] = useState(false);
  useEffect(() => {
    setExistingOutputId("");
    setNewName("");
    setNewType(activeControllerProfile.type === "overlay" ? "stream" : "projector");
    setIsAddDialogOpen(false);
    setAddDialogStep("choices");
    setDisplayPendingRemoval(null);
    pendingRemovalOwnerRef.current = null;
  }, [access, activeControllerId, activeControllerProfile.type, churchId, firebaseDb, sharedDataReady, userId]);
  const pendingWrite = useRef<{
    timer: ReturnType<typeof setTimeout>;
    failureMessage: string;
    previous: DisplayOutput[];
    /** Snapshot taken when the operator typed, not read back at flush time. */
    next: DisplayOutput[];
  } | null>(null);
  const persistenceQueue = useRef<Promise<void>>(Promise.resolve());

  const queueRegistryWrite = useCallback(
    (
      next: DisplayOutput[],
      previous: DisplayOutput[],
      failureMessage: string,
    ) => {
      if (!canConfigureDisplaysRef.current) {
        return Promise.resolve(false);
      }
      const result = persistenceQueue.current
        .catch(() => undefined)
        .then(() => writeDisplayOutputs(firebaseDb, churchId, next, previous));
      persistenceQueue.current = result.then(
        () => undefined,
        () => undefined,
      );
      return result.then((saved) => {
        if (!saved) showToast(failureMessage, "error");
        return saved;
      });
    },
    [churchId, firebaseDb, showToast],
  );

  /**
   * Apply locally, then persist the resulting registry.
   *
   * Reading the list back from the store after dispatch keeps the reducer as the
   * single source of naming and ordering rules, rather than recomputing them
   * here and risking the two drifting apart.
   */
  const applyAndPersist = useCallback(
    async (
      action: Parameters<typeof dispatch>[0],
      failureMessage: string,
      ensureRemovedOutput?: DisplayOutput,
    ) => {
      // Belt and braces with the disabled fieldset: a write from unhydrated
      // state would overwrite the church's registry with shipped defaults.
      if (!isRegistryLoaded || !canConfigureDisplays) return false;
      // Fold any not-yet-written numeric edit into this authoritative action.
      // Already-started writes remain ahead of it in the queue, so a later
      // removal always wins and cannot be resurrected by stale settings.
      const pendingPrevious = pendingWrite.current?.previous;
      if (pendingWrite.current) {
        clearTimeout(pendingWrite.current.timer);
        pendingWrite.current = null;
      }
      // Captured before the dispatch so the writer can tell a removal from an
      // absence and write per-output keys instead of the whole registry.
      let previous = pendingPrevious ?? store.getState().displayOutputs.list;
      dispatch(action);
      const next = store.getState().displayOutputs.list;
      // The optimistic list may already omit this output after an earlier
      // registry write failed. Keep the retry observable as an explicit keyed
      // deletion so writeDisplayOutputs must confirm it remotely before any
      // live presentation cleanup can run. All unrelated keys come from the
      // latest local list, preserving concurrent registry and assignment work.
      if (
        ensureRemovedOutput &&
        !previous.some((output) => output.id === ensureRemovedOutput.id)
      ) {
        previous = [...previous, ensureRemovedOutput];
      }
      return queueRegistryWrite(next, previous, failureMessage);
    },
    [canConfigureDisplays, dispatch, isRegistryLoaded, queueRegistryWrite, store],
  );

  /**
   * Apply now, persist shortly after.
   *
   * Number inputs fire per keystroke and each persist rewrote the registry, so
   * typing "120" produced three round trips. The dispatch still lands
   * immediately, which is what displays render from.
   */
  const flushPendingWrite = useCallback(() => {
    const pending = pendingWrite.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingWrite.current = null;
    // The snapshot taken when the operator typed, not whatever Redux holds now.
    // A remote echo inside the debounce window replaces the store, and writing
    // that back silently discarded the edit being debounced.
    void queueRegistryWrite(
      pending.next,
      pending.previous,
      pending.failureMessage,
    );
  }, [queueRegistryWrite]);

  const applyAndPersistDebounced = useCallback(
    (action: Parameters<typeof dispatch>[0], failureMessage: string) => {
      if (!isRegistryLoaded || !canConfigureDisplays) return;
      const previous =
        pendingWrite.current?.previous ?? store.getState().displayOutputs.list;
      dispatch(action);
      if (pendingWrite.current) clearTimeout(pendingWrite.current.timer);
      pendingWrite.current = {
        failureMessage,
        previous,
        next: store.getState().displayOutputs.list,
        timer: setTimeout(flushPendingWrite, 500),
      };
    },
    [canConfigureDisplays, dispatch, flushPendingWrite, isRegistryLoaded, store],
  );

  // A half-typed size must still reach Firebase if the operator closes the tab.
  useEffect(() => flushPendingWrite, [flushPendingWrite]);

  const handleAdd = useCallback(async () => {
    if ((!isRegistryManager && !hasActiveControllerContext) || !canConfigureDisplays || !isRegistryLoaded || !areControllerProfilesLoaded || !mirrorSettings.ready || isAddingDisplay) return false;
    setIsAddingDisplay(true);
    const startedFor = { firebaseDb, churchId, userId, access, sharedDataReady };
    const addAction = addDisplayOutput({ type: newType, name: newName });
    const outputId = addAction.payload.id;
    try {
      // Create an explicit empty sidecar before the display is visible to other
      // clients. New displays must not inherit the legacy all-same-type default.
      const mirrorSettingSaved = await writeExplicitEmptyDisplayMirrorSetting(
        firebaseDb,
        churchId,
        outputId,
      );
      if (!mirrorSettingSaved) {
        showToast("Couldn't initialize mirror settings for that display. Check your connection and try again.", "error");
        return false;
      }
      if (!isCurrentPersistenceOwner(startedFor)) {
        await removeDisplayMirrorOutputReferences(
          firebaseDb,
          churchId,
          outputId,
          [],
        );
        return false;
      }
      dispatch(updateDisplayMirrorSettingLocal({
        churchId: churchId ?? "",
        outputId,
        setting: createExplicitEmptyMirrorSetting(),
      }));
      const registrySaved = await applyAndPersist(
        addAction,
        "Couldn't add that display. Check your connection and try again.",
      );
      if (!registrySaved) {
        dispatch(removeDisplayOutput(outputId));
        await removeDisplayMirrorOutputReferences(
          firebaseDb,
          churchId,
          outputId,
          store.getState().displayOutputs.list,
        );
        return false;
      }
      if (!isCurrentPersistenceOwner(startedFor)) {
        showToast(
          "The display was saved to the previous church, but its controller assignment was skipped after switching churches.",
          "error",
        );
        return false;
      }
      setNewName("");
      if (hasActiveControllerContext && !isRegistryManager) {
        const assigned = await assignOutput(
          activeControllerId,
          outputId,
          true,
          `The display was added, but it could not be assigned to ${activeControllerProfile.name}. Choose Use existing from Add display to assign it.`,
        );
        if (!isCurrentPersistenceOwner(startedFor)) {
          showToast(
            "The display was saved to the previous church, but its controller assignment was skipped after switching churches.",
            "error",
          );
          return false;
        }
        if (!assigned) {
          setExistingOutputId(outputId);
          setAddDialogStep("existing");
          return false;
        }
      }
      return true;
    } finally {
      setIsAddingDisplay(false);
    }
  }, [
    applyAndPersist,
    activeControllerId,
    activeControllerProfile.name,
    access,
    areControllerProfilesLoaded,
    assignOutput,
    canConfigureDisplays,
    churchId,
    dispatch,
    firebaseDb,
    isAddingDisplay,
    hasActiveControllerContext,
    isRegistryManager,
    isCurrentPersistenceOwner,
    isRegistryLoaded,
    newName,
    newType,
    mirrorSettings.ready,
    showToast,
    store,
    sharedDataReady,
    userId,
  ]);

  const handleRemove = useCallback(
    async (outputId: string, retainedOutput?: DisplayOutput) => {
      const startedFor = { firebaseDb, churchId, userId, access, sharedDataReady };
      if (
        pendingRemovalOwnerRef.current &&
        !isCurrentPersistenceOwner(pendingRemovalOwnerRef.current)
      ) return false;
      const outputBeingDeleted = retainedOutput ?? store.getState().displayOutputs.list.find(
        (candidate) => candidate.id === outputId,
      );
      const heldRenderSettings = outputBeingDeleted && isPushOutputType(outputBeingDeleted.type)
        ? resolveMirrorRenderSettings(
            outputBeingDeleted.settings,
            outputBeingDeleted.id === "monitor" ? legacyMonitorSettings : undefined,
            outputBeingDeleted.type,
          )
        : undefined;
      const saved = await applyAndPersist(
        removeDisplayOutput(outputId),
        "Couldn't remove that display. Check your connection and try again.",
        outputBeingDeleted,
      );
      // Only once the registry actually dropped it. Clearing presentation for a
      // display Firebase still lists would blank a screen that is still real.
      if (!saved) return false;
      if (!isCurrentPersistenceOwner(startedFor)) return false;
      let assignmentsCleaned = true;
      const currentProfiles = selectControllerProfiles(store.getState());
      for (const profile of currentProfiles) {
        if (
          !profile.outputIds.includes(outputId) &&
          !profile.defaultSendOutputIds.includes(outputId)
        ) continue;
        const cleaned = await removeDeletedOutputAssignment(profile.id, outputId);
        if (!cleaned) assignmentsCleaned = false;
        if (!isCurrentPersistenceOwner(startedFor)) return false;
      }
      if (!assignmentsCleaned) {
        showToast(
          "Display deleted, but one or more controller assignments could not be cleaned up.",
          "error",
        );
      }
      // Presentation writes are keyed per output, so a removed display's node
      // has to be cleared explicitly or updateOutputsFromRemote would recreate
      // the slot on other machines.
      const presentationCleaned = await clearRemoteOutputState(
        outputId,
        heldRenderSettings,
        startedFor,
      );
      if (!isCurrentPersistenceOwner(startedFor)) return false;
      if (!presentationCleaned) {
        showToast(
          "Display removed, but its live presentation state could not be cleared. Try cleanup again.",
          "error",
        );
      }
      const mirrorCleaned = await removeDisplayMirrorOutputReferences(
        firebaseDb,
        churchId,
        outputId,
        store.getState().displayOutputs.list,
      );
      if (!mirrorCleaned) {
        showToast("Display removed, but its saved mirror references could not be cleaned up.", "error");
      }
      return assignmentsCleaned && presentationCleaned && mirrorCleaned;
    },
    [
      access,
      applyAndPersist,
      churchId,
      firebaseDb,
      isCurrentPersistenceOwner,
      legacyMonitorSettings,
      removeDeletedOutputAssignment,
      sharedDataReady,
      showToast,
      store,
      userId,
    ],
  );

  const handleConfirmRemove = useCallback(async () => {
    if (!displayPendingRemoval) return;
    if (
      !pendingRemovalOwnerRef.current ||
      !isCurrentPersistenceOwner(pendingRemovalOwnerRef.current)
    ) {
      pendingRemovalOwnerRef.current = null;
      setDisplayPendingRemoval(null);
      return;
    }
    setIsRemovingDisplay(true);
    try {
      const removed = await handleRemove(displayPendingRemoval.id, displayPendingRemoval);
      if (removed) {
        pendingRemovalOwnerRef.current = null;
        setDisplayPendingRemoval(null);
      }
    } finally {
      setIsRemovingDisplay(false);
    }
  }, [displayPendingRemoval, handleRemove, isCurrentPersistenceOwner]);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      if (!isRegistryManager) return;
      const { active, over } = event;
      if (!over) return;
      const reordered = reorderVisibleOutputIds(
        pushOutputIds,
        outputs.map((output) => output.id),
        String(active.id),
        String(over.id),
      );
      if (!reordered) return;
      void applyAndPersist(
        reorderDisplayOutputs(reordered),
        "Couldn't reorder displays. Check your connection and try again.",
      );
    },
    [applyAndPersist, isRegistryManager, outputs, pushOutputIds],
  );

  const existingAssignmentCandidates = useMemo(
    () => pushOutputs.filter(
      (output) => !controllerOwnsOutput(activeControllerProfile, output.id),
    ),
    [activeControllerProfile, pushOutputs],
  );
  const handleAssignExisting = useCallback(async () => {
    if (!existingOutputId || !hasActiveControllerContext) return false;
    const saved = await assignOutput(activeControllerId, existingOutputId, true);
    if (saved) setExistingOutputId("");
    return saved;
  }, [activeControllerId, assignOutput, existingOutputId, hasActiveControllerContext]);

  const canOpenAddDialog =
    canConfigureDisplays &&
    isRegistryLoaded &&
    areControllerProfilesLoaded &&
    mirrorSettings.ready &&
    (isControllerView || isRegistryManager);
  const isAddDialogBusy =
    isAddingDisplay ||
    Boolean(existingOutputId && isPending(activeControllerId, existingOutputId));
  const openAddDialog = () => {
    setAddDialogStep(isRegistryManager ? "create" : "choices");
    setIsAddDialogOpen(true);
  };
  const closeAddDialog = () => {
    if (isAddDialogBusy) return;
    setIsAddDialogOpen(false);
    setAddDialogStep("choices");
  };
  const createDisplay = async () => {
    if (await handleAdd()) setIsAddDialogOpen(false);
  };
  const assignExistingDisplay = async () => {
    if (await handleAssignExisting()) setIsAddDialogOpen(false);
  };

  /**
   * Desktop only: open a real window for this display, optionally on a chosen
   * screen. The main process builds the route from the key and surface, so the
   * renderer never supplies a URL.
   */
  const handleOpenWindow = useCallback(
    async (output: DisplayOutput, displayId?: number) => {
      if (!window.electronAPI) return;
      if (displayId !== undefined) {
        const result = await openWindowOnDisplay(
          output.id,
          displayId,
          output.type as "projector" | "monitor" | "stream",
        );
        const errorMessage = getWindowPlacementFailureMessage(result);
        if (errorMessage) {
          showToast(errorMessage, "error");
        }
        return;
      }
      const opened = await openWindow(output.id, output.type);
      if (!opened) {
        showToast(
          `Couldn't open a window for ${output.name}. Try again from the display menu.`,
          "error",
        );
      }
    },
    [
      openWindowOnDisplay,
      openWindow,
      showToast,
    ],
  );

  /**
   * The window this machine has open for a display, if any.
   *
   * Local windows inherit the operator's session, so they are never paired and
   * have no device record. Listing them anyway is what makes a booth machine's
   * own second screen configurable from the controller.
   */
  const getLocalScreen = useCallback(
    (output: DisplayOutput) => {
      if (!isElectron) return null;
      const state = windowStates?.displays?.[output.id];
      if (!state) return { isOpen: false };
      const index = displays.findIndex(
        (display) => display.id === (state.actualDisplayId ?? state.displayId),
      );
      return {
        isOpen: state.isOpen,
        screenLabel:
          index >= 0 ? getDisplayLabel(displays[index], index) : undefined,
      };
    },
    [displays, isElectron, windowStates],
  );

  /**
   * Open/close entries for one display, mirroring the toolbar display menu so
   * the two controls cannot disagree about what a screen is doing.
   */
  const buildWindowMenuItems = useCallback(
    (output: DisplayOutput) => {
      if (isElectronDisplayWindowOpen(isElectron, windowStates, output.id)) {
        return [
          {
            text: `Close ${output.name}`,
            onClick: () => void closeWindow(output.id),
          },
        ];
      }
      return [
        {
          text: "Last Used Display",
          onClick: () => void handleOpenWindow(output),
        },
        ...displays.map((display, index) => ({
          text: getDisplayLabel(display, index),
          onClick: () => void handleOpenWindow(output, display.id),
        })),
      ];
    },
    [closeWindow, displays, handleOpenWindow, isElectron, windowStates],
  );

  const handleCopyLink = useCallback(
    async (output: DisplayOutput) => {
      // The app is hash-routed, so a link without the `#` lands on the default
      // route and the `?output=` never reaches the router — the screen then
      // resolves whatever surface it happened to open with.
      const url = buildShareableHashRouterUrl(getScreenPath(output));
      try {
        await navigator.clipboard.writeText(url);
        showToast(`Link copied for ${output.name}.`, "success");
      } catch {
        showToast(
          "Couldn't copy the link. Select the address and copy it manually.",
          "error",
        );
      }
    },
    [showToast],
  );

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-7xl flex-col gap-3">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-2xl font-semibold text-white">
          {isRegistryManager ? "Church display registry" : "Displays"}
        </h2>
        <div className="flex items-center gap-2">
          <Button
            svg={Plus}
            variant="secondary"
            disabled={!canOpenAddDialog || isAddingDisplay}
            onClick={openAddDialog}
          >
            Add display
          </Button>
          {isControllerView && (
            <Menu
              menuItems={[
                {
                  text: "Manage church display registry",
                  to: "/controller/display-registry",
                },
              ]}
              TriggeringButton={
                <Button
                  variant="tertiary"
                  padding="p-1"
                  svg={MoreHorizontal}
                  aria-label="Display configuration actions"
                />
              }
            />
          )}
        </div>
      </header>
      <p className="text-sm text-gray-300">
        Add a display for each screen that needs its own content. A disabled display receives nothing.
      </p>

      {!isRegistryLoaded && (
        <p className="text-xs text-gray-400" role="status">
          Loading this church&apos;s displays...
        </p>
      )}
      {!canConfigureDisplays && (
        <p role="status" className="rounded border border-white/15 px-3 py-2 text-sm text-gray-300">
          Display configuration requires full or music access.
        </p>
      )}

      {/* Until the first remote read lands, the rows below are the shipped
          built-ins, not this church's registry. Editing them would write those
          defaults over real names, order, and enabled state. `disabled` on a
          fieldset reaches every control inside, including ones added later. */}
      <fieldset
        className="flex min-w-0 flex-col gap-3 border-0 p-0"
        disabled={!isRegistryLoaded || !canConfigureDisplays}
        aria-busy={!isRegistryLoaded}
      >
        {(isRegistryManager || activeControllerProfile.type === "presentation") && boardCapableOutputs.length > 1 && (
          <div className="rounded-md border border-white/12 bg-black/20 p-3">
            <Select
              className="w-full max-w-xs"
              label="Discussion board display"
              value={boardTakeoverOutputId}
              options={boardCapableOutputs.map((output) => ({
                value: output.id,
                label: output.name,
              }))}
              onChange={(value) =>
                void applyAndPersist(
                  setBoardTakeoverOutputId(value),
                  "Couldn't update the discussion board display. Check your connection and try again.",
                )
              }
            />
            <p className="mt-2 text-xs text-gray-300">
              The discussion board toggle on the controller puts the board on
              this screen.
            </p>
          </div>
        )}

        <RegistrySortableContext
          enabled={isRegistryManager}
          items={pushOutputIds}
          onDragEnd={handleDragEnd}
        >
          <div className="@container w-full min-w-0">
            <ul className={cn(
              "grid min-w-0 grid-cols-1 gap-3",
              visibleOutputs.length > 1 && "@[760px]:grid-cols-2",
            )}>
              {visibleOutputs.map((output) => (
                <SortableDisplayOutputRow
                  key={output.id}
                  id={output.id}
                  name={output.name}
                  canReorder={canConfigureDisplays && isRegistryManager && isPushOutputType(output.type)}
                  className={visibleOutputs.length === 1 ? "max-w-2xl" : undefined}
                >
                  <div className="flex items-center gap-2">
                    <DisplayNameField
                      name={output.name}
                      onCommit={(name) =>
                        void applyAndPersist(
                          renameDisplayOutput({ id: output.id, name }),
                          "Couldn't rename that display. Check your connection and try again.",
                        )
                      }
                    />
                    <span className="shrink-0 rounded bg-white/10 px-2 py-1 text-xs text-gray-200">
                      {DISPLAY_OUTPUT_TYPE_LABELS[output.type]}
                    </span>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    <Toggle
                      // Not "Show on controller": this also gates send routing, so
                      // a disabled display receives nothing. The old label read as
                      // visibility only and hid that from the operator.
                      label="Enabled"
                      labelClassName="text-xs"
                      value={output.enabled}
                      onChange={(value) =>
                        void applyAndPersist(
                          setDisplayOutputEnabled({
                            id: output.id,
                            enabled: value,
                          }),
                          "Couldn't update that display. Check your connection and try again.",
                        )
                      }
                    />
                    <div className="flex items-center gap-1">
                      {isElectron && (
                        <Menu
                          menuItems={buildWindowMenuItems(output)}
                          TriggeringButton={
                            <Button
                              variant="tertiary"
                              padding="p-1"
                              svg={
                                isElectronDisplayWindowOpen(
                                  isElectron,
                                  windowStates,
                                  output.id,
                                )
                                  ? MonitorX
                                  : MonitorPlay
                              }
                              aria-label={`Window options for ${output.name}`}
                            />
                          }
                        />
                      )}
                      <Button
                        variant="tertiary"
                        padding="p-1"
                        svg={Link2}
                        aria-label={`Copy screen link for ${output.name}`}
                        onClick={() => void handleCopyLink(output)}
                      />
                      {(!isBuiltInOutputId(output.id) || (
                        isControllerView &&
                        isPushOutputType(output.type) &&
                        controllerOwnsOutput(activeControllerProfile, output.id)
                      )) && (
                        <Menu
                          menuItems={[
                            ...(!isBuiltInOutputId(output.id)
                              ? [{
                                  text: "Delete church-wide",
                                  variant: "destructive" as const,
                                  onClick: () => {
                                    pendingRemovalOwnerRef.current = persistenceOwnerRef.current;
                                    setDisplayPendingRemoval(output);
                                  },
                                }]
                              : []),
                            ...(isControllerView && isPushOutputType(output.type) && controllerOwnsOutput(activeControllerProfile, output.id)
                              ? [{
                                  text: isPending(activeControllerId, output.id)
                                    ? "Removing..."
                                    : "Remove from this controller",
                                  disabled: isPending(activeControllerId, output.id),
                                  onClick: () => void assignOutput(
                                    activeControllerId,
                                    output.id,
                                    false,
                                    `Couldn't remove ${output.name} from this controller. Check your connection and try again.`,
                                  ),
                                }]
                              : []),
                          ]}
                          TriggeringButton={
                            <Button
                              variant="tertiary"
                              padding="p-1"
                              svg={MoreHorizontal}
                              aria-label={`More options for ${output.name}`}
                            />
                          }
                        />
                      )}
                    </div>
                  </div>

                  {isPushOutputType(output.type) ? (
                    <>
                      {getControllersClaimingOutput(controllerProfiles, output.id, activeControllerId).length > 0 && (
                        <p className="mt-2 text-xs text-cyan-200">
                          Also used by {getControllersClaimingOutput(controllerProfiles, output.id, activeControllerId).map((profile) => profile.name).join(", ")}. Display settings are shared.
                        </p>
                      )}
                      <DisplayMirrorSources output={output} />
                    </>
                  ) : (
                    <p className="mt-2 text-xs text-gray-400">
                      Pull display · reads from its configured church source and is not assigned to a controller.
                    </p>
                  )}

                  {isElectron && (
                    <div className="mt-2 space-y-1 border-t border-white/10 pt-2">
                      <Toggle
                        label="Always on top"
                        labelClassName="text-xs"
                        value={
                          windowStates?.displays?.[output.id]
                            ?.alwaysOnTopPreference ??
                          (output.type !== "stream")
                        }
                        onChange={(value) => {
                          void setWindowAlwaysOnTop(output.id, value)
                            .then((saved) => {
                              if (!saved) {
                                showToast(
                                  "Couldn't update that display setting.",
                                  "error",
                                );
                              }
                            })
                            .catch(() =>
                              showToast(
                                "Couldn't update that display setting.",
                                "error",
                              ),
                            );
                        }}
                      />
                      <p className="text-xs text-gray-400">
                        Keep this display above other windows and the system taskbar while fullscreen.
                      </p>
                    </div>
                  )}

                  {getApplicableSettingKeys(output.type).length > 0 &&
                    (() => {
                      const applicable = getApplicableSettingKeys(output.type);
                      // Legacy underneath, so these controls show what the room
                      // is actually rendering. Resolving without it displayed
                      // shipped defaults while the screen still used the
                      // church-wide settings.
                      const resolved = resolveDisplaySettings(
                        resolveOutputDefaults(
                          output.settings,
                          output.id === "monitor"
                            ? legacyMonitorSettings
                            : undefined,
                        ),
                        undefined,
                        output.type,
                      );
                      return (
                        <div className="mt-2 space-y-2 border-t border-white/10 pt-2">
                          <p className="text-xs font-semibold text-gray-200">
                            Display defaults
                          </p>
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                          {SETTING_TOGGLES.filter((setting) =>
                            getApplicableSettingKeys(output.type).includes(
                              setting.key,
                            ),
                          ).map((setting) => (
                            <Toggle
                              key={setting.key}
                              label={setting.label}
                              labelClassName="text-xs"
                              value={resolved[setting.key]}
                              onChange={(value) =>
                                void applyAndPersist(
                                  setDisplayOutputSettings({
                                    id: output.id,
                                    settings: { [setting.key]: value },
                                  }),
                                  SETTING_SAVE_ERROR,
                                )
                              }
                            />
                          ))}
                          </div>
                          <div className="grid grid-cols-2 gap-x-3 gap-y-2">
                          {applicable.includes("clockFontSize") &&
                            resolved.showClock && (
                              <Input
                                className="min-w-0"
                                type="number"
                                label="Clock size"
                                labelFontSize="text-xs"
                                aria-label={`Clock size for ${output.name}`}
                                value={resolved.clockFontSize}
                                onChange={(value) =>
                                  applyAndPersistDebounced(
                                    setDisplayOutputSettings({
                                      id: output.id,
                                      settings: {
                                        clockFontSize: Number(value),
                                      },
                                    }),
                                    SETTING_SAVE_ERROR,
                                  )
                                }
                              />
                            )}
                          {applicable.includes("timerFontSize") &&
                            resolved.showTimer && (
                              <Input
                                className="min-w-0"
                                type="number"
                                label="Timer size"
                                labelFontSize="text-xs"
                                aria-label={`Timer size for ${output.name}`}
                                value={resolved.timerFontSize}
                                onChange={(value) =>
                                  applyAndPersistDebounced(
                                    setDisplayOutputSettings({
                                      id: output.id,
                                      settings: {
                                        timerFontSize: Number(value),
                                      },
                                    }),
                                    SETTING_SAVE_ERROR,
                                  )
                                }
                              />
                            )}
                          {applicable.includes("transitionDurationMs") && (
                            <Input
                              className="min-w-0"
                              type="number"
                              min={0}
                              max={3000}
                              label="Transition (ms)"
                              labelFontSize="text-xs"
                              aria-label={`Transition duration for ${output.name}`}
                              value={resolved.transitionDurationMs}
                              onChange={(value) =>
                                applyAndPersistDebounced(
                                  setDisplayOutputSettings({
                                    id: output.id,
                                    settings: {
                                      transitionDurationMs: Number(value),
                                    },
                                  }),
                                  SETTING_SAVE_ERROR,
                                )
                              }
                            />
                          )}
                          {applicable.includes("localVideoVolume") &&
                            resolved.localVideoAudioEnabled && (
                              <Input
                                className="min-w-0"
                                type="number"
                                min={0}
                                max={100}
                                label="Video volume"
                                labelFontSize="text-xs"
                                aria-label={`Video volume for ${output.name}`}
                                value={resolved.localVideoVolume}
                                onChange={(value) =>
                                  applyAndPersistDebounced(
                                    setDisplayOutputSettings({
                                      id: output.id,
                                      settings: {
                                        localVideoVolume: Number(value),
                                      },
                                    }),
                                    SETTING_SAVE_ERROR,
                                  )
                                }
                              />
                            )}
                          </div>
                        </div>
                      );
                    })()}

                  <DisplayScreensSection
                    output={output}
                    screens={screensByOutputId[output.id] ?? []}
                    localScreen={getLocalScreen(output)}
                    // Only the built-in monitor has a pre-registry fallback.
                    legacyMonitorSettings={
                      output.id === "monitor" ? legacyMonitorSettings : undefined
                    }
                    churchId={churchId}
                    onError={showToast}
                    onChanged={refreshScreens}
                  />

                </SortableDisplayOutputRow>
              ))}
            </ul>
          </div>
        </RegistrySortableContext>

        {visibleOutputs.length === 0 && isControllerView && (
          <p className="rounded-md border border-dashed border-white/20 px-3 py-5 text-center text-sm text-gray-300">
            No displays are assigned to {activeControllerProfile.name} yet. Choose Add display to create a display or use one from the church registry.
          </p>
        )}
      </fieldset>
      <Modal
        isOpen={isAddDialogOpen}
        onClose={closeAddDialog}
        title="Add display"
        description={isRegistryManager
          ? "Create a church display. It will stay unassigned until a controller adds it."
          : `Create a new display for ${activeControllerProfile.name}, or use one from the church registry.`}
        size="sm"
        busy={isAddDialogBusy}
        contentPadding="p-4"
      >
        {addDialogStep === "choices" ? (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button
              svg={Plus}
              variant="secondary"
              className="justify-center"
              onClick={() => setAddDialogStep("create")}
            >
              Create new
            </Button>
            {isControllerView && (
              <Button
                svg={Link2}
                variant="tertiary"
                className="justify-center"
                onClick={() => setAddDialogStep("existing")}
              >
                Use existing
              </Button>
            )}
          </div>
        ) : addDialogStep === "create" ? (
          <div className="flex flex-col gap-3">
            <Select
              className="w-full"
              label="Type"
              value={newType}
              options={TYPE_OPTIONS}
              disabled={isAddDialogBusy}
              onChange={(value) => setNewType(value as DisplayOutputType)}
            />
            <Input
              className="w-full"
              label="Name"
              aria-label="New display name"
              value={newName}
              placeholder="Lobby"
              disabled={isAddDialogBusy}
              onChange={(value) => setNewName(String(value))}
            />
            {isRegistryManager && (
              <p className="text-xs text-gray-300">
                This display will stay unassigned until a controller adds it.
              </p>
            )}
            <div className="flex justify-between gap-2">
              {!isRegistryManager ? (
                <Button
                  variant="tertiary"
                  disabled={isAddDialogBusy}
                  onClick={() => setAddDialogStep("choices")}
                >
                  Back
                </Button>
              ) : <span />}
              <Button
                disabled={!newName.trim() || !canOpenAddDialog || isAddDialogBusy}
                onClick={() => void createDisplay()}
              >
                {isAddingDisplay ? "Adding..." : "Create display"}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <Select
              className="w-full"
              label="Existing display"
              value={existingOutputId}
              options={[
                { value: "", label: "Choose a display" },
                ...existingAssignmentCandidates.map((output) => {
                  const sharedWith = getControllersClaimingOutput(
                    controllerProfiles,
                    output.id,
                    activeControllerId,
                  );
                  return {
                    value: output.id,
                    label: `${output.name} · ${DISPLAY_OUTPUT_TYPE_LABELS[output.type]}${output.enabled ? "" : " · disabled"}${sharedWith.length ? ` · already assigned to ${sharedWith.map((profile) => profile.name).join(", ")}` : ""}`,
                  };
                }),
              ]}
              disabled={!canOpenAddDialog || isAddDialogBusy || existingAssignmentCandidates.length === 0}
              onChange={setExistingOutputId}
            />
            {existingAssignmentCandidates.length === 0 ? (
              <p className="text-xs text-gray-400">
                No eligible existing displays are available to assign.
              </p>
            ) : existingOutputId && getControllersClaimingOutput(controllerProfiles, existingOutputId, activeControllerId).length > 0 ? (
              <p className="text-xs text-amber-200">
                This display is shared. Both controllers can send to it; the last send wins.
              </p>
            ) : null}
            <div className="flex justify-between gap-2">
              <Button
                variant="tertiary"
                disabled={isAddDialogBusy}
                onClick={() => setAddDialogStep("choices")}
              >
                Back
              </Button>
              <Button
                disabled={!existingOutputId || !canOpenAddDialog || isAddDialogBusy}
                onClick={() => void assignExistingDisplay()}
              >
                {isPending(activeControllerId, existingOutputId) ? "Assigning..." : "Use existing"}
              </Button>
            </div>
          </div>
        )}
      </Modal>
      {displayPendingRemoval && (
        <DeleteModal
          isOpen
          onClose={() => {
            pendingRemovalOwnerRef.current = null;
            setDisplayPendingRemoval(null);
          }}
          onConfirm={() => void handleConfirmRemove()}
          itemName={displayPendingRemoval.name}
          title="Delete display church-wide"
          message={(() => {
            const assignedElsewhere = controllerProfiles.filter(
              (profile) => profile.id !== activeControllerId && controllerOwnsOutput(profile, displayPendingRemoval.id),
            );
            return assignedElsewhere.length > 0
              ? `This display is also assigned to ${assignedElsewhere.map((profile) => `${profile.name}${profile.enabled ? "" : " (disabled)"}`).join(", ")}. Delete it for the whole church?`
              : "Delete this display for the whole church?";
          })()}
          warningMessage="This removes the display from the church registry, stops it receiving content, and cleans up its presentation and mirror state."
          confirmText="Delete display"
          isConfirming={isRemovingDisplay}
        />
      )}
    </div>
  );
};

export default DisplayOutputsPanel;
