import type { ComponentProps } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ScheduleStaffingSummary from "./ScheduleStaffingSummary";

type SummaryProps = ComponentProps<typeof ScheduleStaffingSummary>;
const defaultProps: SummaryProps = {
  serviceCount: 6,
  filled: 56,
  required: 57,
  unassigned: 1,
  declined: 0,
  awaitingResponse: 12,
  accepted: 44,
  staffingStarted: true,
  assignmentFilter: "all",
  onAssignmentFilterChange: jest.fn(),
};

const renderSummary = (props: Partial<SummaryProps> = {}) =>
  render(<ScheduleStaffingSummary {...defaultProps} {...props} />);

describe("ScheduleStaffingSummary", () => {
  it("shows service, filled, open, response breakdown, and compact progress", () => {
    renderSummary();

    const summary = screen.getByRole("status", { name: "Schedule staffing summary" });
    expect(summary).toHaveTextContent("6Services");
    expect(summary).toHaveTextContent("56 / 57Positions filled");
    expect(summary).toHaveTextContent("1Position open");
    expect(summary).toHaveTextContent(/1 unassigned\s*·\s*0 declined\s*·\s*12 awaiting response\s*·\s*44 accepted/);
    expect(screen.getByRole("progressbar", { name: "Staffing completion" })).toHaveAttribute("aria-valuenow", "56");
    expect(screen.getByRole("progressbar", { name: "Staffing completion" })).toHaveAttribute("aria-valuemax", "57");
    expect(summary).toHaveClass("grid-cols-3", "min-w-0", "sm:flex", "sm:flex-wrap");
  });

  it("makes positive status and open counts activate the shared assignment filter", async () => {
    const user = userEvent.setup();
    const onAssignmentFilterChange = jest.fn();
    renderSummary({
      filled: 27,
      required: 30,
      unassigned: 2,
      declined: 1,
      awaitingResponse: 5,
      accepted: 22,
      onAssignmentFilterChange,
    });

    await user.click(screen.getByRole("button", { name: "Show 3 open positions" }));
    await user.click(screen.getByRole("button", { name: "Show 2 unassigned" }));
    await user.click(screen.getByRole("button", { name: "Show 1 declined" }));
    await user.click(screen.getByRole("button", { name: "Show 5 awaiting response" }));
    await user.click(screen.getByRole("button", { name: "Show 22 accepted" }));

    expect(onAssignmentFilterChange.mock.calls).toEqual([
      ["open"],
      ["unassigned"],
      ["declined"],
      ["awaiting-response"],
      ["accepted"],
    ]);
  });

  it("shows a completed staffing total without implying volunteer confirmation", () => {
    renderSummary({
      filled: 2,
      required: 2,
      unassigned: 0,
      declined: 0,
      awaitingResponse: 2,
      accepted: 0,
    });

    expect(screen.getByRole("status", { name: "Schedule staffing summary" })).toHaveTextContent("2 / 2Positions filled");
    expect(screen.getByRole("progressbar", { name: "Staffing completion" })).toHaveAttribute("aria-valuetext", "2 of 2 positions filled");
    expect(screen.getByRole("button", { name: "Show 0 declined" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Show 2 awaiting response" })).toBeEnabled();
  });

  it("does not present an unpersisted preview as zero saved assignments", () => {
    renderSummary({
      serviceCount: 2,
      filled: 0,
      required: 5,
      staffingStarted: false,
    });

    const summary = screen.getByRole("status", { name: "Schedule staffing summary" });
    expect(summary).toHaveTextContent("Staffing not started");
    expect(summary).toHaveTextContent("—Positions open");
    expect(summary).not.toHaveTextContent("unassigned");
    expect(screen.queryByTestId("open-position-icon")).not.toBeInTheDocument();
    expect(screen.queryByTestId("completed-staffing-icon")).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("replaces every total when the selected schedule changes", () => {
    const { rerender } = render(<ScheduleStaffingSummary {...defaultProps} filled={4} required={6} />);
    rerender(<ScheduleStaffingSummary {...defaultProps} serviceCount={2} filled={2} required={2} />);

    const summary = screen.getByRole("status", { name: "Schedule staffing summary" });
    expect(summary).toHaveTextContent(/2\s*Services/);
    expect(summary).toHaveTextContent("2 / 2");
    expect(summary).toHaveTextContent("0Positions open");
    expect(summary).not.toHaveTextContent("6");
  });

  it("avoids 0 / 0 progress when there are no positions or visible services", () => {
    const { rerender } = render(<ScheduleStaffingSummary {...defaultProps} serviceCount={1} filled={0} required={0} />);
    expect(screen.getByRole("status", { name: "Schedule staffing summary" })).toHaveTextContent("No positions required");
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Show .* (unassigned|declined|accepted|awaiting)/ })).not.toBeInTheDocument();

    rerender(<ScheduleStaffingSummary {...defaultProps} serviceCount={0} required={0} />);
    expect(screen.queryByRole("status", { name: "Schedule staffing summary" })).not.toBeInTheDocument();
  });
});
