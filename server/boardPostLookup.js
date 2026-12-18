import { getBoardPostFromAlias, normalizeAliasId } from "./boardService.js";

/** Finds a post without scanning every alias when a current client supplies its alias. */
export const createBoardPostDatabaseLookup = ({
  getBoardDoc,
  getBoardAliasDoc,
  getBoardDocsByRange,
}) => async (postDocId, database, aliasHint = "") => {
  const normalizedAliasHint = normalizeAliasId(aliasHint);
  if (normalizedAliasHint) {
    const aliasDoc = await getBoardAliasDoc(normalizedAliasHint);
    if (!aliasDoc || aliasDoc.database !== database || aliasDoc.aliasId !== normalizedAliasHint) {
      return null;
    }
    const postDoc = getBoardPostFromAlias(aliasDoc, postDocId);
    if (postDoc) return { aliasDoc, postDoc };

    // A pre-v2 alias still stores post bodies as standalone documents.
    const legacyPost = await getBoardDoc(postDocId, database);
    if ((legacyPost?.docType === "board-post" || legacyPost?.type === "post") &&
      legacyPost.aliasId === normalizedAliasHint) {
      return { aliasDoc, postDoc: legacyPost };
    }
    return null;
  }

  const legacyPost = await getBoardDoc(postDocId, database);
  if (legacyPost?.docType === "board-post" || legacyPost?.type === "post") {
    const aliasDoc = await getBoardAliasDoc(legacyPost.aliasId);
    if (aliasDoc?.database === database) return { aliasDoc, postDoc: legacyPost };
  }

  // Keep the old-client path working while pre-hint clients are still in use.
  const aliasRows = await getBoardDocsByRange({
    startkey: "alias:",
    endkey: `alias:${String.fromCharCode(0xfff0)}`,
    databaseKey: database,
  });
  for (const row of aliasRows) {
    const localAlias = row.doc;
    if (!localAlias || localAlias.database !== database) continue;
    const aliasDoc = await getBoardAliasDoc(localAlias.aliasId);
    const postDoc = aliasDoc?.database === database
      ? getBoardPostFromAlias(aliasDoc, postDocId)
      : null;
    if (postDoc) return { aliasDoc, postDoc };
  }
  return null;
};
