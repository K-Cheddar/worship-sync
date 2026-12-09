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
  validateAuthorizationGrant,
  validateAuthorizationGrantScopeOwnership,
} from "./evaluator.js";
export { adaptLegacyPrincipal, mapLegacyPrincipalToGrants } from "./legacyCompatibility.js";
export {
  AUTHORIZATION_SHADOW_CLASSIFICATIONS,
  MEMBERSHIP_AUTHORIZATION_SOURCES,
  MEMBERSHIP_AUTHORIZATION_STATE_VERSION,
  createLegacyAuthoritativeMembershipState,
  isGrantAuthoritativeMembership,
  projectMembershipForLegacyEndpoints,
  resolveMembershipAuthorizationGrants,
  resolveMembershipAuthorizationState,
} from "./membershipState.js";
export { resolveAuthorizationFeatureFlags } from "./featureFlags.js";
