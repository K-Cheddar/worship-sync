import { CalendarDays, CheckCircle2, CircleAlert, Users } from "lucide-react";
import Button from "../../../components/Button/Button";
import type { ScheduleAssignmentFilter } from "./scheduleRequirements";

type ScheduleStaffingSummaryProps = {
  serviceCount: number;
  filled: number;
  required: number;
  unassigned: number;
  declined: number;
  awaitingResponse: number;
  accepted: number;
  staffingStarted: boolean;
  assignmentFilter: ScheduleAssignmentFilter;
  onAssignmentFilterChange: (filter: ScheduleAssignmentFilter) => void;
};

const SummaryFilterCount = ({
  count,
  label,
  filter,
  selectedFilter,
  onSelect,
}: {
  count: number;
  label: string;
  filter: ScheduleAssignmentFilter;
  selectedFilter: ScheduleAssignmentFilter;
  onSelect: (filter: ScheduleAssignmentFilter) => void;
}) => (
  <Button
    type="button"
    variant="textLink"
    disabled={count === 0}
    aria-pressed={selectedFilter === filter}
    aria-label={`Show ${count} ${label}`}
    title={`Filter by ${label}`}
    className="cursor-pointer rounded-sm text-xs text-gray-300 no-underline hover:text-white hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400 disabled:cursor-default disabled:no-underline disabled:opacity-100 disabled:hover:text-gray-300"
    onClick={() => onSelect(filter)}
  >
    {count} {label}
  </Button>
);

const ScheduleStaffingSummary = ({
  serviceCount,
  filled,
  required,
  unassigned,
  declined,
  awaitingResponse,
  accepted,
  staffingStarted,
  assignmentFilter,
  onAssignmentFilterChange,
}: ScheduleStaffingSummaryProps) => {
  if (serviceCount <= 0) return null;

  const hasStaffingRequirements = required > 0;
  const staffingIsComplete = staffingStarted && hasStaffingRequirements && filled === required;
  const positionsOpen = Math.max(required - filled, 0);
  const progress = staffingStarted && hasStaffingRequirements
    ? Math.round((filled / required) * 100)
    : null;

  return (
    <div
      role="status"
      aria-label="Schedule staffing summary"
      className="grid min-w-0 grid-cols-3 items-start gap-x-2 gap-y-2 sm:flex sm:flex-wrap sm:items-center sm:gap-x-5 sm:gap-y-2"
    >
      <div className="flex min-w-0 flex-col items-center gap-1 text-center sm:flex-row sm:gap-2 sm:text-left">
        <CalendarDays className="hidden size-4 shrink-0 text-cyan-300 sm:block" aria-hidden="true" />
        <div className="min-w-0">
          <div className="text-lg font-semibold leading-tight text-gray-100">{serviceCount}</div>
          <div className="text-xs leading-tight text-gray-400">
            {serviceCount === 1 ? "Service" : "Services"}
          </div>
        </div>
      </div>

      {hasStaffingRequirements ? (
        <>
          <div className="flex min-w-0 flex-col items-center gap-1 text-center sm:flex-row sm:gap-2 sm:text-left">
            <Users className={`size-4 shrink-0 ${staffingIsComplete ? "text-emerald-300" : "text-gray-400"}`} aria-hidden="true" />
            <div className="min-w-0">
              <div className={`text-lg font-semibold leading-tight tabular-nums ${staffingIsComplete ? "text-emerald-300" : "text-gray-100"}`}>
                {staffingStarted ? `${filled} / ${required}` : "—"}
              </div>
              <div className="text-xs leading-tight text-gray-400">
                {staffingStarted ? "Positions filled" : "Staffing not started"}
              </div>
            </div>
          </div>

          <div className="flex min-w-0 flex-col items-center gap-1 text-center sm:flex-row sm:gap-2 sm:text-left">
            {staffingStarted ? (positionsOpen > 0 ? (
              <CircleAlert data-testid="open-position-icon" className="size-4 shrink-0 text-amber-300" aria-hidden="true" />
            ) : (
              <CheckCircle2 data-testid="completed-staffing-icon" className="size-4 shrink-0 text-emerald-300" aria-hidden="true" />
            )) : null}
            <div className="min-w-0">
              {staffingStarted ? (
                <Button
                  type="button"
                  variant="textLink"
                  disabled={positionsOpen === 0}
                  aria-pressed={assignmentFilter === "open"}
                  aria-label={`Show ${positionsOpen} open ${positionsOpen === 1 ? "position" : "positions"}`}
                  title="Filter by open positions"
                  className={`cursor-pointer rounded-sm text-lg font-semibold leading-tight tabular-nums no-underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400 disabled:cursor-default disabled:no-underline disabled:opacity-100 ${positionsOpen > 0 ? "text-amber-300 hover:underline" : "text-emerald-300"}`}
                  onClick={() => onAssignmentFilterChange("open")}
                >
                  {positionsOpen}
                </Button>
              ) : (
                <div className="text-lg font-semibold leading-tight tabular-nums text-gray-100">—</div>
              )}
              <div className="text-xs leading-tight text-gray-400">
                {positionsOpen === 1 ? "Position open" : "Positions open"}
              </div>
            </div>
          </div>
        </>
      ) : (
        <p className="col-span-2 min-w-0 text-center text-xs text-gray-400 sm:col-span-1 sm:text-left">
          No positions required
        </p>
      )}

      {staffingStarted && hasStaffingRequirements ? (
        <>
          <div className="col-span-3 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-center text-xs text-gray-400 sm:basis-full sm:text-left">
            <SummaryFilterCount
              count={unassigned}
              label="unassigned"
              filter="unassigned"
              selectedFilter={assignmentFilter}
              onSelect={onAssignmentFilterChange}
            />
            <span aria-hidden="true">·</span>
            <SummaryFilterCount
              count={declined}
              label="declined"
              filter="declined"
              selectedFilter={assignmentFilter}
              onSelect={onAssignmentFilterChange}
            />
            <span aria-hidden="true">·</span>
            <SummaryFilterCount
              count={awaitingResponse}
              label="awaiting response"
              filter="awaiting-response"
              selectedFilter={assignmentFilter}
              onSelect={onAssignmentFilterChange}
            />
            <span aria-hidden="true">·</span>
            <SummaryFilterCount
              count={accepted}
              label="accepted"
              filter="accepted"
              selectedFilter={assignmentFilter}
              onSelect={onAssignmentFilterChange}
            />
          </div>

          {progress !== null ? (
            <div className="col-span-3 min-w-0 sm:col-span-1 sm:w-24">
              <div
                role="progressbar"
                aria-label="Staffing completion"
                aria-valuemin={0}
                aria-valuemax={required}
                aria-valuenow={filled}
                aria-valuetext={`${filled} of ${required} positions filled`}
                className="h-1.5 overflow-hidden rounded-full bg-gray-700"
              >
                <div
                  className={`h-full rounded-full transition-[width] ${staffingIsComplete ? "bg-emerald-400" : "bg-amber-400"}`}
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
};

export default ScheduleStaffingSummary;
