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
import { MemoryRouter } from "react-router-dom";
import { combineReducers, configureStore } from "@reduxjs/toolkit";
import DisplayOutputsPanel from "./DisplayOutputsPanel";
import { presentationSlice } from "../../store/presentationSlice";
import { controllerProfilesSlice, setControllerProfileDefaultSend, setControllerProfilesForChurch } from "../../store/controllerProfilesSlice";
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
const writeMirrorSelection = jest.fn();
const mockClearRemoteOutputState = jest.fn().mockResolvedValue(true);
const showToast = jest.fn();

jest.mock("../../utils/displayOutputsWriter", () => ({
  writeDisplayOutputs: (...args: unknown[]) => writeDisplayOutputs(...args),
}));

jest.mock("../../utils/displayMirrorSettingsWriter", () => ({
  createExplicitEmptyMirrorSetting: () => ({ configured: true, sourceIds: [], preferredSourceId: "" }),
  writeExplicitEmptyDisplayMirrorSetting: (...args: unknown[]) => writeExplicitMirrorSetting(...args),
  removeDisplayMirrorOutputReferences: (...args: unknown[]) => cleanMirrorReferences(...args),
  writeDisplayMirrorSelection: (...args: unknown[]) => writeMirrorSelection(...args),
}));

jest.mock("../../utils/controllerProfilesWriter", () => ({
  writeControllerOutputAssignment: (...args: unknown[]) => writeAssignment(...args),
}));

jest.mock("../../store/store", () => ({
  clearRemoteOutputState: (...args: unknown[]) => mockClearRemoteOutputState(...args),
}));

jest.mock("../../context/toastContext", () => ({
  useToast: () => ({ showToast }),
}));

jest.mock("../../context/globalInfo", () => ({
  GlobalInfoContext: require("react").createContext({ firebaseDb: {}, churchId: "church", access: "full", sharedDataReady: true, churchBranding: { colors: [] } }),
}));

const REGISTRY = {
  projector: { id: "projector", type: "projector", name: "Main", order: 0 },
  monitor: { id: "monitor", type: "monitor", name: "Stage", order: 1 },
  stream: { id: "stream", type: "stream", name: "Stream", order: 2 },
  credits: { id: "credits", type: "credits", name: "Credits", order: 3 },
  out_unassigned: { id: "out_unassigned", type: "projector", name: "Unassigned", order: 4 },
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

const renderPanel = (store: ReturnType<typeof createStore>, activeControllerId: string | null = "presentation", access: "full" | "music" | "view" = "full", scope: "controller" | "registry" = "controller") =>
  render(
    <GlobalInfoContext.Provider value={{ firebaseDb: {}, churchId: "church", access, userId: "user", sharedDataReady: true } as never}>
      <MemoryRouter>
        <Provider store={store}>
          {activeControllerId ? (
            <ActiveControllerProvider profileId={activeControllerId}>
              <DisplayOutputsPanel scope={scope} />
            </ActiveControllerProvider>
          ) : <DisplayOutputsPanel scope={scope} />}
        </Provider>
      </MemoryRouter>
    </GlobalInfoContext.Provider>,
  );

const openCreateDisplay = async (
  user: ReturnType<typeof userEvent.setup>,
  scope: "controller" | "registry" = "controller",
) => {
  await user.click(screen.getByRole("button", { name: "Add display" }));
  if (scope === "controller") {
    await user.click(screen.getByRole("button", { name: "Create new" }));
  }
};

const openExistingDisplay = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "Add display" }));
  await user.click(screen.getByRole("button", { name: "Use existing" }));
};

beforeEach(() => {
  writeDisplayOutputs.mockClear().mockResolvedValue(true);
  writeExplicitMirrorSetting.mockClear().mockResolvedValue(true);
  cleanMirrorReferences.mockClear().mockResolvedValue(true);
  mockClearRemoteOutputState.mockClear().mockResolvedValue(true);
  writeAssignment.mockReset();
  writeAssignment.mockImplementation(async (
    _db: unknown,
    _churchId: unknown,
    profile: ControllerProfile,
    outputId: string,
    assigned: boolean,
    outputs: DisplayOutput[],
  ) => {
    const outputStillExists = outputs.some((output) => output.id === outputId);
    const outputIds = outputStillExists
      ? toggleControllerOutput(profile, outputs, outputId, assigned)
      : profile.outputIds.filter((id) => id !== outputId);
    return {
      ...profile,
      outputIds,
      outputsConfigured: !outputStillExists || profile.outputsConfigured || assigned,
      defaultSendOutputIds: profile.defaultSendOutputIds.filter((id) =>
        outputIds.includes(id),
      ),
    };
  });
  writeMirrorSelection.mockReset().mockImplementation(async (
    _db: unknown,
    _churchId: unknown,
    _destination: DisplayOutput,
    sourceId: string,
    _outputs: DisplayOutput[],
  ) => ({ configured: true, sourceIds: sourceId ? [sourceId] : [], preferredSourceId: sourceId }));
  showToast.mockClear();
});

afterEach(() => {
  delete window.electronAPI;
});

describe("DisplayOutputsPanel", () => {
  it("lists the push outputs an operator can send content to", () => {
    renderPanel(createStore());
    expect(screen.getByDisplayValue("Main")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Stage")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Stream")).toBeInTheDocument();
    expect(
      screen.queryByText(
        "Keep this display above other windows and the system taskbar while fullscreen.",
      ),
    ).not.toBeInTheDocument();
  });

  it("shows the local always-on-top policy only in Electron and applies changes immediately", async () => {
    const user = userEvent.setup();
    const setWindowAlwaysOnTop = jest.fn().mockResolvedValue(true);
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        getDisplays: jest.fn().mockResolvedValue([
          {
            id: 1,
            bounds: { x: 0, y: 0, width: 1920, height: 1080 },
            workArea: { x: 0, y: 0, width: 1920, height: 1040 },
            scaleFactor: 1,
            rotation: 0,
            internal: true,
          },
        ]),
        getWindowStates: jest.fn().mockResolvedValue({
          displays: {
            projector: { isOpen: false, alwaysOnTopPreference: false },
            monitor: { isOpen: false, alwaysOnTopPreference: true },
            stream: { isOpen: false, alwaysOnTopPreference: false },
          },
        }),
        onWindowStateChanged: jest.fn(() => () => undefined),
        onDisplaysChanged: jest.fn(() => () => undefined),
        setWindowAlwaysOnTop,
      },
    });

    renderPanel(createStore());
    const toggles = await screen.findAllByRole("switch", {
      name: "Always on top:",
    });
    expect(toggles).toHaveLength(3);
    expect(toggles[0]).toHaveAttribute("aria-checked", "false");
    expect(toggles[1]).toHaveAttribute("aria-checked", "true");
    expect(toggles[2]).toHaveAttribute("aria-checked", "false");

    await user.click(toggles[2]);
    await waitFor(() =>
      expect(setWindowAlwaysOnTop).toHaveBeenCalledWith("stream", true),
    );
    expect(
      screen.getAllByText(
        "Keep this display above other windows and the system taskbar while fullscreen.",
      ),
    ).toHaveLength(3);
  });

  it("keeps display configuration writes unavailable to view-only operators", () => {
    const store = createStore();
    renderPanel(store, undefined, "view");

    expect(screen.getByLabelText("Name for Main")).toBeDisabled();
    expect(screen.getByText(/requires full or music access/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add display" })).toBeDisabled();
    expect(writeDisplayOutputs).not.toHaveBeenCalled();
  });

  it("offers one compatible mirror source at a time, including other render profiles", async () => {
    const user = userEvent.setup();
    renderPanel(createStore());
    const sourceSelect = screen.getAllByRole("combobox", { name: "Mirror source:" })[0];
    await user.click(sourceSelect);
    expect(screen.getByRole("option", { name: "Stage" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Stream" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "Stage" }));
    expect(writeMirrorSelection).toHaveBeenCalledWith(
      expect.anything(),
      "church",
      expect.objectContaining({ id: "projector" }),
      "monitor",
      expect.any(Array),
    );
    expect(screen.getAllByRole("combobox", { name: "Mirror source:" })[0]).toHaveTextContent("Stage");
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

  it("keeps pull and unassigned display management in the separate registry view", () => {
    renderPanel(createStore(), "presentation", "full", "registry");
    expect(screen.getByDisplayValue("Credits")).toBeInTheDocument();
    expect(screen.getAllByText(/Pull display.*not assigned to a controller/).length).toBeGreaterThan(0);
  });

  it("shows only the active controller's assigned displays while retaining church-wide source choices", async () => {
    const user = userEvent.setup();
    const store = createStore();
    store.dispatch(setControllerProfileOutputs({ id: "ctrl_visual", outputIds: ["monitor"] }));
    renderPanel(store, "ctrl_visual");

    expect(screen.getByDisplayValue("Stage")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("Main")).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue("Credits")).not.toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: /controller|all displays/i })).not.toBeInTheDocument();
    const sourceSelect = screen.getByRole("combobox", { name: "Mirror source:" });
    await user.click(sourceSelect);
    expect(screen.getByRole("option", { name: "Main" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Display configuration actions" }));
    expect(screen.getByRole("menuitem", { name: "Manage church display registry" })).toHaveAttribute("href", "/controller/display-registry");
  });

  it("keeps screen links available without showing raw URLs", () => {
    renderPanel(createStore());
    expect(screen.getByRole("button", { name: "Copy screen link for Main" })).toBeInTheDocument();
    expect(screen.queryByText("/projector-full?output=projector")).not.toBeInTheDocument();
  });

  it("adds a named output and persists the registry", async () => {
    const user = userEvent.setup();
    const store = createStore();
    renderPanel(store);

    await openCreateDisplay(user);
    await user.type(screen.getByLabelText("New display name"), "Lobby");
    await user.click(screen.getByRole("button", { name: "Create display" }));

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

    await openCreateDisplay(user);
    await user.type(screen.getByLabelText("New display name"), "Lobby");
    await user.click(screen.getByRole("button", { name: "Create display" }));

    const added = store
      .getState()
      .displayOutputs.list.find((output) => output.name === "Lobby");
    expect(store.getState().presentation.outputs[added!.id]).toBeDefined();
  });

  it("automatically assigns a new display to the active controller", async () => {
    const user = userEvent.setup();
    const store = createStore();
    renderPanel(store, "ctrl_visual");
    expect(screen.queryByRole("group", { name: "Initial controller assignment" })).not.toBeInTheDocument();
    await openCreateDisplay(user);
    await user.type(screen.getByLabelText("New display name"), "Lobby");
    await user.click(screen.getByRole("button", { name: "Create display" }));
    const added = store.getState().displayOutputs.list.find((output) => output.name === "Lobby");
    await waitFor(() => expect(writeAssignment).toHaveBeenCalled());
    expect(added).toBeDefined();
    expect(store.getState().controllerProfiles.list.find((profile) => profile.id === "ctrl_visual")?.outputIds).toContain(added!.id);
  });

  it("keeps a display created in the church registry unassigned", async () => {
    const user = userEvent.setup();
    const store = createStore();
    renderPanel(store, "presentation", "full", "registry");

    await openCreateDisplay(user, "registry");
    await user.type(screen.getByLabelText("New display name"), "Registry Lobby");
    await user.click(screen.getByRole("button", { name: "Create display" }));

    const added = store.getState().displayOutputs.list.find((output) => output.name === "Registry Lobby");
    await waitFor(() => expect(writeDisplayOutputs).toHaveBeenCalled());
    expect(added).toBeDefined();
    expect(writeAssignment).not.toHaveBeenCalled();
    expect(store.getState().controllerProfiles.list.every((profile) => !profile.outputIds.includes(added!.id))).toBe(true);
  });

  it("assigns an existing display without creating a duplicate", async () => {
    const user = userEvent.setup();
    const store = createStore();
    renderPanel(store, "ctrl_visual");
    await openExistingDisplay(user);
    await user.click(screen.getByRole("combobox", { name: "Existing display:" }));
    await user.click(screen.getByRole("option", { name: /Main.*Projector/ }));
    await user.click(screen.getByRole("button", { name: "Use existing" }));

    await waitFor(() => expect(store.getState().controllerProfiles.list.find((profile) => profile.id === "ctrl_visual")?.outputIds).toContain("projector"));
    expect(store.getState().displayOutputs.list.filter((output) => output.id === "projector")).toHaveLength(1);
  });

  it("keeps an unassigned registry display discoverable through Use existing", async () => {
    const user = userEvent.setup();
    const store = createStore();
    renderPanel(store, "ctrl_visual");
    await openExistingDisplay(user);
    const select = screen.getByRole("combobox", { name: "Existing display:" });
    await user.click(select);
    expect(screen.getByRole("option", { name: /Unassigned.*Projector/ })).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: /Unassigned.*Projector/ }));
    await user.click(screen.getByRole("button", { name: "Use existing" }));
    await waitFor(() => expect(store.getState().controllerProfiles.list.find((profile) => profile.id === "ctrl_visual")?.outputIds).toContain("out_unassigned"));
  });

  it("warns before sharing an existing display, then assigns it to this controller", async () => {
    const user = userEvent.setup();
    const store = createStore();
    store.dispatch(setControllerProfileOutputs({ id: "presentation", outputIds: ["projector"] }));
    renderPanel(store, "ctrl_visual");

    await openExistingDisplay(user);
    const select = screen.getByRole("combobox", { name: "Existing display:" });
    await user.click(select);
    await user.click(screen.getByRole("option", { name: /Main.*Projector/ }));
    expect(screen.getByText("This display is shared. Both controllers can send to it; the last send wins.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Use existing" }));

    await waitFor(() => expect(store.getState().controllerProfiles.list.find((profile) => profile.id === "ctrl_visual")?.outputIds).toContain("projector"));
  });

  it("keeps a created display available to assign after an assignment save fails", async () => {
    const user = userEvent.setup();
    const store = createStore();
    writeAssignment.mockImplementationOnce(async () => null);
    renderPanel(store, "ctrl_visual");

    await openCreateDisplay(user);
    await user.type(screen.getByLabelText("New display name"), "Lobby");
    await user.click(screen.getByRole("button", { name: "Create display" }));

    const added = store.getState().displayOutputs.list.find((output) => output.name === "Lobby");
    expect(added).toBeDefined();
    expect(screen.getByRole("dialog", { name: "Add display" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Existing display:" })).toHaveTextContent("Lobby");
    await user.click(screen.getByRole("button", { name: "Use existing" }));

    await waitFor(() => expect(store.getState().controllerProfiles.list.find((profile) => profile.id === "ctrl_visual")?.outputIds).toContain(added!.id));
    expect(store.getState().displayOutputs.list.filter((output) => output.id === added!.id)).toHaveLength(1);
  });

  it("removes an assignment without deleting the church display", async () => {
    const user = userEvent.setup();
    const store = createStore();
    store.dispatch(setControllerProfileOutputs({ id: "ctrl_visual", outputIds: ["projector"] }));
    renderPanel(store, "ctrl_visual");
    await user.click(screen.getByRole("button", { name: "More options for Main" }));
    await user.click(screen.getByRole("menuitem", { name: "Remove from this controller" }));

    await waitFor(() => expect(store.getState().controllerProfiles.list.find((profile) => profile.id === "ctrl_visual")?.outputIds).not.toContain("projector"));
    expect(store.getState().displayOutputs.list.some((output) => output.id === "projector")).toBe(true);
  });

  it("does not let a late assignment acknowledgement replace a newer profile snapshot", async () => {
    let resolveAssignment!: (profile: ControllerProfile) => void;
    const acknowledgement = new Promise<ControllerProfile>((resolve) => { resolveAssignment = resolve; });
    writeAssignment.mockReturnValueOnce(acknowledgement);
    const store = createStore();
    store.dispatch(setControllerProfileOutputs({ id: "ctrl_visual", outputIds: ["projector", "monitor"] }));
    const profileBefore = store.getState().controllerProfiles.list.find((entry) => entry.id === "ctrl_visual")!;
    store.dispatch({ type: "controllerProfiles/setControllerProfileDefaultSends", payload: { id: "ctrl_visual", outputIds: ["projector"] } });
    const user = userEvent.setup();
    renderPanel(store, "ctrl_visual");

    await user.click(screen.getByRole("button", { name: "More options for Main" }));
    await user.click(screen.getByRole("menuitem", { name: "Remove from this controller" }));
    await waitFor(() => expect(writeAssignment).toHaveBeenCalledTimes(1));

    act(() => store.dispatch(setControllerProfilesForChurch({
      churchId: "church",
      data: store.getState().controllerProfiles.list.map((profile) => profile.id === "ctrl_visual"
        ? { ...profile, outputIds: ["monitor"], defaultSendOutputIds: ["monitor"] }
        : profile),
    })));
    await waitFor(() => expect(screen.queryByRole("button", { name: "More options for Main" })).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "More options for Stage" })).toBeInTheDocument();
    await act(async () => {
      resolveAssignment({ ...profileBefore, outputIds: ["monitor"], defaultSendOutputIds: [] });
      await acknowledgement;
    });

    await waitFor(() => expect(store.getState().controllerProfiles.remoteRevision).toBeGreaterThan(1));
    await waitFor(() => expect(store.getState().controllerProfiles.list.find((profile) => profile.id === "ctrl_visual"))
      .toMatchObject({ outputIds: ["monitor"], defaultSendOutputIds: ["monitor"] }));
  });

  it("preserves a newer default-send choice when an assignment acknowledgement arrives", async () => {
    let resolveAssignment!: (profile: ControllerProfile) => void;
    const acknowledgement = new Promise<ControllerProfile>((resolve) => { resolveAssignment = resolve; });
    writeAssignment.mockReturnValueOnce(acknowledgement);
    const store = createStore();
    store.dispatch(setControllerProfileOutputs({ id: "ctrl_visual", outputIds: ["projector", "monitor"] }));
    const profileBefore = store.getState().controllerProfiles.list.find((entry) => entry.id === "ctrl_visual")!;
    const user = userEvent.setup();
    renderPanel(store, "ctrl_visual");

    await user.click(screen.getByRole("button", { name: "More options for Main" }));
    await user.click(screen.getByRole("menuitem", { name: "Remove from this controller" }));
    await waitFor(() => expect(writeAssignment).toHaveBeenCalledTimes(1));
    act(() => store.dispatch(setControllerProfileDefaultSend({ id: "ctrl_visual", outputId: "monitor", enabled: true })));
    await act(async () => {
      resolveAssignment({ ...profileBefore, outputIds: ["monitor"], defaultSendOutputIds: [] });
      await acknowledgement;
    });

    await waitFor(() => expect(store.getState().controllerProfiles.list.find((profile) => profile.id === "ctrl_visual"))
      .toMatchObject({ outputIds: ["monitor"], defaultSendOutputIds: ["monitor"] }));
  });

  it("shows other controllers using a shared display as read-only context", () => {
    const store = createStore();
    store.dispatch(setControllerProfileOutputs({ id: "ctrl_visual", outputIds: ["projector"] }));
    renderPanel(store, "presentation");
    expect(screen.getByText("Also used by Visual Technician. Display settings are shared.")).toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: /controls Main/i })).not.toBeInTheDocument();
  });

  it("warns before deleting a church-wide display shared with another controller", async () => {
    const user = userEvent.setup();
    const store = createStore();
    store.dispatch(setControllerProfileOutputs({ id: "presentation", outputIds: ["projector", "monitor", "stream", "out_unassigned"] }));
    store.dispatch(setControllerProfileOutputs({ id: "ctrl_visual", outputIds: ["out_unassigned"] }));
    renderPanel(store, "presentation");

    await user.click(screen.getByRole("button", { name: "More options for Unassigned" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete church-wide" }));
    const dialog = screen.getByRole("dialog", { name: "Delete display church-wide" });
    expect(dialog).toHaveTextContent("This display is also assigned to Visual Technician");
    expect(store.getState().displayOutputs.list.some((output) => output.id === "out_unassigned")).toBe(true);
    await user.click(within(dialog).getByRole("button", { name: "Delete display" }));
    await waitFor(() => expect(store.getState().displayOutputs.list.some((output) => output.id === "out_unassigned")).toBe(false));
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

  it("keeps registry reordering available in the church registry manager", () => {
    renderPanel(createStore(), "presentation", "full", "registry");

    expect(
      screen.getByRole("button", { name: "Reorder Stage" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Reorder Main" }),
    ).toBeInTheDocument();
  });

  it("keeps built-in outputs out of the church-wide delete menu", async () => {
    const user = userEvent.setup();
    renderPanel(createStore());
    await user.click(screen.getByRole("button", { name: "More options for Main" }));
    expect(screen.queryByRole("menuitem", { name: "Delete church-wide" })).not.toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Remove from this controller" })).toBeInTheDocument();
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
    renderPanel(store, "presentation", "full", "registry");

    await user.click(screen.getByRole("button", { name: "More options for Lobby" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete church-wide" }));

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

  it("cleans shared, disabled, and default-send assignments when a display is deleted", async () => {
    const user = userEvent.setup();
    const store = createStore();
    store.dispatch(setControllerProfileOutputs({
      id: "presentation",
      outputIds: ["projector", "monitor", "stream", "out_unassigned"],
    }));
    store.dispatch(setControllerProfileOutputs({
      id: "ctrl_visual",
      outputIds: ["out_unassigned"],
    }));
    store.dispatch(setControllerProfilesForChurch({
      churchId: "church",
      data: [
        ...store.getState().controllerProfiles.list.map((profile) =>
          profile.id === "ctrl_visual"
            ? { ...profile, defaultSendOutputIds: ["out_unassigned"] }
            : profile,
        ),
        {
          id: "ctrl_disabled",
          type: "aux-presentation",
          name: "Disabled Controller",
          order: 4,
          enabled: false,
          outputIds: ["out_unassigned", "monitor"],
          outputsConfigured: true,
          defaultSendOutputIds: ["out_unassigned", "monitor"],
          outlineScope: "ctrl_disabled",
        },
      ],
    }));
    renderPanel(store, null, "full", "registry");

    await user.click(screen.getByRole("button", { name: "More options for Unassigned" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete church-wide" }));
    await user.click(
      within(screen.getByRole("dialog", { name: "Delete display church-wide" }))
        .getByRole("button", { name: "Delete display" }),
    );

    await waitFor(() => expect(store.getState().displayOutputs.list.some(
      (output) => output.id === "out_unassigned",
    )).toBe(false));
    const cleanedProfiles = store.getState().controllerProfiles.list;
    expect(cleanedProfiles.find((profile) => profile.id === "presentation")?.outputIds)
      .not.toContain("out_unassigned");
    expect(cleanedProfiles.find((profile) => profile.id === "ctrl_visual"))
      .toMatchObject({ outputIds: [], outputsConfigured: true, defaultSendOutputIds: [] });
    expect(cleanedProfiles.find((profile) => profile.id === "ctrl_disabled"))
      .toMatchObject({
        enabled: false,
        outputIds: ["monitor"],
        outputsConfigured: true,
        defaultSendOutputIds: ["monitor"],
      });
    expect(writeAssignment).toHaveBeenCalledTimes(3);
    expect(writeAssignment.mock.calls.map((call) => call[2].id)).toEqual(
      expect.arrayContaining(["presentation", "ctrl_visual", "ctrl_disabled"]),
    );
  });

  it("keeps the deletion retry available when remote presentation cleanup fails", async () => {
    const user = userEvent.setup();
    const store = createStore();
    mockClearRemoteOutputState
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    renderPanel(store, null, "full", "registry");

    await user.click(screen.getByRole("button", { name: "More options for Unassigned" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete church-wide" }));
    const dialog = screen.getByRole("dialog", { name: "Delete display church-wide" });
    await user.click(within(dialog).getByRole("button", { name: "Delete display" }));

    await waitFor(() => expect(showToast).toHaveBeenCalledWith(
      expect.stringContaining("live presentation state could not be cleared"),
      "error",
    ));
    expect(screen.getByRole("dialog", { name: "Delete display church-wide" })).toBeInTheDocument();
    expect(store.getState().displayOutputs.list.some((output) => output.id === "out_unassigned"))
      .toBe(false);

    await user.click(within(dialog).getByRole("button", { name: "Delete display" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Delete display church-wide" }))
      .not.toBeInTheDocument());
    expect(writeDisplayOutputs).toHaveBeenCalledTimes(2);
    for (const [, , next, previous] of writeDisplayOutputs.mock.calls) {
      expect(next).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ id: "out_unassigned" })]),
      );
      expect(previous).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: "out_unassigned" })]),
      );
    }
    expect(mockClearRemoteOutputState).toHaveBeenCalledTimes(2);
    expect(cleanMirrorReferences).toHaveBeenCalledTimes(2);
  });

  it("retries an unconfirmed registry deletion before clearing live presentation state", async () => {
    const user = userEvent.setup();
    const store = createStore();
    writeDisplayOutputs
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    renderPanel(store, null, "full", "registry");

    await user.click(screen.getByRole("button", { name: "More options for Unassigned" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete church-wide" }));
    const dialog = screen.getByRole("dialog", { name: "Delete display church-wide" });
    await user.click(within(dialog).getByRole("button", { name: "Delete display" }));

    await waitFor(() => expect(showToast).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't remove that display"),
      "error",
    ));
    expect(store.getState().displayOutputs.list.some((output) => output.id === "out_unassigned"))
      .toBe(false);
    expect(mockClearRemoteOutputState).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Delete display" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Delete display church-wide" }))
      .not.toBeInTheDocument());

    expect(writeDisplayOutputs).toHaveBeenCalledTimes(2);
    const [, , retryNext, retryPrevious] = writeDisplayOutputs.mock.calls[1];
    expect(retryNext).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "out_unassigned" })]),
    );
    expect(retryPrevious).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "out_unassigned" })]),
    );
    expect(mockClearRemoteOutputState).toHaveBeenCalledTimes(1);
  });

  it("drops a pending delete confirmation when the active church session changes", async () => {
    const user = userEvent.setup();
    const store = createStore();
    const view = renderPanel(store, null, "full", "registry");

    await user.click(screen.getByRole("button", { name: "More options for Unassigned" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete church-wide" }));
    expect(screen.getByRole("dialog", { name: "Delete display church-wide" })).toBeInTheDocument();

    view.rerender(
      <GlobalInfoContext.Provider value={{
        firebaseDb: {},
        churchId: "church-b",
        access: "full",
        userId: "user-b",
        sharedDataReady: true,
      } as never}>
        <MemoryRouter>
          <Provider store={store}>
            <DisplayOutputsPanel scope="registry" />
          </Provider>
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    await waitFor(() => expect(
      screen.queryByRole("dialog", { name: "Delete display church-wide" }),
    ).not.toBeInTheDocument());
    expect(writeDisplayOutputs).not.toHaveBeenCalled();
    expect(mockClearRemoteOutputState).not.toHaveBeenCalled();
  });

  it("tells the operator what to do when the registry cannot be saved", async () => {
    writeDisplayOutputs.mockResolvedValue(false);
    const user = userEvent.setup();
    renderPanel(createStore());

    await openCreateDisplay(user);
    await user.type(screen.getByLabelText("New display name"), "Lobby");
    await user.click(screen.getByRole("button", { name: "Create display" }));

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
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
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
    renderPanel(store, "presentation", "full", "registry");
    fireEvent.change(screen.getByLabelText("Clock size for Lobby"), {
      target: { value: "80" },
    });
    await act(async () => jest.advanceTimersByTime(500));
    expect(writeDisplayOutputs).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "More options for Lobby" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete church-wide" }));
    await user.click(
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
