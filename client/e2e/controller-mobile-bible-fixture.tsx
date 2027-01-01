import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { configureStore } from "@reduxjs/toolkit";
import Bible from "../src/containers/Bible/Bible";
import { ChurchBibleVersionProvider } from "../src/context/churchBibleVersion";
import { ControllerInfoContext } from "../src/context/controllerInfo";
import { GlobalInfoContext } from "../src/context/globalInfo";
import { ToastProvider } from "../src/context/toastContext";
import { rootReducer } from "../src/store/store";
import "../src/index.css";

const initialState = rootReducer(undefined, { type: "@@controller-mobile-bible" });
const psalmsIndex = initialState.bible.books.findIndex((book) => book.name === "Psalms");
const psalms119 = initialState.bible.books[psalmsIndex].chapters[118];
const startOnLongVerse = new URLSearchParams(window.location.search).get("long-verse") === "1";
const bibleDb = {
  get: async (key: string) => ({
    verses: key.includes("Psalms-119") ? psalms119.verses : initialState.bible.verses,
    lastUpdated: new Date().toISOString(),
    isFromBibleGateway: true,
  }),
  put: async () => undefined,
};
const store = configureStore({
  reducer: rootReducer,
  preloadedState: startOnLongVerse
    ? {
        ...initialState,
        bible: {
          ...initialState.bible,
          book: psalmsIndex,
          chapters: initialState.bible.books[psalmsIndex].chapters,
          chapter: 118,
          verses: psalms119.verses,
          startVerse: 0,
          endVerse: psalms119.verses.length - 1,
        },
      }
    : initialState,
});

const globalInfo = {
  churchId: "controller-mobile-bible-fixture-church",
  churchName: "Fixture Church",
  userId: "fixture-admin",
  user: "Fixture Administrator",
  loginState: "success",
  sessionKind: "human",
  role: "admin",
  access: "full",
  device: null,
};
const controllerInfo = {
  db: undefined,
  bibleDb,
  bibleDbProgress: 100,
  bibleStartupFailure: null,
  isMobile: true,
  isPhone: window.innerWidth < 600,
};

const root = createRoot(document.getElementById("root")!);
root.render(
  <Provider store={store}>
    <MemoryRouter>
      <GlobalInfoContext.Provider value={globalInfo as never}>
        <ControllerInfoContext.Provider value={controllerInfo as never}>
          <ChurchBibleVersionProvider>
            <ToastProvider>
              <main className="min-h-screen bg-homepage-canvas p-4 text-white sm:p-6">
                <output data-testid="mobile-bible-fixture-state" className="sr-only">
                  {`${store.getState().bible.book}:${store.getState().bible.chapter}:${store.getState().bible.verses.length}`}
                </output>
                <div
                  className="mx-auto flex max-w-6xl flex-col overflow-hidden rounded-xl border border-neutral-700 bg-neutral-900 p-2 sm:p-4"
                  style={{ height: "min(860px, calc(100dvh - 2rem))" }}
                >
                  <h1 className="mb-2 px-2 text-xl font-semibold">Bible controller</h1>
                  <Bible />
                </div>
              </main>
            </ToastProvider>
          </ChurchBibleVersionProvider>
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>
    </MemoryRouter>
  </Provider>,
);
