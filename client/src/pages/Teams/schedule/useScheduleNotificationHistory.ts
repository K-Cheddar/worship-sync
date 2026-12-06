import { useCallback, useEffect, useRef, useState } from "react";
import { getNotificationIntents } from "../../../api/auth";
import type { NotificationIntent, PublishedScheduleNotificationStatus, ScheduleCommunicationCoverage } from "../../../api/authTypes";
import { showApiErrorToast } from "../../../utils/apiErrorToast";
import {
  isPersistedScheduleId,
  mergeScheduleNotificationIntents,
  scheduleNotificationHistoryScope,
} from "./scheduleNotificationHistory";

export const useScheduleNotificationHistory = ({
  churchId,
  scheduleId,
  canEdit,
  showToast,
}: {
  churchId: string;
  scheduleId: string;
  canEdit: boolean;
  showToast: Parameters<typeof showApiErrorToast>[0];
}) => {
  const [intents, setIntents] = useState<NotificationIntent[]>([]);
  const [publishedScheduleNotification, setPublishedScheduleNotification] = useState<PublishedScheduleNotificationStatus | null>(null);
  const [scheduleCoverage, setScheduleCoverage] = useState<ScheduleCommunicationCoverage | null>(null);
  const [nextCursor, setNextCursor] = useState("");
  const [loading, setLoading] = useState(false);
  const [historyError, setHistoryError] = useState(false);
  const [replacementInvitationsLoaded, setReplacementInvitationsLoaded] = useState(false);
  const [replacementInvitationsHaveMore, setReplacementInvitationsHaveMore] = useState(false);
  const [historyScope, setHistoryScope] = useState("");
  const requestGenerationRef = useRef(0);
  const requestScopeRef = useRef("");
  const currentScope = scheduleNotificationHistoryScope(churchId, scheduleId, canEdit);
  const hasCurrentHistory = Boolean(currentScope) && historyScope === currentScope;

  useEffect(() => {
    const scope = scheduleNotificationHistoryScope(churchId, scheduleId, canEdit);
    const generation = requestGenerationRef.current + 1;
    requestGenerationRef.current = generation;
    requestScopeRef.current = scope;
    setHistoryScope(scope);
    setIntents([]);
    setPublishedScheduleNotification(null);
    setScheduleCoverage(null);
    setHistoryError(false);
    setNextCursor("");
    setReplacementInvitationsLoaded(false);
    setReplacementInvitationsHaveMore(false);
    setLoading(Boolean(scope));

    if (!scope) {
      return () => {
        if (requestGenerationRef.current === generation) {
          requestGenerationRef.current += 1;
          requestScopeRef.current = "";
        }
      };
    }

    let active = true;
    const isCurrent = () => active && requestGenerationRef.current === generation && requestScopeRef.current === scope;
    void Promise.allSettled([
      getNotificationIntents(churchId, { scheduleId, limit: 100 }),
      getNotificationIntents(churchId, { scheduleId, intentType: "replacement_request", limit: 100 }),
    ])
      .then(([historyResult, replacementResult]) => {
        if (!isCurrent()) return;
        if (historyResult.status === "rejected") throw historyResult.reason;
        const history = historyResult.value;
        const replacementIntents = replacementResult.status === "fulfilled"
          ? replacementResult.value.intents || []
          : [];
        setIntents(mergeScheduleNotificationIntents(history.intents || [], replacementIntents));
        setPublishedScheduleNotification(history.publishedScheduleNotification || null);
        setScheduleCoverage(history.scheduleCoverage || null);
        setNextCursor(history.nextCursor || "");
        setReplacementInvitationsLoaded(replacementResult.status === "fulfilled");
        setReplacementInvitationsHaveMore(
          replacementResult.status === "fulfilled" && Boolean(replacementResult.value.nextCursor),
        );
      })
      .catch((error) => {
        if (isCurrent()) {
          setHistoryError(true);
          showApiErrorToast(showToast, error, "Could not load schedule message status.");
        }
      })
      .finally(() => {
        if (isCurrent()) setLoading(false);
      });

    return () => {
      active = false;
      if (requestGenerationRef.current === generation) {
        requestGenerationRef.current += 1;
        requestScopeRef.current = "";
      }
    };
  }, [canEdit, churchId, scheduleId, showToast]);

  const refresh = useCallback(async (requestedScheduleId: string): Promise<PublishedScheduleNotificationStatus | null> => {
    if (
      requestedScheduleId !== scheduleId ||
      !churchId ||
      !canEdit ||
      !isPersistedScheduleId(requestedScheduleId)
    ) return null;
    const scope = scheduleNotificationHistoryScope(churchId, scheduleId, canEdit);
    const generation = requestGenerationRef.current;
    const [historyResult, replacementResult] = await Promise.allSettled([
      getNotificationIntents(churchId, { scheduleId: requestedScheduleId, limit: 100 }),
      getNotificationIntents(churchId, { scheduleId: requestedScheduleId, intentType: "replacement_request", limit: 100 }),
    ]);
    if (requestGenerationRef.current !== generation || requestScopeRef.current !== scope) return null;
    if (historyResult.status === "rejected") {
      if (requestGenerationRef.current === generation && requestScopeRef.current === scope) setHistoryError(true);
      throw historyResult.reason;
    }
    const response = historyResult.value;
    setIntents((current) => mergeScheduleNotificationIntents(current, [
      ...(response.intents || []),
      ...(replacementResult.status === "fulfilled" ? replacementResult.value.intents || [] : []),
    ]));
    setPublishedScheduleNotification(response.publishedScheduleNotification || null);
    setScheduleCoverage(response.scheduleCoverage || null);
    setHistoryError(false);
    setNextCursor(response.nextCursor || "");
    setReplacementInvitationsLoaded(replacementResult.status === "fulfilled");
    setReplacementInvitationsHaveMore(
      replacementResult.status === "fulfilled" && Boolean(replacementResult.value.nextCursor),
    );
    return response.publishedScheduleNotification || null;
  }, [canEdit, churchId, scheduleId]);

  const currentGeneration = requestGenerationRef.current;
  const addIntents = useCallback((incoming: NotificationIntent[]) => {
    if (!currentScope || !hasCurrentHistory || !isPersistedScheduleId(scheduleId)) return;
    const scope = currentScope;
    if (requestGenerationRef.current !== currentGeneration || requestScopeRef.current !== scope) return;
    setIntents((current) => mergeScheduleNotificationIntents(current, incoming));
  }, [currentGeneration, currentScope, hasCurrentHistory, scheduleId]);

  const loadOlder = useCallback(async () => {
    if (
      !currentScope ||
      !hasCurrentHistory ||
      !isPersistedScheduleId(scheduleId) ||
      !nextCursor ||
      loading
    ) return;
    const scope = currentScope;
    const generation = requestGenerationRef.current;
    const cursor = nextCursor;
    setLoading(true);
    try {
      const response = await getNotificationIntents(churchId, { scheduleId, cursor });
      if (requestGenerationRef.current !== generation || requestScopeRef.current !== scope) return;
      setIntents((current) => mergeScheduleNotificationIntents(current, response.intents || []));
      setPublishedScheduleNotification(response.publishedScheduleNotification || null);
      setScheduleCoverage(response.scheduleCoverage || null);
      setNextCursor(response.nextCursor || "");
      if (response.intents?.some((intent) => intent.intentType === "replacement_request")) setReplacementInvitationsLoaded(true);
      if (!response.nextCursor) setReplacementInvitationsHaveMore(false);
    } catch (error) {
      if (requestGenerationRef.current === generation && requestScopeRef.current === scope) {
        setHistoryError(true);
        showApiErrorToast(showToast, error, "Could not load older schedule message history.");
      }
    } finally {
      if (requestGenerationRef.current === generation && requestScopeRef.current === scope) {
        setLoading(false);
      }
    }
  }, [churchId, currentScope, hasCurrentHistory, loading, nextCursor, scheduleId, showToast]);

  useEffect(() => {
    if (!hasCurrentHistory || !["pending", "claimed", "retryable_failure"].includes(publishedScheduleNotification?.actionState || "")) {
      return undefined;
    }
    const interval = window.setInterval(() => {
      void refresh(scheduleId).catch((error) =>
        showApiErrorToast(showToast, error, "Could not refresh schedule email status."));
    }, 30_000);
    return () => window.clearInterval(interval);
  }, [hasCurrentHistory, publishedScheduleNotification?.actionState, refresh, scheduleId, showToast]);

  return {
    intents: hasCurrentHistory ? intents : [],
    publishedScheduleNotification: hasCurrentHistory ? publishedScheduleNotification : null,
    scheduleCoverage: hasCurrentHistory ? scheduleCoverage : null,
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
