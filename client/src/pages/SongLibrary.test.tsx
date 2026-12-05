import React from "react";
import { configureStore } from "@reduxjs/toolkit";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";

import SongLibrary from "./SongLibrary";
import { itemLibraryUiSlice } from "../store/itemLibraryUiSlice";
import { createItemSlice } from "../store/createItemSlice";
import { ControllerInfoContext } from "../context/controllerInfo";
import { GlobalInfoContext } from "../context/globalInfo";
import { createMockControllerContext, createMockGlobalContext } from "../test/mocks";

jest.mock("../components/HomeToolbarMenu/HomeToolbarMenu", () => ({
  __esModule: true,
  default: () => <div>Home menu</div>,
}));

jest.mock("../containers/Songs/Songs", () => ({
  __esModule: true,
  default: (props: {
    songToOpen?: { songId: string; requestId: number } | null;
    onCreateNew?: () => void;
  }) => (
    <div data-testid="song-list">
      <button type="button" onClick={props.onCreateNew}>Open song creator</button>
      {props.songToOpen ? (
        <div data-testid="opened-song">
          {props.songToOpen.songId}:{props.songToOpen.requestId}
        </div>
      ) : null}
    </div>
  ),
}));

jest.mock("../containers/CreateItem/CreateItem", () => ({
  __esModule: true,
  default: (props: { onCreated?: (item: { _id: string; name: string }) => void }) => (
    <button
      type="button"
      onClick={() => props.onCreated?.({ _id: "created-song-42", name: "New Song" })}
    >
      Simulate successful song save
    </button>
  ),
}));

describe("SongLibrary", () => {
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
    expect(store.getState().itemLibraryUi.librarySearchValue).toBe("");
  });
});
