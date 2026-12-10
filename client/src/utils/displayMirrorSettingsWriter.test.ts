import type { Database } from "firebase/database";
import type { DisplayOutput } from "./displayOutputs";
import {
  removeDisplayMirrorOutputReferences,
  writeDisplayMirrorSelection,
  writeExplicitEmptyDisplayMirrorSetting,
} from "./displayMirrorSettingsWriter";

const mockValues = new Map<string, unknown>();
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
  { id: "stream", type: "stream", name: "Stream", order: 4, enabled: true },
];
const destination = outputs[2];
beforeEach(() => {
  mockValues.clear();
  mockRunTransaction.mockReset().mockImplementation(async (target, updateFn) => {
    const current = mockValues.get(target.path) ?? null;
    const next = updateFn(current);
    if (next === undefined) {
      return { committed: false, snapshot: { val: () => current } };
    }
    mockValues.set(target.path, next);
    return { committed: true, snapshot: { val: () => next } };
  });
});

describe("display mirror setting writes", () => {
  it("creates an explicit empty record for a new display", async () => {
    await expect(
      writeExplicitEmptyDisplayMirrorSetting(db, "church", "out_new"),
    ).resolves.toBe(true);
    expect(mockValues.get("churches/church/data/displayMirrorSettings/out_new")).toEqual({
      configured: true,
      sourceIds: [],
      preferredSourceId: "",
    });
  });

  it("reports when an explicit empty record transaction did not commit", async () => {
    mockRunTransaction.mockResolvedValueOnce({
      committed: false,
      snapshot: { val: () => null },
    });
    await expect(
      writeExplicitEmptyDisplayMirrorSetting(db, "church", "out_new"),
    ).resolves.toBe(false);
  });

  it("replaces the saved selection in one transaction", async () => {
    mockValues.set("churches/church/data/displayMirrorSettings/out_tv2", {
      configured: true,
      sourceIds: ["out_tvs", "projector"],
      preferredSourceId: "projector",
    });
    const saved = await writeDisplayMirrorSelection(
      db,
      "church",
      destination,
      "projector",
      outputs,
    );
    expect(saved).toEqual({ configured: true, sourceIds: ["projector"], preferredSourceId: "projector" });
    expect(mockRunTransaction).toHaveBeenCalledTimes(1);
    expect(mockValues.get("churches/church/data/displayMirrorSettings/out_tv2")).toEqual(saved);
  });

  it("writes explicit None transactionally without starting or stopping a relationship", async () => {
    const saved = await writeDisplayMirrorSelection(db, "church", destination, "", outputs);
    expect(saved).toEqual({ configured: true, sourceIds: [], preferredSourceId: "" });
    expect(mockRunTransaction).toHaveBeenCalledTimes(1);
    expect(mockValues.get("churches/church/data/displayMirrorSettings/out_tv2")).toEqual(saved);
  });

  it("allows a cross-profile source only after an explicit settings write", async () => {
    const saved = await writeDisplayMirrorSelection(
      db,
      "church",
      destination,
      "monitor",
      outputs,
    );
    expect(saved).toEqual({
      configured: true,
      sourceIds: ["monitor"],
      preferredSourceId: "monitor",
    });
    await expect(
      writeDisplayMirrorSelection(db, "church", destination, "stream", outputs),
    ).resolves.toBeNull();
  });

  it("cleans a removed source and destination without replacing other settings", async () => {
    mockValues.set("churches/church/data/displayMirrorSettings", {
      out_tv2: { configured: true, sourceIds: ["projector", "out_tvs"], preferredSourceId: "projector" },
      out_tvs: { configured: true, sourceIds: ["out_tv2"], preferredSourceId: "out_tv2" },
    });
    await expect(
      removeDisplayMirrorOutputReferences(db, "church", "projector", outputs.slice(1)),
    ).resolves.toBe(true);
    expect(mockValues.get("churches/church/data/displayMirrorSettings")).toEqual({
      out_tv2: { configured: true, sourceIds: ["out_tvs"], preferredSourceId: "" },
      out_tvs: { configured: true, sourceIds: ["out_tv2"], preferredSourceId: "out_tv2" },
    });
  });
});
