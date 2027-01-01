import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, Music2 } from "lucide-react";
import { useNavigate, useLocation } from "react-router-dom";
import AppToolbar from "../components/AppToolbar/AppToolbar";
import PrimaryNavigation from "../components/PrimaryNavigation/PrimaryNavigation";
import Button from "../components/Button/Button";
import ConfirmDialog from "../components/Modal/ConfirmDialog";
import CreateItem from "../containers/CreateItem/CreateItem";
import Songs from "../containers/Songs/Songs";
import AddSongToServicePlanDialog, {
  type PlanAttachmentDestination,
} from "./Services/AddSongToServicePlanDialog";
import { ControllerInfoContext } from "../context/controllerInfo";
import { GlobalInfoContext } from "../context/globalInfo";
import { useDispatch } from "../hooks";
import { setLibrarySearchValue } from "../store/itemLibraryUiSlice";
import { resetCreateItem } from "../store/createItemSlice";
import type { DBItem, ItemState, ServiceItem } from "../types";
import type { CreateItemState } from "../store/createItemSlice";
import {
  resolveCreateItemDraftOwner,
  clearCreateItemDraftIfUnchanged,
  getCreateItemDraftStorageKey,
  readCreateItemDraft,
  readCreateItemDraftRecovery,
  type CreateItemDraftClearStatus,
  type CreateItemDraftOwner,
} from "../utils/createItemDraftPersistence";
import { canEditSongContent } from "../utils/accessTiers";
import { resolveChurchToolbarLogoUrls } from "../utils/churchBranding";
import { cn } from "../utils/cnHelper";
import { PRIMARY_NAVIGATION_CLEARANCE_CLASS } from "../components/PrimaryNavigation/primaryNavigationShell";

const SongLibrary = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const globalInfo = useContext(GlobalInfoContext);
  const controllerInfo = useContext(ControllerInfoContext);
  const canEditServices = Boolean(globalInfo?.canEditServices);
  const isCreating = location.pathname === "/song-library/create";
  const [songToOpen, setSongToOpen] = useState<{
    songId: string;
    requestId: number;
  } | null>(null);
  const [songDetailsOpen, setSongDetailsOpen] = useState(false);
  const [creationNotice, setCreationNotice] = useState("");
  const [hasSuspendedDraft, setHasSuspendedDraft] = useState(false);
  const [draftCleanupWarning, setDraftCleanupWarning] = useState(false);
  const [discardDraftConfirmationOpen, setDiscardDraftConfirmationOpen] =
    useState(false);
  const [pendingDiscardDraft, setPendingDiscardDraft] = useState<{
    owner: CreateItemDraftOwner;
    ownerKey: string | null;
    draft: CreateItemState;
  } | null>(null);
  const [draftActionError, setDraftActionError] = useState("");
  const openRequestIdRef = useRef(0);
  const planAttachmentOwnerKey = JSON.stringify([
    globalInfo?.churchId,
    globalInfo?.userId,
    globalInfo?.hostId,
    globalInfo?.sessionKind,
    globalInfo?.loginState,
    globalInfo?.database,
    controllerInfo?.db?.name,
    globalInfo?.role,
    globalInfo?.permissions?.services,
    canEditServices,
  ]);
  const [planAttachmentRequest, setPlanAttachmentRequest] = useState<{
    ownerKey: string;
    song: DBItem;
  } | null>(null);
  const [planAttachmentNotice, setPlanAttachmentNotice] = useState<{
    ownerKey: string;
    songName: string;
    destination: PlanAttachmentDestination;
  } | null>(null);

  const draftOwner = useMemo(() => resolveCreateItemDraftOwner({
    churchId: globalInfo?.churchId,
    userId: globalInfo?.userId,
    hostId: globalInfo?.hostId,
    sessionKind: globalInfo?.sessionKind,
    loginState: globalInfo?.loginState,
    databaseKey: globalInfo?.database,
    physicalDatabaseKey: controllerInfo?.db?.name,
    context: "song-library",
  }), [
    controllerInfo?.db?.name,
    globalInfo?.churchId,
    globalInfo?.database,
    globalInfo?.hostId,
    globalInfo?.loginState,
    globalInfo?.sessionKind,
    globalInfo?.userId,
  ]);
  const draftStorageKey = getCreateItemDraftStorageKey(draftOwner);
  const hasPersistedDraft = Boolean(readCreateItemDraft(draftOwner));
  const canResumeDraft = hasPersistedDraft || hasSuspendedDraft;
  const canEditSongs = canEditSongContent(globalInfo?.access);
  const showPrimaryNavigation = !isCreating && !songDetailsOpen;
  const activePlanAttachmentSong = canEditServices &&
    planAttachmentRequest?.ownerKey === planAttachmentOwnerKey
    ? planAttachmentRequest.song
    : null;
  const showPrimaryNavigationBar = showPrimaryNavigation && !activePlanAttachmentSong;
  const currentPlanAttachmentNotice = planAttachmentNotice?.ownerKey === planAttachmentOwnerKey
    ? planAttachmentNotice
    : null;

  useEffect(() => {
    setHasSuspendedDraft(false);
    setDraftCleanupWarning(false);
  }, [draftStorageKey]);

  useEffect(() => {
    if (isCreating) return undefined;
    const refreshDraftAvailability = window.setTimeout(() => {
      setHasSuspendedDraft(Boolean(readCreateItemDraft(draftOwner)));
    }, 0);
    return () => window.clearTimeout(refreshDraftAvailability);
  }, [draftOwner, isCreating, location.key]);

  const openSong = useCallback((songId: string) => {
    openRequestIdRef.current += 1;
    setSongToOpen({ songId, requestId: openRequestIdRef.current });
    navigate("/song-library", { replace: true });
  }, [navigate]);

  useEffect(() => {
    if (isCreating) return;
    const requestedSongId = (location.state as { openSongId?: unknown } | null)?.openSongId;
    if (typeof requestedSongId !== "string" || !requestedSongId.trim()) return;
    openSong(requestedSongId);
  }, [isCreating, location.key, location.state, openSong]);

  const requestPlanAttachment = (song: DBItem) => {
    if (!canEditServices || song.type !== "song") return;
    setPlanAttachmentNotice(null);
    setPlanAttachmentRequest({ ownerKey: planAttachmentOwnerKey, song });
  };

  const handleCancelCreate = () => {
    setCreationNotice("");
    const draftRemains = Boolean(readCreateItemDraft(draftOwner));
    setHasSuspendedDraft(draftRemains);
    if (!draftRemains) setDraftCleanupWarning(false);
    navigate("/song-library", { replace: true });
  };

  const handleCreated = (
    item: ItemState,
    result?: { draftCleanupStatus: CreateItemDraftClearStatus },
  ) => {
    dispatch(setLibrarySearchValue(""));
    if (result?.draftCleanupStatus === "conflict") {
      setCreationNotice("Song created. A newer saved draft was left untouched; review it before creating another song.");
      setDraftCleanupWarning(true);
    } else if (result?.draftCleanupStatus === "unavailable") {
      setCreationNotice("Song created, but this device could not remove the saved recovery draft. Review it before creating another song.");
      setDraftCleanupWarning(true);
    } else {
      setCreationNotice("Song created. Review its lyrics and arrangements.");
      setDraftCleanupWarning(false);
    }
    setHasSuspendedDraft(Boolean(
      result?.draftCleanupStatus && result.draftCleanupStatus !== "cleared" && readCreateItemDraft(draftOwner),
    ));
    openSong(item._id);
  };

  const handleSelectExistingSong = (song: ServiceItem) => {
    setCreationNotice("Existing song opened. Your unfinished draft is still available to resume.");
    setHasSuspendedDraft(Boolean(readCreateItemDraft(draftOwner)));
    openSong(song._id);
  };

  const requestDiscardDraft = () => {
    const recovery = readCreateItemDraftRecovery(draftOwner);
    if (!recovery.available) {
      setDraftActionError("Could not read the saved draft on this device. Try again before discarding it.");
      return;
    }
    if (!recovery.draft) {
      setHasSuspendedDraft(false);
      setDraftActionError("The saved draft is no longer available.");
      return;
    }
    setDraftActionError("");
    setPendingDiscardDraft({ owner: draftOwner, ownerKey: draftStorageKey, draft: recovery.draft });
    setDiscardDraftConfirmationOpen(true);
  };

  const discardSavedDraft = () => {
    if (!pendingDiscardDraft || pendingDiscardDraft.ownerKey !== draftStorageKey) {
      setDraftActionError("Your account or church changed. Review this draft in its original account before discarding it.");
      return;
    }
    const clearResult = clearCreateItemDraftIfUnchanged(
      pendingDiscardDraft.owner,
      pendingDiscardDraft.draft,
    );
    if (clearResult.status !== "cleared") {
      setDraftActionError(clearResult.status === "conflict"
        ? "The saved draft changed or was cleared in another screen. Reopen it and review the latest version before discarding."
        : "This device could not remove the saved draft. It remains on this device; try again when storage is available.");
      return;
    }
    dispatch(resetCreateItem());
    setDraftActionError("");
    setPendingDiscardDraft(null);
    setHasSuspendedDraft(false);
    setDraftCleanupWarning(false);
    setDiscardDraftConfirmationOpen(false);
  };

  return (
    <main className={cn("flex h-dvh flex-col overflow-hidden bg-homepage-canvas text-white", showPrimaryNavigation && PRIMARY_NAVIGATION_CLEARANCE_CLASS)}>
      <AppToolbar
        title="Song Library"
        icon={Music2}
        toolbarLogos={resolveChurchToolbarLogoUrls(globalInfo?.churchBranding)}
        churchName={globalInfo?.churchName}
        centerTitleOnMobile
      />
      <div className={cn("safe-area-library-content mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col pt-2", showPrimaryNavigation && "safe-area-library-content-with-nav")}>
        {draftActionError ? (
          <p className="mb-2 text-sm text-red-200" role="alert">{draftActionError}</p>
        ) : null}
        {creationNotice ? (
          <p className="mb-2 rounded-md border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-100" role="status" aria-live="polite">
            {creationNotice}
          </p>
        ) : null}
        {currentPlanAttachmentNotice ? (
          <div className="mb-2 flex flex-wrap items-center justify-between gap-3 rounded-md border border-emerald-300/30 bg-emerald-500/10 px-3 py-2" role="status" aria-live="polite">
            <p className="min-w-0 flex-1 text-sm text-emerald-100">
              Added {currentPlanAttachmentNotice.songName} to {currentPlanAttachmentNotice.destination.planName} on {currentPlanAttachmentNotice.destination.date}.
            </p>
            <Button
              type="button"
              variant="tertiary"
              className=" shrink-0"
              svg={ExternalLink}
              onClick={() => {
                const { destination } = currentPlanAttachmentNotice;
                if (destination.churchId !== globalInfo?.churchId) return;
                navigate("/teams-and-services/services", {
                  state: { openServicePlan: { churchId: destination.churchId, planKey: destination.planKey } },
                });
              }}
            >
              Open service plan
            </Button>
          </div>
        ) : null}
        {!isCreating && canResumeDraft ? (
          <section className="mb-2 flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-300/30 bg-amber-500/10 px-3 py-2" aria-label="Unfinished song draft">
            <p className="min-w-0 flex-1 text-sm text-amber-100">
              {canEditSongs
                ? draftCleanupWarning
                  ? "A saved recovery draft remains after song creation. Review it before creating another song."
                  : "An unfinished song draft is saved on this device."
                : "An unfinished song draft remains saved on this device. Your current access does not allow editing it."}
            </p>
            <div className="flex flex-wrap gap-2">
              {canEditSongs ? (
                <Button type="button" variant="primary" onClick={() => navigate("/song-library/create")}>
                  {draftCleanupWarning ? "Review saved draft" : "Resume draft"}
                </Button>
              ) : null}
              <Button type="button" variant="tertiary" onClick={requestDiscardDraft}>
                Discard draft
              </Button>
            </div>
          </section>
        ) : null}
        <div className={isCreating ? "hidden min-h-0 flex-1" : "min-h-0 flex-1"} aria-hidden={isCreating || undefined}>
          <Songs
            usageContext="standalone-song-library"
            songToOpen={songToOpen}
            onSongDetailsVisibilityChange={setSongDetailsOpen}
            onCreateNew={() => navigate("/song-library/create")}
            onCreateFromExternal={() => navigate("/song-library/create")}
            onAddSongToServicePlan={canEditServices ? requestPlanAttachment : undefined}
          />
        </div>
        {isCreating ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <CreateItem
              variant="embedded"
              embeddedType="song"
              draftContext="song-library"
              onCancel={handleCancelCreate}
              onCreated={handleCreated}
              onSelectExistingSong={handleSelectExistingSong}
              existingSongActionLabel="Open existing song"
            />
          </div>
        ) : null}
      </div>
      <ConfirmDialog
        open={discardDraftConfirmationOpen}
        title="Discard the unfinished song?"
        description={draftActionError && discardDraftConfirmationOpen
          ? draftActionError
          : "This removes the saved song draft from this device."}
        confirmLabel="Discard draft"
        cancelLabel="Keep draft"
        destructive
        onConfirm={discardSavedDraft}
        onCancel={() => {
          setDiscardDraftConfirmationOpen(false);
          setPendingDiscardDraft(null);
          setDraftActionError("");
        }}
      />
      <AddSongToServicePlanDialog
        song={activePlanAttachmentSong}
        onClose={() => setPlanAttachmentRequest(null)}
        onAttached={(destination) => {
          const songName = activePlanAttachmentSong?.name;
          if (!songName || destination.churchId !== globalInfo?.churchId) return;
          setPlanAttachmentNotice({
            ownerKey: planAttachmentOwnerKey,
            songName,
            destination,
          });
        }}
      />
      <PrimaryNavigation hidden={!showPrimaryNavigationBar} />
    </main>
  );
};

export default SongLibrary;
