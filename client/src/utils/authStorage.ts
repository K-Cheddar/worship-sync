import { isPackagedElectronRenderer } from "./environment";
import type { HumanCredentialReadResult, HumanCredentialSnapshot, HumanCredentialWriteResult } from "../types/humanCredentialStorage";

const DEVICE_ID_KEY = "worshipsync_device_id";
const WORKSTATION_TOKEN_KEY = "worshipsync_workstation_token";
const DISPLAY_TOKEN_KEY = "worshipsync_display_token";
/** Packaged Electron human API session (Bearer); not used for cookie-based web sign-in. */
const HUMAN_API_TOKEN_KEY = "worshipsync_human_api_token";
const OPERATOR_NAME_KEY = "worshipsync_operator_name";
/**
 * Per-tab id in sessionStorage. Survives refresh; cleared when the tab/window is gone
 * (new browser session gets a new id). Chrome "restore session" may keep the old id
 * (operator can persist there — acceptable edge case).
 */
const RUNTIME_SESSION_ID_KEY = "worshipsync_runtime_session_id";
/**
 * Binds operator name to RUNTIME_SESSION_ID. When the browser opens a new session,
 * sessionStorage is empty → new runtime id → mismatch → operator cleared without relying
 * on sessionStorage alone (Chrome can restore sessionStorage with restored tabs).
 */
const WORKSTATION_OPERATOR_BINDING_KEY =
  "worshipsync_workstation_operator_binding";
const PENDING_LINK_STATE_KEY = "worshipsync_pending_link_state";
const PENDING_LINK_CREDENTIAL_KEY = "worshipsync_pending_link_credential";
const LAST_SIGN_IN_METHOD_KEY = "worshipsync_last_sign_in_method";
const PENDING_EMAIL_CODE_SIGN_IN_METHOD_KEY =
  "worshipsync_pending_email_code_sign_in_method";
const PENDING_DESKTOP_AUTH_KEY = "worshipsync_pending_desktop_auth";
const PENDING_DESKTOP_EMAIL_RESEND_KEY = "worshipsync_desktop_email_resend";
const PENDING_PROVIDER_REDIRECT_KEY = "worshipsync_pending_provider_redirect";
let csrfToken = "";
let cachedHumanApiToken = "";
let humanApiTokenLoaded = false;
let humanApiTokenLoadPromise: Promise<string> | null = null;
let humanApiTokenMutationQueue: Promise<void> = Promise.resolve();
let humanApiTokenGeneration = 0;
let humanApiTokenRevision: number | null = null;

const isHumanApiCredential = (value: unknown): value is string =>
  typeof value === "string" && /^wsh_[A-Za-z0-9_-]{1,200}$/.test(value.trim());

const secureCredentialUnavailable = () => Object.assign(
  new Error("WorshipSync could not read secure sign-in storage. Check your OS keychain, then retry or restart the app."),
  { code: "HUMAN_CREDENTIAL_STORAGE_UNAVAILABLE" },
);

const isStaleCredentialOperation = (error: unknown) =>
  Boolean(error && typeof error === "object" && (error as { code?: unknown }).code === "HUMAN_CREDENTIAL_STALE_OPERATION");

const queueHumanApiTokenMutation = <T>(mutation: () => Promise<T>): Promise<T> => {
  const next = humanApiTokenMutationQueue.then(mutation, mutation);
  humanApiTokenMutationQueue = next.then(() => undefined, () => undefined);
  return next;
};

export type StoredServerSessionHint =
  | "human"
  | "workstation"
  | "display"
  | null;

/** Human sign-in method remembered for the login screen. */
export type StoredLastSignInMethod = "password" | "google" | "microsoft";

export type PendingProviderRedirectState = {
  method: Exclude<StoredLastSignInMethod, "password">;
  returnPath: string;
};

export const getPendingProviderRedirectState =
  (): PendingProviderRedirectState | null => {
    if (typeof window === "undefined") return null;
    try {
      const raw = sessionStorage.getItem(PENDING_PROVIDER_REDIRECT_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<PendingProviderRedirectState>;
      if (
        (parsed.method !== "google" && parsed.method !== "microsoft") ||
        typeof parsed.returnPath !== "string" ||
        !parsed.returnPath.trim()
      ) {
        return null;
      }
      return { method: parsed.method, returnPath: parsed.returnPath };
    } catch {
      return null;
    }
  };

export const setPendingProviderRedirectState = (
  state: PendingProviderRedirectState | null,
) => {
  if (typeof window === "undefined") return;
  try {
    if (!state) {
      sessionStorage.removeItem(PENDING_PROVIDER_REDIRECT_KEY);
      return;
    }
    sessionStorage.setItem(PENDING_PROVIDER_REDIRECT_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage failures in private mode/quota constraints.
  }
};

export const getLastSignInMethod = (): StoredLastSignInMethod | null => {
  if (typeof window === "undefined") return null;
  const raw = readStorage(LAST_SIGN_IN_METHOD_KEY);
  if (raw === "password" || raw === "google" || raw === "microsoft") {
    return raw;
  }
  return null;
};

export const setLastSignInMethod = (method: StoredLastSignInMethod) => {
  writeStorage(LAST_SIGN_IN_METHOD_KEY, method);
};

/**
 * Maps Firebase `UserInfo.providerId` values to the login-screen method key.
 */
export const inferLastSignInMethodFromProviderIds = (
  providerIds: readonly string[],
): StoredLastSignInMethod => {
  const set = new Set(providerIds);
  if (set.has("google.com")) return "google";
  if (set.has("microsoft.com")) return "microsoft";
  return "password";
};

/** Remember which sign-in path led to the pending email code step (OAuth vs password). */
export const setPendingEmailCodeSignInMethod = (
  method: StoredLastSignInMethod | null,
) => {
  if (typeof window === "undefined") return;
  try {
    if (!method) {
      sessionStorage.removeItem(PENDING_EMAIL_CODE_SIGN_IN_METHOD_KEY);
      return;
    }
    sessionStorage.setItem(PENDING_EMAIL_CODE_SIGN_IN_METHOD_KEY, method);
  } catch {
    // private mode / quota
  }
};

/** Read and clear the pending method once the email code step completes successfully. */
export const consumePendingEmailCodeSignInMethod =
  (): StoredLastSignInMethod | null => {
    if (typeof window === "undefined") return null;
    try {
      const raw = sessionStorage.getItem(PENDING_EMAIL_CODE_SIGN_IN_METHOD_KEY);
      sessionStorage.removeItem(PENDING_EMAIL_CODE_SIGN_IN_METHOD_KEY);
      if (raw === "password" || raw === "google" || raw === "microsoft") {
        return raw;
      }
      return null;
    } catch {
      return null;
    }
  };

const readStorage = (key: string) => {
  if (typeof window === "undefined") return "";
  return localStorage.getItem(key) || "";
};

const writeStorage = (key: string, value: string) => {
  if (typeof window === "undefined") return;
  if (!value) {
    localStorage.removeItem(key);
    return;
  }
  localStorage.setItem(key, value);
};

const readSessionStorage = (key: string) => {
  if (typeof window === "undefined") return "";
  try {
    return sessionStorage.getItem(key) || "";
  } catch {
    return "";
  }
};

const writeSessionStorage = (key: string, value: string) => {
  if (typeof window === "undefined") return;
  try {
    if (!value) {
      sessionStorage.removeItem(key);
      return;
    }
    sessionStorage.setItem(key, value.trim());
  } catch {
    // Quota or privacy mode — leave empty; operator prompt will run again.
  }
};

const createRuntimeSessionId = () => {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `ws_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
};

const getOrCreateRuntimeSessionId = () => {
  let id = readSessionStorage(RUNTIME_SESSION_ID_KEY);
  if (!id) {
    id = createRuntimeSessionId();
    writeSessionStorage(RUNTIME_SESSION_ID_KEY, id);
  }
  return id;
};

type WorkstationOperatorBinding = { runtimeId: string; name: string };

const readWorkstationOperatorBinding =
  (): WorkstationOperatorBinding | null => {
    if (typeof window === "undefined") return null;
    try {
      const raw = localStorage.getItem(WORKSTATION_OPERATOR_BINDING_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as unknown;
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        typeof (parsed as WorkstationOperatorBinding).runtimeId !== "string" ||
        typeof (parsed as WorkstationOperatorBinding).name !== "string"
      ) {
        return null;
      }
      return parsed as WorkstationOperatorBinding;
    } catch {
      return null;
    }
  };

const writeWorkstationOperatorBinding = (
  binding: WorkstationOperatorBinding | null,
) => {
  if (typeof window === "undefined") return;
  try {
    if (!binding || !binding.name.trim()) {
      localStorage.removeItem(WORKSTATION_OPERATOR_BINDING_KEY);
      return;
    }
    localStorage.setItem(
      WORKSTATION_OPERATOR_BINDING_KEY,
      JSON.stringify({
        runtimeId: binding.runtimeId,
        name: binding.name.trim(),
      }),
    );
  } catch {
    // ignore
  }
};

export const getOrCreateDeviceId = () => {
  const current = readStorage(DEVICE_ID_KEY);
  if (current) return current;
  const next = createRuntimeSessionId();
  writeStorage(DEVICE_ID_KEY, next);
  return next;
};

export const getWorkstationToken = () => readStorage(WORKSTATION_TOKEN_KEY);
export const setWorkstationToken = (value: string) =>
  writeStorage(WORKSTATION_TOKEN_KEY, value);
export const clearWorkstationToken = () =>
  writeStorage(WORKSTATION_TOKEN_KEY, "");

export const getDisplayToken = () => readStorage(DISPLAY_TOKEN_KEY);
export const setDisplayToken = (value: string) =>
  writeStorage(DISPLAY_TOKEN_KEY, value);
export const clearDisplayToken = () => writeStorage(DISPLAY_TOKEN_KEY, "");

/**
 * Loads the packaged Electron credential from OS-backed safeStorage. The old
 * localStorage entry is accepted once as a migration source, then removed only
 * after the encrypted write succeeds.
 */
export const loadHumanApiToken = (): Promise<string> => {
  if (!isPackagedElectronRenderer()) {
    if (typeof window !== "undefined") writeStorage(HUMAN_API_TOKEN_KEY, "");
    humanApiTokenGeneration += 1;
    cachedHumanApiToken = "";
    humanApiTokenLoaded = true;
    humanApiTokenRevision = null;
    return Promise.resolve("");
  }
  if (humanApiTokenLoaded) return Promise.resolve(cachedHumanApiToken);
  if (humanApiTokenLoadPromise) return humanApiTokenLoadPromise;

  humanApiTokenLoadPromise = (async () => {
    const generation = humanApiTokenGeneration;
    await humanApiTokenMutationQueue;
    const legacyTokenValue = readStorage(HUMAN_API_TOKEN_KEY).trim();
    const legacyToken = isHumanApiCredential(legacyTokenValue) ? legacyTokenValue : "";
    let snapshot: HumanCredentialSnapshot | null = null;
    try {
      const readResult = await window.electronAPI?.getHumanApiCredential?.() as
        HumanCredentialSnapshot | string | undefined;
      if (typeof readResult === "string") {
        // Previous packaged preload versions returned a string. Accept it during
        // upgrade, but use revision-aware IPC as soon as it is available.
        if (generation !== humanApiTokenGeneration) return cachedHumanApiToken;
        if (isHumanApiCredential(readResult)) {
          cachedHumanApiToken = readResult.trim();
          humanApiTokenLoaded = true;
          humanApiTokenRevision = null;
          writeStorage(HUMAN_API_TOKEN_KEY, "");
          return cachedHumanApiToken;
        }
        snapshot = { revision: 0, result: { status: "missing" } };
      } else if (readResult && typeof readResult === "object" &&
        Number.isSafeInteger((readResult as HumanCredentialSnapshot).revision) &&
        (readResult as HumanCredentialSnapshot).result) {
        snapshot = readResult as HumanCredentialSnapshot;
      } else {
        throw secureCredentialUnavailable();
      }
    } catch (error) {
      if (generation !== humanApiTokenGeneration) return cachedHumanApiToken;
      humanApiTokenLoaded = false;
      humanApiTokenRevision = null;
      const preservedToken = isHumanApiCredential(cachedHumanApiToken)
        ? cachedHumanApiToken
        : legacyToken;
      if (preservedToken) return preservedToken;
      throw error instanceof Error ? error : secureCredentialUnavailable();
    }
    if (generation !== humanApiTokenGeneration) return cachedHumanApiToken;
    if (!snapshot) throw secureCredentialUnavailable();
    humanApiTokenRevision = snapshot.revision;
    const secureResult: HumanCredentialReadResult = snapshot.result;
    if (secureResult.status === "unavailable") {
      humanApiTokenLoaded = false;
      humanApiTokenRevision = null;
      const preservedToken = isHumanApiCredential(cachedHumanApiToken)
        ? cachedHumanApiToken
        : legacyToken;
      if (preservedToken) return preservedToken;
      throw secureCredentialUnavailable();
    }
    if (secureResult.status === "present" && isHumanApiCredential(secureResult.credential)) {
      cachedHumanApiToken = secureResult.credential.trim();
      writeStorage(HUMAN_API_TOKEN_KEY, "");
      humanApiTokenLoaded = true;
      return cachedHumanApiToken;
    }

    if (legacyToken && window.electronAPI?.setHumanApiCredential) {
      try {
        const writeResult = await queueHumanApiTokenMutation(() =>
          window.electronAPI!.setHumanApiCredential!(legacyToken, snapshot!.revision),
        ) as HumanCredentialWriteResult | number | boolean;
        if (generation !== humanApiTokenGeneration) return cachedHumanApiToken;
        if (typeof writeResult === "object" && writeResult.status === "stale") {
          humanApiTokenRevision = writeResult.revision;
          cachedHumanApiToken = "";
          humanApiTokenLoaded = false;
          throw Object.assign(
            new Error("Credential storage changed in another WorshipSync window. Sign in again to save this session."),
            { code: "HUMAN_CREDENTIAL_STALE_OPERATION" },
          );
        }
        if (typeof writeResult === "object") humanApiTokenRevision = writeResult.revision;
        else if (typeof writeResult === "number") humanApiTokenRevision = writeResult;
        writeStorage(HUMAN_API_TOKEN_KEY, "");
        cachedHumanApiToken = legacyToken;
        humanApiTokenLoaded = true;
        return legacyToken;
      } catch (error) {
        // Preserve the pre-existing credential when OS encryption is
        // temporarily unavailable; never replace it with plaintext storage.
        humanApiTokenLoaded = false;
        if (isStaleCredentialOperation(error)) {
          cachedHumanApiToken = "";
          throw error;
        }
        cachedHumanApiToken = legacyToken;
        return legacyToken;
      }
    }
    cachedHumanApiToken = legacyToken;
    humanApiTokenLoaded = !legacyToken;
    if (legacyToken) return legacyToken;
    humanApiTokenLoaded = true;
    return "";
  })().finally(() => {
    humanApiTokenLoadPromise = null;
  });
  return humanApiTokenLoadPromise;
};

/** Synchronous in-memory accessor for UI diagnostics and legacy request helpers. */
export const getHumanApiToken = () => {
  if (!isPackagedElectronRenderer()) return "";
  if (humanApiTokenLoaded) return cachedHumanApiToken;
  return readStorage(HUMAN_API_TOKEN_KEY);
};

/** Persists Electron bearer credentials through the main process safeStorage bridge. */
export const setHumanApiToken = async (value: string) => {
  const token = String(value || "").trim();
  if (!token) return clearHumanApiToken();
  if (!/^wsh_[A-Za-z0-9_-]{1,200}$/.test(token)) {
    throw new Error("Human credential is invalid.");
  }
  if (!isPackagedElectronRenderer() || !window.electronAPI?.setHumanApiCredential) {
    throw new Error("Secure human credential storage is unavailable.");
  }
  if (humanApiTokenRevision === null) await loadHumanApiToken();
  if (humanApiTokenRevision === null) {
    throw secureCredentialUnavailable();
  }
  const generation = ++humanApiTokenGeneration;
  const writeResult = await queueHumanApiTokenMutation(() =>
    window.electronAPI!.setHumanApiCredential!(token, humanApiTokenRevision!),
  ) as HumanCredentialWriteResult | number | boolean;
  if (generation !== humanApiTokenGeneration) return;
  if (typeof writeResult === "object" && writeResult.status === "stale") {
    humanApiTokenRevision = writeResult.revision;
    cachedHumanApiToken = "";
    humanApiTokenLoaded = false;
    throw Object.assign(
      new Error("Credential storage changed in another WorshipSync window. Sign in again to save this session."),
      { code: "HUMAN_CREDENTIAL_STALE_OPERATION" },
    );
  }
  if (typeof writeResult === "object") humanApiTokenRevision = writeResult.revision;
  else if (typeof writeResult === "number") humanApiTokenRevision = writeResult;
  cachedHumanApiToken = token;
  humanApiTokenLoaded = true;
  writeStorage(HUMAN_API_TOKEN_KEY, "");
};

/** Clears secure and legacy Electron credential material, serialized after pending writes. */
export const clearHumanApiToken = () => {
  const generation = ++humanApiTokenGeneration;
  cachedHumanApiToken = "";
  humanApiTokenLoaded = true;
  if (typeof window === "undefined") return Promise.resolve();
  writeStorage(HUMAN_API_TOKEN_KEY, "");
  if (isPackagedElectronRenderer() && window.electronAPI?.clearHumanApiCredential) {
    return queueHumanApiTokenMutation(async () => {
      const nextRevision = await window.electronAPI!.clearHumanApiCredential!();
      humanApiTokenRevision = typeof nextRevision === "number" ? nextRevision : null;
      // Keep the synchronous accessor empty immediately after logout. Once the
      // main process confirms deletion, allow the next async load to observe
      // the authoritative missing state (and its new revision).
      if (generation === humanApiTokenGeneration) humanApiTokenLoaded = false;
    }).catch((error) => {
      // If deletion failed, do not reload a still-present old credential into
      // the renderer after logout.
      humanApiTokenLoaded = true;
      throw error;
    });
  }
  return Promise.resolve();
};

export const getStoredServerSessionHint = (): StoredServerSessionHint => {
  if (getWorkstationToken()) return "workstation";
  if (getDisplayToken()) return "display";
  if (readStorage("loggedIn") === "true") return "human";
  return null;
};

export const getOperatorName = () => readStorage(OPERATOR_NAME_KEY);
export const setOperatorNameStorage = (value: string) =>
  writeStorage(OPERATOR_NAME_KEY, value.trim());
export const clearOperatorNameStorage = () =>
  writeStorage(OPERATOR_NAME_KEY, "");

/**
 * Who is operating this workstation for this browser session (shared-PC safe).
 * Uses sessionStorage runtime id + localStorage binding so a full browser restart
 * clears the name even when Chrome restores sessionStorage for a tab.
 */
export const getWorkstationSessionOperatorName = () => {
  const runtimeId = getOrCreateRuntimeSessionId();
  const binding = readWorkstationOperatorBinding();
  if (!binding || binding.runtimeId !== runtimeId) {
    return "";
  }
  return binding.name;
};

export const setWorkstationSessionOperatorName = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed) {
    clearWorkstationSessionOperatorName();
    return;
  }
  const runtimeId = getOrCreateRuntimeSessionId();
  writeWorkstationOperatorBinding({ runtimeId, name: trimmed });
};

export const clearWorkstationSessionOperatorName = () => {
  writeWorkstationOperatorBinding(null);
  try {
    if (typeof window !== "undefined") {
      sessionStorage.removeItem("worshipsync_workstation_operator_session");
    }
  } catch {
    // ignore
  }
};

/** Removes pre–session-scoped operator data left in localStorage by older clients. */
export const clearLegacyWorkstationOperatorName = () =>
  writeStorage(OPERATOR_NAME_KEY, "");

export const getCsrfToken = () => csrfToken;
export const setCsrfToken = (value: string) => {
  csrfToken = value;
};
export const clearCsrfToken = () => {
  csrfToken = "";
};

export type PendingLinkState = {
  email: string;
  providerId: "google.com" | "microsoft.com";
  requiredMethods: string[];
};

export type PendingLinkCredentialState = {
  providerId: PendingLinkState["providerId"];
  credentialJson: Record<string, unknown> | string;
};

export type PendingDesktopAuthState = {
  desktopAuthId: string;
  desktopAuthSecret: string;
  provider: "google" | "microsoft";
  browserUrl: string;
  expiresAt: string;
  pollIntervalMs: number;
};

export const getPendingLinkState = (): PendingLinkState | null => {
  if (typeof window === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(PENDING_LINK_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingLinkState;
    if (
      typeof parsed?.email !== "string" ||
      (parsed.providerId !== "google.com" &&
        parsed.providerId !== "microsoft.com") ||
      !Array.isArray(parsed.requiredMethods)
    ) {
      return null;
    }
    return {
      email: parsed.email.trim(),
      providerId: parsed.providerId,
      requiredMethods: parsed.requiredMethods
        .filter((method): method is string => typeof method === "string")
        .map((method) => method.trim())
        .filter(Boolean),
    };
  } catch {
    return null;
  }
};

export const setPendingLinkState = (state: PendingLinkState | null) => {
  if (typeof window === "undefined") return;
  try {
    if (!state) {
      sessionStorage.removeItem(PENDING_LINK_STATE_KEY);
      return;
    }
    sessionStorage.setItem(
      PENDING_LINK_STATE_KEY,
      JSON.stringify({
        email: state.email.trim(),
        providerId: state.providerId,
        requiredMethods: state.requiredMethods,
      }),
    );
  } catch {
    // Ignore storage errors in private mode/quota constraints.
  }
};

export const getPendingLinkCredentialState =
  (): PendingLinkCredentialState | null => {
    if (typeof window === "undefined") return null;
    try {
      const raw = sessionStorage.getItem(PENDING_LINK_CREDENTIAL_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as PendingLinkCredentialState;
      const credentialJson = parsed?.credentialJson;
      if (
        (parsed?.providerId !== "google.com" &&
          parsed?.providerId !== "microsoft.com") ||
        ((typeof credentialJson !== "string" ||
          credentialJson.trim().length === 0) &&
          (typeof credentialJson !== "object" || credentialJson === null))
      ) {
        return null;
      }
      return {
        providerId: parsed.providerId,
        credentialJson,
      };
    } catch {
      return null;
    }
  };

export const setPendingLinkCredentialState = (
  state: PendingLinkCredentialState | null,
) => {
  if (typeof window === "undefined") return;
  try {
    if (!state) {
      sessionStorage.removeItem(PENDING_LINK_CREDENTIAL_KEY);
      return;
    }
    sessionStorage.setItem(
      PENDING_LINK_CREDENTIAL_KEY,
      JSON.stringify({
        providerId: state.providerId,
        credentialJson: state.credentialJson,
      }),
    );
  } catch {
    // Ignore storage errors in private mode/quota constraints.
  }
};

export const getPendingDesktopAuthState =
  (): PendingDesktopAuthState | null => {
    if (typeof window === "undefined") return null;
    try {
      const raw = sessionStorage.getItem(PENDING_DESKTOP_AUTH_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as PendingDesktopAuthState;
      if (
        !parsed ||
        typeof parsed.desktopAuthId !== "string" ||
        typeof parsed.desktopAuthSecret !== "string" ||
        typeof parsed.browserUrl !== "string" ||
        typeof parsed.expiresAt !== "string" ||
        typeof parsed.pollIntervalMs !== "number" ||
        (parsed.provider !== "google" && parsed.provider !== "microsoft")
      ) {
        return null;
      }
      return {
        desktopAuthId: parsed.desktopAuthId.trim(),
        desktopAuthSecret: parsed.desktopAuthSecret.trim(),
        provider: parsed.provider,
        browserUrl: parsed.browserUrl.trim(),
        expiresAt: parsed.expiresAt.trim(),
        pollIntervalMs: parsed.pollIntervalMs,
      };
    } catch {
      return null;
    }
  };

export const setPendingDesktopAuthState = (
  state: PendingDesktopAuthState | null,
) => {
  if (typeof window === "undefined") return;
  try {
    if (!state) {
      sessionStorage.removeItem(PENDING_DESKTOP_AUTH_KEY);
      return;
    }
    sessionStorage.setItem(PENDING_DESKTOP_AUTH_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage errors in private mode/quota constraints.
  }
};

/** Retained after browser handoff so packaged Electron can resend email codes without a Firebase session. */
export type PendingDesktopEmailResendState = {
  desktopAuthId: string;
  desktopAuthSecret: string;
};

export const getPendingDesktopEmailResendState =
  (): PendingDesktopEmailResendState | null => {
    if (typeof window === "undefined") return null;
    try {
      const raw = sessionStorage.getItem(PENDING_DESKTOP_EMAIL_RESEND_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as PendingDesktopEmailResendState;
      if (
        !parsed ||
        typeof parsed.desktopAuthId !== "string" ||
        typeof parsed.desktopAuthSecret !== "string"
      ) {
        return null;
      }
      return {
        desktopAuthId: parsed.desktopAuthId.trim(),
        desktopAuthSecret: parsed.desktopAuthSecret.trim(),
      };
    } catch {
      return null;
    }
  };

export const setPendingDesktopEmailResendState = (
  state: PendingDesktopEmailResendState | null,
) => {
  if (typeof window === "undefined") return;
  try {
    if (!state) {
      sessionStorage.removeItem(PENDING_DESKTOP_EMAIL_RESEND_KEY);
      return;
    }
    sessionStorage.setItem(
      PENDING_DESKTOP_EMAIL_RESEND_KEY,
      JSON.stringify({
        desktopAuthId: state.desktopAuthId.trim(),
        desktopAuthSecret: state.desktopAuthSecret.trim(),
      }),
    );
  } catch {
    // Ignore storage errors in private mode/quota constraints.
  }
};
