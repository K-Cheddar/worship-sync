import { useState } from "react";
import { createRoot } from "react-dom/client";
import "../src/index.css";
import SchedulePublicationReview from "../src/pages/Teams/schedule/SchedulePublicationReview";
import ScheduleWorkspaceToolbar from "../src/pages/Teams/schedule/ScheduleWorkspaceToolbar";
import type { SchedulePublicationReviewMode } from "../src/pages/Teams/schedule/SchedulePublicationReview";
import type { PublishedScheduleNotificationStatus } from "../src/api/authTypes";

const status: PublishedScheduleNotificationStatus = {
  enabled: true,
  channels: { email: true, sms: true },
  effectiveChannel: "both",
  effectiveChannelSource: "team",
  emailServerGateEnabled: true,
  emailProviderReady: true,
  smsAuthorizationEnabled: true,
  smsServerGateEnabled: true,
  smsMessagingReady: false,
  smsMessagingReadinessMessage: "Finish church texting setup to send text messages.",
  published: false,
  actionState: "",
  publicationReviewRevision: {
    churchId: "church-1",
    teamId: "team-worship",
    scheduleId: "schedule-december-2026",
    scheduleUpdatedAt: "2026-12-01T12:00:00.000Z",
    churchSettingsRevision: 3,
    teamSettingsRevision: 2,
    channelSettingsRevision: 2,
    smsAuthorizationRevision: 1,
    messagingConfigRevision: 1,
    reviewedAt: "2026-12-01T12:01:00.000Z",
    hasExistingAction: false,
    configuredChannels: { email: true, sms: true },
    willQueueChannels: { email: true, sms: true },
  },
};

const Fixture = () => {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<SchedulePublicationReviewMode>("publish");
  const openReview = (nextMode: SchedulePublicationReviewMode) => {
    setMode(nextMode);
    setOpen(true);
  };
  return (
    <main className="min-h-screen bg-gray-950 p-4 text-white sm:p-6">
      <div className="mx-auto max-w-4xl space-y-4">
        <h1 className="text-xl font-semibold">Team schedules</h1>
        <button
          type="button"
          className="min-h-[44px] rounded-md bg-cyan-700 px-4 py-2 font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300"
          onClick={() => openReview("publish")}
        >
          Review &amp; Publish
        </button>
        <button
          type="button"
          className="ml-2 min-h-[44px] rounded-md border border-amber-700 px-4 py-2 font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-300"
          onClick={() => openReview("unpublish")}
        >
          Review unpublishing
        </button>
        <button
          type="button"
          className="ml-2 min-h-[44px] rounded-md border border-gray-700 px-4 py-2 font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300"
          onClick={() => openReview("copy-link")}
        >
          Review published link
        </button>
        <p className="max-w-prose text-sm text-gray-300">
          A representative draft with incomplete staffing, selected email and text, and an unavailable text provider.
        </p>
      </div>
      <section className="mx-auto mt-8 max-w-4xl rounded-lg border border-gray-800 bg-gray-900/50 p-3 sm:p-4" aria-label="Published schedule workspace example">
        <ScheduleWorkspaceToolbar
          staffingSummary={<div role="status" className="text-sm text-gray-300">Staffing: 12 of 16 required positions filled</div>}
          canEdit
          canUndo={false}
          canRedo={false}
          undoBlockedByPendingSave={false}
          redoBlockedByPendingSave={false}
          autoFilling={false}
          undoLabel={null}
          redoLabel={null}
          undoShortcut={{ undo: "Ctrl+Z", redo: "Ctrl+Y" }}
          onUndo={() => undefined}
          onRedo={() => undefined}
          lifecycleStatus="published"
          isScheduleActionPending={false}
          isPublicationPending={false}
          onPublicationChange={() => undefined}
          notificationStatusMessage="Notifications are queued, but a channel is unavailable."
          notificationStatusNeedsAttention
          onReviewMessages={() => undefined}
          showOrganizeOptions={false}
          organizeMode="byService"
          onOrganizeModeChange={() => undefined}
          scheduleLayout="board"
          scheduleLayoutOptions={[{ value: "board", label: "Board" }]}
          onScheduleLayoutChange={() => undefined}
          moreMenuItems={[]}
        />
      </section>
      <SchedulePublicationReview
        open={open}
        mode={mode}
        published={mode !== "publish"}
        teamName="Worship Team"
        scheduleName="December 2026"
        serviceDates={[
          "2026-12-06",
          "2026-12-13",
          "2026-12-20",
          "2026-12-24",
          "2026-12-25",
          "2026-12-27",
        ]}
        filledPositions={12}
        requiredPositions={16}
        scheduledVolunteerCount={9}
        notificationStatus={mode === "copy-link" ? { ...status, published: true, actionState: "pending" } : status}
        onClose={() => setOpen(false)}
        onConfirm={() => setOpen(false)}
        onRetry={() => undefined}
        onReviewMessages={() => undefined}
        publicUrl={mode === "copy-link" ? "https://example.test/schedule/december-2026" : undefined}
        confirmLabelOverride={mode === "copy-link" ? "Copy link" : undefined}
      />
    </main>
  );
};

createRoot(document.getElementById("root")!).render(<Fixture />);
