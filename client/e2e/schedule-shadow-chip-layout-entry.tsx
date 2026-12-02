import { createRef } from "react";
import { createRoot } from "react-dom/client";
import type { RefObject } from "react";
import type { TeamScheduleShadowAssignment } from "../src/api/authTypes";
import ScheduleShadowChip from "../src/pages/Teams/schedule/ScheduleShadowChip";
import {
  CurrentMemberIdentityProvider,
} from "../src/pages/Teams/components/CurrentUserMemberIndicator";
import {
  ScheduleAssignmentContext,
  type ScheduleAssignmentHandlers,
} from "../src/pages/Teams/schedule/ScheduleAssignmentContext";
import "../src/index.css";

type LayoutCase = {
  id: string;
  shadow: TeamScheduleShadowAssignment;
  memberName: string;
  canEdit: boolean;
  memberId?: string;
};

type LayoutFixtureWindow = Window & {
  scheduleShadowRemovalCalls?: unknown[];
};

const layouts = [
  { name: "standard-grid", width: 52 },
  { name: "transposed-grid", width: 68 },
  { name: "board", width: 104 },
];

const assignments: LayoutCase[] = [
  {
    id: "shadow-short",
    shadow: { memberId: "m-short", kind: "shadow" },
    memberName: "Jo",
    canEdit: true,
    memberId: "m-short",
  },
  {
    id: "shadow-long",
    shadow: { memberId: "m-long", kind: "shadow" },
    memberName: "Alexandra Montgomery-Smith",
    canEdit: true,
    memberId: "m-long",
  },
  {
    id: "reverse-short",
    shadow: { memberId: "m-reverse-short", kind: "reverse_shadow" },
    memberName: "Bo",
    canEdit: true,
    memberId: "m-reverse-short",
  },
  {
    id: "reverse-long-you",
    shadow: { memberId: "m-reverse-long", kind: "reverse_shadow" },
    memberName: "Christopher Van der Meer",
    canEdit: true,
    memberId: "m-reverse-long",
  },
  {
    id: "read-only",
    shadow: { memberId: "m-read-only", kind: "shadow" },
    memberName: "Read Only Volunteer",
    canEdit: false,
    memberId: "m-read-only",
  },
];

const handlersRef = createRef<ScheduleAssignmentHandlers>() as RefObject<
  ScheduleAssignmentHandlers
>;
handlersRef.current = {
  commitShadowAssignment: (assignment) => {
    const testWindow = window as LayoutFixtureWindow;
    testWindow.scheduleShadowRemovalCalls?.push(assignment);
    return Promise.resolve();
  },
} as unknown as ScheduleAssignmentHandlers;

const fixtureWindow = window as LayoutFixtureWindow;
fixtureWindow.scheduleShadowRemovalCalls = [];

createRoot(document.getElementById("root")!).render(
  <CurrentMemberIdentityProvider memberId="m-reverse-long">
    <ScheduleAssignmentContext.Provider value={handlersRef}>
      <main className="min-h-dvh bg-gray-950 p-4 text-white">
        <h1 className="mb-3 text-sm">Schedule shadow chip layout fixture</h1>
        <div className="flex flex-wrap items-start gap-4">
          {layouts.map((layout) => (
            <section key={layout.name}>
              <h2 className="mb-1 text-xs text-gray-300">
                {layout.name} ({layout.width}px)
              </h2>
              <div
                data-layout={layout.name}
                className="flex flex-col gap-1"
                style={{ width: layout.width }}
              >
                {assignments.map((assignment) => (
                  <div key={assignment.id} data-case={assignment.id}>
                    <ScheduleShadowChip
                      occurrenceId="o1"
                      cellKey="p1::0"
                      positionId="p1"
                      shadow={assignment.shadow}
                      memberName={assignment.memberName}
                      memberId={assignment.memberId}
                      canEdit={assignment.canEdit}
                    />
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </main>
    </ScheduleAssignmentContext.Provider>
  </CurrentMemberIdentityProvider>,
);
