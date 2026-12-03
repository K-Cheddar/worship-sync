import { useContext, useEffect, useRef, useState } from "react";
import { GlobalInfoContext } from "../../context/globalInfo";
import {
  connectAuthenticatedSse,
  type AuthenticatedSseFailure,
} from "../../utils/authenticatedSse";

export type ServicePlanStreamEvent =
  | { type: "connected"; churchId?: string }
  | { type: "access-revoked" }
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
    const queueMessage = (event: ServicePlanStreamEvent) => {
      messageQueue = messageQueue.then(async () => {
        if (disposed) return;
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
            if (reconciled === true) lastReconciledRevisions[family] = revision;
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
          if (reconciled === true && revisionToReconcile !== null) {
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

    const close = connectAuthenticatedSse(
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
              accessRevoked = true;
              close();
              onMessageRef.current({ type: "access-revoked" });
            }
            return;
          }
          setConnectionState("disconnected");
        },
        onMessage: (rawData) => {
          if (disposed || accessRevoked) return;
          try {
            const event = JSON.parse(rawData) as ServicePlanStreamEvent;
            if (event.type === "access-revoked") {
              accessRevoked = true;
              setConnectionState("unavailable");
              setConnectionFailure("permission");
              close();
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
      close();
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
  ]);

  return { connectionState, connectionFailure };
};
