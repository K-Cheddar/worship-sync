import {
  clearChurchCreationAttemptId,
  getOrCreateChurchCreationAttemptId,
} from "./churchCreationAttempt";

const STORAGE_KEY = "worshipsync:church-creation-attempts";

beforeEach(() => {
  clearChurchCreationAttemptId();
});

afterEach(() => {
  clearChurchCreationAttemptId();
  jest.restoreAllMocks();
});

it("reuses its persisted identity for retries and rotates it after success", () => {
  const firstAttempt = getOrCreateChurchCreationAttemptId("account-a", "A@example.test");

  expect(firstAttempt).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  );
  expect(Object.values(JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}"))).toContain(firstAttempt);
  expect(getOrCreateChurchCreationAttemptId("account-a", "a@example.test")).toBe(firstAttempt);

  clearChurchCreationAttemptId("account-a", "a@example.test");

  const nextAttempt = getOrCreateChurchCreationAttemptId("account-a", "a@example.test");
  expect(nextAttempt).not.toBe(firstAttempt);
  expect(localStorage.getItem(STORAGE_KEY)).not.toContain(firstAttempt);
  expect(localStorage.getItem(STORAGE_KEY)).toContain(nextAttempt);
});

it("isolates retry identities by verified account", () => {
  const accountA = getOrCreateChurchCreationAttemptId("account-a", "leader@example.test");
  const accountB = getOrCreateChurchCreationAttemptId("account-b", "leader@example.test");
  expect(accountA).not.toBe(accountB);
  expect(getOrCreateChurchCreationAttemptId("account-a", "LEADER@example.test")).toBe(accountA);
});

it("keeps retries stable in memory when browser storage is unavailable", () => {
  jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("Storage is unavailable");
  });
  jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage is unavailable");
  });
  jest.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
    throw new Error("Storage is unavailable");
  });

  const firstAttempt = getOrCreateChurchCreationAttemptId("account-a", "a@example.test");
  expect(getOrCreateChurchCreationAttemptId("account-a", "a@example.test")).toBe(firstAttempt);
});
