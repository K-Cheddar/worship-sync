import { render, screen } from "@testing-library/react";
import { CalendarClock } from "lucide-react";
import AppToolbar from "./AppToolbar";

jest.mock("../HomeToolbarMenu/HomeToolbarMenu", () => () => <button>Menu</button>);
jest.mock("../../containers/Toolbar/ToolbarElements/UserSection", () => ({
  __esModule: true,
  default: ({ variant }: { variant: string }) => <div data-testid="account-section" data-variant={variant} />,
}));

it("provides the shared app identity, navigation, actions, church mark and compact account section", () => {
  render(
    <AppToolbar
      title="Resources"
      icon={CalendarClock}
      churchName="Northside"
      toolbarLogos={{ compact: "/church-square.png", expanded: "/church-wide.png" }}
      actions={<button>New resource</button>}
    />,
  );

  expect(screen.getByRole("banner", { name: "Application header" })).toHaveClass(
    "h-[calc(48px+var(--app-safe-area-top))]",
    "min-h-[calc(48px+var(--app-safe-area-top))]",
    "app-toolbar-safe-padding",
    "grid-cols-[minmax(0,1fr)_auto]",
  );
  expect(screen.getByRole("heading", { name: "Resources" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Menu" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "New resource" })).toBeInTheDocument();
  expect(screen.getAllByRole("img", { name: "Northside logo" })).toHaveLength(2);
  expect(screen.getByTestId("account-section")).toHaveAttribute("data-variant", "toolbarCompact");
});

it("keeps title and account access when a page intentionally hides application navigation", () => {
  render(<AppToolbar title="Song Library" showNavigation={false} />);

  expect(screen.getByRole("heading", { name: "Song Library" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Menu" })).not.toBeInTheDocument();
  expect(screen.getByTestId("account-section")).toBeInTheDocument();
});
