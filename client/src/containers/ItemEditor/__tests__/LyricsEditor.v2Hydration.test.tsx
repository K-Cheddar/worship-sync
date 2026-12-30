import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DBItem } from "../../../types";
import { ControllerInfoContext } from "../../../context/controllerInfo";
import LyricsEditor from "../LyricsEditor";
import * as persistence from "../../../utils/songPersistence";
import { setActiveContentDatabase } from "../../../store/deferredItemMutations";
import type { ItemContentOwner } from "../../../types";

jest.mock("../../../hooks", () => ({
  useDispatch: () => jest.fn(),
  useSelector: (selector: (state: unknown) => unknown) => selector({ undoable: { present: { item: { type: "song", isLyricsEditorOpen: false } } } }),
}));
jest.mock("../LyricsEditorPanel", () => ({
  __esModule: true,
  default: function MockLyricsEditorPanel({ song, onSaveLyrics }: { song: DBItem; onSaveLyrics?: (payload: { baselineSong: DBItem; arrangements: DBItem["arrangements"]; selectedArrangement: number }) => Promise<void> }) {
    const React = jest.requireActual<typeof import("react")>("react");
    const [draft, setDraft] = React.useState("");
    return (
      <div>
        <span>{song.name}: {song.arrangements[0].slides.length} authored slides</span>
        <textarea aria-label="Unsaved editor draft" value={draft} onChange={(event) => setDraft(event.target.value)} />
        <button onClick={() => { void onSaveLyrics?.({ baselineSong: song, arrangements: song.arrangements, selectedArrangement: 0 }).catch(() => undefined); }}>Save hydrated lyrics</button>
      </div>
    );
  },
}));
const fullSong = (id = "song-1"): DBItem => ({
  _id: id, type: "song", name: id, selectedArrangement: 0, slides: [],
  arrangements: [{ id: "a", name: "Master", formattedLyrics: [], songOrder: [],
    monitorLayout: { currentFontSizePx: 30, nextFontSizePx: 28 },
    slides: [{ id: "s", type: "Verse", name: "Verse", boxes: [{ id: "box", words: "Authored text", width: 1920, height: 1080 }] }],
  }],
} as unknown as DBItem);
const projection = (id = "song-1") => {
  const docs = persistence.serializeSongToV2Documents(fullSong(id));
  return persistence.buildSongV2LibraryProjection(docs.root, docs.arrangements);
};
const testOwner: ItemContentOwner = { scopeId: "lyrics-test/account-a", databaseKey: "lyrics-test", churchId: "church-test", accountId: "account-a" };
const ownerFor = (accountId: string): ItemContentOwner => ({ ...testOwner, scopeId: `lyrics-test/${accountId}`, accountId });
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
};
const editor = (
  db: PouchDB.Database,
  song: DBItem,
  save?: (payload: { baselineSong: DBItem; arrangements: DBItem["arrangements"]; selectedArrangement: number }) => Promise<void>,
  owner = testOwner,
  onClose = jest.fn(),
) => {
  setActiveContentDatabase(owner, db);
  return (
  <ControllerInfoContext.Provider value={{ db } as never}>
    <LyricsEditor song={song} isOpen onClose={onClose} onSaveLyrics={save} />
  </ControllerInfoContext.Provider>
  );
};

describe("library lyrics editor exact v2 hydration", () => {
  afterEach(() => {
    setActiveContentDatabase(null);
    jest.restoreAllMocks();
  });

  it("loads slides before initializing the draft and passes that exact song as the save baseline", async () => {
    const docs = persistence.serializeSongToV2Documents(fullSong());
    const documents = new Map([docs.root, ...docs.arrangements, ...docs.slides].map((doc) => [doc._id, doc]));
    const db = {
      get: jest.fn(async (id: string) => documents.get(id)),
      allDocs: jest.fn(async ({ keys }: { keys: string[] }) => ({ rows: keys.map((id) => ({ doc: documents.get(id) })) })),
    } as unknown as PouchDB.Database;
    const librarySong = projection();
    const save = jest.fn().mockResolvedValue(undefined);
    render(editor(db, librarySong, save));
    expect(screen.queryByRole("button", { name: "Save hydrated lyrics" })).not.toBeInTheDocument();
    await screen.findByText("song-1: 1 authored slides");
    fireEvent.click(screen.getByRole("button", { name: "Save hydrated lyrics" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
      baselineSong: expect.objectContaining({ docType: "song-v2-root", arrangements: [expect.objectContaining({ slides: fullSong().arrangements[0].slides })] }),
      arrangements: expect.arrayContaining([expect.objectContaining({ slides: fullSong().arrangements[0].slides })]),
      selectedArrangement: 0,
    })));
    expect(db.get).toHaveBeenCalledWith(docs.root._id);
    expect(documents.get(docs.slides[0]._id)).toEqual(docs.slides[0]);
  });

  it("rehydrates changed child documents when the root revision is unchanged", async () => {
    let onChange: ((change: { id: string }) => void) | undefined;
    const feed: { on: jest.Mock; cancel: jest.Mock } = {
      on: jest.fn(),
      cancel: jest.fn(),
    };
    feed.on = jest.fn((event: string, callback: (change: { id: string }) => void) => {
        if (event === "change") onChange = callback;
        return feed;
      });
    const db = { changes: jest.fn(() => feed) } as unknown as PouchDB.Database;
    const first = { ...fullSong(), _rev: "5-root", docType: "song-v2-root" as const };
    const updated = {
      ...first,
      arrangements: [{
        ...first.arrangements[0],
        slides: [...first.arrangements[0].slides, {
          id: "second-slide",
          type: "Chorus",
          name: "Chorus",
          boxes: [{ id: "second-box", words: "New child text", width: 1920, height: 1080 }],
        }],
      }],
    };
    const loadSong = jest.spyOn(persistence, "loadSong")
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(updated as DBItem);
    const owner = ownerFor("same-revision-child-update");
    render(editor(db, { ...projection(), _rev: "5-root" }, undefined, owner));
    await screen.findByText("song-1: 1 authored slides");
    expect(loadSong).toHaveBeenCalledTimes(1);
    expect(onChange).toEqual(expect.any(Function));

    await act(async () => {
      onChange?.({ id: persistence.getSongV2SlideDocId("song-1", "a", "second-slide") });
      await Promise.resolve();
    });
    expect(await screen.findByText("song-1: 2 authored slides")).toBeInTheDocument();
    expect(loadSong).toHaveBeenCalledTimes(2);
    expect(db.changes).toHaveBeenCalledWith({ since: "now", live: true, include_docs: false });
  });

  it("keeps the active editor and unsaved draft when a background prop hydration fails", async () => {
    const feed: { on: jest.Mock; cancel: jest.Mock } = {
      on: jest.fn(),
      cancel: jest.fn(),
    };
    feed.on.mockReturnValue(feed);
    const db = { changes: jest.fn(() => feed) } as unknown as PouchDB.Database;
    jest.spyOn(persistence, "loadSong")
      .mockResolvedValueOnce(fullSong())
      .mockRejectedValueOnce(new Error("Temporary background read failure"));
    const owner = ownerFor("background-read-failure");
    const view = render(editor(db, projection(), undefined, owner));
    await screen.findByText("song-1: 1 authored slides");
    fireEvent.change(screen.getByRole("textbox", { name: "Unsaved editor draft" }), {
      target: { value: "Local unsaved words" },
    });

    view.rerender(editor(db, { ...projection(), _rev: "6-root" }, undefined, owner));
    await waitFor(() => expect(persistence.loadSong).toHaveBeenCalledTimes(2));

    expect(screen.getByText("song-1: 1 authored slides")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Unsaved editor draft" })).toHaveValue("Local unsaved words");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("coalesces prop and child refreshes and ignores a stale response from the previous hydration lifecycle", async () => {
    let onChange: ((change: { id: string }) => void) | undefined;
    const feeds: Array<{ on: jest.Mock; cancel: jest.Mock }> = [];
    const db = {
      changes: jest.fn(() => {
        const feed: { on: jest.Mock; cancel: jest.Mock } = {
          on: jest.fn((event: string, callback: (change: { id: string }) => void) => {
            if (event === "change") onChange = callback;
            return feed;
          }),
          cancel: jest.fn(),
        };
        feeds.push(feed);
        return feed;
      }),
    } as unknown as PouchDB.Database;
    const staleChildRead = deferred<DBItem>();
    const stalePropRead = deferred<DBItem>();
    const latestRead = deferred<DBItem>();
    const baseSong = { ...fullSong(), docType: "song-v2-root" as const };
    const latestSong = { ...baseSong, name: "Newest saved song", _rev: "7-root" };
    const loadSong = jest.spyOn(persistence, "loadSong")
      .mockResolvedValueOnce(baseSong)
      .mockReturnValueOnce(staleChildRead.promise)
      .mockReturnValueOnce(stalePropRead.promise)
      .mockReturnValueOnce(latestRead.promise);
    const owner = ownerFor("overlapping-refreshes");
    const view = render(editor(db, projection(), undefined, owner));
    await screen.findByText("song-1: 1 authored slides");

    act(() => onChange?.({ id: persistence.getSongV2SlideDocId("song-1", "a", "old-child") }));
    await waitFor(() => expect(loadSong).toHaveBeenCalledTimes(2));

    const refreshedProjection = { ...projection(), _rev: "6-root" };
    view.rerender(editor(db, refreshedProjection, undefined, owner));
    await waitFor(() => expect(loadSong).toHaveBeenCalledTimes(3));
    await act(async () => {
      staleChildRead.resolve({ ...baseSong, name: "Stale child result" });
      await Promise.resolve();
    });
    expect(screen.queryByText("Stale child result: 1 authored slides")).not.toBeInTheDocument();

    act(() => onChange?.({ id: persistence.getSongV2SlideDocId("song-1", "a", "new-child") }));
    await act(async () => {
      stalePropRead.resolve({ ...baseSong, name: "Older prop result" });
      await Promise.resolve();
    });
    await waitFor(() => expect(loadSong).toHaveBeenCalledTimes(4));
    await act(async () => {
      latestRead.resolve(latestSong);
      await Promise.resolve();
    });

    expect(await screen.findByText("Newest saved song: 1 authored slides")).toBeInTheDocument();
    expect(screen.queryByText("Older prop result: 1 authored slides")).not.toBeInTheDocument();
    expect(feeds[0].cancel).toHaveBeenCalled();
  });

  it("ignores a stale hydration after switching songs", async () => {
    let resolveOld!: (song: DBItem) => void;
    const oldLoad = new Promise<DBItem>((resolve) => { resolveOld = resolve; });
    const newSong = { ...fullSong("new"), docType: "song-v2-root" as const };
    jest.spyOn(persistence, "loadSong").mockImplementation(async (_db, id) => id === "old" ? oldLoad : newSong);
    const db = {} as PouchDB.Database;
    const view = render(editor(db, projection("old")));
    view.rerender(editor(db, projection("new")));
    await screen.findByText("new: 1 authored slides");
    await act(async () => { resolveOld(fullSong("old")); });
    expect(screen.queryByText("old: 1 authored slides")).not.toBeInTheDocument();
    expect(screen.getByText("new: 1 authored slides")).toBeInTheDocument();
  });

  it("does not carry a loaded editor across database owners for the same song id", async () => {
    const dbA = {} as PouchDB.Database;
    const dbB = {} as PouchDB.Database;
    const songA = { ...fullSong("shared-song"), name: "Account A version", docType: "song-v2-root" as const };
    const songB = { ...fullSong("shared-song"), name: "Account B version", docType: "song-v2-root" as const };
    const loadSong = jest.spyOn(persistence, "loadSong").mockImplementation(async (db) => db === dbA ? songA : songB);
    const save = jest.fn().mockResolvedValue(undefined);
    const view = render(editor(dbA, projection("shared-song"), save, ownerFor("account-a")));
    await screen.findByText("Account A version: 1 authored slides");

    view.rerender(editor(dbB, projection("shared-song"), save, ownerFor("account-b")));
    expect(await screen.findByRole("alert")).toHaveTextContent("song library changed while this editor was open");
    expect(screen.queryByText("Account B version: 1 authored slides")).not.toBeInTheDocument();
    expect(loadSong).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();

    view.rerender(editor(dbA, projection("shared-song"), save, ownerFor("account-a")));
    expect(await screen.findByText("Account A version: 1 authored slides")).toBeInTheDocument();

    const ownerChurchB = { ...ownerFor("account-a"), churchId: "church-b", scopeId: "lyrics-test/church-b/account-a" };
    view.rerender(editor(dbB, projection("shared-song"), save, ownerChurchB));
    expect(await screen.findByRole("alert")).toHaveTextContent("song library changed while this editor was open");
    expect(loadSong).toHaveBeenCalledTimes(2);
    expect(save).not.toHaveBeenCalled();

    view.rerender(editor(dbA, projection("shared-song"), save, ownerFor("account-a")));
    expect(await screen.findByText("Account A version: 1 authored slides")).toBeInTheDocument();
    expect(loadSong).toHaveBeenCalledTimes(3);
  });

  it("can close during loading and ignores that request after reopening the same song", async () => {
    let resolveOld!: (song: DBItem) => void;
    const pending = new Promise<DBItem>((resolve) => { resolveOld = resolve; });
    const loaded = { ...fullSong(), docType: "song-v2-root" as const };
    jest.spyOn(persistence, "loadSong").mockReturnValueOnce(pending).mockResolvedValueOnce(loaded);
    const db = {} as PouchDB.Database;
    const librarySong = projection();
    const onClose = jest.fn();
    const view = render(editor(db, librarySong, undefined, testOwner, onClose));
    expect(screen.getByRole("status")).toHaveTextContent("Loading lyrics editor");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    view.rerender(<ControllerInfoContext.Provider value={{ db } as never}><LyricsEditor song={librarySong} isOpen={false} onClose={onClose} /></ControllerInfoContext.Provider>);
    view.rerender(editor(db, librarySong));
    await screen.findByText("song-1: 1 authored slides");
    await act(async () => { resolveOld({ ...fullSong(), name: "Stale" }); });
    expect(screen.queryByText("Stale: 1 authored slides")).not.toBeInTheDocument();
  });

  it("shows a recoverable error without opening an empty draft when hydration fails", async () => {
    jest.spyOn(persistence, "loadSong").mockRejectedValue(new Error("Missing slide"));
    render(editor({} as PouchDB.Database, projection()));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load this song");
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save hydrated lyrics" })).not.toBeInTheDocument();
  });
});
