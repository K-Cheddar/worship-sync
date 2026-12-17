import {
  connectFirebaseAuthEmulator,
  connectFirebaseDatabaseEmulator,
  getHumanAuth,
  getSharedDataAuth,
  getSharedDataDatabase,
} from "./apps";
import { inMemoryPersistence } from "firebase/auth";

const getAppsMock = jest.fn();
const initializeAppMock = jest.fn();
const getAppMock = jest.fn();
const getAuthMock = jest.fn();
const initializeAuthMock = jest.fn();
const getDatabaseMock = jest.fn();
const connectAuthEmulatorMock = jest.fn();
const connectDatabaseEmulatorMock = jest.fn();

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

describe("Firebase app isolation", () => {
  beforeEach(() => {
    jest.clearAllMocks();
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
