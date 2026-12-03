import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import { getCreditDocId, getCreditsDocId, type DBCredit } from "../types";
import { putCreditDoc } from "./dbUtils";
import {
  beginContentDatabaseSession,
  getLiveContentReplicationFence,
  isLiveContentReplicationFenceCurrent,
  hasSuccessfulLiveContentReplication,
} from "./contentReplicationActivity";
import {
  getFirebaseWriteSessionRevision,
  notifyFirebaseWriteSessionChanged,
} from "./firebaseWriteSession";
import {
  creditsPublicationSequenceTransactionValue,
  creditsPublicationTransactionValue,
  isCreditsPublicationFresh,
} from "./creditsPublication";
import { readCreditsPublicationSnapshot } from "../store/creditsProjection";

const outline = "service-a";
const indexId = getCreditsDocId(outline);
const rowId = getCreditDocId(outline, "band");
const databases: PouchDB.Database[] = [];
let nextDb = 0;

const database = (prefix = "credits-publication") => {
  const db = new PouchDB(`${prefix}-${++nextDb}`);
  databases.push(db);
  return db;
};

async function seed(db: PouchDB.Database, text = "Original") {
  await db.put({ _id: indexId, docType: "credits", creditIds: ["band"] });
  await db.put({
    _id: rowId,
    docType: "credit",
    id: "band",
    heading: "Band",
    text,
    hidden: false,
  });
}

afterEach(async () => {
  for (const db of new Map(databases.splice(0).map((item) => [item.name, item])).values()) {
    await db.destroy();
  }
});

it("publishes only when the projected list matches both current PouchDB winners", async () => {
  const local = database();
  const remote = database();
  await seed(local);
  await local.replicate.to(remote);
  const snapshot = await readCreditsPublicationSnapshot(local, outline);
  const original = snapshot.list.filter((credit) => !credit.hidden);
  expect(await isCreditsPublicationFresh(local, remote, outline, original)).toBe(true);

  const row = await remote.get<DBCredit>(rowId);
  await putCreditDoc(remote, outline, { id: "band", text: "Controller B" }, { baseline: row });
  const current = await readCreditsPublicationSnapshot(remote, outline);
  const published = current.list.filter((credit) => !credit.hidden);
  expect(await isCreditsPublicationFresh(local, remote, outline, original)).toBe(false);
  expect(published[0].text).toBe("Controller B");

  await local.sync(remote);
  expect(await isCreditsPublicationFresh(local, remote, outline, original)).toBe(false);
});

it("orders publications across independent Controllers when an older verified snapshot commits late", async () => {
  const controllerA = database("credits-controller-a");
  const controllerB = database("credits-controller-b");
  const remote = database("credits-shared-remote");
  await seed(controllerA);
  await controllerA.replicate.to(controllerB);
  await controllerA.replicate.to(remote);

  const original = (await readCreditsPublicationSnapshot(controllerA, outline)).list
    .filter((credit) => !credit.hidden);
  let firebaseState: unknown;
  const allocate = () => {
    const next = creditsPublicationSequenceTransactionValue(firebaseState, () => true);
    expect(next).toBeDefined();
    firebaseState = next;
    return (next as { publicationSequence: number }).publicationSequence;
  };
  const commit = (sequence: number, published: typeof original) => {
    const next = creditsPublicationTransactionValue(firebaseState, published, sequence, () => true);
    firebaseState = next ?? firebaseState;
    return next !== undefined;
  };

  // Controller A validates and reserves its turn, then pauses before RTDB commit.
  const sequenceA = allocate();
  expect(await isCreditsPublicationFresh(controllerA, remote, outline, original)).toBe(true);

  // Controller B saves and replicates a newer value, then publishes and wins.
  const rowB = await controllerB.get<DBCredit>(rowId);
  await putCreditDoc(controllerB, outline, { id: "band", text: "Controller B" }, { baseline: rowB });
  await controllerB.replicate.to(remote);
  const newer = (await readCreditsPublicationSnapshot(controllerB, outline)).list
    .filter((credit) => !credit.hidden);
  const sequenceB = allocate();
  expect(sequenceB).toBeGreaterThan(sequenceA);
  expect(await isCreditsPublicationFresh(controllerB, remote, outline, newer)).toBe(true);
  expect(commit(sequenceB, newer)).toBe(true);

  // A's earlier freshness check was true, but its lower sequence cannot overwrite B.
  expect(commit(sequenceA, original)).toBe(false);
  expect((firebaseState as { publishedList: typeof original }).publishedList[0].text)
    .toBe("Controller B");
  await controllerA.sync(remote);
  expect(await isCreditsPublicationFresh(controllerA, remote, outline, newer)).toBe(true);
});

it("allows matching empty and deleted indexes, and reserves a sequence for a clear", async () => {
  const local = database("credits-empty-local");
  const remote = database("credits-empty-remote");
  await local.put({ _id: indexId, docType: "credits", creditIds: [] });
  await local.replicate.to(remote);
  expect(await isCreditsPublicationFresh(local, remote, outline, [])).toBe(true);

  const sequence = creditsPublicationSequenceTransactionValue(undefined, () => true);
  expect(sequence).toEqual({ publicationSequence: 1 });
  expect(creditsPublicationTransactionValue(sequence, [], 1, () => true)).toEqual({
    publicationSequence: 1,
    publishedList: [],
    publishedSequence: 1,
  });

  await local.remove(await local.get(indexId));
  await local.replicate.to(remote);
  expect(await isCreditsPublicationFresh(local, remote, outline, [])).toBe(true);
});

it("rejects a Firebase transaction callback retained across disconnect and synchronization", () => {
  const session = beginContentDatabaseSession("credits-publication-reconnect");
  session.markLiveReplicationComplete();
  const fence = getLiveContentReplicationFence("credits-publication-reconnect", session.token)!;
  const published = [{ id: "band", heading: "Band", text: "Old" }];
  const update = (current: unknown) => creditsPublicationTransactionValue(
    current,
    published,
    1,
    () => isLiveContentReplicationFenceCurrent("credits-publication-reconnect", fence),
  );
  expect(update(undefined)).toEqual({ publishedList: published, publishedSequence: 1 });

  session.invalidateLiveReplication();
  session.markLiveReplicationComplete();
  expect(update({ publishedSequence: 1 })).toBeUndefined();
  session.release();
});

it("fences a credits write across Firebase reconnect while preserving CouchDB readiness", () => {
  const databaseName = "credits-firebase-session-reconnect";
  const session = beginContentDatabaseSession(databaseName);
  session.markLiveReplicationComplete();
  const couchFence = getLiveContentReplicationFence(databaseName, session.token)!;
  let activeOutline = "service-a";
  const oldOutline = activeOutline;
  const oldFirebaseRevision = getFirebaseWriteSessionRevision();
  const oldIsCurrent = () => activeOutline === oldOutline &&
    getFirebaseWriteSessionRevision() === oldFirebaseRevision &&
    isLiveContentReplicationFenceCurrent(databaseName, couchFence);
  const oldList = [{ id: "band", heading: "Band", text: "Old outline" }];

  expect(creditsPublicationSequenceTransactionValue(undefined, oldIsCurrent))
    .toEqual({ publicationSequence: 1 });
  notifyFirebaseWriteSessionChanged(); // disconnect
  notifyFirebaseWriteSessionChanged(); // reconnect

  expect(hasSuccessfulLiveContentReplication(databaseName, session.token)).toBe(true);
  expect(isLiveContentReplicationFenceCurrent(databaseName, couchFence)).toBe(true);
  expect(creditsPublicationTransactionValue({ publicationSequence: 1 }, oldList, 1, oldIsCurrent))
    .toBeUndefined();

  activeOutline = "service-b";
  const newFirebaseRevision = getFirebaseWriteSessionRevision();
  const newList = [{ id: "praise", heading: "Praise", text: "New outline" }];
  const newIsCurrent = () => activeOutline === "service-b" &&
    getFirebaseWriteSessionRevision() === newFirebaseRevision &&
    isLiveContentReplicationFenceCurrent(databaseName, couchFence);
  const freshTicket = creditsPublicationSequenceTransactionValue({ publicationSequence: 1 }, newIsCurrent);
  expect(freshTicket).toEqual({ publicationSequence: 2 });
  expect(creditsPublicationTransactionValue(freshTicket, newList, 2, newIsCurrent))
    .toMatchObject({ publishedSequence: 2, publishedList: newList });
  session.release();
});

it("invalidates a queued publication when its outline, session, or permission owner changes", () => {
  let outlineId: string | undefined = "service-a";
  let authorityRevision = 1;
  let sessionCurrent = true;
  const capturedOutline = outlineId;
  const capturedAuthority = authorityRevision;
  const published = [{ id: "band", heading: "Band", text: "Old" }];
  const isCurrent = () => outlineId === capturedOutline &&
    authorityRevision === capturedAuthority && sessionCurrent;

  expect(creditsPublicationSequenceTransactionValue(undefined, isCurrent))
    .toEqual({ publicationSequence: 1 });
  expect(creditsPublicationTransactionValue(undefined, published, 1, isCurrent))
    .toEqual({ publishedList: published, publishedSequence: 1 });
  outlineId = "service-b";
  expect(creditsPublicationSequenceTransactionValue(undefined, isCurrent)).toBeUndefined();
  expect(creditsPublicationTransactionValue(undefined, published, 1, isCurrent)).toBeUndefined();
  outlineId = capturedOutline;
  authorityRevision += 1;
  expect(creditsPublicationTransactionValue(undefined, published, 1, isCurrent)).toBeUndefined();
  authorityRevision = capturedAuthority;
  sessionCurrent = false;
  expect(creditsPublicationTransactionValue(undefined, published, 1, isCurrent)).toBeUndefined();
});
