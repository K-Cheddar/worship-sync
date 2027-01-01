import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import PrimaryNavigation from "./PrimaryNavigation";
import { GlobalInfoContext } from "../../context/globalInfo";
import { CalendarDays, Home as HomeIcon, Users } from "lucide-react";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { controllerProfilesSlice } from "../../store/controllerProfilesSlice";
import { displayOutputsSlice } from "../../store/displayOutputsSlice";

const createStore = () => configureStore({
  reducer: {
    controllerProfiles: controllerProfilesSlice.reducer,
    displayOutputs: displayOutputsSlice.reducer,
  },
});

jest.mock("../../utils/platformCapabilities", () => ({
  ...jest.requireActual<typeof import("../../utils/platformCapabilities")>("../../utils/platformCapabilities"),
  getPlatformCapabilities: () => ({ songLibrary: true, servicePlans: true, scheduling: true }),
}));

const renderAt = (path: string, value: unknown = {
  loginState: "success",
  sessionKind: "human",
  access: "full",
  permissions: { teams: "view", services: "view" },
  canViewServices: true,
}) => render(
  <Provider store={createStore()}>
    <GlobalInfoContext.Provider value={value as never}>
      <MemoryRouter initialEntries={[path]}>
        <PrimaryNavigation />
      </MemoryRouter>
    </GlobalInfoContext.Provider>
  </Provider>,
);

describe("PrimaryNavigation", () => {
  it("announces the selected destination and keeps touch-friendly links at phone and tablet widths", () => {
    renderAt("/teams-and-services/plans");
    const nav = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(nav).toHaveClass("lg:hidden");
    expect(nav).toHaveClass("pb-[var(--app-safe-area-bottom)]");
    expect(screen.getByRole("link", { name: "Services" })).toHaveAttribute("aria-current", "page");
    expect(screen.getAllByRole("link")).toHaveLength(5);
    for (const link of screen.getAllByRole("link")) expect(link).toHaveClass("min-h-11");
  });

  it("omits Services and Schedule for a guest session", () => {
    renderAt("/home", { loginState: "guest", sessionKind: null, canViewServices: false });
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("aria-label"))).toEqual(["Home", "Song Library", "More"]);
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
  });

  it("does not render in a focused song editor route", () => {
    renderAt("/song-library/create");
    expect(screen.queryByRole("navigation", { name: "Primary navigation" })).not.toBeInTheDocument();
  });

  it("uses one shared bar for contextual workspace groups and follows pending nested routes", () => {
    const contextual = {
      destinations: [
        { id: "home", label: "Home", path: "/home", activePaths: ["/home"], icon: HomeIcon },
        {
          id: "scheduling",
          label: "Scheduling",
          path: "/teams-and-services/schedules",
          activePaths: ["/teams-and-services/schedules", "/teams-and-services/forms"],
          icon: CalendarDays,
        },
        {
          id: "teams",
          label: "Teams",
          path: "/teams-and-services/groups",
          activePaths: ["/teams-and-services/groups", "/teams-and-services/members"],
          icon: Users,
        },
      ],
      activePath: "/teams-and-services/forms/availability",
      pendingPath: "/teams-and-services/forms/availability",
      onNavigate: jest.fn(),
    };

    render(
      <Provider store={createStore()}>
        <GlobalInfoContext.Provider value={{ loginState: "success", sessionKind: "human" } as never}>
          <MemoryRouter initialEntries={["/teams-and-services/forms/availability"]}>
            <PrimaryNavigation contextual={contextual} />
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    const nav = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(within(nav).getAllByRole("link").map((link) => link.getAttribute("aria-label"))).toEqual([
      "Home",
      "Scheduling",
      "Teams",
    ]);
    expect(within(nav).getByRole("link", { name: "Scheduling" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Scheduling" })).toHaveAttribute("aria-busy", "true");
    expect(within(nav).queryByRole("link", { name: "Services" })).not.toBeInTheDocument();
  });
});
