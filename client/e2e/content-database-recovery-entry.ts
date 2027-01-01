import PouchDB from "pouchdb-browser";
import {
  acquireContentSessionLock,
  cleanupRetainedContentDatabase,
  getPersistedContentDatabaseRecovery,
  prepareContentDatabaseRecovery,
  requestContentDatabaseHealthInspection,
  retryContentDatabaseRecovery,
  runContentDatabaseRecovery,
  tryAcquireContentRecoveryLock,
  verifyRevisionBodiesAndAttachments,
} from "../src/utils/contentDatabaseRecovery";
import {
  DENIED_CONTENT_REPLICATION_DOC_ID,
  getDeniedContentRecoveryState,
  getLocalDeniedContentLeafRevisions,
  recordDeniedContentRevisions,
} from "../src/utils/deniedContentReplication";

console.log("content recovery browser entry loaded");

declare global {
  interface Window {
    runContentDatabaseRecoveryProof: () => Promise<Record<string, unknown>>;
    runDeniedQueueReplacementProof: () => Promise<Record<string, unknown>>;
    runProductionShapedRecoveryProof: (fixture: Record<string, unknown>) => Promise<Record<string, unknown>>;
    probeRecoveryLock: (mode: "shared" | "exclusive") => Promise<boolean>;
    releaseRecoveryLock: () => void;
    runRecoverySafetyRegressionProof: () => Promise<Record<string, unknown>>;
    runRecoveryHealthRevalidationProof: () => Promise<Record<string, unknown>>;
  }
}

const assert = (condition: unknown, message: string): asserts condition => {
  if (!condition) throw new Error(message);
};

const openIdb = (name: string) => new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open(name);
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error ?? new Error("indexeddb-open-failed"));
  request.onblocked = () => reject(new Error("indexeddb-open-blocked"));
});

const readLocalDocumentIds = async (databaseName: string) => {
  const database = await openIdb(`_pouch_${databaseName}`);
  try {
    return await new Promise<string[]>((resolve, reject) => {
      const transaction = database.transaction("local-store", "readonly");
      const request = transaction.objectStore("local-store").getAllKeys();
      request.onsuccess = () => resolve(request.result.map(String));
      request.onerror = () => reject(request.error ?? new Error("test-local-store-read-failed"));
    });
  } finally {
    database.close();
  }
};

window.runRecoverySafetyRegressionProof = async () => {
  const tenantId = `selection-proof-${crypto.randomUUID()}`;
  const baseDatabaseName = `worship-sync-${tenantId}`;
  const generationOne = `${baseDatabaseName}-generation-1`;
  const generationTwo = `${baseDatabaseName}-generation-2`;
  const selectedDatabase = new PouchDB(generationTwo);
  try {
    await selectedDatabase.info();
    const database = await openIdb("worshipsync-content-recovery-state");
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction("states", "readwrite");
        const store = transaction.objectStore("states");
        const key = (name: string) => JSON.stringify([window.location.origin, tenantId, name]);
        store.put({
          key: key(baseDatabaseName), tenantId, baseDatabaseName,
          status: "complete", selectedDatabaseName: generationOne, attemptCount: 1,
        });
        store.put({
          key: key(generationOne), tenantId, baseDatabaseName: generationOne,
          status: "complete", selectedDatabaseName: generationTwo, attemptCount: 1,
        });
        store.put({
          key: key(generationTwo), tenantId, baseDatabaseName: generationTwo,
          status: "deferred", selectedDatabaseName: generationTwo, attemptCount: 1,
          reason: "network-or-authentication",
        });
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error ?? new Error("selection-proof-write-aborted"));
        transaction.onerror = () => reject(transaction.error ?? new Error("selection-proof-write-failed"));
      });
    } finally {
      database.close();
    }
    const selected = await getPersistedContentDatabaseRecovery(tenantId, baseDatabaseName);
    assert(
      selected?.status === "deferred" && selected.selectedDatabaseName === generationTwo,
      "disabled recovery did not preserve the latest deferred generation",
    );

    const leaf = { documentId: "oversized-proof", revisionId: "1-leaf", deleted: false };
    const document = {
      _id: leaf.documentId,
      _rev: leaf.revisionId,
      _attachments: { huge: { digest: "md5-huge", length: 64 * 1024 * 1024 + 1 } },
    };
    const makeDb = () => {
      const calls: Array<Record<string, unknown>> = [];
      const attachmentCalls: string[] = [];
      return {
        calls,
        attachmentCalls,
        getAttachment: async (_id: string, name: string) => {
          attachmentCalls.push(name);
          return new Uint8Array();
        },
        bulkGet: async (options: Record<string, unknown>) => {
          calls.push(options);
          return { results: [{ id: leaf.documentId, docs: [{ ok: document }] }] };
        },
      };
    };
    const source = makeDb();
    const replacement = makeDb();
    const attachmentVerified = await verifyRevisionBodiesAndAttachments(
      source as never,
      replacement as never,
      [leaf],
      new Set(),
    );
    assert(!attachmentVerified, "oversized attachment unexpectedly passed verification");
    assert(source.calls.length === 1 && source.calls.every((call) => call.attachments !== true),
      "oversized source attachment body was fetched before limit validation");
    assert(replacement.calls.length === 1 && replacement.calls.every((call) => call.attachments !== true),
      "oversized replacement attachment body was fetched before limit validation");
    assert(source.attachmentCalls.length === 0 && replacement.attachmentCalls.length === 0,
      "oversized attachment was fetched before limit validation");

    const multiAttachmentDocument = {
      _id: leaf.documentId,
      _rev: leaf.revisionId,
      _attachments: {
        first: { digest: "md5-first", length: 40 * 1024 * 1024 },
        second: { digest: "md5-second", length: 25 * 1024 * 1024 },
      },
    };
    const cumulativeSource = makeDb();
    const cumulativeReplacement = makeDb();
    cumulativeSource.bulkGet = async (options) => {
      cumulativeSource.calls.push(options);
      return { results: [{ id: leaf.documentId, docs: [{ ok: multiAttachmentDocument }] }] };
    };
    cumulativeReplacement.bulkGet = async (options) => {
      cumulativeReplacement.calls.push(options);
      return { results: [{ id: leaf.documentId, docs: [{ ok: multiAttachmentDocument }] }] };
    };
    const cumulativeVerified = await verifyRevisionBodiesAndAttachments(
      cumulativeSource as never,
      cumulativeReplacement as never,
      [leaf],
      new Set(),
    );
    assert(!cumulativeVerified, "multiple oversized attachments unexpectedly passed verification");
    assert(cumulativeSource.calls.length === 1 && cumulativeSource.calls.every((call) => call.attachments !== true),
      "per-revision cumulative attachment limit was checked after loading bodies");
    assert(cumulativeSource.attachmentCalls.length === 0 && cumulativeReplacement.attachmentCalls.length === 0,
      "cumulative per-revision limit loaded an attachment body");

    return { selectedDatabaseName: selected.selectedDatabaseName, oversizedBodyRequests: 0, cumulativeBodyRequests: 0 };
  } finally {
    await selectedDatabase.destroy().catch(() => undefined);
  }
};

window.runRecoveryHealthRevalidationProof = async () => {
  const tenantId = `health-revalidation-proof-${crypto.randomUUID()}`;
  const staleEligibleDatabaseName = `worship-sync-${tenantId}-eligible`;
  const staleDeferredDatabaseName = `worship-sync-${tenantId}-deferred`;
  const incompleteDatabaseName = `worship-sync-${tenantId}-incomplete`;
  const databases = [staleEligibleDatabaseName, staleDeferredDatabaseName, incompleteDatabaseName];
  const activeDatabases: PouchDB.Database[] = [];
  const metrics = {
    documentCount: 1,
    metadataBytes: 8_322_999,
    nodeEntries: 136_916,
    uniqueRevisionCount: 2_418,
    duplicateNodeEntries: 134_498,
    leafEntries: 180,
    uniqueLeafCount: 180,
    duplicateLeafEntries: 0,
    complexDocumentCount: 1,
  };
  const stateKey = (databaseName: string) => JSON.stringify([
    window.location.origin,
    tenantId,
    databaseName,
  ]);
  const saveRecord = async (record: Record<string, unknown>) => {
    const stateDatabase = await openIdb("worshipsync-content-recovery-state");
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = stateDatabase.transaction("states", "readwrite");
        transaction.objectStore("states").put(record);
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error ?? new Error("health-proof-write-aborted"));
        transaction.onerror = () => reject(transaction.error ?? new Error("health-proof-write-failed"));
      });
    } finally {
      stateDatabase.close();
    }
  };
  const readRecord = async (databaseName: string) => {
    const stateDatabase = await openIdb("worshipsync-content-recovery-state");
    try {
      return await new Promise<Record<string, unknown> | undefined>((resolve, reject) => {
        const transaction = stateDatabase.transaction("states", "readonly");
        const request = transaction.objectStore("states").get(stateKey(databaseName));
        request.onsuccess = () => resolve(request.result as Record<string, unknown> | undefined);
        request.onerror = () => reject(request.error ?? new Error("health-proof-read-failed"));
      });
    } finally {
      stateDatabase.close();
    }
  };
  try {
    for (const name of databases) {
      const database = new PouchDB(name);
      activeDatabases.push(database);
      await database.info();
      await database.put({ _id: "saved-before-health-recheck", name: "Saved content" });
    }
    await saveRecord({
      key: stateKey(staleEligibleDatabaseName), tenantId,
      baseDatabaseName: staleEligibleDatabaseName, version: 1,
      status: "eligible", healthClassification: "recovery-required",
      selectedDatabaseName: staleEligibleDatabaseName, originalMetrics: metrics,
      attemptCount: 0,
    });
    await saveRecord({
      key: stateKey(staleDeferredDatabaseName), tenantId,
      baseDatabaseName: staleDeferredDatabaseName, version: 1,
      status: "deferred", reason: "single-context-prerequisite",
      healthClassification: "recovery-required",
      selectedDatabaseName: staleDeferredDatabaseName, originalMetrics: metrics,
      attemptCount: 0,
    });
    await saveRecord({
      key: stateKey(incompleteDatabaseName), tenantId,
      baseDatabaseName: incompleteDatabaseName, version: 1,
      status: "eligible", healthClassification: "recovery-required",
      selectedDatabaseName: incompleteDatabaseName, originalMetrics: metrics,
      attemptCount: 0,
    });

    const eligibleResult = await prepareContentDatabaseRecovery({
      tenantId,
      baseDatabaseName: staleEligibleDatabaseName,
    });
    const deferredResult = await prepareContentDatabaseRecovery({
      tenantId,
      baseDatabaseName: staleDeferredDatabaseName,
    });
    assert(eligibleResult.status === "healthy" && eligibleResult.selectedDatabaseName === staleEligibleDatabaseName,
      "a stale eligibility record was not cleared after a complete healthy inspection");
    assert(deferredResult.status === "healthy" && deferredResult.selectedDatabaseName === staleDeferredDatabaseName,
      "a stale same-storage prerequisite banner remained after a complete healthy inspection");
    assert((await activeDatabases[0].get("saved-before-health-recheck")).name === "Saved content",
      "healthy revalidation changed the selected database's saved content");

    const originalWorker = window.Worker;
    Object.defineProperty(window, "Worker", {
      configurable: true,
      value: class {
        onerror: ((event: ErrorEvent) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        terminate() {}
        postMessage() {
          queueMicrotask(() => this.onerror?.(new ErrorEvent("error")));
        }
      },
    });
    let incompleteResult;
    try {
      incompleteResult = await prepareContentDatabaseRecovery({
        tenantId,
        baseDatabaseName: incompleteDatabaseName,
      });
    } finally {
      Object.defineProperty(window, "Worker", { configurable: true, value: originalWorker });
    }
    const retainedEligibility = await readRecord(incompleteDatabaseName);
    assert(incompleteResult.status === "optimizing" &&
      retainedEligibility?.status === "eligible" &&
      retainedEligibility.healthClassification === "recovery-required",
    "an incomplete reinspection cleared previously confirmed pathology");

    return {
      staleEligibleCleared: eligibleResult.status,
      staleDeferredCleared: deferredResult.status,
      selectedDatabasesPreserved: true,
      incompleteInspectionPreservedEligibility: true,
    };
  } finally {
    for (const database of activeDatabases) await database.destroy().catch(() => undefined);
    const stateDatabase = await openIdb("worshipsync-content-recovery-state");
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = stateDatabase.transaction("states", "readwrite");
        const store = transaction.objectStore("states");
        databases.forEach((name) => store.delete(stateKey(name)));
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error ?? new Error("health-proof-cleanup-aborted"));
        transaction.onerror = () => reject(transaction.error ?? new Error("health-proof-cleanup-failed"));
      });
    } finally {
      stateDatabase.close();
    }
  }
};

const duplicateIndexedDbTreeForFixture = async (databaseName: string, documentId: string, copies = 350) => {
  // Test fixture only: reproduce repeated rev-tree entries inside real Chromium IndexedDB.
  const database = await openIdb(`_pouch_${databaseName}`);
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction("document-store", "readwrite");
      const store = transaction.objectStore("document-store");
      const request = store.get(documentId);
      request.onsuccess = () => {
        if (!request.result) {
          transaction.abort();
          reject(new Error("test-metadata-row-missing"));
          return;
        }
        const row = request.result as { id: string; data: string | Record<string, unknown> };
        const serialized = typeof row.data === "string";
        const metadata = (serialized ? JSON.parse(row.data as string) : row.data) as {
          rev_tree?: Array<{ pos: number; ids: unknown }>;
        };
        if (!Array.isArray(metadata.rev_tree) || metadata.rev_tree.length === 0) {
          transaction.abort();
          reject(new Error("test-rev-tree-missing"));
          return;
        }
        metadata.rev_tree = Array.from({ length: copies }, () =>
          metadata.rev_tree!.map((branch) => structuredClone(branch)),
        ).flat();
        store.put({ ...row, data: serialized ? JSON.stringify(metadata) : metadata });
      };
      request.onerror = () => reject(request.error ?? new Error("test-metadata-read-failed"));
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error("test-metadata-write-aborted"));
      transaction.onerror = () => reject(transaction.error ?? new Error("test-metadata-write-failed"));
    });
  } finally {
    database.close();
  }
};

const seedReplicas = async (baseName: string, extraDocumentCount = 0) => {
  const remote = new PouchDB(`${baseName}-remote`);
  const source = new PouchDB(baseName);
  await Promise.all([remote.info(), source.info()]);
  const pathologyId = `${baseName}-pathology`;
  const firstPathologyRevision = await remote.put({ _id: pathologyId, text: "first" });
  const pathology = await remote.put({
    _id: pathologyId,
    _rev: firstPathologyRevision.rev,
    text: "saved content",
    _attachments: {
      "saved.txt": {
        content_type: "text/plain",
        data: btoa("attachment remains readable"),
      },
    },
  });
  const conflict = await remote.bulkDocs([{
    _id: pathologyId,
    _rev: "1-conflictleaf",
    _revisions: { start: 1, ids: ["conflictleaf"] },
    text: "retained conflict",
  }], { new_edits: false });
  assert(!conflict.some((row: { error?: unknown }) => row.error), "fixture conflict was rejected");

  const tombstoneId = `${baseName}-deleted`;
  const live = await remote.put({ _id: tombstoneId, text: "will be deleted" });
  const tombstone = await remote.remove({ _id: tombstoneId, _rev: live.rev });
  const tombstoneRevision = tombstone.rev;
  for (let index = 0; index < extraDocumentCount; index += 1) {
    await remote.put({ _id: `${baseName}-extra-${index}`, sequence: index });
  }
  await remote.replicate.to(source);
  const media = await source.put({ _id: "media", localOnly: true });
  await source.put({
    _id: "media",
    _rev: media.rev,
    localOnly: true,
    _attachments: {
      "local-media.txt": {
        content_type: "text/plain",
        data: btoa("local media document"),
      },
    },
  });
  await duplicateIndexedDbTreeForFixture(source.name, pathologyId);
  return { remote, source, pathologyId, tombstoneId, tombstoneRevision };
};

const recoveryOptions = (tenantId: string, source: PouchDB.Database, remote: PouchDB.Database) => ({
  tenantId,
  baseDatabaseName: source.name,
  sourceDb: source,
  remoteDb: remote,
  remoteSourceDatabaseName: remote.name,
  replicationOptions: { batch_size: 150, batches_limit: 15 },
  isExclusive: () => true,
  isCurrent: () => true,
});

const ageRecoveryInspection = async (tenantId: string, databaseName: string) => {
  const database = await openIdb("worshipsync-content-recovery-state");
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction("states", "readwrite");
      const store = transaction.objectStore("states");
      const request = store.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const record = cursor.value as { tenantId?: string; baseDatabaseName?: string; [key: string]: unknown };
        if (record.tenantId === tenantId && record.baseDatabaseName === databaseName) {
          cursor.update({
            ...record,
            lastSuccessfulInspectionAt: 0,
            lastInspectionAttemptAt: 0,
            retryAfter: 0,
          });
        }
        cursor.continue();
      };
      request.onerror = () => reject(request.error ?? new Error("test-recovery-state-read-failed"));
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error("test-recovery-state-write-aborted"));
    });
  } finally {
    database.close();
  }
};

const ageRecoveryCleanup = async (key: string, cleanupAfter: number) => {
  const database = await openIdb("worshipsync-content-recovery-state");
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction("states", "readwrite");
      const store = transaction.objectStore("states");
      const request = store.get(key);
      request.onsuccess = () => {
        if (!request.result) {
          transaction.abort();
          reject(new Error("test-recovery-cleanup-record-missing"));
          return;
        }
        store.put({ ...request.result, cleanupAfter });
      };
      request.onerror = () => reject(request.error ?? new Error("test-recovery-cleanup-read-failed"));
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error("test-recovery-cleanup-write-aborted"));
      transaction.onerror = () => reject(transaction.error ?? new Error("test-recovery-cleanup-write-failed"));
    });
  } finally {
    database.close();
  }
};

window.probeRecoveryLock = async (mode) => {
  const lease = mode === "shared"
    ? await acquireContentSessionLock("browser-lock-fixture")
    : await tryAcquireContentRecoveryLock("browser-lock-fixture");
  if (!lease) return false;
  lockLease = lease;
  return true;
};
let lockLease: { release: () => void } | null = null;
window.releaseRecoveryLock = () => {
  lockLease?.release();
  lockLease = null;
};

window.runContentDatabaseRecoveryProof = async () => {
  const prefix = `content-recovery-${crypto.randomUUID()}`;
  const createdDatabases: PouchDB.Database[] = [];
  let stage = "startup";
  const observeWorkers = () => {
    const NativeWorker = window.Worker;
    let count = 0;
    window.Worker = class extends NativeWorker {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        count += 1;
        super(...args);
      }
    };
    return { count: () => count, restore: () => { window.Worker = NativeWorker; } };
  };

  try {
    stage = "fresh and healthy startup";
    const freshBase = `${prefix}-fresh`;
    const workers = observeWorkers();
    const freshFirst = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-fresh-tenant`, baseDatabaseName: freshBase,
    });
    const scansAfterFresh = workers.count();
    const freshSecond = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-fresh-tenant`, baseDatabaseName: freshBase,
    });
    assert(freshFirst.status === "healthy" && freshSecond.status === "healthy", "fresh database did not bypass recovery");
    assert(workers.count() === scansAfterFresh, "fresh healthy marker was rescanned at startup");

    const healthyBase = `${prefix}-healthy`;
    const healthyDb = new PouchDB(healthyBase);
    createdDatabases.push(healthyDb);
    await healthyDb.put({ _id: "ordinary", value: true });
    const healthyFirst = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-healthy-tenant`, baseDatabaseName: healthyBase,
    });
    const scansAfterHealthy = workers.count();
    const healthySecond = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-healthy-tenant`, baseDatabaseName: healthyBase,
    });
    assert(healthyFirst.status === "healthy" && healthySecond.status === "healthy", "healthy database became eligible");
    assert(workers.count() === scansAfterHealthy, "healthy database was scanned again");
    workers.restore();

    const healthyRemote = new PouchDB(`${healthyBase}-remote`);
    createdDatabases.push(healthyRemote);
    await healthyRemote.put({ _id: "ordinary", value: true });
    await healthyDb.replicate.from(healthyRemote);
    assert(
      await requestContentDatabaseHealthInspection(`${prefix}-healthy-tenant`, healthyBase),
      "credible diagnostic did not request a targeted health inspection",
    );
    await duplicateIndexedDbTreeForFixture(healthyBase, "ordinary", 1_200);
    const becamePathological = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-healthy-tenant`, baseDatabaseName: healthyBase,
    });
    assert(becamePathological.status === "optimizing", "a previously healthy database was not reinspected after its health interval");
    const firstHealthyRecovery = await runContentDatabaseRecovery(
      recoveryOptions(`${prefix}-healthy-tenant`, healthyDb, healthyRemote),
    );
    assert(firstHealthyRecovery.status === "complete", "later pathology was not recovered");
    const firstGeneration = new PouchDB(firstHealthyRecovery.record.selectedDatabaseName);
    createdDatabases.push(firstGeneration);
    assert(
      await requestContentDatabaseHealthInspection(`${prefix}-healthy-tenant`, firstGeneration.name),
      "credible diagnostic did not request an inspection of the active recovered generation",
    );
    await duplicateIndexedDbTreeForFixture(firstGeneration.name, "ordinary", 1_200);
    const recoveredAgain = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-healthy-tenant`, baseDatabaseName: healthyBase,
    });
    assert(recoveredAgain.status === "optimizing" && recoveredAgain.selectedDatabaseName === firstGeneration.name,
      "a previously recovered generation was not reinspected for later pathology");
    const secondHealthyRecovery = await runContentDatabaseRecovery(
      recoveryOptions(`${prefix}-healthy-tenant`, firstGeneration, healthyRemote),
    );
    assert(secondHealthyRecovery.status === "complete", "previously recovered generation did not recover again");
    assert(secondHealthyRecovery.record.selectedDatabaseName !== firstHealthyRecovery.record.selectedDatabaseName,
      "subsequent recovery reused an earlier generation name");
    const latestAfterDisable = await getPersistedContentDatabaseRecovery(`${prefix}-healthy-tenant`, healthyBase);
    assert(latestAfterDisable?.selectedDatabaseName === secondHealthyRecovery.record.selectedDatabaseName,
      "recovery configuration lookup selected an older generation");
    await healthyDb.put({ _id: "unsynced-earlier-generation-edit", value: "retain" });
    const expiredFirstCleanup = Date.now() - 1;
    await ageRecoveryCleanup(firstHealthyRecovery.record.key, expiredFirstCleanup);
    const earlierGenerationCleanup = await cleanupRetainedContentDatabase(
      { ...firstHealthyRecovery.record, cleanupAfter: expiredFirstCleanup },
      () => true,
    );
    assert(earlierGenerationCleanup === "retained-after-changes" || earlierGenerationCleanup === "deferred",
      `earlier-generation cleanup returned an unsafe outcome (${earlierGenerationCleanup})`);
    const retainedBeforeChain = new PouchDB(healthyBase);
    const retainedBeforeChainEdit = await retainedBeforeChain.get("unsynced-earlier-generation-edit");
    assert(retainedBeforeChainEdit.value === "retain",
      "earlier-generation cleanup deleted a later local edit");
    const expiredChainCleanup = Date.now() - 1;
    await ageRecoveryCleanup(secondHealthyRecovery.record.key, expiredChainCleanup);
    const fullGenerationChainCleanup = await cleanupRetainedContentDatabase(
      { ...secondHealthyRecovery.record, cleanupAfter: expiredChainCleanup },
      () => true,
    );
    const retainedAfterChain = new PouchDB(healthyBase);
    const retainedAfterChainEdit = await retainedAfterChain.get("unsynced-earlier-generation-edit");
    assert((fullGenerationChainCleanup === "retained-after-changes" || fullGenerationChainCleanup === "deferred") &&
      retainedBeforeChainEdit.value === "retain" && retainedAfterChainEdit.value === "retain",
    `cleanup of the latest generation failed to preserve an older changed ancestor (before=${String(retainedBeforeChainEdit.value)}, after=${String(retainedAfterChainEdit.value)}, outcome=${fullGenerationChainCleanup})`);
    await retainedBeforeChain.close();
    await retainedAfterChain.close();

    stage = "successful recovery with small whole-database metadata reduction";
    const smallReductionBase = `${prefix}-small-reduction`;
    const smallReduction = await seedReplicas(smallReductionBase, 1_200);
    createdDatabases.push(smallReduction.remote, smallReduction.source);
    const smallReductionPrepared = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-small-reduction-tenant`, baseDatabaseName: smallReduction.source.name,
    });
    assert(smallReductionPrepared.status === "optimizing", "small-reduction fixture pathology was not detected");
    const smallReductionResult = await runContentDatabaseRecovery(
      recoveryOptions(`${prefix}-small-reduction-tenant`, smallReduction.source, smallReduction.remote),
    );
    assert(smallReductionResult.status === "complete", "recovery rejected a pathological tree with large healthy metadata");
    assert(
      smallReductionResult.record.replacementMetrics!.metadataBytes >= smallReductionResult.record.originalMetrics!.metadataBytes * 0.5,
      "small-reduction fixture did not retain at least half of whole-database metadata",
    );

    stage = "pathology detection and interrupted replication";
    const baseName = `${prefix}-resume`;
    const { remote, source, pathologyId, tombstoneId, tombstoneRevision } = await seedReplicas(baseName, 170);
    createdDatabases.push(remote, source);
    const recoveryQueueLeaves = await getLocalDeniedContentLeafRevisions(source, pathologyId);
    assert(recoveryQueueLeaves.length === 2, "recovery fixture did not retain both conflict leaves");
    await recordDeniedContentRevisions(source, recoveryQueueLeaves);
    const before = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-resume-tenant`, baseDatabaseName: source.name,
    });
    assert(before.status === "optimizing", "pathological IndexedDB tree was not detected");
    assert((before.record?.originalMetrics?.duplicateNodeEntries ?? 0) > 1_000, "pathology metric did not include repeated nodes");

    const abortController = new AbortController();
    let interrupted = false;
    const interruptedAttempt = await runContentDatabaseRecovery({
      ...recoveryOptions(`${prefix}-resume-tenant`, source, remote),
      signal: abortController.signal,
      replicationOptions: { batch_size: 1, batches_limit: 1 },
      onReplicationProgress: (_read, written) => {
        if (!interrupted && written > 0) {
          interrupted = true;
          abortController.abort();
        }
      },
    });
    assert(
      interrupted,
      `test did not interrupt an active replacement replication: ${JSON.stringify({ status: interruptedAttempt.status, reason: interruptedAttempt.status === "deferred" ? interruptedAttempt.reason : undefined, localDocumentIds: await readLocalDocumentIds(source.name) })}`,
    );
    assert(interruptedAttempt.status === "deferred" && interruptedAttempt.record.status === "running", "interrupted recovery did not remain resumable");

    stage = "resume and verify replacement";
    await ageRecoveryInspection(`${prefix}-resume-tenant`, source.name);
    const memoryBefore = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize ?? null;
    const recoveryStartedAt = performance.now();
    let sampledHeapPeak = memoryBefore;
    const recoveryPhases: string[] = [];
    const auditProgress: Array<{ completed: number; total: number }> = [];
    const replicationProgress: Array<{ docsRead: number; docsWritten: number }> = [];
    const verificationProgress: Array<{ completed: number; total: number }> = [];
    const heapSampler = window.setInterval(() => {
      const value = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize;
      if (typeof value === "number") sampledHeapPeak = Math.max(sampledHeapPeak ?? 0, value);
    }, 20);
    const resumed = await runContentDatabaseRecovery({
      ...recoveryOptions(`${prefix}-resume-tenant`, source, remote),
      onPhase: (phase) => { if (phase) recoveryPhases.push(phase); },
      onAuditProgress: (completed, total) => auditProgress.push({ completed, total }),
      onReplicationProgress: (docsRead, docsWritten) => replicationProgress.push({ docsRead, docsWritten }),
      onVerificationProgress: (completed, total) => verificationProgress.push({ completed, total }),
    });
    window.clearInterval(heapSampler);
    const recoveryDurationMs = Math.round(performance.now() - recoveryStartedAt);
    const memoryAfter = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize ?? null;
    assert(resumed.status === "complete", `retry did not complete: ${resumed.status}`);
    assert(resumed.record.originalMetrics?.duplicateNodeEntries! > 1_000, "original complexity was not recorded");
    assert(resumed.record.replacementMetrics?.duplicateNodeEntries === 0, "replacement retained duplicate nodes");
    assert(resumed.record.replacementMetrics!.duplicateNodeEntries === 0, "replacement retained duplicate nodes");
    assert(recoveryPhases.join(",") === "audit,media,replication,verification", "recovery phases were missing or out of order");
    assert(auditProgress.at(-1)?.completed === auditProgress.at(-1)?.total && (auditProgress.at(-1)?.total ?? 0) > 0,
      "bounded revision audit did not report accurate completed/total progress");
    assert(replicationProgress.some(({ docsRead }) => docsRead > 0), "replication did not report downloaded item counts");
    assert(verificationProgress.at(-1)?.completed === verificationProgress.at(-1)?.total && (verificationProgress.at(-1)?.total ?? 0) > 0,
      "verification did not report accurate completed/total progress");

    const replacement = new PouchDB(resumed.record.selectedDatabaseName);
    createdDatabases.push(replacement);
    const copiedRecoveryState = await getDeniedContentRecoveryState(replacement);
    assert(
      JSON.stringify(copiedRecoveryState.revisions) === JSON.stringify(recoveryQueueLeaves),
      "database replacement discarded denied revision identities",
    );
    assert(
      await replacement.get(DENIED_CONTENT_REPLICATION_DOC_ID).then(() => true, () => false),
      "replacement database did not persist the local-only denied recovery record",
    );
    const winner = await replacement.get(pathologyId, { conflicts: true, attachments: true });
    assert(winner.text === "saved content", "replacement winner body changed");
    assert((winner._conflicts ?? []).length === 1, "replacement lost a real conflict leaf");
    const attachment = await replacement.getAttachment(pathologyId, "saved.txt");
    assert(await attachment.text() === "attachment remains readable", "replacement attachment body changed");
    const deletedRevision = await replacement.bulkGet({ docs: [{ id: tombstoneId, rev: tombstoneRevision }] });
    assert(deletedRevision.results[0].docs[0].ok._deleted === true, "replacement lost the deleted leaf");
    const media = await replacement.get("media", { attachments: true });
    assert(media.localOnly === true, "replacement lost the non-replicated local media document");
    assert(await replacement.getAttachment("media", "local-media.txt").then((body) => body.text()) === "local media document", "replacement lost the local media attachment");

    const followup = await replacement.put({ _id: "after-recovery-edit", value: "saved normally" });
    const pushResult = await replacement.replicate.to(remote);
    assert(pushResult.doc_write_failures === 0, "post-recovery replication reported write failures");
    assert((await remote.get("after-recovery-edit"))._rev === followup.rev, "post-recovery edit did not sync normally");
    assert((await source.info()).doc_count > 0, "original replica was removed during recovery");
    await source.close();
    const sourceAfterClose = new PouchDB(source.name);
    await sourceAfterClose.close();
    assert(
      await cleanupRetainedContentDatabase(resumed.record, () => true) === "not-due",
      "original replica was cleaned before the rollback period elapsed",
    );
    const expiredCleanup = Date.now() - 1;
    await ageRecoveryCleanup(resumed.record.key, expiredCleanup);
    const unchangedOriginalCleanup = await cleanupRetainedContentDatabase(
      { ...resumed.record, cleanupAfter: expiredCleanup },
      () => true,
    );
    assert(unchangedOriginalCleanup === "cleaned",
      `unchanged original replica was not cleaned after the rollback period (outcome=${unchangedOriginalCleanup})`);

    stage = "rollback cleanup and retention";
    stage = "create changed-original fixture";
    const changedOriginalBase = `${prefix}-changed-original`;
    const changedOriginal = await seedReplicas(changedOriginalBase);
    createdDatabases.push(changedOriginal.remote, changedOriginal.source);
    stage = "prepare changed-original fixture";
    const changedPrepared = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-changed-original-tenant`, baseDatabaseName: changedOriginal.source.name,
    });
    assert(changedPrepared.status === "optimizing", "post-cutover-edit fixture pathology was not detected");
    stage = "recover changed-original fixture";
    const changedRecovery = await runContentDatabaseRecovery(recoveryOptions(`${prefix}-changed-original-tenant`, changedOriginal.source, changedOriginal.remote));
    assert(changedRecovery.status === "complete", "post-cutover-edit fixture recovery did not complete");
    stage = "edit original after cutover";
    await changedOriginal.source.put({ _id: "old-client-edit", value: "must remain retained" });
    await changedOriginal.source.close();
    stage = "verify changed-original retention";
    const expiredChangedCleanup = Date.now() - 1;
    await ageRecoveryCleanup(changedRecovery.record.key, expiredChangedCleanup);
    const changedCleanup = await cleanupRetainedContentDatabase(
      { ...changedRecovery.record, cleanupAfter: expiredChangedCleanup },
      () => true,
    );
    assert(changedCleanup === "retained-after-changes", "cleanup deleted or ignored a changed original replica");
    const retainedOriginal = new PouchDB(changedOriginal.source.name);
    createdDatabases.push(retainedOriginal);
    assert((await retainedOriginal.get("old-client-edit")).value === "must remain retained", "cleanup lost an edit made to the original after cutover");

    stage = "missing replacement after cutover";
    const missingReplacementBase = `${prefix}-missing-replacement`;
    const missingReplacement = await seedReplicas(missingReplacementBase);
    createdDatabases.push(missingReplacement.remote, missingReplacement.source);
    const missingReplacementPrepared = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-missing-replacement-tenant`, baseDatabaseName: missingReplacement.source.name,
    });
    assert(missingReplacementPrepared.status === "optimizing", "missing-replacement pathology was not detected");
    const missingReplacementRecovery = await runContentDatabaseRecovery(
      recoveryOptions(`${prefix}-missing-replacement-tenant`, missingReplacement.source, missingReplacement.remote),
    );
    assert(missingReplacementRecovery.status === "complete", "missing-replacement fixture recovery did not complete");
    const persistedSelectionWithRecoveryPaused = await getPersistedContentDatabaseRecovery(
      `${prefix}-missing-replacement-tenant`,
      missingReplacement.source.name,
    );
    assert(
      persistedSelectionWithRecoveryPaused?.status === "complete" &&
        persistedSelectionWithRecoveryPaused.selectedDatabaseName === missingReplacementRecovery.record.selectedDatabaseName,
      "completed generation was not honored when recovery startup was paused",
    );
    const lostReplacement = new PouchDB(missingReplacementRecovery.record.selectedDatabaseName);
    createdDatabases.push(lostReplacement);
    await lostReplacement.destroy();
    const missingReplacementState = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-missing-replacement-tenant`, baseDatabaseName: missingReplacement.source.name,
    });
    const persistedMissingReplacementState = await getPersistedContentDatabaseRecovery(
      `${prefix}-missing-replacement-tenant`,
      missingReplacement.source.name,
    );
    assert(
      missingReplacementState.status === "deferred" &&
        missingReplacementState.reason === "replacement-missing-after-cutover" &&
        missingReplacementState.selectedDatabaseName === missingReplacementRecovery.record.selectedDatabaseName &&
        persistedMissingReplacementState?.status === "deferred" &&
        persistedMissingReplacementState.reason === "replacement-missing-after-cutover",
      "missing completed replacement silently selected the older original",
    );
    assert((await missingReplacement.source.info()).doc_count > 0, "missing-replacement deferral changed the retained original");

    stage = "offline revision deferral";
    const unsafeBase = `${prefix}-unsafe`;
    const unsafe = await seedReplicas(unsafeBase);
    createdDatabases.push(unsafe.remote, unsafe.source);
    await unsafe.source.put({ _id: `${unsafeBase}-offline-edit`, value: "not on remote" });
    const unsafePrepared = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-unsafe-tenant`, baseDatabaseName: unsafe.source.name,
    });
    assert(unsafePrepared.status === "optimizing", "unsafe pathology was not detected");
    const refused = await runContentDatabaseRecovery(recoveryOptions(`${prefix}-unsafe-tenant`, unsafe.source, unsafe.remote));
    assert(refused.status === "deferred" && refused.reason === "local-revisions-not-acknowledged", "unsynchronized live revision was not protected");
    assert(refused.record.missingRevisionCount === 1, "missing-revision count was not reported");
    assert((await unsafe.source.get(`${unsafeBase}-offline-edit`)).value === "not on remote", "deferred recovery changed the original offline edit");
    const disabledAfterDeferral = await getPersistedContentDatabaseRecovery(
      `${prefix}-unsafe-tenant`,
      unsafe.source.name,
    );
    assert(
      disabledAfterDeferral?.status === "deferred" &&
        disabledAfterDeferral.reason === "recovery-disabled-after-deferral" &&
        disabledAfterDeferral.selectedDatabaseName === unsafe.source.name,
      "pausing a deferred recovery re-enabled ordinary sync",
    );

    stage = "unrecognized local control state";
    const localStateBase = `${prefix}-local-state`;
    const localState = await seedReplicas(localStateBase);
    createdDatabases.push(localState.remote, localState.source);
    await localState.source.put({ _id: "_local/custom-app-state", value: "must be accounted for" });
    const localStatePrepared = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-local-state-tenant`, baseDatabaseName: localState.source.name,
    });
    assert(localStatePrepared.status === "optimizing", "local-state pathology was not detected");
    const localStateResult = await runContentDatabaseRecovery(
      recoveryOptions(`${prefix}-local-state-tenant`, localState.source, localState.remote),
    );
    assert(
      localStateResult.status === "deferred" && localStateResult.reason === "local-state-unaccounted",
      "unrecognized PouchDB local-store state did not defer recovery",
    );

    stage = "authentication failure deferral";
    const authBase = `${prefix}-auth`;
    const auth = await seedReplicas(authBase);
    createdDatabases.push(auth.remote, auth.source);
    const authPrepared = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-auth-tenant`, baseDatabaseName: auth.source.name,
    });
    assert(authPrepared.status === "optimizing", "auth fixture pathology was not detected");
    const originalRevsDiff = auth.remote.revsDiff.bind(auth.remote);
    (auth.remote as unknown as { revsDiff: () => Promise<never> }).revsDiff = async () => {
      throw Object.assign(new Error("unauthorized"), { status: 401 });
    };
    const authFailure = await runContentDatabaseRecovery(recoveryOptions(`${prefix}-auth-tenant`, auth.source, auth.remote));
    (auth.remote as unknown as { revsDiff: typeof auth.remote.revsDiff }).revsDiff = originalRevsDiff;
    assert(authFailure.status === "deferred" && authFailure.reason === "network-or-authentication", "authentication failure did not defer recovery");
    assert(!await retryContentDatabaseRecovery(authFailure.record), "recovery retry ignored its backoff");
    (auth.remote as unknown as { revsDiff: () => Promise<never> }).revsDiff = async () => {
      throw Object.assign(new TypeError("Failed to fetch"), { status: 0 });
    };
    const networkFailure = await runContentDatabaseRecovery(recoveryOptions(`${prefix}-auth-tenant`, auth.source, auth.remote));
    (auth.remote as unknown as { revsDiff: typeof auth.remote.revsDiff }).revsDiff = originalRevsDiff;
    assert(networkFailure.status === "deferred" && networkFailure.reason === "network-or-authentication", "network failure did not defer recovery");
    assert((await auth.source.info()).doc_count > 0, "authentication failure removed the original replica");

    stage = "complete";
    return {
      freshAndHealthyBypass: true,
      healthyReinspectionAndSecondGeneration: true,
      recoverySucceededWithLessThanFiftyPercentMetadataReduction: true,
      targetedDiagnosticReinspection: true,
      cleanupPreservedEarlierChangedGeneration: true,
      detectedDuplicateNodes: before.record?.originalMetrics?.duplicateNodeEntries,
      interruptedThenResumed: true,
      recoveryProgress: {
        phases: recoveryPhases,
        audit: auditProgress.at(-1),
        downloadedItems: replicationProgress.at(-1)?.docsRead,
        verification: verificationProgress.at(-1),
      },
      replacementDuplicateNodes: resumed.record.replacementMetrics?.duplicateNodeEntries,
      conflictsTombstonesAttachmentsAndMediaPreserved: true,
      postRecoverySync: true,
      missingRevisionDeferred: refused.record.missingRevisionCount,
      deferredRecoveryPauseReason: disabledAfterDeferral.reason,
      unrecognizedLocalStateDeferred: localStateResult.reason,
      missingReplacementDeferred: missingReplacementState.reason,
      authenticationFailureDeferred: authFailure.reason,
      networkFailureDeferred: networkFailure.reason,
      chromiumRecoveryDurationMs: recoveryDurationMs,
      chromiumHeapBeforeBytes: memoryBefore,
      chromiumHeapPeakSampleBytes: sampledHeapPeak,
      chromiumHeapAfterBytes: memoryAfter,
      memoryMetricNote: "Chrome performance.memory samples only; null means unavailable. This synthetic IndexedDB fixture is not a production-shaped memory result.",
    };
  } catch (error) {
    if (error && typeof error === "object") {
      (error as Error & { proofStage?: string }).proofStage = stage;
    }
    throw error;
  } finally {
    await Promise.all(createdDatabases.map((database) => database.destroy().catch(() => undefined)));
  }
};

window.runDeniedQueueReplacementProof = async () => {
  const prefix = `denied-queue-recovery-${crypto.randomUUID()}`;
  const tenantId = `${prefix}-tenant`;
  const baseName = `${prefix}-source`;
  const { remote, source, pathologyId } = await seedReplicas(baseName);
  const createdDatabases: PouchDB.Database[] = [remote, source];
  try {
    const deniedLeaves = await getLocalDeniedContentLeafRevisions(source, pathologyId);
    assert(deniedLeaves.length === 2, "queue fixture did not contain both conflict leaves");
    await recordDeniedContentRevisions(source, deniedLeaves);
    const prepared = await prepareContentDatabaseRecovery({ tenantId, baseDatabaseName: source.name });
    assert(prepared.status === "optimizing", "queue fixture pathology was not detected");
    const result = await runContentDatabaseRecovery(recoveryOptions(tenantId, source, remote));
    assert(result.status === "complete", `queue fixture recovery did not complete: ${result.status}`);
    const replacement = new PouchDB(result.record.selectedDatabaseName);
    createdDatabases.push(replacement);
    const state = await getDeniedContentRecoveryState(replacement);
    assert(JSON.stringify(state.revisions) === JSON.stringify(deniedLeaves),
      "replacement did not preserve exact denied revision identities");
    assert(await replacement.get(DENIED_CONTENT_REPLICATION_DOC_ID).then(() => true, () => false),
      "replacement did not preserve the local-only recovery document");
    return { status: result.status, preservedDeniedRevisions: state.revisions.length, localOnly: true };
  } finally {
    await Promise.all(createdDatabases.map((database) => database.destroy().catch(() => undefined)));
  }
};

window.runProductionShapedRecoveryProof = async (fixture) => {
  const wrapper = fixture as {
    documentId?: string;
    metadataRecord?: { data?: string };
  };
  assert(typeof wrapper.documentId === "string", "private recovery fixture has no document ID");
  assert(typeof wrapper.metadataRecord?.data === "string", "private recovery fixture has no serialized metadata");
  const metadata = JSON.parse(wrapper.metadataRecord.data) as {
    winningRev?: string;
    rev_tree?: Array<{ pos: number; ids: unknown }>;
  };
  assert(Array.isArray(metadata.rev_tree), "private recovery fixture has no revision tree");
  const leaves = new Map<string, { revisionId: string; deleted: boolean }>();
  const stack = metadata.rev_tree.map((branch) => ({ position: branch.pos, node: branch.ids }));
  while (stack.length) {
    const current = stack.pop()!;
    const [hash, options = {}, children = []] = current.node as [string, { deleted?: boolean }, unknown[]];
    const revisionId = `${current.position}-${hash}`;
    if (children.length === 0) leaves.set(revisionId, { revisionId, deleted: options.deleted === true });
    else for (const child of children) stack.push({ position: current.position + 1, node: child });
  }
  const prefix = `production-shaped-recovery-${crypto.randomUUID()}`;
  const remote = new PouchDB(`${prefix}-remote`);
  const source = new PouchDB(`${prefix}-source`);
  const databases: PouchDB.Database[] = [remote, source];
  const heapBefore = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize ?? null;
  let heapPeak = heapBefore;
  const sampler = window.setInterval(() => {
    const value = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize;
    if (typeof value === "number") heapPeak = Math.max(heapPeak ?? 0, value);
  }, 20);
  try {
    await Promise.all([remote.info(), source.info()]);
    const winner = typeof metadata.winningRev === "string" ? metadata.winningRev : [...leaves.keys()][0];
    const leafDocuments = [...leaves.values()].map(({ revisionId, deleted }) => {
      const separator = revisionId.indexOf("-");
      const generation = Number(revisionId.slice(0, separator));
      const hash = revisionId.slice(separator + 1);
      const doc: Record<string, unknown> = {
        _id: wrapper.documentId!,
        _rev: revisionId,
        _revisions: { start: generation, ids: [hash] },
        recoveryFixtureBody: "browser verification payload",
      };
      if (deleted) doc._deleted = true;
      if (revisionId === winner && !deleted) {
        doc._attachments = {
          "fixture.txt": {
            content_type: "text/plain",
            data: btoa("production-shaped fixture attachment"),
          },
        };
      }
      return doc;
    });
    const imported = await remote.bulkDocs(leafDocuments, { new_edits: false });
    assert(!imported.some((row: { error?: unknown }) => row.error), "private fixture leaf bodies could not be seeded");
    await source.replicate.from(remote);

    // Install only the private revision-tree metadata into this disposable Chromium PouchDB
    // fixture; production databases are never structurally edited by this proof.
    const idb = await openIdb(`_pouch_${source.name}`);
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = idb.transaction("document-store", "readwrite");
        const store = transaction.objectStore("document-store");
        const request = store.get(wrapper.documentId);
        request.onsuccess = () => {
          if (!request.result) {
            transaction.abort();
            reject(new Error("production-fixture-metadata-row-missing"));
            return;
          }
          const row = request.result as { id: string; data: string | Record<string, unknown> };
          const serialized = typeof row.data === "string";
          const localMetadata = (serialized ? JSON.parse(row.data as string) : row.data) as Record<string, unknown>;
          localMetadata.rev_tree = metadata.rev_tree;
          if (metadata.winningRev) localMetadata.winningRev = metadata.winningRev;
          store.put({ ...row, data: serialized ? JSON.stringify(localMetadata) : localMetadata });
        };
        request.onerror = () => reject(request.error ?? new Error("production-fixture-metadata-read-failed"));
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error ?? new Error("production-fixture-metadata-write-aborted"));
      });
    } finally {
      idb.close();
    }
    const prepared = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-tenant`, baseDatabaseName: source.name,
    });
    assert(prepared.status === "optimizing", "production-shaped tree was not detected");
    const runStartedAt = performance.now();
    const result = await runContentDatabaseRecovery(recoveryOptions(`${prefix}-tenant`, source, remote));
    const durationMs = Math.round(performance.now() - runStartedAt);
    const heapAfter = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize ?? null;
    if (result.status === "complete") databases.push(new PouchDB(result.record.selectedDatabaseName));
    return {
      status: result.status,
      reason: result.status === "deferred" ? result.reason : null,
      sourceNodeEntries: prepared.record?.originalMetrics?.nodeEntries ?? null,
      sourceDuplicateNodeEntries: prepared.record?.originalMetrics?.duplicateNodeEntries ?? null,
      sourceUniqueLeaves: prepared.record?.originalMetrics?.uniqueLeafCount ?? leaves.size,
      sourceMetadataBytes: prepared.record?.originalMetrics?.metadataBytes ?? null,
      recoveryDurationMs: durationMs,
      chromeHeapBeforeBytes: heapBefore,
      chromeHeapPeakSampleBytes: heapPeak,
      chromeHeapAfterBytes: heapAfter,
      browserMeasurementOnly: true,
    };
  } finally {
    window.clearInterval(sampler);
    await Promise.all(databases.map((database) => database.destroy().catch(() => undefined)));
  }
};
