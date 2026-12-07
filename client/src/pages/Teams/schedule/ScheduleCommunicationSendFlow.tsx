import { useCallback, useEffect, useRef, useState } from "react";
import Button from "../../../components/Button/Button";
import { AuthApiError, getTeamScheduleCommunicationReadiness, type ScheduleCommunicationReadiness } from "../../../api/auth";
import type { TeamSchedule } from "../../../api/authTypes";
import ScheduleInitialEmailSendFlow from "./ScheduleInitialEmailSendFlow";
import ScheduleInitialSmsSendFlow from "./ScheduleInitialSmsSendFlow";
import type { ScheduleSendScope } from "./scheduleWorkspaceModel";

export type ScheduleCommunicationChannel = "email" | "sms" | "";

const readinessStatusLabel = (status: ScheduleCommunicationReadiness["email"]["status"] |
  ScheduleCommunicationReadiness["sms"]["status"]) => ({
  available: "Available",
  temporarily_unavailable: "Temporarily unavailable",
  requires_setup: "Requires setup or approval",
}[status]);

const ScheduleCommunicationSendFlow = ({
  churchId,
  schedule,
  scheduleName,
  teamName,
  timeZone,
  sendScope,
  channel,
  publicationNotice,
  canDispatch,
  onChannelChange,
  onClose,
  onSent,
}: {
  churchId: string;
  schedule: TeamSchedule;
  scheduleName: string;
  teamName: string;
  timeZone: string;
  sendScope?: ScheduleSendScope;
  channel: ScheduleCommunicationChannel;
  publicationNotice?: string;
  canDispatch?: () => boolean;
  onChannelChange: (channel: ScheduleCommunicationChannel) => void;
  onClose: () => void;
  onSent?: () => void;
}) => {
  const [readiness, setReadiness] = useState<{
    email: ScheduleCommunicationReadiness["email"];
    sms: ScheduleCommunicationReadiness["sms"];
  } | null>(null);
  const [readinessError, setReadinessError] = useState("");
  const [readinessLoading, setReadinessLoading] = useState(false);
  const requestSequence = useRef(0);
  const loadReadiness = useCallback(async () => {
    const sequence = ++requestSequence.current;
    setReadinessLoading(true);
    setReadinessError("");
    try {
      const result = await getTeamScheduleCommunicationReadiness(churchId, schedule.scheduleId);
      if (requestSequence.current !== sequence) return;
      setReadiness({ email: result.email, sms: result.sms });
    } catch (error) {
      if (requestSequence.current !== sequence) return;
      setReadinessError(error instanceof AuthApiError && error.status === 403
        ? "Permission restricted. Ask a current schedule manager to review communication access."
        : "Availability is unknown. Retry to check current channel status.");
    } finally {
      if (requestSequence.current === sequence) setReadinessLoading(false);
    }
  }, [churchId, schedule.scheduleId]);

  useEffect(() => {
    if (channel) return undefined;
    void loadReadiness();
    return () => { requestSequence.current += 1; };
  }, [channel, loadReadiness]);

  return (
  <div>
    {!channel ? (
      <section className="space-y-4 p-4 sm:p-5" aria-labelledby="schedule-send-heading">
        <div>
          <h2 id="schedule-send-heading" className="text-lg font-semibold text-white">Send schedule</h2>
          <p className="text-sm text-gray-300">{scheduleName} · {teamName}. Choose one channel to review.</p>
        </div>
        {publicationNotice ? <div role="status" className="rounded border border-sky-800 bg-sky-950/30 p-3 text-sm text-sky-100"><p>{publicationNotice}</p><p className="mt-1">Publication may already have queued automatic notifications. Each manual channel review checks its own current assignment coverage.</p></div> : null}
        {schedule.published === false ? <p role="alert" className="rounded border border-amber-700 bg-amber-950/30 p-3 text-sm text-amber-100">This schedule is unpublished. Publish it through the schedule publication review before sending notifications.</p> : null}
        <div className="rounded border border-gray-700 bg-gray-900/70 p-3 text-sm" aria-live="polite">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-medium text-white">Channel availability</p>
            {readinessError ? <Button variant="textLink" onClick={() => void loadReadiness()}>Retry status check</Button> : null}
          </div>
          {readinessLoading && !readiness ? <p className="mt-2 text-gray-300">Checking channel availability…</p> : null}
          {readinessError ? <p className="mt-2 text-amber-200">{readinessError}</p> : null}
          {readiness ? <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <p className="text-gray-300"><span className="font-medium text-white">Email: {readinessStatusLabel(readiness.email.status)}.</span> {readiness.email.message}</p>
            <p className="text-gray-300"><span className="font-medium text-white">Text: {readinessStatusLabel(readiness.sms.status)}.</span> {readiness.sms.message || "Text messages can be reviewed and sent separately."}</p>
          </div> : null}
          {!readiness && !readinessLoading && !readinessError ? <p className="mt-2 text-gray-300">Availability is unknown.</p> : null}
        </div>
        <div className="grid gap-3 sm:grid-cols-2" aria-label="Communication channel">
          <button type="button" aria-label="Email" aria-describedby="schedule-send-email-description" disabled={schedule.published === false || readiness?.email.status === "temporarily_unavailable"} onClick={() => onChannelChange("email")} className="min-h-32 rounded-lg border border-gray-700 bg-gray-900 p-4 text-left transition hover:border-cyan-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-not-allowed disabled:opacity-50">
            <span className="block text-base font-semibold text-white">Email</span>
            <span id="schedule-send-email-description" className="mt-2 block text-sm text-gray-300">Check email contact details, volunteer preferences, and accepted email coverage before you confirm.</span>
            <span className="mt-3 block text-xs text-cyan-200">Review recipients and the message</span>
          </button>
          <button type="button" aria-label="Text message" aria-describedby="schedule-send-text-description" disabled={schedule.published === false || readiness?.sms.status === "temporarily_unavailable"} onClick={() => onChannelChange("sms")} className="min-h-32 rounded-lg border border-gray-700 bg-gray-900 p-4 text-left transition hover:border-cyan-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-not-allowed disabled:opacity-50">
            <span className="block text-base font-semibold text-white">Text message</span>
            <span id="schedule-send-text-description" className="mt-2 block text-sm text-gray-300">Check phone numbers, current SMS consent, opt-outs, message segments, and dispatch readiness.</span>
            <span className="mt-3 block text-xs text-cyan-200">Review recipients and the message</span>
          </button>
        </div>
        <p className="text-xs text-gray-400">Email and text are reviewed as separate sends. This workflow does not combine channels or change automatic notification settings. Opening it never sends messages.</p>
      </section>
    ) : (
      <>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-800 px-4 py-3 sm:px-5">
          <Button variant="textLink" onClick={() => onChannelChange("")}>← Change channel</Button>
          <span className="text-xs text-gray-400">{channel === "email" ? "Email review" : "Text message review"}</span>
        </div>
        {channel === "email" ? (
          <ScheduleInitialEmailSendFlow churchId={churchId} schedule={schedule} scheduleName={scheduleName} teamName={teamName}
            timeZone={timeZone} sendScope={sendScope} canDispatch={canDispatch} onSent={onSent} />
        ) : (
          <ScheduleInitialSmsSendFlow churchId={churchId} schedule={schedule} scheduleName={scheduleName} teamName={teamName}
            timeZone={timeZone} sendScope={sendScope} canDispatch={canDispatch} onClose={onClose} />
        )}
      </>
    )}
  </div>
);
}

export default ScheduleCommunicationSendFlow;
