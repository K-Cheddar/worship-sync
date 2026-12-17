import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import "../src/index.css";
import type {
  PositionRequirement,
  TeamPosition,
  TeamRosterMember,
  TeamScheduleCellAssignment,
  TeamScheduleOccurrence,
} from "../src/api/authTypes";
import Button from "../src/components/Button/Button";
import Menu from "../src/components/Menu/Menu";
import { CurrentMemberIdentityProvider } from "../src/pages/Teams/components/CurrentUserMemberIndicator";
import ScheduleBoardView from "../src/pages/Teams/schedule/ScheduleBoardView";
import ScheduleGridCell from "../src/pages/Teams/schedule/ScheduleGridCell";
import ScheduleStaffingSummary from "../src/pages/Teams/schedule/ScheduleStaffingSummary";
import ScheduleToolbar from "../src/pages/Teams/schedule/ScheduleToolbar";
import {
  aggregateOccurrenceFill,
  buildScheduleColumns,
  computeOccurrenceFill,
  getPrimaryAssignmentStatus,
  getRequiredCount,
  isOccurrenceStaffingSlot,
  matchesScheduleAssignmentFilter,
  type OccurrenceFill,
  type ScheduleAssignmentFilter,
  type ScheduleSlotColumn,
} from "../src/pages/Teams/schedule/scheduleRequirements";
import type { TeamScheduleAssignmentResponse } from "../src/pages/Teams/schedule/scheduleResponseState";
import {
  ScheduleAssignmentContext,
  type ScheduleAssignmentHandlers,
} from "../src/pages/Teams/schedule/ScheduleAssignmentContext";
import useScheduleAssignmentFilter from "../src/pages/Teams/schedule/useScheduleAssignmentFilter";
import { scheduleGridCellKey, scheduleRowTone } from "../src/pages/Teams/schedule/scheduleUtils";

const positions: TeamPosition[] = [
  { positionId: "audio", churchId: "fixture", teamId: "worship", name: "Audio" },
  { positionId: "slides", churchId: "fixture", teamId: "worship", name: "Slides" },
  { positionId: "vocal", churchId: "fixture", teamId: "worship", name: "Vocal" },
  { positionId: "lighting", churchId: "fixture", teamId: "worship", name: "Lighting" },
];

const occurrences: TeamScheduleOccurrence[] = [
  {
    occurrenceId: "occ-1",
    serviceId: "sunday",
    name: "Sunday service · Dec 6",
    serviceDate: "2026-12-06",
    startsAt: "2026-12-06T15:00:00.000Z",
  },
  {
    occurrenceId: "occ-2",
    serviceId: "sunday",
    name: "Sunday service · Dec 13",
    serviceDate: "2026-12-13",
    startsAt: "2026-12-13T15:00:00.000Z",
  },
];

const requirements: PositionRequirement[] = [
  { positionId: "audio", count: 1 },
  { positionId: "slides", count: 1 },
  { positionId: "vocal", count: 1 },
];
const requirementsByOccurrence = new Map(
  occurrences.map((occurrence) => [occurrence.occurrenceId, requirements]),
);
const initialAdditionalPositionSlots = { "occ-2": ["lighting::0"] };
type AdditionalPositionSlots = Record<string, string[]>;

const members: TeamRosterMember[] = [
  { memberId: "m-audio-1", churchId: "fixture", firstName: "Avery", lastName: "Chen", positionIds: ["audio"], blockoutDates: [] },
  { memberId: "m-vocal-1", churchId: "fixture", firstName: "Riley", lastName: "Shah", positionIds: ["vocal"], blockoutDates: [] },
  { memberId: "m-audio-2", churchId: "fixture", firstName: "Morgan", lastName: "Diaz", positionIds: ["audio"], blockoutDates: [] },
  { memberId: "m-slides-2", churchId: "fixture", firstName: "Taylor", lastName: "Reed", positionIds: ["slides"], blockoutDates: [] },
  { memberId: "m-vocal-2", churchId: "fixture", firstName: "Jamie", lastName: "Park", positionIds: ["vocal"], blockoutDates: [] },
  { memberId: "m-jordan", churchId: "fixture", firstName: "Jordan", lastName: "Lee", positionIds: ["audio", "slides", "vocal"], blockoutDates: [] },
];

type AssignmentRows = Record<string, Record<string, TeamScheduleCellAssignment>>;
type ResponseRows = Record<string, Record<string, TeamScheduleAssignmentResponse>>;

const initialAssignments: AssignmentRows = {
  "occ-1": {
    "audio::0": { primaryMemberId: "m-audio-1" },
    "vocal::0": { primaryMemberId: "m-vocal-1" },
  },
  "occ-2": {
    "audio::0": { primaryMemberId: "m-audio-2" },
    "slides::0": { primaryMemberId: "m-slides-2" },
    "vocal::0": { primaryMemberId: "m-vocal-2" },
  },
};

const initialResponses: ResponseRows = {
  "occ-1": {
    "audio::0": { memberId: "m-audio-1", response: "accepted" },
    "vocal::0": { memberId: "m-vocal-1", response: "declined" },
  },
  "occ-2": {
    "slides::0": { memberId: "m-slides-2", response: "accepted" },
  },
};

type FixtureApi = {
  switchContext: (scope: string) => void;
  remoteDecline: () => void;
  remoteAccept: () => void;
  remoteAdditionalDecline: () => void;
  remoteAdditionalAccept: () => void;
  fillRequired: () => void;
  setEditable: (editable: boolean) => void;
  reset: () => void;
};

declare global {
  interface Window {
    scheduleFilterFixture?: FixtureApi;
  }
}

const ScheduleStaffingFiltersFixture = () => {
  const [assignments, setAssignments] = useState<AssignmentRows>(initialAssignments);
  const [responses, setResponses] = useState<ResponseRows>(initialResponses);
  const [additionalPositionSlots, setAdditionalPositionSlots] = useState<AdditionalPositionSlots>(initialAdditionalPositionSlots);
  const [scope, setScope] = useState("fixture:team:December:saved");
  const [assignmentFilter, changeAssignmentFilter] = useScheduleAssignmentFilter(scope);
  const [layout, setLayout] = useState<"grid" | "transpose" | "board">("grid");
  const [editable, setEditable] = useState(true);
  const [activeSlot, setActiveSlot] = useState<{ occurrenceId: string; columnKey: string } | null>(null);
  const assignmentHandlersRef = useRef<ScheduleAssignmentHandlers | null>(null);
  const actionsTriggerRef = useRef<HTMLButtonElement>(null);

  const columns = useMemo(() => buildScheduleColumns({
    occurrences,
    requirementsByOccurrence,
    additionalPositionSlots,
    positions,
    teamPositionIds: positions.map((position) => position.positionId),
  }), [additionalPositionSlots]);

  const fillByOccurrence = useMemo(() => {
    const fill = new Map<string, OccurrenceFill>();
    occurrences.forEach((occurrence) => {
      fill.set(
        occurrence.occurrenceId,
        computeOccurrenceFill(
          columns,
          requirementsByOccurrence.get(occurrence.occurrenceId),
          assignments[occurrence.occurrenceId],
          responses[occurrence.occurrenceId],
          additionalPositionSlots[occurrence.occurrenceId],
        ),
      );
    });
    return fill;
  }, [additionalPositionSlots, assignments, responses]);
  const staffing = useMemo(
    () => aggregateOccurrenceFill(fillByOccurrence.values()),
    [fillByOccurrence],
  );

  const filterMatchKeys = useMemo(() => {
    const matches = new Set<string>();
    if (assignmentFilter === "all") return matches;
    occurrences.forEach((occurrence) => {
      const occurrenceRequirements = requirementsByOccurrence.get(occurrence.occurrenceId);
      columns.forEach((column) => {
        if (!isOccurrenceStaffingSlot(column, occurrenceRequirements, additionalPositionSlots[occurrence.occurrenceId])) return;
        const status = getPrimaryAssignmentStatus(
          assignments[occurrence.occurrenceId]?.[column.columnKey],
          responses[occurrence.occurrenceId]?.[column.columnKey],
        );
        if (matchesScheduleAssignmentFilter(
          assignmentFilter,
          status,
          isOccurrenceStaffingSlot(column, occurrenceRequirements, additionalPositionSlots[occurrence.occurrenceId]),
        )) {
          matches.add(scheduleGridCellKey(occurrence.occurrenceId, column.columnKey));
        }
      });
    });
    return matches;
  }, [additionalPositionSlots, assignmentFilter, assignments, responses]);

  const buildCellProps = useCallback((
    occurrence: TeamScheduleOccurrence,
    column: ScheduleSlotColumn,
    rowTone: string,
  ) => {
    const occurrenceRequirements = requirementsByOccurrence.get(occurrence.occurrenceId);
    const cellKey = scheduleGridCellKey(occurrence.occurrenceId, column.columnKey);
    const isSlotEnabled = isOccurrenceStaffingSlot(
      column,
      occurrenceRequirements,
      additionalPositionSlots[occurrence.occurrenceId],
    );
    return {
      occurrenceId: occurrence.occurrenceId,
      occurrenceName: occurrence.name,
      occurrenceDate: occurrence.serviceDate || "2026-12-06",
      columnKey: column.columnKey,
      positionId: column.positionId,
      columnLabel: column.label,
      rowTone,
      slot: column.slot,
      requiredCount: getRequiredCount(occurrenceRequirements, column.positionId),
      isSlotEnabled,
      isAdditionalPosition: Boolean(additionalPositionSlots[occurrence.occurrenceId]?.includes(column.columnKey)),
      isFilterMatch: assignmentFilter === "all" ? undefined : filterMatchKeys.has(cellKey),
      axisHighlightClassName: "",
      assignmentCell: assignments[occurrence.occurrenceId]?.[column.columnKey],
      assignmentResponse: responses[occurrence.occurrenceId]?.[column.columnKey],
      isMemberHighlighted: false,
      isActiveSlot: activeSlot?.occurrenceId === occurrence.occurrenceId && activeSlot.columnKey === column.columnKey,
      justFilled: false,
      allMembers: members,
      duplicateFirstNames: new Set<string>(),
      canEdit: editable,
    };
  }, [activeSlot, additionalPositionSlots, assignmentFilter, assignments, editable, filterMatchKeys, responses]);

  const openAssignmentPicker = useCallback((cell: { occurrenceId: string; columnKey: string }) => {
    setActiveSlot(cell);
  }, []);
  const removeAdditionalPosition = useCallback(({ serviceId, cellKey }: { serviceId: string; cellKey: string }) => {
    setAdditionalPositionSlots((current) => {
      const next = { ...current };
      const remaining = (next[serviceId] || []).filter((key) => key !== cellKey);
      if (remaining.length) next[serviceId] = remaining;
      else delete next[serviceId];
      return next;
    });
    setAssignments((current) => {
      const next = { ...current };
      const rows = { ...(next[serviceId] || {}) };
      delete rows[cellKey];
      if (Object.keys(rows).length) next[serviceId] = rows;
      else delete next[serviceId];
      return next;
    });
    setResponses((current) => {
      const next = { ...current };
      const rows = { ...(next[serviceId] || {}) };
      delete rows[cellKey];
      if (Object.keys(rows).length) next[serviceId] = rows;
      else delete next[serviceId];
      return next;
    });
  }, []);
  assignmentHandlersRef.current = {
    activateSlot: openAssignmentPicker,
    clearActiveSlot: () => setActiveSlot(null),
    requestRemoveAdditionalPosition: removeAdditionalPosition,
  } as unknown as ScheduleAssignmentHandlers;

  const updateActiveAssignment = (memberId: string | null) => {
    if (!activeSlot) return;
    const { occurrenceId, columnKey } = activeSlot;
    setAssignments((current) => {
      const occurrenceAssignments = { ...(current[occurrenceId] || {}) };
      if (memberId) occurrenceAssignments[columnKey] = { primaryMemberId: memberId };
      else delete occurrenceAssignments[columnKey];
      return { ...current, [occurrenceId]: occurrenceAssignments };
    });
    setResponses((current) => {
      const occurrenceResponses = { ...(current[occurrenceId] || {}) };
      delete occurrenceResponses[columnKey];
      return { ...current, [occurrenceId]: occurrenceResponses };
    });
    setActiveSlot(null);
  };

  useEffect(() => {
    window.scheduleFilterFixture = {
      switchContext: setScope,
      remoteDecline: () => setResponses((current) => ({
        ...current,
        "occ-2": { ...current["occ-2"], "audio::0": { memberId: "m-audio-2", response: "declined" } },
      })),
      remoteAccept: () => setResponses((current) => ({
        ...current,
        "occ-2": { ...current["occ-2"], "audio::0": { memberId: "m-audio-2", response: "accepted" } },
      })),
      remoteAdditionalDecline: () => setResponses((current) => ({
        ...current,
        "occ-1": { ...current["occ-1"], "lighting::0": { memberId: "m-jordan", response: "declined" } },
      })),
      remoteAdditionalAccept: () => setResponses((current) => ({
        ...current,
        "occ-1": { ...current["occ-1"], "lighting::0": { memberId: "m-jordan", response: "accepted" } },
      })),
      fillRequired: () => {
        const nextAssignments: AssignmentRows = {};
        const nextResponses: ResponseRows = {};
        occurrences.forEach((occurrence) => {
          nextAssignments[occurrence.occurrenceId] = { ...(assignments[occurrence.occurrenceId] || {}) };
          nextResponses[occurrence.occurrenceId] = { ...(responses[occurrence.occurrenceId] || {}) };
          columns.forEach((column) => {
            if (!isOccurrenceStaffingSlot(
              column,
              requirementsByOccurrence.get(occurrence.occurrenceId),
              additionalPositionSlots[occurrence.occurrenceId],
            )) return;
            const memberId = `fixture-${occurrence.occurrenceId}-${column.positionId}`;
            nextAssignments[occurrence.occurrenceId][column.columnKey] = { primaryMemberId: memberId };
            nextResponses[occurrence.occurrenceId][column.columnKey] = { memberId, response: "accepted" };
          });
        });
        setAssignments(nextAssignments);
        setResponses(nextResponses);
      },
      setEditable,
      reset: () => {
        setAssignments(initialAssignments);
        setResponses(initialResponses);
        setAdditionalPositionSlots(initialAdditionalPositionSlots);
        setEditable(true);
        setActiveSlot(null);
        setScope(`fixture:team:December:${Date.now()}`);
      },
    };
    return () => {
      delete window.scheduleFilterFixture;
    };
  }, [additionalPositionSlots, assignments, columns, responses]);

  const selectedOccurrence = activeSlot
    ? occurrences.find((occurrence) => occurrence.occurrenceId === activeSlot.occurrenceId)
    : null;
  const selectedColumn = activeSlot
    ? columns.find((column) => column.columnKey === activeSlot.columnKey)
    : null;
  const activeMemberId = activeSlot
    ? assignments[activeSlot.occurrenceId]?.[activeSlot.columnKey]?.primaryMemberId
    : undefined;
  const activeMember = members.find((member) => member.memberId === activeMemberId);

  const layoutOptions = [
    { value: "board" as const, label: "Cards" },
    { value: "grid" as const, label: "Grid" },
    { value: "transpose" as const, label: "By position" },
  ];
  const scheduleMenuItems = [{
    element: <span>Layout</span>,
    subItems: layoutOptions.map((option) => ({
      text: `${layout === option.value ? "✓ " : ""}${option.label}`,
      onClick: () => setLayout(option.value),
    })),
  }];
  const addPositionItems = [{
    text: "Add Lighting to Dec 6",
    onClick: () => setAdditionalPositionSlots((current) => ({
      ...current,
      "occ-1": [...new Set([...(current["occ-1"] || []), "lighting::0"])],
    })),
  }];

  return (
    <MemoryRouter>
      <CurrentMemberIdentityProvider memberId={null}>
        <main className="mx-auto min-h-screen max-w-screen-2xl bg-gray-900 p-3 text-gray-100 sm:p-4 lg:p-6">
          <section aria-label="Schedule staffing workspace" className="min-w-0 space-y-3">
            <ScheduleStaffingSummary
              serviceCount={occurrences.length}
              filled={staffing.filled}
              required={staffing.required}
              unassigned={staffing.unassigned}
              declined={staffing.declined}
              awaitingResponse={staffing.awaitingResponse}
              accepted={staffing.accepted}
              staffingStarted
              assignmentFilter={assignmentFilter}
              onAssignmentFilterChange={changeAssignmentFilter}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Menu
                align="start"
                menuItems={addPositionItems}
                TriggeringButton={<Button type="button" variant="tertiary">Add position</Button>}
              />
              <ScheduleToolbar
                membersControl={null}
                canEdit={editable}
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
                assignmentFilter={assignmentFilter}
                onAssignmentFilterChange={changeAssignmentFilter}
                menuItems={scheduleMenuItems}
                actionsTriggerRef={actionsTriggerRef}
              />
            </div>

            <ScheduleAssignmentContext.Provider value={assignmentHandlersRef}>
              {layout === "board" ? (
                <div className="max-w-full overflow-x-auto" data-testid="schedule-board-scroll">
                  <ScheduleBoardView
                    groups={[{
                      serviceId: "sunday",
                      serviceName: "Sunday Service",
                      occurrences,
                      sharedTiming: { sharedWeekday: "Sunday", sharedTime: "10:00 AM" },
                    }]}
                    columns={columns}
                    teamName="Worship Team"
                    timeZone="America/New_York"
                    canEdit={editable}
                    nextUpcomingOccurrenceId={null}
                    fillByOccurrence={fillByOccurrence}
                    assignmentFilter={assignmentFilter}
                    isExpanded={() => true}
                    onToggleExpanded={() => undefined}
                    serviceArchivedById={() => false}
                    onOpenServiceSummary={() => undefined}
                    getAdditionalPositionOptions={() => []}
                    buildCellProps={buildCellProps}
                  />
                </div>
              ) : (
                <div className="max-w-full overflow-x-auto" data-testid="schedule-grid-scroll">
                  {assignmentFilter !== "all" && filterMatchKeys.size === 0 ? (
                    <p role="status" className="mb-2 rounded-md border border-gray-700 px-3 py-2 text-sm text-gray-300">
                      No assignments match this filter. Select All assignments to clear it.
                    </p>
                  ) : null}
                  {layout === "grid" ? (
                    <table className="w-max border-collapse text-left text-sm" data-testid="standard-grid">
                      <colgroup>
                        <col style={{ width: "18rem", minWidth: "18rem" }} />
                        {occurrences.map((occurrence) => (
                          <col key={occurrence.occurrenceId} style={{ width: "17rem", minWidth: "17rem" }} />
                        ))}
                      </colgroup>
                      <thead>
                        <tr>
                          <th className="sticky left-0 top-0 z-20 border border-gray-700 bg-gray-950 px-3 py-2 text-left">Position</th>
                          <th colSpan={occurrences.length} className="border border-gray-700 bg-gray-950 px-3 py-2 text-center">Sunday Service</th>
                        </tr>
                        <tr>
                          <th className="sticky left-0 top-8 z-20 border border-gray-700 bg-gray-950 px-3 py-2">Worship Team</th>
                          {occurrences.map((occurrence) => (
                            <th key={occurrence.occurrenceId} className="sticky top-8 z-10 border border-gray-700 bg-gray-950 px-3 py-2 text-left">{occurrence.name}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {columns.map((column, rowIndex) => (
                          <tr key={column.columnKey}>
                            <th className={`sticky left-0 z-10 border border-gray-700 px-3 py-2 text-left ${scheduleRowTone(rowIndex)}`}>{column.label}</th>
                            {occurrences.map((occurrence) => (
                              <ScheduleGridCell
                                key={scheduleGridCellKey(occurrence.occurrenceId, column.columnKey)}
                                {...buildCellProps(occurrence, column, scheduleRowTone(rowIndex))}
                              />
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <table className="w-max border-collapse text-left text-sm" data-testid="transposed-grid">
                      <colgroup>
                        <col style={{ width: "15rem", minWidth: "15rem" }} />
                        {columns.map((column) => (
                          <col key={column.columnKey} style={{ width: "15rem", minWidth: "15rem" }} />
                        ))}
                      </colgroup>
                      <thead>
                        <tr>
                          <th className="sticky left-0 top-0 z-20 border border-gray-700 bg-gray-950 px-3 py-2">Service</th>
                          {columns.map((column, columnIndex) => (
                            <th key={column.columnKey} className={`sticky top-0 z-10 border border-gray-700 px-3 py-2 text-left ${scheduleRowTone(columnIndex)}`}>{column.label}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {occurrences.map((occurrence, rowIndex) => (
                          <tr key={occurrence.occurrenceId}>
                            <th className={`sticky left-0 z-10 border border-gray-700 px-3 py-2 text-left ${scheduleRowTone(rowIndex)}`}>{occurrence.name}</th>
                            {columns.map((column) => (
                              <ScheduleGridCell
                                key={scheduleGridCellKey(occurrence.occurrenceId, column.columnKey)}
                                {...buildCellProps(occurrence, column, scheduleRowTone(rowIndex))}
                              />
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
            </ScheduleAssignmentContext.Provider>

            {activeSlot && selectedOccurrence && selectedColumn ? (
              <div role="dialog" aria-label="Edit schedule assignment" className="flex flex-wrap items-center gap-2 rounded-md border border-gray-600 bg-gray-800 p-3 text-sm">
                <span className="mr-auto">{selectedOccurrence.name} · {selectedColumn.label}{activeMember ? ` · ${activeMember.firstName} ${activeMember.lastName}` : " · Unassigned"}</span>
                <Button variant="secondary" onClick={() => updateActiveAssignment("m-jordan")}>Assign Jordan Lee</Button>
                {activeMemberId ? <Button variant="tertiary" onClick={() => updateActiveAssignment(null)}>Remove assignment</Button> : null}
                <Button variant="tertiary" onClick={() => setActiveSlot(null)}>Close</Button>
              </div>
            ) : null}
          </section>
        </main>
      </CurrentMemberIdentityProvider>
    </MemoryRouter>
  );
};

createRoot(document.getElementById("root")!).render(<ScheduleStaffingFiltersFixture />);
