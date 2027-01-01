import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Copy,
  ExternalLink,
  MoreHorizontal,
  Printer,
  TriangleAlert,
} from "lucide-react";
import AppWorkspaceShell from "../components/AppPageShell/AppWorkspaceShell";
import AssignmentResponseRow from "../components/AssignmentResponseRow";
import AssignmentResponseRecovery from "../components/AssignmentResponseRecovery";
import ServiceOccurrenceCard, {
  getServiceOccurrenceCardDateParts,
  SERVICE_OCCURRENCE_GRID_CLASS_NAME,
} from "../components/ServiceOccurrenceCard/ServiceOccurrenceCard";
import { PAGE_APPEARANCES } from "./pageAppearances";
import Button from "../components/Button/Button";
import ButtonGroup from "../components/Button/ButtonGroup";
import ButtonGroupItem from "../components/Button/ButtonGroupItem";
import Icon from "../components/Icon/Icon";
import SearchInput from "../components/Input/SearchInput";
import SegmentedControl from "../components/SegmentedControl/SegmentedControl";
import Select from "../components/Select/Select";
import { GlobalInfoContext } from "../context/globalInfo";
import { useToast } from "../context/toastContext";
import { getApiErrorMessage, getApiErrorStatus } from "../utils/apiErrorToast";
import { useSyncOnReconnect } from "../hooks/useSyncOnReconnect";
import { getMyAssignmentIdentityKey } from "../utils/myAssignmentIdentity";
import {
  useMyAssignmentResponses,
  getMyAssignmentResponseOwnerKey,
  type AssignmentResponseAttempt,
  type AssignmentResponseVerification,
} from "../hooks/useMyAssignmentResponses";
import {
  acceptPendingMyAssignments,
  getMyTeamAssignments,
  updateMyBlockoutDates,
  respondToMyAssignment,
  type MyScheduleOccurrence,
  type MyScheduleServing,
} from "../api/auth";
import {
  buildMyScheduleExportModelForOccurrences,
} from "./buildMyScheduleExportModel";
import MyScheduleBlockouts, { type SavedDatesLoadState } from "./MyScheduleBlockouts";
import type { MyScheduleMember, MyScheduleOperations, PersonalScheduleAccess } from "./myScheduleOperations";
import { VolunteerAvailabilitySections } from "./VolunteerAvailabilitySections";
import {
  groupMyScheduleByMonth,
  groupMyScheduleByService,
  myScheduleOccurrenceDate,
  myScheduleServiceGroupKey,
} from "./myScheduleTimeline";
import MyScheduleServicePlanPanel from "./MyScheduleServicePlanPanel";
import VolunteerSelfServiceNavigation from "./VolunteerSelfServiceNavigation";
import VolunteerWorkspaceFrame from "./VolunteerWorkspaceFrame";
import { VolunteerNavigationGuardProvider, useVolunteerNavigationGuard } from "./VolunteerNavigationGuard";
import {
  findBlockoutRangeForDate,
  formatBlockoutDateRangeLabel,
} from "./Teams/teamsUtils";
import ScheduleExportTable from "./Teams/schedule/ScheduleExportTable";
import SchedulePdfExportButton from "./Teams/schedule/SchedulePdfExportButton";
import type { ScheduleExportLayout } from "./Teams/schedule/scheduleExportPdf";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../components/ui/DropdownMenu";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  lineTabsListShellClassName,
  lineTabsTriggerSmClassName,
} from "@/components/ui/tabs";
import Modal from "../components/Modal/Modal";
import { cn } from "@/utils/cnHelper";
import { calendarDateInTimeZone, isOccurrenceToday } from "../utils/teamScheduleOccurrences";
import RangeSelector from "./Teams/components/RangeSelector";
import { calendarMonthRange, formatResolvedDateRange, resolveRangePreset, shiftRange, useRangeSelection } from "./Teams/rangeSelection";
import { serverDate } from "../utils/serverTime";

type MyScheduleLoadResult =
  | {
    status: "applied";
    member: MyScheduleMember | null;
    occurrences: MyScheduleOccurrence[];
    assignmentVerification?: Awaited<ReturnType<MyScheduleOperations["load"]>>["assignmentVerification"];
  }
  | { status: "failed" | "stale" };

type LazyOccurrenceDetail = {
  rosterStatus: "idle" | "pending" | "ready" | "failed";
  roster?: MyScheduleOccurrence;
  planStatus: "idle" | "pending" | "ready" | "failed";
  plan?: MyScheduleOccurrence;
};

type MyScheduleRangeSearch = {
  key: string;
  status: "pending" | "ready" | "failed";
  occurrences: MyScheduleOccurrence[];
};

/**
 * A volunteer's own services: when they serve, in what capacity, who is on with
 * them, and what is planned.
 *
 * The only Teams surface someone with `teams: "none"` can reach. The endpoint is
 * self-scoped and resolves names, dates, and plan titles server-side, so this
 * page never needs permission to read the roster.
 *
 * Navigation mirrors Plans + the service plan editor: pick a date from a tile
 * list, then move between services with previous/next (and a jump select).
 * Schedule and service plan tabs reuse the public schedule table and public
 * service plan chrome.
 *
 * Volunteers can change their own time off and assignment responses through
 * self-scoped writes. Emailed assignment response links use the same endpoint.
 */

const ALL_TEAMS = "__all_teams__";
const ALL_SERVICES = "__all_services__";
const MY_SCHEDULE_ORGANIZE_OPTIONS = [
  { value: "byMonth" as const, label: "By month" },
  { value: "byService" as const, label: "By service" },
];

type DetailTab = "schedule" | "servicePlan";
type PdfExportScope = "service" | "fullSchedule";

type ScheduleTeam = {
  id: string;
  name: string;
  assignments: MyScheduleServing[];
  isMine: boolean;
};

const getScheduleTeams = (occurrence: MyScheduleOccurrence): ScheduleTeam[] => {
  const teams = new Map<string, ScheduleTeam>();
  occurrence.serving.forEach((person) => {
    const id = person.teamId || person.teamName || "team";
    const team = teams.get(id) || {
      id,
      name: person.teamName || "Team",
      assignments: [],
      isMine: false,
    };
    team.assignments.push(person);
    team.isMine ||= person.isMe;
    teams.set(id, team);
  });
  return [...teams.values()].sort((left, right) =>
    Number(right.isMine) - Number(left.isMine) || left.name.localeCompare(right.name),
  );
};

const TeamScheduleRoster = ({ occurrence }: { occurrence: MyScheduleOccurrence }) => {
  const teams = useMemo(() => getScheduleTeams(occurrence), [occurrence]);
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(teams.filter((team) => team.isMine).map((team) => team.id)),
  );
  const [teamFilter, setTeamFilter] = useState(ALL_TEAMS);
  const [query, setQuery] = useState("");
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visibleTeams = teams
    .filter((team) => teamFilter === ALL_TEAMS || team.id === teamFilter)
    .map((team) => {
      const teamMatches = normalizedQuery && team.name.toLocaleLowerCase().includes(normalizedQuery);
      const assignments = normalizedQuery && !teamMatches
        ? team.assignments.filter((person) =>
          `${person.positionName} ${person.name}`.toLocaleLowerCase().includes(normalizedQuery),
        )
        : team.assignments;
      return { ...team, assignments, matches: Boolean(teamMatches || assignments.length) };
    })
    .filter((team) => !normalizedQuery || team.matches);
  const showFilters = teams.length > 1;

  return (
    <section className="space-y-3" aria-label="Team schedule">
      {showFilters ? (
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_13rem]">
          <SearchInput
            label="Search team schedule"
            hideLabel
            placeholder="Search teams, positions, or people"
            value={query}
            onChange={setQuery}
            showSearchIconWhenEmpty
            inputClassName="min-h-9 max-md:min-h-11"
          />
          <Select
            label="Team"
            hideLabel
            value={teamFilter}
            options={[
              { value: ALL_TEAMS, label: "All teams" },
              ...teams.map((team) => ({ value: team.id, label: team.name })),
            ]}
            onChange={(value) => setTeamFilter(String(value))}
          />
        </div>
      ) : null}

      {visibleTeams.length ? (
        <div className="space-y-2">
          {visibleTeams.map((team) => {
            const isExpanded = Boolean(normalizedQuery && team.matches) || expanded.has(team.id);
            return (
              <section key={team.id} className="overflow-hidden rounded-lg border border-gray-700/80 bg-gray-900/45">
                <button
                  type="button"
                  className="flex min-h-10 w-full items-center gap-2 px-3 text-left hover:bg-gray-800/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-400 max-md:min-h-11"
                  aria-expanded={isExpanded}
                  onClick={() => setExpanded((previous) => {
                    const next = new Set(previous);
                    if (next.has(team.id)) next.delete(team.id);
                    else next.add(team.id);
                    return next;
                  })}
                >
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold text-gray-100">{team.name}</span>
                  <span className="shrink-0 text-xs text-gray-400">{team.assignments.length} {team.assignments.length === 1 ? "assignment" : "assignments"}</span>
                  <ChevronDown className={cn("size-4 shrink-0 text-gray-400 transition-transform", isExpanded && "rotate-180")} aria-hidden="true" />
                </button>
                {isExpanded ? (
                  <div className="border-t border-gray-700/70">
                    <div className="hidden grid-cols-[minmax(0,1fr)_minmax(8rem,0.8fr)] gap-3 bg-gray-950/30 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-gray-400 md:grid">
                      <span>Position</span><span>Assigned to</span>
                    </div>
                    <div className="divide-y divide-gray-700/60">
                      {team.assignments.map((person, index) => (
                        <div
                          key={`${person.columnKey}-${person.memberId || person.name}-${index}`}
                          className={cn(
                            "grid min-w-0 gap-0.5 px-3 py-2 md:grid-cols-[minmax(0,1fr)_minmax(8rem,0.8fr)] md:items-center md:gap-3 md:py-1.5",
                            person.isMe && "bg-cyan-950/35 ring-1 ring-inset ring-cyan-700/35",
                          )}
                        >
                          <span className="min-w-0 break-words text-[13px] leading-snug text-gray-200">{person.positionName || "Position"}</span>
                          <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-gray-400">
                            <span className="min-w-0 break-words">{person.name}</span>
                            {person.isMe ? <span className="rounded-full bg-cyan-900/80 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-cyan-100">You</span> : null}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>
      ) : (
        <p className="rounded-lg border border-gray-700/70 px-3 py-5 text-center text-sm text-gray-400">
          {normalizedQuery ? "No teams or assignments match your search." : "No team assignments are available for this service."}
        </p>
      )}
    </section>
  );
};

const plansForOccurrence = (occurrence: MyScheduleOccurrence) =>
  occurrence.plans?.length
    ? occurrence.plans
    : occurrence.plan
      ? [occurrence.plan]
      : [];

const SCHEDULE_LAYOUT_OPTIONS: {
  value: ScheduleExportLayout;
  label: string;
}[] = [
    { value: "byDate", label: "By date" },
    { value: "transpose", label: "By position" },
    { value: "grid", label: "Grid" },
  ];

const isValidCalendarDate = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

const formatWhen = (startsAt: string, date: string, timeZone: string): string => {
  const parsed = new Date(startsAt);
  if (Number.isFinite(parsed.getTime())) {
    return parsed.toLocaleString(undefined, {
      timeZone,
      weekday: "long",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    });
  }
  if (!isValidCalendarDate(date)) return "Date not set";
  const calendarDay = new Date(`${date}T12:00:00.000Z`).toLocaleDateString(undefined, {
    timeZone: "UTC",
    weekday: "long",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  return `${calendarDay} · Time not available`;
};

/** Keep legacy assignments with a valid calendar date visible even if their time is missing. */
const hasDatedOccurrence = (occurrence: MyScheduleOccurrence): boolean =>
  Number.isFinite(Date.parse(occurrence.startsAt)) || isValidCalendarDate(occurrence.date);

const occurrenceSortTime = (occurrence: MyScheduleOccurrence, timeZone: string): number => {
  const startsAt = Date.parse(occurrence.startsAt);
  if (Number.isFinite(startsAt)) return startsAt;
  const date = myScheduleOccurrenceDate(occurrence, timeZone);
  return isValidCalendarDate(date) ? Date.parse(`${date}T12:00:00.000Z`) : Number.MAX_SAFE_INTEGER;
};

const isOccurrencePast = (occurrence: MyScheduleOccurrence, now: number, today: string, timeZone: string): boolean => {
  const startsAt = Date.parse(occurrence.startsAt);
  if (Number.isFinite(startsAt)) return startsAt < now;
  const date = myScheduleOccurrenceDate(occurrence, timeZone);
  // A date-only assignment for today stays actionable because its time is unknown.
  return isValidCalendarDate(date) && date < today;
};

const occurrenceServiceLabel = (occurrence: MyScheduleOccurrence): string => {
  const name = String(occurrence.name || "").trim();
  if (name) return name;
  return "Service";
};

const MyScheduleLoadingSkeleton = () => (
  <section role="status" aria-label="Loading assignments" aria-busy="true" className="space-y-2">
    <p className="text-sm text-gray-400">Loading assignments…</p>
    <ul className={cn(SERVICE_OCCURRENCE_GRID_CLASS_NAME, "pt-1")}>
      {Array.from({ length: 2 }, (_, index) => (
        <li key={index} data-testid="my-schedule-loading-card" aria-hidden="true" className="h-24 animate-pulse rounded-lg border border-gray-700 bg-gray-800/60" />
      ))}
    </ul>
  </section>
);

const myRoleLabel = (occurrence: MyScheduleOccurrence): string => {
  const myRoles = occurrence.serving.filter((person) => person.isMe);
  if (myRoles.length === 0) return "";
  return myRoles
    .map((role) =>
      [role.positionName, role.teamName].filter(Boolean).join(" · "),
    )
    .join("  |  ");
};

const ShareViewActions = ({
  label,
  url,
  onCopy,
  onView,
}: {
  label: string;
  url: string;
  onCopy: (url: string, label: string) => void;
  onView: (url: string) => void;
}) => (
  <div className="space-y-1.5">
    <p className="text-xs font-medium text-gray-300">{label}</p>
    <ButtonGroup className="w-full border-gray-500" display="flex">
      <ButtonGroupItem
        type="button"
        variant="primary"
        iconSize="sm"
        svg={Copy}
        color="#22d3ee"
        className="max-md:min-h-0"
        aria-label={`Copy ${label.toLowerCase()} link`}
        onClick={() => onCopy(url, label)}
      >
        Copy
      </ButtonGroupItem>
      <ButtonGroupItem
        type="button"
        variant="primary"
        iconSize="sm"
        svg={ExternalLink}
        color="#22d3ee"
        className="max-md:min-h-0"
        aria-label={`View ${label.toLowerCase()}`}
        onClick={() => onView(url)}
      >
        View
      </ButtonGroupItem>
    </ButtonGroup>
  </div>
);

type OccurrenceTileProps = {
  occurrence: MyScheduleOccurrence;
  timeZone: string;
  isNextUpcoming: boolean;
  isPast: boolean;
  /** True when this date falls inside one of the member's own blockouts. */
  isBlockedOut: boolean;
  onOpen: () => void;
  responseAttempts: Map<string, AssignmentResponseAttempt>;
  acceptingPending: boolean;
  onRespond: (occurrenceId: string, slot: MyScheduleServing, response: "accepted" | "declined", occurrence?: { date?: string; name?: string }) => Promise<boolean>;
  onRetryResponse: (occurrenceId: string, slot: MyScheduleServing) => Promise<boolean>;
};

const OccurrenceTile = ({
  occurrence,
  timeZone,
  isNextUpcoming,
  isPast,
  isBlockedOut,
  onOpen,
  responseAttempts,
  acceptingPending,
  onRespond,
  onRetryResponse,
}: OccurrenceTileProps) => {
  const serviceName = occurrenceServiceLabel(occurrence);
  const myAssignments = occurrence.serving.filter((person) => person.isMe);
  const hasPlan = occurrence.hasPlan ?? plansForOccurrence(occurrence).length > 0;
  const calendarDate = myScheduleOccurrenceDate(occurrence, timeZone);
  const tile = getServiceOccurrenceCardDateParts({
    calendarDate,
    startsAt: occurrence.startsAt,
    timeZone,
  });
  const openLabel = `Open ${serviceName} on ${tile.label}`;
  const isToday = !isNextUpcoming && isOccurrenceToday(occurrence, timeZone);
  let markerAriaSuffix = "";
  if (isNextUpcoming) markerAriaSuffix = ", up next";
  else if (isToday) markerAriaSuffix = ", today";
  if (hasPlan) markerAriaSuffix = `${markerAriaSuffix}, service plan available`;
  const ariaLabel = `${openLabel}${markerAriaSuffix}${isBlockedOut ? ", blocked out" : ""}`;
  const statusMarker = hasPlan
    ? <Icon svg={ClipboardList} size="xs" className="text-gray-400" />
    : null;

  return (
    <ServiceOccurrenceCard
      calendarDate={calendarDate}
      startsAt={occurrence.startsAt}
      timeZone={timeZone}
      serviceName={serviceName}
      ariaLabel={ariaLabel}
      isNextUpcoming={isNextUpcoming}
      isToday={isToday}
      isPast={isPast}
      statusMarker={statusMarker}
      onOpen={onOpen}
    >
      {myAssignments.length > 0 || isBlockedOut ? (
        <div className="space-y-2">
          {myAssignments.map((slot) => {
            const key = getMyAssignmentIdentityKey(occurrence.occurrenceId, slot);
            const responseAttempt = responseAttempts.get(key);
            return (
              <AssignmentResponseRow
                key={key}
                slot={slot}
                disabled={acceptingPending || responseAttempt?.status === "saving" || responseAttempt?.status === "checking"}
                stacked
                isPast={isPast}
                responseAttempt={responseAttempt}
                onRespond={(selectedSlot, response) => onRespond(occurrence.occurrenceId, selectedSlot, response, { date: occurrence.date, name: serviceName })}
                onRetryResponse={() => onRetryResponse(occurrence.occurrenceId, slot)}
              />
            );
          })}
          {isBlockedOut ? (
            <div className="flex items-center gap-1 text-[11px] font-medium text-amber-300">
              <Icon svg={TriangleAlert} size="xs" className="shrink-0" />
              <span>Blocked out</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </ServiceOccurrenceCard>
  );
};

type OccurrenceDetailProps = {
  occurrence: MyScheduleOccurrence;
  scheduleLoadStatus: SavedDatesLoadState["status"];
  rosterLoadStatus: LazyOccurrenceDetail["rosterStatus"];
  timeZone: string;
  scheduleOccurrences: MyScheduleOccurrence[];
  jumpOptions: { value: string; label: string }[];
  onJump: (occurrenceId: string) => void;
  onPrevious?: () => void;
  onNext?: () => void;
  onBack: () => void;
  onPlanTabOpen: () => void;
  onRetryRoster: () => void;
  onRetryPlan: () => void;
  onLoadFullSchedule: () => Promise<boolean>;
  fullScheduleLoadStatus: "idle" | "pending" | "ready" | "failed";
  onCopyLink: (url: string, label: string) => void;
  onViewLink: (url: string) => void;
  churchName?: string;
  /** Label of the member's own blockout covering this date, when there is one. */
  blockoutLabel?: string;
  /** Omitted for past services — there is nothing left to answer. */
  onRespond?: (
    slot: MyScheduleServing,
    response: "accepted" | "declined",
    occurrence?: { date?: string; name?: string },
  ) => Promise<boolean>;
  onRetryResponse?: (slot: MyScheduleServing) => Promise<boolean>;
  responseAttempts?: Map<string, AssignmentResponseAttempt>;
  acceptingPending?: boolean;
};

const OccurrenceDetail = ({
  occurrence,
  scheduleLoadStatus,
  rosterLoadStatus,
  timeZone,
  scheduleOccurrences,
  jumpOptions,
  onJump,
  onPrevious,
  onNext,
  onBack,
  onPlanTabOpen,
  onRetryRoster,
  onRetryPlan,
  onLoadFullSchedule,
  fullScheduleLoadStatus,
  onCopyLink,
  onViewLink,
  churchName = "",
  blockoutLabel = "",
  onRespond,
  onRetryResponse,
  responseAttempts = new Map<string, AssignmentResponseAttempt>(),
  acceptingPending = false,
}: OccurrenceDetailProps) => {
  const [tab, setTab] = useState<DetailTab>("schedule");
  const [scheduleLayout, setScheduleLayout] =
    useState<ScheduleExportLayout>("byDate");
  const [fullScheduleOccurrenceId, setFullScheduleOccurrenceId] =
    useState<string | null>(null);
  const [jumpDialogOpen, setJumpDialogOpen] = useState(false);
  const [jumpTarget, setJumpTarget] = useState(occurrence.occurrenceId);
  const [pdfPreviewOpen, setPdfPreviewOpen] = useState(false);
  const [pdfExportScope, setPdfExportScope] = useState<PdfExportScope>("service");
  const [planSelection, setPlanSelection] = useState<{
    occurrenceId: string;
    planId: string;
  } | null>(null);
  useEffect(() => {
    if (fullScheduleLoadStatus !== "ready") setFullScheduleOccurrenceId(null);
  }, [fullScheduleLoadStatus]);
  const serviceName = occurrenceServiceLabel(occurrence);
  const myAssignments = occurrence.serving.filter((person) => person.isMe);
  const plans = plansForOccurrence(occurrence);
  const selectedPlanId = planSelection?.occurrenceId === occurrence.occurrenceId
    ? planSelection.planId
    : "";
  const plan = plans.find((candidate) => candidate.planId === selectedPlanId) || plans[0] || null;
  const teamUrl = plan?.publicUrls?.team;
  const generalUrl = plan?.publicUrls?.general || teamUrl;
  const canShare = Boolean(plan?.published && teamUrl);
  const showingFullSchedule = fullScheduleOccurrenceId === occurrence.occurrenceId && fullScheduleLoadStatus === "ready";
  const selectedServiceScheduleModel = useMemo(
    () => ({
      ...buildMyScheduleExportModelForOccurrences([occurrence], timeZone),
      scheduleName: serviceName,
    }),
    [occurrence, serviceName, timeZone],
  );
  const fullScheduleModel = useMemo(
    () => buildMyScheduleExportModelForOccurrences(scheduleOccurrences, timeZone),
    [scheduleOccurrences, timeZone],
  );
  const pdfModel = pdfExportScope === "fullSchedule"
    ? fullScheduleModel
    : selectedServiceScheduleModel;
  const planNameCounts = new Map<string, number>();
  plans.forEach((candidate) => {
    const name = candidate.name.trim() || "Service plan";
    planNameCounts.set(name, (planNameCounts.get(name) || 0) + 1);
  });
  const planOptions = plans.map((candidate, index) => {
    const name = candidate.name.trim() || `Service plan ${index + 1}`;
    return {
      value: candidate.planId,
      label: (planNameCounts.get(name) || 0) > 1 ? `${name} (${index + 1})` : name,
    };
  });

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col">
    <Tabs
      value={tab}
      onValueChange={(next) => {
        setTab(next as DetailTab);
        if (next === "servicePlan") onPlanTabOpen();
      }}
      className="flex min-h-0 w-full flex-1 flex-col gap-0"
    >
      <header className="mb-3 space-y-2 border-b border-gray-800 pb-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <Button
            type="button"
            variant="tertiary"
            svg={ArrowLeft}
            iconSize="sm"
            aria-label="Back to My Schedule"
            onClick={onBack}
          >
            <span className="sm:hidden">Back</span>
            <span className="hidden sm:inline">Back to My Schedule</span>
          </Button>
          <div className="ml-auto flex shrink-0 items-center gap-1" role="group" aria-label="Service navigation">
            <Button
              type="button"
              variant="secondary"
              svg={ChevronLeft}
              iconSize="sm"
              aria-label="Previous service"
              disabled={!onPrevious}
              onClick={() => {
                setFullScheduleOccurrenceId(null);
                onPrevious?.();
              }}
            />
            <Button
              type="button"
              variant="secondary"
              svg={ChevronRight}
              iconSize="sm"
              aria-label="Next service"
              disabled={!onNext}
              onClick={() => {
                setFullScheduleOccurrenceId(null);
                onNext?.();
              }}
            />
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="secondary"
                svg={MoreHorizontal}
                iconSize="sm"
                aria-label="More actions"
                title="More actions"
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-52">
              <DropdownMenuItem onSelect={() => {
                setPdfExportScope(showingFullSchedule ? "fullSchedule" : "service");
                setPdfPreviewOpen(true);
              }}>
                <Printer aria-hidden="true" />
                {showingFullSchedule ? "Save full schedule as PDF" : "Save this service as PDF"}
              </DropdownMenuItem>
              {jumpOptions.length > 1 ? (
                <DropdownMenuItem onSelect={() => {
                  setJumpTarget(occurrence.occurrenceId);
                  setJumpDialogOpen(true);
                }}>
                  <CalendarDays aria-hidden="true" />
                  Jump to service
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                onSelect={() => {
                  if (showingFullSchedule) {
                    setFullScheduleOccurrenceId(null);
                    return;
                  }
                  void onLoadFullSchedule().then((loaded) => {
                    if (loaded) setFullScheduleOccurrenceId(occurrence.occurrenceId);
                  });
                }}
              >
                {showingFullSchedule ? "Return to this service roster" : fullScheduleLoadStatus === "pending" ? "Loading full schedule…" : "View full schedule"}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <div className="flex min-w-0 items-start gap-3">
          <div className="mt-0.5 hidden size-9 shrink-0 items-center justify-center rounded-lg bg-cyan-900/45 text-cyan-300 sm:flex" aria-hidden="true">
            <CalendarDays className="size-4" />
          </div>
          <div className="min-w-0">
            <h2 className="break-words text-base font-semibold leading-snug text-gray-50 sm:text-lg">
              {serviceName}
            </h2>
            <p className="mt-0.5 text-xs text-gray-400">{formatWhen(occurrence.startsAt, occurrence.date, timeZone)}</p>
            {blockoutLabel ? (
              <p className="mt-1 flex items-start gap-1.5 text-sm text-amber-300">
                <Icon svg={TriangleAlert} size="sm" className="mt-0.5 shrink-0" />
                <span>You are scheduled here but marked yourself away {blockoutLabel}. Your team lead sees this on the schedule.</span>
              </p>
            ) : null}
          </div>
        </div>
      </header>

      {fullScheduleLoadStatus === "pending" ? (
        <p className="pb-2 text-sm text-gray-300" role="status">Loading the full schedule for this date range…</p>
      ) : null}

      <div className="grid min-w-0 flex-1 gap-3 md:grid-cols-[minmax(15rem,0.72fr)_minmax(0,1.8fr)] lg:gap-4">
        <aside className="min-w-0 space-y-3">
          <section className="rounded-xl border border-gray-700/80 bg-gray-900/55 p-1.5 sm:p-4">
            <h3 className="mb-3 text-sm font-semibold text-gray-100">Your assignment</h3>
            {myAssignments.length ? (
              <div className="space-y-2">
                {myAssignments.map((slot) => {
                  const key = getMyAssignmentIdentityKey(occurrence.occurrenceId, slot);
                  const responseAttempt = responseAttempts.get(key);
                  return (
                    <AssignmentResponseRow
                      key={key}
                      slot={slot}
                      disabled={acceptingPending || responseAttempt?.status === "saving" || responseAttempt?.status === "checking"}
                      stacked
                      isPast={!onRespond}
                      responseAttempt={responseAttempt}
                      onRespond={onRespond}
                      onRetryResponse={onRetryResponse ? () => onRetryResponse(slot) : undefined}
                    />
                  );
                })}
              </div>
            ) : (
              <p className="text-sm text-gray-300">{myRoleLabel(occurrence) || "Your assignment details are unavailable."}</p>
            )}
          </section>
        </aside>

        <section className="min-w-0" aria-label="Service information">
          <TabsList
            variant="line"
            className={cn(lineTabsListShellClassName, "min-h-[32px] max-md:min-h-[44px] md:w-fit md:flex-none")}
          >
            <TabsTrigger value="schedule" className={lineTabsTriggerSmClassName}>Team schedule</TabsTrigger>
            <TabsTrigger value="servicePlan" className={lineTabsTriggerSmClassName}>Service plan</TabsTrigger>
          </TabsList>

      <TabsContent value="schedule" className="min-w-0 space-y-4 pt-3 pb-4">
        {showingFullSchedule ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-gray-100">Full schedule</h3>
              <p className="text-xs text-gray-400">
                {scheduleOccurrences.length} scheduled service{scheduleOccurrences.length === 1 ? "" : "s"}
              </p>
            </div>
            <Button
              type="button"
              variant="textLink"
              className="min-h-[32px] max-md:min-h-[44px] text-xs text-gray-300"
              onClick={() => setFullScheduleOccurrenceId(null)}
            >
              Return to this service
            </Button>
          </div>
        ) : null}
        {fullScheduleOccurrenceId === occurrence.occurrenceId && fullScheduleLoadStatus === "failed" ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-amber-200">
            <p>Could not load the full schedule for this date range.</p>
            <Button type="button" variant="secondary" onClick={() => void onLoadFullSchedule().then((loaded) => {
              if (loaded) setFullScheduleOccurrenceId(occurrence.occurrenceId);
            })}>Retry full schedule</Button>
          </div>
        ) : null}
        {showingFullSchedule ? (
          <SegmentedControl
            ariaLabel="Schedule layout"
            variant="compact"
            value={scheduleLayout}
            onChange={setScheduleLayout}
            options={SCHEDULE_LAYOUT_OPTIONS}
            fullWidth
          />
        ) : null}
        {showingFullSchedule ? (
          <ScheduleExportTable model={fullScheduleModel} theme="board-attendee" layout={scheduleLayout} />
        ) : rosterLoadStatus === "pending" ? (
          <div className="py-5 text-sm text-gray-300" role="status">Loading this service&apos;s team roster…</div>
        ) : rosterLoadStatus === "failed" ? (
          <div className="flex flex-wrap items-center gap-3 text-sm text-amber-200" role="alert">
            <p>Could not load this service&apos;s team roster.</p>
            <Button type="button" variant="secondary" onClick={onRetryRoster}>Retry roster</Button>
          </div>
        ) : (
          <TeamScheduleRoster key={occurrence.occurrenceId} occurrence={occurrence} />
        )}
      </TabsContent>

      <TabsContent value="servicePlan" className="min-w-0 flex-1 space-y-4 pt-3 pb-4">
        {plans.length > 1 ? (
          <Select
            label="Service plan"
            className="w-full sm:max-w-sm"
            value={plan?.planId || ""}
            options={planOptions}
            onChange={(value) => setPlanSelection({
              occurrenceId: occurrence.occurrenceId,
              planId: value,
            })}
          />
        ) : null}
        {canShare && teamUrl ? (
          <section className="rounded-lg border border-gray-700/80 bg-gray-900/50 p-3">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-400">
              Public service plan
            </p>
            <div className="flex flex-col gap-3 sm:flex-row sm:gap-4">
              <div className="min-w-0 flex-1">
                <ShareViewActions
                  label="Detailed view"
                  url={teamUrl}
                  onCopy={onCopyLink}
                  onView={onViewLink}
                />
              </div>
              {generalUrl ? (
                <div className="min-w-0 flex-1">
                  <ShareViewActions
                    label="Simple view"
                    url={generalUrl}
                    onCopy={onCopyLink}
                    onView={onViewLink}
                  />
                </div>
              ) : null}
            </div>
          </section>
        ) : null}
        <MyScheduleServicePlanPanel
          key={JSON.stringify([occurrence.occurrenceId, plan?.planId, teamUrl])}
          scheduleLoadStatus={scheduleLoadStatus}
          occurrence={occurrence}
          plan={plan}
          churchName={churchName}
          timeZone={timeZone}
          onRetry={onRetryPlan}
        />
      </TabsContent>
        </section>
      </div>
    </Tabs>

      <Modal
        isOpen={jumpDialogOpen}
        onClose={() => setJumpDialogOpen(false)}
        title="Jump to service"
        description="Choose a scheduled service to open."
        size="sm"
        contentPadding="p-4"
      >
        <div className="space-y-4">
          <Select
            label="Service"
            className="w-full"
            contentClassName="max-md:w-[var(--radix-select-trigger-width)] max-md:max-w-[calc(100vw-1rem)]"
            value={jumpTarget}
            options={jumpOptions}
            onChange={(value) => setJumpTarget(String(value))}
          />
          <div className="flex justify-end gap-2">
            <Button variant="tertiary" onClick={() => setJumpDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={!jumpTarget || jumpTarget === occurrence.occurrenceId}
              onClick={() => {
                setFullScheduleOccurrenceId(null);
                onJump(jumpTarget);
                setJumpDialogOpen(false);
              }}
            >
              Go to service
            </Button>
          </div>
        </div>
      </Modal>

      <SchedulePdfExportButton
        model={pdfModel}
        layout={scheduleLayout}
        hideTrigger
        open={pdfPreviewOpen}
        onOpenChange={setPdfPreviewOpen}
      />
    </div>
  );
};

const preferNewerMemberSnapshot = (
  current: MyScheduleMember | null,
  incoming: MyScheduleMember | null,
) => {
  if (!incoming) return current;
  if (!current) return incoming;
  const currentRevision = Date.parse(current.updatedAt || "");
  const incomingRevision = Date.parse(incoming.updatedAt || "");
  if (Number.isFinite(currentRevision) && Number.isFinite(incomingRevision)) {
    return incomingRevision > currentRevision ? incoming : current;
  }
  if (current.updatedAt && !incoming.updatedAt) return current;
  return incoming;
};
const MyScheduleView = ({
  access,
  openTimeOff,
  focusAvailability,
  availabilityRecipientId,
}: {
  access?: PersonalScheduleAccess;
  openTimeOff: boolean;
  focusAvailability: boolean;
  availabilityRecipientId?: string;
}) => {
  const location = useLocation();
  const navigate = useNavigate();
  const context = useContext(GlobalInfoContext);
  const { showToast } = useToast();
  const { setDirtySource, setSavingSource } = useVolunteerNavigationGuard();
  const churchId = access?.churchId || context?.churchId || "";
  const operations = useMemo<MyScheduleOperations>(() => access?.operations || ({
    load: (range, occurrenceId, options) => getMyTeamAssignments(churchId, {
      ...(range ? { start: range.start, end: range.end } : {}),
      ...(occurrenceId ? { occurrenceId } : {}),
      ...(options?.scheduleId ? { scheduleId: options.scheduleId } : {}),
      ...(options?.verificationCellKey ? { verificationCellKey: options.verificationCellKey } : {}),
      ...(options?.summary ? { summary: true } : {}),
      ...(options?.includePlanAvailability ? { includePlanAvailability: true } : {}),
      ...(options?.upcoming ? { upcoming: true } : {}),
      ...(options?.detail ? { detail: options.detail } : {}),
      ...(options?.search ? { search: options.search } : {}),
    }),
    respond: (body) => respondToMyAssignment(churchId, body),
    saveBlockouts: (ranges, stamp) => updateMyBlockoutDates(churchId, ranges, stamp),
    acceptUnanswered: (cursor, range) => acceptPendingMyAssignments(churchId, cursor, range),
  }), [access, churchId]);
  /** Changes the unlinked message: an admin can fix this themselves. */
  const isChurchAdmin = !access && context?.role === "admin";
  const [personalChurchName, setPersonalChurchName] = useState("");
  const churchName = access?.churchName || personalChurchName || context?.churchName || "";
  const [occurrences, setOccurrences] = useState<MyScheduleOccurrence[]>([]);
  const occurrencesRef = useRef(occurrences);
  occurrencesRef.current = occurrences;
  const [loadedListOwnerKey, setLoadedListOwnerKey] = useState("");
  const [listRevision, setListRevision] = useState(0);
  const [serviceTimeZone, setServiceTimeZone] = useState("UTC");
  const [rangeReferenceTime, setRangeReferenceTime] = useState(() => serverDate());
  const [upcomingRangeOverride, setUpcomingRangeOverride] = useState<{ start: string; end: string } | null>(null);
  const [upcomingFallback, setUpcomingFallback] = useState<{ key: string; status: "idle" | "pending" | "failed" | "empty" }>({ key: "", status: "idle" });
  const [upcomingFallbackRetry, setUpcomingFallbackRetry] = useState(0);
  const {
    preset: rangePreset,
    range: selectedRange,
    selectPreset: selectRangePreset,
    selectCustomRange: selectCustomDateRange,
    setSelection: setRangeSelection,
  } = useRangeSelection({
    now: rangeReferenceTime,
    resolveUpcomingRange: (referenceTime) => upcomingRangeOverride || calendarMonthRange(
      new Date(`${calendarDateInTimeZone(referenceTime, serviceTimeZone)}T12:00:00`),
    ),
    resolvePresetRange: (preset, referenceTime) => resolveRangePreset(
      preset,
      new Date(`${calendarDateInTimeZone(referenceTime, serviceTimeZone)}T12:00:00`),
    ),
  });
  const rangePresetRef = useRef(rangePreset);
  rangePresetRef.current = rangePreset;
  const serviceTimeZoneRef = useRef(serviceTimeZone);
  serviceTimeZoneRef.current = serviceTimeZone;
  const previousServiceTimeZoneRef = useRef(serviceTimeZone);
  const churchMonthRef = useRef(calendarDateInTimeZone(rangeReferenceTime, serviceTimeZone).slice(0, 7));
  const requestRange = useMemo(
    () => ({ start: selectedRange.start, end: selectedRange.end }),
    [selectedRange.start, selectedRange.end],
  );
  const initialUpcomingRange = useMemo(() => {
    const churchToday = calendarDateInTimeZone(rangeReferenceTime, serviceTimeZone);
    return calendarMonthRange(new Date(`${churchToday}T12:00:00`));
  }, [rangeReferenceTime, serviceTimeZone]);
  const principalKey = getMyAssignmentResponseOwnerKey(churchId, access?.memberId || context?.userId || "");
  const listOwnerKey = `${principalKey}:${requestRange.start}:${requestRange.end}`;
  const upcomingFallbackKey = JSON.stringify([principalKey, initialUpcomingRange.start, initialUpcomingRange.end]);
  const [hasMemberRecord, setHasMemberRecord] = useState(true);
  /** One authoritative roster snapshot feeds both self-service editors. */
  const [memberSnapshot, setMemberSnapshot] = useState<MyScheduleMember | null>(null);
  const memberPreferences = useMemo(() => memberSnapshot?.servingFrequency && memberSnapshot.recurringAvailability
    ? {
        servingFrequency: memberSnapshot.servingFrequency,
        recurringAvailability: memberSnapshot.recurringAvailability,
        updatedAt: memberUpdatedAt,
      }
    : null, [memberSnapshot, memberUpdatedAt]);
  const [hasAuthoritativeMemberSnapshot, setHasAuthoritativeMemberSnapshot] = useState(false);
  const [blockoutDates, setBlockoutDates] = useState<TeamBlockoutDateRange[]>(
    [],
  );
  /** Precondition for the blockout write; see `updateMyBlockoutDates`. */
  const [memberUpdatedAt, setMemberUpdatedAt] = useState("");
  const [savedDatesLoad, setSavedDatesLoad] = useState<SavedDatesLoadState>({ status: "pending" });
  const [showPast, setShowPast] = useState(false);
  const [organizeMode, setOrganizeMode] = useState<"byMonth" | "byService">("byMonth");
  const [organizeOpen, setOrganizeOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [rangeSearch, setRangeSearch] = useState<MyScheduleRangeSearch | null>(null);
  const [searchRetryVersion, setSearchRetryVersion] = useState(0);
  const [teamFilter, setTeamFilter] = useState(ALL_TEAMS);
  const [serviceFilter, setServiceFilter] = useState(ALL_SERVICES);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [deepLinkedOccurrence, setDeepLinkedOccurrence] = useState<MyScheduleOccurrence | null>(null);
  const deepLinkedOccurrenceRef = useRef(deepLinkedOccurrence);
  deepLinkedOccurrenceRef.current = deepLinkedOccurrence;
  const [deepLinkedNeedsRefresh, setDeepLinkedNeedsRefresh] = useState(false);
  const [deepLinkedRefreshStatus, setDeepLinkedRefreshStatus] = useState<"pending" | "failed" | "unavailable" | null>(null);
  const [deepLinkedRefreshAttempt, setDeepLinkedRefreshAttempt] = useState(0);
  const [deepLinkState, setDeepLinkState] = useState<{ key: string; status: "pending" | "failed" | "unavailable"; attempt: number } | null>(null);
  const [deepLinkRetry, setDeepLinkRetry] = useState(0);
  const [lazyDetails, setLazyDetails] = useState<Record<string, LazyOccurrenceDetail>>({});
  const [selectedPlanRefresh, setSelectedPlanRefresh] = useState<{ occurrenceId: string; ownerKey: string } | null>(null);
  const [fullScheduleOccurrences, setFullScheduleOccurrences] = useState<MyScheduleOccurrence[] | null>(null);
  const [fullScheduleLoadStatus, setFullScheduleLoadStatus] = useState<"idle" | "pending" | "ready" | "failed">("idle");
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );

  const [scheduleError, setScheduleError] = useState("");

  const mountedRef = useRef(true);
  const didLoadScheduleRef = useRef(false);
  /** Prevents older member reads from replacing a later confirmed/observed snapshot. */
  const memberSnapshotSequenceRef = useRef(0);
  const locationStateRef = useRef(location.state);
  locationStateRef.current = location.state;
  /** List reads are owned by the current principal and range. */
  const listRequestRef = useRef(0);
  /** Member date reads have their own revision so saving time off never strands a list request. */
  const memberRequestRef = useRef(0);
  const listOwnerKeyRef = useRef(listOwnerKey);
  listOwnerKeyRef.current = listOwnerKey;
  const principalKeyRef = useRef(principalKey);
  principalKeyRef.current = principalKey;
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const lazyDetailsRef = useRef(lazyDetails);
  lazyDetailsRef.current = lazyDetails;
  const pendingListOwnerRef = useRef<string | null>(null);
  /** Scope async UI work to the church active when it started. */
  const churchIdRef = useRef(churchId);
  churchIdRef.current = churchId;
  /** Bulk acceptance outlives ordinary assignment refreshes. */
  const acceptPendingOperationRef = useRef<{ churchId: string; listOwnerKey: string } | null>(null);
  /** Set by the Time off editor; a refresh must never discard an open edit. */
  const timeOffDirtyRef = useRef(false);
  const detailRequestTokensRef = useRef(new Map<string, number>());
  const fullRosterRequestRef = useRef(0);
  const upcomingFallbackStateRef = useRef<{ key: string; status: "idle" | "pending" | "failed" | "empty" }>({ key: "", status: "idle" });
  const upcomingFallbackRequestRef = useRef(0);
  const activeSearchRequestRef = useRef(0);
  const exactRequestTokensRef = useRef(new Map<string, number>());
  const latestListLoadRef = useRef<((options: { showLoading: boolean; reportFailure?: boolean }) => Promise<MyScheduleLoadResult>) | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      acceptPendingOperationRef.current = null;
    };
  }, []);

  const load = useCallback(
    ({
      showLoading,
      reportFailure = true,
      occurrenceId,
      scheduleId,
      verificationCellKey,
      detail,
      preserveDirtyTimeOff = false,
    }: {
      showLoading: boolean;
      reportFailure?: boolean;
      occurrenceId?: string;
      scheduleId?: string;
      verificationCellKey?: string;
      detail?: "roster" | "plan";
      preserveDirtyTimeOff?: boolean;
    }): Promise<MyScheduleLoadResult> => {
      if (!churchId) return Promise.resolve({ status: "failed" });
      if (occurrenceId) {
        const exactKey = `${principalKey}:${scheduleId || ""}:${occurrenceId}:${verificationCellKey || ""}`;
        const request = (exactRequestTokensRef.current.get(exactKey) || 0) + 1;
        exactRequestTokensRef.current.set(exactKey, request);
        return operations.load(undefined, occurrenceId, {
          ...(scheduleId ? { scheduleId } : {}),
          ...(verificationCellKey ? { verificationCellKey } : {}),
          ...(detail ? { detail } : {}),
        }).then<MyScheduleLoadResult>((result) => {
          if (!mountedRef.current || principalKeyRef.current !== principalKey ||
              exactRequestTokensRef.current.get(exactKey) !== request) return { status: "stale" };
          if (!result.success) return { status: "failed" };
          return {
            status: "applied",
            member: result.member,
            occurrences: result.occurrences || [],
            assignmentVerification: result.assignmentVerification,
          };
        }).catch<MyScheduleLoadResult>(() => ({ status: "failed" }));
      }
      const request = ++listRequestRef.current;
      const memberRequest = ++memberRequestRef.current;
      const memberSnapshotSequence = memberSnapshotSequenceRef.current;
      const owner = listOwnerKey;
      pendingListOwnerRef.current = owner;
      setSavedDatesLoad({ status: "pending" });
      if (showLoading) setStatus("loading");
      const applyFailure = (scheduleFailure: unknown) => {
        const failureStatus = getApiErrorStatus(scheduleFailure);
        const accessMessage = failureStatus === 401 || failureStatus === 403
          ? getApiErrorMessage(scheduleFailure, "Your access is no longer available. Ask an admin for help.")
          : undefined;
        const personalAccessMessage = access && accessMessage
          ? "Could not confirm personal access. Open your personal link again, or ask your church administrator for help."
          : accessMessage;
        if (memberRequestRef.current === memberRequest) setSavedDatesLoad({ status: "failed", accessMessage });
        if (reportFailure) {
          setScheduleError(personalAccessMessage || (showLoading
            ? "Could not load your schedule. Try again."
            : "Could not refresh your schedule. Try again."));
        }
        if (showLoading) setStatus("error");
      };

      return operations.load(
        requestRange,
        undefined,
        { summary: true, includePlanAvailability: true },
      ).then<MyScheduleLoadResult>((result) => {
        if (!mountedRef.current || churchIdRef.current !== churchId ||
            listOwnerKeyRef.current !== owner || listRequestRef.current !== request) return { status: "stale" };
        pendingListOwnerRef.current = null;
        if (!result.success || (!showLoading && !result.member)) {
          applyFailure(new Error("Could not refresh saved dates. Your draft is kept. Try again."));
          return { status: "failed" };
        }

        const member = result.member;
        setScheduleError("");
        if (memberRequestRef.current === memberRequest) {
          setSavedDatesLoad({ status: "ready" });
          setHasAuthoritativeMemberSnapshot(true);
          if (access) setPersonalChurchName(result.churchName || "");
          if (!preserveDirtyTimeOff || !timeOffDirtyRef.current) {
            setHasMemberRecord(Boolean(result.member));
            setBlockoutDates(result.member?.blockoutDates || []);
            setMemberUpdatedAt(result.member?.updatedAt || "");
          }
        }
        const loadedOccurrences = result.occurrences || [];
        const selectedOccurrenceId = selectedIdRef.current;
        const cachedDeepLink = deepLinkedOccurrenceRef.current;
        const preserveDeepLinkSelection = Boolean(selectedOccurrenceId && cachedDeepLink?.occurrenceId === selectedOccurrenceId &&
          !loadedOccurrences.some((item) => item.occurrenceId === selectedOccurrenceId));
        const selectedDetails = selectedOccurrenceId ? lazyDetailsRef.current[selectedOccurrenceId] : undefined;
        if (selectedOccurrenceId && selectedDetails && selectedDetails.planStatus !== "idle") {
          setSelectedPlanRefresh({ occurrenceId: selectedOccurrenceId, ownerKey: owner });
        }
        detailRequestTokensRef.current.forEach((token, key) => {
          detailRequestTokensRef.current.set(key, token + 1);
        });
        ++fullRosterRequestRef.current;
        setLazyDetails({});
        setFullScheduleOccurrences(null);
        setFullScheduleLoadStatus("idle");
        if (preserveDeepLinkSelection) {
          setDeepLinkedNeedsRefresh(true);
          setDeepLinkedRefreshStatus("pending");
          setDeepLinkedRefreshAttempt((attempt) => attempt + 1);
        } else {
          setDeepLinkedOccurrence(null);
          setDeepLinkedNeedsRefresh(false);
          setDeepLinkedRefreshStatus(null);
        }
        occurrencesRef.current = loadedOccurrences;
        setOccurrences(loadedOccurrences);
        setLoadedListOwnerKey(owner);
        setListRevision((revision) => revision + 1);
        setServiceTimeZone(result.serviceTimeZone || "UTC");
        setHasMemberRecord(Boolean(member));
        // The editor retains its own draft/baseline. New saved props expose
        // conflicts without lending their revision to unsaved edits.
        setMemberSnapshot((current) => memberSnapshotSequenceRef.current === memberSnapshotSequence
          ? preferNewerMemberSnapshot(current, member)
          : current);
        setStatus("ready");
        return { status: "applied", member, occurrences: loadedOccurrences };
      }).catch<MyScheduleLoadResult>((error: unknown) => {
        if (!mountedRef.current || churchIdRef.current !== churchId ||
            listOwnerKeyRef.current !== owner || listRequestRef.current !== request) return { status: "stale" };
        pendingListOwnerRef.current = null;
        applyFailure(error);
        return { status: "failed" };
      });
    },
    [access, churchId, listOwnerKey, operations, principalKey, requestRange],
  );

  latestListLoadRef.current = load;
  const refreshCurrentList = useCallback(() =>
    latestListLoadRef.current?.({ showLoading: false }) || Promise.resolve({ status: "stale" as const }),
  []);
  const refreshPendingList = useCallback(() => {
    if (pendingListOwnerRef.current !== listOwnerKeyRef.current) return Promise.resolve({ status: "stale" as const });
    return latestListLoadRef.current?.({ showLoading: false }) || Promise.resolve({ status: "stale" as const });
  }, []);

  const loadOccurrenceDetail = useCallback(async (
    occurrenceId: string,
    detail: "roster" | "plan",
    force = false,
  ): Promise<boolean> => {
    const cached = lazyDetails[occurrenceId];
    const currentStatus = detail === "roster" ? cached?.rosterStatus : cached?.planStatus;
    if (!force && (currentStatus === "pending" || currentStatus === "ready")) return currentStatus === "ready";
    const summary = occurrences.find((item) => item.occurrenceId === occurrenceId) ||
      (deepLinkedOccurrence?.occurrenceId === occurrenceId ? deepLinkedOccurrence : null);
    if (detail === "plan" && summary?.hasPlan === false) {
      setLazyDetails((current) => ({
        ...current,
        [occurrenceId]: { ...current[occurrenceId], rosterStatus: current[occurrenceId]?.rosterStatus || "idle",
          planStatus: "ready", plan: { ...summary, plan: null, plans: [] } },
      }));
      return true;
    }
    const requestKey = `${churchId}\u0000${occurrenceId}\u0000${detail}`;
    const token = (detailRequestTokensRef.current.get(requestKey) || 0) + 1;
    detailRequestTokensRef.current.set(requestKey, token);
    setLazyDetails((current) => ({
      ...current,
      [occurrenceId]: {
        rosterStatus: current[occurrenceId]?.rosterStatus || "idle",
        ...(current[occurrenceId]?.roster ? { roster: current[occurrenceId].roster } : {}),
        planStatus: current[occurrenceId]?.planStatus || "idle",
        ...(current[occurrenceId]?.plan ? { plan: current[occurrenceId].plan } : {}),
        ...(detail === "roster" ? { rosterStatus: "pending" as const } : { planStatus: "pending" as const }),
      },
    }));
    try {
      const scheduleId = summary?.serving.find((person) => person.isMe)?.scheduleId;
      const result = await operations.load(undefined, occurrenceId, { detail, ...(scheduleId ? { scheduleId } : {}) });
      if (!mountedRef.current || churchIdRef.current !== churchId || detailRequestTokensRef.current.get(requestKey) !== token) return false;
      const occurrence = result.occurrences.find((item) => item.occurrenceId === occurrenceId);
      if (!result.success || !occurrence) throw new Error("This assignment is no longer available.");
      setLazyDetails((current) => ({
        ...current,
        [occurrenceId]: {
          rosterStatus: detail === "roster" ? "ready" : current[occurrenceId]?.rosterStatus || "idle",
          ...(detail === "roster" ? { roster: occurrence } : current[occurrenceId]?.roster ? { roster: current[occurrenceId].roster } : {}),
          planStatus: detail === "plan" ? "ready" : current[occurrenceId]?.planStatus || "idle",
          ...(detail === "plan" ? { plan: occurrence } : current[occurrenceId]?.plan ? { plan: current[occurrenceId].plan } : {}),
        },
      }));
      if (!occurrences.some((item) => item.occurrenceId === occurrenceId)) setDeepLinkedOccurrence(occurrence);
      return true;
    } catch {
      if (!mountedRef.current || churchIdRef.current !== churchId || detailRequestTokensRef.current.get(requestKey) !== token) return false;
      setLazyDetails((current) => ({
        ...current,
        [occurrenceId]: {
          rosterStatus: detail === "roster" ? "failed" : current[occurrenceId]?.rosterStatus || "idle",
          ...(current[occurrenceId]?.roster ? { roster: current[occurrenceId].roster } : {}),
          planStatus: detail === "plan" ? "failed" : current[occurrenceId]?.planStatus || "idle",
          ...(current[occurrenceId]?.plan ? { plan: current[occurrenceId].plan } : {}),
        },
      }));
      return false;
    }
  }, [churchId, deepLinkedOccurrence, lazyDetails, occurrences, operations]);

  useEffect(() => {
    if (status !== "ready" || !deepLinkedNeedsRefresh || !selectedId ||
        deepLinkedOccurrence?.occurrenceId !== selectedId) return;
    const occurrenceId = selectedId;
    const requestKey = `${churchId}\u0000${occurrenceId}\u0000roster`;
    const token = (detailRequestTokensRef.current.get(requestKey) || 0) + 1;
    detailRequestTokensRef.current.set(requestKey, token);
    setDeepLinkedRefreshStatus("pending");
    setLazyDetails((current) => ({
      ...current,
      [occurrenceId]: { rosterStatus: "pending", planStatus: "idle" },
    }));
    let active = true;
    void operations.load(undefined, occurrenceId, { detail: "roster" }).then((result) => {
      if (!active || !mountedRef.current || churchIdRef.current !== churchId ||
          principalKeyRef.current !== principalKey || selectedIdRef.current !== occurrenceId ||
          detailRequestTokensRef.current.get(requestKey) !== token) return;
      if (!result.success) {
        setDeepLinkedRefreshStatus("failed");
        setLazyDetails((current) => ({ ...current, [occurrenceId]: { rosterStatus: "failed", planStatus: "failed" } }));
        return;
      }
      const refreshed = result.occurrences?.find((item) => item.occurrenceId === occurrenceId);
      if (!refreshed) {
        setSelectedPlanRefresh(null);
        setDeepLinkedOccurrence(null);
        setDeepLinkedNeedsRefresh(false);
        setDeepLinkedRefreshStatus("unavailable");
        setLazyDetails((current) => {
          const next = { ...current };
          delete next[occurrenceId];
          return next;
        });
        return;
      }
      setDeepLinkedOccurrence(refreshed);
      setDeepLinkedNeedsRefresh(false);
      setDeepLinkedRefreshStatus(null);
      setLazyDetails((current) => ({
        ...current,
        [occurrenceId]: { rosterStatus: "ready", roster: refreshed, planStatus: "idle" },
      }));
    }).catch(() => {
      if (!active || !mountedRef.current || churchIdRef.current !== churchId ||
          principalKeyRef.current !== principalKey || selectedIdRef.current !== occurrenceId ||
          detailRequestTokensRef.current.get(requestKey) !== token) return;
      setDeepLinkedRefreshStatus("failed");
      setLazyDetails((current) => ({ ...current, [occurrenceId]: { rosterStatus: "failed", planStatus: "idle" } }));
    });
    return () => { active = false; };
  }, [churchId, deepLinkedNeedsRefresh, deepLinkedOccurrence, deepLinkedRefreshAttempt, operations, principalKey, selectedId, status]);

  const loadFullRangeRoster = useCallback(async (): Promise<boolean> => {
    if (fullScheduleLoadStatus === "ready" && fullScheduleOccurrences) return true;
    if (fullScheduleLoadStatus === "pending") return false;
    const owner = listOwnerKey;
    const request = ++fullRosterRequestRef.current;
    setFullScheduleLoadStatus("pending");
    try {
      const result = await operations.load(requestRange, undefined, { detail: "roster" });
      if (!mountedRef.current || churchIdRef.current !== churchId ||
          listOwnerKeyRef.current !== owner || fullRosterRequestRef.current !== request) return false;
      if (!result.success) throw new Error("Could not load the selected schedule range.");
      setFullScheduleOccurrences(result.occurrences);
      setFullScheduleLoadStatus("ready");
      return true;
    } catch {
      if (mountedRef.current && churchIdRef.current === churchId &&
          listOwnerKeyRef.current === owner && fullRosterRequestRef.current === request) setFullScheduleLoadStatus("failed");
      return false;
    }
  }, [churchId, fullScheduleLoadStatus, fullScheduleOccurrences, listOwnerKey, operations, requestRange]);

  useEffect(() => {
    if (availabilityRecipientId || didLoadScheduleRef.current) return;
    didLoadScheduleRef.current = true;
    load({ showLoading: true });
  }, [availabilityRecipientId, load]);

  useEffect(() => {
    ++fullRosterRequestRef.current;
    setFullScheduleOccurrences(null);
    setFullScheduleLoadStatus("idle");
  }, [requestRange.end, requestRange.start]);

  /**
   * Catch up on return rather than staying live. Nobody watches this page for
   * changes — they open it, read it, and leave — so the staleness that actually
   * bites is a PWA resumed days later, which this covers for the cost of one
   * request. Being told about a change is Phase 1/2 dispatch, not reactivity.
   */
  const refreshOnReturn = useCallback(() => {
    if (availabilityRecipientId || timeOffDirtyRef.current) {
      return Promise.resolve({ status: "stale" as const });
    }
    return load({ showLoading: false, preserveDirtyTimeOff: true }).then((result) => {
      if (result.status === "applied" && rangePresetRef.current === "upcoming") {
        ++upcomingFallbackRequestRef.current;
        upcomingFallbackStateRef.current = { key: "", status: "idle" };
        setUpcomingFallback({ key: "", status: "idle" });
        setUpcomingFallbackRetry((retry) => retry + 1);
      }
      return result;
    });
  }, [availabilityRecipientId, load]);

  useSyncOnReconnect(refreshOnReturn);

  useEffect(() => {
    const monthForZone = (time: Date, timeZone: string) =>
      calendarDateInTimeZone(time, timeZone).slice(0, 7);
    const now = serverDate();
    const nextMonth = monthForZone(now, serviceTimeZone);
    const timeZoneChanged = previousServiceTimeZoneRef.current !== serviceTimeZone;
    previousServiceTimeZoneRef.current = serviceTimeZone;
    if (timeZoneChanged) {
      churchMonthRef.current = nextMonth;
      if (rangePresetRef.current === "upcoming") {
        setRangeReferenceTime(now);
        setUpcomingRangeOverride(null);
        upcomingFallbackStateRef.current = { key: "", status: "idle" };
        setUpcomingFallback({ key: "", status: "idle" });
      }
    }
  }, [serviceTimeZone]);

  useEffect(() => {
    const refreshUpcomingMonth = () => {
      if (rangePresetRef.current !== "upcoming" || document.visibilityState === "hidden") return;
      const now = serverDate();
      const nextMonth = calendarDateInTimeZone(now, serviceTimeZoneRef.current).slice(0, 7);
      if (nextMonth === churchMonthRef.current) return;
      churchMonthRef.current = nextMonth;
      setRangeReferenceTime(now);
      setUpcomingRangeOverride(null);
      upcomingFallbackStateRef.current = { key: "", status: "idle" };
      setUpcomingFallback({ key: "", status: "idle" });
    };
    window.addEventListener("focus", refreshUpcomingMonth);
    window.addEventListener("pageshow", refreshUpcomingMonth);
    document.addEventListener("visibilitychange", refreshUpcomingMonth);
    return () => {
      window.removeEventListener("focus", refreshUpcomingMonth);
      window.removeEventListener("pageshow", refreshUpcomingMonth);
      document.removeEventListener("visibilitychange", refreshUpcomingMonth);
    };
  }, []);

  const handleTimeOffDirtyChange = useCallback((dirty: boolean) => {
    timeOffDirtyRef.current = dirty;
    setDirtySource("my-schedule-time-off", dirty);
  }, [setDirtySource]);

  const handleTimeOffSavingChange = useCallback((saving: boolean) => {
    setSavingSource("my-schedule-time-off", saving);
  }, [setSavingSource]);

  const handleMemberSaved = useCallback((member: MyScheduleMember) => {
    if (churchIdRef.current !== churchId) return;
    // Member writes do not change assignments. Keep assignment reads alive and
    // retire only their member projection so a slower read cannot roll this
    // confirmed snapshot back.
    ++memberSnapshotSequenceRef.current;
    // A load started before this commit may still contain the old dates/stamp.
    ++memberRequestRef.current;
    setSavedDatesLoad({ status: "ready" });
    setMemberSnapshot((current) => preferNewerMemberSnapshot(current, member));
    setBlockoutDates(member.blockoutDates || []);
    setMemberUpdatedAt(member.updatedAt || "");
  }, [churchId]);

  const handleMemberObserved = useCallback((member: MyScheduleMember) => {
    if (churchIdRef.current !== churchId) return;
    ++memberSnapshotSequenceRef.current;
    setMemberSnapshot((current) => preferNewerMemberSnapshot(current, member));
    setBlockoutDates(member.blockoutDates || []);
    setMemberUpdatedAt(member.updatedAt || "");
  }, [churchId]);

  /**
   * The save was rejected because the record moved. Pull the current state in
   * so the reader compares against what is stored — the editor keeps their
   * draft and its original precondition until they explicitly resolve it.
   */
  const refreshAfterConflict = useCallback(() => {
    return load({ showLoading: false }).then((result) =>
      result.status === "applied" && Boolean(result.member),
    );
  }, [load]);

  const applyResponseReadback = useCallback((occurrenceId: string, slot: MyScheduleServing, response: "pending" | "accepted" | "declined", detail?: MyScheduleOccurrence) => {
    const patchOccurrence = (occurrence: MyScheduleOccurrence) => ({
      ...occurrence,
      serving: occurrence.serving.map((person) =>
        person.isMe && person.isPrimary && person.scheduleId === slot.scheduleId && person.columnKey === slot.columnKey
          ? { ...person, response }
          : person,
      ),
    });
    const updatedOccurrences = occurrencesRef.current.map((occurrence) =>
      occurrence.occurrenceId === occurrenceId ? patchOccurrence(occurrence) : occurrence,
    );
    occurrencesRef.current = updatedOccurrences;
    setOccurrences(updatedOccurrences);
    setRangeSearch((current) => current?.status === "ready"
      ? { ...current, occurrences: current.occurrences.map((occurrence) =>
        occurrence.occurrenceId === occurrenceId ? patchOccurrence(occurrence) : occurrence,
      ) }
      : current);
    setDeepLinkedOccurrence((current) => current?.occurrenceId === occurrenceId
      ? patchOccurrence(current)
      : detail || current);
    if (detail) {
      setLazyDetails((current) => ({
        ...current,
        [occurrenceId]: {
          rosterStatus: "ready",
          roster: patchOccurrence(detail),
          planStatus: current[occurrenceId]?.planStatus || "idle",
          ...(current[occurrenceId]?.plan ? { plan: current[occurrenceId].plan } : {}),
        },
      }));
    }
  }, []);

  const reconcileAssignmentResponse = useCallback(async (
    occurrenceId: string,
    slot: MyScheduleServing,
    response: "accepted" | "declined",
  ): Promise<AssignmentResponseVerification> => {
    const result = await load({
      showLoading: false,
      reportFailure: false,
      occurrenceId,
      scheduleId: slot.scheduleId,
      verificationCellKey: slot.columnKey,
    });
    if (result.status !== "applied") return { status: "unavailable" };
    const verification = result.assignmentVerification;
    const current = result.occurrences.find((item) => item.occurrenceId === occurrenceId);
    if (verification?.status === "assigned" && verification.response) {
      return {
        status: verification.response === response ? "requested" : "different",
        currentResponse: verification.response,
        ...(current ? { detail: current } : {}),
      };
    }
    if (verification?.status === "removed" || verification?.status === "reassigned") return { status: verification.status };
    return { status: "unavailable" };
  }, [load]);

  const {
    responseAttempts,
    respondToAssignment,
    retryResponseRefresh,
  } = useMyAssignmentResponses({
    ownerKey: principalKey,
    churchId,
    respond: operations.respond,
    reconcile: reconcileAssignmentResponse,
    onReadback: applyResponseReadback,
    refreshPending: refreshPendingList,
    refreshCurrent: async () => (await refreshCurrentList()).status === "applied",
  });
  const [acceptingPending, setAcceptingPending] = useState(false);
  const [acceptPendingFeedback, setAcceptPendingFeedback] = useState("");

  useEffect(() => {
    const operation = acceptPendingOperationRef.current;
    if (operation && operation.churchId !== churchId) {
      acceptPendingOperationRef.current = null;
      setAcceptingPending(false);
      setAcceptPendingFeedback("");
    }
  }, [churchId]);

  useEffect(() => {
    setAcceptPendingFeedback("");
  }, [principalKey]);

  const pendingAssignmentCount = useMemo(() => {
    const now = Date.now();
    const seen = new Set<string>();
    return occurrences.reduce((count, occurrence) => {
      const startsAt = Date.parse(occurrence.startsAt);
      if (!Number.isFinite(startsAt) || startsAt < now) return count;
      return count + occurrence.serving.reduce((pending, person) => {
        if (!person.isMe || !person.isPrimary ||
            (person.response && person.response !== "pending")) return pending;
        const key = `${person.scheduleId}\u0000${occurrence.occurrenceId}\u0000${person.columnKey}`;
        if (seen.has(key)) return pending;
        seen.add(key);
        return pending + 1;
      }, 0);
    }, 0);
  }, [occurrences]);
  const hasUnverifiedResponse = [...responseAttempts.values()].some((attempt) => attempt.status === "unverified");

  const acceptAllPending = useCallback(async () => {
    if (
      !churchId ||
      acceptPendingOperationRef.current?.churchId === churchId ||
      responseAttempts.size > 0
    ) return;
    const operation = { churchId, listOwnerKey };
    acceptPendingOperationRef.current = operation;
    setAcceptingPending(true);
    setAcceptPendingFeedback("");

    const isCurrentOperation = () =>
      mountedRef.current &&
      churchIdRef.current === operation.churchId &&
      acceptPendingOperationRef.current === operation;
    const totals = {
      newlyAccepted: 0,
      alreadyAccepted: 0,
      alreadyDeclined: 0,
      skipped: 0,
      failedScheduleCount: 0,
    };
    let cursor: string | undefined;
    let authorizationChanged = false;
    let requestFailed = false;
    const visitedCursors = new Set<string>();

    try {
      while (isCurrentOperation()) {
        const page = await operations.acceptUnanswered(cursor, requestRange);
        if (!isCurrentOperation()) return;
        totals.newlyAccepted += page.newlyAccepted;
        totals.alreadyAccepted += page.alreadyAccepted;
        totals.alreadyDeclined += page.alreadyDeclined;
        totals.skipped += page.skipped;
        totals.failedScheduleCount += page.failedScheduleCount;
        authorizationChanged ||= page.authorizationChanged;
        if (!page.hasMore || !page.nextCursor || page.authorizationChanged) break;
        if (visitedCursors.has(page.nextCursor)) {
          requestFailed = true;
          break;
        }
        visitedCursors.add(page.nextCursor);
        cursor = page.nextCursor;
      }
    } catch {
      requestFailed = true;
    }

    if (!isCurrentOperation()) return;

    const changedCount = totals.newlyAccepted;
    const countLabel = `${changedCount} ${changedCount === 1 ? "assignment" : "assignments"}`;
    const hasPartialResults = authorizationChanged || requestFailed ||
      totals.skipped > 0 || totals.failedScheduleCount > 0;
    const unchangedParts = [
      totals.alreadyAccepted > 0
        ? `${totals.alreadyAccepted} already accepted`
        : "",
      totals.alreadyDeclined > 0
        ? `${totals.alreadyDeclined} declined and left unchanged`
        : "",
    ].filter(Boolean);
    const unchangedSummary = unchangedParts.length
      ? ` ${unchangedParts.join("; ")}.`
      : "";

    let feedback = "";
    if (requestFailed) {
      feedback = changedCount > 0
        ? `Accepted ${countLabel}.${unchangedSummary} Could not confirm the remaining assignments. Refresh and try again.`
        : `Could not confirm your responses.${unchangedSummary} Refresh and try again.`;
    } else if (authorizationChanged) {
      const accessChanged = access ? "Your personal access changed." : "Your account access changed.";
      feedback = changedCount > 0
        ? `Accepted ${countLabel}.${unchangedSummary} ${accessChanged} Reload My Schedule before retrying.`
        : `${accessChanged}${unchangedSummary} Reload My Schedule before retrying.`;
    } else if (hasPartialResults) {
      const skippedLabel = totals.skipped > 0
        ? ` ${totals.skipped} assignment${totals.skipped === 1 ? " was" : "s were"} no longer eligible.`
        : "";
      const acceptedSummary = changedCount > 0 ? `Accepted ${countLabel}.` : "";
      feedback = `${acceptedSummary}${skippedLabel}${unchangedSummary} Some assignments couldn't be processed. Retry to finish the rest.`.trim();
    } else if (changedCount === 0 && unchangedParts.length === 0) {
      feedback = "No unanswered assignments remained. Existing responses were unchanged.";
    } else {
      const accepted = changedCount > 0 ? `Accepted ${countLabel}.` : "No unanswered assignments remained.";
      feedback = [accepted, unchangedParts.length ? `${unchangedParts.join("; ")}.` : ""].filter(Boolean).join(" ");
    }
    if (listOwnerKeyRef.current === operation.listOwnerKey) {
      setAcceptPendingFeedback(feedback);
    }
    await refreshCurrentList();
    if (isCurrentOperation()) {
      acceptPendingOperationRef.current = null;
      setAcceptingPending(false);
    }
  }, [access, churchId, listOwnerKey, operations, refreshCurrentList, requestRange, responseAttempts.size]);

  const datedOccurrences = useMemo(
    () => occurrences.filter(hasDatedOccurrence),
    [occurrences],
  );

  useEffect(() => {
    const now = Date.now();
    const today = calendarDateInTimeZone(new Date(now), serviceTimeZone);
    const hasUpcomingInRange = datedOccurrences.some((item) => !isOccurrencePast(item, now, today, serviceTimeZone));
    if (status !== "ready" || !hasMemberRecord || rangePreset !== "upcoming" || upcomingRangeOverride || hasUpcomingInRange ||
        selectedRange.start !== initialUpcomingRange.start || selectedRange.end !== initialUpcomingRange.end) return;
    const previous = upcomingFallbackStateRef.current;
    if (previous.key === upcomingFallbackKey && previous.status !== "idle") return;
    const request = ++upcomingFallbackRequestRef.current;
    upcomingFallbackStateRef.current = { key: upcomingFallbackKey, status: "pending" };
    setUpcomingFallback({ key: upcomingFallbackKey, status: "pending" });
    let active = true;
    void operations.load(undefined, undefined, { summary: true, upcoming: true }).then((result) => {
      const stillCurrent = active && upcomingFallbackRequestRef.current === request &&
        principalKeyRef.current === principalKey && rangePresetRef.current === "upcoming" &&
        selectedRange.start === initialUpcomingRange.start && selectedRange.end === initialUpcomingRange.end;
      if (!stillCurrent) return;
      if (!result.success || !result.member) {
        upcomingFallbackStateRef.current = { key: upcomingFallbackKey, status: "failed" };
        setUpcomingFallback({ key: upcomingFallbackKey, status: "failed" });
        return;
      }
      const next = [...result.occurrences].filter(hasDatedOccurrence)
        .sort((a, b) => occurrenceSortTime(a, serviceTimeZone) - occurrenceSortTime(b, serviceTimeZone))[0];
      if (!next) {
        upcomingFallbackStateRef.current = { key: upcomingFallbackKey, status: "empty" };
        setUpcomingFallback({ key: upcomingFallbackKey, status: "empty" });
        return;
      }
      const nextDate = myScheduleOccurrenceDate(next, serviceTimeZone);
      if (!nextDate) {
        upcomingFallbackStateRef.current = { key: upcomingFallbackKey, status: "failed" };
        setUpcomingFallback({ key: upcomingFallbackKey, status: "failed" });
        return;
      }
      const nextMonth = calendarMonthRange(new Date(`${nextDate}T12:00:00`));
      if (nextMonth.start !== initialUpcomingRange.start) {
        upcomingFallbackStateRef.current = { key: upcomingFallbackKey, status: "idle" };
        setUpcomingFallback({ key: upcomingFallbackKey, status: "idle" });
        setUpcomingRangeOverride(nextMonth);
      } else {
        upcomingFallbackStateRef.current = { key: upcomingFallbackKey, status: "failed" };
        setUpcomingFallback({ key: upcomingFallbackKey, status: "failed" });
      }
    }).catch(() => {
      if (!active || upcomingFallbackRequestRef.current !== request || principalKeyRef.current !== principalKey) return;
      upcomingFallbackStateRef.current = { key: upcomingFallbackKey, status: "failed" };
      setUpcomingFallback({ key: upcomingFallbackKey, status: "failed" });
    });
    return () => {
      active = false;
      if (upcomingFallbackStateRef.current.status === "pending") {
        upcomingFallbackStateRef.current = { key: upcomingFallbackKey, status: "idle" };
        setUpcomingFallback({ key: upcomingFallbackKey, status: "idle" });
      }
    };
  }, [datedOccurrences, hasMemberRecord, initialUpcomingRange.end, initialUpcomingRange.start, operations, principalKey, rangePreset, selectedRange.end, selectedRange.start, serviceTimeZone, status, upcomingFallbackKey, upcomingRangeOverride, upcomingFallbackRetry]);

  const trimmedQuery = query.trim().slice(0, 120);
  const isInitialUpcomingRange = rangePreset === "upcoming" && !upcomingRangeOverride &&
    selectedRange.start === initialUpcomingRange.start && selectedRange.end === initialUpcomingRange.end;
  const rangeSearchKey = JSON.stringify([requestRange.start, requestRange.end, trimmedQuery.toLocaleLowerCase(), listRevision]);
  useEffect(() => {
    const term = trimmedQuery;
    const request = ++activeSearchRequestRef.current;
    if (!term) {
      setRangeSearch(null);
      return;
    }
    const key = JSON.stringify([requestRange.start, requestRange.end, term.toLocaleLowerCase(), listRevision]);
    setRangeSearch({ key, status: "pending", occurrences: [] });
    let active = true;
    const timer = window.setTimeout(() => {
      void operations.load(requestRange, undefined, { summary: true, search: term }).then((result) => {
        if (!active || request !== activeSearchRequestRef.current) return;
        if (!result.success) throw new Error("Search failed");
        const confirmedResponses = new Map<string, Pick<MyScheduleServing, "response" | "respondedAt">>();
        occurrencesRef.current.forEach((occurrence) => occurrence.serving.forEach((person) => {
          if (!person.isMe || !person.isPrimary) return;
          confirmedResponses.set(`${occurrence.occurrenceId}\u0000${person.scheduleId}\u0000${person.columnKey}`, {
            response: person.response,
            respondedAt: person.respondedAt,
          });
        }));
        const occurrencesWithCurrentResponses = (result.occurrences || []).map((occurrence) => ({
          ...occurrence,
          serving: occurrence.serving.map((person) => {
            if (!person.isMe || !person.isPrimary) return person;
            const current = confirmedResponses.get(`${occurrence.occurrenceId}\u0000${person.scheduleId}\u0000${person.columnKey}`);
            return current ? { ...person, ...current } : person;
          }),
        }));
        setRangeSearch({ key, status: "ready", occurrences: occurrencesWithCurrentResponses });
      }).catch(() => {
        if (active && request === activeSearchRequestRef.current) setRangeSearch({ key, status: "failed", occurrences: [] });
      });
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [listRevision, operations, requestRange, requestRange.end, requestRange.start, searchRetryVersion, trimmedQuery]);

  useEffect(() => {
    if (!selectedPlanRefresh) return;
    if (selectedPlanRefresh.ownerKey !== listOwnerKey || selectedId !== selectedPlanRefresh.occurrenceId) {
      setSelectedPlanRefresh(null);
      return;
    }
    if (deepLinkedNeedsRefresh && deepLinkedOccurrence?.occurrenceId === selectedPlanRefresh.occurrenceId) return;
    if (loadedListOwnerKey !== selectedPlanRefresh.ownerKey) return;
    setSelectedPlanRefresh(null);
    void loadOccurrenceDetail(selectedPlanRefresh.occurrenceId, "plan", true);
  }, [deepLinkedNeedsRefresh, deepLinkedOccurrence, listOwnerKey, loadOccurrenceDetail, loadedListOwnerKey, selectedId, selectedPlanRefresh]);

  const loadRosterForSelection = useCallback(() => {
    if (selectedId) void loadOccurrenceDetail(selectedId, "roster", true);
  }, [loadOccurrenceDetail, selectedId]);
  const loadPlanForSelection = useCallback(() => {
    if (selectedId) void loadOccurrenceDetail(selectedId, "plan");
  }, [loadOccurrenceDetail, selectedId]);

  useEffect(() => {
    if (status !== "ready" || !selectedId) return;
    if (deepLinkedNeedsRefresh && deepLinkedOccurrence?.occurrenceId === selectedId) return;
    const cached = lazyDetails[selectedId];
    if (cached?.rosterStatus === "pending" || cached?.rosterStatus === "ready") return;
    const selectedSummary = occurrences.find((item) => item.occurrenceId === selectedId);
    if (selectedSummary?.hasPlan === undefined) {
      // Older servers return the full roster and plan in the range response.
      // Keep that contract working during a staggered client/server rollout.
      setLazyDetails((current) => ({ ...current, [selectedId]: {
        rosterStatus: "ready", roster: selectedSummary, planStatus: "ready", plan: selectedSummary,
      } }));
      return;
    }
    if (deepLinkedOccurrence?.occurrenceId === selectedId && deepLinkedOccurrence.serving.some((person) => !person.isMe)) {
      setLazyDetails((current) => {
        const cached = current[selectedId];
        return { ...current, [selectedId]: {
          ...cached,
          rosterStatus: "ready",
          roster: deepLinkedOccurrence,
          planStatus: cached?.planStatus || "idle",
          ...(cached?.plan ? { plan: cached.plan } : {}),
        } };
      });
      return;
    }
    void loadOccurrenceDetail(selectedId, "roster");
  }, [deepLinkedNeedsRefresh, deepLinkedOccurrence, lazyDetails, loadOccurrenceDetail, occurrences, selectedId, status]);

  useEffect(() => {
    const state = location.state as { openOccurrenceId?: unknown; openScheduleId?: unknown } | null;
    const requestedOccurrenceId = state?.openOccurrenceId;
    const requestedScheduleId = typeof state?.openScheduleId === "string" ? state.openScheduleId : undefined;
    if (typeof requestedOccurrenceId !== "string") {
      setDeepLinkState(null);
      return;
    }
    if (status !== "ready") return;
    const requestKey = `${principalKey}:${requestedScheduleId || ""}:${requestedOccurrenceId}`;
    const isVisibleToThisUser = datedOccurrences.some((item) => item.occurrenceId === requestedOccurrenceId);
    if (isVisibleToThisUser) {
      setDeepLinkedOccurrence(null);
      setDeepLinkedNeedsRefresh(false);
      setDeepLinkedRefreshStatus(null);
      setDeepLinkState(null);
      setSelectedId(requestedOccurrenceId);
      navigate(`${location.pathname}${location.search}${location.hash}`, { replace: true, state: null });
      return;
    }
    if (deepLinkState?.key === requestKey && deepLinkState.attempt === deepLinkRetry) return;
    setDeepLinkState({ key: requestKey, status: "pending", attempt: deepLinkRetry });
    const stillRequested = () => {
      const current = locationStateRef.current as { openOccurrenceId?: unknown; openScheduleId?: unknown } | null;
      return principalKeyRef.current === principalKey && current?.openOccurrenceId === requestedOccurrenceId &&
        (typeof current?.openScheduleId === "string" ? current.openScheduleId : undefined) === requestedScheduleId;
    };
    void load({ showLoading: false, reportFailure: false, occurrenceId: requestedOccurrenceId, scheduleId: requestedScheduleId, detail: "roster" }).then((result) => {
      if (!stillRequested()) return;
      if (result.status !== "applied") {
        setDeepLinkState({ key: requestKey, status: "failed", attempt: deepLinkRetry });
        return;
      }
      const occurrence = result.occurrences.find((item) => item.occurrenceId === requestedOccurrenceId);
      if (occurrence) {
        setDeepLinkedOccurrence(occurrence);
        setDeepLinkedNeedsRefresh(false);
        setDeepLinkedRefreshStatus(null);
        setLazyDetails((current) => ({ ...current, [requestedOccurrenceId]: {
          rosterStatus: "ready", roster: occurrence, planStatus: "idle",
        } }));
        setSelectedId(requestedOccurrenceId);
        setDeepLinkState(null);
        navigate(`${location.pathname}${location.search}${location.hash}`, { replace: true, state: null });
      } else {
        setDeepLinkState({ key: requestKey, status: "unavailable", attempt: deepLinkRetry });
        navigate(`${location.pathname}${location.search}${location.hash}`, { replace: true, state: null });
      }
    });
  }, [datedOccurrences, deepLinkRetry, deepLinkState, load, location.hash, location.pathname, location.search, location.state, navigate, principalKey, status]);

  /**
   * Services this person is on that fall inside one of their own blockouts,
   * keyed by occurrence so the tiles and the detail view read from one lookup.
   *
   * Without this the page contradicts itself: the schedule shows you serving,
   * Time off says you are away, and nothing connects the two unless the reader
   * expands a collapsed section. The label matches the owner's schedule grid so
   * both sides describe the clash the same way.
   */
  const blockoutLabelByOccurrence = useMemo(() => {
    const labels = new Map<string, string>();
    if (blockoutDates.length === 0) return labels;
    occurrences.forEach((occurrence) => {
      const date = myScheduleOccurrenceDate(occurrence, serviceTimeZone);
      const range = findBlockoutRangeForDate(blockoutDates, date);
      if (range) {
        labels.set(occurrence.occurrenceId, formatBlockoutDateRangeLabel(range));
      }
    });
    return labels;
  }, [blockoutDates, occurrences, serviceTimeZone]);

  const isLoadedListCurrent = status === "ready" && loadedListOwnerKey === listOwnerKey;

  /** Team choices come only from this volunteer's own assignments. */
  const teamOptions = useMemo(() => {
    const names = new Map<string, string>();
    (isLoadedListCurrent ? datedOccurrences : []).forEach((occurrence) =>
      occurrence.serving
        .filter((person) => person.isMe && person.teamId)
        .forEach((person) => names.set(person.teamId, person.teamName)),
    );
    return [
      { value: ALL_TEAMS, label: "All teams" },
      ...[...names.entries()].map(([value, label]) => ({
        value,
        label: label || "Team",
      })),
    ];
  }, [datedOccurrences, isLoadedListCurrent]);

  /** Service options follow each occurrence's saved service identities. */
  const serviceOptions = useMemo(() => {
    const names = new Map<string, string>();
    (isLoadedListCurrent ? datedOccurrences : []).forEach((occurrence) => {
      const label = occurrenceServiceLabel(occurrence);
      const key = myScheduleServiceGroupKey(occurrence);
      if (!names.has(key)) names.set(key, label);
    });
    return [
      { value: ALL_SERVICES, label: "All services" },
      ...[...names.entries()].map(([value, label]) => ({ value, label })),
    ];
  }, [datedOccurrences, isLoadedListCurrent]);

  const availableTeamFilter = teamOptions.some((option) => option.value === teamFilter) ? teamFilter : ALL_TEAMS;
  const availableServiceFilter = serviceOptions.some((option) => option.value === serviceFilter) ? serviceFilter : ALL_SERVICES;

  useEffect(() => {
    if (!isLoadedListCurrent) return;
    if (availableTeamFilter !== teamFilter) setTeamFilter(ALL_TEAMS);
    if (availableServiceFilter !== serviceFilter) setServiceFilter(ALL_SERVICES);
  }, [availableServiceFilter, availableTeamFilter, isLoadedListCurrent, serviceFilter, teamFilter]);

  const filtered = useMemo(() => {
    const searchItems = trimmedQuery
      ? rangeSearch?.key === rangeSearchKey && rangeSearch.status === "ready" ? rangeSearch.occurrences : []
      : datedOccurrences;
    return searchItems.filter((occurrence) => {
      if (
        availableTeamFilter !== ALL_TEAMS &&
        !occurrence.serving.some((person) => person.isMe && person.teamId === availableTeamFilter)
      ) {
        return false;
      }
      if (availableServiceFilter !== ALL_SERVICES) {
        const key = myScheduleServiceGroupKey(occurrence);
        if (key !== availableServiceFilter) return false;
      }
      return true;
    });
  }, [availableServiceFilter, availableTeamFilter, datedOccurrences, rangeSearch, rangeSearchKey, trimmedQuery]);

  /**
   * Past services are kept but pushed behind a toggle. A schedule that opens on
   * something months gone buries the next commitment, which is what most people
   * came to see.
   */
  const { upcoming, past } = useMemo(() => {
    const now = Date.now();
    const today = calendarDateInTimeZone(new Date(now), serviceTimeZone);
    const isPast = (occurrence: MyScheduleOccurrence) =>
      isOccurrencePast(occurrence, now, today, serviceTimeZone);
    return {
      upcoming: filtered.filter((item) => !isPast(item))
        .sort((a, b) => occurrenceSortTime(a, serviceTimeZone) - occurrenceSortTime(b, serviceTimeZone)),
      past: filtered.filter(isPast)
        .sort((a, b) => occurrenceSortTime(b, serviceTimeZone) - occurrenceSortTime(a, serviceTimeZone)),
    };
  }, [filtered, serviceTimeZone]);

  const upcomingMonthGroups = useMemo(
    () => groupMyScheduleByMonth(upcoming, serviceTimeZone),
    [serviceTimeZone, upcoming],
  );
  const pastMonthGroups = useMemo(
    () => groupMyScheduleByMonth(past, serviceTimeZone),
    [past, serviceTimeZone],
  );
  const upcomingServiceGroups = useMemo(() => groupMyScheduleByService(upcoming), [upcoming]);
  const pastServiceGroups = useMemo(() => groupMyScheduleByService(past), [past]);

  const navigable = useMemo(
    () => [...upcoming, ...(showPast ? past : [])],
    [upcoming, past, showPast],
  );

  const selected = useMemo(
    () => {
      if (!selectedId) return null;
      if (deepLinkedNeedsRefresh && deepLinkedOccurrence?.occurrenceId === selectedId) return null;
      const summary = datedOccurrences.find((item) => item.occurrenceId === selectedId) ||
        (deepLinkedOccurrence?.occurrenceId === selectedId ? deepLinkedOccurrence : null);
      if (!summary) return null;
      const details = lazyDetails[selectedId];
      const roster = details?.roster;
      const summarySlots = new Map(summary.serving.filter((person) => person.isMe)
        .map((person) => [`${person.scheduleId}\u0000${person.columnKey}`, person]));
      const serving = roster ? roster.serving.map((person) => {
        if (!person.isMe) return person;
        const current = summarySlots.get(`${person.scheduleId}\u0000${person.columnKey}`);
        return current ? { ...person, response: current.response, respondedAt: current.respondedAt } : person;
      }) : summary.serving;
      const plan = details?.planStatus === "ready" ? details.plan?.plan || null : summary.plan;
      const plans = details?.planStatus === "ready" ? details.plan?.plans || [] : summary.plans;
      return { ...summary, serving, plan, plans };
    },
    [datedOccurrences, deepLinkedNeedsRefresh, deepLinkedOccurrence, lazyDetails, selectedId],
  );

  const selectedNavIndex = useMemo(() => {
    if (!selected) return -1;
    return navigable.findIndex(
      (item) => item.occurrenceId === selected.occurrenceId,
    );
  }, [navigable, selected]);

  const jumpOptions = useMemo(
    () =>
      navigable.map((occurrence) => ({
        value: occurrence.occurrenceId,
        className: "block min-w-0 whitespace-normal break-words",
        label: `${occurrenceServiceLabel(occurrence)} · ${formatWhen(occurrence.startsAt, occurrence.date, serviceTimeZone)}`,
      })),
    [navigable, serviceTimeZone],
  );

  const nextUpcomingId = upcoming[0]?.occurrenceId ?? null;
  const hasFilters =
    query.trim().length > 0 ||
    availableTeamFilter !== ALL_TEAMS ||
    availableServiceFilter !== ALL_SERVICES;
  const hasFilterChoices = teamOptions.length > 2 || serviceOptions.length > 2;
  const showOrganizer = upcoming.length > 3 || (showPast && past.length > 0) || hasFilters || hasFilterChoices;
  const availabilityOwnerKey = access
    ? `personal:${churchId}:${access.memberId}:${access.sessionKey || "session"}`
    : `human:${churchId}:${context?.userId || ""}`;

  const unlinkedMessage = access
    ? "Your volunteer record is no longer available. Open your personal link again, or contact your church administrator."
    : "Your account is not linked to anyone on a team yet. Ask an admin to link you.";

  const copyLink = async (url: string, label: string) => {
    try {
      await navigator.clipboard?.writeText(url);
      showToast(`${label} link copied.`, "success");
    } catch {
      showToast(`${label} link is ready. Copy it again if needed.`, "success");
    }
  };

  const viewLink = (url: string) => {
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const canShowTimeline = status === "ready" && hasMemberRecord;
  const canShowSelfService = status === "ready" && hasMemberRecord;
  const selectedIsPast = selected
    ? isOccurrencePast(
      selected,
      Date.now(),
      calendarDateInTimeZone(new Date(), serviceTimeZone),
      serviceTimeZone,
    )
    : false;
  const renderTiles = (items: MyScheduleOccurrence[], isPast: boolean) => (
    <ul
      aria-label="My scheduled services"
      className={cn(SERVICE_OCCURRENCE_GRID_CLASS_NAME, "pt-3")}
    >
      {items.map((occurrence) => (
        <OccurrenceTile
          key={occurrence.occurrenceId}
          occurrence={occurrence}
          timeZone={serviceTimeZone}
          isNextUpcoming={!isPast && occurrence.occurrenceId === nextUpcomingId}
          isPast={isPast}
          isBlockedOut={blockoutLabelByOccurrence.has(occurrence.occurrenceId)}
          responseAttempts={responseAttempts}
          acceptingPending={acceptingPending}
          onRespond={respondToAssignment}
          onRetryResponse={retryResponseRefresh}
          onOpen={() => {
            setDeepLinkedOccurrence(null);
            setDeepLinkedNeedsRefresh(false);
            setDeepLinkedRefreshStatus(null);
            setSelectedId(occurrence.occurrenceId);
          }}
        />
      ))}
    </ul>
  );

  return (
    <AppWorkspaceShell
      title="My schedule"
      {...PAGE_APPEARANCES.mySchedule}
      showUserSection={!access}
      showPrimaryNavigation={!access}
      workspaceNavigation={access ? (menuItems, updateReady) => (
        <VolunteerSelfServiceNavigation menuItems={menuItems} updateReady={updateReady} />
      ) : undefined}
    >
      <VolunteerWorkspaceFrame>
        {!availabilityRecipientId ? <>
        {status === "loading" ? (
          <section aria-labelledby="time-off-loading-heading" className="rounded-lg border border-gray-700/80 bg-gray-900/40 p-3">
            <h2 id="time-off-loading-heading" className="text-sm font-semibold text-gray-100">Time off</h2>
            <p className="mt-1 text-xs text-gray-400">Loading saved dates…</p>
          </section>
        ) : null}

        {scheduleError ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-red-300">
            <p>{scheduleError}</p>
            <Button variant="secondary" disabled={savedDatesLoad.status === "pending"}
              isLoading={savedDatesLoad.status === "pending"}
              onClick={() => void load({ showLoading: status === "error" })}>Retry My Schedule</Button>
          </div>
        ) : null}

        <AssignmentResponseRecovery
          responseAttempts={responseAttempts}
          onRetry={retryResponseRefresh}
        />

        {hasMemberRecord && hasAuthoritativeMemberSnapshot ? (
          <div className={status === "ready" && !selected ? undefined : "hidden"}>
            <MyScheduleBlockouts
              key={churchId}
              churchId={churchId}
              serviceTimeZone={serviceTimeZone}
              blockoutDates={blockoutDates}
              expectedUpdatedAt={memberUpdatedAt}
              occurrences={occurrences}
              onSaved={handleBlockoutsSaved}
              saveBlockouts={operations.saveBlockouts}
              onDirtyChange={handleTimeOffDirtyChange}
              onStale={refreshAfterConflict}
              savedDatesLoad={savedDatesLoad}
            />
          </div>
        ) : null}

        {deepLinkState ? (
          <div role={deepLinkState.status === "pending" ? "status" : "alert"} className="flex flex-wrap items-center gap-3 text-sm text-amber-200">
            <p>{deepLinkState.status === "pending"
              ? "Opening that service…"
              : deepLinkState.status === "unavailable"
                ? "That service is no longer available on this schedule."
                : "Could not open that service. Your selected date range is unchanged."}</p>
            {deepLinkState.status !== "pending" ? (
              <>
                <Button variant="secondary" onClick={() => setDeepLinkRetry((value) => value + 1)}>Retry opening service</Button>
                <Button variant="textLink" onClick={() => {
                  setDeepLinkState(null);
                  navigate(`${location.pathname}${location.search}${location.hash}`, { replace: true, state: null });
                }}>Return to My Schedule</Button>
              </>
            ) : null}
          </div>
        ) : null}

        {deepLinkedRefreshStatus ? (
          <div role={deepLinkedRefreshStatus === "pending" ? "status" : "alert"} className="flex flex-wrap items-center gap-3 text-sm text-amber-200">
            <p>{deepLinkedRefreshStatus === "pending"
              ? "Refreshing the selected service detailsâ€¦"
              : deepLinkedRefreshStatus === "unavailable"
                ? "That service is no longer available on this schedule."
                : "Could not confirm that service is still available. Your selected date range is unchanged."}</p>
            {deepLinkedRefreshStatus !== "pending" ? (
              <>
                {deepLinkedRefreshStatus === "failed" ? (
                  <Button variant="secondary" onClick={() => {
                    setDeepLinkedRefreshStatus("pending");
                    setDeepLinkedRefreshAttempt((attempt) => attempt + 1);
                  }}>Retry service refresh</Button>
                ) : null}
                <Button variant="textLink" onClick={() => {
                  setDeepLinkedOccurrence(null);
                  setDeepLinkedNeedsRefresh(false);
                  setDeepLinkedRefreshStatus(null);
                  setSelectedId(null);
                }}>Return to My Schedule</Button>
              </>
            ) : null}
          </div>
        ) : null}

        {status === "ready" && !hasMemberRecord ? (
          // Normal for anyone not on a team. The next step differs by who is
          // reading: "ask an admin" is useless advice when you are the admin,
          // and linking is something they can do themselves.
          <p className="text-sm text-gray-300">
            {isChurchAdmin
              ? "You are not on any team's roster yet. Link your account to a member in Teams → Members."
              : unlinkedMessage}
          </p>
        ) : null}

        {canShowSelfService ? (
          <>
            {access ? <a className="text-sm text-orange-300 underline" href={`/sms-opt-in/${encodeURIComponent(churchId)}`}>SMS preferences</a> : null}
            <MyScheduleBlockouts
              key={churchId}
              churchId={churchId}
              serviceTimeZone={serviceTimeZone}
              blockoutDates={blockoutDates}
              expectedUpdatedAt={memberUpdatedAt}
              occurrences={occurrences}
              onSaved={handleMemberSaved}
              saveBlockouts={operations.saveBlockouts}
              onDirtyChange={handleTimeOffDirtyChange}
              onSavingChange={handleTimeOffSavingChange}
              onStale={refreshAfterConflict}
              savedDatesLoad={savedDatesLoad}
              initiallyOpen={openTimeOff}
            />
          </>
        ) : null}
        </> : null}

        <VolunteerAvailabilitySections
          key={availabilityOwnerKey}
          access={access}
          churchId={churchId}
          ownerKey={availabilityOwnerKey}
          fallbackPreferences={memberPreferences}
          onMemberUpdated={handleMemberSaved}
          onMemberObserved={handleMemberObserved}
          focusAvailability={focusAvailability}
          initialRecipientId={availabilityRecipientId}
          navigationGuardProvided
        />

        {!availabilityRecipientId ? <>
        {status === "loading" ? <MyScheduleLoadingSkeleton /> : null}

        {canShowTimeline && selected ? (
          <OccurrenceDetail
            key={selected.occurrenceId}
            occurrence={selected}
            scheduleLoadStatus={lazyDetails[selected.occurrenceId]?.planStatus === "ready" || selected.hasPlan === false
              ? "ready"
              : lazyDetails[selected.occurrenceId]?.planStatus === "failed" ? "failed" : "pending"}
            rosterLoadStatus={lazyDetails[selected.occurrenceId]?.rosterStatus || "pending"}
            timeZone={serviceTimeZone}
            scheduleOccurrences={fullScheduleOccurrences || navigable}
            jumpOptions={jumpOptions}
            onJump={setSelectedId}
            onPlanTabOpen={loadPlanForSelection}
            onRetryRoster={loadRosterForSelection}
            onRetryPlan={() => { void loadOccurrenceDetail(selected.occurrenceId, "plan", true); }}
            onLoadFullSchedule={loadFullRangeRoster}
            fullScheduleLoadStatus={fullScheduleLoadStatus}
            onPrevious={
              selectedNavIndex > 0
                ? () => setSelectedId(navigable[selectedNavIndex - 1].occurrenceId)
                : undefined
            }
            onNext={
              selectedNavIndex >= 0 && selectedNavIndex < navigable.length - 1
                ? () => setSelectedId(navigable[selectedNavIndex + 1].occurrenceId)
                : undefined
            }
            onBack={() => {
              setSelectedId(null);
              setDeepLinkedOccurrence(null);
              setDeepLinkedNeedsRefresh(false);
              setDeepLinkedRefreshStatus(null);
            }}
            onCopyLink={copyLink}
            onViewLink={viewLink}
            churchName={churchName}
            blockoutLabel={
              blockoutLabelByOccurrence.get(selected.occurrenceId) || ""
            }
            // Past services have nothing left to answer, and offering the
            // buttons there would invite pointless writes.
            onRespond={selectedIsPast
              ? undefined
              : (slot, response) => respondToAssignment(selected.occurrenceId, slot, response, {
                date: selected.date,
                name: occurrenceServiceLabel(selected),
              })}
            onRetryResponse={(slot) => retryResponseRefresh(selected.occurrenceId, slot)}
            responseAttempts={responseAttempts}
            acceptingPending={acceptingPending}
          />
        ) : null}

        {canShowTimeline && !selected ? (
          <>
            {access ? <a className="text-sm text-orange-300 underline" href={`/sms-opt-in/${encodeURIComponent(churchId)}`}>SMS preferences</a> : null}
            {showOrganizer ? (
              <div className="space-y-2">
                <Button
                  type="button"
                  variant="tertiary"
                  className="h-auto min-h-0 px-0 py-1 text-sm text-gray-300 underline underline-offset-2"
                  aria-expanded={organizeOpen}
                  onClick={() => setOrganizeOpen((current) => !current)}
                >
                  {organizeOpen
                    ? "Hide filters and organize"
                    : hasFilters ? "Filters active · Show controls" : "Filters and organize"}
                </Button>
                {organizeOpen ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <RangeSelector
                      preset={rangePreset}
                      range={selectedRange}
                      onPresetChange={(preset) => {
                        setUpcomingRangeOverride(null);
                        upcomingFallbackStateRef.current = { key: "", status: "idle" };
                        setUpcomingFallback({ key: "", status: "idle" });
                        selectRangePreset(preset);
                      }}
                      onCustomRangeChange={selectCustomDateRange}
                      onNavigate={(direction) => {
                        const nextRange = shiftRange(rangePreset, selectedRange, direction);
                        if (rangePreset === "upcoming") {
                          upcomingFallbackStateRef.current = { key: "", status: "idle" };
                          setUpcomingFallback({ key: "", status: "idle" });
                          setUpcomingRangeOverride(nextRange);
                        } else setRangeSelection(rangePreset, nextRange);
                      }}
                      labelLayout="inline"
                      className="w-full min-w-0 rounded-md border border-gray-700/80 bg-gray-900/70 px-2.5 py-1.5 lg:w-auto lg:flex-1"
                    />
                    <SearchInput
                      label="Search"
                      className="w-full min-w-0 sm:w-auto sm:min-w-[16rem] sm:flex-1"
                      value={query}
                      placeholder="Song, position, person, or date"
                      onChange={(value) => setQuery(String(value))}
                    />
                    <p className="w-full text-xs text-gray-400 sm:basis-full">
                      Search is limited to {formatResolvedDateRange(selectedRange)}.
                    </p>
                    <div className="flex min-w-0 flex-1 flex-col gap-1 rounded-md border border-gray-700/80 bg-gray-900/70 px-2.5 py-1.5">
                      <span className="px-0.5 text-xs font-semibold text-gray-200">Organize</span>
                      <SegmentedControl
                        ariaLabel="Organize services"
                        variant="compact"
                        fullWidth
                        value={organizeMode}
                        onChange={setOrganizeMode}
                        options={MY_SCHEDULE_ORGANIZE_OPTIONS}
                      />
                    </div>
                    {serviceOptions.length > 2 ? (
                      <Select
                        label="Service"
                        className="min-w-0 flex-1"
                        value={serviceFilter}
                        options={serviceOptions}
                        onChange={(value) => setServiceFilter(String(value))}
                      />
                    ) : null}
                    {teamOptions.length > 2 ? (
                      <Select
                        label="Team"
                        value={teamFilter}
                        options={teamOptions}
                        onChange={(value) => setTeamFilter(String(value))}
                      />
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            {canShowSelfService && pendingAssignmentCount > 0 ? (
              <section className="flex flex-col gap-2 rounded-md border border-gray-700 bg-gray-900/45 p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold">
                    You have {pendingAssignmentCount} {pendingAssignmentCount === 1 ? "assignment" : "assignments"} waiting for a response.
                  </h2>
                  <p className="text-xs text-gray-300">
                    {responseAttempts.size > 0
                      ? hasUnverifiedResponse
                        ? "Refresh the individual response before accepting the remaining assignments."
                        : "Wait for the individual response to finish before accepting the remaining assignments."
                      : `Accepts unanswered assignments from ${formatResolvedDateRange(selectedRange)}, regardless of search or service filters. You can change individual responses later.`}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="none"
                  svg={Check}
                  iconSize="sm"
                  className="w-full shrink-0 justify-center rounded-md bg-emerald-700 px-3 text-sm font-semibold text-white hover:bg-emerald-600 sm:w-auto"
                  disabled={acceptingPending || responseAttempts.size > 0}
                  isLoading={acceptingPending}
                  aria-busy={acceptingPending}
                  onClick={() => void acceptAllPending()}
                >
                  {acceptingPending ? "Accepting…" : "Accept remaining assignments"}
                </Button>
              </section>
            ) : null}
            {acceptingPending ? (
              <span className="sr-only" role="status" aria-live="polite">Accepting your pending assignments…</span>
            ) : null}
            {acceptPendingFeedback ? (
              <p className="text-sm text-gray-300" role="status" aria-live="polite">{acceptPendingFeedback}</p>
            ) : null}
            {rangePreset === "upcoming" && !upcomingRangeOverride &&
              selectedRange.start === initialUpcomingRange.start && selectedRange.end === initialUpcomingRange.end &&
              upcomingFallback.key === upcomingFallbackKey && upcomingFallback.status === "pending" ? (
                <p className="text-sm text-gray-300" role="status">Looking for your next upcoming assignment.</p>
              ) : null}
            {rangePreset === "upcoming" && !upcomingRangeOverride &&
              selectedRange.start === initialUpcomingRange.start && selectedRange.end === initialUpcomingRange.end &&
              upcomingFallback.key === upcomingFallbackKey && upcomingFallback.status === "empty" ? (
                <p className="text-sm text-gray-300" role="status">No upcoming assignments were found.</p>
              ) : null}
            {rangePreset === "upcoming" && !upcomingRangeOverride &&
              selectedRange.start === initialUpcomingRange.start && selectedRange.end === initialUpcomingRange.end &&
              upcomingFallback.key === upcomingFallbackKey && upcomingFallback.status === "failed" ? (
                <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-amber-200">
                  <p>Could not find your next upcoming assignment.</p>
                  <Button type="button" variant="secondary" onClick={() => {
                    upcomingFallbackStateRef.current = { key: upcomingFallbackKey, status: "idle" };
                    setUpcomingFallback({ key: upcomingFallbackKey, status: "idle" });
                    setUpcomingFallbackRetry((retry) => retry + 1);
                  }}>Retry upcoming search</Button>
                </div>
              ) : null}
            {trimmedQuery && (!rangeSearch || rangeSearch.key !== rangeSearchKey || rangeSearch.status === "pending") ? (
              <p className="text-sm text-gray-300" role="status">Searching {formatResolvedDateRange(selectedRange)}…</p>
            ) : null}
            {trimmedQuery && rangeSearch?.key === rangeSearchKey && rangeSearch.status === "failed" ? (
              <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-amber-200">
                <p>Could not search this date range.</p>
                <Button type="button" variant="secondary" onClick={() => setSearchRetryVersion((version) => version + 1)}>Retry search</Button>
              </div>
            ) : null}
            {!trimmedQuery || (rangeSearch?.key === rangeSearchKey && rangeSearch.status === "ready") ?
              upcoming.length === 0 && past.length === 0 && (!isInitialUpcomingRange || hasFilters) ? (
              <p className="text-sm text-gray-300">
                {hasFilters
                  ? "Nothing matches that search."
                  : "You are not scheduled for anything coming up."}
              </p>
            ) : null : null}

            {(!trimmedQuery || (rangeSearch?.key === rangeSearchKey && rangeSearch.status === "ready")) &&
              upcoming.length === 0 && past.length > 0 && (!isInitialUpcomingRange || hasFilters) ? (
              <p className="text-sm text-gray-300">
                {hasFilters
                  ? "Nothing upcoming matches that search."
                  : "You are not scheduled for anything coming up."}
              </p>
            ) : null}

            {upcoming.length > 0 ? (
              <section>
                <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-400">
                  Upcoming
                </h2>
                {organizeMode === "byMonth" ? upcomingMonthGroups.map((month) => (
                  <section key={month.key} className="mb-4 space-y-2">
                    <h3 className="text-sm font-semibold text-gray-200">{month.label}</h3>
                    {renderTiles(month.occurrences, false)}
                  </section>
                )) : upcomingServiceGroups.map((group) => (
                  <section key={group.key} className="mb-4 space-y-2">
                    <h3 className="text-sm font-semibold text-gray-200">{group.name}</h3>
                    {renderTiles(group.occurrences, false)}
                  </section>
                ))}
              </section>
            ) : null}

            {past.length > 0 ? (
              <div>
                <Button
                  type="button"
                  variant="tertiary"
                  className="h-auto min-h-0 px-0 py-0 text-sm text-gray-400 underline underline-offset-2 hover:text-gray-200"
                  onClick={() => setShowPast((current) => !current)}
                >
                  {showPast
                    ? "Hide past services"
                    : `Show ${past.length} past ${past.length === 1 ? "service" : "services"}`}
                </Button>
                {showPast ? (
                  <div className="mt-3 space-y-4">
                    {organizeMode === "byMonth" ? pastMonthGroups.map((month) => (
                      <section key={month.key} className="space-y-2">
                        <h3 className="text-sm font-semibold text-gray-300">{month.label}</h3>
                        {renderTiles(month.occurrences, true)}
                      </section>
                    )) : pastServiceGroups.map((group) => (
                      <section key={group.key} className="space-y-2">
                        <h3 className="text-sm font-semibold text-gray-300">{group.name}</h3>
                        {renderTiles(group.occurrences, true)}
                      </section>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}
        </> : null}
      </VolunteerWorkspaceFrame>
    </AppWorkspaceShell>
  );
};

const MySchedule = ({ access, navigationGuardProvided = false }: {
  access?: PersonalScheduleAccess;
  navigationGuardProvided?: boolean;
}) => {
  const context = useContext(GlobalInfoContext);
  const location = useLocation();
  const identity = access
    ? `personal:${access.churchId}:${access.memberId}:${access.sessionKey || "session"}`
    : `human:${context?.churchId || ""}:${context?.userId || ""}`;
  const searchParams = new URLSearchParams(location.search);
  const focusAvailability = location.pathname === "/my-availability" || searchParams.get("view") === "availability";
  const availabilityRecipientId = searchParams.get("availabilityRequest")?.trim() || undefined;
  const view = (
    <MyScheduleView
      key={identity}
      access={access}
      openTimeOff={location.hash === "#time-off"}
      focusAvailability={focusAvailability}
      availabilityRecipientId={availabilityRecipientId}
    />
  );
  return navigationGuardProvided ? view : (
    <VolunteerNavigationGuardProvider>{view}</VolunteerNavigationGuardProvider>
  );
};

export default MySchedule;
