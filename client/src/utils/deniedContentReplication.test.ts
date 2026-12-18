import {
  clearDeniedContentRevisions,
  DENIED_CONTENT_REPLICATION_DOC_ID,
  getDeniedContentRecoveryState,
  parseDeniedContentReplicationEvent,
  recordDeniedContentAuditPage,
  recordDeniedContentRecoveryNeeded,
  recordDeniedContentRevisions,
} from "./deniedContentReplication";

type StoredDocument = Record<string, any>;

const createSharedLocalDatabase = (documents = new Map<string, StoredDocument>()) => {
  let nextRevision = 0;
  const database = {
    documents,
    get: async (id: string) => {
      const document = documents.get(id);
      if (!document) throw Object.assign(new Error("missing"), { status: 404 });
      return { ...document };
    },
    put: async (document: StoredDocument) => {
      const current = documents.get(String(document._id));
      if ((current?._rev || undefined) !== (document._rev || undefined)) {
        throw Object.assign(new Error("conflict"), { status: 409, name: "conflict" });
      }
      const next = { ...document, _rev: `${++nextRevision}-synthetic` };
      documents.set(String(document._id), next);
      return { ok: true, rev: next._rev };
    },
  };
  return database;
};

describe("denied content replication recovery queue", () => {
  it("normalizes one-way errors and sync push and pull event wrappers", () => {
    expect(parseDeniedContentReplicationEvent({
      id: "one-way-doc",
      status: 403,
      name: "forbidden",
      reason: "validation failed",
    })).toEqual({ direction: undefined, documentId: "one-way-doc", revisionId: undefined, status: 403 });
    expect(parseDeniedContentReplicationEvent({
      direction: "push",
      doc: { id: "push-doc", status: 401, rev: "3-push" },
    })).toEqual({ direction: "push", documentId: "push-doc", revisionId: "3-push", status: 401 });
    expect(parseDeniedContentReplicationEvent({
      direction: "pull",
      doc: { id: "pull-doc", status: 403 },
    })).toEqual({ direction: "pull", documentId: "pull-doc", revisionId: undefined, status: 403 });
  });

  it("keeps unidentified and unexpected denial payloads distinguishable", () => {
    expect(parseDeniedContentReplicationEvent({ error: { details: "denied" } })).toEqual({
      direction: undefined,
      documentId: undefined,
      revisionId: undefined,
      status: undefined,
    });
    expect(parseDeniedContentReplicationEvent({
      direction: "push",
      doc: { doc: { _id: "nested-doc", _rev: "7-nested" } },
    })).toEqual({ direction: "push", documentId: "nested-doc", revisionId: "7-nested", status: undefined });
  });

  it("keeps each denied local revision until that exact revision is confirmed remotely", async () => {
    const database = createSharedLocalDatabase();
    const revisionA = { documentId: "song-1", revisionId: "3-a" };
    const revisionB = { documentId: "song-1", revisionId: "4-b" };

    await recordDeniedContentRevisions(database, [revisionA]);
    await recordDeniedContentRevisions(database, [revisionB]);
    await clearDeniedContentRevisions(database, [revisionA]);

    expect(await getDeniedContentRecoveryState(database)).toEqual({
      revisions: [revisionB],
      legacyDocumentIds: [],
      needsAudit: false,
    });
    expect([...database.documents.keys()]).toEqual([DENIED_CONTENT_REPLICATION_DOC_ID]);
  });

  it("reconciles concurrent additions from separate database instances", async () => {
    const documents = new Map<string, StoredDocument>();
    const firstInstance = createSharedLocalDatabase(documents);
    const secondInstance = createSharedLocalDatabase(documents);

    await Promise.all([
      recordDeniedContentRevisions(firstInstance, [{ documentId: "song-1", revisionId: "1-a" }]),
      recordDeniedContentRevisions(secondInstance, [{ documentId: "song-2", revisionId: "1-b" }]),
    ]);

    expect((await getDeniedContentRecoveryState(firstInstance)).revisions).toEqual([
      { documentId: "song-1", revisionId: "1-a" },
      { documentId: "song-2", revisionId: "1-b" },
    ]);
  });

  it("does not let a concurrent clear remove a newer denied revision", async () => {
    const documents = new Map<string, StoredDocument>();
    const clearingInstance = createSharedLocalDatabase(documents);
    const recordingInstance = createSharedLocalDatabase(documents);
    const revisionA = { documentId: "outline", revisionId: "2-a" };
    const revisionB = { documentId: "outline", revisionId: "3-b" };
    await recordDeniedContentRevisions(clearingInstance, [revisionA]);

    await Promise.all([
      clearDeniedContentRevisions(clearingInstance, [revisionA]),
      recordDeniedContentRevisions(recordingInstance, [revisionB]),
    ]);

    expect((await getDeniedContentRecoveryState(clearingInstance)).revisions).toEqual([revisionB]);
  });

  it("keeps old document-ID-only entries unresolved during migration", async () => {
    const database = createSharedLocalDatabase(new Map([
      [DENIED_CONTENT_REPLICATION_DOC_ID, {
        _id: DENIED_CONTENT_REPLICATION_DOC_ID,
        _rev: "1-legacy",
        documentIds: ["old-song", "old-outline"],
      }],
    ]));

    await clearDeniedContentRevisions(database, [{ documentId: "old-song", revisionId: "9-new" }]);
    await recordDeniedContentRevisions(database, [{ documentId: "new-song", revisionId: "1-new" }]);

    expect(await getDeniedContentRecoveryState(database)).toEqual({
      revisions: [{ documentId: "new-song", revisionId: "1-new" }],
      legacyDocumentIds: ["old-song", "old-outline"],
      needsAudit: false,
    });
  });

  it("persists a durable recovery-needed marker for denials without identity", async () => {
    const database = createSharedLocalDatabase();

    await recordDeniedContentRecoveryNeeded(database);

    expect(await getDeniedContentRecoveryState(database)).toEqual({
      revisions: [],
      legacyDocumentIds: [],
      needsAudit: true,
      auditSince: 0,
    });
  });

  it("restarts the exceptional audit when a new denial has no identity", async () => {
    const database = createSharedLocalDatabase();
    await recordDeniedContentAuditPage(database, {
      scannedRevisions: [],
      missingRevisions: [],
      nextSince: 42,
      complete: false,
    });
    expect(await getDeniedContentRecoveryState(database)).toMatchObject({ auditSince: 42 });

    await recordDeniedContentRecoveryNeeded(database);

    expect(await getDeniedContentRecoveryState(database)).toMatchObject({
      needsAudit: true,
      auditSince: 0,
    });
  });

  it("persists bounded audit progress and keeps only revisions confirmed missing remotely", async () => {
    const database = createSharedLocalDatabase();
    await recordDeniedContentRecoveryNeeded(database);

    await recordDeniedContentAuditPage(database, {
      scannedRevisions: [
        { documentId: "confirmed", revisionId: "1-present" },
        { documentId: "pending", revisionId: "1-missing" },
      ],
      missingRevisions: [{ documentId: "pending", revisionId: "1-missing" }],
      nextSince: 42,
      complete: false,
    });
    expect(await getDeniedContentRecoveryState(database)).toEqual({
      revisions: [{ documentId: "pending", revisionId: "1-missing" }],
      legacyDocumentIds: [],
      needsAudit: true,
      auditSince: 42,
    });

    await recordDeniedContentAuditPage(database, {
      scannedRevisions: [{ documentId: "pending", revisionId: "1-missing" }],
      missingRevisions: [{ documentId: "pending", revisionId: "1-missing" }],
      nextSince: 43,
      complete: true,
    });
    expect(await getDeniedContentRecoveryState(database)).toEqual({
      revisions: [{ documentId: "pending", revisionId: "1-missing" }],
      legacyDocumentIds: [],
      needsAudit: false,
    });
  });

  it("does not report a failed recovery metadata write as persisted", async () => {
    const database = createSharedLocalDatabase();
    database.put = async () => { throw Object.assign(new Error("storage unavailable"), { status: 500 }); };

    await expect(recordDeniedContentRevisions(database, [
      { documentId: "song", revisionId: "1-a" },
    ])).rejects.toMatchObject({ status: 500 });
  });
});
