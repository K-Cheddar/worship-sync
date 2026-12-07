import type { Database } from "firebase/database";
import type { DisplayOutput } from "./displayOutputs";
import { writeActiveDisplayMirrorRelation } from "./displayMirrorRelationWriter";

const values = new Map<string, unknown>();
const mockRunTransaction = jest.fn();

jest.mock("firebase/database", () => ({
  ref: (_db: unknown, path: string) => ({ path }),
  runTransaction: (...args: unknown[]) => mockRunTransaction(...args),
}));

const db = {} as Database;
const outputs: DisplayOutput[] = [
  { id: "projector", type: "projector", name: "Projector", order: 0, enabled: true },
  { id: "out_tvs", type: "projector", name: "TVs", order: 1, enabled: true },
  { id: "out_tv2", type: "projector", name: "TV2", order: 2, enabled: true },
  { id: "monitor", type: "monitor", name: "Monitor", order: 3, enabled: true },
];
const mirrorSettings = {
  out_tv2: {
    configured: true,
    sourceIds: ["projector", "out_tvs"],
    preferredSourceId: "projector",
  },
};

beforeEach(() => {
  values.clear();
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
  it("updates only relation metadata and preserves staged content", async () => {
    values.set("churches/church/data/presentation/outputs", {
      out_tv2: { type: "projector", info: { name: "TV2 staged" }, followingOutputId: "" },
      projector: { type: "projector", info: { name: "Sermon" }, followingOutputId: "" },
    });

    await expect(
      writeActiveDisplayMirrorRelation(
        db,
        "church",
        "out_tv2",
        "projector",
        outputs,
        mirrorSettings,
      ),
    ).resolves.toBe(true);

    expect(values.get("churches/church/data/presentation/outputs")).toEqual({
      out_tv2: {
        type: "projector",
        info: { name: "TV2 staged" },
        followingOutputId: "projector",
        followingOutputName: "Projector",
        followingSnapshot: null,
      },
      projector: { type: "projector", info: { name: "Sermon" }, followingOutputId: "" },
    });
  });

  it("rejects self, cross-type, disabled, and unconfigured sources before writing", async () => {
    for (const [destinationId, sourceId, config] of [
      ["out_tv2", "out_tv2", mirrorSettings],
      ["out_tv2", "monitor", mirrorSettings],
      ["out_tv2", "projector", { out_tv2: { configured: true, sourceIds: [], preferredSourceId: "" } }],
    ] as const) {
      await expect(
        writeActiveDisplayMirrorRelation(
          db,
          "church",
          destinationId,
          sourceId,
          outputs,
          config,
        ),
      ).resolves.toBe(false);
    }
    await expect(
      writeActiveDisplayMirrorRelation(
        db,
        "church",
        "out_tv2",
        "projector",
        outputs.map((output) =>
          output.id === "projector" ? { ...output, enabled: false } : output,
        ),
        mirrorSettings,
      ),
    ).resolves.toBe(false);
    expect(mockRunTransaction).not.toHaveBeenCalled();
  });

  it("rejects a chain or cycle that another controller committed first", async () => {
    values.set("churches/church/data/presentation/outputs", {
      out_tvs: { type: "projector", followingOutputId: "projector" },
      out_tv2: { type: "projector", followingOutputId: "" },
      projector: { type: "projector", followingOutputId: "" },
    });

    await expect(
      writeActiveDisplayMirrorRelation(
        db,
        "church",
        "projector",
        "out_tvs",
        outputs,
        mirrorSettings,
      ),
    ).resolves.toBe(false);
    expect(values.get("churches/church/data/presentation/outputs")).toMatchObject({
      out_tvs: { followingOutputId: "projector" },
      projector: { followingOutputId: "" },
    });
  });

  it("serializes a stop without touching the destination stage", async () => {
    values.set("churches/church/data/presentation/outputs", {
      out_tv2: { type: "projector", info: { name: "TV2 stage" }, followingOutputId: "projector" },
    });

    await expect(
      writeActiveDisplayMirrorRelation(db, "church", "out_tv2", "", outputs, mirrorSettings),
    ).resolves.toBe(true);
    expect(values.get("churches/church/data/presentation/outputs")).toEqual({
      out_tv2: {
        type: "projector",
        info: { name: "TV2 stage" },
        followingOutputId: "",
        followingOutputName: "",
        followingSnapshot: null,
      },
    });
  });

  it("seeds the staged frame when an older partial remote node has no destination data", async () => {
    await expect(
      writeActiveDisplayMirrorRelation(
        db,
        "church",
        "out_tv2",
        "projector",
        outputs,
        mirrorSettings,
        {
          info: { name: "Current TV2 stage", optional: undefined },
          prevInfo: { name: "Previous TV2 stage", slide: { boxes: undefined } },
        },
      ),
    ).resolves.toBe(true);

    expect(values.get("churches/church/data/presentation/outputs")).toMatchObject({
      out_tv2: {
        type: "projector",
        followingOutputId: "projector",
        stagedInfo: { name: "Current TV2 stage", optional: null },
        stagedPrevInfo: { name: "Previous TV2 stage", slide: { boxes: null } },
      },
    });
  });
});
