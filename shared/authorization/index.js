export {
  AUTHORIZATION_SCOPE_HIERARCHY,
  AUTHORIZATION_SCOPE_TYPES,
  CAPABILITY_IDS,
  CAPABILITY_REGISTRY,
  getCapabilityDefinition,
} from "./capabilities.js";
export {
  AUTHORIZATION_POLICY_VERSION,
  AUTHORIZATION_STATUSES,
  evaluateCapability,
  evaluateCapabilityMove,
  resolveCapabilityAuthorization,
} from "./evaluator.js";
export { adaptLegacyPrincipal, mapLegacyPrincipalToGrants } from "./legacyCompatibility.js";
export { resolveAuthorizationFeatureFlags } from "./featureFlags.js";
