import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import {
  clearDeniedContentRevisions,
  copyDeniedContentRecoveryState,
  createDeniedContentRecoveryTarget,
  DENIED_CONTENT_REPLICATION_DOC_ID,
  getLocalDeniedContentChangesPage,
  getDeniedContentRecoveryState,
  getLocalDeniedContentLeafRevisions,
  recordDeniedContentAuditPage,
  recordDeniedContentRecoveryNeeded,
  recordDeniedContentRevisions,
} from "./deniedContentReplication";

const databases: PouchDB.Database[] = [];
let nextDatabase = 0;
const openDatabase = () => {
  const database = new PouchDB(`denied-content-recovery-${++nextDatabase}`, { adapter: "idb" });
  databases.push(database);
  return database;
};

const createTrackedRevisions = (count: number) => Array.from({ length: count }, (_, index) => ({
  documentId: `tracked-document-${index}`,
  revisionId: `1-revision-${index}`,
}));

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.destroy()));
});

describe("denied content recovery queue with PouchDB 9 IndexedDB", () => {
  it("keeps an exactly full queue unchanged when an already-tracked denial repeats", async () => {
    const database = openDatabase();
    const revisions = createTrackedRevisions(2048);
    await database.put({
      _id: DENIED_CONTENT_REPLICATION_DOC_ID,
      revisions,
      needsAudit: false,
      auditGeneration: 4,
    });

    await recordDeniedContentRevisions(database, [revisions[2047]]);

    expect(await getDeniedContentRecoveryState(database)).toEqual({
      revisions,
      legacyDocumentIds: [],
      needsAudit: false,
      auditGeneration: 4,
    });
  });

  it("invalidates an in-flight audit when a new denial overflows the queue", async () => {
    const firstInstance = openDatabase();
    const secondInstance = new PouchDB(firstInstance.name, { adapter: "idb" });
    databases.push(secondInstance);
    const revisions = createTrackedRevisions(2048);
    await firstInstance.put({
      _id: DENIED_CONTENT_REPLICATION_DOC_ID,
      revisions,
      needsAudit: true,
      auditSince: 81,
      auditGeneration: 7,
    });
    const staleAudit = await getDeniedContentRecoveryState(firstInstance);
    const newlyDeniedRevision = { documentId: "overflow-document", revisionId: "2-overflow" };

    await recordDeniedContentRevisions(secondInstance, [newlyDeniedRevision]);

    const afterOverflow = await getDeniedContentRecoveryState(firstInstance);
    const committed = await recordDeniedContentAuditPage(firstInstance, {
      scannedRevisions: [],
      missingRevisions: [],
      nextSince: 99,
      complete: true,
      auditGeneration: staleAudit.auditGeneration,
    });

    expect(committed).toBe(false);
    expect(afterOverflow.revisions).toHaveLength(2048);
    expect(afterOverflow.revisions).not.toContainEqual(newlyDeniedRevision);
    expect(afterOverflow).toMatchObject({
      needsAudit: true,
      auditSince: 0,
      auditGeneration: staleAudit.auditGeneration + 1,
    });
    expect(await getDeniedContentRecoveryState(secondInstance)).toMatchObject({
      needsAudit: true,
      auditSince: 0,
      auditGeneration: staleAudit.auditGeneration + 1,
    });
  });

  it("serializes concurrent overflows from independent instances and rejects the old audit", async () => {
    const firstInstance = openDatabase();
    const secondInstance = new PouchDB(firstInstance.name, { adapter: "idb" });
    databases.push(secondInstance);
    const revisions = createTrackedRevisions(2048);
    await firstInstance.put({
      _id: DENIED_CONTENT_REPLICATION_DOC_ID,
      revisions,
      needsAudit: true,
      auditSince: 50,
      auditGeneration: 12,
    });
    const staleAudit = await getDeniedContentRecoveryState(firstInstance);

    await Promise.all([
      recordDeniedContentRevisions(firstInstance, [{ documentId: "overflow-a", revisionId: "1-a" }]),
      recordDeniedContentRevisions(secondInstance, [{ documentId: "overflow-b", revisionId: "1-b" }]),
    ]);

    const current = await getDeniedContentRecoveryState(firstInstance);
    expect(current.revisions).toHaveLength(2048);
    expect(current.revisions).not.toContainEqual({ documentId: "overflow-a", revisionId: "1-a" });
    expect(current.revisions).not.toContainEqual({ documentId: "overflow-b", revisionId: "1-b" });
    expect(current).toMatchObject({
      needsAudit: true,
      auditSince: 0,
      auditGeneration: staleAudit.auditGeneration + 2,
    });

    await expect(recordDeniedContentAuditPage(secondInstance, {
      scannedRevisions: [],
      missingRevisions: [],
      nextSince: 100,
      complete: true,
      auditGeneration: staleAudit.auditGeneration,
    })).resolves.toBe(false);
    expect(await getDeniedContentRecoveryState(secondInstance)).toMatchObject({
      needsAudit: true,
      auditSince: 0,
      auditGeneration: staleAudit.auditGeneration + 2,
    });
  });

  it("keeps audit-owned overflow bounded and resumes after remote persistence is restored", async () => {
    const database = openDatabase();
    const revisions = createTrackedRevisions(2047);
    await database.put({
      _id: DENIED_CONTENT_REPLICATION_DOC_ID,
      revisions,
      needsAudit: true,
      auditSince: 0,
      auditGeneration: 15,
    });
    const auditGeneration = (await getDeniedContentRecoveryState(database)).auditGeneration;
    const scannedRevisions = [
      { documentId: "audit-a", revisionId: "1-a" },
      { documentId: "audit-b", revisionId: "1-b" },
      { documentId: "audit-c", revisionId: "1-c" },
    ];

    await expect(recordDeniedContentAuditPage(database, {
      scannedRevisions,
      missingRevisions: scannedRevisions,
      nextSince: 50,
      complete: false,
      auditGeneration,
    })).resolves.toBe(true);

    const overflowedAudit = await getDeniedContentRecoveryState(database);
    expect(overflowedAudit.revisions).toHaveLength(2048);
    expect(overflowedAudit).toMatchObject({
      needsAudit: true,
      auditSince: 0,
      auditGeneration,
    });

    // The targeted retry can persist the retained queue after permission returns.
    await clearDeniedContentRevisions(database, overflowedAudit.revisions);
    await expect(recordDeniedContentAuditPage(database, {
      scannedRevisions,
      missingRevisions: [],
      nextSince: 50,
      complete: false,
      auditGeneration,
    })).resolves.toBe(true);
    expect(await getDeniedContentRecoveryState(database)).toMatchObject({
      needsAudit: true,
      auditSince: 50,
      auditGeneration,
    });

    await expect(recordDeniedContentAuditPage(database, {
      scannedRevisions: [],
      missingRevisions: [],
      nextSince: 51,
      complete: true,
      auditGeneration,
    })).resolves.toBe(true);
    expect(await getDeniedContentRecoveryState(database)).toEqual({
      revisions: [],
      legacyDocumentIds: [],
      needsAudit: false,
      auditGeneration,
    });
  });

  it("merges concurrent local-only queue writes from independent instances", async () => {
    const firstInstance = openDatabase();
    const secondInstance = new PouchDB(firstInstance.name, { adapter: "idb" });
    databases.push(secondInstance);

    await Promise.all([
      recordDeniedContentRevisions(firstInstance, [{ documentId: "song-a", revisionId: "1-a" }]),
      recordDeniedContentRevisions(secondInstance, [{ documentId: "song-b", revisionId: "1-b" }]),
    ]);

    expect((await getDeniedContentRecoveryState(firstInstance)).revisions).toEqual([
      { documentId: "song-a", revisionId: "1-a" },
      { documentId: "song-b", revisionId: "1-b" },
    ]);
    expect(await secondInstance.get(DENIED_CONTENT_REPLICATION_DOC_ID)).toMatchObject({
      _id: DENIED_CONTENT_REPLICATION_DOC_ID,
      revisions: expect.arrayContaining([
        { documentId: "song-a", revisionId: "1-a" },
        { documentId: "song-b", revisionId: "1-b" },
      ]),
    });
  });

  it("clears a confirmed revision without removing a concurrent newer revision", async () => {
    const firstInstance = openDatabase();
    const secondInstance = new PouchDB(firstInstance.name, { adapter: "idb" });
    databases.push(secondInstance);
    const older = { documentId: "outline", revisionId: "2-old" };
    const newer = { documentId: "outline", revisionId: "3-new" };
    await recordDeniedContentRevisions(firstInstance, [older]);

    await Promise.all([
      clearDeniedContentRevisions(firstInstance, [older]),
      recordDeniedContentRevisions(secondInstance, [newer]),
    ]);

    expect((await getDeniedContentRecoveryState(firstInstance)).revisions).toEqual([newer]);
  });

  it("keeps recovery metadata local when the content database replicates", async () => {
    const local = openDatabase();
    const remote = openDatabase();
    await recordDeniedContentRevisions(local, [{ documentId: "song", revisionId: "1-leaf" }]);

    await local.replicate.to(remote, { retry: false });

    await expect(remote.get(DENIED_CONTENT_REPLICATION_DOC_ID)).rejects.toMatchObject({ status: 404 });
    expect((await getDeniedContentRecoveryState(local)).revisions).toEqual([
      { documentId: "song", revisionId: "1-leaf" },
    ]);
  });

  it("preserves denied revisions and restarts a bounded audit in a replacement database", async () => {
    const source = openDatabase();
    const replacement = openDatabase();
    await source.put({
      _id: DENIED_CONTENT_REPLICATION_DOC_ID,
      revisions: [{ documentId: "pending-song", revisionId: "4-pending" }],
      documentIds: ["legacy-outline"],
      needsAudit: true,
      auditSince: 51,
    });

    await copyDeniedContentRecoveryState(source, replacement);

    expect(await getDeniedContentRecoveryState(replacement)).toEqual({
      revisions: [{ documentId: "pending-song", revisionId: "4-pending" }],
      legacyDocumentIds: ["legacy-outline"],
      needsAudit: true,
      auditSince: 0,
      auditGeneration: 1,
    });
  });

  it("reads every local conflict leaf and preserves a deletion revision identity", async () => {
    const first = openDatabase();
    const second = openDatabase();
    await first.put({ _id: "conflicted", value: "base" });
    await first.replicate.to(second, { retry: false });
    const firstBase = await first.get("conflicted");
    const secondBase = await second.get("conflicted");
    await first.put({ ...firstBase, value: "first branch" });
    await second.put({ ...secondBase, value: "second branch" });
    await first.replicate.to(second, { retry: false });

    const conflictHead = await second.get("conflicted", { conflicts: true });
    const conflictRevisions = await getLocalDeniedContentLeafRevisions(second, "conflicted");
    expect(conflictHead._conflicts).toHaveLength(1);
    expect(conflictRevisions.map(({ revisionId }) => revisionId).sort()).toEqual(
      [conflictHead._rev, ...conflictHead._conflicts!].sort(),
    );

    await first.put({ _id: "deleted", value: "remove me" });
    const deleted = await first.get("deleted");
    const deletion = await first.remove(deleted);
    expect(await getLocalDeniedContentLeafRevisions(first, "deleted")).toEqual([
      { documentId: "deleted", revisionId: deletion.rev },
    ]);
    await first.replicate.to(second, { retry: false });
    const page = await getLocalDeniedContentChangesPage(second, 0, 50);
    const conflictRow = page.results?.find(({ id }) => id === "conflicted");
    expect(conflictRow?.changes?.map(({ rev }) => rev).sort()).toEqual(
      [conflictHead._rev, ...conflictHead._conflicts!].sort(),
    );
    expect(page.results?.find(({ id }) => id === "deleted")?.changes).toEqual([
      { rev: deletion.rev },
    ]);
  });

  it("writes recovery metadata before PouchDB advances a denied batch checkpoint", async () => {
    const local = openDatabase();
    const remote = openDatabase();
    const blockedA = await local.put({ _id: "blocked-a", type: "item" });
    const blockedB = await local.put({ _id: "blocked-b", type: "item" });
    await local.put({ _id: "permitted", type: "song" });
    const originalRemoteBulkDocs = remote.bulkDocs.bind(remote);
    const remoteBulkDocs = jest.spyOn(remote, "bulkDocs");
    remoteBulkDocs.mockImplementation(async (request: any, options: any) => {
      const docs = Array.isArray(request) ? request : request.docs;
      const permittedDocs = docs.filter((document: { _id: string }) => document._id === "permitted");
      const permittedResults = permittedDocs.length
        ? (await originalRemoteBulkDocs(permittedDocs as any, { ...options, new_edits: false } as any) ?? [])
        : [];
      return [
        { id: "blocked-a", name: "forbidden", error: "forbidden", reason: "validation" },
        { id: "blocked-b", name: "forbidden", error: "forbidden", reason: "validation" },
        ...permittedResults,
      ];
    });

    let releaseQueueWrite: (() => void) | undefined;
    let queueWriteStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { queueWriteStarted = resolve; });
    const originalLocalPut = local.put.bind(local);
    const localPut = jest.spyOn(local, "put");
    const localOnlyWrites: string[] = [];
    let checkpointSawRecoveryQueue = false;
    localPut.mockImplementation(async (document: any, options: any) => {
      if (typeof document?._id === "string" && document._id.startsWith("_local/")) {
        localOnlyWrites.push(document._id);
        if (document._id !== DENIED_CONTENT_REPLICATION_DOC_ID) {
          checkpointSawRecoveryQueue = await local.get(DENIED_CONTENT_REPLICATION_DOC_ID)
            .then(() => true, () => false);
        }
      }
      if (document?._id === DENIED_CONTENT_REPLICATION_DOC_ID) {
        queueWriteStarted?.();
        await new Promise<void>((resolve) => { releaseQueueWrite = resolve; });
      }
      return originalLocalPut(document, options);
    });

    const deniedEvents: any[] = [];
    const replication = local.replicate.to(createDeniedContentRecoveryTarget(remote, local), { retry: false });
    replication.on("denied", (event) => deniedEvents.push(event));
    await started;
    const reopenedWhileCaptureWasPending = new PouchDB(local.name, { adapter: "idb" });
    databases.push(reopenedWhileCaptureWasPending);

    expect(deniedEvents).toEqual([]);
    expect(localOnlyWrites).toEqual([DENIED_CONTENT_REPLICATION_DOC_ID]);
    await expect(remote.get("permitted")).resolves.toMatchObject({ type: "song" });

    releaseQueueWrite?.();
    const result = await replication;

    expect(result.doc_write_failures).toBe(2);
    expect(deniedEvents.map(({ id }) => id).sort()).toEqual(["blocked-a", "blocked-b"]);
    expect(localOnlyWrites.some((id) => id !== DENIED_CONTENT_REPLICATION_DOC_ID)).toBe(true);
    expect(checkpointSawRecoveryQueue).toBe(true);
    expect((await getDeniedContentRecoveryState(reopenedWhileCaptureWasPending)).revisions).toEqual([
      { documentId: "blocked-a", revisionId: blockedA.rev },
      { documentId: "blocked-b", revisionId: blockedB.rev },
    ]);
  });

  it("retains denied changes when replication is cancelled during metadata capture", async () => {
    const local = openDatabase();
    const remote = openDatabase();
    const localRevision = await local.put({ _id: "cancel-during-capture", type: "song" });
    jest.spyOn(remote, "bulkDocs").mockImplementation(async () => [
      { id: "cancel-during-capture", name: "forbidden", error: "forbidden", reason: "validation" },
    ]);
    let releaseQueueWrite: (() => void) | undefined;
    let queueWriteStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { queueWriteStarted = resolve; });
    const originalLocalPut = local.put.bind(local);
    jest.spyOn(local, "put").mockImplementation(async (document: any, options: any) => {
      if (document?._id === DENIED_CONTENT_REPLICATION_DOC_ID) {
        queueWriteStarted?.();
        await new Promise<void>((resolve) => { releaseQueueWrite = resolve; });
      }
      return originalLocalPut(document, options);
    });

    const replication = local.replicate.to(createDeniedContentRecoveryTarget(remote, local), { retry: false });
    await started;
    replication.cancel();
    releaseQueueWrite?.();
    await replication;

    expect((await getDeniedContentRecoveryState(local)).revisions).toEqual([
      { documentId: "cancel-during-capture", revisionId: localRevision.rev },
    ]);
    await expect(remote.get("cancel-during-capture")).rejects.toMatchObject({ status: 404 });
  });

  it("reopens after database disposal during metadata capture without losing the denied revision", async () => {
    const local = openDatabase();
    const remote = openDatabase();
    const denied = await local.put({ _id: "dispose-during-capture", type: "song" });
    const remoteBulkDocs = jest.spyOn(remote, "bulkDocs").mockImplementation(async () => [
      { id: "dispose-during-capture", name: "forbidden", error: "forbidden", reason: "validation" },
    ]);
    let releaseQueueWrite: (() => void) | undefined;
    let queueWriteStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { queueWriteStarted = resolve; });
    const checkpointWrites: string[] = [];
    const originalLocalPut = local.put.bind(local);
    jest.spyOn(local, "put").mockImplementation(async (document: any, options: any) => {
      if (typeof document?._id === "string" && document._id.startsWith("_local/") &&
          document._id !== DENIED_CONTENT_REPLICATION_DOC_ID) checkpointWrites.push(document._id);
      if (document?._id === DENIED_CONTENT_REPLICATION_DOC_ID) {
        queueWriteStarted?.();
        await new Promise<void>((resolve) => { releaseQueueWrite = resolve; });
      }
      return originalLocalPut(document, options);
    });

    const failed = local.replicate.to(createDeniedContentRecoveryTarget(remote, local), { retry: false })
      .then((result) => ({ result }), (error) => ({ error }));
    await started;
    databases.splice(databases.indexOf(local), 1);
    await local.close();
    releaseQueueWrite?.();
    expect("error" in (await failed)).toBe(true);

    const reopened = new PouchDB(local.name, { adapter: "idb" });
    databases.push(reopened);
    expect(checkpointWrites).toEqual([]);
    await expect(reopened.get(DENIED_CONTENT_REPLICATION_DOC_ID)).rejects.toMatchObject({ status: 404 });
    await expect(remote.get("dispose-during-capture")).rejects.toMatchObject({ status: 404 });

    remoteBulkDocs.mockRestore();
    const retryResult = await reopened.replicate.to(remote, { retry: false });
    expect(retryResult.docs_written).toBe(1);
    expect((await remote.get("dispose-during-capture"))._rev).toBe(denied.rev);
  });

  it("keeps the ordinary checkpoint unadvanced when metadata capture fails, then retries after reopening", async () => {
    const local = openDatabase();
    const remote = openDatabase();
    const denied = await local.put({ _id: "save-survives-capture-failure", type: "song" });
    const remoteBulkDocs = jest.spyOn(remote, "bulkDocs");
    remoteBulkDocs.mockImplementation(async () => [
      { id: "save-survives-capture-failure", name: "forbidden", error: "forbidden", reason: "validation" },
    ]);
    const originalLocalPut = local.put.bind(local);
    const localPut = jest.spyOn(local, "put");
    const checkpointWrites: string[] = [];
    localPut.mockImplementation(async (document: any, options: any) => {
      if (typeof document?._id === "string" && document._id.startsWith("_local/") &&
          document._id !== DENIED_CONTENT_REPLICATION_DOC_ID) {
        checkpointWrites.push(document._id);
      }
      if (document?._id === DENIED_CONTENT_REPLICATION_DOC_ID) {
        throw Object.assign(new Error("storage unavailable"), { status: 500 });
      }
      return originalLocalPut(document, options);
    });

    const failed = await local.replicate.to(createDeniedContentRecoveryTarget(remote, local), { retry: false })
      .then((result) => ({ result }), (error) => ({ error }));
    expect("error" in failed).toBe(true);
    expect(checkpointWrites).toEqual([]);
    await expect(remote.get("save-survives-capture-failure")).rejects.toMatchObject({ status: 404 });
    await expect(local.get(DENIED_CONTENT_REPLICATION_DOC_ID)).rejects.toMatchObject({ status: 404 });

    localPut.mockRestore();
    remoteBulkDocs.mockRestore();
    const reopened = new PouchDB(local.name, { adapter: "idb" });
    databases.push(reopened);
    const retryResult = await reopened.replicate.to(remote, { retry: false });

    expect(retryResult.docs_written).toBe(1);
    expect((await remote.get("save-survives-capture-failure"))._rev).toBe(denied.rev);
  });

  it("invalidates a stale audit across independent IndexedDB connections", async () => {
    const firstInstance = openDatabase();
    const secondInstance = new PouchDB(firstInstance.name, { adapter: "idb" });
    databases.push(secondInstance);
    await recordDeniedContentRecoveryNeeded(firstInstance);
    const staleAudit = await getDeniedContentRecoveryState(firstInstance);
    await firstInstance.put({ _id: "pending-new-denial", value: "still local" });

    await Promise.all([
      recordDeniedContentRecoveryNeeded(secondInstance),
      recordDeniedContentRevisions(secondInstance, [{ documentId: "pending-new-denial", revisionId: "1-local" }]),
    ]);
    const committed = await recordDeniedContentAuditPage(firstInstance, {
      scannedRevisions: [],
      missingRevisions: [],
      nextSince: 20,
      complete: true,
      auditGeneration: staleAudit.auditGeneration,
    });

    expect(committed).toBe(false);
    expect(await getDeniedContentRecoveryState(secondInstance)).toMatchObject({
      needsAudit: true,
      auditSince: 0,
      auditGeneration: staleAudit.auditGeneration + 1,
    });
    expect((await getDeniedContentRecoveryState(firstInstance)).revisions).toContainEqual({
      documentId: "pending-new-denial",
      revisionId: "1-local",
    });
  });
});
