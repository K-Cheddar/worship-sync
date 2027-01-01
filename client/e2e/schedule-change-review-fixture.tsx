import { useState } from "react";
import { createRoot } from "react-dom/client";
import "../src/index.css";
import type { TeamScheduleChangeDetail, TeamScheduleChangeSummary } from "../src/api/authTypes";
import ScheduleChangeSummaryPanel from "../src/pages/Teams/schedule/ScheduleChangeSummaryPanel";

const makeSummary = (scheduleId: string, changeCount: number, affectedVolunteerCount: number): TeamScheduleChangeSummary => ({
  scheduleId,
  churchId: "church-a",
  teamId: "team-a",
  baselineSource: "publication",
  baselineRevision: "2026-12-01T12:00:00.000Z",
  scheduleRevision: "2026-12-04T12:00:00.000Z",
  changeCount,
  affectedVolunteerCount,
  categoryCounts: {
    newAssignments: 1,
    removedAssignments: 1,
    reassignedSlots: 1,
    positionChanges: 1,
    positionNameChanges: 0,
    serviceChanges: 1,
  },
});

const evidence = {
  queued: [{ state: "queued", channel: "email" }],
  delivered: [{ state: "provider_accepted", channel: "sms", acceptedAt: "2026-12-02T12:00:00.000Z", deliveryConfirmed: true }],
  uncertain: [{ state: "uncertain", channel: "email", updatedAt: "2026-12-03T12:00:00.000Z" }],
  failed: [{ state: "failed", channel: "email", updatedAt: "2026-12-03T12:00:00.000Z" }],
  none: [{ state: "no_matching_initial_delivery_found", channel: "" }],
} satisfies Record<string, NonNullable<TeamScheduleChangeDetail["after"]>["communicationEvidence"]>;

const assignment = (overrides: Partial<NonNullable<TeamScheduleChangeDetail["after"]>>) => ({
  occurrenceId: "service-a@2026-12-13",
  logicalOccurrenceId: "service-a@2026-12-13",
  serviceName: "Sunday Gathering",
  serviceDate: "2026-12-13",
  startsAt: "2026-12-13T15:00:00.000Z",
  cellKey: "camera::0",
  positionId: "camera",
  positionName: "Camera 1",
  memberId: "member-james",
  assignmentGeneration: "generation-current",
  communicationEvidence: evidence.none,
  ...overrides,
});

const mixedDetails = (scheduleId: string): TeamScheduleChangeDetail[] => [
  {
    changeId: "change-added",
    category: "assignment_added",
    occurrenceIdentity: "service-a@2026-12-13",
    affectedMemberIds: ["member-james"],
    affectedPeople: [{ memberId: "member-james", name: "James Williams" }],
    after: assignment({ memberId: "member-james", communicationEvidence: evidence.queued }),
  },
  {
    changeId: "change-removed",
    category: "assignment_removed",
    occurrenceIdentity: "service-a@2026-12-13",
    affectedMemberIds: ["member-alex"],
    affectedPeople: [{ memberId: "member-alex", name: "Alex Johnson" }],
    before: assignment({ memberId: "member-alex", assignmentGeneration: "generation-old", communicationEvidence: evidence.delivered }),
  },
  {
    changeId: "change-reassigned",
    category: "assignment_reassigned",
    occurrenceIdentity: "service-a@2026-12-13",
    affectedMemberIds: ["member-alex", "member-sam"],
    affectedPeople: [
      { memberId: "member-alex", name: "Alex Johnson" },
      { memberId: "member-sam", name: "Sam Parker" },
    ],
    before: assignment({ memberId: "member-alex", assignmentGeneration: "generation-old", communicationEvidence: evidence.delivered }),
    after: assignment({ memberId: "member-sam", assignmentGeneration: "generation-new", communicationEvidence: evidence.none }),
  },
  {
    changeId: "change-position",
    category: "position_changed",
    occurrenceIdentity: "service-a@2026-12-13",
    affectedMemberIds: ["member-jordan"],
    affectedPeople: [{ memberId: "member-jordan", name: "Jordan Lee" }],
    before: assignment({ memberId: "member-jordan", positionName: "Audio" }),
    after: assignment({ memberId: "member-jordan", positionId: "presentation", cellKey: "presentation::0", positionName: "Presentation" }),
  },
  {
    changeId: "change-service",
    category: "service_details_changed",
    occurrenceIdentity: "service-a@2026-12-13",
    affectedMemberIds: ["member-casey"],
    affectedPeople: [{ memberId: "member-casey", name: "Casey Morgan" }],
    beforeOccurrence: {
      occurrenceId: "service-a@2026-12-13", logicalOccurrenceId: "service-a@2026-12-13", serviceId: "service-a",
      serviceIds: ["service-a"], name: "Sunday Gathering", startsAt: "2026-12-13T15:00:00.000Z", serviceDate: "2026-12-13",
    },
    afterOccurrence: {
      occurrenceId: "service-a@2026-12-13", logicalOccurrenceId: "service-a@2026-12-13", serviceId: "service-a",
      serviceIds: ["service-a"], name: "Sunday Gathering", startsAt: "2026-12-13T15:30:00.000Z", serviceDate: "2026-12-13",
    },
    fieldsChanged: ["startsAt"],
    beforeAssignments: [assignment({ memberId: "member-casey", startsAt: "2026-12-13T15:00:00.000Z", communicationEvidence: evidence.uncertain })],
    afterAssignments: [assignment({ memberId: "member-casey", startsAt: "2026-12-13T15:30:00.000Z", communicationEvidence: evidence.failed })],
    communicationDetailsAvailable: false,
  },
].map((detail) => ({ ...detail, occurrenceIdentity: detail.occurrenceIdentity || scheduleId }));

const largeDetails = (scheduleId: string) => Array.from({ length: 80 }, (_, index): TeamScheduleChangeDetail => ({
  changeId: `large-${index}`,
  category: "assignment_added",
  occurrenceIdentity: `service-a@${String(index + 1).padStart(2, "0")}`,
  affectedMemberIds: [`member-${index}`],
  affectedPeople: [{ memberId: `member-${index}`, name: `Volunteer ${index + 1}` }],
  after: assignment({
    memberId: `member-${index}`,
    occurrenceId: `service-a@2026-12-${String((index % 28) + 1).padStart(2, "0")}`,
    serviceDate: `2026-12-${String((index % 28) + 1).padStart(2, "0")}`,
  }),
})).map((row) => ({ ...row, occurrenceIdentity: `${scheduleId}:${row.occurrenceIdentity}` }));

const Fixture = () => {
  const [scheduleId, setScheduleId] = useState("schedule-mixed");
  const [canEdit, setCanEdit] = useState(true);
  const scheduleRevision = scheduleId === "schedule-mixed" ? "2026-12-04T12:00:00.000Z" : scheduleId;
  return (
    <main className="min-h-screen bg-gray-950 p-3 text-white sm:p-5">
      <div className="mx-auto max-w-5xl space-y-3">
        <h1 className="text-xl font-semibold">December schedule</h1>
        <p className="text-sm text-gray-300">Published schedule workspace. Change review is available to schedule editors.</p>
        <div className="flex flex-wrap gap-2" aria-label="Fixture scenarios">
          {[
            ["schedule-mixed", "Mixed changes"],
            ["schedule-none", "No changes"],
            ["schedule-error", "Failed summary"],
            ["schedule-loading", "Loading summary"],
            ["schedule-stale", "Stale review"],
            ["schedule-large", "Large schedule"],
          ].map(([id, label]) => (
            <button key={id} type="button" className="min-h-[42px] rounded border border-gray-700 px-3 py-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300"
              onClick={() => setScheduleId(id)}>{label}</button>
          ))}
          <button type="button" className="min-h-[42px] rounded border border-gray-700 px-3 py-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300"
            onClick={() => setCanEdit((value) => !value)}>{canEdit ? "Switch to limited access" : "Switch to editor access"}</button>
        </div>
        <section className="rounded-md border border-gray-800 bg-gray-900/40 p-3" aria-label="Schedule workspace">
          {canEdit ? <ScheduleChangeSummaryPanel churchId="church-a" scheduleId={scheduleId}
            scheduleRevision={scheduleRevision} positionsRevision="camera:Camera 1|presentation:Presentation" serviceTimeZone="UTC" />
            : <p role="status" className="text-sm text-gray-300">You have read-only access to this schedule.</p>}
          <div className="mt-5 rounded border border-gray-800 p-3 text-sm text-gray-300">
            Schedule assignments remain available here while changes are reviewed.
          </div>
        </section>
      </div>
    </main>
  );
};

createRoot(document.getElementById("root")!).render(<Fixture />);

export { makeSummary, mixedDetails, largeDetails };
