import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  ArrowLeft,
  MessageCircle,
  RotateCcw,
} from "lucide-react";
import Button from "../components/Button/Button";
import Select from "../components/Select/Select";
import { GlobalInfoContext } from "../context/globalInfo";
import { useChurchServiceTimeZone } from "../context/churchServiceTimeZone";
import { ChurchServiceTimeZoneNotice } from "./Teams/components/ChurchServiceTimeZoneGate";
import { useChat } from "../chat/ChatContext";
import { useSelector } from "../hooks";
import {
  getServicePlanViewer,
} from "../api/auth";
import type { TeamScheduleOccurrence } from "../api/authTypes";
import type { ServiceTime } from "../types";
import type { ServicePlan } from "../types/servicePlan";
import type { ChurchBranding } from "../api/authTypes";
import { useSyncOnReconnect } from "../hooks/useSyncOnReconnect";
import {
  isServicePlanInvalidationEvent,
  useServicePlanLiveSync,
  type ServicePlanLiveConnectionState,
  type ServicePlanStreamEvent,
} from "./Services/useServicePlanLiveSync";
import {
  getCurrentServiceResolutionRecheckAtMs,
  listCurrentServiceOccurrences,
  resolveCurrentServiceOccurrence,
  type CurrentServiceResolutionReason,
} from "../utils/currentServiceResolution";
import {
  getServerTimeOffset,
  serverDate,
  subscribeServerTimeOffset,
} from "../utils/serverTime";
import { getServicePlanKey } from "../utils/servicePlanKeys";
import { getApiErrorStatus } from "../utils/apiErrorToast";
import { calendarDateInTimeZone, serviceDateTimeInTimeZone } from "../utils/teamScheduleOccurrences";
import { formatPlainDate, parsePlainDate } from "../utils/plainDate";
import ServicePublicView from "./ServicePublicView";
import { buildServicePlanFlowSnapshot } from "./buildServicePlanFlowSnapshot";
import type { Option } from "../types";
import type { PublicServiceFlowSnapshot } from "../services/serviceFlowTypes";
import { resolveChurchToolbarLogoUrl } from "../utils/churchBranding";

const VIEWER_STALE_AFTER_MS = 10 * 60 * 1000;
const VIEWER_FALLBACK_REFRESH_MS = 45_000;
const VIEWER_POLL_CHECK_MS = 15_000;
const VIEWER_OCCURRENCE_LOOKAHEAD_DAYS = 366;
const VIEWER_MANUAL_LOOKAHEAD_DAYS = 42;

const getErrorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message.trim() ? error.message : fallback;

const buildCurrentServiceViewerBranding = (
  branding: ChurchBranding | null | undefined,
): Pick<
  PublicServiceFlowSnapshot,
  "churchLogoUrl" | "churchPrimaryColor" | "churchSecondaryColor"
> => {
  const colors = branding?.colors || [];
  const primaryColor =
    colors.find((color) => color.label?.trim().toLowerCase() === "primary")?.value ||
    colors[0]?.value ||
    "";
  return {
    churchLogoUrl: resolveChurchToolbarLogoUrl(branding),
    churchPrimaryColor: primaryColor,
    churchSecondaryColor: colors[1]?.value || "",
  };
};

const formatOccurrenceOptionDate = (startsAt: string, timeZone: string): string => {
  const timestamp = Date.parse(startsAt);
  if (!Number.isFinite(timestamp)) return "Time unavailable";
  return new Intl.DateTimeFormat(undefined, {
    timeZone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(timestamp);
};

export const getCurrentServiceViewerStatusLabel = (
  reason: CurrentServiceResolutionReason,
): string => {
  switch (reason) {
    case "in-progress":
      return "Current service";
    case "upcoming-today":
      return "Next service today";
    case "recently-ended":
      return "Recently ended";
    case "upcoming":
      return "Next service";
    default:
      return "Current service";
  }
};

export const buildCurrentServiceViewerOptions = (
  occurrences: TeamScheduleOccurrence[],
  nowMs: number,
  timeZone: string | null = null,
): Option[] => {
  if (!timeZone) return [];
  const todayKey = calendarDateInTimeZone(new Date(nowMs), timeZone);
  const groups = new Map<string, Option[]>();

  const nextFutureOccurrence = occurrences.find(
    (occurrence) => Date.parse(occurrence.startsAt) > nowMs,
  );
  const manualCutoff = nowMs + VIEWER_MANUAL_LOOKAHEAD_DAYS * 24 * 60 * 60 * 1000;
  const boundedOccurrences = occurrences.filter((occurrence) => {
    const startsAt = Date.parse(occurrence.startsAt);
    return (
      Number.isFinite(startsAt) &&
      (startsAt <= nowMs || startsAt <= manualCutoff || occurrence === nextFutureOccurrence)
    );
  });

  boundedOccurrences.forEach((occurrence) => {
    const startsAt = Date.parse(occurrence.startsAt);
    const startsKey = calendarDateInTimeZone(new Date(startsAt), timeZone);
    let group = "Upcoming";
    if (startsAt <= nowMs) {
      group = "Recent";
    } else if (startsKey === todayKey) {
      group = "Today";
    }
    const options = groups.get(group) ?? [];
    options.push({
      label: `${occurrence.name} · ${formatOccurrenceOptionDate(
        occurrence.startsAt,
        timeZone,
      )}`,
      value: occurrence.occurrenceId,
      group,
    });
    groups.set(group, options);
  });

  return ["Recent", "Today", "Upcoming"].flatMap(
    (group) => groups.get(group) ?? [],
  );
};

export const useCurrentServiceViewerSelection = (services: ServiceTime[]) => {
  const timeZone = useChurchServiceTimeZone().timeZone;
  const serverTimeOffset = useSyncExternalStore(
    subscribeServerTimeOffset,
    getServerTimeOffset,
    getServerTimeOffset,
  );
  const [clockTick, setClockTick] = useState(0);
  const [selectedOccurrenceId, setSelectedOccurrenceId] = useState<
    string | null
  >(null);
  const nowMs = serverDate().getTime();
  const occurrences = useMemo(
    () => timeZone
      ? listCurrentServiceOccurrences(services, nowMs, {
        lookaheadDays: VIEWER_OCCURRENCE_LOOKAHEAD_DAYS,
        timeZone,
      })
      : [],
    [nowMs, services, timeZone],
  );
  const automaticResolution = useMemo(
    () => timeZone
      ? resolveCurrentServiceOccurrence(occurrences, nowMs, timeZone)
      : { occurrence: null, reason: "none" as const },
    [occurrences, nowMs, timeZone],
  );

  useEffect(() => {
    if (!timeZone) return undefined;
    const nextDate = parsePlainDate(calendarDateInTimeZone(new Date(nowMs), timeZone));
    nextDate?.setDate(nextDate.getDate() + 1);
    const boundary = nextDate
      ? serviceDateTimeInTimeZone(formatPlainDate(nextDate), "00:00", timeZone)?.getTime() ?? Number.POSITIVE_INFINITY
      : Number.POSITIVE_INFINITY;
    const recheckAt = getCurrentServiceResolutionRecheckAtMs(
      occurrences,
      nowMs,
      timeZone,
    );
    const nextAt = Math.min(recheckAt ?? Number.POSITIVE_INFINITY, boundary);
    if (!Number.isFinite(nextAt)) return;
    const timeoutId = window.setTimeout(
      () => setClockTick((tick) => tick + 1),
      Math.max(1_000, nextAt - serverDate().getTime()),
    );
    return () => window.clearTimeout(timeoutId);
  }, [nowMs, occurrences, serverTimeOffset, clockTick, timeZone]);

  useEffect(() => {
    if (
      selectedOccurrenceId &&
      !occurrences.some(
        (occurrence) => occurrence.occurrenceId === selectedOccurrenceId,
      )
    ) {
      setSelectedOccurrenceId(null);
    }
  }, [occurrences, selectedOccurrenceId]);

  const selectedOccurrence = occurrences.find(
    (occurrence) => occurrence.occurrenceId === selectedOccurrenceId,
  );
  const occurrence = selectedOccurrence ?? automaticResolution.occurrence;

  const selectOccurrence = useCallback((occurrenceId: string) => {
    setSelectedOccurrenceId(occurrenceId);
  }, []);
  const returnToCurrent = useCallback(() => {
    setSelectedOccurrenceId(null);
  }, []);

  return {
    automaticResolution,
    timeZone,
    occurrences,
    occurrence: occurrence ?? null,
    selectedOccurrenceId,
    selectOccurrence,
    returnToCurrent,
    nowMs,
  };
};

type ViewerData = {
  plan: ServicePlan | null;
  publicSnapshot: PublicServiceFlowSnapshot | null;
  isLoadingPlan: boolean;
  planError: string | null;
  liveConnectionState: ServicePlanLiveConnectionState;
  authorizationFresh: boolean;
  refresh: () => Promise<boolean>;
};

type ViewerPlanState =
  | { kind: "idle" }
  | { kind: "loading"; scopeKey: string; planKey: string }
  | {
      kind: "loaded";
      scopeKey: string;
      planKey: string;
      plan: ServicePlan | null;
      publicSnapshot: PublicServiceFlowSnapshot | null;
    }
  | {
      kind: "error";
      scopeKey: string;
      planKey: string;
      plan: ServicePlan | null;
      publicSnapshot: PublicServiceFlowSnapshot | null;
      message: string;
    };

type ViewerPlanCacheEntry = {
  plan: ServicePlan | null;
  publicSnapshot: PublicServiceFlowSnapshot | null;
};

const useCurrentServiceViewerData = (
  churchId: string,
  userId: string,
  sessionKind: string,
  canViewServices: boolean,
  canViewTeams: boolean,
  requiresDetailedSnapshot: boolean,
  occurrence: TeamScheduleOccurrence | null,
): ViewerData => {
  const scopeKey = JSON.stringify([
    churchId,
    userId,
    sessionKind,
    canViewServices,
    canViewTeams,
    requiresDetailedSnapshot,
  ]);
  const [planState, setPlanState] = useState<ViewerPlanState>({ kind: "idle" });
  const planStateRef = useRef(planState);
  planStateRef.current = planState;
  const planCacheRef = useRef(new Map<string, ViewerPlanCacheEntry>());
  const activePlanKeyRef = useRef<string | null>(null);
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  const detailRequestIdRef = useRef(0);
  const refreshInFlightRef = useRef<{
    churchId: string;
    planKey: string;
    promise: Promise<boolean>;
  } | null>(null);
  const lastRefreshAtRef = useRef(0);
  const lastScopeKeyRef = useRef(scopeKey);

  const activePlanKey = occurrence ? getServicePlanKey(occurrence) : null;
  activePlanKeyRef.current = activePlanKey;
  useEffect(() => {
    if (lastScopeKeyRef.current === scopeKey) return;
    lastScopeKeyRef.current = scopeKey;
    detailRequestIdRef.current += 1;
    planCacheRef.current.clear();
    setPlanState({ kind: "idle" });
    lastRefreshAtRef.current = 0;
    refreshInFlightRef.current = null;
  }, [scopeKey]);

  const refresh = useCallback(async (options?: {
    force?: boolean;
    preserveLoadedPlan?: boolean;
  }) => {
    if (!churchId || !canViewServices || !activePlanKey) return true;
    const inFlight = refreshInFlightRef.current;
    if (
      !options?.force &&
      inFlight?.churchId === churchId &&
      inFlight.planKey === activePlanKey
    ) {
      return inFlight.promise;
    }

    const requestId = ++detailRequestIdRef.current;
    lastRefreshAtRef.current = Date.now();
    if (!options?.preserveLoadedPlan) {
      const currentState = planStateRef.current;
      const currentStateMatchesPlan =
        currentState.kind !== "idle" &&
        currentState.scopeKey === scopeKey &&
        currentState.planKey === activePlanKey &&
        (currentState.kind === "loaded" || currentState.kind === "error");
      if (!currentStateMatchesPlan) {
        const cachedPlan = planCacheRef.current.get(activePlanKey);
        if (cachedPlan) {
          setPlanState({
            kind: "loaded",
            scopeKey,
            planKey: activePlanKey,
            plan: cachedPlan.plan,
            publicSnapshot: cachedPlan.publicSnapshot,
          });
        } else {
          setPlanState({ kind: "loading", scopeKey, planKey: activePlanKey });
        }
      }
    }
    const request = getServicePlanViewer(churchId, activePlanKey)
      .then((response) => {
        if (
          requestId !== detailRequestIdRef.current ||
          scopeKeyRef.current !== scopeKey ||
          activePlanKeyRef.current !== activePlanKey
        ) return false;
        if (requiresDetailedSnapshot && response.plan && !response.snapshot) {
          planCacheRef.current.set(activePlanKey, {
            plan: response.plan,
            publicSnapshot: null,
          });
          setPlanState({
            kind: "error",
            scopeKey,
            planKey: activePlanKey,
            plan: response.plan,
            publicSnapshot: null,
            message: "Detailed service information is unavailable.",
          });
          return true;
        }
        const publicSnapshot = response.snapshot ?? null;
        planCacheRef.current.set(activePlanKey, {
          plan: response.plan,
          publicSnapshot,
        });
        setPlanState({
          kind: "loaded",
          scopeKey,
          planKey: activePlanKey,
          plan: response.plan,
          publicSnapshot,
        });
        return true;
      })
      .catch((error: unknown) => {
        if (
          requestId !== detailRequestIdRef.current ||
          scopeKeyRef.current !== scopeKey ||
          activePlanKeyRef.current !== activePlanKey
        ) return false;
        if (getApiErrorStatus(error) === 403 || getApiErrorStatus(error) === 404) {
          planCacheRef.current.delete(activePlanKey);
          setPlanState({
            kind: "error",
            scopeKey,
            planKey: activePlanKey,
            plan: null,
            publicSnapshot: null,
            message: getApiErrorStatus(error) === 403
              ? "Access to this service has changed."
              : "This service is no longer available.",
          });
          return true;
        }
        setPlanState((current) => {
          const hasCurrentPlan =
            current.kind !== "idle" &&
            current.scopeKey === scopeKey &&
            current.planKey === activePlanKey;
          return {
            kind: "error",
            scopeKey,
            planKey: activePlanKey,
            plan:
              hasCurrentPlan &&
              (current.kind === "loaded" || current.kind === "error")
                ? current.plan
                : null,
            publicSnapshot:
              hasCurrentPlan &&
              (current.kind === "loaded" || current.kind === "error")
                ? current.publicSnapshot
                : null,
            message: getErrorMessage(error, "Could not load this service plan."),
          };
        });
        return false;
      })
      .finally(() => {
        if (requestId === detailRequestIdRef.current) {
          refreshInFlightRef.current = null;
        }
      });
    refreshInFlightRef.current = {
      churchId,
      planKey: activePlanKey,
      promise: request,
    };
    return request;
  }, [activePlanKey, canViewServices, churchId, requiresDetailedSnapshot, scopeKey]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const refreshOnReconnect = useCallback(() => {
    void refresh();
  }, [refresh]);

  useSyncOnReconnect(refreshOnReconnect);

  const handleStreamEvent = useCallback(
    (event: ServicePlanStreamEvent) => {
      if (event.type === "connected") {
        return refresh({ preserveLoadedPlan: true });
      }
      if (event.type === "access-revoked") {
        detailRequestIdRef.current += 1;
        planCacheRef.current.clear();
        refreshInFlightRef.current = null;
        if (activePlanKey) {
          setPlanState({
            kind: "error",
            scopeKey,
            planKey: activePlanKey,
            plan: null,
            publicSnapshot: null,
            message: "Access to this service has changed.",
          });
        } else {
          setPlanState({ kind: "idle" });
        }
        return;
      }
      if (event.type === "authorization-expired") {
        detailRequestIdRef.current += 1;
        planCacheRef.current.clear();
        refreshInFlightRef.current = null;
        if (activePlanKey) {
          setPlanState({
            kind: "error",
            scopeKey,
            planKey: activePlanKey,
            plan: null,
            publicSnapshot: null,
            message: "Reconnect to check your access before viewing this service.",
          });
        } else {
          setPlanState({ kind: "idle" });
        }
        return;
      }
      if (event.type === "service-plan-templates-invalidated") return true;
      if (isServicePlanInvalidationEvent(event)) {
        if (event.type === "service-plan-removed") {
          planCacheRef.current.delete(event.planKey);
        }
        if (
          event.type === "service-plans-invalidated" ||
          event.planKey === activePlanKeyRef.current
        ) return refresh({ force: true, preserveLoadedPlan: true });
      }
      return undefined;
    },
    [activePlanKey, refresh, scopeKey],
  );

  const { connectionState: liveConnectionState, authorizationFresh } = useServicePlanLiveSync(
    churchId,
    handleStreamEvent,
    canViewServices,
  );

  useEffect(() => {
    if (!canViewServices || !activePlanKey) return undefined;
    const intervalId = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      const refreshInterval = liveConnectionState === "connected"
        ? VIEWER_STALE_AFTER_MS
        : VIEWER_FALLBACK_REFRESH_MS;
      if (Date.now() - lastRefreshAtRef.current >= refreshInterval) {
        void refresh();
      }
    }, VIEWER_POLL_CHECK_MS);
    return () => window.clearInterval(intervalId);
  }, [activePlanKey, canViewServices, liveConnectionState, refresh]);

  const currentPlanState: ViewerPlanState = !activePlanKey
    ? { kind: "idle" }
    : planState.kind !== "idle" &&
        planState.scopeKey === scopeKey &&
        planState.planKey === activePlanKey
      ? planState
      : { kind: "loading", scopeKey, planKey: activePlanKey };

  return {
    plan:
      currentPlanState.kind === "loaded" || currentPlanState.kind === "error"
        ? currentPlanState.plan
        : null,
    publicSnapshot:
      currentPlanState.kind === "loaded" || currentPlanState.kind === "error"
        ? currentPlanState.publicSnapshot
        : null,
    isLoadingPlan: currentPlanState.kind === "loading",
    liveConnectionState,
    authorizationFresh,
    planError:
      currentPlanState.kind === "error" ? currentPlanState.message : null,
    refresh: () => refresh({ force: true }),
  };
};

const CurrentServiceViewerTeamChatAction = () => {
  const chat = useChat();
  if (!chat?.available) return null;

  const unreadLabel = chat.unreadCount > 99 ? "99+" : String(chat.unreadCount);
  const ariaLabel = chat.unreadCount
    ? `Open Team Chat. ${chat.unreadCount} unread ${chat.unreadCount === 1 ? "message" : "messages"}.`
    : "Open Team Chat";

  return (
    <Button
      type="button"
      variant="tertiary"
      svg={MessageCircle}
      iconSize="sm"
      className="relative cursor-pointer border border-cyan-500/30 bg-cyan-950/30 text-neutral-100"
      aria-label={ariaLabel}
      onClick={() => {
        chat.openChat();
      }}
    >
      Team Chat
      {chat.unreadCount > 0 ? (
        <span
          className="min-w-5 rounded-full bg-cyan-400 px-1.5 py-0.5 text-center text-[10px] font-bold leading-none tabular-nums text-gray-950"
          aria-hidden="true"
        >
          {unreadLabel}
        </span>
      ) : null}
    </Button>
  );
};

const CurrentServiceViewerToolbar = ({
  options,
  selectedOccurrenceId,
  selectedValue,
  liveUpdatesDelayed,
  onSelect,
  onReturnToCurrent,
}: {
  options: Option[];
  selectedOccurrenceId: string | null;
  selectedValue: string;
  liveUpdatesDelayed: boolean;
  onSelect: (value: string) => void;
  onReturnToCurrent: () => void;
}) => (
  <div
    role="toolbar"
    aria-label="Current service toolbar"
    data-current-service-toolbar
    className="sticky top-0 z-20 flex w-full flex-wrap items-center gap-2 border border-neutral-700 bg-neutral-900 p-3 shadow-lg sm:gap-3 lg:grid lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]"
  >
    <div className="order-1 shrink-0 lg:col-start-1">
      <Button
        component="link"
        to="/home"
        variant="textLink"
        svg={ArrowLeft}
        className="shrink-0 cursor-pointer text-neutral-200"
      >
        Home
      </Button>
    </div>
    <div className="order-3 flex w-full min-w-0 flex-wrap items-center justify-center gap-2 lg:order-2 lg:col-start-2 lg:w-auto lg:flex-nowrap lg:justify-self-center lg:gap-3">
      {options.length > 0 ? (
        <Select
          label="Choose a service"
          labelLayout="inline"
          options={options}
          value={selectedValue}
          onChange={onSelect}
          className="w-full min-w-0 max-w-full max-lg:flex-col max-lg:items-stretch lg:w-auto"
          labelClassName="max-lg:w-full"
          selectClassName="w-full min-w-0 lg:w-auto lg:min-w-64"
          contentClassName="max-h-80"
        />
      ) : null}
      {selectedOccurrenceId ? (
        <Button
          variant="textLink"
          svg={RotateCcw}
          onClick={onReturnToCurrent}
          className="cursor-pointer text-neutral-200"
        >
          Return to current service
        </Button>
      ) : null}
    </div>
    <div className="order-2 ml-auto flex min-w-0 items-center justify-end gap-2 lg:order-3 lg:col-start-3 lg:ml-0 lg:justify-self-end">
      {liveUpdatesDelayed ? (
        <span
          role="status"
          aria-live="polite"
          className="max-w-40 text-right text-xs text-amber-200/80"
        >
          Live updates are delayed. Checking periodically.
        </span>
      ) : null}
      <CurrentServiceViewerTeamChatAction />
    </div>
  </div>
);

const CurrentServiceViewerFrame = ({
  topBar,
  children,
}: {
  topBar: ReactNode;
  children: ReactNode;
}) => (
  <main className="h-dvh overflow-x-hidden overflow-y-auto bg-neutral-950 text-neutral-100">
    {topBar}
    <div className="mx-auto max-w-3xl px-3 pb-24 pt-4 sm:px-5 sm:pb-28 sm:pt-6">
      {children}
    </div>
  </main>
);

const CurrentServiceViewerSkeleton = () => (
  <div
    role="status"
    aria-label="Loading service"
    className="animate-pulse space-y-4"
  >
    <div className="rounded-xl border border-neutral-700 bg-neutral-900/95 p-4 shadow-lg">
      <div className="h-5 w-2/5 rounded bg-neutral-700" />
      <div className="mt-3 h-3 w-1/3 rounded bg-neutral-800" />
      <div className="mt-5 h-9 w-full rounded bg-neutral-800" />
    </div>
    {["w-1/4", "w-2/5", "w-1/3"].map((width, index) => (
      <section key={index}>
        <div className={`mb-2 h-3 ${width} rounded bg-neutral-700`} />
        <div className="overflow-hidden rounded-xl border border-neutral-700 bg-neutral-900">
          <div className="h-14 border-b border-neutral-800" />
          <div className="h-14 border-b border-neutral-800" />
          <div className="h-14" />
        </div>
      </section>
    ))}
  </div>
);

const CurrentServiceViewer = () => {
  const {
    canViewServices = false,
    canViewTeams = false,
    sessionKind,
    userId = "",
    churchId = "",
    churchName = "",
    churchBranding,
  } = useContext(GlobalInfoContext) || {};
  const serviceTimes = useSelector(
    (state) => state.undoable.present.serviceTimes.list,
  );
  const scrollbarWidth = useSelector(
    (state) => state.undoable.present.preferences.scrollbarWidth,
  );
  const selection = useCurrentServiceViewerSelection(serviceTimes);
  const requiresDetailedSnapshot =
    canViewTeams || sessionKind === "workstation";
  const data = useCurrentServiceViewerData(
    churchId,
    userId,
    sessionKind || "",
    canViewServices,
    canViewTeams,
    requiresDetailedSnapshot,
    selection.occurrence,
  );
  const options = useMemo(
    () => buildCurrentServiceViewerOptions(selection.occurrences, selection.nowMs, selection.timeZone),
    [selection.nowMs, selection.occurrences, selection.timeZone],
  );
  const isOffline =
    typeof navigator !== "undefined" && navigator.onLine === false;
  const activePlanKey = selection.occurrence
    ? getServicePlanKey(selection.occurrence)
    : null;
  const hasPlanContent = Boolean(
    data.plan && data.plan.planKey === activePlanKey,
  );
  const hasPlanError = Boolean(data.planError);
  const fallbackBranding = useMemo(
    () => buildCurrentServiceViewerBranding(churchBranding),
    [churchBranding],
  );
  const topBar = (
    <CurrentServiceViewerToolbar
      options={options}
      selectedOccurrenceId={selection.selectedOccurrenceId}
      selectedValue={selection.occurrence?.occurrenceId ?? ""}
      liveUpdatesDelayed={
        canViewServices && (
          data.liveConnectionState === "disconnected" ||
          data.liveConnectionState === "unavailable"
        )
      }
      onSelect={selection.selectOccurrence}
      onReturnToCurrent={selection.returnToCurrent}
    />
  );
  if (!canViewServices) {
    return (
      <CurrentServiceViewerFrame topBar={topBar}>
        <section className="rounded-xl border border-neutral-700 bg-neutral-900/95 p-6 text-neutral-200 shadow-lg">
          <h1 className="text-xl font-semibold">Service viewer unavailable</h1>
          <p className="mt-2 text-sm text-neutral-300">
            This account does not have access to saved service plans. Ask a church
            administrator for service-plan viewing access.
          </p>
        </section>
      </CurrentServiceViewerFrame>
    );
  }

  if (!data.authorizationFresh) {
    return (
      <CurrentServiceViewerFrame topBar={topBar}>
        <section role="alert" className="rounded-xl border border-neutral-700 bg-neutral-900/95 p-6 text-neutral-200 shadow-lg">
          <h1 className="text-xl font-semibold">Access check needed</h1>
          <p className="mt-2 text-sm text-neutral-300">
            This information is hidden until WorshipSync can confirm your access.
          </p>
          <Button
            variant="secondary"
            onClick={() => window.location.reload()}
            className="mt-4 cursor-pointer"
          >
            Try again
          </Button>
        </section>
      </CurrentServiceViewerFrame>
    );
  }

  if (!selection.timeZone) {
    return (
      <CurrentServiceViewerFrame topBar={topBar}>
        <ChurchServiceTimeZoneNotice area="current service plans" />
      </CurrentServiceViewerFrame>
    );
  }

  if (selection.occurrence && data.isLoadingPlan) {
    return (
      <CurrentServiceViewerFrame topBar={topBar}>
        <CurrentServiceViewerSkeleton />
      </CurrentServiceViewerFrame>
    );
  }

  if (
    hasPlanContent &&
    requiresDetailedSnapshot &&
    !data.publicSnapshot
  ) {
    return (
      <CurrentServiceViewerFrame topBar={topBar}>
        <section role="alert" className="rounded-xl border border-red-400/40 bg-neutral-900/95 p-5 text-neutral-200 shadow-lg">
          <p>{data.planError || "Detailed service information is unavailable."}</p>
          <Button
            variant="secondary"
            onClick={() => void data.refresh()}
            className="mt-4 cursor-pointer"
          >
            Try again
          </Button>
        </section>
      </CurrentServiceViewerFrame>
    );
  }

  if (hasPlanContent) {
    return (
      <ServicePublicView
        scrollbarWidth={scrollbarWidth}
        snapshot={
          data.publicSnapshot ??
          buildServicePlanFlowSnapshot({
            plan: data.plan!,
            startsAt: selection.occurrence!.startsAt,
            churchName,
            branding: fallbackBranding,
            serverNowMs: selection.nowMs,
          })
        }
        error={data.planError || (isOffline ? "You are offline." : "")}
        onRefresh={() => void data.refresh()}
        pageHeader={topBar}
      />
    );
  }

  return (
    <CurrentServiceViewerFrame topBar={topBar}>
      {!selection.occurrence ? (
        <section className="rounded-xl border border-neutral-700 bg-neutral-900/95 p-5 text-neutral-300 shadow-lg">
          <p className="font-medium text-white">No current or upcoming services</p>
          <p className="mt-1 text-sm">
            There is no current or upcoming service in the available schedule window.
          </p>
        </section>
      ) : hasPlanError ? (
        <section role="alert" className="rounded-xl border border-red-400/40 bg-neutral-900/95 p-5 text-neutral-200 shadow-lg">
          <p>{data.planError}</p>
          <Button
            variant="secondary"
            onClick={() => void data.refresh()}
            className="mt-4 cursor-pointer"
          >
            Try again
          </Button>
        </section>
      ) : (
        <section className="rounded-xl border border-neutral-700 bg-neutral-900/95 p-5 text-neutral-300 shadow-lg">
          <p className="font-medium text-white">No Service Plan yet</p>
          <p className="mt-1 text-sm">
            No saved Service Plan has been created for this service.
          </p>
        </section>
      )}
    </CurrentServiceViewerFrame>
  );
};

export default CurrentServiceViewer;
