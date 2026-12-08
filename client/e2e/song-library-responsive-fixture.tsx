import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import "../src/index.css";
import FilteredItems from "../src/components/FilteredItems/FilteredItems";
import AddSongToServicePlanDialog from "../src/pages/Services/AddSongToServicePlanDialog";
import { ControllerInfoContext } from "../src/context/controllerInfo";
import { GlobalInfoContext } from "../src/context/globalInfo";
import { ToastProvider } from "../src/context/toastContext";
import { PresentationControllerModeProvider } from "../src/context/presentationControllerMode";
import { ActiveControllerProvider } from "../src/context/activeController";
import ControllerPageShell from "../src/components/ControllerPageShell/ControllerPageShell";
import PrimaryNavigation from "../src/components/PrimaryNavigation/PrimaryNavigation";
import Button from "../src/components/Button/Button";
import CreateItem from "../src/containers/CreateItem/CreateItem";
import LyricsEditor from "../src/containers/ItemEditor/LyricsEditor";
import { itemSlice, setIsLyricsEditorOpen } from "../src/store/itemSlice";
import { useSelector } from "../src/hooks";
import { PRESENTATION_CONTROLLER_ID } from "../src/utils/controllerProfiles";
import { controllerProfilesSlice } from "../src/store/controllerProfilesSlice";
import { createItemSlice } from "../src/store/createItemSlice";
import { displayOutputsSlice } from "../src/store/displayOutputsSlice";
import { autosaveIndicatorSlice } from "../src/store/autosaveIndicatorSlice";
import { overlaySlice } from "../src/store/overlaySlice";
import { overlaysSlice } from "../src/store/overlaysSlice";
import { overlayTemplatesSlice } from "../src/store/overlayTemplatesSlice";
import { preferencesSlice } from "../src/store/preferencesSlice";
import type { DBItem, LibraryUsageContext } from "../src/types";
import type { LibraryFilter } from "../src/store/itemLibraryUiSlice";
import { setActiveContentDatabase } from "../src/store/deferredItemMutations";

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
const editorFixtureMode = new URLSearchParams(window.location.search).get("editor") === "1";
const controllerEditorFixtureMode = new URLSearchParams(window.location.search).get("controller-editor") === "1";
const controllerEditorSong = {
  _id: "controller-editor-song",
  docType: "item",
  type: "song",
  name: "Grace for Every Season",
  selectedArrangement: 0,
  selectedSlide: 1,
  selectedBox: 1,
  isLyricsEditorOpen: true,
  shouldSendTo: { projector: true, monitor: true, stream: true },
  slides: [],
  arrangements: [{
    id: "controller-editor-original",
    name: "Original",
    formattedLyrics: [
      { id: "controller-verse", type: "Verse", name: "Verse 1", words: "When morning breaks across the hills,\nYour mercy meets us where we are.", slideSpan: 1 },
      { id: "controller-chorus", type: "Chorus", name: "Chorus", words: "Grace for every season,\nHope for every day.", slideSpan: 1 },
      { id: "controller-long-bridge", type: "Bridge", name: "Bridge for the Long Responsive Song Order Preview", words: "In every language, every place,\nWe lift one song of thanks.", slideSpan: 1 },
    ],
    songOrder: [
      { id: "controller-order-verse", name: "Verse 1" },
      { id: "controller-order-chorus-one", name: "Chorus" },
      { id: "controller-order-chorus-two", name: "Chorus" },
      { id: "controller-order-long-bridge", name: "Bridge for the Long Responsive Song Order Preview" },
    ],
    slides: [{
      id: "controller-preview-slide",
      name: "Verse 1",
      type: "Verse",
      boxes: [
        { id: "controller-preview-background", words: "", width: 1920, height: 1080 },
        { id: "controller-preview-words", words: "When morning breaks across the hills", width: 1920, height: 1080, fontSize: 42, fontColor: "#ffffff", transparent: true },
      ],
    }],
  }, {
    id: "controller-editor-acoustic",
    name: "Acoustic",
    formattedLyrics: [
      { id: "controller-acoustic-verse", type: "Verse", name: "Verse 1", words: "A quieter melody, the same words together.", slideSpan: 1 },
    ],
    songOrder: [{ id: "controller-acoustic-order-verse", name: "Verse 1" }],
    slides: [],
  }],
} as DBItem;
const controllerEditorItem = {
  ...itemSlice.getInitialState(),
  ...controllerEditorSong,
} as DBItem;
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
    autosaveIndicator: autosaveIndicatorSlice.reducer,
    controllerProfiles: controllerProfilesSlice.reducer,
    displayOutputs: displayOutputsSlice.reducer,
    timers: (state = { timers: [], shouldUpdateTimers: false }) => state,
    undoable: (state = {
      past: [],
      present: {
        ...(controllerEditorFixtureMode ? { item: controllerEditorItem } : editorFixtureMode ? { item: {
          _id: "responsive-controller-song",
          type: "song",
          name: "Controller fixture song",
          selectedArrangement: 0,
          selectedSlide: 1,
          selectedBox: 1,
          arrangements: [],
          slides: [],
          shouldSendTo: { projector: true, monitor: true, stream: true },
        } } : {}),
        itemList: { outlineOwnerKey: "responsive-fixture", loadedOutlineId: "responsive-outline" },
                overlay: overlaySlice.getInitialState(),
                overlays: overlaysSlice.getInitialState(),
                overlayTemplates: overlayTemplatesSlice.getInitialState(),
        preferences: preferencesSlice.getInitialState(),
      },
      future: [],
    }, action) => {
      if (action.type === setIsLyricsEditorOpen.type && state.present.item) {
        return {
          ...state,
          present: {
            ...state.present,
            item: { ...state.present.item, isLyricsEditorOpen: action.payload },
          },
        };
      }
      return state;
    },
  },
  middleware: (getDefaultMiddleware) => getDefaultMiddleware({ serializableCheck: false }),
});

let currentEditorDocument: DBItem | null = null;
const database = {
  name: "responsive-fixture",
  get: async (id: string) => {
    if (currentEditorDocument?._id === id) return currentEditorDocument;
    const document = docs.find((doc) => doc._id === id);
    if (document) return document;
    throw Object.assign(new Error(`missing ${id}`), { status: 404, name: "not_found" });
  },
  put: async () => ({ ok: true, rev: "fixture-revision" }),
  remove: async () => ({ ok: true }),
};

const globalInfo = {
  access: new URLSearchParams(window.location.search).get("access") || "music",
  churchId: "responsive-fixture-church",
  churchName: "Fixture Community Church",
  churchBranding: {
    mission: "",
    vision: "",
    logos: { square: null, wide: null },
    colors: [],
  },
  user: "Fixture operator",
  userId: "responsive-fixture-user",
  sessionKind: "human",
  database: "responsive-fixture",
  permissions: { services: "edit" },
  canEditServices: true,
} as any;
const controllerInfo = { db: database, isMobile: false, isPhone: false } as any;
const standaloneContext = new URLSearchParams(window.location.search).get("context") !== "controller";
const contentOwner = {
  scopeId: "responsive-fixture",
  databaseKey: "responsive-fixture",
  churchId: "responsive-fixture-church",
  accountId: "responsive-fixture-user",
};
if (editorFixtureMode || controllerEditorFixtureMode) {
  setActiveContentDatabase(contentOwner, database as any);
}

const responsiveEditorSong = {
  _id: "responsive-editor-song",
  _rev: "fixture-song-rev-1",
  docType: "item",
  type: "song",
  name: "Grace for Every Season",
  selectedArrangement: 0,
  shouldSendTo: { projector: true, monitor: true, stream: true },
  slides: [],
  songMetadata: { artistName: "Fixture Worship Team", key: "G" },
  arrangements: [
    {
      id: "arrangement-original",
      name: "Original",
      formattedLyrics: [
        {
          id: "section-verse",
          type: "Verse",
          name: "Verse 1",
          words: "When morning breaks across the hills,\nYour mercy meets us where we are.\n\nThe road is long, the night is deep,\nYour faithful love becomes our song.\n\nSeñor, tu gracia nos sostiene;\nYour kindness carries every heart.",
          slideSpan: 1,
        },
        {
          id: "section-chorus",
          type: "Chorus",
          name: "Chorus",
          words: "Grace for every season,\nHope for every day.\nYou are here among us,\nLeading us in love.",
          slideSpan: 1,
        },
        {
          id: "section-bridge",
          type: "Bridge",
          name: "Bridge",
          words: "In every language, every place,\nWe lift one song of thanks.",
          slideSpan: 1,
        },
      ],
      songOrder: [
        { id: "order-verse", name: "Verse 1" },
        { id: "order-chorus-1", name: "Chorus" },
        { id: "order-chorus-2", name: "Chorus" },
        { id: "order-bridge", name: "Bridge" },
      ],
      slides: [
        { id: "title-slide", name: "Title", type: "Title", boxes: [
          { id: "title-background", words: "", width: 1920, height: 1080, background: "" },
          { id: "title-words", words: "Grace for Every Season", width: 1920, height: 1080, fontSize: 56, fontColor: "#ffffff" },
        ] },
        { id: "verse-slide", name: "Verse 1", type: "Verse", boxes: [
          { id: "verse-background", words: "", width: 1920, height: 1080, background: "" },
          { id: "verse-words", words: "When morning breaks across the hills", width: 1920, height: 1080, fontSize: 42, fontColor: "#ffffff", transparent: true, topMargin: 3, sideMargin: 4 },
        ] },
      ],
    },
    {
      id: "arrangement-acoustic",
      name: "Acoustic",
      formattedLyrics: [{
        id: "acoustic-verse",
        type: "Verse",
        name: "Verse 1",
        words: "An alternate melody for a quieter gathering.\nThe same words remain together in this arrangement.",
        slideSpan: 1,
      }],
      songOrder: [{ id: "acoustic-order-verse", name: "Verse 1" }],
      slides: [],
    },
  ],
} as unknown as DBItem;

const ResponsiveControllerInfoProvider = ({ children }: { children: React.ReactNode }) => {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return (
    <ControllerInfoContext.Provider value={{
      ...controllerInfo,
      isMobile: width < 1024,
      isPhone: width < 600,
      connectionStatus: {
        status: new URLSearchParams(window.location.search).get("sync") === "retrying" ? "retrying" : "connected",
        retryCount: 1,
      },
    } as any}>
      {children}
    </ControllerInfoContext.Provider>
  );
};

const ControllerEditorWorkspace = () => {
  const isLyricsEditorOpen = useSelector(
    (state) => Boolean(state.undoable.present.item.isLyricsEditorOpen),
  );
  const controllerItem = useSelector((state) => state.undoable.present.item);

  return (
    <ActiveControllerProvider profileId={PRESENTATION_CONTROLLER_ID}>
      <ControllerPageShell
        user={globalInfo.user}
        churchName={globalInfo.churchName}
        dbProgress={100}
        connectionStatus={{ status: "connected", retryCount: 0 }}
        hideToolbar={isLyricsEditorOpen}
      >
        <div className="flex h-full min-h-0 w-full bg-homepage-canvas">
          <aside className="hidden min-h-0 w-[15%] shrink-0 flex-col border-r-2 border-gray-500 bg-homepage-canvas p-3 lg:flex">
            <h2 className="font-semibold">Service outline</h2>
            <p className="mt-3 rounded-md bg-cyan-950/30 p-2 text-sm text-cyan-100">Grace for Every Season</p>
          </aside>
          <main className="relative flex min-h-0 min-w-0 w-[60%] flex-1 flex-col overflow-hidden">
            <div className="flex h-full items-center justify-center text-gray-400">
              Controller slide workspace
            </div>
          </main>
          <aside className="hidden min-h-0 w-[25%] shrink-0 flex-col border-l-2 border-gray-500 bg-homepage-canvas p-3 lg:flex">
            <h2 className="font-semibold">Media and outputs</h2>
          </aside>
          <output data-testid="controller-editor-state" className="sr-only">
            {JSON.stringify({
              id: controllerItem._id,
              isLyricsEditorOpen: controllerItem.isLyricsEditorOpen,
              selectedSlide: controllerItem.selectedSlide,
              selectedBox: controllerItem.selectedBox,
              shouldSendTo: controllerItem.shouldSendTo,
            })}
          </output>
          <LyricsEditor />
        </div>
      </ControllerPageShell>
    </ActiveControllerProvider>
  );
};

const ControllerEditorFixture = () => (
  <Provider store={store}>
    <GlobalInfoContext.Provider value={globalInfo}>
      <ToastProvider>
        <ResponsiveControllerInfoProvider>
          <PresentationControllerModeProvider>
            <MemoryRouter initialEntries={["/controller"]}>
              <ControllerEditorWorkspace />
            </MemoryRouter>
          </PresentationControllerModeProvider>
        </ResponsiveControllerInfoProvider>
      </ToastProvider>
    </GlobalInfoContext.Provider>
  </Provider>
);

const Fixture = () => {
  const standalone = standaloneContext;
  const editorMode = editorFixtureMode;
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
  const [isLyricsEditorOpen, setIsLyricsEditorOpen] = useState(true);
  const [editorSong, setEditorSong] = useState<DBItem>(() => {
    const initial = new URLSearchParams(window.location.search).get("conflict") === "1"
      ? { ...responsiveEditorSong, _rev: "fixture-song-rev-remote", arrangements: responsiveEditorSong.arrangements.map((arrangement, index) =>
          index === 0 ? { ...arrangement, formattedLyrics: arrangement.formattedLyrics.map((section) =>
            section.id === "section-verse" ? { ...section, words: "Another editor updated these words.\nPlease review before replacing anything." } : section,
          ) } : arrangement,
        ) } as DBItem
      : responsiveEditorSong;
    currentEditorDocument = initial;
    return initial;
  });
  const saveAttemptedRef = useRef(false);
  const saveMode = new URLSearchParams(window.location.search).get("save") || "success";
  const usageContext: LibraryUsageContext = standalone
    ? "standalone-song-library"
    : "controller-item-library";

  return (
    <Provider store={store}>
      <GlobalInfoContext.Provider value={globalInfo}>
        <ResponsiveControllerInfoProvider>
          <PresentationControllerModeProvider>
            <MemoryRouter initialEntries={[creationMode ? "/song-library/create" : standalone ? "/song-library" : "/controller"]}>
              <main className={`flex h-dvh flex-col overflow-hidden bg-homepage-canvas text-white ${standalone && !editorMode ? "pb-[calc(64px_+_env(safe-area-inset-bottom))] lg:pb-0" : ""}`}>
                {!editorMode ? <header className="flex h-12 shrink-0 items-center border-b border-gray-700 px-4">
                  <h1 className="text-base font-semibold">
                    {standalone ? "Song Library" : "Controller Item Library"}
                  </h1>
                </header> : null}
                <div id="controller-main" className={editorMode
                  ? "relative min-h-0 flex-1 overflow-hidden"
                  : "mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col px-2 pb-3 pt-2 sm:px-4"}>
                  {editorMode ? (
                    isLyricsEditorOpen ? (
                      <LyricsEditor
                        song={editorSong}
                        isOpen
                        canEdit={globalInfo.access === "full" || globalInfo.access === "music"}
                        onClose={() => setIsLyricsEditorOpen(false)}
                        onSaveLyrics={async ({ baselineSong, arrangements, selectedArrangement, songMetadata }) => {
                          if (saveMode === "delay") await new Promise((resolve) => window.setTimeout(resolve, 900));
                          if (saveMode === "local-failure") throw new Error("The local song library is temporarily unavailable.");
                          if (saveMode === "conflict" && !saveAttemptedRef.current) {
                            saveAttemptedRef.current = true;
                            throw Object.assign(new Error("Another editor saved this song first."), { status: 409, code: "LEGACY_SONG_CONCURRENT_EDIT" });
                          }
                          const saved = {
                            ...baselineSong,
                            arrangements,
                            selectedArrangement,
                            songMetadata,
                            _rev: `fixture-song-rev-${Date.now()}`,
                          };
                          currentEditorDocument = saved;
                          setEditorSong(saved);
                          return saved;
                        }}
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center">
                        <Button variant="primary" onClick={() => setIsLyricsEditorOpen(true)}>Reopen lyrics editor</Button>
                      </div>
                    )
                  ) : creationMode ? (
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
                {standalone && !creationMode && !editorMode ? (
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
        </ResponsiveControllerInfoProvider>
      </GlobalInfoContext.Provider>
    </Provider>
  );
};

window.localStorage.setItem("worshipsync_presentation_controller_mode", controllerEditorFixtureMode || !standaloneContext ? "edit" : "present");
document.documentElement.classList.add("dark");
const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
createRoot(root).render(controllerEditorFixtureMode ? <ControllerEditorFixture /> : <Fixture />);
