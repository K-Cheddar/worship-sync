import { createRef, type ComponentProps } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ScheduleToolbar, {
  SchedulePublicationBanner,
  getScheduleWorkspacePublicationClassName,
  resolveSchedulePublicationStatus,
} from "./ScheduleToolbar";

type ToolbarProps = ComponentProps<typeof ScheduleToolbar>;

const makeProps = (overrides: Partial<ToolbarProps> = {}): ToolbarProps => ({
  membersControl: <button type="button">Members</button>,
  canEdit: true,
  canUndo: false,
  canRedo: false,
  undoBlockedByPendingSave: false,
  redoBlockedByPendingSave: false,
  autoFilling: false,
  undoLabel: null,
  redoLabel: null,
  undoShortcut: { undo: "Ctrl+Z", redo: "Ctrl+Y" },
  onUndo: jest.fn(),
  onRedo: jest.fn(),
  sendAction: <button type="button">Send schedule</button>,
  assignmentFilter: "all",
  onAssignmentFilterChange: jest.fn(),
  menuItems: [
    { text: "Auto-fill", onClick: jest.fn() },
    { separator: true },
    { text: "Schedule history", onClick: jest.fn() },
  ],
  actionsTriggerRef: createRef<HTMLButtonElement>(),
  ...overrides,
});
describe("ScheduleToolbar", () => {
  it("keeps schedule actions together in one toolbar without selection controls", async () => {
    const user = userEvent.setup();
    render(<ScheduleToolbar {...makeProps()} />);

    const toolbar = screen.getByRole("toolbar", { name: "Team schedule toolbar" });
    expect(within(toolbar).getByRole("group", { name: "Schedule actions" })).toHaveTextContent("Members");
    expect(within(toolbar).queryByRole("group", { name: "Schedule selection" })).not.toBeInTheDocument();
    expect(within(toolbar).getByRole("button", { name: "Send schedule" })).toBeInTheDocument();
    expect(within(toolbar).getAllByRole("button", { name: "More schedule actions" })).toHaveLength(1);
    expect(screen.queryByRole("group", { name: "Schedule status banner" })).not.toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Schedule staffing summary" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "More schedule actions" }));
    expect(screen.getByRole("menuitem", { name: "Auto-fill" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Schedule history" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "More schedule actions" })).toHaveFocus();
  });

  it("preserves undo and redo restrictions while a schedule operation is pending", () => {
    render(<ScheduleToolbar {...makeProps({ actionsDisabled: true, canUndo: true, canRedo: true })} />);
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Redo" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "More schedule actions" })).toBeDisabled();
  });

  it("keeps the compact assignment filter available and exposes the selected status", async () => {
    const user = userEvent.setup();
    const onAssignmentFilterChange = jest.fn();
    const props = makeProps({ onAssignmentFilterChange });
    const { rerender } = render(<ScheduleToolbar {...props} />);

    const filter = screen.getByRole("button", { name: "Assignment filter: All assignments" });
    expect(filter).toHaveAttribute("aria-pressed", "false");
    expect(filter).toHaveClass("schedule-toolbar-icon-target");
    await user.click(filter);
    await user.click(screen.getByRole("menuitem", { name: "Accepted" }));
    expect(onAssignmentFilterChange).toHaveBeenCalledWith("accepted");

    rerender(<ScheduleToolbar {...props} assignmentFilter="accepted" />);
    expect(screen.getByRole("button", { name: "Assignment filter: Accepted" })).toHaveAttribute("aria-pressed", "true");
  });
});

describe("SchedulePublicationBanner", () => {
  it.each([
    ["an explicit Draft", { scheduleId: "schedule-1", published: false }, "draft"],
    ["an explicit Published schedule", { scheduleId: "schedule-1", published: true }, "published"],
    ["a legacy schedule", { scheduleId: "schedule-1" }, "published"],
    ["a virtual schedule", { scheduleId: "virtual:team:period" }, undefined],
    ["no selected schedule", undefined, undefined],
  ])("resolves publication status for %s", (_label, schedule, expected) => {
    expect(resolveSchedulePublicationStatus(schedule)).toBe(expected);
  });

  it("keeps the lifecycle banner separate and protects pending publication", async () => {
    const user = userEvent.setup();
    const onPublicationChange = jest.fn();
    const { rerender } = render(
      <SchedulePublicationBanner
        lifecycleStatus="draft"
        canEdit
        isScheduleActionPending={false}
        isPublicationPending={false}
        onPublicationChange={onPublicationChange}
      />,
    );
    const banner = screen.getByRole("group", { name: "Schedule status banner" });
    expect(banner).toHaveTextContent(/Draft schedule\s*Not published · Not visible to volunteers/);
    await user.click(within(banner).getByRole("button", { name: "Publish" }));
    expect(onPublicationChange).toHaveBeenCalledTimes(1);

    rerender(
      <SchedulePublicationBanner
        lifecycleStatus="draft"
        canEdit
        isScheduleActionPending
        isPublicationPending
        onPublicationChange={onPublicationChange}
      />,
    );
    expect(within(screen.getByRole("group", { name: "Schedule status banner" })).getByRole("button", { name: "Publishing…" })).toBeDisabled();
  });

  it("does not show publish controls to read-only users or previews", () => {
    const { rerender } = render(
      <SchedulePublicationBanner
        lifecycleStatus="published"
        canEdit={false}
        isScheduleActionPending={false}
        isPublicationPending={false}
        onPublicationChange={jest.fn()}
      />,
    );
    expect(within(screen.getByRole("group", { name: "Schedule status banner" })).queryByRole("button")).not.toBeInTheDocument();

    rerender(
      <SchedulePublicationBanner
        lifecycleStatus="virtual"
        canEdit
        isScheduleActionPending={false}
        isPublicationPending={false}
        onPublicationChange={jest.fn()}
      />,
    );
    expect(within(screen.getByRole("group", { name: "Schedule status banner" })).queryByRole("button")).not.toBeInTheDocument();
  });

  it("keeps draft styling limited to persisted Draft schedules", () => {
    expect(getScheduleWorkspacePublicationClassName("draft")).toBe("border-amber-500/50 bg-amber-950/20");
    expect(getScheduleWorkspacePublicationClassName("published")).toBeUndefined();
  });
});
