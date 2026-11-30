import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import { getCreditDocId, getCreditsDocId, type DBCredit } from "../types";
import { putCreditDoc } from "./dbUtils";
import {
  beginContentDatabaseSession,
  getLiveContentReplicationFence,
  isLiveContentReplicationFenceCurrent,
} from "./contentReplicationActivity";
import {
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
  expect(await isCreditsPublicationFresh(
    local,
    remote,
    outline,
    snapshot.list.filter((credit) => !credit.hidden),
  )).toBe(true);

  const row = await remote.get<DBCredit>(rowId);
  await putCreditDoc(remote, outline, { id: "band", text: "Controller B" }, { baseline: row });
  const current = await readCreditsPublicationSnapshot(remote, outline);
  const published = current.list.filter((credit) => !credit.hidden);
  const staleTransactionValue = async () => {
    if (!await isCreditsPublicationFresh(
      local,
      remote,
      outline,
      snapshot.list.filter((credit) => !credit.hidden),
    )) return undefined;
    return creditsPublicationTransactionValue(published, snapshot.list.filter((credit) => !credit.hidden), () => true);
  };

  expect(await staleTransactionValue()).toBeUndefined();
  expect(published[0].text).toBe("Controller B");

  await local.sync(remote);
  expect(await isCreditsPublicationFresh(
    local,
    remote,
    outline,
    snapshot.list.filter((credit) => !credit.hidden),
  )).toBe(false);
});

it("allows matching empty and deleted indexes, and makes repeated idle publications no-ops", async () => {
  const local = database("credits-empty-local");
  const remote = database("credits-empty-remote");
  await local.put({ _id: indexId, docType: "credits", creditIds: [] });
  await local.replicate.to(remote);
  expect(await isCreditsPublicationFresh(local, remote, outline, [])).toBe(true);
  expect(creditsPublicationTransactionValue([], [], () => true)).toBeUndefined();

  await local.remove(await local.get(indexId));
  await local.replicate.to(remote);
  const deletedSnapshot = await readCreditsPublicationSnapshot(local, outline);
  expect(deletedSnapshot.list).toEqual([]);
  expect(await isCreditsPublicationFresh(local, remote, outline, [])).toBe(true);
  expect(creditsPublicationTransactionValue([], [], () => true)).toBeUndefined();
});

it("rejects a Firebase transaction callback retained across disconnect and synchronization", () => {
  const session = beginContentDatabaseSession("credits-publication-reconnect");
  session.markLiveReplicationComplete();
  const fence = getLiveContentReplicationFence("credits-publication-reconnect", session.token)!;
  const published = [{ id: "band", heading: "Band", text: "Old" }];
  const update = (current: unknown) => creditsPublicationTransactionValue(
    current,
    published,
    () => isLiveContentReplicationFenceCurrent("credits-publication-reconnect", fence),
  );
  expect(update(undefined)).toEqual(published);

  session.invalidateLiveReplication();
  session.markLiveReplicationComplete();
  expect(update([{ id: "band", heading: "Band", text: "New" }])).toBeUndefined();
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

  expect(creditsPublicationTransactionValue(undefined, published, isCurrent)).toEqual(published);
  outlineId = "service-b";
  expect(creditsPublicationTransactionValue(undefined, published, isCurrent)).toBeUndefined();
  outlineId = capturedOutline;
  authorityRevision += 1;
  expect(creditsPublicationTransactionValue(undefined, published, isCurrent)).toBeUndefined();
  authorityRevision = capturedAuthority;
  sessionCurrent = false;
  expect(creditsPublicationTransactionValue(undefined, published, isCurrent)).toBeUndefined();
});
