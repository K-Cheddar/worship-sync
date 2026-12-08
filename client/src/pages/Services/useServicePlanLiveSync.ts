import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { GlobalInfoContext } from "../../context/globalInfo";
import { useRestrictedAuthorizationLease } from "../../hooks/useRestrictedAuthorizationLease";
import {
  connectAuthenticatedSse,
  type AuthenticatedSseFailure,
} from "../../utils/authenticatedSse";
import {
  clearRestrictedAuthorizationLease,
  publishRestrictedAuthorizationLease,
} from "../../utils/restrictedAuthorizationLease";

export type ServicePlanStreamEvent =
  | { type: "connected"; churchId?: string }
  | { type: "access-revoked" }
  | { type: "authorization-verified"; churchId: string; serverNow: number; leaseExpiresAt: number }
  | { type: "authorization-expired" }
  | { type: "service-plans-invalidated"; revision?: number }
  | { type: "service-plan-templates-invalidated"; revision?: number }
  | { type: "stream-revisions"; revisions: Partial<Record<"teams" | "service-plans" | "templates", number>>; trusted: boolean; initial: boolean }
  | { type: "service-plan-updated"; planKey: string }
  | { type: "service-plan-removed"; planKey: string }
  | { type: string; [key: string]: unknown };

export type ServicePlanInvalidationEvent =
  | { type: "service-plans-invalidated"; revision?: number }
  | { type: "service-plan-updated" | "service-plan-removed"; planKey: string };

export type ServicePlanLiveConnectionState =
  | "connecting"
  | "connected"
  | "disconnected"
  | "unavailable";

export type ServicePlanLiveConnectionFailure =
  | AuthenticatedSseFailure["kind"]
  | null;

export const isServicePlanInvalidationEvent = (
  event: ServicePlanStreamEvent,
): event is ServicePlanInvalidationEvent =>
  event.type === "service-plans-invalidated" ||
  ((event.type === "service-plan-updated" || event.type === "service-plan-removed") &&
    typeof event.planKey === "string");

export const useServicePlanLiveSync = (
  churchId: string | null | undefined,
  onMessage: (event: ServicePlanStreamEvent) => boolean | void | Promise<boolean | void>,
  canViewServices: boolean,
) => {
  const authContext = useContext(GlobalInfoContext);
  const onMessageRef = useRef(onMessage);
  const leaseSubjectId = authContext?.sessionKind === "workstation"
    ? `workstation:${authContext?.device?.deviceId || ""}`
    : authContext?.userId
      ? `human:${authContext.userId}`
      : "";
  const authorizationLeaseScope = useMemo(
    () => churchId && leaseSubjectId
      ? { capability: "services" as const, churchId, subjectId: leaseSubjectId }
      : null,
    [churchId, leaseSubjectId],
  );
  const authorizationLease = useRestrictedAuthorizationLease(
    authorizationLeaseScope,
    () => {
      Promise.resolve(onMessageRef.current({ type: "authorization-expired" })).catch(() => {});
    },
  );
  const [connectionState, setConnectionState] =
    useState<ServicePlanLiveConnectionState>("connecting");
  const [connectionFailure, setConnectionFailure] =
    useState<ServicePlanLiveConnectionFailure>(null);

  useEffect(() => {
    onMessageRef.current = onMessage;
  }, [onMessage]);

  useEffect(() => {
    let disposed = false;
    let accessRevoked = false;
    const lastReconciledRevisions: Record<"service-plans" | "templates", number | null> = {
      "service-plans": null,
      templates: null,
    };
    let messageQueue = Promise.resolve();
    let closeStream = () => {};
    const handleConfirmedRevocation = () => {
      if (accessRevoked || disposed) return;
      accessRevoked = true;
      if (authorizationLeaseScope) clearRestrictedAuthorizationLease(authorizationLeaseScope);
      setConnectionState("unavailable");
      setConnectionFailure("permission");
      closeStream();
      Promise.resolve(onMessageRef.current({ type: "access-revoked" })).catch(() => {});
    };
    const queueMessage = (event: ServicePlanStreamEvent) => {
      messageQueue = messageQueue.then(async () => {
        if (disposed || accessRevoked) return;
        let deliveredEvent = event;
        let revisionToReconcile: { family: "service-plans" | "templates"; revision: number } | null = null;
        if (event.type === "stream-revisions") {
          const revisions = (event as {
            revisions?: Partial<Record<"service-plans" | "templates", number>>;
          }).revisions;
          for (const family of ["service-plans", "templates"] as const) {
            const revision = revisions?.[family];
            if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) continue;
            const previous = lastReconciledRevisions[family];
            if (
              event.trusted &&
              !event.initial &&
              previous !== null &&
              revision === previous
            ) continue;
            const familyEvent: ServicePlanStreamEvent = family === "service-plans"
              ? { type: "service-plans-invalidated", revision }
              : { type: "service-plan-templates-invalidated", revision };
            const reconciled = await onMessageRef.current(familyEvent);
            if (!accessRevoked && reconciled === true) lastReconciledRevisions[family] = revision;
          }
          return;
        } else if (
          event.type === "service-plans-invalidated" &&
          Number.isSafeInteger(event.revision)
        ) {
          revisionToReconcile = { family: "service-plans", revision: event.revision as number };
        } else if (
          event.type === "service-plan-templates-invalidated" &&
          Number.isSafeInteger(event.revision)
        ) {
          revisionToReconcile = { family: "templates", revision: event.revision as number };
        }
        try {
          const reconciled = await onMessageRef.current(deliveredEvent);
          if (!accessRevoked && reconciled === true && revisionToReconcile !== null) {
            lastReconciledRevisions[revisionToReconcile.family] = revisionToReconcile.revision;
          }
        } catch {
          // Failed refreshes keep the prior checkpoint. The next reconnect or
          // invalidation will retry through the same authorized REST reader.
        }
      });
    };
    setConnectionState("connecting");
    setConnectionFailure(null);

    if (!churchId || !canViewServices) {
      setConnectionState("unavailable");
      return undefined;
    }

    closeStream = connectAuthenticatedSse(
      `api/churches/${encodeURIComponent(churchId)}/services/stream`,
      {
        onOpen: () => {
          if (disposed || accessRevoked) return;
          setConnectionState("connected");
          setConnectionFailure(null);
        },
        onError: (failure) => {
          if (disposed || accessRevoked) return;
          setConnectionFailure(failure.kind);
          if (
            failure.kind === "authentication" ||
            failure.kind === "permission" ||
            (failure.kind === "http" && !failure.retryable) ||
            failure.kind === "invalid-response"
          ) {
            setConnectionState("unavailable");
            if (failure.kind === "permission") {
              handleConfirmedRevocation();
            }
            return;
          }
          setConnectionState("disconnected");
        },
        onMessage: (rawData) => {
          if (disposed || accessRevoked) return;
          try {
            const event = JSON.parse(rawData) as ServicePlanStreamEvent;
            if (event.type === "authorization-verified") {
              if (
                typeof event.churchId === "string" &&
                Number.isSafeInteger(event.serverNow) &&
                Number.isSafeInteger(event.leaseExpiresAt)
              ) {
                publishRestrictedAuthorizationLease({
                  capability: "services",
                  churchId: event.churchId,
                  serverNow: event.serverNow as number,
                  leaseExpiresAt: event.leaseExpiresAt as number,
                });
              }
              return;
            }
            if (event.type === "access-revoked") {
              handleConfirmedRevocation();
              return;
            }
            queueMessage(event);
          } catch {
            queueMessage({ type: "unknown" });
          }
        },
      },
    );

    return () => {
      disposed = true;
      closeStream();
    };
  }, [
    authContext?.access,
    authContext?.canViewServices,
    authContext?.device?.deviceId,
    authContext?.loginState,
    authContext?.permissions?.services,
    authContext?.role,
    authContext?.sessionKind,
    authContext?.userId,
    canViewServices,
    churchId,
    authorizationLeaseScope,
  ]);

  return { connectionState, connectionFailure, ...authorizationLease };
};
