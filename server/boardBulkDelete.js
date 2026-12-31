/** Match CouchDB's per-document _bulk_docs response to the requested deletes. */
export const filterBoardDocumentsForGeneration = (documents = [], boardId) => {
  if (!boardId) return [];
  return documents.filter((document) => {
    if (document?.type === "board" || document?.docType === "board") {
      return document.id === boardId;
    }
    if (document?.type === "post" || document?.docType === "board-post") {
      return document.boardId === boardId;
    }
    return false;
  });
};

export const filterBoardDocumentsForGenerations = (documents = [], boardIds = []) => {
  const authorizedBoardIds = new Set(boardIds.filter(Boolean));
  if (!authorizedBoardIds.size) return [];
  return documents.filter((document) => {
    if (document?.type === "board" || document?.docType === "board") {
      return authorizedBoardIds.has(document.id);
    }
    if (document?.type === "post" || document?.docType === "board-post") {
      return authorizedBoardIds.has(document.boardId);
    }
    return false;
  });
};

export const inspectBoardBulkDeleteResults = (documents = [], results) => {
  const byId = new Map();
  if (Array.isArray(results)) {
    for (const result of results) {
      if (result?.id && !byId.has(result.id)) byId.set(result.id, result);
    }
  }

  const deletedDocumentIds = [];
  const failures = [];
  for (const document of documents) {
    const id = String(document?._id || "");
    const result = byId.get(id);
    if (result?.ok === true && !result.error) {
      deletedDocumentIds.push(id);
      continue;
    }
    failures.push({
      id,
      error: result?.error || "not_confirmed",
      reason: result?.reason || "CouchDB did not confirm this document deletion.",
    });
  }

  return {
    requestedCount: documents.length,
    deletedCount: deletedDocumentIds.length,
    deletedDocumentIds,
    failedCount: failures.length,
    failures,
  };
};
