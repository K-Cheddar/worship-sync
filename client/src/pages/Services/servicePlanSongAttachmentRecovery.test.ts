import "fake-indexeddb/auto";
import {
  clearServicePlanSongAttachmentRecovery,
  clearServicePlanSongAttachmentRecoveriesForTests,
  findLatestServicePlanSongAttachmentRecovery,
  readServicePlanSongAttachmentRecovery,
  saveServicePlanSongAttachmentRecovery,
  type ServicePlanSongAttachmentRecovery,
} from "./servicePlanSongAttachmentRecovery";
import { createServicePlanSongAttachmentIntent } from "./servicePlanSongQuickAttach";

if (typeof globalThis.structuredClone !== "function") {
  globalThis.structuredClone = ((value: unknown) => JSON.parse(JSON.stringify(value))) as typeof globalThis.structuredClone;
}

const makeRecord = (
  operationId: string,
  updatedAt: number,
  overrides: Partial<ServicePlanSongAttachmentRecovery> = {},
): ServicePlanSongAttachmentRecovery => ({
  version: 1,
  ownerKey: "owner-a",
  churchId: "church-a",
  planKey: "plan-a",
  songId: "song-a",
  intent: createServicePlanSongAttachmentIntent(
    "owner-a",
    "church-a",
    "plan-a",
    "song-a",
    { kind: "existing-section", sectionId: "music" },
    () => operationId,
  ),
  priorReferenceIds: [],
  status: "uncertain",
  everAttempted: true,
  updatedAt,
  ...overrides,
});

const legacyKey = (record: ServicePlanSongAttachmentRecovery, version: 1 | 2) => {
  const tuple = [record.ownerKey, record.churchId, record.planKey, record.songId];
  if (version === 2) tuple.push(record.intent.operationId);
  const prefix = version === 1
    ? "worshipsync.service-plan-song-attachment.v1:"
    : "worshipsync.service-plan-song-attachment.v2:";
  return `${prefix}${encodeURIComponent(JSON.stringify(tuple))}`;
};

const seedIndexedDbEntries = (entries: unknown[]) => new Promise<void>((resolve, reject) => {
  const request = indexedDB.open("worshipsync-service-plan-song-attachment-recovery", 1);
  request.onerror = () => reject(request.error);
  request.onsuccess = () => {
    const database = request.result;
    const transaction = database.transaction("records", "readwrite");
    entries.forEach((entry) => transaction.objectStore("records").put(entry));
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(transaction.error);
    };
    transaction.onabort = () => {
      database.close();
      reject(transaction.error);
    };
  };
});

describe("servicePlanSongAttachmentRecovery", () => {
  beforeEach(async () => {
    await clearServicePlanSongAttachmentRecoveriesForTests();
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: undefined,
    });
  });

  it("uses IndexedDB transactions when Web Locks is entirely unavailable", async () => {
    const record = makeRecord("no-web-locks", 1);
    await expect(saveServicePlanSongAttachmentRecovery(record)).resolves.toMatchObject({
      intent: { operationId: "song-attach-no-web-locks" },
      storageRevision: 1,
    });
    await expect(readServicePlanSongAttachmentRecovery(record)).resolves.toMatchObject({
      intent: { operationId: "song-attach-no-web-locks" },
    });
  });

  it("serializes concurrent transactions and rejects one stale writer for the same operation", async () => {
    const initial = makeRecord("shared-operation", 1);
    const writes = await Promise.allSettled([
      saveServicePlanSongAttachmentRecovery({ ...initial, status: "attempted", updatedAt: 2 }),
      saveServicePlanSongAttachmentRecovery({ ...initial, status: "pre-commit-failure", updatedAt: 3 }),
    ]);
    expect(writes.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(writes.filter(({ status }) => status === "rejected")).toHaveLength(1);

    const saved = writes.find((entry): entry is PromiseFulfilledResult<Awaited<ReturnType<typeof saveServicePlanSongAttachmentRecovery>>> =>
      entry.status === "fulfilled")?.value;
    expect(saved?.storageRevision).toBe(1);
    await expect(saveServicePlanSongAttachmentRecovery({
      ...initial,
      ...saved,
      status: "confirmed",
      updatedAt: 4,
    })).resolves.toMatchObject({ storageRevision: 2, status: "confirmed" });
  });

  it("keeps overlapping operations separate and clears only the exact confirmed revision", async () => {
    const first = await saveServicePlanSongAttachmentRecovery(makeRecord("operation-a", 1));
    const second = await saveServicePlanSongAttachmentRecovery(makeRecord("operation-b", 2));
    await expect(findLatestServicePlanSongAttachmentRecovery(
      { ownerKey: "owner-a", churchId: "church-a", songId: "song-a" },
      [],
    )).resolves.toMatchObject({ intent: { operationId: "song-attach-operation-b" } });

    await expect(clearServicePlanSongAttachmentRecovery({ ...first, storageRevision: 0 }))
      .rejects.toThrow(/changed in another WorshipSync window/i);
    await clearServicePlanSongAttachmentRecovery(first);

    await expect(readServicePlanSongAttachmentRecovery(second)).resolves.toMatchObject({
      intent: { operationId: "song-attach-operation-b" },
    });
  });

  it("allows only one concurrent cleanup of the same confirmed revision", async () => {
    const confirmed = await saveServicePlanSongAttachmentRecovery(makeRecord("concurrent-clear", 1, {
      status: "confirmed",
    }));
    const clears = await Promise.allSettled([
      clearServicePlanSongAttachmentRecovery(confirmed),
      clearServicePlanSongAttachmentRecovery(confirmed),
    ]);

    expect(clears.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(clears.filter(({ status }) => status === "rejected")).toHaveLength(1);
    await expect(readServicePlanSongAttachmentRecovery(confirmed)).resolves.toBeNull();
  });

  it("migrates unresolved v1 and v2 records without changing operation identities", async () => {
    const v1 = makeRecord("legacy-v1-operation", 10);
    const v2 = makeRecord("legacy-v2-operation", 20, { version: 2, storageRevision: 7 });
    window.localStorage.setItem(legacyKey(v1, 1), JSON.stringify(v1));
    window.localStorage.setItem(legacyKey(v2, 2), JSON.stringify(v2));

    await expect(readServicePlanSongAttachmentRecovery(v1)).resolves.toMatchObject({
      intent: { operationId: "song-attach-legacy-v2-operation" },
      storageRevision: 7,
    });
    await expect(readServicePlanSongAttachmentRecovery({ ...v1, planKey: "plan-other" })).resolves.toBeNull();
    expect(window.localStorage.getItem(legacyKey(v1, 1))).toBeNull();
    expect(window.localStorage.getItem(legacyKey(v2, 2))).toBeNull();

    await expect(saveServicePlanSongAttachmentRecovery({
      ...v2,
      status: "attempted",
      updatedAt: 21,
    })).resolves.toMatchObject({
      intent: { operationId: "song-attach-legacy-v2-operation" },
      storageRevision: 8,
    });
  });

  it("lets a migrated operation progress through reads and updates before exact-revision cleanup", async () => {
    const prepared = makeRecord("migrate-progress-clear", 10, {
      status: "prepared",
      everAttempted: false,
      priorReferenceIds: ["unresolved-reference"],
    });
    const key = legacyKey(prepared, 1);
    window.localStorage.setItem(key, JSON.stringify(prepared));

    const migrated = await readServicePlanSongAttachmentRecovery(prepared);
    expect(migrated).toMatchObject({ status: "prepared", storageRevision: 1 });
    expect(window.localStorage.getItem(key)).toBeNull();

    const attempted = await saveServicePlanSongAttachmentRecovery({
      ...migrated!,
      status: "attempted",
      everAttempted: true,
      updatedAt: 20,
    });
    expect(attempted).toMatchObject({ status: "attempted", storageRevision: 2 });

    await expect(readServicePlanSongAttachmentRecovery(prepared)).resolves.toMatchObject({
      status: "attempted",
      everAttempted: true,
      priorReferenceIds: ["unresolved-reference"],
      storageRevision: 2,
    });

    const uncertain = await saveServicePlanSongAttachmentRecovery({
      ...attempted,
      status: "uncertain",
      priorReferenceIds: ["unresolved-reference", "attempted-reference"],
      updatedAt: 30,
    });
    expect(uncertain).toMatchObject({ status: "uncertain", storageRevision: 3 });
    const confirmed = await saveServicePlanSongAttachmentRecovery({
      ...uncertain,
      status: "confirmed",
      updatedAt: 40,
    });
    expect(confirmed).toMatchObject({ status: "confirmed", storageRevision: 4 });

    await clearServicePlanSongAttachmentRecovery(confirmed);
    await expect(readServicePlanSongAttachmentRecovery(prepared)).resolves.toBeNull();
  });

  it("recognizes already-migrated Phase 5A snapshots as historical after exact source cleanup", async () => {
    const prepared = makeRecord("existing-phase-five-a-migration", 10, {
      status: "prepared",
      everAttempted: false,
      priorReferenceIds: ["unresolved-reference"],
    });
    const key = legacyKey(prepared, 1);
    const legacyRaw = JSON.stringify(prepared);
    const operation = {
      ...prepared,
      version: 2 as const,
      storageRevision: 2,
      status: "attempted" as const,
      everAttempted: true,
      updatedAt: 20,
    };
    const operationId = JSON.stringify([
      operation.ownerKey,
      operation.churchId,
      operation.planKey,
      operation.songId,
      operation.intent.operationId,
    ]);
    await seedIndexedDbEntries([
      {
        id: `operation:${operationId}`,
        kind: "operation",
        record: operation,
      },
      {
        id: "legacy:phase-five-a-snapshot",
        kind: "legacy",
        record: prepared,
        sourceKey: key,
        sourceRaw: legacyRaw,
      },
    ]);

    await expect(readServicePlanSongAttachmentRecovery(prepared)).resolves.toMatchObject({
      status: "attempted",
      everAttempted: true,
      priorReferenceIds: ["unresolved-reference"],
      storageRevision: 2,
    });

    const uncertain = await saveServicePlanSongAttachmentRecovery({
      ...operation,
      status: "uncertain",
      updatedAt: 5,
    });
    await expect(readServicePlanSongAttachmentRecovery(prepared)).resolves.toMatchObject({
      status: "uncertain",
      everAttempted: true,
      priorReferenceIds: ["unresolved-reference"],
      storageRevision: uncertain.storageRevision,
    });
  });

  it("retains conflicting v1 and v2 recovery records for explicit review", async () => {
    const v1 = makeRecord("conflicting-operation", 10, { status: "uncertain" });
    const v2 = makeRecord("conflicting-operation", 11, { version: 2, storageRevision: 2, status: "pre-commit-failure" });
    window.localStorage.setItem(legacyKey(v1, 1), JSON.stringify(v1));
    window.localStorage.setItem(legacyKey(v2, 2), JSON.stringify(v2));

    await expect(readServicePlanSongAttachmentRecovery(v1)).rejects.toThrow(/review the saved service plan/i);
    expect(window.localStorage.getItem(legacyKey(v1, 1))).toBe(JSON.stringify(v1));
    expect(window.localStorage.getItem(legacyKey(v2, 2))).toBe(JSON.stringify(v2));
  });

  it("does not delete a legacy source before the IndexedDB migration commits", async () => {
    const record = makeRecord("interrupted-migration", 10);
    const key = legacyKey(record, 1);
    const raw = JSON.stringify(record);
    window.localStorage.setItem(key, raw);

    const originalPut = IDBObjectStore.prototype.put;
    const putSpy = jest.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function () {
      throw new DOMException("simulated interrupted IndexedDB write", "QuotaExceededError");
    });
    await expect(readServicePlanSongAttachmentRecovery(record)).rejects.toThrow();
    putSpy.mockRestore();
    expect(window.localStorage.getItem(key)).toBe(raw);

    await expect(readServicePlanSongAttachmentRecovery(record)).resolves.toMatchObject({
      intent: { operationId: "song-attach-interrupted-migration" },
    });
    expect(window.localStorage.getItem(key)).toBeNull();
    IDBObjectStore.prototype.put = originalPut;
  });

  it("preserves a legacy write made by an older open window after migration", async () => {
    const initial = makeRecord("older-window-operation", 10, {
      status: "prepared",
      everAttempted: false,
    });
    const key = legacyKey(initial, 1);
    window.localStorage.setItem(key, JSON.stringify(initial));
    const migrated = await readServicePlanSongAttachmentRecovery(initial);
    expect(migrated).toMatchObject({ storageRevision: 1 });

    await saveServicePlanSongAttachmentRecovery({
      ...migrated!,
      status: "attempted",
      everAttempted: true,
      updatedAt: 20,
    });
    const changedByOlderWindow = {
      ...initial,
      status: "uncertain" as const,
      everAttempted: true,
      priorReferenceIds: ["newer-window-reference"],
      updatedAt: 5,
    };
    window.localStorage.setItem(key, JSON.stringify(changedByOlderWindow));
    await expect(readServicePlanSongAttachmentRecovery(initial)).rejects.toThrow(/review the saved service plan/i);
    expect(window.localStorage.getItem(key)).toBe(JSON.stringify(changedByOlderWindow));
  });

  it("detects a reappearing legacy write that exactly matches archived migration bytes", async () => {
    const initial = makeRecord("reappearing-legacy-write", 10, {
      status: "prepared",
      everAttempted: false,
      priorReferenceIds: ["preserved-reference"],
    });
    const key = legacyKey(initial, 1);
    const raw = JSON.stringify(initial);
    window.localStorage.setItem(key, raw);
    const migrated = await readServicePlanSongAttachmentRecovery(initial);

    await saveServicePlanSongAttachmentRecovery({
      ...migrated!,
      status: "attempted",
      everAttempted: true,
      updatedAt: 20,
    });
    window.localStorage.setItem(key, raw);

    await expect(readServicePlanSongAttachmentRecovery(initial))
      .rejects.toThrow(/review the saved service plan/i);
    expect(window.localStorage.getItem(key)).toBe(raw);
  });

  it("does not treat an older timestamp as proof that changed recovery evidence was superseded", async () => {
    const newerIndexedDbRecord = await saveServicePlanSongAttachmentRecovery(
      makeRecord("timestamp-conflict", 20, {
        status: "prepared",
        everAttempted: false,
        priorReferenceIds: [],
      }),
    );
    const olderLegacyRecord = makeRecord("timestamp-conflict", 10, {
      status: "uncertain",
      everAttempted: true,
      priorReferenceIds: ["previous-reference"],
    });
    const key = legacyKey(olderLegacyRecord, 1);
    const raw = JSON.stringify(olderLegacyRecord);
    window.localStorage.setItem(key, raw);

    await expect(readServicePlanSongAttachmentRecovery(olderLegacyRecord))
      .rejects.toThrow(/review the saved service plan/i);
    expect(window.localStorage.getItem(key)).toBe(raw);
    await expect(readServicePlanSongAttachmentRecovery(newerIndexedDbRecord))
      .rejects.toThrow(/review the saved service plan/i);
  });

  it("does not remove a legacy source changed while IndexedDB migration is in flight", async () => {
    const record = makeRecord("legacy-write-during-migration", 10);
    const changedRecord = {
      ...record,
      status: "uncertain" as const,
      everAttempted: true,
      priorReferenceIds: ["uncertain-reference"],
      updatedAt: 9,
    };
    const key = legacyKey(record, 1);
    window.localStorage.setItem(key, JSON.stringify(record));

    const originalPut = IDBObjectStore.prototype.put;
    jest.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      ...args: Parameters<IDBObjectStore["put"]>
    ) {
      const result = originalPut.apply(this, args);
      window.localStorage.setItem(key, JSON.stringify(changedRecord));
      return result;
    });

    await expect(readServicePlanSongAttachmentRecovery(record))
      .rejects.toThrow(/review the saved service plan/i);
    expect(window.localStorage.getItem(key)).toBe(JSON.stringify(changedRecord));
    jest.restoreAllMocks();
    await expect(readServicePlanSongAttachmentRecovery(record))
      .rejects.toThrow(/review the saved service plan/i);
  });

  it("keeps repeated song attachments under their own operation IDs", async () => {
    const first = await saveServicePlanSongAttachmentRecovery(makeRecord("repeat-one", 1));
    const second = await saveServicePlanSongAttachmentRecovery(makeRecord("repeat-two", 2));
    await clearServicePlanSongAttachmentRecovery(first);
    await expect(readServicePlanSongAttachmentRecovery(second)).resolves.toMatchObject({
      intent: { operationId: "song-attach-repeat-two" },
    });
  });
});
