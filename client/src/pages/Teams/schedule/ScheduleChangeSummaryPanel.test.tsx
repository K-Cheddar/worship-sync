import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  confirmTeamScheduleChangeReview,
  getTeamScheduleChangeOperation,
  getTeamScheduleChangeDetails,
  getTeamScheduleChangeOperations,
  getTeamScheduleChangeSummary,
  prepareTeamScheduleChangeReview,
} from "../../../api/auth";
import type { ScheduleEmailOperationStatus } from "../../../api/auth";
import type {
  TeamScheduleChangeAssignment,
  TeamScheduleChangePreparedReview,
  TeamScheduleChangeProposal,
  TeamScheduleChangeSummary,
} from "../../../api/authTypes";
import ScheduleChangeSummaryPanel from "./ScheduleChangeSummaryPanel";

jest.mock("../../../api/auth", () => ({
  confirmTeamScheduleChangeReview: jest.fn(),
  getTeamScheduleChangeOperation: jest.fn(),
  getTeamScheduleChangeDetails: jest.fn(),
  getTeamScheduleChangeOperations: jest.fn(),
  getTeamScheduleChangeSummary: jest.fn(),
  recoverTeamScheduleChangeOperation: jest.fn(),
  prepareTeamScheduleChangeReview: jest.fn(),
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
  categoryCounts: { newAssignments: 1, removedAssignments: 0, reassignedSlots: 0,
    positionChanges: 0, positionNameChanges: 0, serviceChanges: 0 },
};

const assignment: TeamScheduleChangeAssignment = {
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
};

const proposal: TeamScheduleChangeProposal = {
  memberId: "member-a",
  name: "James Williams",
  items: [{ differenceId: "difference-a", contentFingerprint: "fingerprint-a", kind: "initial_assignment",
    purpose: "schedule_initial_notification", previousAssignments: [], currentAssignments: [assignment],
    previousContentKnown: false, evidenceState: "no_matching_evidence", changeIds: ["change-a"], changeFingerprints: ["change-fingerprint-a"] }],
  changeIds: ["change-a"],
  changeFingerprints: ["change-fingerprint-a"],
  addressedChannels: [],
  evidenceState: "no_matching_evidence",
  channels: {
    email: { eligible: true, reason: "", destinationFingerprint: "destination-hash", eligibilityFingerprint: "eligibility-hash" },
    sms: { eligible: false, reason: "Text consent is needed for this phone number." },
  },
};

const prepared: TeamScheduleChangePreparedReview = {
  success: true,
  state: "prepared_review",
  messageSent: false,
  scheduleId: "schedule-a",
  channel: "email",
  selectedMemberIds: ["member-a"],
  selectedVolunteerCount: 1,
  selectedChangeCount: 1,
  reviewedAt: new Date().toISOString(),
  reviewExpiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
  reviewToken: "signed-review-token",
  previews: [{ memberId: "member-a", memberName: "James Williams", subject: "Your schedule has been updated",
    body: "Hello James,\n\nYour schedule has been updated.", itemCount: 1, evidenceState: "no_matching_evidence" }],
  note: "Confirm to authorize these schedule updates for delivery.",
};

const queuedOperation: ScheduleEmailOperationStatus = {
  operationId: "operation-a",
  state: "pending",
  authorizedAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  completedAt: "",
  retryAt: "",
  progress: { total: 1, accepted: 0, alreadyCovered: 0, queued: 1, processing: 0,
    waitingToRetry: 0, suppressed: 0, failed: 0, needsReview: 0 },
  recipients: [{ memberId: "member-a", memberName: "James Williams", status: "queued" }],
};

const props = { churchId: "church-a", scheduleId: "schedule-a", scheduleRevision: "2026-12-02T12:00:00.000Z",
  positionsRevision: "camera:Camera 1", serviceTimeZone: "UTC" };
const detailsResponse = (overrides = {}) => ({ success: true, scheduleId: "schedule-a",
  scheduleRevision: props.scheduleRevision, state: "ready" as const, summary,
  details: [], proposals: [proposal], blocked: [], addressed: [], proposalCount: 1,
  reviewUnavailableReason: "", reviewContextFingerprint: "a".repeat(64), communicationEvidenceComplete: true,
  ...overrides });

describe("ScheduleChangeSummaryPanel", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getTeamScheduleChangeSummary).mockResolvedValue({ success: true, scheduleId: "schedule-a",
      scheduleRevision: props.scheduleRevision, state: "ready", summary });
    jest.mocked(getTeamScheduleChangeDetails).mockResolvedValue(detailsResponse());
    jest.mocked(getTeamScheduleChangeOperations).mockResolvedValue({ success: true, operations: [] });
    jest.mocked(getTeamScheduleChangeOperation).mockResolvedValue({ success: true, operation: queuedOperation });
    jest.mocked(confirmTeamScheduleChangeReview).mockResolvedValue({ success: true, operation: queuedOperation });
    jest.mocked(prepareTeamScheduleChangeReview).mockResolvedValue(prepared);
  });

  it("shows saved-change context, selects a recipient, and prepares previews without sending", async () => {
    render(<ScheduleChangeSummaryPanel {...props} />);

    expect(await screen.findByRole("heading", { name: "Schedule updates" })).toBeInTheDocument();
    expect(await screen.findByText(/1 meaningful change since publication/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Review schedule updates" }));
    expect(await screen.findByText("James Williams")).toBeInTheDocument();
    expect(screen.getByText(/select volunteers to include all of their listed updates/i)).toBeInTheDocument();
    expect(screen.getByText(/Camera 1/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: "Include James Williams" }));
    fireEvent.click(screen.getByRole("button", { name: "Prepare review" }));
    await waitFor(() => expect(prepareTeamScheduleChangeReview).toHaveBeenCalledWith("church-a", "schedule-a", {
      channel: "email", memberIds: ["member-a"], reviewContextFingerprint: "a".repeat(64),
    }));
    expect(await screen.findByRole("heading", { name: "Review prepared" })).toBeInTheDocument();
    expect(screen.getByText(/Nothing has been sent/)).toBeInTheDocument();
    const confirm = screen.getByRole("button", { name: "Confirm email delivery" });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await waitFor(() => expect(confirmTeamScheduleChangeReview).toHaveBeenCalledWith(
      "church-a", "schedule-a", "signed-review-token"));
    expect(await screen.findByText("No confirmed delivery operations yet.")).toBeInTheDocument();
  });

  it("shows confirmed delivery progress and opens durable recipient outcomes", async () => {
    let authorized = false;
    jest.mocked(getTeamScheduleChangeOperations).mockImplementation(async () => ({
      success: true, operations: authorized ? [queuedOperation] : [],
    }));
    jest.mocked(confirmTeamScheduleChangeReview).mockImplementation(async () => {
      authorized = true;
      return { success: true, operation: queuedOperation };
    });
    render(<ScheduleChangeSummaryPanel {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Review schedule updates" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Include James Williams" }));
    fireEvent.click(screen.getByRole("button", { name: "Prepare review" }));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm email delivery" }));
    expect(await screen.findByText(/0 accepted/)).toBeInTheDocument();
    expect(screen.getByText(/1 pending/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Refresh outcomes" }));
    await waitFor(() => expect(getTeamScheduleChangeOperation).toHaveBeenCalledWith(
      "church-a", "schedule-a", "operation-a", true));
    expect((await screen.findAllByText("James Williams")).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/Queued/)).toBeInTheDocument();
    expect(getTeamScheduleChangeOperations).toHaveBeenCalledWith("church-a", "schedule-a");
  });

  it("clears a selected audience when switching channels and explains why", async () => {
    render(<ScheduleChangeSummaryPanel {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Review schedule updates" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Include James Williams" }));
    fireEvent.click(screen.getByRole("radio", { name: "Text message" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Selections were cleared because each review covers one channel.");
    expect(screen.getByText("Not available by text")).toBeInTheDocument();
    expect(screen.getByText("Text consent is needed for this phone number.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Prepare review" })).toBeDisabled();
  });

  it("ignores a prepared response after the leader changes channels", async () => {
    let resolvePrepare!: (response: TeamScheduleChangePreparedReview) => void;
    jest.mocked(prepareTeamScheduleChangeReview).mockImplementation(() => new Promise((resolve) => {
      resolvePrepare = resolve;
    }));
    render(<ScheduleChangeSummaryPanel {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Review schedule updates" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Include James Williams" }));
    fireEvent.click(screen.getByRole("button", { name: "Prepare review" }));
    await waitFor(() => expect(prepareTeamScheduleChangeReview).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("radio", { name: "Text message" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Selections were cleared because each review covers one channel.");
    await act(async () => {
      resolvePrepare(prepared);
      await Promise.resolve();
    });
    expect(screen.queryByRole("heading", { name: "Review prepared" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Prepare review" })).toBeDisabled();
  });

  it("ignores a prepared response after the review is refreshed", async () => {
    let resolvePrepare!: (response: TeamScheduleChangePreparedReview) => void;
    jest.mocked(prepareTeamScheduleChangeReview).mockImplementation(() => new Promise((resolve) => {
      resolvePrepare = resolve;
    }));
    render(<ScheduleChangeSummaryPanel {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Review schedule updates" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Include James Williams" }));
    fireEvent.click(screen.getByRole("button", { name: "Prepare review" }));
    await waitFor(() => expect(prepareTeamScheduleChangeReview).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(getTeamScheduleChangeDetails).toHaveBeenCalledTimes(2));
    await act(async () => {
      resolvePrepare(prepared);
      await Promise.resolve();
    });
    expect(screen.queryByRole("heading", { name: "Review prepared" })).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Include James Williams" })).toBeChecked();
  });

  it("shows incomplete evidence and does not offer review preparation", async () => {
    jest.mocked(getTeamScheduleChangeDetails).mockResolvedValue(detailsResponse({ communicationEvidenceComplete: false,
      proposals: [], reviewUnavailableReason: "Communication history is incomplete, so no update can be prepared safely." }));
    render(<ScheduleChangeSummaryPanel {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Review schedule updates" }));
    expect(await screen.findByText("Communication history is incomplete. No update review can be prepared safely.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Prepare review" })).not.toBeInTheDocument();
  });

  it("shows the entry point when factual changes are net zero", async () => {
    jest.mocked(getTeamScheduleChangeSummary).mockResolvedValue({ success: true, scheduleId: "schedule-a",
      scheduleRevision: props.scheduleRevision, state: "ready", summary: { ...summary, changeCount: 0,
        affectedVolunteerCount: 0 } });
    render(<ScheduleChangeSummaryPanel {...props} />);
    expect(await screen.findByText("Your changes are saved. Review who may need an update.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review schedule updates" })).toBeInTheDocument();
  });

  it("shows actionable and blocked communication evidence when factual changes are net zero", async () => {
    jest.mocked(getTeamScheduleChangeSummary).mockResolvedValue({ success: true, scheduleId: "schedule-a",
      scheduleRevision: props.scheduleRevision, state: "ready", summary: { ...summary, changeCount: 0,
        affectedVolunteerCount: 0 } });
    jest.mocked(getTeamScheduleChangeDetails).mockResolvedValue(detailsResponse({
      summary: { ...summary, changeCount: 0, affectedVolunteerCount: 0 }, details: [], proposals: [proposal],
      blocked: [{ memberId: "member-b", name: "Sam Rivera", state: "uncertain", items: [proposal.items[0]],
        pendingCommunications: [{ channel: "sms", state: "uncertain" }] },
        { memberId: "member-c", name: "Riley Chen", state: "investigation_required", items: [proposal.items[0]],
          pendingCommunications: [] }],
      proposalCount: 1,
    }));
    render(<ScheduleChangeSummaryPanel {...props} />);
    expect(await screen.findByText("Your changes are saved. Review who may need an update.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Review schedule updates" }));
    expect(await screen.findByText("Updates available for review")).toBeInTheDocument();
    expect(screen.getByText("James Williams")).toBeInTheDocument();
    expect(screen.getByText("Changes requiring attention")).toBeInTheDocument();
    expect(screen.getByText("Sam Rivera")).toBeInTheDocument();
    expect(screen.getByText(/delivery outcome needs review/i)).toBeInTheDocument();
    expect(screen.getByText("Removal details need review")).toBeInTheDocument();
    expect(screen.getByText(/Review the schedule history to identify the removed responsibility/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Prepare review" })).toBeDisabled();
  });

  it("shows a clear message when tracking is unavailable", async () => {
    jest.mocked(getTeamScheduleChangeSummary).mockResolvedValue({ success: true, scheduleId: "schedule-a",
      scheduleRevision: props.scheduleRevision, state: "tracking_unavailable", summary: null,
      trackingUnavailableReason: "This schedule is larger than the supported tracking limit." });
    jest.mocked(getTeamScheduleChangeDetails).mockResolvedValue(detailsResponse({ state: "tracking_unavailable",
      summary: null, details: [], proposals: [], reviewUnavailableReason: "This schedule is larger than the supported tracking limit.",
      trackingUnavailableReason: "This schedule is larger than the supported tracking limit." }));
    render(<ScheduleChangeSummaryPanel {...props} />);
    expect(await screen.findByText("This schedule is larger than the supported tracking limit.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Review schedule updates" }));
    expect(await screen.findByText("This schedule is larger than the supported tracking limit.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Prepare review" })).not.toBeInTheDocument();
  });

  it("ignores a stale summary response after switching schedules", async () => {
    let resolveFirst!: (response: Awaited<ReturnType<typeof getTeamScheduleChangeSummary>>) => void;
    jest.mocked(getTeamScheduleChangeSummary).mockImplementation((churchId: string, scheduleId: string) => {
      if (scheduleId === "schedule-a") return new Promise((resolve) => { resolveFirst = resolve; });
      return Promise.resolve({ success: true, scheduleId, scheduleRevision: "new-revision", state: "ready", summary: {
        ...summary, scheduleId, changeCount: 2, affectedVolunteerCount: 2,
      } });
    });
    const view = render(<ScheduleChangeSummaryPanel {...props} />);
    view.rerender(<ScheduleChangeSummaryPanel {...props} scheduleId="schedule-b" scheduleRevision="new-revision" />);
    expect(await screen.findByText(/2 meaningful changes since publication/)).toBeInTheDocument();
    resolveFirst({ success: true, scheduleId: "schedule-a", scheduleRevision: props.scheduleRevision,
      state: "ready", summary });
    await screen.findByText(/2 meaningful changes since publication/);
    expect(screen.queryByText(/1 meaningful change since publication/)).not.toBeInTheDocument();
  });

  it("retries summary loading after an error", async () => {
    jest.mocked(getTeamScheduleChangeSummary).mockRejectedValueOnce(new Error("offline"));
    render(<ScheduleChangeSummaryPanel {...props} />);
    expect(await screen.findByText("The summary could not be checked. You can still refresh the review.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText(/1 meaningful change since publication/)).toBeInTheDocument();
  });
});
