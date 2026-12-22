import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import { isKnownLocalControlDocument } from "./contentDatabaseLocalDocs";
import {
  classifyContentRecoveryFailure,
  getUnsupportedAdapterRecovery,
  retryContentDatabaseRecoveryRecord,
  supportsContentDatabaseStructuralRecovery,
  writeRecoveryRecordIfCurrent,
} from "./contentDatabaseRecoveryState";

type RecoveryRecord = Parameters<typeof writeRecoveryRecordIfCurrent>[0];

const STATE_DATABASE = "worshipsync-content-recovery-state";
const TENANT = "church-recovery-test";
const BASE = "content-recovery-test";
const recordKey = JSON.stringify([window.location.origin, TENANT, BASE]);

const openStateDatabase = () => new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open(STATE_DATABASE, 1);
  request.onupgradeneeded = () => {
    if (!request.result.objectStoreNames.contains("states")) {
      request.result.createObjectStore("states", { keyPath: "key" });
    }
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

const storeRecord = async (record: RecoveryRecord) => {
  const database = await openStateDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction("states", "readwrite");
      transaction.objectStore("states").put(record);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
};

const readRecord = async () => {
  const database = await openStateDatabase();
  try {
    return await new Promise<RecoveryRecord | undefined>((resolve, reject) => {
      const transaction = database.transaction("states", "readonly");
      const request = transaction.objectStore("states").get(recordKey);
      request.onsuccess = () => resolve(request.result as RecoveryRecord | undefined);
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
};

const deferredRecord = (): RecoveryRecord => ({
  key: recordKey,
  tenantId: TENANT,
  baseDatabaseName: BASE,
  version: 1,
  status: "deferred",
  reason: "network-or-authentication",
  selectedDatabaseName: BASE,
  attemptCount: 2,
  generationId: "generation-1",
  lastFailureAt: 100,
});

const deleteStateDatabase = () => new Promise<void>((resolve, reject) => {
  const request = indexedDB.deleteDatabase(STATE_DATABASE);
  request.onsuccess = () => resolve();
  request.onerror = () => reject(request.error);
  request.onblocked = () => reject(new Error("recovery test database deletion was blocked"));
});

describe("content database local control documents", () => {
  it("recognizes the denied content recovery record for safe replacement", () => {
    expect(isKnownLocalControlDocument("_local/worshipsync-denied-content")).toBe(true);
    expect(isKnownLocalControlDocument("_local/unrecognized-content")).toBe(false);
  });
});

describe("content database recovery state ownership", () => {
  beforeEach(async () => {
    await deleteStateDatabase();
  });

  afterEach(async () => {
    await deleteStateDatabase();
  });

  it("limits structural recovery to the IDB adapter and allows normal native sync with no recovery record", async () => {
    expect(supportsContentDatabaseStructuralRecovery("idb")).toBe(true);
    expect(supportsContentDatabaseStructuralRecovery("cordova-sqlite")).toBe(false);

    expect(getUnsupportedAdapterRecovery(undefined, BASE)).toBeUndefined();
  });

  it("honors a previously selected generation without treating IDB as SQLite inspection", async () => {
    const completed = {
      ...deferredRecord(),
      status: "complete",
      selectedDatabaseName: `${BASE}-generation-2`,
      completedAt: 200,
    } as RecoveryRecord;

    expect(getUnsupportedAdapterRecovery(completed, BASE)).toEqual(expect.objectContaining({
      enabled: false,
      selectedDatabaseName: `${BASE}-generation-2`,
      reason: "recovery-unsupported",
    }));
  });

  it("does not resurrect a stale retry over a completed selected generation", async () => {
    const stale = deferredRecord();
    await storeRecord({
      ...stale,
      status: "complete",
      selectedDatabaseName: `${BASE}-generation-2`,
      completedAt: 200,
    } as RecoveryRecord);

    await expect(retryContentDatabaseRecoveryRecord(stale, async () => ({ release: jest.fn() })))
      .resolves.toBe(false);
    await expect(readRecord()).resolves.toEqual(expect.objectContaining({
      status: "complete",
      selectedDatabaseName: `${BASE}-generation-2`,
    }));

    const staleDeferred = { ...stale, status: "deferred", reason: "multiple-contexts" } as RecoveryRecord;
    await expect(writeRecoveryRecordIfCurrent(staleDeferred, stale)).resolves.toBe(false);
    await expect(readRecord()).resolves.toEqual(expect.objectContaining({
      status: "complete",
      selectedDatabaseName: `${BASE}-generation-2`,
    }));
  });

  it("allows only one of two concurrent retries to transition a current deferred record", async () => {
    const record = deferredRecord();
    await storeRecord(record);

    let held = false;
    const acquireLock = async () => {
      if (held) return null;
      held = true;
      return { release: () => { held = false; } };
    };
    const results = await Promise.all([
      retryContentDatabaseRecoveryRecord(record, acquireLock),
      retryContentDatabaseRecoveryRecord(record, acquireLock),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    await expect(readRecord()).resolves.toEqual(expect.objectContaining({
      status: "eligible",
      selectedDatabaseName: BASE,
      generationId: record.generationId,
      attemptCount: record.attemptCount,
    }));
  });

  it("classifies access denial separately from connectivity and authentication failures", () => {
    expect(classifyContentRecoveryFailure({ status: 403, name: "forbidden" }, true))
      .toBe("server-access-denied");
    expect(classifyContentRecoveryFailure({ status: 401, name: "unauthorized" }, true))
      .toBe("network-or-authentication");
    expect(classifyContentRecoveryFailure(new TypeError("Failed to fetch"), true))
      .toBe("network-or-authentication");
    expect(classifyContentRecoveryFailure({ status: 403 }, false))
      .toBe("multiple-contexts");
  });
});
