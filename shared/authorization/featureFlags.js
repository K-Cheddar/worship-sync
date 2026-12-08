const parseBooleanFlag = (value) => {
  if (value === undefined || value === null || value === "") return { valid: true, enabled: false };
  if (value === "true") return { valid: true, enabled: true };
  if (value === "false") return { valid: true, enabled: false };
  return { valid: false, enabled: false };
};

/** Any malformed flag disables both shadow and enforcement paths. */
export const resolveAuthorizationFeatureFlags = (environment = {}) => {
  const shadow = parseBooleanFlag(environment.AUTHZ_SHADOW_MODE);
  const enforcement = parseBooleanFlag(environment.AUTHZ_GRANULAR_ENFORCEMENT);
  const productionApproval = parseBooleanFlag(environment.AUTHZ_PRODUCTION_ENFORCEMENT_APPROVED);
  const supportedEnvironment = ["development", "test", "staging", "production"]
    .includes(environment.NODE_ENV);
  const valid = supportedEnvironment && shadow.valid && enforcement.valid && productionApproval.valid;
  const isProduction = environment.NODE_ENV === "production";

  return Object.freeze({
    configurationValid: valid,
    shadowEnabled: valid && shadow.enabled,
    enforcementRequested: valid && enforcement.enabled,
    enforcementEnabled: valid && enforcement.enabled &&
      (!isProduction || productionApproval.enabled),
    productionApprovalRequired: isProduction && enforcement.enabled && !productionApproval.enabled,
  });
};
