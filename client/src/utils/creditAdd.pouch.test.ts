import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import type { DBCredit } from "../types";
import { getCreditDocId, getCreditsDocId } from "../types";
import { persistStarterCreditRows } from "./dbUtils";
import {
  getCreditAddRequest,
  getOrCreateCreditAddRequest,
  persistCreditAddRequest,
} from "./creditAdd";

const databases: PouchDB.Database[] = [];
const database = () => {
  const db = new PouchDB(`credit-add-${Date.now()}-${Math.random()}`);
  databases.push(db);
  return db;
};

const requestFor = (
  db: PouchDB.Database,
  session: symbol | null = Symbol("session"),
  outline = "service-a",
) => getOrCreateCreditAddRequest(db, session, outline, [], "", () => "new-row");

afterEach(async () => {
  for (const db of new Map(databases.splice(0).map(db => [db.name, db])).values()) {
    await db.destroy();
  }
});

it("adopts a row and index after their successful writes lose their acknowledgments", async () => {
  const db = database();
  let loseRowResponse = true;
  let loseIndexResponse = true;
  const wrapped = {
    name: db.name,
    get: db.get.bind(db),
    put: async (doc: DBCredit | { _id: string; creditIds: string[]; [key: string]: unknown }) => {
      const result = await db.put(doc as never);
      if (doc._id === getCreditDocId("service-a", "new-row") && loseRowResponse) {
        loseRowResponse = false;
        throw new Error("row acknowledgment lost");
      }
      if (doc._id === getCreditsDocId("service-a") && loseIndexResponse) {
        loseIndexResponse = false;
        throw new Error("index acknowledgment lost");
      }
      return result;
    },
  } as unknown as PouchDB.Database;
  const session = Symbol("session");
  const request = requestFor(wrapped, session);
  const canCommit = () => true;

  await expect(persistCreditAddRequest(request, canCommit)).rejects.toThrow("index acknowledgment lost");
  expect(request.status).toBe("failed");
  const retry = getOrCreateCreditAddRequest(wrapped, session, "service-a", [], "", () => "different-id");
  expect(retry).toBe(request);

  const result = await persistCreditAddRequest(retry, canCommit);
  expect(result?.doc._rev).toBeDefined();
  expect((await db.get<DBCredit>(getCreditDocId("service-a", "new-row"))).id).toBe("new-row");
  expect((await db.get<{ creditIds: string[] }>(getCreditsDocId("service-a"))).creditIds).toEqual(["new-row"]);
  expect(request.status).toBe("added");
  expect(await db.info().then(info => info.doc_count)).toBe(2);
});

it("keeps a saved row pending when the index write fails, then retries membership without duplicating the row", async () => {
  const db = database();
  let failIndex = true;
  const wrapped = {
    name: db.name,
    get: db.get.bind(db),
    put: async (doc: DBCredit | { _id: string; creditIds: string[]; [key: string]: unknown }) => {
      if (doc._id === getCreditsDocId("service-a") && failIndex) {
        failIndex = false;
        throw new Error("index unavailable");
      }
      return db.put(doc as never);
    },
  } as unknown as PouchDB.Database;
  const session = Symbol("session");
  const request = requestFor(wrapped, session);

  await expect(persistCreditAddRequest(request, () => true)).rejects.toThrow("index unavailable");
  expect(await db.get(getCreditDocId("service-a", "new-row"))).toBeDefined();
  expect(getCreditAddRequest(wrapped, session, "service-a")).toBe(request);

  const result = await persistCreditAddRequest(request, () => true);
  expect(result?.index?.creditIds).toEqual(["new-row"]);
  expect(await db.info().then(info => info.doc_count)).toBe(2);
});

it("rebases an Add Credit retry on the current outline order and keeps peer membership", async () => {
  const db = database();
  await db.put({
    _id: getCreditsDocId("service-a"), outlineId: "service-a", creditIds: ["a", "b"], docType: "credits",
  });
  let failIndex = true;
  const wrapped = {
    name: db.name,
    get: db.get.bind(db),
    put: async (doc: DBCredit | { _id: string; creditIds: string[]; [key: string]: unknown }) => {
      if (doc._id === getCreditsDocId("service-a") && failIndex) {
        failIndex = false;
        throw new Error("index unavailable");
      }
      return db.put(doc as never);
    },
  } as unknown as PouchDB.Database;
  const request = getOrCreateCreditAddRequest(wrapped, Symbol("session"), "service-a", ["a", "b"], "a", () => "new-row");

  await expect(persistCreditAddRequest(request, () => true)).rejects.toThrow("index unavailable");
  const current = await db.get<{ _id: string; creditIds: string[] }>(getCreditsDocId("service-a"));
  await db.put({ ...current, creditIds: ["b", "a", "peer"] });
  const result = await persistCreditAddRequest(request, () => true, () => ["b", "a", "peer"]);

  expect(result?.index?.creditIds).toEqual(["b", "a", "new-row", "peer"]);
  expect((await db.get<{ creditIds: string[] }>(getCreditsDocId("service-a"))).creditIds)
    .toEqual(["b", "a", "new-row", "peer"]);
});

it("refuses to adopt a row whose stored owner does not match its deterministic ID", async () => {
  const db = database();
  const request = requestFor(db);
  await db.put({
    _id: getCreditDocId("service-a", "new-row"), outlineId: "service-b", id: "new-row",
    heading: "Other outline", text: "", docType: "credit",
  });

  await expect(persistCreditAddRequest(request, () => true)).rejects.toThrow();
  await expect(db.get(getCreditsDocId("service-a"))).rejects.toMatchObject({ status: 404 });
});

it("rejects a wrong-owner starter row created between the membership read and bulk write", async () => {
  const db = database();
  let injected = false;
  const wrapped = {
    name: db.name,
    get: db.get.bind(db),
    allDocs: async (options: PouchDB.Core.AllDocsWithKeyOptions) => {
      const result = await db.allDocs(options);
      if (!injected) {
        injected = true;
        await db.put({
          _id: getCreditDocId("service-a", "starter"),
          outlineId: "service-b",
          id: "starter",
          heading: "Other outline",
          text: "",
          docType: "credit",
        });
      }
      return result;
    },
    bulkDocs: db.bulkDocs.bind(db),
  } as unknown as PouchDB.Database;

  await expect(
    persistStarterCreditRows(wrapped, "service-a", [{ id: "starter", heading: "Starter", text: "" }], () => true),
  ).rejects.toThrow("different document or outline");
  expect(await db.get<DBCredit>(getCreditDocId("service-a", "starter"))).toMatchObject({
    outlineId: "service-b",
    heading: "Other outline",
  });
});

it("reuses one intent only for the same database, session, and outline", async () => {
  const db = database();
  const otherDb = database();
  const session = Symbol("session");
  const request = requestFor(db, session);

  expect(requestFor(db, session)).toBe(request);
  expect(getCreditAddRequest(db, session, "service-a")).toBe(request);
  expect(requestFor(db, Symbol("new session"))).not.toBe(request);
  expect(requestFor(db, session, "service-b")).not.toBe(request);
  expect(requestFor(otherDb, session)).not.toBe(request);
});
