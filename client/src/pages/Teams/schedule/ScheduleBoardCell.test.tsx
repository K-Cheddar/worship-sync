import { createRef } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { RefObject } from "react";
import type { TeamRosterMember } from "../../../api/authTypes";
import type { PositionIcon } from "../../../components/icons/iconTypes";
import ScheduleBoardCell from "./ScheduleBoardCell";
import { CurrentMemberIdentityProvider } from "../components/CurrentUserMemberIndicator";
import {
  ScheduleAssignmentContext,
  type ScheduleAssignmentHandlers,
} from "./ScheduleAssignmentContext";
import { scheduleAssignmentLabelClassName } from "./scheduleUtils";

const member = (overrides: Partial<TeamRosterMember> = {}): TeamRosterMember => ({
  memberId: "m1",
  churchId: "c1",
  firstName: "Kameal",
  lastName: "Anderson",
  positionIds: ["p1"],
  blockoutDates: [],
  ...overrides,
});

const baseProps = {
  occurrenceId: "o1",
  occurrenceName: "Sunday Service",
  occurrenceDate: "2026-09-06",
  columnKey: "p1::0",
  positionId: "p1",
  positionLabel: "Front Of House Audio",
  positionIcon: undefined as PositionIcon | undefined,
  positionArchived: false,
  isMemberHighlighted: false,
  isActiveSlot: false,
  allMembers: [member()],
  duplicateFirstNames: new Set<string>(),
  canEdit: true,
  isAdditionalPosition: false,
};

/** Render a cell wired to a spyable activateSlot handler via the shared context. */
const renderCell = (
  props: Partial<typeof baseProps> & Record<string, unknown> = {},
  selfMemberId: string | null = null,
) => {
  const activateSlot = jest.fn();
  const handlersRef = createRef<ScheduleAssignmentHandlers>() as RefObject<
    ScheduleAssignmentHandlers
  >;
  handlersRef.current = { activateSlot } as unknown as ScheduleAssignmentHandlers;
  const view = render(
    <CurrentMemberIdentityProvider memberId={selfMemberId}>
      <ScheduleAssignmentContext.Provider value={handlersRef}>
        <ScheduleBoardCell {...baseProps} {...props} />
      </ScheduleAssignmentContext.Provider>
    </CurrentMemberIdentityProvider>,
  );
  return { activateSlot, unmount: view.unmount };
};

describe("ScheduleBoardCell", () => {
  it("shows the position label and the assigned member's name", () => {
    renderCell({
      positionIcon: { source: "lucide", name: "Camera", color: "#123456" },
      allMembers: [member({ profileImageUrl: "https://example.com/kameal.jpg" })],
      assignmentCell: { primaryMemberId: "m1" },
    });
    expect(screen.getByText("Front Of House Audio")).toBeInTheDocument();
    expect(screen.getByText("Kameal")).toBeInTheDocument();
    expect(screen.getByAltText("")).toHaveAttribute(
      "src",
      "https://example.com/kameal.jpg",
    );
    expect(screen.getByTestId("schedule-position-inline-icon")).toHaveClass(
      "h-5",
      "w-5",
    );
    expect(screen.queryByTestId("schedule-position-marker")).not.toBeInTheDocument();
  });

  it("marks the linked roster assignee accessibly, but not a guest assignment", () => {
    const { unmount } = renderCell(
      { assignmentCell: { primaryMemberId: "m1" } },
      "m1",
    );
    const button = screen.getByRole("button", {
      name: /Sunday Service Front Of House Audio, Kameal, You/,
    });
    expect(within(button).getByText("You")).toBeInTheDocument();

    unmount();
    renderCell({
      allMembers: [member({ scheduleGuest: true })],
      assignmentCell: { primaryMemberId: "m1" },
    }, "m1");
    expect(screen.queryByText("You")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Kameal/ })).toBeInTheDocument();
  });

  it("shows an unassigned placeholder when the slot is empty", () => {
    renderCell({
      assignmentCell: undefined,
      positionIcon: { source: "lucide", name: "Camera", color: "#123456" },
    });
    // Behavior change: assert shared assignment-label classes, not presence alone.
    // The previous toBeInTheDocument() check is obsolete now that empty slots use
    // the same muted label styling as assigned names for scanability.
    expect(screen.getByText("Unassigned")).toHaveClass(
      ...scheduleAssignmentLabelClassName.split(" "),
    );
    expect(screen.queryByAltText("")).not.toBeInTheDocument();
    expect(screen.getByTestId("schedule-position-marker")).toHaveClass("h-8", "w-8");
    expect(screen.getByTestId("schedule-position-marker").style.backgroundColor).toBe(
      "rgb(18, 52, 86)",
    );
    expect(screen.queryByTestId("schedule-position-inline-icon")).not.toBeInTheDocument();
  });

  it("uses a 32px initials avatar in the left marker slot", () => {
    renderCell({ assignmentCell: { primaryMemberId: "m1" } });

    expect(screen.getByText("KA")).toHaveClass("h-8", "w-8");
    expect(within(screen.getByRole("button")).getByText("KA")).toBeInTheDocument();
  });

  it.each([
    ["Camera", "#123456"],
    ["AudioLines", "#22c55e"],
    ["CircleHelp", "#f97316"],
  ])("keeps the compact colored %s icon beside the position title", (name, color) => {
    renderCell({
      positionIcon: { source: "lucide", name, color },
      assignmentCell: { primaryMemberId: "m1" },
    });

    const button = screen.getByRole("button");
    const title = within(button).getByText("Front Of House Audio");
    const icon = within(button).getByTestId("schedule-position-inline-icon");
    expect(icon).toHaveClass("h-5", "w-5");
    expect(icon.style.backgroundColor).not.toBe("");
    expect(button).toContainElement(title);
    expect(button).toContainElement(icon);
    expect(screen.queryByTestId("schedule-position-marker")).not.toBeInTheDocument();
  });

  it("keeps a Producer position's custom color on its supporting icon", () => {
    renderCell({
      positionLabel: "Producer",
      positionIcon: { source: "lucide", name: "Clapperboard", color: "#a855f7" },
      assignmentCell: { primaryMemberId: "m1" },
    });

    expect(screen.getByText("Producer")).toBeInTheDocument();
    expect(screen.getByTestId("schedule-position-inline-icon").style.backgroundColor).toBe(
      "rgb(168, 85, 247)",
    );
  });

  it("keeps long member names in the existing truncating name slot", () => {
    renderCell({
      allMembers: [member({ firstName: "Alexandria-Catherine", lastName: "Montgomery-Smythe" })],
      duplicateFirstNames: new Set(["alexandria-catherine"]),
      assignmentCell: { primaryMemberId: "m1" },
    });

    const name = screen.getByText("Alexandria-Catherine M.");
    expect(name).toHaveClass(...scheduleAssignmentLabelClassName.split(" "));
  });

  it("activates the matching slot, anchored to the row, when clicked (picker parity)", () => {
    const { activateSlot } = renderCell({ assignmentCell: { primaryMemberId: "m1" } });
    const trigger = screen.getByRole("button");
    fireEvent.click(trigger);
    expect(activateSlot).toHaveBeenCalledTimes(1);
    expect(activateSlot).toHaveBeenCalledWith(
      { occurrenceId: "o1", columnKey: "p1::0" },
      trigger,
    );
  });

  it("marks a filtered match without disabling assignment editing", () => {
    const { activateSlot } = renderCell({ isAssignmentFilterMatch: true });
    const button = screen.getByRole("button", { name: /Sunday Service Front Of House Audio/i });
    expect(button).toHaveAttribute("data-assignment-filter-match", "true");
    expect(button).toHaveClass("outline-2");
    fireEvent.click(button);
    expect(activateSlot).toHaveBeenCalledTimes(1);
  });

  it("does not activate a slot when editing is disabled", () => {
    const { activateSlot } = renderCell({ canEdit: false });
    fireEvent.click(screen.getByRole("button"));
    expect(activateSlot).not.toHaveBeenCalled();
  });

  it("uses a pointer cursor when the assignment is editable", () => {
    renderCell();
    expect(screen.getByRole("button")).toHaveClass("cursor-pointer");
  });

  it("uses the default cursor when editing is disabled", () => {
    renderCell({ canEdit: false });
    expect(screen.getByRole("button")).toHaveClass("cursor-default");
  });

  // Members can now add their own blockouts after a schedule is built, so a
  // filled slot can go stale. The picker only warns while filling a slot.
  it("flags an assignee who has blocked the service date out", () => {
    renderCell({
      allMembers: [
        member({
          blockoutDates: [
            { startDate: "2026-09-05", endDate: "2026-09-08", notes: "Away" },
          ],
        }),
      ],
      assignmentCell: { primaryMemberId: "m1" },
    });

    expect(
      screen.getByRole("button", { name: /Blocked out/i }),
    ).toBeInTheDocument();
  });

  it("does not flag a blockout that misses the service date", () => {
    renderCell({
      allMembers: [
        member({
          blockoutDates: [{ startDate: "2026-10-01", endDate: "2026-10-05" }],
        }),
      ],
      assignmentCell: { primaryMemberId: "m1" },
    });

    expect(
      screen.queryByRole("button", { name: /Blocked out/i }),
    ).not.toBeInTheDocument();
  });

  // Three surfaces show the same answer; if the grid said one thing and the
  // volunteer's own page another, neither would be trusted.
  it("marks the assignee's response, including no response", () => {
    renderCell({ assignmentCell: { primaryMemberId: "m1" } });
    // Pending is drawn, not blank: an empty space cannot be told apart from
    // "this surface does not show responses".
    expect(screen.getByRole("img", { name: /No response/i })).toBeInTheDocument();
  });

  it("distinguishes accepted from declined", () => {
    const { unmount } = render(
      <ScheduleBoardCell
        {...baseProps}
        assignmentCell={{ primaryMemberId: "m1" }}
        assignmentResponse={{ memberId: "m1", response: "accepted" }}
      />,
    );
    expect(screen.getByRole("img", { name: /Accepted/i })).toBeInTheDocument();
    unmount();

    render(
      <ScheduleBoardCell
        {...baseProps}
        assignmentCell={{ primaryMemberId: "m1" }}
        assignmentResponse={{ memberId: "m1", response: "declined" }}
      />,
    );
    expect(screen.getByRole("img", { name: /Declined/i })).toBeInTheDocument();
    expect(
      screen.queryByRole("img", { name: /Accepted/i }),
    ).not.toBeInTheDocument();
  });

  it("ignores a response left by someone who no longer holds the slot", () => {
    renderCell({
      assignmentCell: { primaryMemberId: "m1" },
      assignmentResponse: { memberId: "someone-else", response: "accepted" },
    });
    expect(screen.getByRole("img", { name: /No response/i })).toBeInTheDocument();
  });

  it("shows no response marker on an empty slot", () => {
    renderCell({ assignmentCell: undefined });
    expect(screen.queryByRole("img", { name: /response/i })).not.toBeInTheDocument();
  });

  it("renders shadow assignees below the primary slot", () => {
    renderCell({
      allMembers: [member(), member({ memberId: "m2", firstName: "Josh" })],
      assignmentCell: {
        primaryMemberId: "m1",
        shadows: [{ memberId: "m2", kind: "shadow" }],
      },
    });
    expect(screen.getByText(/Josh/)).toBeInTheDocument();
  });
});
