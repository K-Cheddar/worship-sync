import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import SchedulePublicationReview from "./SchedulePublicationReview";
import type { PublishedScheduleNotificationStatus } from "../../../api/authTypes";

const reviewStatus = (
  overrides: Partial<PublishedScheduleNotificationStatus> = {},
): PublishedScheduleNotificationStatus => ({
  enabled: true,
  channels: { email: true, sms: false },
  effectiveChannel: "email",
  effectiveChannelSource: "church",
  emailServerGateEnabled: true,
  emailProviderReady: true,
  smsServerGateEnabled: true,
  smsMessagingReady: true,
  published: false,
  actionState: "",
  publicationReviewRevision: {
    churchId: "church-1",
    teamId: "team-main",
    scheduleId: "schedule-july",
    scheduleUpdatedAt: "2026-12-01T12:00:00.000Z",
    churchSettingsRevision: 3,
    teamSettingsRevision: 0,
    channelSettingsRevision: 2,
    smsAuthorizationRevision: 0,
    messagingConfigRevision: 1,
    reviewedAt: "2026-12-01T12:01:00.000Z",
    hasExistingAction: false,
    configuredChannels: { email: true, sms: false },
    willQueueChannels: { email: true, sms: false },
  },
  ...overrides,
});

const makeProps = (overrides: Partial<ComponentProps<typeof SchedulePublicationReview>> = {}) => ({
  open: true,
  mode: "publish" as const,
  published: false,
  teamName: "Worship Team",
  scheduleName: "December Schedule",
  serviceDates: ["2026-12-06", "2026-12-13"],
  filledPositions: 7,
  requiredPositions: 8,
  scheduledVolunteerCount: 6,
  notificationStatus: reviewStatus(),
  onClose: jest.fn(),
  onConfirm: jest.fn(),
  onRetry: jest.fn(),
  onReviewMessages: jest.fn(),
  ...overrides,
});

describe("SchedulePublicationReview", () => {
  it("summarizes the schedule and inherited email setting before queueing", () => {
    render(<SchedulePublicationReview {...makeProps()} />);

    expect(screen.getByRole("dialog", { name: "Review before publishing" })).toBeInTheDocument();
    expect(screen.getByText("Worship Team")).toBeInTheDocument();
    expect(screen.getByText("December Schedule")).toBeInTheDocument();
    expect(screen.getByText("Dec 6, 2026 · Dec 13, 2026")).toBeInTheDocument();
    expect(screen.getByText("7 of 8")).toBeInTheDocument();
    expect(screen.getByText("1")).toBeInTheDocument();
    expect(screen.getByText("6")).toBeInTheDocument();
    expect(screen.getByText(/Email selected · Inherited from church defaults/)).toBeInTheDocument();
    expect(screen.getByText(/Configured channels: Email\. Durable notification work queued on publication: email/i)).toBeInTheDocument();
    expect(screen.getByText("Email: Ready for delivery")).toBeInTheDocument();
    expect(screen.getByText(/Missing contact details, account preferences, or text consent can exclude people/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish & queue email" })).toBeEnabled();
    expect(screen.getByText(/A queued notification isn't proof that a message was accepted by a provider or delivered/)).toBeInTheDocument();
  });

  it("blocks publication until current settings can be checked and offers a retry", async () => {
    const user = userEvent.setup();
    const onRetry = jest.fn();
    render(<SchedulePublicationReview {...makeProps({ notificationStatus: null, error: "Current notification settings couldn't be checked.", onRetry })} />);

    expect(screen.getByRole("alert")).toHaveTextContent("Current notification settings couldn't be checked");
    expect(screen.getByRole("button", { name: "Publish schedule" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Retry settings check" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("explains an unavailable selected channel without presenting it as queued", () => {
    const status = reviewStatus({
      channels: { email: false, sms: true },
      effectiveChannel: "sms",
      smsServerGateEnabled: false,
      publicationReviewRevision: {
        ...reviewStatus().publicationReviewRevision!,
        configuredChannels: { email: false, sms: true },
        willQueueChannels: { email: false, sms: false },
      },
    });
    render(<SchedulePublicationReview {...makeProps({ notificationStatus: status })} />);

    expect(screen.getByText(/Text message selected · Inherited from church defaults/)).toBeInTheDocument();
    expect(screen.getByText("Text message: Temporarily unavailable")).toBeInTheDocument();
    expect(screen.getByText(/Durable notification work queued on publication: none/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish schedule" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /queue text/i })).not.toBeInTheDocument();
  });

  it("states the visibility and data effects before unpublishing", () => {
    render(<SchedulePublicationReview {...makeProps({ mode: "unpublish", published: true })} />);

    expect(screen.getByRole("dialog", { name: "Unpublish schedule?" })).toBeInTheDocument();
    expect(screen.getByText(/will no longer be visible to volunteers, and its view-only link will stop working/i)).toBeInTheDocument();
    expect(screen.getByText(/Queued automatic notifications may be canceled/i)).toBeInTheDocument();
    expect(screen.getByText(/Assignments, responses, and notification history will stay saved/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Unpublish schedule" })).toBeEnabled();
  });

  it("shows the publication queue result without claiming that a message was delivered", async () => {
    const user = userEvent.setup();
    const props = makeProps({
      published: true,
      publicationOutcome: {
        queued: true,
        existing: false,
        effectiveChannel: "email",
        source: "church",
        channels: { email: true, sms: false },
        actionState: "pending",
        reason: "queued",
      },
    });
    render(<SchedulePublicationReview {...props} />);

    expect(screen.getByRole("status", { name: "Publication result" })).toHaveTextContent("Automatic email notifications were queued.");
    expect(screen.getByText(/Queued does not mean provider accepted or delivered/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Review messages" }));
    expect(props.onReviewMessages).toHaveBeenCalledTimes(1);
  });

  it("warns when a selected channel was not included in the queued action", () => {
    render(<SchedulePublicationReview {...makeProps({
      published: true,
      notificationStatus: reviewStatus({
        effectiveChannel: "both",
        smsMessagingReady: false,
      }),
      publicationOutcome: {
        queued: true,
        existing: false,
        effectiveChannel: "both",
        source: "team",
        channels: { email: true, sms: false },
        actionState: "pending",
        reason: "queued",
      },
    })} />);

    expect(screen.getByRole("status", { name: "Publication result" })).toHaveTextContent(/Automatic email notifications were queued/);
    expect(screen.getByRole("status", { name: "Publication result" })).toHaveTextContent(/A selected channel was not queued/);
  });

  it("keeps queued work separate from temporary provider readiness", () => {
    const status = reviewStatus({
      emailProviderReady: false,
      publicationReviewRevision: {
        ...reviewStatus().publicationReviewRevision!,
        willQueueChannels: { email: true, sms: false },
      },
    });
    render(<SchedulePublicationReview {...makeProps({ notificationStatus: status })} />);

    expect(screen.getByText(/Configured channels: Email\. Durable notification work queued on publication: email/i)).toBeInTheDocument();
    expect(screen.getByText("Email: Email setup is needed; queued work will remain saved")).toBeInTheDocument();
    expect(screen.getByText(/Recipient eligibility is checked when notification work runs/)).toBeInTheDocument();
    expect(screen.getByText(/Delivery readiness is separate from queueing/)).toBeInTheDocument();
  });

  it("offers a retry control when channel readiness cannot be confirmed", async () => {
    const user = userEvent.setup();
    const onRetry = jest.fn();
    const status = reviewStatus({ emailProviderReady: undefined });
    delete status.publicationReviewRevision;
    render(<SchedulePublicationReview {...makeProps({ notificationStatus: status, onRetry })} />);

    await user.click(screen.getByRole("button", { name: "Retry settings check" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("offers a retry control when notification settings are missing", async () => {
    const user = userEvent.setup();
    const onRetry = jest.fn();
    render(<SchedulePublicationReview {...makeProps({ notificationStatus: null, onRetry })} />);

    await user.click(screen.getByRole("button", { name: "Retry settings check" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("reports a retryable publication action as waiting to retry rather than unavailable", () => {
    render(<SchedulePublicationReview {...makeProps({
      published: true,
      notificationStatus: reviewStatus({ actionState: "retryable_failure", emailProviderReady: false }),
      publicationOutcome: {
        queued: true,
        existing: false,
        effectiveChannel: "email",
        source: "church",
        channels: { email: true, sms: false },
        actionState: "retryable_failure",
        reason: "queued",
      },
    })} />);

    const result = screen.getByRole("status", { name: "Publication result" });
    expect(result).toHaveTextContent(/queued and waiting to retry/i);
    expect(result).not.toHaveTextContent(/channel is currently unavailable/i);
  });

  it("keeps a published view-only link selectable for manual copy", () => {
    const onReviewMessages = jest.fn();
    render(<SchedulePublicationReview {...makeProps({
      mode: "copy-link",
      published: true,
      publicUrl: "https://example.test/schedule/example-token",
      notificationStatus: reviewStatus({ published: true, actionState: "pending" }),
      onReviewMessages,
    })} />);

    expect(screen.getByRole("textbox", { name: "View-only schedule link" })).toHaveValue("https://example.test/schedule/example-token");
    expect(screen.getByRole("status", { name: "Notification status" })).toHaveTextContent(/Queueing doesn't mean a message was accepted or delivered/);
    expect(screen.getByRole("button", { name: "Review messages" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy link" })).toBeEnabled();
  });
});
