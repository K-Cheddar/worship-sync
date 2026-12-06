import { deleteApp, getApps } from "firebase/app";
import {
  connectAuthEmulator,
  signOut,
  updateCurrentUser,
  type Auth,
} from "firebase/auth";
import { isCapacitorNative, isElectron } from "../utils/environment";

const mockSecureValues = new Map<string, string>();
const mockInitializeNativeStorage = jest.fn(async () => undefined);
const mockGetNativeSecureString = jest.fn(async (key: string) =>
  mockSecureValues.get(key) ?? null,
);
const mockSetNativeSecureString = jest.fn(async (key: string, value: string) => {
  mockSecureValues.set(key, value);
});
const mockRemoveNativeSecureValue = jest.fn(async (key: string) => {
  mockSecureValues.delete(key);
});

jest.mock("../utils/secureNativeStorage", () => ({
  initializeNativeSecureStorage: () => mockInitializeNativeStorage(),
  getNativeSecureString: (key: string) => mockGetNativeSecureString(key),
  setNativeSecureString: (key: string, value: string) =>
    mockSetNativeSecureString(key, value),
  removeNativeSecureValue: (key: string) =>
    mockRemoveNativeSecureValue(key),
}));

const storedUser = () => {
  return {
    uid: "restored-native-user",
    email: "native@example.test",
    emailVerified: true,
    isAnonymous: false,
    providerData: [
      {
        providerId: "password",
        uid: "native@example.test",
        displayName: null,
        email: "native@example.test",
        phoneNumber: null,
        photoURL: null,
      },
    ],
    stsTokenManager: {
      refreshToken: "stored-refresh-token",
      accessToken: "stored-access-token",
      expirationTime: Date.now() + 60 * 60 * 1000,
    },
    createdAt: "1700000000000",
    lastLoginAt: "1700000000000",
    apiKey: "native-auth-test-api-key",
    appName: "worshipsync-human-auth",
  };
};

const authReadyWithin = (auth: Auth): Promise<void> =>
  new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Auth initialization timed out")),
      5000,
    );
    auth.authStateReady().then(
      () => {
        clearTimeout(timeout);
        resolve();
      },
      (error: unknown) => {
        clearTimeout(timeout);
        reject(error);
      },
    );
  });

describe("native Firebase persistence with the installed Auth SDK", () => {
  beforeEach(() => {
    process.env.VITE_FIREBASE_API_KEY = "native-auth-test-api-key";
    process.env.VITE_FIREBASE_PROJECT_ID = "native-auth-test-project";
    jest.clearAllMocks();
    mockSecureValues.clear();
    mockInitializeNativeStorage.mockResolvedValue(undefined);
    mockGetNativeSecureString.mockImplementation(
      async (key) => mockSecureValues.get(key) ?? null,
    );
    mockSetNativeSecureString.mockImplementation(async (key, value) => {
      mockSecureValues.set(key, value);
    });
    mockRemoveNativeSecureValue.mockImplementation(async (key) => {
      mockSecureValues.delete(key);
    });
    jest.mocked(isCapacitorNative).mockReturnValue(true);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await Promise.all(getApps().map((app) => deleteApp(app)));
  });

  it("initializes repeatedly, restores existing credentials, and persists updates and sign-out", async () => {
    const key =
      "firebase:firebase:authUser:native-auth-test-api-key:worshipsync-human-auth";
    mockSecureValues.set(key, JSON.stringify(storedUser()));
    const { getHumanAuth } = await import("./apps");
    const auth = getHumanAuth();
    const timers = require("timers") as typeof import("timers");
    Object.assign(globalThis, {
      setImmediate: timers.setImmediate,
      clearImmediate: timers.clearImmediate,
    });
    Object.defineProperty(performance, "markResourceTiming", {
      configurable: true,
      value: () => undefined,
    });
    connectAuthEmulator(auth, "http://127.0.0.1:1");
    const repeatedAuth = getHumanAuth();

    expect(repeatedAuth).toBe(auth);
    await auth.authStateReady();

    expect(mockInitializeNativeStorage).toHaveBeenCalled();
    expect(auth.currentUser?.uid).toBe("restored-native-user");

    await updateCurrentUser(auth, auth.currentUser);
    expect(mockSetNativeSecureString).toHaveBeenCalledWith(
      key,
      expect.stringContaining('"uid":"restored-native-user"'),
    );
    expect(JSON.parse(mockSecureValues.get(key) ?? "null")).toMatchObject({
      uid: "restored-native-user",
      stsTokenManager: { refreshToken: "stored-refresh-token" },
    });

    await signOut(auth);
    expect(mockRemoveNativeSecureValue).toHaveBeenCalledWith(key);
    expect(mockSecureValues.has(key)).toBe(false);
  });

  it("finishes Auth initialization on secure-storage failure without browser persistence", async () => {
    mockInitializeNativeStorage.mockRejectedValue(
      new Error("Keystore unavailable"),
    );
    mockGetNativeSecureString.mockRejectedValue(
      new Error("Keystore unavailable"),
    );

    const { getHumanAuth } = await import("./apps");
    const auth = getHumanAuth();
    await expect(authReadyWithin(auth)).resolves.toBeUndefined();

    const persistence = auth as Auth & {
      _getPersistence: () => { type: string };
    };
    expect(persistence._getPersistence().type).toBe("NONE");
  });

  it.each([
    ["web", false],
    ["Electron", true],
  ])("keeps %s and shared-data Auth on their installed SDK paths", async (_platform, electron) => {
    jest.mocked(isCapacitorNative).mockReturnValue(false);
    jest.mocked(isElectron).mockReturnValue(electron);

    const { getHumanAuth, getSharedDataAuth } = await import("./apps");
    const humanAuth = getHumanAuth();
    const sharedDataAuth = getSharedDataAuth();

    expect(getHumanAuth()).toBe(humanAuth);
    expect(getSharedDataAuth()).toBe(sharedDataAuth);
    await Promise.all([
      authReadyWithin(humanAuth),
      authReadyWithin(sharedDataAuth),
    ]);
    expect(mockInitializeNativeStorage).not.toHaveBeenCalled();

    const sharedPersistence = sharedDataAuth as Auth & {
      _getPersistence: () => { type: string };
    };
    expect(sharedPersistence._getPersistence().type).toBe("NONE");
  });
});
