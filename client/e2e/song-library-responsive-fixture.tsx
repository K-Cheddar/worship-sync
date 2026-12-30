import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { configureStore } from "@reduxjs/toolkit";
import { ArrowLeftFromLine, ArrowRightFromLine } from "lucide-react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import "../src/index.css";
import FilteredItems from "../src/components/FilteredItems/FilteredItems";
import ItemLibrary from "../src/containers/ItemLibrary/ItemLibrary";
import AddSongToServicePlanDialog from "../src/pages/Services/AddSongToServicePlanDialog";
import ServicePlanLibraryPicker from "../src/pages/Services/ServicePlanLibraryPicker";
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
import { itemLibraryUiSlice, type LibraryFilter } from "../src/store/itemLibraryUiSlice";
import { itemListSlice } from "../src/store/itemListSlice";
import { setActiveContentDatabase } from "../src/store/deferredItemMutations";
import { ChurchServiceTimeZoneProvider } from "../src/context/churchServiceTimeZone";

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
  ...(index === 2 ? {} : {
    updatedAt: `2026-11-${String(index + 1).padStart(2, "0")}T12:00:00.000Z`,
    updatedBy: index === 1
      ? "The Worship Music Editorial Team"
      : index % 2 === 0 ? "Fixture editor" : "Music team",
  }),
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
const controllerLibraryFixtureMode = new URLSearchParams(window.location.search).get("controller-library") === "1";
const servicePlanPickerFixtureMode = new URLSearchParams(window.location.search).get("service-plan-picker") === "1";
const controllerLibrarySize = Number(new URLSearchParams(window.location.search).get("large") || 0);
const servicePlanPickerLongSongWithoutArtist = {
  _id: "responsive-song-long-without-artist",
  docType: "item",
  name: "A Second Long Song Title With No Artist Metadata For Responsive Testing",
  type: "song",
  selectedArrangement: 0,
  arrangements: [{ id: "default", name: "Default", formattedLyrics: [], songOrder: [], slides: [] }],
  slides: [],
  songMetadata: { artistName: "" },
} as DBItem;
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
const controllerLibrarySongs = controllerLibraryFixtureMode && controllerLibrarySize > 0
  ? [...songDocs, ...createSyntheticSongs(controllerLibrarySize)]
  : servicePlanPickerFixtureMode
    ? [...songDocs, servicePlanPickerLongSongWithoutArtist]
  : songDocs;

const store = configureStore({
  reducer: {
    allDocs: (state = {
      session: 1,
      allSongDocs: controllerLibrarySongs,
      allFreeFormDocs: [customDoc],
      allTimerDocs: [timerDoc],
      allBibleDocs: [],
      allServiceTimeDocs: [],
      allHeadingDocs: [],
      isInitialized: true,
      songLibraryDiagnostics: [],
    }) => state,
    createItem: createItemSlice.reducer,
    itemLibraryUi: itemLibraryUiSlice.reducer,
    autosaveIndicator: autosaveIndicatorSlice.reducer,
    controllerProfiles: controllerProfilesSlice.reducer,
    displayOutputs: displayOutputsSlice.reducer,
    timers: (state = { timers: [], shouldUpdateTimers: false }) => state,
    undoable: (state = {
      past: [],
      present: {
        ...(controllerLibraryFixtureMode ? { item: itemSlice.getInitialState() } : controllerEditorFixtureMode ? { item: controllerEditorItem } : editorFixtureMode ? { item: {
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
        itemList: {
          ...itemListSlice.getInitialState(),
          outlineOwnerKey: "responsive-fixture",
          loadedOutlineId: "responsive-outline",
        },
        serviceTimes: { list: [], isInitialized: true },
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
      const itemList = itemListSlice.reducer(state.present.itemList, action);
      if (itemList !== state.present.itemList) {
        return { ...state, present: { ...state.present, itemList } };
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
const controllerInfo = {
  db: database,
  isMobile: false,
  isPhone: false,
  bootstrapReady: true,
  startupInfo: { stage: "completed", failure: null },
  connectionStatus: { status: "connected", retryCount: 0 },
} as any;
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

const ControllerLibraryFixture = () => {
  const [leftPanelOpen, setLeftPanelOpen] = useState(false);
  const [rightPanelOpen, setRightPanelOpen] = useState(false);
  const outlineItems = useSelector((state) => state.undoable.present.itemList.list);

  return (
    <ActiveControllerProvider profileId={PRESENTATION_CONTROLLER_ID}>
      <ControllerPageShell
        user={globalInfo.user}
        churchName={globalInfo.churchName}
        dbProgress={100}
        connectionStatus={{ status: "connected", retryCount: 0 }}
      >
        <Button
          className="lg:hidden mr-1 size-[44px] min-h-[44px] min-w-[44px] shrink-0 self-center p-1 z-10"
          svg={leftPanelOpen ? ArrowLeftFromLine : ArrowRightFromLine}
          iconSize="sm"
          aria-label={leftPanelOpen ? "Close outline panel" : "Open outline panel"}
          aria-expanded={leftPanelOpen}
          aria-controls="controller-left-panel"
          onClick={() => setLeftPanelOpen((open) => !open)}
        />
        <aside
          id="controller-left-panel"
          data-testid="controller-left-panel"
          className={`flex flex-col border-r-2 border-gray-500 bg-homepage-canvas h-full lg:w-[15%] max-lg:absolute max-lg:left-0 transition-all ${leftPanelOpen ? "w-[60%] max-lg:z-10" : "w-0 max-lg:z-[-1]"}`}
        >
          <Button
            className="lg:hidden text-sm mb-2 justify-center"
            aria-label="Close outline panel"
            onClick={() => setLeftPanelOpen(false)}
          >
            Close Panel
          </Button>
          <div className="p-3">
            <h2 className="font-semibold">Service outline</h2>
            <p className="mt-3 rounded-md bg-cyan-950/30 p-2 text-sm text-cyan-100">Amazing Grace</p>
          </div>
        </aside>
        <main
          className="relative flex h-full min-h-0 min-w-0 w-[60%] flex-1 flex-col overflow-hidden"
          data-testid="controller-library-panel"
        >
          <ItemLibrary usageContext="controller-item-library" />
        </main>
        <output data-testid="controller-outline-items" className="sr-only">
          {JSON.stringify(outlineItems.map((item) => item._id))}
        </output>
        {globalInfo.access === "full" ? (
          <>
            <Button
              className="lg:hidden ml-1 size-[44px] min-h-[44px] min-w-[44px] shrink-0 self-center p-1 z-10"
              svg={rightPanelOpen ? ArrowRightFromLine : ArrowLeftFromLine}
              iconSize="sm"
              aria-label={rightPanelOpen ? "Close media panel" : "Open media panel"}
              aria-expanded={rightPanelOpen}
              aria-controls="controller-right-panel"
              onClick={() => setRightPanelOpen((open) => !open)}
            />
            <aside
              id="controller-right-panel"
              data-testid="controller-right-panel"
              className={`flex flex-col h-full lg:w-[25%] bg-homepage-canvas border-gray-500 transition-all border-l-2 max-lg:right-0 max-lg:absolute ${rightPanelOpen ? "w-[65%] max-lg:z-10" : "w-0 max-lg:z-[-1]"}`}
            >
              <Button
                className="lg:hidden text-sm mb-2 justify-center"
                aria-label="Close media panel"
                onClick={() => setRightPanelOpen(false)}
              >
                Close Panel
              </Button>
              <div className="p-3">
                <h2 className="font-semibold">Media and outputs</h2>
              </div>
            </aside>
          </>
        ) : null}
      </ControllerPageShell>
    </ActiveControllerProvider>
  );
};

const SongLibraryFixture = () => {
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

const ServicePlanPickerFixture = () => {
  const [isOpen, setIsOpen] = useState(false);
  const [attachedSong, setAttachedSong] = useState("");

  return (
    <Provider store={store}>
      <GlobalInfoContext.Provider value={globalInfo}>
        <ToastProvider>
          <ResponsiveControllerInfoProvider>
            <PresentationControllerModeProvider>
              <MemoryRouter initialEntries={["/services/plan-responsive"]}>
                <main className="min-h-dvh bg-homepage-canvas p-4 text-white">
                  <Button variant="primary" onClick={() => setIsOpen(true)}>
                    Add song
                  </Button>
                  {attachedSong ? <p role="status">Attached {attachedSong}</p> : null}
                  <ServicePlanLibraryPicker
                    isOpen={isOpen}
                    onClose={() => setIsOpen(false)}
                    onSelectSong={(song) => setAttachedSong(
                      "songName" in song ? song.songName : song.title,
                    )}
                  />
                </main>
              </MemoryRouter>
            </PresentationControllerModeProvider>
          </ResponsiveControllerInfoProvider>
        </ToastProvider>
      </GlobalInfoContext.Provider>
    </Provider>
  );
};

const Fixture = () => servicePlanPickerFixtureMode ? (
  <ServicePlanPickerFixture />
) : controllerLibraryFixtureMode ? (
  <Provider store={store}>
    <GlobalInfoContext.Provider value={globalInfo}>
      <ChurchServiceTimeZoneProvider>
        <ToastProvider>
          <ResponsiveControllerInfoProvider>
            <PresentationControllerModeProvider>
              <MemoryRouter initialEntries={["/controller"]}>
                <ControllerLibraryFixture />
              </MemoryRouter>
            </PresentationControllerModeProvider>
          </ResponsiveControllerInfoProvider>
        </ToastProvider>
      </ChurchServiceTimeZoneProvider>
    </GlobalInfoContext.Provider>
  </Provider>
) : <SongLibraryFixture />;

window.localStorage.setItem("worshipsync_presentation_controller_mode", controllerEditorFixtureMode || controllerLibraryFixtureMode || !standaloneContext ? new URLSearchParams(window.location.search).get("mode") || "edit" : "present");
document.documentElement.classList.add("dark");
const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
createRoot(root).render(controllerEditorFixtureMode ? <ControllerEditorFixture /> : <Fixture />);
