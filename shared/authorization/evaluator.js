import {
  AUTHORIZATION_SCOPE_TYPES,
  getCapabilityDefinition,
} from "./capabilities.js";

export const AUTHORIZATION_POLICY_VERSION = "auth-001.3";
export const AUTHORIZATION_STATUSES = Object.freeze(["allow", "deny", "indeterminate"]);

const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const hasId = (value) => typeof value === "string" && value.length > 0 && value.trim() === value;
const hasResourceId = (value) => hasId(value) && value.length <= 500 && !/[\/\u0000-\u001f]/.test(value);
const byId = (collection, id) =>
  isRecord(collection) && typeof id === "string" && own(collection, id)
    ? collection[id]
    : undefined;
const isActive = (record) => isRecord(record) &&
  record.status !== "archived" && record.status !== "deleted" && record.status !== "inactive" &&
  !record.archivedAt && !record.deletedAt && record.active !== false;

const validateScopeOwnership = (grant, churchId, directory) => {
  const scope = grant?.scope;
  if (!isRecord(scope)) return { valid: false, reasonCode: "INVALID_SCOPE" };
  if (scope.type === "self") return { valid: true };
  if (scope.type === "church") {
    if (scope.id !== churchId) return { valid: false, reasonCode: "TENANT_MISMATCH" };
    const church = byId(directory?.churches, churchId);
    return isActive(church) && (!church.churchId || church.churchId === churchId)
      ? { valid: true }
      : { valid: false, reasonCode: "RESOURCE_NOT_FOUND" };
  }
  if (scope.type === "team") {
    const team = byId(directory?.teams, scope.id);
    if (!isActive(team)) return { valid: false, reasonCode: "RESOURCE_NOT_FOUND" };
    if (team.churchId !== churchId || (team.teamId && team.teamId !== scope.id)) {
      return { valid: false, reasonCode: "TENANT_MISMATCH" };
    }
    return { valid: true };
  }
  if (scope.type === "category" || scope.type === "position") {
    const resource = byId(directory?.[scope.type === "category" ? "categories" : "positions"], scope.id);
    if (!isActive(resource) || !hasId(resource.teamId)) return { valid: false, reasonCode: "RESOURCE_NOT_FOUND" };
    if ((resource[`${scope.type}Id`] && resource[`${scope.type}Id`] !== scope.id) ||
        (resource.churchId && resource.churchId !== churchId)) {
      return { valid: false, reasonCode: "INCONSISTENT_OWNERSHIP" };
    }
    const team = byId(directory?.teams, resource.teamId);
    if (!isActive(team)) return { valid: false, reasonCode: "RESOURCE_NOT_FOUND" };
    if (team.churchId !== churchId || (team.teamId && team.teamId !== resource.teamId)) {
      return { valid: false, reasonCode: "INCONSISTENT_OWNERSHIP" };
    }
    if (scope.type === "position" && resource.categoryId !== undefined && resource.categoryId !== null) {
      const category = byId(directory?.categories, resource.categoryId);
      if (!isActive(category) || category.teamId !== resource.teamId ||
          (category.churchId && category.churchId !== churchId)) {
        return { valid: false, reasonCode: "INCONSISTENT_OWNERSHIP" };
      }
    }
    if (scope.type === "category" && resource.churchId && resource.churchId !== churchId) {
      return { valid: false, reasonCode: "INCONSISTENT_OWNERSHIP" };
    }
    return { valid: true };
  }
  if (scope.type === "serviceType") {
    const serviceType = byId(directory?.serviceTypes, scope.id);
    if (!isActive(serviceType)) return { valid: false, reasonCode: "RESOURCE_NOT_FOUND" };
    if (serviceType.churchId !== churchId || (serviceType.serviceTypeId && serviceType.serviceTypeId !== scope.id)) {
      return { valid: false, reasonCode: "TENANT_MISMATCH" };
    }
    return { valid: true };
  }
  return { valid: false, reasonCode: "INVALID_SCOPE" };
};

export const validateAuthorizationGrantScopeOwnership = (grant, churchId, directory) => {
  const ownership = validateScopeOwnership(grant, churchId, directory);
  if (!ownership.valid || grant?.scopeBinding === undefined) return ownership;
  const position = grant?.scope?.type === "position"
    ? byId(directory?.positions, grant.scope.id) : null;
  return position && grant.provenance?.type === "leadership-preset" &&
    position.teamId === grant.scopeBinding.teamId
    ? { valid: true }
    : { valid: false, reasonCode: "SCOPE_OWNERSHIP_CHANGED" };
};

const decision = (status, reasonCode, extra = {}) => ({
  status,
  reasonCode,
  policyVersion: AUTHORIZATION_POLICY_VERSION,
  ...extra,
});

const deny = (reasonCode, extra) => decision("deny", reasonCode, extra);
const indeterminate = (reasonCode, extra) => decision("indeterminate", reasonCode, extra);
const allow = (reasonCode, extra) => decision("allow", reasonCode, extra);

const validRestrictions = (restrictions) => {
  if (restrictions === undefined) return { valid: true, value: {} };
  if (!isRecord(restrictions)) return { valid: false };
  const allowedKeys = new Set(["serviceTypeIds", "outputIds"]);
  if (Object.keys(restrictions).some((key) => !allowedKeys.has(key))) return { valid: false };
  const normalized = {};
  for (const key of allowedKeys) {
    if (!own(restrictions, key)) continue;
    const ids = restrictions[key];
    if (!Array.isArray(ids) || ids.length === 0 || ids.some((id) => !hasResourceId(id))) return { valid: false };
    if (new Set(ids).size !== ids.length) return { valid: false };
    normalized[key] = ids;
  }
  return { valid: true, value: normalized };
};

export const validateAuthorizationGrant = (grant, churchId, directory, now, { allowRevoked = false } = {}) => {
  if (!isRecord(grant)) return { valid: false, reasonCode: "MALFORMED_GRANT" };
  const allowedKeys = new Set([
    "id", "capability", "scope", "restrictions", "expiresAt", "status", "revision", "source",
    "grantRevision", "createdAt", "updatedAt", "createdBy", "updatedBy", "revokedAt", "revokedBy",
    "provenance", "migration", "scopeBinding",
  ]);
  if (Object.keys(grant).some((key) => !allowedKeys.has(key))) {
    return { valid: false, reasonCode: "MALFORMED_GRANT" };
  }
  if (!hasResourceId(grant.id) || !hasId(grant.capability) || !["active", "revoked"].includes(grant.status)) {
    return { valid: false, reasonCode: "MALFORMED_GRANT" };
  }
  if (grant.status === "active" && (grant.revokedAt !== undefined || grant.revokedBy !== undefined)) {
    return { valid: false, reasonCode: "MALFORMED_GRANT" };
  }
  if (grant.status === "revoked" && (grant.revokedAt === undefined || grant.revokedBy === undefined)) {
    return { valid: false, reasonCode: "MALFORMED_GRANT" };
  }
  for (const field of ["createdAt", "updatedAt", "revokedAt"]) {
    if (grant[field] !== undefined && (typeof grant[field] !== "string" ||
        !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(grant[field]) ||
        !Number.isFinite(Date.parse(grant[field])))) {
      return { valid: false, reasonCode: "MALFORMED_GRANT" };
    }
  }
  for (const field of ["createdBy", "updatedBy", "revokedBy", "source"]) {
    if (grant[field] !== undefined && !hasId(grant[field])) return { valid: false, reasonCode: "MALFORMED_GRANT" };
  }
  if (grant.grantRevision !== undefined && (!Number.isSafeInteger(grant.grantRevision) || grant.grantRevision < 1)) {
    return { valid: false, reasonCode: "MALFORMED_GRANT" };
  }
  if (grant.provenance !== undefined && (!isRecord(grant.provenance) ||
      Object.keys(grant.provenance).some((key) => !["type", "field", "version", "actorId", "reference"].includes(key)) ||
      !hasId(grant.provenance.type) ||
      ["field", "actorId", "reference"].some((field) => grant.provenance[field] !== undefined && !hasId(grant.provenance[field])) ||
      (grant.provenance.version !== undefined && (!Number.isSafeInteger(grant.provenance.version) || grant.provenance.version < 1)))) {
    return { valid: false, reasonCode: "MALFORMED_GRANT" };
  }
  if (grant.migration !== undefined && (!isRecord(grant.migration) ||
      Object.keys(grant.migration).some((key) => !["name", "version", "sourceFingerprint"].includes(key)) ||
      !hasId(grant.migration.name) || !Number.isSafeInteger(grant.migration.version) || grant.migration.version < 1 ||
      (grant.migration.sourceFingerprint !== undefined && !hasId(grant.migration.sourceFingerprint)))) {
    return { valid: false, reasonCode: "MALFORMED_GRANT" };
  }
  if (grant.scopeBinding !== undefined && (!isRecord(grant.scopeBinding) ||
      Object.keys(grant.scopeBinding).some((key) => key !== "teamId") ||
      !hasResourceId(grant.scopeBinding.teamId) || grant.scope?.type !== "position" ||
      grant.provenance?.type !== "leadership-preset")) {
    return { valid: false, reasonCode: "MALFORMED_GRANT" };
  }
  if (grant.scopeBinding !== undefined) {
    const boundPosition = byId(directory?.positions, grant.scope.id);
    if (!boundPosition || boundPosition.teamId !== grant.scopeBinding.teamId) {
      return { valid: false, reasonCode: "SCOPE_OWNERSHIP_CHANGED" };
    }
  }
  const definition = getCapabilityDefinition(grant.capability);
  if (!definition) return { valid: false, reasonCode: "UNKNOWN_CAPABILITY" };
  const scope = grant.scope;
  if (!isRecord(scope) || !AUTHORIZATION_SCOPE_TYPES.includes(scope.type)) {
    return { valid: false, reasonCode: "INVALID_SCOPE" };
  }
  if (scope.type === "self") {
    if (Object.keys(scope).some((key) => key !== "type")) return { valid: false, reasonCode: "INVALID_SCOPE" };
  } else if (Object.keys(scope).some((key) => key !== "type" && key !== "id") || !hasResourceId(scope.id)) {
    return { valid: false, reasonCode: "INVALID_SCOPE" };
  }
  if (!definition.grantScopes.includes(scope.type)) {
    return { valid: false, reasonCode: "INVALID_SCOPE" };
  }
  if (grant.revision !== undefined && (!Number.isSafeInteger(grant.revision) || grant.revision < 1)) {
    return { valid: false, reasonCode: "MALFORMED_GRANT" };
  }
  if (grant.source !== undefined) {
    if (!isRecord(grant.source) || Object.keys(grant.source).some((key) => key !== "kind" && key !== "id") ||
        !["direct", "preset", "legacy"].includes(grant.source.kind) ||
        (grant.source.id !== undefined && !hasId(grant.source.id))) {
      return { valid: false, reasonCode: "MALFORMED_GRANT" };
    }
  }
  if (grant.expiresAt !== undefined) {
    if (typeof grant.expiresAt !== "string" || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(grant.expiresAt)) {
      return { valid: false, reasonCode: "MALFORMED_GRANT" };
    }
    const expiresAt = Date.parse(grant.expiresAt);
    if (!Number.isFinite(expiresAt)) return { valid: false, reasonCode: "MALFORMED_GRANT" };
    if (expiresAt <= now && grant.status !== "revoked") return { valid: false, reasonCode: "GRANT_EXPIRED" };
  }
  const restrictionResult = validRestrictions(grant.restrictions);
  if (!restrictionResult.valid) return { valid: false, reasonCode: "MALFORMED_GRANT" };
  const restrictions = restrictionResult.value;
  if (restrictions.serviceTypeIds && !definition.serviceTypeRestriction) {
    return { valid: false, reasonCode: "MALFORMED_GRANT" };
  }
  if (restrictions.outputIds && !definition.outputRestriction) {
    return { valid: false, reasonCode: "MALFORMED_GRANT" };
  }
  if (restrictions.serviceTypeIds) {
    for (const serviceTypeId of restrictions.serviceTypeIds) {
      const serviceType = byId(directory.serviceTypes, serviceTypeId);
      if (!isActive(serviceType) || serviceType.churchId !== churchId) {
        return { valid: false, reasonCode: "INVALID_SCOPE" };
      }
    }
  }
  if (grant.status === "revoked") {
    return allowRevoked
      ? { valid: false, revoked: true, reasonCode: "GRANT_REVOKED", grant, definition, scope, restrictions }
      : { valid: false, reasonCode: "GRANT_REVOKED" };
  }
  return { valid: true, grant, definition, scope, restrictions };
};

const validateGrant = (grant, churchId, directory, now) =>
  validateAuthorizationGrant(grant, churchId, directory, now);

const resolveTargetScope = ({ resource, principal, directory, churchId }) => {
  if (!isRecord(resource)) return { complete: false };
  if (resource.found === false) return { complete: true, error: "RESOURCE_NOT_FOUND" };
  if (!hasId(resource.churchId)) return { complete: false };
  if (resource.churchId !== churchId) return { complete: true, error: "TENANT_MISMATCH" };
  if (!isRecord(resource.scope) || !AUTHORIZATION_SCOPE_TYPES.includes(resource.scope.type)) {
    return { complete: false };
  }
  if (!isRecord(directory) || !isRecord(directory.churches) ||
      !isRecord(directory.teams) || !isRecord(directory.categories) ||
      !isRecord(directory.positions) || !isRecord(directory.serviceTypes)) {
    return { complete: false };
  }
  const church = byId(directory.churches, churchId);
  if (!isActive(church)) return { complete: true, error: "RESOURCE_NOT_FOUND" };

  const scope = resource.scope;
  if (scope.type === "self") {
    if (Object.keys(scope).some((key) => key !== "type")) {
      return { complete: true, error: "INVALID_SCOPE" };
    }
    if (!hasId(principal.userId) || !hasId(resource.ownerUserId)) {
      return { complete: true, error: "SELF_IDENTITY_UNRESOLVED" };
    }
    if (resource.ownerUserId !== principal.userId ||
        (resource.ownerVolunteerId && resource.ownerVolunteerId !== principal.volunteerId)) {
      return { complete: true, error: "SELF_IDENTITY_MISMATCH" };
    }
    return { complete: true, scope, chain: [{ type: "church", id: churchId }, scope] };
  }
  if (!hasId(scope.id)) return { complete: true, error: "INVALID_SCOPE" };

  let chain;
  if (scope.type === "church") {
    if (scope.id !== churchId) return { complete: true, error: "TENANT_MISMATCH" };
    chain = [{ type: "church", id: churchId }];
  } else if (scope.type === "team") {
    const team = byId(directory.teams, scope.id);
    if (!isActive(team) || team.churchId !== churchId) return { complete: true, error: "RESOURCE_NOT_FOUND" };
    chain = [{ type: "church", id: churchId }, { type: "team", id: scope.id }];
  } else if (scope.type === "category") {
    const category = byId(directory.categories, scope.id);
    if (!isActive(category) || !hasId(category.teamId)) return { complete: true, error: "RESOURCE_NOT_FOUND" };
    const team = byId(directory.teams, category.teamId);
    if (!isActive(team) || team.churchId !== churchId ||
        (category.churchId && category.churchId !== churchId)) {
      return { complete: true, error: "INCONSISTENT_OWNERSHIP" };
    }
    chain = [
      { type: "church", id: churchId },
      { type: "team", id: category.teamId },
      { type: "category", id: scope.id },
    ];
  } else if (scope.type === "position") {
    const position = byId(directory.positions, scope.id);
    if (!isActive(position) || !hasId(position.teamId)) return { complete: true, error: "RESOURCE_NOT_FOUND" };
    const team = byId(directory.teams, position.teamId);
    if (!isActive(team) || team.churchId !== churchId ||
        (position.churchId && position.churchId !== churchId)) {
      return { complete: true, error: "INCONSISTENT_OWNERSHIP" };
    }
    chain = [{ type: "church", id: churchId }, { type: "team", id: position.teamId }];
    if (position.categoryId !== undefined && position.categoryId !== null) {
      if (!hasId(position.categoryId)) return { complete: true, error: "INCONSISTENT_OWNERSHIP" };
      const category = byId(directory.categories, position.categoryId);
      if (!isActive(category) || category.teamId !== position.teamId ||
          (category.churchId && category.churchId !== churchId)) {
        return { complete: true, error: "INCONSISTENT_OWNERSHIP" };
      }
      chain.push({ type: "category", id: position.categoryId });
    }
    chain.push({ type: "position", id: scope.id });
  } else if (scope.type === "serviceType") {
    const serviceType = byId(directory.serviceTypes, scope.id);
    if (!isActive(serviceType) || serviceType.churchId !== churchId) {
      return { complete: true, error: "RESOURCE_NOT_FOUND" };
    }
    chain = [{ type: "church", id: churchId }, { type: "serviceType", id: scope.id }];
  }

  const resolved = Object.fromEntries(chain.map((entry) => [entry.type, entry.id]));
  for (const dimension of ["team", "category", "position"]) {
    if (resource[`${dimension}Id`] !== undefined && resource[`${dimension}Id`] !== null &&
        resource[`${dimension}Id`] !== resolved[dimension]) {
      return { complete: true, error: "INCONSISTENT_OWNERSHIP" };
    }
  }
  if (resource.status === "archived" || resource.status === "deleted" ||
      resource.archivedAt || resource.deletedAt) {
    return { complete: true, error: "RESOURCE_INACTIVE" };
  }
  return { complete: true, scope, chain };
};

const scopeContains = (grantScope, targetScope, chain, definition) => {
  if (grantScope.type === targetScope.type && grantScope.id === targetScope.id) return true;
  if (!definition.inheritTo[grantScope.type]?.includes(targetScope.type)) return false;
  return chain.some((entry) => entry.type === grantScope.type && entry.id === grantScope.id);
};

const grantApplies = (candidate, target, resource, principal) => {
  const { grant, definition, restrictions } = candidate;
  if (!scopeContains(grant.scope, target.scope, target.chain, definition)) return false;
  if (restrictions.serviceTypeIds) {
    if (!hasId(resource.serviceTypeId) || !restrictions.serviceTypeIds.includes(resource.serviceTypeId)) {
      return false;
    }
  }
  if (restrictions.outputIds) {
    if (!hasId(resource.outputId) || !restrictions.outputIds.includes(resource.outputId)) return false;
  }
  if (principal.type === "display" &&
      (!hasId(principal.outputId) || resource.outputId !== principal.outputId)) return false;
  return true;
};

const validatePrincipal = (principal, churchId) => {
  if (principal === null || principal === undefined || principal === false) {
    return { error: "AUTHENTICATION_REQUIRED", authentication: true };
  }
  if (!isRecord(principal)) return { error: "INVALID_PRINCIPAL" };
  const type = principal.type ?? principal.sessionKind;
  if (principal.type && principal.sessionKind && principal.type !== principal.sessionKind) {
    return { error: "INVALID_PRINCIPAL" };
  }
  if (typeof type !== "string") return { incomplete: true };
  if (!["human", "workstation", "display"].includes(type)) return { error: "UNSUPPORTED_PRINCIPAL_TYPE" };
  if (typeof principal.authenticated !== "boolean") return { incomplete: true };
  if (principal.authenticated !== true) return { error: "AUTHENTICATION_REQUIRED", authentication: true };
  if (typeof principal.churchId !== "string" || !principal.churchId) return { incomplete: true };
  if (principal.churchId !== churchId) {
    return { error: "TENANT_MISMATCH" };
  }
  if (typeof principal.credentialActive !== "boolean") return { incomplete: true };
  if (principal.credentialActive === false || principal.revoked === true) return { error: "CREDENTIAL_REVOKED" };
  if (type === "human") {
    if (!isRecord(principal.membership) || typeof principal.membership.active !== "boolean" ||
        typeof principal.membership.churchId !== "string") return { incomplete: true };
    if (principal.membership.churchId !== churchId) return { error: "TENANT_MISMATCH" };
    if (principal.membership.active !== true) return { error: "MEMBERSHIP_INACTIVE" };
  } else {
    if (!isRecord(principal.device) || typeof principal.device.eligible !== "boolean" ||
        typeof principal.device.churchId !== "string") return { incomplete: true };
    if (principal.device.churchId !== churchId) return { error: "TENANT_MISMATCH" };
    if (principal.device.eligible !== true) return { error: "DEVICE_INELIGIBLE" };
  }
  return { type };
};

const validateDirectory = (directory, churchId) => {
  if (!isRecord(directory) || !isRecord(directory.churches) ||
      !isRecord(directory.teams) || !isRecord(directory.categories) ||
      !isRecord(directory.positions) || !isRecord(directory.serviceTypes)) return false;
  const church = byId(directory.churches, churchId);
  return isActive(church);
};

/**
 * Pure deterministic authorization decision for already-resolved identity and
 * authoritative resource context. The caller supplies `now` in epoch ms so
 * repeated evaluation of the same input always returns the same decision.
 */
export const evaluateCapability = ({
  principal,
  capability: capabilityId,
  churchId,
  resource,
  ownership,
  now,
} = {}) => {
  if (!hasId(capabilityId) || !getCapabilityDefinition(capabilityId)) {
    return deny("UNKNOWN_CAPABILITY", {
      capability: typeof capabilityId === "string" ? capabilityId : null,
    });
  }
  const definition = getCapabilityDefinition(capabilityId);
  if (!hasId(churchId)) return indeterminate("AUTHORIZATION_CONTEXT_INCOMPLETE", { capability: capabilityId });
  if (!Number.isFinite(now)) return indeterminate("AUTHORIZATION_TIME_UNAVAILABLE", { capability: capabilityId });

  const principalResult = validatePrincipal(principal, churchId);
  if (principalResult.incomplete) {
    return indeterminate("AUTHORIZATION_CONTEXT_INCOMPLETE", { capability: capabilityId });
  }
  if (principalResult.error) {
    return deny(principalResult.error, {
      ...(principalResult.authentication ? { kind: "authentication" } : { kind: "permission" }),
      capability: capabilityId,
    });
  }
  if (!definition.principalTypes.includes(principalResult.type)) {
    return deny("PRINCIPAL_TYPE_NOT_ALLOWED", { capability: capabilityId });
  }
  if (!validateDirectory(ownership, churchId)) {
    return indeterminate("RESOURCE_CONTEXT_INCOMPLETE", { capability: capabilityId });
  }

  const target = resolveTargetScope({
    resource,
    principal: { ...principal, type: principalResult.type },
    directory: ownership,
    churchId,
  });
  if (!target.complete) return indeterminate("RESOURCE_CONTEXT_INCOMPLETE", { capability: capabilityId });
  if (target.error) return deny(target.error, { capability: capabilityId });
  if (!definition.grantScopes.includes(target.scope.type) &&
      !Object.values(definition.inheritTo).some((types) => types.includes(target.scope.type))) {
    return deny("SCOPE_NOT_APPLICABLE", { capability: capabilityId });
  }
  if (resource.serviceTypeId) {
    const serviceType = byId(ownership.serviceTypes, resource.serviceTypeId);
    if (!isActive(serviceType) || serviceType.churchId !== churchId) {
      return deny("INCONSISTENT_OWNERSHIP", { capability: capabilityId });
    }
    if (target.scope.type === "serviceType" && target.scope.id !== resource.serviceTypeId) {
      return deny("INCONSISTENT_OWNERSHIP", { capability: capabilityId });
    }
  }

  const grants = Array.isArray(principal.grants) ? principal.grants : [];
  let expired = false;
  let malformed = false;
  let unknownCapability = false;
  let invalidScope = false;
  const valid = [];
  for (const grant of grants) {
    const candidate = validateGrant(grant, churchId, ownership, now);
    if (candidate.valid) valid.push(candidate);
    else if (candidate.reasonCode === "GRANT_REVOKED") continue;
    else if (candidate.reasonCode === "GRANT_EXPIRED") expired = true;
    else if (candidate.reasonCode === "UNKNOWN_CAPABILITY") unknownCapability = true;
    else if (candidate.reasonCode === "INVALID_SCOPE") invalidScope = true;
    else malformed = true;
  }

  if (principalResult.type === "human") {
    const churchAdmin = valid.find((candidate) =>
      candidate.grant.capability === "church.admin" && candidate.grant.scope.type === "church" &&
      candidate.grant.scope.id === churchId && !candidate.restrictions.serviceTypeIds &&
      !candidate.restrictions.outputIds);
    if (churchAdmin) {
      return allow("CHURCH_ADMIN_AUTHORITY", {
        capability: capabilityId,
        grantId: churchAdmin.grant.id,
      });
    }
  }

  const match = valid.find((candidate) =>
    candidate.grant.capability === capabilityId &&
    candidate.definition.principalTypes.includes(principalResult.type) &&
    grantApplies(candidate, target, resource, { ...principal, type: principalResult.type }));
  if (match) {
    return allow("GRANT_MATCH", { capability: capabilityId, grantId: match.grant.id });
  }
  if (expired) return deny("GRANT_EXPIRED", { capability: capabilityId });
  if (unknownCapability) return deny("UNKNOWN_CAPABILITY", { capability: capabilityId });
  if (invalidScope) return deny("INVALID_SCOPE", { capability: capabilityId });
  if (malformed || !Array.isArray(principal.grants)) {
    return deny("MALFORMED_GRANT", { capability: capabilityId });
  }
  return deny("NO_MATCHING_GRANT", { capability: capabilityId });
};

/** A move requires the same capability to authorize both current and target ownership. */
export const evaluateCapabilityMove = ({
  principal,
  capability: capabilityId,
  churchId,
  sourceResource,
  destinationResource,
  ownership,
  now,
} = {}) => {
  const source = evaluateCapability({ principal, capability: capabilityId, churchId, resource: sourceResource, ownership, now });
  const destination = evaluateCapability({ principal, capability: capabilityId, churchId, resource: destinationResource, ownership, now });
  if (source.status === "indeterminate" || destination.status === "indeterminate") {
    return indeterminate("MOVE_AUTHORIZATION_INDETERMINATE", {
      capability: capabilityId,
      sourceReasonCode: source.reasonCode,
      destinationReasonCode: destination.reasonCode,
    });
  }
  if (source.status !== "allow" || destination.status !== "allow") {
    return deny("MOVE_SCOPE_REQUIRED", {
      capability: capabilityId,
      sourceReasonCode: source.reasonCode,
      destinationReasonCode: destination.reasonCode,
    });
  }
  return allow("MOVE_SOURCE_AND_DESTINATION_AUTHORIZED", {
    capability: capabilityId,
    sourceGrantId: source.grantId,
    destinationGrantId: destination.grantId,
  });
};

/** Infrastructure boundary. Resolvers return authoritative, complete context. */
export const resolveCapabilityAuthorization = async ({ resolveContext, request, capability: capabilityId }) => {
  try {
    const context = await resolveContext(request);
    if (!isRecord(context) || context.resolutionStatus === "incomplete") {
      return indeterminate("AUTHORIZATION_CONTEXT_INCOMPLETE", { capability: capabilityId });
    }
    if (context.resolutionStatus === "unavailable") {
      return indeterminate("AUTHORIZATION_UNAVAILABLE", { capability: capabilityId });
    }
    return evaluateCapability({ ...context, capability: capabilityId });
  } catch (error) {
    if (error?.statusCode === 401 || error?.status === 401 || error?.code === "AUTHENTICATION_REQUIRED") {
      return deny("AUTHENTICATION_REQUIRED", { kind: "authentication", capability: capabilityId });
    }
    const code = error?.code;
    const reasonCode = code === "AUTHORIZATION_LOOKUP_TIMEOUT" || code === "DEADLINE_EXCEEDED"
      ? "AUTHORIZATION_LOOKUP_TIMEOUT"
      : "AUTHORIZATION_UNAVAILABLE";
    return indeterminate(reasonCode, { capability: capabilityId });
  }
};
