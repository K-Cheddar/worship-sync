import { selectControllerItem } from "../../store/controllerItemSelection";
import { selectItemEntries } from "../../store/itemLibrarySelectors";
import Spinner from "@/components/Spinner/Spinner";
import SongTxtImport from "./SongTxtImport";
import { findSongDuplicates } from "../../utils/songTxtImport";
import { useStore } from "react-redux";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import RadioButton, { RadioGroup } from "../../components/RadioButton/RadioButton";
import {
  FileQuestion,
  Import,
  LayoutList,
  Plus,
  Check,
  X,
} from "lucide-react";
import Button from "../../components/Button/Button";
import Input from "../../components/Input/Input";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import Icon from "../../components/Icon/Icon";
import ConfirmDialog from "../../components/Modal/ConfirmDialog";
import Modal from "../../components/Modal/Modal";
import { iconColorMap, svgMap } from "../../utils/itemTypeMaps";
import TextArea from "../../components/TextArea/TextArea";
import {
  CreateItemState,
  initialCreateItemState,
  patchCreateItemDraft,
  resetCreateItem,
  setCreateItem,
} from "../../store/createItemSlice";
import { useDispatch, useSelector } from "../../hooks";
import {
  createNewFreeForm,
  createNewSong,
  createNewTimer,
  createSections,
  removeParentheticalPhrases,
  updateFormattedSections,
} from "../../utils/itemUtil";
import { setActiveItem } from "../../store/itemSlice";
import { addItemToItemList } from "../../store/itemListSlice";
import { selectSongLibrary } from "../../store/songLibrarySelectors";
import { ItemState, ItemType, ServiceItem, ShouldSendTo } from "../../types";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { addTimer } from "../../store/timersSlice";
import { GlobalInfoContext } from "../../context/globalInfo";
import RemoveParentheticalsToggle from "../../components/RemoveParentheticalsToggle/RemoveParentheticalsToggle";
import SendTargets from "../../components/SendTargets/SendTargets";
import { selectDisplayOutputs } from "../../store/displayOutputsSlice";
import {
  useActiveControllerProfile,
  useControllerBasePath,
} from "../../context/activeController";
import { buildShouldSendToForController } from "../../utils/sendTargets";
import { RootState } from "../../store/store";
import ErrorBoundary from "../../components/ErrorBoundary/ErrorBoundary";
import {
  LyricsImportQuerySummary,
  buildLyricsImportQueryEntries,
} from "../../components/LyricsImportQuerySummary/LyricsImportQuerySummary";
import { LyricsImportLyricsPreview } from "../../components/LyricsImportLyricsPreview/LyricsImportLyricsPreview";
import ViewExternalLyricsDrawer from "../../components/FilteredItems/ViewExternalLyricsDrawer";
import {
  fetchGeniusLyricsLocally,
  resolveLrclibImport,
} from "../../api/lrclib";
import {
  createSongMetadataFromLrclib,
  createManualSongMetadata,
  getImportableLyricsFromTrack,
  getLyricsImportSourceBadgeClass,
  getLyricsImportSourceLabel,
  type NormalizedLrclibTrack,
} from "../../utils/lrclib";
import {
  resolveCreateItemDraftOwner,
  clearCreateItemDraftIfUnchanged,
  createItemDraftsMatch,
  getCreateItemDraftStorageKey,
  getCreateItemDraftStorageKeys,
  hasMeaningfulCreateItemDraft,
  saveCreateItemDraft,
  saveCreateItemDraftIfUnchanged,
  replaceCreateItemDraft,
  readCreateItemDraftRecovery,
  migrateCreateItemDraftToCanonical,
  resolveCreateItemDraftConflict,
  type CreateItemDraftContext,
  type CreateItemDraftClearStatus,
  type CreateItemDraftOwner,
} from "../../utils/createItemDraftPersistence";
import { isCapacitorNative } from "../../utils/environment";
import { dispatchNativeBackAsEscape } from "../../utils/nativeBackButton";
import { canEditSongContent } from "../../utils/accessTiers";
import generateRandomId from "../../utils/generateRandomId";
import { cn } from "@/utils/cnHelper";
import CollapsibleSectionTrigger from "../../components/CollapsibleSectionTrigger/CollapsibleSectionTrigger";
import {
  Tabs,
  TabsList,
  TabsTrigger,
  lineTabsListShellClassName,
  lineTabsTriggerClassName,
} from "@/components/ui/tabs";
import {
  getCreateItemTypeOptions,
  getDefaultCreateItemType,
  isContentBlankCreateItemDraft,
} from "./createItemTypeDefaults";

const buildCreateItemOverrideState = (
  name: string,
  type: ItemType
): CreateItemState => ({
  ...initialCreateItemState,
  name,
  type,
  hasUserSelectedType: true,
});

type MobileSongTab = "create" | "import";

type LyricsImportOwner = {
  requestId: number;
  draftId: number;
  name: string;
  songArtist: string;
  songAlbum: string;
  text: string;
};

const getLyricsImportCandidateKey = (candidate: NormalizedLrclibTrack): string =>
  `${candidate.source}:${candidate.geniusId ?? candidate.lrclibId ?? candidate.lyricsOvhKey ?? candidate.trackName}-${candidate.artistName}`;

export type CreateItemProps = {
  /**
   * `embedded`: single-type form for modals (no type picker, no navigation after create).
   * Defaults to the Controller create page.
   */
  variant?: "page" | "embedded";
  /** Type locked into an embedded create form. Defaults to song. */
  embeddedType?: "song" | "free";
  /** Heading shown above the form. */
  title?: string;
  /** Embedded: back to the previous surface without creating. */
  onCancel?: () => void;
  /**
   * Embedded: called after a successful create instead of opening the item editor.
   * The item is still written to the library (PouchDB item document).
   */
  onCreated?: (
    item: ItemState,
    result?: { draftCleanupStatus: CreateItemDraftClearStatus },
  ) => void | Promise<void>;
  /** Embedded: select a library duplicate in the caller's context. Never creates a song. */
  onSelectExistingSong?: (song: ServiceItem) => void;
  /** Label for the existing-song action in duplicate review. */
  existingSongActionLabel?: string;
  /** Context separates resumable song drafts across library, controller, and plan flows. */
  draftContext?: CreateItemDraftContext;
  /** Embedded: reports the lifetime of a durable free-form create operation. */
  onCreatingChange?: (isCreating: boolean) => void;
  /** Parent dialog surface for lyrics drawers opened from the embedded form. */
  drawerPortalContainer?: HTMLElement | null;
};

const CreateItem = ({
  variant = "page",
  embeddedType = "song",
  title,
  onCancel,
  onCreated,
  onSelectExistingSong,
  existingSongActionLabel,
  draftContext,
  onCreatingChange,
  drawerPortalContainer,
}: CreateItemProps = {}) => {
  const isEmbedded = variant === "embedded";
  const isStandaloneSongLibraryCreate = isEmbedded && embeddedType === "song" && draftContext === "song-library";
  const createItemDraft = useSelector((state: RootState) => state.createItem);
  const reduxStore = useStore<RootState>();
  const list = useSelector(selectItemEntries);
  const isItemCacheInitialized = useSelector((state) => state.allDocs.isInitialized);
  const { songs: songLibrary, documents: songDocuments } = useSelector(selectSongLibrary);
  const [duplicateReview, setDuplicateReview] = useState(false);
  const [savedDraftConflict, setSavedDraftConflict] = useState<CreateItemState | null>(null);
  const [legacyDraftConflict, setLegacyDraftConflict] = useState<CreateItemState | null>(null);
  const [showReplaceSavedDraftConfirmation, setShowReplaceSavedDraftConfirmation] = useState(false);
  const [showCancelDraftDialog, setShowCancelDraftDialog] = useState(false);
  const [restoredDraftNotice, setRestoredDraftNotice] = useState(false);
  const [draftPersistenceError, setDraftPersistenceErrorState] = useState(false);
  const [draftPersistenceMessage, setDraftPersistenceMessage] = useState("");
  const setDraftPersistenceError = (error: boolean) => {
    setDraftPersistenceErrorState(error);
    setDraftPersistenceMessage(error
      ? "This device could not save a recovery copy. Keep this page open until the song is created or copy your lyrics before leaving."
      : "");
  };
  const [draftSavedOnDevice, setDraftSavedOnDevice] = useState(false);
  const [pendingBackDelta, setPendingBackDelta] = useState<number | null>(null);
  const [pendingNativeBack, setPendingNativeBack] = useState<boolean | null>(null);

  const {
    preferences: {
      defaultSongBackground,
      defaultTimerBackground,
      defaultFreeFormBackground,
      defaultSongBackgroundBrightness,
      defaultTimerBackgroundBrightness,
      defaultFreeFormBackgroundBrightness,
      defaultFreeFormFontMode,
    },
  } = useSelector((state: RootState) => state.undoable.present.preferences);
  const {
    hostId,
    access,
    userId,
    churchId,
    sessionKind,
    loginState,
    database: accountDatabase,
  } = useContext(GlobalInfoContext) || {};

  const [searchParams, setSearchParams] = useSearchParams();
  const [justAdded, setJustAdded] = useState(false);
  const [justCreated, setJustCreated] = useState(false);
  const [createError, setCreateError] = useState("");
  const [isCreatingItem, setIsCreatingItem] = useState(false);
  const isCreatingItemRef = useRef(false);
  const [isImportingLyrics, setIsImportingLyrics] = useState(false);
  const [mobileSongTab, setMobileSongTab] =
    useState<MobileSongTab>("create");
  const lyricsEntryRef = useRef<HTMLTextAreaElement>(null);
  const [creationMethodNotice, setCreationMethodNotice] = useState("");
  // Seeded from the controller in front of the operator, so a new item lands on
  // that controller's screens rather than the presentation controller's.
  const displayOutputsForCreate = useSelector(selectDisplayOutputs);
  const createControllerProfile = useActiveControllerProfile();
  const [shouldSendTo, setShouldSendTo] = useState<ShouldSendTo>(() =>
    buildShouldSendToForController(
      displayOutputsForCreate,
      createControllerProfile,
    ),
  );
  const [isAdvancedExpanded, setIsAdvancedExpanded] = useState(false);
  const [removeParentheticals, setRemoveParentheticals] = useState(false);
  const [viewLyricsCandidate, setViewLyricsCandidate] =
    useState<NormalizedLrclibTrack | null>(null);
  const [pendingLyricsImport, setPendingLyricsImport] = useState<{
    candidate: NormalizedLrclibTrack;
    owner: LyricsImportOwner;
  } | null>(null);
  const [geniusHydrationFailures, setGeniusHydrationFailures] = useState<
    Set<string>
  >(() => new Set());
  const lyricsImportRequestRef = useRef(0);
  const lyricsImportMountedRef = useRef(false);
  const lyricsCandidatesOwnerRef = useRef<{
    requestId: number;
    draftId: number;
    name: string;
    songArtist: string;
    songAlbum: string;
    text: string;
  } | null>(null);
  const createItemDraftRef = useRef(createItemDraft);
  createItemDraftRef.current = createItemDraft;

  const { db, isMobile = false } = useContext(ControllerInfoContext) || {};
  const navigate = useNavigate();
  const location = useLocation();
  const controllerBasePath = useControllerBasePath();
  const dispatch = useDispatch();

  const resolvedDraftContext = draftContext ?? (isEmbedded
    ? `embedded-${embeddedType}:${location.pathname}`
    : `controller:${controllerBasePath}`);
  const draftOwner = useMemo<CreateItemDraftOwner>(() => resolveCreateItemDraftOwner({
    churchId,
    userId,
    hostId,
    sessionKind,
    loginState,
    databaseKey: accountDatabase,
    physicalDatabaseKey: db?.name,
    context: resolvedDraftContext,
  }), [accountDatabase, churchId, db?.name, hostId, loginState, resolvedDraftContext, sessionKind, userId]);
  const draftStorageKey = getCreateItemDraftStorageKey(draftOwner);
  const draftOwnerRef = useRef<{ owner: CreateItemDraftOwner; key: string } | null>(null);
  const persistedDraftBaselineRef = useRef<{ ownerKey: string | null; draft: CreateItemState | null }>({ ownerKey: null, draft: null });
  const savedDraftConflictRef = useRef(savedDraftConflict);
  const legacyDraftConflictRef = useRef(legacyDraftConflict);
  const draftStorageKeyRef = useRef(draftStorageKey);
  savedDraftConflictRef.current = savedDraftConflict;
  legacyDraftConflictRef.current = legacyDraftConflict;
  draftStorageKeyRef.current = draftStorageKey;
  const [initializedDraftStorageKey, setInitializedDraftStorageKey] =
    useState<string | null | undefined>(undefined);
  const historyIndexRef = useRef<number | null>(null);
  const restoringPopRef = useRef(false);
  const allowingPopRef = useRef(false);

  const draftHasMeaningfulChanges = hasMeaningfulCreateItemDraft(createItemDraft);
  const draftScopeReady = initializedDraftStorageKey === draftStorageKey;

  useLayoutEffect(() => {
    let persistenceIssue = "";
    const previousOwner = draftOwnerRef.current;
    const ownerChanged = Boolean(previousOwner && previousOwner.key !== draftStorageKey);
    if (previousOwner && !ownerChanged && previousOwner.owner.legacyDatabaseKey === draftOwner.legacyDatabaseKey) return;

    if (previousOwner && createItemDraftRef.current.draftOwnerKey === previousOwner.key) {
      if (!savedDraftConflictRef.current && !legacyDraftConflictRef.current) {
        const baseline = persistedDraftBaselineRef.current.ownerKey === previousOwner.key
          ? persistedDraftBaselineRef.current.draft
          : undefined;
        const saved = saveCreateItemDraftIfUnchanged(
          previousOwner.owner,
          createItemDraftRef.current,
          baseline,
        );
        if (saved.status === "saved") {
          persistedDraftBaselineRef.current = { ownerKey: previousOwner.key, draft: saved.draft };
        } else {
          persistenceIssue = saved.status === "conflict"
            ? "Your previous draft changed in another open screen before the account or church switch. Those changes were not overwritten."
            : "This device could not save your previous draft before the account or church switch. The copy may only remain in the screen you left.";
        }
      }
    }

    if (!draftStorageKey) {
      draftOwnerRef.current = null;
      persistedDraftBaselineRef.current = { ownerKey: null, draft: null };
      setSavedDraftConflict(null);
      setLegacyDraftConflict(null);
      setRestoredDraftNotice(false);
      setDraftSavedOnDevice(false);
      setInitializedDraftStorageKey(null);
      return;
    }

    const migration = migrateCreateItemDraftToCanonical(draftOwner);
    const recovery = readCreateItemDraftRecovery(draftOwner);
    const savedDraft = recovery.available
      ? recovery.canonicalDraft || recovery.legacyDraft
      : null;
    if (!recovery.available || migration.status === "unavailable") {
      persistenceIssue ||= "This device could not read the saved song draft. Keep this screen open and copy your lyrics before leaving.";
    }
    draftOwnerRef.current = { owner: draftOwner, key: draftStorageKey };
    persistedDraftBaselineRef.current = { ownerKey: draftStorageKey, draft: savedDraft };
    setLegacyDraftConflict(recovery.hasConflict ? recovery.legacyDraft : null);

    const currentDraftOwnerKey = createItemDraftRef.current.draftOwnerKey;
    const currentDraftBelongsToAnotherScope = Boolean(
      currentDraftOwnerKey && currentDraftOwnerKey !== draftStorageKey,
    );

    if (ownerChanged || currentDraftBelongsToAnotherScope) {
      if (savedDraft) {
        const { draftId: _draftId, ...restored } = savedDraft;
        dispatch(setCreateItem({ ...restored, draftOwnerKey: draftStorageKey }));
      } else {
        dispatch(resetCreateItem());
        dispatch(patchCreateItemDraft({ draftOwnerKey: draftStorageKey }));
      }
      setSavedDraftConflict(null);
      setRestoredDraftNotice(Boolean(savedDraft));
      setDraftSavedOnDevice(Boolean(savedDraft));
    } else if (!hasMeaningfulCreateItemDraft(createItemDraftRef.current) && savedDraft) {
      const { draftId: _draftId, ...restored } = savedDraft;
      dispatch(setCreateItem({ ...restored, draftOwnerKey: draftStorageKey }));
      setRestoredDraftNotice(true);
      setDraftSavedOnDevice(true);
    } else if (
      savedDraft &&
      !createItemDraftsMatch(createItemDraftRef.current, savedDraft)
    ) {
      setSavedDraftConflict(savedDraft);
      setDraftSavedOnDevice(true);
    } else {
      setSavedDraftConflict(null);
      setRestoredDraftNotice(false);
      setDraftSavedOnDevice(Boolean(savedDraft));
      if (currentDraftOwnerKey !== draftStorageKey) {
        dispatch(patchCreateItemDraft({ draftOwnerKey: draftStorageKey }));
      }
    }

    if (persistenceIssue) {
      setDraftPersistenceError(true);
      setDraftPersistenceMessage(persistenceIssue);
    } else {
      setDraftPersistenceError(false);
      setDraftPersistenceMessage("");
    }
    setInitializedDraftStorageKey(draftStorageKey);
  }, [dispatch, draftOwner, draftStorageKey]);

  useEffect(() => {
    if (!draftScopeReady || !draftOwner || savedDraftConflict || legacyDraftConflict) return undefined;
    const timer = window.setTimeout(() => {
      if (createItemDraftRef.current.draftOwnerKey !== draftStorageKey) return;
      const baseline = persistedDraftBaselineRef.current.ownerKey === draftStorageKey
        ? persistedDraftBaselineRef.current.draft
        : undefined;
      const result = saveCreateItemDraftIfUnchanged(draftOwner, createItemDraftRef.current, baseline);
      if (result.status === "saved") {
        persistedDraftBaselineRef.current = { ownerKey: draftStorageKey, draft: result.draft };
        if (result.draft) {
          setDraftPersistenceError(false);
          setDraftPersistenceMessage("");
        }
        setDraftSavedOnDevice(Boolean(result.draft));
      } else {
        if (result.status === "conflict" && result.draft) {
          setSavedDraftConflict(result.draft);
          setDraftPersistenceError(false);
          setDraftPersistenceMessage("");
        } else {
          setDraftPersistenceError(true);
          setDraftPersistenceMessage(result.status === "conflict"
            ? "Another open screen changed or cleared this draft. Your current work was not written over it. Copy your changes before leaving."
            : "This device could not save a recovery copy. Keep this page open until the song is created or copy your lyrics before leaving.");
        }
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [draftHasMeaningfulChanges, draftOwner, draftScopeReady, draftStorageKey, savedDraftConflict, legacyDraftConflict, createItemDraft]);

  const flushDraftRef = useRef<() => boolean>(() => false);
  flushDraftRef.current = () => {
    const currentDraft = createItemDraftRef.current;
    const owner = draftOwnerRef.current;
    const ownerKey = draftStorageKeyRef.current;
    if (!hasMeaningfulCreateItemDraft(currentDraft)) return true;
    if (!owner || owner.key !== ownerKey || currentDraft.draftOwnerKey !== ownerKey ||
      savedDraftConflictRef.current || legacyDraftConflictRef.current) return false;
    const baseline = persistedDraftBaselineRef.current.ownerKey === ownerKey
      ? persistedDraftBaselineRef.current.draft
      : undefined;
    const result = saveCreateItemDraftIfUnchanged(owner.owner, currentDraft, baseline);
    if (result.status === "saved") {
      persistedDraftBaselineRef.current = { ownerKey, draft: result.draft };
      setDraftPersistenceError(false);
      setDraftPersistenceMessage("");
      setDraftSavedOnDevice(Boolean(result.draft));
      return true;
    }
    if (result.status === "conflict" && result.draft) {
      setSavedDraftConflict(result.draft);
      setDraftPersistenceError(false);
      setDraftPersistenceMessage("");
    } else {
      setDraftPersistenceError(true);
      setDraftPersistenceMessage(result.status === "conflict"
        ? "Another open screen changed or cleared this draft. Your current work was not written over it. Copy your changes before leaving."
        : "This device could not save a recovery copy. Keep this page open until the song is created or copy your lyrics before leaving.");
    }
    return false;
  };

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") flushDraftRef.current();
    };
    const handlePageHide = () => flushDraftRef.current();
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!hasMeaningfulCreateItemDraft(createItemDraftRef.current)) return;
      if (flushDraftRef.current()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    const handleStorage = (event: StorageEvent) => {
      const ownerKey = draftStorageKeyRef.current;
      const owner = draftOwnerRef.current?.owner;
      const storageKeys = getCreateItemDraftStorageKeys(owner);
      if (!ownerKey || event.storageArea !== window.localStorage ||
        (event.key !== null && !storageKeys.includes(event.key))) return;
      const currentDraft = createItemDraftRef.current;
      const baseline = persistedDraftBaselineRef.current;
      const latest = readCreateItemDraftRecovery(owner);
      if (!latest.available) {
        setDraftPersistenceError(true);
        setDraftPersistenceMessage("This device could not read the latest saved song draft. Copy your changes before leaving.");
        return;
      }
      const canonicalMatchesBaseline = baseline.ownerKey === ownerKey &&
        createItemDraftsMatch(latest.canonicalDraft, baseline.draft);
      const legacyMatchesBaseline = !latest.legacyDraft ||
        createItemDraftsMatch(latest.legacyDraft, baseline.draft);
      if (canonicalMatchesBaseline && legacyMatchesBaseline && !latest.hasConflict) {
        setLegacyDraftConflict(null);
        return;
      }
      const externallyChanged = latest.hasConflict || (
        baseline.ownerKey === ownerKey &&
        (!canonicalMatchesBaseline || !legacyMatchesBaseline)
      );
      if (externallyChanged && hasMeaningfulCreateItemDraft(currentDraft)) {
        setSavedDraftConflict(latest.canonicalDraft || latest.legacyDraft);
        setDraftPersistenceError(!latest.canonicalDraft && !latest.legacyDraft);
        setDraftPersistenceMessage(!latest.canonicalDraft && !latest.legacyDraft
          ? "Another open screen cleared this draft. Your current work was not written over it. Copy your changes before leaving."
          : "");
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("beforeunload", handleBeforeUnload);
    window.addEventListener("storage", handleStorage);
    let disposed = false;
    let removeAppStateListener: (() => void) | undefined;
    if (isCapacitorNative()) {
      void import("@capacitor/app")
        .then(({ App }) => App.addListener("appStateChange", ({ isActive }) => {
          if (!isActive) flushDraftRef.current();
        }))
        .then((handle) => {
          if (disposed) void handle.remove();
          else removeAppStateListener = () => void handle.remove();
        })
        .catch(() => undefined);
    }
    return () => {
      disposed = true;
      removeAppStateListener?.();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("storage", handleStorage);
    };
  }, []);

  useEffect(() => () => {
    flushDraftRef.current();
  }, []);

  useEffect(() => {
    historyIndexRef.current = typeof window.history.state?.idx === "number"
      ? window.history.state.idx
      : null;
  }, [location.key]);

  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      if (allowingPopRef.current) {
        allowingPopRef.current = false;
        return;
      }
      if (restoringPopRef.current) {
        restoringPopRef.current = false;
        return;
      }
      if (!draftHasMeaningfulChanges && !isCreatingItemRef.current) return;

      const targetIndex = event.state?.idx;
      const currentIndex = historyIndexRef.current;
      if (
        typeof targetIndex !== "number" ||
        currentIndex === null ||
        targetIndex === currentIndex
      ) return;

      const delta = targetIndex - currentIndex;
      event.stopImmediatePropagation();
      restoringPopRef.current = true;
      if (!isCreatingItemRef.current) setPendingBackDelta(delta);
      window.history.go(-delta);
    };
    window.addEventListener("popstate", handlePopState, true);
    return () => window.removeEventListener("popstate", handlePopState, true);
  }, [draftHasMeaningfulChanges, location.key]);

  useEffect(() => {
    if (!isCapacitorNative()) return undefined;
    let disposed = false;
    let removeListener: (() => void) | undefined;
    void import("@capacitor/app")
      .then(({ App }) => App.addListener("backButton", ({ canGoBack }) => {
        if (dispatchNativeBackAsEscape().defaultPrevented) return;
        if (disposed) return;
        if (isCreatingItemRef.current) return;
        if (draftHasMeaningfulChanges) {
          setPendingNativeBack(canGoBack);
          return;
        }
        if (canGoBack) navigate(-1);
        else if (onCancel) onCancel();
        else navigate(controllerBasePath, { replace: true });
      }))
      .then((handle) => {
        if (disposed) void handle.remove();
        else removeListener = () => void handle.remove();
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      removeListener?.();
    };
  }, [controllerBasePath, draftHasMeaningfulChanges, navigate, onCancel]);

  useEffect(() => {
    lyricsImportMountedRef.current = true;
    return () => {
      lyricsImportMountedRef.current = false;
      lyricsImportRequestRef.current += 1;
      lyricsCandidatesOwnerRef.current = null;
    };
  }, []);

  const currentDatabaseRef = useRef(db);
  currentDatabaseRef.current = db;
  const canCreateSongContent = canEditSongContent(access);
  const canCreateSongContentRef = useRef(canCreateSongContent);
  canCreateSongContentRef.current = canCreateSongContent;
  const canCreateEmbeddedItem = Boolean(
    db && isItemCacheInitialized &&
    (embeddedType !== "song" || canCreateSongContent),
  );

  const {
    name: itemName,
    type: selectedType,
    text,
    songArtist = "",
    songAlbum = "",
    songMetadata = null,
    hours,
    minutes,
    seconds,
    time,
    timerType,
    lyricsImportCandidates = [],
    lyricsImportError = "",
  } = createItemDraft;

  const hideFreeFormPasteText =
    createControllerProfile.type === "aux-presentation" &&
    selectedType === "free";

  const itemTypes = useMemo(
    () =>
      getCreateItemTypeOptions(createControllerProfile.type).filter(
        (itemType) => access && itemType.access?.includes(access),
      ),
    [access, createControllerProfile.type],
  );

  const selectedTypeLabel = isEmbedded
    ? embeddedType === "free" ? "Custom Document" : "Song"
    : itemTypes.find((itemType) => itemType.type === selectedType)?.label ||
    "Item";

  const heading =
    title !== undefined
      ? title
      : isEmbedded
        ? embeddedType === "free" ? "Create custom document" : "Create song"
        : "Create Item";

  const isLyricsImportOwnerCurrent = (owner: {
    requestId: number;
    draftId: number;
    name: string;
    songArtist: string;
    songAlbum: string;
    text: string;
  }) => {
    const draft = reduxStore.getState().createItem ?? createItemDraftRef.current;
    return lyricsImportMountedRef.current
      && canCreateSongContentRef.current
      && lyricsImportRequestRef.current === owner.requestId
      && draft.draftId === owner.draftId
      && draft.type === "song"
      && draft.name === owner.name
      && draft.songArtist === owner.songArtist
      && draft.songAlbum === owner.songAlbum
      && draft.text === owner.text;
  };

  const updateCreateItemDraft = (
    updates: Partial<CreateItemState>,
    options: { fromLyricsImport?: boolean } = {},
  ) => {
    const previousDraft = createItemDraftRef.current;
    const importIdentityFields: Array<keyof CreateItemState> = [
      "name",
      "type",
      "songArtist",
      "songAlbum",
      "text",
    ];
    const changedImportIdentity = importIdentityFields.some(
      (field) =>
        field in updates &&
        !Object.is(previousDraft[field], updates[field]),
    );
    if (!options.fromLyricsImport && changedImportIdentity) {
      lyricsImportRequestRef.current += 1;
      lyricsCandidatesOwnerRef.current = null;
      setPendingLyricsImport(null);
      setIsImportingLyrics(false);
      updates = {
        ...updates,
        lyricsImportCandidates: [],
        lyricsImportError: "",
      };
    }
    const changesSongContent = ["name", "text", "songArtist", "songAlbum", "songMetadata"]
      .some((key) => key in updates && !Object.is(
        createItemDraftRef.current[key as keyof CreateItemState],
        updates[key as keyof typeof updates],
      ));
    if (changesSongContent && !("songCreateId" in updates)) {
      updates = { ...updates, songCreateId: null };
    }
    const nextDraft = {
      ...previousDraft,
      ...updates,
    };
    createItemDraftRef.current = nextDraft;
    dispatch(patchCreateItemDraft(updates));
  };

  const showLyricsImportPanel =
    selectedType === "song" &&
    (lyricsImportCandidates.length > 0 || isImportingLyrics);

  const dismissLyricsImportPanel = () => {
    updateCreateItemDraft({
      lyricsImportCandidates: [],
      lyricsImportError: "",
    });
    setViewLyricsCandidate(null);
    setMobileSongTab("create");
  };

  useEffect(() => {
    if (lyricsImportCandidates.length > 0) {
      setMobileSongTab("import");
    }
  }, [lyricsImportCandidates.length]);

  useEffect(() => {
    if (selectedType !== "song") {
      updateCreateItemDraft({
        lyricsImportCandidates: [],
        lyricsImportError: "",
      });
      setMobileSongTab("create");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when selectedType leaves "song"
  }, [selectedType]);

  useEffect(() => {
    if (!isEmbedded) return;
    if (selectedType === embeddedType) return;
    updateCreateItemDraft({ type: embeddedType });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- lock embedded create to its requested type
  }, [embeddedType, isEmbedded, selectedType]);

  useEffect(() => {
    if (isEmbedded) return;
    const overrideType = searchParams.get("type");
    const overrideName = searchParams.get("name");

    if (!overrideType || !overrideName) return;

    const isValidType = getCreateItemTypeOptions(
      createControllerProfile.type,
    ).some((itemType) => itemType.type === overrideType);
    if (!isValidType) return;

    dispatch(
      setCreateItem(
        buildCreateItemOverrideState(overrideName, overrideType as ItemType)
      )
    );
    setSearchParams({}, { replace: true });
  }, [
    createControllerProfile.type,
    dispatch,
    isEmbedded,
    searchParams,
    setSearchParams,
  ]);

  // Blank drafts adopt the active controller's default type. An explicit type
  // choice (radio, ?type= override, or import) sets hasUserSelectedType and is
  // kept across remounts even when the form fields are still empty.
  useEffect(() => {
    if (isEmbedded) return;
    if (searchParams.get("type") && searchParams.get("name")) return;
    if (createItemDraft.hasUserSelectedType) return;
    if (!isContentBlankCreateItemDraft(createItemDraft)) return;

    const preferredType = getDefaultCreateItemType(
      createControllerProfile.type,
    );
    if (preferredType === selectedType) return;

    dispatch(
      setCreateItem({
        ...createItemDraft,
        type: preferredType,
      }),
    );
  }, [
    createControllerProfile.type,
    createItemDraft,
    dispatch,
    isEmbedded,
    searchParams,
    selectedType,
  ]);

  const applyLrclibImport = async (
    candidate: NormalizedLrclibTrack,
    importOwner: LyricsImportOwner,
    replaceExistingContent = false,
  ) => {
    if (!isLyricsImportOwnerCurrent(importOwner)) return;
    let resolvedCandidate = candidate;
    if (!getImportableLyricsFromTrack(candidate)) {
      try {
        resolvedCandidate = await fetchGeniusLyricsLocally(candidate);
      } catch {
        if (!isLyricsImportOwnerCurrent(importOwner)) return;
        updateCreateItemDraft({
          lyricsImportError:
            "Genius did not return lyrics. Try another result or paste the lyrics manually.",
        });
        return;
      }
    }

    if (!isLyricsImportOwnerCurrent(importOwner)) return;

    const lyricsText = getImportableLyricsFromTrack(resolvedCandidate);

    if (!lyricsText) {
      updateCreateItemDraft({
        lyricsImportError:
          "Lyrics were found, but there was no importable text.",
      }, { fromLyricsImport: true });
      return;
    }

    const currentDraft = reduxStore.getState().createItem;
    const importWouldReplaceEnteredContent = Boolean(
      currentDraft.text.trim() ||
      currentDraft.songArtist.trim() ||
      currentDraft.songAlbum.trim() ||
      currentDraft.songMetadata,
    );
    if (importWouldReplaceEnteredContent && !replaceExistingContent) {
      setPendingLyricsImport({ candidate: resolvedCandidate, owner: importOwner });
      setIsImportingLyrics(false);
      return;
    }

    updateCreateItemDraft({
      text: lyricsText,
      songArtist: resolvedCandidate.artistName,
      songAlbum: resolvedCandidate.albumName || "",
      songMetadata: createSongMetadataFromLrclib(resolvedCandidate),
      lyricsImportCandidates: [],
      lyricsImportError: "",
    }, { fromLyricsImport: true });
    lyricsImportRequestRef.current += 1;
    lyricsCandidatesOwnerRef.current = null;
    setIsImportingLyrics(false);
    setViewLyricsCandidate(null);
    setRemoveParentheticals(true);
    setMobileSongTab("create");
  };

  const importLyricsFromLrclib = async () => {
    if (!itemName.trim()) {
      updateCreateItemDraft({
        lyricsImportError: "Enter a song title before importing lyrics.",
      });
      return;
    }

    const requestId = lyricsImportRequestRef.current + 1;
    lyricsImportRequestRef.current = requestId;
    const draftAtStart = createItemDraftRef.current;
    const importOwner: LyricsImportOwner = {
      requestId,
      draftId: draftAtStart.draftId,
      name: draftAtStart.name,
      songArtist: draftAtStart.songArtist,
      songAlbum: draftAtStart.songAlbum,
      text: draftAtStart.text,
    };
    lyricsCandidatesOwnerRef.current = null;
    setIsImportingLyrics(true);
    updateCreateItemDraft({ lyricsImportError: "" });
    setMobileSongTab("import");

    try {
      const result = await resolveLrclibImport({
        trackName: itemName.trim(),
        artistName: songArtist.trim() || undefined,
        albumName: songAlbum.trim() || undefined,
      });

      if (!isLyricsImportOwnerCurrent(importOwner)) return;

      if (result.match) {
        await applyLrclibImport(result.match, importOwner);
        return;
      }

      if (result.candidates.length === 0) {
        updateCreateItemDraft({
          lyricsImportError:
            "No songs matched the name you entered above, and artist and album when you added them.",
        });
        return;
      }

      lyricsCandidatesOwnerRef.current = importOwner;
      updateCreateItemDraft({ lyricsImportCandidates: result.candidates });
      setIsImportingLyrics(false);
      setGeniusHydrationFailures((failures) => {
        const nextFailures = new Set(failures);
        result.candidates.forEach((candidate) => {
          nextFailures.delete(getLyricsImportCandidateKey(candidate));
        });
        return nextFailures;
      });

      // Keep client-side Genius scraping, but do not make the operator wait for
      // every hidden Genius page before showing the search matches.
      result.candidates.forEach((candidate) => {
        if (
          candidate.source !== "genius" ||
          getImportableLyricsFromTrack(candidate)
        ) {
          return;
        }

        void fetchGeniusLyricsLocally(candidate)
          .then((hydratedCandidate) => {
            if (!isLyricsImportOwnerCurrent(importOwner)) return;

            setGeniusHydrationFailures((failures) => {
              const nextFailures = new Set(failures);
              nextFailures.delete(getLyricsImportCandidateKey(candidate));
              return nextFailures;
            });

            const currentCandidates = createItemDraftRef.current.lyricsImportCandidates;
            const candidateIndex = currentCandidates.findIndex(
              (currentCandidate) =>
                getLyricsImportCandidateKey(currentCandidate) ===
                getLyricsImportCandidateKey(candidate),
            );
            if (candidateIndex < 0) return;

            const nextCandidates = [...currentCandidates];
            nextCandidates[candidateIndex] = hydratedCandidate;
            updateCreateItemDraft({ lyricsImportCandidates: nextCandidates });
          })
          .catch(() => {
            if (!isLyricsImportOwnerCurrent(importOwner)) return;
            setGeniusHydrationFailures((failures) => {
              const nextFailures = new Set(failures);
              nextFailures.add(getLyricsImportCandidateKey(candidate));
              return nextFailures;
            });
          });
      });
    } catch (error) {
      if (!isLyricsImportOwnerCurrent(importOwner)) return;
      console.error("LRCLIB import failed:", error);
      updateCreateItemDraft({
        lyricsImportError: "Could not import lyrics right now. Try again.",
      });
    } finally {
      if (isLyricsImportOwnerCurrent(importOwner)) {
        setIsImportingLyrics(false);
      }
    }
  };

  const existingItem: ServiceItem | undefined = useMemo(() => {
    if (selectedType !== "bible") {
      const libraryItems =
        selectedType === "song"
          ? songLibrary
          : (list as ServiceItem[]);

      return libraryItems.find(
        (item) =>
          item.name.toLowerCase().trim() === itemName.toLowerCase().trim() &&
          item.type === selectedType
      );
    }
    return undefined;
  }, [itemName, list, selectedType, songLibrary]);

  const duplicateSongs = selectedType === "song"
    ? findSongDuplicates(itemName, songMetadata?.ccliSongNumber, songLibrary, songDocuments)
    : [];

  const goToItem = (itemId: string, listId: string) => {
    void dispatch(selectControllerItem({ _id: itemId, listId }, db));
    navigate(controllerBasePath);
  };

  const dispatchNewItem = (
    item: ItemState,
    result?: { draftCleanupStatus: CreateItemDraftClearStatus },
  ): void | Promise<void> => {
    const listItem = {
      name: item.name,
      type: item.type,
      background: item.background,
      _id: item._id,
      listId: "",
    };

    if (isEmbedded) {
      return result ? onCreated?.(item, result) : onCreated?.(item);
    }

    const addedAction = dispatch(addItemToItemList(listItem));
    dispatch(setActiveItem({ ...item, listId: addedAction.payload.listId }));
    navigate(controllerBasePath);
  };

  const createItem = async (allowSeparateSong = false) => {
    // A Service Plan must not point at a song that exists only in this tab's
    // Redux state. The regular Controller creator can still build its local
    // draft before Pouch is ready, but the embedded "Create and attach" path
    // promises a durable library item, so wait for the library connection.
    if (selectedType === "song" && !canCreateSongContent) {
      setCreateError("Your access allows you to browse songs, but not create or edit them.");
      return;
    }
    if (isEmbedded && !canCreateEmbeddedItem) {
      setCreateError(
        `${embeddedType === "free" ? "Custom document" : "Song"} library is still connecting. Wait a moment, then try again.`,
      );
      return;
    }
    setCreateError("");
    const draftText = removeParentheticals ? removeParentheticalPhrases(text) : text;

    if (selectedType === "song") {
      if (isCreatingItemRef.current) return;
      if (duplicateSongs.length && !allowSeparateSong) {
        setDuplicateReview(true);
        return;
      }
      setDuplicateReview(false);
      isCreatingItemRef.current = true;
      setIsCreatingItem(true);
      onCreatingChange?.(true);
      const finishSongCreation = () => {
        isCreatingItemRef.current = false;
        setIsCreatingItem(false);
        onCreatingChange?.(false);
      };
      let draftAtStart = reduxStore.getState().createItem;
      if (!draftAtStart.songCreateId) {
        dispatch(patchCreateItemDraft({ songCreateId: generateRandomId() }));
        draftAtStart = reduxStore.getState().createItem;
        createItemDraftRef.current = draftAtStart;
      }
      const baseline = persistedDraftBaselineRef.current.ownerKey === draftStorageKey
        ? persistedDraftBaselineRef.current.draft
        : undefined;
      const operationDraftSave = saveCreateItemDraftIfUnchanged(
        draftOwner,
        draftAtStart,
        baseline,
      );
      if (operationDraftSave.status !== "saved") {
        isCreatingItemRef.current = false;
        setIsCreatingItem(false);
        onCreatingChange?.(false);
        setDraftPersistenceError(true);
        if (operationDraftSave.status === "conflict" && operationDraftSave.draft) {
          setSavedDraftConflict(operationDraftSave.draft);
        }
        setCreateError("Could not safely save this song's retry information on this device. Keep the form open and try again.");
        return;
      }
      persistedDraftBaselineRef.current = { ownerKey: draftStorageKey, draft: operationDraftSave.draft };
      const isCurrentSongCreate = () => {
        const currentDraft = reduxStore.getState().createItem;
        const ownerMatches = draftStorageKey
          ? draftOwnerRef.current?.key === draftStorageKey &&
            currentDraft.draftOwnerKey === draftStorageKey
          : !draftOwnerRef.current && !currentDraft.draftOwnerKey;
        return lyricsImportMountedRef.current &&
          currentDatabaseRef.current === db &&
          ownerMatches &&
          currentDraft === draftAtStart;
      };
      const { formattedLyrics: _formattedLyrics, songOrder: _songOrder } =
        createSections({
          unformattedLyrics: draftText,
        });

      const { formattedLyrics, songOrder } = updateFormattedSections({
        formattedLyrics: _formattedLyrics,
        songOrder: _songOrder,
      });

      let newItem: ItemState;
      try {
        const reviewedSongMetadata = songMetadata
          ? {
              ...songMetadata,
              trackName: itemName,
              artistName: songArtist.trim(),
              albumName: songAlbum.trim() || undefined,
            }
          : songArtist.trim() || songAlbum.trim()
            ? createManualSongMetadata({
                trackName: itemName,
                artistName: songArtist,
                albumName: songAlbum,
              })
            : undefined;
        newItem = await createNewSong({
          name: itemName,
          formattedLyrics,
          songOrder,
          list,
          db,
          songId: `song-${draftAtStart.songCreateId}`,
          background: defaultSongBackground.background,
          mediaInfo: defaultSongBackground.mediaInfo,
          brightness: defaultSongBackgroundBrightness,
          songMetadata: reviewedSongMetadata,
          shouldSendTo,
        });

      } catch {
        if (isCurrentSongCreate()) {
          setCreateError("Could not create the song. Check your connection and try again.");
        }
        finishSongCreation();
        return;
      }

      // Creation is durable now. Keep attachment failures separate so the UI
      // never tells the operator the song write itself failed.
      if (!isCurrentSongCreate()) {
        finishSongCreation();
        return;
      }
      const draftClearResult = clearCreateItemDraftIfUnchanged(draftOwner, draftAtStart);
      if (draftClearResult.status === "cleared") {
        persistedDraftBaselineRef.current = { ownerKey: draftStorageKey, draft: null };
      } else {
        setDraftPersistenceError(true);
        setDraftPersistenceMessage(draftClearResult.status === "conflict"
          ? "Song created. A newer saved draft was left untouched; review it before creating another song."
          : "Song created, but this device could not remove the saved recovery draft. Review it before creating another song.");
      }
      setJustCreated(true);
      dispatch(resetCreateItem());
      try {
        await dispatchNewItem(newItem, { draftCleanupStatus: draftClearResult.status });
      } catch {
        setCreateError("The song was saved, but could not be attached. Search the library and try attaching it again.");
      } finally {
        finishSongCreation();
      }
      return;
    }

    if (selectedType === "free") {
      if (isCreatingItemRef.current) return;
      isCreatingItemRef.current = true;
      setIsCreatingItem(true);
      onCreatingChange?.(true);
      try {
        let newItem: ItemState;
        try {
          newItem = await createNewFreeForm({
            name: itemName,
            list,
            db,
            background: defaultFreeFormBackground.background,
            mediaInfo: defaultFreeFormBackground.mediaInfo,
            brightness: defaultFreeFormBackgroundBrightness,
            text: draftText,
            emptyItem: !isEmbedded && !draftText.trim(),
            overflow: defaultFreeFormFontMode,
            shouldSendTo,
          });
        } catch {
          setCreateError("Could not create the custom document. Check your connection and try again.");
          return;
        }

        setJustCreated(true);
        dispatch(resetCreateItem());
        dispatchNewItem(newItem);
      } finally {
        isCreatingItemRef.current = false;
        setIsCreatingItem(false);
        onCreatingChange?.(false);
      }
      return;
    }

    if (selectedType === "bible") {
      dispatch(patchCreateItemDraft(createItemDraft));
      navigate(`${controllerBasePath}/bible?name=${encodeURI(itemName)}`);
      return;
    }

    if (selectedType === "timer") {
      const duration = hours * 3600 + minutes * 60 + seconds;
      const newItem = await createNewTimer({
        name: itemName,
        list,
        db,
        hostId: hostId || "",
        duration,
        countdownTime: time,
        timerType,
        background: defaultTimerBackground.background,
        mediaInfo: defaultTimerBackground.mediaInfo,
        brightness: defaultTimerBackgroundBrightness,
        shouldSendTo,
      });

      setJustCreated(true);
      dispatch(resetCreateItem());
      dispatchNewItem(newItem);
      if (newItem.timerInfo) {
        dispatch(addTimer(newItem.timerInfo));
      }
      return;
    }
  };

  const addItem = () => {
    if (!existingItem) return;
    dispatch(addItemToItemList(existingItem));
    setJustAdded(true);
    setTimeout(() => setJustAdded(false), 2000);
  };

  let createButtonLabel = `Create ${selectedTypeLabel}`;
  if (justCreated) {
    createButtonLabel = "Created.";
  } else if (isEmbedded) {
    createButtonLabel = "Create and attach";
  }
  const customTextLabel = isEmbedded ? "Text" : "Text (optional)";
  const isCompactCustomText = selectedType === "free" && !isEmbedded;

  const songTxtImportControl = (
    <SongTxtImport
      key={`${createItemDraft.draftId}:${db?.name ?? "local"}`}
      hasDraft={Boolean(itemName.trim() || text.trim() || songArtist.trim() || songAlbum.trim() || songMetadata)}
      disabled={!canCreateSongContent}
      buttonVariant={isStandaloneSongLibraryCreate ? "secondary" : "primary"}
      onApply={imported => {
        updateCreateItemDraft({
          name: imported.title,
          text: imported.lyrics,
          songArtist: imported.metadata.artistName,
          songAlbum: "",
          songMetadata: imported.metadata,
          lyricsImportCandidates: [],
          lyricsImportError: "",
        });
        setDuplicateReview(false);
      }}
    />
  );

  const enterOrPasteLyrics = () => {
    setCreationMethodNotice("");
    setMobileSongTab("create");
    window.requestAnimationFrame(() => {
      const lyricsEntry = lyricsEntryRef.current;
      lyricsEntry?.scrollIntoView?.({ block: "center", behavior: "smooth" });
      lyricsEntry?.focus({ preventScroll: true });
    });
  };

  const findLyricsOnline = () => {
    setMobileSongTab("create");
    if (!itemName.trim()) {
      setCreationMethodNotice("Enter a song name first, then search online for lyrics.");
      const titleInput = document.getElementById("create-song-name");
      titleInput?.scrollIntoView?.({ block: "center", behavior: "smooth" });
      titleInput?.focus({ preventScroll: true });
      return;
    }
    setCreationMethodNotice("");
    void importLyricsFromLrclib();
  };

  const lyricsImportPanel = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-x-hidden">
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-lg font-semibold text-neutral-100">Choose song</h3>
        <Button
          type="button"
          variant="tertiary"
          className="shrink-0 px-2"
          onClick={dismissLyricsImportPanel}
          svg={X}
          color="#94a3b8"
          aria-label="Close import lyrics"
        />
      </div>
      <LyricsImportQuerySummary
        entries={buildLyricsImportQueryEntries({
          primaryLabel: "Name",
          primaryValue: itemName,
          artist: songArtist,
          album: songAlbum,
        })}
      />
      <p className="text-sm text-neutral-300">
        Select a result below to import into this draft.
      </p>
      {isImportingLyrics ? (
        <div
          className="flex min-h-0 flex-1 items-center justify-center text-sm text-neutral-300"
          role="status"
          aria-label="Loading lyrics results"
        >
          <Spinner size="sm" width="20px" className="mr-2 shrink-0" />
          Searching for lyrics...
        </div>
      ) : (
        <ul className="scrollbar-variable flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
          {lyricsImportCandidates.map((candidate) => {
            const lyricsText = getImportableLyricsFromTrack(candidate);
            let lyricsStatus: ReactNode = null;
            if (candidate.source === "genius") {
              const candidateKey = getLyricsImportCandidateKey(candidate);
              lyricsStatus = (
                <p className="text-sm text-neutral-400" role="status">
                  {geniusHydrationFailures.has(candidateKey)
                    ? "Genius lyrics are unavailable for this result."
                    : "Lyrics loading from Genius..."}
                </p>
              );
            }

            return (
              <li
                key={getLyricsImportCandidateKey(candidate)}
                className="rounded-md bg-neutral-950/30 p-3 backdrop-blur-md"
              >
                <div className="flex flex-col gap-1">
                  <div className="flex min-w-0 items-start justify-between gap-3">
                    <p className="min-w-0 wrap-break-word font-semibold text-neutral-100">
                      {candidate.trackName}
                    </p>
                    <span
                      className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${getLyricsImportSourceBadgeClass(
                        candidate.source,
                      )}`}
                    >
                      {getLyricsImportSourceLabel(candidate.source)}
                    </span>
                  </div>
                  <p className="text-sm text-neutral-300">
                    {candidate.artistName}
                    {candidate.albumName ? ` • ${candidate.albumName}` : ""}
                  </p>
                  {candidate.durationMs ? (
                    <p className="text-xs text-neutral-400">
                      {(candidate.durationMs / 1000).toFixed(0)} seconds
                    </p>
                  ) : null}
                  {lyricsText.trim() ? (
                    <LyricsImportLyricsPreview lyricsText={lyricsText} />
                  ) : lyricsStatus}
                  <div className="flex flex-wrap items-center gap-2 pt-2">
                    {lyricsText.trim() ? (
                      <Button
                        type="button"
                        variant="tertiary"
                        svg={LayoutList}
                        color="#22d3ee"
                        aria-label="View lyrics"
                        onClick={() => setViewLyricsCandidate(candidate)}
                      >
                        View lyrics
                      </Button>
                    ) : null}
                    <Button
                      variant="cta"
                      className="min-w-0 flex-1 justify-center"
                      svg={Import}
                      disabled={!canCreateSongContent}
                      onClick={() => {
                        const importOwner = lyricsCandidatesOwnerRef.current;
                        if (importOwner) {
                          void applyLrclibImport(candidate, importOwner);
                        }
                      }}
                    >
                      Use Lyrics
                    </Button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );

  const resumeSavedDraft = () => {
    if (!savedDraftConflict) return;
    const { draftId: _draftId, ...restored } = savedDraftConflict;
    dispatch(setCreateItem({ ...restored, draftOwnerKey: draftStorageKey }));
    persistedDraftBaselineRef.current = { ownerKey: draftStorageKey, draft: savedDraftConflict };
    setSavedDraftConflict(null);
    setRestoredDraftNotice(true);
    setDraftSavedOnDevice(true);
    setDraftPersistenceError(false);
  };

  const replaceSavedDraft = () => {
    if (!savedDraftConflict) return;
    if (legacyDraftConflict) {
      setDraftPersistenceError(true);
      return;
    }
    const currentDraft = createItemDraftRef.current;
    const replaced = replaceCreateItemDraft(draftOwner, currentDraft, savedDraftConflict);
    if (replaced.status !== "saved") {
      setDraftPersistenceError(true);
      if (replaced.status === "conflict" && replaced.draft) setSavedDraftConflict(replaced.draft);
      return;
    }
    persistedDraftBaselineRef.current = { ownerKey: draftStorageKey, draft: currentDraft };
    dispatch(patchCreateItemDraft({ draftOwnerKey: draftStorageKey }));
    setSavedDraftConflict(null);
    setShowReplaceSavedDraftConfirmation(false);
    setRestoredDraftNotice(false);
    setDraftPersistenceError(false);
  };

  const resolveLegacyConflict = (keep: "canonical" | "legacy") => {
    if (savedDraftConflict) return;
    const expectedRecovery = {
      canonicalDraft: persistedDraftBaselineRef.current.ownerKey === draftStorageKey
        ? persistedDraftBaselineRef.current.draft
        : null,
      legacyDraft: legacyDraftConflict,
    };
    const resolved = resolveCreateItemDraftConflict(draftOwner, expectedRecovery, keep);
    if (resolved.status !== "saved" || !resolved.draft) {
      setDraftPersistenceError(true);
      return;
    }
    const { draftId: _draftId, ...restored } = resolved.draft;
    dispatch(setCreateItem({ ...restored, draftOwnerKey: draftStorageKey }));
    persistedDraftBaselineRef.current = { ownerKey: draftStorageKey, draft: resolved.draft };
    setLegacyDraftConflict(null);
    setSavedDraftConflict(null);
    setRestoredDraftNotice(true);
    setDraftSavedOnDevice(true);
    setDraftPersistenceError(false);
  };

  const continueBackNavigation = () => {
    if (isCreatingItemRef.current) return;
    const backDelta = pendingBackDelta;
    const nativeCanGoBack = pendingNativeBack;
    setPendingBackDelta(null);
    setPendingNativeBack(null);
    if (backDelta !== null) {
      allowingPopRef.current = true;
      window.history.go(backDelta);
    } else if (nativeCanGoBack) {
      allowingPopRef.current = true;
      navigate(-1);
    } else if (nativeCanGoBack === false && onCancel) {
      onCancel();
    } else if (nativeCanGoBack === false) {
      navigate(controllerBasePath, { replace: true });
    }
  };

  const leaveWithDraft = () => {
    if (isCreatingItemRef.current) return;
    if (savedDraftConflict || legacyDraftConflict) return;
    if (!draftScopeReady || createItemDraftRef.current.draftOwnerKey !== draftStorageKey ||
      !draftOwner || !saveCreateItemDraft(draftOwner, createItemDraftRef.current,
        persistedDraftBaselineRef.current.ownerKey === draftStorageKey
          ? persistedDraftBaselineRef.current.draft
          : undefined)) {
      setDraftPersistenceError(true);
      setDraftSavedOnDevice(false);
      return;
    }
    persistedDraftBaselineRef.current = { ownerKey: draftStorageKey, draft: createItemDraftRef.current };
    setDraftPersistenceError(false);
    setDraftSavedOnDevice(true);
    continueBackNavigation();
  };

  const discardDraftAndLeave = () => {
    if (isCreatingItemRef.current) return;
    const clearResult = !savedDraftConflict && !legacyDraftConflict
      ? clearCreateItemDraftIfUnchanged(
          draftOwner,
          persistedDraftBaselineRef.current.ownerKey === draftStorageKey
            ? persistedDraftBaselineRef.current.draft
            : createItemDraftRef.current,
      )
      : { status: "cleared" as const };
    if (clearResult.status !== "cleared") {
      setDraftPersistenceError(true);
      setDraftPersistenceMessage(clearResult.status === "conflict"
        ? "Another open screen changed or cleared this draft. The saved copy was left untouched; review it before discarding."
        : "This device could not remove the saved draft. It remains available on this device; keep editing and try again.");
      if (clearResult.status === "conflict" && clearResult.draft) setSavedDraftConflict(clearResult.draft);
      return;
    }
    dispatch(resetCreateItem());
    setDraftSavedOnDevice(false);
    setPendingBackDelta(null);
    setPendingNativeBack(null);
    continueBackNavigation();
  };

  const requestCancelCreateItem = () => {
    if (isCreatingItemRef.current) return;
    if (!draftHasMeaningfulChanges) {
      dispatch(resetCreateItem());
      onCancel?.();
      return;
    }
    setShowCancelDraftDialog(true);
  };

  const saveDraftAndCancel = () => {
    if (savedDraftConflict || legacyDraftConflict || !draftScopeReady ||
      createItemDraftRef.current.draftOwnerKey !== draftStorageKey || !draftOwner ||
      !saveCreateItemDraft(draftOwner, createItemDraftRef.current,
        persistedDraftBaselineRef.current.ownerKey === draftStorageKey
          ? persistedDraftBaselineRef.current.draft
          : undefined)) {
      setDraftPersistenceError(true);
      return;
    }
    persistedDraftBaselineRef.current = { ownerKey: draftStorageKey, draft: createItemDraftRef.current };
    setDraftPersistenceError(false);
    setDraftSavedOnDevice(true);
    setShowCancelDraftDialog(false);
    onCancel?.();
  };

  const discardDraftAndCancel = () => {
    const clearResult = !savedDraftConflict && !legacyDraftConflict
      ? clearCreateItemDraftIfUnchanged(
          draftOwner,
          persistedDraftBaselineRef.current.ownerKey === draftStorageKey
            ? persistedDraftBaselineRef.current.draft
            : createItemDraftRef.current,
      )
      : { status: "cleared" as const };
    if (clearResult.status !== "cleared") {
      setDraftPersistenceError(true);
      setDraftPersistenceMessage(clearResult.status === "conflict"
        ? "Another open screen changed or cleared this draft. The saved copy was left untouched; review it before discarding."
        : "This device could not remove the saved draft. It remains available on this device; keep editing and try again.");
      if (clearResult.status === "conflict" && clearResult.draft) setSavedDraftConflict(clearResult.draft);
      return;
    }
    dispatch(resetCreateItem());
    setDraftSavedOnDevice(Boolean(savedDraftConflict));
    setShowCancelDraftDialog(false);
    onCancel?.();
  };

  const resumeSavedDraftAndCancel = () => {
    resumeSavedDraft();
    setShowCancelDraftDialog(false);
    onCancel?.();
  };

  const openExistingSongFromDuplicate = (song: ServiceItem) => {
    if (!draftScopeReady || createItemDraftRef.current.draftOwnerKey !== draftStorageKey) {
      setDraftPersistenceError(true);
      return;
    }
    if (hasMeaningfulCreateItemDraft(createItemDraftRef.current) &&
      !saveCreateItemDraft(draftOwner, createItemDraftRef.current,
        persistedDraftBaselineRef.current.ownerKey === draftStorageKey
          ? persistedDraftBaselineRef.current.draft
          : undefined)) {
      setDraftPersistenceError(true);
      setDraftSavedOnDevice(false);
      return;
    }
    if (hasMeaningfulCreateItemDraft(createItemDraftRef.current)) {
      persistedDraftBaselineRef.current = { ownerKey: draftStorageKey, draft: createItemDraftRef.current };
    }
    setDraftPersistenceError(false);
    setDraftSavedOnDevice(hasMeaningfulCreateItemDraft(createItemDraftRef.current));
    onSelectExistingSong?.(song);
  };

  return (
    <ErrorBoundary>
      <Modal
        isOpen={isCreatingItem}
        onClose={() => undefined}
        title={selectedType === "song" ? "Creating song" : "Creating item"}
        busy
        showCloseButton={false}
        ariaLabel={selectedType === "song" ? "Creating song" : "Creating item"}
      >
        <p className="flex items-center gap-3 text-sm text-gray-200" role="status" aria-live="polite">
          <Spinner size="sm" />
          Saving your {selectedType === "song" ? "song" : "item"}. Keep WorshipSync open until this finishes.
        </p>
      </Modal>
      <Modal
        isOpen={pendingBackDelta !== null || pendingNativeBack !== null}
        onClose={() => {
          setPendingBackDelta(null);
          setPendingNativeBack(null);
        }}
        title="Leave song creation?"
        size="sm"
        showCloseButton={false}
        ariaLabel="Leave song creation?"
      >
        {savedDraftConflict ? (
          <p className="mb-6 text-sm text-gray-200" role="status">
            Choose whether to resume the saved draft or replace it before leaving.
          </p>
        ) : (
          <p className="mb-6 text-sm text-gray-200">
            {draftPersistenceError
              ? draftPersistenceMessage || "A recovery copy could not be saved on this device. Stay here to keep working, or discard the draft before leaving."
              : "Your unfinished song draft will be saved on this device so you can resume it later."}
          </p>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="secondary"
            className="min-h-11"
            onClick={() => {
              setPendingBackDelta(null);
              setPendingNativeBack(null);
            }}
          >
            Stay here
          </Button>
          <Button
            type="button"
            variant="destructive"
            className="min-h-11"
            onClick={discardDraftAndLeave}
            disabled={Boolean(savedDraftConflict)}
          >
            Discard draft and leave
          </Button>
          <Button
            type="button"
            variant="primary"
            className="min-h-11"
            onClick={leaveWithDraft}
            disabled={Boolean(savedDraftConflict) || draftPersistenceError}
          >
            Leave with draft
          </Button>
        </div>
      </Modal>
      <ConfirmDialog
        open={Boolean(pendingLyricsImport)}
        title="Replace song draft content?"
        description="The imported lyrics and song details will replace the content already entered in this draft."
        confirmLabel="Replace draft content"
        cancelLabel="Keep editing"
        destructive
        onConfirm={() => {
          const pending = pendingLyricsImport;
          setPendingLyricsImport(null);
          if (pending) void applyLrclibImport(pending.candidate, pending.owner, true);
        }}
        onCancel={() => setPendingLyricsImport(null)}
      />
      <ConfirmDialog
        open={showReplaceSavedDraftConfirmation}
        title="Replace the saved song draft?"
        description="This removes the saved draft from this device. The song currently in the form will be kept instead."
        confirmLabel="Replace saved draft"
        cancelLabel="Keep saved draft"
        destructive
        onConfirm={replaceSavedDraft}
        onCancel={() => setShowReplaceSavedDraftConfirmation(false)}
      />
      <Modal
        isOpen={showCancelDraftDialog}
        onClose={() => setShowCancelDraftDialog(false)}
        title={savedDraftConflict ? "Choose a song draft" : "Leave song creation?"}
        size="sm"
        showCloseButton={false}
      >
        <p className="mb-6 text-sm text-gray-200">
          {savedDraftConflict
            ? "A different unfinished song is already saved for this account, church, and creation context. Choose which draft to keep."
            : "Keep working on this song now, save it to resume later, or discard the unfinished draft."}
        </p>
        <div className="flex flex-col gap-2">
          <Button type="button" variant="secondary" className="min-h-11" onClick={() => setShowCancelDraftDialog(false)}>
            Keep editing
          </Button>
          {savedDraftConflict ? (
            <>
              <Button type="button" variant="primary" className="min-h-11" onClick={resumeSavedDraftAndCancel}>
                Resume saved draft and return
              </Button>
              <Button type="button" variant="destructive" className="min-h-11" onClick={discardDraftAndCancel}>
                Discard current song and return
              </Button>
            </>
          ) : (
            <>
              <Button type="button" variant="primary" className="min-h-11" onClick={saveDraftAndCancel}>
                Save draft and return
              </Button>
              <Button type="button" variant="destructive" className="min-h-11" onClick={discardDraftAndCancel}>
                Discard draft and return
              </Button>
            </>
          )}
        </div>
      </Modal>
      <ViewExternalLyricsDrawer
        candidate={viewLyricsCandidate}
        isOpen={Boolean(viewLyricsCandidate)}
        isMobile={isMobile}
        onClose={() => setViewLyricsCandidate(null)}
        portalContainer={drawerPortalContainer}
      />
      <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
        {restoredDraftNotice ? (
          <p className="sr-only" role="status" aria-live="polite">
            Unfinished song draft restored.
          </p>
        ) : null}
        {draftHasMeaningfulChanges && draftSavedOnDevice && !draftPersistenceError && !savedDraftConflict && !legacyDraftConflict ? (
          <p className="sr-only" role="status" aria-live="polite">
            Draft saved on this device.
          </p>
        ) : null}
        {draftPersistenceError ? (
          <p className="mx-4 mt-2 rounded-md border border-amber-300/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-100" role="alert">
            {savedDraftConflict || legacyDraftConflict
              ? "Another saved draft changed in this workflow. Persistence is paused until you choose which saved version to keep."
              : draftPersistenceMessage || "This device could not save a recovery copy. Keep this page open until the song is created or copy your lyrics before leaving."}
          </p>
        ) : null}
        {legacyDraftConflict ? (
          <section className="mx-4 mt-2 space-y-2 rounded-md border border-amber-300/40 bg-amber-500/10 p-3" aria-label="Multiple saved song drafts">
            <p className="text-sm text-amber-100">
              Two different drafts are saved for this workflow. Choose one to keep. The other will be removed only after your choice is saved.
            </p>
            {savedDraftConflict ? (
              <p className="text-sm text-amber-200">Resolve the draft shown below before choosing between the saved copies.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="secondary" className="min-h-11" onClick={() => resolveLegacyConflict("canonical")}>
                  Keep current saved draft
                </Button>
                <Button type="button" variant="destructive" className="min-h-11" onClick={() => resolveLegacyConflict("legacy")}>
                  Use earlier saved draft
                </Button>
              </div>
            )}
          </section>
        ) : null}
        {savedDraftConflict ? (
          <section className="mx-4 mt-2 space-y-2 rounded-md border border-amber-300/40 bg-amber-500/10 p-3" aria-label="Unfinished song draft">
            <p className="text-sm text-amber-100">
              Another unfinished song draft is saved for this account, church, and creation context. Resume it or replace it with the song in this form.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="secondary" className="min-h-11" onClick={resumeSavedDraft}>
                Resume saved draft
              </Button>
              <Button type="button" variant="destructive" className="min-h-11" onClick={() => setShowReplaceSavedDraftConfirmation(true)}>
                Replace saved draft
              </Button>
            </div>
          </section>
        ) : null}
        {isEmbedded && onCancel ? (
          <div className="shrink-0 px-4 pt-1">
            <Button
              type="button"
              variant="tertiary"
              className="justify-start"
              disabled={justCreated || isCreatingItem}
              onClick={requestCancelCreateItem}
            >
              Back to {embeddedType === "free" ? "custom document" : "song"} search
            </Button>
          </div>
        ) : null}
        {heading ? (
          <h2 className="mt-2 shrink-0 px-4 text-center text-2xl font-semibold">
            {heading}
          </h2>
        ) : null}
        {isStandaloneSongLibraryCreate && selectedType === "song" ? (
          <section aria-label="Song creation methods" className="mx-4 mb-1 shrink-0 border-b border-gray-700 pb-3">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-400">Start your song</p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <Button type="button" variant="secondary" className="min-h-11 justify-center" disabled={!canCreateSongContent} onClick={enterOrPasteLyrics}>
                Enter or paste lyrics
              </Button>
              <Button type="button" variant="secondary" className="min-h-11 justify-center" disabled={!canCreateSongContent || isImportingLyrics} onClick={findLyricsOnline}>
                {isImportingLyrics ? "Searching online…" : "Find lyrics online"}
              </Button>
              <div className="min-w-0">{songTxtImportControl}</div>
            </div>
            <p className="mt-2 text-xs text-gray-400">Online and TXT lyrics return to this form for review before you create the song.</p>
            {creationMethodNotice ? <p className="mt-2 text-sm text-amber-200" role="status">{creationMethodNotice}</p> : null}
          </section>
        ) : null}
        <div
          className={cn(
            "flex min-h-0 w-full min-w-0 flex-1 flex-col gap-3 overflow-x-hidden px-4 pb-2 pt-2",
            showLyricsImportPanel &&
            "lg:flex-row lg:items-stretch lg:justify-start lg:gap-4 lg:overflow-y-hidden",
          )}
        >
          {showLyricsImportPanel && (
            <Tabs
              value={mobileSongTab}
              onValueChange={(v) => setMobileSongTab(v as MobileSongTab)}
              className="w-full shrink-0 gap-0 lg:hidden"
            >
              <TabsList variant="line" className={lineTabsListShellClassName}>
                <TabsTrigger
                  value="create"
                  className={lineTabsTriggerClassName}
                >
                  Create
                </TabsTrigger>
                <TabsTrigger
                  value="import"
                  className={lineTabsTriggerClassName}
                >
                  Import lyrics
                </TabsTrigger>
              </TabsList>
            </Tabs>
          )}
          <div
            className={cn(
              "flex min-h-0 w-full flex-col overflow-x-hidden overflow-y-auto rounded-md border border-white/10 bg-neutral-900/35 p-4 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.06)] backdrop-blur-xl [scrollbar-gutter:stable] lg:min-w-0 lg:max-w-2xl",
              showLyricsImportPanel ? "lg:flex-1 lg:basis-0" : "lg:w-1/2",
              (selectedType === "song" || selectedType === "free") &&
              "flex min-h-0 flex-1 flex-col",
              showLyricsImportPanel &&
              mobileSongTab === "import" &&
              "max-lg:hidden",
            )}
          >
            <div className="flex shrink-0 flex-col gap-2">
              <Input
                id={isStandaloneSongLibraryCreate ? "create-song-name" : undefined}
                value={itemName}
                onChange={(val) => updateCreateItemDraft({ name: val as string })}
                label={selectedType === "song" ? "Song name" : "Item Name"}
                className="text-base"
                disabled={selectedType === "song" && !canCreateSongContent}
                data-ignore-undo="true"
              />
              {existingItem && !isEmbedded && (
                <p className="flex w-full items-center rounded-md bg-neutral-700/90 p-1 text-sm text-cyan-400">
                  <span className="italic font-semibold mr-2">"{existingItem.name}"</span>
                  <span> already exists.</span>
                  <Button
                    variant="tertiary"
                    onClick={addItem}
                    svg={justAdded ? Check : Plus}
                    color={justAdded ? "#84cc16" : "#22d3ee"}
                    disabled={justAdded}
                  >
                    {justAdded ? "Added." : "Add to outline"}
                  </Button>
                </p>
              )}
              {existingItem && isEmbedded && (
                <p className="rounded-md bg-neutral-700/90 p-2 text-sm text-cyan-300">
                  A {embeddedType === "free" ? "custom document" : "song"} named
                  &ldquo;{existingItem.name}&rdquo; already exists.
                  {embeddedType === "free"
                    ? " Go back to attach the existing one."
                    : " You can still create another, or go back and attach the existing one."}
                </p>
              )}
              {!isEmbedded && (
                <RadioGroup
                  value={selectedType}
                  onValueChange={(v) =>
                    updateCreateItemDraft({
                      type: v as ItemType,
                      hasUserSelectedType: true,
                    })
                  }
                  className="flex flex-col gap-2"
                >
                  {itemTypes.map((itemType) => (
                    <div
                      key={itemType.type}
                      className="flex w-full min-w-0 items-center gap-3"
                    >
                      <Icon
                        className="size-6 shrink-0 self-center"
                        svg={svgMap.get(itemType.type) || FileQuestion}
                        color={iconColorMap.get(itemType.type)}
                      />
                      <RadioButton
                        optionValue={itemType.type}
                        label={itemType.label}
                        textSize="text-base"
                        className="min-w-0 flex-1"
                        data-ignore-undo="true"
                      />
                    </div>
                  ))}
                </RadioGroup>
              )}
            </div>

            {selectedType === "song" && (
              <div className="mt-2 flex shrink-0 flex-col">
                <div className="rounded-md p-3">
                  <div className="grid gap-2 md:grid-cols-2">
                    <Input
                      value={songArtist}
                      onChange={(val) =>
                        updateCreateItemDraft({ songArtist: val as string })
                      }
                      label="Artist"
                      className="text-base"
                      disabled={!canCreateSongContent}
                      data-ignore-undo="true"
                    />
                    <Input
                      value={songAlbum}
                      onChange={(val) =>
                        updateCreateItemDraft({ songAlbum: val as string })
                      }
                      label="Album"
                      className="text-base"
                      disabled={!canCreateSongContent}
                      data-ignore-undo="true"
                    />
                  </div>
                </div>
                <div className="space-y-2 rounded-md p-3">
                  {!isStandaloneSongLibraryCreate ? songTxtImportControl : null}
                  {!isStandaloneSongLibraryCreate ? (
                    <>
                      <Button
                        variant="primary"
                        className="w-full justify-center"
                        svg={Import}
                        color="#22d3ee"
                        onClick={importLyricsFromLrclib}
                        disabled={!canCreateSongContent || !itemName.trim() || isImportingLyrics}
                      >
                        {isImportingLyrics ? "Searching online..." : "Find lyrics online"}
                      </Button>
                      <p className="text-xs text-gray-400">
                        Search by song name, artist, and album. Review results before adding lyrics, or paste lyrics below.
                      </p>
                    </>
                  ) : null}
                  {songMetadata && (
                    <p className="text-sm text-cyan-300">
                      Imported: {songMetadata.artistName} -{" "}
                      {songMetadata.trackName}
                    </p>
                  )}
                  {lyricsImportError && (
                    <p className="text-sm text-red-300">{lyricsImportError}</p>
                  )}
                </div>
              </div>
            )}

            {!hideFreeFormPasteText && (selectedType === "song" || selectedType === "free") && (
              <TextArea
                {...(selectedType === "song" ? { id: "create-song-lyrics" } : {})}
                ref={selectedType === "song" ? lyricsEntryRef : undefined}
                textareaClassName={
                  isCompactCustomText
                    ? "min-h-24 max-h-[40vh] overflow-y-auto rounded-md"
                    : "min-h-56 rounded-md"
                }
                className={cn(
                  "min-h-auto w-full flex-1",
                  selectedType === "song" ? "mt-3" : "mt-2",
                )}
                label={selectedType === "song" ? "Lyrics" : customTextLabel}
                description={
                  selectedType === "song"
                    ? "Paste lyrics here."
                    : "Paste text here."
                }
                rows={isCompactCustomText ? 2 : undefined}
                autoResize={isCompactCustomText}
                value={text}
                onChange={(val) => updateCreateItemDraft({ text: val as string })}
                disabled={selectedType === "song" && !canCreateSongContent}
                data-ignore-undo="true"
              />
            )}

            {(selectedType === "song" ||
              (selectedType === "free" &&
                (isEmbedded || Boolean(text.trim())))) && (
              <RemoveParentheticalsToggle
                value={removeParentheticals}
                onChange={setRemoveParentheticals}
                className="mt-2 shrink-0 px-1"
              />
            )}

            {selectedType === "timer" && (
              <div className="mt-2 flex shrink-0 flex-col gap-2">
                <RadioGroup
                  value={timerType}
                  onValueChange={(v) =>
                    updateCreateItemDraft({
                      timerType: v as "timer" | "countdown",
                    })
                  }
                  className="flex gap-4"
                >
                  <RadioButton
                    optionValue="timer"
                    label="Timer"
                    textSize="text-base"
                    data-ignore-undo="true"
                  />
                  <RadioButton
                    optionValue="countdown"
                    label="Countdown"
                    textSize="text-base"
                    data-ignore-undo="true"
                  />
                </RadioGroup>
                {timerType === "countdown" && (
                  <div className="flex gap-2">
                    <Input
                      type="time"
                      label="Countdown To"
                      value={time}
                      onChange={(val) =>
                        updateCreateItemDraft({ time: val as string })
                      }
                      data-ignore-undo="true"
                    />
                  </div>
                )}
                {timerType === "timer" && (
                  <div className="flex gap-2">
                    <Input
                      label="Hours"
                      type="number"
                      min={0}
                      value={hours}
                      onChange={(val) =>
                        updateCreateItemDraft({ hours: Number(val) || 0 })
                      }
                      data-ignore-undo="true"
                    />
                    <Input
                      label="Minutes"
                      type="number"
                      min={0}
                      max={59}
                      value={minutes}
                      onChange={(val) =>
                        updateCreateItemDraft({ minutes: Number(val) || 0 })
                      }
                      data-ignore-undo="true"
                    />
                    <Input
                      label="Seconds"
                      type="number"
                      min={0}
                      max={59}
                      value={seconds}
                      onChange={(val) =>
                        updateCreateItemDraft({ seconds: Number(val) || 0 })
                      }
                      data-ignore-undo="true"
                    />
                  </div>
                )}
              </div>
            )}

            {!isEmbedded && (
              <div className="mt-4 shrink-0 rounded-lg border border-white/10 bg-gray-950/70 px-3 py-2">
                <CollapsibleSectionTrigger
                  label="Advanced"
                  expanded={isAdvancedExpanded}
                  onExpandedChange={setIsAdvancedExpanded}
                  className="-mx-1 px-1"
                />
                {isAdvancedExpanded && (
                  <div className="mt-1 flex flex-col items-center gap-2 border-t border-white/10 pt-2">
                    <p className="text-sm font-medium text-gray-200">Sends to:</p>
                    <SendTargets
                      shouldSendTo={shouldSendTo}
                      layout="wrap"
                      onChange={(patch) =>
                        setShouldSendTo((prev) => ({ ...prev, ...patch }))
                      }
                    />
                  </div>
                )}
              </div>
            )}
            <div className="mt-3 flex shrink-0 flex-col gap-2">
              {duplicateReview && duplicateSongs.length > 0 && <section aria-label="Possible duplicate songs" className="space-y-2 rounded-md border border-amber-300/30 p-3">
                <p className="text-sm text-amber-200">These songs may already be in your library. You can return to editing or create a separate song.</p>
                {duplicateSongs.map(song => {
                  const songDocument = songDocuments.find((document) => document._id === song._id);
                  const details = [
                    songDocument?.songMetadata?.artistName,
                    songDocument?.songMetadata?.albumName,
                    songDocument?.arrangements?.length
                      ? `${songDocument.arrangements.length} ${songDocument.arrangements.length === 1 ? "arrangement" : "arrangements"}`
                      : undefined,
                  ].filter(Boolean).join(" · ");
                  const actionLabel = existingSongActionLabel ?? (isEmbedded ? "Attach" : "Open");
                  return (
                    <div key={song._id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-white/10 px-3 py-2">
                      <div className="min-w-0">
                        <p className="break-words text-sm font-medium text-white">{song.name}</p>
                        {details ? <p className="text-xs text-gray-300">{details}</p> : null}
                      </div>
                      {isEmbedded && !onSelectExistingSong ? null : (
                        <Button variant="tertiary" className="min-h-11 shrink-0" onClick={() => {
                          if (isEmbedded) openExistingSongFromDuplicate(song);
                          else goToItem(song._id, song.listId || song._id);
                        }}>{actionLabel} {song.name}</Button>
                      )}
                    </div>
                  );
                })}
                <Button variant="tertiary" onClick={() => setDuplicateReview(false)}>Return to editing</Button>
                <Button
                  variant="primary"
                  disabled={isCreatingItem || !canCreateSongContent || (isEmbedded && !canCreateEmbeddedItem)}
                  onClick={() => void createItem(true)}
                >
                  Create separate song
                </Button>
              </section>}
              {selectedType === "song" && !canCreateSongContent ? (
                <p className="text-sm text-amber-200" role="status">
                  Your access allows you to browse songs, but not create or edit them.
                </p>
              ) : isEmbedded && !canCreateEmbeddedItem ? (
                <p className="text-sm text-amber-200" role="status">
                  {`${embeddedType === "free" ? "Custom document" : "Song"} library is still connecting.`}
                </p>
              ) : null}
              {createError ? (
                <p className="text-sm text-red-200" role="alert">
                  {createError}
                </p>
              ) : null}
              <Button
                disabled={
                  !itemName ||
                  (selectedType !== "song" && !!existingItem) ||
                  justCreated ||
                  isCreatingItem ||
                  Boolean(savedDraftConflict) ||
                  Boolean(legacyDraftConflict) ||
                  (selectedType === "song" && !canCreateSongContent) ||
                  (isEmbedded && !canCreateEmbeddedItem)
                }
                variant="cta"
                className="w-full justify-center text-base"
                onClick={() => void createItem()}
                svg={justCreated ? Check : Plus}
                color={justCreated ? "#84cc16" : undefined}
              >
                {isCreatingItem ? "Creating..." : createButtonLabel}
              </Button>
            </div>
          </div>
          {showLyricsImportPanel && (
            <div
              className={cn(
                "flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden rounded-md border border-white/10 bg-neutral-900/35 p-4 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.06)] backdrop-blur-xl lg:max-h-full lg:max-w-2xl lg:flex-1 lg:basis-0",
                mobileSongTab === "create" && "max-lg:hidden",
              )}
            >
              {lyricsImportPanel}
            </div>
          )}
        </div>
      </div>
    </ErrorBoundary>
  );
};

export default CreateItem;
