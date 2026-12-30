import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import LyricsEditorPanel from "../src/containers/ItemEditor/LyricsEditorPanel";
import type { DBItem } from "../src/types";

const song = {
  _id: "lyrics-history-browser-song",
  _rev: "1-original",
  type: "song",
  name: "History guard test song",
  selectedArrangement: 0,
  slides: [],
  shouldSendTo: { projector: true, monitor: true, stream: true },
  arrangements: [{
    id: "history-test-master",
    name: "Master",
    slides: [],
    formattedLyrics: [],
    songOrder: [],
  }],
} as unknown as DBItem;

const initialState = {
  undoable: {
    present: {
      item: {
        ...song,
        hasPendingUpdate: false,
        hasRemoteUpdate: false,
        isLyricsEditorOpen: false,
        selectedBox: null,
        selectedSlide: 0,
      },
      preferences: { formattedLyricsPerRow: 3 },
    },
  },
  allDocs: { allSongDocs: [], isInitialized: true },
};
const store = configureStore({ reducer: (state = initialState) => state });

const App = () => {
  const [open, setOpen] = useState(true);
  return (
    <Provider store={store}>
      <button type="button" onClick={() => setOpen(true)}>Open editor</button>
      <button type="button" onClick={() => setOpen(false)}>Tear down editor</button>
      {open ? (
        <LyricsEditorPanel song={song} onClose={() => setOpen(false)} />
      ) : null}
    </Provider>
  );
};

window.history.replaceState({ route: "lyrics-editor-page" }, "", window.location.href);
window.history.pushState({ route: "base" }, "", window.location.href);
createRoot(document.getElementById("root")!).render(<App />);
