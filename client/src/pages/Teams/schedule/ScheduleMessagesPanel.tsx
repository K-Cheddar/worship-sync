import { useCallback, useEffect, useRef, useState } from "react";
import { getNotificationIntents, getTeamScheduleEmailOperation, getTeamScheduleEmailOperations,
  type ScheduleEmailOperationStatus } from "../../../api/auth";
import type { NotificationIntent, PublishedScheduleNotificationStatus, ScheduleCommunicationCoverage, TeamRosterMember } from "../../../api/authTypes";
import Button from "../../../components/Button/Button";
import Drawer from "../../../components/Drawer/Drawer";
import SearchInput from "../../../components/Input/SearchInput";
import { scheduleMemberName } from "../teamsUtils";
import ScheduleReplacementInvitationForm, { type ScheduleReplacementVacancy } from "./ScheduleReplacementInvitationForm";
import { MemberNameWithIndicator } from "../components/CurrentUserMemberIndicator";
import { isReplacementInvitationResolved } from "./scheduleDeclines";
import ScheduleResponseIndicator from "./ScheduleResponseIndicator";
import type { ScheduleCommunicationRecipient } from "./scheduleCommunicationModel";
import { shadowKindLabel } from "../teamsUtils";
import { mergeScheduleNotificationIntents } from "./scheduleNotificationHistory";

type ScheduleMessageCounts = {
  requested: number;
  accepted: number;
  delivered: number;
  failed: number;
  uncertain: number;
  responded: number;
  waiting: number;
  optedOut: number;
  emailAccepted: number;
  emailPending: number;
  emailNeedsReview: number;
  smsAccepted?: number;
  smsPending?: number;
  smsNeedsReview?: number;
  smsFailed?: number;
  smsUncertain?: number;
  smsReviewRequired?: number;
  smsSegments?: number;
};

type ScheduleMessagesPanelProps = {
  churchId?: string;
  scheduleId?: string;
  scheduleName?: string;
  teamName?: string;
  startDate?: string;
  endDate?: string;
  published?: boolean;
  reviewAvailable?: boolean;
  recipients?: ScheduleCommunicationRecipient[];
  coverage?: ScheduleCommunicationCoverage | null;
  onOpenSendSchedule?: () => void;
  historyError?: boolean;
  onRetryHistory?: () => void;
  onRefresh?: () => Promise<unknown> | unknown;
  refreshing?: boolean;
  coverageRefreshing?: boolean;
  coverageError?: boolean;
  canOpenMessagesWorkspace?: boolean;
  onOpenMessagesWorkspace?: () => void;
  permissionScope?: string;
  fetchRecipientHistory?: (memberId: string, cursor?: string) => Promise<NotificationIntent[] | { intents: NotificationIntent[]; nextCursor?: string }>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  intents: NotificationIntent[];
  publishedScheduleNotification: PublishedScheduleNotificationStatus | null;
  members: TeamRosterMember[];
  duplicateFirstNames: Set<string>;
  counts: ScheduleMessageCounts;
  loading: boolean;
  nextCursor: string;
  sendingIntentId: string;
  getVolunteerResponse: (intent: NotificationIntent) => string;
  onSend: (intent: NotificationIntent) => void;
  onCloseInvitation: (intent: NotificationIntent) => void;
  onReviewReplacementEmail?: (intent: NotificationIntent) => void;
  onLoadOlder: () => void;
  replacementVacancies?: ScheduleReplacementVacancy[];
  onPrepareReplacement?: (vacancy: ScheduleReplacementVacancy, memberId: string, channel: "sms" | "email") => Promise<void>;
  replacementPrefill?: { occurrenceId: string; cellKey: string; memberId: string };
  showManualEmailOperationStatus?: boolean;
};

const deliveryStatusLabel = (intent: NotificationIntent) => {
  if (intent.channel === "email") {
    if (intent.status === "sent") return "Accepted by provider";
    if (["unknown", "review_required"].includes(intent.status)) return "Needs review";
    if (intent.status === "retryable_failure") return "Retry pending";
    if (intent.status === "failed") return "Failed";
    if (intent.status === "suppressed") return "Not sent";
    if (intent.status === "sending") return "Sending";
    if (intent.status === "ready" && intent.preparationEligibility) return "Eligibility check pending";
    if (intent.status === "ready") return "Queued";
    return intent.status;
  }
  const status = intent.attemptStatus || intent.status;
  const wasSent = intent.status === "sent" || ["accepted", "sent", "delivered", "undelivered"].includes(status);
  if (!wasSent && (intent.status === "unknown" || intent.attemptOutcome === "unknown")) {
    return "We couldn't confirm whether this text was sent";
  }
  if (wasSent) {
    if (status === "delivered") return "Delivered by provider callback";
    if (status === "undelivered" || status === "failed") return "Provider reports delivery failed";
    return "Accepted by provider · waiting for delivery confirmation";
  }
  if (status === "sending") return "Sending";
  if (status === "failed") return "Failed";
  if (status === "suppressed") return "Not sent";
  if (status === "preview" || status === "ready") return "Ready to send";
  if (status === "pending") return "Waiting for delivery confirmation";
  return status;
};

const preparationEligibilityLabel = (reason: string) => ({
  email_contact_unavailable: "No email address was available at preparation.",
  email_preference_disabled: "Schedule email was turned off for this account at preparation.",
  account_not_active: "The linked account was inactive at preparation.",
  assignment_not_current: "The assignment was not on the active roster at preparation.",
  guest_assignment_unsupported: "Guest assignments are not included in automatic schedule email.",
}[reason] || "This recipient was not eligible at preparation.");

const manualEmailRecipientStatusLabel = (status: string) => ({
  accepted: "accepted by provider", alreadyCovered: "already covered", queued: "queued",
  processing: "sending", waitingToRetry: "waiting to retry", suppressed: "not sent",
  failed: "failed", needsReview: "needs review",
}[status] || "status unavailable");

const manualEmailAssignmentProgress = (row: ScheduleEmailOperationStatus["recipients"][number]) => [
  Number(row.approvedAssignmentCount || 0) ? `${row.approvedAssignmentCount} approved` : "",
  Number(row.alreadyCoveredAssignmentCount || 0) ? `${row.alreadyCoveredAssignmentCount} already covered` : "",
  Number(row.deliveryAssignmentCount || 0) ? `${row.deliveryAssignmentCount} in this email` : "",
  Number(row.acceptedAssignmentCount || 0) ? `${row.acceptedAssignmentCount} accepted by provider` : "",
  Number(row.suppressedAssignmentCount || 0) ? `${row.suppressedAssignmentCount} not sent` : "",
  Number(row.uncertainAssignmentCount || 0) ? `${row.uncertainAssignmentCount} uncertain` : "",
].filter(Boolean).join(" · ");

const ScheduleMessagesPanel = ({
  churchId = "",
  scheduleId = "",
  scheduleName = "Schedule",
  teamName = "Team",
  startDate,
  endDate,
  published = true,
  reviewAvailable = true,
  recipients = [],
  coverage = null,
  onOpenSendSchedule = () => undefined,
  historyError = false,
  onRetryHistory = () => undefined,
  onRefresh,
  refreshing = false,
  coverageRefreshing = false,
  coverageError = false,
  canOpenMessagesWorkspace = false,
  onOpenMessagesWorkspace,
  permissionScope = "edit",
  fetchRecipientHistory,
  open,
  onOpenChange,
  intents,
  publishedScheduleNotification,
  members,
  duplicateFirstNames,
  counts,
  loading,
  nextCursor,
  sendingIntentId,
  getVolunteerResponse,
  onSend,
  onCloseInvitation,
  onReviewReplacementEmail,
  onLoadOlder,
  replacementVacancies = [],
  onPrepareReplacement,
  replacementPrefill,
  showManualEmailOperationStatus = false,
}: ScheduleMessagesPanelProps) => {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "contacted" | "not_contacted" | "awaiting" | "attention" | "accepted" | "declined">("all");
  const [expandedMemberId, setExpandedMemberId] = useState("");
  const [manualEmailOperations, setManualEmailOperations] = useState<ScheduleEmailOperationStatus[]>([]);
  const [manualEmailPages, setManualEmailPages] = useState<Record<"active" | "review" | "completed", { hasMore: boolean; nextCursor: string }>>({
    active: { hasMore: false, nextCursor: "" }, review: { hasMore: false, nextCursor: "" },
    completed: { hasMore: false, nextCursor: "" },
  });
  const [loadingMoreOperations, setLoadingMoreOperations] = useState<"active" | "review" | "completed" | "">("");
  const [manualEmailStatusError, setManualEmailStatusError] = useState("");
  const [recipientHistory, setRecipientHistory] = useState<Record<string, { loading: boolean; loaded: boolean; error: boolean; intents: NotificationIntent[]; nextCursor: string; pageDepth: number; updatedAt: number }>>({});
  const scopeKey = JSON.stringify([churchId, scheduleId, permissionScope]);
  const recipientRequestGeneration = useRef(new Map<string, number>());
  const recipientRequests = useRef(new Map<string, { cursor: string; promise: Promise<void> }>());
  const openRef = useRef(open);
  const activeScopeRef = useRef(scopeKey);
  const historyKey = (memberId: string) => `${scopeKey}:${memberId}`;
  const count = (predicate: (recipient: ScheduleCommunicationRecipient) => boolean) =>
    recipients.filter((recipient) => recipient.primaryAssignments.length > 0 && predicate(recipient)).length;
  const hasActiveEmailOperation = manualEmailOperations.some((operation) =>
    ["pending", "claimed", "retryable_failure"].includes(operation.state));
  const mergeEmailOperations = useCallback((incoming: ScheduleEmailOperationStatus[]) => {
    setManualEmailOperations((current) => {
      const byId = new Map(current.map((operation) => [operation.operationId, operation]));
      incoming.forEach((operation) => byId.set(operation.operationId, operation));
      const priority = (operation: ScheduleEmailOperationStatus) =>
        ["pending", "claimed", "retryable_failure"].includes(operation.state) ? 0
          : operation.state === "review_required" ? 1 : 2;
      return [...byId.values()].sort((left, right) => priority(left) - priority(right) ||
        String(right.authorizedAt || "").localeCompare(String(left.authorizedAt || "")));
    });
  }, []);
  const manualEmailOperation = manualEmailOperations[0] || null;
  const contactCountIsExact = coverage?.complete === true && recipients.every((recipient) =>
    recipient.primaryAssignments.length === 0 || !recipient.coverageUnclear,
  );
  const attentionCountIsExact = coverage?.complete === true && coverage.issuesComplete === true && recipients.every((recipient) =>
    recipient.primaryAssignments.length === 0 || !recipient.attentionInformationIncomplete,
  );
  const filters = [
    { id: "all" as const, label: "All", amount: recipients.length },
    { id: "contacted" as const, label: "Contacted", amount: count((recipient) => recipient.contacted) },
    { id: "not_contacted" as const, label: "Not yet contacted", amount: count((recipient) => recipient.notContacted) },
    { id: "awaiting" as const, label: "Awaiting response", amount: count((recipient) => recipient.hasPendingResponse) },
    { id: "attention" as const, label: "Needs attention", amount: count((recipient) => recipient.attention) },
    { id: "accepted" as const, label: "Accepted all", amount: count((recipient) => recipient.acceptedEveryAssignment) },
    { id: "declined" as const, label: "Declined any", amount: count((recipient) => recipient.hasDeclinedResponse) },
  ];
  const visibleRecipients = recipients.filter((recipient) => {
    const matchesSearch = !search.trim() || recipient.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase());
    const matchesFilter = filter === "all" ||
      (filter === "contacted" && recipient.primaryAssignments.length > 0 && recipient.contacted) ||
      (filter === "not_contacted" && recipient.primaryAssignments.length > 0 && recipient.notContacted) ||
      (filter === "awaiting" && recipient.primaryAssignments.length > 0 && recipient.hasPendingResponse) ||
      (filter === "attention" && recipient.primaryAssignments.length > 0 && recipient.attention) ||
      (filter === "accepted" && recipient.primaryAssignments.length > 0 && recipient.acceptedEveryAssignment) ||
      (filter === "declined" && recipient.primaryAssignments.length > 0 && recipient.hasDeclinedResponse);
    return matchesSearch && matchesFilter;
  });
  useEffect(() => {
    openRef.current = open;
    if (open) return;
    recipientRequestGeneration.current.forEach((generation, key) => recipientRequestGeneration.current.set(key, generation + 1));
    recipientRequests.current.clear();
    setExpandedMemberId("");
    setRecipientHistory((current) => Object.fromEntries(Object.entries(current).map(([key, value]) => [
      key, value.loading ? { ...value, loading: false } : value,
    ])));
  }, [open]);
  useEffect(() => {
    activeScopeRef.current = scopeKey;
    const generationByKey = recipientRequestGeneration.current;
    const requestsByKey = recipientRequests.current;
    return () => {
      if (activeScopeRef.current !== scopeKey) return;
      activeScopeRef.current = "";
      generationByKey.forEach((generation, key) => generationByKey.set(key, generation + 1));
      requestsByKey.clear();
    };
  }, [scopeKey]);
  useEffect(() => {
    recipientRequestGeneration.current.clear();
    recipientRequests.current.clear();
    setManualEmailOperations([]);
    setManualEmailPages({ active: { hasMore: false, nextCursor: "" },
      review: { hasMore: false, nextCursor: "" }, completed: { hasMore: false, nextCursor: "" } });
    setLoadingMoreOperations("");
    setManualEmailStatusError("");
    setRecipientHistory({});
    setExpandedMemberId("");
  }, [scopeKey]);
  useEffect(() => {
    if (!showManualEmailOperationStatus || !open || !churchId || !scheduleId) return;
    let stopped = false;
    let timer: number | undefined;
    let requestsLeft = 24;
    let requestInFlight = false;
    const schedulePoll = () => {
      if (stopped || requestsLeft <= 0 || document.visibilityState === "hidden" || !navigator.onLine ||
          !hasActiveEmailOperation) return;
      timer = window.setTimeout(() => { void refresh(); }, 15_000);
    };
    const refresh = async () => {
      if (stopped || requestInFlight) return;
      if (document.visibilityState === "hidden" || !navigator.onLine) return;
      requestInFlight = true;
      try {
        const response = await getTeamScheduleEmailOperations(churchId, scheduleId);
        if (stopped || activeScopeRef.current !== scopeKey) return;
        mergeEmailOperations(response.operations || []);
        if (response.pages) setManualEmailPages((current) => ({ ...current, ...response.pages }));
        setManualEmailStatusError("");
        requestsLeft -= 1;
      } catch (error) {
        if (!stopped) setManualEmailStatusError(error instanceof Error ? error.message : "Could not refresh schedule email status.");
        requestsLeft -= 1;
      } finally {
        requestInFlight = false;
        schedulePoll();
      }
    };
    const resume = () => { if (!stopped) { if (timer) window.clearTimeout(timer); void refresh(); } };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    void refresh();
    return () => {
      stopped = true;
      if (timer) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
    };
  }, [churchId, open, scheduleId, scopeKey, showManualEmailOperationStatus, hasActiveEmailOperation,
    mergeEmailOperations]);
  const loadRecipientHistory = async (memberId: string, cursor = "", force = false) => {
    const key = historyKey(memberId);
    const cached = recipientHistory[key];
    if (!openRef.current || activeScopeRef.current !== scopeKey ||
      (!cursor && !force && cached?.loaded && Date.now() - cached.updatedAt < 60_000)) return;
    const existing = recipientRequests.current.get(key);
    if (existing && (!force || !existing.cursor)) return existing.promise;
    const generation = (recipientRequestGeneration.current.get(key) || 0) + 1;
    recipientRequestGeneration.current.set(key, generation);
    setRecipientHistory((current) => ({
      ...current,
      [key]: { loading: true, loaded: Boolean(current[key]?.loaded), error: false,
        intents: current[key]?.intents || [], nextCursor: current[key]?.nextCursor || "",
        pageDepth: current[key]?.pageDepth || 0, updatedAt: current[key]?.updatedAt || 0 },
    }));
    const request = (async () => {
      try {
        if (!fetchRecipientHistory && (!churchId || !scheduleId)) throw new Error("Schedule history is not available.");
        const response = fetchRecipientHistory
          ? await fetchRecipientHistory(memberId, cursor || undefined)
          : await getNotificationIntents(churchId, { scheduleId, memberId, cursor: cursor || undefined, limit: 10, includeReplacementClaims: false });
        if (!openRef.current || activeScopeRef.current !== scopeKey || recipientRequestGeneration.current.get(key) !== generation) return;
        const incoming = Array.isArray(response) ? response : response.intents || [];
        setRecipientHistory((current) => {
          const latest = current[key];
          const preservePages = Boolean(cursor || (force && (latest?.pageDepth || 0) > 1));
          return { ...current, [key]: {
            loading: false, loaded: true, error: false,
            intents: mergeScheduleNotificationIntents(preservePages ? latest?.intents || [] : [], incoming),
            nextCursor: cursor && !Array.isArray(response)
              ? response.nextCursor || ""
              : force && (latest?.pageDepth || 0) > 1
                ? latest?.nextCursor || ""
                : Array.isArray(response) ? "" : response.nextCursor || "",
            pageDepth: cursor ? (latest?.pageDepth || 1) + 1 : latest?.pageDepth || 1,
            updatedAt: Date.now(),
          } };
        });
      } catch {
        if (!openRef.current || activeScopeRef.current !== scopeKey || recipientRequestGeneration.current.get(key) !== generation) return;
        setRecipientHistory((current) => ({ ...current, [key]: {
          loading: false, loaded: Boolean(current[key]?.loaded), error: true,
          intents: current[key]?.intents || [], nextCursor: current[key]?.nextCursor || "",
          pageDepth: current[key]?.pageDepth || 0, updatedAt: current[key]?.updatedAt || 0,
        } }));
      } finally {
        if (recipientRequestGeneration.current.get(key) === generation) recipientRequests.current.delete(key);
      }
    })();
    recipientRequests.current.set(key, { cursor, promise: request });
    return request;
  };
  const openRecipient = (memberId: string) => {
    if (expandedMemberId === memberId) {
      setExpandedMemberId("");
      return;
    }
    setExpandedMemberId(memberId);
    void loadRecipientHistory(memberId);
  };
  const refreshCenter = async () => {
    const results = await Promise.allSettled([
      Promise.resolve().then(() => onRefresh?.()),
      ...(expandedMemberId ? [loadRecipientHistory(expandedMemberId, "", true)] : []),
    ]);
    const failure = results.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  };
  const refreshManualEmailStatus = async () => {
    if (!churchId || !scheduleId) return;
    const requestedScope = scopeKey;
    try {
      const response = await getTeamScheduleEmailOperations(churchId, scheduleId);
      if (activeScopeRef.current !== requestedScope) return;
      mergeEmailOperations(response.operations || []);
      if (response.pages) setManualEmailPages((current) => ({ ...current, ...response.pages }));
      const currentOperationId = manualEmailOperation?.operationId || response.operations?.[0]?.operationId;
      if (currentOperationId) {
        const detail = await getTeamScheduleEmailOperation(churchId, scheduleId, currentOperationId, true);
        if (activeScopeRef.current === requestedScope) mergeEmailOperations([detail.operation]);
      }
      setManualEmailStatusError("");
    } catch (error) {
      if (activeScopeRef.current === requestedScope) {
        setManualEmailStatusError(error instanceof Error ? error.message : "Could not refresh schedule email status.");
      }
    }
  };
  const refreshManualEmailOperation = async (operationId: string) => {
    const requestedScope = scopeKey;
    try {
      const response = await getTeamScheduleEmailOperation(churchId, scheduleId, operationId, true);
      if (activeScopeRef.current === requestedScope) {
        mergeEmailOperations([response.operation]);
        setManualEmailStatusError("");
      }
    } catch (error) {
      if (activeScopeRef.current === requestedScope) {
        setManualEmailStatusError(error instanceof Error ? error.message : "Could not refresh schedule email status.");
      }
    }
  };
  const loadMoreEmailOperations = async (group: "active" | "review" | "completed") => {
    const cursor = manualEmailPages[group].nextCursor;
    if (!cursor || loadingMoreOperations) return;
    const requestedScope = scopeKey;
    setLoadingMoreOperations(group);
    try {
      const response = await getTeamScheduleEmailOperations(churchId, scheduleId, { group, cursor });
      if (activeScopeRef.current !== requestedScope) return;
      mergeEmailOperations(response.operations || []);
      if (response.pages) setManualEmailPages((current) => ({ ...current, ...response.pages }));
      setManualEmailStatusError("");
    } catch (error) {
      if (activeScopeRef.current === requestedScope) {
        setManualEmailStatusError(error instanceof Error ? error.message : "Could not load older email operations.");
      }
    } finally {
      if (activeScopeRef.current === requestedScope) setLoadingMoreOperations("");
    }
  };
  const summaryCount = (value: number, singular: string, plural = `${singular}s`) => `${value} ${value === 1 ? singular : plural}`;
  const contextDate = startDate && endDate ? `${startDate} – ${endDate}` : startDate || endDate || "Schedule dates not set";

  return (
  <Drawer
    isOpen={open}
    onClose={() => onOpenChange(false)}
    title="Schedule messages"
    position="right"
    size="xl"
    showBackdrop
    className="!max-w-[min(72rem,calc(100vw-2rem))] sm:!w-[min(72rem,calc(100vw-2rem))] max-sm:!max-w-full max-sm:!w-full"
    contentPadding="p-0"
    contentClassName="scrollbar-variable min-h-0 flex-1 overflow-y-auto p-4 sm:p-5"
  >
    <div className="mb-5 space-y-4">
      <div>
        <p className="text-base font-semibold text-gray-100">{scheduleName}</p>
        <p className="mt-1 text-sm text-gray-300">{teamName} · {contextDate} · {published ? "Published" : "Draft"}</p>
      </div>
      <p className="text-sm text-gray-300">
        This view follows current assignments. Responses, accepted schedule contacts, and message delivery have separate statuses.
      </p>
      <div className="flex flex-wrap gap-2" aria-label="Schedule communication actions">
        <Button variant="secondary" disabled={!onRefresh || refreshing} isLoading={refreshing} onClick={() => void refreshCenter().catch(() => undefined)}>
          Refresh status
        </Button>
        <Button variant="cta" disabled={!reviewAvailable} onClick={onOpenSendSchedule}>Send schedule</Button>
        {canOpenMessagesWorkspace ? <button type="button" onClick={onOpenMessagesWorkspace} className="inline-flex min-h-10 items-center rounded-md px-3 text-sm text-cyan-200 underline underline-offset-4 hover:text-cyan-100">Open Messages workspace</button> : null}
      </div>
      {showManualEmailOperationStatus && manualEmailOperation ? (
        <div role="status" aria-live="polite" className="rounded-md border border-cyan-900/70 bg-cyan-950/20 px-3 py-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-medium text-gray-100">Manual schedule email · {manualEmailOperation.state === "completed" ? "Complete" : manualEmailOperation.state === "review_required" ? "Needs review" : manualEmailOperation.state === "claimed" ? "Sending" : manualEmailOperation.state === "retryable_failure" ? "Waiting to retry" : "Queued"}</p>
            <Button variant="textLink" onClick={() => void refreshManualEmailStatus()}>Refresh email status</Button>
          </div>
          <p className="mt-1 text-xs text-gray-300">{manualEmailOperation.progress.accepted} accepted by the email provider · {manualEmailOperation.progress.queued} queued · {manualEmailOperation.progress.processing} in progress · {manualEmailOperation.progress.waitingToRetry} waiting to retry · {manualEmailOperation.progress.suppressed} suppressed · {manualEmailOperation.progress.needsReview} need review. Provider acceptance does not confirm inbox delivery.</p>
          {manualEmailStatusError ? <p className="mt-2 text-xs text-amber-200">Status could not refresh; the operation remains saved. {manualEmailStatusError}</p> : null}
          <details className="mt-2"><summary className="cursor-pointer text-xs text-gray-300">Recipient status ({manualEmailOperation.recipients.length})</summary><ul className="mt-2 max-h-48 space-y-2 overflow-y-auto text-xs text-gray-300">{manualEmailOperation.recipients.map((recipient) => <li key={recipient.memberId}><span>{recipient.memberName} · {manualEmailRecipientStatusLabel(recipient.status)}{recipient.reason ? ` · ${recipient.reason}` : ""}</span>{manualEmailAssignmentProgress(recipient) ? <span className="block pl-2 text-gray-400">{manualEmailAssignmentProgress(recipient)}</span> : null}</li>)}</ul></details>
        </div>
      ) : showManualEmailOperationStatus && manualEmailStatusError ? (
        <p role="status" className="text-xs text-amber-200">Schedule email status could not be refreshed. {manualEmailStatusError}</p>
      ) : null}
      {showManualEmailOperationStatus && (manualEmailOperations.length > 1 || manualEmailPages.active.hasMore || manualEmailPages.review.hasMore) ? <section aria-label="Other schedule email operations" className="space-y-2">
        {manualEmailOperations.slice(1).map((operation) => {
          const label = operation.state === "completed" ? "Complete"
            : operation.state === "review_required" ? "Needs review"
              : operation.state === "claimed" ? "Sending"
                : operation.state === "retryable_failure" ? "Waiting to retry" : "Queued";
          return <details key={operation.operationId} className="rounded-md border border-gray-700 bg-gray-950/30 px-3 py-2 text-sm">
            <summary className="cursor-pointer text-gray-200">Earlier schedule email - {label} - {operation.progress.accepted} accepted, {operation.progress.queued} queued</summary>
            <p className="mt-2 text-xs text-gray-300">{operation.progress.accepted} accepted by the email provider Â· {operation.progress.alreadyCovered} already covered Â· {operation.progress.queued} queued Â· {operation.progress.processing} sending Â· {operation.progress.waitingToRetry} waiting to retry Â· {operation.progress.suppressed} not sent Â· {operation.progress.failed} failed Â· {operation.progress.needsReview} need review.</p>
            {operation.message ? <p className="mt-2 text-xs text-amber-200">{operation.message}</p> : null}
            <Button variant="textLink" onClick={() => void refreshManualEmailOperation(operation.operationId)}>Refresh operation details</Button>
            {operation.recipients.length ? <ul className="mt-2 max-h-40 space-y-2 overflow-y-auto text-xs text-gray-300">{operation.recipients.map((recipient) => <li key={recipient.memberId}><span>{recipient.memberName} · {manualEmailRecipientStatusLabel(recipient.status)}{recipient.reason ? ` · ${recipient.reason}` : ""}</span>{manualEmailAssignmentProgress(recipient) ? <span className="block pl-2 text-gray-400">{manualEmailAssignmentProgress(recipient)}</span> : null}</li>)}</ul> : null}
          </details>;
        })}
        {manualEmailPages.active.hasMore ? <Button variant="textLink" disabled={Boolean(loadingMoreOperations)} isLoading={loadingMoreOperations === "active"} onClick={() => void loadMoreEmailOperations("active")}>Load older active email operations</Button> : null}
        {manualEmailPages.review.hasMore ? <Button variant="textLink" disabled={Boolean(loadingMoreOperations)} isLoading={loadingMoreOperations === "review"} onClick={() => void loadMoreEmailOperations("review")}>Load older operations needing review</Button> : null}
        {manualEmailPages.completed.hasMore ? <Button variant="textLink" disabled={Boolean(loadingMoreOperations)} isLoading={loadingMoreOperations === "completed"} onClick={() => void loadMoreEmailOperations("completed")}>Load older completed email operations</Button> : null}
      </section> : null}
      {!reviewAvailable ? <p className="text-xs text-gray-400">Save this schedule before opening its send review.</p> : null}
      {historyError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-amber-700/60 px-3 py-2 text-sm text-amber-100">
          <span>Schedule message history could not be loaded.</span>
          <Button variant="secondary" onClick={onRetryHistory}>Try again</Button>
        </div>
      ) : null}
      {publishedScheduleNotification ? (
        <>
          <p role="status" className="text-sm text-gray-300">
            {publishedScheduleStatusText(publishedScheduleNotification)}
          </p>
          {publishedScheduleNotification.confirmationFollowUps ? (
            <p role="status" className="text-sm text-gray-300">
              {confirmationFollowUpStatusText(publishedScheduleNotification.confirmationFollowUps)}
            </p>
          ) : null}
        </>
      ) : null}
      <details className="rounded-md border border-gray-700 bg-gray-900/50 px-3 py-2">
        <summary className="cursor-pointer text-sm font-medium text-gray-200">Automation and delivery history</summary>
        <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs text-gray-400" aria-label="Loaded message history details">
        <span>Loaded {counts.requested}</span>
        <span>Sent {counts.accepted}</span>
        <span>Schedule email accepted by provider {counts.emailAccepted}</span>
        <span>Schedule email pending {counts.emailPending}</span>
        <span>Schedule email needs review {counts.emailNeedsReview}</span>
        <span>Schedule SMS accepted by provider {counts.smsAccepted || 0}</span>
        <span>Schedule SMS queued {counts.smsPending || 0}</span>
        <span>Schedule SMS failed {counts.smsFailed || 0}</span>
        <span>Schedule SMS uncertain {counts.smsUncertain || 0}</span>
        <span>Schedule SMS needs review {counts.smsReviewRequired || 0}</span>
        <span>Schedule SMS estimated segments {counts.smsSegments || 0}</span>
        <span>Delivered {counts.delivered}</span>
        <span>Failed {counts.failed}</span>
        <span>Needs a status check {counts.uncertain}</span>
        <span>Volunteer responses {counts.responded}</span>
        <span>Waiting for a response {counts.waiting}</span>
        <span>Phone numbers opted out {counts.optedOut}</span>
        </div>
      </details>
    </div>

    <section aria-labelledby="schedule-volunteer-list-heading" className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Current schedule people counts">
        {[
          { id: "all" as const, label: "Assigned volunteers", amount: count((recipient) => recipient.primaryAssignments.length > 0), exact: true },
          { id: "contacted" as const, label: "Contacted", amount: count((recipient) => recipient.contacted), exact: contactCountIsExact },
          { id: "awaiting" as const, label: "Awaiting response", amount: count((recipient) => recipient.hasPendingResponse), exact: true },
          { id: "attention" as const, label: "Needs attention", amount: count((recipient) => recipient.attention), exact: attentionCountIsExact },
        ].map((item) => (
          <button key={item.id} type="button" className={`rounded-md border px-3 py-2 text-left ${filter === item.id ? "border-cyan-400 bg-cyan-950/30" : "border-gray-700"}`} aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>
            <span className="block text-xl font-semibold text-gray-100">{item.exact ? item.amount : item.amount > 0 ? `${item.amount}+` : "—"}</span>
            <span className="block text-xs text-gray-400">{item.label}</span>
          </button>
        ))}
      </div>
      <p className="text-xs text-gray-400">
        Contacted means a provider accepted at least one message for a current primary assignment. It does not confirm delivery or that every assignment was contacted. A “+” marks a lower bound while records are incomplete. Shadow roles stay visible and do not affect response or contact totals.
      </p>
      {coverageRefreshing ? <p role="status" className="text-xs text-gray-400">Refreshing communication coverage…</p> : null}
      {coverageError ? <p role="status" className="text-xs text-amber-200">Coverage could not be refreshed. The previous status result remains visible.</p> : null}
      {recipients.some((recipient) => recipient.primaryAssignments.length > 0 &&
        (recipient.attentionInformationIncomplete || recipient.coverageUnclear)) ? (
        <p role="status" className="rounded-md border border-amber-700/60 bg-amber-950/20 px-3 py-2 text-sm text-amber-100">
          Contact and attention records are incomplete. Unknown assignments are not counted as “not contacted”; attention totals may be lower bounds.
        </p>
      ) : null}
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <h2 id="schedule-volunteer-list-heading" className="text-lg font-semibold text-gray-100">Current volunteers</h2>
        <div className="w-full md:max-w-xs">
          <SearchInput aria-label="Search current volunteers" placeholder="Search volunteers" value={search} onChange={setSearch} />
        </div>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter current volunteers">
        {filters.map((item) => {
          const exact = ["contacted", "not_contacted"].includes(item.id) ? contactCountIsExact
            : item.id === "attention" ? attentionCountIsExact : true;
          const amount = exact ? item.amount : item.amount > 0 ? `${item.amount}+` : "—";
          return (
          <Button key={item.id} type="button" variant={filter === item.id ? "secondary" : "tertiary"} aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>
            {item.label} <span className="ml-1 text-xs text-gray-400">{amount}</span>
          </Button>
        );})}
      </div>
      {recipients.length === 0 ? (
        <p className="rounded-md border border-gray-700 px-4 py-5 text-sm text-gray-300">No one is assigned to this schedule yet.</p>
      ) : visibleRecipients.length === 0 ? (
        <p className="rounded-md border border-gray-700 px-4 py-5 text-sm text-gray-300">No volunteers match this search and filter.</p>
      ) : (
        <div className="space-y-2">
          {visibleRecipients.map((recipient) => {
            const expanded = expandedMemberId === recipient.memberId;
            const history = recipientHistory[historyKey(recipient.memberId)];
            const responseCounts = recipient.responseCounts;
            const responseSummary = recipient.primaryAssignments.length === 0 ? "Shadow role · not counted in response or contact totals"
              : recipient.acceptedEveryAssignment ? "Accepted all assignments"
                : [
                  responseCounts.accepted ? `${responseCounts.accepted} accepted` : "",
                  responseCounts.pending ? `${responseCounts.pending} pending` : "",
                  responseCounts.declined ? `${responseCounts.declined} declined` : "",
                ].filter(Boolean).join(" · ");
            const acceptedAt = recipient.primaryAssignments.map((assignment) => assignment.coverage?.acceptedAt || "").filter(Boolean).sort().at(-1);
            const coveredCount = recipient.primaryAssignments.filter((assignment) => assignment.coverage?.coverageState === "covered").length;
            const contactSummary = recipient.primaryAssignments.length === 0 ? "Contact not applicable to shadow roles"
              : recipient.contacted ? `Provider accepted contact for ${coveredCount} of ${summaryCount(recipient.primaryAssignments.length, "current assignment")}${acceptedAt ? ` · ${new Date(acceptedAt).toLocaleString()}` : ""}`
                : recipient.coverageUnclear || !coverage ? "Checking or unknown contact status"
                  : recipient.notContacted ? "No contact accepted for current assignments"
                    : coverageLabel(recipient.primaryAssignments.find((assignment) => assignment.coverage)?.coverage?.coverageState)
                      || "No provider-accepted contact yet";
            return (
              <article key={recipient.memberId} className="rounded-md border border-gray-700 bg-gray-900/40">
                <button type="button" className="flex w-full flex-col gap-2 p-3 text-left sm:flex-row sm:items-center sm:justify-between" aria-expanded={expanded} onClick={() => openRecipient(recipient.memberId)}>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-gray-100"><MemberNameWithIndicator name={recipient.name} memberId={recipient.memberId} />{recipient.guest ? <span className="ml-2 text-xs text-gray-400">Guest</span> : null}</span>
                    <span className="mt-1 block text-xs text-gray-300">{responseSummary} · {summaryCount(recipient.primaryAssignments.length, "assignment")}</span>
                  </span>
                  <span className="text-left text-xs text-gray-300 sm:max-w-[22rem] sm:text-right">
                    {contactSummary}
                    {recipient.attention ? <span className="ml-2 text-amber-200">Needs attention</span> : null}
                  </span>
                </button>
                {expanded ? (
                  <div className="space-y-3 border-t border-gray-700 px-3 py-3">
                    <div>
                      <h3 className="text-sm font-semibold text-gray-100">Assignments and responses</h3>
                      {recipient.primaryAssignments.length ? <p className="mt-1 text-xs text-gray-400">{responseCounts.accepted} accepted · {responseCounts.pending} pending · {responseCounts.declined} declined across {summaryCount(recipient.primaryAssignments.length, "current assignment")}</p> : null}
                      <ul className="mt-2 space-y-2">
                        {recipient.assignments.map((assignment) => (
                          <li key={`${assignment.occurrenceId}:${assignment.cellKey}:${assignment.shadowKind || "primary"}`} className="flex flex-col gap-1 rounded border border-gray-800 px-3 py-2 text-sm">
                            <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                              <span className="min-w-0 text-gray-200">{assignment.dateLabel} · {assignment.occurrenceName} · {assignment.positionName}{assignment.shadowKind ? ` · ${shadowKindLabel(assignment.shadowKind)}` : ""}</span>
                              {assignment.shadowKind ? <span className="text-xs text-gray-400">Not applicable to shadow assignments</span> : (
                              <span className="inline-flex items-center gap-2 text-xs text-gray-300">
                                <ScheduleResponseIndicator response={assignment.response} memberName={recipient.name} />
                                {assignment.response === "pending" ? "Awaiting response" : assignment.response === "accepted" ? "Accepted" : "Declined"}
                                <span>·</span>{coverageLabel(assignment.coverage?.coverageState, assignment.coverage?.acceptedChannels)}
                              </span>
                            )}
                            </div>
                            {!assignment.shadowKind && assignment.coverage?.communicationIssues?.length ? <ul className="space-y-1 text-xs text-amber-200">
                              {assignment.coverage.communicationIssues.map((issue, index) => <li key={`${issue.category}:${issue.channel}:${issue.intentType}:${issue.updatedAt}:${index}`}>{issue.channel.toUpperCase()} · {issue.intentType.split("_").join(" ")} · {communicationIssueLabel(issue.category)}{Number.isFinite(Date.parse(issue.updatedAt)) ? ` · updated ${new Date(issue.updatedAt).toLocaleString()}` : ""}</li>)}
                            </ul> : null}
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <h3 className="text-sm font-semibold text-gray-100">Recent communication</h3>
                      {history?.loading && !history.intents.length ? <p className="mt-1 text-sm text-gray-400" role="status">Loading message history…</p> : null}
                      {history?.error ? <div className="mt-1 flex flex-wrap items-center gap-2"><p className="text-sm text-amber-200">Message history could not be refreshed. Previously loaded messages are still available.</p><Button variant="secondary" onClick={() => void loadRecipientHistory(recipient.memberId, "", true)}>Retry</Button></div> : null}
                      {history?.intents.length ? <ul className="mt-1 space-y-1">{history.intents.map((intent) => <li key={intent.intentId} className="text-sm text-gray-300">{historyIntentLabel(intent)} · {deliveryStatusLabel(intent)} · {new Date(intent.createdAt).toLocaleString()}</li>)}</ul>
                        : history?.loaded && !history.error ? <p className="mt-1 text-sm text-gray-400">No message history for this volunteer on this schedule.</p>
                          : !history?.error && !history?.loading ? <p className="mt-1 text-sm text-gray-400">Open this section to load message history for this volunteer.</p> : null}
                      {history && (history.nextCursor || history.pageDepth > 1) ? <div className="mt-2 flex flex-wrap items-center gap-2"><span className="text-xs text-gray-400">Showing {summaryCount(history.intents.length, "message")} for this volunteer.</span>{history.nextCursor ? <Button variant="tertiary" disabled={history.loading} isLoading={history.loading && Boolean(history.intents.length)} onClick={() => void loadRecipientHistory(recipient.memberId, history.nextCursor)}>{history.loading ? "Loading older…" : "Show older messages"}</Button> : null}</div> : null}
                    </div>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}
    </section>

    <details className="mt-5 rounded-md border border-gray-700 px-3 py-2">
      <summary className="cursor-pointer text-sm font-medium text-gray-200">Replacement invitations and full message history</summary>
      <div className="mt-3 space-y-3">
    {onPrepareReplacement ? <ScheduleReplacementInvitationForm vacancies={replacementVacancies} members={members} duplicateFirstNames={duplicateFirstNames} onPrepare={onPrepareReplacement} prefill={replacementPrefill} /> : null}
    {loading && intents.length === 0 ? (
      <p className="text-sm text-gray-400" role="status">Loading schedule messages…</p>
    ) : intents.length === 0 ? (
      <p className="text-sm text-gray-400">
        No assignment messages for this schedule.
      </p>
    ) : (
      <div className="space-y-2">
        {intents.map((intent) => {
          const member = members.find((item) => item.memberId === intent.memberId);
          const assignmentResponse = ["schedule_initial_notification", "assignment_confirmation_follow_up", "upcoming_service_reminder"].includes(intent.intentType)
            ? "per assignment"
            : intent.intentType === "replacement_request"
            ? isReplacementInvitationResolved(intent)
              ? "invitation closed"
              : intent.replacementResponse || (intent.replacementState === "awaiting_response" ? "awaiting response" : "needs a follow-up")
            : getVolunteerResponse(intent);
          const label = intent.intentType === "schedule_assignment_email_notification"
            ? "Published schedule email"
            : intent.intentType === "schedule_initial_notification"
            ? "Schedule text message"
            : intent.intentType === "assignment_notification"
            ? "Assignment text message"
            : intent.intentType === "assignment_confirmation"
              ? "Assignment response message"
              : intent.intentType === "assignment_confirmation_follow_up"
                ? "Assignment confirmation follow-up email"
                : intent.intentType === "upcoming_service_reminder"
                  ? "Upcoming service reminder email"
              : intent.intentType === "schedule_change"
                ? "Schedule change"
                : "Replacement invitation";
          const actionable = intent.channel !== "email" && intent.intentType !== "schedule_initial_notification" && ["preview", "ready"].includes(intent.status) && intent.previewEligible !== false;
          const replacementEmailReviewable = intent.channel === "email" && intent.intentType === "replacement_request" &&
            intent.replacementState === "preparation" && ["ready", "failed", "retryable_failure"].includes(intent.status);

          return (
            <article key={intent.intentId} className="rounded border border-gray-700 px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-sm text-gray-100">
                    {label} ·{" "}
                    <MemberNameWithIndicator
                      name={member ? scheduleMemberName(member, duplicateFirstNames) : intent.recipientType === "guest" ? "Guest volunteer" : "Roster member"}
                      memberId={intent.memberId}
                      nameClassName="text-sm text-gray-100"
                    />
                  </p>
                  <p className="text-xs text-gray-400">
                    {deliveryStatusLabel(intent)} · Volunteer: {assignmentResponse}
                  </p>
                </div>
                {actionable ? (
                  <Button
                    variant="secondary"
                    disabled={Boolean(sendingIntentId)}
                    isLoading={sendingIntentId === intent.intentId}
                    onClick={() => onSend(intent)}
                  >
                    Send text message
                  </Button>
                ) : null}
                {replacementEmailReviewable && onReviewReplacementEmail ? (
                  <Button
                    variant="secondary"
                    disabled={Boolean(sendingIntentId)}
                    isLoading={sendingIntentId === intent.intentId}
                    onClick={() => onReviewReplacementEmail(intent)}
                  >
                    Review email
                  </Button>
                ) : null}
                {intent.intentType === "replacement_request" && !isReplacementInvitationResolved(intent) && !["sending", "unknown"].includes(intent.status) ? (
                  <Button
                    variant="textLink"
                    disabled={Boolean(sendingIntentId)}
                    isLoading={sendingIntentId === intent.intentId}
                    onClick={() => onCloseInvitation(intent)}
                  >
                    Close invitation
                  </Button>
                ) : null}
              </div>
              {intent.intentType === "replacement_request" ? (
                <p className="mt-1 text-xs text-gray-300">
                  {intent.replacementState === "awaiting_response" ? "Awaiting volunteer response" :
                    intent.replacementState === "accepted" ? "Volunteer accepted; schedule updated" :
                    intent.replacementState === "declined" ? "Volunteer declined" :
                    intent.replacementState === "expired" ? "Invitation expired" :
                    intent.replacementState === "canceled" ? "Invitation canceled" :
                    intent.replacementState === "obsolete" ? "Vacancy changed; invitation closed" :
                    intent.replacementState === "delivery_review_required" ? "Delivery needs review" :
                    intent.replacementResolvedAt ? "Invitation closed" : "Invitation prepared"}
                  {intent.replacementExpiresAt ? ` · Expires ${new Date(intent.replacementExpiresAt).toLocaleString()}` : ""}
                  {intent.replacementResolvedAt ? " · delivery history retained" : ""}
                </p>
              ) : null}
              {intent.messagePreview ? (
                <p className="mt-2 break-words text-xs text-gray-300">{intent.messagePreview}</p>
              ) : null}
              {intent.previewError ? (
                <p className="mt-1 text-xs text-amber-200">{intent.previewError}</p>
              ) : null}
              {intent.channel === "email" && (intent.reviewReason || intent.suppressionReason) ? (
                <p className="mt-1 text-xs text-amber-200">{intent.reviewReason || intent.suppressionReason}</p>
              ) : null}
              {intent.channel === "email" && intent.status === "ready" && intent.preparationEligibility ? (
                <p className="mt-1 text-xs text-amber-200">
                  {preparationEligibilityLabel(intent.preparationEligibility)} Delivery checks current eligibility again before sending.
                </p>
              ) : null}
              {intent.attemptOutcome === "unknown" ? (
                <p className="mt-1 text-xs text-amber-200">
                  We couldn't confirm whether this text was sent. Check message history before trying again.
                </p>
              ) : null}
              {intent.intentType === "schedule_initial_notification" && ["preview", "ready"].includes(intent.status) ? (
                <p className="mt-1 text-xs text-amber-200">Schedule text messages are not available right now. Check back later.</p>
              ) : null}
            </article>
          );
        })}
        {nextCursor ? (
          <Button
            variant="secondary"
            disabled={loading || Boolean(sendingIntentId)}
            isLoading={loading}
            onClick={onLoadOlder}
          >
            Load older message history
          </Button>
        ) : null}
      </div>
    )}
      </div>
    </details>
  </Drawer>
  );
};

const coverageLabel = (state?: string, channels: string[] = []) => {
  if (state === "covered") return `Provider accepted${channels.length ? ` · ${channels.join(" and ")}` : ""}`;
  if (state === "not_contacted") return "No contact accepted";
  if (state === "sending") return "Sending";
  if (state === "waiting_to_retry") return "Waiting to retry";
  if (state === "failed") return "Send failed";
  if (state === "needs_review") return "Needs status review";
  if (state === "not_sent") return "Not sent";
  return "Status unknown";
};

const communicationIssueLabel = (category: string) => ({
  failed: "failed",
  needs_review: "needs review",
  retry_pending: "retry pending",
  delivery_failed: "delivery failed",
}[category] || "status needs review");

const historyIntentLabel = (intent: NotificationIntent) => ({
  schedule_assignment_email_notification: "Schedule email",
  schedule_initial_notification: "Schedule text",
  assignment_notification: "Assignment text",
  assignment_confirmation: "Response message",
  assignment_confirmation_follow_up: "Confirmation follow-up",
  upcoming_service_reminder: "Service reminder",
  schedule_change: "Schedule change",
  replacement_request: "Replacement invitation",
} as Partial<Record<NotificationIntent["intentType"], string>>)[intent.intentType] || "Schedule message";

export default ScheduleMessagesPanel;

const publishedScheduleStatusText = (status: PublishedScheduleNotificationStatus) => {
  const result = status.result || {};
  const accepted = Number(result.acceptedCount || 0);
  const pending = Number(result.pendingCount || result.retryableFailureCount || 0);
  const eligible = Number(result.emailEligibleCount || 0);
  const needsReview = Number(result.uncertainCount || 0) + Number(result.failedCount || 0);
  const noContact = Number(result.noEmailContactCount || 0);
  const preferenceSkipped = Number(result.preferenceSkippedCount || 0);
  const otherSkipped = Number(result.suppressedCount || 0);
  const skippedCount = noContact + preferenceSkipped + otherSkipped;
  const skippedReasons = [
    noContact ? `${noContact} missing email` : "",
    preferenceSkipped ? `${preferenceSkipped} account or preference` : "",
    otherSkipped ? `${otherSkipped} other` : "",
  ].filter(Boolean).join(", ");
  const skippedSummary = skippedCount ? `${skippedCount} skipped (${skippedReasons})` : "";
  const skippedSuffix = skippedSummary ? `; ${skippedSummary}` : "";
  if (status.channels?.sms) {
    const smsAccepted = Number(result.smsAcceptedCount || 0);
    const smsDelivered = Number(result.smsDeliveredCount || 0);
    const smsPending = Number(result.smsPendingCount ?? result.smsQueuedCount ?? 0);
    const smsPendingSegments = Number(result.smsSegmentCount || 0);
    const smsAcceptedSegments = Number(result.smsAcceptedSegmentCount || 0);
    const smsRecipientCount = Number(result.smsRecipientCount || result.smsEligibleCount || 0);
    const smsEligible = Number(result.smsEligibleCount || 0);
    const smsFailed = Number(result.smsFailedCount || 0);
    const smsRetryableFailures = Number(result.smsRetryableFailureCount || 0);
    const smsUncertain = Number(result.smsUncertainCount || 0);
    const smsReview = Number(result.smsReviewRequiredCount || 0);
    const smsExcluded = Number(result.smsExcludedCount || 0);
    const smsFailureReasons = (result.smsFailureReasons || []).filter(Boolean).slice(0, 3);
    const smsDetails = "SMS: " + smsEligible + " eligible of " + smsRecipientCount + " recipients; " + smsPending + " pending (" + smsPendingSegments + " estimated segments); " +
      smsAccepted + " accepted by provider (" + smsAcceptedSegments + " estimated segments); provider reports " + smsDelivered + " delivered; " +
      smsFailed + " failed (" + smsRetryableFailures + " retryable); " + smsUncertain + " uncertain (" + Number(result.smsUncertainSegmentCount || 0) + " segments); " + smsReview + " require review; " + smsExcluded + " excluded; " +
      Number(result.smsMissingConsentCount || 0) + " missing consent; " +
      Number(result.smsOptedOutCount || 0) + " opted out; " +
      Number(result.smsNoMobileCount || 0) + " without a mobile; " +
      Number(result.smsSharedNumberCount || 0) + " shared numbers excluded;" +
      (smsFailureReasons.length ? " Reasons: " + smsFailureReasons.join("; ") + "." : "");
    const readiness = !status.smsMessagingReady ? " " + (status.smsMessagingReadinessMessage || "Church SMS messaging is not ready.") :
      !status.smsServerGateEnabled ? " The automatic SMS server gate is off." : "";
    if (status.actionState === "completed") {
      return (status.channels.email
        ? accepted + " email" + (accepted === 1 ? "" : "s") + " accepted by provider; "
        : "Email not selected; ") + smsDetails + readiness +
        " Provider acceptance does not confirm handset delivery.";
    }
    if (status.actionState === "claimed" || status.actionState === "pending" ||
        status.actionState === "retryable_failure") {
      return "Published schedule notification is queued. " + smsDetails + readiness;
    }
    if (status.actionState === "review_required") {
      return smsDetails + " " + (status.lastError || result.reason || "Review delivery history.") + readiness;
    }
    if (status.actionState === "skipped") {
      return "No published schedule notification remains queued. " +
        (status.lastError || result.reason || "The notification was skipped.") + readiness;
    }
    return status.published === false
      ? "SMS will be considered when a leader publishes this schedule. " + smsDetails + readiness
      : "No SMS was queued for this publication. Enabling channels does not catch up earlier publications. " + readiness;
  }
  if (status.actionState === "completed") {
    return `${accepted} schedule email${accepted === 1 ? "" : "s"} accepted by the provider${skippedSuffix}. Provider acceptance does not confirm inbox delivery.`;
  }
  if (status.actionState === "claimed" || status.actionState === "pending") {
    return `Initial schedule email is queued${eligible ? ` for ${eligible} eligible volunteer${eligible === 1 ? "" : "s"}` : ""}${accepted ? `; ${accepted} accepted by provider` : ""}${pending ? `; ${pending} pending` : ""}${skippedSuffix}.`;
  }
  if (status.actionState === "retryable_failure") {
    return `${accepted} schedule email${accepted === 1 ? "" : "s"} accepted by the provider; ${pending || 1} will retry${skippedSuffix}.`;
  }
  if (status.actionState === "review_required") {
    return `${needsReview || 1} schedule email${needsReview === 1 ? "" : "s"} need review${skippedSuffix}. ${status.lastError || result.reason || "Check the message status below."}`;
  }
  if (status.actionState === "skipped") {
    return `No unsent schedule email remains. ${status.lastError || result.reason || "The notification was skipped."}`;
  }
  if (!status.enabled) {
    return status.published === false
      ? "Automatic schedule email is off. Publishing will not send email."
      : "Automatic schedule email was off when this schedule was published. Older publications are not sent later.";
  }
  return status.published === false
    ? "Eligible volunteers will be queued for email when this schedule is published."
    : "No automatic email was queued when this schedule was published. Enabling notifications does not catch up earlier publications.";
};

const confirmationFollowUpStatusText = (summary: NonNullable<PublishedScheduleNotificationStatus["confirmationFollowUps"]>) => {
  const countLabel = (count: number, singular: string, plural = `${singular}s`) => `${count} ${count === 1 ? singular : plural}`;
  const due = summary.nextEligibleAt
    ? ` Next follow-up eligible ${new Date(summary.nextEligibleAt).toLocaleString()}.`
    : "";
  const unansweredVerb = summary.unansweredRecipientCount === 1 ? "has" : "have";
  const overflow = summary.reviewRequired ? " Some follow-up history needs review because the status limit was reached." : "";
  return `Confirmation follow-ups are ${summary.enabled ? "enabled" : "disabled"}: ${countLabel(summary.unansweredRecipientCount, "volunteer")} ${unansweredVerb} ${countLabel(summary.unansweredAssignmentCount, "unanswered assignment")}; ${countLabel(summary.queuedRecipientCount, "volunteer")} queued (${countLabel(summary.queuedAssignmentCount, "assignment")}); ${countLabel(summary.acceptedRecipientCount, "email")} accepted by provider (${countLabel(summary.acceptedAssignmentCount, "assignment")}); ${countLabel(summary.suppressedRecipientCount, "volunteer")} suppressed (${countLabel(summary.suppressedAssignmentCount, "assignment")}); ${countLabel(summary.reviewRecipientCount, "volunteer")} need review (${countLabel(summary.reviewAssignmentCount, "assignment")}).${due}${overflow}`;
};
