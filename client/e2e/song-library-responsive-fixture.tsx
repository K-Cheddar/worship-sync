import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import "../src/index.css";
import FilteredItems from "../src/components/FilteredItems/FilteredItems";
import AddSongToServicePlanDialog from "../src/pages/Services/AddSongToServicePlanDialog";
import { ControllerInfoContext } from "../src/context/controllerInfo";
import { GlobalInfoContext } from "../src/context/globalInfo";
import { PresentationControllerModeProvider } from "../src/context/presentationControllerMode";
import PrimaryNavigation from "../src/components/PrimaryNavigation/PrimaryNavigation";
import CreateItem from "../src/containers/CreateItem/CreateItem";
import { controllerProfilesSlice } from "../src/store/controllerProfilesSlice";
import { createItemSlice } from "../src/store/createItemSlice";
import { displayOutputsSlice } from "../src/store/displayOutputsSlice";
import { preferencesSlice } from "../src/store/preferencesSlice";
import type { DBItem, LibraryUsageContext } from "../src/types";
import type { LibraryFilter } from "../src/store/itemLibraryUiSlice";

const songNames = [
  "Amazing Grace",
  "A Long Song Title That Can Wrap Across The Narrow Library Row On A Small Screen",
  "Be Thou My Vision",
  "Come Thou Fount of Every Blessing",
  "Great Are You Lord",
  "Holy Spirit, Living Breath of God",
  "How Great Thou Art",
  "Santo, Santo, Santo — El Señor es bueno",
];

const songDocs = songNames.map((name, index) => ({
  _id: `responsive-song-${index + 1}`,
  docType: "item",
  name,
  type: "song",
  selectedArrangement: 0,
  arrangements: [{
    id: "default",
    name: "Default",
    formattedLyrics: index === songNames.length - 1
      ? [{ words: "Santo, santo, santo, digno es el Señor; su amor permanece para siempre." }]
      : [],
    songOrder: [],
    slides: [],
  }],
  slides: [],
  songMetadata: { artistName: index % 2 === 0 ? "Fixture artist" : "Traditional" },
  updatedAt: `2026-11-${String(index + 1).padStart(2, "0")}T12:00:00.000Z`,
  updatedBy: index % 2 === 0 ? "Fixture editor" : "Music team",
  ...(index === 0 ? {
    arrangements: [
      {
        id: "default",
        name: "Original",
        formattedLyrics: [{ id: "amazing-verse", type: "Verse", name: "Verse 1", words: "Amazing grace, how sweet the sound", slideSpan: 1 }],
        songOrder: [{ id: "amazing-verse", name: "Verse 1" }],
        slides: [],
      },
      {
        id: "acoustic",
        name: "Acoustic",
        formattedLyrics: [{ id: "acoustic-verse", type: "Verse", name: "Verse 1", words: "Amazing grace, how sweet the sound; a quiet acoustic arrangement", slideSpan: 1 }],
        songOrder: [{ id: "acoustic-verse", name: "Verse 1" }],
        slides: [],
      },
    ],
    songMetadata: {
      source: "manual",
      trackName: "Amazing Grace",
      artistName: "Chris Tomlin",
      albumName: "Amazing Grace",
      key: "G",
      authors: "John Newton",
      ccliSongNumber: "22025",
      copyright: "Public Domain",
      publisher: "Fixture Music",
      importedAt: "2026-11-20T12:00:00.000Z",
    },
    songLinks: [{ id: "tutorial", label: "Arrangement video", url: "https://example.com/arrangement" }],
  } : index === 2 ? { songMetadata: { artistName: "" } } : {}),
})) as DBItem[];
const customDoc = { _id: "responsive-custom", name: "Welcome slides", type: "free", docType: "item" } as DBItem;
const timerDoc = { _id: "responsive-timer", name: "Five minute timer", type: "timer", docType: "item" } as DBItem;
const docs = [...songDocs, customDoc, timerDoc];
const serviceItems = docs.map(({ _id, name, type }) => ({ _id, name, type, listId: `${_id}-row` }));
const createSyntheticSongs = (count: number): DBItem[] => Array.from({ length: count }, (_, index) => ({
  _id: `synthetic-song-${index + 1}`,
  docType: "item",
  name: `Synthetic Song ${index + 1}`,
  type: "song",
  selectedArrangement: 0,
  arrangements: [{
    id: "synthetic-default",
    name: "Default",
    formattedLyrics: index % 100 === 0 ? [{ words: "Synthetic verse one\n".repeat(80) }] : [],
    songOrder: [],
    slides: [],
  }],
  slides: [],
  songMetadata: { artistName: index % 7 === 0 ? "" : `Synthetic Artist ${index % 60}` },
})) as DBItem[];

const store = configureStore({
  reducer: {
    allDocs: (state = {
      session: 1,
      allSongDocs: songDocs,
      allFreeFormDocs: [],
      allTimerDocs: [],
      allBibleDocs: [],
      allServiceTimeDocs: [],
      allHeadingDocs: [],
      isInitialized: true,
      songLibraryDiagnostics: [],
    }) => state,
    createItem: createItemSlice.reducer,
    controllerProfiles: controllerProfilesSlice.reducer,
    displayOutputs: displayOutputsSlice.reducer,
    timers: (state = { timers: [], shouldUpdateTimers: false }) => state,
    undoable: (state = {
      present: {
        itemList: { outlineOwnerKey: "responsive-fixture", loadedOutlineId: "responsive-outline" },
        preferences: preferencesSlice.getInitialState(),
      },
    }) => state,
  },
  middleware: (getDefaultMiddleware) => getDefaultMiddleware({ serializableCheck: false }),
});

const database = {
  name: "responsive-fixture",
  get: async (id: string) => docs.find((doc) => doc._id === id),
  put: async () => ({ ok: true, rev: "fixture-revision" }),
  remove: async () => ({ ok: true }),
};

const globalInfo = {
  access: new URLSearchParams(window.location.search).get("access") || "music",
  churchId: "responsive-fixture-church",
  userId: "responsive-fixture-user",
  sessionKind: "human",
  database: "responsive-fixture",
  permissions: { services: "edit" },
  canEditServices: true,
} as any;
const controllerInfo = { db: database, isMobile: false, isPhone: false } as any;
const standaloneContext = new URLSearchParams(window.location.search).get("context") !== "controller";

const Fixture = () => {
  const standalone = standaloneContext;
  const creationMode = new URLSearchParams(window.location.search).get("create") === "1";
  const emptyLibrary = new URLSearchParams(window.location.search).get("empty") === "1";
  const largeLibrarySize = Number(new URLSearchParams(window.location.search).get("large") || 0);
  const fixtureDocs = emptyLibrary
    ? []
    : largeLibrarySize > 0
      ? [...docs, ...createSyntheticSongs(largeLibrarySize)]
      : docs;
  const fixtureItems = emptyLibrary || largeLibrarySize > 0
    ? fixtureDocs.map(({ _id, name, type }) => ({ _id, name, type, listId: `${_id}-row` }))
    : serviceItems;
  const [searchValue, setSearchValue] = useState("");
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilter>("all");
  const [songForPlan, setSongForPlan] = useState<DBItem | null>(null);
  const [songDetailsOpen, setSongDetailsOpen] = useState(false);
  const usageContext: LibraryUsageContext = standalone
    ? "standalone-song-library"
    : "controller-item-library";

  return (
    <Provider store={store}>
      <GlobalInfoContext.Provider value={globalInfo}>
        <ControllerInfoContext.Provider value={controllerInfo}>
          <PresentationControllerModeProvider>
            <MemoryRouter initialEntries={[creationMode ? "/song-library/create" : standalone ? "/song-library" : "/controller"]}>
              <main className={`flex h-dvh flex-col overflow-hidden bg-homepage-canvas text-white ${standalone ? "pb-[calc(64px_+_env(safe-area-inset-bottom))] lg:pb-0" : ""}`}>
                <header className="flex h-12 shrink-0 items-center border-b border-gray-700 px-4">
                  <h1 className="text-base font-semibold">
                    {standalone ? "Song Library" : "Controller Item Library"}
                  </h1>
                </header>
                <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col px-2 pb-3 pt-2 sm:px-4">
                  {creationMode ? (
                    <CreateItem
                      variant="embedded"
                      embeddedType="song"
                      draftContext="song-library"
                      onCancel={() => {}}
                      onCreated={() => {}}
                      onSelectExistingSong={() => {}}
                    />
                  ) : (
                    <FilteredItems
                      list={fixtureItems as any}
                      type="all"
                      heading="Songs"
                      label="item"
                      isLoading={false}
                      allDocs={fixtureDocs}
                      searchValue={searchValue}
                      setSearchValue={setSearchValue}
                      usageContext={usageContext}
                      libraryFilter={standalone ? "timer" : libraryFilter}
                      onLibraryFilterChange={standalone ? undefined : setLibraryFilter}
                      hideHeading={standalone}
                      onSongDetailsVisibilityChange={standalone ? setSongDetailsOpen : undefined}
                      onAddSongToServicePlan={globalInfo.canEditServices ? setSongForPlan : undefined}
                    />
                  )}
                </div>
                {standalone && !creationMode ? (
                  <GlobalInfoContext.Provider value={{ ...globalInfo, loginState: "success", canViewServices: true } as any}>
                    <PrimaryNavigation hidden={songDetailsOpen || Boolean(songForPlan)} />
                  </GlobalInfoContext.Provider>
                ) : null}
                <AddSongToServicePlanDialog
                  song={songForPlan}
                  onClose={() => setSongForPlan(null)}
                  onAttached={() => {}}
                />
              </main>
            </MemoryRouter>
          </PresentationControllerModeProvider>
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>
    </Provider>
  );
};

window.localStorage.setItem("worshipsync_presentation_controller_mode", standaloneContext ? "present" : "edit");
document.documentElement.classList.add("dark");
const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
createRoot(root).render(<Fixture />);
