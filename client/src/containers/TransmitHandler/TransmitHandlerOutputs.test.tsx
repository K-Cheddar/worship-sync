import { render, screen, waitFor, within } from "@testing-library/react";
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
  updateOutputsFromRemote,
} from "../../store/presentationSlice";
import {
  displayOutputsSlice,
  setDisplayOutputsFromRemote,
} from "../../store/displayOutputsSlice";
import { preferencesSlice, setQuickLinks } from "../../store/preferencesSlice";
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
    footerVisible,
    headerStatus,
    info,
    outputId,
    quickLinks,
    hideContentQuickLinks,
    hideQuickLinks,
    contextualQuickLinks,
    readOnly,
    minimalHeader,
    fillWidth,
    centerPreview,
  }: {
    name: string;
    isTransmitting?: boolean;
    toggleIsTransmitting?: () => void;
    footer?: React.ReactNode;
    footerVisible?: boolean;
    headerStatus?: React.ReactNode;
    outputId?: string;
    quickLinks?: Array<{ id: string; label: string; action?: "clear" }>;
    hideContentQuickLinks?: boolean;
    hideQuickLinks?: boolean;
    contextualQuickLinks?: Array<{
      id: string;
      label: string;
      ariaLabel: string;
      tooltip: string;
      isExpanded: boolean;
      onClick: () => void;
    }>;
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
      {headerStatus}
      {!hideQuickLinks && contextualQuickLinks && contextualQuickLinks.length > 0 && (
        <ul data-testid={`quick-link-rail-${outputId}`}>
          {contextualQuickLinks.map((link) => (
            <li key={link.id}>
              <button
                type="button"
                aria-label={link.ariaLabel}
                title={link.tooltip}
                aria-pressed={link.isExpanded}
                onClick={link.onClick}
              >
                {link.label}
              </button>
            </li>
          ))}
        </ul>
      )}
      {!hideQuickLinks && !hideContentQuickLinks && quickLinks && quickLinks.length > 0 && (
        <ul data-testid={`quick-link-rail-content-${outputId}`}>
          {quickLinks
            .filter((link) => !link.action)
            .map((link) => <li key={link.id}>{link.label}</li>)}
        </ul>
      )}
      {!readOnly && !minimalHeader && (
        <button type="button" onClick={toggleIsTransmitting}>
          {`Toggle ${name}`}
        </button>
      )}
      <div hidden={footerVisible === false} data-testid={`footer-${outputId}`}>
        {footer}
      </div>
    </div>
  ),
}));

jest.mock("../../components/QuickLink/QuickLink", () => ({
  __esModule: true,
  default: ({
    id,
    label,
    outputId,
    compact,
  }: {
    id: string;
    label: string;
    outputId?: string;
    compact?: boolean;
  }) => (
    <li
      data-testid={`quick-link-${id}`}
      data-output-id={outputId}
      data-compact={String(!!compact)}
    >
      {label}
    </li>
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
        state: {
          present: {
            preferences: ReturnType<typeof preferencesSlice.getInitialState>;
          };
        } = {
          present: {
            preferences: preferencesSlice.getInitialState(),
          },
        },
        action,
      ) => ({
        ...state,
        present: {
          ...state.present,
          preferences: preferencesSlice.reducer(
            state.present.preferences,
            action,
          ),
        },
      }),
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

beforeEach(() => {
  window.localStorage.clear();
});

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

  it("shows both bulk controls for multiple mixed render types", () => {
    renderHandler(createStore());
    expect(screen.getByTestId("bulk-control-toolbar")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear All" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /Live on All/ })).toBeInTheDocument();
  });

  it("places every configured Stream quick link below its own preview without duplicating it in the rail", () => {
    const store = createStore();
    store.dispatch(
      setDisplayOutputsFromRemote({
        ...REGISTRY,
        stream_2: { id: "stream_2", type: "stream", name: "Overflow Stream", order: 5 },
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
          outputIds: ["projector", "out_lobby", "monitor", "stream", "stream_2"],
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
        { id: "stream_2", type: "stream" },
      ]),
    );
    store.dispatch(setQuickLinks([
      ...Array.from({ length: 11 }, (_, index) => ({
        id: `first-${index + 1}`,
        label: `First ${index + 1}`,
        outputId: "stream",
        displayType: "stream" as const,
        canDelete: true,
      })),
      {
        id: "clear-first",
        label: "Clear Stream",
        outputId: "stream",
        displayType: "stream",
        action: "clear",
        canDelete: true,
      },
      {
        id: "second-one",
        label: "Second Stream Shortcut",
        outputId: "stream_2",
        displayType: "stream",
        canDelete: true,
      },
    ]));
    store.dispatch(setDisplayMirrorSettingsFromRemote({
      stream_2: {
        configured: true,
        sourceIds: ["stream"],
        preferredSourceId: "stream",
      },
    }));

    render(
      <Provider store={store}>
        <TransmitHandler variant="overlayStreamFocus" />
      </Provider>,
    );

    const firstPreview = screen.getByTestId("preview-Stream");
    const firstLinks = screen.getByTestId("overlay-stream-quick-links-stream");
    const secondPreview = screen.getByTestId("preview-Overflow Stream");
    const secondLinks = screen.getByTestId("overlay-stream-quick-links-stream_2");
    expect(firstPreview.compareDocumentPosition(firstLinks) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(secondPreview.compareDocumentPosition(secondLinks) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(firstLinks).toHaveClass("grid-cols-2", "sm:grid-cols-3", "lg:grid-cols-4");
    expect(within(firstLinks).getAllByRole("listitem")).toHaveLength(11);
    expect(within(secondLinks).getByTestId("quick-link-second-one")).toHaveAttribute(
      "data-output-id",
      "stream_2",
    );
    expect(screen.queryByText("Clear Stream")).not.toBeInTheDocument();
    expect(screen.queryByTestId("quick-link-rail-content-stream")).not.toBeInTheDocument();
    expect(screen.queryByTestId("quick-link-rail-content-stream_2")).not.toBeInTheDocument();
    expect(
      within(screen.getByTestId("quick-link-rail-stream_2")).getByRole("button", {
        name: "Mirroring",
      }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("quick-link-first-1")).toHaveAttribute("data-compact", "true");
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

  it("keeps the hidden board controls with its monitor after displays are reordered", async () => {
    const user = userEvent.setup();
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

    expect(screen.queryByTestId("preview-Board")).not.toBeInTheDocument();
    const boardLink = within(
      screen.getByTestId("quick-link-rail-monitor"),
    ).getByRole("button", { name: "Discussion Board" });
    await user.click(boardLink);
    await waitFor(() =>
      expect(tileOrder()).toEqual([
        "preview-Stage",
        "preview-Board",
        "preview-Main",
        "preview-Lobby",
        "preview-Stream",
      ]),
    );
  });

  it("keeps the board shortcut with its monitor when the monitor is last", async () => {
    const user = userEvent.setup();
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

    expect(screen.queryByTestId("preview-Board")).not.toBeInTheDocument();
    await user.click(
      within(screen.getByTestId("quick-link-rail-monitor")).getByRole(
        "button",
        { name: "Discussion Board" },
      ),
    );
    await waitFor(() =>
      expect(tileOrder()).toEqual([
        "preview-Main",
        "preview-Lobby",
        "preview-Stream",
        "preview-Stage",
        "preview-Board",
      ]),
    );
  });

  it("keeps board controls independently hidden while the output stays active", async () => {
    const user = userEvent.setup();
    const store = createStore();
    store.dispatch(
      setDisplayBoardAliasId({ aliasId: "live-board", outputIds: ["monitor"] }),
    );
    renderHandler(store);

    const monitorLink = within(
      screen.getByTestId("quick-link-rail-monitor"),
    ).getByRole("button", { name: "Discussion Board" });
    expect(monitorLink).toHaveAttribute("aria-pressed", "false");
    expect(monitorLink).toHaveAttribute("title", "Discussion Board");
    expect(screen.queryByTestId("preview-Board")).not.toBeInTheDocument();
    expect(store.getState().presentation.outputs.monitor.boardAliasId).toBe(
      "live-board",
    );
    expect(
      within(screen.getByTestId("preview-Stage")).getByRole("img", {
        name: "Discussion Board displayed on Stage",
      }),
    ).toBeInTheDocument();

    await user.click(monitorLink);
    expect(monitorLink).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByTestId("preview-Board")).toBeInTheDocument();
    expect(store.getState().presentation.outputs.monitor.boardAliasId).toBe(
      "live-board",
    );

    const boardHeader = within(
      screen.getByTestId("discussion-board-controls"),
    ).getByRole("button", { name: "Discussion Board" });
    expect(boardHeader).toHaveAttribute("aria-expanded", "true");
    await user.click(boardHeader);
    expect(boardHeader).toHaveAttribute("aria-expanded", "false");
    expect(monitorLink).toHaveAttribute("aria-pressed", "true");

    await user.click(monitorLink);
    expect(monitorLink).toHaveAttribute("aria-pressed", "false");
    await waitFor(() =>
      expect(screen.queryByTestId("preview-Board")).not.toBeInTheDocument(),
    );
    expect(store.getState().presentation.outputs.monitor.boardAliasId).toBe(
      "live-board",
    );
    expect(
      within(screen.getByTestId("preview-Stage")).getByRole("img", {
        name: "Discussion Board displayed on Stage",
      }),
    ).toBeInTheDocument();
  });

  it("persists independent panel visibility through a remount without changing output state", async () => {
    const user = userEvent.setup();
    const storageKey =
      "worshipsync:transmit-panel-visibility:v1:local:presentation";
    window.localStorage.removeItem(storageKey);
    const store = createStore();
    store.dispatch(
      setDisplayMirrorSettingsForChurch({
        churchId: "church",
        data: {
          monitor: {
            configured: true,
            sourceIds: ["projector"],
            preferredSourceId: "projector",
          },
        },
      }),
    );
    store.dispatch(
      setDisplayBoardAliasId({ aliasId: "live-board", outputIds: ["monitor"] }),
    );

    const { unmount } = renderHandler(store);
    const boardLink = within(
      screen.getByTestId("quick-link-rail-monitor"),
    ).getByRole("button", { name: "Discussion Board" });
    const mirrorLink = within(
      screen.getByTestId("quick-link-rail-monitor"),
    ).getByRole("button", { name: "Mirroring" });
    expect(screen.queryByTestId("preview-Board")).not.toBeInTheDocument();
    expect(
      within(screen.getByTestId("preview-Stage")).queryByRole("button", {
        name: "Mirror Main",
      }),
    ).not.toBeInTheDocument();

    await user.click(boardLink);
    await user.click(mirrorLink);
    expect(await screen.findByTestId("preview-Board")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("preview-Stage")).getByRole("button", {
        name: "Mirror Main",
      }),
    ).toBeInTheDocument();
    expect(store.getState().presentation.outputs.monitor.boardAliasId).toBe(
      "live-board",
    );

    expect(JSON.parse(window.localStorage.getItem(storageKey) ?? "{}")).toEqual({
      mirrorControlsOpenByOutputId: { monitor: true },
      boardPanelVisible: true,
      boardSectionOpen: true,
    });

    unmount();
    renderHandler(store);
    expect(screen.getByTestId("preview-Board")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("discussion-board-controls")).getByRole(
        "button",
        { name: "Discussion Board" },
      ),
    ).toHaveAttribute("aria-expanded", "true");
    expect(
      within(screen.getByTestId("preview-Stage")).getByRole("button", {
        name: "Mirror Main",
      }),
    ).toBeInTheDocument();
    expect(store.getState().presentation.outputs.monitor.boardAliasId).toBe(
      "live-board",
    );

    window.localStorage.removeItem(storageKey);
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
        {
          id: "overlay",
          type: "overlay",
          name: "Overlay",
          order: 3,
          enabled: true,
          outputIds: ["stream", "out_lobby"],
          outputsConfigured: true,
          outlineScope: "overlay",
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

  const createOverlayTwoStreamStore = () => {
    const store = createAuxStore();
    const additionalStream = {
      id: "out_stream2",
      type: "stream",
      name: "Second Stream",
      order: 5,
    } as const;
    store.dispatch(setDisplayOutputsFromRemote({
      ...REGISTRY,
      out_stream2: additionalStream,
    }));
    store.dispatch(setControllerProfilesFromRemote(
      store.getState().controllerProfiles.list.map((profile) =>
        profile.id === "overlay"
          ? { ...profile, outputIds: ["stream", "out_stream2", "out_lobby"] }
          : profile,
      ),
    ));
    store.dispatch(syncOutputSlots([
      { id: "projector", type: "projector" },
      { id: "out_lobby", type: "projector" },
      { id: "monitor", type: "monitor" },
      { id: "stream", type: "stream" },
      { id: "out_stream2", type: "stream" },
    ]));
    return store;
  };

  const confirmMirrorRelation = (
    store: ReturnType<typeof createAuxStore> | ReturnType<typeof createStore>,
    outputId: string,
    followingOutputId: string,
  ) => {
    const destination = store.getState().presentation.outputs[outputId];
    const sourceName = store.getState().displayOutputs.list.find(
      (output) => output.id === followingOutputId,
    )?.name;
    act(() => store.dispatch(updateOutputsFromRemote({
      [outputId]: {
        type: destination.type,
        followingOutputId,
        followingOutputName: sourceName ?? "",
      },
    })));
    act(() => store.dispatch(setOutputMirrorPending({
      outputId,
      pending: false,
    })));
  };

  const renderAuxHandler = (store: ReturnType<typeof createAuxStore>) =>
    render(
      <Provider store={store}>
        <ActiveControllerProvider profileId={AUX_ID}>
          <TransmitHandler />
        </ActiveControllerProvider>
      </Provider>,
    );

  const renderOverlayHandler = (store: ReturnType<typeof createAuxStore>) =>
    render(
      <Provider store={store}>
        <ActiveControllerProvider profileId="overlay">
          <TransmitHandler
            visibleScreens={["stream"]}
            variant="overlayStreamFocus"
          />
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

  it("limits Overlay Controller Clear All to its visible Streams even when it owns a hidden projector", async () => {
    const user = userEvent.setup();
    const store = createOverlayTwoStreamStore();
    for (const id of ["projector", "monitor", "stream", "out_stream2", "out_lobby"]) {
      store.dispatch(setOutputTransmitting({ outputId: id, value: true }));
    }
    store.dispatch(
      updatePresentation({
        type: "song",
        name: "Shared slide",
        slide: {
          id: "slide-overlay-scope",
          name: "Shared slide",
          type: "Verse",
          boxes: [{ words: "Welcome", width: 100, height: 100 }],
        },
        outputIds: ["projector", "monitor", "stream", "out_stream2", "out_lobby"],
      } as never),
    );
    renderOverlayHandler(store);

    await user.click(screen.getByRole("button", { name: "Clear All" }));

    for (const id of ["stream", "out_stream2"]) {
      expect(store.getState().presentation.outputs[id].info.name).toBe("");
    }
    for (const id of ["projector", "monitor", "out_lobby"]) {
      expect(store.getState().presentation.outputs[id].info.name).toBe("Shared slide");
    }
  });

  it("loads an external mirror source preview when its destination expands", async () => {
    const user = userEvent.setup();
    const store = createAuxStore();
    renderAuxHandler(store);
    const lobby = within(screen.getByTestId("preview-Lobby"));
    await openMirrorControls(user, "out_lobby");
    expect(lobby.getByRole("button", { name: "Mirror Main" })).toBeInTheDocument();
    expect(lobby.getByRole("button", { name: "Expand mirror display preview" })).toHaveAttribute("aria-expanded", "false");
    expect(lobby.queryByTestId("mirror-secondary-preview-out_lobby")).not.toBeInTheDocument();
    await user.click(lobby.getByRole("button", { name: "Expand mirror display preview" }));
    expect(screen.getByTestId("preview-Mirror source: Main")).toBeInTheDocument();
    expect(screen.getAllByTestId("mirror-preview-frame")).toHaveLength(2);
    expect(screen.queryByTestId("preview-Main")).not.toBeInTheDocument();
    expect(screen.queryByTestId("preview-Projector")).not.toBeInTheDocument();
  });

  it("explains graph-blocked starts and keeps Stop Mirroring enabled for an existing relation", async () => {
    const user = userEvent.setup();
    const store = createAuxStore();
    store.dispatch(setDisplayMirrorSettingsForChurch({
      churchId: "church",
      data: {
        out_lobby: {
          configured: true,
          sourceIds: ["projector"],
          preferredSourceId: "projector",
        },
      },
    }));
    store.dispatch(updateOutputsFromRemote({
      projector: { type: "projector", followingOutputId: "monitor" },
    }));
    renderAuxHandler(store);

    const preview = within(screen.getByTestId("preview-Lobby"));
    await openMirrorControls(user, "out_lobby");
    const mirrorButton = preview.getByRole("button", { name: "Mirror Main" });
    expect(mirrorButton).toBeDisabled();
    expect(preview.getByRole("status")).toHaveTextContent(
      "Stop mirroring Main before using it as a source.",
    );

    act(() => store.dispatch(presentationSlice.actions.restoreOutputFollowing({
      outputId: "out_lobby",
      followingOutputId: "projector",
      followingOutputName: "Main",
    })));
    const stopButton = preview.getByRole("button", { name: "Stop mirroring" });
    expect(stopButton).toBeEnabled();
    expect(preview.getAllByRole("button", { name: /^(Mirror Main|Stop mirroring)$/ }))
      .toHaveLength(1);
  });

  it("gives every expanded destination its own preview when multiple destinations share a source", async () => {
    const user = userEvent.setup();
    const store = createTwoOutputAuxStore();
    renderAuxHandler(store);

    const lobby = within(screen.getByTestId("preview-Lobby"));
    const annex = within(screen.getByTestId("preview-Annex TVs"));
    await openMirrorControls(user, "out_lobby");
    await openMirrorControls(user, "out_annex");
    await user.click(lobby.getByRole("button", { name: "Expand mirror display preview" }));
    expect(screen.getAllByTestId("preview-Mirror source: Main")).toHaveLength(1);
    expect(screen.getByTestId("mirror-source-preview-out_lobby")).not.toHaveAttribute("hidden");
    expect(annex.queryByTestId("mirror-secondary-preview-out_annex")).not.toBeInTheDocument();
    await user.click(annex.getByRole("button", { name: "Expand mirror display preview" }));
    expect(screen.getAllByTestId("preview-Mirror source: Main")).toHaveLength(2);
    expect(screen.getByTestId("mirror-source-preview-out_annex")).not.toHaveAttribute("hidden");
  });

  it("keeps a second destination's source preview available when the first is already mirroring", async () => {
    const user = userEvent.setup();
    const store = createTwoOutputAuxStore();
    renderAuxHandler(store);
    const lobby = within(screen.getByTestId("preview-Lobby"));
    const annex = within(screen.getByTestId("preview-Annex TVs"));
    await openMirrorControls(user, "out_lobby");
    await openMirrorControls(user, "out_annex");

    await user.click(lobby.getByRole("button", { name: "Mirror Main" }));
    confirmMirrorRelation(store, "out_lobby", "projector");
    await user.click(lobby.getByRole("button", { name: "Expand mirror display preview" }));
    expect(screen.getByTestId("staged-preview-out_lobby")).not.toHaveAttribute("hidden");
    expect(screen.getByTestId("mirror-source-preview-out_lobby")).toHaveAttribute("hidden");

    await user.click(annex.getByRole("button", { name: "Expand mirror display preview" }));
    expect(screen.getByTestId("mirror-source-preview-out_annex")).not.toHaveAttribute("hidden");
    expect(within(screen.getByTestId("mirror-source-preview-out_annex")).getByTestId("preview-Mirror source: Main")).toBeInTheDocument();
  });

  it("does not reserve mirror status or preview space when collapsed or when mirroring starts", async () => {
    const user = userEvent.setup();
    const store = createAuxStore();
    renderAuxHandler(store);
    const lobby = within(screen.getByTestId("preview-Lobby"));

    expect(lobby.queryByTestId("mirror-status-out_lobby")).not.toBeInTheDocument();
    expect(lobby.queryByTestId("mirror-secondary-preview-out_lobby")).not.toBeInTheDocument();
    await openMirrorControls(user, "out_lobby");
    await user.click(lobby.getByRole("button", { name: "Mirror Main" }));
    confirmMirrorRelation(store, "out_lobby", "projector");
    expect(lobby.getByRole("button", { name: "Stop mirroring" })).toHaveAttribute("aria-pressed", "true");
    expect(lobby.getByRole("button", { name: "Expand mirror display preview" })).toHaveAttribute("aria-expanded", "false");
    expect(lobby.queryByTestId("mirror-secondary-preview-out_lobby")).not.toBeInTheDocument();
  });

  it("shows mirror save progress and blocks duplicate mirror actions", async () => {
    const user = userEvent.setup();
    const store = createAuxStore();
    renderAuxHandler(store);
    await openMirrorControls(user, "out_lobby");
    act(() => store.dispatch(setOutputMirrorPending({ outputId: "out_lobby", pending: true })));

    const preview = within(screen.getByTestId("preview-Lobby"));
    expect(preview.getByRole("status")).toHaveTextContent("Saving mirror change");
    expect(preview.getByRole("button", { name: "Mirror Main" })).toBeDisabled();
  });

  it("shows the configured source preview and starts mirroring with one action", async () => {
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
    store.dispatch(setDisplayMirrorSettingsForChurch({
      churchId: "church",
      data: {
        out_lobby: { configured: true, sourceIds: ["projector_hall"], preferredSourceId: "projector_hall" },
      },
    }));
    renderAuxHandler(store);
    const lobby = within(screen.getByTestId("preview-Lobby"));
    await openMirrorControls(user, "out_lobby");
    await user.click(lobby.getByRole("button", { name: "Expand mirror display preview" }));
    expect(screen.getByTestId("preview-Mirror source: Hall Projector")).toBeInTheDocument();
    const button = lobby.getByRole("button", { name: "Mirror Hall Projector" });
    await user.click(button);
    confirmMirrorRelation(store, "out_lobby", "projector_hall");
    expect(store.getState().presentation.outputs.out_lobby.followingOutputId).toBe("projector_hall");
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

    await openMirrorControls(user, "out_lobby");

    const preview = within(screen.getByTestId("preview-Lobby"));
    const mirrorQuickLink = within(
      screen.getByTestId("quick-link-rail-out_lobby"),
    ).getByRole("button", { name: "Mirroring" });
    const mirrorButton = preview.getByRole("button", { name: "Mirror Main" });

    await user.click(mirrorButton);
    confirmMirrorRelation(store, "out_lobby", "projector");

    const stopButton = preview.getByRole("button", { name: "Stop mirroring" });
    expect(preview.getAllByRole("button", { name: /^(Mirror Main|Stop mirroring)$/ })).toHaveLength(1);
    expect(preview.queryByRole("button", { name: "Mirror Main" })).not.toBeInTheDocument();
    expect(preview.getByTestId("mirror-status-out_lobby")).toHaveTextContent(
      "Mirroring Main",
    );
    expect(stopButton).toHaveAttribute("aria-pressed", "true");
    expect(
      store.getState().presentation.outputs.out_lobby.followingOutputId,
    ).toBe("projector");

    expect(mirrorQuickLink).toHaveAttribute("title", "Mirroring Main");
    await user.click(mirrorQuickLink);
    expect(mirrorQuickLink).toHaveAttribute("aria-pressed", "false");
    expect(preview.queryByRole("button", { name: "Stop mirroring" })).not.toBeInTheDocument();
    expect(
      preview.getByRole("img", { name: "Mirroring Main" }),
    ).toBeInTheDocument();
    expect(
      store.getState().presentation.outputs.out_lobby.followingOutputId,
    ).toBe("projector");

    await user.click(mirrorQuickLink);
    const reopenedStopButton = preview.getByRole("button", {
      name: "Stop mirroring",
    });
    await user.click(reopenedStopButton);
    confirmMirrorRelation(store, "out_lobby", "");

    expect(
      preview.getByRole("button", { name: "Mirror Main" }),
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
    await openMirrorControls(user, "out_lobby");
    await user.click(preview.getByRole("button", { name: "Expand mirror display preview" }));
    expect(screen.getByTestId("preview-Mirror source: Main")).toBeInTheDocument();
    const stagedPreview = screen.getByTestId("staged-Staged for Lobby");
    const stagedPreviewNode = stagedPreview;
    expect(screen.getByTestId("mirror-source-preview-out_lobby")).not.toHaveAttribute("hidden");
    expect(screen.getByTestId("staged-preview-out_lobby")).toHaveAttribute("hidden");
    await user.click(preview.getByRole("button", { name: "Mirror Main" }));
    confirmMirrorRelation(store, "out_lobby", "projector");
    expect(auxPreview).toHaveAttribute("data-info-name", "Source slide");
    expect(screen.getByTestId("mirror-source-preview-out_lobby")).toHaveAttribute("hidden");
    expect(screen.getByTestId("staged-preview-out_lobby")).not.toHaveAttribute("hidden");
    expect(screen.getByTestId("staged-Staged for Lobby")).toBe(stagedPreviewNode);
    expect(stagedPreview).toHaveAttribute("data-info-name", "Lobby slide");
    expect(stagedPreview).toHaveAttribute("data-video-position", "7");
    await user.click(preview.getByRole("button", { name: "Collapse mirror display preview" }));
    expect(screen.getByTestId("mirror-secondary-preview-out_lobby")).toHaveAttribute("hidden");
    await user.click(preview.getByRole("button", { name: "Expand mirror display preview" }));
    expect(screen.getByTestId("staged-Staged for Lobby")).toBe(stagedPreviewNode);
    expect(stagedPreview).toHaveAttribute("data-video-position", "7");
    act(() => store.dispatch(updatePresentation({
      type: "song", name: "Source update", slide: { type: "Verse", name: "Source update", id: "source-update", boxes: [] },
      videoPlayback: { ...sourceCue, positionSeconds: 32, generation: 2 }, outputIds: ["projector"],
    })));
    expect(auxPreview).toHaveAttribute("data-info-name", "Source update");
    expect(stagedPreview).toHaveAttribute("data-info-name", "Lobby slide");
    expect(stagedPreview).toHaveAttribute("data-video-position", "7");
    await user.click(preview.getByRole("button", { name: "Stop mirroring" }));
    confirmMirrorRelation(store, "out_lobby", "");
    expect(auxPreview).toHaveAttribute("data-info-name", "Lobby slide");
    expect(screen.getByTestId("mirror-source-preview-out_lobby")).not.toHaveAttribute("hidden");
    expect(screen.getByTestId("staged-preview-out_lobby")).toHaveAttribute("hidden");
    expect(screen.getByTestId("staged-Staged for Lobby")).toBe(stagedPreviewNode);
    expect(screen.queryByTestId("preview-Projector")).not.toBeInTheDocument();
  });

  it("keeps an active mirror and Stop control visible when its source is disabled", async () => {
    const user = userEvent.setup();
    const store = createAuxStore();
    renderAuxHandler(store);
    const preview = within(screen.getByTestId("preview-Lobby"));
    await openMirrorControls(user, "out_lobby");
    await user.click(preview.getByRole("button", { name: "Mirror Main" }));
    confirmMirrorRelation(store, "out_lobby", "projector");
    act(() => store.dispatch(setDisplayOutputsFromRemote({
      ...REGISTRY,
      projector: { ...REGISTRY.projector, enabled: false },
    })));
    expect(preview.getByText("The source is unavailable. Stop mirroring to return to staged content.")).toBeInTheDocument();
    await user.click(preview.getByRole("button", { name: "Stop mirroring" }));
    confirmMirrorRelation(store, "out_lobby", "");
    expect(store.getState().presentation.outputs.out_lobby.followingOutputId).toBe("");
  });

  it("offers explicitly configured cross-type sources in the expanded secondary preview", async () => {
    const user = userEvent.setup();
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
    await openMirrorControls(user, "projector");
    expect(preview.getByRole("button", { name: "Mirror Stage" })).toBeInTheDocument();
    await user.click(preview.getByRole("button", { name: "Expand mirror display preview" }));
    expect(within(preview.getByTestId("mirror-source-preview-projector")).getByTestId("preview-Mirror source: Stage")).toBeInTheDocument();
    expect(preview.queryByText("Inspect Stage in its display preview.")).not.toBeInTheDocument();
    expect(preview.queryByRole("combobox")).not.toBeInTheDocument();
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
    await openMirrorControls(user, "out_lobby");
    await user.click(within(card).getByRole("button", { name: "Expand mirror display preview" }));
    await user.click(within(card).getByRole("button", { name: "Mirror Stage" }));
    confirmMirrorRelation(store, "out_lobby", "monitor");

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

  it("does not expose contextual mutation controls in read-only previews", () => {
    render(
      <Provider store={createStore()}>
        <TransmitHandler readOnly />
      </Provider>,
    );

    expect(screen.queryByRole("button", { name: "Mirroring" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Discussion Board" })).not.toBeInTheDocument();
  });
});
