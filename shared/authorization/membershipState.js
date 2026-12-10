import { mapLegacyPrincipalToGrants } from "./legacyCompatibility.js";
import { validateAuthorizationGrant } from "./evaluator.js";

export const MEMBERSHIP_AUTHORIZATION_STATE_VERSION = 1;
export const AUTHORIZATION_SHADOW_CLASSIFICATIONS = Object.freeze([
  "intendedCompatibility",
  "confirmedLegacyVulnerability",
  "unexpectedAccessExpansion",
  "unexpectedAccessReduction",
  "indeterminate",
]);
export const MEMBERSHIP_AUTHORIZATION_SOURCES = Object.freeze([
  "legacy-authoritative",
  "shadow-prepared",
  "grant-authoritative",
]);

export const createLegacyAuthoritativeMembershipState = () => Object.freeze({
  version: MEMBERSHIP_AUTHORIZATION_STATE_VERSION,
  source: "legacy-authoritative",
});

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const hasId = (value) => typeof value === "string" && value.length > 0 && value.trim() === value;

/** Missing state is the backward-compatible legacy-authoritative state. */
export const resolveMembershipAuthorizationState = (membership) => {
  if (!isRecord(membership)) return { valid: false, reasonCode: "INVALID_MEMBERSHIP" };
  const state = membership.authorizationState;
  if (state === undefined || state === null) {
    return { valid: true, source: "legacy-authoritative", implicit: true };
  }
  if (!isRecord(state) ||
      Object.keys(state).some((key) => ![
        "version", "source", "grantSchemaVersion", "migrationVersion", "preparedPermissionRevision",
        "preparedSourceFingerprint", "preparedAt", "preparedBy", "updatedAt", "updatedBy", "verification", "endpointFamilyCoverage",
      ].includes(key)) ||
      state.version !== MEMBERSHIP_AUTHORIZATION_STATE_VERSION ||
      !MEMBERSHIP_AUTHORIZATION_SOURCES.includes(state.source)) {
    return { valid: false, reasonCode: "INVALID_AUTHORIZATION_STATE" };
  }
  if (state.source === "shadow-prepared") {
    if (!Number.isSafeInteger(state.grantSchemaVersion) || state.grantSchemaVersion < 1 ||
        !Number.isSafeInteger(state.migrationVersion) || state.migrationVersion < 1 ||
        !Number.isSafeInteger(state.preparedPermissionRevision) || state.preparedPermissionRevision < 1 ||
        !/^[a-f0-9]{64}$/.test(state.preparedSourceFingerprint || "") ||
        !hasId(state.preparedAt) || !Number.isFinite(Date.parse(state.preparedAt)) ||
        !hasId(state.preparedBy)) {
      return { valid: false, reasonCode: "INVALID_AUTHORIZATION_STATE" };
    }
  }
  if (state.source === "grant-authoritative" &&
      (!Number.isSafeInteger(state.grantSchemaVersion) || state.grantSchemaVersion < 1 ||
       !Number.isSafeInteger(state.migrationVersion) || state.migrationVersion < 1 ||
       !hasId(state.updatedAt) || !Number.isFinite(Date.parse(state.updatedAt)) ||
       !hasId(state.updatedBy))) {
    return { valid: false, reasonCode: "INVALID_AUTHORIZATION_STATE" };
  }
  if (state.verification !== undefined && (!isRecord(state.verification) ||
      Object.keys(state.verification).some((key) => ![
        "verifiedAt", "verifiedBy", "legacyDecisions", "grantDecisions", "mismatches", "approvalReference",
        "classificationCounts", "verificationRecordId", "preparedGrantFingerprint", "preparedPermissionRevision",
        "authorizationSchemaVersion", "authorizationPolicyVersion", "endpointFamilyCoverage",
      ].includes(key)) ||
      !hasId(state.verification.verifiedAt) || !Number.isFinite(Date.parse(state.verification.verifiedAt)) ||
      !hasId(state.verification.verifiedBy) ||
      !Number.isSafeInteger(state.verification.legacyDecisions) || state.verification.legacyDecisions < 0 ||
      !Number.isSafeInteger(state.verification.grantDecisions) || state.verification.grantDecisions < 0 ||
      !Number.isSafeInteger(state.verification.mismatches) || state.verification.mismatches < 0 ||
      (state.verification.approvalReference !== undefined && !hasId(state.verification.approvalReference)) ||
      (state.verification.verificationRecordId !== undefined && !hasId(state.verification.verificationRecordId)) ||
      (state.verification.preparedGrantFingerprint !== undefined && !/^[a-f0-9]{64}$/.test(state.verification.preparedGrantFingerprint)) ||
      (state.verification.preparedPermissionRevision !== undefined &&
        (!Number.isSafeInteger(state.verification.preparedPermissionRevision) || state.verification.preparedPermissionRevision < 1)) ||
      (state.verification.authorizationSchemaVersion !== undefined &&
        (!Number.isSafeInteger(state.verification.authorizationSchemaVersion) || state.verification.authorizationSchemaVersion < 1)) ||
      (state.verification.authorizationPolicyVersion !== undefined && !hasId(state.verification.authorizationPolicyVersion)) ||
      (state.verification.endpointFamilyCoverage !== undefined && (!Array.isArray(state.verification.endpointFamilyCoverage) ||
        state.verification.endpointFamilyCoverage.some((family) => !hasId(family)) ||
        new Set(state.verification.endpointFamilyCoverage).size !== state.verification.endpointFamilyCoverage.length)) ||
      (state.verification.classificationCounts !== undefined && (!isRecord(state.verification.classificationCounts) ||
        Object.keys(state.verification.classificationCounts).some((key) => !AUTHORIZATION_SHADOW_CLASSIFICATIONS.includes(key)) ||
        AUTHORIZATION_SHADOW_CLASSIFICATIONS.some((key) =>
          state.verification.classificationCounts[key] !== undefined &&
          (!Number.isSafeInteger(state.verification.classificationCounts[key]) || state.verification.classificationCounts[key] < 0)))))) {
    return { valid: false, reasonCode: "INVALID_AUTHORIZATION_STATE" };
  }
  if (state.endpointFamilyCoverage !== undefined && (!Array.isArray(state.endpointFamilyCoverage) ||
      state.endpointFamilyCoverage.some((family) => !hasId(family)) ||
      new Set(state.endpointFamilyCoverage).size !== state.endpointFamilyCoverage.length)) {
    return { valid: false, reasonCode: "INVALID_AUTHORIZATION_STATE" };
  }
  return { valid: true, source: state.source, state };
};

/**
 * Resolve exactly one durable authority source. Caller supplied legacy facts
 * are used only before grant cutover; prepared migration rows remain inert.
 */
export const resolveMembershipAuthorizationGrants = ({ membership, legacyPrincipal } = {}) => {
  const state = resolveMembershipAuthorizationState(membership);
  if (!state.valid) return { ...state, grants: [] };
  if (state.source === "grant-authoritative") {
    if (!Array.isArray(membership.authorizationGrants)) {
      return { valid: false, source: state.source, reasonCode: "INVALID_AUTHORIZATION_GRANTS", grants: [] };
    }
    const ids = new Set();
    for (const grant of membership.authorizationGrants) {
      if (!grant || typeof grant.id !== "string" || ids.has(grant.id)) {
        return { valid: false, source: state.source, reasonCode: "INVALID_AUTHORIZATION_GRANTS", grants: [] };
      }
      ids.add(grant.id);
    }
    return { valid: true, source: state.source, grants: membership.authorizationGrants };
  }
  return {
    valid: true,
    source: state.source,
    grants: mapLegacyPrincipalToGrants(legacyPrincipal || { ...membership, type: "human" }),
  };
};

/**
 * Prevent legacy endpoint families from reading stale broad fields after a
 * membership cuts over. Non-admin grants receive a deny-only compatibility
 * projection until each endpoint family adopts grant evaluation.
 */
export const projectMembershipForLegacyEndpoints = ({ membership, church, now = Date.now() } = {}) => {
  const state = resolveMembershipAuthorizationState(membership);
  if (!state.valid) return { valid: false, reasonCode: state.reasonCode };
  if (state.source !== "grant-authoritative") {
    return { valid: true, source: state.source, membership };
  }
  if (!Array.isArray(membership.authorizationGrants)) {
    return { valid: false, reasonCode: "INVALID_AUTHORIZATION_GRANTS" };
  }
  const ownership = {
    churches: isRecord(church) ? { [membership.churchId]: church } : {},
    teams: {},
    categories: {},
    positions: {},
    serviceTypes: {},
  };
  const adminGrant = membership.authorizationGrants.find((grant) =>
    grant?.capability === "church.admin" && grant?.scope?.type === "church" && grant.scope.id === membership.churchId &&
    validateAuthorizationGrant(grant, membership.churchId, ownership, now).valid);
  const isAdministrator = Boolean(adminGrant);
  return {
    valid: true,
    source: state.source,
    membership: {
      ...membership,
      role: isAdministrator ? "admin" : "member",
      controllerAccess: isAdministrator ? "full" : "none",
      appAccess: isAdministrator ? "full" : "member",
      permissions: {
        teams: isAdministrator ? "edit" : "none",
        services: isAdministrator ? "edit" : "none",
        teamScopes: {},
        boards: { moderate: false },
      },
      boardAccess: { moderate: false, administer: false },
    },
  };
};

export const isGrantAuthoritativeMembership = (membership) => {
  const state = resolveMembershipAuthorizationState(membership);
  return state.valid && state.source === "grant-authoritative";
};
