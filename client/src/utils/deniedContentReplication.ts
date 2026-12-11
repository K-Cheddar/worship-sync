export const DENIED_CONTENT_REPLICATION_DOC_ID = "_local/worshipsync-denied-content";

type LocalOnlyDatabase = {
  get: (...args: any[]) => any;
  put: (...args: any[]) => any;
  remove: (...args: any[]) => any;
};

const queuedOperations = new WeakMap<object, Promise<unknown>>();

const serialize = <T>(database: LocalOnlyDatabase, operation: () => Promise<T>): Promise<T> => {
  const previous: Promise<unknown> = queuedOperations.get(database as object) || Promise.resolve();
  const next = previous.then(() => operation(), () => operation()) as Promise<T>;
  queuedOperations.set(database as object, next);
  return next;
};

const readQueue = async (database: LocalOnlyDatabase) => {
  try {
    const document = await database.get(DENIED_CONTENT_REPLICATION_DOC_ID);
    const candidateIds: unknown[] = Array.isArray(document.documentIds) ? document.documentIds : [];
    const ids: string[] = candidateIds.filter(
      (id: unknown): id is string => typeof id === "string" && id.length > 0,
    );
    return { document, ids: [...new Set(ids)] };
  } catch (error: any) {
    if (error?.status === 404 || error?.name === "not_found") return { document: null, ids: [] as string[] };
    throw error;
  }
};

/** Persist rejected local document IDs outside the remote replication stream. */
export const recordDeniedContentDocuments = (
  database: LocalOnlyDatabase,
  documentIds: string[],
) => serialize(database, async () => {
  const cleanIds = documentIds.filter((id) => typeof id === "string" && id.length > 0);
  if (!cleanIds.length) return;
  const { document, ids } = await readQueue(database);
  const mergedIds = [...new Set([...ids, ...cleanIds])];
  if (document && mergedIds.length === ids.length) return;
  await database.put({
    ...(document || {}),
    _id: DENIED_CONTENT_REPLICATION_DOC_ID,
    documentIds: mergedIds,
    updatedAt: new Date().toISOString(),
  });
});

export const getDeniedContentDocumentIds = (database: LocalOnlyDatabase): Promise<string[]> =>
  serialize<string[]>(database, async () => (await readQueue(database)).ids);

/** Remove only IDs that a targeted retry wrote; denied IDs stay queued locally. */
export const clearDeniedContentDocuments = (
  database: LocalOnlyDatabase,
  syncedDocumentIds: string[],
) => serialize(database, async () => {
  const removeIds = new Set<string>(syncedDocumentIds);
  if (!removeIds.size) return;
  const { document, ids } = await readQueue(database);
  if (!document) return;
  const remaining = ids.filter((id) => !removeIds.has(id));
  if (remaining.length === ids.length) return;
  if (remaining.length) {
    await database.put({ ...document, documentIds: remaining, updatedAt: new Date().toISOString() });
  } else {
    await database.remove(document);
  }
});
