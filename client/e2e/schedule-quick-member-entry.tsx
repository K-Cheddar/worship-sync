import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import ScheduleAssignmentPicker from "../src/pages/Teams/schedule/ScheduleAssignmentPicker";
import AddTeamMembersDialog from "../src/pages/Teams/components/AddTeamMembersDialog";
import type { TeamRosterCandidate, TeamRosterMember, TeamRecord } from "../src/api/authTypes";
import "../src/index.css";

type PickerTestWindow = Window & {
  forcePickerRerender?: () => void;
  addPickerMember?: () => void;
};

const Fixture = () => {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [rosterOpen, setRosterOpen] = useState(false);
  const rosterTeam: TeamRecord = {
    churchId: "church-1",
    teamId: "team-1",
    name: "Worship",
    memberIds: [],
  };
  const rosterCandidates: TeamRosterCandidate[] = [
    { memberId: "candidate-avery", firstName: "Avery", lastName: "Singer" },
    { memberId: "candidate-jordan", firstName: "Jordan", lastName: "Lee" },
    { memberId: "candidate-scheduling", firstName: "Scheduling E2E", lastName: "Volunteer" },
    ...Array.from({ length: 22 }, (_, index) => ({
      memberId: "candidate-" + (index + 1),
      firstName: "Volunteer " + (index + 1),
      lastName: "Person",
    })),
  ];
  const [members, setMembers] = useState<TeamRosterMember[]>(
    Array.from({ length: 36 }, (_, index) => ({
      memberId: `member-${index + 1}`,
      churchId: "church-1",
      firstName: `Member ${index + 1}`,
      lastName: "Volunteer",
      positionIds: ["vocal"],
      blockoutDates: [],
    })),
  );
  const [, setRenderVersion] = useState(0);
  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        anchor?.focus();
      }
    };
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        !event.target.closest(
          "[data-schedule-assignment-menu], [data-schedule-cell-trigger]",
        )
      )
        setOpen(false);
    };
    document.addEventListener("keydown", dismiss);
    document.addEventListener("pointerdown", outside);
    const testWindow = window as PickerTestWindow;
    testWindow.forcePickerRerender = () => setRenderVersion((version) => version + 1);
    testWindow.addPickerMember = () => setMembers((current) => [
      ...current,
      {
        memberId: `member-${current.length + 1}`,
        churchId: "church-1",
        firstName: `Member ${current.length + 1}`,
        lastName: "Volunteer",
        positionIds: ["vocal"],
        blockoutDates: [],
      },
    ]);
    return () => {
      document.removeEventListener("keydown", dismiss);
      document.removeEventListener("pointerdown", outside);
      delete testWindow.forcePickerRerender;
      delete testWindow.addPickerMember;
    };
  }, [anchor]);
  return (
    <main className="min-h-dvh bg-gray-950 p-4 text-white">
      <button
        data-schedule-cell-trigger
        ref={setAnchor}
        onClick={() => {
          setQuery("");
          setOpen(true);
        }}
      >
        Choose assignee
      </button>
      <p role="status">{status}</p>
      <button type="button" onClick={() => setRosterOpen(true)}>
        Open Add Members dialog
      </button>
      <ScheduleAssignmentPicker
        open={open}
        anchorEl={anchor}
        label="Sunday Vocal"
        churchId="church-1"
        teamId="team-1"
        teamName="Worship"
        positionId="vocal"
        positionName="Vocal"
        members={members}
        assignmentQuery={query}
        onAssignmentQueryChange={setQuery}
        currentPrimaryMemberId=""
        currentAssigneeLabel="Empty"
        getIssue={() => ""}
        onSelectMember={(memberId) => {
          const selectedMember = members.find((member) => member.memberId === memberId);
          setStatus(`Selected ${selectedMember?.firstName || "member"}`);
          setOpen(false);
        }}
        onClose={() => {
          setOpen(false);
          anchor?.focus();
        }}
        onAssignGuest={() => undefined}
        onCreateMember={async (draft) => {
          setStatus(`Saved ${draft.firstName} ${draft.lastName}`);
          setOpen(false);
          return {
            member: {
              memberId: "created",
              churchId: "church-1",
              ...draft,
              positionIds: ["vocal"],
              blockoutDates: [],
            },
          };
        }}
      />
      <AddTeamMembersDialog
        open={rosterOpen}
        churchId="church-1"
        team={rosterTeam}
        members={rosterCandidates}
        rosterMembersComplete
        rosterScopeKey="e2e-scope"
        onClose={() => setRosterOpen(false)}
        onAdded={() => undefined}
        onCreateNew={() => setRosterOpen(false)}
      />
    </main>
  );
};
createRoot(document.getElementById("root")!).render(<Fixture />);
