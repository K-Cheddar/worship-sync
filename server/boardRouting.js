import {
  BOARD_DB_NAME,
  getBoardAliasIncarnationId,
  hasBoardRevisionConflicts,
  isActiveBoardAliasDoc,
} from "./boardService.js";
import { toWorshipSyncBoardsDbName } from "./couchDatabaseName.js";

export const getBoardDatabaseNameForMode = (authMode, databaseKey) =>
  authMode === "scoped"
    ? toWorshipSyncBoardsDbName(databaseKey)
    : BOARD_DB_NAME;

export const hasBoardDatabaseSessionAccess = (appSession, databaseKey) =>
  Boolean(databaseKey && appSession?.database === databaseKey);

export const isBoardAliasReservationForGeneration = (reservation, databaseKey, currentBoardId) =>
  Boolean(reservation?.state === "active" && reservation.database === databaseKey &&
    currentBoardId && reservation.currentBoardId === currentBoardId);

/** Resolve public aliases through the server-only index while preserving URLs. */
export const resolveBoardAliasDocument = async ({
  authMode,
  aliasId,
  registry,
  getBoardDoc,
  getAliasDocId,
  normalizeAliasId,
}) => {
  const documentId = getAliasDocId(aliasId);
  if (authMode !== "scoped") {
    const legacyAlias = await getBoardDoc(documentId);
    return !isActiveBoardAliasDoc(legacyAlias) || hasBoardRevisionConflicts(legacyAlias)
      ? null
      : legacyAlias;
  }

  const owner = await registry.resolve(aliasId);
  if (!owner) {
    const pending = await registry.get(aliasId);
    if (pending?.state !== "pending" || !pending.database) return null;
    const pendingDoc = await getBoardDoc(documentId, pending.database);
    if (
      !isActiveBoardAliasDoc(pendingDoc) ||
      pendingDoc.database !== pending.database ||
      normalizeAliasId(pendingDoc.aliasId || "") !== aliasId ||
      hasBoardRevisionConflicts(pendingDoc) ||
      (pending.currentBoardId && pending.currentBoardId !== pendingDoc.currentBoardId) ||
      (pending.creation?.boardId && getBoardAliasIncarnationId(pendingDoc) !== pending.creation.boardId) ||
      (pending.creation?.lifecycleRevision &&
        (pendingDoc.creationReservationId !== pending.reservationId ||
          pendingDoc.creationLifecycleRevision !== pending.creation.lifecycleRevision))
    ) return null;
    const recovered = await registry.recoverPending(
      aliasId,
      pending.database,
      pendingDoc.currentBoardId,
      pending.reservationId,
      { lifecycleRevision: pending.creation?.lifecycleRevision },
    );
    if (recovered) return pendingDoc;
    const currentOwner = await registry.resolve(aliasId);
    if (currentOwner?.database !== pending.database ||
      currentOwner.reservationId !== pending.reservationId ||
      currentOwner.currentBoardId !== pendingDoc.currentBoardId) return null;
    return pendingDoc;
  }

  const aliasDoc = await getBoardDoc(documentId, owner.database);
  if (
    !isActiveBoardAliasDoc(aliasDoc) ||
    aliasDoc.database !== owner.database ||
    hasBoardRevisionConflicts(aliasDoc) ||
    normalizeAliasId(aliasDoc.aliasId || "") !== aliasId
  ) return null;
  return aliasDoc;
};
