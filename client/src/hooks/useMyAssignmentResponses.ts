import { useCallback, useEffect, useRef, useState } from "react";
import type { MyScheduleOccurrence, MyScheduleServing } from "../api/auth";
import { getMyAssignmentIdentityKey } from "../utils/myAssignmentIdentity";

export type AssignmentResponseAttempt = {
  response: "accepted" | "declined";
  status: "saving" | "checking" | "unverified";
  outcome?: "different" | "removed" | "reassigned" | "unavailable";
  currentResponse?: "pending" | "accepted" | "declined";
};

export type AssignmentResponseVerification =
  | { status: "requested" | "different"; currentResponse: "pending" | "accepted" | "declined"; detail?: MyScheduleOccurrence }
  | { status: "removed" | "reassigned" | "unavailable" };

type AssignmentResponsePayload = {
  scheduleId: string;
  occurrenceId: string;
  cellKey: string;
  response: "accepted" | "declined";
};

type Owner = { ownerKey: string; churchId: string };

type ScopedAttempts = {
  ownerKey: string;
  values: Map<string, AssignmentResponseAttempt>;
};

const EMPTY_ATTEMPTS = new Map<string, AssignmentResponseAttempt>();

export const useMyAssignmentResponses = ({
  ownerKey,
  churchId,
  respond,
  reconcile,
  onReadback,
  refreshPending,
  refreshCurrent,
}: {
  ownerKey: string;
  churchId: string;
  respond: (payload: AssignmentResponsePayload) => Promise<{ success?: boolean; response?: "accepted" | "declined" }>;
  reconcile: (
    occurrenceId: string,
    slot: MyScheduleServing,
    response: "accepted" | "declined",
  ) => Promise<AssignmentResponseVerification>;
  onReadback: (
    occurrenceId: string,
    slot: MyScheduleServing,
    response: "pending" | "accepted" | "declined",
    detail?: MyScheduleOccurrence,
  ) => void;
  refreshPending?: () => void | Promise<unknown>;
  refreshCurrent?: () => boolean | void | Promise<boolean | void>;
}) => {
  const ownerRef = useRef<Owner>({ ownerKey, churchId });
  ownerRef.current = { ownerKey, churchId };
  const mountedRef = useRef(true);
  const inFlightRef = useRef(new Set<string>());
  const [scopedAttempts, setScopedAttempts] = useState<ScopedAttempts>(() => ({ ownerKey, values: new Map() }));
  const attempts = scopedAttempts.ownerKey === ownerKey ? scopedAttempts.values : EMPTY_ATTEMPTS;

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    setScopedAttempts((current) => current.ownerKey === ownerKey
      ? current
      : { ownerKey, values: new Map() });
  }, [ownerKey]);

  const isCurrent = useCallback((owner: Owner) =>
    mountedRef.current && ownerRef.current.ownerKey === owner.ownerKey && ownerRef.current.churchId === owner.churchId,
  []);

  const setAttempt = useCallback((requestOwner: Owner, key: string, attempt?: AssignmentResponseAttempt) => {
    if (!isCurrent(requestOwner)) return;
    setScopedAttempts((current) => {
      const values = current.ownerKey === requestOwner.ownerKey ? new Map(current.values) : new Map();
      if (attempt) values.set(key, attempt);
      else values.delete(key);
      return { ownerKey: requestOwner.ownerKey, values };
    });
  }, [isCurrent]);

  const refreshPendingSafely = useCallback(() => {
    try {
      void Promise.resolve(refreshPending?.()).catch(() => undefined);
    } catch {
      // The saved response is already authoritative; a list refresh can retry later.
    }
  }, [refreshPending]);

  const adoptVerification = useCallback((
    occurrenceId: string,
    slot: MyScheduleServing,
    verification: AssignmentResponseVerification,
  ) => {
    if (verification.status === "requested" || verification.status === "different") {
      onReadback(occurrenceId, slot, verification.currentResponse, verification.detail);
    }
  }, [onReadback]);

  const respondToAssignment = useCallback(async (
    occurrenceId: string,
    slot: MyScheduleServing,
    response: "accepted" | "declined",
  ): Promise<boolean> => {
    const requestOwner = { ownerKey, churchId };
    if (!churchId || !ownerKey || !slot.scheduleId || !slot.columnKey || !isCurrent(requestOwner)) return false;
    const key = getMyAssignmentIdentityKey(occurrenceId, slot);
    const inFlightKey = `${ownerKey}\u0000${key}`;
    if (inFlightRef.current.has(inFlightKey)) return false;
    inFlightRef.current.add(inFlightKey);
    setAttempt(requestOwner, key, { response, status: "saving" });

    try {
      let confirmed = false;
      try {
        const saved = await respond({
          scheduleId: slot.scheduleId,
          occurrenceId,
          cellKey: slot.columnKey,
          response,
        });
        if (!isCurrent(requestOwner)) return false;
        confirmed = saved?.success === true && saved.response === response;
      } catch {
        // The request may have committed. Verify the exact assignment without replaying it.
      }

      if (!isCurrent(requestOwner)) return false;
      if (confirmed) {
        onReadback(occurrenceId, slot, response);
        setAttempt(requestOwner, key);
        refreshPendingSafely();
        return true;
      }

      setAttempt(requestOwner, key, { response, status: "checking" });
      let verification: AssignmentResponseVerification;
      try {
        verification = await reconcile(occurrenceId, slot, response);
      } catch {
        verification = { status: "unavailable" };
      }
      if (!isCurrent(requestOwner)) return false;
      adoptVerification(occurrenceId, slot, verification);
      if (verification.status === "requested") {
        setAttempt(requestOwner, key);
        refreshPendingSafely();
        return true;
      }
      if (verification.status === "different") refreshPendingSafely();
      if (verification.status === "removed" || verification.status === "reassigned") {
        try { void Promise.resolve(refreshCurrent?.()).catch(() => undefined); } catch { /* refresh can be retried from My Schedule */ }
      }
      setAttempt(requestOwner, key, {
        response,
        status: "unverified",
        ...(verification.status === "different"
          ? { outcome: "different" as const, currentResponse: verification.currentResponse }
          : { outcome: verification.status }),
      });
      return false;
    } finally {
      inFlightRef.current.delete(inFlightKey);
    }
  }, [adoptVerification, churchId, isCurrent, onReadback, ownerKey, reconcile, refreshCurrent, refreshPendingSafely, respond, setAttempt]);

  const retryResponseRefresh = useCallback(async (
    occurrenceId: string,
    slot: MyScheduleServing,
  ): Promise<boolean> => {
    const requestOwner = { ownerKey, churchId };
    if (!churchId || !ownerKey || !isCurrent(requestOwner)) return false;
    const key = getMyAssignmentIdentityKey(occurrenceId, slot);
    const attempt = attempts.get(key);
    const inFlightKey = `${ownerKey}\u0000${key}`;
    if (!attempt || attempt.status !== "unverified" || inFlightRef.current.has(inFlightKey)) return false;
    inFlightRef.current.add(inFlightKey);
    setAttempt(requestOwner, key, { ...attempt, status: "checking" });
    try {
      let verification: AssignmentResponseVerification;
      try {
        verification = await reconcile(occurrenceId, slot, attempt.response);
      } catch {
        verification = { status: "unavailable" };
      }
      if (!isCurrent(requestOwner)) return false;
      adoptVerification(occurrenceId, slot, verification);
      if (verification.status === "requested" || verification.status === "different") {
        setAttempt(requestOwner, key);
        refreshPendingSafely();
        return true;
      }
      if (verification.status === "removed" || verification.status === "reassigned") {
        try {
          const refreshed = await refreshCurrent?.();
          if (!isCurrent(requestOwner)) return false;
          if (refreshed === true) {
            setAttempt(requestOwner, key);
            return true;
          }
        } catch {
          // Keep the response unverified and offer another read-only refresh.
        }
      }
      setAttempt(requestOwner, key, { ...attempt, status: "unverified", outcome: "unavailable" });
      return false;
    } finally {
      inFlightRef.current.delete(inFlightKey);
    }
  }, [adoptVerification, attempts, churchId, isCurrent, ownerKey, reconcile, refreshCurrent, refreshPendingSafely, setAttempt]);

  return {
    responseAttempts: attempts,
    respondToAssignment,
    retryResponseRefresh,
  };
};
