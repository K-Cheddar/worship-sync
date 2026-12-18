import { createHash } from "node:crypto";
import { getCapabilityDefinition } from "../shared/authorization/capabilities.js";
import { evaluateCapability } from "../shared/authorization/evaluator.js";
import { resolveMembershipAuthorizationGrants } from "../shared/authorization/membershipState.js";
import { membershipPermissionRevision } from "./authorizationRevisions.js";
import { TEAM_CATEGORY_COLLECTION } from "./teamCategories.js";

export const SCHEDULE_MUTATION_PROTOTYPE_SERVICE_TYPES = "scheduleMutationPrototypeServiceTypes";

const MAX_MUTATION_CELLS = 250;
const MAX_MUTATION_OPERATIONS = 100;
const SHADOW_KINDS = new Set(["shadow", "reverse_shadow"]);
const OPERATION_KINDS = new Set([
  "assign", "remove", "replace", "move", "swap", "shadow", "undo", "redo",
]);

const sha256 = (value) => createHash("sha256").update(String(value)).digest("hex");
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const textId = (value, max = 260) =>
  typeof value === "string" && value.trim().length > 0 && value.trim().length <= max
    ? value.trim()
    : "";

const mutationError = (statusCode, code, message, cellIndexes = []) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  error.cellIndexes = [...new Set(cellIndexes)].filter(Number.isInteger).sort((a, b) => a - b);
  return error;
};

const invalidOperation = (cellIndexes = []) =>
  mutationError(400, "INVALID_OPERATION", "The assignment operation is invalid.", cellIndexes);
const invalidAssignment = (cellIndexes = []) =>
  mutationError(400, "INVALID_ASSIGNMENT", "One or more assignments are not valid.", cellIndexes);
const unauthorized = (cellIndexes = []) =>
  mutationError(403, "UNAUTHORIZED_OPERATION", "This assignment change is outside your current access.", cellIndexes);
const authorizationUnavailable = () =>
  mutationError(503, "AUTHORIZATION_UNAVAILABLE", "Could not verify current access. Try again.");
const resourceChanged = (cellIndexes = []) =>
  mutationError(409, "RESOURCE_CHANGED", "The schedule or one of its resources changed. Refresh and try again.", cellIndexes);
const staleCell = (cellIndexes = []) =>
  mutationError(409, "STALE_CELL_CONFLICT", "One or more assignment cells changed. Refresh and try again.", cellIndexes);
const operationIdReused = () =>
  mutationError(409, "OPERATION_ID_REUSED", "This operation ID was already used for a different request.");

const normalizeInputCell = (value, cellIndex) => {
  if (value === null || value === "") return { primaryMemberId: "", shadows: [] };
  if (typeof value === "string") {
    const primaryMemberId = textId(value, 160);
    if (!primaryMemberId) throw invalidOperation([cellIndex]);
    return { primaryMemberId, shadows: [] };
  }
  if (!isRecord(value) || Object.keys(value).some((key) => !["primaryMemberId", "shadows"].includes(key))) {
    throw invalidOperation([cellIndex]);
  }
  const primaryMemberId = value.primaryMemberId === undefined ? "" : textId(value.primaryMemberId, 160);
  if (value.primaryMemberId !== undefined && !primaryMemberId) throw invalidOperation([cellIndex]);
  if (value.shadows !== undefined && (!Array.isArray(value.shadows) || value.shadows.length > 20)) {
    throw invalidOperation([cellIndex]);
  }
  const shadows = (value.shadows || []).map((shadow) => {
    if (!isRecord(shadow) || Object.keys(shadow).some((key) => !["memberId", "kind"].includes(key))) {
      throw invalidOperation([cellIndex]);
    }
    const memberId = textId(shadow.memberId, 160);
    if (!memberId || !SHADOW_KINDS.has(shadow.kind)) throw invalidOperation([cellIndex]);
    return { memberId, kind: shadow.kind };
  }).sort((a, b) => a.memberId.localeCompare(b.memberId) || a.kind.localeCompare(b.kind));
  const ids = [primaryMemberId, ...shadows.map((shadow) => shadow.memberId)].filter(Boolean);
  if (new Set(ids).size !== ids.length) throw invalidOperation([cellIndex]);
  return { primaryMemberId, shadows };
};

const cellHasMembers = (cell) => Boolean(cell.primaryMemberId || cell.shadows.length);
const canonicalCell = (cell) => cellHasMembers(cell)
  ? JSON.stringify({
      primaryMemberId: cell.primaryMemberId,
      shadows: cell.shadows,
    })
  : "";
const sameCell = (first, second) => canonicalCell(first) === canonicalCell(second);
const sameShadows = (first, second) => JSON.stringify(first.shadows) === JSON.stringify(second.shadows);

const validateOperationShape = (kind, changes) => {
  const [first, second] = changes;
  if (kind === "assign") {
    if (changes.some(({ expected, next }) => expected.primaryMemberId || !next.primaryMemberId ||
        next.shadows.length !== expected.shadows.length || !sameShadows(expected, next))) {
      throw invalidOperation(changes.map(({ index }) => index));
    }
  } else if (kind === "remove") {
    if (changes.some(({ expected, next }) => !cellHasMembers(expected) || cellHasMembers(next))) {
      throw invalidOperation(changes.map(({ index }) => index));
    }
  } else if (kind === "replace") {
    if (changes.some(({ expected, next }) => !expected.primaryMemberId || !next.primaryMemberId ||
        expected.primaryMemberId === next.primaryMemberId || !sameShadows(expected, next))) {
      throw invalidOperation(changes.map(({ index }) => index));
    }
  } else if (kind === "move") {
    if (changes.length !== 2 || !first.expected.primaryMemberId || first.next.primaryMemberId ||
        !sameShadows(first.expected, first.next) || cellHasMembers(second.expected) ||
        second.next.primaryMemberId !== first.expected.primaryMemberId || second.next.shadows.length) {
      throw invalidOperation(changes.map(({ index }) => index));
    }
  } else if (kind === "swap") {
    if (changes.length !== 2 || !first.expected.primaryMemberId || !second.expected.primaryMemberId ||
        first.expected.primaryMemberId === second.expected.primaryMemberId ||
        first.next.primaryMemberId !== second.expected.primaryMemberId ||
        second.next.primaryMemberId !== first.expected.primaryMemberId ||
        !sameShadows(first.expected, first.next) || !sameShadows(second.expected, second.next)) {
      throw invalidOperation(changes.map(({ index }) => index));
    }
  } else if (kind === "shadow") {
    if (changes.some(({ expected, next }) => expected.primaryMemberId !== next.primaryMemberId ||
        sameShadows(expected, next))) {
      throw invalidOperation(changes.map(({ index }) => index));
    }
  } else if (!new Set(["undo", "redo"]).has(kind)) {
    throw invalidOperation(changes.map(({ index }) => index));
  }
  if (changes.some(({ expected, next }) => sameCell(expected, next))) {
    throw invalidOperation(changes.map(({ index }) => index));
  }
};

const normalizeMutationEnvelope = (body, scheduleId, churchId, actor, parseScheduleSlotKey) => {
  if (!isRecord(body) || Object.keys(body).some((key) => ![
    "operationId", "operations", "allowBlockout", "allowRecurringAvailability",
    "confirmedOccurrenceConflictFingerprint",
  ].includes(key))) throw invalidOperation();
  const operationId = textId(body.operationId, 100);
  if (!operationId || !/^[A-Za-z0-9_-]{1,100}$/.test(operationId)) throw invalidOperation();
  if (!Array.isArray(body.operations) || body.operations.length < 1 || body.operations.length > MAX_MUTATION_OPERATIONS) {
    throw invalidOperation();
  }
  if ((body.allowBlockout !== undefined && typeof body.allowBlockout !== "boolean") ||
      (body.allowRecurringAvailability !== undefined && typeof body.allowRecurringAvailability !== "boolean") ||
      (body.confirmedOccurrenceConflictFingerprint !== undefined &&
        (typeof body.confirmedOccurrenceConflictFingerprint !== "string" || body.confirmedOccurrenceConflictFingerprint.length > 160))) {
    throw invalidOperation();
  }

  const allChanges = [];
  const operations = body.operations.map((rawOperation, operationIndex) => {
    if (!isRecord(rawOperation) || Object.keys(rawOperation).some((key) => !["kind", "changes"].includes(key)) ||
        !OPERATION_KINDS.has(rawOperation.kind) || !Array.isArray(rawOperation.changes) || rawOperation.changes.length < 1) {
      throw invalidOperation();
    }
    const changes = rawOperation.changes.map((rawChange) => {
      const index = allChanges.length;
      if (index >= MAX_MUTATION_CELLS || !isRecord(rawChange) || Object.keys(rawChange).some((key) =>
        !["occurrenceId", "positionSlotKey", "expectedCell", "nextCell"].includes(key)) ||
        !hasOwn(rawChange, "expectedCell") || !hasOwn(rawChange, "nextCell")) {
        throw invalidOperation(index < MAX_MUTATION_CELLS ? [index] : []);
      }
      const occurrenceId = textId(rawChange.occurrenceId, 260);
      const positionSlotKey = textId(rawChange.positionSlotKey, 260);
      const slot = positionSlotKey ? parseScheduleSlotKey(positionSlotKey) : null;
      if (!occurrenceId || !slot || positionSlotKey !== `${slot.positionId}::${slot.slot}`) {
        throw invalidOperation([index]);
      }
      const change = {
        index,
        operationIndex,
        kind: rawOperation.kind,
        occurrenceId,
        positionSlotKey,
        slot,
        expected: normalizeInputCell(rawChange.expectedCell, index),
        next: normalizeInputCell(rawChange.nextCell, index),
      };
      allChanges.push(change);
      return change;
    });
    validateOperationShape(rawOperation.kind, changes);
    return { kind: rawOperation.kind, changes };
  });
  const seen = new Set();
  for (const change of allChanges) {
    const key = `${change.occurrenceId}\u0000${change.positionSlotKey}`;
    if (seen.has(key)) throw invalidOperation([change.index]);
    seen.add(key);
  }

  const allowBlockout = body.allowBlockout === true;
  const allowRecurringAvailability = body.allowRecurringAvailability === true;
  const confirmedFingerprint = body.confirmedOccurrenceConflictFingerprint || "";
  const fingerprint = sha256(JSON.stringify({
    churchId,
    scheduleId,
    userId: actor.userId,
    membershipId: actor.membershipId,
    operationId,
    operations: operations.map(({ kind, changes }) => ({
      kind,
      changes: changes.map(({ occurrenceId, positionSlotKey, expected, next }) => ({
        occurrenceId,
        positionSlotKey,
        expected: canonicalCell(expected),
        next: canonicalCell(next),
      })),
    })),
    allowBlockout,
    allowRecurringAvailability,
    confirmedFingerprint,
  }));
  const auditDocumentId = `schedule_mutation_${sha256(`${churchId}\u0000${scheduleId}\u0000${operationId}`).slice(0, 48)}`;
  return {
    operationId,
    operations,
    changes: allChanges,
    allowBlockout,
    allowRecurringAvailability,
    confirmedFingerprint,
    fingerprint,
    auditDocumentId,
  };
};

const occurrenceMapFor = (schedule) => {
  const occurrences = Array.isArray(schedule.occurrences) ? schedule.occurrences : [];
  const byId = new Map(occurrences
    .filter((item) => textId(item?.occurrenceId, 260))
    .map((item) => [item.occurrenceId, item]));
  if (byId.size === 0 && Array.isArray(schedule.serviceIds)) {
    schedule.serviceIds.forEach((serviceId) => {
      const id = textId(serviceId, 160);
      if (id) byId.set(id, { occurrenceId: id, serviceId: id });
    });
  }
  return byId;
};

const isActive = (entity) => Boolean(entity) &&
  entity.status !== "archived" && entity.status !== "deleted" && entity.status !== "inactive" && entity.status !== "removed" &&
  !entity.archivedAt && !entity.deletedAt && entity.active !== false;

const scopeChainFor = ({ churchId, teamId, categoryId, positionId }) => [
  { type: "church", id: churchId },
  { type: "team", id: teamId },
  ...(categoryId ? [{ type: "category", id: categoryId }] : []),
  { type: "position", id: positionId },
];

const relevantGrantsFor = ({ grants, capability, chain }) => {
  const definition = getCapabilityDefinition(capability);
  if (!definition) return [];
  return grants.filter((grant) => {
    if (!isRecord(grant) || !isRecord(grant.scope)) return false;
    if (grant.capability === "church.admin") {
      return grant.scope.type === "church" && chain[0].id === grant.scope.id;
    }
    if (grant.capability !== capability) return false;
    return chain.some((entry) => entry.type === grant.scope.type && entry.id === grant.scope.id);
  });
};

const capabilitiesForChange = (change) => {
  const before = cellHasMembers(change.expected);
  const after = cellHasMembers(change.next);
  const assignmentCapability = !before && after
    ? "teams.schedule.assignments.create"
    : before && !after
      ? "teams.schedule.assignments.remove"
      : "teams.schedule.assignments.edit";
  const result = [assignmentCapability];
  if (!sameShadows(change.expected, change.next)) result.push("teams.shadows.manage");
  return result;
};

const assignmentTokens = (cell) => [
  ...(cell.primaryMemberId ? [{ memberId: cell.primaryMemberId, kind: "primary" }] : []),
  ...cell.shadows.map(({ memberId, kind }) => ({ memberId, kind })),
];

const serviceDateFor = (occurrence) => {
  const explicit = textId(occurrence?.serviceDate, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(explicit)) return explicit;
  const startsAt = typeof occurrence?.startsAt === "string" ? occurrence.startsAt : "";
  return /^\d{4}-\d{2}-\d{2}/.test(startsAt) ? startsAt.slice(0, 10) : "";
};

const validateStoredSlot = (schedule, occurrence, change) => {
  const requirements = Array.isArray(occurrence?.positionRequirements)
    ? occurrence.positionRequirements.filter((item) => isRecord(item))
    : [];
  const hasRequirementSnapshot = requirements.length > 0;
  const requirement = requirements.find((item) => item.positionId === change.slot.positionId);
  const requiredCount = requirement
    ? Math.max(0, Math.floor(Number(requirement.count) || 0))
    : hasRequirementSnapshot ? 0 : 1;
  const additional = schedule.additionalPositionSlots?.[change.occurrenceId] ||
    schedule.optionalPositionSlots?.[change.occurrenceId] || [];
  if (change.slot.slot >= requiredCount && !additional.includes(change.positionSlotKey)) {
    throw invalidAssignment([change.index]);
  }
};

const readEntity = async (transaction, collection, id) => {
  const snapshot = await transaction.get(collection.doc(id));
  return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
};

/**
 * Execute one scoped schedule patch using the Firestore transaction itself as
 * the authorization and current-state boundary. The handler supplies the same
 * assignment, conflict, availability, and response helpers used by existing
 * schedule paths.
 */
export const createScopedScheduleMutationExecutor = ({
  COLLECTIONS,
  requireFirestore,
  normalizeScheduleAssignmentCell,
  serializeScheduleAssignmentCell,
  scheduleAssignmentCellsEqual,
  parseScheduleSlotKey,
  isMemberBlockedOutForService,
  isMemberAvailableDuringServiceWeek,
  listScheduleConflictCandidates,
  assertNoCrossTeamScheduleAssignmentConflicts,
  assertNoDuplicateScheduleMembersForService,
  prunedResponsesForAssignments,
  assertCurrentAuthority,
  nowIso,
}) => {
  const canonicalStoredCell = (value) => {
    const normalized = normalizeScheduleAssignmentCell(value);
    const shadows = [...normalized.shadows].sort((a, b) =>
      a.memberId.localeCompare(b.memberId) || a.kind.localeCompare(b.kind));
    const normalizedCell = { primaryMemberId: normalized.primaryMemberId, shadows };
    return serializeScheduleAssignmentCell(normalizedCell);
  };
  const getEntityRef = (db, collection, id) => db.collection(collection).doc(id);

  return async ({ churchId, scheduleId, actor, body }) => {
    const db = requireFirestore?.();
    const normalizedChurchId = textId(churchId, 128);
    const normalizedScheduleId = textId(scheduleId, 160);
    const userId = textId(actor?.userId, 160);
    const membershipId = textId(actor?.membershipId, 200);
    if (!db?.runTransaction || !normalizedChurchId || !normalizedScheduleId || !userId || !membershipId) {
      throw authorizationUnavailable();
    }
    const envelope = normalizeMutationEnvelope(body, normalizedScheduleId, normalizedChurchId, {
      userId,
      membershipId,
    }, parseScheduleSlotKey);

    let attempts = 0;
    let readsTotal = 0;
    let lastAttemptReads = 0;
    let queriesTotal = 0;
    let lastAttemptQueries = 0;
    let lastAttemptWrites = 0;
    let result;
    try {
      result = await db.runTransaction(async (rawTransaction) => {
      attempts += 1;
      let attemptReads = 0;
      let attemptQueries = 0;
      let attemptWrites = 0;
      const transaction = {
        get: async (target) => {
          const snapshot = await rawTransaction.get(target);
          const isQuerySnapshot = Array.isArray(snapshot?.docs);
          const count = isQuerySnapshot ? snapshot.docs.length : 1;
          if (isQuerySnapshot) {
            attemptQueries += 1;
            queriesTotal += 1;
          }
          attemptReads += count;
          readsTotal += count;
          return snapshot;
        },
        update: (...args) => { attemptWrites += 1; return rawTransaction.update(...args); },
        create: (...args) => { attemptWrites += 1; return rawTransaction.create(...args); },
        set: (...args) => { attemptWrites += 1; return rawTransaction.set(...args); },
        delete: (...args) => { attemptWrites += 1; return rawTransaction.delete(...args); },
      };
      const recordAttemptMetrics = () => {
        lastAttemptReads = attemptReads;
        lastAttemptQueries = attemptQueries;
        lastAttemptWrites = attemptWrites;
      };
      try {
        const scheduleRef = getEntityRef(db, COLLECTIONS.teamSchedules, normalizedScheduleId);
        const membershipRef = getEntityRef(db, COLLECTIONS.memberships, membershipId);
        const churchRef = getEntityRef(db, COLLECTIONS.churches, normalizedChurchId);
        const auditRef = getEntityRef(db, COLLECTIONS.securityEvents, envelope.auditDocumentId);
        const [scheduleSnapshot, membershipSnapshot, churchSnapshot, auditSnapshot] = await Promise.all([
          transaction.get(scheduleRef),
          transaction.get(membershipRef),
          transaction.get(churchRef),
          transaction.get(auditRef),
        ]);
        if (!scheduleSnapshot.exists || !churchSnapshot.exists) throw resourceChanged();
        const schedule = { scheduleId: scheduleSnapshot.id, ...scheduleSnapshot.data() };
        const currentChurch = { churchId: churchSnapshot.id, ...churchSnapshot.data() };
        if (schedule.churchId !== normalizedChurchId || !isActive(schedule) || !isActive(currentChurch)) {
          throw resourceChanged();
        }
        const currentMembership = membershipSnapshot.exists ? membershipSnapshot.data() : null;
        if (!currentMembership || currentMembership.status !== "active" ||
            currentMembership.churchId !== normalizedChurchId || currentMembership.userId !== userId) {
          throw unauthorized();
        }
        if (typeof assertCurrentAuthority !== "function") throw authorizationUnavailable();
        await assertCurrentAuthority({
          transaction,
          db,
          currentMembership,
          churchId: normalizedChurchId,
          userId,
          membershipId,
          securityContext: actor?.securityContext,
        });
        if (currentMembership.permissionsRevision != null &&
            (!Number.isSafeInteger(currentMembership.permissionsRevision) || currentMembership.permissionsRevision < 1)) {
          throw authorizationUnavailable();
        }
        if (currentMembership.authorizationGrants != null && !Array.isArray(currentMembership.authorizationGrants)) {
          throw authorizationUnavailable();
        }
        const permissionRevision = membershipPermissionRevision(currentMembership);
        const teamId = textId(schedule.teamId, 160);
        if (!teamId) throw resourceChanged();
        const occurrences = occurrenceMapFor(schedule);
        const targetOccurrences = new Map();
        for (const change of envelope.changes) {
          const occurrence = occurrences.get(change.occurrenceId);
          if (!occurrence) throw resourceChanged([change.index]);
          targetOccurrences.set(change.occurrenceId, occurrence);
        }

        const positionIds = [...new Set(envelope.changes.map(({ slot }) => slot.positionId))];
        const serviceTypeIds = [...new Set([...targetOccurrences.values()]
          .map((occurrence) => textId(occurrence?.serviceTypeId, 160)).filter(Boolean))];
        const [team, positions, targetServiceTypes] = await Promise.all([
          readEntity(transaction, db.collection(COLLECTIONS.teams), teamId),
          Promise.all(positionIds.map((id) => readEntity(transaction, db.collection(COLLECTIONS.teamPositions), id))),
          Promise.all(serviceTypeIds.map((id) => readEntity(transaction, db.collection(SCHEDULE_MUTATION_PROTOTYPE_SERVICE_TYPES), id))),
        ]);
        if (!team || team.churchId !== normalizedChurchId || !isActive(team)) throw resourceChanged();
        const positionById = new Map(positions.filter(Boolean).map((position) => [position.id, position]));
        const positionRows = positionIds.map((id) => positionById.get(id));
        if (positionRows.some((position) => !position || !isActive(position) ||
            position.churchId !== normalizedChurchId || position.teamId !== teamId)) {
          throw resourceChanged(envelope.changes.filter(({ slot }) =>
            !positionById.has(slot.positionId)).map(({ index }) => index));
        }
        const categoryIds = [...new Set(positionRows.map((position) => {
          if (position.categoryId == null) return "";
          const categoryId = textId(position.categoryId, 160);
          if (!categoryId) throw resourceChanged();
          return categoryId;
        }).filter(Boolean))];
        const categories = await Promise.all(categoryIds.map((id) =>
          readEntity(transaction, db.collection(TEAM_CATEGORY_COLLECTION), id)));
        const categoryById = new Map(categories.filter(Boolean).map((category) => [category.id, category]));
        if (categories.some((category) => !category || !isActive(category) || category.churchId !== normalizedChurchId || category.teamId !== teamId)) {
          throw resourceChanged();
        }
        const serviceTypeById = new Map(targetServiceTypes.filter(Boolean).map((serviceType) => [serviceType.id, serviceType]));
        if (serviceTypeIds.some((id) => {
          const serviceType = serviceTypeById.get(id);
          return !serviceType || !isActive(serviceType) || serviceType.churchId !== normalizedChurchId;
        })) throw resourceChanged();

        const selectedGrantSource = resolveMembershipAuthorizationGrants({
          membership: currentMembership,
          legacyPrincipal: {
            type: "human",
            churchId: normalizedChurchId,
            role: currentMembership.role,
            permissions: currentMembership.permissions || {},
            controllerAccess: currentMembership.controllerAccess ?? currentMembership.appAccess,
            volunteerId: currentMembership.volunteerId,
          },
        });
        if (!selectedGrantSource.valid) throw authorizationUnavailable();
        const effectiveGrants = selectedGrantSource.grants;
        const cellContexts = envelope.changes.map((change) => {
          const position = positionById.get(change.slot.positionId);
          const occurrence = targetOccurrences.get(change.occurrenceId);
          validateStoredSlot(schedule, occurrence, change);
          const categoryId = position.categoryId || "";
          const serviceTypeId = textId(occurrence.serviceTypeId, 160);
          return {
            change,
            occurrence,
            position,
            category: categoryId ? categoryById.get(categoryId) : null,
            serviceType: serviceTypeId ? serviceTypeById.get(serviceTypeId) : null,
            serviceTypeId,
            resource: {
              churchId: normalizedChurchId,
              teamId,
              ...(categoryId ? { categoryId } : {}),
              positionId: position.id,
              ...(serviceTypeId ? { serviceTypeId } : {}),
              scope: { type: "position", id: position.id },
            },
          };
        });

        const grantCandidatesByCell = cellContexts.map(({ change, position }) => {
          const chain = scopeChainFor({
            churchId: normalizedChurchId,
            teamId,
            categoryId: position.categoryId || "",
            positionId: position.id,
          });
          return capabilitiesForChange(change).map((capability) => ({
            capability,
            grants: relevantGrantsFor({ grants: effectiveGrants, capability, chain }),
          }));
        });
        const requiredServiceTypeIds = new Set();
        grantCandidatesByCell.flat().forEach(({ grants }) => grants.forEach((grant) => {
          const restricted = grant?.restrictions?.serviceTypeIds;
          if (Array.isArray(restricted)) restricted.forEach((id) => {
            const normalizedId = textId(id, 160);
            if (normalizedId) requiredServiceTypeIds.add(normalizedId);
          });
        }));
        const missingRestrictionTypeIds = [...requiredServiceTypeIds]
          .filter((id) => !serviceTypeById.has(id));
        if (missingRestrictionTypeIds.length) {
          const fetched = await Promise.all(missingRestrictionTypeIds.map((id) =>
            readEntity(transaction, db.collection(SCHEDULE_MUTATION_PROTOTYPE_SERVICE_TYPES), id)));
          fetched.forEach((serviceType) => {
            if (serviceType) serviceTypeById.set(serviceType.id, serviceType);
          });
        }
        const allServiceTypeIds = new Set([...serviceTypeIds, ...requiredServiceTypeIds]);
        const serviceTypes = Object.fromEntries([...allServiceTypeIds]
          .filter((id) => serviceTypeById.has(id))
          .map((id) => [id, serviceTypeById.get(id)]));
        const ownership = {
          churches: { [normalizedChurchId]: currentChurch },
          teams: { [teamId]: team },
          categories: Object.fromEntries([...categoryById]),
          positions: Object.fromEntries([...positionById]),
          serviceTypes,
        };
        const principal = {
          type: "human",
          authenticated: true,
          credentialActive: true,
          churchId: normalizedChurchId,
          userId,
          membership: {
            membershipId,
            churchId: currentMembership.churchId,
            active: currentMembership.status === "active",
          },
        };

        const deniedIndexes = [];
        let authorizationIndeterminate = false;
        cellContexts.forEach((context, cellIndex) => {
          const { change, resource } = context;
          for (const candidate of grantCandidatesByCell[cellIndex]) {
            const decision = evaluateCapability({
              principal: { ...principal, grants: candidate.grants },
              capability: candidate.capability,
              churchId: normalizedChurchId,
              resource,
              ownership,
              now: Date.now(),
            });
            if (decision.status === "indeterminate") authorizationIndeterminate = true;
            if (decision.status !== "allow") deniedIndexes.push(change.index);
          }
        });
        if (authorizationIndeterminate) throw authorizationUnavailable();
        if (deniedIndexes.length) throw unauthorized(deniedIndexes);

        if (auditSnapshot.exists) {
          const existingReceipt = auditSnapshot.data();
          if (existingReceipt.operationFingerprint !== envelope.fingerprint ||
              existingReceipt.userId !== userId || existingReceipt.membershipId !== membershipId ||
              existingReceipt.scheduleId !== normalizedScheduleId || existingReceipt.churchId !== normalizedChurchId) {
            throw operationIdReused();
          }
          recordAttemptMetrics();
          return {
            success: true,
            status: "replayed",
            operationId: envelope.operationId,
            changedCellCount: envelope.changes.length,
            membershipRevision: permissionRevision,
          };
        }

        const assignments = JSON.parse(JSON.stringify(schedule.assignments || {}));
        const staleIndexes = [];
        for (const change of envelope.changes) {
          const currentCell = canonicalStoredCell(assignments[change.occurrenceId]?.[change.positionSlotKey]);
          if (!scheduleAssignmentCellsEqual(currentCell, serializeScheduleAssignmentCell(change.expected))) {
            staleIndexes.push(change.index);
          }
        }
        if (staleIndexes.length) throw staleCell(staleIndexes);

        const introducedMemberIds = new Set();
        const targetMemberIdsByOccurrence = {};
        const targetCellKeysByOccurrence = {};
        const targetOccurrenceIds = [...new Set(envelope.changes.map(({ occurrenceId }) => occurrenceId))];
        const targetTokensByCell = cellContexts.map(({ change }) => {
          const currentRaw = assignments[change.occurrenceId]?.[change.positionSlotKey];
          const current = normalizeScheduleAssignmentCell(currentRaw);
          const previousTokens = new Set(assignmentTokens({
            primaryMemberId: current.primaryMemberId,
            shadows: current.shadows,
          }).map(({ memberId, kind }) => `${memberId}\u0000${kind}`));
          const nextTokens = assignmentTokens(change.next);
          return nextTokens.filter(({ memberId, kind }) => !previousTokens.has(`${memberId}\u0000${kind}`));
        });
        const memberIdsToRead = [...new Set(targetTokensByCell.flat().map(({ memberId }) => memberId))];
        const members = await Promise.all(memberIdsToRead.map((id) =>
          readEntity(transaction, db.collection(COLLECTIONS.teamRosterMembers), id)));
        const memberById = new Map(members.filter(Boolean).map((member) => [member.id, member]));
        const invalidMemberIndexes = [];
        cellContexts.forEach(({ change, occurrence, position }, cellIndex) => {
          targetCellKeysByOccurrence[change.occurrenceId] ||= [];
          targetCellKeysByOccurrence[change.occurrenceId].push(change.positionSlotKey);
          const serviceDate = serviceDateFor(occurrence);
          for (const token of targetTokensByCell[cellIndex]) {
            const member = memberById.get(token.memberId);
            if (!member || member.churchId !== normalizedChurchId || !isActive(member) ||
                !(Array.isArray(team.memberIds) && team.memberIds.includes(token.memberId))) {
              invalidMemberIndexes.push(change.index);
              continue;
            }
            if ((token.kind === "primary" || token.kind === "reverse_shadow") &&
                !(Array.isArray(member.positionIds) && member.positionIds.includes(position.id))) {
              invalidMemberIndexes.push(change.index);
              continue;
            }
            if (!envelope.allowBlockout && isMemberBlockedOutForService(member, { date: serviceDate })) {
              invalidMemberIndexes.push(change.index);
            }
            if (!envelope.allowRecurringAvailability &&
                !isMemberAvailableDuringServiceWeek(member, { date: serviceDate })) {
              invalidMemberIndexes.push(change.index);
            }
            introducedMemberIds.add(token.memberId);
            targetMemberIdsByOccurrence[change.occurrenceId] ||= new Set();
            targetMemberIdsByOccurrence[change.occurrenceId].add(token.memberId);
          }
        });
        if (invalidMemberIndexes.length) throw invalidAssignment(invalidMemberIndexes);

        for (const change of envelope.changes) {
          const row = { ...(assignments[change.occurrenceId] || {}) };
          const nextValue = serializeScheduleAssignmentCell(change.next);
          if (nextValue) row[change.positionSlotKey] = nextValue;
          else delete row[change.positionSlotKey];
          if (Object.keys(row).length) assignments[change.occurrenceId] = row;
          else delete assignments[change.occurrenceId];
        }

        const duplicateIndexes = [];
        for (const occurrenceId of targetOccurrenceIds) {
          try {
            assertNoDuplicateScheduleMembersForService(assignments[occurrenceId] || {});
          } catch {
            duplicateIndexes.push(...envelope.changes
              .filter((change) => change.occurrenceId === occurrenceId)
              .map(({ index }) => index));
          }
        }
        if (duplicateIndexes.length) throw invalidAssignment(duplicateIndexes);

        if (introducedMemberIds.size) {
          let candidateSchedules;
          try {
            candidateSchedules = await listScheduleConflictCandidates({
              transaction,
              db,
              churchId: normalizedChurchId,
              schedule,
              occurrenceIds: targetOccurrenceIds,
            });
          } catch (error) {
            if ([400, 409].includes(Number(error?.statusCode || error?.status))) {
              throw resourceChanged(envelope.changes.map(({ index }) => index));
            }
            throw mutationError(503, "CONFLICT_LOOKUP_UNAVAILABLE", "Schedule conflicts could not be checked. Try again.");
          }
          try {
            assertNoCrossTeamScheduleAssignmentConflicts({
              schedule,
              assignments,
              schedules: candidateSchedules,
              memberIds: introducedMemberIds,
              confirmedFingerprint: envelope.confirmedFingerprint,
              targetCellKeysByOccurrence,
              targetOccurrenceIds,
              targetMemberIdsByOccurrence: Object.fromEntries(Object.entries(targetMemberIdsByOccurrence)
                .map(([id, memberSet]) => [id, [...memberSet]])),
            });
          } catch (error) {
            if (error?.code === "STALE_CELL_CONFLICT") throw error;
            if (error?.conflictFingerprint || Array.isArray(error?.occurrenceConflicts)) {
              const conflict = mutationError(409, "SCHEDULE_CONFLICT", error.message || "Review the schedule conflicts before continuing.", envelope.changes.map(({ index }) => index));
              conflict.conflictFingerprint = error.conflictFingerprint || "";
              conflict.occurrenceConflicts = error.occurrenceConflicts || [];
              throw conflict;
            }
            throw invalidAssignment(envelope.changes.map(({ index }) => index));
          }
        }

        const updatedAt = nowIso();
        const update = {
          assignments,
          responses: prunedResponsesForAssignments(schedule.responses, assignments),
          updatedAt,
          updatedByUid: userId,
        };
        const operationKinds = [...new Set(envelope.operations.map(({ kind }) => kind))];
        transaction.update(scheduleRef, update);
        transaction.create(auditRef, {
          eventId: envelope.auditDocumentId,
          type: "team_schedule_scoped_mutation_committed",
          createdAt: updatedAt,
          churchId: normalizedChurchId,
          userId,
          membershipId,
          scheduleId: normalizedScheduleId,
          operationId: envelope.operationId,
          operationFingerprint: envelope.fingerprint,
          permissionsRevision: permissionRevision,
          operationKinds,
          cellCount: envelope.changes.length,
        });
        recordAttemptMetrics();
        return {
          success: true,
          status: "applied",
          operationId: envelope.operationId,
          changedCellCount: envelope.changes.length,
          membershipRevision: permissionRevision,
        };
      } catch (error) {
        recordAttemptMetrics();
        throw error;
      }
      });
    } catch (error) {
      if (error && typeof error === "object") {
        error.metrics = {
          attempts,
          totalTransactionReads: readsTotal,
          readsInFinalAttempt: lastAttemptReads,
          totalTransactionQueries: queriesTotal,
          queriesInFinalAttempt: lastAttemptQueries,
          writesInFinalAttempt: lastAttemptWrites,
        };
      }
      throw error;
    }
    return {
      ...result,
      metrics: {
        attempts,
        totalTransactionReads: readsTotal,
        readsInFinalAttempt: lastAttemptReads,
        totalTransactionQueries: queriesTotal,
        queriesInFinalAttempt: lastAttemptQueries,
        writesInFinalAttempt: lastAttemptWrites,
      },
    };
  };
};

export const classifyScopedScheduleMutationError = (error) => {
  if ([
    "INVALID_OPERATION", "INVALID_ASSIGNMENT", "UNAUTHORIZED_OPERATION", "AUTHORIZATION_UNAVAILABLE", "CONFLICT_LOOKUP_UNAVAILABLE", "SCHEDULE_CONFLICT",
    "RESOURCE_CHANGED", "STALE_CELL_CONFLICT", "OPERATION_ID_REUSED",
  ].includes(error?.code)) return error;
  return authorizationUnavailable();
};
