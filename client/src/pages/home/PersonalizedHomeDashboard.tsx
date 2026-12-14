import { useContext, useEffect, useId, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, Pencil } from "lucide-react";
import { getMyTeamAssignments, getServicePlanViewer, listServicePlans } from "../../api/auth";
import type { MyScheduleOccurrence } from "../../api/auth";
import type { ServicePlanSummary } from "../../types/servicePlan";
import type { TeamScheduleOccurrence } from "../../api/authTypes";
import Button from "../../components/Button/Button";
import { GlobalInfoContext } from "../../context/globalInfo";
import { useChurchServiceTimeZone } from "../../context/churchServiceTimeZone";
import { useSelector } from "../../hooks";
import {
  selectControllerProfiles,
  selectControllerProfilesChurchId,
  selectControllerProfilesLoaded,
} from "../../store/controllerProfilesSlice";
import { getActiveContentDatabaseOwner } from "../../store/deferredItemMutations";
import type { ItemContentOwner, ServiceTime } from "../../types";
import { canEditSongContent } from "../../utils/accessTiers";
import { getCurrentServiceResolutionRecheckAtMs } from "../../utils/currentServiceResolution";
import { listCurrentServiceOccurrences } from "../../utils/currentServiceResolution";
import { getPlatformCapabilities } from "../../utils/platformCapabilities";
import { isNavigationPathEligible } from "../../utils/navigationEligibility";
import { serverDate } from "../../utils/serverTime";
import { listSongLibraryEditRecoveriesForOwner } from "../../utils/songLibraryEditRecovery";
import { listSongV2AutosaveRecoveries } from "../../utils/songV2AutosaveRecovery";
import { resolveCreateItemDraftOwner, readCreateItemDraft } from "../../utils/createItemDraftPersistence";
import {
  formatHomeServiceDate,
  formatHomeServiceTime,
  getCurrentServiceCandidate,
  getHomeDashboardOwnerKey,
  getNextUserAssignment,
  getNextUserAssignmentSlots,
  getPendingUserAssignments,
  getPlanForOccurrence,
  getUpcomingServicePlan,
  getUpcomingScheduledService,
  homeOccurrenceMatches,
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
  readHomeShortcutPreference,
  writeHomeShortcutPreference,
} from "./homeShortcutPreference";
import { mergeShortcutSelectionPreservingHidden } from "./homeShortcutPreferences";
import HomeShortcutCustomizationDialog from "./HomeShortcutCustomizationDialog";
import { HomeNavigationIcon } from "./HomeNavigation";

type RequestState<T> = {
  ownerKey: string;
  status: "loading" | "ready" | "error";
  value?: T;
};

const EMPTY_SERVICES: ServiceTime[] = [];

type RecoveryTask = { itemId: string; title: string; kind: "edit" | "save" };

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
  const serviceDate = "date" in occurrence ? occurrence.date : occurrence.serviceDate;
  const date = serviceDate ? formatHomeServiceDate(serviceDate) : formatHomeServiceDate(startsAt, timeZone);
  const time = timeZone ? formatHomeServiceTime(startsAt, timeZone) : "";
  return `${date}${time ? ` · ${time}` : ""}`;
};

const assignmentStatus = (slot: MyScheduleOccurrence["serving"][number]) => {
  if (!slot.isPrimary) return "Shadow assignment";
  if (slot.response === "pending") return "Awaiting response";
  if (slot.response === "accepted") return "Accepted";
  return "Primary assignment";
};

const assignmentResponsibilities = (occurrence: MyScheduleOccurrence) => {
  const ownSlots = getNextUserAssignmentSlots(occurrence);
  return ownSlots.map((slot) => ({
    label: slot.positionName,
    status: assignmentStatus(slot),
  }));
};

const ShortcutTile = ({ entry }: { entry: HomeShortcutCatalogEntry }) => (
  <Link
    to={entry.to}
    className="flex min-h-14 min-w-0 items-center gap-2 rounded-xl border border-gray-700 bg-gray-900/65 px-3 py-2 text-left text-sm font-semibold text-white transition-colors hover:border-gray-600 hover:bg-gray-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
  >
    <HomeNavigationIcon
      icon={entry.icon}
      iconRef={entry.iconRef}
      iconColorClass={entry.iconColorClass}
      className="flex size-8 shrink-0 items-center justify-center"
      size="md"
    />
    <span className="min-w-0 flex-1 break-words leading-snug">{getHomeShortcutTitle(entry)}</span>
  </Link>
);

const HomeServiceCard = ({
  title,
  occurrence,
  assignment,
  plan,
  timeZone,
  churchId,
  workspaceEligible,
  viewerEligible,
  live = false,
  noPlan = false,
}: {
  title: string;
  occurrence: TeamScheduleOccurrence | MyScheduleOccurrence;
  assignment?: MyScheduleOccurrence | null;
  plan?: ServicePlanSummary | null;
  timeZone?: string | null;
  churchId: string;
  workspaceEligible: boolean;
  viewerEligible: boolean;
  live?: boolean;
  noPlan?: boolean;
}) => {
  const headingId = useId();
  const dateTime = scheduleLabel(occurrence, timeZone);
  const responsibilities = assignment ? assignmentResponsibilities(assignment) : [];
  const planTo = plan && churchId
    ? "/teams-and-services/services"
    : null;
  const planState = plan && churchId ? { openServicePlan: { churchId, planKey: plan.planKey } } : undefined;
  const assignmentState = assignment ? { openOccurrenceId: assignment.occurrenceId } : undefined;

  return (
    <section
      className={`rounded-xl border p-3 ${live ? "border-emerald-400/35 bg-emerald-500/10" : "border-cyan-300/25 bg-gray-900/75"}`}
      aria-labelledby={headingId}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          {live ? <p className="text-xs font-semibold uppercase tracking-wide text-emerald-200">Service in progress</p> : null}
          <h2 id={headingId} className="mt-0.5 break-words text-base font-semibold text-white">{title}</h2>
          <p className="mt-0.5 text-sm text-gray-300">{dateTime}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {live ? (
            workspaceEligible ? <Button component="link" to="/current-service" variant="primary" className="min-h-10">Open Workspace</Button>
              : viewerEligible ? <Button component="link" to="/current-service/view" variant="primary" className="min-h-10">Open Viewer</Button>
                : null
          ) : planTo ? (
            <Button component="link" to={planTo} state={planState} variant="secondary" className="min-h-10">Open plan</Button>
          ) : workspaceEligible ? (
            <Button component="link" to="/current-service" variant="secondary" className="min-h-10">Open Workspace</Button>
          ) : viewerEligible && !noPlan ? (
            <Button component="link" to="/current-service/view" variant="secondary" className="min-h-10">Open Viewer</Button>
          ) : null}
          {assignment ? <Button component="link" to="/my-schedule" state={assignmentState} variant="tertiary" className="min-h-10">My assignment</Button> : null}
        </div>
      </div>
      {assignment && responsibilities.length ? (
        <div className="mt-3 border-t border-white/10 pt-2.5">
          <p className="text-xs font-semibold text-gray-200">Your responsibilities</p>
          <ul className="mt-1 space-y-1">
            {responsibilities.map((responsibility, index) => (
              <li key={`${responsibility.label}-${index}`} className="flex flex-wrap justify-between gap-x-4 text-sm">
                <span className="text-gray-100">{responsibility.label}</span>
                <span className={responsibility.status === "Awaiting response" ? "text-amber-200" : "text-gray-300"}>{responsibility.status}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {noPlan && !live ? <p className="mt-2 text-xs text-gray-400">No service plan has been saved for this service yet.</p> : null}
    </section>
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
  const isHuman = info?.loginState === "success" && info?.sessionKind === "human" && Boolean(info.userId);
  const canViewServiceDirectory = isNavigationPathEligible("/teams-and-services/services", accessContext, capabilities);
  const canViewSchedule = isNavigationPathEligible("/my-schedule", accessContext, capabilities);
  const canViewSongLibrary = isNavigationPathEligible("/song-library", accessContext, capabilities);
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
  const selectedIds = preference.initialized ? preference.selectedIds : recommendedIds;
  const catalogById = useMemo(() => new Map(catalog.map((entry) => [entry.id, entry])), [catalog]);
  const selectedEntries = selectedIds.map((id) => catalogById.get(id)).filter((entry): entry is HomeShortcutCatalogEntry => Boolean(entry));
  const hiddenPreferenceIds = selectedIds.filter((id) => !catalogById.has(id));
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [plansState, setPlansState] = useState<RequestState<ServicePlanSummary[]> | null>(null);
  const [assignmentsState, setAssignmentsState] = useState<RequestState<{ occurrences: MyScheduleOccurrence[]; serviceTimeZone?: string }> | null>(null);
  const [recoveryState, setRecoveryState] = useState<RequestState<RecoveryTask[]> | null>(null);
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
    void getMyTeamAssignments(churchId).then((response) => {
      if (!cancelled) setAssignmentsState({
        ownerKey: dashboardOwnerKey,
        status: "ready",
        value: { occurrences: response.occurrences, serviceTimeZone: response.serviceTimeZone },
      });
    }).catch(() => {
      if (!cancelled) setAssignmentsState({ ownerKey: dashboardOwnerKey, status: "error" });
    });
    return () => { cancelled = true; };
  }, [capabilities.scheduling, canViewSchedule, churchId, dashboardOwnerKey]);

  const canOfferSongRecovery = Boolean(isHuman && canViewSongLibrary && canEditSongContent(info?.access));
  const contentOwner = getActiveContentDatabaseOwner();
  const matchedContentOwner: ItemContentOwner | null = contentOwner && isHuman &&
    contentOwner.churchId === churchId && contentOwner.accountId === info?.userId
    ? contentOwner
    : null;
  const recoveryOwnerKey = matchedContentOwner
    ? JSON.stringify([matchedContentOwner.scopeId, matchedContentOwner.databaseKey, matchedContentOwner.churchId, matchedContentOwner.accountId])
    : "";
  const createDraftOwner = useMemo(() => resolveCreateItemDraftOwner({
    churchId,
    userId: info?.userId,
    hostId: info?.hostId,
    sessionKind: info?.sessionKind,
    loginState: info?.loginState,
    databaseKey: info?.database,
    context: "song-library",
  }), [churchId, info?.database, info?.hostId, info?.loginState, info?.sessionKind, info?.userId]);
  const hasSongDraft = canOfferSongRecovery && Boolean(readCreateItemDraft(createDraftOwner));

  useEffect(() => {
    if (!canOfferSongRecovery || !matchedContentOwner) {
      setRecoveryState(null);
      return undefined;
    }
    let cancelled = false;
    setRecoveryState((current) => current?.ownerKey === recoveryOwnerKey ? current : { ownerKey: recoveryOwnerKey, status: "loading" });
    void Promise.all([
      listSongLibraryEditRecoveriesForOwner(matchedContentOwner),
      listSongV2AutosaveRecoveries(matchedContentOwner),
    ]).then(([edits, saves]) => {
      if (cancelled) return;
      const taskByItem = new Map<string, RecoveryTask>();
      edits.forEach((edit) => taskByItem.set(edit.itemId, {
        itemId: edit.itemId,
        title: edit.baselineSong.name || "Existing song",
        kind: "edit",
      }));
      saves.filter((save) => save.status !== "discarded").forEach((save) => {
        if (!taskByItem.has(save.itemId)) taskByItem.set(save.itemId, {
          itemId: save.itemId,
          title: save.baseline.name || "Existing song",
          kind: "save",
        });
      });
      setRecoveryState({ ownerKey: recoveryOwnerKey, status: "ready", value: [...taskByItem.values()] });
    }).catch(() => {
      if (!cancelled) setRecoveryState({ ownerKey: recoveryOwnerKey, status: "error" });
    });
    return () => { cancelled = true; };
  }, [canOfferSongRecovery, matchedContentOwner, recoveryOwnerKey]);

  const timeZone = timeZoneStatus === "ready" ? contextTimeZone || "UTC" : "";
  const now = serverDate();
  const scheduledService = timeZone && servicesInitialized && canViewServiceDirectory
    ? getUpcomingScheduledService(services, now, timeZone)
    : null;
  const activeCandidate = timeZone && servicesInitialized && canViewServiceDirectory
    ? getCurrentServiceCandidate(services, now, timeZone)
    : null;
  const plans = plansState?.ownerKey === dashboardOwnerKey && plansState.status === "ready" ? plansState.value ?? [] : [];
  const activePlan = activeCandidate ? getPlanForOccurrence(plans, activeCandidate) : null;
  const upcomingPlan = scheduledService ? getPlanForOccurrence(plans, scheduledService) : null;
  const futurePlanFallback = !scheduledService && timeZone && plansState?.status === "ready"
    ? getUpcomingServicePlan(plans, now, timeZone)
    : null;
  const scheduledAssignment = assignmentsState?.ownerKey === dashboardOwnerKey && assignmentsState.status === "ready"
    ? getNextUserAssignment(assignmentsState.value?.occurrences ?? [], now)
    : null;
  const pendingAssignments = assignmentsState?.ownerKey === dashboardOwnerKey && assignmentsState.status === "ready"
    ? getPendingUserAssignments(assignmentsState.value?.occurrences ?? [], now)
    : [];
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
  const activeAssignment = activeCandidate && scheduledAssignment && homeOccurrenceMatches(activeCandidate, scheduledAssignment)
    ? scheduledAssignment
    : null;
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
  const upcomingMatchingAssignment = upcomingOccurrence && scheduledAssignment && homeOccurrenceMatches(upcomingOccurrence, scheduledAssignment)
    ? scheduledAssignment
    : null;
  const upcomingServicePlan = scheduledService ? upcomingPlan : futurePlanFallback;
  const independentAssignment = upcomingMatchingAssignment ? null : scheduledAssignment;

  const canSaveShortcuts = Boolean(preferenceKey);
  const saveShortcuts = (visibleSelectedIds: string[], resetUnavailable: boolean) => {
    if (!preferenceKey) return false;
    const visibleIds = new Set(catalog.map((entry) => entry.id));
    const originalIds = preference.initialized ? preference.selectedIds : recommendedIds;
    const selected = mergeShortcutSelectionPreservingHidden(originalIds, visibleSelectedIds, visibleIds, !resetUnavailable)
      .slice(0, HOME_SHORTCUT_MAX_LIMIT);
    if (!writeHomeShortcutPreference(identity, selected)) return false;
    return true;
  };

  const recoveryTasks = recoveryState?.ownerKey === recoveryOwnerKey && recoveryState.status === "ready"
    ? recoveryState.value ?? []
    : [];
  const unresolvedDraft = hasSongDraft;
  const pendingPrimaryRows = pendingAssignments.flatMap((occurrence) => occurrence.serving
    .filter((slot) => slot.isMe && slot.isPrimary && slot.response === "pending")
    .map((slot) => ({ occurrence, slot })));
  const assignmentRequestFailed = currentAssignmentState?.status === "error";
  const occurrencePlanLoading = canViewServiceDirectory && (!currentPlanState || currentPlanState.status === "loading");
  const occurrencePlanError = currentPlanState?.status === "error";
  const upcomingServiceMissing = serviceOccurrencesReady && currentPlanState?.status === "ready" && !scheduledService && !futurePlanFallback;
  const assignmentLabel = (occurrence: MyScheduleOccurrence) => occurrence.name || "Scheduled service";

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-4 px-4 pb-6 pt-3 sm:px-5">
      {platformNoticeMessage ? <p role="status" className="rounded-lg border border-cyan-400/25 bg-cyan-500/5 px-3 py-2.5 text-sm text-gray-200">{platformNoticeMessage}</p> : null}
      <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold leading-tight tracking-tight text-white">{getGreeting(info?.sessionKind, info?.loginState, info?.user, info?.operatorName)}</h1>
          {info?.churchName?.trim() ? <p className="mt-0.5 truncate text-sm text-gray-400">{info.churchName.trim()}</p> : null}
        </div>
      </header>

      {liveConfirmed && activeCandidate ? (
        <HomeServiceCard
          title={activeCandidate.name}
          occurrence={activeCandidate}
          assignment={activeAssignment}
          plan={activePlan}
          timeZone={timeZone || "UTC"}
          churchId={churchId}
          workspaceEligible={canViewWorkspace}
          viewerEligible={canViewServiceViewer}
          live
        />
      ) : null}

      {canViewServiceDirectory ? (
        timeZoneStatus === "error" || (timeZoneStatus === "ready" && !contextTimeZone) ? (
          <section className="rounded-xl border border-gray-700 bg-gray-900/55 p-3" role="status">Service time information is temporarily unavailable.</section>
        ) : !serviceOccurrencesReady ? (
          <section className="rounded-xl border border-gray-700 bg-gray-900/55 p-3" role="status">Loading upcoming service information…</section>
        ) : occurrencePlanLoading ? (
          <section className="rounded-xl border border-gray-700 bg-gray-900/55 p-3" role="status">Checking upcoming service plans…</section>
        ) : occurrencePlanError ? (
          <section className="rounded-xl border border-gray-700 bg-gray-900/55 p-3" role="status">Upcoming service plan information is temporarily unavailable.</section>
        ) : scheduledService || futurePlanFallback ? (
          <HomeServiceCard
            title={scheduledServiceTitle}
            occurrence={upcomingOccurrence!}
            assignment={upcomingMatchingAssignment}
            plan={upcomingServicePlan}
            timeZone={timeZone || "UTC"}
            churchId={churchId}
            workspaceEligible={canViewWorkspace}
            viewerEligible={canViewServiceViewer}
            noPlan={!upcomingServicePlan}
          />
        ) : upcomingServiceMissing ? (
          <section className="rounded-xl border border-gray-700 bg-gray-900/45 px-3 py-2.5">
            <h2 className="text-sm font-semibold text-white">No upcoming service scheduled</h2>
            <p className="mt-0.5 text-xs text-gray-400">No future service occurrence or saved plan is available.</p>
          </section>
        ) : (
          <section className="rounded-xl border border-gray-700 bg-gray-900/55 p-3" role="status">Loading upcoming service information…</section>
        )
      ) : null}

      {independentAssignment ? (
        <HomeServiceCard
          title={assignmentLabel(independentAssignment)}
          occurrence={independentAssignment}
          assignment={independentAssignment}
          timeZone={timeZone || assignmentsState?.value?.serviceTimeZone}
          churchId={churchId}
          workspaceEligible={canViewWorkspace}
          viewerEligible={canViewServiceViewer}
          noPlan={false}
        />
      ) : null}
      {canViewSchedule && currentAssignmentState?.status === "loading" ? <p role="status" className="text-sm text-gray-400">Loading your assignments…</p> : null}
      {canViewSchedule && assignmentRequestFailed ? <p role="status" className="text-sm text-gray-400">Your assignments are temporarily unavailable.</p> : null}

      {(pendingPrimaryRows.length > 0 || unresolvedDraft || recoveryTasks.length > 0) ? (
        <section aria-labelledby="home-attention-heading" className="rounded-xl border border-amber-300/25 bg-amber-500/5 p-3">
          <div className="flex items-center justify-between gap-3">
            <h2 id="home-attention-heading" className="text-sm font-semibold text-amber-100">Needs attention</h2>
          </div>
          <ul className="mt-2 space-y-2">
            {pendingAssignments.map((occurrence) => {
              const pendingPositions = occurrence.serving
                .filter((slot) => slot.isMe && slot.isPrimary && slot.response === "pending")
                .map((slot) => slot.positionName);
              if (!pendingPositions.length) return null;
              return (
                <li key={`pending-${occurrence.occurrenceId}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-gray-950/40 px-2.5 py-2">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-medium text-white">Respond to {occurrence.name || "your assignment"}</p>
                    <p className="mt-0.5 text-xs text-amber-100/80">{pendingPositions.join(", ")} · {scheduleLabel(occurrence, timeZone || assignmentsState?.value?.serviceTimeZone)}</p>
                  </div>
                  <Button component="link" to="/my-schedule" state={{ openOccurrenceId: occurrence.occurrenceId }} variant="secondary" className="min-h-10 shrink-0">Review</Button>
                </li>
              );
            })}
            {unresolvedDraft ? (
              <li className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-gray-950/40 px-2.5 py-2">
                <div className="min-w-0"><p className="text-sm font-medium text-white">Unfinished song draft</p><p className="mt-0.5 text-xs text-gray-400">Saved on this device</p></div>
                <Button component="link" to="/song-library/create" variant="secondary" className="min-h-10 shrink-0">Continue</Button>
              </li>
            ) : null}
            {recoveryTasks.map((task) => (
              <li key={`${task.kind}-${task.itemId}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-gray-950/40 px-2.5 py-2">
                <div className="min-w-0"><p className="break-words text-sm font-medium text-white">{task.kind === "edit" ? "Recover song edits" : "Review saved song changes"}</p><p className="mt-0.5 break-words text-xs text-gray-400">{task.title}</p></div>
                <Button component="link" to="/song-library" state={{ openSongId: task.itemId }} variant="secondary" className="min-h-10 shrink-0">Review</Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="home-quick-access-heading" className="mt-1">
        <div className="mb-2 flex items-center justify-between gap-3">
          <h2 id="home-quick-access-heading" className="text-sm font-semibold text-white">Quick access</h2>
          {canSaveShortcuts ? (
            <Button type="button" variant="tertiary" className="min-h-9 px-2 text-xs" onClick={() => setCustomizeOpen(true)}>
              <Pencil aria-hidden className="mr-1.5 size-3.5" />Customize
            </Button>
          ) : null}
        </div>
        {selectedEntries.length ? (
          <div className="grid grid-cols-2 gap-2">
            {selectedEntries.map((entry) => <ShortcutTile key={entry.id} entry={entry} />)}
          </div>
        ) : (
          <p className="rounded-lg border border-dashed border-gray-700 px-3 py-2 text-sm text-gray-400">No shortcuts selected.</p>
        )}
        {selectedEntries.length === 0 && !preference.initialized && recommendedIds.length === 0 ? (
          <Link to="/more" className="mt-2 inline-flex min-h-10 items-center gap-1 text-sm text-cyan-200 underline underline-offset-4">Browse tools<ArrowUpRight aria-hidden className="size-4" /></Link>
        ) : null}
      </section>

      {customizeOpen ? (
        <HomeShortcutCustomizationDialog
          key={preferenceKey ?? "no-owner"}
          isOpen={customizeOpen}
          catalog={catalog}
          selectedIds={selectedIds.filter((id) => catalogById.has(id))}
          recommendedIds={recommendedIds}
          hiddenCount={hiddenPreferenceIds.length}
          onClose={() => setCustomizeOpen(false)}
          onSave={saveShortcuts}
        />
      ) : null}
    </div>
  );
};

export default PersonalizedHomeDashboard;
