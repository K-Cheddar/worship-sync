import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act } from "@testing-library/react";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import TransmitHandler from "./TransmitHandler";
import {
  presentationSlice,
  setDisplayBoardAliasId,
  setOutputMirrorPending,
  setOutputTransmitting,
  syncOutputSlots,
  updatePresentation,
} from "../../store/presentationSlice";
import {
  displayOutputsSlice,
  setDisplayOutputsFromRemote,
} from "../../store/displayOutputsSlice";
import { preferencesSlice } from "../../store/preferencesSlice";
import {
  controllerProfilesSlice,
  setControllerProfilesFromRemote,
} from "../../store/controllerProfilesSlice";
import { timersSlice } from "../../store/timersSlice";
import {
  displayMirrorSettingsSlice,
  setDisplayMirrorSettingsForChurch,
  setDisplayMirrorSettingsFromRemote,
} from "../../store/displayMirrorSettingsSlice";
import { ActiveControllerProvider } from "../../context/activeController";
import itemListsReducer from "../../store/itemListsSlice";

jest.mock("../../components/Presentation/PresentationPreview", () => ({
  __esModule: true,
  default: ({
    name,
    isTransmitting,
    toggleIsTransmitting,
    footer,
    info,
    readOnly,
    minimalHeader,
    fillWidth,
    centerPreview,
  }: {
    name: string;
    isTransmitting?: boolean;
    toggleIsTransmitting?: () => void;
    footer?: React.ReactNode;
    readOnly?: boolean;
    minimalHeader?: boolean;
    fillWidth?: boolean;
    centerPreview?: boolean;
    info?: {
      name?: string;
      displayType?: string;
      slide?: { id?: string } | null;
      videoPlayback?: { positionSeconds?: number; paused?: boolean };
    };
  }) => (
    <div
      data-testid={name.startsWith("Staged for ") ? `staged-${name}` : `preview-${name}`}
      data-live={String(!!isTransmitting)}
      data-read-only={String(!!readOnly || !!minimalHeader)}
      data-fill-width={String(!!fillWidth)}
      data-center-preview={String(!!centerPreview)}
      data-info-name={info?.name ?? ""}
      data-display-type={info?.displayType ?? ""}
      data-slide-id={info?.slide?.id ?? ""}
      data-video-position={info?.videoPlayback?.positionSeconds ?? ""}
      data-video-paused={
        info?.videoPlayback ? String(info.videoPlayback.paused) : ""
      }
    >
      {name}
      {!readOnly && !minimalHeader && (
        <button type="button" onClick={toggleIsTransmitting}>
          {`Toggle ${name}`}
        </button>
      )}
      {footer}
    </div>
  ),
}));

jest.mock("../../boards/useResolvedBoardDisplayAlias", () => ({
  useResolvedBoardDisplayAlias: ({ enabled }: { enabled: boolean }) =>
    enabled ? "board-alias" : "",
}));

jest.mock("./BoardMonitorPreview", () => ({
  __esModule: true,
  default: () => <div data-testid="preview-Board" />,
}));

/** Registry with a second projector, as an operator would configure it. */
const REGISTRY = {
  projector: { id: "projector", type: "projector", name: "Main", order: 0 },
  out_lobby: { id: "out_lobby", type: "projector", name: "Lobby", order: 1 },
  monitor: { id: "monitor", type: "monitor", name: "Stage", order: 2 },
  stream: { id: "stream", type: "stream", name: "Stream", order: 3 },
  credits: { id: "credits", type: "credits", name: "Credits", order: 4 },
};

const createStore = () => {
  const store = configureStore({
    reducer: {
      presentation: presentationSlice.reducer,
      displayOutputs: displayOutputsSlice.reducer,
      controllerProfiles: controllerProfilesSlice.reducer,
      displayMirrorSettings: displayMirrorSettingsSlice.reducer,
      timers: timersSlice.reducer,
      undoable: (
        state = {
          present: {
            preferences: preferencesSlice.getInitialState(),
          },
        },
      ) => state,
    },
  });
  store.dispatch(setDisplayOutputsFromRemote(REGISTRY));
  store.dispatch(setDisplayMirrorSettingsFromRemote(null));
  // A display belongs to no controller until it is assigned one, so the second
  // projector has to be given to the presentation controller before it appears
  // here. That assignment is what keeps it off other operators' screens.
  store.dispatch(
    setControllerProfilesFromRemote([
      {
        id: "presentation",
        type: "presentation",
        name: "Presentation",
        order: 0,
        enabled: true,
        outputIds: ["projector", "out_lobby", "monitor", "stream"],
        outputsConfigured: true,
        outlineScope: "presentation",
      },
    ]),
  );
  store.dispatch(
    syncOutputSlots([
      { id: "projector", type: "projector" },
      { id: "out_lobby", type: "projector" },
      { id: "monitor", type: "monitor" },
      { id: "stream", type: "stream" },
    ]),
  );
  return store;
};

const renderHandler = (store: ReturnType<typeof createStore>) =>
  render(
    <Provider store={store}>
      <TransmitHandler />
    </Provider>,
  );

describe("TransmitHandler with multiple outputs", () => {
  it("renders a tile per enabled output, named by the operator", () => {
    renderHandler(createStore());
    expect(screen.getByTestId("preview-Main")).toBeInTheDocument();
    expect(screen.getByTestId("preview-Lobby")).toBeInTheDocument();
    expect(screen.getByTestId("preview-Stage")).toBeInTheDocument();
    expect(screen.getByTestId("preview-Stream")).toBeInTheDocument();
  });

  it("does not render pull outputs, which have no presentation state", () => {
    renderHandler(createStore());
    expect(screen.queryByTestId("preview-Credits")).not.toBeInTheDocument();
  });

  it("hides a retired output", () => {
    const store = createStore();
    store.dispatch(
      setDisplayOutputsFromRemote({
        ...REGISTRY,
        out_lobby: { ...REGISTRY.out_lobby, enabled: false },
      }),
    );
    renderHandler(store);
    expect(screen.queryByTestId("preview-Lobby")).not.toBeInTheDocument();
    expect(screen.getByTestId("preview-Main")).toBeInTheDocument();
  });

  it("takes one projector live without taking its sibling live", async () => {
    const user = userEvent.setup();
    const store = createStore();
    renderHandler(store);

    await user.click(
      within(screen.getByTestId("preview-Lobby")).getByRole("button", { name: "Toggle Lobby" }),
    );

    expect(store.getState().presentation.outputs.out_lobby.isTransmitting).toBe(
      true,
    );
    expect(store.getState().presentation.outputs.projector.isTransmitting).toBe(
      false,
    );
    expect(screen.getByTestId("preview-Lobby")).toHaveAttribute(
      "data-live",
      "true",
    );
    expect(screen.getByTestId("preview-Main")).toHaveAttribute(
      "data-live",
      "false",
    );
  });

  it("falls back to the built-in surfaces when the registry is absent", () => {
    const store = configureStore({
      reducer: {
        presentation: presentationSlice.reducer,
        timers: timersSlice.reducer,
        undoable: (
          state = {
            present: { preferences: preferencesSlice.getInitialState() },
          },
        ) => state,
      },
    });
    render(
      <Provider store={store}>
        <TransmitHandler />
      </Provider>,
    );
    expect(screen.getByTestId("preview-Projector")).toBeInTheDocument();
    expect(screen.getByTestId("preview-Monitor")).toBeInTheDocument();
    expect(screen.getByTestId("preview-Stream")).toBeInTheDocument();
  });
});

describe("discussion board placement", () => {
  const tileOrder = () =>
    screen
      .getAllByTestId(/^preview-/)
      .map((element) => element.getAttribute("data-testid"));

  it("keeps the board under its monitor after the operator reorders displays", () => {
    const store = createStore();
    store.dispatch(
      setDisplayOutputsFromRemote({
        ...REGISTRY,
        monitor: { ...REGISTRY.monitor, order: 0 },
        projector: { ...REGISTRY.projector, order: 1 },
        out_lobby: { ...REGISTRY.out_lobby, order: 2 },
        stream: { ...REGISTRY.stream, order: 3 },
      }),
    );
    renderHandler(store);

    expect(tileOrder()).toEqual([
      "preview-Stage",
      "preview-Board",
      "preview-Main",
      "preview-Lobby",
      "preview-Stream",
    ]);
  });

  it("follows the monitor to the end of the list too", () => {
    const store = createStore();
    store.dispatch(
      setDisplayOutputsFromRemote({
        ...REGISTRY,
        projector: { ...REGISTRY.projector, order: 0 },
        stream: { ...REGISTRY.stream, order: 1 },
        monitor: { ...REGISTRY.monitor, order: 2 },
      }),
    );
    renderHandler(store);

    expect(tileOrder()).toEqual([
      "preview-Main",
      "preview-Lobby",
      "preview-Stream",
      "preview-Stage",
      "preview-Board",
    ]);
  });
});

describe("mirror controls on an auxiliary controller", () => {
  const AUX_ID = "ctrl_lobby";

  const createAuxStore = () => {
    const store = configureStore({
      reducer: {
        presentation: presentationSlice.reducer,
        displayOutputs: displayOutputsSlice.reducer,
        controllerProfiles: controllerProfilesSlice.reducer,
        displayMirrorSettings: displayMirrorSettingsSlice.reducer,
        timers: timersSlice.reducer,
        // ActiveControllerProvider switches outline scope; keep a shim so that
        // write does not throw in this focused transmit-handler suite.
        undoable: (
          state: {
            present: {
              preferences: ReturnType<typeof preferencesSlice.getInitialState>;
              itemLists: ReturnType<typeof itemListsReducer>;
            };
          } = {
              present: {
                preferences: preferencesSlice.getInitialState(),
                itemLists: itemListsReducer(undefined, { type: "@@init" }),
              },
            },
          action: { type: string },
        ) => ({
          present: {
            preferences: state.present.preferences,
            itemLists: itemListsReducer(state.present.itemLists, action),
          },
        }),
      },
    });
    store.dispatch(setDisplayOutputsFromRemote(REGISTRY));
    store.dispatch(setDisplayMirrorSettingsFromRemote(null));
    store.dispatch(
      setControllerProfilesFromRemote([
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
          order: 2,
          enabled: true,
          outputIds: ["out_lobby"],
          outputsConfigured: true,
          outlineScope: AUX_ID,
        },
      ]),
    );
    store.dispatch(
      syncOutputSlots([
        { id: "projector", type: "projector" },
        { id: "out_lobby", type: "projector" },
        { id: "monitor", type: "monitor" },
        { id: "stream", type: "stream" },
      ]),
    );
    return store;
  };

  const createTwoOutputAuxStore = () => {
    const store = createAuxStore();
    store.dispatch(
      setDisplayOutputsFromRemote({
        ...REGISTRY,
        out_annex: {
          id: "out_annex",
          type: "projector",
          name: "Annex TVs",
          order: 5,
        },
      }),
    );
    store.dispatch(
      setControllerProfilesFromRemote([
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
          order: 2,
          enabled: true,
          outputIds: ["out_lobby", "out_annex"],
          outputsConfigured: true,
          outlineScope: AUX_ID,
        },
      ]),
    );
    store.dispatch(
      syncOutputSlots([
        { id: "projector", type: "projector" },
        { id: "out_lobby", type: "projector" },
        { id: "out_annex", type: "projector" },
        { id: "monitor", type: "monitor" },
        { id: "stream", type: "stream" },
      ]),
    );
    return store;
  };

  const renderAuxHandler = (store: ReturnType<typeof createAuxStore>) =>
    render(
      <Provider store={store}>
        <ActiveControllerProvider profileId={AUX_ID}>
          <TransmitHandler />
        </ActiveControllerProvider>
      </Provider>,
    );

  it("shows Live on All only when the active controller has multiple outputs", () => {
    renderAuxHandler(createAuxStore());
    expect(
      screen.queryByRole("switch", { name: /Live on All/ }),
    ).not.toBeInTheDocument();
  });

  it("turns a mixed set of same-type outputs on together, then turns all off", async () => {
    const user = userEvent.setup();
    const store = createTwoOutputAuxStore();
    store.dispatch(
      setOutputTransmitting({ outputId: "out_lobby", value: true }),
    );
    renderAuxHandler(store);

    const liveOnAll = screen.getByRole("switch", { name: /Live on All/ });
    expect(liveOnAll).toHaveAttribute("aria-checked", "false");
    await user.click(liveOnAll);

    expect(store.getState().presentation.outputs.out_lobby.isTransmitting).toBe(
      true,
    );
    expect(store.getState().presentation.outputs.out_annex.isTransmitting).toBe(
      true,
    );
    expect(store.getState().presentation.outputs.projector.isTransmitting).toBe(
      false,
    );
    expect(liveOnAll).toHaveAttribute("aria-checked", "true");

    await user.click(liveOnAll);
    expect(store.getState().presentation.outputs.out_lobby.isTransmitting).toBe(
      false,
    );
    expect(store.getState().presentation.outputs.out_annex.isTransmitting).toBe(
      false,
    );
  });

  it("clears only the active controller's displays", async () => {
    const user = userEvent.setup();
    const store = createTwoOutputAuxStore();
    for (const id of ["projector", "monitor", "stream", "out_lobby", "out_annex"]) {
      store.dispatch(setOutputTransmitting({ outputId: id, value: true }));
    }
    store.dispatch(
      updatePresentation({
        type: "song",
        name: "Shared slide",
        slide: {
          id: "slide-shared",
          name: "Shared slide",
          type: "Verse",
          boxes: [{ words: "Welcome", width: 100, height: 100 }],
        },
        outputIds: ["projector", "monitor", "stream", "out_lobby", "out_annex"],
      } as never),
    );
    renderAuxHandler(store);

    await user.click(screen.getByRole("button", { name: "Clear All" }));

    for (const id of ["out_lobby", "out_annex"]) {
      expect(store.getState().presentation.outputs[id].info.name).toBe("");
    }
    for (const id of ["projector", "monitor", "stream"]) {
      expect(store.getState().presentation.outputs[id].info.name).toBe(
        "Shared slide",
      );
    }
  });

  it("renders owned displays without duplicate source previews", () => {
    const store = createAuxStore();
    renderAuxHandler(store);
    expect(within(screen.getByTestId("preview-Lobby")).getByRole("button", { name: "Mirror Main (Projector)" })).toBeInTheDocument();
    expect(
      screen
        .getAllByTestId(/^preview-/)
        .map((preview) => preview.getAttribute("data-testid")),
    ).toEqual(["preview-Lobby"]);
    expect(screen.queryByTestId("preview-Main")).not.toBeInTheDocument();
    expect(screen.queryByTestId("preview-Projector")).not.toBeInTheDocument();
  });

  it("shows mirror save progress and blocks duplicate mirror actions", () => {
    const store = createAuxStore();
    renderAuxHandler(store);
    act(() => store.dispatch(setOutputMirrorPending({ outputId: "out_lobby", pending: true })));

    const preview = within(screen.getByTestId("preview-Lobby"));
    expect(preview.getByRole("status")).toHaveTextContent("Saving mirror change");
    expect(preview.getByRole("button", { name: "Mirror Main (Projector)" })).toBeDisabled();
  });

  it("switches between configured same-type sources without rendering source tiles", async () => {
    const user = userEvent.setup();
    const store = createAuxStore();
    store.dispatch(setDisplayOutputsFromRemote({
      ...REGISTRY,
      projector_hall: { id: "projector_hall", type: "projector", name: "Hall Projector", order: 4, enabled: true },
    }));
    store.dispatch(syncOutputSlots([
      { id: "projector", type: "projector" },
      { id: "out_lobby", type: "projector" },
      { id: "projector_hall", type: "projector" },
      { id: "monitor", type: "monitor" },
      { id: "stream", type: "stream" },
    ]));
    store.dispatch(setOutputTransmitting({ outputId: "projector_hall", value: true }));
    store.dispatch(updatePresentation({
      type: "song", name: "Hall slide", slide: { type: "Verse", name: "Hall slide", id: "hall-slide", boxes: [] }, outputIds: ["projector_hall"],
    }));
    renderAuxHandler(store);
    expect(screen.queryByTestId("preview-Hall Projector")).not.toBeInTheDocument();
    const picker = within(screen.getByTestId("preview-Lobby")).getByRole("combobox", { name: "Choose mirror source for Lobby" });
    await user.click(picker);
    await user.click(screen.getByRole("option", { name: "Hall Projector (Projector)" }));
    expect(store.getState().presentation.outputs.out_lobby.followingOutputId).toBe("projector_hall");
    expect(picker).toHaveTextContent("Hall Projector (Projector)");
    expect(screen.getByTestId("preview-Lobby")).toHaveAttribute("data-info-name", "Hall slide");
  });

  it("toggles mirroring from the same control", async () => {
    const user = userEvent.setup();
    const store = createAuxStore();
    store.dispatch(setOutputTransmitting({ outputId: "projector", value: true }));
    store.dispatch(setOutputTransmitting({ outputId: "out_lobby", value: true }));
    render(
      <Provider store={store}>
        <ActiveControllerProvider profileId={AUX_ID}>
          <TransmitHandler />
        </ActiveControllerProvider>
      </Provider>,
    );

    const preview = within(screen.getByTestId("preview-Lobby"));
    const mirrorButton = preview.getByRole("button", { name: "Mirror Main (Projector)" });

    await user.click(mirrorButton);

    const stopButton = preview.getByRole("button", {
      name: "Stop mirroring",
    });
    expect(preview.getByTestId("mirror-status-out_lobby")).toHaveTextContent(
      "Mirroring Main (Projector)",
    );
    expect(stopButton).toHaveAttribute("aria-pressed", "true");
    expect(
      store.getState().presentation.outputs.out_lobby.followingOutputId,
    ).toBe("projector");

    await user.click(stopButton);

    expect(
      preview.getByRole("button", { name: "Mirror Main (Projector)" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(
      store.getState().presentation.outputs.out_lobby.followingOutputId,
    ).toBe("");
  });

  it("follows source video while retaining the destination's independently staged video", async () => {
    const user = userEvent.setup();
    const store = createAuxStore();
    store.dispatch(setOutputTransmitting({ outputId: "projector", value: true }));
    store.dispatch(setOutputTransmitting({ outputId: "out_lobby", value: true }));
    const sourceCue = { mediaKey: "remote:video-a", positionSeconds: 20, paused: false, atServerMs: 1000, generation: 1, applySeek: true };
    store.dispatch(updatePresentation({
      type: "song", name: "Source slide", slide: { type: "Verse", name: "Source slide", id: "source-slide", boxes: [] }, videoPlayback: sourceCue, outputIds: ["projector"],
    }));
    store.dispatch(updatePresentation({
      type: "song", name: "Lobby slide", slide: { type: "Verse", name: "Lobby slide", id: "lobby-slide", boxes: [] },
      videoPlayback: { ...sourceCue, mediaKey: "remote:video-lobby", positionSeconds: 7 }, outputIds: ["out_lobby"],
    }));
    renderAuxHandler(store);
    const auxPreview = screen.getByTestId("preview-Lobby");
    const preview = within(auxPreview);
    await user.click(preview.getByRole("button", { name: "Mirror Main (Projector)" }));
    expect(auxPreview).toHaveAttribute("data-info-name", "Source slide");
    const stagedPreview = screen.getByTestId("staged-Staged for Lobby");
    expect(stagedPreview).toHaveAttribute("data-info-name", "Lobby slide");
    expect(stagedPreview).toHaveAttribute("data-video-position", "7");
    act(() => store.dispatch(updatePresentation({
      type: "song", name: "Source update", slide: { type: "Verse", name: "Source update", id: "source-update", boxes: [] },
      videoPlayback: { ...sourceCue, positionSeconds: 32, generation: 2 }, outputIds: ["projector"],
    })));
    expect(auxPreview).toHaveAttribute("data-info-name", "Source update");
    expect(stagedPreview).toHaveAttribute("data-info-name", "Lobby slide");
    expect(stagedPreview).toHaveAttribute("data-video-position", "7");
    await user.click(preview.getByRole("button", { name: "Stop mirroring" }));
    expect(auxPreview).toHaveAttribute("data-info-name", "Lobby slide");
    expect(screen.queryByTestId("preview-Projector")).not.toBeInTheDocument();
  });

  it("keeps an active mirror and Stop control visible when its source is disabled", async () => {
    const user = userEvent.setup();
    const store = createAuxStore();
    renderAuxHandler(store);
    const preview = within(screen.getByTestId("preview-Lobby"));
    await user.click(preview.getByRole("button", { name: "Mirror Main (Projector)" }));
    act(() => store.dispatch(setDisplayOutputsFromRemote({
      ...REGISTRY,
      projector: { ...REGISTRY.projector, enabled: false },
    })));
    expect(preview.getByTestId("mirror-status-out_lobby")).toHaveTextContent("Main (Projector) is disabled or no longer allowed.");
    await user.click(preview.getByRole("button", { name: "Stop mirroring" }));
    expect(store.getState().presentation.outputs.out_lobby.followingOutputId).toBe("");
  });

  it("offers explicitly configured cross-type sources on the presentation controller", () => {
    const store = createStore();
    store.dispatch(setDisplayMirrorSettingsForChurch({
      churchId: "church",
      data: {
        projector: {
          configured: true,
          sourceIds: ["out_lobby", "monitor"],
          preferredSourceId: "monitor",
        },
      },
    }));
    renderHandler(store);
    const preview = within(screen.getByTestId("preview-Main"));
    expect(preview.getByRole("button", { name: "Mirror Stage (Monitor)" })).toBeInTheDocument();
    expect(preview.getByRole("combobox", { name: "Choose mirror source for Main" })).toBeInTheDocument();
  });

  it("shows the Monitor profile in a mirrored Projector card and keeps its staged preview", async () => {
    const user = userEvent.setup();
    const store = createStore();
    store.dispatch(setDisplayMirrorSettingsForChurch({
      churchId: "church",
      data: {
        out_lobby: {
          configured: true,
          sourceIds: ["monitor"],
          preferredSourceId: "monitor",
        },
      },
    }));
    store.dispatch(setOutputTransmitting({ outputId: "monitor", value: true }));
    store.dispatch(updatePresentation({
      type: "song",
      name: "Stage source",
      displayType: "monitor",
      nextSlide: { name: "Next stage slide", boxes: [] },
      slide: { type: "Verse", name: "Stage source", id: "stage-source", boxes: [] },
      outputIds: ["monitor"],
    } as never));
    store.dispatch(setOutputTransmitting({ outputId: "out_lobby", value: true }));
    store.dispatch(updatePresentation({
      type: "song",
      name: "Lobby staged",
      displayType: "projector",
      slide: { type: "Verse", name: "Lobby staged", id: "lobby-staged", boxes: [] },
      outputIds: ["out_lobby"],
    } as never));

    renderHandler(store);
    const card = screen.getByTestId("preview-Lobby");
    await user.click(within(card).getByRole("button", { name: "Mirror Stage (Monitor)" }));

    expect(card).toHaveAttribute("data-info-name", "Stage source");
    expect(card).toHaveAttribute("data-display-type", "monitor");
    expect(card).toHaveAttribute("data-live", "true");
    expect(screen.getByTestId("staged-Staged for Lobby")).toHaveAttribute("data-info-name", "Lobby staged");
    expect(screen.getByTestId("staged-Staged for Lobby")).toHaveAttribute("data-display-type", "projector");
  });

  it("does not show the Presentation board takeover on an auxiliary controller", () => {
    const store = createAuxStore();
    store.dispatch(
      setDisplayBoardAliasId({
        aliasId: "live-board",
        outputIds: ["monitor"],
      }),
    );

    render(
      <Provider store={store}>
        <ActiveControllerProvider profileId={AUX_ID}>
          <TransmitHandler />
        </ActiveControllerProvider>
      </Provider>,
    );

    expect(screen.queryByText("Discussion Board")).not.toBeInTheDocument();
    expect(screen.queryByTestId("preview-Board")).not.toBeInTheDocument();
  });
});
