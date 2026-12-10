import { createHash } from "node:crypto";
import { FieldPath } from "firebase-admin/firestore";
import { resolveMembershipAuthorizationState } from "../shared/authorization/membershipState.js";
import {
  AUTHORIZATION_POLICY_VERSION,
  validateAuthorizationGrant,
  validateAuthorizationGrantScopeOwnership,
} from "../shared/authorization/evaluator.js";
import { mapLegacyPrincipalToGrants } from "../shared/authorization/legacyCompatibility.js";
import {
  buildAuthorizationOutboxEvent,
  buildMembershipAuthorizationRecord,
  membershipPermissionRevision,
  nextMembershipPermissionRevision,
} from "./authorizationRevisions.js";
import { TEAM_CATEGORY_COLLECTION } from "./teamCategories.js";
import {
  AUTHORIZATION_VERIFICATION_COLLECTION,
  authorizationVerificationRecordId,
} from "./authorizationVerificationEvidence.js";

export const AUTHORIZATION_GRANT_SCHEMA_VERSION = 1;
export const AUTHORIZATION_GRANT_MIGRATION_VERSION = 2;
export const AUTHORIZATION_GRANT_MIGRATION_NAME = "AUTH-004";
export const AUTHORIZATION_GRANT_MAX_MEMBERSHIP_BYTES = 900_000;

const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 500;
const MAX_RESOURCE_ROWS = 50_000;
const MAX_GRANT_SCOPE_RESOURCES = 200;
const MIGRATION_ACTOR = "system:auth-004-migration";
const SERVICE_TYPE_COLLECTION = "scheduleMutationPrototypeServiceTypes";
const SAFE_PERMISSION_LEVELS = new Set(["none", "view", "edit"]);
const SAFE_CONTROLLER_LEVELS = new Set(["none", "member", "view", "music", "full"]);
const ID = /^[A-Za-z0-9_-]{1,160}$/;
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const safeResourceId = (value) => typeof value === "string" && ID.test(value);
const sha256 = (value) => createHash("sha256").update(String(value)).digest("hex");
const opaqueRef = (churchId, id) => sha256(`${churchId}\0${id}`).slice(0, 20);
const textId = (value) => typeof value === "string" && value.trim() === value && value.length > 0;
const active = (record) => isRecord(record) && record.status !== "archived" && record.status !== "deleted" &&
  record.status !== "inactive" && !record.archivedAt && !record.deletedAt && record.active !== false;
const plainObject = (value) => isRecord(value) && Object.getPrototypeOf(value) === Object.prototype;

const stableValue = (value) => {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
};

export const membershipPermissionSourceFingerprint = (membership) => sha256(JSON.stringify(stableValue({
  churchId: membership?.churchId || "",
  membershipId: membership?.membershipId || membership?.id || "",
  userId: membership?.userId || "",
  status: membership?.status || "",
  role: membership?.role,
  controllerAccess: membership?.controllerAccess,
  appAccess: membership?.appAccess,
  permissions: membership?.permissions,
  boardAccess: membership?.boardAccess,
})));

export const legacyMembershipPermissionIssues = (membership = {}) => {
  const issues = [];
  if (!new Set(["admin", "member"]).has(membership.role)) issues.push("missing-or-invalid-role");
  const controller = membership.controllerAccess ?? membership.appAccess;
  if (controller !== undefined && !SAFE_CONTROLLER_LEVELS.has(controller)) issues.push("invalid-controller-access");
  const permissions = membership.permissions;
  if (permissions !== undefined && !plainObject(permissions)) {
    issues.push("malformed-permissions");
    return [...new Set(issues)];
  }
  if (permissions?.teams !== undefined && !SAFE_PERMISSION_LEVELS.has(permissions.teams)) issues.push("invalid-global-teams-permission");
  if (permissions?.services !== undefined && !SAFE_PERMISSION_LEVELS.has(permissions.services)) issues.push("invalid-services-permission");
  if (permissions?.teamScopes !== undefined) {
    if (!plainObject(permissions.teamScopes)) issues.push("malformed-team-scopes");
    else for (const [teamId, permission] of Object.entries(permissions.teamScopes)) {
      if (!ID.test(teamId) || !new Set(["view", "edit"]).has(permission)) issues.push("invalid-team-scope-permission");
    }
  }
  if (permissions?.boards !== undefined && !plainObject(permissions.boards)) issues.push("malformed-board-permissions");
  else if (permissions?.boards?.moderate !== undefined && typeof permissions.boards.moderate !== "boolean") {
    issues.push("invalid-board-moderation-permission");
  }
  if (membership.boardAccess !== undefined && !plainObject(membership.boardAccess)) issues.push("malformed-board-access");
  else if (membership.boardAccess && ["moderate", "administer"].some((key) =>
    membership.boardAccess[key] !== undefined && typeof membership.boardAccess[key] !== "boolean")) {
    issues.push("invalid-board-access");
  }
  return [...new Set(issues)];
};

const provenanceFieldFor = (grant, membership) => {
  if (grant.capability === "church.admin") return "role";
  if (grant.capability.startsWith("teams.")) {
    return grant.scope.type === "team"
      ? `permissions.teamScopes.${grant.scope.id}`
      : "permissions.teams";
  }
  if (grant.capability.startsWith("services.")) return "permissions.services";
  if (grant.capability.startsWith("controller.")) {
    return membership.controllerAccess !== undefined ? "controllerAccess" : "appAccess";
  }
  if (grant.capability.startsWith("boards.")) {
    const boardAction = ["boards.administer", "boards.delete"].includes(grant.capability)
      ? "administer"
      : "moderate";
    if (boardAction === "moderate" && membership.permissions?.boards?.moderate === true) {
      return "permissions.boards.moderate";
    }
    if (membership.boardAccess?.[boardAction] === true) {
      return `boardAccess.${boardAction}`;
    }
    if (membership.role === "admin") return "role";
    if ((membership.controllerAccess ?? membership.appAccess) === "full") {
      return membership.controllerAccess !== undefined ? "controllerAccess" : "appAccess";
    }
    return `boardAccess.${boardAction}`;
  }
  return "legacy-permission";
};

const durableGrantKey = (grant) => JSON.stringify(stableValue({
  capability: grant.capability,
  scope: grant.scope,
  restrictions: grant.restrictions || {},
}));

const deterministicGrantId = ({ churchId, membershipId, grant }) =>
  `g_${sha256(JSON.stringify([AUTHORIZATION_GRANT_MIGRATION_NAME, AUTHORIZATION_GRANT_MIGRATION_VERSION,
    churchId, membershipId, durableGrantKey(grant)])).slice(0, 40)}`;

const membershipDocumentBytes = (membership) => {
  const { id: _id, ...storedMembership } = membership;
  return Buffer.byteLength(JSON.stringify(storedMembership));
};

export const mapLegacyMembershipToDurableGrants = ({ membership, ownership, now = new Date().toISOString() } = {}) => {
  const issues = legacyMembershipPermissionIssues(membership);
  const state = resolveMembershipAuthorizationState(membership);
  if (!state.valid) issues.push("invalid-authorization-state");
  if (!membership || membership.status !== "active") issues.push("membership-not-active");
  if (issues.length) return { grants: [], issues: [...new Set(issues)], invalidGrants: [] };

  const membershipId = membership.membershipId || membership.id;
  const churchId = membership.churchId;
  const legacy = mapLegacyPrincipalToGrants({
    type: "human",
    churchId,
    role: membership.role,
    controllerAccess: membership.controllerAccess ?? membership.appAccess,
    permissions: membership.permissions || {},
    boardAccess: membership.boardAccess,
  });
  const unique = new Map(legacy.map((grant) => [durableGrantKey(grant), grant]));
  const sourceFingerprint = membershipPermissionSourceFingerprint(membership);
  const grants = [...unique.values()].filter((grant) => !grant.capability.startsWith("self."))
    .map((grant) => ({
      id: deterministicGrantId({ churchId, membershipId, grant }),
      capability: grant.capability,
      scope: grant.scope,
      status: "active",
      ...(grant.restrictions ? { restrictions: grant.restrictions } : {}),
      grantRevision: 1,
      provenance: {
        type: "legacy-migration",
        field: provenanceFieldFor(grant, membership),
        version: AUTHORIZATION_GRANT_MIGRATION_VERSION,
        actorId: MIGRATION_ACTOR,
      },
      migration: {
        name: AUTHORIZATION_GRANT_MIGRATION_NAME,
        version: AUTHORIZATION_GRANT_MIGRATION_VERSION,
        sourceFingerprint,
      },
      createdAt: now,
      updatedAt: now,
      createdBy: MIGRATION_ACTOR,
      updatedBy: MIGRATION_ACTOR,
    }));
  const invalidGrants = grants.map((grant) => {
    const validation = validateAuthorizationGrant(grant, churchId, ownership, Date.parse(now));
    const ownershipValidation = validateAuthorizationGrantScopeOwnership(grant, churchId, ownership);
    return {
      grant,
      validation: validation.valid ? ownershipValidation : validation,
      ownership,
      churchId,
    };
  }).filter(({ validation }) => !validation.valid);
  return {
    grants,
    issues: [],
    invalidGrants,
    sourceFingerprint,
    knownDifferences: knownLegacyBehaviorDifferences(membership),
  };
};

const knownLegacyBehaviorDifferences = (membership) => {
  // The migration now preserves the approved inherited Board policy, so
  // Controller Full is compatibility rather than an intentional reduction.
  void membership;
  return [];
};

const familyOf = (capability) => capability.split(".")[0] || "unknown";
const increment = (record, key, amount = 1) => { record[key] = (record[key] || 0) + amount; };
const referencedResource = (grant, ownership) => {
  const scope = grant?.scope;
  if (scope?.type === "team") return ownership.teams?.[scope.id];
  if (scope?.type === "category") return ownership.categories?.[scope.id];
  if (scope?.type === "position") return ownership.positions?.[scope.id];
  if (scope?.type === "serviceType") return ownership.serviceTypes?.[scope.id];
  return null;
};

const reasonCodeForGrant = (validation, grant = null, ownership = {}, churchId = "") => {
  const resource = referencedResource(grant, ownership);
  if (resource?.churchId && resource.churchId !== churchId) return "cross-church-scope";
  if (validation.reasonCode === "RESOURCE_NOT_FOUND" || validation.reasonCode === "INVALID_SCOPE") return "missing-or-archived-scope";
  if (validation.reasonCode === "INCONSISTENT_OWNERSHIP" || validation.reasonCode === "TENANT_MISMATCH") return "cross-church-or-inconsistent-scope";
  if (validation.reasonCode === "UNKNOWN_CAPABILITY") return "unknown-capability";
  return "invalid-explicit-grant";
};

const validIndependentProvenance = (grant) => isRecord(grant?.provenance) && textId(grant.provenance.type);
const isMigrationGrant = (grant) => grant?.migration?.name === AUTHORIZATION_GRANT_MIGRATION_NAME;
const potentialIndependentGrantExpansions = ({ existingGrants, mappedGrants, now }) => {
  const legacyAuthority = new Set(mappedGrants.map((grant) => JSON.stringify({
    capability: grant.capability,
    scope: stableValue(grant.scope),
  })));
  const timestamp = Date.parse(now);
  return existingGrants
    .filter((grant) => !isMigrationGrant(grant) && grant.status === "active" &&
      (!grant.expiresAt || Date.parse(grant.expiresAt) > timestamp) &&
      !legacyAuthority.has(JSON.stringify({ capability: grant.capability, scope: stableValue(grant.scope) })))
    .map((grant) => ({
      code: "preserved-explicit-grant-not-derived-from-legacy",
      family: familyOf(grant.capability),
      scopeType: grant.scope.type,
      requiresShadowVerification: true,
    }));
};

const analyzeMembership = ({ membership, ownership, now, sourceCollection = "memberships", scopeReferenceLimitExceeded = false }) => {
  const membershipId = membership?.membershipId || membership?.id || "";
  const subjectRef = opaqueRef(membership?.churchId || "", membershipId);
  if (!membership || membership.status !== "active") {
    return { status: "inactive", subjectRef, sourceCollection, grants: [], existingGrants: [] };
  }
  const state = resolveMembershipAuthorizationState(membership);
  if (!state.valid) return { status: "conflict", reason: state.reasonCode, subjectRef, sourceCollection };
  if (!textId(membership.membershipId || membership.id) || (membership.id && membership.membershipId && membership.membershipId !== membership.id)) {
    return { status: "conflict", reason: "membership-identity-mismatch", subjectRef, sourceCollection };
  }
  if (state.source === "grant-authoritative") {
    if (!Array.isArray(membership.authorizationGrants)) {
      return { status: "conflict", reason: "malformed-authoritative-grant-set", subjectRef, sourceCollection };
    }
    let hasAdministratorGrant = false;
    const grantIds = new Set();
    for (const grant of membership.authorizationGrants) {
      if (!grant || typeof grant.id !== "string" || grantIds.has(grant.id)) {
        return { status: "conflict", reason: "duplicate-or-invalid-grant-identity", subjectRef, sourceCollection };
      }
      grantIds.add(grant.id);
      const validation = validateAuthorizationGrant(grant, membership.churchId, ownership, Date.parse(now), { allowRevoked: true });
      const ownershipValidation = grant.status === "revoked"
        ? { valid: true }
        : validateAuthorizationGrantScopeOwnership(grant, membership.churchId, ownership);
      if ((!validation.valid && !validation.revoked) || !ownershipValidation.valid) {
        const issue = validation.valid || validation.revoked ? ownershipValidation : validation;
        return { status: "conflict", reason: reasonCodeForGrant(issue, grant, ownership, membership.churchId), subjectRef, sourceCollection };
      }
      if (grant.status === "active" && grant.capability === "church.admin" && grant.scope?.type === "church" &&
          grant.scope.id === membership.churchId && validation.valid) hasAdministratorGrant = true;
    }
    if (hasAdministratorGrant !== (membership.role === "admin")) {
      return { status: "conflict", reason: "administrator-role-grant-mismatch", subjectRef, sourceCollection };
    }
    return { status: "already-authoritative", subjectRef, sourceCollection, grants: [], existingGrants: membership.authorizationGrants };
  }
  const issues = legacyMembershipPermissionIssues(membership);
  if (issues.length) return { status: "conflict", reasons: issues, subjectRef, sourceCollection };
  if (scopeReferenceLimitExceeded) return { status: "conflict", reason: "scope-reference-limit", subjectRef, sourceCollection };
  if (membership.authorizationGrants !== undefined && !Array.isArray(membership.authorizationGrants)) {
    return { status: "conflict", reason: "malformed-existing-grant-set", subjectRef, sourceCollection };
  }
  const existingGrants = membership.authorizationGrants || [];
  const grantIds = new Set();
  for (const grant of existingGrants) {
    if (!grant || typeof grant.id !== "string" || grantIds.has(grant.id)) {
      return { status: "conflict", reason: "duplicate-or-invalid-grant-identity", subjectRef, sourceCollection };
    }
    grantIds.add(grant.id);
    const validation = validateAuthorizationGrant(grant, membership.churchId, ownership, Date.parse(now), { allowRevoked: true });
    const ownershipValidation = grant.status === "revoked"
      ? { valid: true }
      : validateAuthorizationGrantScopeOwnership(grant, membership.churchId, ownership);
    if ((!validation.valid && !validation.revoked) || !ownershipValidation.valid) {
      const issue = validation.valid || validation.revoked ? ownershipValidation : validation;
      return { status: "conflict", reason: reasonCodeForGrant(issue, grant, ownership, membership.churchId), subjectRef, sourceCollection };
    }
    if (!isMigrationGrant(grant) && !validIndependentProvenance(grant)) {
      return { status: "conflict", reason: "existing-explicit-grant-provenance-unknown", subjectRef, sourceCollection };
    }
    if (grant.capability === "church.admin" && membership.role !== "admin" && !isMigrationGrant(grant)) {
      return { status: "conflict", reason: "unauthorized-administrator-grant", subjectRef, sourceCollection };
    }
  }
  const mapped = mapLegacyMembershipToDurableGrants({ membership, ownership, now });
  if (mapped.issues.length) return { status: "conflict", reasons: mapped.issues, subjectRef, sourceCollection };
  if (mapped.invalidGrants.length) {
    return {
      status: "conflict",
      reason: reasonCodeForGrant(mapped.invalidGrants[0].validation, mapped.invalidGrants[0].grant, ownership, membership.churchId),
      scopeType: mapped.invalidGrants[0].grant.scope.type,
      subjectRef,
      sourceCollection,
    };
  }
  if (mapped.grants.some((grant) => grant.capability === "church.admin") && membership.role !== "admin") {
    return { status: "conflict", reason: "unauthorized-administrator-grant", subjectRef, sourceCollection };
  }
  const existingBytes = membershipDocumentBytes(membership);
  const potentialExpansions = potentialIndependentGrantExpansions({
    existingGrants,
    mappedGrants: mapped.grants,
    now,
  });
  const grantSet = reconcileMigrationGrants(existingGrants, mapped.grants, now);
  if (grantSet.conflict) return { status: "conflict", reason: grantSet.conflict, subjectRef, sourceCollection };
  if (state.source === "shadow-prepared" &&
      state.state.preparedPermissionRevision === membershipPermissionRevision(membership) &&
      state.state.preparedSourceFingerprint === mapped.sourceFingerprint &&
      JSON.stringify(stableValue(existingGrants)) === JSON.stringify(stableValue(grantSet.grants))) {
    return {
      status: "already-prepared", subjectRef, sourceCollection,
      grants: existingGrants, proposedGrants: mapped.grants, existingGrants,
      sourceFingerprint: mapped.sourceFingerprint,
      knownDifferences: mapped.knownDifferences,
      potentialExpansions,
      beforeBytes: existingBytes,
      afterBytes: existingBytes,
    };
  }
  const nextRevision = nextMembershipPermissionRevision(membership);
  const nextState = {
    version: 1,
    source: "shadow-prepared",
    grantSchemaVersion: AUTHORIZATION_GRANT_SCHEMA_VERSION,
    migrationVersion: AUTHORIZATION_GRANT_MIGRATION_VERSION,
    preparedPermissionRevision: nextRevision,
      preparedSourceFingerprint: mapped.sourceFingerprint,
    preparedAt: now,
    preparedBy: MIGRATION_ACTOR,
  };
  const nextMembership = {
    ...membership,
    authorizationGrants: grantSet.grants,
    authorizationState: nextState,
    permissionsRevision: nextRevision,
  };
  const nextBytes = membershipDocumentBytes(nextMembership);
  if (nextBytes > AUTHORIZATION_GRANT_MAX_MEMBERSHIP_BYTES) {
    return { status: "conflict", reason: "membership-document-size-limit", subjectRef, sourceCollection };
  }
  return {
    status: "eligible",
    subjectRef,
    sourceCollection,
    grants: grantSet.grants,
    proposedGrants: mapped.grants,
    existingGrants,
    nextMembership,
    sourceFingerprint: mapped.sourceFingerprint,
    knownDifferences: mapped.knownDifferences,
    potentialExpansions,
    beforeBytes: existingBytes,
    afterBytes: nextBytes,
    nextRevision,
  };
};

const reconcileMigrationGrants = (existing, candidates, now) => {
  const byId = new Map(existing.map((grant) => [grant.id, grant]));
  const candidateById = new Map(candidates.map((grant) => [grant.id, grant]));
  const output = [];
  for (const grant of existing) {
    if (!isMigrationGrant(grant)) {
      output.push(grant);
      continue;
    }
    const candidate = candidateById.get(grant.id);
    if (!candidate) {
      if (grant.status === "revoked") output.push(grant);
      else output.push({
        ...grant,
        status: "revoked",
        grantRevision: (Number.isSafeInteger(grant.grantRevision) ? grant.grantRevision : 1) + 1,
        revokedAt: now,
        revokedBy: MIGRATION_ACTOR,
        updatedAt: now,
        updatedBy: MIGRATION_ACTOR,
      });
      continue;
    }
    if (grant.status === "revoked") return { grants: existing, conflict: "migration-grant-already-revoked" };
    if (grant.migration?.sourceFingerprint === candidate.migration.sourceFingerprint &&
        grant.provenance?.field === candidate.provenance.field &&
        grant.capability === candidate.capability &&
        JSON.stringify(stableValue(grant.scope)) === JSON.stringify(stableValue(candidate.scope)) &&
        JSON.stringify(stableValue(grant.restrictions || {})) === JSON.stringify(stableValue(candidate.restrictions || {}))) {
      output.push(grant);
      byId.delete(grant.id);
      continue;
    }
    output.push({
      ...candidate,
      createdAt: grant.createdAt || candidate.createdAt,
      createdBy: grant.createdBy || candidate.createdBy,
      grantRevision: (Number.isSafeInteger(grant.grantRevision) ? grant.grantRevision : 1) +
        (grant.migration?.sourceFingerprint === candidate.migration.sourceFingerprint ? 0 : 1),
      updatedAt: now,
      updatedBy: MIGRATION_ACTOR,
    });
    byId.delete(grant.id);
  }
  for (const [id, grant] of candidateById) {
    if (byId.has(id)) {
      // A matching identity with non-migration provenance is a collision, not
      // permission for the migration to replace an independently authored row.
      return { grants: existing, conflict: "grant-identity-provenance-conflict" };
    }
    if (!existing.some((row) => row.id === id)) output.push(grant);
  }
  return { grants: output, conflict: null };
};

const makeReport = (churchId, dryRun) => ({
  schemaVersion: 1,
  migration: AUTHORIZATION_GRANT_MIGRATION_NAME,
  migrationVersion: AUTHORIZATION_GRANT_MIGRATION_VERSION,
  churchRef: opaqueRef(churchId, churchId),
  mode: dryRun ? "dry-run" : "apply",
  membershipsInspected: 0,
  membershipsEligible: 0,
  membershipsPrepared: 0,
  membershipsAlreadyPrepared: 0,
  membershipsAlreadyAuthoritative: 0,
  inactiveMemberships: 0,
  proposedGrantCountsByFamily: {},
  proposedGrantCountsByScope: {},
  existingExplicitGrants: 0,
  missingOrArchivedResources: 0,
  crossChurchScopes: 0,
  invalidOrAmbiguousPermissions: 0,
  potentialAccessExpansions: [],
  potentialAccessReductions: [],
  pendingInvitationsRequiringReview: 0,
  pendingInvitationsDeferred: 0,
  concurrentModificationConflicts: 0,
  unresolvedRecords: [],
  membershipDocumentSizes: { count: 0, beforeBytes: 0, estimatedAfterBytes: 0, maxBeforeBytes: 0, maxAfterBytes: 0 },
  grantsPerMembership: [],
  estimatedOperations: { firestoreReads: 0, firestoreWrites: 0, transactions: 0 },
  actualOperations: { firestoreReads: 0, firestoreWrites: 0, transactions: 0 },
  verifiedPreparedMemberships: 0,
  lastMembershipDocumentId: null,
  complete: true,
  successful: true,
});

const appendUnresolved = (report, item) => {
  report.unresolvedRecords.push(item);
  report.successful = false;
  if (item.sourceCollection === "invites") return;
  if (item.reasonCode === "cross-church-scope" || item.reasonCode === "cross-church-or-inconsistent-scope") {
    report.crossChurchScopes += 1;
  } else if (item.reasonCode === "missing-or-archived-scope") {
    report.missingOrArchivedResources += 1;
  } else report.invalidOrAmbiguousPermissions += 1;
};

const updateCandidateReport = (report, candidate) => {
  report.existingExplicitGrants += candidate.existingGrants.length;
  report.grantsPerMembership.push(candidate.grants.length);
  candidate.proposedGrants.forEach((grant) => {
    increment(report.proposedGrantCountsByFamily, familyOf(grant.capability));
    increment(report.proposedGrantCountsByScope, grant.scope.type);
  });
  candidate.knownDifferences.forEach((difference) => {
    report.potentialAccessReductions.push({ membershipRef: candidate.subjectRef, ...difference });
  });
  candidate.potentialExpansions.forEach((expansion) => {
    report.potentialAccessExpansions.push({ membershipRef: candidate.subjectRef, ...expansion });
  });
  report.membershipDocumentSizes.count += 1;
  report.membershipDocumentSizes.beforeBytes += candidate.beforeBytes;
  report.membershipDocumentSizes.estimatedAfterBytes += candidate.afterBytes;
  report.membershipDocumentSizes.maxBeforeBytes = Math.max(report.membershipDocumentSizes.maxBeforeBytes, candidate.beforeBytes);
  report.membershipDocumentSizes.maxAfterBytes = Math.max(report.membershipDocumentSizes.maxAfterBytes, candidate.afterBytes);
};

const queryChurchRows = async ({ firestore, collectionName, churchId, pageSize, maxRows = MAX_RESOURCE_ROWS }) => {
  const rows = [];
  let cursor = "";
  let reads = 0;
  while (true) {
    let query = firestore.collection(collectionName)
      .where("churchId", "==", churchId)
      .orderBy(FieldPath.documentId(), "asc")
      .limit(pageSize);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();
    reads += page.size;
    rows.push(...page.docs.map((doc) => ({ ...doc.data(), id: doc.id })));
    if (rows.length > maxRows) throw new Error("church-resource-row-limit");
    if (page.size < pageSize) break;
    cursor = page.docs.at(-1).id;
  }
  return { rows, reads };
};

const ownershipFromRows = ({ churchId, church, teams, categories, positions, serviceTypes }) => ({
  churches: { [churchId]: church },
  teams: Object.fromEntries(teams.map((row) => [row.id, row])),
  categories: Object.fromEntries(categories.map((row) => [row.id, row])),
  positions: Object.fromEntries(positions.map((row) => [row.id, row])),
  serviceTypes: Object.fromEntries(serviceTypes.map((row) => [row.id, row])),
});

const referencedScopeIds = (membership) => {
  const ids = { team: new Set(), category: new Set(), position: new Set(), serviceType: new Set() };
  const grants = mapLegacyPrincipalToGrants({
    type: "human",
    churchId: membership.churchId,
    role: membership.role,
    controllerAccess: membership.controllerAccess ?? membership.appAccess,
    permissions: membership.permissions || {},
    boardAccess: membership.boardAccess,
  });
  const add = (grant) => {
    if (grant?.scope?.type && ids[grant.scope.type] && safeResourceId(grant.scope.id)) ids[grant.scope.type].add(grant.scope.id);
    (grant?.restrictions?.serviceTypeIds || []).forEach((id) => { if (safeResourceId(id)) ids.serviceType.add(id); });
  };
  grants.forEach(add);
  (Array.isArray(membership.authorizationGrants) ? membership.authorizationGrants : []).forEach(add);
  return ids;
};

const ownershipForMigrationCandidate = async ({ firestore, membership, ownership }) => {
  const ids = referencedScopeIds(membership);
  const referenceCount = Object.values(ids).reduce((sum, set) => sum + set.size, 0);
  if (referenceCount > MAX_GRANT_SCOPE_RESOURCES) {
    return { ownership, reads: 0, scopeReferenceLimitExceeded: true };
  }
  const maps = {
    team: { ...ownership.teams },
    category: { ...ownership.categories },
    position: { ...ownership.positions },
    serviceType: { ...ownership.serviceTypes },
  };
  const collections = {
    team: "teams",
    category: TEAM_CATEGORY_COLLECTION,
    position: "teamPositions",
    serviceType: SERVICE_TYPE_COLLECTION,
  };
  let reads = 0;
  const loadMissing = async (type, resourceIds) => {
    const missing = [...resourceIds].filter((id) => !maps[type][id]);
    const snapshots = await Promise.all(missing.map((id) =>
      firestore.collection(collections[type]).doc(id).get()));
    reads += snapshots.length;
    snapshots.forEach((snapshot) => {
      if (snapshot.exists) maps[type][snapshot.id] = { id: snapshot.id, ...snapshot.data() };
    });
  };
  await Promise.all(Object.keys(ids).map((type) => loadMissing(type, ids[type])));
  for (const row of Object.values(maps.category)) {
    if (safeResourceId(row.teamId)) ids.team.add(row.teamId);
  }
  for (const row of Object.values(maps.position)) {
    if (safeResourceId(row.teamId)) ids.team.add(row.teamId);
    if (safeResourceId(row.categoryId)) ids.category.add(row.categoryId);
  }
  const expandedReferenceCount = Object.values(ids).reduce((sum, set) => sum + set.size, 0);
  if (expandedReferenceCount > MAX_GRANT_SCOPE_RESOURCES) {
    return { ownership, reads, scopeReferenceLimitExceeded: true };
  }
  await Promise.all([loadMissing("team", ids.team), loadMissing("category", ids.category)]);
  return {
    ownership: { ...ownership, teams: maps.team, categories: maps.category, positions: maps.position, serviceTypes: maps.serviceType },
    reads,
    transactionScopeReads: expandedReferenceCount,
    scopeReferenceLimitExceeded: false,
  };
};

const readOwnershipInTransaction = async ({ transaction, firestore, churchId, membership }) => {
  const source = mapLegacyPrincipalToGrants({
    type: "human", churchId, role: membership.role,
    controllerAccess: membership.controllerAccess ?? membership.appAccess,
    permissions: membership.permissions || {}, boardAccess: membership.boardAccess,
  });
  const existing = Array.isArray(membership.authorizationGrants) ? membership.authorizationGrants : [];
  const teamIds = new Set(source.filter((grant) => grant.scope.type === "team").map((grant) => grant.scope.id));
  const categoryIds = new Set();
  const positionIds = new Set();
  const serviceTypeIds = new Set();
  let readDocuments = 0;
  const addGrantScope = (grant) => {
    if (grant.scope?.type === "team" && safeResourceId(grant.scope.id)) teamIds.add(grant.scope.id);
    if (grant.scope?.type === "category" && safeResourceId(grant.scope.id)) categoryIds.add(grant.scope.id);
    if (grant.scope?.type === "position" && safeResourceId(grant.scope.id)) positionIds.add(grant.scope.id);
    if (grant.scope?.type === "serviceType" && safeResourceId(grant.scope.id)) serviceTypeIds.add(grant.scope.id);
    grant.restrictions?.serviceTypeIds?.forEach((id) => { if (safeResourceId(id)) serviceTypeIds.add(id); });
  };
  existing.forEach(addGrantScope);
  if (teamIds.size + categoryIds.size + positionIds.size + serviceTypeIds.size > MAX_GRANT_SCOPE_RESOURCES) {
    throw new Error("scope-reference-limit");
  }
  const loadRows = async (collectionName, ids) => Promise.all([...ids].map(async (id) => {
    readDocuments += 1;
    const snapshot = await transaction.get(firestore.collection(collectionName).doc(id));
    return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
  }));
  const [initialTeams, initialCategories, initialPositions, serviceTypes] = await Promise.all([
    loadRows("teams", teamIds),
    loadRows(TEAM_CATEGORY_COLLECTION, categoryIds),
    loadRows("teamPositions", positionIds),
    loadRows(SERVICE_TYPE_COLLECTION, serviceTypeIds),
  ]);
  const teamRows = initialTeams.filter(Boolean);
  const categoryRows = initialCategories.filter(Boolean);
  const positionRows = initialPositions.filter(Boolean);
  const ownerTeamIds = new Set([
    ...categoryRows.map((row) => row.teamId),
    ...positionRows.map((row) => row.teamId),
  ].filter(safeResourceId));
  const ownerCategoryIds = new Set(positionRows.map((row) => row.categoryId).filter(safeResourceId));
  if (teamIds.size + categoryIds.size + positionIds.size + serviceTypeIds.size + ownerTeamIds.size + ownerCategoryIds.size > MAX_GRANT_SCOPE_RESOURCES) {
    throw new Error("scope-reference-limit");
  }
  const missingTeamIds = [...ownerTeamIds].filter((id) => !teamRows.some((row) => row.id === id));
  const missingCategoryIds = [...ownerCategoryIds].filter((id) => !categoryRows.some((row) => row.id === id));
  const [extraTeams, extraCategories] = await Promise.all([
    loadRows("teams", missingTeamIds),
    loadRows(TEAM_CATEGORY_COLLECTION, missingCategoryIds),
  ]);
  teamRows.push(...extraTeams.filter(Boolean));
  categoryRows.push(...extraCategories.filter(Boolean));
  const churchSnapshot = await transaction.get(firestore.collection("churches").doc(churchId));
  readDocuments += 1;
  const church = churchSnapshot.exists ? { id: churchSnapshot.id, ...churchSnapshot.data() } : null;
  return {
    ownership: ownershipFromRows({
    churchId,
    church,
    teams: teamRows,
    categories: categoryRows,
    positions: positionRows,
    serviceTypes: serviceTypes.filter(Boolean),
    }),
    reads: readDocuments,
  };
};

const applyMembershipMigration = async ({ firestore, membershipId, churchId, expectedFingerprint, clock }) => {
  const membershipRef = firestore.collection("memberships").doc(membershipId);
  const verificationRef = firestore.collection(AUTHORIZATION_VERIFICATION_COLLECTION)
    .doc(authorizationVerificationRecordId(churchId, membershipId));
  return firestore.runTransaction(async (transaction) => {
    const [membershipSnapshot, verificationSnapshot] = await Promise.all([
      transaction.get(membershipRef), transaction.get(verificationRef),
    ]);
    if (!membershipSnapshot.exists) return { status: "missing" };
    const membership = { id: membershipSnapshot.id, ...membershipSnapshot.data() };
    if (membership.churchId !== churchId || membership.membershipId && membership.membershipId !== membershipSnapshot.id) {
      return { status: "scope-changed" };
    }
    if (membership.status !== "active") return { status: "inactive" };
    if (membershipPermissionSourceFingerprint(membership) !== expectedFingerprint) {
      return { status: "concurrent-modification" };
    }
    const state = resolveMembershipAuthorizationState(membership);
    if (!state.valid) return { status: "invalid-state" };
    if (state.source === "grant-authoritative") return { status: "already-authoritative" };
    const now = new Date(clock()).toISOString();
    const ownershipResult = await readOwnershipInTransaction({ transaction, firestore, churchId, membership });
    const ownership = ownershipResult.ownership;
    const currentChurch = ownership.churches?.[churchId];
    if (!active(currentChurch) || (currentChurch.churchId && currentChurch.churchId !== churchId)) {
      return { status: "church-changed", reads: ownershipResult.reads + 1 };
    }
    const candidate = analyzeMembership({ membership, ownership, now });
    if (candidate.status !== "eligible") return { status: candidate.status, reason: candidate.reason || candidate.reasons?.[0], reads: ownershipResult.reads + 1 };
    if (candidate.sourceFingerprint !== expectedFingerprint) return { status: "concurrent-modification", reads: ownershipResult.reads + 1 };
    const revision = nextMembershipPermissionRevision(membership);
    const nextMembership = {
      ...membership,
      authorizationGrants: candidate.grants,
      authorizationState: {
        version: 1,
        source: "shadow-prepared",
        grantSchemaVersion: AUTHORIZATION_GRANT_SCHEMA_VERSION,
        migrationVersion: AUTHORIZATION_GRANT_MIGRATION_VERSION,
        preparedPermissionRevision: revision,
        preparedSourceFingerprint: candidate.sourceFingerprint,
        preparedAt: now,
        preparedBy: MIGRATION_ACTOR,
      },
      permissionsRevision: revision,
      authorizationPolicyVersion: AUTHORIZATION_POLICY_VERSION,
      authorizationUpdatedAt: now,
    };
    const subjectId = membership.membershipId || membershipSnapshot.id;
    const event = buildAuthorizationOutboxEvent({
      kind: "membership",
      churchId,
      subjectId,
      revision,
      record: buildMembershipAuthorizationRecord({
        membership: nextMembership,
        membershipId: subjectId,
        churchId,
        updatedAt: now,
      }),
      createdAt: now,
    });
    const auditId = `authz_grant_migration_${sha256(`${churchId}\0${subjectId}\0${expectedFingerprint}\0${AUTHORIZATION_GRANT_MIGRATION_VERSION}`).slice(0, 40)}`;
    const auditRef = firestore.collection("securityEvents").doc(auditId);
    const outboxRef = firestore.collection("authorizationOutbox").doc(event.eventId);
    const [auditSnapshot, outboxSnapshot] = await Promise.all([
      transaction.get(auditRef),
      transaction.get(outboxRef),
    ]);
    if (auditSnapshot.exists || outboxSnapshot.exists) return { status: "idempotent-conflict", reads: ownershipResult.reads + 5 };
    const { id: _id, ...persistedMembership } = nextMembership;
    transaction.update(membershipRef, persistedMembership);
    if (verificationSnapshot.exists && verificationSnapshot.get("status") === "ready") {
      transaction.update(verificationRef, {
        status: "stale",
        staleAt: now,
        staleReason: "membership-grants-prepared-again",
      });
    }
    transaction.create(outboxRef, event);
    transaction.create(auditRef, {
      eventId: auditId,
      type: "authorization_grants_prepared",
      churchId,
      targetMembershipRef: opaqueRef(churchId, subjectId),
      migration: AUTHORIZATION_GRANT_MIGRATION_NAME,
      migrationVersion: AUTHORIZATION_GRANT_MIGRATION_VERSION,
      sourceFingerprint: expectedFingerprint,
      grantCount: candidate.grants.length,
      permissionsRevision: revision,
      createdAt: now,
    });
    return { status: "prepared", grants: candidate.grants.length, revision, eventId: event.eventId, reads: ownershipResult.reads + 5 };
  });
};

const inspectPendingInvitations = async ({ firestore, churchId, pageSize, report }) => {
  const { rows, reads } = await queryChurchRows({ firestore, collectionName: "invites", churchId, pageSize });
  report.estimatedOperations.firestoreReads += reads;
  report.actualOperations.firestoreReads += reads;
  for (const invite of rows.filter((row) => row.status === "pending")) {
    const reasonCode = Array.isArray(invite.authorizationGrants) && invite.authorizationGrants.length > 0 ||
        invite.authorizationGrants !== undefined && !Array.isArray(invite.authorizationGrants)
      ? "pending-invitation-grant-review"
      : !new Set(["admin", "member"]).has(invite.role)
      ? "pending-invitation-role-review"
      : legacyMembershipPermissionIssues({
          ...invite,
          status: "active",
          role: invite.role,
        }).length
        ? "pending-invitation-permission-review"
        : null;
    if (!reasonCode) {
      report.pendingInvitationsDeferred += 1;
      continue;
    }
    report.pendingInvitationsRequiringReview += 1;
    appendUnresolved(report, {
      sourceCollection: "invites",
      subjectRef: opaqueRef(churchId, invite.inviteId || invite.id || "unknown"),
      reasonCode,
    });
  }
};

export const createAuthorizationGrantMigration = ({ firestore, pageSize = DEFAULT_PAGE_SIZE, clock = () => Date.now() } = {}) => {
  if (!firestore) throw new TypeError("Firestore is required.");
  const boundedPageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(pageSize)));

  const run = async ({ churchId, membershipId = "", dryRun = true, maxMemberships = 5_000, after = "", reportState = null, onProgress } = {}) => {
    if (!textId(churchId) || !Number.isSafeInteger(maxMemberships) || maxMemberships < 1 || maxMemberships > 100_000) {
      throw new TypeError("An explicit church scope and bounded membership limit are required.");
    }
    if ((membershipId && !ID.test(membershipId)) || (after && !ID.test(after))) throw new TypeError("Invalid migration cursor or membership ID.");
    if (membershipId && (after || reportState)) throw new TypeError("A membership-scoped run cannot also use a cursor or resume state.");
    if (reportState && (dryRun || reportState.schemaVersion !== 1 ||
        reportState.migrationVersion !== AUTHORIZATION_GRANT_MIGRATION_VERSION ||
        reportState.churchRef !== opaqueRef(churchId, churchId) || reportState.mode !== "apply")) {
      throw new TypeError("Resume state does not match this apply migration and church scope.");
    }
    const startedAt = clock();
    const report = reportState ? JSON.parse(JSON.stringify(reportState)) : makeReport(churchId, dryRun);
    report.mode = dryRun ? "dry-run" : "apply";
    report.complete = true;
    let resumedCursor = after || report.lastMembershipDocumentId || "";
    const churchSnapshot = await firestore.collection("churches").doc(churchId).get();
    report.estimatedOperations.firestoreReads += 1;
    report.actualOperations.firestoreReads += 1;
    if (!churchSnapshot.exists || !active(churchSnapshot.data())) {
      throw new Error("church-missing-or-inactive");
    }
    const [teamResult, categoryResult, positionResult, serviceTypeResult] = await Promise.all([
      queryChurchRows({ firestore, collectionName: "teams", churchId, pageSize: boundedPageSize }),
      queryChurchRows({ firestore, collectionName: TEAM_CATEGORY_COLLECTION, churchId, pageSize: boundedPageSize }),
      queryChurchRows({ firestore, collectionName: "teamPositions", churchId, pageSize: boundedPageSize }),
      queryChurchRows({ firestore, collectionName: SERVICE_TYPE_COLLECTION, churchId, pageSize: boundedPageSize }),
    ]);
    report.estimatedOperations.firestoreReads += teamResult.reads + categoryResult.reads + positionResult.reads + serviceTypeResult.reads;
    report.actualOperations.firestoreReads += teamResult.reads + categoryResult.reads + positionResult.reads + serviceTypeResult.reads;
    const ownership = ownershipFromRows({
      churchId,
      church: { id: churchSnapshot.id, ...churchSnapshot.data() },
      teams: teamResult.rows,
      categories: categoryResult.rows,
      positions: positionResult.rows,
      serviceTypes: serviceTypeResult.rows,
    });
    if (!reportState) await inspectPendingInvitations({ firestore, churchId, pageSize: boundedPageSize, report });

    let rows;
    let query;
    if (membershipId) {
      const snapshot = await firestore.collection("memberships").doc(membershipId).get();
      report.estimatedOperations.firestoreReads += 1;
      report.actualOperations.firestoreReads += 1;
      rows = snapshot.exists && snapshot.data().churchId === churchId
        ? [{ ...snapshot.data(), id: snapshot.id }]
        : [];
      if (!rows.length) {
        appendUnresolved(report, {
          sourceCollection: "memberships",
          subjectRef: opaqueRef(churchId, membershipId),
          reasonCode: "membership-not-found-or-outside-church",
        });
      }
    } else {
      query = firestore.collection("memberships")
        .where("churchId", "==", churchId)
        .orderBy(FieldPath.documentId(), "asc");
      rows = [];
      let cursor = resumedCursor;
      while (rows.length < maxMemberships) {
        let pageQuery = query.limit(Math.min(boundedPageSize, maxMemberships - rows.length));
        if (cursor) pageQuery = pageQuery.startAfter(cursor);
        const page = await pageQuery.get();
        report.estimatedOperations.firestoreReads += page.size;
        report.actualOperations.firestoreReads += page.size;
        if (page.empty) break;
        rows.push(...page.docs.map((doc) => ({ ...doc.data(), id: doc.id })));
        cursor = page.docs.at(-1).id;
        if (page.size < boundedPageSize) break;
      }
      const lastReadMembershipId = rows.at(-1)?.id || resumedCursor;
      report.lastMembershipDocumentId = resumedCursor || null;
      if (rows.length >= maxMemberships) {
        const next = await query.startAfter(lastReadMembershipId).limit(1).get();
        report.estimatedOperations.firestoreReads += next.size;
        report.actualOperations.firestoreReads += next.size;
        if (!next.empty) report.complete = false;
      }
    }

    for (const membership of rows) {
      report.membershipsInspected += 1;
      const membershipIdValue = membership.membershipId || membership.id;
      report.lastMembershipDocumentId = membership.id;
      const membershipState = resolveMembershipAuthorizationState(membership);
      const candidateOwnershipResult = membership.status === "active" && membershipState.valid
        ? await ownershipForMigrationCandidate({ firestore, membership, ownership })
        : { ownership, reads: 0, transactionScopeReads: 0, scopeReferenceLimitExceeded: false };
      report.estimatedOperations.firestoreReads += candidateOwnershipResult.reads;
      report.actualOperations.firestoreReads += candidateOwnershipResult.reads;
      const candidate = analyzeMembership({
        membership,
        ownership: candidateOwnershipResult.ownership,
        scopeReferenceLimitExceeded: candidateOwnershipResult.scopeReferenceLimitExceeded,
        now: new Date(clock()).toISOString(),
      });
      if (candidate.status === "inactive") {
        report.inactiveMemberships += 1;
        if (!dryRun && onProgress) await onProgress({ membershipDocumentId: membership.id, report });
        continue;
      }
      if (candidate.status === "already-prepared") {
        report.membershipsAlreadyPrepared += 1;
        report.membershipsEligible += 1;
        updateCandidateReport(report, candidate);
        report.verifiedPreparedMemberships += 1;
        if (!dryRun && onProgress) await onProgress({ membershipDocumentId: membership.id, report });
        continue;
      }
      if (candidate.status === "already-authoritative") {
        report.membershipsAlreadyAuthoritative += 1;
        report.existingExplicitGrants += candidate.existingGrants.length;
        if (!dryRun && onProgress) await onProgress({ membershipDocumentId: membership.id, report });
        continue;
      }
      if (candidate.status !== "eligible") {
        appendUnresolved(report, {
          sourceCollection: "memberships",
          subjectRef: candidate.subjectRef,
          reasonCode: candidate.reason || candidate.reasons?.[0] || "membership-review-required",
          ...(candidate.scopeType ? { scopeType: candidate.scopeType } : {}),
        });
        if (!dryRun && onProgress) await onProgress({ membershipDocumentId: membership.id, report });
        continue;
      }
      report.membershipsEligible += 1;
      updateCandidateReport(report, candidate);
      report.estimatedOperations.transactions += 1;
      report.estimatedOperations.firestoreReads += 5 + (candidateOwnershipResult.transactionScopeReads || 0);
      report.estimatedOperations.firestoreWrites += 3;
      if (dryRun) {
        report.membershipsAlreadyPrepared += 0;
        continue;
      }
      report.actualOperations.transactions += 1;
      const transactionResult = await applyMembershipMigration({
        firestore,
        membershipId: membershipIdValue,
        churchId,
        expectedFingerprint: candidate.sourceFingerprint,
        clock,
      });
      report.actualOperations.firestoreReads += transactionResult.reads || 1;
      if (transactionResult.status === "prepared") {
        report.membershipsPrepared += 1;
        report.actualOperations.firestoreWrites += 3;
        const freshSnapshot = await firestore.collection("memberships").doc(membershipIdValue).get();
        report.actualOperations.firestoreReads += 1;
        const fresh = freshSnapshot.data();
        if (fresh?.authorizationState?.source === "shadow-prepared" &&
            fresh.authorizationState.preparedPermissionRevision === fresh.permissionsRevision &&
            membershipPermissionSourceFingerprint(fresh) === candidate.sourceFingerprint) {
          report.verifiedPreparedMemberships += 1;
          report.actualOperations.firestoreReads += 0;
        } else {
          appendUnresolved(report, {
            sourceCollection: "memberships",
            subjectRef: candidate.subjectRef,
            reasonCode: "post-migration-verification-failed",
          });
        }
      } else if (transactionResult.status === "already-prepared") {
        report.membershipsAlreadyPrepared += 1;
        report.verifiedPreparedMemberships += 1;
      } else if (transactionResult.status === "already-authoritative") {
        report.membershipsAlreadyAuthoritative += 1;
      } else if (transactionResult.status === "inactive") {
        report.inactiveMemberships += 1;
      } else if (transactionResult.status === "concurrent-modification") {
        report.concurrentModificationConflicts += 1;
        appendUnresolved(report, { sourceCollection: "memberships", subjectRef: candidate.subjectRef, reasonCode: "concurrent-permission-modification" });
      } else {
        appendUnresolved(report, {
          sourceCollection: "memberships",
          subjectRef: candidate.subjectRef,
          reasonCode: transactionResult.reason || `migration-${transactionResult.status}`,
        });
      }
      if (onProgress) await onProgress({ membershipDocumentId: membership.id, report });
    }
    report.grantsPerMembership.sort((a, b) => a - b);
    report.grantCountSummary = summarizeCounts(report.grantsPerMembership);
    report.elapsedMs = Math.max(0, clock() - startedAt);
    report.successful = report.complete && report.unresolvedRecords.length === 0 &&
      report.membershipsPrepared + report.membershipsAlreadyPrepared + report.membershipsAlreadyAuthoritative >= report.membershipsEligible;
    return report;
  };

  return Object.freeze({ run });
};

const summarizeCounts = (counts) => {
  if (!counts.length) return { min: 0, p50: 0, p95: 0, max: 0 };
  const at = (percentile) => counts[Math.min(counts.length - 1, Math.ceil(counts.length * percentile) - 1)];
  return { min: counts[0], p50: at(0.5), p95: at(0.95), max: counts.at(-1) };
};
