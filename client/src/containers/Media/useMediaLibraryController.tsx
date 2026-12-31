import { getActiveItemSlides } from "../../utils/activeItemSlides";
import { getActiveContentDatabaseOwner } from "../../store/deferredItemMutations";
import { flushSync } from "react-dom";
import { isControllerWorkspacePath } from "../../utils/controllerWorkspace";
import { selectItemEntries } from "../../store/itemLibrarySelectors";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useStore } from "react-redux";
import { Cable, ExternalLink, Folder, MonitorUp } from "lucide-react";
import Button from "../../components/Button/Button";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { useDispatch, useSelector, useMediaSelection } from "../../hooks";
import { MediaFolder, MediaRouteKey, MediaType } from "../../types";
import {
  addItemToMediaList,
  removeItemFromMediaList,
  removeMediaItemFromRemote,
  setMediaListAndFolders,
  updateMediaItemFields,
} from "../../store/mediaSlice";
import { mediaInfoType } from "./cloudinaryTypes";
import type { MediaUploadInputRef } from "./MediaUploadInput";
import type { MuxUploadResult } from "./MediaUploadInput.types";
import {
  deleteLocalImage,
  enqueueLocalImageCloudCleanup,
  getLocalImageUploadJob,
} from "../../utils/localImageAssets";
import { deleteLocalVideoFile } from "../../utils/localVideoFileAssets";
import { removeDownloadedVideoAssetIfUnreferenced, removeDownloadedVideoMuxAssetIfUnreferenced } from "../../components/DesktopVideoDownloadManager/persistDownloadedVideoMedia";
import {
  isDesktopCaptureKind,
  isDesktopCaptureSourceMissingError,
} from "../../utils/localVideoInput";
import {
  buildLocalVideoInputSendPresentation,
  isLocalVideoInputMedia,
  mediaHasSendableContent,
  sendLocalVideoInputWithWarmCapture,
} from "../../utils/localVideoMediaLibrary";
import generateRandomId from "../../utils/generateRandomId";
import {
  extractPublicId,
} from "../../utils/cloudinaryUtils";
import {
  deleteCloudinaryMediaAsset,
  deleteChurchMuxAsset,
} from "../../api/providerStorage";
import {
  setMediaItems,
  setMediaRouteFolder,
  replaceMediaReferencesInPreferences,
} from "../../store/preferencesSlice";
import { getMediaRouteKey } from "../../utils/mediaRouteKey";
import { sweepMediaReferencesBeforeDelete } from "../../utils/mediaReferenceSweep";
import {
  MEDIA_LIBRARY_ROOT_VIEW,
  collectSubtreeFolderIds,
  deleteFolderAndSubtree,
  deleteFolderKeepContents,
  getChildFolders,
  isMediaLibraryFolderEmpty,
  getMediaRouteFolderRepairs,
  moveMediaToFolder,
} from "../../utils/mediaFolderMutations";
import {
  buildFolderTreeSelectOptions,
  MEDIA_LIBRARY_MOVE_TO_NEW_FOLDER,
} from "../../utils/mediaLibraryFolderOptions";
import {
  buildMediaActionRouteFlags,
  buildMediaLibraryBarActions,
} from "./mediaLibraryActions";
import {
  formatMediaDimensionsLine,
  mediaLibraryDisplayName,
  normalizeMediaLibraryStoredName,
  summarizeMultiSelectMetadata,
  truncatedMediaToastLabel,
} from "./mediaLibraryMeta";
import {
  mediaMatchesOriginFilter,
  type MediaOriginFilterValue,
} from "./mediaLibraryOrigin";
import type { MediaTypeFilterValue } from "./MediaTypeFilter";
import {
  MEDIA_LIBRARY_ORANGE_FOLDER_CLASS,
  MEDIA_LIBRARY_ORANGE_FOLDER_LUCIDE,
} from "./mediaLibraryOrangeFolderIcon";
import { useLocation, useNavigate } from "react-router-dom";
import {
  useActiveControllerProfile,
  useControllerBasePath,
} from "../../context/activeController";
import { getControllerOutputs } from "../../utils/controllerProfiles";
import { selectDisplayOutputs } from "../../store/displayOutputsSlice";
import { selectControllerItem } from "../../store/controllerItemSelection";
import type { PresentationViewAction } from "../../context/transferModel";
import { RootState } from "../../store/store";
import { broadcastControllerMediaRouteFoldersUpdate, repairPersistedMediaRouteFolders } from "../../utils/controllerMediaRouteFolders";
import { repairActiveMediaRouteFolders } from "../../store/preferencesSlice";
import {
  updateProjector,
  selectOutputSlot,
} from "../../store/presentationSlice";
import {
  replaceMediaReferencesInActiveItem,
  setActiveItem,
  updateSlides,
} from "../../store/itemSlice";
import { addItemToItemList, ensureCanvaItemInItemList } from "../../store/itemListSlice";
import { createNewFreeForm, runCanvaCustomItemCreationOnce } from "../../utils/itemUtil";
import { createSlideFromMedia } from "../../utils/slideCreation";
import { deleteMediaItemAtRevisionFromPouch, flushMediaLibraryDocToPouch } from "../../utils/flushMediaLibraryDoc";
import { loadMediaLibrary, readMediaItemForDeletion } from "../../utils/mediaDocUtils";
import { mediaLibraryFlushFailureMessage } from "./mediaLibraryFlushAlerts";
import { fill } from "@cloudinary/url-gen/actions/resize";
import { ActionCreators } from "redux-undo";
import { useToast } from "../../context/toastContext";
import { useOptionalTransferActions } from "../../context/transferContext";
import type {
  MediaDeletionQueueControl,
  MediaDeletionQueueScope,
} from "../../context/transferContext";
import type { Transfer, TransferFileActivity } from "../../context/transferModel";
import { claimMediaDeletion, MediaOperationCleanupError } from "../../utils/mediaOperationClaims";
import type { ToastVariant } from "../../components/Toast/Toast";
import { type VirtualMediaGridHandle } from "./VirtualMediaGrid";
import { getCanvaMediaSource, hasValidCanvaRefreshMetadata } from "./canvaMediaSource";
import {
  hasMediaReferencesToDeletedRows,
  hasSupersededMediaReferences,
  replaceMediaReferencesForReplacement,
} from "../../utils/mediaReferenceSweep";
import { commitCanvaMediaReplacement } from "../../utils/canvaMediaReplacement";
import {
  getCanvaProviderCleanupKey,
  getCanvaProviderIdentity,
} from "../../utils/canvaProviderCleanup";
import {
  mediaFromCanvaAsset,
  type CanvaImportedAsset,
} from "../../utils/canvaImportCleanup";
import { useLocalMediaCloudShare } from "./localMediaCloudShare";
import { isLocalMediaVisibleByDefault } from "./mediaLibraryLocalAvailability";
import { buildVideoPlaybackCueForSend } from "../../utils/videoBackgroundPlayback";
import { GlobalInfoContext } from "../../context/globalInfo";
import { useMediaLibraryFocus } from "./useMediaLibraryFocus";
import { replaceMediaReferencesInPresentation as replacePresentationMediaReferences } from "../../store/presentationSlice";

const EMPTY_MEDIA_ROUTE_FOLDERS: Partial<Record<MediaRouteKey, string | null>> = {};

type MediaActivityActions = NonNullable<ReturnType<typeof useOptionalTransferActions>>;

function createMediaDeletionActivityHandoff(
  activityId: string,
  activityActions: MediaActivityActions | null,
  { continueAfterOwnerRetires = false }: { continueAfterOwnerRetires?: boolean } = {},
) {
  let ownerActive = true;
  let activityDismissed = false;
  let detachedCleanupRetry: (() => void | Promise<void>) | undefined;
  let detachedDeleteRetry: (() => void | Promise<void>) | undefined;
  let detachedCleanupRetryLabel = "Retry cleanup";
  let lastTransfer: Transfer | undefined;
  const routeActions = new Map<string, () => void>();
  const detachedActions = new Map<string, () => void>();
  const dismissDetached = () => {
    if (
      continueAfterOwnerRetires &&
      (lastTransfer?.status === "active" || lastTransfer?.status === "queued")
    ) return;
    activityDismissed = true;
    detachedActions.forEach((unregister) => unregister());
    detachedActions.clear();
    activityActions?.removeTransfer(activityId);
  };

  const replaceAction = (
    registrations: Map<string, () => void>,
    key: string,
    handler?: () => void | Promise<void>,
  ) => {
    registrations.get(key)?.();
    registrations.delete(key);
    if (!handler) return;
    const unregister = activityActions?.registerTransferAction(activityId, key, handler);
    if (unregister) registrations.set(key, unregister);
  };

  const publish = (transfer: Transfer) => {
    if (!ownerActive && !continueAfterOwnerRetires && (transfer.status === "active" || transfer.status === "queued")) return;
    lastTransfer = transfer;
    if (ownerActive) {
      activityActions?.updateTransfer(transfer);
      return;
    }
    if (activityDismissed) return;
    replaceAction(detachedActions, "retry-delete", transfer.actions?.some((action) => action.key === "retry-delete") ? detachedDeleteRetry : undefined);
    activityActions?.updateTransfer({
      ...transfer,
      canCancel: continueAfterOwnerRetires ? transfer.canCancel ?? false : false,
      blocksUnload: continueAfterOwnerRetires ? transfer.blocksUnload ?? false : false,
      actions: [
        ...(continueAfterOwnerRetires ? transfer.actions?.filter((action) => action.key === "cancel") ?? [] : []),
        ...(detachedCleanupRetry ? [{ key: "retry-cleanup", label: detachedCleanupRetryLabel }] : []),
        ...(detachedDeleteRetry && transfer.actions?.some((action) => action.key === "retry-delete")
          ? [{ key: "retry-delete", label: "Retry deletion" }] : []),
        ...((continueAfterOwnerRetires && (transfer.status === "active" || transfer.status === "queued"))
          ? []
          : [{ key: "dismiss", label: "Dismiss" }]),
      ],
    });
  };

  const publishRetired = () => {
    if (!lastTransfer || ownerActive) return;
    publish(lastTransfer);
  };

  const setDetachedCleanupRetry = (handler?: () => void | Promise<void>, label = "Retry cleanup") => {
    const cleanupWasRequired = Boolean(detachedCleanupRetry);
    detachedCleanupRetry = handler;
    detachedCleanupRetryLabel = label;
    if (!ownerActive) {
      replaceAction(detachedActions, "retry-cleanup", handler);
      if (activityDismissed && !cleanupWasRequired && handler) {
        activityDismissed = false;
        replaceAction(detachedActions, "dismiss", () => {
          dismissDetached();
        });
      }
      publishRetired();
    }
  };

  const setDetachedDeleteRetry = (handler: () => void | Promise<void>) => {
    detachedDeleteRetry = handler;
  };

  const registerRouteAction = (key: string, handler: () => void | Promise<void>) => {
    if (!ownerActive) return;
    replaceAction(routeActions, key, handler);
  };

  const retire = () => {
    if (!ownerActive) return;
    ownerActive = false;
    routeActions.forEach((unregister) => unregister());
    routeActions.clear();
    replaceAction(detachedActions, "retry-cleanup", detachedCleanupRetry);
    replaceAction(detachedActions, "dismiss", dismissDetached);
    if (lastTransfer) {
      const wasActive = lastTransfer.status === "active" || lastTransfer.status === "queued";
      publish({
        ...lastTransfer,
        ...(!continueAfterOwnerRetires && wasActive ? {
          status: "failed",
          phase: { key: "failed", label: "Media closed while deletion was pending" },
          error: { message: "Reopen Media to inspect the library and retry any remaining work." },
        } : {}),
        canCancel: continueAfterOwnerRetires ? lastTransfer.canCancel ?? false : false,
        blocksUnload: continueAfterOwnerRetires ? lastTransfer.blocksUnload ?? false : false,
      });
    }
  };

  return { publish, registerRouteAction, retire, setDetachedCleanupRetry, setDetachedDeleteRetry };
}

export type MediaLibraryPageMode = "default" | "overlayController";
export type MediaLibraryVariant = "default" | "panel";

export type UseMediaLibraryControllerArgs = {
  variant?: MediaLibraryVariant;
  pageMode?: MediaLibraryPageMode;
  onManageCanvaSource?: (media: MediaType) => void;
  onRelinkVideoInput?: (media: MediaType) => void;
  onStorageUsageChanged?: () => void;
};

const deleteCloudinaryAssetOnce = async (
  churchId: string,
  publicId: string,
  deletedIds: Set<string>,
  canContinue: () => boolean,
) => {
  if (deletedIds.has(publicId) || !canContinue()) return false;
  if (!churchId) throw new Error("Church session is unavailable.");
  await deleteCloudinaryMediaAsset(churchId, publicId);
  deletedIds.add(publicId);
  return true;
};

export function useMediaLibraryController({
  variant = "default",
  pageMode = "default",
  onManageCanvaSource,
  onRelinkVideoInput,
  onStorageUsageChanged,
}: UseMediaLibraryControllerArgs = {}) {
  const dispatch = useDispatch();
  const store = useStore<RootState>();
  const location = useLocation();
  const navigate = useNavigate();
  const controllerBasePath = useControllerBasePath();
  const { showToast, removeToast } = useToast();
  const activityActions = useOptionalTransferActions();
  const routeOwnedTransferDisposersRef = useRef(new Map<string, () => void>());
  useEffect(() => () => {
    routeOwnedTransferDisposersRef.current.forEach((dispose) => dispose());
    routeOwnedTransferDisposersRef.current.clear();
  }, []);
  const isPanelVariant = variant === "panel";

  const notifyMediaAction = useCallback(
    (message: string, variant: ToastVariant = "success") => {
      showToast(message, variant);
    },
    [showToast],
  );

  const slideBackgroundFeedbackTimeoutRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const [slideBackgroundFeedbackId, setSlideBackgroundFeedbackId] = useState<
    string | null
  >(null);

  const triggerSlideBackgroundFeedback = useCallback((feedbackId: string) => {
    setSlideBackgroundFeedbackId(feedbackId);
    if (slideBackgroundFeedbackTimeoutRef.current != null) {
      clearTimeout(slideBackgroundFeedbackTimeoutRef.current);
    }
    slideBackgroundFeedbackTimeoutRef.current = setTimeout(() => {
      slideBackgroundFeedbackTimeoutRef.current = null;
      setSlideBackgroundFeedbackId(null);
    }, 1000);
  }, []);

  useEffect(
    () => () => {
      if (slideBackgroundFeedbackTimeoutRef.current != null) {
        clearTimeout(slideBackgroundFeedbackTimeoutRef.current);
      }
    },
    [],
  );

  const {
    db,
    cloud,
    isMobile,
    isGuestSession = false,
  } = useContext(ControllerInfoContext) || {};
  const { access, churchId = "" } = useContext(GlobalInfoContext) || {};
  const activeScopeRef = useRef({ db, churchId, active: true });
  activeScopeRef.current = { db, churchId, active: true };
  useEffect(() => {
    activeScopeRef.current.active = true;
    return () => { activeScopeRef.current.active = false; };
  }, []);
  const isCurrentUiScope = useCallback((scope: { db: typeof db; churchId: string }) =>
    activeScopeRef.current.active &&
    activeScopeRef.current.db === scope.db &&
    activeScopeRef.current.churchId === scope.churchId,
  []);
  const isActiveMediaScope = useCallback(() =>
    isCurrentUiScope({ db, churchId }),
  [churchId, db, isCurrentUiScope]);

  const {
    list,
    folders,
    isInitialized: mediaStoreInitialized,
    loadStatus: mediaLoadStatus,
  } = useSelector((state: RootState) => state.media);
  const mediaCacheMap = useSelector(
    (state: RootState) => state.mediaCacheMap?.map ?? {},
  );
  const currentMediaListRef = useRef(list);
  const currentMediaFoldersRef = useRef(folders);
  const canvaItemCreationsRef = useRef(new Map<string, Promise<PresentationViewAction>>());
  const providerCleanupInFlightRef = useRef(new Map<string, Promise<boolean>>());
  currentMediaListRef.current = list;
  currentMediaFoldersRef.current = folders;
  const getCurrentMediaList = useCallback(() => store.getState().media.list, [store]);
  const item = useSelector((state: RootState) => state.undoable.present.item);
  const isLoading = item.isLoading;

  const itemSlideContext = useMemo(() => {
    if (!isControllerWorkspacePath(location.pathname)) return undefined;
    const slides = getActiveItemSlides({
      type: item.type,
      arrangements: item.arrangements,
      selectedArrangement: item.selectedArrangement,
      slides: item.slides,
    });
    return {
      itemType: item.type,
      slides,
      selectedSlide: item.selectedSlide,
      backgroundTargetSlideIds: item.backgroundTargetSlideIds ?? [],
    };
  }, [
    item.arrangements,
    item.selectedArrangement,
    item.slides,
    item.type,
    item.selectedSlide,
    item.backgroundTargetSlideIds,
    location.pathname,
  ]);
  const { selectedOverlay } = useSelector(
    (state: RootState) => state.undoable.present.overlay,
  );

  const {
    isMediaExpanded,
    mediaItemsPerRow,
    selectedPreference,
    selectedQuickLink,
    mediaRouteFolders,
    mediaRouteFoldersControllerProfileId,
    focusMediaId,
    preferences: {
      defaultFreeFormBackgroundBrightness,
      defaultFreeFormFontMode,
    },
  } = useSelector((state: RootState) => state.undoable.present.preferences);

  /**
   * Projector displays *this* controller drives.
   *
   * Sending without naming them fell back to the built-in projector, so "Send
   * to projector" from an auxiliary controller put media on the sanctuary
   * screen.
   */
  const controllerProfile = useActiveControllerProfile();
  const activeMediaRouteFolders =
    mediaRouteFoldersControllerProfileId === controllerProfile.id
      ? mediaRouteFolders
      : EMPTY_MEDIA_ROUTE_FOLDERS;
  const displayOutputs = useSelector(selectDisplayOutputs);
  const projectorTargets = useMemo(
    () =>
      getControllerOutputs(controllerProfile, displayOutputs).filter(
        (output) => output.type === "projector",
      ),
    [controllerProfile, displayOutputs],
  );
  const projectorTargetIds = useMemo(
    () => projectorTargets.map((output) => output.id),
    [projectorTargets],
  );
  /** Operator-facing name for the send action, so it never says "projector"
   * when the controller drives a display called something else. */
  const projectorTargetLabel =
    projectorTargets.length === 1 ? projectorTargets[0].name : "projectors";
  const isProjectorTransmitting = useSelector((state: RootState) =>
    projectorTargetIds.some(
      (id) => selectOutputSlot(state, id, "projector").isTransmitting,
    ),
  );
  const libraryItems = useSelector(selectItemEntries);

  const routeKey = getMediaRouteKey(location.pathname, pageMode, item.type);
  const selectedLibraryFilter =
    activeMediaRouteFolders[routeKey] === undefined
      ? null
      : activeMediaRouteFolders[routeKey]!;
  const activeMediaBrowseLocationRef = useRef({
    folderId: selectedLibraryFilter,
    routeKey,
    controllerProfileId: controllerProfile.id,
  });
  activeMediaBrowseLocationRef.current = {
    folderId: selectedLibraryFilter,
    routeKey,
    controllerProfileId: controllerProfile.id,
  };

  const [typeFilter, setTypeFilter] = useState<MediaTypeFilterValue>("all");
  const [originFilter, setOriginFilter] =
    useState<MediaOriginFilterValue>("all");
  const [showOtherDeviceLocalMedia, setShowOtherDeviceLocalMedia] =
    useState(false);
  const { deviceId, getBarAction: getLocalMediaCloudShareBarAction } =
    useLocalMediaCloudShare(onStorageUsageChanged);
  const [searchTerm, setSearchTerm] = useState("");
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [mediaToDelete, setMediaToDelete] = useState<MediaType | null>(null);
  const [isDeletingMultiple, setIsDeletingMultiple] = useState(false);
  const [pendingDeletionIds, setPendingDeletionIds] = useState<Set<string>>(
    new Set(),
  );
  const [showProviderRetryModal, setShowProviderRetryModal] = useState(false);
  const [providerRetryRows, setProviderRetryRows] = useState<MediaType[]>([]);
  const [providerRetryBusy, setProviderRetryBusy] = useState(false);
  /** Fullscreen Media modal only; panel grid shows names only while searching. */
  const [showName, setShowName] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const mediaUploadInputRef = useRef<MediaUploadInputRef>(null);
  const mediaListRef = useRef<HTMLElement>(null);
  const mediaGridRef = useRef<VirtualMediaGridHandle>(null);
  const lastBrowseFolderIdRef = useRef<string>(MEDIA_LIBRARY_ROOT_VIEW);
  const [folderRenameOpen, setFolderRenameOpen] = useState(false);
  const [mediaRenameOpen, setMediaRenameOpen] = useState(false);
  const mediaRenameOpenRef = useRef(false);
  const moveToNewFolderOpenRef = useRef(false);
  const ignoreRenameAutoCloseUntilRef = useRef(0);
  const [folderDeleteOpen, setFolderDeleteOpen] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [moveToNewFolderOpen, setMoveToNewFolderOpen] = useState(false);
  const [moveSelectKey, setMoveSelectKey] = useState(0);

  const isMediaLoading = Boolean(
    db && (mediaLoadStatus === "idle" || mediaLoadStatus === "loading" || mediaLoadStatus === "waiting"),
  );
  const isMediaWaitingForSync = mediaLoadStatus === "waiting";
  const hasMediaLoadError = mediaLoadStatus === "error";
  const isMediaReadOnly = !mediaStoreInitialized;

  useEffect(() => {
    if (selectedLibraryFilter !== null) {
      lastBrowseFolderIdRef.current = selectedLibraryFilter;
    }
  }, [selectedLibraryFilter]);

  useEffect(() => {
    setFolderRenameOpen(false);
  }, [selectedLibraryFilter]);

  const showAll = selectedLibraryFilter === null;
  const showNamesInPanelGrid = searchTerm.trim().length > 0;
  const parentForBrowseChildren =
    selectedLibraryFilter === null ||
    selectedLibraryFilter === MEDIA_LIBRARY_ROOT_VIEW
      ? null
      : selectedLibraryFilter;
  const childFolders = useMemo(
    () => getChildFolders(parentForBrowseChildren, folders),
    [parentForBrowseChildren, folders],
  );
  const selectedRealFolder =
    selectedLibraryFilter && selectedLibraryFilter !== MEDIA_LIBRARY_ROOT_VIEW
      ? folders.find((f) => f.id === selectedLibraryFilter)
      : undefined;
  const canGoUp = Boolean(
    selectedLibraryFilter && selectedLibraryFilter !== MEDIA_LIBRARY_ROOT_VIEW,
  );

  const hiddenOtherDeviceLocalCount = useMemo(
    () =>
      list.filter((item) => !isLocalMediaVisibleByDefault(item, deviceId))
        .length,
    [deviceId, list],
  );
  const showOtherDeviceLocalMediaToggle =
    hiddenOtherDeviceLocalCount > 0 || showOtherDeviceLocalMedia;

  const filteredList = useMemo(() => {
    return list.filter((item) => {
      if (pendingDeletionIds.has(item.id)) return false;
      const matchesSearch = item.name
        ?.toLowerCase()
        .includes(searchTerm.toLowerCase());
      if (!matchesSearch) return false;
      if (!mediaMatchesOriginFilter(item, originFilter)) return false;
      if (
        !showOtherDeviceLocalMedia &&
        !isLocalMediaVisibleByDefault(item, deviceId)
      ) {
        return false;
      }
      if (selectedLibraryFilter === MEDIA_LIBRARY_ROOT_VIEW) {
        return !item.folderId;
      }
      if (selectedLibraryFilter) {
        return item.folderId === selectedLibraryFilter;
      }
      return true;
    });
  }, [
    deviceId,
    list,
    originFilter,
    pendingDeletionIds,
    searchTerm,
    selectedLibraryFilter,
    showOtherDeviceLocalMedia,
  ]);

  // Use shared selection hook
  const {
    selectedMedia,
    selectedMediaIds,
    previewMedia,
    mediaMultiSelectMode,
    setSelectedMedia,
    setPreviewMedia,
    setSelectedMediaIds,
    handleMediaClick,
    enterMediaMultiSelectMode,
    clearSelection,
    reconcileSelectionWithMediaList,
  } = useMediaSelection({
    mediaList: list,
    filteredList,
    enableRangeSelection: true,
  });

  const canDragMediaToSlides =
    item.type === "free" && (access === "full" || access === "music");
  const orderedSelectedMediaIds = useMemo(
    () =>
      list
        .filter((media) => selectedMediaIds.has(media.id))
        .map((media) => media.id),
    [list, selectedMediaIds],
  );

  useEffect(() => {
    reconcileSelectionWithMediaList(list);
  }, [list, reconcileSelectionWithMediaList]);

  useMediaLibraryFocus({
    dispatch,
    focusMediaId,
    selectedMediaId: selectedMedia.id,
    list,
    filteredList,
    isMediaLoading,
    isMediaExpanded,
    selectedLibraryFilter,
    pendingDeletionIds,
    deviceId,
    controllerProfileId: controllerProfile.id,
    routeKey,
    mediaGridRef,
    setSearchTerm,
    setOriginFilter,
    setTypeFilter,
    setShowOtherDeviceLocalMedia,
    setSelectedMedia,
    setSelectedMediaIds,
    setPreviewMedia,
  });

  /** Keep ref in sync immediately — document click runs before useEffect after setState. */
  const setRenamePopoverOpen = useCallback((open: boolean) => {
    mediaRenameOpenRef.current = open;
    setMediaRenameOpen(open);
  }, []);

  const setMoveToNewFolderPopoverOpen = useCallback((open: boolean) => {
    moveToNewFolderOpenRef.current = open;
    setMoveToNewFolderOpen(open);
  }, []);

  const handleRenamePopoverOpenChange = useCallback(
    (open: boolean) => {
      if (!open && Date.now() < ignoreRenameAutoCloseUntilRef.current) {
        return;
      }
      setRenamePopoverOpen(open);
    },
    [setRenamePopoverOpen],
  );

  const handleMoveToNewFolderPopoverOpenChange = useCallback(
    (open: boolean) => {
      if (!open && Date.now() < ignoreRenameAutoCloseUntilRef.current) {
        return;
      }
      setMoveToNewFolderPopoverOpen(open);
    },
    [setMoveToNewFolderPopoverOpen],
  );

  useEffect(() => {
    if (selectedMediaIds.size !== 1) setRenamePopoverOpen(false);
  }, [selectedMediaIds.size, setRenamePopoverOpen]);

  useEffect(() => {
    if (selectedMediaIds.size === 0) setMoveToNewFolderPopoverOpen(false);
  }, [selectedMediaIds.size, setMoveToNewFolderPopoverOpen]);

  const navigateToFolder = useCallback(
    (folderId: string | null) => {
      activeMediaBrowseLocationRef.current = {
        folderId,
        routeKey,
        controllerProfileId: controllerProfile.id,
      };
      clearSelection();
      dispatch(setMediaRouteFolder({ controllerProfileId: controllerProfile.id, key: routeKey, folderId }));
    },
    [clearSelection, controllerProfile.id, dispatch, routeKey],
  );

  const repairActiveMediaRoutesAfterFolderDeletion = useCallback(
    (
      deletedFolderIds: Set<string>,
      fallbackFolderId: string,
      operationScope: { db: typeof db; churchId: string },
    ) => {
      if (!isCurrentUiScope(operationScope)) return;
      const preferences = store.getState().undoable.present.preferences;
      if (
        preferences.mediaRouteFoldersControllerProfileId !==
        controllerProfile.id
      ) {
        return;
      }
      const repairs = getMediaRouteFolderRepairs(
        preferences.mediaRouteFolders,
        deletedFolderIds,
        fallbackFolderId,
      );
      if (Object.keys(repairs).length === 0) return;
      dispatch(
        repairActiveMediaRouteFolders({
          controllerProfileId: controllerProfile.id,
          repairs,
        }),
      );
      for (const key of Object.keys(repairs) as MediaRouteKey[]) {
        const routeFolderId = repairs[key];
        if (routeFolderId === undefined) continue;
        dispatch(
          setMediaRouteFolder({
            controllerProfileId: controllerProfile.id,
            key,
            folderId: routeFolderId,
          }),
        );
        if (key === routeKey) {
          activeMediaBrowseLocationRef.current = {
            folderId: routeFolderId,
            routeKey,
            controllerProfileId: controllerProfile.id,
          };
        }
      }
    },
    [controllerProfile.id, dispatch, isCurrentUiScope, routeKey, store],
  );

  const navigateToFolderIfStillViewing = useCallback(
    (
      folderId: string,
      parentFolderId: string | null,
      operationScope: { db: typeof db; churchId: string },
    ) => {
      const browseLocation = activeMediaBrowseLocationRef.current;
      if (
        !isCurrentUiScope(operationScope) ||
        browseLocation.folderId !== folderId ||
        browseLocation.routeKey !== routeKey ||
        browseLocation.controllerProfileId !== controllerProfile.id
      ) {
        return;
      }
      navigateToFolder(parentFolderId);
    },
    [controllerProfile.id, isCurrentUiScope, navigateToFolder, routeKey],
  );

  const handleShowAllChange = useCallback(
    (next: boolean) => {
      if (next) {
        if (selectedLibraryFilter !== null) {
          lastBrowseFolderIdRef.current = selectedLibraryFilter;
        }
        dispatch(setMediaRouteFolder({ controllerProfileId: controllerProfile.id, key: routeKey, folderId: null }));
      } else {
        dispatch(
          setMediaRouteFolder({
            controllerProfileId: controllerProfile.id,
            key: routeKey,
            folderId: lastBrowseFolderIdRef.current,
          }),
        );
      }
    },
    [controllerProfile.id, dispatch, routeKey, selectedLibraryFilter],
  );

  const handleGoUp = useCallback(() => {
    if (!selectedRealFolder) return;
    navigateToFolder(selectedRealFolder.parentId ?? MEDIA_LIBRARY_ROOT_VIEW);
  }, [navigateToFolder, selectedRealFolder]);

  const openSingleDeleteModal = useCallback((mediaItem: MediaType) => {
    setMediaToDelete(mediaItem);
    setIsDeletingMultiple(false);
    setShowDeleteModal(true);
  }, []);

  /** Fullscreen modal keeps selection in MediaModal; copy into parent before bulk delete. */
  const openMultiDeleteModal = (ids: Set<string>) => {
    setSelectedMediaIds(new Set(ids));
    setMediaToDelete(null);
    setIsDeletingMultiple(true);
    setShowDeleteModal(true);
  };

  useEffect(() => {
    if (isMobile) {
      dispatch(setMediaItems(3));
    } else {
      dispatch(setMediaItems(4));
    }
  }, [isMobile, dispatch]);

  const uploadTargetFolderId =
    selectedLibraryFilter && selectedLibraryFilter !== MEDIA_LIBRARY_ROOT_VIEW
      ? selectedLibraryFilter
      : null;

  const applyFoldersAndList = useCallback(
    (next: { list: MediaType[]; folders: MediaFolder[] }) => {
      dispatch(setMediaListAndFolders(next));
    },
    [dispatch],
  );

  const handleMoveTo = useCallback(
    (targetFolderId: string | null) => {
      if (selectedMediaIds.size === 0) return;
      applyFoldersAndList({
        folders,
        list: moveMediaToFolder(selectedMediaIds, targetFolderId, list),
      });
      setMoveSelectKey((k) => k + 1);
      clearSelection();
    },
    [selectedMediaIds, folders, list, applyFoldersAndList, clearSelection],
  );

  const moveSelectOptions = useMemo(
    () => [
      {
        value: MEDIA_LIBRARY_MOVE_TO_NEW_FOLDER,
        label: "New folder…",
      },
      ...buildFolderTreeSelectOptions(folders).selectOptions,
    ],
    [folders],
  );

  const handleSendSelectedMediaToProjector = useCallback(() => {
    const m = selectedMedia;
    if (!mediaHasSendableContent(m) || !isProjectorTransmitting) return;
    const displayName = mediaLibraryDisplayName(m);

    if (isLocalVideoInputMedia(m)) {
      const built = buildLocalVideoInputSendPresentation({
        source: m.localVideoInput,
        name: displayName,
        outputIds: projectorTargetIds,
        brightness: defaultFreeFormBackgroundBrightness,
      });
      if (!built.ok) {
        showToast(built.message, "warning");
        return;
      }
      void sendLocalVideoInputWithWarmCapture({
        sourceId: built.sourceId,
        captureKind: m.localVideoInput.captureKind,
        send: () => {
          dispatch(updateProjector(built.presentation));
          showToast(
            `Sent "${truncatedMediaToastLabel(m)}" to ${projectorTargetLabel}. Only this computer can show the live share.`,
            "success",
          );
        },
        onError: (message, error) => {
          if (!isDesktopCaptureSourceMissingError(error)) {
            showToast(message, "warning");
            return;
          }
          const shareTarget =
            m.localVideoInput?.captureKind === "window" ? "window" : "screen";
          showToast({
            message: `This ${shareTarget} share is unavailable on this computer.`,
            variant: "warning",
            duration: 15000,
            children: (toastId) => (
              <Button
                type="button"
                variant="secondary"
                className="mx-auto mt-2 text-xs"
                onClick={() => {
                  removeToast(toastId);
                  onRelinkVideoInput?.(m);
                }}
              >
                Choose share again
              </Button>
            ),
          });
        },
      });
      return;
    }

    if (!m.background) return;
    const slide = createSlideFromMedia(m, {
      name: "Section 1",
      brightness: defaultFreeFormBackgroundBrightness,
      overflow: defaultFreeFormFontMode,
    });
    dispatch(
      updateProjector({
        slide,
        type: "free",
        name: displayName,
        outputIds: projectorTargetIds,
        videoPlayback: buildVideoPlaybackCueForSend(slide, { itemType: "free" }),
      }),
    );
    showToast(
      `Sent "${truncatedMediaToastLabel(m)}" to ${projectorTargetLabel}.`,
      "success",
    );
  }, [
    selectedMedia,
    isProjectorTransmitting,
    projectorTargetIds,
    projectorTargetLabel,
    defaultFreeFormBackgroundBrightness,
    defaultFreeFormFontMode,
    dispatch,
    showToast,
    removeToast,
    onRelinkVideoInput,
  ]);

  const handleCreateCustomItemFromMedia = useCallback(async () => {
    const selectedMediaItems = list.filter((media) =>
      selectedMediaIds.has(media.id),
    );
    if (
      !db ||
      selectedMediaItems.length === 0 ||
      !selectedMediaItems.every(mediaHasSendableContent)
    )
      return;
    const m = selectedMediaItems[0];
    const displayName =
      selectedMediaItems.length === 1
        ? mediaLibraryDisplayName(m)
        : "Media presentation";
    const isLiveInput =
      selectedMediaItems.length === 1 && isLocalVideoInputMedia(m);
    try {
      const newItem = await createNewFreeForm({
        name: displayName,
        text: "",
        list: libraryItems,
        db,
        background: isLiveInput ? "" : m.background,
        mediaInfo: isLiveInput ? undefined : m,
        mediaSource: isLiveInput ? m.localVideoInput : undefined,
        brightness: defaultFreeFormBackgroundBrightness,
        overflow: defaultFreeFormFontMode,
        emptyBodyText: true,
        slideDefs:
          selectedMediaItems.length > 1
            ? selectedMediaItems.map((media, index) => ({
                name: mediaLibraryDisplayName(media) || `Slide ${index + 1}`,
                background: isLocalVideoInputMedia(media)
                  ? ""
                  : media.background,
                mediaInfo: isLocalVideoInputMedia(media) ? undefined : media,
                mediaSource: isLocalVideoInputMedia(media)
                  ? media.localVideoInput
                  : undefined,
              }))
            : undefined,
      });
      const listItem = {
        name: newItem.name,
        type: newItem.type,
        background: newItem.background,
        localImage: isLiveInput ? undefined : m.localImage,
        localVideoFile: isLiveInput ? undefined : m.localVideoFile,
        _id: newItem._id,
        listId: "",
      };
      const addedAction = dispatch(addItemToItemList(listItem));
      dispatch(setActiveItem({ ...newItem, listId: addedAction.payload.listId }));
      if (location.pathname.replace(/\/$/, "") !== controllerBasePath) navigate(controllerBasePath);
      showToast(
        isLiveInput
          ? `Live input item "${truncatedMediaToastLabel({ name: newItem.name })}" created. Select its slide to send the share to your displays.`
          : `Custom item "${truncatedMediaToastLabel({ name: newItem.name })}" created and added to the outline.`,
        "success",
      );
    } catch {
      showToast("Could not create the item. Try again.", "error");
    }
  }, [
    controllerBasePath,
    location.pathname,
    selectedMediaIds,
    list,
    db,
    libraryItems,
    defaultFreeFormBackgroundBrightness,
    defaultFreeFormFontMode,
    dispatch,
    navigate,
    showToast,
  ]);

  const handleAddSlidesFromMedia = useCallback(() => {
    if (!itemSlideContext || item.type !== "free") return;
    const selectedMediaItems = list.filter((media) =>
      selectedMediaIds.has(media.id),
    );
    if (
      !selectedMediaItems.length ||
      !selectedMediaItems.every(mediaHasSendableContent)
    )
      return;
    const slides = selectedMediaItems.map((media) =>
      createSlideFromMedia(media, {
        brightness: defaultFreeFormBackgroundBrightness,
        overflow: defaultFreeFormFontMode,
      }),
    );
    dispatch(updateSlides({ slides: [...itemSlideContext.slides, ...slides] }));
    showToast(
      `${slides.length === 1 ? "Slide" : `${slides.length} slides`} added to this custom item.`,
      "success",
    );
  }, [
    defaultFreeFormBackgroundBrightness,
    defaultFreeFormFontMode,
    dispatch,
    item.type,
    itemSlideContext,
    list,
    selectedMediaIds,
    showToast,
  ]);

  const routeFlags = useMemo(
    () =>
      buildMediaActionRouteFlags(
        location.pathname,
        pageMode,
        selectedOverlay,
        selectedPreference,
        selectedQuickLink,
      ),
    [
      location.pathname,
      pageMode,
      selectedOverlay,
      selectedPreference,
      selectedQuickLink,
    ],
  );

  const mediaBarActions = useMemo(() => {
    const actions = buildMediaLibraryBarActions({
      flags: routeFlags,
      db,
      isLoading: Boolean(isLoading),
      selectedPreference,
      selectedQuickLink,
      selectedOverlay,
      primaryMedia: selectedMedia,
      hasMultipleSelection: selectedMediaIds.size > 1,
      selectedCount: selectedMediaIds.size,
      dispatch,
      onDeleteSingle: () => {
        openSingleDeleteModal(selectedMedia);
      },
      onDeleteMultiple: () => {
        setMediaToDelete(null);
        setIsDeletingMultiple(true);
        setShowDeleteModal(true);
      },
      itemSlideContext,
      controllerFromSelectedMedia:
        selectedMediaIds.size > 0
          ? {
              isProjectorTransmitting,
              sendTargetLabel: projectorTargetLabel,
              onSendToProjector: handleSendSelectedMediaToProjector,
              onCreateCustomItem: handleCreateCustomItemFromMedia,
              onAddSlides: canDragMediaToSlides
                ? handleAddSlidesFromMedia
                : undefined,
            }
          : undefined,
      deviceId,
      mediaCacheMap,
      notify: notifyMediaAction,
      onItemSlideBackgroundFeedback: triggerSlideBackgroundFeedback,
    });
    if (
      selectedMediaIds.size === 1 &&
      getCanvaMediaSource(selectedMedia) &&
      onManageCanvaSource
    ) {
      actions.push({
        id: "manage-canva-source",
        label: "Manage Canva source",
        icon: <ExternalLink className="size-4" />,
        onClick: () => onManageCanvaSource(selectedMedia),
      });
    }
    if (
      selectedMediaIds.size === 1 &&
      selectedMedia.localVideoInput &&
      onRelinkVideoInput
    ) {
      const isShare = isDesktopCaptureKind(
        selectedMedia.localVideoInput.captureKind,
      );
      actions.push({
        id: "relink-video-input",
        label: isShare ? "Choose share again" : "Relink input",
        icon: isShare ? (
          <MonitorUp className="size-4" />
        ) : (
          <Cable className="size-4" />
        ),
        onClick: () => onRelinkVideoInput(selectedMedia),
      });
    }
    const cloudShareAction = getLocalMediaCloudShareBarAction(
      selectedMedia,
      selectedMediaIds.size,
      list.filter((media) => selectedMediaIds.has(media.id)),
    );
    if (cloudShareAction) actions.push(cloudShareAction);
    return actions;
  }, [
    routeFlags,
    db,
    isLoading,
    projectorTargetLabel,
    selectedPreference,
    selectedQuickLink,
    selectedOverlay,
    selectedMedia,
    selectedMediaIds,
    list,
    deviceId,
    mediaCacheMap,
    dispatch,
    itemSlideContext,
    isProjectorTransmitting,
    handleSendSelectedMediaToProjector,
    handleCreateCustomItemFromMedia,
    handleAddSlidesFromMedia,
    canDragMediaToSlides,
    notifyMediaAction,
    triggerSlideBackgroundFeedback,
    onManageCanvaSource,
    onRelinkVideoInput,
    getLocalMediaCloudShareBarAction,
    openSingleDeleteModal,
  ]);

  const actionBarDetails = useMemo(() => {
    /** Matches single-item title so browse / folder / selection headers don’t shift layout. */
    const headerLine = (primary: string, title?: string) => (
      <div
        className="min-w-0 truncate text-xs font-medium text-white"
        title={title ?? primary}
      >
        {primary}
      </div>
    );

    if (selectedMediaIds.size === 0) {
      if (selectedLibraryFilter === null) {
        return headerLine(
          "All media",
          "All media — turn off Show all to browse folders.",
        );
      }
      if (selectedLibraryFilter === MEDIA_LIBRARY_ROOT_VIEW) {
        return headerLine("Library root");
      }
      const folderName = selectedRealFolder?.name ?? "—";
      return (
        <div
          className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-white"
          title={folderName}
        >
          <Folder
            {...MEDIA_LIBRARY_ORANGE_FOLDER_LUCIDE}
            className={MEDIA_LIBRARY_ORANGE_FOLDER_CLASS}
            aria-hidden
          />
          <span className="min-w-0 truncate">{folderName}</span>
        </div>
      );
    }
    if (selectedMediaIds.size === 1) {
      const m = selectedMedia;
      const shown = mediaLibraryDisplayName(m);
      const metaLine = formatMediaDimensionsLine(m);
      const metaSuffix = metaLine
        ? ` · ${m.type} · ${metaLine}`
        : ` · ${m.type}`;
      return (
        <div className="min-w-0 truncate text-xs" title={m.name}>
          <span className="font-medium text-white">{shown}</span>
          <span className="font-normal text-gray-400">{metaSuffix}</span>
        </div>
      );
    }
    const items = list.filter((x) => selectedMediaIds.has(x.id));
    const multiMeta = summarizeMultiSelectMetadata(items);
    const showSelectionAccent =
      mediaMultiSelectMode || selectedMediaIds.size > 1;
    return (
      <div
        className="min-w-0 truncate text-xs"
        title={
          multiMeta
            ? `${selectedMediaIds.size} selected · ${multiMeta}`
            : `${selectedMediaIds.size} selected`
        }
      >
        <span
          className={
            showSelectionAccent
              ? "font-medium text-cyan-400"
              : "font-medium text-white"
          }
        >
          {selectedMediaIds.size} selected
        </span>
        {multiMeta ? (
          <span className="font-normal text-gray-400"> · {multiMeta}</span>
        ) : null}
      </div>
    );
  }, [
    list,
    selectedLibraryFilter,
    selectedMedia,
    selectedMediaIds,
    selectedRealFolder?.name,
    mediaMultiSelectMode,
  ]);

  const parentForNewFolder =
    selectedLibraryFilter && selectedLibraryFilter !== MEDIA_LIBRARY_ROOT_VIEW
      ? selectedLibraryFilter
      : null;

  const deleteFromProviders = useCallback(
    async (
      rows: MediaType[],
      canContinue: () => boolean = () => true,
    ): Promise<MediaType[]> => {
      const failed: MediaType[] = [];
      let providerUsageChanged = false;
      const deletedCloudinaryIds = new Set<string>();
      for (const row of rows) {
        if (!canContinue()) break;
        const provider = row.providerStorage?.provider ||
          (row.localImage?.cloudUrl || row.localImage?.cloudPublicId
            ? "cloudinary"
            : "") ||
          (row.localVideoFile?.cloudMediaId ? "mux" : "") ||
          row.source;
        const cloudinaryPublicId =
          provider === "cloudinary"
            ? row.providerStorage?.publicId ||
              (!row.localVideoInput ? row.publicId : "") ||
              (!row.localVideoInput && row.localImage?.cloudUrl ? row.publicId : "")
            : "";
        const thumbnailCloudPublicId =
          row.localImage?.cloudPublicId ||
          (row.localImage?.cloudUrl
            ? extractPublicId(row.localImage.cloudUrl)
            : row.localVideoInput && row.thumbnail
              ? extractPublicId(row.thumbnail)
              : "");
        const muxAssetId =
          (provider === "mux" ? row.providerStorage?.assetId : "") ||
          row.muxAssetId ||
          row.localVideoFile?.cloudMediaId;
        try {
          if (row.localVideoInput && !row.localImage && thumbnailCloudPublicId) {
            if (!churchId) throw new Error("Church session is unavailable.");
            await enqueueLocalImageCloudCleanup({
              mediaId: row.id,
              workspaceId: churchId,
              cloudPublicId: thumbnailCloudPublicId,
            });
          }
          if (provider === "cloudinary") {
            const publicId = cloudinaryPublicId || extractPublicId(row.background) ||
              (!row.localVideoInput ? thumbnailCloudPublicId : "") || "";
            if (publicId) {
              providerUsageChanged = await deleteCloudinaryAssetOnce(
                churchId,
                publicId,
                deletedCloudinaryIds,
                canContinue,
              ) || providerUsageChanged;
            }
          } else if (provider === "mux" && muxAssetId) {
            if (!canContinue()) break;
            if (!churchId) throw new Error("Church session is unavailable.");
            await deleteChurchMuxAsset(churchId, muxAssetId);
            providerUsageChanged = true;
          }
          if (!canContinue()) break;
          // A relink may have committed just before this item was deleted.
          // Its durable retirement checkpoint travels with the deletion retry;
          // never discard old cloud cleanup merely because the row is gone.
          if (row.pendingLinkedVideoCleanup?.length) {
            const owner = { churchId, workspaceId: churchId, dbAtStart: db,
              controllerProfileId: "", folderId: null, routePath: "/controller" };
            const isOwnerCurrent = () => canContinue() && activeScopeRef.current.active &&
              activeScopeRef.current.db === db && activeScopeRef.current.churchId === churchId;
            for (const pending of row.pendingLinkedVideoCleanup) {
              await removeDownloadedVideoAssetIfUnreferenced({
                assetId: pending.localAssetId, media: undefined, owner, isOwnerCurrent,
                deleteAsset: deleteLocalVideoFile,
                getInMemoryMediaItem: (id) => store.getState().media.list.find((item) => item.localVideoFile?.id === id),
              });
              for (const assetId of pending.muxAssetIds) {
                await removeDownloadedVideoMuxAssetIfUnreferenced({
                  result: { assetId }, owner, isOwnerCurrent,
                  getInMemoryMediaItems: () => store.getState().media.list,
                });
                providerUsageChanged = true;
              }
            }
          }
          if (!canContinue()) break;
          if (row.localImage) {
            if (thumbnailCloudPublicId) {
              providerUsageChanged = await deleteCloudinaryAssetOnce(
                churchId,
                thumbnailCloudPublicId,
                deletedCloudinaryIds,
                canContinue,
              ) || providerUsageChanged;
            }
            const imageJob = await getLocalImageUploadJob(row.localImage.id);
            if (!canContinue()) break;
            const queuedPublicId = imageJob?.cloudMedia?.publicId;
            if (queuedPublicId) {
              providerUsageChanged = await deleteCloudinaryAssetOnce(
                churchId,
                queuedPublicId,
                deletedCloudinaryIds,
                canContinue,
              ) || providerUsageChanged;
            }
          }
          if (!canContinue()) break;
          if (row.source === "local") {
            if (row.localImage) await deleteLocalImage(row.localImage.id);
            if (canContinue() && row.localVideoFile) {
              await deleteLocalVideoFile(row.localVideoFile.id);
            }
          }
        } catch (error) {
          if (provider === "mux") {
            console.warn("Error deleting from Mux:", error);
          } else if (row.source === "local") {
            console.warn("Error deleting local media:", error);
          }
          failed.push(row);
        }
      }
      if (
        providerUsageChanged && canContinue() && activeScopeRef.current.active &&
        activeScopeRef.current.db === db && activeScopeRef.current.churchId === churchId
      ) onStorageUsageChanged?.();
      return failed;
    },
    [activeScopeRef, churchId, db, onStorageUsageChanged, store],
  );

  const deleteCanvaProvider = useCallback(
    async (
      row: MediaType,
      protectedRow?: MediaType,
      canContinue: () => boolean = () => true,
    ) => {
      if (!canContinue()) return false;
      if (
        protectedRow &&
        row.source === protectedRow.source &&
        getCanvaProviderIdentity(row) &&
        getCanvaProviderIdentity(row) === getCanvaProviderIdentity(protectedRow)
      ) {
        return true;
      }
      const cleanupKey = getCanvaProviderCleanupKey(row);
      const pending = providerCleanupInFlightRef.current.get(cleanupKey);
      if (pending) return pending;
      const cleanup = (async () => {
        const identity = getCanvaProviderIdentity(row);
        if (identity) {
          const isReferenced = (rows: MediaType[]) => rows.some((mediaItem) =>
            getCanvaProviderIdentity(mediaItem) === identity,
          );
          if (isReferenced(getCurrentMediaList())) return false;
          if (!db) return false;
          try {
            const persisted = await loadMediaLibrary(db);
            if (!canContinue()) return false;
            if (isReferenced(persisted.list)) return false;
          } catch {
            // Without an authoritative Media read, keep the asset for a later retry.
            return false;
          }
        }
        const failed = await deleteFromProviders([row], canContinue);
        return failed.length === 0;
      })();
      providerCleanupInFlightRef.current.set(cleanupKey, cleanup);
      try {
        return await cleanup;
      } finally {
        if (providerCleanupInFlightRef.current.get(cleanupKey) === cleanup) {
          providerCleanupInFlightRef.current.delete(cleanupKey);
        }
      }
    },
    [db, deleteFromProviders, getCurrentMediaList],
  );

  const showProviderCleanupRetry = useCallback((rows: MediaType[]) => {
    if (rows.length === 0) return;
    setProviderRetryRows((current) => {
      const next = [...current];
      for (const row of rows) {
        const key = getCanvaProviderCleanupKey(row);
        if (!next.some((existing) => getCanvaProviderCleanupKey(existing) === key)) {
          next.push(row);
        }
      }
      return next;
    });
    setShowProviderRetryModal(true);
  }, []);

  const cleanupCanvaAsset = useCallback(
    async (asset: CanvaImportedAsset) => {
      const row = mediaFromCanvaAsset(asset);
      const identity = getCanvaProviderIdentity(row);
      if (!identity || !db) return false;
      const isReferenced = (rows: MediaType[]) => rows.some((mediaItem) =>
        getCanvaProviderIdentity(mediaItem) === identity,
      );
      try {
        const persisted = await loadMediaLibrary(db);
        if (isReferenced(persisted.list)) return true;
      } catch {
        return false;
      }
      if (isReferenced(getCurrentMediaList())) return false;
      return deleteCanvaProvider(row);
    },
    [db, deleteCanvaProvider, getCurrentMediaList],
  );

  const commitCanvaReplacement = useCallback(
    async (oldMedia: MediaType, newMedia: MediaType) => {
      if (!isActiveMediaScope()) throw new Error("Media changed while Canva import was running.");
      if (!db) throw new Error("Could not save Canva media replacement.");
      const folders = store.getState().media.folders;
      const currentList = getCurrentMediaList();
      const latestOldMedia = currentList.find((mediaItem) => mediaItem.id === oldMedia.id);
      if (!latestOldMedia) throw new Error("The Canva refresh target is no longer in Media. Refresh Media and try again.");
      const oldSource = getCanvaMediaSource(latestOldMedia);
      const newSource = getCanvaMediaSource(newMedia);
      if (!oldSource || !newSource || oldSource.designId !== newSource.designId || oldSource.format !== newSource.format || oldSource.revision >= newSource.revision) {
        throw new Error("This Canva refresh is out of date. The newer Media version was kept.");
      }
      await commitCanvaMediaReplacement({
        oldMedia: latestOldMedia,
        newMedia,
        currentList,
        folders,
        replaceReferences: async (replacement) =>
          replaceMediaReferencesForReplacement(db, replacement),
        hasSupersededReferences: async (from, to) =>
          hasSupersededMediaReferences(db, from, to),
        flushMedia: (nextList, nextFolders) =>
          flushMediaLibraryDocToPouch(db, nextList, nextFolders, () =>
            isActiveMediaScope()
              ? { list: store.getState().media.list, folders: store.getState().media.folders }
              : { list: currentList, folders },
          ),
        deleteProvider: deleteCanvaProvider,
        applyList: (nextList, nextFolders) => {
          if (!isActiveMediaScope()) return;
          currentMediaListRef.current = nextList;
          dispatch(setMediaListAndFolders({
            list: nextList,
            folders: nextFolders,
          }));
        },
        applyLiveReferences: (replacement) => {
          if (!isActiveMediaScope()) return;
          dispatch(replaceMediaReferencesInActiveItem(replacement));
          dispatch(replacePresentationMediaReferences(replacement));
          dispatch(replaceMediaReferencesInPreferences(replacement));
        },
        onCleanupFailure: showProviderCleanupRetry,
        canCommit: () => {
          if (!isActiveMediaScope()) return false;
          const latest = getCurrentMediaList().find((mediaItem) => mediaItem.id === latestOldMedia.id);
          const latestSource = latest && getCanvaMediaSource(latest);
          return Boolean(latest && latest.updatedAt === latestOldMedia.updatedAt &&
            getCanvaProviderIdentity(latest) === getCanvaProviderIdentity(latestOldMedia) &&
            latestSource?.revision === oldSource.revision);
        },
        getCurrentList: getCurrentMediaList,
        getCurrentFolders: () => store.getState().media.folders,
        readPersistedMedia: async () => {
          const persisted = await loadMediaLibrary(db);
          return { list: [...persisted.list], folders: [...persisted.folders] };
        },
      });
    },
    [
      db,
      deleteCanvaProvider,
      dispatch,
      getCurrentMediaList,
      isActiveMediaScope,
      showProviderCleanupRetry,
      store,
    ],
  );

  const removeMediaRowsAfterSweep = useCallback(
    async (
      rows: MediaType[],
      onProgress?: (event: { mediaId: string; phase: string; index: number; total: number }) => void,
      shouldCommitRouteState: () => boolean = () => true,
      canContinue: () => boolean = () => true,
      shouldDeleteItem: (item: MediaType) => boolean = () => true,
    ): Promise<
      {
        phase: "sweep_failed" | "library_failed" | "ok";
        deletedRows: MediaType[];
        failedRows: MediaType[];
        providerFailed: MediaType[];
        skippedRows: MediaType[];
        stoppedForSessionChange: boolean;
      }
    > => {
      if (rows.length === 0) return { phase: "ok", deletedRows: [], failedRows: [], providerFailed: [], skippedRows: [], stoppedForSessionChange: false };
      if (!db) {
        return { phase: "library_failed", deletedRows: [], failedRows: rows, providerFailed: [], skippedRows: [], stoppedForSessionChange: false };
      }
      const databaseAtStart = db;
      const churchIdAtStart = churchId;
      const isCurrentScope = () => shouldCommitRouteState() && activeScopeRef.current.db === databaseAtStart && activeScopeRef.current.churchId === churchIdAtStart;
      const deletedRows: MediaType[] = [];
      const failedRows: MediaType[] = [];
      const providerFailed: MediaType[] = [];
      const skippedRows: MediaType[] = [];
      let sweepFailed = false;
      let stoppedForSessionChange = false;
      const attemptedCanvaCleanupKeys = new Set<string>();
      for (const [rowIndex, requestedRow] of rows.entries()) {
        if (!canContinue()) {
          stoppedForSessionChange = true;
          break;
        }
        onProgress?.({ mediaId: requestedRow.id, phase: "Checking media references", index: rowIndex, total: rows.length });
        let completed = false;
        for (let attempt = 0; attempt < 3 && !completed; attempt += 1) {
          let authoritative: Awaited<ReturnType<typeof readMediaItemForDeletion>>;
          try {
            authoritative = await readMediaItemForDeletion(db, requestedRow.id);
          } catch (error) {
            if (!canContinue()) {
              stoppedForSessionChange = true;
              completed = true;
              break;
            }
            console.error("Could not load authoritative media before deletion:", {
              mediaId: requestedRow.id,
              error,
            });
            failedRows.push(requestedRow);
            completed = true;
            break;
          }
          if (!canContinue()) {
            stoppedForSessionChange = true;
            completed = true;
            break;
          }
          if (!authoritative) {
            // Another controller already removed this row. Never clean up a provider
            // asset using only the stale UI snapshot.
            if (isCurrentScope()) dispatch(removeMediaItemFromRemote(requestedRow.id));
            deletedRows.push(requestedRow);
            completed = true;
            break;
          }
          if (!shouldDeleteItem(authoritative.item)) {
            skippedRows.push(requestedRow);
            completed = true;
            break;
          }

          let sweep: Awaited<ReturnType<typeof sweepMediaReferencesBeforeDelete>>;
          try {
            sweep = await sweepMediaReferencesBeforeDelete(
              db,
              new Set([requestedRow.id]),
              [authoritative.item],
            );
          } catch (error) {
            if (!canContinue()) {
              stoppedForSessionChange = true;
              completed = true;
              break;
            }
            console.error("Media reference cleanup could not complete; library deletion was stopped:", error);
            sweepFailed = true;
            failedRows.push(requestedRow);
            completed = true;
            break;
          }
          if (!canContinue()) {
            const rollbackStatus = await sweep.rollback?.() ?? "uncertain";
            if (rollbackStatus === "uncertain") {
              console.error("Media deletion stopped after the church session changed; reference rollback was uncertain:", {
                mediaId: requestedRow.id,
              });
            }
            stoppedForSessionChange = true;
            completed = true;
            break;
          }
          if (!sweep.ok) {
            console.error("Media reference cleanup failed; library deletion was stopped:", {
              failedDocIds: sweep.failedDocIds,
              message: sweep.message,
              rollbackStatus: sweep.rollbackStatus,
            });
            sweepFailed = true;
            failedRows.push(requestedRow);
            completed = true;
            break;
          }

          let referencesRemain: boolean;
          try {
            referencesRemain = await hasMediaReferencesToDeletedRows(
              db,
              new Set([requestedRow.id]),
              [authoritative.item],
            );
          } catch (error) {
            const rollbackStatus = await sweep.rollback?.() ?? "uncertain";
            console.error("Could not verify saved references before Media removal:", {
              mediaId: requestedRow.id,
              rollbackStatus,
              error,
            });
            sweepFailed = true;
            failedRows.push(requestedRow);
            completed = true;
            break;
          }
          if (!canContinue()) {
            const rollbackStatus = await sweep.rollback?.() ?? "uncertain";
            if (rollbackStatus === "uncertain") {
              console.error("Media deletion stopped after the church session changed; reference rollback was uncertain:", {
                mediaId: requestedRow.id,
              });
            }
            stoppedForSessionChange = true;
            completed = true;
            break;
          }
          if (referencesRemain) {
            const rollbackStatus = await sweep.rollback?.() ?? "uncertain";
            console.error("A saved item still refers to this media; library deletion was stopped:", {
              mediaId: requestedRow.id,
              rollbackStatus,
            });
            sweepFailed = true;
            failedRows.push(requestedRow);
            completed = true;
            break;
          }

          try {
            if (!canContinue()) {
              const rollbackStatus = await sweep.rollback?.() ?? "uncertain";
              if (rollbackStatus === "uncertain") {
                console.error("Media deletion stopped after the church session changed; reference rollback was uncertain:", {
                  mediaId: requestedRow.id,
                });
              }
              stoppedForSessionChange = true;
              completed = true;
              break;
            }
            onProgress?.({ mediaId: requestedRow.id, phase: "Saving Media removal", index: rowIndex, total: rows.length });
            const result = await deleteMediaItemAtRevisionFromPouch(db, authoritative.doc);
            if (!canContinue()) {
              stoppedForSessionChange = true;
              completed = true;
              break;
            }
            // A concurrent tombstone is idempotent. The reference sweep is safe to
            // keep, but cleanup data is not ours to infer from the old row.
            if (result === "missing") {
              if (isCurrentScope()) dispatch(removeMediaItemFromRemote(requestedRow.id));
              deletedRows.push(requestedRow);
              completed = true;
              break;
            }
            if (isCurrentScope()) dispatch(removeMediaItemFromRemote(requestedRow.id));
            deletedRows.push(authoritative.item);
            onProgress?.({ mediaId: requestedRow.id, phase: "Cleaning up cloud copy", index: rowIndex, total: rows.length });
            if (!canContinue()) {
              stoppedForSessionChange = true;
              completed = true;
              break;
            }
            if (getCanvaMediaSource(authoritative.item)) {
              const row = authoritative.item;
              const cleanupKey = getCanvaProviderCleanupKey(row);
              const identity = getCanvaProviderIdentity(row);
              const isStillReferenced = (items: MediaType[]) =>
                Boolean(identity) && items.some((item) => getCanvaProviderIdentity(item) === identity);
              if (!attemptedCanvaCleanupKeys.has(cleanupKey)) {
                let stillReferenced = isStillReferenced(getCurrentMediaList());
                if (!stillReferenced) {
                  try {
                    const latestLibrary = await loadMediaLibrary(db);
                    if (!canContinue()) {
                      stoppedForSessionChange = true;
                      completed = true;
                      break;
                    }
                    stillReferenced = isStillReferenced(latestLibrary.list);
                  } catch (error) {
                    console.error("Could not verify remaining Canva media before provider cleanup:", {
                      mediaId: row.id,
                      error,
                    });
                    providerFailed.push(row);
                    attemptedCanvaCleanupKeys.add(cleanupKey);
                    stillReferenced = true;
                  }
                }
                if (!stillReferenced) {
                  attemptedCanvaCleanupKeys.add(cleanupKey);
                  if (!(await deleteCanvaProvider(row, undefined, canContinue))) providerFailed.push(row);
                }
              }
            } else {
              providerFailed.push(...await deleteFromProviders([authoritative.item], canContinue));
            }
            if (!canContinue()) stoppedForSessionChange = true;
            completed = true;
          } catch (error) {
            const isConflict = (error as { status?: number })?.status === 409 ||
              (error as { name?: string })?.name === "conflict";
            const rollbackStatus = await sweep.rollback?.() ?? "uncertain";
            if (!canContinue()) {
              stoppedForSessionChange = true;
              completed = true;
              break;
            }
            if (rollbackStatus === "uncertain") {
              console.error("Media deletion stopped because reference rollback was uncertain:", {
                mediaId: requestedRow.id,
                error,
              });
              failedRows.push(requestedRow);
              sweepFailed = true;
              completed = true;
              break;
            }
            if (isConflict && attempt < 2) continue;
            console.error("Could not tombstone the authoritative media revision:", {
              mediaId: requestedRow.id,
              error,
            });
            failedRows.push(requestedRow);
            completed = true;
          }
        }
        if (stoppedForSessionChange) break;
      }

      return {
        phase: failedRows.length > 0
          ? (sweepFailed && deletedRows.length === 0 ? "sweep_failed" : "library_failed")
          : "ok",
        deletedRows,
        failedRows,
        providerFailed,
        skippedRows,
        stoppedForSessionChange,
      };
    },
    [churchId, db, deleteCanvaProvider, deleteFromProviders, dispatch, getCurrentMediaList],
  );

  const handleDeleteFolderKeepContents = useCallback(
    async (folderId: string) => {
      const mediaAtRequest = store.getState().media;
      const targetAtRequest = mediaAtRequest.folders.find((folder) => folder.id === folderId);
      if (!targetAtRequest) return false;
      if (!activityActions) {
        showToast("Activity service is unavailable. Reopen the controller and try again.", "error");
        return false;
      }
      const activityId = `media-folder-keep-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
      let queueControl: MediaDeletionQueueControl | null = null;
      let keepContentsRetryNeeded = false;
      const activityHandoff = createMediaDeletionActivityHandoff(activityId, activityActions, { continueAfterOwnerRetires: true });
      const publish = (status: Transfer["status"], phase: string, error?: string, detail?: string) => {
        const inProgress = status === "active" || status === "queued";
        if (!inProgress) queueControl?.setCancellationAvailable(false);
        const cancellable = inProgress && (queueControl?.isCancellationAvailable() ?? status === "queued");
        const cancellationRequested = queueControl?.isCancellationRequested() ?? false;
        activityHandoff.publish({
          id: activityId,
          type: "Media deletion",
          name: `Delete folder ${targetAtRequest.name}`,
          status,
          progress: null,
          phase: { key: status, label: phase },
          ...(detail ? { detail } : {}),
          ...(error ? { error: { message: error } } : {}),
          canCancel: cancellable,
          blocksUnload: inProgress,
          actions: [
            ...(cancellable ? [{ key: "cancel", label: cancellationRequested ? "Cancelling…" : `Cancel ${targetAtRequest.name}`, ...(cancellationRequested ? { pending: true } : {}) }] : []),
            ...(!inProgress ? [
              ...(keepContentsRetryNeeded ? [{ key: "retry-delete", label: "Retry deletion" }] : []),
              { key: "dismiss", label: "Dismiss" },
            ] : []),
          ],
        });
      };
      const dismiss = () => {
        activityHandoff.retire();
        routeOwnedTransferDisposersRef.current.delete(activityId);
        activityActions?.removeTransfer(activityId);
      };
      const operationScope = { db, churchId };
      const queueScope: MediaDeletionQueueScope = {
        churchId,
        databaseName: db?.name ?? null,
      };
      const sessionAtStart = store.getState().allDocs.session;
      const contentOwnerAtStart = getActiveContentDatabaseOwner();
      const isOriginalSession = () =>
        store.getState().allDocs.session === sessionAtStart &&
        getActiveContentDatabaseOwner() === contentOwnerAtStart;
      const isOperationUiScopeCurrent = () => isOriginalSession() && isCurrentUiScope(operationScope);
      const retireInvalidSession = (control?: MediaDeletionQueueControl) => {
        control?.setCancellationAvailable(false);
        activityHandoff.retire();
        routeOwnedTransferDisposersRef.current.delete(activityId);
        activityActions.removeTransfer(activityId);
      };
      const performKeepContents = async (
        changeBase: { list: MediaType[]; folders: MediaFolder[] },
        uiBeforeRead: { list: MediaType[]; folders: MediaFolder[] },
        control: MediaDeletionQueueControl,
      ) => {
        const target = changeBase.folders.find((f) => f.id === folderId);
        const fallback =
          target?.parentId == null ? MEDIA_LIBRARY_ROOT_VIEW : target.parentId;
        const next = deleteFolderKeepContents(
          folderId,
          changeBase.folders,
          changeBase.list,
        );
        const rehomeOperationId =
          globalThis.crypto?.randomUUID?.() ??
          `keep-contents-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const automaticMediaRehomeIds = new Set<string>();
        const automaticFolderRehomeIds = new Set<string>();
        const trackAutomaticMediaRehomes = (
          sourceList: MediaType[],
          finalList: MediaType[],
        ) => {
          const finalItemsById = new Map(
            finalList.map((item) => [item.id, item]),
          );
          automaticMediaRehomeIds.clear();
          for (const item of sourceList) {
            if (
              item.folderId === folderId &&
              finalItemsById.get(item.id)?.folderId !== item.folderId
            ) {
              automaticMediaRehomeIds.add(item.id);
            }
          }
        };
        const trackAutomaticFolderRehomes = (
          sourceFolders: MediaFolder[],
          finalFolders: MediaFolder[],
        ) => {
          const finalFoldersById = new Map(
            finalFolders.map((folder) => [folder.id, folder]),
          );
          automaticFolderRehomeIds.clear();
          for (const folder of sourceFolders) {
            if (
              folder.parentId === folderId &&
              finalFoldersById.get(folder.id)?.parentId !== folder.parentId
            ) {
              automaticFolderRehomeIds.add(folder.id);
            }
          }
        };
        const tagAutomaticRehomes = (state: {
          list: MediaType[];
          folders: MediaFolder[];
        }) => ({
          list: state.list.map((item) =>
            automaticMediaRehomeIds.has(item.id)
              ? { ...item, _keepContentsRehomeOperationId: rehomeOperationId }
              : item,
          ),
          folders: state.folders.map((folder) =>
            automaticFolderRehomeIds.has(folder.id)
              ? { ...folder, _keepContentsRehomeOperationId: rehomeOperationId }
              : folder,
          ),
        });
        trackAutomaticMediaRehomes(changeBase.list, next.list);
        trackAutomaticFolderRehomes(changeBase.folders, next.folders);
        let routeRepairDocs: Awaited<
          ReturnType<typeof repairPersistedMediaRouteFolders>
        > = [];
        try {
          if (!operationScope.db)
            throw new Error("Media database is unavailable");
          routeRepairDocs = await repairPersistedMediaRouteFolders(
            operationScope.db,
            new Set([folderId]),
            fallback,
            isOriginalSession,
          );
        } catch (error) {
          console.error(
            "Could not repair saved media folder selections",
            error,
          );
          if (isOperationUiScopeCurrent()) {
            showToast(
              "Could not update saved Media folders. Check your connection and try again.",
              "error",
            );
          }
          return false;
        }
        if (!isOriginalSession()) {
          retireInvalidSession(control);
          return false;
        }
        const getFinalState = () => {
          if (!isOperationUiScopeCurrent()) return tagAutomaticRehomes(next);
          const current = store.getState().media;
          // Preserve edits made during route repair without replaying stale UI
          // fields over the authoritative snapshot (including persisted moves).
          const mergeUiChanges = <T extends { id: string }>(saved: T[], before: T[], after: T[]): T[] => {
            const savedById = new Map(saved.map((row) => [row.id, row]));
            const beforeById = new Map(before.map((row) => [row.id, row]));
            const afterIds = new Set(after.map((row) => row.id));
            return [
              ...after.flatMap((row) => {
                const previous = beforeById.get(row.id);
                const persisted = savedById.get(row.id);
                if (!previous) return [row];
                if (!persisted) return [];
                const merged = { ...persisted };
                const keys = new Set([...Object.keys(previous), ...Object.keys(row)] as (keyof T)[]);
                for (const key of keys) {
                  if (JSON.stringify(previous[key]) === JSON.stringify(row[key])) continue;
                  if (row[key] === undefined) delete merged[key];
                  else merged[key] = row[key];
                }
                return [merged];
              }),
              ...saved.filter((row) => !beforeById.has(row.id) && !afterIds.has(row.id)),
            ];
          };
          const latest = {
            list: mergeUiChanges(changeBase.list, uiBeforeRead.list, current.list),
            folders: mergeUiChanges(changeBase.folders, uiBeforeRead.folders, current.folders),
          };
          if (!latest.folders.some((folder) => folder.id === folderId)) {
            const expectedItemsById = new Map(
              next.list.map((item) => [item.id, item]),
            );
            const latestItemsById = new Map(
              latest.list.map((item) => [item.id, item]),
            );
            for (const id of automaticMediaRehomeIds) {
              if (
                latestItemsById.get(id)?.folderId !==
                expectedItemsById.get(id)?.folderId
              ) {
                automaticMediaRehomeIds.delete(id);
              }
            }
            const expectedFoldersById = new Map(
              next.folders.map((folder) => [folder.id, folder]),
            );
            const latestFoldersById = new Map(
              latest.folders.map((folder) => [folder.id, folder]),
            );
            for (const id of automaticFolderRehomeIds) {
              if (
                latestFoldersById.get(id)?.parentId !==
                expectedFoldersById.get(id)?.parentId
              ) {
                automaticFolderRehomeIds.delete(id);
              }
            }
            return latest;
          }
          const finalState = deleteFolderKeepContents(
            folderId,
            latest.folders,
            latest.list,
          );
          trackAutomaticMediaRehomes(latest.list, finalState.list);
          trackAutomaticFolderRehomes(latest.folders, finalState.folders);
          return tagAutomaticRehomes(finalState);
        };
        const finalState = getFinalState();
        if (!isOriginalSession()) {
          retireInvalidSession(control);
          return false;
        }
        if (isOperationUiScopeCurrent())
          dispatch(setMediaListAndFolders(finalState));
        let flushResult: Awaited<
          ReturnType<typeof flushMediaLibraryDocToPouch>
        >;
        try {
          if (!operationScope.db)
            throw new Error("Media database is unavailable");
          flushResult = await flushMediaLibraryDocToPouch(
            operationScope.db,
            finalState.list,
            finalState.folders,
            getFinalState,
            changeBase,
            {
              allowOriginalOwnerPersistenceAfterScopeChange: true,
              publishIfCurrent: isOperationUiScopeCurrent,
              canPersist: isOriginalSession,
              automaticMediaRehomeIds,
              automaticFolderRehomeIds,
            },
          );
        } catch (error) {
          console.error("Could not persist kept Media folder contents", error);
          if (isOperationUiScopeCurrent()) {
            showToast(
              mediaLibraryFlushFailureMessage(error, "folder"),
              "error",
            );
          }
          return false;
        }
        if (!isOriginalSession()) {
          retireInvalidSession(control);
          return false;
        }
        if (flushResult.ok && isOperationUiScopeCurrent()) {
          const current = store.getState().media;
          const clearOwnedMarker = <
            T extends { _keepContentsRehomeOperationId?: string },
          >(
            row: T,
          ): T => {
            if (row._keepContentsRehomeOperationId !== rehomeOperationId)
              return row;
            const clean = { ...row };
            delete clean._keepContentsRehomeOperationId;
            return clean;
          };
          const cleaned = {
            list: current.list.map(clearOwnedMarker),
            folders: current.folders.map(clearOwnedMarker),
          };
          if (
            cleaned.list.some((item, index) => item !== current.list[index]) ||
            cleaned.folders.some(
              (folder, index) => folder !== current.folders[index],
            )
          ) {
            dispatch(setMediaListAndFolders(cleaned));
          }
        }
        if (!flushResult.ok && isOperationUiScopeCurrent()) {
          showToast(
            mediaLibraryFlushFailureMessage(flushResult.error, "folder"),
            "error",
          );
        }
        if (!flushResult.ok) return false;
        broadcastControllerMediaRouteFoldersUpdate(
          routeRepairDocs,
          isOperationUiScopeCurrent,
        );
        repairActiveMediaRoutesAfterFolderDeletion(
          new Set([folderId]),
          fallback,
          operationScope,
        );
        navigateToFolderIfStillViewing(folderId, fallback, operationScope);
        return true;
      };
      const runKeepContents = async (
        control: MediaDeletionQueueControl,
      ) => {
        queueControl = control;
        if (!isOriginalSession()) {
          retireInvalidSession(control);
          return;
        }
        const retryingFailure = keepContentsRetryNeeded;
        keepContentsRetryNeeded = false;
        activityHandoff.registerRouteAction("dismiss", dismiss);
        publish("active", "Preparing folder changes");
        if (control.isCancellationRequested()) {
          keepContentsRetryNeeded = retryingFailure;
          publish(
            "cancelled",
            "Cancelled",
            undefined,
            "No folder changes were made.",
          );
          return;
        }
        try {
          if (!isOriginalSession()) {
            retireInvalidSession(control);
            return;
          }
          if (!operationScope.db) throw new Error("Media database is unavailable");
          const uiBeforeRead = store.getState().media;
          const mediaForScope = await loadMediaLibrary(operationScope.db);
          if (!isOriginalSession()) {
            retireInvalidSession(control);
            return;
          }
          if (!mediaForScope.folders.some((folder) => folder.id === folderId)) {
            publish(
              "complete",
              "Folder already removed",
              undefined,
              "An earlier queued deletion removed this folder.",
            );
            navigateToFolderIfStillViewing(
              folderId,
              targetAtRequest.parentId ?? MEDIA_LIBRARY_ROOT_VIEW,
              operationScope,
            );
            return;
          }
          if (control.isCancellationRequested()) {
            keepContentsRetryNeeded = retryingFailure;
            publish("cancelled", "Cancelled", undefined, "No folder changes were made.");
            return;
          }
          // Cancellation stops before the first saved-route or library write.
          control.setCancellationAvailable(false);
          publish(
            "active",
            "Moving contents and saving folder changes",
            undefined,
            "Cancellation is unavailable while folder changes are being saved.",
          );
          const removed = await performKeepContents(mediaForScope, uiBeforeRead, control);
          if (!isOriginalSession()) {
            retireInvalidSession(control);
            return;
          }
          keepContentsRetryNeeded = !removed;
          publish(
            removed ? "complete" : "failed",
            removed
              ? "Folder deletion complete"
              : "Folder changes need attention",
            removed ? undefined : "Folder contents could not be saved.",
          );
        } catch (error) {
          if (!isOriginalSession()) {
            retireInvalidSession(control);
            return;
          }
          const message =
            error instanceof Error
              ? error.message
              : "Folder contents could not be saved.";
          keepContentsRetryNeeded = true;
          publish("failed", "Folder changes need attention", message);
        }
      };
      const retryKeepContents = async () => {
        if (!keepContentsRetryNeeded) return;
        if (!isOriginalSession()) {
          retireInvalidSession();
          return;
        }
        const recoveryTransfer = activityActions.getTransfer(activityId);
        if (!recoveryTransfer) return;
        const control = activityActions.enqueueMediaDeletion({
          id: activityId,
          target: { kind: "folder", folderId },
          scope: queueScope,
          transfer: recoveryTransfer,
          run: async (retryControl) => {
            queueControl = retryControl;
            if (!isOriginalSession()) {
              retireInvalidSession(retryControl);
              return;
            }
            await runKeepContents(retryControl);
          },
          cancelQueued: () => {
            queueControl = null;
            if (!isOriginalSession()) {
              retireInvalidSession();
              return;
            }
            const cancellationNote =
              "Retry cancelled; no additional folder changes were started.";
            const detail = recoveryTransfer.detail?.includes(cancellationNote)
              ? recoveryTransfer.detail
              : [recoveryTransfer.detail, cancellationNote]
                  .filter(Boolean)
                  .join(" · ");
            const restoredTransfer = {
              ...recoveryTransfer,
              detail,
              canCancel: false,
              blocksUnload: false,
            };
            activityHandoff.publish(restoredTransfer);
            activityActions.updateTransfer(restoredTransfer);
          },
          cancelRequested: () => publish("active", "Cancelling safely"),
          cancelUnavailable: () =>
            publish("active", "Cancellation unavailable", undefined, "Folder changes are being saved and will finish safely."),
        });
        if (!control) {
          if (isOperationUiScopeCurrent()) {
            showToast("This folder already has a deletion queued or running.", "error");
          }
          return;
        }
        queueControl = control;
      };
      activityHandoff.registerRouteAction("retry-delete", retryKeepContents);
      activityHandoff.setDetachedDeleteRetry(retryKeepContents);
      const initialTransfer: Transfer = {
        id: activityId,
        type: "Media deletion",
        name: `Delete folder ${targetAtRequest.name}`,
        status: "queued",
        progress: null,
        phase: { key: "queued", label: "Waiting in deletion queue" },
        canCancel: true,
        blocksUnload: true,
      };
      routeOwnedTransferDisposersRef.current.set(activityId, () => activityHandoff.retire());
      queueControl = activityActions?.enqueueMediaDeletion({
        id: activityId,
        target: { kind: "folder", folderId },
        scope: queueScope,
        transfer: initialTransfer,
        run: runKeepContents,
        cancelQueued: () => {
          queueControl = null;
          activityHandoff.registerRouteAction("dismiss", dismiss);
          publish("cancelled", "Cancelled", undefined, "No folder changes were made.");
          activityHandoff.retire();
        },
        cancelRequested: () => publish("active", "Cancelling safely"),
        cancelUnavailable: () => publish("active", "Cancellation unavailable", undefined, "Folder changes are being saved and will finish safely."),
      }) ?? null;
      if (!queueControl) {
        activityHandoff.retire();
        routeOwnedTransferDisposersRef.current.delete(activityId);
        activityActions.removeTransfer(activityId);
        showToast("This folder already has a deletion queued or running.", "error");
        return false;
      }
      return true;
    },
    [activityActions, db, churchId, dispatch, isCurrentUiScope, navigateToFolderIfStillViewing, repairActiveMediaRoutesAfterFolderDeletion, showToast, store],
  );

  const handleRequestFolderDelete = useCallback(() => {
    if (
      !selectedLibraryFilter ||
      selectedLibraryFilter === MEDIA_LIBRARY_ROOT_VIEW
    ) {
      return;
    }
    const folder = folders.find((f) => f.id === selectedLibraryFilter);
    if (!folder) return;
    if (isMediaLibraryFolderEmpty(folder.id, folders, list)) {
      void handleDeleteFolderKeepContents(folder.id);
      return;
    }
    setFolderDeleteOpen(true);
  }, [
    selectedLibraryFilter,
    folders,
    list,
    handleDeleteFolderKeepContents,
    setFolderDeleteOpen,
  ]);

  const handleDeleteFolderSubtree = useCallback(
    async (folderId: string) => {
      if (!activityActions) {
        showToast("Activity service is unavailable. Reopen the controller and try again.", "error");
        return false;
      }
      const operationScope = { db, churchId };
      const queueScope: MediaDeletionQueueScope = {
        churchId,
        databaseName: db?.name ?? null,
      };
      const sessionAtStart = store.getState().allDocs.session;
      const contentOwnerAtStart = getActiveContentDatabaseOwner();
      const isOriginalSession = () =>
        store.getState().allDocs.session === sessionAtStart &&
        getActiveContentDatabaseOwner() === contentOwnerAtStart;
      const isOperationUiScopeCurrent = () => isOriginalSession() && isCurrentUiScope(operationScope);
      const mediaAtStart = store.getState().media;
      let changeBase = { list: mediaAtStart.list, folders: mediaAtStart.folders };
      let target = changeBase.folders.find((f) => f.id === folderId);
      let subtree = collectSubtreeFolderIds(folderId, changeBase.folders);
      let persistedFallbackParentId = target?.parentId ?? null;
      let fallback = persistedFallbackParentId ?? MEDIA_LIBRARY_ROOT_VIEW;

      let next = deleteFolderAndSubtree(folderId, changeBase.folders, changeBase.list);
      let removedRows = changeBase.list.filter((m) =>
        next.removedMediaIds.includes(m.id),
      );
      const refreshDeletionTarget = async () => {
        if (!operationScope.db) throw new Error("Media database is unavailable");
        const latest = await loadMediaLibrary(operationScope.db);
        if (!isOriginalSession()) return false;
        changeBase = latest;
        target = latest.folders.find((folder) => folder.id === folderId);
        subtree = target ? collectSubtreeFolderIds(folderId, latest.folders) : new Set<string>();
        persistedFallbackParentId = target?.parentId ?? null;
        fallback = persistedFallbackParentId ?? MEDIA_LIBRARY_ROOT_VIEW;
        next = deleteFolderAndSubtree(folderId, latest.folders, latest.list);
        removedRows = target ? latest.list.filter((row) => next.removedMediaIds.includes(row.id)) : [];
        return true;
      };
      const deletedMediaIds = new Set<string>();
      const activityId = `media-folder-delete-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
      let queueControl: MediaDeletionQueueControl | null = null;
      let fileStates: TransferFileActivity[] = [];
      let folderReadFailed = false;
      let providerFailedRows: MediaType[] = [];
      let deleteFailedRows: MediaType[] = [];
      let uploadCleanupRetry: (() => Promise<void>) | undefined;
      let uploadCleanupRows: MediaType[] = [];
      const retainCurrentMembers = (rows: MediaType[]) => {
        const currentIds = new Set(removedRows.map((row) => row.id));
        const skippedIds = new Set(rows.filter((row) => !currentIds.has(row.id)).map((row) => row.id));
        fileStates = fileStates.filter((file) => !skippedIds.has(file.id));
        return rows.filter((row) => currentIds.has(row.id));
      };
      const refreshFileStates = (rows: MediaType[], reset: boolean) => {
        const previous = new Map(fileStates.map((file) => [file.id, file]));
        fileStates = rows.map((row) => {
          const existing = previous.get(row.id);
          return reset || !existing
            ? {
                id: row.id,
                name: row.name || "Untitled media",
                status: "queued" as const,
                progress: null,
                phase: reset ? "Waiting to retry" : "Waiting to delete",
              }
            : { ...existing, name: row.name || "Untitled media" };
        });
      };
      let folderFinalized = false;
      let folderFinalizationError: string | undefined;
      let pendingRouteRepair: { folderIds: Set<string>; fallback: string } | undefined;
      const recordUnresolvedFolderMembers = (rows: MediaType[], message: string) => {
        const unresolvedById = new Map(deleteFailedRows.map((row) => [row.id, row]));
        const filesById = new Map(fileStates.map((file) => [file.id, file]));
        rows.forEach((row) => {
          unresolvedById.set(row.id, row);
          const file = filesById.get(row.id);
          if (file) {
            if (file.status !== "failed") {
              file.status = "failed";
              file.progress = null;
              file.phase = "Media remains in the folder";
              file.error = message;
            }
          } else {
            const added: TransferFileActivity = {
              id: row.id,
              name: row.name || "Untitled media",
              status: "failed",
              progress: null,
              phase: "Media remains in the folder",
              error: message,
            };
            fileStates.push(added);
            filesById.set(row.id, added);
          }
        });
        deleteFailedRows = [...unresolvedById.values()];
      };
      let ownerActive = true;
      const activityHandoff = createMediaDeletionActivityHandoff(activityId, activityActions, { continueAfterOwnerRetires: true });
      const retireOwner = () => {
        if (!ownerActive) return;
        ownerActive = false;
        activityHandoff.retire();
        routeOwnedTransferDisposersRef.current.delete(activityId);
      };
      routeOwnedTransferDisposersRef.current.set(activityId, retireOwner);
      const retireInvalidSession = (control?: MediaDeletionQueueControl) => {
        control?.setCancellationAvailable(false);
        retireOwner();
        activityActions.removeTransfer(activityId);
      };

      const publish = (status: Transfer["status"], phase: string, error?: string, detail?: string) => {
        const complete = fileStates.filter((file) => file.status === "complete").length;
        const failed = fileStates.filter((file) => file.status === "failed").length + providerFailedRows.length;
        const inProgress = status === "active" || status === "queued";
        if (!inProgress) queueControl?.setCancellationAvailable(false);
        const cancellable = inProgress && (queueControl?.isCancellationAvailable() ?? status === "queued");
        const cancellationRequested = queueControl?.isCancellationRequested() ?? false;
        activityHandoff.setDetachedCleanupRetry(
          uploadCleanupRetry || providerFailedRows.length || folderFinalizationError
            ? retryDetachedCleanup
            : undefined,
          folderFinalizationError ? "Retry folder finalization" : "Retry cleanup",
        );
        activityHandoff.publish({
          id: activityId,
          type: "Media deletion",
          name: `Delete folder ${target?.name || "and contents"}`,
          status,
          progress: null,
          phase: { key: status, label: phase, current: complete, total: fileStates.length },
          detail: detail || `${complete} of ${fileStates.length} media items removed${failed ? ` · ${failed} need attention` : ""}${inProgress && !cancellable ? " · Cancellation is unavailable while media removal is in progress." : ""}`,
          ...(error ? { error: { message: error } } : {}),
          files: fileStates.map((file) => ({ ...file })),
          canCancel: cancellable,
          blocksUnload: inProgress,
          actions: [
            ...(cancellable ? [{ key: "cancel", label: cancellationRequested ? "Cancelling…" : `Cancel ${target?.name || "folder deletion"}`, ...(cancellationRequested ? { pending: true } : {}) }] : []),
                ...(inProgress ? [] : [
                ...(uploadCleanupRetry || providerFailedRows.length || folderFinalizationError
                  ? [{ key: "retry-cleanup", label: folderFinalizationError ? "Retry folder finalization" : "Retry cleanup" }]
                  : []),
                ...(deleteFailedRows.length || folderReadFailed ? [{ key: "retry-delete", label: "Retry deletion" }] : []),
                { key: "dismiss", label: "Dismiss" },
                ]),
              ],
        });
      };
      const register = (key: string, handler: () => void | Promise<void>) => {
        activityHandoff.registerRouteAction(key, handler);
      };
      const finishFolderNavigation = () => {
        if (!ownerActive || !isOperationUiScopeCurrent()) return;
        navigateToFolderIfStillViewing(folderId, fallback, operationScope);
      };
      const finalizeFolder = async (control?: MediaDeletionQueueControl) => {
        if (!isOriginalSession()) {
          retireInvalidSession(control);
          return false;
        }
        const canUpdateRoute = () => ownerActive && isOperationUiScopeCurrent();
        const recordFinalizationError = (error: unknown) => {
          console.error("Could not finalize deleted Media folder", error);
          folderFinalizationError = error instanceof Error
            ? error.message
            : "The original church folder data could not be finalized.";
          activityHandoff.setDetachedCleanupRetry(retryDetachedCleanup, "Retry folder finalization");
          if (canUpdateRoute()) {
            showToast("Folder deletion still needs attention. Retry folder finalization from Activity.", "error");
          }
        };
        if (folderFinalized) return true;
        let authoritativeLatest: { list: MediaType[]; folders: MediaFolder[] };
        try {
          if (!operationScope.db) throw new Error("Media database is unavailable");
          authoritativeLatest = await loadMediaLibrary(operationScope.db);
        } catch (error) {
          if (!isOriginalSession()) {
            retireInvalidSession(control);
            return false;
          }
          folderReadFailed = true;
          recordUnresolvedFolderMembers(
            removedRows,
            "Could not verify folder contents. Retry deletion after the Media library is available.",
          );
          return false;
        }
        if (!isOriginalSession()) {
          retireInvalidSession(control);
          return false;
        }
        changeBase = authoritativeLatest;
        target = authoritativeLatest.folders.find((folder) => folder.id === folderId);
        if (!target) {
          const routeRepair = pendingRouteRepair;
          if (routeRepair) {
            try {
              if (!operationScope.db)
                throw new Error("Media database is unavailable");
              const routeRepairDocs = await repairPersistedMediaRouteFolders(
                operationScope.db,
                routeRepair.folderIds,
                routeRepair.fallback,
                isOriginalSession,
              );
              if (!isOriginalSession()) {
                retireInvalidSession(control);
                return false;
              }
              broadcastControllerMediaRouteFoldersUpdate(
                routeRepairDocs,
                isOperationUiScopeCurrent,
              );
              repairActiveMediaRoutesAfterFolderDeletion(
                routeRepair.folderIds,
                routeRepair.fallback,
                operationScope,
              );
              pendingRouteRepair = undefined;
            } catch (error) {
              if (!isOriginalSession()) {
                retireInvalidSession(control);
                return false;
              }
              recordFinalizationError(error);
              return false;
            }
          }
          subtree = new Set<string>();
          removedRows = [];
          folderFinalized = true;
          folderFinalizationError = undefined;
          return true;
        }
        persistedFallbackParentId = target.parentId ?? null;
        fallback = persistedFallbackParentId ?? MEDIA_LIBRARY_ROOT_VIEW;
        removedRows = authoritativeLatest.list.filter((row) =>
          row.folderId != null && subtree.has(row.folderId),
        );
        if (removedRows.length) {
          folderReadFailed = false;
          recordUnresolvedFolderMembers(
            removedRows,
            "Media still belongs to this folder. Retry deletion to include the remaining items.",
          );
          return false;
        }
        folderReadFailed = false;
        const routeRepair = pendingRouteRepair ?? {
          folderIds: new Set(subtree),
          fallback,
        };
        pendingRouteRepair = routeRepair;
        let routeRepairError: unknown;
        let routeRepairDocs: Awaited<
          ReturnType<typeof repairPersistedMediaRouteFolders>
        > = [];
        try {
          if (!operationScope.db)
            throw new Error("Media database is unavailable");
          routeRepairDocs = await repairPersistedMediaRouteFolders(
            operationScope.db,
            routeRepair.folderIds,
            routeRepair.fallback,
            isOriginalSession,
          );
        } catch (error) {
          routeRepairError = error;
          console.error("Could not repair saved media folder selections", error);
        }
        if (!isOriginalSession()) {
          retireInvalidSession(control);
          return false;
        }
        const applyDeletionToLatest = (latest: { list: MediaType[]; folders: MediaFolder[] }) => {
          const foldersAfter = latest.folders
            .filter((folder) => !subtree.has(folder.id))
            .map((folder) => folder.parentId && subtree.has(folder.parentId)
              ? { ...folder, parentId: persistedFallbackParentId }
              : folder);
          const remainingFolderIds = new Set(foldersAfter.map((folder) => folder.id));
          const listAfter = latest.list
            .filter((item) => !deletedMediaIds.has(item.id))
            .map((item) => item.folderId && subtree.has(item.folderId)
              ? { ...item, folderId: null }
              : item.folderId && !remainingFolderIds.has(item.folderId)
                ? { ...item, folderId: null }
                : item);
          return { list: listAfter, folders: foldersAfter };
        };
        const finalState = applyDeletionToLatest(
          canUpdateRoute() ? store.getState().media : changeBase,
        );
        if (!isOriginalSession()) {
          retireInvalidSession(control);
          return false;
        }
        if (canUpdateRoute()) dispatch(setMediaListAndFolders(finalState));
        try {
          const flushResult = await flushMediaLibraryDocToPouch(
            operationScope.db,
            finalState.list,
            finalState.folders,
            () => canUpdateRoute()
              ? applyDeletionToLatest(store.getState().media)
              : finalState,
            changeBase,
            {
              allowOriginalOwnerPersistenceAfterScopeChange: true,
              publishIfCurrent: isOperationUiScopeCurrent,
              canPersist: isOriginalSession,
            },
          );
          if (!flushResult.ok) throw flushResult.error;
          if (!isOriginalSession()) {
            retireInvalidSession(control);
            return false;
          }
          if (routeRepairError) throw routeRepairError;
          broadcastControllerMediaRouteFoldersUpdate(
            routeRepairDocs,
            isOperationUiScopeCurrent,
          );
          repairActiveMediaRoutesAfterFolderDeletion(
            routeRepair.folderIds,
            routeRepair.fallback,
            operationScope,
          );
          pendingRouteRepair = undefined;
          folderFinalized = true;
          folderFinalizationError = undefined;
          if (canUpdateRoute()) {
            clearSelection();
            dispatch(ActionCreators.clearHistory());
          }
          return true;
        } catch (error) {
          if (!isOriginalSession()) {
            retireInvalidSession(control);
            return false;
          }
          recordFinalizationError(error);
          return false;
        }
      };
      const runDeletionAttempt = async (
        targetRows: MediaType[],
        deletionClaim: ReturnType<typeof claimMediaDeletion>,
        cancellationControl?: MediaDeletionQueueControl,
      ) => {
        let attemptedRows = targetRows;
        if (ownerActive) setPendingDeletionIds((current) => new Set([...current, ...targetRows.map((row) => row.id)]));
        try {
          publish("active", "Stopping cloud uploads for folder items");
          try {
            await deletionClaim.waitForUploads();
            uploadCleanupRetry = undefined;
            uploadCleanupRows = [];
            if (!isOriginalSession()) {
              retireInvalidSession(cancellationControl);
              return false;
            }
            if (cancellationControl?.isCancellationRequested()) {
              for (const row of targetRows) {
                const file = fileStates.find((candidate) => candidate.id === row.id);
                if (file && file.status !== "complete") {
                  file.status = "cancelled";
                  file.phase = "Cancelled before media removal";
                }
              }
              publish("cancelled", "Deletion cancelled", undefined, "No media was removed.");
              return false;
            }
          } catch (error) {
            if (!isOriginalSession()) {
              retireInvalidSession(cancellationControl);
              return false;
            }
            const cleanupError = error instanceof MediaOperationCleanupError ? error : undefined;
            uploadCleanupRetry = cleanupError?.retryCleanup;
            uploadCleanupRows = targetRows;
            const message = error instanceof Error ? error.message : "An upload could not be stopped safely.";
            targetRows.forEach((row) => {
              const file = fileStates.find((candidate) => candidate.id === row.id);
              if (file) { file.status = "failed"; file.progress = null; file.phase = "Upload cleanup failed"; file.error = message; }
            });
            deleteFailedRows = uploadCleanupRetry ? [] : targetRows;
            publish("failed", "Upload cleanup needs attention", message);
            return false;
          }

          try {
            if (!await refreshDeletionTarget()) {
              retireInvalidSession(cancellationControl);
              return false;
            }
          } catch (error) {
            if (!isOriginalSession()) {
              retireInvalidSession(cancellationControl);
              return false;
            }
            deleteFailedRows = [
              ...deleteFailedRows.filter((row) => !targetRows.some((targetRow) => targetRow.id === row.id)),
              ...targetRows,
            ];
            for (const row of targetRows) {
              const file = fileStates.find((candidate) => candidate.id === row.id);
              if (file) {
                file.status = "failed";
                file.progress = null;
                file.phase = "Could not read the Media library";
                file.error = error instanceof Error ? error.message : "Check your connection and try again.";
              }
            }
            publish("failed", "Could not read the Media library", error instanceof Error ? error.message : "Check your connection and try again.");
            return false;
          }
          if (!target) {
            fileStates = [];
            deleteFailedRows = [];
            publish(
              providerFailedRows.length ? "partial" : "complete",
              "Folder already removed",
              undefined,
              "An earlier deletion removed this folder; no additional media was deleted.",
            );
            return true;
          }
          refreshFileStates(removedRows, false);
          attemptedRows = retainCurrentMembers(targetRows);
          const attemptedIdsBeforeCleanup = new Set(attemptedRows.map((row) => row.id));
          const unattemptedRows = removedRows.filter((row) => !attemptedIdsBeforeCleanup.has(row.id));
          deleteFailedRows = deleteFailedRows.filter((row) =>
            removedRows.some((member) => member.id === row.id) && !attemptedIdsBeforeCleanup.has(row.id),
          );
          recordUnresolvedFolderMembers(
            unattemptedRows,
            "This media item joined the folder while deletion was in progress. Retry deletion to include it.",
          );
          if (cancellationControl?.isCancellationRequested()) {
            for (const row of attemptedRows) {
              const file = fileStates.find((candidate) => candidate.id === row.id);
              if (file && file.status !== "complete") {
                file.status = "cancelled";
                file.phase = "Cancelled before media removal";
              }
            }
            publish("cancelled", "Deletion cancelled", undefined, "No media was removed.");
            return false;
          }
          cancellationControl?.setCancellationAvailable(false);
          publish("active", "Deleting media and references");

          const subtreeAtAttempt = new Set(subtree);
          const result = await removeMediaRowsAfterSweep(attemptedRows, (event) => {
            const file = fileStates.find((candidate) => candidate.id === event.mediaId);
            if (file) { file.status = "active"; file.phase = event.phase; }
            publish("active", `${event.phase} · ${event.index + 1} of ${event.total}`);
          }, () => ownerActive && isOperationUiScopeCurrent(), isOriginalSession, (item) =>
            item.folderId != null && subtreeAtAttempt.has(item.folderId));
          if (result.stoppedForSessionChange || !isOriginalSession()) {
            retireInvalidSession(cancellationControl);
            return false;
          }
          const skippedIds = new Set(result.skippedRows.map((row) => row.id));
          if (skippedIds.size) {
            fileStates = fileStates.filter((file) => !skippedIds.has(file.id));
            deleteFailedRows = deleteFailedRows.filter((row) => !skippedIds.has(row.id));
          }
          const attemptedIds = new Set(attemptedRows.map((row) => row.id));
          const deletedIds = new Set(result.deletedRows.map((row) => row.id));
          const failedIds = new Set(result.failedRows.map((row) => row.id));
          const providerIds = new Set(result.providerFailed.map((row) => row.id));
          result.deletedRows.forEach((row) => deletedMediaIds.add(row.id));
          for (const row of attemptedRows) {
            const file = fileStates.find((candidate) => candidate.id === row.id);
            if (!file) continue;
            if (providerIds.has(row.id)) {
              file.status = "complete";
              file.progress = 100;
              file.phase = "Cloud cleanup failed";
              file.error = "Removed from Media; cloud storage still needs cleanup.";
            } else if (failedIds.has(row.id)) {
              file.status = "failed";
              file.progress = null;
              file.phase = result.phase === "sweep_failed" ? "References kept" : "Media removal failed";
              file.error = result.phase === "sweep_failed" ? "Media was kept because reference cleanup failed." : "Media could not be removed from the library.";
            } else if (deletedIds.has(row.id)) {
              file.status = "complete";
              file.progress = 100;
              file.phase = "Removed from Media";
              file.error = undefined;
            }
          }
          providerFailedRows = [
            ...providerFailedRows.filter((row) => !attemptedIds.has(row.id)),
            ...result.providerFailed,
          ];
          deleteFailedRows = [
            ...deleteFailedRows.filter((row) => !attemptedIds.has(row.id)),
            ...result.failedRows,
          ];

          if (deleteFailedRows.length === 0) await finalizeFolder(cancellationControl);
          if (!isOriginalSession()) {
            retireInvalidSession(cancellationControl);
            return false;
          }
          const completeCount = fileStates.filter((file) => file.status === "complete").length;
          const status: Transfer["status"] = providerFailedRows.length || deleteFailedRows.length || folderReadFailed
            ? (completeCount ? "partial" : "failed")
            : folderFinalizationError
              ? (completeCount ? "partial" : "failed")
              : "complete";
          const phase = folderReadFailed
            ? "Could not verify folder contents"
            : folderFinalizationError
            ? "Folder finalization needs attention"
            : providerFailedRows.length
            ? "Folder removed; cloud cleanup needs attention"
            : deleteFailedRows.length
              ? result.phase === "sweep_failed" ? "Media kept because references could not be cleaned" : "Some media could not be removed"
              : "Folder deletion complete";
          const error = folderReadFailed
            ? "Could not verify whether any media remains in the folder. Retry deletion to check again."
            : folderFinalizationError
            ? `Folder metadata or saved route folders could not be finalized: ${folderFinalizationError}`
            : providerFailedRows.length
            ? `${providerFailedRows.length} cloud ${providerFailedRows.length === 1 ? "asset needs" : "assets need"} cleanup.`
            : deleteFailedRows.length
              ? `${deleteFailedRows.length} ${deleteFailedRows.length === 1 ? "item could" : "items could"} not be removed.`
              : undefined;
          publish(status, phase, error);
          return deleteFailedRows.length === 0 && !folderFinalizationError && !folderReadFailed;
        } catch (error) {
          if (!isOriginalSession()) {
            retireInvalidSession(cancellationControl);
            return false;
          }
          const message = error instanceof Error ? error.message : "Media could not be deleted.";
          for (const row of attemptedRows) {
            const file = fileStates.find((candidate) => candidate.id === row.id);
            if (file && file.status !== "complete") { file.status = "failed"; file.error = message; file.phase = "Deletion failed"; }
          }
          const attemptedIds = new Set(attemptedRows.map((row) => row.id));
          deleteFailedRows = [
            ...deleteFailedRows.filter((row) => !attemptedIds.has(row.id)),
            ...attemptedRows.filter((row) => fileStates.find((file) => file.id === row.id)?.status === "failed"),
          ];
          publish("failed", "Media could not be deleted", message);
          return false;
        } finally {
          if (ownerActive) {
            setPendingDeletionIds((current) => {
              const pending = new Set(current);
              targetRows.forEach((row) => pending.delete(row.id));
              return pending;
            });
          }
        }
      };

      const enqueueFolderRetry = (
        run: (control: MediaDeletionQueueControl) => Promise<void>,
        requiresOriginalSession = false,
      ) => {
        if (!activityActions) return false;
        if (requiresOriginalSession && !isOriginalSession()) {
          retireInvalidSession();
          return false;
        }
        const transfer = activityActions.getTransfer(activityId);
        if (!transfer) return false;
        const recoveryTransfer = transfer;
        const control = activityActions.enqueueMediaDeletion({
          id: activityId,
          target: { kind: "folder", folderId },
          scope: queueScope,
          transfer,
          run: async (retryControl) => {
            queueControl = retryControl;
            if (requiresOriginalSession && !isOriginalSession()) {
              retireInvalidSession(retryControl);
              return;
            }
            await run(retryControl);
          },
          cancelQueued: () => {
            queueControl = null;
            if (requiresOriginalSession && !isOriginalSession()) {
              retireOwner();
              activityActions.removeTransfer(activityId);
              return;
            }
            const cancellationNote =
              "Retry cancelled; no additional cleanup work was started.";
            const detail = recoveryTransfer.detail?.includes(cancellationNote)
              ? recoveryTransfer.detail
              : [recoveryTransfer.detail, cancellationNote]
                  .filter(Boolean)
                  .join(" · ");
            const restoredTransfer = {
              ...recoveryTransfer,
              detail,
              canCancel: false,
              blocksUnload: false,
            };
            activityHandoff.publish(restoredTransfer);
            activityActions.updateTransfer(restoredTransfer);
          },
          cancelRequested: () => publish("active", "Cancelling safely"),
          cancelUnavailable: () =>
            publish(
              "active",
              "Cancellation unavailable",
              undefined,
              "This cleanup step will finish safely.",
            ),
        });
        if (!control) {
          if (ownerActive && isOperationUiScopeCurrent()) showToast(
            "This folder already has a deletion queued or running.",
            "error",
          );
          return false;
        }
        queueControl = control;
        return true;
      };

      async function performDetachedCleanupRetry(
        control: MediaDeletionQueueControl,
      ) {
        control.setCancellationAvailable(false);
        if (folderFinalizationError) {
          publish("active", "Retrying folder finalization");
          const finalized = await finalizeFolder(control);
          if (!isOriginalSession()) {
            retireInvalidSession(control);
            return;
          }
          const stillNeedsAttention = Boolean(folderFinalizationError);
          const stillHasProviderFailure = providerFailedRows.length > 0;
          const status: Transfer["status"] = stillNeedsAttention
            ? fileStates.some((file) => file.status === "complete")
              ? "partial"
              : "failed"
            : stillHasProviderFailure
              ? "partial"
              : "complete";
          publish(
            status,
            stillNeedsAttention
              ? "Folder finalization still needs attention"
              : stillHasProviderFailure
                ? "Folder removed; cloud cleanup needs attention"
                : "Folder deletion complete",
            folderFinalizationError
              ? `Folder metadata or saved route folders could not be finalized: ${folderFinalizationError}`
              : stillHasProviderFailure
                ? `${providerFailedRows.length} cloud assets still need cleanup.`
                : undefined,
          );
          if (finalized) finishFolderNavigation();
          return;
        }
        if (uploadCleanupRetry) {
          const retryCleanup = uploadCleanupRetry;
          try {
            if (!isOriginalSession()) {
              retireInvalidSession(control);
              return;
            }
            await retryCleanup();
            if (!isOriginalSession()) {
              retireInvalidSession(control);
              return;
            }
            uploadCleanupRetry = undefined;
            uploadCleanupRows = [];
            for (const file of fileStates) {
              if (file.phase === "Upload cleanup failed") {
                file.phase =
                  "Upload cleanup complete; reopen Media to retry deletion";
                file.error = undefined;
              }
            }
            publish(
              "failed",
              "Upload cleanup complete; deletion was not resumed",
              "Reopen Media to retry deleting the folder items.",
            );
          } catch (error) {
            if (!isOriginalSession()) {
              retireInvalidSession(control);
              return;
            }
            const message =
              error instanceof Error
                ? error.message
                : "Cloud cleanup failed. Try again.";
            publish("failed", "Upload cleanup still needs attention", message);
          }
          return;
        }

        publish("active", "Retrying cloud cleanup");
        control.setCancellationAvailable(false);
        const retryRows = providerFailedRows;
        const stillFailed = await deleteFromProviders(retryRows, isOriginalSession);
        if (!isOriginalSession()) {
          retireInvalidSession(control);
          return;
        }
        const stillFailedIds = new Set(stillFailed.map((row) => row.id));
        for (const row of retryRows) {
          const file = fileStates.find((candidate) => candidate.id === row.id);
          if (!file) continue;
          file.status = "complete";
          file.progress = 100;
          file.phase = stillFailedIds.has(row.id)
            ? "Cloud cleanup failed"
            : "Cloud cleanup complete";
          file.error = stillFailedIds.has(row.id)
            ? "Removed from Media; cloud storage still needs cleanup."
            : undefined;
        }
        providerFailedRows = stillFailed;
        const hasFailure =
          stillFailed.length > 0 || deleteFailedRows.length > 0;
        const completeCount = fileStates.filter(
          (file) => file.status === "complete",
        ).length;
        publish(
          hasFailure ? (completeCount ? "partial" : "failed") : "complete",
          stillFailed.length
            ? "Cloud cleanup still needs attention"
            : deleteFailedRows.length
              ? "Some media could not be removed"
              : "Folder deletion complete",
          stillFailed.length
            ? `${stillFailed.length} cloud assets still need cleanup.`
            : deleteFailedRows.length
              ? `${deleteFailedRows.length} items could not be removed.`
              : undefined,
        );
      }

      async function retryDetachedCleanup() {
        enqueueFolderRetry(async (control) =>
          performDetachedCleanupRetry(control),
          true,
        );
      }

      register("retry-cleanup", async () => {
        enqueueFolderRetry(async (control) => {
          if (folderFinalizationError) {
            await performDetachedCleanupRetry(control);
            if (folderFinalized) finishFolderNavigation();
            return;
          }
          publish("active", "Retrying cloud cleanup");
          if (uploadCleanupRetry) {
            let retryRows = uploadCleanupRows;
            control.setCancellationAvailable(false);
            try {
              if (!isOriginalSession()) {
                retireInvalidSession(control);
                return;
              }
              await uploadCleanupRetry();
              if (!isOriginalSession()) {
                retireInvalidSession(control);
                return;
              }
              uploadCleanupRetry = undefined;
              uploadCleanupRows = [];
              // Cleanup is durable; a failed membership read must leave normal
              // deletion recovery available without repeating that cleanup.
              deleteFailedRows = retryRows;
              if (!await refreshDeletionTarget()) {
                retireInvalidSession(control);
                return;
              }
              retryRows = removedRows;
              deleteFailedRows = retryRows;
              const retryClaim = claimMediaDeletion(
                retryRows.map((row) => row.id),
              );
              try {
                if (await runDeletionAttempt(retryRows, retryClaim, control))
                  finishFolderNavigation();
              } finally {
                retryClaim.release();
              }
            } catch (error) {
              if (!isOriginalSession()) {
                retireInvalidSession(control);
                return;
              }
              const message =
                error instanceof Error
                  ? error.message
                  : "Cloud cleanup failed. Try again.";
              publish("failed", uploadCleanupRetry ? "Cloud cleanup failed" : "Could not read the Media library", message);
            }
            return;
          }
          const retryRows = providerFailedRows;
          control.setCancellationAvailable(false);
          const stillFailed = await deleteFromProviders(retryRows, isOriginalSession);
          if (!isOriginalSession()) {
            retireInvalidSession(control);
            return;
          }
          const stillFailedIds = new Set(stillFailed.map((row) => row.id));
          for (const row of retryRows) {
            const file = fileStates.find(
              (candidate) => candidate.id === row.id,
            );
            if (!file) continue;
            if (stillFailedIds.has(row.id)) {
              file.status = "complete";
              file.progress = 100;
              file.phase = "Cloud cleanup failed";
              file.error =
                "Removed from Media; cloud storage still needs cleanup.";
            } else {
              file.status = "complete";
              file.progress = 100;
              file.phase = "Cloud cleanup complete";
              file.error = undefined;
            }
          }
          providerFailedRows = stillFailed;
          const hasFailure =
            stillFailed.length > 0 || deleteFailedRows.length > 0;
          const completeCount = fileStates.filter(
            (file) => file.status === "complete",
          ).length;
          publish(
            hasFailure ? (completeCount ? "partial" : "failed") : "complete",
            stillFailed.length
              ? "Cloud cleanup still needs attention"
              : deleteFailedRows.length
                ? "Some media could not be removed"
                : "Folder deletion complete",
            stillFailed.length
              ? `${stillFailed.length} cloud assets still need cleanup.`
              : undefined,
          );
        }, true);
      });
      const retryFolderDeletion = async () => {
        enqueueFolderRetry(async (control) => {
          const retryingInitialRead = folderReadFailed;
          try {
            if (!await refreshDeletionTarget()) {
              retireInvalidSession(control);
              return;
            }
            folderReadFailed = false;
          } catch (error) {
            if (!isOriginalSession()) {
              retireInvalidSession(control);
              return;
            }
            folderReadFailed = true;
            publish("failed", "Could not read the Media library", error instanceof Error ? error.message : "Check your connection and try again.");
            return;
          }
          const retryRows = retryingInitialRead
            ? removedRows
            : retainCurrentMembers(deleteFailedRows);
          deleteFailedRows = retryRows;
          refreshFileStates(retryRows, true);
          if (!retryRows.length) {
            control.setCancellationAvailable(false);
            if (target) await finalizeFolder(control);
            if (!isOriginalSession()) {
              retireInvalidSession(control);
              return;
            }
            publish(folderReadFailed || providerFailedRows.length || folderFinalizationError ? "partial" : "complete",
              folderReadFailed ? "Could not verify folder contents" : folderFinalizationError ? "Folder finalization needs attention" : providerFailedRows.length ? "Folder removed; cloud cleanup needs attention" : target ? "Folder deletion complete" : "Folder already removed",
              folderReadFailed ? "Could not verify whether any media remains in the folder. Retry deletion to check again." : folderFinalizationError);
            if (folderFinalized) finishFolderNavigation();
            return;
          }
          const retryClaim = claimMediaDeletion(retryRows.map((row) => row.id));
          try {
            if (await runDeletionAttempt(retryRows, retryClaim, control))
              finishFolderNavigation();
          } finally {
            retryClaim.release();
          }
        }, true);
      };
      register("retry-delete", retryFolderDeletion);
      activityHandoff.setDetachedDeleteRetry(retryFolderDeletion);
      register("dismiss", () => {
        if (fileStates.some((file) => file.status === "active")) return;
        retireOwner();
        activityActions?.removeTransfer(activityId);
      });

      const runSubtreeDeletion = async (
        control: MediaDeletionQueueControl,
      ) => {
        queueControl = control;
        if (!isOriginalSession()) {
          retireInvalidSession(control);
          return;
        }
        try {
          if (!await refreshDeletionTarget()) {
            retireInvalidSession(control);
            return;
          }
          folderReadFailed = false;
          fileStates = removedRows.map((row) => ({
            id: row.id,
            name: row.name || "Untitled media",
            status: "queued",
            progress: null,
            phase: "Waiting to delete",
          }));
        } catch (error) {
          if (!isOriginalSession()) {
            retireInvalidSession(control);
            return;
          }
          fileStates = [];
          folderReadFailed = true;
          publish("failed", "Could not read the Media library", error instanceof Error ? error.message : "Check your connection and try again.");
          return;
        }
        if (!target) {
          folderReadFailed = false;
          fileStates = [];
          publish(
            "complete",
            "Folder already removed",
            undefined,
            "An earlier queued deletion removed this folder.",
          );
          finishFolderNavigation();
          return;
        }
        if (control.isCancellationRequested()) {
          fileStates = fileStates.map((file) => ({
            ...file,
            status: "cancelled",
            phase: "Cancelled before deletion",
          }));
          publish(
            "cancelled",
            "Deletion cancelled",
            undefined,
            "No media was removed.",
          );
          return;
        }
        if (removedRows.length === 0) {
          control.setCancellationAvailable(false);
          publish("active", "Removing folder metadata");
          await finalizeFolder(control);
          if (!isOriginalSession()) {
            retireInvalidSession(control);
            return;
          }
          publish(
            folderFinalized ? "complete" : "failed",
            folderFinalized
              ? "Folder deletion complete"
              : "Folder finalization needs attention",
            folderFinalizationError,
          );
          if (folderFinalized) finishFolderNavigation();
          return;
        }
        const deletionClaim = claimMediaDeletion(
          removedRows.map((row) => row.id),
        );
        try {
          await runDeletionAttempt(removedRows, deletionClaim, control);
          if (!control.isCancellationRequested() && folderFinalized)
            finishFolderNavigation();
        } finally {
          deletionClaim.release();
        }
      };

      const queuedTransfer: Transfer = {
        id: activityId,
        type: "Media deletion",
        name: `Delete folder ${target?.name || "and contents"}`,
        status: "queued",
        progress: null,
        phase: { key: "queued", label: "Waiting in deletion queue" },
        files: fileStates.map((file) => ({ ...file })),
        canCancel: true,
        blocksUnload: true,
      };
      queueControl = activityActions?.enqueueMediaDeletion({
        id: activityId,
        target: { kind: "folder", folderId },
        scope: queueScope,
        transfer: queuedTransfer,
        run: runSubtreeDeletion,
        cancelQueued: () => {
          queueControl = null;
          fileStates = fileStates.map((file) => ({ ...file, status: "cancelled", phase: "Cancelled before deletion" }));
          publish("cancelled", "Deletion cancelled", undefined, "No media was removed.");
          retireOwner();
        },
        cancelRequested: () => publish("active", "Cancelling safely"),
        cancelUnavailable: () => publish("active", "Cancellation unavailable", undefined, "Media removal has started and will finish safely."),
      }) ?? null;
      if (!queueControl) {
        retireOwner();
        activityActions.removeTransfer(activityId);
        showToast("This folder already has a deletion queued or running.", "error");
        return false;
      }
      return true;
    },
    [
      db,
      churchId,
      dispatch,
      navigateToFolderIfStillViewing,
      repairActiveMediaRoutesAfterFolderDeletion,
      removeMediaRowsAfterSweep,
      clearSelection,
      showToast,
      isCurrentUiScope,
      activityActions,
      setPendingDeletionIds,
      deleteFromProviders,
      store,
    ],
  );

  const dismissDeleteModal = useCallback(() => {
    setShowDeleteModal(false);
    setMediaToDelete(null);
    setIsDeletingMultiple(false);
  }, []);

  const handleConfirmDelete = () => {
    const deletingMultiple = isDeletingMultiple;
    const singleTarget = mediaToDelete;
    const rows = deletingMultiple
      ? list.filter((item) => selectedMediaIds.has(item.id))
      : singleTarget
        ? [singleTarget]
        : [];
    if (rows.length === 0) {
      dismissDeleteModal();
      return;
    }
    if (!activityActions) {
      showToast("Activity service is unavailable. Reopen the controller and try again.", "error");
      return;
    }

    const activityId = `media-delete-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
    const queueScope: MediaDeletionQueueScope = {
      churchId,
      databaseName: db?.name ?? null,
    };
    const sessionAtStart = store.getState().allDocs.session;
    const contentOwnerAtStart = getActiveContentDatabaseOwner();
    const isOriginalSession = () =>
      store.getState().allDocs.session === sessionAtStart &&
      getActiveContentDatabaseOwner() === contentOwnerAtStart;
    const fileStates: TransferFileActivity[] = rows.map((row) => ({
      id: row.id,
      name: row.name || "Untitled media",
      status: "queued",
      progress: null,
      phase: "Waiting to delete",
    }));
    let providerFailedRows: MediaType[] = [];
    let deleteFailedRows: MediaType[] = [];
    let uploadCleanupRetry: (() => Promise<void>) | undefined;
    let uploadCleanupRows: MediaType[] = [];
    let ownerActive = true;
    const activityHandoff = createMediaDeletionActivityHandoff(activityId, activityActions, { continueAfterOwnerRetires: true });
    let queueControl: MediaDeletionQueueControl | null = null;
    const retireOwner = () => {
      if (!ownerActive) return;
      ownerActive = false;
      activityHandoff.retire();
      routeOwnedTransferDisposersRef.current.delete(activityId);
    };
    const retireInvalidSession = (control?: MediaDeletionQueueControl) => {
      control?.setCancellationAvailable(false);
      retireOwner();
      activityActions.removeTransfer(activityId);
    };
    routeOwnedTransferDisposersRef.current.set(activityId, retireOwner);

    const publish = (status: Transfer["status"], phase: string, error?: string, detail?: string) => {
      const complete = fileStates.filter((file) => file.status === "complete").length;
      const failed = fileStates.filter((file) => file.status === "failed").length + providerFailedRows.length;
      activityHandoff.setDetachedCleanupRetry(
        uploadCleanupRetry || providerFailedRows.length ? retryDetachedCleanup : undefined,
      );
      const transfer: Transfer = {
        id: activityId,
        type: "Media deletion",
        name: rows.length === 1 ? `Delete ${rows[0].name || "media"}` : `Delete ${rows.length} media items`,
        status,
        progress: null,
        phase: { key: status, label: phase, current: complete, total: rows.length },
        detail: `${complete} of ${rows.length} removed${failed ? ` · ${failed} need attention` : ""}`,
        ...(detail ? { detail } : {}),
        ...(error ? { error: { message: error } } : {}),
        files: fileStates.map((file) => ({ ...file })),
        canCancel: status === "queued" && (queueControl?.isCancellationAvailable() ?? true),
        blocksUnload: status === "active" || status === "queued",
        actions: status === "active"
          ? []
          : [
              ...(uploadCleanupRetry || providerFailedRows.length ? [{ key: "retry-cleanup", label: "Retry cleanup" }] : []),
              ...(deleteFailedRows.length ? [{ key: "retry-delete", label: "Retry deletion" }] : []),
              { key: "dismiss", label: "Dismiss" },
            ],
      };
      activityHandoff.publish(transfer);
    };
    const register = (key: string, handler: () => void | Promise<void>) => {
      activityHandoff.registerRouteAction(key, handler);
    };

    const runDeletionAttempt = async (targetRows: MediaType[], deletionClaim: ReturnType<typeof claimMediaDeletion>) => {
      if (ownerActive) setPendingDeletionIds((current) => new Set([...current, ...targetRows.map((row) => row.id)]));
      try {
        if (!isOriginalSession()) {
          retireInvalidSession(queueControl ?? undefined);
          return;
        }
        publish("active", "Stopping cloud uploads for selected items");
        try {
          await deletionClaim.waitForUploads();
          if (!isOriginalSession()) {
            retireInvalidSession(queueControl ?? undefined);
            return;
          }
          uploadCleanupRetry = undefined;
          uploadCleanupRows = [];
        } catch (error) {
          if (!isOriginalSession()) {
            retireInvalidSession(queueControl ?? undefined);
            return;
          }
          const cleanupError = error instanceof MediaOperationCleanupError ? error : undefined;
          uploadCleanupRetry = cleanupError?.retryCleanup;
          uploadCleanupRows = targetRows;
          const message = error instanceof Error ? error.message : "An upload could not be stopped safely.";
          targetRows.forEach((row) => {
            const file = fileStates.find((candidate) => candidate.id === row.id);
            if (file) { file.status = "failed"; file.progress = null; file.phase = "Upload cleanup failed"; file.error = message; }
          });
          deleteFailedRows = uploadCleanupRetry ? [] : targetRows;
          publish("failed", "Upload cleanup needs attention", message);
          return;
        }

        const result = await removeMediaRowsAfterSweep(targetRows, (event) => {
          const file = fileStates.find((candidate) => candidate.id === event.mediaId);
          if (file) {
            file.status = "active";
            file.phase = event.phase;
          }
          publish("active", `${event.phase} · ${event.index + 1} of ${event.total}`);
        }, () => ownerActive, isOriginalSession);
        if (result.stoppedForSessionChange || !isOriginalSession()) {
          retireInvalidSession(queueControl ?? undefined);
          return;
        }
        const deletedIds = new Set(result.deletedRows.map((row) => row.id));
        const providerIds = new Set(result.providerFailed.map((row) => row.id));
        const failedIds = new Set(result.failedRows.map((row) => row.id));
        for (const row of targetRows) {
          const file = fileStates.find((candidate) => candidate.id === row.id);
          if (!file) continue;
          if (providerIds.has(row.id)) {
            file.status = "complete";
            file.progress = 100;
            file.phase = "Cloud cleanup failed";
            file.error = "Removed from Media; cloud storage still needs cleanup.";
          } else if (failedIds.has(row.id)) {
            file.status = "failed";
            file.progress = null;
            file.phase = result.phase === "sweep_failed" ? "References kept" : "Media removal failed";
            file.error = result.phase === "sweep_failed" ? "Media was kept because reference cleanup failed." : "Media could not be removed from the library.";
          } else if (deletedIds.has(row.id)) {
            file.status = "complete";
            file.progress = 100;
            file.phase = "Removed from Media";
            file.error = undefined;
          }
        }
        const attemptedIds = new Set(targetRows.map((row) => row.id));
        providerFailedRows = [
          ...providerFailedRows.filter((row) => !attemptedIds.has(row.id)),
          ...result.providerFailed,
        ];
        deleteFailedRows = [
          ...deleteFailedRows.filter((row) => !attemptedIds.has(row.id)),
          ...result.failedRows,
        ];
        if (result.deletedRows.length > 0 && ownerActive && activeScopeRef.current.db === db && activeScopeRef.current.churchId === churchId) dispatch(ActionCreators.clearHistory());
        const completeCount = fileStates.filter((file) => file.status === "complete").length;
        const status: Transfer["status"] = providerFailedRows.length || deleteFailedRows.length
          ? (completeCount ? "partial" : "failed")
          : "complete";
        const phase = providerFailedRows.length
          ? "Media removed; cloud cleanup needs attention"
          : deleteFailedRows.length
            ? result.phase === "sweep_failed" ? "Media kept because references could not be cleaned" : "Some media could not be removed"
            : "Deletion complete";
        const error = providerFailedRows.length
          ? `${providerFailedRows.length} cloud ${providerFailedRows.length === 1 ? "asset needs" : "assets need"} cleanup.`
          : deleteFailedRows.length
            ? `${deleteFailedRows.length} ${deleteFailedRows.length === 1 ? "item could" : "items could"} not be removed.`
            : undefined;
        publish(status, phase, error);
      } catch (error) {
        if (!isOriginalSession()) {
          retireInvalidSession(queueControl ?? undefined);
          return;
        }
        const message = error instanceof Error ? error.message : "Media could not be deleted.";
        for (const row of targetRows) {
          const file = fileStates.find((candidate) => candidate.id === row.id);
          if (file && file.status !== "complete") { file.status = "failed"; file.error = message; file.phase = "Deletion failed"; }
        }
        const attemptedIds = new Set(targetRows.map((row) => row.id));
        deleteFailedRows = [
          ...deleteFailedRows.filter((row) => !attemptedIds.has(row.id)),
          ...targetRows.filter((row) => fileStates.find((file) => file.id === row.id)?.status === "failed"),
        ];
        publish("failed", "Media could not be deleted", message);
      } finally {
        if (ownerActive) {
          setPendingDeletionIds((current) => {
            const next = new Set(current);
            targetRows.forEach((row) => next.delete(row.id));
            return next;
          });
        }
      }
    };

    async function retryDetachedCleanup() {
      if (!isOriginalSession()) {
        retireInvalidSession(queueControl ?? undefined);
        return;
      }
      if (uploadCleanupRetry) {
        try {
          await uploadCleanupRetry();
          if (!isOriginalSession()) {
            retireInvalidSession(queueControl ?? undefined);
            return;
          }
          uploadCleanupRetry = undefined;
          uploadCleanupRows = [];
          for (const file of fileStates) {
            if (file.phase === "Upload cleanup failed") {
              file.phase = "Upload cleanup complete; reopen Media to retry deletion";
              file.error = undefined;
            }
          }
          publish("failed", "Upload cleanup complete; deletion was not resumed", "Reopen Media to retry deleting these items.");
        } catch (error) {
          const message = error instanceof Error ? error.message : "Cloud cleanup failed. Try again.";
          publish("failed", "Upload cleanup still needs attention", message);
        }
        return;
      }

      const retryRows = providerFailedRows;
      const stillFailed = await deleteFromProviders(retryRows, isOriginalSession);
      if (!isOriginalSession()) {
        retireInvalidSession(queueControl ?? undefined);
        return;
      }
      const stillFailedIds = new Set(stillFailed.map((row) => row.id));
      for (const row of retryRows) {
        const file = fileStates.find((candidate) => candidate.id === row.id);
        if (!file) continue;
        file.status = "complete";
        file.progress = 100;
        file.phase = stillFailedIds.has(row.id) ? "Cloud cleanup failed" : "Cloud cleanup complete";
        file.error = stillFailedIds.has(row.id) ? "Removed from Media; cloud storage still needs cleanup." : undefined;
      }
      providerFailedRows = stillFailed;
      const hasFailure = stillFailed.length > 0 || deleteFailedRows.length > 0;
      const completeCount = fileStates.filter((file) => file.status === "complete").length;
      publish(
        hasFailure ? (completeCount ? "partial" : "failed") : "complete",
        stillFailed.length ? "Cloud cleanup still needs attention" : deleteFailedRows.length ? "Some media could not be removed" : "Deletion complete",
        stillFailed.length ? `${stillFailed.length} cloud assets still need cleanup.` : deleteFailedRows.length ? `${deleteFailedRows.length} items could not be removed.` : undefined,
      );
    }

    const enqueueDeletionRetry = (
      retryRows: MediaType[],
      run: (control: MediaDeletionQueueControl) => Promise<void>,
    ) => {
      if (!retryRows.length) return false;
      if (!isOriginalSession()) {
        retireInvalidSession(queueControl ?? undefined);
        return false;
      }
      const recoveryTransfer = activityActions.getTransfer(activityId);
      if (!recoveryTransfer) return false;
      const queuedTransfer: Transfer = {
        ...recoveryTransfer,
        status: "queued",
        phase: { key: "queued", label: "Waiting in deletion queue" },
        canCancel: true,
        blocksUnload: true,
        actions: [{ key: "cancel", label: `Cancel ${recoveryTransfer.name}` }],
      };
      const control = activityActions.enqueueMediaDeletion({
        id: activityId,
        target: { kind: "items", mediaIds: retryRows.map((row) => row.id) },
        scope: queueScope,
        transfer: queuedTransfer,
        run: async (retryControl) => {
          queueControl = retryControl;
          if (!isOriginalSession()) {
            retireInvalidSession(retryControl);
            return;
          }
          retryControl.setCancellationAvailable(false);
          await run(retryControl);
        },
        cancelQueued: () => {
          queueControl = null;
          if (!isOriginalSession()) {
            retireInvalidSession();
            return;
          }
          const cancellationNote = "Retry cancelled; no additional deletion work was started.";
          const detail = recoveryTransfer.detail?.includes(cancellationNote)
            ? recoveryTransfer.detail
            : [recoveryTransfer.detail, cancellationNote].filter(Boolean).join(" · ");
          activityHandoff.publish({
            ...recoveryTransfer,
            detail,
            canCancel: false,
            blocksUnload: false,
          });
        },
        cancelRequested: () => publish("active", "Cancelling safely"),
        cancelUnavailable: () => publish("active", "Cancellation unavailable", undefined, "Media removal has started and will finish safely."),
      });
      if (!control) {
        if (ownerActive && isCurrentUiScope({ db, churchId })) {
          showToast("These media items already have a deletion queued or running.", "error");
        }
        return false;
      }
      queueControl = control;
      activityHandoff.publish(queuedTransfer);
      return true;
    };

    const retryCleanup = async () => {
      if (!isOriginalSession()) {
        retireInvalidSession(queueControl ?? undefined);
        return;
      }
      if (uploadCleanupRetry) {
        const retryRows = [...uploadCleanupRows];
        enqueueDeletionRetry(retryRows, async () => {
          const retryUploadCleanup = uploadCleanupRetry;
          if (!retryUploadCleanup) return;
          publish("active", "Retrying upload cleanup");
          try {
            await retryUploadCleanup();
          } catch (error) {
            const message = error instanceof Error ? error.message : "Cloud cleanup failed. Try again.";
            publish("failed", "Upload cleanup still needs attention", message);
            return;
          }
          if (!isOriginalSession()) {
            retireInvalidSession(queueControl ?? undefined);
            return;
          }
          uploadCleanupRetry = undefined;
          uploadCleanupRows = [];
          const nextClaim = claimMediaDeletion(retryRows.map((row) => row.id));
          try { await runDeletionAttempt(retryRows, nextClaim); }
          finally { nextClaim.release(); }
        });
        return;
      }
      await retryDetachedCleanup();
    };
    register("retry-cleanup", retryCleanup);
    const retryDelete = () => {
      if (!isOriginalSession()) {
        retireInvalidSession(queueControl ?? undefined);
        return;
      }
      const retryRows = [...deleteFailedRows];
      enqueueDeletionRetry(retryRows, async () => {
        const nextClaim = claimMediaDeletion(retryRows.map((row) => row.id));
        try { await runDeletionAttempt(retryRows, nextClaim); }
        finally { nextClaim.release(); }
      });
    };
    register("retry-delete", retryDelete);
    activityHandoff.setDetachedDeleteRetry(retryDelete);
    register("dismiss", () => {
      if (fileStates.some((file) => file.status === "active")) return;
      retireOwner();
      activityActions?.removeTransfer(activityId);
    });

    const queuedTransfer: Transfer = {
      id: activityId,
      type: "Media deletion",
      name: rows.length === 1 ? `Delete ${rows[0].name || "media"}` : `Delete ${rows.length} media items`,
      status: "queued",
      progress: null,
      phase: { key: "queued", label: "Waiting in deletion queue" },
      files: fileStates.map((file) => ({ ...file })),
      canCancel: true,
      blocksUnload: true,
      actions: [{ key: "cancel", label: `Cancel ${rows.length === 1 ? `Delete ${rows[0].name || "media"}` : `Delete ${rows.length} media items`}` }],
    };
    queueControl = activityActions.enqueueMediaDeletion({
      id: activityId,
      target: { kind: "items", mediaIds: rows.map((row) => row.id) },
      scope: queueScope,
      transfer: queuedTransfer,
      run: async (control) => {
        queueControl = control;
        if (!isOriginalSession()) {
          retireInvalidSession(control);
          return;
        }
        control.setCancellationAvailable(false);
        const deletionClaim = claimMediaDeletion(rows.map((row) => row.id));
        try { await runDeletionAttempt(rows, deletionClaim); }
        finally { deletionClaim.release(); }
      },
      cancelQueued: () => {
        queueControl = null;
        fileStates.forEach((file) => {
          file.status = "cancelled";
          file.phase = "Cancelled before deletion";
        });
        publish("cancelled", "Deletion cancelled", undefined, "No media was removed.");
        retireOwner();
      },
      cancelRequested: () => publish("active", "Cancelling safely"),
      cancelUnavailable: () => publish("active", "Cancellation unavailable", undefined, "Media removal has started and will finish safely."),
    });
    if (!queueControl) {
      retireOwner();
      activityActions.removeTransfer(activityId);
      showToast("Some selected media already has a deletion queued or running.", "error");
      return;
    }
    clearSelection();
    dismissDeleteModal();
  };

  const handleCancelDelete = () => {
    dismissDeleteModal();
  };

  const addNewBackground = ({
    asset_id,
    public_id,
    secure_url,
    playback_url,
    resource_type,
    created_at,
    format,
    height,
    width,
    original_filename,
    frame_rate,
    duration,
    is_audio,
    bytes,
    canvaImportKey,
    canvaSource,
  }: mediaInfoType): MediaType | undefined => {
    if (isGuestSession) {
      notifyMediaAction(
        "Guest mode uses sample media only. Sign in to upload images or videos.",
        "error",
      );
      return undefined;
    }
    if (
      canvaImportKey &&
      getCurrentMediaList().some((mediaItem) => mediaItem.canvaImportKey === canvaImportKey)
    ) {
      notifyMediaAction("That Canva page is already in Media.", "error");
      return undefined;
    }
    let placeholderImage = "";
    let thumbnailUrl = "";
    if (resource_type === "video") {
      // replace extension to get a static image:
      placeholderImage = secure_url.replace(/\.[^.]*$/, ".png");
      const smallVideo =
        cloud?.video(public_id).resize(fill().width(250)).toURL() || "";
      thumbnailUrl = smallVideo
        .replace(/\?.*$/, "") // Remove query string
        .replace(/\/([^/]+)$/, "/$1.png");
    } else {
      thumbnailUrl =
        cloud?.image(public_id).resize(fill().width(250)).toURL() || "";
    }

    const newMedia: MediaType = {
      path: "",
      createdAt: created_at,
      updatedAt: created_at,
      format,
      height,
      width,
      publicId: public_id,
      name: normalizeMediaLibraryStoredName(original_filename),
      type: resource_type,
      id: generateRandomId(),
      background: playback_url || secure_url,
      thumbnail: thumbnailUrl,
      placeholderImage,
      frameRate: frame_rate,
      duration,
      hasAudio: is_audio,
      source: "cloudinary",
      providerStorage: {
        provider: "cloudinary",
        assetId: asset_id || public_id,
        publicId: public_id,
        churchId,
        permanent: true,
        bytes,
      },
      folderId: uploadTargetFolderId,
      ...(canvaImportKey ? { canvaImportKey } : {}),
      ...(canvaSource ? { canvaSource } : {}),
    };

    dispatch(addItemToMediaList(newMedia));
    return newMedia;
  };

  const createCanvaDeckItemFromMedia = useCallback(
    async (
      pages: MediaType[],
      designTitle: string,
      options: { navigateToItem?: boolean; idempotencyKey?: string } = {},
    ) => {
      const key = options.idempotencyKey;
      const create = async (): Promise<PresentationViewAction> => {
      if (!activeScopeRef.current.active || activeScopeRef.current.db !== db || activeScopeRef.current.churchId !== churchId) {
        throw new Error("Media changed while Canva import was running. Reopen Media to create the custom item.");
      }
      if (!db) throw new Error("The custom item could not be saved because Media is unavailable.");
      if (pages.length === 0) throw new Error("No imported media is available for the custom item.");
      // Prefer live list entries so refreshed Canva backgrounds are current.
      const latestMedia = getCurrentMediaList();
      const resolvedPages = pages.map(
        (page) => latestMedia.find((mediaItem) => mediaItem.id === page.id) ?? page,
      );
      try {
        const newItem = await createNewFreeForm({
          ...(options.idempotencyKey ? { id: options.idempotencyKey } : {}),
          name: designTitle || "Canva presentation",
          text: "",
          list: libraryItems,
          db,
          background: resolvedPages[0].background,
          mediaInfo: resolvedPages[0],
          brightness: defaultFreeFormBackgroundBrightness,
          overflow: defaultFreeFormFontMode,
          emptyBodyText: true,
          slideDefs: resolvedPages.map((page, index) => ({
            name: `Page ${index + 1}`,
            background: page.background,
            mediaInfo: page,
          })),
        });
        if (!activeScopeRef.current.active || activeScopeRef.current.db !== db || activeScopeRef.current.churchId !== churchId) {
          throw new Error("Media changed while Canva import was running. Reopen Media to create the custom item.");
        }
        const listItem = {
          name: newItem.name,
          type: newItem.type,
          background: newItem.background,
          _id: newItem._id,
          listId: "",
        };
        dispatch(ensureCanvaItemInItemList(listItem));
        const outlineItem = store.getState().undoable.present.itemList.list.find(
          (entry) => entry._id === newItem._id,
        );
        if (!outlineItem) throw new Error("Could not confirm the custom item was added to the outline.");
        const session = store.getState().allDocs.session;
        const contentOwner = getActiveContentDatabaseOwner();
        const viewAction: PresentationViewAction = {
          to: controllerBasePath,
          onClick: (event) => {
            if (store.getState().allDocs.session !== session || getActiveContentDatabaseOwner() !== contentOwner) { event.preventDefault(); return; }
            event.preventDefault();
            // Finish the previous controller's session teardown before selecting.
            // The transfer action can outlive the Media route that created it.
            flushSync(() => navigate(controllerBasePath));
            void dispatch(selectControllerItem(outlineItem, db));
          },
        };
        if (options.navigateToItem !== false) {
          dispatch(setActiveItem({ ...newItem, listId: outlineItem.listId }));
          navigate(controllerBasePath);
          showToast(
            `Custom item "${truncatedMediaToastLabel({ name: newItem.name })}" created with ${resolvedPages.length} slides.`,
            "success",
          );
        }
        return viewAction;
      } catch (error) {
        showToast(
          "Canva media was imported, but the custom item could not be created. Try Create custom item from Media.",
          "error",
        );
        throw error;
      }
      };

      return runCanvaCustomItemCreationOnce(canvaItemCreationsRef.current, key, create);
    },
    [
      libraryItems,
      churchId,
      controllerBasePath,
      db,
      defaultFreeFormBackgroundBrightness,
      defaultFreeFormFontMode,
      dispatch,
      getCurrentMediaList,
      navigate,
      store,
      showToast,
    ],
  );

  const addMuxVideo = ({
    playbackId,
    assetId,
    durationSeconds,
    playbackUrl,
    thumbnailUrl,
    name,
    canvaImportKey,
    canvaSource,
  }: MuxUploadResult) => {
    if (isGuestSession) {
      notifyMediaAction(
        "Guest mode uses sample media only. Sign in to upload videos.",
        "error",
      );
      return;
    }
    if (
      canvaImportKey &&
      getCurrentMediaList().some((mediaItem) => mediaItem.canvaImportKey === canvaImportKey)
    ) {
      notifyMediaAction("That Canva video is already in Media.", "error");
      return;
    }
    const currentTime = new Date().toISOString();

    const newMedia: MediaType = {
      path: "",
      createdAt: currentTime,
      updatedAt: currentTime,
      format: "m3u8",
      height: 1920,
      width: 1080,
      publicId: playbackId,
      name: normalizeMediaLibraryStoredName(name),
      type: "video",
      id: generateRandomId(),
      background: playbackUrl,
      thumbnail: thumbnailUrl,
      placeholderImage: thumbnailUrl,
      source: "mux",
      muxPlaybackId: playbackId,
      muxAssetId: assetId,
      providerStorage: {
        provider: "mux",
        assetId,
        churchId,
        permanent: true,
        durationSeconds,
      },
      folderId: uploadTargetFolderId,
      ...(canvaImportKey ? { canvaImportKey } : {}),
      ...(canvaSource ? { canvaSource } : {}),
    };

    dispatch(addItemToMediaList(newMedia));
    return newMedia;
  };

  const persistCanvaMedia = async (mediaItem: MediaType | undefined) => {
    if (!mediaItem) throw new Error("The Canva media could not be added to Media.");
    if (!db) {
      dispatch(removeItemFromMediaList(mediaItem.id));
      throw new Error("Media storage is unavailable. The Canva media was not saved.");
    }
    const listAtStart = getCurrentMediaList();
    const foldersAtStart = store.getState().media.folders;
    const result = await flushMediaLibraryDocToPouch(db, listAtStart, foldersAtStart, () =>
      isActiveMediaScope()
        ? { list: getCurrentMediaList(), folders: store.getState().media.folders }
        : { list: listAtStart, folders: foldersAtStart },
    );
    if (!result.ok) {
      try {
        const persisted = await loadMediaLibrary(db);
        const persistedList = persisted.list;
        const persistedItem = persistedList.find((item) => item.id === mediaItem.id);
        if (isActiveMediaScope()) {
          dispatch(setMediaListAndFolders({
            list: [...persistedList],
            folders: [...persisted.folders],
          }));
        }
        if (persistedItem) return persistedItem;
      } catch {
        // Keep the optimistic row and provider asset until persistence can be checked again.
        throw new Error("The Canva media save could not be confirmed. The asset was kept for reconciliation.");
      }
      throw new Error("Could not save the Canva media to Media.");
    }
    return mediaItem;
  };

  const addCanvaImage = async (info: mediaInfoType) => {
    if (!isActiveMediaScope()) throw new Error("Media changed while Canva import was running.");
    return persistCanvaMedia(addNewBackground(info));
  };
  const addCanvaVideo = async (info: MuxUploadResult) => {
    if (!isActiveMediaScope()) throw new Error("Media changed while Canva import was running.");
    return persistCanvaMedia(addMuxVideo(info));
  };

  const refreshCanvaImage = useCallback(
    async (info: mediaInfoType, mediaId: string) => {
      if (!activeScopeRef.current.active || activeScopeRef.current.db !== db || activeScopeRef.current.churchId !== churchId) {
        throw new Error("Media changed while Canva import was running.");
      }
      const current = getCurrentMediaList().find(
        (mediaItem) => mediaItem.id === mediaId,
      );
      if (!current) throw new Error("The Canva refresh target is no longer in Media. Refresh Media and try again.");
      const source = info.canvaSource;
      if (!hasValidCanvaRefreshMetadata(source, info.canvaImportKey, "png") || !info.public_id || !info.secure_url) {
        throw new Error("Canva returned incomplete image metadata. The existing Media version was kept.");
      }
      const thumbnail =
        cloud?.image(info.public_id).resize(fill().width(250)).toURL() ||
        info.thumbnail_url ||
        info.secure_url;
      const nextMedia: MediaType = {
        ...current,
        updatedAt: new Date().toISOString(),
        format: info.format || current.format,
        height: info.height ?? current.height,
        width: info.width ?? current.width,
        publicId: info.public_id || current.publicId,
        type: "image",
        background: info.secure_url || current.background,
        thumbnail: thumbnail || current.thumbnail,
        placeholderImage: "",
        source: "cloudinary",
        providerStorage: {
          provider: "cloudinary",
          assetId: info.asset_id || info.public_id,
          publicId: info.public_id,
          churchId,
          permanent: true,
          bytes: info.bytes,
        },
        canvaImportKey: info.canvaImportKey,
        canvaSource: info.canvaSource,
      };
      await commitCanvaReplacement(current, nextMedia);
      return true;
    },
    [churchId, cloud, commitCanvaReplacement, db, getCurrentMediaList],
  );

  const refreshCanvaVideo = useCallback(
    async (info: MuxUploadResult, mediaId: string) => {
      if (!activeScopeRef.current.active || activeScopeRef.current.db !== db || activeScopeRef.current.churchId !== churchId) {
        throw new Error("Media changed while Canva import was running.");
      }
      const current = getCurrentMediaList().find(
        (mediaItem) => mediaItem.id === mediaId,
      );
      if (!current) throw new Error("The Canva refresh target is no longer in Media. Refresh Media and try again.");
      const source = info.canvaSource;
      if (!hasValidCanvaRefreshMetadata(source, info.canvaImportKey, "mp4") || !info.assetId || !info.playbackId || !info.playbackUrl) {
        throw new Error("Canva returned incomplete video metadata. The existing Media version was kept.");
      }
      const nextMedia: MediaType = {
        ...current,
        updatedAt: new Date().toISOString(),
        format: "m3u8",
        height: current.height || 1920,
        width: current.width || 1080,
        publicId: info.playbackId,
        type: "video",
        background: info.playbackUrl,
        thumbnail: info.thumbnailUrl,
        placeholderImage: info.thumbnailUrl,
        source: "mux",
        muxPlaybackId: info.playbackId,
        muxAssetId: info.assetId,
        providerStorage: {
          provider: "mux",
          assetId: info.assetId,
          churchId,
          permanent: true,
          durationSeconds: info.durationSeconds,
        },
        canvaImportKey: info.canvaImportKey,
        canvaSource: info.canvaSource,
      };
      await commitCanvaReplacement(current, nextMedia);
      return true;
    },
    [churchId, commitCanvaReplacement, db, getCurrentMediaList],
  );

  const requestMediaUpload = useCallback(() => {
    mediaUploadInputRef.current?.openModal();
  }, []);

  const handleProviderRetry = async () => {
    setProviderRetryBusy(true);
    try {
      const failed = await deleteFromProviders(providerRetryRows);
      if (failed.length === 0) {
        setShowProviderRetryModal(false);
        setProviderRetryRows([]);
      } else {
        setProviderRetryRows(failed);
      }
    } finally {
      setProviderRetryBusy(false);
    }
  };

  const handleDismissProviderRetry = () => {
    if (providerRetryBusy) return;
    setShowProviderRetryModal(false);
    setProviderRetryRows([]);
  };

  const handleRenameMediaSave = useCallback(
    (name: string) => {
      dispatch(
        updateMediaItemFields({
          id: selectedMedia.id,
          patch: {
            name,
            updatedAt: new Date().toISOString(),
          },
        }),
      );
    },
    [dispatch, selectedMedia.id],
  );

  const handleActionBarMediaRenameOpenChange = useCallback(
    (open: boolean) => {
      if (open) {
        ignoreRenameAutoCloseUntilRef.current = Date.now() + 750;
        setMoveToNewFolderPopoverOpen(false);
        setRenamePopoverOpen(true);
        return;
      }
      handleRenamePopoverOpenChange(false);
    },
    [
      setRenamePopoverOpen,
      setMoveToNewFolderPopoverOpen,
      handleRenamePopoverOpenChange,
    ],
  );

  const handleActionBarMoveToNewFolderOpenChange = useCallback(
    (open: boolean) => {
      if (open) {
        ignoreRenameAutoCloseUntilRef.current = Date.now() + 750;
        setRenamePopoverOpen(false);
        setMoveSelectKey((k) => k + 1);
        setMoveToNewFolderPopoverOpen(true);
        return;
      }
      handleMoveToNewFolderPopoverOpenChange(false);
    },
    [
      setRenamePopoverOpen,
      setMoveSelectKey,
      setMoveToNewFolderPopoverOpen,
      handleMoveToNewFolderPopoverOpenChange,
    ],
  );

  return {
    dispatch,
    isPanelVariant,
    isGuestSession,
    isMediaExpanded,
    setSearchTerm,
    mediaUploadInputRef,
    requestMediaUpload,
    addNewBackground,
    addCanvaImage,
    addCanvaVideo,
    createCanvaDeckItemFromMedia,
    addMuxVideo,
    refreshCanvaImage,
    refreshCanvaVideo,
    cleanupCanvaAsset,
    isMediaLoading,
    isMediaWaitingForSync,
    hasMediaLoadError,
    isMediaReadOnly,
    searchTerm,
    showAll,
    handleShowAllChange,
    actionBarDetails,
    newFolderOpen,
    setNewFolderOpen,
    folders,
    list,
    getCurrentMediaList,
    parentForNewFolder,
    applyFoldersAndList,
    folderRenameOpen,
    setFolderRenameOpen,
    selectedRealFolder,
    setFolderDeleteOpen,
    handleRequestFolderDelete,
    handleActionBarMediaRenameOpenChange,
    handleRenameMediaSave,
    closeMediaRenamePopover: () => setRenamePopoverOpen(false),
    mediaRenameOpen,
    selectedMediaIds,
    selectedMedia,
    mediaBarActions,
    slideBackgroundFeedbackId,
    moveSelectOptions,
    handleMoveTo,
    moveSelectKey,
    selectedLibraryFilter,
    uploadTargetFolderId,
    navigateToFolder,
    handleDeleteFolderSubtree,
    handleDeleteFolderKeepContents,
    folderDeleteOpen,
    filteredList,
    showNamesInPanelGrid,
    childFolders,
    canGoUp,
    handleGoUp,
    handleMediaClick,
    enterMediaMultiSelectMode,
    mediaMultiSelectMode,
    moveToNewFolderOpen,
    handleActionBarMoveToNewFolderOpenChange,
    closeMoveToNewFolderPopover: () => setMoveToNewFolderPopoverOpen(false),
    clearSelection,
    setMoveSelectKey,
    showDeleteModal,
    handleCancelDelete,
    handleConfirmDelete,
    isDeletingMultiple,
    mediaToDelete,
    showProviderRetryModal,
    providerRetryRows,
    providerRetryBusy,
    handleProviderRetry,
    handleDismissProviderRetry,
    isFullscreen,
    setIsFullscreen,
    routeKey,
    pageMode,
    previewMedia,
    showName,
    setShowName,
    typeFilter,
    setTypeFilter,
    originFilter,
    setOriginFilter,
    showOtherDeviceLocalMedia,
    setShowOtherDeviceLocalMedia,
    showOtherDeviceLocalMediaToggle,
    setPreviewMedia,
    setMediaToDelete,
    setShowDeleteModal,
    openSingleDeleteModal,
    openMultiDeleteModal,
    mediaItemsPerRow,
    mediaListRef,
    mediaGridRef,
    canDragMediaToSlides,
    orderedSelectedMediaIds,
  };
}
