import {
  Action,
  combineReducers,
  configureStore,
  createAction,
  createListenerMiddleware,
  isAnyOf,
  Reducer,
  Middleware,
} from "@reduxjs/toolkit";
import undoable, { ActionCreators, newHistory } from "redux-undo";
import {
  presentationSlice,
  setStreamItemContentBlockedFromRemote,
  setMonitorBoardAliasIdFromRemote,
  setProjectorBoardAliasIdFromRemote,
  toLegacyPresentationShape,
  omitOverlayLanes,
  STREAM_OVERLAY_LANES,
  updateBibleDisplayInfoFromRemote,
  updateMonitor,
  updateMonitorFromRemote,
  updateParticipantOverlayInfoFromRemote,
  applyRemoteVideoPlayback,
  updateProjectorFromRemote,
  updateQrCodeOverlayInfoFromRemote,
  updateImageOverlayInfoFromRemote,
  updateStbOverlayInfoFromRemote,
  updateStreamFromRemote,
  updateFormattedTextDisplayInfoFromRemote,
  updateBoardPostStreamInfoFromRemote,
  updateOutputsFromRemote,
  syncOutputSlots,
  createOutputSlot,
  type RemoteOutputState,
} from "./presentationSlice";
import {
  getItemPersistenceChanges,
  getItemPersistenceConflicts,
  itemDocsMatchPersistedContent,
  itemDocMatchesEditorState,
  itemSlice,
} from "./itemSlice";
import {
  getActiveItemSlides,
  normalizeItemSlides,
} from "../utils/activeItemSlides";
import {
  loadItemWithSongHydration,
  loadSongV2Snapshot,
  saveSong,
  serializeSongToV2Documents,
  songToLibraryProjection,
} from "../utils/songPersistence";
import { overlaysSlice } from "./overlaysSlice";
import { bibleSlice } from "./bibleSlice";
import { isMonitorShowingTimerCountdownSlide } from "../utils/monitorTimerPresentation";
import { itemListSlice } from "./itemListSlice";
import { itemLibraryUiSlice } from "./itemLibraryUiSlice";
import { slideNavigationSlice } from "./slideNavigationSlice";
import { createItemSlice } from "./createItemSlice";
import { preferencesSlice } from "./preferencesSlice";
import { itemListsSlice } from "./itemListsSlice";
import { activateOutlineContent, getOutlineContentLifecycleLease, getOutlineDatabaseKey, getOutlineOwnerKey, hasPendingOutlineDraftsForDatabase, isOutlineContentLifecycleLeaseCurrent, setOutlineContentDatabase } from "./outlineContent";
import { isMediaLoadSettled, mediaItemsSlice } from "./mediaSlice";
import mediaCacheMapReducer, { setMediaCacheMap } from "./mediaCacheMapSlice";
import { overlaySlice } from "./overlaySlice";
import {
  globalDb as db,
  globalRemoteContentDb as remoteContentDb,
  globalBroadcastRef,
} from "../context/controllerInfo";
import { getWriteAuthorityRevision, globalFireDbInfo, globalHostId } from "../context/globalInfo";
import { get, ref, set, runTransaction, update, type Database } from "firebase/database";
import {
  BibleDisplayInfo,
  BoardPostStreamInfo,
  DBCredit,
  DBCredits,
  CreditsInfo,
  DBItem,
  DBItemLists,
  DBOverlay,
  MONITOR_SETTINGS_POUCH_ID,
  PREFERENCES_POUCH_ID,
  QUICK_LINKS_POUCH_ID,
  DBServices,
  FormattedTextDisplayInfo,
  ItemState,
  getControllerMediaRouteFoldersDocId,
  OverlayInfo,
  Presentation,
  PreferencesType,
  MonitorSettingsType,
  QuickLinkType,
  ServiceItem,
  ServiceTime,
  TimerInfo,
} from "../types";
import { allDocsSlice } from "./allDocsSlice";
import { selectSongLibrary } from "./songLibrarySelectors";
import {
  saveCreditOrderMutations,
  type CreditOrderMutation,
} from "../utils/saveCreditOrder";
import { creditsSlice, type CreditSetting } from "./creditsSlice";
import {
  timersSlice,
  reconcileTimersFromDocs,
  syncTimers,
  updateTimerFromRemote,
} from "./timersSlice";
import { overlayTemplatesSlice } from "./overlayTemplatesSlice";
import {
  autosaveIndicatorSlice,
  AUTOSAVE_DEBOUNCE_KEYS,
} from "./autosaveIndicatorSlice";
import serviceTimesSliceReducer, {
  serviceTimesSlice,
  syncServicesFromRemote,
} from "./serviceTimesSlice";
import {
  servicePlanningImportSlice,
  refreshPreviewSongMatches,
} from "./servicePlanningImportSlice";
import { generatedCreditsSlice } from "./generatedCreditsSlice";
import { displayOutputsSlice } from "./displayOutputsSlice";
import { controllerProfilesSlice } from "./controllerProfilesSlice";
import { displayMirrorSettingsSlice } from "./displayMirrorSettingsSlice";
import { normalizeDisplayMirrorSetting } from "../utils/displayMirrorSettings";
import {
  normalizeMirrorRenderSettings,
  resolveMirrorRenderSettings,
  type MirrorRenderSettings,
} from "../utils/displaySettings";
import {
  isSupportedDisplayMirrorTypePair,
  resolveDisplayMirrorCompatibility,
} from "../utils/displayMirrorCompatibility";
import {
  writeActiveDisplayMirrorRelation,
  writeDisplayMirrorHoldSnapshot,
  clearRemoteOutputAndHoldFollowers,
  readActiveDisplayMirrorRelation,
} from "../utils/displayMirrorRelationWriter";
import { controllerOwnsOutput } from "../utils/controllerProfiles";
import { mergeTimers } from "../utils/timerUtils";
import {
  SERVICE_RUNTIME_APPEARANCE_FIELDS,
  SERVICE_RUNTIME_FIELDS,
  composeServiceTimes,
  getServiceTimeMutationDiff,
  toServiceDefinitionRecord,
  toServicePlanningDetailsRecord,
  toServiceRuntimeRecord,
} from "../utils/serviceTimesPersistence";
import { serverNow } from "../utils/serverTime";
import { extractMediaUrlsFromBackgrounds } from "../utils/mediaCacheUtils";
import { persistMediaStateChanges } from "../utils/mediaDocUtils";
import { normalizeOverlayForSync } from "../utils/overlayUtils";
import { persistExistingOverlayDoc } from "../utils/persistOverlayDoc";
import {
  persistOverlayTemplatesMutation,
  type OverlayTemplatesMutation,
} from "../utils/persistOverlayTemplatesMutation";
import {
  cancelBibleItemCleanupRetry,
  deleteUnusedBibleItems,
  scheduleBibleItemCleanupRetry,
} from "../utils/bibleItemCleanup";
import {
  getContentDatabaseSessionToken,
  getLiveContentReplicationFence,
  hasSuccessfulInitialContentReplication,
  isLiveContentReplicationFenceCurrent,
  isBibleDocumentActivityIdle,
  isContentReplicationIdle,
  subscribeToContentActivity,
} from "../utils/contentReplicationActivity";
import {
  deleteSongV2AutosaveRecovery,
  createSongV2AutosaveRecoveryId,
  listSongV2AutosaveRecoveries,
  markSongV2AutosaveRecoveryDiscarded,
  markSongV2AutosaveRecoveryNeedsReview,
  putSongV2AutosaveRecovery,
  withSongV2AutosaveLock,
} from "../utils/songV2AutosaveRecovery";
import {
  getControllerPresenceScope,
  isOnlyActiveController,
  subscribeToActiveControllerPresence,
} from "../utils/activeControllerPresence";
import {
  persistServiceListItemsWithResult,
  persistServiceListOverlaysWithResult,
  ServiceListConflictError,
} from "../utils/persistServiceListField";
import { publishOrderedCreditsList } from "../utils/creditsPublication";
import { ItemListsRegistryQueue } from "../utils/itemListsRegistryQueue";
import _ from "lodash";
import { getChurchDataPath } from "../utils/firebasePaths";
import {
  PushOutputType,
  isPushOutputType,
  isBuiltInOutputId,
  supportsBoardTakeover,
} from "../utils/displayOutputs";
import { nestSlashPathOutputs } from "../utils/nestSlashPathOutputs";
import { recordPresentationDiagnostic } from "../utils/presentationDiagnostics";
import { recordStartupAggregate } from "../utils/startupDiagnostics";
import {
  putCreditDoc,
  persistStarterCreditRows,
  CreditDraftConflict,
  migrateLegacyCreditsToActiveOutlineIfNeeded,
} from "../utils/dbUtils";
import { applyPouchAudit } from "@/utils/pouchAudit";
import {
  applyQuickLinkMutation,
  defaultMonitorSettingsValue,
  defaultPreferencesValue,
  defaultQuickLinksValue,
  diffQuickLinks,
  mergeSettingsFields,
  persistPreferenceDocMutation,
  type PreferenceMutationValues,
} from "../utils/persistPreferenceMutation";
import {
  acknowledgePreferenceMutations,
  enqueuePreferenceMutation,
  getPendingPreferenceMutations,
  retirePreferenceMutations,
  setPreferenceFirebasePublicationSequence,
} from "../utils/preferenceMutationQueue";
import {
  allocateMonitorSettingsPublicationSequence,
  publishMonitorSettingsIfCurrent,
  readFreshSavedMonitorSettings,
} from "../utils/monitorSettingsPublication";
import {
  getFirebaseWriteSessionRevision,
  subscribeToFirebaseWriteSession,
} from "../utils/firebaseWriteSession";
import {
  sameSongV2AuthoredContent,
  SongV2MutationNotAuthorizedError,
} from "../utils/songV2Writer";
import {
  isFirebasePermissionDenied,
  logFirebaseOperationFailure,
} from "../utils/firebaseListeners";
import { notifyPresentationSyncError } from "../utils/presentationSyncErrorBus";
import { serverDate } from "../utils/serverTime";
import { sortServicesByScheduleOrder } from "../utils/serviceTimes";
import type { ItemContentOwner } from "../types";
import {
  flushPendingItemMutations,
  getActiveContentDatabaseOwner,
  getContentDatabaseForOwner,
  getItemMutationOwner,
  registerContentDatabaseActivationHandler,
  registerContentDatabaseFlushHandler,
  sameItemMutationOwner,
} from "./deferredItemMutations";
import { patchControllerMediaRouteFolder } from "../utils/controllerMediaRouteFolders";

const currentWriteAuthorityRevision = () =>
  typeof getWriteAuthorityRevision === "function"
    ? getWriteAuthorityRevision()
    : 0;

/**
 * Store wipes that drop presentation/session slices.
 *
 * - `RESET` — full clear (logout, sign-in, guest exit).
 * - `RESET_CONTROLLER_SESSION` — leave a controller page; keeps church
 *   registries (`controllerProfiles`, `displayOutputs`) so Home and sync
 *   surfaces do not flash built-in names while Firebase re-hydrates.
 */
export const isStoreResetAction = (action: { type: string }) =>
  action.type === "RESET" || action.type === "RESET_CONTROLLER_SESSION";

const isUndoRedoAction = (action: { type: string }) =>
  action.type === "@@redux-undo/UNDO" || action.type === "@@redux-undo/REDO";

// Helper function to safely post messages to the broadcast channel
const safePostMessage = (message: any) => {
  if (globalBroadcastRef) {
    globalBroadcastRef.postMessage(message);
  }
};

const createSongV2MutationGuard = (
  database: PouchDB.Database,
  contentOwner: ItemContentOwner | null | undefined,
  churchId: string | undefined,
  sessionToken: symbol | null,
  operationIsCurrent: () => boolean,
  operationIsNotExplicitlyDiscarded: () => boolean = () => true,
) => {
  let hasCommittedWrite = false;
  return Object.assign(
    () => {
      if (
        globalFireDbInfo.canWriteSongContent !== true ||
        globalFireDbInfo.churchId !== churchId ||
        getContentDatabaseSessionToken(database.name) !== sessionToken
      ) return false;

      const currentOwner = getActiveContentDatabaseOwner();
      const ownerIsCurrent = !contentOwner || contentOwner.scopeId === "unscoped"
        ? !currentOwner
        : currentOwner?.scopeId === contentOwner.scopeId &&
          currentOwner.databaseKey === contentOwner.databaseKey &&
          currentOwner.churchId === contentOwner.churchId &&
          getContentDatabaseForOwner(contentOwner) === database;
      // Supersession can stop a stale operation before it mutates. Once a
      // physical write commits, finish the captured write plan while retaining
      // authorization and database ownership checks at every boundary.
      return ownerIsCurrent && (hasCommittedWrite || (
        operationIsCurrent() && operationIsNotExplicitlyDiscarded()
      ));
    },
    { onWriteCommitted: () => { hasCommittedWrite = true; } },
  );
};

const isSongV2MutationNotAuthorizedError = (
  error: unknown,
): error is SongV2MutationNotAuthorizedError =>
  error instanceof SongV2MutationNotAuthorizedError ||
  (typeof error === "object" && error !== null &&
    "name" in error && error.name === "SongV2MutationNotAuthorizedError");

/** Broadcast credit doc(s) to other tabs. Components that persist credits directly call this after db.put. */
export function broadcastCreditsUpdate(docs: (DBCredits | DBCredit)[]) {
  safePostMessage({ type: "update", data: { docs, hostId: globalHostId } });
}

export function broadcastItemUpdate(doc: DBItem) {
  const payload = doc.docType === "song-v2-root" ? songToLibraryProjection(doc) : doc;
  safePostMessage({
    type: "update",
    data: { docs: payload, hostId: globalHostId },
  });
}


const cleanObject = (obj: Object) =>
  JSON.parse(JSON.stringify(obj, (_, val) => (val === undefined ? null : val)));

const writePendingTimersToStorageAndFirebase = async (
  scope: { db: typeof globalFireDbInfo.db; churchId: string | undefined; canWriteTimers: boolean },
  getLatestState: () => RootState,
): Promise<boolean> => {
  const latestState = getLatestState();
  const { timers, shouldUpdateTimers } = latestState.timers;
  if (!shouldUpdateTimers) return false;

  const ownTimers = timers.filter((timer) => timer.hostId === globalHostId);

  if (ownTimers.length > 0) {
    localStorage.setItem("timerInfo", JSON.stringify(ownTimers));
  } else {
    localStorage.removeItem("timerInfo");
  }

  if (!scope.db || !scope.churchId) {
    return false;
  }

  if (!scope.canWriteTimers) {
    return true;
  }

  const timersRef = ref(
    scope.db,
    getChurchDataPath(scope.churchId, "timers"),
  );

  try {
    let invalidData = false;
    let authorizationLost = false;
    let latestTimerState: RootState["timers"] | undefined;
    const transaction = await runTransaction(timersRef, (remoteValue: unknown) => {
      if (
        globalFireDbInfo.db !== scope.db ||
        globalFireDbInfo.churchId !== scope.churchId ||
        globalFireDbInfo.writeCapabilities?.timers !== true
      ) {
        authorizationLost = true;
        return undefined;
      }
      const currentState = getLatestState();
      if (!currentState.timers.shouldUpdateTimers) return undefined;
      if (remoteValue != null && !Array.isArray(remoteValue)) {
        invalidData = true;
        return undefined;
      }
      latestTimerState = currentState.timers;
      const currentTimers = (remoteValue ?? []) as TimerInfo[];
      const currentOwnTimers = currentState.timers.timers.filter(
        (timer) => timer.hostId === globalHostId,
      );
      return cleanObject(mergeTimers(currentTimers, currentOwnTimers, globalHostId));
    }, { applyLocally: false });
    if (invalidData) throw new Error("Shared timer data is invalid.");
    if (authorizationLost) throw new Error("The timer sync session or permission changed before the write committed.");
    if (!transaction.committed) return false;
    if (!latestTimerState || getLatestState().timers !== latestTimerState) return false;
  } catch (error) {
    logFirebaseOperationFailure("timer_sync", timersRef.toString(), error, {
      churchId: scope.churchId,
      permissionDenied: isFirebasePermissionDenied(error),
    });
    throw error;
  }
  return true;
};

const isListenerCancelledTaskError = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  (error as { code?: string }).code === "listener-cancelled";

const sameItemMutationScope = (
  expected: Pick<ItemState, "_id" | "type" | "contentOwner">,
  current: Pick<ItemState, "_id" | "type" | "contentOwner">,
) => {
  if (!expected._id || expected._id !== current._id || expected.type !== current.type) return false;
  if (expected.contentOwner?.accountId !== current.contentOwner?.accountId) return false;
  const expectedOwner = getItemMutationOwner(expected);
  const currentOwner = getItemMutationOwner(current);
  return expectedOwner
    ? sameItemMutationOwner(expectedOwner, currentOwner)
    : !currentOwner;
};

const sameItemContentOwner = (
  left: Pick<ItemState, "contentOwner">,
  right: Pick<ItemState, "contentOwner">,
) => {
  const leftOwner = left.contentOwner;
  const rightOwner = right.contentOwner;
  if (leftOwner?.accountId !== rightOwner?.accountId) return false;
  if (!leftOwner || leftOwner.scopeId === "unscoped") {
    return !rightOwner || rightOwner.scopeId === "unscoped";
  }
  return !!rightOwner && rightOwner.scopeId !== "unscoped" &&
    leftOwner.scopeId === rightOwner.scopeId &&
    leftOwner.databaseKey === rightOwner.databaseKey &&
    leftOwner.churchId === rightOwner.churchId &&
    leftOwner.accountId === rightOwner.accountId;
};

const itemActionsThatRefreshHistoryMetadata = isAnyOf(
  itemSlice.actions.setActiveItem,
  itemSlice.actions.markItemPersisted,
  itemSlice.actions.rebaseItemPersistence,
  itemSlice.actions.mergeRemoteItemUpdate,
  itemSlice.actions.bufferRemoteItemUpdate,
  itemSlice.actions.applyPendingRemoteItem,
  itemSlice.actions.discardPendingRemoteItem,
  itemSlice.actions.keepLocalItemChanges,
  itemSlice.actions.setRemoteUpdateReason,
  itemSlice.actions.setItemPersistenceError,
  itemSlice.actions.retryItemSave,
);

const normalizeOverlayForPersistenceCompare = (overlay: OverlayInfo) => {
  const normalized = normalizeOverlayForSync(overlay);
  const {
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    createdBy: _createdBy,
    updatedBy: _updatedBy,
    ...persistableFields
  } = normalized;
  return persistableFields;
};

const getOverlayAuthoredPatch = (
  overlay: OverlayInfo,
  baseline?: OverlayInfo | null,
): Partial<OverlayInfo> => {
  if (!baseline) return { ...overlay };
  const currentFields = normalizeOverlayForPersistenceCompare(overlay) as Record<string, unknown>;
  const baselineFields = normalizeOverlayForPersistenceCompare(baseline) as Record<string, unknown>;
  const changed = Object.fromEntries(
    Object.entries(currentFields).filter(([key, value]) =>
      key !== "id" && !_.isEqual(baselineFields[key], value),
    ),
  );
  return { id: overlay.id, ...changed } as Partial<OverlayInfo>;
};

const getChangedOverlayDocsForUndoRedo = (
  currentList: OverlayInfo[],
  previousList: OverlayInfo[],
  selectedOverlayId?: string,
): Partial<OverlayInfo>[] => {
  const previousById = new Map(
    previousList.map((overlay) => [overlay.id, overlay]),
  );

  return currentList.flatMap((overlay) => {
    if (!overlay.id || overlay.id === selectedOverlayId) {
      return [];
    }

    const previousOverlay = previousById.get(overlay.id);
    if (!previousOverlay) {
      return [];
    }

    const patch = getOverlayAuthoredPatch(overlay, previousOverlay);
    return Object.keys(patch).length > 1 ? [patch] : [];
  });
};

const hasBibleDisplayData = (info?: BibleDisplayInfo) =>
  Boolean(info?.title?.trim() || info?.text?.trim());

const hasParticipantOverlayData = (info?: OverlayInfo) =>
  Boolean(info?.name || info?.title || info?.event);

const hasStbOverlayData = (info?: OverlayInfo) =>
  Boolean(info?.heading || info?.subHeading);

const hasQrOverlayData = (info?: OverlayInfo) =>
  Boolean(info?.url || info?.description);

const hasImageOverlayData = (info?: OverlayInfo) => Boolean(info?.imageUrl);

const hasBoardPostData = (info?: { text?: string }) =>
  Boolean(info?.text?.trim());

const isIncomingOverlayTransitionNewer = (
  current:
    | Pick<OverlayInfo, "time" | "transitionSequence">
    | Pick<BoardPostStreamInfo, "time" | "transitionSequence">
    | undefined,
  incoming:
    | Pick<OverlayInfo, "time" | "transitionSequence">
    | Pick<BoardPostStreamInfo, "time" | "transitionSequence">,
) => {
  if (
    incoming.transitionSequence != null &&
    current?.transitionSequence != null &&
    incoming.transitionSequence !== current.transitionSequence
  ) {
    return incoming.transitionSequence > current.transitionSequence;
  }

  if (
    incoming.transitionSequence != null &&
    current?.transitionSequence == null
  ) {
    return true;
  }

  return !!(
    (incoming.time && current?.time && incoming.time > current.time) ||
    (incoming.time && !current?.time)
  );
};

const shouldApplyIncomingOverlayPayload = <
  T extends { time?: number; transitionSequence?: number },
>(
  current: T | undefined,
  incoming: T,
  hasIncomingData: boolean,
  hasCurrentData: boolean,
) => {
  const currentHasOrderingMarkers =
    current?.transitionSequence != null || current?.time != null;

  return (
    (hasIncomingData && !hasCurrentData && !currentHasOrderingMarkers) ||
    isIncomingOverlayTransitionNewer(current, incoming)
  );
};

/** Editor selection kept across undo/redo (not part of undo snapshots). */
const getItemSelectionForUndoRedo = (
  item: RootState["undoable"]["present"]["item"],
) => ({
  selectedSlide: item.selectedSlide,
  selectedBox: item.selectedBox,
});

const reconcileItemSelectionAfterUndoRedo = (
  listenerApi: {
    dispatch: (action: Action) => unknown;
    getState: () => RootState | unknown;
  },
  preserved: ReturnType<typeof getItemSelectionForUndoRedo>,
) => {
  const item = (listenerApi.getState() as RootState).undoable.present.item;

  if (item.selectedSlide !== preserved.selectedSlide) {
    listenerApi.dispatch(
      itemSlice.actions.setSelectedSlide(preserved.selectedSlide),
    );
  }
  if (item.selectedBox !== preserved.selectedBox) {
    listenerApi.dispatch(
      itemSlice.actions.setSelectedBox(preserved.selectedBox),
    );
  }
};

const getChangedOverlayIds = (
  currentList: OverlayInfo[],
  previousList: OverlayInfo[],
) => {
  const currentMap = new Map(
    currentList.map((overlay) => [overlay.id, overlay]),
  );
  const previousMap = new Map(
    previousList.map((overlay) => [overlay.id, overlay]),
  );
  const ids = new Set([...currentMap.keys(), ...previousMap.keys()]);

  return Array.from(ids).filter((id) => {
    return !_.isEqual(currentMap.get(id), previousMap.get(id));
  });
};

const getOverlaySelectionForUndoRedo = (
  currentState: RootState,
  previousState: RootState,
): OverlayInfo | null | undefined => {
  const currentList = currentState.undoable.present.overlays.list;
  const previousList = previousState.undoable.present.overlays.list;
  const changedIds = getChangedOverlayIds(currentList, previousList);

  if (changedIds.length === 0) return undefined;

  const currentSelectedId =
    currentState.undoable.present.overlay.selectedOverlay?.id;
  const previousSelectedId =
    previousState.undoable.present.overlay.selectedOverlay?.id;

  let targetId: string | undefined;

  if (changedIds.length === 1) {
    targetId = changedIds[0];
  } else if (currentSelectedId && changedIds.includes(currentSelectedId)) {
    targetId = currentSelectedId;
  } else if (previousSelectedId && changedIds.includes(previousSelectedId)) {
    targetId = previousSelectedId;
  } else {
    targetId =
      changedIds.find((id) =>
        currentList.some((overlay) => overlay.id === id),
      ) || changedIds[0];
  }

  const targetOverlay = currentList.find((overlay) => overlay.id === targetId);
  return targetOverlay || null;
};

/**
 * Serialize outputs created after the registry for `presentation/outputs`.
 *
 * Presentation content and independently staged content travel through the
 * normal publisher. Relationship IDs and held snapshots have one transaction
 * writer and are deliberately absent from this payload.
 */
const buildRemoteOutputs = (state: RootState) => {
  const knownOutputIds = new Set(
    (state.displayOutputs?.list ?? []).map((output) => output.id),
  );
  const outputs: Record<string, unknown> = {};
  for (const slot of Object.values(state.presentation.outputs)) {
    if (!knownOutputIds.has(slot.id)) continue;
    const mirrorSnapshot = slot.followingSnapshot;
    const mirrorSource = mirrorSnapshot ??
      (slot.followingOutputId
        ? state.presentation.outputs[slot.followingOutputId]
        : undefined);
    const hasMirrorRelation = Boolean(slot.followingOutputId);
    if (isBuiltInOutputId(slot.id)) {
      outputs[`${slot.id}/type`] = slot.type;
      outputs[`${slot.id}/stagedInfo`] = hasMirrorRelation ? slot.info : null;
      outputs[`${slot.id}/stagedPrevInfo`] = hasMirrorRelation ? slot.prevInfo : null;
      outputs[`${slot.id}/stagedBoardAliasId`] = hasMirrorRelation ? slot.boardAliasId : null;
      outputs[`${slot.id}/stagedItemContentBlocked`] = hasMirrorRelation ? slot.itemContentBlocked : null;
      outputs[`${slot.id}/stagedItemContentBlockedTime`] = hasMirrorRelation ? slot.itemContentBlockedTime ?? 0 : null;
      continue;
    }
    outputs[`${slot.id}/type`] = slot.type;
    const visibleInfo = mirrorSource?.info ?? slot.info;
    outputs[`${slot.id}/info`] = omitOverlayLanes(visibleInfo);
    outputs[`${slot.id}/stagedInfo`] = hasMirrorRelation ? slot.info : null;
    outputs[`${slot.id}/stagedPrevInfo`] = hasMirrorRelation ? slot.prevInfo : null;
    if (slot.type === "stream") {
      for (const lane of STREAM_OVERLAY_LANES) {
        const value = visibleInfo[lane];
        if (value !== undefined) outputs[`${slot.id}/${lane}`] = value;
      }
      outputs[`${slot.id}/itemContentBlocked`] = mirrorSource?.itemContentBlocked ?? slot.itemContentBlocked;
      outputs[`${slot.id}/itemContentBlockedTime`] =
        mirrorSource?.itemContentBlockedTime ?? slot.itemContentBlockedTime ?? 0;
    }
    if (supportsBoardTakeover(slot.type)) {
      outputs[`${slot.id}/boardAliasId`] = mirrorSource?.boardAliasId ?? slot.boardAliasId;
    }
    outputs[`${slot.id}/stagedBoardAliasId`] = hasMirrorRelation ? slot.boardAliasId : null;
    outputs[`${slot.id}/stagedItemContentBlocked`] = hasMirrorRelation ? slot.itemContentBlocked : null;
    outputs[`${slot.id}/stagedItemContentBlockedTime`] = hasMirrorRelation ? slot.itemContentBlockedTime ?? 0 : null;
  }
  return outputs;
};

/**
 * Last value this client published, per top-level key, keyed by scope.
 *
 * Reset when the church changes: a different church's node has never been
 * written by this client, so everything must go out again.
 */
const lastPublished = new Map<string, Map<string, string>>();
let lastPublishedChurchId: string | null = null;
let lastPublishedAuthorityRevision: number | null = null;

/** The subset of `payload` whose serialized value differs from our last write. */
const onlyChangedSincePublish = (
  scope: string,
  payload: Record<string, unknown>,
): Record<string, unknown> => {
  if (lastPublishedChurchId !== globalFireDbInfo.churchId) {
    lastPublished.clear();
    lastPublishedChurchId = globalFireDbInfo.churchId ?? null;
  }
  const authorityRevision = currentWriteAuthorityRevision();
  if (lastPublishedAuthorityRevision !== authorityRevision) {
    lastPublished.clear();
    lastPublishedAuthorityRevision = authorityRevision;
  }
  const seen = lastPublished.get(scope) ?? new Map<string, string>();
  lastPublished.set(scope, seen);

  const changed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    const serialized = JSON.stringify(value ?? null);
    if (seen.get(key) === serialized) continue;
    changed[key] = value;
  }
  return changed;
};

const markPresentationPublished = (
  scope: string,
  payload: Record<string, unknown>,
  churchId: string,
) => {
  if (globalFireDbInfo.churchId !== churchId) return;
  if (lastPublishedChurchId !== churchId) {
    lastPublished.clear();
    lastPublishedChurchId = churchId;
  }
  const authorityRevision = currentWriteAuthorityRevision();
  if (lastPublishedAuthorityRevision !== authorityRevision) {
    lastPublished.clear();
    lastPublishedAuthorityRevision = authorityRevision;
  }
  const seen = lastPublished.get(scope) ?? new Map<string, string>();
  lastPublished.set(scope, seen);
  for (const [key, value] of Object.entries(payload)) {
    seen.set(key, JSON.stringify(value ?? null));
  }
};

/** Forget what we published, so the next write republishes in full. */
export const resetPublishedPresentationCache = () => {
  lastPublished.clear();
  lastPublishedChurchId = null;
};

const createPresentationUpdate = (state: RootState) => {
  const {
    projectorInfo,
    monitorInfo,
    streamInfo,
    streamItemContentBlocked,
    streamItemContentBlockedTime,
    monitorBoardAliasId,
    projectorBoardAliasId,
  } = toLegacyPresentationShape(state.presentation);
  const projectorSlot = state.presentation.outputs.projector;
  const monitorSlot = state.presentation.outputs.monitor;
  const streamSlot = state.presentation.outputs.stream;
  const projectorSource = projectorSlot.followingSnapshot ??
    state.presentation.outputs[projectorSlot.followingOutputId];
  const monitorSource = monitorSlot.followingSnapshot ??
    state.presentation.outputs[monitorSlot.followingOutputId];
  const streamSource = streamSlot.followingSnapshot ??
    state.presentation.outputs[streamSlot.followingOutputId];
  const visibleProjectorInfo = projectorSource?.info ?? projectorInfo;
  const visibleMonitorInfo = monitorSource?.info ?? monitorInfo;
  const visibleStreamInfo = streamSource?.info ?? streamInfo;
  const visibleMonitorBoardAliasId = monitorSource?.boardAliasId ?? monitorBoardAliasId;
  const visibleProjectorBoardAliasId = projectorSource?.boardAliasId ?? projectorBoardAliasId;
  const visibleStreamItemContentBlocked = streamSource?.itemContentBlocked ?? streamItemContentBlocked;
  const visibleStreamItemContentBlockedTime = streamSource?.itemContentBlockedTime ?? streamItemContentBlockedTime;
  return {
    projectorInfo: visibleProjectorInfo,
    monitorInfo: visibleMonitorInfo,
    monitorBoardAliasId: visibleMonitorBoardAliasId,
    projectorBoardAliasId: visibleProjectorBoardAliasId,
    streamInfo: {
      displayType: visibleStreamInfo.displayType,
      time: visibleStreamInfo.time,
      slide: visibleStreamInfo.slide,
      timerId: visibleStreamInfo.timerId,
      name: visibleStreamInfo.name,
      type: visibleStreamInfo.type,
      slideIndex: visibleStreamInfo.slideIndex,
      slideCount: visibleStreamInfo.slideCount,
      localVideoInput: visibleStreamInfo.localVideoInput,
      videoPlayback: visibleStreamInfo.videoPlayback,
    },
    stream_itemContentBlocked: visibleStreamItemContentBlocked,
    stream_itemContentBlockedTime: visibleStreamItemContentBlockedTime,
    stream_bibleInfo: visibleStreamInfo.bibleDisplayInfo,
    stream_participantOverlayInfo: visibleStreamInfo.participantOverlayInfo,
    stream_stbOverlayInfo: visibleStreamInfo.stbOverlayInfo,
    stream_qrCodeOverlayInfo: visibleStreamInfo.qrCodeOverlayInfo,
    stream_imageOverlayInfo: visibleStreamInfo.imageOverlayInfo,
    stream_formattedTextDisplayInfo: visibleStreamInfo.formattedTextDisplayInfo,
    stream_boardPostStreamInfo: visibleStreamInfo.boardPostStreamInfo,
    outputs: buildRemoteOutputs(state),
  };
};

type PresentationUpdate = ReturnType<typeof createPresentationUpdate>;
type PresentationUpdatePatch = Partial<Omit<PresentationUpdate, "outputs">> & {
  outputs?: Record<string, unknown>;
};

/**
 * Presentation reducers use Immer, so unchanged nested slides and media keep
 * stable references. Compare only two object levels to avoid serializing large
 * slide payloads on the operator's synchronous dispatch path.
 */
const presentationValuesMatch = (
  left: unknown,
  right: unknown,
  depth = 2,
): boolean => {
  if (Object.is(left, right)) return true;
  if (
    depth === 0 ||
    !left ||
    !right ||
    typeof left !== "object" ||
    typeof right !== "object" ||
    Array.isArray(left) ||
    Array.isArray(right)
  ) {
    return false;
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const keys = Object.keys(leftRecord);
  return (
    keys.length === Object.keys(rightRecord).length &&
    keys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(rightRecord, key) &&
        (Object.is(leftRecord[key], rightRecord[key]) ||
          presentationValuesMatch(
            leftRecord[key],
            rightRecord[key],
            depth - 1,
          )),
    )
  );
};

const createPresentationUpdateDelta = (
  previousState: RootState,
  currentState: RootState,
): PresentationUpdatePatch => {
  const previous = createPresentationUpdate(previousState);
  const current = createPresentationUpdate(currentState);
  const delta: PresentationUpdatePatch = {};
  const previousValues = previous as Record<string, unknown>;
  const currentValues = current as Record<string, unknown>;

  for (const [key, value] of Object.entries(currentValues)) {
    if (key === "outputs") continue;
    if (!presentationValuesMatch(previousValues[key], value)) {
      (delta as Record<string, unknown>)[key] = value;
    }
  }

  const previousOutputs = previous.outputs;
  const currentOutputs = current.outputs;
  const changedOutputs: Record<string, unknown> = {};
  for (const key of new Set([
    ...Object.keys(previousOutputs),
    ...Object.keys(currentOutputs),
  ])) {
    if (!presentationValuesMatch(previousOutputs[key], currentOutputs[key])) {
      changedOutputs[key] = currentOutputs[key] ?? null;
    }
  }
  if (Object.keys(changedOutputs).length > 0) delta.outputs = changedOutputs;
  return delta;
};

const hasPresentationUpdateDelta = (delta: PresentationUpdatePatch) =>
  Object.keys(delta).some((key) =>
    key === "outputs"
      ? Object.keys(delta.outputs ?? {}).length > 0
      : true,
  );

const refreshPresentationUpdateDelta = (
  delta: PresentationUpdatePatch,
  current: PresentationUpdate,
): PresentationUpdatePatch => {
  const refreshed = Object.fromEntries(
    Object.keys(delta)
      .filter((key) => key !== "outputs")
      .map((key) => [key, current[key as keyof PresentationUpdate]]),
  ) as PresentationUpdatePatch;
  if (delta.outputs) {
    refreshed.outputs = Object.fromEntries(
      Object.keys(delta.outputs).map((outputId) => [
        outputId,
        current.outputs[outputId] ?? null,
      ]),
    );
  }
  return refreshed;
};

let pendingPresentationPublication:
  | {
      churchId: string | undefined;
      delta: PresentationUpdatePatch;
      triggerAction: string;
    }
  | undefined;

const queuePresentationPublication = (
  delta: PresentationUpdatePatch,
  triggerAction: string,
) => {
  if (!hasPresentationUpdateDelta(delta)) return false;
  const churchId = globalFireDbInfo.churchId;
  const previous = pendingPresentationPublication;
  const merged: PresentationUpdatePatch = {
    ...(previous?.churchId === churchId ? previous.delta : {}),
    ...delta,
  };
  if (previous?.churchId === churchId) {
    merged.outputs = {
      ...(previous.delta.outputs ?? {}),
      ...(delta.outputs ?? {}),
    };
    if (Object.keys(merged.outputs).length === 0) delete merged.outputs;
  }
  pendingPresentationPublication = {
    churchId,
    delta: merged,
    triggerAction,
  };
  return true;
};

const persistPresentationUpdateLocally = (
  state: RootState,
  presentationUpdate: PresentationUpdate,
  delta?: PresentationUpdatePatch,
) => {
  const { streamInfo } = toLegacyPresentationShape(state.presentation);
  const writeLocal = (
    key: keyof PresentationUpdate,
    storageKey: string,
    value: unknown,
  ) => {
    if (!delta || key in delta) {
      localStorage.setItem(storageKey, JSON.stringify(value));
    }
  };

  writeLocal("projectorInfo", "projectorInfo", presentationUpdate.projectorInfo);
  writeLocal("monitorInfo", "monitorInfo", presentationUpdate.monitorInfo);
  writeLocal(
    "monitorBoardAliasId",
    "monitorBoardAliasId",
    presentationUpdate.monitorBoardAliasId,
  );
  writeLocal(
    "projectorBoardAliasId",
    "projectorBoardAliasId",
    presentationUpdate.projectorBoardAliasId,
  );
  writeLocal("streamInfo", "streamInfo", streamInfo);
  writeLocal("stream_bibleInfo", "stream_bibleInfo", streamInfo.bibleDisplayInfo);
  writeLocal(
    "stream_participantOverlayInfo",
    "stream_participantOverlayInfo",
    streamInfo.participantOverlayInfo,
  );
  writeLocal("stream_stbOverlayInfo", "stream_stbOverlayInfo", streamInfo.stbOverlayInfo);
  writeLocal("stream_qrCodeOverlayInfo", "stream_qrCodeOverlayInfo", streamInfo.qrCodeOverlayInfo);
  writeLocal("stream_imageOverlayInfo", "stream_imageOverlayInfo", streamInfo.imageOverlayInfo);
  writeLocal(
    "stream_formattedTextDisplayInfo",
    "stream_formattedTextDisplayInfo",
    streamInfo.formattedTextDisplayInfo,
  );
  writeLocal("stream_boardPostStreamInfo", "stream_boardPostStreamInfo", streamInfo.boardPostStreamInfo);
  writeLocal(
    "stream_itemContentBlocked",
    "stream_itemContentBlocked",
    presentationUpdate.stream_itemContentBlocked,
  );

  if (!delta || delta.outputs) {
    const incomingOutputs = nestSlashPathOutputs(
      delta?.outputs ?? presentationUpdate.outputs,
    );
    let currentOutputs: Record<string, Record<string, unknown>> = {};
    try {
      currentOutputs = JSON.parse(localStorage.getItem("outputs") || "{}");
    } catch {
      currentOutputs = {};
    }
    const mergedOutputs = { ...currentOutputs };
    for (const [outputId, output] of Object.entries(incomingOutputs)) {
      mergedOutputs[outputId] = {
        ...(currentOutputs[outputId] ?? {}),
        ...(output as Record<string, unknown>),
      };
    }
    localStorage.setItem("outputs", JSON.stringify(mergedOutputs));
  }
};

type PresentationWrite = {
  firebaseDb: Database;
  authorityRevision: number;
  churchId: string;
  presentationUpdate: PresentationUpdate;
  delta?: PresentationUpdatePatch;
  triggerAction?: string;
  streamTransmitting: boolean;
  activeOverlayLanes: string[];
};

const PRESENTATION_WRITE_TIMEOUT_MS = 8_000;
const withPresentationWriteDeadline = <T>(promise: Promise<T>) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Presentation update timed out")),
      PRESENTATION_WRITE_TIMEOUT_MS,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

const getActiveOverlayLanes = (state: RootState) => {
  const { streamInfo } = toLegacyPresentationShape(state.presentation);
  return [
    hasParticipantOverlayData(streamInfo.participantOverlayInfo)
      ? "participant"
      : null,
    hasStbOverlayData(streamInfo.stbOverlayInfo) ? "stb" : null,
    hasQrOverlayData(streamInfo.qrCodeOverlayInfo) ? "qr" : null,
    hasImageOverlayData(streamInfo.imageOverlayInfo) ? "image" : null,
    hasBoardPostData(streamInfo.boardPostStreamInfo) ? "boardPost" : null,
  ].filter((lane): lane is string => lane !== null);
};

const commitPresentationUpdate = async (write: PresentationWrite) => {
  const firebaseDb = write.firebaseDb;
  const hasWriteAuthority = () =>
    globalFireDbInfo.db === firebaseDb &&
    globalFireDbInfo.churchId === write.churchId &&
    globalFireDbInfo.writeCapabilities.presentation &&
    currentWriteAuthorityRevision() === write.authorityRevision;
  if (!hasWriteAuthority()) return false;

  const presentationPath = getChurchDataPath(write.churchId, "presentation");
  if (!presentationPath) return false;
  const { outputs: fullRemoteOutputs, ...fullLegacyUpdate } =
    write.presentationUpdate;
  const delta = write.delta;
  const legacyUpdate = delta
    ? Object.fromEntries(
        Object.entries(delta).filter(([key]) => key !== "outputs"),
      )
    : fullLegacyUpdate;
  const remoteOutputs = delta
    ? (delta.outputs ?? {})
    : fullRemoteOutputs;
  try {
    const changedLegacy = onlyChangedSincePublish(
      "legacy",
      cleanObject(legacyUpdate) as Record<string, unknown>,
    );
    const changedOutputs = onlyChangedSincePublish(
      "outputs",
      cleanObject(remoteOutputs) as Record<string, unknown>,
    );
    const atomicPresentationUpdate: Record<string, unknown> = {
      ...changedLegacy,
      ...Object.fromEntries(
        Object.entries(changedOutputs).map(([key, value]) => [
          `outputs/${key}`,
          value,
        ]),
      ),
    };
    if (Object.keys(atomicPresentationUpdate).length > 0) {
      if (!hasWriteAuthority()) return false;
      await withPresentationWriteDeadline(
        Promise.resolve(
          update(ref(firebaseDb, presentationPath), atomicPresentationUpdate),
        ),
      );
      if (!hasWriteAuthority()) return false;
      if (Object.keys(changedLegacy).length > 0) {
        markPresentationPublished("legacy", changedLegacy, write.churchId);
      }
      if (Object.keys(changedOutputs).length > 0) {
        markPresentationPublished("outputs", changedOutputs, write.churchId);
      }
    }
  } catch (error) {
    const permissionDenied = isFirebasePermissionDenied(error);
    logFirebaseOperationFailure("presentation_sync", presentationPath, error, {
      churchId: write.churchId,
      permissionDenied,
      includesOverlayLanes: true,
      triggerAction: write.triggerAction || null,
      streamTransmitting: write.streamTransmitting,
      activeOverlayLanes: write.activeOverlayLanes,
    });
    throw error;
  }
  return true;
};

/** Clear a removed output's synced presentation state. */
export const clearRemoteOutputState = async (
  outputId: string,
  renderSettings?: MirrorRenderSettings,
) => {
  if (!globalFireDbInfo.writeCapabilities.presentation) return;
  const firebaseDb = globalFireDbInfo.db;
  const churchId = globalFireDbInfo.churchId;
  if (!firebaseDb || !churchId || !outputId) return;
  await clearRemoteOutputAndHoldFollowers(
    firebaseDb,
    churchId,
    outputId,
    renderSettings,
  );
};

/** Push current presentation (projector/monitor/stream) to Firebase + localStorage. */
export const writePresentationSnapshotToFirebase = async (
  state: RootState,
  triggerAction?: string,
  delta?: PresentationUpdatePatch,
) => {
  const presentationUpdate = createPresentationUpdate(state);
  persistPresentationUpdateLocally(state, presentationUpdate, delta);
  const activeOverlayLanes = getActiveOverlayLanes(state);
  const { isStreamTransmitting } = toLegacyPresentationShape(
    state.presentation,
  );
  const churchId = globalFireDbInfo.churchId;
  if (!globalFireDbInfo.writeCapabilities.presentation) return false;
  const firebaseDb = globalFireDbInfo.db;
  const authorityRevision = currentWriteAuthorityRevision();
  if (
    !firebaseDb ||
    globalFireDbInfo.isConnected === false ||
    !churchId
  ) {
    if (
      triggerAction &&
      STREAM_ACTIONS_REQUIRING_IMMEDIATE_DELIVERY.has(triggerAction)
    ) {
      console.error(
        "[firebase diagnostic]",
        JSON.stringify({
          event: "presentation_sync_write_unavailable",
          churchId: churchId || null,
          realtimeConnected: globalFireDbInfo.isConnected === true,
          triggerAction,
          streamTransmitting: isStreamTransmitting,
          activeOverlayLanes,
        }),
      );
    }
    return false;
  }
  return commitPresentationUpdate({
    firebaseDb,
    authorityRevision,
    churchId,
    presentationUpdate,
    delta,
    triggerAction,
    streamTransmitting: isStreamTransmitting,
    activeOverlayLanes,
  });
};

const STREAM_ACTIONS_REQUIRING_IMMEDIATE_DELIVERY = new Set([
  presentationSlice.actions.toggleStreamTransmitting.toString(),
  presentationSlice.actions.setTransmitToAll.toString(),
  presentationSlice.actions.updateStream.toString(),
  presentationSlice.actions.clearStream.toString(),
  presentationSlice.actions.clearStreamOverlaysOnly.toString(),
  presentationSlice.actions.updateBibleDisplayInfo.toString(),
  presentationSlice.actions.updateParticipantOverlayInfo.toString(),
  presentationSlice.actions.updateStbOverlayInfo.toString(),
  presentationSlice.actions.updateQrCodeOverlayInfo.toString(),
  presentationSlice.actions.updateImageOverlayInfo.toString(),
  presentationSlice.actions.updateFormattedTextDisplayInfo.toString(),
  presentationSlice.actions.updateBoardPostStreamInfo.toString(),
]);

const OVERLAY_ACTIONS_REQUIRING_IMMEDIATE_DELIVERY = new Set([
  presentationSlice.actions.updateParticipantOverlayInfo.toString(),
  presentationSlice.actions.updateStbOverlayInfo.toString(),
  presentationSlice.actions.updateQrCodeOverlayInfo.toString(),
  presentationSlice.actions.updateImageOverlayInfo.toString(),
  presentationSlice.actions.updateFormattedTextDisplayInfo.toString(),
  presentationSlice.actions.updateBoardPostStreamInfo.toString(),
  presentationSlice.actions.clearStreamOverlaysOnly.toString(),
]);

const reportPresentationDeliveryFailure = (triggerAction: string) => {
  if (!OVERLAY_ACTIONS_REQUIRING_IMMEDIATE_DELIVERY.has(triggerAction)) return;
  notifyPresentationSyncError(
    "Overlay update was not sent. Check your connection and try again.",
  );
};

const syncPresentationSnapshot = async (
  state: RootState,
  triggerAction: string,
  delta?: PresentationUpdatePatch,
) => {
  try {
    const delivered = await writePresentationSnapshotToFirebase(
      state,
      triggerAction,
      delta,
    );
    if (!delivered) reportPresentationDeliveryFailure(triggerAction);
    return delivered;
  } catch {
    // The write already emitted a structured diagnostic. Do not replay a
    // time-sensitive presentation action after the operator has moved on.
    reportPresentationDeliveryFailure(triggerAction);
    return false;
  }
};

let lastActionTime = 0;
let currentGroupId = 0;

const excludedActions: string[] = [
  itemSlice.actions.setItemIsLoading.toString(),
  itemSlice.actions.setSectionLoading.toString(),
  itemSlice.actions.setItemFormatting.toString(),
  itemSlice.actions.setSelectedSlide.toString(),
  slideNavigationSlice.actions.requestSelectedSlideNavigation.toString(),
  itemSlice.actions.setIsLyricsEditorOpen.toString(),
  itemSlice.actions.setHasPendingUpdate.toString(),
  itemSlice.actions.setRemoteUpdateReason.toString(),
  itemSlice.actions.forceUpdate.toString(),
  itemSlice.actions.markItemPersisted.toString(),
  itemSlice.actions.rebaseItemPersistence.toString(),
  itemSlice.actions.mergeRemoteItemUpdate.toString(),
  itemSlice.actions.bufferRemoteItemUpdate.toString(),
  itemSlice.actions.discardPendingRemoteItem.toString(),
  itemSlice.actions.applyPendingRemoteItem.toString(),
  itemSlice.actions.applyPersistedSongAudio.toString(),
  itemSlice.actions.setSelectedBox.toString(),
  itemSlice.actions.setActiveItem.toString(),
  itemSlice.actions.setActiveItemOccurrence.toString(),
  itemSlice.actions.clearTransientState.toString(),
  itemSlice.actions.clearUndoRedoTransientState.toString(),
  itemSlice.actions.toggleBackgroundTargetSlideId.toString(),
  itemSlice.actions.setBackgroundTargetSlideIds.toString(),
  itemSlice.actions.setBackgroundTargetRangeAnchorId.toString(),
  itemSlice.actions.setMobileBackgroundTargetSelectMode.toString(),
  itemSlice.actions.clearBackgroundTargetSelection.toString(),
  itemSlice.actions.clearBackgroundTargetSlideIdsOnly.toString(),
  itemSlice.actions.setRestoreFocusToBox.toString(),
  itemSlice.actions.setItemPersistenceError.toString(),
  itemSlice.actions.retryItemSave.toString(),
  overlaysSlice.actions.initiateOverlayList.toString(),
  overlaysSlice.actions.updateOverlayListFromRemote.toString(),
  overlaysSlice.actions.updateOverlaysByIdFromRemote.toString(),
  overlaysSlice.actions.setHasPendingUpdate.toString(),
  overlaysSlice.actions.forceUpdate.toString(),
  overlaysSlice.actions.updateInitialList.toString(),
  // Post-animation bookkeeping (marks rows as "seen" so they don't re-animate).
  // It must not create undo entries, or undo steps stop mapping to user actions.
  overlaysSlice.actions.addToInitialList.toString(),
  overlaysSlice.actions.mergeOverlayHistoryFromDb.toString(),
  overlaysSlice.actions.deleteOverlayHistoryEntry.toString(),
  overlaysSlice.actions.mergeOverlayIntoHistory.toString(),
  creditsSlice.actions.initiateCreditsList.toString(),
  creditsSlice.actions.initiateTransitionScene.toString(),
  creditsSlice.actions.initiateCreditsScene.toString(),
  creditsSlice.actions.initiateScheduleName.toString(),
  creditsSlice.actions.setIsInitialized.toString(),
  creditsSlice.actions.restoreCreditsAfterUndo.toString(),
  creditsSlice.actions.setOrderSaveFailed.toString(),
  creditsSlice.actions.retryCreditOrderSave.toString(),
  creditsSlice.actions.setUndoRedoSaveStatus.toString(),
  creditsSlice.actions.retryUndoRedoSave.toString(),
  creditsSlice.actions.initiateLiveCredits.toString(),
  creditsSlice.actions.updateCreditsListFromRemote.toString(),
  creditsSlice.actions.markStarterCreditsPersisted.toString(),
  creditsSlice.actions.updateLiveCreditsFromRemote.toString(),
  creditsSlice.actions.updateInitialList.toString(),
  creditsSlice.actions.setIsLoading.toString(),
  creditsSlice.actions.selectCredit.toString(),
  creditsSlice.actions.forceUpdate.toString(),
  creditsSlice.actions.initiateCreditsHistory.toString(),
  creditsSlice.actions.deleteCreditsHistoryEntry.toString(),
  itemListSlice.actions.initiateItemList.toString(),
  itemListSlice.actions.updateItemListFromRemote.toString(),
  itemListSlice.actions.setItemListIsLoading.toString(),
  itemListSlice.actions.setHasPendingUpdate.toString(),
  itemListSlice.actions.acknowledgeOutlineSave.toString(),
  overlaysSlice.actions.acknowledgeOutlineSave.toString(),
  setOutlineContentDatabase.toString(),
  itemListSlice.actions.forceUpdate.toString(),
  itemListSlice.actions.setActiveItemInList.toString(),
  itemListSlice.actions.setItemListLoadError.toString(),
  itemListSlice.actions.retryItemListLoad.toString(),
  itemListSlice.actions.setItemListIsRetrying.toString(),
  itemListSlice.actions.recordOutlineConflict.toString(),
  itemListSlice.actions.markItemListPersisted.toString(),
  itemListSlice.actions.failOutlineResolution.toString(),
  itemListsSlice.actions.initiateItemLists.toString(),
  itemListsSlice.actions.restorePendingRegistryChanges.toString(),
  itemListsSlice.actions.updateItemListsFromRemote.toString(),
  itemListsSlice.actions.setInitialItemList.toString(),
  itemListsSlice.actions.selectItemList.toString(),
  itemListsSlice.actions.setOutlineScope.toString(),
  itemListsSlice.actions.setRegistrySaveState.toString(),
  itemListsSlice.actions.retryRegistrySave.toString(),
  itemListsSlice.actions.keepRegistryChanges.toString(),
  preferencesSlice.actions.initiatePreferences.toString(),
  preferencesSlice.actions.setIsLoading.toString(),
  preferencesSlice.actions.setSelectedPreference.toString(),
  preferencesSlice.actions.setShouldShowItemEditor.toString(),
  preferencesSlice.actions.setOverlayControllerPanel.toString(),
  preferencesSlice.actions.setIsMediaExpanded.toString(),
  preferencesSlice.actions.increaseSlides.toString(),
  preferencesSlice.actions.decreaseSlides.toString(),
  preferencesSlice.actions.setSlides.toString(),
  preferencesSlice.actions.increaseSlidesMobile.toString(),
  preferencesSlice.actions.decreaseSlidesMobile.toString(),
  preferencesSlice.actions.setSlidesMobile.toString(),
  preferencesSlice.actions.increaseFormattedLyrics.toString(),
  preferencesSlice.actions.decreaseFormattedLyrics.toString(),
  preferencesSlice.actions.setFormattedLyrics.toString(),
  preferencesSlice.actions.increaseMediaItems.toString(),
  preferencesSlice.actions.decreaseMediaItems.toString(),
  preferencesSlice.actions.setMediaItems.toString(),
  preferencesSlice.actions.updatePreferencesFromRemote.toString(),
  preferencesSlice.actions.initiateQuickLinks.toString(),
  preferencesSlice.actions.forceUpdate.toString(),
  overlaySlice.actions.setIsOverlayLoading.toString(),
  overlaySlice.actions.setHasPendingUpdate.toString(),
  overlaySlice.actions.markOverlayDraftPending.toString(),
  overlaySlice.actions.clearOverlayDraftPending.toString(),
  overlaySlice.actions.forceUpdate.toString(),
  overlaySlice.actions.selectOverlay.toString(),
  overlaySlice.actions.markOverlayPersisted.toString(),
  overlaySlice.actions.bufferRemoteOverlayUpdate.toString(),
  overlaySlice.actions.discardPendingRemoteOverlay.toString(),
  overlaySlice.actions.applyPendingRemoteOverlay.toString(),
  timersSlice.actions.setShouldUpdateTimers.toString(),
  overlayTemplatesSlice.actions.initiateTemplates.toString(),
  overlayTemplatesSlice.actions.updateTemplatesFromRemote.toString(),
  overlayTemplatesSlice.actions.setIsLoading.toString(),
  overlayTemplatesSlice.actions.setHasPendingUpdate.toString(),
  overlayTemplatesSlice.actions.forceUpdate.toString(),
];

const excludedPrefixes = [
  "debouncedUpdate",
  "timers/",
  "allDocs/",
  "itemLibraryUi/",
  "presentation/",
];

const undoableReducers = undoable(
  combineReducers({
    item: itemSlice.reducer,
    overlay: overlaySlice.reducer,
    overlays: overlaysSlice.reducer,
    credits: creditsSlice.reducer,
    itemList: itemListSlice.reducer,
    itemLists: itemListsSlice.reducer,
    preferences: preferencesSlice.reducer,
    overlayTemplates: overlayTemplatesSlice.reducer,
    serviceTimes: serviceTimesSliceReducer,
  }),
  {
    groupBy: (action) => {
      // A credits intent owns one undo entry and is replayed independently of
      // unrelated Redux snapshots received between edits.
      if (action.type.startsWith("credits/")) return null;
      const now = Date.now();
      const timeSinceLastUpdate = now - lastActionTime;

      if (timeSinceLastUpdate < 500) {
        return currentGroupId;
      } else {
        currentGroupId = now;
        lastActionTime = now;
        return currentGroupId;
      }
    },
    filter: (action: Action) => {
      const isExcluded =
        excludedActions.includes(action.type) ||
        excludedPrefixes.some((prefix) => action.type.startsWith(prefix)) ||
        action.type === "SEED_UNDO_STATE" ||
        !hasFinishedInitialization;

      return !isExcluded;
    },
    syncFilter: true,
    limit: 100,
  },
);

const listenerMiddleware = createListenerMiddleware();

type ItemAutosaveDebounce = {
  timer: ReturnType<typeof setTimeout>;
  promise: Promise<void>;
  resolve: () => void;
  flush: () => void;
};

type PendingItemAutosave = {
  desired: ItemState;
  baseline: DBItem;
  database: NonNullable<typeof db>;
  owner: ReturnType<typeof getItemMutationOwner>;
  mutationVersion: number;
  recoveryRecordId?: string;
  recoveryState?: "interrupted" | "checkpoint-failed" | "needs-review" | "discard-failed" | "discarded";
  recoveryCheckpointRetryCount?: number;
};
const itemAutosaveDebounces = new Map<string, ItemAutosaveDebounce>();
const itemAutosaveWriteQueues = new Map<string, Promise<void>>();
const pendingItemAutosaves = new Map<string, PendingItemAutosave>();
const inFlightItemAutosaveDocuments = new Map<string, {
  document: DBItem;
  mutationVersion: number;
}>();
// A partially committed V2 autosave must finish before a coalesced newer
// autosave can use its original baseline. Keep that predecessor by owner/key.
const pendingSongV2WriteRecoveries = new Map<string, PendingItemAutosave>();
const queuedItemAutosaveRetries = new Set<string>();
let itemAutosaveMutationVersion = 0;
const explicitRemoteDecisionByItem = new Map<string, { version: number; discarding: boolean }>();
const songRecoveryCheckpointRetryTimers = new Map<string, {
  timer: ReturnType<typeof setTimeout>;
  mutationVersion: number;
  sessionToken: symbol;
}>();
const SONG_RECOVERY_CHECKPOINT_RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000] as const;

const clearSongRecoveryCheckpointRetry = (saveKey: string) => {
  const scheduled = songRecoveryCheckpointRetryTimers.get(saveKey);
  if (!scheduled) return;
  clearTimeout(scheduled.timer);
  songRecoveryCheckpointRetryTimers.delete(saveKey);
};

const retainInterruptedSongV2Autosave = (
  saveKey: string,
  pending: PendingItemAutosave,
  error: SongV2MutationNotAuthorizedError,
) => {
  if (error.recovery || pending.recoveryRecordId) {
    pendingSongV2WriteRecoveries.set(saveKey, pending);
  }
  const latestPending = pendingItemAutosaves.get(saveKey);
  if (latestPending?.mutationVersion === pending.mutationVersion) {
    pendingItemAutosaves.set(saveKey, {
      ...latestPending,
      recoveryState: "interrupted",
    });
  }
};
const retainSongV2AutosaveForReview = async (
  saveKey: string,
  pending: PendingItemAutosave,
) => {
  const wasRecovery = Boolean(
    pending.recoveryRecordId ||
    pendingSongV2WriteRecoveries.get(saveKey)?.mutationVersion === pending.mutationVersion,
  );
  if (!wasRecovery) return;
  const reviewed = { ...pending, recoveryState: "needs-review" as const };
  pendingSongV2WriteRecoveries.set(saveKey, reviewed);
  if (reviewed.recoveryRecordId && reviewed.owner) {
    await markSongV2AutosaveRecoveryNeedsReview(
      reviewed.recoveryRecordId,
      reviewed.owner,
    ).catch(error => console.error("Could not retain the song recovery for review", error));
  }
};
const pauseAuthorizationAutosaveRetry = (saveKey: string) => {
  const pending = pendingItemAutosaves.get(saveKey);
  if (pending?.recoveryState === "interrupted") {
    pendingItemAutosaves.set(saveKey, { ...pending, recoveryState: undefined });
  }
};

const retryPendingItemAutosave = createAction<{
  saveKey: string;
  mutationVersion: number;
  recovery: boolean;
}>("store/retryPendingItemAutosave");

const itemAutosaveKey = (item: ItemState) =>
  JSON.stringify([
    item.contentOwner?.scopeId ?? "legacy",
    item.contentOwner?.databaseKey ?? "",
    item.contentOwner?.churchId ?? "",
    item.contentOwner?.accountId ?? "",
    item._id,
    item.type,
  ]);

const logItemPersistence = (
  event: string,
  item: Pick<ItemState, "_id" | "type" | "contentOwner">,
  database: NonNullable<typeof db> | undefined,
  details: Record<string, unknown> = {},
) => {
  console.debug("[item persistence]", {
    event,
    itemId: item._id,
    itemType: item.type,
    churchId: item.contentOwner?.churchId,
    ownerScopeId: item.contentOwner?.scopeId,
    databaseKey: item.contentOwner?.databaseKey ?? database?.name,
    ...details,
  });
};

const scheduleItemAutosaveDebounce = (key: string) => {
  const previous = itemAutosaveDebounces.get(key);
  if (previous) {
    clearTimeout(previous.timer);
    previous.resolve();
  }

  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  const timer = setTimeout(resolve, 1500);
  const debounce: ItemAutosaveDebounce = {
    timer,
    promise,
    resolve,
    flush: () => {
      clearTimeout(timer);
      resolve();
    },
  };
  itemAutosaveDebounces.set(key, debounce);
  return debounce;
};

const cancelItemAutosaveDebounce = (key: string) => {
  const pending = itemAutosaveDebounces.get(key);
  if (!pending) return;
  clearTimeout(pending.timer);
  itemAutosaveDebounces.delete(key);
  pending.resolve();
};

const enqueueItemAutosaveWrite = <T,>(key: string, write: () => Promise<T>) => {
  const previous = itemAutosaveWriteQueues.get(key) ?? Promise.resolve();
  const queued = previous.catch(() => undefined).then(write);
  const settled = queued.then(() => undefined, () => undefined);
  itemAutosaveWriteQueues.set(key, settled);
  void settled.then(() => {
    if (itemAutosaveWriteQueues.get(key) === settled) {
      itemAutosaveWriteQueues.delete(key);
    }
  });
  return queued;
};

const autosaveBelongsToContentDatabase = (key: string, scopeId: string) => {
  try {
    return JSON.parse(key)[0] === scopeId;
  } catch {
    return false;
  }
};

const flushItemAutosavesForContentDatabase = async (scopeId: string) => {
  for (let attempts = 0; attempts < 100; attempts += 1) {
    for (const [key, debounce] of itemAutosaveDebounces) {
      if (autosaveBelongsToContentDatabase(key, scopeId)) debounce.flush();
    }

    // Let listener effects leave their debounce waits and enqueue Pouch writes.
    await Promise.resolve();
    const writes = [...itemAutosaveWriteQueues.entries()]
      .filter(([key]) => autosaveBelongsToContentDatabase(key, scopeId))
      .map(([, write]) => write);
    await Promise.all(writes);
    await Promise.resolve();

    const hasDebounces = [...itemAutosaveDebounces.keys()].some((key) =>
      autosaveBelongsToContentDatabase(key, scopeId),
    );
    const hasWrites = [...itemAutosaveWriteQueues.keys()].some((key) =>
      autosaveBelongsToContentDatabase(key, scopeId),
    );
    if (!hasDebounces && !hasWrites) return;
  }
};

// handle item updates
listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    if (retryPendingItemAutosave.match(action) || itemSlice.actions.retryItemSave.match(action)) return true;
    if (itemSlice.actions.markItemPersisted.match(action)) {
      const currentItem = (currentState as RootState).undoable.present.item;
      return !!currentItem.baseItem &&
        getItemPersistenceChanges(currentItem, currentItem.baseItem).length > 0 &&
        !isStoreResetAction(action);
    }
    // Audio is already persisted. Reconcile pending content intent without
    // scheduling another audio write or accepting a stale owner's result.
    if (itemSlice.actions.applyPersistedSongAudio.match(action)) {
      return (currentState as RootState).undoable.present.item !==
        (previousState as RootState).undoable.present.item;
    }
    if (itemSlice.actions.applyPendingRemoteItem.match(action)) {
      const previousItem = (previousState as RootState).undoable.present.item;
      return previousItem.pendingRemoteItem?._id === previousItem._id &&
        (currentState as RootState).undoable.present.item !== previousItem;
    }

    const excluded = isAnyOf(
      itemSlice.actions.setSelectedSlide,
      itemSlice.actions.setActiveItemOccurrence,
      itemSlice.actions.setSelectedBox,
      itemSlice.actions.setIsLyricsEditorOpen,
      itemSlice.actions.setItemIsLoading,
      itemSlice.actions.setSectionLoading,
      itemSlice.actions.setHasPendingUpdate,
      itemSlice.actions.setRemoteUpdateReason,
      // Reporting a failed save changes only status; it must not authorize a retry.
      itemSlice.actions.setItemPersistenceError,
      // Live timer ticks reconcile runtime state without creating authored item writes.
      // If an authored timer edit is pending, these echoes must not keep resetting its debounce.
      itemSlice.actions.syncLiveTimerInfo,
      itemSlice.actions.setItemFormatting,
      itemSlice.actions.clearTransientState,
      itemSlice.actions.markItemPersisted,
      itemSlice.actions.bufferRemoteItemUpdate,
      itemSlice.actions.discardPendingRemoteItem,
      itemSlice.actions.applyPendingRemoteItem,
    );
    const currentItem = (currentState as RootState).undoable.present.item;
    const previousItem = (previousState as RootState).undoable.present.item;
    if (isUndoRedoAction(action)) {
      return getItemPersistenceChanges(currentItem, previousItem as DBItem).length > 0 &&
        !!currentItem.hasPendingUpdate &&
        !isStoreResetAction(action);
    }
    const isExplicitPendingRetry =
      itemSlice.actions._updateSlides.match(action) &&
      !!currentItem.hasPendingUpdate;
    return (
      (currentItem !== previousItem || isExplicitPendingRetry) &&
      !excluded(action) &&
      !!currentItem.hasPendingUpdate &&
      !isStoreResetAction(action)
    );
  },

  effect: async (_action, listenerApi) => {
    if (itemSlice.actions.retryItemSave.match(_action)) {
      const activeItem = (listenerApi.getState() as RootState).undoable.present.item;
      const saveKey = itemAutosaveKey(activeItem);
      const pending = pendingItemAutosaves.get(saveKey);
      if (pending) requestPendingItemAutosaveRetry(saveKey, pending, false);
      return;
    }
    const retryRequest = retryPendingItemAutosave.match(_action) ? _action.payload : undefined;
    const retryPending = retryRequest
      ? retryRequest.recovery
        ? pendingSongV2WriteRecoveries.get(retryRequest.saveKey)
        : pendingItemAutosaves.get(retryRequest.saveKey)
      : undefined;
    const retryId = retryRequest
      ? `${retryRequest.saveKey}:${retryRequest.mutationVersion}:${retryRequest.recovery ? "recovery" : "pending"}`
      : undefined;
    if (retryRequest && (!retryPending || retryPending.mutationVersion !== retryRequest.mutationVersion)) {
      if (retryId) queuedItemAutosaveRetries.delete(retryId);
      return;
    }
    let state = listenerApi.getState() as RootState;
    let ownedSnapshot: ItemState | undefined;
    if (itemSlice.actions.setActiveItem.match(_action)) {
      state = listenerApi.getOriginalState() as RootState;
    }
    if (itemSlice.actions.applyOwnedContentUpdate.match(_action)) {
      ownedSnapshot = _action.payload.snapshot;
    }

    const isPersistedAudioUpdate =
      itemSlice.actions.applyPersistedSongAudio.match(_action);
    const item = retryPending?.desired ?? (isPersistedAudioUpdate
      ? (listenerApi.getState() as RootState).undoable.present.item
      : ownedSnapshot ?? state.undoable.present.item);
    const contentOwner = item.contentOwner;
    const owner = retryPending?.owner ?? getItemMutationOwner(item);
    const dbAtStart = retryPending?.database ?? (contentOwner
      ? getContentDatabaseForOwner(contentOwner) ??
        (contentOwner.scopeId === "unscoped" ? db : undefined)
      : db);
    const saveKey = retryRequest?.saveKey ?? itemAutosaveKey(item);
    const explicitRemoteDecisionVersionAtStart =
      explicitRemoteDecisionByItem.get(saveKey)?.version ?? 0;
    let priorPending = pendingItemAutosaves.get(saveKey);
    if (itemSlice.actions.applyPendingRemoteItem.match(_action)) {
      return;
    }

    if (itemSlice.actions.keepLocalItemChanges.match(_action)) {
      // The operator explicitly chose the retained local draft after review.
      // Its next authorized save replaces the durable recovery with the new
      // remote baseline and the chosen local content.
      const reviewedRecovery = pendingSongV2WriteRecoveries.get(saveKey);
      if (reviewedRecovery?.recoveryState === "needs-review" ||
        reviewedRecovery?.recoveryState === "discard-failed" ||
        reviewedRecovery?.recoveryState === "discarded") {
        priorPending ??= reviewedRecovery;
        pendingSongV2WriteRecoveries.delete(saveKey);
      }
    }

    if (isPersistedAudioUpdate) {
      cancelItemAutosaveDebounce(saveKey);
      if (!priorPending) return;
    }

    const baseline = retryPending?.baseline ?? (itemSlice.actions.keepLocalItemChanges.match(_action)
      ? item.baseItem
      : isPersistedAudioUpdate
        ? item.baseItem ?? priorPending?.baseline
      : priorPending?.baseline ?? item.baseItem);
    const database = retryPending?.database ?? dbAtStart ?? priorPending?.database;
    if (!database || !baseline) return;

    const mutationVersion = retryPending?.mutationVersion ?? ++itemAutosaveMutationVersion;
    const nextPending: PendingItemAutosave = retryPending ?? {
      desired: item,
      baseline,
      database,
      owner,
      mutationVersion,
      recoveryState: priorPending?.recoveryState === "interrupted"
        ? "interrupted" : undefined,
      recoveryRecordId: priorPending?.recoveryRecordId,
      recoveryCheckpointRetryCount: 0,
    };
    if (
      isPersistedAudioUpdate &&
      getItemPersistenceChanges(item, baseline).length === 0
    ) {
      pendingItemAutosaves.delete(saveKey);
      listenerApi.dispatch(
        itemSlice.actions.setHasPendingUpdate(false),
      );
      return;
    }
    if (!retryRequest) {
      clearSongRecoveryCheckpointRetry(saveKey);
      pendingItemAutosaves.set(saveKey, nextPending);
    }

    if (retryRequest) {
      cancelItemAutosaveDebounce(saveKey);
    } else if (itemSlice.actions.setActiveItem.match(_action)) {
      cancelItemAutosaveDebounce(saveKey);
    } else {
      const debounce = scheduleItemAutosaveDebounce(saveKey);
      await debounce.promise;
      if (itemAutosaveDebounces.get(saveKey) !== debounce) return;
      itemAutosaveDebounces.delete(saveKey);
    }

    await enqueueItemAutosaveWrite(saveKey, async () => {
      const pendingForLock = retryPending ?? pendingItemAutosaves.get(saveKey);
      const performWrite = async () => {
        let currentPending = retryPending ?? pendingItemAutosaves.get(saveKey);
        if (currentPending?.mutationVersion !== mutationVersion) return;
        if (!retryRequest && pendingSongV2WriteRecoveries.has(saveKey)) return;
        if (retryRequest && !retryRequest.recovery &&
          pendingItemAutosaves.get(saveKey)?.mutationVersion !== mutationVersion) return;
        if (retryRequest?.recovery &&
          pendingSongV2WriteRecoveries.get(saveKey)?.mutationVersion !== mutationVersion) return;
        if (
          (retryRequest?.recovery || currentPending.recoveryState === "interrupted") &&
          (!currentPending.owner || !songRecoveryIsReadyForOwner(currentPending.owner, currentPending.database))
        ) return;
        const operationIsRetained = () => retryRequest?.recovery
          ? pendingSongV2WriteRecoveries.get(saveKey)?.mutationVersion === mutationVersion
          : pendingItemAutosaves.get(saveKey)?.mutationVersion === mutationVersion;
        const desired = currentPending.desired;
        const writeBaseline = currentPending.baseline;
        const writeDatabase = currentPending.database;
        const writeChurchId = globalFireDbInfo.churchId;
        const writeSessionToken = getContentDatabaseSessionToken(writeDatabase.name);
        const writeContentOwner = desired.contentOwner;
        const operationIsNotExplicitlyDiscarded = () => {
          const decision = explicitRemoteDecisionByItem.get(saveKey);
          return decision?.discarding !== true &&
            (decision?.version ?? 0) === explicitRemoteDecisionVersionAtStart;
        };
        const readCurrentGenericItem = () => writeDatabase.get<DBItem>(desired._id);
        const writeMutationGuard = createSongV2MutationGuard(
          writeDatabase,
          writeContentOwner,
          writeChurchId,
          writeSessionToken,
          operationIsRetained,
          operationIsNotExplicitlyDiscarded,
        );
        const snapshot = writeBaseline.docType === "song-v2-root"
          ? await loadSongV2Snapshot(writeDatabase, desired._id) : undefined;
        let db_item: DBItem = snapshot?.hydrated ?? await loadItemWithSongHydration(writeDatabase, desired._id);
        if (!operationIsRetained()) return;
        const changedFields = getItemPersistenceChanges(desired, writeBaseline);
        const conflicts = getItemPersistenceConflicts(
          desired,
          writeBaseline,
          db_item,
        );
        if (conflicts.length > 0) {
          await retainSongV2AutosaveForReview(saveKey, currentPending);
          pauseAuthorizationAutosaveRetry(saveKey);
          const latestState = listenerApi.getState() as RootState;
          const activeItem = latestState.undoable.present.item;
          if (
            sameItemMutationOwner(
              getItemMutationOwner(activeItem),
              getItemMutationOwner(desired),
            )
          ) {
            listenerApi.dispatch(itemSlice.actions.bufferRemoteItemUpdate(db_item));
            if (writeBaseline.docType === "song-v2-root") {
              listenerApi.dispatch(itemSlice.actions.setRemoteUpdateReason("song-content-conflict"));
            }
          }
          return;
        }

        const alreadyCommittedGenericIntent = desired.type !== "song" &&
          changedFields.length > 0 && changedFields.every((field) =>
            _.isEqual(db_item[field], desired[field]),
          );
        if (changedFields.length === 0 || alreadyCommittedGenericIntent) {
          const latestState = listenerApi.getState() as RootState;
          const activeItem = latestState.undoable.present.item;
          if (
            sameItemMutationOwner(
              getItemMutationOwner(activeItem),
              getItemMutationOwner(desired),
            )
          ) {
            listenerApi.dispatch(itemSlice.actions.markItemPersisted(db_item, desired));
          }
          if (pendingItemAutosaves.get(saveKey)?.mutationVersion === mutationVersion) {
            pendingItemAutosaves.delete(saveKey);
            clearSongRecoveryCheckpointRetry(saveKey);
          }
          const newerPending = pendingItemAutosaves.get(saveKey);
          if (!newerPending || newerPending.mutationVersion <= mutationVersion) {
            if (currentPending.recoveryRecordId && currentPending.owner) {
              await deleteSongV2AutosaveRecovery(
                currentPending.recoveryRecordId,
                currentPending.owner,
              ).catch(error => console.error("Could not clear the completed song recovery", error));
              if (
                pendingSongV2WriteRecoveries.get(saveKey)?.recoveryRecordId === currentPending.recoveryRecordId
              ) pendingSongV2WriteRecoveries.delete(saveKey);
            }
          }
          return;
        }

        const updatedAt = new Date().toISOString();
        const nextItem: DBItem = {
          ...db_item,
          ...(Object.fromEntries(
            changedFields.map((field) => [field, desired[field]]),
          ) as Partial<DBItem>),
          updatedAt,
        };
        const isSongV2Write = nextItem.type === "song" && (
          writeBaseline.docType === "song-v2-root" ||
          db_item.docType === "song-v2-root"
        );
        const durableOwner = currentPending.owner;
        if (
          isSongV2Write &&
          durableOwner &&
          durableOwner.scopeId !== "unscoped" &&
          durableOwner.accountId
        ) {
          const recoveryRecordId = currentPending.recoveryRecordId ??
            createSongV2AutosaveRecoveryId(durableOwner, desired._id);
          try {
            // Durable intent is captured before the writer can commit its first
            // slide, arrangement, or root document. The guard is checked at the
            // local checkpoint boundary and again before the physical writer.
            if (!writeMutationGuard()) {
              if (!operationIsRetained()) return;
              throw new SongV2MutationNotAuthorizedError();
            }
            const checkpointStored = await putSongV2AutosaveRecovery({
              id: recoveryRecordId,
              owner: durableOwner,
              itemId: desired._id,
              desired: currentPending.desired,
              baseline: writeBaseline,
              mutationVersion,
              status: "pending",
            });
            if (!checkpointStored) {
              const discarded = {
                ...currentPending,
                recoveryRecordId: undefined,
                recoveryState: "discarded" as const,
              };
              if (
                pendingSongV2WriteRecoveries.get(saveKey)?.recoveryRecordId === recoveryRecordId
              ) pendingSongV2WriteRecoveries.delete(saveKey);
              if (pendingItemAutosaves.get(saveKey)?.mutationVersion === mutationVersion) {
                pendingItemAutosaves.set(saveKey, discarded);
              }
              return;
            }
            currentPending = {
              ...currentPending,
              recoveryRecordId,
              recoveryState: undefined,
              recoveryCheckpointRetryCount: 0,
            };
            if (retryRequest?.recovery) {
              pendingSongV2WriteRecoveries.set(saveKey, currentPending);
            } else if (pendingItemAutosaves.get(saveKey)?.mutationVersion === mutationVersion) {
              pendingItemAutosaves.set(saveKey, currentPending);
            }
            if (!writeMutationGuard()) {
              if (!operationIsRetained()) return;
              throw new SongV2MutationNotAuthorizedError();
            }
          } catch (error) {
            if (isSongV2MutationNotAuthorizedError(error)) {
              if (operationIsNotExplicitlyDiscarded()) {
                retainInterruptedSongV2Autosave(saveKey, currentPending, error);
              }
              return;
            }
            // Do not start a multi-document save if its restart recovery record
            // could not be committed. The editor keeps the pending draft visible.
            console.error("Could not persist Song V2 autosave recovery", error);
            let failedPending: PendingItemAutosave | undefined;
            const latestPending = pendingItemAutosaves.get(saveKey);
            if (latestPending?.mutationVersion === mutationVersion) {
              failedPending = { ...latestPending, recoveryState: "checkpoint-failed" };
              pendingItemAutosaves.set(saveKey, failedPending);
            }
            const latestRecovery = pendingSongV2WriteRecoveries.get(saveKey);
            if (latestRecovery?.mutationVersion === mutationVersion) {
              failedPending = { ...latestRecovery, recoveryState: "checkpoint-failed" };
              pendingSongV2WriteRecoveries.set(saveKey, failedPending);
            }
            if (failedPending) scheduleSongRecoveryCheckpointRetry(saveKey, failedPending);
            return;
          }
        }
        let result: { rev: string } = { rev: db_item._rev! };
        try {
          if (nextItem.type === "song") {
            const authoredBaseline = writeBaseline;
            const usesV2Baseline = authoredBaseline?.docType === "song-v2-root";
            const saveArgs = [
              writeDatabase,
              nextItem,
              usesV2Baseline
                ? authoredBaseline
                : db_item.docType === "song-v2-root" ? undefined : db_item,
            ] as const;
            const trackLegacySongEcho = !usesV2Baseline && db_item.docType !== "song-v2-root";
            if (trackLegacySongEcho) inFlightItemAutosaveDocuments.set(saveKey, {
              document: nextItem,
              mutationVersion,
            });
            try {
              db_item = snapshot
                ? await saveSong(...saveArgs, undefined, snapshot, writeMutationGuard)
                : await saveSong(...saveArgs, undefined, undefined, writeMutationGuard);
            } finally {
              if (trackLegacySongEcho &&
                inFlightItemAutosaveDocuments.get(saveKey)?.mutationVersion === mutationVersion) {
                inFlightItemAutosaveDocuments.delete(saveKey);
              }
            }
            result = { rev: db_item._rev! };
          } else {
            const maxRevisionRaceRetries = 3;
            let committed = false;
            for (let attempt = 0; attempt <= maxRevisionRaceRetries; attempt += 1) {
              if (!operationIsRetained()) return;
              const candidate: DBItem = {
                ...db_item,
                ...(Object.fromEntries(
                  changedFields.map((field) => [field, desired[field]]),
                ) as Partial<DBItem>),
              };
              const audited = applyPouchAudit(db_item, {
                ...candidate,
                // Keep a legacy creation date unknown; when it exists, only the
                // saved document may supply the original value.
                createdAt: db_item.createdAt ?? candidate.createdAt,
                updatedAt: new Date().toISOString(),
              }, {
                // Doc came from db.get — always an update (legacy rows may lack createdAt).
                isNew: false,
              });
              inFlightItemAutosaveDocuments.set(saveKey, {
                document: audited,
                mutationVersion,
              });
              try {
                result = await writeDatabase.put(audited);
                if (inFlightItemAutosaveDocuments.get(saveKey)?.mutationVersion === mutationVersion) {
                  inFlightItemAutosaveDocuments.delete(saveKey);
                }
                db_item = { ...audited, _rev: result.rev };
                committed = true;
                break;
              } catch (error) {
                if (inFlightItemAutosaveDocuments.get(saveKey)?.mutationVersion === mutationVersion) {
                  inFlightItemAutosaveDocuments.delete(saveKey);
                }
                if ((error as { status?: number })?.status !== 409) throw error;
                logItemPersistence("revision_race", desired, writeDatabase, {
                  baseRevision: writeBaseline._rev,
                  attemptedRevision: audited._rev,
                  attempt: attempt + 1,
                  changedFields,
                });
                const latestItem = await readCurrentGenericItem();
                if (!operationIsRetained()) return;

                const latestConflicts = getItemPersistenceConflicts(
                  desired,
                  writeBaseline,
                  latestItem,
                );
                if (latestConflicts.length > 0) {
                  logItemPersistence("remote_content_conflict", desired, writeDatabase, {
                    baseRevision: writeBaseline._rev,
                    remoteRevision: latestItem._rev,
                    changedFields: latestConflicts,
                  });
                  const activeItem = (listenerApi.getState() as RootState).undoable.present.item;
                  if (sameItemMutationOwner(
                    getItemMutationOwner(activeItem),
                    getItemMutationOwner(desired),
                  )) listenerApi.dispatch(itemSlice.actions.bufferRemoteItemUpdate(latestItem));
                  return;
                }
                db_item = latestItem;
                if (changedFields.every((field) => _.isEqual(latestItem[field], desired[field]))) {
                  // Another writer already committed this exact authored intent.
                  result = { rev: latestItem._rev! };
                  committed = true;
                  break;
                }
                if (attempt === maxRevisionRaceRetries) {
                  logItemPersistence("revision_retry_exhausted", desired, writeDatabase, {
                    latestRevision: latestItem._rev,
                    attempts: attempt + 1,
                    changedFields,
                  });
                  throw error;
                }
              }
            }
            if (!committed) return;
          }
        } catch (error) {
          const errorName = error instanceof Error ? error.name : "";
          const isSongV2ContentConflict = errorName === "SongV2ConcurrentEditError" ||
            ((error as { status?: number })?.status === 409 && writeBaseline.docType === "song-v2-root");
          const isSongV2VersionTransition = errorName === "SongV2VersionTransitionError";
          const isSongV2Conflict = error instanceof Error && (
            isSongV2ContentConflict || isSongV2VersionTransition
          );
          if (((error as { status?: number })?.status === 409 && desired.type === "song") || isSongV2Conflict) {
            if (currentPending.recoveryRecordId) {
              await retainSongV2AutosaveForReview(saveKey, currentPending);
            }
            pauseAuthorizationAutosaveRetry(saveKey);
            const latest = (await loadItemWithSongHydration(
              writeDatabase,
              desired._id,
            )
              .catch(() => null)) as DBItem | null;
            const latestState = listenerApi.getState() as RootState;
            const activeItem = latestState.undoable.present.item;
            if (
              latest &&
              sameItemMutationOwner(
                getItemMutationOwner(activeItem),
                getItemMutationOwner(desired),
              )
            ) {
              listenerApi.dispatch(itemSlice.actions.bufferRemoteItemUpdate(latest));
              if (isSongV2VersionTransition) {
                listenerApi.dispatch(itemSlice.actions.setRemoteUpdateReason("song-version-transition"));
              } else if (isSongV2ContentConflict) {
                listenerApi.dispatch(itemSlice.actions.setRemoteUpdateReason("song-content-conflict"));
              }
            }
            if (isSongV2Conflict || isSongV2ContentConflict) {
              console.error("Could not save active song draft", error);
              return;
            }
          }
          if (isSongV2MutationNotAuthorizedError(error)) {
            if (operationIsNotExplicitlyDiscarded()) {
              retainInterruptedSongV2Autosave(saveKey, currentPending, error);
            }
            return;
          }
          throw error;
        }
        db_item = { ...db_item, _rev: result.rev };

        // Accepted input can still be in the component formatting debounce.
        // Materialize it before deciding whether this acknowledgment is current.
        flushPendingItemMutations(currentPending.owner);
        const pendingAfterWrite = pendingItemAutosaves.get(saveKey);
        if (pendingAfterWrite?.mutationVersion === mutationVersion) {
          pendingItemAutosaves.delete(saveKey);
          clearSongRecoveryCheckpointRetry(saveKey);
        } else if (
          pendingAfterWrite &&
          pendingAfterWrite.mutationVersion > mutationVersion
        ) {
          pendingItemAutosaves.set(saveKey, {
            ...pendingAfterWrite,
            // Acknowledge only what this write changed. A newer edit may still
            // compare unrelated fields against an older remote document.
            baseline: {
              ...pendingAfterWrite.baseline,
              ...Object.fromEntries(changedFields.map((field) => [field,
                db_item.docType === "song-v2-root" ? desired[field] : db_item[field]])),
            },
          });
          if (retryRequest?.recovery) {
            requestPendingItemAutosaveRetry(saveKey, pendingItemAutosaves.get(saveKey)!, false);
          }
        }

        if (
          pendingAfterWrite?.mutationVersion === mutationVersion &&
          currentPending.recoveryRecordId &&
          currentPending.owner
        ) {
          await deleteSongV2AutosaveRecovery(
            currentPending.recoveryRecordId,
            currentPending.owner,
          ).catch(error => console.error("Could not clear the completed song recovery", error));
          if (
            pendingSongV2WriteRecoveries.get(saveKey)?.recoveryRecordId === currentPending.recoveryRecordId
          ) pendingSongV2WriteRecoveries.delete(saveKey);
        }

        // A newer intent/remote decision owns publication too. Do not broadcast
        // the older document after its acknowledgment has been superseded.
        if (pendingAfterWrite?.mutationVersion !== mutationVersion) return;
        const latestState = listenerApi.getState() as RootState;
        const activeItem = latestState.undoable.present.item;
        const isSameActiveOwner = sameItemMutationOwner(
            getItemMutationOwner(activeItem),
            getItemMutationOwner(desired),
          );
        if (isSameActiveOwner) {
          listenerApi.dispatch(itemSlice.actions.markItemPersisted(db_item, desired));
        }

        const activeDatabaseOwner = getActiveContentDatabaseOwner();
        const stillInOriginalDatabase = !contentOwner ||
          contentOwner.scopeId === "unscoped"
          ? db === writeDatabase
          : activeDatabaseOwner?.scopeId === contentOwner.scopeId &&
            activeDatabaseOwner.databaseKey === contentOwner.databaseKey &&
            activeDatabaseOwner.churchId === contentOwner.churchId;
        if (!stillInOriginalDatabase) return;

        const cacheDoc = db_item.type === "song" ? songToLibraryProjection(db_item) : db_item;
        listenerApi.dispatch(allDocsSlice.actions.applyItemDocumentChange({ id: cacheDoc._id, doc: cacheDoc }));
        if (!isSameActiveOwner) return;
        safePostMessage({
          type: "update",
          data: {
            docs: db_item.type === "song" ? songToLibraryProjection(db_item) : db_item,
            hostId: globalHostId,
          },
        });
      };
      if (pendingForLock?.owner && pendingForLock.desired.docType === "song-v2-root") {
        let acquiredLock = false;
        try {
          await withSongV2AutosaveLock(
            pendingForLock.desired._id,
            pendingForLock.database.name,
            () => {
              acquiredLock = true;
              return performWrite();
            },
          );
        } catch (error) {
          if (acquiredLock) throw error;
          console.error("Could not acquire the Song V2 write lock", error);
          const latestPending = pendingItemAutosaves.get(saveKey);
          const latestRecovery = pendingSongV2WriteRecoveries.get(saveKey);
          const failed = latestRecovery?.mutationVersion === mutationVersion
            ? { ...latestRecovery, recoveryState: "checkpoint-failed" as const }
            : latestPending?.mutationVersion === mutationVersion
              ? { ...latestPending, recoveryState: "checkpoint-failed" as const }
              : undefined;
          if (failed) {
            if (latestRecovery?.mutationVersion === mutationVersion) {
              pendingSongV2WriteRecoveries.set(saveKey, failed);
            }
            if (latestPending?.mutationVersion === mutationVersion) {
              pendingItemAutosaves.set(saveKey, failed);
            }
            scheduleSongRecoveryCheckpointRetry(saveKey, failed);
          }
        }
      } else {
        await performWrite();
      }
    }).catch((error: unknown) => {
      const latestPending = pendingItemAutosaves.get(saveKey);
      if (latestPending?.mutationVersion === mutationVersion) {
        const activeItem = (listenerApi.getState() as RootState).undoable.present.item;
        const changedFields = getItemPersistenceChanges(latestPending.desired, latestPending.baseline);
        logItemPersistence("write_failed", latestPending.desired, latestPending.database, {
          baseRevision: latestPending.baseline._rev,
          changedFields,
          mutationVersion,
          errorName: error instanceof Error ? error.name : "unknown",
          status: (error as { status?: number })?.status,
        });
        if (
          latestPending.desired.docType !== "song-v2-root" &&
          sameItemMutationOwner(
            getItemMutationOwner(activeItem),
            latestPending.owner,
          )
        ) listenerApi.dispatch(itemSlice.actions.setItemPersistenceError(mutationVersion));
      } else {
        logItemPersistence("superseded_write_failed", nextPending.desired, nextPending.database, {
          mutationVersion,
          errorName: error instanceof Error ? error.name : "unknown",
          status: (error as { status?: number })?.status,
        });
      }
    }).finally(() => {
      if (retryId) queuedItemAutosaveRetries.delete(retryId);
      listenerApi.dispatch(bibleCleanupOpportunity({}));
    });
  },
});

export type SongV2DocumentChange = {
  songId: string;
  libraryChanged: boolean;
  /** Captured at the replication boundary so a delayed event cannot target a new DB. */
  database?: PouchDB.Database;
  owner?: ItemContentOwner | null;
  sessionToken?: symbol | null;
};
export const songV2DocumentsChanged = createAction<SongV2DocumentChange[]>("songV2/documentsChanged");
type SongRefreshRequest = SongV2DocumentChange & { database: PouchDB.Database; owner: ItemContentOwner | null };
const songRefreshes = new Map<string, SongRefreshRequest>();
const inFlightSongSnapshots = new Map<string, Promise<Awaited<ReturnType<typeof loadSongV2Snapshot>>>>();
listenerMiddleware.startListening({
  actionCreator: songV2DocumentsChanged,
  effect: async (action, api) => {
    const activeItem = (api.getState() as RootState).undoable.present.item;
    const slideOnlySongIds = [...new Set(action.payload
      .filter((change) => !change.libraryChanged)
      .map((change) => change.songId))];
    if (slideOnlySongIds.length) api.dispatch(allDocsSlice.actions.invalidateSongContents(slideOnlySongIds));
    if (activeItem.type !== "song" || !activeItem._id) return;
    const activeChanges = action.payload.filter((change) => change.songId === activeItem._id);
    await Promise.all(activeChanges.map(async (change) => {
      const database = change.database ?? db;
      if (!database || db !== database) return;
      const ownerWasCaptured = change.owner !== undefined;
      const sessionWasCaptured = change.sessionToken !== undefined;
      const databaseOwner = ownerWasCaptured ? change.owner ?? null : getActiveContentDatabaseOwner();
      if (databaseOwner && getContentDatabaseForOwner(databaseOwner) !== database) return;
      const sessionToken = change.sessionToken !== undefined
        ? change.sessionToken ?? null
        : getContentDatabaseSessionToken(database.name);
      const key = JSON.stringify([databaseOwner?.scopeId ?? "unscoped", change.songId]);
      const request: SongRefreshRequest = {
        ...change,
        database,
        owner: databaseOwner,
        ...(sessionWasCaptured ? { sessionToken } : {}),
      };
      songRefreshes.set(key, request);
      await api.delay(50);
      const ownerIsCurrent = () => {
        if (db !== database) return false;
        const currentOwner = getActiveContentDatabaseOwner();
        if (databaseOwner) {
          if (!currentOwner || currentOwner.scopeId !== databaseOwner.scopeId ||
            currentOwner.databaseKey !== databaseOwner.databaseKey ||
            currentOwner.churchId !== databaseOwner.churchId ||
            getContentDatabaseForOwner(currentOwner) !== database ||
            (databaseOwner.churchId && globalFireDbInfo?.churchId !== databaseOwner.churchId)) return false;
        } else if (currentOwner) return false;
        return getContentDatabaseSessionToken(database.name) === sessionToken;
      };
      const stillCurrent = () => ownerIsCurrent() && songRefreshes.get(key) === request;
      if (!stillCurrent()) return;
      const itemAtStart = (api.getState() as RootState).undoable.present.item;
      if (itemAtStart._id !== change.songId || itemAtStart.type !== "song") return;
      const itemOwner = getItemMutationOwner(itemAtStart);
      try {
        const pendingSnapshot = inFlightSongSnapshots.get(key);
        if (pendingSnapshot) await pendingSnapshot.catch(() => undefined);
        if (!stillCurrent()) return;
        const snapshotPromise = loadSongV2Snapshot(database, change.songId);
        inFlightSongSnapshots.set(key, snapshotPromise);
        let snapshot: Awaited<ReturnType<typeof loadSongV2Snapshot>>;
        try {
          snapshot = await snapshotPromise;
        } finally {
          if (inFlightSongSnapshots.get(key) === snapshotPromise) inFlightSongSnapshots.delete(key);
        }
        if (!stillCurrent()) return;
        const current = (api.getState() as RootState).undoable.present.item;
        if (current._id !== change.songId || !sameItemMutationOwner(itemOwner, getItemMutationOwner(current))) return;
        if (current.baseItem !== itemAtStart.baseItem) {
          api.dispatch(songV2DocumentsChanged([{ ...change, libraryChanged: request.libraryChanged }]));
          return;
        }
        if (!snapshot) return;
        if (itemDocMatchesEditorState(snapshot.hydrated, current) ||
          (current.baseItem && itemDocMatchesEditorState(current.baseItem, snapshot.hydrated as ItemState))) return;
        // The reducer/middleware protects pending component input as well as
        // Redux drafts. Clean editors adopt through their existing UI handler.
        api.dispatch(itemSlice.actions.bufferRemoteItemUpdate(snapshot.hydrated));
      } catch (error) {
        console.error("Could not refresh changed v2 song", change.songId, error);
      } finally {
        if (songRefreshes.get(key) === request) songRefreshes.delete(key);
      }
    }));
  },
});

// Durable cache events update the editor through the existing draft/conflict checks.
const listenerAdoptedActiveItemActions = new WeakSet<object>();
const findCachedItemDocument = (state: RootState, id: string) =>
  state.allDocs.allSongDocs.find((document) => document._id === id) ??
  state.allDocs.allFreeFormDocs.find((document) => document._id === id) ??
  state.allDocs.allTimerDocs.find((document) => document._id === id) ??
  state.allDocs.allBibleDocs.find((document) => document._id === id) ??
  state.allDocs.allServiceTimeDocs.find((document) => document._id === id);

listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    if (listenerAdoptedActiveItemActions.has(action)) {
      listenerAdoptedActiveItemActions.delete(action);
      return false;
    }
    if (itemSlice.actions.setActiveItem.match(action) ||
      allDocsSlice.actions.hydrateItemCache.match(action)) return true;

    const current = currentState as RootState;
    const previous = previousState as RootState;
    const activeId = current.undoable.present.item._id;
    if (!activeId) return false;
    const changesMentionActiveItem = allDocsSlice.actions.applyItemDocumentChange.match(action)
      ? action.payload.id === activeId
      : allDocsSlice.actions.applyItemDocumentChanges.match(action)
        ? action.payload.some((change) => change.id === activeId)
        : false;
    if (changesMentionActiveItem) return true;
    if (allDocsSlice.actions.updateAllSongDocs.match(action)) {
      return current.undoable.present.item.type === "song" &&
        current.allDocs.allSongDocs !== previous.allDocs.allSongDocs &&
        (findCachedItemDocument(current, activeId)?._id === activeId ||
          findCachedItemDocument(previous, activeId)?._id === activeId);
    }
    return false;
  },
  effect: async (action, listenerApi) => {
    const state = listenerApi.getState() as RootState;
    const previousState = listenerApi.getOriginalState() as RootState;
    let currentItem = state.undoable.present.item;
    const { _id: activeId, listId } = currentItem;
    if (!activeId) return;

    const { allSongDocs, allFreeFormDocs, allTimerDocs, allBibleDocs, allServiceTimeDocs } =
      state.allDocs;
    const {
      allSongDocs: previousSongDocs,
      allFreeFormDocs: previousFreeFormDocs,
      allTimerDocs: previousTimerDocs,
      allBibleDocs: previousBibleDocs,
      allServiceTimeDocs: previousServiceTimeDocs,
    } = previousState.allDocs;
    let doc =
      allSongDocs.find((d) => d._id === activeId) ??
      allFreeFormDocs.find((d) => d._id === activeId) ??
      allTimerDocs.find((d) => d._id === activeId) ??
      allBibleDocs.find((d) => d._id === activeId) ??
      allServiceTimeDocs.find((d) => d._id === activeId);
    const selectingItem = itemSlice.actions.setActiveItem.match(action);
    const previousDoc =
      previousSongDocs.find((d) => d._id === activeId) ??
      previousFreeFormDocs.find((d) => d._id === activeId) ??
      previousTimerDocs.find((d) => d._id === activeId) ??
      previousBibleDocs.find((d) => d._id === activeId) ??
      previousServiceTimeDocs.find((d) => d._id === activeId);
    const cacheChangedActiveItem = (allDocsSlice.actions.applyItemDocumentChange.match(action) &&
      action.payload.id === activeId) ||
      (allDocsSlice.actions.applyItemDocumentChanges.match(action) &&
        action.payload.some((change) => change.id === activeId));
    const cacheHydrated = allDocsSlice.actions.hydrateItemCache.match(action);
    if (doc) {
      if (!selectingItem && !cacheChangedActiveItem && !cacheHydrated &&
        doc.docType !== "song-v2-root" && _.isEqual(doc, previousDoc)) {
        return;
      }

      if (doc.docType === "song-v2-root") {
        const selectionHasHydratedContent = selectingItem &&
          currentItem.arrangements?.some((arrangement) => arrangement.slides?.length);
        if (selectionHasHydratedContent) {
          // Selection may already carry an exact-loaded song. Keep that content
          // instead of replacing it with a stale allDocs projection.
          doc = currentItem;
        } else {
          if (!db) return;
          try {
            const projection = doc;
            const database = db;
            const snapshot = await loadSongV2Snapshot(database, activeId);
            doc = snapshot.hydrated;
            const latest = listenerApi.getState() as RootState;
            const latestItem = latest.undoable.present.item;
            if (db !== database || latestItem._id !== activeId || latestItem.listId !== listId ||
              latestItem.baseItem !== currentItem.baseItem ||
              latest.allDocs.allSongDocs.find((song) => song._id === activeId) !== projection) return;
            currentItem = latestItem;
          } catch (error) {
            console.error("Could not refresh active v2 song", error);
            return;
          }
        }
      }

      const refreshOwner = getItemMutationOwner(currentItem);
      flushPendingItemMutations(refreshOwner);
      currentItem = (listenerApi.getState() as RootState).undoable.present.item;
      if (!sameItemMutationOwner(refreshOwner, getItemMutationOwner(currentItem))) return;

      if (doc.docType !== "song-v2-root" &&
        (selectingItem || cacheChangedActiveItem || cacheHydrated || doc._rev !== currentItem.baseItem?._rev)) {
        const database = refreshOwner
          ? getContentDatabaseForOwner(refreshOwner)
          : db;
        if (database) {
          try {
            // The cache only forwards PouchDB changes. Confirm the event's
            // revision against the current winning document; historical losing
            // leaves do not change editor eligibility.
            const stored = await database.get<DBItem>(activeId);
            const latestState = listenerApi.getState() as RootState;
            const latestItem = latestState.undoable.present.item;
            const cachedDoc = [
              ...latestState.allDocs.allSongDocs,
              ...latestState.allDocs.allFreeFormDocs,
              ...latestState.allDocs.allTimerDocs,
              ...latestState.allDocs.allBibleDocs,
              ...latestState.allDocs.allServiceTimeDocs,
            ].find((entry) => entry._id === activeId);
            if (
              !sameItemMutationOwner(refreshOwner, getItemMutationOwner(latestItem)) ||
              latestItem !== currentItem ||
              latestItem.baseItem !== currentItem.baseItem ||
              cachedDoc?._rev !== doc._rev ||
              stored._rev !== doc._rev
            ) return;
            doc = stored;
          } catch (error) {
            logItemPersistence("revision_check_failed", currentItem, database, {
              revision: doc._rev,
              errorName: error instanceof Error ? error.name : "unknown",
              status: (error as { status?: number })?.status,
            });
          }
        }
      }

      const isSongV2Document = currentItem.docType === "song-v2-root" ||
        doc.docType === "song-v2-root";
      const acknowledgedBaseline = !isSongV2Document
        ? pendingItemAutosaves.get(itemAutosaveKey(currentItem))?.baseline
        : undefined;
      const comparisonBaseline = acknowledgedBaseline ?? currentItem.baseItem;
      const docMatchesBase = !!comparisonBaseline &&
        itemDocsMatchPersistedContent(
          doc,
          comparisonBaseline,
        );
      const docMatchesCurrent = itemDocMatchesEditorState(doc, currentItem);
      const inFlightSave = inFlightItemAutosaveDocuments.get(itemAutosaveKey(currentItem));
      if (inFlightSave && itemDocsMatchPersistedContent(doc, inFlightSave.document)) {
        logItemPersistence("local_save_echo", currentItem, db ?? undefined, {
          revision: doc._rev,
          mutationVersion: inFlightSave.mutationVersion,
        });
        return;
      }
      const shouldBufferRemote =
        !!(currentItem.hasPendingUpdate || currentItem.hasRemoteUpdate || currentItem.isLyricsEditorOpen) &&
        !docMatchesBase;

      if (shouldBufferRemote) {
        if (docMatchesCurrent) {
          return;
        }
        const authoredBaseline = comparisonBaseline;
        const localChanges = authoredBaseline
          ? getItemPersistenceChanges(currentItem, authoredBaseline)
          : [];
        const conflicts = authoredBaseline
          ? getItemPersistenceConflicts(currentItem, authoredBaseline, doc)
          : ["unknown-baseline"];
        if (!isSongV2Document && conflicts.length === 0 && localChanges.length > 0 &&
          authoredBaseline && !currentItem.hasRemoteUpdate) {
          const saveKey = itemAutosaveKey(currentItem);
          const pending = pendingItemAutosaves.get(saveKey);
          if (pending) pendingItemAutosaves.set(saveKey, { ...pending, baseline: doc });
          logItemPersistence("remote_non_overlapping_merge", currentItem, db ?? pending?.database, {
            previousRevision: authoredBaseline._rev,
            remoteRevision: doc._rev,
          });
          listenerApi.dispatch(itemSlice.actions.mergeRemoteItemUpdate({
            document: doc,
            authoredBaseline,
          }));
          return;
        }
        if (!currentItem.pendingRemoteItem ||
          !itemDocsMatchPersistedContent(doc, currentItem.pendingRemoteItem)) {
          logItemPersistence("remote_content_conflict", currentItem, db ?? undefined, {
            baseRevision: currentItem.baseItem?._rev,
            remoteRevision: doc._rev,
            changedFields: conflicts,
          });
          listenerApi.dispatch(itemSlice.actions.bufferRemoteItemUpdate(doc));
        }
        return;
      }

      if (docMatchesBase || docMatchesCurrent) {
        // A winner can advance only audit metadata while retaining the saved
        // content. Move the clean editor baseline to that revision without
        // creating an authored undo step or another database write.
        if (currentItem.type !== "song" && !currentItem.hasPendingUpdate &&
          currentItem.baseItem && doc._rev !== currentItem.baseItem._rev) {
          listenerApi.dispatch(itemSlice.actions.markItemPersisted(doc, currentItem));
        }
        return;
      }

      // Preserve UI state when syncing active item from remote (DB docs don't carry slide/box selection).
      const arrIndex = Math.min(
        currentItem.selectedArrangement ?? doc.selectedArrangement ?? 0,
        Math.max(0, (doc.arrangements?.length ?? 1) - 1),
      );
      const slideCount =
        doc.type === "song" && doc.arrangements?.length
          ? (doc.arrangements[arrIndex]?.slides?.length ??
            doc.slides?.length ??
            0)
          : (doc.slides?.length ?? 0);
      const adoptHydratedItem = itemSlice.actions.setActiveItem({
          ...doc,
          listId,
          selectedSlide: Math.min(
            currentItem.selectedSlide ?? 0,
            Math.max(0, slideCount - 1),
          ),
          selectedBox: currentItem.selectedBox ?? 1,
          selectedArrangement: arrIndex,
        });
      listenerAdoptedActiveItemActions.add(adoptHydratedItem);
      listenerApi.dispatch(adoptHydratedItem);
    }
  },
});

listenerMiddleware.startListening({
  predicate: (_, current, previous) =>
    (current as RootState).allDocs.allTimerDocs !== (previous as RootState).allDocs.allTimerDocs,
  effect: (_, listenerApi) => {
    const documents = (listenerApi.getState() as RootState).allDocs.allTimerDocs;
    const previousState = listenerApi.getOriginalState() as RootState;
    const timersFromDocs = documents
      .map((doc) => {
        if (!doc.timerInfo) return undefined;
        return {
          ...doc.timerInfo,
          id: doc.timerInfo.id || doc._id,
          name: doc.timerInfo.name || doc.name,
        };
      })
      .filter((timer): timer is TimerInfo => timer !== undefined);
    const knownDocIds = Array.from(
      new Set([
        ...previousState.allDocs.allTimerDocs.map((doc) => doc._id),
        ...documents.map((doc) => doc._id),
      ]),
    );

    listenerApi.dispatch(
      reconcileTimersFromDocs({ timers: timersFromDocs, knownDocIds }),
    );
  },
});

// When opening a timer item, ensure its timer is in the timers slice (for Demo and when timer was created elsewhere)
listenerMiddleware.startListening({
  actionCreator: itemSlice.actions.setActiveItem,
  effect: (action, listenerApi) => {
    const state = listenerApi.getState() as RootState;
    const item = state.undoable.present.item;
    if (item.type !== "timer" || !item.timerInfo) return;
    listenerApi.dispatch(
      syncTimers([
        {
          ...item.timerInfo,
          id: item.timerInfo.id || item._id,
          name: item.timerInfo.name || item.name,
        },
      ]),
    );
  },
});

listenerMiddleware.startListening({
  predicate: isAnyOf(
    timersSlice.actions.updateTimer,
    timersSlice.actions.updateTimerColor,
  ),
  effect: (action, listenerApi) => {
    const state = listenerApi.getState() as RootState;
    const item = state.undoable.present.item;
    if (item.type !== "timer" || !item.timerInfo) return;

    const activeTimerId = item.timerInfo.id || item._id;
    const updatedTimerId = (action.payload as { id?: string })?.id;
    if (!updatedTimerId || updatedTimerId !== activeTimerId) return;

    const timer = state.timers.timers.find((t) => t.id === activeTimerId);
    if (!timer) return;

    listenerApi.dispatch(itemSlice.actions._updateTimerInfo(timer));
  },
});

listenerMiddleware.startListening({
  predicate: isAnyOf(
    timersSlice.actions.addTimer,
    timersSlice.actions.syncTimers,
    timersSlice.actions.updateTimerFromRemote,
    timersSlice.actions.tickTimers,
  ),
  effect: (_action, listenerApi) => {
    const state = listenerApi.getState() as RootState;
    const item = state.undoable.present.item;
    if (item.type !== "timer" || !item.timerInfo) return;

    const activeTimerId = item.timerInfo.id || item._id;
    const timer = state.timers.timers.find((t) => t.id === activeTimerId);
    if (!timer) return;

    listenerApi.dispatch(itemSlice.actions.syncLiveTimerInfo(timer));
  },
});

const pendingBibleCleanupByDatabase = new WeakMap<object, Set<string>>();
const inFlightOutlinePersistenceByDatabase = new WeakMap<object, number>();
const activeOutlineSaveIntents = new Map<string, {
  token: symbol;
  outlineId?: string;
  items: ServiceItem[];
}>();
const bibleCleanupOpportunity = createAction<{ immediate?: boolean }>(
  "bibleCleanup/opportunity",
);
const INITIAL_BIBLE_RECONCILIATION_DELAY_MS = 1500;
type BibleCleanupSessionState = {
  status: "pending" | "complete";
  notBefore: number;
};
const bibleCleanupSessions = new WeakMap<object, Map<symbol, BibleCleanupSessionState>>();
const dueBibleCleanupRetries = new WeakMap<object, Set<symbol>>();

const noteRemovedBibleOutlineItem = (
  database: object | undefined,
  outlineId: string | undefined,
  previousItems: Array<{ _id: string; type?: string }>,
  nextItems: Array<{ _id: string; type?: string }>,
) => {
  if (!database || !outlineId) return;
  const nextBibleIds = new Set(
    nextItems.filter((item) => item.type === "bible").map((item) => item._id),
  );
  const removedBible = previousItems.some(
    (item) => item.type === "bible" && !nextBibleIds.has(item._id),
  );
  if (!removedBible) return;
  const pending = pendingBibleCleanupByDatabase.get(database) ?? new Set<string>();
  pending.add(outlineId);
  pendingBibleCleanupByDatabase.set(database, pending);
};

const hasPendingBibleCleanup = (database: object, outlineId: string) =>
  pendingBibleCleanupByDatabase.get(database)?.has(outlineId) ?? false;

const beginOutlinePersistence = (database: object) => {
  inFlightOutlinePersistenceByDatabase.set(
    database,
    (inFlightOutlinePersistenceByDatabase.get(database) ?? 0) + 1,
  );
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = inFlightOutlinePersistenceByDatabase.get(database) ?? 0;
    if (count <= 1) inFlightOutlinePersistenceByDatabase.delete(database);
    else inFlightOutlinePersistenceByDatabase.set(database, count - 1);
  };
};

const isOutlinePersistenceIdle = (database: object) =>
  (inFlightOutlinePersistenceByDatabase.get(database) ?? 0) === 0;

const getBibleCleanupSessionStates = (database: object) => {
  const sessions = bibleCleanupSessions.get(database) ?? new Map();
  bibleCleanupSessions.set(database, sessions);
  return sessions;
};

const getDueBibleCleanupRetries = (database: object) => {
  const due = dueBibleCleanupRetries.get(database) ?? new Set<symbol>();
  dueBibleCleanupRetries.set(database, due);
  return due;
};

const scheduleBibleCleanupAttempt = (
  database: PouchDB.Database,
  sessionToken: symbol,
  cacheSession: number,
  delayMs: number,
) => {
  scheduleBibleItemCleanupRetry(database, sessionToken, delayMs, () => {
    const currentState = store.getState() as RootState;
    if (
      db !== database ||
      getContentDatabaseSessionToken(database.name) !== sessionToken ||
      currentState.allDocs.session !== cacheSession
    ) {
      return;
    }
    getDueBibleCleanupRetries(database).add(sessionToken);
    store.dispatch(bibleCleanupOpportunity({ immediate: true }));
  });
};

listenerMiddleware.startListening({
  actionCreator: bibleCleanupOpportunity,
  effect: async (action, listenerApi) => {
    const database = db;
    if (!database) return;

    const sessionStates = getBibleCleanupSessionStates(database);
    const dueRetries = getDueBibleCleanupRetries(database);
    const sessionToken = getContentDatabaseSessionToken(database.name);
    for (const staleToken of sessionStates.keys()) {
      if (staleToken === sessionToken) continue;
      cancelBibleItemCleanupRetry(database, staleToken);
      sessionStates.delete(staleToken);
      dueRetries.delete(staleToken);
    }
    if (
      !sessionToken ||
      !hasSuccessfulInitialContentReplication(database.name, sessionToken)
    ) {
      return;
    }

    const stateAtStart = listenerApi.getState() as RootState;
    if (
      !stateAtStart.allDocs.isInitialized ||
      stateAtStart.allDocs.error !== null
    ) {
      if (sessionToken) {
        cancelBibleItemCleanupRetry(database, sessionToken);
        sessionStates.delete(sessionToken);
        dueRetries.delete(sessionToken);
      }
      return;
    }

    let sessionState = sessionStates.get(sessionToken);
    if (!sessionState) {
      sessionState = {
        status: "pending",
        notBefore: Date.now() + INITIAL_BIBLE_RECONCILIATION_DELAY_MS,
      };
      sessionStates.set(sessionToken, sessionState);
      scheduleBibleCleanupAttempt(
        database,
        sessionToken,
        stateAtStart.allDocs.session,
        INITIAL_BIBLE_RECONCILIATION_DELAY_MS,
      );
    }

    const pendingOutlineCleanup =
      (pendingBibleCleanupByDatabase.get(database)?.size ?? 0) > 0;
    const retryIsDue = dueRetries.has(sessionToken);
    if (
      sessionState.status === "complete" &&
      !pendingOutlineCleanup &&
      !retryIsDue
    ) {
      return;
    }
    if (
      !retryIsDue &&
      !action.payload.immediate &&
      Date.now() < sessionState.notBefore
    ) {
      return;
    }

    const cacheSession = stateAtStart.allDocs.session;
    const cacheChangeVersion = stateAtStart.allDocs.changeVersion;
    let cleanupWasBlockedByOutlinePersistence = false;
    const bibleCleanupStartedAt = performance.now();
    const cleanupResult = await deleteUnusedBibleItems({
      db: database,
      bibleItems: stateAtStart.allDocs.allBibleDocs,
      canRun: () => {
        const currentState = listenerApi.getState() as RootState;
        const currentPresent = currentState.undoable.present;
        const syncStatus = currentState.servicePlanningImport.sync.status;
        const hasPendingWrites =
          currentPresent.item.hasPendingUpdate ||
          currentPresent.itemList.hasPendingUpdate ||
          hasPendingOutlineDraftsForDatabase(currentPresent.itemList.pendingByOutline, database) ||
          Object.values(currentState.autosaveIndicator.debouncedSaveDepth).some(
            (depth) => depth > 0,
          ) ||
          itemAutosaveDebounces.size > 0 ||
          itemAutosaveWriteQueues.size > 0 ||
          pendingItemAutosaves.size > 0;
        const presenceScope = getControllerPresenceScope(
          globalFireDbInfo.churchId,
          globalFireDbInfo.database,
        );
        const outlinePersistenceIdle = isOutlinePersistenceIdle(database);
        if (!outlinePersistenceIdle) {
          cleanupWasBlockedByOutlinePersistence = true;
        }
        return (
          db === database &&
          getContentDatabaseSessionToken(database.name) === sessionToken &&
          hasSuccessfulInitialContentReplication(database.name, sessionToken) &&
          currentState.allDocs.isInitialized &&
          currentState.allDocs.error === null &&
          currentState.allDocs.session === cacheSession &&
          currentState.allDocs.changeVersion === cacheChangeVersion &&
          currentPresent.itemList.isInitialized &&
          currentPresent.itemLists.isInitialized &&
          !hasPendingWrites &&
          outlinePersistenceIdle &&
          syncStatus !== "running" &&
          syncStatus !== "cancelling" &&
          isContentReplicationIdle(database.name) &&
          isBibleDocumentActivityIdle(database.name) &&
          globalFireDbInfo.isConnected === true &&
          isOnlyActiveController(presenceScope, globalHostId) &&
          !listenerApi.signal.aborted
        );
      },
    });
    recordStartupAggregate("post-replication-maintenance", {
      bibleCleanupRuns: 1,
      bibleCleanupDurationMs: performance.now() - bibleCleanupStartedAt,
      bibleDocumentsConsidered: stateAtStart.allDocs.allBibleDocs.length,
      bibleDocumentsDeleted: cleanupResult?.deleted ?? 0,
      bibleCleanupSafetyBlocked: cleanupResult === null ? 1 : 0,
    });

    if (db !== database || getContentDatabaseSessionToken(database.name) !== sessionToken) {
      return;
    }
    if (cleanupResult === null) {
      // A persistence completion can dispatch while an earlier cleanup attempt
      // is still unwinding. Recheck after that attempt releases its per-db guard.
      if (
        cleanupWasBlockedByOutlinePersistence &&
        isOutlinePersistenceIdle(database) &&
        !listenerApi.signal.aborted
      ) {
        listenerApi.dispatch(bibleCleanupOpportunity({ immediate: true }));
      }
      return;
    }

    sessionState.status = "complete";
    pendingBibleCleanupByDatabase.delete(database);
    dueRetries.delete(sessionToken);
    if (cleanupResult.retryAfterMs !== null) {
      scheduleBibleCleanupAttempt(
        database,
        sessionToken,
        cacheSession,
        cleanupResult.retryAfterMs,
      );
    } else {
      cancelBibleItemCleanupRetry(database, sessionToken);
    }
  },
});

const isBibleCleanupNonCacheAction = isAnyOf(
  allDocsSlice.actions.resetItemCache,
  allDocsSlice.actions.setItemCacheError,
  itemSlice.actions.setHasPendingUpdate,
  itemSlice.actions.markItemPersisted,
  itemListSlice.actions.initiateItemList,
  itemListSlice.actions.setIsInitialized,
  itemListSlice.actions.setHasPendingUpdate,
  itemListsSlice.actions.initiateItemLists,
  itemListsSlice.actions.setIsInitialized,
  autosaveIndicatorSlice.actions.endKeyedDebouncedSave,
  servicePlanningImportSlice.actions.completeServicePlanningSync,
  servicePlanningImportSlice.actions.failServicePlanningSync,
  servicePlanningImportSlice.actions.finishServicePlanningSyncCancellation,
  servicePlanningImportSlice.actions.clearServicePlanningSyncState,
);

listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    if (isBibleCleanupNonCacheAction(action)) return true;
    if (allDocsSlice.actions.hydrateItemCache.match(action)) return true;

    const hasBibleEntry = (state: RootState, id: string) =>
      state.allDocs.allBibleDocs.some((document) => document._id === id);
    const current = currentState as RootState;
    const previous = previousState as RootState;
    if (allDocsSlice.actions.applyItemDocumentChange.match(action)) {
      return action.payload.doc?.type === "bible" ||
        hasBibleEntry(previous, action.payload.id) || hasBibleEntry(current, action.payload.id);
    }
    if (allDocsSlice.actions.applyItemDocumentChanges.match(action)) {
      if (action.payload.some((change) => change.doc?.type === "bible")) return true;
      const bibleIds = new Set([
        ...previous.allDocs.allBibleDocs.map((document) => document._id),
        ...current.allDocs.allBibleDocs.map((document) => document._id),
      ]);
      return action.payload.some((change) => bibleIds.has(change.id));
    }
    return false;
  },
  effect: (_action, listenerApi) => {
    listenerApi.dispatch(bibleCleanupOpportunity({}));
  },
});

// handle ItemList updates
listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    const state = (currentState as RootState).undoable.present.itemList;
    const previous = (previousState as RootState).undoable.present.itemList;
    const outlineOwnerChanged = state.outlineOwnerKey !== previous.outlineOwnerKey;
    const savingOutgoingOutline = !isStoreResetAction(action) &&
      (outlineOwnerChanged || itemListsSlice.actions.selectItemList.match(action)) &&
      previous.isInitialized && previous.hasPendingUpdate;
    // Don't save until initialization is complete
    if (!state.isInitialized && !savingOutgoingOutline) return false;

    const itemListChanged = !_.isEqual(
      (currentState as RootState).undoable.present.itemList.list,
      (previousState as RootState).undoable.present.itemList.list,
    );
    const selectedId = (currentState as RootState).undoable.present.itemLists.selectedList?._id;
    const hasOutlineConflict = Boolean(
      selectedId && state.remoteConflicts?.[selectedId] &&
      !state.remoteConflicts[selectedId].resolutionChoice,
    );
    const restoringDraft = itemListSlice.actions.initiateItemList.match(action) && state.hasPendingUpdate;
    const rebasingPendingIntent = itemListSlice.actions.updateItemListFromRemote.match(action) &&
      previous.hasPendingUpdate && state.hasPendingUpdate;
    const resolvingConflict = itemListSlice.actions.resolveOutlineConflict.match(action) &&
      action.payload.outlineId === selectedId &&
      state.hasPendingUpdate &&
      Boolean(state.remoteConflicts?.[action.payload.outlineId]?.resolutionChoice);
    const activeSaveIntent = state.outlineOwnerKey
      ? activeOutlineSaveIntents.get(state.outlineOwnerKey)
      : undefined;
    const hasCurrentSaveIntent = Boolean(
      activeSaveIntent &&
      activeSaveIntent.outlineId === selectedId &&
      _.isEqual(activeSaveIntent.items, state.list),
    );
    const restoringSavedIntent = itemListSlice.actions.markItemListPersisted.match(action) &&
      state.hasPendingUpdate && !hasCurrentSaveIntent;
    const authoredMutation = isAnyOf(
      itemListSlice.actions.updateItemList,
      itemListSlice.actions.moveItemListRows,
      itemListSlice.actions.removeItemFromList,
      itemListSlice.actions.removeItemsFromList,
      itemListSlice.actions.removeItemFromListById,
      itemListSlice.actions.addItemToItemList,
      itemListSlice.actions.ensureCanvaItemInItemList,
      itemListSlice.actions.attachCloudCopyToLocalImageInItemList,
      itemListSlice.actions.updateLocalImageReferenceInItemList,
    )(action) || action.type === "@@redux-undo/UNDO" || action.type === "@@redux-undo/REDO";
    const explicitRetry = itemListSlice.actions.forceUpdate.match(action) && state.hasPendingUpdate;
    const outgoingHasConflict = Boolean(
      (previousState as RootState).undoable.present.itemLists.selectedList?._id &&
      (previousState as RootState).undoable.present.itemList.remoteConflicts?.[
        (previousState as RootState).undoable.present.itemLists.selectedList!._id
      ] && !(previousState as RootState).undoable.present.itemList.remoteConflicts[
        (previousState as RootState).undoable.present.itemLists.selectedList!._id
      ].resolutionChoice,
    );
    if (
      itemListChanged &&
      !outlineOwnerChanged &&
      authoredMutation &&
      !isStoreResetAction(action)
    ) {
      const currentPresent = (currentState as RootState).undoable.present;
      const previousPresent = (previousState as RootState).undoable.present;
      noteRemovedBibleOutlineItem(
        db,
        currentPresent.itemLists.selectedList?._id ??
          previousPresent.itemLists.selectedList?._id,
        previousPresent.itemList.list,
        currentPresent.itemList.list,
      );
    }
    const hasPendingAuthoredIntent = state.isInitialized && state.hasPendingUpdate &&
      !hasOutlineConflict && !isStoreResetAction(action) &&
      (authoredMutation || explicitRetry || restoringDraft || rebasingPendingIntent ||
        restoringSavedIntent || resolvingConflict);
    return Boolean(hasPendingAuthoredIntent || (savingOutgoingOutline && !outgoingHasConflict));
  },

  effect: async (action, listenerApi) => {
    const originalPresent = (listenerApi.getOriginalState() as RootState).undoable.present;
    const isSavingOutgoingOutline = originalPresent.itemList.outlineOwnerKey !==
      (listenerApi.getState() as RootState).undoable.present.itemList.outlineOwnerKey &&
      originalPresent.itemList.hasPendingUpdate && originalPresent.itemList.isInitialized;
    const intentPresent = isSavingOutgoingOutline
      ? originalPresent
      : (listenerApi.getState() as RootState).undoable.present;
    const intentOwnerKey = intentPresent.itemList.outlineOwnerKey;
    const intentToken = Symbol("outline-save-intent");
    const releaseSaveIntent = () => {
      if (intentOwnerKey && activeOutlineSaveIntents.get(intentOwnerKey)?.token === intentToken) {
        activeOutlineSaveIntents.delete(intentOwnerKey);
      }
    };
    const dbAtStart = isSavingOutgoingOutline
      ? (action as OutlineDatabaseAction).meta?.outgoingOutlineDatabase ?? db
      : db;
    const churchAtStart = globalFireDbInfo?.churchId;
    const sessionAtStart = outlineAccountSession;
    const sessionIsCurrent = () => sessionAtStart === outlineAccountSession;

    listenerApi.cancelActiveListeners();
    if (intentOwnerKey) {
      activeOutlineSaveIntents.set(intentOwnerKey, {
        token: intentToken,
        outlineId: intentPresent.itemLists.selectedList?._id,
        items: [...intentPresent.itemList.list],
      });
    }
    listenerApi.signal.addEventListener("abort", releaseSaveIntent, { once: true });
    if (!isSavingOutgoingOutline) {
      await listenerApi.delay(1500);
    }

    // Always read post-debounce state so we never persist a closed-over
    // pre-delay snapshot after remote hydrate or a newer local edit.
    const present = (isSavingOutgoingOutline
      ? originalPresent
      : (listenerApi.getState() as RootState).undoable.present);
    const { list, hasPendingUpdate, isInitialized } = present.itemList;
    const ownerKey = present.itemList.outlineOwnerKey;
    const lifecycleLease = ownerKey ? getOutlineContentLifecycleLease(ownerKey) : undefined;
    const lifecycleAllowsPublish = () => lifecycleLease === undefined ||
      isOutlineContentLifecycleLeaseCurrent(ownerKey!, lifecycleLease);
    const { selectedList } = present.itemLists;
    const baseline = present.itemList.syncBaseline ?? [];
    const loadedOutlineId = present.itemList.loadedOutlineId;
    const outgoingConflict = Boolean(
      selectedList && present.itemList.remoteConflicts?.[selectedList._id] &&
      !present.itemList.remoteConflicts[selectedList._id].resolutionChoice,
    );
    const submittedConflict = selectedList && present.itemList.remoteConflicts?.[selectedList._id];
    const conflictReviewIsCurrent = () => {
      const current = (listenerApi.getState() as RootState).undoable.present.itemList.remoteConflicts?.[selectedList!._id];
      return !current || (_.isEqual(current.remoteItems, submittedConflict?.remoteItems) &&
        current.resolutionChoice === submittedConflict?.resolutionChoice);
    };

    if (
      !dbAtStart ||
      !sessionIsCurrent() ||
      (!isSavingOutgoingOutline && (db !== dbAtStart || globalFireDbInfo?.churchId !== churchAtStart)) ||
      !isInitialized ||
      !hasPendingUpdate ||
      !selectedList ||
      (loadedOutlineId && loadedOutlineId !== selectedList._id) ||
      outgoingConflict
    ) {
      releaseSaveIntent();
      return;
    }

    const submittedItems = list;
    const submittedMoveIntents = present.itemList.pendingMoveIntents ?? [];
    if (intentOwnerKey) {
      activeOutlineSaveIntents.set(intentOwnerKey, {
        token: intentToken,
        outlineId: selectedList._id,
        items: [...list],
      });
    }
    const releaseOutlinePersistence = beginOutlinePersistence(dbAtStart);
    let persistenceSucceeded = false;
    try {
      const save = await persistServiceListItemsWithResult(
        dbAtStart,
        selectedList._id,
        [...submittedItems],
        [...baseline],
        sessionIsCurrent,
        [...submittedMoveIntents],
      );
      const persisted = save.document;

      persistenceSucceeded = true;
      listenerApi.dispatch(itemListSlice.actions.setOutlineSaveError({
        outlineId: selectedList._id,
        failed: false,
      }));
      if (ownerKey) listenerApi.dispatch(itemListSlice.actions.acknowledgeOutlineSave({ ownerKey, list }));
      if (!sessionIsCurrent() || (!isSavingOutgoingOutline && (db !== dbAtStart || globalFireDbInfo?.churchId !== churchAtStart))) return;
      const afterPutState = (listenerApi.getState() as RootState).undoable.present;
      const afterPut = afterPutState.itemList;
      if (conflictReviewIsCurrent() && (!afterPut.loadedOutlineId || afterPut.loadedOutlineId === selectedList._id || afterPut.remoteConflicts?.[selectedList._id]?.resolutionChoice)) {
        listenerApi.dispatch(itemListSlice.actions.markItemListPersisted({
          outlineId: selectedList._id,
          ownerKey,
          items: [...persisted.items],
          submittedItems: [...submittedItems],
          submittedMoveIntents: [...submittedMoveIntents],
        }));
      }
      listenerApi.throwIfCancelled();
      if (!lifecycleAllowsPublish()) return;
      // Returning to a retained draft can require a retry as well as the
      // outgoing save. Start both through the existing field save lane.
      if (isSavingOutgoingOutline && (listenerApi.getState() as RootState).undoable.present.itemList.hasPendingUpdate) {
        listenerApi.dispatch(itemListSlice.actions.forceUpdate());
      }

      if (save.didWrite) {
        safePostMessage({
          type: "update",
          data: {
            docs: persisted,
            hostId: globalHostId,
          },
        });
      }

    } catch (error) {
      if (!sessionIsCurrent()) return;
      if (isListenerCancelledTaskError(error)) return;
      if (!conflictReviewIsCurrent()) return;
      if (error instanceof ServiceListConflictError) {
        if (db === dbAtStart && selectedList) {
          listenerApi.dispatch(itemListSlice.actions.recordOutlineConflict({
            outlineId: selectedList._id,
            baselineItems: [...baseline],
            localItems: [...list],
            remoteItems: error.remoteItems,
            ...(submittedMoveIntents.length ? { moveIntents: [...submittedMoveIntents] } : {}),
          }));
          const rechecked = (listenerApi.getState() as RootState).undoable.present;
          if (rechecked.itemList.loadedOutlineId === selectedList._id &&
            rechecked.itemLists.selectedList?._id === selectedList._id &&
            rechecked.itemList.hasPendingUpdate &&
            !rechecked.itemList.remoteConflicts[selectedList._id]) {
            // The saved winner may have changed again while the failed save was
            // settling. If the reducer can now merge the draft safely, retry it
            // through the normal CAS writer instead of leaving it parked.
            listenerApi.dispatch(itemListSlice.actions.forceUpdate());
          }
        }
      } else if (db === dbAtStart) {
        const conflict = (listenerApi.getState() as RootState).undoable.present.itemList.remoteConflicts[
          selectedList._id
        ];
        if (conflict?.resolutionChoice) {
          listenerApi.dispatch(itemListSlice.actions.failOutlineResolution(selectedList._id));
        } else {
          listenerApi.dispatch(itemListSlice.actions.setOutlineSaveError({
            outlineId: selectedList._id,
            failed: true,
          }));
        }
      }
      console.error("Failed to persist item list outline:", error);
    } finally {
      releaseSaveIntent();
      releaseOutlinePersistence();
      const pendingBibleCleanup = hasPendingBibleCleanup(
        dbAtStart,
        selectedList._id,
      );
      if (
        db === dbAtStart &&
        globalFireDbInfo?.churchId === churchAtStart &&
        (persistenceSucceeded || !pendingBibleCleanup)
      ) {
        listenerApi.dispatch(
          bibleCleanupOpportunity({
            immediate: persistenceSucceeded && pendingBibleCleanup,
          }),
        );
      }
    }
  },
});

// Registry runtimes outlive controller mounts. Failed intents remain bound to
// their account/church/database owner and can be rebound to a fresh Pouch
// handle for that same account after teardown.
type RegistryQueueBinding = {
  database: object;
  sessionToken: symbol | null;
  accountId?: string;
  queue: ItemListsRegistryQueue;
};
const pendingRegistryQueuesByOwner = new Map<string, RegistryQueueBinding>();
let pendingRegistryQueuesByDb = new WeakMap<object, ItemListsRegistryQueue>();
const pendingRegistryQueues = new Set<ItemListsRegistryQueue>();
const releaseIdleRegistryQueue = (
  ownerKey: string | undefined,
  database: object,
  queue: ItemListsRegistryQueue,
) => {
  if (queue.hasPendingChanges) return;
  if (ownerKey) {
    if (pendingRegistryQueuesByOwner.get(ownerKey)?.queue === queue) {
      pendingRegistryQueuesByOwner.delete(ownerKey);
    }
  } else {
    pendingRegistryQueuesByDb.delete(database);
  }
  pendingRegistryQueues.delete(queue);
};

const retirePendingRegistryQueuesForOtherAccounts = (accountId: string) => {
  for (const [ownerKey, binding] of pendingRegistryQueuesByOwner) {
    if (binding.accountId === accountId) continue;
    binding.queue.retire();
    pendingRegistryQueues.delete(binding.queue);
    pendingRegistryQueuesByOwner.delete(ownerKey);
  }
};

const retireAllPendingRegistryQueues = () => {
  pendingRegistryQueues.forEach((queue) => queue.retire());
  pendingRegistryQueues.clear();
  pendingRegistryQueuesByOwner.clear();
  pendingRegistryQueuesByDb = new WeakMap<object, ItemListsRegistryQueue>();
};

listenerMiddleware.startListening({
  predicate: (action) => action.type === "RESET",
  effect: () => retireAllPendingRegistryQueues(),
});

const snapshotItemListsRegistry = (
  state: RootState["undoable"]["present"]["itemLists"],
) => ({
  currentLists: state.currentLists.map((item) => ({ ...item })),
  activeList: state.activeList ? { ...state.activeList } : undefined,
});

listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    if (isAnyOf(itemListsSlice.actions.retryRegistrySave, itemListsSlice.actions.keepRegistryChanges)(action)) return true;
    if (itemListsSlice.actions.initiateItemLists.match(action)) {
      return Boolean(db);
    }
    const state = (currentState as RootState).undoable.present.itemLists;
    if (!state.isInitialized || isStoreResetAction(action)) return false;
    const previous = (previousState as RootState).undoable.present.itemLists;
    if (state === previous) return false;
    const excluded = isAnyOf(
      itemListsSlice.actions.setInitialItemList, itemListsSlice.actions.initiateItemLists,
      itemListsSlice.actions.restorePendingRegistryChanges,
      itemListsSlice.actions.updateItemListsFromRemote,
      itemListsSlice.actions.setIsInitialized, itemListsSlice.actions.setOutlineScope,
      itemListsSlice.actions.setRegistrySaveState,
    );
    return !excluded(action) && !_.isEqual(snapshotItemListsRegistry(previous), snapshotItemListsRegistry(state));
  },
  effect: async (action, listenerApi) => {
    const dbAtStart = db;
    if (!dbAtStart) return;
    const ownerAtStart = getActiveContentDatabaseOwner();
    if (ownerAtStart && getContentDatabaseForOwner(ownerAtStart) !== dbAtStart) return;
    const sessionTokenAtStart = getContentDatabaseSessionToken(dbAtStart.name);
    const ownerKey = ownerAtStart?.scopeId;
    if (ownerAtStart?.accountId) {
      retirePendingRegistryQueuesForOtherAccounts(ownerAtStart.accountId);
    }
    const isOwnerCurrent = () => {
      if (db !== dbAtStart) return false;
      if (ownerAtStart) {
        const currentOwner = getActiveContentDatabaseOwner();
        if (!currentOwner || currentOwner.scopeId !== ownerAtStart.scopeId ||
          currentOwner.databaseKey !== ownerAtStart.databaseKey ||
          currentOwner.churchId !== ownerAtStart.churchId ||
          getContentDatabaseForOwner(currentOwner) !== dbAtStart ||
          (ownerAtStart.churchId && globalFireDbInfo?.churchId !== ownerAtStart.churchId)) return false;
      } else if (getActiveContentDatabaseOwner()) {
        return false;
      }
      return !sessionTokenAtStart ||
        getContentDatabaseSessionToken(dbAtStart.name) === sessionTokenAtStart;
    };
    const saved = (document: DBItemLists) => {
      if (!isOwnerCurrent()) return;
      listenerApi.dispatch(itemListsSlice.actions.updateItemListsFromRemote({
        itemLists: document.itemLists ?? [],
        activeListId: document.activeList?._id,
      }));
      safePostMessage({ type: "update", data: { docs: document, hostId: globalHostId } });
    };
    const publishStatus = (status: Parameters<typeof itemListsSlice.actions.setRegistrySaveState>[0]) => {
      if (isOwnerCurrent()) listenerApi.dispatch(itemListsSlice.actions.setRegistrySaveState(status));
    };
    const binding = ownerKey ? pendingRegistryQueuesByOwner.get(ownerKey) : undefined;
    let queue = ownerKey ? binding?.queue : pendingRegistryQueuesByDb.get(dbAtStart);
    if (!queue) {
      queue = new ItemListsRegistryQueue(dbAtStart, saved, publishStatus);
      pendingRegistryQueues.add(queue);
    } else if (ownerKey && binding &&
      (binding.database !== dbAtStart || binding.sessionToken !== sessionTokenAtStart)) {
      queue.rebind(dbAtStart, saved, publishStatus);
    }
    if (ownerKey) {
      pendingRegistryQueuesByOwner.set(ownerKey, {
        database: dbAtStart,
        sessionToken: sessionTokenAtStart,
        accountId: ownerAtStart?.accountId,
        queue,
      });
    } else {
      pendingRegistryQueuesByDb.set(dbAtStart, queue);
    }
    if (itemListsSlice.actions.initiateItemLists.match(action)) {
      const pending = queue.pendingIntents;
      if (pending.length) {
        listenerApi.dispatch(itemListsSlice.actions.restorePendingRegistryChanges(pending));
      }
      if (db === dbAtStart) listenerApi.dispatch(itemListsSlice.actions.setRegistrySaveState(queue.state));
      if (pending.length && queue.state.status !== "error") {
        void queue.flush().finally(() => releaseIdleRegistryQueue(ownerKey, dbAtStart, queue));
      } else if (!pending.length) {
        releaseIdleRegistryQueue(ownerKey, dbAtStart, queue);
      }
      return;
    }
    if (itemListsSlice.actions.retryRegistrySave.match(action)) {
      await queue.flush(true);
      releaseIdleRegistryQueue(ownerKey, dbAtStart, queue);
      return;
    }
    if (itemListsSlice.actions.keepRegistryChanges.match(action)) {
      await queue.flush(true, true);
      releaseIdleRegistryQueue(ownerKey, dbAtStart, queue);
      return;
    }
    const rootBefore = listenerApi.getOriginalState() as RootState;
    const rootAfter = listenerApi.getState() as RootState;
    const debounceGeneration = queue.enqueue({
      before: snapshotItemListsRegistry(rootBefore.undoable.present.itemLists),
      after: snapshotItemListsRegistry(rootAfter.undoable.present.itemLists),
    });
    listenerApi.dispatch(autosaveIndicatorSlice.actions.beginKeyedDebouncedSave(AUTOSAVE_DEBOUNCE_KEYS.itemLists));
    try {
      // Cancellation owns only this debounce; a started database queue runs to
      // completion independently and never submits the same entry twice.
      listenerApi.cancelActiveListeners();
      await listenerApi.delay(1500);
      if (queue.currentGeneration === debounceGeneration) await queue.flush();
    } catch (error) {
      if (!isListenerCancelledTaskError(error)) console.error("Outline list save failed:", error);
    } finally {
      listenerApi.dispatch(autosaveIndicatorSlice.actions.endKeyedDebouncedSave(AUTOSAVE_DEBOUNCE_KEYS.itemLists));
      releaseIdleRegistryQueue(ownerKey, dbAtStart, queue);
    }
  },
});

// handle updating overlay
listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    const excluded = isAnyOf(
      overlaySlice.actions.setHasPendingUpdate,
      overlaySlice.actions.setIsOverlayLoading,
      overlaySlice.actions.markOverlayPersisted,
      overlaySlice.actions.rebaseOverlayFromRemote,
      overlaySlice.actions.bufferRemoteOverlayUpdate,
      overlaySlice.actions.markOverlayDraftPending,
      overlaySlice.actions.clearOverlayDraftPending,
    );
    const currentOverlay = (currentState as RootState).undoable.present.overlay;
    const previousOverlay = (previousState as RootState).undoable.present.overlay;
    const overlayChanged = isUndoRedoAction(action)
      ? !!currentOverlay.selectedOverlay?.id &&
        currentOverlay.selectedOverlay.id === previousOverlay.selectedOverlay?.id &&
        !_.isEqual(
          normalizeOverlayForPersistenceCompare(currentOverlay.selectedOverlay),
          normalizeOverlayForPersistenceCompare(previousOverlay.selectedOverlay!),
        )
      : currentOverlay !== previousOverlay;
    return (
      overlayChanged &&
      !excluded(action) &&
      !isStoreResetAction(action) &&
      !!(currentState as RootState).undoable.present.overlay.hasPendingUpdate
    );
  },

  effect: async (action, listenerApi) => {
    const dbAtStart = db;
    if (!dbAtStart) return;
    const sessionToken = getContentDatabaseSessionToken(dbAtStart.name);
    const persistOutgoingSelection =
      overlaySlice.actions.selectOverlay.match(action);

    listenerApi.cancelActiveListeners();
    if (!persistOutgoingSelection) {
      await listenerApi.delay(1500);
    }

    if (db !== dbAtStart || getContentDatabaseSessionToken(dbAtStart.name) !== sessionToken) return;

    if (
      !(listenerApi.getState() as RootState).undoable.present.overlay
        .hasPendingUpdate
    ) {
      return;
    }

    const sourceState = (persistOutgoingSelection
      ? listenerApi.getOriginalState()
      : listenerApi.getState()) as RootState;
    const overlayToPersist = sourceState.undoable.present.overlay.selectedOverlay;
    if (!overlayToPersist?.id) {
      listenerApi.throwIfCancelled();
      listenerApi.dispatch(overlaySlice.actions.setHasPendingUpdate(false));
      return;
    }
    listenerApi.throwIfCancelled();
    const authoredPatch = getOverlayAuthoredPatch(
      overlayToPersist,
      sourceState.undoable.present.overlay.baseOverlay,
    );
    if (Object.keys(authoredPatch).length <= 1) {
      listenerApi.dispatch(overlaySlice.actions.setHasPendingUpdate(false));
      return;
    }

    let persisted: DBOverlay | undefined;
    try {
      persisted = await listenerApi.pause(
        persistExistingOverlayDoc(
          dbAtStart,
          authoredPatch as OverlayInfo,
          () => db === dbAtStart && getContentDatabaseSessionToken(dbAtStart.name) === sessionToken,
        ),
      );
    } catch (e) {
      if (isListenerCancelledTaskError(e)) {
        return;
      }
      console.error("overlay persist failed", e);
      throw e;
    }

    if (!persisted) {
      listenerApi.dispatch(overlaySlice.actions.setHasPendingUpdate(false));
      return;
    }

    listenerApi.throwIfCancelled();
    if (db !== dbAtStart || getContentDatabaseSessionToken(dbAtStart.name) !== sessionToken) return;
    listenerApi.dispatch(overlaySlice.actions.setHasPendingUpdate(false));
    listenerApi.dispatch(
      overlaySlice.actions.markOverlayPersisted(
        normalizeOverlayForSync(persisted),
      ),
    );
  },
});

// handle updating overlays
listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    const excluded = isAnyOf(
      overlaysSlice.actions.initiateOverlayList,
      overlaysSlice.actions.updateOverlayListFromRemote,
      overlaysSlice.actions.updateOverlaysByIdFromRemote,
      overlaysSlice.actions.removeOverlayFromListFromRemote,
      overlaysSlice.actions.setHasPendingUpdate,
      overlaysSlice.actions.acknowledgeOutlineSave,
      overlaysSlice.actions.updateInitialList,
      overlaysSlice.actions.addToInitialList,
      overlaysSlice.actions.mergeOverlayHistoryFromDb,
      overlaysSlice.actions.deleteOverlayHistoryEntry,
      overlaysSlice.actions.updateOverlayHistoryEntry,
      overlaysSlice.actions.mergeOverlayIntoHistory,
    );
    const overlaysChanged = !_.isEqual(
      (currentState as RootState).undoable.present.overlays.list.map(({ id }) => id),
      (previousState as RootState).undoable.present.overlays.list.map(({ id }) => id),
    );
    const savingOutgoingOutline =
      !isStoreResetAction(action) &&
      (currentState as RootState).undoable.present.overlays.outlineOwnerKey !==
        (previousState as RootState).undoable.present.overlays.outlineOwnerKey &&
      !!(previousState as RootState).undoable.present.overlays.hasPendingUpdate;
    return (
      (((overlaysChanged || overlaysSlice.actions.forceUpdate.match(action)) &&
      !excluded(action) &&
      !!(currentState as RootState).undoable.present.overlays
        .hasPendingUpdate &&
      !isStoreResetAction(action)) || savingOutgoingOutline)
    );
  },

  effect: async (action, listenerApi) => {
    const originalState = listenerApi.getOriginalState() as RootState;
    const isSavingOutgoingOutline = originalState.undoable.present.overlays.outlineOwnerKey !==
      (listenerApi.getState() as RootState).undoable.present.overlays.outlineOwnerKey &&
      originalState.undoable.present.overlays.hasPendingUpdate;
    const dbAtStart = isSavingOutgoingOutline
      ? (action as OutlineDatabaseAction).meta?.outgoingOutlineDatabase ?? db
      : db;
    if (!dbAtStart) return;
    const sessionAtStart = outlineAccountSession;
    const sessionIsCurrent = () => sessionAtStart === outlineAccountSession;
    const churchAtStart = globalFireDbInfo?.churchId;
    listenerApi.cancelActiveListeners();
    if (!isSavingOutgoingOutline) {
      await listenerApi.delay(1500);
    }

    if (!sessionIsCurrent() || (!isSavingOutgoingOutline && (db !== dbAtStart || globalFireDbInfo?.churchId !== churchAtStart))) return;
    const state = isSavingOutgoingOutline
      ? originalState
      : (listenerApi.getState() as RootState);
    if (
      !isSavingOutgoingOutline &&
      !state.undoable.present.overlays.hasPendingUpdate
    ) {
      return;
    }
    const { list } = state.undoable.present.overlays;
    const ownerKey = state.undoable.present.overlays.outlineOwnerKey;
    const lifecycleLease = ownerKey ? getOutlineContentLifecycleLease(ownerKey) : undefined;
    const lifecycleAllowsPublish = () => lifecycleLease === undefined ||
      isOutlineContentLifecycleLeaseCurrent(ownerKey!, lifecycleLease);
    const { selectedList } = state.undoable.present.itemLists;

    if (!selectedList) return;
    const listId = selectedList._id;
    const releaseOutlinePersistence = beginOutlinePersistence(dbAtStart);
    try {
      const saving = persistServiceListOverlaysWithResult(
        dbAtStart,
        listId,
        list.map((overlay) => overlay.id),
        sessionIsCurrent,
        state.undoable.present.overlays.membershipBaselineByOutline?.[ownerKey ?? ""],
      );
      if (isSavingOutgoingOutline && (listenerApi.getState() as RootState).undoable.present.overlays.hasPendingUpdate) {
        listenerApi.dispatch(overlaysSlice.actions.forceUpdate());
      }
      const saved = await saving;
      const persisted = saved.document;
      if (!persisted) return;

      if (ownerKey) listenerApi.dispatch(overlaysSlice.actions.acknowledgeOutlineSave({
        ownerKey,
        list,
        savedMembership: persisted.overlays ?? [],
      }));
      if (!sessionIsCurrent() || (!isSavingOutgoingOutline && (db !== dbAtStart || globalFireDbInfo?.churchId !== churchAtStart))) return;
      const latest = (listenerApi.getState() as RootState).undoable.present;
      if (latest.overlays.outlineOwnerKey !== ownerKey || latest.overlays.list !== list) return;
      listenerApi.throwIfCancelled();
      if (!lifecycleAllowsPublish()) return;
      if (saved.didWrite) {
        safePostMessage({
          type: "update",
          data: { docs: persisted, hostId: globalHostId },
        });
      }
    } catch (error) {
      if (!sessionIsCurrent()) return;
      if (isListenerCancelledTaskError(error)) return;
      console.error("Failed to persist overlay order:", error);
      const message = error instanceof ServiceListConflictError
        ? "Another saved outline version has a different overlay order. Your current order is still here and has not been saved."
        : "Could not save the overlay order. Your current order is still here. Check the connection and try again.";
      notifyPresentationSyncError(message);
    } finally {
      releaseOutlinePersistence();
      if (db === dbAtStart && globalFireDbInfo?.churchId === churchAtStart) {
        listenerApi.dispatch(bibleCleanupOpportunity({}));
      }
    }
  },
});

// handle updating timers
listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    const excluded = isAnyOf(
      timersSlice.actions.updateTimerFromRemote,
      timersSlice.actions.setShouldUpdateTimers,
      timersSlice.actions.tickTimers,
    );
    return (
      timersSlice.actions.flushPendingTimerWrites.match(action) ||
      ((currentState as RootState).timers !==
        (previousState as RootState).timers &&
        !excluded(action) &&
        !isStoreResetAction(action))
    );
  },

  effect: async (action, listenerApi) => {
    const churchScope = {
      db: globalFireDbInfo.db,
      churchId: globalFireDbInfo.churchId,
      canWriteTimers: globalFireDbInfo.writeCapabilities?.timers === true,
    };
    listenerApi.cancelActiveListeners();
    await listenerApi.delay(10);

    if (globalFireDbInfo.churchId !== churchScope.churchId) return;
    const timerStateAtWrite = (listenerApi.getState() as RootState).timers.timers;

    const didWriteRemote = await writePendingTimersToStorageAndFirebase(
      churchScope,
      () => listenerApi.getState() as RootState,
    );

    if (
      didWriteRemote &&
      globalFireDbInfo.db === churchScope.db &&
      globalFireDbInfo.churchId === churchScope.churchId &&
      (listenerApi.getState() as RootState).timers.timers ===
        timerStateAtWrite
    ) {
      listenerApi.dispatch(timersSlice.actions.setShouldUpdateTimers(false));
    }
  },
});

// When a timer expires and the monitor is showing that timer, switch to the item's wrap-up slide (slides[1])
listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    if (!timersSlice.actions.tickTimers.match(action)) return false;
    const curr = currentState as RootState;
    const prev = previousState as RootState;
    const { monitorInfo } = toLegacyPresentationShape(curr.presentation);
    if (!isMonitorShowingTimerCountdownSlide(monitorInfo)) return false;
    const itemId = monitorInfo.itemId ?? monitorInfo.timerId;
    if (!itemId) return false;
    const currTimer = curr.timers.timers.find(
      (t) => t.id === monitorInfo.timerId,
    );
    const prevTimer = prev.timers.timers.find(
      (t) => t.id === monitorInfo.timerId,
    );
    if (
      !currTimer ||
      currTimer.remainingTime !== 0 ||
      currTimer.status !== "stopped"
    )
      return false;
    const justExpired =
      !prevTimer ||
      prevTimer.remainingTime > 0 ||
      prevTimer.status === "running";
    return justExpired;
  },
  effect: async (action, listenerApi) => {
    const state = listenerApi.getState() as RootState;
    const { monitorInfo } = toLegacyPresentationShape(state.presentation);
    const itemId = monitorInfo.itemId ?? monitorInfo.timerId;
    if (!itemId) return;
    const dbAtStart = db;
    const fireDbAtStart = globalFireDbInfo.db;
    const churchIdAtStart = globalFireDbInfo.churchId;
    const currentItem = state.undoable.present.item;
    let item: DBItem | null = null;
    if (currentItem._id === itemId && getActiveItemSlides(currentItem).length > 1) {
      item = currentItem as unknown as DBItem;
    } else if (dbAtStart) {
      try {
        item = await loadItemWithSongHydration(dbAtStart, itemId);
      } catch {
        return;
      }
    }
    if (
      db !== dbAtStart ||
      globalFireDbInfo.db !== fireDbAtStart ||
      globalFireDbInfo.churchId !== churchIdAtStart
    ) return;
    if (!item) return;
    if (item.type !== "song") item = normalizeItemSlides(item);
    const slides = getActiveItemSlides(item);
    if (slides.length < 2) return;
    const wrapUpSlide = slides[1];
    const presentationType = item.type === "timer" ? "timer" : monitorInfo.type;
    listenerApi.dispatch(
      updateMonitor({
        slide: wrapUpSlide,
        name: monitorInfo.name,
        type: presentationType,
        timerId: monitorInfo.timerId,
        itemId: monitorInfo.itemId,
        listId: monitorInfo.listId,
      }),
    );
  },
});

type CreditOrderIntent = {
  before: string[];
  after: string[];
  starterRows?: CreditsInfo[];
  writeOutcome: { value?: "not_committed" | "uncertain" };
};

type PendingCreditOrderRecovery = {
  session: symbol | null;
  version: number;
  intents: CreditOrderIntent[];
};

const pendingCreditOrders = new WeakMap<PouchDB.Database, Map<string, PendingCreditOrderRecovery>>();
const creditOrderVersions = new WeakMap<
  PouchDB.Database,
  Map<symbol | null, Map<string, number>>
>();
const creditOrderRetries = new WeakMap<
  PouchDB.Database,
  Map<symbol | null, Set<string>>
>();

function nextCreditOrderVersion(database: PouchDB.Database, session: symbol | null, outline: string) {
  let sessions = creditOrderVersions.get(database);
  if (!sessions) {
    sessions = new Map();
    creditOrderVersions.set(database, sessions);
  }
  let versions = sessions.get(session);
  if (!versions) {
    versions = new Map();
    sessions.set(session, versions);
  }
  const next = (versions.get(outline) ?? 0) + 1;
  versions.set(outline, next);
  return next;
}

function creditOrderRecoveryMap(database: PouchDB.Database) {
  let recoveries = pendingCreditOrders.get(database);
  if (!recoveries) {
    recoveries = new Map();
    pendingCreditOrders.set(database, recoveries);
  }
  return recoveries;
}

function currentCreditsOutline(state: RootState) {
  return state.undoable.present.itemLists.selectedList?._id ?? state.undoable.present.itemLists.activeList?._id;
}

type CreditUndoRedoField = "heading" | "text" | "hidden";
type PendingCreditUndoRedo =
  | {
      key: string;
      kind: "row";
      id: string;
      field: CreditUndoRedoField;
      baseline: CreditsInfo;
      desired: CreditsInfo;
      projected: CreditsInfo;
      state: "saving" | "failed" | "conflict";
      version: number;
    }
  | {
      key: string;
      kind: "setting";
      field: CreditSetting;
      baseline: string;
      desired: string;
      state: "saving" | "failed" | "conflict";
      version: number;
    };

const pendingCreditUndoRedo = new WeakMap<
  PouchDB.Database,
  Map<symbol | null, Map<string, Map<string, PendingCreditUndoRedo>>>
>();
const creditUndoRedoVersions = new WeakMap<PouchDB.Database, Map<string, number>>();
const CREDIT_SETTINGS_RECOVERY_SCOPE = "__credits-settings__";

function getCreditUndoRedoEntries(
  database: PouchDB.Database,
  session: symbol | null,
  outline: string,
  create = false,
) {
  let sessions = pendingCreditUndoRedo.get(database);
  if (!sessions && create) {
    sessions = new Map();
    pendingCreditUndoRedo.set(database, sessions);
  }
  let outlines = sessions?.get(session);
  if (!outlines && create) {
    outlines = new Map();
    sessions?.set(session, outlines);
  }
  let entries = outlines?.get(outline);
  if (!entries && create) {
    entries = new Map();
    outlines?.set(outline, entries);
  }
  return entries;
}

function nextCreditUndoRedoVersion(database: PouchDB.Database, scope: string) {
  const versions = creditUndoRedoVersions.get(database) ?? new Map<string, number>();
  const next = (versions.get(scope) ?? 0) + 1;
  versions.set(scope, next);
  creditUndoRedoVersions.set(database, versions);
  return next;
}

function creditUndoRedoStatus(entries?: Map<string, PendingCreditUndoRedo>) {
  if (!entries?.size) return undefined;
  const values = [...entries.values()];
  const savingCount = values.filter(entry => entry.state === "saving").length;
  const failedCount = values.filter(entry => entry.state === "failed").length;
  const conflictCount = values.filter(entry => entry.state === "conflict").length;
  const categories = [savingCount, failedCount, conflictCount].filter(Boolean).length;
  return {
    state: categories > 1 ? "mixed" as const
      : savingCount ? "saving" as const
        : conflictCount ? "conflict" as const : "failed" as const,
    count: values.length,
    savingCount,
    failedCount,
    conflictCount,
  };
}

function refreshCreditUndoRedoStatus(
  database: PouchDB.Database,
  session: symbol | null,
  outline: string,
  listenerApi: { getState: () => unknown; dispatch: (action: unknown) => unknown },
) {
  const root = listenerApi.getState() as RootState;
  const credits = root.undoable.present.credits;
  if (currentCreditsOutline(root) !== outline || credits.indexOwner?.database !== database.name ||
      credits.indexOwner.outlineId !== outline ||
      getContentDatabaseSessionToken(database.name) !== session || db !== database) return;
  const entries = new Map([
    ...(getCreditUndoRedoEntries(database, session, outline) ?? []),
    ...(getCreditUndoRedoEntries(database, session, CREDIT_SETTINGS_RECOVERY_SCOPE) ?? []),
  ]);
  listenerApi.dispatch(creditsSlice.actions.setUndoRedoSaveStatus(creditUndoRedoStatus(entries)));
}

function creditUndoRedoEntryScope(outline: string, entry: PendingCreditUndoRedo) {
  return entry.kind === "setting" ? CREDIT_SETTINGS_RECOVERY_SCOPE : outline;
}

function refreshCurrentCreditUndoRedoStatus(
  database: PouchDB.Database,
  session: symbol | null,
  listenerApi: { getState: () => unknown; dispatch: (action: unknown) => unknown },
) {
  const outline = currentCreditsOutline(listenerApi.getState() as RootState);
  if (outline) refreshCreditUndoRedoStatus(database, session, outline, listenerApi);
}

function undoRedoEntryMatchesProjection(
  entry: PendingCreditUndoRedo,
  outline: string,
  database: PouchDB.Database,
  listenerApi: { getState: () => unknown },
) {
  const credits = (listenerApi.getState() as RootState).undoable.present.credits;
  if (entry.kind === "setting") return credits[entry.field] === entry.desired;
  if (credits.indexOwner?.database !== database.name || credits.indexOwner.outlineId !== outline) return false;
  const row = credits.list.find(credit => credit.id === entry.id);
  return Boolean(row && row[entry.field] === entry.projected[entry.field]);
}

listenerMiddleware.startListening({
  matcher: creditsSlice.actions.initiateCreditsList.match,
  effect: (_action, listenerApi) => {
    const root = listenerApi.getState() as RootState;
    const database = db;
    const outline = currentCreditsOutline(root);
    const credits = root.undoable.present.credits;
    if (!database || !outline || credits.indexOwner?.database !== database.name ||
        credits.indexOwner.outlineId !== outline) return;
    refreshCreditUndoRedoStatus(
      database,
      getContentDatabaseSessionToken(database.name),
      outline,
      listenerApi,
    );
  },
});

async function persistCreditUndoRedoEntry(
  database: PouchDB.Database,
  outline: string,
  session: symbol | null,
  entry: PendingCreditUndoRedo,
  isCurrent: () => boolean,
  listenerApi: { getState: () => unknown; dispatch: (action: unknown) => unknown },
  applyConflict = false,
  canBroadcast: () => boolean = isCurrent,
) {
  const entryOutline = creditUndoRedoEntryScope(outline, entry);
  const entries = getCreditUndoRedoEntries(database, session, entryOutline);
  const isLatest = () => entries?.get(entry.key)?.version === entry.version;
  const isTargetCurrent = () => isCurrent() && isLatest() &&
    undoRedoEntryMatchesProjection(entry, outline, database, listenerApi);
  try {
    if (entry.kind === "row") {
      const fieldValue = entry.desired[entry.field];
      const patch = { id: entry.id, [entry.field]: fieldValue } as
        Pick<CreditsInfo, "id"> & Partial<Omit<CreditsInfo, "id">>;
      const baseline = { id: entry.id, [entry.field]: entry.baseline[entry.field] } as CreditsInfo;
      const saved = await putCreditDoc(database, outline, patch, {
        baseline: applyConflict ? undefined : baseline,
        canCommit: isTargetCurrent,
      });
      if (!isCurrent() || !isLatest()) return;
      if (!saved) throw new Error("The credit is no longer available in this outline.");
      if (isLatest() && canBroadcast()) broadcastCreditsUpdate([saved]);
    } else {
      const firebase = globalFireDbInfo?.db;
      const church = globalFireDbInfo?.churchId;
      if (!firebase || !church) throw new Error("The credits settings connection is unavailable.");
      const canWrite = () => isCurrent() && globalFireDbInfo?.db === firebase &&
        globalFireDbInfo?.churchId === church && globalFireDbInfo.writeCapabilities?.presentation &&
        isTargetCurrent();
      let conflict = false;
      let initialNullSeen = false;
      const result = await runTransaction(
        ref(firebase, getChurchDataPath(church, "credits", entry.field)),
        (currentValue: unknown) => {
          conflict = false;
          if (!canWrite() || !isLatest()) return;
          if (_.isEqual(currentValue, entry.desired)) return;
          // Firebase first calls the updater with its local null cache, then
          // calls again with the authoritative server value.
          if (currentValue === null && !initialNullSeen) {
            initialNullSeen = true;
            return entry.baseline;
          }
          if (!applyConflict && !_.isEqual(currentValue, entry.baseline)) {
            conflict = true;
            return;
          }
          return entry.desired;
        },
      );
      if (!isCurrent() || !isLatest()) return;
      if (conflict) throw new CreditDraftConflict("The credits setting changed elsewhere.");
      if (!result.committed && !_.isEqual(result.snapshot.val(), entry.desired)) {
        throw new Error("The credits setting was not saved.");
      }
    }

    if (!isCurrent() || !isLatest()) return;
    if (!isTargetCurrent()) {
      entries?.delete(entry.key);
      if (entry.kind === "setting") refreshCurrentCreditUndoRedoStatus(database, session, listenerApi);
      else refreshCreditUndoRedoStatus(database, session, outline, listenerApi);
      return;
    }
    entries?.delete(entry.key);
    if (entry.kind === "setting") refreshCurrentCreditUndoRedoStatus(database, session, listenerApi);
    else refreshCreditUndoRedoStatus(database, session, outline, listenerApi);
  } catch (error) {
    if (!isCurrent() || !isLatest()) return;
    entry.state = error instanceof CreditDraftConflict ? "conflict" : "failed";
    if (entry.kind === "setting") refreshCurrentCreditUndoRedoStatus(database, session, listenerApi);
    else refreshCreditUndoRedoStatus(database, session, outline, listenerApi);
    console.error("Could not undo or redo a credits edit", error);
  }
}

async function runCreditOrder(
  database: PouchDB.Database,
  outline: string,
  intents: readonly CreditOrderIntent[],
  canCommit?: () => boolean,
) {
  const starterRows = [...new Map(
    intents.flatMap(intent => intent.starterRows ?? []).map(credit => [credit.id, credit]),
  ).values()];
  if (starterRows.length) {
    await persistStarterCreditRows(database, outline, starterRows, canCommit ?? (() => true));
  }
  const mutations: CreditOrderMutation[] = intents.map(intent => ({
    before: intent.before,
    intended: intent.after,
    baselineWasStarter: Boolean(intent.starterRows),
    writeOutcome: intent.writeOutcome,
  }));
  return saveCreditOrderMutations(database, outline, mutations, canCommit);
}

async function persistCreditOrderIntent(
  database: PouchDB.Database,
  outline: string,
  intent: CreditOrderIntent,
  session: symbol | null,
  isCurrent: () => boolean,
  indicateFailure: (failed: boolean) => void,
  onSaved: (saved: DBCredits) => void,
) {
  const recoveries = creditOrderRecoveryMap(database);
  const previous = recoveries.get(outline);
  const pending: PendingCreditOrderRecovery = {
    session,
    version: nextCreditOrderVersion(database, session, outline),
    intents: [...(previous?.session === session ? previous.intents : []), intent],
  };
  recoveries.set(outline, pending);
  const isLatest = () => recoveries.get(outline) === pending;

  try {
    const saved = await runCreditOrder(database, outline, pending.intents,
      () => isCurrent() && isLatest());
    if (!isCurrent() || !isLatest()) return;
    recoveries.delete(outline);
    indicateFailure(false);
    if (saved) onSaved(saved);
  } catch (error) {
    if (!isCurrent() || !isLatest()) return;
    indicateFailure(true);
    console.error("Could not save credits order", error);
  }
}

// The index has one writer per explicit intent. Successful direct writes use
// acknowledgment actions rather than starting another index save.
listenerMiddleware.startListening({
  matcher: isAnyOf(
    creditsSlice.actions.addCredit,
    creditsSlice.actions.deleteCredit,
    creditsSlice.actions.updateCreditsList,
    creditsSlice.actions.retryCreditOrderSave,
    creditsSlice.actions.initiateCreditsList,
  ),
  effect: async (action, listenerApi) => {
    const root = listenerApi.getState() as RootState;
    const credits = root.undoable.present.credits;
    const original = (listenerApi.getOriginalState() as RootState).undoable.present.credits;
    const database = db;
    const outline = currentCreditsOutline(root);
    if (!database || !outline || !credits.isInitialized ||
        credits.indexOwner?.database !== database.name || credits.indexOwner.outlineId !== outline) return;
    const session = getContentDatabaseSessionToken(database.name);
    const church = globalFireDbInfo?.churchId;
    const sameSession = () => getContentDatabaseSessionToken(database.name) === session;
    const sameView = () => sameSession() && db === database && globalFireDbInfo?.churchId === church;
    const indicate = (failed: boolean) => {
      if (sameView() && currentCreditsOutline(listenerApi.getState() as RootState) === outline) {
        listenerApi.dispatch(creditsSlice.actions.setOrderSaveFailed(failed));
      }
    };
    const recoveries = creditOrderRecoveryMap(database);
    if (creditsSlice.actions.initiateCreditsList.match(action)) {
      const recovery = recoveries.get(outline);
      indicate(recovery?.session === session && recovery.intents.length > 0);
      return;
    }

    if (creditsSlice.actions.retryCreditOrderSave.match(action)) {
      const existing = recoveries.get(outline);
      if (existing?.session !== session || !existing.intents.length) return;
      let sessions = creditOrderRetries.get(database);
      if (!sessions) {
        sessions = new Map();
        creditOrderRetries.set(database, sessions);
      }
      let retrying = sessions.get(session);
      if (!retrying) {
        retrying = new Set();
        sessions.set(session, retrying);
      }
      if (retrying.has(outline)) return;
      retrying.add(outline);
      const recovery: PendingCreditOrderRecovery = {
        ...existing,
        version: nextCreditOrderVersion(database, session, outline),
      };
      recoveries.set(outline, recovery);
      const isLatest = () => recoveries.get(outline) === recovery;
      try {
        const saved = await runCreditOrder(database, outline, recovery.intents,
          () => sameSession() && isLatest());
        if (sameSession() && isLatest()) {
          recoveries.delete(outline);
          indicate(false);
          if (saved) broadcastCreditsUpdate([saved]);
        }
      } catch (error) {
        if (sameSession() && isLatest()) {
          indicate(true);
          console.error("Could not save credits order", error);
        }
      } finally {
        retrying.delete(outline);
      }
      return;
    }

    const edit = credits.lastEdit;
    if (edit?.kind !== "order" || edit === original.lastEdit) return;
    const intent: CreditOrderIntent = {
      before: edit.before,
      after: edit.after,
      starterRows: edit.starter ? credits.list.filter(credit => edit.before.includes(credit.id)) : undefined,
      writeOutcome: {},
    };
    // The captured database and outline remain the mutation owner. A later
    // order edit is folded into this retained intention before one final put.
    await persistCreditOrderIntent(database, outline, intent, session, sameSession,
      indicate, saved => { if (sameView()) broadcastCreditsUpdate([saved]); });
  },
});

listenerMiddleware.startListening({
  predicate: isUndoRedoAction,
  effect: async (action, listenerApi) => {
    const root = listenerApi.getState() as RootState;
    const historical = root.undoable.present.credits;
    const previous = (listenerApi.getOriginalState() as RootState).undoable.present.credits;
    if (historical === previous) return;
    const sameOutline = _.isEqual(previous.indexOwner, historical.indexOwner);
    const undo = action.type === "@@redux-undo/UNDO";
    const edit = sameOutline && previous.lastEdit !== historical.lastEdit
      ? (undo ? previous.lastEdit : historical.lastEdit)
      : undefined;
    const restored = { ...previous, lastEdit: sameOutline ? historical.lastEdit : previous.lastEdit };
    if (edit?.kind === "setting") restored[edit.field] = undo ? edit.before : edit.after;
    listenerApi.dispatch(creditsSlice.actions.restoreCreditsAfterUndo(restored));

    const database = db;
    const outline = currentCreditsOutline(root);
    const owner = previous.indexOwner;
    if (!edit || !database || !outline || owner?.database !== database.name || owner.outlineId !== outline) return;
    const session = getContentDatabaseSessionToken(database.name);
    const church = globalFireDbInfo?.churchId;
    const canCommit = () => db === database &&
      getContentDatabaseSessionToken(database.name) === session &&
      globalFireDbInfo?.churchId === church;
    const canBroadcast = () => canCommit() && db === database && globalFireDbInfo?.churchId === church &&
      currentCreditsOutline(listenerApi.getState() as RootState) === outline;

    if (edit.kind === "order") {
      const indicate = (failed: boolean) => {
        if (canBroadcast()) {
          listenerApi.dispatch(creditsSlice.actions.setOrderSaveFailed(failed));
        }
      };
      const intent: CreditOrderIntent = {
        before: undo ? edit.after : edit.before,
        after: undo ? edit.before : edit.after,
        writeOutcome: {},
      };
      await persistCreditOrderIntent(database, outline, intent, session, canCommit,
        indicate, saved => { if (canBroadcast()) broadcastCreditsUpdate([saved]); });
      return;
    }

    const entries = getCreditUndoRedoEntries(
      database,
      session,
      edit.kind === "setting" ? CREDIT_SETTINGS_RECOVERY_SCOPE : outline,
      true,
    )!;
    if (edit.kind === "row") {
      const baseline = undo ? edit.after : edit.before;
      const desired = undo ? edit.before : edit.after;
      const fields: CreditUndoRedoField[] = (["heading", "text", "hidden"] as const)
        .filter(field => baseline[field] !== desired[field]);
      const pending: PendingCreditUndoRedo[] = [];
      for (const field of fields) {
        const key = JSON.stringify(["row", desired.id, field]);
        const entry: PendingCreditUndoRedo = {
          key,
          kind: "row",
          id: desired.id,
          field,
          baseline,
          desired,
          projected: restored.list.find(credit => credit.id === desired.id) ?? desired,
          state: "saving",
          version: nextCreditUndoRedoVersion(database, JSON.stringify([outline, key])),
        };
        entries.set(key, entry);
        pending.push(entry);
      }
      refreshCreditUndoRedoStatus(database, session, outline, listenerApi);
      for (const entry of pending) {
        if (!entries.has(entry.key) || entries.get(entry.key)?.version !== entry.version) continue;
        if (!undoRedoEntryMatchesProjection(entry, outline, database, listenerApi)) {
          entries.delete(entry.key);
          refreshCreditUndoRedoStatus(database, session, outline, listenerApi);
          continue;
        }
        await persistCreditUndoRedoEntry(database, outline, session, entry, canCommit, listenerApi, false, canBroadcast);
      }
      return;
    }

    const desired = undo ? edit.before : edit.after;
    const baseline = undo ? edit.after : edit.before;
    const key = JSON.stringify(["setting", edit.field]);
    const entry: PendingCreditUndoRedo = {
      key,
      kind: "setting",
      field: edit.field,
      baseline,
      desired,
      state: "saving",
      version: nextCreditUndoRedoVersion(database, JSON.stringify([CREDIT_SETTINGS_RECOVERY_SCOPE, key])),
    };
    entries.set(key, entry);
    refreshCreditUndoRedoStatus(database, session, outline, listenerApi);
    await persistCreditUndoRedoEntry(database, outline, session, entry, canCommit, listenerApi, false, canBroadcast);
  },
});

listenerMiddleware.startListening({
  matcher: isAnyOf(creditsSlice.actions.updateCredit, creditsSlice.actions.updateCreditFromGeneration),
  effect: (action, listenerApi) => {
    const root = listenerApi.getState() as RootState;
    const original = listenerApi.getOriginalState() as RootState;
    const database = db;
    const outline = currentCreditsOutline(root);
    if (!database || !outline) return;
    const session = getContentDatabaseSessionToken(database.name);
    const id = creditsSlice.actions.updateCredit.match(action)
      ? action.payload.id
      : creditsSlice.actions.updateCreditFromGeneration.match(action)
        ? action.payload.id
        : undefined;
    if (!id) return;
    const before = original.undoable.present.credits.list.find(credit => credit.id === id);
    const after = root.undoable.present.credits.list.find(credit => credit.id === id);
    if (!before || !after) return;
    const changedFields: CreditUndoRedoField[] = (["heading", "text", "hidden"] as const)
      .filter(field => before[field] !== after[field]);
    if (!changedFields.length) return;
    const entries = getCreditUndoRedoEntries(database, session, outline);
    for (const field of changedFields) entries?.delete(JSON.stringify(["row", id, field]));
    refreshCreditUndoRedoStatus(database, session, outline, listenerApi);
  },
});

listenerMiddleware.startListening({
  matcher: creditsSlice.actions.retryUndoRedoSave.match,
  effect: async (_action, listenerApi) => {
    const root = listenerApi.getState() as RootState;
    const database = db;
    const outline = currentCreditsOutline(root);
    const credits = root.undoable.present.credits;
    if (!database || !outline || credits.indexOwner?.database !== database.name ||
        credits.indexOwner.outlineId !== outline) return;
    const session = getContentDatabaseSessionToken(database.name);
    const church = globalFireDbInfo?.churchId;
    const isCurrent = () => db === database &&
      getContentDatabaseSessionToken(database.name) === session &&
      globalFireDbInfo?.churchId === church;
    const canBroadcast = () => isCurrent() && db === database && globalFireDbInfo?.churchId === church &&
      currentCreditsOutline(listenerApi.getState() as RootState) === outline;
    const entries = new Map([
      ...(getCreditUndoRedoEntries(database, session, outline) ?? []),
      ...(getCreditUndoRedoEntries(database, session, CREDIT_SETTINGS_RECOVERY_SCOPE) ?? []),
    ]);
    if (!entries.size || [...entries.values()].some(entry => entry.state === "saving")) return;
    for (const entry of entries.values()) {
      if (!isCurrent()) return;
      const applyConflict = entry.state === "conflict";
      entry.state = "saving";
      refreshCreditUndoRedoStatus(database, session, outline, listenerApi);
      await persistCreditUndoRedoEntry(
        database, outline, session, entry, isCurrent, listenerApi, applyConflict, canBroadcast,
      );
    }
  },
});

// Each Firebase setting has its own debounce, driven only by an authored action.
for (const [field, author] of [
  ["transitionScene", creditsSlice.actions.setTransitionScene],
  ["creditsScene", creditsSlice.actions.setCreditsScene],
  ["scheduleName", creditsSlice.actions.setScheduleName],
] as const) {
  listenerMiddleware.startListening({
    matcher: author.match,
    effect: async (_action, listenerApi) => {
      const val = (listenerApi.getState() as RootState).undoable.present.credits[field];
      const firebase = globalFireDbInfo?.db;
      const church = globalFireDbInfo?.churchId;
      const database = db;
      const previousValue = (listenerApi.getOriginalState() as RootState).undoable.present.credits[field];
      if (previousValue !== val && database) {
        const session = getContentDatabaseSessionToken(database.name);
        getCreditUndoRedoEntries(database, session, CREDIT_SETTINGS_RECOVERY_SCOPE)
          ?.delete(JSON.stringify(["setting", field]));
        const outline = currentCreditsOutline(listenerApi.getState() as RootState);
        if (outline) refreshCreditUndoRedoStatus(database, session, outline, listenerApi);
      }
      if (!firebase || !church || !database || !globalFireDbInfo.writeCapabilities?.presentation) return;
      const session = getContentDatabaseSessionToken(database.name);
      listenerApi.cancelActiveListeners();
      await listenerApi.delay(1500);
      if (globalFireDbInfo.db !== firebase || globalFireDbInfo.churchId !== church ||
          db !== database || getContentDatabaseSessionToken(database.name) !== session ||
          !globalFireDbInfo.writeCapabilities?.presentation ||
          (listenerApi.getState() as RootState).undoable.present.credits[field] !== val) return;
      await set(ref(firebase, getChurchDataPath(church, "credits", field)), val)
        .catch(error => console.error("Could not publish credits settings", error));
    },
  });
}

// Existing legacy outlines can still adopt the legacy index when made active.
listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) =>
    !isStoreResetAction(action) &&
    (currentState as RootState).undoable.present.itemLists.activeList?._id !==
      (previousState as RootState).undoable.present.itemLists.activeList?._id,
  effect: async (_action, listenerApi) => {
    const outline = (listenerApi.getState() as RootState).undoable.present.itemLists.activeList?._id;
    const database = db;
    const church = globalFireDbInfo?.churchId;
    if (!outline) {
      listenerApi.dispatch(creditsSlice.actions.updateLiveCreditsFromRemote([]));
      const firebase = globalFireDbInfo?.db;
      const databaseAtStart = db;
      const sessionToken = databaseAtStart
        ? getContentDatabaseSessionToken(databaseAtStart.name)
        : undefined;
      const isCurrentClear = () => firebase !== undefined &&
        globalFireDbInfo.db === firebase &&
        globalFireDbInfo.churchId === church &&
        globalFireDbInfo.writeCapabilities?.presentation === true &&
        db === databaseAtStart &&
        (!databaseAtStart || getContentDatabaseSessionToken(databaseAtStart.name) === sessionToken) &&
        !(listenerApi.getState() as RootState).undoable.present.itemLists.activeList?._id;
      if (firebase && church && isCurrentClear()) {
        void publishOrderedCreditsList(firebase, church, [], isCurrentClear)
          .then((committed) => {
            if (!committed && isCurrentClear()) {
              console.error("Could not clear published credits because the publication was superseded");
            }
          })
          .catch(error => console.error("Could not clear published credits", error));
      }
      return;
    }
    if (!database || !globalFireDbInfo?.writeCapabilities?.presentation) return;
    const session = getContentDatabaseSessionToken(database.name);
    try {
      await migrateLegacyCreditsToActiveOutlineIfNeeded(database, outline, () =>
        db === database && globalFireDbInfo.churchId === church &&
        globalFireDbInfo.writeCapabilities.presentation &&
        getContentDatabaseSessionToken(database.name) === session);
    } catch (error) {
      console.error("Could not copy legacy credits", error);
    }
  },
});

// handle updating media
type PendingMediaPersistenceState = Pick<RootState["media"], "list" | "folders">;
const mediaSaveQueues = new WeakMap<PouchDB.Database, Promise<void>>();
let pendingMediaPersistence: {
  db: PouchDB.Database;
  state: PendingMediaPersistenceState;
  inFlightRemoteChanges?: Set<{
    itemIds: Set<string>;
    folderIds: Set<string>;
  }>;
} | null = null;

listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    const state = (currentState as RootState).media;
    // Don't save until initialization is complete
    if (!state.isInitialized) return false;

    const excluded = isAnyOf(
      mediaItemsSlice.actions.initiateMediaList,
      mediaItemsSlice.actions.initiateMediaFromDoc,
      mediaItemsSlice.actions.syncMediaFromRemote,
      mediaItemsSlice.actions.updateMediaListFromRemote,
      mediaItemsSlice.actions.upsertMediaItemFromRemote,
      mediaItemsSlice.actions.removeMediaItemFromRemote,
      mediaItemsSlice.actions.updateMediaFoldersFromRemote,
      mediaItemsSlice.actions.setIsInitialized,
      mediaItemsSlice.actions.setLoadStatus,
    );
    return (
      (currentState as RootState).media !==
        (previousState as RootState).media &&
      !excluded(action) &&
      !isStoreResetAction(action)
    );
  },

  effect: async (action, listenerApi) => {
    const dbAtStart = db;
    const beforeAction = (listenerApi.getOriginalState() as RootState).media;
    if (!dbAtStart) return;
    if (!pendingMediaPersistence || pendingMediaPersistence.db !== dbAtStart) {
      pendingMediaPersistence = {
        db: dbAtStart,
        state: { list: beforeAction.list, folders: beforeAction.folders },
      };
    }
    const baseline = pendingMediaPersistence;

    listenerApi.dispatch(
      autosaveIndicatorSlice.actions.beginKeyedDebouncedSave(
        AUTOSAVE_DEBOUNCE_KEYS.media,
      ),
    );
    try {
      listenerApi.cancelActiveListeners();
      await listenerApi.delay(1500);

      // A reset, remote update, reinitialization, or database switch makes this
      // delayed save stale. Never let it replace a newer document snapshot.
      const mediaSaveIsCurrent = () => {
        const currentMedia = (listenerApi.getState() as RootState).media;
        return Boolean(dbAtStart && db === dbAtStart && pendingMediaPersistence === baseline && currentMedia.isInitialized);
      };
      if (!mediaSaveIsCurrent()) return;

      const previousSave = mediaSaveQueues.get(dbAtStart) ?? Promise.resolve();
      const queuedSave = previousSave.catch(() => undefined).then(async () => {
        if (!mediaSaveIsCurrent()) return;
        const latestMedia = (listenerApi.getState() as RootState).media;
        const remoteChanges = { itemIds: new Set<string>(), folderIds: new Set<string>() };
        baseline.inFlightRemoteChanges ??= new Set();
        baseline.inFlightRemoteChanges.add(remoteChanges);
        try {
          const changedDocs = await persistMediaStateChanges(
            dbAtStart,
            baseline.state,
            { list: latestMedia.list, folders: latestMedia.folders },
            mediaSaveIsCurrent,
            {
              canCommitItem: (id) => !remoteChanges.itemIds.has(id),
              canCommitFolders: () => remoteChanges.folderIds.size === 0,
            },
          );
          // Redux changes after Pouch commits do not invalidate the commit. They
          // do affect which rows are still authoritative for broadcast/cache.
          if (!mediaSaveIsCurrent()) return;
          const currentMedia = (listenerApi.getState() as RootState).media;
          const committedItems = new Map<string, Record<string, unknown>>();
          const committedItemDeletes = new Set<string>();
          let committedFolders: typeof baseline.state.folders | undefined;
          changedDocs.forEach((value) => {
            if (!value || typeof value !== "object") return;
            const doc = value as Record<string, unknown>;
            if (doc._id === "media-folders" && Array.isArray(doc.folders)) {
              committedFolders = doc.folders as typeof baseline.state.folders;
              return;
            }
            if (typeof doc._id !== "string" || !doc._id.startsWith("media-item:")) return;
            const id = doc._id.slice("media-item:".length);
            if (doc._deleted === true) {
              committedItemDeletes.add(id);
              return;
            }
            const row = { ...doc };
            delete row._id;
            delete row._rev;
            delete row.docType;
            committedItems.set(id, row);
          });
          const rebaseCommittedRows = <T extends { id: string }>(
            acknowledgedRows: T[],
            persistedRows: Map<string, Record<string, unknown>>,
            deletedIds: Set<string>,
            authoritativeRows: T[],
            remoteChangedIds: Set<string>,
          ) => {
            const rows = new Map(acknowledgedRows.map((row) => [row.id, row]));
            const authoritativeById = new Map(authoritativeRows.map((row) => [row.id, row]));
            persistedRows.forEach((row, id) => {
              if (!remoteChangedIds.has(id)) rows.set(id, row as T);
            });
            deletedIds.forEach((id) => {
              if (!remoteChangedIds.has(id)) rows.delete(id);
            });
            remoteChangedIds.forEach((id) => {
              const row = authoritativeById.get(id);
              if (row) rows.set(id, row);
              else rows.delete(id);
            });
            return [...rows.values()];
          };
          // Advance only rows Pouch actually committed. Newer local edits stay
          // dirty against the acknowledged value and are saved by the next queue entry.
          baseline.state = {
            list: rebaseCommittedRows(
              baseline.state.list,
              committedItems,
              committedItemDeletes,
              currentMedia.list,
              remoteChanges.itemIds,
            ),
            folders: rebaseCommittedRows(
              committedFolders ?? baseline.state.folders,
              new Map(),
              new Set(),
              currentMedia.folders,
              remoteChanges.folderIds,
            ),
          };
          if (
            JSON.stringify(baseline.state.list) === JSON.stringify(currentMedia.list) &&
            JSON.stringify(baseline.state.folders) === JSON.stringify(currentMedia.folders)
          ) {
            if (pendingMediaPersistence === baseline) pendingMediaPersistence = null;
          }

          const broadcastDocs = changedDocs.filter((value) => {
            if (!value || typeof value !== "object") return true;
            const doc = value as { _id?: unknown };
            if (typeof doc._id !== "string") return true;
            if (doc._id.startsWith("media-item:")) {
              return !remoteChanges.itemIds.has(doc._id.slice("media-item:".length));
            }
            if (doc._id === "media-folders") return remoteChanges.folderIds.size === 0;
            return true;
          });

          // Pouch has committed the docs. Publish each still-authoritative local
          // commit even when a newer local snapshot is waiting for its own save.
          if (broadcastDocs.length > 0) {
            safePostMessage({
              type: "update",
              data: { docs: broadcastDocs, hostId: globalHostId },
            });
          }

          // Cache the currently authoritative Redux list, including remote row
          // wins and any newer local edit that is still pending persistence.
          if (window.electronAPI) {
            try {
              const urlArray = extractMediaUrlsFromBackgrounds(currentMedia.list);
              const electronAPI = window.electronAPI as unknown as {
                syncMediaCache: (
                  urls: string[],
                ) => Promise<{ downloaded: number; cleaned: number }>;
                getMediaCacheMap: () => Promise<Record<string, string>>;
              };
              await electronAPI.syncMediaCache(urlArray);
              const map = await electronAPI.getMediaCacheMap();
              listenerApi.dispatch(setMediaCacheMap(map));
            } catch (error) {
              console.error(
                "Error syncing media cache after media list save:",
                error,
              );
            }
          }
        } finally {
          baseline.inFlightRemoteChanges?.delete(remoteChanges);
          if (baseline.inFlightRemoteChanges?.size === 0) {
            delete baseline.inFlightRemoteChanges;
          }
        }
      });
      mediaSaveQueues.set(dbAtStart, queuedSave.then(() => undefined, () => undefined));
      try {
        await queuedSave;
      } catch (error) {
        console.error(
          "Failed to persist media library to PouchDB (debounced listener):",
          error,
        );
      }
    } finally {
      listenerApi.dispatch(
        autosaveIndicatorSlice.actions.endKeyedDebouncedSave(
          AUTOSAVE_DEBOUNCE_KEYS.media,
        ),
      );
    }
  },
});

// Initialization and session resets replace the local media baseline. Remote
// media actions leave a pending local save alive; it reads the latest Redux
// state when its debounce expires so unrelated replicated changes are retained.
listenerMiddleware.startListening({
  predicate: (action) =>
    mediaItemsSlice.actions.initiateMediaList.match(action) ||
    mediaItemsSlice.actions.initiateMediaFromDoc.match(action) ||
    mediaItemsSlice.actions.syncMediaFromRemote.match(action) ||
    mediaItemsSlice.actions.updateMediaListFromRemote.match(action) ||
    mediaItemsSlice.actions.upsertMediaItemFromRemote.match(action) ||
    mediaItemsSlice.actions.removeMediaItemFromRemote.match(action) ||
    mediaItemsSlice.actions.updateMediaFoldersFromRemote.match(action) ||
    isStoreResetAction(action),
  effect: (action, listenerApi) => {
    const baseline = pendingMediaPersistence;
    if (!baseline) return;
    if (
      mediaItemsSlice.actions.initiateMediaList.match(action) ||
      mediaItemsSlice.actions.initiateMediaFromDoc.match(action) ||
      isStoreResetAction(action)
    ) {
      pendingMediaPersistence = null;
      return;
    }

    const before = (listenerApi.getOriginalState() as RootState).media;
    const after = (listenerApi.getState() as RootState).media;
    const changedIds = <T extends { id: string }>(left: T[], right: T[]) => {
      const leftById = new Map(left.map((item) => [item.id, item]));
      const rightById = new Map(right.map((item) => [item.id, item]));
      return new Set(
        [...new Set([...leftById.keys(), ...rightById.keys()])].filter(
          (id) => JSON.stringify(leftById.get(id)) !== JSON.stringify(rightById.get(id)),
        ),
      );
    };
    const remoteChangedIds = changedIds(before.list, after.list);
    baseline.inFlightRemoteChanges?.forEach((changes) => {
      remoteChangedIds.forEach((id) => changes.itemIds.add(id));
    });
    // Remote writes remain authoritative for the rows they change. Rebase only
    // those rows so other local edits stay pending and can still be persisted.
    const rebaseChangedRows = <T extends { id: string }>(
      baselineRows: T[],
      remoteRows: T[],
      changedIdsSet: Set<string>,
    ) => {
      const rows = new Map(baselineRows.map((row) => [row.id, row]));
      const remoteById = new Map(remoteRows.map((row) => [row.id, row]));
      changedIdsSet.forEach((id) => {
        const remoteRow = remoteById.get(id);
        if (remoteRow) rows.set(id, remoteRow);
        else rows.delete(id);
      });
      return [...rows.values()];
    };
    if (remoteChangedIds.size > 0) {
      baseline.state = {
        ...baseline.state,
        list: rebaseChangedRows(baseline.state.list, after.list, remoteChangedIds),
      };
    }

    const remoteChangedFolderIds = changedIds(
      before.folders,
      after.folders,
    );
    baseline.inFlightRemoteChanges?.forEach((changes) => {
      remoteChangedFolderIds.forEach((id) => changes.folderIds.add(id));
    });
    if (remoteChangedFolderIds.size > 0) {
      baseline.state = {
        ...baseline.state,
        folders: rebaseChangedRows(
          baseline.state.folders,
          after.folders,
          remoteChangedFolderIds,
        ),
      };
    }
    if (
      !baseline.inFlightRemoteChanges?.size &&
      JSON.stringify(baseline.state.list) === JSON.stringify(after.list) &&
      JSON.stringify(baseline.state.folders) === JSON.stringify(after.folders)
    ) {
      pendingMediaPersistence = null;
    }
  },
});

// Sync media cache when v2 media items are updated from remote.
listenerMiddleware.startListening({
  predicate: (action) =>
    mediaItemsSlice.actions.syncMediaFromRemote.match(action) ||
    mediaItemsSlice.actions.updateMediaListFromRemote.match(action) ||
    mediaItemsSlice.actions.upsertMediaItemFromRemote.match(action) ||
    mediaItemsSlice.actions.removeMediaItemFromRemote.match(action),
  effect: async (action, listenerApi) => {
    if (!window.electronAPI) return;

    listenerApi.cancelActiveListeners();
    await listenerApi.delay(2000);

    try {
      const list = (listenerApi.getState() as RootState).media.list;
      const urlArray = extractMediaUrlsFromBackgrounds(list);
      const electronAPI = window.electronAPI as unknown as {
        syncMediaCache: (
          urls: string[],
        ) => Promise<{ downloaded: number; cleaned: number }>;
        getMediaCacheMap: () => Promise<Record<string, string>>;
      };
      if (urlArray.length > 0) {
        await electronAPI.syncMediaCache(urlArray);
      } else {
        await electronAPI.syncMediaCache([]);
      }
      const map = await electronAPI.getMediaCacheMap();
      listenerApi.dispatch(setMediaCacheMap(map));
    } catch (error) {
      console.error(
        "Error syncing media cache after remote media list update:",
        error,
      );
    }
  },
});

const preferenceSaveQueues = new WeakMap<PouchDB.Database, Map<symbol | null, Map<string, Promise<void>>>>();

const serializePreferenceSave = <T,>(
  database: PouchDB.Database,
  sessionToken: symbol | null,
  churchId: string | undefined,
  save: () => Promise<T>,
): Promise<T> => {
  const bySession = preferenceSaveQueues.get(database) ?? new Map<symbol | null, Map<string, Promise<void>>>();
  const databaseQueue = bySession.get(sessionToken) ?? new Map<string, Promise<void>>();
  const key = churchId ?? "local";
  const previous = databaseQueue.get(key) ?? Promise.resolve();
  const next = previous.then(save, save);
  const settled = next.then(() => undefined, () => undefined);
  databaseQueue.set(key, settled);
  bySession.set(sessionToken, databaseQueue);
  preferenceSaveQueues.set(database, bySession);
  void settled.then(() => {
    if (databaseQueue.get(key) !== settled) return;
    databaseQueue.delete(key);
    if (databaseQueue.size === 0) bySession.delete(sessionToken);
    if (bySession.size === 0) preferenceSaveQueues.delete(database);
  });
  return next;
};

const preferenceActions = preferencesSlice.actions;
const preferenceFieldByAction: Record<string, keyof PreferencesType> = {
  [preferenceActions.setOverlayTargetOutputIds.type]: "overlayTargetOutputIds",
  [preferenceActions.setDefaultSongBackgroundBrightness.type]: "defaultSongBackgroundBrightness",
  [preferenceActions.setDefaultTimerBackgroundBrightness.type]: "defaultTimerBackgroundBrightness",
  [preferenceActions.setDefaultBibleBackgroundBrightness.type]: "defaultBibleBackgroundBrightness",
  [preferenceActions.setDefaultFreeFormBackgroundBrightness.type]: "defaultFreeFormBackgroundBrightness",
  [preferenceActions.setDefaultSlidesPerRow.type]: "defaultSlidesPerRow",
  [preferenceActions.setDefaultSlidesPerRowMobile.type]: "defaultSlidesPerRowMobile",
  [preferenceActions.setDefaultSlidesPerRowMusic.type]: "defaultSlidesPerRowMusic",
  [preferenceActions.setDefaultSlidesPerRowMusicMobile.type]: "defaultSlidesPerRowMusicMobile",
  [preferenceActions.setDefaultFormattedLyricsPerRow.type]: "defaultFormattedLyricsPerRow",
  [preferenceActions.setDefaultMediaItemsPerRow.type]: "defaultMediaItemsPerRow",
};
const monitorFieldByAction: Record<string, keyof MonitorSettingsType> = {
  [preferenceActions.setMonitorShowClock.type]: "showClock",
  [preferenceActions.setMonitorShowTimer.type]: "showTimer",
  [preferenceActions.setMonitorClockFontSize.type]: "clockFontSize",
  [preferenceActions.setMonitorTimerFontSize.type]: "timerFontSize",
  [preferenceActions.setMonitorTimerId.type]: "timerId",
  [preferenceActions.setMonitorShowNextSlide.type]: "showNextSlide",
};
const quickLinkActions = new Set<string>([
  preferenceActions.setQuickLinks.type,
  preferenceActions.setSelectedQuickLinkImage.type,
  preferenceActions.setSelectedQuickLinkPresentation.type,
]);
const preferenceMutationActions = new Set([
  preferenceActions.setDefaultPreferences.type,
  ...Object.keys(preferenceFieldByAction),
  ...Object.keys(monitorFieldByAction),
  ...quickLinkActions,
  preferenceActions.replaceMediaReferencesInPreferences.type,
]);

const changedFields = <T extends Record<string, unknown>>(before: T, after: T): Partial<T> =>
  Object.fromEntries(Object.entries(after).filter(([key, value]) => !_.isEqual(before[key], value))) as Partial<T>;

const getPreferenceMutations = (
  action: { type: string; payload?: unknown },
  currentRoot: RootState,
  previousRoot: RootState,
): PreferenceMutationValues | undefined => {
  if (!isUndoRedoAction(action) && !preferenceMutationActions.has(action.type)) return;
  const current = currentRoot.undoable.present.preferences;
  const previous = previousRoot.undoable.present.preferences;
  const result: PreferenceMutationValues = {};

  if (isUndoRedoAction(action)) {
    const preferenceFields = changedFields(
      previous.preferences as unknown as Record<string, unknown>,
      current.preferences as unknown as Record<string, unknown>,
    ) as Partial<PreferencesType>;
    const monitorFields = changedFields(
      previous.monitorSettings as unknown as Record<string, unknown>,
      current.monitorSettings as unknown as Record<string, unknown>,
    ) as Partial<MonitorSettingsType>;
    const quickLinks = diffQuickLinks(previous.quickLinks, current.quickLinks);
    if (Object.keys(preferenceFields).length) result.preferences = preferenceFields;
    if (Object.keys(monitorFields).length) result.monitorSettings = monitorFields;
    if (quickLinks.additions.length || quickLinks.updates.length || quickLinks.removals.length || quickLinks.order) {
      result.quickLinks = [quickLinks];
    }
    return Object.keys(result).length ? result : undefined;
  }

  if (preferenceActions.setDefaultPreferences.match(action as never)) {
    result.preferences = action.payload as Partial<PreferencesType>;
  } else if (preferenceActions.replaceMediaReferencesInPreferences.match(action as never)) {
    const preferenceFields = changedFields(
      previous.preferences as unknown as Record<string, unknown>,
      current.preferences as unknown as Record<string, unknown>,
    ) as Partial<PreferencesType>;
    if (Object.keys(preferenceFields).length) result.preferences = preferenceFields;
  } else if (preferenceFieldByAction[action.type]) {
    const key = preferenceFieldByAction[action.type];
    result.preferences = { [key]: current.preferences[key] } as Partial<PreferencesType>;
  }

  if (monitorFieldByAction[action.type]) {
    const key = monitorFieldByAction[action.type];
    if (!_.isEqual(previous.monitorSettings[key], current.monitorSettings[key])) {
      result.monitorSettings = { [key]: current.monitorSettings[key] } as Partial<MonitorSettingsType>;
    }
  }

  if (quickLinkActions.has(action.type) ||
      preferenceActions.replaceMediaReferencesInPreferences.match(action as never)) {
    const quickLinks = diffQuickLinks(previous.quickLinks, current.quickLinks);
    if (quickLinks.additions.length || quickLinks.updates.length || quickLinks.removals.length || quickLinks.order) {
      result.quickLinks = [quickLinks];
    }
  }

  return Object.keys(result).length ? result : undefined;
};

type PreferenceOwner = {
  database: NonNullable<typeof db>;
  sessionToken: symbol | null;
  churchId: string | undefined;
};

type PreferencePublicationRun = {
  running?: Promise<void>;
  generation: number;
  timer?: ReturnType<typeof setTimeout>;
  retryCount: number;
  rerunRequested: boolean;
  pendingIndicator: boolean;
  retired: boolean;
};

const preferencePublicationRuns = new WeakMap<
  NonNullable<typeof db>,
  Map<symbol | null, Map<string, PreferencePublicationRun>>
>();
const preferencePublicationRetryDelays = [1000, 3000, 10000] as const;
let observedPreferenceOwner: PreferenceOwner | undefined;

const preferenceChurchKey = (churchId: string | undefined) => churchId ?? "local";

const samePreferenceOwner = (left: PreferenceOwner | undefined, right: PreferenceOwner | undefined) =>
  left?.database === right?.database &&
  left?.sessionToken === right?.sessionToken &&
  left?.churchId === right?.churchId;

const currentPreferenceOwner = (): PreferenceOwner | undefined => {
  if (!db) return;
  return {
    database: db,
    sessionToken: getContentDatabaseSessionToken(db.name),
    churchId: globalFireDbInfo?.churchId,
  };
};

const isCurrentPreferenceOwner = (owner: PreferenceOwner) =>
  db === owner.database &&
  getContentDatabaseSessionToken(owner.database.name) === owner.sessionToken &&
  globalFireDbInfo?.churchId === owner.churchId;

const getPreferencePublicationRun = (
  owner: PreferenceOwner,
  create: boolean,
): PreferencePublicationRun | undefined => {
  let sessions = preferencePublicationRuns.get(owner.database);
  if (!sessions && create) {
    sessions = new Map();
    preferencePublicationRuns.set(owner.database, sessions);
  }
  let churches = sessions?.get(owner.sessionToken);
  if (!churches && create) {
    churches = new Map();
    sessions?.set(owner.sessionToken, churches);
  }
  const key = preferenceChurchKey(owner.churchId);
  let run = churches?.get(key);
  if (!run && create) {
    run = {
      generation: 0,
      retryCount: 0,
      rerunRequested: false,
      pendingIndicator: false,
      retired: false,
    };
    churches?.set(key, run);
  }
  return run;
};

const removePreferencePublicationRun = (owner: PreferenceOwner, run: PreferencePublicationRun) => {
  const sessions = preferencePublicationRuns.get(owner.database);
  const churches = sessions?.get(owner.sessionToken);
  const key = preferenceChurchKey(owner.churchId);
  if (churches?.get(key) !== run) return;
  churches.delete(key);
  if (churches.size === 0) sessions?.delete(owner.sessionToken);
  if (sessions?.size === 0) preferencePublicationRuns.delete(owner.database);
};

const setPreferencePublicationPending = (
  owner: PreferenceOwner,
  run: PreferencePublicationRun,
  pending: boolean,
) => {
  if (run.retired || run.pendingIndicator === pending) return;
  run.pendingIndicator = pending;
  store.dispatch(pending
    ? autosaveIndicatorSlice.actions.beginKeyedDebouncedSave(AUTOSAVE_DEBOUNCE_KEYS.preferencePublication)
    : autosaveIndicatorSlice.actions.endKeyedDebouncedSave(AUTOSAVE_DEBOUNCE_KEYS.preferencePublication));
  if (!pending) removePreferencePublicationRun(owner, run);
};

const retirePreferencePublicationOwner = (owner: PreferenceOwner) => {
  retirePreferenceMutations(owner.database, owner.sessionToken, owner.churchId);
  const run = getPreferencePublicationRun(owner, false);
  if (!run) return;
  run.retired = true;
  run.generation += 1;
  run.running = undefined;
  run.rerunRequested = false;
  if (run.timer !== undefined) clearTimeout(run.timer);
  if (run.pendingIndicator) {
    run.pendingIndicator = false;
    store.dispatch(autosaveIndicatorSlice.actions.endKeyedDebouncedSave(
      AUTOSAVE_DEBOUNCE_KEYS.preferencePublication,
    ));
  }
  removePreferencePublicationRun(owner, run);
};

const monitorFirebasePending = (owner: PreferenceOwner) =>
  getPendingPreferenceMutations(owner.database, owner.sessionToken, owner.churchId)
    .some((mutation) => mutation.values.monitorSettingsFirebase !== undefined);

const requestMonitorSettingsPublication = (
  owner: PreferenceOwner,
  resetRetries = false,
) => {
  if (!isCurrentPreferenceOwner(owner)) return;
  const pending = getPendingPreferenceMutations(owner.database, owner.sessionToken, owner.churchId);
  if (!pending.some((mutation) => mutation.values.monitorSettingsFirebase !== undefined)) {
    const existing = getPreferencePublicationRun(owner, false);
    if (existing) setPreferencePublicationPending(owner, existing, false);
    return;
  }

  const run = getPreferencePublicationRun(owner, true)!;
  setPreferencePublicationPending(owner, run, true);
  if (resetRetries) run.retryCount = 0;
  if (run.running) {
    if (!resetRetries) {
      run.rerunRequested = true;
      return;
    }
    // A Firebase promise can remain unsettled through a disconnect. Fence that
    // attempt immediately so reconnect or an explicit retry can make progress.
    // Its transaction callback observes the generation change before commit.
    run.generation += 1;
    run.running = undefined;
    run.rerunRequested = false;
  }
  if (run.timer !== undefined) {
    if (!resetRetries) return;
    clearTimeout(run.timer);
    run.timer = undefined;
  }

  const firebase = globalFireDbInfo.db;
  if (!firebase || !owner.churchId || !globalFireDbInfo.isConnected ||
      globalFireDbInfo.writeCapabilities?.presentation !== true || !remoteContentDb) return;

  const isAuthorizedConnection = () =>
    isCurrentPreferenceOwner(owner) &&
    globalFireDbInfo.db === firebase &&
    globalFireDbInfo.isConnected === true &&
    globalFireDbInfo.writeCapabilities?.presentation === true;

  const runGeneration = ++run.generation;
  run.running = (async () => {
    await Promise.resolve();
    let retryableFailure = false;
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (run.retired || !isAuthorizedConnection()) return;
        const pendingNow = getPendingPreferenceMutations(owner.database, owner.sessionToken, owner.churchId);
        const eligible = pendingNow.filter((mutation) =>
          mutation.values.monitorSettingsFirebase !== undefined &&
          !mutation.pendingSections.includes("monitorSettings"),
        );
        if (!eligible.length) return;

        const replicationFence = getLiveContentReplicationFence(
          owner.database.name,
          owner.sessionToken,
        );
        if (!replicationFence || !isContentReplicationIdle(owner.database.name)) return;

        const latest = eligible[eligible.length - 1];
        const latestSequence = latest.sequence;
        const authorityRevision = currentWriteAuthorityRevision();
        const firebaseSessionRevision = getFirebaseWriteSessionRevision();
        const remoteDatabase = remoteContentDb;
        const isCurrentAttempt = () =>
          !run.retired &&
          run.generation === runGeneration &&
          isAuthorizedConnection() &&
          globalFireDbInfo.db === firebase &&
          remoteContentDb === remoteDatabase &&
          currentWriteAuthorityRevision() === authorityRevision &&
          getFirebaseWriteSessionRevision() === firebaseSessionRevision &&
          isContentReplicationIdle(owner.database.name) &&
          isLiveContentReplicationFenceCurrent(owner.database.name, replicationFence) &&
          !getPendingPreferenceMutations(owner.database, owner.sessionToken, owner.churchId)
            .some((mutation) => mutation.sequence > latestSequence &&
              mutation.values.monitorSettingsFirebase !== undefined);

        let sequence = latest.firebasePublicationSequence;
        if (sequence === undefined) {
          sequence = await allocateMonitorSettingsPublicationSequence(
            firebase,
            owner.churchId!,
            isCurrentAttempt,
          );
          if (!sequence) {
            // A transaction can be declined without throwing when it cannot
            // reserve against the current RTDB value. Keep eligible work on
            // the bounded retry path while this owner remains authorized.
            retryableFailure = isCurrentAttempt();
            break;
          }
          if (!isCurrentAttempt()) return;
          setPreferenceFirebasePublicationSequence(
            owner.database,
            owner.sessionToken,
            owner.churchId,
            latestSequence,
            sequence,
          );
        }

        const saved = await readFreshSavedMonitorSettings(
          owner.database,
          remoteDatabase,
          isCurrentAttempt,
        );
        if (!saved) {
          retryableFailure = isCurrentAttempt();
          break;
        }

        const authoredFields = Object.assign(
          {},
          ...eligible.map((mutation) => mutation.values.monitorSettingsFirebase),
        ) as Partial<MonitorSettingsType>;
        const patch = Object.fromEntries(
          Object.keys(authoredFields).map((field) => [
            field,
            saved.settings[field as keyof MonitorSettingsType],
          ]),
        ) as Partial<MonitorSettingsType>;
        const result = await publishMonitorSettingsIfCurrent(
          firebase,
          owner.churchId!,
          sequence,
          saved,
          patch,
          isCurrentAttempt,
        );
        if (result === "published" || result === "already-synchronized") {
          acknowledgePreferenceMutations(
            owner.database,
            owner.sessionToken,
            owner.churchId,
            eligible.map(({ sequence: mutationSequence }) => mutationSequence),
            "monitorSettingsFirebase",
          );
          run.retryCount = 0;
          continue;
        }
        if (result === "superseded") {
          const nextSequence = await allocateMonitorSettingsPublicationSequence(
            firebase,
            owner.churchId!,
            isCurrentAttempt,
          );
          if (nextSequence && isCurrentAttempt()) {
            setPreferenceFirebasePublicationSequence(
              owner.database,
              owner.sessionToken,
              owner.churchId,
              latestSequence,
              nextSequence,
            );
            if (attempt === 1) {
              // Keep the latest ticket for the bounded retry timer. Without
              // this transition, loop exhaustion strands pending work until
              // an unrelated reconnect or operator edit arrives.
              retryableFailure = true;
              break;
            }
            continue;
          }
        }
        retryableFailure = result === "not-committed" || result === "superseded";
        break;
      }
    } catch (error) {
      retryableFailure = isAuthorizedConnection();
      console.error("Could not publish saved monitor settings", error);
    } finally {
      if (run.generation !== runGeneration) return;
      run.running = undefined;
      if (run.retired) return;
      if (!monitorFirebasePending(owner)) {
        setPreferencePublicationPending(owner, run, false);
        return;
      }
      if (run.rerunRequested) {
        run.rerunRequested = false;
        requestMonitorSettingsPublication(owner);
        return;
      }
      if (retryableFailure && isAuthorizedConnection() &&
          run.retryCount < preferencePublicationRetryDelays.length) {
        const delay = preferencePublicationRetryDelays[run.retryCount++];
        run.timer = setTimeout(() => {
          run.timer = undefined;
          requestMonitorSettingsPublication(owner);
        }, delay);
      }
    }
  })();
};

const syncPreferencePublicationOwner = (retry = true) => {
  const next = currentPreferenceOwner();
  if (!samePreferenceOwner(observedPreferenceOwner, next)) {
    if (observedPreferenceOwner) retirePreferencePublicationOwner(observedPreferenceOwner);
    observedPreferenceOwner = next;
  }
  if (next) requestMonitorSettingsPublication(next, retry);
};

// Only authored setting actions enqueue document patches. Hydration, remote
// projection, navigation, and render-only Redux changes have no write path.
listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    const state = (currentState as RootState).undoable.present.preferences;
    if (!state.isInitialized) return false;
    const isMonitorAction = monitorFieldByAction[action.type] !== undefined;
    return !isStoreResetAction(action) && (isMonitorAction || Boolean(
      getPreferenceMutations(action, currentState as RootState, previousState as RootState),
    ));
  },

  effect: async (action, listenerApi) => {
    const dbAtStart = db;
    const sessionToken = dbAtStart ? getContentDatabaseSessionToken(dbAtStart.name) : null;
    const fireDbAtStart = globalFireDbInfo.db;
    const fireChurchIdAtStart = globalFireDbInfo.churchId;
    if (!dbAtStart) return;
    const mutation = getPreferenceMutations(
      action,
      listenerApi.getState() as RootState,
      listenerApi.getOriginalState() as RootState,
    );
    const owner = {
      database: dbAtStart,
      sessionToken,
      churchId: fireChurchIdAtStart,
    };
    const hasPendingLocalPersistence = getPendingPreferenceMutations(
      dbAtStart,
      sessionToken,
      fireChurchIdAtStart,
    ).some(({ pendingSections }) =>
      pendingSections.some((section) => section !== "monitorSettingsFirebase"),
    );
    if (!mutation && !hasPendingLocalPersistence) {
      if (monitorFieldByAction[action.type] !== undefined) {
        const publicationRun = getPreferencePublicationRun(owner, false);
        // An explicit repeat should release a pending retry timer. If a
        // publication is already running, let it finish and coalesce one
        // follow-up instead of opening a duplicate transaction concurrently.
        requestMonitorSettingsPublication(owner, !publicationRun?.running);
      }
      return;
    }
    if (!mutation && monitorFieldByAction[action.type] === undefined) return;

    const queuedMutation = mutation && fireChurchIdAtStart && mutation.monitorSettings
      ? { ...mutation, monitorSettingsFirebase: mutation.monitorSettings }
      : mutation;
    if (queuedMutation) {
      enqueuePreferenceMutation(
        dbAtStart,
        sessionToken,
        fireChurchIdAtStart,
        queuedMutation,
      );
    }
    if (queuedMutation?.monitorSettingsFirebase) {
      const publicationRun = getPreferencePublicationRun(owner, true)!;
      setPreferencePublicationPending(owner, publicationRun, true);
    }
    const isCurrentScope = () => db === dbAtStart &&
      globalFireDbInfo.churchId === fireChurchIdAtStart &&
      getContentDatabaseSessionToken(dbAtStart.name) === sessionToken;
    listenerApi.dispatch(
      autosaveIndicatorSlice.actions.beginKeyedDebouncedSave(
        AUTOSAVE_DEBOUNCE_KEYS.preferences,
      ),
    );
    try {
      listenerApi.cancelActiveListeners();
      await listenerApi.delay(1500);
      listenerApi.throwIfCancelled();

      const pendingBeforeSave = getPendingPreferenceMutations(
        dbAtStart,
        sessionToken,
        fireChurchIdAtStart,
      );
      const latestFirebaseMutation = pendingBeforeSave
        .filter(({ values }) => values.monitorSettingsFirebase !== undefined)
        .at(-1);
      if (latestFirebaseMutation && fireDbAtStart && fireChurchIdAtStart &&
          globalFireDbInfo.db === fireDbAtStart && globalFireDbInfo.isConnected &&
          globalFireDbInfo.writeCapabilities?.presentation === true) {
        const authorityRevision = currentWriteAuthorityRevision();
        const firebaseSessionRevision = getFirebaseWriteSessionRevision();
        const isCurrentReservation = () =>
          isCurrentScope() &&
          globalFireDbInfo.db === fireDbAtStart &&
          globalFireDbInfo.isConnected === true &&
          globalFireDbInfo.writeCapabilities?.presentation === true &&
          currentWriteAuthorityRevision() === authorityRevision &&
          getFirebaseWriteSessionRevision() === firebaseSessionRevision &&
          getPendingPreferenceMutations(dbAtStart, sessionToken, fireChurchIdAtStart)
            .filter(({ values }) => values.monitorSettingsFirebase !== undefined)
            .at(-1)?.sequence === latestFirebaseMutation.sequence;
        const reservation = allocateMonitorSettingsPublicationSequence(
          fireDbAtStart,
          fireChurchIdAtStart,
          isCurrentReservation,
        ).then((sequence) => {
          if (sequence && isCurrentReservation()) {
            setPreferenceFirebasePublicationSequence(
              dbAtStart,
              sessionToken,
              fireChurchIdAtStart,
              latestFirebaseMutation.sequence,
              sequence,
            );
            requestMonitorSettingsPublication(owner);
          }
          return sequence;
        }).catch((error) => {
          if (isCurrentScope()) {
            console.error("Could not reserve monitor settings publication", error);
          }
          return undefined;
        });
        let timeout: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          reservation,
          new Promise<void>((resolve) => {
            timeout = setTimeout(resolve, 1000);
          }),
        ]);
        if (timeout !== undefined) clearTimeout(timeout);
        listenerApi.throwIfCancelled();
      }

      try {
        await serializePreferenceSave(dbAtStart, sessionToken, fireChurchIdAtStart, async () => {
        if (!isCurrentScope()) return;
        // Earlier serialized writes may have acknowledged some of the
        // mutations observed before this callback was queued. Read the queue
        // only once this callback owns the persistence boundary so an old
        // snapshot cannot replay acknowledged values over a peer's edit.
        const pending = getPendingPreferenceMutations(
          dbAtStart,
          sessionToken,
          fireChurchIdAtStart,
        );
        if (!pending.length) return;
        const sequencesFor = (section: "preferences" | "quickLinks" | "monitorSettings") =>
          pending
            .filter(({ pendingSections }) => pendingSections.includes(section))
            .map(({ sequence }) => sequence);

        const saved: Array<Record<string, unknown>> = [];

        const preferenceMutations = pending.flatMap(({ values }) =>
          values.preferences ? [values.preferences] : [],
        );
        if (preferenceMutations.length) {
          const preferencePatch = Object.assign({}, ...preferenceMutations);
          const savedPreferences = await persistPreferenceDocMutation<PreferencesType>(
            dbAtStart,
            PREFERENCES_POUCH_ID,
            (current) => mergeSettingsFields(current, preferencePatch),
            defaultPreferencesValue,
            isCurrentScope,
          );
          acknowledgePreferenceMutations(
            dbAtStart,
            sessionToken,
            fireChurchIdAtStart,
            sequencesFor("preferences"),
            "preferences",
          );
          if (savedPreferences) saved.push(savedPreferences);
        }

        const quickLinkMutations = pending.flatMap(({ values }) => values.quickLinks ?? []);
        if (quickLinkMutations.length) {
          const savedQuickLinks = await persistPreferenceDocMutation<QuickLinkType[]>(
            dbAtStart,
            QUICK_LINKS_POUCH_ID,
            (current) => quickLinkMutations.reduce(applyQuickLinkMutation, current),
            defaultQuickLinksValue,
            isCurrentScope,
          );
          acknowledgePreferenceMutations(
            dbAtStart,
            sessionToken,
            fireChurchIdAtStart,
            sequencesFor("quickLinks"),
            "quickLinks",
          );
          if (savedQuickLinks) saved.push(savedQuickLinks);
        }

        let savedMonitorSettings: Record<string, unknown> | undefined;
        const monitorMutations = pending.flatMap(({ values }) =>
          values.monitorSettings ? [values.monitorSettings] : [],
        );
        if (monitorMutations.length) {
          const monitorPatch = Object.assign({}, ...monitorMutations);
          savedMonitorSettings = await persistPreferenceDocMutation<MonitorSettingsType>(
            dbAtStart,
            MONITOR_SETTINGS_POUCH_ID,
            (current) => mergeSettingsFields(current, monitorPatch),
            defaultMonitorSettingsValue,
            isCurrentScope,
          );
          acknowledgePreferenceMutations(
            dbAtStart,
            sessionToken,
            fireChurchIdAtStart,
            sequencesFor("monitorSettings"),
            "monitorSettings",
          );
          if (savedMonitorSettings) saved.push(savedMonitorSettings);
        }

        if (saved.length && isCurrentScope()) {
          safePostMessage({ type: "update", data: { docs: saved, hostId: globalHostId } });
        }
        requestMonitorSettingsPublication(owner, Boolean(queuedMutation?.monitorSettingsFirebase));
        });
      } catch (error) {
        console.error(error);
      }
    } finally {
      listenerApi.dispatch(
        autosaveIndicatorSlice.actions.endKeyedDebouncedSave(
          AUTOSAVE_DEBOUNCE_KEYS.preferences,
        ),
      );
    }
  },
});

// Media route navigation owns one small scoped document and does not autosave
// the unrelated preferences cluster. Each action captures its profile ID.
const mediaFolderSaveQueues = new WeakMap<PouchDB.Database, Map<string, Promise<void>>>();
listenerMiddleware.startListening({
  actionCreator: preferencesSlice.actions.setMediaRouteFolder,
  effect: async (action, listenerApi) => {
    if (!db) return;
    const { controllerProfileId, key, folderId } = action.payload;
    if ((listenerApi.getState() as RootState).undoable.present.preferences.mediaRouteFoldersControllerProfileId !== controllerProfileId) return;
    const id = getControllerMediaRouteFoldersDocId(controllerProfileId);
    const database = db;
    if (!database) return;
    const sessionToken = getContentDatabaseSessionToken(database.name);
    const isCurrentScope = () => db === database &&
      getContentDatabaseSessionToken(database.name) === sessionToken &&
      (listenerApi.getState() as RootState).undoable.present.preferences.mediaRouteFoldersControllerProfileId === controllerProfileId;
    let databaseQueues = mediaFolderSaveQueues.get(database);
    if (!databaseQueues) {
      databaseQueues = new Map();
      mediaFolderSaveQueues.set(database, databaseQueues);
    }
    const previous = databaseQueues.get(id) ?? Promise.resolve();
    const save = previous.catch(() => undefined).then(async () => {
      const saved = await patchControllerMediaRouteFolder(database, controllerProfileId, key, folderId, isCurrentScope);
      const currentState = (listenerApi.getState() as RootState).undoable.present.preferences;
      if (!isCurrentScope() || currentState.mediaRouteFoldersControllerProfileId !== controllerProfileId) return;
      listenerApi.dispatch(preferencesSlice.actions.markMediaRouteFolderPersisted({ controllerProfileId, key, folderId }));
      safePostMessage({ type: "update", data: { docs: [saved], hostId: globalHostId } });
    });
    databaseQueues.set(id, save);
    try {
      await save;
    } catch (error) {
      if (error instanceof Error && error.message === "Controller profile save is no longer active.") return;
      console.error("Could not save controller media folder selection", error);
    } finally {
      if (databaseQueues.get(id) === save) databaseQueues.delete(id);
    }
  },
});

// handle updating overlay templates
const pendingOverlayTemplateMutations = new WeakMap<PouchDB.Database, Map<symbol | null, OverlayTemplatesMutation>>();
listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    const state = (currentState as RootState).undoable.present.overlayTemplates;
    // Don't save until initialization is complete
    if (!state.isInitialized) return false;

    const excluded = isAnyOf(
      overlayTemplatesSlice.actions.initiateTemplates,
      overlayTemplatesSlice.actions.updateTemplatesFromRemote,
      overlayTemplatesSlice.actions.setIsLoading,
      overlayTemplatesSlice.actions.setHasPendingUpdate,
      overlayTemplatesSlice.actions.forceUpdate,
      overlayTemplatesSlice.actions.setIsInitialized,
    );
    const currentTemplates = (currentState as RootState).undoable.present.overlayTemplates;
    const previousTemplates = (previousState as RootState).undoable.present.overlayTemplates;
    const authoredTemplatesChanged = isUndoRedoAction(action)
      ? !_.isEqual(
        { templatesByType: currentTemplates.templatesByType, defaultTemplateIdsByType: currentTemplates.defaultTemplateIdsByType },
        { templatesByType: previousTemplates.templatesByType, defaultTemplateIdsByType: previousTemplates.defaultTemplateIdsByType },
      )
      : currentTemplates !== previousTemplates;
    return (
      authoredTemplatesChanged &&
      !excluded(action) &&
      !!(currentState as RootState).undoable.present.overlayTemplates
        ?.hasPendingUpdate &&
      !isStoreResetAction(action)
    );
  },

  effect: async (action, listenerApi) => {
    const dbAtStart = db;
    if (!dbAtStart) return;
    const sessionToken = getContentDatabaseSessionToken(dbAtStart.name);
    const before = (listenerApi.getOriginalState() as RootState).undoable.present.overlayTemplates;
    const after = (listenerApi.getState() as RootState).undoable.present.overlayTemplates;
    const mutation: OverlayTemplatesMutation = {
      templatesByType: {},
      defaultTemplateIdsByType: {},
    };
    for (const type of Object.keys(after.templatesByType) as (keyof typeof after.templatesByType)[]) {
      if (!_.isEqual(before.templatesByType[type], after.templatesByType[type])) {
        mutation.templatesByType![type] = after.templatesByType[type];
      }
    }
    const defaultTypes = new Set([
      ...Object.keys(before.defaultTemplateIdsByType),
      ...Object.keys(after.defaultTemplateIdsByType),
    ] as (keyof typeof after.templatesByType)[]);
    for (const type of defaultTypes) {
      if (before.defaultTemplateIdsByType[type] !== after.defaultTemplateIdsByType[type]) {
        mutation.defaultTemplateIdsByType![type] = after.defaultTemplateIdsByType[type];
      }
    }
    if (
      Object.keys(mutation.templatesByType!).length === 0 &&
      Object.keys(mutation.defaultTemplateIdsByType!).length === 0
    ) return;
    const pendingBySession = pendingOverlayTemplateMutations.get(dbAtStart) ?? new Map<symbol | null, OverlayTemplatesMutation>();
    const pending = pendingBySession.get(sessionToken) ?? {
      templatesByType: {},
      defaultTemplateIdsByType: {},
    };
    Object.assign(pending.templatesByType!, mutation.templatesByType);
    Object.assign(pending.defaultTemplateIdsByType!, mutation.defaultTemplateIdsByType);
    pendingBySession.set(sessionToken, pending);
    pendingOverlayTemplateMutations.set(dbAtStart, pendingBySession);

    listenerApi.cancelActiveListeners();
    try {
      await listenerApi.delay(1500);
    } catch (error) {
      if (isListenerCancelledTaskError(error)) return;
      throw error;
    }

    if (db !== dbAtStart || getContentDatabaseSessionToken(dbAtStart.name) !== sessionToken) {
      pendingBySession.delete(sessionToken);
      return;
    }

    const pendingMutation = pendingBySession.get(sessionToken);
    if (!pendingMutation) return;
    pendingBySession.delete(sessionToken);
    if (pendingBySession.size === 0) pendingOverlayTemplateMutations.delete(dbAtStart);

    listenerApi.dispatch(
      overlayTemplatesSlice.actions.setHasPendingUpdate(false),
    );

    try {
      const saved = await persistOverlayTemplatesMutation(
        dbAtStart,
        pendingMutation,
        () => db === dbAtStart && getContentDatabaseSessionToken(dbAtStart.name) === sessionToken,
      );
      if (!saved || db !== dbAtStart || getContentDatabaseSessionToken(dbAtStart.name) !== sessionToken) return;
      safePostMessage({
        type: "update",
        data: {
          docs: saved,
          hostId: globalHostId,
        },
      });
    } catch (error) {
      console.error("Could not save overlay templates", error);
    }
  },
});

const readFirebaseServices = (value: unknown): ServiceTime[] => {
  if (Array.isArray(value)) return value.filter(Boolean) as ServiceTime[];
  if (!value || typeof value !== "object") return [];

  const record = value as Record<string, unknown>;
  if (Array.isArray(record.list)) {
    return record.list.filter(Boolean) as ServiceTime[];
  }
  return Object.values(record).filter(
    (entry): entry is ServiceTime =>
      Boolean(entry) && typeof (entry as ServiceTime).id === "string",
  );
};

type ServiceGroupMutation = ReturnType<
  typeof serviceTimesSlice.actions.applyServiceGroupMutation
>["payload"];

const hasStaleServiceGroupMembership = (
  mutation: ServiceGroupMutation,
  previousServices: ServiceTime[],
  currentServices: ServiceTime[],
) => {
  if (mutation.primary.mode === "delete") return false;
  const previousById = new Map(previousServices.map((service) => [service.id, service]));
  const currentById = new Map(currentServices.map((service) => [service.id, service]));
  const membershipIds = new Set([
    ...(mutation.requiredPartnerIds ?? []),
    ...mutation.partnerUpdates.map(({ id }) => id),
    ...(mutation.primary.mode === "update" ? [mutation.primary.service.id] : []),
  ]);
  return [...membershipIds].some((serviceId) => {
    const previous = previousById.get(serviceId);
    const current = currentById.get(serviceId);
    return !previous || !current ||
      (previous.serviceGroupId ?? undefined) !== (current.serviceGroupId ?? undefined);
  });
};

const applyServiceTimesAction = (
  services: ServiceTime[],
  action: Action,
  previousServices: ServiceTime[],
  localServices: ServiceTime[],
): ServiceTime[] | undefined => {
  const timestamp = serverDate().toISOString();
  if (serviceTimesSlice.actions.applyServiceGroupMutation.match(action)) {
    const { primary, requiredPartnerIds = [] } = action.payload;
    const existingIds = new Set(services.map((service) => service.id));
    if (requiredPartnerIds.some((id) => !existingIds.has(id)) ||
      (primary.mode !== "delete" && primary.service.serviceGroupId && requiredPartnerIds.length === 0)) {
      // Returning undefined aborts this RTDB transaction. A stale editor may
      // never commit a group whose selected partner disappeared concurrently.
      return undefined;
    }
    if ((primary.mode === "add" && existingIds.has(primary.service.id)) ||
      (primary.mode === "update" && !existingIds.has(primary.service.id))) {
      // A stale primary must abort the whole group operation. Applying only
      // its partner updates would leave a partial group mutation behind.
      return undefined;
    }
    if (hasStaleServiceGroupMembership(action.payload, previousServices, services)) {
      // Do not apply a stale selection over a group membership another client
      // has already changed. Firebase aborts the entire group transaction.
      return undefined;
    }

    if (primary.mode === "delete") {
      const currentPrimary = services.find((service) => service.id === primary.id);
      if (!currentPrimary) return services;
      const groupId = currentPrimary.serviceGroupId;
      const remaining = services.filter((service) => service.id !== primary.id);
      if (groupId) {
        const remainingGroupMembers = remaining.filter((service) => service.serviceGroupId === groupId);
        // Recompute group cleanup against the transaction's current value. A
        // stale editor may not dissolve a group after another client added a
        // member while the delete was in flight.
        if (remainingGroupMembers.length <= 1) {
          const lastMemberId = remainingGroupMembers[0]?.id;
          return sortServicesByScheduleOrder(remaining.map((service) => {
            if (service.id !== lastMemberId) return service;
            const { serviceGroupId: _serviceGroupId, ...ungroupedMember } = service;
            return { ...ungroupedMember, updatedAt: timestamp };
          }));
        }
        return sortServicesByScheduleOrder(remaining);
      }
    }
  }

  const diff = getServiceTimeMutationDiff(previousServices, localServices);
  if (diff.unknownFields.size > 0) return undefined;
  const nextById = new Map(services.map((service) => [service.id, service]));
  diff.removed.forEach((id) => nextById.delete(id));
  diff.added.forEach((service, id) => {
    if (nextById.has(id)) return;
    nextById.set(id, { ...service, updatedAt: timestamp });
  });
  const changedIds = new Set([
    ...diff.definitionChanges.keys(),
    ...diff.planningDetailsChanges.keys(),
    ...diff.runtimeChanges.keys(),
  ]);
  changedIds.forEach((id) => {
    const current = nextById.get(id);
    if (!current) return;
    nextById.set(id, {
      ...current,
      ...diff.definitionChanges.get(id),
      ...diff.planningDetailsChanges.get(id),
      ...diff.runtimeChanges.get(id),
      updatedAt: timestamp,
    });
  });
  return sortServicesByScheduleOrder([...nextById.values()]);
};

type SplitServiceSnapshot = {
  definitions: Record<string, Record<string, unknown>>;
  planningDetails: Record<string, Record<string, unknown>>;
  runtime: Record<string, Record<string, unknown>>;
  services: ServiceTime[];
};

const asServiceRecords = (value: unknown): Record<string, Record<string, unknown>> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter(([, entry]) =>
      Boolean(entry) && typeof entry === "object" && !Array.isArray(entry),
    )) as Record<string, Record<string, unknown>>
    : {};

const readSplitServiceSnapshot = async (
  firebaseDb: NonNullable<typeof globalFireDbInfo.db>,
  churchId: string,
): Promise<SplitServiceSnapshot> => {
  const [definitionsSnapshot, planningSnapshot, runtimeSnapshot] = await Promise.all([
    get(ref(firebaseDb, getChurchDataPath(churchId, "serviceDefinitions"))),
    get(ref(firebaseDb, getChurchDataPath(churchId, "servicePlanningDetails"))),
    get(ref(firebaseDb, getChurchDataPath(churchId, "serviceRuntime"))),
  ]);
  const definitions = asServiceRecords(definitionsSnapshot.val());
  const planningDetails = asServiceRecords(planningSnapshot.val());
  const runtime = asServiceRecords(runtimeSnapshot.val());
  return {
    definitions,
    planningDetails,
    runtime,
    services: composeServiceTimes({ definitions, planningDetails, runtime }),
  };
};

const readSplitServicePlanningSnapshot = async (
  firebaseDb: NonNullable<typeof globalFireDbInfo.db>,
  churchId: string,
): Promise<SplitServiceSnapshot> => {
  const [definitionsSnapshot, planningSnapshot] = await Promise.all([
    get(ref(firebaseDb, getChurchDataPath(churchId, "serviceDefinitions"))),
    get(ref(firebaseDb, getChurchDataPath(churchId, "servicePlanningDetails"))),
  ]);
  const definitions = asServiceRecords(definitionsSnapshot.val());
  const planningDetails = asServiceRecords(planningSnapshot.val());
  return {
    definitions,
    planningDetails,
    runtime: {},
    services: composeServiceTimes({ definitions, planningDetails }),
  };
};

const readSplitServiceSnapshotForIds = async (
  firebaseDb: NonNullable<typeof globalFireDbInfo.db>,
  churchId: string,
  serviceIds: string[],
  domains: { planning: boolean; runtime: boolean },
): Promise<SplitServiceSnapshot> => {
  const uniqueIds = [...new Set(serviceIds)];
  const loaded = await Promise.all(uniqueIds.map(async (serviceId) => {
    const reads = [get(ref(firebaseDb, getChurchDataPath(churchId, "serviceDefinitions", serviceId)))];
    if (domains.planning) {
      reads.push(get(ref(firebaseDb, getChurchDataPath(churchId, "servicePlanningDetails", serviceId))));
    }
    if (domains.runtime) {
      reads.push(get(ref(firebaseDb, getChurchDataPath(churchId, "serviceRuntime", serviceId))));
    }
    const snapshots = await Promise.all(reads);
    let index = 0;
    const definition = asServiceRecords({ [serviceId]: snapshots[index++].val() })[serviceId];
    const planning = domains.planning
      ? asServiceRecords({ [serviceId]: snapshots[index++].val() })[serviceId]
      : undefined;
    const runtime = domains.runtime
      ? asServiceRecords({ [serviceId]: snapshots[index++].val() })[serviceId]
      : undefined;
    return { serviceId, definition, planning, runtime };
  }));
  const definitions = Object.fromEntries(loaded.flatMap(({ serviceId, definition }) =>
    definition ? [[serviceId, definition]] : [],
  ));
  const planningDetails = Object.fromEntries(loaded.flatMap(({ serviceId, planning }) =>
    planning ? [[serviceId, planning]] : [],
  ));
  const runtime = Object.fromEntries(loaded.flatMap(({ serviceId, runtime: runtimeRecord }) =>
    runtimeRecord ? [[serviceId, runtimeRecord]] : [],
  ));
  return {
    definitions,
    planningDetails,
    runtime,
    services: composeServiceTimes({ definitions, planningDetails, runtime }),
  };
};

const hasConcurrentServiceFieldConflicts = (
  baseSnapshot: SplitServiceSnapshot,
  latestSnapshot: SplitServiceSnapshot,
  diff: ReturnType<typeof getServiceTimeMutationDiff>,
  localServices: ServiceTime[],
) => {
  const baseById = new Map(baseSnapshot.services.map((service) => [service.id, service]));
  const latestById = new Map(latestSnapshot.services.map((service) => [service.id, service]));
  const localById = new Map(localServices.map((service) => [service.id, service]));

  for (const serviceId of diff.removed) {
    const base = baseById.get(serviceId);
    const latest = latestById.get(serviceId);
    if (base && latest && !_.isEqual(base, latest)) return true;
  }

  for (const changes of [
    diff.definitionChanges,
    diff.planningDetailsChanges,
    diff.runtimeChanges,
  ]) {
    for (const [serviceId, fields] of changes) {
      const base = baseById.get(serviceId);
      const latest = latestById.get(serviceId);
      const local = localById.get(serviceId);
      if (!base || !latest || !local) return true;
      if (diff.runtimeChanges.has(serviceId) &&
        !_.isEqual(baseSnapshot.definitions[serviceId]?.generation,
          latestSnapshot.definitions[serviceId]?.generation)) {
        return true;
      }
      for (const field of Object.keys(fields) as Array<keyof ServiceTime>) {
        const baseValue = base[field] ?? undefined;
        const latestValue = latest[field] ?? undefined;
        const localValue = local[field] ?? undefined;
        if (!_.isEqual(baseValue, latestValue) && !_.isEqual(latestValue, localValue)) {
          return true;
        }
      }
    }
  }

  return false;
};

const mergeSplitServiceSnapshotIntoList = (
  currentServices: ServiceTime[],
  snapshot: SplitServiceSnapshot,
  serviceIds: string[],
  domains: { planning: boolean; runtime: boolean },
) => {
  const authoritativeById = new Map(snapshot.services.map((service) => [service.id, service]));
  const touched = new Set(serviceIds);
  const currentById = new Map(currentServices.map((service) => [service.id, service]));
  const result = currentServices.flatMap((current) => {
    if (!touched.has(current.id)) return [current];
    const authoritative = authoritativeById.get(current.id);
    if (!authoritative) return [];
    if (domains.planning && domains.runtime) return [authoritative];
    if (domains.planning) {
      return [{
        ...authoritative,
        ...Object.fromEntries(SERVICE_RUNTIME_FIELDS.flatMap((field) =>
          current[field] === undefined ? [] : [[field, current[field]]],
        )),
        updatedAt: authoritative.updatedAt ?? current.updatedAt,
      } as ServiceTime];
    }
    return [{
      ...current,
      ...Object.fromEntries(SERVICE_RUNTIME_FIELDS.flatMap((field) =>
        authoritative[field] === undefined ? [] : [[field, authoritative[field]]],
      )),
      updatedAt: authoritative.updatedAt ?? current.updatedAt,
    } as ServiceTime];
  });
  const resultById = new Set(result.map((service) => service.id));
  for (const serviceId of touched) {
    if (currentById.has(serviceId) || !resultById.has(serviceId)) continue;
    const authoritative = authoritativeById.get(serviceId);
    if (authoritative) result.push(authoritative);
  }
  return sortServicesByScheduleOrder(result);
};

const hasDefinedRuntimeField = (service: Partial<ServiceTime>) =>
  SERVICE_RUNTIME_FIELDS.some((field) => service[field] !== undefined);

const hasDomainChanges = (diff: ReturnType<typeof getServiceTimeMutationDiff>) => {
  const planning = diff.added.size > 0 || diff.removed.size > 0 ||
    diff.definitionChanges.size > 0 || diff.planningDetailsChanges.size > 0;
  const runtime = diff.runtimeChanges.size > 0 ||
    [...diff.added.values()].some(hasDefinedRuntimeField);
  return { planning, runtime };
};

const buildSplitServiceUpdates = (
  snapshot: SplitServiceSnapshot,
  diff: ReturnType<typeof getServiceTimeMutationDiff>,
  timestamp: string,
  churchId: string,
) => {
  if (diff.unknownFields.size > 0) {
    throw new Error(`Unknown service field: ${[...diff.unknownFields].join(", ")}`);
  }
  const updates: Record<string, unknown> = {};
  const dataRelativePath = (...segments: string[]) => `data/${segments.join("/")}`;
  const currentById = new Map(snapshot.services.map((service) => [service.id, service]));
  const touchedIds = new Set([
    ...diff.added.keys(),
    ...diff.removed,
    ...diff.definitionChanges.keys(),
    ...diff.planningDetailsChanges.keys(),
    ...diff.runtimeChanges.keys(),
  ]);

  for (const serviceId of touchedIds) {
    const hasInvalidKeyCharacter = [...serviceId].some((character) =>
      ".#$[]/".includes(character) || character.charCodeAt(0) < 0x20,
    );
    if (!serviceId || hasInvalidKeyCharacter) {
      throw new Error("Service ID cannot be used as an RTDB key.");
    }
    const oldDefinition = snapshot.definitions[serviceId];
    const oldDetails = snapshot.planningDetails[serviceId];
    const oldRuntime = snapshot.runtime[serviceId];
    const activeCurrent = currentById.get(serviceId);
    const addition = diff.added.get(serviceId);
    const removed = diff.removed.has(serviceId);

    if (removed) {
      if (!oldDefinition || oldDefinition.deletedAt != null) continue;
      const current = activeCurrent;
      if (!current) throw new Error("Service changed before it could be removed.");
      const revision = Number(oldDefinition.revision) || 0;
      const generation = Number(oldDefinition.generation) || 1;
      updates[dataRelativePath("serviceDefinitions", serviceId)] =
        cleanObject(toServiceDefinitionRecord(current, {
          revision: revision + 1,
          generation: generation + 1,
          updatedAt: timestamp,
          deletedAt: timestamp,
        }));
      continue;
    }

    if (addition && activeCurrent) {
      const requested = Object.fromEntries(
        Object.entries(addition).filter(([field]) => field !== "updatedAt"),
      );
      const actual = Object.fromEntries(
        Object.entries(activeCurrent).filter(([field]) => field !== "updatedAt"),
      );
      if (_.isEqual(requested, actual)) continue;
      throw new Error("A service with this ID already exists and has changed.");
    }

    if (!addition && !activeCurrent) {
      throw new Error("Service was removed or archived before this edit could be saved.");
    }

    const definitionChanges = diff.definitionChanges.get(serviceId) ?? {};
    const planningChanges = diff.planningDetailsChanges.get(serviceId) ?? {};
    const runtimeChanges = diff.runtimeChanges.get(serviceId) ?? {};
    if (definitionChanges.id !== undefined && definitionChanges.id !== serviceId) {
      throw new Error("A service ID cannot be changed.");
    }

    const target: ServiceTime = {
      ...(addition ?? activeCurrent!),
      ...definitionChanges,
      ...planningChanges,
      ...runtimeChanges,
      id: serviceId,
    };

    const oldRevision = Number(oldDefinition?.revision) || 0;
    const oldGeneration = Number(oldDefinition?.generation) || 0;
    const lifecycleChanged = addition
      ? true
      : oldDefinition != null && (
        (oldDefinition.archivedAt ?? null) !== (target.archivedAt ?? null) ||
        (oldDefinition.deletedAt ?? null) !== null
      );
    const generation = oldDefinition
      ? oldGeneration + (lifecycleChanged ? 1 : 0)
      : 1;
    const hasDefinitionMutation = Boolean(
      addition || Object.keys(definitionChanges).length > 0 || oldDefinition?.deletedAt != null,
    );
    const hasPlanningMutation = Boolean(
      addition || Object.keys(planningChanges).length > 0,
    );
    const addedHasRuntime = addition ? hasDefinedRuntimeField(addition) : false;
    const hasRuntimeMutation = Object.keys(runtimeChanges).length > 0 || addedHasRuntime;

    if (hasDefinitionMutation) {
      updates[dataRelativePath("serviceDefinitions", serviceId)] =
        cleanObject(toServiceDefinitionRecord(target, {
          revision: oldDefinition ? oldRevision + 1 : 1,
          generation,
          updatedAt: timestamp,
          deletedAt: null,
        }));
    }

    if (hasPlanningMutation) {
      updates[dataRelativePath("servicePlanningDetails", serviceId)] =
        cleanObject(toServicePlanningDetailsRecord(target, {
          revision: oldDetails ? (Number(oldDetails.revision) || 0) + 1 : 1,
          updatedAt: timestamp,
        }));
    }

    if (hasRuntimeMutation) {
      const oldAppearance = oldRuntime?.appearance && typeof oldRuntime.appearance === "object"
        ? oldRuntime.appearance as Record<string, unknown>
        : {};
      const oldTiming = oldRuntime?.timing && typeof oldRuntime.timing === "object"
        ? oldRuntime.timing as Record<string, unknown>
        : {};
      const appearancePatch = Object.fromEntries(
        SERVICE_RUNTIME_APPEARANCE_FIELDS
          .filter((field) => runtimeChanges[field] !== undefined ||
            (addition && addition[field] !== undefined))
          .map((field) => [field, addition?.[field] ?? runtimeChanges[field]]),
      );
      const overrideChanged = Object.prototype.hasOwnProperty.call(runtimeChanges, "overrideDateTimeISO") ||
        Boolean(addition && addition.overrideDateTimeISO !== undefined);
      const runtimeService = {
        ...Object.fromEntries(
          SERVICE_RUNTIME_APPEARANCE_FIELDS.flatMap((field) =>
            oldAppearance[field] === undefined ? [] : [[field, oldAppearance[field]]],
          ),
        ),
        ...appearancePatch,
        overrideDateTimeISO: overrideChanged
          ? (addition?.overrideDateTimeISO ?? runtimeChanges.overrideDateTimeISO)
          : (oldTiming.overrideDateTimeISO ?? undefined),
      } as Partial<ServiceTime>;
      const runtimeRecord = toServiceRuntimeRecord(serviceId, runtimeService, {
        revision: oldRuntime ? (Number(oldRuntime.revision) || 0) + 1 : 1,
        generation: overrideChanged
          ? generation
          : Number(oldTiming.definitionGeneration) || generation,
        updatedAt: timestamp,
      });
      if (!overrideChanged && oldTiming.overrideDateTimeISO == null) {
        runtimeRecord.timing.overrideDateTimeISO = null;
      }
      updates[dataRelativePath("serviceRuntime", serviceId)] =
        cleanObject(runtimeRecord);
    }
  }

  return updates;
};

const readLegacyServiceSnapshot = async (
  firebaseDb: NonNullable<typeof globalFireDbInfo.db>,
  churchId: string,
) => {
  const snapshot = await get(ref(firebaseDb, getChurchDataPath(churchId, "services")));
  return readFirebaseServices(snapshot.val());
};

const reconcileServiceTimesFromFirebase = async (
  listenerApi: { dispatch: (action: ReturnType<typeof syncServicesFromRemote>) => unknown },
  firebaseDb: NonNullable<typeof globalFireDbInfo.db>,
  churchId: string,
) => {
  if (globalFireDbInfo.db !== firebaseDb || globalFireDbInfo.churchId !== churchId) return;
  try {
    const services = globalFireDbInfo.servicePersistenceMode === "split-v1"
      ? (await readSplitServiceSnapshot(firebaseDb, churchId)).services
      : await readLegacyServiceSnapshot(firebaseDb, churchId);
    if (globalFireDbInfo.db !== firebaseDb || globalFireDbInfo.churchId !== churchId) return;
    listenerApi.dispatch(syncServicesFromRemote(services));
  } catch {
    // Keep the last confirmed view on a transient read failure. The realtime
    // subscription will reconcile when it recovers.
  }
};

const isLocalServiceTimesChange = (
  action: Action,
  currentState: unknown,
  previousState: unknown,
) => {
  const excluded = isAnyOf(
    serviceTimesSlice.actions.initiateServices,
    serviceTimesSlice.actions.syncServicesFromRemote,
    serviceTimesSlice.actions.updateServicesFromRemote,
    serviceTimesSlice.actions.setIsInitialized,
  );
  return (
    (currentState as RootState).undoable.present.serviceTimes !==
      (previousState as RootState).undoable.present.serviceTimes &&
    !excluded(action) &&
    !isStoreResetAction(action)
  );
};

// Firebase is the authority for shared service times. Each local change is
// merged atomically and Redux is reconciled from Firebase's committed result.
listenerMiddleware.startListening({
  predicate: isLocalServiceTimesChange,
  effect: async (action, listenerApi) => {
    // getOriginalState is only available before the first await. Keep the
    // last confirmed UI state so a failed shared write can be rolled back.
    const previousServices = (listenerApi.getOriginalState() as RootState)
      .undoable.present.serviceTimes.list;
    const localServices = (listenerApi.getState() as RootState).undoable.present
      .serviceTimes.list;
    const { db: firebaseDb, churchId, writeCapabilities } = globalFireDbInfo;
    const persistenceMode = globalFireDbInfo.servicePersistenceMode;
    const authorityRevision = getWriteAuthorityRevision();
    const scopeIsCurrent = () =>
      globalFireDbInfo.db === firebaseDb &&
      globalFireDbInfo.churchId === churchId &&
      globalFireDbInfo.servicePersistenceMode === persistenceMode &&
      getWriteAuthorityRevision() === authorityRevision;
    const diff = getServiceTimeMutationDiff(previousServices, localServices);
    const domains = hasDomainChanges(diff);

    listenerApi.dispatch(
      autosaveIndicatorSlice.actions.beginKeyedDebouncedSave(
        AUTOSAVE_DEBOUNCE_KEYS.serviceTimes,
      ),
    );
    let authorizationRejected = false;
    if (!firebaseDb || !churchId) {
      listenerApi.dispatch(syncServicesFromRemote(previousServices));
      notifyPresentationSyncError(
        "Live sync is not ready. Your change was not saved. Wait for it to finish connecting, then try again.",
      );
      listenerApi.dispatch(
        autosaveIndicatorSlice.actions.endKeyedDebouncedSave(
          AUTOSAVE_DEBOUNCE_KEYS.serviceTimes,
        ),
      );
      return;
    }

    try {
      if (persistenceMode === "loading") {
        throw new Error("Service sync is still loading its persistence protocol.");
      }
      if (diff.unknownFields.size > 0) {
        throw new Error(`Unknown service field: ${[...diff.unknownFields].join(", ")}`);
      }
      if (persistenceMode === "legacy" &&
        (!writeCapabilities.serviceManagement || !writeCapabilities.serviceRuntime)) {
        throw new Error("The current service store requires both planning and Controller authority until the split protocol is enabled.");
      }
      if (persistenceMode === "split-v1" &&
        ((domains.planning && !writeCapabilities.serviceManagement) ||
          (domains.runtime && !writeCapabilities.serviceRuntime))) {
        authorizationRejected = true;
        throw new Error("You do not have permission to make every part of this service change.");
      }
      if (!domains.planning && !domains.runtime) return;
      if (!scopeIsCurrent()) return;

      if (persistenceMode === "split-v1") {
        const groupMutation = serviceTimesSlice.actions.applyServiceGroupMutation.match(action)
          ? action as ReturnType<typeof serviceTimesSlice.actions.applyServiceGroupMutation>
          : undefined;
        const requiredPartnerIds = groupMutation
          ? groupMutation.payload.requiredPartnerIds ?? []
          : [];
        let splitDiff = diff;
        const serviceIds = new Set([
          ...diff.added.keys(),
          ...diff.removed,
          ...diff.definitionChanges.keys(),
          ...diff.planningDetailsChanges.keys(),
          ...diff.runtimeChanges.keys(),
          ...requiredPartnerIds,
        ]);

        if (groupMutation?.payload.primary.mode === "delete") {
          // A delete editor may have planned to dissolve a group based on an
          // old two-member view. Re-evaluate membership from current planning
          // records before creating the atomic multi-location update.
          const planningSnapshot = await readSplitServicePlanningSnapshot(
            firebaseDb,
            churchId,
          );
          if (!scopeIsCurrent()) return;
          const deletedServiceId = groupMutation.payload.primary.id;
          const currentPrimary = planningSnapshot.services.find(
            (service) => service.id === deletedServiceId,
          );
          const groupId = currentPrimary?.serviceGroupId;
          const currentPartners = groupId
            ? planningSnapshot.services.filter((service) =>
              service.id !== deletedServiceId && service.serviceGroupId === groupId,
            )
            : [];

          const planningDetailsChanges = new Map(diff.planningDetailsChanges);
          for (const partnerUpdate of groupMutation.payload.partnerUpdates) {
            const change = planningDetailsChanges.get(partnerUpdate.id);
            if (!change || !Object.prototype.hasOwnProperty.call(change, "serviceGroupId")) continue;
            const { serviceGroupId: _staleGroupCleanup, ...remainingChanges } = change;
            if (Object.keys(remainingChanges).length === 0) {
              planningDetailsChanges.delete(partnerUpdate.id);
            } else {
              planningDetailsChanges.set(partnerUpdate.id, remainingChanges);
            }
          }

          // Only clear membership when the authoritative snapshot confirms a
          // single remaining service. With two or more, preserve the group.
          if (currentPartners.length === 1) {
            const lastPartner = currentPartners[0];
            planningDetailsChanges.set(lastPartner.id, {
              ...planningDetailsChanges.get(lastPartner.id),
              serviceGroupId: undefined,
            });
          }
          currentPartners.forEach((service) => serviceIds.add(service.id));
          splitDiff = { ...diff, planningDetailsChanges };
        }

        const snapshot = await readSplitServiceSnapshotForIds(
          firebaseDb,
          churchId,
          [...serviceIds],
          domains,
        );
        if (!scopeIsCurrent()) return;
        if (groupMutation && groupMutation.payload.primary.mode !== "delete") {
          const { primary } = groupMutation.payload;
          const primaryExists = snapshot.services.some((service) =>
            service.id === primary.service.id,
          );
          if ((primary.mode === "add" && primaryExists) ||
            (primary.mode === "update" && !primaryExists)) {
            throw new Error("The primary service changed before the combined-service edit could be saved. Refresh the service list and try again.");
          }
          if (hasStaleServiceGroupMembership(
            groupMutation.payload,
            previousServices,
            snapshot.services,
          )) {
            throw new Error("A selected combined-service partner or the primary service changed before the edit could be saved. Refresh the service list and try again.");
          }
          const currentIds = new Set(snapshot.services.map((service) => service.id));
          if (requiredPartnerIds.some((id) => !currentIds.has(id)) ||
            (groupMutation.payload.primary.service.serviceGroupId && requiredPartnerIds.length === 0)) {
            throw new Error("A selected combined-service partner changed before the edit could be saved. Refresh the service list and try again.");
          }
        }
        const updates = buildSplitServiceUpdates(
          snapshot,
          splitDiff,
          serverDate().toISOString(),
          churchId,
        );
        if (Object.keys(updates).length > 0) {
          if (!scopeIsCurrent()) return;
          try {
            await update(ref(firebaseDb, `churches/${churchId}`), updates);
          } catch (writeError) {
            const canRebase = isFirebasePermissionDenied(writeError) &&
              groupMutation?.payload.primary.mode !== "delete";
            if (!canRebase) throw writeError;

            // A concurrent writer may advance a touched record after the read
            // above. Retry once on the latest domain snapshot when this edit
            // changes different fields; same-field conflicts still abort.
            const latestSnapshot = await readSplitServiceSnapshotForIds(
              firebaseDb,
              churchId,
              [...serviceIds],
              domains,
            );
            if (!scopeIsCurrent() || hasConcurrentServiceFieldConflicts(
              snapshot,
              latestSnapshot,
              splitDiff,
              localServices,
            )) {
              throw writeError;
            }
            if (groupMutation) {
              const { primary } = groupMutation.payload;
              if (primary.mode === "delete") throw writeError;
              const latestIds = new Set(latestSnapshot.services.map((service) => service.id));
              if ((primary.mode === "add" && latestIds.has(primary.service.id)) ||
                (primary.mode === "update" && !latestIds.has(primary.service.id)) ||
                hasStaleServiceGroupMembership(
                  groupMutation.payload,
                  previousServices,
                  latestSnapshot.services,
                ) ||
                requiredPartnerIds.some((id) => !latestIds.has(id)) ||
                (primary.service.serviceGroupId && requiredPartnerIds.length === 0)) {
                throw writeError;
              }
            }
            const rebasedUpdates = buildSplitServiceUpdates(
              latestSnapshot,
              splitDiff,
              serverDate().toISOString(),
              churchId,
            );
            if (Object.keys(rebasedUpdates).length > 0) {
              if (!scopeIsCurrent()) return;
              await update(ref(firebaseDb, `churches/${churchId}`), rebasedUpdates);
            }
          }
        }
        if (!scopeIsCurrent()) return;
        const committed = await readSplitServiceSnapshotForIds(
          firebaseDb,
          churchId,
          [...serviceIds],
          domains,
        );
        if (!scopeIsCurrent()) return;
        const currentServices = (listenerApi.getState() as RootState)
          .undoable.present.serviceTimes.list;
        listenerApi.dispatch(syncServicesFromRemote(
          mergeSplitServiceSnapshotIntoList(currentServices, committed, [...serviceIds], domains),
        ));
      } else {
        const result = await runTransaction(
          ref(firebaseDb, getChurchDataPath(churchId, "services")),
          (remote) => {
            if (!scopeIsCurrent()) return undefined;
            const next = applyServiceTimesAction(
              readFirebaseServices(remote),
              action,
              previousServices,
              localServices,
            );
            return next === undefined ? undefined : cleanObject(next);
          },
          { applyLocally: false },
        );
        if (!scopeIsCurrent()) return;
        const committedServices = readFirebaseServices(result.snapshot.val());
        listenerApi.dispatch(syncServicesFromRemote(committedServices));
        if (result.committed === false &&
          serviceTimesSlice.actions.applyServiceGroupMutation.match(action) &&
          action.payload.primary.mode !== "delete") {
          throw new Error("The primary service or a selected combined-service partner changed before the edit could be saved. Refresh the service list and try again.");
        }
      }
    } catch (error) {
      if (!scopeIsCurrent()) return;
      if (persistenceMode === "loading") {
        listenerApi.dispatch(syncServicesFromRemote(previousServices));
      } else if (persistenceMode === "split-v1") {
        if (authorizationRejected) {
          listenerApi.dispatch(syncServicesFromRemote(previousServices));
        } else {
          const requiredPartnerIds = serviceTimesSlice.actions.applyServiceGroupMutation.match(action)
            ? action.payload.requiredPartnerIds ?? []
            : [];
          const serviceIds = [...new Set([
            ...diff.added.keys(),
            ...diff.removed,
            ...diff.definitionChanges.keys(),
            ...diff.planningDetailsChanges.keys(),
            ...diff.runtimeChanges.keys(),
            ...requiredPartnerIds,
          ])];
          try {
            const current = await readSplitServiceSnapshotForIds(
              firebaseDb,
              churchId,
              serviceIds,
              domains,
            );
            if (!scopeIsCurrent()) return;
            const currentServices = (listenerApi.getState() as RootState)
              .undoable.present.serviceTimes.list;
            listenerApi.dispatch(syncServicesFromRemote(
              mergeSplitServiceSnapshotIntoList(currentServices, current, serviceIds, domains),
            ));
          } catch {
            // If the authority read is also unavailable, restore the last
            // confirmed projection without attempting a broader, unauthorized read.
            listenerApi.dispatch(syncServicesFromRemote(previousServices));
          }
        }
      } else {
        await reconcileServiceTimesFromFirebase(listenerApi, firebaseDb, churchId);
      }
      logFirebaseOperationFailure(
        "service_times_sync",
        getChurchDataPath(churchId, persistenceMode === "split-v1" ? "serviceDefinitions" : "services"),
        error,
        {
          churchId,
          permissionDenied: isFirebasePermissionDenied(error),
        },
      );
      notifyPresentationSyncError(error instanceof Error && error.message.includes("combined-service partner")
        ? error.message
        : "Service time was not synced. Your change was not saved. Check your connection, then try again.");
    } finally {
      listenerApi.dispatch(
        autosaveIndicatorSlice.actions.endKeyedDebouncedSave(
          AUTOSAVE_DEBOUNCE_KEYS.serviceTimes,
        ),
      );
    }
  },
});

// handle updating service times in local caches
listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    const excluded = isAnyOf(
      serviceTimesSlice.actions.initiateServices,
      serviceTimesSlice.actions.syncServicesFromRemote,
      serviceTimesSlice.actions.updateServicesFromRemote,
      serviceTimesSlice.actions.setIsInitialized,
    );
    return (
      (currentState as RootState).undoable.present.serviceTimes !==
        (previousState as RootState).undoable.present.serviceTimes &&
      !excluded(action) &&
      !isStoreResetAction(action)
    );
  },

  effect: async (action, listenerApi) => {
    const dbAtStart = db;
    const churchIdAtStart = globalFireDbInfo.churchId;
    listenerApi.dispatch(
      autosaveIndicatorSlice.actions.beginKeyedDebouncedSave(
        AUTOSAVE_DEBOUNCE_KEYS.serviceTimes,
      ),
    );
    try {
      listenerApi.cancelActiveListeners();
      await listenerApi.delay(1500);

      if (db !== dbAtStart || globalFireDbInfo.churchId !== churchIdAtStart) return;

      // update service times
      const { list, isInitialized } = (listenerApi.getState() as RootState)
        .undoable.present.serviceTimes;

      localStorage.setItem("serviceTimes", JSON.stringify(list));

      // Keep initial boot protection only before services are initialized.
      if (!isInitialized && list.length === 0) {
        return;
      }

      if (dbAtStart) {
        try {
          const db_services: DBServices = await dbAtStart.get("services");
          if (_.isEqual(db_services.list, list)) return;
          db_services.list = list;
          db_services.updatedAt = new Date().toISOString();
          await dbAtStart.put(db_services);
          // Local machine updates
          if (db !== dbAtStart) return;
          safePostMessage({
            type: "update",
            data: {
              docs: db_services,
              hostId: globalHostId,
            },
          });
        } catch {
          // if the services are not found, create a new one
          const db_services = {
            _id: "services",
            list,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          await dbAtStart.put(db_services);
          if (db !== dbAtStart) return;
          safePostMessage({
            type: "update",
            data: {
              docs: db_services,
              hostId: globalHostId,
            },
          });
        }
      }
    } finally {
      listenerApi.dispatch(
        autosaveIndicatorSlice.actions.endKeyedDebouncedSave(
          AUTOSAVE_DEBOUNCE_KEYS.serviceTimes,
        ),
      );
    }
  },
});

// A display or mirror configuration can invalidate an active relationship.
// Capture the last visible source frame before a disabled/deleted/disallowed
// source disappears from the registry, and retain it until Stop or re-enable.
listenerMiddleware.startListening({
  predicate: (_action, currentState, previousState) => {
    const current = currentState as RootState;
    const previous = previousState as RootState;
    return (
      current.displayOutputs !== previous?.displayOutputs ||
      current.displayMirrorSettings !== previous?.displayMirrorSettings ||
      current.controllerProfiles !== previous?.controllerProfiles
    );
  },
  effect: (_action, listenerApi) => {
    const state = listenerApi.getState() as RootState;
    const previousState = listenerApi.getOriginalState() as RootState;
    const outputs = state.displayOutputs?.list ?? [];
    const raw = state.displayMirrorSettings?.raw;
    const mirrorConfigurationReady = Boolean(
      state.displayOutputs?.isLoaded &&
        state.displayMirrorSettings?.isLoaded &&
        state.controllerProfiles?.isLoaded &&
        (!globalFireDbInfo.churchId ||
          (state.displayOutputs.syncedChurchId === globalFireDbInfo.churchId &&
            state.displayMirrorSettings.syncedChurchId === globalFireDbInfo.churchId &&
            state.controllerProfiles.syncedChurchId === globalFireDbInfo.churchId)),
    );
    if (!mirrorConfigurationReady) return;
    for (const slot of Object.values(state.presentation.outputs)) {
      if (!slot.followingOutputId) continue;
      const destination = outputs.find((output) => output.id === slot.id);
      const source = outputs.find((output) => output.id === slot.followingOutputId);
      const allowed = Boolean(
        destination &&
          source &&
          destination.enabled &&
          source.enabled &&
          resolveDisplayMirrorCompatibility(destination, source) === "supported" &&
          normalizeDisplayMirrorSetting(
            raw && typeof raw === "object"
              ? (raw as Record<string, unknown>)[destination.id]
              : undefined,
            destination,
            outputs,
            state.controllerProfiles.list,
            undefined,
            slot.followingOutputId,
          ).sourceIds.includes(slot.followingOutputId),
      );
      if (allowed) {
        if (slot.followingSnapshot) {
          listenerApi.dispatch(
            presentationSlice.actions.clearOutputMirrorHold({
              outputId: slot.id,
              followingOutputId: slot.followingOutputId,
            }),
          );
        }
        continue;
      }
      if (slot.followingSnapshot) continue;
      const currentSourceSlot = state.presentation.outputs[slot.followingOutputId];
      const sourceSlot = currentSourceSlot &&
        isSupportedDisplayMirrorTypePair(slot.type, currentSourceSlot.type)
        ? currentSourceSlot
        : previousState.presentation.outputs[slot.followingOutputId];
      const sourceOutput = source ?? previousState.displayOutputs?.list?.find(
        (output) => output.id === slot.followingOutputId,
      );
      // Keep an unregistered source slot as a blank, read-only ghost until the
      // operator stops mirroring. Clearing the relationship here would expose
      // independently staged content after the source disappeared.
      if (
        !sourceSlot ||
        !isSupportedDisplayMirrorTypePair(slot.type, sourceSlot.type)
      ) continue;
      // Redux presentation frames are immutable. Keep the last frame's value
      // references instead of deep-cloning potentially large media payloads.
      const snapshot = {
        id: sourceSlot.id,
        type: sourceSlot.type,
        info: sourceSlot.info,
        prevInfo: sourceSlot.prevInfo,
        itemContentBlocked: sourceSlot.itemContentBlocked,
        itemContentBlockedTime: sourceSlot.itemContentBlockedTime,
        boardAliasId: sourceSlot.boardAliasId,
        capturedAt: nextMirrorHoldCaptureAt(),
        ...(sourceOutput && isPushOutputType(sourceOutput.type)
          ? {
              renderSettings: resolveMirrorRenderSettings(
                sourceOutput.settings,
                sourceOutput.id === "monitor"
                  ? state.undoable?.present?.preferences?.monitorSettings
                  : undefined,
                sourceOutput.type,
              ),
            }
          : {}),
      };
      listenerApi.dispatch(
        presentationSlice.actions.captureOutputMirrorHold({
          outputId: slot.id,
          followingOutputId: slot.followingOutputId,
          followingOutputName: source?.name ?? slot.followingOutputName,
          snapshot,
        }),
      );
    }
  },
});

// Serialize active mirror graph changes against the current Firebase node so
// two controllers cannot concurrently create a cycle or a mirror chain.
let mirrorOperationSequence = 0;
let lastMirrorHoldCaptureAt = 0;
const nextMirrorHoldCaptureAt = () => {
  lastMirrorHoldCaptureAt = Math.max(serverNow(), lastMirrorHoldCaptureAt + 1);
  return lastMirrorHoldCaptureAt;
};

const mirrorHoldWriteQueues = new WeakMap<Database, Map<string, Promise<void>>>();
const mirrorHoldWriteSequences = new WeakMap<Database, Map<string, number>>();

const enqueueMirrorHoldWrite = async (
  db: Database,
  churchId: string,
  outputId: string,
  write: () => Promise<boolean>,
): Promise<{ saved: boolean; current: boolean }> => {
  let queue = mirrorHoldWriteQueues.get(db);
  if (!queue) {
    queue = new Map();
    mirrorHoldWriteQueues.set(db, queue);
  }
  let sequences = mirrorHoldWriteSequences.get(db);
  if (!sequences) {
    sequences = new Map();
    mirrorHoldWriteSequences.set(db, sequences);
  }
  const key = `${churchId}:${outputId}`;
  const sequence = (sequences.get(key) ?? 0) + 1;
  sequences.set(key, sequence);
  const previous = queue.get(key) ?? Promise.resolve();
  let saved = true;
  const current = previous.catch(() => undefined).then(async () => {
    if (sequences?.get(key) !== sequence) return;
    saved = await write();
  });
  queue.set(key, current);
  await current;
  if (queue.get(key) === current) queue.delete(key);
  return { saved, current: sequences.get(key) === sequence };
};

listenerMiddleware.startListening({
  actionCreator: presentationSlice.actions.setOutputFollowing,
  effect: async (action, listenerApi) => {
    const previousState = listenerApi.getOriginalState() as RootState;
    const currentState = listenerApi.getState() as RootState;
    const previous = previousState.presentation.outputs[action.payload.outputId];
    const current = currentState.presentation.outputs[action.payload.outputId];
    if (
      !previous ||
      !current ||
      previous.followingOutputId === current.followingOutputId
    ) return;

    const attemptedFollowingOutputId = current.followingOutputId;
    mirrorOperationSequence += 1;
    const operationId = `mirror-${mirrorOperationSequence}`;
    const authorityRevision = currentWriteAuthorityRevision();
    const restorePreviousIfCurrent = () => {
      const latestState = listenerApi.getState() as RootState;
      const latest = latestState.presentation.outputs[current.id];
      if (
        latestState.presentation.pendingMirrorChanges[current.id] !== operationId ||
        latest?.followingOutputId !== attemptedFollowingOutputId
      ) return;
      listenerApi.dispatch(
        presentationSlice.actions.restoreOutputFollowing({
          outputId: previous.id,
          followingOutputId: previous.followingOutputId,
          followingOutputName: previous.followingOutputName,
          followingSnapshot: previous.followingSnapshot,
        }),
      );
    };

    const churchId = globalFireDbInfo.churchId;
    const firebaseDb = globalFireDbInfo.db;
    listenerApi.dispatch(
      presentationSlice.actions.setOutputMirrorPending({
        outputId: current.id,
        pending: true,
        operationId,
      }),
    );
    if (
      !churchId ||
      !firebaseDb ||
      globalFireDbInfo.isConnected === false ||
      !globalFireDbInfo.writeCapabilities.presentation
    ) {
      restorePreviousIfCurrent();
      listenerApi.dispatch(
        presentationSlice.actions.setOutputMirrorPending({
          outputId: current.id,
          pending: false,
          operationId,
        }),
      );
      notifyPresentationSyncError(
        "Mirror changes need a connection and presentation write access. Try again when you're online.",
      );
      return;
    }
    const result = await writeActiveDisplayMirrorRelation(
      firebaseDb,
      churchId,
      current.id,
      attemptedFollowingOutputId,
      previous.followingOutputId,
      action.payload.controllerId,
      current.followingOutputName,
      {
        info: current.info,
        prevInfo: current.prevInfo,
        boardAliasId: current.boardAliasId,
        itemContentBlocked: current.itemContentBlocked,
        itemContentBlockedTime: current.itemContentBlockedTime,
      },
    );

    // An in-flight transaction belongs to the church and Firebase handle that
    // started it. A late result cannot mutate or publish into a newly selected
    // church's Redux session.
    const ownsCurrentOperation = () => {
      const latestState = listenerApi.getState() as RootState;
      return (
        globalFireDbInfo.churchId === churchId &&
        globalFireDbInfo.db === firebaseDb &&
        currentWriteAuthorityRevision() === authorityRevision &&
        latestState.presentation.pendingMirrorChanges[current.id] === operationId
      );
    };
    if (
      globalFireDbInfo.churchId !== churchId ||
      globalFireDbInfo.db !== firebaseDb
    ) return;
    if (currentWriteAuthorityRevision() !== authorityRevision) {
      listenerApi.dispatch(
        presentationSlice.actions.setOutputMirrorPending({
          outputId: current.id,
          pending: false,
          operationId,
        }),
      );
      notifyPresentationSyncError(
        "Mirror access changed while the update was in progress. Reconnect and check the display state.",
      );
      return;
    }

    if (result.status === "rejected") {
      restorePreviousIfCurrent();
      listenerApi.dispatch(
        presentationSlice.actions.setOutputMirrorPending({
          outputId: current.id,
          pending: false,
          operationId,
        }),
      );
      notifyPresentationSyncError(
        "Mirror change was not saved. Check your connection and try again.",
      );
      return;
    }

    if (result.status === "unconfirmed") {
      listenerApi.dispatch(
        presentationSlice.actions.setOutputMirrorPending({
          outputId: current.id,
          pending: false,
          operationId,
        }),
      );
      notifyPresentationSyncError(
        "Couldn’t confirm this mirror change. Reconnect and check the display before trying again.",
      );
      return;
    }

    if (!ownsCurrentOperation()) return;
    const updatedState = listenerApi.getState() as RootState;
    const delta = createPresentationUpdateDelta(previousState, updatedState);
    const delivered = await syncPresentationSnapshot(updatedState, action.type, delta);
    const deliveryStillScoped =
      globalFireDbInfo.churchId === churchId &&
      globalFireDbInfo.db === firebaseDb &&
      currentWriteAuthorityRevision() === authorityRevision;
    if (!deliveryStillScoped) {
      listenerApi.dispatch(
        presentationSlice.actions.setOutputMirrorPending({
          outputId: current.id,
          pending: false,
          operationId,
        }),
      );
      return;
    }
    let remoteRelation = null;
    if (!delivered) {
      remoteRelation = await readActiveDisplayMirrorRelation(
        firebaseDb,
        churchId,
        current.id,
      );
      if (
        globalFireDbInfo.churchId !== churchId ||
        globalFireDbInfo.db !== firebaseDb ||
        currentWriteAuthorityRevision() !== authorityRevision
      ) {
        listenerApi.dispatch(
          presentationSlice.actions.setOutputMirrorPending({
            outputId: current.id,
            pending: false,
            operationId,
          }),
        );
        return;
      }
      if (
        ownsCurrentOperation() &&
        remoteRelation &&
        remoteRelation.followingOutputId !== attemptedFollowingOutputId
      ) {
        listenerApi.dispatch(
          updateOutputsFromRemote({
            [current.id]: remoteRelation.output as RemoteOutputState,
          }),
        );
      }
    }
    listenerApi.dispatch(
      presentationSlice.actions.setOutputMirrorPending({
        outputId: current.id,
        pending: false,
        operationId,
      }),
    );
    if (!delivered) {
      const relationStillMatches =
        remoteRelation?.followingOutputId === attemptedFollowingOutputId;
      notifyPresentationSyncError(relationStillMatches
        ? attemptedFollowingOutputId
          ? "The mirror link is active, but its display update wasn't confirmed. Reconnect and check the screen."
          : "The mirror was stopped, but its display update wasn't confirmed. Reconnect and check the screen."
        : remoteRelation
          ? "Another controller changed this mirror while the display update was saving. The current remote setting is shown."
          : "The mirror and display update could not both be confirmed. Reconnect and check the screen.");
    }
  },
});

// The active relation writer owns followingOutputId. A separate transaction
// persists a held source frame without racing normal presentation content.
listenerMiddleware.startListening({
  matcher: isAnyOf(
    presentationSlice.actions.captureOutputMirrorHold,
    presentationSlice.actions.clearOutputMirrorHold,
  ),
  effect: async (action, listenerApi) => {
    const captureAction = action as
      | ReturnType<typeof presentationSlice.actions.captureOutputMirrorHold>
      | undefined;
    const clearAction = action as
      | ReturnType<typeof presentationSlice.actions.clearOutputMirrorHold>
      | undefined;
    const isCapture = action.type === presentationSlice.actions.captureOutputMirrorHold.type;
    const churchId = globalFireDbInfo.churchId;
    const firebaseDb = globalFireDbInfo.db;
    if (
      !churchId || !firebaseDb ||
      !globalFireDbInfo.writeCapabilities.presentation
    ) return;
    const outputId = (isCapture ? captureAction : clearAction)?.payload.outputId;
    const followingOutputId = (isCapture ? captureAction : clearAction)?.payload.followingOutputId;
    if (!outputId || !followingOutputId) return;
    const snapshot = isCapture
      ? captureAction?.payload.snapshot
      : null;
    const authorityRevision = currentWriteAuthorityRevision();
    const result = await enqueueMirrorHoldWrite(
      firebaseDb,
      churchId,
      outputId,
      async () => {
        const latestState = listenerApi.getState() as RootState;
        const latestSlot = latestState.presentation.outputs[outputId];
        // Queue order plus this owner check prevents a late hold or clear from
        // replacing a newer local frame or a different active relationship.
        if (!latestSlot || latestSlot.followingOutputId !== followingOutputId) {
          return true;
        }
        return writeDisplayMirrorHoldSnapshot(
          firebaseDb,
          churchId,
          outputId,
          followingOutputId,
          snapshot,
          latestSlot.followingOutputName,
        );
      },
    );
    if (
      !result.saved && result.current &&
      globalFireDbInfo.churchId === churchId &&
      globalFireDbInfo.db === firebaseDb &&
      currentWriteAuthorityRevision() === authorityRevision
    ) {
      notifyPresentationSyncError(
        "The mirrored display frame wasn’t saved. Check the connection and verify the screen.",
      );
    }
  },
});

// Older clients may carry a held snapshot when reconnecting after a source was
// re-enabled. Clear that persisted frame only after the writer's authoritative
// configuration check agrees with the local relationship.
listenerMiddleware.startListening({
  actionCreator: presentationSlice.actions.updateOutputsFromRemote,
  effect: async (action, listenerApi) => {
    const churchId = globalFireDbInfo.churchId;
    const firebaseDb = globalFireDbInfo.db;
    if (
      !churchId || !firebaseDb ||
      !globalFireDbInfo.writeCapabilities.presentation
    ) return;
    const authorityRevision = currentWriteAuthorityRevision();
    for (const [outputId, remote] of Object.entries(action.payload ?? {})) {
      if (!remote?.followingOutputId) continue;
      await enqueueMirrorHoldWrite(
        firebaseDb,
        churchId,
        outputId,
        async () => {
          const latestState = listenerApi.getState() as RootState;
          const slot = latestState.presentation.outputs[outputId];
          if (slot?.followingOutputId !== remote.followingOutputId) return true;
          let snapshotToPersist: unknown | null | undefined;
          if (slot.followingSnapshot) {
            if (remote.followingSnapshot) return true;
            snapshotToPersist = slot.followingSnapshot;
          } else if (remote.followingSnapshot) {
            snapshotToPersist = null;
          }
          if (snapshotToPersist === undefined) return true;
          return writeDisplayMirrorHoldSnapshot(
            firebaseDb,
            churchId,
            outputId,
            remote.followingOutputId,
            snapshotToPersist,
            slot.followingOutputName,
          );
        },
      );
      if (
        globalFireDbInfo.churchId !== churchId ||
        globalFireDbInfo.db !== firebaseDb ||
        currentWriteAuthorityRevision() !== authorityRevision
      ) return;
    }
  },
});

// handle updating presentation
listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    const excluded = isAnyOf(
      presentationSlice.actions.toggleProjectorTransmitting,
      presentationSlice.actions.toggleMonitorTransmitting,
      presentationSlice.actions.toggleStreamTransmitting,
      presentationSlice.actions.setTransmitToAll,
      presentationSlice.actions.setOutputFollowing,
      presentationSlice.actions.restoreOutputFollowing,
      presentationSlice.actions.updateProjectorFromRemote,
      presentationSlice.actions.updateMonitorFromRemote,
      presentationSlice.actions.updateStreamFromRemote,
      presentationSlice.actions.updateParticipantOverlayInfoFromRemote,
      presentationSlice.actions.updateStbOverlayInfoFromRemote,
      presentationSlice.actions.updateBibleDisplayInfoFromRemote,
      presentationSlice.actions.updateQrCodeOverlayInfoFromRemote,
      presentationSlice.actions.updateImageOverlayInfoFromRemote,
      presentationSlice.actions.updateFormattedTextDisplayInfoFromRemote,
      presentationSlice.actions.updateBoardPostStreamInfoFromRemote,
      presentationSlice.actions.setStreamItemContentBlockedFromRemote,
      presentationSlice.actions.setMonitorBoardAliasIdFromRemote,
      presentationSlice.actions.setProjectorBoardAliasIdFromRemote,
      // A display registry change can create or retire local presentation
      // slots. It is configuration reconciliation, never a send; publishing
      // its blank defaults could clear content that is already live remotely.
      displayOutputsSlice.actions.setDisplayOutputsFromRemote,
      displayOutputsSlice.actions.setDisplayOutputsForChurch,
      displayOutputsSlice.actions.addDisplayOutput,
      displayOutputsSlice.actions.removeDisplayOutput,
      // Registry bookkeeping, not a send: reconciling slots against the display
      // output list must not republish the whole presentation snapshot.
      presentationSlice.actions.syncOutputSlots,
      presentationSlice.actions.updateOutputsFromRemote,
      // Transport-only remote apply — the originating controller already wrote.
      presentationSlice.actions.applyRemoteVideoPlayback,
    );
    const changed =
      (currentState as RootState).presentation !==
        (previousState as RootState).presentation &&
      !excluded(action) &&
      !isStoreResetAction(action);
    if (!changed) return false;
    const delta = createPresentationUpdateDelta(
      previousState as RootState,
      currentState as RootState,
    );
    return queuePresentationPublication(delta, action.type);
  },

  effect: async (action, listenerApi) => {
    const churchIdAtStart = globalFireDbInfo.churchId;
    listenerApi.cancelActiveListeners();
    await listenerApi.delay(10);

    if (globalFireDbInfo.churchId !== churchIdAtStart) return;
    const publication = pendingPresentationPublication;
    if (!publication || publication.churchId !== churchIdAtStart) return;
    pendingPresentationPublication = undefined;
    const state = listenerApi.getState() as RootState;
    await syncPresentationSnapshot(
      state,
      publication.triggerAction || action.type,
      refreshPresentationUpdateDelta(
        publication.delta,
        createPresentationUpdate(state),
      ),
    );
  },
});

// Stream transmit toggle is excluded from the predicate above, so remotes never see
// stream-on until the next slide/overlay change. Push full snapshot when stream goes live.
listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    if (!presentationSlice.actions.toggleStreamTransmitting.match(action))
      return false;
    const curr = toLegacyPresentationShape(
      (currentState as RootState).presentation,
    );
    const prev = toLegacyPresentationShape(
      (previousState as RootState).presentation,
    );
    return curr.isStreamTransmitting && !prev.isStreamTransmitting;
  },
  effect: async (action, listenerApi) => {
    const churchIdAtStart = globalFireDbInfo.churchId;
    await listenerApi.delay(15);
    if (globalFireDbInfo.churchId !== churchIdAtStart) return;
    const state = listenerApi.getState() as RootState;
    await syncPresentationSnapshot(state, action.type, {
      streamInfo: createPresentationUpdate(state).streamInfo,
    });
  },
});

listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    if (!presentationSlice.actions.setTransmitToAll.match(action)) return false;
    const curr = toLegacyPresentationShape(
      (currentState as RootState).presentation,
    );
    const prev = toLegacyPresentationShape(
      (previousState as RootState).presentation,
    );
    return curr.isStreamTransmitting && !prev.isStreamTransmitting;
  },
  effect: async (action, listenerApi) => {
    const churchIdAtStart = globalFireDbInfo.churchId;
    await listenerApi.delay(15);
    if (globalFireDbInfo.churchId !== churchIdAtStart) return;
    const state = listenerApi.getState() as RootState;
    await syncPresentationSnapshot(state, action.type, {
      streamInfo: createPresentationUpdate(state).streamInfo,
    });
  },
});

// handle updating from remote projector
const isNewerPresentationTime = (
  incomingTime: number | undefined,
  currentTime: number | undefined,
) =>
  !!(
    (incomingTime && currentTime && incomingTime > currentTime) ||
    (incomingTime && !currentTime)
  );

/** Pause/seek/play bumps generation without advancing slide `time`. */
const isNewerVideoPlaybackCue = (
  incoming: Presentation | undefined,
  current: Presentation | undefined,
) =>
  (incoming?.videoPlayback?.generation ?? 0) >
  (current?.videoPlayback?.generation ?? 0);

type BuiltInPresentationOutput = "projector" | "monitor" | "stream";
type PendingBuiltInPresentation = {
  churchId: string | undefined;
  slide?: Presentation;
  videoPlayback?: Presentation["videoPlayback"];
  videoPlaybackInfo?: Presentation;
};

/**
 * Debounced remote events can arrive before Redux commits the first event. Keep
 * the newest slide and transport cue independently so an older slide cannot
 * cancel a newer pending slide (and a newer cue cannot discard that slide).
 */
const pendingBuiltInPresentations = new Map<
  BuiltInPresentationOutput,
  PendingBuiltInPresentation
>();

const getBuiltInPresentation = (
  state: RootState,
  outputType: BuiltInPresentationOutput,
) => toLegacyPresentationShape(state.presentation)[`${outputType}Info`];

const queueIncomingBuiltInPresentation = (
  outputType: BuiltInPresentationOutput,
  incoming: Presentation,
  state: RootState,
) => {
  const current = getBuiltInPresentation(state, outputType);
  const existing = pendingBuiltInPresentations.get(outputType);
  if (existing && existing.churchId !== globalFireDbInfo.churchId) {
    recordPresentationDiagnostic({
      event: "incoming.cancelled",
      outputId: outputType,
      itemId: existing.slide?.itemId,
      slideIndex: existing.slide?.slideIndex,
      reason: "church_scope_changed",
    });
    pendingBuiltInPresentations.delete(outputType);
  }
  const pending: PendingBuiltInPresentation =
    existing?.churchId === globalFireDbInfo.churchId
      ? existing
      : { churchId: globalFireDbInfo.churchId };

  const newestSlideTime = Math.max(
    current.time ?? 0,
    pending.slide?.time ?? 0,
  );
  const newestCue =
    pending.videoPlayback === undefined
      ? current
      : { ...current, videoPlayback: pending.videoPlayback };
  let accepted = false;

  if (isNewerPresentationTime(incoming.time, newestSlideTime)) {
    if (pending.slide) {
      recordPresentationDiagnostic({
        event: "incoming.superseded",
        outputId: outputType,
        itemId: pending.slide.itemId,
        slideIndex: pending.slide.slideIndex,
        reason: "newer_pending_slide",
      });
    }
    pending.slide = incoming;
    accepted = true;
  }
  if (isNewerVideoPlaybackCue(incoming, newestCue)) {
    if (pending.videoPlaybackInfo) {
      recordPresentationDiagnostic({
        event: "incoming.superseded",
        outputId: outputType,
        itemId: pending.videoPlaybackInfo.itemId,
        slideIndex: pending.videoPlaybackInfo.slideIndex,
        reason: "newer_pending_video_cue",
      });
    }
    pending.videoPlayback = incoming.videoPlayback;
    pending.videoPlaybackInfo = incoming;
    accepted = true;
  }

  if (accepted) {
    pendingBuiltInPresentations.set(outputType, pending);
    recordPresentationDiagnostic({
      event: "incoming.queued",
      outputId: outputType,
      itemId: incoming.itemId,
      slideIndex: incoming.slideIndex,
      reason:
        isNewerPresentationTime(incoming.time, newestSlideTime)
          ? "newer_slide"
          : "newer_video_cue",
    });
  } else {
    recordPresentationDiagnostic({
      event: "incoming.rejected",
      outputId: outputType,
      itemId: incoming.itemId,
      slideIndex: incoming.slideIndex,
      reason: "not_newer_than_committed_or_pending",
    });
  }
  return accepted;
};

const applyPendingBuiltInPresentation = async (
  outputType: BuiltInPresentationOutput,
  listenerApi: Parameters<
    Parameters<typeof listenerMiddleware.startListening>[0]["effect"]
  >[1],
) => {
  const churchIdAtStart = globalFireDbInfo.churchId;
  listenerApi.cancelActiveListeners();
  await listenerApi.delay(10);
  const pending = pendingBuiltInPresentations.get(outputType);
  if (!pending) return;
  if (
    globalFireDbInfo.churchId !== churchIdAtStart ||
    pending.churchId !== churchIdAtStart
  ) {
    recordPresentationDiagnostic({
      event: "incoming.cancelled",
      outputId: outputType,
      itemId: pending.slide?.itemId,
      slideIndex: pending.slide?.slideIndex,
      reason: "church_scope_changed_before_apply",
    });
    if (pendingBuiltInPresentations.get(outputType) === pending) {
      pendingBuiltInPresentations.delete(outputType);
    }
    return;
  }

  const current = getBuiltInPresentation(
    listenerApi.getState() as RootState,
    outputType,
  );
  if (pending.slide && isNewerPresentationTime(pending.slide.time, current.time)) {
    if (outputType === "projector") {
      listenerApi.dispatch(updateProjectorFromRemote(pending.slide));
    } else if (outputType === "monitor") {
      listenerApi.dispatch(updateMonitorFromRemote(pending.slide));
    } else {
      listenerApi.dispatch(updateStreamFromRemote(pending.slide));
    }
    recordPresentationDiagnostic({
      event: "incoming.accepted",
      outputId: outputType,
      itemId: pending.slide.itemId,
      slideIndex: pending.slide.slideIndex,
      reason: "newer_slide_applied",
    });
  } else if (pending.slide) {
    recordPresentationDiagnostic({
      event: "incoming.rejected",
      outputId: outputType,
      itemId: pending.slide.itemId,
      slideIndex: pending.slide.slideIndex,
      reason: "local_state_advanced_before_apply",
    });
  }

  const afterSlide = getBuiltInPresentation(
    listenerApi.getState() as RootState,
    outputType,
  );
  if (
    pending.videoPlayback &&
    (pending.videoPlayback.generation ?? 0) >
      (afterSlide.videoPlayback?.generation ?? 0)
  ) {
    listenerApi.dispatch(
      applyRemoteVideoPlayback({
        outputType,
        videoPlayback: pending.videoPlayback,
      }),
    );
    recordPresentationDiagnostic({
      event: "incoming.accepted",
      outputId: outputType,
      itemId: pending.videoPlaybackInfo?.itemId,
      slideIndex: pending.videoPlaybackInfo?.slideIndex,
      reason: "newer_video_cue_applied",
    });
  } else if (pending.videoPlayback) {
    recordPresentationDiagnostic({
      event: "incoming.rejected",
      outputId: outputType,
      itemId: pending.videoPlaybackInfo?.itemId,
      slideIndex: pending.videoPlaybackInfo?.slideIndex,
      reason: "video_cue_no_longer_newer",
    });
  }

  if (pendingBuiltInPresentations.get(outputType) === pending) {
    pendingBuiltInPresentations.delete(outputType);
  }
};

listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    if (action.type !== "debouncedUpdateProjector") return false;
    return queueIncomingBuiltInPresentation(
      "projector",
      action.payload as Presentation,
      previousState as RootState,
    );
  },

  effect: async (_action, listenerApi) =>
    applyPendingBuiltInPresentation("projector", listenerApi),
});

// handle updating from remote monitor
listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    if (action.type !== "debouncedUpdateMonitor") return false;
    return queueIncomingBuiltInPresentation(
      "monitor",
      action.payload as Presentation,
      previousState as RootState,
    );
  },

  effect: async (_action, listenerApi) =>
    applyPendingBuiltInPresentation("monitor", listenerApi),
});

// handle updating from remote stream (strict > so we skip our own Firebase echo and avoid prev/current both having current slide)
listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    if (action.type !== "debouncedUpdateStream") return false;
    return queueIncomingBuiltInPresentation(
      "stream",
      action.payload as Presentation,
      previousState as RootState,
    );
  },

  effect: async (_action, listenerApi) =>
    applyPendingBuiltInPresentation("stream", listenerApi),
});

// handle updating outputs created after the display registry. Freshness is
// checked per output inside the reducer, since one payload carries many.
listenerMiddleware.startListening({
  predicate: (action) => action.type === "debouncedUpdateOutputs",
  effect: async (action, listenerApi) => {
    const churchIdAtStart = globalFireDbInfo.churchId;
    listenerApi.cancelActiveListeners();
    await listenerApi.delay(10);
    if (globalFireDbInfo.churchId !== churchIdAtStart) return;
    listenerApi.dispatch(
      updateOutputsFromRemote(
        action.payload as Record<string, RemoteOutputState> | null,
      ),
    );
  },
});

// handle updating from remote bible info
listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    if (action.type !== "debouncedUpdateBibleDisplayInfo") return false;
    const state = toLegacyPresentationShape(
      (previousState as RootState).presentation,
    );
    const info = action.payload as BibleDisplayInfo;
    const currentBible = state.streamInfo.bibleDisplayInfo;
    return !!(
      (info.time &&
        hasBibleDisplayData(info) &&
        !hasBibleDisplayData(currentBible)) ||
      (info.time && currentBible?.time && info.time > currentBible.time) ||
      (info.time && !currentBible?.time)
    );
  },

  effect: async (action, listenerApi) => {
    const churchIdAtStart = globalFireDbInfo.churchId;
    listenerApi.cancelActiveListeners();
    await listenerApi.delay(10);
    if (globalFireDbInfo.churchId !== churchIdAtStart) return;

    listenerApi.dispatch(
      updateBibleDisplayInfoFromRemote(action.payload as BibleDisplayInfo),
    );
  },
});

// handle updating from remote participant overlay info
listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    if (action.type !== "debouncedUpdateParticipantOverlayInfo") return false;
    const state = toLegacyPresentationShape(
      (previousState as RootState).presentation,
    );
    const info = action.payload as OverlayInfo;
    const currentParticipant = state.streamInfo.participantOverlayInfo;
    return shouldApplyIncomingOverlayPayload(
      currentParticipant,
      info,
      hasParticipantOverlayData(info),
      hasParticipantOverlayData(currentParticipant),
    );
  },

  effect: async (action, listenerApi) => {
    const churchIdAtStart = globalFireDbInfo.churchId;
    listenerApi.cancelActiveListeners();
    await listenerApi.delay(10);
    if (globalFireDbInfo.churchId !== churchIdAtStart) return;

    listenerApi.dispatch(
      updateParticipantOverlayInfoFromRemote(action.payload as OverlayInfo),
    );
  },
});

// handle updating from remote stb overlay info
listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    const state = toLegacyPresentationShape(
      (previousState as RootState).presentation,
    );
    const info = action.payload as OverlayInfo;
    return (
      action.type === "debouncedUpdateStbOverlayInfo" &&
      shouldApplyIncomingOverlayPayload(
        state.streamInfo.stbOverlayInfo,
        info,
        hasStbOverlayData(info),
        hasStbOverlayData(state.streamInfo.stbOverlayInfo),
      )
    );
  },

  effect: async (action, listenerApi) => {
    const churchIdAtStart = globalFireDbInfo.churchId;
    listenerApi.cancelActiveListeners();
    await listenerApi.delay(10);
    if (globalFireDbInfo.churchId !== churchIdAtStart) return;

    listenerApi.dispatch(
      updateStbOverlayInfoFromRemote(action.payload as OverlayInfo),
    );
  },
});

// handle updating from remote qr code overlay info
listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    const state = toLegacyPresentationShape(
      (previousState as RootState).presentation,
    );
    const info = action.payload as OverlayInfo;
    return (
      action.type === "debouncedUpdateQrCodeOverlayInfo" &&
      shouldApplyIncomingOverlayPayload(
        state.streamInfo.qrCodeOverlayInfo,
        info,
        hasQrOverlayData(info),
        hasQrOverlayData(state.streamInfo.qrCodeOverlayInfo),
      )
    );
  },

  effect: async (action, listenerApi) => {
    const churchIdAtStart = globalFireDbInfo.churchId;
    listenerApi.cancelActiveListeners();
    await listenerApi.delay(10);
    if (globalFireDbInfo.churchId !== churchIdAtStart) return;

    listenerApi.dispatch(
      updateQrCodeOverlayInfoFromRemote(action.payload as OverlayInfo),
    );
  },
});

// handle updating from remote image overlay info
listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    const state = toLegacyPresentationShape(
      (previousState as RootState).presentation,
    );
    const info = action.payload as OverlayInfo;
    return (
      action.type === "debouncedUpdateImageOverlayInfo" &&
      shouldApplyIncomingOverlayPayload(
        state.streamInfo.imageOverlayInfo,
        info,
        hasImageOverlayData(info),
        hasImageOverlayData(state.streamInfo.imageOverlayInfo),
      )
    );
  },

  effect: async (action, listenerApi) => {
    const churchIdAtStart = globalFireDbInfo.churchId;
    listenerApi.cancelActiveListeners();
    await listenerApi.delay(10);
    if (globalFireDbInfo.churchId !== churchIdAtStart) return;

    listenerApi.dispatch(
      updateImageOverlayInfoFromRemote(action.payload as OverlayInfo),
    );
  },
});

// handle updating from remote formatted text display info
listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    const state = toLegacyPresentationShape(
      (previousState as RootState).presentation,
    );
    const info = action.payload as FormattedTextDisplayInfo;
    return (
      action.type === "debouncedUpdateFormattedTextDisplayInfo" &&
      !!(
        (info.time &&
          state.streamInfo.formattedTextDisplayInfo?.time &&
          info.time > state.streamInfo.formattedTextDisplayInfo.time) ||
        (info.time && !state.streamInfo.formattedTextDisplayInfo?.time)
      )
    );
  },

  effect: async (action, listenerApi) => {
    const churchIdAtStart = globalFireDbInfo.churchId;
    listenerApi.cancelActiveListeners();
    await listenerApi.delay(10);
    if (globalFireDbInfo.churchId !== churchIdAtStart) return;

    listenerApi.dispatch(
      updateFormattedTextDisplayInfoFromRemote(
        action.payload as FormattedTextDisplayInfo,
      ),
    );
  },
});

// handle updating board post stream info from remote
listenerMiddleware.startListening({
  predicate: (action, currentState) => {
    if (action.type !== "debouncedUpdateBoardPostStreamInfo") return false;
    const state = toLegacyPresentationShape(
      (currentState as RootState).presentation,
    );
    const info = action.payload as BoardPostStreamInfo;
    if (!info.time && info.transitionSequence == null) return false;
    const current = state.streamInfo.boardPostStreamInfo;
    // Always apply when incoming has content but local is empty (stream page opened after post was sent)
    return shouldApplyIncomingOverlayPayload(
      current,
      info,
      hasBoardPostData(info),
      hasBoardPostData(current),
    );
  },

  effect: async (action, listenerApi) => {
    const churchIdAtStart = globalFireDbInfo.churchId;
    listenerApi.cancelActiveListeners();
    await listenerApi.delay(10);
    if (globalFireDbInfo.churchId !== churchIdAtStart) return;
    listenerApi.dispatch(
      updateBoardPostStreamInfoFromRemote(
        action.payload as Parameters<
          typeof updateBoardPostStreamInfoFromRemote
        >[0],
      ),
    );
  },
});

// handle updating from remote stream item content blocked
listenerMiddleware.startListening({
  predicate: (action) =>
    action.type === "debouncedUpdateStreamItemContentBlocked",
  effect: async (action, listenerApi) => {
    const churchIdAtStart = globalFireDbInfo.churchId;
    listenerApi.cancelActiveListeners();
    await listenerApi.delay(10);
    if (globalFireDbInfo.churchId !== churchIdAtStart) return;
    listenerApi.dispatch(
      setStreamItemContentBlockedFromRemote(action.payload as boolean),
    );
  },
});

// handle updating monitor board mode from remote (controller swapping the stage
// monitor between presentation content and a discussion board)
listenerMiddleware.startListening({
  predicate: (action) => action.type === "debouncedUpdateMonitorBoardAliasId",
  effect: async (action, listenerApi) => {
    const churchIdAtStart = globalFireDbInfo.churchId;
    listenerApi.cancelActiveListeners();
    await listenerApi.delay(10);
    if (globalFireDbInfo.churchId !== churchIdAtStart) return;
    listenerApi.dispatch(
      setMonitorBoardAliasIdFromRemote(action.payload as string),
    );
  },
});

// handle updating projector board mode from remote (same swap as the monitor,
// for churches putting the board on a projector)
listenerMiddleware.startListening({
  predicate: (action) => action.type === "debouncedUpdateProjectorBoardAliasId",
  effect: async (action, listenerApi) => {
    const churchIdAtStart = globalFireDbInfo.churchId;
    listenerApi.cancelActiveListeners();
    await listenerApi.delay(10);
    if (globalFireDbInfo.churchId !== churchIdAtStart) return;
    listenerApi.dispatch(
      setProjectorBoardAliasIdFromRemote(action.payload as string),
    );
  },
});

// handle updating service times from remote display/controller listeners
listenerMiddleware.startListening({
  predicate: (action, currentState) => {
    if (action.type !== "debouncedUpdateServiceTimes") return false;
    const list = action.payload as ServiceTime[] | undefined;
    if (!Array.isArray(list)) return false;
    const currentList = (currentState as RootState).undoable.present
      .serviceTimes.list;
    return !_.isEqual(list, currentList);
  },

  effect: async (action, listenerApi) => {
    const churchIdAtStart = globalFireDbInfo.churchId;
    listenerApi.cancelActiveListeners();
    await listenerApi.delay(10);
    if (globalFireDbInfo.churchId !== churchIdAtStart) return;
    const services = action.payload as ServiceTime[];

    // Mirror shared-data updates into localStorage so guest monitor/projector/stream
    // windows on this machine receive the same service-time refresh via the storage listener.
    // Guard on shared-data auth state so guest windows do not bounce storage events back and forth.
    if (globalFireDbInfo.db && globalFireDbInfo.churchId) {
      localStorage.setItem("serviceTimes", JSON.stringify(services));
    }

    listenerApi.dispatch(syncServicesFromRemote(services));
  },
});

// handle updating from remote timer info
listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    const { timers } = (previousState as RootState).timers;
    const info = action.payload as TimerInfo;
    const timer = timers.find((timer) => timer.id === info?.id);
    const isHost = globalHostId === info?.hostId;
    return (
      action.type === "debouncedUpdateTimerInfo" &&
      !isHost &&
      !!(
        (info.time && timer?.time && info.time > timer.time) ||
        (info.time && !timer?.time)
      )
    );
  },

  effect: async (action, listenerApi) => {
    const churchIdAtStart = globalFireDbInfo.churchId;
    listenerApi.cancelActiveListeners();
    await listenerApi.delay(10);
    if (globalFireDbInfo.churchId !== churchIdAtStart) return;

    listenerApi.dispatch(updateTimerFromRemote(action.payload as TimerInfo));
  },
});

// Handle undo/redo operations to force update affected slices
listenerMiddleware.startListening({
  predicate: (action) => {
    return (
      action.type === "@@redux-undo/UNDO" || action.type === "@@redux-undo/REDO"
    );
  },
  effect: async (action, listenerApi) => {
    const dbAtStart = db;
    const currentState = listenerApi.getState() as RootState;
    const previousState = listenerApi.getOriginalState() as RootState;
    const currentSelectedOverlayId =
      currentState.undoable.present.overlay.selectedOverlay?.id;
    const reconciledOverlaySelection = getOverlaySelectionForUndoRedo(
      currentState,
      previousState,
    );
    const changedOverlayDocs = getChangedOverlayDocsForUndoRedo(
      currentState.undoable.present.overlays.list,
      previousState.undoable.present.overlays.list,
      currentSelectedOverlayId,
    );

    listenerApi.dispatch(itemSlice.actions.clearUndoRedoTransientState());

    const preservedItemSelection = getItemSelectionForUndoRedo(
      previousState.undoable.present.item,
    );

    listenerApi.dispatch(itemSlice.actions.clearBackgroundTargetSelection());

    if (reconciledOverlaySelection !== undefined) {
      const currentSelectedOverlay =
        currentState.undoable.present.overlay.selectedOverlay;

      if (reconciledOverlaySelection === null) {
        if (currentSelectedOverlay) {
          listenerApi.dispatch(overlaySlice.actions.selectOverlay(undefined));
        }
      } else if (
        !_.isEqual(currentSelectedOverlay, reconciledOverlaySelection)
      ) {
        listenerApi.dispatch(
          overlaySlice.actions.selectOverlay(reconciledOverlaySelection),
        );
      }
    }

    reconcileItemSelectionAfterUndoRedo(listenerApi, preservedItemSelection);

    const itemBeforePendingFlush =
      (listenerApi.getState() as RootState).undoable.present.item;
    flushPendingItemMutations(getItemMutationOwner(itemBeforePendingFlush));
    const itemAfterUndoRedo =
      (listenerApi.getState() as RootState).undoable.present.item;
    const itemPersistenceChanged = getItemPersistenceChanges(
      itemAfterUndoRedo,
      previousState.undoable.present.item as DBItem,
    ).length > 0;

    // Only force update for slices that actually changed during undo/redo
    if (itemPersistenceChanged && itemAfterUndoRedo.hasPendingUpdate) {
      listenerApi.dispatch(itemSlice.actions.forceUpdate());
    }

    const currentOverlay = currentState.undoable.present.overlay.selectedOverlay;
    const previousOverlay = previousState.undoable.present.overlay.selectedOverlay;
    if (
      currentOverlay?.id && currentOverlay.id === previousOverlay?.id &&
      !_.isEqual(
        normalizeOverlayForPersistenceCompare(currentOverlay),
        normalizeOverlayForPersistenceCompare(previousOverlay),
      )
    ) {
      listenerApi.dispatch(overlaySlice.actions.forceUpdate());
    }

    if (!_.isEqual(
      currentState.undoable.present.overlays.list.map(({ id }) => id),
      previousState.undoable.present.overlays.list.map(({ id }) => id),
    )) {
      listenerApi.dispatch(overlaysSlice.actions.forceUpdate());
    }

    if (currentState.undoable.present.itemList.hasPendingUpdate && !_.isEqual(
      currentState.undoable.present.itemList.list,
      previousState.undoable.present.itemList.list,
    )) {
      listenerApi.dispatch(itemListSlice.actions.forceUpdate());
    }

    if (!_.isEqual(
      {
        currentLists: currentState.undoable.present.itemLists.currentLists,
        activeList: currentState.undoable.present.itemLists.activeList,
      },
      {
        currentLists: previousState.undoable.present.itemLists.currentLists,
        activeList: previousState.undoable.present.itemLists.activeList,
      },
    )) {
      listenerApi.dispatch(itemListsSlice.actions.forceUpdate());
    }

    if (
      !_.isEqual(
        {
          preferences: currentState.undoable.present.preferences.preferences,
          monitorSettings: currentState.undoable.present.preferences.monitorSettings,
          quickLinks: currentState.undoable.present.preferences.quickLinks,
        },
        {
          preferences: previousState.undoable.present.preferences.preferences,
          monitorSettings: previousState.undoable.present.preferences.monitorSettings,
          quickLinks: previousState.undoable.present.preferences.quickLinks,
        },
      )
    ) {
      listenerApi.dispatch(preferencesSlice.actions.forceUpdate());
    }

    if (
      !_.isEqual(
        {
          list: currentState.undoable.present.credits.list,
          creditsHistory: currentState.undoable.present.credits.creditsHistory,
          transitionScene: currentState.undoable.present.credits.transitionScene,
          creditsScene: currentState.undoable.present.credits.creditsScene,
          scheduleName: currentState.undoable.present.credits.scheduleName,
        },
        {
          list: previousState.undoable.present.credits.list,
          creditsHistory: previousState.undoable.present.credits.creditsHistory,
          transitionScene: previousState.undoable.present.credits.transitionScene,
          creditsScene: previousState.undoable.present.credits.creditsScene,
          scheduleName: previousState.undoable.present.credits.scheduleName,
        },
      )
    ) {
      listenerApi.dispatch(creditsSlice.actions.forceUpdate());
    }

    if (
      !_.isEqual(
        {
          templatesByType: currentState.undoable.present.overlayTemplates.templatesByType,
          defaultTemplateIdsByType: currentState.undoable.present.overlayTemplates.defaultTemplateIdsByType,
        },
        {
          templatesByType: previousState.undoable.present.overlayTemplates.templatesByType,
          defaultTemplateIdsByType: previousState.undoable.present.overlayTemplates.defaultTemplateIdsByType,
        },
      )
    ) {
      listenerApi.dispatch(overlayTemplatesSlice.actions.forceUpdate());
    }

    if (dbAtStart && changedOverlayDocs.length > 0) {
      for (const overlay of changedOverlayDocs) {
        try {
          await listenerApi.pause(persistExistingOverlayDoc(dbAtStart, overlay as OverlayInfo));
        } catch (e) {
          if (isListenerCancelledTaskError(e)) {
            return;
          }
          console.error("undo/redo overlay persist failed", overlay.id, e);
        }
      }
    }
  },
});

// Track when all slices are actually initialized and clear undo history
export let hasFinishedInitialization = false;

const safeRequestIdleCallback =
  window.requestIdleCallback ||
  function (cb) {
    return setTimeout(cb, 1);
  };

// Page-ready actions: each page dispatches when its required slices are initialized.
// Credits editor only needs credits; Controller needs all controller slices (by access).
export const CREDITS_EDITOR_PAGE_READY = "CREDITS_EDITOR_PAGE_READY";
export const CONTROLLER_PAGE_READY = "CONTROLLER_PAGE_READY";
const isCreditsPageReady = (state: RootState) => {
  return state.undoable.present.credits.isInitialized;
};

export const areControllerSlicesReady = (
  state: RootState,
  options: { includeOverlayState?: boolean } = {},
) => {
  const sharedSlicesReady =
    state.allDocs.isInitialized &&
    state.undoable.present.preferences.isInitialized &&
    state.undoable.present.itemList.isInitialized &&
    state.undoable.present.itemLists.isInitialized &&
    isMediaLoadSettled(state.media);

  if (!sharedSlicesReady || options.includeOverlayState === false) {
    return sharedSlicesReady;
  }

  return (
    state.undoable.present.overlays.isInitialized &&
    (state.undoable.present.overlayTemplates as { isInitialized: boolean })
      .isInitialized
  );
};

let initializationGeneration = 0;

listenerMiddleware.startListening({
  predicate: (action, currentState, previousState) => {
    if (action.type === "RESET_INITIALIZATION") {
      hasFinishedInitialization = false;
      initializationGeneration += 1;
    }

    const explicitPageReady =
      action.type === CREDITS_EDITOR_PAGE_READY ||
      action.type === CONTROLLER_PAGE_READY;
    if (explicitPageReady) return true;

    // Fallback for hot reload / full reload: no page-ready was dispatched yet
    // but state already has a page's slices initialized. Any state change can trigger this.
    if (hasFinishedInitialization) return false;
    if (currentState === previousState) return false;

    const state = currentState as RootState;
    const ready = isCreditsPageReady(state) || areControllerSlicesReady(state);
    return ready;
  },

  effect: async (_, listenerApi) => {
    if (!hasFinishedInitialization) {
      hasFinishedInitialization = true;
      const generation = initializationGeneration;
      safeRequestIdleCallback(
        () => {
          if (!hasFinishedInitialization || generation !== initializationGeneration) {
            return;
          }
          listenerApi.dispatch(ActionCreators.clearHistory());
        },
        { timeout: 10000 },
      );
    }
  },
});

// listenerMiddleware.startListening({
//   predicate: (action, currentState, previousState) => {
//     return currentState !== previousState;
//   },
//   effect: async (action, listenerApi) => {
//     console.log(action);
//   },
// });

const combinedReducers = combineReducers({
  undoable: undoableReducers,
  presentation: presentationSlice.reducer,
  bible: bibleSlice.reducer,
  itemLibraryUi: itemLibraryUiSlice.reducer,
  slideNavigation: slideNavigationSlice.reducer,
  createItem: createItemSlice.reducer,
  allDocs: allDocsSlice.reducer,
  timers: timersSlice.reducer,
  media: mediaItemsSlice.reducer,
  mediaCacheMap: mediaCacheMapReducer,
  overlayTemplates: overlayTemplatesSlice.reducer,
  autosaveIndicator: autosaveIndicatorSlice.reducer,
  servicePlanningImport: servicePlanningImportSlice.reducer,
  generatedCredits: generatedCreditsSlice.reducer,
  displayOutputs: displayOutputsSlice.reducer,
  controllerProfiles: controllerProfilesSlice.reducer,
  displayMirrorSettings: displayMirrorSettingsSlice.reducer,
});

type RetainedOutlineState = Pick<RootState["undoable"]["present"]["itemList"], "remoteConflicts" | "saveErrorsByOutline">;
const outlineDraftsByDb = new Map<object | string, RetainedOutlineState>();
const outlineDraftDatabaseKey = (database: NonNullable<typeof db>) => database.name || database;
let outlineStateDatabase = db;
let outlineAccountSession = 0;

type OutlineDatabaseAction = Action & {
  meta?: { outlineDatabaseKey?: string; outgoingOutlineDatabase?: typeof db; outlineOwnerKey?: string };
};

export const rootReducer: Reducer = (state: RootState, action: OutlineDatabaseAction) => {
  const historyOutline = action.type === "@@redux-undo/UNDO" || action.type === "@@redux-undo/REDO"
    ? state?.undoable.present.itemList : undefined;
  const historyPresent = historyOutline ? state?.undoable.present : undefined;
  const databaseChanged = outlineStateDatabase !== db;
  if (action.type === "RESET") {
    // Clear before caching/reducing: logout must never save or rehydrate the
    // previous account's unsaved drafts, even with the same database handle.
    outlineDraftsByDb.clear();
    outlineAccountSession += 1;
  } else if (outlineStateDatabase && state?.undoable?.present.itemList) {
    const { remoteConflicts, saveErrorsByOutline } = state.undoable.present.itemList;
    const key = outlineDraftDatabaseKey(outlineStateDatabase);
    if (Object.keys(remoteConflicts).length || Object.keys(saveErrorsByOutline ?? {}).length) {
      outlineDraftsByDb.set(key, { remoteConflicts, saveErrorsByOutline: saveErrorsByOutline ?? {} });
    }
    else outlineDraftsByDb.delete(key);
  }
  outlineStateDatabase = db;
  if (action.type === "RESET") {
    state = {} as RootState;
  } else if (action.type === "RESET_CONTROLLER_SESSION") {
    // Church registries are app-root synced and must survive leaving a
    // controller; wiping them flashes default names on Home until Firebase
    // re-attaches. Presentation is church-scoped live output state too: keep
    // it intact so leaving one controller cannot blank another controller's
    // output slots or expose a newly-created display without a slot. Logout /
    // church switch still use full RESET.
    state = {
      controllerProfiles: state?.controllerProfiles,
      displayOutputs: state?.displayOutputs,
      displayMirrorSettings: state?.displayMirrorSettings,
      // Pending mirror work is church-scoped with its relationship write so
      // switching controllers cannot start a duplicate operation.
      presentation: state?.presentation,
      allDocs: state?.allDocs,
      itemLibraryUi: state?.itemLibraryUi,
    } as RootState;
  }
  const outputs = state?.displayOutputs?.list ?? [];
  const mirrorSettingsRaw = state?.displayMirrorSettings?.raw;
  const controllerProfiles = state?.controllerProfiles?.list ?? [];
  if (presentationSlice.actions.setOutputFollowing.match(action)) {
    const { outputId, followingOutputId, controllerId } = action.payload;
    const mirrorSettingsReady = Boolean(
      state?.displayOutputs?.isLoaded &&
        state?.displayMirrorSettings?.isLoaded &&
        state?.controllerProfiles?.isLoaded &&
        (!globalFireDbInfo.churchId ||
          (state?.displayOutputs?.syncedChurchId === globalFireDbInfo.churchId &&
            state?.displayMirrorSettings?.syncedChurchId === globalFireDbInfo.churchId &&
            state?.controllerProfiles?.syncedChurchId === globalFireDbInfo.churchId)),
    );
    if (!mirrorSettingsReady || state?.presentation?.pendingMirrorChanges[outputId]) {
      return state;
    }
    const destination = outputs.find((output) => output.id === outputId);
    const controller = controllerId
      ? controllerProfiles.find((profile) => profile.id === controllerId)
      : undefined;
    if (
      !destination ||
      !destination.enabled ||
      !controllerId ||
      !controller?.enabled ||
      !controllerOwnsOutput(controller, outputId)
    ) return state;
    if (followingOutputId) {
      const source = outputs.find((output) => output.id === followingOutputId);
      if (
        !source || !source.enabled ||
        !isPushOutputType(destination.type) ||
        resolveDisplayMirrorCompatibility(destination, source) !== "supported" ||
        !normalizeDisplayMirrorSetting(
          mirrorSettingsRaw && typeof mirrorSettingsRaw === "object"
            ? (mirrorSettingsRaw as Record<string, unknown>)[outputId]
            : undefined,
          destination,
          outputs,
          controllerProfiles,
          controllerId,
        ).sourceIds.includes(followingOutputId)
      ) return state;
    }
  }
  if (presentationSlice.actions.updateOutputsFromRemote.match(action) && action.payload) {
    const safeRemote = { ...action.payload };
    const mirrorSettingsReady = Boolean(
      state?.displayOutputs?.isLoaded &&
      state?.displayMirrorSettings?.isLoaded &&
        state?.controllerProfiles?.isLoaded &&
        (!globalFireDbInfo.churchId ||
          (state?.displayOutputs?.syncedChurchId === globalFireDbInfo.churchId &&
            state?.displayMirrorSettings?.syncedChurchId === globalFireDbInfo.churchId &&
            state?.controllerProfiles?.syncedChurchId === globalFireDbInfo.churchId)),
    );
    const mirrorConfigurationReady =
      Boolean(state?.displayOutputs?.isLoaded && state?.controllerProfiles?.isLoaded) && mirrorSettingsReady;
    for (const [outputId, data] of Object.entries(safeRemote)) {
      const followingOutputId = data?.followingOutputId;
      if (!followingOutputId) continue;
      if (!mirrorConfigurationReady) {
        safeRemote[outputId] = { ...data, mirrorValidationPending: true };
        continue;
      }
      if (data.mirrorValidationPending) {
        const verified = { ...data };
        delete verified.mirrorValidationPending;
        safeRemote[outputId] = verified;
      }
      const existing = state?.presentation?.outputs?.[outputId];
      const destination = outputs.find((output) => output.id === outputId);
      const source = outputs.find((output) => output.id === followingOutputId);
      const sameExistingRelation = existing?.followingOutputId === followingOutputId;
      const heldSnapshotRaw = data.followingSnapshot as
        | { id?: unknown; type?: unknown; info?: unknown; renderSettings?: unknown; capturedAt?: unknown }
        | undefined;
      const heldInfo = heldSnapshotRaw?.info as Record<string, unknown> | undefined;
      const hasValidHeldSnapshot = Boolean(
        destination &&
          heldSnapshotRaw &&
          heldSnapshotRaw.id === followingOutputId &&
          (heldSnapshotRaw.type === "projector" ||
            heldSnapshotRaw.type === "monitor" ||
            heldSnapshotRaw.type === "stream") &&
          isSupportedDisplayMirrorTypePair(destination.type, heldSnapshotRaw.type) &&
          heldInfo &&
          typeof heldInfo === "object" &&
          !Array.isArray(heldInfo) &&
          (heldInfo.displayType === undefined ||
            heldInfo.displayType === heldSnapshotRaw.type),
      );
      const allowed = destination && source &&
        resolveDisplayMirrorCompatibility(destination, source) === "supported" &&
        normalizeDisplayMirrorSetting(
          mirrorSettingsRaw && typeof mirrorSettingsRaw === "object"
            ? (mirrorSettingsRaw as Record<string, unknown>)[outputId]
            : undefined,
          destination,
          outputs,
          controllerProfiles,
          undefined,
          followingOutputId,
        ).sourceIds.includes(followingOutputId);
      if (allowed && data.followingSnapshot) {
        // Once the pair is allowed again, resume the live source and discard
        // its held frame.
        safeRemote[outputId] = { ...data, followingSnapshot: undefined };
      } else if (!allowed && !sameExistingRelation && !hasValidHeldSnapshot) {
        // Keep an unavailable remote relation as a held blank/source frame.
        // Clearing the id here would immediately expose the destination's
        // independently staged content on a newly opened display.
        const sourceState = safeRemote[followingOutputId] ??
          state?.presentation?.outputs?.[followingOutputId];
        const sourceRecord = sourceState && typeof sourceState === "object"
          ? sourceState as Record<string, unknown>
          : undefined;
        const rawSourceFrame = sourceRecord?.followingSnapshot;
        const sourceFrame = rawSourceFrame && typeof rawSourceFrame === "object"
          ? rawSourceFrame as Record<string, unknown>
          : sourceRecord?.followingOutputId
            ? undefined
            : sourceRecord;
        const sourceOutput = outputs.find((output) => output.id === followingOutputId);
        const rawSnapshotType = sourceFrame?.type ?? heldSnapshotRaw?.type ?? source?.type ?? data.type;
        const snapshotType: PushOutputType =
          rawSnapshotType === "monitor" || rawSnapshotType === "stream"
            ? rawSnapshotType
            : "projector";
        const blank = createOutputSlot(followingOutputId, snapshotType);
        const sourceInfo = sourceFrame?.type === snapshotType &&
          sourceFrame.info &&
          typeof sourceFrame.info === "object" &&
          !Array.isArray(sourceFrame.info)
          ? sourceFrame.info as typeof blank.info
          : blank.info;
        const heldSnapshot = {
          id: followingOutputId,
          type: snapshotType,
          info: sourceInfo,
          prevInfo: sourceFrame?.type === snapshotType && sourceFrame.prevInfo &&
            typeof sourceFrame.prevInfo === "object" &&
            !Array.isArray(sourceFrame.prevInfo)
            ? sourceFrame.prevInfo as typeof blank.prevInfo
            : blank.prevInfo,
          itemContentBlocked: typeof sourceFrame?.itemContentBlocked === "boolean"
            ? sourceFrame.itemContentBlocked
            : blank.itemContentBlocked,
          ...(typeof sourceFrame?.itemContentBlockedTime === "number"
            ? { itemContentBlockedTime: sourceFrame.itemContentBlockedTime }
            : { itemContentBlockedTime: blank.itemContentBlockedTime }),
          boardAliasId: typeof sourceFrame?.boardAliasId === "string"
            ? sourceFrame.boardAliasId
            : blank.boardAliasId,
          capturedAt: typeof sourceFrame?.capturedAt === "number"
            ? sourceFrame.capturedAt
            : typeof heldSnapshotRaw?.capturedAt === "number"
              ? heldSnapshotRaw.capturedAt
              : nextMirrorHoldCaptureAt(),
          ...(() => {
            const savedRenderSettings = normalizeMirrorRenderSettings(
              sourceFrame?.renderSettings ?? heldSnapshotRaw?.renderSettings,
              snapshotType,
            );
            if (savedRenderSettings) return { renderSettings: savedRenderSettings };
            // A legacy active relationship can arrive without a held snapshot.
            // Capture source defaults while the source registry entry is still
            // available; an older held snapshot intentionally falls back to
            // destination settings instead.
            if (
              !rawSourceFrame &&
              sourceOutput &&
              isPushOutputType(sourceOutput.type) &&
              sourceOutput.type === snapshotType
            ) {
              return {
                renderSettings: resolveMirrorRenderSettings(
                  sourceOutput.settings,
                  sourceOutput.id === "monitor"
                    ? state?.undoable?.present?.preferences?.monitorSettings
                    : undefined,
                  sourceOutput.type,
                ),
              };
            }
            return {};
          })(),
        };
        safeRemote[outputId] = { ...data, followingSnapshot: heldSnapshot };
      }
    }
    action = { ...action, payload: safeRemote } as OutlineDatabaseAction;
  }
  let reduced = combinedReducers(state, action);
  const shouldReconcilePresentationSlots =
    !state ||
    isStoreResetAction(action) ||
    reduced.displayOutputs !== state.displayOutputs ||
    presentationSlice.actions.setOutputFollowing.match(action) ||
    presentationSlice.actions.updateOutputsFromRemote.match(action);
  if (shouldReconcilePresentationSlots) {
    const outputs = (reduced.displayOutputs?.list ?? [])
      .filter((output) => isPushOutputType(output.type))
      .map((output) => ({
        id: output.id,
        type: output.type as PushOutputType,
      }));
    const retainedMirrorSources = new Set(
      Object.values(reduced.presentation.outputs)
        .map((slot) => slot.followingOutputId)
        .filter((sourceId): sourceId is string => Boolean(sourceId)),
    );
    for (const sourceId of retainedMirrorSources) {
      if (outputs.some((output) => output.id === sourceId)) continue;
      const source = reduced.presentation.outputs[sourceId];
      const follower = Object.values(reduced.presentation.outputs).find(
        (slot) => slot.followingOutputId === sourceId,
      );
      if (!source && !follower) continue;
      outputs.push({
        id: sourceId,
        type: (source?.type ?? follower?.type ?? "projector") as PushOutputType,
      });
    }
    // Remote presentation can hydrate before the church display registry.
    // Keep those slots until the authoritative registry arrives instead of
    // dropping them during the temporary built-in-only state.
    if (
      !reduced.displayOutputs?.isLoaded &&
      presentationSlice.actions.updateOutputsFromRemote.match(action)
    ) {
      const known = new Set(outputs.map((output) => output.id));
      for (const slot of Object.values(reduced.presentation.outputs)) {
        if (known.has(slot.id)) continue;
        outputs.push({ id: slot.id, type: slot.type });
      }
    }
    const presentation = presentationSlice.reducer(
      reduced.presentation,
      syncOutputSlots(outputs),
    );
    if (presentation !== reduced.presentation) {
      reduced = { ...reduced, presentation };
    }
  }
  let historyRestored = reduced;
  if (historyPresent && state?.undoable?.present) {
    const live = state.undoable.present;
    const restored = reduced.undoable.present;
    const activeOwner = getActiveContentDatabaseOwner();
    const historyItemOwnerIsCurrent = (() => {
      const owner = restored.item.contentOwner;
      return owner && owner.scopeId !== "unscoped"
        ? !!activeOwner &&
          owner.scopeId === activeOwner.scopeId &&
          owner.databaseKey === activeOwner.databaseKey &&
          owner.churchId === activeOwner.churchId &&
          owner.accountId === activeOwner.accountId &&
          globalFireDbInfo.churchId === owner.churchId &&
          getContentDatabaseForOwner(owner) === db
        : !activeOwner;
    })();
    const sameContentOwner = sameItemContentOwner(live.item, restored.item);
    const item = historyItemOwnerIsCurrent && sameContentOwner
      ? sameItemMutationScope(live.item, restored.item)
        ? itemSlice.reducer(
          restored.item,
          itemSlice.actions.restoreUndoRedoState({ current: live.item }),
        )
        : restored.item
      : live.item;
    const itemLists = live.itemLists.contentDatabaseKey === restored.itemLists.contentDatabaseKey &&
      live.itemLists.scope === restored.itemLists.scope
      ? itemListsSlice.reducer(
        restored.itemLists,
        itemListsSlice.actions.restoreUndoRedoState({
          current: live.itemLists,
          historical: restored.itemLists,
        }),
      )
      : live.itemLists;

    const databaseKey = action.meta?.outlineDatabaseKey ??
      live.itemLists.contentDatabaseKey ?? "";
    const selectedOutlineId = live.itemLists.selectedList?._id;
    const outlineOwnerKey = getOutlineOwnerKey(databaseKey, selectedOutlineId);
    const outlineOwnerIsCurrent = live.itemLists.contentDatabaseKey === databaseKey &&
      restored.itemLists.contentDatabaseKey === databaseKey &&
      live.itemLists.selectedList?._id === restored.itemLists.selectedList?._id &&
      live.itemList.outlineOwnerKey === outlineOwnerKey &&
      live.itemList.loadedOutlineId === selectedOutlineId;
    const itemList = outlineOwnerIsCurrent
      ? itemListSlice.reducer(
        restored.itemList,
        itemListSlice.actions.restoreUndoRedoState({
          current: live.itemList,
          historical: restored.itemList,
        }),
      )
      : live.itemList;
    const overlays = overlaysSlice.reducer(
      restored.overlays,
      overlaysSlice.actions.restoreMembershipBaselines(
        live.overlays.membershipBaselineByOutline ?? {},
      ),
    );

    historyRestored = {
      ...reduced,
      undoable: {
        ...reduced.undoable,
        present: { ...restored, item, itemLists, itemList, overlays },
      },
    };
  }
  const retained = action.type === "RESET" ? undefined : historyOutline ? {
    remoteConflicts: historyOutline.remoteConflicts,
    saveErrorsByOutline: historyOutline.saveErrorsByOutline ?? {},
  } : db && (isStoreResetAction(action) || databaseChanged)
    ? outlineDraftsByDb.get(outlineDraftDatabaseKey(db)) ?? (databaseChanged
      ? { remoteConflicts: {}, saveErrorsByOutline: {} }
      : undefined)
    : undefined;
  let next = historyRestored;
  if (retained) {
    const itemList = { ...historyRestored.undoable.present.itemList, ...retained };
    const outlineId = itemList.loadedOutlineId;
    if (historyOutline && outlineId && retained.remoteConflicts[outlineId]) {
      const conflict = retained.remoteConflicts[outlineId];
      itemList.remoteConflicts = { ...retained.remoteConflicts, [outlineId]: { ...conflict, localItems: itemList.list } };
      itemList.syncBaseline = conflict.remoteItems;
      itemList.hasPendingUpdate = true;
    }
    next = {
      ...historyRestored,
      undoable: {
        ...historyRestored.undoable,
        present: { ...historyRestored.undoable.present, itemList },
      },
    };
  }
  if (itemActionsThatRefreshHistoryMetadata(action)) {
    const currentItem = next.undoable.present.item;
    if (currentItem._id) {
      const refreshSnapshot = (snapshot: typeof next.undoable.present) => {
        if (!sameItemMutationScope(snapshot.item, currentItem)) return snapshot;
        const item = itemSlice.reducer(
          snapshot.item,
          itemSlice.actions.restoreUndoRedoState({ current: currentItem }),
        );
        return item === snapshot.item ? snapshot : { ...snapshot, item };
      };
      next = {
        ...next,
        undoable: {
          ...next.undoable,
          past: next.undoable.past.map(refreshSnapshot),
          future: next.undoable.future.map(refreshSnapshot),
        },
      };
    }
  }
  const present = next.undoable.present;
  const databaseKey = action.meta?.outlineDatabaseKey ?? present.itemLists.contentDatabaseKey ?? "";
  const ownerKey = getOutlineOwnerKey(databaseKey, present.itemLists.selectedList?._id);
  if (present.itemList.outlineOwnerKey === ownerKey && present.itemLists.contentDatabaseKey === databaseKey) return next;

  // Selection and content retirement must be one observable Redux transition,
  // including scope changes and registry-driven fallback selection.
  const activate = activateOutlineContent({ ownerKey, hasSelection: !!present.itemLists.selectedList });
  const adoptingUnselectedDatabase = !state?.undoable?.present.itemLists.selectedList &&
    !present.itemLists.selectedList && !state?.undoable?.present.itemLists.contentDatabaseKey;
  const activatedPresent = {
    ...present,
    itemLists: { ...present.itemLists, contentDatabaseKey: databaseKey },
    itemList: adoptingUnselectedDatabase ? { ...present.itemList, outlineOwnerKey: ownerKey } : itemListSlice.reducer(present.itemList, activate),
    overlays: adoptingUnselectedDatabase ? { ...present.overlays, outlineOwnerKey: ownerKey } : overlaysSlice.reducer(present.overlays, activate),
    overlay: overlaySlice.reducer(present.overlay, activate),
  };
  return {
    ...next,
    undoable: newHistory([], activatedPresent, []),
    servicePlanningImport: servicePlanningImportSlice.reducer(next.servicePlanningImport,
      servicePlanningImportSlice.actions.setServicePlanningOutlinePlanBinding(null)),
  };
};

// Carry concrete database ownership into the pure reducer and outgoing-save
// listeners. A DB change can retire the same outline ID in another session.
let lastOutlineDatabase: typeof db;
const outlineDatabaseMiddleware: Middleware = (api) => (next) => (input: unknown) => {
  if (typeof input !== "object" || input === null || !("type" in input)) return next(input);
  let action = input as OutlineDatabaseAction;
  if (overlaySlice.actions.selectOverlay.type === action.type) {
    action = { ...action, meta: { ...action.meta, outlineOwnerKey: (api.getState() as RootState).undoable.present.itemList.outlineOwnerKey } };
  }
  const isDatabaseAction = setOutlineContentDatabase.type === action.type;
  if (db === lastOutlineDatabase && !isDatabaseAction) return next(action);
  const outgoingOutlineDatabase = lastOutlineDatabase;
  lastOutlineDatabase = db;
  const outlineDatabaseKey = isDatabaseAction
    ? (action as ReturnType<typeof setOutlineContentDatabase>).payload
    : db ? getOutlineDatabaseKey(db) : "";
  return next({ ...action, meta: { ...action.meta, outlineDatabaseKey, outgoingOutlineDatabase } });
};

const itemOwnerTransitionMiddleware: Middleware = (api) => (next) => (action: any) => {
  const currentItem = (api.getState() as RootState).undoable.present.item;
  const currentOwner = getItemMutationOwner(currentItem);

  const activeDatabaseOwner = getActiveContentDatabaseOwner();
  const itemBelongsToActiveDatabase = activeDatabaseOwner
    ? currentItem.contentOwner?.scopeId === activeDatabaseOwner.scopeId &&
      currentItem.contentOwner.databaseKey === activeDatabaseOwner.databaseKey &&
      currentItem.contentOwner.churchId === activeDatabaseOwner.churchId
    : !currentItem.contentOwner ||
      currentItem.contentOwner.scopeId === "unscoped";

  if (itemSlice.actions.bufferRemoteItemUpdate.match(action) && !itemBelongsToActiveDatabase) {
    return action;
  }

  if (itemSlice.actions.bufferRemoteItemUpdate.match(action) ||
    itemSlice.actions.mergeRemoteItemUpdate.match(action) ||
    itemSlice.actions.markItemPersisted.match(action)) {
    flushPendingItemMutations(currentOwner);
  }
  if (itemSlice.actions.bufferRemoteItemUpdate.match(action)) {
    const pending = pendingItemAutosaves.get(itemAutosaveKey(currentItem));
    const isSongV2Conflict = currentItem.docType === "song-v2-root" ||
      pending?.desired.docType === "song-v2-root";
    if (pending && !isSongV2Conflict) pendingItemAutosaves.set(itemAutosaveKey(currentItem), {
      ...pending, mutationVersion: ++itemAutosaveMutationVersion,
    });
  }

  if (itemSlice.actions.applyPendingRemoteItem.match(action)) {
    if (
      !itemBelongsToActiveDatabase ||
      currentItem.pendingRemoteItem?._id !== currentItem._id
    ) {
      api.dispatch(itemSlice.actions.discardPendingRemoteItem());
      return action;
    }
    flushPendingItemMutations(currentOwner);
    const latestItem = (api.getState() as RootState).undoable.present.item;
    if (action.payload && (latestItem.hasPendingUpdate || (latestItem.isLyricsEditorOpen && !action.meta?.allowLyricsEditorOpen))) return action;

    const saveKey = itemAutosaveKey(latestItem);
    const recovery = pendingSongV2WriteRecoveries.get(saveKey) ?? pendingItemAutosaves.get(saveKey);
    const recoveryRecordId = recovery?.recoveryRecordId;
    const recoveryOwner = recovery?.owner;
    const requestedRecoveryMutationVersion = recovery?.mutationVersion;
    const requestedRemoteItem = latestItem.pendingRemoteItem;
    const requestedRemoteRevision = requestedRemoteItem?._rev;
    const requestedMutationVersion = pendingItemAutosaves.get(saveKey)?.mutationVersion ??
      recovery?.mutationVersion;
    const beginExplicitRemoteDecision = (discarding: boolean) => {
      const previous = explicitRemoteDecisionByItem.get(saveKey);
      const nextDecision = { version: (previous?.version ?? 0) + 1, discarding };
      explicitRemoteDecisionByItem.set(saveKey, nextDecision);
      return nextDecision.version;
    };

    if (!recoveryRecordId || !recoveryOwner) {
      beginExplicitRemoteDecision(false);
      clearSongRecoveryCheckpointRetry(saveKey);
      cancelItemAutosaveDebounce(saveKey);
      pendingItemAutosaves.delete(saveKey);
      pendingSongV2WriteRecoveries.delete(saveKey);
      return next(action);
    }

    // Stop any in-flight writer before yielding to IndexedDB. If the durable
    // discard fails, its checkpoint remains and the operator can retry or keep
    // the draft; the stale writer does not continue in the meantime.
    const decisionVersion = beginExplicitRemoteDecision(true);
    const finishExplicitRemoteDecision = () => {
      const decision = explicitRemoteDecisionByItem.get(saveKey);
      if (decision?.version === decisionVersion) {
        explicitRemoteDecisionByItem.set(saveKey, { ...decision, discarding: false });
      }
    };
    const decisionSessionToken = getContentDatabaseSessionToken(recovery.database.name);
    const decisionOwnerIsCurrent = () => {
      const active = (api.getState() as RootState).undoable.present.item;
      return db === recovery.database &&
        getContentDatabaseSessionToken(recovery.database.name) === decisionSessionToken &&
        active._id === latestItem._id &&
        sameItemMutationOwner(getItemMutationOwner(active), currentOwner) &&
        sameItemMutationOwner(getItemMutationOwner(active), recoveryOwner) &&
        getContentDatabaseForOwner(recoveryOwner) === recovery.database &&
        globalFireDbInfo.churchId === recoveryOwner.churchId &&
        explicitRemoteDecisionByItem.get(saveKey)?.version === decisionVersion;
    };
    const sameRequestedRemoteDecision = () => {
      const active = (api.getState() as RootState).undoable.present.item;
      const currentPending = pendingItemAutosaves.get(saveKey);
      return decisionOwnerIsCurrent() &&
        active.pendingRemoteItem?._id === requestedRemoteItem?._id &&
        active.pendingRemoteItem?._rev === requestedRemoteRevision &&
        (!currentPending || currentPending.mutationVersion === requestedMutationVersion);
    };
    let acquiredLock = false;
    return withSongV2AutosaveLock(
      latestItem._id,
      recovery.database.name,
      async () => {
        acquiredLock = true;
        if (!decisionOwnerIsCurrent()) {
          finishExplicitRemoteDecision();
          return action;
        }
        if (latestItem.docType === "song-v2-root" && requestedRemoteItem) {
          let currentSnapshot: Awaited<ReturnType<typeof loadSongV2Snapshot>>;
          try {
            currentSnapshot = await loadSongV2Snapshot(
              recovery.database,
              latestItem._id,
            );
          } catch (error) {
            console.error("Could not verify the current song before applying the remote snapshot", error);
            finishExplicitRemoteDecision();
            if (!decisionOwnerIsCurrent()) return action;
            api.dispatch(itemSlice.actions.setRemoteUpdateReason("song-recovery-discard-failed"));
            return action;
          }
          if (!decisionOwnerIsCurrent()) {
            finishExplicitRemoteDecision();
            return action;
          }
          const remoteSnapshotIsCurrent =
            requestedRemoteItem._rev === currentSnapshot.root._rev &&
            sameSongV2AuthoredContent(
              serializeSongToV2Documents(requestedRemoteItem),
              currentSnapshot,
            );
          if (!remoteSnapshotIsCurrent) {
            // A successful save may have advanced this song after the UI
            // offered its choice. Refresh the offer and let the editor apply
            // the current snapshot after the usual clean-state checks.
            api.dispatch(itemSlice.actions.bufferRemoteItemUpdate(currentSnapshot.hydrated));
            api.dispatch(itemSlice.actions.setRemoteUpdateReason("song-content-conflict"));
            finishExplicitRemoteDecision();
            return action;
          }
        }
        if (!sameRequestedRemoteDecision()) {
          finishExplicitRemoteDecision();
          return action;
        }
        try {
          await markSongV2AutosaveRecoveryDiscarded(
            recoveryRecordId,
            recoveryOwner,
            latestItem._id,
          );
        } catch (error) {
          console.error("Could not durably discard the saved song recovery", error);
          const currentRecovery = pendingSongV2WriteRecoveries.get(saveKey);
          if (currentRecovery?.recoveryRecordId === recoveryRecordId) {
            pendingSongV2WriteRecoveries.set(saveKey, {
              ...currentRecovery,
              recoveryState: "discard-failed",
            });
          }
          const currentPending = pendingItemAutosaves.get(saveKey);
          if (currentPending?.recoveryRecordId === recoveryRecordId) {
            pendingItemAutosaves.set(saveKey, {
              ...currentPending,
              recoveryState: "discard-failed",
            });
          }
          finishExplicitRemoteDecision();
          api.dispatch(itemSlice.actions.setRemoteUpdateReason("song-recovery-discard-failed"));
          return action;
        }

        const currentRecovery = pendingSongV2WriteRecoveries.get(saveKey);
        const currentPending = pendingItemAutosaves.get(saveKey);
        const recoveryVersionMatches = requestedRecoveryMutationVersion === undefined ||
          !currentRecovery || currentRecovery.mutationVersion === requestedRecoveryMutationVersion;
        const pendingVersionMatches = !currentPending ||
          currentPending.mutationVersion === requestedMutationVersion;
        const recoveryStillCurrent =
          (!currentRecovery || currentRecovery.recoveryRecordId === recoveryRecordId) &&
          (!currentPending || currentPending.recoveryRecordId === recoveryRecordId) &&
          recoveryVersionMatches && pendingVersionMatches;
        if (currentRecovery?.recoveryRecordId === recoveryRecordId) {
          pendingSongV2WriteRecoveries.delete(saveKey);
        }
        if (currentPending?.recoveryRecordId === recoveryRecordId && pendingVersionMatches) {
          pendingItemAutosaves.delete(saveKey);
        } else if (currentPending?.recoveryRecordId === recoveryRecordId) {
          pendingItemAutosaves.set(saveKey, {
            ...currentPending,
            recoveryRecordId: undefined,
            recoveryState: undefined,
          });
        }
        if (recoveryVersionMatches && pendingVersionMatches) {
          clearSongRecoveryCheckpointRetry(saveKey);
          cancelItemAutosaveDebounce(saveKey);
        }
        // Keep a small durable tombstone so a stale operation in another window
        // cannot recreate the rejected checkpoint after this lock is released.
        finishExplicitRemoteDecision();

        const sameRemoteDecision = sameRequestedRemoteDecision() && pendingVersionMatches;
        if (!recoveryStillCurrent || !sameRemoteDecision) return action;
        return next(action);
      },
    ).catch(error => {
      if (acquiredLock) throw error;
      console.error("Could not acquire the Song V2 recovery lock", error);
      const currentRecovery = pendingSongV2WriteRecoveries.get(saveKey);
      if (currentRecovery?.recoveryRecordId === recoveryRecordId) {
        pendingSongV2WriteRecoveries.set(saveKey, {
          ...currentRecovery,
          recoveryState: "discard-failed",
        });
      }
      const currentPending = pendingItemAutosaves.get(saveKey);
      if (currentPending?.recoveryRecordId === recoveryRecordId) {
        pendingItemAutosaves.set(saveKey, {
          ...currentPending,
          recoveryState: "discard-failed",
        });
      }
      finishExplicitRemoteDecision();
      api.dispatch(itemSlice.actions.setRemoteUpdateReason("song-recovery-discard-failed"));
      return action;
    });
  }

  if (
    itemSlice.actions.setSelectedSlide.match(action) ||
    slideNavigationSlice.actions.requestSelectedSlideNavigation.match(action) ||
    itemSlice.actions._setSelectedArrangement.match(action) ||
    action.type === "@@redux-undo/UNDO" ||
    action.type === "@@redux-undo/REDO" ||
    action.type === "RESET" ||
    action.type === "RESET_CONTROLLER_SESSION"
  ) {
    flushPendingItemMutations(currentOwner);
    return next(action);
  }

  if (!itemSlice.actions.setActiveItem.match(action)) return next(action);

  const contentOwner =
    activeDatabaseOwner ??
    { scopeId: "unscoped", databaseKey: "", churchId: "" };
  const nextOwner = getItemMutationOwner({
    ...action.payload,
    contentOwner,
    _id: action.payload._id ?? currentItem._id,
    type: action.payload.type ?? currentItem.type,
  } as typeof currentItem);

  if (!sameItemMutationOwner(currentOwner, nextOwner)) {
    flushPendingItemMutations(currentOwner);
  }

  const result = next({
    ...action,
    payload: { ...action.payload, contentOwner },
  });
  const activatedItem = (api.getState() as RootState).undoable.present.item;
  const saveKey = itemAutosaveKey(activatedItem);
  const pending = pendingItemAutosaves.get(saveKey);
  const recovery = pendingSongV2WriteRecoveries.get(saveKey);
  if (pending) restoreSongV2RecoveryDraftInEditor(pending);
  if (recovery) restoreSongV2RecoveryDraftInEditor(recovery);
  return result;
};

const store = configureStore({
  reducer: rootReducer,
  middleware: (getDefaultMiddleware) =>
    getDefaultMiddleware({
      serializableCheck: false,
    }).prepend(
      outlineDatabaseMiddleware,
      itemOwnerTransitionMiddleware,
      listenerMiddleware.middleware,
    ),
});

const requestPendingItemAutosaveRetry = (
  saveKey: string,
  pending: PendingItemAutosave,
  recovery: boolean,
) => {
  const retryId = `${saveKey}:${pending.mutationVersion}:${recovery ? "recovery" : "pending"}`;
  if (queuedItemAutosaveRetries.has(retryId)) return;
  queuedItemAutosaveRetries.add(retryId);
  store.dispatch(retryPendingItemAutosave({
    saveKey,
    mutationVersion: pending.mutationVersion,
    recovery,
  }));
};

const queuedSongV2RecoveryReviewLoads = new Set<string>();
const restoreSongV2RecoveryDraftInEditor = (pending: PendingItemAutosave) => {
  if (pending.recoveryState === "discarded" || pending.recoveryState === "discard-failed") return;
  const activeItem = store.getState().undoable.present.item;
  const owner = pending.owner;
  if (!owner || !sameItemMutationOwner(owner, getItemMutationOwner(activeItem))) return;
  const saveKey = itemAutosaveKey(pending.desired);
  const currentPending = pendingItemAutosaves.get(saveKey);
  if (!currentPending || currentPending.mutationVersion <= pending.mutationVersion) {
    store.dispatch(itemSlice.actions.restorePendingItemEdits({
      owner,
      desired: pending.desired,
      baseline: pending.baseline,
    }));
  }
  if (pending.recoveryState !== "needs-review" || !songRecoveryIsReadyForOwner(owner, pending.database)) return;
  const loadKey = `${saveKey}:${pending.recoveryRecordId ?? pending.mutationVersion}`;
  if (queuedSongV2RecoveryReviewLoads.has(loadKey)) return;
  queuedSongV2RecoveryReviewLoads.add(loadKey);
  void loadSongV2Snapshot(pending.database, pending.desired._id)
    .then(snapshot => {
      const latestItem = store.getState().undoable.present.item;
      const currentRecovery = pendingSongV2WriteRecoveries.get(saveKey);
      if (
        currentRecovery?.recoveryState !== "needs-review" ||
        currentRecovery.recoveryRecordId !== pending.recoveryRecordId ||
        !songRecoveryIsReadyForOwner(owner, pending.database) ||
        !sameItemMutationOwner(getItemMutationOwner(latestItem), owner)
      ) return;
      store.dispatch(itemSlice.actions.bufferRemoteItemUpdate(snapshot.hydrated));
      store.dispatch(itemSlice.actions.setRemoteUpdateReason("song-content-conflict"));
    })
    .catch(error => console.error("Could not restore the interrupted song conflict", error))
    .finally(() => queuedSongV2RecoveryReviewLoads.delete(loadKey));
};

const pendingAutosaveMatchesContentOwner = (
  pending: PendingItemAutosave,
  owner: ItemContentOwner,
  database: PouchDB.Database,
) => Boolean(
  pending.owner &&
  pending.owner.scopeId === owner.scopeId &&
  pending.owner.databaseKey === owner.databaseKey &&
  pending.owner.churchId === owner.churchId &&
  pending.owner.accountId === owner.accountId &&
  pending.database.name === database.name,
);

const songRecoveryIsReadyForOwner = (
  owner: ItemContentOwner,
  database: PouchDB.Database,
) => {
  const sessionToken = getContentDatabaseSessionToken(database.name);
  return Boolean(
    sessionToken &&
    hasSuccessfulInitialContentReplication(database.name, sessionToken) &&
    getActiveContentDatabaseOwner()?.scopeId === owner.scopeId &&
    getActiveContentDatabaseOwner()?.accountId === owner.accountId &&
    getActiveContentDatabaseOwner()?.churchId === owner.churchId &&
    getContentDatabaseForOwner(owner) === database,
  );
};

const scheduleSongRecoveryCheckpointRetry = (
  saveKey: string,
  failed: PendingItemAutosave,
) => {
  const owner = failed.owner;
  const database = failed.database;
  if (
    failed.recoveryState !== "checkpoint-failed" ||
    !owner ||
    !songRecoveryIsReadyForOwner(owner, database) ||
    globalFireDbInfo.canWriteSongContent !== true ||
    globalFireDbInfo.churchId !== owner.churchId
  ) return;

  clearSongRecoveryCheckpointRetry(saveKey);
  const retryCount = failed.recoveryCheckpointRetryCount ?? 0;
  const delayMs = SONG_RECOVERY_CHECKPOINT_RETRY_DELAYS_MS[retryCount];
  if (delayMs === undefined) return;
  const sessionToken = getContentDatabaseSessionToken(database.name);
  if (!sessionToken) return;

  const retryVersion = retryCount + 1;
  const withRetryCount = { ...failed, recoveryCheckpointRetryCount: retryVersion };
  if (pendingItemAutosaves.get(saveKey)?.mutationVersion === failed.mutationVersion) {
    pendingItemAutosaves.set(saveKey, withRetryCount);
  }
  if (pendingSongV2WriteRecoveries.get(saveKey)?.mutationVersion === failed.mutationVersion) {
    pendingSongV2WriteRecoveries.set(saveKey, withRetryCount);
  }

  const timer = setTimeout(() => {
    const scheduled = songRecoveryCheckpointRetryTimers.get(saveKey);
    if (scheduled?.timer === timer) songRecoveryCheckpointRetryTimers.delete(saveKey);
    const pendingRecovery = pendingSongV2WriteRecoveries.get(saveKey);
    const pendingAutosave = pendingItemAutosaves.get(saveKey);
    const current = pendingRecovery?.mutationVersion === failed.mutationVersion
      ? pendingRecovery : pendingAutosave;
    if (
      !current ||
      current.mutationVersion !== failed.mutationVersion ||
      current.recoveryState !== "checkpoint-failed" ||
      getContentDatabaseSessionToken(database.name) !== sessionToken ||
      !pendingAutosaveMatchesContentOwner(current, owner, database)
    ) return;
    retryInterruptedAutosaveForOwner(saveKey, owner, database);
  }, delayMs);
  songRecoveryCheckpointRetryTimers.set(saveKey, {
    timer,
    mutationVersion: failed.mutationVersion,
    sessionToken,
  });
};

const retryInterruptedAutosaveForOwner = (
  saveKey: string,
  owner: ItemContentOwner,
  database: PouchDB.Database,
) => {
  if (globalFireDbInfo.canWriteSongContent !== true ||
    globalFireDbInfo.churchId !== owner.churchId ||
    !autosaveBelongsToContentDatabase(saveKey, owner.scopeId) ||
    !songRecoveryIsReadyForOwner(owner, database)) return;
  const recovery = pendingSongV2WriteRecoveries.get(saveKey);
  if (recovery) {
    if (recovery.recoveryState === "needs-review" || recovery.recoveryState === "discard-failed" ||
      recovery.recoveryState === "discarded" ||
      !pendingAutosaveMatchesContentOwner(recovery, owner, database)) return;
    clearSongRecoveryCheckpointRetry(saveKey);
    const rebound = { ...recovery, database };
    pendingSongV2WriteRecoveries.set(saveKey, rebound);
    requestPendingItemAutosaveRetry(saveKey, rebound, true);
    return;
  }
  const pending = pendingItemAutosaves.get(saveKey);
  if (
    (pending?.recoveryState !== "interrupted" && pending?.recoveryState !== "checkpoint-failed") ||
    !pendingAutosaveMatchesContentOwner(pending, owner, database)
  ) return;
  clearSongRecoveryCheckpointRetry(saveKey);
  const rebound = {
    ...pending,
    database,
    recoveryState: undefined,
  };
  pendingItemAutosaves.set(saveKey, rebound);
  requestPendingItemAutosaveRetry(saveKey, rebound, false);
};

const recoveryLoadsInProgress = new Set<string>();
const loadPersistedSongV2RecoveriesForOwner = async (
  owner: ItemContentOwner,
  database: PouchDB.Database,
) => {
  if (
    globalFireDbInfo.canWriteSongContent !== true ||
    globalFireDbInfo.churchId !== owner.churchId ||
    !songRecoveryIsReadyForOwner(owner, database)
  ) return;
  const sessionToken = getContentDatabaseSessionToken(database.name);
  const loadingKey = JSON.stringify([owner.scopeId, owner.accountId, database.name]);
  if (recoveryLoadsInProgress.has(loadingKey)) return;
  recoveryLoadsInProgress.add(loadingKey);
  try {
    const records = await listSongV2AutosaveRecoveries(owner);
    if (
      !sessionToken ||
      getContentDatabaseSessionToken(database.name) !== sessionToken ||
      !songRecoveryIsReadyForOwner(owner, database) ||
      globalFireDbInfo.canWriteSongContent !== true ||
      globalFireDbInfo.churchId !== owner.churchId
    ) return;

    for (const record of records) {
      if (
        getContentDatabaseSessionToken(database.name) !== sessionToken ||
        !songRecoveryIsReadyForOwner(owner, database) ||
        globalFireDbInfo.canWriteSongContent !== true ||
        globalFireDbInfo.churchId !== owner.churchId
      ) break;
      if (record.status === "discarded") {
        continue;
      }
      if (record.itemId !== record.desired._id || record.desired.type !== "song") continue;
      const desired = { ...record.desired, contentOwner: owner };
      const saveKey = itemAutosaveKey(desired);
      const ownerWithItem = getItemMutationOwner(desired);
      if (!ownerWithItem) continue;
      const existingRecovery = pendingSongV2WriteRecoveries.get(saveKey);
      if (existingRecovery) {
        retryInterruptedAutosaveForOwner(saveKey, owner, database);
        continue;
      }
      const recovered: PendingItemAutosave = {
        desired,
        baseline: record.baseline,
        database,
        owner: ownerWithItem,
        // Mutation versions are process-local. Zero makes any new edit in this
        // renderer newer while keeping this persisted predecessor first.
        mutationVersion: 0,
        recoveryRecordId: record.id,
        recoveryState: record.status === "needs-review" ? "needs-review" : undefined,
      };
      pendingSongV2WriteRecoveries.set(saveKey, recovered);
      if (!pendingItemAutosaves.has(saveKey)) {
        pendingItemAutosaves.set(saveKey, recovered);
      }

      const activeItem = store.getState().undoable.present.item;
      if (sameItemMutationOwner(getItemMutationOwner(activeItem), ownerWithItem)) {
        restoreSongV2RecoveryDraftInEditor(recovered);
      }
      retryInterruptedAutosaveForOwner(saveKey, owner, database);
    }
  } catch (error) {
    // Leave the durable record untouched. A later replication activity or
    // database activation will retry the owner-scoped scan.
    console.error("Could not load interrupted Song V2 autosaves", error);
  } finally {
    recoveryLoadsInProgress.delete(loadingKey);
  }
};

registerContentDatabaseActivationHandler((owner, database) => {
  if (globalFireDbInfo.canWriteSongContent !== true || globalFireDbInfo.churchId !== owner.churchId) return;
  const saveKeys = new Set([
    ...pendingSongV2WriteRecoveries.keys(),
    ...[...pendingItemAutosaves.entries()]
      .filter(([, pending]) => pending.recoveryState === "interrupted" || pending.recoveryState === "checkpoint-failed")
      .map(([saveKey]) => saveKey),
  ]);
  saveKeys.forEach(saveKey => retryInterruptedAutosaveForOwner(saveKey, owner, database));
  void loadPersistedSongV2RecoveriesForOwner(owner, database);
});

subscribeToContentActivity(() => {
  store.dispatch(bibleCleanupOpportunity({}));
  const owner = getActiveContentDatabaseOwner();
  const activeDatabase = owner && getContentDatabaseForOwner(owner);
  if (owner && activeDatabase) {
    const saveKeys = new Set([
      ...pendingSongV2WriteRecoveries.keys(),
      ...[...pendingItemAutosaves.entries()]
        .filter(([, pending]) => pending.recoveryState === "interrupted" || pending.recoveryState === "checkpoint-failed")
        .map(([saveKey]) => saveKey),
    ]);
    saveKeys.forEach(saveKey => retryInterruptedAutosaveForOwner(saveKey, owner, activeDatabase));
    void loadPersistedSongV2RecoveriesForOwner(owner, activeDatabase);
  }
});
subscribeToActiveControllerPresence(() => {
  store.dispatch(bibleCleanupOpportunity({}));
});

registerContentDatabaseFlushHandler((owner) =>
  flushItemAutosavesForContentDatabase(owner.scopeId),
);
registerContentDatabaseFlushHandler(async (owner, database) => {
  const binding = pendingRegistryQueuesByOwner.get(owner.scopeId);
  if (!binding || binding.database !== database) return;
  // flush() waits for an existing write or drains the current debounce queue.
  // Failed/conflicting entries remain in the owner-bound queue and publish the
  // existing Retry save / Keep my changes state instead of blocking teardown.
  await binding.queue.flush();
  releaseIdleRegistryQueue(owner.scopeId, database, binding.queue);
});

const refreshServicePlanningPreviewSongMatches = (listenerApi: {
  getState: () => unknown;
  dispatch: (action: ReturnType<typeof refreshPreviewSongMatches>) => void;
}) => {
  const state = listenerApi.getState() as RootState;
  if (!state.servicePlanningImport.preview) return;
  listenerApi.dispatch(refreshPreviewSongMatches(selectSongLibrary(state).songs));
};

// Keep previews aligned only when durable song documents change.
listenerMiddleware.startListening({
  predicate: (_, current, previous) =>
    (current as RootState).allDocs.allSongDocs !== (previous as RootState).allDocs.allSongDocs,
  effect: (_, listenerApi) => {
    refreshServicePlanningPreviewSongMatches(listenerApi);
  },
});

subscribeToFirebaseWriteSession(() => syncPreferencePublicationOwner(true));
subscribeToContentActivity(() => syncPreferencePublicationOwner(false));
syncPreferencePublicationOwner(false);

export default store;

// Infer the `RootState` and `AppDispatch` types from the store itself
export type RootState = ReturnType<typeof combinedReducers>;
// Inferred type: {posts: PostsState, comments: CommentsState, users: UsersState}
export type AppDispatch = typeof store.dispatch;
