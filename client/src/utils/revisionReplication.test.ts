import {
  BOUNDED_REVISION_MIN_LEAVES,
  BOUNDED_REVISION_MIN_METADATA_COMPLEXITY,
  BOUNDED_REVISION_WRITE_LIMIT,
  classifyLocalIndexedDbFailure,
  installBoundedRevisionWrites,
  planRevisionWrites,
  summarizeIncomingRevisions,
  waitForRevisionTransaction,
  waitForRevisionWritesIdle,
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
  it("classifies only known IndexedDB write failures", () => {
    expect(classifyLocalIndexedDbFailure({ name: "indexed_db_went_bad", status: 500 }))
      .toBe("indexeddb-global-failure");
    expect(classifyLocalIndexedDbFailure({ name: "UnknownError", status: 500 }))
      .toBe("indexeddb-global-failure");
    expect(classifyLocalIndexedDbFailure({ name: "InvalidStateError" }))
      .toBe("indexeddb-transaction-state");
    expect(classifyLocalIndexedDbFailure({ name: "AbortError" })).toBeNull();
    expect(classifyLocalIndexedDbFailure(new Error("network unavailable"))).toBeNull();
  });

  it("reports a foreground stall without claiming or causing transaction abort", async () => {
    jest.useFakeTimers();
    let finishWrite: (() => void) | undefined;
    const writer = {
      hasInFlightWrite: true,
      whenIdle: () => new Promise<void>((resolve) => { finishWrite = resolve; }),
    };
    let settled = false;
    const waiting = waitForRevisionWritesIdle(writer, 100).then((idle) => {
      settled = true;
      return idle;
    });

    jest.advanceTimersByTime(100);
    await expect(waiting).resolves.toBe(false);
    expect(settled).toBe(true);
    expect(writer.hasInFlightWrite).toBe(true);
    finishWrite?.();
    jest.useRealTimers();
  });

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

  it("keeps the measured 28-leaf workload in one bulk write", () => {
    const conflictDepths = [1000, ...Array.from({ length: 26 }, () => 528), 537];
    const conflictedLeaves = conflictDepths.map((depth, index) =>
      revision("moderate-credits", `revision-${index}`, depth));
    const ordinaryDocuments = Array.from({ length: 74 }, (_, index) =>
      revision(`ordinary-${index}`, `ordinary-revision-${index}`, 1));
    const plan = planRevisionWrites([...conflictedLeaves, ...ordinaryDocuments]);

    expect(plan.summary.uniqueDocumentCount).toBe(75);
    expect(plan.summary.incomingLeafRevisionCount).toBe(102);
    expect(plan.summary.maxLeafCountPerDocument).toBe(28);
    expect(plan.summary.maxRevisionHistoryDepth).toBe(1000);
    expect(plan.summary.estimatedMetadataComplexity).toBe(15_339);
    expect(plan.boundedDocuments).toHaveLength(0);
    expect(plan.ordinaryDocuments).toHaveLength(102);
  });

  it("bounds only revision metadata above the measured 50,000-complexity cutoff", () => {
    const belowCutoff = Array.from({ length: 40 }, (_, index) =>
      revision("large-but-ordinary", `below-${index}`, 1000));
    const aboveCutoff = Array.from({ length: 51 }, (_, index) =>
      revision("extreme-conflicts", `above-${index}`, 1000));

    expect(planRevisionWrites(belowCutoff).boundedDocuments).toHaveLength(0);
    expect(planRevisionWrites(aboveCutoff).boundedDocuments[0].documents).toHaveLength(51);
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
    expect(planRevisionWrites(docs).summary.estimatedMetadataComplexity).toBe(8_000);
  });

  it("requires both a leaf count and estimated history complexity before bounding", () => {
    const deepSingleLeaf = revision("deep", "one", 1000);
    const shallowConflictGroup = Array.from({ length: 25 }, (_, index) => revision("shallow", `hash-${index}`, 10));
    const docs = [deepSingleLeaf, ...shallowConflictGroup];
    const plan = planRevisionWrites(docs);

    expect(plan.boundedDocuments).toHaveLength(0);
    expect(BOUNDED_REVISION_MIN_LEAVES).toBeGreaterThan(1);
    expect(BOUNDED_REVISION_MIN_METADATA_COMPLEXITY).toBeGreaterThan(1000);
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
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4, minMetadataComplexity: 8_000 });

    await database.bulkDocs(request);

    expect(bulkDocs).toHaveBeenCalledTimes(1);
    expect(bulkDocs).toHaveBeenCalledWith(request);
    processor.restore();
    expect(bulkDocs).toHaveBeenCalledTimes(1);
  });

  it("gives each successful transaction its own stall window across a long batch", async () => {
    jest.useFakeTimers();
    const { database, bulkDocs } = createDatabase();
    bulkDocs.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
      return [];
    });
    const transactionWaits: Promise<boolean>[] = [];
    const processor = installBoundedRevisionWrites(database, {
      writeLimit: 4,
      minLeaves: 8,
      minMetadataComplexity: 8_000,
      onTransactionStart: (_count, _bounded, transaction) => {
        transactionWaits.push(waitForRevisionTransaction(transaction, 100));
      },
    });
    const documents = Array.from({ length: 12 }, (_, index) =>
      revision("complex", `long-${index}`, 1000));

    const write = database.bulkDocs({ docs: documents, new_edits: false });
    await jest.advanceTimersByTimeAsync(240);
    await expect(write).resolves.toEqual([]);
    await expect(Promise.all(transactionWaits)).resolves.toEqual([false, false, false]);
    expect(bulkDocs).toHaveBeenCalledTimes(3);
    processor.restore();
    jest.useRealTimers();
  });

  it("reports one unresolved transaction as stalled without aborting or overlapping it", async () => {
    jest.useFakeTimers();
    const { database, bulkDocs } = createDatabase();
    let finish!: (rows: unknown[]) => void;
    bulkDocs.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    let transactionWait!: Promise<boolean>;
    const processor = installBoundedRevisionWrites(database, {
      onTransactionStart: (_count, _bounded, transaction) => {
        transactionWait = waitForRevisionTransaction(transaction, 100);
      },
    });
    const write = database.bulkDocs({ docs: [revision("one", "one", 1)], new_edits: false });

    await jest.advanceTimersByTimeAsync(100);
    await expect(transactionWait).resolves.toBe(true);
    expect(bulkDocs).toHaveBeenCalledTimes(1);
    finish([]);
    await expect(write).resolves.toEqual([]);
    processor.restore();
    jest.useRealTimers();
  });

  it("treats a transaction settling just before its timeout as progress", async () => {
    jest.useFakeTimers();
    let settle!: () => void;
    const transaction = {
      id: 1,
      settled: new Promise<void>((resolve) => { settle = resolve; }),
    };
    const waiting = waitForRevisionTransaction(transaction, 100);
    jest.advanceTimersByTime(99);
    settle();
    await expect(waiting).resolves.toBe(false);
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
  });

  it("does not start a watchdog for a transaction that is already settled", async () => {
    jest.useFakeTimers();
    const transaction = { id: 1, settled: Promise.resolve() };

    await expect(waitForRevisionTransaction(transaction, 100)).resolves.toBe(false);
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
  });

  it("pauses a transaction watchdog in the background and allows a fresh foreground window", async () => {
    jest.useFakeTimers();
    let settle!: () => void;
    const transaction = {
      id: 1,
      settled: new Promise<void>((resolve) => { settle = resolve; }),
    };
    const originalVisibility = document.visibilityState;
    let visibility: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    const waiting = waitForRevisionTransaction(transaction, 100);

    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    jest.advanceTimersByTime(500);
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    jest.advanceTimersByTime(99);
    expect(jest.getTimerCount()).toBe(1);
    settle();
    await expect(waiting).resolves.toBe(false);
    expect(jest.getTimerCount()).toBe(0);
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: originalVisibility,
    });
    jest.useRealTimers();
  });

  it("counts only foreground time after backgrounding before reporting a stall", async () => {
    jest.useFakeTimers();
    let settle!: () => void;
    const transaction = {
      id: 1,
      settled: new Promise<void>((resolve) => { settle = resolve; }),
    };
    const originalVisibility = document.visibilityState;
    let visibility: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    let stalled: boolean | undefined;
    const waiting = waitForRevisionTransaction(transaction, 100).then((value) => { stalled = value; });

    jest.advanceTimersByTime(40);
    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    jest.advanceTimersByTime(1_000);
    expect(stalled).toBeUndefined();
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    jest.advanceTimersByTime(59);
    expect(stalled).toBeUndefined();
    jest.advanceTimersByTime(1);
    await expect(waiting).resolves.toBeUndefined();
    expect(stalled).toBe(true);
    settle();
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: originalVisibility,
    });
    jest.useRealTimers();
  });

  it("gives an unresolved write a full replacement window after a late timer", async () => {
    jest.useFakeTimers();
    const transaction = {
      id: 1,
      settled: new Promise<void>(() => undefined),
    };
    let stalled: boolean | undefined;
    const waiting = waitForRevisionTransaction(transaction, 100).then((value) => { stalled = value; });

    // The original watchdog deadline has passed while the page was suspended.
    jest.setSystemTime(new Date(Date.now() + 1_500));
    jest.advanceTimersByTime(100);
    expect(jest.getTimerCount()).toBe(1);
    jest.advanceTimersByTime(99);
    expect(stalled).toBeUndefined();
    jest.advanceTimersByTime(1);
    await expect(waiting).resolves.toBeUndefined();
    expect(stalled).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
  });

  it("does not report a transaction stalled when it settles inside the replacement window", async () => {
    jest.useFakeTimers();
    let settle!: () => void;
    const transaction = {
      id: 1,
      settled: new Promise<void>((resolve) => { settle = resolve; }),
    };
    const waiting = waitForRevisionTransaction(transaction, 100);

    jest.setSystemTime(new Date(Date.now() + 1_500));
    jest.advanceTimersByTime(100);
    jest.advanceTimersByTime(99);
    settle();
    await expect(waiting).resolves.toBe(false);
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
  });

  it("accounts foreground time monotonically when the system clock changes", async () => {
    jest.useFakeTimers();
    const originalVisibility = document.visibilityState;
    let visibility: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    let settle!: () => void;
    const transaction = {
      id: 1,
      settled: new Promise<void>((resolve) => { settle = resolve; }),
    };
    const waiting = waitForRevisionTransaction(transaction, 100);

    jest.advanceTimersByTime(40);
    jest.setSystemTime(new Date(Date.now() - 60_000));
    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    jest.advanceTimersByTime(1_000);
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    jest.advanceTimersByTime(59);
    expect(jest.getTimerCount()).toBe(1);
    jest.advanceTimersByTime(1);
    await expect(waiting).resolves.toBe(true);

    settle();
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: originalVisibility,
    });
    jest.useRealTimers();
  });

  it("chunks only the complex document while keeping ordinary documents in one write", async () => {
    const { database, bulkDocs } = createDatabase();
    const docs = [
      revision("complex", "a", 1000),
      revision("ordinary-1", "b", 5),
      revision("complex", "c", 1000),
      revision("ordinary-2", "d", 5),
      ...Array.from({ length: 7 }, (_, index) => revision("complex", `e-${index}`, 1000)),
    ];
    const onTransaction = jest.fn();
    const processor = installBoundedRevisionWrites(database, {
      writeLimit: 4, minMetadataComplexity: 8_000, onTransaction,
    });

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

  it("does not reinterpret winning revisions or attachments while splitting tombstone revisions", async () => {
    const { database, bulkDocs } = createDatabase();
    const docs = Array.from({ length: 8 }, (_, index) => revision("complex", `hash-${index}`, 1000, {
      ...(index === 7 ? { _deleted: true } : {}),
      ...(index === 0 ? { _attachments: { file: { stub: true, digest: "md5-local" } } } : {}),
    }));
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4, minMetadataComplexity: 8_000 });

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
    const processor = installBoundedRevisionWrites(database, {
      writeLimit: 4, minMetadataComplexity: 8_000, onBatchFinish,
    });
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
    const processor = installBoundedRevisionWrites(database, {
      writeLimit: 4, minMetadataComplexity: 8_000, onBatchFinish,
    });

    await expect(database.bulkDocs({ docs, new_edits: false })).resolves.toEqual([denied]);

    expect(bulkDocs).toHaveBeenCalledTimes(2);
    expect(onBatchFinish.mock.calls[0][3]).toBe("complete");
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
      minMetadataComplexity: 8_000,
      isCancelled: () => cancelled,
      onBatchFinish,
    });

    await expect(database.bulkDocs({ docs, new_edits: false })).rejects.toMatchObject({ name: "AbortError" });

    expect(bulkDocs).toHaveBeenCalledTimes(1);
    expect(onBatchFinish.mock.calls[0][3]).toBe("cancelled");
    processor.restore();
  });

  it("lets an entered write settle, then stops before the next transaction after cancel and restore", async () => {
    const { database, bulkDocs } = createDatabase();
    let finishFirstWrite: ((rows: unknown[]) => void) | undefined;
    let notifyFirstWriteStarted: (() => void) | undefined;
    const firstWriteStarted = new Promise<void>((resolve) => {
      notifyFirstWriteStarted = resolve;
    });
    bulkDocs.mockImplementationOnce(() => new Promise((resolve) => {
      finishFirstWrite = resolve;
      notifyFirstWriteStarted?.();
    }));
    const docs = Array.from({ length: 8 }, (_, index) => revision("complex", `hash-${index}`, 1000));
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4, minMetadataComplexity: 8_000 });

    const write = database.bulkDocs({ docs, new_edits: false });
    await firstWriteStarted;
    expect(bulkDocs).toHaveBeenCalledTimes(1);
    expect(processor.hasInFlightWrite).toBe(true);

    processor.cancel();
    processor.restore();
    const idle = processor.whenIdle();
    finishFirstWrite?.([]);

    await expect(write).rejects.toMatchObject({ name: "AbortError" });
    await expect(idle).resolves.toBeUndefined();
    expect(processor.hasInFlightWrite).toBe(false);
    expect(bulkDocs).toHaveBeenCalledTimes(1);
  });

  it("only wraps new_edits:false writes and can be cancelled explicitly", async () => {
    const { database, bulkDocs } = createDatabase();
    const docs = Array.from({ length: 8 }, (_, index) => revision("complex", `hash-${index}`, 1000));
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4, minMetadataComplexity: 8_000 });

    await database.bulkDocs({ docs, new_edits: true });
    processor.cancel();
    await expect(database.bulkDocs({ docs, new_edits: false })).rejects.toMatchObject({ name: "AbortError" });

    expect(bulkDocs).toHaveBeenCalledTimes(1);
    processor.restore();
  });

  it("unwinds restored wrappers without replacing a newer wrapper", () => {
    const { database, bulkDocs } = createDatabase();
    const first = installBoundedRevisionWrites(database);
    const firstWrapper = database.bulkDocs;
    const second = installBoundedRevisionWrites(database);
    const secondWrapper = database.bulkDocs;

    first.restore();
    expect(database.bulkDocs).toBe(secondWrapper);
    second.restore();

    expect(database.bulkDocs).toBe(bulkDocs);
    expect(database.bulkDocs).not.toBe(firstWrapper);
  });

  it("skips a restored predecessor when a newer wrapper dispatches a write", async () => {
    const { database, bulkDocs } = createDatabase();
    const predecessor = installBoundedRevisionWrites(database, {
      writeLimit: 4,
      minMetadataComplexity: 8_000,
    });
    const activeWrapper = installBoundedRevisionWrites(database, {
      minMetadataComplexity: 100_000,
    });
    predecessor.restore();
    const docs = Array.from({ length: 8 }, (_, index) => revision("nested", `nested-${index}`, 1000));

    await database.bulkDocs({ docs, new_edits: false });

    expect(bulkDocs).toHaveBeenCalledTimes(1);
    activeWrapper.restore();
    expect(database.bulkDocs).toBe(bulkDocs);
  });

  it("keeps an already-entered write alive when its wrapper is restored", async () => {
    const { database, bulkDocs } = createDatabase();
    let finish!: (rows: unknown[]) => void;
    bulkDocs.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const processor = installBoundedRevisionWrites(database, {
      writeLimit: 4,
      minMetadataComplexity: 8_000,
    });
    const docs = Array.from({ length: 8 }, (_, index) => revision("in-flight", `in-flight-${index}`, 1000));
    const write = database.bulkDocs({ docs, new_edits: false });
    await Promise.resolve();
    expect(bulkDocs).toHaveBeenCalledTimes(1);

    processor.restore();
    finish([]);
    await expect(write).resolves.toEqual([]);
    expect(bulkDocs).toHaveBeenCalledTimes(2);
    expect((bulkDocs.mock.calls[1][0] as { docs: unknown[] }).docs).toHaveLength(4);
  });

  it("propagates native-path error rows and reports non-permission failures", async () => {
    const { database, bulkDocs } = createDatabase();
    const errorRow = { id: "ordinary-doc", error: "timeout" };
    bulkDocs.mockResolvedValueOnce([errorRow]);
    const onWriteFailure = jest.fn();
    const onBatchFinish = jest.fn();
    const processor = installBoundedRevisionWrites(database, { onWriteFailure, onBatchFinish });

    await expect(database.bulkDocs({ docs: [revision("ordinary-doc", "r1", 5)], new_edits: false }))
      .rejects.toEqual(errorRow);

    expect(onWriteFailure).toHaveBeenCalledWith(errorRow);
    expect(onBatchFinish).toHaveBeenLastCalledWith(
      undefined,
      expect.anything(),
      expect.objectContaining({ failedWriteTransactionCount: 1 }),
      "failure",
    );
    processor.restore();
  });

  it("keeps native permission-denied row handling intact", async () => {
    const { database, bulkDocs } = createDatabase();
    const deniedRow = { id: "denied-doc", error: "unauthorized", status: 401 };
    bulkDocs.mockResolvedValueOnce([deniedRow]);
    const onWriteFailure = jest.fn();
    const processor = installBoundedRevisionWrites(database, { onWriteFailure });

    await expect(database.bulkDocs({ docs: [revision("denied-doc", "r1", 5)], new_edits: false }))
      .resolves.toEqual([deniedRow]);

    expect(onWriteFailure).not.toHaveBeenCalled();
    processor.restore();
  });

  it("uses the bulk options new_edits value before the request body value", async () => {
    const { database, bulkDocs } = createDatabase();
    const docs = Array.from({ length: 8 }, (_, index) => revision("complex", `hash-${index}`, 1000));
    const processor = installBoundedRevisionWrites(database, { writeLimit: 4, minMetadataComplexity: 8_000 });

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
      minMetadataComplexity: 8_000,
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
