import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { CalendarPlus, Pencil } from "lucide-react";
import Drawer from "../Drawer";
import Button from "../Button/Button";
import SongArrangementSectionsPanel from "./SongArrangementSectionsPanel";
import { Arrangment, DBItem, SongAudio, SongMetadata } from "../../types";
import SongAudioPlayer from "../SongAudioPlayer/SongAudioPlayer";
import SongLinkPreview from "../SongLinkPreview/SongLinkPreview";
import { GlobalInfoContext } from "../../context/globalInfo";
import { ControllerInfoContext } from "../../context/controllerInfo";
import {
  deleteSongAudioWithRetry,
  getSongAudioUrl,
  uploadSongAudio,
} from "../../api/auth";
import { useDispatch } from "../../hooks";
import { applyItemDocumentChange } from "../../store/allDocsSlice";
import { broadcastItemUpdate } from "../../store/store";
import { deleteSongAudioBeforeClearingMetadata } from "../../utils/persistSongAudioAttachment";
import { loadSong, saveSong, songToLibraryProjection } from "../../utils/songPersistence";
import { getActiveContentDatabaseOwner } from "../../store/deferredItemMutations";
import {
  getSongLibraryBaselineSignature,
  getSongLibraryEditOwnerIdentity,
  getSongLibraryEditIntentSignature,
  createSongLibraryEditMutationGuard,
  hasSongV2PartialEditProgress,
  saveSongLibraryEdit,
  type PendingSongV2EditRetry,
} from "../../utils/songLibraryEditSave";
import {
  ItemDetailsEditorFields,
  type ItemDetailsSavePayload,
} from "../ItemDetailsModal/ItemDetailsModal";
import LyricsEditor from "../../containers/ItemEditor/LyricsEditor";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  lineTabsListShellClassName,
  lineTabsTriggerClassName,
} from "../ui/tabs";
import { formatItemAuditDate, getItemLibraryAuditDisplay } from "../../utils/itemLibraryPresentation";

type PersistSongPatch = Omit<ItemDetailsSavePayload, "name"> & {
  name?: string;
  songAudioPatch?: SongAudio | null;
};

type ViewSongSectionsDrawerProps = {
  song: DBItem | null;
  isOpen: boolean;
  searchHighlight?: string;
  /** Opens the shared details sheet directly in edit mode for controller entry points. */
  initialMode?: "view" | "edit";
  /** Hides the drawer's editing actions when embedded in a selection-only workflow. */
  allowEditing?: boolean;
  /** Uses the focused Lyrics / Resources / Details layout for standalone browsing. */
  standaloneLibrary?: boolean;
  /** Adds a library song to a selected service plan, independently of song edit access. */
  onAddToServicePlan?: (song: DBItem) => void;
  /** Override persistence when the caller owns the active editor state. */
  onSave?: (payload: ItemDetailsSavePayload) => void | Promise<void>;
  /** Hands lyrics editing to a caller that owns the active song draft. */
  onEditLyrics?: () => void;
  /** Override the default successful-save transition back to read-only details. */
  onSaveSuccess?: () => void;
  onUploadSongAudio?: (file: File) => Promise<void>;
  onGetSongAudioUrl?: (disposition: "inline" | "attachment") => Promise<string>;
  onRemoveSongAudio?: () => Promise<void>;
  onClose: () => void;
};

const ViewSongSectionsDrawer = ({
  song,
  isOpen,
  searchHighlight,
  initialMode = "view",
  allowEditing = true,
  standaloneLibrary = false,
  onAddToServicePlan,
  onSave,
  onEditLyrics,
  onSaveSuccess,
  onUploadSongAudio: onUploadSongAudioOverride,
  onGetSongAudioUrl: onGetSongAudioUrlOverride,
  onRemoveSongAudio: onRemoveSongAudioOverride,
  onClose,
}: ViewSongSectionsDrawerProps) => {
  const dispatch = useDispatch();
  const { db } = useContext(ControllerInfoContext) || {};
  const { churchId, access } = useContext(GlobalInfoContext) || {};
  const persistenceScopeRef = useRef({ db, churchId });
  persistenceScopeRef.current = { db, churchId };
  const mountedRef = useRef(false);
  const partialLyricsWriteRef = useRef<PendingSongV2EditRetry | null>(null);
  const ownerBindingRef = useRef<{
    songId: string;
    db: PouchDB.Database;
    churchId: string;
    owner: NonNullable<ReturnType<typeof getActiveContentDatabaseOwner>>;
  } | null>(null);
  if (!isOpen) {
    ownerBindingRef.current = null;
  } else if ((!ownerBindingRef.current || ownerBindingRef.current.songId !== song?._id) && db && song) {
    const owner = getActiveContentDatabaseOwner();
    if (owner) ownerBindingRef.current = { songId: song._id, db, churchId: churchId || "", owner };
  }
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const [arrangementIndex, setArrangementIndex] = useState(0);
  const [detailsTab, setDetailsTab] = useState<"lyrics" | "resources" | "details">("lyrics");
  const [isEditing, setIsEditing] = useState(false);
  const [isEditingLyrics, setIsEditingLyrics] = useState(false);
  const previousSongIdRef = useRef<string | null>(null);
  const wasOpenRef = useRef(false);
  const canEdit = allowEditing && Boolean(db && (access === "full" || access === "music"));
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;
  const authorizationStateRef = useRef({ allowed: canEdit, generation: 0 });
  if (authorizationStateRef.current.allowed !== canEdit) {
    authorizationStateRef.current = {
      allowed: canEdit,
      generation: authorizationStateRef.current.generation + 1,
    };
  }

  useEffect(() => {
    if (!song) {
      previousSongIdRef.current = null;
      wasOpenRef.current = isOpen;
      return;
    }
    const songChanged = previousSongIdRef.current !== song._id;
    const opening = isOpen && !wasOpenRef.current;
    const lastArrangementIndex = Math.max(0, (song.arrangements?.length ?? 1) - 1);
    if (songChanged || opening) {
      setArrangementIndex(Math.min(Math.max(song.selectedArrangement ?? 0, 0), lastArrangementIndex));
    } else if (song.arrangements?.length === 0) {
      setArrangementIndex(0);
    } else {
      setArrangementIndex((current) => Math.min(Math.max(current, 0), lastArrangementIndex));
    }
    previousSongIdRef.current = song._id;
    wasOpenRef.current = isOpen;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- reset from stable song fields only
  }, [isOpen, song?._id, song?.arrangements?.length, song?.selectedArrangement]);

  useEffect(() => {
    setIsEditing(isOpen && allowEditing && initialMode === "edit");
  }, [allowEditing, initialMode, isOpen, song?._id]);

  useEffect(() => {
    if (isOpen) setDetailsTab("lyrics");
  }, [isOpen, song?._id]);

  useEffect(() => {
    if (!isOpen) {
      setIsEditingLyrics(false);
    }
  }, [isOpen]);

  const persistSongPatch = useCallback(
    async (patch: PersistSongPatch, baselineSong?: DBItem) => {
      if (!db || !song) {
        throw new Error("The song library is not available. Try again.");
      }
      const ownerAtStart = getActiveContentDatabaseOwner();
      const binding = ownerBindingRef.current;
      if (!ownerAtStart || !binding || binding.songId !== song._id || binding.db !== db ||
        binding.churchId !== (churchId || "") || binding.owner.scopeId !== ownerAtStart.scopeId ||
        binding.owner.databaseKey !== ownerAtStart.databaseKey || binding.owner.churchId !== ownerAtStart.churchId ||
        binding.owner.accountId !== ownerAtStart.accountId) {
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
      const existing = baselineSong ?? await loadSong(db, song._id);
      const next: DBItem = { ...existing };
      if (patch.name !== undefined) next.name = patch.name;

      if (patch.songMetadataPatch !== undefined) {
        if (patch.songMetadataPatch === null) {
          next.songMetadata = undefined;
        } else {
          next.songMetadata = patch.songMetadataPatch;
        }
      }
      if (patch.songLinksPatch !== undefined) {
        next.songLinks = patch.songLinksPatch;
      }
      if (patch.songAudioPatch !== undefined) {
        if (patch.songAudioPatch === null) {
          next.songAudio = undefined;
        } else {
          next.songAudio = patch.songAudioPatch;
        }
      }

      const saved = await saveSong(db, next, existing, undefined, undefined, mutationGuard);
      if (!mountedRef.current || persistenceScopeRef.current.db !== db ||
        persistenceScopeRef.current.churchId !== churchId || !mutationGuard()) return;
      dispatch(applyItemDocumentChange({ id: saved._id, doc: songToLibraryProjection(saved) }));
      broadcastItemUpdate(saved);
    },
    [db, dispatch, song, churchId],
  );

  const persistSongLyrics = useCallback(
    async ({
      baselineSong,
      arrangements,
      selectedArrangement,
      songMetadata,
      pendingSongV2Write,
    }: {
      baselineSong: DBItem;
      arrangements: Arrangment[];
      selectedArrangement: number;
      songMetadata?: SongMetadata;
      pendingSongV2Write?: import("../../utils/songV2Writer").SongV2WriteResumeRecord;
    }) => {
      if (!canEditRef.current) {
        throw new Error("Your editing access changed. Your local draft is still available on this device.");
      }
      if (!db || !song) {
        throw new Error("The song library is not available. Try again.");
      }
      const ownerAtStart = getActiveContentDatabaseOwner();
      const binding = ownerBindingRef.current;
      if (!ownerAtStart || !binding || binding.songId !== song._id || binding.db !== db ||
        binding.churchId !== (churchId || "") || binding.owner.scopeId !== ownerAtStart.scopeId ||
        binding.owner.databaseKey !== ownerAtStart.databaseKey || binding.owner.churchId !== ownerAtStart.churchId ||
        binding.owner.accountId !== ownerAtStart.accountId) {
        throw new Error("The song library changed while this editor was open. Keep the draft and reopen the song.");
      }
      const authorizationGeneration = authorizationStateRef.current.generation;
      const ownerIdentity = getSongLibraryEditOwnerIdentity(ownerAtStart);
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
      if (songMetadata === undefined) {
        next.songMetadata = undefined;
      } else {
        next.songMetadata = songMetadata;
      }

      const intentSignature = getSongLibraryEditIntentSignature({ arrangements, selectedArrangement, songMetadata });
      const baselineSignature = getSongLibraryBaselineSignature(baselineSong);
      if (partialLyricsWriteRef.current && partialLyricsWriteRef.current.baselineSignature !== baselineSignature) {
        partialLyricsWriteRef.current = null;
      }
      let saved: DBItem;
      try {
        saved = await saveSongLibraryEdit({
          db,
          desired: next,
          baseline: baselineSong,
          mutationGuard,
          ownerIdentity,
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
            ownerIdentity,
            database: db,
          };
        }
        throw error;
      }
      const activeOwner = getActiveContentDatabaseOwner();
      const sameOwner = ownerAtStart === null
        ? activeOwner === null
        : Boolean(activeOwner && activeOwner.scopeId === ownerAtStart.scopeId &&
          activeOwner.databaseKey === ownerAtStart.databaseKey &&
          activeOwner.churchId === ownerAtStart.churchId &&
          activeOwner.accountId === ownerAtStart.accountId);
      if (!mountedRef.current || persistenceScopeRef.current.db !== db ||
        persistenceScopeRef.current.churchId !== churchId || !sameOwner || !mutationGuard()) return null;
      dispatch(applyItemDocumentChange({ id: saved._id, doc: songToLibraryProjection(saved) }));
      broadcastItemUpdate(saved);
      return saved;
    },
    [db, dispatch, song, churchId],
  );

  const resolveSongAudioUrl = useCallback(
    async (disposition: "inline" | "attachment") => {
      if (!churchId || !song?.songAudio) {
        throw new Error("Sign in to listen to this MP3.");
      }
      const result = await getSongAudioUrl({
        churchId,
        songId: song._id,
        audio: song.songAudio,
        disposition,
      });
      return result.url;
    },
    [churchId, song],
  );

  const attachSongAudio = useCallback(
    async (file: File) => {
      if (!churchId || !db || !song) {
        throw new Error("Sign in to attach an MP3.");
      }
      const loadedSong = await loadSong(db, song._id);
      const baselineSong = loadedSong.docType === "song-v2-root" ? loadedSong : undefined;
      const previousAudio = baselineSong?.songAudio ?? song.songAudio;
      const audio = await uploadSongAudio({
        churchId,
        songId: song._id,
        file,
        previousAudio,
      });
      try {
        await persistSongPatch({
          songAudioPatch: audio,
        }, baselineSong);
      } catch (error) {
        // Replacement uploads reuse the current final key. Keep that object if
        // metadata persistence fails so the existing document stays playable.
        if (!previousAudio || previousAudio.key !== audio.key) {
          try {
            await deleteSongAudioWithRetry({
              churchId,
              songId: song._id,
              audio,
            });
          } catch (cleanupError) {
            console.error("Error cleaning unpersisted song audio:", cleanupError);
          }
        }
        throw error;
      }

      if (previousAudio && previousAudio.key !== audio.key) {
        try {
          await deleteSongAudioWithRetry({
            churchId,
            songId: song._id,
            audio: previousAudio,
          });
        } catch (error) {
          console.error("Error cleaning replaced song audio:", error);
        }
      }
    },
    [churchId, db, persistSongPatch, song],
  );

  const removeSongAudio = useCallback(async () => {
    if (!churchId || !db || !song?.songAudio) return;
    const baselineSong = await loadSong(db, song._id);
    const audio = baselineSong.docType === "song-v2-root"
      ? baselineSong.songAudio ?? song.songAudio
      : song.songAudio;
    if (baselineSong.docType === "song-v2-root") {
      await persistSongPatch({ songAudioPatch: null }, baselineSong);
      try {
        await deleteSongAudioWithRetry({ churchId, songId: song._id, audio });
      } catch (error) {
        console.error("Error cleaning removed song audio:", error);
      }
      return;
    }
    await deleteSongAudioBeforeClearingMetadata({
      deleteAudio: () =>
        deleteSongAudioWithRetry({
          churchId,
          songId: song._id,
          audio,
        }),
      clearMetadata: () =>
        persistSongPatch({
          songAudioPatch: null,
        }),
    });
  }, [churchId, db, persistSongPatch, song]);

  if (!song) {
    return null;
  }

  const metadata = song.songMetadata;
  const artistLabel = metadata?.artistName?.trim();
  const versionLabel = metadata?.trackName?.trim() &&
    metadata.trackName.trim().toLocaleLowerCase() !== song.name.trim().toLocaleLowerCase()
    ? metadata.trackName.trim()
    : "";
  const subtitle = [artistLabel, versionLabel].filter(Boolean).join(" · ");
  const audit = getItemLibraryAuditDisplay(song);
  const metadataRows: [string, string][] = [
    ["Artist", metadata?.artistName],
    ["Version", metadata?.trackName],
    ["Album", metadata?.albumName],
    ["Key", metadata?.key],
    ["Authors", metadata?.authors],
    ["CCLI", metadata?.ccliSongNumber],
    ["Copyright", metadata?.copyright],
    ["Publisher", metadata?.publisher],
    ["Lyrics source", metadata?.source],
    ["Imported", metadata?.importedAt ? formatItemAuditDate(metadata.importedAt) : ""],
    ["Last updated", song.updatedAt ? audit.updatedAt : ""],
    ["Updated by", song.updatedBy ? audit.updatedBy : ""],
  ].flatMap(([label, value]) => value?.trim()
    ? [[label, value.trim()] as [string, string]]
    : []);
  const resourcesAvailable = Boolean(song.songAudio || song.songLinks?.length);
  const resourcesContent = (
    <div className="space-y-4">
      {canEdit ? (
        <div className="flex justify-end">
          <Button type="button" variant="secondary" svg={Pencil} onClick={() => setIsEditing(true)}>
            Manage resources
          </Button>
        </div>
      ) : null}
      {song.songAudio ? (
        <section aria-label="Reference audio">
          <h3 className="mb-2 text-sm font-semibold text-white">Reference audio</h3>
          <SongAudioPlayer audio={song.songAudio} onGetUrl={resolveSongAudioUrl} />
        </section>
      ) : null}
      {song.songLinks?.length ? (
        <section aria-label="Song links">
          <h3 className="mb-2 text-sm font-semibold text-white">Links and attachments</h3>
          <ul className="space-y-2">
            {song.songLinks.map((link) => (
              <li key={link.id}><SongLinkPreview link={link} songId={song._id} artist={song.songMetadata?.artistName} /></li>
            ))}
          </ul>
        </section>
      ) : null}
      {!resourcesAvailable ? (
        <p className="rounded-md border border-gray-700 bg-gray-900/60 px-3 py-4 text-sm text-gray-400">
          No resources have been added to this song yet.
        </p>
      ) : null}
    </div>
  );
  const legacyMetadataAndResources = (
    <section className="shrink-0 space-y-3" aria-label="Song resources">
      {song.songMetadata ? (
        <dl className="grid gap-x-4 gap-y-1 rounded-md border border-gray-700 bg-gray-900/60 p-3 text-sm sm:grid-cols-[auto_1fr]">
          <dt className="text-gray-400">Artist</dt>
          <dd className="min-w-0 truncate text-gray-100">
            {song.songMetadata.artistName || "Not specified"}
          </dd>
          {song.songMetadata.albumName ? (
            <>
              <dt className="text-gray-400">Album</dt>
              <dd className="min-w-0 truncate text-gray-100">{song.songMetadata.albumName}</dd>
            </>
          ) : null}
          {song.songMetadata.key ? (
            <>
              <dt className="text-gray-400">Key</dt>
              <dd className="min-w-0 truncate text-gray-100">{song.songMetadata.key}</dd>
            </>
          ) : null}
        </dl>
      ) : null}
      {song.songAudio ? (
        <div>
          <h3 className="mb-1 text-sm font-semibold text-white">Reference MP3</h3>
          <SongAudioPlayer audio={song.songAudio} onGetUrl={resolveSongAudioUrl} />
        </div>
      ) : null}
      {song.songLinks?.length ? (
        <div>
          <h3 className="mb-1 text-sm font-semibold text-white">Links</h3>
          <ul className="space-y-2">
            {song.songLinks.map((link) => <li key={link.id}><SongLinkPreview link={link} songId={song._id} artist={song.songMetadata?.artistName} /></li>)}
          </ul>
        </div>
      ) : null}
    </section>
  );
  const lyricsPanel = (
    <SongArrangementSectionsPanel
      song={song}
      mode="view"
      scrollMode="page"
      arrangementIndex={arrangementIndex}
      onArrangementIndexChange={setArrangementIndex}
      searchHighlight={searchHighlight}
      arrangementSelectId="library-view-song-arrangement"
    />
  );

  return (
    <>
      <Drawer
        isOpen={isOpen && !isEditingLyrics}
        onClose={onClose}
        title={standaloneLibrary ? "Song details" : `Song details — ${song.name}`}
        size="lg"
        position="right"
        contentClassName="scrollbar-variable min-h-0 flex-1 overflow-y-auto"
        contentPadding="p-0"
      >
        <div className="flex flex-col gap-4 p-4">
          {isEditing ? (
            <section className="shrink-0 rounded-md border border-gray-700 bg-gray-900/60 p-3">
              <ItemDetailsEditorFields
                isOpen={isEditing}
                onClose={() => setIsEditing(false)}
                itemType="song"
                itemName={song.name}
                songMetadata={song.songMetadata}
                songLinks={song.songLinks}
                songAudio={song.songAudio}
                onUploadSongAudio={onUploadSongAudioOverride ?? attachSongAudio}
                onGetSongAudioUrl={onGetSongAudioUrlOverride ?? resolveSongAudioUrl}
                onRemoveSongAudio={onRemoveSongAudioOverride ?? removeSongAudio}
                onSave={onSave ?? persistSongPatch}
                onSaveSuccess={onSaveSuccess ?? (() => setIsEditing(false))}
              />
            </section>
          ) : standaloneLibrary ? (
            <>
              <header className="shrink-0 space-y-2">
                <div className="space-y-0.5">
                  <h2 className="break-words text-xl font-semibold text-white">{song.name}</h2>
                  {subtitle ? <p className="break-words text-sm text-gray-400">{subtitle}</p> : null}
                </div>
                <div className="flex flex-wrap gap-2">
                  {onAddToServicePlan ? (
                    <Button
                      type="button"
                      variant="primary"
                      svg={CalendarPlus}
                      onClick={() => onAddToServicePlan(song)}
                    >
                      Add to service plan
                    </Button>
                  ) : null}
                  {canEdit ? (
                    <Button
                      type="button"
                      variant="secondary"
                      svg={Pencil}
                      onClick={() => onEditLyrics ? onEditLyrics() : setIsEditingLyrics(true)}
                    >
                      Edit lyrics
                    </Button>
                  ) : null}
                </div>
              </header>
              <Tabs
                value={detailsTab}
                onValueChange={(value) => setDetailsTab(value as typeof detailsTab)}
                className="min-h-0"
              >
                <TabsList variant="line" aria-label="Song detail sections" className={`${lineTabsListShellClassName} sticky top-0 z-10 bg-gray-800`}>
                  <TabsTrigger value="lyrics" className={lineTabsTriggerClassName}>Lyrics</TabsTrigger>
                  <TabsTrigger value="resources" className={lineTabsTriggerClassName}>Resources</TabsTrigger>
                  <TabsTrigger value="details" className={lineTabsTriggerClassName}>Details</TabsTrigger>
                </TabsList>
                <TabsContent value="lyrics" className="mt-4">
                  {lyricsPanel}
                </TabsContent>
                <TabsContent value="resources" className="mt-4">
                  {resourcesContent}
                </TabsContent>
                <TabsContent value="details" className="mt-4 space-y-4">
                  {canEdit ? (
                    <div className="flex justify-end">
                      <Button type="button" variant="secondary" svg={Pencil} onClick={() => setIsEditing(true)}>
                        Edit details
                      </Button>
                    </div>
                  ) : null}
                  {metadataRows.length ? (
                    <dl className="grid gap-x-4 gap-y-2 rounded-md border border-gray-700 bg-gray-900/60 p-3 text-sm sm:grid-cols-[minmax(7rem,auto)_1fr]">
                      {metadataRows.map(([label, value]) => (
                        <div key={label} className="contents">
                          <dt className="text-gray-400">{label}</dt>
                          <dd className="min-w-0 whitespace-pre-wrap break-words text-gray-100">{value}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : (
                    <p className="rounded-md border border-gray-700 bg-gray-900/60 px-3 py-4 text-sm text-gray-400">
                      No additional song details are available.
                    </p>
                  )}
                </TabsContent>
              </Tabs>
            </>
          ) : (
            <>
              {canEdit ? (
                <div className="flex shrink-0 flex-col gap-2 sm:flex-row sm:justify-end">
                  <Button type="button" variant="secondary" svg={Pencil} className="w-full sm:w-auto" onClick={() => onEditLyrics ? onEditLyrics() : setIsEditingLyrics(true)}>
                    Edit lyrics
                  </Button>
                  <Button type="button" variant="secondary" svg={Pencil} className="w-full sm:w-auto" onClick={() => setIsEditing(true)}>
                    Edit details
                  </Button>
                </div>
              ) : null}
              {legacyMetadataAndResources}
              <h3 className="shrink-0 text-sm font-semibold text-white">Lyrics and arrangements</h3>
              {lyricsPanel}
            </>
          )}
        </div>
      </Drawer>
      <LyricsEditor
        song={song}
        isOpen={isEditingLyrics}
        canEdit={canEdit}
        onClose={() => setIsEditingLyrics(false)}
        onSaveLyrics={persistSongLyrics}
      />
    </>
  );
};

export default ViewSongSectionsDrawer;
