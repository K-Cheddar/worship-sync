import { effectiveBoardAccess } from "./boardAccessPolicy.js";
import { classifyAuthorizationError } from "./authorizationResult.js";
import { AUTHORIZATION_SHADOW_FACTS, copyAuthorizationShadowFacts } from "./authorizationShadowFacts.js";

/**
 * App-session middleware used by boards admin, song-audio, and related mounts.
 * Extracted so authz branches can be unit-tested without booting server.js.
 */

export const createAppSessionGuards = ({
  resolveRequestBootstrap,
  assertRequestCsrf,
  shadowAuthorization,
}) => {
  const compareShadow = (req, capability, legacyAllowed, route) => {
    if (!shadowAuthorization || !req?.appSession?.churchId) return;
    const membershipFacts = req.appSession[AUTHORIZATION_SHADOW_FACTS];
    try {
      void Promise.resolve(shadowAuthorization({
        principal: req.appSession,
        churchId: req.appSession.churchId,
        capability,
        legacyDecision: legacyAllowed,
        resource: {
          churchId: req.appSession.churchId,
          scope: { type: "church", id: req.appSession.churchId },
        },
        ownership: typeof req.appSession.churchStatus === "string"
          ? {
              churches: { [req.appSession.churchId]: { status: req.appSession.churchStatus } },
              teams: {},
              categories: {},
              positions: {},
              serviceTypes: {},
            }
          : undefined,
        ...(capability === "boards.moderate" && legacyAllowed === true &&
            req.appSession.sessionKind === "human" && req.appSession.controllerAccess === "full" &&
            req.appSession.role !== "admin" && req.appSession.permissions?.boards?.moderate !== true &&
            membershipFacts?.source !== "grant-authoritative"
          ? { classificationHint: "confirmed-legacy-vulnerability" }
          : {}),
        route,
      })).catch(() => {});
    } catch {
      // Optional shadow diagnostics never participate in route enforcement.
    }
  };

  const requireAppSession = async (req, res, next) => {
    try {
      const bootstrap = await resolveRequestBootstrap(req);
      if (
        bootstrap?.authenticated &&
        bootstrap.sessionKind !== "display" &&
        bootstrap.database
      ) {
        req.appSession = {
          authenticated: bootstrap.authenticated === true,
          credentialActive: bootstrap.credentialActive === true,
          userId: bootstrap.user?.uid || "",
          actorId: bootstrap.user?.uid || bootstrap.device?.deviceId || "",
          username:
            bootstrap.user?.displayName ||
            bootstrap.device?.operatorName ||
            bootstrap.device?.label ||
            "Operator",
          sessionKind: bootstrap.sessionKind,
          membership: bootstrap.membership,
          device: bootstrap.device,
          database: bootstrap.database,
          controllerAccess:
            bootstrap.sessionKind === "human"
              ? bootstrap.controllerAccess ?? bootstrap.appAccess ?? "view"
              : undefined,
          // Compatibility alias for existing workstation and route consumers.
          access: bootstrap.controllerAccess ?? bootstrap.appAccess ?? "view",
          churchId: bootstrap.churchId || "",
          churchStatus: bootstrap.churchStatus,
          role: bootstrap.role || "member",
          permissions: bootstrap.permissions || {},
          boardAccess: effectiveBoardAccess(bootstrap),
          workstationTokenProvided:
            bootstrap.sessionKind === "workstation" &&
            String(req.headers?.["x-workstation-token"] || "").trim() !== "",
        };
        copyAuthorizationShadowFacts(bootstrap, req.appSession);
        return next();
      }

      return res.status(401).json({ error: "Sign in to continue." });
    } catch (error) {
      console.error("Board auth error:", error);
      const failure = classifyAuthorizationError(error);
      if (failure.status === "indeterminate") {
        return res.status(503).json({
          error: "Could not verify current access. Try again.",
          code: "AUTHORIZATION_UNAVAILABLE",
        });
      }
      return res.status(failure.statusCode || 401).json({
        error: failure.kind === "permission"
          ? "Current access is not available."
          : "Sign in to continue.",
        ...(failure.reasonCode ? { code: failure.reasonCode } : {}),
      });
    }
  };

  const getControllerAccess = (appSession) =>
    appSession?.controllerAccess ?? appSession?.access;

  const requireFullAppAccess = (req, res, next) => {
    const allowed = getControllerAccess(req.appSession) === "full";
    compareShadow(req, "controller.presentation.content.edit", allowed, "controller.full");
    if (!allowed) {
      return res.status(403).json({ error: "Full access is required." });
    }
    next();
  };

  const requireChurchAdmin = (req, res, next) => {
    const allowed = req.appSession?.sessionKind === "human" &&
      req.appSession?.role === "admin";
    compareShadow(req, "church.admin", allowed, "church.admin");
    if (!allowed) {
      return res.status(403).json({
        error: "A church admin must manage this connection.",
      });
    }
    next();
  };

  const requireBoardModeration = (req, res, next) => {
    const allowed = req.appSession?.boardAccess?.moderate === true;
    compareShadow(req, "boards.moderate", allowed, "boards.moderate");
    if (!allowed) {
      return res.status(403).json({ error: "Board moderation access is required." });
    }
    next();
  };

  const requireBoardAdministration = (req, res, next) => {
    const allowed = req.appSession?.boardAccess?.administer === true;
    compareShadow(req, "boards.administer", allowed, "boards.administer");
    if (!allowed) {
      return res.status(403).json({ error: "Board administration access is required." });
    }
    next();
  };

  const requireMutationCsrf = async (req, res, next) => {
    try {
      await assertRequestCsrf?.(req);
      next();
    } catch (error) {
      const failure = classifyAuthorizationError(error);
      const statusCode = error?.code === "AUTH_CSRF_MISMATCH"
        ? 403
        : failure.status === "indeterminate"
          ? 503
          : failure.statusCode || error?.statusCode || 403;
      return res.status(statusCode).json({
        error: error?.code === "AUTH_CSRF_MISMATCH"
          ? error?.message || "Could not verify this request."
          : failure.status === "indeterminate"
            ? "Could not verify current access. Try again."
            : error?.message || "Could not verify this request.",
        ...(error?.code === "AUTH_CSRF_MISMATCH"
          ? { code: error.code }
          : failure.status === "indeterminate"
            ? { code: "AUTHORIZATION_UNAVAILABLE" }
            : failure.reasonCode
              ? { code: failure.reasonCode }
              : {}),
      });
    }
  };

  const requireSongAudioEditAccess = (req, res, next) => {
    const access = getControllerAccess(req.appSession);
    const allowed = access === "full" || access === "music";
    compareShadow(req, "controller.music.edit", allowed, "controller.music");
    if (!allowed) {
      return res.status(403).json({ error: "Music access is required." });
    }
    next();
  };

  const assertSongAudioChurchAccess = (req, res) => {
    if (req.appSession?.churchId !== req.params.churchId) {
      res.status(403).json({ error: "That church is not available." });
      return false;
    }
    return true;
  };

  const hasHumanChurchResourceReadAccess = (req) =>
    req.appSession?.sessionKind === "human" &&
    ["full", "music", "view"].includes(getControllerAccess(req.appSession));

  // Resources keep their existing human Full/Music/View capability rule; this
  // is separate from Teams and Services permission normalization. A paired
  // workstation is not a library browser merely because it belongs to church.
  const requireChurchResourceBrowseAccess = (req, res, next) => {
    const allowed = hasHumanChurchResourceReadAccess(req);
    compareShadow(req, "controller.resources.access", allowed, "controller.resources");
    if (!allowed) {
      return res.status(403).json({
        error: "Church resource access is not available for this session.",
      });
    }
    next();
  };

  // Keep specific reads separate from browsing. A future trusted middleware
  // may set this request-local marker after proving that a workstation is
  // allowed to read this one referenced resource; clients cannot set it via
  // bootstrap or request input. No workstation caller is granted it today.
  const requireChurchResourceReferenceReadAccess = (req, res, next) => {
    if (
      !hasHumanChurchResourceReadAccess(req) &&
      req.authorizedChurchResourceReference !== true
    ) {
      return res.status(403).json({
        error: "Church resource access is not available for this session.",
      });
    }
    next();
  };

  // Backward-compatible name for callers that used the phase-one view guard.
  const requireChurchResourceViewAccess = requireChurchResourceBrowseAccess;

  const requireChurchResourceEditAccess = (req, res, next) => {
    if (
      req.appSession?.sessionKind !== "human" ||
      getControllerAccess(req.appSession) !== "full"
    ) {
      return res.status(403).json({
        error: "Full access is required to manage church resources.",
      });
    }
    next();
  };

  return {
    requireAppSession,
    requireMutationCsrf,
    requireFullAppAccess,
    requireChurchAdmin,
    requireBoardModeration,
    requireBoardAdministration,
    requireSongAudioEditAccess,
    assertSongAudioChurchAccess,
    requireChurchResourceBrowseAccess,
    requireChurchResourceReferenceReadAccess,
    requireChurchResourceViewAccess,
    requireChurchResourceEditAccess,
  };
};
