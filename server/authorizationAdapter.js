import { resolveCapabilityAuthorization } from "../shared/authorization/evaluator.js";
import { resolveAuthorizationFeatureFlags } from "../shared/authorization/featureFlags.js";
import { classifyAuthorizationError } from "./authorizationResult.js";

const normalizeLegacyDecision = (value) => {
  if (value && ["allow", "deny", "indeterminate"].includes(value.status)) return value;
  return value === true
    ? { status: "allow", reasonCode: "LEGACY_AUTHORIZED" }
    : { status: "deny", kind: "permission", statusCode: 403, reasonCode: "LEGACY_DENIED" };
};

/**
 * Reusable server boundary for incremental migration. Legacy policy stays
 * authoritative by default; shadow decisions are observational only.
 */
export const createAuthorizationAdapter = ({
  capability,
  route,
  authorizeLegacy,
  resolveContext,
  environment = process.env,
  recorder,
  clock = () => Date.now(),
} = {}) => {
  const featureFlags = resolveAuthorizationFeatureFlags(environment);

  const resolveGranular = async (request) => {
    let resolvedContext;
    const authorization = await resolveCapabilityAuthorization({
      resolveContext: async (input) => {
        resolvedContext = await resolveContext(input);
        return { ...resolvedContext, now: resolvedContext?.now ?? clock() };
      },
      request,
      capability,
    });
    return { authorization, resolvedContext };
  };

  return async (request) => {
    let legacyDecision;
    try {
      legacyDecision = normalizeLegacyDecision(await authorizeLegacy(request));
    } catch (error) {
      legacyDecision = classifyAuthorizationError(error);
    }

    if (!featureFlags.configurationValid ||
        (!featureFlags.shadowEnabled && !featureFlags.enforcementEnabled)) {
      return legacyDecision;
    }

    if (featureFlags.shadowEnabled && !featureFlags.enforcementEnabled) {
      // Shadow-only resolution may perform infrastructure reads. Let the
      // authoritative legacy decision return without waiting for diagnostics.
      void Promise.resolve()
        .then(() => resolveGranular(request))
        .then(({ authorization, resolvedContext }) => recorder?.record({
          legacyDecision,
          authorization,
          capability,
          churchId: resolvedContext?.churchId,
          principalType: resolvedContext?.principal?.type ?? resolvedContext?.principal?.sessionKind,
          route,
        }))
        .catch(() => {});
      return legacyDecision;
    }

    const { authorization, resolvedContext } = await resolveGranular(request);
    if (featureFlags.shadowEnabled) {
      try {
        recorder?.record({
          legacyDecision,
          authorization,
          capability,
          churchId: resolvedContext?.churchId,
          principalType: resolvedContext?.principal?.type ?? resolvedContext?.principal?.sessionKind,
          route,
        });
      } catch {
        // Shadow comparison is observational; diagnostics must never change route behavior.
      }
    }
    return {
      ...authorization,
      ...(authorization.status === "deny"
        ? { statusCode: authorization.kind === "authentication" ? 401 : 403 }
        : authorization.status === "indeterminate" ? { statusCode: 503 } : {}),
    };
  };
};
