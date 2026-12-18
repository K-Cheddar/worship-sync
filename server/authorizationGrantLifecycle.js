import { createHash } from "node:crypto";
import {
  AUTHORIZATION_POLICY_VERSION,
  validateAuthorizationGrant,
  validateAuthorizationGrantScopeOwnership,
} from "../shared/authorization/evaluator.js";
import {
  MEMBERSHIP_AUTHORIZATION_STATE_VERSION,
  resolveMembershipAuthorizationState,
} from "../shared/authorization/membershipState.js";
import {
  buildAuthorizationOutboxEvent,
  buildMembershipAuthorizationRecord,
  membershipPermissionRevision,
  nextMembershipPermissionRevision,
} from "./authorizationRevisions.js";
import { membershipPermissionSourceFingerprint } from "./authorizationGrantMigration.js";
import {
  AUTHORIZATION_VERIFICATION_COLLECTION,
  authorizationGrantFingerprint,
  authorizationVerificationRecordId,
} from "./authorizationVerificationEvidence.js";
import {
  AUTHORIZATION_GRANT_MIGRATION_VERSION,
  AUTHORIZATION_GRANT_SCHEMA_VERSION,
} from "./authorizationGrantMigration.js";

const SERVICE_TYPE_COLLECTION = "scheduleMutationPrototypeServiceTypes";
const MAX_GRANT_SCOPE_RESOURCES = 200;
const REQUIRED_CUTOVER_FAMILIES = Object.freeze([
  "teams",
  "services",
  "controller",
  "board-moderation",
  "membership-administration",
  "volunteer-self-service",
  "notifications",
  "schedule-publication",
]);
const REQUIRED_SHADOW_CLASSIFICATIONS = Object.freeze([
  "intendedCompatibility",
  "confirmedLegacyVulnerability",
  "unexpectedAccessExpansion",
  "unexpectedAccessReduction",
  "indeterminate",
]);
const MISMATCH_CLASSIFICATIONS = new Set([
  "confirmedLegacyVulnerability",
  "unexpectedAccessExpansion",
  "unexpectedAccessReduction",
]);
const sha256 = (value) => createHash("sha256").update(String(value)).digest("hex");
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const safeDocumentId = (value) => typeof value === "string" && value.length > 0 && value.length <= 500 &&
  value.trim() === value && !/[\/\u0000-\u001f]/.test(value);
const active = (record) => isRecord(record) && record.status !== "archived" && record.status !== "deleted" &&
  record.status !== "inactive" && !record.archivedAt && !record.deletedAt && record.active !== false;
const unavailable = () => Object.assign(new Error("Current authorization state could not be verified."), {
  statusCode: 503,
  code: "AUTHORIZATION_UNAVAILABLE",
});
const conflict = (message = "Authorization changed. Reload and try again.") => Object.assign(new Error(message), {
  statusCode: 409,
  code: "AUTHORIZATION_CONFLICT",
});

const readDocumentMap = async ({ transaction, firestore, collectionName, ids }) => {
  if (ids.size > MAX_GRANT_SCOPE_RESOURCES) throw unavailable();
  const rows = await Promise.all([...ids].map(async (id) => {
    const snapshot = await transaction.get(firestore.collection(collectionName).doc(id));
    return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
  }));
  return Object.fromEntries(rows.filter(Boolean).map((row) => [row.id, row]));
};

const ownershipFor = async ({ transaction, firestore, churchId, grants = [], scope = null }) => {
  const churchSnapshot = await transaction.get(firestore.collection("churches").doc(churchId));
  const church = churchSnapshot.exists ? { id: churchSnapshot.id, ...churchSnapshot.data() } : null;
  if (!active(church) || churchSnapshot.id !== churchId) return { complete: false };
  const ids = { team: new Set(), category: new Set(), position: new Set(), serviceType: new Set() };
  const addScope = (candidate) => {
    if (candidate?.type && ids[candidate.type] && safeDocumentId(candidate.id)) ids[candidate.type].add(candidate.id);
  };
  if (scope) addScope(scope);
  for (const grant of grants) {
    addScope(grant?.scope);
    (grant?.restrictions?.serviceTypeIds || []).forEach((id) => { if (safeDocumentId(id)) ids.serviceType.add(id); });
  }
  let [teams, categories, positions, serviceTypes] = await Promise.all([
    readDocumentMap({ transaction, firestore, collectionName: "teams", ids: ids.team }),
    readDocumentMap({ transaction, firestore, collectionName: "teamCategories", ids: ids.category }),
    readDocumentMap({ transaction, firestore, collectionName: "teamPositions", ids: ids.position }),
    readDocumentMap({ transaction, firestore, collectionName: SERVICE_TYPE_COLLECTION, ids: ids.serviceType }),
  ]);
  const ownerTeams = new Set([
    ...Object.values(categories).map((row) => row.teamId),
    ...Object.values(positions).map((row) => row.teamId),
  ].filter((id) => typeof id === "string" && id));
  const ownerCategories = new Set(Object.values(positions)
    .map((row) => row.categoryId)
    .filter((id) => typeof id === "string" && id));
  const extraTeamIds = new Set([...ownerTeams].filter((id) => !teams[id]));
  const extraCategoryIds = new Set([...ownerCategories].filter((id) => !categories[id]));
  const [extraTeams, extraCategories] = await Promise.all([
    readDocumentMap({ transaction, firestore, collectionName: "teams", ids: extraTeamIds }),
    readDocumentMap({ transaction, firestore, collectionName: "teamCategories", ids: extraCategoryIds }),
  ]);
  teams = { ...teams, ...extraTeams };
  categories = { ...categories, ...extraCategories };
  return {
    complete: true,
    directory: {
      churches: { [churchId]: church }, teams, categories, positions, serviceTypes,
    },
    church,
  };
};

const currentChurchAdmin = ({ membership, churchId, directory, now }) => {
  if (!membership || membership.status !== "active" || membership.churchId !== churchId) return false;
  const state = resolveMembershipAuthorizationState(membership);
  if (!state.valid) return false;
  if (state.source !== "grant-authoritative") return membership.role === "admin";
  if (!Array.isArray(membership.authorizationGrants)) return false;
  return membership.authorizationGrants.some((grant) => grant.capability === "church.admin" &&
    grant.scope?.type === "church" && grant.scope.id === churchId &&
    validateAuthorizationGrant(grant, churchId, directory, now).valid &&
    validateAuthorizationGrantScopeOwnership(grant, churchId, directory).valid);
};

const hasChurchAdminGrant = ({ grants, churchId, directory, now }) =>
  grants.some((grant) => grant.status === "active" && grant.capability === "church.admin" &&
    grant.scope?.type === "church" && grant.scope.id === churchId &&
    validateAuthorizationGrant(grant, churchId, directory, now).valid &&
    validateAuthorizationGrantScopeOwnership(grant, churchId, directory).valid);

const sameGrantContent = (left, right) => {
  const comparable = (value) => JSON.stringify({
    id: value.id,
    capability: value.capability,
    scope: value.scope,
    scopeBinding: value.scopeBinding || null,
    restrictions: value.restrictions || {},
    expiresAt: value.expiresAt || null,
    status: value.status,
  });
  return comparable(left) === comparable(right);
};

const preparedGrantSetIsValid = ({ grants, churchId, directory, now }) => {
  if (!Array.isArray(grants)) return false;
  const ids = new Set();
  return !grants.some((grant) => {
    if (!grant || typeof grant.id !== "string" || ids.has(grant.id)) return true;
    ids.add(grant.id);
    const checked = validateAuthorizationGrant(grant, churchId, directory, now, { allowRevoked: true });
    const scope = grant.status === "revoked"
      ? { valid: true }
      : validateAuthorizationGrantScopeOwnership(grant, churchId, directory);
    return (!checked.valid && !checked.revoked) || !scope.valid;
  });
};

const assertAdminCount = async ({ transaction, firestore, churchId, directory, now, targetMembershipId, nextTargetGrants, nextTargetState, targetRole }) => {
  const members = await transaction.get(firestore.collection("memberships")
    .where("churchId", "==", churchId)
    .where("status", "==", "active"));
  let administrators = 0;
  for (const document of members.docs) {
    const row = { id: document.id, ...document.data() };
    const grants = document.id === targetMembershipId ? nextTargetGrants : row.authorizationGrants || [];
    const state = document.id === targetMembershipId ? nextTargetState : resolveMembershipAuthorizationState(row);
    const role = document.id === targetMembershipId ? targetRole : row.role;
    if (state.valid && state.source === "grant-authoritative") {
      if (Array.isArray(grants) && hasChurchAdminGrant({ grants, churchId, directory, now })) administrators += 1;
    } else if (state.valid && role === "admin") administrators += 1;
  }
  return { count: administrators, querySize: members.size };
};

const makeAudit = ({ action, churchId, targetMembershipId, actorUid, grant, revision, now }) => {
  const eventId = `authz_grant_${sha256(`${action}\0${churchId}\0${targetMembershipId}\0${grant.id}\0${revision}`).slice(0, 40)}`;
  return {
    eventId,
    type: `authorization_grant_${action === "create" ? "created" : action === "modify" ? "modified" : "revoked"}`,
    churchId,
    userId: actorUid,
    targetMembershipRef: sha256(`${churchId}\0${targetMembershipId}`).slice(0, 20),
    grantId: grant.id,
    capability: grant.capability,
    scopeType: grant.scope.type,
    scopeId: grant.scope.type === "self" ? null : grant.scope.id,
    permissionsRevision: revision,
    createdAt: now,
  };
};

const validTimestamp = (value) => typeof value === "string" && Number.isFinite(Date.parse(value));
const validEvidenceId = (value) => safeDocumentId(value) && value.length <= 200;

const normalizeServerVerificationEvidence = ({
  evidence,
  actorUid,
  preparedGrantFingerprint,
  permissionRevision,
  grantSchemaVersion,
  migrationVersion,
} = {}) => {
  if (!isRecord(evidence) ||
      !validEvidenceId(evidence.verificationRunId) || !validEvidenceId(evidence.verifierId) ||
      !validEvidenceId(evidence.verifiedBy) || !validTimestamp(evidence.verifiedAt) ||
      evidence.preparedGrantFingerprint !== preparedGrantFingerprint ||
      evidence.permissionRevision !== permissionRevision ||
      evidence.authorizationSchemaVersion !== AUTHORIZATION_GRANT_SCHEMA_VERSION ||
      evidence.grantSchemaVersion !== grantSchemaVersion ||
      evidence.migrationVersion !== migrationVersion || migrationVersion !== AUTHORIZATION_GRANT_MIGRATION_VERSION ||
      evidence.authorizationPolicyVersion !== AUTHORIZATION_POLICY_VERSION ||
      !Array.isArray(evidence.endpointFamilyCoverage) ||
      REQUIRED_CUTOVER_FAMILIES.some((family) => !evidence.endpointFamilyCoverage.includes(family)) ||
      new Set(evidence.endpointFamilyCoverage).size !== evidence.endpointFamilyCoverage.length ||
      !Number.isSafeInteger(evidence.legacyDecisions) || evidence.legacyDecisions < 0 ||
      !Number.isSafeInteger(evidence.grantDecisions) || evidence.grantDecisions < 0 ||
      evidence.legacyDecisions !== evidence.grantDecisions ||
      !Number.isSafeInteger(evidence.mismatches) || evidence.mismatches < 0 ||
      !isRecord(evidence.classificationCounts) ||
      Object.keys(evidence.classificationCounts).some((key) => !REQUIRED_SHADOW_CLASSIFICATIONS.includes(key)) ||
      REQUIRED_SHADOW_CLASSIFICATIONS.some((key) => !Number.isSafeInteger(evidence.classificationCounts[key] || 0) ||
        (evidence.classificationCounts[key] || 0) < 0) ||
      evidence.classificationCounts.indeterminate !== 0 ||
      REQUIRED_SHADOW_CLASSIFICATIONS.reduce((sum, key) => sum + (evidence.classificationCounts[key] || 0), 0) !== evidence.legacyDecisions ||
      evidence.mismatches !== [...MISMATCH_CLASSIFICATIONS].reduce((sum, key) => sum + (evidence.classificationCounts[key] || 0), 0) ||
      !isRecord(evidence.mismatchReview) || evidence.mismatchReview.reviewed !== true ||
      evidence.mismatchReview.reviewedBy !== actorUid || !validTimestamp(evidence.mismatchReview.reviewedAt) ||
      !Array.isArray(evidence.mismatchReview.results) || evidence.mismatchReview.results.length !== evidence.mismatches ||
      !Array.isArray(evidence.approvalReferences)) {
    throw conflict("Cutover verification evidence is incomplete or stale.");
  }

  const seenResults = new Set();
  const reviewedResults = evidence.mismatchReview.results.map((result) => {
    if (!isRecord(result) || !validEvidenceId(result.resultId) || seenResults.has(result.resultId) ||
        !MISMATCH_CLASSIFICATIONS.has(result.classification) || result.approved !== true ||
        !validEvidenceId(result.approvalReference) || !evidence.approvalReferences.includes(result.approvalReference)) {
      throw conflict("Cutover mismatch review is incomplete or unapproved.");
    }
    seenResults.add(result.resultId);
    return {
      resultId: result.resultId,
      classification: result.classification,
      approvalReference: result.approvalReference,
    };
  });
  if ([...MISMATCH_CLASSIFICATIONS].some((classification) =>
    reviewedResults.filter((result) => result.classification === classification).length !==
    (evidence.classificationCounts[classification] || 0)) ||
      evidence.approvalReferences.some((reference) => !validEvidenceId(reference)) ||
      new Set(evidence.approvalReferences).size !== evidence.approvalReferences.length ||
      (evidence.mismatches === 0 && reviewedResults.length !== 0)) {
    throw conflict("Cutover mismatch review does not match the recorded results.");
  }

  return {
    verificationRunId: evidence.verificationRunId,
    verifierId: evidence.verifierId,
    verifiedBy: evidence.verifiedBy,
    verifiedAt: new Date(evidence.verifiedAt).toISOString(),
    authorizationSchemaVersion: evidence.authorizationSchemaVersion,
    grantSchemaVersion: evidence.grantSchemaVersion,
    migrationVersion: evidence.migrationVersion,
    authorizationPolicyVersion: evidence.authorizationPolicyVersion,
    preparedGrantFingerprint,
    permissionRevision,
    endpointFamilyCoverage: [...evidence.endpointFamilyCoverage],
    legacyDecisions: evidence.legacyDecisions,
    grantDecisions: evidence.grantDecisions,
    mismatches: evidence.mismatches,
    classificationCounts: Object.fromEntries(REQUIRED_SHADOW_CLASSIFICATIONS.map((key) => [
      key, evidence.classificationCounts[key] || 0,
    ])),
    mismatchReview: {
      reviewed: true,
      reviewedBy: evidence.mismatchReview.reviewedBy,
      reviewedAt: new Date(evidence.mismatchReview.reviewedAt).toISOString(),
      results: reviewedResults,
    },
    approvalReferences: [...evidence.approvalReferences],
  };
};

export const createMembershipGrantLifecycle = ({
  firestore,
  restrictiveAuthorizationFences,
  dispatchOutboxBestEffort = async () => {},
  verificationProvider,
  clock = () => Date.now(),
  environment = process.env,
} = {}) => {
  if (!firestore) throw new TypeError("Firestore is required.");

  const mutateGrant = async ({
    action,
    churchId,
    membershipId,
    actorMembershipId,
    actorUid,
    grantId,
    expectedGrantRevision,
    capability,
    scope,
    restrictions,
    expiresAt,
  } = {}) => {
    if (!new Set(["create", "modify", "revoke"]).has(action) || !churchId || !membershipId ||
        !actorMembershipId || !actorUid || !grantId) throw new TypeError("Grant mutation identity is incomplete.");
    if (action !== "create" && (!Number.isSafeInteger(expectedGrantRevision) || expectedGrantRevision < 1)) {
      throw Object.assign(new Error("The expected grant revision is required."), {
        statusCode: 400,
        code: "EXPECTED_GRANT_REVISION_REQUIRED",
      });
    }
    if (environment.NODE_ENV === "production") {
      throw Object.assign(new Error("Membership grant mutation is not available in production during AUTH-004."), {
        statusCode: 503,
        code: "AUTHORIZATION_PRODUCTION_CUTOVER_DISABLED",
      });
    }
    const targetRef = firestore.collection("memberships").doc(membershipId);
    const actorRef = firestore.collection("memberships").doc(actorMembershipId);
    const verificationRef = firestore.collection(AUTHORIZATION_VERIFICATION_COLLECTION)
      .doc(authorizationVerificationRecordId(churchId, membershipId));
    const restrictive = action === "revoke" || action === "modify";
    const fenceOperation = restrictive
      ? await restrictiveAuthorizationFences?.begin({ kind: "membership", churchId, subjectId: membershipId })
      : null;
    if (restrictive && !fenceOperation) throw unavailable();
    try {
      const result = await firestore.runTransaction(async (transaction) => {
        const [targetSnapshot, actorSnapshot] = await Promise.all([
          transaction.get(targetRef),
          transaction.get(actorRef),
        ]);
        if (!targetSnapshot.exists || !actorSnapshot.exists) throw conflict("Membership not found.");
        const target = { id: targetSnapshot.id, ...targetSnapshot.data() };
        const actor = { id: actorSnapshot.id, ...actorSnapshot.data() };
        const [targetOwnershipResult, actorOwnershipResult] = await Promise.all([
          ownershipFor({ transaction, firestore, churchId, grants: target.authorizationGrants || [], scope }),
          ownershipFor({ transaction, firestore, churchId, grants: actor.authorizationGrants || [] }),
        ]);
        if (!targetOwnershipResult.complete || !actorOwnershipResult.complete) throw unavailable();
        const targetState = resolveMembershipAuthorizationState(target);
        if (!targetState.valid || targetState.source !== "grant-authoritative" || target.status !== "active" || target.churchId !== churchId) {
          throw conflict("The target membership is not using grant authority.");
        }
        if (actor.userId !== actorUid || !currentChurchAdmin({ membership: actor, churchId, directory: actorOwnershipResult.directory, now: clock() })) {
          throw Object.assign(new Error("A current church administrator is required."), { statusCode: 403, code: "ADMIN_REQUIRED" });
        }
        if (!Array.isArray(target.authorizationGrants)) throw unavailable();
        const currentAdminGrant = hasChurchAdminGrant({ grants: target.authorizationGrants, churchId, directory: targetOwnershipResult.directory, now: clock() });
        if ((target.role === "admin") !== currentAdminGrant) throw conflict("Administrator role and reserved administrator grant do not match.");
        const existingIndex = target.authorizationGrants.findIndex((grant) => grant.id === grantId);
        const existing = existingIndex >= 0 ? target.authorizationGrants[existingIndex] : null;
        let changedGrant;
        if (action === "create") {
          if (existing) {
            const idempotentInput = {
              id: grantId, capability, scope, restrictions, expiresAt, status: "active",
            };
            if (existing.status === "active" && sameGrantContent(existing, idempotentInput)) {
              return { status: "already-applied", permissionsRevision: membershipPermissionRevision(target) };
            }
            throw conflict("That grant ID is already in use.");
          }
          if (!isRecord(scope) || scope.type === "self") throw conflict("Self-service authority is resolved from current identity and cannot be assigned as a management grant.");
          if (capability === "church.admin" && expiresAt !== undefined) {
            throw conflict("The reserved church administrator grant cannot expire.");
          }
          const now = new Date(clock()).toISOString();
          changedGrant = {
            id: grantId,
            capability,
            scope,
            status: "active",
            ...(restrictions ? { restrictions } : {}),
            ...(expiresAt !== undefined ? { expiresAt } : {}),
            grantRevision: 1,
            provenance: { type: "administrator", actorId: actorUid },
            createdAt: now,
            updatedAt: now,
            createdBy: actorUid,
            updatedBy: actorUid,
          };
          const validation = validateAuthorizationGrant(changedGrant, churchId, targetOwnershipResult.directory, clock());
          const scopeValidation = validateAuthorizationGrantScopeOwnership(changedGrant, churchId, targetOwnershipResult.directory);
          if (!validation.valid || !scopeValidation.valid) {
            throw conflict(`Invalid grant: ${(validation.valid ? scopeValidation : validation).reasonCode}.`);
          }
        } else {
          if (!existing) throw conflict("Grant not found.");
          if (existing.provenance?.type === "leadership-preset") {
            throw conflict("Leadership preset grants must be changed as one leadership assignment.");
          }
          const currentGrantRevision = Number.isSafeInteger(existing.grantRevision) ? existing.grantRevision : 1;
          const validation = validateAuthorizationGrant(existing, churchId, targetOwnershipResult.directory, clock(), { allowRevoked: true });
          if (!validation.valid && !validation.revoked && action !== "revoke") throw unavailable();
          if (action === "revoke" && existing.status === "revoked") {
            if (currentGrantRevision === expectedGrantRevision + 1) {
              return { status: "already-revoked", permissionsRevision: membershipPermissionRevision(target) };
            }
            throw conflict();
          }
          if (action === "modify" && existing.status !== "active") throw conflict("A revoked grant cannot be restored.");
          if (currentGrantRevision !== expectedGrantRevision) throw conflict();
          if (action === "modify" && existing.capability === "church.admin" && expiresAt) {
            throw conflict("The reserved church administrator grant cannot expire.");
          }
          if (action === "revoke") {
            const now = new Date(clock()).toISOString();
            changedGrant = {
              ...existing,
              status: "revoked",
              grantRevision: (Number.isSafeInteger(existing.grantRevision) ? existing.grantRevision : 1) + 1,
              revokedAt: now,
              revokedBy: actorUid,
              updatedAt: now,
              updatedBy: actorUid,
            };
          } else {
            if (capability !== undefined && capability !== existing.capability) throw conflict("Capability changes require revoking the old grant and creating a new grant.");
            if (scope !== undefined && JSON.stringify(scope) !== JSON.stringify(existing.scope)) throw conflict("Scope changes require revoking the old grant and creating a new grant.");
            const now = new Date(clock()).toISOString();
            changedGrant = {
              ...existing,
              grantRevision: (Number.isSafeInteger(existing.grantRevision) ? existing.grantRevision : 1) + 1,
              updatedAt: now,
              updatedBy: actorUid,
            };
            if (restrictions !== undefined) {
              if (restrictions) changedGrant.restrictions = restrictions;
              else delete changedGrant.restrictions;
            }
            if (expiresAt !== undefined) {
              if (expiresAt) changedGrant.expiresAt = expiresAt;
              else delete changedGrant.expiresAt;
            }
            if (sameGrantContent(existing, changedGrant)) {
              return { status: "already-applied", permissionsRevision: membershipPermissionRevision(target) };
            }
            const validationAfter = validateAuthorizationGrant(changedGrant, churchId, targetOwnershipResult.directory, clock());
            const scopeValidation = validateAuthorizationGrantScopeOwnership(changedGrant, churchId, targetOwnershipResult.directory);
            if (!validationAfter.valid || !scopeValidation.valid) {
              throw conflict(`Invalid grant: ${(validationAfter.valid ? scopeValidation : validationAfter).reasonCode}.`);
            }
          }
        }

        const now = new Date(clock()).toISOString();
        const grants = [...target.authorizationGrants];
        if (action === "create") grants.push(changedGrant);
        else grants[existingIndex] = changedGrant;
        const nextAuthorizationState = {
          ...target.authorizationState,
          source: "grant-authoritative",
        };
        let role = target.role;
        const wasAdmin = hasChurchAdminGrant({ grants: target.authorizationGrants, churchId, directory: targetOwnershipResult.directory, now: clock() });
        const isAdmin = hasChurchAdminGrant({ grants, churchId, directory: targetOwnershipResult.directory, now: clock() });
        if (wasAdmin !== isAdmin) role = isAdmin ? "admin" : "member";
        const revision = nextMembershipPermissionRevision(target);
        nextAuthorizationState.version = MEMBERSHIP_AUTHORIZATION_STATE_VERSION;
        nextAuthorizationState.grantSchemaVersion = nextAuthorizationState.grantSchemaVersion || 1;
        nextAuthorizationState.migrationVersion = nextAuthorizationState.migrationVersion || 1;
        nextAuthorizationState.updatedAt = now;
        nextAuthorizationState.updatedBy = actorUid;
        const updatedTarget = {
          ...target,
          role,
          authorizationGrants: grants,
          authorizationState: nextAuthorizationState,
          permissionsRevision: revision,
          authorizationUpdatedAt: now,
        };
        const adminCount = wasAdmin !== isAdmin
          ? await assertAdminCount({
              transaction,
              firestore,
              churchId,
              directory: targetOwnershipResult.directory,
              now: clock(),
              targetMembershipId: membershipId,
              nextTargetGrants: grants,
              nextTargetState: nextAuthorizationState,
              targetRole: role,
            })
          : null;
        if (adminCount && adminCount.count < 1) throw conflict("The last active church administrator cannot be removed.");
        const event = buildAuthorizationOutboxEvent({
          kind: "membership",
          churchId,
          subjectId: target.membershipId || targetSnapshot.id,
          revision,
          record: buildMembershipAuthorizationRecord({
            membership: updatedTarget,
            membershipId: target.membershipId || targetSnapshot.id,
            churchId,
            updatedAt: now,
          }),
          createdAt: now,
        });
        const audit = makeAudit({ action, churchId, targetMembershipId: targetSnapshot.id, actorUid, grant: changedGrant, revision, now });
        const auditRef = firestore.collection("securityEvents").doc(audit.eventId);
        const outboxRef = firestore.collection("authorizationOutbox").doc(event.eventId);
        const [auditSnapshot, outboxSnapshot, verificationSnapshot] = await Promise.all([
          transaction.get(auditRef),
          transaction.get(outboxRef),
          transaction.get(verificationRef),
        ]);
        if (auditSnapshot.exists || outboxSnapshot.exists) throw conflict("Grant mutation receipt already exists without matching membership state.");
        const churchRef = firestore.collection("churches").doc(churchId);
        if (fenceOperation) {
          const fenceRef = await restrictiveAuthorizationFences.getForTransaction(transaction, firestore, fenceOperation);
          transaction.set(outboxRef, restrictiveAuthorizationFences.commitInTransaction(transaction, fenceOperation, fenceRef, event));
        } else transaction.create(outboxRef, event);
        const { id: _targetId, ...persistedTarget } = updatedTarget;
        transaction.update(targetRef, persistedTarget);
        if (verificationSnapshot.exists && verificationSnapshot.get("status") === "ready") {
          transaction.update(verificationRef, {
            status: "stale",
            staleAt: now,
            staleReason: "membership-grant-changed",
          });
        }
        transaction.create(auditRef, audit);
        if (adminCount) transaction.update(churchRef, {
          adminCount: adminCount.count,
          status: adminCount.count > 0 ? "active" : "needs-admin",
        });
        return { status: "committed", permissionsRevision: revision, eventId: event.eventId, auditEventId: audit.eventId };
      });
      if (result.status === "committed") {
        try { await dispatchOutboxBestEffort(result.eventId); } catch { /* A committed mutation stays committed if delivery fails. */ }
      } else if (fenceOperation) {
        await restrictiveAuthorizationFences.recoverOperation(fenceOperation, { force: true }).catch(() => {});
      }
      return result;
    } catch (error) {
      if (fenceOperation) await restrictiveAuthorizationFences.recoverOperation(fenceOperation, { force: true }).catch(() => {});
      throw error;
    }
  };

  const prepareMembershipVerification = async ({
    churchId,
    membershipId,
    actorMembershipId,
    actorUid,
    expectedPermissionRevision,
  } = {}) => {
    if (environment.NODE_ENV === "production") {
      throw Object.assign(new Error("Membership grant cutover is disabled in production during AUTH-004."), {
        statusCode: 503,
        code: "AUTHORIZATION_PRODUCTION_CUTOVER_DISABLED",
      });
    }
    if (!churchId || !membershipId || !actorMembershipId || !actorUid ||
        !Number.isSafeInteger(expectedPermissionRevision) || expectedPermissionRevision < 1) {
      throw Object.assign(new Error("Membership verification identity and expected permission revision are required."), {
        statusCode: 400,
        code: "EXPECTED_PERMISSION_REVISION_REQUIRED",
      });
    }
    if (typeof verificationProvider?.verifyPreparedMembership !== "function") throw unavailable();

    const targetRef = firestore.collection("memberships").doc(membershipId);
    const actorRef = firestore.collection("memberships").doc(actorMembershipId);
    const verificationRecordId = authorizationVerificationRecordId(churchId, membershipId);
    const verificationRef = firestore.collection(AUTHORIZATION_VERIFICATION_COLLECTION).doc(verificationRecordId);
    const preflight = await firestore.runTransaction(async (transaction) => {
      const [targetSnapshot, actorSnapshot, existingEvidence] = await Promise.all([
        transaction.get(targetRef), transaction.get(actorRef), transaction.get(verificationRef),
      ]);
      if (!targetSnapshot.exists || !actorSnapshot.exists) throw conflict("Membership not found.");
      const target = { id: targetSnapshot.id, ...targetSnapshot.data() };
      const actor = { id: actorSnapshot.id, ...actorSnapshot.data() };
      const [targetOwnership, actorOwnership] = await Promise.all([
        ownershipFor({ transaction, firestore, churchId, grants: target.authorizationGrants || [] }),
        ownershipFor({ transaction, firestore, churchId, grants: actor.authorizationGrants || [] }),
      ]);
      if (!targetOwnership.complete || !actorOwnership.complete) throw unavailable();
      if (actor.userId !== actorUid || !currentChurchAdmin({
        membership: actor, churchId, directory: actorOwnership.directory, now: clock(),
      })) throw Object.assign(new Error("A current church administrator is required."), { statusCode: 403, code: "ADMIN_REQUIRED" });
      const state = resolveMembershipAuthorizationState(target);
      const permissionRevision = membershipPermissionRevision(target);
      if (!state.valid || state.source !== "shadow-prepared" || target.status !== "active" ||
          target.churchId !== churchId || state.state.preparedPermissionRevision !== permissionRevision ||
          state.state.preparedSourceFingerprint !== membershipPermissionSourceFingerprint(target) ||
          permissionRevision !== expectedPermissionRevision || !preparedGrantSetIsValid({
            grants: target.authorizationGrants,
            churchId,
            directory: targetOwnership.directory,
            now: clock(),
          })) throw conflict("Prepared grants changed or failed current ownership validation.");
      const preparedGrantFingerprint = authorizationGrantFingerprint(target.authorizationGrants);
      const currentEvidence = existingEvidence.exists ? existingEvidence.data() : null;
      if (currentEvidence?.status === "ready" &&
          currentEvidence.permissionRevision === permissionRevision &&
          currentEvidence.preparedGrantFingerprint === preparedGrantFingerprint &&
          currentEvidence.authorizationPolicyVersion === AUTHORIZATION_POLICY_VERSION) {
        return { status: "already-verified", verificationRecordId, permissionRevision, preparedGrantFingerprint };
      }
      return {
        status: "collect-evidence",
        verificationRecordId,
        permissionRevision,
        preparedGrantFingerprint,
        grantSchemaVersion: state.state.grantSchemaVersion,
        migrationVersion: state.state.migrationVersion,
      };
    });
    if (preflight.status === "already-verified") return preflight;

    const providedEvidence = await verificationProvider.verifyPreparedMembership({
      churchId,
      membershipId,
      actorUid,
      preparedGrantFingerprint: preflight.preparedGrantFingerprint,
      permissionRevision: preflight.permissionRevision,
      authorizationSchemaVersion: AUTHORIZATION_GRANT_SCHEMA_VERSION,
      grantSchemaVersion: preflight.grantSchemaVersion,
      migrationVersion: preflight.migrationVersion,
      authorizationPolicyVersion: AUTHORIZATION_POLICY_VERSION,
      requiredEndpointFamilies: REQUIRED_CUTOVER_FAMILIES,
    });
    const evidence = normalizeServerVerificationEvidence({
      evidence: providedEvidence,
      actorUid,
      preparedGrantFingerprint: preflight.preparedGrantFingerprint,
      permissionRevision: preflight.permissionRevision,
      grantSchemaVersion: preflight.grantSchemaVersion,
      migrationVersion: preflight.migrationVersion,
    });
    const now = new Date(clock()).toISOString();
    const auditId = `authz_verification_${sha256(`${churchId}\0${membershipId}\0${evidence.verificationRunId}`).slice(0, 40)}`;
    const audit = {
      eventId: auditId,
      type: "authorization_cutover_verification_prepared",
      churchId,
      userId: actorUid,
      targetMembershipRef: sha256(`${churchId}\0${membershipId}`).slice(0, 20),
      verificationRecordId,
      verificationRunId: evidence.verificationRunId,
      permissionsRevision: preflight.permissionRevision,
      preparedGrantFingerprint: preflight.preparedGrantFingerprint,
      authorizationSchemaVersion: evidence.authorizationSchemaVersion,
      authorizationPolicyVersion: evidence.authorizationPolicyVersion,
      endpointFamilyCoverage: evidence.endpointFamilyCoverage,
      mismatchCount: evidence.mismatches,
      approvalReferences: evidence.approvalReferences,
      createdAt: now,
    };
    const auditRef = firestore.collection("securityEvents").doc(auditId);
    return firestore.runTransaction(async (transaction) => {
      const [targetSnapshot, actorSnapshot, existingEvidence, auditSnapshot] = await Promise.all([
        transaction.get(targetRef), transaction.get(actorRef),
        transaction.get(verificationRef), transaction.get(auditRef),
      ]);
      if (!targetSnapshot.exists || !actorSnapshot.exists) throw conflict("Membership not found.");
      const target = { id: targetSnapshot.id, ...targetSnapshot.data() };
      const actor = { id: actorSnapshot.id, ...actorSnapshot.data() };
      const [targetOwnership, actorOwnership] = await Promise.all([
        ownershipFor({ transaction, firestore, churchId, grants: target.authorizationGrants || [] }),
        ownershipFor({ transaction, firestore, churchId, grants: actor.authorizationGrants || [] }),
      ]);
      if (!targetOwnership.complete || !actorOwnership.complete) throw unavailable();
      if (actor.userId !== actorUid || !currentChurchAdmin({
        membership: actor, churchId, directory: actorOwnership.directory, now: clock(),
      })) throw Object.assign(new Error("A current church administrator is required."), { statusCode: 403, code: "ADMIN_REQUIRED" });
      const state = resolveMembershipAuthorizationState(target);
      const permissionRevision = membershipPermissionRevision(target);
      const grantFingerprint = authorizationGrantFingerprint(target.authorizationGrants);
      if (!state.valid || state.source !== "shadow-prepared" || target.status !== "active" ||
          target.churchId !== churchId || state.state.preparedPermissionRevision !== permissionRevision ||
          state.state.preparedSourceFingerprint !== membershipPermissionSourceFingerprint(target) ||
          permissionRevision !== preflight.permissionRevision || grantFingerprint !== preflight.preparedGrantFingerprint ||
          !preparedGrantSetIsValid({ grants: target.authorizationGrants, churchId, directory: targetOwnership.directory, now: clock() })) {
        throw conflict("Prepared grants changed while verification evidence was being collected.");
      }
      const currentEvidence = existingEvidence.exists ? existingEvidence.data() : null;
      if (currentEvidence?.status === "ready" && currentEvidence.permissionRevision === permissionRevision &&
          currentEvidence.preparedGrantFingerprint === grantFingerprint &&
          currentEvidence.authorizationPolicyVersion === AUTHORIZATION_POLICY_VERSION) {
        return { status: "already-verified", verificationRecordId, permissionRevision, preparedGrantFingerprint: grantFingerprint };
      }
      if (auditSnapshot.exists) throw conflict("Verification audit receipt already exists without matching evidence.");
      const record = {
        verificationRecordId,
        recordSchemaVersion: 1,
        status: "ready",
        churchId,
        membershipId,
        preparedGrantFingerprint: grantFingerprint,
        permissionRevision,
        grantSchemaVersion: state.state.grantSchemaVersion,
        migrationVersion: state.state.migrationVersion,
        authorizationSchemaVersion: evidence.authorizationSchemaVersion,
        authorizationPolicyVersion: evidence.authorizationPolicyVersion,
        endpointFamilyCoverage: evidence.endpointFamilyCoverage,
        legacyDecisions: evidence.legacyDecisions,
        grantDecisions: evidence.grantDecisions,
        mismatches: evidence.mismatches,
        classificationCounts: evidence.classificationCounts,
        mismatchReview: evidence.mismatchReview,
        approvalReferences: evidence.approvalReferences,
        verificationRunId: evidence.verificationRunId,
        verifierId: evidence.verifierId,
        verifiedBy: evidence.verifiedBy,
        verifiedAt: evidence.verifiedAt,
        reviewedBy: evidence.mismatchReview.reviewedBy,
        reviewedAt: evidence.mismatchReview.reviewedAt,
        createdBy: actorUid,
        createdAt: now,
      };
      transaction.set(verificationRef, record);
      transaction.create(auditRef, audit);
      return {
        status: "verified",
        verificationRecordId,
        permissionRevision,
        preparedGrantFingerprint: grantFingerprint,
      };
    });
  };

  const rollbackPreparedMembership = async ({ churchId, membershipId, actorMembershipId, actorUid } = {}) => {
    if (environment.NODE_ENV === "production") {
      throw Object.assign(new Error("Membership grant rollback is not available in production during AUTH-004."), {
        statusCode: 503,
        code: "AUTHORIZATION_PRODUCTION_CUTOVER_DISABLED",
      });
    }
    if (!churchId || !membershipId || !actorMembershipId || !actorUid) {
      throw new TypeError("Prepared membership rollback identity is incomplete.");
    }
    const targetRef = firestore.collection("memberships").doc(membershipId);
    const actorRef = firestore.collection("memberships").doc(actorMembershipId);
    const verificationRef = firestore.collection(AUTHORIZATION_VERIFICATION_COLLECTION)
      .doc(authorizationVerificationRecordId(churchId, membershipId));
    const result = await firestore.runTransaction(async (transaction) => {
      const [targetSnapshot, actorSnapshot, verificationSnapshot] = await Promise.all([
        transaction.get(targetRef), transaction.get(actorRef), transaction.get(verificationRef),
      ]);
      if (!targetSnapshot.exists || !actorSnapshot.exists) throw conflict("Membership not found.");
      const target = { id: targetSnapshot.id, ...targetSnapshot.data() };
      const actor = { id: actorSnapshot.id, ...actorSnapshot.data() };
      if (target.status !== "active" || target.churchId !== churchId || target.membershipId && target.membershipId !== targetSnapshot.id) {
        throw conflict("Target membership is no longer active in this church.");
      }
      const targetState = resolveMembershipAuthorizationState(target);
      if (!targetState.valid) throw conflict("Target membership authorization state is invalid.");
      if (targetState.source === "legacy-authoritative") {
        return { status: "already-legacy-authoritative", permissionsRevision: membershipPermissionRevision(target) };
      }
      if (targetState.source !== "shadow-prepared") {
        throw conflict("Grant-authoritative membership cannot roll back to legacy permissions.");
      }
      const actorOwnership = await ownershipFor({ transaction, firestore, churchId, grants: actor.authorizationGrants || [] });
      if (!actorOwnership.complete) throw unavailable();
      if (actor.userId !== actorUid || !currentChurchAdmin({
        membership: actor, churchId, directory: actorOwnership.directory, now: clock(),
      })) {
        throw Object.assign(new Error("A current church administrator is required."), {
          statusCode: 403,
          code: "ADMIN_REQUIRED",
        });
      }
      const now = new Date(clock()).toISOString();
      const revision = nextMembershipPermissionRevision(target);
      const next = {
        ...target,
        authorizationState: {
          version: MEMBERSHIP_AUTHORIZATION_STATE_VERSION,
          source: "legacy-authoritative",
          updatedAt: now,
          updatedBy: actorUid,
        },
        permissionsRevision: revision,
        authorizationUpdatedAt: now,
      };
      const event = buildAuthorizationOutboxEvent({
        kind: "membership",
        churchId,
        subjectId: target.membershipId || targetSnapshot.id,
        revision,
        record: buildMembershipAuthorizationRecord({
          membership: next,
          membershipId: target.membershipId || targetSnapshot.id,
          churchId,
          updatedAt: now,
        }),
        createdAt: now,
      });
      const auditId = `authz_grant_rollback_${sha256(`${churchId}\0${membershipId}\0${revision}`).slice(0, 40)}`;
      const audit = {
        eventId: auditId,
        type: "authorization_grant_migration_rolled_back",
        churchId,
        userId: actorUid,
        targetMembershipRef: sha256(`${churchId}\0${membershipId}`).slice(0, 20),
        permissionsRevision: revision,
        grantsRetainedInert: Array.isArray(target.authorizationGrants) ? target.authorizationGrants.length : 0,
        createdAt: now,
      };
      const auditRef = firestore.collection("securityEvents").doc(auditId);
      const outboxRef = firestore.collection("authorizationOutbox").doc(event.eventId);
      const [auditSnapshot, outboxSnapshot] = await Promise.all([
        transaction.get(auditRef), transaction.get(outboxRef),
      ]);
      if (auditSnapshot.exists || outboxSnapshot.exists) throw conflict("Rollback receipt already exists without matching membership state.");
      const { id: _targetId, ...persistedTarget } = next;
      transaction.update(targetRef, persistedTarget);
      if (verificationSnapshot.exists && verificationSnapshot.get("status") === "ready") {
        transaction.update(verificationRef, {
          status: "stale",
          staleAt: now,
          staleReason: "prepared-membership-rolled-back",
        });
      }
      transaction.create(outboxRef, event);
      transaction.create(auditRef, audit);
      return { status: "committed", permissionsRevision: revision, eventId: event.eventId, auditEventId: auditId };
    });
    if (result.status === "committed") {
      try { await dispatchOutboxBestEffort(result.eventId); } catch { /* A committed rollback stays committed if delivery fails. */ }
    }
    return result;
  };

  const activatePreparedMembership = async ({
    churchId,
    membershipId,
    actorMembershipId,
    actorUid,
    expectedPermissionRevision,
    verificationRecordId,
  } = {}) => {
    if (environment.NODE_ENV === "production") {
      throw Object.assign(new Error("Membership grant cutover is disabled in production during AUTH-004."), {
        statusCode: 503,
        code: "AUTHORIZATION_PRODUCTION_CUTOVER_DISABLED",
      });
    }
    const expectedRecordId = authorizationVerificationRecordId(churchId, membershipId);
    if (!churchId || !membershipId || !actorMembershipId || !actorUid ||
        !Number.isSafeInteger(expectedPermissionRevision) || expectedPermissionRevision < 1 ||
        verificationRecordId !== expectedRecordId) {
      throw Object.assign(new Error("A current server verification record and expected permission revision are required."), {
        statusCode: 400,
        code: "VERIFICATION_RECORD_REQUIRED",
      });
    }
    const fenceOperation = await restrictiveAuthorizationFences?.begin({ kind: "membership", churchId, subjectId: membershipId });
    if (!fenceOperation) throw unavailable();
    const targetRef = firestore.collection("memberships").doc(membershipId);
    const actorRef = firestore.collection("memberships").doc(actorMembershipId);
    const verificationRef = firestore.collection(AUTHORIZATION_VERIFICATION_COLLECTION).doc(verificationRecordId);
    try {
      const result = await firestore.runTransaction(async (transaction) => {
        const [targetSnapshot, actorSnapshot, verificationSnapshot] = await Promise.all([
          transaction.get(targetRef), transaction.get(actorRef), transaction.get(verificationRef),
        ]);
        if (!targetSnapshot.exists || !actorSnapshot.exists) throw conflict("Membership not found.");
        const target = { id: targetSnapshot.id, ...targetSnapshot.data() };
        const actor = { id: actorSnapshot.id, ...actorSnapshot.data() };
        if (target.status !== "active" || target.churchId !== churchId) throw conflict("Target membership is no longer active.");
        const ownership = await ownershipFor({ transaction, firestore, churchId, grants: target.authorizationGrants || [] });
        const actorOwnership = await ownershipFor({ transaction, firestore, churchId, grants: actor.authorizationGrants || [] });
        if (!ownership.complete || !actorOwnership.complete) throw unavailable();
        if (actor.userId !== actorUid || !currentChurchAdmin({ membership: actor, churchId, directory: actorOwnership.directory, now: clock() })) {
          throw Object.assign(new Error("A current church administrator is required."), { statusCode: 403, code: "ADMIN_REQUIRED" });
        }
        const state = resolveMembershipAuthorizationState(target);
        const verification = verificationSnapshot.exists ? verificationSnapshot.data() : null;
        const currentPermissionRevision = membershipPermissionRevision(target);
        const currentGrantFingerprint = authorizationGrantFingerprint(target.authorizationGrants);
        if (state.valid && state.source === "grant-authoritative" &&
            state.state.verification?.verificationRecordId === verificationRecordId &&
            currentPermissionRevision === expectedPermissionRevision + 1 &&
            verification?.status === "consumed") {
          return { status: "already-activated", permissionsRevision: currentPermissionRevision };
        }
        if (!state.valid || state.source !== "shadow-prepared" ||
            currentPermissionRevision !== expectedPermissionRevision ||
            state.state.preparedPermissionRevision !== currentPermissionRevision ||
            state.state.preparedSourceFingerprint !== membershipPermissionSourceFingerprint(target) ||
            !Array.isArray(target.authorizationGrants) || !verificationSnapshot.exists ||
            verification?.recordSchemaVersion !== 1 || verification.status !== "ready" ||
            verification.churchId !== churchId || verification.membershipId !== membershipId ||
            verification.permissionRevision !== currentPermissionRevision ||
            verification.preparedGrantFingerprint !== currentGrantFingerprint ||
            verification.grantSchemaVersion !== state.state.grantSchemaVersion ||
            verification.migrationVersion !== state.state.migrationVersion ||
            verification.authorizationSchemaVersion !== AUTHORIZATION_GRANT_SCHEMA_VERSION ||
            verification.authorizationPolicyVersion !== AUTHORIZATION_POLICY_VERSION ||
            REQUIRED_CUTOVER_FAMILIES.some((family) => !verification.endpointFamilyCoverage?.includes(family)) ||
            verification.classificationCounts?.indeterminate !== 0 ||
            verification.mismatches !== verification.mismatchReview?.results?.length ||
            verification.mismatchReview?.reviewed !== true ||
            !verification.reviewedBy || !validTimestamp(verification.reviewedAt) ||
            (verification.mismatches > 0 && !verification.approvalReferences?.length) ||
            !preparedGrantSetIsValid({ grants: target.authorizationGrants, churchId, directory: ownership.directory, now: clock() })) {
          throw conflict("Prepared grants or server verification evidence are stale or incomplete.");
        }
        const adminGrant = hasChurchAdminGrant({ grants: target.authorizationGrants, churchId, directory: ownership.directory, now: clock() });
        if ((target.role === "admin") !== adminGrant) throw conflict("Administrator role and reserved administrator grant do not match.");
        const now = new Date(clock()).toISOString();
        const revision = nextMembershipPermissionRevision(target);
        const stateNext = {
          version: MEMBERSHIP_AUTHORIZATION_STATE_VERSION,
          source: "grant-authoritative",
          grantSchemaVersion: state.state.grantSchemaVersion,
          migrationVersion: state.state.migrationVersion,
          updatedAt: now,
          updatedBy: actorUid,
          verification: {
            verifiedAt: new Date(verification.verifiedAt).toISOString(),
            verifiedBy: String(verification.verifiedBy),
            legacyDecisions: verification.legacyDecisions,
            grantDecisions: verification.grantDecisions,
            mismatches: verification.mismatches,
            classificationCounts: Object.fromEntries(REQUIRED_SHADOW_CLASSIFICATIONS.map((key) => [key, verification.classificationCounts[key] || 0])),
            ...(verification.approvalReferences?.[0] ? { approvalReference: verification.approvalReferences[0] } : {}),
            verificationRecordId,
            preparedGrantFingerprint: verification.preparedGrantFingerprint,
            preparedPermissionRevision: verification.permissionRevision,
            authorizationSchemaVersion: verification.authorizationSchemaVersion,
            authorizationPolicyVersion: verification.authorizationPolicyVersion,
            endpointFamilyCoverage: verification.endpointFamilyCoverage,
          },
          endpointFamilyCoverage: verification.endpointFamilyCoverage,
        };
        const next = {
          ...target,
          authorizationState: stateNext,
          permissionsRevision: revision,
          authorizationUpdatedAt: now,
        };
        const event = buildAuthorizationOutboxEvent({
          kind: "membership",
          churchId,
          subjectId: target.membershipId || targetSnapshot.id,
          revision,
          record: buildMembershipAuthorizationRecord({ membership: next, membershipId: target.membershipId || targetSnapshot.id, churchId, updatedAt: now }),
          createdAt: now,
        });
        const auditId = `authz_grant_cutover_${sha256(`${churchId}\0${membershipId}\0${revision}`).slice(0, 40)}`;
        const audit = {
          eventId: auditId,
          type: "authorization_grants_activated",
          churchId,
          userId: actorUid,
          targetMembershipRef: sha256(`${churchId}\0${membershipId}`).slice(0, 20),
          permissionsRevision: revision,
          grantCount: target.authorizationGrants.length,
          verificationRecordId,
          verification: stateNext.verification,
          createdAt: now,
        };
        const auditRef = firestore.collection("securityEvents").doc(auditId);
        const outboxRef = firestore.collection("authorizationOutbox").doc(event.eventId);
        const [auditSnapshot, outboxSnapshot] = await Promise.all([transaction.get(auditRef), transaction.get(outboxRef)]);
        if (auditSnapshot.exists || outboxSnapshot.exists) throw conflict("Cutover receipt already exists.");
        if (fenceOperation) {
          const fenceRef = await restrictiveAuthorizationFences.getForTransaction(transaction, firestore, fenceOperation);
          transaction.set(outboxRef, restrictiveAuthorizationFences.commitInTransaction(transaction, fenceOperation, fenceRef, event));
        } else transaction.create(outboxRef, event);
        const { id: _id, ...persisted } = next;
        transaction.update(targetRef, persisted);
        transaction.update(verificationRef, {
          status: "consumed",
          consumedBy: actorUid,
          consumedAt: now,
          activatedPermissionRevision: revision,
        });
        transaction.create(auditRef, audit);
        return { status: "committed", permissionsRevision: revision, eventId: event.eventId };
      });
      if (result.status === "committed") {
        try { await dispatchOutboxBestEffort(result.eventId); } catch { /* The authority transition already committed. */ }
      } else if (fenceOperation) {
        await restrictiveAuthorizationFences.recoverOperation(fenceOperation, { force: true }).catch(() => {});
      }
      return result;
    } catch (error) {
      if (fenceOperation) await restrictiveAuthorizationFences.recoverOperation(fenceOperation, { force: true }).catch(() => {});
      throw error;
    }
  };

  return Object.freeze({ mutateGrant, prepareMembershipVerification, rollbackPreparedMembership, activatePreparedMembership });
};

export { REQUIRED_CUTOVER_FAMILIES };
