import { useSelector, useDispatch } from "../../hooks";
import { Plus, Save, X, ZoomIn, ZoomOut } from "lucide-react";
import isEqual from "lodash/isEqual";

import Button from "../../components/Button/Button";
import {
  SetStateAction,
  useContext,
  useEffect,
  useMemo,
  useState,
  useCallback,
  useRef,
} from "react";
import {
  applyPendingRemoteItem,
  keepLocalItemChanges,
  setIsLyricsEditorOpen,
  setSongMetadata,
  updateArrangements,
} from "../../store/itemSlice";

import { setFormattedLyrics } from "../../store/preferencesSlice";

import LyricBoxes from "./LyricBoxes";
import LyricSectionTools from "./LyricSectionTools";
import SongSections from "./SongSections";
import SectionPreview from "./SectionPreview";
import AddSongSectionsDrawer from "./AddSongSectionsDrawer";
import {
  Arrangment,
  DBItem,
  FormattedLyrics as FormattedLyricsType,
  ItemSlideType,
  SongOrder,
  SongMetadata,
} from "../../types";
import { itemSectionBgColorMap, sectionTypes } from "../../utils/slideColorMap";
import Arrangement from "./Arrangement";
import { createSections, updateFormattedSections } from "../../utils/itemUtil";
import { sortList, uniquePreservingOrder } from "../../utils/sort";
import {
  formatSong,
  formatSection,
  getNewSlidesOffsetForSectionPreview,
} from "../../utils/overflow";
import { loadSong } from "../../utils/songPersistence";
import { getActiveContentDatabaseOwner } from "../../store/deferredItemMutations";
import { dispatchNativeBackAsEscape } from "../../utils/nativeBackButton";
import {
  serializeSongV2WriteError,
  SongV2WriteError,
  type SongV2WriteResumeRecord,
} from "../../utils/songV2Writer";
import {
  getSongLibraryBaselineSignature,
  getSongLibraryEditOwnerIdentity,
  getSongLibraryEditIntentSignature,
  rebaseSongEditorDraft,
} from "../../utils/songLibraryEditSave";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { RootState } from "../../store/store";
import ErrorBoundary from "../../components/ErrorBoundary/ErrorBoundary";
import {
  Tabs,
  TabsList,
  TabsTrigger,
  lineTabsListShellClassName,
  lineTabsTriggerClassName,
} from "../../components/ui/tabs";
import { Slider } from "../../components/ui/Slider";
import Modal from "../../components/Modal/Modal";
import { ToastContext } from "../../context/toastContext";
import { createNewSlide, createBox } from "../../utils/slideCreation";
import cn from "classnames";
import { DEFAULT_FONT_PX } from "../../constants";
import { getItemTypeLabel } from "../../utils/itemTypeMaps";
import generateRandomId from "../../utils/generateRandomId";
import FloatingWindow, { FloatingWindowHandle } from "../../components/FloatingWindow/FloatingWindow";
import Input from "../../components/Input/Input";
import TextArea from "../../components/TextArea/TextArea";
import Select from "../../components/Select/Select";
import type { ItemContentOwner } from "../../types";
import {
  createSongLibraryEditRecoveryId,
  deleteSongLibraryEditRecovery,
  listSongLibraryEditRecoveries,
  putSongLibraryEditRecovery,
  type SongLibraryEditRecovery,
} from "../../utils/songLibraryEditRecovery";

const ensureArrangementIds = (nextArrangements: Arrangment[]): Arrangment[] =>
  nextArrangements.map((arrangement) =>
    arrangement.id
      ? arrangement
      : {
        ...arrangement,
        id: generateRandomId(),
      },
  );

type MobileLyricsEditorTab = "lyrics" | "order" | "preview";

type UpdateFormattedLyricsOptions = {
  songOrder?: SongOrder[];
  appendSectionIdsToSongOrder?: string[];
  preserveEmptySongOrder?: boolean;
};

type LyricsEditorPanelProps = {
  song?: DBItem | null;
  onClose?: () => void;
  onSaveLyrics?: (payload: {
    baselineSong: DBItem;
    arrangements: Arrangment[];
    selectedArrangement: number;
    songMetadata?: SongMetadata;
    pendingSongV2Write?: SongV2WriteResumeRecord;
    contentOwner?: ItemContentOwner | null;
  }) => Promise<DBItem | null | void>;
  canEdit?: boolean;
  recoveryOwner?: ItemContentOwner | null;
  ownerStatus?: "active" | "unavailable" | "changed";
  onSavePendingChange?: (pending: boolean) => void;
  parentDismissBlocked?: boolean;
};

const LyricsEditorPanel = ({
  song: librarySong = null,
  onClose: onLibraryClose,
  onSaveLyrics,
  canEdit = true,
  recoveryOwner = null,
  ownerStatus = "active",
  onSavePendingChange,
  parentDismissBlocked = false,
}: LyricsEditorPanelProps) => {
  const controllerItem = useSelector((state: RootState) => state.undoable.present.item);
  const item = librarySong ?? controllerItem;
  const isLibraryEditor = Boolean(librarySong);
  const canEditSession = canEdit && (!isLibraryEditor || ownerStatus === "active");
  const canSaveToLibrary = canEditSession;
  const librarySongId = librarySong?._id;
  const { allSongDocs } = useSelector((state: RootState) => state.allDocs);
  const isItemCacheLoading = useSelector((state: RootState) => !state.allDocs.isInitialized);
  const formattedLyricsPerRow = useSelector(
    (state: RootState) =>
      state.undoable.present.preferences.formattedLyricsPerRow ?? 3,
  );
  const lyricsDensityMin = 1;
  const lyricsDensityMax = 6;
  /** Right = fewer sections per row (larger); left = more per row (smaller). */
  const lyricsDensitySliderValue =
    lyricsDensityMax + lyricsDensityMin - formattedLyricsPerRow;
  const {
    type,
    arrangements,
    selectedArrangement,
    songMetadata,
  } = item;
  const hasRemoteUpdate = isLibraryEditor
    ? false
    : Boolean(controllerItem.hasRemoteUpdate);
  const hasPendingUpdate = isLibraryEditor
    ? false
    : Boolean(controllerItem.hasPendingUpdate);
  const pendingRemoteItem = isLibraryEditor
    ? undefined
    : controllerItem.pendingRemoteItem;
  const isLyricsEditorOpen = isLibraryEditor ? true : controllerItem.isLyricsEditorOpen;
  const initialLocalArrangementsRef = useRef<Arrangment[] | null>(null);
  if (initialLocalArrangementsRef.current === null) {
    initialLocalArrangementsRef.current = ensureArrangementIds([...arrangements]);
  }
  const [localArrangements, setLocalArrangements] = useState(
    () => initialLocalArrangementsRef.current || [],
  );
  const [localSelectedArrangementId, setLocalSelectedArrangementId] = useState<
    string | null
  >(() => {
    const initialArrangements = initialLocalArrangementsRef.current || [];
    const initialIndex = Math.min(
      Math.max(selectedArrangement, 0),
      Math.max(0, initialArrangements.length - 1),
    );
    return initialArrangements[initialIndex]?.id || null;
  });
  const [localDefaultArrangementId, setLocalDefaultArrangementId] = useState<string | null>(() => {
    const initialArrangements = initialLocalArrangementsRef.current || [];
    const initialIndex = Math.min(
      Math.max(selectedArrangement, 0),
      Math.max(0, initialArrangements.length - 1),
    );
    return initialArrangements[initialIndex]?.id || null;
  });
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [showImportDrawer, setShowImportDrawer] = useState(false);
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);
  const [previewTick, setPreviewTick] = useState(0);
  const [previewSlides, setPreviewSlides] = useState<ItemSlideType[]>([]);
  const [selectedSectionId, setSelectedSectionId] = useState<string | null>(null);
  const [selectedSongOrderIndex, setSelectedSongOrderIndex] = useState(0);
  const [crossHighlightSource, setCrossHighlightSource] = useState<"lyricBox" | "songOrder" | null>(null);
  const [recentlyMovedSectionId, setRecentlyMovedSectionId] = useState<string | null>(null);
  const [pendingFocusSectionId, setPendingFocusSectionId] = useState<string | null>(null);
  const [addNewSectionsToSongOrder, setAddNewSectionsToSongOrder] = useState(true);
  const [addArrangementOpen, setAddArrangementOpen] = useState(false);
  const [addArrangementPosition, setAddArrangementPosition] = useState<{ x: number; y: number } | undefined>();
  const [newArrangementName, setNewArrangementName] = useState("");
  const [newArrangementLyrics, setNewArrangementLyrics] = useState("");
  const addArrangementWindowRef = useRef<FloatingWindowHandle>(null);
  const addArrangementButtonRef = useRef<HTMLButtonElement>(null);
  const dispatch = useDispatch();
  const setLyricsDensity = useCallback(
    (next: number) => {
      const clamped = Math.min(lyricsDensityMax, Math.max(lyricsDensityMin, next));
      dispatch(setFormattedLyrics(clamped));
    },
    [dispatch, lyricsDensityMax, lyricsDensityMin],
  );
  const toastContext = useContext(ToastContext);
  const showToast = toastContext?.showToast;
  const removeToast = toastContext?.removeToast;
  const previewInputRef = useRef({
    selectedSectionId: null as string | null,
    localFormattedLyrics: [] as FormattedLyricsType[],
    localArrangements: [] as typeof localArrangements,
    localSelectedArrangement: 0,
  });
  const currentItemIdRef = useRef(item._id);
  const pendingRemoteItemRef = useRef(pendingRemoteItem);
  const pendingRemoteAdoptionRef = useRef<{ itemId: string; revision?: string } | null>(null);
  const remoteUpdateToastIdRef = useRef<string | null>(null);
  const acceptedLocalDraftRef = useRef(false);
  const syncedItemIdRef = useRef(item._id);
  const wasLyricsEditorOpenRef = useRef(false);
  const baselineSelectedArrangementIdRef = useRef(localDefaultArrangementId);
  const selectedSectionPositionRef = useRef({
    id: null as string | null,
    index: null as number | null,
  });
  const [hasArrangementChanges, setHasArrangementChanges] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<"idle" | "saved" | "error">("idle");
  const [saveErrorMessage, setSaveErrorMessage] = useState<string | null>(null);
  const [partialWritePending, setPartialWritePending] = useState(false);
  const [pendingSongV2Write, setPendingSongV2Write] = useState<SongV2WriteResumeRecord | null>(null);
  const saveActionAriaLabel = isSaving
    ? "Saving"
    : pendingSongV2Write
      ? "Resume interrupted save"
      : partialWritePending
        ? "Retry save"
        : "Save";
  const saveActionLabel = isSaving
    ? "Saving"
    : pendingSongV2Write
      ? "Resume"
      : partialWritePending
        ? "Retry"
        : "Save";
  const [mobilePreviewSlideIndex, setMobilePreviewSlideIndex] = useState(0);
  const [isConflictReviewOpen, setIsConflictReviewOpen] = useState(false);
  const [isLoadingConflictSong, setIsLoadingConflictSong] = useState(false);
  const [conflictCurrentSong, setConflictCurrentSong] = useState<DBItem | null>(null);
  const [recoveryFeedback, setRecoveryFeedback] = useState<"idle" | "saving" | "saved" | "error" | "conflict">("idle");
  const [recoveries, setRecoveries] = useState<SongLibraryEditRecovery[]>([]);
  const [isRecoveryPickerOpen, setIsRecoveryPickerOpen] = useState(false);
  const [activeRecoveryId, setActiveRecoveryId] = useState<string | null>(null);
  const [isDiscardRecoveryOpen, setIsDiscardRecoveryOpen] = useState(false);
  const [recoveryDiscardTarget, setRecoveryDiscardTarget] = useState<SongLibraryEditRecovery | null>(null);
  const [isRecoveryActionPending, setIsRecoveryActionPending] = useState(false);
  const [dismissBlockedMessage, setDismissBlockedMessage] = useState<string | null>(null);
  const libraryBaselineSongRef = useRef<DBItem | null>(librarySong);
  const recoverySessionIdRef = useRef<string | null>(null);
  const lastLibraryPropSignatureRef = useRef(
    librarySong ? getSongLibraryBaselineSignature(librarySong) : null,
  );
  const latestLibrarySongSignatureRef = useRef(
    librarySong ? getSongLibraryBaselineSignature(librarySong) : null,
  );
  const recoveryRevisionsByIdRef = useRef(new Map<string, number>());
  const recoverySessionGenerationRef = useRef(0);
  const draftRevisionRef = useRef(0);
  const recoveryWriteQueueRef = useRef<Promise<void>>(Promise.resolve());
  const panelMountedRef = useRef(true);
  const saveRecoveryDraftRef = useRef<() => Promise<boolean>>(async () => false);
  const closeEditorRef = useRef<() => void>(() => undefined);
  const nestedOverlayOpenRef = useRef(false);
  const saveInFlightRef = useRef(false);
  const recoveryTerminalRef = useRef<"active" | "discarding" | "discarded" | "saved" | "draft-protected">("active");
  const closeActionInFlightRef = useRef(false);
  const recoveryActionInFlightRef = useRef(false);
  const hasPendingChangesRef = useRef(false);
  const parentDismissRequestHandledRef = useRef(false);
  const historyGuardRef = useRef<{ token: string; url: string; state: unknown } | null>(null);
  const historyExitStartedRef = useRef(false);
  const historyEffectGenerationRef = useRef(0);
  const [localSongMetadata, setLocalSongMetadata] = useState<
    SongMetadata | undefined
  >(songMetadata);
  const latestEditorDraftRef = useRef({
    arrangements: localArrangements,
    selectedArrangementId: localSelectedArrangementId,
    defaultArrangementId: localDefaultArrangementId,
    songMetadata: localSongMetadata,
  });
  latestEditorDraftRef.current = {
    arrangements: localArrangements,
    selectedArrangementId: localSelectedArrangementId,
    defaultArrangementId: localDefaultArrangementId,
    songMetadata: localSongMetadata,
  };
  const librarySongSignature = librarySong
    ? getSongLibraryBaselineSignature(librarySong)
    : null;
  latestLibrarySongSignatureRef.current = librarySongSignature;

  const localSelectedArrangement = useMemo(() => {
    const index = localArrangements.findIndex(
      ({ id }) => id === localSelectedArrangementId,
    );
    if (index !== -1) return index;
    return localArrangements.length > 0 ? 0 : -1;
  }, [localArrangements, localSelectedArrangementId]);
  const activeArrangementId =
    localSelectedArrangement >= 0
      ? localArrangements[localSelectedArrangement]?.id || null
      : null;

  const localFormattedLyrics = useMemo(
    () => localArrangements[localSelectedArrangement]?.formattedLyrics || [],
    [localArrangements, localSelectedArrangement]
  );
  const songOrder = useMemo(
    () => localArrangements[localSelectedArrangement]?.songOrder || [],
    [localArrangements, localSelectedArrangement]
  );
  const itemTypeLabel = useMemo(
    () => getItemTypeLabel(pendingRemoteItem?.type ?? type),
    [pendingRemoteItem?.type, type]
  );
  const arrangementName = useMemo(
    () => localArrangements[localSelectedArrangement]?.name || "Master",
    [localArrangements, localSelectedArrangement]
  );

  const { isMobile = false, db, connectionStatus } = useContext(ControllerInfoContext) || {};
  const workspaceSyncNotice = connectionStatus?.status === "retrying"
    ? connectionStatus.message || "Workspace sync is reconnecting. Song saves remain on this device until upload resumes."
    : connectionStatus?.status === "failed"
      ? connectionStatus.message || "Workspace sync is unavailable. Local song saves may still work."
      : null;

  const [mobilePanelTab, setMobilePanelTab] = useState<MobileLyricsEditorTab>("lyrics");
  const [isArrangementManagerOpen, setIsArrangementManagerOpen] = useState(false);
  const [isPreviewMinimized, setIsPreviewMinimized] = useState(false);
  const defaultArrangementIndex = useMemo(() => {
    const index = localArrangements.findIndex(({ id }) => id === localDefaultArrangementId);
    return index >= 0 ? index : (localArrangements.length ? 0 : -1);
  }, [localArrangements, localDefaultArrangementId]);
  const selectedSectionIndex = useMemo(() => {
    if (!selectedSectionId) {
      return null;
    }

    const index = localFormattedLyrics.findIndex(({ id }) => id === selectedSectionId);
    return index === -1 ? null : index;
  }, [localFormattedLyrics, selectedSectionId]);
  const selectedSection = useMemo(() => {
    if (selectedSectionIndex === null) {
      return null;
    }

    return localFormattedLyrics[selectedSectionIndex] || null;
  }, [localFormattedLyrics, selectedSectionIndex]);

  const hasSongMetadataChanges =
    JSON.stringify(localSongMetadata ?? null) !==
    JSON.stringify((isLibraryEditor ? libraryBaselineSongRef.current?.songMetadata : songMetadata) ?? null);
  const hasPendingChanges =
    hasArrangementChanges ||
    hasSongMetadataChanges ||
    (isLibraryEditor
      ? localDefaultArrangementId !== baselineSelectedArrangementIdRef.current
      : localSelectedArrangementId !== baselineSelectedArrangementIdRef.current);
  hasPendingChangesRef.current = hasPendingChanges;
  nestedOverlayOpenRef.current = showConfirmModal || showImportDrawer || addArrangementOpen ||
    isArrangementManagerOpen || isRecoveryPickerOpen || isDiscardRecoveryOpen || isConflictReviewOpen;
  const itemRevision = ("baseItem" in item ? item.baseItem?._rev : undefined) ??
    ("_rev" in item ? item._rev : undefined);

  const resetLocalEditorState = useCallback(
    (
      nextArrangements: Arrangment[],
      nextSelectedArrangement: number,
      nextSongMetadata?: SongMetadata,
    ) => {
      draftRevisionRef.current += 1;
      const normalizedArrangements = ensureArrangementIds(nextArrangements);
      const boundedSelectedArrangement = Math.min(
        Math.max(nextSelectedArrangement, 0),
        Math.max(0, normalizedArrangements.length - 1),
      );
      setLocalArrangements(normalizedArrangements);
      const nextSelectedArrangementId =
        normalizedArrangements[boundedSelectedArrangement]?.id || null;
      setLocalSelectedArrangementId(nextSelectedArrangementId);
      setLocalDefaultArrangementId(nextSelectedArrangementId);
      setLocalSongMetadata(nextSongMetadata);
      setSelectedSectionId(null);
      setRecentlyMovedSectionId(null);
      setHasArrangementChanges(false);
      acceptedLocalDraftRef.current = false;
      baselineSelectedArrangementIdRef.current = nextSelectedArrangementId;
    },
    []
  );

  const beginRecoverySessionForNewEdits = useCallback(() => {
    if (recoveryTerminalRef.current !== "saved" && recoveryTerminalRef.current !== "discarded" &&
      recoveryTerminalRef.current !== "draft-protected") return;
    recoveryTerminalRef.current = "active";
    recoverySessionIdRef.current = null;
    recoverySessionGenerationRef.current += 1;
    setActiveRecoveryId(null);
  }, []);

  const updateLocalArrangements = useCallback(
    (value: SetStateAction<Arrangment[]>) => {
      if (!canEditSession || isSaving || saveInFlightRef.current || partialWritePending) return;
      beginRecoverySessionForNewEdits();
      draftRevisionRef.current += 1;
      setSaveFeedback("idle");
      acceptedLocalDraftRef.current = true;
      setHasArrangementChanges(true);
      setLocalArrangements((currentArrangements) => {
        const nextArrangements =
          typeof value === "function" ? value(currentArrangements) : value;
        const normalizedArrangements = ensureArrangementIds(nextArrangements);

        setLocalSelectedArrangementId((currentId) => {
          if (
            currentId &&
            normalizedArrangements.some(({ id }) => id === currentId)
          ) {
            return currentId;
          }

          const fallbackIndex = Math.min(
            Math.max(localSelectedArrangement, 0),
            Math.max(0, normalizedArrangements.length - 1),
          );
          return normalizedArrangements[fallbackIndex]?.id || null;
        });
        setLocalDefaultArrangementId((currentId) =>
          currentId && normalizedArrangements.some(({ id }) => id === currentId)
            ? currentId
            : normalizedArrangements[0]?.id || null,
        );

        return normalizedArrangements;
      });
    },
    [beginRecoverySessionForNewEdits, canEditSession, isSaving, localSelectedArrangement, partialWritePending]
  );

  const saveRecoveryDraft = useCallback(async (
    pendingWriteOverride?: SongV2WriteResumeRecord,
  ): Promise<boolean> => {
    if (!isLibraryEditor || !recoveryOwner || !hasPendingChanges || recoveryTerminalRef.current !== "active") return false;
    const baselineSong = libraryBaselineSongRef.current;
    if (!baselineSong) return false;
    let recoveryId = recoverySessionIdRef.current;
    if (!recoveryId) {
      recoveryId = createSongLibraryEditRecoveryId(recoveryOwner, baselineSong._id);
      recoverySessionIdRef.current = recoveryId;
      recoverySessionGenerationRef.current += 1;
      recoveryRevisionsByIdRef.current.set(recoveryId, 0);
    }
    const sessionGeneration = recoverySessionGenerationRef.current;
    const draftRevision = draftRevisionRef.current;
    const snapshot = {
      id: recoveryId,
      owner: recoveryOwner,
      itemId: baselineSong._id,
      baselineSong,
      arrangements: localArrangements,
      editingArrangementId: localSelectedArrangementId,
      defaultArrangementId: localDefaultArrangementId,
      songMetadata: localSongMetadata,
      ...((pendingWriteOverride ?? pendingSongV2Write)
        ? { pendingSongV2Write: pendingWriteOverride ?? pendingSongV2Write ?? undefined }
        : {}),
      revision: recoveryRevisionsByIdRef.current.get(recoveryId) ?? 0,
      updatedAt: new Date().toISOString(),
    } satisfies SongLibraryEditRecovery;

    setRecoveryFeedback("saving");
    const queuedWrite = recoveryWriteQueueRef.current.then(async () => {
      if (recoveryTerminalRef.current !== "active") return false;
      const expectedRevision = recoveryRevisionsByIdRef.current.get(recoveryId!) ?? 0;
      const saved = await putSongLibraryEditRecovery({ ...snapshot, revision: expectedRevision }, expectedRevision);
      if (!saved) {
        if (panelMountedRef.current && recoverySessionGenerationRef.current === sessionGeneration &&
          recoverySessionIdRef.current === recoveryId) setRecoveryFeedback("conflict");
        return false;
      }
      recoveryRevisionsByIdRef.current.set(saved.id, saved.revision);
      if (panelMountedRef.current && recoverySessionGenerationRef.current === sessionGeneration &&
        recoverySessionIdRef.current === recoveryId) {
        setActiveRecoveryId(saved.id);
        setRecoveryFeedback(draftRevision === draftRevisionRef.current ? "saved" : "saving");
      }
      return true;
    });
    const handledWrite = queuedWrite.catch((error) => {
      console.error("Could not protect song edits on this device:", error instanceof Error
        ? `${error.name}: ${error.message}`
        : error);
      if (panelMountedRef.current && recoverySessionGenerationRef.current === sessionGeneration &&
        recoverySessionIdRef.current === recoveryId) setRecoveryFeedback("error");
      return false;
    });
    recoveryWriteQueueRef.current = handledWrite.then(() => undefined);
    return handledWrite;
  }, [
    hasPendingChanges,
    isLibraryEditor,
    localArrangements,
    localDefaultArrangementId,
    localSelectedArrangementId,
    localSongMetadata,
    pendingSongV2Write,
    recoveryOwner,
  ]);

  saveRecoveryDraftRef.current = saveRecoveryDraft;

  useEffect(() => {
    panelMountedRef.current = true;
    return () => {
      panelMountedRef.current = false;
      if (hasPendingChangesRef.current && recoveryTerminalRef.current === "active") {
        void saveRecoveryDraftRef.current();
      }
    };
  }, [isLibraryEditor]);

  useEffect(() => {
    if (!isLibraryEditor || !recoveryOwner || !librarySongId) return;
    let cancelled = false;
    void listSongLibraryEditRecoveries(recoveryOwner, librarySongId)
      .then((records) => {
        if (cancelled || records.length === 0) return;
        records.forEach((record) => recoveryRevisionsByIdRef.current.set(record.id, record.revision));
        setRecoveries(records);
        setIsRecoveryPickerOpen(true);
      })
      .catch((error) => {
        if (!cancelled) {
          console.error("Could not check for protected song edits:", error);
          setRecoveryFeedback("error");
        }
      });
    return () => { cancelled = true; };
  }, [isLibraryEditor, librarySongId, recoveryOwner]);

  useEffect(() => {
    if (!isLibraryEditor || !librarySong ||
      lastLibraryPropSignatureRef.current === librarySongSignature ||
      hasPendingChanges || activeRecoveryId) return;
    lastLibraryPropSignatureRef.current = librarySongSignature;
    libraryBaselineSongRef.current = librarySong;
    resetLocalEditorState(
      librarySong.arrangements,
      librarySong.selectedArrangement ?? 0,
      librarySong.songMetadata,
    );
  }, [
    activeRecoveryId,
    hasPendingChanges,
    isLibraryEditor,
    librarySong,
    librarySongSignature,
    resetLocalEditorState,
  ]);

  useEffect(() => {
    if (!isLibraryEditor || !hasPendingChanges || isRecoveryPickerOpen) return;
    const timeout = window.setTimeout(() => { void saveRecoveryDraft(); }, 700);
    return () => window.clearTimeout(timeout);
  }, [
    hasPendingChanges,
    isLibraryEditor,
    isRecoveryPickerOpen,
    localArrangements,
    localDefaultArrangementId,
    localSelectedArrangementId,
    localSongMetadata,
    saveRecoveryDraft,
  ]);

  useEffect(() => {
    if (!isLibraryEditor) return;
    const flushWhenHidden = () => {
      if (document.visibilityState === "hidden") void saveRecoveryDraft();
    };
    const flushOnPageHide = () => { void saveRecoveryDraft(); };
    document.addEventListener("visibilitychange", flushWhenHidden);
    window.addEventListener("pagehide", flushOnPageHide);
    let cancelled = false;
    let appListener: { remove: () => Promise<void> } | undefined;
    void import("@capacitor/app").then(({ App }) => App.addListener("appStateChange", ({ isActive }) => {
      if (!isActive) void saveRecoveryDraft();
    })).then((listener) => {
      if (cancelled) void listener.remove();
      else appListener = listener;
    }).catch(() => undefined);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", flushWhenHidden);
      window.removeEventListener("pagehide", flushOnPageHide);
      void appListener?.remove();
    };
  }, [isLibraryEditor, saveRecoveryDraft]);

  useEffect(() => {
    currentItemIdRef.current = item._id;
  }, [item._id]);

  useEffect(() => {
    pendingRemoteItemRef.current = pendingRemoteItem;
  }, [pendingRemoteItem]);

  useEffect(() => {
    if (!isMobile) setIsArrangementManagerOpen(false);
  }, [isMobile]);

  useEffect(() => {
    if (isLibraryEditor) return;
    const itemChanged = syncedItemIdRef.current !== item._id;
    const openedEditor = Boolean(isLyricsEditorOpen) && !wasLyricsEditorOpenRef.current;
    const requestedAdoption = pendingRemoteAdoptionRef.current;
    const adoptionCompleted = Boolean(
      requestedAdoption &&
      !hasRemoteUpdate &&
      item._id === requestedAdoption.itemId &&
      itemRevision === requestedAdoption.revision,
    );
    if (adoptionCompleted) pendingRemoteAdoptionRef.current = null;
    if (
      requestedAdoption && hasRemoteUpdate &&
      pendingRemoteItem?._rev !== requestedAdoption.revision
    ) pendingRemoteAdoptionRef.current = null;
    const shouldForceSync = itemChanged || openedEditor || adoptionCompleted;

    if (!shouldForceSync && hasPendingChanges) {
      wasLyricsEditorOpenRef.current = Boolean(isLyricsEditorOpen);
      return;
    }

    resetLocalEditorState(arrangements, selectedArrangement, songMetadata);
    syncedItemIdRef.current = item._id;
    wasLyricsEditorOpenRef.current = Boolean(isLyricsEditorOpen);
  }, [
    arrangements,
    selectedArrangement,
    songMetadata,
    hasPendingChanges,
    hasRemoteUpdate,
    item._id,
    itemRevision,
    item.name,
    isLyricsEditorOpen,
    pendingRemoteItem,
    resetLocalEditorState,
    isLibraryEditor,
  ]);

  useEffect(() => {
    if (
      localArrangements.length > 0 &&
      !localArrangements.some(({ id }) => id === localSelectedArrangementId)
    ) {
      setLocalSelectedArrangementId(localArrangements[0].id || null);
    }
  }, [localArrangements, localSelectedArrangementId]);

  // Auto-select first section when formatted lyrics are available
  useEffect(() => {
    if (localFormattedLyrics.length === 0) {
      setSelectedSectionId(null);
    } else if (selectedSectionId && selectedSectionIndex === null) {
      // If selected section was deleted, select the first one or null
      setSelectedSectionId(localFormattedLyrics[0].id || null);
    } else if (selectedSectionId === null && !isMobile) {
      setSelectedSectionId(localFormattedLyrics[0].id || null);
    }
  }, [localFormattedLyrics, isMobile, selectedSectionId, selectedSectionIndex]);

  // Reset preview minimized state when section changes
  useEffect(() => {
    setIsPreviewMinimized(false);
  }, [selectedSectionId]);

  useEffect(() => {
    const previousSelection = selectedSectionPositionRef.current;

    if (
      selectedSectionId &&
      previousSelection.id === selectedSectionId &&
      previousSelection.index !== null &&
      selectedSectionIndex !== null &&
      previousSelection.index !== selectedSectionIndex
    ) {
      setRecentlyMovedSectionId(selectedSectionId);
    }

    selectedSectionPositionRef.current = {
      id: selectedSectionId,
      index: selectedSectionIndex,
    };
  }, [selectedSectionId, selectedSectionIndex]);

  useEffect(() => {
    if (recentlyMovedSectionId && recentlyMovedSectionId !== selectedSectionId) {
      setRecentlyMovedSectionId(null);
    }
  }, [recentlyMovedSectionId, selectedSectionId]);

  useEffect(() => {
    if (!pendingFocusSectionId) {
      return;
    }
    const id = window.setTimeout(() => {
      setPendingFocusSectionId(null);
    }, 0);
    return () => window.clearTimeout(id);
  }, [pendingFocusSectionId]);

  // Handle beforeunload event for page navigation/reload
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (hasPendingChanges || saveInFlightRef.current) {
        e.preventDefault();
        e.returnValue =
          "You have unsaved changes. Are you sure you want to leave?";
        return e.returnValue;
      }
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [hasPendingChanges]);

  const updateSongOrder = (_songOrder: SongOrder[]) => {
    updateLocalArrangements((_lArrangements) => {
      return _lArrangements.map((el, index) => {
        if (
          activeArrangementId
            ? el.id === activeArrangementId
            : index === localSelectedArrangement
        ) {
          return { ...el, songOrder: _songOrder };
        }
        return el;
      });
    });
  };

  const updateFormattedLyrics = (_formattedLyrics: FormattedLyricsType[]) => {
    updateLocalArrangements((_lArrangements) => {
      return _lArrangements.map((el, index) => {
        if (
          activeArrangementId
            ? el.id === activeArrangementId
            : index === localSelectedArrangement
        ) {
          return { ...el, formattedLyrics: _formattedLyrics };
        }
        return el;
      });
    });
  };

  const onFormattedLyricsDelete = (index: number) => {
    const updatedFormattedLyrics = [...localFormattedLyrics];
    updatedFormattedLyrics.splice(index, 1);

    const updatedSongOrder = songOrder.filter((section) => {
      return updatedFormattedLyrics
        .map(({ name }) => name)
        .includes(section.name);
    });

    updateFormattedLyricsAndSongOrder(updatedFormattedLyrics, updatedSongOrder);
  };

  const { availableSections, currentSections } = useMemo(() => {
    const sectionNamesFromLyrics = localFormattedLyrics
      .map(({ name }) => name)
      .filter(Boolean);
    const sectionOptionClassName = (name: string) =>
      cn(
        itemSectionBgColorMap.get(name.split(/\s+/)[0]) ?? "bg-gray-700",
        "text-white rounded px-2 py-0.5 block w-full text-left"
      );
    const toSectionOptions = (names: string[]) =>
      names.map((section) => ({
        label: section,
        value: section,
        className: sectionOptionClassName(section),
      }));

    return {
      availableSections: toSectionOptions(
        sortList(
          uniquePreservingOrder([...sectionTypes, ...sectionNamesFromLyrics]),
        ),
      ),
      currentSections: toSectionOptions(
        uniquePreservingOrder(sectionNamesFromLyrics),
      ),
    };
  }, [localFormattedLyrics]);

  const updateFormattedLyricsAndSongOrder = useCallback(
    (
      _lyrics: FormattedLyricsType[],
      options?: SongOrder[] | UpdateFormattedLyricsOptions,
    ) => {
      const songOrderParam = Array.isArray(options) ? options : options?.songOrder;
      const appendSectionIdsToSongOrder = Array.isArray(options)
        ? []
        : options?.appendSectionIdsToSongOrder || [];
      const preserveEmptySongOrder =
        !Array.isArray(options) && Boolean(options?.preserveEmptySongOrder);
      const sourceSongOrder = songOrderParam || songOrder;
      const { formattedLyrics: _formattedLyrics, songOrder: _songOrder } =
        updateFormattedSections({
          formattedLyrics: _lyrics,
          songOrder: sourceSongOrder,
        });

      const sectionsById = new Map(
        _formattedLyrics.map((section) => [section.id, section]),
      );
      const songOrderEntriesForSectionIds = (sectionIds: string[]) =>
        sectionIds
          .map((sectionId) => sectionsById.get(sectionId)?.name)
          .filter((name): name is string => Boolean(name))
          .map((name) => ({
            name,
            id: generateRandomId(),
          }));

      let nextSongOrder: SongOrder[];

      if (preserveEmptySongOrder && sourceSongOrder.length === 0) {
        nextSongOrder = [];
      } else if (
        appendSectionIdsToSongOrder.length > 0 &&
        sourceSongOrder.length === 0 &&
        !preserveEmptySongOrder
      ) {
        // `updateFormattedSections` fills song order from all lyrics when empty.
        // When we only intend to append new sections, keep the order to those entries.
        nextSongOrder = songOrderEntriesForSectionIds(
          appendSectionIdsToSongOrder,
        );
      } else {
        nextSongOrder = [..._songOrder];
        if (
          appendSectionIdsToSongOrder.length > 0 &&
          sourceSongOrder.length > 0
        ) {
          nextSongOrder = [
            ...nextSongOrder,
            ...songOrderEntriesForSectionIds(appendSectionIdsToSongOrder),
          ];
        }
      }

      updateLocalArrangements((currentArrangements) => {
        return currentArrangements.map((el, index) => {
          if (
            activeArrangementId
              ? el.id === activeArrangementId
              : index === localSelectedArrangement
          ) {
            return {
              ...el,
              formattedLyrics: [..._formattedLyrics],
              songOrder: nextSongOrder,
            };
          }
          return el;
        });
      });
    },
    [
      activeArrangementId,
      localSelectedArrangement,
      songOrder,
      updateLocalArrangements,
    ],
  );

  const handleAddEmptySection = useCallback(
    (sectionType: string) => {
      if (!sectionType) return;

      const newId = generateRandomId();
      updateFormattedLyricsAndSongOrder(
        [
          ...localFormattedLyrics,
          {
            type: sectionType,
            name: "",
            words: "",
            slideSpan: 1,
            id: newId,
          },
        ],
        addNewSectionsToSongOrder
          ? { appendSectionIdsToSongOrder: [newId] }
          : { preserveEmptySongOrder: true },
      );
      setSelectedSectionId(newId);
      setPendingFocusSectionId(newId);
      setRecentlyMovedSectionId(null);
    },
    [
      addNewSectionsToSongOrder,
      localFormattedLyrics,
      updateFormattedLyricsAndSongOrder,
    ],
  );

  const handleAddMultipleSections = useCallback(
    (text: string) => {
      const { formattedLyrics: newLyrics, songOrder: newOrder } = createSections({
        formattedLyrics: localFormattedLyrics,
        songOrder,
        unformattedLyrics: text,
      });
      const { formattedLyrics, songOrder: updatedOrder } = updateFormattedSections({
        formattedLyrics: newLyrics,
        songOrder: newOrder,
      });
      updateFormattedLyricsAndSongOrder(
        formattedLyrics,
        addNewSectionsToSongOrder
          ? { songOrder: updatedOrder }
          : { preserveEmptySongOrder: true },
      );
    },
    [
      addNewSectionsToSongOrder,
      localFormattedLyrics,
      songOrder,
      updateFormattedLyricsAndSongOrder,
    ],
  );

  const handleAddNewArrangement = useCallback(
    (name: string, lyricsText: string) => {
      const { formattedLyrics: rawLyrics, songOrder: rawOrder } = createSections({
        unformattedLyrics: lyricsText,
      });
      const { formattedLyrics, songOrder: newOrder } = updateFormattedSections({
        formattedLyrics: rawLyrics,
        songOrder: rawOrder,
      });
      const currentSlides = localArrangements[localSelectedArrangement]?.slides ?? [];
      const newArrangement: Arrangment = {
        name,
        formattedLyrics,
        songOrder: newOrder,
        slides: currentSlides,
        id: generateRandomId(),
      };
      updateLocalArrangements((current) => [...current, newArrangement]);
      setLocalSelectedArrangementId(newArrangement.id);
    },
    [localArrangements, localSelectedArrangement, updateLocalArrangements],
  );

  // Debounce preview regeneration to avoid expensive formatting on every keystroke
  useEffect(() => {
    if (isMobile && mobilePanelTab !== "preview") return;
    const timeout = setTimeout(() => {
      setPreviewTick((value) => value + 1);
    }, 350);
    return () => clearTimeout(timeout);
  }, [
    isMobile,
    mobilePanelTab,
    selectedSectionId,
    localFormattedLyrics,
    localArrangements,
    localSelectedArrangement,
  ]);

  useEffect(() => {
    previewInputRef.current = {
      selectedSectionId,
      localFormattedLyrics,
      localArrangements,
      localSelectedArrangement,
    };
  }, [selectedSectionId, localFormattedLyrics, localArrangements, localSelectedArrangement]);

  // Regenerate preview only on debounced ticks
  useEffect(() => {
    if (isMobile && mobilePanelTab !== "preview") return;

    const {
      selectedSectionId: activeSectionId,
      localFormattedLyrics: activeFormattedLyrics,
      localArrangements: activeArrangements,
      localSelectedArrangement: activeArrangementIndex,
    } = previewInputRef.current;

    if (activeSectionId === null) {
      setPreviewSlides([]);
      return;
    }

    const selectedSection = activeFormattedLyrics.find(
      ({ id }) => id === activeSectionId
    );
    if (!selectedSection || !selectedSection.words.trim()) {
      setPreviewSlides([]);
      return;
    }

    const arrangement = activeArrangements[activeArrangementIndex];
    let templateSlides = arrangement?.slides || [];
    let templateSlide = templateSlides[1] || templateSlides[0];

    if (!templateSlide) {
      templateSlide = createNewSlide({
        type: "Verse",
        name: "Template",
        boxes: [
          createBox({
            words: "",
            height: 100,
            width: 100,
            background: "",
            brightness: 100,
          }),
          createBox({
            words: "",
            height: 100,
            width: 100,
            fontSize: DEFAULT_FONT_PX,
            fontColor: "rgba(255, 255, 255, 1)",
            transparent: true,
            topMargin: 3,
            sideMargin: 4,
          }),
        ],
      });
      templateSlides = [templateSlide];
    }

    const sectionType = selectedSection.type as any;
    const sectionName = selectedSection.name;
    const fontSizePx = templateSlide.boxes[1]?.fontSize || DEFAULT_FONT_PX;
    const songOrder = arrangement?.songOrder || [];
    const newSlidesOffset = getNewSlidesOffsetForSectionPreview({
      songOrder,
      formattedLyrics: activeFormattedLyrics,
      slides: templateSlides,
      targetSectionName: sectionName,
      fontSizePx,
      selectedSlide: templateSlide,
    });

    try {
      const nextPreviewSlides = formatSection({
        text: selectedSection.words,
        type: sectionType,
        name: sectionName,
        slides: templateSlides,
        newSlides: Array.from(
          { length: newSlidesOffset },
          () => ({}) as ItemSlideType
        ),
        fontSizePx,
        selectedSlide: templateSlide,
        selectedBox: 1,
      });
      setPreviewSlides(nextPreviewSlides);
    } catch (error) {
      console.error("Error generating preview slides:", error);
      setPreviewSlides([]);
    }
  }, [previewTick, isMobile, mobilePanelTab]);

  useEffect(() => {
    setMobilePreviewSlideIndex(0);
  }, [selectedSectionId, previewSlides]);

  // Handle confirmation modal actions
  const handleConfirmAction = useCallback(() => {
    if (saveInFlightRef.current) return;
    if (pendingAction) {
      pendingAction();
      setPendingAction(null);
    }
    setShowConfirmModal(false);
  }, [pendingAction]);

  const handleCancelAction = useCallback(() => {
    if (closeActionInFlightRef.current) return;
    setPendingAction(null);
    setShowConfirmModal(false);
  }, []);

  const closeLibraryEditor = useCallback(() => {
    const guard = historyGuardRef.current;
    historyGuardRef.current = null;
    historyExitStartedRef.current = true;
    if (guard && window.history.state?.worshipSyncLyricsEditorGuard === guard.token) {
      window.history.back();
    }
    onLibraryClose?.();
  }, [onLibraryClose]);

  const finishEditorClose = useCallback(() => {
    if (isLibraryEditor) closeLibraryEditor();
    else dispatch(setIsLyricsEditorOpen(false));
  }, [closeLibraryEditor, dispatch, isLibraryEditor]);

  const handleCloseWithConfirmation = useCallback(() => {
    if (saveInFlightRef.current || closeActionInFlightRef.current || recoveryActionInFlightRef.current) {
      setDismissBlockedMessage(saveInFlightRef.current
        ? "A song save is still running on this device. Keep this editor open until it finishes."
        : "A recovery action is still running. Keep this editor open until it finishes.");
      return;
    }
    setDismissBlockedMessage(null);
    if (hasPendingChanges) {
      setPendingAction(() => () => {
        resetLocalEditorState(arrangements, selectedArrangement, songMetadata);
        finishEditorClose();
      });
      setShowConfirmModal(true);
    } else {
      resetLocalEditorState(arrangements, selectedArrangement, songMetadata);
      finishEditorClose();
    }
  }, [
    hasPendingChanges,
    arrangements,
    finishEditorClose,
    resetLocalEditorState,
    selectedArrangement,
    songMetadata,
  ]);

  closeEditorRef.current = handleCloseWithConfirmation;

  useEffect(() => {
    if (!parentDismissBlocked) {
      parentDismissRequestHandledRef.current = false;
      return;
    }
    if (parentDismissRequestHandledRef.current) return;
    parentDismissRequestHandledRef.current = true;
    handleCloseWithConfirmation();
  }, [handleCloseWithConfirmation, parentDismissBlocked]);

  useEffect(() => {
    const handleEditorEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || nestedOverlayOpenRef.current) return;
      // Let Radix and floating-window overlays consume Escape first.
      window.setTimeout(() => {
        if (!event.defaultPrevented && !nestedOverlayOpenRef.current) closeEditorRef.current();
      }, 0);
    };
    window.addEventListener("keydown", handleEditorEscape);
    return () => window.removeEventListener("keydown", handleEditorEscape);
  }, []);

  useEffect(() => {
    const effectGeneration = ++historyEffectGenerationRef.current;
    if (!isLibraryEditor) return;
    const currentHistoryState = window.history.state;
    const existingGuard = historyGuardRef.current;
    const currentGuardToken = currentHistoryState?.worshipSyncLyricsEditorGuard;
    const hasSavedPreviousState = currentHistoryState &&
      Object.prototype.hasOwnProperty.call(currentHistoryState, "worshipSyncLyricsEditorPreviousState");
    const canReuseInMemoryGuard = Boolean(existingGuard && currentGuardToken === existingGuard.token);
    const canRecoverStoredGuard = !canReuseInMemoryGuard &&
      typeof currentGuardToken === "string" && currentGuardToken.startsWith("lyrics-editor-");
    const recoveredPreviousState = canRecoverStoredGuard
      ? hasSavedPreviousState
        ? currentHistoryState.worshipSyncLyricsEditorPreviousState
        : (() => {
            const state = currentHistoryState && typeof currentHistoryState === "object"
              ? { ...currentHistoryState }
              : {};
            delete state.worshipSyncLyricsEditorGuard;
            delete state.worshipSyncLyricsEditorPreviousState;
            return Object.keys(state).length ? state : null;
          })()
      : null;
    const guard = canReuseInMemoryGuard
      ? existingGuard!
      : canRecoverStoredGuard
        ? { token: currentGuardToken, url: window.location.href, state: recoveredPreviousState }
        : {
            token: `lyrics-editor-${Date.now()}-${Math.random().toString(36).slice(2)}`,
            url: window.location.href,
            state: currentHistoryState,
        };
    historyGuardRef.current = guard;
    historyExitStartedRef.current = false;
    const guardedState = {
      ...(guard.state && typeof guard.state === "object" ? guard.state as Record<string, unknown> : {}),
      worshipSyncLyricsEditorGuard: guard.token,
      worshipSyncLyricsEditorPreviousState: guard.state,
    };
    if (!canReuseInMemoryGuard && !canRecoverStoredGuard) window.history.pushState(guardedState, "", guard.url);
    const handlePopState = () => {
      if (historyExitStartedRef.current || window.history.state?.worshipSyncLyricsEditorGuard === guard.token) return;
      if (hasPendingChangesRef.current || saveInFlightRef.current || recoveryActionInFlightRef.current) {
        window.history.pushState(guardedState, "", guard.url);
      } else {
        historyGuardRef.current = null;
        historyExitStartedRef.current = true;
      }
      closeEditorRef.current();
    };
    window.addEventListener("popstate", handlePopState);
    let cancelled = false;
    let backListener: { remove: () => Promise<void> } | undefined;
    void import("@capacitor/app").then(({ App }) => App.addListener("backButton", () => {
      if (nestedOverlayOpenRef.current) dispatchNativeBackAsEscape();
      else closeEditorRef.current();
    })).then((listener) => {
      if (cancelled) void listener.remove();
      else backListener = listener;
    }).catch(() => undefined);
    return () => {
      cancelled = true;
      window.removeEventListener("popstate", handlePopState);
      void backListener?.remove();
      queueMicrotask(() => {
        // Strict Mode can install a replacement listener before this cleanup microtask runs.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        if (historyEffectGenerationRef.current !== effectGeneration) return;
        if (historyGuardRef.current?.token !== guard.token ||
            window.history.state?.worshipSyncLyricsEditorGuard !== guard.token) return;
        historyGuardRef.current = null;
        historyExitStartedRef.current = true;
        window.history.back();
      });
    };
  }, [isLibraryEditor]);

  const handleKeepLocalEdits = useCallback(() => {
    dispatch(keepLocalItemChanges());
  }, [dispatch]);

  const handleReloadRemote = useCallback((onlyIfClean = false) => {
    if (onlyIfClean && acceptedLocalDraftRef.current) return;
    const remoteItem = pendingRemoteItemRef.current;
    const activeItemId = currentItemIdRef.current;
    if (!remoteItem || remoteItem._id !== activeItemId) return;
    pendingRemoteAdoptionRef.current = { itemId: remoteItem._id, revision: remoteItem._rev };
    dispatch(applyPendingRemoteItem(onlyIfClean || undefined, true));
  }, [dispatch]);

  useEffect(() => {
    if (isLibraryEditor) return;
    if (isLyricsEditorOpen && hasRemoteUpdate && !hasPendingUpdate && !hasPendingChanges &&
      controllerItem.remoteUpdateReason !== "song-recovery-discard-failed") {
      handleReloadRemote(true);
      return;
    }

    if (!isLyricsEditorOpen || !hasRemoteUpdate) {
      if (remoteUpdateToastIdRef.current && removeToast) {
        removeToast(remoteUpdateToastIdRef.current);
        remoteUpdateToastIdRef.current = null;
      }
      return;
    }

    if (remoteUpdateToastIdRef.current || !showToast || !removeToast) return;

    let conflictMessage = `Someone else updated this ${itemTypeLabel}.`;
    if (controllerItem.remoteUpdateReason === "song-version-transition") {
      conflictMessage = "This song was migrated while it was open. Copy any draft changes before reloading the current version.";
    } else if (controllerItem.remoteUpdateReason === "song-recovery-discard-failed") {
      conflictMessage = "We couldn't save that choice. Your song draft is still safe; try again.";
    }
    remoteUpdateToastIdRef.current = showToast({
      message: conflictMessage,
      variant: controllerItem.remoteUpdateReason === "song-recovery-discard-failed" ? "error" : "info",
      persist: true,
      showCloseButton: false,
      children: (toastId) => (
        <div className="mt-2 flex gap-2">
          <Button
            variant="primary"
            className="text-sm"
            onClick={() => {
              handleKeepLocalEdits();
              removeToast(toastId);
              remoteUpdateToastIdRef.current = null;
            }}
          >
            {controllerItem.remoteUpdateReason === "song-version-transition" ? "Keep Draft Open" : "Keep Editing Mine"}
          </Button>
          <Button
            variant="cta"
            className="text-sm"
            onClick={() => {
              handleReloadRemote();
              removeToast(toastId);
              remoteUpdateToastIdRef.current = null;
            }}
          >
            {controllerItem.remoteUpdateReason === "song-version-transition" ? "Reload Migrated Song" : "Use Their Changes"}
          </Button>
        </div>
      ),
    });
  }, [
    handleKeepLocalEdits,
    handleReloadRemote,
    hasRemoteUpdate,
    controllerItem.remoteUpdateReason,
    hasPendingChanges,
    hasPendingUpdate,
    itemTypeLabel,
    isLibraryEditor,
    isLyricsEditorOpen,
    removeToast,
    showToast,
  ]);

  useEffect(() => {
    return () => {
      if (remoteUpdateToastIdRef.current && removeToast) {
        removeToast(remoteUpdateToastIdRef.current);
        remoteUpdateToastIdRef.current = null;
      }
    };
  }, [removeToast]);

  const handleImportSections = useCallback(
    (sections: FormattedLyricsType[]) => {
      if (sections.length === 0) return;

      const importedSections = sections.map((section) => ({
        type: section.type,
        name: "",
        words: section.words,
        slideSpan: 1,
        id: generateRandomId(),
      }));
      const importedSectionIds = importedSections.map(({ id }) => id);

      updateFormattedLyricsAndSongOrder(
        [
          ...localFormattedLyrics,
          ...importedSections,
        ],
        addNewSectionsToSongOrder
          ? { appendSectionIdsToSongOrder: importedSectionIds }
          : { preserveEmptySongOrder: true },
      );
      setSelectedSectionId(importedSections[0].id);
      setPendingFocusSectionId(importedSections[0].id);
      setRecentlyMovedSectionId(null);
      setShowImportDrawer(false);
    },
    [
      addNewSectionsToSongOrder,
      localFormattedLyrics,
      updateFormattedLyricsAndSongOrder,
    ],
  );

  const onClose = handleCloseWithConfirmation;

  const restoreRecovery = useCallback((record: SongLibraryEditRecovery) => {
    if (!recoveryOwner || record.itemId !== librarySongId || record.baselineSong._id !== librarySongId ||
      record.owner.scopeId !== recoveryOwner.scopeId || record.owner.databaseKey !== recoveryOwner.databaseKey ||
      record.owner.churchId !== recoveryOwner.churchId || record.owner.accountId !== recoveryOwner.accountId) {
      setSaveErrorMessage("This recovery copy belongs to a different song library. Keep it and reopen the song in its original account.");
      return;
    }
    libraryBaselineSongRef.current = record.baselineSong;
    recoverySessionIdRef.current = record.id;
    recoveryRevisionsByIdRef.current.set(record.id, record.revision);
    recoverySessionGenerationRef.current += 1;
    recoveryTerminalRef.current = "active";
    draftRevisionRef.current += 1;
    setActiveRecoveryId(record.id);
    const restoredArrangements = ensureArrangementIds(record.arrangements);
    setLocalArrangements(restoredArrangements);
    setLocalSelectedArrangementId(
      restoredArrangements.some(({ id }) => id === record.editingArrangementId)
        ? record.editingArrangementId
        : restoredArrangements[0]?.id ?? null,
    );
    setLocalDefaultArrangementId(
      restoredArrangements.some(({ id }) => id === record.defaultArrangementId)
        ? record.defaultArrangementId
        : restoredArrangements[0]?.id ?? null,
    );
    setLocalSongMetadata(record.songMetadata);
    setPendingSongV2Write(record.pendingSongV2Write ?? null);
    setPartialWritePending(Boolean(record.pendingSongV2Write));
    setHasArrangementChanges(true);
    baselineSelectedArrangementIdRef.current =
      record.baselineSong.arrangements[record.baselineSong.selectedArrangement ?? 0]?.id ?? null;
    setIsRecoveryPickerOpen(false);
    setRecoveryFeedback("saved");
    setSaveFeedback("idle");
  }, [librarySongId, recoveryOwner]);

  const loadCurrentConflictSong = useCallback(async () => {
    const baseline = libraryBaselineSongRef.current;
    const activeOwner = getActiveContentDatabaseOwner();
    if (!db || !baseline || !recoveryOwner || !activeOwner ||
      activeOwner.scopeId !== recoveryOwner.scopeId ||
      activeOwner.databaseKey !== recoveryOwner.databaseKey ||
      activeOwner.churchId !== recoveryOwner.churchId ||
      activeOwner.accountId !== recoveryOwner.accountId) {
      setSaveErrorMessage("The song library context changed. Keep your draft and reopen the song to review the current version.");
      return;
    }
    setIsLoadingConflictSong(true);
    try {
      const current = await loadSong(db, baseline._id);
      const latestOwner = getActiveContentDatabaseOwner();
      if (latestOwner?.scopeId !== recoveryOwner.scopeId ||
        latestOwner.databaseKey !== recoveryOwner.databaseKey ||
        latestOwner.churchId !== recoveryOwner.churchId ||
        latestOwner.accountId !== recoveryOwner.accountId) {
        throw new Error("The active song library changed while the version was loading.");
      }
      setConflictCurrentSong(current);
    } catch (error) {
      setSaveErrorMessage(error instanceof Error ? error.message : "Could not load the current saved song.");
    } finally {
      setIsLoadingConflictSong(false);
    }
  }, [db, recoveryOwner]);

  const loadCurrentConflictSongIntoEditor = useCallback(async () => {
    if (!conflictCurrentSong || recoveryActionInFlightRef.current || saveInFlightRef.current) return;
    recoveryActionInFlightRef.current = true;
    setIsRecoveryActionPending(true);
    try {
      if (hasPendingChanges && !(await saveRecoveryDraft())) {
        setSaveErrorMessage("The current song version was not loaded because the draft recovery copy could not be confirmed.");
        return;
      }
      recoveryTerminalRef.current = "draft-protected";
      await recoveryWriteQueueRef.current;
      libraryBaselineSongRef.current = conflictCurrentSong;
      lastLibraryPropSignatureRef.current = latestLibrarySongSignatureRef.current;
      resetLocalEditorState(
        conflictCurrentSong.arrangements,
        conflictCurrentSong.selectedArrangement ?? 0,
        conflictCurrentSong.songMetadata,
      );
      // The previous draft stays under its own recovery id and remains available
      // for an explicit restore; this editor starts a fresh draft session.
      setActiveRecoveryId(null);
      recoverySessionIdRef.current = null;
      setPendingSongV2Write(null);
      setPartialWritePending(false);
      setConflictCurrentSong(null);
      setIsConflictReviewOpen(false);
      setSaveFeedback("idle");
      setSaveErrorMessage(null);
      setRecoveryFeedback("saved");
      recoverySessionGenerationRef.current += 1;
      recoveryTerminalRef.current = "active";
      draftRevisionRef.current += 1;
    } catch (error) {
      recoveryTerminalRef.current = "active";
      setSaveErrorMessage(error instanceof Error ? error.message : "The current song version could not be loaded.");
    } finally {
      recoveryActionInFlightRef.current = false;
      setIsRecoveryActionPending(false);
    }
  }, [conflictCurrentSong, hasPendingChanges, resetLocalEditorState, saveRecoveryDraft]);

  const discardRecovery = useCallback(async (record: SongLibraryEditRecovery) => {
    if (!recoveryOwner || recoveryActionInFlightRef.current || saveInFlightRef.current) return;
    recoveryActionInFlightRef.current = true;
    setIsRecoveryActionPending(true);
    try {
      const removed = await deleteSongLibraryEditRecovery(record.id, recoveryOwner, record.revision);
      if (!removed) throw new Error("This recovery copy changed in another WorshipSync window. Refresh the recovery list and try again.");
      const remaining = recoveries.filter(({ id }) => id !== record.id);
      recoveryRevisionsByIdRef.current.delete(record.id);
      setRecoveries(remaining);
      if (remaining.length === 0) setIsRecoveryPickerOpen(false);
      setIsDiscardRecoveryOpen(false);
      setRecoveryDiscardTarget(null);
    } catch (error) {
      setRecoveryFeedback("error");
      setSaveErrorMessage(error instanceof Error ? error.message : "Could not remove this recovery copy.");
      const latest = await listSongLibraryEditRecoveries(recoveryOwner, record.itemId).catch(() => null);
      if (latest) setRecoveries(latest);
    } finally {
      recoveryActionInFlightRef.current = false;
      setIsRecoveryActionPending(false);
    }
  }, [recoveries, recoveryOwner]);

  const discardActiveDraftAndClose = async () => {
    if (saveInFlightRef.current || closeActionInFlightRef.current || recoveryActionInFlightRef.current) return;
    if (!isLibraryEditor) {
      handleConfirmAction();
      return;
    }
    closeActionInFlightRef.current = true;
    setIsRecoveryActionPending(true);
    recoveryTerminalRef.current = "discarding";
    try {
      await recoveryWriteQueueRef.current;
      const recoveryId = activeRecoveryId ?? recoverySessionIdRef.current;
      if (recoveryId && recoveryOwner) {
        const revision = recoveryRevisionsByIdRef.current.get(recoveryId);
        const removed = revision !== undefined && await deleteSongLibraryEditRecovery(recoveryId, recoveryOwner, revision);
        if (!removed) {
          throw new Error("This recovery copy changed in another window. Keep editing and review the newer recovery before discarding.");
        }
        recoveryRevisionsByIdRef.current.delete(recoveryId);
        setRecoveries((current) => current.filter(({ id }) => id !== recoveryId));
      }
      recoveryTerminalRef.current = "discarded";
      recoverySessionGenerationRef.current += 1;
      handleConfirmAction();
    } catch (error) {
      recoveryTerminalRef.current = "active";
      setRecoveryFeedback("conflict");
      setSaveErrorMessage(error instanceof Error ? error.message : "Could not discard this recovery copy.");
      if (recoveryOwner && librarySongId) {
        const latest = await listSongLibraryEditRecoveries(recoveryOwner, librarySongId).catch(() => null);
        if (latest) {
          setRecoveries(latest);
          setIsRecoveryPickerOpen(latest.length > 0);
        }
      }
    } finally {
      closeActionInFlightRef.current = false;
      setIsRecoveryActionPending(false);
    }
  };

  const saveDraftAndClose = async () => {
    if (!isLibraryEditor || saveInFlightRef.current || closeActionInFlightRef.current || recoveryActionInFlightRef.current) return;
    closeActionInFlightRef.current = true;
    setIsRecoveryActionPending(true);
    try {
      if (hasPendingChanges && !(await saveRecoveryDraft())) {
        setSaveErrorMessage("WorshipSync could not confirm the recovery copy. Keep editing and try again.");
        return;
      }
      recoveryTerminalRef.current = "draft-protected";
      await recoveryWriteQueueRef.current;
      setShowConfirmModal(false);
      setPendingAction(null);
      closeLibraryEditor();
    } finally {
      closeActionInFlightRef.current = false;
      setIsRecoveryActionPending(false);
    }
  };

  const save = async () => {
    if (saveInFlightRef.current || isSaving || (isLibraryEditor && !canSaveToLibrary)) return;
    const _arrangements = [...localArrangements];

    _arrangements[localSelectedArrangement] = {
      ..._arrangements[localSelectedArrangement],
      formattedLyrics: [...localFormattedLyrics],
    };

    const persistedSelectedArrangement = isLibraryEditor ? defaultArrangementIndex : localSelectedArrangement;
    const baselineSong = isLibraryEditor ? libraryBaselineSongRef.current ?? librarySong : null;
    if (isLibraryEditor && !baselineSong) return;
    const formattedItem = formatSong({
      ...(isLibraryEditor ? baselineSong! : controllerItem),
      ...(isLibraryEditor ? {} : item),
      arrangements: _arrangements,
      selectedArrangement: persistedSelectedArrangement,
      selectedSlide: isLibraryEditor ? 1 : controllerItem.selectedSlide,
      selectedBox: isLibraryEditor ? 1 : controllerItem.selectedBox,
    });
    const submittedDraftRevision = draftRevisionRef.current;

    if (isLibraryEditor) {
      if (!onSaveLyrics) return;
      const submittedArrangements = JSON.parse(
        JSON.stringify(formattedItem.arrangements),
      ) as Arrangment[];
      const submittedSongMetadata = localSongMetadata === undefined
        ? undefined
        : JSON.parse(JSON.stringify(localSongMetadata)) as SongMetadata;
      const submittedDefaultArrangementId =
        formattedItem.arrangements[persistedSelectedArrangement]?.id ?? null;
      saveInFlightRef.current = true;
      onSavePendingChange?.(true);
      setIsSaving(true);
      setDismissBlockedMessage(null);
      setSaveFeedback("idle");
      setSaveErrorMessage(null);
      try {
        if (hasPendingChanges && recoveryOwner && !(await saveRecoveryDraft())) {
          setSaveFeedback("error");
          setSaveErrorMessage("WorshipSync could not confirm a local recovery copy, so this save was not started. Try again while the draft is open.");
          return;
        }
        const savedSong = await onSaveLyrics({
          baselineSong: baselineSong!,
          arrangements: formattedItem.arrangements,
          selectedArrangement: persistedSelectedArrangement,
          songMetadata: localSongMetadata,
          pendingSongV2Write: pendingSongV2Write ?? undefined,
          contentOwner: recoveryOwner,
        });
        if (!savedSong) {
          throw new Error("The song was saved in another workspace state. Reopen it to confirm the current version.");
        }
        libraryBaselineSongRef.current = savedSong;
        lastLibraryPropSignatureRef.current = latestLibrarySongSignatureRef.current;

        const draftChangedAfterStart = draftRevisionRef.current !== submittedDraftRevision;
        const latestDraft = latestEditorDraftRef.current;
        const savedArrangements = ensureArrangementIds(savedSong.arrangements);
        const acknowledgedArrangements = draftChangedAfterStart
          ? ensureArrangementIds(rebaseSongEditorDraft(
            submittedArrangements,
            latestDraft.arrangements,
            savedArrangements,
          ))
          : savedArrangements;
        const savedDefaultArrangementId =
          savedArrangements[savedSong.selectedArrangement ?? 0]?.id ??
          savedArrangements[0]?.id ?? null;
        const defaultArrangementChangedAfterStart =
          draftChangedAfterStart &&
          latestDraft.defaultArrangementId !== submittedDefaultArrangementId;
        const nextDefaultArrangementId = defaultArrangementChangedAfterStart &&
          acknowledgedArrangements.some(({ id }) => id === latestDraft.defaultArrangementId)
          ? latestDraft.defaultArrangementId
          : savedDefaultArrangementId;
        const selectedDraftId = latestDraft.selectedArrangementId;
        const selectedDraftStillExists = Boolean(selectedDraftId &&
          acknowledgedArrangements.some(({ id }) => id === selectedDraftId));
        const defaultStillExists = Boolean(nextDefaultArrangementId &&
          acknowledgedArrangements.some(({ id }) => id === nextDefaultArrangementId));
        let nextSelectedArrangementId = acknowledgedArrangements[0]?.id ?? null;
        if (defaultStillExists && nextDefaultArrangementId) nextSelectedArrangementId = nextDefaultArrangementId;
        if (selectedDraftStillExists && selectedDraftId) nextSelectedArrangementId = selectedDraftId;
        const acknowledgedSongMetadata = draftChangedAfterStart
          ? rebaseSongEditorDraft(
            submittedSongMetadata,
            latestDraft.songMetadata,
            savedSong.songMetadata,
          )
          : savedSong.songMetadata;
        const newerDraftRemains = !isEqual(acknowledgedArrangements, savedArrangements) ||
          !isEqual(acknowledgedSongMetadata ?? null, savedSong.songMetadata ?? null) ||
          nextDefaultArrangementId !== savedDefaultArrangementId;

        setLocalArrangements(acknowledgedArrangements);
        setLocalSelectedArrangementId(nextSelectedArrangementId);
        setLocalDefaultArrangementId(nextDefaultArrangementId);
        setLocalSongMetadata(acknowledgedSongMetadata);
        baselineSelectedArrangementIdRef.current = savedDefaultArrangementId;
        setHasArrangementChanges(!isEqual(acknowledgedArrangements, savedArrangements));
        acceptedLocalDraftRef.current = newerDraftRemains;
        setSaveFeedback("saved");
        setPartialWritePending(false);
        setPendingSongV2Write(null);
        setSaveErrorMessage(null);
        const recoveryIdToClear = activeRecoveryId ?? recoverySessionIdRef.current;
        await recoveryWriteQueueRef.current;
        if (newerDraftRemains) {
          recoveryTerminalRef.current = "active";
        } else if (recoveryOwner && recoveryIdToClear) {
          recoveryTerminalRef.current = "saved";
          try {
            const revision = recoveryRevisionsByIdRef.current.get(recoveryIdToClear);
            const removed = revision !== undefined && await deleteSongLibraryEditRecovery(recoveryIdToClear, recoveryOwner, revision);
            if (removed) {
              setRecoveries((current) => current.filter(({ id }) => id !== recoveryIdToClear));
              setActiveRecoveryId(null);
              recoverySessionIdRef.current = null;
              recoveryRevisionsByIdRef.current.delete(recoveryIdToClear);
              recoverySessionGenerationRef.current += 1;
              setRecoveryFeedback("idle");
            } else {
              setRecoveryFeedback("conflict");
              const currentRecoveries = await listSongLibraryEditRecoveries(recoveryOwner, baselineSong!._id);
              setRecoveries(currentRecoveries);
              setIsRecoveryPickerOpen(currentRecoveries.length > 0);
            }
          } catch (error) {
            setRecoveryFeedback("conflict");
            console.error("Song saved, but its recovery copy could not be cleared:", error);
            setSaveErrorMessage("Saved on this device. The older recovery copy could not be cleared; review it before restoring.");
            const currentRecoveries = await listSongLibraryEditRecoveries(recoveryOwner, baselineSong!._id).catch(() => null);
            if (currentRecoveries) {
              setRecoveries(currentRecoveries);
              setIsRecoveryPickerOpen(currentRecoveries.length > 0);
            }
          }
        } else {
          recoveryTerminalRef.current = "saved";
          recoverySessionGenerationRef.current += 1;
        }
      } catch (error) {
        console.error("Error saving song lyrics:", error);
        setSaveFeedback("error");
        const errorStatus = typeof error === "object" && error !== null && "status" in error
          ? Number((error as { status?: unknown }).status)
          : undefined;
        const errorCode = typeof error === "object" && error !== null && "code" in error
          ? String((error as { code?: unknown }).code)
          : "";
        const isConflict = errorStatus === 409 || errorCode === "LEGACY_SONG_CONCURRENT_EDIT" ||
          errorCode === "SONG_V2_VERSION_TRANSITION" || errorCode === "SONG_V2_RECOVERY_INTENT_MISMATCH";
        const progress = typeof error === "object" && error !== null && "progress" in error
          ? (error as { progress?: { written?: unknown[]; created?: unknown[]; deleted?: unknown[]; uncertain?: unknown[] } }).progress
          : undefined;
        const partiallyWritten = Boolean(progress && (
          (progress.written?.length ?? 0) + (progress.created?.length ?? 0) +
          (progress.deleted?.length ?? 0) + (progress.uncertain?.length ?? 0) > 0
        ));
        if (isConflict) {
          setPartialWritePending(Boolean(pendingSongV2Write));
          setIsConflictReviewOpen(true);
          setConflictCurrentSong(null);
          setSaveErrorMessage("Another edit changed this song. Your changes are still here. Review the current saved version before choosing what to do.");
        } else if (partiallyWritten) {
          setPartialWritePending(true);
          setSaveErrorMessage("Some song changes may have been saved on this device, but the save did not finish. Your draft is still protected. Review the saved song before retrying.");
          if (error instanceof SongV2WriteError && error.status !== 409) {
            const resumeRecord = {
              ...serializeSongV2WriteError(error),
              editIntentSignature: getSongLibraryEditIntentSignature({
                arrangements: formattedItem.arrangements,
                selectedArrangement: persistedSelectedArrangement,
                songMetadata: localSongMetadata,
              }),
              editBaselineSignature: getSongLibraryBaselineSignature(baselineSong!),
              ownerIdentity: getSongLibraryEditOwnerIdentity(recoveryOwner),
            };
            setPendingSongV2Write(resumeRecord);
            const recoverySaved = await saveRecoveryDraft(resumeRecord);
            if (!recoverySaved) {
              setRecoveryFeedback("error");
              setSaveErrorMessage("The interrupted save could not be added to the recovery copy. Keep this editor open and try again.");
            }
          }
        } else {
          setPartialWritePending(false);
          setSaveErrorMessage(error instanceof Error ? error.message : "Could not save this song. Your edits are still here.");
        }
      } finally {
        saveInFlightRef.current = false;
        setIsSaving(false);
        onSavePendingChange?.(false);
      }
      return;
    }

    dispatch(setIsLyricsEditorOpen(false));
    dispatch(
      updateArrangements({
        arrangements: formattedItem.arrangements,
        selectedArrangement: localSelectedArrangement,
      })
    );
    dispatch(setSongMetadata(localSongMetadata));
  };

  const selectArrangement = (arrangementId: string) => {
    if (!canEditSession || isSaving || partialWritePending) return;
    if (!localArrangements.some(({ id }) => id === arrangementId)) return;
    if (hasPendingChanges) draftRevisionRef.current += 1;
    setLocalSelectedArrangementId(arrangementId);
    setSaveFeedback("idle");
    setSelectedSectionId(null);
  };

  const chooseDefaultArrangement = (arrangementId: string) => {
    if (!canEditSession || isSaving || partialWritePending) return;
    if (arrangementId === localDefaultArrangementId) return;
    beginRecoverySessionForNewEdits();
    draftRevisionRef.current += 1;
    setLocalDefaultArrangementId(arrangementId);
    setSaveFeedback("idle");
  };

  const selectSongOrderOccurrence = (index: number) => {
    setSelectedSongOrderIndex(index);
    setCrossHighlightSource("songOrder");
    const occurrence = songOrder[index];
    const section = localFormattedLyrics.find(({ name }) => name === occurrence?.name);
    if (section) setSelectedSectionId(section.id);
  };

  const openAddArrangement = () => {
    if (!canEditSession || isSaving || partialWritePending) return;
    if (!isMobile) {
      const rect = addArrangementButtonRef.current?.getBoundingClientRect();
      if (rect) {
        const width = 360;
        setAddArrangementPosition({
          x: Math.max(8, Math.min(rect.right + 8, window.innerWidth - width - 8)),
          y: rect.top,
        });
      }
    }
    setIsArrangementManagerOpen(false);
    setAddArrangementOpen(true);
  };

  const arrangementCreationFields = (
    <div className="flex min-h-0 flex-col gap-3">
      <Input
        label="Arrangement name"
        value={newArrangementName}
        onChange={(value) => setNewArrangementName(value as string)}
        className="text-base"
        spellCheck
        autoCorrect="off"
      />
      <TextArea
        label="Paste lyrics"
        description="These lyrics create a new arrangement and leave the other arrangements unchanged."
        value={newArrangementLyrics}
        onChange={(value) => setNewArrangementLyrics(value as string)}
        textareaClassName="min-h-40 rounded-md text-base"
        spellCheck
        autoCorrect="off"
      />
      <Button
        variant="primary"
        className=" w-full justify-center"
        disabled={!canEditSession || !newArrangementName.trim() || isSaving || partialWritePending}
        onClick={() => {
          handleAddNewArrangement(newArrangementName.trim(), newArrangementLyrics);
          setAddArrangementOpen(false);
          setNewArrangementName("");
          setNewArrangementLyrics("");
        }}
      >
        Create arrangement
      </Button>
    </div>
  );

  const renderArrangementList = (compact = false) => (
    <ul className={cn(
      "scrollbar-variable flex min-h-0 flex-col gap-2 overflow-y-auto",
      compact ? "max-h-[55vh]" : "flex-1",
    )}>
      {localArrangements.map((arrangement, index) => (
        <Arrangement
          key={arrangement.id || `arrangement-${index}`}
          index={index}
          isSelected={arrangement.id === localSelectedArrangementId}
          isDefault={isLibraryEditor && arrangement.id === localDefaultArrangementId}
          onSetDefault={isLibraryEditor
            ? () => chooseDefaultArrangement(arrangement.id || "")
            : undefined}
          disabled={!canEditSession || isSaving || partialWritePending}
          setSelectedArrangement={(arrangementId) => {
            const targetId = arrangementId ?? arrangement.id;
            if (targetId) selectArrangement(targetId);
            if (compact) setIsArrangementManagerOpen(false);
          }}
          arrangement={arrangement}
          setLocalArrangements={updateLocalArrangements}
          localArrangements={localArrangements}
        />
      ))}
    </ul>
  );

  const renderLyricBoxes = () => (
    <LyricBoxes
      formattedLyrics={localFormattedLyrics}
      reformatLyrics={updateFormattedLyricsAndSongOrder}
      setFormattedLyrics={updateFormattedLyrics}
      availableSections={availableSections}
      onFormattedLyricsDelete={onFormattedLyricsDelete}
      isMobile={isMobile || false}
      selectedSectionId={selectedSectionId}
      linkedSongOrderName={songOrder[selectedSongOrderIndex]?.name ?? null}
      recentlyMovedSectionId={recentlyMovedSectionId}
      focusSectionId={pendingFocusSectionId}
      onMovedSectionTracked={(sectionId) =>
        setRecentlyMovedSectionId((currentId) => currentId === sectionId ? null : currentId)
      }
      onSectionSelect={(id) => {
        setSelectedSectionId(id);
        setCrossHighlightSource("lyricBox");
      }}
    />
  );

  return (
    <ErrorBoundary>
      <div
        data-testid="lyrics-editor-surface"
        className={cn(
          "bg-homepage-canvas text-white flex h-full max-h-[100dvh] w-full flex-col overflow-hidden lg:border-r-2 border-gray-500",
          isLibraryEditor ? "absolute inset-0 z-[70]" : "absolute inset-0 z-30",
        )}
        style={{ paddingTop: "var(--app-safe-area-top)" }}
      >
        <header className="flex shrink-0 flex-col border-b border-white/20 bg-black/60">
          <div className="flex min-h-12 items-center gap-2 px-2">
            <div className="max-lg:hidden flex shrink-0 items-center gap-1">
              <Button
                variant="tertiary"
                className="min-h-10 min-w-10 justify-center p-0"
                svg={ZoomOut}
                title="Zoom out"
                aria-label="Zoom out lyrics density"
                disabled={formattedLyricsPerRow >= lyricsDensityMax}
                onClick={() => setLyricsDensity(formattedLyricsPerRow + 1)}
              />
              <div className="w-36 shrink-0">
                <Slider
                  className="w-full"
                  value={[lyricsDensitySliderValue]}
                  min={lyricsDensityMin}
                  max={lyricsDensityMax}
                  step={1}
                  onValueChange={(value: number[]) => {
                    const raw = value[0];
                    if (raw == null) return;
                    setLyricsDensity(lyricsDensityMax + lyricsDensityMin - raw);
                  }}
                  aria-label="Lyrics section density"
                />
              </div>
              <Button
                variant="tertiary"
                className="min-h-10 min-w-10 justify-center p-0"
                svg={ZoomIn}
                title="Zoom in"
                aria-label="Zoom in lyrics density"
                disabled={formattedLyricsPerRow <= lyricsDensityMin}
                onClick={() => setLyricsDensity(formattedLyricsPerRow - 1)}
              />
            </div>
            <div className="mx-auto min-w-0 text-center">
              <p className="truncate font-semibold text-lg" title={item.name}>{item.name}</p>
              {!isMobile ? <p className="truncate text-xs text-gray-400">{arrangementName}</p> : null}
            </div>
            <Button
              type="button"
              variant="tertiary"
              svg={X}
              aria-label="Close lyrics editor"
              title="Close lyrics editor"
              disabled={isSaving}
              onClick={onClose}
            />
          </div>
          {isMobile ? (
            <div className="flex flex-col gap-1 border-t border-white/10 px-3 py-1.5">
              <div className="flex items-end gap-2">
                <Select
                  id="lyrics-editor-arrangement-select"
                  className="min-w-0 flex-1"
                  label="Arrangement to edit"
                  labelFontSize="text-xs"
                  labelClassName="text-gray-300"
                  value={localSelectedArrangementId ?? ""}
                  options={localArrangements.map((arrangement, index) => ({
                    value: arrangement.id || `arrangement-${index}`,
                    label: `${arrangement.name}${arrangement.id === localDefaultArrangementId ? " - Default" : ""}`,
                    textValue: arrangement.name,
                  }))}
                  onChange={selectArrangement}
                  backgroundColor="bg-gray-900"
                  contentBackgroundColor="bg-gray-900"
                  textColor="text-white"
                  contentTextColor="text-white"
                />
                <Button
                  type="button"
                  variant="secondary"
                  className=" shrink-0 justify-center px-2 text-xs"
                  onClick={() => setIsArrangementManagerOpen(true)}
                  aria-label="Manage arrangements"
                  title="Manage arrangements"
                >
                  Manage
                </Button>
                <Button
                  variant="cta"
                  className=" shrink-0 justify-center gap-1 px-2 text-xs"
                  svg={isSaving ? undefined : Save}
                  isLoading={isSaving}
                  disabled={!canSaveToLibrary || isSaving || !hasPendingChanges}
                  onClick={() => void save()}
                  aria-label={saveActionAriaLabel}
                  title={saveActionAriaLabel}
                >
                  {saveActionLabel}
                </Button>
              </div>
              <div className="flex min-h-4 items-center justify-between gap-2 text-xs" aria-live="polite">
                {isLibraryEditor && localSelectedArrangementId !== localDefaultArrangementId ? (
                  <span className="min-w-0 truncate text-gray-400" title={`Default arrangement: ${localArrangements[defaultArrangementIndex]?.name ?? "None"}`}>
                    Editing a non-default arrangement · Default: {localArrangements[defaultArrangementIndex]?.name ?? "None"}
                  </span>
                ) : null}
                <span className={cn(
                  "min-w-0 text-right",
                  saveFeedback === "error" || recoveryFeedback === "error" || recoveryFeedback === "conflict"
                    ? "text-amber-200"
                    : "text-gray-300",
                )}>
                  {isLibraryEditor && ownerStatus === "changed"
                    ? "Song library changed. Reopen this song before editing."
                    : isLibraryEditor && ownerStatus === "unavailable"
                      ? "Song library unavailable. Your existing draft is read-only until it returns."
                      : !canEdit && hasPendingChanges
                        ? "Editing access changed · Draft retained"
                        : isSaving
                          ? "Saving"
                          : saveFeedback === "saved"
                            ? "Saved on this device"
                            : recoveryFeedback === "saving"
                              ? "Saving draft on this device"
                              : recoveryFeedback === "saved"
                                ? "Draft saved on this device"
                                : recoveryFeedback === "conflict"
                                  ? "Recovery changed in another window · Review draft"
                                  : recoveryFeedback === "error"
                                    ? "Recovery draft could not be saved"
                                    : hasPendingChanges
                                      ? "Unsaved changes"
                                      : ""}
                </span>
              </div>
              {saveFeedback === "error" && saveErrorMessage ? (
                <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-amber-200">
                  <p>{saveErrorMessage}</p>
                  {isConflictReviewOpen ? (
                    <Button variant="secondary" className="min-h-9" onClick={() => void loadCurrentConflictSong()} disabled={isLoadingConflictSong}>
                      {isLoadingConflictSong ? "Loading version..." : "Review current version"}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {recoveryFeedback === "error" ? (
                <p role="alert" className="text-xs text-amber-200">
                  Your edits are still open, but a recovery copy could not be confirmed. Keep this editor open or try again.
                </p>
              ) : null}
              {!canEdit ? (
                <p role="status" className="text-xs text-amber-100">
                  Editing access changed. Your current draft stays available on this device.
                </p>
              ) : null}
            </div>
          ) : null}
        </header>

        {workspaceSyncNotice ? (
          <p role="status" className="shrink-0 border-b border-amber-400/20 bg-amber-950/35 px-4 py-2 text-xs text-amber-100">
            {workspaceSyncNotice}
          </p>
        ) : null}
        {dismissBlockedMessage && !parentDismissBlocked ? (
          <p role="alert" className="shrink-0 border-b border-amber-400/20 bg-amber-950/45 px-4 py-2 text-sm text-amber-100">
            {dismissBlockedMessage}
          </p>
        ) : null}
        {parentDismissBlocked ? (
          <p role="alert" className="shrink-0 border-b border-amber-400/20 bg-amber-950/45 px-4 py-2 text-sm text-amber-100">
            This view tried to close while the editor had unfinished work. The editor will stay open so you can review or recover it.
          </p>
        ) : null}

        {isMobile ? (
          <div className="shrink-0 px-3 py-2">
            <Tabs
              value={mobilePanelTab}
              onValueChange={(next) => setMobilePanelTab(next as MobileLyricsEditorTab)}
              className="w-full gap-0"
            >
              <div className="overflow-hidden rounded-xl border border-gray-700 bg-gray-950">
                <TabsList variant="line" className={cn(lineTabsListShellClassName, "w-full")}>
                  <TabsTrigger value="lyrics" className={cn(lineTabsTriggerClassName, "flex-1")}>Lyrics</TabsTrigger>
                  <TabsTrigger value="order" className={cn(lineTabsTriggerClassName, "flex-1")}>Order</TabsTrigger>
                  <TabsTrigger value="preview" className={cn(lineTabsTriggerClassName, "flex-1")}>Preview</TabsTrigger>
                </TabsList>
              </div>
            </Tabs>
          </div>
        ) : null}

        <fieldset
          disabled={!canEditSession || isSaving || partialWritePending}
          aria-busy={isSaving || undefined}
          className={cn("m-0 flex min-h-0 min-w-0 flex-1 border-0 p-0", isMobile ? "px-3 pb-[var(--app-safe-area-bottom)]" : "")}
        >
          {isMobile ? (
            <main className="flex min-h-0 min-w-0 flex-1 flex-col">
              {mobilePanelTab === "lyrics" ? (
                <section className="flex min-h-0 flex-1 flex-col gap-2">
                  <LyricSectionTools
                    collapsible
                    isMobile
                    disabled={!canEditSession || isSaving || partialWritePending}
                    addNewSectionsToSongOrder={addNewSectionsToSongOrder}
                    onAddNewSectionsToSongOrderChange={setAddNewSectionsToSongOrder}
                    onAddEmptySection={handleAddEmptySection}
                    onOpenImportDrawer={() => setShowImportDrawer(true)}
                    onAddMultipleSections={handleAddMultipleSections}
                  />
                  <div className="min-h-0 flex-1 overflow-hidden rounded-lg">
                    {renderLyricBoxes()}
                  </div>
                </section>
              ) : mobilePanelTab === "order" ? (
                <section className="flex min-h-0 flex-1 flex-col">
                  <SongSections
                    songOrder={songOrder}
                    setSongOrder={updateSongOrder}
                    currentSections={currentSections}
                    selectedIndex={selectedSongOrderIndex}
                    onSelectedIndexChange={selectSongOrderOccurrence}
                    linkedSectionName={crossHighlightSource === "lyricBox" ? (selectedSection?.name ?? null) : null}
                  />
                </section>
              ) : (
                <section className="flex min-h-0 flex-1 flex-col">
                  <SectionPreview
                    selectedSection={selectedSection}
                    previewSlides={previewSlides}
                    isMinimized={false}
                    onMinimizeToggle={setIsPreviewMinimized}
                    mobile
                    slideIndex={mobilePreviewSlideIndex}
                    onSlideIndexChange={setMobilePreviewSlideIndex}
                  />
                </section>
              )}
            </main>
          ) : (
            <div className="flex min-h-0 min-w-0 flex-1 gap-4">
              <aside className="flex h-full min-h-0 min-w-0 max-w-64 flex-col gap-3 overflow-hidden pl-4 pt-4">
                <div className="shrink-0">
                  <LyricSectionTools
                    disabled={!canEditSession || isSaving || partialWritePending}
                    addNewSectionsToSongOrder={addNewSectionsToSongOrder}
                    onAddNewSectionsToSongOrderChange={setAddNewSectionsToSongOrder}
                    onAddEmptySection={handleAddEmptySection}
                    onOpenImportDrawer={() => setShowImportDrawer(true)}
                    onAddMultipleSections={handleAddMultipleSections}
                  />
                </div>
                <div className="flex shrink-0 items-center justify-between gap-2">
                  <h3 className="text-base font-semibold text-gray-100">Arrangements</h3>
                  <Button
                    ref={addArrangementButtonRef}
                    type="button"
                    variant="tertiary"
                    svg={Plus}
                    color="#22d3ee"
                    truncate
                    iconSize="sm"
                    className="min-h-10 rounded-md border border-gray-500 px-2 py-1 text-xs"
                    disabled={!canEditSession || isSaving || partialWritePending}
                    onClick={openAddArrangement}
                  >
                    Add new
                  </Button>
                </div>
                {renderArrangementList()}
              </aside>
              <section className="flex min-h-0 min-w-0 flex-1 flex-col pr-4 pt-4">
                <h2 className="mb-2 shrink-0 text-center text-2xl font-semibold">{arrangementName}</h2>
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                  <div className={cn(
                    "min-h-0 flex-1 overflow-hidden",
                    selectedSectionIndex !== null && "min-h-56",
                    selectedSectionIndex !== null && !isPreviewMinimized && "max-h-[75%]",
                  )}>
                    {renderLyricBoxes()}
                  </div>
                  {selectedSectionIndex !== null ? (
                    <SectionPreview
                      selectedSection={selectedSection}
                      previewSlides={previewSlides}
                      isMinimized={isPreviewMinimized}
                      onMinimizeToggle={setIsPreviewMinimized}
                    />
                  ) : null}
                </div>
              </section>
              <section className="mr-4 flex min-h-0 max-w-56 shrink-0 flex-col gap-3 pt-4 pb-3">
                <SongSections
                  songOrder={songOrder}
                  setSongOrder={updateSongOrder}
                  currentSections={currentSections}
                  selectedIndex={selectedSongOrderIndex}
                  onSelectedIndexChange={selectSongOrderOccurrence}
                  linkedSectionName={crossHighlightSource === "lyricBox" ? (selectedSection?.name ?? null) : null}
                />
                <div className="mt-auto flex justify-end gap-2 border-t border-gray-600 pt-3">
                  <Button
                    variant="secondary"
                    className="min-h-9 min-w-0 flex-1 justify-center gap-1 px-2 py-1 text-xs leading-tight"
                    svg={X}
                    iconSize="sm"
                    onClick={onClose}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="cta"
                    className="min-h-9 min-w-0 flex-1 justify-center gap-1 px-2 py-1 text-xs leading-tight"
                    svg={Save}
                    iconSize="sm"
                    onClick={() => void save()}
                    disabled={!canSaveToLibrary || isSaving || (isLibraryEditor && !hasPendingChanges)}
                    aria-label={saveActionAriaLabel}
                    title={saveActionAriaLabel}
                  >
                    {saveActionLabel}
                  </Button>
                </div>
                {isLibraryEditor && saveFeedback === "saved" ? (
                  <p role="status" className="text-right text-xs text-emerald-200">Saved on this device</p>
                ) : null}
                {saveFeedback === "error" && saveErrorMessage ? (
                  <div role="alert" className="flex flex-col items-end gap-2 text-right text-xs text-amber-200">
                    <p>{saveErrorMessage}</p>
                    {isConflictReviewOpen ? (
                      <Button variant="secondary" className="min-h-9" onClick={() => void loadCurrentConflictSong()} disabled={isLoadingConflictSong}>
                        {isLoadingConflictSong ? "Loading version..." : "Review current version"}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
                {isLibraryEditor && hasPendingChanges && recoveryFeedback === "saved" ? (
                  <p role="status" className="text-right text-xs text-gray-300">Draft saved on this device</p>
                ) : null}
              </section>
            </div>
          )}
        </fieldset>

        <Modal
          isOpen={isArrangementManagerOpen}
          onClose={() => setIsArrangementManagerOpen(false)}
          title="Manage arrangements"
          size="md"
          contentPadding="p-3"
        >
          <div className="flex min-h-0 flex-col gap-3">
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm text-gray-300">
                {isLibraryEditor
                  ? "Choose one to edit. Setting a default changes what opens for the song."
                  : "Choose an arrangement to edit."}
              </p>
              <Button
                type="button"
                variant="primary"
                svg={Plus}
                className=" shrink-0 justify-center"
                disabled={!canEditSession || isSaving || partialWritePending}
                onClick={openAddArrangement}
              >
                New
              </Button>
            </div>
            {renderArrangementList(true)}
          </div>
        </Modal>

        {isMobile ? (
          <Modal
            isOpen={addArrangementOpen}
            onClose={() => {
              setAddArrangementOpen(false);
              setNewArrangementName("");
              setNewArrangementLyrics("");
            }}
            title="Create arrangement"
            size="md"
            contentClassName="max-h-[85dvh] overflow-y-auto"
          >
            {arrangementCreationFields}
          </Modal>
        ) : addArrangementOpen ? (
          <FloatingWindow
            ref={addArrangementWindowRef}
            title="Create arrangement"
            defaultWidth={360}
            autoHeight
            defaultHeight={480}
            defaultPosition={addArrangementPosition}
            onClose={() => {
              setAddArrangementOpen(false);
              setNewArrangementName("");
              setNewArrangementLyrics("");
            }}
          >
            {arrangementCreationFields}
          </FloatingWindow>
        ) : null}

        <Modal
          isOpen={showConfirmModal}
          onClose={handleCancelAction}
          title="Unsaved changes"
          size="sm"
          contentPadding="pt-0 pb-4 px-4"
          showCloseButton={false}
          busy={isRecoveryActionPending}
        >
          <p className="mb-6">
            {isLibraryEditor
              ? "Your edits have not been saved to the church song library. Save a draft on this device before leaving, or discard the edits."
              : "You have unsaved changes. Are you sure you want to discard them?"}
          </p>
          {saveErrorMessage ? <p role="alert" className="mb-4 text-sm text-amber-200">{saveErrorMessage}</p> : null}
          <div className="flex flex-wrap justify-center gap-3">
            <Button variant="secondary" disabled={isRecoveryActionPending} onClick={handleCancelAction} className=" text-base">Keep editing</Button>
            {isLibraryEditor ? (
              <Button
                variant="primary"
                className=" text-base"
                disabled={isRecoveryActionPending}
                onClick={() => void saveDraftAndClose()}
              >
                {isRecoveryActionPending ? "Saving draft..." : "Save draft and close"}
              </Button>
            ) : null}
            <Button
              variant="destructive"
              disabled={isRecoveryActionPending}
              onClick={() => void discardActiveDraftAndClose()}
              className=" text-base"
            >
              {isRecoveryActionPending ? "Discarding..." : "Discard edits"}
            </Button>
          </div>
        </Modal>

        <Modal
          isOpen={isRecoveryPickerOpen}
          onClose={() => setIsRecoveryPickerOpen(false)}
          title="Unfinished song edits found"
          size="md"
          description="Choose a local draft to restore or continue with the saved song. Drafts are kept on this device and are not applied automatically."
          busy={isRecoveryActionPending}
        >
          <div className="flex max-h-[65dvh] flex-col gap-3 overflow-y-auto">
            <p className="text-sm text-gray-300">
              These drafts were not saved to the church song library. Restore one only after reviewing its saved baseline.
            </p>
            {recoveries.map((record) => (
              <article key={record.id} className="rounded-md border border-gray-600 bg-black/20 p-3">
                <p className="text-sm font-medium">Draft from {new Date(record.updatedAt).toLocaleString()}</p>
                <p className="mt-1 text-xs text-gray-400">
                  Saved version at draft time: {record.baselineSong._rev ?? "revision unavailable"}.
                  {librarySong?._rev !== record.baselineSong._rev ? " The library has a different version now." : " This matches the currently loaded version."}
                </p>
                <div className="mt-3 flex flex-wrap justify-end gap-2">
                  <Button variant="secondary" className="min-h-10" onClick={() => {
                    setRecoveryDiscardTarget(record);
                    setIsDiscardRecoveryOpen(true);
                  }} disabled={isRecoveryActionPending}>Discard draft</Button>
                  <Button variant="primary" className="min-h-10" disabled={isRecoveryActionPending} onClick={() => restoreRecovery(record)}>Restore draft</Button>
                </div>
              </article>
            ))}
            <div className="flex justify-end border-t border-gray-700 pt-3">
              <Button variant="tertiary" className="min-h-10" disabled={isRecoveryActionPending} onClick={() => setIsRecoveryPickerOpen(false)}>Continue with saved song</Button>
            </div>
          </div>
        </Modal>

        <Modal
          isOpen={isDiscardRecoveryOpen}
          onClose={() => {
            setIsDiscardRecoveryOpen(false);
            setRecoveryDiscardTarget(null);
          }}
          title="Discard this recovery draft?"
          size="sm"
          busy={isRecoveryActionPending}
        >
          <p className="mb-4 text-sm text-gray-200">This removes the selected local recovery copy. It does not change the church song library.</p>
          <div className="flex justify-end gap-3">
            <Button variant="secondary" disabled={isRecoveryActionPending} onClick={() => setIsDiscardRecoveryOpen(false)}>Keep draft</Button>
            <Button variant="destructive" disabled={!recoveryDiscardTarget || isRecoveryActionPending} onClick={() => recoveryDiscardTarget && void discardRecovery(recoveryDiscardTarget)}>{isRecoveryActionPending ? "Discarding..." : "Discard recovery copy"}</Button>
          </div>
        </Modal>

        <Modal
          isOpen={isConflictReviewOpen}
          onClose={() => setIsConflictReviewOpen(false)}
          title="Another edit changed this song"
          size="md"
          description="Review your draft and the current saved song. Keep your draft, or load the current saved version after a local recovery copy is confirmed."
        >
          <div className="flex max-h-[65dvh] flex-col gap-4 overflow-y-auto">
            <p className="text-sm text-gray-200">
              Someone else saved this song after your draft started. WorshipSync kept your draft and did not overwrite the newer version.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <section className="rounded-md border border-cyan-700 bg-cyan-950/20 p-3">
                <h3 className="text-sm font-semibold text-cyan-100">Your draft</h3>
                <p className="mt-1 text-xs text-gray-300">Editing {arrangementName}. Default: {localArrangements[defaultArrangementIndex]?.name ?? "None"}.</p>
                <ul className="mt-2 max-h-24 list-inside list-disc overflow-y-auto text-xs text-gray-300">
                  {localArrangements.map(({ id, name }, index) => <li key={id ?? index}>{name}</li>)}
                </ul>
                <p className="mt-2 text-xs text-cyan-100">Your changes remain in this editor and in the local recovery copy.</p>
              </section>
              <section className="rounded-md border border-gray-600 bg-black/20 p-3">
                <h3 className="text-sm font-semibold text-gray-100">Current saved song</h3>
                {conflictCurrentSong ? (
                  <>
                    <p className="mt-1 text-xs text-gray-300">Loaded revision {conflictCurrentSong._rev ?? "unknown"}.</p>
                    <ul className="mt-2 max-h-24 list-inside list-disc overflow-y-auto text-xs text-gray-300">
                      {conflictCurrentSong.arrangements.map(({ id, name }, index) => <li key={id ?? index}>{name}</li>)}
                    </ul>
                  </>
                ) : (
                  <p className="mt-2 text-xs text-gray-300">Load the current song version to review its arrangements before choosing.</p>
                )}
              </section>
            </div>
            <div className="flex flex-wrap justify-end gap-2 border-t border-gray-700 pt-3">
              <Button variant="secondary" onClick={() => setIsConflictReviewOpen(false)}>
                Keep editing my draft
              </Button>
              {!conflictCurrentSong ? (
                <Button variant="primary" onClick={() => void loadCurrentConflictSong()} disabled={isLoadingConflictSong}>
                  {isLoadingConflictSong ? "Loading..." : "Load current version"}
                </Button>
              ) : (
                <Button variant="primary" onClick={() => void loadCurrentConflictSongIntoEditor()}>
                  Keep draft and load saved song
                </Button>
              )}
            </div>
            {conflictCurrentSong ? (
              <p className="text-xs text-gray-400">Loading the saved song starts a new editing session here. Your current draft remains as a separate recovery copy for review.</p>
            ) : null}
          </div>
        </Modal>

        <AddSongSectionsDrawer
          songs={allSongDocs}
          isOpen={showImportDrawer}
          isMobile={isMobile || false}
          isLoading={isItemCacheLoading}
          currentSongId={item._id}
          onImport={handleImportSections}
          onClose={() => setShowImportDrawer(false)}
        />
      </div>
    </ErrorBoundary>
  );
};

export default LyricsEditorPanel;
