import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import Button from "../../../components/Button/Button";
import Modal from "../../../components/Modal/Modal";
import {
  confirmTeamScheduleChangeReview,
  getTeamScheduleChangeOperation,
  getTeamScheduleChangeOperations,
  getTeamScheduleChangeDetails,
  getTeamScheduleChangeSummary,
  prepareTeamScheduleChangeReview,
  recoverTeamScheduleChangeOperation,
} from "../../../api/auth";
import type { ScheduleEmailOperationStatus } from "../../../api/auth";
import type {
  TeamScheduleChangeAddressed,
  TeamScheduleChangeAssignment,
  TeamScheduleChangeBlocked,
  TeamScheduleChangeChannelEligibility,
  TeamScheduleChangeDetail,
  TeamScheduleChangePreparedReview,
  TeamScheduleChangeProposal,
  TeamScheduleChangeProposalItem,
  TeamScheduleChangeSummary,
} from "../../../api/authTypes";

type Props = {
  churchId: string;
  scheduleId: string;
  scheduleRevision: string;
  positionsRevision: string;
  serviceTimeZone?: string;
};

type LoadState = "loading" | "ready" | "error";
type Channel = "email" | "sms";

const CATEGORY_LABELS: Record<TeamScheduleChangeDetail["category"], string> = {
  assignment_added: "Assignment added",
  assignment_removed: "Assignment removed",
  assignment_reassigned: "Volunteer changed",
  position_changed: "Position changed",
  position_name_changed: "Position name changed",
  service_details_changed: "Service details changed",
};

const formatDate = (value?: string) => {
  const date = String(value || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "Date unavailable";
  const localNoon = new Date(`${date}T12:00:00`);
  return Number.isNaN(localNoon.getTime())
    ? date
    : localNoon.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
};

const formatTime = (value?: string, timeZone?: string) => {
  const instant = value ? new Date(value) : null;
  if (!instant || Number.isNaN(instant.getTime())) return "Time unavailable";
  try {
    return instant.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit",
      ...(timeZone ? { timeZone } : {}) });
  } catch {
    return "Time unavailable";
  }
};

const assignmentLine = (assignment?: TeamScheduleChangeAssignment, timeZone?: string) => {
  if (!assignment) return "No current assignment";
  return [assignment.serviceName || "Service", assignment.positionName || assignment.positionId || "Position",
    formatDate(assignment.serviceDate || assignment.startsAt), formatTime(assignment.startsAt, timeZone)]
    .filter(Boolean).join(" · ");
};

const evidenceLabel = (state: string) => ({
  exact_content_known: "Earlier message details are known",
  assignment_coverage_content_unknown: "A matching assignment was accepted, but its earlier details are unavailable",
  no_matching_evidence: "No matching accepted message was found",
}[state] || "Communication history could not be fully checked");

const itemLabel = (item: TeamScheduleChangeProposalItem) => item.kind === "initial_assignment"
  ? "New assignment" : item.kind === "assignment_removal" ? "Assignment removed"
    : item.kind === "service_update" ? "Service details changed" : "Responsibility updated";

const ProposalItem = ({ item, timeZone }: { item: TeamScheduleChangeProposalItem; timeZone?: string }) => (
  <div className="border-l-2 border-gray-600 pl-3">
    <p className="text-xs font-semibold text-cyan-100">{itemLabel(item)}</p>
    {item.previousAssignments.length ? <div className="mt-1 text-xs text-gray-300">
      <span className="font-medium text-gray-400">Previously known: </span>
      {item.previousAssignments.map((assignment) => assignmentLine(assignment, timeZone)).join("; ")}
    </div> : null}
    {item.currentAssignments.length ? <div className="mt-1 text-xs text-gray-200">
      <span className="font-medium text-gray-400">Current: </span>
      {item.currentAssignments.map((assignment) => assignmentLine(assignment, timeZone)).join("; ")}
    </div> : null}
    <p className="mt-1 text-xs text-gray-400">{evidenceLabel(item.evidenceState)}</p>
  </div>
);

const channelReason = (eligibility: TeamScheduleChangeChannelEligibility) => eligibility.reason ||
  (eligibility.eligible ? "Ready for review" : "Not available");

const ScheduleChangeSummaryPanel = ({ churchId, scheduleId, scheduleRevision, positionsRevision,
  serviceTimeZone }: Props) => {
  const summarySequence = useRef(0);
  const detailsSequence = useRef(0);
  const prepareSequence = useRef(0);
  const channelRef = useRef<Channel>("email");
  const [summaryState, setSummaryState] = useState<LoadState>("loading");
  const [summary, setSummary] = useState<TeamScheduleChangeSummary | null>(null);
  const [summarySourceState, setSummarySourceState] = useState("loading");
  const [trackingUnavailableReason, setTrackingUnavailableReason] = useState("");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState("");
  const [detailsState, setDetailsState] = useState("");
  const [details, setDetails] = useState<TeamScheduleChangeDetail[] | null>(null);
  const [proposals, setProposals] = useState<TeamScheduleChangeProposal[]>([]);
  const [blocked, setBlocked] = useState<TeamScheduleChangeBlocked[]>([]);
  const [addressed, setAddressed] = useState<TeamScheduleChangeAddressed[]>([]);
  const [evidenceComplete, setEvidenceComplete] = useState(true);
  const [reviewUnavailableReason, setReviewUnavailableReason] = useState("");
  const [reviewContextFingerprint, setReviewContextFingerprint] = useState("");
  const [channel, setChannel] = useState<Channel>("email");
  const [selectedMemberIds, setSelectedMemberIds] = useState<Set<string>>(() => new Set());
  const [selectionNotice, setSelectionNotice] = useState("");
  const [preparedReview, setPreparedReview] = useState<TeamScheduleChangePreparedReview | null>(null);
  const [prepareLoading, setPrepareLoading] = useState(false);
  const [prepareError, setPrepareError] = useState("");
  const [confirmLoading, setConfirmLoading] = useState(false);
  const [confirmError, setConfirmError] = useState("");
  const [operations, setOperations] = useState<ScheduleEmailOperationStatus[]>([]);
  const [operationsLoading, setOperationsLoading] = useState(false);
  const [operationsError, setOperationsError] = useState("");
  const [operationsRetry, setOperationsRetry] = useState(0);
  const [selectedOperationId, setSelectedOperationId] = useState("");
  const [operationDetailLoading, setOperationDetailLoading] = useState(false);
  const [detailsRetry, setDetailsRetry] = useState(0);
  const [summaryRetry, setSummaryRetry] = useState(0);
  channelRef.current = channel;
  const invalidatePreparation = useCallback(() => {
    prepareSequence.current += 1;
    setPrepareLoading(false);
    setPreparedReview(null);
    setPrepareError("");
  }, []);

  useEffect(() => {
    const sequence = ++summarySequence.current;
    let active = true;
    invalidatePreparation();
    setSummaryState("loading");
    setSummary(null);
    setSummarySourceState("loading");
    setTrackingUnavailableReason("");
    setDetailsOpen(false);
    setDetails(null);
    setProposals([]);
    setBlocked([]);
    setAddressed([]);
    setOperations([]);
    setSelectedOperationId("");
    setSelectedMemberIds(new Set());
    setPreparedReview(null);
    void getTeamScheduleChangeSummary(churchId, scheduleId).then((response) => {
      if (!active || sequence !== summarySequence.current) return;
      setSummary(response.state === "ready" ? response.summary : null);
      setSummarySourceState(response.state);
      setTrackingUnavailableReason(response.trackingUnavailableReason || "");
      setSummaryState("ready");
    }).catch(() => {
      if (!active || sequence !== summarySequence.current) return;
      setSummaryState("error");
    });
    return () => { active = false; };
  }, [churchId, scheduleId, scheduleRevision, positionsRevision, summaryRetry, invalidatePreparation]);

  useEffect(() => {
    if (!detailsOpen) return;
    const sequence = ++detailsSequence.current;
    let active = true;
    invalidatePreparation();
    setDetailsLoading(true);
    setDetailsError("");
    setDetails(null);
    setReviewContextFingerprint("");
    setPreparedReview(null);
    void getTeamScheduleChangeDetails(churchId, scheduleId).then((response) => {
      if (!active || sequence !== detailsSequence.current) return;
      setDetailsState(response.state);
      setDetails(response.state === "ready" ? response.details : []);
      setSummary(response.summary);
      setEvidenceComplete(response.communicationEvidenceComplete);
      setProposals(response.proposals || []);
      setBlocked(response.blocked || []);
      setAddressed(response.addressed || []);
      setReviewUnavailableReason(response.reviewUnavailableReason || response.trackingUnavailableReason || "");
      setReviewContextFingerprint(response.reviewContextFingerprint || "");
      setSelectedMemberIds((previous) => {
        const stillEligible = new Set((response.proposals || []).filter((proposal) => proposal.channels?.[channelRef.current]?.eligible)
          .map((proposal) => proposal.memberId));
        const next = new Set([...previous].filter((id) => stillEligible.has(id)));
        return next;
      });
    }).catch((error: unknown) => {
      if (!active || sequence !== detailsSequence.current) return;
      setDetailsError(error instanceof Error ? error.message : "Could not load schedule updates.");
    }).finally(() => {
      if (active && sequence === detailsSequence.current) setDetailsLoading(false);
    });
    return () => { active = false; };
  }, [churchId, scheduleId, detailsOpen, scheduleRevision, positionsRevision, detailsRetry, invalidatePreparation]);

  useEffect(() => {
    if (!detailsOpen) return;
    let active = true;
    setOperationsLoading(true);
    setOperationsError("");
    void getTeamScheduleChangeOperations(churchId, scheduleId).then((response) => {
      if (active) setOperations(response.operations || []);
    }).catch((error: unknown) => {
      if (active) setOperationsError(error instanceof Error ? error.message : "Could not load delivery operations.");
    }).finally(() => {
      if (active) setOperationsLoading(false);
    });
    return () => { active = false; };
  }, [churchId, scheduleId, detailsOpen, operationsRetry]);

  useEffect(() => {
    if (!detailsOpen) return;
    const activeIds = operations.filter((operation) =>
      ["pending", "claimed", "retryable_failure", "sms_queued"].includes(operation.state))
      .map((operation) => operation.operationId);
    if (!activeIds.length) return;
    let active = true;
    const timer = window.setInterval(() => {
      void Promise.all(activeIds.map((operationId) => getTeamScheduleChangeOperation(
        churchId, scheduleId, operationId, true).then((response) => response.operation)
        .catch(() => null))).then((freshRows) => {
        if (!active) return;
        const fresh = freshRows.filter((row): row is ScheduleEmailOperationStatus => Boolean(row));
        if (!fresh.length) return;
        let progressChanged = false;
        setOperations((current) => {
          const byId = new Map(fresh.map((row) => [row.operationId, row]));
          const next = current.map((row) => {
            const updated = byId.get(row.operationId);
            if (!updated) return row;
            if (JSON.stringify(updated.progress) !== JSON.stringify(row.progress) || updated.state !== row.state) {
              progressChanged = true;
            }
            return updated;
          });
          return next;
        });
        if (progressChanged) setDetailsRetry((value) => value + 1);
      });
    }, 6000);
    return () => { active = false; window.clearInterval(timer); };
  }, [churchId, scheduleId, detailsOpen, operations]);

  const refreshDetails = () => {
    invalidatePreparation();
    setDetailsRetry((value) => value + 1);
  };

  const handleChannelChange = (next: Channel) => {
    if (next === channel) return;
    setChannel(next);
    setSelectedMemberIds(new Set());
    setSelectionNotice("Selections were cleared because each review covers one channel.");
    invalidatePreparation();
  };

  const selectAllEligible = () => {
    invalidatePreparation();
    setSelectedMemberIds(new Set(proposals.filter((proposal) => proposal.channels[channel]?.eligible)
      .map((proposal) => proposal.memberId)));
    setSelectionNotice("");
  };

  const toggleRecipient = (memberId: string) => {
    invalidatePreparation();
    setSelectedMemberIds((previous) => {
      const next = new Set(previous);
      if (next.has(memberId)) next.delete(memberId);
      else next.add(memberId);
      return next;
    });
    setSelectionNotice("");
  };

  const prepareReview = async () => {
    const sequence = ++prepareSequence.current;
    setPrepareLoading(true);
    setPrepareError("");
    setPreparedReview(null);
    try {
      const response = await prepareTeamScheduleChangeReview(churchId, scheduleId, {
        channel,
        memberIds: [...selectedMemberIds],
        reviewContextFingerprint,
      });
      if (sequence !== prepareSequence.current) return;
      setPreparedReview(response);
    } catch (error) {
      if (sequence !== prepareSequence.current) return;
      setPrepareError(error instanceof Error ? error.message : "Could not prepare this review.");
    } finally {
      if (sequence === prepareSequence.current) setPrepareLoading(false);
    }
  };

  const confirmReview = async () => {
    if (!preparedReview || confirmLoading) return;
    setConfirmLoading(true);
    setConfirmError("");
    const reviewToken = preparedReview.reviewToken;
    try {
      let operation: ScheduleEmailOperationStatus;
      try {
        operation = (await confirmTeamScheduleChangeReview(churchId, scheduleId, reviewToken)).operation;
      } catch (confirmFailure) {
        const recovered = await recoverTeamScheduleChangeOperation(churchId, scheduleId, reviewToken);
        if (!recovered.found || !recovered.operation) throw confirmFailure;
        operation = recovered.operation;
      }
      setOperations((current) => [operation, ...current.filter((row) => row.operationId !== operation.operationId)]);
      setSelectedOperationId(operation.operationId);
      setPreparedReview(null);
      setConfirmError("");
      setOperationsRetry((value) => value + 1);
      setDetailsRetry((value) => value + 1);
    } catch (error: unknown) {
      setConfirmError(error instanceof Error ? error.message : "Delivery could not be authorized. Refresh the review and try again.");
    } finally {
      setConfirmLoading(false);
    }
  };

  const openOperation = async (operationId: string) => {
    setSelectedOperationId(operationId);
    setOperationDetailLoading(true);
    try {
      const response = await getTeamScheduleChangeOperation(churchId, scheduleId, operationId, true);
      setOperations((current) => [response.operation, ...current.filter((row) => row.operationId !== operationId)]);
      setDetailsRetry((value) => value + 1);
    } catch (error: unknown) {
      setOperationsError(error instanceof Error ? error.message : "Could not refresh this operation.");
    } finally {
      setOperationDetailLoading(false);
    }
  };

  const eligibleProposals = proposals.filter((proposal) => proposal.channels[channel]?.eligible);
  const excludedProposals = proposals.filter((proposal) => !proposal.channels[channel]?.eligible);
  const selectedProposals = eligibleProposals.filter((proposal) => selectedMemberIds.has(proposal.memberId));
  const selectedChangeCount = selectedProposals.reduce((total, proposal) => total + proposal.items.length, 0);
  const historyMessage = evidenceComplete ? "" : "Communication history is incomplete. No update review can be prepared safely.";
  const operationOutcomeLabel = (status: ScheduleEmailOperationStatus["recipients"][number]["status"]) => ({
    accepted: "Accepted", alreadyCovered: "Already covered", queued: "Queued", processing: "Processing",
    waitingToRetry: "Waiting to retry", suppressed: "Suppressed", failed: "Failed", needsReview: "Uncertain · needs review",
  }[status]);

  return (
    <>
      <section aria-labelledby="schedule-change-summary-heading"
        className="mt-2 flex min-w-0 flex-col gap-2 rounded-md border border-gray-700 bg-gray-900/45 px-3 py-2 text-sm text-gray-100 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 id="schedule-change-summary-heading" className="font-semibold">Schedule updates</h2>
          {summaryState === "loading" ? <p role="status" className="mt-0.5 text-xs text-gray-400">Checking saved schedule changes…</p> : null}
          {summaryState === "ready" && summarySourceState === "ready" && summary?.changeCount ? (
            <p className="mt-0.5 break-words text-xs text-gray-300">
              {summary.changeCount} meaningful {summary.changeCount === 1 ? "change" : "changes"} since publication · Communication review is calculated separately.
            </p>
          ) : null}
          {summaryState === "ready" && summarySourceState === "ready" && !summary?.changeCount ? (
            <p className="mt-0.5 break-words text-xs text-gray-300">Your changes are saved. Review who may need an update.</p>
          ) : null}
          {summarySourceState === "tracking_unavailable" ? (
            <p className="mt-0.5 break-words text-xs text-amber-100">{trackingUnavailableReason || "Schedule change tracking is unavailable for this schedule."}</p>
          ) : null}
          {summaryState === "error" ? <p role="status" className="mt-0.5 text-xs text-amber-100">The summary could not be checked. You can still refresh the review.</p> : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 self-start sm:self-auto">
          {summaryState === "error" ? <Button variant="tertiary" className="!min-h-[42px]" onClick={() => {
            setSummaryRetry((value) => value + 1);
          }}><RefreshCw className="mr-1 h-3.5 w-3.5" aria-hidden />Retry</Button> : null}
          {summarySourceState !== "not_published" ? <Button variant="secondary" className="!min-h-[42px]"
            onClick={() => setDetailsOpen(true)}>Review schedule updates</Button> : null}
        </div>
      </section>

      <Modal isOpen={detailsOpen} onClose={() => { invalidatePreparation(); setDetailsOpen(false); }} title="Review schedule updates"
        description="See which changes may still need communication. Preparing a review sends no messages."
        size="lg" contentClassName="max-h-[82vh] overflow-y-auto">
        <div className="space-y-5">
          <p className="text-sm text-gray-300">Select volunteers to include all of their listed updates. Choose one channel for each review. Delivery starts only after you confirm the exact reviewed recipients.</p>
          {detailsLoading ? <p role="status" className="text-sm text-gray-300">Loading saved schedule updates…</p> : null}
          {detailsError ? <div role="alert" className="rounded border border-amber-700/60 bg-amber-950/20 p-3 text-sm text-amber-100">
            <p>Schedule updates could not be loaded.</p>
            <Button variant="tertiary" className="mt-2 !min-h-[42px]" onClick={refreshDetails}>Refresh review</Button>
          </div> : null}
          {!detailsLoading && detailsState === "tracking_unavailable" ? (
            <div role="status" className="rounded border border-amber-700/50 bg-amber-950/20 p-3 text-sm text-amber-100">
              {trackingUnavailableReason || "Schedule change tracking is unavailable for this schedule."}
            </div>
          ) : null}
          {!detailsLoading && detailsState === "not_published" ? <p className="rounded border border-gray-700 p-3 text-sm text-gray-200">Publish this schedule before reviewing updates.</p> : null}
          {!detailsLoading && historyMessage ? <p role="status" className="rounded border border-amber-700/50 bg-amber-950/20 p-3 text-sm text-amber-100">{historyMessage}</p> : null}
          {reviewUnavailableReason && detailsState === "ready" ? <p role="status" className="rounded border border-amber-700/50 bg-amber-950/20 p-3 text-sm text-amber-100">{reviewUnavailableReason}</p> : null}

          <section aria-labelledby="schedule-change-operations-heading" className="space-y-2 rounded-md border border-gray-700 bg-gray-900/40 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 id="schedule-change-operations-heading" className="font-semibold text-gray-100">Delivery operations</h3>
                <p className="mt-0.5 text-xs text-gray-400">Confirmed work continues after this window closes. Reopen this review to check outcomes.</p>
              </div>
              <Button variant="tertiary" className="!min-h-[42px]" onClick={() => setOperationsRetry((value) => value + 1)}>
                <RefreshCw className="mr-1 h-3.5 w-3.5" aria-hidden />Refresh history
              </Button>
            </div>
            {operationsLoading ? <p role="status" className="text-xs text-gray-400">Loading delivery operations…</p> : null}
            {operationsError ? <p role="alert" className="text-xs text-amber-100">{operationsError}</p> : null}
            {!operationsLoading && !operations.length ? <p className="text-xs text-gray-400">No confirmed delivery operations yet.</p> : null}
            {operations.slice(0, 8).map((operation) => <article key={operation.operationId}
              className="rounded border border-gray-700 bg-gray-950/50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium text-gray-100">{operation.state === "completed" ? "Complete"
                  : operation.state === "review_required" ? "Needs review"
                    : operation.state === "sms_queued" ? "Text queued" : "Processing"}</p>
                <span className="text-xs text-gray-400">{operation.progress.accepted} accepted · {operation.progress.queued + operation.progress.processing + operation.progress.waitingToRetry} pending · {operation.progress.failed} failed · {operation.progress.suppressed} suppressed · {operation.progress.needsReview} uncertain</span>
              </div>
              <p className="mt-1 text-xs text-gray-400">{new Date(operation.authorizedAt).toLocaleString()} · {operation.progress.total} volunteers</p>
              {selectedOperationId === operation.operationId ? <div className="mt-2 space-y-1 border-t border-gray-700 pt-2">
                {operation.recipients.map((recipient) => <p key={recipient.memberId} className="text-xs text-gray-300">
                  <span className="font-medium">{recipient.memberName}</span>: {operationOutcomeLabel(recipient.status)}
                  {recipient.reason ? ` · ${recipient.reason}` : ""}
                </p>)}
              </div> : null}
              <Button variant="tertiary" className="mt-2 !min-h-[40px]" disabled={operationDetailLoading}
                onClick={() => void openOperation(operation.operationId)}>
                {operationDetailLoading && selectedOperationId === operation.operationId ? "Refreshing…" : selectedOperationId === operation.operationId ? "Refresh outcomes" : "Open outcomes"}
              </Button>
            </article>)}
          </section>

          {!detailsLoading && detailsState === "ready" && evidenceComplete ? <>
            <section aria-labelledby="change-review-available-heading" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 id="change-review-available-heading" className="font-semibold text-gray-100">Updates available for review</h3>
                  <p className="mt-0.5 text-xs text-gray-400">{proposals.length} volunteers · {proposals.reduce((sum, row) => sum + row.items.length, 0)} applicable changes</p>
                </div>
                <Button variant="tertiary" className="!min-h-[42px]" onClick={refreshDetails}>
                  <RefreshCw className="mr-1 h-3.5 w-3.5" aria-hidden />Refresh
                </Button>
              </div>
              <fieldset className="rounded-md border border-gray-700 p-3">
                <legend className="px-1 text-sm font-medium text-gray-200">Review channel</legend>
                <div className="flex flex-wrap gap-4">
                  <label className="inline-flex min-h-[44px] items-center gap-2 text-sm text-gray-100">
                    <input type="radio" name="schedule-change-channel" value="email" checked={channel === "email"}
                      onChange={() => handleChannelChange("email")} />Email
                  </label>
                  <label className="inline-flex min-h-[44px] items-center gap-2 text-sm text-gray-100">
                    <input type="radio" name="schedule-change-channel" value="sms" checked={channel === "sms"}
                      onChange={() => handleChannelChange("sms")} />Text message
                  </label>
                </div>
                <p className="mt-1 text-xs text-gray-400">Email and text are reviewed separately. A volunteer needs only one selected channel for this review.</p>
              </fieldset>
              {selectionNotice ? <p role="status" className="text-xs text-amber-100">{selectionNotice}</p> : null}
              {eligibleProposals.length ? <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-gray-300">{eligibleProposals.length} eligible by {channel === "sms" ? "text" : "email"}</p>
                <Button variant="tertiary" className="!min-h-[42px]" onClick={selectAllEligible}>Select all eligible</Button>
              </div> : null}
              {eligibleProposals.map((proposal) => <label key={proposal.memberId}
                className="flex min-w-0 cursor-pointer gap-3 rounded-md border border-gray-700 bg-gray-900/50 p-3 hover:border-gray-500">
                <input type="checkbox" className="mt-1 h-5 w-5 shrink-0" checked={selectedMemberIds.has(proposal.memberId)}
                  onChange={() => toggleRecipient(proposal.memberId)} aria-label={`Include ${proposal.name}`} />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-gray-100">{proposal.name}</span>
                    <span className="text-xs text-emerald-200">Ready for {channel === "sms" ? "text" : "email"}</span>
                  </span>
                  <span className="mt-2 block space-y-2">{proposal.items.map((item) => <ProposalItem key={item.differenceId} item={item} timeZone={serviceTimeZone} />)}</span>
                </span>
              </label>)}
              {!eligibleProposals.length && !proposals.length && !blocked.length && !addressed.length ? (
                <p className="rounded border border-gray-700 bg-gray-900/50 p-3 text-sm text-gray-200">No outstanding schedule updates need review.</p>
              ) : null}
            </section>

            {excludedProposals.length ? <section aria-labelledby="change-review-excluded-heading" className="space-y-2">
              <h3 id="change-review-excluded-heading" className="font-semibold text-gray-100">Not available by {channel === "sms" ? "text" : "email"}</h3>
              {excludedProposals.map((proposal) => <div key={proposal.memberId} className="rounded border border-gray-700 p-3 text-sm">
                <p className="font-medium text-gray-200">{proposal.name}</p>
                <p className="mt-1 text-xs text-gray-400">{channelReason(proposal.channels[channel])}</p>
                <p className="mt-1 text-xs text-gray-500">{proposal.items.length} {proposal.items.length === 1 ? "change" : "changes"} remain available for review.</p>
              </div>)}
            </section> : null}

            {blocked.some((row) => row.state === "uncertain") ? <section aria-labelledby="change-review-attention-heading" className="space-y-2">
              <h3 id="change-review-attention-heading" className="font-semibold text-gray-100">Changes requiring attention</h3>
              {blocked.filter((row) => row.state === "uncertain").map((row) => <div key={`${row.memberId}:${row.state}`} className="rounded border border-amber-700/50 bg-amber-950/15 p-3 text-sm">
                <p className="font-medium text-gray-100">{row.name}</p>
                <p className="mt-1 text-xs text-amber-100">A delivery outcome needs review before another update can be prepared.</p>
                <p className="mt-1 text-xs text-gray-400">{row.items.length} related {row.items.length === 1 ? "change" : "changes"}</p>
              </div>)}
            </section> : null}

            {blocked.some((row) => row.state === "queued") ? <section aria-labelledby="change-review-pending-heading" className="space-y-2">
              <h3 id="change-review-pending-heading" className="font-semibold text-gray-100">Existing communication in progress</h3>
              {blocked.filter((row) => row.state === "queued").map((row) => <div key={`${row.memberId}:${row.state}`} className="rounded border border-gray-700 p-3 text-sm">
                <p className="font-medium text-gray-100">{row.name}</p>
                <p className="mt-1 text-xs text-gray-400">An existing schedule message is queued or processing.</p>
                <p className="mt-1 text-xs text-gray-400">{row.items.length} related {row.items.length === 1 ? "change" : "changes"}</p>
              </div>)}
            </section> : null}

            {blocked.some((row) => row.state === "investigation_required") ? <section aria-labelledby="change-review-investigation-heading" className="space-y-2">
              <h3 id="change-review-investigation-heading" className="font-semibold text-gray-100">Removal details need review</h3>
              {blocked.filter((row) => row.state === "investigation_required").map((row) => <div key={`${row.memberId}:${row.state}`} className="rounded border border-amber-700/50 bg-amber-950/15 p-3 text-sm">
                <p className="font-medium text-gray-100">{row.name}</p>
                <p className="mt-1 text-xs text-amber-100">Review the schedule history to identify the removed responsibility before preparing a message.</p>
              </div>)}
            </section> : null}

            {addressed.length ? <section aria-labelledby="change-review-addressed-heading" className="space-y-2">
              <h3 id="change-review-addressed-heading" className="font-semibold text-gray-100">Already up to date</h3>
              {addressed.map((row) => <div key={row.memberId} className="rounded border border-gray-700 p-3 text-sm">
                <p className="font-medium text-gray-100">{row.name}</p>
                <p className="mt-1 text-xs text-gray-400">{row.assignments.some((item) => item.invitationAccepted)
                  ? "This volunteer accepted a replacement invitation with these current details."
                  : `Current details were accepted by ${row.assignments.flatMap((item) => item.channels).map((value) => value === "sms" ? "text" : "email").filter((value, index, values) => values.indexOf(value) === index).join(" and ") || "a communication channel"}.`}</p>
              </div>)}
            </section> : null}

            {details?.length ? <details className="rounded border border-gray-700 p-3">
              <summary className="cursor-pointer text-sm font-medium text-gray-200">Factual changes since publication ({details.length})</summary>
              <div className="mt-3 space-y-3">
                {details.map((change) => <article key={change.changeId} className="rounded bg-gray-900/50 p-3">
                  <p className="font-medium text-gray-100">{CATEGORY_LABELS[change.category]}</p>
                  <p className="mt-1 text-xs text-gray-400">{change.affectedPeople?.map((person) => person.name).join(", ") || "Volunteer"}</p>
                  {change.before ? <p className="mt-1 text-xs text-gray-300">Before: {assignmentLine(change.before, serviceTimeZone)}</p> : null}
                  {change.after ? <p className="mt-1 text-xs text-gray-300">Now: {assignmentLine(change.after, serviceTimeZone)}</p> : null}
                  {change.beforeOccurrence ? <p className="mt-1 text-xs text-gray-300">Before: {[change.beforeOccurrence.name, formatDate(change.beforeOccurrence.serviceDate || change.beforeOccurrence.startsAt), formatTime(change.beforeOccurrence.startsAt, serviceTimeZone)].filter(Boolean).join(" · ")}</p> : null}
                  {change.afterOccurrence ? <p className="mt-1 text-xs text-gray-300">Now: {[change.afterOccurrence.name, formatDate(change.afterOccurrence.serviceDate || change.afterOccurrence.startsAt), formatTime(change.afterOccurrence.startsAt, serviceTimeZone)].filter(Boolean).join(" · ")}</p> : null}
                </article>)}
              </div>
            </details> : null}

            {selectionNotice && !selectedMemberIds.size ? null : null}
            {prepareError ? <div role="alert" className="rounded border border-amber-700/60 bg-amber-950/20 p-3 text-sm text-amber-100">
              <p>Review could not be prepared. It may be out of date.</p><p className="mt-1 text-xs">{prepareError}</p>
              <Button variant="tertiary" className="mt-2 !min-h-[42px]" onClick={refreshDetails}>Refresh review</Button>
            </div> : null}
            {!preparedReview ? <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-700 pt-4">
              <p className="text-xs text-gray-300">{selectedMemberIds.size} selected volunteers · {selectedChangeCount} changes included</p>
              <Button disabled={!selectedMemberIds.size || !selectedChangeCount || prepareLoading || !reviewContextFingerprint}
                onClick={() => void prepareReview()} className="!min-h-[44px]">
                {prepareLoading ? "Preparing…" : "Prepare review"}
              </Button>
            </div> : null}

            {preparedReview ? <section aria-labelledby="prepared-schedule-change-review-heading" className="space-y-3 rounded-md border border-emerald-700/50 bg-emerald-950/15 p-3">
              <h3 id="prepared-schedule-change-review-heading" className="font-semibold text-emerald-100">Review prepared</h3>
              <p role="status" className="text-sm text-emerald-50">Nothing has been sent. Confirm to authorize these exact updates for {preparedReview.channel === "sms" ? "text" : "email"}. This review expires {new Date(preparedReview.reviewExpiresAt).toLocaleTimeString()}.</p>
              <p className="text-xs text-gray-300">{preparedReview.selectedVolunteerCount} volunteers · {preparedReview.selectedChangeCount} changes · {preparedReview.channel === "sms" ? "Text message" : "Email"}</p>
              {preparedReview.previews.map((preview) => <article key={preview.memberId} className="min-w-0 rounded border border-gray-700 bg-gray-950/50 p-3">
                <h4 className="font-medium text-gray-100">{preview.memberName}</h4>
                {preview.subject ? <p className="mt-1 text-xs text-gray-400">Subject: {preview.subject}</p> : null}
                <pre className="mt-2 whitespace-pre-wrap break-words font-sans text-sm text-gray-200">{preview.body}</pre>
                {preview.smsMeasurement ? <p className="mt-2 text-xs text-gray-400">Estimated text: {preview.smsMeasurement.segmentCount} segment{preview.smsMeasurement.segmentCount === 1 ? "" : "s"} · {preview.smsMeasurement.encoding.toUpperCase()}</p> : null}
              </article>)}
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" className="!min-h-[42px]" onClick={() => setPreparedReview(null)}>Back to review</Button>
                <Button className="!min-h-[42px]" disabled={confirmLoading || Date.parse(preparedReview.reviewExpiresAt) <= Date.now()}
                  onClick={() => void confirmReview()}>
                  {confirmLoading ? "Authorizing…" : `Confirm ${preparedReview.channel === "sms" ? "text" : "email"} delivery`}
                </Button>
                <Button variant="tertiary" className="!min-h-[42px]" onClick={refreshDetails}>Refresh updates</Button>
              </div>
              {confirmError ? <div role="alert" className="rounded border border-amber-700/60 bg-amber-950/20 p-3 text-sm text-amber-100">
                <p>Delivery could not be confirmed.</p><p className="mt-1 text-xs">{confirmError}</p>
              </div> : null}
            </section> : null}
          </> : null}
        </div>
      </Modal>
    </>
  );
};

export default ScheduleChangeSummaryPanel;
