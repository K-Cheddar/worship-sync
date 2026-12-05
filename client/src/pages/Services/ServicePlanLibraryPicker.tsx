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
  buildCreateItemDraftOwner,
  clearCreateItemDraft,
  getCreateItemDraftStorageKey,
  hasMeaningfulCreateItemDraft,
  readCreateItemDraft,
  saveCreateItemDraft,
} from "../../utils/createItemDraftPersistence";
import { useServicePlanSongLibrary } from "./useServicePlanSongLibrary";
import { canEditSongContent } from "../../utils/accessTiers";

/** Modal surface is dark and often portaled outside Teams `text-white` wrappers. */
const FIELD_LABEL_CLASS = "text-neutral-100";
const FIELD_INPUT_CLASS = "text-neutral-100";

type ServicePlanLibraryPickerProps = {
  isOpen: boolean;
  onClose: () => void;
  onSelectSong: (songRef: ServicePlanSongReference) => void;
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
  const [exitPersistenceError, setExitPersistenceError] = useState(false);
  const createSongSurfaceRef = useRef<HTMLDivElement>(null);
  const hasActiveServicePlanDraftRef = useRef(false);
  const draftContext = `service-plan-song:${location.pathname}`;
  const draftOwner = useMemo(() => buildCreateItemDraftOwner({
    churchId: globalInfo?.churchId,
    userId: globalInfo?.userId,
    hostId: globalInfo?.hostId,
    sessionKind: globalInfo?.sessionKind,
    databaseKey: db?.name || globalInfo?.database,
    context: draftContext,
  }), [db?.name, draftContext, globalInfo?.churchId, globalInfo?.database, globalInfo?.hostId, globalInfo?.sessionKind, globalInfo?.userId]);
  const persistedDraft = readCreateItemDraft(draftOwner);
  const hasCurrentReduxDraft = createItemDraft.draftOwnerKey === getCreateItemDraftStorageKey(draftOwner) &&
    hasMeaningfulCreateItemDraft(createItemDraft);
  const hasUnfinishedDraft = hasCurrentReduxDraft || Boolean(persistedDraft);

  useEffect(() => {
    if (!isOpen) return;
    const seededName = initialQuery.trim();
    setSongQuery(seededName);
    if (startInCreate) {
      dispatch(
        setCreateItem({
          ...initialCreateItemState,
          name: seededName,
          type: "song",
          hasUserSelectedType: true,
          text: initialLyrics,
          draftOwnerKey: getCreateItemDraftStorageKey(draftOwner),
        }),
      );
      hasActiveServicePlanDraftRef.current = true;
      setShowCreateSong(true);
      return;
    }
    setShowCreateSong(false);
  }, [dispatch, draftOwner, initialLyrics, initialQuery, isOpen, startInCreate]);

  const closePicker = () => {
    setSongQuery("");
    setShowCreateSong(false);
    setExitConfirmationTarget(null);
    onClose();
  };

  const requestClose = () => {
    if (showCreateSong && hasCurrentReduxDraft) {
      setExitPersistenceError(false);
      setExitConfirmationTarget("close");
      return;
    }
    closePicker();
  };

  const handleAttachSong = (item: Parameters<typeof libraryServicePlanSongRef>[0]) => {
    onSelectSong(libraryServicePlanSongRef(item));
    closePicker();
  };

  const handleOpenDuplicateSong = (item: Parameters<typeof libraryServicePlanSongRef>[0]) => {
    // The current song draft remains available after inspecting or attaching a
    // possible duplicate; successful song creation is the other clear point.
    onSelectSong(libraryServicePlanSongRef(item));
    closePicker();
  };

  const openCreateSong = () => {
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
    hasActiveServicePlanDraftRef.current = false;
    onSelectSong(libraryServicePlanSongRef(item));
    closePicker();
  };

  const exitAndClosePicker = (discard: boolean) => {
    if (discard) {
      if (!clearCreateItemDraft(draftOwner)) {
        setExitPersistenceError(true);
        return;
      }
      if (hasCurrentReduxDraft) dispatch(resetCreateItem());
      hasActiveServicePlanDraftRef.current = false;
    } else if (!hasCurrentReduxDraft || !saveCreateItemDraft(draftOwner, createItemDraft)) {
      setExitPersistenceError(true);
      return;
    }
    setExitConfirmationTarget(null);
    setExitPersistenceError(false);
    closePicker();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={requestClose}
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
          onClose={() => setExitConfirmationTarget(null)}
          title="Unfinished song draft"
          size="sm"
          showCloseButton={false}
          zIndexLevel={2}
        >
          <p className="mb-5 text-sm text-gray-200" role={exitPersistenceError ? "alert" : undefined}>
            {exitPersistenceError
              ? "This device could not save a recovery copy. Keep editing or discard the draft before leaving."
              : "Save this song to resume it later, or discard the unfinished draft."}
          </p>
          <div className="flex flex-col gap-2">
            <Button type="button" variant="secondary" className="min-h-11" onClick={() => setExitConfirmationTarget(null)}>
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
                <p className="text-sm text-amber-100">An unfinished song draft is available.</p>
                <Button type="button" variant="secondary" className="min-h-11" onClick={openCreateSong}>
                  Resume draft
                </Button>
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
