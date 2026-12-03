export const createTeamsStreamAuthorizer = ({
  requireBroadTeamsViewSession,
}) => async (req, churchId) => {
  const freshReq = Object.assign(Object.create(Object.getPrototypeOf(req)), req);
  try {
    // The request clone intentionally has no request-local bootstrap cache, so
    // this guard re-resolves the session and current membership on every check.
    const bootstrap = await requireBroadTeamsViewSession(freshReq, churchId);
    if (
      !bootstrap?.authenticated ||
      !["human", "workstation"].includes(bootstrap.sessionKind) ||
      bootstrap.churchId !== churchId
    ) return false;
    return true;
  } catch {
    return false;
  }
};

export const createTeamsStreamRouteHandler = ({
  requireBroadTeamsViewSession,
  addTeamsSseClient,
  removeTeamsSseClient,
  heartbeatIntervalMs = 25_000,
  maxConnectionLifetimeMs = 15 * 60 * 1000,
}) => {
  const isAuthorized = createTeamsStreamAuthorizer({
    requireBroadTeamsViewSession,
  });

  return async (req, res) => {
    const churchId = req.params.churchId;
    if (!churchId || req.appSession?.churchId !== churchId) {
      res.status(403).json({ error: "That church is not available." });
      return;
    }

    let authorizePromise = null;
    const authorize = () => {
      if (!authorizePromise) {
        authorizePromise = isAuthorized(req, churchId).finally(() => {
          authorizePromise = null;
        });
      }
      return authorizePromise;
    };
    if (!(await authorize())) {
      res.status(403).json({ error: "Teams access required" });
      return;
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    let closed = false;
    let heartbeat;
    let maximumLifetime;
    const closeStream = ({ accessRevoked = false } = {}) => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      clearTimeout(maximumLifetime);
      removeTeamsSseClient(churchId, res);
      if (accessRevoked && !res.writableEnded && !res.destroyed) {
        res.write(`data: ${JSON.stringify({ type: "access-revoked" })}\n\n`);
      }
      if (!res.writableEnded && !res.destroyed) res.end();
    };

    addTeamsSseClient(churchId, res, { authorize });
    heartbeat = setInterval(() => {
      void authorize().then((allowed) => {
        if (!allowed) {
          closeStream({ accessRevoked: true });
          return;
        }
        if (!closed && !res.writableEnded && !res.destroyed) {
          res.write(": keep-alive\n\n");
        }
      });
    }, heartbeatIntervalMs);
    maximumLifetime = setTimeout(() => closeStream(), maxConnectionLifetimeMs);
    req.once("aborted", () => closeStream());
    res.once("close", () => closeStream());
  };
};
