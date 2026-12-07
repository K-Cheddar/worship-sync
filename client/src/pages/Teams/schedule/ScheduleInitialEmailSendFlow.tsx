import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Button from "../../../components/Button/Button";
import Checkbox from "../../../components/Checkbox/Checkbox";
import SearchInput from "../../../components/Input/SearchInput";
import { reviewTeamScheduleEmail, sendTeamSchedule, type ScheduleEmailReview } from "../../../api/auth";
import type { TeamSchedule } from "../../../api/authTypes";
import { MemberNameWithIndicator } from "../components/CurrentUserMemberIndicator";
import ScheduleSendScopeNotice from "./ScheduleSendScopeNotice";
import type { ScheduleSendScope } from "./scheduleWorkspaceModel";

type EmailRecipient = ScheduleEmailReview["recipients"][number];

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
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [result, setResult] = useState<Awaited<ReturnType<typeof sendTeamSchedule>> | null>(null);
  const sequenceRef = useRef(0);
  const currentIdentityRef = useRef(identity);
  const currentSnapshotRef = useRef(snapshotIdentity);
  currentIdentityRef.current = identity;
  currentSnapshotRef.current = snapshotIdentity;

  const loadRecipients = useCallback(async () => {
    const requestIdentity = identity;
    const requestSnapshot = snapshotIdentity;
    const sequence = ++sequenceRef.current;
    setLoading(true);
    setLoadError("");
    setError("");
    setReview(null);
    try {
      const response = await reviewTeamScheduleEmail(churchId, schedule.scheduleId);
      if (sequenceRef.current !== sequence || currentIdentityRef.current !== requestIdentity || currentSnapshotRef.current !== requestSnapshot) return;
      setRows(response.recipients || []);
      setEmailAvailable(response.channelAvailable);
      setSelectedIds(response.channelAvailable ? response.recipients.filter((row) => row.eligible).slice(0, response.maxRecipientsPerAction).map((row) => row.memberId) : []);
      if (!response.channelAvailable) setNotice(response.unavailableReason || "Email delivery is unavailable right now.");
      setResult(null);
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
          if (next.size >= (review?.maxRecipientsPerAction || 12)) break;
          next.add(memberId);
        }
      } else memberIds.forEach((memberId) => next.delete(memberId));
      return [...next];
    });
    setReview(null);
    setError("");
    setResult(null);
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
    if (canDispatch && !canDispatch()) {
      setReview(null);
      setError("The active schedule changed while you were reviewing. Refresh the schedule before sending.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await sendTeamSchedule(churchId, schedule.scheduleId, review.reviewToken);
      setResult(response);
      setReview(null);
      setNotice(`${response.notified || 0} email${response.notified === 1 ? " was" : "s were"} accepted by the email provider. Provider acceptance does not confirm inbox delivery.`);
      onSent?.();
    } catch (caught) {
      setReview(null);
      setError(caught instanceof Error ? caught.message : "Could not send schedule email.");
      setNotice("The review has been closed. Check message status and prepare a fresh review before trying again.");
    } finally {
      setBusy(false);
    }
  };

  const excluded = rows.filter((row) => !row.eligible);
  const scopeNotice = sendScope ? <ScheduleSendScopeNotice scope={sendScope} timeZone={timeZone} /> : null;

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
            <p className="pb-2 text-xs text-gray-400">Select up to 12 volunteers per email send. Review remaining volunteers after status refresh.</p>
          </div>
          <div className="max-h-80 overflow-y-auto rounded border border-gray-700 bg-gray-950/50">
            <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 border-b border-gray-700 bg-gray-900 px-3 py-3">
              <div className="flex items-center gap-3">
                <Checkbox aria-label="Select eligible volunteers shown" checked={allVisibleSelected} disabled={busy || !emailAvailable || !eligibleVisibleIds.length || !rows.some((row) => row.eligible)} onCheckedChange={(checked) => updateSelection(checked === true ? eligibleVisibleIds.slice(0, Math.max(0, 12 - selectedIds.length)) : eligibleVisibleIds, checked === true)} />
                <span className="text-sm text-gray-200">Select eligible shown</span><span className="text-xs text-gray-400">{visibleRows.length} shown</span>
              </div>
              <Button variant="textLink" disabled={busy || !selectedIds.length} onClick={() => updateSelection(selectedIds, false)}>Clear selection</Button>
            </div>
            <div className="divide-y divide-gray-800" role="list" aria-label="Email schedule recipients">
              {visibleRows.map((row) => (
                <div key={row.memberId} className="space-y-1 px-3 py-3" role="listitem">
                  <Checkbox label={<MemberNameWithIndicator name={row.memberName} memberId={row.memberId} />} checked={selectedSet.has(row.memberId)} disabled={busy || !emailAvailable || !row.eligible || (!selectedSet.has(row.memberId) && selectedIds.length >= 12)} onCheckedChange={(checked) => updateSelection([row.memberId], checked === true)} />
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
            <p>Send {review.counts.selected} email{review.counts.selected === 1 ? "" : "s"} for {review.counts.selectedAssignments} uncovered assignments. The server rechecks the selected audience, schedule revision, permissions, preferences, contact details, and delivery coverage before sending.</p>
            <p className="mt-2">Email provider acceptance is recorded per recipient. Manual schedule email runs in this request and is not a background queue. The provider can accept a message without confirming inbox delivery.</p>
          </div>
          <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap justify-end gap-2 border-t border-gray-700 bg-gray-950/95 px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur-sm sm:static sm:mx-0 sm:bg-transparent sm:px-0 sm:py-4 sm:pb-0">
            <Button variant="secondary" disabled={busy} onClick={() => { setReview(null); setNotice("Review canceled. Nothing was sent."); }}>Back to recipients</Button>
            <Button variant="cta" disabled={busy || schedule.published === false} isLoading={busy} onClick={() => void confirmSend()}>Confirm and send email</Button>
          </div>
        </>}
      </> : null}
      {result ? <div role="status" aria-live="polite" className="rounded border border-gray-700 bg-gray-950/40 p-4 text-sm">
        <p className="font-medium text-white">{result.notified} email{result.notified === 1 ? " was" : "s were"} accepted by the email provider.</p>
        <p className="mt-1 text-gray-300">Provider acceptance does not confirm inbox delivery.</p>
        <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {result.eligibleRecipientCount !== undefined ? <div><dt className="text-xs text-gray-400">Eligible recipients</dt><dd className="text-white">{result.eligibleRecipientCount}</dd></div> : null}
          {result.alreadyNotifiedRecipientCount !== undefined ? <div><dt className="text-xs text-gray-400">Already covered</dt><dd className="text-white">{result.alreadyNotifiedRecipientCount}</dd></div> : null}
          {result.pendingCount ? <div><dt className="text-xs text-gray-400">Waiting for a result</dt><dd className="text-white">{result.pendingCount}</dd></div> : null}
          {result.failedCount ? <div><dt className="text-xs text-gray-400">Failed</dt><dd className="text-white">{result.failedCount}</dd></div> : null}
          {result.reviewRequiredCount ? <div><dt className="text-xs text-gray-400">Needs status review</dt><dd className="text-white">{result.reviewRequiredCount}</dd></div> : null}
          {result.unreachableMemberIds.length ? <div><dt className="text-xs text-gray-400">No valid contact</dt><dd className="text-white">{result.unreachableMemberIds.length}</dd></div> : null}
          {result.preferenceSkippedRecipientCount ? <div><dt className="text-xs text-gray-400">Skipped by preferences</dt><dd className="text-white">{result.preferenceSkippedRecipientCount}</dd></div> : null}
        </dl>
      </div> : null}
    </section>
  );
};

export default ScheduleInitialEmailSendFlow;
