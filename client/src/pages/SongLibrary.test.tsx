import React, { useEffect, useRef, useState } from "react";
import { configureStore } from "@reduxjs/toolkit";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter, useLocation } from "react-router-dom";

import SongLibrary from "./SongLibrary";
import { itemLibraryUiSlice } from "../store/itemLibraryUiSlice";
import { createItemSlice, initialCreateItemState } from "../store/createItemSlice";
import { ControllerInfoContext } from "../context/controllerInfo";
import { GlobalInfoContext } from "../context/globalInfo";
import { createMockControllerContext, createMockGlobalContext } from "../test/mocks";
import {
  readCreateItemDraft,
  resolveCreateItemDraftOwner,
  saveCreateItemDraft,
  saveCreateItemDraftIfUnchanged,
  getCreateItemDraftStorageKey,
} from "../utils/createItemDraftPersistence";

jest.mock("../components/HomeToolbarMenu/HomeToolbarMenu", () => ({
  __esModule: true,
  default: () => <div>Home menu</div>,
}));

jest.mock("../containers/Toolbar/ToolbarElements/UserSection", () => ({
  __esModule: true,
  default: () => <div>Account</div>,
}));

jest.mock("../containers/Songs/Songs", () => ({
  __esModule: true,
  default: function MockSongs(props: {
    songToOpen?: { songId: string; requestId: number } | null;
    onCreateNew?: () => void;
    onSongDetailsVisibilityChange?: (isOpen: boolean) => void;
  }) {
    const { songToOpen, onCreateNew, onSongDetailsVisibilityChange } = props;
    const [detailsOpen, setDetailsOpen] = useState(false);
    const lastRequestId = useRef<number | null>(null);
    const { pathname } = useLocation();
    useEffect(() => {
      if (!songToOpen || songToOpen.requestId === lastRequestId.current) return;
      lastRequestId.current = songToOpen.requestId;
      setDetailsOpen(true);
    }, [songToOpen]);
    useEffect(() => {
      onSongDetailsVisibilityChange?.(detailsOpen);
    }, [detailsOpen, onSongDetailsVisibilityChange]);
    useEffect(() => {
      if (pathname === "/song-library/create") setDetailsOpen(false);
    }, [pathname]);
    return (
      <div data-testid="song-list">
        <button type="button" onClick={onCreateNew}>Open song creator</button>
        {detailsOpen && songToOpen ? (
          <>
            <div data-testid="opened-song">{songToOpen.songId}:{songToOpen.requestId}</div>
            <button type="button" onClick={() => setDetailsOpen(false)}>Close song details</button>
          </>
        ) : null}
      </div>
    );
  },
}));

jest.mock("../containers/CreateItem/CreateItem", () => ({
  __esModule: true,
  default: (props: {
    onCreated?: (
      item: { _id: string; name: string },
      result?: { draftCleanupStatus: "cleared" | "conflict" | "unavailable" },
    ) => void;
    onSelectExistingSong?: (song: { _id: string; name: string; type: "song" }) => void;
  }) => (
    <>
      <button
        type="button"
        onClick={() => props.onSelectExistingSong?.({ _id: "duplicate-song-42", name: "Existing Song", type: "song" })}
      >
        Open duplicate song
      </button>
      <button
        type="button"
        onClick={() => props.onCreated?.({ _id: "created-song-42", name: "New Song" }, { draftCleanupStatus: "cleared" })}
      >
        Simulate successful song save
      </button>
      <button
        type="button"
        onClick={() => props.onCreated?.({ _id: "created-song-43", name: "Saved Song" }, { draftCleanupStatus: "unavailable" })}
      >
        Simulate song save with draft cleanup failure
      </button>
    </>
  ),
}));

const SongLibraryLocationProbe = () => {
  const location = useLocation();
  return <output data-testid="song-library-location-state">{JSON.stringify(location.state)}</output>;
};

describe("SongLibrary", () => {
  beforeEach(() => localStorage.clear());

  it("clears the old search and opens the newly saved song details", async () => {
    const store = configureStore({
      reducer: {
        itemLibraryUi: itemLibraryUiSlice.reducer,
        createItem: createItemSlice.reducer,
      } as any,
      preloadedState: {
        itemLibraryUi: { libraryFilter: "song", librarySearchValue: "old search" },
      } as any,
    } as any);

    render(
      <Provider store={store}>
        <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <MemoryRouter initialEntries={["/song-library/create"]}>
              <SongLibrary />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Simulate successful song save" }));

    expect(await screen.findByText("Song created. Review its lyrics and arrangements.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("opened-song")).toHaveTextContent("created-song-42:1"));
    expect(screen.queryByRole("navigation", { name: "Primary navigation" })).not.toBeInTheDocument();
    const songLibraryShell = screen.getByRole("main");
    expect(songLibraryShell).not.toHaveClass("max-lg:pb-[var(--app-primary-navigation-height)]");
    fireEvent.click(screen.getByRole("button", { name: "Close song details" }));
    expect(await screen.findByRole("navigation", { name: "Primary navigation" })).toBeInTheDocument();
    expect(songLibraryShell).toHaveClass("max-lg:pb-[var(--app-primary-navigation-height)]");
    expect(store.getState().itemLibraryUi.librarySearchValue).toBe("");
  });

  it("opens an existing-song recovery target from the Home route state and clears that state", async () => {
    const store = configureStore({
      reducer: {
        itemLibraryUi: itemLibraryUiSlice.reducer,
        createItem: createItemSlice.reducer,
      } as any,
    } as any);

    render(
      <Provider store={store}>
        <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <MemoryRouter initialEntries={[{
              pathname: "/song-library",
              state: { openSongId: "recoverable-existing-song" },
            }]}>
              <SongLibrary />
              <SongLibraryLocationProbe />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    expect(await screen.findByTestId("opened-song")).toHaveTextContent("recoverable-existing-song:1");
    await waitFor(() => expect(screen.getByTestId("song-library-location-state")).toHaveTextContent("null"));
  });

  it("restores navigation after opening a duplicate and supports a repeated request for the same song", async () => {
    const store = configureStore({
      reducer: {
        itemLibraryUi: itemLibraryUiSlice.reducer,
        createItem: createItemSlice.reducer,
      } as any,
    } as any);

    render(
      <Provider store={store}>
        <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <MemoryRouter initialEntries={["/song-library"]}>
              <SongLibrary />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open song creator" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open duplicate song" }));
    expect(await screen.findByTestId("opened-song")).toHaveTextContent("duplicate-song-42:1");
    expect(screen.queryByRole("navigation", { name: "Primary navigation" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close song details" }));
    expect(await screen.findByRole("navigation", { name: "Primary navigation" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Open song creator" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open duplicate song" }));
    expect(await screen.findByTestId("opened-song")).toHaveTextContent("duplicate-song-42:2");
    expect(screen.queryByRole("navigation", { name: "Primary navigation" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close song details" }));
    expect(await screen.findByRole("navigation", { name: "Primary navigation" })).toBeInTheDocument();
  });

  it("warns when a successful create leaves its recovery draft on the device", async () => {
    localStorage.clear();
    const globalContext = createMockGlobalContext();
    const owner = resolveCreateItemDraftOwner({
      churchId: globalContext.churchId,
      userId: globalContext.userId,
      hostId: globalContext.hostId,
      sessionKind: globalContext.sessionKind,
      loginState: globalContext.loginState,
      databaseKey: globalContext.database,
      context: "song-library",
    });
    expect(saveCreateItemDraft(owner, {
      ...initialCreateItemState,
      name: "Saved Song",
      text: "Lyrics",
    })).toBe(true);

    const store = configureStore({
      reducer: {
        itemLibraryUi: itemLibraryUiSlice.reducer,
        createItem: createItemSlice.reducer,
      } as any,
    } as any);

    render(
      <Provider store={store}>
        <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
          <GlobalInfoContext.Provider value={globalContext as any}>
            <MemoryRouter initialEntries={["/song-library/create"]}>
              <SongLibrary />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Simulate song save with draft cleanup failure" }));

    expect(await screen.findByText(
      "Song created, but this device could not remove the saved recovery draft. Review it before creating another song.",
    )).toBeInTheDocument();
    expect(screen.getByText(
      "A saved recovery draft remains after song creation. Review it before creating another song.",
    )).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review saved draft" })).toBeInTheDocument();
    expect(readCreateItemDraft(owner)).toMatchObject({ name: "Saved Song", text: "Lyrics" });
    expect(getCreateItemDraftStorageKey(owner)).not.toBeNull();
  });

  it("keeps a newer draft when another screen changes it during discard confirmation", async () => {
    const owner = resolveCreateItemDraftOwner({
      churchId: "church-1",
      userId: "test-user-id",
      hostId: "test-host",
      sessionKind: "human",
      loginState: "success",
      databaseKey: "test",
      context: "song-library",
    });
    const originalDraft = { ...initialCreateItemState, name: "Original title", text: "Original lyrics" };
    const newerDraft = { ...initialCreateItemState, name: "Updated title", text: "Updated lyrics" };
    expect(saveCreateItemDraft(owner, originalDraft)).toBe(true);

    const store = configureStore({
      reducer: {
        itemLibraryUi: itemLibraryUiSlice.reducer,
        createItem: createItemSlice.reducer,
      } as any,
    } as any);

    render(
      <Provider store={store}>
        <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <MemoryRouter initialEntries={["/song-library"]}>
              <SongLibrary />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Discard draft" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toBeInTheDocument();
    expect(saveCreateItemDraftIfUnchanged(owner, newerDraft, originalDraft).status).toBe("saved");

    const confirmButtons = within(dialog).getAllByRole("button", { name: "Discard draft" });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);

    expect(
      await within(dialog).findAllByText(
        "The saved draft changed or was cleared in another screen. Reopen it and review the latest version before discarding.",
      ),
    ).not.toHaveLength(0);
    expect(readCreateItemDraft(owner)).toMatchObject({ name: "Updated title", text: "Updated lyrics" });
  });

  it("suppresses primary navigation during draft confirmation and restores it after dismissal", async () => {
    const owner = resolveCreateItemDraftOwner({
      churchId: "church-1",
      userId: "test-user-id",
      hostId: "test-host",
      sessionKind: "human",
      loginState: "success",
      databaseKey: "test",
      context: "song-library",
    });
    expect(saveCreateItemDraft(owner, { ...initialCreateItemState, name: "Keep this draft", text: "Words" })).toBe(true);
    const store = configureStore({
      reducer: { itemLibraryUi: itemLibraryUiSlice.reducer, createItem: createItemSlice.reducer } as any,
    } as any);

    render(
      <Provider store={store}>
        <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <MemoryRouter initialEntries={["/song-library"]}>
              <SongLibrary />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Discard draft" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(screen.queryByRole("navigation", { name: "Primary navigation" })).not.toBeInTheDocument());
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep draft" }));
    expect(await screen.findByRole("navigation", { name: "Primary navigation" })).toBeInTheDocument();
  });

  it("reports a storage failure accurately when discarding a saved draft", async () => {
    const owner = resolveCreateItemDraftOwner({
      churchId: "church-1",
      userId: "test-user-id",
      hostId: "test-host",
      sessionKind: "human",
      loginState: "success",
      databaseKey: "test",
      context: "song-library",
    });
    const draft = { ...initialCreateItemState, name: "Keep this draft", text: "Words" };
    expect(saveCreateItemDraft(owner, draft)).toBe(true);
    const key = getCreateItemDraftStorageKey(owner)!;
    const originalRemoveItem = Storage.prototype.removeItem;
    const removeItem = jest.spyOn(Storage.prototype, "removeItem").mockImplementation(function (this: Storage, storageKey: string) {
      if (storageKey === key) throw new DOMException("Storage blocked", "SecurityError");
      return originalRemoveItem.call(this, storageKey);
    });

    const store = configureStore({
      reducer: {
        itemLibraryUi: itemLibraryUiSlice.reducer,
        createItem: createItemSlice.reducer,
      } as any,
    } as any);

    try {
      render(
        <Provider store={store}>
          <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
            <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
              <MemoryRouter initialEntries={["/song-library"]}>
                <SongLibrary />
              </MemoryRouter>
            </GlobalInfoContext.Provider>
          </ControllerInfoContext.Provider>
        </Provider>,
      );

      fireEvent.click(screen.getByRole("button", { name: "Discard draft" }));
      const dialog = await screen.findByRole("dialog");
      fireEvent.click(within(dialog).getByRole("button", { name: "Discard draft" }));

      expect(dialog).toHaveTextContent(
        "This device could not remove the saved draft. It remains on this device; try again when storage is available.",
      );
      expect(readCreateItemDraft(owner)).toMatchObject({ name: "Keep this draft", text: "Words" });
    } finally {
      removeItem.mockRestore();
    }
  });
});
