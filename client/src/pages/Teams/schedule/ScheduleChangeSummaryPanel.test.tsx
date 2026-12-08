import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  getTeamScheduleChangeDetails,
  getTeamScheduleChangeSummary,
} from "../../../api/auth";
import type {
  TeamScheduleChangeDetail,
  TeamScheduleChangeSummary,
} from "../../../api/authTypes";
import ScheduleChangeSummaryPanel from "./ScheduleChangeSummaryPanel";

jest.mock("../../../api/auth", () => ({
  getTeamScheduleChangeDetails: jest.fn(),
  getTeamScheduleChangeSummary: jest.fn(),
}));

const summary: TeamScheduleChangeSummary = {
  scheduleId: "schedule-a",
  churchId: "church-a",
  teamId: "team-a",
  baselineSource: "publication",
  baselineRevision: "2026-12-01T12:00:00.000Z",
  scheduleRevision: "2026-12-02T12:00:00.000Z",
  changeCount: 1,
  affectedVolunteerCount: 1,
  categoryCounts: {
    newAssignments: 1,
    removedAssignments: 0,
    reassignedSlots: 0,
    positionChanges: 0,
    positionNameChanges: 0,
    serviceChanges: 0,
  },
};

const detail: TeamScheduleChangeDetail = {
  changeId: "change-a",
  category: "assignment_added",
  occurrenceIdentity: "service-a@2026-12-13",
  affectedMemberIds: ["member-a"],
  affectedPeople: [{ memberId: "member-a", name: "James Williams" }],
  after: {
    occurrenceId: "service-a@2026-12-13",
    logicalOccurrenceId: "service-a@2026-12-13",
    serviceName: "Sunday Service",
    serviceDate: "2026-12-13",
    startsAt: "2026-12-13T15:00:00.000Z",
    cellKey: "camera::0",
    positionId: "camera",
    positionName: "Camera 1",
    memberId: "member-a",
    assignmentGeneration: "generation-a",
    communicationEvidence: [{
      state: "provider_accepted",
      channel: "email",
      acceptedAt: "2026-12-02T12:00:00.000Z",
      deliveryConfirmed: false,
    }],
  },
};

const props = {
  churchId: "church-a",
  scheduleId: "schedule-a",
  scheduleRevision: "2026-12-02T12:00:00.000Z",
  positionsRevision: "camera:Camera 1",
  serviceTimeZone: "UTC",
};

describe("ScheduleChangeSummaryPanel", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getTeamScheduleChangeSummary).mockResolvedValue({
      success: true,
      scheduleId: "schedule-a",
      scheduleRevision: props.scheduleRevision,
      state: "ready",
      summary,
    });
    jest.mocked(getTeamScheduleChangeDetails).mockResolvedValue({
      success: true,
      scheduleId: "schedule-a",
      scheduleRevision: props.scheduleRevision,
      state: "ready",
      summary,
      details: [detail],
      communicationEvidenceComplete: true,
    });
  });

  it("shows only a meaningful summary and opens read-only evidence details", async () => {
    render(<ScheduleChangeSummaryPanel {...props} />);

    expect(await screen.findByRole("heading", { name: "Schedule changes to review" })).toBeInTheDocument();
    expect(screen.getByText("1 meaningful difference · 1 volunteer affected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));

    expect(await screen.findByRole("heading", { name: "James Williams · Assignment added" })).toBeInTheDocument();
    expect(screen.getByText(/Camera 1/)).toBeInTheDocument();
    expect(screen.getByText(/Accepted by email provider/)).toBeInTheDocument();
    expect(screen.getByText("This view is read-only. It does not authorize or send messages.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /send/i })).not.toBeInTheDocument();
  });

  it("does not show zero counts when the summary request fails and allows retry", async () => {
    jest.mocked(getTeamScheduleChangeSummary)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ success: true, scheduleId: "schedule-a", scheduleRevision: props.scheduleRevision,
        state: "ready", summary });
    render(<ScheduleChangeSummaryPanel {...props} />);

    expect(await screen.findByText("Schedule changes could not be checked.")).toBeInTheDocument();
    expect(screen.queryByText(/0 meaningful/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { name: "Schedule changes to review" })).toBeInTheDocument();
  });

  it("ignores a stale response after switching schedules", async () => {
    let resolveFirst!: (response: Awaited<ReturnType<typeof getTeamScheduleChangeSummary>>) => void;
    jest.mocked(getTeamScheduleChangeSummary).mockImplementation((churchId: string, scheduleId: string) => {
      if (scheduleId === "schedule-a") return new Promise((resolve) => { resolveFirst = resolve; });
      return Promise.resolve({ success: true, scheduleId, scheduleRevision: "new-revision", state: "ready", summary: {
        ...summary, scheduleId, changeCount: 2, affectedVolunteerCount: 2,
      } });
    });
    const view = render(<ScheduleChangeSummaryPanel {...props} />);
    view.rerender(<ScheduleChangeSummaryPanel {...props} scheduleId="schedule-b" scheduleRevision="new-revision" />);
    expect(await screen.findByText("2 meaningful differences · 2 volunteers affected")).toBeInTheDocument();

    resolveFirst({ success: true, scheduleId: "schedule-a", scheduleRevision: props.scheduleRevision,
      state: "ready", summary });
    await screen.findByText("2 meaningful differences · 2 volunteers affected");
    expect(screen.queryByText("1 meaningful difference · 1 volunteer affected")).not.toBeInTheDocument();
  });

  it("renders no banner when there are no outstanding differences", async () => {
    jest.mocked(getTeamScheduleChangeSummary).mockResolvedValue({
      success: true,
      scheduleId: "schedule-a",
      scheduleRevision: props.scheduleRevision,
      state: "ready",
      summary: { ...summary, changeCount: 0, affectedVolunteerCount: 0 },
    });
    const { container } = render(<ScheduleChangeSummaryPanel {...props} />);
    await waitFor(() => expect(container.textContent).toBe("") );
    expect(screen.queryByRole("heading", { name: "Schedule changes to review" })).not.toBeInTheDocument();
  });
});
