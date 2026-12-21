import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import TransmitHandler from "./TransmitHandler";
import { ActiveControllerProvider } from "../../context/activeController";
import { controllerProfilesSlice } from "../../store/controllerProfilesSlice";
import { displayOutputsSlice } from "../../store/displayOutputsSlice";
import {
  displayMirrorSettingsSlice,
  setDisplayMirrorSettingsFromRemote,
} from "../../store/displayMirrorSettingsSlice";
import {
  presentationSlice,
  selectResolvedOutputSlot,
  setOutputMirrorPending,
  setOutputTransmitting,
  syncOutputSlots,
  updateOutputsFromRemote,
  updatePresentation,
} from "../../store/presentationSlice";
import { preferencesSlice } from "../../store/preferencesSlice";
import { timersSlice } from "../../store/timersSlice";
import itemListsReducer from "../../store/itemListsSlice";
import type { Box } from "../../types";
import { isPushOutputType, type DisplayOutput, type PushOutputType } from "../../utils/displayOutputs";
import { subscribeLocalVideoRealtime } from "../../utils/localVideoRealtimeRelay";
import {
  __resetLocalVideoDiagnosticsForTests,
} from "../../utils/localVideoDiagnostics";

jest.unmock("../../hooks/useCachedMediaUrl");
jest.mock("../../utils/authStorage", () => ({
  ...jest.requireActual("../../utils/authStorage"),
  getOrCreateDeviceId: jest.fn(() => "local-device"),
}));
jest.mock("../../utils/localVideoInput", () => ({
  ...jest.requireActual("../../utils/localVideoInput"),
  resolveLocalVideoInputBinding: jest.fn((sourceId: string) => ({
    sourceId,
    deviceId: `device-${sourceId}`,
    deviceLabel: "USB Capture",
  })),
}));
jest.mock("../../utils/localVideoCapturePool", () => {
  const actual = jest.requireActual<typeof import("../../utils/localVideoCapturePool")>(
    "../../utils/localVideoCapturePool",
  );
  return {
    ...actual,
    acquireWarmLocalVideoCapture: jest.fn(() =>
      Promise.reject(new actual.LocalVideoCaptureOwnedError()),
    ),
    releaseWarmLocalVideoCapture: jest.fn(() => Promise.resolve()),
  };
});
jest.mock("../../utils/localVideoRealtimeRelay", () => {
  const actual = jest.requireActual<typeof import("../../utils/localVideoRealtimeRelay")>(
    "../../utils/localVideoRealtimeRelay",
  );
  return {
    ...actual,
    supportsLocalVideoRealtimeRelay: jest.fn(() => true),
    subscribeLocalVideoRealtime: jest.fn(
      (...args: Parameters<typeof actual.subscribeLocalVideoRealtime>) => {
        const [sourceId, , options] = args;
        const diagnostics = jest.requireActual<
          typeof import("../../utils/localVideoDiagnostics")
        >("../../utils/localVideoDiagnostics");
        const diagnosticViewId = options?.diagnosticViewId;
        const outputId = diagnosticViewId
          ? diagnostics
              .__getLocalVideoDiagnosticsForTests()
              .get(sourceId)
              ?.views.get(diagnosticViewId)?.outputId
          : undefined;
        return {
          stop: jest.fn(),
          setVolume: jest.fn(),
          setAudioEnabled: jest.fn(),
          diagnosticOutputId: outputId,
        };
      },
    ),
  };
});

const mockSubscribeRealtime = jest.mocked(subscribeLocalVideoRealtime);

const AUX_ID = "ctrl_lobby";

const OUTPUTS = {
  projector: {
    id: "projector",
    type: "projector",
    name: "Main",
    order: 0,
    enabled: true,
  },
  out_lobby: {
    id: "out_lobby",
    type: "projector",
    name: "Lobby TVs",
    order: 1,
    enabled: true,
  },
  monitor: {
    id: "monitor",
    type: "monitor",
    name: "Stage",
    order: 2,
    enabled: true,
  },
  stream: {
    id: "stream",
    type: "stream",
    name: "Stream",
    order: 3,
    enabled: true,
  },
};

const createStore = (additionalOutputs: DisplayOutput[] = []) => {
  const allOutputs: DisplayOutput[] = [
    ...(Object.values(OUTPUTS) as DisplayOutput[]),
    ...additionalOutputs,
  ];
  const store = configureStore({
    reducer: {
      presentation: presentationSlice.reducer,
      displayOutputs: displayOutputsSlice.reducer,
      displayMirrorSettings: displayMirrorSettingsSlice.reducer,
      controllerProfiles: controllerProfilesSlice.reducer,
      timers: timersSlice.reducer,
      undoable: (
        state = {
          present: {
            preferences: {
              ...preferencesSlice.getInitialState(),
              isMediaExpanded: false,
            },
            itemLists: itemListsReducer(undefined, { type: "@@init" }),
          },
        },
      ) => state,
    },
  });
  store.dispatch(displayOutputsSlice.actions.setDisplayOutputsFromRemote(allOutputs));
  store.dispatch(
    controllerProfilesSlice.actions.setControllerProfilesFromRemote([
      {
        id: "presentation",
        type: "presentation",
        name: "Presentation",
        order: 0,
        enabled: true,
        outputIds: ["projector", "monitor", "stream"],
        outputsConfigured: true,
        outlineScope: "presentation",
      },
      {
        id: AUX_ID,
        type: "aux-presentation",
        name: "Lobby",
        order: 1,
        enabled: true,
        outputIds: ["out_lobby", ...additionalOutputs.map(({ id }) => id)],
        outputsConfigured: true,
        outlineScope: AUX_ID,
      },
    ]),
  );
  store.dispatch(setDisplayMirrorSettingsFromRemote(null));
  store.dispatch(
    syncOutputSlots(
      allOutputs
        .filter(
          (output): output is DisplayOutput & { type: PushOutputType } =>
            isPushOutputType(output.type),
        )
        .map(({ id, type }) => ({ id, type })),
    ),
  );
  return store;
};

const videoBox = (mediaKey: string, background: string): Box => ({
  id: `box-${mediaKey}`,
  width: 100,
  height: 100,
  mediaInfo: {
    id: mediaKey,
    type: "video",
    background,
  } as NonNullable<Box["mediaInfo"]>,
});

const slide = (name: string, mediaKey: string, background: string) => ({
  type: "media" as const,
  name,
  slide: {
    id: `slide-${name}`,
    type: "Media" as const,
    name,
    boxes: [videoBox(mediaKey, background)],
  },
});

const confirmMirrorRelation = (
  store: ReturnType<typeof createStore>,
  outputId: string,
  followingOutputId: string,
) => {
  const destination = store.getState().presentation.outputs[outputId];
  const followingOutputName = store.getState().displayOutputs.list.find(
    (output) => output.id === followingOutputId,
  )?.name ?? "";
  act(() => store.dispatch(updateOutputsFromRemote({
    [outputId]: { type: destination.type, followingOutputId, followingOutputName },
  })));
  act(() => store.dispatch(setOutputMirrorPending({ outputId, pending: false })));
};

const openMirrorControls = async (
  user: ReturnType<typeof userEvent.setup>,
  outputId: string,
) => {
  await user.click(
    within(screen.getByTestId(`quick-link-rail-${outputId}`)).getByRole(
      "button",
      { name: "Mirroring" },
    ),
  );
};

describe("Aux Controller preview video continuity", () => {
  const originalPlay = HTMLMediaElement.prototype.play;
  const originalPause = HTMLMediaElement.prototype.pause;
  const originalLoad = HTMLMediaElement.prototype.load;
  const originalCanPlayType = HTMLMediaElement.prototype.canPlayType;
  const originalDuration = Object.getOwnPropertyDescriptor(
    HTMLMediaElement.prototype,
    "duration",
  );

  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    Object.defineProperty(HTMLMediaElement.prototype, "play", {
      configurable: true,
      value: jest.fn().mockResolvedValue(undefined),
    });
    Object.defineProperty(HTMLMediaElement.prototype, "pause", {
      configurable: true,
      value: jest.fn(),
    });
    Object.defineProperty(HTMLMediaElement.prototype, "load", {
      configurable: true,
      value: jest.fn(),
    });
    Object.defineProperty(HTMLMediaElement.prototype, "canPlayType", {
      configurable: true,
      value: jest.fn(() => "probably"),
    });
    Object.defineProperty(HTMLMediaElement.prototype, "duration", {
      configurable: true,
      get: () => 60,
    });
  });

  afterEach(() => {
    localStorage.removeItem("worshipsync_local_video_debug");
    __resetLocalVideoDiagnosticsForTests();
    Object.defineProperty(HTMLMediaElement.prototype, "play", {
      configurable: true,
      value: originalPlay,
    });
    Object.defineProperty(HTMLMediaElement.prototype, "pause", {
      configurable: true,
      value: originalPause,
    });
    Object.defineProperty(HTMLMediaElement.prototype, "load", {
      configurable: true,
      value: originalLoad,
    });
    Object.defineProperty(HTMLMediaElement.prototype, "canPlayType", {
      configurable: true,
      value: originalCanPlayType,
    });
    if (originalDuration) {
      Object.defineProperty(
        HTMLMediaElement.prototype,
        "duration",
        originalDuration,
      );
    }
  });

  it("keeps the real staged video element and playhead through mirror changes", async () => {
    const user = userEvent.setup();
    const store = createStore();
    store.dispatch(
      setOutputTransmitting({ outputId: "projector", value: true }),
    );
    store.dispatch(
      setOutputTransmitting({ outputId: "out_lobby", value: true }),
    );
    store.dispatch(
      updatePresentation({
        ...slide(
          "Main video",
          "main-video",
          "https://media.test/main.mp4",
        ),
        outputIds: ["projector"],
      }),
    );
    store.dispatch(
      updatePresentation({
        ...slide(
          "Staged video",
          "staged-video",
          "https://media.test/staged.mp4",
        ),
        outputIds: ["out_lobby"],
      }),
    );
    expect(store.getState().presentation.outputs.out_lobby.info.slide?.id).toBe(
      "slide-Staged video",
    );
    render(
      <Provider store={store}>
        <ActiveControllerProvider profileId={AUX_ID}>
          <TransmitHandler />
        </ActiveControllerProvider>
      </Provider>,
    );

    await openMirrorControls(user, "out_lobby");
    expect(screen.queryByTestId("mirror-secondary-preview-out_lobby")).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Expand mirror display preview" }),
    );
    const mirrorPreview = screen.getByTestId(
      "mirror-secondary-preview-out_lobby",
    );
    const stagedCard = screen.getByTestId("staged-preview-out_lobby");
    const stagedVideo = (await within(stagedCard).findByTestId(
      "hls-video-player",
    )) as HTMLVideoElement;
    const load = HTMLMediaElement.prototype.load as jest.Mock;
    await waitFor(() => {
      expect(load.mock.contexts).toContain(stagedVideo);
    });
    load.mockClear();
    let playhead = 0;
    const seek = jest.fn((value: number) => {
      playhead = value;
    });
    const play = jest.fn().mockResolvedValue(undefined);
    const pause = jest.fn();
    Object.defineProperty(stagedVideo, "currentTime", {
      configurable: true,
      get: () => playhead,
      set: seek,
    });
    Object.defineProperty(stagedVideo, "play", {
      configurable: true,
      value: play,
    });
    Object.defineProperty(stagedVideo, "pause", {
      configurable: true,
      value: pause,
    });
    fireEvent.loadedMetadata(stagedVideo);
    playhead = 18.25;
    const playheadBeforeTransition = playhead;
    seek.mockClear();

    await user.click(
      screen.getByRole("button", { name: "Collapse mirror display preview" }),
    );
    expect(mirrorPreview).toHaveAttribute("hidden");
    expect(stagedCard).toHaveAttribute("hidden");
    expect(within(stagedCard).getByTestId("hls-video-player")).toBe(stagedVideo);
    expect(stagedVideo.currentTime).toBeCloseTo(playheadBeforeTransition, 2);
    await user.click(
      screen.getByRole("button", { name: "Expand mirror display preview" }),
    );
    expect(mirrorPreview).not.toHaveAttribute("hidden");
    expect(stagedCard).toHaveAttribute("hidden");
    expect(within(stagedCard).getByTestId("hls-video-player")).toBe(stagedVideo);
    expect(stagedVideo.currentTime).toBeCloseTo(playheadBeforeTransition, 2);
    expect(seek).not.toHaveBeenCalled();
    expect(load.mock.contexts).not.toContain(stagedVideo);
    play.mockClear();
    pause.mockClear();

    await user.click(screen.getByRole("button", { name: "Mirror Main" }));
    expect(store.getState().presentation.pendingMirrorChanges.out_lobby).toBe("requested");
    expect(selectResolvedOutputSlot(store.getState(), "out_lobby").info.name).toBe(
      "Staged video",
    );
    confirmMirrorRelation(store, "out_lobby", "projector");

    expect(stagedCard).not.toHaveAttribute("hidden");
    expect(within(stagedCard).getByTestId("hls-video-player")).toBe(
      stagedVideo,
    );
    expect(within(stagedCard).getAllByTestId("hls-video-player")).toHaveLength(
      1,
    );
    expect(stagedVideo.currentTime).toBeCloseTo(playheadBeforeTransition, 2);
    expect(seek).not.toHaveBeenCalled();
    expect(play).toHaveBeenCalledTimes(1);
    expect(load.mock.contexts).not.toContain(stagedVideo);
    await user.click(screen.getByRole("button", { name: "Stop mirroring" }));
    expect(store.getState().presentation.outputs.out_lobby.followingOutputId).toBe(
      "projector",
    );
    confirmMirrorRelation(store, "out_lobby", "");

    expect(stagedCard).toHaveAttribute("hidden");
    expect(within(stagedCard).getByTestId("hls-video-player")).toBe(
      stagedVideo,
    );
    expect(within(stagedCard).getAllByTestId("hls-video-player")).toHaveLength(
      1,
    );
    expect(stagedVideo.currentTime).toBeCloseTo(playheadBeforeTransition, 2);
    expect(seek).not.toHaveBeenCalled();
    expect(pause).toHaveBeenCalledTimes(1);
    expect(load.mock.contexts).not.toContain(stagedVideo);
    expect(store.getState().presentation.outputs.out_lobby.info.name).toBe(
      "Staged video",
    );
  });

  it("can mirror while collapsed, then inspect independently changed staged content", async () => {
    const user = userEvent.setup();
    const store = createStore();
    store.dispatch(
      setOutputTransmitting({ outputId: "projector", value: true }),
    );
    store.dispatch(
      setOutputTransmitting({ outputId: "out_lobby", value: true }),
    );
    store.dispatch(
      updatePresentation({
        ...slide("Main video", "main-video", "https://media.test/main.mp4"),
        outputIds: ["projector"],
      }),
    );
    store.dispatch(
      updatePresentation({
        ...slide("Staged video", "staged-video", "https://media.test/staged.mp4"),
        outputIds: ["out_lobby"],
      }),
    );

    render(
      <Provider store={store}>
        <ActiveControllerProvider profileId={AUX_ID}>
          <TransmitHandler />
        </ActiveControllerProvider>
      </Provider>,
    );

    await openMirrorControls(user, "out_lobby");
    expect(screen.queryByTestId("mirror-secondary-preview-out_lobby")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Mirror Main" }));
    expect(store.getState().presentation.outputs.out_lobby.followingOutputId).toBe("");
    confirmMirrorRelation(store, "out_lobby", "projector");
    expect(screen.queryByTestId("mirror-secondary-preview-out_lobby")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Stop mirroring" }),
    ).toHaveAttribute("aria-pressed", "true");

    act(() => {
      store.dispatch(
        updatePresentation({
          ...slide(
            "Changed while mirroring",
            "changed-staged-video",
            "https://media.test/changed-staged.mp4",
          ),
          outputIds: ["out_lobby"],
        }),
      );
    });
    expect(store.getState().presentation.outputs.out_lobby.info.name).toBe(
      "Changed while mirroring",
    );

    await user.click(
      screen.getByRole("button", { name: "Expand mirror display preview" }),
    );
    const stagedCard = await screen.findByTestId("staged-preview-out_lobby");
    expect(stagedCard).not.toHaveAttribute("hidden");
    expect(within(stagedCard).getByTestId("hls-video-player")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Stop mirroring" }));
    confirmMirrorRelation(store, "out_lobby", "");
    expect(stagedCard).toHaveAttribute("hidden");
    expect(selectResolvedOutputSlot(store.getState(), "out_lobby").info.name).toBe(
      "Changed while mirroring",
    );
  });

  it("scopes shared local-video preview subscriptions to independently opened destinations", async () => {
    localStorage.setItem("worshipsync_local_video_debug", "true");
    const user = userEvent.setup();
    const additionalOutputs: DisplayOutput[] = [
      { id: "out_lobby_east", type: "projector", name: "Lobby East", order: 4, enabled: true },
      { id: "out_lobby_west", type: "projector", name: "Lobby West", order: 5, enabled: true },
    ];
    const outputIds = ["out_lobby", ...additionalOutputs.map(({ id }) => id)];
    const store = createStore(additionalOutputs);
    const mirrorSettings = Object.fromEntries(
      outputIds.map((outputId) => [
        outputId,
        { configured: true, sourceIds: ["projector"], preferredSourceId: "projector" },
      ]),
    );
    store.dispatch(setDisplayMirrorSettingsFromRemote(mirrorSettings));
    store.dispatch(
      setOutputTransmitting({ outputId: "projector", value: true }),
    );
    for (const outputId of outputIds) {
      store.dispatch(setOutputTransmitting({ outputId, value: true }));
    }
    store.dispatch(
      updatePresentation({
        type: "local-video",
        name: "Shared camera",
        slide: null,
        localVideoInput: {
          sourceId: "shared-local-video",
          deviceLabel: "Shared USB Capture",
          ownerDeviceId: "local-device",
          ownerLabel: "Booth",
        },
        outputIds: ["projector"],
      }),
    );

    const view = render(
      <Provider store={store}>
        <ActiveControllerProvider profileId={AUX_ID}>
          <TransmitHandler />
        </ActiveControllerProvider>
      </Provider>,
    );

    for (const outputId of outputIds) {
      await openMirrorControls(user, outputId);
    }
    expect(
      screen.getAllByRole("button", { name: "Expand mirror display preview" }),
    ).toHaveLength(outputIds.length);
    expect(activeRealtimeOutputCount("shared-local-video", "projector")).toBe(0);
    for (let index = 0; index < outputIds.length; index += 1) {
      await user.click(
        screen.getAllByRole("button", { name: "Expand mirror display preview" })[0],
      );
    }
    for (const outputId of outputIds) {
      await screen.findByTestId(`mirror-source-preview-${outputId}`);
    }
    await waitForRealtimeOutputCount(
      "shared-local-video",
      "projector",
      outputIds.length,
    );

    await user.click(
      screen.getAllByRole("button", { name: "Collapse mirror display preview" })[0],
    );
    await waitForRealtimeOutputCount(
      "shared-local-video",
      "projector",
      outputIds.length - 1,
    );
    await user.click(
      screen.getAllByRole("button", { name: "Expand mirror display preview" })[0],
    );
    await waitForRealtimeOutputCount(
      "shared-local-video",
      "projector",
      outputIds.length,
    );

    view.unmount();
    await waitForRealtimeOutputCount("shared-local-video", "projector", 0);
  });

  it("keeps Aux local-video subscriptions at the same baseline across mirror cycles", async () => {
    localStorage.setItem("worshipsync_local_video_debug", "true");
    const user = userEvent.setup();
    const store = createStore();
    store.dispatch(
      setOutputTransmitting({ outputId: "projector", value: true }),
    );
    store.dispatch(
      setOutputTransmitting({ outputId: "out_lobby", value: true }),
    );
    store.dispatch(
      updatePresentation({
        type: "local-video",
        name: "Main camera",
        slide: null,
        localVideoInput: {
          sourceId: "main-local-video",
          deviceLabel: "Main USB Capture",
          ownerDeviceId: "local-device",
          ownerLabel: "Booth",
        },
        outputIds: ["projector"],
      }),
    );
    store.dispatch(
      updatePresentation({
        ...slide(
          "Staged video",
          "staged-video",
          "https://media.test/staged.mp4",
        ),
        outputIds: ["out_lobby"],
      }),
    );

    render(
      <Provider store={store}>
        <ActiveControllerProvider profileId={AUX_ID}>
          <TransmitHandler />
        </ActiveControllerProvider>
      </Provider>,
    );

    await openMirrorControls(user, "out_lobby");
    await user.click(
      screen.getByRole("button", { name: "Expand mirror display preview" }),
    );
    const stagedCard = screen.getByTestId("staged-preview-out_lobby");
    const stagedVideo = (await within(stagedCard).findByTestId(
      "hls-video-player",
    )) as HTMLVideoElement;
    const load = HTMLMediaElement.prototype.load as jest.Mock;
    await waitFor(() => expect(load.mock.contexts).toContain(stagedVideo));
    load.mockClear();
    let playhead = 0;
    const seek = jest.fn((value: number) => {
      playhead = value;
    });
    Object.defineProperty(stagedVideo, "currentTime", {
      configurable: true,
      get: () => playhead,
      set: seek,
    });
    fireEvent.loadedMetadata(stagedVideo);
    playhead = 18.25;
    seek.mockClear();
    let destinationBaseline = 0;

    for (let cycle = 0; cycle < 3; cycle += 1) {
      await user.click(screen.getByRole("button", { name: "Mirror Main" }));
      confirmMirrorRelation(store, "out_lobby", "projector");
      expect(stagedCard).not.toHaveAttribute("hidden");
      await waitFor(() => {
        expect(
          selectResolvedOutputSlot(store.getState(), "out_lobby").info.name,
        ).toBe("Main camera");
      });
      await waitForRealtimeOutputCount("main-local-video", "out_lobby", 1);
      destinationBaseline ||= activeRealtimeOutputCount("main-local-video", "out_lobby");
      expect(within(stagedCard).getByTestId("hls-video-player")).toBe(
        stagedVideo,
      );
      expect(stagedVideo.currentTime).toBeCloseTo(18.25, 2);
      expect(seek).not.toHaveBeenCalled();
      expect(load.mock.contexts).not.toContain(stagedVideo);
      await user.click(screen.getByRole("button", { name: "Stop mirroring" }));
      confirmMirrorRelation(store, "out_lobby", "");
      expect(stagedCard).toHaveAttribute("hidden");
      expect(within(stagedCard).getByTestId("hls-video-player")).toBe(
        stagedVideo,
      );
      expect(stagedVideo.currentTime).toBeCloseTo(18.25, 2);
      expect(seek).not.toHaveBeenCalled();
      expect(load.mock.contexts).not.toContain(stagedVideo);
      await waitForRealtimeOutputCount("main-local-video", "out_lobby", destinationBaseline);
    }
  }, 30_000);
});

const activeRealtimeOutputCount = (sourceId: string, outputId: string) =>
  mockSubscribeRealtime.mock.results.filter(({ type, value }, index) => {
    if (
      type !== "return" ||
      mockSubscribeRealtime.mock.calls[index]?.[0] !== sourceId ||
      !jest.isMockFunction(value.stop) ||
      value.stop.mock.calls.length > 0
    ) {
      return false;
    }
    return (
      (value as typeof value & { diagnosticOutputId?: string })
        .diagnosticOutputId === outputId
    );
  }).length;

const waitForRealtimeOutputCount = async (
  sourceId: string,
  outputId: string,
  expectedCount: number,
) =>
  waitFor(
    () => {
      const activeCount = activeRealtimeOutputCount(sourceId, outputId);
      if (activeCount !== expectedCount) {
        throw new Error(`${sourceId}/${outputId}: expected ${expectedCount} active subscriptions, got ${activeCount}.`);
      }
    },
    { timeout: 1_000 },
  );
