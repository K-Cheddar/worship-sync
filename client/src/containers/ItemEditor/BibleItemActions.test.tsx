import { configureStore } from "@reduxjs/toolkit";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { ItemState } from "../../types";
import BibleItemActions from "./BibleItemActions";
import bibleReducer, {
  applyChurchDefaultVersion,
  beginVersionScope,
} from "../../store/bibleSlice";

let mockDispatch = jest.fn();

jest.mock("../../hooks", () => ({
  useDispatch: () => mockDispatch,
  useSelector: () => false,
}));

jest.mock("../../context/activeController", () => ({
  useControllerBasePath: () => "/controller",
}));

jest.mock("../../context/churchBibleVersion", () => ({
  useChurchBibleVersion: () => ({ scopeKey: "church-session" }),
}));

describe("BibleItemActions", () => {
  it("initializes the controller scope before opening a saved translation", () => {
    const store = configureStore({
      reducer: {
        bible: bibleReducer,
        undoable: (state = { present: { item: { isSectionLoading: false } } }) => state,
      },
    });
    mockDispatch = jest.fn((action: unknown) => store.dispatch(action as never));
    const item: ItemState = {
      _id: "saved-bible",
      name: "Genesis 1 ESV",
      type: "bible",
      selectedArrangement: 0,
      arrangements: [],
      slides: [],
      shouldSendTo: { projector: false, monitor: false, stream: false },
      bibleInfo: {
        book: "Genesis",
        chapter: "1",
        version: "ESV",
        verses: [],
        fontMode: "fit",
      },
      selectedSlide: 0,
      selectedBox: 0,
    };

    render(
      <MemoryRouter>
        <BibleItemActions item={item} />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open Chapter" }));

    expect(store.getState().bible.versionScopeKey).toBe("church-session");
    expect(store.getState().bible.version).toBe("esv");

    // The controller's mount effect sees the same scope, and a late default
    // response cannot replace the saved item's explicit translation.
    store.dispatch(beginVersionScope("church-session"));
    store.dispatch(applyChurchDefaultVersion({
      scopeKey: "church-session",
      version: "nkjv",
    }));

    expect(store.getState().bible.version).toBe("esv");
  });
});
