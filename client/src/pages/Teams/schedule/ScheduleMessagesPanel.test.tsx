import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { NotificationIntent } from "../../../api/authTypes";
import { getNotificationIntents, getTeamScheduleEmailOperations } from "../../../api/auth";
import ScheduleMessagesPanel from "./ScheduleMessagesPanel";
import ScheduleReplacementInvitationForm from "./ScheduleReplacementInvitationForm";
import type { ScheduleCommunicationRecipient } from "./scheduleCommunicationModel";

jest.mock("../../../api/auth", () => ({
  ...jest.requireActual("../../../api/auth"),
  getNotificationIntents: jest.fn(),
  getTeamScheduleEmailOperations: jest.fn(),
}));

const mockedGetScheduleEmailOperations = jest.mocked(getTeamScheduleEmailOperations);
const mockedGetNotificationIntents = jest.mocked(getNotificationIntents);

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

const currentRecipient = (memberId: string, name: string): ScheduleCommunicationRecipient => {
  const assignment = {
    occurrenceId: "occurrence-1", cellKey: `${memberId}::0`, dateLabel: "Dec 6, 2026",
    occurrenceName: "Sunday service", positionName: "Worship", response: "pending" as const,
    coverage: null, shadowKind: null,
  };
  return {
    memberId, name, guest: false, assignments: [assignment], primaryAssignments: [assignment],
    responseCounts: { accepted: 0, pending: 1, declined: 0 }, acceptedEveryAssignment: false,
    hasPendingResponse: true, hasDeclinedResponse: false, contacted: false, notContacted: false,
    coverageUnclear: true, attention: false, attentionInformationIncomplete: true,
    communicationIssues: [], intents: [],
  };
};

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
};

describe("ScheduleMessagesPanel", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedGetScheduleEmailOperations.mockResolvedValue({ success: true, operations: [] });
    mockedGetNotificationIntents.mockResolvedValue({ success: true, intents: [], nextCursor: "", limit: 10 });
  });

  it("shows durable manual email status in the message center", async () => {
    mockedGetScheduleEmailOperations.mockResolvedValue({ success: true, operations: [{
      operationId: "operation-1", state: "pending", authorizedAt: "2026-12-06T12:00:00.000Z",
      updatedAt: "2026-12-06T12:00:01.000Z", completedAt: "", retryAt: "",
      progress: { total: 3, accepted: 1, alreadyCovered: 0, queued: 1, processing: 1,
        waitingToRetry: 0, suppressed: 0, failed: 0, needsReview: 0 },
      recipients: [{ memberId: "member-1", memberName: "Grace Rivera", status: "accepted" },
        { memberId: "member-2", memberName: "Jordan Lee", status: "queued" },
        { memberId: "member-3", memberName: "Casey Morgan", status: "processing" }],
    }] });
    render(<ScheduleMessagesPanel open onOpenChange={jest.fn()} churchId="church-1" scheduleId="schedule-1"
      showManualEmailOperationStatus recipients={[]} intents={[]} members={[]} publishedScheduleNotification={null}
      duplicateFirstNames={new Set()} counts={{ requested: 0, accepted: 0, delivered: 0, failed: 0, uncertain: 0,
        responded: 0, waiting: 0, optedOut: 0, emailAccepted: 0, emailPending: 0, emailNeedsReview: 0 }}
      loading={false} nextCursor="" sendingIntentId="" getVolunteerResponse={() => "waiting"}
      onSend={jest.fn()} onCloseInvitation={jest.fn()} onLoadOlder={jest.fn()} />);
    expect(await screen.findByText(/Manual schedule email · Queued/)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/1 accepted by the email provider · 1 queued · 1 in progress · 0 waiting to retry/);
    expect(screen.getByText(/Recipient status \(3\)/)).toBeInTheDocument();
  });

  it("filters current people and loads one recipient's recent history only when expanded", async () => {
    const user = userEvent.setup();
    const coveredAssignment: ScheduleCommunicationRecipient["assignments"][number] = {
      occurrenceId: "occurrence-1", cellKey: "position-1::0", dateLabel: "Dec 6, 2026",
      occurrenceName: "Sunday service", positionName: "Worship", response: "accepted", shadowKind: null,
      coverage: { memberId: "member-1", occurrenceId: "occurrence-1", cellKey: "position-1::0",
        coverageState: "covered", acceptedChannels: ["sms"], acceptedAt: "2026-12-01T12:00:00.000Z", deliveryStates: [] },
    };
    const pendingAssignment: ScheduleCommunicationRecipient["assignments"][number] = {
      ...coveredAssignment, occurrenceId: "occurrence-2", response: "pending",
      coverage: { ...coveredAssignment.coverage!, occurrenceId: "occurrence-2", coverageState: "not_contacted", acceptedChannels: [], acceptedAt: "" },
    };
    const declinedAssignment: ScheduleCommunicationRecipient["assignments"][number] = {
      ...coveredAssignment, occurrenceId: "occurrence-3", response: "declined",
      coverage: { ...coveredAssignment.coverage!, occurrenceId: "occurrence-3", coverageState: "not_contacted", acceptedChannels: [], acceptedAt: "" },
    };
    const grace: ScheduleCommunicationRecipient = {
      memberId: "member-1", name: "Grace Rivera", guest: false,
      assignments: [coveredAssignment, pendingAssignment, declinedAssignment],
      primaryAssignments: [coveredAssignment, pendingAssignment, declinedAssignment],
      responseCounts: { accepted: 1, pending: 1, declined: 1 }, acceptedEveryAssignment: false,
      hasPendingResponse: true, hasDeclinedResponse: true, contacted: true, notContacted: false,
      coverageUnclear: false, attention: true, attentionInformationIncomplete: false, communicationIssues: [], intents: [],
    };
    const jordan: ScheduleCommunicationRecipient = {
      ...grace, memberId: "member-2", name: "Jordan Lee",
      responseCounts: { accepted: 0, pending: 0, declined: 1 }, hasPendingResponse: false,
      hasDeclinedResponse: true, contacted: false,
      notContacted: true, attention: true,
      assignments: [{ ...coveredAssignment, occurrenceId: "occurrence-2", response: "declined",
        coverage: { ...coveredAssignment.coverage!, memberId: "member-2", occurrenceId: "occurrence-2", coverageState: "not_contacted", acceptedChannels: [], acceptedAt: "" } }],
      primaryAssignments: [{ ...coveredAssignment, occurrenceId: "occurrence-2", response: "declined",
        coverage: { ...coveredAssignment.coverage!, memberId: "member-2", occurrenceId: "occurrence-2", coverageState: "not_contacted", acceptedChannels: [], acceptedAt: "" } }],
    };
    const loadRecipientHistory = jest.fn(async () => ({
      intents: [intent({ intentId: "delivered-history", status: "sent", attemptStatus: "delivered" })],
      nextCursor: "older-history-cursor",
    }));
    const onOpenSendSchedule = jest.fn();
    render(<ScheduleMessagesPanel open onOpenChange={jest.fn()} churchId="church-1" scheduleId="schedule-1"
      scheduleName="December schedule" teamName="Worship" published recipients={[grace, jordan]}
      coverage={{ complete: true, rows: [] }} onOpenSendSchedule={onOpenSendSchedule}
      intents={[]} members={[]} publishedScheduleNotification={null} duplicateFirstNames={new Set()}
      counts={{ requested: 0, accepted: 0, delivered: 0, failed: 0, uncertain: 0, responded: 0, waiting: 0,
        optedOut: 0, emailAccepted: 0, emailPending: 0, emailNeedsReview: 0 }} loading={false} nextCursor=""
      sendingIntentId="" getVolunteerResponse={() => "waiting"} onSend={jest.fn()} onCloseInvitation={jest.fn()}
      onLoadOlder={jest.fn()} fetchRecipientHistory={loadRecipientHistory} />);

    expect(loadRecipientHistory).not.toHaveBeenCalled();
    expect(onOpenSendSchedule).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Send schedule" }));
    expect(onOpenSendSchedule).toHaveBeenCalledTimes(1);
    expect(within(screen.getByLabelText("Current schedule people counts")).getByText("2")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Declined any 2/ }));
    expect(screen.getByRole("button", { name: /Grace Rivera/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Jordan Lee/ })).toBeInTheDocument();
    await user.click(within(screen.getByRole("group", { name: "Filter current volunteers" }))
      .getByRole("button", { name: /Awaiting response 1/ }));
    expect(screen.getByRole("button", { name: /Grace Rivera/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Jordan Lee/ })).not.toBeInTheDocument();
    await user.click(within(screen.getByRole("group", { name: "Filter current volunteers" }))
      .getByRole("button", { name: /Not yet contacted 1/ }));
    expect(screen.getByRole("button", { name: /Jordan Lee/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Grace Rivera/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /All 2/ }));
    await user.type(screen.getByRole("textbox", { name: "Search current volunteers" }), "Grace");
    expect(screen.getByRole("button", { name: /Grace Rivera/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Jordan Lee/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Grace Rivera.*1 accepted · 1 pending · 1 declined/ })).toBeInTheDocument();
    await user.clear(screen.getByRole("textbox", { name: "Search current volunteers" }));
    await user.click(screen.getByRole("button", { name: /Grace Rivera/ }));
    expect(await screen.findByText(/Delivered by provider callback/)).toBeInTheDocument();
    expect(screen.getByText(/Showing 1 message for this volunteer/)).toBeInTheDocument();
    expect(loadRecipientHistory).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: /Grace Rivera/ }));
    await user.click(screen.getByRole("button", { name: /Grace Rivera/ }));
    expect(loadRecipientHistory).toHaveBeenCalledTimes(1);
    expect(onOpenSendSchedule).toHaveBeenCalledTimes(1);
  });

  it("keeps different recipients' history requests independent when the operator switches rows", async () => {
    const user = userEvent.setup();
    const grace = deferred<{ intents: NotificationIntent[]; nextCursor?: string }>();
    const jordan = deferred<{ intents: NotificationIntent[]; nextCursor?: string }>();
    const fetchRecipientHistory = jest.fn((memberId: string) => memberId === "grace" ? grace.promise : jordan.promise);
    render(<ScheduleMessagesPanel open onOpenChange={jest.fn()} recipients={[
      currentRecipient("grace", "Grace Rivera"), currentRecipient("jordan", "Jordan Lee"),
    ]} coverage={{ complete: false, issuesComplete: false, rows: [] }} intents={[]} members={[]}
      publishedScheduleNotification={null} duplicateFirstNames={new Set()}
      counts={{ requested: 0, accepted: 0, delivered: 0, failed: 0, uncertain: 0, responded: 0, waiting: 0,
        optedOut: 0, emailAccepted: 0, emailPending: 0, emailNeedsReview: 0 }} loading={false} nextCursor=""
      sendingIntentId="" getVolunteerResponse={() => "waiting"} onSend={jest.fn()} onCloseInvitation={jest.fn()}
      onLoadOlder={jest.fn()} fetchRecipientHistory={fetchRecipientHistory} />);

    await user.click(screen.getByRole("button", { name: /Grace Rivera/ }));
    await user.click(screen.getByRole("button", { name: /Grace Rivera/ }));
    await user.click(screen.getByRole("button", { name: /Jordan Lee/ }));
    await act(async () => {
      grace.resolve({ intents: [intent({ intentId: "grace-history", memberId: "grace", intentType: "upcoming_service_reminder", attemptStatus: "delivered" })] });
      jordan.resolve({ intents: [intent({ intentId: "jordan-history", memberId: "jordan", status: "failed" })] });
    });
    expect(await screen.findByText(/Assignment text.*Failed/)).toBeInTheDocument();
    expect(screen.queryByText(/Delivered by provider callback/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Jordan Lee/ }));
    await user.click(screen.getByRole("button", { name: /Grace Rivera/ }));
    expect(await screen.findByText(/Delivered by provider callback/)).toBeInTheDocument();
    expect(fetchRecipientHistory).toHaveBeenCalledTimes(2);
  });

  it("retires a pending recipient history request when the center closes", async () => {
    const user = userEvent.setup();
    const oldRequest = deferred<{ intents: NotificationIntent[]; nextCursor?: string }>();
    const currentRequest = deferred<{ intents: NotificationIntent[]; nextCursor?: string }>();
    const fetchRecipientHistory = jest.fn().mockReturnValueOnce(oldRequest.promise).mockReturnValueOnce(currentRequest.promise);
    const props = {
      onOpenChange: jest.fn(), recipients: [currentRecipient("grace", "Grace Rivera")],
      coverage: { complete: false, issuesComplete: false, rows: [] }, intents: [], members: [],
      publishedScheduleNotification: null, duplicateFirstNames: new Set<string>(),
      counts: { requested: 0, accepted: 0, delivered: 0, failed: 0, uncertain: 0, responded: 0, waiting: 0,
        optedOut: 0, emailAccepted: 0, emailPending: 0, emailNeedsReview: 0 }, loading: false, nextCursor: "",
      sendingIntentId: "", getVolunteerResponse: () => "waiting", onSend: jest.fn(), onCloseInvitation: jest.fn(),
      onLoadOlder: jest.fn(), fetchRecipientHistory,
    };
    const view = render(<ScheduleMessagesPanel open {...props} />);
    await user.click(screen.getByRole("button", { name: /Grace Rivera/ }));
    expect(fetchRecipientHistory).toHaveBeenCalledTimes(1);
    view.rerender(<ScheduleMessagesPanel open={false} {...props} />);
    await act(async () => { oldRequest.resolve({ intents: [intent({ intentId: "stale-history", memberId: "grace", attemptStatus: "delivered" })] }); });
    view.rerender(<ScheduleMessagesPanel open {...props} />);
    await user.click(screen.getByRole("button", { name: /Grace Rivera/ }));
    expect(fetchRecipientHistory).toHaveBeenCalledTimes(2);
    await act(async () => { currentRequest.resolve({ intents: [intent({ intentId: "fresh-history", memberId: "grace", status: "failed" })] }); });
    expect(await screen.findByText(/Assignment text.*Failed/)).toBeInTheDocument();
    expect(screen.queryByText(/Delivered by provider callback/)).not.toBeInTheDocument();
  });

  it("loads older recipient pages and refreshes the expanded person's history", async () => {
    const user = userEvent.setup();
    const fetchRecipientHistory = jest.fn()
      .mockResolvedValueOnce({ intents: [intent({ intentId: "recent-history", intentType: "assignment_notification",
        status: "sent", attemptStatus: "accepted", createdAt: "2026-12-06T12:00:00.000Z",
        updatedAt: "2026-12-06T12:00:00.000Z" })], nextCursor: "older-cursor" })
      .mockResolvedValueOnce({ intents: [intent({ intentId: "older-history", intentType: "schedule_change",
        createdAt: "2026-12-01T12:00:00.000Z", updatedAt: "2026-12-01T12:00:00.000Z" })] })
      .mockResolvedValueOnce({ intents: [intent({ intentId: "recent-history", status: "sent", attemptStatus: "delivered",
        createdAt: "2026-12-06T12:00:00.000Z", updatedAt: "2026-12-06T12:00:00.000Z" })], nextCursor: "ignored-new-page-cursor" });
    const onRefresh = jest.fn(async () => undefined);
    render(<ScheduleMessagesPanel open onOpenChange={jest.fn()} churchId="church-1" scheduleId="schedule-1"
      recipients={[currentRecipient("member-1", "Grace Rivera")]} coverage={{ complete: true, issuesComplete: true, rows: [] }}
      intents={[]} members={[]} publishedScheduleNotification={null} duplicateFirstNames={new Set()}
      counts={{ requested: 0, accepted: 0, delivered: 0, failed: 0, uncertain: 0, responded: 0, waiting: 0,
        optedOut: 0, emailAccepted: 0, emailPending: 0, emailNeedsReview: 0 }} loading={false} nextCursor=""
      sendingIntentId="" getVolunteerResponse={() => "waiting"} onSend={jest.fn()} onCloseInvitation={jest.fn()}
      onLoadOlder={jest.fn()} fetchRecipientHistory={fetchRecipientHistory} onRefresh={onRefresh} />);

    await user.click(screen.getByRole("button", { name: /Grace Rivera/ }));
    expect(await screen.findByText(/Assignment text/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show older messages" }));
    expect(fetchRecipientHistory).toHaveBeenNthCalledWith(2, "member-1", "older-cursor");
    expect(await screen.findByText(/Schedule change/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Refresh status" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(fetchRecipientHistory).toHaveBeenCalledTimes(3);
    expect(await screen.findByText(/Delivered by provider callback/)).toBeInTheDocument();
    expect(screen.getByText(/Schedule change/)).toBeInTheDocument();
    expect(screen.getByText(/Showing 2 messages for this volunteer/)).toBeInTheDocument();
  });

  it("refreshes expanded history after a schedule refresh failure and coalesces duplicate requests", async () => {
    const user = userEvent.setup();
    const refreshedHistory = deferred<{ intents: NotificationIntent[]; nextCursor?: string }>();
    const fetchRecipientHistory = jest.fn()
      .mockResolvedValueOnce({ intents: [intent({ intentId: "initial-history", status: "sent", attemptStatus: "delivered" })] })
      .mockReturnValueOnce(refreshedHistory.promise);
    const onRefresh = jest.fn().mockRejectedValue(new Error("coverage unavailable"));
    render(<ScheduleMessagesPanel open onOpenChange={jest.fn()} recipients={[currentRecipient("member-1", "Grace Rivera")]}
      coverage={{ complete: true, issuesComplete: true, rows: [] }} intents={[]} members={[]}
      publishedScheduleNotification={null} duplicateFirstNames={new Set()}
      counts={{ requested: 0, accepted: 0, delivered: 0, failed: 0, uncertain: 0, responded: 0, waiting: 0,
        optedOut: 0, emailAccepted: 0, emailPending: 0, emailNeedsReview: 0 }} loading={false} nextCursor=""
      sendingIntentId="" getVolunteerResponse={() => "waiting"} onSend={jest.fn()} onCloseInvitation={jest.fn()}
      onLoadOlder={jest.fn()} fetchRecipientHistory={fetchRecipientHistory} onRefresh={onRefresh} />);

    await user.click(screen.getByRole("button", { name: /Grace Rivera/ }));
    expect(await screen.findByText(/Delivered by provider callback/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Refresh status" }));
    await user.click(screen.getByRole("button", { name: "Refresh status" }));
    expect(onRefresh).toHaveBeenCalledTimes(2);
    expect(fetchRecipientHistory).toHaveBeenCalledTimes(2);
    await act(async () => {
      refreshedHistory.resolve({ intents: [intent({ intentId: "refreshed-history", status: "failed" })] });
    });
    expect(await screen.findByText(/Assignment text.*Failed/)).toBeInTheDocument();
  });

  it("keeps the last recipient messages visible after a failed refresh and retries successfully", async () => {
    const user = userEvent.setup();
    const fetchRecipientHistory = jest.fn()
      .mockResolvedValueOnce({ intents: [intent({ intentId: "last-successful-history", status: "sent", attemptStatus: "delivered" })] })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ intents: [intent({ intentId: "retried-history", status: "failed" })] });
    render(<ScheduleMessagesPanel open onOpenChange={jest.fn()} recipients={[currentRecipient("member-1", "Grace Rivera")]}
      coverage={{ complete: true, issuesComplete: true, rows: [] }} intents={[]} members={[]}
      publishedScheduleNotification={null} duplicateFirstNames={new Set()}
      counts={{ requested: 0, accepted: 0, delivered: 0, failed: 0, uncertain: 0, responded: 0, waiting: 0,
        optedOut: 0, emailAccepted: 0, emailPending: 0, emailNeedsReview: 0 }} loading={false} nextCursor=""
      sendingIntentId="" getVolunteerResponse={() => "waiting"} onSend={jest.fn()} onCloseInvitation={jest.fn()}
      onLoadOlder={jest.fn()} fetchRecipientHistory={fetchRecipientHistory} onRefresh={jest.fn()} />);

    await user.click(screen.getByRole("button", { name: /Grace Rivera/ }));
    expect(await screen.findByText(/Delivered by provider callback/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Refresh status" }));
    expect(await screen.findByText(/Message history could not be refreshed/)).toBeInTheDocument();
    expect(screen.getByText(/Delivered by provider callback/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText(/Assignment text.*Failed/)).toBeInTheDocument();
    expect(fetchRecipientHistory).toHaveBeenCalledTimes(3);
  });

  it("labels upcoming service reminders separately from assignment notifications and follow-ups", async () => {
    const user = userEvent.setup();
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

    await user.click(screen.getByText("Replacement invitations and full message history"));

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
    await user.click(screen.getByText("Replacement invitations and full message history"));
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

    await user.click(screen.getByText("Replacement invitations and full message history"));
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

    await user.click(screen.getByText("Replacement invitations and full message history"));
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

  it("shows skipped recipient reasons while prepared email waits for live eligibility checks", async () => {
    const user = userEvent.setup();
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

    await user.click(screen.getByText("Replacement invitations and full message history"));
    expect(screen.getByText("Initial schedule email is queued for 2 eligible volunteers; 1 skipped (1 other).")).toHaveTextContent(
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

    const publicationStatus = screen.getAllByRole("status")[0];
    expect(publicationStatus).toHaveTextContent("5 eligible of 6 recipients");
    expect(publicationStatus).toHaveTextContent(
      "1 failed (0 retryable); 1 uncertain (0 segments); 1 require review; 1 excluded",
    );
    expect(publicationStatus).toHaveTextContent("2 delivered");
    expect(publicationStatus).toHaveTextContent("Provider temporarily unavailable.");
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
