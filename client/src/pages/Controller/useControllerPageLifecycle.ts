import { useCallback, useContext, useEffect, useRef, useSyncExternalStore } from "react";
import { songV2DocumentsChanged } from "../../store/store";
import { useLayoutEffect } from "react";
import { useStore } from "react-redux";
import { useDispatch, useSelector } from "../../hooks";
import _ from "lodash";
import {
  DBItemListDetails,
  DBOverlay,
  DBOverlayTemplates,
  OverlayInfo,
  getControllerMediaRouteFoldersDocId,
  MediaFolder,
  MediaType,
  TemplatesByType,
} from "../../types";
import {
  initiateItemList,
  forceUpdate as forceItemListUpdate,
  setItemListLoadError,
  setIsInitialized as setItemListIsInitialized,
  setItemListIsLoading,
  updateItemListFromRemote,
  setItemListIsRetrying,
} from "../../store/itemListSlice";
import {
  initiateOverlayList,
  mergeOverlayHistoryFromDb,
  updateOverlayListFromRemote,
  updateOverlaysByIdFromRemote,
  removeOverlayFromListFromRemote,
} from "../../store/overlaysSlice";
import { formatItemList } from "../../utils/formatItemList";
import { outlineItemsEqual } from "../../utils/outlineSync";
import { setMediaCacheMap } from "../../store/mediaCacheMapSlice";
import { GlobalInfoContext } from "../../context/globalInfo";
import {
  getAllOverlayHistory,
  getOverlaysByIds,
} from "../../utils/dbUtils";
import {
  mergeRemoteOverlayListWithLocalBuffer,
  shouldKeepLocalListRowForRemoteOverlay,
  syncSelectedOverlayFromRemote,
  type OverlaySyncRootSlice,
} from "../../utils/overlayRemoteSync";
import { normalizeOverlayForSync } from "../../utils/overlayUtils";
import { getMediaUrlsFromMediaDoc } from "../../utils/mediaCacheUtils";
import {
  initiateMediaRouteFolders,
  updateControllerMediaRouteFoldersFromRemote,
  setIsInitialized as setPreferencesIsInitialized,
} from "../../store/preferencesSlice";
import {
  initiateTemplates,
  setIsInitialized as setOverlayTemplatesIsInitialized,
} from "../../store/overlayTemplatesSlice";
import {
  initiateMediaList,
  initiateMediaFromDoc,
  removeMediaItemFromRemote,
  updateMediaFoldersFromRemote,
  upsertMediaItemFromRemote,
  isMediaLoadSettled,
  setLoadStatus as setMediaLoadStatus,
} from "../../store/mediaSlice";
import {
  loadMediaLibrary as readMediaLibrary,
  normalizeMediaDoc,
  parseMediaReplicationDoc,
  requireMediaLibraryV2,
  type MediaReplicationChange,
} from "../../utils/mediaDocUtils";
import { setIsInitialized as setOverlaysIsInitialized } from "../../store/overlaysSlice";
import { forceUpdate as forceOverlaysUpdate } from "../../store/overlaysSlice";
import { selectOverlay as selectControllerOverlay } from "../../store/overlaySlice";
import { setIsInitialized as setItemListsIsInitialized } from "../../store/itemListsSlice";
import { initiateServices } from "../../store/serviceTimesSlice";
import { ServiceTime } from "../../types";
import { onValue, ref } from "firebase/database";
import { getChurchDataPath } from "../../utils/firebasePaths";
import { useGlobalBroadcast } from "../../hooks/useGlobalBroadcast";
import { useSyncOnReconnect } from "../../hooks";
import { CONTROLLER_PAGE_READY, RootState } from "../../store/store";
import {
  setServicePlanningOutlinePlanBinding,
} from "../../store/servicePlanningImportSlice";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { useToast } from "../../context/toastContext";
import {
  useActiveControllerId,
  useActiveControllerProfile,
} from "../../context/activeController";
import { ActionCreators } from "redux-undo";
import { loadControllerMediaRouteFolders } from "../../utils/controllerMediaRouteFolders";
import { startPreferencesProjection } from "../../store/preferencesProjection";
import { getPendingPreferenceMutations } from "../../utils/preferenceMutationQueue";
import { subscribeToContentDocumentChanges } from "../../store/itemCacheSync";
import { beginOutlineContentLifecycle, getOutlineDatabaseKey, getOutlineOwnerKey, setOutlineContentDatabase } from "../../store/outlineContent";
import type { ItemContentOwner } from "../../types";
import { isPouchNotFoundError } from "../../utils/songPersistence";
import { getActiveContentDatabaseOwner, getContentDatabaseForOwner } from "../../store/deferredItemMutations";
import {
  getContentDatabaseSessionToken,
  hasVerifiedInitialContentReplication,
  subscribeToContentActivity,
} from "../../utils/contentReplicationActivity";

type PendingMediaReplicationChange = {
  revision: number;
  change: MediaReplicationChange;
};

const MAX_MEDIA_SNAPSHOT_REREADS = 2;

const documentIdsFromInvalidation = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  return value.flatMap((doc) =>
    doc && typeof doc === "object" && "_id" in doc && typeof doc._id === "string"
      ? [doc._id]
      : [],
  );
};

const mergePendingMediaReplicationChanges = (
  snapshot: { list: MediaType[]; folders: MediaFolder[] },
  changes: Map<string, PendingMediaReplicationChange>,
) => {
  let list = [...snapshot.list];
  let folders = snapshot.folders;
  const orderedChanges = [...changes.values()].sort((left, right) => left.revision - right.revision);

  for (const { change } of orderedChanges) {
    if (change.kind === "folders") {
      folders = change.folders;
    } else if (change.kind === "item-delete") {
      list = list.filter((item) => item.id !== change.id);
    } else {
      const index = list.findIndex((item) => item.id === change.item.id);
      if (index < 0) list.push(change.item as MediaType);
      else list[index] = change.item as MediaType;
    }
  }

  return normalizeMediaDoc({ list, folders });
};

/**
 * Shared DB sync, preferences, overlays, media cache, and teardown for controller-like pages.
 * Remote timer sync from Firebase is handled globally by TimerManager in App (not here).
 */
export const useControllerPageLifecycle = () => {
  const dispatch = useDispatch();
  const store = useStore();
  const activeControllerId = useActiveControllerId();
  const activeControllerProfile = useActiveControllerProfile();
  const { showToast } = useToast();
  const { db, cloud, updater, setIsMobile, setIsPhone, pullFromRemote, bootstrapReady = true } =
    useContext(ControllerInfoContext) || {};
  const contentDatabaseSessionToken = useSyncExternalStore(
    subscribeToContentActivity,
    () => db ? getContentDatabaseSessionToken(db.name) : null,
    () => null,
  );
  const cloudRef = useRef(cloud);
  cloudRef.current = cloud;
  const hasCloud = Boolean(cloud);
  const {
    access,
    refreshPresentationListeners,
    churchId,
    firebaseDb,
    loginState,
  } = useContext(GlobalInfoContext) || {};
  const accessRef = useRef(access);
  accessRef.current = access;
  const selectedListId = useSelector(
    (state) => state.undoable.present.itemLists.selectedList?._id,
  );
  const outlineScope = useSelector(
    (state) => state.undoable.present.itemLists.scope,
  );
  const outlineLoadAttempt = useSelector((state) => state.undoable.present.itemList.loadAttempt);
  const outlineEventsRef = useRef(new Set<string>());
  const outlineLoadGeneration = useSelector((state) => state.undoable.present.itemList.outlineLoadGeneration);
  useLayoutEffect(() => {
    dispatch(setOutlineContentDatabase(db ? getOutlineDatabaseKey(db) : ""));
  }, [db, dispatch]);
  const lifecycleOwnerKey = getOutlineOwnerKey(db ? getOutlineDatabaseKey(db) : "", selectedListId);
  useLayoutEffect(
    () => beginOutlineContentLifecycle(lifecycleOwnerKey),
    [lifecycleOwnerKey],
  );
  const databaseRef = useRef(db);
  databaseRef.current = db;
  const preferencesInvalidationRef = useRef<((ids: readonly string[]) => void) | null>(null);
  const overlayInvalidationRef = useRef<((ids: readonly string[]) => void) | null>(null);
  const handlePreferencesBroadcast = useCallback((event: CustomEventInit) => {
    preferencesInvalidationRef.current?.(documentIdsFromInvalidation(event.detail));
  }, []);
  const handleOverlayBroadcast = useCallback((event: CustomEventInit) => {
    overlayInvalidationRef.current?.(documentIdsFromInvalidation(event.detail));
  }, []);
  const selectedOutlineIdentityRef = useRef({
    listId: selectedListId,
    controllerId: activeControllerId,
    scope: outlineScope,
    database: db,
    churchId: churchId ?? "",
    generation: 0,
  });
  if (
    selectedOutlineIdentityRef.current.listId !== selectedListId ||
    selectedOutlineIdentityRef.current.controllerId !== activeControllerId ||
    selectedOutlineIdentityRef.current.scope !== outlineScope ||
    selectedOutlineIdentityRef.current.database !== db ||
    selectedOutlineIdentityRef.current.churchId !== (churchId ?? "")
  ) {
    selectedOutlineIdentityRef.current = {
      listId: selectedListId,
      controllerId: activeControllerId,
      scope: outlineScope,
      database: db,
      churchId: churchId ?? "",
      generation: selectedOutlineIdentityRef.current.generation + 1,
    };
  }
  const lastLoadedOutlineContextRef = useRef<{
    db: typeof db;
    controllerId: string;
    scope: string;
    outlineId: string;
  } | null>(null);
  const serviceListSyncGenerationRef = useRef(0);
  const allControllerSlicesInitialized = useSelector((state: RootState) =>
    Boolean(
      state.allDocs.isInitialized &&
      state.undoable.present.preferences.isInitialized &&
      state.undoable.present.itemList.isInitialized &&
      state.undoable.present.itemLists.isInitialized &&
      isMediaLoadSettled(state.media) &&
      (activeControllerProfile.type === "aux-presentation" ||
        state.undoable.present.overlays.isInitialized) &&
      (activeControllerProfile.type === "aux-presentation" ||
        (state.undoable.present.overlayTemplates as { isInitialized: boolean })
          .isInitialized),
    ),
  );

  const hasDispatchedControllerPageReady = useRef(false);
  const mediaReplicationRevisionRef = useRef(0);
  const mediaReplicationIdentityRef = useRef({ db, token: contentDatabaseSessionToken });
  const mediaReplicationFingerprintsRef = useRef(new Map<string, string>());
  const pendingMediaReplicationChangesRef = useRef(
    new Map<string, PendingMediaReplicationChange>(),
  );
  if (
    mediaReplicationIdentityRef.current.db !== db ||
    mediaReplicationIdentityRef.current.token !== contentDatabaseSessionToken
  ) {
    mediaReplicationIdentityRef.current = { db, token: contentDatabaseSessionToken };
    mediaReplicationRevisionRef.current = 0;
    mediaReplicationFingerprintsRef.current.clear();
    pendingMediaReplicationChangesRef.current.clear();
  }
  const mediaInitializationIdentityRef = useRef({
    db,
    churchId: churchId ?? "",
    controllerId: activeControllerId,
    contentDatabaseSessionToken,
    bootstrapReady,
  });
  mediaInitializationIdentityRef.current = {
    db,
    churchId: churchId ?? "",
    controllerId: activeControllerId,
    contentDatabaseSessionToken,
    bootstrapReady,
  };

  // A profile change is a new editing session even when React keeps this hook
  // mounted. Re-arm readiness without reloading already hydrated slices; the
  // readiness effect below will dispatch page-ready on the next render.
  useEffect(() => {
    hasDispatchedControllerPageReady.current = false;
    dispatch({ type: "RESET_INITIALIZATION" });
    dispatch(ActionCreators.clearHistory());
  }, [activeControllerId, dispatch]);

  const teardownRefs = useRef({
    refreshPresentationListeners,
    setIsMobile,
    setIsPhone,
  });

  useEffect(() => {
    teardownRefs.current = {
      refreshPresentationListeners,
      setIsMobile,
      setIsPhone,
    };
  }, [refreshPresentationListeners, setIsMobile, setIsPhone]);

  const updateOutlineFromExternal = useCallback(
    async (event: CustomEventInit) => {
      try {
        if (databaseRef.current !== db || (store.getState() as RootState).undoable.present.itemLists.contentDatabaseKey !== (db ? getOutlineDatabaseKey(db) : "")) return;
        const updates = event.detail;
        if (!Array.isArray(updates)) return;
        const songs = new Map<string, boolean>();
        let refetchOverlayHistory = false;
        for (const _update of updates) {
          if (typeof _update._id === "string" && _update._id.startsWith("song-v2:")) {
            const match = /^song-v2:(root|arrangement|slide):([^:]+)/.exec(_update._id);
            if (match) {
              const songId = decodeURIComponent(match[2]);
              songs.set(songId, (songs.get(songId) ?? false) || match[1] !== "slide");
            }
            continue;
          }
          if (_update.docType === "song-v2-root" && _update.type === "song") {
            songs.set(_update._id, true);
            continue;
          }
          const currentState = store.getState() as RootState;
          const currentSelectedList =
            currentState.undoable.present.itemLists.selectedList;
          if (currentSelectedList?._id && _update._id === currentSelectedList._id) {
            const dbAtRead = databaseRef.current;
            if (!dbAtRead) continue;
            const databaseSessionToken = getContentDatabaseSessionToken(dbAtRead.name);
            const selectionIdentity = selectedOutlineIdentityRef.current;
            const requestedEventKey = _update._rev ? `${selectionIdentity.generation}:${_update._id}:${_update._rev}` : undefined;
            const events = outlineEventsRef.current;
            if (requestedEventKey && events.has(requestedEventKey)) continue;
            let eventKey: string | undefined;
            const clearPendingEvent = () => {
              if (eventKey) events.delete(eventKey);
            };
            const outlineGeneration = currentState.undoable.present.itemList.outlineLoadGeneration;
            const syncGeneration = ++serviceListSyncGenerationRef.current;
            const isCurrentUpdate = () => {
              const current = (store.getState() as RootState).undoable.present;
              return databaseRef.current === dbAtRead &&
                getContentDatabaseSessionToken(dbAtRead.name) === databaseSessionToken &&
                selectedOutlineIdentityRef.current.generation === selectionIdentity.generation &&
                serviceListSyncGenerationRef.current === syncGeneration &&
                current.itemLists.selectedList?._id === _update._id &&
                current.itemList.outlineLoadGeneration === outlineGeneration;
            };
            let update: DBItemListDetails;
            try {
              const head = await dbAtRead.get(_update._id) as DBItemListDetails;
              if (!isCurrentUpdate()) {
                clearPendingEvent();
                continue;
              }
              if (!head) throw new Error("The selected outline document was not returned by the database");
              update = head;
              eventKey = head._rev
                ? `${selectionIdentity.generation}:${_update._id}:${head._rev}`
                : requestedEventKey;
              if (eventKey && events.has(eventKey)) continue;
              if (eventKey) events.add(eventKey);
              if (events.size > 200) events.delete(events.values().next().value!);
            } catch (error) {
              if (eventKey) events.delete(eventKey);
              if (isCurrentUpdate()) {
                if (isPouchNotFoundError(error)) {
                  const latest = (store.getState() as RootState).undoable.present;
                  const latestItems = latest.itemList;
                  const hasLocalDraft = latestItems.hasPendingUpdate ||
                    Boolean(latestItems.remoteConflicts?.[_update._id]);
                  if (!hasLocalDraft && latestItems.loadedOutlineId === _update._id) {
                    dispatch(updateItemListFromRemote({ outlineId: _update._id, items: [] }));
                  }
                  const latestOverlays = (store.getState() as RootState).undoable.present.overlays;
                  if (!latestOverlays.hasPendingUpdate) {
                    dispatch(updateOverlayListFromRemote([]));
                  }
                  dispatch(setServicePlanningOutlinePlanBinding(null));
                  dispatch(setItemListLoadError(hasLocalDraft
                    ? "This saved outline was deleted. Your unsaved changes are still shown on this device; select another outline to recover them."
                    : "This saved outline was deleted. Select or create another outline."));
                  dispatch(setItemListIsLoading(false));
                } else {
                  dispatch(setItemListLoadError("Could not check this outline for updates. Check the connection and try again."));
                }
              }
              if (isPouchNotFoundError(error)) continue;
              throw error;
            }
            if (!isCurrentUpdate()) {
              clearPendingEvent();
              continue;
            }
            dispatch(
              setServicePlanningOutlinePlanBinding(
                update.servicePlanBinding ?? null,
              ),
            );
            if (cloud) {
              const remoteItems = formatItemList(update.items || [], cloud);
              const itemListState = (store.getState() as RootState).undoable.present.itemList;
              const priorConflict = itemListState.remoteConflicts?.[update._id];
              const wasBlockingConflict = Boolean(priorConflict && !priorConflict.resolutionChoice);
              if (
                itemListState.isInitialized && itemListState.loadedOutlineId === update._id &&
                !outlineItemsEqual(itemListState.syncBaseline, remoteItems)
              ) {
                dispatch(updateItemListFromRemote({
                  outlineId: update._id,
                  items: remoteItems,
                }));
                if (itemListState.isLoading) {
                  dispatch(setItemListIsLoading(false));
                }
                const latest = (store.getState() as RootState).undoable.present;
                const latestItemList = latest.itemList;
                const nextConflict = latestItemList.remoteConflicts?.[update._id];
                if (
                  wasBlockingConflict && isCurrentUpdate() &&
                  databaseRef.current === dbAtRead &&
                  selectedOutlineIdentityRef.current.generation === selectionIdentity.generation &&
                  latest.itemLists.selectedList?._id === update._id &&
                  latestItemList.outlineOwnerKey === itemListState.outlineOwnerKey &&
                  latestItemList.loadedOutlineId === update._id &&
                  latestItemList.hasPendingUpdate &&
                  !(nextConflict && !nextConflict.resolutionChoice)
                ) {
                  // Reconciliation already chose the safe compatible merge.
                  // Wake the existing save listener for the retained draft;
                  // never persist a still-blocked candidate here.
                  dispatch(forceItemListUpdate());
                }
              }
            }

            const remoteOverlayIds = update.overlays || [];
            const currentOverlayState = currentState.undoable.present.overlays;
            const overlayIdsAtRead = currentOverlayState.list.map((o) => o.id);
            if (
              !currentOverlayState.hasPendingUpdate &&
              (!currentOverlayState.isInitialized ||
                !_.isEqual(overlayIdsAtRead, remoteOverlayIds))
            ) {
              if (!currentOverlayState.isInitialized) {
                refetchOverlayHistory = true;
              }
              const dbAtRead = databaseRef.current;
              if (!dbAtRead) {
                clearPendingEvent();
                continue;
              }
              const overlaysAtRead = currentOverlayState.list;
              const formattedOverlays = await getOverlaysByIds(
                dbAtRead,
                remoteOverlayIds,
              );
              const latestState = store.getState() as RootState;
              const latestOverlays = latestState.undoable.present.overlays;
              const latestSelectionIdentity = selectedOutlineIdentityRef.current;
              if (
                !isCurrentUpdate() ||
                databaseRef.current !== dbAtRead ||
                latestSelectionIdentity.generation !== selectionIdentity.generation ||
                latestState.undoable.present.itemLists.selectedList?._id !== update._id ||
                latestState.undoable.present.itemList.outlineLoadGeneration !== outlineGeneration ||
                syncGeneration !== serviceListSyncGenerationRef.current ||
                latestOverlays.hasPendingUpdate ||
                !_.isEqual(
                  latestOverlays.list.map((o) => o.id),
                  overlayIdsAtRead,
                )
              ) {
                clearPendingEvent();
                continue;
              }

              const overlaysAtReadById = new Map(
                overlaysAtRead.map((overlay) => [overlay.id, overlay]),
              );
              const latestOverlaysById = new Map(
                latestOverlays.list.map((overlay) => [overlay.id, overlay]),
              );
              const changedWhileReading = new Set(
                latestOverlays.list
                  .filter((overlay) => {
                    const previous = overlaysAtReadById.get(overlay.id);
                    return previous && !_.isEqual(previous, overlay);
                  })
                  .map((overlay) => overlay.id),
              );
              const freshList = formattedOverlays.map((overlay) =>
                changedWhileReading.has(overlay.id)
                  ? latestOverlaysById.get(overlay.id) || overlay
                  : overlay,
              );
              const mergedList = mergeRemoteOverlayListWithLocalBuffer(
                freshList,
                store.getState as () => OverlaySyncRootSlice,
              );
              if (!latestOverlays.isInitialized) {
                dispatch(initiateOverlayList(mergedList));
              } else {
                dispatch(updateOverlayListFromRemote(mergedList));
              }
              const selectedOverlayId = (store.getState() as OverlaySyncRootSlice)
                .undoable.present.overlay.selectedOverlay?.id;
              if (selectedOverlayId) {
                const match = freshList.find((o) => o.id === selectedOverlayId);
                if (match) {
                  syncSelectedOverlayFromRemote(
                    dispatch,
                    store.getState as () => OverlaySyncRootSlice,
                    match,
                  );
                }
              }
            }
          }
          if (_update.docType === "overlay-history") {
            refetchOverlayHistory = true;
          }
        }
        if (songs.size) {
          const databaseAtChange = db;
          const ownerAtChange = getActiveContentDatabaseOwner();
          if (databaseAtChange && (!ownerAtChange || getContentDatabaseForOwner(ownerAtChange) === databaseAtChange)) {
            const sessionToken = getContentDatabaseSessionToken(databaseAtChange.name);
            dispatch(songV2DocumentsChanged([...songs].map(([songId, libraryChanged]) => ({
              songId,
              libraryChanged,
              database: databaseAtChange,
              owner: ownerAtChange as ItemContentOwner | null,
              sessionToken,
            }))));
          }
        }
        const dbForHistory = databaseRef.current;
        if (refetchOverlayHistory && dbForHistory) {
          const overlayHistory = await getAllOverlayHistory(dbForHistory);
          if (databaseRef.current === dbForHistory) {
            dispatch(mergeOverlayHistoryFromDb(overlayHistory));
        }
        }
      } catch (e) {
        console.error(e);
      }
    },
    [dispatch, cloud, db, store],
  );

  const updateMediaFromExternal = useCallback(
    (event: CustomEventInit) => {
      const updates = event.detail;
      if (!Array.isArray(updates)) return;
      for (const update of updates as Record<string, unknown>[]) {
        if (typeof update?._id === "string") {
          const fingerprint = JSON.stringify(
            Object.fromEntries(
              Object.entries(update).filter(([key]) => key !== "_rev"),
            ),
          );
          if (mediaReplicationFingerprintsRef.current.get(update._id) === fingerprint) {
            continue;
          }
          mediaReplicationFingerprintsRef.current.set(update._id, fingerprint);
          if (mediaReplicationFingerprintsRef.current.size > 500) {
            const oldestId = mediaReplicationFingerprintsRef.current.keys().next().value;
            if (oldestId) mediaReplicationFingerprintsRef.current.delete(oldestId);
          }
        }
        const change = parseMediaReplicationDoc(update);
        if (!change) continue;
        const revision = ++mediaReplicationRevisionRef.current;
        const mediaState = (store.getState() as RootState).media;
        if (!mediaState.isInitialized && mediaState.loadStatus === "loading") {
          const changeKey = change.kind === "folders"
            ? "folders"
            : `item:${change.kind === "item-delete" ? change.id : change.item.id}`;
          pendingMediaReplicationChangesRef.current.set(changeKey, { revision, change });
        }
        if (change.kind === "folders") {
          dispatch(updateMediaFoldersFromRemote(change.folders));
        } else if (change.kind === "item-delete") {
          dispatch(removeMediaItemFromRemote(change.id));
        } else {
          dispatch(upsertMediaItemFromRemote(change.item));
        }
      }
    },
    [dispatch, store],
  );

  useGlobalBroadcast(updateOutlineFromExternal);
  useGlobalBroadcast(updateMediaFromExternal);
  useGlobalBroadcast(handlePreferencesBroadcast);
  useGlobalBroadcast(handleOverlayBroadcast);

  useEffect(() => {
    if (!db) return;
    let active = true;
    let reading = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const documentGenerations = new Map<string, number>();
    const pendingDocuments = new Map<string, number>();
    let pendingTemplateRead = false;
    let templateGeneration = 0;
    let templateDeferred = false;
    const databaseSessionToken = contentDatabaseSessionToken;
    const isCurrent = () => active && databaseRef.current === db &&
      getContentDatabaseSessionToken(db.name) === databaseSessionToken;

    const schedule = () => {
      if (!isCurrent() || reading || timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        void refresh();
      }, 0);
    };

    const refresh = async () => {
      if (!isCurrent() || reading) return;
      reading = true;
      const requested = new Map(pendingDocuments);
      pendingDocuments.clear();
      const readTemplates = pendingTemplateRead;
      const requestedTemplateGeneration = templateGeneration;
      pendingTemplateRead = false;
      try {
        const ids = [...requested.keys()];
        const [overlayResult, templates] = await Promise.all([
          ids.length
            ? db.allDocs<DBOverlay>({ keys: ids, include_docs: true })
            : Promise.resolve(undefined),
          readTemplates ? db.get<DBOverlayTemplates>("overlay-templates").catch((error) => {
            if ((error as { status?: number }).status === 404) return undefined;
            throw error;
          }) : Promise.resolve(undefined),
        ]);
        if (!isCurrent()) return;

        const state = store.getState() as RootState;
        const knownOverlayIds = new Set([
          ...state.undoable.present.overlays.list.map((overlay) => overlay.id),
          state.undoable.present.overlay.selectedOverlay?.id,
        ].filter((id): id is string => !!id));
        const winners: OverlayInfo[] = [];
        for (const row of overlayResult?.rows ?? []) {
          const id = row.key;
          if (documentGenerations.get(id) !== requested.get(id)) {
            pendingDocuments.set(id, documentGenerations.get(id) ?? 0);
            continue;
          }
          if (!knownOverlayIds.has(id.slice("overlay-".length))) continue;
          const winner = "doc" in row ? row.doc as DBOverlay | undefined : undefined;
          if (winner) winners.push(normalizeOverlayForSync(winner));
          else {
            const overlayId = id.slice("overlay-".length);
            dispatch(removeOverlayFromListFromRemote(overlayId));
            const current = (store.getState() as RootState).undoable.present.overlay;
            if (current.selectedOverlay?.id === overlayId && current.pendingDraftOverlayId !== overlayId) {
              dispatch(selectControllerOverlay(undefined));
            }
          }
        }

        if (winners.length) {
          const getState = store.getState as () => OverlaySyncRootSlice;
          const currentRows = (store.getState() as RootState).undoable.present.overlays.list;
          const rowsToApply = winners.filter((overlay) => {
            if (shouldKeepLocalListRowForRemoteOverlay(getState, overlay)) return false;
            const currentRow = currentRows.find((row) => row.id === overlay.id);
            return currentRow ? !_.isEqual(normalizeOverlayForSync(currentRow), overlay) : false;
          });
          if (rowsToApply.length) dispatch(updateOverlaysByIdFromRemote(rowsToApply));
          for (const overlay of winners) syncSelectedOverlayFromRemote(dispatch, getState, overlay);
        }

        if (readTemplates && templateGeneration === requestedTemplateGeneration) {
          const latest = (store.getState() as RootState).undoable.present.overlayTemplates;
          if (latest.hasPendingUpdate) {
            templateDeferred = true;
          } else if (templates) {
            templateDeferred = false;
            dispatch(initiateTemplates({
              templatesByType: templates.templatesByType,
              defaultTemplateIdsByType: templates.defaultTemplateIdsByType,
            }));
          } else {
            templateDeferred = false;
            dispatch(initiateTemplates(undefined));
          }
        }
      } catch (error) {
        if (isCurrent()) console.error("Could not project saved overlay updates", error);
      } finally {
        reading = false;
        if (pendingDocuments.size || pendingTemplateRead) schedule();
      }
    };

    const invalidate = (changes: readonly { id: string }[]) => {
      if (!isCurrent()) return;
      for (const change of changes) {
        if (change.id === "overlay-templates") {
          templateGeneration += 1;
          pendingTemplateRead = true;
        } else if (change.id.startsWith("overlay-") && !change.id.startsWith("overlay-history-")) {
          const generation = (documentGenerations.get(change.id) ?? 0) + 1;
          documentGenerations.set(change.id, generation);
          pendingDocuments.set(change.id, generation);
        }
      }
      schedule();
    };
    overlayInvalidationRef.current = (ids) => invalidate(ids.map((id) => ({ id })));
    const unsubscribe = subscribeToContentDocumentChanges(db, invalidate);
    const onUpdaterUpdate = (event: Event) =>
      invalidate(documentIdsFromInvalidation((event as CustomEvent).detail).map((id) => ({ id })));
    updater?.addEventListener("update", onUpdaterUpdate);

    const unsubscribeStore = store.subscribe(() => {
      if (!templateDeferred || (store.getState() as RootState).undoable.present.overlayTemplates.hasPendingUpdate) return;
      templateDeferred = false;
      templateGeneration += 1;
      pendingTemplateRead = true;
      schedule();
    });

    return () => {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
      unsubscribe();
      updater?.removeEventListener("update", onUpdaterUpdate);
      overlayInvalidationRef.current = null;
      unsubscribeStore();
    };
  }, [db, contentDatabaseSessionToken, dispatch, store, updater]);

  useSyncOnReconnect(pullFromRemote);

  const layoutRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return;
      const resizeObserver = new ResizeObserver((entries) => {
        const width = entries[0].borderBoxSize[0].inlineSize;
        if (width < 576) {
          setIsPhone?.(true);
        } else {
          setIsPhone?.(false);
        }
        if (width < 1024) {
          setIsMobile?.(true);
        } else {
          setIsMobile?.(false);
        }
      });
      resizeObserver.observe(node);
      return () => resizeObserver.disconnect();
    },
    [setIsMobile, setIsPhone],
  );

  useEffect(() => {
    return () => {
      const {
        refreshPresentationListeners,
        setIsMobile,
        setIsPhone,
      } = teardownRefs.current;

      // Button (and others) read sticky isMobile from context; leaving it true
      // after leaving the controller makes Account/settings icons jump to xl
      // until a full refresh resets the provider.
      setIsMobile?.(false);
      setIsPhone?.(false);
      // Soft reset: clears presentation/session slices but keeps church
      // registries so Home does not flash built-in controller names.
      dispatch({ type: "RESET_CONTROLLER_SESSION" });
      dispatch(setPreferencesIsInitialized(false));
      dispatch(setItemListIsInitialized(false));
      dispatch(setOverlaysIsInitialized(false));
      dispatch(setItemListsIsInitialized(false));
      dispatch(setMediaLoadStatus("idle"));
      dispatch(setOverlayTemplatesIsInitialized(false));
      dispatch({ type: "RESET_INITIALIZATION" });
      refreshPresentationListeners?.();
    };
  }, [dispatch]);

  // Firebase gives real-time service time updates (same mechanism as StreamInfo.tsx).
  // Falls back to a one-time DB load for guest / offline sessions.
  useEffect(() => {
    if (!firebaseDb || loginState === "guest" || !churchId) return;
    const servicesRef = ref(
      firebaseDb,
      getChurchDataPath(churchId, "services"),
    );
    const unsubscribe = onValue(servicesRef, (snapshot) => {
      const data = snapshot.val() as ServiceTime[] | null;
      dispatch(initiateServices(data ?? []));
    });
    return unsubscribe;
  }, [firebaseDb, loginState, churchId, dispatch]);

  useEffect(() => {
    if (!db || loginState !== "guest") return;
    const load = async () => {
      try {
        const doc: { list?: ServiceTime[] } | undefined =
          await db.get("services");
        dispatch(initiateServices(doc?.list ?? []));
      } catch {
        dispatch(initiateServices([]));
      }
    };
    load();
  }, [db, loginState, dispatch]);

  useEffect(() => {
    if (!db) return;
    let current = true;
    const databaseSessionToken = contentDatabaseSessionToken;
    const stop = startPreferencesProjection(db, store as unknown as {
      dispatch: typeof dispatch;
      getState: () => RootState;
    }, {
      isCurrentSession: () => current && databaseRef.current === db &&
        getContentDatabaseSessionToken(db.name) === databaseSessionToken,
      isMusic: access === "music",
      getPendingMutations: () => getPendingPreferenceMutations(
        db,
        databaseSessionToken,
        churchId,
      ).map(({ values }) => values),
      subscribe: (listener) => {
        preferencesInvalidationRef.current = listener;
        const unsubscribe = subscribeToContentDocumentChanges(db, (changes) =>
          listener(changes.map(({ id }) => id)),
        );
        const onUpdaterUpdate = (event: Event) =>
          listener(documentIdsFromInvalidation((event as CustomEvent).detail));
        updater?.addEventListener("update", onUpdaterUpdate);
        return () => {
          unsubscribe();
          updater?.removeEventListener("update", onUpdaterUpdate);
          if (preferencesInvalidationRef.current === listener) preferencesInvalidationRef.current = null;
        };
      },
      onError: (error) => {
        console.error("Could not load saved preferences:", error);
        showToast(
          "Could not load saved preferences. Default settings are in use for this session. Try reloading the page if this continues.",
          "error",
        );
      },
    });
    return () => {
      current = false;
      stop();
    };
  }, [db, access, churchId, contentDatabaseSessionToken, showToast, store, updater]);

  useEffect(() => {
    if (!db || !activeControllerId) return;
    let isCurrent = true;
    let reading = false;
    let dirty = false;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controllerProfileId = activeControllerId;
    const databaseSessionToken = contentDatabaseSessionToken;
    const documentId = getControllerMediaRouteFoldersDocId(controllerProfileId);
    const isCurrentLoad = () => isCurrent && databaseRef.current === db &&
      getContentDatabaseSessionToken(db.name) === databaseSessionToken;
    dispatch(initiateMediaRouteFolders({ controllerProfileId, mediaRouteFolders: {} }));
    const readLatest = async () => {
      if (!isCurrentLoad() || reading) {
        dirty = true;
        return;
      }
      reading = true;
      dirty = false;
      const readGeneration = ++generation;
      try {
        const doc = await loadControllerMediaRouteFolders(db, controllerProfileId);
        if (isCurrentLoad() && generation === readGeneration) {
          dispatch(updateControllerMediaRouteFoldersFromRemote({
            controllerProfileId,
            mediaRouteFolders: doc.mediaRouteFolders,
          }));
        }
      } catch (error) {
        console.error("Could not load controller media folder preferences", error);
      } finally {
        reading = false;
        if (dirty && isCurrentLoad()) {
          timer = setTimeout(() => { timer = undefined; void readLatest(); }, 0);
        }
      }
    };
    const unsubscribe = subscribeToContentDocumentChanges(db, (changes) => {
      if (!changes.some((change) => change.id === documentId)) return;
      generation += 1;
      dirty = true;
      if (!reading && timer === undefined) {
        timer = setTimeout(() => { timer = undefined; void readLatest(); }, 0);
      }
    });
    void readLatest();
    return () => {
      isCurrent = false;
      generation += 1;
      if (timer !== undefined) clearTimeout(timer);
      unsubscribe();
    };
  }, [dispatch, db, contentDatabaseSessionToken, activeControllerId]);

  useEffect(() => {
    if (!db) return;
    let cancelled = false;
    const getTemplates = async () => {
      try {
        const templates: DBOverlayTemplates | undefined =
          await db.get("overlay-templates");
        if (cancelled || (store.getState() as RootState).undoable.present.overlayTemplates.hasPendingUpdate) return;
        const templatesByType: TemplatesByType | undefined =
          templates?.templatesByType;
        dispatch(
          initiateTemplates({
            templatesByType,
            defaultTemplateIdsByType: templates?.defaultTemplateIdsByType,
          }),
        );
      } catch (e) {
        if (cancelled || (store.getState() as RootState).undoable.present.overlayTemplates.hasPendingUpdate) return;
        dispatch(initiateTemplates(undefined));
      }
    };
    getTemplates();
    return () => { cancelled = true; };
  }, [dispatch, db, bootstrapReady, store]);

  useEffect(() => {
    if (db && access !== "full") {
      dispatch(initiateMediaList([]));
    }
  }, [dispatch, db, access]);

  useEffect(() => {
    if (!db || access !== "full") return;
    let cancelled = false;
    const databaseAtStart = db;
    const identityAtStart = {
      churchId: churchId ?? "",
      controllerId: activeControllerId,
      contentDatabaseSessionToken,
      bootstrapReady,
    };
    const isCurrent = () => {
      const current = mediaInitializationIdentityRef.current;
      return !cancelled &&
        databaseRef.current === databaseAtStart &&
        current.db === databaseAtStart &&
        current.churchId === identityAtStart.churchId &&
        current.controllerId === identityAtStart.controllerId &&
        current.contentDatabaseSessionToken === identityAtStart.contentDatabaseSessionToken &&
        current.bootstrapReady === identityAtStart.bootstrapReady;
    };
    dispatch(setMediaLoadStatus(bootstrapReady ? "loading" : "waiting"));
    const initializeMediaLibrary = async () => {
      try {
        const replicationRevisionAtStart = mediaReplicationRevisionRef.current;
        if (!bootstrapReady) {
          const hasVerifiedOfflineLibrary = await hasVerifiedInitialContentReplication(db);
          if (!isCurrent() || !hasVerifiedOfflineLibrary) return;
          dispatch(setMediaLoadStatus("loading"));
        }
        await requireMediaLibraryV2(db);
        if (!isCurrent()) return;
        let loaded = await readMediaLibrary(db);
        if (!isCurrent()) return;
        // A small bounded reread catches ordinary replication during the
        // snapshot. The pending change overlay below handles sustained traffic.
        let readRevision = mediaReplicationRevisionRef.current;
        let rereads = 0;
        while (
          readRevision !== replicationRevisionAtStart &&
          rereads < MAX_MEDIA_SNAPSHOT_REREADS
        ) {
          const revisionBeforeRead = mediaReplicationRevisionRef.current;
          loaded = await readMediaLibrary(db);
          if (!isCurrent()) return;
          rereads += 1;
          readRevision = mediaReplicationRevisionRef.current;
          if (readRevision === revisionBeforeRead) break;
        }
        const consistentSnapshot = mergePendingMediaReplicationChanges(
          loaded,
          pendingMediaReplicationChangesRef.current,
        );
        if (!isCurrent()) return;
        pendingMediaReplicationChangesRef.current.clear();
        dispatch(initiateMediaFromDoc(consistentSnapshot));
      } catch (error) {
        if (!isCurrent()) return;
        dispatch(setMediaLoadStatus("error"));
        console.error("Failed to load media library from PouchDB:", error);
        showToast(
          "Could not load the media library. Reload the page before making media changes.",
          "error",
        );
      }
    };

    void initializeMediaLibrary();
    return () => {
      cancelled = true;
    };
  }, [dispatch, db, access, bootstrapReady, churchId, activeControllerId, contentDatabaseSessionToken, showToast]);

  useEffect(() => {
    if (
      allControllerSlicesInitialized &&
      !hasDispatchedControllerPageReady.current
    ) {
      hasDispatchedControllerPageReady.current = true;
      dispatch({ type: CONTROLLER_PAGE_READY });
    }
  }, [allControllerSlicesInitialized, dispatch]);

  useEffect(() => {
    if (!db || !window.electronAPI) return;
    const syncMedia = async () => {
      try {
        const mediaUrls = await getMediaUrlsFromMediaDoc(db);
        if (mediaUrls.status === "unavailable") return;
        const urlArray = Array.from(mediaUrls.urls);
        const electronAPI = window.electronAPI as unknown as {
          syncMediaCache: (urls: string[]) => Promise<{
            downloaded: number;
            cleaned: number;
          }>;
          getMediaCacheMap: () => Promise<Record<string, string>>;
        };
        if (urlArray.length > 0) {
          await electronAPI.syncMediaCache(urlArray);
        } else {
          await electronAPI.syncMediaCache([]);
        }
        const map = await electronAPI.getMediaCacheMap();
        dispatch(setMediaCacheMap(map));
      } catch (error) {
        console.error("Error syncing media cache:", error);
      }
    };
    const timeoutId = setTimeout(syncMedia, 2000);
    return () => clearTimeout(timeoutId);
  }, [db, dispatch]);

  useEffect(() => {
    let cancelled = false;
    const ownerState = (store.getState() as RootState).undoable.present;
    const ownerKey = getOutlineOwnerKey(db ? getOutlineDatabaseKey(db) : "", selectedListId);
    const databaseSessionTokenAtStart = contentDatabaseSessionToken;
    const generation = ownerState.itemList.outlineLoadGeneration;
    const isCurrent = () => {
      const current = (store.getState() as RootState).undoable.present;
      return !cancelled && databaseRef.current === db &&
        (!db || getContentDatabaseSessionToken(db.name) === databaseSessionTokenAtStart) &&
        current.itemList.outlineOwnerKey === ownerKey && current.itemList.outlineLoadGeneration === generation;
    };

    const getItemList = async () => {
      if (!db || !cloudRef.current) return;
      const cloudAtLoad = cloudRef.current;
      const selectionAtLoad = selectedOutlineIdentityRef.current;
      const isCurrentLoad = () =>
        isCurrent() &&
        databaseRef.current === db &&
        selectedOutlineIdentityRef.current.generation === selectionAtLoad.generation &&
        selectedOutlineIdentityRef.current.listId === selectedListId &&
        selectedOutlineIdentityRef.current.scope === outlineScope;
      // No selected outline (empty registry): leave empty state, never keep skeletons.
      if (!selectedListId) {
        if (!isCurrentLoad()) return;
        dispatch(initiateItemList({ items: [], outlineId: null }));
        dispatch(initiateOverlayList([]));
        lastLoadedOutlineContextRef.current = null;
        dispatch(setServicePlanningOutlinePlanBinding(null));
        dispatch(setItemListIsLoading(false));
        dispatch(setItemListIsRetrying(false));
        return;
      }
      const currentState = store.getState() as RootState;
      const currentItemList = currentState.undoable.present.itemList;
      const lastLoadedContext = lastLoadedOutlineContextRef.current;
      const reduxHasCurrentOutline =
        currentItemList.isInitialized &&
        currentItemList.loadedOutlineId === selectedListId;
      const contextMatches = lastLoadedContext
        ? lastLoadedContext.db === db &&
          lastLoadedContext.controllerId === activeControllerId &&
          lastLoadedContext.scope === outlineScope &&
          lastLoadedContext.outlineId === selectedListId
        : reduxHasCurrentOutline;
      let hasUsableContent = reduxHasCurrentOutline && contextMatches;
      const shouldLoadOutlineOverlays =
        !hasUsableContent || !currentState.undoable.present.overlays.isInitialized;
      const retained = currentItemList.remoteConflicts?.[selectedListId];
      if (!hasUsableContent && retained) {
        dispatch(initiateItemList({ outlineId: selectedListId, items: retained.remoteItems }));
        dispatch(setItemListIsLoading(false));
        hasUsableContent = true;
      }
      if (!hasUsableContent) dispatch(setItemListIsLoading(true));
      dispatch(setItemListLoadError(null));
      let outlineDocumentRead = false;
      try {
        let response: DBItemListDetails | undefined;
        let contentSyncGeneration = serviceListSyncGenerationRef.current;
        let readWasStable = false;
        for (let attempt = 0; attempt < 5; attempt += 1) {
          contentSyncGeneration = serviceListSyncGenerationRef.current;
          const head = await db.get(selectedListId) as DBItemListDetails;
          outlineDocumentRead = true;
          if (!isCurrentLoad()) return;
          if (!head || typeof head !== "object") throw new Error("The selected outline document was not returned by the database");
          response = head;
          if (!isCurrentLoad()) return;
          if (serviceListSyncGenerationRef.current === contentSyncGeneration) {
            readWasStable = true;
            break;
          }
        }
        if (!readWasStable || serviceListSyncGenerationRef.current !== contentSyncGeneration) {
          dispatch(setItemListLoadError(
            "This outline kept changing while it loaded. Wait for updates to finish, then try again.",
          ));
          dispatch(setItemListIsLoading(false));
          dispatch(setItemListIsRetrying(false));
          return;
        }
        if (!response || typeof response !== "object") {
          throw new Error("The selected outline document was not returned by the database");
        }
        const itemList = response?.items || [];
        const overlayIds = response?.overlays || [];
        const currentBinding = (store.getState() as RootState)
          .servicePlanningImport.outlinePlanBinding;
        const nextBinding = response?.servicePlanBinding ?? null;
        if (!_.isEqual(currentBinding, nextBinding)) {
          dispatch(setServicePlanningOutlinePlanBinding(nextBinding));
        }

        const formattedItems = formatItemList(itemList, cloudAtLoad);
        if (!isCurrentLoad()) return;
        if (hasUsableContent) {
          dispatch(updateItemListFromRemote({
            outlineId: selectedListId,
            items: formattedItems,
          }));
        } else {
          dispatch(initiateItemList({
            items: formattedItems,
            outlineId: selectedListId,
          }));
        }
        const hydratedItemList = (store.getState() as RootState).undoable.present.itemList;
        if (
          hydratedItemList.outlineOwnerKey === ownerKey &&
          hydratedItemList.hasPendingUpdate &&
          hydratedItemList.pendingByOutline?.[ownerKey]
        ) {
          dispatch(forceItemListUpdate());
        }
        lastLoadedOutlineContextRef.current = {
          db,
          controllerId: activeControllerId,
          scope: outlineScope,
          outlineId: selectedListId,
        };

        if (shouldLoadOutlineOverlays) {
          const formattedOverlays = await getOverlaysByIds(db, overlayIds);
          if (!isCurrentLoad()) return;
          if (serviceListSyncGenerationRef.current === contentSyncGeneration) {
            dispatch(initiateOverlayList(formattedOverlays));
            const hydratedOverlays = (store.getState() as RootState).undoable.present.overlays;
            if (
              hydratedOverlays.outlineOwnerKey === ownerKey &&
              hydratedOverlays.hasPendingUpdate &&
              hydratedOverlays.pendingByOutline?.[ownerKey]
            ) {
              dispatch(forceOverlaysUpdate());
            }
            const overlayHistory = await getAllOverlayHistory(db);
            if (!isCurrentLoad()) return;
            if (serviceListSyncGenerationRef.current === contentSyncGeneration) {
              dispatch(mergeOverlayHistoryFromDb(overlayHistory));
            }
          }
        }
      } catch (e) {
        if (!isCurrentLoad()) return;
        console.error(e);
        if (isPouchNotFoundError(e) && !outlineDocumentRead) {
          const latest = (store.getState() as RootState).undoable.present;
          const latestItems = latest.itemList;
          const hasLocalDraft = latestItems.hasPendingUpdate ||
            Boolean(latestItems.remoteConflicts?.[selectedListId]);
          if (!hasLocalDraft && latestItems.loadedOutlineId === selectedListId) {
            dispatch(updateItemListFromRemote({ outlineId: selectedListId, items: [] }));
          }
          const latestOverlays = latest.overlays;
          if (!latestOverlays.hasPendingUpdate) {
            dispatch(updateOverlayListFromRemote([]));
          }
          dispatch(setServicePlanningOutlinePlanBinding(null));
          dispatch(setItemListLoadError(hasLocalDraft
            ? "This saved outline was deleted. Your unsaved changes are still shown on this device; select another outline to recover them."
            : "This saved outline was deleted. Select or create another outline."));
        } else {
          dispatch(setItemListLoadError(
            "Could not load this outline. Check the connection and try again.",
          ));
        }
      }
      if (isCurrentLoad()) {
        dispatch(setItemListIsLoading(false));
        dispatch(setItemListIsRetrying(false));
      }
    };
    void getItemList();

    return () => {
      cancelled = true;
    };
  }, [dispatch, db, selectedListId, hasCloud, cloud, bootstrapReady, activeControllerId, outlineScope, outlineLoadAttempt, outlineLoadGeneration, store, contentDatabaseSessionToken]);

  useEffect(() => {
    if (!updater) return;
    updater.addEventListener("update", updateOutlineFromExternal);
    return () =>
      updater.removeEventListener("update", updateOutlineFromExternal);
  }, [updater, updateOutlineFromExternal]);

  useEffect(() => {
    if (!db) return;
    const pendingOutlines = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeToContentDocumentChanges(db, changes => {
      const selected = (store.getState() as RootState).undoable.present.itemLists.selectedList?._id;
      if (!selected || !changes.some(change => change.id === selected)) return;
      pendingOutlines.add(selected);
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        const invalidated = [...pendingOutlines];
        pendingOutlines.clear();
        void updateOutlineFromExternal({ detail: invalidated.map(_id => ({ _id })) });
      }, 0);
    });
    return () => {
      unsubscribe();
      if (timer !== undefined) clearTimeout(timer);
      pendingOutlines.clear();
    };
  }, [db, store, updateOutlineFromExternal]);

  useEffect(() => {
    if (!updater) return;
    updater.addEventListener("update", updateMediaFromExternal);
    return () => updater.removeEventListener("update", updateMediaFromExternal);
  }, [updater, updateMediaFromExternal]);

  return { layoutRef };
};
