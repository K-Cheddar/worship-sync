import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import Button from "../../components/Button/Button";
import FilteredItems from "../../components/FilteredItems/FilteredItems";
import Modal from "../../components/Modal/Modal";
import CreateItem from "../../containers/CreateItem/CreateItem";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { GlobalInfoContext } from "../../context/globalInfo";
import { useDispatch, useSelector } from "../../hooks";
import {
  initialCreateItemState,
  resetCreateItem,
  setCreateItem,
} from "../../store/createItemSlice";
import type { ItemState } from "../../types";
import type { ServicePlanSongReference } from "../../types/servicePlan";
import { libraryServicePlanSongRef } from "../../integrations/servicePlanning/formatSongTitleWithKey";
import {
  resolveCreateItemDraftOwner,
  clearCreateItemDraft,
  createItemDraftsMatch,
  getCreateItemDraftStorageKey,
  hasMeaningfulCreateItemDraft,
  readCreateItemDraft,
  readCreateItemDraftRecovery,
  saveCreateItemDraft,
} from "../../utils/createItemDraftPersistence";
import { useServicePlanSongLibrary } from "./useServicePlanSongLibrary";
import { canEditSongContent } from "../../utils/accessTiers";
import { isCapacitorNative } from "../../utils/environment";

/** Modal surface is dark and often portaled outside Teams `text-white` wrappers. */
const FIELD_LABEL_CLASS = "text-neutral-100";
const FIELD_INPUT_CLASS = "text-neutral-100";

type ServicePlanLibraryPickerProps = {
  isOpen: boolean;
  onClose: () => void;
  onSelectSong: (songRef: ServicePlanSongReference) => void | Promise<void>;
  onBusyChange?: (isBusy: boolean) => void;
  /** Seeds the song search, e.g. the title of an import that found no match. */
  initialQuery?: string;
  /** Opens on the Create song form with the query (and optional lyrics) seeded. */
  startInCreate?: boolean;
  /** Pasted/imported lyrics to seed when `startInCreate` is true. */
  initialLyrics?: string;
};

/**
 * Large modal for attaching a library song to a plan element.
 *
 * Reuses FilteredItems (lyrics preview + View song details) in attach mode: primary
 * action attaches a plan reference instead of adding to the live outline.
 */
const ServicePlanLibraryPicker = ({
  isOpen,
  onClose,
  onSelectSong,
  onBusyChange,
  initialQuery = "",
  startInCreate = false,
  initialLyrics = "",
}: ServicePlanLibraryPickerProps) => {
  const dispatch = useDispatch();
  const location = useLocation();
  const globalInfo = useContext(GlobalInfoContext);
  const canCreateSongs = canEditSongContent(globalInfo?.access);
  const controllerInfo = useContext(ControllerInfoContext);
  const { db } = controllerInfo || {};
  const allSongDocs = useSelector((state) => state.allDocs.allSongDocs);
  const songLibraryError = useSelector((state) => state.allDocs.error);
  const createItemDraft = useSelector((state) => state.createItem);
  const { songs: songList, isLoading: songsLoading } = useServicePlanSongLibrary();

  const [songQuery, setSongQuery] = useState(initialQuery.trim());
  const [showCreateSong, setShowCreateSong] = useState(startInCreate);
  const [exitConfirmationTarget, setExitConfirmationTarget] = useState<"close" | null>(null);
  const [exitPersistenceError, setExitPersistenceError] = useState<boolean | "conflict">(false);
  const [isCreatingSong, setIsCreatingSong] = useState(false);
  const [isAttachingSong, setIsAttachingSong] = useState(false);
  const [attachError, setAttachError] = useState("");
  const createSongSurfaceRef = useRef<HTMLDivElement>(null);
  const hasActiveServicePlanDraftRef = useRef(false);
  const openSessionInitializedRef = useRef(false);
  const browserHistoryIndexRef = useRef<number | null>(null);
  const restoringBrowserPopRef = useRef(false);
  const allowingBrowserPopRef = useRef(false);
  const pendingBrowserPopDeltaRef = useRef<number | null>(null);
  const openingPropsRef = useRef({ initialQuery, initialLyrics, startInCreate });
  openingPropsRef.current = { initialQuery, initialLyrics, startInCreate };
  const draftContext = `service-plan-song:${location.pathname}`;
  const draftOwner = useMemo(() => resolveCreateItemDraftOwner({
    churchId: globalInfo?.churchId,
    userId: globalInfo?.userId,
    hostId: globalInfo?.hostId,
    sessionKind: globalInfo?.sessionKind,
    loginState: globalInfo?.loginState,
    databaseKey: globalInfo?.database,
    physicalDatabaseKey: db?.name,
    context: draftContext,
  }), [db?.name, draftContext, globalInfo?.churchId, globalInfo?.database, globalInfo?.hostId, globalInfo?.loginState, globalInfo?.sessionKind, globalInfo?.userId]);
  const persistedDraft = readCreateItemDraft(draftOwner);
  const hasCurrentReduxDraft = createItemDraft.draftOwnerKey === getCreateItemDraftStorageKey(draftOwner) &&
    hasMeaningfulCreateItemDraft(createItemDraft);
  const hasUnfinishedDraft = hasCurrentReduxDraft || Boolean(persistedDraft);
  const pickerBusy = isCreatingSong || isAttachingSong;

  useEffect(() => {
    onBusyChange?.(pickerBusy);
  }, [onBusyChange, pickerBusy]);

  useEffect(() => {
    if (!isOpen) {
      openSessionInitializedRef.current = false;
      hasActiveServicePlanDraftRef.current = false;
      return;
    }
    if (openSessionInitializedRef.current) return;
    openSessionInitializedRef.current = true;

    const { initialQuery: queryOnOpen, initialLyrics: lyricsOnOpen, startInCreate: createOnOpen } =
      openingPropsRef.current;
    const seededName = queryOnOpen.trim();
    const ownerKey = getCreateItemDraftStorageKey(draftOwner);
    const hasForeignDraft = Boolean(
      createItemDraft.draftOwnerKey &&
      createItemDraft.draftOwnerKey !== ownerKey &&
      hasMeaningfulCreateItemDraft(createItemDraft),
    );
    if (hasForeignDraft) {
      setSongQuery(seededName);
      setShowCreateSong(false);
      return;
    }

    if (createOnOpen && createItemDraft.draftOwnerKey === ownerKey &&
      hasMeaningfulCreateItemDraft(createItemDraft)) {
      hasActiveServicePlanDraftRef.current = true;
      setShowCreateSong(true);
      return;
    }

    setSongQuery(seededName);
    if (createOnOpen) {
      dispatch(
        setCreateItem({
          ...initialCreateItemState,
          name: seededName,
          type: "song",
          hasUserSelectedType: true,
          text: lyricsOnOpen,
          draftOwnerKey: ownerKey,
        }),
      );
      hasActiveServicePlanDraftRef.current = true;
      setShowCreateSong(true);
      return;
    }
    setShowCreateSong(false);
  }, [createItemDraft, dispatch, draftOwner, isOpen]);

  useEffect(() => {
    browserHistoryIndexRef.current = typeof window.history.state?.idx === "number"
      ? window.history.state.idx
      : null;
  }, [location.key]);

  useEffect(() => {
    if (!isOpen || showCreateSong) return undefined;
    const handlePopState = (event: PopStateEvent) => {
      if (allowingBrowserPopRef.current) {
        allowingBrowserPopRef.current = false;
        return;
      }
      if (restoringBrowserPopRef.current) {
        restoringBrowserPopRef.current = false;
        return;
      }
      const targetIndex = event.state?.idx;
      const currentIndex = browserHistoryIndexRef.current;
      if (typeof targetIndex !== "number" || currentIndex === null || targetIndex === currentIndex) return;
      if (!pickerBusy && !hasCurrentReduxDraft) return;

      const delta = targetIndex - currentIndex;
      event.stopImmediatePropagation();
      restoringBrowserPopRef.current = true;
      window.history.go(-delta);
      if (pickerBusy) return;
      pendingBrowserPopDeltaRef.current = delta;
      setExitPersistenceError(false);
      setExitConfirmationTarget("close");
    };
    window.addEventListener("popstate", handlePopState, true);
    return () => window.removeEventListener("popstate", handlePopState, true);
  }, [hasCurrentReduxDraft, isOpen, location.key, pickerBusy, showCreateSong]);

  const closePicker = (afterSuccessfulOperation = false) => {
    if (pickerBusy && !afterSuccessfulOperation) return;
    setSongQuery("");
    setShowCreateSong(false);
    hasActiveServicePlanDraftRef.current = false;
    setExitConfirmationTarget(null);
    onClose();
  };

  const requestClose = () => {
    if (pickerBusy) return;
    if (hasCurrentReduxDraft) {
      setExitPersistenceError(false);
      setExitConfirmationTarget("close");
      return;
    }
    closePicker();
  };
  const cancelExitConfirmation = () => {
    pendingBrowserPopDeltaRef.current = null;
    setExitConfirmationTarget(null);
    setExitPersistenceError(false);
  };

  const showExitPersistenceFailure = () => {
    const recovery = readCreateItemDraftRecovery(draftOwner);
    const savedDraftChanged = Boolean(
      hasCurrentReduxDraft && recovery.draft &&
      !createItemDraftsMatch(recovery.draft, createItemDraft),
    );
    setExitPersistenceError(recovery.hasConflict || savedDraftChanged ? "conflict" : true);
  };
  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;

  useEffect(() => {
    if (!isOpen || showCreateSong || !isCapacitorNative()) return undefined;
    let disposed = false;
    let removeListener: (() => void) | undefined;
    void import("@capacitor/app")
      .then(({ App }) => App.addListener("backButton", () => {
        if (!pickerBusy) requestCloseRef.current();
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
  }, [isOpen, pickerBusy, showCreateSong]);

  const attachSong = async (
    item: Parameters<typeof libraryServicePlanSongRef>[0],
    createdSong = false,
  ) => {
    if (pickerBusy) return;
    setAttachError("");
    setIsAttachingSong(true);
    try {
      await onSelectSong(libraryServicePlanSongRef(item));
      setIsCreatingSong(false);
      setSongQuery("");
      setShowCreateSong(false);
      setExitConfirmationTarget(null);
      hasActiveServicePlanDraftRef.current = false;
      closePicker(true);
    } catch {
      if (createdSong) {
        setSongQuery(item.name);
        setShowCreateSong(false);
        setAttachError("The song was saved, but could not be attached. Search for it and try again.");
      } else {
        setAttachError("Could not attach this song. Try again.");
      }
    } finally {
      setIsAttachingSong(false);
    }
  };

  const handleAttachSong = (item: Parameters<typeof libraryServicePlanSongRef>[0]) => {
    void attachSong(item);
  };

  const handleOpenDuplicateSong = (item: Parameters<typeof libraryServicePlanSongRef>[0]) => {
    // The current song draft remains available after inspecting or attaching a
    // possible duplicate; successful song creation is the other clear point.
    void attachSong(item);
  };

  const openCreateSong = () => {
    if (pickerBusy) return;
    if (createItemDraft.draftOwnerKey &&
      createItemDraft.draftOwnerKey !== getCreateItemDraftStorageKey(draftOwner) &&
      hasMeaningfulCreateItemDraft(createItemDraft)) return;
    const resumableDraft = readCreateItemDraft(draftOwner);
    if (hasActiveServicePlanDraftRef.current && hasCurrentReduxDraft) {
      setShowCreateSong(true);
      return;
    }
    if (resumableDraft) {
      const { draftId: _draftId, ...restored } = resumableDraft;
      dispatch(setCreateItem({
        ...restored,
        draftOwnerKey: getCreateItemDraftStorageKey(draftOwner),
      }));
      hasActiveServicePlanDraftRef.current = true;
      setShowCreateSong(true);
      return;
    }
    dispatch(
      setCreateItem({
        ...initialCreateItemState,
        name: songQuery.trim(),
        type: "song",
        hasUserSelectedType: true,
        draftOwnerKey: getCreateItemDraftStorageKey(draftOwner),
      }),
    );
    hasActiveServicePlanDraftRef.current = true;
    setShowCreateSong(true);
  };

  const openCreateFromExternal = () => {
    // FilteredItems already seeded createItem with lyrics + metadata.
    hasActiveServicePlanDraftRef.current = true;
    setShowCreateSong(true);
  };

  const handleCreated = (item: ItemState) => {
    return attachSong(item, true);
  };

  const exitAndClosePicker = (discard: boolean) => {
    if (pickerBusy) return;
    if (discard) {
      if (!clearCreateItemDraft(
        draftOwner,
        hasCurrentReduxDraft ? createItemDraft : null,
      )) {
        showExitPersistenceFailure();
        return;
      }
      if (hasCurrentReduxDraft) dispatch(resetCreateItem());
      hasActiveServicePlanDraftRef.current = false;
    } else if (!hasCurrentReduxDraft || !saveCreateItemDraft(draftOwner, createItemDraft)) {
      showExitPersistenceFailure();
      return;
    }
    const pendingBrowserPopDelta = pendingBrowserPopDeltaRef.current;
    pendingBrowserPopDeltaRef.current = null;
    if (pendingBrowserPopDelta !== null) allowingBrowserPopRef.current = true;
    setExitConfirmationTarget(null);
    setExitPersistenceError(false);
    closePicker();
    if (pendingBrowserPopDelta !== null) window.history.go(pendingBrowserPopDelta);
  };

  let exitMessage = "Save this song to resume it later, or discard the unfinished draft.";
  if (exitPersistenceError === "conflict") {
    exitMessage = "A saved draft changed in another screen. Reopen it and choose which version to keep before leaving.";
  } else if (exitPersistenceError) {
    exitMessage = "This device could not save a recovery copy. Keep editing or discard the draft before leaving.";
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={requestClose}
      busy={pickerBusy}
      title={showCreateSong ? "Create song" : "Add song"}
      size={showCreateSong ? "full" : "2xl"}
      contentPadding="p-4 pt-0"
      surfaceClassName={showCreateSong ? undefined : "mx-auto w-full max-w-5xl rounded-lg bg-gray-800"}
    >
      <div
        className={showCreateSong
          ? "flex h-full min-h-0 flex-col gap-3 text-neutral-100"
          : "flex h-[calc(90vh-9rem)] min-h-[28rem] max-h-[52rem] flex-col gap-3 text-neutral-100"}
      >
        <Modal
          isOpen={exitConfirmationTarget !== null}
          onClose={cancelExitConfirmation}
          title="Unfinished song draft"
          size="sm"
          showCloseButton={false}
          zIndexLevel={2}
        >
          <p className="mb-5 text-sm text-gray-200" role={exitPersistenceError ? "alert" : undefined}>
            {exitMessage}
          </p>
          <div className="flex flex-col gap-2">
            <Button type="button" variant="secondary" className="min-h-11" onClick={cancelExitConfirmation}>
              Keep editing
            </Button>
            <Button type="button" variant="primary" className="min-h-11" onClick={() => exitAndClosePicker(false)}>
              Save draft and close
            </Button>
            <Button type="button" variant="destructive" className="min-h-11" onClick={() => exitAndClosePicker(true)}>
              Discard draft and close
            </Button>
          </div>
        </Modal>
        {attachError ? (
          <p className="mx-2 rounded-md border border-amber-300/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100" role="alert">
            {attachError}
          </p>
        ) : null}
        {showCreateSong ? (
          <div ref={createSongSurfaceRef} className="min-h-0 flex-1 overflow-hidden">
            <CreateItem
              variant="embedded"
              title=""
              draftContext={draftContext}
              onCancel={() => {
                hasActiveServicePlanDraftRef.current = false;
                setShowCreateSong(false);
              }}
              onCreated={handleCreated}
              onCreatingChange={setIsCreatingSong}
              onSelectExistingSong={(song) => handleOpenDuplicateSong(
                allSongDocs.find((doc) => doc._id === song._id) ?? song,
              )}
              existingSongActionLabel="Attach existing song"
              drawerPortalContainer={createSongSurfaceRef.current}
            />
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-gray-700 bg-gray-950/40">
            {hasUnfinishedDraft ? (
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-300/20 bg-amber-500/5 px-3 py-2">
                <p className="text-sm text-amber-100">
                  {canCreateSongs
                    ? "An unfinished song draft is available."
                    : "An unfinished song draft remains saved on this device. Your current access does not allow editing it."}
                </p>
                {canCreateSongs ? (
                  <Button type="button" variant="secondary" className="min-h-11" onClick={openCreateSong}>
                    Resume draft
                  </Button>
                ) : null}
              </div>
            ) : null}
            {!canCreateSongs ? (
              <p className="border-b border-gray-700 px-3 py-2 text-sm text-gray-300" role="status">
                You can attach existing songs here. Your access does not allow song creation or editing.
              </p>
            ) : null}
            <FilteredItems
              list={songList}
              type="song"
              heading="Songs"
              label="song"
              isLoading={songsLoading && allSongDocs.length === 0 && !songLibraryError && !controllerInfo?.startupInfo.failure}
              libraryError={songLibraryError || (controllerInfo?.startupInfo.failure ? "startup-failure" : null)}
              isBackgroundSyncing={allSongDocs.length > 0 && Boolean(
                controllerInfo && (
                  controllerInfo.connectionStatus.status === "retrying" ||
                  controllerInfo.startupInfo.stage === "synchronizing-database-content"
                ),
              )}
              onRetryLibrarySync={controllerInfo?.pullFromRemote}
              allDocs={allSongDocs}
              searchValue={songQuery}
              setSearchValue={setSongQuery}
              usageContext="selection"
              onAddItem={handleAttachSong}
              addButtonLabel="Attach"
              createButtonLabel="Create a new song"
              showDelete={false}
              showCreateAndExternal={canCreateSongs}
              onCreateNew={openCreateSong}
              onCreateFromExternal={openCreateFromExternal}
              draftContext={draftContext}
              searchLabelClassName={FIELD_LABEL_CLASS}
              searchInputClassName={FIELD_INPUT_CLASS}
              hideHeading
              className="min-h-0 flex-1 py-2"
            />
          </div>
        )}
      </div>
    </Modal>
  );
};

export default ServicePlanLibraryPicker;
