import { readAssignmentCellHolderId } from "./scheduleResponses.js";

/**
 * Retain the creation instant for unchanged primary assignments and stamp a
 * newly assigned holder. Older assignments without evidence remain unknown;
 * a schedule-wide updatedAt is not a safe substitute for their creation time.
 */
export const primaryAssignmentCreatedAtForChange = ({ previousAssignments = {}, assignments = {},
  previousCreatedAt = {}, changedAt, initializeMissing = false }) => {
  const next = Object.fromEntries(Object.entries(previousCreatedAt || {}).map(([occurrenceId, cells]) =>
    [occurrenceId, { ...(cells || {}) }]));
  const occurrenceIds = new Set([...Object.keys(previousAssignments || {}), ...Object.keys(assignments || {}), ...Object.keys(next)]);
  for (const occurrenceId of occurrenceIds) {
    const previousCells = previousAssignments?.[occurrenceId] || {};
    const nextCells = assignments?.[occurrenceId] || {};
    const metadataCells = next[occurrenceId] || {};
    const cellKeys = new Set([...Object.keys(previousCells), ...Object.keys(nextCells), ...Object.keys(metadataCells)]);
    for (const cellKey of cellKeys) {
      const previousHolder = readAssignmentCellHolderId(previousCells[cellKey]);
      const nextHolder = readAssignmentCellHolderId(nextCells[cellKey]);
      if (!nextHolder) {
        delete metadataCells[cellKey];
      } else if (nextHolder !== previousHolder || (initializeMissing && !metadataCells[cellKey])) {
        metadataCells[cellKey] = changedAt;
      }
    }
    if (Object.keys(metadataCells).length) next[occurrenceId] = metadataCells;
    else delete next[occurrenceId];
  }
  return next;
};
