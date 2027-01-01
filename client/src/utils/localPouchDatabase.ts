import PouchDB from "pouchdb-browser";
import { isCapacitorNative } from "./environment";

export const NATIVE_POUCH_ADAPTER = "cordova-sqlite";
const NATIVE_DB_OPTIONS = { adapter: NATIVE_POUCH_ADAPTER, iosDatabaseLocation: "Library" };
const NATIVE_PLUGIN_TIMEOUT_MS = 20_000;

type NativeSqlTransaction = {
  executeSql: (
    sql: string,
    values: unknown[],
    success: (_tx: unknown, result: unknown) => void,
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
  generation: number;
  state: "opening" | "open" | "closing" | "destroying";
  promise?: Promise<LocalPouchDatabase>;
  references: number;
  database?: LocalPouchDatabase;
  sqliteHandle?: NativeSqlHandle;
  operationPromise?: Promise<void>;
};

const nativeDatabasePromises = new Map<string, NativeDatabaseEntry>();
let nativeDatabaseGeneration = 0;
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

export const isClosedNativeSqliteDatabaseError = (error: unknown): boolean => {
  if (!error || typeof error !== "object") return false;
  const details = error as { name?: unknown; message?: unknown; reason?: unknown };
  return [details.name, details.message, details.reason].some(
    (value) =>
      typeof value === "string" &&
      value.toLowerCase().includes("database not open"),
  );
};

const verifyNativeSqlHandleIsOpen = (database: NativeSqlHandle): Promise<void> =>
  new Promise((resolve, reject) => {
    database.transaction(
      (transaction) => {
        transaction.executeSql("SELECT 1", [], () => undefined, (_tx, error) => {
          reject(error);
          return true;
        });
      },
      reject,
      resolve,
    );
  });

const openOwnedNativeSqlHandle = async (name: string): Promise<NativeSqlHandle> => {
  await waitForNativeSqlitePlugin();
  const database = openNativeSqlHandle(name);
  try {
    await verifyNativeSqlHandleIsOpen(database);
    return database;
  } catch (error) {
    await closeNativeSqlHandle(database);
    throw error;
  }
};

const closeOwnedNativeSqlHandle = async (entry: NativeDatabaseEntry): Promise<void> => {
  const database = entry.sqliteHandle;
  entry.sqliteHandle = undefined;
  if (database) await closeNativeSqlHandle(database);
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

  while (true) {
    if (signal?.aborted) throw createAbortError();
    const existing = nativeDatabasePromises.get(name);
    if (existing?.state === "closing" || existing?.state === "destroying") {
      await existing.operationPromise?.catch(() => undefined);
      continue;
    }
    if (existing) {
      existing.references += 1;
      return waitForNativeDatabase(name, existing, signal);
    }

    // Publish ownership before adapter registration, SQLite open, or PouchDB
    // initialization can yield. Opens and destruction now see the same owner.
    const entry: NativeDatabaseEntry = {
      generation: ++nativeDatabaseGeneration,
      state: "opening",
      references: 1,
    };
    nativeDatabasePromises.set(name, entry);
    entry.promise = (async () => {
      let database: LocalPouchDatabase | undefined;
      try {
        await registerNativeSqliteAdapter();
        entry.sqliteHandle = await openOwnedNativeSqlHandle(name);
        database = new PouchDB(name, getLocalPouchOptions(true)) as LocalPouchDatabase;
        entry.database = database;
        await database.info();
        if (database.adapter !== NATIVE_POUCH_ADAPTER) {
          throw new Error(
            `PouchDB selected ${database.adapter || "an unknown adapter"}; native SQLite is required.`,
          );
        }
        if (
          entry.state !== "opening" ||
          nativeDatabasePromises.get(name) !== entry
        ) {
          throw new Error("The local database session ended while SQLite was opening.");
        }
        entry.state = "open";
        return database;
      } catch (error) {
        if (database) await Promise.resolve(database.close()).catch(() => undefined);
        entry.database = undefined;
        await closeOwnedNativeSqlHandle(entry);
        if (nativeDatabasePromises.get(name) === entry && entry.state === "opening") {
          nativeDatabasePromises.delete(name);
        }
        throw error;
      }
    })();
    void entry.promise.catch(() => undefined);
    return waitForNativeDatabase(name, entry, signal);
  }
};

const waitForNativeDatabase = (
  name: string,
  entry: NativeDatabaseEntry,
  signal?: AbortSignal,
): Promise<PouchDB.Database> => {
  const openPromise = entry.promise;
  if (!openPromise) return Promise.reject(new Error("The local database is not opening."));
  if (!signal) return openPromise;
  if (signal.aborted) {
    void openPromise.then((database) => releaseLocalPouchDatabase(name, database)).catch(() => undefined);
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
      void openPromise.then(releaseOnce).catch(() => undefined);
      reject(createAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    openPromise.then(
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
  // A stale release must never decrement ownership or close a newer generation.
  if (!entry || entry.database !== database) return;
  if (entry.state === "closing" || entry.state === "destroying") {
    await entry.operationPromise?.catch(() => undefined);
    return;
  }
  if (entry.state !== "open") return;
  entry.references = Math.max(0, entry.references - 1);
  if (entry.references > 0) return;

  entry.state = "closing";
  const operation = (async () => {
    if (entry.database === database) await Promise.resolve(database.close()).catch(() => undefined);
    await closeOwnedNativeSqlHandle(entry);
  })();
  entry.operationPromise = operation.finally(() => {
    if (nativeDatabasePromises.get(name) === entry) nativeDatabasePromises.delete(name);
  });
  await entry.operationPromise;
};

/** Compatibility name for explicit close ownership at lifecycle boundaries. */
export const closeLocalPouchDatabase = releaseLocalPouchDatabase;

/** Destroy a database only after its active PouchDB consumers have released it. */
export const destroyLocalPouchDatabase = async (name: string): Promise<void> => {
  if (!isCapacitorNative()) {
    await new PouchDB(name).destroy();
    return;
  }
  while (true) {
    const existing = nativeDatabasePromises.get(name);
    if (existing?.state === "destroying") {
      await existing.operationPromise;
      return;
    }
    if (existing?.state === "closing") {
      await existing.operationPromise?.catch(() => undefined);
      continue;
    }
    if (existing && existing.references > 0) {
      throw new Error(`Cannot destroy ${name} while it is still owned by an active consumer.`);
    }

    // Destructive ownership is visible before adapter registration or SQLite
    // work begins. New consumers wait for this exact generation to settle.
    const entry: NativeDatabaseEntry = existing ?? {
      generation: ++nativeDatabaseGeneration,
      state: "destroying",
      references: 0,
    };
    entry.state = "destroying";
    nativeDatabasePromises.set(name, entry);
    const operation = (async () => {
      const opened = await entry.promise?.catch(() => undefined);
      if (opened) await Promise.resolve(opened.close()).catch(() => undefined);
      entry.database = undefined;
      await closeOwnedNativeSqlHandle(entry);

      await registerNativeSqliteAdapter();
      const sqliteHandle = await openOwnedNativeSqlHandle(name);
      let database: LocalPouchDatabase | undefined;
      try {
        database = new PouchDB(name, getLocalPouchOptions(true)) as LocalPouchDatabase;
        if (database.adapter !== NATIVE_POUCH_ADAPTER) {
          throw new Error("Native SQLite is required to destroy this local database.");
        }
        await database.destroy();
      } finally {
        await Promise.resolve(database?.close()).catch(() => undefined);
        await closeNativeSqlHandle(sqliteHandle);
      }
    })();
    entry.operationPromise = operation.finally(() => {
      if (nativeDatabasePromises.get(name) === entry) nativeDatabasePromises.delete(name);
    });
    await entry.operationPromise;
    return;
  }
};

export type LocalPouchDiagnostic = {
  name: string;
  adapter: string;
  verifiedBackend: "SQLite";
  docCount: number;
  updateSeq: unknown;
};

/** Optional developer diagnostics; never includes credentials or document bodies. */
export const getNativePouchDiagnostics = async (): Promise<LocalPouchDiagnostic[]> => {
  if (!isCapacitorNative()) return [];
  await registerNativeSqliteAdapter();
  const entries = await Promise.all(
    [...nativeDatabasePromises.entries()]
      .filter(([, entry]) => entry.state !== "closing" && entry.state !== "destroying" && entry.references > 0)
      .map(async ([name, entry]) => {
        entry.references += 1;
        let database: LocalPouchDatabase | undefined;
        try {
          database = await entry.promise!;
          if (database.adapter !== NATIVE_POUCH_ADAPTER) throw new Error(`Native SQLite verification failed for ${name}.`);
          const info = await database.info();
          return {
            name,
            adapter: database.adapter,
            verifiedBackend: "SQLite" as const,
            docCount: info.doc_count,
            updateSeq: info.update_seq,
          };
        } finally {
          if (database) await releaseLocalPouchDatabase(name, database);
        }
      }),
  );
  return entries;
};
