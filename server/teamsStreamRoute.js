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
  addTeamsSseClient,
  removeTeamsSseClient,
  heartbeatIntervalMs = 25_000,
  maxConnectionLifetimeMs = 15 * 60 * 1000,
  onError,
  shadowEvaluate,
}) => {
  const resolvePrincipal = async (req, churchId) => {
    const bootstrap = await requireBroadTeamsViewSession(req, churchId);
    if (
      !bootstrap ||
      bootstrap.authenticated !== true ||
      !["human", "workstation"].includes(bootstrap.sessionKind) ||
      bootstrap.churchId !== churchId
    ) return null;
    return bootstrap;
  };

  return createAuthenticatedSseRouteHandler({
    policy: {
      ...createTeamsSseEventPolicy(resolvePrincipal),
      ...(shadowEvaluate ? { shadowEvaluate } : {}),
    },
    addClient: addTeamsSseClient,
    removeClient: removeTeamsSseClient,
    heartbeatIntervalMs,
    maxConnectionLifetimeMs,
    ...(onError ? { onError } : {}),
  });
};
