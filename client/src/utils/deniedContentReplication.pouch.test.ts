import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import {
  clearDeniedContentRevisions,
  copyDeniedContentRecoveryState,
  DENIED_CONTENT_REPLICATION_DOC_ID,
  getLocalDeniedContentChangesPage,
  getDeniedContentRecoveryState,
  getLocalDeniedContentLeafRevisions,
  recordDeniedContentRevisions,
} from "./deniedContentReplication";

const databases: PouchDB.Database[] = [];
let nextDatabase = 0;
const openDatabase = () => {
  const database = new PouchDB(`denied-content-recovery-${++nextDatabase}`, { adapter: "idb" });
  databases.push(database);
  return database;
};

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.destroy()));
});

describe("denied content recovery queue with PouchDB 9 IndexedDB", () => {
  it("merges concurrent local-only queue writes from independent instances", async () => {
    const firstInstance = openDatabase();
    const secondInstance = new PouchDB(firstInstance.name, { adapter: "idb" });
    databases.push(secondInstance);

    await Promise.all([
      recordDeniedContentRevisions(firstInstance, [{ documentId: "song-a", revisionId: "1-a" }]),
      recordDeniedContentRevisions(secondInstance, [{ documentId: "song-b", revisionId: "1-b" }]),
    ]);

    expect((await getDeniedContentRecoveryState(firstInstance)).revisions).toEqual([
      { documentId: "song-a", revisionId: "1-a" },
      { documentId: "song-b", revisionId: "1-b" },
    ]);
    expect(await secondInstance.get(DENIED_CONTENT_REPLICATION_DOC_ID)).toMatchObject({
      _id: DENIED_CONTENT_REPLICATION_DOC_ID,
      revisions: expect.arrayContaining([
        { documentId: "song-a", revisionId: "1-a" },
        { documentId: "song-b", revisionId: "1-b" },
      ]),
    });
  });

  it("clears a confirmed revision without removing a concurrent newer revision", async () => {
    const firstInstance = openDatabase();
    const secondInstance = new PouchDB(firstInstance.name, { adapter: "idb" });
    databases.push(secondInstance);
    const older = { documentId: "outline", revisionId: "2-old" };
    const newer = { documentId: "outline", revisionId: "3-new" };
    await recordDeniedContentRevisions(firstInstance, [older]);

    await Promise.all([
      clearDeniedContentRevisions(firstInstance, [older]),
      recordDeniedContentRevisions(secondInstance, [newer]),
    ]);

    expect((await getDeniedContentRecoveryState(firstInstance)).revisions).toEqual([newer]);
  });

  it("keeps recovery metadata local when the content database replicates", async () => {
    const local = openDatabase();
    const remote = openDatabase();
    await recordDeniedContentRevisions(local, [{ documentId: "song", revisionId: "1-leaf" }]);

    await local.replicate.to(remote, { retry: false });

    await expect(remote.get(DENIED_CONTENT_REPLICATION_DOC_ID)).rejects.toMatchObject({ status: 404 });
    expect((await getDeniedContentRecoveryState(local)).revisions).toEqual([
      { documentId: "song", revisionId: "1-leaf" },
    ]);
  });

  it("preserves denied revisions and restarts a bounded audit in a replacement database", async () => {
    const source = openDatabase();
    const replacement = openDatabase();
    await source.put({
      _id: DENIED_CONTENT_REPLICATION_DOC_ID,
      revisions: [{ documentId: "pending-song", revisionId: "4-pending" }],
      documentIds: ["legacy-outline"],
      needsAudit: true,
      auditSince: 51,
    });

    await copyDeniedContentRecoveryState(source, replacement);

    expect(await getDeniedContentRecoveryState(replacement)).toEqual({
      revisions: [{ documentId: "pending-song", revisionId: "4-pending" }],
      legacyDocumentIds: ["legacy-outline"],
      needsAudit: true,
      auditSince: 0,
    });
  });

  it("reads every local conflict leaf and preserves a deletion revision identity", async () => {
    const first = openDatabase();
    const second = openDatabase();
    await first.put({ _id: "conflicted", value: "base" });
    await first.replicate.to(second, { retry: false });
    const firstBase = await first.get("conflicted");
    const secondBase = await second.get("conflicted");
    await first.put({ ...firstBase, value: "first branch" });
    await second.put({ ...secondBase, value: "second branch" });
    await first.replicate.to(second, { retry: false });

    const conflictHead = await second.get("conflicted", { conflicts: true });
    const conflictRevisions = await getLocalDeniedContentLeafRevisions(second, "conflicted");
    expect(conflictHead._conflicts).toHaveLength(1);
    expect(conflictRevisions.map(({ revisionId }) => revisionId).sort()).toEqual(
      [conflictHead._rev, ...conflictHead._conflicts!].sort(),
    );

    await first.put({ _id: "deleted", value: "remove me" });
    const deleted = await first.get("deleted");
    const deletion = await first.remove(deleted);
    expect(await getLocalDeniedContentLeafRevisions(first, "deleted")).toEqual([
      { documentId: "deleted", revisionId: deletion.rev },
    ]);
    await first.replicate.to(second, { retry: false });
    const page = await getLocalDeniedContentChangesPage(second, 0, 50);
    const conflictRow = page.results?.find(({ id }) => id === "conflicted");
    expect(conflictRow?.changes?.map(({ rev }) => rev).sort()).toEqual(
      [conflictHead._rev, ...conflictHead._conflicts!].sort(),
    );
    expect(page.results?.find(({ id }) => id === "deleted")?.changes).toEqual([
      { rev: deletion.rev },
    ]);
  });
});
