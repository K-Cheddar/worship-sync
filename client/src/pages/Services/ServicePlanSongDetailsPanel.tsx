import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Music, Pencil } from "lucide-react";
import { Button } from "../../components/Button";
import Icon from "../../components/Icon/Icon";
import SongArrangementSectionsPanel from "../../components/SongSections/SongArrangementSectionsPanel";
import LyricsEditor from "../../containers/ItemEditor/LyricsEditor";
import SongLinkPreview from "../../components/SongLinkPreview/SongLinkPreview";
import SongAudioPlayer from "../../components/SongAudioPlayer/SongAudioPlayer";
import { ItemDetailsEditorFields, type ItemDetailsSavePayload } from "../../components/ItemDetailsModal/ItemDetailsModal";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { GlobalInfoContext } from "../../context/globalInfo";
import { deleteSongAudioWithRetry, getSongAudioUrl, uploadSongAudio } from "../../api/auth";
import { useDispatch } from "../../hooks";
import { applyItemDocumentChange } from "../../store/allDocsSlice";
import { broadcastItemUpdate } from "../../store/store";
import { deleteSongAudioBeforeClearingMetadata } from "../../utils/persistSongAudioAttachment";
import { loadSong, saveSong, songToLibraryProjection } from "../../utils/songPersistence";
import { getActiveContentDatabaseOwner } from "../../store/deferredItemMutations";
import {
  createSongLibraryEditMutationGuard,
  getSongLibraryBaselineSignature,
  getSongLibraryEditOwnerIdentity,
  getSongLibraryEditIntentSignature,
  hasSongV2PartialEditProgress,
  saveSongLibraryEdit,
  type PendingSongV2EditRetry,
} from "../../utils/songLibraryEditSave";
import type { SongV2WriteResumeRecord } from "../../utils/songV2Writer";
import type { Arrangment, DBItem, ItemContentOwner, SongAudio, SongMetadata } from "../../types";

type ServicePlanSongDetailsPanelProps = {
  song: DBItem;
  canEdit?: boolean;
  onEditingChange?: (isEditing: boolean) => void;
};

const sameContentOwner = (left: ItemContentOwner | null, right: ItemContentOwner | null) =>
  Boolean(left && right && left.scopeId === right.scopeId &&
    left.databaseKey === right.databaseKey && left.churchId === right.churchId &&
    left.accountId === right.accountId);

const ServicePlanSongDetailsPanel = ({ song, canEdit = false, onEditingChange }: ServicePlanSongDetailsPanelProps) => {
  const { db } = useContext(ControllerInfoContext) || {};
  const { churchId, access } = useContext(GlobalInfoContext) || {};
  const canEditSong = canEdit && (access === "full" || access === "music");
  const dispatch = useDispatch();
  const persistenceScopeRef = useRef({ db, churchId });
  persistenceScopeRef.current = { db, churchId };
  const mountedRef = useRef(false);
  const partialLyricsWriteRef = useRef<PendingSongV2EditRetry | null>(null);
  const songOwnerBindingRef = useRef<{
    songId: string;
    db: PouchDB.Database;
    churchId: string;
    owner: ItemContentOwner;
  } | null>(null);
  const activeOwnerForRender = getActiveContentDatabaseOwner();
  if ((!songOwnerBindingRef.current || songOwnerBindingRef.current.songId !== song._id) &&
    db && activeOwnerForRender) {
    songOwnerBindingRef.current = {
      songId: song._id,
      db,
      churchId: churchId || "",
      owner: activeOwnerForRender,
    };
  }
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const [arrangementIndex, setArrangementIndex] = useState(0);
  const [isEditing, setIsEditing] = useState(false);
  const [isEditingLyrics, setIsEditingLyrics] = useState(false);
  const canEditRef = useRef(canEditSong);
  canEditRef.current = canEditSong;
  const authorizationStateRef = useRef({ allowed: canEditSong, generation: 0 });
  if (authorizationStateRef.current.allowed !== canEditSong) {
    authorizationStateRef.current = {
      allowed: canEditSong,
      generation: authorizationStateRef.current.generation + 1,
    };
  }

  const setEditing = (next: boolean) => {
    setIsEditing(next);
    onEditingChange?.(next);
  };

  const captureSongMutationGuard = useCallback(() => {
    if (!db) throw new Error("The song library is not available. Try again.");
    if (!canEditRef.current) throw new Error("Your song editing access changed. Your draft is still available.");
    const ownerAtStart = getActiveContentDatabaseOwner();
    const boundOwner = songOwnerBindingRef.current;
    if (!ownerAtStart || !boundOwner || boundOwner.songId !== song._id || boundOwner.db !== db ||
      boundOwner.churchId !== (churchId || "") || !sameContentOwner(boundOwner.owner, ownerAtStart)) {
      throw new Error("The song library changed while this song was open. Reopen the song before saving.");
    }
    const authorizationGeneration = authorizationStateRef.current.generation;
    const mutationGuard = createSongLibraryEditMutationGuard({
      db,
      owner: ownerAtStart,
      isAuthorized: () => canEditRef.current && persistenceScopeRef.current.db === db &&
        persistenceScopeRef.current.churchId === churchId,
      authorizationGeneration,
      getAuthorizationGeneration: () => authorizationStateRef.current.generation,
    });
    return mutationGuard;
  }, [churchId, db, song._id]);

  const persistSongPatch = useCallback(async (
    patch: Omit<ItemDetailsSavePayload, "name"> & { name?: string; songAudioPatch?: SongAudio | null },
    baselineSong?: DBItem,
    operationGuard?: ReturnType<typeof createSongLibraryEditMutationGuard>,
  ) => {
    if (!db) throw new Error("The song library is not available. Try again.");
    const mutationGuard = operationGuard ?? captureSongMutationGuard();
    if (!mutationGuard()) throw new Error("Your song editing access or library changed. Reopen the song before saving.");
    const existing = baselineSong ?? await loadSong(db, song._id);
    if (!mutationGuard()) throw new Error("Your song editing access or library changed. Reopen the song before saving.");
    const next: DBItem = { ...existing, name: patch.name ?? existing.name };
    if (patch.songMetadataPatch !== undefined) {
      if (patch.songMetadataPatch === null) next.songMetadata = undefined;
      else next.songMetadata = patch.songMetadataPatch;
    }
    if (patch.songLinksPatch !== undefined) next.songLinks = patch.songLinksPatch;
    if (patch.songAudioPatch !== undefined) {
      if (patch.songAudioPatch === null) next.songAudio = undefined;
      else next.songAudio = patch.songAudioPatch;
    }
    const saved = await saveSong(db, next, existing, undefined, undefined, mutationGuard);
    if (!mountedRef.current || persistenceScopeRef.current.db !== db ||
      persistenceScopeRef.current.churchId !== churchId || !mutationGuard()) return;
    dispatch(applyItemDocumentChange({ id: saved._id, doc: songToLibraryProjection(saved) }));
    broadcastItemUpdate(saved);
  }, [captureSongMutationGuard, db, dispatch, song._id, churchId]);

  const uploadSongAudioForEdit = useCallback(async (file: File) => {
    if (!churchId || !db) throw new Error("Sign in to attach an MP3.");
    const mutationGuard = captureSongMutationGuard();
    const loadedSong = await loadSong(db, song._id);
    if (!mutationGuard()) throw new Error("Your song editing access or library changed. Reopen the song before attaching its MP3.");
    const baselineSong = loadedSong.docType === "song-v2-root" ? loadedSong : undefined;
    const previousAudio = baselineSong?.songAudio ?? song.songAudio;
    const audio = await uploadSongAudio({ churchId, songId: song._id, file, previousAudio });
    try {
      await persistSongPatch({ songAudioPatch: audio }, baselineSong, mutationGuard);
    } catch (error) {
      if (!previousAudio || previousAudio.key !== audio.key) {
        try { await deleteSongAudioWithRetry({ churchId, songId: song._id, audio }); }
        catch (cleanupError) { console.error("Error cleaning unpersisted song audio:", cleanupError); }
      }
      throw error;
    }
    if (previousAudio && previousAudio.key !== audio.key) {
      try { await deleteSongAudioWithRetry({ churchId, songId: song._id, audio: previousAudio }); }
      catch (error) { console.error("Error cleaning replaced song audio:", error); }
    }
  }, [captureSongMutationGuard, churchId, db, persistSongPatch, song]);

  const getSongAudioUrlForEdit = useCallback(async (disposition: "inline" | "attachment") => {
    if (!churchId || !song.songAudio) throw new Error("Sign in to listen to this MP3.");
    const result = await getSongAudioUrl({ churchId, songId: song._id, audio: song.songAudio, disposition });
    return result.url;
  }, [churchId, song]);

  const removeSongAudioForEdit = useCallback(async () => {
    if (!churchId || !db || !song.songAudio) return;
    const mutationGuard = captureSongMutationGuard();
    const baselineSong = await loadSong(db, song._id);
    if (!mutationGuard()) throw new Error("Your song editing access or library changed. Reopen the song before removing its MP3.");
    const audio = baselineSong.docType === "song-v2-root"
      ? baselineSong.songAudio ?? song.songAudio
      : song.songAudio;
    if (baselineSong.docType === "song-v2-root") {
      await persistSongPatch({ songAudioPatch: null }, baselineSong, mutationGuard);
      try {
        await deleteSongAudioWithRetry({ churchId, songId: song._id, audio });
      } catch (error) {
        console.error("Error cleaning removed song audio:", error);
      }
      return;
    }
    await deleteSongAudioBeforeClearingMetadata({
      deleteAudio: () => {
        if (!mutationGuard()) throw new Error("Your song editing access or library changed. Reopen the song before removing its MP3.");
        return deleteSongAudioWithRetry({ churchId, songId: song._id, audio });
      },
      clearMetadata: () => persistSongPatch({ songAudioPatch: null }, baselineSong, mutationGuard),
    });
  }, [captureSongMutationGuard, churchId, db, persistSongPatch, song]);

  const handleSave = async (payload: ItemDetailsSavePayload) => {
    await persistSongPatch(payload);
  };

  const saveLyrics = useCallback(async ({
    baselineSong,
    arrangements,
    selectedArrangement,
    songMetadata,
    pendingSongV2Write,
    contentOwner,
  }: {
    baselineSong: DBItem;
    arrangements: Arrangment[];
    selectedArrangement: number;
    songMetadata?: SongMetadata;
    pendingSongV2Write?: SongV2WriteResumeRecord;
    contentOwner?: ItemContentOwner | null;
  }) => {
    if (!canEditRef.current) {
      throw new Error("Your editing access changed. Your local draft is still available on this device.");
    }
    if (!db) throw new Error("The song library is not available. Try again.");
    const ownerAtStart = getActiveContentDatabaseOwner();
    const boundOwner = songOwnerBindingRef.current;
    if (!sameContentOwner(contentOwner ?? null, ownerAtStart) || !boundOwner || boundOwner.songId !== song._id ||
      boundOwner.db !== db || boundOwner.churchId !== (churchId || "") ||
      !sameContentOwner(boundOwner.owner, ownerAtStart) || persistenceScopeRef.current.db !== db ||
      persistenceScopeRef.current.churchId !== churchId) {
      throw new Error("The song library changed while this editor was open. Keep the draft and reopen the song.");
    }
    const retryOwnerIdentity = getSongLibraryEditOwnerIdentity(ownerAtStart);
    const authorizationGeneration = authorizationStateRef.current.generation;
    const mutationGuard = createSongLibraryEditMutationGuard({
      db,
      owner: ownerAtStart,
      isAuthorized: () => canEditRef.current && persistenceScopeRef.current.db === db &&
        persistenceScopeRef.current.churchId === churchId,
      authorizationGeneration,
      getAuthorizationGeneration: () => authorizationStateRef.current.generation,
    });
    const next: DBItem = {
      ...baselineSong,
      arrangements,
      selectedArrangement,
    };
    if (songMetadata === undefined) next.songMetadata = undefined;
    else next.songMetadata = songMetadata;
    // Keep the exact editor baseline for both storage versions so persistence
    // can distinguish authored intent from changes saved during editing.
    const intentSignature = getSongLibraryEditIntentSignature({ arrangements, selectedArrangement, songMetadata });
    const baselineSignature = getSongLibraryBaselineSignature(baselineSong);
    let saved: DBItem;
    try {
      saved = await saveSongLibraryEdit({
        db,
        desired: next,
        baseline: baselineSong,
        mutationGuard,
        ownerIdentity: retryOwnerIdentity,
        inMemoryRetry: partialLyricsWriteRef.current,
        recoveryRetry: pendingSongV2Write,
      });
      partialLyricsWriteRef.current = null;
    } catch (error) {
      if (hasSongV2PartialEditProgress(error)) {
        partialLyricsWriteRef.current = {
          error,
          intentSignature,
          baselineSignature,
          ownerIdentity: retryOwnerIdentity,
          database: db,
        };
      }
      throw error;
    }
    const activeOwner = getActiveContentDatabaseOwner();
    const ownerStillMatches = sameContentOwner(ownerAtStart, activeOwner) &&
      sameContentOwner(contentOwner ?? null, activeOwner);
    if (!mountedRef.current || persistenceScopeRef.current.db !== db ||
      persistenceScopeRef.current.churchId !== churchId || !ownerStillMatches || !mutationGuard()) return null;
    dispatch(applyItemDocumentChange({ id: saved._id, doc: songToLibraryProjection(saved) }));
    broadcastItemUpdate(saved);
    return saved;
  }, [db, dispatch, churchId, song._id]);

  return (
    <div className="space-y-4" aria-label={`Song details for ${song.name}`}>
      <div className="flex items-center gap-2">
        <Icon svg={Music} size="sm" className="text-cyan-300" />
        <h3 className="text-base font-semibold text-gray-100">{song.name}</h3>
      </div>
      {canEditSong && !isEditing ? (
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" svg={Pencil} onClick={() => setIsEditingLyrics(true)}>Edit lyrics</Button>
          <Button type="button" variant="secondary" svg={Pencil} onClick={() => setEditing(true)}>Edit details</Button>
        </div>
      ) : null}
      {isEditing ? (
        <section className="rounded-md border border-gray-700 bg-gray-900/60 p-2">
          <ItemDetailsEditorFields
            isOpen
            onClose={() => setEditing(false)}
            itemType="song"
            itemName={song.name}
            songMetadata={song.songMetadata}
            songLinks={song.songLinks}
            songAudio={song.songAudio}
            onUploadSongAudio={uploadSongAudioForEdit}
            onGetSongAudioUrl={getSongAudioUrlForEdit}
            onRemoveSongAudio={removeSongAudioForEdit}
            onSave={handleSave}
            onSaveSuccess={() => setEditing(false)}
            className="gap-2"
          />
        </section>
      ) : null}
      {!isEditing && song.songMetadata ? (
        <dl className="grid gap-x-4 gap-y-1 rounded-md border border-gray-700 bg-gray-900/60 p-3 text-sm sm:grid-cols-[auto_1fr]">
          <dt className="text-gray-400">Artist</dt><dd className="truncate text-gray-100">{song.songMetadata.artistName || "Not specified"}</dd>
          {song.songMetadata.albumName ? <><dt className="text-gray-400">Album</dt><dd className="truncate text-gray-100">{song.songMetadata.albumName}</dd></> : null}
          {song.songMetadata.key ? <><dt className="text-gray-400">Key</dt><dd className="text-gray-100">{song.songMetadata.key}</dd></> : null}
        </dl>
      ) : null}
      {!isEditing && song.songAudio ? <section><h3 className="mb-2 text-sm font-semibold text-white">Reference MP3</h3><SongAudioPlayer audio={song.songAudio} onGetUrl={getSongAudioUrlForEdit} /></section> : null}
      {!isEditing && song.songLinks?.length ? <section><h3 className="mb-2 text-sm font-semibold text-white">Links</h3><div className="space-y-2">{song.songLinks.map((link) => <SongLinkPreview key={link.id} link={link} songId={song._id} artist={song.songMetadata?.artistName} />)}</div></section> : null}
      <section className={isEditing ? "hidden" : undefined}>
        <h3 className="mb-2 text-sm font-semibold text-white">Lyrics and arrangements</h3>
        <SongArrangementSectionsPanel song={song} mode="view" arrangementIndex={arrangementIndex} onArrangementIndexChange={setArrangementIndex} arrangementSelectId="service-plan-song-arrangement" />
      </section>
      <LyricsEditor
        song={song}
        isOpen={isEditingLyrics}
        canEdit={canEditSong}
        onClose={() => setIsEditingLyrics(false)}
        onSaveLyrics={saveLyrics}
      />
    </div>
  );
};

export default ServicePlanSongDetailsPanel;
