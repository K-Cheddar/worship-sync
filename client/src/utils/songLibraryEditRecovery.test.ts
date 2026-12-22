import "fake-indexeddb/auto";
import type { DBItem, ItemContentOwner } from "../types";
import {
  clearSongLibraryEditRecoveriesForTests,
  createSongLibraryEditRecoveryId,
  deleteSongLibraryEditRecovery,
  listSongLibraryEditRecoveries,
  listSongLibraryEditRecoveriesForOwner,
  putSongLibraryEditRecovery,
} from "./songLibraryEditRecovery";

if (typeof globalThis.structuredClone !== "function") {
  globalThis.structuredClone = ((value: unknown) => JSON.parse(JSON.stringify(value))) as typeof globalThis.structuredClone;
}

const ownerA: ItemContentOwner = {
  scopeId: "scope-a",
  databaseKey: "church-db-a",
  churchId: "church-a",
  accountId: "account-a",
};
const ownerB: ItemContentOwner = { ...ownerA, accountId: "account-b" };

const song = (id = "song-a", revision = "2-local") => ({
  _id: id,
  _rev: revision,
  type: "song",
  name: "Test song",
  selectedArrangement: 0,
  arrangements: [{
    id: "arrangement-a",
    name: "Master",
    formattedLyrics: [],
    songOrder: [],
    slides: [],
  }],
  slides: [],
  shouldSendTo: { projector: true, monitor: true, stream: true },
} as unknown as DBItem);

const draft = (id: string, owner = ownerA, itemId = "song-a") => ({
  id,
  owner,
  itemId,
  baselineSong: song(itemId),
  arrangements: song(itemId).arrangements,
  editingArrangementId: "arrangement-a",
  defaultArrangementId: "arrangement-a",
  revision: 0,
  updatedAt: new Date(0).toISOString(),
});

describe("song library edit recovery", () => {
  beforeEach(async () => {
    await clearSongLibraryEditRecoveriesForTests();
  });

  it("keeps independent editor operations and owner boundaries", async () => {
    const idA = createSongLibraryEditRecoveryId(ownerA, "song-a");
    const idB = createSongLibraryEditRecoveryId(ownerA, "song-a");
    await expect(putSongLibraryEditRecovery(draft(idA), 0)).resolves.toMatchObject({ revision: 1 });
    await expect(putSongLibraryEditRecovery(draft(idB), 0)).resolves.toMatchObject({ revision: 1 });
    await expect(listSongLibraryEditRecoveries(ownerA, "song-a")).resolves.toHaveLength(2);
    await expect(listSongLibraryEditRecoveries(ownerB, "song-a")).resolves.toHaveLength(0);
    await expect(deleteSongLibraryEditRecovery(idA, ownerB, 1)).resolves.toBe(false);
    await expect(listSongLibraryEditRecoveries(ownerA, "song-a")).resolves.toHaveLength(2);
  });

  it("recovers a local edit after the recovery module is reloaded for an app restart", async () => {
    const id = createSongLibraryEditRecoveryId(ownerA, "song-a");
    const saved = await putSongLibraryEditRecovery(draft(id, ownerA), 0);
    expect(saved?.revision).toBe(1);

    let reopenedRecovery!: typeof import("./songLibraryEditRecovery");
    jest.isolateModules(() => {
      reopenedRecovery = require("./songLibraryEditRecovery") as typeof import("./songLibraryEditRecovery");
    });

    await expect(reopenedRecovery.listSongLibraryEditRecoveries(ownerA, "song-a")).resolves.toEqual([
      expect.objectContaining({ id, revision: 1, baselineSong: expect.objectContaining({ _id: "song-a", _rev: "2-local" }) }),
    ]);
  });

  it("rejects a stale writer and protects a newer recovery revision from stale delete", async () => {
    const id = createSongLibraryEditRecoveryId(ownerA, "song-a");
    const created = await putSongLibraryEditRecovery(draft(id), 0);
    expect(created?.revision).toBe(1);

    const newer = await putSongLibraryEditRecovery({
      ...draft(id),
      arrangements: [{ ...song().arrangements[0], name: "Updated draft" }],
    }, 1);
    expect(newer?.revision).toBe(2);

    await expect(putSongLibraryEditRecovery(draft(id), 1)).resolves.toBeNull();
    await expect(deleteSongLibraryEditRecovery(id, ownerA, 1)).resolves.toBe(false);
    await expect(listSongLibraryEditRecoveries(ownerA, "song-a")).resolves.toEqual([
      expect.objectContaining({ revision: 2, arrangements: [expect.objectContaining({ name: "Updated draft" })] }),
    ]);
    await expect(deleteSongLibraryEditRecovery(id, ownerA, 2)).resolves.toBe(true);
  });

  it("does not return a different song's draft for the same church owner", async () => {
    const recoveryId = createSongLibraryEditRecoveryId(ownerA, "song-a");
    await putSongLibraryEditRecovery(draft(recoveryId, ownerA, "song-a"), 0);
    await expect(listSongLibraryEditRecoveries(ownerA, "song-b")).resolves.toEqual([]);
  });

  it("discovers only recoveries owned by the current account, church, and database", async () => {
    const ownerAId = createSongLibraryEditRecoveryId(ownerA, "song-a");
    const ownerBId = createSongLibraryEditRecoveryId(ownerB, "song-b");
    const otherChurchId = createSongLibraryEditRecoveryId({ ...ownerA, churchId: "church-b" }, "song-c");
    await putSongLibraryEditRecovery(draft(ownerAId, ownerA, "song-a"), 0);
    await putSongLibraryEditRecovery(draft(ownerBId, ownerB, "song-b"), 0);
    await putSongLibraryEditRecovery(draft(otherChurchId, { ...ownerA, churchId: "church-b" }, "song-c"), 0);

    await expect(listSongLibraryEditRecoveriesForOwner(ownerA)).resolves.toEqual([
      expect.objectContaining({ id: ownerAId, itemId: "song-a" }),
    ]);
  });
});
