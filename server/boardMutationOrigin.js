export const createBoardMutationOriginGuard = ({
  allowedOrigins = [],
  assertRequestCsrf,
} = {}) => {
  const allowed = new Set(allowedOrigins);
  return async (req, res, next) => {
    const authorization = String(req.headers?.authorization || "");
    const hasBearer = /^Bearer\s+\S+$/i.test(authorization);
    const cookieSessionKind = req.session?.auth?.sessionKind;
    const hasCookieSession = Boolean(
      cookieSessionKind && cookieSessionKind === req.appSession?.sessionKind,
    );
    const validExplicitCredential = !hasCookieSession && (
      (hasBearer && (!req.appSession || req.appSession.sessionKind === "human")) ||
      (req.appSession?.sessionKind === "workstation" &&
        req.appSession.workstationTokenProvided === true)
    );

    if (validExplicitCredential) {
      // Public mutations with a human bearer token have no app-session
      // middleware in front of this guard, so bind them to token CSRF.
      if (!req.appSession && hasBearer) {
        try {
          await assertRequestCsrf?.(req);
        } catch (error) {
          return res.status(error?.statusCode || 403).json({
            error: error?.message || "Could not verify this request.",
            ...(error?.code ? { code: error.code } : {}),
          });
        }
      }
      return next();
    }

    const origin = String(req.headers?.origin || "").trim();
    let normalizedOrigin = "";
    try {
      normalizedOrigin = new URL(origin).origin;
    } catch {
      normalizedOrigin = "";
    }
    if (!origin || origin === "null" || !allowed.has(normalizedOrigin)) {
      return res.status(403).json({
        error: "This board request did not come from an approved site.",
      });
    }
    return next();
  };
};
