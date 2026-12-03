import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { NotificationIntent } from "../../../api/authTypes";
import ScheduleMessagesPanel from "./ScheduleMessagesPanel";
import ScheduleReplacementInvitationForm from "./ScheduleReplacementInvitationForm";

const intent = (overrides: Partial<NotificationIntent>): NotificationIntent => ({
  intentId: "intent-assignment",
  churchId: "church-1",
  intentType: "assignment_notification",
  sourceType: "team_schedule",
  sourceId: "schedule-1",
  sourceVersion: "version-1",
  memberId: "member-1",
  occurrenceId: "occurrence-1",
  cellKey: "position-1",
  channel: "sms",
  status: "ready",
  createdAt: "2026-09-01T00:00:00.000Z",
  updatedAt: "2026-09-01T00:00:00.000Z",
  messagePreview: "You are scheduled this Sunday.",
  previewEligible: true,
  ...overrides,
});

describe("ScheduleMessagesPanel", () => {
  it("labels upcoming service reminders separately from assignment notifications and follow-ups", () => {
    const reminder = intent({
      intentId: "intent-upcoming-service-reminder",
      intentType: "upcoming_service_reminder",
      channel: "email",
      status: "sent",
      messagePreview: "Your upcoming service reminder",
    });
    render(<ScheduleMessagesPanel open onOpenChange={jest.fn()} intents={[reminder]} members={[]}
      publishedScheduleNotification={null} duplicateFirstNames={new Set()}
      counts={{ requested: 1, accepted: 1, delivered: 1, failed: 0, uncertain: 0, responded: 0,
        waiting: 0, optedOut: 0, emailAccepted: 1, emailPending: 0, emailNeedsReview: 0 }}
      loading={false} nextCursor="" sendingIntentId="" getVolunteerResponse={() => "accepted"}
      onSend={jest.fn()} onCloseInvitation={jest.fn()} onLoadOlder={jest.fn()} />);

    expect(screen.getByText(/Upcoming service reminder email/)).toBeInTheDocument();
    expect(screen.getByText("Your upcoming service reminder")).toBeInTheDocument();
  });

  it("prepares a selected replacement for review and exposes permission failures", async () => {
    const user = userEvent.setup();
    let rejectPreparation: (error: Error) => void = () => undefined;
    const onPrepare = jest.fn(() => new Promise<void>((resolve, reject) => { rejectPreparation = reject; }));
    const vacancy = { occurrenceId: "occ-1", cellKey: "camera::0", label: "Sunday · Camera", memberIds: ["candidate"] };
    render(<ScheduleMessagesPanel open onOpenChange={jest.fn()} intents={[]} members={[
      { memberId: "candidate", churchId: "church-1", firstName: "Rae", lastName: "Rivera", positionIds: ["camera"], blockoutDates: [] },
      { memberId: "unrelated", churchId: "church-1", firstName: "Other", lastName: "Team", positionIds: [], blockoutDates: [] },
    ]} publishedScheduleNotification={null} duplicateFirstNames={new Set()} counts={{ requested: 0, accepted: 0, delivered: 0, failed: 0, uncertain: 0, responded: 0, waiting: 0, optedOut: 0, emailAccepted: 0, emailPending: 0, emailNeedsReview: 0 }} loading={false} nextCursor="" sendingIntentId="" getVolunteerResponse={() => "waiting"} onSend={jest.fn()} onCloseInvitation={jest.fn()} onLoadOlder={jest.fn()} replacementVacancies={[vacancy]} onPrepareReplacement={onPrepare} />);
    await user.click(screen.getByText("Invite a replacement"));
    expect(screen.getByRole("button", { name: "Review replacement text message" })).toBeDisabled();
    await user.click(screen.getByRole("combobox", { name: /Vacant or declined assignment/ }));
    await user.click(screen.getByRole("option", { name: "Sunday · Camera" }));
    await user.click(screen.getByRole("combobox", { name: /Replacement volunteer/ }));
    expect(screen.queryByRole("option", { name: "Other Team" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "Rae" }));
    await user.click(screen.getByRole("button", { name: "Review replacement text message" }));
    expect(onPrepare).toHaveBeenCalledWith(vacancy, "candidate", "sms");
    expect(onPrepare).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Review replacement text message" })).toBeDisabled();
    await act(async () => { rejectPreparation(new Error("Teams edit access required")); });
    expect(screen.getByRole("alert")).toHaveTextContent("Teams edit access required");
    expect(screen.getByRole("button", { name: "Review replacement text message" })).toBeEnabled();
  });

  it("retires a pending preparation when the schedule form changes", async () => {
    const user = userEvent.setup();
    let rejectPreparation: (error: Error) => void = () => undefined;
    const onPrepare = jest.fn(() => new Promise<void>((resolve, reject) => { rejectPreparation = reject; }));
    const props = {
      vacancies: [{ occurrenceId: "occ-1", cellKey: "camera::0", label: "Sunday · Camera", memberIds: ["candidate"] }],
      members: [{ memberId: "candidate", churchId: "church-1", firstName: "Rae", lastName: "Rivera", positionIds: ["camera"], blockoutDates: [] }],
      duplicateFirstNames: new Set<string>(), onPrepare,
    };
    const view = render(<ScheduleReplacementInvitationForm key="church-1:schedule-1" {...props} />);
    await user.click(screen.getByText("Invite a replacement"));
    await user.click(screen.getByRole("combobox", { name: /Vacant or declined assignment/ }));
    await user.click(screen.getByRole("option", { name: "Sunday · Camera" }));
    await user.click(screen.getByRole("combobox", { name: /Replacement volunteer/ }));
    await user.click(screen.getByRole("option", { name: "Rae" }));
    await user.click(screen.getByRole("button", { name: "Review replacement text message" }));
    view.rerender(<ScheduleReplacementInvitationForm key="church-2:schedule-1" {...props} />);
    await act(async () => { rejectPreparation(new Error("Old church permission denied")); });
    await user.click(screen.getByText("Invite a replacement"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review replacement text message" })).toBeDisabled();
  });

  it("lets the leader prepare an email invitation with an accountless response link", async () => {
    const user = userEvent.setup();
    const onPrepare = jest.fn(async () => undefined);
    const vacancy = { occurrenceId: "occ-1", cellKey: "camera::0", label: "Sunday · Camera", memberIds: ["candidate"] };
    render(<ScheduleMessagesPanel open onOpenChange={jest.fn()} intents={[]} members={[
      { memberId: "candidate", churchId: "church-1", firstName: "Rae", lastName: "Rivera", positionIds: ["camera"], blockoutDates: [] },
    ]} publishedScheduleNotification={null} duplicateFirstNames={new Set()} counts={{ requested: 0, accepted: 0, delivered: 0, failed: 0, uncertain: 0, responded: 0, waiting: 0, optedOut: 0, emailAccepted: 0, emailPending: 0, emailNeedsReview: 0 }} loading={false} nextCursor="" sendingIntentId="" getVolunteerResponse={() => "waiting"} onSend={jest.fn()} onCloseInvitation={jest.fn()} onLoadOlder={jest.fn()} replacementVacancies={[vacancy]} onPrepareReplacement={onPrepare} />);

    await user.click(screen.getByText("Invite a replacement"));
    await user.click(screen.getByRole("combobox", { name: /Vacant or declined assignment/ }));
    await user.click(screen.getByRole("option", { name: "Sunday · Camera" }));
    await user.click(screen.getByRole("combobox", { name: /Replacement volunteer/ }));
    await user.click(screen.getByRole("option", { name: "Rae" }));
    await user.click(screen.getByRole("combobox", { name: /Send invitation by/ }));
    await user.click(screen.getByRole("option", { name: "Email with response link" }));
    await user.click(screen.getByRole("button", { name: "Review replacement email" }));

    expect(onPrepare).toHaveBeenCalledWith(vacancy, "candidate", "email");
  });

  it("shows status detail and keeps individual review actions available", async () => {
    const user = userEvent.setup();
    const assignmentIntent = intent({});
    const replacementIntent = intent({
      intentId: "intent-replacement",
      intentType: "replacement_request",
      status: "preview",
      messagePreview: "Can you serve this Sunday?",
    });
    const uncertainIntent = intent({
      intentId: "intent-uncertain",
      status: "unknown",
      attemptOutcome: "unknown",
      attemptStatus: "failed",
      previewEligible: false,
    });
    const onSend = jest.fn();
    const onCloseInvitation = jest.fn();
    const onLoadOlder = jest.fn();

    render(
      <ScheduleMessagesPanel
        open
        onOpenChange={jest.fn()}
        publishedScheduleNotification={null}
        intents={[assignmentIntent, replacementIntent, uncertainIntent]}
        members={[]}
        duplicateFirstNames={new Set()}
        counts={{ requested: 3, accepted: 1, delivered: 1, failed: 0, uncertain: 1, responded: 0, waiting: 3, optedOut: 0, emailAccepted: 0, emailPending: 0, emailNeedsReview: 0 }}
        loading={false}
        nextCursor="older"
        sendingIntentId=""
        getVolunteerResponse={() => "waiting"}
        onSend={onSend}
        onCloseInvitation={onCloseInvitation}
        onLoadOlder={onLoadOlder}
      />,
    );

    expect(screen.getByText("Sent 1")).toBeInTheDocument();
    expect(screen.getAllByText(/We couldn't confirm whether this text was sent/)).toHaveLength(2);
    expect(screen.getAllByText("You are scheduled this Sunday.")).toHaveLength(2);
    await user.click(screen.getAllByRole("button", { name: "Send text message" })[0]);
    await user.click(screen.getByRole("button", { name: "Close invitation" }));
    await user.click(screen.getByRole("button", { name: "Load older message history" }));

    expect(onSend).toHaveBeenCalledWith(assignmentIntent);
    expect(onCloseInvitation).toHaveBeenCalledWith(replacementIntent);
    expect(onLoadOlder).toHaveBeenCalledTimes(1);
  });

  it("shows skipped recipient reasons while prepared email waits for live eligibility checks", () => {
    const guestIntent = intent({
      intentId: "intent-guest-email",
      intentType: "schedule_assignment_email_notification",
      recipientType: "guest",
      channel: "email",
      status: "ready",
      preparationEligibility: "guest_assignment_unsupported",
      messagePreview: "",
    });
    render(
      <ScheduleMessagesPanel
        open
        onOpenChange={jest.fn()}
        publishedScheduleNotification={{
          enabled: true,
          published: true,
          actionState: "pending",
          result: { emailEligibleCount: 2, suppressedCount: 1 },
        }}
        intents={[guestIntent]}
        members={[]}
        duplicateFirstNames={new Set()}
        counts={{ requested: 1, accepted: 0, delivered: 0, failed: 0, uncertain: 0, responded: 0,
          waiting: 1, optedOut: 0, emailAccepted: 0, emailPending: 0, emailNeedsReview: 0 }}
        loading={false}
        nextCursor=""
        sendingIntentId=""
        getVolunteerResponse={() => "waiting"}
        onSend={jest.fn()}
        onCloseInvitation={jest.fn()}
        onLoadOlder={jest.fn()}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      "Initial schedule email is queued for 2 eligible volunteers; 1 skipped (1 other).",
    );
    expect(screen.getByText(/Eligibility check pending/)).toBeInTheDocument();
    expect(screen.getByText(/Guest assignments are not included in automatic schedule email/)).toBeInTheDocument();
    expect(screen.getByText(/Delivery checks current eligibility again before sending/)).toBeInTheDocument();
  });

  it("separates published SMS eligibility, failures, uncertainty, exclusions, and delivery", () => {
    render(
      <ScheduleMessagesPanel
        open
        onOpenChange={jest.fn()}
        publishedScheduleNotification={{
          enabled: true,
          channels: { email: false, sms: true },
          effectiveChannel: "sms",
          smsAuthorizationEnabled: true,
          smsServerGateEnabled: true,
          smsMessagingReady: true,
          published: true,
          actionState: "completed",
          result: {
            smsRecipientCount: 6,
            smsEligibleCount: 5,
            smsAcceptedCount: 3,
            smsDeliveredCount: 2,
            smsFailedCount: 1,
            smsUncertainCount: 1,
            smsReviewRequiredCount: 1,
            smsExcludedCount: 1,
            smsFailureReasons: ["Provider temporarily unavailable."],
          },
        }}
        intents={[]}
        members={[]}
        duplicateFirstNames={new Set()}
        counts={{ requested: 0, accepted: 0, delivered: 0, failed: 0, uncertain: 0, responded: 0,
          waiting: 0, optedOut: 0, emailAccepted: 0, emailPending: 0, emailNeedsReview: 0 }}
        loading={false}
        nextCursor=""
        sendingIntentId=""
        getVolunteerResponse={() => "waiting"}
        onSend={jest.fn()}
        onCloseInvitation={jest.fn()}
        onLoadOlder={jest.fn()}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent("5 eligible of 6 recipients");
    expect(screen.getByRole("status")).toHaveTextContent(
      "1 failed (0 retryable); 1 uncertain (0 segments); 1 require review; 1 excluded",
    );
    expect(screen.getByRole("status")).toHaveTextContent("2 delivered");
    expect(screen.getByRole("status")).toHaveTextContent("Provider temporarily unavailable.");
  });

  it("shows follow-up volunteer and assignment counts with their schedule status", () => {
    render(
      <ScheduleMessagesPanel
        open
        onOpenChange={jest.fn()}
        publishedScheduleNotification={{
          enabled: true,
          published: true,
          actionState: "completed",
          confirmationFollowUps: {
            enabled: true,
            eligibleAfterDays: 3,
            unansweredRecipientCount: 2,
            unansweredAssignmentCount: 4,
            queuedRecipientCount: 1,
            queuedAssignmentCount: 2,
            acceptedRecipientCount: 1,
            acceptedAssignmentCount: 2,
            suppressedRecipientCount: 1,
            suppressedAssignmentCount: 1,
            reviewRecipientCount: 0,
            reviewAssignmentCount: 0,
            nextEligibleAt: "2026-12-04T05:00:00.000Z",
          },
        }}
        intents={[]}
        members={[]}
        duplicateFirstNames={new Set()}
        counts={{ requested: 0, accepted: 0, delivered: 0, failed: 0, uncertain: 0, responded: 0,
          waiting: 0, optedOut: 0, emailAccepted: 0, emailPending: 0, emailNeedsReview: 0 }}
        loading={false}
        nextCursor=""
        sendingIntentId=""
        getVolunteerResponse={() => "waiting"}
        onSend={jest.fn()}
        onCloseInvitation={jest.fn()}
        onLoadOlder={jest.fn()}
      />,
    );

    expect(screen.getByText(/Confirmation follow-ups are enabled: 2 volunteers have 4 unanswered assignments/)).toBeInTheDocument();
    expect(screen.getByText(/1 volunteer queued \(2 assignments\); 1 email accepted by provider \(2 assignments\)/)).toBeInTheDocument();
    expect(screen.getByText(/Next follow-up eligible/)).toBeInTheDocument();
  });
});
