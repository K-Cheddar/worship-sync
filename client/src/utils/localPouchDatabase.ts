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
};

type LocalPouchDatabase = PouchDB.Database & { adapter?: string };

const nativeDatabasePromises = new Map<string, Promise<LocalPouchDatabase>>();
const nativeSqlHandles = new Map<string, NativeSqlHandle>();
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

const getNativeSqlHandle = (name: string): NativeSqlHandle => {
  const existing = nativeSqlHandles.get(name);
  if (existing) return existing;
  const database = window.sqlitePlugin!.openDatabase({
    name,
    iosDatabaseLocation: "Library",
  }) as NativeSqlHandle;
  // PouchDB and the verification handle can share the native SQLite file.
  // Keep this second handle for reuse; closing it can close a shared connection.
  nativeSqlHandles.set(name, database);
  return database;
};

export const inspectNativeSqliteFile = async (name: string) => {
  if (!hasNativeSqlitePlugin()) {
    throw new Error("Native SQLite is not available for database verification.");
  }
  const database = getNativeSqlHandle(name);
  const tableRows = await queryNativeSql(
    database,
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
  );
  const tables = tableRows.map((row) => String(row.name));
  const requiredTables = ["document-store", "by-sequence", "metadata-store"];
  if (!requiredTables.every((table) => tables.includes(table))) {
    throw new Error(
      `The native SQLite file ${name} does not contain the expected PouchDB tables.`,
    );
  }
  const [pageCountRow] = await queryNativeSql(database, "PRAGMA page_count");
  const [pageSizeRow] = await queryNativeSql(database, "PRAGMA page_size");
  const pageCount = Number(pageCountRow?.page_count ?? 0);
  const pageSize = Number(pageSizeRow?.page_size ?? 0);
  if (!pageCount || !pageSize) {
    throw new Error("Native SQLite did not report a measurable database size.");
  }
  return { sqliteTables: tables, storageBytes: pageCount * pageSize };
};

/**
 * Create a local database. Remote PouchDB HTTP connections must continue to be
 * created directly with `new PouchDB(remoteUrl, options)`.
 */
export const createLocalPouchDatabase = async (
  name: string,
): Promise<PouchDB.Database> => {
  if (!isCapacitorNative()) return new PouchDB(name, getLocalPouchOptions(false));

  const existing = nativeDatabasePromises.get(name);
  if (existing) return existing;

  const promise = (async () => {
    await registerNativeSqliteAdapter();
    const database = new PouchDB(name, getLocalPouchOptions(true)) as LocalPouchDatabase;
    try {
      await database.info();
      if (database.adapter !== NATIVE_POUCH_ADAPTER) {
        throw new Error(
          `PouchDB selected ${database.adapter || "an unknown adapter"}; native SQLite is required.`,
        );
      }
      await inspectNativeSqliteFile(name);
      return database;
    } catch (error) {
      await database.close().catch(() => undefined);
      throw error;
    }
  })();

  nativeDatabasePromises.set(name, promise);
  void promise.catch(() => {
    if (nativeDatabasePromises.get(name) === promise) {
      nativeDatabasePromises.delete(name);
    }
  });
  return promise;
};

/** Destroy a local guest database and release its registry entry. */
export const destroyLocalPouchDatabase = async (name: string): Promise<void> => {
  if (!isCapacitorNative()) {
    await new PouchDB(name).destroy();
    return;
  }
  let database: LocalPouchDatabase;
  const existing = nativeDatabasePromises.get(name);
  if (existing) {
    database = await existing;
  } else {
    database = (await createLocalPouchDatabase(name)) as LocalPouchDatabase;
  }
  await database.destroy();
  if (nativeDatabasePromises.get(name)) nativeDatabasePromises.delete(name);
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
    [...nativeDatabasePromises.entries()].map(async ([name, promise]) => {
      const database = (await promise) as LocalPouchDatabase;
      if (database.adapter !== NATIVE_POUCH_ADAPTER) {
        throw new Error(`Native SQLite verification failed for ${name}.`);
      }
      const [info, sqlite] = await Promise.all([
        database.info(),
        inspectNativeSqliteFile(name),
      ]);
      return {
        name,
        adapter: database.adapter,
        verifiedBackend: "SQLite" as const,
        docCount: info.doc_count,
        updateSeq: info.update_seq,
        ...sqlite,
      };
    }),
  );
  return entries;
};
