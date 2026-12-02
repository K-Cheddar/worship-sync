import {
  clearChurchCreationAttemptId,
  getOrCreateChurchCreationAttemptId,
} from "./churchCreationAttempt";

const STORAGE_KEY = "worshipsync:church-creation-attempt-id";

beforeEach(() => {
  clearChurchCreationAttemptId();
});

afterEach(() => {
  clearChurchCreationAttemptId();
  jest.restoreAllMocks();
});

it("reuses its persisted identity for retries and rotates it after success", () => {
  const firstAttempt = getOrCreateChurchCreationAttemptId();

  expect(firstAttempt).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  );
  expect(localStorage.getItem(STORAGE_KEY)).toBe(firstAttempt);
  expect(getOrCreateChurchCreationAttemptId()).toBe(firstAttempt);

  clearChurchCreationAttemptId();

  const nextAttempt = getOrCreateChurchCreationAttemptId();
  expect(nextAttempt).not.toBe(firstAttempt);
  expect(localStorage.getItem(STORAGE_KEY)).toBe(nextAttempt);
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

  const firstAttempt = getOrCreateChurchCreationAttemptId();
  expect(getOrCreateChurchCreationAttemptId()).toBe(firstAttempt);
});
