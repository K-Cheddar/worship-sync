import { createHash } from "node:crypto";
import {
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
    restrictions: value.restrictions || {},
    expiresAt: value.expiresAt || null,
    status: value.status,
  });
  return comparable(left) === comparable(right);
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

export const createMembershipGrantLifecycle = ({
  firestore,
  restrictiveAuthorizationFences,
  dispatchOutboxBestEffort = async () => {},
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
    capability,
    scope,
    restrictions,
    expiresAt,
  } = {}) => {
    if (!new Set(["create", "modify", "revoke"]).has(action) || !churchId || !membershipId ||
        !actorMembershipId || !actorUid || !grantId) throw new TypeError("Grant mutation identity is incomplete.");
    if (environment.NODE_ENV === "production") {
      throw Object.assign(new Error("Membership grant mutation is not available in production during AUTH-004."), {
        statusCode: 503,
        code: "AUTHORIZATION_PRODUCTION_CUTOVER_DISABLED",
      });
    }
    const targetRef = firestore.collection("memberships").doc(membershipId);
    const actorRef = firestore.collection("memberships").doc(actorMembershipId);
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
          const validation = validateAuthorizationGrant(existing, churchId, targetOwnershipResult.directory, clock(), { allowRevoked: true });
          if (!validation.valid && !validation.revoked && action !== "revoke") throw unavailable();
          if (action === "revoke" && existing.status === "revoked") {
            return { status: "already-revoked", permissionsRevision: membershipPermissionRevision(target) };
          }
          if (action === "modify" && existing.status !== "active") throw conflict("A revoked grant cannot be restored.");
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
        const [auditSnapshot, outboxSnapshot] = await Promise.all([
          transaction.get(auditRef),
          transaction.get(outboxRef),
        ]);
        if (auditSnapshot.exists || outboxSnapshot.exists) throw conflict("Grant mutation receipt already exists without matching membership state.");
        const churchRef = firestore.collection("churches").doc(churchId);
        if (fenceOperation) {
          const fenceRef = await restrictiveAuthorizationFences.getForTransaction(transaction, firestore, fenceOperation);
          transaction.set(outboxRef, restrictiveAuthorizationFences.commitInTransaction(transaction, fenceOperation, fenceRef, event));
        } else transaction.create(outboxRef, event);
        const { id: _targetId, ...persistedTarget } = updatedTarget;
        transaction.update(targetRef, persistedTarget);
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
    const result = await firestore.runTransaction(async (transaction) => {
      const [targetSnapshot, actorSnapshot] = await Promise.all([
        transaction.get(targetRef), transaction.get(actorRef),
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
    verification,
    adoptedEndpointFamilies = [],
  } = {}) => {
    if (environment.NODE_ENV === "production") {
      throw Object.assign(new Error("Membership grant cutover is disabled in production during AUTH-004."), {
        statusCode: 503,
        code: "AUTHORIZATION_PRODUCTION_CUTOVER_DISABLED",
      });
    }
    if (!churchId || !membershipId || !actorMembershipId || !actorUid || !isRecord(verification)) {
      throw new TypeError("Membership cutover identity and verification are required.");
    }
    if (!Array.isArray(adoptedEndpointFamilies) || REQUIRED_CUTOVER_FAMILIES.some((family) => !adoptedEndpointFamilies.includes(family))) {
      throw conflict("All affected endpoint families must adopt grants before cutover.");
    }
    if (!Number.isSafeInteger(verification.legacyDecisions) || !Number.isSafeInteger(verification.grantDecisions) ||
        !Number.isSafeInteger(verification.mismatches) || verification.mismatches < 0 ||
        !verification.verifiedBy || verification.verifiedBy !== actorUid ||
        typeof verification.verifiedAt !== "string" || !Number.isFinite(Date.parse(verification.verifiedAt)) ||
        !isRecord(verification.classificationCounts) ||
        Object.keys(verification.classificationCounts).some((key) => !REQUIRED_SHADOW_CLASSIFICATIONS.includes(key)) ||
        REQUIRED_SHADOW_CLASSIFICATIONS.some((key) => !Number.isSafeInteger(verification.classificationCounts[key] || 0) ||
          (verification.classificationCounts[key] || 0) < 0) ||
        verification.classificationCounts.indeterminate !== 0 ||
        verification.legacyDecisions !== verification.grantDecisions ||
        verification.classificationCounts.intendedCompatibility +
          verification.classificationCounts.confirmedLegacyVulnerability +
          verification.classificationCounts.unexpectedAccessExpansion +
          verification.classificationCounts.unexpectedAccessReduction !== verification.legacyDecisions ||
        verification.mismatches !== verification.classificationCounts.confirmedLegacyVulnerability +
          verification.classificationCounts.unexpectedAccessExpansion +
          verification.classificationCounts.unexpectedAccessReduction ||
        (verification.mismatches > 0 && !verification.approvalReference)) {
      throw conflict("Cutover verification is incomplete or has unapproved mismatches.");
    }
    const fenceOperation = await restrictiveAuthorizationFences?.begin({ kind: "membership", churchId, subjectId: membershipId });
    if (!fenceOperation) throw unavailable();
    const targetRef = firestore.collection("memberships").doc(membershipId);
    const actorRef = firestore.collection("memberships").doc(actorMembershipId);
    try {
      const result = await firestore.runTransaction(async (transaction) => {
        const [targetSnapshot, actorSnapshot] = await Promise.all([
          transaction.get(targetRef), transaction.get(actorRef),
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
        if (!state.valid || state.source !== "shadow-prepared" ||
            state.state.preparedPermissionRevision !== membershipPermissionRevision(target) ||
            state.state.preparedSourceFingerprint !== membershipPermissionSourceFingerprint(target) ||
            !Array.isArray(target.authorizationGrants)) throw conflict("Prepared grants are stale or incomplete.");
        const grantIds = new Set();
        const invalid = target.authorizationGrants.some((grant) => {
          if (!grant || typeof grant.id !== "string" || grantIds.has(grant.id)) return true;
          grantIds.add(grant.id);
          const checked = validateAuthorizationGrant(grant, churchId, ownership.directory, clock(), { allowRevoked: true });
          const scopeChecked = grant?.status === "revoked"
            ? { valid: true }
            : validateAuthorizationGrantScopeOwnership(grant, churchId, ownership.directory);
          return (!checked.valid && !checked.revoked) || !scopeChecked.valid;
        });
        if (invalid) throw conflict("Prepared grants no longer match current resource ownership.");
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
            ...(verification.approvalReference ? { approvalReference: String(verification.approvalReference) } : {}),
          },
          endpointFamilyCoverage: REQUIRED_CUTOVER_FAMILIES,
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
        transaction.create(auditRef, audit);
        return { status: "committed", permissionsRevision: revision, eventId: event.eventId };
      });
      if (result.status === "committed") {
        try { await dispatchOutboxBestEffort(result.eventId); } catch { /* The authority transition already committed. */ }
      }
      return result;
    } catch (error) {
      if (fenceOperation) await restrictiveAuthorizationFences.recoverOperation(fenceOperation, { force: true }).catch(() => {});
      throw error;
    }
  };

  return Object.freeze({ mutateGrant, rollbackPreparedMembership, activatePreparedMembership });
};

export { REQUIRED_CUTOVER_FAMILIES };
