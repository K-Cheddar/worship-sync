import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TeamSchedule } from "../../../api/authTypes";
import { authorizeTeamScheduleEmail, getTeamScheduleEmailOperation, getTeamScheduleEmailOperations,
  reviewTeamScheduleEmail, type ScheduleEmailOperationStatus, type ScheduleEmailReview } from "../../../api/auth";
import ScheduleInitialEmailSendFlow from "./ScheduleInitialEmailSendFlow";
import { CurrentMemberIdentityProvider } from "../components/CurrentUserMemberIndicator";

jest.mock("../../../api/auth", () => ({
  authorizeTeamScheduleEmail: jest.fn(),
  getTeamScheduleEmailOperation: jest.fn(),
  getTeamScheduleEmailOperations: jest.fn(),
  reviewTeamScheduleEmail: jest.fn(),
}));

const mockedReview = jest.mocked(reviewTeamScheduleEmail);
const mockedAuthorize = jest.mocked(authorizeTeamScheduleEmail);
const mockedGetOperation = jest.mocked(getTeamScheduleEmailOperation);
const mockedGetOperations = jest.mocked(getTeamScheduleEmailOperations);

const schedule: TeamSchedule = {
  scheduleId: "schedule-1", churchId: "church-1", name: "October schedule", teamId: "team-1",
  serviceIds: ["service-1"], published: true,
  occurrences: [{ occurrenceId: "occurrence-1", serviceId: "service-1", name: "Sunday Service", startsAt: "2026-10-18T14:00:00.000Z" }],
  assignments: { "occurrence-1": { "position-1::0": { primaryMemberId: "alice" }, "position-2::0": { primaryMemberId: "bob" }, "position-3::0": { primaryMemberId: "carol" } } },
};

const recipient = (memberId: string, memberName: string, eligible = true): ScheduleEmailReview["recipients"][number] => ({
  memberId, memberName, eligible, reason: eligible ? "" : "Email notifications are turned off",
  assignmentCount: 1, totalAssignmentCount: 1, responseSummary: { accepted: 0, pending: 1, declined: 0 },
  assignments: [{ occurrenceId: "occurrence-1", serviceName: "Sunday Service", startsAt: "2026-10-18T14:00:00.000Z", positionName: "Keys" }],
});

const makeReview = (overrides: Partial<ScheduleEmailReview> = {}): ScheduleEmailReview => ({
  success: true, channelAvailable: true, unavailableReason: "",
  recipients: [recipient("alice", "Alice Able"), recipient("bob", "Bob Baker"), recipient("carol", "Carol Clark", false)],
  selectedMemberIds: ["alice", "bob"],
  counts: { assigned: 3, eligible: 2, selected: 2, selectedAssignments: 2, alreadyCovered: 0, emailUnavailable: 0, excluded: 1 },
  reviewToken: "short-lived-review-token",
  reviewExpiresAt: "2030-01-01T00:00:00.000Z",
  preview: { recipientMemberId: "alice", recipientName: "Alice Able", subject: "You are scheduled for Sunday Service",
    text: "Alice, you are scheduled for Sunday Service. Accept: [personal accept link]", assignmentCount: 1 },
  maxRecipientsPerAction: 200,
  ...overrides,
});

const makeOperation = (overrides: Partial<ScheduleEmailOperationStatus> = {}): ScheduleEmailOperationStatus => ({
  operationId: "operation-1", state: "completed", authorizedAt: "2026-12-06T12:00:00.000Z",
  updatedAt: "2026-12-06T12:00:01.000Z", completedAt: "2026-12-06T12:00:01.000Z", retryAt: "",
  progress: { total: 2, accepted: 2, alreadyCovered: 0, queued: 0, processing: 0, waitingToRetry: 0,
    suppressed: 0, failed: 0, needsReview: 0 },
  recipients: [{ memberId: "alice", memberName: "Alice Able", status: "accepted" },
    { memberId: "bob", memberName: "Bob Baker", status: "accepted" }],
  ...overrides,
});

const renderFlow = (canDispatch?: () => boolean) => {
  const onSent = jest.fn();
  const view = render(<CurrentMemberIdentityProvider memberId={null}>
    <ScheduleInitialEmailSendFlow churchId="church-1" schedule={schedule} scheduleName="October schedule"
      teamName="Worship" timeZone="America/New_York" canDispatch={canDispatch} onSent={onSent} />
  </CurrentMemberIdentityProvider>);
  return { onSent, unmount: view.unmount };
};

describe("ScheduleInitialEmailSendFlow", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedReview.mockResolvedValue(makeReview());
    mockedGetOperations.mockResolvedValue({ success: true, operations: [] });
    mockedAuthorize.mockResolvedValue({ success: true, operation: makeOperation() });
    mockedGetOperation.mockResolvedValue({ success: true, operation: makeOperation() });
  });

  it("reviews the selected audience and durably queues only after a separate explicit confirmation", async () => {
    const user = userEvent.setup();
    const { onSent } = renderFlow();
    const queuedOperation = makeOperation({ state: "pending", completedAt: "",
      progress: { total: 2, accepted: 0, alreadyCovered: 0, queued: 2, processing: 0, waitingToRetry: 0,
        suppressed: 0, failed: 0, needsReview: 0 },
      recipients: [{ memberId: "alice", memberName: "Alice Able", status: "queued" },
        { memberId: "bob", memberName: "Bob Baker", status: "queued" }] });
    mockedAuthorize.mockResolvedValue({ success: true, operation: queuedOperation });
    mockedGetOperations.mockResolvedValue({ success: true, operations: [queuedOperation] });
    mockedGetOperation.mockResolvedValue({ success: true, operation: queuedOperation });
    expect(await screen.findByRole("checkbox", { name: "Alice Able" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Bob Baker" })).toBeChecked();
    expect(screen.getByLabelText("Alice Able assignment responses")).toHaveTextContent("0 accepted · 1 awaiting · 0 declined");
    expect(screen.getByText(/Excluded volunteers \(1\)/)).toBeInTheDocument();
    expect(mockedAuthorize).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Review email" }));
    await waitFor(() => expect(mockedReview).toHaveBeenCalledWith("church-1", "schedule-1", ["alice", "bob"]));
    expect(await screen.findByText("Message preview for Alice Able")).toBeInTheDocument();
    expect(screen.getByText(/Personal response links are inserted/)).toBeInTheDocument();
    expect(screen.getByText("Subject: You are scheduled for Sunday Service")).toBeInTheDocument();
    expect(mockedAuthorize).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Back to recipients" }));
    expect(screen.getByRole("button", { name: "Review email" })).toBeInTheDocument();
    expect(mockedAuthorize).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Review email" }));
    await screen.findByText("Message preview for Alice Able");
    await user.click(screen.getByRole("button", { name: "Confirm and queue email" }));
    await waitFor(() => expect(mockedAuthorize).toHaveBeenCalledWith("church-1", "schedule-1", "short-lived-review-token"));
    expect(onSent).toHaveBeenCalledTimes(1);
    const emailFlow = screen.getByRole("region", { name: "Review schedule email" });
    expect(emailFlow).toHaveTextContent(/Schedule email status.*Queued/);
    expect(emailFlow).toHaveTextContent(/0 accepted by the email provider/);
    expect(emailFlow).toHaveTextContent(/Queued\s*2/);
    expect(emailFlow).toHaveTextContent(/Recipients\s*2/);
  });

  it("invalidates a review when the server returns a different eligible audience", async () => {
    const user = userEvent.setup();
    mockedReview.mockResolvedValueOnce(makeReview()).mockResolvedValueOnce(makeReview({ selectedMemberIds: ["alice"],
      counts: { assigned: 3, eligible: 1, selected: 1, selectedAssignments: 1, alreadyCovered: 0, emailUnavailable: 0, excluded: 2 } }));
    renderFlow();
    await screen.findByRole("checkbox", { name: "Alice Able" });
    await user.click(screen.getByRole("button", { name: "Review email" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Eligibility or assignment status changed/);
    expect(mockedAuthorize).not.toHaveBeenCalled();
  });

  it("does not send if the active schedule changed before confirmation", async () => {
    const user = userEvent.setup();
    renderFlow(() => false);
    await screen.findByRole("button", { name: "Review email" });
    await user.click(screen.getByRole("button", { name: "Review email" }));
    await screen.findByText("Message preview for Alice Able");
    await user.click(screen.getByRole("button", { name: "Confirm and queue email" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/active schedule changed/);
    expect(mockedAuthorize).not.toHaveBeenCalled();
  });

  it("reviews more than twelve recipients in one durable operation", async () => {
    const user = userEvent.setup();
    const recipients = Array.from({ length: 15 }, (_, index) => recipient(`member-${index}`, `Volunteer ${index + 1}`));
    const selectedMemberIds = recipients.map((row) => row.memberId).sort();
    const review = makeReview({ recipients, selectedMemberIds,
      counts: { assigned: 15, eligible: 15, selected: 15, selectedAssignments: 15, alreadyCovered: 0, emailUnavailable: 0, excluded: 0 } });
    mockedReview.mockResolvedValueOnce(review).mockResolvedValueOnce(review);
    renderFlow();
    expect(await screen.findByText(/15 selected/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Review email" }));
    await screen.findByText("Message preview for Alice Able");
    await waitFor(() => expect(mockedReview).toHaveBeenLastCalledWith("church-1", "schedule-1", selectedMemberIds));
    expect(screen.getByText(/Queue 15 emails/)).toBeInTheDocument();
  });

  it("pauses status polling while hidden and resumes when visible", async () => {
    jest.useFakeTimers();
    const originalVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    mockedGetOperations.mockResolvedValue({ success: true, operations: [makeOperation({ state: "pending", completedAt: "",
      progress: { total: 2, accepted: 0, alreadyCovered: 0, queued: 2, processing: 0, waitingToRetry: 0,
        suppressed: 0, failed: 0, needsReview: 0 },
      recipients: [{ memberId: "alice", memberName: "Alice Able", status: "queued" },
        { memberId: "bob", memberName: "Bob Baker", status: "queued" }] })] });
    const { unmount } = renderFlow();
    try {
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(mockedGetOperations).toHaveBeenCalledTimes(1);
      expect(mockedGetOperation).not.toHaveBeenCalled();
      await act(async () => { jest.advanceTimersByTime(60_000); });
      expect(mockedGetOperation).not.toHaveBeenCalled();

      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      await act(async () => { document.dispatchEvent(new Event("visibilitychange")); await Promise.resolve(); await Promise.resolve(); });
      expect(mockedGetOperation).toHaveBeenCalledTimes(1);
    } finally {
      unmount();
      if (originalVisibility) Object.defineProperty(document, "visibilityState", originalVisibility);
      else Reflect.deleteProperty(document, "visibilityState");
      jest.useRealTimers();
    }
  });

  it("disables a stale review and offers a fresh review", async () => {
    const user = userEvent.setup();
    mockedReview.mockResolvedValueOnce(makeReview()).mockResolvedValueOnce(makeReview({ reviewExpiresAt: "2020-01-01T00:00:00.000Z" }));
    renderFlow();
    await screen.findByRole("button", { name: "Review email" });
    await user.click(screen.getByRole("button", { name: "Review email" }));
    await screen.findByText("Message preview for Alice Able");
    expect(await screen.findByRole("button", { name: "Refresh review" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirm and queue email" })).toBeDisabled();
    expect(mockedAuthorize).not.toHaveBeenCalled();
  });
});
