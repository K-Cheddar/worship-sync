import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import PrimaryNavigation from "./PrimaryNavigation";
import { GlobalInfoContext } from "../../context/globalInfo";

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
  <GlobalInfoContext.Provider value={value as never}>
    <MemoryRouter initialEntries={[path]}>
      <PrimaryNavigation />
    </MemoryRouter>
  </GlobalInfoContext.Provider>,
);

describe("PrimaryNavigation", () => {
  it("announces the selected destination and keeps touch-friendly links at phone and tablet widths", () => {
    renderAt("/teams-and-services/plans");
    const nav = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(nav).toHaveClass("lg:hidden");
    expect(screen.getByRole("link", { name: "Plans" })).toHaveAttribute("aria-current", "page");
    expect(screen.getAllByRole("link")).toHaveLength(5);
    for (const link of screen.getAllByRole("link")) expect(link).toHaveClass("min-h-11");
  });

  it("omits Plans and Schedule for a guest session", () => {
    renderAt("/home", { loginState: "guest", sessionKind: null, canViewServices: false });
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["Home", "Songs", "More"]);
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
  });

  it("does not render in a focused song editor route", () => {
    renderAt("/song-library/create");
    expect(screen.queryByRole("navigation", { name: "Primary navigation" })).not.toBeInTheDocument();
  });
});
