import { useState } from "react";
import type { TeamRosterMember } from "../../../api/authTypes";
import Button from "../../../components/Button/Button";
import { formatOccurrenceRowLabel } from "../../../utils/teamScheduleOccurrences";
import { scheduleMemberName } from "../teamsUtils";
import type { ReplacementCandidateRecommendation } from "./scheduleAutoFill";
import type { ScheduleDeclinedSlot } from "./scheduleDeclines";
import { replacementInvitationStatusLabel } from "./scheduleDeclines";

export type ScheduleNeedsAttentionItem = ScheduleDeclinedSlot & {
  candidates: ReplacementCandidateRecommendation[];
  candidatesLoading: boolean;
  candidateError: string;
};

const vacancyKey = (item: ScheduleDeclinedSlot) => JSON.stringify([
  item.occurrence.occurrenceId,
  item.column.columnKey,
]);

const localToday = (timeZone: string) => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
};

const lastServedExplanation = (date: string | undefined, today: string) => {
  if (!date) return "No recorded past service";
  const [year, month, day] = date.split("-").map(Number);
  const [todayYear, todayMonth, todayDay] = today.split("-").map(Number);
  const days = Math.max(0, Math.floor((Date.UTC(todayYear, todayMonth - 1, todayDay) - Date.UTC(year, month - 1, day)) / 86_400_000));
  if (days === 0) return "Last served today";
  if (days < 7) return `Last served ${days} ${days === 1 ? "day" : "days"} ago`;
  const weeks = Math.floor(days / 7);
  return weeks < 5
    ? `Last served ${weeks} ${weeks === 1 ? "week" : "weeks"} ago`
    : `Last served ${Math.floor(days / 30)} months ago`;
};

const ScheduleNeedsAttention = ({
  items,
  teamName,
  members,
  duplicateFirstNames,
  serviceTimeZone,
  invitationStatusLoaded,
  invitationHistoryHasMore,
  onReviewCandidates,
  onAssignCandidate,
  onPrepareInvitation,
}: {
  items: ScheduleNeedsAttentionItem[];
  teamName: string;
  members: TeamRosterMember[];
  duplicateFirstNames: Set<string>;
  serviceTimeZone: string;
  invitationStatusLoaded: boolean;
  invitationHistoryHasMore: boolean;
  onReviewCandidates: (item: ScheduleNeedsAttentionItem) => void;
  onAssignCandidate: (item: ScheduleNeedsAttentionItem, memberId: string, anchor: HTMLButtonElement) => void;
  onPrepareInvitation: (item: ScheduleNeedsAttentionItem, memberId: string) => void;
}) => {
  const [expandedKey, setExpandedKey] = useState("");
  if (!items.length) return null;
  const today = localToday(serviceTimeZone);

  return (
    <section aria-label="Needs attention" className="mb-3 rounded-md border border-amber-500/40 bg-amber-950/20 p-3">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="text-sm font-semibold text-amber-100">Needs attention</h2>
        <p className="text-xs text-gray-300">
          {items.length} declined assignment{items.length === 1 ? "" : "s"} on upcoming published services
        </p>
      </div>
      <ul className="space-y-2">
        {items.map((item) => {
          const key = vacancyKey(item);
          const expanded = expandedKey === key;
          const declinedMember = members.find((member) => member.memberId === item.holderId);
          const serviceDateTime = formatOccurrenceRowLabel(
            item.occurrence,
            { sharedWeekday: null, sharedTime: null },
            serviceTimeZone,
          );
          return (
            <li key={key} className="border-t border-amber-500/20 pt-2">
              <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-gray-100">
                    {item.occurrence.name} · {serviceDateTime}
                  </p>
                  <p className="text-xs text-gray-300">
                    {teamName} · {item.column.label} · {declinedMember ? scheduleMemberName(declinedMember, duplicateFirstNames) : "Roster volunteer"} declined
                  </p>
                  <p className="text-xs text-amber-100">
                    Declined assignment needs replacement · {invitationStatusLoaded
                      ? item.replacementInvitation
                        ? replacementInvitationStatusLabel(item.replacementInvitation)
                        : invitationHistoryHasMore
                          ? "Older invitation history is still available; review Schedule messages to confirm status"
                          : replacementInvitationStatusLabel(null)
                      : "Replacement invitation status could not be confirmed"}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  className="shrink-0 self-start text-xs sm:self-auto"
                  aria-expanded={expanded}
                  onClick={() => {
                    setExpandedKey(expanded ? "" : key);
                    if (!expanded) onReviewCandidates(item);
                  }}
                >
                  {expanded ? "Hide candidates" : "Review candidates"}
                </Button>
              </div>
              {expanded ? (
                <div className="mt-3 border-t border-gray-700 pt-3">
                  {item.candidatesLoading ? (
                    <p role="status" className="text-sm text-gray-400">Checking schedules for overlapping assignments…</p>
                  ) : item.candidateError ? (
                    <p role="alert" className="text-sm text-amber-200">{item.candidateError}</p>
                  ) : item.candidates.length ? (
                    <ol className="space-y-2" aria-label={`Ranked replacement candidates for ${item.occurrence.name}`}>
                      {item.candidates.map((candidate, index) => (
                        <li key={candidate.member.memberId} className="flex min-w-0 flex-col gap-2 rounded border border-gray-700/80 p-2 sm:flex-row sm:items-center sm:justify-between">
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-gray-100">{index + 1}. {scheduleMemberName(candidate.member, duplicateFirstNames)}</p>
                            <p className="text-xs text-gray-400">Qualified for {item.column.label} · {candidate.availabilityAnswer === "available" ? "Marked available for this service" : "Availability not specified"}</p>
                            <p className="text-xs text-gray-400">
                              {lastServedExplanation(candidate.lastServedDate, today)} · {candidate.assignmentCount} assignment{candidate.assignmentCount === 1 ? "" : "s"} in this schedule{candidate.desiresPosition ? " · Preferred position" : ""}{candidate.servingFrequencyTargetReached ? " · Serving cadence target reached" : ""}
                            </p>
                          </div>
                          <div className="flex shrink-0 flex-wrap gap-2">
                            <Button type="button" variant="tertiary" onClick={(event) => {
                              if (event.currentTarget instanceof HTMLButtonElement) {
                                onAssignCandidate(item, candidate.member.memberId, event.currentTarget);
                              }
                            }}>Choose for assignment</Button>
                            <Button
                              type="button"
                              variant="tertiary"
                              disabled={!invitationStatusLoaded || (invitationHistoryHasMore && !item.replacementInvitation) || Boolean(item.replacementInvitation && !item.replacementInvitation.replacementResolvedAt)}
                              title={!invitationStatusLoaded
                                ? "Replacement invitation status is unavailable. Open Schedule messages and retry first."
                                : invitationHistoryHasMore && !item.replacementInvitation
                                  ? "Older replacement invitation history is available. Review Schedule messages before preparing another."
                                : item.replacementInvitation && !item.replacementInvitation.replacementResolvedAt
                                  ? "Review or close the existing invitation before preparing another."
                                  : undefined}
                              onClick={() => onPrepareInvitation(item, candidate.member.memberId)}
                            >
                              Prepare invitation
                            </Button>
                          </div>
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p className="text-sm text-gray-300">No eligible replacement candidates are available for this service. Review the roster and availability before using the existing manual resolution options.</p>
                  )}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
};

export default ScheduleNeedsAttention;
