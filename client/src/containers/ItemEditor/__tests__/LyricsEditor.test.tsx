import { StrictMode, act } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ToastData } from "../../../components/Toast/ToastContainer";
import LyricsEditor from "../LyricsEditor";
import { ToastContext } from "../../../context/toastContext";
import { ControllerInfoContext } from "../../../context/controllerInfo";
import { GlobalInfoContext } from "../../../context/globalInfo";
import ServicePlanSongDetailsPanel from "../../../pages/Services/ServicePlanSongDetailsPanel";
import type { DBItem } from "../../../types";
import { setActiveContentDatabase } from "../../../store/deferredItemMutations";
import * as songLibraryEditRecovery from "../../../utils/songLibraryEditRecovery";
import { createMockGlobalContext } from "../../../test/mocks";
import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import { createSongV2 } from "../../../utils/songV2Writer";
import { loadSong, saveSong, songToLibraryProjection } from "../../../utils/songPersistence";

type ShowToastArg = string | Omit<ToastData, "id">;

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
};
let mockNativeBackHandler: (() => void) | null = null;

jest.mock("@capacitor/app", () => ({
  App: {
    addListener: jest.fn((event: string, handler: () => void) => {
      if (event === "backButton") mockNativeBackHandler = handler;
      return Promise.resolve({ remove: jest.fn() });
    }),
  },
}));

jest.mock("../../../context/globalInfo", () => ({
  GlobalInfoContext: jest.requireActual("react").createContext(null),
}));
jest.mock("../../../store/store", () => ({ broadcastItemUpdate: jest.fn() }));

const mockDispatch = jest.fn();
let mockState: any;
let lastLyricBoxesProps: any;
let lastLyricSectionToolsProps: any;
let lastSectionPreviewProps: any;
let lastAddSongSectionsDrawerProps: any;
let lastArrangementProps: any[];
let mockGeneratedIdCounter = 0;

const mockSetIsLyricsEditorOpen = jest.fn((value: boolean) => ({
  type: "item/setIsLyricsEditorOpen",
  payload: value,
}));
const mockUpdateArrangements = jest.fn((payload: any) => ({
  type: "item/updateArrangements",
  payload,
}));
const mockKeepLocalItemChanges = jest.fn(() => ({
  type: "item/keepLocalItemChanges",
}));
const mockApplyPendingRemoteItem = jest.fn(() => ({
  type: "item/applyPendingRemoteItem",
}));
const mockSetSongMetadata = jest.fn((value: unknown) => ({
  type: "item/setSongMetadata",
  payload: value,
}));
const mockFormatSong = jest.fn((item: any) => item);
let mockShowToast: jest.Mock<string, [ShowToastArg]> = jest.fn<string, [ShowToastArg]>(() => "toast-1");
let mockRemoveToast = jest.fn();

jest.mock("../../../hooks", () => ({
  useDispatch: () => mockDispatch,
  useSelector: (selector: (state: unknown) => unknown) => selector(mockState),
  useCurrentItem: () => mockState.undoable.present.item,
}));

jest.mock("../../../store/itemSlice", () => ({
  setIsLyricsEditorOpen: (value: boolean) => mockSetIsLyricsEditorOpen(value),
  updateArrangements: (payload: any) => mockUpdateArrangements(payload),
  keepLocalItemChanges: () => mockKeepLocalItemChanges(),
  applyPendingRemoteItem: () => mockApplyPendingRemoteItem(),
  setSongMetadata: (value: unknown) => mockSetSongMetadata(value),
}));

jest.mock("../../../store/preferencesSlice", () => ({
  setFormattedLyrics: jest.fn((n: number) => ({
    type: "preferences/setFormattedLyrics",
    payload: n,
  })),
}));

jest.mock("../../../utils/overflow", () => ({
  formatSong: (item: any) => mockFormatSong(item),
  formatSection: jest.fn(() => []),
  getNewSlidesOffsetForSectionPreview: jest.fn(() => 0),
}));

jest.mock("../../../utils/generateRandomId", () => ({
  __esModule: true,
  default: () => {
    mockGeneratedIdCounter += 1;
    return `generated-id-${mockGeneratedIdCounter}`;
  },
}));

jest.mock("../LyricBoxes", () => ({
  __esModule: true,
  default: (props: any) => {
    lastLyricBoxesProps = props;
    return <div data-testid="lyric-boxes" />;
  },
}));

jest.mock("../LyricSectionTools", () => ({
  __esModule: true,
  default: (props: any) => {
    lastLyricSectionToolsProps = props;
    return (
      <div data-testid="lyric-section-tools">
        <button type="button" onClick={() => props.onAddEmptySection("Bridge")}>
          Add empty section
        </button>
        <button type="button" onClick={props.onOpenImportDrawer}>
          Import from song
        </button>
      </div>
    );
  },
}));

jest.mock("../SongSections", () => ({
  __esModule: true,
  default: () => <div data-testid="song-sections" />,
}));

jest.mock("../../../components/SongSections/SongArrangementSectionsPanel", () => ({
  __esModule: true,
  default: () => <div>Library lyrics preview</div>,
}));

jest.mock("../Arrangement", () => ({
  __esModule: true,
  default: (props: any) => {
    lastArrangementProps.push(props);
    return (
      <li data-testid="arrangement-item">
        <span>{props.arrangement.name}</span>
        <button
          type="button"
          onClick={() =>
            props.setLocalArrangements([
              ...props.localArrangements,
              {
                ...props.arrangement,
                id: "copied-arrangement",
                name: `${props.arrangement.name} copy`,
              },
            ])
          }
        >
          Copy {props.arrangement.name}
        </button>
      </li>
    );
  },
}));

jest.mock("../SectionPreview", () => ({
  __esModule: true,
  default: (props: any) => {
    lastSectionPreviewProps = props;
    return <div data-testid="section-preview" />;
  },
}));

jest.mock("../AddSongSectionsDrawer", () => ({
  __esModule: true,
  default: (props: any) => {
    lastAddSongSectionsDrawerProps = props;
    return props.isOpen ? <div data-testid="add-song-sections-drawer" /> : null;
  },
}));

jest.mock("../../../components/ErrorBoundary/ErrorBoundary", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

jest.mock("../../../components/Modal/Modal", () => ({
  __esModule: true,
  default: ({
    isOpen,
    children,
    title,
  }: {
    isOpen: boolean;
    children: React.ReactNode;
    title?: string;
  }) =>
    isOpen ? (
      <div role="dialog" aria-label={title || "modal"}>
        {children}
      </div>
    ) : null,
}));

const makeBaseState = (overrides: Partial<any> = {}) => {
  const base = {
    allDocs: {
      isInitialized: true,
      allSongDocs: [],
    },

    undoable: {
      present: {
        item: {
          name: "Sample Song",
          type: "song",
          isLyricsEditorOpen: true,
          selectedArrangement: 0,
          arrangements: [
            {
              id: "arr-1",
              name: "Master",
              slides: [],
              formattedLyrics: [],
              songOrder: [],
            },
          ],
        },
        preferences: {
          formattedLyricsPerRow: 3,
        },
      },
    },
  };

  return {
    ...base,
    ...overrides,
    undoable: {
      ...base.undoable,
      ...(overrides as any).undoable,
      present: {
        ...base.undoable.present,
        ...((overrides as any).undoable?.present || {}),
        item: {
          ...base.undoable.present.item,
          ...((overrides as any).undoable?.present?.item || {}),
        },
        preferences: {
          ...base.undoable.present.preferences,
          ...((overrides as any).undoable?.present?.preferences || {}),
        },
      },
    },
  };
};

const renderWithToastContext = () =>
  render(
    <ToastContext.Provider
      value={{
        showToast: mockShowToast,
        updateToast: jest.fn(),
        removeToast: mockRemoveToast,
      }}
    >
      <LyricsEditor />
    </ToastContext.Provider>
  );

/** LyricsEditorPanel mounts after a deferred tick; wait before interacting. */
const waitForLyricsEditorPanelReady = () =>
  waitFor(() => {
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });

describe("LyricsEditor", () => {
  afterEach(() => jest.restoreAllMocks());

  beforeEach(() => {
    setActiveContentDatabase(null);
    mockNativeBackHandler = null;
    jest.clearAllMocks();
    jest.spyOn(songLibraryEditRecovery, "putSongLibraryEditRecovery").mockImplementation(async (record, expectedRevision) => ({
      ...record,
      revision: expectedRevision + 1,
    }));
    jest.spyOn(songLibraryEditRecovery, "deleteSongLibraryEditRecovery").mockResolvedValue(true);
    jest.spyOn(songLibraryEditRecovery, "listSongLibraryEditRecoveries").mockResolvedValue([]);
    mockState = makeBaseState();
    lastLyricBoxesProps = null;
    lastLyricSectionToolsProps = null;
    lastSectionPreviewProps = null;
    lastAddSongSectionsDrawerProps = null;
    lastArrangementProps = [];
    mockShowToast = jest.fn<string, [ShowToastArg]>(() => "toast-1");
    mockRemoveToast = jest.fn();
    mockFormatSong.mockImplementation((item: any) => item);
    mockGeneratedIdCounter = 0;
  });

  const integritySong = (id: string): DBItem => ({
    _id: id, _rev: "1-original", name: id, type: "song", selectedArrangement: 0,
    slides: [], shouldSendTo: { projector: true, monitor: true, stream: true },
    arrangements: [{
      id: id + "-arr", name: "Master", slides: [],
      formattedLyrics: [{ id: id + "-section", name: "Verse", type: "Verse",
        words: id + " unique lyrics", slideSpan: 1 }],
      songOrder: [{ id: id + "-order", name: "Verse" }],
    }],
  });

  it("uses the controller safe-area boundary once for the full lyrics editor", async () => {
    const root = document.documentElement;
    root.style.setProperty("--app-safe-area-top", "24px");
    root.style.setProperty("--app-safe-area-right", "36px");
    root.style.setProperty("--app-safe-area-bottom", "20px");
    root.style.setProperty("--app-safe-area-left", "12px");
    const { unmount } = render(
      <div id="controller-main">
        <ToastContext.Provider value={{
          showToast: mockShowToast,
          updateToast: jest.fn(),
          removeToast: mockRemoveToast,
        }}>
          <ControllerInfoContext.Provider value={{ isMobile: true } as never}>
            <LyricsEditor />
          </ControllerInfoContext.Provider>
        </ToastContext.Provider>
      </div>,
    );

    await waitForLyricsEditorPanelReady();
    expect(screen.getByTestId("lyrics-editor-surface").style.paddingTop).toBe("");
    const fieldset = screen.getByTestId("lyrics-editor-content-fieldset");
    expect(fieldset).toHaveClass("px-3");
    expect(fieldset).not.toHaveClass("pb-[var(--app-safe-area-bottom)]");
    unmount();
    root.style.removeProperty("--app-safe-area-top");
    root.style.removeProperty("--app-safe-area-right");
    root.style.removeProperty("--app-safe-area-bottom");
    root.style.removeProperty("--app-safe-area-left");
  });

  it("does not show a routine reconnect notice but keeps the workspace failure notice", async () => {
    const editor = (status: "retrying" | "failed") => (
      <ToastContext.Provider value={{
        showToast: mockShowToast,
        updateToast: jest.fn(),
        removeToast: mockRemoveToast,
      }}>
        <ControllerInfoContext.Provider value={{
          connectionStatus: status === "retrying"
            ? { status, retryCount: 1 }
            : { status, retryCount: 6, message: "Workspace sync is unavailable. Local song saves may still work." },
        } as never}>
          <LyricsEditor />
        </ControllerInfoContext.Provider>
      </ToastContext.Provider>
    );
    const view = render(editor("retrying"));
    await waitForLyricsEditorPanelReady();

    expect(screen.queryByText(/Workspace sync is reconnecting/)).not.toBeInTheDocument();

    view.rerender(editor("failed"));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Workspace sync is unavailable. Local song saves may still work.",
    );
  });

  it("adopts concurrently merged Song V2 children after a save", async () => {
    const songId = `editor-save-merge-${Date.now()}`;
    const db = new PouchDB(songId, { adapter: "idb" });
    jest.spyOn(db, "changes").mockReturnValue({
      on: jest.fn().mockReturnThis(),
      cancel: jest.fn(),
    } as never);
    const owner = {
      scopeId: `lyrics-library-test/church-test/${songId}`,
      databaseKey: "lyrics-library-test",
      churchId: "church-test",
      accountId: songId,
    };
    setActiveContentDatabase(owner, db);
    const source = {
      _id: songId,
      type: "song",
      name: "Concurrent editor song",
      selectedArrangement: 0,
      slides: [],
      songMetadata: { artist: "Original artist" },
      arrangements: [{
        id: "main",
        name: "Master",
        formattedLyrics: [{ id: "verse", name: "Verse", type: "Verse", words: "Original words", slideSpan: 1 }],
        songOrder: [{ id: "order-verse", name: "Verse" }],
        slides: ["A", "B"].map((id) => ({
          id,
          name: `Verse ${id}`,
          type: "Verse",
          boxes: [{ id: `box-${id}`, words: `Original ${id}`, width: 1280, height: 720 }],
        })),
      }],
    } as unknown as DBItem;

    try {
      await createSongV2(db, source);
      const initialBaseline = await loadSong(db, songId);
      const saveLyrics = jest.fn(async (payload: {
        baselineSong: DBItem;
        arrangements: DBItem["arrangements"];
        selectedArrangement: number;
        songMetadata?: DBItem["songMetadata"];
      }) => saveSong(db, {
        ...payload.baselineSong,
        arrangements: payload.arrangements,
        selectedArrangement: payload.selectedArrangement,
        songMetadata: payload.songMetadata,
      }, payload.baselineSong));
      const view = render(
        <ControllerInfoContext.Provider value={{ db } as never}>
          <LyricsEditor
            song={songToLibraryProjection(initialBaseline)}
            isOpen
            onClose={jest.fn()}
            onSaveLyrics={saveLyrics}
          />
        </ControllerInfoContext.Provider>,
      );
      await waitForLyricsEditorPanelReady();

      act(() => {
        lastArrangementProps[0].setLocalArrangements((current: DBItem["arrangements"]) =>
          current.map((arrangement) => ({
            ...arrangement,
            slides: arrangement.slides.map((slide) => slide.id === "A"
              ? { ...slide, boxes: [{ ...slide.boxes[0], words: "Editor A" }] }
              : slide),
          })),
        );
      });

      const peerDraft = JSON.parse(JSON.stringify(initialBaseline)) as DBItem;
      peerDraft.arrangements[0].slides[1].boxes[0].words = "Peer B";
      await saveSong(db, peerDraft, initialBaseline);

      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(saveLyrics).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Saved on this device"));
      const firstSavedSong = await loadSong(db, songId);
      expect(firstSavedSong.arrangements[0].slides.map((slide) => slide.boxes[0].words))
        .toEqual(["Editor A", "Peer B"]);
      await waitFor(() => {
        const currentArrangementProps = lastArrangementProps[lastArrangementProps.length - 1];
        expect(currentArrangementProps.localArrangements[0].slides[1].boxes[0].words).toBe("Peer B");
      });

      const currentArrangementProps = lastArrangementProps[lastArrangementProps.length - 1];
      act(() => {
        currentArrangementProps.setLocalArrangements((current: DBItem["arrangements"]) =>
          current.map((arrangement) => ({
            ...arrangement,
            slides: arrangement.slides.map((slide) => slide.id === "A"
              ? { ...slide, boxes: [{ ...slide.boxes[0], words: "Editor A second save" }] }
              : slide),
          })),
        );
      });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(saveLyrics).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Saved on this device"));

      const secondSaveBaseline = saveLyrics.mock.calls[1][0].baselineSong;
      expect(secondSaveBaseline._rev).toBe(firstSavedSong._rev);
      expect(secondSaveBaseline.arrangements[0].slides.map((slide) => slide.boxes[0].words))
        .toEqual(["Editor A", "Peer B"]);
      const secondSavedSong = await loadSong(db, songId);
      expect(secondSavedSong.arrangements[0].slides.map((slide) => slide.boxes[0].words))
        .toEqual(["Editor A second save", "Peer B"]);

      view.unmount();
    } finally {
      setActiveContentDatabase(null);
      await db.destroy();
    }
  });

  it("resets a library draft on song prop change and disables an unchanged save", async () => {
    const a = integritySong("library-A"), b = integritySong("library-B");
    const docs = new Map([[a._id, a], [b._id, b]]);
    const db = {
      get: jest.fn(async (id: string) => {
        const document = docs.get(id);
        if (!document) throw Object.assign(new Error(`missing ${id}`), { status: 404, name: "not_found" });
        return JSON.parse(JSON.stringify(document));
      }),
      put: jest.fn(async (doc: DBItem) => {
        docs.set(doc._id, { ...doc, _rev: "2-written" });
        return { rev: "2-written" };
      }),
    };
    const owner = {
      scopeId: "lyrics-library-test/church-test/account-test",
      databaseKey: "lyrics-library-test",
      churchId: "church-test",
      accountId: "account-test",
    };
    setActiveContentDatabase(owner, db as never);
    const globalContext = createMockGlobalContext({ churchId: "church-test", access: "full" });
    const panel = (song: DBItem) => (
      <GlobalInfoContext.Provider value={globalContext as never}>
        <ControllerInfoContext.Provider value={{ db } as never}>
          <ServicePlanSongDetailsPanel song={song} canEdit />
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>
    );
    const { rerender } = render(panel(a));
    fireEvent.click(screen.getByRole("button", { name: "Edit lyrics" }));
    await waitForLyricsEditorPanelReady();
    fireEvent.click(screen.getByRole("button", { name: "Copy Master" }));
    rerender(panel(b));
    await waitFor(() => expect(lastLyricBoxesProps.formattedLyrics[0].id).toBe("library-B-section"));
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(db.get).not.toHaveBeenCalled();
    expect(db.put).not.toHaveBeenCalled();
    expect(docs.get(a._id)).toEqual(a);
    expect(docs.get(b._id)?.arrangements).toEqual(b.arrangements);
  });

  it("preserves a newer legacy arrangement when a stale library lyrics draft saves", async () => {
    const a = integritySong("library-A");
    const docs = new Map([[a._id, a]]);
    const db = {
      get: jest.fn(async (id: string) => {
        const document = docs.get(id);
        if (!document) throw Object.assign(new Error(`missing ${id}`), { status: 404, name: "not_found" });
        return JSON.parse(JSON.stringify(document));
      }),
      put: jest.fn(async (doc: DBItem) => {
        docs.set(doc._id, { ...doc, _rev: "3-written" });
        return { rev: "3-written" };
      }),
    };
    setActiveContentDatabase({
      scopeId: "lyrics-library-test/church-test/account-test",
      databaseKey: "lyrics-library-test",
      churchId: "church-test",
      accountId: "account-test",
    }, db as never);
    const globalContext = createMockGlobalContext({ churchId: "church-test", access: "full" });
    render(
      <GlobalInfoContext.Provider value={globalContext as never}>
        <ControllerInfoContext.Provider value={{ db } as never}>
          <ServicePlanSongDetailsPanel song={a} canEdit />
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit lyrics" }));
    await waitForLyricsEditorPanelReady();
    fireEvent.click(screen.getByRole("button", { name: "Copy Master" }));
    const remote = { ...a, _rev: "2-remote", arrangements: integritySong("remote").arrangements };
    docs.set(a._id, remote);
    const logError = jest.spyOn(console, "error").mockImplementation(() => undefined);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(logError).toHaveBeenCalledWith(
      "Error saving song lyrics:", expect.objectContaining({ code: "LEGACY_SONG_CONCURRENT_EDIT" }),
    ));
    expect(db.put).not.toHaveBeenCalled();
    expect(docs.get(a._id)).toEqual(remote);
    logError.mockRestore();
  });

  it("keeps the controller editor open across song selection and saves only the new draft", async () => {
    mockState.undoable.present.item = { ...mockState.undoable.present.item, ...integritySong("song-A") };
    const { rerender } = render(<LyricsEditor />);
    await waitForLyricsEditorPanelReady();
    fireEvent.click(screen.getByRole("button", { name: "Copy Master" }));
    mockState.undoable.present.item = { ...mockState.undoable.present.item, ...integritySong("song-B") };
    rerender(<LyricsEditor />);
    await waitFor(() => expect(lastLyricBoxesProps.formattedLyrics[0].id).toBe("song-B-section"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(mockUpdateArrangements).toHaveBeenCalledWith(expect.objectContaining({
      arrangements: integritySong("song-B").arrangements,
    }));
  });

  it("returns null when edit mode is disabled", () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            isLyricsEditorOpen: false,
          },
        },
      },
    });

    const { container } = render(<LyricsEditor />);

    expect(container).toBeEmptyDOMElement();
  });

  it("saves a library song without changing the active presentation item", async () => {
    const librarySong = {
      _id: "library-song-1",
      name: "Library Song",
      type: "song" as const,
      selectedArrangement: 0,
      slides: [],
      shouldSendTo: { projector: true, monitor: true, stream: true },
      arrangements: [
        {
          id: "arr-1",
          name: "Master",
          slides: [],
          formattedLyrics: [],
          songOrder: [],
        },
      ],
    };
    const onSaveLyrics = jest.fn(async (payload: {
      baselineSong: DBItem;
      arrangements: DBItem["arrangements"];
      selectedArrangement: number;
      contentOwner?: { scopeId: string; databaseKey: string; churchId: string; accountId?: string } | null;
    }) => ({
      ...payload.baselineSong,
      arrangements: payload.arrangements,
      selectedArrangement: payload.selectedArrangement,
      _rev: "2-written",
    }));
    const onClose = jest.fn();
    const contentOwner = {
      scopeId: "lyrics-library-test/church-test/account-test",
      databaseKey: "lyrics-library-test",
      churchId: "church-test",
      accountId: "account-test",
    };
    setActiveContentDatabase(contentOwner, {} as never);

    render(
      <LyricsEditor
        song={librarySong}
        isOpen
        onClose={onClose}
        onSaveLyrics={onSaveLyrics}
      />,
    );
    await waitForLyricsEditorPanelReady();

    fireEvent.click(screen.getByRole("button", { name: "Copy Master" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(onSaveLyrics).toHaveBeenCalledWith({
        baselineSong: librarySong,
        arrangements: expect.arrayContaining([
          ...librarySong.arrangements,
          expect.objectContaining({ id: "copied-arrangement", name: "Master copy" }),
        ]),
        selectedArrangement: 0,
        songMetadata: undefined,
        contentOwner,
      });
    });
    expect(screen.getByRole("status")).toHaveTextContent("Saved on this device");
    expect(onClose).not.toHaveBeenCalled();
    expect(mockUpdateArrangements).not.toHaveBeenCalled();
    expect(mockSetIsLyricsEditorOpen).not.toHaveBeenCalled();
  });

  it("waits for an in-flight recovery write before deleting it on explicit discard", async () => {
    const owner = {
      scopeId: "lyrics-library-test/church-test/account-test",
      databaseKey: "lyrics-library-test",
      churchId: "church-test",
      accountId: "account-test",
    };
    setActiveContentDatabase(owner, {} as never);
    const pendingWrite = deferred<songLibraryEditRecovery.SongLibraryEditRecovery | null>();
    const putRecovery = jest.mocked(songLibraryEditRecovery.putSongLibraryEditRecovery);
    putRecovery.mockImplementationOnce(() => pendingWrite.promise);
    const librarySong = integritySong("discard-race-song");
    const onClose = jest.fn();
    const onSaveLyrics = jest.fn(async (payload: { baselineSong: DBItem }) => payload.baselineSong);
    render(<LyricsEditor song={librarySong} isOpen onClose={onClose} onSaveLyrics={onSaveLyrics} />);
    await waitForLyricsEditorPanelReady();
    fireEvent.click(screen.getByRole("button", { name: "Copy Master" }));

    await waitFor(() => expect(putRecovery).toHaveBeenCalledTimes(1), { timeout: 2000 });
    const [recoveryRecord, expectedRevision] = putRecovery.mock.calls[0];
    fireEvent(window, new Event("pagehide"));
    fireEvent.click(screen.getByRole("button", { name: "Close lyrics editor" }));
    expect(screen.getByRole("dialog", { name: "Unsaved changes" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Discard edits" }));
    expect(screen.getByRole("button", { name: "Discarding..." })).toBeDisabled();
    expect(songLibraryEditRecovery.deleteSongLibraryEditRecovery).not.toHaveBeenCalled();

    await act(async () => {
      pendingWrite.resolve({ ...recoveryRecord, revision: expectedRevision + 1 });
    });
    await waitFor(() => expect(songLibraryEditRecovery.deleteSongLibraryEditRecovery).toHaveBeenCalledWith(
      recoveryRecord.id, owner, expectedRevision + 1,
    ));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSaveLyrics).not.toHaveBeenCalled();
    expect(putRecovery).toHaveBeenCalledTimes(1);
  });

  it("drains queued recovery writes before clearing the copy after a confirmed song save", async () => {
    const owner = {
      scopeId: "lyrics-library-test/church-test/account-test",
      databaseKey: "lyrics-library-test",
      churchId: "church-test",
      accountId: "account-test",
    };
    setActiveContentDatabase(owner, {} as never);
    const pendingWrite = deferred<songLibraryEditRecovery.SongLibraryEditRecovery | null>();
    const putRecovery = jest.mocked(songLibraryEditRecovery.putSongLibraryEditRecovery);
    putRecovery.mockImplementationOnce(() => pendingWrite.promise);
    const librarySong = integritySong("save-race-song");
    const onSaveLyrics = jest.fn(async (payload: { baselineSong: DBItem; arrangements: DBItem["arrangements"]; selectedArrangement: number }) => ({
      ...payload.baselineSong,
      arrangements: payload.arrangements,
      selectedArrangement: payload.selectedArrangement,
      _rev: "2-saved",
    }));
    render(<LyricsEditor song={librarySong} isOpen onClose={jest.fn()} onSaveLyrics={onSaveLyrics} />);
    await waitForLyricsEditorPanelReady();
    fireEvent.click(screen.getByRole("button", { name: "Copy Master" }));
    await waitFor(() => expect(putRecovery).toHaveBeenCalledTimes(1), { timeout: 2000 });
    const [firstRecord, firstExpectedRevision] = putRecovery.mock.calls[0];

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent(window, new Event("pagehide"));
    expect(onSaveLyrics).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Saving" })).toBeDisabled();
    await act(async () => {
      pendingWrite.resolve({ ...firstRecord, revision: firstExpectedRevision + 1 });
    });

    await waitFor(() => expect(onSaveLyrics).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(songLibraryEditRecovery.deleteSongLibraryEditRecovery).toHaveBeenCalled());
    const lastWriteCall = putRecovery.mock.calls.at(-1)!;
    expect(songLibraryEditRecovery.deleteSongLibraryEditRecovery).toHaveBeenCalledWith(
      firstRecord.id, owner, lastWriteCall[1] + 1,
    );
    expect(putRecovery.mock.calls.length).toBeLessThanOrEqual(3);
    expect(screen.getByRole("status")).toHaveTextContent("Saved on this device");
  });

  it("does not acknowledge an older recovery snapshot as the latest edit", async () => {
    const owner = {
      scopeId: "lyrics-library-test/church-test/account-test",
      databaseKey: "lyrics-library-test",
      churchId: "church-test",
      accountId: "account-test",
    };
    setActiveContentDatabase(owner, {} as never);
    const firstWrite = deferred<songLibraryEditRecovery.SongLibraryEditRecovery | null>();
    const secondWrite = deferred<songLibraryEditRecovery.SongLibraryEditRecovery | null>();
    const putRecovery = jest.mocked(songLibraryEditRecovery.putSongLibraryEditRecovery);
    putRecovery
      .mockImplementationOnce(() => firstWrite.promise)
      .mockImplementationOnce(() => secondWrite.promise);
    render(<LyricsEditor song={integritySong("stale-recovery-ack-song")} isOpen onClose={jest.fn()} onSaveLyrics={jest.fn()} />);
    await waitForLyricsEditorPanelReady();
    fireEvent.click(screen.getByRole("button", { name: "Copy Master" }));
    await waitFor(() => expect(putRecovery).toHaveBeenCalledTimes(1), { timeout: 2000 });
    fireEvent.click(screen.getByRole("button", { name: "Copy Master" }));
    const [oldRecord, expectedRevision] = putRecovery.mock.calls[0];

    await act(async () => { firstWrite.resolve({ ...oldRecord, revision: expectedRevision + 1 }); });
    await waitFor(() => expect(putRecovery).toHaveBeenCalledTimes(2), { timeout: 2000 });
    expect(screen.queryByText("Draft saved on this device")).not.toBeInTheDocument();
    const [newRecord, newExpectedRevision] = putRecovery.mock.calls[1];
    await act(async () => {
      secondWrite.resolve({ ...newRecord, revision: newExpectedRevision + 1 });
    });
    expect(await screen.findByText("Draft saved on this device")).toBeInTheDocument();
  });

  it("keeps a failed local recovery write actionable and does not start the song save", async () => {
    const owner = {
      scopeId: "lyrics-library-test/church-test/account-test",
      databaseKey: "lyrics-library-test",
      churchId: "church-test",
      accountId: "account-test",
    };
    setActiveContentDatabase(owner, {} as never);
    const putRecovery = jest.mocked(songLibraryEditRecovery.putSongLibraryEditRecovery);
    putRecovery.mockRejectedValue(new Error("local storage unavailable"));
    const onSaveLyrics = jest.fn();
    render(<LyricsEditor song={integritySong("failed-recovery-song")} isOpen onClose={jest.fn()} onSaveLyrics={onSaveLyrics} />);
    await waitForLyricsEditorPanelReady();
    fireEvent.click(screen.getByRole("button", { name: "Copy Master" }));

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(putRecovery).toHaveBeenCalled(), { timeout: 2500 });
    await waitFor(() => expect(onSaveLyrics).not.toHaveBeenCalled());
    expect(await screen.findByText(/could not confirm a local recovery copy/)).toBeInTheDocument();
  });

  it("lets Escape close the editor only after a nested tool has closed", async () => {
    const owner = {
      scopeId: "lyrics-library-test/church-test/account-test",
      databaseKey: "lyrics-library-test",
      churchId: "church-test",
      accountId: "account-test",
    };
    setActiveContentDatabase(owner, {} as never);
    const onClose = jest.fn();
    render(<LyricsEditor song={integritySong("escape-order-song")} isOpen onClose={onClose} onSaveLyrics={jest.fn()} />);
    await waitForLyricsEditorPanelReady();
    fireEvent.click(screen.getByRole("button", { name: "Add empty section" }));
    fireEvent.click(screen.getByRole("button", { name: "Import from song" }));
    expect(lastAddSongSectionsDrawerProps.isOpen).toBe(true);

    fireEvent.keyDown(window, { key: "Escape" });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(lastAddSongSectionsDrawerProps.isOpen).toBe(true);
    expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(mockNativeBackHandler).toEqual(expect.any(Function)));
    act(() => mockNativeBackHandler?.());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(lastAddSongSectionsDrawerProps.isOpen).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    act(() => lastAddSongSectionsDrawerProps.onClose());
    fireEvent.keyDown(window, { key: "Escape" });
    expect(await screen.findByRole("dialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps one history entry through StrictMode and removes it on repeated closes", async () => {
    const owner = {
      scopeId: "lyrics-library-test/church-test/account-test",
      databaseKey: "lyrics-library-test",
      churchId: "church-test",
      accountId: "account-test",
    };
    setActiveContentDatabase(owner, {} as never);
    const librarySong = integritySong("history-strict-mode-song");
    const baseState = { route: "lyrics-editor-test" };
    const onClose = jest.fn();
    window.history.replaceState(baseState, "", window.location.href);
    const pushState = jest.spyOn(window.history, "pushState");
    const back = jest.spyOn(window.history, "back").mockImplementation(() => {
      const current = window.history.state as Record<string, unknown>;
      const previous = current.worshipSyncLyricsEditorPreviousState ?? baseState;
      window.history.replaceState(previous, "", window.location.href);
      window.dispatchEvent(new PopStateEvent("popstate", { state: previous }));
    });
    const editor = (open: boolean) => (
      <StrictMode>
        <LyricsEditor song={librarySong} isOpen={open} onClose={onClose} onSaveLyrics={jest.fn()} />
      </StrictMode>
    );
    const view = render(editor(true));
    await waitForLyricsEditorPanelReady();
    expect(pushState).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Close lyrics editor" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(back).toHaveBeenCalledTimes(1);
    expect(window.history.state).toEqual(baseState);
    view.rerender(editor(false));
    view.rerender(editor(true));
    await waitForLyricsEditorPanelReady();
    expect(pushState).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: "Close lyrics editor" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
    expect(back).toHaveBeenCalledTimes(2);
    expect(window.history.state).toEqual(baseState);
    view.unmount();
    pushState.mockRestore();
    back.mockRestore();
  });

  it("consumes the active history guard when its parent tears down the editor", async () => {
    const owner = {
      scopeId: "lyrics-library-test/church-test/account-test",
      databaseKey: "lyrics-library-test",
      churchId: "church-test",
      accountId: "account-test",
    };
    setActiveContentDatabase(owner, {} as never);
    const baseState = { route: "lyrics-editor-parent-teardown-test" };
    const onClose = jest.fn();
    window.history.replaceState(baseState, "", window.location.href);
    const back = jest.spyOn(window.history, "back").mockImplementation(() => {
      const current = window.history.state as Record<string, unknown>;
      const previous = current.worshipSyncLyricsEditorPreviousState ?? baseState;
      window.history.replaceState(previous, "", window.location.href);
      window.dispatchEvent(new PopStateEvent("popstate", { state: previous }));
    });
    const editor = (mounted: boolean) => mounted
      ? <LyricsEditor song={integritySong("history-parent-teardown-song")} isOpen onClose={onClose} onSaveLyrics={jest.fn()} />
      : null;
    const view = render(editor(true));
    await waitForLyricsEditorPanelReady();
    expect(window.history.state.worshipSyncLyricsEditorGuard).toEqual(expect.any(String));

    view.rerender(editor(false));
    await waitFor(() => expect(back).toHaveBeenCalledTimes(1));
    expect(window.history.state).toEqual(baseState);
    expect(onClose).not.toHaveBeenCalled();
    view.unmount();
    back.mockRestore();
  });

  it("restores the editor after a cancelled browser Back and consumes its guard after discard", async () => {
    const owner = {
      scopeId: "lyrics-library-test/church-test/account-test",
      databaseKey: "lyrics-library-test",
      churchId: "church-test",
      accountId: "account-test",
    };
    setActiveContentDatabase(owner, {} as never);
    const baseState = { route: "lyrics-editor-cancel-test" };
    const onClose = jest.fn();
    window.history.replaceState(baseState, "", window.location.href);
    const pushState = jest.spyOn(window.history, "pushState");
    const back = jest.spyOn(window.history, "back").mockImplementation(() => {
      const current = window.history.state as Record<string, unknown>;
      const previous = current.worshipSyncLyricsEditorPreviousState ?? baseState;
      window.history.replaceState(previous, "", window.location.href);
      window.dispatchEvent(new PopStateEvent("popstate", { state: previous }));
    });
    const view = render(<LyricsEditor song={integritySong("history-cancel-song")} isOpen onClose={onClose} onSaveLyrics={jest.fn()} />);
    await waitForLyricsEditorPanelReady();
    fireEvent.click(screen.getByRole("button", { name: "Copy Master" }));

    const firstGuard = window.history.state as Record<string, unknown>;
    const previousState = firstGuard.worshipSyncLyricsEditorPreviousState;
    window.history.replaceState(previousState, "", window.location.href);
    fireEvent(window, new PopStateEvent("popstate", { state: previousState }));
    expect(await screen.findByRole("dialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(pushState).toHaveBeenCalledTimes(2);
    expect(back).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(window.history.state.worshipSyncLyricsEditorGuard).toBe(firstGuard.worshipSyncLyricsEditorGuard);

    fireEvent.click(screen.getByRole("button", { name: "Close lyrics editor" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard edits" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(back).toHaveBeenCalledTimes(1);
    expect(window.history.state).toEqual(baseState);
    view.unmount();
    pushState.mockRestore();
    back.mockRestore();
  });

  it("keeps the editor open and explains a route dismissal attempted during save", async () => {
    const owner = {
      scopeId: "lyrics-library-test/church-test/account-test",
      databaseKey: "lyrics-library-test",
      churchId: "church-test",
      accountId: "account-test",
    };
    setActiveContentDatabase(owner, {} as never);
    const pendingSave = deferred<DBItem | null>();
    const onSaveLyrics = jest.fn(() => pendingSave.promise);
    const onClose = jest.fn();
    render(<LyricsEditor song={integritySong("dismiss-save-song")} isOpen onClose={onClose} onSaveLyrics={onSaveLyrics} />);
    await waitForLyricsEditorPanelReady();
    await waitFor(() => expect(mockNativeBackHandler).toEqual(expect.any(Function)));
    fireEvent.click(screen.getByRole("button", { name: "Copy Master" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("button", { name: "Saving" })).toBeDisabled();
    await waitFor(() => expect(onSaveLyrics).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Saving" }));

    const guardedState = window.history.state as Record<string, unknown>;
    const previousState = guardedState.worshipSyncLyricsEditorPreviousState;
    window.history.replaceState(previousState, "", window.location.href);
    fireEvent(window, new PopStateEvent("popstate", { state: previousState }));
    expect(await screen.findByRole("alert")).toHaveTextContent("A song save is still running on this device");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Saving" })).toBeDisabled();
    act(() => mockNativeBackHandler?.());
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Saving" })).toBeDisabled();

    await act(async () => { pendingSave.resolve({ ...integritySong("dismiss-save-song"), _rev: "2-saved" }); });
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Saved on this device"));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps a parent-controlled editor open when the parent dismisses during save", async () => {
    const owner = {
      scopeId: "lyrics-library-test/church-test/account-test",
      databaseKey: "lyrics-library-test",
      churchId: "church-test",
      accountId: "account-test",
    };
    setActiveContentDatabase(owner, {} as never);
    const pendingSave = deferred<DBItem | null>();
    const onSaveLyrics = jest.fn(() => pendingSave.promise);
    const onClose = jest.fn();
    const renderEditor = (open: boolean) => (
      <LyricsEditor
        song={integritySong("parent-dismiss-save-song")}
        isOpen={open}
        onClose={onClose}
        onSaveLyrics={onSaveLyrics}
      />
    );
    const { rerender } = render(renderEditor(true));
    await waitForLyricsEditorPanelReady();
    fireEvent.click(screen.getByRole("button", { name: "Copy Master" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSaveLyrics).toHaveBeenCalledTimes(1));

    rerender(renderEditor(false));
    expect(screen.getByRole("button", { name: "Saving" })).toBeDisabled();
    expect(await screen.findByText("This view tried to close while the editor had unfinished work. The editor will stay open so you can review or recover it.")).toBeInTheDocument();

    await act(async () => {
      pendingSave.resolve({ ...integritySong("parent-dismiss-save-song"), _rev: "2-saved" });
    });
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Saved on this device"));
    expect(screen.getByRole("button", { name: "Close lyrics editor" })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Close lyrics editor" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Close lyrics editor" })).not.toBeInTheDocument());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("routes a parent dismissal with unfinished edits through the recovery confirmation", async () => {
    const owner = {
      scopeId: "lyrics-library-test/church-test/account-test",
      databaseKey: "lyrics-library-test",
      churchId: "church-test",
      accountId: "account-test",
    };
    setActiveContentDatabase(owner, {} as never);
    const onClose = jest.fn();
    const renderEditor = (open: boolean) => (
      <LyricsEditor song={integritySong("parent-dismiss-draft-song")} isOpen={open} onClose={onClose} onSaveLyrics={jest.fn()} />
    );
    const { rerender } = render(renderEditor(true));
    await waitForLyricsEditorPanelReady();
    fireEvent.click(screen.getByRole("button", { name: "Copy Master" }));

    rerender(renderEditor(false));
    expect(await screen.findByRole("dialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Close lyrics editor" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save draft and close" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
  });

  it("dispatches save actions and updates arrangements using formatted song result", async () => {
    const formattedResult = {
      arrangements: [
        {
          id: "arr-1",
          name: "Master",
          slides: [{ id: "slide-1", boxes: [] }],
          formattedLyrics: [],
          songOrder: [],
        },
      ],
      selectedArrangement: 0,
    };
    mockFormatSong.mockReturnValue(formattedResult);

    render(<LyricsEditor />);
    await waitForLyricsEditorPanelReady();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(mockSetIsLyricsEditorOpen).toHaveBeenCalledWith(false);
    expect(mockFormatSong).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Sample Song",
        selectedArrangement: 0,
      })
    );
    expect(mockUpdateArrangements).toHaveBeenCalledWith({
      arrangements: formattedResult.arrangements,
      selectedArrangement: 0,
    });
    expect(mockDispatch).toHaveBeenCalledWith({
      type: "item/setIsLyricsEditorOpen",
      payload: false,
    });
    expect(mockDispatch).toHaveBeenCalledWith({
      type: "item/updateArrangements",
      payload: {
        arrangements: formattedResult.arrangements,
        selectedArrangement: 0,
      },
    });
    expect(mockDispatch).toHaveBeenCalledWith({
      type: "item/setSongMetadata",
      payload: undefined,
    });
  });

  it("closes immediately on cancel when there are no pending changes", async () => {
    render(<LyricsEditor />);
    await waitForLyricsEditorPanelReady();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockSetIsLyricsEditorOpen).toHaveBeenCalledWith(false);
    expect(mockDispatch).toHaveBeenCalledWith({
      type: "item/setIsLyricsEditorOpen",
      payload: false,
    });
  });

  it("shows confirmation modal when cancelling with unsaved changes", async () => {
    render(<LyricsEditor />);
    await waitForLyricsEditorPanelReady();

    fireEvent.click(screen.getByRole("button", { name: "Copy Master" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(
      screen.getByText(/you have unsaved changes\. are you sure you want to discard them/i)
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard edits" }));

    expect(mockSetIsLyricsEditorOpen).toHaveBeenCalledWith(false);
  });

  it("keeps the selected section pinned by id after lyrics reorder", async () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            arrangements: [
              {
                id: "arr-1",
                name: "Master",
                slides: [],
                formattedLyrics: [
                  {
                    id: "verse-1",
                    type: "Verse",
                    name: "Verse",
                    words: "Verse words",
                    slideSpan: 1,
                  },
                  {
                    id: "chorus-1",
                    type: "Chorus",
                    name: "Chorus",
                    words: "Chorus words",
                    slideSpan: 1,
                  },
                ],
                songOrder: [
                  { id: "order-1", name: "Verse" },
                  { id: "order-2", name: "Chorus" },
                ],
              },
            ],
          },
        },
      },
    });

    render(<LyricsEditor />);
    await waitForLyricsEditorPanelReady();

    await waitFor(() => {
      expect(lastLyricBoxesProps.selectedSectionId).toBe("verse-1");
    });

    act(() => {
      lastLyricBoxesProps.onSectionSelect("chorus-1");
    });

    await waitFor(() => {
      expect(lastLyricBoxesProps.selectedSectionId).toBe("chorus-1");
    });

    act(() => {
      lastLyricBoxesProps.reformatLyrics([
        {
          id: "verse-1",
          type: "Verse",
          name: "Verse",
          words: "Verse words",
          slideSpan: 1,
        },
        {
          id: "chorus-1",
          type: "Bridge",
          name: "Bridge",
          words: "Chorus words",
          slideSpan: 1,
        },
      ]);
    });

    await waitFor(() => {
      expect(lastLyricBoxesProps.selectedSectionId).toBe("chorus-1");
    });

    expect(lastLyricBoxesProps.recentlyMovedSectionId).toBe("chorus-1");
    expect(lastSectionPreviewProps.selectedSection.id).toBe("chorus-1");
    expect(lastSectionPreviewProps.selectedSection.name).toBe("Bridge");
  });

  it("falls back to the first remaining section when the selected section is deleted", async () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            arrangements: [
              {
                id: "arr-1",
                name: "Master",
                slides: [],
                formattedLyrics: [
                  {
                    id: "verse-1",
                    type: "Verse",
                    name: "Verse",
                    words: "Verse words",
                    slideSpan: 1,
                  },
                  {
                    id: "chorus-1",
                    type: "Chorus",
                    name: "Chorus",
                    words: "Chorus words",
                    slideSpan: 1,
                  },
                ],
                songOrder: [
                  { id: "order-1", name: "Verse" },
                  { id: "order-2", name: "Chorus" },
                ],
              },
            ],
          },
        },
      },
    });

    render(<LyricsEditor />);
    await waitForLyricsEditorPanelReady();

    await waitFor(() => {
      expect(lastLyricBoxesProps.selectedSectionId).toBe("verse-1");
    });

    act(() => {
      lastLyricBoxesProps.onFormattedLyricsDelete(0);
    });

    await waitFor(() => {
      expect(lastLyricBoxesProps.selectedSectionId).toBe("chorus-1");
    });

    expect(lastSectionPreviewProps.selectedSection.id).toBe("chorus-1");
  });

  it("shows the newly selected song immediately when reopening edit lyrics after switching items", async () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            _id: "song-a",
            name: "Song A",
            isLyricsEditorOpen: true,
            selectedArrangement: 0,
            arrangements: [
              {
                id: "arr-a",
                name: "Master",
                slides: [],
                formattedLyrics: [
                  {
                    id: "song-a-verse",
                    type: "Verse",
                    name: "Verse 1",
                    words: "Song A words",
                    slideSpan: 1,
                  },
                ],
                songOrder: [{ id: "order-a", name: "Verse 1" }],
              },
            ],
          },
        },
      },
    });

    const { rerender } = render(<LyricsEditor />);
    await waitForLyricsEditorPanelReady();

    await waitFor(() => {
      expect(screen.getByText("Song A")).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(lastLyricBoxesProps.formattedLyrics[0].id).toBe("song-a-verse");
    });

    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            _id: "song-b",
            name: "Song B",
            isLyricsEditorOpen: false,
            selectedArrangement: 0,
            arrangements: [
              {
                id: "arr-b",
                name: "Master",
                slides: [],
                formattedLyrics: [
                  {
                    id: "song-b-chorus",
                    type: "Chorus",
                    name: "Chorus 1",
                    words: "Song B words",
                    slideSpan: 1,
                  },
                ],
                songOrder: [{ id: "order-b", name: "Chorus 1" }],
              },
            ],
          },
        },
      },
    });

    rerender(<LyricsEditor />);

    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            _id: "song-b",
            name: "Song B",
            isLyricsEditorOpen: true,
            selectedArrangement: 0,
            arrangements: [
              {
                id: "arr-b",
                name: "Master",
                slides: [],
                formattedLyrics: [
                  {
                    id: "song-b-chorus",
                    type: "Chorus",
                    name: "Chorus 1",
                    words: "Song B words",
                    slideSpan: 1,
                  },
                ],
                songOrder: [{ id: "order-b", name: "Chorus 1" }],
              },
            ],
          },
        },
      },
    });

    rerender(<LyricsEditor />);
    await waitForLyricsEditorPanelReady();

    await waitFor(() => {
      expect(screen.getByText("Song B")).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(lastLyricBoxesProps.formattedLyrics[0].id).toBe("song-b-chorus");
    });
    await waitFor(() => {
      expect(lastLyricBoxesProps.formattedLyrics[0].words).toBe("Song B words");
    });

    expect(screen.queryByText("Song A")).not.toBeInTheDocument();
  });

  it("offers toast actions for buffered remote updates while editing", async () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            _id: "song-remote",
            hasRemoteUpdate: true,
            hasPendingUpdate: true,
            pendingRemoteItem: {
              _id: "song-remote",
              type: "song",
              arrangements: [
                {
                  id: "arr-1",
                  name: "Master",
                  slides: [],
                  formattedLyrics: [],
                  songOrder: [],
                },
              ],
            },
          },
        },
      },
    });

    renderWithToastContext();
    await waitForLyricsEditorPanelReady();

    await waitFor(() => {
      expect(mockShowToast).toHaveBeenCalled();
    });

    const [toastArg] = mockShowToast.mock.calls[0];
    const renderToastChildren = typeof toastArg === "object" && toastArg !== null ? toastArg["children"] : undefined;
    if (typeof renderToastChildren !== "function") {
      throw new Error("expected showToast with object payload and children render function");
    }
    render(<>{renderToastChildren("toast-1")}</>);

    fireEvent.click(screen.getByRole("button", { name: "Keep Editing Mine" }));

    expect(mockKeepLocalItemChanges).toHaveBeenCalled();
    expect(mockDispatch).toHaveBeenCalledWith({
      type: "item/keepLocalItemChanges",
    });
    expect(mockRemoveToast).toHaveBeenCalledWith("toast-1");
  });

  it("applies a buffered remote song immediately when the lyrics editor has no local changes", async () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            _id: "song-remote",
            hasRemoteUpdate: true,
            hasPendingUpdate: false,
            pendingRemoteItem: {
              _id: "song-remote",
              type: "song",
              selectedArrangement: 0,
              arrangements: [
                {
                  id: "arr-1",
                  name: "Master",
                  slides: [],
                  formattedLyrics: [],
                  songOrder: [],
                },
              ],
            },
          },
        },
      },
    });

    renderWithToastContext();
    await waitForLyricsEditorPanelReady();

    await waitFor(() => {
      expect(mockApplyPendingRemoteItem).toHaveBeenCalled();
    });
    expect(mockDispatch).toHaveBeenCalledWith({
      type: "item/applyPendingRemoteItem",
    });
    expect(mockShowToast).not.toHaveBeenCalled();
  });

  it("keeps a clean failed recovery choice visible for explicit retry", async () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            _id: "song-remote",
            hasRemoteUpdate: true,
            hasPendingUpdate: false,
            remoteUpdateReason: "song-recovery-discard-failed",
            pendingRemoteItem: {
              _id: "song-remote",
              type: "song",
              arrangements: [],
            },
          },
        },
      },
    });

    renderWithToastContext();
    await waitForLyricsEditorPanelReady();

    expect(mockApplyPendingRemoteItem).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(mockShowToast).toHaveBeenCalledWith(expect.objectContaining({
        message: "We couldn't save that choice. Your song draft is still safe; try again.",
        variant: "error",
        persist: true,
      }));
    });
  });

  it("adds an empty section and appends it to song order by default", async () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            arrangements: [
              {
                id: "arr-1",
                name: "Master",
                slides: [],
                formattedLyrics: [
                  {
                    id: "verse-1",
                    type: "Verse",
                    name: "Verse",
                    words: "Verse words",
                    slideSpan: 1,
                  },
                ],
                songOrder: [{ id: "order-1", name: "Verse" }],
              },
            ],
          },
        },
      },
    });

    render(<LyricsEditor />);
    await waitForLyricsEditorPanelReady();

    act(() => {
      lastLyricSectionToolsProps.onAddEmptySection("Bridge");
    });

    await waitFor(() => {
      expect(
        lastLyricBoxesProps.formattedLyrics.find(
          (section: { id: string }) => section.id === "generated-id-1",
        ),
      ).toEqual(
        expect.objectContaining({
          id: "generated-id-1",
          type: "Bridge",
          name: "Bridge",
          words: "",
        }),
      );
    });

    expect(lastLyricBoxesProps.selectedSectionId).toBe("generated-id-1");

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(mockFormatSong).toHaveBeenCalledWith(
      expect.objectContaining({
        arrangements: [
          expect.objectContaining({
            songOrder: [
              { id: "order-1", name: "Verse" },
              { id: "generated-id-2", name: "Bridge" },
            ],
          }),
        ],
      }),
    );
  });

  it("when song order is empty, adding a section only adds that section to song order (not all lyrics)", async () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            arrangements: [
              {
                id: "arr-1",
                name: "Master",
                slides: [],
                formattedLyrics: [
                  {
                    id: "verse-1",
                    type: "Verse",
                    name: "Verse",
                    words: "Verse words",
                    slideSpan: 1,
                  },
                ],
                songOrder: [],
              },
            ],
          },
        },
      },
    });

    render(<LyricsEditor />);
    await waitForLyricsEditorPanelReady();

    act(() => {
      lastLyricSectionToolsProps.onAddEmptySection("Bridge");
    });

    await waitFor(() => {
      expect(
        lastLyricBoxesProps.formattedLyrics.some(
          (section: { id: string }) => section.id === "generated-id-1",
        ),
      ).toBe(true);
    });

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const savedItem = mockFormatSong.mock.calls[mockFormatSong.mock.calls.length - 1][0];
    const savedSongOrder = savedItem.arrangements[0].songOrder;
    expect(savedSongOrder).toHaveLength(1);
    expect(savedSongOrder[0]).toMatchObject({ name: "Bridge" });
  });

  it("imports sections from another song into the current arrangement and appends them to song order by default", async () => {
    mockState = makeBaseState({
      allDocs: {
      isInitialized: true,
        allSongDocs: [
          {
            _id: "source-song",
            name: "Source Song",
            type: "song",
            selectedArrangement: 0,
            shouldSendTo: {
              projector: true,
              monitor: true,
              stream: true,
            },
            slides: [],
            arrangements: [],
          },
        ],
      },
      undoable: {
        present: {
          item: {
            _id: "current-song",
            arrangements: [
              {
                id: "arr-1",
                name: "Master",
                slides: [],
                formattedLyrics: [
                  {
                    id: "verse-1",
                    type: "Verse",
                    name: "Verse",
                    words: "Verse words",
                    slideSpan: 1,
                  },
                ],
                songOrder: [{ id: "order-1", name: "Verse" }],
              },
            ],
          },
        },
      },
    });

    render(<LyricsEditor />);
    await waitForLyricsEditorPanelReady();

    act(() => {
      lastLyricSectionToolsProps.onOpenImportDrawer();
    });

    await waitFor(() => {
      expect(lastAddSongSectionsDrawerProps.isOpen).toBe(true);
    });

    act(() => {
      lastAddSongSectionsDrawerProps.onImport([
        {
          id: "source-chorus",
          type: "Chorus",
          name: "Chorus",
          words: "Imported chorus words",
          slideSpan: 4,
        },
      ]);
    });

    await waitFor(() => {
      expect(
        lastLyricBoxesProps.formattedLyrics.find(
          (section: { id: string }) => section.id === "generated-id-1",
        ),
      ).toEqual(
        expect.objectContaining({
          id: "generated-id-1",
          type: "Chorus",
          words: "Imported chorus words",
          slideSpan: 1,
        }),
      );
    });

    expect(lastLyricBoxesProps.selectedSectionId).toBe("generated-id-1");
    expect(lastAddSongSectionsDrawerProps.isOpen).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(mockFormatSong).toHaveBeenCalledWith(
      expect.objectContaining({
        arrangements: [
          expect.objectContaining({
            songOrder: [
              { id: "order-1", name: "Verse" },
              { id: "generated-id-2", name: "Chorus" },
            ],
          }),
        ],
      }),
    );
  });

  it("can import sections without appending them to song order when the toggle is off", async () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            _id: "current-song",
            arrangements: [
              {
                id: "arr-1",
                name: "Master",
                slides: [],
                formattedLyrics: [
                  {
                    id: "verse-1",
                    type: "Verse",
                    name: "Verse",
                    words: "Verse words",
                    slideSpan: 1,
                  },
                ],
                songOrder: [],
              },
            ],
          },
        },
      },
    });

    render(<LyricsEditor />);
    await waitForLyricsEditorPanelReady();

    act(() => {
      lastLyricSectionToolsProps.onAddNewSectionsToSongOrderChange(false);
    });

    await waitFor(() => {
      expect(lastLyricSectionToolsProps.addNewSectionsToSongOrder).toBe(false);
    });

    act(() => {
      lastLyricSectionToolsProps.onOpenImportDrawer();
    });

    act(() => {
      lastAddSongSectionsDrawerProps.onImport([
        {
          id: "source-chorus",
          type: "Chorus",
          name: "Chorus",
          words: "Imported chorus words",
          slideSpan: 4,
        },
      ]);
    });

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(mockFormatSong).toHaveBeenCalledWith(
      expect.objectContaining({
        arrangements: [
          expect.objectContaining({
            songOrder: [],
          }),
        ],
      }),
    );
  });

  it("preserves unsaved copied arrangements when deleting a lyric section from a stale handler", async () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            arrangements: [
              {
                id: "arr-1",
                name: "Master",
                slides: [],
                formattedLyrics: [
                  {
                    id: "verse-1",
                    type: "Verse",
                    name: "Verse",
                    words: "Verse words",
                    slideSpan: 1,
                  },
                  {
                    id: "chorus-1",
                    type: "Chorus",
                    name: "Chorus",
                    words: "Chorus words",
                    slideSpan: 1,
                  },
                ],
                songOrder: [
                  { id: "order-1", name: "Verse" },
                  { id: "order-2", name: "Chorus" },
                ],
              },
            ],
          },
        },
      },
    });

    render(<LyricsEditor />);
    await waitForLyricsEditorPanelReady();

    const staleDeleteSection = lastLyricBoxesProps.onFormattedLyricsDelete;

    fireEvent.click(screen.getByRole("button", { name: "Copy Master" }));

    await waitFor(() => {
      expect(screen.getByText("Master copy")).toBeInTheDocument();
    });

    act(() => {
      staleDeleteSection(0);
    });

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(mockFormatSong).toHaveBeenCalledWith(
      expect.objectContaining({
        arrangements: expect.arrayContaining([
          expect.objectContaining({ id: "arr-1", name: "Master" }),
          expect.objectContaining({
            id: "copied-arrangement",
            name: "Master copy",
          }),
        ]),
      }),
    );
  });
});
