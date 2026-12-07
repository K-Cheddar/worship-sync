export type IncomingRevisionDocument = {
  _id?: unknown;
  _rev?: unknown;
  _deleted?: unknown;
  _revisions?: { ids?: unknown; start?: unknown } | null;
  type?: unknown;
  docType?: unknown;
};

export type RevisionDocumentComplexity = {
  documentId: string;
  documentType: string | null;
  incomingLeafRevisionCount: number;
  maxRevisionHistoryDepth: number;
  estimatedMetadataComplexity: number;
};

export type RevisionBatchComplexity = {
  uniqueDocumentCount: number;
  incomingLeafRevisionCount: number;
  maxLeafCountPerDocument: number;
  maxRevisionHistoryDepth: number;
  estimatedMetadataComplexity: number;
  likelyContributors: RevisionDocumentComplexity[];
  documentComplexities: RevisionDocumentComplexity[];
  documentsById: Map<string, IncomingRevisionDocument | IncomingRevisionDocument[]>;
};

export const BOUNDED_REVISION_WRITE_LIMIT = 4;
export const BOUNDED_REVISION_MIN_LEAVES = 8;
export const BOUNDED_REVISION_MIN_METADATA_COMPLEXITY = 50_000;

const getRevisionHistoryDepth = (document: IncomingRevisionDocument) => {
  const ids = document._revisions?.ids;
  if (Array.isArray(ids) && ids.length > 0) return ids.length;
  const generation = typeof document._rev === "string"
    ? Number(/^([0-9]+)-/.exec(document._rev)?.[1])
    : 0;
  return Number.isSafeInteger(generation) && generation > 0 ? generation : 0;
};

const getDocumentType = (document: IncomingRevisionDocument) => {
  const type = typeof document.type === "string" ? document.type : document.docType;
  return typeof type === "string" ? type.slice(0, 80) : null;
};

const isPermissionDeniedRow = (row: unknown) => {
  if (!row || typeof row !== "object") return false;
  const error = row as { error?: unknown; name?: unknown; status?: unknown };
  const errorName = String(error.name ?? error.error ?? "").toLowerCase();
  return errorName === "unauthorized" || errorName === "forbidden" ||
    error.status === 401 || error.status === 403;
};

/** Inspect revision metadata only; document bodies and attachment data are never serialized or walked. */
export const summarizeIncomingRevisions = (
  incomingDocuments: readonly IncomingRevisionDocument[],
): RevisionBatchComplexity => {
  const groupsById = new Map<string, {
    documents: IncomingRevisionDocument | IncomingRevisionDocument[];
    summary: RevisionDocumentComplexity;
    seenRevisionIds: string | Set<string> | null;
  }>();

  for (const document of incomingDocuments) {
    if (typeof document._id !== "string") continue;
    const documentId = document._id;
    const revisionId = typeof document._rev === "string" ? document._rev : null;
    let group = groupsById.get(documentId);
    if (!group) {
      group = {
        documents: document,
        summary: {
          documentId,
          documentType: getDocumentType(document),
          incomingLeafRevisionCount: 0,
          maxRevisionHistoryDepth: 0,
          estimatedMetadataComplexity: 0,
        },
        seenRevisionIds: revisionId,
      };
      groupsById.set(documentId, group);
    } else {
      if (Array.isArray(group.documents)) group.documents.push(document);
      else group.documents = [group.documents, document];

      if (revisionId) {
        if (group.seenRevisionIds === revisionId) continue;
        if (group.seenRevisionIds instanceof Set) {
          if (group.seenRevisionIds.has(revisionId)) continue;
          group.seenRevisionIds.add(revisionId);
        } else if (group.seenRevisionIds === null) {
          group.seenRevisionIds = revisionId;
        } else {
          group.seenRevisionIds = new Set([group.seenRevisionIds, revisionId]);
        }
      }
    }

    const historyDepth = getRevisionHistoryDepth(document);
    group.summary.incomingLeafRevisionCount += 1;
    group.summary.maxRevisionHistoryDepth = Math.max(group.summary.maxRevisionHistoryDepth, historyDepth);
    group.summary.estimatedMetadataComplexity += historyDepth;
    group.summary.documentType ??= getDocumentType(document);
  }

  const documentsById = new Map<string, IncomingRevisionDocument | IncomingRevisionDocument[]>();
  const documents = [...groupsById].map(([documentId, group]) => {
    documentsById.set(documentId, group.documents);
    return group.summary;
  });
  let maxLeafCountPerDocument = 0;
  let maxRevisionHistoryDepth = 0;
  let estimatedMetadataComplexity = 0;
  for (const document of documents) {
    maxLeafCountPerDocument = Math.max(maxLeafCountPerDocument, document.incomingLeafRevisionCount);
    maxRevisionHistoryDepth = Math.max(maxRevisionHistoryDepth, document.maxRevisionHistoryDepth);
    estimatedMetadataComplexity += document.estimatedMetadataComplexity;
  }
  const documentComplexities = documents.sort(
    (left, right) => right.estimatedMetadataComplexity - left.estimatedMetadataComplexity,
  );
  const likelyContributors = documentComplexities.slice(0, 3);

  return {
    uniqueDocumentCount: documentsById.size,
    incomingLeafRevisionCount: documents.reduce(
      (total, document) => total + document.incomingLeafRevisionCount,
      0,
    ),
    maxLeafCountPerDocument,
    maxRevisionHistoryDepth,
    estimatedMetadataComplexity,
    likelyContributors,
    documentComplexities,
    documentsById,
  };
};

export const shouldBoundRevisionWrites = (
  document: RevisionDocumentComplexity,
  options: { minLeaves?: number; minMetadataComplexity?: number } = {},
) => document.incomingLeafRevisionCount >= (options.minLeaves ?? BOUNDED_REVISION_MIN_LEAVES) &&
  document.estimatedMetadataComplexity >= (options.minMetadataComplexity ?? BOUNDED_REVISION_MIN_METADATA_COMPLEXITY);

export type RevisionWritePlan = {
  summary: RevisionBatchComplexity;
  ordinaryDocuments: IncomingRevisionDocument[];
  boundedDocuments: Array<{ summary: RevisionDocumentComplexity; documents: IncomingRevisionDocument[] }>;
};

export const planRevisionWrites = (
  incomingDocuments: readonly IncomingRevisionDocument[],
  options: { minLeaves?: number; minMetadataComplexity?: number } = {},
): RevisionWritePlan => {
  const summary = summarizeIncomingRevisions(incomingDocuments);
  const boundedIds = new Set<string>();
  const allBounded = summary.documentComplexities.flatMap((documentSummary) => {
    if (!shouldBoundRevisionWrites(documentSummary, options)) return [];
    boundedIds.add(documentSummary.documentId);
    const groupedDocuments = summary.documentsById.get(documentSummary.documentId);
    return [{
      summary: documentSummary,
      documents: groupedDocuments
        ? Array.isArray(groupedDocuments) ? groupedDocuments : [groupedDocuments]
        : [],
    }];
  });

  return {
    summary,
    ordinaryDocuments: incomingDocuments.filter(
      (document) => typeof document._id !== "string" || !boundedIds.has(document._id),
    ),
    boundedDocuments: allBounded,
  };
};

type BulkDocsDatabase = {
  bulkDocs: (...args: unknown[]) => Promise<unknown[]>;
};
type BulkDocsMethod = BulkDocsDatabase["bulkDocs"];

const revisionWriteWrapperPredecessors = new WeakMap<BulkDocsMethod, BulkDocsMethod>();
const restoredRevisionWriteWrappers = new WeakSet<BulkDocsMethod>();

const resolveActiveBulkDocsMethod = (method: BulkDocsMethod): BulkDocsMethod => {
  let current = method;
  const visited = new Set<BulkDocsMethod>();
  while (restoredRevisionWriteWrappers.has(current) && !visited.has(current)) {
    visited.add(current);
    const predecessor = revisionWriteWrapperPredecessors.get(current);
    if (!predecessor) break;
    current = predecessor;
  }
  return current;
};

export type RevisionWriteTransaction = {
  id: number;
  documentCount: number;
  durationMs: number;
  bounded: boolean;
  outcome: "committed" | "failed";
};

export type RevisionWriteTransactionLifecycle = {
  id: number;
  settled: Promise<void>;
};

export type RevisionWriteMetrics = {
  processingDurationMs: number;
  writeTransactionCount: number;
  committedWriteTransactionCount: number;
  failedWriteTransactionCount: number;
  unattemptedWriteTransactionCount: number;
  failedDocumentCount: number;
  boundedWriteTransactionCount: number;
  boundedRevisionWriteCount: number;
  maxWriteTransactionSize: number;
  totalWriteDurationMs: number;
  maxWriteDurationMs: number;
};

export type RevisionWriteOutcome = "complete" | "cancelled" | "failure";

export type LocalIndexedDbFailureClass =
  | "indexeddb-global-failure"
  | "indexeddb-transaction-state";

/** Classify known local IndexedDB failures without inspecting document data. */
export const classifyLocalIndexedDbFailure = (
  error: unknown,
): LocalIndexedDbFailureClass | null => {
  if (!error || typeof error !== "object") return null;
  const value = error as {
    name?: unknown;
    error?: unknown;
    reason?: unknown;
    status?: unknown;
  };
  const names = [value.name, value.error, value.reason]
    .filter((name): name is string => typeof name === "string")
    .map((name) => name.toLowerCase());
  if (names.includes("indexed_db_went_bad")) return "indexeddb-global-failure";
  if (names.includes("unknownerror") && Number(value.status) === 500) {
    return "indexeddb-global-failure";
  }
  if (names.some((name) => name === "invalidstateerror" || name === "transactioninactiveerror")) {
    return "indexeddb-transaction-state";
  }
  return null;
};

export type RevisionWriteLifecycle = {
  hasInFlightWrite: boolean;
  whenIdle: () => Promise<void>;
};

/**
 * Wait only while the page is foregrounded. A false result means the operation
 * is still pending; it does not mean the underlying IndexedDB transaction was
 * aborted or is safe to replace.
 */
export const waitForRevisionWritesIdle = (
  writer: RevisionWriteLifecycle,
  foregroundTimeoutMs: number,
) => new Promise<boolean>((resolve) => {
  if (!writer.hasInFlightWrite) {
    resolve(true);
    return;
  }

  let remainingMs = Math.max(0, foregroundTimeoutMs);
  let foregroundStartedAt: number | null = null;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  const stopForegroundTimer = () => {
    if (timeout !== undefined) {
      clearTimeout(timeout);
      timeout = undefined;
    }
    if (foregroundStartedAt !== null) {
      remainingMs = Math.max(0, remainingMs - (performance.now() - foregroundStartedAt));
      foregroundStartedAt = null;
    }
  };
  const finish = (idle: boolean) => {
    if (finished) return;
    finished = true;
    stopForegroundTimer();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    resolve(idle);
  };
  const startForegroundTimer = () => {
    if (foregroundStartedAt !== null) return;
    foregroundStartedAt = performance.now();
    timeout = setTimeout(() => finish(false), remainingMs);
  };
  const onVisibilityChange = () => {
    if (document.visibilityState === "visible") startForegroundTimer();
    else stopForegroundTimer();
  };

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  void writer.whenIdle().then(() => finish(true));
  if (typeof document === "undefined" || document.visibilityState === "visible") {
    startForegroundTimer();
  }
});

/**
 * Wait for one concrete PouchDB bulk write. A false result means that write is
 * still unresolved; it is never evidence that IndexedDB aborted it.
 */
export const waitForRevisionTransaction = (
  transaction: RevisionWriteTransactionLifecycle,
  foregroundTimeoutMs: number,
) => new Promise<boolean>((resolve) => {
  let remainingMs = Math.max(0, foregroundTimeoutMs);
  let foregroundStartedAt: number | null = null;
  let wallClockStartedAt: number | null = null;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  const stopForegroundTimer = () => {
    if (timeout !== undefined) {
      clearTimeout(timeout);
      timeout = undefined;
    }
    if (foregroundStartedAt !== null) {
      remainingMs = Math.max(0, remainingMs - (performance.now() - foregroundStartedAt));
      foregroundStartedAt = null;
      wallClockStartedAt = null;
    }
  };
  const finish = (stalled: boolean) => {
    if (finished) return;
    finished = true;
    stopForegroundTimer();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    resolve(stalled);
  };
  const startForegroundTimer = () => {
    if (foregroundStartedAt !== null || finished) return;
    foregroundStartedAt = performance.now();
    wallClockStartedAt = Date.now();
    const scheduledFor = remainingMs;
    timeout = setTimeout(() => {
      const now = Date.now();
      const elapsed = now - (wallClockStartedAt ?? now);
      const lateBy = Math.max(0, elapsed - scheduledFor);
      if (typeof document !== "undefined" && document.visibilityState !== "visible") {
        stopForegroundTimer();
        return;
      }
      if (lateBy > 1_000) {
        // A heavily delayed timer can be a suspended page resuming. Grant the
        // transaction a fresh foreground window instead of inferring abort.
        stopForegroundTimer();
        remainingMs = foregroundTimeoutMs;
        startForegroundTimer();
        return;
      }
      finish(true);
    }, remainingMs);
  };
  const onVisibilityChange = () => {
    if (document.visibilityState === "visible") startForegroundTimer();
    else stopForegroundTimer();
  };

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  void transaction.settled.then(() => finish(false));
  if (typeof document === "undefined" || document.visibilityState === "visible") {
    startForegroundTimer();
  }
});

export const installBoundedRevisionWrites = (
  database: BulkDocsDatabase,
  options: {
    onBatchStart?: (summary: RevisionBatchComplexity, bounded: boolean) => unknown;
    onTransactionStart?: (
      documentCount: number,
      bounded: boolean,
      transaction: RevisionWriteTransactionLifecycle,
    ) => void;
    onTransaction?: (token: unknown, transaction: RevisionWriteTransaction) => void;
    onWriteFailure?: (error: unknown) => void;
    onBatchFinish?: (
      token: unknown,
      summary: RevisionBatchComplexity,
      metrics: RevisionWriteMetrics,
      outcome: RevisionWriteOutcome,
    ) => void;
    isCancelled?: () => boolean;
    writeLimit?: number;
    minLeaves?: number;
    minMetadataComplexity?: number;
  } = {},
) => {
  const originalBulkDocs = database.bulkDocs;
  let cancelled = false;
  let restored = false;
  let inFlightWriteCount = 0;
  let nextTransactionId = 0;
  const idleWaiters = new Set<() => void>();
  const writeLimit = Number.isSafeInteger(options.writeLimit) && (options.writeLimit ?? 0) > 0
    ? options.writeLimit!
    : BOUNDED_REVISION_WRITE_LIMIT;
  const isCancelled = () => cancelled || options.isCancelled?.() === true;
  const notify = (callback: (() => void) | undefined) => {
    try {
      callback?.();
    } catch {
      // Diagnostics and metrics callbacks must never affect replication writes.
    }
  };
  const cancelledError = () => Object.assign(
    new Error("Revision writes stopped because replication was cancelled."),
    { name: "AbortError" },
  );
  const waitForIdle = () => inFlightWriteCount === 0
    ? Promise.resolve()
    : new Promise<void>((resolve) => idleWaiters.add(resolve));
  const settleIdleWaiters = () => {
    if (inFlightWriteCount !== 0) return;
    idleWaiters.forEach((resolve) => resolve());
    idleWaiters.clear();
  };

  const wrappedBulkDocs = async (...args: unknown[]) => {
    const dispatchPredecessor = (writeArgs: unknown[]) =>
      resolveActiveBulkDocsMethod(originalBulkDocs).apply(database, writeArgs);
    const payload = args[0];
    const bulkOptions = args[1] as { new_edits?: unknown } | undefined;
    const bulkRequest = !Array.isArray(payload) && payload && typeof payload === "object"
      ? payload as { docs?: unknown; new_edits?: unknown }
      : null;
    const incomingDocuments = Array.isArray(payload)
      ? payload
      : Array.isArray(bulkRequest?.docs) ? bulkRequest.docs : null;
    const newEditsFalse = bulkOptions?.new_edits === undefined
      ? bulkRequest?.new_edits === false
      : bulkOptions.new_edits === false;
    if (!newEditsFalse || !incomingDocuments) {
      return dispatchPredecessor(args);
    }

    inFlightWriteCount += 1;
    try {

      const documents = incomingDocuments as IncomingRevisionDocument[];
      const startedAt = performance.now();
      const plan = planRevisionWrites(documents, {
        minLeaves: options.minLeaves,
        minMetadataComplexity: options.minMetadataComplexity,
      });
      const deniedRows: unknown[] = [];
      const failedDocumentIds = new Set<string>();
      const plannedWriteTransactionCount = plan.boundedDocuments.length === 0
        ? documents.length > 0 ? 1 : 0
        : (plan.ordinaryDocuments.length > 0 ? 1 : 0) + plan.boundedDocuments.reduce(
          (total, group) => total + Math.ceil(group.documents.length / writeLimit),
          0,
        );
      const metrics: RevisionWriteMetrics = {
        processingDurationMs: 0,
        writeTransactionCount: 0,
        committedWriteTransactionCount: 0,
        failedWriteTransactionCount: 0,
        unattemptedWriteTransactionCount: plannedWriteTransactionCount,
        failedDocumentCount: 0,
        boundedWriteTransactionCount: 0,
        boundedRevisionWriteCount: 0,
        maxWriteTransactionSize: 0,
        totalWriteDurationMs: 0,
        maxWriteDurationMs: 0,
      };
      const recordTransaction = (
        id: number,
        transactionStartedAt: number,
        writeDocuments: IncomingRevisionDocument[],
        bounded: boolean,
        outcome: "committed" | "failed",
        errorRows: unknown[] = [],
      ) => {
        const durationMs = Math.max(0, performance.now() - transactionStartedAt);
        metrics.writeTransactionCount += 1;
        metrics.committedWriteTransactionCount += outcome === "committed" ? 1 : 0;
        metrics.failedWriteTransactionCount += outcome === "failed" ? 1 : 0;
        metrics.boundedWriteTransactionCount += bounded ? 1 : 0;
        metrics.boundedRevisionWriteCount += bounded ? writeDocuments.length : 0;
        metrics.maxWriteTransactionSize = Math.max(metrics.maxWriteTransactionSize, writeDocuments.length);
        metrics.totalWriteDurationMs += durationMs;
        metrics.maxWriteDurationMs = Math.max(metrics.maxWriteDurationMs, durationMs);
        if (outcome === "failed") {
          const failedIds = errorRows.flatMap((row) => {
            if (!row || typeof row !== "object") return [];
            const id = (row as { id?: unknown }).id;
            return typeof id === "string" ? [id] : [];
          });
          for (const id of failedIds.length > 0
            ? failedIds
            : writeDocuments.flatMap((document) => typeof document._id === "string" ? [document._id] : [])) {
            failedDocumentIds.add(id);
          }
        }
        metrics.failedDocumentCount = failedDocumentIds.size;
        metrics.unattemptedWriteTransactionCount = Math.max(
          0,
          plannedWriteTransactionCount - metrics.committedWriteTransactionCount - metrics.failedWriteTransactionCount,
        );
        notify(() => options.onTransaction?.(token, {
          id,
          documentCount: writeDocuments.length,
          durationMs,
          bounded,
          outcome,
        }));
      };
      let token: unknown;
      try {
        token = options.onBatchStart?.(plan.summary, plan.boundedDocuments.length > 0);
      } catch {
        token = undefined;
      }

      const write = async (writeDocuments: IncomingRevisionDocument[], bounded: boolean) => {
        if (writeDocuments.length === 0) return;
        if (isCancelled()) throw cancelledError();

        const transactionStartedAt = performance.now();
        let settleTransaction!: () => void;
        const transaction: RevisionWriteTransactionLifecycle = {
          id: ++nextTransactionId,
          settled: new Promise<void>((resolve) => { settleTransaction = resolve; }),
        };
        notify(() => options.onTransactionStart?.(writeDocuments.length, bounded, transaction));
        const request = Array.isArray(payload)
          ? writeDocuments
          : { ...bulkRequest, docs: writeDocuments };
        let rows: unknown[];
        try {
          rows = await dispatchPredecessor([request, ...args.slice(1)]);
        } catch (error) {
          recordTransaction(transaction.id, transactionStartedAt, writeDocuments, bounded, "failed");
          notify(() => options.onWriteFailure?.(error));
          throw error;
        } finally {
          settleTransaction();
        }

        const errors = (Array.isArray(rows) ? rows : []).filter((row) => Boolean(
          row && typeof row === "object" && "error" in row && (row as { error?: unknown }).error,
        ));
        recordTransaction(
          transaction.id,
          transactionStartedAt,
          writeDocuments,
          bounded,
          errors.length > 0 ? "failed" : "committed",
          errors,
        );
        const retryableFailure = errors.find((row) => !isPermissionDeniedRow(row));
        if (retryableFailure) {
          notify(() => options.onWriteFailure?.(retryableFailure));
          throw retryableFailure;
        }
        deniedRows.push(...errors);
        if (isCancelled()) throw cancelledError();
      };

      try {
        if (plan.boundedDocuments.length === 0) {
          if (isCancelled()) throw cancelledError();
          const transactionStartedAt = performance.now();
          let settleTransaction!: () => void;
          const transaction: RevisionWriteTransactionLifecycle = {
            id: ++nextTransactionId,
            settled: new Promise<void>((resolve) => { settleTransaction = resolve; }),
          };
          notify(() => options.onTransactionStart?.(documents.length, false, transaction));
          let rows: unknown[];
          try {
            rows = await dispatchPredecessor(args);
          } catch (error) {
            recordTransaction(transaction.id, transactionStartedAt, documents, false, "failed");
            notify(() => options.onWriteFailure?.(error));
            throw error;
          } finally {
            settleTransaction();
          }
          const errors = (Array.isArray(rows) ? rows : []).filter((row) => Boolean(
            row && typeof row === "object" && "error" in row && (row as { error?: unknown }).error,
          ));
          recordTransaction(
            transaction.id,
            transactionStartedAt,
            documents,
            false,
            errors.length > 0 ? "failed" : "committed",
            errors,
          );
          const retryableFailure = errors.find((row) => !isPermissionDeniedRow(row));
          if (retryableFailure) {
            notify(() => options.onWriteFailure?.(retryableFailure));
            throw retryableFailure;
          }
          metrics.processingDurationMs = Math.max(0, performance.now() - startedAt);
          if (isCancelled()) throw cancelledError();
          notify(() => options.onBatchFinish?.(token, plan.summary, metrics, "complete"));
          return rows;
        }

        await write(plan.ordinaryDocuments, false);
        for (const group of plan.boundedDocuments) {
          for (let index = 0; index < group.documents.length; index += writeLimit) {
            await write(group.documents.slice(index, index + writeLimit), true);
          }
        }
        metrics.processingDurationMs = Math.max(0, performance.now() - startedAt);
        notify(() => options.onBatchFinish?.(token, plan.summary, metrics, "complete"));
        // PouchDB filters successful `new_edits: false` results and handles permission denials.
        return deniedRows;
      } catch (error) {
        const outcome: RevisionWriteOutcome = isCancelled() || (error instanceof Error && error.name === "AbortError")
          ? "cancelled"
          : "failure";
        metrics.processingDurationMs = Math.max(0, performance.now() - startedAt);
        notify(() => options.onBatchFinish?.(token, plan.summary, metrics, outcome));
        throw error;
      }
    } finally {
      inFlightWriteCount = Math.max(0, inFlightWriteCount - 1);
      settleIdleWaiters();
    }
  };

  revisionWriteWrapperPredecessors.set(wrappedBulkDocs, originalBulkDocs);
  database.bulkDocs = wrappedBulkDocs;
  return {
    cancel: () => { cancelled = true; },
    get hasInFlightWrite() { return inFlightWriteCount > 0; },
    whenIdle: waitForIdle,
    restore: () => {
      if (restored) return;
      restored = true;
      restoredRevisionWriteWrappers.add(wrappedBulkDocs);
      if (database.bulkDocs === wrappedBulkDocs) {
        let nextBulkDocs = originalBulkDocs;
        while (restoredRevisionWriteWrappers.has(nextBulkDocs)) {
          const predecessor = revisionWriteWrapperPredecessors.get(nextBulkDocs);
          if (!predecessor) break;
          nextBulkDocs = predecessor;
        }
        database.bulkDocs = nextBulkDocs;
      }
    },
  };
};
