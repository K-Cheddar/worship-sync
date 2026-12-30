import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import HomeToolbarMenu from "./HomeToolbarMenu";
import { GlobalInfoContext } from "../../context/globalInfo";
import * as platformCapabilities from "../../utils/platformCapabilities";

jest.mock("../../hooks/useAboutChangelogMenu", () => ({
  useAboutChangelogMenu: () => ({
    aboutChangelogMenuItems: [
      { text: "What's New", onClick: jest.fn() },
      { text: "About", onClick: jest.fn() },
    ],
    aboutChangelogModals: null,
    updateReadyVersion: "",
  }),
}));
jest.mock("../../hooks/useInterfaceZoom", () => ({
  useInterfaceZoom: () => ({
    zoomLevel: 100,
    zoomMin: 60,
    zoomMax: 150,
    zoomStep: 10,
    setZoomWithinBounds: jest.fn(),
    resetZoom: jest.fn(),
  }),
}));

const LocationPath = () => <output data-testid="current-path">{useLocation().pathname}</output>;

const openHome = async (session: Record<string, unknown>) => {
  render(
    <MemoryRouter initialEntries={["/controller"]}>
      <GlobalInfoContext.Provider value={session as never}>
        <HomeToolbarMenu />
        <Routes>
          <Route path="/" element={<main>Public entry</main>} />
          <Route path="/home" element={<main>Home launcher</main>} />
          <Route path="/controller" element={<main>Controller</main>} />
        </Routes>
        <LocationPath />
      </GlobalInfoContext.Provider>
    </MemoryRouter>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Open menu" }));
  await user.click(await screen.findByRole("menuitem", { name: /Home/ }));
};

describe("Home toolbar navigation", () => {
  it.each([
    ["human", { loginState: "success", sessionKind: "human" }],
    ["workstation", { loginState: "success", sessionKind: "workstation" }],
    ["guest", { loginState: "guest", sessionKind: null }],
  ])("opens Home directly for %s sessions", async (_kind, session) => {
    await openHome(session);
    expect(screen.getByTestId("current-path")).toHaveTextContent("/home");
    expect(screen.getByText("Home launcher")).toBeInTheDocument();
    expect(screen.queryByText("Public entry")).not.toBeInTheDocument();
  });

  it.each([
    ["public", { loginState: "idle", sessionKind: null }],
    ["display", { loginState: "success", sessionKind: "display" }],
  ])("keeps the public entry route for %s sessions", async (_kind, session) => {
    await openHome(session);
    expect(screen.getByTestId("current-path")).toHaveTextContent("/");
    expect(screen.getByText("Public entry")).toBeInTheDocument();
  });

  it("moves native interface zoom into Preferences while retaining About and What's New", async () => {
    jest.spyOn(platformCapabilities, "getPlatformCapabilities").mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("capacitor"),
    );
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={{ loginState: "success", sessionKind: "human" } as never}>
          <HomeToolbarMenu />
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    await user.click(screen.getByRole("button", { name: "Open menu" }));
    expect(screen.getByRole("menuitem", { name: /What's New/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /About/ })).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: /Preferences/ }));

    const preferences = await screen.findByRole("dialog", { name: "Preferences" });
    expect(screen.getByText("Appearance")).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "Interface zoom" })).toBeInTheDocument();
    expect(preferences).toBeInTheDocument();
  });

  it("keeps interface zoom directly accessible from the desktop menu", async () => {
    jest.spyOn(platformCapabilities, "getPlatformCapabilities").mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("desktop-browser"),
    );
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={{ loginState: "success", sessionKind: "human" } as never}>
          <HomeToolbarMenu />
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    await user.click(screen.getByRole("button", { name: "Open menu" }));
    expect(await screen.findByRole("slider", { name: "Interface zoom" })).toBeInTheDocument();
    expect(screen.getAllByRole("slider", { name: "Interface zoom" })).toHaveLength(1);
    expect(screen.queryByRole("menuitem", { name: /Preferences/ })).not.toBeInTheDocument();
  });
});

it("toggles full screen from the shared menu and tracks browser exits", async () => {
  let fullscreenElement: Element | null = null;
  const setFullscreen = (element: Element | null) => {
    fullscreenElement = element;
    document.dispatchEvent(new Event("fullscreenchange"));
  };
  const requestFullscreen = jest.fn(async () => setFullscreen(document.documentElement));
  const exitFullscreen = jest.fn(async () => setFullscreen(null));
  const overrides = [
    { target: document, name: "fullscreenEnabled", descriptor: { value: true } },
    { target: document, name: "fullscreenElement", descriptor: { get: () => fullscreenElement } },
    { target: document, name: "exitFullscreen", descriptor: { value: exitFullscreen } },
    { target: document.documentElement, name: "requestFullscreen", descriptor: { value: requestFullscreen } },
  ].map(({ target, name, descriptor }) => {
    const original = Object.getOwnPropertyDescriptor(target, name);
    Object.defineProperty(target, name, { configurable: true, ...descriptor });
    return { target, name, original };
  });

  try {
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <HomeToolbarMenu />
      </MemoryRouter>,
    );
    const user = userEvent.setup();
    const openMenu = () => user.click(screen.getByRole("button", { name: "Open menu" }));
    await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "Enter full screen" }));
    expect(requestFullscreen).toHaveBeenCalledTimes(1);

    await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "Exit full screen" }));
    expect(exitFullscreen).toHaveBeenCalledTimes(1);

    await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "Enter full screen" }));
    act(() => setFullscreen(null));
    await openMenu();
    expect(screen.getByRole("menuitem", { name: "Enter full screen" })).toBeVisible();
  } finally {
    for (const { target, name, original } of overrides) {
      if (original) {
        Object.defineProperty(target, name, original);
      } else {
        Reflect.deleteProperty(target, name);
      }
    }
  }
});
