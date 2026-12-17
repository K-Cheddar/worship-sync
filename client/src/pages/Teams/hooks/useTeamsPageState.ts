import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  getTeamScheduleDetail,
  getTeamsBootstrap,
  listServicePlans,
  reorderTeamPositions,
  type TeamSchedulePayload,
} from "../../../api/auth";
import { GlobalInfoContext } from "../../../context/globalInfo";
import { useToast } from "../../../context/toastContext";
import { useDispatch, useSelector } from "../../../hooks";
import type { RootState } from "../../../store/store";
import {
  AUTOSAVE_DEBOUNCE_KEYS,
  autosaveIndicatorSlice,
} from "../../../store/autosaveIndicatorSlice";
import { resolveChurchToolbarLogoUrls } from "../../../utils/churchBranding";
import { normalizeUsPhoneNumberForComparison } from "../../../utils/phoneNumber";
import { teamsDataKeys } from "../teamsConstants";
import type { TeamsData, TeamsDataKey, TeamsScheduleDrafts } from "../types";
import type { ServicePlanSummary } from "../../../types/servicePlan";
import {
  buildTeamsDataFromBootstrap,
  emptyData,
  applyTeamEntityDeletionLocally,
  isActive,
  scheduleDraftsMatch,
  sortPositionsByOrder,
  sortTeamsDataKey,
  toTeamService,
  upsertListItem,
} from "../teamsUtils";
import {
  readScheduleDrafts,
  writeScheduleDrafts,
  writeSelectedScheduleId,
} from "../teamsLocalStore";
import {
  getApiErrorStatus,
  showApiErrorToast,
} from "../../../utils/apiErrorToast";
import { SCHEDULE_DRAFT_PERSIST_DELAY_MS } from "../schedule/scheduleDraftUtils";
import { normalizeTeamsForSelectors } from "../teamsSelectors";
import {
  isServicePlanTemplateRemovedEvent,
  isServicePlanTemplateUpdatedEvent,
  useTeamsLiveSync,
  type ServicePlanTemplateRemovedEvent,
  type ServicePlanTemplatesInvalidatedEvent,
  type ServicePlanTemplateUpdatedEvent,
  type TeamsStreamEvent,
} from "./useTeamsLiveSync";
import {
  isHydratedSchedule,
  type TeamsScheduleAccess,
  type TeamPosition,
  type TeamRosterMember,
  type TeamSchedule,
  type TeamScheduleSummary,
} from "../../../api/authTypes";
import { scheduleDateRangesOverlap } from "../schedule/scheduleConflicts";
import { getAvailableTeamsNavSections } from "../teamsNavSections";

// After a local optimistic edit, ignore inbound bootstraps/pushes for this long so a
// slightly-stale server snapshot (or an echo of our own change) can't revert it.
const LOCAL_EDIT_COOLDOWN_MS = 3000;
const TEAMS_FOCUS_REFRESH_MAX_AGE_MS = 5 * 60 * 1000;
// Keep the "Syncing…" toolbar chip visible at least this long after the last
// teams save settles, so a fast REST round-trip still registers visually.
const TEAMS_AUTOSAVE_LINGER_MS = 800;

// Structural equality for a teams collection, used to decide whether a fetched
// snapshot actually changed before applying it. Preferred over `JSON.stringify`
// comparison: it short-circuits on the first difference (cheaper than
// serializing whole collections), is insensitive to object
// key order (no false "changed" from server vs. locally-built objects), and —
// unlike an updatedAt/length signature — can never miss a real change. Arrays
// stay order-sensitive, which is correct: collection ordering is meaningful and
// server-stable.
const deepEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null
  ) {
    return false;
  }
  const aIsArray = Array.isArray(a);
  if (aIsArray !== Array.isArray(b)) return false;
  if (aIsArray) {
    const arrA = a as unknown[];
    const arrB = b as unknown[];
    if (arrA.length !== arrB.length) return false;
    for (let i = 0; i < arrA.length; i += 1) {
      if (!deepEqual(arrA[i], arrB[i])) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);
  if (keysA.length !== Object.keys(objB).length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(objB, key)) return false;
    if (!deepEqual(objA[key], objB[key])) return false;
  }
  return true;
};

const teamsDataKeyEquals = (a: unknown, b: unknown) => deepEqual(a, b);

export const useTeamsPageState = (
  onTemplateEvent?: (
    event: ServicePlanTemplateUpdatedEvent | ServicePlanTemplateRemovedEvent | ServicePlanTemplatesInvalidatedEvent,
  ) => boolean | void | Promise<boolean | void>,
  onRecovery?: () => void,
) => {
  const context = useContext(GlobalInfoContext);
  const { showToast } = useToast();
  const dispatch = useDispatch();
  const churchId = context?.churchId || "";
  const identityScopeKey = [
    churchId,
    context?.sessionKind || "",
    context?.sessionKind === "human" ? context.userId : "",
  ].join(":");
  const identityScopeRef = useRef(identityScopeKey);
  identityScopeRef.current = identityScopeKey;
  const canViewTeams = Boolean(context?.canViewTeams);
  const canEditTeams = Boolean(context?.canEditTeams);
  const canEditTeam = useCallback(
    (teamId: string) => Boolean(context?.canEditTeam?.(teamId)),
    [context],
  );
  const canEditAnyTeam = useMemo(
    () =>
      canEditTeams ||
      Object.values(context?.permissions?.teamScopes || {}).some(
        (permission) => permission === "edit",
      ),
    [canEditTeams, context?.permissions?.teamScopes],
  );
  const sharedServices = useSelector(
    (state: RootState) => state.undoable.present.serviceTimes.list,
  );
  const [data, setData] = useState<TeamsData>(emptyData);
  const [loading, setLoading] = useState(true);
  const [membershipAccessGranted, setMembershipAccessGranted] = useState(false);
  const [scheduleAccess, setScheduleAccess] = useState<TeamsScheduleAccess | null>(null);
  const [selfMemberIdentity, setSelfMemberIdentity] = useState<{
    scopeKey: string;
    memberId: string | null;
  }>({ scopeKey: identityScopeKey, memberId: null });
  const selfMemberId = selfMemberIdentity.scopeKey === identityScopeKey
    ? selfMemberIdentity.memberId
    : null;
  const updateSelfMemberIdentity = useCallback((memberId: string | null | undefined) => {
    const normalizedMemberId = typeof memberId === "string" && memberId
      ? memberId
      : null;
    setSelfMemberIdentity((current) =>
      current.scopeKey === identityScopeKey && current.memberId === normalizedMemberId
        ? current
        : { scopeKey: identityScopeKey, memberId: normalizedMemberId },
    );
  }, [identityScopeKey]);
  const [accessDenied, setAccessDenied] = useState(false);
  const [editableMemberIds, setEditableMemberIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [teamProfileReadyMemberIds, setTeamProfileReadyMemberIds] = useState<Set<string>>(
    () => new Set(),
  );
  const invalidateMemberEditability = useCallback((memberId: string) => {
    setEditableMemberIds((current) => {
      if (!current.has(memberId)) return current;
      const next = new Set(current);
      next.delete(memberId);
      return next;
    });
  }, []);
  const invalidateTeamProfileReadiness = useCallback((memberId: string) => {
    setTeamProfileReadyMemberIds((current) => {
      if (!current.has(memberId)) return current;
      const next = new Set(current);
      next.delete(memberId);
      return next;
    });
  }, []);
  const [selectedScheduleId, setSelectedScheduleId] = useState("");
  const [scheduleHydrationRequestId, setScheduleHydrationRequestId] = useState("");
  const [servicePlanSummariesState, setServicePlanSummariesState] = useState<{
    churchId: string;
    identityScopeKey: string;
    plans: ServicePlanSummary[];
  } | null>(null);
  const servicePlanSummaryRequestRef = useRef<Promise<boolean> | null>(null);
  const [scheduleDrafts, setScheduleDrafts] = useState<TeamsScheduleDrafts>({});
  const dataRef = useRef(data);
  const selectedScheduleIdRef = useRef(selectedScheduleId);
  const scheduleDraftsRef = useRef(scheduleDrafts);
  const draftPersistTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  // Latest churchId, read inside async loads to skip stale-church writes after
  // the active church changes mid-request.
  const churchIdRef = useRef(churchId);
  // Time at which this church's bootstrap was last accepted as current.
  const lastSuccessfulBootstrapAtRef = useRef(0);
  // Timestamp of the last local optimistic edit, used to gate inbound sync.
  const lastLocalEditAtRef = useRef(0);
  // A request started before a local edit must not apply its older detail after
  // the short edit cooldown has elapsed.
  const localTeamsEditGenerationRef = useRef(0);
  // Number of teams saves still in flight (schedule grid, position reorder, …).
  // Schedule assignment saves in particular are serialized and can take longer
  // than the fixed edit cooldown to drain; inbound sync stays gated while any
  // remain so a bootstrap/SSE can't apply a server snapshot missing not-yet-saved
  // edits.
  const pendingTeamsSavesRef = useRef(0);
  const positionReorderQueuesRef = useRef(new Map<string, Promise<void>>());
  const positionReorderVersionsRef = useRef(new Map<string, number>());
  const persistedPositionsByTeamRef = useRef(new Map<string, TeamPosition[]>());
  // Set while an inbound (bootstrap/SSE) change is being applied so it isn't mistaken
  // for a local edit — applying a remote update must not start the local-edit
  // cooldown (which would needlessly defer further inbound syncs).
  const applyingRemoteRef = useRef(false);
  // Separate in-flight gate for background bootstrap recovery so it never trips
  // `refresh`'s own dedupe (which keys off refreshInFlightRef + bootstrapLoadRef).
  const backgroundRefreshInFlightRef = useRef(false);
  const backgroundRefreshPromiseRef = useRef<Promise<void> | null>(null);
  const smsEligibilityRefreshVersionsRef = useRef(new Map<string, number>());
  // Cleared on unmount so a background request that resolves after the page is gone
  // doesn't apply state (mirrors refresh's isCancelled guard).
  const isMountedRef = useRef(true);
  const accessDeniedRef = useRef(false);
  const deferredRefreshTimeoutRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const teamsStreamRefreshTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const teamsStreamRefreshInFlightRef = useRef(false);
  const teamsStreamRefreshPendingRef = useRef(false);
  // Drives the global "Synced ⇄ Syncing…" toolbar chip for teams edits. Counts
  // real saves in flight (not cache writes — there is no cache); a single
  // begin/end pair is dispatched per active burst, with a short linger so a fast
  // round-trip is still visible.
  const teamsAutosaveDepthRef = useRef(0);
  const teamsAutosaveActiveRef = useRef(false);
  const teamsAutosaveEndTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const toolbarLogos = useMemo(
    () => resolveChurchToolbarLogoUrls(context?.churchBranding),
    [context?.churchBranding],
  );
  const churchName = context?.churchName?.trim() || "";

  useEffect(() => {
    churchIdRef.current = churchId;
  }, [churchId]);

  useEffect(() => {
    lastSuccessfulBootstrapAtRef.current = 0;
    accessDeniedRef.current = false;
    setAccessDenied(false);
    setMembershipAccessGranted(false);
    setScheduleAccess(null);
    setEditableMemberIds(new Set());
    setTeamProfileReadyMemberIds(new Set());
  }, [churchId]);

  useEffect(() => {
    dataRef.current = data;
  }, [data]);

  useEffect(() => {
    if (pendingTeamsSavesRef.current > 0 || !churchId) return;
    const positionsByTeam = new Map<string, TeamPosition[]>();
    data.positions.forEach((position) => {
      const current = positionsByTeam.get(position.teamId) || [];
      current.push(position);
      positionsByTeam.set(position.teamId, current);
    });
    positionsByTeam.forEach((positions, teamId) => {
      persistedPositionsByTeamRef.current.set(`${churchId}:${teamId}`, positions);
    });
  }, [churchId, data.positions]);

  useEffect(() => {
    selectedScheduleIdRef.current = selectedScheduleId;
  }, [selectedScheduleId]);

  useEffect(() => {
    scheduleDraftsRef.current = scheduleDrafts;
  }, [scheduleDrafts]);

  // Restore per-church drafts. A saved schedule selection is only meaningful
  // when the operator explicitly opens one from history or a restore link.
  useEffect(() => {
    if (!churchId) return;
    const storedDrafts = readScheduleDrafts(churchId);
    scheduleDraftsRef.current = storedDrafts;
    setScheduleDrafts(storedDrafts);
  }, [churchId]);

  // Show the toolbar autosave chip while teams edits are saving. begin is
  // dispatched once per burst (depth 0→1); end is deferred by a short linger so
  // a fast save still flips the chip visibly, and is cancelled if another save
  // starts during the linger. Driven by real saves (there is no cache to write).
  const beginTeamsAutosave = useCallback(() => {
    teamsAutosaveDepthRef.current += 1;
    if (teamsAutosaveEndTimerRef.current) {
      clearTimeout(teamsAutosaveEndTimerRef.current);
      teamsAutosaveEndTimerRef.current = null;
    }
    if (!teamsAutosaveActiveRef.current) {
      teamsAutosaveActiveRef.current = true;
      dispatch(
        autosaveIndicatorSlice.actions.beginKeyedDebouncedSave(
          AUTOSAVE_DEBOUNCE_KEYS.teams,
        ),
      );
    }
  }, [dispatch]);

  const endTeamsAutosave = useCallback(() => {
    teamsAutosaveDepthRef.current = Math.max(
      0,
      teamsAutosaveDepthRef.current - 1,
    );
    if (teamsAutosaveDepthRef.current > 0 || teamsAutosaveEndTimerRef.current) {
      return;
    }
    teamsAutosaveEndTimerRef.current = setTimeout(() => {
      teamsAutosaveEndTimerRef.current = null;
      if (teamsAutosaveActiveRef.current) {
        teamsAutosaveActiveRef.current = false;
        dispatch(
          autosaveIndicatorSlice.actions.endKeyedDebouncedSave(
            AUTOSAVE_DEBOUNCE_KEYS.teams,
          ),
        );
      }
    }, TEAMS_AUTOSAVE_LINGER_MS);
  }, [dispatch]);

  // Balance the indicator on unmount so the global chip can't get stuck on
  // "Syncing…" if the page leaves while a save (or linger) is outstanding.
  useEffect(
    () => () => {
      if (teamsAutosaveEndTimerRef.current) {
        clearTimeout(teamsAutosaveEndTimerRef.current);
        teamsAutosaveEndTimerRef.current = null;
      }
      if (teamsAutosaveActiveRef.current) {
        teamsAutosaveActiveRef.current = false;
        dispatch(
          autosaveIndicatorSlice.actions.endKeyedDebouncedSave(
            AUTOSAVE_DEBOUNCE_KEYS.teams,
          ),
        );
      }
    },
    [dispatch],
  );

  const updateDataLocal = useCallback(
    (updater: (current: TeamsData) => TeamsData) => {
      // Start the inbound-sync cooldown for genuine local edits (not remote
      // applies). The autosave chip is driven by the real save via
      // `trackTeamsSave`, not by this optimistic apply — so "Syncing…" reflects
      // an actual in-flight save rather than flashing after one has completed.
      if (!applyingRemoteRef.current) {
        lastLocalEditAtRef.current = Date.now();
        localTeamsEditGenerationRef.current += 1;
      }
      setData(updater);
    },
    [],
  );

  // Wrap an in-flight teams save (schedule assignments from the grid,
  // position reorders, …) so inbound sync stays gated until it settles: the
  // cooldown stays "hot" for the full drain of the serialized save queue, plus a
  // short tail after the last save lands. Also drives the toolbar autosave chip
  // off the real save lifecycle, so "Syncing…" means a save is actually pending.
  const trackTeamsSave = useCallback(
    <T>(run: Promise<T>): Promise<T> => {
      pendingTeamsSavesRef.current += 1;
      lastLocalEditAtRef.current = Date.now();
      localTeamsEditGenerationRef.current += 1;
      beginTeamsAutosave();
      run
        .catch(() => undefined)
        .finally(() => {
          pendingTeamsSavesRef.current = Math.max(
            0,
            pendingTeamsSavesRef.current - 1,
          );
          lastLocalEditAtRef.current = Date.now();
          endTeamsAutosave();
        });
      return run;
    },
    [beginTeamsAutosave, endTeamsAutosave],
  );

  const updateSelectedScheduleId = useCallback(
    (scheduleId: string, hydrate = false) => {
      // Note: changing which schedule is in view is not a data edit, so it must
      // NOT start the local-edit cooldown — doing so would needlessly block
      // inbound SSE/bootstrap grid updates for a few seconds after every dropdown
      // switch. Only edits to schedule data set lastLocalEditAtRef.
      setSelectedScheduleId(scheduleId);
      selectedScheduleIdRef.current = scheduleId;
      setScheduleHydrationRequestId(hydrate ? scheduleId : "");
      writeSelectedScheduleId(churchId, scheduleId);
    },
    [churchId],
  );

  const persistScheduleDrafts = useCallback(() => {
    if (!canEditAnyTeam) return;
    writeScheduleDrafts(churchId, scheduleDraftsRef.current);
  }, [canEditAnyTeam, churchId]);

  const updateScheduleDraft = useCallback(
    (draftKey: string, draft: TeamSchedulePayload) => {
      if (!canEditAnyTeam) return;
      if (scheduleDraftsMatch(scheduleDraftsRef.current[draftKey], draft)) {
        return;
      }
      scheduleDraftsRef.current = {
        ...scheduleDraftsRef.current,
        [draftKey]: draft,
      };
      // Reflect the write in React state right away so consumers like the
      // schedule form (which seeds from persistedDraft the moment it opens, as
      // happens on "Copy schedule") see it immediately. The localStorage write
      // is debounced below to avoid serializing on every keystroke.
      setScheduleDrafts(scheduleDraftsRef.current);
      if (draftPersistTimeoutRef.current) {
        clearTimeout(draftPersistTimeoutRef.current);
      }
      draftPersistTimeoutRef.current = setTimeout(() => {
        draftPersistTimeoutRef.current = null;
        persistScheduleDrafts();
      }, SCHEDULE_DRAFT_PERSIST_DELAY_MS);
    },
    [canEditAnyTeam, persistScheduleDrafts],
  );

  const flushScheduleDraft = useCallback(
    (draftKey: string, draft: TeamSchedulePayload) => {
      if (!canEditAnyTeam) return;
      if (scheduleDraftsMatch(scheduleDraftsRef.current[draftKey], draft)) {
        if (draftPersistTimeoutRef.current) {
          clearTimeout(draftPersistTimeoutRef.current);
          draftPersistTimeoutRef.current = null;
        }
        return;
      }
      scheduleDraftsRef.current = {
        ...scheduleDraftsRef.current,
        [draftKey]: draft,
      };
      setScheduleDrafts(scheduleDraftsRef.current);
      if (draftPersistTimeoutRef.current) {
        clearTimeout(draftPersistTimeoutRef.current);
        draftPersistTimeoutRef.current = null;
      }
      persistScheduleDrafts();
    },
    [canEditAnyTeam, persistScheduleDrafts],
  );

  /** Drop a draft key (e.g. clear `"new"` after a successful create). */
  const clearScheduleDraft = useCallback(
    (draftKey: string) => {
      if (!canEditAnyTeam) return;
      if (!(draftKey in scheduleDraftsRef.current)) {
        if (draftPersistTimeoutRef.current) {
          clearTimeout(draftPersistTimeoutRef.current);
          draftPersistTimeoutRef.current = null;
        }
        return;
      }
      const nextDrafts = { ...scheduleDraftsRef.current };
      delete nextDrafts[draftKey];
      scheduleDraftsRef.current = nextDrafts;
      setScheduleDrafts(nextDrafts);
      if (draftPersistTimeoutRef.current) {
        clearTimeout(draftPersistTimeoutRef.current);
        draftPersistTimeoutRef.current = null;
      }
      persistScheduleDrafts();
    },
    [canEditAnyTeam, persistScheduleDrafts],
  );

  // Schedules hydrated on demand this session, kept so a bootstrap refetch (which
  // returns out-of-window schedules as summaries) doesn't blank the open grid.
  const hydratedSchedulesRef = useRef(new Map<string, TeamSchedule>());
  // All bootstrap projections share one generation so an older response cannot
  // overwrite a newer invalidation or restore data after access is revoked.
  const teamsProjectionVersionRef = useRef(0);
  const teamsCacheExpiredRef = useRef(false);

  const expireTeamsAuthorization = useCallback(() => {
    teamsProjectionVersionRef.current += 1;
    teamsCacheExpiredRef.current = true;
    updateSelfMemberIdentity(null);
    setEditableMemberIds(new Set());
    setTeamProfileReadyMemberIds(new Set());
    setScheduleAccess(null);
    dataRef.current = emptyData;
    setData(emptyData);
    hydratedSchedulesRef.current.clear();
    setSelectedScheduleId("");
    selectedScheduleIdRef.current = "";
    setScheduleHydrationRequestId("");
  }, [updateSelfMemberIdentity]);

  const denyTeamsAccess = useCallback(() => {
    teamsProjectionVersionRef.current += 1;
    teamsCacheExpiredRef.current = false;
    accessDeniedRef.current = true;
    setAccessDenied(true);
    setMembershipAccessGranted(false);
    updateSelfMemberIdentity(null);
    setEditableMemberIds(new Set());
    setTeamProfileReadyMemberIds(new Set());
    setScheduleAccess(null);
    dataRef.current = emptyData;
    setData(emptyData);
    hydratedSchedulesRef.current.clear();
    setSelectedScheduleId("");
    selectedScheduleIdRef.current = "";
    setScheduleHydrationRequestId("");
  }, [updateSelfMemberIdentity]);

  /**
   * Re-applies retained hydration over a freshly fetched schedule list. Fresh
   * summary fields win — only the assignment maps, which the summary omits, are
   * carried over.
   *
   * Retained maps must track local saves (including clears). Otherwise a
   * bootstrap summary after clearing a microphone / assignment resurrects the
   * pre-clear map from this ref and the clear never sticks.
   */
  const withRetainedHydration = useCallback(
    (schedules: (TeamSchedule | TeamScheduleSummary)[]) => {
      if (hydratedSchedulesRef.current.size === 0) return schedules;
      return schedules.map((schedule) => {
        if (isHydratedSchedule(schedule)) {
          hydratedSchedulesRef.current.set(schedule.scheduleId, schedule);
          return schedule;
        }
        const retained = hydratedSchedulesRef.current.get(schedule.scheduleId);
        if (!retained) return schedule;
        const { assignmentsOmitted: _omitted, ...freshSummary } = schedule;
        return { ...retained, ...freshSummary };
      });
    },
    [],
  );

  const refreshInFlightRef = useRef(false);
  // Holds the in-flight bootstrap load so a concurrent/superseding refresh can
  // await it (and resolve `loading` off its result) instead of firing a
  // duplicate request.
  const bootstrapLoadRef = useRef<Promise<void> | null>(null);
  const bootstrapLoadScopeRef = useRef("");
  // Warn at most once per session if the server reports a truncated (capped) view.
  const truncationWarnedRef = useRef(false);

  const refresh = useCallback(
    async (isCancelled: () => boolean = () => false) => {
      if (accessDeniedRef.current) return;
      if (!churchId) {
        if (!isCancelled()) setLoading(false);
        return;
      }
      // If a bootstrap load is already running, don't fire a second one. Wait for
      // it and then resolve our own loading state off its result. This keeps
      // `loading` from getting stranded when an in-flight refresh is superseded by
      // a re-run — e.g. StrictMode's mount/cleanup/mount, or a dependency settling
      // mid-load — where the original (now "cancelled") call would otherwise never
      // clear loading and the re-run would bail without doing anything.
      if (refreshInFlightRef.current) {
        const pending = bootstrapLoadRef.current;
        const pendingScope = bootstrapLoadScopeRef.current;
        try {
          if (pending) await pending;
        } catch {
          // The owning refresh surfaces its own error toast; we only mirror the
          // loading state here.
        } finally {
          if (!isCancelled()) setLoading(false);
        }
        if (
          isCancelled() ||
          identityScopeRef.current !== identityScopeKey ||
          pendingScope === identityScopeKey
        ) return;
      }

      refreshInFlightRef.current = true;
      // The fetch + state application runs to completion independently of any
      // single caller's cancellation, so the data still lands when a superseding
      // re-run is waiting on it. Stale writes after a real church switch are
      // guarded by comparing against the latest churchId instead.
      const load = (async () => {
        const projectionVersion = ++teamsProjectionVersionRef.current;
        const response = await getTeamsBootstrap(churchId);
        if (
          projectionVersion !== teamsProjectionVersionRef.current ||
          churchIdRef.current !== churchId ||
          identityScopeRef.current !== identityScopeKey
        ) return;
        accessDeniedRef.current = false;
        setAccessDenied(false);
        setMembershipAccessGranted(true);
        setScheduleAccess(response.scheduleAccess || null);
        updateSelfMemberIdentity(response.selfMemberId);
        setEditableMemberIds(new Set(response.editableMemberIds || []));
        setTeamProfileReadyMemberIds(new Set(response.teamProfileReadyMemberIds || []));
        const nextData = buildTeamsDataFromBootstrap(response);
        nextData.schedules = withRetainedHydration(nextData.schedules);
        lastSuccessfulBootstrapAtRef.current = Date.now();
        const nextSelectedScheduleId =
          selectedScheduleIdRef.current &&
          nextData.schedules.some(
            (schedule) => schedule.scheduleId === selectedScheduleIdRef.current,
          )
            ? selectedScheduleIdRef.current
            : "";
        setData(nextData);
        setSelectedScheduleId(nextSelectedScheduleId);
        selectedScheduleIdRef.current = nextSelectedScheduleId;
        // Keep localStorage in step when the bootstrap falls back to a different
        // schedule (e.g. the persisted one no longer exists), so a reload doesn't
        // briefly restore a stale id.
        writeSelectedScheduleId(churchId, nextSelectedScheduleId);
        if (response.truncated && !truncationWarnedRef.current) {
          truncationWarnedRef.current = true;
          showToast(
            "This church has more teams data than we can load at once, so some rows may be missing. Please contact support.",
            "neutral",
          );
        }
      })();
      bootstrapLoadRef.current = load;
      bootstrapLoadScopeRef.current = identityScopeKey;

      try {
        await load;
      } catch (error) {
        if (
          getApiErrorStatus(error) === 403 &&
          churchIdRef.current === churchId &&
          identityScopeRef.current === identityScopeKey
        ) {
          denyTeamsAccess();
        } else if (!isCancelled()) {
          showApiErrorToast(showToast, error, "Could not load teams.");
        }
      } finally {
        if (bootstrapLoadRef.current === load) {
          refreshInFlightRef.current = false;
          bootstrapLoadRef.current = null;
          bootstrapLoadScopeRef.current = "";
        }
        if (!isCancelled()) setLoading(false);
      }
    },
    [
      churchId,
      denyTeamsAccess,
      identityScopeKey,
      showToast,
      updateSelfMemberIdentity,
      withRetainedHydration,
    ],
  );

  useEffect(() => {
    let cancelled = false;
    void refresh(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  const upsertData = useCallback(
    <K extends TeamsDataKey>(
      key: K,
      idField: string,
      item: NonNullable<TeamsData[K]> extends Array<infer T> ? T : never,
      replaceId?: string,
    ) => {
      if (key === "schedules") {
        const schedule = item as TeamSchedule | TeamScheduleSummary;
        if (replaceId) {
          hydratedSchedulesRef.current.delete(replaceId);
        }
        // Keep retained maps in lockstep with local saves. A later bootstrap
        // summary reuses this ref for assignment/mic maps; a stale entry would
        // resurrect a microphone (or person) the operator just cleared.
        if (isHydratedSchedule(schedule)) {
          hydratedSchedulesRef.current.set(schedule.scheduleId, schedule);
        }
      }
      updateDataLocal((current) => {
        const list = current[key];
        return {
          ...current,
          [key]: sortTeamsDataKey(
            key,
            upsertListItem(
              list as Record<string, unknown>[],
              idField,
              item as Record<string, unknown>,
              replaceId,
            ) as TeamsData[K],
          ),
        };
      });
    },
    [updateDataLocal],
  );

  const removeData = useCallback(
    <K extends keyof TeamsData>(key: K, _idField: string, id: string) => {
      if (key === "schedules") {
        hydratedSchedulesRef.current.delete(id);
      }
      updateDataLocal((current) =>
        applyTeamEntityDeletionLocally(current, key as TeamsDataKey, id),
      );
    },
    [updateDataLocal],
  );

  // Persist a new position order for one team. Each drag updates the view at
  // once, while that team's requests stay in order so an older save cannot land
  // after a newer selection. Other teams keep independent save queues.
  const reorderPositions = useCallback(
    async (teamId: string, orderedPositionIds: string[]) => {
      if (!canEditAnyTeam || !canEditTeam(teamId)) return;
      const churchIdAtStart = churchId;
      const scopeKey = `${churchIdAtStart}:${teamId}`;
      const version = (positionReorderVersionsRef.current.get(scopeKey) || 0) + 1;
      positionReorderVersionsRef.current.set(scopeKey, version);
      const initialTeamPositions = dataRef.current.positions.filter(
        (position) => position.teamId === teamId,
      );
      if (!persistedPositionsByTeamRef.current.has(scopeKey)) {
        persistedPositionsByTeamRef.current.set(scopeKey, initialTeamPositions);
      }
      const orderById = new Map(
        orderedPositionIds.map((positionId, index) => [positionId, index]),
      );
      updateDataLocal((current) => ({
        ...current,
        positions: sortPositionsByOrder(
          current.positions.map((position) =>
            orderById.has(position.positionId)
              ? { ...position, order: orderById.get(position.positionId) }
              : position,
          ),
        ),
      }));
      const previousRequest = positionReorderQueuesRef.current.get(scopeKey) || Promise.resolve();
      const persist = previousRequest.then(async () => {
        const result = await reorderTeamPositions(churchIdAtStart, {
          teamId,
          positionIds: orderedPositionIds,
        });
        if (churchIdRef.current !== churchIdAtStart) return result;

        const persisted = persistedPositionsByTeamRef.current.get(scopeKey) || initialTeamPositions;
        const persistedById = new Map(persisted.map((position) => [position.positionId, position]));
        result.positions.forEach((position) => persistedById.set(position.positionId, position));
        const nextPersisted = [...persistedById.values()];
        persistedPositionsByTeamRef.current.set(scopeKey, nextPersisted);

        if (positionReorderVersionsRef.current.get(scopeKey) === version) {
          updateDataLocal((current) => ({
            ...current,
            positions: sortPositionsByOrder([
              ...current.positions.filter((position) => position.teamId !== teamId),
              ...nextPersisted,
            ]),
          }));
        }
        return result;
      });
      const handled = persist.catch(async (error: unknown) => {
        const isCurrentRequest =
          churchIdRef.current === churchIdAtStart &&
          positionReorderVersionsRef.current.get(scopeKey) === version;
        if (isCurrentRequest) {
          let authoritativePositions: TeamPosition[] | null = null;
          try {
            const response = await getTeamsBootstrap(churchIdAtStart);
            const serverPositions = buildTeamsDataFromBootstrap(response).positions
              .filter((position) => position.teamId === teamId);
            authoritativePositions = serverPositions;
          } catch {
            // Fall back to the last confirmed save below. The original save
            // error remains visible so this reconciliation is never a success signal.
          }

          if (
            churchIdRef.current === churchIdAtStart &&
            positionReorderVersionsRef.current.get(scopeKey) === version
          ) {
            const savedPositions = authoritativePositions ||
              persistedPositionsByTeamRef.current.get(scopeKey) || initialTeamPositions;
            if (authoritativePositions) {
              persistedPositionsByTeamRef.current.set(scopeKey, authoritativePositions);
            }
            updateDataLocal((current) => ({
              ...current,
              positions: sortPositionsByOrder([
                ...current.positions.filter((position) => position.teamId !== teamId),
                ...savedPositions,
              ]),
            }));
            showApiErrorToast(showToast, error, "Could not reorder positions.");
          }
        }
        throw error;
      });
      const queueEntry = handled.then(() => undefined, () => undefined);
      positionReorderQueuesRef.current.set(scopeKey, queueEntry);
      try {
        // Keep remote bootstrap/push application and the global save indicator
        // pending through both persistence and any failure reconciliation.
        await trackTeamsSave(handled);
      } catch {
        // The current request's failure was reported after authoritative
        // reconciliation; event handlers should not leak a rejected promise.
      } finally {
        if (positionReorderQueuesRef.current.get(scopeKey) === queueEntry) {
          positionReorderQueuesRef.current.delete(scopeKey);
        }
      }
    },
    [
      canEditAnyTeam,
      canEditTeam,
      churchId,
      showToast,
      trackTeamsSave,
      updateDataLocal,
    ],
  );

  // True while a local optimistic edit is still settling, or while any teams
  // save is still in flight. Inbound syncs are held off in this window so they
  // can't revert the edit (or an echo of it), or apply a server snapshot that
  // predates a still-pending save.
  const isLocalEditCoolingDown = useCallback(
    () =>
      pendingTeamsSavesRef.current > 0 ||
      Date.now() - lastLocalEditAtRef.current < LOCAL_EDIT_COOLDOWN_MS,
    [],
  );

  const applyTeamsProjection = useCallback((response: Awaited<ReturnType<typeof getTeamsBootstrap>>) => {
    accessDeniedRef.current = false;
    setAccessDenied(false);
    setMembershipAccessGranted(true);
    setScheduleAccess(response.scheduleAccess || null);
    updateSelfMemberIdentity(response.selfMemberId);
    setEditableMemberIds(new Set(response.editableMemberIds || []));
    setTeamProfileReadyMemberIds(new Set(response.teamProfileReadyMemberIds || []));
    const nextData = buildTeamsDataFromBootstrap(response);
    nextData.schedules = withRetainedHydration(nextData.schedules);
    const changedKeys = teamsDataKeys.filter(
      (key) => !teamsDataKeyEquals(dataRef.current[key], nextData[key]),
    );
    lastSuccessfulBootstrapAtRef.current = Date.now();
    if (changedKeys.length === 0) return;
    setData((current) => {
      let merged = current;
      changedKeys.forEach((key) => {
        merged = { ...merged, [key]: nextData[key] };
      });
      return merged;
    });
    if (changedKeys.includes("schedules")) {
      const current = selectedScheduleIdRef.current;
      const nextSelectedScheduleId =
        current &&
        nextData.schedules.some((schedule) => schedule.scheduleId === current)
          ? current
          : "";
      setSelectedScheduleId(nextSelectedScheduleId);
      selectedScheduleIdRef.current = nextSelectedScheduleId;
      writeSelectedScheduleId(churchId, nextSelectedScheduleId);
    }
  }, [churchId, updateSelfMemberIdentity, withRetainedHydration]);

  const loadTeamsProjection = useCallback(async (ignoreLocalEditCooldown: boolean) => {
    const projectionVersion = ++teamsProjectionVersionRef.current;
    const response = await getTeamsBootstrap(churchId);
    if (
      projectionVersion !== teamsProjectionVersionRef.current ||
      !isMountedRef.current ||
      churchIdRef.current !== churchId ||
      identityScopeRef.current !== identityScopeKey
    ) return;
    if (!ignoreLocalEditCooldown && isLocalEditCoolingDown()) return;
    applyTeamsProjection(response);
  }, [applyTeamsProjection, churchId, identityScopeKey, isLocalEditCoolingDown]);

  // Silent background bootstrap used for SSE reconnect recovery and as a
  // bounded stale-on-focus fallback. Unlike `refresh`, it never toggles
  // `loading`, diff-gates unchanged data, and bails out while a local edit is
  // settling so it cannot clobber optimistic state.
  const backgroundRefresh = useCallback(async () => {
    if (!churchId || accessDeniedRef.current) return;
    if (refreshInFlightRef.current || backgroundRefreshInFlightRef.current) return;
    if (isLocalEditCoolingDown()) return;
    backgroundRefreshInFlightRef.current = true;
    const load = loadTeamsProjection(false);
    backgroundRefreshPromiseRef.current = load;
    try {
      await load;
    } catch (error) {
      if (
        getApiErrorStatus(error) === 403 &&
        churchIdRef.current === churchId &&
        identityScopeRef.current === identityScopeKey
      ) {
        denyTeamsAccess();
        return;
      }
      console.error("Could not background-sync teams.", error);
    } finally {
      backgroundRefreshInFlightRef.current = false;
      backgroundRefreshPromiseRef.current = null;
    }
  }, [churchId, denyTeamsAccess, identityScopeKey, isLocalEditCoolingDown, loadTeamsProjection]);

  // Authorization changes caused by roster mutations require a fresh server
  // projection even during the ordinary local-edit cooldown. Wait out older
  // bootstrap work first so a pre-mutation response cannot land after this one.
  const reconcileTeamsProjection = useCallback(async () => {
    if (!churchId || accessDeniedRef.current) return;
    await Promise.allSettled([
      refreshInFlightRef.current ? bootstrapLoadRef.current : null,
      backgroundRefreshPromiseRef.current,
    ].filter((pending): pending is Promise<void> => Boolean(pending)));
    if (!isMountedRef.current || churchIdRef.current !== churchId || accessDeniedRef.current) return;
    if (backgroundRefreshInFlightRef.current) {
      await backgroundRefreshPromiseRef.current;
      if (!isMountedRef.current || churchIdRef.current !== churchId) return;
    }
    backgroundRefreshInFlightRef.current = true;
    const load = loadTeamsProjection(true);
    backgroundRefreshPromiseRef.current = load;
    try {
      await load;
    } catch (error) {
      if (
        getApiErrorStatus(error) === 403 &&
        churchIdRef.current === churchId &&
        identityScopeRef.current === identityScopeKey
      ) {
        denyTeamsAccess();
        return;
      }
      console.error("Could not reconcile Teams projection after roster mutation.", error);
    } finally {
      backgroundRefreshInFlightRef.current = false;
      backgroundRefreshPromiseRef.current = null;
    }
  }, [churchId, denyTeamsAccess, identityScopeKey, loadTeamsProjection]);

  const refreshMemberSmsEligibility = useCallback(async (
    memberId: string,
    expectedPhoneNumber: string,
    previousPhoneNumber: string,
  ) => {
    const churchIdAtStart = churchId;
    if (!churchIdAtStart || accessDeniedRef.current) {
      throw new Error("Teams access is unavailable.");
    }
    const requestKey = `${churchIdAtStart}:${memberId}`;
    const requestVersion = (smsEligibilityRefreshVersionsRef.current.get(requestKey) || 0) + 1;
    smsEligibilityRefreshVersionsRef.current.set(requestKey, requestVersion);
    const expectedPhone = normalizeUsPhoneNumberForComparison(expectedPhoneNumber);
    const previousPhone = normalizeUsPhoneNumberForComparison(previousPhoneNumber);

    // A bootstrap that began before the member save can contain the old phone
    // and eligibility. Let it settle, then fetch a fresh server projection.
    await Promise.allSettled([
      refreshInFlightRef.current ? bootstrapLoadRef.current : null,
      backgroundRefreshPromiseRef.current,
    ].filter((pending): pending is Promise<void> => Boolean(pending)));
    if (
      !isMountedRef.current ||
      churchIdRef.current !== churchIdAtStart ||
      smsEligibilityRefreshVersionsRef.current.get(requestKey) !== requestVersion
    ) return;

    const response = await getTeamsBootstrap(churchIdAtStart);
    if (
      !isMountedRef.current ||
      churchIdRef.current !== churchIdAtStart ||
      smsEligibilityRefreshVersionsRef.current.get(requestKey) !== requestVersion
    ) return;

    const serverMember = response.members?.find((member) => member.memberId === memberId);
    if (
      !serverMember ||
      normalizeUsPhoneNumberForComparison(serverMember.phoneNumber) !== expectedPhone
    ) throw new Error("The member's phone number changed before text message status loaded.");

    const eligibility = response.smsEligibilityByMemberId?.[memberId];
    if (!eligibility) throw new Error("The server did not return text message eligibility.");
    if (normalizeUsPhoneNumberForComparison(eligibility.phoneNumber) !== expectedPhone) {
      throw new Error("The server returned text message status for a different phone number.");
    }
    applyingRemoteRef.current = true;
    try {
      setData((current) => {
        const currentMember = current.members.find((member) => member.memberId === memberId);
        if (!currentMember) return current;

        const currentPhone = normalizeUsPhoneNumberForComparison(currentMember.phoneNumber);
        if (currentPhone !== expectedPhone && currentPhone !== previousPhone) return current;

        return {
          ...current,
          members: sortTeamsDataKey("members", current.members.map((member) => member.memberId === memberId
            ? { ...member, phoneNumber: serverMember.phoneNumber }
            : member)),
          smsEligibilityByMemberId: {
            ...current.smsEligibilityByMemberId,
            [memberId]: eligibility,
          },
        };
      });
    } finally {
      applyingRemoteRef.current = false;
    }
  }, [churchId]);

  // Merge server-hydrated schedules over their summaries in place, keeping list
  // order stable so the picker and grid don't reshuffle when hydration lands.
  const mergeHydratedSchedules = useCallback(
    (hydrated: TeamSchedule[], projectedMembers: TeamRosterMember[] = []) => {
      if (hydrated.length === 0) return;
      const byId = new Map(
        hydrated.map((schedule) => [schedule.scheduleId, schedule]),
      );
      hydrated.forEach((schedule) => {
        hydratedSchedulesRef.current.set(schedule.scheduleId, schedule);
      });
      // A hydration response is remote data, not a local edit: applying it must
      // not start the inbound-sync cooldown.
      applyingRemoteRef.current = true;
      try {
        updateDataLocal((current) => {
          let changed = false;
          const schedules = current.schedules.map((schedule) => {
            const next = byId.get(schedule.scheduleId);
            if (!next) return schedule;
            changed = true;
            return next;
          });
          if (!changed && projectedMembers.length === 0) return current;
          const referencedScheduleAliases = new Set<string>();
          for (const schedule of schedules) {
            if (!isHydratedSchedule(schedule)) continue;
            for (const cells of Object.values(schedule.assignments)) {
              for (const cell of Object.values(cells || {})) {
                for (const memberId of [
                  cell?.primaryMemberId,
                  ...(Array.isArray(cell?.shadows) ? cell.shadows.map((shadow) => shadow?.memberId) : []),
                ]) {
                  if (typeof memberId === "string" && (memberId.startsWith("published:") || memberId.startsWith("assigned:"))) {
                    referencedScheduleAliases.add(memberId);
                  }
                }
              }
            }
          }
          const memberById = new Map(current.members.map((member) => [member.memberId, member]));
          projectedMembers.forEach((member) => memberById.set(member.memberId, member));
          const members = [...memberById.values()].filter((member) =>
            (!member.memberId.startsWith("published:") && !member.memberId.startsWith("assigned:")) ||
            referencedScheduleAliases.has(member.memberId),
          );
          return { ...current, ...(changed ? { schedules } : {}), members };
        });
      } finally {
        applyingRemoteRef.current = false;
      }
    },
    [updateDataLocal],
  );

  // Schedules whose hydration is already done or in flight, so re-selecting one
  // (or a re-render) doesn't refetch. Cleared on church switch.
  const hydratedScheduleIdsRef = useRef(new Set<string>());
  const [hydratingScheduleId, setHydratingScheduleId] = useState("");
  /** Ids `hydrateSchedules` is currently fetching, so a surface reading their
   * cells can say "loading" instead of rendering an empty roster. */
  const [hydratingScheduleIds, setHydratingScheduleIds] = useState<string[]>(
    [],
  );

  useEffect(() => {
    hydratedScheduleIdsRef.current = new Set<string>();
  }, [churchId]);

  /**
   * Fetch assignment maps for schedules the bootstrap only summarized.
   *
   * The grid hydrates whatever schedule is open (below); this is for the
   * surfaces that read one date's cells without opening a grid at all — the
   * plan's "Who's serving" panel and its microphone rows. The hydration window
   * is roughly a month back and two forward, so a plan outside it would
   * otherwise render an empty roster that looks exactly like nobody being
   * scheduled.
   *
   * Deduped through the same ref the grid uses, so opening a plan and then its
   * schedule doesn't fetch twice. A failed id is released for a later retry.
   */
  const hydrateSchedules = useCallback(
    async (scheduleIds: string[]) => {
      const churchIdAtStart = churchIdRef.current;
      const pending = scheduleIds.filter(
        (scheduleId) =>
          scheduleId && !hydratedScheduleIdsRef.current.has(scheduleId),
      );
      if (!pending.length || !churchIdAtStart) return;
      pending.forEach((scheduleId) =>
        hydratedScheduleIdsRef.current.add(scheduleId),
      );
      setHydratingScheduleIds((current) => [...current, ...pending]);
      try {
        const results = await Promise.allSettled(
          pending.map((scheduleId) =>
            getTeamScheduleDetail(churchIdAtStart, scheduleId),
          ),
        );
        if (!isMountedRef.current || churchIdRef.current !== churchIdAtStart) {
          return;
        }
        // One schedule failing must not discard the ones that arrived — a
        // partly-loaded roster still beats a blank one.
        results.forEach((result, index) => {
          if (result.status === "rejected") {
            hydratedScheduleIdsRef.current.delete(pending[index]);
          }
        });
        const fulfilled = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
        mergeHydratedSchedules(
          fulfilled.flatMap((value) => [value.schedule, ...(value.relatedSchedules || [])]),
          fulfilled.flatMap((value) => value.members || []),
        );
        if (results.some((result) => result.status === "rejected")) {
          showToast("Could not load this date's assignments.", "error");
        }
      } finally {
        if (isMountedRef.current) {
          setHydratingScheduleIds((current) =>
            current.filter((scheduleId) => !pending.includes(scheduleId)),
          );
        }
      }
    },
    [mergeHydratedSchedules, showToast],
  );

  // Hydrate the open schedule on demand. The bootstrap only ships assignment
  // maps for schedules near today, so opening an older or further-out one
  // fetches its cells — plus the overlapping other-team schedules the grid needs
  // for cross-team conflict warnings. Even when the open schedule was included
  // in full, fetch its detail if an overlapping other-team schedule is only a
  // summary: Auto-fill must not plan with incomplete conflict data.
  useEffect(() => {
    if (
      !churchId ||
      !selectedScheduleId ||
      scheduleHydrationRequestId !== selectedScheduleId
    ) return undefined;
    if (hydratedScheduleIdsRef.current.has(selectedScheduleId)) {
      setScheduleHydrationRequestId("");
      return undefined;
    }
    const currentSchedules = dataRef.current.schedules;
    const selected = currentSchedules.find(
      (schedule) => schedule.scheduleId === selectedScheduleId,
    );
    if (!selected) return undefined;
    const hasUnhydratedOverlappingTeamSchedule = currentSchedules.some(
      (schedule) =>
        schedule.scheduleId !== selected.scheduleId &&
        schedule.teamId !== selected.teamId &&
        !schedule.archivedAt &&
        !isHydratedSchedule(schedule) &&
        scheduleDateRangesOverlap(selected, schedule),
    );
    if (isHydratedSchedule(selected) && !hasUnhydratedOverlappingTeamSchedule) {
      setScheduleHydrationRequestId("");
      return undefined;
    }

    let cancelled = false;
    let completed = false;
    hydratedScheduleIdsRef.current.add(selectedScheduleId);
    setHydratingScheduleId(selectedScheduleId);
    (async () => {
      try {
        const response = await getTeamScheduleDetail(
          churchId,
          selectedScheduleId,
        );
        if (cancelled || !isMountedRef.current) return;
        if (churchIdRef.current !== churchId) return;
        const currentById = new Map(
          dataRef.current.schedules.map((schedule) => [schedule.scheduleId, schedule]),
        );
        const stillExisting = [
          response.schedule,
          ...(response.relatedSchedules || []),
        ].filter((schedule) => {
          const current = currentById.get(schedule.scheduleId);
          return current !== undefined && !isHydratedSchedule(current);
        });
        if (stillExisting.length > 0) mergeHydratedSchedules(stillExisting, response.members || []);
        completed = true;
      } catch (error) {
        // Allow a retry on the next selection rather than stranding the grid on
        // a summary forever.
        hydratedScheduleIdsRef.current.delete(selectedScheduleId);
        if (cancelled || !isMountedRef.current) return;
        showApiErrorToast(showToast, error, "Could not load this schedule.");
      } finally {
        if (!cancelled && isMountedRef.current) {
          setHydratingScheduleId("");
          setScheduleHydrationRequestId("");
        }
      }
    })();

    return () => {
      cancelled = true;
      if (!completed) hydratedScheduleIdsRef.current.delete(selectedScheduleId);
    };
  }, [
    churchId,
    mergeHydratedSchedules,
    selectedScheduleId,
    scheduleHydrationRequestId,
    showToast,
  ]);

  // Run a guarded background refresh once the local-edit cooldown clears. Used
  // when a live event or reconnect recovery arrives mid-edit.
  const scheduleDeferredBackgroundRefresh = useCallback(() => {
    if (deferredRefreshTimeoutRef.current) return;
    deferredRefreshTimeoutRef.current = setTimeout(() => {
      deferredRefreshTimeoutRef.current = null;
      if (isLocalEditCoolingDown()) {
        scheduleDeferredBackgroundRefresh();
      } else {
        void backgroundRefresh();
      }
    }, LOCAL_EDIT_COOLDOWN_MS);
  }, [backgroundRefresh, isLocalEditCoolingDown]);

  const refreshServicePlanSummaries = useCallback(() => {
    if (!churchId || !context?.canViewServices) return Promise.resolve(false);
    if (servicePlanSummaryRequestRef.current) return servicePlanSummaryRequestRef.current;
    const requestChurchId = churchId;
    const requestIdentity = identityScopeKey;
    const request = listServicePlans(requestChurchId)
      .then((response) => {
        if (
          churchIdRef.current !== requestChurchId ||
          identityScopeRef.current !== requestIdentity ||
          !isMountedRef.current
        ) return false;
        setServicePlanSummariesState({
          churchId: requestChurchId,
          identityScopeKey: requestIdentity,
          plans: response.servicePlans || [],
        });
        return true;
      })
      .catch((error: unknown) => {
        if (churchIdRef.current === requestChurchId && identityScopeRef.current === requestIdentity) {
          console.error("Could not refresh service plan summaries after a live change.", error);
        }
        return false;
      })
      .finally(() => {
        if (servicePlanSummaryRequestRef.current === request) {
          servicePlanSummaryRequestRef.current = null;
        }
      });
    servicePlanSummaryRequestRef.current = request;
    return request;
  }, [churchId, context?.canViewServices, identityScopeKey]);

  const refreshTeamsFromStream = useCallback(async () => {
    if (!churchId || accessDeniedRef.current) return false;
    if (teamsStreamRefreshInFlightRef.current) {
      teamsStreamRefreshPendingRef.current = true;
      return false;
    }
    teamsStreamRefreshInFlightRef.current = true;
    let refreshed = true;
    try {
      do {
        teamsStreamRefreshPendingRef.current = false;
        if (isLocalEditCoolingDown()) {
          teamsStreamRefreshPendingRef.current = true;
          scheduleDeferredBackgroundRefresh();
          refreshed = false;
          break;
        }
        const requestChurchId = churchId;
        const requestIdentity = identityScopeKey;
        const projectionVersion = ++teamsProjectionVersionRef.current;
        const requestedScheduleId = selectedScheduleIdRef.current;
        hydratedSchedulesRef.current.clear();
        hydratedScheduleIdsRef.current.clear();
        try {
          const projection = await getTeamsBootstrap(requestChurchId);
          if (projectionVersion !== teamsProjectionVersionRef.current || !isMountedRef.current || churchIdRef.current !== requestChurchId || identityScopeRef.current !== requestIdentity) {
            refreshed = false;
            break;
          }
          if (isLocalEditCoolingDown()) {
            teamsStreamRefreshPendingRef.current = true;
            scheduleDeferredBackgroundRefresh();
            refreshed = false;
            break;
          }
          applyTeamsProjection(projection);
          if (requestedScheduleId && selectedScheduleIdRef.current === requestedScheduleId) {
            try {
              const detail = await getTeamScheduleDetail(requestChurchId, requestedScheduleId);
              if (projectionVersion === teamsProjectionVersionRef.current && isMountedRef.current && churchIdRef.current === requestChurchId && identityScopeRef.current === requestIdentity && selectedScheduleIdRef.current === requestedScheduleId) {
                mergeHydratedSchedules([detail.schedule, ...(detail.relatedSchedules || [])], detail.members || []);
              }
            } catch (error) {
              if (getApiErrorStatus(error) === 403) {
                denyTeamsAccess();
                refreshed = false;
                break;
              }
              if (getApiErrorStatus(error) !== 404) {
                console.error("Could not refresh the selected team schedule.", error);
                refreshed = false;
              }
            }
          }
        } catch (error) {
          if (getApiErrorStatus(error) === 403 && churchIdRef.current === requestChurchId && identityScopeRef.current === requestIdentity) {
            denyTeamsAccess();
            refreshed = false;
            break;
          }
          console.error("Could not refresh Teams after a live change.", error);
          refreshed = false;
          break;
        }
      } while (teamsStreamRefreshPendingRef.current);
    } finally {
      teamsStreamRefreshInFlightRef.current = false;
      if (teamsStreamRefreshPendingRef.current && isMountedRef.current) {
        teamsStreamRefreshPendingRef.current = false;
        teamsStreamRefreshTimeoutRef.current = setTimeout(() => {
          teamsStreamRefreshTimeoutRef.current = null;
          void refreshTeamsFromStream();
        }, 300);
      }
    }
    return refreshed;
  }, [applyTeamsProjection, churchId, denyTeamsAccess, identityScopeKey, isLocalEditCoolingDown, mergeHydratedSchedules, scheduleDeferredBackgroundRefresh]);

  const refreshSelectedScheduleFromStream = useCallback(async (scheduleIds: string[]) => {
    const scheduleId = scheduleIds.length === 1 ? scheduleIds[0] : "";
    const requestChurchId = churchId;
    const requestIdentity = identityScopeKey;
    const localEditGeneration = localTeamsEditGenerationRef.current;
    if (
      !scheduleId ||
      !requestChurchId ||
      accessDeniedRef.current ||
      selectedScheduleIdRef.current !== scheduleId
    ) return await refreshTeamsFromStream();
    if (isLocalEditCoolingDown()) {
      scheduleDeferredBackgroundRefresh();
      return false;
    }

    const projectionVersion = ++teamsProjectionVersionRef.current;
    try {
      const detail = await getTeamScheduleDetail(requestChurchId, scheduleId);
      if (
        projectionVersion !== teamsProjectionVersionRef.current ||
        !isMountedRef.current ||
        churchIdRef.current !== requestChurchId ||
        identityScopeRef.current !== requestIdentity
      ) return false;
      if (localTeamsEditGenerationRef.current !== localEditGeneration) {
        if (isLocalEditCoolingDown()) {
          scheduleDeferredBackgroundRefresh();
          return false;
        }
        return await refreshTeamsFromStream();
      }
      if (selectedScheduleIdRef.current !== scheduleId || isLocalEditCoolingDown()) {
        scheduleDeferredBackgroundRefresh();
        return false;
      }
      mergeHydratedSchedules([detail.schedule, ...(detail.relatedSchedules || [])], detail.members || []);
      return true;
    } catch (error) {
      if (getApiErrorStatus(error) === 403) {
        if (churchIdRef.current === requestChurchId && identityScopeRef.current === requestIdentity) {
          denyTeamsAccess();
        }
        return false;
      }
      if (getApiErrorStatus(error) === 404) return await refreshTeamsFromStream();
      console.error("Could not refresh the selected team schedule after a live change.", error);
      return await refreshTeamsFromStream();
    }
  }, [churchId, denyTeamsAccess, identityScopeKey, isLocalEditCoolingDown, mergeHydratedSchedules, refreshTeamsFromStream, scheduleDeferredBackgroundRefresh]);

  // Apply protected invalidations through the narrowest refresh justified by
  // the event. Cross-instance and coalesced changes without an exact schedule
  // identity continue through the full authorized bootstrap path.
  const applyTeamsStreamEvent = useCallback(
    async (event: TeamsStreamEvent) => {
      if (event.type === "access-revoked") {
        denyTeamsAccess();
        return true;
      }
      if (event.type === "authorization-expired") {
        expireTeamsAuthorization();
        return true;
      }
      if (event.type === "teams-data-changed") {
        const scope = event.scope || "all";
        if (scope === "teams" || scope === "all") {
          if (
            scope === "teams" &&
            Array.isArray(event.scheduleIds) &&
            event.scheduleIds.length > 0 &&
            event.scheduleIds.every((scheduleId) => typeof scheduleId === "string" && scheduleId.trim())
          ) {
            return await refreshSelectedScheduleFromStream(
              [...new Set(event.scheduleIds.map((scheduleId) => scheduleId.trim()))],
            );
          }
          return await refreshTeamsFromStream();
        }
        if (scope === "service-plans" || scope === "all") {
          return await refreshServicePlanSummaries();
        }
        if (scope === "templates" || scope === "all") {
          return await onTemplateEvent?.({ type: "service-plan-templates-invalidated" });
        }
        return true;
      }
      if (
        event.type === "schedule-updated" &&
        "schedule" in event &&
        event.schedule
      ) {
        if (isLocalEditCoolingDown()) {
          scheduleDeferredBackgroundRefresh();
          return;
        }
        applyingRemoteRef.current = true;
        try {
          upsertData("schedules", "scheduleId", event.schedule as TeamSchedule);
        } finally {
          applyingRemoteRef.current = false;
        }
        return true;
      }
      if (
        event.type === "schedule-removed" &&
        "scheduleId" in event &&
        event.scheduleId
      ) {
        if (isLocalEditCoolingDown()) {
          scheduleDeferredBackgroundRefresh();
          return;
        }
        const removedId = event.scheduleId as string;
        applyingRemoteRef.current = true;
        try {
          removeData("schedules", "scheduleId", removedId);
        } finally {
          applyingRemoteRef.current = false;
        }
        // Another admin removed/archived this schedule. If it was the one we had
        // open, move to another active one so the grid doesn't strand on a
        // now-missing id (mirrors backgroundRefresh's reselection).
        if (selectedScheduleIdRef.current === removedId) {
          const remaining = dataRef.current.schedules.filter(
            (schedule) => schedule.scheduleId !== removedId,
          );
          const nextSelectedScheduleId =
            remaining.find(isActive)?.scheduleId ||
            remaining[0]?.scheduleId ||
            "";
          setSelectedScheduleId(nextSelectedScheduleId);
          selectedScheduleIdRef.current = nextSelectedScheduleId;
          writeSelectedScheduleId(churchIdRef.current, nextSelectedScheduleId);
        }
        return true;
      }
      if (event.type === "team-positions-reordered") {
        if (isLocalEditCoolingDown()) {
          scheduleDeferredBackgroundRefresh();
        } else {
          void backgroundRefresh();
        }
        return true;
      }
      // Service plans aren't part of TeamsData — the Plans page keeps its own
      // summary list — so just bump a revision the page can watch to refetch,
      // rather than trying to merge the plan into this dataset.
      if (
        event.type === "service-plan-updated" ||
        event.type === "service-plan-removed"
      ) {
        return await refreshServicePlanSummaries();
      }
      if (
        isServicePlanTemplateUpdatedEvent(event) ||
        isServicePlanTemplateRemovedEvent(event)
      ) return await onTemplateEvent?.(event);
      return true;
    },
    [
      backgroundRefresh,
      denyTeamsAccess,
      expireTeamsAuthorization,
      isLocalEditCoolingDown,
      removeData,
      scheduleDeferredBackgroundRefresh,
      refreshSelectedScheduleFromStream,
      refreshTeamsFromStream,
      refreshServicePlanSummaries,
      upsertData,
      onTemplateEvent,
    ],
  );

  const teamsLiveSync = useTeamsLiveSync(
    churchId,
    applyTeamsStreamEvent,
    Boolean(context?.canUseTeamsLiveSync || scheduleAccess?.authority === "grant-authoritative"),
  );
  const { connectionState, reconnectVersion } = teamsLiveSync;

  useEffect(() => {
    if (!teamsLiveSync.authorizationFresh || !teamsCacheExpiredRef.current) return;
    teamsCacheExpiredRef.current = false;
    void backgroundRefresh();
  }, [backgroundRefresh, teamsLiveSync.authorizationFresh]);

  const handledReconnectVersionRef = useRef(0);
  const handledReconnectChurchIdRef = useRef("");

  useEffect(() => {
    if (handledReconnectChurchIdRef.current !== churchId) {
      handledReconnectChurchIdRef.current = churchId;
      handledReconnectVersionRef.current = reconnectVersion;
      return;
    }
    if (reconnectVersion <= handledReconnectVersionRef.current) return;
    handledReconnectVersionRef.current = reconnectVersion;
    onRecovery?.();
    if (isLocalEditCoolingDown()) {
      scheduleDeferredBackgroundRefresh();
    } else {
      void backgroundRefresh();
    }
  }, [
    backgroundRefresh,
    churchId,
    isLocalEditCoolingDown,
    onRecovery,
    reconnectVersion,
    scheduleDeferredBackgroundRefresh,
  ]);

  // Focus recovery uses the same snapshot-age bound as the periodic check.
  // SSE reconnects recover missed events; the bootstrap also fills data gaps
  // for collections that do not publish live events.
  useEffect(() => {
    if (!churchId) return undefined;
    const handleVisible = () => {
      if (document.visibilityState !== "visible") return;
      const snapshotIsStale =
        Date.now() - lastSuccessfulBootstrapAtRef.current >
        TEAMS_FOCUS_REFRESH_MAX_AGE_MS;
      if (connectionState === "unavailable") {
        if (snapshotIsStale) void backgroundRefresh();
        return;
      }
      if (connectionState !== "connected" || snapshotIsStale) {
        void backgroundRefresh();
      }
    };
    window.addEventListener("focus", handleVisible);
    document.addEventListener("visibilitychange", handleVisible);
    return () => {
      window.removeEventListener("focus", handleVisible);
      document.removeEventListener("visibilitychange", handleVisible);
    };
  }, [backgroundRefresh, churchId, connectionState]);

  // The stream carries schedule and service-plan events, but other bootstrap
  // collections can change while this tab stays open. Revalidate those
  // collections at the same bounded cadence used for stale-on-focus recovery.
  // Schedule events remain incremental and do not trigger a bootstrap.
  useEffect(() => {
    if (!churchId) return undefined;
    const intervalId = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (
        Date.now() - lastSuccessfulBootstrapAtRef.current <
        TEAMS_FOCUS_REFRESH_MAX_AGE_MS
      ) {
        return;
      }
      if (isLocalEditCoolingDown()) {
        scheduleDeferredBackgroundRefresh();
      } else {
        void backgroundRefresh();
      }
    }, TEAMS_FOCUS_REFRESH_MAX_AGE_MS);
    return () => window.clearInterval(intervalId);
  }, [
    backgroundRefresh,
    churchId,
    isLocalEditCoolingDown,
    scheduleDeferredBackgroundRefresh,
  ]);

  useEffect(() => {
    // Set in the effect body (not just init) so a StrictMode/remount re-run
    // restores it after the prior cleanup flipped it false.
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (deferredRefreshTimeoutRef.current) {
        clearTimeout(deferredRefreshTimeoutRef.current);
      }
      if (teamsStreamRefreshTimeoutRef.current) {
        clearTimeout(teamsStreamRefreshTimeoutRef.current);
      }
    };
  }, []);

  const pageData = useMemo(
    () => ({
      ...data,
      services: sharedServices.map(toTeamService),
    }),
    [data, sharedServices],
  );
  const normalizedPageData = useMemo(
    () => normalizeTeamsForSelectors(pageData),
    [pageData],
  );

  const hasTeamsWorkspaceAccess =
    !accessDenied && (canViewTeams || membershipAccessGranted);
  const hasGrantAwareScheduleAccess = scheduleAccess?.authority === "grant-authoritative";
  const hasBroadTeamsReadAccess = Boolean(context?.hasBroadTeamsReadAccess);
  const canViewServices = Boolean(context?.canViewServices);
  const servicePlanSummaries = useMemo(() => canViewServices &&
    servicePlanSummariesState?.churchId === churchId &&
    servicePlanSummariesState.identityScopeKey === identityScopeKey
    ? servicePlanSummariesState.plans
    : [], [canViewServices, churchId, identityScopeKey, servicePlanSummariesState]);
  const servicePlanSummariesLoaded = canViewServices &&
    servicePlanSummariesState?.churchId === churchId &&
    servicePlanSummariesState.identityScopeKey === identityScopeKey;
  const clearServicePlanSummariesForAuthorization = useCallback(() => {
    setServicePlanSummariesState(null);
  }, []);
  const canManageTeamAvailability =
    canEditTeams || pageData.teams.some((team) => canEditTeam(team.teamId));
  const canManageTeamLeadership = context?.role === "admin" && context?.sessionKind === "human";
  const availableNavSections = useMemo(
    () =>
      getAvailableTeamsNavSections({
        hasTeamsWorkspaceAccess,
        hasBroadTeamsReadAccess,
        canViewServices,
        canManageTeamAvailability,
        canManageTeamLeadership,
        scheduleReadOnly: hasGrantAwareScheduleAccess,
      }),
    [hasTeamsWorkspaceAccess, hasBroadTeamsReadAccess, canViewServices, canManageTeamAvailability, canManageTeamLeadership, hasGrantAwareScheduleAccess],
  );

  return useMemo(() => ({
    churchId,
    selfMemberId,
    loading,
    accessDenied,
    hasTeamsWorkspaceAccess,
    hasBroadTeamsReadAccess,
    canViewServices,
    availableNavSections,
    scheduleAccess,
    editableMemberIds,
    teamProfileReadyMemberIds,
    invalidateTeamProfileReadiness,
    invalidateMemberEditability,
    canEditTeams,
    canEditAnyTeam,
    canEditTeam,
    canManageTeamAvailability,
    canManageTeamLeadership,
    pageData,
    normalizedPageData,
    servicePlanSummaries,
    servicePlanSummariesLoaded,
    clearServicePlanSummariesForAuthorization,
    teamsAuthorizationFresh: teamsLiveSync.authorizationFresh,
    teamsAuthorizationLeaseKnown: teamsLiveSync.authorizationLeaseKnown,
    refreshServicePlanSummaries,
    selectedScheduleId,
    /** Non-empty while the open schedule's assignments are being fetched. */
    hydratingScheduleId,
    hydrateSchedules,
    /** Ids `hydrateSchedules` is fetching right now. */
    hydratingScheduleIds,
    scheduleDrafts,
    upsertData,
    removeData,
    reorderPositions,
    trackTeamsSave,
    refresh,
    reconcileTeamsProjection,
    refreshMemberSmsEligibility,
    updateSelectedScheduleId,
    updateScheduleDraft,
    flushScheduleDraft,
    clearScheduleDraft,
    toolbarLogos,
    churchName,
  }), [
    churchId,
    selfMemberId,
    loading,
    accessDenied,
    hasTeamsWorkspaceAccess,
    hasBroadTeamsReadAccess,
    canViewServices,
    availableNavSections,
    scheduleAccess,
    editableMemberIds,
    teamProfileReadyMemberIds,
    invalidateTeamProfileReadiness,
    invalidateMemberEditability,
    canEditTeams,
    canEditAnyTeam,
    canEditTeam,
    canManageTeamAvailability,
    canManageTeamLeadership,
    pageData,
    normalizedPageData,
    servicePlanSummaries,
    servicePlanSummariesLoaded,
    clearServicePlanSummariesForAuthorization,
    teamsLiveSync.authorizationFresh,
    teamsLiveSync.authorizationLeaseKnown,
    refreshServicePlanSummaries,
    selectedScheduleId,
    hydratingScheduleId,
    hydrateSchedules,
    hydratingScheduleIds,
    scheduleDrafts,
    upsertData,
    removeData,
    reorderPositions,
    trackTeamsSave,
    refresh,
    reconcileTeamsProjection,
    refreshMemberSmsEligibility,
    updateSelectedScheduleId,
    updateScheduleDraft,
    flushScheduleDraft,
    clearScheduleDraft,
    toolbarLogos,
    churchName,
  ]);
};
