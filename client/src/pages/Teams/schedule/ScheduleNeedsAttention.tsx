import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ReplacementCandidateCommunicationEligibility,
  ReplacementChannelEligibility,
  TeamRosterMember,
} from "../../../api/authTypes";
import Button from "../../../components/Button/Button";
import { formatOccurrenceRowLabel } from "../../../utils/teamScheduleOccurrences";
import { scheduleMemberName } from "../teamsUtils";
import type { ReplacementCandidateReviewOption } from "./scheduleAutoFill";
import type { ScheduleDeclinedSlot } from "./scheduleDeclines";
import { isReplacementInvitationResolved, replacementInvitationStatusLabel } from "./scheduleDeclines";

export type ScheduleNeedsAttentionItem = ScheduleDeclinedSlot & {
  candidates: ReplacementCandidateReviewOption[];
  reviewOnlyCandidates: ReplacementCandidateReviewOption[];
  candidatesLoading: boolean;
  candidateError: string;
  communicationEligibilityState: "idle" | "loading" | "loaded" | "error";
  communicationEligibilityScopeKey: string;
  communicationEligibilityByMemberId: Record<string, ReplacementCandidateCommunicationEligibility>;
  communicationEligibilityError: string;
  preparingReplacementAction: string;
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

const availabilityLabel = (availability: "available" | "unavailable" | undefined) => {
  if (availability === "available") return "Available for this service";
  if (availability === "unavailable") return "Marked unavailable for this service";
  return "Availability not provided";
};

const channelStatusLabel = (name: "Email" | "Text", eligibility: ReplacementChannelEligibility | undefined) => {
  if (!eligibility) return `${name} not checked`;
  if (eligibility.status === "available") return `${name} available`;
  return `${name}: ${eligibility.reason}`;
};

const canPrepareInvitation = (
  eligibility: ReplacementChannelEligibility | undefined,
  item: ScheduleNeedsAttentionItem,
  invitationStatusLoaded: boolean,
) => Boolean(
  eligibility?.status === "available" && invitationStatusLoaded &&
  (!item.replacementInvitation || isReplacementInvitationResolved(item.replacementInvitation)),
);

const invitationActionTitle = (
  eligibility: ReplacementChannelEligibility | undefined,
  item: ScheduleNeedsAttentionItem,
  invitationStatusLoaded: boolean,
) => {
  if (!invitationStatusLoaded) return "Replacement invitation status is unavailable. Retry from Schedule messages.";
  if (item.replacementInvitation && !isReplacementInvitationResolved(item.replacementInvitation)) {
    return "Review or close the existing invitation before preparing another.";
  }
  if (eligibility?.status !== "available") return eligibility?.reason || "Check invitation eligibility before preparing.";
  return undefined;
};

const ScheduleNeedsAttention = ({
  items,
  teamName,
  members,
  duplicateFirstNames,
  serviceTimeZone,
  invitationStatusLoaded,
  onReviewCandidates,
  onAssignCandidate,
  onPrepareInvitation,
  onCheckCommunicationEligibility,
}: {
  items: ScheduleNeedsAttentionItem[];
  teamName: string;
  members: TeamRosterMember[];
  duplicateFirstNames: Set<string>;
  serviceTimeZone: string;
  invitationStatusLoaded: boolean;
  onReviewCandidates: (item: ScheduleNeedsAttentionItem) => void;
  onAssignCandidate: (item: ScheduleNeedsAttentionItem, memberId: string, anchor: HTMLButtonElement) => void;
  onPrepareInvitation: (item: ScheduleNeedsAttentionItem, memberId: string, channel: "sms" | "email") => void;
  onCheckCommunicationEligibility: (item: ScheduleNeedsAttentionItem, memberIds: string[]) => void;
}) => {
  const [expandedKey, setExpandedKey] = useState("");
  const [expandedReviewVersion, setExpandedReviewVersion] = useState(0);
  const checkedReviewVersionRef = useRef("");
  const today = localToday(serviceTimeZone);
  const expandedItem = items.find((item) => vacancyKey(item) === expandedKey);
  const expandedCandidateIds = useMemo(
    () => expandedItem?.candidates.map((candidate) => candidate.member.memberId) || [],
    [expandedItem?.candidates],
  );
  const expandedCandidateSignature = expandedCandidateIds.join("|");

  useEffect(() => {
    if (!expandedItem || expandedItem.candidatesLoading || expandedItem.candidateError || !expandedCandidateIds.length) return;
    const reviewVersion = JSON.stringify([expandedReviewVersion, expandedKey, expandedItem.communicationEligibilityScopeKey, expandedCandidateSignature]);
    if (checkedReviewVersionRef.current === reviewVersion) return;
    checkedReviewVersionRef.current = reviewVersion;
    onCheckCommunicationEligibility(expandedItem, expandedCandidateIds);
  }, [expandedCandidateIds, expandedCandidateSignature, expandedItem, expandedKey, expandedReviewVersion, onCheckCommunicationEligibility]);

  if (!items.length) return null;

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
                        ? replacementInvitationStatusLabel(item.replacementInvitation, serviceTimeZone)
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
                    if (!expanded) {
                      setExpandedReviewVersion((version) => version + 1);
                      checkedReviewVersionRef.current = "";
                      onReviewCandidates(item);
                    }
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
                  ) : item.candidates.length || item.reviewOnlyCandidates.length ? (
                    <div className="space-y-3">
                      {item.candidates.length ? (
                        <ol className="space-y-2" aria-label={`Recommended replacement candidates for ${item.occurrence.name}`}>
                          {item.candidates.map((candidate, index) => {
                            const eligibility = item.communicationEligibilityByMemberId[candidate.member.memberId];
                            return (
                              <li key={candidate.member.memberId} className="flex min-w-0 flex-col gap-2 rounded border border-gray-700/80 p-2 sm:flex-row sm:items-center sm:justify-between">
                                <div className="min-w-0">
                                  <p className="text-sm font-medium text-gray-100">{index + 1}. {scheduleMemberName(candidate.member, duplicateFirstNames)}</p>
                                  <p className="text-xs text-gray-300">
                                    {candidate.qualificationStatus || `Qualified for ${item.column.label}`} · {availabilityLabel(candidate.availabilityAnswer)}
                                  </p>
                                  <p className="text-xs text-gray-400">
                                    {lastServedExplanation(candidate.lastServedDate, today)} · {candidate.assignmentCount} assignment{candidate.assignmentCount === 1 ? "" : "s"}{candidate.desiresPosition ? " · Prefers this position" : ""}{candidate.servingFrequencyTargetReached ? " · Serving target reached" : ""}
                                  </p>
                                  <p className="text-xs text-emerald-200">Eligible for assignment</p>
                                  <p className="mt-1 text-xs text-gray-300">
                                    Invitation options: {item.communicationEligibilityState === "loading"
                                      ? "Checking email and text…"
                                      : item.communicationEligibilityState === "error"
                                        ? "Could not check yet"
                                        : `${channelStatusLabel("Email", eligibility?.email)} · ${channelStatusLabel("Text", eligibility?.sms)}`}
                                  </p>
                                </div>
                                <div className="flex shrink-0 flex-wrap gap-2 sm:max-w-[23rem] sm:justify-end">
                                  <Button type="button" variant="tertiary" onClick={(event) => {
                                    if (event.currentTarget instanceof HTMLButtonElement) {
                                      onAssignCandidate(item, candidate.member.memberId, event.currentTarget);
                                    }
                                  }}>Choose for assignment</Button>
                                  <Button
                                    type="button"
                                    variant="tertiary"
                                    disabled={!canPrepareInvitation(eligibility?.sms, item, invitationStatusLoaded) || item.communicationEligibilityState !== "loaded" || item.preparingReplacementAction === `${item.occurrence.occurrenceId}:${item.column.columnKey}:${candidate.member.memberId}:sms`}
                                    title={invitationActionTitle(eligibility?.sms, item, invitationStatusLoaded)}
                                    onClick={() => onPrepareInvitation(item, candidate.member.memberId, "sms")}
                                  >{item.preparingReplacementAction === `${item.occurrence.occurrenceId}:${item.column.columnKey}:${candidate.member.memberId}:sms` ? "Preparing text…" : "Prepare text invitation"}</Button>
                                  <Button
                                    type="button"
                                    variant="tertiary"
                                    disabled={!canPrepareInvitation(eligibility?.email, item, invitationStatusLoaded) || item.communicationEligibilityState !== "loaded" || item.preparingReplacementAction === `${item.occurrence.occurrenceId}:${item.column.columnKey}:${candidate.member.memberId}:email`}
                                    title={invitationActionTitle(eligibility?.email, item, invitationStatusLoaded)}
                                    onClick={() => onPrepareInvitation(item, candidate.member.memberId, "email")}
                                  >{item.preparingReplacementAction === `${item.occurrence.occurrenceId}:${item.column.columnKey}:${candidate.member.memberId}:email` ? "Preparing email…" : "Prepare email invitation"}</Button>
                                </div>
                              </li>
                            );
                          })}
                        </ol>
                      ) : null}
                      {item.reviewOnlyCandidates.length ? (
                        <div>
                          <h3 className="mb-1 text-xs font-semibold text-gray-300">Needs review before assignment</h3>
                          <ul className="space-y-1" aria-label={`Candidates with scheduling constraints for ${item.occurrence.name}`}>
                            {item.reviewOnlyCandidates.map((candidate) => (
                              <li key={candidate.member.memberId} className="flex flex-wrap items-center justify-between gap-2 rounded border border-gray-700/60 px-2 py-1.5">
                                <div>
                                  <p className="text-sm text-gray-200">{scheduleMemberName(candidate.member, duplicateFirstNames)}</p>
                                  <p className="text-xs text-gray-400">{availabilityLabel(candidate.availabilityAnswer)}{candidate.qualificationStatus ? ` · ${candidate.qualificationStatus}` : ""}{candidate.desiresPosition ? " · Prefers this position" : ""}</p>
                                  {candidate.issue && candidate.issue !== "Marked unavailable for this service" ? (
                                    <p className="text-xs text-amber-200">{candidate.issue}</p>
                                  ) : null}
                                </div>
                                <Button type="button" variant="tertiary" disabled={!candidate.manualAssignmentAllowed} title={!candidate.manualAssignmentAllowed ? candidate.issue : "Use the existing assignment picker and confirm any availability warning."} onClick={(event) => {
                                  if (event.currentTarget instanceof HTMLButtonElement) onAssignCandidate(item, candidate.member.memberId, event.currentTarget);
                                }}>Review assignment</Button>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                      {item.communicationEligibilityState === "error" ? (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p role="alert" className="text-sm text-amber-200">{item.communicationEligibilityError || "Could not check invitation options."}</p>
                          <Button type="button" variant="secondary" onClick={() => {
                            onCheckCommunicationEligibility(item, expandedCandidateIds);
                          }}>Retry invitation options</Button>
                        </div>
                      ) : null}
                    </div>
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
