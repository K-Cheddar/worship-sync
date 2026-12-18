// Browser consumers use the same pure policy module as Node. These results are
// for navigation and previews only; protected server operations stay authoritative.
export {
  AUTHORIZATION_POLICY_VERSION,
  AUTHORIZATION_SCOPE_HIERARCHY,
  AUTHORIZATION_SCOPE_TYPES,
  AUTHORIZATION_STATUSES,
  CAPABILITY_IDS,
  CAPABILITY_REGISTRY,
  adaptLegacyPrincipal,
  evaluateCapability,
  getCapabilityDefinition,
  mapLegacyPrincipalToGrants,
  resolveAuthorizationFeatureFlags,
} from "../../../shared/authorization/index.js";
