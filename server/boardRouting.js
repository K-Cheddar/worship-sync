import { BOARD_DB_NAME } from "./boardService.js";
import { toWorshipSyncBoardsDbName } from "./couchDatabaseName.js";

export const getBoardDatabaseNameForMode = (authMode, databaseKey) =>
  authMode === "scoped"
    ? toWorshipSyncBoardsDbName(databaseKey)
    : BOARD_DB_NAME;

export const hasBoardDatabaseSessionAccess = (appSession, databaseKey) =>
  Boolean(databaseKey && appSession?.database === databaseKey);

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
  if (authMode !== "scoped") return getBoardDoc(documentId);

  const owner = await registry.resolve(aliasId);
  if (!owner) {
    const pending = await registry.get(aliasId);
    if (pending?.state !== "pending" || !pending.database) return null;
    const pendingDoc = await getBoardDoc(documentId, pending.database);
    if (
      pendingDoc?.database !== pending.database ||
      normalizeAliasId(pendingDoc.aliasId || "") !== aliasId
    ) return null;
    await registry.recoverPending(aliasId, pending.database);
    return pendingDoc;
  }

  const aliasDoc = await getBoardDoc(documentId, owner.database);
  if (
    !aliasDoc ||
    aliasDoc.database !== owner.database ||
    normalizeAliasId(aliasDoc.aliasId || "") !== aliasId
  ) return null;
  return aliasDoc;
};
