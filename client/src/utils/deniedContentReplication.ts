export const DENIED_CONTENT_REPLICATION_DOC_ID = "_local/worshipsync-denied-content";

const MAX_QUEUE_WRITE_ATTEMPTS = 5;
const MAX_TRACKED_REVISIONS = 2048;

type LocalOnlyDatabase = {
  get: (...args: any[]) => any;
  put: (...args: any[]) => any;
};

export type DeniedContentRevision = {
  documentId: string;
  revisionId: string;
};

export type DeniedContentRecoveryState = {
  revisions: DeniedContentRevision[];
  /** IDs from the previous queue format are never considered resolved by absence of an error. */
  legacyDocumentIds: string[];
  /** Requires an exceptional bounded local revision audit before sync can be called complete. */
  needsAudit: boolean;
  auditSince?: unknown;
  /** Changes whenever an unidentified denial invalidates an in-flight audit. */
  auditGeneration: number;
};

export type LocalDeniedContentLeaf = DeniedContentRevision;

export type DeniedContentReplicationEvent = {
  direction?: "push" | "pull";
  documentId?: string;
  revisionId?: string;
  status?: number;
  errorName?: string;
};

type DeniedContentQueueDocument = {
  _id: string;
  _rev?: string;
  revisions?: DeniedContentRevision[];
  documentIds?: string[];
  needsAudit?: boolean;
  auditSince?: unknown;
  auditGeneration?: number;
  updatedAt?: string;
};

const isNotFound = (error: any) =>
  error?.status === 404 || error?.status === "404" || error?.name === "not_found";

const isConflict = (error: any) =>
  error?.status === 409 || error?.status === "409" || error?.name === "conflict";

const cleanRevisions = (revisions: DeniedContentRevision[]) => {
  const unique = new Map<string, DeniedContentRevision>();
  for (const revision of revisions) {
    if (
      typeof revision?.documentId !== "string" || !revision.documentId ||
      typeof revision?.revisionId !== "string" || !revision.revisionId
    ) continue;
    unique.set(`${revision.documentId}\u0000${revision.revisionId}`, {
      documentId: revision.documentId,
      revisionId: revision.revisionId,
    });
  }
  return [...unique.values()];
};

const firstNonEmptyString = (...values: unknown[]) =>
  values.find((value): value is string => typeof value === "string" && value.length > 0);

/** Normalize PouchDB 9 one-way errors and sync's { direction, doc } wrapper. */
export const parseDeniedContentReplicationEvent = (
  value: unknown,
): DeniedContentReplicationEvent => {
  const event = value && typeof value === "object" ? value as Record<string, any> : {};
  const document = event.doc && typeof event.doc === "object"
    ? event.doc as Record<string, any>
    : {};
  const nestedDocument = document.doc && typeof document.doc === "object"
    ? document.doc as Record<string, any>
    : {};
  const direction = event.direction === "push" || event.direction === "pull"
    ? event.direction
    : undefined;
  const documentId = firstNonEmptyString(
    event.id,
    event._id,
    event.docId,
    document.id,
    document._id,
    document.docId,
    nestedDocument._id,
    nestedDocument.id,
  );
  const revisionId = firstNonEmptyString(
    event.rev,
    event._rev,
    document.rev,
    document._rev,
    nestedDocument._rev,
  );
  const statusValue = event.status ?? document.status ?? nestedDocument.status;
  const status = typeof statusValue === "number" ? statusValue : undefined;
  const errorName = firstNonEmptyString(
    event.name,
    event.error,
    document.name,
    document.error,
    nestedDocument.name,
    nestedDocument.error,
  )?.toLowerCase();
  return { direction, documentId, revisionId, status, errorName };
};

const readQueue = async (database: LocalOnlyDatabase) => {
  try {
    const document = await database.get(DENIED_CONTENT_REPLICATION_DOC_ID) as DeniedContentQueueDocument;
    const revisions = cleanRevisions(Array.isArray(document.revisions) ? document.revisions : []);
    const legacyDocumentIds = Array.isArray(document.documentIds)
      ? [...new Set(document.documentIds.filter((id): id is string => typeof id === "string" && id.length > 0))]
      : [];
    const auditGeneration = typeof document.auditGeneration === "number" &&
      Number.isSafeInteger(document.auditGeneration) && document.auditGeneration >= 0
      ? document.auditGeneration
      : 0;
    return {
      document,
      state: {
        revisions,
        legacyDocumentIds,
        needsAudit: document.needsAudit === true,
        auditGeneration,
        ...(document.auditSince === undefined ? {} : { auditSince: document.auditSince }),
      } as DeniedContentRecoveryState,
    };
  } catch (error) {
    if (isNotFound(error)) {
      return {
        document: null,
        state: { revisions: [], legacyDocumentIds: [], needsAudit: false, auditGeneration: 0 } as DeniedContentRecoveryState,
      };
    }
    throw error;
  }
};

const mutateQueue = async (
  database: LocalOnlyDatabase,
  update: (state: DeniedContentRecoveryState) => DeniedContentRecoveryState,
  { invalidateAuditOnOverflow = true }: { invalidateAuditOnOverflow?: boolean } = {},
) => {
  for (let attempt = 0; attempt < MAX_QUEUE_WRITE_ATTEMPTS; attempt += 1) {
    const { document, state } = await readQueue(database);
    const next = update(state);
    const revisions = cleanRevisions(next.revisions);
    const legacyDocumentIds = [...new Set(next.legacyDocumentIds)];
    const overflowed = revisions.length > MAX_TRACKED_REVISIONS;
    const needsAudit = next.needsAudit || overflowed;
    const boundedRevisions = revisions.slice(0, MAX_TRACKED_REVISIONS);
    const requestedAuditGeneration = Number.isSafeInteger(next.auditGeneration) && next.auditGeneration >= 0
      ? next.auditGeneration
      : state.auditGeneration;
    const invalidatesAudit = overflowed && invalidateAuditOnOverflow;
    const auditGeneration = invalidatesAudit && requestedAuditGeneration === state.auditGeneration
      ? state.auditGeneration + 1
      : requestedAuditGeneration;
    const auditSince = invalidatesAudit ? 0 : next.auditSince;
    const unchanged =
      needsAudit === state.needsAudit &&
      auditGeneration === state.auditGeneration &&
      JSON.stringify(auditSince) === JSON.stringify(state.auditSince) &&
      boundedRevisions.length === state.revisions.length &&
      boundedRevisions.every((entry, index) =>
        entry.documentId === state.revisions[index]?.documentId &&
        entry.revisionId === state.revisions[index]?.revisionId,
      ) &&
      legacyDocumentIds.length === state.legacyDocumentIds.length &&
      legacyDocumentIds.every((id, index) => id === state.legacyDocumentIds[index]);
    if (unchanged) return;

    try {
      const nextDocument: DeniedContentQueueDocument = {
        ...(document || {}),
        _id: DENIED_CONTENT_REPLICATION_DOC_ID,
        revisions: boundedRevisions,
        documentIds: legacyDocumentIds,
        needsAudit,
        auditGeneration,
        ...(auditSince === undefined ? {} : { auditSince }),
        updatedAt: new Date().toISOString(),
      };
      if (auditSince === undefined) delete nextDocument.auditSince;
      await database.put(nextDocument);
      return;
    } catch (error) {
      if (!isConflict(error) || attempt === MAX_QUEUE_WRITE_ATTEMPTS - 1) throw error;
    }
  }
};

/** Store only revision identities. A failed local write is propagated to the caller. */
export const recordDeniedContentRevisions = (
  database: LocalOnlyDatabase,
  revisions: DeniedContentRevision[],
) => mutateQueue(database, (state) => ({
  ...state,
  revisions: cleanRevisions([...state.revisions, ...revisions]),
}));

/** Keep a durable marker when a denial could not be mapped to a local revision. */
export const recordDeniedContentRecoveryNeeded = (database: LocalOnlyDatabase) =>
  mutateQueue(database, (state) => ({
    ...state,
    needsAudit: true,
    auditGeneration: state.auditGeneration + 1,
    // A new unidentified event may refer to any local change, so an older cursor
    // cannot safely bound the audit that will account for it.
    auditSince: 0,
  }));

export const getDeniedContentRecoveryState = async (
  database: LocalOnlyDatabase,
): Promise<DeniedContentRecoveryState> => {
  const { document, state } = await readQueue(database);
  if (state.needsAudit && !Number.isSafeInteger(document?.auditGeneration)) {
    // Older queue records cannot prove which audit owns their cursor. Restart at
    // sequence zero and persist an owner before any page can complete the audit.
    await mutateQueue(database, (current) => current.needsAudit && current.auditGeneration === 0
      ? { ...current, auditGeneration: 1, auditSince: 0 }
      : current);
    return (await readQueue(database)).state;
  }
  return state;
};

/** Carry local-only recovery metadata into a verified replacement database. */
export const copyDeniedContentRecoveryState = async (
  source: LocalOnlyDatabase,
  target: LocalOnlyDatabase,
) => {
  const sourceState = await getDeniedContentRecoveryState(source);
  if (
    !sourceState.revisions.length &&
    !sourceState.legacyDocumentIds.length &&
    !sourceState.needsAudit
  ) return;

  await mutateQueue(target, (targetState) => {
    const needsAudit = targetState.needsAudit || sourceState.needsAudit;
    return {
      ...targetState,
      revisions: cleanRevisions([...targetState.revisions, ...sourceState.revisions]),
      legacyDocumentIds: [...new Set([
        ...targetState.legacyDocumentIds,
        ...sourceState.legacyDocumentIds,
      ])],
      needsAudit,
      // Sequence values belong to one database generation; audit the new one from its start.
      ...(needsAudit ? { auditSince: 0, auditGeneration: targetState.auditGeneration + 1 } : {}),
    };
  });
};

/** Clear only revision identities that have positive remote-presence evidence. */
export const clearDeniedContentRevisions = (
  database: LocalOnlyDatabase,
  confirmedRevisions: DeniedContentRevision[],
) => {
  const confirmed = new Set(
    cleanRevisions(confirmedRevisions).map(({ documentId, revisionId }) => `${documentId}\u0000${revisionId}`),
  );
  if (!confirmed.size) return Promise.resolve();
  return mutateQueue(database, (state) => ({
    ...state,
    revisions: state.revisions.filter(
      ({ documentId, revisionId }) => !confirmed.has(`${documentId}\u0000${revisionId}`),
    ),
  }));
};

/** Clear legacy IDs only after a caller has positively reconciled every local leaf for each ID. */
export const clearReconciledLegacyDeniedContentIds = (
  database: LocalOnlyDatabase,
  reconciledDocumentIds: string[],
) => {
  const reconciled = new Set(reconciledDocumentIds.filter((id) => typeof id === "string" && id.length > 0));
  if (!reconciled.size) return Promise.resolve();
  return mutateQueue(database, (state) => ({
    ...state,
    legacyDocumentIds: state.legacyDocumentIds.filter((id) => !reconciled.has(id)),
  }));
};

/** Replace only legacy IDs for which current local leaf revisions were read successfully. */
export const migrateLegacyDeniedContentRevisions = (
  database: LocalOnlyDatabase,
  migrated: Array<{ documentId: string; revisionIds: string[] }>,
) => {
  const revisions = cleanRevisions(migrated.flatMap(({ documentId, revisionIds }) =>
    revisionIds.map((revisionId) => ({ documentId, revisionId })),
  ));
  const migratedIds = new Set(migrated.filter(({ revisionIds }) => revisionIds.length > 0).map(({ documentId }) => documentId));
  return mutateQueue(database, (state) => ({
    ...state,
    revisions: cleanRevisions([...state.revisions, ...revisions]),
    legacyDocumentIds: state.legacyDocumentIds.filter((id) => !migratedIds.has(id)),
  }));
};

/** Read revision identities only; document bodies and attachments are not retained. */
export const getLocalDeniedContentLeafRevisions = async (
  database: LocalOnlyDatabase,
  documentId: string,
): Promise<LocalDeniedContentLeaf[]> => {
  try {
    const openRevisions = await database.get(documentId, {
      open_revs: "all",
      revs: true,
      attachments: false,
    });
    const rows: unknown[] = Array.isArray(openRevisions) ? openRevisions : [openRevisions];
    return cleanRevisions(rows.flatMap((row: any) => {
      const document = row?.ok ?? row;
      return typeof document?._rev === "string"
        ? [{ documentId, revisionId: document._rev }]
        : [];
    }));
  } catch (error) {
    if (isNotFound(error)) return [];
    throw error;
  }
};

export type LocalDeniedContentChangesPage = {
  results?: Array<{ id?: unknown; changes?: Array<{ rev?: unknown }> }>;
  last_seq?: unknown;
};

/** A page-bounded, body-free scan used only when a denial had no usable identity. */
export const getLocalDeniedContentChangesPage = (
  database: LocalOnlyDatabase & { changes: (options: Record<string, unknown>) => any },
  since: unknown,
  limit = 10,
): Promise<LocalDeniedContentChangesPage> & { cancel?: () => void } => database.changes({
  since,
  limit,
  style: "all_docs",
  include_docs: false,
});

const isDeniedBulkDocsResult = (value: unknown) => {
  const parsed = parseDeniedContentReplicationEvent(value);
  return parsed.status === 401 || parsed.status === 403 ||
    parsed.errorName === "unauthorized" || parsed.errorName === "forbidden";
};

/** Persist per-document bulk write denials before PouchDB can write its batch checkpoint. */
export const recordDeniedContentBulkDocsResults = async (
  database: LocalOnlyDatabase,
  results: unknown,
) => {
  if (!Array.isArray(results)) return;
  const denied = results.filter(isDeniedBulkDocsResult);
  if (!denied.length) return;

  const revisions: DeniedContentRevision[] = [];
  let needsAudit = false;
  for (const result of denied) {
    const parsed = parseDeniedContentReplicationEvent(result);
    if (!parsed.documentId) {
      needsAudit = true;
      continue;
    }
    if (parsed.revisionId) revisions.push({ documentId: parsed.documentId, revisionId: parsed.revisionId });
    const leaves = await getLocalDeniedContentLeafRevisions(database, parsed.documentId);
    if (leaves.length) revisions.push(...leaves);
    else if (!parsed.revisionId) needsAudit = true;
  }

  await mutateQueue(database, (state) => ({
    ...state,
    revisions: cleanRevisions([...state.revisions, ...revisions]),
    ...(needsAudit
      ? { needsAudit: true, auditSince: 0, auditGeneration: state.auditGeneration + 1 }
      : {}),
  }));
};

/** PouchDB awaits target.bulkDocs before it advances the batch checkpoint. */
export const createDeniedContentRecoveryTarget = <T extends object>(
  target: T & { bulkDocs: (...args: any[]) => Promise<unknown> },
  localDatabase: LocalOnlyDatabase,
): T => {
  const bulkDocs = target.bulkDocs;
  return new Proxy(target, {
    get(current, property, receiver) {
      if (property !== "bulkDocs") return Reflect.get(current, property, receiver);
      return async (...args: any[]) => {
        const result = await bulkDocs.apply(current, args);
        await recordDeniedContentBulkDocsResults(localDatabase, result);
        return result;
      };
    },
  }) as T;
};

/** Commit one audit page atomically with queue changes and its resumable cursor. */
export const recordDeniedContentAuditPage = (
  database: LocalOnlyDatabase,
  {
    scannedRevisions,
    missingRevisions,
    nextSince,
    complete,
    auditGeneration,
  }: {
    scannedRevisions: DeniedContentRevision[];
    missingRevisions: DeniedContentRevision[];
    nextSince: unknown;
    complete: boolean;
    auditGeneration: number;
  },
) => {
  const missing = new Set(cleanRevisions(missingRevisions).map(({ documentId, revisionId }) =>
    `${documentId}\u0000${revisionId}`,
  ));
  const scanned = cleanRevisions(scannedRevisions);
  const confirmed = new Set(scanned
    .filter(({ documentId, revisionId }) => !missing.has(`${documentId}\u0000${revisionId}`))
    .map(({ documentId, revisionId }) => `${documentId}\u0000${revisionId}`));
  let committed = false;
  return mutateQueue(database, (state) => {
    if (!state.needsAudit || state.auditGeneration !== auditGeneration) {
      committed = false;
      return state;
    }
    committed = true;
    const revisions = cleanRevisions([
      ...state.revisions.filter(({ documentId, revisionId }) => !confirmed.has(`${documentId}\u0000${revisionId}`)),
      ...missingRevisions,
    ]);
    const overflow = revisions.length > MAX_TRACKED_REVISIONS;
    const scannedIds = new Set(scanned.map(({ documentId }) => documentId));
    return {
      revisions,
      legacyDocumentIds: state.legacyDocumentIds.filter((id) => !scannedIds.has(id)),
      needsAudit: !complete || overflow,
      auditGeneration,
      ...(!complete || overflow ? { auditSince: overflow ? (state.auditSince ?? 0) : nextSince } : {}),
    };
    // The audit owns this overflow; preserve its cursor so the bounded targeted retry can drain before a later audit resumes this page.
  }, { invalidateAuditOnOverflow: false }).then(() => committed);
};
