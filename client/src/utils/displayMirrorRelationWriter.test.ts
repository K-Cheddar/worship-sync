import type { Database } from "firebase/database";
import type { DisplayOutput } from "./displayOutputs";
import {
  clearRemoteOutputAndHoldFollowers,
  writeActiveDisplayMirrorRelation,
  writeDisplayMirrorHoldSnapshot,
} from "./displayMirrorRelationWriter";

const values = new Map<string, unknown>();
const mockRunTransaction = jest.fn();
const mockGet = jest.fn();

jest.mock("firebase/database", () => ({
  ref: (_db: unknown, path: string) => ({ path }),
  get: (...args: unknown[]) => mockGet(...args),
  runTransaction: (...args: unknown[]) => mockRunTransaction(...args),
}));

const db = {} as Database;
const outputs: DisplayOutput[] = [
  { id: "projector", type: "projector", name: "Projector", order: 0, enabled: true },
  { id: "out_tvs", type: "projector", name: "TVs", order: 1, enabled: true },
  { id: "out_tv2", type: "projector", name: "TV2", order: 2, enabled: true },
  { id: "monitor", type: "monitor", name: "Monitor", order: 3, enabled: true },
  { id: "stream", type: "stream", name: "Stream", order: 4, enabled: true },
];
const mirrorSettings = {
  out_tv2: {
    configured: true,
    sourceIds: ["projector", "out_tvs", "monitor"],
    preferredSourceId: "projector",
  },
};
const auxProfile = {
  id: "aux-lobby",
  type: "aux-presentation",
  name: "Lobby",
  description: "",
  order: 0,
  enabled: true,
  outputIds: ["out_tv2"],
  outputsConfigured: true,
  defaultSendOutputIds: [],
  outlineScope: "aux-lobby",
};
const path = "churches/church/data/presentation/outputs";

const outputState = (nextOutputs = outputs) => {
  values.set("churches/church/data/displayOutputs", nextOutputs);
  values.set("churches/church/data/controllerProfiles", []);
  values.set("churches/church/data/displayMirrorSettings", mirrorSettings);
};

beforeEach(() => {
  values.clear();
  outputState();
  mockGet.mockReset().mockImplementation(async (target) => ({
    val: () => values.get(target.path) ?? null,
  }));
  mockRunTransaction.mockReset().mockImplementation(async (target, updateFn) => {
    const current = values.get(target.path) ?? null;
    const next = updateFn(current);
    if (next === undefined) {
      return { committed: false, snapshot: { val: () => current } };
    }
    values.set(target.path, next);
    return { committed: true, snapshot: { val: () => next } };
  });
});

describe("writeActiveDisplayMirrorRelation", () => {
  it("updates relation metadata transactionally and preserves staged content", async () => {
    values.set(path, {
      out_tv2: {
        type: "projector",
        info: { name: "TV2 staged" },
        followingOutputId: "",
      },
      projector: { type: "projector", info: { name: "Sermon" }, followingOutputId: "" },
    });

    const result = await writeActiveDisplayMirrorRelation(
      db,
      "church",
      "out_tv2",
      "projector",
      "",
      undefined,
      "Projector",
      {
        info: { name: "TV2 staged" },
        prevInfo: { name: "Previous TV2 stage" },
      },
    );

    expect(result).toMatchObject({ status: "committed", revision: 1 });
    expect(values.get(path)).toMatchObject({
      out_tv2: {
        type: "projector",
        info: { name: "TV2 staged" },
        followingOutputId: "projector",
        followingOutputName: "Projector",
        followingSnapshot: null,
        followingRevision: 1,
        stagedInfo: { name: "TV2 staged" },
        stagedPrevInfo: { name: "Previous TV2 stage" },
      },
      projector: { info: { name: "Sermon" }, followingOutputId: "" },
    });
    expect(mockRunTransaction).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(Function),
      { applyLocally: false },
    );
  });

  it("refreshes staged content on transaction retries and stops reading it after a church switch", async () => {
    values.set(path, { out_tv2: { followingOutputId: "" } });
    let currentChurch = "church-a";
    let currentSession = 1;
    let currentAuthorityRevision = 4;
    let currentOperation = "operation-a";
    let stagedInfo: unknown = { name: "Church A staged" };
    const ownerIsCurrent = () =>
      currentChurch === "church-a" &&
      currentSession === 1 &&
      currentAuthorityRevision === 4 &&
      currentOperation === "operation-a";
    const readStagedState = jest.fn(() => ({
      info: stagedInfo,
      prevInfo: { name: "Previous staged" },
    }));
    mockRunTransaction.mockImplementationOnce(async (target, updateFn, options) => {
      expect(options).toEqual({ applyLocally: false });
      const firstAttempt = (updateFn as (current: unknown) => unknown)(values.get((target as { path: string }).path));
      expect(firstAttempt).toMatchObject({
        out_tv2: { stagedInfo: { name: "Church A staged" } },
      });

      // A competing source write makes Firebase retry the callback. The
      // current session can still supply its newest staged frame here.
      stagedInfo = { name: "Church A latest staged" };
      const retry = (updateFn as (current: unknown) => unknown)(values.get((target as { path: string }).path));
      expect(retry).toMatchObject({
        out_tv2: { stagedInfo: { name: "Church A latest staged" } },
      });

      // If another church becomes current before a further attempt, the
      // updater must abort before the Redux-backed staged reader is invoked.
      currentChurch = "church-b";
      currentSession = 2;
      currentAuthorityRevision = 5;
      currentOperation = "operation-b";
      const staleRetry = (updateFn as (current: unknown) => unknown)(values.get((target as { path: string }).path));
      expect(staleRetry).toBeUndefined();
      return {
        committed: false,
        snapshot: { val: () => values.get((target as { path: string }).path) },
      };
    });

    const result = await writeActiveDisplayMirrorRelation(
      db,
      "church",
      "out_tv2",
      "projector",
      "",
      undefined,
      "Projector",
      readStagedState,
      ownerIsCurrent,
    );

    expect(result.status).toBe("rejected");
    expect(readStagedState).toHaveBeenCalledTimes(2);
  });

  it("rejects self, cross-type, disabled, and unconfigured sources before writing", async () => {
    const attempts = [
      ["out_tv2", "out_tv2", mirrorSettings, outputs],
      ["out_tv2", "stream", mirrorSettings, outputs],
      ["out_tv2", "projector", {
        out_tv2: { configured: true, sourceIds: [], preferredSourceId: "" },
      }, outputs],
      ["out_tv2", "projector", mirrorSettings, outputs.map((output) =>
        output.id === "projector" ? { ...output, enabled: false } : output,
      )],
    ] as const;

    for (const [destinationId, sourceId, settings, registry] of attempts) {
      values.set("churches/church/data/displayOutputs", registry);
      values.set("churches/church/data/displayMirrorSettings", settings);
      const result = await writeActiveDisplayMirrorRelation(
        db,
        "church",
        destinationId,
        sourceId,
        "",
      );
      expect(result.status).toBe("rejected");
    }
    expect(mockRunTransaction).not.toHaveBeenCalled();
  });

  it("does not let a new legacy relationship select a non-default source", async () => {
    values.set("churches/church/data/controllerProfiles", [auxProfile]);
    values.set("churches/church/data/displayMirrorSettings", null);

    const result = await writeActiveDisplayMirrorRelation(
      db,
      "church",
      "out_tv2",
      "out_tvs",
      "",
    );

    expect(result.status).toBe("rejected");
    expect(mockRunTransaction).not.toHaveBeenCalled();
  });

  it("keeps an already established second legacy source valid during relation revalidation", async () => {
    values.set("churches/church/data/controllerProfiles", [auxProfile]);
    values.set("churches/church/data/displayMirrorSettings", null);
    values.set(path, {
      out_tv2: { type: "projector", info: { name: "TV2" }, followingOutputId: "out_tvs" },
      out_tvs: { type: "projector", info: { name: "TVs" }, followingOutputId: "" },
    });

    const result = await writeActiveDisplayMirrorRelation(
      db,
      "church",
      "out_tv2",
      "out_tvs",
      "out_tvs",
    );

    expect(result.status).toBe("committed");
    expect(values.get(path)).toMatchObject({
      out_tv2: { followingOutputId: "out_tvs", followingSnapshot: null },
    });
  });

  it("commits an explicitly allowed Projector-to-Monitor relationship", async () => {
    values.set("churches/church/data/displayMirrorSettings", {
      out_tv2: {
        configured: true,
        sourceIds: ["monitor"],
        preferredSourceId: "monitor",
      },
    });
    values.set(path, {
      out_tv2: { type: "projector", info: { name: "TV2 staged" }, followingOutputId: "" },
      monitor: { type: "monitor", info: { name: "Stage" }, followingOutputId: "" },
    });

    const result = await writeActiveDisplayMirrorRelation(
      db,
      "church",
      "out_tv2",
      "monitor",
      "",
      undefined,
      "Monitor",
      { info: { name: "TV2 staged" }, prevInfo: { name: "Previous TV2 stage" } },
    );

    expect(result.status).toBe("committed");
    expect(values.get(path)).toMatchObject({
      out_tv2: {
        followingOutputId: "monitor",
        followingOutputName: "Monitor",
        info: { name: "TV2 staged" },
        stagedInfo: { name: "TV2 staged" },
      },
      monitor: { info: { name: "Stage" }, followingOutputId: "" },
    });
  });

  it("rejects a chain or cycle present in the transaction's current graph", async () => {
    values.set(path, {
      out_tvs: { type: "projector", followingOutputId: "projector" },
      out_tv2: { type: "projector", followingOutputId: "" },
      projector: { type: "projector", followingOutputId: "" },
    });

    const result = await writeActiveDisplayMirrorRelation(
      db,
      "church",
      "projector",
      "out_tvs",
      "",
    );
    expect(result.status).toBe("rejected");
    expect(values.get(path)).toMatchObject({
      out_tvs: { followingOutputId: "projector" },
      projector: { followingOutputId: "" },
    });
  });

  it("stops the expected relation without touching destination content", async () => {
    values.set(path, {
      out_tv2: {
        type: "projector",
        info: { name: "TV2 stage" },
        followingOutputId: "projector",
      },
    });

    const result = await writeActiveDisplayMirrorRelation(
      db,
      "church",
      "out_tv2",
      "",
      "projector",
    );
    expect(result).toMatchObject({ status: "committed", revision: 1 });
    expect(values.get(path)).toMatchObject({
      out_tv2: {
        info: { name: "TV2 stage" },
        followingOutputId: "",
        followingOutputName: "",
        followingSnapshot: null,
        followingRevision: 1,
      },
    });
  });

  it("seeds staged state when an older remote node has no destination data", async () => {
    const result = await writeActiveDisplayMirrorRelation(
      db,
      "church",
      "out_tv2",
      "projector",
      "",
      undefined,
      "Projector",
      {
        info: { name: "Current TV2 stage", optional: undefined },
        prevInfo: { name: "Previous TV2 stage", slide: { boxes: undefined } },
      },
    );

    expect(result.status).toBe("committed");
    expect(values.get(path)).toMatchObject({
      out_tv2: {
        followingOutputId: "projector",
        stagedInfo: { name: "Current TV2 stage", optional: null },
        stagedPrevInfo: { name: "Previous TV2 stage", slide: { boxes: null } },
      },
    });
  });

  it("captures the latest remote destination content after a transaction retry", async () => {
    const initial = {
      out_tv2: {
        type: "projector",
        info: { name: "Older Lobby stage", time: 100 },
        prevInfo: { name: "Older previous", time: 90 },
        followingOutputId: "",
      },
      projector: { type: "projector", info: { name: "Main" }, followingOutputId: "" },
    };
    const latest = {
      ...initial,
      out_tv2: {
        ...initial.out_tv2,
        info: { name: "Latest Lobby stage", time: 200 },
        prevInfo: { name: "Latest previous", time: 190 },
      },
    };
    values.set(path, initial);
    mockRunTransaction.mockImplementationOnce(async (target, updateFn) => {
      // Firebase may rerun a transaction callback after another controller
      // updates the destination while the first attempt is in flight.
      updateFn(values.get(target.path));
      values.set(target.path, latest);
      const retried = updateFn(values.get(target.path));
      values.set(target.path, retried);
      return { committed: true, snapshot: { val: () => retried } };
    });

    const result = await writeActiveDisplayMirrorRelation(
      db,
      "church",
      "out_tv2",
      "projector",
      "",
      undefined,
      "Projector",
    );

    expect(result).toMatchObject({ status: "committed" });
    expect(values.get(path)).toMatchObject({
      out_tv2: {
        info: { name: "Latest Lobby stage", time: 200 },
        followingOutputId: "projector",
        stagedInfo: { name: "Latest Lobby stage", time: 200 },
        stagedPrevInfo: { name: "Latest previous", time: 190 },
      },
    });
  });

  it("rejects a stale local relation instead of overwriting a newer controller change", async () => {
    values.set(path, {
      out_tv2: { type: "projector", followingOutputId: "out_tvs" },
    });
    const result = await writeActiveDisplayMirrorRelation(
      db,
      "church",
      "out_tv2",
      "projector",
      "",
    );
    expect(result.status).toBe("rejected");
    expect(values.get(path)).toMatchObject({
      out_tv2: { followingOutputId: "out_tvs" },
    });
  });

  it("serializes concurrent controllers racing to assign the same destination", async () => {
    values.set(path, {
      out_tv2: { type: "projector", info: { name: "TV2" }, followingOutputId: "" },
      projector: { type: "projector", info: { name: "Main" }, followingOutputId: "" },
      out_tvs: { type: "projector", info: { name: "TVs" }, followingOutputId: "" },
    });

    const results = await Promise.all([
      writeActiveDisplayMirrorRelation(db, "church", "out_tv2", "projector", ""),
      writeActiveDisplayMirrorRelation(db, "church", "out_tv2", "out_tvs", ""),
    ]);

    expect(results.filter((result) => result.status === "committed")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    const remote = values.get(path) as { out_tv2: { followingOutputId: string; followingRevision: number } };
    expect(["projector", "out_tvs"]).toContain(remote.out_tv2.followingOutputId);
    expect(remote.out_tv2.followingRevision).toBe(1);
  });

  it("serializes a concurrent stop and source switch against the same relation", async () => {
    values.set(path, {
      out_tv2: {
        type: "projector",
        info: { name: "TV2 staged" },
        followingOutputId: "projector",
        followingOutputName: "Projector",
        followingRevision: 4,
        followingOperationId: "previous-operation",
      },
      projector: { type: "projector", info: { name: "Main" }, followingOutputId: "" },
      out_tvs: { type: "projector", info: { name: "TVs" }, followingOutputId: "" },
    });

    const results = await Promise.all([
      writeActiveDisplayMirrorRelation(db, "church", "out_tv2", "out_tvs", "projector"),
      writeActiveDisplayMirrorRelation(db, "church", "out_tv2", "", "projector"),
    ]);

    expect(results.filter((result) => result.status === "committed")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    const remote = values.get(path) as { out_tv2: { followingOutputId: string; followingRevision: number } };
    expect(["", "out_tvs"]).toContain(remote.out_tv2.followingOutputId);
    expect(remote.out_tv2.followingRevision).toBe(5);
  });

  it("validates the active controller assignment before committing a relation", async () => {
    values.set("churches/church/data/controllerProfiles", [auxProfile]);
    const result = await writeActiveDisplayMirrorRelation(
      db,
      "church",
      "out_tv2",
      "projector",
      "",
      "aux-lobby",
      "Projector",
    );
    expect(result.status).toBe("committed");

    values.set("churches/church/data/controllerProfiles", [{
      ...auxProfile,
      outputIds: ["out_tvs"],
    }]);
    const denied = await writeActiveDisplayMirrorRelation(
      db,
      "church",
      "out_tv2",
      "out_tvs",
      "projector",
      "aux-lobby",
      "TVs",
    );
    expect(denied.status).toBe("rejected");
  });

  it("compensates when an administrator removes an allowed source during the transaction", async () => {
    values.set(path, { out_tv2: { followingOutputId: "" } });
    mockRunTransaction.mockImplementationOnce(async (target, updateFn) => {
      const current = values.get(target.path) ?? null;
      const next = updateFn(current);
      values.set(target.path, next);
      values.set("churches/church/data/displayMirrorSettings", {
        out_tv2: { configured: true, sourceIds: [], preferredSourceId: "" },
      });
      return { committed: true, snapshot: { val: () => next } };
    });

    const result = await writeActiveDisplayMirrorRelation(
      db,
      "church",
      "out_tv2",
      "projector",
      "",
    );
    expect(result.status).toBe("rejected");
    expect(values.get(path)).toMatchObject({ out_tv2: { followingOutputId: "" } });
  });

  it("compensates when a source is disabled during the transaction", async () => {
    values.set(path, { out_tv2: { followingOutputId: "" } });
    mockRunTransaction.mockImplementationOnce(async (target, updateFn) => {
      const current = values.get(target.path) ?? null;
      const next = updateFn(current);
      values.set(target.path, next);
      values.set(
        "churches/church/data/displayOutputs",
        outputs.map((output) =>
          output.id === "projector" ? { ...output, enabled: false } : output,
        ),
      );
      return { committed: true, snapshot: { val: () => next } };
    });

    const result = await writeActiveDisplayMirrorRelation(
      db,
      "church",
      "out_tv2",
      "projector",
      "",
    );
    expect(result.status).toBe("rejected");
    expect(values.get(path)).toMatchObject({ out_tv2: { followingOutputId: "" } });
  });

  it("does not recreate a destination deleted during an active transaction", async () => {
    mockRunTransaction.mockImplementationOnce(async (target, updateFn) => {
      const current = values.get(target.path) ?? null;
      const next = updateFn(current);
      values.set(target.path, next);
      values.set(
        "churches/church/data/displayOutputs",
        outputs.filter((output) => output.id !== "out_tv2"),
      );
      return { committed: true, snapshot: { val: () => next } };
    });

    const result = await writeActiveDisplayMirrorRelation(
      db,
      "church",
      "out_tv2",
      "projector",
      "",
    );
    expect(result.status).toBe("rejected");
    expect((values.get(path) as Record<string, unknown>).out_tv2).toBeNull();
  });

  it("captures and clears a held frame only while the current settings support that state", async () => {
    values.set(path, {
      out_tv2: { type: "projector", followingOutputId: "projector", followingSnapshot: null },
      projector: { type: "projector", info: { name: "Source live" } },
    });
    values.set("churches/church/data/displayMirrorSettings", {
      out_tv2: { configured: true, sourceIds: [], preferredSourceId: "" },
    });
    const snapshot = {
      id: "projector",
      type: "projector",
      info: { name: "Held frame" },
      prevInfo: { name: "Previous" },
      capturedAt: 200,
      renderSettings: {
        showClock: false,
        showTimer: false,
        clockFontSize: 84,
        timerFontSize: 62,
        showNextSlide: true,
        showBackground: false,
        transitionDurationMs: 1100,
      },
    };

    await expect(
      writeDisplayMirrorHoldSnapshot(db, "church", "out_tv2", "projector", snapshot, "Main"),
    ).resolves.toBe(true);
    expect(values.get(path)).toMatchObject({
      out_tv2: {
        followingOutputId: "projector",
        followingOutputName: "Main",
        followingHoldRevision: 1,
        followingSnapshot: snapshot,
      },
    });

    values.set("churches/church/data/displayMirrorSettings", mirrorSettings);
    await expect(
      writeDisplayMirrorHoldSnapshot(db, "church", "out_tv2", "projector", null, "Main"),
    ).resolves.toBe(true);
    expect(values.get(path)).toMatchObject({
      out_tv2: { followingOutputId: "projector", followingSnapshot: null },
    });
  });

  it("does not replace a newer held snapshot with a delayed older capture", async () => {
    const newerSnapshot = {
      id: "projector",
      type: "projector",
      info: { name: "Newer frame" },
      capturedAt: 2000,
    };
    values.set(path, {
      out_tv2: {
        type: "projector",
        followingOutputId: "projector",
        followingSnapshot: newerSnapshot,
      },
    });
    values.set("churches/church/data/displayMirrorSettings", {
      out_tv2: { configured: true, sourceIds: [], preferredSourceId: "" },
    });

    await expect(writeDisplayMirrorHoldSnapshot(
      db,
      "church",
      "out_tv2",
      "projector",
      {
        id: "projector",
        type: "projector",
        info: { name: "Delayed older frame" },
        capturedAt: 1000,
      },
    )).resolves.toBe(true);
    expect(values.get(path)).toMatchObject({
      out_tv2: { followingSnapshot: newerSnapshot },
    });
  });

  it("restores a held frame if mirror settings change during the write", async () => {
    values.set(path, {
      out_tv2: { type: "projector", followingOutputId: "projector", followingSnapshot: null },
    });
    values.set("churches/church/data/displayMirrorSettings", {
      out_tv2: { configured: true, sourceIds: [], preferredSourceId: "" },
    });
    mockRunTransaction.mockImplementationOnce(async (target, updateFn) => {
      const current = values.get(target.path) ?? null;
      const next = updateFn(current);
      values.set(target.path, next);
      values.set("churches/church/data/displayMirrorSettings", mirrorSettings);
      return { committed: true, snapshot: { val: () => next } };
    });

    await expect(
      writeDisplayMirrorHoldSnapshot(db, "church", "out_tv2", "projector", {
        id: "projector",
        type: "projector",
        info: { name: "Held frame" },
        prevInfo: { name: "Previous" },
      }),
    ).resolves.toBe(false);
    expect(values.get(path)).toMatchObject({
      out_tv2: { followingOutputId: "projector", followingSnapshot: null },
    });
  });

  it("holds followers before deleting a missing source's remote frame", async () => {
    values.set(path, {
      projector: {
        type: "projector",
        info: { name: "Source live" },
        prevInfo: { name: "Previous" },
      },
      out_tv2: { type: "projector", followingOutputId: "projector" },
    });
    const renderSettings = {
      showClock: false,
      showTimer: true,
      clockFontSize: 76,
      timerFontSize: 92,
      showNextSlide: false,
      showBackground: true,
      transitionDurationMs: 640,
    };
    await expect(clearRemoteOutputAndHoldFollowers(
      db,
      "church",
      "projector",
      renderSettings,
    )).resolves.toBe(true);
    expect(values.get(path)).toMatchObject({
      out_tv2: {
        followingOutputId: "projector",
        followingSnapshot: {
          id: "projector",
          type: "projector",
          info: { name: "Source live" },
          renderSettings,
        },
      },
    });
    expect(values.get(path)).not.toHaveProperty("projector");
  });
});
