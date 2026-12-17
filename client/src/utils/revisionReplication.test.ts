import {
  BOUNDED_REVISION_MIN_LEAVES,
  BOUNDED_REVISION_MIN_METADATA_COMPLEXITY,
  BOUNDED_REVISION_WRITE_LIMIT,
  installBoundedRevisionWrites,
  planRevisionWrites,
  summarizeIncomingRevisions,
  type IncomingRevisionDocument,
} from "./revisionReplication";

type TestRevisionDocument = IncomingRevisionDocument & {
  _deleted?: boolean;
  _attachments?: Record<string, { stub?: boolean; digest?: string }>;
};

const revision = (
  documentId: string,
  hash: string,
  depth: number,
  extras: Record<string, unknown> = {},
): TestRevisionDocument => ({
  _id: documentId,
  _rev: `${depth}-${hash}`,
  _revisions: {
    start: depth,
    ids: Array.from({ length: depth }, (_, index) => `${hash}-${index}`),
  },
  ...extras,
}) as TestRevisionDocument;

describe("incoming revision complexity", () => {
  it("keeps ordinary documents together even when the batch contains many unique IDs", () => {
    const docs = Array.from({ length: 150 }, (_, index) => revision(`ordinary-${index}`, `hash-${index}`, 5));
    const plan = planRevisionWrites(docs);

    expect(plan.summary.uniqueDocumentCount).toBe(150);
    expect(plan.summary.incomingLeafRevisionCount).toBe(150);
    expect(plan.summary.maxLeafCountPerDocument).toBe(1);
    expect(plan.summary.maxRevisionHistoryDepth).toBe(5);
    expect(plan.summary.estimatedMetadataComplexity).toBe(750);
    expect(plan.boundedDocuments).toHaveLength(0);
    expect(plan.ordinaryDocuments).toHaveLength(150);
  });

  it("bounds one unusually revision-heavy document even when it is only one changes-feed row", () => {
    const docs = Array.from({ length: 175 }, (_, index) => revision("complex", `hash-${index}`, 1000));
    const plan = planRevisionWrites(docs);

    expect(plan.summary.uniqueDocumentCount).toBe(1);
    expect(plan.summary.incomingLeafRevisionCount).toBe(175);
    expect(plan.summary.maxLeafCountPerDocument).toBe(175);
    expect(plan.summary.maxRevisionHistoryDepth).toBe(1000);
    expect(plan.summary.estimatedMetadataComplexity).toBe(175_000);
    expect(plan.boundedDocuments).toHaveLength(1);
    expect(plan.boundedDocuments[0].documents).toHaveLength(175);
  });

  it("counts tombstones as incoming revisions and does not serialize document bodies", () => {
    const forbiddenBody = { toJSON: () => { throw new Error("body must not be serialized"); } };
    const docs = Array.from({ length: 8 }, (_, index) => revision(
      "complex",
      `hash-${index}`,
      1000,
      { ...(index === 7 ? { _deleted: true } : {}), body: forbiddenBody },
    ));

    expect(() => summarizeIncomingRevisions(docs)).not.toThrow();
    expect(planRevisionWrites(docs).summary.incomingLeafRevisionCount).toBe(8);
    expect(planRevisionWrites(docs).summary.incomingDeletedRevisionCount).toBe(1);
    expect(planRevisionWrites(docs).summary.estimatedMetadataComplexity).toBe(8_000);
  });

  it("bounds either large leaf groups or a single deep revision history", () => {
    const deepSingleLeaf = revision("deep", "one", 8_000);
    const shallowConflictGroup = Array.from({ length: 25 }, (_, index) => revision("shallow", `hash-${index}`, 10));

    expect(planRevisionWrites([deepSingleLeaf]).boundedDocuments).toHaveLength(1);
    expect(planRevisionWrites(shallowConflictGroup).boundedDocuments).toHaveLength(1);
    expect(BOUNDED_REVISION_MIN_LEAVES).toBeGreaterThan(1);
    expect(BOUNDED_REVISION_MIN_METADATA_COMPLEXITY).toBeGreaterThan(1000);
  });

  it("bounds large tombstone groups after incoming ancestry is shortened", () => {
    const tombstones = Array.from({ length: 175 }, (_, index) => revision(
      "resolved-conflicts", `deleted-${index}`, 20, { _deleted: true },
    ));
    const plan = planRevisionWrites(tombstones);

    expect(plan.summary.incomingDeletedRevisionCount).toBe(175);
    expect(plan.summary.estimatedMetadataComplexity).toBe(3_500);
    expect(plan.boundedDocuments).toHaveLength(1);
    expect(plan.boundedDocuments[0].documents).toHaveLength(175);
  });

  it("bounds a small partially reconciled tombstone group", () => {
    const remainingTombstones = Array.from({ length: 3 }, (_, index) => revision(
      "partially-reconciled", `deleted-${index}`, 20, { _deleted: true },
    ));
    const plan = planRevisionWrites(remainingTombstones);

    expect(plan.summary.estimatedMetadataComplexity).toBe(60);
    expect(plan.boundedDocuments).toHaveLength(1);
    expect(plan.boundedDocuments[0].documents).toHaveLength(3);
  });

  it("batches one-leaf tombstones from different documents in groups of four", async () => {
    const bulkDocs = jest.fn(async (..._args: unknown[]): Promise<unknown[]> => []);
    const database = { bulkDocs };
    const tombstones = Array.from({ length: 9 }, (_, index) => revision(
      `deleted-${index}`, `deleted-hash-${index}`, 20, { _deleted: true },
    ));
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4 });

    await database.bulkDocs({ docs: tombstones, new_edits: false });

    const writtenGroups = bulkDocs.mock.calls.map(([request]) =>
      (request as { docs: typeof tombstones }).docs,
    );
    expect(writtenGroups.map((group) => group.length)).toEqual([4, 4, 1]);
    expect(writtenGroups.flat()).toEqual(tombstones);
    processor.restore();
  });

  it("plans transactions from the combined bounded documents across groups", async () => {
    const bulkDocs = jest.fn(async (..._args: unknown[]): Promise<unknown[]> => []);
    const database = { bulkDocs };
    const rejected = { id: "deleted-b", error: "conflict", status: 409 };
    bulkDocs.mockImplementationOnce(async () => []).mockImplementationOnce(async () => [rejected]);
    const onBatchFinish = jest.fn();
    const docs = [
      ...Array.from({ length: 2 }, (_, index) => revision("deleted-a", `a-${index}`, 20, { _deleted: true })),
      ...Array.from({ length: 2 }, (_, index) => revision("deleted-b", `b-${index}`, 20, { _deleted: true })),
      ...Array.from({ length: 2 }, (_, index) => revision("deleted-c", `c-${index}`, 20, { _deleted: true })),
    ];
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4, onBatchFinish });

    await expect(database.bulkDocs({ docs, new_edits: false })).rejects.toBe(rejected);

    expect(bulkDocs.mock.calls.map(([request]) =>
      (request as { docs: unknown[] }).docs.length)).toEqual([4, 2]);
    expect(onBatchFinish.mock.calls[0][2]).toMatchObject({
      writeTransactionCount: 2,
      committedWriteTransactionCount: 1,
      failedWriteTransactionCount: 1,
      unattemptedWriteTransactionCount: 0,
    });
    processor.restore();
  });

  it("recognizes one outstanding tombstone without inspecting the existing tree", () => {
    const lastTombstone = revision("partially-reconciled", "last-delete", 20, { _deleted: true });
    const plan = planRevisionWrites([lastTombstone]);

    expect(plan.summary.incomingDeletedRevisionCount).toBe(1);
    expect(plan.boundedDocuments).toHaveLength(1);
    expect(plan.boundedDocuments[0].documents).toEqual([lastTombstone]);
  });

  it("bounds aggregate revision complexity across multiple documents", () => {
    const docs = Array.from({ length: 10 }, (_, index) => revision(`deep-${index}`, `hash-${index}`, 1_000));
    const plan = planRevisionWrites(docs);

    expect(plan.summary.uniqueDocumentCount).toBe(10);
    expect(plan.summary.estimatedMetadataComplexity).toBe(10_000);
    expect(plan.aggregateBatchBounded).toBe(true);
    expect(plan.boundedDocuments).toHaveLength(10);
    expect(plan.ordinaryDocuments).toHaveLength(0);
  });

  it("deduplicates repeated revision metadata when estimating complexity", () => {
    const doc = revision("same", "rev", 1000);
    const summary = summarizeIncomingRevisions([doc, { ...doc }]);

    expect(summary.incomingLeafRevisionCount).toBe(1);
    expect(summary.estimatedMetadataComplexity).toBe(1000);
    expect(summary.documentsById.get("same")).toHaveLength(2);
  });
});

describe("bounded incoming revision writes", () => {
  const createDatabase = () => {
    const bulkDocs = jest.fn(async (..._args: unknown[]): Promise<unknown[]> => []);
    return { database: { bulkDocs }, bulkDocs };
  };

  it("leaves ordinary replication batches on a single original bulk write", async () => {
    const { database, bulkDocs } = createDatabase();
    const docs = Array.from({ length: 150 }, (_, index) => revision(`ordinary-${index}`, `hash-${index}`, 5));
    const request = { docs, new_edits: false };
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4 });

    await database.bulkDocs(request);

    expect(bulkDocs).toHaveBeenCalledTimes(1);
    expect(bulkDocs).toHaveBeenCalledWith(request);
    processor.restore();
    expect(bulkDocs).toHaveBeenCalledTimes(1);
  });

  it("chunks only the complex document while keeping ordinary documents in one write", async () => {
    const { database, bulkDocs } = createDatabase();
    const docs = [
      revision("complex", "a", 700),
      revision("ordinary-1", "b", 5),
      revision("complex", "c", 700),
      revision("ordinary-2", "d", 5),
      ...Array.from({ length: 7 }, (_, index) => revision("complex", `e-${index}`, 700)),
    ];
    const onTransaction = jest.fn();
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4, onTransaction });

    const response = await database.bulkDocs({ docs, new_edits: false });

    expect(bulkDocs).toHaveBeenCalledTimes(4);
    expect((bulkDocs.mock.calls[0][0] as { docs: Array<{ _id: string }> }).docs)
      .toHaveLength(2);
    expect(bulkDocs.mock.calls.slice(1).map(([request]) =>
      (request as { docs: unknown[] }).docs.length)).toEqual([4, 4, 1]);
    // PouchDB's local adapter returns only error rows for new_edits:false writes.
    expect(response).toEqual([]);
    expect(onTransaction).toHaveBeenCalledTimes(4);
    processor.restore();
  });

  it("chunks aggregate complexity by revision count across document IDs", async () => {
    const { database, bulkDocs } = createDatabase();
    const docs = Array.from({ length: 10 }, (_, index) => revision(`deep-${index}`, `hash-${index}`, 1_000));
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4 });

    await database.bulkDocs({ docs, new_edits: false });

    expect(bulkDocs.mock.calls.map(([request]) => (request as { docs: unknown[] }).docs.length)).toEqual([4, 4, 2]);
    processor.restore();
  });

  it("shares one writer across leases and restores only after the final lease", async () => {
    const { database, bulkDocs } = createDatabase();
    const original = database.bulkDocs;
    const permanent = installBoundedRevisionWrites(database, { writeLimit: 4 });
    const onBatchStart = jest.fn();
    const attempt = installBoundedRevisionWrites(database, { onBatchStart });
    const wrapped = database.bulkDocs;
    const docs = Array.from({ length: 8 }, (_, index) => revision("complex", `hash-${index}`, 1_000));

    expect(wrapped).not.toBe(original);
    permanent.restore();
    expect(database.bulkDocs).toBe(wrapped);
    await database.bulkDocs({ docs, new_edits: false });
    expect(onBatchStart).toHaveBeenCalledTimes(1);
    attempt.restore();
    expect(database.bulkDocs).toBe(original);
    expect(bulkDocs).toHaveBeenCalledTimes(2);
  });

  it("serializes concurrent incoming batches through the shared database writer", async () => {
    const { database, bulkDocs } = createDatabase();
    let activeWrites = 0;
    let maxActiveWrites = 0;
    bulkDocs.mockImplementation(async () => {
      activeWrites += 1;
      maxActiveWrites = Math.max(maxActiveWrites, activeWrites);
      await new Promise((resolve) => setTimeout(resolve, 0));
      activeWrites -= 1;
      return [];
    });
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4 });
    const first = Array.from({ length: 8 }, (_, index) => revision("first", `a-${index}`, 1_000));
    const second = Array.from({ length: 8 }, (_, index) => revision("second", `b-${index}`, 1_000));

    await Promise.all([
      database.bulkDocs({ docs: first, new_edits: false }),
      database.bulkDocs({ docs: second, new_edits: false }),
    ]);

    expect(maxActiveWrites).toBe(1);
    expect(bulkDocs).toHaveBeenCalledTimes(4);
    processor.restore();
  });

  it("does not let one cancelled replication lease cancel another active database writer", async () => {
    const { database, bulkDocs } = createDatabase();
    const permanent = installBoundedRevisionWrites(database, { writeLimit: 4 });
    const attempt = installBoundedRevisionWrites(database, { writeLimit: 4 });
    const docs = Array.from({ length: 8 }, (_, index) => revision("complex", `hash-${index}`, 1_000));

    attempt.cancel();
    await expect(database.bulkDocs({ docs, new_edits: false })).resolves.toEqual([]);

    expect(bulkDocs).toHaveBeenCalledTimes(2);
    attempt.restore();
    permanent.restore();
  });

  it("does not reinterpret winning revisions or attachments while splitting tombstone revisions", async () => {
    const { database, bulkDocs } = createDatabase();
    const docs = Array.from({ length: 8 }, (_, index) => revision("complex", `hash-${index}`, 1000, {
      ...(index === 7 ? { _deleted: true } : {}),
      ...(index === 0 ? { _attachments: { file: { stub: true, digest: "md5-local" } } } : {}),
    }));
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4 });

    await database.bulkDocs({ docs, new_edits: false });

    const writes = bulkDocs.mock.calls.map(([request]) => (request as { docs: typeof docs }).docs).flat();
    expect(writes).toEqual(docs);
    expect(writes.filter((doc) => doc._deleted)).toHaveLength(1);
    expect(writes[0]._attachments).toEqual({ file: { stub: true, digest: "md5-local" } });
    processor.restore();
  });

  it("preserves committed chunks, reports failed and unattempted chunks, and retries without loss", async () => {
    const { database, bulkDocs } = createDatabase();
    const storedRevisions = new Map<string, TestRevisionDocument>();
    const rejectedRow = { id: "complex", error: "conflict", status: 409 };
    bulkDocs.mockImplementation(async (...args) => {
      const request = args[0] as { docs: TestRevisionDocument[] };
      if (bulkDocs.mock.calls.length === 2) return [rejectedRow];
      for (const document of request.docs) {
        storedRevisions.set(`${document._id}::${document._rev}`, document);
      }
      return [];
    });
    const onBatchFinish = jest.fn();
    const docs = Array.from({ length: 12 }, (_, index) => revision(
      "complex",
      `hash-${index}`,
      1000,
      index === 11 ? { _deleted: true } : {},
    ));
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4, onBatchFinish });
    let checkpoint = "sequence-before";
    const replicateBatch = async () => {
      const rows = await database.bulkDocs({ docs, new_edits: false });
      checkpoint = "sequence-after";
      return rows;
    };

    await expect(replicateBatch()).rejects.toBe(rejectedRow);

    expect(checkpoint).toBe("sequence-before");
    expect([...storedRevisions.keys()]).toHaveLength(4);
    expect(onBatchFinish.mock.calls[0][3]).toBe("failure");
    expect(onBatchFinish.mock.calls[0][2]).toMatchObject({
      writeTransactionCount: 2,
      committedWriteTransactionCount: 1,
      failedWriteTransactionCount: 1,
      unattemptedWriteTransactionCount: 1,
      failedDocumentCount: 1,
    });

    await expect(replicateBatch()).resolves.toEqual([]);
    expect(checkpoint).toBe("sequence-after");
    expect(bulkDocs).toHaveBeenCalledTimes(5);
    expect(storedRevisions.size).toBe(docs.length);
    expect([...storedRevisions.values()].filter((doc) => doc._deleted)).toHaveLength(1);
    expect([...storedRevisions.values()].map((doc) => doc._rev).sort())
      .toEqual(docs.map((doc) => doc._rev).sort());
    processor.restore();
  });

  it("returns permission denials to PouchDB after all bounded transactions finish", async () => {
    const { database, bulkDocs } = createDatabase();
    const denied = { id: "complex", error: "forbidden", name: "forbidden", status: 403 };
    bulkDocs.mockImplementationOnce(async () => [denied]);
    const onBatchFinish = jest.fn();
    const docs = Array.from({ length: 8 }, (_, index) => revision("complex", `hash-${index}`, 1000));
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4, onBatchFinish });

    await expect(database.bulkDocs({ docs, new_edits: false })).resolves.toEqual([denied]);

    expect(bulkDocs).toHaveBeenCalledTimes(2);
    expect(onBatchFinish.mock.calls[0][3]).toBe("complete");
    processor.restore();
  });

  it("delivers an outer callback once for bounded request and array forms", async () => {
    const { database, bulkDocs } = createDatabase();
    const docs = Array.from({ length: 8 }, (_, index) => revision("complex", `hash-${index}`, 1000));
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4 });
    const requestCallback = jest.fn();
    const arrayCallback = jest.fn();

    const requestPromise = database.bulkDocs({ docs, new_edits: false }, requestCallback);
    const arrayPromise = database.bulkDocs(docs, { new_edits: false }, arrayCallback);

    await Promise.all([requestPromise, arrayPromise]);
    expect(requestCallback).toHaveBeenCalledTimes(1);
    expect(requestCallback).toHaveBeenCalledWith(null, []);
    expect(arrayCallback).toHaveBeenCalledTimes(1);
    expect(arrayCallback).toHaveBeenCalledWith(null, []);
    expect(bulkDocs).toHaveBeenCalledTimes(4);
    expect(bulkDocs.mock.calls.every((call) => call.every((arg) => typeof arg !== "function"))).toBe(true);
    processor.restore();
  });

  it("calls the outer callback once with a partial bounded-write failure", async () => {
    const { database, bulkDocs } = createDatabase();
    const rejected = { id: "complex", error: "conflict", status: 409 };
    bulkDocs.mockImplementationOnce(async () => []).mockImplementationOnce(async () => [rejected]);
    const onBatchFinish = jest.fn();
    const docs = Array.from({ length: 12 }, (_, index) => revision("complex", `hash-${index}`, 1000));
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4, onBatchFinish });
    const callback = jest.fn();
    const promise = database.bulkDocs({ docs, new_edits: false }, { timeout: 1000 }, callback);

    await expect(promise).rejects.toBe(rejected);

    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith(rejected);
    expect(bulkDocs).toHaveBeenCalledTimes(2);
    expect(bulkDocs.mock.calls.every((call) => call.every((arg) => typeof arg !== "function"))).toBe(true);
    expect(onBatchFinish.mock.calls[0][2].unattemptedWriteTransactionCount).toBe(1);
    processor.restore();
  });

  it("calls the outer callback once with a permission denial after ordinary and bounded writes", async () => {
    const { database, bulkDocs } = createDatabase();
    const denied = { id: "complex", error: "forbidden", name: "forbidden", status: 403 };
    bulkDocs.mockImplementationOnce(async () => [denied]);
    const ordinary = revision("ordinary", "ordinary", 5);
    const bounded = Array.from({ length: 8 }, (_, index) => revision("complex", `hash-${index}`, 700));
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4 });
    const callback = jest.fn();

    await database.bulkDocs(
      { docs: [ordinary, ...bounded], new_edits: false },
      { timeout: 1000 },
      callback,
    );

    expect(bulkDocs).toHaveBeenCalledTimes(3);
    expect(bulkDocs).toHaveBeenCalledWith({ docs: [ordinary], new_edits: false }, { timeout: 1000 });
    expect(bulkDocs.mock.calls.every((call) => call.every((arg) => typeof arg !== "function"))).toBe(true);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith(null, [denied]);
    processor.restore();
  });

  it("delivers one terminal observer notification when its started lease is released", async () => {
    const { database, bulkDocs } = createDatabase();
    let resolveFirstWrite!: (rows: unknown[]) => void;
    let startedFirstWrite!: () => void;
    const firstStarted = new Promise<void>((resolve) => { startedFirstWrite = resolve; });
    bulkDocs.mockImplementationOnce(() => {
      startedFirstWrite();
      return new Promise((resolve) => { resolveFirstWrite = resolve; });
    });
    const onBatchStart = jest.fn();
    const onBatchFinish = jest.fn();
    const docs = Array.from({ length: 8 }, (_, index) => revision("complex", `hash-${index}`, 1000));
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4, onBatchStart, onBatchFinish });

    const first = database.bulkDocs({ docs, new_edits: false });
    const queued = database.bulkDocs({ docs, new_edits: false });
    await firstStarted;
    processor.restore();
    resolveFirstWrite([]);
    await Promise.all([first, queued]);

    expect(onBatchStart).toHaveBeenCalledTimes(1);
    expect(onBatchFinish).toHaveBeenCalledTimes(1);
    expect(onBatchFinish.mock.calls[0][3]).toBe("complete");
  });

  it("yields only between bounded write chunks and respects cancellation", async () => {
    const { database, bulkDocs } = createDatabase();
    const getBoundedWriteScheduling = jest.fn(() => "event-loop" as const);
    const docs = Array.from({ length: 9 }, (_, index) => revision("complex", `hash-${index}`, 1000));
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4, getBoundedWriteScheduling });

    await database.bulkDocs({ docs, new_edits: false });

    expect(bulkDocs).toHaveBeenCalledTimes(3);
    expect(getBoundedWriteScheduling).toHaveBeenCalledTimes(2);
    processor.restore();
  });

  it("does not pace ordinary unrelated tombstone batches", async () => {
    const { database, bulkDocs } = createDatabase();
    const getBoundedWriteScheduling = jest.fn((summary: { maxLeafCountPerDocument: number; estimatedMetadataComplexity: number }) =>
      summary.maxLeafCountPerDocument >= 8 || summary.estimatedMetadataComplexity >= 8_000
        ? "paced" as const
        : "none" as const);
    const docs = Array.from({ length: 8 }, (_, index) => revision(
      `deleted-${index}`, `deleted-${index}`, 5, { _deleted: true },
    ));
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4, getBoundedWriteScheduling });
    const setTimeoutSpy = jest.spyOn(global, "setTimeout");

    await database.bulkDocs({ docs, new_edits: false });

    expect(bulkDocs).toHaveBeenCalledTimes(2);
    expect(getBoundedWriteScheduling).toHaveBeenCalledTimes(1);
    expect(getBoundedWriteScheduling).toHaveBeenCalledWith(expect.objectContaining({
      maxLeafCountPerDocument: 1,
      estimatedMetadataComplexity: 40,
    }));
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    setTimeoutSpy.mockRestore();
    processor.restore();
  });

  it("stops between transactions after cancellation", async () => {
    const { database, bulkDocs } = createDatabase();
    let cancelled = false;
    bulkDocs.mockImplementationOnce(async (...args) => {
      const request = args[0] as { docs: Array<{ _id: string; _rev: string }> };
      cancelled = true;
      expect(request.docs).toHaveLength(4);
      return [];
    });
    const onBatchFinish = jest.fn();
    const docs = Array.from({ length: 8 }, (_, index) => revision("complex", `hash-${index}`, 1000));
    const processor = installBoundedRevisionWrites(database, {
      writeLimit: 4,
      isCancelled: () => cancelled,
      onBatchFinish,
    });

    await expect(database.bulkDocs({ docs, new_edits: false })).rejects.toMatchObject({ name: "AbortError" });

    expect(bulkDocs).toHaveBeenCalledTimes(1);
    expect(onBatchFinish.mock.calls[0][3]).toBe("cancelled");
    processor.restore();
  });

  it("only wraps new_edits:false writes and can be cancelled explicitly", async () => {
    const { database, bulkDocs } = createDatabase();
    const docs = Array.from({ length: 8 }, (_, index) => revision("complex", `hash-${index}`, 1000));
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4 });

    await database.bulkDocs({ docs, new_edits: true });
    processor.cancel();
    await expect(database.bulkDocs({ docs, new_edits: false })).rejects.toMatchObject({ name: "AbortError" });

    expect(bulkDocs).toHaveBeenCalledTimes(1);
    processor.restore();
  });

  it("uses the bulk options new_edits value before the request body value", async () => {
    const { database, bulkDocs } = createDatabase();
    const docs = Array.from({ length: 8 }, (_, index) => revision("complex", `hash-${index}`, 1000));
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4 });

    await database.bulkDocs({ docs, new_edits: false }, { new_edits: true });
    expect(bulkDocs).toHaveBeenCalledTimes(1);
    await database.bulkDocs({ docs, new_edits: true }, { new_edits: false });
    expect(bulkDocs).toHaveBeenCalledTimes(3);
    processor.restore();
  });

  it("keeps replication writes successful when diagnostic callbacks throw", async () => {
    const { database } = createDatabase();
    const docs = Array.from({ length: 8 }, (_, index) => revision("complex", `hash-${index}`, 1000));
    const processor = installBoundedRevisionWrites(database, {
      writeLimit: 4,
      onBatchStart: () => { throw new Error("diagnostic failure"); },
      onTransaction: () => { throw new Error("metric failure"); },
      onBatchFinish: () => { throw new Error("reporting failure"); },
    });

    await expect(database.bulkDocs({ docs, new_edits: false })).resolves.toEqual([]);
    processor.restore();
  });

  it("keeps the selected revision write limit at four", () => {
    expect(BOUNDED_REVISION_WRITE_LIMIT).toBe(4);
  });
});
