import {
  evaluatePrincipalAuthorization,
  resolveAuthorizationResult,
} from "./authorizationResult.js";
import {
  createAuthenticatedSseRouteHandler,
  createTeamsSseEventPolicy,
} from "./authenticatedSseRoute.js";

export const createTeamsStreamAuthorizer = ({
  requireBroadTeamsViewSession,
}) => async (req, churchId) => {
  const freshReq = Object.assign(Object.create(Object.getPrototypeOf(req)), req);
  delete freshReq.teamsBootstrap;
  delete freshReq._requestBootstrap;
  return resolveAuthorizationResult({
    resolvePrincipal: requireBroadTeamsViewSession,
    evaluate: evaluatePrincipalAuthorization,
    req: freshReq,
    churchId,
    capability: "teams:view:broad",
  });
};

export const createTeamsStreamRouteHandler = ({
  requireBroadTeamsViewSession,
  resolveGrantAwareScheduleStreamPrincipal,
  addTeamsSseClient,
  removeTeamsSseClient,
  heartbeatIntervalMs = 25_000,
  maxConnectionLifetimeMs = 15 * 60 * 1000,
  onError,
  shadowEvaluate,
}) => {
  const resolvePrincipal = async (req, churchId) => {
    let broadFailure = null;
    try {
      const bootstrap = await requireBroadTeamsViewSession(req, churchId);
      if (
        bootstrap?.authenticated === true &&
        ["human", "workstation"].includes(bootstrap.sessionKind) &&
        bootstrap.churchId === churchId
      ) return bootstrap;
    } catch (error) {
      broadFailure = error;
    }
    if (resolveGrantAwareScheduleStreamPrincipal) {
      const scopedPrincipal = await resolveGrantAwareScheduleStreamPrincipal(req, churchId);
      if (
        scopedPrincipal?.authenticated === true &&
        scopedPrincipal.sessionKind === "human" &&
        scopedPrincipal.churchId === churchId &&
        scopedPrincipal.grantAwareScheduleReader === true
      ) return scopedPrincipal;
    }
    if (broadFailure) throw broadFailure;
    return null;
  };

  return createAuthenticatedSseRouteHandler({
    policy: {
      ...createTeamsSseEventPolicy(resolvePrincipal),
      evaluatePrincipal: (authorization) => authorization?.principal?.grantAwareScheduleReader === true &&
        authorization?.capability === "teams:view:broad"
        ? { status: "allow", principal: authorization.principal }
        : evaluatePrincipalAuthorization(authorization),
      ...(shadowEvaluate ? { shadowEvaluate } : {}),
    },
    addClient: addTeamsSseClient,
    removeClient: removeTeamsSseClient,
    heartbeatIntervalMs,
    maxConnectionLifetimeMs,
    ...(onError ? { onError } : {}),
  });
};
