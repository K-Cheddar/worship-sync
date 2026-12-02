import PouchDB from "pouchdb-browser";
import { isCapacitorNative } from "./environment";

export const NATIVE_POUCH_ADAPTER = "cordova-sqlite";
const NATIVE_DB_OPTIONS = { adapter: NATIVE_POUCH_ADAPTER, iosDatabaseLocation: "Library" };
const NATIVE_PLUGIN_TIMEOUT_MS = 20_000;

type NativeSqlRow = Record<string, unknown>;
type NativeSqlTransaction = {
  executeSql: (
    sql: string,
    values: unknown[],
    success: (_tx: unknown, result: { rows: { length: number; item: (i: number) => NativeSqlRow } }) => void,
    error: (_tx: unknown, error: Error) => boolean | void,
  ) => void;
};
type NativeSqlHandle = {
  transaction: (
    run: (transaction: NativeSqlTransaction) => void,
    error?: (error: Error) => void,
    success?: () => void,
  ) => void;
  close?: (success?: () => void, error?: (error: Error) => void) => void;
};

type LocalPouchDatabase = PouchDB.Database & { adapter?: string };
type NativeDatabaseEntry = {
  promise: Promise<LocalPouchDatabase>;
  references: number;
  database?: LocalPouchDatabase;
  closing: boolean;
  closePromise?: Promise<void>;
};

const nativeDatabasePromises = new Map<string, NativeDatabaseEntry>();
const nativeSqlInspectionChains = new Map<string, Promise<unknown>>();
let nativeAdapterRegistration: Promise<void> | null = null;
let nativePluginReady: Promise<void> | null = null;

export const getLocalPouchAdapter = (native: boolean): string =>
  native ? NATIVE_POUCH_ADAPTER : "idb";

export const getLocalPouchOptions = (native: boolean) =>
  native ? NATIVE_DB_OPTIONS : { adapter: "idb" as const };

const hasNativeSqlitePlugin = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.sqlitePlugin?.openDatabase === "function";

const waitForNativeSqlitePlugin = async (): Promise<void> => {
  if (!isCapacitorNative()) {
    throw new Error("Cordova SQLite was requested outside a Capacitor app.");
  }
  if (hasNativeSqlitePlugin()) return;
  if (!nativePluginReady) {
    nativePluginReady = new Promise<void>((resolve, reject) => {
      const startedAt = Date.now();
      const timer = window.setInterval(() => {
        if (hasNativeSqlitePlugin()) {
          window.clearInterval(timer);
          resolve();
        } else if (Date.now() - startedAt >= NATIVE_PLUGIN_TIMEOUT_MS) {
          window.clearInterval(timer);
          reject(
            new Error(
              "The native SQLite plugin did not become available. Native database initialization stopped without falling back to browser storage.",
            ),
          );
        }
      }, 50);
      document.addEventListener(
        "deviceready",
        () => {
          if (!hasNativeSqlitePlugin()) return;
          window.clearInterval(timer);
          resolve();
        },
        { once: true },
      );
    }).catch((error: unknown) => {
      nativePluginReady = null;
      throw error;
    });
  }
  await nativePluginReady;
};

const registerNativeSqliteAdapter = async (): Promise<void> => {
  if (!nativeAdapterRegistration) {
    nativeAdapterRegistration = (async () => {
      await waitForNativeSqlitePlugin();
      const adapterModule = await import("pouchdb-adapter-cordova-sqlite");
      PouchDB.plugin(adapterModule.default);
    })().catch((error: unknown) => {
      nativeAdapterRegistration = null;
      throw error;
    });
  }
  await nativeAdapterRegistration;
};

const queryNativeSql = (
  database: NativeSqlHandle,
  statement: string,
): Promise<NativeSqlRow[]> =>
  new Promise((resolve, reject) => {
    let rows: NativeSqlRow[] = [];
    database.transaction(
      (transaction) => {
        transaction.executeSql(
          statement,
          [],
          (_tx, result) => {
            rows = [];
            for (let index = 0; index < result.rows.length; index += 1) {
              rows.push(result.rows.item(index));
            }
          },
          (_tx, error) => {
            reject(error);
            return true;
          },
        );
      },
      reject,
      () => resolve(rows),
    );
  });

const openNativeSqlHandle = (name: string): NativeSqlHandle =>
  window.sqlitePlugin!.openDatabase({
    name,
    iosDatabaseLocation: "Library",
  }) as NativeSqlHandle;

const closeNativeSqlHandle = (database: NativeSqlHandle): Promise<void> =>
  new Promise((resolve) => {
    if (typeof database.close !== "function") {
      resolve();
      return;
    }
    database.close(resolve, () => resolve());
  });

export const inspectNativeSqliteFile = async (name: string) => {
  if (!hasNativeSqlitePlugin()) {
    throw new Error("Native SQLite is not available for database verification.");
  }
  const previous = nativeSqlInspectionChains.get(name) || Promise.resolve();
  const inspection = previous.catch(() => undefined).then(async () => {
    await waitForNativeSqlitePlugin();
    const database = openNativeSqlHandle(name);
    try {
      const tableRows = await queryNativeSql(
        database,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
      );
      const tables = tableRows.map((row) => String(row.name));
      const requiredTables = ["document-store", "by-sequence", "metadata-store"];
      if (!requiredTables.every((table) => tables.includes(table))) {
        throw new Error(`The native SQLite file ${name} does not contain the expected PouchDB tables.`);
      }
      const [pageCountRow] = await queryNativeSql(database, "PRAGMA page_count");
      const [pageSizeRow] = await queryNativeSql(database, "PRAGMA page_size");
      const pageCount = Number(pageCountRow?.page_count ?? 0);
      const pageSize = Number(pageSizeRow?.page_size ?? 0);
      if (!pageCount || !pageSize) throw new Error("Native SQLite did not report a measurable database size.");
      return { sqliteTables: tables, storageBytes: pageCount * pageSize };
    } finally {
      await closeNativeSqlHandle(database);
    }
  });
  nativeSqlInspectionChains.set(name, inspection);
  try {
    return await inspection;
  } finally {
    if (nativeSqlInspectionChains.get(name) === inspection) nativeSqlInspectionChains.delete(name);
  }
};

/**
 * Create a local database. Remote PouchDB HTTP connections must continue to be
 * created directly with `new PouchDB(remoteUrl, options)`.
 */
export const createLocalPouchDatabase = async (
  name: string,
  { signal }: { signal?: AbortSignal } = {},
): Promise<PouchDB.Database> => {
  if (signal?.aborted) throw createAbortError();
  if (!isCapacitorNative()) return new PouchDB(name, getLocalPouchOptions(false));

  const existing = nativeDatabasePromises.get(name);
  if (existing?.closing) {
    await existing.closePromise?.catch(() => undefined);
    return createLocalPouchDatabase(name, { signal });
  }
  if (existing && !existing.closing) {
    existing.references += 1;
    return waitForNativeDatabase(name, existing, signal);
  }

  const entry = {
    promise: Promise.resolve(undefined as unknown as LocalPouchDatabase),
    references: 1,
    database: undefined as LocalPouchDatabase | undefined,
    closing: false,
  } satisfies NativeDatabaseEntry;
  const promise = (async () => {
    await registerNativeSqliteAdapter();
    const database = new PouchDB(name, getLocalPouchOptions(true)) as LocalPouchDatabase;
    entry.database = database;
    try {
      await database.info();
      if (database.adapter !== NATIVE_POUCH_ADAPTER) {
        throw new Error(
          `PouchDB selected ${database.adapter || "an unknown adapter"}; native SQLite is required.`,
        );
      }
      await inspectNativeSqliteFile(name);
      if (entry.closing || nativeDatabasePromises.get(name) !== entry) {
        throw new Error("The local database session ended while SQLite was opening.");
      }
      return database;
    } catch (error) {
      await Promise.resolve(database.close()).catch(() => undefined);
      entry.database = undefined;
      throw error;
    }
  })();

  entry.promise = promise;
  nativeDatabasePromises.set(name, entry);
  void promise.catch(() => {
    entry.references = 0;
    if (nativeDatabasePromises.get(name) === entry) nativeDatabasePromises.delete(name);
  });
  return waitForNativeDatabase(name, entry, signal);
};

const waitForNativeDatabase = (
  name: string,
  entry: NativeDatabaseEntry,
  signal?: AbortSignal,
): Promise<PouchDB.Database> => {
  if (!signal) return entry.promise;
  if (signal.aborted) {
    void entry.promise.then((database) => releaseLocalPouchDatabase(name, database)).catch(() => undefined);
    return Promise.reject(createAbortError());
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    let released = false;
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const releaseOnce = (database: PouchDB.Database) => {
      if (released) return;
      released = true;
      void releaseLocalPouchDatabase(name, database);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      void entry.promise.then(releaseOnce).catch(() => undefined);
      reject(createAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    entry.promise.then(
      (database) => {
        cleanup();
        if (signal.aborted) {
          settled = true;
          releaseOnce(database);
          reject(createAbortError());
          return;
        }
        if (settled) {
          releaseOnce(database);
          return;
        }
        settled = true;
        resolve(database);
      },
      (error) => {
        cleanup();
        if (settled) return;
        settled = true;
        reject(error);
      },
    );
  });
};

const createAbortError = (): Error => {
  if (typeof DOMException !== "undefined") {
    return new DOMException("The database open was cancelled.", "AbortError");
  }
  const error = new Error("The database open was cancelled.");
  error.name = "AbortError";
  return error;
};

/** Release one local consumer; only the final owner closes the native handle. */
export const releaseLocalPouchDatabase = async (
  name: string,
  database: PouchDB.Database,
): Promise<void> => {
  if (!isCapacitorNative()) {
    await Promise.resolve(database.close()).catch(() => undefined);
    return;
  }
  const entry = nativeDatabasePromises.get(name);
  if (!entry || (entry.database && entry.database !== database)) return;
  if (entry.closing) {
    await entry.closePromise?.catch(() => undefined);
    return;
  }
  entry.references = Math.max(0, entry.references - 1);
  if (entry.references > 0) return;

  entry.closing = true;
  entry.closePromise = (async () => {
    await nativeSqlInspectionChains.get(name)?.catch(() => undefined);
    const opened = await entry.promise.catch(() => undefined);
    if (opened && opened === database) await Promise.resolve(opened.close()).catch(() => undefined);
    if (nativeDatabasePromises.get(name) === entry) nativeDatabasePromises.delete(name);
  })();
  await entry.closePromise;
};

/** Compatibility name for explicit close ownership at lifecycle boundaries. */
export const closeLocalPouchDatabase = releaseLocalPouchDatabase;

/** Destroy a database only after its active PouchDB consumers have released it. */
export const destroyLocalPouchDatabase = async (name: string): Promise<void> => {
  if (!isCapacitorNative()) {
    await new PouchDB(name).destroy();
    return;
  }
  const existing = nativeDatabasePromises.get(name);
  if (existing?.closing) await existing.closePromise?.catch(() => undefined);
  const active = nativeDatabasePromises.get(name);
  if (active?.references) {
    throw new Error(`Cannot destroy ${name} while it is still owned by an active consumer.`);
  }
  if (active) nativeDatabasePromises.delete(name);
  await nativeSqlInspectionChains.get(name)?.catch(() => undefined);
  await registerNativeSqliteAdapter();
  const database = new PouchDB(name, getLocalPouchOptions(true)) as LocalPouchDatabase;
  if (database.adapter !== NATIVE_POUCH_ADAPTER) {
    await database.close().catch(() => undefined);
    throw new Error("Native SQLite is required to destroy this local database.");
  }
  await database.destroy();
  nativeDatabasePromises.delete(name);
  await nativeSqlInspectionChains.get(name)?.catch(() => undefined);
};

export type LocalPouchDiagnostic = {
  name: string;
  adapter: string;
  verifiedBackend: "SQLite";
  docCount: number;
  updateSeq: unknown;
  storageBytes: number;
  sqliteTables: string[];
};

/** Optional developer diagnostics; never includes credentials or document bodies. */
export const getNativePouchDiagnostics = async (): Promise<LocalPouchDiagnostic[]> => {
  if (!isCapacitorNative()) return [];
  await registerNativeSqliteAdapter();
  const entries = await Promise.all(
    [...nativeDatabasePromises.entries()]
      .filter(([, entry]) => !entry.closing && entry.references > 0)
      .map(async ([name, entry]) => {
        entry.references += 1;
        let database: LocalPouchDatabase | undefined;
        try {
          database = await entry.promise;
          if (database.adapter !== NATIVE_POUCH_ADAPTER) throw new Error(`Native SQLite verification failed for ${name}.`);
          const [info, sqlite] = await Promise.all([database.info(), inspectNativeSqliteFile(name)]);
          return {
            name,
            adapter: database.adapter,
            verifiedBackend: "SQLite" as const,
            docCount: info.doc_count,
            updateSeq: info.update_seq,
            ...sqlite,
          };
        } finally {
          if (database) await releaseLocalPouchDatabase(name, database);
        }
      }),
  );
  return entries;
};
