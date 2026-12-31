import { useCallback, useEffect, useRef, useState } from "react";
import type { MyScheduleOccurrence, MyScheduleServing } from "../api/auth";
import { getMyAssignmentIdentityKey } from "../utils/myAssignmentIdentity";

export type AssignmentResponseAttempt = {
  response: "accepted" | "declined";
  status: "saving" | "checking" | "unverified";
  outcome?: "different" | "removed" | "reassigned" | "unavailable";
  currentResponse?: "pending" | "accepted" | "declined";
  assignment?: {
    occurrenceId: string;
    slot: MyScheduleServing;
    date?: string;
    occurrenceName?: string;
  };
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
const attemptsByOwner = new Map<string, Map<string, AssignmentResponseAttempt>>();
const inFlightAssignments = new Set<string>();

export const getMyAssignmentResponseOwnerKey = (churchId: string, volunteerId: string) =>
  JSON.stringify([churchId, volunteerId]);

export const resetMyAssignmentResponseRegistryForTests = () => {
  attemptsByOwner.clear();
  inFlightAssignments.clear();
};

const storedAttemptsFor = (ownerKey: string) => {
  const stored = attemptsByOwner.get(ownerKey);
  if (!stored) return EMPTY_ATTEMPTS;
  let recovered: Map<string, AssignmentResponseAttempt> | null = null;
  stored.forEach((attempt, key) => {
    if (attempt.status !== "saving" && attempt.status !== "checking") return;
    recovered ||= new Map(stored);
    recovered.set(key, { ...attempt, status: "unverified", outcome: "unavailable" });
  });
  if (recovered) {
    attemptsByOwner.set(ownerKey, recovered);
    return recovered;
  }
  return stored;
};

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
  const [scopedAttempts, setScopedAttempts] = useState<ScopedAttempts>(() => ({ ownerKey, values: storedAttemptsFor(ownerKey) }));
  const attempts = scopedAttempts.ownerKey === ownerKey ? scopedAttempts.values : EMPTY_ATTEMPTS;

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    setScopedAttempts((current) => current.ownerKey === ownerKey
      ? current
      : { ownerKey, values: storedAttemptsFor(ownerKey) });
  }, [ownerKey]);

  const isCurrent = useCallback((owner: Owner) =>
    mountedRef.current && ownerRef.current.ownerKey === owner.ownerKey && ownerRef.current.churchId === owner.churchId,
  []);

  const setAttempt = useCallback((
    requestOwner: Owner,
    key: string,
    attempt: AssignmentResponseAttempt | undefined,
    assignment: NonNullable<AssignmentResponseAttempt["assignment"]>,
  ) => {
    if (!isCurrent(requestOwner)) return;
    setScopedAttempts((current) => {
      const values = current.ownerKey === requestOwner.ownerKey
        ? new Map(current.values)
        : new Map(storedAttemptsFor(requestOwner.ownerKey));
      if (attempt) values.set(key, { ...attempt, assignment: { ...assignment, slot: { ...assignment.slot } } });
      else values.delete(key);
      if (values.size) attemptsByOwner.set(requestOwner.ownerKey, values);
      else attemptsByOwner.delete(requestOwner.ownerKey);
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
    occurrence?: { date?: string; name?: string },
  ): Promise<boolean> => {
    const requestOwner = { ownerKey, churchId };
    if (!churchId || !ownerKey || !slot.scheduleId || !slot.columnKey || !isCurrent(requestOwner)) return false;
    const key = getMyAssignmentIdentityKey(occurrenceId, slot);
    const inFlightKey = `${ownerKey}\u0000${key}`;
    if (inFlightAssignments.has(inFlightKey)) return false;
    inFlightAssignments.add(inFlightKey);
    const assignment = { occurrenceId, slot, date: occurrence?.date, occurrenceName: occurrence?.name };
    setAttempt(requestOwner, key, { response, status: "saving" }, assignment);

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
        setAttempt(requestOwner, key, undefined, assignment);
        refreshPendingSafely();
        return true;
      }

      setAttempt(requestOwner, key, { response, status: "checking" }, assignment);
      let verification: AssignmentResponseVerification;
      try {
        verification = await reconcile(occurrenceId, slot, response);
      } catch {
        verification = { status: "unavailable" };
      }
      if (!isCurrent(requestOwner)) return false;
      adoptVerification(occurrenceId, slot, verification);
      if (verification.status === "requested") {
        setAttempt(requestOwner, key, undefined, assignment);
        refreshPendingSafely();
        return true;
      }
      if (verification.status === "different") {
        setAttempt(requestOwner, key, {
          response,
          status: "unverified",
          outcome: "different",
          currentResponse: verification.currentResponse,
        }, assignment);
        refreshPendingSafely();
        return false;
      }
      if (verification.status === "removed" || verification.status === "reassigned") {
        try {
          const refreshed = await refreshCurrent?.();
          if (!isCurrent(requestOwner)) return false;
          if (refreshed === true) {
            setAttempt(requestOwner, key, undefined, assignment);
            return true;
          }
        } catch { /* Keep a read-only recovery action available. */ }
      }
      setAttempt(requestOwner, key, {
        response,
        status: "unverified",
        outcome: verification.status,
      }, assignment);
      return false;
    } finally {
      inFlightAssignments.delete(inFlightKey);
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
    if (!attempt || attempt.status !== "unverified" || inFlightAssignments.has(inFlightKey)) return false;
    inFlightAssignments.add(inFlightKey);
    const assignment = attempt.assignment || { occurrenceId, slot };
    setAttempt(requestOwner, key, { ...attempt, status: "checking" }, assignment);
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
        setAttempt(requestOwner, key, undefined, assignment);
        refreshPendingSafely();
        return true;
      }
      if (verification.status === "removed" || verification.status === "reassigned") {
        try {
          const refreshed = await refreshCurrent?.();
          if (!isCurrent(requestOwner)) return false;
          if (refreshed === true) {
            setAttempt(requestOwner, key, undefined, assignment);
            return true;
          }
        } catch {
          // Keep the response unverified and offer another read-only refresh.
        }
      }
      setAttempt(requestOwner, key, { ...attempt, status: "unverified", outcome: verification.status }, assignment);
      return false;
    } finally {
      inFlightAssignments.delete(inFlightKey);
    }
  }, [adoptVerification, attempts, churchId, isCurrent, ownerKey, reconcile, refreshCurrent, refreshPendingSafely, setAttempt]);

  return {
    responseAttempts: attempts,
    respondToAssignment,
    retryResponseRefresh,
  };
};
