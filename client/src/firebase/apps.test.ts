import {
  connectFirebaseAuthEmulator,
  connectFirebaseDatabaseEmulator,
  getHumanAuth,
  getSharedDataAuth,
  getSharedDataDatabase,
} from "./apps";
import { inMemoryPersistence } from "firebase/auth";
import { isCapacitorNative, isElectron } from "../utils/environment";

const getAppsMock = jest.fn();
const initializeAppMock = jest.fn();
const getAppMock = jest.fn();
const getAuthMock = jest.fn();
const initializeAuthMock = jest.fn();
const getDatabaseMock = jest.fn();
const connectAuthEmulatorMock = jest.fn();
const connectDatabaseEmulatorMock = jest.fn();
const mockNativeStorageInitialize = jest.fn(async () => undefined);
const mockNativeStorageGet = jest.fn(async (key: string) =>
  mockNativeSecureValues.get(key) ?? null,
);
const mockNativeStorageSet = jest.fn(async (key: string, value: string) => {
  mockNativeSecureValues.set(key, value);
});
const mockNativeStorageRemove = jest.fn(async (key: string) => {
  mockNativeSecureValues.delete(key);
});
const mockNativeSecureValues = new Map<string, string>();

jest.mock("firebase/app", () => ({
  getApp: (...args: unknown[]) => getAppMock(...args),
  getApps: (...args: unknown[]) => getAppsMock(...args),
  initializeApp: (...args: unknown[]) => initializeAppMock(...args),
}));

jest.mock("firebase/auth", () => ({
  getAuth: (...args: unknown[]) => getAuthMock(...args),
  inMemoryPersistence: { type: "NONE" },
  initializeAuth: (...args: unknown[]) => initializeAuthMock(...args),
  connectAuthEmulator: (...args: unknown[]) => connectAuthEmulatorMock(...args),
}));

jest.mock("firebase/database", () => ({
  connectDatabaseEmulator: (...args: unknown[]) => connectDatabaseEmulatorMock(...args),
  getDatabase: (...args: unknown[]) => getDatabaseMock(...args),
}));

jest.mock("../utils/secureNativeStorage", () => ({
  initializeNativeSecureStorage: () => mockNativeStorageInitialize(),
  getNativeSecureString: (key: string) => mockNativeStorageGet(key),
  setNativeSecureString: (key: string, value: string) =>
    mockNativeStorageSet(key, value),
  removeNativeSecureValue: (key: string) => mockNativeStorageRemove(key),
}));

describe("Firebase app isolation", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockNativeSecureValues.clear();
    jest.mocked(isCapacitorNative).mockReturnValue(false);
    jest.mocked(isElectron).mockReturnValue(false);
    getAppsMock.mockReturnValue([]);
    initializeAppMock.mockImplementation((_config, name) => ({ name }));
    getAuthMock.mockReturnValue({ name: "human-auth" });
    initializeAuthMock.mockReturnValue({ name: "shared-data-auth" });
    getDatabaseMock.mockReturnValue({ name: "shared-data-db" });
  });

  it("connects only to explicitly configured loopback Auth emulators", () => {
    const auth = { name: "emulated-auth" } as never;
    expect(connectFirebaseAuthEmulator(auth, "127.0.0.1:9099")).toBe(auth);
    expect(connectAuthEmulatorMock).toHaveBeenCalledWith(
      auth,
      "http://127.0.0.1:9099",
      { disableWarnings: true },
    );
  });

  it.each(["https://localhost:9099", "https://auth.example.test:9099", "localhost"])(
    "rejects unsafe or incomplete Auth emulator endpoints (%s)",
    (address) => {
      expect(() => connectFirebaseAuthEmulator({} as never, address)).toThrow(
        /loopback HTTP host and port|local host and port/,
      );
    },
  );

  it("connects only to explicitly configured loopback Realtime Database emulators", () => {
    const database = { name: "emulated-database" } as never;
    expect(connectFirebaseDatabaseEmulator(database, "127.0.0.1:9000")).toBe(database);
    expect(connectDatabaseEmulatorMock).toHaveBeenCalledWith(database, "127.0.0.1", 9000);
  });

  it.each(["https://localhost:9000", "https://database.example.test:9000", "localhost"])(
    "rejects unsafe or incomplete Realtime Database emulator endpoints (%s)",
    (address) => {
      expect(() => connectFirebaseDatabaseEmulator({} as never, address)).toThrow(
        /loopback HTTP host and port|local host and port/,
      );
    },
  );

  it("keeps human auth persistent while shared-data auth is renderer-local", () => {
    expect(getHumanAuth()).toEqual({ name: "human-auth" });
    expect(getAuthMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: "worshipsync-human-auth" }),
    );

    expect(getSharedDataAuth()).toEqual({ name: "shared-data-auth" });
    expect(initializeAuthMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: "worshipsync-shared-data" }),
      { persistence: inMemoryPersistence },
    );
    expect(mockNativeStorageInitialize).not.toHaveBeenCalled();
  });

  it("completes native Firebase auth through secure storage persistence", async () => {
    jest.mocked(isCapacitorNative).mockReturnValue(true);

    expect(getHumanAuth()).toEqual({ name: "shared-data-auth" });
    const options = initializeAuthMock.mock.calls[0]?.[1] as {
      persistence: new () => {
        _isAvailable: () => Promise<boolean>;
        _set: (key: string, value: unknown) => Promise<void>;
        _get: (key: string) => Promise<unknown>;
        _remove: (key: string) => Promise<void>;
      };
    };
    expect(options.persistence).toEqual(expect.any(Function));
    const persistence = new options.persistence();

    await expect(persistence._isAvailable()).resolves.toBe(true);
    await persistence._set("authUser", { uid: "native-user" });
    await expect(persistence._get("authUser")).resolves.toEqual({
      uid: "native-user",
    });
    await persistence._remove("authUser");

    expect(mockNativeStorageInitialize).toHaveBeenCalledTimes(1);
    expect(mockNativeStorageSet).toHaveBeenCalledWith(
      "firebase:authUser",
      '{"uid":"native-user"}',
    );
    expect(mockNativeSecureValues.has("firebase:authUser")).toBe(false);
  });

  it("keeps Electron human auth on Firebase's normal persistence path", () => {
    jest.mocked(isElectron).mockReturnValue(true);

    expect(getHumanAuth()).toEqual({ name: "human-auth" });
    expect(getAuthMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: "worshipsync-human-auth" }),
    );
    expect(initializeAuthMock).not.toHaveBeenCalled();
    expect(mockNativeStorageInitialize).not.toHaveBeenCalled();
  });

  it("uses the same shared-data app for Auth and Realtime Database", () => {
    getSharedDataAuth();
    expect(getSharedDataDatabase()).toEqual({ name: "shared-data-db" });
    expect(connectDatabaseEmulatorMock).not.toHaveBeenCalled();

    expect(initializeAuthMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: "worshipsync-shared-data" }),
      expect.anything(),
    );
    expect(getDatabaseMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: "worshipsync-shared-data" }),
    );
  });
});
