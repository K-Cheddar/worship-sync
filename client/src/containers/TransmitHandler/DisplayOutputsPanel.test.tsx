import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { combineReducers, configureStore } from "@reduxjs/toolkit";
import DisplayOutputsPanel from "./DisplayOutputsPanel";
import { presentationSlice } from "../../store/presentationSlice";
import { controllerProfilesSlice, setControllerProfilesForChurch } from "../../store/controllerProfilesSlice";
import { displayMirrorSettingsSlice, setDisplayMirrorSettingsForChurch } from "../../store/displayMirrorSettingsSlice";
import { toggleControllerOutput, type ControllerProfile } from "../../utils/controllerProfiles";
import type { DisplayOutput } from "../../utils/displayOutputs";
import { ActiveControllerProvider } from "../../context/activeController";
import { GlobalInfoContext } from "../../context/globalInfo";
import { setControllerProfileOutputs } from "../../store/controllerProfilesSlice";
import {
  displayOutputsSlice,
  setDisplayOutputsForChurch,
} from "../../store/displayOutputsSlice";

const writeDisplayOutputs = jest.fn().mockResolvedValue(true);
const writeExplicitMirrorSetting = jest.fn().mockResolvedValue(true);
const cleanMirrorReferences = jest.fn().mockResolvedValue(true);
const writeAssignment = jest.fn();
const writeMirrorSource = jest.fn();
const writePreferredMirror = jest.fn();
const showToast = jest.fn();

jest.mock("../../utils/displayOutputsWriter", () => ({
  writeDisplayOutputs: (...args: unknown[]) => writeDisplayOutputs(...args),
}));

jest.mock("../../utils/displayMirrorSettingsWriter", () => ({
  createExplicitEmptyMirrorSetting: () => ({ configured: true, sourceIds: [], preferredSourceId: "" }),
  writeExplicitEmptyDisplayMirrorSetting: (...args: unknown[]) => writeExplicitMirrorSetting(...args),
  removeDisplayMirrorOutputReferences: (...args: unknown[]) => cleanMirrorReferences(...args),
  writeDisplayMirrorSource: (...args: unknown[]) => writeMirrorSource(...args),
  writePreferredMirrorSource: (...args: unknown[]) => writePreferredMirror(...args),
}));

jest.mock("../../utils/controllerProfilesWriter", () => ({
  writeControllerOutputAssignment: (...args: unknown[]) => writeAssignment(...args),
}));

jest.mock("../../store/store", () => ({
  clearRemoteOutputState: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("../../context/toastContext", () => ({
  useToast: () => ({ showToast }),
}));

jest.mock("../../context/globalInfo", () => ({
  GlobalInfoContext: require("react").createContext({ firebaseDb: {}, churchId: "church", access: "full", churchBranding: { colors: [] } }),
}));

const REGISTRY = {
  projector: { id: "projector", type: "projector", name: "Main", order: 0 },
  monitor: { id: "monitor", type: "monitor", name: "Stage", order: 1 },
  stream: { id: "stream", type: "stream", name: "Stream", order: 2 },
  credits: { id: "credits", type: "credits", name: "Credits", order: 3 },
};

const createStore = () => {
  const combined = combineReducers({
    presentation: presentationSlice.reducer,
    displayOutputs: displayOutputsSlice.reducer,
    controllerProfiles: controllerProfilesSlice.reducer,
    displayMirrorSettings: displayMirrorSettingsSlice.reducer,
  });
  const reducer = (state: ReturnType<typeof combined> | undefined, action: { type: string }) => {
    const next = combined(state, action as never);
    if (!state || state.displayOutputs !== next.displayOutputs) {
      const outputSlots = next.displayOutputs.list
        .filter((output) => output.type === "projector" || output.type === "monitor" || output.type === "stream")
        .map((output) => ({ id: output.id, type: output.type as "projector" | "monitor" | "stream" }));
      return { ...next, presentation: presentationSlice.reducer(next.presentation, { type: "presentation/syncOutputSlots", payload: outputSlots }) };
    }
    return next;
  };
  const store = configureStore({ reducer });
  store.dispatch(setDisplayOutputsForChurch({ churchId: "church", data: REGISTRY }));
  store.dispatch(setControllerProfilesForChurch({ churchId: "church", data: [
    { id: "presentation", type: "presentation", name: "Presentation", order: 0, enabled: true, outputIds: ["projector", "monitor", "stream"], outputsConfigured: true, defaultSendOutputIds: [], outlineScope: "presentation" },
    { id: "overlay", type: "overlay", name: "Overlay", order: 1, enabled: true, outputIds: ["stream"], outputsConfigured: true, defaultSendOutputIds: [], outlineScope: "overlay" },
    { id: "ctrl_visual", type: "aux-presentation", name: "Visual Technician", order: 2, enabled: true, outputIds: [], outputsConfigured: true, defaultSendOutputIds: [], outlineScope: "ctrl_visual" },
  ] }));
  store.dispatch(setDisplayMirrorSettingsForChurch({ churchId: "church", data: null }));
  return store;
};

const renderPanel = (store: ReturnType<typeof createStore>, activeControllerId?: string, access: "full" | "music" | "view" = "full") =>
  render(
    <GlobalInfoContext.Provider value={{ firebaseDb: {}, churchId: "church", access } as never}>
      <Provider store={store}>
        {activeControllerId ? (
          <ActiveControllerProvider profileId={activeControllerId}>
            <DisplayOutputsPanel />
          </ActiveControllerProvider>
        ) : <DisplayOutputsPanel />}
      </Provider>
    </GlobalInfoContext.Provider>,
  );

beforeEach(() => {
  writeDisplayOutputs.mockClear().mockResolvedValue(true);
  writeExplicitMirrorSetting.mockClear().mockResolvedValue(true);
  cleanMirrorReferences.mockClear().mockResolvedValue(true);
  writeAssignment.mockReset();
  writeAssignment.mockImplementation(async (
    _db: unknown,
    _churchId: unknown,
    profile: ControllerProfile,
    outputId: string,
    assigned: boolean,
    outputs: DisplayOutput[],
  ) => ({
    ...profile,
    outputIds: toggleControllerOutput(profile, outputs, outputId, assigned),
    outputsConfigured: true,
  }));
  writeMirrorSource.mockReset().mockImplementation(async (
    _db: unknown,
    _churchId: unknown,
    _destination: DisplayOutput,
    sourceId: string,
    allowed: boolean,
  ) => ({ configured: true, sourceIds: allowed ? [sourceId] : [], preferredSourceId: "" }));
  writePreferredMirror.mockReset().mockImplementation(async (
    _db: unknown,
    _churchId: unknown,
    _destination: DisplayOutput,
    sourceId: string,
  ) => ({ configured: true, sourceIds: [sourceId], preferredSourceId: sourceId }));
  showToast.mockClear();
});

describe("DisplayOutputsPanel", () => {
  it("lists the push outputs an operator can send content to", () => {
    renderPanel(createStore());
    expect(screen.getByDisplayValue("Main")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Stage")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Stream")).toBeInTheDocument();
  });

  it("keeps display configuration writes unavailable to view-only operators", async () => {
    const user = userEvent.setup();
    const store = createStore();
    renderPanel(store, undefined, "view");

    expect(screen.getByLabelText("Name for Main")).toBeDisabled();
    expect(screen.getByText(/requires full or music access/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(writeDisplayOutputs).not.toHaveBeenCalled();
  });

  it("offers cross-profile Projector and Monitor sources and excludes Stream", () => {
    renderPanel(createStore());

    expect(
      screen.getByRole("switch", { name: "Allow Main to mirror Stage (Monitor)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "Allow Stage to mirror Main (Projector)" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("switch", { name: "Allow Stream to mirror Main (Projector)" }),
    ).not.toBeInTheDocument();
  });

  it("lets the operator pick which screen hosts the discussion board", async () => {
    const user = userEvent.setup();
    const store = createStore();
    renderPanel(store);

    // Main (projector) and Stage (monitor) can both host a board takeover.
    const select = screen.getByRole("combobox", {
      name: /Discussion board display/i,
    });
    expect(select).toHaveTextContent("Stage");

    await user.click(select);
    await user.click(screen.getByRole("option", { name: "Main" }));

    expect(
      store
        .getState()
        .displayOutputs.list.find((output) => output.id === "projector")
        ?.isBoardTakeoverTarget,
    ).toBe(true);
    expect(writeDisplayOutputs).toHaveBeenCalled();
  });

  it("includes supported pull display types in the all-displays view", () => {
    renderPanel(createStore());
    expect(screen.getByDisplayValue("Credits")).toBeInTheDocument();
    expect(screen.getAllByText(/Pull display.*not assigned to a controller/).length).toBeGreaterThan(0);
  });

  it("opens on the active controller's assignments and keeps mirror sources church-wide", () => {
    const store = createStore();
    store.dispatch(setControllerProfileOutputs({ id: "ctrl_visual", outputIds: ["monitor"] }));
    renderPanel(store, "ctrl_visual");

    expect(screen.getByRole("radio", { name: "This controller" })).toBeChecked();
    expect(screen.getByDisplayValue("Stage")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("Main")).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue("Credits")).not.toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Allow Stage to mirror Main (Projector)" })).toBeInTheDocument();
  });

  it("shows the church-wide registry after selecting All displays", async () => {
    const user = userEvent.setup();
    const store = createStore();
    store.dispatch(setControllerProfileOutputs({ id: "ctrl_visual", outputIds: ["monitor"] }));
    renderPanel(store, "ctrl_visual");

    await user.click(screen.getByRole("radio", { name: "All displays" }));
    expect(screen.getByDisplayValue("Main")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Stage")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Credits")).toBeInTheDocument();
  });

  it("shows the screen link an operator opens on the second machine", () => {
    renderPanel(createStore());
    expect(
      screen.getByText("/projector-full?output=projector"),
    ).toBeInTheDocument();
  });

  it("adds a named output and persists the registry", async () => {
    const user = userEvent.setup();
    const store = createStore();
    renderPanel(store);

    await user.type(screen.getByLabelText("New display name"), "Lobby");
    await user.click(screen.getByRole("button", { name: "Add" }));

    const added = store
      .getState()
      .displayOutputs.list.find((output) => output.name === "Lobby");
    expect(added?.type).toBe("projector");
    expect(writeDisplayOutputs).toHaveBeenCalled();
  });

  it("gives the new output a presentation slot so it can go live at once", async () => {
    const user = userEvent.setup();
    const store = createStore();
    renderPanel(store);

    await user.type(screen.getByLabelText("New display name"), "Lobby");
    await user.click(screen.getByRole("button", { name: "Add" }));

    const added = store
      .getState()
      .displayOutputs.list.find((output) => output.name === "Lobby");
    expect(store.getState().presentation.outputs[added!.id]).toBeDefined();
  });

  it("preselects the active controller and persists the initial assignment", async () => {
    const user = userEvent.setup();
    const store = createStore();
    renderPanel(store, "ctrl_visual");
    const assignmentGroup = screen.getByRole("group", { name: "Initial controller assignment" });
    const visualAssignment = within(assignmentGroup).getByRole("switch", { name: /Visual Technician/ });
    expect(visualAssignment).toBeChecked();
    await user.type(screen.getByLabelText("New display name"), "Lobby");
    await user.click(screen.getByRole("button", { name: "Add" }));
    const added = store.getState().displayOutputs.list.find((output) => output.name === "Lobby");
    await waitFor(() => expect(writeAssignment).toHaveBeenCalled());
    expect(added).toBeDefined();
    expect(store.getState().controllerProfiles.list.find((profile) => profile.id === "ctrl_visual")?.outputIds).toContain(added!.id);
  });

  it("assigns and unassigns an existing display from its card", async () => {
    const user = userEvent.setup();
    const store = createStore();
    renderPanel(store);
    const assignment = screen.getByRole("switch", { name: "Visual Technician controls Main" });
    expect(assignment).not.toBeChecked();
    await user.click(assignment);
    await waitFor(() => expect(store.getState().controllerProfiles.list.find((profile) => profile.id === "ctrl_visual")?.outputIds).toContain("projector"));
    await user.click(assignment);
    await waitFor(() => expect(store.getState().controllerProfiles.list.find((profile) => profile.id === "ctrl_visual")?.outputIds).not.toContain("projector"));
  });

  it("assigns an existing display without creating a duplicate", async () => {
    const user = userEvent.setup();
    const store = createStore();
    renderPanel(store, "ctrl_visual");
    await user.click(screen.getByRole("combobox", { name: "Existing display:" }));
    await user.click(screen.getByRole("option", { name: /Main.*Projector/ }));
    await user.click(screen.getByRole("button", { name: "Assign existing" }));

    await waitFor(() => expect(store.getState().controllerProfiles.list.find((profile) => profile.id === "ctrl_visual")?.outputIds).toContain("projector"));
    expect(store.getState().displayOutputs.list.filter((output) => output.id === "projector")).toHaveLength(1);
  });

  it("removes an assignment without deleting the church display", async () => {
    const user = userEvent.setup();
    const store = createStore();
    store.dispatch(setControllerProfileOutputs({ id: "ctrl_visual", outputIds: ["projector"] }));
    renderPanel(store, "ctrl_visual");
    await user.click(screen.getByRole("button", { name: "Remove Main from Visual Technician" }));

    await waitFor(() => expect(store.getState().controllerProfiles.list.find((profile) => profile.id === "ctrl_visual")?.outputIds).not.toContain("projector"));
    expect(store.getState().displayOutputs.list.some((output) => output.id === "projector")).toBe(true);
  });

  it("hides an output from controllers without deleting it", async () => {
    const user = userEvent.setup();
    const store = createStore();
    renderPanel(store);

    // Rows follow registry order: Main, Stage, Stream.
    const streamRow = screen.getAllByRole("listitem")[2];
    await user.click(
      within(streamRow).getByRole("switch", {
        name: /Enabled/,
      }),
    );

    const stream = store
      .getState()
      .displayOutputs.list.find((output) => output.id === "stream");
    expect(stream?.enabled).toBe(false);
    expect(stream).toBeDefined();
  });

  it("offers a drag handle for every display row", () => {
    renderPanel(createStore());

    expect(
      screen.getByRole("button", { name: "Reorder Stage" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Reorder Main" }),
    ).toBeInTheDocument();
  });

  it("offers no delete control for a built-in output", () => {
    renderPanel(createStore());
    expect(
      screen.queryByRole("button", { name: "Remove Main" }),
    ).not.toBeInTheDocument();
  });

  it("requires confirmation before deleting a custom output church-wide", async () => {
    const user = userEvent.setup();
    const store = createStore();
    store.dispatch(
      setDisplayOutputsForChurch({ churchId: "church", data: {
        ...REGISTRY,
        out_lobby: {
          id: "out_lobby",
          type: "projector",
          name: "Lobby",
          order: 4,
        },
      } }),
    );
    renderPanel(store);

    await user.click(
      screen.getByRole("button", { name: "Delete Lobby church-wide" }),
    );

    expect(
      store.getState().displayOutputs.list.some((output) => output.id === "out_lobby"),
    ).toBe(true);
    const dialog = screen.getByRole("dialog", { name: "Delete display church-wide" });
    expect(dialog).toHaveTextContent('"Lobby"');

    await user.click(
      within(dialog).getByRole("button", { name: "Delete display" }),
    );

    await waitFor(() =>
      expect(
        store.getState().displayOutputs.list.some((output) => output.id === "out_lobby"),
      ).toBe(false),
    );
  });

  it("tells the operator what to do when the registry cannot be saved", async () => {
    writeDisplayOutputs.mockResolvedValue(false);
    const user = userEvent.setup();
    renderPanel(createStore());

    await user.type(screen.getByLabelText("New display name"), "Lobby");
    await user.click(screen.getByRole("button", { name: "Add" }));

    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        expect.stringContaining("try again"),
        "error",
      ),
    );
  });

  it("hides a band control when the thing it configures is switched off", async () => {
    const user = userEvent.setup();
    renderPanel(createStore());

    // Clock defaults on, so its size control is offered.
    expect(screen.getByLabelText("Clock size for Stage")).toBeInTheDocument();

    const stageRow = screen.getAllByRole("listitem")[1];
    await user.click(within(stageRow).getByRole("switch", { name: /Clock/ }));

    // Turning Clock off must take its size control with it, or the panel offers
    // a control that cannot do anything.
    expect(screen.queryByLabelText("Clock size for Stage")).toBeNull();
  });

  it("configures stream video sound and its default level", async () => {
    const user = userEvent.setup();
    renderPanel(createStore());
    const streamRow = screen.getAllByRole("listitem")[2];

    await user.click(
      within(streamRow).getByRole("switch", { name: /Video sound/ }),
    );

    expect(
      within(streamRow).getByLabelText("Video volume for Stream"),
    ).toHaveValue(100);
  });

  it("serializes an in-flight settings save before removing its display", async () => {
    jest.useFakeTimers();
    const store = createStore();
    store.dispatch(
      setDisplayOutputsForChurch({ churchId: "church", data: {
        ...REGISTRY,
        out_lobby: {
          id: "out_lobby",
          type: "projector",
          name: "Lobby",
          order: 4,
          settings: { showClock: true },
        },
      } }),
    );
    let finishFirstWrite: ((saved: boolean) => void) | undefined;
    writeDisplayOutputs.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finishFirstWrite = resolve;
        }),
    );
    renderPanel(store);
    const lobbyRow = screen.getAllByRole("listitem")[4];

    fireEvent.change(within(lobbyRow).getByLabelText("Clock size for Lobby"), {
      target: { value: "80" },
    });
    await act(async () => jest.advanceTimersByTime(500));
    expect(writeDisplayOutputs).toHaveBeenCalledTimes(1);

    fireEvent.click(
      within(lobbyRow).getByRole("button", { name: "Delete Lobby church-wide" }),
    );
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Delete display church-wide" })).getByRole(
        "button",
        { name: "Delete display" },
      ),
    );
    expect(writeDisplayOutputs).toHaveBeenCalledTimes(1);

    await act(async () => finishFirstWrite?.(true));
    jest.useRealTimers();
    await waitFor(() => expect(writeDisplayOutputs).toHaveBeenCalledTimes(2));
    const removalOutputs = writeDisplayOutputs.mock.calls[1][2];
    expect(removalOutputs).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "out_lobby" })]),
    );
  });
});

describe("before the church's registry has loaded", () => {
  const unhydratedStore = () =>
    configureStore({
      reducer: {
        presentation: presentationSlice.reducer,
        displayOutputs: displayOutputsSlice.reducer,
        controllerProfiles: controllerProfilesSlice.reducer,
        displayMirrorSettings: displayMirrorSettingsSlice.reducer,
      },
    });

  it("does not persist edits made against the shipped defaults", async () => {
    const user = userEvent.setup();
    renderPanel(unhydratedStore());

    // Rows show built-in defaults, not this church's displays. Writing them
    // would overwrite real names, order, and enabled state.
    const rows = screen.getAllByRole("listitem");
    await user.click(within(rows[0]).getAllByRole("switch")[0]);

    expect(writeDisplayOutputs).not.toHaveBeenCalled();
  });

  it("tells the operator the panel is still loading", () => {
    renderPanel(unhydratedStore());
    expect(screen.getByText(/Loading this church/)).toBeInTheDocument();
  });

  it("enables editing once the registry lands", () => {
    const store = unhydratedStore();
    const { rerender } = render(
      <Provider store={store}>
        <DisplayOutputsPanel />
      </Provider>,
    );

    store.dispatch(setDisplayOutputsForChurch({ churchId: "church", data: REGISTRY }));
    rerender(
      <Provider store={store}>
        <DisplayOutputsPanel />
      </Provider>,
    );

    expect(screen.queryByText(/Loading this church/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Name for Main")).toBeEnabled();
  });
});

describe("the screen link an operator copies", () => {
  const writeText = jest.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    writeText.mockClear();
  });

  it("copies a hash route, which is the only form the router reads", async () => {
    const user = userEvent.setup();
    // Installed after setup: user-event puts its own clipboard stub in place.
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    renderPanel(createStore());

    await user.click(
      screen.getByRole("button", { name: "Copy screen link for Main" }),
    );

    // Without the `#` the app lands on its default route and never sees
    // `?output=`, so the screen resolves some other display.
    const [copied] = writeText.mock.calls[0];
    expect(copied).toContain("#/projector-full?output=projector");
  });
});
