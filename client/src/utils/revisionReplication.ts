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
  incomingDeletedRevisionCount: number;
  maxRevisionHistoryDepth: number;
  estimatedMetadataComplexity: number;
};

export type RevisionBatchComplexity = {
  uniqueDocumentCount: number;
  incomingLeafRevisionCount: number;
  incomingDeletedRevisionCount: number;
  maxLeafCountPerDocument: number;
  maxRevisionHistoryDepth: number;
  estimatedMetadataComplexity: number;
  likelyContributors: RevisionDocumentComplexity[];
  documentComplexities: RevisionDocumentComplexity[];
  documentsById: Map<string, IncomingRevisionDocument | IncomingRevisionDocument[]>;
};

export const BOUNDED_REVISION_WRITE_LIMIT = 4;
export const BOUNDED_REVISION_MIN_LEAVES = 8;
export const BOUNDED_REVISION_MIN_METADATA_COMPLEXITY = 8_000;
export const BOUNDED_REVISION_MIN_DELETED_LEAVES = 1;
export const BOUNDED_REVISION_MIN_BATCH_METADATA_COMPLEXITY = 8_000;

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
          incomingDeletedRevisionCount: 0,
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
    if (document._deleted === true) group.summary.incomingDeletedRevisionCount += 1;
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
  let incomingDeletedRevisionCount = 0;
  for (const document of documents) {
    maxLeafCountPerDocument = Math.max(maxLeafCountPerDocument, document.incomingLeafRevisionCount);
    maxRevisionHistoryDepth = Math.max(maxRevisionHistoryDepth, document.maxRevisionHistoryDepth);
    estimatedMetadataComplexity += document.estimatedMetadataComplexity;
    incomingDeletedRevisionCount += document.incomingDeletedRevisionCount;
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
    incomingDeletedRevisionCount,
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
) => document.incomingLeafRevisionCount >= (options.minLeaves ?? BOUNDED_REVISION_MIN_LEAVES) ||
  document.estimatedMetadataComplexity >= (options.minMetadataComplexity ?? BOUNDED_REVISION_MIN_METADATA_COMPLEXITY) ||
  document.incomingDeletedRevisionCount >= BOUNDED_REVISION_MIN_DELETED_LEAVES;

export type RevisionWritePlan = {
  summary: RevisionBatchComplexity;
  ordinaryDocuments: IncomingRevisionDocument[];
  boundedDocuments: Array<{ summary: RevisionDocumentComplexity; documents: IncomingRevisionDocument[] }>;
  aggregateBatchBounded: boolean;
};

export const planRevisionWrites = (
  incomingDocuments: readonly IncomingRevisionDocument[],
): RevisionWritePlan => {
  const summary = summarizeIncomingRevisions(incomingDocuments);
  const aggregateBatchBounded = summary.uniqueDocumentCount > 1 &&
    summary.estimatedMetadataComplexity >= BOUNDED_REVISION_MIN_BATCH_METADATA_COMPLEXITY;
  const boundedIds = new Set<string>();
  const allBounded = summary.documentComplexities.flatMap((documentSummary) => {
    if (!aggregateBatchBounded && !shouldBoundRevisionWrites(documentSummary)) return [];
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
    aggregateBatchBounded,
  };
};

type BulkDocsDatabase = {
  bulkDocs: (...args: unknown[]) => Promise<unknown[]>;
  info?: (...args: unknown[]) => Promise<unknown>;
};

export type BoundedWriteScheduling = "none" | "event-loop" | "paced";

export const BOUNDED_WRITE_PACED_DELAY_MS = 16;

export type RevisionWriteTransaction = {
  documentCount: number;
  durationMs: number;
  bounded: boolean;
  outcome: "committed" | "failed";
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

export type RevisionWriteOptions = {
  onBatchStart?: (summary: RevisionBatchComplexity, bounded: boolean) => unknown;
  onTransaction?: (token: unknown, transaction: RevisionWriteTransaction) => void;
  onBatchFinish?: (
    token: unknown,
    summary: RevisionBatchComplexity,
    metrics: RevisionWriteMetrics,
    outcome: RevisionWriteOutcome,
  ) => void;
  isCancelled?: () => boolean;
  writeLimit?: number;
  getBoundedWriteScheduling?: (summary: RevisionBatchComplexity) => BoundedWriteScheduling;
};

type WriterLease = {
  options: RevisionWriteOptions;
  cancelled: boolean;
  released: boolean;
};

type WriterInstallation = {
  originalBulkDocs: BulkDocsDatabase["bulkDocs"];
  wrappedBulkDocs: BulkDocsDatabase["bulkDocs"];
  writeLimit: number;
  leases: Set<WriterLease>;
  writeQueue: Promise<void>;
  pendingWrites: number;
  databaseReady: Promise<void> | null;
};

const activeWriters = new WeakMap<BulkDocsDatabase, WriterInstallation>();

const normalizeWriteLimit = (value: number | undefined) =>
  Number.isSafeInteger(value) && (value ?? 0) > 0
    ? value!
    : BOUNDED_REVISION_WRITE_LIMIT;

export const installBoundedRevisionWrites = (
  database: BulkDocsDatabase,
  options: RevisionWriteOptions = {},
) => {
  const existing = activeWriters.get(database);
  if (existing && database.bulkDocs === existing.wrappedBulkDocs) {
    if (options.writeLimit !== undefined && normalizeWriteLimit(options.writeLimit) !== existing.writeLimit) {
      throw new Error("Incoming revision write limit cannot change while a database writer is installed.");
    }
    const lease = { options, cancelled: false, released: false };
    existing.leases.add(lease);
    return createLeaseHandle(database, existing, lease);
  }

  const originalBulkDocs = database.bulkDocs;
  const installation: WriterInstallation = {
    originalBulkDocs,
    wrappedBulkDocs: originalBulkDocs,
    writeLimit: normalizeWriteLimit(options.writeLimit),
    leases: new Set(),
    writeQueue: Promise.resolve(),
    pendingWrites: 0,
    databaseReady: null,
  };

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
  const maybeRestore = () => {
    if (installation.leases.size > 0 || installation.pendingWrites > 0) return;
    if (database.bulkDocs === installation.wrappedBulkDocs) {
      database.bulkDocs = installation.originalBulkDocs;
    }
    activeWriters.delete(database);
  };
  const ensureDatabaseReady = () => {
    if (typeof database.info !== "function") return Promise.resolve();
    if (!installation.databaseReady) {
      const readiness = Promise.resolve()
        .then(() => database.info!())
        .then(() => undefined);
      installation.databaseReady = readiness;
      void readiness.catch(() => {
        if (installation.databaseReady === readiness) installation.databaseReady = null;
      });
    }
    return installation.databaseReady;
  };

  const processIncomingWrite = async (
    args: unknown[],
    payload: unknown,
    bulkRequest: { docs?: unknown; new_edits?: unknown } | null,
    incomingDocuments: unknown[],
    leases: WriterLease[],
  ) => {
    const documents = incomingDocuments as IncomingRevisionDocument[];
    const startedAt = performance.now();
    const plan = planRevisionWrites(documents);
    const hasBoundedWork = plan.aggregateBatchBounded || plan.boundedDocuments.length > 0;
    const deniedRows: unknown[] = [];
    const failedDocumentIds = new Set<string>();
    const plannedWriteTransactionCount = plan.aggregateBatchBounded
      ? Math.ceil(documents.length / installation.writeLimit)
      : (plan.ordinaryDocuments.length > 0 ? 1 : 0) + Math.ceil(
        plan.boundedDocuments.reduce((total, group) => total + group.documents.length, 0) /
          installation.writeLimit,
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
    const tokens = new Map<WriterLease, unknown>();
    const startedLeases = new Set<WriterLease>();
    const isCancelled = () => leases.length > 0 && leases.every((lease) => {
      if (lease.cancelled) return true;
      try {
        return lease.options.isCancelled?.() === true;
      } catch {
        return false;
      }
    });
    for (const lease of leases) {
      if (lease.released) continue;
      startedLeases.add(lease);
      try {
        tokens.set(lease, lease.options.onBatchStart?.(plan.summary, hasBoundedWork));
      } catch {
        tokens.set(lease, undefined);
      }
    }
    const recordTransaction = (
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
      for (const lease of leases) {
        if (lease.released) continue;
        const token = tokens.get(lease);
        notify(() => lease.options.onTransaction?.(token, {
          documentCount: writeDocuments.length,
          durationMs,
          bounded,
          outcome,
        }));
      }
    };
    let finished = false;
    const finish = (outcome: RevisionWriteOutcome) => {
      if (finished) return;
      finished = true;
      metrics.processingDurationMs = Math.max(0, performance.now() - startedAt);
      for (const lease of startedLeases) {
        notify(() => lease.options.onBatchFinish?.(tokens.get(lease), plan.summary, metrics, outcome));
      }
    };
    const yieldBetweenBoundedWrites = async () => {
      if (isCancelled()) throw cancelledError();
      let scheduling: BoundedWriteScheduling = "none";
      for (const lease of startedLeases) {
        try {
          const candidate = lease.options.getBoundedWriteScheduling?.(plan.summary);
          if (candidate === "paced" || (candidate === "event-loop" && scheduling === "none")) {
            scheduling = candidate;
          }
        } catch {
          // Scheduling is best-effort and must not affect replication correctness.
        }
      }
      const delayMs = scheduling === "paced" ? BOUNDED_WRITE_PACED_DELAY_MS
        : scheduling === "event-loop" ? 0
          : null;
      if (delayMs !== null) await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
      if (isCancelled()) throw cancelledError();
    };
    const write = async (writeDocuments: IncomingRevisionDocument[], bounded: boolean) => {
      if (writeDocuments.length === 0) return [] as unknown[];
      if (isCancelled()) throw cancelledError();
      const transactionStartedAt = performance.now();
      const request = Array.isArray(payload)
        ? writeDocuments
        : { ...bulkRequest, docs: writeDocuments };
      let rows: unknown[];
      try {
        rows = await installation.originalBulkDocs.apply(database, [request, ...args.slice(1)]);
      } catch (error) {
        recordTransaction(transactionStartedAt, writeDocuments, bounded, "failed");
        throw error;
      }
      const errors = (Array.isArray(rows) ? rows : []).filter((row) => Boolean(
        row && typeof row === "object" && "error" in row && (row as { error?: unknown }).error,
      ));
      recordTransaction(transactionStartedAt, writeDocuments, bounded, errors.length > 0 ? "failed" : "committed", errors);
      const retryableFailure = errors.find((row) => !isPermissionDeniedRow(row));
      if (retryableFailure) throw retryableFailure;
      deniedRows.push(...errors);
      if (isCancelled()) throw cancelledError();
      return rows;
    };

    try {
      if (!hasBoundedWork) {
        if (isCancelled()) throw cancelledError();
        const transactionStartedAt = performance.now();
        let rows: unknown[];
        try {
          rows = await installation.originalBulkDocs.apply(database, args);
        } catch (error) {
          recordTransaction(transactionStartedAt, documents, false, "failed");
          throw error;
        }
        const errors = (Array.isArray(rows) ? rows : []).filter((row) => Boolean(
          row && typeof row === "object" && "error" in row && (row as { error?: unknown }).error,
        ));
        recordTransaction(transactionStartedAt, documents, false, errors.length > 0 ? "failed" : "committed", errors);
        if (isCancelled()) throw cancelledError();
        finish("complete");
        return rows;
      }

      if (plan.aggregateBatchBounded) {
        for (let index = 0; index < documents.length; index += installation.writeLimit) {
          await write(documents.slice(index, index + installation.writeLimit), true);
          if (index + installation.writeLimit < documents.length) await yieldBetweenBoundedWrites();
        }
      } else {
        await write(plan.ordinaryDocuments, false);
        const boundedDocuments = plan.boundedDocuments.flatMap((group) => group.documents);
        for (let index = 0; index < boundedDocuments.length; index += installation.writeLimit) {
          await write(boundedDocuments.slice(index, index + installation.writeLimit), true);
          if (index + installation.writeLimit < boundedDocuments.length) await yieldBetweenBoundedWrites();
        }
      }
      finish("complete");
      // PouchDB filters successful `new_edits: false` results and handles permission denials.
      return deniedRows;
    } catch (error) {
      finish(isCancelled() || (error instanceof Error && error.name === "AbortError") ? "cancelled" : "failure");
      throw error;
    }
  };

  const wrappedBulkDocs = (...args: unknown[]) => {
    const callerCallback = typeof args[args.length - 1] === "function"
      ? args[args.length - 1] as (error: unknown, result?: unknown[]) => void
      : null;
    const writeArgs = callerCallback ? args.slice(0, -1) : args;
    const payload = writeArgs[0];
    const bulkOptions = writeArgs[1] as { new_edits?: unknown } | undefined;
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
      return installation.originalBulkDocs.apply(database, args);
    }

    const leases = [...installation.leases];
    installation.pendingWrites += 1;
    const queuedWrite = installation.writeQueue.then(async () => {
      await ensureDatabaseReady();
      return processIncomingWrite(writeArgs, payload, bulkRequest, incomingDocuments, leases);
    });
    installation.writeQueue = queuedWrite.then(() => undefined, () => undefined);
    const result = queuedWrite.finally(() => {
      installation.pendingWrites -= 1;
      maybeRestore();
    });
    if (callerCallback) {
      void result.then(
        (rows) => callerCallback(null, rows),
        (error) => callerCallback(error),
      );
    }
    return result;
  };

  installation.wrappedBulkDocs = wrappedBulkDocs;
  database.bulkDocs = wrappedBulkDocs;
  activeWriters.set(database, installation);
  const lease = { options, cancelled: false, released: false };
  installation.leases.add(lease);
  return createLeaseHandle(database, installation, lease);
};

const createLeaseHandle = (
  database: BulkDocsDatabase,
  installation: WriterInstallation,
  lease: WriterLease,
) => {
  let restored = false;
  return {
    cancel: () => { lease.cancelled = true; },
    restore: () => {
      if (restored) return;
      restored = true;
      lease.released = true;
      installation.leases.delete(lease);
      if (installation.leases.size > 0 || installation.pendingWrites > 0) return;
      if (database.bulkDocs === installation.wrappedBulkDocs) {
        database.bulkDocs = installation.originalBulkDocs;
      }
      activeWriters.delete(database);
    },
  };
};
