import { Capacitor } from "@capacitor/core";
import { isCapacitorNative } from "./environment";
import { getAuthenticatedSessionGeneration } from "../api/authErrorBus";
import {
  getNativeSecureString,
  initializeNativeSecureStorage,
  removeNativeSecureValue,
  removeNativeSecureValueIf,
  removeNativeSecureValueIfCurrent,
  setNativeSecureString,
  setNativeSecureStringIfCurrent,
} from "./secureNativeStorage";

const isNativeStorageDiagnosticsEnabled =
  import.meta.env?.DEV || import.meta.env?.MODE === "capacitor-development";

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
const NATIVE_PENDING_DESKTOP_AUTH_KEY = "worshipsync_native_pending_desktop_auth";
const PENDING_DESKTOP_EMAIL_RESEND_KEY = "worshipsync_desktop_email_resend";
const NATIVE_PENDING_DESKTOP_EMAIL_RESEND_KEY = "worshipsync_native_desktop_email_resend";
const PENDING_PROVIDER_REDIRECT_KEY = "worshipsync_pending_provider_redirect";
let csrfToken = "";
let nativeHumanApiToken: string | null = null;
let nativeAuthStorageInitialization: Promise<void> | null = null;

const captureCredentialOperationGuard = (isCurrent?: () => boolean) => {
  const generation = getAuthenticatedSessionGeneration();
  return () =>
    getAuthenticatedSessionGeneration() === generation &&
    (isCurrent?.() ?? true);
};

/** Load native bearer credentials before Firebase or API bootstrap starts. */
export const initializeAuthStorage = async (): Promise<void> => {
  if (!isCapacitorNative()) return;
  if (!nativeAuthStorageInitialization) {
    const generationAtStart = getAuthenticatedSessionGeneration();
    let initializationStage = "initialize secure storage";
    nativeAuthStorageInitialization = (async () => {
      await initializeNativeSecureStorage();
      initializationStage = "restore native authentication credential";
      const token = await getNativeSecureString(HUMAN_API_TOKEN_KEY);
      if (getAuthenticatedSessionGeneration() === generationAtStart) {
        nativeHumanApiToken = token;
      }
    })().catch((error: unknown) => {
      if (isNativeStorageDiagnosticsEnabled) {
        console.warn("[auth-storage] Native storage initialization failed", {
          platform: Capacitor.getPlatform(),
          stage: initializationStage,
          errorType: error instanceof Error ? error.name : typeof error,
        });
      }
      nativeAuthStorageInitialization = null;
      throw error;
    });
  }
  await nativeAuthStorageInitialization;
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

export const getHumanApiToken = () =>
  isCapacitorNative() ? nativeHumanApiToken : readStorage(HUMAN_API_TOKEN_KEY);
export const setHumanApiToken = async (
  value: string,
  options: { isCurrent?: () => boolean } = {},
): Promise<void> => {
  const isCurrent = captureCredentialOperationGuard(options.isCurrent);
  if (!isCurrent()) return;
  if (!isCapacitorNative()) {
    writeStorage(HUMAN_API_TOKEN_KEY, value);
    return;
  }
  await initializeAuthStorage();
  if (!isCurrent()) return;
  const stored = await setNativeSecureStringIfCurrent(
    HUMAN_API_TOKEN_KEY,
    value,
    isCurrent,
  );
  if (stored && isCurrent()) nativeHumanApiToken = value;
};
export const clearHumanApiToken = async (
  options: { isCurrent?: () => boolean } = {},
): Promise<void> => {
  const isCurrent = captureCredentialOperationGuard(options.isCurrent);
  if (!isCurrent()) return;
  if (!isCapacitorNative()) {
    writeStorage(HUMAN_API_TOKEN_KEY, "");
    return;
  }
  nativeHumanApiToken = null;
  await initializeAuthStorage();
  if (!isCurrent()) return;
  await removeNativeSecureValueIfCurrent(HUMAN_API_TOKEN_KEY, isCurrent);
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

const parsePendingDesktopAuthState = (raw: string | null): PendingDesktopAuthState | null => {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PendingDesktopAuthState>;
    if (
      typeof parsed.desktopAuthId !== "string" ||
      typeof parsed.desktopAuthSecret !== "string" ||
      typeof parsed.browserUrl !== "string" ||
      typeof parsed.expiresAt !== "string" ||
      typeof parsed.pollIntervalMs !== "number" ||
      (parsed.provider !== "google" && parsed.provider !== "microsoft")
    ) return null;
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
      return parsePendingDesktopAuthState(sessionStorage.getItem(PENDING_DESKTOP_AUTH_KEY));
    } catch {
      return null;
    }
  };

export const getNativePendingDesktopAuthState = async (): Promise<PendingDesktopAuthState | null> => {
  if (!isCapacitorNative()) return null;
  return parsePendingDesktopAuthState(await getNativeSecureString(NATIVE_PENDING_DESKTOP_AUTH_KEY));
};

export const setNativePendingDesktopAuthState = async (
  state: PendingDesktopAuthState | null,
  expectedDesktopAuthId?: string,
): Promise<void> => {
  if (!isCapacitorNative()) throw new Error("Native sign-in state requires the Capacitor app.");
  if (state) {
    await setNativeSecureString(NATIVE_PENDING_DESKTOP_AUTH_KEY, JSON.stringify(state));
    return;
  }
  if (expectedDesktopAuthId) {
    const currentValue = await getNativeSecureString(NATIVE_PENDING_DESKTOP_AUTH_KEY);
    const current = parsePendingDesktopAuthState(currentValue);
    if (current?.desktopAuthId !== expectedDesktopAuthId || !currentValue) return;
    await removeNativeSecureValueIf(NATIVE_PENDING_DESKTOP_AUTH_KEY, currentValue);
    return;
  }
  await removeNativeSecureValue(NATIVE_PENDING_DESKTOP_AUTH_KEY);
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

export const getNativePendingDesktopEmailResendState = async (): Promise<PendingDesktopEmailResendState | null> => {
  if (!isCapacitorNative()) return null;
  let raw: string | null;
  try {
    raw = await getNativeSecureString(NATIVE_PENDING_DESKTOP_EMAIL_RESEND_KEY);
  } catch {
    throw new Error("Could not read the saved email verification request from secure device storage. Restart WorshipSync before trying again.");
  }
  try {
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingDesktopEmailResendState>;
    if (typeof parsed.desktopAuthId !== "string" || typeof parsed.desktopAuthSecret !== "string") return null;
    return { desktopAuthId: parsed.desktopAuthId.trim(), desktopAuthSecret: parsed.desktopAuthSecret.trim() };
  } catch {
    return null;
  }
};

export const setNativePendingDesktopEmailResendState = async (
  state: PendingDesktopEmailResendState | null,
): Promise<void> => {
  if (!isCapacitorNative()) throw new Error("Native sign-in state requires the Capacitor app.");
  if (!state) {
    await removeNativeSecureValue(NATIVE_PENDING_DESKTOP_EMAIL_RESEND_KEY);
    return;
  }
  await setNativeSecureString(NATIVE_PENDING_DESKTOP_EMAIL_RESEND_KEY, JSON.stringify({
    desktopAuthId: state.desktopAuthId.trim(),
    desktopAuthSecret: state.desktopAuthSecret.trim(),
  }));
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
