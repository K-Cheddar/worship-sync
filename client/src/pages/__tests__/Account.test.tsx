/* eslint-disable testing-library/no-node-access -- Compare the decorative icon SVG directly to verify its identity. */
import type { ReactNode } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import AccountPage from "../Account";
import { GlobalInfoContext } from "../../context/globalInfo";
import { PAGE_APPEARANCES } from "../pageAppearances";
import { getLucideIconInnerMarkup } from "../../test/lucideIconTestUtils";
import PrimaryNavigation from "../../components/PrimaryNavigation/PrimaryNavigation";

let mockCanManageAccount = false;

jest.mock("../../components/HomeToolbarMenu/HomeToolbarMenu", () => () => <button>Menu</button>);
jest.mock("../../containers/Toolbar/ToolbarElements/UserSection", () => () => null);
jest.mock("../../hooks", () => ({
  useSelector: (selector: (state: unknown) => unknown) =>
    selector({ undoable: { present: { preferences: { scrollbarWidth: "thin" } } } }),
}));
jest.mock("../Account/AccountPageContext", () => ({
  AccountPageProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useAccountPage: () => ({ canManage: mockCanManageAccount, toolbarLogos: null }),
}));
jest.mock("../Account/components/AccountDeleteModalHost", () => () => null);
jest.mock("../Account/pages/AccountPeoplePage", () => ({
  __esModule: true,
  default: () => <div>People page fixture</div>,
}));

describe("Account page identity", () => {
  afterEach(() => {
    mockCanManageAccount = false;
  });

  it("renders the shared administration icon through AppWorkspaceShell", () => {
    render(
      <MemoryRouter initialEntries={["/account/people"]}>
        <GlobalInfoContext.Provider
          value={{ loginState: "success", churchName: "Northside" } as never}
        >
          <Routes>
            <Route path="/account/*" element={<AccountPage />} />
          </Routes>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    const title = screen.getByTestId("app-toolbar-title");
    const titleIcon = title.querySelector("svg");
    expect(title).toHaveTextContent("Church administration");
    expect(titleIcon?.innerHTML).toBe(
      getLucideIconInnerMarkup(PAGE_APPEARANCES.churchAdministration.icon),
    );
    expect(titleIcon?.parentElement).toHaveClass(
      PAGE_APPEARANCES.churchAdministration.iconColorClass,
    );
    expect(screen.getByTestId("app-toolbar")).toHaveClass(
      "h-[calc(48px+env(safe-area-inset-top))]",
      "min-h-[calc(48px+env(safe-area-inset-top))]",
    );
  });

  it("uses the shared contextual bar for Administration groups and keeps Home available", async () => {
    mockCanManageAccount = true;
    render(
      <MemoryRouter initialEntries={["/account/people"]}>
        <GlobalInfoContext.Provider
          value={{
            loginState: "success",
            sessionKind: "human",
            access: "full",
            permissions: { teams: "view", services: "view" },
            canViewServices: true,
            churchName: "Northside",
          } as never}
        >
          <Routes>
            <Route path="/account/*" element={<AccountPage />} />
            <Route path="/home" element={<PrimaryNavigation />} />
          </Routes>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("People page fixture")).toBeInTheDocument();
    const navigation = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(within(navigation).getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Home",
      "Access",
      "Service Tools",
      "Settings",
    ]);
    expect(within(navigation).getByRole("link", { name: "Access" })).toHaveAttribute("aria-current", "page");
    expect(within(navigation).queryByRole("link", { name: "Plans" })).not.toBeInTheDocument();
    await userEvent.setup().click(within(navigation).getByRole("link", { name: "Home" }));
    const globalNavigation = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(within(globalNavigation).getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Home",
      "Services",
      "Songs",
      "My Schedule",
      "More",
    ]);
  });
});
