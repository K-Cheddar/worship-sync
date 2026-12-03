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
  let streamOpened = false;
  let heartbeat;
  let maximumLifetime;
  let authorizationPromise = null;
  const queuedEvents = new Map();
  let isDelivering = false;
  let subscriber;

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

  const checkAuthorization = () => {
    if (closed) return Promise.resolve({ allowed: false, statusCode: 403 });
    if (authorizationPromise) return authorizationPromise;

    let timeout;
    let timedOut = false;
    const timeoutResult = new Promise((resolve) => {
      timeout = setTimeout(() => {
        timedOut = true;
        resolve({ allowed: false, statusCode: 503 });
      }, authorizationTimeoutMs);
    });
    const freshRequest = Object.assign(Object.create(Object.getPrototypeOf(req)), req);
    delete freshRequest.teamsBootstrap;
    delete freshRequest._requestBootstrap;

    const check = Promise.race([
      Promise.resolve().then(() => policy.resolvePrincipal(freshRequest, churchId))
        .then((principal) => {
          if (!principal || principal === false) return { allowed: false, statusCode: 403 };
          if (principal.churchId && principal.churchId !== churchId) {
            return { allowed: false, statusCode: 403 };
          }
          return { allowed: true, principal };
        }),
      timeoutResult,
    ]).catch((error) => {
      if (![401, 403].includes(Number(error?.statusCode))) {
        onError(`${policy.name} SSE authorization failed.`, error);
      }
      return {
        allowed: false,
        statusCode: Number(error?.statusCode) === 401 ? 401 : 403,
      };
    }).finally(() => {
      clearTimeout(timeout);
      if (authorizationPromise === check) authorizationPromise = null;
    });

    authorizationPromise = check;
    // A timed-out lookup may not be cancellable in the existing auth helper.
    // The stream is closed as soon as this bounded check returns, so it cannot
    // start more work or reuse the late result.
    void check.then((result) => {
      if (timedOut && !closed && streamOpened) {
        onError(`${policy.name} SSE authorization timed out; closing the stream.`, new Error("Authorization timeout"));
        closeStream({ accessRevoked: true });
      }
      return result;
    });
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
        if (!authorization.allowed) {
          closeStream({ accessRevoked: true });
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
      }
    } catch (error) {
      onError(`${policy.name} SSE event delivery failed; closing the stream.`, error);
      closeStream({ accessRevoked: true });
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
  if (!authorization.allowed) {
    if (!res.headersSent) {
      res.status(authorization.statusCode || 403).json({
        error: authorization.statusCode === 401
          ? "Authentication required"
          : authorization.statusCode === 503
            ? "Could not verify current access. Try again."
            : policy.deniedMessage,
      });
    } else {
      closeStream();
    }
    return;
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "private, no-store, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();
  streamOpened = true;
  if (policy.connectedEvent !== false) {
    writeDataEvent(res, policy.connectedEvent || { type: "connected" });
  }

  subscriber = {
    streamKind: policy.streamKind,
    authorize: async () => (await checkAuthorization()).allowed,
    deliverProtectedEvent: enqueueProtectedEvent,
    revoke: () => closeStream({ accessRevoked: true }),
    close: () => closeStream(),
    isClosed: () => closed,
  };
  addClient(churchId, subscriber);

  heartbeat = setInterval(() => {
    void checkAuthorization().then(({ allowed }) => {
      if (!allowed) {
        closeStream({ accessRevoked: true });
        return;
      }
      if (!closed && !res.writableEnded && !res.destroyed) {
        try {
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
  getTenantId: (req) => req.params.churchId,
  resolvePrincipal,
  allowedEventTypes: new Set(["connected", "access-revoked", "teams-data-changed", "stream-revisions"]),
  deniedMessage: "Teams access required",
  connectedEvent: false,
  projectEvent: (event, principal) => {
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
  getTenantId: (req) => req.params.churchId,
  resolvePrincipal,
  allowedEventTypes: new Set(["connected", "access-revoked", "service-plans-invalidated", "service-plan-templates-invalidated", "stream-revisions"]),
  deniedMessage: "Services access required",
  eventQueueKey: (event) => event.type,
  projectEvent: (event) => {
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
