import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { configureStore } from "@reduxjs/toolkit";
import Bible from "../src/containers/Bible/Bible";
import ServicePlanScripturePopover from "../src/pages/Services/ServicePlanScripturePopover";
import { ChurchBibleVersionProvider } from "../src/context/churchBibleVersion";
import { ControllerInfoContext } from "../src/context/controllerInfo";
import { GlobalInfoContext } from "../src/context/globalInfo";
import { ToastProvider } from "../src/context/toastContext";
import { rootReducer } from "../src/store/store";
import "../src/index.css";

const store = configureStore({ reducer: rootReducer });
const surface = new URLSearchParams(window.location.search).get("surface") || "bible";
const globalInfo = {
  churchId: "default-bible-version-screenshot-church",
  churchName: "Grace Community Church",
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
  bibleDb: undefined,
  bibleDbProgress: 100,
  bibleStartupFailure: null,
};

const ScreenshotSurface = () => (
  <main className="min-h-screen bg-homepage-canvas p-4 text-white sm:p-6">
    {surface === "bible" ? (
      <div className="mx-auto flex h-[min(860px,calc(100dvh-2rem))] max-w-6xl flex-col overflow-hidden rounded-xl border border-neutral-700 bg-neutral-900 p-2 sm:p-4">
        <h1 className="mb-2 px-2 text-xl font-semibold">Bible controller</h1>
        <Bible />
      </div>
    ) : (
      <div className="mx-auto max-w-3xl rounded-xl border border-neutral-700 bg-neutral-900 p-4 sm:p-6">
        <h1 className="mb-4 text-xl font-semibold">Service plan</h1>
        <section
          className={surface === "inline" ? "min-h-0" : "min-h-[28rem]"}
          style={surface === "inline"
            ? { height: "min(680px, calc(100dvh - 8rem))" }
            : undefined}
        >
          <ServicePlanScripturePopover
            inline={surface === "inline"}
            open={surface === "inline" ? true : undefined}
            onOpenChange={surface === "inline" ? () => undefined : undefined}
            onSelect={() => undefined}
          />
        </section>
      </div>
    )}
  </main>
);

const root = createRoot(document.getElementById("root")!);
root.render(
  <Provider store={store}>
    <MemoryRouter>
      <GlobalInfoContext.Provider value={globalInfo as never}>
        <ControllerInfoContext.Provider value={controllerInfo as never}>
          <ChurchBibleVersionProvider>
            <ToastProvider>
              <ScreenshotSurface />
            </ToastProvider>
          </ChurchBibleVersionProvider>
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>
    </MemoryRouter>
  </Provider>,
);
