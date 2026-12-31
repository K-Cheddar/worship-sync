import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowUpRight, ClipboardCheck, ClipboardList, Grid2X2, LoaderCircle, Pencil } from "lucide-react";
import { getMyTeamAssignments, getServicePlanViewer, listServicePlans, respondToMyAssignment } from "../../api/auth";
import type { MyScheduleOccurrence, MyScheduleServing } from "../../api/auth";
import type { ServicePlanSummary } from "../../types/servicePlan";
import type { TeamScheduleOccurrence } from "../../api/authTypes";
import AssignmentResponseRow from "../../components/AssignmentResponseRow";
import AssignmentResponseRecovery from "../../components/AssignmentResponseRecovery";
import Button from "../../components/Button/Button";
import FeatureHint from "../../components/FeatureHint/FeatureHint";
import { GlobalInfoContext } from "../../context/globalInfo";
import { useChurchServiceTimeZone } from "../../context/churchServiceTimeZone";
import { useSelector } from "../../hooks";
import {
  selectControllerProfiles,
  selectControllerProfilesChurchId,
  selectControllerProfilesLoaded,
} from "../../store/controllerProfilesSlice";
import type { ServiceTime } from "../../types";
import { getCurrentServiceResolutionRecheckAtMs } from "../../utils/currentServiceResolution";
import { listCurrentServiceOccurrences } from "../../utils/currentServiceResolution";
import { getPlatformCapabilities } from "../../utils/platformCapabilities";
import { isNavigationPathEligible } from "../../utils/navigationEligibility";
import { serverDate } from "../../utils/serverTime";
import { getMyAssignmentIdentityKey } from "../../utils/myAssignmentIdentity";
import {
  useMyAssignmentResponses,
  getMyAssignmentResponseOwnerKey,
  type AssignmentResponseAttempt,
  type AssignmentResponseVerification,
} from "../../hooks/useMyAssignmentResponses";
import {
  formatHomeServiceDate,
  formatHomeServiceTime,
  getAdditionalHomeAssignments,
  getHomePendingAssignmentKeys,
  getCurrentServiceCandidate,
  getCurrentServiceWorkspaceCandidate,
  getHomeServiceAssignments,
  getHomeDashboardOwnerKey,
  getPlanForOccurrence,
  getUpcomingServicePlan,
  getUpcomingScheduledService,
  type HomeAssignmentRow,
  isServicePlanMarkedLive,
} from "./homeDashboard";
import {
  getHomeShortcutCatalog,
  getRecommendedHomeShortcutIds,
  getHomeShortcutTitle,
  HOME_SHORTCUT_MAX_LIMIT,
  type HomeShortcutCatalogEntry,
} from "./homeShortcutCatalog";
import {
  getHomeShortcutPreferenceKey,
  HOME_PREFERENCES_CHANGED_EVENT,
  readHomeNavigationPreference,
  readHomeShortcutPreference,
  acknowledgeHomeFeatureHint,
  hasAcknowledgedHomeFeatureHint,
  writeHomePreferences,
} from "./homeShortcutPreference";
import { mergeShortcutSelectionPreservingHidden } from "./homeShortcutPreferences";
import HomeShortcutCustomizationDialog from "./HomeShortcutCustomizationDialog";
import { HomeNavigationIcon } from "./HomeNavigation";
import { PendingNavigationLink } from "../../hooks/usePendingRouteNavigation";
import { getRecommendedPrimaryNavigationIds } from "../../utils/primaryNavigation";
import { resolveOccurrenceServiceDate } from "../../utils/teamScheduleOccurrences";

type RequestState<T> = {
  ownerKey: string;
  status: "loading" | "ready" | "error";
  value?: T;
};

const EMPTY_SERVICES: ServiceTime[] = [];
const HOME_ASSIGNMENT_ROW_LIMIT = 3;
const HOME_CUSTOMIZATION_FEATURE_ID = "home-customization-v1";

type ShortcutSlot = { id: string; entry: HomeShortcutCatalogEntry } | { id: string; loading: true };

const firstNameFromDisplay = (displayName?: string) => {
  const name = displayName?.trim();
  if (!name || name.includes("@")) return "";
  return name.split(/\s+/)[0] ?? "";
};

const getGreeting = (sessionKind?: string | null, loginState?: string | null, user?: string, operatorName?: string) => {
  if (loginState === "guest") return "Welcome to the demo";
  if (sessionKind === "workstation") {
    return operatorName?.trim() ? `Welcome, ${operatorName.trim()}` : "Shared workstation";
  }
  const firstName = firstNameFromDisplay(user);
  return firstName ? `Welcome, ${firstName}` : "Welcome";
};

const scheduleLabel = (occurrence: TeamScheduleOccurrence | MyScheduleOccurrence, timeZone?: string | null) => {
  const startsAt = occurrence.startsAt;
  const date = resolveOccurrenceServiceDate({
    occurrenceId: occurrence.occurrenceId,
    logicalOccurrenceId: occurrence.logicalOccurrenceId,
    originalServiceDate: occurrence.originalServiceDate,
    serviceDate: "date" in occurrence ? occurrence.date : occurrence.serviceDate,
    startsAt,
  }, timeZone || "UTC");
  const dateLabel = date ? formatHomeServiceDate(date) : "Date to be confirmed";
  const time = timeZone ? formatHomeServiceTime(startsAt, timeZone) : "";
  return `${dateLabel}${time ? ` · ${time}` : ""}`;
};

const ShortcutTile = ({ entry }: { entry: HomeShortcutCatalogEntry }) => (
  <PendingNavigationLink
    to={entry.to}
    data-shortcut-id={entry.id}
    pendingLabel={getHomeShortcutTitle(entry)}
    className="flex min-h-[48px] min-w-0 items-center gap-[8px] rounded-xl border border-gray-700 bg-gray-900/65 px-[12px] py-2 text-left text-sm font-semibold text-white transition-colors hover:border-gray-600 hover:bg-gray-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 min-[1024px]:min-h-[44px] min-[1024px]:py-1.5"
  >
    {(isPending) => (
      <>
        {isPending ? (
          <span aria-hidden className="flex size-[32px] shrink-0 items-center justify-center">
            <LoaderCircle className="size-[20px] shrink-0 animate-spin" />
          </span>
        ) : (
          <HomeNavigationIcon
            icon={entry.icon}
            iconRef={entry.iconRef}
            iconColorClass={entry.iconColorClass}
            className="flex size-[32px] shrink-0 items-center justify-center"
            size="md"
          />
        )}
        <span className="min-w-0 flex-1 break-words leading-snug">{getHomeShortcutTitle(entry)}</span>
      </>
    )}
  </PendingNavigationLink>
);

const HomeServiceCard = ({
  title,
  label,
  occurrence,
  assignments,
  plan,
  timeZone,
  churchId,
  workspaceEligible,
  viewerEligible,
  live = false,
  noPlan = false,
  planStatus,
  responseAttempts,
  onRespond,
  onRetryResponse,
}: {
  title: string;
  label: string;
  occurrence: TeamScheduleOccurrence | MyScheduleOccurrence;
  assignments?: HomeAssignmentRow[];
  plan?: ServicePlanSummary | null;
  timeZone?: string | null;
  churchId: string;
  workspaceEligible: boolean;
  viewerEligible: boolean;
  live?: boolean;
  noPlan?: boolean;
  planStatus?: "loading" | "error";
  responseAttempts: Map<string, AssignmentResponseAttempt>;
  onRespond: (occurrenceId: string, slot: MyScheduleOccurrence["serving"][number], response: "accepted" | "declined", occurrence?: { date?: string; name?: string }) => Promise<boolean>;
  onRetryResponse: (occurrenceId: string, slot: MyScheduleOccurrence["serving"][number]) => Promise<boolean>;
}) => {
  const headingId = useId();
  const dateTime = scheduleLabel(occurrence, timeZone);
  const assignedRows = assignments ?? [];
  const planTo = plan && churchId
    ? "/teams-and-services/services"
    : null;
  const planState = plan && churchId ? { openServicePlan: { churchId, planKey: plan.planKey } } : undefined;
  const firstAssignment = assignedRows[0];
  const assignmentScheduleId = firstAssignment?.slots[0]?.scheduleId;
  const assignmentState = firstAssignment ? {
    openOccurrenceId: firstAssignment.occurrence.occurrenceId,
    ...(assignmentScheduleId ? { openScheduleId: assignmentScheduleId } : {}),
  } : undefined;

  return (
    <section
      className={`rounded-xl border p-3 ${live ? "border-emerald-400/30 bg-emerald-500/[0.06]" : "border-gray-700 bg-gray-900/45"}`}
      aria-labelledby={headingId}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <p className={`text-xs font-semibold uppercase tracking-wide ${live ? "text-emerald-200" : "text-cyan-100"}`}>{label}</p>
          <h2 id={headingId} className="mt-0.5 break-words text-base font-semibold text-white">{title}</h2>
          <p className="mt-0.5 text-sm text-gray-300">{dateTime}</p>
        </div>
      <div className="flex w-full flex-wrap gap-2 min-[1024px]:w-auto min-[1024px]:justify-start">
          {live ? (
            workspaceEligible ? <Button component="link" pendingNavigation pendingLabel={`Open Workspace for ${title}`} to="/current-service" variant="primary" className="relative min-h-[44px] px-3 py-1 text-sm min-[1024px]:min-h-[32px] min-[1024px]:flex-none">Open Workspace</Button>
              : viewerEligible ? <Button component="link" pendingNavigation pendingLabel={`Open Viewer for ${title}`} to="/current-service/view" variant="primary" className="relative min-h-[44px] px-3 py-1 text-sm min-[1024px]:min-h-[32px] min-[1024px]:flex-none">Open Viewer</Button>
                : null
          ) : planTo ? (
            <Button component="link" pendingNavigation pendingLabel={`Open plan for ${title}`} to={planTo} state={planState} variant="secondary" svg={ClipboardList} className="home-service-action flex-1 justify-center px-3 py-1 text-sm min-[1024px]:flex-none">Open plan</Button>
          ) : null}
          {firstAssignment ? <Button component="link" pendingNavigation pendingLabel={`My assignment for ${title}`} to="/my-schedule" state={assignmentState} variant="tertiary" svg={ClipboardCheck} className="home-service-action flex-1 justify-center px-3 py-1 text-sm min-[1024px]:flex-none">My assignment</Button> : null}
        </div>
      </div>
      {assignedRows.length ? (
        <div className="mt-3 border-t border-white/10 pt-2.5">
          <p className="text-xs font-semibold text-gray-200">Your responsibilities</p>
          <div className="mt-1 space-y-1">
            {assignedRows.flatMap(({ occurrence: assignmentOccurrence, slots }) => slots.map((slot) => {
              const responseAttempt = responseAttempts.get(getMyAssignmentIdentityKey(assignmentOccurrence.occurrenceId, slot));
              return (
                <AssignmentResponseRow
                  key={getMyAssignmentIdentityKey(assignmentOccurrence.occurrenceId, slot)}
                  slot={slot}
                  compact
                  disabled={responseAttempt?.status === "saving" || responseAttempt?.status === "checking"}
                  contextLabel={`${assignmentOccurrence.name || title}, ${scheduleLabel(assignmentOccurrence, timeZone)}`}
                  responseAttempt={responseAttempt}
                  onRespond={(selectedSlot, response) => onRespond(assignmentOccurrence.occurrenceId, selectedSlot, response, { date: assignmentOccurrence.date, name: assignmentOccurrence.name || title })}
                  onRetryResponse={() => onRetryResponse(assignmentOccurrence.occurrenceId, slot)}
                />
              );
            }))}
          </div>
        </div>
      ) : null}
      {planStatus === "loading" && !live ? <p role="status" className="mt-2 text-xs text-gray-400">Checking plan details…</p> : null}
      {planStatus === "error" && !live ? <p role="status" className="mt-2 text-xs text-amber-200">Plan details are temporarily unavailable.</p> : null}
      {noPlan && !live ? <p className="mt-2 text-xs text-gray-400">No service plan has been saved for this service yet.</p> : null}
    </section>
  );
};

const HomeAssignmentSummaryRow = ({
  row,
  timeZone,
  responseAttempts,
  onRespond,
  onRetryResponse,
}: {
  row: HomeAssignmentRow;
  timeZone?: string | null;
  responseAttempts: Map<string, AssignmentResponseAttempt>;
  onRespond: (occurrenceId: string, slot: MyScheduleOccurrence["serving"][number], response: "accepted" | "declined", occurrence?: { date?: string; name?: string }) => Promise<boolean>;
  onRetryResponse: (occurrenceId: string, slot: MyScheduleOccurrence["serving"][number]) => Promise<boolean>;
}) => {
  const { occurrence, slots } = row;
  const assignmentScheduleId = slots[0]?.scheduleId;
  const assignmentState = {
    openOccurrenceId: occurrence.occurrenceId,
    ...(assignmentScheduleId ? { openScheduleId: assignmentScheduleId } : {}),
  };
  const title = occurrence.name || "Scheduled service";

  return (
    <article className="rounded-lg border border-gray-700/80 bg-gray-900/35 px-2.5 py-2">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-cyan-100">Upcoming assignment</p>
          <PendingNavigationLink
            to="/my-schedule"
            state={assignmentState}
            pendingLabel={`My assignment for ${title}`}
            aria-label={`Open ${title} in My Schedule`}
            className="mt-0.5 inline-flex min-h-8 max-w-full items-center text-sm font-semibold text-white underline decoration-gray-500 underline-offset-2 hover:decoration-cyan-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 max-[1023px]:min-h-[44px]"
          >
            {(isPending) => <>{isPending ? <LoaderCircle aria-hidden className="mr-1.5 size-3.5 animate-spin" /> : null}<span className="break-words">{title}</span></>}
          </PendingNavigationLink>
          <p className="text-xs text-gray-300">{scheduleLabel(occurrence, timeZone)}</p>
        </div>
      </div>
      <div className="mt-1 space-y-1">
        {slots.map((slot) => {
          const responseAttempt = responseAttempts.get(getMyAssignmentIdentityKey(occurrence.occurrenceId, slot));
          return (
            <AssignmentResponseRow
              key={getMyAssignmentIdentityKey(occurrence.occurrenceId, slot)}
              slot={slot}
              compact
              disabled={responseAttempt?.status === "saving" || responseAttempt?.status === "checking"}
              contextLabel={`${title}, ${scheduleLabel(occurrence, timeZone)}`}
              responseAttempt={responseAttempt}
              onRespond={(selectedSlot, response) => onRespond(occurrence.occurrenceId, selectedSlot, response, { date: occurrence.date, name: title })}
              onRetryResponse={() => onRetryResponse(occurrence.occurrenceId, slot)}
            />
          );
        })}
      </div>
    </article>
  );
};

const PersonalizedHomeDashboard = ({ platformNoticeMessage }: { platformNoticeMessage?: string | null }) => {
  const info = useContext(GlobalInfoContext);
  const { status: timeZoneStatus, timeZone: contextTimeZone } = useChurchServiceTimeZone();
  const churchId = info?.churchId ?? "";
  const accessContext = useMemo(() => info ?? {}, [info]);
  const capabilities = getPlatformCapabilities();
  const controllerProfiles = useSelector(selectControllerProfiles);
  const controllerProfilesLoaded = useSelector(selectControllerProfilesLoaded);
  const controllerProfilesChurchId = useSelector(selectControllerProfilesChurchId);
  const services = useSelector((state) => state?.undoable?.present?.serviceTimes?.list ?? EMPTY_SERVICES);
  const servicesInitialized = useSelector((state) => state?.undoable?.present?.serviceTimes?.isInitialized ?? false);
  const canViewServiceDirectory = isNavigationPathEligible("/teams-and-services/services", accessContext, capabilities);
  const canViewSchedule = isNavigationPathEligible("/my-schedule", accessContext, capabilities);
  const canViewWorkspace = isNavigationPathEligible("/current-service", accessContext, capabilities);
  const canViewServiceViewer = isNavigationPathEligible("/current-service/view", accessContext, capabilities);
  const controllerRegistryReady = !capabilities.presentationController || (
    controllerProfilesLoaded && Boolean(churchId) && controllerProfilesChurchId === churchId
  );
  const catalog = useMemo(() => getHomeShortcutCatalog(accessContext, capabilities, {
    controllerProfiles,
    controllerProfilesReady: controllerRegistryReady,
  }).filter((entry) => entry.includeInQuickAccess), [
    accessContext, capabilities, controllerProfiles, controllerRegistryReady,
  ]);
  const recommendedIds = useMemo(
    () => getRecommendedHomeShortcutIds(accessContext, catalog),
    [accessContext, catalog],
  );
  const identity = useMemo(() => ({
    loginState: info?.loginState,
    sessionKind: info?.sessionKind,
    churchId: info?.churchId,
    userId: info?.userId,
    hostId: info?.hostId,
  }), [
    info?.churchId, info?.hostId, info?.loginState, info?.sessionKind, info?.userId,
  ]);
  const preferenceKey = getHomeShortcutPreferenceKey(identity);
  const preference = readHomeShortcutPreference(identity);
  const navigationPreference = readHomeNavigationPreference(identity);
  const selectedIds = preference.initialized ? preference.selectedIds : recommendedIds;
  const navigationCatalog = catalog.filter((entry) => entry.includeInPrimaryNavigation);
  const recommendedNavigationIds = useMemo(
    () => getRecommendedPrimaryNavigationIds(accessContext, capabilities, catalog),
    [accessContext, capabilities, catalog],
  );
  const selectedNavigationIds = navigationPreference.initialized
    ? navigationPreference.selectedIds
    : recommendedNavigationIds;
  const catalogById = useMemo(() => new Map(catalog.map((entry) => [entry.id, entry])), [catalog]);
  const selectedShortcutSlots = selectedIds.flatMap<ShortcutSlot>((id) => {
    const entry = catalogById.get(id);
    if (entry) return [{ id, entry }];
    if (id.startsWith("controller:") && !controllerRegistryReady) return [{ id, loading: true as const }];
    return [];
  });
  const hiddenPreferenceIds = selectedIds.filter((id) => !catalogById.has(id));
  const controllerShortcutsLoading = !controllerRegistryReady && info?.sessionKind === "workstation" &&
    !preference.initialized && recommendedIds.length === 0;
  const customizeButtonRef = useRef<HTMLButtonElement | HTMLAnchorElement>(null);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const acknowledgedHintOwnersRef = useRef(new Set<string>());
  const [plansState, setPlansState] = useState<RequestState<ServicePlanSummary[]> | null>(null);
  const [assignmentsState, setAssignmentsState] = useState<RequestState<{
    occurrences: MyScheduleOccurrence[];
    serviceTimeZone?: string;
    pendingPriorityKeys: ReadonlySet<string>;
  }> | null>(null);
  const [liveState, setLiveState] = useState<{ ownerKey: string; planKey: string; live: boolean; unavailable: boolean } | null>(null);
  const [serviceClockRevision, setServiceClockRevision] = useState(0);
  const dashboardOwnerKey = getHomeDashboardOwnerKey({
    loginState: info?.loginState,
    sessionKind: info?.sessionKind,
    churchId,
    userId: info?.userId,
    hostId: info?.hostId,
    database: info?.database,
    role: info?.role,
    access: info?.access,
    controllerAccess: info?.controllerAccess,
    canViewTeams: info?.canViewTeams,
    canViewServices: info?.canViewServices,
    canEditServices: info?.canEditServices,
    permissions: info?.permissions,
  });
  const dashboardOwnerKeyRef = useRef(dashboardOwnerKey);
  dashboardOwnerKeyRef.current = dashboardOwnerKey;
  const responseOwnerKey = getMyAssignmentResponseOwnerKey(churchId, info?.userId || "");

  const applyAssignmentReadback = useCallback((
    occurrenceId: string,
    slot: MyScheduleServing,
    response: "pending" | "accepted" | "declined",
    detail?: MyScheduleOccurrence,
  ) => {
    const assignmentKey = getMyAssignmentIdentityKey(occurrenceId, slot);
    setAssignmentsState((current) => {
      if (current?.ownerKey !== dashboardOwnerKey || current.status !== "ready" || !current.value) return current;
      const existingOccurrence = current.value.occurrences.find((item) => item.occurrenceId === occurrenceId);
      const readbackOccurrence = detail?.occurrenceId === occurrenceId ? detail : existingOccurrence;
      if (!existingOccurrence && !readbackOccurrence) return current;
      let found = false;
      const serving = (existingOccurrence?.serving ?? []).map((person) => {
        if (getMyAssignmentIdentityKey(occurrenceId, person) !== assignmentKey) return person;
        found = true;
        return { ...person, response };
      });
      if (!found) {
        const verifiedSlot = readbackOccurrence?.serving.find((person) =>
          person.isMe && person.isPrimary && getMyAssignmentIdentityKey(occurrenceId, person) === assignmentKey,
        );
        if (verifiedSlot) serving.push({ ...verifiedSlot, response });
      }
      const nextOccurrence = { ...(existingOccurrence ?? readbackOccurrence!), serving };
      const occurrences = existingOccurrence
        ? current.value.occurrences.map((item) => item.occurrenceId === occurrenceId ? nextOccurrence : item)
        : [...current.value.occurrences, nextOccurrence];
      return { ...current, value: { ...current.value, occurrences } };
    });
  }, [dashboardOwnerKey]);

  const reconcileHomeAssignmentResponse = useCallback(async (
    occurrenceId: string,
    slot: MyScheduleServing,
    response: "accepted" | "declined",
  ): Promise<AssignmentResponseVerification> => {
    const result = await getMyTeamAssignments(churchId, {
      occurrenceId,
      scheduleId: slot.scheduleId,
      verificationCellKey: slot.columnKey,
      summary: true,
    });
    const verification = result.assignmentVerification;
    if (verification?.status === "assigned" && verification.response &&
        (!verification.scheduleId || verification.scheduleId === slot.scheduleId)) {
      const detail = result.occurrences.find((item) => item.occurrenceId === occurrenceId);
      const exactSlot = detail?.serving.find((person) =>
        person.isMe && person.isPrimary && person.scheduleId === slot.scheduleId && person.columnKey === slot.columnKey,
      );
      if (exactSlot) {
        return {
          status: verification.response === response ? "requested" : "different",
          currentResponse: verification.response,
          detail,
        };
      }
    }
    if (verification?.status === "removed" || verification?.status === "reassigned") return { status: verification.status };
    return { status: "unavailable" };
  }, [churchId]);

  const submitAssignmentResponse = useCallback((payload: {
    scheduleId: string;
    occurrenceId: string;
    cellKey: string;
    response: "accepted" | "declined";
  }) => respondToMyAssignment(churchId, payload), [churchId]);

  const refreshCurrentAssignments = useCallback(async () => {
    const requestOwnerKey = dashboardOwnerKey;
    const response = await getMyTeamAssignments(churchId, { upcoming: true, summary: true });
    if (!response.success || dashboardOwnerKeyRef.current !== requestOwnerKey) return false;
    setAssignmentsState((current) => current?.ownerKey === requestOwnerKey
      ? {
        ownerKey: requestOwnerKey,
        status: "ready",
        value: {
          occurrences: response.occurrences,
          serviceTimeZone: response.serviceTimeZone,
          pendingPriorityKeys: getHomePendingAssignmentKeys(response.occurrences),
        },
      }
      : current);
    return true;
  }, [churchId, dashboardOwnerKey]);

  const {
    responseAttempts,
    respondToAssignment,
    retryResponseRefresh,
  } = useMyAssignmentResponses({
    ownerKey: responseOwnerKey,
    churchId,
    respond: submitAssignmentResponse,
    reconcile: reconcileHomeAssignmentResponse,
    onReadback: applyAssignmentReadback,
    refreshCurrent: refreshCurrentAssignments,
  });

  useEffect(() => {
    if (!canViewServiceDirectory || !churchId) {
      setPlansState(null);
      return undefined;
    }
    let cancelled = false;
    setPlansState((current) => current?.ownerKey === dashboardOwnerKey ? current : { ownerKey: dashboardOwnerKey, status: "loading" });
    void listServicePlans(churchId).then((response) => {
      if (!cancelled) setPlansState({ ownerKey: dashboardOwnerKey, status: "ready", value: response.servicePlans });
    }).catch(() => {
      if (!cancelled) setPlansState({ ownerKey: dashboardOwnerKey, status: "error" });
    });
    return () => { cancelled = true; };
  }, [canViewServiceDirectory, churchId, dashboardOwnerKey]);

  useEffect(() => {
    if (!canViewSchedule || !churchId || !capabilities.scheduling) {
      setAssignmentsState(null);
      return undefined;
    }
    let cancelled = false;
    setAssignmentsState((current) => current?.ownerKey === dashboardOwnerKey ? current : { ownerKey: dashboardOwnerKey, status: "loading" });
    void getMyTeamAssignments(churchId, { upcoming: true, summary: true }).then((response) => {
      if (!cancelled) setAssignmentsState({
        ownerKey: dashboardOwnerKey,
        status: "ready",
        value: {
          occurrences: response.occurrences,
          serviceTimeZone: response.serviceTimeZone,
          pendingPriorityKeys: getHomePendingAssignmentKeys(response.occurrences),
        },
      });
    }).catch(() => {
      if (!cancelled) setAssignmentsState({ ownerKey: dashboardOwnerKey, status: "error" });
    });
    return () => { cancelled = true; };
  }, [capabilities.scheduling, canViewSchedule, churchId, dashboardOwnerKey]);

  const timeZone = timeZoneStatus === "ready" ? contextTimeZone || "UTC" : "";
  const now = serverDate();
  const scheduledService = timeZone && servicesInitialized && canViewServiceDirectory
    ? getUpcomingScheduledService(services, now, timeZone)
    : null;
  const activeCandidate = timeZone && servicesInitialized && canViewServiceDirectory
    ? getCurrentServiceCandidate(services, now, timeZone)
    : null;
  const workspaceCandidate = timeZone && servicesInitialized && canViewServiceDirectory
    ? getCurrentServiceWorkspaceCandidate(services, now, timeZone)
    : null;
  const workspaceMatchesActiveService = Boolean(
    activeCandidate && workspaceCandidate?.occurrenceId === activeCandidate.occurrenceId,
  );
  const plans = plansState?.ownerKey === dashboardOwnerKey && plansState.status === "ready" ? plansState.value ?? [] : [];
  const activePlan = activeCandidate ? getPlanForOccurrence(plans, activeCandidate) : null;
  const upcomingPlan = scheduledService ? getPlanForOccurrence(plans, scheduledService) : null;
  const futurePlanFallback = !scheduledService && timeZone && plansState?.status === "ready"
    ? getUpcomingServicePlan(plans, now, timeZone)
    : null;
  const currentAssignmentState = assignmentsState?.ownerKey === dashboardOwnerKey ? assignmentsState : null;
  const currentPlanState = plansState?.ownerKey === dashboardOwnerKey ? plansState : null;

  useEffect(() => {
    if (!timeZone || !servicesInitialized || !canViewServiceDirectory) return undefined;
    const now = serverDate();
    const occurrences = listCurrentServiceOccurrences(services, now.getTime(), {
      lookbackDays: 2,
      lookaheadDays: 1,
      timeZone,
    });
    // Recheck once at the next service state boundary. The saved live snapshot,
    // not this clock boundary, decides whether the service is actually active.
    const future = getCurrentServiceResolutionRecheckAtMs(
      occurrences,
      now.getTime(),
      timeZone,
    );
    if (future == null || future <= now.getTime()) return undefined;
    const timer = window.setTimeout(() => setServiceClockRevision((value) => value + 1), Math.min(future - now.getTime() + 1, 2 ** 31 - 1));
    return () => window.clearTimeout(timer);
  }, [canViewServiceDirectory, services, servicesInitialized, timeZone, serviceClockRevision]);

  const activePlanKey = activePlan?.planKey ?? "";
  const activeOccurrenceId = activeCandidate?.occurrenceId ?? "";
  useEffect(() => {
    if (!activeOccurrenceId || !activePlanKey || !churchId || !canViewServiceDirectory) {
      setLiveState(null);
      return undefined;
    }
    let cancelled = false;
    setLiveState((current) => current?.ownerKey === dashboardOwnerKey && current.planKey === activePlanKey
      ? current
      : { ownerKey: dashboardOwnerKey, planKey: activePlanKey, live: false, unavailable: false });
    const load = () => void getServicePlanViewer(churchId, activePlanKey).then((response) => {
      if (!cancelled) setLiveState({
        ownerKey: dashboardOwnerKey,
        planKey: activePlanKey,
        live: isServicePlanMarkedLive(response.snapshot),
        unavailable: false,
      });
    }).catch(() => {
      if (!cancelled) setLiveState({ ownerKey: dashboardOwnerKey, planKey: activePlanKey, live: false, unavailable: true });
    });
    load();
    const refreshOnFocus = () => load();
    window.addEventListener("focus", refreshOnFocus);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", refreshOnFocus);
    };
  }, [activeOccurrenceId, activePlanKey, canViewServiceDirectory, churchId, dashboardOwnerKey]);

  const liveConfirmed = Boolean(liveState?.ownerKey === dashboardOwnerKey && liveState.planKey === activePlanKey && liveState.live);
  const serviceOccurrencesReady = Boolean(timeZone && servicesInitialized && canViewServiceDirectory);
  const scheduledServiceTitle = scheduledService?.name ?? futurePlanFallback?.name ?? "";
  const upcomingOccurrence = scheduledService ?? (futurePlanFallback ? {
    occurrenceId: futurePlanFallback.planKey,
    logicalOccurrenceId: futurePlanFallback.planKey,
    serviceId: futurePlanFallback.serviceId,
    serviceIds: futurePlanFallback.serviceIds ?? [futurePlanFallback.serviceId],
    name: futurePlanFallback.name,
    startsAt: futurePlanFallback.startsAt || `${futurePlanFallback.date}T12:00:00.000Z`,
    serviceDate: futurePlanFallback.date,
  } satisfies TeamScheduleOccurrence : null);
  const assignmentOccurrences = currentAssignmentState?.status === "ready"
    ? currentAssignmentState.value?.occurrences ?? []
    : [];
  const activeAssignments = activeCandidate ? getHomeServiceAssignments(activeCandidate, assignmentOccurrences) : [];
  const upcomingAssignments = upcomingOccurrence ? getHomeServiceAssignments(upcomingOccurrence, assignmentOccurrences) : [];
  const representedAssignmentKeys = new Set(
    [...activeAssignments, ...upcomingAssignments].flatMap((row) =>
      row.slots.map((slot) => getMyAssignmentIdentityKey(row.occurrence.occurrenceId, slot)),
    ),
  );
  const additionalAssignmentRows = getAdditionalHomeAssignments(
    assignmentOccurrences,
    representedAssignmentKeys,
    now,
    currentAssignmentState?.status === "ready" ? currentAssignmentState.value?.pendingPriorityKeys : undefined,
  );
  const visibleAssignmentRows = additionalAssignmentRows.slice(0, HOME_ASSIGNMENT_ROW_LIMIT);
  const hiddenAssignmentRows = additionalAssignmentRows.slice(HOME_ASSIGNMENT_ROW_LIMIT);
  const hiddenPendingAssignmentCount = hiddenAssignmentRows.reduce((count, row) =>
    count + row.slots.filter((slot) => slot.isPrimary && slot.response === "pending").length,
  0);
  const hiddenAssignmentCount = hiddenAssignmentRows.reduce((count, row) => count + row.slots.length, 0);
  const upcomingServicePlan = scheduledService ? upcomingPlan : futurePlanFallback;

  const canSaveShortcuts = Boolean(preferenceKey);
  const hasExplicitHomeCustomization = preference.initialized || navigationPreference.initialized;
  const hintAcknowledged = Boolean(
    info?.acknowledgedFeatureHints?.includes(HOME_CUSTOMIZATION_FEATURE_ID) ||
    hasAcknowledgedHomeFeatureHint(identity, HOME_CUSTOMIZATION_FEATURE_ID),
  );
  const featureHintEligible = Boolean(
    canSaveShortcuts &&
    info?.bootstrapStatus === "ready" &&
    controllerRegistryReady &&
    !customizeOpen &&
    !hasExplicitHomeCustomization &&
    !hintAcknowledged,
  );
  const acknowledgeCustomizationHint = () => {
    const acknowledgementOwner = identity.sessionKind === "human"
      ? identity.userId
      : preferenceKey;
    const acknowledgementKey = `${acknowledgementOwner ?? "unresolved"}:${HOME_CUSTOMIZATION_FEATURE_ID}`;
    if (acknowledgedHintOwnersRef.current.has(acknowledgementKey)) return;
    acknowledgedHintOwnersRef.current.add(acknowledgementKey);
    acknowledgeHomeFeatureHint(identity, HOME_CUSTOMIZATION_FEATURE_ID);
    void info?.acknowledgeFeatureHint?.(HOME_CUSTOMIZATION_FEATURE_ID);
  };
  const saveShortcuts = (visibleSelectedIds: string[], visibleNavigationIds: string[], resetShortcuts: boolean, resetNavigation: boolean) => {
    if (!preferenceKey) return false;
    const visibleIds = new Set(catalog.filter((entry) => entry.includeInQuickAccess).map((entry) => entry.id));
    const visibleNavigationCatalogIds = new Set(navigationCatalog.map((entry) => entry.id));
    const originalIds = preference.initialized ? preference.selectedIds : recommendedIds;
    const originalNavigationIds = navigationPreference.initialized ? navigationPreference.selectedIds : recommendedNavigationIds;
    const selected = mergeShortcutSelectionPreservingHidden(originalIds, visibleSelectedIds, visibleIds, !resetShortcuts, HOME_SHORTCUT_MAX_LIMIT);
    const selectedNavigation = mergeShortcutSelectionPreservingHidden(originalNavigationIds, visibleNavigationIds, visibleNavigationCatalogIds, !resetNavigation, 3);
    const saved = writeHomePreferences(identity, selected, selectedNavigation);
    if (saved && typeof window !== "undefined") window.dispatchEvent(new Event(HOME_PREFERENCES_CHANGED_EVENT));
    return saved;
  };

  const assignmentRequestFailed = currentAssignmentState?.status === "error";
  const occurrencePlanLoading = canViewServiceDirectory && (!currentPlanState || currentPlanState.status === "loading");
  const occurrencePlanError = currentPlanState?.status === "error";
  const upcomingServiceMissing = serviceOccurrencesReady && currentPlanState?.status === "ready" && !scheduledService && !futurePlanFallback;
  const upcomingPlanUnavailable = serviceOccurrencesReady && occurrencePlanError && !scheduledService;
  const assignmentRequestLoading = canViewSchedule && (currentAssignmentState?.status ?? "loading") === "loading";
  const desktopShortcutColumns = selectedShortcutSlots.length <= 4
    ? Math.max(1, selectedShortcutSlots.length)
    : Math.min(4, Math.ceil(selectedShortcutSlots.length / 2));

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-0 pb-4 pt-0 sm:pb-6">
      <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold leading-tight tracking-tight text-white">{getGreeting(info?.sessionKind, info?.loginState, info?.user, info?.operatorName)}</h1>
          {info?.churchName?.trim() ? <p className="mt-0.5 truncate text-sm text-gray-400">{info.churchName.trim()}</p> : null}
        </div>
      </header>
      {platformNoticeMessage ? <p role="status" className="rounded-lg border border-cyan-400/25 bg-cyan-500/5 px-3 py-2.5 text-sm text-gray-200">{platformNoticeMessage}</p> : null}

      <section aria-labelledby="home-quick-access-heading" data-testid="home-quick-access">
        <div className="mb-2 flex items-center justify-between gap-3">
          <h2 id="home-quick-access-heading" className="text-sm font-semibold text-white">Quick access</h2>
          <div className="flex items-center gap-1">
            <PendingNavigationLink to="/more" pendingLabel="All tools" className="hidden min-h-[32px] items-center gap-1.5 rounded px-2 text-xs font-medium text-cyan-200 hover:bg-gray-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 min-[1024px]:inline-flex">
              {(isPending) => <>{isPending ? <LoaderCircle aria-hidden className="size-3.5 animate-spin" /> : <Grid2X2 aria-hidden className="size-3.5" />}All tools</>}
            </PendingNavigationLink>
            {canSaveShortcuts ? (
              <FeatureHint
                featureId={HOME_CUSTOMIZATION_FEATURE_ID}
                anchorRef={customizeButtonRef}
                anchor={(
                  <Button
                    ref={customizeButtonRef}
                    type="button"
                    variant="tertiary"
                    className="min-h-[44px] px-2 text-xs min-[1024px]:min-h-[32px]"
                    onClick={() => {
                      if (featureHintEligible) acknowledgeCustomizationHint();
                      setCustomizeOpen(true);
                    }}
                  >
                    <Pencil aria-hidden className="mr-1.5 size-3.5" />Customize
                  </Button>
                )}
                title="Make it yours"
                description={(
                  <>
                    <p className="hidden min-[1024px]:block">
                      Personalize your home screen with the shortcuts and sections that matter to you.
                    </p>
                    <p className="min-[1024px]:hidden">
                      Personalize your home screen with the shortcuts and sections that matter to you. You can also choose which destinations appear in mobile navigation.
                    </p>
                  </>
                )}
                eligible={featureHintEligible}
                open={featureHintEligible}
                onAcknowledge={acknowledgeCustomizationHint}
              />
            ) : null}
          </div>
        </div>
        {selectedShortcutSlots.length || controllerShortcutsLoading ? (
          <div data-testid="home-quick-access-grid" style={{ "--home-shortcut-columns": desktopShortcutColumns } as React.CSSProperties} className="home-quick-access-grid grid auto-rows-fr items-stretch gap-2">
            {selectedShortcutSlots.map((slot) => "entry" in slot ? (
              <ShortcutTile key={slot.id} entry={slot.entry} />
            ) : (
              <div key={slot.id} data-shortcut-id={slot.id} role="status" aria-label="Loading saved shortcut" className="flex min-h-14 items-center gap-[8px] rounded-xl border border-gray-700 bg-gray-900/45 px-[12px] py-2">
                <span aria-hidden className="size-[32px] shrink-0 animate-pulse rounded-lg bg-gray-700/70" />
                <span aria-hidden className="h-3 w-24 animate-pulse rounded bg-gray-700/70" />
                <span className="sr-only">Loading saved shortcut.</span>
              </div>
            ))}
            {controllerShortcutsLoading && !selectedShortcutSlots.length ? [0, 1].map((slot) => (
              <div key={`loading-controller-${slot}`} role="status" aria-label="Loading Quick access shortcuts" className="flex min-h-14 items-center gap-[8px] rounded-xl border border-gray-700 bg-gray-900/45 px-[12px] py-2">
                <span aria-hidden className="size-[32px] shrink-0 animate-pulse rounded-lg bg-gray-700/70" />
                <span aria-hidden className="h-3 w-24 animate-pulse rounded bg-gray-700/70" />
                {slot === 0 ? <span className="sr-only">Loading Quick access shortcuts.</span> : null}
              </div>
            )) : null}
          </div>
        ) : (
          <p className="rounded-lg border border-dashed border-gray-700 px-3 py-2 text-sm text-gray-400">
            {preference.initialized && selectedIds.length
              ? "Your saved shortcuts aren't available for this session."
              : "No shortcuts selected."}
          </p>
        )}
        {!selectedShortcutSlots.length && !controllerShortcutsLoading && !preference.initialized && recommendedIds.length === 0 ? (
          <PendingNavigationLink to="/more" pendingLabel="Browse tools" className="mt-2 inline-flex min-h-10 items-center gap-1 text-sm text-cyan-200 underline underline-offset-4">
            {(isPending) => <>{isPending ? <LoaderCircle aria-hidden className="size-4 animate-spin" /> : null}Browse tools<ArrowUpRight aria-hidden className="size-4" /></>}
          </PendingNavigationLink>
        ) : null}
      </section>

      {canViewServiceDirectory || canViewSchedule ? (
        <section aria-labelledby="home-happening-heading" className="space-y-2">
          <h2 id="home-happening-heading" className="text-sm font-semibold text-white">What's happening</h2>
          <div className="space-y-2">
            {canViewServiceDirectory ? (
              timeZoneStatus === "error" || (timeZoneStatus === "ready" && !contextTimeZone) ? (
                <p role="status" className="rounded-lg border border-gray-700 bg-gray-900/55 px-3 py-2 text-sm text-gray-300">Service time information is temporarily unavailable.</p>
              ) : !serviceOccurrencesReady ? (
                <div role="status" aria-label="Loading service information" className="rounded-lg border border-gray-700 bg-gray-900/45 p-3">
                  <span aria-hidden className="block h-3 w-2/3 animate-pulse rounded bg-gray-700/70" />
                  <span className="sr-only">Loading service information.</span>
                </div>
              ) : (
                <>
                  {activeCandidate ? (
                    <HomeServiceCard
                      title={activeCandidate.name}
                      label={liveConfirmed ? "Service in progress" : liveState?.unavailable ? "Live status unavailable" : liveState?.planKey ? "Service not marked live" : "Checking service status"}
                      occurrence={activeCandidate}
                      assignments={activeAssignments}
                      plan={activePlan}
                      timeZone={timeZone || "UTC"}
                      churchId={churchId}
                      workspaceEligible={canViewWorkspace && workspaceMatchesActiveService}
                      viewerEligible={canViewServiceViewer}
                      live={liveConfirmed}
                      planStatus={!activePlan && occurrencePlanLoading ? "loading" : !activePlan && occurrencePlanError ? "error" : undefined}
                      noPlan={!activePlan && currentPlanState?.status === "ready"}
                      responseAttempts={responseAttempts}
                      onRespond={respondToAssignment}
                      onRetryResponse={retryResponseRefresh}
                    />
                  ) : null}
                  {scheduledService || futurePlanFallback ? (
                    <HomeServiceCard
                      title={scheduledServiceTitle}
                      label="Upcoming service"
                      occurrence={upcomingOccurrence!}
                      assignments={upcomingAssignments}
                      plan={upcomingServicePlan}
                      timeZone={timeZone || "UTC"}
                      churchId={churchId}
                      workspaceEligible={canViewWorkspace}
                      viewerEligible={canViewServiceViewer}
                      noPlan={!upcomingServicePlan && currentPlanState?.status === "ready"}
                      planStatus={!upcomingServicePlan && occurrencePlanLoading ? "loading" : !upcomingServicePlan && occurrencePlanError ? "error" : undefined}
                      responseAttempts={responseAttempts}
                      onRespond={respondToAssignment}
                      onRetryResponse={retryResponseRefresh}
                    />
                  ) : upcomingPlanUnavailable ? (
                    <p role="status" className="rounded-lg border border-gray-700 bg-gray-900/55 px-3 py-2 text-sm text-gray-300">Upcoming service information is temporarily unavailable.</p>
                  ) : upcomingServiceMissing ? (
                    <div className="rounded-lg border border-gray-700 bg-gray-900/45 px-3 py-2.5">
                      <h3 className="text-sm font-semibold text-white">No upcoming service scheduled</h3>
                      <p className="mt-0.5 text-xs text-gray-400">No future service occurrence or saved plan is available.</p>
                    </div>
                  ) : (
                    <div role="status" aria-label="Loading upcoming service information" className="rounded-lg border border-gray-700 bg-gray-900/45 p-3">
                      <span aria-hidden className="block h-3 w-2/3 animate-pulse rounded bg-gray-700/70" />
                      <span className="sr-only">Loading upcoming service information.</span>
                    </div>
                  )}
                </>
              )
            ) : null}

            {visibleAssignmentRows.map((row) => (
              <HomeAssignmentSummaryRow
                key={row.occurrence.occurrenceId}
                row={row}
                timeZone={timeZone || currentAssignmentState?.value?.serviceTimeZone}
                responseAttempts={responseAttempts}
                onRespond={respondToAssignment}
                onRetryResponse={retryResponseRefresh}
              />
            ))}
            {hiddenAssignmentRows.length ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-700/70 bg-gray-900/25 px-2.5 py-2">
                <p className="text-xs text-gray-300">
                  {hiddenPendingAssignmentCount > 0
                    ? `${hiddenPendingAssignmentCount} more assignment${hiddenPendingAssignmentCount === 1 ? " needs" : "s need"} a response.`
                    : `${hiddenAssignmentCount} more upcoming assignment${hiddenAssignmentCount === 1 ? "" : "s"}.`}
                </p>
                <Button component="link" pendingNavigation pendingLabel="My Schedule" to="/my-schedule" variant="tertiary" className="min-h-[44px] px-2 text-xs min-[1024px]:min-h-[32px]">View my schedule</Button>
              </div>
            ) : null}
            {assignmentRequestLoading ? (
              <div role="status" aria-label="Loading assignment information" className="flex items-center gap-2 px-1 py-1">
                <span aria-hidden className="h-2.5 w-20 animate-pulse rounded bg-gray-700/70" />
                <span className="sr-only">Loading assignment information.</span>
              </div>
            ) : null}
            {canViewSchedule && assignmentRequestFailed ? <p role="status" className="px-1 text-sm text-gray-400">Your assignments are temporarily unavailable.</p> : null}
            <AssignmentResponseRecovery
              responseAttempts={responseAttempts}
              onRetry={retryResponseRefresh}
            />
          </div>
        </section>
      ) : null}
      {customizeOpen ? (
        <HomeShortcutCustomizationDialog
          key={preferenceKey ?? "no-owner"}
          isOpen={customizeOpen}
          catalog={catalog}
          navigationCatalog={navigationCatalog}
          selectedIds={selectedIds.filter((id) => catalogById.has(id))}
          navigationSelectedIds={selectedNavigationIds.filter((id) => navigationCatalog.some((entry) => entry.id === id))}
          navigationAccess={accessContext}
          navigationCapabilities={capabilities}
          recommendedIds={recommendedIds}
          recommendedNavigationIds={recommendedNavigationIds}
          hiddenCount={hiddenPreferenceIds.length}
          navigationHiddenCount={selectedNavigationIds.filter((id) => !navigationCatalog.some((entry) => entry.id === id)).length}
          onClose={() => setCustomizeOpen(false)}
          onSave={saveShortcuts}
        />
      ) : null}
    </div>
  );
};

export default PersonalizedHomeDashboard;
