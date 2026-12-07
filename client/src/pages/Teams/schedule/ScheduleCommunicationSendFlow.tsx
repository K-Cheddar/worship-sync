import Button from "../../../components/Button/Button";
import type { TeamSchedule } from "../../../api/authTypes";
import ScheduleInitialEmailSendFlow from "./ScheduleInitialEmailSendFlow";
import ScheduleInitialSmsSendFlow from "./ScheduleInitialSmsSendFlow";
import type { ScheduleSendScope } from "./scheduleWorkspaceModel";

export type ScheduleCommunicationChannel = "email" | "sms" | "";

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
}) => (
  <div>
    {!channel ? (
      <section className="space-y-4 p-4 sm:p-5" aria-labelledby="schedule-send-heading">
        <div>
          <h2 id="schedule-send-heading" className="text-lg font-semibold text-white">Send schedule</h2>
          <p className="text-sm text-gray-300">{scheduleName} · {teamName}. Choose one channel to review.</p>
        </div>
        {publicationNotice ? <div role="status" className="rounded border border-sky-800 bg-sky-950/30 p-3 text-sm text-sky-100"><p>{publicationNotice}</p><p className="mt-1">Publication may already have queued automatic notifications. Each manual channel review checks its own current assignment coverage.</p></div> : null}
        {schedule.published === false ? <p role="alert" className="rounded border border-amber-700 bg-amber-950/30 p-3 text-sm text-amber-100">This schedule is unpublished. Publish it through the schedule publication review before sending notifications.</p> : null}
        <div className="grid gap-3 sm:grid-cols-2" aria-label="Communication channel">
          <button type="button" aria-label="Email" aria-describedby="schedule-send-email-description" disabled={schedule.published === false} onClick={() => onChannelChange("email")} className="min-h-32 rounded-lg border border-gray-700 bg-gray-900 p-4 text-left transition hover:border-cyan-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-not-allowed disabled:opacity-50">
            <span className="block text-base font-semibold text-white">Email</span>
            <span id="schedule-send-email-description" className="mt-2 block text-sm text-gray-300">Check email contact details, volunteer preferences, and accepted email coverage before you confirm.</span>
            <span className="mt-3 block text-xs text-cyan-200">Review recipients and the message</span>
          </button>
          <button type="button" aria-label="Text message" aria-describedby="schedule-send-text-description" disabled={schedule.published === false} onClick={() => onChannelChange("sms")} className="min-h-32 rounded-lg border border-gray-700 bg-gray-900 p-4 text-left transition hover:border-cyan-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-not-allowed disabled:opacity-50">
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

export default ScheduleCommunicationSendFlow;
