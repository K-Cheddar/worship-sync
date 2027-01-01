import {
  createRetiredBoardAliasLifecycleDoc,
  getBoardAliasIncarnationId,
  hasBoardRevisionConflicts,
  isActiveBoardAliasDoc,
  isRetiredBoardAliasLifecycleDoc,
} from "./boardService.js";

const conflictError = (message) => Object.assign(new Error(message), { statusCode: 409 });

/** Revision checked writes make the CouchDB alias the content and deletion fence. */
export const createBoardAliasAggregateStore = ({
  getAliasDoc,
  putAliasDoc,
  deleteAliasDoc,
  createRetiredDoc = createRetiredBoardAliasLifecycleDoc,
  ensureAggregate = async (aliasDoc) => aliasDoc,
  maxAttempts = 8,
}) => {
  const update = async (aliasId, database, transform, {
    expectedCurrentBoardId,
    expectedIncarnationId,
    allowDeletionPending = false,
    ensureAggregateBeforeWrite = true,
  } = {}) => {
    for (let attempt = 0; attempt <= maxAttempts; attempt += 1) {
      let current = await getAliasDoc(aliasId, database);
      if (!current || current.database !== database || current.aliasId !== aliasId) return null;
      if (hasBoardRevisionConflicts(current)) {
        throw conflictError("This board has conflicting saved versions and needs administrator review.");
      }
      if (expectedIncarnationId && getBoardAliasIncarnationId(current) !== expectedIncarnationId) {
        throw conflictError("The discussion board was replaced. Refresh and try again.");
      }
      if (ensureAggregateBeforeWrite) {
        current = await ensureAggregate(current);
        if (!current) return null;
      }
      if (expectedIncarnationId && getBoardAliasIncarnationId(current) !== expectedIncarnationId) {
        throw conflictError("The discussion board was replaced. Refresh and try again.");
      }
      if (current.deletionPending && !allowDeletionPending) {
        throw conflictError("This discussion board is being removed. Refresh the board list before trying again.");
      }
      if (expectedCurrentBoardId && current.currentBoardId !== expectedCurrentBoardId) {
        throw conflictError("The discussion board session changed. Refresh and try again.");
      }
      const next = await transform(current);
      if (!next) return { aliasDoc: current, unchanged: true };
      try {
        const response = await putAliasDoc({ ...next, _id: current._id, _rev: current._rev }, database);
        return { aliasDoc: { ...next, _rev: response.rev }, response };
      } catch (error) {
        if ((error?.response?.status === 409 || error?.status === 409) && attempt < maxAttempts) continue;
        if (error?.response?.status === 409 || error?.status === 409) {
          throw conflictError("The discussion board changed repeatedly. Refresh and try again.");
        }
        throw error;
      }
    }
    throw conflictError("The discussion board changed repeatedly. Refresh and try again.");
  };

  const remove = async (aliasId, database, {
    authorizedBoardIds = [],
    retirementId,
    allowMissing = false,
  } = {}) => {
    if (!retirementId) throw new TypeError("A retirement operation ID is required.");
    const authorized = new Set(authorizedBoardIds.filter(Boolean));
    for (let attempt = 0; attempt <= maxAttempts; attempt += 1) {
      const current = await getAliasDoc(aliasId, database);
      if (isRetiredBoardAliasLifecycleDoc(current)) {
        return current.retirementId === retirementId
          ? { deleted: true, alreadyDeleted: true, retiredDoc: current }
          : { conflict: true, reason: "lifecycle-changed" };
      }
      if (!current) {
        if (!allowMissing) return { deleted: false, alreadyDeleted: true };
        const retiredDoc = createRetiredDoc({ aliasId, database, retirementId });
        try {
          const response = await putAliasDoc(retiredDoc, database);
          retiredDoc._rev = response.rev;
          return { deleted: true, retiredDoc };
        } catch (error) {
          const latest = await getAliasDoc(aliasId, database).catch(() => null);
          if (isRetiredBoardAliasLifecycleDoc(latest)) {
            return latest.retirementId === retirementId
              ? { deleted: true, alreadyDeleted: true, retiredDoc: latest }
              : { conflict: true, reason: "lifecycle-changed" };
          }
          if (!isActiveBoardAliasDoc(latest) ||
            (authorized.size && !authorized.has(latest.currentBoardId))) {
            if (error?.response?.status === 409 || error?.status === 409) {
              return { conflict: true, reason: "generation-changed" };
            }
            throw error;
          }
          if (!authorized.size) return { conflict: true, reason: "generation-changed" };
          // A stale revisionless creator may have won before the marker. Retry
          // against its exact active revision only if this deletion authorized it.
          if (attempt === maxAttempts) return { pending: true, retryable: true };
          continue;
        }
      }
      if (!isActiveBoardAliasDoc(current)) return { conflict: true, reason: "alias-changed" };
      if (current.database !== database || current.aliasId !== aliasId) {
        return { conflict: true, reason: "alias-changed" };
      }
      if (hasBoardRevisionConflicts(current)) {
        return { conflict: true, reason: "alias-revisions-conflict" };
      }
      if (!current.deletionPending || current.deletionCurrentBoardId !== current.currentBoardId) {
        return { conflict: true, reason: "deletion-intent-missing" };
      }
      if (authorized.size && !authorized.has(current.currentBoardId)) {
        return { conflict: true, reason: "generation-changed" };
      }
      const retiredDoc = {
        ...createRetiredDoc({ aliasId, database, retirementId }),
        _id: current._id,
        _rev: current._rev,
      };
      try {
        const response = await putAliasDoc(retiredDoc, database);
        retiredDoc._rev = response.rev;
        return { deleted: true, deletedDoc: current, retiredDoc };
      } catch (error) {
        if (error?.response?.status !== 409 && error?.status !== 409) {
          const latest = await getAliasDoc(aliasId, database).catch(() => null);
          if (isRetiredBoardAliasLifecycleDoc(latest) && latest.retirementId === retirementId) {
            return { deleted: true, alreadyDeleted: true, deletedDoc: current, retiredDoc: latest };
          }
          throw error;
        }
        const latest = await getAliasDoc(aliasId, database);
        if (isRetiredBoardAliasLifecycleDoc(latest)) {
          return latest.retirementId === retirementId
            ? { deleted: true, alreadyDeleted: true, deletedDoc: current, retiredDoc: latest }
            : { conflict: true, reason: "lifecycle-changed" };
        }
        if (!isActiveBoardAliasDoc(latest) || latest.database !== database || latest.aliasId !== aliasId ||
          (authorized.size && !authorized.has(latest.currentBoardId))) {
          return { conflict: true, reason: "generation-changed" };
        }
        if (attempt === maxAttempts) return { pending: true, retryable: true };
      }
    }
    return { pending: true, retryable: true };
  };

  return { update, remove };
};
