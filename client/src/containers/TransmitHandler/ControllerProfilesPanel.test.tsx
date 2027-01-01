import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import ControllerProfilesPanel from "./ControllerProfilesPanel";
import {
  displayOutputsSlice,
  setDisplayOutputsFromRemote,
} from "../../store/displayOutputsSlice";
import {
  controllerProfilesSlice,
  setControllerProfilesFromRemote,
} from "../../store/controllerProfilesSlice";

const writeControllerProfiles = jest.fn().mockResolvedValue(true);
const showToast = jest.fn();

jest.mock("../../utils/controllerProfilesWriter", () => ({
  writeControllerProfiles: (...args: unknown[]) =>
    writeControllerProfiles(...args),
}));

jest.mock("../../context/toastContext", () => ({
  useToast: () => ({ showToast }),
}));

jest.mock("../../context/globalInfo", () => ({
  GlobalInfoContext: require("react").createContext({ firebaseDb: {}, churchId: "church", churchBranding: { colors: [] } }),
}));

/** A church with the built-ins plus one custom projector that has been retired. */
const REGISTRY = [
  { id: "projector", type: "projector", name: "Projector", order: 0 },
  { id: "monitor", type: "monitor", name: "Monitor", order: 1 },
  { id: "stream", type: "stream", name: "Stream", order: 2 },
  {
    id: "out_tvs",
    type: "projector",
    name: "TVs",
    order: 3,
    enabled: false,
  },
  { id: "out_lobby", type: "projector", name: "Lobby", order: 4 },
];

const PROFILES = [
  {
    id: "ctrl_visual",
    type: "aux-presentation",
    name: "Visual Technician",
    order: 2,
    enabled: true,
    outputIds: [],
    outputsConfigured: true,
    defaultSendOutputIds: [],
    outlineScope: "ctrl_visual",
  },
];

const renderPanel = (profiles: unknown[] = PROFILES) => {
  const store = configureStore({
    reducer: {
      displayOutputs: displayOutputsSlice.reducer,
      controllerProfiles: controllerProfilesSlice.reducer,
    },
  });
  store.dispatch(setDisplayOutputsFromRemote(REGISTRY));
  store.dispatch(setControllerProfilesFromRemote(profiles));
  render(
    <Provider store={store}>
      <ControllerProfilesPanel />
    </Provider>,
  );
  return { store };
};

beforeEach(() => {
  writeControllerProfiles.mockClear();
  showToast.mockClear();
});

describe("controller display summary", () => {
  it("can be switched off like any other controller, but not removed", () => {
    renderPanel();
    // Every controller gets an Enabled switch; only auxiliary ones can be
    // removed, since the built-ins are routes that must keep existing.
    expect(screen.getAllByLabelText("Enabled:")).toHaveLength(3);
    expect(screen.getAllByRole("button", { name: /Remove/i })).toHaveLength(1);
  });

  it("drives nothing once switched off", async () => {
    const { store } = renderPanel();
    const enabledToggles = screen.getAllByLabelText("Enabled:");
    await userEvent.click(enabledToggles[0]);
    expect(
      store.getState().controllerProfiles.list.find((p) => p.id === "presentation")
        ?.enabled,
    ).toBe(false);
  });

  it("shows assigned displays read-only and links to their configuration", () => {
    renderPanel([
      { ...PROFILES[0], outputIds: ["out_lobby", "out_tvs"] },
    ]);
    const summary = screen.getByRole("region", { name: "Visual Technician assigned displays" });
    expect(within(summary).getByText("Lobby")).toBeInTheDocument();
    expect(within(summary).getByText(/TVs.*disabled/)).toBeInTheDocument();
    expect(within(summary).getByRole("link", { name: "Configure displays" })).toHaveAttribute(
      "href",
      expect.stringContaining("/aux-controller/ctrl_visual/displays"),
    );
    expect(screen.queryByRole("switch", { name: "Lobby:" })).not.toBeInTheDocument();
    expect(screen.queryByText("Default displays for new items")).not.toBeInTheDocument();
  });

  it("builds valid display-settings links for Presentation, Overlays, and auxiliary controllers", () => {
    renderPanel([
      {
        id: "presentation",
        type: "presentation",
        name: "Presentation",
        order: 0,
        enabled: true,
        outputIds: ["projector"],
        outputsConfigured: true,
        defaultSendOutputIds: [],
        outlineScope: "presentation",
      },
      {
        id: "overlay",
        type: "overlay",
        name: "Overlays",
        order: 1,
        enabled: true,
        outputIds: ["stream"],
        outputsConfigured: true,
        defaultSendOutputIds: [],
        outlineScope: "presentation",
      },
      { ...PROFILES[0], outputIds: ["out_lobby"] },
    ]);

    expect(within(screen.getByRole("region", { name: "Presentation assigned displays" }))
      .getByRole("link", { name: "Configure displays" }))
      .toHaveAttribute("href", expect.stringContaining("#/controller/displays"));
    expect(within(screen.getByRole("region", { name: "Overlays assigned displays" }))
      .getByRole("link", { name: "Configure displays" }))
      .toHaveAttribute("href", expect.stringContaining("#/overlay-controller?panel=displays"));
    expect(within(screen.getByRole("region", { name: "Visual Technician assigned displays" }))
      .getByRole("link", { name: "Configure displays" }))
      .toHaveAttribute("href", expect.stringContaining("#/aux-controller/ctrl_visual/displays"));
  });

  it("warns when a controller has no assigned displays", () => {
    renderPanel();
    expect(screen.getByText(/has no assigned displays/i)).toBeInTheDocument();
  });
});

describe("controller home appearance", () => {
  it("changes the icon and custom color through the shared picker and church profile writer", async () => {
    const user = userEvent.setup();
    const { store } = renderPanel();

    await user.click(screen.getByRole("button", { name: "Visual Technician picker" }));
    await user.click(screen.getByRole("button", { name: "Monitor Play" }));
    await user.click(screen.getByRole("button", { name: "Choose custom icon color" }));
    const customHexInput = await screen.findByRole("textbox", { name: "Choose custom icon color hex" });
    await user.clear(customHexInput);
    await user.type(customHexInput, "#12abef");
    await waitFor(() => expect(
      store.getState().controllerProfiles.list.find((profile) => profile.id === "ctrl_visual")?.homeIcon?.color,
    ).toBe("#12abef"));

    expect(store.getState().controllerProfiles.list.find((profile) => profile.id === "ctrl_visual"))
      .toMatchObject({ homeIcon: { source: "lucide", name: "MonitorPlay", color: "#12abef" } });
    await waitFor(() => expect(writeControllerProfiles).toHaveBeenCalled());
    expect(writeControllerProfiles.mock.calls.at(-1)?.[2]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "ctrl_visual", homeIcon: { source: "lucide", name: "MonitorPlay", color: "#12abef" } }),
      ]),
    );
  });
});

describe("controller admin presentation ordering", () => {
  it("shows Presentation before Graphics without changing the registry order", () => {
    const { store } = renderPanel([
      ...PROFILES.map((profile) => ({ ...profile, order: 0 })),
      { id: "overlay", type: "overlay", name: "Graphics", order: 1, enabled: true, outputIds: [], outputsConfigured: false, defaultSendOutputIds: [], outlineScope: "presentation" },
      { id: "presentation", type: "presentation", name: "Presentation", order: 2, enabled: true, outputIds: [], outputsConfigured: false, defaultSendOutputIds: [], outlineScope: "presentation" },
    ]);
    const visibleNames = screen.getAllByLabelText("Name:")
      .slice(0, 2)
      .map((input) => (input as HTMLInputElement).value);

    expect(visibleNames).toEqual(["Presentation", "Graphics"]);
    expect(store.getState().controllerProfiles.list.map((profile) => profile.id)).toEqual([
      "ctrl_visual",
      "overlay",
      "presentation",
    ]);
  });
});

describe("home description", () => {
  it("saves a custom home description for a controller", async () => {
    const { store } = renderPanel();
    const visualField = screen.getByPlaceholderText(
      /Show independent content or mirror another display/i,
    );
    expect(screen.getAllByLabelText(/^Description:$/)).toContain(visualField);
    expect(screen.getAllByText("Shown on the homepage when explanations are enabled.")).toHaveLength(3);

    fireEvent.change(visualField, {
      target: { value: "Drive the lobby screens." },
    });
    fireEvent.blur(visualField);

    expect(
      store.getState().controllerProfiles.list.find((p) => p.id === "ctrl_visual")
        ?.description,
    ).toBe("Drive the lobby screens.");
    await waitFor(() => expect(writeControllerProfiles).toHaveBeenCalled());
  });
});
