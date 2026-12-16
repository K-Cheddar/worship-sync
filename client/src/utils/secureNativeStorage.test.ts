const mockNative = { value: true };
const mockFirebaseGetApps = jest.fn(() => []);
const mockFirebaseGetApp = jest.fn(() => ({ name: "default-app" }));
const mockFirebaseInitializeApp = jest.fn(
  (_config: unknown, name?: string) => ({ name }),
);
const mockFirebaseGetAuth = jest.fn((_app: unknown) => ({ name: "web-auth" }));
const mockFirebaseInitializeAuth = jest.fn(
  (_app: unknown, _options: unknown) => ({ name: "native-auth" }),
);

jest.mock("firebase/app", () => ({
  getApps: () => mockFirebaseGetApps(),
  getApp: () => mockFirebaseGetApp(),
  initializeApp: (config: unknown, name?: string) =>
    mockFirebaseInitializeApp(config, name),
}));

jest.mock("firebase/auth", () => ({
  getAuth: (app: unknown) => mockFirebaseGetAuth(app),
  initializeAuth: (app: unknown, options: unknown) =>
    mockFirebaseInitializeAuth(app, options),
  inMemoryPersistence: { type: "NONE" },
}));

jest.mock("firebase/database", () => ({
  getDatabase: jest.fn(() => ({ name: "database" })),
}));

jest.mock("./environment", () => ({
  isCapacitorNative: () => mockNative.value,
}));

type SecureStorageMock = {
  methods: {
    setKeyPrefix: jest.Mock;
    setSynchronize: jest.Mock;
    setDefaultKeychainAccess: jest.Mock;
    getItem: jest.Mock;
    setItem: jest.Mock;
    remove: jest.Mock;
  };
  proxy: object;
  thenMethod: jest.Mock;
  values: Map<string, string>;
};

const createSecureStorageMock = (): SecureStorageMock => {
  const values = new Map<string, string>();
  const methods = {
    setKeyPrefix: jest.fn(async (_prefix: string) => undefined),
    setSynchronize: jest.fn(async (_sync: boolean) => undefined),
    setDefaultKeychainAccess: jest.fn(async (_access: number) => undefined),
    getItem: jest.fn(async (key: string) => values.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      values.set(key, value);
    }),
    remove: jest.fn(async (key: string) => values.delete(key)),
  };
  const thenMethod = jest.fn(
    (
      _resolve: (value: unknown) => void,
      reject: (reason: unknown) => void,
    ) => reject(new Error("SecureStorage.then() is not implemented on android")),
  );
  const proxy = new Proxy(methods, {
    get(target, property, receiver) {
      if (property === "then") return thenMethod;
      return Reflect.get(target, property, receiver);
    },
  });

  return { methods, proxy, thenMethod, values };
};

const loadSecureNativeStorage = async (storage: SecureStorageMock) => {
  jest.resetModules();
  const environmentMock = () => ({
    isCapacitorNative: () => mockNative.value,
  });
  jest.doMock("./environment", environmentMock);
  jest.doMock("../utils/environment", environmentMock);
  jest.doMock("@capacitor/core", () => ({
    Capacitor: { getPlatform: () => "android" },
  }));
  jest.doMock("@aparajita/capacitor-secure-storage", () => ({
    SecureStorage: storage.proxy,
    KeychainAccess: { whenUnlockedThisDeviceOnly: 1 },
  }));
  return import("./secureNativeStorage");
};

describe("native secure storage", () => {
  beforeEach(() => {
    mockNative.value = true;
    window.localStorage.clear();
    mockFirebaseGetApps.mockReturnValue([]);
    mockFirebaseInitializeAuth.mockReturnValue({ name: "native-auth" });
    jest.spyOn(console, "info").mockImplementation(() => undefined);
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("initializes without assimilating the Capacitor plugin proxy", async () => {
    const storageMock = createSecureStorageMock();
    const storage = await loadSecureNativeStorage(storageMock);

    await expect(storage.initializeNativeSecureStorage()).resolves.toBeUndefined();

    expect(storageMock.thenMethod).not.toHaveBeenCalled();
    expect(storageMock.methods.setKeyPrefix).toHaveBeenCalledWith("worshipsync_");
    expect(storageMock.methods.setSynchronize).toHaveBeenCalledWith(false);
    expect(storageMock.methods.setDefaultKeychainAccess).toHaveBeenCalledWith(1);
    expect(console.info).toHaveBeenCalledWith(
      "[native-storage] Secure storage initialized",
      { platform: "android" },
    );
  });

  it("shares concurrent initialization and configures the plugin once", async () => {
    const storageMock = createSecureStorageMock();
    const storage = await loadSecureNativeStorage(storageMock);

    await Promise.all([
      storage.initializeNativeSecureStorage(),
      storage.initializeNativeSecureStorage(),
      storage.initializeNativeSecureStorage(),
    ]);

    expect(storageMock.methods.setKeyPrefix).toHaveBeenCalledTimes(1);
    expect(storageMock.methods.setSynchronize).toHaveBeenCalledTimes(1);
    expect(storageMock.methods.setDefaultKeychainAccess).toHaveBeenCalledTimes(1);
    expect(storageMock.thenMethod).not.toHaveBeenCalled();
  });

  it("reads, writes, and removes secure values through the plain adapter", async () => {
    const storageMock = createSecureStorageMock();
    const storage = await loadSecureNativeStorage(storageMock);

    await storage.setNativeSecureString("session", "private-value");
    await expect(storage.getNativeSecureString("session")).resolves.toBe(
      "private-value",
    );
    await storage.removeNativeSecureValue("session");

    expect(storageMock.values.has("session")).toBe(false);
    expect(storageMock.thenMethod).not.toHaveBeenCalled();
  });

  it("serializes a stale credential write ahead of a newer session credential", async () => {
    const storageMock = createSecureStorageMock();
    const storage = await loadSecureNativeStorage(storageMock);
    let finishWrite!: () => void;
    let markWriteStarted!: () => void;
    const heldWrite = new Promise<void>((resolve) => { finishWrite = resolve; });
    const writeStarted = new Promise<void>((resolve) => { markWriteStarted = resolve; });
    storageMock.methods.setItem.mockImplementationOnce(async (key: string, value: string) => {
      markWriteStarted();
      await heldWrite;
      storageMock.values.set(key, value);
    });
    let oldSessionCurrent = true;
    const oldWrite = storage.setNativeSecureStringIfCurrent(
      "human-token",
      "old-token",
      () => oldSessionCurrent,
    );
    await writeStarted;
    expect(storageMock.methods.setItem).toHaveBeenCalledTimes(1);

    const newWrite = storage.setNativeSecureStringIfCurrent(
      "human-token",
      "new-token",
      () => true,
    );
    oldSessionCurrent = false;
    finishWrite();

    await expect(oldWrite).resolves.toBe(false);
    await expect(newWrite).resolves.toBe(true);
    await expect(storage.getNativeSecureString("human-token")).resolves.toBe("new-token");
    expect(storageMock.values.get("human-token")).toBe("new-token");
  });

  it("does not let a queued stale clear remove a newer credential", async () => {
    const storageMock = createSecureStorageMock();
    const storage = await loadSecureNativeStorage(storageMock);
    let finishWrite!: () => void;
    let markWriteStarted!: () => void;
    const heldWrite = new Promise<void>((resolve) => { finishWrite = resolve; });
    const writeStarted = new Promise<void>((resolve) => { markWriteStarted = resolve; });
    storageMock.methods.setItem.mockImplementationOnce(async (key: string, value: string) => {
      markWriteStarted();
      await heldWrite;
      storageMock.values.set(key, value);
    });
    const currentWrite = storage.setNativeSecureString("human-token", "current-token");
    await writeStarted;
    let oldSessionCurrent = true;
    const staleClear = storage.removeNativeSecureValueIfCurrent(
      "human-token",
      () => oldSessionCurrent,
    );
    const newerWrite = storage.setNativeSecureStringIfCurrent(
      "human-token",
      "newer-token",
      () => true,
    );
    oldSessionCurrent = false;
    finishWrite();

    await Promise.all([currentWrite, staleClear, newerWrite]);
    await expect(storage.getNativeSecureString("human-token")).resolves.toBe("newer-token");
    expect(storageMock.values.get("human-token")).toBe("newer-token");
  });

  it("completes native auth startup and Firebase persistence through the adapter", async () => {
    const storageMock = createSecureStorageMock();
    storageMock.values.set("worshipsync_human_api_token", "native-bearer");
    await loadSecureNativeStorage(storageMock);
    const authStorage = await import("./authStorage");
    const { getHumanAuth } = await import("../firebase/apps");

    await authStorage.initializeAuthStorage();
    expect(authStorage.getHumanApiToken()).toBe("native-bearer");
    expect(window.localStorage.getItem("worshipsync_human_api_token")).toBeNull();
    expect(getHumanAuth()).toEqual({ name: "native-auth" });

    const options = mockFirebaseInitializeAuth.mock.calls[0]?.[1] as {
      persistence: new () => {
        _isAvailable: () => Promise<boolean>;
        _set: (key: string, value: unknown) => Promise<void>;
        _get: (key: string) => Promise<unknown>;
        _remove: (key: string) => Promise<void>;
      };
    };
    const persistence = new options.persistence();

    await expect(persistence._isAvailable()).resolves.toBe(true);
    await persistence._set("authUser", { uid: "native-user" });
    await expect(persistence._get("authUser")).resolves.toEqual({
      uid: "native-user",
    });
    await persistence._remove("authUser");

    expect(storageMock.methods.setKeyPrefix).toHaveBeenCalledTimes(1);
    expect(storageMock.methods.setSynchronize).toHaveBeenCalledTimes(1);
    expect(storageMock.methods.setDefaultKeychainAccess).toHaveBeenCalledTimes(1);
    expect(storageMock.thenMethod).not.toHaveBeenCalled();
  });

  it("retries plugin configuration after initialization fails", async () => {
    const storageMock = createSecureStorageMock();
    storageMock.methods.setKeyPrefix.mockRejectedValueOnce(
      new Error("initial configuration failed"),
    );
    const storage = await loadSecureNativeStorage(storageMock);

    await expect(storage.initializeNativeSecureStorage()).rejects.toThrow(
      "initial configuration failed",
    );
    await expect(storage.initializeNativeSecureStorage()).resolves.toBeUndefined();

    expect(storageMock.methods.setKeyPrefix).toHaveBeenCalledTimes(2);
    expect(storageMock.methods.setSynchronize).toHaveBeenCalledTimes(1);
    expect(storageMock.methods.setDefaultKeychainAccess).toHaveBeenCalledTimes(1);
    expect(storageMock.thenMethod).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith(
      "[native-storage] Secure storage initialization failed",
      {
        platform: "android",
        stage: "set key prefix",
        errorType: "Error",
      },
    );
  });
});
