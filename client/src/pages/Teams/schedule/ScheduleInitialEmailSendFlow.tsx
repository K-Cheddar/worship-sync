import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Button from "../../../components/Button/Button";
import Checkbox from "../../../components/Checkbox/Checkbox";
import SearchInput from "../../../components/Input/SearchInput";
import { authorizeTeamScheduleEmail, getTeamScheduleEmailOperation, getTeamScheduleEmailOperations,
  recoverTeamScheduleEmailOperation, reviewTeamScheduleEmail,
  type ScheduleEmailOperationStatus, type ScheduleEmailReview } from "../../../api/auth";
import type { TeamSchedule } from "../../../api/authTypes";
import { MemberNameWithIndicator } from "../components/CurrentUserMemberIndicator";
import ScheduleSendScopeNotice from "./ScheduleSendScopeNotice";
import type { ScheduleSendScope } from "./scheduleWorkspaceModel";

type EmailRecipient = ScheduleEmailReview["recipients"][number];

const emailRecipientStatusLabel = (status: string) => ({
  accepted: "accepted by provider", alreadyCovered: "already covered", queued: "queued",
  processing: "sending", waitingToRetry: "waiting to retry", suppressed: "not sent",
  failed: "failed", needsReview: "needs review",
}[status] || "status unavailable");

const recipientAssignmentProgress = (row: ScheduleEmailOperationStatus["recipients"][number]) => {
  const values = [
    Number(row.approvedAssignmentCount || 0) ? `${row.approvedAssignmentCount} approved` : "",
    Number(row.alreadyCoveredAssignmentCount || 0) ? `${row.alreadyCoveredAssignmentCount} already covered` : "",
    Number(row.deliveryAssignmentCount || 0) ? `${row.deliveryAssignmentCount} in this email` : "",
    Number(row.acceptedAssignmentCount || 0) ? `${row.acceptedAssignmentCount} accepted by provider` : "",
    Number(row.suppressedAssignmentCount || 0) ? `${row.suppressedAssignmentCount} not sent` : "",
    Number(row.uncertainAssignmentCount || 0) ? `${row.uncertainAssignmentCount} uncertain` : "",
  ].filter(Boolean);
  return values.join(" · ");
};

const ScheduleInitialEmailSendFlow = ({
  churchId,
  schedule,
  scheduleName,
  teamName,
  timeZone,
  sendScope,
  canDispatch,
  onSent,
}: {
  churchId: string;
  schedule: TeamSchedule;
  scheduleName: string;
  teamName: string;
  timeZone: string;
  sendScope?: ScheduleSendScope;
  canDispatch?: () => boolean;
  onSent?: () => void;
}) => {
  const identity = `${churchId}:${schedule.scheduleId}`;
  const snapshotIdentity = useMemo(() => JSON.stringify({
    scheduleId: schedule.scheduleId, published: schedule.published !== false,
    assignments: schedule.assignments, occurrences: schedule.occurrences || [], guests: schedule.guests || [],
  }), [schedule.assignments, schedule.guests, schedule.occurrences, schedule.published, schedule.scheduleId]);
  const [rows, setRows] = useState<EmailRecipient[]>([]);
  const [emailAvailable, setEmailAvailable] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [review, setReview] = useState<ScheduleEmailReview | null>(null);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [reviewExpired, setReviewExpired] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [operation, setOperation] = useState<ScheduleEmailOperationStatus | null>(null);
  const [statusError, setStatusError] = useState("");
  const [recoveryNeeded, setRecoveryNeeded] = useState(false);
  const [recoveryChecking, setRecoveryChecking] = useState(false);
  const selectionInitializedRef = useRef(false);
  const selectionIdentityRef = useRef(identity);
  const selectedIdsRef = useRef(selectedIds);
  const operationActiveRef = useRef(false);
  const pollCountRef = useRef(0);
  const polledOperationIdRef = useRef("");
  const sequenceRef = useRef(0);
  const currentIdentityRef = useRef(identity);
  const currentSnapshotRef = useRef(snapshotIdentity);
  currentIdentityRef.current = identity;
  currentSnapshotRef.current = snapshotIdentity;
  selectedIdsRef.current = selectedIds;
  operationActiveRef.current = Boolean(operation && ["pending", "claimed", "retryable_failure"].includes(operation.state));

  const loadRecipients = useCallback(async () => {
    const requestIdentity = identity;
    const requestSnapshot = snapshotIdentity;
    const sequence = ++sequenceRef.current;
    setLoading(true);
    setLoadError("");
    setError("");
    setReview(null);
    try {
      const [response, operationResponse] = await Promise.all([
        reviewTeamScheduleEmail(churchId, schedule.scheduleId),
        getTeamScheduleEmailOperations(churchId, schedule.scheduleId)
          .catch(() => ({ success: false, operations: [] })),
      ]);
      if (sequenceRef.current !== sequence || currentIdentityRef.current !== requestIdentity || currentSnapshotRef.current !== requestSnapshot) return;
      setRows(response.recipients || []);
      setEmailAvailable(response.channelAvailable);
      if (selectionIdentityRef.current !== requestIdentity) {
        selectionIdentityRef.current = requestIdentity;
        selectionInitializedRef.current = false;
        setOperation(null);
      }
      const eligibleIds = response.channelAvailable
        ? response.recipients.filter((row) => row.eligible).slice(0, response.maxRecipientsPerAction).map((row) => row.memberId) : [];
      if (!selectionInitializedRef.current) {
        setSelectedIds(eligibleIds);
        selectionInitializedRef.current = true;
      } else {
        const priorSelection = new Set(selectedIdsRef.current);
        setSelectedIds(eligibleIds.filter((memberId) => priorSelection.has(memberId)));
      }
      if (operationResponse.success) {
        const active = operationResponse.operations?.find((row) =>
          ["pending", "claimed", "retryable_failure", "review_required"].includes(row.state));
        setOperation(active || operationResponse.operations?.[0] || null);
        setStatusError("");
      } else setStatusError("Schedule email status could not be loaded. Your existing operation details are still available.");
      if (!response.channelAvailable) setNotice(response.unavailableReason || "Email delivery is unavailable right now.");
    } catch (caught) {
      if (sequenceRef.current === sequence && currentIdentityRef.current === requestIdentity) {
        setLoadError(caught instanceof Error ? caught.message : "Could not check schedule email eligibility.");
        setRows([]);
      }
    } finally {
      if (sequenceRef.current === sequence && currentIdentityRef.current === requestIdentity) setLoading(false);
    }
  }, [churchId, identity, schedule.scheduleId, snapshotIdentity]);

  useEffect(() => {
    void loadRecipients();
    return () => { sequenceRef.current += 1; };
  }, [loadRecipients]);

  useEffect(() => {
    if (!review?.reviewToken) {
      setReviewExpired(false);
      return;
    }
    const expiry = Date.parse(review.reviewExpiresAt);
    const checkExpiry = () => setReviewExpired(!Number.isFinite(expiry) || Date.now() >= expiry);
    checkExpiry();
    const timer = window.setInterval(checkExpiry, 1000);
    return () => window.clearInterval(timer);
  }, [review?.reviewExpiresAt, review?.reviewToken]);

  useEffect(() => {
    const operationId = operation?.operationId;
    if (!operationId || !operationActiveRef.current) return;
    if (polledOperationIdRef.current !== operationId) {
      polledOperationIdRef.current = operationId;
      pollCountRef.current = 24;
    }
    let stopped = false;
    let polling = false;
    let timer: number | undefined;
    const schedulePoll = () => {
      if (stopped || pollCountRef.current <= 0 || !operationActiveRef.current ||
          document.visibilityState === "hidden" || !navigator.onLine) return;
      timer = window.setTimeout(() => { void poll(); }, 15_000);
    };
    const poll = async () => {
      if (stopped || polling || !operationActiveRef.current) return;
      if (document.visibilityState === "hidden" || !navigator.onLine) return;
      polling = true;
      try {
        const response = await getTeamScheduleEmailOperation(churchId, schedule.scheduleId, operationId);
        if (stopped || currentIdentityRef.current !== identity) return;
        setOperation(response.operation);
        setStatusError("");
        pollCountRef.current -= 1;
        if (!["pending", "claimed", "retryable_failure"].includes(response.operation.state)) stopped = true;
      } catch (caught) {
        if (!stopped) setStatusError(caught instanceof Error ? caught.message : "Could not refresh email status.");
        pollCountRef.current -= 1;
      } finally {
        polling = false;
        schedulePoll();
      }
    };
    const resume = () => {
      if (stopped) return;
      if (timer) window.clearTimeout(timer);
      void poll();
    };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    void poll();
    return () => {
      stopped = true;
      if (timer) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
    };
  }, [churchId, identity, operation?.operationId, operation?.state, schedule.scheduleId]);

  const query = search.trim().toLocaleLowerCase();
  const visibleRows = rows.filter((row) => !query || row.memberName.toLocaleLowerCase().includes(query));
  const eligibleVisibleIds = visibleRows.filter((row) => row.eligible).map((row) => row.memberId);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const allVisibleSelected = eligibleVisibleIds.length > 0 && eligibleVisibleIds.every((id) => selectedSet.has(id));
  const selectedAssignments = rows.filter((row) => selectedSet.has(row.memberId)).reduce((total, row) => total + row.assignmentCount, 0);

  const updateSelection = (memberIds: string[], checked: boolean) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (checked) {
        for (const memberId of memberIds) {
          if (next.size >= (review?.maxRecipientsPerAction || 200)) break;
          next.add(memberId);
        }
      } else memberIds.forEach((memberId) => next.delete(memberId));
      return [...next];
    });
    setReview(null);
    setError("");
    setRecoveryNeeded(false);
    setNotice("Recipients changed. Review the email again before sending.");
  };

  const prepareReview = async () => {
    if (!selectedIds.length || loading || busy) return;
    const requestIdentity = identity;
    const requestSnapshot = snapshotIdentity;
    const sequence = ++sequenceRef.current;
    const requestedIds = [...selectedIds].sort();
    setBusy(true);
    setError("");
    setNotice("");
    setRecoveryNeeded(false);
    try {
      const response = await reviewTeamScheduleEmail(churchId, schedule.scheduleId, requestedIds);
      if (sequenceRef.current !== sequence || currentIdentityRef.current !== requestIdentity || currentSnapshotRef.current !== requestSnapshot) return;
      const returnedIds = [...response.selectedMemberIds].sort();
      if (JSON.stringify(returnedIds) !== JSON.stringify(requestedIds)) {
        setRows(response.recipients || []);
        setSelectedIds(returnedIds);
        throw new Error("Eligibility or assignment status changed. Review the updated recipients before sending.");
      }
      if (!response.channelAvailable || !response.reviewToken || !response.preview) {
        throw new Error(response.unavailableReason || "Email review is no longer available. Refresh eligibility and try again.");
      }
      setRows(response.recipients || []);
      setEmailAvailable(response.channelAvailable);
      setReview(response);
      setNotice("Review is current for five minutes. Nothing has been sent.");
    } catch (caught) {
      if (sequenceRef.current === sequence && currentIdentityRef.current === requestIdentity) {
        setError(caught instanceof Error ? caught.message : "Could not prepare the email review.");
        setReview(null);
      }
    } finally {
      if (sequenceRef.current === sequence && currentIdentityRef.current === requestIdentity) setBusy(false);
    }
  };

  const confirmSend = async () => {
    if (!review?.reviewToken || busy || !selectedIds.length) return;
    const reviewExpiry = Date.parse(review.reviewExpiresAt || "");
    if (reviewExpired || !Number.isFinite(reviewExpiry) || reviewExpiry <= Date.now()) {
      setReviewExpired(true);
      setError("This review expired. Refresh the review before confirming the email operation.");
      return;
    }
    if (canDispatch && !canDispatch()) {
      setReview(null);
      setError("The active schedule changed while you were reviewing. Refresh the schedule before sending.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    setRecoveryNeeded(false);
    try {
      const response = await authorizeTeamScheduleEmail(churchId, schedule.scheduleId, review.reviewToken);
      setOperation(response.operation);
      pollCountRef.current = 24;
      setReview(null);
      setNotice(`${response.operation.progress.total} schedule email notification${response.operation.progress.total === 1 ? " is" : "s are"} queued. You can leave this view while the existing scheduling processor works through the queue.`);
      onSent?.();
      void loadRecipients();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not send schedule email.");
      setRecoveryNeeded(true);
      setNotice("Confirmation is uncertain. Check whether the reviewed operation was queued before preparing another review.");
    } finally {
      setBusy(false);
    }
  };

  const checkAuthorizationRecovery = async () => {
    if (!review?.reviewToken || recoveryChecking) return;
    const requestIdentity = identity;
    setRecoveryChecking(true);
    setStatusError("");
    try {
      const response = await recoverTeamScheduleEmailOperation(churchId, schedule.scheduleId, review.reviewToken);
      if (currentIdentityRef.current !== requestIdentity) return;
      if (response.found && response.operation) {
        setError("");
        setOperation(response.operation);
        setReview(null);
        setRecoveryNeeded(false);
        setNotice("The reviewed email operation was found. Its current status is shown below.");
        onSent?.();
      } else {
        setError("");
        setRecoveryNeeded(false);
        setNotice("No queued operation was found. Refresh eligibility and review the email before confirming again.");
      }
    } catch (caught) {
      if (currentIdentityRef.current === requestIdentity) {
        setStatusError(caught instanceof Error ? caught.message : "Could not check schedule email status.");
      }
    } finally {
      if (currentIdentityRef.current === requestIdentity) setRecoveryChecking(false);
    }
  };

  const excluded = rows.filter((row) => !row.eligible);
  const scopeNotice = sendScope ? <ScheduleSendScopeNotice scope={sendScope} timeZone={timeZone} /> : null;
  const refreshOperationStatus = async () => {
    if (!operation) return;
    try {
      const response = await getTeamScheduleEmailOperation(churchId, schedule.scheduleId, operation.operationId, true);
      setOperation(response.operation);
      setStatusError("");
    } catch (caught) {
      setStatusError(caught instanceof Error ? caught.message : "Could not refresh email status.");
    }
  };

  return (
    <section className="space-y-4 p-4 sm:p-5" aria-labelledby="schedule-email-heading">
      <div>
        <h2 id="schedule-email-heading" className="text-lg font-semibold text-white">Review schedule email</h2>
        <p className="text-sm text-gray-300">{scheduleName} · {teamName} · assignments are grouped by volunteer.</p>
      </div>
      {schedule.published === false ? <p role="alert" className="rounded border border-amber-700 bg-amber-950/30 p-3 text-sm text-amber-100">Publish this schedule before reviewing or sending email.</p> : null}
      {scopeNotice}
      {notice ? <p role="status" className="text-sm text-sky-200">{notice}</p> : null}
      {error ? <p role="alert" className="text-sm text-red-200">{error}</p> : null}
      {recoveryNeeded && review?.reviewToken ? <div className="flex flex-wrap items-center gap-3 rounded border border-amber-700 bg-amber-950/30 p-3 text-sm text-amber-100">
        <span>Check the saved operation before preparing a new review.</span>
        <Button variant="secondary" disabled={busy || recoveryChecking} isLoading={recoveryChecking} onClick={() => void checkAuthorizationRecovery()}>Check email status</Button>
      </div> : null}
      {statusError ? <p role="status" className="text-sm text-amber-200">Email status could not refresh. Your queued operation remains saved; {statusError}</p> : null}
      {loadError ? <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded border border-amber-700 bg-amber-950/30 p-3 text-sm text-amber-100"><span>{loadError}</span><Button variant="secondary" disabled={loading || busy} isLoading={loading} onClick={() => void loadRecipients()}>Retry eligibility check</Button></div> : null}
      {loading ? <p role="status" className="text-sm text-gray-300">Checking current assignments, email preferences, contact details, and prior email coverage…</p> : null}
      {!loading && !loadError ? <>
        <dl className="grid grid-cols-2 gap-2 rounded border border-gray-700 bg-gray-950/40 p-3 text-sm sm:grid-cols-4">
          <div><dt className="text-gray-400">Assigned</dt><dd className="text-white">{rows.length}</dd></div>
          <div><dt className="text-gray-400">Eligible for email</dt><dd className="text-white">{rows.filter((row) => row.eligible).length}</dd></div>
          <div><dt className="text-gray-400">Selected</dt><dd className="text-white">{selectedIds.length}</dd></div>
          <div><dt className="text-gray-400">Selected assignments</dt><dd className="text-white">{selectedAssignments}</dd></div>
        </dl>
        {!review?.reviewToken ? <>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <SearchInput label="Search volunteers" value={search} onChange={(value) => setSearch(String(value))} placeholder="Search by name" disabled={busy} />
            <p className="pb-2 text-xs text-gray-400">Select up to {review?.maxRecipientsPerAction || 200} eligible volunteers. The server sends in bounded batches.</p>
          </div>
          <div className="max-h-80 overflow-y-auto rounded border border-gray-700 bg-gray-950/50">
            <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 border-b border-gray-700 bg-gray-900 px-3 py-3">
              <div className="flex items-center gap-3">
                <Checkbox aria-label="Select eligible volunteers shown" checked={allVisibleSelected} disabled={busy || !emailAvailable || !eligibleVisibleIds.length || !rows.some((row) => row.eligible)} onCheckedChange={(checked) => updateSelection(checked === true ? eligibleVisibleIds.filter((id) => !selectedSet.has(id)).slice(0, Math.max(0, (review?.maxRecipientsPerAction || 200) - selectedIds.length)) : eligibleVisibleIds, checked === true)} />
                <span className="text-sm text-gray-200">Select eligible shown</span><span className="text-xs text-gray-400">{visibleRows.length} shown</span>
              </div>
              <Button variant="textLink" disabled={busy || !selectedIds.length} onClick={() => updateSelection(selectedIds, false)}>Clear selection</Button>
            </div>
            <div className="divide-y divide-gray-800" role="list" aria-label="Email schedule recipients">
              {visibleRows.map((row) => (
                <div key={row.memberId} className="space-y-1 px-3 py-3" role="listitem">
                  <Checkbox label={<MemberNameWithIndicator name={row.memberName} memberId={row.memberId} />} checked={selectedSet.has(row.memberId)} disabled={busy || !emailAvailable || !row.eligible || (!selectedSet.has(row.memberId) && selectedIds.length >= (review?.maxRecipientsPerAction || 200))} onCheckedChange={(checked) => updateSelection([row.memberId], checked === true)} />
                  <p className={`pl-7 text-xs ${row.eligible ? "text-emerald-200" : "text-gray-400"}`}>{row.eligible ? `${row.assignmentCount} uncovered assignment${row.assignmentCount === 1 ? "" : "s"} · email ready` : row.reason}</p>
                  <p className="pl-7 text-xs text-gray-400" aria-label={`${row.memberName} assignment responses`}>{row.responseSummary.accepted} accepted · {row.responseSummary.pending} awaiting · {row.responseSummary.declined} declined</p>
                  {row.eligible ? <details className="pl-7 text-xs text-gray-400"><summary className="cursor-pointer">Assignments ({row.assignmentCount})</summary><ul className="mt-1 space-y-1">{row.assignments.map((assignment, index) => <li key={`${assignment.occurrenceId}:${index}`}>{assignment.serviceName} · {assignment.startsAt ? new Date(assignment.startsAt).toLocaleString(undefined, { timeZone: timeZone || "UTC", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "Date TBD"} — {assignment.positionName}</li>)}</ul></details> : null}
                </div>
              ))}
              {!visibleRows.length ? <p className="p-4 text-sm text-gray-400">No assigned volunteers match this search.</p> : null}
            </div>
          </div>
          {excluded.length ? <details className="rounded border border-gray-700 bg-gray-950/30 p-3"><summary className="cursor-pointer text-sm text-gray-300">Excluded volunteers ({excluded.length})</summary><ul className="mt-2 space-y-2 text-sm text-gray-400">{excluded.map((row) => <li key={row.memberId}><span className="text-gray-200">{row.memberName}</span> · {row.reason} · {row.totalAssignmentCount} assignment{row.totalAssignmentCount === 1 ? "" : "s"}</li>)}</ul></details> : null}
          <div className="flex flex-col gap-3 border-t border-gray-700 pt-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-gray-400">{selectedIds.length ? `${selectedIds.length} selected · ${selectedAssignments} uncovered assignments.` : "Select at least one eligible volunteer."}</p>
            <Button variant="cta" disabled={busy || !emailAvailable || !selectedIds.length || schedule.published === false} isLoading={busy} onClick={() => void prepareReview()}>Review email</Button>
          </div>
        </> : <>
          <div className="space-y-3 rounded border border-gray-700 bg-gray-950/40 p-4">
            <div><p className="text-sm font-medium text-white">Message preview for {review.preview?.recipientName}</p><p className="mt-1 text-xs text-gray-400">Personal response links are inserted for each recipient. Assignment details vary by volunteer.</p></div>
            <p className="text-sm font-medium text-gray-200">Subject: {review.preview?.subject}</p>
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-gray-950 p-3 text-sm leading-6 text-gray-200">{review.preview?.text}</pre>
          </div>
          <div className="rounded border border-amber-800/70 bg-amber-950/20 p-3 text-sm text-amber-100">
            <p>Queue {review.counts.selected} email{review.counts.selected === 1 ? "" : "s"} for {review.counts.selectedAssignments} uncovered assignments. The server rechecks the selected audience, schedule revision, permissions, preferences, contact details, assignment generations, and delivery coverage before queueing.</p>
            <p className="mt-2">This creates a durable email operation. The existing scheduling processor sends bounded batches and rechecks current eligibility; provider acceptance does not confirm inbox delivery.</p>
            {reviewExpired ? <p role="alert" className="mt-2">This review expired. Refresh the review before confirming.</p> : null}
          </div>
          <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap justify-end gap-2 border-t border-gray-700 bg-gray-950/95 px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur-sm sm:static sm:mx-0 sm:bg-transparent sm:px-0 sm:py-4 sm:pb-0">
            <Button variant="secondary" disabled={busy} onClick={() => { setReview(null); setNotice("Review canceled. Nothing was sent."); }}>Back to recipients</Button>
            {reviewExpired ? <Button variant="secondary" disabled={busy} isLoading={busy} onClick={() => { setReview(null); setError(""); void prepareReview(); }}>Refresh review</Button> : null}
            <Button variant="cta" disabled={busy || reviewExpired || schedule.published === false} isLoading={busy} onClick={() => void confirmSend()}>Confirm and queue email</Button>
          </div>
        </>}
      </> : null}
      {operation ? <div role="status" aria-live="polite" className="rounded border border-gray-700 bg-gray-950/40 p-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="font-medium text-white">Schedule email status · {operation.state === "completed" ? "Complete" : operation.state === "review_required" ? "Needs review" : operation.state === "claimed" ? "Sending" : operation.state === "retryable_failure" ? "Waiting to retry" : "Queued"}</p>
          <Button variant="textLink" onClick={() => void refreshOperationStatus()}>Refresh status</Button>
        </div>
        <p className="mt-1 text-gray-300">{operation.progress.accepted} accepted by the email provider. Provider acceptance does not confirm inbox delivery.</p>
        <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div><dt className="text-xs text-gray-400">Already covered</dt><dd className="text-white">{operation.progress.alreadyCovered}</dd></div>
          <div><dt className="text-xs text-gray-400">Queued</dt><dd className="text-white">{operation.progress.queued}</dd></div>
          <div><dt className="text-xs text-gray-400">In progress</dt><dd className="text-white">{operation.progress.processing}</dd></div>
          <div><dt className="text-xs text-gray-400">Waiting to retry</dt><dd className="text-white">{operation.progress.waitingToRetry}</dd></div>
          <div><dt className="text-xs text-gray-400">Suppressed</dt><dd className="text-white">{operation.progress.suppressed}</dd></div>
          <div><dt className="text-xs text-gray-400">Failed</dt><dd className="text-white">{operation.progress.failed}</dd></div>
          <div><dt className="text-xs text-gray-400">Needs review</dt><dd className="text-white">{operation.progress.needsReview}</dd></div>
          <div><dt className="text-xs text-gray-400">Recipients</dt><dd className="text-white">{operation.progress.total}</dd></div>
        </dl>
        {operation.message ? <p className="mt-3 text-amber-200">{operation.message}</p> : null}
        {operation.recipients.length ? <details className="mt-3"><summary className="cursor-pointer text-gray-300">Recipient status ({operation.recipients.length})</summary><ul className="mt-2 max-h-56 space-y-2 overflow-y-auto text-xs text-gray-300">{operation.recipients.map((row) => <li key={row.memberId}><span>{row.memberName} · {emailRecipientStatusLabel(row.status)}{row.reason ? ` · ${row.reason}` : ""}</span>{recipientAssignmentProgress(row) ? <span className="block pl-2 text-gray-400">{recipientAssignmentProgress(row)}</span> : null}</li>)}</ul></details> : null}
      </div> : null}
    </section>
  );
};

export default ScheduleInitialEmailSendFlow;
