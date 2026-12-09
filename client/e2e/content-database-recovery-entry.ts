import PouchDB from "pouchdb-browser";
import {
  cleanupRetainedContentDatabase,
  getPersistedContentDatabaseRecovery,
  prepareContentDatabaseRecovery,
  runContentDatabaseRecovery,
} from "../src/utils/contentDatabaseRecovery";

console.log("content recovery browser entry loaded");

declare global {
  interface Window {
    runContentDatabaseRecoveryProof: () => Promise<Record<string, unknown>>;
  }
}

const assert = (condition: unknown, message: string) => {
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

const readRawMetadata = async (databaseName: string, documentId: string) => {
  const database = await openIdb(`_pouch_${databaseName}`);
  try {
    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      const transaction = database.transaction("document-store", "readonly");
      const request = transaction.objectStore("document-store").get(documentId);
      request.onsuccess = () => {
        if (!request.result) reject(new Error("test-metadata-row-missing"));
        else resolve(request.result as Record<string, unknown>);
      };
      request.onerror = () => reject(request.error ?? new Error("test-metadata-read-failed"));
    });
  } finally {
    database.close();
  }
};

const duplicateIndexedDbTreeForFixture = async (databaseName: string, documentId: string) => {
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
        metadata.rev_tree = Array.from({ length: 600 }, () =>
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
  let pathology = await remote.put({ _id: pathologyId, text: "first" });
  pathology = await remote.put({
    _id: pathologyId,
    _rev: pathology.rev,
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
      tenantId: `${prefix}-fresh-tenant`, tenantKey: "fixture-tenant", baseDatabaseName: freshBase, enabled: true,
    });
    const scansAfterFresh = workers.count();
    const freshSecond = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-fresh-tenant`, tenantKey: "fixture-tenant", baseDatabaseName: freshBase, enabled: true,
    });
    assert(freshFirst.status === "healthy" && freshSecond.status === "healthy", "fresh database did not bypass recovery");
    assert(workers.count() === scansAfterFresh, "fresh healthy marker was rescanned at startup");

    const disabled = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-disabled`, tenantKey: "fixture-tenant", baseDatabaseName: `${prefix}-disabled`, enabled: false,
    });
    assert(disabled.status === "disabled", "disabled rollout enabled recovery");

    const healthyBase = `${prefix}-healthy`;
    const healthyDb = new PouchDB(healthyBase);
    createdDatabases.push(healthyDb);
    await healthyDb.put({ _id: "ordinary", value: true });
    const healthyFirst = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-healthy-tenant`, tenantKey: "fixture-tenant", baseDatabaseName: healthyBase, enabled: true,
    });
    const scansAfterHealthy = workers.count();
    const healthySecond = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-healthy-tenant`, tenantKey: "fixture-tenant", baseDatabaseName: healthyBase, enabled: true,
    });
    assert(healthyFirst.status === "healthy" && healthySecond.status === "healthy", "healthy database became eligible");
    assert(workers.count() === scansAfterHealthy, "healthy database was scanned again");
    workers.restore();

    stage = "pathology detection and interrupted replication";
    const baseName = `${prefix}-resume`;
    const { remote, source, pathologyId, tombstoneId, tombstoneRevision } = await seedReplicas(baseName, 170);
    createdDatabases.push(remote, source);
    const before = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-resume-tenant`, tenantKey: "fixture-tenant", baseDatabaseName: source.name, enabled: true,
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
    const resumed = await runContentDatabaseRecovery(recoveryOptions(`${prefix}-resume-tenant`, source, remote));
    assert(resumed.status === "complete", `retry did not complete: ${resumed.status}`);
    assert(resumed.record.originalMetrics?.duplicateNodeEntries! > 1_000, "original complexity was not recorded");
    assert(resumed.record.replacementMetrics?.duplicateNodeEntries === 0, "replacement retained duplicate nodes");
    assert(resumed.record.replacementMetrics!.metadataBytes < resumed.record.originalMetrics!.metadataBytes * 0.5, "replacement metadata was not substantially smaller");

    const replacement = new PouchDB(resumed.record.selectedDatabaseName);
    createdDatabases.push(replacement);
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
    assert(
      await cleanupRetainedContentDatabase(resumed.record, () => true) === "not-due",
      "original replica was cleaned before the rollback period elapsed",
    );
    assert(
      await cleanupRetainedContentDatabase({ ...resumed.record, cleanupAfter: Date.now() - 1 }, () => true) === "cleaned",
      "unchanged original replica was not cleaned after the rollback period",
    );

    stage = "rollback cleanup and retention";
    stage = "create changed-original fixture";
    const changedOriginalBase = `${prefix}-changed-original`;
    const changedOriginal = await seedReplicas(changedOriginalBase);
    createdDatabases.push(changedOriginal.remote, changedOriginal.source);
    stage = "prepare changed-original fixture";
    const changedPrepared = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-changed-original-tenant`, tenantKey: "fixture-tenant", baseDatabaseName: changedOriginal.source.name, enabled: true,
    });
    assert(changedPrepared.status === "optimizing", "post-cutover-edit fixture pathology was not detected");
    stage = "recover changed-original fixture";
    const changedRecovery = await runContentDatabaseRecovery(recoveryOptions(`${prefix}-changed-original-tenant`, changedOriginal.source, changedOriginal.remote));
    assert(changedRecovery.status === "complete", "post-cutover-edit fixture recovery did not complete");
    stage = "edit original after cutover";
    await changedOriginal.source.put({ _id: "old-client-edit", value: "must remain retained" });
    await changedOriginal.source.close();
    stage = "verify changed-original retention";
    const changedCleanup = await cleanupRetainedContentDatabase(
      { ...changedRecovery.record, cleanupAfter: Date.now() - 1 },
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
      tenantId: `${prefix}-missing-replacement-tenant`, tenantKey: "fixture-tenant", baseDatabaseName: missingReplacement.source.name, enabled: true,
    });
    assert(missingReplacementPrepared.status === "optimizing", "missing-replacement pathology was not detected");
    const missingReplacementRecovery = await runContentDatabaseRecovery(
      recoveryOptions(`${prefix}-missing-replacement-tenant`, missingReplacement.source, missingReplacement.remote),
    );
    assert(missingReplacementRecovery.status === "complete", "missing-replacement fixture recovery did not complete");
    const completedAfterAllowlistRemoval = await getPersistedContentDatabaseRecovery(
      `${prefix}-missing-replacement-tenant`,
      missingReplacement.source.name,
    );
    assert(
      completedAfterAllowlistRemoval?.status === "complete" &&
        completedAfterAllowlistRemoval.selectedDatabaseName === missingReplacementRecovery.record.selectedDatabaseName,
      "completed generation was not honored after removing the rollout allowlist",
    );
    const lostReplacement = new PouchDB(missingReplacementRecovery.record.selectedDatabaseName);
    createdDatabases.push(lostReplacement);
    await lostReplacement.destroy();
    const missingReplacementState = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-missing-replacement-tenant`, tenantKey: "fixture-tenant", baseDatabaseName: missingReplacement.source.name, enabled: true,
    });
    const missingReplacementAfterAllowlistRemoval = await getPersistedContentDatabaseRecovery(
      `${prefix}-missing-replacement-tenant`,
      missingReplacement.source.name,
    );
    assert(
      missingReplacementState.status === "deferred" &&
        missingReplacementState.reason === "replacement-missing-after-cutover" &&
        missingReplacementState.selectedDatabaseName === missingReplacementRecovery.record.selectedDatabaseName &&
        missingReplacementAfterAllowlistRemoval?.status === "deferred" &&
        missingReplacementAfterAllowlistRemoval.reason === "replacement-missing-after-cutover",
      "missing completed replacement silently selected the older original",
    );
    assert((await missingReplacement.source.info()).doc_count > 0, "missing-replacement deferral changed the retained original");

    stage = "offline revision deferral";
    const unsafeBase = `${prefix}-unsafe`;
    const unsafe = await seedReplicas(unsafeBase);
    createdDatabases.push(unsafe.remote, unsafe.source);
    await unsafe.source.put({ _id: `${unsafeBase}-offline-edit`, value: "not on remote" });
    const unsafePrepared = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-unsafe-tenant`, tenantKey: "fixture-tenant", baseDatabaseName: unsafe.source.name, enabled: true,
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
      "removing a deferred tenant from the allowlist re-enabled ordinary sync",
    );

    stage = "unrecognized local control state";
    const localStateBase = `${prefix}-local-state`;
    const localState = await seedReplicas(localStateBase);
    createdDatabases.push(localState.remote, localState.source);
    await localState.source.put({ _id: "_local/custom-app-state", value: "must be accounted for" });
    const localStatePrepared = await prepareContentDatabaseRecovery({
      tenantId: `${prefix}-local-state-tenant`, tenantKey: "fixture-tenant", baseDatabaseName: localState.source.name, enabled: true,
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
      tenantId: `${prefix}-auth-tenant`, tenantKey: "fixture-tenant", baseDatabaseName: auth.source.name, enabled: true,
    });
    assert(authPrepared.status === "optimizing", "auth fixture pathology was not detected");
    const originalRevsDiff = auth.remote.revsDiff.bind(auth.remote);
    (auth.remote as unknown as { revsDiff: () => Promise<never> }).revsDiff = async () => {
      throw Object.assign(new Error("unauthorized"), { status: 401 });
    };
    const authFailure = await runContentDatabaseRecovery(recoveryOptions(`${prefix}-auth-tenant`, auth.source, auth.remote));
    (auth.remote as unknown as { revsDiff: typeof auth.remote.revsDiff }).revsDiff = originalRevsDiff;
    assert(authFailure.status === "deferred" && authFailure.reason === "network-or-authentication", "authentication failure did not defer recovery");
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
      detectedDuplicateNodes: before.record?.originalMetrics?.duplicateNodeEntries,
      interruptedThenResumed: true,
      replacementDuplicateNodes: resumed.record.replacementMetrics?.duplicateNodeEntries,
      conflictsTombstonesAttachmentsAndMediaPreserved: true,
      postRecoverySync: true,
      missingRevisionDeferred: refused.record.missingRevisionCount,
      deferredTenantRemovedFromAllowlist: disabledAfterDeferral.reason,
      unrecognizedLocalStateDeferred: localStateResult.reason,
      missingReplacementDeferred: missingReplacementState.reason,
      authenticationFailureDeferred: authFailure.reason,
      networkFailureDeferred: networkFailure.reason,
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
