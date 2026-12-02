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
};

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
  candidatesLoading: false,
  candidateError: "",
};

describe("ScheduleNeedsAttention", () => {
  it("shows church-local service details and only opens the advisory candidate list", async () => {
    const user = userEvent.setup();
    const onReviewCandidates = jest.fn();
    const onAssignCandidate = jest.fn();
    const onPrepareInvitation = jest.fn();
    render(
      <ScheduleNeedsAttention
        items={[item]}
        teamName="Media"
        members={[{ ...member, memberId: "declined-member", firstName: "Jordan", lastName: "Lee" }]}
        duplicateFirstNames={new Set()}
        serviceTimeZone="America/New_York"
        invitationStatusLoaded
        invitationHistoryHasMore={false}
        onReviewCandidates={onReviewCandidates}
        onAssignCandidate={onAssignCandidate}
        onPrepareInvitation={onPrepareInvitation}
      />,
    );

    expect(screen.getByText(/Sunday Gathering · Sun, Dec 13, 2026, 10:00 AM EST/)).toBeInTheDocument();
    expect(screen.getByText(/Media · Camera · Jordan declined/)).toBeInTheDocument();
    expect(screen.getByText(/no replacement invitation prepared/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Review candidates" }));
    expect(onReviewCandidates).toHaveBeenCalledWith(item);
    expect(screen.getByText("1. Alex")).toBeInTheDocument();
    expect(screen.getByText(/Availability not specified/)).toBeInTheDocument();
    expect(screen.getByText(/Last served 3 weeks ago/)).toBeInTheDocument();
    expect(onAssignCandidate).not.toHaveBeenCalled();
    expect(onPrepareInvitation).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Choose for assignment" }));
    expect(onAssignCandidate).toHaveBeenCalledWith(item, "candidate", expect.any(HTMLButtonElement));
    expect(onPrepareInvitation).not.toHaveBeenCalled();
  });

  it("explains when there are no candidates and prevents competing invitation preparation", async () => {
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
      candidates: [candidate],
    };
    const view = render(
      <ScheduleNeedsAttention
        items={[active]}
        teamName="Media"
        members={[member]}
        duplicateFirstNames={new Set()}
        serviceTimeZone="UTC"
        invitationStatusLoaded
        invitationHistoryHasMore={false}
        onReviewCandidates={jest.fn()}
        onAssignCandidate={jest.fn()}
        onPrepareInvitation={jest.fn()}
      />,
    );

    expect(screen.getByText(/invitation outcome is uncertain/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Review candidates" }));
    expect(screen.getByRole("button", { name: "Prepare invitation" })).toBeDisabled();
    view.rerender(
      <ScheduleNeedsAttention
        items={[{ ...active, candidates: [] }]}
        teamName="Media"
        members={[member]}
        duplicateFirstNames={new Set()}
        serviceTimeZone="UTC"
        invitationStatusLoaded
        invitationHistoryHasMore={false}
        onReviewCandidates={jest.fn()}
        onAssignCandidate={jest.fn()}
        onPrepareInvitation={jest.fn()}
      />,
    );
    expect(screen.getByText("No eligible replacement candidates are available for this service.", { exact: false })).toBeInTheDocument();
  });

  it("does not report an older missing invitation as absent when more history is available", async () => {
    const user = userEvent.setup();
    render(
      <ScheduleNeedsAttention
        items={[item]}
        teamName="Media"
        members={[member]}
        duplicateFirstNames={new Set()}
        serviceTimeZone="UTC"
        invitationStatusLoaded
        invitationHistoryHasMore
        onReviewCandidates={jest.fn()}
        onAssignCandidate={jest.fn()}
        onPrepareInvitation={jest.fn()}
      />,
    );

    expect(screen.getByText(/older invitation history is still available/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Review candidates" }));
    expect(screen.getByRole("button", { name: "Prepare invitation" })).toBeDisabled();
  });
});
