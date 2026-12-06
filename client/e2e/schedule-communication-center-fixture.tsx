import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "../src/index.css";
import type { NotificationIntent, PublishedScheduleNotificationStatus, TeamRosterMember, TeamSchedule } from "../src/api/authTypes";
import ScheduleMessagesPanel from "../src/pages/Teams/schedule/ScheduleMessagesPanel";
import { buildScheduleCommunicationRecipients } from "../src/pages/Teams/schedule/scheduleCommunicationModel";

const members = [
  { memberId: "member-grace", churchId: "fixture-church", firstName: "Grace", lastName: "Rivera", positionIds: ["worship"], blockoutDates: [] },
  { memberId: "member-jordan", churchId: "fixture-church", firstName: "Jordan", lastName: "Lee", positionIds: ["slides"], blockoutDates: [] },
  { memberId: "member-casey", churchId: "fixture-church", firstName: "Casey", lastName: "Morgan", positionIds: ["greeting"], blockoutDates: [] },
  { memberId: "member-lee", churchId: "fixture-church", firstName: "Lee", lastName: "Brooks", positionIds: ["sound"], blockoutDates: [] },
] as TeamRosterMember[];

const schedule: TeamSchedule = {
  scheduleId: "fixture-schedule-december", churchId: "fixture-church", name: "December 2026",
  teamId: "team-worship", serviceIds: ["service-sunday"], startDate: "2026-12-01", endDate: "2026-12-31", published: true,
  occurrences: [
    { occurrenceId: "service-dec-06", serviceId: "service-sunday", name: "Sunday service", startsAt: "2026-12-06T15:00:00.000Z", serviceDate: "2026-12-06" },
    { occurrenceId: "service-dec-13", serviceId: "service-sunday", name: "Sunday service", startsAt: "2026-12-13T15:00:00.000Z", serviceDate: "2026-12-13" },
  ],
  guests: [{ guestId: "guest-sam", name: "Sam Guest" }],
  assignments: {
    "service-dec-06": {
      "worship::0": { primaryMemberId: "member-grace" },
      "slides::0": { primaryMemberId: "member-jordan" },
      "greeting::0": { primaryMemberId: "member-casey", shadows: [{ memberId: "member-lee", kind: "shadow" }] },
    },
    "service-dec-13": {
      "worship::0": { primaryMemberId: "member-grace" },
      "sound::0": { primaryMemberId: "member-lee" },
      "greeting::0": { primaryMemberId: "guest-sam" },
    },
  },
  responses: {
    "service-dec-06": {
      "worship::0": { memberId: "member-grace", response: "accepted", respondedAt: "2026-12-01T12:00:00.000Z" },
      "greeting::0": { memberId: "member-casey", response: "declined", respondedAt: "2026-12-02T12:00:00.000Z" },
    },
    "service-dec-13": {
      "worship::0": { memberId: "member-grace", response: "accepted", respondedAt: "2026-12-01T12:00:00.000Z" },
    },
  },
};

const coverage = {
  complete: true,
  rows: [
    { memberId: "member-grace", occurrenceId: "service-dec-06", cellKey: "worship::0", coverageState: "covered" as const, acceptedChannels: ["email" as const], acceptedAt: "2026-12-01T12:30:00.000Z", deliveryStates: [] },
    { memberId: "member-grace", occurrenceId: "service-dec-13", cellKey: "worship::0", coverageState: "covered" as const, acceptedChannels: ["email" as const, "sms" as const], acceptedAt: "2026-12-02T12:30:00.000Z", deliveryStates: [] },
    { memberId: "member-jordan", occurrenceId: "service-dec-06", cellKey: "slides::0", coverageState: "needs_review" as const, acceptedChannels: [], acceptedAt: "", deliveryStates: ["unknown"] },
    { memberId: "member-casey", occurrenceId: "service-dec-06", cellKey: "greeting::0", coverageState: "not_contacted" as const, acceptedChannels: [], acceptedAt: "", deliveryStates: [] },
    { memberId: "member-lee", occurrenceId: "service-dec-13", cellKey: "sound::0", coverageState: "not_contacted" as const, acceptedChannels: [], acceptedAt: "", deliveryStates: [] },
    { memberId: "guest-sam", occurrenceId: "service-dec-13", cellKey: "greeting::0", coverageState: "failed" as const, acceptedChannels: [], acceptedAt: "", deliveryStates: ["failed"] },
  ],
};

const recipients = buildScheduleCommunicationRecipients({
  schedule,
  members,
  positions: [
    { positionId: "worship", name: "Worship" },
    { positionId: "slides", name: "Slides" },
    { positionId: "greeting", name: "Greeting" },
    { positionId: "sound", name: "Sound" },
  ],
  coverage,
  intents: [],
  timeZone: "America/New_York",
});

const deliveredHistory: NotificationIntent = {
  intentId: "fixture-jordan-delivered", churchId: schedule.churchId,
  intentType: "schedule_initial_notification", sourceType: "team_schedule", sourceId: schedule.scheduleId,
  sourceVersion: "fixture", memberId: "member-jordan", occurrenceId: "service-dec-06", cellKey: "slides::0",
  channel: "sms", status: "sent", attemptStatus: "delivered", createdAt: "2026-12-02T12:00:00.000Z",
  updatedAt: "2026-12-02T12:02:00.000Z",
};

const publishedStatus: PublishedScheduleNotificationStatus = {
  enabled: true, channels: { email: true, sms: false }, published: true, actionState: "completed",
  result: { acceptedCount: 3, pendingCount: 0, emailEligibleCount: 4, suppressedCount: 1 },
};

const Fixture = () => {
  const [open, setOpen] = useState(false);
  const [emailReviewCount, setEmailReviewCount] = useState(0);
  const [smsReviewCount, setSmsReviewCount] = useState(0);
  const [historyFetches, setHistoryFetches] = useState<string[]>([]);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (open) wasOpenRef.current = true;
    else if (wasOpenRef.current) {
      triggerRef.current?.focus();
      wasOpenRef.current = false;
    }
  }, [open]);
  const counts = { requested: 0, accepted: 0, delivered: 0, failed: 0, uncertain: 0, responded: 0, waiting: 0, optedOut: 0, emailAccepted: 0, emailPending: 0, emailNeedsReview: 0 };
  return (
    <main className="min-h-screen bg-gray-950 p-4 text-gray-100">
      <button ref={triggerRef} id="schedule-message-trigger" type="button" className="min-h-11 rounded-md bg-cyan-700 px-4 py-2 font-semibold" onClick={() => setOpen(true)}>
        Open schedule messages
      </button>
      <p className="mt-3 text-sm text-gray-300">Isolated visual fixture. Review actions are inert; no email or text is sent.</p>
      <output className="mt-2 block text-xs text-gray-400" data-testid="fixture-actions">
        {JSON.stringify({ emailReviewCount, smsReviewCount, historyFetches })}
      </output>
      <ScheduleMessagesPanel
        open={open}
        onOpenChange={setOpen}
        churchId={schedule.churchId}
        scheduleId={schedule.scheduleId}
        scheduleName={schedule.name}
        teamName="Worship Team"
        startDate={schedule.startDate}
        endDate={schedule.endDate}
        published
        reviewAvailable
        recipients={recipients}
        coverage={coverage}
        canOpenMessagesWorkspace
        onOpenMessagesWorkspace={() => undefined}
        onOpenEmailReview={() => setEmailReviewCount((current) => current + 1)}
        onOpenSmsReview={() => setSmsReviewCount((current) => current + 1)}
        fetchRecipientHistory={async (memberId) => {
          setHistoryFetches((current) => [...current, memberId]);
          await new Promise((resolve) => setTimeout(resolve, 180));
          return memberId === deliveredHistory.memberId ? [deliveredHistory] : [];
        }}
        intents={[]}
        publishedScheduleNotification={publishedStatus}
        members={members}
        duplicateFirstNames={new Set()}
        counts={counts}
        loading={false}
        nextCursor=""
        sendingIntentId=""
        getVolunteerResponse={() => "pending"}
        onSend={() => undefined}
        onCloseInvitation={() => undefined}
        onLoadOlder={() => undefined}
      />
    </main>
  );
};

(window as Window & { __scheduleCommunicationFixture?: unknown }).__scheduleCommunicationFixture = true;
createRoot(document.getElementById("root")!).render(<Fixture />);
