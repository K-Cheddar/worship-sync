import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "../src/index.css";
import Drawer from "../src/components/Drawer/Drawer";
import type { TeamSchedule } from "../src/api/authTypes";
import { CurrentMemberIdentityProvider } from "../src/pages/Teams/components/CurrentUserMemberIndicator";
import ScheduleCommunicationSendFlow, { type ScheduleCommunicationChannel } from "../src/pages/Teams/schedule/ScheduleCommunicationSendFlow";
import ScheduleMessagesPanel from "../src/pages/Teams/schedule/ScheduleMessagesPanel";
import { captureScheduleSendFocusTarget, restoreScheduleSendFocus } from "../src/pages/Teams/schedule/scheduleSendFocus";

const schedule: TeamSchedule = {
  scheduleId: "fixture-schedule",
  churchId: "fixture-church",
  name: "December 2026",
  teamId: "team-worship",
  serviceIds: ["sunday-service"],
  startDate: "2026-12-01",
  endDate: "2026-12-31",
  published: true,
  occurrences: [{
    occurrenceId: "service-dec-06",
    serviceId: "sunday-service",
    name: "Sunday service",
    startsAt: "2026-12-06T15:00:00.000Z",
    serviceDate: "2026-12-06",
  }],
  assignments: {
    "service-dec-06": {
      "worship::0": { primaryMemberId: "member-grace" },
      "slides::0": { primaryMemberId: "member-jordan" },
      "greeting::0": { primaryMemberId: "member-casey" },
    },
  },
};

const Fixture = () => {
  const [open, setOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [channel, setChannel] = useState<ScheduleCommunicationChannel>("");
  const returnFocusTargetRef = useRef<HTMLElement | null>(null);
  const openSend = () => {
    returnFocusTargetRef.current = captureScheduleSendFocusTarget();
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    setChannel("");
  };

  return (
    <CurrentMemberIdentityProvider memberId={null}>
      <main className="min-h-screen bg-gray-950 p-4 text-gray-100 sm:p-6">
        <div className="mx-auto max-w-4xl space-y-3">
          <h1 className="text-xl font-semibold">Team schedules</h1>
          <button
            type="button"
            className="min-h-11 rounded-md bg-cyan-700 px-4 py-2 font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300"
            onClick={openSend}
          >
            Open unified send
          </button>
          <button
            type="button"
            className="ml-2 min-h-11 rounded-md bg-slate-700 px-4 py-2 font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300"
            onClick={() => setHistoryOpen(true)}
          >
            Open communication history
          </button>
          <p className="max-w-prose text-sm text-gray-300">Isolated fixture with fictional volunteers and local API responses. Confirm actions are monitored and no email or text is sent.</p>
        </div>
        <Drawer
          isOpen={open}
          onClose={close}
          title="Send schedule"
          position="right"
          size="xl"
          showBackdrop
          onCloseAutoFocus={(event) => restoreScheduleSendFocus(event, returnFocusTargetRef.current)}
          contentPadding="p-0"
          contentClassName="scrollbar-variable min-h-0 flex-1 overflow-y-auto p-4 sm:p-5"
          className="!max-w-[min(72rem,calc(100vw-2rem))] sm:!w-[min(72rem,calc(100vw-2rem))] max-sm:!max-w-full max-sm:!w-full"
        >
          <ScheduleCommunicationSendFlow
            churchId={schedule.churchId}
            schedule={schedule}
            scheduleName={schedule.name}
            teamName="Worship Team"
            timeZone="America/New_York"
            channel={channel}
            onChannelChange={setChannel}
            onClose={close}
            onSent={() => undefined}
          />
        </Drawer>
        <ScheduleMessagesPanel
          open={historyOpen}
          onOpenChange={setHistoryOpen}
          churchId={schedule.churchId}
          scheduleId={schedule.scheduleId}
          scheduleName={schedule.name}
          teamName="Worship Team"
          published
          reviewAvailable
          recipients={[]}
          coverage={{ complete: true, rows: [] }}
          onOpenSendSchedule={() => undefined}
          onRefresh={() => undefined}
          intents={[]}
          publishedScheduleNotification={null}
          members={[]}
          duplicateFirstNames={new Set()}
          counts={{ requested: 0, accepted: 0, delivered: 0, failed: 0, uncertain: 0, responded: 0,
            waiting: 0, optedOut: 0, emailAccepted: 0, emailPending: 0, emailNeedsReview: 0 }}
          loading={false}
          nextCursor=""
          sendingIntentId=""
          getVolunteerResponse={() => "pending"}
          onSend={() => undefined}
          onCloseInvitation={() => undefined}
          onLoadOlder={() => undefined}
          showManualEmailOperationStatus
        />
      </main>
    </CurrentMemberIdentityProvider>
  );
};

createRoot(document.getElementById("root")!).render(<Fixture />);
