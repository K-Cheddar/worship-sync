import { createHash, randomUUID } from "node:crypto";
import { evaluateCapability } from "../shared/authorization/evaluator.js";
import { resolveMembershipAuthorizationGrants, resolveMembershipAuthorizationState } from "../shared/authorization/membershipState.js";
import { membershipPermissionRevision } from "./authorizationRevisions.js";
import { TEAM_CATEGORY_COLLECTION } from "./teamCategories.js";

const MEMBER_COLLECTION = "teamRosterMembers";
const POSITION_COLLECTION = "teamPositions";
const AREA_COLLECTION = "teamQualificationAreas";
const LEVEL_COLLECTION = "teamQualificationLevels";
const MAX_TEAM_MEMBERS = 5000;
const MAX_SCOPED_MEMBERSHIP_BYTES = 900_000;
const hash = (value) => createHash("sha256").update(String(value)).digest("hex");
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const safeId = (value, max = 200) => typeof value === "string" && value.trim() === value && value.length > 0 &&
  value.length <= max && !/[\/\u0000-\u001f]/.test(value);
const isActive = (value) => isRecord(value) && value.status !== "archived" && value.status !== "deleted" &&
  value.status !== "inactive" && !value.archivedAt && !value.deletedAt && value.active !== false;
const failure = (statusCode, code, message) => Object.assign(new Error(message), { statusCode, code });
const invalid = () => failure(400, "INVALID_LEADERSHIP_ROSTER_UPDATE", "The scoped roster change is invalid.");
const unavailable = () => failure(503, "AUTHORIZATION_UNAVAILABLE", "Could not verify current access. Try again.");
const denied = () => failure(403, "UNAUTHORIZED_OPERATION", "This roster change is outside your current access.");
const conflict = () => failure(409, "AUTHORIZATION_CONFLICT", "This roster record changed. Refresh and try again.");
const validDate = (value) => value === "" || value === null || value === undefined ||
  (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`)));

const normalizeScope = ({ teamId, scope } = {}) => {
  if (!safeId(teamId) || !isRecord(scope) || !new Set(["team", "category", "position"]).has(scope.type) || !safeId(scope.id)) {
    throw invalid();
  }
  return { teamId, scope: { type: scope.type, id: scope.id } };
};

const qualificationAreaMatchesScope = (area, scope) => {
  if (!area || area.teamId === undefined) return false;
  if (scope.type === "team") return true;
  if (scope.type === "category") return area.categoryId === scope.id;
  return area.positionId === scope.id;
};

const scopeFingerprintValue = ({ positions, qualifications }) => hash(JSON.stringify({
  positionIds: [...positions].sort(),
  qualifications: [...qualifications].sort((a, b) => a.qualificationId.localeCompare(b.qualificationId)).map((item) => ({
    qualificationId: item.qualificationId,
    areaId: item.areaId,
    levelId: item.levelId || null,
    status: item.status,
    completedAt: item.completedAt || null,
    expiresAt: item.expiresAt || null,
  })),
}));

const instrumentTransaction = (transaction, counts) => ({
  get: async (target) => {
    const snapshot = await transaction.get(target);
    counts.readOperations += 1;
    if (Array.isArray(snapshot?.docs)) {
      counts.queryOperations += 1;
      counts.returnedDocuments += snapshot.docs.length;
    } else {
      counts.returnedDocuments += 1;
    }
    return snapshot;
  },
  update: (...args) => transaction.update(...args),
  create: (...args) => transaction.create(...args),
  set: (...args) => transaction.set(...args),
  delete: (...args) => transaction.delete(...args),
});

export const createTeamLeadershipRosterService = ({
  firestore,
  assertCurrentAuthority,
  clock = () => Date.now(),
  environment = process.env,
} = {}) => {
  if (!firestore) throw new TypeError("Firestore is required.");
  const getFirestore = typeof firestore === "function" ? firestore : () => firestore;

  const readContext = async ({ transaction, db, churchId, teamId, scope }) => {
    const [churchSnapshot, teamSnapshot] = await Promise.all([
      transaction.get(db.collection("churches").doc(churchId)),
      transaction.get(db.collection("teams").doc(teamId)),
    ]);
    const church = churchSnapshot.exists ? { churchId: churchSnapshot.id, ...churchSnapshot.data() } : null;
    const team = teamSnapshot.exists ? { teamId: teamSnapshot.id, ...teamSnapshot.data() } : null;
    if (!isActive(church) || church.churchId !== churchId || !isActive(team) || team.churchId !== churchId) {
      throw failure(404, "RESOURCE_CHANGED", "The team or church is unavailable.");
    }
    if (scope.type === "team" && scope.id !== teamId) {
      throw failure(409, "RESOURCE_CHANGED", "The team leadership scope does not match its team.");
    }
    if (!Array.isArray(team.memberIds) || team.memberIds.length > MAX_TEAM_MEMBERS ||
        team.memberIds.some((id) => !safeId(id)) || new Set(team.memberIds).size !== team.memberIds.length) {
      throw failure(409, "RESOURCE_CHANGED", "The team roster is invalid.");
    }
    const directory = {
      churches: { [churchId]: church },
      teams: { [teamId]: team },
      categories: {},
      positions: {},
      serviceTypes: {},
    };
    let category = null;
    let position = null;
    if (scope.type === "category") {
      const snapshot = await transaction.get(db.collection(TEAM_CATEGORY_COLLECTION).doc(scope.id));
      category = snapshot.exists ? { categoryId: snapshot.id, ...snapshot.data() } : null;
      if (!isActive(category) || category.churchId !== churchId || category.teamId !== teamId) throw failure(409, "RESOURCE_CHANGED", "The category is archived or no longer belongs to this team.");
      directory.categories[scope.id] = category;
    } else if (scope.type === "position") {
      const snapshot = await transaction.get(db.collection(POSITION_COLLECTION).doc(scope.id));
      position = snapshot.exists ? { positionId: snapshot.id, ...snapshot.data() } : null;
      if (!isActive(position) || position.churchId !== churchId || position.teamId !== teamId) throw failure(409, "RESOURCE_CHANGED", "The position is archived or no longer belongs to this team.");
      directory.positions[scope.id] = position;
      if (position.categoryId) {
        const categorySnapshot = await transaction.get(db.collection(TEAM_CATEGORY_COLLECTION).doc(position.categoryId));
        category = categorySnapshot.exists ? { categoryId: categorySnapshot.id, ...categorySnapshot.data() } : null;
        if (!isActive(category) || category.churchId !== churchId || category.teamId !== teamId) throw failure(409, "RESOURCE_CHANGED", "The position category is unavailable.");
        directory.categories[category.categoryId] = category;
      }
    }
    return { church, team, directory, category, position };
  };

  const readRosterProjection = async ({ transaction, db, churchId, teamId, scope, context }) => {
    const [positionsSnapshot, areasSnapshot] = await Promise.all([
      transaction.get(db.collection(POSITION_COLLECTION).where("teamId", "==", teamId)),
      transaction.get(db.collection(AREA_COLLECTION).where("teamId", "==", teamId)),
    ]);
    const allTeamPositions = positionsSnapshot.docs.map((snapshot) => ({ positionId: snapshot.id, ...snapshot.data() }))
      .filter((row) => row.churchId === churchId && row.teamId === teamId && isActive(row));
    allTeamPositions.forEach((row) => { context.directory.positions[row.positionId] ||= row; });
    const scopedPositions = scope.type === "team" ? allTeamPositions : scope.type === "category"
      ? allTeamPositions.filter((row) => row.categoryId === scope.id)
      : allTeamPositions.filter((row) => row.positionId === scope.id);
    const areas = Object.fromEntries(areasSnapshot.docs.map((snapshot) => [snapshot.id, { areaId: snapshot.id, ...snapshot.data() }])
      .filter(([, row]) => row.churchId === churchId && row.teamId === teamId && isActive(row)));
    if (scope.type === "team") {
      const categoriesSnapshot = await transaction.get(db.collection(TEAM_CATEGORY_COLLECTION).where("teamId", "==", teamId));
      for (const snapshot of categoriesSnapshot.docs) {
        const row = { categoryId: snapshot.id, ...snapshot.data() };
        if (row.churchId === churchId && row.teamId === teamId && isActive(row)) context.directory.categories[row.categoryId] = row;
      }
    }
    return { ...context, scopedPositions, areas };
  };

  const readMember = async ({ transaction, db, memberId }) => {
    const snapshot = await transaction.get(db.collection(MEMBER_COLLECTION).doc(memberId));
    return snapshot.exists ? { memberId: snapshot.id, ...snapshot.data() } : null;
  };

  const evaluate = ({ membership, churchId, actorUserId, capability, resource, directory }) => {
    const state = resolveMembershipAuthorizationState(membership);
    if (!state.valid || state.source !== "grant-authoritative" || !Array.isArray(membership.authorizationGrants)) throw unavailable();
    const resolved = resolveMembershipAuthorizationGrants({ membership });
    if (!resolved.valid || resolved.source !== "grant-authoritative") throw unavailable();
    return evaluateCapability({
      principal: {
        type: "human", authenticated: true, credentialActive: true, churchId,
        userId: actorUserId,
        membership: { membershipId: membership.membershipId, churchId, active: membership.status === "active" },
        grants: resolved.grants,
      },
      capability,
      churchId,
      resource,
      ownership: directory,
      now: clock(),
    });
  };

  const authorize = (context) => {
    const decision = evaluate(context);
    if (decision.status === "indeterminate") throw unavailable();
    if (decision.status !== "allow") throw denied();
  };

  const scopedResource = ({ churchId, teamId, scope, category, position }) => ({
    churchId,
    teamId,
    ...(scope.type === "category" ? { categoryId: category?.categoryId } : {}),
    ...(scope.type === "position" ? {
      positionId: position?.positionId,
      ...(position?.categoryId ? { categoryId: position.categoryId } : {}),
    } : {}),
    scope,
  });

  const areaQualsFor = ({ member, areas, scope }) => {
    if (member.qualifications !== undefined && !Array.isArray(member.qualifications)) throw failure(409, "RESOURCE_CHANGED", "Member qualification data is invalid.");
    return (member.qualifications || []).filter((qualification) => {
      const areaId = qualification?.areaId;
      return safeId(qualification?.qualificationId) && safeId(areaId) &&
        qualificationAreaMatchesScope(areas[areaId], scope);
    });
  };

  const safeProjection = ({ member, scopePositionIds, areas, scope, includeAvailability, availabilityOccurrenceIds }) => {
    const scopedQualifications = areaQualsFor({ member, areas, scope });
    const scopedPositions = (Array.isArray(member.positionIds) ? member.positionIds : [])
      .filter((id) => scopePositionIds.has(id));
    const desiredPositions = (Array.isArray(member.desiredPositionIds) ? member.desiredPositionIds : [])
      .filter((id) => scopePositionIds.has(id));
    return {
      memberId: member.memberId,
      ...(member.title !== undefined ? { title: member.title } : {}),
      ...(member.firstName !== undefined ? { firstName: member.firstName } : {}),
      ...(member.lastName !== undefined ? { lastName: member.lastName } : {}),
      ...(member.profileImageUrl !== undefined ? { profileImageUrl: member.profileImageUrl } : {}),
      positionIds: scopedPositions,
      desiredPositionIds: desiredPositions,
      qualifications: scopedQualifications.map((qualification) => ({
        qualificationId: qualification.qualificationId,
        areaId: qualification.areaId,
        ...(qualification.levelId ? { levelId: qualification.levelId } : {}),
        ...(qualification.status ? { status: qualification.status } : {}),
        ...(qualification.completedAt ? { completedAt: qualification.completedAt } : {}),
        ...(qualification.expiresAt ? { expiresAt: qualification.expiresAt } : {}),
      })),
      ...(includeAvailability ? { availability: {
        blockedOutRanges: (Array.isArray(member.blockoutDates) ? member.blockoutDates : []).filter((range) =>
          validDate(range?.startDate) && validDate(range?.endDate)).map((range) => ({
          startDate: range.startDate,
          endDate: range.endDate || range.startDate,
        })),
        ...(isRecord(member.recurringAvailability) ? {
          recurring: {
            weeksOfMonth: Array.isArray(member.recurringAvailability.weeksOfMonth)
              ? member.recurringAvailability.weeksOfMonth.filter(Number.isInteger) : [],
            includeLastWeekOfMonth: member.recurringAvailability.includeLastWeekOfMonth === true,
          },
        } : {}),
      } } : {}),
      ...(availabilityOccurrenceIds?.size ? {
        serviceAvailability: Object.fromEntries([...availabilityOccurrenceIds]
          .flatMap((occurrenceId) => {
            const value = member.serviceAvailability?.[occurrenceId];
            return value === "available" || value === "unavailable" ? [[occurrenceId, value]] : [];
          })),
      } : {}),
      scopeFingerprint: scopeFingerprintValue({ positions: scopedPositions, qualifications: scopedQualifications }),
    };
  };

  const getRoster = async ({ churchId, teamId, scope, actorUserId, actorMembershipId, securityContext,
    availabilityOccurrences: requestedAvailabilityOccurrences = [], serviceTypes: authorizedServiceTypes = [] } = {}) => {
    if (environment.NODE_ENV === "production") throw unavailable();
    const normalized = normalizeScope({ teamId, scope });
    if (!safeId(churchId) || !safeId(actorUserId) || !safeId(actorMembershipId)) throw invalid();
    if (!Array.isArray(requestedAvailabilityOccurrences) || requestedAvailabilityOccurrences.length > 200 ||
        requestedAvailabilityOccurrences.some((row) => !isRecord(row) || !safeId(row.occurrenceId) ||
          (row.serviceTypeId !== undefined && !safeId(row.serviceTypeId))) ||
        new Set(requestedAvailabilityOccurrences.map((row) => row.occurrenceId)).size !== requestedAvailabilityOccurrences.length) throw invalid();
    if (!Array.isArray(authorizedServiceTypes) || authorizedServiceTypes.some((row) => !isRecord(row) ||
        !safeId(row.serviceTypeId) || row.churchId !== churchId)) throw invalid();
    const db = getFirestore();
    if (!db?.runTransaction || typeof assertCurrentAuthority !== "function") throw unavailable();
    return db.runTransaction(async (transaction) => {
      const reads = { readOperations: 0, queryOperations: 0, returnedDocuments: 0 };
      const measuredTransaction = instrumentTransaction(transaction, reads);
      const context = await readContext({ transaction: measuredTransaction, db, churchId, ...normalized });
      context.directory.serviceTypes = Object.fromEntries(authorizedServiceTypes.map((row) => [row.serviceTypeId, row]));
      const membershipSnapshot = await measuredTransaction.get(db.collection("memberships").doc(actorMembershipId));
      const membership = membershipSnapshot.exists ? { membershipId: membershipSnapshot.id, ...membershipSnapshot.data() } : null;
      if (!membership || membership.status !== "active" || membership.churchId !== churchId || membership.userId !== actorUserId) throw denied();
      await assertCurrentAuthority({ transaction: measuredTransaction, db, currentMembership: membership, churchId, userId: actorUserId, membershipId: actorMembershipId, securityContext });
      const resource = scopedResource({ churchId, teamId, ...normalized, ...context });
      authorize({ membership, churchId, actorUserId, capability: "teams.roster.view", resource, directory: context.directory });
      const availabilityDecision = evaluate({ membership, churchId, actorUserId,
        capability: "teams.availability.view", resource, directory: context.directory });
      if (availabilityDecision.status === "indeterminate") throw unavailable();
      const includeAvailability = availabilityDecision.status === "allow";
      const availabilityOccurrenceIds = new Set();
      for (const occurrence of requestedAvailabilityOccurrences) {
        const occurrenceDecision = evaluate({
          membership,
          churchId,
          actorUserId,
          capability: "teams.availability.view",
          resource: { ...resource, ...(occurrence.serviceTypeId ? { serviceTypeId: occurrence.serviceTypeId } : {}) },
          directory: context.directory,
        });
        if (occurrenceDecision.status === "indeterminate") throw unavailable();
        if (occurrenceDecision.status === "allow") availabilityOccurrenceIds.add(occurrence.occurrenceId);
      }
      const projection = await readRosterProjection({ transaction: measuredTransaction, db, churchId, teamId,
        scope: normalized.scope, context });
      const scopePositionIds = new Set(projection.scopedPositions.map(({ positionId }) => positionId));
      const memberSnapshots = await Promise.all(context.team.memberIds.map((memberId) => readMember({ transaction: measuredTransaction, db, memberId })));
      const members = memberSnapshots.filter((member) => member && member.churchId === churchId && isActive(member))
        .map((member) => safeProjection({ member, scopePositionIds, areas: projection.areas, scope: normalized.scope,
          includeAvailability, availabilityOccurrenceIds }))
        .filter((member) => normalized.scope.type === "team" || member.positionIds.length > 0 || member.desiredPositionIds.length > 0 || member.qualifications.length > 0);
      return {
        scope: normalized.scope,
        teamId,
        permissionsRevision: membershipPermissionRevision(membership),
        count: members.length,
        readProfile: {
          transactionReadOperations: reads.readOperations,
          transactionQueryOperations: reads.queryOperations,
          returnedDocuments: reads.returnedDocuments,
          directoryQueries: normalized.scope.type === "team" ? 3 : 2,
          authorizationMembershipReads: 1,
          credentialAuthorityReads: 2,
          rosterMemberDocumentReads: context.team.memberIds.length,
          scopeDocumentReads: normalized.scope.type === "team" ? 0 : normalized.scope.type === "category" ? 1 : context.position?.categoryId ? 2 : 1,
        },
        members,
      };
    });
  };

  const updateMember = async ({
    churchId,
    teamId,
    memberId,
    scope,
    actorUserId,
    actorMembershipId,
    operationId,
    expectedScopeFingerprint,
    positionIds,
    qualificationChanges,
    securityContext,
  } = {}) => {
    if (environment.NODE_ENV === "production") throw unavailable();
    const normalized = normalizeScope({ teamId, scope });
    if (!safeId(churchId) || !safeId(memberId) || !safeId(actorUserId) || !safeId(actorMembershipId) ||
        !safeId(operationId, 100) || !/^[a-f0-9]{64}$/.test(expectedScopeFingerprint || "") ||
        (positionIds !== undefined && (!Array.isArray(positionIds) || positionIds.some((id) => !safeId(id)))) ||
        (qualificationChanges !== undefined && (!Array.isArray(qualificationChanges) || qualificationChanges.length > 100))) throw invalid();
    if (positionIds === undefined && (!qualificationChanges || qualificationChanges.length === 0)) throw invalid();
    const db = getFirestore();
    if (!db?.runTransaction || typeof assertCurrentAuthority !== "function") throw unavailable();
    const receiptId = `lead_roster_${hash(`${churchId}\0${teamId}\0${memberId}\0${normalized.scope.type}\0${normalized.scope.id}\0${operationId}`).slice(0, 40)}`;
    const requestFingerprint = hash(JSON.stringify({ churchId, teamId, memberId, scope: normalized.scope,
      positionIds: positionIds ?? null, qualificationChanges: qualificationChanges ?? null }));
    return db.runTransaction(async (transaction) => {
      const measuredTransaction = instrumentTransaction(transaction, { readOperations: 0, queryOperations: 0, returnedDocuments: 0 });
      const context = await readContext({ transaction: measuredTransaction, db, churchId, ...normalized });
      const membershipSnapshot = await measuredTransaction.get(db.collection("memberships").doc(actorMembershipId));
      const receiptRef = db.collection("authorizationLeadershipRosterOperations").doc(receiptId);
      const receiptSnapshot = await measuredTransaction.get(receiptRef);
      const membership = membershipSnapshot.exists ? { membershipId: membershipSnapshot.id, ...membershipSnapshot.data() } : null;
      if (!membership || membership.status !== "active" || membership.churchId !== churchId || membership.userId !== actorUserId) throw denied();
      await assertCurrentAuthority({ transaction: measuredTransaction, db, currentMembership: membership, churchId, userId: actorUserId, membershipId: actorMembershipId, securityContext });
      const resource = scopedResource({ churchId, teamId, ...normalized, ...context });
      if (positionIds !== undefined) authorize({ membership, churchId, actorUserId, capability: "teams.participation.manage", resource, directory: context.directory });
      if (qualificationChanges !== undefined) authorize({ membership, churchId, actorUserId, capability: "teams.qualifications.manage", resource, directory: context.directory });
      const projection = await readRosterProjection({ transaction: measuredTransaction, db, churchId, teamId,
        scope: normalized.scope, context });
      const member = await readMember({ transaction: measuredTransaction, db, memberId });
      if (!member || member.churchId !== churchId || !isActive(member) || !context.team.memberIds.includes(memberId)) throw failure(404, "ROSTER_MEMBER_NOT_FOUND", "This active team roster member was not found.");
      if (receiptSnapshot.exists) {
        const receipt = receiptSnapshot.data();
        if (receipt.requestFingerprint !== requestFingerprint || receipt.actorUserId !== actorUserId) throw conflict();
        return { ...receipt.result, status: "already-applied" };
      }
      const scopePositionIds = new Set(projection.scopedPositions.map(({ positionId }) => positionId));
      const existingScopePositions = (Array.isArray(member.positionIds) ? member.positionIds : []).filter((id) => scopePositionIds.has(id));
      const existingScopeQualifications = areaQualsFor({ member, areas: projection.areas, scope: normalized.scope });
      if (scopeFingerprintValue({ positions: existingScopePositions, qualifications: existingScopeQualifications }) !== expectedScopeFingerprint) throw conflict();

      let nextPositionIds;
      if (positionIds !== undefined) {
        if (new Set(positionIds).size !== positionIds.length || positionIds.some((id) => !scopePositionIds.has(id))) throw invalid();
        const unrelatedPositions = (Array.isArray(member.positionIds) ? member.positionIds : []).filter((id) => !scopePositionIds.has(id));
        nextPositionIds = [...new Set([...unrelatedPositions, ...positionIds])];
      }

      let nextQualifications;
      if (qualificationChanges !== undefined) {
        const currentQualifications = Array.isArray(member.qualifications) ? member.qualifications : [];
        const scopedIds = new Set(existingScopeQualifications.map(({ qualificationId }) => qualificationId));
        const changedIds = new Set();
        const replacements = [];
        for (const change of qualificationChanges) {
          if (!isRecord(change) || !new Set(["upsert", "remove"]).has(change.action) ||
              (change.qualificationId !== undefined && !safeId(change.qualificationId, 160))) throw invalid();
          if (change.action === "remove" && !safeId(change.qualificationId, 160)) throw invalid();
          const existing = change.qualificationId
            ? currentQualifications.find((item) => item.qualificationId === change.qualificationId) : null;
          if (change.action === "remove") {
            if (Object.keys(change).some((key) => !["action", "qualificationId"].includes(key)) || !scopedIds.has(change.qualificationId)) throw denied();
            changedIds.add(change.qualificationId);
            continue;
          }
          const allowedKeys = new Set(["action", "qualificationId", "areaId", "levelId", "status", "completedAt", "expiresAt"]);
          const areaId = change.areaId ?? existing?.areaId;
          if (Object.keys(change).some((key) => !allowedKeys.has(key)) || !safeId(areaId, 160) ||
              (existing && !scopedIds.has(change.qualificationId)) || changedIds.has(change.qualificationId)) throw denied();
          const area = projection.areas[areaId];
          if (!qualificationAreaMatchesScope(area, normalized.scope)) throw denied();
          if (area.categoryId && (!context.directory.categories[area.categoryId] || context.directory.categories[area.categoryId].teamId !== teamId)) throw denied();
          if (area.positionId && (!context.directory.positions[area.positionId] || context.directory.positions[area.positionId].teamId !== teamId)) throw denied();
          const id = change.qualificationId || `member_qualification_${randomUUID().replaceAll("-", "")}`;
          if (currentQualifications.some((item) => item.qualificationId === id) && !scopedIds.has(id)) throw denied();
          const prior = existing || {};
          const status = change.status ?? prior.status ?? "in_training";
          if (!new Set(["in_training", "completed", "expired"]).has(status) ||
              !validDate(change.completedAt ?? prior.completedAt) || !validDate(change.expiresAt ?? prior.expiresAt)) throw invalid();
          const levelId = change.levelId === undefined ? prior.levelId : change.levelId;
          if (levelId !== undefined && levelId !== null && levelId !== "") {
            if (!safeId(levelId, 160)) throw invalid();
            const levelSnapshot = await transaction.get(db.collection(LEVEL_COLLECTION).doc(levelId));
            const level = levelSnapshot.exists ? levelSnapshot.data() : null;
            if (!level || level.churchId !== churchId || level.areaId !== areaId || !isActive(level)) throw denied();
          }
          const normalizedQualification = {
            ...prior,
            qualificationId: id,
            areaId,
            ...(levelId ? { levelId } : {}),
            teamId,
            status,
            ...(change.completedAt ?? prior.completedAt ? { completedAt: change.completedAt ?? prior.completedAt } : {}),
            ...(change.expiresAt ?? prior.expiresAt ? { expiresAt: change.expiresAt ?? prior.expiresAt } : {}),
          };
          if (!levelId) delete normalizedQualification.levelId;
          changedIds.add(id);
          replacements.push(normalizedQualification);
        }
        const unrelatedQualifications = currentQualifications.filter((item) => !scopedIds.has(item.qualificationId));
        const untouchedScopedQualifications = existingScopeQualifications.filter((item) => !changedIds.has(item.qualificationId));
        nextQualifications = [...unrelatedQualifications, ...untouchedScopedQualifications, ...replacements];
      }

      const next = {
        ...(nextPositionIds !== undefined ? { positionIds: nextPositionIds } : {}),
        ...(nextQualifications !== undefined ? { qualifications: nextQualifications } : {}),
        teamLeadershipRevision: (Number.isSafeInteger(member.teamLeadershipRevision) ? member.teamLeadershipRevision : 0) + 1,
        updatedAt: new Date(clock()).toISOString(),
        updatedByUid: actorUserId,
      };
      const sizeCheck = { ...member, ...next };
      if (Buffer.byteLength(JSON.stringify(sizeCheck), "utf8") > MAX_SCOPED_MEMBERSHIP_BYTES) throw invalid();
      const finalPositions = nextPositionIds === undefined ? existingScopePositions : nextPositionIds.filter((id) => scopePositionIds.has(id));
      const finalQualifications = nextQualifications === undefined ? existingScopeQualifications : nextQualifications.filter((item) => qualificationAreaMatchesScope(projection.areas[item.areaId], normalized.scope));
      const result = {
        status: "committed",
        memberId,
        scope: normalized.scope,
        scopeFingerprint: scopeFingerprintValue({ positions: finalPositions, qualifications: finalQualifications }),
      };
      const now = new Date(clock()).toISOString();
      const auditId = `team_roster_scope_${hash(`${churchId}\0${teamId}\0${memberId}\0${operationId}`).slice(0, 40)}`;
      transaction.update(db.collection(MEMBER_COLLECTION).doc(memberId), next);
      transaction.create(db.collection("securityEvents").doc(auditId), {
        eventId: auditId,
        type: "team_leadership_roster_member_updated",
        churchId,
        userId: actorUserId,
        memberId,
        teamId,
        scopeType: normalized.scope.type,
        scopeId: normalized.scope.id,
        permissionsRevision: membershipPermissionRevision(membership),
        changedPositions: positionIds !== undefined,
        qualificationChangeCount: qualificationChanges?.length || 0,
        operationId,
        operationFingerprint: requestFingerprint,
        createdAt: now,
      });
      transaction.create(receiptRef, { requestFingerprint, actorUserId, result, createdAt: now });
      return result;
    });
  };

  return Object.freeze({ getRoster, updateMember });
};
