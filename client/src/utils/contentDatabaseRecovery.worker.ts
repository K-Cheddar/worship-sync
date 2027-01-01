/// <reference lib="webworker" />

import {
  isPathologicalRevisionTree,
  MAX_INSPECTION_DOCUMENTS,
  MAX_INSPECTION_METADATA_BYTES,
  MAX_INSPECTION_NODE_ENTRIES,
  MAX_INSPECTION_LEAVES,
  MAX_SINGLE_METADATA_BYTES,
  summarizeRevisionTree,
  type ContentRecoveryMetrics,
  type LocalRevisionLeaf,
  type RevisionTreeMetrics,
} from "./contentRevisionTree";

type WorkerRequest = { indexedDbName: string };
type WorkerResult = {
  kind: "complete" | "missing" | "incomplete";
  reason?: string;
  metrics?: ContentRecoveryMetrics;
  leaves?: LocalRevisionLeaf[];
  complexDocuments?: RevisionTreeMetrics[];
  localDocumentIds?: string[];
};

const scope = globalThis as unknown as DedicatedWorkerGlobalScope;
const MAX_LOCAL_CONTROL_DOCUMENTS = 1_000;

const fail = (reason: string): WorkerResult => ({ kind: "incomplete", reason });

scope.onmessage = (event: MessageEvent<WorkerRequest>) => {
  void inspect(event.data).then(
    (result) => scope.postMessage(result),
    () => scope.postMessage(fail("indexeddb-inspection-failed")),
  );
};

const inspect = async ({ indexedDbName }: WorkerRequest): Promise<WorkerResult> => {
  const factory = indexedDB as IDBFactory & {
    databases?: () => Promise<Array<{ name?: string }> >;
  };
  if (typeof factory.databases !== "function") return fail("database-enumeration-unavailable");
  const databases = await factory.databases();
  if (!databases.some((entry) => entry.name === indexedDbName)) return { kind: "missing" };

  const openRequest = factory.open(indexedDbName);
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    openRequest.onupgradeneeded = (upgradeEvent) => {
      if (upgradeEvent.oldVersion === 0) openRequest.transaction?.abort();
    };
    openRequest.onsuccess = () => resolve(openRequest.result);
    openRequest.onerror = () => reject(openRequest.error ?? new Error("indexeddb-open-failed"));
    openRequest.onblocked = () => reject(new Error("indexeddb-open-blocked"));
  });

  try {
    if (!database.objectStoreNames.contains("document-store")) return fail("document-store-missing");
    if (!database.objectStoreNames.contains("local-store")) return fail("local-store-missing");
    const transaction = database.transaction("document-store", "readonly");
    const store = transaction.objectStore("document-store");
    if (store.keyPath !== "id") return fail("document-store-shape-unsupported");

    const metrics: ContentRecoveryMetrics = {
      documentCount: 0,
      metadataBytes: 0,
      maxMetadataBytesPerDocument: 0,
      nodeEntries: 0,
      maxNodeEntriesPerDocument: 0,
      uniqueRevisionCount: 0,
      duplicateNodeEntries: 0,
      maxDuplicateNodeEntriesPerDocument: 0,
      maxDuplicateRatioPerDocument: 0,
      leafEntries: 0,
      uniqueLeafCount: 0,
      duplicateLeafEntries: 0,
      complexDocumentCount: 0,
    };
    const leaves: LocalRevisionLeaf[] = [];
    const complexDocuments: RevisionTreeMetrics[] = [];
    const localDocumentIds: string[] = [];
    const outcome = await new Promise<WorkerResult>((resolve, reject) => {
      const request = store.openCursor();
      const failTransaction = (reason: string) => {
        resolve(fail(reason));
        try {
          transaction.abort();
        } catch {
          // The transaction may already be completing.
        }
      };
      request.onerror = () => reject(request.error ?? new Error("indexeddb-cursor-failed"));
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) {
          resolve({ kind: "complete", metrics, leaves, complexDocuments, localDocumentIds });
          return;
        }

        const row = cursor.value as { id?: unknown; data?: unknown };
        if (typeof row.id !== "string" || !row.id) {
          failTransaction("metadata-row-missing-id");
          return;
        }
        if (row.id.startsWith("_local/")) {
          localDocumentIds.push(row.id);
          if (localDocumentIds.length > MAX_LOCAL_CONTROL_DOCUMENTS) {
            failTransaction("local-control-document-bound-exceeded");
            return;
          }
          cursor.continue();
          return;
        }
        if (row.id.startsWith("_") && !row.id.startsWith("_design/")) {
          failTransaction("unsupported-special-document-id");
          return;
        }

        let metadataText: string;
        let metadata: { rev_tree?: unknown };
        try {
          if (typeof row.data === "string") {
            metadataText = row.data;
            if (new TextEncoder().encode(metadataText).byteLength > MAX_SINGLE_METADATA_BYTES) {
              failTransaction("single-document-metadata-bound-exceeded");
              return;
            }
            metadata = JSON.parse(row.data) as { rev_tree?: unknown };
          } else if (row.data && typeof row.data === "object") {
            metadataText = JSON.stringify(row.data);
            if (new TextEncoder().encode(metadataText).byteLength > MAX_SINGLE_METADATA_BYTES) {
              failTransaction("single-document-metadata-bound-exceeded");
              return;
            }
            metadata = row.data as { rev_tree?: unknown };
          } else {
            throw new Error("metadata-missing");
          }
          if (typeof metadataText !== "string") throw new Error("metadata-invalid");
          const metadataBytes = new TextEncoder().encode(metadataText).byteLength;
          if (!Array.isArray(metadata.rev_tree)) throw new Error("revision-tree-missing");
          const documentMetrics = summarizeRevisionTree(row.id, metadata.rev_tree, metadataBytes);
          metrics.documentCount += 1;
          metrics.metadataBytes += documentMetrics.metadataBytes;
          metrics.maxMetadataBytesPerDocument = Math.max(metrics.maxMetadataBytesPerDocument, documentMetrics.metadataBytes);
          metrics.nodeEntries += documentMetrics.nodeEntries;
          metrics.maxNodeEntriesPerDocument = Math.max(metrics.maxNodeEntriesPerDocument, documentMetrics.nodeEntries);
          metrics.uniqueRevisionCount += documentMetrics.uniqueRevisionCount;
          metrics.duplicateNodeEntries += documentMetrics.duplicateNodeEntries;
          metrics.maxDuplicateNodeEntriesPerDocument = Math.max(metrics.maxDuplicateNodeEntriesPerDocument, documentMetrics.duplicateNodeEntries);
          metrics.maxDuplicateRatioPerDocument = Math.max(
            metrics.maxDuplicateRatioPerDocument,
            documentMetrics.nodeEntries > 0 ? documentMetrics.duplicateNodeEntries / documentMetrics.nodeEntries : 0,
          );
          metrics.leafEntries += documentMetrics.leafEntries;
          metrics.uniqueLeafCount += documentMetrics.uniqueLeafCount;
          metrics.duplicateLeafEntries += documentMetrics.duplicateLeafEntries;
          if (isPathologicalRevisionTree(documentMetrics)) {
            metrics.complexDocumentCount += 1;
            complexDocuments.push(documentMetrics);
          }
          for (const leaf of documentMetrics.leaves) {
            leaves.push({ documentId: row.id, ...leaf });
          }
          if (
            metrics.documentCount > MAX_INSPECTION_DOCUMENTS ||
            metrics.nodeEntries > MAX_INSPECTION_NODE_ENTRIES ||
            leaves.length > MAX_INSPECTION_LEAVES ||
            metrics.metadataBytes > MAX_INSPECTION_METADATA_BYTES
          ) throw new Error("inspection-bound-exceeded");
        } catch (error) {
          failTransaction(error instanceof Error && error.message.includes("bound-exceeded")
            ? "inspection-bound-exceeded"
            : "metadata-row-incomplete");
          return;
        }

        cursor.continue();
      };
      transaction.onabort = () => reject(transaction.error ?? new Error("indexeddb-transaction-aborted"));
      transaction.onerror = () => reject(transaction.error ?? new Error("indexeddb-transaction-failed"));
      transaction.oncomplete = () => undefined;
    });
    if (outcome.kind !== "complete") return outcome;

    const localTransaction = database.transaction("local-store", "readonly");
    const localStore = localTransaction.objectStore("local-store");
    if (localStore.keyPath !== "_id") return fail("local-store-shape-unsupported");
    const localOutcome = await new Promise<WorkerResult>((resolve, reject) => {
      const request = localStore.openCursor();
      const failLocalStore = (reason: string) => {
        resolve(fail(reason));
        try {
          localTransaction.abort();
        } catch {
          // The transaction may already be completing.
        }
      };
      request.onerror = () => reject(request.error ?? new Error("local-store-cursor-failed"));
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) {
          resolve({ kind: "complete" });
          return;
        }
        const row = cursor.value as { _id?: unknown };
        if (typeof row._id !== "string" || !row._id.startsWith("_local/")) {
          failLocalStore("local-store-row-unsupported");
          return;
        }
        localDocumentIds.push(row._id);
        if (localDocumentIds.length > MAX_LOCAL_CONTROL_DOCUMENTS) {
          failLocalStore("local-control-document-bound-exceeded");
          return;
        }
        cursor.continue();
      };
      localTransaction.onabort = () => reject(localTransaction.error ?? new Error("local-store-transaction-aborted"));
      localTransaction.onerror = () => reject(localTransaction.error ?? new Error("local-store-transaction-failed"));
    });
    if (localOutcome.kind !== "complete") return localOutcome;
    return { ...outcome, localDocumentIds: [...new Set(localDocumentIds)] };
  } finally {
    database.close();
  }
};
