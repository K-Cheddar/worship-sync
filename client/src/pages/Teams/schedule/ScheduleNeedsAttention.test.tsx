import userEvent from "@testing-library/user-event";
import { render, screen } from "@testing-library/react";
import type { TeamRosterMember } from "../../../api/authTypes";
import ScheduleNeedsAttention, { type ScheduleNeedsAttentionItem } from "./ScheduleNeedsAttention";

const member: TeamRosterMember = {
  memberId: "candidate",
  churchId: "church-1",
  firstName: "Alex",
  lastName: "Volunteer",
  positionIds: ["camera"],
  blockoutDates: [],
};

const localDateParts = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
}).formatToParts(new Date());
const todayParts = Object.fromEntries(localDateParts.map((part) => [part.type, part.value]));
const threeWeeksAgo = new Date(Date.UTC(
  Number(todayParts.year),
  Number(todayParts.month) - 1,
  Number(todayParts.day) - 21,
)).toISOString().slice(0, 10);

const candidate: ScheduleNeedsAttentionItem["candidates"][number] = {
  member,
  availabilityAnswer: undefined,
  lastServedDate: threeWeeksAgo,
  assignmentCount: 1,
  servingFrequencyTargetReached: false,
  desiresPosition: true,
  recommendationEligible: true,
  manualAssignmentAllowed: true,
  issue: "",
};

const availableEmailOnly = {
  email: { status: "available", reason: "Email is available now." },
  sms: { status: "missing_consent", reason: "Consent is not recorded for this number." },
} as const;

const item: ScheduleNeedsAttentionItem = {
  occurrence: {
    occurrenceId: "group:sunday@2026-12-13",
    serviceId: "service-1",
    serviceIds: ["service-1", "service-2"],
    groupId: "sunday",
    name: "Sunday Gathering",
    startsAt: "2026-12-13T15:00:00.000Z",
  },
  column: {
    columnKey: "camera::0",
    position: { positionId: "camera", name: "Camera" },
    positionId: "camera",
    slot: 0,
    totalSlots: 1,
    label: "Camera",
  },
  holderId: "declined-member",
  replacementInvitation: null,
  candidates: [candidate],
  reviewOnlyCandidates: [],
  candidatesLoading: false,
  candidateError: "",
  communicationEligibilityState: "idle",
  communicationEligibilityScopeKey: "scope-a",
  communicationEligibilityByMemberId: {},
  communicationEligibilityError: "",
  preparingReplacementAction: "",
};

const renderAttention = (
  overrides: Partial<ScheduleNeedsAttentionItem> = {},
  handlers: {
    onReviewCandidates?: jest.Mock;
    onAssignCandidate?: jest.Mock;
    onPrepareInvitation?: jest.Mock;
    onCheckCommunicationEligibility?: jest.Mock;
  } = {},
) => render(
  <ScheduleNeedsAttention
    items={[{ ...item, ...overrides }]}
    teamName="Media"
    members={[{ ...member, memberId: "declined-member", firstName: "Jordan", lastName: "Lee" }]}
    duplicateFirstNames={new Set()}
    serviceTimeZone="America/New_York"
    invitationStatusLoaded
    onReviewCandidates={handlers.onReviewCandidates || jest.fn()}
    onAssignCandidate={handlers.onAssignCandidate || jest.fn()}
    onPrepareInvitation={handlers.onPrepareInvitation || jest.fn()}
    onCheckCommunicationEligibility={handlers.onCheckCommunicationEligibility || jest.fn()}
  />,
);

describe("ScheduleNeedsAttention", () => {
  it("shows church-local vacancy details and keeps candidate review separate from assignment or invitation actions", async () => {
    const user = userEvent.setup();
    const onReviewCandidates = jest.fn();
    const onAssignCandidate = jest.fn();
    const onPrepareInvitation = jest.fn();
    const onCheckCommunicationEligibility = jest.fn();
    renderAttention({}, { onReviewCandidates, onAssignCandidate, onPrepareInvitation, onCheckCommunicationEligibility });

    expect(screen.getByText(/Sunday Gathering · Sun, Dec 13, 2026, 10:00 AM EST/)).toBeInTheDocument();
    expect(screen.getByText(/Media · Camera · Jordan declined/)).toBeInTheDocument();
    expect(screen.getByText(/no replacement invitation prepared/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Review candidates" }));
    expect(onReviewCandidates).toHaveBeenCalledWith(expect.objectContaining({ holderId: "declined-member" }));
    expect(onCheckCommunicationEligibility).toHaveBeenCalledWith(expect.anything(), ["candidate"]);
    expect(screen.getByText("1. Alex")).toBeInTheDocument();
    expect(screen.getByText(/Availability not provided/)).toBeInTheDocument();
    expect(screen.getByText(/Last served 3 weeks ago/)).toBeInTheDocument();
    expect(screen.getByText(/Email not checked · Text not checked/)).toBeInTheDocument();
    expect(onAssignCandidate).not.toHaveBeenCalled();
    expect(onPrepareInvitation).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Choose for assignment" }));
    expect(onAssignCandidate).toHaveBeenCalledWith(expect.anything(), "candidate", expect.any(HTMLButtonElement));
    expect(onPrepareInvitation).not.toHaveBeenCalled();
  });

  it("offers only the channel currently available and requires an explicit channel action", async () => {
    const user = userEvent.setup();
    const onPrepareInvitation = jest.fn();
    renderAttention({
      communicationEligibilityState: "loaded",
      communicationEligibilityByMemberId: { candidate: availableEmailOnly },
    }, { onPrepareInvitation });

    await user.click(screen.getByRole("button", { name: "Review candidates" }));
    expect(screen.getByText(/Email available · Text: Consent is not recorded/)).toBeInTheDocument();
    const emailButton = screen.getByRole("button", { name: "Prepare email invitation" });
    const textButton = screen.getByRole("button", { name: "Prepare text invitation" });
    expect(emailButton).toBeEnabled();
    expect(textButton).toBeDisabled();
    expect(onPrepareInvitation).not.toHaveBeenCalled();

    await user.click(emailButton);
    expect(onPrepareInvitation).toHaveBeenCalledWith(expect.anything(), "candidate", "email");
  });

  it("keeps manual assignment available when both invitation channels are unavailable", async () => {
    const user = userEvent.setup();
    const assignmentCandidate = {
      email: { status: "channel_unavailable", reason: "Email is turned off." },
      sms: { status: "consent_withdrawn", reason: "Consent was withdrawn." },
    } as const;
    const onAssignCandidate = jest.fn();
    renderAttention({
      communicationEligibilityState: "loaded",
      communicationEligibilityByMemberId: { candidate: assignmentCandidate },
    }, { onAssignCandidate });

    await user.click(screen.getByRole("button", { name: "Review candidates" }));
    expect(screen.getByText(/Consent was withdrawn/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Prepare email invitation" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Prepare text invitation" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Choose for assignment" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Choose for assignment" }));
    expect(onAssignCandidate).toHaveBeenCalledWith(expect.anything(), "candidate", expect.any(HTMLButtonElement));
  });

  it("shows an unavailable candidate as review-only and preserves the picker confirmation path", async () => {
    const user = userEvent.setup();
    const unavailableCandidate = {
      ...candidate,
      availabilityAnswer: "unavailable" as const,
      recommendationEligible: false,
      issue: "Marked unavailable for this service",
    };
    const onAssignCandidate = jest.fn();
    renderAttention({ candidates: [], reviewOnlyCandidates: [unavailableCandidate] }, { onAssignCandidate });

    await user.click(screen.getByRole("button", { name: "Review candidates" }));
    expect(screen.getByText("Needs review before assignment")).toBeInTheDocument();
    expect(screen.getByText(/Marked unavailable for this service/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Review assignment" }));
    expect(onAssignCandidate).toHaveBeenCalledWith(expect.anything(), "candidate", expect.any(HTMLButtonElement));
  });

  it("keeps a current invitation protected and presents an empty candidate state", async () => {
    const user = userEvent.setup();
    const active = {
      ...item,
      replacementInvitation: {
        intentId: "invite",
        churchId: "church-1",
        intentType: "replacement_request",
        sourceType: "team_schedule",
        sourceId: "schedule-1",
        sourceVersion: "",
        memberId: "candidate",
        occurrenceId: item.occurrence.occurrenceId,
        cellKey: item.column.columnKey,
        channel: "sms",
        status: "unknown",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      } as ScheduleNeedsAttentionItem["replacementInvitation"],
      communicationEligibilityState: "loaded" as const,
      communicationEligibilityByMemberId: { candidate: { email: { status: "available", reason: "Ready." }, sms: { status: "available", reason: "Ready." } } } as const,
    };
    const view = renderAttention(active);

    expect(screen.getByText(/invitation outcome is uncertain/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Review candidates" }));
    expect(screen.getByRole("button", { name: "Prepare text invitation" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Prepare email invitation" })).toBeDisabled();
    view.rerender(
      <ScheduleNeedsAttention
        items={[{ ...active, candidates: [] }]}
        teamName="Media"
        members={[member]}
        duplicateFirstNames={new Set()}
        serviceTimeZone="UTC"
        invitationStatusLoaded
        onReviewCandidates={jest.fn()}
        onAssignCandidate={jest.fn()}
        onPrepareInvitation={jest.fn()}
        onCheckCommunicationEligibility={jest.fn()}
      />,
    );
    expect(screen.getByText("No eligible replacement candidates are available for this service.", { exact: false })).toBeInTheDocument();
  });

  it("offers retry after a temporary eligibility check failure", async () => {
    const user = userEvent.setup();
    const onCheckCommunicationEligibility = jest.fn();
    renderAttention({
      communicationEligibilityState: "error",
      communicationEligibilityError: "Could not check invitation options.",
    }, { onCheckCommunicationEligibility });

    await user.click(screen.getByRole("button", { name: "Review candidates" }));
    await user.click(screen.getByRole("button", { name: "Retry invitation options" }));
    expect(onCheckCommunicationEligibility).toHaveBeenCalledTimes(2);
  });
});
