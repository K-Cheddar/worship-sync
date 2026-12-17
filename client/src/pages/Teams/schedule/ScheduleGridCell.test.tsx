import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import {
  ScheduleAssignmentProvider,
  type ScheduleAssignmentHandlers,
} from "./ScheduleAssignmentContext";
import ScheduleGridCell from "./ScheduleGridCell";
import { CurrentMemberIdentityProvider } from "../components/CurrentUserMemberIndicator";
import { scheduleAssignmentLabelClassName } from "./scheduleUtils";

const baseProps = {
  occurrenceId: "occ-1",
  occurrenceName: "Sunday Service",
  occurrenceDate: "2026-08-16",
  columnKey: "cam::1",
  positionId: "cam",
  columnLabel: "Camera 2",
  rowTone: "bg-gray-950/80",
  axisHighlightClassName: "",
  isMemberHighlighted: false,
  isActiveSlot: false,
  allMembers: [],
  duplicateFirstNames: new Set<string>(),
  canEdit: true,
};

const renderCell = (
  props: Partial<ComponentProps<typeof ScheduleGridCell>> = {},
  handlers: Partial<ScheduleAssignmentHandlers> = {},
  selfMemberId: string | null = null,
) => {
  const requestRemoveAdditionalPosition = jest.fn();
  const view = render(
    <CurrentMemberIdentityProvider memberId={selfMemberId}>
      <ScheduleAssignmentProvider
        handlers={
          {
            requestRemoveAdditionalPosition,
            ...handlers,
          } as ScheduleAssignmentHandlers
        }
      >
        <table>
          <tbody>
            <tr>
              <ScheduleGridCell
                {...baseProps}
                isSlotEnabled
                isAdditionalPosition
                {...props}
              />
            </tr>
          </tbody>
        </table>
      </ScheduleAssignmentProvider>
    </CurrentMemberIdentityProvider>,
  );
  return { requestRemoveAdditionalPosition, unmount: view.unmount };
};

describe("ScheduleGridCell", () => {
  it("shows a dash when the slot is not enabled for that date", () => {
    renderCell({ isSlotEnabled: false, isAdditionalPosition: false });
    expect(
      screen.getByLabelText("Camera 2 not needed for this service"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Remove Camera 2 from this date/i }),
    ).not.toBeInTheDocument();
  });

  it("shows the assigned member photo and keeps an empty slot avatar-free", () => {
    renderCell({
      assignmentCell: { primaryMemberId: "m1" },
      allMembers: [{
        memberId: "m1",
        churchId: "church-1",
        firstName: "Rae",
        lastName: "Kim",
        positionIds: ["cam"],
        blockoutDates: [],
        profileImageUrl: "https://example.com/rae.jpg",
      }],
    });

    expect(screen.getByAltText("")).toHaveAttribute(
      "src",
      "https://example.com/rae.jpg",
    );
  });

  it("marks the linked roster member in a grid slot but not a schedule guest", () => {
    const rosterMember = {
      memberId: "m1",
      churchId: "church-1",
      firstName: "Rae",
      lastName: "Kim",
      positionIds: ["cam"],
      blockoutDates: [],
    };
    const { unmount } = renderCell({
      assignmentCell: { primaryMemberId: "m1" },
      allMembers: [rosterMember],
    }, {}, "m1");

    expect(screen.getByText("You")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Sunday Service Camera 2, Rae, You/ })).toBeInTheDocument();

    unmount();
    renderCell({
      assignmentCell: { primaryMemberId: "m1" },
      allMembers: [{ ...rosterMember, scheduleGuest: true }],
    }, {}, "m1");
    expect(screen.queryByText("You")).not.toBeInTheDocument();
  });

  it("shows remove for an added optional position and requests removal", () => {
    const { requestRemoveAdditionalPosition } = renderCell({
      isSlotEnabled: true,
      isAdditionalPosition: true,
    });

    const remove = screen.getByRole("button", {
      name: "Remove Camera 2 from this date",
    });
    fireEvent.click(remove);

    expect(requestRemoveAdditionalPosition).toHaveBeenCalledWith({
      serviceId: "occ-1",
      cellKey: "cam::1",
    });
  });

  it("does not show remove for a required position slot", () => {
    renderCell({ isSlotEnabled: true, isAdditionalPosition: false });

    expect(
      within(screen.getByRole("row")).queryByRole("button", {
        name: /Remove Camera 2 from this date/i,
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Sunday Service Camera 2, Unassigned/i }),
    ).toBeInTheDocument();
    expect(screen.getByText("Unassigned")).toHaveClass(
      ...scheduleAssignmentLabelClassName.split(" "),
    );
    expect(screen.queryByAltText("")).not.toBeInTheDocument();
  });

  it("highlights matching assignments and keeps nonmatching cells in the grid", () => {
    const { unmount } = renderCell({ isFilterMatch: true });
    const matchingCell = screen.getByRole("cell");
    expect(matchingCell).toHaveAttribute("data-assignment-filter-match", "true");
    expect(matchingCell).toHaveClass("ring-2", "ring-inset");

    unmount();
    renderCell({ isFilterMatch: false });
    const nonmatchingCell = screen.getByRole("cell");
    expect(nonmatchingCell).toHaveAttribute("data-assignment-filter-match", "false");
    expect(nonmatchingCell).toHaveClass("opacity-60");
    expect(screen.getByRole("button", { name: /Sunday Service Camera 2, Unassigned/i })).toBeInTheDocument();
  });

  it("uses the responsive schedule avatar size for the assigned member", () => {
    renderCell({
      assignmentCell: { primaryMemberId: "m1" },
      allMembers: [{
        memberId: "m1",
        churchId: "church-1",
        firstName: "Rae",
        lastName: "Kim",
        positionIds: ["cam"],
        blockoutDates: [],
      }],
    });

    expect(screen.getByText("RK")).toHaveClass(
      "size-[1.5rem]",
      "max-md:size-[1.75rem]",
    );
  });

  it("labels a schedule-only guest without treating the slot as empty", () => {
    renderCell({
      assignmentCell: { primaryMemberId: "scheduleGuest_1" },
      allMembers: [
        {
          memberId: "scheduleGuest_1",
          churchId: "church-1",
          firstName: "Alex Rivera",
          lastName: "",
          positionIds: [],
          blockoutDates: [],
          scheduleGuest: true,
        },
      ],
      isAdditionalPosition: false,
    });

    expect(
      screen.getByRole("button", {
        name: "Sunday Service Camera 2, Alex Rivera",
      }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Guest")).toHaveTextContent("G");
  });
});
