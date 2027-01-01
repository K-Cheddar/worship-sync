import { createHash } from "node:crypto";

export const MAX_TRACKED_SCHEDULE_ASSIGNMENT_CELLS = 400;
export const TEAM_SCHEDULE_CHANGE_BASELINE_VERSION = 2;

const clean = (value) => String(value ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
const sortedStrings = (values) => [...new Set((Array.isArray(values) ? values : [])
  .map((value) => clean(value)).filter(Boolean))].sort((left, right) => left.localeCompare(right));
export const scheduleAssignmentGenerationFor = (memberId, assignmentCreatedAt) => assignmentCreatedAt
  ? createHash("sha256").update(JSON.stringify([memberId, assignmentCreatedAt])).digest("hex")
  : "";

export const teamScheduleChangeBaselineId = (churchId, scheduleId) => createHash("sha256")
  .update(`${String(churchId || "")}\u0000${String(scheduleId || "")}`)
  .digest("hex");

const primaryMemberIdFromCell = (cell) => typeof cell === "string"
  ? clean(cell)
  : clean(cell?.primaryMemberId);

const positionIdFromCellKey = (cellKey) => {
  const value = String(cellKey || "");
  const separator = value.lastIndexOf("::");
  return separator > 0 ? value.slice(0, separator) : value;
};

const normalizeOccurrence = (occurrence) => {
  const occurrenceId = clean(occurrence?.occurrenceId);
  if (!occurrenceId) return null;
  const serviceIds = sortedStrings(occurrence?.serviceIds?.length
    ? occurrence.serviceIds : [occurrence?.serviceId]);
  const serviceId = clean(occurrence?.serviceId) || serviceIds[0] || "";
  return {
    occurrenceId,
    logicalOccurrenceId: clean(occurrence?.logicalOccurrenceId) || occurrenceId,
    serviceId,
    serviceIds,
    groupId: clean(occurrence?.groupId),
    name: clean(occurrence?.name),
    startsAt: clean(occurrence?.startsAt),
    serviceDate: clean(occurrence?.serviceDate),
    cancellationState: clean(occurrence?.cancellationState || occurrence?.status ||
      (occurrence?.cancelledAt || occurrence?.canceledAt || occurrence?.cancelled === true ||
        occurrence?.canceled === true ? "cancelled" : "active")),
    cancellationId: clean(occurrence?.cancellationId || occurrence?.cancellationEventId),
  };
};

const safePositionNames = (positionNames) => Object.fromEntries(
  Object.entries(positionNames instanceof Map ? Object.fromEntries(positionNames) : positionNames || {})
    .map(([id, name]) => [clean(id), clean(name)])
    .filter(([id, name]) => id && name)
    .slice(0, MAX_TRACKED_SCHEDULE_ASSIGNMENT_CELLS),
);

/**
 * Store only the material schedule fields needed to preserve a publication
 * boundary. Contact details and response state are deliberately excluded.
 */
export const createTeamScheduleChangeBaseline = ({
  schedule,
  positionNames = {},
  createdAt,
  source = "publication",
} = {}) => {
  if (!schedule?.churchId || !schedule?.scheduleId || !schedule?.teamId) {
    throw new TypeError("A church, team, and saved schedule are required for a change baseline.");
  }
  const assignmentCellCount = Object.values(schedule.assignments || {})
    .reduce((total, row) => total + Object.keys(row || {}).length, 0);
  const base = {
    baselineVersion: TEAM_SCHEDULE_CHANGE_BASELINE_VERSION,
    churchId: String(schedule.churchId),
    scheduleId: String(schedule.scheduleId),
    teamId: String(schedule.teamId),
    source: source === "legacy_initialization" ? "legacy_initialization" : "publication",
    createdAt: clean(createdAt),
    scheduleRevision: clean(schedule.updatedAt),
  };
  if (assignmentCellCount > MAX_TRACKED_SCHEDULE_ASSIGNMENT_CELLS) {
    return {
      ...base,
      trackingAvailable: false,
      trackingUnavailableReason: "assignment_cell_limit_exceeded",
      assignmentCellCount,
      occurrences: [],
      assignmentSlots: [],
      positionNames: {},
    };
  }
  const occurrencesById = new Map((Array.isArray(schedule.occurrences) ? schedule.occurrences : [])
    .map(normalizeOccurrence).filter(Boolean).map((row) => [row.occurrenceId, row]));
  const normalizedPositionNames = safePositionNames(positionNames);
  const guestsById = new Map((Array.isArray(schedule.guests) ? schedule.guests : [])
    .filter((guest) => clean(guest?.guestId))
    .map((guest) => [clean(guest.guestId), clean(guest.name)]));
  const slots = [];
  for (const [occurrenceId, row] of Object.entries(schedule.assignments || {})) {
    for (const [cellKey, cell] of Object.entries(row || {})) {
      const memberId = primaryMemberIdFromCell(cell);
      if (!memberId) continue;
      const occurrence = occurrencesById.get(occurrenceId) || normalizeOccurrence({ occurrenceId });
      const positionId = positionIdFromCellKey(cellKey);
      const assignmentCreatedAt = clean(schedule.primaryAssignmentCreatedAt?.[occurrenceId]?.[cellKey]);
      slots.push({
        occurrenceId,
        logicalOccurrenceId: occurrence.logicalOccurrenceId,
        serviceId: occurrence.serviceId,
        serviceIds: occurrence.serviceIds,
        groupId: occurrence.groupId,
        serviceName: occurrence.name,
        startsAt: occurrence.startsAt,
        serviceDate: occurrence.serviceDate,
        cancellationState: occurrence.cancellationState,
        cancellationId: occurrence.cancellationId,
        cellKey: String(cellKey),
        positionId,
        ...(normalizedPositionNames[positionId] ? { positionName: normalizedPositionNames[positionId] } : {}),
        memberId,
        assignmentCreatedAt,
        assignmentGeneration: scheduleAssignmentGenerationFor(memberId, assignmentCreatedAt),
        ...(guestsById.has(memberId) ? { guestName: guestsById.get(memberId) } : {}),
      });
    }
  }
  const includedOccurrenceIds = new Set(slots.map((slot) => slot.occurrenceId));
  const occurrences = [...includedOccurrenceIds]
    .map((id) => occurrencesById.get(id) || normalizeOccurrence({ occurrenceId: id }))
    .filter(Boolean)
    .sort((left, right) => left.occurrenceId.localeCompare(right.occurrenceId));
  return {
    ...base,
    trackingAvailable: true,
    assignmentCellCount,
    occurrences,
    assignmentSlots: slots.sort((left, right) => left.occurrenceId.localeCompare(right.occurrenceId) ||
      left.cellKey.localeCompare(right.cellKey) || left.memberId.localeCompare(right.memberId)),
    positionNames: normalizedPositionNames,
  };
};

const occurrenceLineageKey = (occurrence) => {
  const serviceIds = sortedStrings(occurrence?.serviceIds?.length
    ? occurrence.serviceIds : [occurrence?.serviceId]);
  if (occurrence?.groupId) return `group:${clean(occurrence.groupId)}:${JSON.stringify(serviceIds)}`;
  if (serviceIds.length > 1) return "";
  return serviceIds.length === 1 ? `service:${serviceIds[0]}` : "";
};

const countBy = (rows, keyFor) => {
  const result = new Map();
  rows.forEach((row) => {
    const key = keyFor(row);
    if (key) result.set(key, (result.get(key) || 0) + 1);
  });
  return result;
};

const matchOccurrences = (beforeOccurrences, afterOccurrences) => {
  const afterByLogical = new Map();
  afterOccurrences.forEach((occurrence) => {
    const key = occurrence.logicalOccurrenceId || occurrence.occurrenceId;
    const values = afterByLogical.get(key) || [];
    values.push(occurrence);
    afterByLogical.set(key, values);
  });
  const matchedBefore = new Set();
  const matchedAfter = new Set();
  const beforeToAfter = new Map();
  const afterToBefore = new Map();
  for (const before of beforeOccurrences) {
    const key = before.logicalOccurrenceId || before.occurrenceId;
    const matches = afterByLogical.get(key) || [];
    if (matches.length !== 1 || matchedAfter.has(matches[0].occurrenceId)) continue;
    matchedBefore.add(before.occurrenceId);
    matchedAfter.add(matches[0].occurrenceId);
    beforeToAfter.set(before.occurrenceId, matches[0].occurrenceId);
    afterToBefore.set(matches[0].occurrenceId, before.occurrenceId);
  }

  const unmatchedBefore = beforeOccurrences.filter((row) => !matchedBefore.has(row.occurrenceId));
  const unmatchedAfter = afterOccurrences.filter((row) => !matchedAfter.has(row.occurrenceId));
  const beforeCounts = countBy(unmatchedBefore, occurrenceLineageKey);
  const afterCounts = countBy(unmatchedAfter, occurrenceLineageKey);
  const afterByLineage = new Map(unmatchedAfter.map((row) => [occurrenceLineageKey(row), row])
    .filter(([key]) => key && afterCounts.get(key) === 1));
  for (const before of unmatchedBefore) {
    const key = occurrenceLineageKey(before);
    const after = key && beforeCounts.get(key) === 1 && afterCounts.get(key) === 1
      ? afterByLineage.get(key) : null;
    if (!after) continue;
    matchedBefore.add(before.occurrenceId);
    matchedAfter.add(after.occurrenceId);
    beforeToAfter.set(before.occurrenceId, after.occurrenceId);
    afterToBefore.set(after.occurrenceId, before.occurrenceId);
  }
  return { beforeToAfter, afterToBefore, matchedBefore, matchedAfter };
};

const slotKey = (occurrenceId, cellKey) => JSON.stringify([occurrenceId, cellKey]);
const affectedMemberIdsFor = (before, after) => [...new Set([before?.memberId, after?.memberId].filter(Boolean))].sort();

const stableValue = (value) => {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
  }
  return value;
};

const assignmentIdentityForChange = (slot) => slot ? [
  clean(slot.memberId), clean(slot.logicalOccurrenceId), clean(slot.occurrenceId),
  String(slot.cellKey || ""), clean(slot.positionId), clean(slot.assignmentGeneration),
] : null;

const assignmentContentForChange = (slot) => slot ? {
  memberId: clean(slot.memberId),
  assignmentGeneration: clean(slot.assignmentGeneration),
  assignmentCreatedAt: clean(slot.assignmentCreatedAt),
  occurrenceId: clean(slot.occurrenceId),
  logicalOccurrenceId: clean(slot.logicalOccurrenceId),
  cellKey: String(slot.cellKey || ""),
  positionId: clean(slot.positionId),
  positionName: clean(slot.positionName),
  serviceName: clean(slot.serviceName),
  serviceDate: clean(slot.serviceDate),
  startsAt: clean(slot.startsAt),
  serviceId: clean(slot.serviceId),
  serviceIds: sortedStrings(slot.serviceIds),
  groupId: clean(slot.groupId),
  cancellationState: clean(slot.cancellationState || "active"),
  guestName: clean(slot.guestName),
} : null;

const occurrenceContentForChange = (occurrence) => occurrence ? {
  occurrenceId: clean(occurrence.occurrenceId),
  logicalOccurrenceId: clean(occurrence.logicalOccurrenceId),
  serviceId: clean(occurrence.serviceId),
  serviceIds: sortedStrings(occurrence.serviceIds?.length ? occurrence.serviceIds : [occurrence.serviceId]),
  groupId: clean(occurrence.groupId),
  name: clean(occurrence.name),
  serviceDate: clean(occurrence.serviceDate),
  startsAt: clean(occurrence.startsAt),
  cancellationState: clean(occurrence.cancellationState || "active"),
  cancellationId: clean(occurrence.cancellationId),
} : null;

const changePurposeFor = (category) => ({
  assignment_added: "initial_assignment",
  assignment_removed: "assignment_removal",
  assignment_reassigned: "assignment_update",
  position_changed: "assignment_update",
  position_name_changed: "assignment_update",
  service_details_changed: "assignment_update",
}[category] || "schedule_change_review");

const stableChangeIdentity = (change) => JSON.stringify([
  String(change.category || ""),
  String(change.purpose || changePurposeFor(change.category)),
  clean(change.occurrenceIdentity),
  [...new Set((change.affectedMemberIds || []).map(clean).filter(Boolean))].sort(),
  assignmentIdentityForChange(change.before),
  assignmentIdentityForChange(change.after),
  (change.beforeAssignments || []).map(assignmentIdentityForChange).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  (change.afterAssignments || []).map(assignmentIdentityForChange).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
]);

export const teamScheduleChangeContentFingerprint = (change) => createHash("sha256")
  .update(JSON.stringify(stableValue({
    purpose: String(change?.purpose || changePurposeFor(change?.category)),
    category: String(change?.category || ""),
    occurrenceIdentity: clean(change?.occurrenceIdentity),
    affectedMemberIds: [...new Set((change?.affectedMemberIds || []).map(clean).filter(Boolean))].sort(),
    before: assignmentContentForChange(change?.before),
    after: assignmentContentForChange(change?.after),
    beforeAssignments: (change?.beforeAssignments || []).map(assignmentContentForChange)
      .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
    afterAssignments: (change?.afterAssignments || []).map(assignmentContentForChange)
      .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
    beforeOccurrence: occurrenceContentForChange(change?.beforeOccurrence),
    afterOccurrence: occurrenceContentForChange(change?.afterOccurrence),
    fieldsChanged: [...new Set(change?.fieldsChanged || [])].sort(),
    cancellationState: clean(change?.cancellationState),
  })))
  .digest("hex");

const makeChange = (change) => {
  const complete = { ...change, affectedMemberIds: affectedMemberIdsFor(change.before, change.after) };
  if (!complete.affectedMemberIds.length && Array.isArray(change.affectedMemberIds)) {
    complete.affectedMemberIds = [...new Set(change.affectedMemberIds.filter(Boolean))].sort();
  }
  complete.purpose = String(change.purpose || changePurposeFor(change.category));
  complete.changeId = createHash("sha256").update(stableChangeIdentity(complete)).digest("hex");
  complete.changeFingerprint = teamScheduleChangeContentFingerprint(complete);
  return complete;
};

const materialOccurrenceFields = (before, after) => {
  const changed = [];
  if (clean(before?.serviceDate) !== clean(after?.serviceDate)) changed.push("serviceDate");
  if (clean(before?.startsAt) !== clean(after?.startsAt)) changed.push("startsAt");
  if (clean(before?.name) !== clean(after?.name)) changed.push("serviceName");
  if (clean(before?.groupId) !== clean(after?.groupId) ||
      JSON.stringify(sortedStrings(before?.serviceIds?.length ? before.serviceIds : [before?.serviceId])) !==
      JSON.stringify(sortedStrings(after?.serviceIds?.length ? after.serviceIds : [after?.serviceId]))) {
    changed.push("serviceIdentity");
  }
  if (clean(before?.cancellationState || "active") !== clean(after?.cancellationState || "active") ||
      clean(before?.cancellationId) !== clean(after?.cancellationId)) changed.push("cancellationState");
  return changed;
};

/**
 * Compute a bounded net difference from the publication boundary. Assignment
 * generation is retained as identity metadata but is not itself a material
 * responsibility change, so remove-and-restore of the same holder coalesces.
 */
export const diffTeamScheduleChangeBaseline = ({ baseline, schedule, positionNames = {} } = {}) => {
  if (!baseline || !schedule || baseline.churchId !== schedule.churchId ||
      baseline.scheduleId !== schedule.scheduleId || baseline.teamId !== schedule.teamId) {
    throw new TypeError("A matching schedule and publication baseline are required.");
  }
  if (baseline.trackingAvailable === false) {
    return {
      scheduleId: schedule.scheduleId,
      churchId: schedule.churchId,
      teamId: schedule.teamId,
      baselineSource: baseline.source || "publication",
      baselineRevision: baseline.scheduleRevision || "",
      scheduleRevision: clean(schedule.updatedAt),
      trackingAvailable: false,
      trackingUnavailableReason: baseline.trackingUnavailableReason || "historical_tracking_unavailable",
      changeCount: 0,
      affectedVolunteerCount: 0,
      categoryCounts: { newAssignments: 0, removedAssignments: 0, reassignedSlots: 0,
        positionChanges: 0, positionNameChanges: 0, serviceChanges: 0 },
      changes: [],
    };
  }
  const current = createTeamScheduleChangeBaseline({
    schedule,
    positionNames,
    createdAt: "",
  });
  if (current.trackingAvailable === false) {
    return {
      scheduleId: schedule.scheduleId,
      churchId: schedule.churchId,
      teamId: schedule.teamId,
      baselineSource: baseline.source || "publication",
      baselineRevision: baseline.scheduleRevision || "",
      scheduleRevision: clean(schedule.updatedAt),
      trackingAvailable: false,
      trackingUnavailableReason: "current_schedule_assignment_cell_limit_exceeded",
      changeCount: 0,
      affectedVolunteerCount: 0,
      categoryCounts: { newAssignments: 0, removedAssignments: 0, reassignedSlots: 0,
        positionChanges: 0, positionNameChanges: 0, serviceChanges: 0 },
      changes: [],
    };
  }
  const beforeOccurrences = baseline.occurrences || [];
  const afterOccurrences = current.occurrences || [];
  const matches = matchOccurrences(beforeOccurrences, afterOccurrences);
  const changes = [];
  const beforeSlots = baseline.assignmentSlots || [];
  const afterSlots = current.assignmentSlots || [];
  const beforeByCell = new Map(beforeSlots.map((slot) => [slotKey(slot.occurrenceId, slot.cellKey), slot]));
  const afterByCell = new Map(afterSlots.map((slot) => [slotKey(
    matches.afterToBefore.get(slot.occurrenceId) || `unmatched:${slot.occurrenceId}`, slot.cellKey,
  ), slot]));
  const consumedBefore = new Set();
  const consumedAfter = new Set();
  const removed = [];
  const added = [];

  for (const [key, before] of beforeByCell) {
    const after = afterByCell.get(slotKey(before.occurrenceId, before.cellKey));
    if (!after) continue;
    consumedBefore.add(key);
    consumedAfter.add(slotKey(before.occurrenceId, before.cellKey));
    if (before.memberId !== after.memberId) {
      changes.push(makeChange({
        category: "assignment_reassigned",
        occurrenceIdentity: before.logicalOccurrenceId,
        before,
        after,
      }));
      continue;
    }
    const currentPositionName = clean(positionNames instanceof Map
      ? positionNames.get(after.positionId) : positionNames?.[after.positionId]);
    const previousPositionName = clean(baseline.positionNames?.[before.positionId] || before.positionName);
    if (previousPositionName && currentPositionName && previousPositionName !== currentPositionName) {
      changes.push(makeChange({
        category: "position_name_changed",
        occurrenceIdentity: before.logicalOccurrenceId,
        before,
        after: { ...after, positionName: currentPositionName },
      }));
    }
  }

  for (const [key, before] of beforeByCell) {
    if (consumedBefore.has(key)) continue;
    removed.push({ key, slot: before, occurrenceMatchId: before.occurrenceId });
  }
  for (const [key, after] of afterByCell) {
    if (consumedAfter.has(key)) continue;
    const occurrenceMatchId = matches.afterToBefore.get(after.occurrenceId) || `unmatched:${after.occurrenceId}`;
    added.push({ key, slot: after, occurrenceMatchId });
  }

  const removedByMemberOccurrence = new Map();
  const addedByMemberOccurrence = new Map();
  const memberOccurrenceKey = (memberId, occurrenceId) => JSON.stringify([memberId, occurrenceId]);
  for (const entry of removed) {
    const key = memberOccurrenceKey(entry.slot.memberId, entry.occurrenceMatchId);
    const values = removedByMemberOccurrence.get(key) || [];
    values.push(entry);
    removedByMemberOccurrence.set(key, values);
  }
  for (const entry of added) {
    const key = memberOccurrenceKey(entry.slot.memberId, entry.occurrenceMatchId);
    const values = addedByMemberOccurrence.get(key) || [];
    values.push(entry);
    addedByMemberOccurrence.set(key, values);
  }
  const pairedRemoved = new Set();
  const pairedAdded = new Set();
  for (const [key, oldRows] of removedByMemberOccurrence) {
    const newRows = addedByMemberOccurrence.get(key) || [];
    if (oldRows.length !== 1 || newRows.length !== 1) continue;
    const [oldEntry] = oldRows;
    const [newEntry] = newRows;
    pairedRemoved.add(oldEntry.key);
    pairedAdded.add(newEntry.key);
    changes.push(makeChange({
      category: "position_changed",
      occurrenceIdentity: oldEntry.slot.logicalOccurrenceId,
      before: oldEntry.slot,
      after: newEntry.slot,
    }));
  }
  for (const entry of removed) {
    if (pairedRemoved.has(entry.key)) continue;
    changes.push(makeChange({
      category: "assignment_removed",
      occurrenceIdentity: entry.slot.logicalOccurrenceId,
      before: entry.slot,
    }));
  }
  for (const entry of added) {
    if (pairedAdded.has(entry.key)) continue;
    changes.push(makeChange({
      category: "assignment_added",
      occurrenceIdentity: entry.slot.logicalOccurrenceId,
      after: entry.slot,
    }));
  }

  const beforeOccurrenceById = new Map(beforeOccurrences.map((row) => [row.occurrenceId, row]));
  const afterOccurrenceById = new Map(afterOccurrences.map((row) => [row.occurrenceId, row]));
  const beforeMembersByOccurrence = new Map();
  const afterMembersByOccurrence = new Map();
  const groupAssignmentsByMember = (slots, target) => {
    slots.forEach((slot) => {
      const occurrenceId = target === beforeMembersByOccurrence
        ? slot.occurrenceId
        : matches.afterToBefore.get(slot.occurrenceId) || `unmatched:${slot.occurrenceId}`;
      const key = JSON.stringify([occurrenceId, slot.memberId]);
      const rows = target.get(key) || [];
      rows.push(slot);
      target.set(key, rows);
    });
  };
  groupAssignmentsByMember(beforeSlots, beforeMembersByOccurrence);
  groupAssignmentsByMember(afterSlots, afterMembersByOccurrence);

  for (const beforeOccurrence of beforeOccurrences) {
    const afterId = matches.beforeToAfter.get(beforeOccurrence.occurrenceId);
    if (!afterId) continue;
    const afterOccurrence = afterOccurrenceById.get(afterId);
    const fieldsChanged = materialOccurrenceFields(beforeOccurrence, afterOccurrence);
    if (!fieldsChanged.length) continue;
    const affectedMemberIds = new Set();
    beforeSlots.filter((slot) => slot.occurrenceId === beforeOccurrence.occurrenceId)
      .forEach((slot) => affectedMemberIds.add(slot.memberId));
    afterSlots.filter((slot) => slot.occurrenceId === afterId)
      .forEach((slot) => affectedMemberIds.add(slot.memberId));
    const currentAffectedMemberIds = new Set(afterSlots.filter((slot) => slot.occurrenceId === afterId).map((slot) => slot.memberId));
    for (const memberId of affectedMemberIds) {
      const beforeAssignments = beforeMembersByOccurrence.get(JSON.stringify([beforeOccurrence.occurrenceId, memberId])) || [];
      const afterAssignments = afterMembersByOccurrence.get(JSON.stringify([beforeOccurrence.occurrenceId, memberId])) || [];
      changes.push(makeChange({
        category: "service_details_changed",
        occurrenceIdentity: beforeOccurrence.logicalOccurrenceId || beforeOccurrence.occurrenceId,
        affectedMemberIds: [memberId],
        beforeOccurrence,
        afterOccurrence,
        beforeAssignments,
        afterAssignments,
        currentAffected: currentAffectedMemberIds.has(memberId),
        fieldsChanged,
      }));
    }
  }

  changes.sort((left, right) => left.category.localeCompare(right.category) ||
    left.occurrenceIdentity.localeCompare(right.occurrenceIdentity) ||
    left.changeId.localeCompare(right.changeId));
  const affectedVolunteerCount = new Set(changes.flatMap((change) => change.affectedMemberIds)).size;
  const categoryCounts = {
    newAssignments: changes.filter((change) => change.category === "assignment_added").length,
    removedAssignments: changes.filter((change) => change.category === "assignment_removed").length,
    reassignedSlots: changes.filter((change) => change.category === "assignment_reassigned").length,
    positionChanges: changes.filter((change) => change.category === "position_changed").length,
    positionNameChanges: changes.filter((change) => change.category === "position_name_changed").length,
    serviceChanges: changes.filter((change) => change.category === "service_details_changed").length,
  };
  return {
    scheduleId: schedule.scheduleId,
    churchId: schedule.churchId,
    teamId: schedule.teamId,
    baselineSource: baseline.source || "publication",
    baselineRevision: baseline.scheduleRevision || "",
    scheduleRevision: clean(schedule.updatedAt),
    changeCount: changes.length,
    affectedVolunteerCount,
    categoryCounts,
    changes,
  };
};

export const assignmentSlotIdentityForChangeTracking = ({ memberId, occurrenceId, cellKey, assignmentGeneration = "" } = {}) =>
  JSON.stringify([clean(memberId), clean(occurrenceId), String(cellKey || ""), clean(assignmentGeneration)]);
