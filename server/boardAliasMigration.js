import { getBoardAliasIncarnationId, hasBoardRevisionConflicts } from "./boardService.js";

const isConflict = (error) => error?.response?.status === 409 || error?.status === 409;
const assertConflictFree = (documents) => {
  if (documents.some(hasBoardRevisionConflicts)) {
    throw Object.assign(
      new Error("This board has conflicting saved versions and needs administrator review."),
      { statusCode: 409 },
    );
  }
};

/** Move the legacy alias/board/post shape into one revision checked alias document. */
export const ensureBoardAliasAggregate = async ({
  aliasDoc,
  getAliasDoc,
  getLegacyDocuments,
  putAliasDoc,
  deleteLegacyDocuments,
  createBoardDoc,
  maxAttempts = 5,
  attempt = 0,
}) => {
  if (attempt > maxAttempts) throw new Error("The discussion board changed repeatedly. Try again.");
  const current = await getAliasDoc(aliasDoc.aliasId, aliasDoc.database);
  if (!current || current.database !== aliasDoc.database || current.aliasId !== aliasDoc.aliasId) return null;
  assertConflictFree([current]);

  if (current.schemaVersion >= 2 && Array.isArray(current.sessions)) {
    if (!current.legacyCleanupPending && current.incarnationId) return current;
    const leftovers = await getLegacyDocuments(current.aliasId, current.database);
    assertConflictFree(leftovers);
    if (leftovers.length) {
      const cleanup = await deleteLegacyDocuments(leftovers, current.database);
      if (cleanup.failedCount) {
        const remaining = await getLegacyDocuments(current.aliasId, current.database);
        if (remaining.length) throw new Error("Older discussion board data is still being moved. Try again shortly.");
      }
    }
    const cleanAlias = { ...current };
    cleanAlias.incarnationId = getBoardAliasIncarnationId(current);
    delete cleanAlias.legacyCleanupPending;
    try {
      const response = await putAliasDoc(cleanAlias, current.database);
      return { ...cleanAlias, _rev: response.rev };
    } catch (error) {
      if (isConflict(error)) {
        return ensureBoardAliasAggregate({
          aliasDoc: current,
          getAliasDoc,
          getLegacyDocuments,
          putAliasDoc,
          deleteLegacyDocuments,
          createBoardDoc,
          maxAttempts,
          attempt: attempt + 1,
        });
      }
      throw error;
    }
  }

  const legacyDocs = await getLegacyDocuments(current.aliasId, current.database);
  assertConflictFree(legacyDocs);
  const legacyBoards = legacyDocs.filter((doc) => doc.type === "board" || doc.docType === "board");
  const legacyPosts = legacyDocs.filter((doc) => doc.type === "post" || doc.docType === "board-post");
  const boardIds = [...new Set([
    ...(Array.isArray(current.history) ? current.history : []),
    current.currentBoardId,
    ...legacyBoards.map((doc) => doc.id),
    ...legacyPosts.map((doc) => doc.boardId),
  ].filter(Boolean))];
  const boardById = new Map(legacyBoards.map((doc) => [doc.id, doc]));
  const sessions = boardIds.map((boardId) => ({
    ...(boardById.get(boardId) || createBoardDoc({
      aliasId: current.aliasId,
      database: current.database,
      boardId,
      timestamp: current.createdAt,
    })),
    archived: boardId !== current.currentBoardId,
    posts: legacyPosts.filter((post) => post.boardId === boardId),
  }));
  const aggregate = {
    ...current,
    incarnationId: getBoardAliasIncarnationId(current),
    schemaVersion: 2,
    sessions,
    ...(legacyDocs.length ? { legacyCleanupPending: true } : {}),
  };
  try {
    const response = await putAliasDoc(aggregate, current.database);
    aggregate._rev = response.rev;
  } catch (error) {
    if (isConflict(error)) {
      return ensureBoardAliasAggregate({
        aliasDoc: current,
        getAliasDoc,
        getLegacyDocuments,
        putAliasDoc,
        deleteLegacyDocuments,
        createBoardDoc,
        maxAttempts,
        attempt: attempt + 1,
      });
    }
    throw error;
  }
  if (legacyDocs.length) {
    const cleanup = await deleteLegacyDocuments(legacyDocs, aggregate.database);
    if (cleanup.failedCount) {
      const remaining = await getLegacyDocuments(aggregate.aliasId, aggregate.database);
      if (remaining.length) throw new Error("Older discussion board data is still being moved. Try again shortly.");
    }
    return ensureBoardAliasAggregate({
      aliasDoc: aggregate,
      getAliasDoc,
      getLegacyDocuments,
      putAliasDoc,
      deleteLegacyDocuments,
      createBoardDoc,
      maxAttempts,
      attempt: attempt + 1,
    });
  }
  return aggregate;
};
