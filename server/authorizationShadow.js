import { createHmac, randomBytes } from "node:crypto";
import { adaptLegacyPrincipal } from "../shared/authorization/legacyCompatibility.js";
import {
  AUTHORIZATION_POLICY_VERSION,
  evaluateCapability,
} from "../shared/authorization/evaluator.js";
import { resolveAuthorizationFeatureFlags } from "../shared/authorization/featureFlags.js";

const processRedactionKey = randomBytes(32);
const redactedIdentifier = (value) => createHmac("sha256", processRedactionKey)
  .update(String(value))
  .digest("hex")
  .slice(0, 12);
const decisionStatus = (decision) => {
  if (decision === true) return "allow";
  if (decision === false) return "deny";
  return ["allow", "deny", "indeterminate"].includes(decision?.status)
    ? decision.status
    : "indeterminate";
};

export const createAuthorizationShadowRecorder = ({
  enabled = false,
  logger = (event) => console.warn("[authorization shadow mismatch]", JSON.stringify(event)),
  now = () => Date.now(),
  dedupeMs = 60_000,
  maxKeys = 500,
} = {}) => {
  const lastEmittedAt = new Map();

  const record = ({ legacyDecision, authorization, capability, churchId, principalType, route }) => {
    if (!enabled || !authorization || !["allow", "deny", "indeterminate"].includes(authorization.status)) {
      return false;
    }
    const legacy = decisionStatus(legacyDecision);
    const unavailable = legacy === "indeterminate" || authorization.status === "indeterminate";
    if (!unavailable && legacy === authorization.status) return false;
    const event = unavailable ? "authorization_shadow_unavailable" : "authorization_shadow_mismatch";
    const reasonCode = authorization.status === "indeterminate"
      ? authorization.reasonCode
      : legacy === "indeterminate"
        ? legacyDecision?.reasonCode || "LEGACY_CONTEXT_UNAVAILABLE"
        : authorization.reasonCode;
    const key = [event, route, capability, principalType, legacy, authorization.status, reasonCode].join("|");
    const currentTime = now();
    const previous = lastEmittedAt.get(key);
    if (previous !== undefined && currentTime - previous < dedupeMs) return false;
    if (!lastEmittedAt.has(key) && lastEmittedAt.size >= maxKeys) {
      const oldest = lastEmittedAt.keys().next().value;
      lastEmittedAt.delete(oldest);
    }
    lastEmittedAt.set(key, currentTime);
    logger(Object.freeze({
      event,
      route: String(route || "unknown").slice(0, 80),
      capability,
      principalType,
      churchRef: churchId ? redactedIdentifier(churchId) : null,
      classification: unavailable ? "comparison_unavailable" : "policy_mismatch",
      legacy,
      granular: authorization.status,
      reasonCode: String(reasonCode || "UNKNOWN").slice(0, 80),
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
  const normalized = adaptLegacyPrincipal(principal);
  const authorization = evaluateCapability({
    principal: normalized,
    churchId,
    capability,
    resource,
    ownership,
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
