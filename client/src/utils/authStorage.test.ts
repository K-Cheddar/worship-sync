import {
  clearCsrfToken,
  clearDisplayToken,
  clearHumanApiToken,
  clearLegacyWorkstationOperatorName,
  clearWorkstationToken,
  clearWorkstationSessionOperatorName,
  consumePendingEmailCodeSignInMethod,
  getCsrfToken,
  getDisplayToken,
  getHumanApiToken,
  loadHumanApiToken,
  getLastSignInMethod,
  getOrCreateDeviceId,
  getPendingDesktopAuthState,
  getPendingDesktopEmailResendState,
  getPendingLinkCredentialState,
  getPendingLinkState,
  getStoredServerSessionHint,
  getWorkstationSessionOperatorName,
  getWorkstationToken,
  inferLastSignInMethodFromProviderIds,
  setCsrfToken,
  setDisplayToken,
  setHumanApiToken,
  setLastSignInMethod,
  setPendingDesktopAuthState,
  setPendingDesktopEmailResendState,
  setPendingEmailCodeSignInMethod,
  setPendingLinkCredentialState,
  setPendingLinkState,
  setWorkstationToken,
  setWorkstationSessionOperatorName,
} from "./authStorage";
import * as environment from "./environment";

const RUNTIME_SESSION_ID_KEY = "worshipsync_runtime_session_id";
const WORKSTATION_OPERATOR_BINDING_KEY =
  "worshipsync_workstation_operator_binding";
const OPERATOR_NAME_KEY = "worshipsync_operator_name";

const memoryStorage = () => {
  const store: Record<string, string> = {};
  return {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => {
      store[key] = value;
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      Object.keys(store).forEach((k) => {
        delete store[k];
      });
    },
    _store: store,
  };
};

describe("authStorage workstation session operator", () => {
  let localMock: ReturnType<typeof memoryStorage>;
  let sessionMock: ReturnType<typeof memoryStorage>;
  let uuidCount = 0;

  beforeEach(() => {
    localMock = memoryStorage();
    sessionMock = memoryStorage();
    uuidCount = 0;
    Object.defineProperty(window, "localStorage", {
      value: localMock,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(window, "sessionStorage", {
      value: sessionMock,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "crypto", {
      value: {
        randomUUID: () => `test-runtime-${++uuidCount}`,
      },
      configurable: true,
    });
  });

  it("returns empty when no binding exists", () => {
    expect(getWorkstationSessionOperatorName()).toBe("");
  });

  it("persists the operator name for the current runtime session", () => {
    setWorkstationSessionOperatorName("  Alex  ");
    expect(getWorkstationSessionOperatorName()).toBe("Alex");
    expect(sessionMock.getItem(RUNTIME_SESSION_ID_KEY)).toBeTruthy();
    const raw = localMock.getItem(WORKSTATION_OPERATOR_BINDING_KEY);
    expect(raw).toBeTruthy();
    expect(JSON.parse(raw as string)).toEqual({
      runtimeId: "test-runtime-1",
      name: "Alex",
    });
  });

  it("clears the name when session runtime id changes (new browser session)", () => {
    setWorkstationSessionOperatorName("Sam");
    expect(getWorkstationSessionOperatorName()).toBe("Sam");
    sessionMock.clear();
    expect(getWorkstationSessionOperatorName()).toBe("");
  });

  it("clears binding when set to empty string", () => {
    setWorkstationSessionOperatorName("Pat");
    setWorkstationSessionOperatorName("");
    expect(getWorkstationSessionOperatorName()).toBe("");
    expect(localMock.getItem(WORKSTATION_OPERATOR_BINDING_KEY)).toBeNull();
  });

  it("clearWorkstationSessionOperatorName removes binding and legacy session key", () => {
    setWorkstationSessionOperatorName("Jo");
    sessionMock.setItem("worshipsync_workstation_operator_session", "legacy");
    clearWorkstationSessionOperatorName();
    expect(getWorkstationSessionOperatorName()).toBe("");
    expect(localMock.getItem(WORKSTATION_OPERATOR_BINDING_KEY)).toBeNull();
    expect(
      sessionMock.getItem("worshipsync_workstation_operator_session"),
    ).toBeNull();
  });

  it("clearLegacyWorkstationOperatorName removes legacy operator key", () => {
    localMock.setItem(OPERATOR_NAME_KEY, "OldName");
    clearLegacyWorkstationOperatorName();
    expect(localMock.getItem(OPERATOR_NAME_KEY)).toBeNull();
  });

  it("rejects malformed binding JSON", () => {
    localMock.setItem(WORKSTATION_OPERATOR_BINDING_KEY, "not-json");
    expect(getWorkstationSessionOperatorName()).toBe("");
  });
});

describe("authStorage packaged Electron human credential", () => {
  let packagedElectronSpy: jest.SpyInstance<boolean, []>;
  let secureToken = "";
  let secureRevision = 0;
  const credentialKey = "worshipsync_human_api_token";

  beforeEach(async () => {
    packagedElectronSpy = jest.spyOn(environment, "isPackagedElectronRenderer").mockReturnValue(true);
    window.__ELECTRON__ = true;
    secureToken = "";
    secureRevision = 0;
    window.electronAPI = {
      getHumanApiCredential: jest.fn(async () => ({
        revision: secureRevision,
        result: secureToken
          ? { status: "present" as const, credential: secureToken }
          : { status: "missing" as const },
      })),
      setHumanApiCredential: jest.fn(async (token: string, expectedRevision: number) => {
        if (expectedRevision !== secureRevision) return { status: "stale" as const, revision: secureRevision };
        secureToken = token;
        secureRevision += 1;
        return { status: "saved" as const, revision: secureRevision };
      }),
      clearHumanApiCredential: jest.fn(async () => {
        secureToken = "";
        secureRevision += 1;
        return secureRevision;
      }),
    } as unknown as ElectronAPI;
    window.localStorage.removeItem(credentialKey);
    await clearHumanApiToken();
  });

  afterEach(() => {
    packagedElectronSpy.mockRestore();
    window.localStorage.removeItem(credentialKey);
    delete window.__ELECTRON__;
    delete window.electronAPI;
  });

  it("migrates an old renderer token into encrypted main-process storage", async () => {
    window.localStorage.setItem(credentialKey, "wsh_legacy_token_123");

    await expect(loadHumanApiToken()).resolves.toBe("wsh_legacy_token_123");

    expect(window.electronAPI?.setHumanApiCredential).toHaveBeenCalledWith(
      "wsh_legacy_token_123",
      1,
    );
    expect(window.localStorage.getItem(credentialKey)).toBeNull();
  });

  it("stores new tokens securely and clears them through the main process", async () => {
    expect(window.electronAPI?.setHumanApiCredential).toBeDefined();
    await setHumanApiToken("wsh_new_secure_token_123");
    expect(secureToken).toBe("wsh_new_secure_token_123");
    expect(window.localStorage.getItem(credentialKey)).toBeNull();
    await clearHumanApiToken();
    expect(secureToken).toBe("");
  });

  it("keeps secure-store read failures retryable and reports when no credential can be read", async () => {
    const getCredential = jest.fn()
      .mockRejectedValueOnce(Object.assign(new Error("main process storage IPC unavailable"), { code: "EIPC" }))
      .mockResolvedValueOnce({ revision: 4, result: { status: "unavailable", reason: "encryption" } })
      .mockResolvedValueOnce({ revision: 4, result: { status: "present", credential: "wsh_recovered_token" } });
    window.electronAPI!.getHumanApiCredential = getCredential;

    await expect(loadHumanApiToken()).rejects.toMatchObject({
      code: "EIPC",
    });
    await expect(loadHumanApiToken()).rejects.toMatchObject({
      code: "HUMAN_CREDENTIAL_STORAGE_UNAVAILABLE",
      message: expect.stringContaining("OS keychain"),
    });
    await expect(loadHumanApiToken()).resolves.toBe("wsh_recovered_token");
    expect(getCredential).toHaveBeenCalledTimes(3);
  });

  it("preserves legacy plaintext until a secure migration write succeeds", async () => {
    window.localStorage.setItem(credentialKey, "wsh_legacy_token_456");
    const setCredential = jest.fn()
      .mockRejectedValueOnce(Object.assign(new Error("keychain unavailable"), {
        code: "HUMAN_CREDENTIAL_STORAGE_UNAVAILABLE",
      }))
      .mockImplementation(async (token: string, expectedRevision: number) => {
        if (expectedRevision !== secureRevision) return { status: "stale" as const, revision: secureRevision };
        secureToken = token;
        secureRevision += 1;
        return { status: "saved" as const, revision: secureRevision };
      });
    window.electronAPI!.setHumanApiCredential = setCredential;

    await expect(loadHumanApiToken()).resolves.toBe("wsh_legacy_token_456");
    expect(window.localStorage.getItem(credentialKey)).toBe("wsh_legacy_token_456");
    await expect(loadHumanApiToken()).resolves.toBe("wsh_legacy_token_456");
    expect(secureToken).toBe("wsh_legacy_token_456");
    expect(window.localStorage.getItem(credentialKey)).toBeNull();
  });

  it("serializes logout and a following account switch after an older pending write", async () => {
    await loadHumanApiToken();
    let finishOldWrite!: (result: { status: "saved"; revision: number }) => void;
    const originalSet = window.electronAPI!.setHumanApiCredential as jest.Mock;
    originalSet.mockImplementationOnce((token: string, expectedRevision: number) => new Promise((resolve) => {
      finishOldWrite = (result) => {
        if (expectedRevision === secureRevision) {
          secureToken = token;
          secureRevision += 1;
          resolve({ status: "saved", revision: secureRevision });
        } else resolve({ status: "stale", revision: secureRevision });
      };
    }));

    const oldSignIn = setHumanApiToken("wsh_old_account_token");
    await Promise.resolve();
    const logout = clearHumanApiToken();
    finishOldWrite({ status: "saved", revision: secureRevision });
    await Promise.all([oldSignIn, logout]);
    expect(secureToken).toBe("");
    expect(getHumanApiToken()).toBe("");

    await setHumanApiToken("wsh_new_account_token");
    expect(secureToken).toBe("wsh_new_account_token");
    expect(getHumanApiToken()).toBe("wsh_new_account_token");
  });
});

describe("authStorage pending email code sign-in method", () => {
  let sessionMock: ReturnType<typeof memoryStorage>;

  beforeEach(() => {
    sessionMock = memoryStorage();
    Object.defineProperty(window, "sessionStorage", {
      value: sessionMock,
      configurable: true,
      writable: true,
    });
  });

  it("stores and consumes a pending method", () => {
    setPendingEmailCodeSignInMethod("google");
    expect(consumePendingEmailCodeSignInMethod()).toBe("google");
    expect(consumePendingEmailCodeSignInMethod()).toBeNull();
  });

  it("clears pending method when set to null", () => {
    setPendingEmailCodeSignInMethod("microsoft");
    setPendingEmailCodeSignInMethod(null);
    expect(consumePendingEmailCodeSignInMethod()).toBeNull();
  });

  it("maps Firebase provider ids to stored method keys", () => {
    expect(inferLastSignInMethodFromProviderIds(["password"])).toBe("password");
    expect(
      inferLastSignInMethodFromProviderIds(["google.com", "password"]),
    ).toBe("google");
    expect(inferLastSignInMethodFromProviderIds(["microsoft.com"])).toBe(
      "microsoft",
    );
  });
});

describe("authStorage desktop email resend handshake", () => {
  let sessionMock: ReturnType<typeof memoryStorage>;

  beforeEach(() => {
    sessionMock = memoryStorage();
    Object.defineProperty(window, "sessionStorage", {
      value: sessionMock,
      configurable: true,
      writable: true,
    });
  });

  it("stores and reads desktop auth id and secret", () => {
    setPendingDesktopEmailResendState({
      desktopAuthId: " id-1 ",
      desktopAuthSecret: " secret-1 ",
    });
    expect(getPendingDesktopEmailResendState()).toEqual({
      desktopAuthId: "id-1",
      desktopAuthSecret: "secret-1",
    });
  });

  it("clears when set to null", () => {
    setPendingDesktopEmailResendState({
      desktopAuthId: "a",
      desktopAuthSecret: "b",
    });
    setPendingDesktopEmailResendState(null);
    expect(getPendingDesktopEmailResendState()).toBeNull();
  });
});

const HUMAN_API_TOKEN_KEY = "worshipsync_human_api_token";

describe("authStorage human API token", () => {
  let localMock: ReturnType<typeof memoryStorage>;

  beforeEach(() => {
    localMock = memoryStorage();
    Object.defineProperty(window, "localStorage", {
      value: localMock,
      configurable: true,
      writable: true,
    });
  });

  it("does not persist a browser human bearer in localStorage", async () => {
    await expect(setHumanApiToken("wsh_test_token")).rejects.toThrow(
      "Secure human credential storage is unavailable.",
    );
    expect(getHumanApiToken()).toBe("");
    expect(localMock.getItem(HUMAN_API_TOKEN_KEY)).toBeNull();
    clearHumanApiToken();
    expect(getHumanApiToken()).toBe("");
    expect(localMock.getItem(HUMAN_API_TOKEN_KEY)).toBeNull();
  });
});

describe("authStorage last sign-in method", () => {
  let localMock: ReturnType<typeof memoryStorage>;

  beforeEach(() => {
    localMock = memoryStorage();
    Object.defineProperty(window, "localStorage", {
      value: localMock,
      configurable: true,
      writable: true,
    });
  });

  it("returns null when nothing is stored", () => {
    expect(getLastSignInMethod()).toBeNull();
  });

  it("stores and retrieves each valid method", () => {
    setLastSignInMethod("google");
    expect(getLastSignInMethod()).toBe("google");
    setLastSignInMethod("microsoft");
    expect(getLastSignInMethod()).toBe("microsoft");
    setLastSignInMethod("password");
    expect(getLastSignInMethod()).toBe("password");
  });

  it("returns null for unrecognised stored value", () => {
    localMock.setItem("worshipsync_last_sign_in_method", "other");
    expect(getLastSignInMethod()).toBeNull();
  });
});

describe("authStorage workstation and display tokens", () => {
  let localMock: ReturnType<typeof memoryStorage>;

  beforeEach(() => {
    localMock = memoryStorage();
    Object.defineProperty(window, "localStorage", {
      value: localMock,
      configurable: true,
      writable: true,
    });
  });

  it("workstation token: set, get, clear", () => {
    setWorkstationToken("ws-abc");
    expect(getWorkstationToken()).toBe("ws-abc");
    clearWorkstationToken();
    expect(getWorkstationToken()).toBe("");
  });

  it("display token: set, get, clear", () => {
    setDisplayToken("disp-abc");
    expect(getDisplayToken()).toBe("disp-abc");
    clearDisplayToken();
    expect(getDisplayToken()).toBe("");
  });
});

describe("authStorage getStoredServerSessionHint", () => {
  let localMock: ReturnType<typeof memoryStorage>;

  beforeEach(() => {
    localMock = memoryStorage();
    Object.defineProperty(window, "localStorage", {
      value: localMock,
      configurable: true,
      writable: true,
    });
  });

  it("returns workstation when workstation token is present", () => {
    setWorkstationToken("ws-tok");
    expect(getStoredServerSessionHint()).toBe("workstation");
  });

  it("returns display when only display token is present", () => {
    setDisplayToken("disp-tok");
    expect(getStoredServerSessionHint()).toBe("display");
  });

  it("returns human when loggedIn=true and no tokens", () => {
    localMock.setItem("loggedIn", "true");
    expect(getStoredServerSessionHint()).toBe("human");
  });

  it("returns null when nothing is set", () => {
    expect(getStoredServerSessionHint()).toBeNull();
  });
});

describe("authStorage CSRF token", () => {
  afterEach(() => {
    clearCsrfToken();
  });

  it("returns empty string by default", () => {
    expect(getCsrfToken()).toBe("");
  });

  it("set and get CSRF token", () => {
    setCsrfToken("csrf-xyz");
    expect(getCsrfToken()).toBe("csrf-xyz");
  });

  it("clearCsrfToken resets to empty string", () => {
    setCsrfToken("token");
    clearCsrfToken();
    expect(getCsrfToken()).toBe("");
  });
});

describe("authStorage device ID", () => {
  let localMock: ReturnType<typeof memoryStorage>;

  beforeEach(() => {
    localMock = memoryStorage();
    Object.defineProperty(window, "localStorage", {
      value: localMock,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "crypto", {
      value: { randomUUID: () => "device-uuid-123" },
      configurable: true,
    });
  });

  it("creates and returns a device id when none exists", () => {
    const id = getOrCreateDeviceId();
    expect(id).toBe("device-uuid-123");
  });

  it("returns the same id on subsequent calls", () => {
    getOrCreateDeviceId();
    const second = getOrCreateDeviceId();
    expect(second).toBe("device-uuid-123");
  });
});

describe("authStorage pending link state", () => {
  let sessionMock: ReturnType<typeof memoryStorage>;

  beforeEach(() => {
    sessionMock = memoryStorage();
    Object.defineProperty(window, "sessionStorage", {
      value: sessionMock,
      configurable: true,
      writable: true,
    });
  });

  it("returns null when nothing is stored", () => {
    expect(getPendingLinkState()).toBeNull();
  });

  it("stores and retrieves a valid google link state", () => {
    setPendingLinkState({
      email: "  user@example.com  ",
      providerId: "google.com",
      requiredMethods: ["google.com", "password"],
    });
    const state = getPendingLinkState();
    expect(state?.email).toBe("user@example.com");
    expect(state?.providerId).toBe("google.com");
    expect(state?.requiredMethods).toContain("google.com");
  });

  it("stores and retrieves a valid microsoft link state", () => {
    setPendingLinkState({
      email: "user@corp.com",
      providerId: "microsoft.com",
      requiredMethods: [],
    });
    expect(getPendingLinkState()?.providerId).toBe("microsoft.com");
  });

  it("clears storage when called with null", () => {
    setPendingLinkState({ email: "x@y.com", providerId: "google.com", requiredMethods: [] });
    setPendingLinkState(null);
    expect(getPendingLinkState()).toBeNull();
  });

  it("returns null for invalid stored JSON", () => {
    sessionMock.setItem("worshipsync_pending_link_state", "{invalid}");
    expect(getPendingLinkState()).toBeNull();
  });

  it("returns null when providerId is invalid", () => {
    sessionMock.setItem(
      "worshipsync_pending_link_state",
      JSON.stringify({ email: "x@y.com", providerId: "unknown", requiredMethods: [] }),
    );
    expect(getPendingLinkState()).toBeNull();
  });
});

describe("authStorage pending link credential state", () => {
  let sessionMock: ReturnType<typeof memoryStorage>;

  beforeEach(() => {
    sessionMock = memoryStorage();
    Object.defineProperty(window, "sessionStorage", {
      value: sessionMock,
      configurable: true,
      writable: true,
    });
  });

  it("returns null when nothing is stored", () => {
    expect(getPendingLinkCredentialState()).toBeNull();
  });

  it("stores and retrieves with object credential", () => {
    setPendingLinkCredentialState({ providerId: "google.com", credentialJson: { token: "t" } });
    const state = getPendingLinkCredentialState();
    expect(state?.providerId).toBe("google.com");
    expect(state?.credentialJson).toEqual({ token: "t" });
  });

  it("stores and retrieves with string credential", () => {
    setPendingLinkCredentialState({ providerId: "microsoft.com", credentialJson: "raw-cred" });
    expect(getPendingLinkCredentialState()?.credentialJson).toBe("raw-cred");
  });

  it("clears storage when called with null", () => {
    setPendingLinkCredentialState({ providerId: "google.com", credentialJson: {} });
    setPendingLinkCredentialState(null);
    expect(getPendingLinkCredentialState()).toBeNull();
  });

  it("returns null for invalid providerId", () => {
    sessionMock.setItem(
      "worshipsync_pending_link_credential",
      JSON.stringify({ providerId: "bad.com", credentialJson: "x" }),
    );
    expect(getPendingLinkCredentialState()).toBeNull();
  });
});

describe("authStorage pending desktop auth state", () => {
  let sessionMock: ReturnType<typeof memoryStorage>;
  const validState = {
    desktopAuthId: "auth-id",
    desktopAuthSecret: "secret",
    provider: "google" as const,
    browserUrl: "https://example.com",
    expiresAt: "2030-01-01T00:00:00Z",
    pollIntervalMs: 3000,
  };

  beforeEach(() => {
    sessionMock = memoryStorage();
    Object.defineProperty(window, "sessionStorage", {
      value: sessionMock,
      configurable: true,
      writable: true,
    });
  });

  it("returns null when nothing is stored", () => {
    expect(getPendingDesktopAuthState()).toBeNull();
  });

  it("stores and retrieves valid google state", () => {
    setPendingDesktopAuthState(validState);
    const state = getPendingDesktopAuthState();
    expect(state?.desktopAuthId).toBe("auth-id");
    expect(state?.provider).toBe("google");
    expect(state?.pollIntervalMs).toBe(3000);
  });

  it("stores and retrieves valid microsoft state", () => {
    setPendingDesktopAuthState({ ...validState, provider: "microsoft" });
    expect(getPendingDesktopAuthState()?.provider).toBe("microsoft");
  });

  it("clears storage when called with null", () => {
    setPendingDesktopAuthState(validState);
    setPendingDesktopAuthState(null);
    expect(getPendingDesktopAuthState()).toBeNull();
  });

  it("returns null when provider is invalid", () => {
    sessionMock.setItem(
      "worshipsync_pending_desktop_auth",
      JSON.stringify({ ...validState, provider: "apple" }),
    );
    expect(getPendingDesktopAuthState()).toBeNull();
  });

  it("returns null when desktopAuthId is not a string", () => {
    sessionMock.setItem(
      "worshipsync_pending_desktop_auth",
      JSON.stringify({ ...validState, desktopAuthId: 42 }),
    );
    expect(getPendingDesktopAuthState()).toBeNull();
  });
});
