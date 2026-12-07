import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TeamSchedule } from "../../../api/authTypes";
import { reviewTeamScheduleEmail, sendTeamSchedule, type ScheduleEmailReview } from "../../../api/auth";
import ScheduleInitialEmailSendFlow from "./ScheduleInitialEmailSendFlow";
import { CurrentMemberIdentityProvider } from "../components/CurrentUserMemberIndicator";

jest.mock("../../../api/auth", () => ({
  reviewTeamScheduleEmail: jest.fn(),
  sendTeamSchedule: jest.fn(),
}));

const mockedReview = jest.mocked(reviewTeamScheduleEmail);
const mockedSend = jest.mocked(sendTeamSchedule);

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
  preview: { recipientMemberId: "alice", recipientName: "Alice Able", subject: "You are scheduled for Sunday Service",
    text: "Alice, you are scheduled for Sunday Service. Accept: [personal accept link]", assignmentCount: 1 },
  maxRecipientsPerAction: 12,
  ...overrides,
});

const renderFlow = (canDispatch?: () => boolean) => {
  const onSent = jest.fn();
  render(<CurrentMemberIdentityProvider memberId={null}>
    <ScheduleInitialEmailSendFlow churchId="church-1" schedule={schedule} scheduleName="October schedule"
      teamName="Worship" timeZone="America/New_York" canDispatch={canDispatch} onSent={onSent} />
  </CurrentMemberIdentityProvider>);
  return { onSent };
};

describe("ScheduleInitialEmailSendFlow", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedReview.mockResolvedValue(makeReview());
    mockedSend.mockResolvedValue({ success: true, sentAt: "2026-12-06T12:00:00.000Z", notified: 2, alreadyNotified: 0,
      alreadyNotifiedRecipientCount: 0, eligibleRecipientCount: 2, preferenceSkippedRecipientCount: 0,
      unreachableRecipientCount: 0, pendingCount: 0, reviewRequiredCount: 0, failedCount: 0, unreachableMemberIds: [] });
  });

  it("reviews the selected audience and requires a separate explicit send confirmation", async () => {
    const user = userEvent.setup();
    const { onSent } = renderFlow();
    expect(await screen.findByRole("checkbox", { name: "Alice Able" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Bob Baker" })).toBeChecked();
    expect(screen.getByLabelText("Alice Able assignment responses")).toHaveTextContent("0 accepted · 1 awaiting · 0 declined");
    expect(screen.getByText(/Excluded volunteers \(1\)/)).toBeInTheDocument();
    expect(mockedSend).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Review email" }));
    await waitFor(() => expect(mockedReview).toHaveBeenCalledWith("church-1", "schedule-1", ["alice", "bob"]));
    expect(await screen.findByText("Message preview for Alice Able")).toBeInTheDocument();
    expect(screen.getByText(/Personal response links are inserted/)).toBeInTheDocument();
    expect(screen.getByText("Subject: You are scheduled for Sunday Service")).toBeInTheDocument();
    expect(mockedSend).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Back to recipients" }));
    expect(screen.getByRole("button", { name: "Review email" })).toBeInTheDocument();
    expect(mockedSend).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Review email" }));
    await screen.findByText("Message preview for Alice Able");
    await user.click(screen.getByRole("button", { name: "Confirm and send email" }));
    await waitFor(() => expect(mockedSend).toHaveBeenCalledWith("church-1", "schedule-1", "short-lived-review-token"));
    expect(onSent).toHaveBeenCalledTimes(1);
    const emailFlow = screen.getByRole("region", { name: "Review schedule email" });
    expect(emailFlow).toHaveTextContent(/2 emails were accepted by the email provider/);
    expect(emailFlow).toHaveTextContent(/Eligible recipients\s*2/);
  });

  it("invalidates a review when the server returns a different eligible audience", async () => {
    const user = userEvent.setup();
    mockedReview.mockResolvedValueOnce(makeReview()).mockResolvedValueOnce(makeReview({ selectedMemberIds: ["alice"],
      counts: { assigned: 3, eligible: 1, selected: 1, selectedAssignments: 1, alreadyCovered: 0, emailUnavailable: 0, excluded: 2 } }));
    renderFlow();
    await screen.findByRole("checkbox", { name: "Alice Able" });
    await user.click(screen.getByRole("button", { name: "Review email" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Eligibility or assignment status changed/);
    expect(mockedSend).not.toHaveBeenCalled();
  });

  it("does not send if the active schedule changed before confirmation", async () => {
    const user = userEvent.setup();
    renderFlow(() => false);
    await screen.findByRole("button", { name: "Review email" });
    await user.click(screen.getByRole("button", { name: "Review email" }));
    await screen.findByText("Message preview for Alice Able");
    await user.click(screen.getByRole("button", { name: "Confirm and send email" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/active schedule changed/);
    expect(mockedSend).not.toHaveBeenCalled();
  });
});
