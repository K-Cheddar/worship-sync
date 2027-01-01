import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  FilePlus,
  Users,
} from "lucide-react";
import Button from "../../../components/Button/Button";
import Checkbox from "../../../components/Checkbox/Checkbox";
import Modal from "../../../components/Modal/Modal";
import SelectAllButton from "../../../components/SelectAllButton";
import Select from "../../../components/Select/Select";
import Icon from "../../../components/Icon/Icon";
import SegmentedControl from "../../../components/SegmentedControl/SegmentedControl";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover";
import { GlobalInfoContext } from "../../../context/globalInfo";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { useToast } from "../../../context/toastContext";
import { useChurchServiceTimeZone } from "../../../context/churchServiceTimeZone";
import {
  getServicePlanMicrophones,
  getServiceEquipment,
  applyServicePlanTemplateBulk,
  listServicePlans,
  getServicePlanAssignments,
  updateTeamScheduleAssignmentMicrophones,
  updateTeamScheduleAssignmentIems,
} from "../../../api/auth";
import { showApiErrorToast } from "../../../utils/apiErrorToast";
import { formatPlainDate } from "../../../utils/plainDate";
import { serverDate, serverNow } from "../../../utils/serverTime";
import {
  findNextUpcomingOccurrenceId,
  generateScheduleOccurrences,
  getOccurrenceDate,
  getOccurrenceTimeZoneAbbreviation,
  getSharedOccurrenceTiming,
  isOccurrenceToday,
  type SharedOccurrenceTiming,
} from "../../../utils/teamScheduleOccurrences";
import { getServicePlanKey } from "../../../utils/servicePlanKeys";
import ServicePlanEditor from "../../Services/ServicePlanEditor";
import { useTeamsPage } from "../TeamsPageContext";
import { ChurchServiceTimeZoneNotice } from "../components/ChurchServiceTimeZoneGate";
import {
  OCCURRENCE_ORGANIZE_OPTIONS,
  readPlansOrganizeMode,
  writePlansOrganizeMode,
  type OccurrenceOrganizeMode,
} from "../occurrenceOrganizeMode";
import {
  readPlansFilterPreferences,
  writePlansFilterPreferences,
} from "../plansFilterPersistence";
import {
  getOccurrenceAssignmentSummary,
  getScheduledEquipmentHolders,
  getUnhydratedOccurrenceScheduleIds,
  groupAssignmentSummaryByTeam,
  teamEquipmentSlotKey,
  type TeamsAssignmentSummaryRow,
} from "./teamsAssignmentsSummary";
import type { ServiceEquipment } from "../../../types/servicePlan";
import type { ServicePlanSummary } from "../../../types/servicePlan";
import WhosServingPanel from "./WhosServingPanel";
import { useTeamsRestoreOnMount } from "../hooks/useTeamsReturnNavigation";
import {
  buildPlansReturnTo,
  buildPlanToScheduleNavigationState,
  persistTeamsReturnTo,
  TEAMS_SECTION_PATHS,
  type TeamsPlansRestore,
} from "../teamsReturnNavigation";
import { isActive } from "../teamsUtils";
import { getUpcomingServiceRange } from "../servicePeriodRange";
import ServiceOccurrenceCard, {
  getServiceOccurrenceCardDateParts,
  SERVICE_OCCURRENCE_GRID_CLASS_NAME,
} from "../../../components/ServiceOccurrenceCard/ServiceOccurrenceCard";
import RangeSelector from "../components/RangeSelector";
import {
  formatResolvedDateRange,
  resolveRangePreset,
  useRangeSelection,
} from "../rangeSelection";
import { cn } from "@/utils/cnHelper";
import type {
  TeamScheduleOccurrence,
  TeamService,
} from "../../../api/authTypes";
import type { ServicePlanMicrophone } from "../../../types/servicePlan";
import type { ServicePlanningTeamAssignment } from "../../../types/servicePlanningImport";
import { onlyHydratedSchedules } from "../../../api/authTypes";
import { calculateBulkTemplatePreview } from "./bulkTemplatePreview";

export { rangeFromPreset } from "../schedule/schedulePeriodUtils";

/**
 * Plain date `days` away from `date`. Noon keeps the shift clear of DST edges.
 */
const shiftPlainDate = (date: string, days: number) => {
  const shifted = new Date(`${date}T12:00:00`);
  if (Number.isNaN(shifted.getTime())) return date;
  shifted.setDate(shifted.getDate() + days);
  return formatPlainDate(shifted);
};

type ServiceGroup = {
  /** `group:<serviceGroupId>` for a combined service, else its own serviceId. */
  key: string;
  /** Occurrence display name — already joined with " & " for combined groups. */
  name: string;
  /** Representative service (used to open the editor and read recurrence type). */
  service: TeamService;
  /** Every member service id, so the Service filter matches on any of them. */
  serviceIds: string[];
  occurrences: TeamScheduleOccurrence[];
};

type MonthGroup = {
  key: string;
  label: string;
  occurrences: TeamScheduleOccurrence[];
};

const occurrenceCalendarDateTime = (
  occurrence: TeamScheduleOccurrence,
  timeZone: string,
) => {
  const date = getOccurrenceDate(occurrence, timeZone);
  return /^\d{4}-\d{2}-\d{2}$/.test(date)
    ? new Date(`${date}T12:00:00.000Z`)
    : new Date(occurrence.startsAt);
};

const monthLabelFromStartsAt = (date: Date) =>
  date.toLocaleString(undefined, {
    timeZone: "UTC",
    month: "long",
    year: "numeric",
  });

const groupOccurrencesByMonth = (
  occurrences: TeamScheduleOccurrence[],
  timeZone: string,
): MonthGroup[] => {
  const groups: MonthGroup[] = [];
  for (const occurrence of occurrences) {
    const date = getOccurrenceDate(occurrence, timeZone);
    const key = date.slice(0, 7);
    const monthDate = occurrenceCalendarDateTime(occurrence, timeZone);
    const last = groups[groups.length - 1];
    if (last?.key === key) {
      last.occurrences.push(occurrence);
      continue;
    }
    groups.push({
      key,
      label: monthLabelFromStartsAt(monthDate),
      occurrences: [occurrence],
    });
  }
  return groups;
};

const serviceTimingLabel = (
  shared: SharedOccurrenceTiming,
  startsAt: string,
  timeZone: string,
) => {
  const zonedTime = shared.sharedTime
    ? `${shared.sharedTime} ${getOccurrenceTimeZoneAbbreviation(startsAt, timeZone)}`
    : null;
  if (shared.sharedWeekday && shared.sharedTime) {
    return `${shared.sharedWeekday} at ${zonedTime}`;
  }
  return shared.sharedWeekday || zonedTime || null;
};

/** Always show time on by-date tiles — service headers are not there to carry it. */
const BY_DATE_TILE_SHARED: SharedOccurrenceTiming = {
  sharedWeekday: null,
  sharedTime: null,
};

type PlansOccurrenceTileProps = {
  occurrence: TeamScheduleOccurrence;
  shared: SharedOccurrenceTiming;
  timeZone: string;
  serviceName?: string;
  hasPlan: boolean;
  isPast: boolean;
  isNextUpcoming: boolean;
  planStatusLoading: boolean;
  onOpen: () => void;
};

const PlansOccurrenceTile = ({
  occurrence,
  shared,
  timeZone,
  serviceName,
  hasPlan,
  isPast,
  isNextUpcoming,
  planStatusLoading,
  onOpen,
}: PlansOccurrenceTileProps) => {
  const calendarDate = getOccurrenceDate(occurrence, timeZone);
  const tile = getServiceOccurrenceCardDateParts({
    calendarDate,
    startsAt: occurrence.startsAt,
    timeZone,
    showTime: !shared.sharedTime,
  });
  const isToday = !isNextUpcoming && isOccurrenceToday(occurrence, timeZone);
  let planActionLabel = `Add plan for ${tile.label}`;
  if (planStatusLoading) {
    planActionLabel = `Plan for ${tile.label}`;
  } else if (hasPlan) {
    planActionLabel = `Open plan for ${tile.label}`;
  }
  if (serviceName) {
    planActionLabel = `${planActionLabel} (${serviceName})`;
  }

  let markerAriaSuffix = "";
  if (isNextUpcoming) {
    markerAriaSuffix = ", up next";
  } else if (isToday) {
    markerAriaSuffix = ", today";
  }

  return (
    <ServiceOccurrenceCard
      calendarDate={calendarDate}
      startsAt={occurrence.startsAt}
      timeZone={timeZone}
      showTime={!shared.sharedTime}
      serviceName={serviceName}
      ariaLabel={`${planActionLabel}${markerAriaSuffix}`}
      ariaBusy={planStatusLoading}
      isNextUpcoming={isNextUpcoming}
      isToday={isToday}
      isPast={isPast && !hasPlan && !planStatusLoading}
      statusTone={!planStatusLoading && hasPlan ? "success" : "neutral"}
      statusMarker={planStatusLoading ? (
        <span className="size-3 animate-pulse rounded-sm bg-white/10" />
      ) : hasPlan ? (
        <Icon svg={Check} size="xs" className="text-emerald-300" />
      ) : (
        <span className="size-1.5 rounded-full bg-orange-400/45" />
      )}
      onOpen={onOpen}
    />
  );
};

const ServicePlanServingAssignments = ({
  status,
  assignments,
}: {
  status: "loading" | "ready" | "unavailable";
  assignments: ServicePlanningTeamAssignment[];
}) => {
  if (status === "loading") {
    return <p role="status" className="text-sm text-gray-400">Loading team assignments…</p>;
  }
  if (status === "unavailable") {
    return <p role="status" className="text-sm text-amber-200">Team assignments are unavailable right now.</p>;
  }
  if (assignments.length === 0) {
    return <p className="text-sm text-gray-400">No team members are assigned on this service date.</p>;
  }

  const grouped = new Map<string, ServicePlanningTeamAssignment[]>();
  assignments.forEach((assignment) => {
    const key = assignment.teamId || assignment.teamName;
    const teamAssignments = grouped.get(key) || [];
    teamAssignments.push(assignment);
    grouped.set(key, teamAssignments);
  });

  return (
    <div className="space-y-3">
      {[...grouped.values()].map((teamAssignments, index) => (
        <section key={`${teamAssignments[0].teamId || teamAssignments[0].teamName}-${index}`}>
          <h4 className="text-xs font-semibold uppercase tracking-wide text-orange-300/90">
            {teamAssignments[0].teamName}
          </h4>
          <ul className="mt-1 space-y-1">
            {teamAssignments.map((assignment, rowIndex) => (
              <li
                key={`${assignment.role}-${assignment.name}-${rowIndex}`}
                className="flex items-center justify-between gap-3 text-sm"
              >
                <span className="truncate text-gray-300">{assignment.role}</span>
                <span className="truncate text-gray-100">{assignment.name}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
};

/**
 * Plans list: pick a date for a service and jump straight into building or
 * editing its order-of-service — no service/date-range/occurrence dropdown
 * gauntlet first. Matches the "list of plans, click one" simplicity of
 * Planning Center's Plans tab, which many users will already know.
 */
const TeamsPlansCalendarPage = () => {
  const {
    churchId,
    canViewServices,
    canEditServices,
    canEditTeam: canEditTeamAccess,
  } =
    useContext(GlobalInfoContext) || {};
  const {
    pageData,
    servicePlansRevision,
    upsertData,
    hydrateSchedules,
    hydratingScheduleIds,
    hasTeamsWorkspaceAccess,
    trackTeamsSave,
    serviceTimeZone,
    templates: templateResource,
  } = useTeamsPage();
  const {
    data: templates,
    ensureLoaded: ensureTemplatesLoaded,
    loaded: templatesLoaded,
    loading: templatesLoading,
    error: templatesError,
    refresh: refreshTemplates,
  } = templateResource;
  const { showToast } = useToast();
  const navigate = useNavigate();
  const now = serverDate();
  const activeServices = useMemo(
    () => pageData.services.filter(isActive),
    [pageData.services],
  );
  const [initialFilterPreferences] = useState(() =>
    churchId ? readPlansFilterPreferences(churchId) : null,
  );
  const [selectedServiceIds, setSelectedServiceIds] = useState<string[]>(
    () => initialFilterPreferences?.serviceIds || [],
  );
  const [organizeMode, setOrganizeMode] = useState<OccurrenceOrganizeMode>(
    () => initialFilterPreferences?.organizeMode || readPlansOrganizeMode(),
  );
  const [filtersHydratedForChurchId, setFiltersHydratedForChurchId] =
    useState<string | null>(() => churchId || null);
  const resolveUpcomingRange = useCallback((referenceTime: Date) => {
    const serviceIdsForUpcoming = filtersHydratedForChurchId === churchId
      ? selectedServiceIds
      : churchId
        ? readPlansFilterPreferences(churchId)?.serviceIds || []
        : [];
    const selectedActiveServices = activeServices.filter((service) =>
      serviceIdsForUpcoming.includes(service.serviceId),
    );
    const servicesForRange = selectedActiveServices.length > 0
      ? selectedActiveServices
      : activeServices;
    return getUpcomingServiceRange(servicesForRange, referenceTime, serviceTimeZone);
  }, [activeServices, churchId, filtersHydratedForChurchId, selectedServiceIds, serviceTimeZone]);
  const {
    preset: rangePreset,
    range: selectedRange,
    selectPreset: selectRangePreset,
    selectCustomRange: setCustomRange,
    setSelection: setRangeSelection,
  } = useRangeSelection({
    now,
    resolveUpcomingRange,
    resolvePresetRange: (preset, referenceTime) => resolveRangePreset(preset, referenceTime),
  });
  const windowStart = selectedRange.start;
  const windowEnd = selectedRange.end;
  const [planKeysWithPlans, setPlanKeysWithPlans] = useState<Set<string>>(new Set());
  const [bulkApplyOpen, setBulkApplyOpen] = useState(false);
  const [bulkTemplateId, setBulkTemplateId] = useState("");
  const bulkTemplateChurchIdRef = useRef(churchId);
  const [bulkRowKeys, setBulkRowKeys] = useState<string[]>([]);
  const [bulkTemplateMode, setBulkTemplateMode] = useState<"defaults" | "specific">("specific");
  const bulkTemplateModeInitializedRef = useRef(false);
  const [bulkApplying, setBulkApplying] = useState(false);
  const [bulkApplyRevision, setBulkApplyRevision] = useState(0);
  const [planStatusError, setPlanStatusError] = useState(false);
  const [planStatusRequestRevision, setPlanStatusRequestRevision] = useState(0);
  // Mild placeholders for planned chips / progress / checks until listServicePlans
  // resolves. Stays false on revision refreshes so badges do not flash.
  const [planStatusLoading, setPlanStatusLoading] = useState(Boolean(churchId));
  const [planStatusRequestPending, setPlanStatusRequestPending] = useState(Boolean(churchId));
  const [microphones, setMicrophones] = useState<ServicePlanMicrophone[]>([]);
  const [iemEquipment, setIemEquipment] = useState<ServiceEquipment[]>([]);
  const [savingMicrophoneSlot, setSavingMicrophoneSlot] = useState<string | null>(null);
  const [savingIemSlot, setSavingIemSlot] = useState<string | null>(null);
  const microphoneMutationSeqRef = useRef(0);
  const iemMutationSeqRef = useRef(0);
  const equipmentSaveQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const planStatusChurchIdRef = useRef<string | null>(null);
  const [selection, setSelection] = useState<{
    service: TeamService;
    occurrence: TeamScheduleOccurrence;
  } | null>(null);
  const selectedPlanKey = selection
    ? getServicePlanKey(selection.occurrence)
    : "";
  const [planServingAssignments, setPlanServingAssignments] = useState<{
    planKey: string;
    status: "loading" | "ready" | "unavailable";
    assignments: ServicePlanningTeamAssignment[];
  } | null>(null);
  const [pendingPlanRestore, setPendingPlanRestore] =
    useState<TeamsPlansRestore | null>(null);
  const [openServingTabOnSelection, setOpenServingTabOnSelection] = useState(false);
  const [servingPanelOpen, setServingPanelOpen] = useState(true);
  const isDesktop = useMediaQuery("(min-width: 1024px)");

  useEffect(() => {
    if (!churchId || !selectedPlanKey || hasTeamsWorkspaceAccess !== false) {
      setPlanServingAssignments(null);
      return undefined;
    }
    let cancelled = false;
    setPlanServingAssignments({
      planKey: selectedPlanKey,
      status: "loading",
      assignments: [],
    });
    getServicePlanAssignments(churchId, selectedPlanKey)
      .then((result) => {
        if (!cancelled) {
          setPlanServingAssignments({
            planKey: selectedPlanKey,
            status: "ready",
            assignments: result.assignments,
          });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPlanServingAssignments({
            planKey: selectedPlanKey,
            status: "unavailable",
            assignments: [],
          });
        }
      });
    return () => { cancelled = true; };
  }, [churchId, hasTeamsWorkspaceAccess, selectedPlanKey]);

  useEffect(() => {
    if (!churchId || filtersHydratedForChurchId === churchId) return;
    const preferences = readPlansFilterPreferences(churchId);
    if (preferences) {
      setSelectedServiceIds(preferences.serviceIds);
      setOrganizeMode(preferences.organizeMode);
    } else {
      setSelectedServiceIds([]);
      setOrganizeMode(readPlansOrganizeMode());
    }
    setFiltersHydratedForChurchId(churchId);
  }, [churchId, filtersHydratedForChurchId]);

  const enqueueEquipmentSave = <T,>(task: () => Promise<T>) => {
    const run = equipmentSaveQueueRef.current.then(task, task);
    equipmentSaveQueueRef.current = run.then(
      () => undefined,
      () => undefined,
    );
    return trackTeamsSave(run);
  };

  // Coming back from a schedule the user opened out of "Who's serving".
  useTeamsRestoreOnMount({ onPlansRestore: setPendingPlanRestore });

  useEffect(() => {
    if (!churchId) {
      setMicrophones([]);
      setIemEquipment([]);
      return;
    }
    let cancelled = false;
    getServicePlanMicrophones(churchId)
      .then((result) => {
        if (!cancelled) setMicrophones(result.microphones);
      })
      .catch(() => {
        // Mic allocation remains optional; plans still work without the catalog.
      });
    getServiceEquipment(churchId)
      .then((result) => {
        if (!cancelled) setIemEquipment(result.equipment);
      })
      .catch(() => {
        // The serving list remains useful while optional equipment is unavailable.
      });
    return () => {
      cancelled = true;
    };
  }, [churchId]);

  const saveScheduledMicrophones = async (
    row: TeamsAssignmentSummaryRow,
    microphoneIds: string[],
  ) => {
    if (!churchId || !row.scheduleId) return;
    const scheduleId = row.scheduleId;
    const slotKey = teamEquipmentSlotKey(row);
    const mutationSeq = ++microphoneMutationSeqRef.current;
    setSavingMicrophoneSlot(slotKey);
    try {
      // Success feedback is the toolbar Syncing → Synced chip via trackTeamsSave.
      const result = await enqueueEquipmentSave(() =>
        updateTeamScheduleAssignmentMicrophones(
          churchId,
          scheduleId,
          {
            serviceId: row.occurrenceId,
            positionSlotKey: row.columnKey,
            microphoneIds,
          },
        ),
      );
      upsertData("schedules", "scheduleId", result.schedule);
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not update team microphones.");
    } finally {
      if (microphoneMutationSeqRef.current === mutationSeq) {
        setSavingMicrophoneSlot(null);
      }
    }
  };

  const saveScheduledIems = async (
    row: TeamsAssignmentSummaryRow,
    iemIds: string[],
  ) => {
    if (!churchId || !row.scheduleId) return;
    const scheduleId = row.scheduleId;
    const slotKey = teamEquipmentSlotKey(row);
    const mutationSeq = ++iemMutationSeqRef.current;
    setSavingIemSlot(slotKey);
    try {
      const result = await enqueueEquipmentSave(() =>
        updateTeamScheduleAssignmentIems(
          churchId,
          scheduleId,
          {
            serviceId: row.occurrenceId,
            positionSlotKey: row.columnKey,
            iemIds,
          },
        ),
      );
      upsertData("schedules", "scheduleId", result.schedule);
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not update team IEM assignments.");
    } finally {
      if (iemMutationSeqRef.current === mutationSeq) {
        setSavingIemSlot(null);
      }
    }
  };

  useEffect(() => {
    if (!pendingPlanRestore || !pageData.services.length) return;
    const { occurrenceId, date } = pendingPlanRestore;
    setPendingPlanRestore(null);
    // Regenerate around the plan's own date rather than the current range, so
    // the plan reopens even if the user had a narrower window selected. The
    // ±1 day margin covers occurrences whose UTC date differs from their local
    // one; the occurrence id match keeps the extra days harmless.
    const match = generateScheduleOccurrences({
      services: pageData.services,
      serviceIds: pageData.services.map((service) => service.serviceId),
      startDate: shiftPlainDate(date, -1),
      endDate: shiftPlainDate(date, 1),
      timeZone: serviceTimeZone,
    }).find((occurrence) => occurrence.occurrenceId === occurrenceId);
    if (!match) return;
    const service = pageData.services.find(
      (item) => item.serviceId === match.serviceId,
    );
    if (!service) return;
    setOpenServingTabOnSelection(true);
    setSelection({ service, occurrence: match });
    // Keep the list behind the editor showing this plan once the user backs out.
    if (date < windowStart) {
      setRangeSelection("custom", { start: date, end: windowEnd });
    }
    if (date > windowEnd) {
      setRangeSelection("custom", { start: windowStart, end: date });
    }
  }, [pendingPlanRestore, pageData.services, serviceTimeZone, setRangeSelection, windowStart, windowEnd]);

  useEffect(() => {
    if (!churchId) {
      planStatusChurchIdRef.current = null;
      setPlanKeysWithPlans(new Set());
      setPlanStatusLoading(false);
      setPlanStatusRequestPending(false);
      setPlanStatusError(false);
      return;
    }
    let cancelled = false;
    const isNewChurch = planStatusChurchIdRef.current !== churchId;
    if (isNewChurch) {
      setPlanStatusLoading(true);
      // Drop the previous church's badges; skip the empty initial mount set.
      if (planStatusChurchIdRef.current !== null) {
        setPlanKeysWithPlans(new Set());
      }
    }
    setPlanStatusRequestPending(true);
    listServicePlans(churchId)
      .then((res) => {
        if (cancelled) return;
        setPlanKeysWithPlans(
          new Set(res.servicePlans.map((plan) => plan.planKey)),
        );
        planStatusChurchIdRef.current = churchId;
        setPlanStatusError(false);
      })
      .catch(() => {
        if (cancelled) return;
        // Preserve the Plans page's existing badge behavior while letting the
        // bulk modal distinguish this from a confirmed empty plan list.
        planStatusChurchIdRef.current = churchId;
        setPlanStatusError(true);
      })
      .finally(() => {
        if (!cancelled) {
          setPlanStatusLoading(false);
          setPlanStatusRequestPending(false);
        }
      });
    return () => {
      cancelled = true;
    };
    // servicePlansRevision changes when another admin saves/deletes a plan, so
    // the "Add plan"/"Open plan" badges refresh instead of going stale.
  }, [bulkApplyRevision, churchId, planStatusRequestRevision, servicePlansRevision]);

  useEffect(() => {
    if (!churchId || filtersHydratedForChurchId !== churchId) return;
    const activeServiceIds = new Set(activeServices.map((service) => service.serviceId));
    const validServiceIds = selectedServiceIds.filter((id) => activeServiceIds.has(id));
    if (validServiceIds.length !== selectedServiceIds.length) {
      setSelectedServiceIds(validServiceIds);
      return;
    }
    writePlansFilterPreferences(churchId, {
      serviceIds: selectedServiceIds,
      organizeMode,
    });
  }, [
    activeServices,
    churchId,
    filtersHydratedForChurchId,
    organizeMode,
    selectedServiceIds,
  ]);

  const groups: ServiceGroup[] = useMemo(() => {
    const activeServiceIds = new Set(
      activeServices.map((service) => service.serviceId),
    );
    // Generate against every service (not just active ones) so a combined
    // group still merges correctly even if one member happens to be inactive
    // — matches generateScheduleOccurrences' own grouping requirements.
    const occurrences = generateScheduleOccurrences({
      services: pageData.services,
      serviceIds: pageData.services.map((service) => service.serviceId),
      startDate: windowStart,
      endDate: windowEnd,
      timeZone: serviceTimeZone,
    });

    const order: string[] = [];
    const byKey = new Map<string, ServiceGroup>();
    for (const occurrence of occurrences) {
      const memberServiceIds = occurrence.serviceIds || [occurrence.serviceId];
      // Only surface a section if at least one member service is active.
      if (!memberServiceIds.some((id) => activeServiceIds.has(id))) continue;
      const representative = pageData.services.find(
        (service) => service.serviceId === occurrence.serviceId,
      );
      if (!representative) continue;

      // A combined occurrence's serviceIds includes every member service, so
      // keying by the shared group (rather than by each member individually)
      // is what keeps it from rendering once per member service below.
      const key = occurrence.groupId
        ? `group:${occurrence.groupId}`
        : occurrence.serviceId;
      const existing = byKey.get(key);
      if (existing) {
        existing.occurrences.push(occurrence);
        continue;
      }
      order.push(key);
      byKey.set(key, {
        key,
        name: occurrence.name,
        service: representative,
        serviceIds: memberServiceIds,
        occurrences: [occurrence],
      });
    }
    return order.map((key) => byKey.get(key) as ServiceGroup);
  }, [activeServices, pageData.services, serviceTimeZone, windowStart, windowEnd]);

  const visibleGroups = useMemo(
    () =>
      selectedServiceIds.length === 0
        ? groups
        : groups.filter((group) =>
          group.serviceIds.some((serviceId) => selectedServiceIds.includes(serviceId)),
        ),
    [groups, selectedServiceIds],
  );

  const showOrganizeToggle = activeServices.length > 1;

  /** Effective organize mode — single-service lists are identical either way. */
  const effectiveOrganizeMode: OccurrenceOrganizeMode =
    showOrganizeToggle ? organizeMode : "byService";

  const changeOrganizeMode = (mode: OccurrenceOrganizeMode) => {
    setOrganizeMode(mode);
    writePlansOrganizeMode(mode);
  };

  /**
   * Chronological sequence across visible services — used for by-date tiles and
   * for prev/next when browsing in date order.
   */
  const chronologicalEntries = useMemo(() => {
    const entries = visibleGroups.flatMap((group) =>
      group.occurrences.map((occurrence) => ({
        service: group.service,
        serviceName: group.name,
        occurrence,
      })),
    );
    return entries.sort(
      (a, b) =>
        new Date(a.occurrence.startsAt).getTime() -
        new Date(b.occurrence.startsAt).getTime() ||
        a.serviceName.localeCompare(b.serviceName),
    );
  }, [visibleGroups]);

  const chronologicalMonths = useMemo(
    () =>
      groupOccurrencesByMonth(
        chronologicalEntries.map((entry) => entry.occurrence),
        serviceTimeZone,
      ),
    [chronologicalEntries, serviceTimeZone],
  );

  const chronologicalPlannedCount = useMemo(
    () =>
      chronologicalEntries.filter((entry) =>
        planKeysWithPlans.has(getServicePlanKey(entry.occurrence)),
      ).length,
    [chronologicalEntries, planKeysWithPlans],
  );

  const bulkRows = useMemo(() => {
    const activeServiceIds = new Set(activeServices.map((service) => service.serviceId));
    // The server rejects combined targets containing archived services. Keep
    // each canonical occurrence whole instead of filtering its members. Group
    // membership can vary by date, so validate every occurrence independently.
    return groups.flatMap((group) => {
      const occurrences = group.occurrences.filter((occurrence) =>
        (occurrence.serviceIds || [occurrence.serviceId]).every((id) => activeServiceIds.has(id)),
      );
      if (!occurrences.length) return [];
      const serviceIds = [...new Set(occurrences.flatMap((occurrence) =>
        occurrence.serviceIds || [occurrence.serviceId],
      ))];
      return [{ ...group, occurrences, serviceIds }];
    });
  }, [activeServices, groups]);
  const selectedBulkRows = bulkRows.filter((row) => bulkRowKeys.includes(row.key));
  const bulkApplyEntries = selectedBulkRows.flatMap((row) => row.occurrences.map((occurrence) => ({
    rowKey: row.key,
    occurrence,
    planKey: getServicePlanKey(occurrence),
    serviceId: occurrence.serviceId,
  })));
  const bulkTemplate = templates.find((template) => template.templateId === bulkTemplateId);
  const bulkTemplatesReady = templatesLoaded && !templatesLoading && !templatesError;
  const bulkPlanStatusLoading = planStatusLoading || planStatusRequestPending;
  const availableTemplateIds = useMemo(
    () => new Set(templates.map((template) => template.templateId)),
    [templates],
  );
  const allBulkRowsSelected =
    bulkRows.length > 0 && bulkRows.every((row) => bulkRowKeys.includes(row.key));
  const bulkCalculationReady = bulkTemplatesReady && !bulkPlanStatusLoading && !planStatusError;
  const bulkPreview = calculateBulkTemplatePreview({
    entries: bulkApplyEntries,
    existingPlanKeys: planKeysWithPlans,
    services: activeServices,
    useServiceDefaults: bulkTemplateMode === "defaults",
    templateId: bulkTemplateId,
    availableTemplateIds,
    templatesReady: bulkCalculationReady,
  });
  const bulkApplyEligibleCount = bulkPreview.willCreate;
  const bulkTargetLimitExceeded = bulkApplyEligibleCount > 100;

  useEffect(() => {
    if (bulkTemplateChurchIdRef.current !== churchId) {
      bulkTemplateChurchIdRef.current = churchId;
      setBulkTemplateId("");
      setBulkApplyOpen(false);
      setBulkRowKeys([]);
      setBulkTemplateMode("specific");
      bulkTemplateModeInitializedRef.current = false;
      setPlanStatusError(false);
    }
  }, [churchId]);

  useEffect(() => {
    if (!bulkApplyOpen || !churchId) return undefined;
    if (templatesLoaded || templatesLoading || templatesError) return undefined;
    void ensureTemplatesLoaded().catch(() => undefined);
    return undefined;
  }, [bulkApplyOpen, churchId, ensureTemplatesLoaded, templatesError, templatesLoaded, templatesLoading]);

  useEffect(() => {
    if (!bulkApplyOpen || !bulkTemplatesReady || bulkTemplateModeInitializedRef.current) return;
    const hasAvailableAssignedDefault = bulkApplyEntries.some((entry) => {
      const templateId = activeServices.find((service) => service.serviceId === entry.serviceId)
        ?.defaultPlanTemplateId?.trim();
      return Boolean(templateId && availableTemplateIds.has(templateId));
    });
    setBulkTemplateMode(hasAvailableAssignedDefault ? "defaults" : "specific");
    setBulkTemplateId((current) =>
      availableTemplateIds.has(current) ? current : templates[0]?.templateId || "",
    );
    bulkTemplateModeInitializedRef.current = true;
  }, [activeServices, availableTemplateIds, bulkApplyEntries, bulkApplyOpen, bulkTemplatesReady, templates]);

  const openBulkApply = (serviceIds?: string[]) => {
    const requestedServiceIds = serviceIds ?? (
      selectedServiceIds.length
        ? selectedServiceIds
        : activeServices.map((service) => service.serviceId)
    );
    const requestedIds = new Set(requestedServiceIds);
    setBulkRowKeys(bulkRows
      .filter((row) => row.serviceIds.some((id) => requestedIds.has(id)))
      .map((row) => row.key));
    bulkTemplateModeInitializedRef.current = false;
    setBulkTemplateMode("specific");
    setBulkApplyOpen(true);
  };

  const retryPlanStatus = () => {
    setPlanStatusError(false);
    setPlanStatusRequestPending(true);
    setPlanStatusRequestRevision((revision) => revision + 1);
  };

  const applyBulkTemplate = async () => {
    if (!churchId || !canEditServices || bulkApplying || bulkPlanStatusLoading || planStatusError || !bulkTemplatesReady || bulkApplyEligibleCount === 0 || bulkTargetLimitExceeded || (bulkTemplateMode === "specific" && !bulkTemplate)) return;
    setBulkApplying(true);
    try {
      const targets = bulkPreview.eligibleEntries.map(({ occurrence }) => {
        const serviceIds = occurrence.serviceIds || [occurrence.serviceId];
        return {
          serviceId: occurrence.serviceId,
          serviceIds,
          ...(occurrence.groupId ? { groupId: occurrence.groupId } : {}),
          ...(occurrence.logicalOccurrenceId
            ? { logicalOccurrenceId: occurrence.logicalOccurrenceId }
            : {}),
          occurrenceId: occurrence.occurrenceId,
          startsAt: occurrence.startsAt,
          date: getOccurrenceDate(occurrence, serviceTimeZone),
        };
      });
      const response = await trackTeamsSave(applyServicePlanTemplateBulk(churchId, {
        ...(bulkTemplateMode === "defaults" ? { useServiceDefaults: true } : { templateId: bulkTemplateId }),
        timeZone: serviceTimeZone,
        targets,
        existingPlanMode: "skip",
      }));
      setBulkApplyRevision((revision) => revision + 1);
      showToast(
        `Created ${response.created.length} service ${response.created.length === 1 ? "plan" : "plans"}.${response.skippedExisting.length ? ` ${response.skippedExisting.length} existing ${response.skippedExisting.length === 1 ? "plan was" : "plans were"} skipped.` : ""}${response.skippedNoTemplate.length ? ` ${response.skippedNoTemplate.length} plan${response.skippedNoTemplate.length === 1 ? " was" : "s were"} skipped because a template was unavailable.` : ""}${response.failed.length ? ` ${response.failed.length} could not be created.` : ""}`,
        response.failed.length ? "neutral" : "success",
      );
      setBulkApplyOpen(false);
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not create service plans from templates.");
    } finally {
      setBulkApplying(false);
    }
  };

  const entryByOccurrenceId = useMemo(() => {
    const map = new Map<
      string,
      { service: TeamService; serviceName: string; occurrence: TeamScheduleOccurrence }
    >();
    for (const entry of chronologicalEntries) {
      map.set(entry.occurrence.occurrenceId, entry);
    }
    return map;
  }, [chronologicalEntries]);

  const nextUpcomingOccurrenceId = useMemo(
    () =>
      findNextUpcomingOccurrenceId(
        chronologicalEntries.map((entry) => entry.occurrence),
        serverNow(),
      ),
    [chronologicalEntries],
  );

  const serviceFilterOptions = useMemo(
    () => activeServices.map((service) => ({
      label: service.name,
      value: service.serviceId,
    })),
    [activeServices],
  );

  const serviceFilterLabel = useMemo(() => {
    if (selectedServiceIds.length === 0) return "All services";
    if (selectedServiceIds.length === 1) {
      return serviceFilterOptions.find(
        (option) => option.value === selectedServiceIds[0],
      )?.label ?? "1 service";
    }
    return `${selectedServiceIds.length} services selected`;
  }, [selectedServiceIds, serviceFilterOptions]);

  /**
   * Open the schedule behind this plan, focused on one slot when given. The
   * returnTo lands the user back on this same plan when they're done.
   */
  const openSchedule = useCallback(
    ({
      scheduleId,
      slot,
    }: {
      scheduleId: string;
      slot?: { occurrenceId: string; columnKey: string };
    }) => {
      if (!selection) return;
      const returnTo = buildPlansReturnTo({
        serviceId: selection.service.serviceId,
        occurrenceId: selection.occurrence.occurrenceId,
        date: getOccurrenceDate(selection.occurrence, serviceTimeZone),
      });
      persistTeamsReturnTo(returnTo, TEAMS_SECTION_PATHS.schedules);
      navigate(TEAMS_SECTION_PATHS.schedules, {
        state: buildPlanToScheduleNavigationState({
          returnTo,
          restore: {
            kind: "schedule",
            scheduleId,
            ...(slot ? { activeSlot: slot, slotPickerMode: "assign" as const } : {}),
          },
        }),
      });
    },
    [navigate, selection, serviceTimeZone],
  );

  const openGeneratedSchedulePeriod = useCallback(() => {
    if (!selection) return;
    const date = getOccurrenceDate(selection.occurrence, serviceTimeZone);
    const parsedDate = new Date(`${date}T12:00:00`);
    const startDate = formatPlainDate(new Date(parsedDate.getFullYear(), parsedDate.getMonth(), 1));
    const endDate = formatPlainDate(new Date(parsedDate.getFullYear(), parsedDate.getMonth() + 1, 0));
    const requirementPositionIds = new Set(
      selection.occurrence.positionRequirements?.map((requirement) => requirement.positionId) || [],
    );
    const relatedTeamIds = pageData.positions
      .filter((position) => requirementPositionIds.has(position.positionId))
      .map((position) => position.teamId);
    const teamId = pageData.teams.find((team) => relatedTeamIds.includes(team.teamId) && isActive(team))?.teamId
      || pageData.teams.find(isActive)?.teamId;
    if (!teamId) {
      showToast("Add a team before opening its schedule.", "neutral");
      return;
    }
    const returnTo = buildPlansReturnTo({
      serviceId: selection.service.serviceId,
      occurrenceId: selection.occurrence.occurrenceId,
      date,
    });
    persistTeamsReturnTo(returnTo, TEAMS_SECTION_PATHS.schedules);
    navigate(TEAMS_SECTION_PATHS.schedules, {
      state: buildPlanToScheduleNavigationState({
        returnTo,
        restore: {
          kind: "schedulePeriod",
          teamId,
          startDate,
          endDate,
          occurrenceId: selection.occurrence.occurrenceId,
        },
      }),
    });
  }, [navigate, pageData.positions, pageData.teams, selection, serviceTimeZone, showToast]);

  /**
   * Previous/next within the current date window. By service stays on that
   * series; by date walks the mixed chronological sequence.
   */
  const planNavigation = useMemo(() => {
    if (!selection) return undefined;

    if (effectiveOrganizeMode === "byDate") {
      const index = chronologicalEntries.findIndex(
        (entry) =>
          entry.occurrence.occurrenceId === selection.occurrence.occurrenceId,
      );
      if (index < 0) return undefined;
      const previous = chronologicalEntries[index - 1];
      const next = chronologicalEntries[index + 1];
      return {
        onPrevious: previous
          ? () =>
            setSelection({
              service: previous.service,
              occurrence: previous.occurrence,
            })
          : undefined,
        onNext: next
          ? () =>
            setSelection({
              service: next.service,
              occurrence: next.occurrence,
            })
          : undefined,
      };
    }

    const group = visibleGroups.find((entry) =>
      entry.occurrences.some(
        (occurrence) =>
          occurrence.occurrenceId === selection.occurrence.occurrenceId,
      ),
    );
    if (!group) return undefined;
    const index = group.occurrences.findIndex(
      (occurrence) =>
        occurrence.occurrenceId === selection.occurrence.occurrenceId,
    );
    if (index < 0) return undefined;
    const previous = group.occurrences[index - 1];
    const next = group.occurrences[index + 1];
    return {
      onPrevious: previous
        ? () => setSelection({ service: group.service, occurrence: previous })
        : undefined,
      onNext: next
        ? () => setSelection({ service: group.service, occurrence: next })
        : undefined,
    };
  }, [chronologicalEntries, effectiveOrganizeMode, selection, visibleGroups]);

  /**
   * Schedules covering the open plan's date whose assignments the bootstrap
   * left out. The plan can sit outside the bootstrap's hydration window, and
   * every "who's serving" read here filters summaries away — which renders as
   * an empty roster, indistinguishable from nobody being scheduled.
   */
  const unloadedScheduleIds = useMemo(
    () =>
      selection
        ? getUnhydratedOccurrenceScheduleIds(
          selection.occurrence,
          pageData.schedules,
        )
        : [],
    [pageData.schedules, selection],
  );

  useEffect(() => {
    if (!unloadedScheduleIds.length) return;
    void hydrateSchedules(unloadedScheduleIds);
  }, [hydrateSchedules, unloadedScheduleIds]);

  if (selection) {
    const assignments = getOccurrenceAssignmentSummary({
      occurrence: selection.occurrence,
      schedules: onlyHydratedSchedules(pageData.schedules),
      positions: pageData.positions,
      members: pageData.members,
      teams: pageData.teams,
      services: pageData.services,
    });
    const assignmentTeams = groupAssignmentSummaryByTeam(
      assignments,
      onlyHydratedSchedules(pageData.schedules),
    );
    // Schedules covering this date that the bootstrap only summarized are being
    // fetched (see the effect above). Until they land, the panel must say so
    // rather than show a roster that reads as "nobody is scheduled".
    const assignmentsStatus = unloadedScheduleIds.length === 0
      ? "ready"
      : unloadedScheduleIds.some((scheduleId) =>
        hydratingScheduleIds.includes(scheduleId))
        ? "loading"
        : "unavailable";
    const scheduledEquipmentHolders = getScheduledEquipmentHolders(
      assignments,
      pageData.teams,
    );
    const canEditPlan = Boolean(canEditServices);
    const serviceOnlyServingState = planServingAssignments?.planKey === selectedPlanKey
      ? planServingAssignments
      : { planKey: selectedPlanKey, status: "loading" as const, assignments: [] };

    return (
      <div className="flex min-h-0 flex-1 flex-col gap-2 lg:gap-3">
        <ChurchServiceTimeZoneNotice area="Service Plans" />
        <div className="flex w-full min-h-0 min-w-0 flex-1 flex-col gap-3 lg:flex-row lg:items-stretch lg:gap-4">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {canViewServices ? <ServicePlanEditor
              service={selection.service}
              occurrence={selection.occurrence}
              members={pageData.members}
              positions={pageData.positions}
              teams={pageData.teams}
              scheduledEquipmentHolders={scheduledEquipmentHolders}
              scheduledEquipmentStatus={assignmentsStatus}
              scheduledAssignmentRows={assignments}
              onOpenScheduledAssignment={(row) => {
                if (!row.scheduleId) return;
                openSchedule({
                  scheduleId: row.scheduleId,
                  slot: { occurrenceId: row.occurrenceId, columnKey: row.columnKey },
                });
              }}
              teamEquipment={{
                rows: assignments,
                assignmentsStatus,
                savingMicrophoneSlot,
                savingIemSlot,
                onMicrophoneChange: (row, microphoneIds) => {
                  void saveScheduledMicrophones(row, microphoneIds);
                },
                onIemChange: (row, iemIds) => {
                  void saveScheduledIems(row, iemIds);
                },
              }}
              canEdit={canEditPlan}
              templateResource={templateResource}
              backLabel="Back to Services"
              onBack={() => {
                setOpenServingTabOnSelection(false);
                setSelection(null);
              }}
              planNavigation={planNavigation}
              initialTab={openServingTabOnSelection ? "serving" : "plan"}
              mobileServingContent={
                hasTeamsWorkspaceAccess !== false ? (
                  <div className="flex flex-col gap-3">
                    <div className="flex justify-end">
                      <Button
                        type="button"
                        variant="tertiary"
                        svg={CalendarDays}
                        onClick={openGeneratedSchedulePeriod}
                      >
                        View schedule
                      </Button>
                    </div>
                    <WhosServingPanel
                      assignmentTeams={assignmentTeams}
                      onOpenSchedule={openSchedule}
                      microphones={microphones}
                      iemEquipment={iemEquipment}
                      assignmentsStatus={assignmentsStatus}
                      showHeading={false}
                      canEdit={canEditPlan}
                      canEditTeam={canEditTeamAccess}
                    />
                  </div>
                ) : (
                  <ServicePlanServingAssignments
                    status={serviceOnlyServingState.status}
                    assignments={serviceOnlyServingState.assignments}
                  />
                )
              }
            /> : (
              <section data-mobile-header-scroll-owner="page" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-2">
                <div>
                  <h1 className="text-lg font-semibold text-white">
                    {selection.service.name}
                  </h1>
                  <p className="text-sm text-gray-300">
                    {new Date(selection.occurrence.startsAt).toLocaleString(undefined, {
                      timeZone: serviceTimeZone,
                      weekday: "long",
                      month: "long",
                      day: "numeric",
                      year: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                      timeZoneName: "short",
                    })}
                  </p>
                </div>
                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant="tertiary"
                    svg={CalendarDays}
                    onClick={openGeneratedSchedulePeriod}
                  >
                    View schedule
                  </Button>
                </div>
                <WhosServingPanel
                  assignmentTeams={assignmentTeams}
                  onOpenSchedule={openSchedule}
                  microphones={microphones}
                  iemEquipment={iemEquipment}
                  assignmentsStatus={assignmentsStatus}
                  canEdit={canEditPlan}
                  canEditTeam={canEditTeamAccess}
                />
              </section>
            )}
          </div>
          {isDesktop ? (
            <aside
              className={cn(
                "relative min-h-0 shrink-0 flex-col self-stretch rounded-xl border border-gray-700/80 bg-gray-950/70 transition-[width] duration-300 ease-in-out hidden",
                servingPanelOpen ? "w-64" : "w-10",
              )}
              aria-label="Who's serving"
            >
              <Button
                type="button"
                variant="tertiary"
                padding="p-0"
                className="absolute left-0 top-1/2 z-20 flex size-8 min-h-0 max-md:min-h-0 shrink-0 items-center justify-center -translate-x-1/2 -translate-y-1/2 rounded-full border border-gray-700 bg-gray-950 shadow-sm"
                aria-expanded={servingPanelOpen}
                aria-label={
                  servingPanelOpen ? "Hide serving panel" : "Show serving panel"
                }
                onClick={() => setServingPanelOpen((open) => !open)}
              >
                {servingPanelOpen ? (
                  <ChevronRight className="size-4 shrink-0" aria-hidden />
                ) : (
                  <ChevronLeft className="size-4 shrink-0" aria-hidden />
                )}
              </Button>
              {servingPanelOpen ? (
                <div className="scrollbar-variable flex min-h-0 w-full flex-1 flex-col gap-2 overflow-y-auto p-3">
                  {hasTeamsWorkspaceAccess !== false ? (
                    <WhosServingPanel
                      assignmentTeams={assignmentTeams}
                      onOpenSchedule={openSchedule}
                      microphones={microphones}
                      iemEquipment={iemEquipment}
                      assignmentsStatus={assignmentsStatus}
                      canEditTeam={canEditTeamAccess}
                    />
                  ) : (
                    <ServicePlanServingAssignments
                      status={serviceOnlyServingState.status}
                      assignments={serviceOnlyServingState.assignments}
                    />
                  )}
                </div>
              ) : (
                <div className="flex h-full w-10 flex-col items-center py-3">
                  <Icon
                    svg={Users}
                    size="sm"
                    className="text-orange-300"
                    alt="Who's serving"
                  />
                </div>
              )}
            </aside>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div data-mobile-header-scroll-owner="page" className="scrollbar-variable flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      <ChurchServiceTimeZoneNotice area="Service Plans" />
      <div className="shrink-0 space-y-4">
        <div className="rounded-lg border border-gray-700/80 bg-gray-900/35 p-3 max-lg:p-2">
          <div data-testid="service-plan-filter-controls" className="grid items-start gap-3 max-lg:grid-cols-2 max-lg:gap-2 lg:grid-cols-[minmax(12rem,14rem)_minmax(0,1fr)]">
            {activeServices.length > 1 ? (
              <div className="min-w-0 max-lg:col-span-2">
                <span className="block p-1 text-sm font-semibold">Service:</span>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      variant="tertiary"
                      aria-label="Service filter"
                      aria-haspopup="dialog"
                      className="w-full justify-between bg-neutral-900 text-left text-sm text-neutral-100"
                    >
                      <span className="truncate">{serviceFilterLabel}</span>
                      <span aria-hidden className="ml-2 text-gray-400">▾</span>
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent
                    align="start"
                    className="w-[min(20rem,calc(100vw-2rem))] border-gray-700 bg-gray-900 p-2 text-gray-100"
                  >
                    <fieldset aria-label="Services" className="space-y-1">
                      <Checkbox
                        label="All services"
                        checked={selectedServiceIds.length === 0}
                        onCheckedChange={() => setSelectedServiceIds([])}
                        className="rounded px-2 py-1.5"
                      />
                      {serviceFilterOptions.map((option) => (
                        <Checkbox
                          key={option.value}
                          label={option.label}
                          checked={selectedServiceIds.includes(option.value)}
                          onCheckedChange={() => {
                            setSelectedServiceIds((current) =>
                              current.includes(option.value)
                                ? current.filter((id) => id !== option.value)
                                : [...current, option.value],
                            );
                          }}
                          className="rounded px-2 py-1.5"
                        />
                      ))}
                    </fieldset>
                  </PopoverContent>
                </Popover>
              </div>
            ) : null}

            <div className={cn(
              "min-w-0 rounded-md border border-gray-700/80 bg-gray-900/70 px-2.5 pb-2 pt-1 max-lg:col-span-2 max-lg:px-2 max-lg:pb-1.5 max-lg:pt-1",
              activeServices.length <= 1 && "lg:col-span-2",
            )}>
              <RangeSelector
                preset={rangePreset}
                range={{ start: windowStart, end: windowEnd }}
                onPresetChange={selectRangePreset}
                onCustomRangeChange={setCustomRange}
              />
            </div>
          </div>
        </div>
      </div>

      <section
        aria-label="Service results"
        className="min-w-0 space-y-3"
      >
        <header data-testid="service-plan-results-header" className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 rounded-xl border border-gray-700/80 bg-gray-950/80 px-3.5 py-3 shadow-sm shadow-black/20 lg:flex lg:justify-between">
          <div className="flex w-full min-w-0 flex-col items-stretch gap-3 lg:flex-1 lg:flex-row lg:flex-wrap lg:items-start">
            {showOrganizeToggle ? (
              <div className="order-2 flex w-fit flex-col gap-1.5 rounded-md border border-gray-700/80 bg-gray-900/70 px-2.5 py-2 max-lg:gap-1 max-lg:px-2 max-lg:py-1.5 lg:order-1">
                <span className="px-0.5 text-sm font-semibold">Organize</span>
                <SegmentedControl
                  ariaLabel="Organize services"
                  variant="compact"
                  value={organizeMode}
                  onChange={changeOrganizeMode}
                  options={OCCURRENCE_ORGANIZE_OPTIONS}
                />
              </div>
            ) : null}
            <div className="order-1 flex w-full min-w-0 items-start gap-3 lg:order-2 lg:w-auto lg:flex-1">
              <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg border border-orange-400/25 bg-orange-400/10">
                <Icon svg={CalendarDays} size="sm" className="text-orange-300" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-base font-semibold text-gray-50">
                  {serviceFilterLabel}
                </h3>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <span
                    className="rounded-md border border-gray-700 bg-gray-900/70 px-1.5 py-0.5 text-[11px] font-medium text-gray-300"
                  >
                    {chronologicalEntries.length === 1
                      ? "1 date"
                      : `${chronologicalEntries.length} dates`}
                  </span>
                  {planStatusLoading ? (
                    <span
                      className="inline-block h-[1.375rem] w-[5.5rem] animate-pulse rounded-md bg-white/10"
                      aria-hidden
                    />
                  ) : (
                    <span
                      className={cn(
                        "rounded-md border px-1.5 py-0.5 text-[11px] font-medium",
                        chronologicalPlannedCount > 0
                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                          : "border-gray-700 bg-gray-900/70 text-gray-400",
                      )}
                    >
                      {chronologicalPlannedCount === 0
                        ? "None planned"
                        : `${chronologicalPlannedCount} planned`}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
          <div className="flex items-center justify-end gap-3 lg:w-auto lg:max-w-full lg:flex-wrap">
            {canEditServices &&
            groups.length > 0 &&
            visibleGroups.length > 0 &&
            effectiveOrganizeMode === "byDate" ? (
              <Button
                type="button"
                variant="secondary"
                svg={FilePlus}
                iconSize="sm"
                className="shrink-0"
                onClick={() => openBulkApply()}
              >
                Apply template
              </Button>
            ) : null}
          </div>
        </header>

        <div
          {...(planStatusLoading
            ? {
              role: "status" as const,
              "aria-busy": true,
              "aria-label": "Loading plan status",
            }
            : {})}
        >
        {groups.length === 0 ? (
          <p className="text-sm text-gray-400">
            No services occur in this date range. Add a service or widen the range
            above.
          </p>
        ) : visibleGroups.length === 0 ? (
          <p className="text-sm text-gray-400">
            No dates for this service in the selected range. Choose another
            service or widen the range.
          </p>
        ) : effectiveOrganizeMode === "byDate" ? (
          <div
            className="space-y-4 rounded-xl border border-gray-700/80 bg-gray-950/80 shadow-sm shadow-black/20"
          >
            <div className="space-y-4 bg-black/20 p-3">
              {chronologicalMonths.map((month) => (
                <div key={month.key} className="space-y-2">
                  <div className="flex items-center gap-2 px-0.5">
                    <h4 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-gray-400">
                      {month.label}
                    </h4>
                    <div className="h-px flex-1 bg-gray-800" aria-hidden />
                    <span className="text-[11px] text-gray-500">
                      {month.occurrences.length}
                    </span>
                  </div>
                  <ul
                    aria-label={`Service occurrences for ${month.label}`}
                    className={SERVICE_OCCURRENCE_GRID_CLASS_NAME}
                  >
                    {month.occurrences.map((occurrence) => {
                      const entry = entryByOccurrenceId.get(
                        occurrence.occurrenceId,
                      );
                      if (!entry) return null;
                      const hasPlan =
                        !planStatusLoading &&
                        planKeysWithPlans.has(getServicePlanKey(occurrence));
                      const isPast =
                        getOccurrenceDate(occurrence, serviceTimeZone) <
                        formatPlainDate(now);
                      return (
                        <PlansOccurrenceTile
                          key={occurrence.occurrenceId}
                          occurrence={occurrence}
                          shared={BY_DATE_TILE_SHARED}
                          timeZone={serviceTimeZone}
                          serviceName={
                            selectedServiceIds.length !== 1
                              ? entry.serviceName
                              : undefined
                          }
                          hasPlan={hasPlan}
                          isPast={isPast}
                          isNextUpcoming={
                            occurrence.occurrenceId === nextUpcomingOccurrenceId
                          }
                          planStatusLoading={planStatusLoading}
                          onOpen={() => {
                            setOpenServingTabOnSelection(false);
                            setSelection({
                              service: entry.service,
                              occurrence,
                            });
                          }}
                        />
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div
            className={cn(
              // Top padding leaves room for the absolute "Up next" / "Today" badge so the
              // Plans scrollport does not clip it (same pattern as schedule board).
              "grid grid-cols-1 items-start gap-4 pt-3",
              visibleGroups.length > 1 && "xl:grid-cols-2 2xl:grid-cols-3",
            )}
          >
            {visibleGroups.map(({ key, name, service, serviceIds, occurrences }) => {
              const shared = getSharedOccurrenceTiming(occurrences, serviceTimeZone);
              const plannedCount = occurrences.filter((occurrence) =>
                planKeysWithPlans.has(getServicePlanKey(occurrence)),
              ).length;
              const months = groupOccurrencesByMonth(occurrences, serviceTimeZone);
              const timingLabel = serviceTimingLabel(
                shared,
                occurrences[0]?.startsAt || "",
                serviceTimeZone,
              );
              const plannedRatio =
                occurrences.length === 0 ? 0 : plannedCount / occurrences.length;

              return (
                <section
                  key={key}
                  className="min-h-min rounded-xl border border-gray-700/80 bg-gray-950/80 shadow-sm shadow-black/20"
                >
                  <header className="space-y-3 border-b border-gray-800 px-3.5 py-3">
                    <div className="flex flex-col items-stretch gap-3 md:flex-row md:items-start md:justify-between">
                      <div className="flex w-full min-w-0 items-start gap-3 md:w-auto md:flex-1">
                        <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg border border-orange-400/25 bg-orange-400/10">
                          <Icon
                            svg={CalendarDays}
                            size="sm"
                            className="text-orange-300"
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <h3 className="truncate text-base font-semibold text-gray-50">
                            {name}
                          </h3>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <span
                              className="rounded-md border border-gray-700 bg-gray-900/70 px-1.5 py-0.5 text-[11px] font-medium text-gray-300"
                            >
                              {occurrences.length === 1
                                ? "1 date"
                                : `${occurrences.length} dates`}
                            </span>
                            {planStatusLoading ? (
                              <span
                                className="inline-block h-[1.375rem] w-[5.5rem] animate-pulse rounded-md bg-white/10"
                                aria-hidden
                              />
                            ) : (
                              <span
                                className={cn(
                                  "rounded-md border px-1.5 py-0.5 text-[11px] font-medium",
                                  plannedCount > 0
                                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                                    : "border-gray-700 bg-gray-900/70 text-gray-400",
                                )}
                              >
                                {plannedCount === 0
                                  ? "None planned"
                                  : `${plannedCount} planned`}
                              </span>
                            )}
                            {timingLabel ? (
                              <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/25 bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-medium text-amber-100/90">
                                <Icon
                                  svg={Clock}
                                  size="xs"
                                  className="text-amber-300"
                                />
                                {timingLabel}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </div>
                      {canEditServices ? (
                        <div className="flex w-full justify-end md:w-auto md:shrink-0">
                          <Button
                            type="button"
                            variant="secondary"
                            svg={FilePlus}
                            iconSize="sm"
                            className="shrink-0"
                            onClick={() => openBulkApply(serviceIds)}
                          >
                            Apply template
                          </Button>
                        </div>
                      ) : null}
                    </div>
                    <div
                      className={cn(
                        "h-1 overflow-hidden rounded-full bg-gray-800",
                        planStatusLoading && "animate-pulse",
                      )}
                      aria-hidden
                    >
                      {planStatusLoading ? (
                        <div className="h-full w-2/5 rounded-full bg-white/10" />
                      ) : (
                        <div
                          className={cn(
                            "h-full rounded-full transition-[width]",
                            plannedCount > 0
                              ? "bg-emerald-400/80"
                              : "bg-transparent",
                          )}
                          style={{
                            width: `${Math.round(plannedRatio * 100)}%`,
                          }}
                        />
                      )}
                    </div>
                  </header>

                  <div className="space-y-4 bg-black/20 p-3">
                    {months.map((month) => (
                      <div key={month.key} className="space-y-2">
                        <div className="flex items-center gap-2 px-0.5">
                          <h4 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-gray-400">
                            {month.label}
                          </h4>
                          <div className="h-px flex-1 bg-gray-800" aria-hidden />
                          <span className="text-[11px] text-gray-500">
                            {month.occurrences.length}
                          </span>
                        </div>
                        <ul
                          aria-label={`Service occurrences for ${month.label}`}
                          className={SERVICE_OCCURRENCE_GRID_CLASS_NAME}
                        >
                          {month.occurrences.map((occurrence) => {
                            const hasPlan =
                              !planStatusLoading &&
                              planKeysWithPlans.has(
                                getServicePlanKey(occurrence),
                              );
                            const isPast =
                              getOccurrenceDate(occurrence, serviceTimeZone) <
                              formatPlainDate(now);
                            return (
                              <PlansOccurrenceTile
                                key={occurrence.occurrenceId}
                                occurrence={occurrence}
                                shared={shared}
                                timeZone={serviceTimeZone}
                                hasPlan={hasPlan}
                                isPast={isPast}
                                isNextUpcoming={
                                  occurrence.occurrenceId ===
                                  nextUpcomingOccurrenceId
                                }
                                planStatusLoading={planStatusLoading}
                                onOpen={() => {
                                  setOpenServingTabOnSelection(false);
                                  setSelection({ service, occurrence });
                                }}
                              />
                            );
                          })}
                        </ul>
                      </div>
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        )}
        </div>
      </section>
      <Modal
        isOpen={bulkApplyOpen}
        onClose={() => { if (!bulkApplying) setBulkApplyOpen(false); }}
        title="Create plans from templates"
        description="Create new unpublished service plans from service defaults or a selected church template. Existing plans will not be changed."
        size="md"
        busy={bulkApplying}
      >
        <div className="space-y-4">
          <section className="rounded-md border border-cyan-500/30 bg-cyan-950/30 px-3 py-2.5">
            <p className="text-xs font-semibold uppercase tracking-wide text-cyan-200">Date range</p>
            <p className="mt-0.5 text-base font-semibold text-white">
              {formatResolvedDateRange({ start: windowStart, end: windowEnd })}
            </p>
          </section>
          <SegmentedControl
            ariaLabel="Template source"
            value={bulkTemplateMode}
            onChange={(mode) => {
              bulkTemplateModeInitializedRef.current = true;
              setBulkTemplateMode(mode);
            }}
            options={[
              { label: "Service defaults", value: "defaults" },
              { label: "Specific template", value: "specific" },
            ]}
            fullWidth
            disabled={bulkApplying}
          />
          {bulkTemplateMode === "specific" ? (
            <Select
              label="Template"
              labelClassName="text-gray-100"
              value={bulkTemplateId}
              options={templates.map((template) => ({ label: template.name, value: template.templateId }))}
              onChange={setBulkTemplateId}
              disabled={bulkApplying || !bulkTemplatesReady}
            />
          ) : null}
          <fieldset className="space-y-1">
            <legend className="mb-2 flex items-center justify-between gap-2 text-sm font-semibold text-gray-100">
              <span>Services and occurrences</span>
              <SelectAllButton
                allSelected={allBulkRowsSelected}
                selectLabel="Select all"
                clearLabel="Deselect all"
                disabled={bulkApplying || bulkRows.length === 0}
                onClick={() => setBulkRowKeys(
                  allBulkRowsSelected ? [] : bulkRows.map((row) => row.key),
                )}
              />
            </legend>
            <div className="max-h-56 space-y-1 overflow-y-auto rounded-md border border-gray-700 bg-gray-950/40 p-1.5">
              {bulkRows.length ? bulkRows.map((row) => {
                const rowUnplannedCount = row.occurrences.filter((occurrence) =>
                  !planKeysWithPlans.has(getServicePlanKey(occurrence)),
                ).length;
                const rowDefaults = [...new Set(row.occurrences.map((occurrence) => {
                  const defaultId = activeServices.find((service) => service.serviceId === occurrence.serviceId)
                    ?.defaultPlanTemplateId?.trim();
                  if (!defaultId) return "No default template";
                  const resolved = templates.find((template) => template.templateId === defaultId);
                  return resolved?.name || "Unavailable default";
                }))];
                return (
                  <Checkbox
                    key={row.key}
                    label={(
                      <span className="block min-w-0 py-1">
                        <span className="block truncate font-medium">{row.name}</span>
                        <span className="block text-xs text-gray-400">
                          {row.occurrences.length} {row.occurrences.length === 1 ? "occurrence" : "occurrences"}
                          {bulkPlanStatusLoading ? " · checking plans" : planStatusError ? " · plan status unavailable" : ` · ${rowUnplannedCount} unplanned`}
                        </span>
                        <span className="block truncate text-xs text-gray-400">
                          {bulkTemplatesReady ? rowDefaults.join(", ") : "Assigned defaults are being checked"}
                        </span>
                      </span>
                    )}
                    checked={bulkRowKeys.includes(row.key)}
                    disabled={bulkApplying}
                    onCheckedChange={() => setBulkRowKeys((current) =>
                      current.includes(row.key)
                        ? current.filter((key) => key !== row.key)
                        : [...current, row.key],
                    )}
                  />
                );
              }) : (
                <p className="px-2 py-3 text-sm text-gray-400">No active services have occurrences in this date range.</p>
              )}
            </div>
          </fieldset>
          <section className="rounded-md border border-gray-700 bg-gray-950/60 p-3" aria-live="polite">
            <p className="font-semibold text-white">New plans to create: {bulkApplyEligibleCount}</p>
            {bulkPlanStatusLoading ? (
              <p className="mt-1 text-sm text-gray-300">Checking existing plans…</p>
            ) : planStatusError ? (
              <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-amber-200">
                <span role="alert">Could not check existing plans. Creation is paused until plan status is available.</span>
                <Button variant="textLink" disabled={bulkApplying} onClick={retryPlanStatus}>Retry plan check</Button>
              </div>
            ) : (
              <p className="mt-1 text-sm text-gray-300">Existing plans skipped: {bulkPreview.existing}</p>
            )}
            {bulkTemplateMode === "defaults" && bulkTemplatesReady && bulkPreview.noDefault + bulkPreview.unavailableDefault > 0 ? (
              <p className="mt-1 text-sm text-gray-300">
                Dates skipped because of missing or unavailable defaults: {bulkPreview.noDefault + bulkPreview.unavailableDefault}
              </p>
            ) : null}
            <p className="mt-2 text-sm font-medium text-gray-200">Existing plans will not be changed.</p>
            {bulkTargetLimitExceeded ? (
              <p role="alert" className="mt-2 text-sm text-amber-200">
                This selection has {bulkApplyEligibleCount} eligible plans; the limit is 100. Narrow the date range or service selection.
              </p>
            ) : null}
          </section>
          {!templatesLoaded && templatesLoading ? (
            <p role="status" className="text-sm text-gray-300">Loading service plan templates…</p>
          ) : null}
          {templatesError ? (
            <div className="flex flex-wrap items-center gap-2 text-sm text-amber-200">
              <span role="alert">Could not load service plan templates. Retry to check defaults and continue.</span>
              <Button variant="textLink" disabled={bulkApplying || templatesLoading} onClick={() => { void refreshTemplates().catch(() => undefined); }}>
                Retry template loading
              </Button>
            </div>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="tertiary" disabled={bulkApplying} onClick={() => setBulkApplyOpen(false)}>Cancel</Button>
            <Button
              variant="cta"
              svg={FilePlus}
              iconSize="sm"
              isLoading={bulkApplying}
              disabled={bulkApplying || bulkPlanStatusLoading || planStatusError || !bulkTemplatesReady || !bulkRowKeys.length || (bulkTemplateMode === "specific" && !bulkTemplate) || bulkApplyEligibleCount === 0 || bulkTargetLimitExceeded}
              onClick={() => void applyBulkTemplate()}
            >
              {bulkApplying ? "Creating…" : !bulkCalculationReady ? "Checking…" : `Create ${bulkApplyEligibleCount} ${bulkApplyEligibleCount === 1 ? "plan" : "plans"}`}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};

const storedOccurrencePlanKey = (occurrence: TeamScheduleOccurrence) => {
  if (occurrence.logicalOccurrenceId) return occurrence.logicalOccurrenceId;
  if (!occurrence.serviceDate) return "";
  return occurrence.groupId
    ? `group:${occurrence.groupId}@${occurrence.serviceDate}`
    : `${occurrence.serviceId}@${occurrence.serviceDate}`;
};

const SavedServicePlansDuringTimeZoneLoad = ({
  selectedPlanKey,
  onSelectPlan,
  onBack,
}: {
  selectedPlanKey: string | null;
  onSelectPlan: (planKey: string) => void;
  onBack: () => void;
}) => {
  const { churchId, canEditServices } = useContext(GlobalInfoContext) || {};
  const { pageData, templates: templateResource } = useTeamsPage();
  const [requestVersion, setRequestVersion] = useState(0);
  const [plansState, setPlansState] = useState<{
    churchId: string;
    plans: ServicePlanSummary[];
    loading: boolean;
    error: string;
  } | null>(null);
  const currentPlansState = plansState?.churchId === churchId ? plansState : null;
  const plans = currentPlansState?.plans || [];
  const loading = !currentPlansState || currentPlansState.loading;
  const error = currentPlansState?.error || "";

  useEffect(() => {
    if (!churchId) {
      setPlansState(null);
      return undefined;
    }
    let active = true;
    setPlansState({ churchId, plans: [], loading: true, error: "" });
    listServicePlans(churchId)
      .then((result) => {
        if (active) setPlansState({ churchId, plans: result.servicePlans, loading: false, error: "" });
      })
      .catch((loadError: unknown) => {
        if (active) setPlansState({
          churchId,
          plans: [],
          loading: false,
          error: loadError instanceof Error ? loadError.message : "Could not load saved service plans.",
        });
      });
    return () => { active = false; };
  }, [churchId, requestVersion]);

  const selectedPlan = selectedPlanKey
    ? plans.find((plan) => plan.planKey === selectedPlanKey) || null
    : null;
  const selectedOccurrence = useMemo(() => {
    if (!selectedPlan) return null;
    const storedOccurrence = pageData.schedules
      .flatMap((schedule) => schedule.occurrences || [])
      .find((occurrence) => storedOccurrencePlanKey(occurrence) === selectedPlan.planKey);
    const serviceId = selectedPlan.serviceId || storedOccurrence?.serviceId || selectedPlan.serviceIds?.[0] || "";
    const service = pageData.services.find((candidate) => candidate.serviceId === serviceId);
    if (!service) return null;
    const dateFromKey = selectedPlan.planKey.match(/@(\d{4}-\d{2}-\d{2})$/)?.[1] || "";
    const date = selectedPlan.date || storedOccurrence?.serviceDate || dateFromKey;
    if (!storedOccurrence && !date) return null;
    return {
      service,
      occurrence: {
        ...(storedOccurrence || {}),
        occurrenceId: storedOccurrence?.occurrenceId || selectedPlan.planKey,
        logicalOccurrenceId: selectedPlan.planKey,
        serviceId,
        serviceIds: selectedPlan.serviceIds || storedOccurrence?.serviceIds || [serviceId],
        ...(selectedPlan.groupId || storedOccurrence?.groupId
          ? { groupId: selectedPlan.groupId || storedOccurrence?.groupId }
          : {}),
        name: selectedPlan.name || storedOccurrence?.name || service.name,
        startsAt: selectedPlan.startsAt || storedOccurrence?.startsAt || "",
        ...(date ? { serviceDate: date } : {}),
      } satisfies TeamScheduleOccurrence,
    };
  }, [pageData.schedules, pageData.services, selectedPlan]);

  if (selectedPlan && selectedOccurrence) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <ChurchServiceTimeZoneNotice area="Service Plans" />
        <ServicePlanEditor
          service={selectedOccurrence.service}
          occurrence={selectedOccurrence.occurrence}
          members={pageData.members}
          positions={pageData.positions}
          teams={pageData.teams}
          canEdit={Boolean(canEditServices)}
          templateResource={templateResource}
          showSummary={false}
          backLabel="Back to saved plans"
          onBack={onBack}
        />
      </div>
    );
  }

  return (
    <main data-mobile-header-scroll-owner="page" className="scrollbar-variable flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      <ChurchServiceTimeZoneNotice area="Service Plans" />
      <section aria-label="Saved service plans" className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold text-white">Saved plans</h2>
          <p className="mt-1 text-sm text-gray-300">
            {selectedPlanKey
              ? "Opening this service plan..."
              : "You can review saved plans while date-based service navigation is unavailable."}
          </p>
        </div>
        {loading ? <p role="status" className="text-sm text-gray-300">Loading saved plans…</p> : null}
        {error ? (
          <div role="alert" className="space-y-2 text-sm text-amber-100">
            <p>{error}</p>
            <Button variant="secondary" onClick={() => setRequestVersion((value) => value + 1)}>
              Try again
            </Button>
          </div>
        ) : null}
        {!loading && !error && plans.length === 0 ? (
          <p className="text-sm text-gray-300">No saved plans yet.</p>
        ) : null}
        {plans.length > 0 ? (
          <ul className="space-y-2" aria-label="Existing plans">
            {plans.map((plan) => {
              const occurrence = pageData.schedules
                .flatMap((schedule) => schedule.occurrences || [])
                .find((candidate) => storedOccurrencePlanKey(candidate) === plan.planKey);
              const serviceId = plan.serviceId || occurrence?.serviceId || plan.serviceIds?.[0] || "";
              const service = pageData.services.find((candidate) => candidate.serviceId === serviceId);
              const date = plan.date || occurrence?.serviceDate || plan.planKey.match(/@(\d{4}-\d{2}-\d{2})$/)?.[1] || "";
              const canOpen = Boolean(service && date);
              return (
                <li key={plan.planKey}>
                  <Button
                    type="button"
                    variant="tertiary"
                    className="w-full justify-between border border-gray-700 bg-gray-950/70 text-left"
                    disabled={!canOpen}
                    onClick={() => onSelectPlan(plan.planKey)}
                  >
                    <span className="min-w-0 truncate">{plan.name || service?.name || "Saved service plan"}</span>
                    <span className="ml-3 shrink-0 text-xs text-gray-400">{date || "Date unavailable"}</span>
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : null}
        {!loading && plans.some((plan) => !plan.date) ? (
          <p className="text-sm text-gray-400">
            A saved plan without a stored service date can’t be opened until the church time zone loads.
          </p>
        ) : null}
      </section>
    </main>
  );
};

const TeamsPlansPage = () => {
  const { churchId } = useContext(GlobalInfoContext) || {};
  const { timeZone, isConfigured } = useChurchServiceTimeZone();
  const serviceTimeZone = isConfigured ? timeZone : null;
  const location = useLocation();
  const navigate = useNavigate();
  const [selectedSavedPlan, setSelectedSavedPlan] = useState<{
    churchId: string;
    planKey: string;
  } | null>(null);
  const requestedPlan = (location.state as {
    openServicePlan?: { churchId?: unknown; planKey?: unknown };
  } | null)?.openServicePlan;
  useEffect(() => {
    if (!churchId || !requestedPlan || typeof requestedPlan.planKey !== "string") return;
    if (requestedPlan.churchId === churchId) {
      setSelectedSavedPlan({ churchId, planKey: requestedPlan.planKey });
    }
    navigate(`${location.pathname}${location.search}${location.hash}`, {
      replace: true,
      state: null,
    });
  }, [churchId, location.hash, location.key, location.pathname, location.search, navigate, requestedPlan]);
  const selectedPlanKey = churchId && selectedSavedPlan?.churchId === churchId
    ? selectedSavedPlan.planKey
    : null;

  if (serviceTimeZone && !selectedPlanKey) return <TeamsPlansCalendarPage />;

  return (
    <SavedServicePlansDuringTimeZoneLoad
      selectedPlanKey={selectedPlanKey}
      onSelectPlan={(planKey) => setSelectedSavedPlan({ churchId: churchId || "", planKey })}
      onBack={() => setSelectedSavedPlan(null)}
    />
  );
};

export default TeamsPlansPage;
