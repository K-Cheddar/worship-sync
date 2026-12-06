import {
  evaluatePrincipalAuthorization,
  createAuthorizationLease,
  indeterminateAuthorization,
  resolveAuthorizationResult,
  writeAuthorizationLeaseHeaders,
} from "./authorizationResult.js";

const AUTHORIZATION_TIMEOUT_MS = 10_000;

const writeDataEvent = (res, event) => {
  if (res.writableEnded || res.destroyed) return false;
  try {
    return res.write(`data: ${JSON.stringify(event)}\n\n`);
  } catch {
    return false;
  }
};

/**
 * Creates an authenticated SSE endpoint around a resource-specific policy.
 * Policies keep their existing authoritative membership/device checks and
 * define the stream's capability, event allowlist, and event projection.
 */
export const createAuthenticatedSseRouteHandler = ({
  policy,
  addClient,
  removeClient,
  heartbeatIntervalMs = 25_000,
  maxConnectionLifetimeMs = 15 * 60 * 1000,
  authorizationTimeoutMs = AUTHORIZATION_TIMEOUT_MS,
  onError = (message, error) => console.error(message, error),
}) => async (req, res) => {
  const churchId = policy.getTenantId(req);
  if (!churchId || (req.appSession?.churchId && req.appSession.churchId !== churchId)) {
    res.status(403).json({ error: "That church is not available." });
    return;
  }

  let closed = false;
  let heartbeat;
  let maximumLifetime;
  let authorizationPromise = null;
  const queuedEvents = new Map();
  let isDelivering = false;
  let subscriber;

  const closeForAuthorization = (authorization) => {
    if (authorization.status === "indeterminate") {
      onError(`${policy.name} SSE authorization could not be established; closing the stream.`, authorization.error);
      closeStream();
      return;
    }
    closeStream({ accessRevoked: authorization.kind === "permission" });
  };

  const closeStream = ({ accessRevoked = false } = {}) => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    clearTimeout(maximumLifetime);
    queuedEvents.clear();
    if (subscriber) removeClient(churchId, subscriber);
    if (accessRevoked) writeDataEvent(res, { type: "access-revoked" });
    if (!res.writableEnded && !res.destroyed) res.end();
  };

  const leaseCapability = policy.streamKind === "services" ? "services" : "teams";
  const writeAuthorizationLeaseEvent = (principal) => {
    if (!policy.allowedEventTypes.has("authorization-verified")) return true;
    const lease = { ...createAuthorizationLease(leaseCapability), churchId };
    const event = policy.projectEvent
      ? policy.projectEvent({ type: "authorization-verified", ...lease }, principal, churchId)
      : { type: "authorization-verified", ...lease };
    return event ? writeDataEvent(res, event) : true;
  };

  const checkAuthorization = () => {
    if (closed) {
      return Promise.resolve({
        status: "deny",
        kind: "permission",
        statusCode: 403,
        reasonCode: "AUTHORIZATION_DENIED",
      });
    }
    if (authorizationPromise) return authorizationPromise;

    let timeout;
    const timeoutResult = new Promise((resolve) => {
      timeout = setTimeout(() => {
        const error = Object.assign(new Error("Authorization lookup timed out."), {
          code: "AUTHORIZATION_LOOKUP_TIMEOUT",
        });
        resolve(indeterminateAuthorization(error, "AUTHORIZATION_LOOKUP_TIMEOUT"));
      }, authorizationTimeoutMs);
    });
    const freshRequest = Object.assign(Object.create(Object.getPrototypeOf(req)), req);
    delete freshRequest.teamsBootstrap;
    delete freshRequest._requestBootstrap;

    const check = Promise.race([
      resolveAuthorizationResult({
        resolvePrincipal: policy.resolvePrincipal,
        evaluate: policy.evaluatePrincipal || evaluatePrincipalAuthorization,
        req: freshRequest,
        churchId,
        capability: policy.capability,
      }),
      timeoutResult,
    ]).then((authorization) => {
      if (policy.shadowEvaluate && authorization.status !== "indeterminate") {
        try {
          const principal = authorization.principal;
          void Promise.resolve(policy.shadowEvaluate({
            principal,
            churchId,
            capability: policy.shadowCapability || policy.capability,
            legacyDecision: authorization,
            resource: { churchId, scope: { type: "church", id: churchId } },
            ownership: typeof principal?.churchStatus === "string"
              ? {
                  churches: { [churchId]: { status: principal.churchStatus } },
                  teams: {},
                  categories: {},
                  positions: {},
                  serviceTypes: {},
                }
              : undefined,
            req: freshRequest,
          })).catch(() => {});
        } catch {
          // Shadow comparison must never alter the existing authoritative result.
        }
      }
      return authorization;
    }).finally(() => {
      clearTimeout(timeout);
      if (authorizationPromise === check) authorizationPromise = null;
    });

    authorizationPromise = check;
    // The underlying lookup may not be cancellable. Promise.race ensures a
    // late resolution cannot authorize delivery after the bounded timeout.
    return check;
  };

  const deliverQueuedEvent = async () => {
    if (isDelivering || closed) return;
    isDelivering = true;
    try {
      while (queuedEvents.size > 0 && !closed) {
        const [eventKey, event] = queuedEvents.entries().next().value;
        queuedEvents.delete(eventKey);
        const authorization = await checkAuthorization();
        if (authorization.status !== "allow") {
          closeForAuthorization(authorization);
          return;
        }
        if (!policy.allowedEventTypes.has(event.type)) continue;
        const projectedEvent = policy.projectEvent
          ? policy.projectEvent(event, authorization.principal, churchId)
          : event;
        if (!projectedEvent || !policy.allowedEventTypes.has(projectedEvent.type)) continue;
        if (!writeDataEvent(res, projectedEvent)) {
          closeStream();
          return;
        }
        if (!writeAuthorizationLeaseEvent(authorization.principal)) {
          closeStream();
          return;
        }
      }
    } catch (error) {
      onError(`${policy.name} SSE event delivery failed; closing the stream.`, error);
      closeStream();
    } finally {
      isDelivering = false;
      if (queuedEvents.size > 0 && !closed) void deliverQueuedEvent();
    }
  };

  const enqueueProtectedEvent = (event) => {
    if (
      closed ||
      !event ||
      typeof event.type !== "string" ||
      !policy.allowedEventTypes.has(event.type)
    ) return;
    const eventKey = policy.eventQueueKey?.(event) || event.type;
    const previous = queuedEvents.get(eventKey);
    queuedEvents.set(
      eventKey,
      previous && policy.coalesceEvents
        ? policy.coalesceEvents(previous, event)
        : event,
    );
    void deliverQueuedEvent();
  };

  const authorization = await checkAuthorization();
  if (authorization.status !== "allow") {
    const statusCode = authorization.status === "indeterminate"
      ? 503
      : authorization.statusCode;
    if (!res.headersSent) {
      res.status(statusCode || 403).json({
        error: authorization.status === "indeterminate"
          ? "Could not verify current access. Try again."
          : authorization.kind === "authentication"
            ? "Authentication required"
            : policy.deniedMessage,
      });
    } else {
      closeForAuthorization(authorization);
    }
    return;
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "private, no-store, no-transform");
  res.setHeader("Connection", "keep-alive");
  const initialLease = { ...createAuthorizationLease(leaseCapability), churchId };
  writeAuthorizationLeaseHeaders(res, initialLease);
  res.flushHeaders?.();
  if (policy.connectedEvent !== false) {
    writeDataEvent(res, policy.connectedEvent || { type: "connected" });
  }
  writeAuthorizationLeaseEvent(authorization.principal);

  subscriber = {
    streamKind: policy.streamKind,
    authorize: async () => (await checkAuthorization()).status === "allow",
    deliverProtectedEvent: enqueueProtectedEvent,
    revoke: () => closeStream({ accessRevoked: true }),
    close: () => closeStream(),
    isClosed: () => closed,
  };
  addClient(churchId, subscriber);

  heartbeat = setInterval(() => {
    void checkAuthorization().then((authorization) => {
      if (authorization.status !== "allow") {
        closeForAuthorization(authorization);
        return;
      }
      if (!closed && !res.writableEnded && !res.destroyed) {
        try {
          if (!writeAuthorizationLeaseEvent(authorization.principal)) {
            closeStream();
            return;
          }
          res.write(": keep-alive\n\n");
        } catch (error) {
          onError(`${policy.name} SSE heartbeat failed.`, error);
          closeStream();
        }
      }
    });
  }, heartbeatIntervalMs);
  maximumLifetime = setTimeout(() => closeStream(), maxConnectionLifetimeMs);
  req.once?.("aborted", () => closeStream());
  res.once?.("close", () => closeStream());
  res.once?.("error", (error) => {
    onError(`${policy.name} SSE response failed.`, error);
    closeStream();
  });
};

export const createTeamsSseEventPolicy = (resolvePrincipal) => ({
  name: "Teams",
  streamKind: "teams",
  capability: "teams:view:broad",
  shadowCapability: "teams.view",
  evaluatePrincipal: evaluatePrincipalAuthorization,
  getTenantId: (req) => req.params.churchId,
  resolvePrincipal,
  allowedEventTypes: new Set(["connected", "access-revoked", "authorization-verified", "teams-data-changed", "stream-revisions"]),
  deniedMessage: "Teams access required",
  connectedEvent: false,
  projectEvent: (event, principal) => {
    if (event.type === "authorization-verified") {
      return {
        type: "authorization-verified",
        churchId: event.churchId,
        serverNow: event.serverNow,
        leaseExpiresAt: event.leaseExpiresAt,
      };
    }
    if (event.type === "stream-revisions") {
      return {
        type: "stream-revisions",
        revisions: { teams: event.revisions?.teams ?? 0 },
        trusted: event.trusted === true,
        initial: event.initial === true,
      };
    }
    if (event.type === "teams-data-changed") {
      if (event.scope !== "teams" && event.scope !== "all") return null;
      return {
        type: "teams-data-changed",
        scope: "teams",
        ...(Number.isSafeInteger(event.revision) ? { revision: event.revision } : {}),
        ...(principal?.role === "admin" || principal?.permissions?.teams === "edit"
          ? {
            ...(Array.isArray(event.scheduleIds) &&
              event.scheduleIds.length > 0 &&
              event.scheduleIds.length <= 20 &&
              event.scheduleIds.every((scheduleId) =>
                typeof scheduleId === "string" &&
                scheduleId.trim().length > 0 &&
                scheduleId.length <= 200,
              )
              ? { scheduleIds: [...new Set(event.scheduleIds.map((id) => id.trim()))] }
              : {}),
          }
          : {}),
      };
    }
    return event;
  },
  eventQueueKey: (event) => event.type,
  coalesceEvents: (current, next) => {
    if (current.type !== "teams-data-changed" || next.type !== "teams-data-changed") return next;
    const scope = current.scope === next.scope ? current.scope : "all";
    const bothTargeted = Array.isArray(current.scheduleIds) && Array.isArray(next.scheduleIds);
    const scheduleIds = bothTargeted
      ? [...new Set([...current.scheduleIds, ...next.scheduleIds])]
      : [];
    return {
      type: "teams-data-changed",
      scope,
      ...(bothTargeted && scheduleIds.length > 0 && scheduleIds.length <= 20
        ? { scheduleIds }
        : {}),
    };
  },
});

export const createServicesSseEventPolicy = (resolvePrincipal) => ({
  name: "Services",
  streamKind: "services",
  capability: "services:view",
  shadowCapability: "services.plan.view",
  evaluatePrincipal: evaluatePrincipalAuthorization,
  getTenantId: (req) => req.params.churchId,
  resolvePrincipal,
  allowedEventTypes: new Set(["connected", "access-revoked", "authorization-verified", "service-plans-invalidated", "service-plan-templates-invalidated", "stream-revisions"]),
  deniedMessage: "Services access required",
  eventQueueKey: (event) => event.type,
  projectEvent: (event) => {
    if (event.type === "authorization-verified") {
      return {
        type: "authorization-verified",
        churchId: event.churchId,
        serverNow: event.serverNow,
        leaseExpiresAt: event.leaseExpiresAt,
      };
    }
    if (event.type === "service-plans-invalidated") {
      return { type: "service-plans-invalidated", revision: event.revision };
    }
    if (event.type === "service-plan-templates-invalidated") {
      return {
        type: "service-plan-templates-invalidated",
        ...(Number.isSafeInteger(event.revision) ? { revision: event.revision } : {}),
      };
    }
    if (event.type === "stream-revisions") {
      return {
        type: "stream-revisions",
        revisions: {
          "service-plans": event.revisions?.["service-plans"] ?? 0,
          templates: event.revisions?.templates ?? 0,
        },
        trusted: event.trusted === true,
        initial: event.initial === true,
      };
    }
    return event;
  },
  coalesceEvents: (_current, next) => next.type === "service-plans-invalidated"
    ? { type: "service-plans-invalidated", revision: next.revision }
    : next,
});
