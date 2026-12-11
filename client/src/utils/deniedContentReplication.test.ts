import {
  clearDeniedContentDocuments,
  DENIED_CONTENT_REPLICATION_DOC_ID,
  getDeniedContentDocumentIds,
  recordDeniedContentDocuments,
} from "./deniedContentReplication";

const createLocalDatabase = () => {
  const documents = new Map<string, Record<string, any>>();
  return {
    documents,
    get: async (id: string) => {
      const document = documents.get(id);
      if (!document) throw Object.assign(new Error("missing"), { status: 404 });
      return { ...document };
    },
    put: async (document: Record<string, any>) => {
      const previous = documents.get(String(document._id));
      const next = { ...document, _rev: `${Number.parseInt(previous?._rev || "0", 10) + 1}-synthetic` };
      documents.set(String(document._id), next);
      return { ok: true };
    },
    remove: async (document: Record<string, any>) => {
      documents.delete(String(document._id));
      return { ok: true };
    },
  };
};

describe("denied content replication queue", () => {
  it("stores unique IDs in a local-only document and clears only successfully retried IDs", async () => {
    const database = createLocalDatabase();
    await Promise.all([
      recordDeniedContentDocuments(database, ["song-1", "preferences"]),
      recordDeniedContentDocuments(database, ["preferences", "song-2"]),
    ]);

    expect(await getDeniedContentDocumentIds(database)).toEqual(["song-1", "preferences", "song-2"]);
    expect([...database.documents.keys()]).toEqual([DENIED_CONTENT_REPLICATION_DOC_ID]);

    await clearDeniedContentDocuments(database, ["song-1"]);
    expect(await getDeniedContentDocumentIds(database)).toEqual(["preferences", "song-2"]);
    await clearDeniedContentDocuments(database, ["preferences", "song-2"]);
    expect(await getDeniedContentDocumentIds(database)).toEqual([]);
    expect(database.documents.size).toBe(0);
  });
});
