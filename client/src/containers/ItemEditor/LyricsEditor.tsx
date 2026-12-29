import { ControllerInfoContext } from "../../context/controllerInfo";
import { getSongV2DocumentIdentity, loadSong } from "../../utils/songPersistence";
import Button from "../../components/Button/Button";
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSelector, useDispatch } from "../../hooks";
import { setIsLyricsEditorOpen } from "../../store/itemSlice";
import { RootState } from "../../store/store";
import LyricsEditorLoadingSkeleton from "./LyricsEditorLoadingSkeleton";
import LyricsEditorPanel from "./LyricsEditorPanel";
import type { Arrangment, DBItem, SongMetadata } from "../../types";
import type { ItemContentOwner } from "../../types";
import { getActiveContentDatabaseOwner } from "../../store/deferredItemMutations";
import type { SongV2WriteResumeRecord } from "../../utils/songV2Writer";
import { getSongLibraryBaselineSignature } from "../../utils/songLibraryEditSave";
import { OverlayPortalProvider, useOverlayPortalContainer } from "../../components/FloatingWindow/FloatingWindowPortalContext";
import { FocusedLyricsEditorContext } from "../../components/ControllerPageShell/FocusedLyricsEditorContext";

const sameContentOwner = (left: ItemContentOwner | null, right: ItemContentOwner | null) =>
  Boolean(left && right && left.scopeId === right.scopeId &&
    left.databaseKey === right.databaseKey && left.churchId === right.churchId &&
    left.accountId === right.accountId);

const contentOwnerKey = (owner: ItemContentOwner | null) => owner
  ? JSON.stringify([owner.scopeId, owner.databaseKey, owner.churchId, owner.accountId ?? null])
  : "unavailable";

type LyricsEditorProps = {
  /**
   * When provided, the editor works on a library song instead of the active
   * presentation item. This keeps library edits from changing what is live.
   */
  song?: DBItem | null;
  isOpen?: boolean;
  canEdit?: boolean;
  onClose?: () => void;
  onSaveLyrics?: (payload: {
    baselineSong: DBItem;
    arrangements: Arrangment[];
    selectedArrangement: number;
    songMetadata?: SongMetadata;
    pendingSongV2Write?: SongV2WriteResumeRecord;
    contentOwner?: ItemContentOwner | null;
  }) => Promise<DBItem | null | void>;
};

/**
 * Lyrics UI mounts only while edit mode is on so opening the editor does not run
 * heavy hooks (preview, import drawer, arrangement sync) while the panel is closed.
 * The full panel is deferred one macrotask so the UI can paint a loading state first
 * (same idea as import-section deferral in AddSongSectionsDrawer).
 */
const LyricsEditor = ({ song = null, isOpen, canEdit = true, onClose, onSaveLyrics }: LyricsEditorProps) => {
  const controllerIsEditMode = useSelector(
    (state: RootState) => state.undoable?.present?.item?.isLyricsEditorOpen ?? false,
  );
  const type = useSelector(
    (state: RootState) => state.undoable?.present?.item?.type,
  );
  const dispatch = useDispatch();
  const [panelReady, setPanelReady] = useState(false);
  const { db } = useContext(ControllerInfoContext) || {};
  const isLibraryEditor = Boolean(song);
  const [savePending, setSavePending] = useState(false);
  const [, setParentDismissRevision] = useState(0);
  const wasControlledOpenRef = useRef(false);
  const parentDismissAcceptedRef = useRef(false);
  const parentDismissBlockedRef = useRef(false);
  if (isLibraryEditor) {
    if (isOpen && !wasControlledOpenRef.current) {
      parentDismissAcceptedRef.current = false;
      parentDismissBlockedRef.current = false;
    } else if (!isOpen && wasControlledOpenRef.current && !parentDismissAcceptedRef.current) {
      parentDismissBlockedRef.current = true;
    }
    wasControlledOpenRef.current = Boolean(isOpen);
  }
  const editorIsOpen = isLibraryEditor
    ? Boolean(isOpen) || savePending || parentDismissBlockedRef.current
    : controllerIsEditMode;
  const focusedLyricsEditorContext = useContext(FocusedLyricsEditorContext);
  const focusedLyricsEditorId = useId();
  useLayoutEffect(() => {
    if (!editorIsOpen || !focusedLyricsEditorContext) return;
    focusedLyricsEditorContext.setEditorOpen(focusedLyricsEditorId, true);
    return () =>
      focusedLyricsEditorContext.setEditorOpen(focusedLyricsEditorId, false);
  }, [editorIsOpen, focusedLyricsEditorContext, focusedLyricsEditorId]);
  const parentDismissBlocked = parentDismissBlockedRef.current;
  const recoveryOwner: ItemContentOwner | null = getActiveContentDatabaseOwner();
  const sessionOwnerRef = useRef<ItemContentOwner | null>(null);
  const sessionOpenRef = useRef(false);
  if (!editorIsOpen) {
    sessionOpenRef.current = false;
    sessionOwnerRef.current = null;
  } else if (!sessionOpenRef.current) {
    sessionOpenRef.current = true;
    sessionOwnerRef.current = recoveryOwner;
  } else if (!sessionOwnerRef.current && recoveryOwner) {
    // Bind once initial account/database readiness arrives, but never rebind an
    // already-owned editor when a different account becomes active.
    sessionOwnerRef.current = recoveryOwner;
  }
  const sessionOwner = sessionOwnerRef.current;
  const ownerStatus: "active" | "unavailable" | "changed" = recoveryOwner
    ? sameContentOwner(sessionOwner, recoveryOwner) ? "active" : "changed"
    : "unavailable";
  const sessionOwnerKey = contentOwnerKey(sessionOwner);
  const inheritedOverlayHost = useOverlayPortalContainer();
  const [editorOverlayHost, setEditorOverlayHost] = useState<HTMLDivElement | null>(null);
  const handleSavePendingChange = (pending: boolean) => setSavePending(pending);
  const handlePanelClose = () => {
    parentDismissAcceptedRef.current = true;
    parentDismissBlockedRef.current = false;
    setParentDismissRevision((revision) => revision + 1);
    setSavePending(false);
    onClose?.();
  };
  const [libraryLoad, setLibraryLoad] = useState<{
    songId: string; db: PouchDB.Database | undefined; ownerKey: string; song?: DBItem; error?: string;
  } | null>(null);

  const v2SongId = song?.docType === "song-v2-root" ? song._id : undefined;
  const v2SongSourceSignature = song?.docType === "song-v2-root"
    ? getSongLibraryBaselineSignature(song)
    : null;
  useEffect(() => {
    if (!editorIsOpen || !v2SongId) {
      setLibraryLoad(null);
      return;
    }
    // A temporarily unavailable database keeps the loaded editor mounted and
    // read-only. A newly active owner clears the old owner's loaded song.
    if (!db || !recoveryOwner) return;
    if (isLibraryEditor && ownerStatus !== "active") {
      setLibraryLoad(null);
      return;
    }
    let cancelled = false;
    const loadingOwnerKey = sessionOwnerKey;
    setLibraryLoad((current) => current && current.songId === v2SongId &&
      current.db === db && current.ownerKey === loadingOwnerKey
      ? current
      : null);
    const hydrate = async () => {
      try {
        const hydrated = await loadSong(db, v2SongId);
        if (!cancelled) setLibraryLoad({ songId: v2SongId, db, ownerKey: loadingOwnerKey, song: hydrated });
      } catch {
        if (!cancelled) setLibraryLoad({ songId: v2SongId, db, ownerKey: loadingOwnerKey, error: "Could not load this song. Close and try again." });
      }
    };
    void hydrate();
    return () => { cancelled = true; };
  }, [
    db,
    editorIsOpen,
    isLibraryEditor,
    ownerStatus,
    recoveryOwner,
    sessionOwnerKey,
    v2SongId,
    v2SongSourceSignature,
  ]);

  useEffect(() => {
    if (!db || !recoveryOwner || !editorIsOpen || !isLibraryEditor ||
      !v2SongId || ownerStatus !== "active" || typeof db.changes !== "function") return;
    let active = true;
    let loading = false;
    let refreshAgain = false;
    const loadLatestChildren = async () => {
      if (loading) {
        refreshAgain = true;
        return;
      }
      loading = true;
      do {
        refreshAgain = false;
        try {
          const hydrated = await loadSong(db, v2SongId);
          if (active) {
            setLibraryLoad({
              songId: v2SongId,
              db,
              ownerKey: sessionOwnerKey,
              song: hydrated,
            });
          }
        } catch {
          // A transient child read must not replace the last usable editor copy.
        }
      } while (active && refreshAgain);
      loading = false;
    };
    const changes = db.changes({ since: "now", live: true, include_docs: false })
      .on("change", (change) => {
        if (getSongV2DocumentIdentity(change.id)?.songId === v2SongId) {
          void loadLatestChildren();
        }
      })
      .on("error", () => {
        // A live refresh failure must not discard the last complete editor copy.
      });
    return () => {
      active = false;
      changes.cancel();
    };
  }, [db, editorIsOpen, isLibraryEditor, ownerStatus, recoveryOwner, sessionOwnerKey, v2SongId]);

  useEffect(() => {
    if (isLibraryEditor) return;
    if (type !== "song") {
      dispatch(setIsLyricsEditorOpen(false));
    }
  }, [type, dispatch, isLibraryEditor]);

  useEffect(() => {
    if (!editorIsOpen) {
      setPanelReady(false);
      return;
    }
    const id = window.setTimeout(() => {
      setPanelReady(true);
    }, 0);
    return () => window.clearTimeout(id);
  }, [editorIsOpen]);

  if (!editorIsOpen) {
    return null;
  }

  const databaseTemporarilyUnavailable = !db || !recoveryOwner;
  const exactLoad = libraryLoad && libraryLoad.songId === v2SongId && libraryLoad.ownerKey === sessionOwnerKey &&
    (libraryLoad.db === db || databaseTemporarilyUnavailable) ? libraryLoad : null;
  let panel;
  if (isLibraryEditor && ownerStatus === "changed") {
    panel = (
      <div role="alert" className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-4 bg-homepage-canvas p-6 text-center">
        <p>The song library changed while this editor was open. Your draft remains with its original account. Close this editor and reopen the song in the active library.</p>
        <Button onClick={handlePanelClose}>Close</Button>
      </div>
    );
  } else if (v2SongId && exactLoad?.error) {
    panel = (
      <div role="alert" className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-4 bg-homepage-canvas">
        <p>{exactLoad.error}</p>
        <Button onClick={handlePanelClose}>Close</Button>
      </div>
    );
  } else if (!panelReady || (v2SongId && !exactLoad?.song)) {
    panel = (
      <>
        <LyricsEditorLoadingSkeleton />
        {v2SongId ? <Button className="absolute right-2 top-2 z-40" onClick={handlePanelClose}>Close</Button> : null}
      </>
    );
  } else {
    panel = (
      <LyricsEditorPanel
        key={isLibraryEditor ? JSON.stringify([song?._id ?? "", sessionOwnerKey]) : "controller"}
        song={v2SongId ? exactLoad?.song : song}
        onClose={handlePanelClose}
        onSaveLyrics={onSaveLyrics}
        onSavePendingChange={handleSavePendingChange}
        canEdit={canEdit}
        recoveryOwner={sessionOwner}
        ownerStatus={ownerStatus}
        parentDismissBlocked={parentDismissBlocked}
      />
    );
  }

  // Library entry points can live inside a sheet. Portal the editor so it
  // retains the controller's normal full-screen editing layout.
  if (isLibraryEditor && typeof document !== "undefined") {
    const editorContainer =
      document.getElementById("controller-main") ?? document.body;
    const panelWithOwnedOverlays = inheritedOverlayHost || !editorOverlayHost
      ? panel
      : <OverlayPortalProvider container={editorOverlayHost}>{panel}</OverlayPortalProvider>;
    return createPortal(
      <>
        {!inheritedOverlayHost ? (
          <div
            ref={setEditorOverlayHost}
            data-testid="lyrics-editor-overlay-host"
            className="pointer-events-none fixed inset-0 isolate"
            style={{ zIndex: 71 }}
          />
        ) : null}
        {panelWithOwnedOverlays}
      </>,
      editorContainer,
    );
  }

  return panel;
};

export default LyricsEditor;
