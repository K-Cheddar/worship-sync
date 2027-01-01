import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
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
import { useToast } from "../context/toastContext";
import { ChurchServiceTimeZoneNotice } from "./Teams/components/ChurchServiceTimeZoneGate";
import { useChat } from "../chat/ChatContext";
import { useSelector } from "../hooks";
import {
  getServicePlanViewer,
} from "../api/auth";
import type { TeamScheduleOccurrence } from "../api/authTypes";
import { getAuthenticatedSessionGeneration } from "../api/authErrorBus";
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
  findCurrentServiceOccurrenceByIdentity,
  getNextCurrentServiceRecommendationBoundaryAtMs,
  listCurrentServiceOccurrences,
  pickCurrentServiceOccurrence,
  type CurrentServiceResolutionReason,
} from "../utils/currentServiceResolution";
import {
  getServerTimeOffset,
  serverDate,
  subscribeServerTimeOffset,
} from "../utils/serverTime";
import { getServicePlanKey } from "../utils/servicePlanKeys";
import { calendarDateInTimeZone, serviceDateTimeInTimeZone } from "../utils/teamScheduleOccurrences";
import { formatPlainDate, parsePlainDate } from "../utils/plainDate";
import ServicePublicView, {
  CURRENT_SERVICE_VIEWER_READING_WIDTH_CLASS,
} from "./ServicePublicView";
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

export const useCurrentServiceViewerSelection = (
  services: ServiceTime[],
  servicesInitialized = true,
  scopeKey = "default",
) => {
  const timeZone = useChurchServiceTimeZone().timeZone;
  const serverTimeOffset = useSyncExternalStore(
    subscribeServerTimeOffset,
    getServerTimeOffset,
    getServerTimeOffset,
  );
  const [clockTick, setClockTick] = useState(0);
  const [pinnedSelection, setPinnedSelection] = useState<{
    scopeKey: string;
    occurrence: TeamScheduleOccurrence | null;
    isManual: boolean;
  } | null>(null);
  const [dismissedRecommendations, setDismissedRecommendations] = useState<{
    scopeKey: string;
    pairKeys: Set<string>;
  } | null>(null);
  const [recoveryNotice, setRecoveryNotice] = useState<{
    scopeKey: string;
    key: string;
    previousName: string;
    nextName: string;
  } | null>(null);
  const nowMs = serverDate().getTime();
  const windowDate = timeZone
    ? calendarDateInTimeZone(new Date(nowMs), timeZone)
    : "";
  const windowAnchorMs = timeZone && windowDate
    ? serviceDateTimeInTimeZone(windowDate, "12:00", timeZone)?.getTime() ?? nowMs
    : nowMs;
  const occurrences = useMemo(
    () => timeZone
      ? listCurrentServiceOccurrences(services, windowAnchorMs, {
        lookaheadDays: VIEWER_OCCURRENCE_LOOKAHEAD_DAYS,
        timeZone,
      })
      : [],
    [services, timeZone, windowAnchorMs],
  );
  const recommendedOccurrence = servicesInitialized && timeZone
    ? pickCurrentServiceOccurrence(occurrences, nowMs)
    : null;

  const activePinnedSelection = pinnedSelection?.scopeKey === scopeKey
    ? pinnedSelection
    : null;
  const canonicalPinnedOccurrence = useMemo(() => {
    const pinned = activePinnedSelection?.occurrence;
    if (!pinned) return null;
    if (!servicesInitialized) return pinned;
    if (!timeZone) return pinned;
    const matchingOccurrence = occurrences.find(
      (candidate) => candidate.occurrenceId === pinned.occurrenceId,
    ) ?? findCurrentServiceOccurrenceByIdentity(services, pinned, timeZone);
    return matchingOccurrence?.startsAt === pinned.startsAt
      ? matchingOccurrence
      : null;
  }, [activePinnedSelection, occurrences, services, servicesInitialized, timeZone]);
  const displayedOccurrence = canonicalPinnedOccurrence ?? recommendedOccurrence;
  const isPinnedOccurrenceInvalid = Boolean(
    activePinnedSelection?.occurrence &&
    !canonicalPinnedOccurrence,
  );

  const dismissedPairKeys = dismissedRecommendations?.scopeKey === scopeKey
    ? dismissedRecommendations.pairKeys
    : new Set<string>();

  const handoverPairKey = !activePinnedSelection?.isManual &&
    displayedOccurrence &&
    recommendedOccurrence &&
    displayedOccurrence.occurrenceId !== recommendedOccurrence.occurrenceId &&
    Date.parse(recommendedOccurrence.startsAt) > Date.parse(displayedOccurrence.startsAt)
    ? JSON.stringify([
      scopeKey,
      displayedOccurrence.occurrenceId,
      recommendedOccurrence.occurrenceId,
    ])
    : null;
  const handoverRecommendation = handoverPairKey ? recommendedOccurrence : null;
  const handoverDismissed = Boolean(
    handoverPairKey && dismissedPairKeys.has(handoverPairKey),
  );

  const currentSelectionRef = useRef<{
    scopeKey: string;
    displayedOccurrence: TeamScheduleOccurrence | null;
    recommendedOccurrence: TeamScheduleOccurrence | null;
    occurrences: TeamScheduleOccurrence[];
    isManual: boolean;
  } | null>(null);
  useLayoutEffect(() => {
    currentSelectionRef.current = {
      scopeKey,
      displayedOccurrence,
      recommendedOccurrence,
      occurrences,
      isManual: Boolean(activePinnedSelection?.isManual),
    };
  }, [
    activePinnedSelection?.isManual,
    displayedOccurrence,
    occurrences,
    recommendedOccurrence,
    scopeKey,
  ]);

  useEffect(() => {
    if (pinnedSelection?.scopeKey === scopeKey) return;
    setPinnedSelection({ scopeKey, occurrence: null, isManual: false });
    setDismissedRecommendations({ scopeKey, pairKeys: new Set() });
    setRecoveryNotice(null);
  }, [pinnedSelection?.scopeKey, scopeKey]);

  useEffect(() => {
    if (
      !servicesInitialized ||
      !recommendedOccurrence ||
      activePinnedSelection?.occurrence
    ) return;
    setPinnedSelection({
      scopeKey,
      occurrence: recommendedOccurrence,
      isManual: false,
    });
  }, [
    activePinnedSelection?.occurrence,
    recommendedOccurrence,
    scopeKey,
    servicesInitialized,
  ]);

  useEffect(() => {
    if (!isPinnedOccurrenceInvalid || !activePinnedSelection?.occurrence) return;
    const previous = activePinnedSelection.occurrence;
    setRecoveryNotice({
      scopeKey,
      key: `${previous.occurrenceId}:${previous.startsAt}`,
      previousName: previous.name,
      nextName: recommendedOccurrence?.name ?? "",
    });
    setPinnedSelection({
      scopeKey,
      occurrence: recommendedOccurrence,
      isManual: false,
    });
  }, [
    activePinnedSelection?.occurrence,
    isPinnedOccurrenceInvalid,
    recommendedOccurrence,
    scopeKey,
  ]);

  useEffect(() => {
    if (!timeZone) return undefined;
    const nextDate = parsePlainDate(calendarDateInTimeZone(new Date(nowMs), timeZone));
    nextDate?.setDate(nextDate.getDate() + 1);
    const boundary = nextDate
      ? serviceDateTimeInTimeZone(formatPlainDate(nextDate), "00:00", timeZone)?.getTime() ?? Number.POSITIVE_INFINITY
      : Number.POSITIVE_INFINITY;
    const recommendationBoundary = getNextCurrentServiceRecommendationBoundaryAtMs(
      occurrences,
      nowMs,
    );
    const nextAt = Math.min(
      recommendationBoundary ?? Number.POSITIVE_INFINITY,
      boundary,
    );
    if (!Number.isFinite(nextAt)) return;
    const timeoutId = window.setTimeout(
      () => setClockTick((tick) => tick + 1),
      Math.max(0, nextAt - serverDate().getTime()),
    );
    return () => window.clearTimeout(timeoutId);
  }, [nowMs, occurrences, serverTimeOffset, clockTick, timeZone]);

  const selectOccurrence = useCallback((occurrenceId: string) => {
    const current = currentSelectionRef.current;
    const selected = current?.occurrences.find(
      (candidate) => candidate.occurrenceId === occurrenceId,
    );
    if (
      !servicesInitialized ||
      !current ||
      current.scopeKey !== scopeKey ||
      !selected
    ) return;
    setPinnedSelection({ scopeKey, occurrence: selected, isManual: true });
  }, [scopeKey, servicesInitialized]);

  const returnToCurrent = useCallback(() => {
    const current = currentSelectionRef.current;
    if (!servicesInitialized || !current || current.scopeKey !== scopeKey) return;
    setPinnedSelection({
      scopeKey,
      occurrence: current.recommendedOccurrence,
      isManual: false,
    });
  }, [scopeKey, servicesInitialized]);

  const dismissRecommendation = useCallback((pairKey: string) => {
    if (currentSelectionRef.current?.scopeKey !== scopeKey) return;
    setDismissedRecommendations((current) => {
      const keys = current?.scopeKey === scopeKey
        ? new Set(current.pairKeys)
        : new Set<string>();
      keys.add(pairKey);
      return { scopeKey, pairKeys: keys };
    });
  }, [scopeKey]);

  const switchToRecommendation = useCallback((pairKey: string) => {
    const current = currentSelectionRef.current;
    if (
      !current ||
      current.scopeKey !== scopeKey ||
      current.isManual ||
      !current.displayedOccurrence ||
      !current.recommendedOccurrence
    ) return false;
    const currentPairKey = JSON.stringify([
      scopeKey,
      current.displayedOccurrence.occurrenceId,
      current.recommendedOccurrence.occurrenceId,
    ]);
    if (
      currentPairKey !== pairKey ||
      Date.parse(current.recommendedOccurrence.startsAt) <=
        Date.parse(current.displayedOccurrence.startsAt)
    ) return false;
    setPinnedSelection({
      scopeKey,
      occurrence: current.recommendedOccurrence,
      isManual: false,
    });
    dismissRecommendation(pairKey);
    return true;
  }, [dismissRecommendation, scopeKey]);

  const reconcileClock = useCallback(() => {
    setClockTick((tick) => tick + 1);
  }, []);
  useSyncOnReconnect(reconcileClock);

  return {
    timeZone,
    occurrences,
    occurrence: displayedOccurrence ?? null,
    recommendedOccurrence,
    selectedOccurrenceId: activePinnedSelection?.isManual
      ? displayedOccurrence?.occurrenceId ?? null
      : null,
    showReturnToCurrent: servicesInitialized && Boolean(
      activePinnedSelection?.isManual ||
      displayedOccurrence?.occurrenceId !== recommendedOccurrence?.occurrenceId,
    ),
    handoverPairKey,
    handoverRecommendation,
    handoverDismissed,
    dismissRecommendation,
    switchToRecommendation,
    recoveryNotice: recoveryNotice?.scopeKey === scopeKey ? recoveryNotice : null,
    scopeKey,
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
  refresh: () => Promise<void>;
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
    promise: Promise<void>;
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
    if (!churchId || !canViewServices || !activePlanKey) return;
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
        ) return;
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
          return;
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
      })
      .catch((error: unknown) => {
        if (
          requestId !== detailRequestIdRef.current ||
          scopeKeyRef.current !== scopeKey ||
          activePlanKeyRef.current !== activePlanKey
        ) return;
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
        const inFlight = refreshInFlightRef.current;
        if (inFlight?.churchId === churchId && inFlight.planKey === activePlanKey) return;
        void refresh({ force: true, preserveLoadedPlan: true });
        return;
      }
      if (isServicePlanInvalidationEvent(event)) {
        if (event.type === "service-plan-removed") {
          planCacheRef.current.delete(event.planKey);
        }
        if (event.planKey === activePlanKeyRef.current) {
          void refresh({ force: true, preserveLoadedPlan: true });
        }
      }
    },
    [activePlanKey, churchId, refresh],
  );

  const { connectionState: liveConnectionState } = useServicePlanLiveSync(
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
  showReturnToCurrent,
  selectedValue,
  liveUpdatesDelayed,
  onSelect,
  onReturnToCurrent,
}: {
  options: Option[];
  showReturnToCurrent: boolean;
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
      {showReturnToCurrent ? (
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
    <div
      data-testid="current-service-viewer-content"
      className={`mx-auto w-full ${CURRENT_SERVICE_VIEWER_READING_WIDTH_CLASS} px-3 pb-24 pt-4 sm:px-5 sm:pb-28 sm:pt-6`}
    >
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
  const servicesInitialized = useSelector(
    (state) => state.undoable.present.serviceTimes.isInitialized,
  );
  const scrollbarWidth = useSelector(
    (state) => state.undoable.present.preferences.scrollbarWidth,
  );
  const selectionScopeKey = JSON.stringify([
    churchId,
    userId,
    sessionKind || "",
    canViewServices,
    getAuthenticatedSessionGeneration(),
  ]);
  const selection = useCurrentServiceViewerSelection(
    serviceTimes,
    servicesInitialized,
    selectionScopeKey,
  );
  const {
    dismissRecommendation,
    handoverDismissed,
    handoverPairKey,
    handoverRecommendation,
    occurrence: displayedOccurrence,
    recoveryNotice,
    switchToRecommendation,
    timeZone,
  } = selection;
  const { showToast, removeToast } = useToast();
  const activeHandoverToastRef = useRef<{ pairKey: string; toastId: string } | null>(null);
  const shownRecoveryNoticeRef = useRef("");

  useEffect(() => {
    const pairKey = handoverPairKey;
    const nextOccurrence = handoverRecommendation;
    if (
      !pairKey ||
      !nextOccurrence ||
      !displayedOccurrence ||
      handoverDismissed
    ) {
      const active = activeHandoverToastRef.current;
      if (active) {
        removeToast(active.toastId);
        activeHandoverToastRef.current = null;
      }
      return undefined;
    }

    const existing = activeHandoverToastRef.current;
    if (existing?.pairKey === pairKey) return undefined;
    if (existing) removeToast(existing.toastId);

    const formattedStart = formatOccurrenceOptionDate(
      nextOccurrence.startsAt,
      timeZone || "UTC",
    );
    const toastId = showToast({
      variant: "info",
      position: "bottom-center",
      persist: true,
      onClose: () => dismissRecommendation(pairKey),
      children: (currentToastId) => (
        <div className="max-w-[min(34rem,calc(100vw-2rem))] px-1">
          <p className="text-sm font-semibold text-white">Next service available</p>
          <p className="mt-1 text-sm text-neutral-100">
            {nextOccurrence.name} · {formattedStart}
          </p>
          <p className="mt-2 text-xs leading-5 text-neutral-300">
            Would you like to switch to the next service or continue viewing the current service?
          </p>
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <Button
              variant="secondary"
              className="min-h-10 cursor-pointer text-xs sm:text-sm"
              onClick={() => {
                dismissRecommendation(pairKey);
                removeToast(currentToastId);
              }}
            >
              Stay here
            </Button>
            <Button
              variant="primary"
              className="min-h-10 cursor-pointer text-xs sm:text-sm"
              onClick={() => {
                if (switchToRecommendation(pairKey)) {
                  removeToast(currentToastId);
                }
              }}
            >
              Switch service
            </Button>
          </div>
        </div>
      ),
    });
    activeHandoverToastRef.current = { pairKey, toastId };
    return () => {
      const active = activeHandoverToastRef.current;
      if (active?.pairKey === pairKey) {
        removeToast(active.toastId);
        activeHandoverToastRef.current = null;
      }
    };
  }, [
    removeToast,
    dismissRecommendation,
    handoverDismissed,
    handoverPairKey,
    handoverRecommendation,
    displayedOccurrence,
    switchToRecommendation,
    timeZone,
    showToast,
  ]);

  useEffect(() => {
    const notice = recoveryNotice;
    if (!notice || shownRecoveryNoticeRef.current === notice.key) return;
    shownRecoveryNoticeRef.current = notice.key;
    showToast({
      variant: "warning",
      position: "top-center",
      duration: 12000,
      message: notice.nextName
        ? `${notice.previousName} is no longer on the schedule. Showing ${notice.nextName}.`
        : `${notice.previousName} is no longer on the schedule.`,
    });
  }, [recoveryNotice, showToast]);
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
  const optionOccurrences = selection.occurrence && !selection.occurrences.some(
    (candidate) => candidate.occurrenceId === selection.occurrence?.occurrenceId,
  )
    ? [...selection.occurrences, selection.occurrence].sort(
      (left, right) => Date.parse(left.startsAt) - Date.parse(right.startsAt),
    )
    : selection.occurrences;
  const options = useMemo(
    () => buildCurrentServiceViewerOptions(optionOccurrences, selection.nowMs, selection.timeZone),
    [optionOccurrences, selection.nowMs, selection.timeZone],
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
      showReturnToCurrent={selection.showReturnToCurrent}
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
        layoutVariant="current-service-viewer"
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
