import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { TeamsNavigationGuardProvider } from "../TeamsNavigationGuardContext";
import { getAvailableTeamsNavSections } from "../teamsNavSections";
import TeamsMobileShortcuts from "./TeamsMobileShortcuts";

let mockSections = getAvailableTeamsNavSections({ hasTeamsWorkspaceAccess: true, hasBroadTeamsReadAccess: true, canViewServices: true });
jest.mock("../TeamsPageContext", () => ({ useTeamsPage: () => ({ availableNavSections: mockSections }) }));

const renderNavigation = (path = "/teams-and-services/members") => render(
  <MemoryRouter initialEntries={[path]}>
    <TeamsNavigationGuardProvider>
      <CurrentPath />
      <TeamsMobileShortcuts secondary>
        <section data-testid="routed-page" className="flex min-h-0 flex-1 flex-col" />
      </TeamsMobileShortcuts>
    </TeamsNavigationGuardProvider>
  </MemoryRouter>,
);

const CurrentPath = () => {
  const location = useLocation();
  return <span data-testid="current-path">{location.pathname}</span>;
};

beforeEach(() => {
  mockSections = getAvailableTeamsNavSections({ hasTeamsWorkspaceAccess: true, hasBroadTeamsReadAccess: true, canViewServices: true });
});

it("selects the secondary page on a nested deep link and leaves primary navigation to the shared shell", () => {
  renderNavigation("/teams-and-services/qualifications/area-1");
  expect(screen.queryByRole("navigation", { name: "Primary navigation" })).not.toBeInTheDocument();
  expect(screen.getByRole("tab", { name: "Qualifications" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("tablist", { name: "Teams pages" })).toHaveAttribute("data-variant", "navigation");
  expect(screen.queryByRole("tabpanel")).not.toBeInTheDocument();
});

it("switches secondary pages immediately", async () => {
  const user = userEvent.setup();
  renderNavigation("/teams-and-services/services");
  const secondary = within(screen.getByRole("navigation", { name: "Services pages" }));
  expect(secondary.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Services", "Templates", "Equipment", "Service setup"]);
  expect(secondary.getByRole("tab", { name: "Services" })).toHaveAttribute("aria-selected", "true");
  await user.click(secondary.getByRole("tab", { name: "Equipment" }));
  expect(secondary.getByRole("tab", { name: "Equipment" })).toHaveAttribute("aria-selected", "true");
  expect(secondary.getByRole("tab", { name: "Equipment" })).toHaveAttribute("data-state", "active");
});

it("supports keyboard tab navigation and follows the selected route", async () => {
  const user = userEvent.setup();
  renderNavigation("/teams-and-services/services");
  const servicesTab = screen.getByRole("tab", { name: "Services" });
  await user.click(servicesTab);
  await user.keyboard("{ArrowRight}");

  expect(screen.getByRole("tab", { name: "Templates" })).toHaveAttribute("aria-selected", "true");
  await waitFor(() => {
    expect(screen.getByTestId("current-path")).toHaveTextContent("/teams-and-services/templates");
  });
});

it("selects Equipment from a deep link without a duplicate primary bar", () => {
  renderNavigation("/teams-and-services/microphones");
  expect(screen.queryByRole("navigation", { name: "Primary navigation" })).not.toBeInTheDocument();
  expect(screen.getByRole("tab", { name: "Equipment" })).toHaveAttribute("aria-selected", "true");
});

it("preserves scoped availability labels and hides unauthorized shortcuts", async () => {
  mockSections = getAvailableTeamsNavSections({ hasTeamsWorkspaceAccess: true, hasBroadTeamsReadAccess: false, canViewServices: false, canManageTeamAvailability: true });
  renderNavigation("/teams-and-services/forms");
  expect(screen.queryByRole("navigation", { name: "Primary navigation" })).not.toBeInTheDocument();
  expect(screen.getByRole("tab", { name: "Availability" })).toHaveAttribute("aria-selected", "true");
});
