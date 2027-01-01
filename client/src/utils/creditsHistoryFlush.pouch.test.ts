import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import type { AppDispatch, RootState } from "../store/store";
import {
  getCreditDocId,
  getCreditHistoryDocId,
  type DBCredit,
} from "../types";
import { flushCreditsHistoryFromSavedRow } from "./creditsHistoryFlush";

const databases: PouchDB.Database[] = [];
let nextDatabase = 0;
const database = () => {
  const db = new PouchDB(`credit-history-flush-${++nextDatabase}`);
  databases.push(db);
  return db;
};

afterEach(async () => {
  for (const db of new Map(databases.splice(0).map((item) => [item.name, item])).values()) {
    await db.destroy();
  }
});

const savedRow = (outlineId: string, overrides: Partial<DBCredit> = {}): DBCredit => ({
  _id: getCreditDocId(outlineId, "credit-1"),
  outlineId,
  id: "credit-1",
  heading: "Band",
  text: "Alto\nTenor",
  hidden: false,
  ...overrides,
});

it("persists history from the committed row even when Redux currently selects another outline", async () => {
  const db = database();
  let history: Record<string, string[]> = {};
  const getState = () => ({
    undoable: { present: { credits: { creditsHistory: history, list: [] } } },
  }) as unknown as RootState;
  const dispatch = ((action: { payload: Record<string, string[]> }) => {
    history = action.payload;
  }) as AppDispatch;

  await flushCreditsHistoryFromSavedRow(
    dispatch,
    getState,
    db,
    "outline-a",
    savedRow("outline-a"),
  );

  const saved = await db.get<{ lines: string[] }>(getCreditHistoryDocId("Band"));
  expect(saved.lines).toEqual(["Alto", "Tenor"]);
  expect(history).toEqual({ Band: ["Alto", "Tenor"] });
});

it("deduplicates repeat history flushes from the same saved row", async () => {
  const db = database();
  let history: Record<string, string[]> = {};
  const getState = () => ({
    undoable: { present: { credits: { creditsHistory: history, list: [] } } },
  }) as unknown as RootState;
  const dispatch = ((action: { payload: Record<string, string[]> }) => {
    history = action.payload;
  }) as AppDispatch;

  await flushCreditsHistoryFromSavedRow(dispatch, getState, db, "outline-a", savedRow("outline-a"));
  const before = (await db.info()).update_seq;
  await flushCreditsHistoryFromSavedRow(dispatch, getState, db, "outline-a", savedRow("outline-a"));

  expect((await db.get<{ lines: string[] }>(getCreditHistoryDocId("Band"))).lines)
    .toEqual(["Alto", "Tenor"]);
  expect((await db.info()).update_seq).toBe(before);
});

it("trims and deduplicates completed multiline credit values", async () => {
  const db = database();
  let history: Record<string, string[]> = {};
  const getState = () => ({
    undoable: { present: { credits: { creditsHistory: history, list: [] } } },
  }) as unknown as RootState;
  const dispatch = ((action: { payload: Record<string, string[]> }) => {
    history = action.payload;
  }) as AppDispatch;

  await flushCreditsHistoryFromSavedRow(
    dispatch,
    getState,
    db,
    "outline-a",
    savedRow("outline-a", {
      heading: "  Band  ",
      text: " Alice \n\nBob\n Alice \n  ",
    }),
  );

  expect(history).toEqual({ Band: ["Alice", "Bob"] });
  expect((await db.get<{ lines: string[] }>(getCreditHistoryDocId("Band"))).lines)
    .toEqual(["Alice", "Bob"]);
});

it("skips hidden, wrong-outline, and retired-session rows", async () => {
  const db = database();
  let history: Record<string, string[]> = {};
  const getState = () => ({
    undoable: { present: { credits: { creditsHistory: history, list: [] } } },
  }) as unknown as RootState;
  const dispatch = ((action: { payload: Record<string, string[]> }) => {
    history = action.payload;
  }) as AppDispatch;
  const retiredSessionCanCommit = () => false;

  await flushCreditsHistoryFromSavedRow(
    dispatch, getState, db, "outline-a", savedRow("outline-a", { hidden: true }),
  );
  await flushCreditsHistoryFromSavedRow(dispatch, getState, db, "outline-b", savedRow("outline-a"));
  await flushCreditsHistoryFromSavedRow(
    dispatch, getState, db, "outline-a", savedRow("outline-a"), retiredSessionCanCommit,
  );

  expect(history).toEqual({});
  expect((await db.info()).update_seq).toBe(0);
  await expect(db.get(getCreditHistoryDocId("Band"))).rejects.toMatchObject({ status: 404 });
});
