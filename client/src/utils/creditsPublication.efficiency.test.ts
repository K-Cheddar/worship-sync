import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import { type Database } from "firebase/database";
import { getCreditDocId, getCreditsDocId, type CreditsInfo, type DBCredit } from "../types";
import { putCreditDoc } from "./dbUtils";
import {
  allocateCreditsPublicationSequence,
  commitCreditsPublication,
  publishCreditsListIfNeeded,
  isCreditsPublicationFresh,
} from "./creditsPublication";
import { readCreditsPublicationSnapshot } from "../store/creditsProjection";

const mockMetrics = {
  attempts: 0,
  reads: 0,
  transactions: 0,
  commits: 0,
  sequenceAllocations: 0,
  metadataChanges: 0,
  listChanges: 0,
};
let mockState: Record<string, unknown> | undefined;
jest.mock("firebase/database", () => ({
  ref: (_db: unknown, path: string) => path,
  get: jest.fn(async () => {
    mockMetrics.reads += 1;
    return { val: () => mockState };
  }),
  runTransaction: jest.fn(async (_ref: unknown, update: (current: unknown) => unknown) => {
    mockMetrics.transactions += 1;
    const next = update(mockState);
    if (next === undefined) return { committed: false, snapshot: { val: () => mockState } };
    const before = mockState as Record<string, unknown> | undefined;
    mockState = next as Record<string, unknown>;
    mockMetrics.commits += 1;
    if (mockState.publicationSequence !== before?.publicationSequence) mockMetrics.sequenceAllocations += 1;
    if (mockState.publishedSequence !== before?.publishedSequence) mockMetrics.metadataChanges += 1;
    if (JSON.stringify(mockState.publishedList) !== JSON.stringify(before?.publishedList)) mockMetrics.listChanges += 1;
    return { committed: true, snapshot: { val: () => mockState } };
  }),
}));

const outline = "service-a";
const indexId = getCreditsDocId(outline);
const rowId = getCreditDocId(outline, "band");
const databases: PouchDB.Database[] = [];
let next = 0;
const database = (label: string) => {
  const db = new PouchDB(`credits-efficiency-${label}-${++next}`);
  databases.push(db);
  return db;
};
const counters = () => ({ ...mockMetrics });
const resetCounters = () => Object.keys(mockMetrics).forEach((key) => {
  mockMetrics[key as keyof typeof mockMetrics] = 0;
});
const visible = (value: unknown) => value as CreditsInfo[];
const attemptPublish = (
  firebase: Database,
  published: CreditsInfo[],
  isFresh: () => Promise<boolean> = async () => true,
) => {
  mockMetrics.attempts += 1;
  return publishCreditsListIfNeeded(firebase, "church", published, () => true, isFresh);
};

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.destroy()));
});

it("measures idle replicas: read-only equality checks replace sequence and metadata writes", async () => {
  const controllerA = database("controller-a");
  const controllerB = database("controller-b");
  const remote = database("couch-winner");
  const index = { _id: indexId, docType: "credits", creditIds: ["band"] };
  const row: DBCredit = {
    _id: rowId, docType: "credit", id: "band", heading: "Band", text: "Original", hidden: false,
  };
  await controllerA.put(index);
  await controllerA.put(row);
  await controllerA.replicate.to(controllerB);
  await controllerA.replicate.to(remote);
  const published: CreditsInfo[] = (await readCreditsPublicationSnapshot(controllerA, outline)).list
    .filter((credit) => !credit.hidden);
  const localReads = [jest.spyOn(controllerA, "allDocs"), jest.spyOn(controllerB, "allDocs")];
  const remoteReads = jest.spyOn(remote, "allDocs");
  const firebase = {} as Database;
  mockState = { publishedList: published, publicationSequence: 4, publishedSequence: 4 };

  // Reproduce the former sequence-first path for two idle controllers receiving
  // three unchanged projection/reconnect attempts each.
  resetCounters();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    mockMetrics.attempts += 1;
    const sequenceA = await allocateCreditsPublicationSequence(firebase, "church", () => true);
    if (sequenceA && await isCreditsPublicationFresh(controllerA, remote, outline, published)) {
      await commitCreditsPublication(firebase, "church", sequenceA, published, () => true);
    }
    mockMetrics.attempts += 1;
    const sequenceB = await allocateCreditsPublicationSequence(firebase, "church", () => true);
    if (sequenceB && await isCreditsPublicationFresh(controllerB, remote, outline, published)) {
      await commitCreditsPublication(firebase, "church", sequenceB, published, () => true);
    }
  }
  const before = counters();
  const beforePouchReads = [localReads[0].mock.calls.length, localReads[1].mock.calls.length, remoteReads.mock.calls.length];

  // The new event-driven path compares the authoritative shared value before
  // allocating a ticket, and reads Pouch only if Firebase is actually stale.
  resetCounters();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await attemptPublish(firebase, published,
      () => isCreditsPublicationFresh(controllerA, remote, outline, published));
    await attemptPublish(firebase, published,
      () => isCreditsPublicationFresh(controllerB, remote, outline, published));
  }
  const after = counters();
  const afterPouchReads = [localReads[0].mock.calls.length, localReads[1].mock.calls.length, remoteReads.mock.calls.length];

  expect(before).toEqual({
    attempts: 6, reads: 0, transactions: 12, commits: 12, sequenceAllocations: 6,
    metadataChanges: 6, listChanges: 0,
  });
  expect(after).toEqual({
    attempts: 6, reads: 6, transactions: 0, commits: 0, sequenceAllocations: 0,
    metadataChanges: 0, listChanges: 0,
  });
  expect(beforePouchReads).toEqual([12, 12, 12]);
  expect(afterPouchReads).toEqual(beforePouchReads);
  expect(visible(mockState.publishedList)).toEqual(published);
});

it("corrects outdated Firebase content after reconnect and automatically publishes a saved visible edit", async () => {
  const local = database("reconnect-local");
  const remote = database("reconnect-remote");
  await local.put({ _id: indexId, docType: "credits", creditIds: ["band"] });
  await local.put({ _id: rowId, docType: "credit", id: "band", heading: "Band", text: "Current", hidden: false });
  await local.replicate.to(remote);
  const firebase = {} as Database;
  mockState = { publishedList: [{ id: "band", heading: "Band", text: "Stale", hidden: false }], publicationSequence: 7, publishedSequence: 7 };
  const published: CreditsInfo[] = (await readCreditsPublicationSnapshot(local, outline)).list
    .filter((credit) => !credit.hidden);
  resetCounters();

  await attemptPublish(firebase, published,
    () => isCreditsPublicationFresh(local, remote, outline, published));

  expect(counters()).toEqual({
    attempts: 1, reads: 1, transactions: 2, commits: 2, sequenceAllocations: 1,
    metadataChanges: 1, listChanges: 1,
  });
  expect(mockState.publishedList).toEqual(published);

  const current = await local.get<DBCredit>(rowId);
  await putCreditDoc(local, outline, { id: "band", text: "Automatically saved" }, { baseline: current });
  await local.replicate.to(remote);
  const saved: CreditsInfo[] = (await readCreditsPublicationSnapshot(local, outline)).list
    .filter((credit) => !credit.hidden);
  resetCounters();
  await attemptPublish(firebase, saved,
    () => isCreditsPublicationFresh(local, remote, outline, saved));

  expect(mockState.publishedList).toEqual(saved);
  expect(counters()).toEqual({
    attempts: 1, reads: 1, transactions: 2, commits: 2, sequenceAllocations: 1,
    metadataChanges: 1, listChanges: 1,
  });
});

it("uses a new ticket when a matching list has an outstanding publication sequence", async () => {
  const firebase = {} as Database;
  const published: CreditsInfo[] = [{ id: "band", heading: "Band", text: "Current", hidden: false }];
  mockState = { publishedList: published, publicationSequence: 8, publishedSequence: 7 };
  resetCounters();

  await attemptPublish(firebase, published);

  expect(counters()).toEqual({
    attempts: 1, reads: 1, transactions: 2, commits: 2, sequenceAllocations: 1,
    metadataChanges: 1, listChanges: 0,
  });
  expect(mockState).toEqual({
    publishedList: published, publicationSequence: 9, publishedSequence: 9,
  });
});
