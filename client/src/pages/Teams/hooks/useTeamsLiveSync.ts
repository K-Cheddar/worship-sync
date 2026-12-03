import { useContext, useEffect, useRef, useState } from "react";
import { GlobalInfoContext } from "../../../context/globalInfo";
import {
  connectAuthenticatedSse,
  type AuthenticatedSseFailure,
} from "../../../utils/authenticatedSse";
import type { TeamSchedule } from "../../../api/authTypes";
export type TeamsStreamEvent =
  | { type: "connected"; churchId?: string }
  | { type: "teams-data-changed"; scope?: "teams" | "service-plans" | "templates" | "all"; revision?: number; scheduleIds?: string[] }
  | { type: "stream-revisions"; revisions: Partial<Record<"teams" | "service-plans" | "templates", number>>; trusted: boolean; initial: boolean }
  | { type: "access-revoked" }
  | { type: "schedule-updated"; schedule: TeamSchedule }
  | { type: "schedule-removed"; scheduleId: string }
  | { type: "team-positions-reordered" }
  | { type: "service-plans-invalidated"; revision?: number }
  | { type: "service-plan-updated"; planKey: string; saveOperationId?: string }
  | { type: "service-plan-removed"; planKey: string }
  | { type: "service-plan-template-updated"; templateId: string }
  | { type: "service-plan-template-removed"; templateId: string }
  | { type: string; [key: string]: unknown };

export type ServicePlanUpdatedEvent = {
  type: "service-plan-updated";
  planKey: string;
  saveOperationId?: string;
};

export type ServicePlanTemplateUpdatedEvent = {
  type: "service-plan-template-updated";
  templateId: string;
};

export type ServicePlanTemplateRemovedEvent = {
  type: "service-plan-template-removed";
  templateId: string;
};

export type ServicePlanTemplatesInvalidatedEvent = {
  type: "service-plan-templates-invalidated";
};

export type TeamsLiveConnectionState =
  | "connecting"
  | "connected"
  | "disconnected"
  | "unavailable";

export type TeamsLiveConnectionFailure =
  | AuthenticatedSseFailure["kind"]
  | null;

/**
 * The union ends in an open `{ type: string; [key: string]: unknown }` member
 * so unknown server events don't break consumers — but that also means a
 * `event.type === "…"` check can't narrow, and the payload reads as `unknown`.
 * This asserts the shape explicitly instead.
 */
export const isServicePlanUpdatedEvent = (
  event: TeamsStreamEvent,
): event is ServicePlanUpdatedEvent => {
  if (event.type !== "service-plan-updated") return false;
  return typeof (event as { planKey?: unknown }).planKey === "string";
};

export const isServicePlanTemplateUpdatedEvent = (
  event: TeamsStreamEvent,
): event is ServicePlanTemplateUpdatedEvent => {
  if (event.type !== "service-plan-template-updated") return false;
  return typeof (event as { templateId?: unknown }).templateId === "string";
};

export const isServicePlanTemplateRemovedEvent = (
  event: TeamsStreamEvent,
): event is ServicePlanTemplateRemovedEvent =>
  event.type === "service-plan-template-removed"
  && typeof (event as { templateId?: unknown }).templateId === "string";

/**
 * Requires the broad session capability: scoped readers use projected REST.
 * Subscribes to the church's Teams live channel (SSE). The server pushes
 * minimal invalidations that trigger authorized refreshes. Mirrors
 * `useBoardEventStream` — see server/teamsSse.js for the
 * emitter and server.js for the `/api/churches/:churchId/teams/stream` route.
 */
export const useTeamsLiveSync = (
  churchId: string | null | undefined,
  onMessage: (event: TeamsStreamEvent) => boolean | void | Promise<boolean | void>,
  canUseTeamsLiveSync: boolean,
) => {
  const authContext = useContext(GlobalInfoContext);
  const onMessageRef = useRef(onMessage);
  const [connectionState, setConnectionState] =
    useState<TeamsLiveConnectionState>("connecting");
  const [reconnectVersion, setReconnectVersion] = useState(0);
  const [connectionFailure, setConnectionFailure] =
    useState<TeamsLiveConnectionFailure>(null);

  useEffect(() => {
    onMessageRef.current = onMessage;
  }, [onMessage]);

  useEffect(() => {
    let hasOpened = false;
    let interrupted = false;
    let disposed = false;
    let accessRevoked = false;
    const lastReconciledRevisions: Record<"teams" | "service-plans" | "templates", number | null> = {
      teams: null,
      "service-plans": null,
      templates: null,
    };
    let messageQueue = Promise.resolve();
    let closeStream = () => {};
    const queueMessage = (event: TeamsStreamEvent) => {
      messageQueue = messageQueue.then(async () => {
        if (disposed) return;
        if (event.type === "stream-revisions") {
          const revisions = (event as {
            revisions?: Partial<Record<"teams" | "service-plans" | "templates", number>>;
          }).revisions;
          for (const family of ["teams", "service-plans", "templates"] as const) {
            const revision = revisions?.[family];
            if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) continue;
            const previous = lastReconciledRevisions[family];
            if (
              event.trusted &&
              !event.initial &&
              previous !== null &&
              revision === previous
            ) continue;
            const result = await onMessageRef.current({
              type: "teams-data-changed",
              scope: family,
              revision,
            });
            if (result === true) lastReconciledRevisions[family] = revision;
          }
          return;
        }

        const result = await onMessageRef.current(event);
        if (
          result === true &&
          event.type === "teams-data-changed" &&
          Number.isSafeInteger(event.revision)
        ) {
          const family = event.scope === "service-plans" || event.scope === "templates"
            ? event.scope
            : "teams";
          lastReconciledRevisions[family] = event.revision as number;
        }
      }).catch(() => {
        // Leave the revision checkpoint unchanged so a reconnect can retry.
      });
    };
    setConnectionState("connecting");
    setReconnectVersion(0);
    setConnectionFailure(null);

    if (!churchId || !canUseTeamsLiveSync) {
      setConnectionState("unavailable");
      return undefined;
    }
    closeStream = connectAuthenticatedSse(
      `api/churches/${encodeURIComponent(churchId)}/teams/stream`,
      {
        onOpen: () => {
          if (disposed || accessRevoked) return;
          if (hasOpened && interrupted) {
            interrupted = false;
            setReconnectVersion((version) => version + 1);
          }
          hasOpened = true;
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
              closeStream();
              onMessageRef.current({ type: "access-revoked" });
            }
            return;
          }
          interrupted = true;
          setConnectionState("disconnected");
        },
        onMessage: (rawData) => {
          if (disposed || accessRevoked) return;
          try {
            const data = JSON.parse(rawData) as TeamsStreamEvent;
            if (data.type === "access-revoked") {
              accessRevoked = true;
              setConnectionState("unavailable");
              setConnectionFailure("permission");
              closeStream();
            }
            queueMessage(data);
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
    authContext?.canViewTeams,
    authContext?.device?.deviceId,
    authContext?.loginState,
    authContext?.permissions?.teams,
    authContext?.role,
    authContext?.sessionKind,
    authContext?.userId,
    canUseTeamsLiveSync,
    churchId,
  ]);

  return { connectionState, connectionFailure, reconnectVersion };
};
