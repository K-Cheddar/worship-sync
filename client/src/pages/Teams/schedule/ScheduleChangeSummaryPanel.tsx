import { useEffect, useRef, useState } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import Button from "../../../components/Button/Button";
import Modal from "../../../components/Modal/Modal";
import {
  getTeamScheduleChangeDetails,
  getTeamScheduleChangeSummary,
} from "../../../api/auth";
import type {
  TeamScheduleChangeAssignment,
  TeamScheduleChangeCommunicationEvidence,
  TeamScheduleChangeDetail,
  TeamScheduleChangeSummary,
} from "../../../api/authTypes";

type Props = {
  churchId: string;
  scheduleId: string;
  scheduleRevision: string;
  positionsRevision: string;
  serviceTimeZone?: string;
};

type SummaryState = "loading" | "ready" | "error";

const CATEGORY_LABELS: Record<TeamScheduleChangeDetail["category"], string> = {
  assignment_added: "Assignment added",
  assignment_removed: "Assignment removed",
  assignment_reassigned: "Volunteer changed",
  position_changed: "Position changed",
  position_name_changed: "Position name changed",
  service_details_changed: "Service details changed",
};

const evidenceLabel = (evidence: TeamScheduleChangeCommunicationEvidence) => {
  if (evidence.state === "provider_accepted") {
    const channel = evidence.channel === "sms" ? "text" : "email";
    return evidence.deliveryConfirmed
      ? `Delivery confirmed by ${channel}`
      : `Accepted by ${channel} provider`;
  }
  if (evidence.state === "uncertain") return "Delivery outcome needs review";
  if (evidence.state === "processing") return "Message processing";
  if (evidence.state === "retry_pending") return "Waiting to retry";
  if (evidence.state === "queued") return "Queued for delivery";
  if (evidence.state === "failed") return "Delivery failed";
  if (evidence.state === "history_incomplete") return "Communication history could not be fully checked";
  return "No matching initial message record found";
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
    return instant.toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
      ...(timeZone ? { timeZone } : {}),
    });
  } catch {
    return "Time unavailable";
  }
};

const serviceLine = (occurrence?: TeamScheduleChangeDetail["beforeOccurrence"], timeZone?: string) => {
  if (!occurrence) return "";
  return [occurrence.name || "Service", formatDate(occurrence.serviceDate || occurrence.startsAt),
    formatTime(occurrence.startsAt, timeZone)].join(" · ");
};

const assignmentLine = (assignment?: TeamScheduleChangeAssignment, timeZone?: string) => {
  if (!assignment) return "No current assignment";
  return [assignment.serviceName || "Service", assignment.positionName || assignment.positionId || "Position",
    formatDate(assignment.serviceDate || assignment.startsAt),
    formatTime(assignment.startsAt, timeZone)].filter(Boolean).join(" · ");
};

const personName = (change: TeamScheduleChangeDetail, memberId?: string) =>
  change.affectedPeople?.find((person) => person.memberId === memberId)?.name || "Former volunteer";

const changeHeading = (change: TeamScheduleChangeDetail) => {
  const beforeName = personName(change, change.before?.memberId);
  const afterName = personName(change, change.after?.memberId);
  if (change.category === "assignment_reassigned") return `${beforeName} → ${afterName}`;
  return `${personName(change, change.affectedMemberIds[0])} · ${CATEGORY_LABELS[change.category]}`;
};

const EvidenceList = ({
  evidence,
  serviceDetailsChanged,
}: {
  evidence?: TeamScheduleChangeCommunicationEvidence[];
  serviceDetailsChanged?: boolean;
}) => {
  if (!evidence?.length) return null;
  return (
    <div className="mt-2 space-y-1 text-xs text-gray-300">
      {evidence.map((item, index) => (
        <div key={`${item.state}:${item.channel}:${item.acceptedAt || item.updatedAt || index}`}>
          {evidenceLabel(item)}
          {item.acceptedAt ? ` · ${new Date(item.acceptedAt).toLocaleString()}` : ""}
          {serviceDetailsChanged && item.state === "provider_accepted"
            ? " · Earlier message details are unavailable"
            : ""}
          {item.note ? ` · ${item.note}` : ""}
        </div>
      ))}
    </div>
  );
};

const AssignmentDetail = ({
  label,
  assignment,
  timeZone,
  serviceDetailsChanged,
}: {
  label: string;
  assignment?: TeamScheduleChangeAssignment;
  timeZone?: string;
  serviceDetailsChanged?: boolean;
}) => {
  if (!assignment) return null;
  return (
    <div className="min-w-0">
      <div className="text-xs font-semibold uppercase tracking-wide text-gray-400">{label}</div>
      <div className="mt-1 break-words text-sm text-gray-100">{assignmentLine(assignment, timeZone)}</div>
      <EvidenceList evidence={assignment.communicationEvidence} serviceDetailsChanged={serviceDetailsChanged} />
    </div>
  );
};

const renderChangeDetails = (change: TeamScheduleChangeDetail, timeZone?: string) => {
  if (change.category === "service_details_changed") {
    return (
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <div className="min-w-0">
          <div className="text-xs font-semibold uppercase tracking-wide text-gray-400">Before</div>
          <p className="mt-1 break-words text-sm text-gray-100">{serviceLine(change.beforeOccurrence, timeZone)}</p>
          {change.beforeAssignments?.map((assignment) => (
            <AssignmentDetail key={`${assignment.memberId}:${assignment.cellKey}`} label="Position"
              assignment={assignment} timeZone={timeZone} serviceDetailsChanged />
          ))}
        </div>
        <div className="min-w-0">
          <div className="text-xs font-semibold uppercase tracking-wide text-gray-400">Now</div>
          <p className="mt-1 break-words text-sm text-gray-100">{serviceLine(change.afterOccurrence, timeZone)}</p>
          {change.afterAssignments?.map((assignment) => (
            <AssignmentDetail key={`${assignment.memberId}:${assignment.cellKey}`} label="Position"
              assignment={assignment} timeZone={timeZone} serviceDetailsChanged />
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="grid min-w-0 gap-3 sm:grid-cols-2">
      <AssignmentDetail label="Before" assignment={change.before} timeZone={timeZone} />
      <AssignmentDetail label="Now" assignment={change.after} timeZone={timeZone} />
    </div>
  );
};

const ScheduleChangeSummaryPanel = ({
  churchId,
  scheduleId,
  scheduleRevision,
  positionsRevision,
  serviceTimeZone,
}: Props) => {
  const requestSequence = useRef(0);
  const [summaryState, setSummaryState] = useState<SummaryState>("loading");
  const [summary, setSummary] = useState<TeamScheduleChangeSummary | null>(null);
  const [summaryError, setSummaryError] = useState("");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState("");
  const [details, setDetails] = useState<TeamScheduleChangeDetail[] | null>(null);
  const [detailsComplete, setDetailsComplete] = useState(true);
  const [detailsRetry, setDetailsRetry] = useState(0);

  useEffect(() => {
    const sequence = ++requestSequence.current;
    let active = true;
    setSummary(null);
    setSummaryError("");
    setSummaryState("loading");
    setDetailsOpen(false);
    setDetails(null);
    void getTeamScheduleChangeSummary(churchId, scheduleId).then((response) => {
      if (!active || sequence !== requestSequence.current) return;
      setSummary(response.state === "ready" ? response.summary : null);
      setSummaryState("ready");
    }).catch((error: unknown) => {
      if (!active || sequence !== requestSequence.current) return;
      setSummaryError(error instanceof Error ? error.message : "Could not load schedule changes.");
      setSummaryState("error");
    });
    return () => {
      active = false;
    };
  }, [churchId, scheduleId, scheduleRevision, positionsRevision]);

  useEffect(() => {
    if (!detailsOpen) return;
    const sequence = ++requestSequence.current;
    let active = true;
    setDetailsLoading(true);
    setDetailsError("");
    setDetails(null);
    void getTeamScheduleChangeDetails(churchId, scheduleId).then((response) => {
      if (!active || sequence !== requestSequence.current) return;
      setDetails(response.state === "ready" ? response.details : []);
      setSummary(response.summary);
      setDetailsComplete(response.communicationEvidenceComplete);
    }).catch((error: unknown) => {
      if (!active || sequence !== requestSequence.current) return;
      setDetailsError(error instanceof Error ? error.message : "Could not load change details.");
    }).finally(() => {
      if (active && sequence === requestSequence.current) setDetailsLoading(false);
    });
    return () => {
      active = false;
    };
  }, [churchId, scheduleId, detailsOpen, scheduleRevision, positionsRevision, detailsRetry]);

  if (summaryState === "loading" && !detailsOpen) {
    return <p role="status" className="mt-2 text-xs text-gray-400">Checking saved schedule changes…</p>;
  }
  if (summaryState === "error" && !detailsOpen) {
    return (
      <div role="alert" className="mt-2 flex min-w-0 flex-wrap items-center gap-2 rounded border border-amber-700/60 bg-amber-950/20 px-3 py-2 text-sm text-amber-100">
        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1">Schedule changes could not be checked.</span>
        <Button variant="tertiary" className="!min-h-[40px]" onClick={() => {
          setSummaryState("loading");
          setSummaryError("");
          const sequence = ++requestSequence.current;
          void getTeamScheduleChangeSummary(churchId, scheduleId).then((response) => {
            if (sequence !== requestSequence.current) return;
            setSummary(response.state === "ready" ? response.summary : null);
            setSummaryState("ready");
          }).catch((error: unknown) => {
            if (sequence !== requestSequence.current) return;
            setSummaryError(error instanceof Error ? error.message : "Could not load schedule changes.");
            setSummaryState("error");
          });
        }}>
          <RefreshCw className="mr-1 h-3.5 w-3.5" aria-hidden />
          Retry
        </Button>
        {summaryError ? <span className="min-w-0 text-xs text-amber-100/75">{summaryError}</span> : null}
      </div>
    );
  }
  return (
    <>
      {summary && summary.changeCount > 0 ? <section aria-labelledby="schedule-change-summary-heading"
        className="mt-2 flex min-w-0 flex-col gap-2 rounded-md border border-amber-700/50 bg-amber-950/20 px-3 py-2 text-sm text-amber-50 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 id="schedule-change-summary-heading" className="font-semibold">Schedule changes to review</h2>
          <p className="mt-0.5 break-words text-amber-100/80">
            {summary.changeCount} meaningful {summary.changeCount === 1 ? "difference" : "differences"} · {summary.affectedVolunteerCount} {summary.affectedVolunteerCount === 1 ? "volunteer affected" : "volunteers affected"}
          </p>
        </div>
        <Button variant="secondary" className="!min-h-[42px] shrink-0 self-start sm:self-auto" onClick={() => setDetailsOpen(true)}>
          Review changes
        </Button>
      </section> : null}
      <Modal isOpen={detailsOpen} onClose={() => setDetailsOpen(false)} title="Schedule changes"
        description="Read-only details of saved schedule differences and available communication evidence. No messages will be authorized or sent from this view."
        size="lg" contentClassName="max-h-[70vh] overflow-y-auto">
        <div className="space-y-4">
          <p className="text-sm text-gray-300">This view is read-only. It does not authorize or send messages.</p>
          <p className="text-xs text-gray-400">Earlier message text is not stored here. Delivery evidence can confirm a matching assignment and channel, but not exactly what the volunteer saw.</p>
          {detailsLoading ? <p role="status" className="text-sm text-gray-300">Loading saved changes…</p> : null}
          {detailsError ? (
            <div role="alert" className="rounded border border-amber-700/60 bg-amber-950/20 p-3 text-sm text-amber-100">
              <p>Change details could not be loaded.</p>
              <Button variant="tertiary" className="mt-2 !min-h-[40px]" onClick={() => {
                setDetails(null);
                setDetailsError("");
                setDetailsRetry((attempt) => attempt + 1);
              }}>Retry</Button>
            </div>
          ) : null}
          {!detailsLoading && details && !detailsComplete ? (
            <p role="status" className="rounded border border-amber-700/50 bg-amber-950/20 p-3 text-sm text-amber-100">
              Communication history is incomplete. Some previous delivery details may be unavailable.
            </p>
          ) : null}
          {!detailsLoading && details?.length === 0 ? (
            <p className="rounded border border-gray-700 bg-gray-900/50 p-3 text-sm text-gray-200">
              No outstanding schedule differences were found. The schedule may have changed while this view was opening.
            </p>
          ) : null}
          {!detailsLoading ? details?.map((change) => (
            <article key={change.changeId} className="min-w-0 rounded-md border border-gray-700 bg-gray-900/45 p-3">
              <h3 className="break-words text-sm font-semibold text-gray-100">{changeHeading(change)}</h3>
              <p className="mt-1 text-xs text-cyan-100">{CATEGORY_LABELS[change.category]}</p>
              <div className="mt-3">{renderChangeDetails(change, serviceTimeZone)}</div>
              {change.category === "service_details_changed" && change.communicationDetailsAvailable === false ? (
                <p className="mt-2 text-xs text-gray-400">The earlier message content was not stored, so this view cannot confirm which service details the volunteer received.</p>
              ) : null}
            </article>
          )) : null}
        </div>
      </Modal>
    </>
  );
};

export default ScheduleChangeSummaryPanel;
