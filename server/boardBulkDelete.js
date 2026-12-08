/** Match CouchDB's per-document _bulk_docs response to the requested deletes. */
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
