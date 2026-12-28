import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { Link, MemoryRouter, useLocation } from "react-router-dom";
import { Provider } from "react-redux";
import "../src/index.css";
import { initializeApp } from "firebase/app";
import {
  connectDatabaseEmulator,
  get,
  getDatabase,
  onValue,
  ref,
  set,
} from "firebase/database";
import TransmitHandler from "../src/containers/TransmitHandler/TransmitHandler";
import DisplayOutputsPanel from "../src/containers/TransmitHandler/DisplayOutputsPanel";
import DisplayWindow from "../src/components/DisplayWindow/DisplayWindow";
import { useSelector } from "../src/hooks";
import { getVideoBackgroundMediaKey } from "../src/utils/videoBackgroundPlayback";
import type {
  Box,
  MediaType,
  QuickLinkType,
  VideoBackgroundPlaybackCue,
} from "../src/types";
import { ControllerInfoContext } from "../src/context/controllerInfo";
import { GlobalInfoContext, globalFireDbInfo } from "../src/context/globalInfo";
import { ToastContext } from "../src/context/toastContext";
import ActiveControllerContext from "../src/context/activeController";
import { setControllerProfilesForChurch } from "../src/store/controllerProfilesSlice";
import { setDisplayMirrorSettingsForChurch } from "../src/store/displayMirrorSettingsSlice";
import { setDisplayOutputsForChurch } from "../src/store/displayOutputsSlice";
import { setQuickLinks } from "../src/store/preferencesSlice";
import {
  selectOutputSlot,
  selectResolvedOutputSlot,
  updateMonitorFromRemote,
  setOutputTransmitting,
  updateProjectorFromRemote,
  updateStreamFromRemote,
  updateOutputsFromRemote,
  createOutputSlot,
} from "../src/store/presentationSlice";
import store from "../src/store/store";

const runtimeId = new URL(window.location.href).searchParams.get("fixture");
if (!runtimeId || !/^(chromium|electron)$/.test(runtimeId)) {
  throw new Error("A runtime-specific isolated fixture id is required.");
}
const churchId = `multi-display-${runtimeId}-fixture`;
for (const controllerId of ["presentation", "controller_tvs"]) {
  window.localStorage.removeItem(
    `worshipsync:transmit-panel-visibility:v1:${encodeURIComponent(churchId)}:${encodeURIComponent(controllerId)}`,
  );
}
const firebaseProjectId = "demo-worshipsync-multi-display";
const databasePort = Number(new URL(window.location.href).searchParams.get("databasePort"));
if (!Number.isInteger(databasePort) || databasePort < 1 || databasePort > 65535) {
  throw new Error("An isolated Realtime Database emulator port is required.");
}
const firebaseApp = initializeApp({ projectId: firebaseProjectId }, "multi-display-fixture");
const firebaseDb = getDatabase(firebaseApp);
connectDatabaseEmulator(firebaseDb, "127.0.0.1", databasePort);
globalFireDbInfo.db = firebaseDb;
globalFireDbInfo.churchId = churchId;
globalFireDbInfo.database = "fixture";
globalFireDbInfo.user = "isolated-fixture";
globalFireDbInfo.isConnected = true;
globalFireDbInfo.canWriteSongContent = true;
globalFireDbInfo.writeCapabilities.presentation = true;

const createFixtureVideoUrl = async () => {
  if (
    typeof MediaRecorder === "undefined" ||
    typeof HTMLCanvasElement.prototype.captureStream !== "function"
  ) {
    throw new Error("This browser runtime cannot create the isolated video fixture.");
  }
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 180;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not create the video fixture canvas.");
  const stream = canvas.captureStream(12);
  const mimeType = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"]
    .find((candidate) => MediaRecorder.isTypeSupported(candidate));
  if (!mimeType) throw new Error("No supported video fixture codec is available.");
  const recorder = new MediaRecorder(stream, { mimeType });
  const chunks: Blob[] = [];
  const recording = new Promise<Blob>((resolve, reject) => {
    recorder.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    });
    recorder.addEventListener("error", (event) => reject(event.error), { once: true });
    recorder.addEventListener("stop", () => {
      resolve(new Blob(chunks, { type: recorder.mimeType }));
    }, { once: true });
  });
  recorder.start(250);
  await new Promise<void>((resolve) => {
    let frame = 0;
    const drawFrame = () => {
      context.fillStyle = frame % 2 === 0 ? "#1261a0" : "#7c3aed";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = "#ffffff";
      context.font = "28px sans-serif";
      context.fillText(`Video frame ${frame}`, 20, 90);
      frame += 1;
      if (frame >= 60) {
        recorder.stop();
        resolve();
        return;
      }
      window.setTimeout(drawFrame, 1000 / 12);
    };
    drawFrame();
  });
  const blob = await recording;
  stream.getTracks().forEach((track) => track.stop());
  return URL.createObjectURL(blob);
};
const fixtureVideoUrl = await createFixtureVideoUrl();
const outputs = [
  {
    id: "projector",
    type: "projector",
    name: "Sanctuary",
    order: 0,
    enabled: true,
    settings: { showClock: false, showTimer: false, showBackground: true },
  },
  {
    id: "monitor",
    type: "monitor",
    name: "Stage",
    order: 1,
    enabled: true,
    settings: {
      showClock: true,
      showTimer: true,
      showNextSlide: true,
      showBackground: false,
    },
  },
  { id: "stream", type: "stream", name: "Livestream", order: 2, enabled: true },
  { id: "out_tvs", type: "projector", name: "TVs", order: 3, enabled: true, settings: { showClock: false, showTimer: false, showBackground: false } },
  { id: "out_tv2", type: "projector", name: "TV2", order: 4, enabled: true, settings: { showClock: true, showTimer: true, showBackground: true } },
  { id: "out_board", type: "board", name: "Foyer Board", order: 5, enabled: true, source: { boardAliasId: "foyer" } },
] as const;
const profiles = [
  {
    id: "presentation",
    type: "presentation",
    name: "Presentation",
    order: 0,
    enabled: true,
    outputIds: ["projector", "monitor", "stream"],
    outputsConfigured: true,
    defaultSendOutputIds: [],
    outlineScope: "presentation",
  },
  {
    id: "controller_tvs",
    type: "aux-presentation",
    name: "TV Controller",
    order: 1,
    enabled: true,
    outputIds: ["out_tvs", "out_tv2"],
    outputsConfigured: true,
    defaultSendOutputIds: [],
    outlineScope: "controller_tvs",
  },
];
const mirrorSettings = {
  monitor: { configured: true, sourceIds: ["projector"], preferredSourceId: "projector" },
  out_tvs: { configured: true, sourceIds: ["projector", "monitor"], preferredSourceId: "projector" },
  out_tv2: { configured: true, sourceIds: ["projector", "out_tvs"], preferredSourceId: "projector" },
};
const box = (id: string, words: string): Box => ({
  id,
  words,
  width: 1920,
  height: 1080,
  x: 0,
  y: 0,
  fontSize: 100,
  fontColor: "#ffffff",
  align: "center" as const,
});
const fixtureImageBackground =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='200'%3E%3Crect width='200' height='200' fill='%23f97316'/%3E%3C/svg%3E";
const info = (name: string, time: number, displayType: "projector" | "monitor" | "stream" = "projector") => ({
  displayType,
  type: "song",
  name,
  slide: {
    id: `${name.toLowerCase().replaceAll(" ", "-")}-slide`,
    name,
    type: "Verse",
    boxes: [box(`${name}-current`, name)],
  },
  nextSlide: displayType === "monitor"
    ? {
        id: `${name.toLowerCase().replaceAll(" ", "-")}-next-slide`,
        name: `Next ${name}`,
        type: "Verse",
        boxes: [box(`${name}-next`, `Next ${name}`)],
      }
    : null,
  time,
});
const presentationOutputs = Object.fromEntries([
  ["projector", (() => {
    const projectorInfo = info("Sanctuary message", 1);
    const videoMedia = {
      path: "",
      createdAt: "",
      updatedAt: "",
      format: "webm",
      height: 180,
      width: 320,
      name: "Isolated mirroring test video",
      publicId: "multi-display-test-video",
      type: "video",
      id: "multi-display-test-video",
      background: fixtureVideoUrl,
      thumbnail: "",
    } satisfies MediaType;
    projectorInfo.slide.boxes[0] = {
      ...projectorInfo.slide.boxes[0],
      mediaInfo: videoMedia,
    };
    projectorInfo.slide.boxes.push({
      ...box("Sanctuary image background", ""),
      background: fixtureImageBackground,
      width: 300,
      height: 300,
      x: 100,
      y: 100,
    });
    const mediaKey = getVideoBackgroundMediaKey(videoMedia);
    const videoPlayback: VideoBackgroundPlaybackCue = {
      mediaKey: mediaKey!,
      positionSeconds: 0,
      paused: false,
      loop: true,
      atServerMs: Date.now(),
      generation: 1,
      applySeek: true,
    };
    return { type: "projector", info: { ...projectorInfo, videoPlayback }, isTransmitting: true };
  })()],
  ["monitor", { type: "monitor", info: info("Stage message", 2, "monitor"), isTransmitting: true }],
  ["stream", { type: "stream", info: info("Livestream message", 3, "stream"), isTransmitting: true }],
  ["out_tvs", { type: "projector", info: info("TVs staged message", 4), isTransmitting: true }],
  ["out_tv2", { type: "projector", info: info("TV2 staged message", 5), isTransmitting: true }],
].map(([id, output]) => [id, { ...output, followingOutputId: "", followingOutputName: "" }]));
const dataPath = `churches/${churchId}/data`;
const seedKey = `worshipsync-multi-display-seeded-${runtimeId}`;
if (!sessionStorage.getItem(seedKey)) {
  await Promise.all([
    set(ref(firebaseDb, `${dataPath}/displayOutputs`), outputs),
    set(ref(firebaseDb, `${dataPath}/controllerProfiles`), profiles),
    set(ref(firebaseDb, `${dataPath}/displayMirrorSettings`), mirrorSettings),
    set(ref(firebaseDb, `${dataPath}/presentation/outputs`), presentationOutputs),
  ]);
  sessionStorage.setItem(seedKey, "true");
}
const [registrySnapshot, profilesSnapshot, mirrorSettingsSnapshot, presentationSnapshot] = await Promise.all([
  get(ref(firebaseDb, `${dataPath}/displayOutputs`)),
  get(ref(firebaseDb, `${dataPath}/controllerProfiles`)),
  get(ref(firebaseDb, `${dataPath}/displayMirrorSettings`)),
  get(ref(firebaseDb, `${dataPath}/presentation/outputs`)),
]);
const currentOutputs = registrySnapshot.val() ?? outputs;
const currentProfiles = profilesSnapshot.val() ?? profiles;
const currentMirrorSettings = mirrorSettingsSnapshot.val() ?? mirrorSettings;
const currentPresentationOutputs = presentationSnapshot.val() ?? presentationOutputs;
store.dispatch({ type: "RESET" });
store.dispatch(setDisplayOutputsForChurch({ churchId, data: currentOutputs }));
store.dispatch(setControllerProfilesForChurch({ churchId, data: currentProfiles }));
store.dispatch(setDisplayMirrorSettingsForChurch({
  churchId,
  data: currentMirrorSettings,
}));
const projectorForHydration = sessionStorage.getItem(`${seedKey}-held-reload`)
  ? info("Projector after source removal", 99)
  : presentationOutputs.projector.info;
store.dispatch(updateProjectorFromRemote(projectorForHydration));
store.dispatch(updateMonitorFromRemote(currentPresentationOutputs.monitor?.info));
store.dispatch(updateStreamFromRemote(currentPresentationOutputs.stream?.info));
store.dispatch(updateOutputsFromRemote(currentPresentationOutputs));
onValue(ref(firebaseDb, `${dataPath}/presentation/outputs`), (snapshot) => {
  const remoteOutputs = snapshot.val();
  if (remoteOutputs && typeof remoteOutputs === "object") {
    store.dispatch(updateOutputsFromRemote(remoteOutputs));
  }
});
for (const output of outputs) {
  store.dispatch(setOutputTransmitting({ outputId: output.id, value: true }));
}
store.dispatch(setOutputTransmitting({ outputId: "out_tv2", value: false }));

const globalInfo = {
  firebaseDb,
  churchId,
  churchName: "Fixture church",
  userId: "isolated-fixture",
  sharedDataReady: true,
};
const root = createRoot(document.getElementById("root")!);

const FixtureDisplaySurface = ({
  outputId,
  fallbackType,
}: {
  outputId: string;
  fallbackType: "projector" | "monitor";
}) => {
  const ownSlot = useSelector((state) => selectOutputSlot(state, outputId, fallbackType));
  const renderSlot = useSelector((state) => selectResolvedOutputSlot(state, outputId, fallbackType));
  const displayInfo = renderSlot.info;
  const displayType = displayInfo.displayType as "projector" | "monitor";
  return (
    <section
      data-testid={`fixture-display-${outputId}`}
      data-output-id={outputId}
      data-live={String(ownSlot.isTransmitting)}
      data-render-profile={renderSlot.type}
      data-render-source={renderSlot.id}
      data-rendered-name={displayInfo.name}
      className="w-[640px] max-w-full overflow-hidden border border-white/30 bg-black"
    >
      <DisplayWindow
        outputId={outputId}
        displayType={displayType}
        boxes={displayInfo.slide?.boxes ?? []}
        prevBoxes={renderSlot.prevInfo.slide?.boxes ?? []}
        nextBoxes={displayInfo.nextSlide?.boxes ?? []}
        prevNextBoxes={renderSlot.prevInfo.nextSlide?.boxes ?? []}
        time={displayInfo.time}
        prevTime={renderSlot.prevInfo.time}
        showClockTimer
        shouldAnimate
        shouldPlayVideo
        monitorLayoutMode={displayType === "monitor" ? "full-monitor" : "content-only"}
        videoPlayback={displayInfo.videoPlayback}
      />
    </section>
  );
};

const FixtureApp = () => {
  const [controllerId, setControllerId] = useState("controller_tvs");
  const [showDisplayConfiguration, setShowDisplayConfiguration] = useState(false);
  const [isMobile, setIsMobile] = useState(() => window.innerWidth <= 768);
  const isRegistryManager = useLocation().pathname === "/controller/display-registry";

  useEffect(() => {
    const updateTouchLayout = () => setIsMobile(window.innerWidth <= 768);
    window.addEventListener("resize", updateTouchLayout);
    return () => window.removeEventListener("resize", updateTouchLayout);
  }, []);

  return (
    <Provider store={store}>
      <GlobalInfoContext.Provider value={{ ...globalInfo, access: "full" } as never}>
        <ControllerInfoContext.Provider value={{ isMobile } as never}>
          <ActiveControllerContext.Provider value={controllerId}>
            <ToastContext.Provider value={{ showToast: () => "fixture", updateToast: () => undefined, removeToast: () => undefined }}>
              <main className="mx-auto flex min-h-screen w-full max-w-4xl flex-col gap-4 bg-slate-950 p-4 text-white">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h1 className="text-lg font-semibold">Multi-display fixture</h1>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      data-testid="switch-controller"
                      onClick={() => {
                        store.dispatch({ type: "RESET_CONTROLLER_SESSION" });
                        setControllerId((id) => id === "controller_tvs" ? "presentation" : "controller_tvs");
                      }}
                    >
                      Switch controller
                    </button>
                    <button
                      type="button"
                      aria-expanded={showDisplayConfiguration}
                      onClick={() => setShowDisplayConfiguration((visible) => !visible)}
                    >
                      {showDisplayConfiguration ? "Close display configuration" : "Open display configuration"}
                    </button>
                  </div>
                </div>
                <TransmitHandler />
                {showDisplayConfiguration && (
                  <section data-testid="display-configuration" aria-label="Display configuration">
                    {isRegistryManager && (
                      <div className="mb-2 flex justify-end gap-2">
                        <Link to="/controller/displays">Back to controller displays</Link>
                      </div>
                    )}
                    <DisplayOutputsPanel scope={isRegistryManager ? "registry" : "controller"} />
                  </section>
                )}
              </main>
            </ToastContext.Provider>
            <div
              aria-label="Mounted live displays"
              className="grid grid-cols-2 gap-3"
              style={{ position: "fixed", top: "1000px", left: 0, width: "100vw", maxWidth: "1280px" }}
            >
              <FixtureDisplaySurface outputId="monitor" fallbackType="monitor" />
              <FixtureDisplaySurface outputId="projector" fallbackType="projector" />
              <FixtureDisplaySurface outputId="out_tvs" fallbackType="projector" />
              <FixtureDisplaySurface outputId="out_tv2" fallbackType="projector" />
            </div>
          </ActiveControllerContext.Provider>
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>
    </Provider>
  );
};

const fixtureWindow = window as Window & {
  __multiDisplayStore?: typeof store;
  __multiDisplayReadRemote?: (path: string) => Promise<unknown>;
  __multiDisplayReplaceRegistry?: (outputs: unknown, mirrorSettings: unknown) => Promise<void>;
  __multiDisplaySetHeldSource?: (name: string) => Promise<void>;
  __multiDisplayMarkHeldReload?: () => void;
  __multiDisplayDebug?: () => unknown;
  __multiDisplaySeedQuickLinks?: () => void;
};
fixtureWindow.__multiDisplayStore = store;
fixtureWindow.__multiDisplayReadRemote = async (path) =>
  (await get(ref(firebaseDb, path))).val();
fixtureWindow.__multiDisplayReplaceRegistry = async (nextOutputs: unknown, nextMirrorSettings: unknown) => {
  // When invalidating a held relation during source restoration, save the
  // setting first so the registry update cannot briefly resume the old link.
  store.dispatch(setDisplayMirrorSettingsForChurch({ churchId, data: nextMirrorSettings }));
  await set(ref(firebaseDb, `${dataPath}/displayMirrorSettings`), nextMirrorSettings);
  await set(ref(firebaseDb, `${dataPath}/displayOutputs`), nextOutputs);
  store.dispatch(setDisplayOutputsForChurch({ churchId, data: nextOutputs }));
};
fixtureWindow.__multiDisplaySetHeldSource = async (name: string) => {
  const current = store.getState().presentation.outputs.out_tvs ?? createOutputSlot("out_tvs", "projector");
  const nextInfo = info(name, Date.now());
  await set(ref(firebaseDb, `${dataPath}/presentation/outputs/out_tvs`), {
    type: "projector",
    info: nextInfo,
    prevInfo: current.info,
    followingOutputId: "",
    followingOutputName: "",
  });
  store.dispatch(updateOutputsFromRemote({
    out_tvs: { type: "projector", info: nextInfo, followingOutputId: "", followingOutputName: "" },
  }));
};
fixtureWindow.__multiDisplayMarkHeldReload = () =>
  sessionStorage.setItem(`${seedKey}-held-reload`, "true");
fixtureWindow.__multiDisplaySeedQuickLinks = () =>
  store.dispatch(
    setQuickLinks([
      {
        id: "fixture-monitor-quick-link-one",
        label: "11 AM Countdown",
        displayType: "monitor",
        canDelete: false,
        presentationInfo: info("Monitor saved link one", 11, "monitor") as QuickLinkType["presentationInfo"],
      },
      {
        id: "fixture-monitor-quick-link-two",
        label: "Genesis 1:1 NKJV",
        displayType: "monitor",
        canDelete: false,
        presentationInfo: info("Monitor saved link two", 12, "monitor") as QuickLinkType["presentationInfo"],
      },
    ]),
  );
fixtureWindow.__multiDisplayDebug = () => ({
  churchId: globalFireDbInfo.churchId,
  displays: store.getState().displayOutputs,
  mirrorSettings: store.getState().displayMirrorSettings,
  outputs: store.getState().presentation.outputs,
});
root.render(
  <MemoryRouter initialEntries={["/aux-controller/controller_tvs/displays"]}>
    <FixtureApp />
  </MemoryRouter>,
);
