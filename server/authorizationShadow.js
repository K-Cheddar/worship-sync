import { createHmac, randomBytes } from "node:crypto";
import { adaptLegacyPrincipal } from "../shared/authorization/legacyCompatibility.js";
import { evaluateCapability } from "../shared/authorization/evaluator.js";
import { resolveAuthorizationFeatureFlags } from "../shared/authorization/featureFlags.js";

const processRedactionKey = randomBytes(32);
const redactedIdentifier = (value) => createHmac("sha256", processRedactionKey)
  .update(String(value))
  .digest("hex")
  .slice(0, 12);
const legacyAllows = (decision) => decision === true || decision?.status === "allow";

export const createAuthorizationShadowRecorder = ({
  enabled = false,
  logger = (event) => console.warn("[authorization shadow mismatch]", JSON.stringify(event)),
  now = () => Date.now(),
  dedupeMs = 60_000,
  maxKeys = 500,
} = {}) => {
  const lastEmittedAt = new Map();

  const record = ({ legacyDecision, authorization, capability, churchId, principalType, route }) => {
    if (!enabled || !authorization || authorization.status === "allow" === legacyAllows(legacyDecision)) {
      return false;
    }
    const key = [route, capability, principalType, legacyAllows(legacyDecision), authorization.status, authorization.reasonCode].join("|");
    const currentTime = now();
    const previous = lastEmittedAt.get(key);
    if (previous !== undefined && currentTime - previous < dedupeMs) return false;
    if (!lastEmittedAt.has(key) && lastEmittedAt.size >= maxKeys) {
      const oldest = lastEmittedAt.keys().next().value;
      lastEmittedAt.delete(oldest);
    }
    lastEmittedAt.set(key, currentTime);
    logger(Object.freeze({
      event: "authorization_shadow_mismatch",
      route: String(route || "unknown").slice(0, 80),
      capability,
      principalType,
      churchRef: churchId ? redactedIdentifier(churchId) : null,
      legacy: legacyAllows(legacyDecision) ? "allow" : "deny",
      granular: authorization.status,
      reasonCode: authorization.reasonCode,
    }));
    return true;
  };

  return Object.freeze({ record, getSize: () => lastEmittedAt.size });
};

export const createLegacyShadowEvaluator = ({
  enabled,
  recorder,
  now = () => Date.now(),
  route,
}) => async ({ principal, churchId, capability, legacyDecision, resource, ownership }) => {
  if (!enabled) return null;
  const directory = ownership ?? {
    churches: { [churchId]: { status: "active" } },
    teams: {},
    categories: {},
    positions: {},
    serviceTypes: {},
  };
  const normalized = adaptLegacyPrincipal({
    ...principal,
    authenticated: principal?.authenticated ?? true,
    churchId,
    membership: { churchId, active: true },
    device: principal?.device ?? (principal?.sessionKind === "workstation" || principal?.sessionKind === "display"
      ? { eligible: true }
      : undefined),
  });
  const authorization = evaluateCapability({
    principal: normalized,
    churchId,
    capability,
    resource: resource ?? { churchId, scope: { type: "church", id: churchId } },
    ownership: directory,
    now: now(),
  });
  recorder?.record({
    legacyDecision,
    authorization,
    capability,
    churchId,
    principalType: normalized.type,
    route,
  });
  return authorization;
};

export const authorizationShadowRuntime = (environment = process.env) => {
  const flags = resolveAuthorizationFeatureFlags(environment);
  const recorder = createAuthorizationShadowRecorder({ enabled: flags.shadowEnabled });
  const evaluators = new Map();
  return {
    flags,
    recorder,
    hashIdentifier: redactedIdentifier,
    compare: (input) => {
      if (!flags.shadowEnabled) return null;
      const route = String(input?.route || "unknown");
      let evaluator = evaluators.get(route);
      if (!evaluator) {
        evaluator = createLegacyShadowEvaluator({
          enabled: true,
          recorder,
          route,
        });
        evaluators.set(route, evaluator);
      }
      return evaluator(input);
    },
  };
};
