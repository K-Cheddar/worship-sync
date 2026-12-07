import { createRoot } from "react-dom/client";
import { useState } from "react";
import { Provider } from "react-redux";
import { initializeApp } from "firebase/app";
import {
  connectDatabaseEmulator,
  get,
  getDatabase,
  ref,
  set,
} from "firebase/database";
import TransmitHandler from "../src/containers/TransmitHandler/TransmitHandler";
import { ControllerInfoContext } from "../src/context/controllerInfo";
import { GlobalInfoContext, globalFireDbInfo } from "../src/context/globalInfo";
import ActiveControllerContext from "../src/context/activeController";
import { setControllerProfilesFromRemote } from "../src/store/controllerProfilesSlice";
import { setDisplayMirrorSettingsForChurch } from "../src/store/displayMirrorSettingsSlice";
import { setDisplayOutputsFromRemote } from "../src/store/displayOutputsSlice";
import {
  updateMonitorFromRemote,
  setOutputTransmitting,
  updateProjectorFromRemote,
  updateStreamFromRemote,
  updateOutputsFromRemote,
} from "../src/store/presentationSlice";
import store from "../src/store/store";

const runtimeId = new URL(window.location.href).searchParams.get("fixture");
if (!runtimeId || !/^(chromium|electron)$/.test(runtimeId)) {
  throw new Error("A runtime-specific isolated fixture id is required.");
}
const churchId = `multi-display-${runtimeId}-fixture`;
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
const outputs = [
  { id: "projector", type: "projector", name: "Sanctuary", order: 0, enabled: true },
  { id: "monitor", type: "monitor", name: "Stage", order: 1, enabled: true },
  { id: "stream", type: "stream", name: "Livestream", order: 2, enabled: true },
  { id: "out_tvs", type: "projector", name: "TVs", order: 3, enabled: true },
  { id: "out_tv2", type: "projector", name: "TV2", order: 4, enabled: true },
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
  out_tvs: { configured: true, sourceIds: ["projector"], preferredSourceId: "projector" },
  out_tv2: { configured: true, sourceIds: ["projector", "out_tvs"], preferredSourceId: "projector" },
};
const info = (name: string, time: number) => ({
  displayType: "projector",
  type: "song",
  name,
  slide: { id: `${name.toLowerCase().replaceAll(" ", "-")}-slide`, name, type: "Verse", boxes: [] },
  time,
});
const presentationOutputs = Object.fromEntries([
  ["projector", { type: "projector", info: info("Sanctuary message", 1), isTransmitting: true }],
  ["monitor", { type: "monitor", info: { ...info("Stage message", 2), displayType: "monitor" }, isTransmitting: true }],
  ["stream", { type: "stream", info: { ...info("Livestream message", 3), displayType: "stream" }, isTransmitting: true }],
  ["out_tvs", { type: "projector", info: info("TVs staged message", 4), isTransmitting: true }],
  ["out_tv2", { type: "projector", info: info("TV2 staged message", 5), isTransmitting: true }],
].map(([id, output]) => [id, { ...output, followingOutputId: "", followingOutputName: "" }]));
const dataPath = `churches/${churchId}/data`;
await Promise.all([
  set(ref(firebaseDb, `${dataPath}/displayOutputs`), outputs),
  set(ref(firebaseDb, `${dataPath}/controllerProfiles`), profiles),
  set(ref(firebaseDb, `${dataPath}/displayMirrorSettings`), mirrorSettings),
  set(ref(firebaseDb, `${dataPath}/presentation/outputs`), presentationOutputs),
]);
store.dispatch({ type: "RESET" });
store.dispatch(setDisplayOutputsFromRemote(outputs));
store.dispatch(setControllerProfilesFromRemote(profiles));
store.dispatch(setDisplayMirrorSettingsForChurch({
  churchId,
  data: mirrorSettings,
}));
store.dispatch(updateProjectorFromRemote(presentationOutputs.projector.info));
store.dispatch(updateMonitorFromRemote(presentationOutputs.monitor.info));
store.dispatch(updateStreamFromRemote(presentationOutputs.stream.info));
store.dispatch(updateOutputsFromRemote(presentationOutputs));
for (const output of outputs) {
  store.dispatch(setOutputTransmitting({ outputId: output.id, value: true }));
}
store.dispatch(setOutputTransmitting({ outputId: "out_tv2", value: false }));

const globalInfo = { firebaseDb, churchId, churchName: "Fixture church" };
const root = createRoot(document.getElementById("root")!);

const FixtureApp = () => {
  const [controllerId, setControllerId] = useState("controller_tvs");
  return (
    <Provider store={store}>
      <GlobalInfoContext.Provider value={globalInfo as never}>
        <ControllerInfoContext.Provider value={null as never}>
          <ActiveControllerContext.Provider value={controllerId}>
            <main className="mx-auto flex min-h-screen w-full max-w-4xl flex-col gap-4 bg-slate-950 p-4 text-white">
              <div className="flex items-center justify-between gap-3">
                <h1 className="text-lg font-semibold">Multi-display fixture</h1>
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
              </div>
              <TransmitHandler />
            </main>
          </ActiveControllerContext.Provider>
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>
    </Provider>
  );
};

const fixtureWindow = window as Window & {
  __multiDisplayStore?: typeof store;
  __multiDisplayReadRemote?: (path: string) => Promise<unknown>;
  __multiDisplayDebug?: () => unknown;
};
fixtureWindow.__multiDisplayStore = store;
fixtureWindow.__multiDisplayReadRemote = async (path) =>
  (await get(ref(firebaseDb, path))).val();
fixtureWindow.__multiDisplayDebug = () => ({
  churchId: globalFireDbInfo.churchId,
  displays: store.getState().displayOutputs,
  mirrorSettings: store.getState().displayMirrorSettings,
  outputs: store.getState().presentation.outputs,
});
root.render(<FixtureApp />);
