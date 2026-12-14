import type { Arrangment, DBItem, ItemContentOwner, SongMetadata } from "../types";
import type { SongV2WriteResumeRecord } from "./songV2Writer";

const DATABASE_NAME = "worshipsync-song-library-edit-recovery";
const DATABASE_VERSION = 1;
const STORE_NAME = "drafts";
let databasePromise: Promise<IDBDatabase> | null = null;

export type SongLibraryEditRecovery = {
  id: string;
  owner: ItemContentOwner;
  itemId: string;
  baselineSong: DBItem;
  arrangements: Arrangment[];
  editingArrangementId: string | null;
  defaultArrangementId: string | null;
  songMetadata?: SongMetadata;
  pendingSongV2Write?: SongV2WriteResumeRecord;
  revision: number;
  updatedAt: string;
};

const sameOwner = (left: ItemContentOwner, right: ItemContentOwner) =>
  left.scopeId === right.scopeId &&
  left.databaseKey === right.databaseKey &&
  left.churchId === right.churchId &&
  left.accountId === right.accountId;

const sanitizeOwner = ({ scopeId, databaseKey, churchId, accountId }: ItemContentOwner) => ({
  scopeId,
  databaseKey,
  churchId,
  ...(accountId === undefined ? {} : { accountId }),
});

export const createSongLibraryEditRecoveryId = (
  owner: ItemContentOwner,
  itemId: string,
) => JSON.stringify([
  owner.scopeId,
  owner.databaseKey,
  owner.churchId,
  owner.accountId ?? null,
  itemId,
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
]);

const openDatabase = () => {
  if (typeof indexedDB === "undefined") {
    return Promise.reject<IDBDatabase>(new Error("Local edit recovery is unavailable."));
  }
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) {
          request.result.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
      };
      request.onerror = () => {
        databasePromise = null;
        reject(request.error ?? new Error("Could not open local edit recovery."));
      };
      request.onblocked = () => {
        databasePromise = null;
        reject(new Error("Local edit recovery is waiting for another WorshipSync window."));
      };
      request.onsuccess = () => {
        const database = request.result;
        database.onversionchange = () => {
          database.close();
          databasePromise = null;
        };
        resolve(database);
      };
    });
  }
  return databasePromise;
};

export const listSongLibraryEditRecoveries = async (
  owner: ItemContentOwner,
  itemId: string,
) => {
  const database = await openDatabase();
  return new Promise<SongLibraryEditRecovery[]>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const request = transaction.objectStore(STORE_NAME).getAll();
    request.onerror = () => reject(request.error ?? new Error("Could not read local edit recovery."));
    request.onsuccess = () => resolve(
      (request.result as SongLibraryEditRecovery[]).filter(
        (record) => record.itemId === itemId && sameOwner(record.owner, owner),
      ).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    );
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not read local edit recovery."));
  });
};

/** Lists only this owner's recoverable edits from the dedicated local recovery store. */
export const listSongLibraryEditRecoveriesForOwner = async (
  owner: ItemContentOwner,
) => {
  const database = await openDatabase();
  return new Promise<SongLibraryEditRecovery[]>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const request = transaction.objectStore(STORE_NAME).getAll();
    request.onerror = () => reject(request.error ?? new Error("Could not read local edit recovery."));
    request.onsuccess = () => resolve(
      (request.result as SongLibraryEditRecovery[])
        .filter((record) => sameOwner(record.owner, owner))
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    );
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not read local edit recovery."));
  });
};

/** Each editor gets its own record. A revision check prevents a resumed tab from replacing a newer copy. */
export const putSongLibraryEditRecovery = async (
  record: SongLibraryEditRecovery,
  expectedRevision: number,
) => {
  const database = await openDatabase();
  return new Promise<SongLibraryEditRecovery | null>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(record.id);
    let result: SongLibraryEditRecovery | null = null;
    let revisionConflict = false;
    request.onsuccess = () => {
      const existing = request.result as SongLibraryEditRecovery | undefined;
      if (
        (existing && (!sameOwner(existing.owner, record.owner) || existing.revision !== expectedRevision)) ||
        (!existing && expectedRevision !== 0)
      ) {
        revisionConflict = true;
        return;
      }
      result = {
        ...record,
        owner: sanitizeOwner(record.owner),
        revision: expectedRevision + 1,
        updatedAt: new Date().toISOString(),
      };
      store.put(result);
    };
    request.onerror = () => reject(request.error ?? new Error("Could not save local edit recovery."));
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => {
      if (revisionConflict) resolve(null);
      else reject(transaction.error ?? new Error("Could not save local edit recovery."));
    };
    transaction.onerror = () => {
      if (!revisionConflict) reject(transaction.error ?? new Error("Could not save local edit recovery."));
    };
  });
};

export const deleteSongLibraryEditRecovery = async (
  id: string,
  owner: ItemContentOwner,
  expectedRevision: number,
) => {
  const database = await openDatabase();
  return new Promise<boolean>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(id);
    let removed = false;
    request.onsuccess = () => {
      const existing = request.result as SongLibraryEditRecovery | undefined;
      if (existing && sameOwner(existing.owner, owner) && existing.revision === expectedRevision) {
        store.delete(id);
        removed = true;
      }
    };
    request.onerror = () => reject(request.error ?? new Error("Could not clear local edit recovery."));
    transaction.oncomplete = () => resolve(removed);
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not clear local edit recovery."));
    transaction.onabort = () => reject(transaction.error ?? new Error("Could not clear local edit recovery."));
  });
};

export const clearSongLibraryEditRecoveriesForTests = async () => {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).clear();
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not clear test recovery."));
    transaction.onabort = () => reject(transaction.error ?? new Error("Could not clear test recovery."));
  });
};
