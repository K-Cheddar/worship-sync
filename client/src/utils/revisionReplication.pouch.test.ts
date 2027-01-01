import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import {
  getDeniedContentRecoveryState,
  recordDeniedContentRecoveryNeeded,
} from "./deniedContentReplication";
import { installBoundedRevisionWrites } from "./revisionReplication";

type PouchDatabaseWithQueue = PouchDB.Database & {
  taskqueue: { isReady: boolean };
  _bulkDocs: (request: unknown, options: unknown, callback: (error: unknown, result?: unknown[]) => void) => void;
};

const databases: PouchDB.Database[] = [];
let nextDatabase = 0;
const database = () => {
  const created = new PouchDB(`revision-replication-readiness-${++nextDatabase}`, { adapter: "idb" });
  databases.push(created);
  return created;
};

const revisions = (documentId: string, count: number) => Array.from({ length: count }, (_, index) => {
  const hash = (index + 1).toString(16).padStart(32, "0");
  return {
    _id: documentId,
    _rev: `1-${hash}`,
    _revisions: { start: 1, ids: [hash] },
    docType: "fixture",
    title: `${documentId} revision ${index}`,
  };
});

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.destroy()));
});

describe("bounded revision writes with PouchDB 9 IndexedDB", () => {
  it("serializes concurrent writes received before readiness and preserves callback results", async () => {
    const target = database();
    expect((target as PouchDatabaseWithQueue).taskqueue.isReady).toBe(false);
    const writer = installBoundedRevisionWrites(target as never, { writeLimit: 4 });
    const callBulkDocs = (...args: unknown[]) =>
      (target.bulkDocs as unknown as (...bulkArgs: unknown[]) => Promise<unknown[]>)
        .apply(target, args);
    const firstCallback = jest.fn();
    const secondCallback = jest.fn();
    const first = callBulkDocs({ docs: revisions("first", 8), new_edits: false }, firstCallback);
    const second = callBulkDocs(revisions("second", 8), { new_edits: false }, secondCallback);

    await expect(Promise.all([first, second])).resolves.toEqual([[], []]);
    expect(firstCallback).toHaveBeenCalledTimes(1);
    expect(firstCallback).toHaveBeenCalledWith(null, []);
    expect(secondCallback).toHaveBeenCalledTimes(1);
    expect(secondCallback).toHaveBeenCalledWith(null, []);
    const firstWinner = await target.get("first", { conflicts: true });
    const secondWinner = await target.get("second", { conflicts: true });
    expect(firstWinner._conflicts).toHaveLength(7);
    expect(secondWinner._conflicts).toHaveLength(7);
    writer.restore();
  });

  it("settles a real adapter failure without checkpointing later chunks", async () => {
    const target = database();
    const pouchTarget = target as PouchDatabaseWithQueue;
    const originalAdapterWrite = pouchTarget._bulkDocs.bind(target);
    const injectedError = Object.assign(new Error("injected IndexedDB adapter failure"), {
      status: 500,
      name: "internal_server_error",
    });
    let adapterCalls = 0;
    jest.spyOn(pouchTarget, "_bulkDocs").mockImplementation((request, options, callback) => {
      adapterCalls += 1;
      if (adapterCalls === 2) {
        callback(injectedError);
        return;
      }
      originalAdapterWrite(request, options, callback);
    });
    const onBatchFinish = jest.fn();
    const writer = installBoundedRevisionWrites(target as never, { writeLimit: 4, onBatchFinish });
    let checkpoint = "before";
    const callBulkDocs = (...args: unknown[]) =>
      (target.bulkDocs as unknown as (...bulkArgs: unknown[]) => Promise<unknown[]>)
        .apply(target, args);
    const checkpointedWrite = callBulkDocs({ docs: revisions("failure", 8), new_edits: false })
      .then((result) => {
        checkpoint = "after";
        return result;
      });
    await expect(checkpointedWrite).rejects.toBe(injectedError);

    expect(checkpoint).toBe("before");
    expect(adapterCalls).toBe(2);
    expect(onBatchFinish).toHaveBeenCalledTimes(1);
    expect(onBatchFinish.mock.calls[0][3]).toBe("failure");
    expect(onBatchFinish.mock.calls[0][2]).toMatchObject({
      committedWriteTransactionCount: 1,
      failedWriteTransactionCount: 1,
      unattemptedWriteTransactionCount: 0,
    });
    writer.restore();
  });

  it("runs a manual-pull-style PouchDB replication in bounded chunks and resumes at its checkpoint", async () => {
    const source = database();
    const target = database();
    const tombstones = Array.from({ length: 9 }, (_, index) => {
      const hash = (index + 1).toString(16).padStart(32, "0");
      const parent = (index + 101).toString(16).padStart(32, "0");
      return {
        _id: `deleted-${index}`,
        _rev: `21-${hash}`,
        _deleted: true,
        _revisions: { start: 21, ids: [hash, parent] },
      };
    });
    await source.bulkDocs(tombstones, { new_edits: false });
    const transactionSizes: number[] = [];
    const checkpointEvents: unknown[] = [];
    const writer = installBoundedRevisionWrites(target as never, {
      writeLimit: 4,
      onTransaction: (_token, transaction) => {
        if (transaction.bounded) transactionSizes.push(transaction.documentCount);
      },
    });

    const manualPull = source.replicate.to(target, { retry: false, batch_size: 150 });
    manualPull.on("checkpoint" as any, (event: unknown) => checkpointEvents.push(event));
    const firstResult = await manualPull;
    const warmResult = await source.replicate.to(target, { retry: false, batch_size: 150 });
    const storedChanges = await target.changes({ since: 0, include_docs: true });

    expect(firstResult.docs_written).toBe(9);
    expect(firstResult.doc_write_failures).toBe(0);
    expect(transactionSizes).toEqual([4, 4, 1]);
    expect(checkpointEvents).toEqual(expect.arrayContaining([
      expect.objectContaining({ start_next_batch: expect.anything() }),
      expect.objectContaining({ checkpoint: expect.anything() }),
    ]));
    expect(warmResult.docs_written).toBe(0);
    expect(warmResult.last_seq).toBe(firstResult.last_seq);
    expect(storedChanges.results).toHaveLength(9);
    expect(storedChanges.results.every((row) => row.doc?._deleted)).toBe(true);
    writer.restore();
  });

  it("resumes the same replication checkpoint after the source handle is recreated with the same pair and selector", async () => {
    const source = database();
    const target = database();
    const localEdit = await target.put({
      _id: "unsynced-local-edit",
      type: "local-edit",
      title: "Keep this change on the device",
    });
    await recordDeniedContentRecoveryNeeded(target);
    await source.bulkDocs(Array.from({ length: 9 }, (_, index) => ({
      _id: `checkpointed-${index}`,
      type: "fixture",
      title: `Checkpointed document ${index}`,
    })));
    const options = {
      retry: false,
      batch_size: 3,
      selector: { type: "fixture" },
    };
    let cancelInterruptedReplication: () => void = () => {};
    let committedCheckpoints = 0;
    const interruptedReplication = source.replicate.to(target, options);
    cancelInterruptedReplication = () => { interruptedReplication.cancel(); };
    interruptedReplication.on(
      "checkpoint" as any,
      (event: { checkpoint?: unknown }) => {
        if (!Object.prototype.hasOwnProperty.call(event, "checkpoint")) return;
        committedCheckpoints += 1;
        if (committedCheckpoints === 1) cancelInterruptedReplication();
      },
    );
    await interruptedReplication;

    const storedAfterInterruption = await target.allDocs();
    const checkpointedRowsAfterInterruption = storedAfterInterruption.rows.filter(({ id }) =>
      id.startsWith("checkpointed-"),
    );
    expect(committedCheckpoints).toBeGreaterThan(0);
    expect(checkpointedRowsAfterInterruption.length).toBeGreaterThan(0);
    expect(checkpointedRowsAfterInterruption.length).toBeLessThan(9);
    const sourceName = source.name;
    const targetName = target.name;
    for (const closed of [source, target]) {
      const index = databases.indexOf(closed);
      if (index >= 0) databases.splice(index, 1);
      await closed.close();
    }

    const renewedSource = new PouchDB(sourceName, { adapter: "idb" });
    const reopenedTarget = new PouchDB(targetName, { adapter: "idb" });
    databases.push(renewedSource, reopenedTarget);
    const resumedResult = await renewedSource.replicate.to(reopenedTarget, options);
    const storedAfterResume = await reopenedTarget.allDocs();
    const checkpointedRowsAfterResume = storedAfterResume.rows.filter(({ id }) =>
      id.startsWith("checkpointed-"),
    );

    expect(resumedResult.docs_written).toBeLessThan(9);
    expect(checkpointedRowsAfterResume).toHaveLength(9);
    expect(checkpointedRowsAfterResume.map(({ id }) => id).sort()).toEqual(
      Array.from({ length: 9 }, (_, index) => `checkpointed-${index}`).sort(),
    );
    await expect(reopenedTarget.get("unsynced-local-edit")).resolves.toMatchObject({
      _rev: localEdit.rev,
      title: "Keep this change on the device",
    });
    await expect(getDeniedContentRecoveryState(reopenedTarget)).resolves.toMatchObject({
      needsAudit: true,
      auditSince: 0,
    });
  });
});
