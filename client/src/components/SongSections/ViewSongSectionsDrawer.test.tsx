import { applyItemDocumentChange } from "../../store/allDocsSlice";
import { configureStore } from "@reduxjs/toolkit";
import type { ComponentProps } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider, useSelector } from "react-redux";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { GlobalInfoContext } from "../../context/globalInfo";
import allDocsReducer from "../../store/allDocsSlice";
import itemLibraryUiReducer from "../../store/itemLibraryUiSlice";
import {
  createMockControllerContext,
  createMockGlobalContext,
  createMockPouchDB,
} from "../../test/mocks";
import type { DBItem } from "../../types";
import {
  getActiveContentDatabaseOwner,
  getContentDatabaseForOwner,
  setActiveContentDatabase,
} from "../../store/deferredItemMutations";
import { deleteSongAudioWithRetry, uploadSongAudio } from "../../api/auth";
import * as songPersistence from "../../utils/songPersistence";
import * as appStore from "../../store/store";
import type LyricsEditor from "../../containers/ItemEditor/LyricsEditor";
import { RehearsalPlaybackProvider } from "../RehearsalPlayer/RehearsalPlaybackContext";
import ServicePlanSongDetailsPanel from "../../pages/Services/ServicePlanSongDetailsPanel";
import ViewSongSectionsDrawer from "./ViewSongSectionsDrawer";

jest.mock("../../api/auth", () => ({
  deleteSongAudioWithRetry: jest.fn(),
  getSongAudioUrl: jest.fn(),
  uploadSongAudio: jest.fn(),
}));

jest.mock("../../containers/ItemEditor/LyricsEditor", () => ({
  __esModule: true,
  default: ({
    song,
    isOpen,
    onClose,
    onSaveLyrics,
  }: ComponentProps<typeof LyricsEditor>) =>
    isOpen && song ? (
      <div role="dialog" aria-label="Lyrics editor">
        <button type="button" onClick={() => onSaveLyrics?.({
          baselineSong: song,
          arrangements: song.arrangements,
          selectedArrangement: song.selectedArrangement ?? 0,
          songMetadata: song.songMetadata,
          contentOwner: getActiveContentDatabaseOwner(),
        })}>
          Save lyrics
        </button>
        <button type="button" onClick={onClose}>
          Close lyrics editor
        </button>
      </div>
    ) : null,
}));

const mockDeleteSongAudio = jest.mocked(deleteSongAudioWithRetry);
const mockUploadSongAudio = jest.mocked(uploadSongAudio);

const activateContentDatabase = (
  db: ReturnType<typeof createMockPouchDB>,
  churchId = "church-1",
  accountId = "test-user-id",
) => setActiveContentDatabase({
  scopeId: JSON.stringify([churchId, accountId, "test", db.name]),
  databaseKey: "test",
  churchId,
  accountId,
}, db);

const StoreBackedDrawer = ({
  song,
  standaloneLibrary,
  onAddToServicePlan,
}: {
  song: DBItem;
  standaloneLibrary?: boolean;
  onAddToServicePlan?: (song: DBItem) => void;
}) => {
  const currentSong = useSelector(
    (state: { allDocs: { allSongDocs: DBItem[] } }) =>
      state.allDocs.allSongDocs.find((item) => item._id === song._id) ?? song,
  );
  return (
    <ViewSongSectionsDrawer
      song={currentSong}
      isOpen
      onClose={jest.fn()}
      standaloneLibrary={standaloneLibrary}
      onAddToServicePlan={onAddToServicePlan}
    />
  );
};
const getLegacySong = (document: DBItem = song) => jest.fn(async (id: string) => {
  if (id === document._id) return { ...document, _rev: document._rev ?? "1-old" };
  throw Object.assign(new Error(`missing ${id}`), { status: 404, name: "not_found" });
});

const song = {
  _id: "song-1",
  name: "Living Hope",
  type: "song",
  selectedArrangement: 0,
  arrangements: [
    {
      id: "arrangement-1",
      name: "Default",
      formattedLyrics: [
        {
          id: "verse-1",
          type: "Verse",
          name: "Verse 1",
          words: "How great the chasm",
          slideSpan: 1,
        },
      ],
      songOrder: [{ id: "verse-1", name: "Verse 1" }],
      slides: [],
    },
  ],
  slides: [],
  shouldSendTo: { projector: true, monitor: true, stream: true },
  songMetadata: {
    source: "manual",
    trackName: "Living Hope",
    artistName: "Phil Wickham",
    albumName: "Living Hope",
    key: "A",
    importedAt: "2026-08-06T12:00:00.000Z",
  },
  songAudio: {
    id: "reference",
    key: "churches/church-1/songs/song-1/reference.mp3",
    fileName: "living-hope-reference.mp3",
    contentType: "audio/mpeg",
    sizeBytes: 3 * 1024 * 1024,
    uploadedAt: "2026-08-06T12:00:00.000Z",
  },
  songLinks: [
    { id: "link-1", label: "Tutorial", url: "https://example.com/tutorial" },
  ],
} as DBItem;

const renderDrawer = ({
  access = "full",
  db = createMockPouchDB(),
  drawerSong = song,
  standaloneLibrary = false,
  onAddToServicePlan,
}: {
  access?: "full" | "music" | "view";
  db?: ReturnType<typeof createMockPouchDB>;
  drawerSong?: DBItem;
  standaloneLibrary?: boolean;
  onAddToServicePlan?: (song: DBItem) => void;
} = {}) => {
  activateContentDatabase(db);
  const activeOwner = getActiveContentDatabaseOwner();
  if (!activeOwner || getContentDatabaseForOwner(activeOwner) !== db) {
    throw new Error("The drawer test did not activate its content database owner.");
  }
  const store = configureStore({
    reducer: {
      allDocs: allDocsReducer,
      itemLibraryUi: itemLibraryUiReducer,
    },
  });
  const originalPut = db.put;
  db.put = jest.fn(async (doc: any) => {
    const result = await originalPut(doc);
    store.dispatch(applyItemDocumentChange({ id: doc._id, doc: { ...doc, _rev: result.rev } }));
    return result;
  }) as typeof db.put;
  const view = render(
    <Provider store={store}>
      <ControllerInfoContext.Provider
        value={createMockControllerContext({ db }) as never}
      >
        <GlobalInfoContext.Provider
          value={createMockGlobalContext({ access }) as never}
        >
          <RehearsalPlaybackProvider>
            <StoreBackedDrawer
              song={drawerSong}
              standaloneLibrary={standaloneLibrary}
              onAddToServicePlan={onAddToServicePlan}
            />
          </RehearsalPlaybackProvider>
        </GlobalInfoContext.Provider>
      </ControllerInfoContext.Provider>
    </Provider>,
  );
  return { store, ...view };
};

describe("ViewSongSectionsDrawer", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDeleteSongAudio.mockResolvedValue({ success: true });
  });

  afterEach(() => {
    setActiveContentDatabase(null);
  });

  it.each(["drawer", "service plan"].flatMap((entry) =>
    ["lyrics", "details"].flatMap((operation) =>
      ["unchanged", "church", "database", "church and database", "unmount"].map((transition) => [entry, operation, transition]),
    ),
  ))(
    "scopes pending save publication in %s for %s after %s",
    async (entry, operation, transition) => {
      const user = userEvent.setup();
      const db = createMockPouchDB();
      const nextDb = transition.includes("database") ? createMockPouchDB() : db;
      const nextChurchId = transition.includes("church") ? "church-2" : "church-1";
      const store = configureStore({
        reducer: { allDocs: allDocsReducer, itemLibraryUi: itemLibraryUiReducer },
      });
      let resolveSave!: (saved: DBItem) => void;
      const save = jest.spyOn(songPersistence, "saveSong").mockReturnValue(
        new Promise<DBItem>((resolve) => { resolveSave = resolve; }),
      );
      const broadcast = jest.spyOn(appStore, "broadcastItemUpdate").mockImplementation(() => {});
      const load = jest.spyOn(songPersistence, "loadSong").mockResolvedValue(song);
      const scopedDrawer = (activeDb: typeof db, churchId: string, activeSong = song) => (
        <Provider store={store}>
          <ControllerInfoContext.Provider value={createMockControllerContext({ db: activeDb }) as never}>
            <GlobalInfoContext.Provider value={createMockGlobalContext({ churchId, access: "full" }) as never}>
              <RehearsalPlaybackProvider>
                {entry === "drawer" ? (
                  <ViewSongSectionsDrawer song={activeSong} isOpen onClose={jest.fn()} />
                ) : <ServicePlanSongDetailsPanel song={activeSong} canEdit />}
              </RehearsalPlaybackProvider>
            </GlobalInfoContext.Provider>
          </ControllerInfoContext.Provider>
        </Provider>
      );
      try {
        activateContentDatabase(db);
        expect(getActiveContentDatabaseOwner()).not.toBeNull();
        expect(getContentDatabaseForOwner(getActiveContentDatabaseOwner()!)).toBe(db);
        const view = render(scopedDrawer(db, "church-1"));
        await user.click(screen.getByRole("button", { name: `Edit ${operation}` }));
        if (operation === "details") await user.type(screen.getByLabelText(/Artist/i), " and team");
        activateContentDatabase(db);
        expect(getActiveContentDatabaseOwner()).not.toBeNull();
        await user.click(screen.getByRole("button", { name: operation === "lyrics" ? "Save lyrics" : "Save" }));
        expect(save).toHaveBeenCalledTimes(1);
        expect(save).toHaveBeenCalledWith(
          db,
          expect.objectContaining({ _id: song._id, name: song.name }),
          song,
          undefined,
          undefined,
          expect.any(Function),
        );
        expect(store.getState().allDocs.allSongDocs).toEqual([]);
        expect(broadcast).not.toHaveBeenCalled();

        // Use the same document ID in the successor scope to expose overwrites.
        const activeSong = transition === "unchanged" ? song : { ...song, name: "Church B song" };
        act(() => { store.dispatch(applyItemDocumentChange({ id: song._id, doc: activeSong })); });
        if (transition === "unmount") view.unmount();
        else {
          activateContentDatabase(nextDb, nextChurchId);
          view.rerender(scopedDrawer(nextDb, nextChurchId, activeSong));
        }
        const activeDocs = store.getState().allDocs.allSongDocs;

        const saved = { ...song, _rev: "2-lyrics" };
        await act(async () => { resolveSave(saved); });
        const shouldPublish = transition === "unchanged";
        expect(store.getState().allDocs.allSongDocs).toEqual(
          shouldPublish ? [expect.objectContaining({ _id: song._id, _rev: "2-lyrics", name: song.name })] : activeDocs,
        );
        expect(broadcast.mock.calls).toEqual(shouldPublish ? [[saved]] : []);
        expect(save).toHaveBeenCalledTimes(1);
        expect(nextDb.put).not.toHaveBeenCalled();
      } finally {
        save.mockRestore();
        broadcast.mockRestore();
        load.mockRestore();
      }
    },
  );

  it("shows song resources above lyrics and arrangements", () => {
    renderDrawer();

    expect(
      screen.getByRole("heading", { name: "Song details — Living Hope" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Phil Wickham")).toBeInTheDocument();
    expect(screen.getByText("A")).toBeInTheDocument();
    expect(screen.getByText("living-hope-reference.mp3")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Tutorial" })).toHaveAttribute(
      "href",
      "https://example.com/tutorial",
    );
    expect(screen.getByText("Lyrics and arrangements")).toBeInTheDocument();
    expect(screen.getByText("Verse 1")).toBeInTheDocument();
  });

  it("keeps arrangement browsing local while open, resets from the active song on reopen, and clamps deleted arrangements", async () => {
    const user = userEvent.setup();
    const db = createMockPouchDB();
    activateContentDatabase(db);
    const store = configureStore({
      reducer: { allDocs: allDocsReducer, itemLibraryUi: itemLibraryUiReducer },
    });
    const arrangedSong: DBItem = {
      ...song,
      arrangements: [
        { id: "default", name: "Default", formattedLyrics: [{ id: "d", type: "Verse", name: "Default verse", words: "Default words", slideSpan: 1 }], songOrder: [], slides: [] },
        { id: "acoustic", name: "Acoustic", formattedLyrics: [{ id: "a", type: "Verse", name: "Acoustic verse", words: "Acoustic words", slideSpan: 1 }], songOrder: [], slides: [] },
        { id: "live", name: "Live", formattedLyrics: [{ id: "l", type: "Verse", name: "Live verse", words: "Live words", slideSpan: 1 }], songOrder: [], slides: [] },
      ],
    };
    const drawerView = (activeSong: DBItem, isOpen: boolean) => (
      <Provider store={store}>
        <ControllerInfoContext.Provider value={createMockControllerContext({ db }) as never}>
          <GlobalInfoContext.Provider value={createMockGlobalContext({ access: "full" }) as never}>
            <RehearsalPlaybackProvider>
              <ViewSongSectionsDrawer song={activeSong} isOpen={isOpen} onClose={jest.fn()} />
            </RehearsalPlaybackProvider>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>
    );
    const view = render(drawerView(arrangedSong, true));

    const arrangementSelect = () => screen.getByRole("combobox");
    await user.click(arrangementSelect());
    await user.click(screen.getByRole("option", { name: "Acoustic" }));
    expect(screen.getByText("Acoustic words")).toBeInTheDocument();

    const controllerChangedSong = { ...arrangedSong, selectedArrangement: 2 };
    view.rerender(drawerView(controllerChangedSong, true));
    expect(arrangementSelect()).toHaveTextContent("Acoustic");
    expect(screen.getByText("Acoustic words")).toBeInTheDocument();

    const reducedSong = { ...controllerChangedSong, arrangements: [arrangedSong.arrangements[0]] };
    view.rerender(drawerView(reducedSong, true));
    expect(arrangementSelect()).toHaveTextContent("Default");
    expect(screen.getByText("Default words")).toBeInTheDocument();

    view.rerender(drawerView(controllerChangedSong, false));
    view.rerender(drawerView(controllerChangedSong, true));
    expect(arrangementSelect()).toHaveTextContent("Live");
    expect(screen.getByText("Live words")).toBeInTheDocument();
  });

  it("shows focused Lyrics, Resources, and Details tabs with an independent plan action", async () => {
    const user = userEvent.setup();
    const onAddToServicePlan = jest.fn();
    renderDrawer({ standaloneLibrary: true, access: "view", onAddToServicePlan });

    expect(screen.getByRole("heading", { name: "Song details" })).toBeInTheDocument();
    expect(screen.getByRole("tablist", { name: "Song detail sections" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Lyrics" })).toHaveAttribute("data-state", "active");
    expect(screen.getByText("How great the chasm")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add to service plan" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit lyrics" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add to service plan" }));
    expect(onAddToServicePlan).toHaveBeenCalledWith(song);

    await user.click(screen.getByRole("tab", { name: "Resources" }));
    expect(screen.getByRole("tab", { name: "Resources" })).toHaveAttribute("data-state", "active");
    expect(screen.getByText("living-hope-reference.mp3")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Tutorial" })).toHaveAttribute("href", "https://example.com/tutorial");

    await user.click(screen.getByRole("tab", { name: "Details" }));
    expect(screen.getByRole("tab", { name: "Details" })).toHaveAttribute("data-state", "active");
    const detailsPanel = screen.getByRole("tabpanel");
    expect(within(detailsPanel).getByText("Artist")).toBeInTheDocument();
    expect(within(detailsPanel).getByText("Phil Wickham")).toBeInTheDocument();
    expect(within(detailsPanel).getByText("Key")).toBeInTheDocument();
    expect(within(detailsPanel).getByText("A")).toBeInTheDocument();
  });

  it("hides the song details sheet while the lyrics editor is open", () => {
    renderDrawer();

    fireEvent.click(screen.getByRole("button", { name: "Edit lyrics" }));

    expect(
      screen.queryByRole("heading", { name: "Song details — Living Hope" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: "Lyrics editor" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Close lyrics editor" }));

    expect(
      screen.getByRole("heading", { name: "Song details — Living Hope" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Lyrics editor" }),
    ).not.toBeInTheDocument();
  });

  it("saves the same song details available from the controller editor", async () => {
    const get = getLegacySong();
    const put = jest.fn().mockResolvedValue({ ok: true, id: song._id, rev: "2-new" });
    const db = createMockPouchDB({ get, put });
    const { store } = renderDrawer({ db });

    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
    expect(screen.getByRole("button", { name: "Replace" })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Song name/i), {
      target: { value: "Living Hope (Acoustic)" },
    });
    fireEvent.change(screen.getByLabelText(/Artist/i), {
      target: { value: "Phil Wickham and team" },
    });
    fireEvent.change(screen.getByLabelText(/Key/i), {
      target: { value: "G" },
    });
    activateContentDatabase(db);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(put).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: "song-1",
          _rev: "1-old",
          name: "Living Hope (Acoustic)",
          songMetadata: expect.objectContaining({
            artistName: "Phil Wickham and team",
            key: "G",
          }),
          songLinks: song.songLinks,
          songAudio: song.songAudio,
        }),
      );
    });
    expect(store.getState().allDocs.allSongDocs[0]).toEqual(
      expect.objectContaining({
        _id: "song-1",
        _rev: "2-new",
        name: "Living Hope (Acoustic)",
      }),
    );
    expect(
      await screen.findByRole("heading", {
        name: "Song details — Living Hope (Acoustic)",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText("Phil Wickham and team")).toBeInTheDocument();
    expect(screen.getByText("G")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit details" })).toBeInTheDocument();
    expect(screen.queryByLabelText(/Song name/i)).not.toBeInTheDocument();
  });

  it("keeps the details drawer read-only for view access", () => {
    renderDrawer({ access: "view" });

    expect(
      screen.queryByRole("button", { name: "Edit details" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Phil Wickham")).toBeInTheDocument();
  });

  it("opens edit details for songs that have no saved links", () => {
    const songWithoutLinks = { ...song, songLinks: undefined };
    renderDrawer({ drawerSong: songWithoutLinks });

    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));

    expect(screen.getByLabelText(/Song name/i)).toHaveValue("Living Hope");
    expect(screen.getByRole("button", { name: "Add link" })).toBeInTheDocument();
  });

  it("keeps MP3 metadata available when storage deletion fails", async () => {
    const put = jest.fn();
    const db = createMockPouchDB({
      get: getLegacySong(),
      put,
    });
    mockDeleteSongAudio.mockRejectedValue(new Error("R2 is unavailable."));
    renderDrawer({ db });

    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove MP3" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "R2 is unavailable.",
    );
    expect(mockDeleteSongAudio).toHaveBeenCalledWith({
      churchId: "church-1",
      songId: "song-1",
      audio: song.songAudio,
    });
    expect(put).not.toHaveBeenCalled();
    expect(screen.getByText("living-hope-reference.mp3")).toBeInTheDocument();
  });

  it("does not delete the overwritten attachment when replacement metadata fails to persist", async () => {
    const replacementAudio = {
      ...song.songAudio!,
      fileName: "replacement.mp3",
      sizeBytes: 4 * 1024 * 1024,
      uploadedAt: "2026-08-09T12:00:00.000Z",
    };
    mockUploadSongAudio.mockResolvedValue(replacementAudio);
    const db = createMockPouchDB({
      get: getLegacySong(),
      put: jest.fn().mockRejectedValue(new Error("Database unavailable.")),
    });
    renderDrawer({ db });

    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
    fireEvent.change(screen.getByLabelText("Choose MP3"), {
      target: {
        files: [
          new File([new Uint8Array([1, 2, 3])], "replacement.mp3", {
            type: "audio/mpeg",
          }),
        ],
      },
    });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Database unavailable.",
    );
    expect(mockUploadSongAudio).toHaveBeenCalledWith({
      churchId: "church-1",
      songId: "song-1",
      file: expect.any(File),
      previousAudio: song.songAudio,
    });
    expect(mockDeleteSongAudio).not.toHaveBeenCalled();
  });

  it.each(["attach", "remove"])("preserves a concurrent rename and lyrics during an audio-only %s", async (operation) => {
    const remote = { ...song, _rev: "2-remote", name: "Remote renamed song", arrangements: [] };
    const replacementAudio = {
      ...song.songAudio!,
      id: "reference-replacement",
      key: "churches/church-1/songs/song-1/reference-replacement.mp3",
      fileName: "replacement-reference.mp3",
    };
    const put = jest.fn().mockResolvedValue({ rev: "3-audio" });
    const db = createMockPouchDB({ get: getLegacySong(remote), put });
    mockUploadSongAudio.mockResolvedValue(replacementAudio);
    renderDrawer({ db });
    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
    if (operation === "remove") {
      fireEvent.click(screen.getByRole("button", { name: "Remove" }));
      fireEvent.click(screen.getByRole("button", { name: "Remove MP3" }));
    } else {
      fireEvent.change(screen.getByLabelText("Choose MP3"), { target: { files: [new File(["mp3"], "reference.mp3", { type: "audio/mpeg" })] } });
    }
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put).toHaveBeenCalledWith(expect.objectContaining({
      name: "Remote renamed song",
      arrangements: [],
      _rev: "2-remote",
      ...(operation === "attach" ? { songAudio: replacementAudio } : {}),
    }));
    expect(put.mock.calls[0][0].songAudio).toBe(
      operation === "attach" ? replacementAudio : undefined,
    );
  });

  it("finishes an audio write on the original database while the shared cache stays current after the drawer unmounts", async () => {
    let resolveUpload!: (value: NonNullable<DBItem["songAudio"]>) => void;
    const replacementAudio = {
      ...song.songAudio!,
      id: "reference-replacement",
      key: "churches/church-1/songs/song-1/reference-replacement.mp3",
      fileName: "replacement-reference.mp3",
    };
    mockUploadSongAudio.mockReturnValue(new Promise((resolve) => { resolveUpload = resolve; }));
    const db = createMockPouchDB({ get: getLegacySong({ ...song, _rev: "1-old" }), put: jest.fn().mockResolvedValue({ rev: "2-audio" }) });
    const { unmount, store } = renderDrawer({ db });
    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
    fireEvent.change(screen.getByLabelText("Choose MP3"), { target: { files: [new File(["mp3"], "reference.mp3", { type: "audio/mpeg" })] } });
    unmount();
    await act(async () => { resolveUpload(replacementAudio); });
    expect(db.put).toHaveBeenCalledWith(expect.objectContaining({ _id: "song-1" }));
    expect(store.getState().allDocs.allSongDocs[0]).toMatchObject({ _id: "song-1", _rev: "2-audio", songAudio: replacementAudio });
  });

  it("clears MP3 metadata only after storage deletion succeeds", async () => {
    const operations: string[] = [];
    mockDeleteSongAudio.mockImplementation(async () => {
      operations.push("delete");
      return { success: true };
    });
    const db = createMockPouchDB({
      get: getLegacySong(),
      put: jest.fn().mockImplementation(async () => {
        operations.push("persist");
        return { ok: true, id: song._id, rev: "2-new" };
      }),
    });
    renderDrawer({ db });

    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove MP3" }));

    await waitFor(() => expect(operations).toEqual(["delete", "persist"]));
  });
  it("attaches and removes v2 audio through targeted root saves", async () => {
    const baseline = { ...song, name: "Fresh name from another device", docType: "song-v2-root" as const };
    const replacementAudio = { ...song.songAudio!, id: "replacement", key: "replacement.mp3" };
    const operations: string[] = [];
    jest.spyOn(songPersistence, "loadSong").mockResolvedValue(baseline);
    jest.spyOn(songPersistence, "saveSong").mockImplementation(async (_db, desired) => {
      operations.push("persist");
      return { ...baseline, songAudio: desired.songAudio };
    });
    mockUploadSongAudio.mockResolvedValue(replacementAudio);
    mockDeleteSongAudio.mockImplementation(async () => {
      operations.push("delete");
      return { success: true };
    });
    const db = createMockPouchDB();
    renderDrawer({ db, drawerSong: song });
    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
    activateContentDatabase(db);
    fireEvent.change(screen.getByLabelText("Choose MP3"), {
      target: { files: [new File([new Uint8Array([1])], "replacement.mp3", { type: "audio/mpeg" })] },
    });
    await waitFor(() => expect(songPersistence.saveSong).toHaveBeenCalledTimes(1));
    expect(songPersistence.saveSong).toHaveBeenNthCalledWith(1, expect.anything(), expect.objectContaining({
      name: "Fresh name from another device",
      songAudio: replacementAudio,
    }), baseline, undefined, undefined, expect.any(Function));
    expect(mockUploadSongAudio).toHaveBeenCalledTimes(1);
    expect(operations).toEqual(["persist", "delete"]);
    activateContentDatabase(db);
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove MP3" }));
    await waitFor(() => expect(songPersistence.saveSong).toHaveBeenCalledTimes(2));
    expect(operations.slice(-2)).toEqual(["persist", "delete"]);
  });

  it("cleans a new upload after a v2 root conflict and keeps the previous object", async () => {
    const baseline = { ...song, docType: "song-v2-root" as const };
    const replacementAudio = { ...song.songAudio!, id: "replacement", key: "replacement.mp3" };
    jest.spyOn(songPersistence, "loadSong").mockResolvedValue(baseline);
    jest.spyOn(songPersistence, "saveSong").mockRejectedValue(Object.assign(new Error("Song root changed"), { status: 409 }));
    mockUploadSongAudio.mockResolvedValue(replacementAudio);
    mockDeleteSongAudio.mockResolvedValue({ success: true });
    renderDrawer({ drawerSong: baseline });
    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
    fireEvent.change(screen.getByLabelText("Choose MP3"), {
      target: { files: [new File([new Uint8Array([1])], "replacement.mp3", { type: "audio/mpeg" })] },
    });

    expect(await screen.findByRole("alert")).toHaveTextContent("Song root changed");
    expect(mockDeleteSongAudio).toHaveBeenCalledTimes(1);
    expect(mockDeleteSongAudio).toHaveBeenCalledWith({
      churchId: "church-1", songId: song._id, audio: replacementAudio,
    });
    expect(mockDeleteSongAudio).not.toHaveBeenCalledWith(expect.objectContaining({ audio: song.songAudio }));
  });

});
