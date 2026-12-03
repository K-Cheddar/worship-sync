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
  try {
    const bootstrap = await requireBroadTeamsViewSession(freshReq, churchId);
    return Boolean(
      bootstrap?.authenticated === true &&
      ["human", "workstation"].includes(bootstrap?.sessionKind) &&
      bootstrap.churchId === churchId,
    );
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
    policy: createTeamsSseEventPolicy(resolvePrincipal),
    addClient: addTeamsSseClient,
    removeClient: removeTeamsSseClient,
    heartbeatIntervalMs,
    maxConnectionLifetimeMs,
  });
};
