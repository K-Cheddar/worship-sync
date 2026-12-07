import { useCallback, useEffect, useRef, useState } from "react";
import { getNotificationIntents } from "../../../api/auth";
import type { NotificationIntent, PublishedScheduleNotificationStatus, ScheduleCommunicationCoverage } from "../../../api/authTypes";
import { showApiErrorToast } from "../../../utils/apiErrorToast";
import {
  isPersistedScheduleId,
  mergeScheduleNotificationIntents,
  scheduleNotificationPollInterval,
  scheduleNotificationHistoryScope,
} from "./scheduleNotificationHistory";

type RefreshOptions = { includeCoverage?: boolean };

export const useScheduleNotificationHistory = ({
  churchId,
  scheduleId,
  canEdit,
  permissionScope,
  communicationCenterOpen,
  assignmentSnapshotKey,
  showToast,
}: {
  churchId: string;
  scheduleId: string;
  canEdit: boolean;
  permissionScope?: string;
  communicationCenterOpen?: boolean;
  assignmentSnapshotKey?: string;
  showToast: Parameters<typeof showApiErrorToast>[0];
}) => {
  const [intents, setIntents] = useState<NotificationIntent[]>([]);
  const [publishedScheduleNotification, setPublishedScheduleNotification] = useState<PublishedScheduleNotificationStatus | null>(null);
  const [scheduleCoverage, setScheduleCoverage] = useState<ScheduleCommunicationCoverage | null>(null);
  const [coverageSnapshotKey, setCoverageSnapshotKey] = useState("");
  const [nextCursor, setNextCursor] = useState("");
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [coverageRefreshing, setCoverageRefreshing] = useState(false);
  const [historyError, setHistoryError] = useState(false);
  const [coverageError, setCoverageError] = useState(false);
  const [historyScope, setHistoryScope] = useState("");
  const [replacementInvitationsLoaded, setReplacementInvitationsLoaded] = useState(false);
  const [replacementInvitationsHaveMore, setReplacementInvitationsHaveMore] = useState(false);
  const historyGenerationRef = useRef(0);
  const coverageGenerationRef = useRef(0);
  const paginationGenerationRef = useRef(0);
  const statusChangeRevisionRef = useRef(0);
  const requestScopeRef = useRef("");
  const intentsRef = useRef(intents);
  intentsRef.current = intents;
  const inFlightRefreshRef = useRef<{ scope: string; includeCoverage: boolean; assignmentSnapshotKey: string; token: symbol; promise: Promise<PublishedScheduleNotificationStatus | null> } | null>(null);
  const currentScope = scheduleNotificationHistoryScope(churchId, scheduleId, canEdit, permissionScope);
  const hasCurrentHistory = Boolean(currentScope) && historyScope === currentScope;

  const refresh = useCallback(async (
    requestedScheduleId: string,
    options: RefreshOptions = {},
  ): Promise<PublishedScheduleNotificationStatus | null> => {
    if (requestedScheduleId !== scheduleId || !churchId || !canEdit || !isPersistedScheduleId(requestedScheduleId)) return null;
    const scope = scheduleNotificationHistoryScope(churchId, requestedScheduleId, canEdit, permissionScope);
    const includeCoverage = Boolean(options.includeCoverage);
    const requestSnapshotKey = assignmentSnapshotKey || "";
    const existing = inFlightRefreshRef.current;
    if (existing?.scope === scope && (!includeCoverage ||
      (existing.includeCoverage && existing.assignmentSnapshotKey === requestSnapshotKey))) return existing.promise;

    const historyGeneration = ++historyGenerationRef.current;
    const coverageGeneration = includeCoverage ? ++coverageGenerationRef.current : coverageGenerationRef.current;
    const requestToken = Symbol("schedule-history-refresh");
    ++paginationGenerationRef.current;
    requestScopeRef.current = scope;
    setRefreshing(true);
    setLoading(false);
    setHistoryError(false);
    if (includeCoverage) {
      setCoverageRefreshing(true);
      setCoverageError(false);
    }
    const promise = (async () => {
      try {
        const response = await getNotificationIntents(churchId, {
          scheduleId: requestedScheduleId,
          limit: 10,
          includeCoverage,
        });
        if (historyGenerationRef.current !== historyGeneration || requestScopeRef.current !== scope) return null;
        const currentById = new Map(intentsRef.current.map((intent) => [intent.intentId, intent]));
        const statusChanged = (response.intents || []).some((incoming) => {
          const current = currentById.get(incoming.intentId);
          return !current || current.status !== incoming.status || current.attemptStatus !== incoming.attemptStatus ||
            current.attemptOutcome !== incoming.attemptOutcome || current.updatedAt !== incoming.updatedAt ||
            current.providerAcceptedAt !== incoming.providerAcceptedAt;
        });
        if (statusChanged && !includeCoverage) statusChangeRevisionRef.current += 1;
        if (includeCoverage) statusChangeRevisionRef.current = 0;
        setIntents((current) => mergeScheduleNotificationIntents(current, response.intents || []));
        setPublishedScheduleNotification(response.publishedScheduleNotification || null);
        setNextCursor(response.nextCursor || "");
        setReplacementInvitationsLoaded(true);
        setReplacementInvitationsHaveMore(Boolean(response.nextCursor));
        setHistoryError(false);
        if (includeCoverage && coverageGenerationRef.current === coverageGeneration) {
          setScheduleCoverage(response.scheduleCoverage || null);
          setCoverageSnapshotKey(assignmentSnapshotKey || "");
          setCoverageError(!response.scheduleCoverage);
        }
        return response.publishedScheduleNotification || null;
      } catch (error) {
        if (historyGenerationRef.current === historyGeneration && requestScopeRef.current === scope) {
          setHistoryError(true);
          if (includeCoverage && coverageGenerationRef.current === coverageGeneration) setCoverageError(true);
        }
        throw error;
      } finally {
        if (historyGenerationRef.current === historyGeneration && requestScopeRef.current === scope) setRefreshing(false);
        if (includeCoverage && coverageGenerationRef.current === coverageGeneration) setCoverageRefreshing(false);
        if (inFlightRefreshRef.current?.token === requestToken) inFlightRefreshRef.current = null;
      }
    })();
    inFlightRefreshRef.current = { scope, includeCoverage, assignmentSnapshotKey: requestSnapshotKey, token: requestToken, promise };
    return promise;
  }, [assignmentSnapshotKey, canEdit, churchId, permissionScope, scheduleId]);

  useEffect(() => {
    const scope = scheduleNotificationHistoryScope(churchId, scheduleId, canEdit, permissionScope);
    const generation = ++historyGenerationRef.current;
    const historyGenerationRefAtStart = historyGenerationRef;
    const coverageGenerationRefAtStart = coverageGenerationRef;
    const paginationGenerationRefAtStart = paginationGenerationRef;
    ++coverageGenerationRef.current;
    ++paginationGenerationRef.current;
    statusChangeRevisionRef.current = 0;
    requestScopeRef.current = scope;
    inFlightRefreshRef.current = null;
    setHistoryScope(scope);
    setIntents([]);
    setPublishedScheduleNotification(null);
    setScheduleCoverage(null);
    setCoverageSnapshotKey("");
    setHistoryError(false);
    setCoverageError(false);
    setNextCursor("");
    setReplacementInvitationsLoaded(false);
    setReplacementInvitationsHaveMore(false);
    setLoading(Boolean(scope));
    setRefreshing(false);
    setCoverageRefreshing(false);
    if (!scope) return () => undefined;

    let active = true;
    void getNotificationIntents(churchId, {
      scheduleId,
      limit: 10,
    }).then((response) => {
      if (!active || historyGenerationRef.current !== generation || requestScopeRef.current !== scope) return;
      setIntents(response.intents || []);
      setPublishedScheduleNotification(response.publishedScheduleNotification || null);
      setNextCursor(response.nextCursor || "");
      setReplacementInvitationsLoaded(true);
      setReplacementInvitationsHaveMore(Boolean(response.nextCursor));
    }).catch((error) => {
      if (!active || historyGenerationRef.current !== generation || requestScopeRef.current !== scope) return;
      setHistoryError(true);
      showApiErrorToast(showToast, error, "Could not load schedule message status.");
    }).finally(() => {
      if (active && historyGenerationRef.current === generation && requestScopeRef.current === scope) setLoading(false);
    });
    return () => {
      active = false;
      if (historyGenerationRefAtStart.current === generation) {
        ++historyGenerationRefAtStart.current;
        ++coverageGenerationRefAtStart.current;
        ++paginationGenerationRefAtStart.current;
        requestScopeRef.current = "";
        inFlightRefreshRef.current = null;
      }
    };
  }, [canEdit, churchId, permissionScope, scheduleId, showToast]);

  const currentCoverage = hasCurrentHistory && coverageSnapshotKey === (assignmentSnapshotKey || "")
    ? scheduleCoverage : null;

  useEffect(() => {
    if (!communicationCenterOpen || !isPersistedScheduleId(scheduleId)) return;
    void refresh(scheduleId, { includeCoverage: true }).catch((error) =>
      showApiErrorToast(showToast, error, "Could not refresh schedule communication coverage."));
  }, [assignmentSnapshotKey, communicationCenterOpen, refresh, scheduleId, showToast]);

  const addIntents = useCallback((incoming: NotificationIntent[]) => {
    if (!currentScope || !hasCurrentHistory || !isPersistedScheduleId(scheduleId)) return;
    setIntents((current) => mergeScheduleNotificationIntents(current, incoming));
  }, [currentScope, hasCurrentHistory, scheduleId]);

  const loadOlder = useCallback(async () => {
    if (!currentScope || !hasCurrentHistory || !nextCursor || !isPersistedScheduleId(scheduleId) || loading || refreshing) return;
    const scope = currentScope;
    const historyGeneration = historyGenerationRef.current;
    const paginationGeneration = ++paginationGenerationRef.current;
    const cursor = nextCursor;
    setLoading(true);
    try {
      const response = await getNotificationIntents(churchId, {
        scheduleId,
        cursor,
        limit: 10,
        includeReplacementClaims: false,
      });
      if (historyGenerationRef.current !== historyGeneration || paginationGenerationRef.current !== paginationGeneration || requestScopeRef.current !== scope) return;
      setIntents((current) => mergeScheduleNotificationIntents(current, response.intents || []));
      setNextCursor(response.nextCursor || "");
      setReplacementInvitationsHaveMore(Boolean(response.nextCursor));
    } catch (error) {
      if (historyGenerationRef.current === historyGeneration && paginationGenerationRef.current === paginationGeneration && requestScopeRef.current === scope) {
        setHistoryError(true);
        showApiErrorToast(showToast, error, "Could not load older schedule message history.");
      }
    } finally {
      if (historyGenerationRef.current === historyGeneration && paginationGenerationRef.current === paginationGeneration && requestScopeRef.current === scope) setLoading(false);
    }
  }, [churchId, currentScope, hasCurrentHistory, loading, nextCursor, refreshing, scheduleId, showToast]);

  useEffect(() => {
    const intervalMs = scheduleNotificationPollInterval(intents, publishedScheduleNotification?.actionState || "");
    if (!hasCurrentHistory || intervalMs === null) return undefined;
    const interval = window.setInterval(async () => {
      if (document.visibilityState === "hidden" || !navigator.onLine) return;
      const before = statusChangeRevisionRef.current;
      try {
        await refresh(scheduleId);
        if (communicationCenterOpen && statusChangeRevisionRef.current > before) {
          await refresh(scheduleId, { includeCoverage: true });
        }
      } catch (error) {
        showApiErrorToast(showToast, error, "Could not refresh schedule message status.");
      }
    }, intervalMs);
    return () => window.clearInterval(interval);
  }, [communicationCenterOpen, hasCurrentHistory, intents, publishedScheduleNotification?.actionState, refresh, scheduleId, showToast]);

  return {
    intents: hasCurrentHistory ? intents : [],
    publishedScheduleNotification: hasCurrentHistory ? publishedScheduleNotification : null,
    scheduleCoverage: currentCoverage,
    coverageRefreshing: hasCurrentHistory && coverageRefreshing,
    coverageError: hasCurrentHistory && coverageError,
    refreshing: hasCurrentHistory && refreshing,
    historyError: hasCurrentHistory && historyError,
    replacementInvitationsLoaded: hasCurrentHistory && replacementInvitationsLoaded,
    replacementInvitationsHaveMore: hasCurrentHistory && replacementInvitationsHaveMore,
    nextCursor: hasCurrentHistory ? nextCursor : "",
    loading: Boolean(currentScope) && (!hasCurrentHistory || loading),
    refresh,
    addIntents,
    loadOlder,
  };
};
