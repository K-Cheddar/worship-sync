import { createHash } from "node:crypto";
import { validateAuthorizationGrant, validateAuthorizationGrantScopeOwnership } from "../shared/authorization/evaluator.js";
import { resolveMembershipAuthorizationState } from "../shared/authorization/membershipState.js";
import {
  buildAuthorizationOutboxEvent,
  buildMembershipAuthorizationRecord,
  membershipPermissionRevision,
  nextMembershipPermissionRevision,
} from "./authorizationRevisions.js";
import {
  AUTHORIZATION_GRANT_MAX_MEMBERSHIP_BYTES,
  AUTHORIZATION_GRANT_MIGRATION_VERSION,
  AUTHORIZATION_GRANT_SCHEMA_VERSION,
} from "./authorizationGrantMigration.js";
import { TEAM_CATEGORY_COLLECTION } from "./teamCategories.js";

export const TEAM_LEADERSHIP_PRESET_VERSION = 2;
export const TEAM_LEADERSHIP_PRESETS = Object.freeze({
  team: Object.freeze({
    id: "team-leader",
    label: "Team Leader",
    capabilities: Object.freeze([
      "teams.view", "teams.roster.view", "teams.participation.manage", "teams.qualifications.manage",
      "teams.training.manage", "teams.availability.view", "teams.schedule.viewPublished",
      "teams.schedule.viewDraft", "teams.schedule.assignments.create", "teams.schedule.assignments.edit",
      "teams.schedule.assignments.remove", "teams.schedule.generate", "teams.schedule.publish",
      "teams.replacements.manage", "teams.shadows.manage",
      "teams.categories.manage", "teams.positions.manage",
    ]),
  }),
  category: Object.freeze({
    id: "category-leader",
    label: "Category Leader",
    capabilities: Object.freeze([
      "teams.view", "teams.roster.view", "teams.participation.manage", "teams.qualifications.manage",
      "teams.training.manage", "teams.availability.view", "teams.schedule.viewPublished",
      "teams.schedule.viewDraft", "teams.schedule.assignments.create", "teams.schedule.assignments.edit",
      "teams.schedule.assignments.remove", "teams.schedule.generate", "teams.replacements.manage",
      "teams.shadows.manage",
    ]),
  }),
  position: Object.freeze({
    id: "position-leader",
    label: "Position Leader",
    capabilities: Object.freeze([
      "teams.view", "teams.roster.view", "teams.participation.manage", "teams.qualifications.manage",
      "teams.training.manage", "teams.availability.view", "teams.schedule.viewPublished",
      "teams.schedule.viewDraft", "teams.schedule.assignments.create", "teams.schedule.assignments.edit",
      "teams.schedule.assignments.remove", "teams.schedule.generate", "teams.replacements.manage",
      "teams.shadows.manage",
    ]),
  }),
});

const hash = (value) => createHash("sha256").update(String(value)).digest("hex");
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const safeId = (value, max = 200) => typeof value === "string" && value.trim() === value &&
  value.length > 0 && value.length <= max && !/[\/\u0000-\u001f]/.test(value);
const isActive = (value) => isRecord(value) && value.status !== "archived" && value.status !== "deleted" &&
  value.status !== "inactive" && !value.archivedAt && !value.deletedAt && value.active !== false;
const conflict = (message = "Leadership access changed. Refresh and try again.") => Object.assign(new Error(message), {
  statusCode: 409,
  code: "AUTHORIZATION_CONFLICT",
});
const unavailable = () => Object.assign(new Error("Current authorization state could not be verified."), {
  statusCode: 503,
  code: "AUTHORIZATION_UNAVAILABLE",
});
const forbidden = () => Object.assign(new Error("A current church administrator is required."), {
  statusCode: 403,
  code: "ADMIN_REQUIRED",
});

const allGroupGrants = (grants, assignmentId) => grants.filter((grant) =>
  grant?.provenance?.type === "leadership-preset" && grant.provenance.reference === assignmentId);
const groupGrants = (grants, assignmentId) => allGroupGrants(grants, assignmentId)
  .filter((grant) => grant.status === "active");

export const leadershipAssignmentFingerprint = (grants = []) => hash(JSON.stringify([...grants]
  .sort((a, b) => a.id.localeCompare(b.id))
  .map(({ id, capability, scope, scopeBinding, status, grantRevision, provenance }) => ({
    id, capability, scope, scopeBinding: scopeBinding || null, status, grantRevision: grantRevision || 1, provenance,
  }))));

const adminIn = ({ membership, churchId, directory, now }) => {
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

const makeGrantId = ({ assignmentId, capability, scope, operationId }) =>
  `lead_${hash(`${assignmentId}\0${capability}\0${scope.type}\0${scope.id}\0${operationId}`).slice(0, 36)}`;

export const createTeamLeadershipManager = ({
  firestore,
  restrictiveAuthorizationFences,
  assertCurrentAuthority,
  dispatchOutboxBestEffort = async () => {},
  clock = () => Date.now(),
  environment = process.env,
} = {}) => {
  if (!firestore) throw new TypeError("Firestore is required.");
  const getFirestore = typeof firestore === "function" ? firestore : () => firestore;

  const readDirectory = async ({ transaction, db, churchId, scope }) => {
    const churchSnapshot = await transaction.get(db.collection("churches").doc(churchId));
    const church = churchSnapshot.exists ? { churchId: churchSnapshot.id, ...churchSnapshot.data() } : null;
    if (!isActive(church) || churchSnapshot.id !== churchId) throw unavailable();
    const directory = {
      churches: { [churchId]: church }, teams: {}, categories: {}, positions: {}, serviceTypes: {},
    };
    const collectionName = scope.type === "team" ? "teams" :
      scope.type === "category" ? TEAM_CATEGORY_COLLECTION : "teamPositions";
    const resourceSnapshot = await transaction.get(db.collection(collectionName).doc(scope.id));
    if (!resourceSnapshot.exists) throw conflict("The leadership scope no longer exists.");
    const row = { id: resourceSnapshot.id, ...resourceSnapshot.data() };
    const active = isActive(row) && row.churchId === churchId &&
      (scope.type === "team" ? (!row.teamId || row.teamId === scope.id) : safeId(row.teamId));
    if (!active) throw conflict("The leadership scope is archived or has inconsistent ownership.");
    if (scope.type === "team") {
      directory.teams[scope.id] = { ...row, teamId: scope.id };
      return { church, directory, resource: row };
    }
    const teamSnapshot = await transaction.get(db.collection("teams").doc(row.teamId));
    if (!teamSnapshot.exists) throw conflict("The leadership scope has no active parent team.");
    const team = { teamId: teamSnapshot.id, ...teamSnapshot.data() };
    if (!isActive(team) || team.churchId !== churchId) throw conflict("The leadership scope has no active parent team.");
    directory.teams[team.teamId] = team;
    if (scope.type === "category") {
      directory.categories[scope.id] = { ...row, categoryId: scope.id };
      return { church, directory, resource: row };
    }
    directory.positions[scope.id] = { ...row, positionId: scope.id };
    if (row.categoryId) {
      const categorySnapshot = await transaction.get(db.collection(TEAM_CATEGORY_COLLECTION).doc(row.categoryId));
      if (categorySnapshot.exists) {
        const category = { categoryId: categorySnapshot.id, ...categorySnapshot.data() };
        directory.categories[category.categoryId] = category;
      }
    }
    return { church, directory, resource: row };
  };

  const mutate = async ({
    action,
    churchId,
    membershipId,
    actorMembershipId,
    actorUid,
    assignmentId,
    presetId,
    scope,
    expectedPermissionRevision,
    expectedAssignmentFingerprint,
    operationId,
    securityContext,
  } = {}) => {
    if (environment.NODE_ENV === "production") {
      throw Object.assign(new Error("Granular leadership management is disabled in production."), {
        statusCode: 503, code: "AUTHORIZATION_PRODUCTION_CUTOVER_DISABLED",
      });
    }
    if (!new Set(["assign", "update", "remove"]).has(action) || !safeId(churchId, 160) ||
        !safeId(membershipId, 200) || !safeId(actorMembershipId, 200) || !safeId(actorUid, 200) ||
        !safeId(assignmentId, 200) || !safeId(operationId, 100) ||
        !Number.isSafeInteger(expectedPermissionRevision) || expectedPermissionRevision < 1 ||
        (action !== "assign" && !/^[a-f0-9]{64}$/.test(expectedAssignmentFingerprint || "")) ||
        (action !== "remove" && (!isRecord(scope) || !safeId(scope.id, 200) ||
          !new Set(["team", "category", "position"]).has(scope.type) || !safeId(presetId, 100)))) {
      throw Object.assign(new Error("Leadership assignment request is incomplete."), { statusCode: 400, code: "INVALID_LEADERSHIP_REQUEST" });
    }
    const preset = action === "remove" ? null : TEAM_LEADERSHIP_PRESETS[scope.type];
    if (action !== "remove" && (!preset || preset.id !== presetId)) {
      throw Object.assign(new Error("Choose a supported leadership preset for this scope."), { statusCode: 400, code: "INVALID_LEADERSHIP_PRESET" });
    }
    if (action !== "remove" && !Number.isSafeInteger(TEAM_LEADERSHIP_PRESET_VERSION)) throw unavailable();

    const db = getFirestore();
    if (!db?.runTransaction) throw unavailable();
    const targetRef = db.collection("memberships").doc(membershipId);
    const actorRef = db.collection("memberships").doc(actorMembershipId);
    const operationKey = `leadop_${hash(`${churchId}\0${membershipId}\0${operationId}`).slice(0, 40)}`;
    const operationRef = db.collection("authorizationLeadershipOperations").doc(operationKey);
    const fingerprint = hash(JSON.stringify({ action, churchId, membershipId, assignmentId, presetId: preset?.id || "", scope: scope || null }));
    const restrictive = action !== "assign";
    const fenceOperation = restrictive
      ? await restrictiveAuthorizationFences?.begin({ kind: "membership", churchId, subjectId: membershipId })
      : null;
    if (restrictive && !fenceOperation) throw unavailable();
    try {
      const result = await db.runTransaction(async (transaction) => {
        const [targetSnapshot, actorSnapshot, operationSnapshot] = await Promise.all([
          transaction.get(targetRef), transaction.get(actorRef), transaction.get(operationRef),
        ]);
        if (!targetSnapshot.exists || !actorSnapshot.exists) throw conflict("Church membership not found.");
        const target = { id: targetSnapshot.id, ...targetSnapshot.data() };
        const actor = { id: actorSnapshot.id, ...actorSnapshot.data() };
        if (target.churchId !== churchId || target.status !== "active" || !safeId(target.userId, 200)) {
          throw conflict("Leadership must be assigned to an active, linked church membership.");
        }
        const targetState = resolveMembershipAuthorizationState(target);
        if (!targetState.valid || targetState.source !== "grant-authoritative" || !Array.isArray(target.authorizationGrants)) {
          throw conflict("Leadership requires an active membership prepared for grant authority.");
        }
        const churchSnapshot = await transaction.get(db.collection("churches").doc(churchId));
        const actorChurch = churchSnapshot.exists
          ? { churchId: churchSnapshot.id, ...churchSnapshot.data() } : null;
        const actorDirectory = {
          churches: actorChurch ? { [churchId]: actorChurch } : {}, teams: {}, categories: {}, positions: {}, serviceTypes: {},
        };
        if (!actorChurch || !isActive(actorChurch) || actor.userId !== actorUid ||
            !adminIn({ membership: actor, churchId, directory: actorDirectory, now: clock() })) throw forbidden();
        if (assertCurrentAuthority) {
          await assertCurrentAuthority({ transaction, db, currentMembership: actor, churchId,
            userId: actorUid, membershipId: actorMembershipId, securityContext });
        }
        if (operationSnapshot.exists) {
          const receipt = operationSnapshot.data();
          if (receipt.fingerprint !== fingerprint || receipt.actorUid !== actorUid) throw conflict("That leadership operation ID was used for another change.");
          return { ...receipt.result, status: "already-applied" };
        }
        const currentRevision = membershipPermissionRevision(target);
        if (currentRevision !== expectedPermissionRevision) throw conflict();
        const historicalGroup = allGroupGrants(target.authorizationGrants, assignmentId);
        const currentGroup = historicalGroup.filter((grant) => grant.status === "active");
        const currentFingerprint = leadershipAssignmentFingerprint(currentGroup);
        if (action === "assign" && historicalGroup.length) throw conflict("This leadership assignment ID is already in use.");
        if (action !== "assign" && (!currentGroup.length || currentFingerprint !== expectedAssignmentFingerprint)) throw conflict();
        if ((action === "update" || action === "remove") && currentGroup.some((grant) =>
          grant.status !== "active" || !Number.isSafeInteger(grant.provenance?.version) || grant.provenance.version < 1)) {
          throw conflict("This leadership assignment is no longer active.");
        }
        if (currentGroup.some((grant) =>
            grant.provenance?.type !== "leadership-preset" ||
            grant.provenance?.field !== currentGroup[0].provenance?.field ||
            grant.provenance?.version !== currentGroup[0].provenance?.version ||
            grant.scope?.type !== currentGroup[0].scope?.type || grant.scope?.id !== currentGroup[0].scope?.id)) {
          throw conflict("This leadership assignment has inconsistent grant provenance.");
        }
        const newDirectoryResult = action === "remove" ? null : await readDirectory({ transaction, db, churchId, scope });

        const now = new Date(clock()).toISOString();
        let grants = [...target.authorizationGrants];
        const replaced = currentGroup;
        if (replaced.length) {
          const replacedIds = new Set(replaced.map(({ id }) => id));
          grants = grants.map((grant) => replacedIds.has(grant.id) ? {
            ...grant,
            status: "revoked",
            grantRevision: (Number.isSafeInteger(grant.grantRevision) ? grant.grantRevision : 1) + 1,
            revokedAt: now,
            revokedBy: actorUid,
            updatedAt: now,
            updatedBy: actorUid,
          } : grant);
        }
        const added = action === "remove" ? [] : preset.capabilities.map((capability) => ({
          id: makeGrantId({ assignmentId, capability, scope, operationId }),
          capability,
          scope: { type: scope.type, id: scope.id },
          ...(scope.type === "position" ? { scopeBinding: { teamId: newDirectoryResult.resource.teamId } } : {}),
          status: "active",
          grantRevision: 1,
          provenance: {
            type: "leadership-preset",
            field: preset.id,
            version: TEAM_LEADERSHIP_PRESET_VERSION,
            actorId: actorUid,
            reference: assignmentId,
          },
          createdAt: now,
          updatedAt: now,
          createdBy: actorUid,
          updatedBy: actorUid,
        }));
        for (const grant of added) {
          const validation = validateAuthorizationGrant(grant, churchId, newDirectoryResult.directory, clock());
          const scopeValidation = validateAuthorizationGrantScopeOwnership(grant, churchId, newDirectoryResult.directory);
          if (!validation.valid || !scopeValidation.valid) throw conflict("A leadership capability or scope is invalid.");
        }
        grants.push(...added);
        const serializedBytes = Buffer.byteLength(JSON.stringify({ ...target, authorizationGrants: grants }), "utf8");
        if (serializedBytes > AUTHORIZATION_GRANT_MAX_MEMBERSHIP_BYTES) {
          throw Object.assign(new Error("Membership authorization grants exceed the safe document size."), {
            statusCode: 409, code: "AUTHORIZATION_MEMBERSHIP_SIZE_LIMIT",
          });
        }
        const revision = nextMembershipPermissionRevision(target);
        const state = {
          ...target.authorizationState,
          source: "grant-authoritative",
          version: 1,
          grantSchemaVersion: AUTHORIZATION_GRANT_SCHEMA_VERSION,
          migrationVersion: AUTHORIZATION_GRANT_MIGRATION_VERSION,
          updatedAt: now,
          updatedBy: actorUid,
        };
        const next = { ...target, authorizationGrants: grants, authorizationState: state,
          permissionsRevision: revision, authorizationUpdatedAt: now };
        const outbox = buildAuthorizationOutboxEvent({
          kind: "membership", churchId, subjectId: membershipId, revision,
          record: buildMembershipAuthorizationRecord({ membership: next, membershipId, churchId, updatedAt: now }),
          createdAt: now,
        });
        const eventId = `authz_leadership_${hash(`${churchId}\0${membershipId}\0${operationId}`).slice(0, 40)}`;
        const auditRef = db.collection("securityEvents").doc(eventId);
        const outboxRef = db.collection("authorizationOutbox").doc(outbox.eventId);
        const [auditSnapshot, outboxSnapshot] = await Promise.all([
          transaction.get(auditRef), transaction.get(outboxRef),
        ]);
        if (auditSnapshot.exists || outboxSnapshot.exists) throw conflict("Leadership operation receipt already exists without matching membership state.");
        const assignmentFingerprint = action === "remove" ? leadershipAssignmentFingerprint([]) : leadershipAssignmentFingerprint(added);
        const operationResult = {
          status: "committed", assignmentId, action, presetId: preset?.id || null,
          scope: scope || null, grantCount: added.length, permissionsRevision: revision,
          assignmentFingerprint, eventId: outbox.eventId, auditEventId: eventId,
        };
        const audit = {
          eventId,
          type: `team_leadership_${action}`,
          churchId,
          userId: actorUid,
          targetMembershipRef: hash(`${churchId}\0${membershipId}`).slice(0, 20),
          assignmentId,
          presetId: preset?.id || currentGroup[0]?.provenance?.field || null,
          presetVersion: action === "remove" ? currentGroup[0]?.provenance?.version || 1 : TEAM_LEADERSHIP_PRESET_VERSION,
          scopeType: scope?.type || currentGroup[0]?.scope?.type || null,
          scopeId: scope?.id || currentGroup[0]?.scope?.id || null,
          addedGrantCount: added.length,
          revokedGrantCount: replaced.length,
          permissionsRevision: revision,
          operationId,
          operationFingerprint: fingerprint,
          createdAt: now,
        };
        if (fenceOperation) {
          const fenceRef = await restrictiveAuthorizationFences.getForTransaction(transaction, db, fenceOperation);
          transaction.set(outboxRef, restrictiveAuthorizationFences.commitInTransaction(transaction, fenceOperation, fenceRef, outbox));
        } else transaction.create(outboxRef, outbox);
        const { id: _membershipDocumentId, ...persisted } = next;
        transaction.update(targetRef, persisted);
        transaction.create(auditRef, audit);
        transaction.create(operationRef, { fingerprint, actorUid, result: operationResult, createdAt: now });
        return operationResult;
      });
      if (result.status === "committed") {
        try { await dispatchOutboxBestEffort(result.eventId); } catch { /* The durable outbox owns retry. */ }
      } else if (fenceOperation) {
        await restrictiveAuthorizationFences.recoverOperation(fenceOperation, { force: true }).catch(() => {});
      }
      return result;
    } catch (error) {
      if (fenceOperation) await restrictiveAuthorizationFences.recoverOperation(fenceOperation, { force: true }).catch(() => {});
      throw error;
    }
  };

  const listAssignments = async ({ churchId, membershipId, actorMembershipId, actorUid, securityContext } = {}) => {
    if (environment.NODE_ENV === "production") {
      throw Object.assign(new Error("Granular leadership management is disabled in production."), {
        statusCode: 503, code: "AUTHORIZATION_PRODUCTION_CUTOVER_DISABLED",
      });
    }
    if (!safeId(churchId, 160) || !safeId(membershipId, 200) || !safeId(actorMembershipId, 200) || !safeId(actorUid, 200)) {
      throw Object.assign(new Error("Leadership query identity is incomplete."), { statusCode: 400, code: "INVALID_LEADERSHIP_REQUEST" });
    }
    const db = getFirestore();
    if (!db?.runTransaction) throw unavailable();
    return db.runTransaction(async (transaction) => {
      const [targetSnapshot, actorSnapshot, churchSnapshot] = await Promise.all([
        transaction.get(db.collection("memberships").doc(membershipId)),
        transaction.get(db.collection("memberships").doc(actorMembershipId)),
        transaction.get(db.collection("churches").doc(churchId)),
      ]);
      if (!targetSnapshot.exists || !actorSnapshot.exists || !churchSnapshot.exists) throw conflict("Church membership not found.");
      const target = { id: targetSnapshot.id, ...targetSnapshot.data() };
      const actor = { id: actorSnapshot.id, ...actorSnapshot.data() };
      const church = { churchId: churchSnapshot.id, ...churchSnapshot.data() };
      const directory = { churches: { [churchId]: church }, teams: {}, categories: {}, positions: {}, serviceTypes: {} };
      if (actor.userId !== actorUid || !adminIn({ membership: actor, churchId, directory, now: clock() })) throw forbidden();
      if (assertCurrentAuthority) {
        await assertCurrentAuthority({ transaction, db, currentMembership: actor, churchId,
          userId: actorUid, membershipId: actorMembershipId, securityContext });
      }
      const state = resolveMembershipAuthorizationState(target);
      if (target.churchId !== churchId || target.status !== "active" || !state.valid ||
          state.source !== "grant-authoritative" || !Array.isArray(target.authorizationGrants)) {
        throw conflict("Membership grants are unavailable.");
      }
      const activeGrants = target.authorizationGrants.filter((grant) => grant?.status === "active");
      const resourceIds = { team: new Set(), category: new Set(), position: new Set(), serviceType: new Set() };
      for (const grant of activeGrants) {
        const scope = grant?.scope;
        if (scope?.type && resourceIds[scope.type] && safeId(scope.id, 500)) resourceIds[scope.type].add(scope.id);
        for (const id of grant?.restrictions?.serviceTypeIds || []) {
          if (safeId(id, 500)) resourceIds.serviceType.add(id);
        }
      }
      const totalResourceCount = Object.values(resourceIds).reduce((sum, ids) => sum + ids.size, 0);
      if (totalResourceCount > 200) throw unavailable();
      const readRows = async (collectionName, ids) => {
        const rows = await Promise.all([...ids].map(async (id) => {
          const snapshot = await transaction.get(db.collection(collectionName).doc(id));
          return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
        }));
        return Object.fromEntries(rows.filter(Boolean).map((row) => [row.id, row]));
      };
      const [teams, categories, positions, serviceTypes] = await Promise.all([
        readRows("teams", resourceIds.team),
        readRows(TEAM_CATEGORY_COLLECTION, resourceIds.category),
        readRows("teamPositions", resourceIds.position),
        readRows("scheduleMutationPrototypeServiceTypes", resourceIds.serviceType),
      ]);
      const ownerTeamIds = new Set([
        ...Object.values(categories).map((row) => row.teamId),
        ...Object.values(positions).map((row) => row.teamId),
      ].filter((id) => safeId(id, 500)));
      const ownerCategoryIds = new Set(Object.values(positions).map((row) => row.categoryId)
        .filter((id) => safeId(id, 500)));
      const [parentTeams, parentCategories] = await Promise.all([
        readRows("teams", new Set([...ownerTeamIds].filter((id) => !teams[id]))),
        readRows(TEAM_CATEGORY_COLLECTION, new Set([...ownerCategoryIds].filter((id) => !categories[id]))),
      ]);
      Object.assign(teams, parentTeams);
      Object.assign(categories, parentCategories);
      directory.teams = teams;
      directory.categories = categories;
      directory.positions = positions;
      directory.serviceTypes = serviceTypes;
      const effectivePairs = new Map();
      for (const grant of activeGrants) {
        if (!validateAuthorizationGrant(grant, churchId, directory, clock()).valid ||
            !validateAuthorizationGrantScopeOwnership(grant, churchId, directory).valid) continue;
        const key = JSON.stringify([grant.capability, grant.scope.type, grant.scope.id]);
        const pair = effectivePairs.get(key) || {
          capability: grant.capability,
          scope: grant.scope,
          grantCount: 0,
          leadershipAssignmentIds: [],
          directGrantIds: [],
        };
        pair.grantCount += 1;
        if (grant.provenance?.type === "leadership-preset") {
          pair.leadershipAssignmentIds.push(grant.provenance.reference);
        } else pair.directGrantIds.push(grant.id);
        effectivePairs.set(key, pair);
      }
      const grouped = new Map();
      for (const grant of target.authorizationGrants) {
        if (grant?.status !== "active" || grant?.provenance?.type !== "leadership-preset" || !grant.provenance.reference) continue;
        const rows = grouped.get(grant.provenance.reference) || [];
        rows.push(grant);
        grouped.set(grant.provenance.reference, rows);
      }
      return {
        membershipId,
        permissionsRevision: membershipPermissionRevision(target),
        assignments: [...grouped].map(([assignmentId, grants]) => {
          const first = grants[0];
          const scope = first.scope;
          const presetId = first.provenance.field;
          const activeGrants = grants;
          const effectiveGrantCount = activeGrants.filter((grant) =>
            validateAuthorizationGrant(grant, churchId, directory, clock()).valid &&
            validateAuthorizationGrantScopeOwnership(grant, churchId, directory).valid).length;
          return {
            assignmentId,
            presetId,
            presetVersion: first.provenance.version,
            scope,
            active: effectiveGrantCount > 0,
            grants: activeGrants.map(({ capability, scope: grantScope }) => ({ capability, scope: grantScope })),
            assignmentFingerprint: leadershipAssignmentFingerprint(activeGrants),
            grantCount: activeGrants.length,
            effectiveGrantCount,
          };
        }).sort((a, b) => a.assignmentId.localeCompare(b.assignmentId)),
        effectiveAccess: [...effectivePairs.values()].map((pair) => ({
          ...pair,
          leadershipAssignmentIds: [...new Set(pair.leadershipAssignmentIds)].sort(),
          directGrantIds: [...pair.directGrantIds].sort(),
        })).sort((a, b) => JSON.stringify([a.scope, a.capability]).localeCompare(JSON.stringify([b.scope, b.capability]))),
      };
    });
  };

  const listAssignmentDirectory = async ({ churchId, actorMembershipId, actorUid, securityContext } = {}) => {
    if (environment.NODE_ENV === "production") {
      throw Object.assign(new Error("Granular leadership management is disabled in production."), {
        statusCode: 503, code: "AUTHORIZATION_PRODUCTION_CUTOVER_DISABLED",
      });
    }
    if (!safeId(churchId, 160) || !safeId(actorMembershipId, 200) || !safeId(actorUid, 200)) {
      throw Object.assign(new Error("Leadership query identity is incomplete."), { statusCode: 400, code: "INVALID_LEADERSHIP_REQUEST" });
    }
    const db = getFirestore();
    if (!db?.runTransaction) throw unavailable();
    return db.runTransaction(async (transaction) => {
      const membershipsQuery = db.collection("memberships").where("churchId", "==", churchId);
      const [actorSnapshot, churchSnapshot, membershipsSnapshot] = await Promise.all([
        transaction.get(db.collection("memberships").doc(actorMembershipId)),
        transaction.get(db.collection("churches").doc(churchId)),
        transaction.get(membershipsQuery),
      ]);
      if (!actorSnapshot.exists || !churchSnapshot.exists) throw conflict("Church membership not found.");
      const actor = { id: actorSnapshot.id, ...actorSnapshot.data() };
      const church = { churchId: churchSnapshot.id, ...churchSnapshot.data() };
      const directory = { churches: { [churchId]: church }, teams: {}, categories: {}, positions: {}, serviceTypes: {} };
      if (actor.userId !== actorUid || !adminIn({ membership: actor, churchId, directory, now: clock() })) throw forbidden();
      if (assertCurrentAuthority) {
        await assertCurrentAuthority({ transaction, db, currentMembership: actor, churchId,
          userId: actorUid, membershipId: actorMembershipId, securityContext });
      }

      const eligibleMemberships = [];
      const assignments = [];
      for (const snapshot of membershipsSnapshot.docs || []) {
        const membership = { membershipId: snapshot.id, ...snapshot.data() };
        if (membership.status !== "active" || membership.churchId !== churchId || !safeId(membership.userId, 200)) continue;
        const state = resolveMembershipAuthorizationState(membership);
        if (!state.valid || state.source !== "grant-authoritative" || !Array.isArray(membership.authorizationGrants)) continue;
        const permissionsRevision = membershipPermissionRevision(membership);
        eligibleMemberships.push({ membershipId: snapshot.id, permissionsRevision });

        const groups = new Map();
        for (const grant of membership.authorizationGrants) {
          if (grant?.status !== "active" || grant?.provenance?.type !== "leadership-preset" || !safeId(grant.provenance.reference, 200)) continue;
          const group = groups.get(grant.provenance.reference) || [];
          group.push(grant);
          groups.set(grant.provenance.reference, group);
        }
        for (const [assignmentId, grants] of groups) {
          const first = grants[0];
          const scope = first?.scope;
          if (!isRecord(scope) || !new Set(["team", "category", "position"]).has(scope.type) || !safeId(scope.id, 200)) continue;
          if (grants.some((grant) => grant.provenance?.field !== first.provenance?.field ||
              grant.provenance?.version !== first.provenance?.version ||
              grant.scope?.type !== scope.type || grant.scope?.id !== scope.id)) continue;
          assignments.push({
            membershipId: snapshot.id,
            permissionsRevision,
            assignmentId,
            presetId: first.provenance.field,
            presetVersion: first.provenance.version,
            scope,
            assignmentFingerprint: leadershipAssignmentFingerprint(grants),
            grantCount: grants.length,
          });
        }
      }

      return {
        churchId,
        eligibleMemberships: eligibleMemberships.sort((a, b) => a.membershipId.localeCompare(b.membershipId)),
        assignments: assignments.sort((a, b) => a.membershipId.localeCompare(b.membershipId) ||
          a.scope.type.localeCompare(b.scope.type) || a.scope.id.localeCompare(b.scope.id)),
      };
    });
  };

  return Object.freeze({ mutate, listAssignments, listAssignmentDirectory });
};
