const makeDb = (name: string) => ({
  name, get: jest.fn(), put: jest.fn().mockResolvedValue({ rev: "2-saved" }),
});
let mockDb = makeDb("church-A");
const mockPost = jest.fn();
const mockSet = jest.fn();
const mockRunTransaction = jest.fn();
const mockFirebase: { db?: object; churchId: string; writeCapabilities?: { presentation?: boolean } } = { churchId: "A" };
jest.mock("../context/controllerInfo", () => ({
  get globalDb() { return mockDb; },
  get globalBroadcastRef() { return { postMessage: mockPost }; },
}));
jest.mock("../context/globalInfo", () => ({ get globalFireDbInfo() { return mockFirebase; }, globalHostId: "host" }));
jest.mock("firebase/database", () => ({
  ref: (_: unknown, path: string) => path,
  set: (...args: unknown[]) => mockSet(...args),
  runTransaction: (...args: unknown[]) => mockRunTransaction(...args),
}));

const store = jest.requireActual<typeof import("./store")>("./store").default;
const {
  addCredit, initiateCreditsList, retryCreditOrderSave, retryUndoRedoSave,
  setTransitionScene, updateCredit, updateCreditsListFromRemote, updateList,
} =
  jest.requireActual<typeof import("./creditsSlice")>("./creditsSlice");
const { initiateItemLists, selectItemList } = jest.requireActual<typeof import("./itemListsSlice")>("./itemListsSlice");
const { preferencesSlice } = jest.requireActual<typeof import("./preferencesSlice")>("./preferencesSlice");
const { getCreditsDocId } = jest.requireActual<typeof import("../types")>("../types");

const row = (id: string) => ({ id, heading: id, text: "" });
function openOutline(id: string) {
  store.dispatch(selectItemList(id));
  store.dispatch(initiateCreditsList([row("one"), row("two")], { database: mockDb.name, outlineId: id }));
}
beforeEach(() => {
  jest.useFakeTimers();
  mockDb = makeDb("church-A");
  mockFirebase.db = undefined;
  mockFirebase.churchId = "A";
  mockFirebase.writeCapabilities = undefined;
  mockRunTransaction.mockReset();
  store.dispatch({ type: "RESET" });
  store.dispatch(initiateItemLists([{ _id: "a", name: "A" }, { _id: "b", name: "B" }]));
  openOutline("a");
  mockPost.mockClear();
  mockSet.mockClear();
});
afterEach(() => jest.useRealTimers());

it("treats incoming projections and row acknowledgments as read-side updates", async () => {
  mockFirebase.db = {};
  store.dispatch(updateCreditsListFromRemote([row("one"), { ...row("two"), text: "Remote" }]));
  store.dispatch(updateCredit({ id: "one", text: "Locally committed" }));
  await jest.advanceTimersByTimeAsync(1500);
  expect(mockSet).not.toHaveBeenCalled();
  expect(mockDb.put).not.toHaveBeenCalled();
  expect(mockPost).not.toHaveBeenCalled();
});

it("does not broadcast an order already committed by another controller", async () => {
  mockDb.get.mockResolvedValue({ _id: getCreditsDocId("a"), _rev: "2-peer", creditIds: ["two", "one"] });
  store.dispatch(updateList([row("two"), row("one")]));
  await jest.advanceTimersByTimeAsync(1500);
  expect(mockDb.put).not.toHaveBeenCalled();
  expect(mockPost).not.toHaveBeenCalled();
});

it("coalesces an immediate undo and redo while preserving a remotely updated sibling", async () => {
  let saved = { _id: "credits-outline-a-credit-one", _rev: "2-local", ...row("one"), text: "Authored" };
  mockDb.get.mockImplementation(async () => ({ ...saved }));
  mockDb.put.mockImplementation(async doc => {
    saved = { ...doc, _rev: `revision-${mockDb.put.mock.calls.length}` };
    return { rev: saved._rev };
  });
  store.dispatch({ type: "CREDITS_EDITOR_PAGE_READY" });
  await jest.advanceTimersByTimeAsync(100);
  store.dispatch(updateCredit({ id: "one", text: "Authored" }));
  const newerPeer = { ...row("two"), text: "This arrived after the edit" };
  store.dispatch(updateCreditsListFromRemote([{ ...row("one"), text: "Authored" }, newerPeer]));
  store.dispatch({ type: "@@redux-undo/UNDO" });
  store.dispatch({ type: "@@redux-undo/REDO" });
  await jest.advanceTimersByTimeAsync(100);
  expect(mockDb.put).not.toHaveBeenCalled();
  expect(store.getState().undoable.present.credits.undoRedoSaveStatus).toBeUndefined();
  expect(store.getState().undoable.present.credits.list).toContainEqual(newerPeer);
});

it("completes pending membership and ordering edits on their originating outlines", async () => {
  mockDb.get.mockImplementation(async (id: string) => ({ _id: id, _rev: "1-old", creditIds: ["one", "two"] }));
  store.dispatch(updateList([row("two"), row("one")]));
  openOutline("b");
  store.dispatch(addCredit(row("three")));
  await jest.advanceTimersByTimeAsync(1500);
  expect(mockDb.put.mock.calls.map(([doc]) => [doc._id, doc.creditIds])).toEqual([
    [getCreditsDocId("a"), ["two", "one"]], [getCreditsDocId("b"), ["one", "two", "three"]],
  ]);
  expect(mockPost).toHaveBeenCalledTimes(2);
});

it("keeps a failed order intent and rebases its retry on current membership", async () => {
  mockDb.get.mockResolvedValue({ _id: getCreditsDocId("a"), _rev: "1-original", creditIds: ["one", "two"] });
  mockDb.put.mockRejectedValueOnce(new Error("Local storage interrupted"));
  store.dispatch(updateList([row("two"), row("one")]));
  await jest.advanceTimersByTimeAsync(100);
  expect(store.getState().undoable.present.credits.orderSaveFailed).toBe(true);
  mockDb.get.mockResolvedValue({ _id: getCreditsDocId("a"), _rev: "2-remote", creditIds: ["one", "two", "peer"] });
  store.dispatch(retryCreditOrderSave());
  await jest.advanceTimersByTimeAsync(100);
  expect(mockDb.put).toHaveBeenLastCalledWith(expect.objectContaining({ creditIds: ["two", "one", "peer"] }));
  expect(store.getState().undoable.present.credits.orderSaveFailed).toBe(false);
});

it("folds a newer reversal of an uncommitted move without reviving removed rows or moving peer content", async () => {
  let saved = { _id: getCreditsDocId("a"), _rev: "1-original", creditIds: ["one", "two"] };
  mockDb.get.mockImplementation(async () => ({ ...saved }));
  mockDb.put.mockRejectedValueOnce(new Error("Local storage interrupted"));
  store.dispatch(updateList([row("two"), row("one")]));
  await jest.advanceTimersByTimeAsync(100);
  expect(store.getState().undoable.present.credits.orderSaveFailed).toBe(true);

  saved = { ...saved, _rev: "2-peer", creditIds: ["one", "peer"] };
  mockDb.put.mockImplementation(async doc => {
    saved = { ...doc, _rev: "3-recovered" };
    return { rev: saved._rev };
  });
  store.dispatch(updateList([row("one"), row("two")]));
  await jest.advanceTimersByTimeAsync(100);

  expect(saved.creditIds).toEqual(["one", "peer"]);
  expect(mockDb.put).toHaveBeenCalledTimes(1);
  expect(store.getState().undoable.present.credits.orderSaveFailed).toBe(false);
  store.dispatch(updateList([row("one"), row("two"), row("local-addition")]));
  await jest.advanceTimersByTimeAsync(100);
  expect(saved.creditIds).toEqual(["one", "local-addition", "peer"]);
  expect(saved.creditIds).not.toContain("two");
  const writes = mockDb.put.mock.calls.length;
  store.dispatch(retryCreditOrderSave());
  await jest.advanceTimersByTimeAsync(100);
  expect(mockDb.put).toHaveBeenCalledTimes(writes);
});

it("retains a failed undo row write and retries the intended field", async () => {
  let saved = { _id: "credits-outline-a-credit-one", _rev: "2-local", ...row("one"), text: "Authored" };
  mockDb.get.mockImplementation(async () => ({ ...saved }));
  mockDb.put.mockRejectedValueOnce(new Error("Local storage interrupted"));
  store.dispatch({ type: "CREDITS_EDITOR_PAGE_READY" });
  await jest.advanceTimersByTimeAsync(100);
  store.dispatch(updateCredit({ id: "one", text: "Authored" }));
  store.dispatch({ type: "@@redux-undo/UNDO" });
  await jest.advanceTimersByTimeAsync(100);

  expect(store.getState().undoable.present.credits.undoRedoSaveStatus).toMatchObject({ state: "failed", count: 1 });
  mockDb.put.mockImplementation(async doc => {
    saved = { ...doc, _rev: "3-undone" };
    return { rev: saved._rev };
  });
  store.dispatch(retryUndoRedoSave());
  await jest.advanceTimersByTimeAsync(100);

  expect(saved.text).toBe("");
  expect(store.getState().undoable.present.credits.undoRedoSaveStatus).toBeUndefined();
});

it("registers every multi-field undo before waiting and skips fields superseded by a newer edit", async () => {
  let saved = {
    _id: "credits-outline-a-credit-one", _rev: "2-local", ...row("one"),
    heading: "Authored heading", text: "Authored text",
  };
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  mockDb.get.mockImplementation(async () => ({ ...saved }));
  mockDb.put.mockImplementationOnce(async doc => {
    await blocked;
    saved = { ...doc, _rev: "3-undone-heading" };
    return { rev: saved._rev };
  });
  store.dispatch({ type: "CREDITS_EDITOR_PAGE_READY" });
  await jest.advanceTimersByTimeAsync(100);
  store.dispatch(updateCredit({ id: "one", heading: "Authored heading", text: "Authored text" }));
  store.dispatch({ type: "@@redux-undo/UNDO" });
  await jest.advanceTimersByTimeAsync(100);
  expect(mockDb.put).toHaveBeenCalledTimes(1);

  store.dispatch(updateCredit({ id: "one", text: "Newer text" }));
  release();
  await jest.advanceTimersByTimeAsync(100);

  expect(mockDb.put).toHaveBeenCalledTimes(1);
  expect(saved.heading).toBe("one");
  expect(saved.text).toBe("Authored text");
});

it("marks a same-field undo collision and retries the user's undo while preserving a peer's heading", async () => {
  let saved = {
    _id: "credits-outline-a-credit-one", _rev: "2-peer", ...row("one"),
    heading: "Peer heading", text: "Peer text",
  };
  mockDb.get.mockImplementation(async () => ({ ...saved }));
  mockDb.put.mockImplementation(async doc => {
    saved = { ...doc, _rev: "3-undone" };
    return { rev: saved._rev };
  });
  store.dispatch({ type: "CREDITS_EDITOR_PAGE_READY" });
  await jest.advanceTimersByTimeAsync(100);
  store.dispatch(updateCredit({ id: "one", text: "Authored" }));
  store.dispatch({ type: "@@redux-undo/UNDO" });
  await jest.advanceTimersByTimeAsync(100);

  expect(mockDb.put).not.toHaveBeenCalled();
  expect(store.getState().undoable.present.credits.undoRedoSaveStatus).toMatchObject({ state: "conflict", count: 1 });
  store.dispatch(retryUndoRedoSave());
  await jest.advanceTimersByTimeAsync(100);

  expect(saved).toMatchObject({ heading: "Peer heading", text: "" });
  expect(store.getState().undoable.present.credits.undoRedoSaveStatus).toBeUndefined();
});

it("restores pending undo recovery status when returning to its outline", async () => {
  let saved = { _id: "credits-outline-a-credit-one", _rev: "2-local", ...row("one"), text: "Authored" };
  mockDb.get.mockImplementation(async () => ({ ...saved }));
  mockDb.put.mockRejectedValueOnce(new Error("Local storage interrupted"));
  store.dispatch({ type: "CREDITS_EDITOR_PAGE_READY" });
  await jest.advanceTimersByTimeAsync(100);
  store.dispatch(updateCredit({ id: "one", text: "Authored" }));
  store.dispatch({ type: "@@redux-undo/UNDO" });
  await jest.advanceTimersByTimeAsync(100);
  expect(store.getState().undoable.present.credits.undoRedoSaveStatus?.state).toBe("failed");

  store.dispatch(selectItemList("b"));
  store.dispatch(initiateCreditsList([row("one"), row("two")], { database: mockDb.name, outlineId: "b" }));
  expect(store.getState().undoable.present.credits.undoRedoSaveStatus).toBeUndefined();
  store.dispatch(selectItemList("a"));
  store.dispatch(initiateCreditsList([row("one"), row("two")], { database: mockDb.name, outlineId: "a" }));
  await jest.advanceTimersByTimeAsync(100);

  expect(store.getState().undoable.present.credits.undoRedoSaveStatus).toMatchObject({ state: "failed", count: 1 });
});

it("recovers failed and conflicting setting undo transactions", async () => {
  mockFirebase.db = {};
  mockFirebase.writeCapabilities = { presentation: true };
  let remote = "Authored scene";
  mockRunTransaction.mockRejectedValueOnce(new Error("Firebase temporarily unavailable"));
  mockRunTransaction.mockImplementation(async (_path: string, updateValue: (value: unknown) => unknown) => {
    const next = updateValue(remote);
    if (next !== undefined) remote = next as string;
    return { committed: next !== undefined, snapshot: { val: () => remote } };
  });
  store.dispatch({ type: "CREDITS_EDITOR_PAGE_READY" });
  await jest.advanceTimersByTimeAsync(100);
  store.dispatch(setTransitionScene("Authored scene"));
  store.dispatch({ type: "@@redux-undo/UNDO" });
  await jest.advanceTimersByTimeAsync(100);
  expect(store.getState().undoable.present.credits.undoRedoSaveStatus?.state).toBe("failed");

  remote = "Peer scene";
  store.dispatch(retryUndoRedoSave());
  await jest.advanceTimersByTimeAsync(100);
  expect(store.getState().undoable.present.credits.undoRedoSaveStatus?.state).toBe("conflict");
  store.dispatch(retryUndoRedoSave());
  await jest.advanceTimersByTimeAsync(100);

  expect(remote).toBe("");
  expect(store.getState().undoable.present.credits.undoRedoSaveStatus).toBeUndefined();
});

it("retries an initial null settings read against the server value and refreshes status on the current outline", async () => {
  mockFirebase.db = {};
  mockFirebase.writeCapabilities = { presentation: true };
  let remote = "Authored scene";
  mockRunTransaction.mockImplementation(async (_path: string, updateValue: (value: unknown) => unknown) => {
    const speculative = updateValue(null);
    expect(speculative).toBe("Authored scene");
    const authoritative = updateValue(remote);
    if (authoritative !== undefined) remote = authoritative as string;
    return { committed: authoritative !== undefined, snapshot: { val: () => remote } };
  });
  store.dispatch({ type: "CREDITS_EDITOR_PAGE_READY" });
  await jest.advanceTimersByTimeAsync(100);
  store.dispatch(setTransitionScene("Authored scene"));
  store.dispatch({ type: "@@redux-undo/UNDO" });
  await jest.advanceTimersByTimeAsync(100);
  expect(remote).toBe("");
  expect(store.getState().undoable.present.credits.undoRedoSaveStatus).toBeUndefined();
});

it("finishes an accepted write on church A without publishing into church B", async () => {
  let resume!: (value: unknown) => void;
  const original = mockDb;
  original.get.mockImplementation(() => new Promise(resolve => { resume = resolve; }));
  store.dispatch(addCredit(row("three")));
  await jest.advanceTimersByTimeAsync(1);
  mockDb = makeDb("church-B");
  mockFirebase.churchId = "B";
  openOutline("a");
  resume({ _id: getCreditsDocId("a"), _rev: "1-a", creditIds: ["one", "two"] });
  await jest.advanceTimersByTimeAsync(1500);
  expect(original.put).toHaveBeenCalledTimes(1);
  expect(mockDb.get).not.toHaveBeenCalled();
  expect(mockDb.put).not.toHaveBeenCalled();
  expect(mockPost).not.toHaveBeenCalled();
});

it("writes and broadcasts only the modified split preference document", async () => {
  const { preferences, quickLinks, monitorSettings } = store.getState().undoable.present.preferences;
  const fields: Record<string, unknown> = { preferences, quickLinks, monitorSettings };
  mockDb.get.mockImplementation(async (id: string) => ({
    _id: id, _rev: "1-stored", docType: id, [id]: fields[id], updatedAt: "original",
  }));
  store.dispatch(preferencesSlice.actions.setIsInitialized(true));
  store.dispatch(preferencesSlice.actions.setMonitorShowClock(!monitorSettings.showClock));
  await jest.advanceTimersByTimeAsync(1500);
  expect(mockDb.put.mock.calls.map(([doc]) => doc._id)).toEqual(["monitorSettings"]);
  expect(mockPost.mock.calls.map(([event]) => event.data.docs.map((doc: { _id: string }) => doc._id)))
    .toEqual([["monitorSettings"]]);
});
