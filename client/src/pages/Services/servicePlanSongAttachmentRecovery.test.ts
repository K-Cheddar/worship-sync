import {
  clearServicePlanSongAttachmentRecovery,
  findLatestServicePlanSongAttachmentRecovery,
  readServicePlanSongAttachmentRecovery,
  saveServicePlanSongAttachmentRecovery,
  type ServicePlanSongAttachmentRecovery,
} from "./servicePlanSongAttachmentRecovery";
import { createServicePlanSongAttachmentIntent } from "./servicePlanSongQuickAttach";

const createLockManager = (): LockManager => {
  const queues = new Map<string, Promise<void>>();
  return {
    request: ((name: string, _options: LockOptions, callback: LockGrantedCallback<unknown>) => {
      const previous = queues.get(name) ?? Promise.resolve();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const queued = previous.then(() => gate);
      queues.set(name, queued);
      return previous.then(() => callback({} as Lock)).finally(() => {
        release();
        if (queues.get(name) === queued) queues.delete(name);
      });
    }) as LockManager["request"],
  } as LockManager;
};

const makeRecord = (
  operationId: string,
  updatedAt: number,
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
});

describe("servicePlanSongAttachmentRecovery", () => {
  beforeEach(() => {
    window.localStorage.clear();
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: createLockManager(),
    });
  });

  it("keeps overlapping attachment operations separate and clears only the confirmed operation", async () => {
    const first = makeRecord("operation-a", 1);
    const second = makeRecord("operation-b", 2);
    await Promise.all([
      saveServicePlanSongAttachmentRecovery(first),
      saveServicePlanSongAttachmentRecovery(second),
    ]);

    expect(window.localStorage.length).toBe(2);
    await clearServicePlanSongAttachmentRecovery(first);

    expect(window.localStorage.length).toBe(1);
    expect(readServicePlanSongAttachmentRecovery(first)).toMatchObject({
      intent: { operationId: "song-attach-operation-b" },
    });
    expect(findLatestServicePlanSongAttachmentRecovery(
      { ownerKey: "owner-a", churchId: "church-a", songId: "song-a" },
      [],
    )?.intent.operationId).toBe("song-attach-operation-b");
  });

  it("rejects a stale same-operation write from another window", async () => {
    const original = await saveServicePlanSongAttachmentRecovery(makeRecord("shared-operation", 1));
    const competing = await Promise.allSettled([
      saveServicePlanSongAttachmentRecovery({
        ...original,
        status: "attempted",
        updatedAt: 2,
      }),
      saveServicePlanSongAttachmentRecovery({
        ...original,
        status: "pre-commit-failure",
        updatedAt: 3,
      }),
    ]);

    expect(competing.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(competing.filter(({ status }) => status === "rejected")).toHaveLength(1);
    expect(readServicePlanSongAttachmentRecovery(original)).toMatchObject({
      storageRevision: 2,
      status: expect.any(String),
    });
  });

  it("reads and clears a legacy recovery record by its operation identity", async () => {
    const legacy = makeRecord("legacy-operation", 10);
    const key = `worshipsync.service-plan-song-attachment.v1:${encodeURIComponent(JSON.stringify([
      legacy.ownerKey,
      legacy.churchId,
      legacy.planKey,
      legacy.songId,
    ]))}`;
    window.localStorage.setItem(key, JSON.stringify(legacy));

    expect(readServicePlanSongAttachmentRecovery(legacy)?.intent.operationId)
      .toBe("song-attach-legacy-operation");
    await clearServicePlanSongAttachmentRecovery(legacy);
    expect(window.localStorage.getItem(key)).toBeNull();
  });
});
