import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { FirebaseError } from "firebase/app";
import {
  GoogleAuthProvider,
  OAuthProvider,
  createUserWithEmailAndPassword,
  fetchSignInMethodsForEmail,
  getRedirectResult,
  linkWithCredential,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signInWithCustomToken,
  signInWithEmailAndPassword,
  signOut,
  reload,
  type Auth,
  type AuthCredential,
  type User,
} from "firebase/auth";
import {
  Database,
  ref,
  onValue,
  Unsubscribe,
  set,
  onDisconnect,
} from "firebase/database";
import { Instance, ServiceTime, TimerInfo } from "../types";
import { useNavigate, useLocation } from "react-router-dom";
import { useDispatch } from "../hooks";
import generateRandomId from "../utils/generateRandomId";
import {
  clearChurchCreationAttemptId,
  getOrCreateChurchCreationAttemptId,
} from "../utils/churchCreationAttempt";
import { syncTimers } from "../store/timersSlice";
import { syncServicesFromRemote } from "../store/serviceTimesSlice";
import {
  beginActiveControllerPresence,
  getControllerPresenceScope,
  isFreshActiveControllerRecord,
  notifyActiveControllerPresenceChanged,
} from "../utils/activeControllerPresence";
import {
  AuthBootstrap,
  AuthApiError,
  createChurchAccount,
  createHumanSession,
  exchangeDesktopAuth as exchangeDesktopAuthRequest,
  forgotPassword as forgotPasswordRequest,
  getAuthBootstrap,
  getSharedDataToken,
  logoutSession,
  unlinkWorkstation as unlinkWorkstationRequest,
  SessionKind,
  updateWorkstationOperator,
  updateHumanProfile,
  acknowledgeHumanFeatureHint,
  updateHumanNotificationPreferences,
  verifyEmailCode as verifyEmailCodeRequest,
  resendEmailCode as resendEmailCodeRequest,
} from "../api/auth";
import {
  getAuthenticatedSessionOwner,
  getAuthenticatedSessionGeneration,
  invalidateAuthenticatedSessionGeneration,
  registerAuthRecoveryHandler,
  setAuthenticatedSessionExpected,
} from "../api/authErrorBus";
import type {
  ChurchBranding,
  CurrentServiceWorkspaceConfig,
  EmailCodeChallengeFields,
  MemberNotifications,
  MemberPermissions,
  ControllerAccess,
  NotificationCategory,
  NotificationPreference,
} from "../api/authTypes";

import {
  BibleDisplayInfo,
  OverlayInfo,
  Presentation as PresentationType,
} from "../types";
import { ActionCreators } from "redux-undo";
import { canEditSongContent, normalizeControllerAccess } from "../utils/accessTiers";
import {
  AUTH_SIGN_IN_AGAIN_MESSAGE,
  AUTH_VERIFY_DEVICE_MESSAGE,
  getDesktopSignInErrorMessage,
  getForgotPasswordErrorMessage,
  getResendEmailCodeErrorMessage,
  getSignInFlowErrorMessage,
  getVerifyEmailCodeErrorMessage,
  SIGN_IN_UNEXPECTED_RESPONSE,
} from "../utils/authUserMessages";
import { recordStartupDiagnostic } from "../utils/startupDiagnostics";
import {
  clearCsrfToken,
  clearDisplayToken,
  clearHumanApiToken,
  clearLegacyWorkstationOperatorName,
  clearOperatorNameStorage,
  clearWorkstationSessionOperatorName,
  clearWorkstationToken,
  setCsrfToken,
  setHumanApiToken,
  getDisplayToken,
  getOperatorName,
  getOrCreateDeviceId,
  getPendingLinkCredentialState,
  getPendingLinkState,
  getWorkstationSessionOperatorName,
  getWorkstationToken,
  type PendingLinkCredentialState,
  consumePendingEmailCodeSignInMethod,
  inferLastSignInMethodFromProviderIds,
  setLastSignInMethod,
  setPendingEmailCodeSignInMethod,
  setPendingLinkCredentialState,
  setPendingLinkState,
  setOperatorNameStorage,
  setPendingDesktopEmailResendState,
  getNativePendingDesktopEmailResendState,
  setNativePendingDesktopEmailResendState,
  setWorkstationSessionOperatorName,
  getPendingDesktopEmailResendState,
  getPendingProviderRedirectState,
  setPendingProviderRedirectState,
} from "../utils/authStorage";
import {
  getHumanAuth,
  getSharedDataAuth,
  getSharedDataDatabase,
} from "../firebase/apps";
import { getChurchDataPath } from "../utils/firebasePaths";
import { nestSlashPathOutputs } from "../utils/nestSlashPathOutputs";
import { recordPresentationDiagnostic } from "../utils/presentationDiagnostics";
import { withBootstrapTimeout } from "../utils/bootstrapTimeout";
import { MAX_INITIAL_SESSION_RETRIES } from "../constants";
import { backoff } from "../utils/generalUtils";
import {
  isElectron,
  isCapacitorNative,
  isPackagedElectronRenderer,
  reloadElectronDisplayWindows,
  usesHumanBearerAuthentication,
} from "../utils/environment";
import {
  getAuthClientPlatform,
  getAuthClientType,
  getTrustedDeviceLabel,
} from "../utils/deviceInfo";
import {
  getHumanPostAuthPath,
  isPostAuthDestination,
  sanitizeAuthRedirectTo,
} from "../utils/authRedirectPath";
import { resolveAccountDisplayNameForAudit } from "../utils/displayName";
import { setAuditSnapshot } from "../utils/pouchAudit";
import {
  emptyChurchBranding,
  normalizeChurchBranding,
} from "../utils/churchBranding";
import type { ChurchIntegrations } from "../types/integrations";
import { createDefaultChurchIntegrations } from "../types/integrations";
import { normalizeChurchIntegrations } from "../utils/churchIntegrations";
import {
  createDefaultCurrentServiceWorkspace,
  normalizeCurrentServiceWorkspace,
} from "../utils/currentServiceWorkspace";
import { setServerTimeOffset } from "../utils/serverTime";
import {
  isFirebasePermissionDenied,
  setFirebaseDiagnosticContext,
  subscribeWithPermissionRetry,
} from "../utils/firebaseListeners";
import { shouldInitializePresentationRuntime } from "../utils/platformCapabilities";
import { notifyFirebaseWriteSessionChanged } from "../utils/firebaseWriteSession";
import { getAuthErrorDetails, logAuthDiagnostic } from "../utils/authDiagnostics";
// import { useRealtimeDatabaseHealthCheck } from "@/hooks/useRealtimeDatabaseHealthCheck";

/** Firebase client calls are Promise-like in production but may return void in tests. */
function signOutFirebaseAuth(auth: Auth): Promise<void> {
  return Promise.resolve(signOut(auth)).catch(() => undefined);
}

function settleFirebaseWrite<T>(value: T | PromiseLike<T>): Promise<void> {
  return Promise.resolve(value)
    .then(() => { })
    .catch(() => { });
}

function getPresenceSurface(pathname: string): "controller" | "display" | null {
  if (
    pathname.startsWith("/controller") ||
    pathname.startsWith("/aux-controller") ||
    pathname.startsWith("/overlay-controller") ||
    pathname.startsWith("/board-controller") ||
    pathname.startsWith("/credits-editor") ||
    pathname.startsWith("/teams") ||
    pathname.startsWith("/boards/controller") ||
    pathname === "/home" ||
    pathname.startsWith("/account")
  ) {
    return "controller";
  }

  if (
    pathname === "/projector" ||
    pathname === "/projector-full" ||
    pathname === "/monitor" ||
    pathname === "/stream" ||
    pathname === "/stream-info" ||
    pathname === "/credits" ||
    pathname === "/boards/display" ||
    pathname.startsWith("/boards/present/")
  ) {
    return "display";
  }

  return null;
}

const CHURCH_BRANDING_PERMISSION_LISTEN_RETRY_MAX = 12;
const CHURCH_BRANDING_SHARED_TOKEN_REMINT_MAX = 2;
/** After fast retries fail, re-subscribe on this interval before considering another remint. */
const CHURCH_INTEGRATIONS_LISTEN_RECOVERY_MS = 30_000;
/** Remint shared auth only every N slow recoveries (~3 minutes at 30s listen retries). */
const CHURCH_INTEGRATIONS_REMINT_EVERY_N_RECOVERIES = 6;

const brandingListenRetryDelayMs = (zeroBasedAttempt: number) =>
  Math.min(2500, 100 * 2 ** Math.min(zeroBasedAttempt, 6));


async function awaitSharedRealtimeAuthReady(auth: Auth) {
  try {
    await auth.authStateReady?.();
    const user = auth.currentUser;
    if (user) {
      await user.getIdToken(true);
    }
  } catch {
    // Tests stub `getSharedDataAuth()` with a partial object; production Auth is full-featured.
  }
}

type HumanFirebaseAuthResult =
  | { status: "success"; user: User }
  | { status: "requires-existing-method" }
  /** Full-page OAuth navigation started; current tab is about to leave the app. */
  | { status: "redirect-started" }
  /** Redirect completion was requested, but Firebase had no result to consume. */
  | { status: "redirect-not-completed" };

const getCredentialJsonValue = (
  credentialJson: Record<string, unknown>,
  ...keys: string[]
) => {
  for (const key of keys) {
    const value = credentialJson[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return "";
};

const getBootstrapSessionOwner = (bootstrap: AuthBootstrap | null | undefined) => {
  if (!bootstrap?.authenticated) return null;
  return JSON.stringify([
    bootstrap.sessionKind,
    bootstrap.user?.uid || "",
    bootstrap.churchId || "",
    bootstrap.database || "",
    bootstrap.device?.deviceId || "",
  ]);
};

const serializePendingLinkCredential = (
  providerId: "google.com" | "microsoft.com",
  credential: AuthCredential,
): PendingLinkCredentialState | null => {
  const credentialJson =
    typeof (credential as { toJSON?: () => unknown }).toJSON === "function"
      ? (credential as { toJSON: () => unknown }).toJSON()
      : null;
  if (typeof credentialJson === "string") {
    return { providerId, credentialJson };
  }
  if (typeof credentialJson !== "object" || credentialJson === null) {
    return null;
  }
  return {
    providerId,
    credentialJson: credentialJson as Record<string, unknown>,
  };
};

const restorePendingLinkCredential = (
  storedCredential: ReturnType<typeof getPendingLinkCredentialState>,
) => {
  if (!storedCredential) {
    return null;
  }
  const credentialJson =
    typeof storedCredential.credentialJson === "string"
      ? JSON.parse(storedCredential.credentialJson)
      : storedCredential.credentialJson;
  if (typeof credentialJson !== "object" || credentialJson === null) {
    return null;
  }

  const idToken = getCredentialJsonValue(
    credentialJson,
    "idToken",
    "oauthIdToken",
  );
  const accessToken = getCredentialJsonValue(
    credentialJson,
    "accessToken",
    "oauthAccessToken",
  );

  if (storedCredential.providerId === "google.com") {
    if (!idToken && !accessToken) {
      return null;
    }
    return GoogleAuthProvider.credential(idToken || null, accessToken || null);
  }

  if (!idToken && !accessToken) {
    return null;
  }

  const provider = new OAuthProvider("microsoft.com");
  if (idToken) {
    return provider.credential({
      idToken,
      accessToken: accessToken || undefined,
    });
  }
  return provider.credential({
    accessToken: accessToken || undefined,
  });
};

const POPUP_REDIRECT_FALLBACK_ERROR_CODES = new Set([
  "auth/popup-blocked",
  "auth/operation-not-supported-in-this-environment",
]);

type LoginStateType = "idle" | "loading" | "error" | "success" | "guest";
type BootstrapStatus = "loading" | "ready";
type AuthServerStatus = "checking" | "online" | "offline";
type ChurchBrandingStatus = "loading" | "ready";
type ChurchIntegrationsStatus = "loading" | "ready";
type CurrentServiceWorkspaceStatus = "loading" | "ready";
export type HumanAuthMethod = "password" | "google" | "microsoft";

export type AccessType = ControllerAccess;
type GlobalInfoContextType = {
  authenticateHumanWithFirebase: ({
    method,
    email,
    password,
    interaction,
  }: {
    method: HumanAuthMethod;
    email?: string;
    password?: string;
    interaction?: "popup" | "redirect";
  }) => Promise<HumanFirebaseAuthResult>;
  login: ({
    method,
    email,
    password,
    interaction,
    redirectOnly,
  }: {
    method: HumanAuthMethod;
    email?: string;
    password?: string;
    interaction?: "popup" | "redirect";
    redirectOnly?: boolean;
  }) => Promise<EmailCodeChallengeFields>;
  completeDesktopExchange: ({
    desktopAuthId,
    desktopAuthSecret,
    exchangeCode,
    method,
  }: {
    desktopAuthId: string;
    desktopAuthSecret: string;
    exchangeCode: string;
    method: Exclude<HumanAuthMethod, "password">;
  }) => Promise<boolean>;
  claimEmailVerificationChallenge: (pendingAuthId: string) => void;
  verifyEmailCode: ({
    pendingAuthId,
    code,
  }: {
    pendingAuthId: string;
    code: string;
  }) => Promise<boolean>;
  resendEmailCode: ({
    pendingAuthId,
  }: {
    pendingAuthId: string;
  }) => Promise<EmailCodeChallengeFields>;
  createChurchAccount: ({
    method,
    churchName,
    adminName,
    adminEmail,
    password,
  }: {
    method: HumanAuthMethod;
    churchName: string;
    adminName: string;
    adminEmail?: string;
    password?: string;
  }) => Promise<EmailCodeChallengeFields>;
  forgotPassword: (email: string) => Promise<void>;
  logout: () => Promise<void>;
  unlinkCurrentWorkstation: () => Promise<void>;
  /** Shared workstation: clear operator for handoff; keeps device link and church session. */
  endWorkstationOperatorSession: () => Promise<void>;
  enterGuestMode: (nextPath?: string) => void;
  exitGuestMode: (nextPath?: string) => void;
  loginState: LoginStateType;
  bootstrapStatus: BootstrapStatus;
  authServerStatus: AuthServerStatus;
  authServerRetryCount: number;
  sessionKind: SessionKind;
  userId: string;
  user: string;
  /** Account email when session has a human user (from bootstrap). */
  userEmail: string;
  linkedAuthMethods: string[];
  pendingLinkState: ReturnType<typeof getPendingLinkState>;
  clearPendingLinkState: () => void;
  database: string;
  uploadPreset: string;
  setLoginState: (val: LoginStateType) => void;
  firebaseDb: Database | undefined;
  /**
   * True once this renderer has authenticated and the shared-data Firebase
   * token is valid for the current scope. Gate church-data RTDB listeners on
   * this so they don't attach before auth and get cancelled by the rules.
   */
  sharedDataReady: boolean;
  /** True only while this renderer has a live Firebase Realtime Database connection. */
  realtimeConnected?: boolean;
  /**
   * Last Firebase-confirmed manual Hide Content state per stream output.
   * `confirmed` becomes false while presentation listeners are reconnecting;
   * values are kept in memory only so operators can retain the warning.
   */
  contentHiddenByOutput?: Record<string, { hidden: boolean; confirmed: boolean }>;
  hostId: string;
  activeInstances: Instance[];
  /** @deprecated Controller compatibility alias. New authorization uses controllerAccess. */
  access: AccessType;
  controllerAccess: ControllerAccess;
  permissions: MemberPermissions;
  canViewTeams: boolean;
  /** Broad Teams read boundary for sections that include church-wide data. */
  hasBroadTeamsReadAccess: boolean;
  /** Full church-wide SSE access; selected-team and roster-derived reads use REST. */
  canUseTeamsLiveSync: boolean;
  canEditTeams: boolean;
  canEditServices: boolean;
  /**
   * Narrower than canViewTeams: also true for a view-only paired workstation
   * (permissions.services === "view"). Gate Service Plan *viewing* on this,
   * not canViewTeams — that flag also covers the Teams roster, which carries
   * member PII unless the workstation has the booth (service workspace) grant.
   */
  canViewServices: boolean;
  canViewTeam?: (teamId: string) => boolean;
  canEditTeam?: (teamId: string) => boolean;
  churchId: string;
  churchName: string;
  churchStatus: string;
  recoveryEmail: string;
  churchBranding: ChurchBranding;
  churchBrandingStatus: ChurchBrandingStatus;
  churchIntegrations: ChurchIntegrations;
  churchIntegrationsStatus: ChurchIntegrationsStatus;
  currentServiceWorkspace: CurrentServiceWorkspaceConfig;
  currentServiceWorkspaceStatus: CurrentServiceWorkspaceStatus;
  /** Re-auth shared RTDB and resubscribe integrations (e.g. after OAuth connect). */
  refreshChurchIntegrationsSync: () => void;
  role: string;
  authError: string;
  clearAuthError: () => void;
  /** Set when session restore needs email verification; Login should open the code step. */
  pendingEmailVerificationId: string | null;
  pendingEmailVerificationEmail: string | null;
  clearPendingEmailVerification: () => void;
  operatorName: string;
  device: AuthBootstrap["device"] | null;
  setOperatorName: (value: string) => void;
  /** True only when fresh authenticated server state was applied. */
  refreshAuthBootstrap: (options?: { requireFresh?: boolean }) => Promise<boolean>;
  refreshPresentationListeners: () => void;
  updateSelfDisplayName: (displayName: string) => Promise<boolean>;
  /** Categories to offer this person, server-derived so the catalog has one owner. */
  notificationCategories: NotificationCategory[];
  /** Stored tri-state per category; "default" resolves at send time. */
  notificationPreferences: MemberNotifications;
  setNotificationPreference: (
    category: NotificationCategory,
    enabled: boolean
  ) => Promise<boolean>;
  acknowledgedFeatureHints?: string[];
  acknowledgeFeatureHint?: (featureId: string) => Promise<boolean>;
};

/** Every category unset; "default" resolves per category at send time. */
const emptyNotificationPreferences: MemberNotifications = {
  scheduleAssignments: "default",
  availabilityRequests: "default",
  scheduleReminders: "default",
  scheduleResponses: "default",
  intakeSubmissions: "default",
};

export const GlobalInfoContext = createContext<GlobalInfoContextType | null>(
  null
);

type globalFireBaseInfoType = {
  db: Database | undefined;
  isConnected: boolean;
  /** Current session may persist controller song content to its local PouchDB. */
  canWriteSongContent: boolean;
  writeCapabilities: {
    presentation: boolean;
    timers: boolean;
    /** Controller/operator writes for service timer and display runtime state. */
    serviceRuntime: boolean;
    /** Services-management writes for service definitions and planning data. */
    serviceManagement: boolean;
  };
  user: string;
  database: string;
  churchId: string;
};

export const globalFireDbInfo: globalFireBaseInfoType = {
  db: undefined,
  isConnected: false,
  canWriteSongContent: false,
  writeCapabilities: {
    presentation: false,
    timers: false,
    serviceRuntime: false,
    serviceManagement: false,
  },
  user: "Demo",
  database: "demo",
  churchId: "",
};

let writeAuthorityRevision = 0;
let observedWriteAuthority = JSON.stringify([
  globalFireDbInfo.user,
  globalFireDbInfo.database,
  globalFireDbInfo.churchId,
  globalFireDbInfo.writeCapabilities,
]);

export const getWriteAuthorityRevision = () => writeAuthorityRevision;

const setGlobalWriteCapabilities = (capabilities: globalFireBaseInfoType["writeCapabilities"]) => {
  const nextAuthority = JSON.stringify([
    globalFireDbInfo.user,
    globalFireDbInfo.database,
    globalFireDbInfo.churchId,
    capabilities,
  ]);
  const authorityChanged = nextAuthority !== observedWriteAuthority;
  observedWriteAuthority = nextAuthority;
  globalFireDbInfo.writeCapabilities = capabilities;
  if (authorityChanged) {
    writeAuthorityRevision += 1;
    notifyFirebaseWriteSessionChanged();
  }
};

const setGlobalFirebaseDatabase = (database: Database | undefined) => {
  if (globalFireDbInfo.db === database) return;
  globalFireDbInfo.db = database;
  notifyFirebaseWriteSessionChanged();
};

const setGlobalFirebaseConnection = (connected: boolean) => {
  if (globalFireDbInfo.isConnected === connected) return;
  globalFireDbInfo.isConnected = connected;
  notifyFirebaseWriteSessionChanged();
};

const HOST_ID_STORAGE_KEY = "worshipsync_host_id";

const getStableHostId = () => {
  const win = window as unknown as { __globalHostId?: string };
  if (win.__globalHostId) {
    return win.__globalHostId;
  }

  let hostId = "";
  try {
    hostId = window.sessionStorage.getItem(HOST_ID_STORAGE_KEY) || "";
  } catch {
    hostId = "";
  }

  if (!hostId) {
    hostId = generateRandomId();
    try {
      window.sessionStorage.setItem(HOST_ID_STORAGE_KEY, hostId);
    } catch {
      // Ignore sessionStorage failures and continue with the in-memory id.
    }
  }

  win.__globalHostId = hostId;
  return hostId;
};

export const globalHostId = getStableHostId();

const GlobalInfoProvider = ({ children }: { children: React.ReactNode }) => {
  const [firebaseDb, setFirebaseDb] = useState<Database | undefined>();
  const [isSharedDataReady, setIsSharedDataReady] = useState(false);
  const [realtimeConnected, setRealtimeConnected] = useState(false);
  const [contentHiddenByOutput, setContentHiddenByOutput] = useState<
    Record<string, { hidden: boolean; confirmed: boolean }>
  >({});
  const contentHiddenStatusScopeRef = useRef<string | null>(null);
  const presentationListenerGenerationRef = useRef(0);
  const contentHiddenFreshnessCleanupRef = useRef<() => void>(() => {});
  const [authenticatedSharedDataScope, setAuthenticatedSharedDataScope] =
    useState<string | null>(null);
  const [sharedDataTokenRemintNonce, setSharedDataTokenRemintNonce] =
    useState(0);
  const [loginState, setLoginState] = useState<LoginStateType>("loading");
  const [bootstrapStatus, setBootstrapStatus] =
    useState<BootstrapStatus>("loading");
  const bootstrapStatusRef = useRef(bootstrapStatus);
  bootstrapStatusRef.current = bootstrapStatus;
  const [authServerStatus, setAuthServerStatus] =
    useState<AuthServerStatus>("checking");
  const [authServerRetryCount, setAuthServerRetryCount] = useState(0);
  const [sessionKind, setSessionKind] = useState<SessionKind>(null);
  const [userId, setUserId] = useState("");
  const [user, setUser] = useState("Demo");
  const [userEmail, setUserEmail] = useState("");
  const [linkedAuthMethods, setLinkedAuthMethods] = useState<string[]>([]);
  const [pendingLinkState, setPendingLinkStateLocal] = useState<
    ReturnType<typeof getPendingLinkState>
  >(null);
  const [database, setDatabase] = useState("demo");
  const [uploadPreset, setUploadPreset] = useState("bpqu4ma5");
  const [access, setAccess] = useState<AccessType>("full");
  const [permissions, setPermissions] = useState<MemberPermissions>({
    teams: "none",
    services: "none",
  });
  const [churchId, setChurchId] = useState("");
  const [churchName, setChurchName] = useState("");
  const [churchStatus, setChurchStatus] = useState("active");
  const [recoveryEmail, setRecoveryEmail] = useState("");
  const [churchBranding, setChurchBranding] = useState<ChurchBranding>(
    emptyChurchBranding()
  );
  const [churchBrandingStatus, setChurchBrandingStatus] =
    useState<ChurchBrandingStatus>("loading");
  const [churchBrandingListenGeneration, setChurchBrandingListenGeneration] =
    useState(0);
  const [churchIntegrations, setChurchIntegrations] =
    useState<ChurchIntegrations>(createDefaultChurchIntegrations());
  const [churchIntegrationsStatus, setChurchIntegrationsStatus] =
    useState<ChurchIntegrationsStatus>("loading");
  const [churchIntegrationsListenGeneration, setChurchIntegrationsListenGeneration] =
    useState(0);
  const [currentServiceWorkspace, setCurrentServiceWorkspace] =
    useState<CurrentServiceWorkspaceConfig>(
      createDefaultCurrentServiceWorkspace(),
    );
  const [currentServiceWorkspaceStatus, setCurrentServiceWorkspaceStatus] =
    useState<CurrentServiceWorkspaceStatus>("loading");
  const [role, setRole] = useState("");
  // One tri-state per category. Which are *offered* comes from the server
  // (`notificationCategories`) rather than being hardcoded here, so adding a
  // category or changing who sees it does not need a client release.
  const [notificationPreferences, setNotificationPreferences] =
    useState<MemberNotifications>(emptyNotificationPreferences);
  const [acknowledgedFeatureHints, setAcknowledgedFeatureHints] = useState<string[]>([]);
  const [notificationCategories, setNotificationCategories] = useState<
    NotificationCategory[]
  >([]);
  const [authError, setAuthError] = useState("");
  const [pendingEmailVerificationId, setPendingEmailVerificationId] =
    useState<string | null>(null);
  const [pendingEmailVerificationEmail, setPendingEmailVerificationEmail] =
    useState<string | null>(null);
  const [operatorName, setOperatorNameState] = useState("");
  const [device, setDevice] = useState<AuthBootstrap["device"] | null>(null);
  /** Firebase Auth profile display name; kept in sync for audit + toolbar (see UserSection). */
  const [humanAuthDisplayName, setHumanAuthDisplayName] = useState("");

  const [activeInstances, setActiveInstances] = useState<Instance[]>([]);
  const canEditTeams = role === "admin" || permissions.teams === "edit";
  const canEditServices = role === "admin" || permissions.services === "edit";
  const canEditTeam = useCallback(
    (teamId: string) =>
      canEditTeams || permissions.teamScopes?.[teamId] === "edit",
    [canEditTeams, permissions.teamScopes],
  );
  const canViewTeam = useCallback(
    (teamId: string) =>
      canEditTeam(teamId) || permissions.teamScopes?.[teamId] === "view",
    [canEditTeam, permissions.teamScopes],
  );
  const hasScopedTeamsAccess =
    Object.keys(permissions.teamScopes || {}).length > 0;
  const canViewTeams =
    canEditTeams ||
    permissions.teams === "view" ||
    hasScopedTeamsAccess;
  const hasBroadTeamsReadAccess =
    role === "admin" ||
    permissions.teams === "edit";
  const canUseTeamsLiveSync =
    (sessionKind === "human" ||
      (sessionKind === "workstation" &&
        (device?.serviceWorkspaceAccess === true ||
          (permissions.services === "edit" &&
            (permissions.teams === "view" || permissions.teams === "edit"))))) &&
    hasBroadTeamsReadAccess;
  const canViewServices =
    role === "admin" ||
    canEditServices ||
    permissions.services === "view";
  const pendingLinkCredentialRef = useRef<AuthCredential | null>(null);
  const emailVerificationChallengeGenerationRef = useRef(0);
  const emailVerificationOwnerRef = useRef<{
    pendingAuthId: string;
    generation: number;
  } | null>(null);
  const emailVerificationRequestGenerationRef = useRef(0);
  const emailVerificationRequestRef = useRef<Promise<boolean> | null>(null);
  const staleEmailVerificationSessionCsrfRef = useRef<string | null>(null);
  const instanceRef = useRef<ReturnType<typeof ref> | null>(null);
  const hasRehydratedTimersRef = useRef(false);
  const hasRehydratedServiceTimesRef = useRef(false);
  const sharedDataAuthRequestIdRef = useRef(0);
  const sharedDataAuthChainRef = useRef<Promise<void>>(Promise.resolve());
  const firebaseUserCorrelationRef = useRef<{
    uid: string;
    correlationId: string;
  } | null>(null);
  const updateFirebaseDiagnosticContextRef = useRef<
    (options?: {
      authGeneration?: number;
      firebaseUid?: string | null;
      scopeReady?: boolean;
    }) => string | null
  >(() => null);
  const churchBrandingGateKeyRef = useRef("");
  const churchBrandingPermissionRetryRef = useRef(0);
  const churchBrandingRemintAttemptsRef = useRef(0);
  const churchIntegrationsGateKeyRef = useRef("");
  const churchIntegrationsPermissionRetryRef = useRef(0);
  const churchIntegrationsRemintAttemptsRef = useRef(0);
  const churchIntegrationsHasLiveSnapshotRef = useRef(false);
  const churchIntegrationsSlowRecoveryAttemptRef = useRef(0);
  const wasRealtimeConnectedRef = useRef(false);
  const location = useLocation();
  const startsPresentationRuntime = shouldInitializePresentationRuntime(
    location.pathname,
  );
  const presenceSurface = useMemo(
    () => getPresenceSurface(location.pathname),
    [location.pathname]
  );
  const isOnHumanPath = presenceSurface === "controller";

  const hostId = useMemo(() => globalHostId, []);
  const firebaseRendererContextRef = useRef<{
    rendererId: string;
    surface: ReturnType<typeof getPresenceSurface>;
  }>({ rendererId: hostId, surface: presenceSurface });
  firebaseRendererContextRef.current = {
    rendererId: hostId,
    surface: presenceSurface,
  };

  useEffect(() => {
    if (sessionKind !== "human") {
      setHumanAuthDisplayName("");
      return;
    }
    const auth = getHumanAuth();
    const unsub = onAuthStateChanged(auth, (u) => {
      setHumanAuthDisplayName(u?.displayName?.trim() || "");
    });
    return () => unsub();
  }, [sessionKind]);

  const sharedDataSessionScope = useMemo(
    () =>
      JSON.stringify({
        loginState,
        sessionKind,
        churchId,
        database,
        access,
        userId,
        deviceId: device?.deviceId || "",
      }),
    [access, churchId, database, device?.deviceId, loginState, sessionKind, userId]
  );
  const isSharedDataScopeReady = useMemo(
    () =>
      loginState === "success" &&
      isSharedDataReady &&
      authenticatedSharedDataScope === sharedDataSessionScope,
    [
      authenticatedSharedDataScope,
      isSharedDataReady,
      loginState,
      sharedDataSessionScope,
    ]
  );

  useEffect(() => {
    churchBrandingRemintAttemptsRef.current = 0;
    churchIntegrationsRemintAttemptsRef.current = 0;
    wasRealtimeConnectedRef.current = false;
  }, [sharedDataSessionScope]);

  updateFirebaseDiagnosticContextRef.current = (options = {}) => {
    const firebaseUid =
      options.firebaseUid === undefined
        ? getSharedDataAuth().currentUser?.uid
        : options.firebaseUid;
    if (
      firebaseUid &&
      firebaseUserCorrelationRef.current?.uid !== firebaseUid
    ) {
      firebaseUserCorrelationRef.current = {
        uid: firebaseUid,
        correlationId: `firebase-user-${generateRandomId()}`,
      };
    }
    const firebaseUserCorrelationId = firebaseUid
      ? (firebaseUserCorrelationRef.current?.correlationId ?? null)
      : null;
    setFirebaseDiagnosticContext({
      rendererId: hostId,
      sessionKind,
      access,
      surface: presenceSurface,
      authGeneration:
        options.authGeneration ?? sharedDataAuthRequestIdRef.current,
      firebaseUserCorrelationId,
      scopeReady: options.scopeReady ?? isSharedDataScopeReady,
    });
    return firebaseUserCorrelationId;
  };

  useEffect(() => {
    updateFirebaseDiagnosticContextRef.current();
  }, [access, hostId, isSharedDataScopeReady, presenceSurface, sessionKind]);

  useEffect(() => {
    setAuditSnapshot({
      userId,
      sessionKind,
      operatorName,
      deviceLabel: device?.label?.trim() || "",
      userEmail,
      displayName: resolveAccountDisplayNameForAudit({
        sessionKind,
        user,
        firebaseHumanDisplayName: humanAuthDisplayName,
      }),
    });
  }, [
    userId,
    sessionKind,
    operatorName,
    device?.label,
    userEmail,
    user,
    humanAuthDisplayName,
  ]);

  const onValueRef = useRef<{
    projectorInfo: Unsubscribe | undefined;
    monitorInfo: Unsubscribe | undefined;
    streamInfo: Unsubscribe | undefined;
    stream_bibleInfo: Unsubscribe | undefined;
    stream_participantOverlayInfo: Unsubscribe | undefined;
    stream_stbOverlayInfo: Unsubscribe | undefined;
    stream_qrCodeOverlayInfo: Unsubscribe | undefined;
    stream_imageOverlayInfo: Unsubscribe | undefined;
    stream_formattedTextDisplayInfo: Unsubscribe | undefined;
    stream_boardPostStreamInfo: Unsubscribe | undefined;
    stream_itemContentBlocked: Unsubscribe | undefined;
    monitorBoardAliasId: Unsubscribe | undefined;
    projectorBoardAliasId: Unsubscribe | undefined;
    outputs: Unsubscribe | undefined;
    timerInfo: Unsubscribe | undefined;
    serviceTimes: Unsubscribe | undefined;
  }>({
    projectorInfo: undefined,
    monitorInfo: undefined,
    streamInfo: undefined,
    stream_bibleInfo: undefined,
    stream_participantOverlayInfo: undefined,
    stream_stbOverlayInfo: undefined,
    stream_qrCodeOverlayInfo: undefined,
    stream_imageOverlayInfo: undefined,
    stream_formattedTextDisplayInfo: undefined,
    stream_boardPostStreamInfo: undefined,
    stream_itemContentBlocked: undefined,
    monitorBoardAliasId: undefined,
    projectorBoardAliasId: undefined,
    outputs: undefined,
    timerInfo: undefined,
    serviceTimes: undefined,
  });

  const storageListenerCleanupRef = useRef<(() => void) | undefined>(undefined);

  const clearPresentationFirebaseListeners = useCallback(() => {
    presentationListenerGenerationRef.current += 1;
    contentHiddenFreshnessCleanupRef.current();
    const subs = onValueRef.current;
    let stoppedCount = 0;
    if (subs) {
      (Object.keys(subs) as (keyof typeof subs)[]).forEach((key) => {
        if (subs[key]) stoppedCount += 1;
        subs[key]?.();
        subs[key] = undefined;
      });
    }
    if (stoppedCount > 0) {
      recordStartupDiagnostic("firebase", "presentation-subscriptions.stopped", {
        count: stoppedCount,
      });
    }
    storageListenerCleanupRef.current?.();
    storageListenerCleanupRef.current = undefined;
  }, []);
  const refreshAuthBootstrapPromiseRef = useRef<{
    generation: number;
    promise: Promise<boolean>;
  } | null>(null);
  const recoverAuthSessionPromiseRef = useRef<{
    generation: number;
    promise: Promise<boolean>;
  } | null>(null);

  const navigate = useNavigate();
  const dispatch = useDispatch();

  const waitForHumanAuthUser = useCallback(async () => {
    const auth = getHumanAuth();
    if (auth.currentUser) {
      return auth.currentUser;
    }
    return new Promise<ReturnType<typeof getHumanAuth>["currentUser"]>(
      (resolve) => {
        const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
          unsubscribe();
          resolve(currentUser);
        });
      }
    );
  }, []);

  const clearPendingLinkState = useCallback(() => {
    pendingLinkCredentialRef.current = null;
    setPendingLinkStateLocal(null);
    setPendingLinkCredentialState(null);
    setPendingLinkState(null);
  }, []);

  const applyBootstrap = useCallback((
    bootstrap?: AuthBootstrap | null,
    options?: {
      clearWorkstationSessionOperator?: boolean;
      expectedSessionGeneration?: number;
    }
  ): boolean => {
    if (
      options?.expectedSessionGeneration !== undefined &&
      options.expectedSessionGeneration !== getAuthenticatedSessionGeneration()
    ) return false;
    recordStartupDiagnostic("auth", "bootstrap.applied", {
      authenticated: Boolean(bootstrap?.authenticated),
      sessionKind: bootstrap?.sessionKind ?? "none",
    });
    const sessionGeneration = setAuthenticatedSessionExpected(
      Boolean(bootstrap?.authenticated),
      getBootstrapSessionOwner(bootstrap),
    );
    if (!bootstrap?.authenticated) {
      setLoginState("idle");
      setSessionKind(null);
      setUserId("");
      setUser("");
      setUserEmail("");
      setLinkedAuthMethods([]);
      setAcknowledgedFeatureHints([]);
      setDatabase("");
      setUploadPreset("bpqu4ma5");
      setAccess("full");
      setPermissions({ teams: "none" });
      setChurchId("");
      setChurchName("");
      setChurchStatus("active");
      setRecoveryEmail("");
      setRole("");
      setOperatorNameState("");
      setDevice(null);
      clearCsrfToken();
      void clearHumanApiToken({
        isCurrent: () => getAuthenticatedSessionGeneration() === sessionGeneration,
      }).catch((error: unknown) => {
        logAuthDiagnostic("error", "human_api_credential_clear_failed", {
          ...getAuthErrorDetails(error),
          sessionInvalidated: true,
        });
      });
      if (options?.clearWorkstationSessionOperator) {
        clearWorkstationSessionOperatorName();
      }
      localStorage.setItem("loggedIn", "false");
      localStorage.removeItem("user");
      localStorage.removeItem("database");
      localStorage.setItem("upload_preset", "bpqu4ma5");
      localStorage.setItem("access", "full");
      globalFireDbInfo.user = "";
      globalFireDbInfo.database = "";
      globalFireDbInfo.churchId = "";
      globalFireDbInfo.canWriteSongContent = false;
      setGlobalWriteCapabilities({
        presentation: false,
        timers: false,
        serviceRuntime: false,
        serviceManagement: false,
      });
      return true;
    }

    setLoginState("success");
    setSessionKind(bootstrap.sessionKind);
    setUserId(bootstrap.user?.uid || "");
    setUserEmail(
      bootstrap.user?.primaryEmail?.trim() || bootstrap.user?.email?.trim() || ""
    );
    setLinkedAuthMethods(bootstrap.user?.linkedMethods || []);
    const humanToolbarLabel =
      bootstrap.user?.displayName?.trim() ||
      bootstrap.user?.primaryEmail?.trim() ||
      bootstrap.user?.email?.trim() ||
      "";
    const workstationSessionOperator = getWorkstationSessionOperatorName().trim();
    const toolbarDisplayName =
      bootstrap.sessionKind === "workstation"
        ? workstationSessionOperator ||
        bootstrap.device?.label?.trim() ||
        "Operator"
        : humanToolbarLabel ||
        bootstrap.device?.operatorName ||
        bootstrap.device?.label ||
        "Operator";
    setUser(toolbarDisplayName);
    setAcknowledgedFeatureHints(bootstrap.user?.acknowledgedFeatureHints || []);
    setDatabase(bootstrap.database || "demo");
    setUploadPreset(bootstrap.uploadPreset || "bpqu4ma5");
    const normalizedControllerAccess = normalizeControllerAccess(
      bootstrap.controllerAccess ?? bootstrap.appAccess,
    );
    setAccess(normalizedControllerAccess);
    setPermissions(bootstrap.permissions || { teams: "none" });
    setChurchId(bootstrap.churchId || "");
    setChurchName(bootstrap.churchName?.trim() || "");
    setChurchStatus(bootstrap.churchStatus || "active");
    setRecoveryEmail(bootstrap.recoveryEmail || "");
    setRole(bootstrap.role || "");
    setNotificationPreferences({
      ...emptyNotificationPreferences,
      ...(bootstrap.notifications || {}),
    });
    setNotificationCategories(bootstrap.notificationCategories || []);
    if (bootstrap.sessionKind === "workstation") {
      clearLegacyWorkstationOperatorName();
      setOperatorNameState(workstationSessionOperator);
    } else {
      setOperatorNameState(bootstrap.device?.operatorName || getOperatorName());
    }
    setDevice(bootstrap.device || null);
    if (bootstrap.csrfToken) {
      setCsrfToken(bootstrap.csrfToken);
    } else {
      clearCsrfToken();
    }
    localStorage.setItem("loggedIn", "true");
    localStorage.setItem("user", toolbarDisplayName);
    localStorage.setItem("database", bootstrap.database || "demo");
    localStorage.setItem("upload_preset", bootstrap.uploadPreset || "bpqu4ma5");
    localStorage.setItem("access", normalizedControllerAccess);
    localStorage.setItem("controllerAccess", normalizedControllerAccess);
    globalFireDbInfo.user = toolbarDisplayName;
    globalFireDbInfo.database = bootstrap.database || "demo";
    globalFireDbInfo.churchId = bootstrap.churchId || "";
    globalFireDbInfo.canWriteSongContent = bootstrap.sessionKind !== "display" &&
      canEditSongContent(normalizedControllerAccess);
    const hasSharedWriteSession =
      bootstrap.sessionKind === "human" || bootstrap.sessionKind === "workstation";
    const canWriteControllerData =
      hasSharedWriteSession &&
      (normalizedControllerAccess === "music" ||
        normalizedControllerAccess === "full");
    setGlobalWriteCapabilities({
      presentation: canWriteControllerData,
      timers: canWriteControllerData,
      serviceRuntime: canWriteControllerData,
      serviceManagement:
        hasSharedWriteSession &&
        (bootstrap.role === "admin" ||
          bootstrap.permissions?.teams === "edit" ||
          bootstrap.permissions?.services === "edit"),
    });
    if (bootstrap.sessionKind === "human") {
      const humanUser = getHumanAuth().currentUser;
      if (humanUser) {
        void reload(humanUser).catch(() => {
          // Toolbar label already matches server via bootstrap; ignore transient reload errors.
        });
      }
    }
    return true;
  }, []);

  const recoverAuthSessionForApi = useCallback(async (
    expectedSessionOwner: string | null,
    expectedSessionGeneration: number,
  ) => {
    const isCurrentRecovery = () =>
      expectedSessionGeneration === getAuthenticatedSessionGeneration() &&
      expectedSessionOwner === getAuthenticatedSessionOwner();
    if (!isCurrentRecovery()) return false;
    const pending = recoverAuthSessionPromiseRef.current;
    if (pending?.generation === expectedSessionGeneration) return pending.promise;

    const promise = (async () => {
      if (sessionKind === "workstation") {
        try {
          const bootstrap = await getAuthBootstrap({
            workstationToken: getWorkstationToken(),
            authRecovery: false,
          });
          if (!isCurrentRecovery() || !bootstrap.authenticated) return false;
          if (
            getBootstrapSessionOwner(bootstrap) !== expectedSessionOwner
          ) return false;
          if (!applyBootstrap(bootstrap, {
            expectedSessionGeneration,
          })) return false;
          setAuthServerStatus("online");
          setAuthServerRetryCount(0);
          setAuthError("");
          return true;
        } catch (error) {
          logAuthDiagnostic("error", "auth_api_recovery_workstation_failed", {
            ...getAuthErrorDetails(error),
            sessionKind,
            hasWorkstationToken: Boolean(getWorkstationToken()),
          });
          return false;
        }
      }

      const persistedUser = await waitForHumanAuthUser();
      if (!isCurrentRecovery() || !persistedUser) {
        logAuthDiagnostic("error", "auth_api_recovery_no_firebase_user", {
          sessionKind,
        });
        return false;
      }

      try {
        const idToken = await persistedUser.getIdToken(true);
        if (!isCurrentRecovery()) return false;
        if (userId && persistedUser.uid !== userId) return false;
        const restoredSession = await createHumanSession(
          {
            idToken,
            deviceId: getOrCreateDeviceId(),
            clientType: getAuthClientType(),
            clientPlatform: getAuthClientPlatform(),
            userAgent: navigator.userAgent,
            platform: navigator.platform,
            deviceLabel: getTrustedDeviceLabel(),
            requestNewCode: false,
          },
          { notifyAuthError: false },
        );
        if (!isCurrentRecovery()) return false;

        if (!restoredSession.bootstrap) {
          logAuthDiagnostic("error", "auth_api_recovery_no_bootstrap", {
            firebaseHumanUserAvailable: true,
            sessionKind,
            requiresEmailCode: restoredSession.requiresEmailCode,
          });
          return false;
        }

        if (
          getBootstrapSessionOwner(restoredSession.bootstrap) !== expectedSessionOwner
        ) return false;

        if (usesHumanBearerAuthentication()) {
          if (!restoredSession.humanApiToken) {
            return false;
          }
          await setHumanApiToken(restoredSession.humanApiToken, {
            isCurrent: isCurrentRecovery,
          });
          if (!isCurrentRecovery()) return false;
        }
        if (!applyBootstrap(restoredSession.bootstrap, {
          expectedSessionGeneration,
        })) return false;
        setAuthServerStatus("online");
        setAuthServerRetryCount(0);
        setAuthError("");
        return true;
      } catch (error) {
        logAuthDiagnostic("error", "auth_api_recovery_failed", {
          ...getAuthErrorDetails(error),
          firebaseHumanUserAvailable: true,
          sessionKind,
        });
        return false;
      }
    })();

    const operation = { generation: expectedSessionGeneration, promise };
    recoverAuthSessionPromiseRef.current = operation;
    try {
      return await promise;
    } finally {
      if (recoverAuthSessionPromiseRef.current === operation) {
        recoverAuthSessionPromiseRef.current = null;
      }
    }
  }, [applyBootstrap, sessionKind, userId, waitForHumanAuthUser]);

  useEffect(() => {
    return registerAuthRecoveryHandler(recoverAuthSessionForApi);
  }, [recoverAuthSessionForApi]);

  useEffect(() => () => {
    // A provider owns the UI session bus. Invalidate work that outlives this
    // instance before a later provider can establish a session in the same tab.
    invalidateAuthenticatedSessionGeneration();
    setAuthenticatedSessionExpected(false);
  }, []);

  const finalizeHumanSignIn = useCallback(
    async ({
      bootstrap,
      method,
      humanApiToken,
      postAuthPath,
    }: {
      bootstrap: AuthBootstrap;
      method: HumanAuthMethod;
      humanApiToken?: string;
      postAuthPath?: string;
    }) => {
      setPendingEmailVerificationId(null);
      setPendingEmailVerificationEmail(null);
      setPendingEmailCodeSignInMethod(null);
      setLastSignInMethod(method);
      dispatch({ type: "RESET" });
      setLoginState("loading");
      invalidateAuthenticatedSessionGeneration();
      setAuthenticatedSessionExpected(false);
      const signInGeneration = getAuthenticatedSessionGeneration();
      const isCurrentSignIn = () =>
        signInGeneration === getAuthenticatedSessionGeneration();
      try {
        if (usesHumanBearerAuthentication()) {
          const token = humanApiToken || "";
          if (!token) throw new Error("The sign-in credential is missing.");
          await setHumanApiToken(token, { isCurrent: isCurrentSignIn });
        } else {
          await clearHumanApiToken({ isCurrent: isCurrentSignIn });
        }
        if (!isCurrentSignIn()) return;
      } catch (error) {
        if (!isCurrentSignIn()) return;
        await clearHumanApiToken({ isCurrent: isCurrentSignIn }).catch(() => undefined);
        setLoginState("error");
        setAuthError(
          error instanceof Error && error.message
            ? error.message
            : "WorshipSync couldn't save the sign-in session on this device. Try again.",
        );
        throw error;
      }
      if (!applyBootstrap(bootstrap, {
        expectedSessionGeneration: signInGeneration,
      })) return;
      reloadElectronDisplayWindows();
      setAuthServerStatus("online");
      const sanitizedPostAuthPath = sanitizeAuthRedirectTo(postAuthPath);
      const safePostAuthPath =
        sanitizedPostAuthPath && isPostAuthDestination(sanitizedPostAuthPath)
          ? sanitizedPostAuthPath
          : getHumanPostAuthPath(location);
      navigate(safePostAuthPath, { replace: true });
    },
    [applyBootstrap, dispatch, location, navigate],
  );

  const getProviderForMethod = useCallback(
    (method: Exclude<HumanAuthMethod, "password">) => {
      if (method === "google") {
        return new GoogleAuthProvider();
      }
      const provider = new OAuthProvider("microsoft.com");
      provider.setCustomParameters({ tenant: "common" });
      return provider;
    },
    []
  );

  const linkPendingCredentialIfPresent = useCallback(async (authUser: User) => {
    let credentialToLink = pendingLinkCredentialRef.current;
    if (!credentialToLink) {
      credentialToLink = restorePendingLinkCredential(
        getPendingLinkCredentialState()
      );
      if (!credentialToLink) {
        clearPendingLinkState();
        return;
      }
      pendingLinkCredentialRef.current = credentialToLink;
    }
    pendingLinkCredentialRef.current = null;
    try {
      await linkWithCredential(authUser, credentialToLink);
      clearPendingLinkState();
    } catch (error) {
      clearPendingLinkState();
      console.error("Could not link auth provider:", error);
    }
  }, [clearPendingLinkState]);

  useEffect(() => {
    const storedState = getPendingLinkState();
    const storedCredential = getPendingLinkCredentialState();
    const restoredCredential = (() => {
      try {
        return restorePendingLinkCredential(storedCredential);
      } catch {
        return;
      }
    })();

    if (
      storedState &&
      storedCredential &&
      restoredCredential &&
      storedState.providerId === storedCredential.providerId
    ) {
      pendingLinkCredentialRef.current = restoredCredential;
      setPendingLinkStateLocal(storedState);
      return;
    }

    if (storedState || storedCredential) {
      clearPendingLinkState();
    }
  }, [clearPendingLinkState]);

  const persistPendingLinkFromError = useCallback(
    async (
      error: unknown,
      method: Exclude<HumanAuthMethod, "password">,
      fallbackEmail?: string,
    ) => {
      const errorCode =
        typeof error === "object" &&
          error &&
          "code" in error &&
          typeof (error as { code?: unknown }).code === "string"
          ? ((error as { code: string }).code || "")
          : "";
      if (errorCode !== "auth/account-exists-with-different-credential") {
        return false;
      }

      const auth = getHumanAuth();
      const collisionEmail = String(
        (error as { customData?: { email?: string } })?.customData?.email ||
        fallbackEmail ||
        "",
      ).trim();
      const requiredMethods = collisionEmail
        ? await fetchSignInMethodsForEmail(auth, collisionEmail)
        : [];
      const providerId =
        method === "google" ? "google.com" : "microsoft.com";
      const nextCredential =
        method === "google"
          ? GoogleAuthProvider.credentialFromError(error as FirebaseError)
          : OAuthProvider.credentialFromError(error as FirebaseError);

      if (!nextCredential) {
        clearPendingLinkState();
        return false;
      }

      pendingLinkCredentialRef.current = nextCredential;
      const serializedCredential = serializePendingLinkCredential(
        providerId,
        nextCredential,
      );
      if (!serializedCredential) {
        clearPendingLinkState();
        return false;
      }

      const nextState = {
        email: collisionEmail,
        providerId,
        requiredMethods,
      } as const;

      setPendingLinkCredentialState(serializedCredential);
      setPendingLinkStateLocal(nextState);
      setPendingLinkState(nextState);
      setAuthError(
        requiredMethods.includes("password")
          ? "This email is already in use. Sign in with your password to link this provider."
          : "This email is already in use. Sign in with the existing method to link this provider."
      );
      return true;
    },
    [clearPendingLinkState],
  );

  const authenticateHumanWithFirebase = useCallback(
    async ({
      method,
      email,
      password,
      interaction = "popup",
      redirectOnly = false,
    }: {
      method: HumanAuthMethod;
      email?: string;
      password?: string;
      interaction?: "popup" | "redirect";
      redirectOnly?: boolean;
    }): Promise<HumanFirebaseAuthResult> => {
      const auth = getHumanAuth();
      try {
        let firebaseUser: User;
        if (method === "password") {
          const trimmedEmail = String(email || "").trim();
          const nextPassword = String(password || "");
          if (!trimmedEmail || !nextPassword) {
            throw new Error("Enter your email and password to continue.");
          }
          const credential = await signInWithEmailAndPassword(
            auth,
            trimmedEmail,
            nextPassword,
          );
          firebaseUser = credential.user;
        } else {
          if (isPackagedElectronRenderer()) {
            throw new Error(
              "Provider sign-in opens in your browser from the desktop app. Use Continue with Google or Microsoft on the sign-in screen.",
            );
          }
          const provider = getProviderForMethod(method);
          if (interaction === "redirect") {
            let redirectResult;
            try {
              redirectResult = await getRedirectResult(auth);
            } catch (error) {
              if (await persistPendingLinkFromError(error, method, email)) {
                return { status: "requires-existing-method" };
              }
              throw error;
            }
            if (redirectResult?.user) {
              firebaseUser = redirectResult.user;
            } else if (redirectOnly) {
              return { status: "redirect-not-completed" };
            } else {
              await signInWithRedirect(auth, provider);
              return { status: "redirect-started" };
            }
          } else {
            const credential = await signInWithPopup(auth, provider);
            firebaseUser = credential.user;
          }
        }

        await linkPendingCredentialIfPresent(firebaseUser);
        return {
          status: "success",
          user: firebaseUser,
        };
      } catch (error) {
        if (
          method !== "password" &&
          (await persistPendingLinkFromError(error, method, email))
        ) {
          return { status: "requires-existing-method" };
        }
        throw error;
      }
    },
    [
      getProviderForMethod,
      linkPendingCredentialIfPresent,
      persistPendingLinkFromError,
    ],
  );

  const isReachabilityError = useCallback((error: unknown) => {
    return error instanceof AuthApiError && error.isReachabilityError;
  }, []);

  const updateFromRemote = useCallback(
    (data: any, source: "firebase" | "storage" = "firebase") => {
      const recordReceived = (
        outputId: string,
        value: unknown,
        reason: string,
      ) => {
        const presentation =
          value && typeof value === "object"
            ? (value as Partial<PresentationType>)
            : undefined;
        recordPresentationDiagnostic({
          event: "sync.received",
          source,
          outputId,
          itemId: presentation?.itemId,
          slideIndex: presentation?.slideIndex,
          reason,
        });
      };

      for (const [key, value] of Object.entries(data ?? {})) {
        if (key === "projectorInfo" || key === "projectorBoardAliasId") {
          recordReceived(
            "projector",
            value,
            `received_${key}`,
          );
        } else if (key === "monitorInfo" || key === "monitorBoardAliasId") {
          recordReceived("monitor", value, `received_${key}`);
        } else if (key.startsWith("stream_")) {
          recordReceived("stream", value, `received_${key}`);
        } else if (key === "streamInfo") {
          recordReceived("stream", value, "received_streamInfo");
        } else if (key === "outputs") {
          for (const [outputId, output] of Object.entries(
            nestSlashPathOutputs(value as Record<string, unknown>),
          )) {
            recordReceived(
              outputId,
              (output as { info?: unknown }).info,
              "received_outputs",
            );
          }
        }
      }

      type updateInfoChildType = {
        info:
        | PresentationType
        | BibleDisplayInfo
        | OverlayInfo
        | TimerInfo
        | ServiceTime[]
        | boolean;
        updateAction: string;
      };

      const updateInfo = {
        projectorInfo: {
          info: data.projectorInfo,
          updateAction: "debouncedUpdateProjector",
        },
        monitorInfo: {
          info: data.monitorInfo,
          updateAction: "debouncedUpdateMonitor",
        },
        streamInfo: {
          info: data.streamInfo,
          updateAction: "debouncedUpdateStream",
        },
        // Outputs created after the display registry. Built-ins keep travelling
        // in the flat keys above so older clients stay live during rollout.
        // Only nest/dispatch when this payload actually includes `outputs` —
        // otherwise every projector/monitor/stream storage event would apply
        // an empty `{}` and wake the outputs listener for no reason.
        outputs: {
          info:
            data.outputs !== undefined
              ? nestSlashPathOutputs(data.outputs)
              : undefined,
          updateAction: "debouncedUpdateOutputs",
        },
        stream_bibleInfo: {
          info: data.stream_bibleInfo,
          updateAction: "debouncedUpdateBibleDisplayInfo",
        },
        stream_participantOverlayInfo: {
          info: data.stream_participantOverlayInfo,
          updateAction: "debouncedUpdateParticipantOverlayInfo",
        },
        stream_stbOverlayInfo: {
          info: data.stream_stbOverlayInfo,
          updateAction: "debouncedUpdateStbOverlayInfo",
        },
        stream_qrCodeOverlayInfo: {
          info: data.stream_qrCodeOverlayInfo,
          updateAction: "debouncedUpdateQrCodeOverlayInfo",
        },
        stream_imageOverlayInfo: {
          info: data.stream_imageOverlayInfo,
          updateAction: "debouncedUpdateImageOverlayInfo",
        },
        stream_formattedTextDisplayInfo: {
          info: data.stream_formattedTextDisplayInfo,
          updateAction: "debouncedUpdateFormattedTextDisplayInfo",
        },
        stream_boardPostStreamInfo: {
          info: data.stream_boardPostStreamInfo,
          updateAction: "debouncedUpdateBoardPostStreamInfo",
        },
        stream_itemContentBlocked: {
          info: data.stream_itemContentBlocked,
          updateAction: "debouncedUpdateStreamItemContentBlocked",
        },
        monitorBoardAliasId: {
          info: data.monitorBoardAliasId,
          updateAction: "debouncedUpdateMonitorBoardAliasId",
        },
        projectorBoardAliasId: {
          info: data.projectorBoardAliasId,
          updateAction: "debouncedUpdateProjectorBoardAliasId",
        },
        timerInfo: {
          info: data.timerInfo,
          updateAction: "debouncedUpdateTimerInfo",
        },
        serviceTimes: {
          info: data.serviceTimes,
          updateAction: "debouncedUpdateServiceTimes",
        },
      };

      const keys = Object.keys(updateInfo);
      for (const key of keys) {
        const _key = key as keyof typeof updateInfo; // Define type
        const obj = updateInfo[_key];
        const { info, updateAction } = obj as updateInfoChildType;

        // Some keys must still propagate when falsy (false, or "" to turn board
        // mode off) — for those, skip only when the value is truly absent.
        const propagateWhenFalsy =
          _key === "stream_itemContentBlocked" ||
          _key === "monitorBoardAliasId" ||
          _key === "projectorBoardAliasId";
        if (propagateWhenFalsy ? info === undefined : !info) continue;
        const payload =
          _key === "stream_itemContentBlocked" ? Boolean(info) : info;
        dispatch({ type: updateAction, payload });
      }
    },
    [dispatch]
  );

  const activeInstanceName = useMemo(() => {
    const trimmedOperatorName = operatorName.trim();
    const trimmedUser = user.trim();
    const trimmedDeviceLabel = device?.label?.trim() || "";

    if (sessionKind === "workstation") {
      return trimmedOperatorName || trimmedUser || trimmedDeviceLabel || "Operator";
    }

    return trimmedUser || trimmedOperatorName || trimmedDeviceLabel || "Operator";
  }, [device?.label, operatorName, sessionKind, user]);

  const applyOfflineBootstrapFallback = useCallback(() => {
    setAuthServerStatus("offline");
    setPendingEmailVerificationId(null);
    setPendingEmailVerificationEmail(null);
    setLoginState((current) => (current === "loading" ? "idle" : current));
  }, []);

  const clearPendingEmailVerification = useCallback(() => {
    setPendingEmailVerificationId(null);
    setPendingEmailVerificationEmail(null);
  }, []);

  const clearAuthError = useCallback(() => {
    setAuthError("");
  }, []);

  const enterGuestMode = useCallback(
    (nextPath = "/home") => {
      invalidateAuthenticatedSessionGeneration();
      setAuthenticatedSessionExpected(false);
      hasRehydratedTimersRef.current = false;
      hasRehydratedServiceTimesRef.current = false;
      setPendingEmailVerificationId(null);
      setPendingEmailVerificationEmail(null);
      setLoginState("guest");
      setSessionKind(null);
      setUserId("");
      setUser("Demo");
      setUserEmail("");
      setAcknowledgedFeatureHints([]);
      setDatabase("demo");
      setUploadPreset("bpqu4ma5");
      setAccess("full");
      setChurchId("");
      setChurchName("");
      setChurchStatus("active");
      setRecoveryEmail("");
      setRole("");
      setOperatorNameState("");
      setDevice(null);
      setAuthError("");
      clearCsrfToken();
      clearWorkstationSessionOperatorName();
      localStorage.setItem("loggedIn", "false");
      localStorage.setItem("user", "Demo");
      localStorage.setItem("database", "demo");
      localStorage.setItem("upload_preset", "bpqu4ma5");
      localStorage.setItem("access", "full");
      globalFireDbInfo.user = "Demo";
      globalFireDbInfo.database = "demo";
      globalFireDbInfo.churchId = "";
      globalFireDbInfo.canWriteSongContent = true;
      setGlobalWriteCapabilities({
        presentation: false,
        timers: false,
        serviceRuntime: false,
        serviceManagement: false,
      });
      dispatch({ type: "RESET" });
      navigate(nextPath, { replace: true });
    },
    [dispatch, navigate]
  );

  const exitGuestMode = useCallback(
    (nextPath = "/") => {
      invalidateAuthenticatedSessionGeneration();
      setAuthenticatedSessionExpected(false);
      hasRehydratedTimersRef.current = false;
      hasRehydratedServiceTimesRef.current = false;
      dispatch({ type: "RESET" });
      dispatch(ActionCreators.clearHistory());
      setPendingEmailVerificationId(null);
      setPendingEmailVerificationEmail(null);
      setAuthError("");
      applyBootstrap(null);
      setFirebaseDb(undefined);
      setGlobalFirebaseDatabase(undefined);
      setGlobalFirebaseConnection(false);
      navigate(nextPath, { replace: true });
    },
    [applyBootstrap, dispatch, navigate]
  );

  const refreshAuthBootstrap = useCallback(async (options?: { requireFresh?: boolean }): Promise<boolean> => {
    const sessionGeneration = getAuthenticatedSessionGeneration();
    const currentBootstrapOperation = refreshAuthBootstrapPromiseRef.current;
    if (currentBootstrapOperation?.generation === sessionGeneration) {
      recordStartupDiagnostic("auth", "bootstrap.coalesced");
      const refreshed = await currentBootstrapOperation.promise;
      // A mutation must not reuse a request that read access before it committed.
      if (options?.requireFresh) return refreshAuthBootstrapRef.current();
      return refreshed;
    }
    let appliedGeneration: number | null = null;
    const isCurrentBootstrap = () => {
      const currentGeneration = getAuthenticatedSessionGeneration();
      return sessionGeneration === currentGeneration ||
        appliedGeneration === currentGeneration;
    };
    const applyCurrentBootstrap = (
      bootstrap: AuthBootstrap | null,
      applyOptions?: Parameters<typeof applyBootstrap>[1],
    ) => {
      const applied = applyBootstrap(bootstrap, applyOptions);
      if (applied) appliedGeneration = getAuthenticatedSessionGeneration();
      return applied;
    };

    const bootstrapStartedAt = performance.now();
    recordStartupDiagnostic("auth", "bootstrap.started");

    if (bootstrapStatusRef.current !== "ready") {
      setBootstrapStatus("loading");
    }
    setAuthServerStatus("checking");
    setAuthServerRetryCount(0);
    setAuthError("");
    setPendingEmailVerificationId(null);
    setPendingEmailVerificationEmail(null);

    const promise = (async () => {
      try {
        let bootstrap: AuthBootstrap | null = null;
        let bootstrapError: unknown = null;

        for (let attempt = 0; attempt <= MAX_INITIAL_SESSION_RETRIES; attempt++) {
          try {
            // Bounded: a request that hangs rather than fails would otherwise
            // skip the `finally` that ends the loading state — never runs. A
            // display then sits on its blank placeholder indefinitely.
            bootstrap = await withBootstrapTimeout(
              getAuthBootstrap({
                workstationToken: getWorkstationToken(),
                displayToken: getDisplayToken(),
              }),
            );
            if (!isCurrentBootstrap()) return false;
            setAuthServerStatus("online");
            setAuthServerRetryCount(0);
            bootstrapError = null;
            break;
          } catch (error) {
            if (!isCurrentBootstrap()) return false;
            bootstrapError = error;
            setAuthServerRetryCount(attempt + 1);
            if (attempt === MAX_INITIAL_SESSION_RETRIES) {
              break;
            }
            await backoff(attempt, 1000, 5000);
          }
        }

        if (!bootstrap) {
          if (!isCurrentBootstrap()) return false;
          if (bootstrapError) {
            logAuthDiagnostic("error", "auth_bootstrap_failed", {
              attemptCount: MAX_INITIAL_SESSION_RETRIES + 1,
              ...getAuthErrorDetails(bootstrapError),
              hasWorkstationToken: Boolean(getWorkstationToken()),
              hasDisplayToken: Boolean(getDisplayToken()),
            });
          }
          if (bootstrapError && isReachabilityError(bootstrapError)) {
            applyOfflineBootstrapFallback();
            return false;
          }
          setAuthServerStatus("offline");
          applyCurrentBootstrap(null, {
            clearWorkstationSessionOperator: true,
            expectedSessionGeneration: sessionGeneration,
          });
          return false;
        }

        if (bootstrap.authenticated) {
          return applyCurrentBootstrap(bootstrap, {
            expectedSessionGeneration: sessionGeneration,
          });
        }

        const persistedUser = await waitForHumanAuthUser();
        if (!isCurrentBootstrap()) return false;
        if (!persistedUser) {
          const hasWorkstationToken = Boolean(getWorkstationToken());
          const hasDisplayToken = Boolean(getDisplayToken());
          if (hasWorkstationToken || hasDisplayToken) {
            logAuthDiagnostic(
              "warn",
              "auth_bootstrap_device_credentials_rejected",
              {
                hasWorkstationToken,
                hasDisplayToken,
                firebaseHumanUserAvailable: false,
              },
            );
          }
          applyCurrentBootstrap(null, {
            clearWorkstationSessionOperator: true,
            expectedSessionGeneration: sessionGeneration,
          });
          return false;
        }

        try {
          const idToken = await persistedUser.getIdToken(true);
          if (!isCurrentBootstrap()) return false;
          const restoredSession = await createHumanSession({
            idToken,
            deviceId: getOrCreateDeviceId(),
            clientType: getAuthClientType(),
            clientPlatform: getAuthClientPlatform(),
            userAgent: navigator.userAgent,
            platform: navigator.platform,
            deviceLabel: getTrustedDeviceLabel(),
            requestNewCode: false,
          });
          if (!isCurrentBootstrap()) return false;

          setAuthServerStatus("online");

          if (restoredSession.bootstrap) {
            if (
              usesHumanBearerAuthentication() &&
              restoredSession.bootstrap.authenticated
            ) {
              if (!restoredSession.humanApiToken) {
                throw new Error("The restored sign-in credential is missing.");
              }
              try {
                await setHumanApiToken(restoredSession.humanApiToken, {
                  isCurrent: isCurrentBootstrap,
                });
              } catch (error) {
                if (!isCurrentBootstrap()) return false;
                logAuthDiagnostic("error", "auth_session_restore_credential_persist_failed", {
                  ...getAuthErrorDetails(error),
                });
                setAuthError("WorshipSync couldn't save the sign-in session on this device. Try again.");
                setAuthServerStatus("offline");
                return false;
              }
              if (!isCurrentBootstrap()) return false;
            }
            return Boolean(restoredSession.bootstrap.authenticated) && applyCurrentBootstrap(
              restoredSession.bootstrap,
              { expectedSessionGeneration: sessionGeneration },
            );
          }

          if (
            restoredSession.requiresEmailCode &&
            restoredSession.pendingAuthId
          ) {
            setPendingEmailCodeSignInMethod(
              inferLastSignInMethodFromProviderIds(
                (persistedUser.providerData ?? []).map((p) => p.providerId),
              ),
            );
            setPendingEmailVerificationId(restoredSession.pendingAuthId);
            setPendingEmailVerificationEmail(
              restoredSession.verificationEmail?.trim() || null,
            );
          } else if (restoredSession.requiresEmailCode) {
            setAuthError(AUTH_VERIFY_DEVICE_MESSAGE);
          } else if (restoredSession.requiresEmailCode === false) {
            setAuthError(AUTH_SIGN_IN_AGAIN_MESSAGE);
          }
          applyCurrentBootstrap(null, {
            clearWorkstationSessionOperator: true,
            expectedSessionGeneration: sessionGeneration,
          });
        } catch (error) {
          if (!isCurrentBootstrap()) return false;
          if (isReachabilityError(error)) {
            logAuthDiagnostic("error", "auth_session_restore_unreachable", {
              ...getAuthErrorDetails(error),
            });
            applyOfflineBootstrapFallback();
            return false;
          }

          logAuthDiagnostic("error", "auth_session_restore_failed", {
            ...getAuthErrorDetails(error),
            firebaseHumanUserAvailable: true,
          });
          setAuthError(AUTH_SIGN_IN_AGAIN_MESSAGE);
          applyCurrentBootstrap(null, {
            clearWorkstationSessionOperator: true,
            expectedSessionGeneration: sessionGeneration,
          });
        }
      } catch (error) {
        if (!isCurrentBootstrap()) return false;
        logAuthDiagnostic("error", "auth_bootstrap_unhandled_failure", {
          ...getAuthErrorDetails(error),
        });
        if (isReachabilityError(error)) {
          applyOfflineBootstrapFallback();
          return false;
        }
        setAuthServerStatus("offline");
        applyCurrentBootstrap(null, {
          clearWorkstationSessionOperator: true,
          expectedSessionGeneration: sessionGeneration,
        });
      } finally {
        if (isCurrentBootstrap()) setBootstrapStatus("ready");
      }
      return false;
    })();

    const operation = { generation: sessionGeneration, promise };
    refreshAuthBootstrapPromiseRef.current = operation;
    try {
      const authenticated = await promise;
      recordStartupDiagnostic("auth", "bootstrap.finished", {
        authenticated,
        durationMs: Math.round(performance.now() - bootstrapStartedAt),
      });
      return authenticated;
    } catch (error) {
      recordStartupDiagnostic("auth", "bootstrap.finished", {
        outcome: "error",
        durationMs: Math.round(performance.now() - bootstrapStartedAt),
      });
      throw error;
    } finally {
      if (refreshAuthBootstrapPromiseRef.current === operation) {
        refreshAuthBootstrapPromiseRef.current = null;
      }
    }
  }, [
    applyBootstrap,
    applyOfflineBootstrapFallback,
    isReachabilityError,
    waitForHumanAuthUser,
  ]);

  const refreshAuthBootstrapRef = useRef(refreshAuthBootstrap);
  refreshAuthBootstrapRef.current = refreshAuthBootstrap;

  useEffect(() => {
    localStorage.setItem("presentation", "null");
    void refreshAuthBootstrapRef.current();
  }, []);

  // Rehydrate timers from localStorage for guest mode so timers work after refresh
  useEffect(() => {
    if (loginState !== "guest" || hasRehydratedTimersRef.current) return;
    hasRehydratedTimersRef.current = true;
    try {
      const raw = localStorage.getItem("timerInfo");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          dispatch(syncTimers(parsed));
        }
      }
    } catch {
      // ignore invalid stored data
    }
  }, [loginState, dispatch]);

  // Rehydrate service times from localStorage for guest mode so local monitor/projector/stream
  // windows follow service changes without needing shared realtime auth.
  useEffect(() => {
    if (loginState !== "guest" || hasRehydratedServiceTimesRef.current) return;
    hasRehydratedServiceTimesRef.current = true;
    try {
      const raw = localStorage.getItem("serviceTimes");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          dispatch(syncServicesFromRemote(parsed));
        }
      }
    } catch {
      // ignore invalid stored data
    }
  }, [loginState, dispatch]);

  // initialize firebase
  useEffect(() => {
    const auth = getSharedDataAuth();
    if (loginState !== "success") {
      sharedDataAuthRequestIdRef.current += 1;
      updateFirebaseDiagnosticContextRef.current({
        authGeneration: sharedDataAuthRequestIdRef.current,
        firebaseUid: null,
        scopeReady: false,
      });
      setFirebaseDb(undefined);
      setIsSharedDataReady(false);
      setAuthenticatedSharedDataScope(null);
      setSharedDataTokenRemintNonce(0);
      setGlobalFirebaseDatabase(undefined);
      setGlobalFirebaseConnection(false);
      // "loading" is not an authenticated-state decision. Signing out here
      // can interrupt this renderer while its server bootstrap is still in
      // flight. Definitive unauthenticated states still clear the local Auth.
      if (loginState !== "loading") {
        sharedDataAuthChainRef.current = Promise.resolve(
          sharedDataAuthChainRef.current ?? Promise.resolve()
        )
          .catch(() => undefined)
          .then(async () => {
            await signOutFirebaseAuth(auth);
          });
      }
      return;
    }

    const requestId = ++sharedDataAuthRequestIdRef.current;
    const _db = getSharedDataDatabase();
    const targetSharedDataScope = sharedDataSessionScope;
    let cancelled = false;

    updateFirebaseDiagnosticContextRef.current({
      authGeneration: requestId,
      firebaseUid: null,
      scopeReady: false,
    });

    const sharedAuthStartedAt = performance.now();
    recordStartupDiagnostic("firebase", "shared-auth.started");
    setFirebaseDb(undefined);
    setIsSharedDataReady(false);
    setAuthenticatedSharedDataScope(null);
    setGlobalFirebaseDatabase(undefined);
    setGlobalFirebaseConnection(false);

    void getSharedDataToken({
      workstationToken: getWorkstationToken(),
      displayToken: getDisplayToken(),
    })
      .then((response) => {
        if (cancelled || requestId !== sharedDataAuthRequestIdRef.current) {
          return;
        }
        sharedDataAuthChainRef.current = Promise.resolve(
          sharedDataAuthChainRef.current ?? Promise.resolve()
        )
          .catch(() => undefined)
          .then(async () => {
            if (cancelled || requestId !== sharedDataAuthRequestIdRef.current) {
              return;
            }
            await signInWithCustomToken(auth, response.token);
            await awaitSharedRealtimeAuthReady(auth);
            if (cancelled || requestId !== sharedDataAuthRequestIdRef.current) {
              return;
            }
            updateFirebaseDiagnosticContextRef.current({
              authGeneration: requestId,
              firebaseUid: auth.currentUser?.uid,
              scopeReady: true,
            });
            setFirebaseDb(_db);
            setIsSharedDataReady(true);
            setAuthenticatedSharedDataScope(targetSharedDataScope);
            setGlobalFirebaseDatabase(_db);
            recordStartupDiagnostic("firebase", "shared-auth.ready", {
              durationMs: Math.round(performance.now() - sharedAuthStartedAt),
            });
          })
          .catch((error) => {
            if (cancelled || requestId !== sharedDataAuthRequestIdRef.current) {
              return;
            }
            logAuthDiagnostic("error", "shared_realtime_auth_failed", {
              ...getAuthErrorDetails(error),
              sessionScope: targetSharedDataScope,
              permissionDenied: isFirebasePermissionDenied(error),
              ...firebaseRendererContextRef.current,
              authGeneration: requestId,
            });
            setFirebaseDb(undefined);
            setIsSharedDataReady(false);
            setAuthenticatedSharedDataScope(null);
            setGlobalFirebaseDatabase(undefined);
            setGlobalFirebaseConnection(false);
            setAuthError("Could not connect live data.");
            recordStartupDiagnostic("firebase", "shared-auth.failed", {
              durationMs: Math.round(performance.now() - sharedAuthStartedAt),
            });
          });
      })
      .catch((error) => {
        if (cancelled || requestId !== sharedDataAuthRequestIdRef.current) {
          return;
        }
        logAuthDiagnostic("error", "shared_realtime_token_failed", {
          ...getAuthErrorDetails(error),
          sessionScope: targetSharedDataScope,
          permissionDenied: isFirebasePermissionDenied(error),
          ...firebaseRendererContextRef.current,
          authGeneration: requestId,
        });
        setFirebaseDb(undefined);
        setIsSharedDataReady(false);
        setAuthenticatedSharedDataScope(null);
        setGlobalFirebaseDatabase(undefined);
        setGlobalFirebaseConnection(false);
        setAuthError("Could not connect live data.");
        recordStartupDiagnostic("firebase", "shared-token.failed", {
          durationMs: Math.round(performance.now() - sharedAuthStartedAt),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [loginState, sharedDataSessionScope, sharedDataTokenRemintNonce]);

  // Track active instances (must run before the connection monitor below so
  // instanceRef points at the current church before .info/connected fires).
  useEffect(() => {
    if (!firebaseDb || !isSharedDataScopeReady) return;
    const controllerPresence = beginActiveControllerPresence(
      getControllerPresenceScope(churchId, database),
    );

    // Listen for changes in active instances. Uses permission_denied recovery
    // (same as TimerManager's activeInstances listener) so it can't lose the
    // startup race and leave the context's instance list empty/stale.
    const unsubscribe = subscribeWithPermissionRetry(
      firebaseDb,
      getChurchDataPath(churchId, "activeInstances"),
      (snapshot) => {
        // RTDB payload shape can drift, so treat each entry as a Partial and
        // validate the fields we rely on rather than trusting `any`.
        const data = snapshot.val() as Record<
          string,
          Partial<Instance>
        > | null;
        if (data) {
          const now = Date.now();
          let inventoryUncertain = false;
          const activeApplicationHostIds: string[] = [];
          const activeControllerHostIds = Object.entries(data).flatMap(
            ([instanceId, instance]) => {
              if (!instance || typeof instance !== "object") {
                inventoryUncertain = true;
                return [];
              }
              if (typeof instance.database !== "string") {
                inventoryUncertain = true;
                return [];
              }
              if (instance.database.toLowerCase() !== database.toLowerCase()) {
                return [];
              }
              const lastActive = Date.parse(instance.lastActive || "");
              if (!Number.isFinite(lastActive)) {
                inventoryUncertain = true;
                return [];
              }
              if (lastActive - now > 5 * 60 * 1000) {
                inventoryUncertain = true;
                return [];
              }
              if (!isFreshActiveControllerRecord(instance.lastActive || "", now)) {
                return [];
              }
              if (!instanceId) {
                inventoryUncertain = true;
                return [];
              }
              activeApplicationHostIds.push(instanceId);
              const mightBeController =
                instance.isOnController === true ||
                instance.presenceSurface === "controller";
              if (!mightBeController) return [];
              return [instanceId];
            },
          );
          controllerPresence.publish(
            inventoryUncertain ? null : activeControllerHostIds,
            inventoryUncertain ? null : activeApplicationHostIds,
          );
        } else {
          controllerPresence.publish([], []);
        }
        if (data) {
          // Clean up stale instances (older than 1 hour)
          const now = Date.now();
          const isStale = (instance: Partial<Instance>) => {
            if (!instance.lastActive) return false;
            const lastActive = new Date(instance.lastActive).getTime();
            return now - lastActive > 60 * 60 * 1000; // 1 hour
          };
          const staleInstances = Object.entries(data).filter(([, instance]) =>
            isStale(instance)
          );

          // Remove stale instances
          staleInstances.forEach(([staleHostId]) => {
            const staleRef = ref(
              firebaseDb,
              getChurchDataPath(churchId, "activeInstances", staleHostId)
            );
            void settleFirebaseWrite(set(staleRef, null));
          });
          const _activeInstances = Object.values(data).filter(
            (instance): instance is Instance =>
              !!instance.lastActive &&
              Boolean(
                instance.isOnController ||
                instance.presenceSurface === "display" ||
                instance.sessionKind === "display"
              ) &&
              now - new Date(instance.lastActive).getTime() <= 60 * 60 * 1000
          );
          setActiveInstances(_activeInstances);
        } else {
          setActiveInstances([]);
        }
      },
      {
        label: "active instances",
        onError: () => controllerPresence.publish(null, null),
        onPermissionDenied: () => controllerPresence.publish(null, null),
      }
    );

    // Set this instance as active only if on controller page
    instanceRef.current = ref(
      firebaseDb,
      getChurchDataPath(churchId, "activeInstances", hostId)
    );

    // Function to update the instance
    const updateInstance = () => {
      if (instanceRef.current) {
        void settleFirebaseWrite(
          set(instanceRef.current, {
            lastActive: new Date().toISOString(),
            user: activeInstanceName,
            name: activeInstanceName,
            database: database,
            hostId: hostId,
            isOnController: isOnHumanPath,
            sessionKind,
            deviceLabel: device?.label || null,
            presenceSurface,
            presenceRoute: location.pathname,
          })
        );
      }
    };

    // Initial setup
    updateInstance();

    // Set up periodic updates while the component is mounted
    const updateInterval = setInterval(updateInstance, 30 * 60 * 1000); // Update every 30 minutes

    // Remove this instance when the user disconnects
    if (instanceRef.current) {
      onDisconnect(instanceRef.current).remove();
    }

    // Cleanup function
    return () => {
      unsubscribe();
      controllerPresence.release();
      clearInterval(updateInterval);
      const staleInstanceRef = instanceRef.current;
      instanceRef.current = null;
      if (staleInstanceRef) {
        void settleFirebaseWrite(onDisconnect(staleInstanceRef).cancel());
        void settleFirebaseWrite(set(staleInstanceRef, null));
      }
    };
  }, [
    activeInstanceName,
    churchId,
    database,
    device?.label,
    firebaseDb,
    hostId,
    isSharedDataScopeReady,
    isOnHumanPath,
    location.pathname,
    presenceSurface,
    sessionKind,
  ]);

  // useRealtimeDatabaseHealthCheck({
  //   onReconnect: () => {
  //     console.log("Reattaching presentation listeners…");
  //     refreshPresentationListeners();
  //   },
  // });


  // Function to set up Firebase listeners
  const setupFirebaseListeners = useCallback(() => {
    const listenerGeneration = ++presentationListenerGenerationRef.current;
    contentHiddenFreshnessCleanupRef.current();
    let cancelled = false;
    const observedHiddenByOutput = new Map<string, boolean>();
    const readSequenceByOutput = new Map<string, number>();
    const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const activeReadControllers = new Map<string, AbortController>();
    const cancelFreshnessWork = () => {
      cancelled = true;
      retryTimers.forEach(clearTimeout);
      retryTimers.clear();
      activeReadControllers.forEach((controller) => controller.abort());
      activeReadControllers.clear();
    };
    contentHiddenFreshnessCleanupRef.current = cancelFreshnessWork;

    const readServerHiddenState = async (
      outputId: string,
      path: string,
      attempt = 0,
    ): Promise<void> => {
      if (attempt === 0) {
        const pendingRetry = retryTimers.get(outputId);
        if (pendingRetry) clearTimeout(pendingRetry);
        retryTimers.delete(outputId);
      }
      const sequence = (readSequenceByOutput.get(outputId) ?? 0) + 1;
      readSequenceByOutput.set(outputId, sequence);
      try {
        const authUser = getSharedDataAuth().currentUser;
        const databaseUrl = firebaseDb?.app.options.databaseURL;
        const databaseEmulatorAddress = import.meta.env.VITE_FIREBASE_DATABASE_EMULATOR_HOST?.trim();
        if (!authUser || (!databaseUrl && !databaseEmulatorAddress)) throw new Error("Firebase read unavailable");

        const token = await authUser.getIdToken();
        if (
          cancelled ||
          listenerGeneration !== presentationListenerGenerationRef.current ||
          readSequenceByOutput.get(outputId) !== sequence
        ) {
          return;
        }
        const encodedPath = path
          .split("/")
          .map((segment) => encodeURIComponent(segment))
          .join("/");
        const databaseRestBase = databaseEmulatorAddress
          ? new URL(
              databaseEmulatorAddress.includes("://")
                ? databaseEmulatorAddress
                : `http://${databaseEmulatorAddress}`,
            ).origin
          : databaseUrl!;
        const url = new URL(`${encodedPath}.json`, `${databaseRestBase.replace(/\/$/, "")}/`);
        if (databaseEmulatorAddress) {
          const projectId = firebaseDb?.app.options.projectId;
          if (!projectId) throw new Error("Firebase emulator project is unavailable");
          url.searchParams.set("ns", `${projectId}-default-rtdb`);
        }
        url.searchParams.set("auth", token);
        activeReadControllers.get(outputId)?.abort();
        const controller = new AbortController();
        activeReadControllers.set(outputId, controller);
        const timeout = setTimeout(() => controller.abort(), 10_000);
        let response: Response;
        try {
          response = await fetch(url.toString(), {
            method: "GET",
            cache: "no-store",
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timeout);
          if (activeReadControllers.get(outputId) === controller) {
            activeReadControllers.delete(outputId);
          }
        }
        if (!response.ok) throw new Error(`Firebase read failed (${response.status})`);
        const value: unknown = await response.json();
        if (
          cancelled ||
          listenerGeneration !== presentationListenerGenerationRef.current ||
          !globalFireDbInfo.isConnected ||
          readSequenceByOutput.get(outputId) !== sequence
        ) {
          return;
        }
        setContentHiddenByOutput((current) => ({
          ...current,
          [outputId]: { hidden: value === true, confirmed: true },
        }));
      } catch {
        if (
          cancelled ||
          listenerGeneration !== presentationListenerGenerationRef.current ||
          !globalFireDbInfo.isConnected ||
          readSequenceByOutput.get(outputId) !== sequence ||
          attempt >= 2
        ) {
          return;
        }
        const retryTimer = setTimeout(() => {
          if (retryTimers.get(outputId) === retryTimer) {
            retryTimers.delete(outputId);
          }
          void readServerHiddenState(outputId, path, attempt + 1);
        }, attempt === 0 ? 500 : 2000);
        retryTimers.set(outputId, retryTimer);
      }
    };
    const applyListenerState = (
      outputId: string,
      hidden: boolean,
      path: string,
      initial = false,
    ) => {
      const wasObserved = observedHiddenByOutput.has(outputId);
      const previousObserved = observedHiddenByOutput.get(outputId);
      observedHiddenByOutput.set(outputId, hidden);
      setContentHiddenByOutput((current) => {
        const existing = current[outputId];
        // Listener events can be cached or optimistic. Keep the retained
        // state until the narrow server read confirms a replacement.
        if (existing) {
          return {
            ...current,
            [outputId]: { ...existing, confirmed: false },
          };
        }
        return { ...current, [outputId]: { hidden, confirmed: false } };
      });
      if (
        globalFireDbInfo.isConnected &&
        (initial || !wasObserved || previousObserved !== hidden)
      ) {
        void readServerHiddenState(outputId, path);
      }
    };

    const isNewScope = contentHiddenStatusScopeRef.current !== sharedDataSessionScope;
    contentHiddenStatusScopeRef.current = sharedDataSessionScope;
    setContentHiddenByOutput((current) =>
      isNewScope
        ? {}
        : Object.fromEntries(
            Object.entries(current).map(([id, status]) => [
              id,
              { ...status, confirmed: false },
            ]),
          ),
    );
    if (!firebaseDb || !isSharedDataScopeReady) {
      recordStartupDiagnostic("firebase", "presentation-subscriptions.skipped", {
        databaseReady: Boolean(firebaseDb),
        sharedScopeReady: isSharedDataScopeReady,
      });
      clearPresentationFirebaseListeners();
      cancelFreshnessWork();
      return;
    }

    if (onValueRef.current) {
      const keys = Object.keys(onValueRef.current);
      for (const key of keys) {
        const _key = key as keyof typeof onValueRef.current; // Define type
        const shouldListen = key === "serviceTimes" || startsPresentationRuntime;
        if (!shouldListen) {
          onValueRef.current[_key]?.();
          onValueRef.current[_key] = undefined;
          continue;
        }
        // Replace any previous subscription for the active runtime scope.
        onValueRef.current[_key]?.();

        const updatePath =
          key === "serviceTimes"
            ? getChurchDataPath(churchId, "services")
            : getChurchDataPath(churchId, "presentation", key);

        // Recover from permission_denied (same as the timer/instance listeners)
        // so presentation sync can't be permanently cancelled by the startup
        // auth race and left stale until a reconnect.
        onValueRef.current[_key] = subscribeWithPermissionRetry(
          firebaseDb,
          updatePath,
          (snapshot) => {
            if (listenerGeneration !== presentationListenerGenerationRef.current) return;
            if (!snapshot.exists()) {
              if (key === "serviceTimes") {
                updateFromRemote({ serviceTimes: [] });
              }
              if (key === "stream_itemContentBlocked") {
                updateFromRemote({ stream_itemContentBlocked: false });
                applyListenerState("stream", false, updatePath, true);
              }
              if (key === "outputs") {
                setContentHiddenByOutput((current) =>
                  Object.fromEntries(
                    Object.entries(current).filter(([id]) => id === "stream"),
                  ),
                );
                observedHiddenByOutput.clear();
              }
              return;
            }
            const data = snapshot.val();
            updateFromRemote({ [key]: data });
            if (key === "outputs") {
              const outputs = nestSlashPathOutputs(data) as Record<
                string,
                { type?: string; itemContentBlocked?: unknown }
              >;
              const nextStatuses = Object.fromEntries(
                Object.entries(outputs)
                  .filter(([, output]) => output?.type === "stream")
                  .map(([id, output]) => [
                    id,
                    {
                      hidden: output.itemContentBlocked === true,
                    },
                  ]),
              );
              const streamOutputIds = new Set(Object.keys(nextStatuses));
              setContentHiddenByOutput((current) => ({
                ...Object.fromEntries(
                  Object.entries(current).filter(
                    ([id]) => id === "stream" || streamOutputIds.has(id),
                  ),
                ),
              }));
              for (const [id, status] of Object.entries(nextStatuses)) {
                applyListenerState(
                  id,
                  status.hidden,
                  getChurchDataPath(
                    churchId,
                    "presentation",
                    "outputs",
                    id,
                    "itemContentBlocked",
                  ),
                  !observedHiddenByOutput.has(id),
                );
              }
            }
            if (key === "stream_itemContentBlocked") {
              applyListenerState(
                "stream",
                Boolean(data),
                updatePath,
                !observedHiddenByOutput.has("stream"),
              );
            }
          },
          {
            label: `presentation:${String(key)}`,
            onPermissionDenied: () => {
              if (key !== "outputs" && key !== "stream_itemContentBlocked") {
                return;
              }
              if (key === "outputs") {
                observedHiddenByOutput.clear();
                setContentHiddenByOutput((current) =>
                  Object.fromEntries(
                    Object.entries(current).map(([id, status]) => [
                      id,
                      id === "stream" ? status : { ...status, confirmed: false },
                    ]),
                  ),
                );
              } else {
                observedHiddenByOutput.delete("stream");
                setContentHiddenByOutput((current) =>
                  current.stream
                    ? {
                        ...current,
                        stream: { ...current.stream, confirmed: false },
                      }
                    : current,
                );
              }
            },
          },
        );
      }
    }
    recordStartupDiagnostic("firebase", "presentation-subscriptions.started", {
      count: Object.values(onValueRef.current).filter(Boolean).length,
    });
  }, [
    churchId,
    firebaseDb,
    isSharedDataScopeReady,
    sharedDataSessionScope,
    updateFromRemote,
    clearPresentationFirebaseListeners,
    startsPresentationRuntime,
  ]);

  // Function to set up storage listener
  const setupStorageListener = useCallback(() => {
    // Clean up previous listener if it exists
    if (storageListenerCleanupRef.current) {
      storageListenerCleanupRef.current();
    }

    const applyStorageValue = (key: string | null, newValue: string | null) => {
      if (!key || newValue == null) return;
      const onValueKeys = Object.keys(onValueRef.current).filter(
        (candidate) => candidate === "serviceTimes" || startsPresentationRuntime,
      );
      if (key === "serviceTimes" && loginState === "success") return;
      if (!onValueKeys.some((e) => e === key)) return;
      try {
        const value = JSON.parse(newValue);
        updateFromRemote(
          { [key as keyof typeof onValueRef.current]: value },
          "storage",
        );
      } catch {
        // ignore invalid stored data
      }
    };

    const handleStorage = ({ key, newValue }: StorageEvent) => {
      applyStorageValue(key, newValue);
    };

    // Cold-start: `storage` only fires for *future* writes from other documents.
    // Newly opened same-machine display windows (Electron shared partition) already
    // have the live snapshot in localStorage, but would otherwise wait on Firebase
    // (or the next controller transmit) before painting current content.
    const listenerKeys = Object.keys(onValueRef.current).filter(
      (key) => key === "serviceTimes" || startsPresentationRuntime,
    );
    for (const key of listenerKeys) {
      applyStorageValue(key, localStorage.getItem(key));
    }

    window.addEventListener("storage", handleStorage);
    const cleanup = () => {
      window.removeEventListener("storage", handleStorage);
    };
    storageListenerCleanupRef.current = cleanup;
    return cleanup;
  }, [loginState, updateFromRemote, startsPresentationRuntime]);

  // Function to refresh both listeners (exposed in context)
  const refreshPresentationListeners = useCallback(() => {
    setupFirebaseListeners();
    setupStorageListener();
  }, [setupFirebaseListeners, setupStorageListener]);

  // Monitor connection state and handle reconnection
  useEffect(() => {
    if (!firebaseDb || !isSharedDataScopeReady) {
      setRealtimeConnected(false);
      wasRealtimeConnectedRef.current = false;
      return;
    }

    const connectedRef = ref(firebaseDb, ".info/connected");
    const unsubscribe = onValue(connectedRef, (snap) => {
      const isConnected = snap.val() === true;
      const connectionChanged = globalFireDbInfo.isConnected !== isConnected;
      setGlobalFirebaseConnection(isConnected);
      if (connectionChanged) notifyActiveControllerPresenceChanged();
      setRealtimeConnected(isConnected);
      if (!isConnected) {
        wasRealtimeConnectedRef.current = false;
        contentHiddenFreshnessCleanupRef.current();
        setContentHiddenByOutput((current) =>
          Object.fromEntries(
            Object.entries(current).map(([id, status]) => [
              id,
              { ...status, confirmed: false },
            ]),
          ),
        );
        return;
      }

      // Reattach on the first online transition too: an initial listener
      // snapshot may have been delivered from local state before the server
      // connection was established.
      const shouldRefreshPresentationListeners =
        !wasRealtimeConnectedRef.current;
      wasRealtimeConnectedRef.current = true;

      if (shouldRefreshPresentationListeners) {
        refreshPresentationListeners();
      }

      // When we reconnect, re-establish the active instance if we're on the controller page
      if (isOnHumanPath && instanceRef.current) {
        void settleFirebaseWrite(
          set(instanceRef.current, {
            lastActive: new Date().toISOString(),
            user: activeInstanceName,
            name: activeInstanceName,
            database,
            hostId,
            isOnController: isOnHumanPath,
            sessionKind,
            deviceLabel: device?.label || null,
            presenceSurface,
            presenceRoute: location.pathname,
          }),
        );
      }
    });

    const offsetRef = ref(firebaseDb, ".info/serverTimeOffset");
    const unsubscribeOffset = onValue(offsetRef, (snap) => {
      setServerTimeOffset(snap.val() ?? 0);
    });

    recordStartupDiagnostic("firebase", "connection-subscriptions.started", {
      count: 2,
    });

    return () => {
      setGlobalFirebaseConnection(false);
      setRealtimeConnected(false);
      unsubscribe();
      unsubscribeOffset();
      recordStartupDiagnostic("firebase", "connection-subscriptions.stopped", {
        count: 2,
      });
    };
  }, [
    activeInstanceName,
    database,
    device?.label,
    firebaseDb,
    hostId,
    isOnHumanPath,
    isSharedDataScopeReady,
    location.pathname,
    presenceSurface,
    refreshPresentationListeners,
    sessionKind,
  ]);

  // get updates from firebase - realtime changes from others
  useEffect(() => {
    refreshPresentationListeners();
    return () => {
      clearPresentationFirebaseListeners();
    };
  }, [refreshPresentationListeners, clearPresentationFirebaseListeners]);

  useEffect(() => {
    if (loginState !== "success" || !churchId) {
      setChurchBranding(emptyChurchBranding());
      setChurchBrandingStatus("ready");
      return;
    }

    if (!firebaseDb || !isSharedDataScopeReady) {
      setChurchBrandingStatus("loading");
      return;
    }

    const brandingGateKey = `${sharedDataSessionScope}|${sharedDataTokenRemintNonce}`;
    if (churchBrandingGateKeyRef.current !== brandingGateKey) {
      churchBrandingGateKeyRef.current = brandingGateKey;
      churchBrandingPermissionRetryRef.current = 0;
    }

    setChurchBrandingStatus("loading");
    let cancelled = false;
    let permissionDeniedRetryTimeout: ReturnType<typeof setTimeout> | undefined;

    const brandingRef = ref(firebaseDb, getChurchDataPath(churchId, "branding"));
    const unsubscribe = onValue(
      brandingRef,
      (snapshot) => {
        churchBrandingPermissionRetryRef.current = 0;
        churchBrandingRemintAttemptsRef.current = 0;
        setChurchBranding(
          snapshot.exists()
            ? normalizeChurchBranding(snapshot.val())
            : emptyChurchBranding()
        );
        setChurchBrandingStatus("ready");
      },
      (error) => {
        if (cancelled) return;
        if (isFirebasePermissionDenied(error)) {
          const listenAttempt = churchBrandingPermissionRetryRef.current;
          if (listenAttempt < CHURCH_BRANDING_PERMISSION_LISTEN_RETRY_MAX) {
            churchBrandingPermissionRetryRef.current += 1;
            permissionDeniedRetryTimeout = setTimeout(() => {
              if (!cancelled) {
                setChurchBrandingListenGeneration((g) => g + 1);
              }
            }, brandingListenRetryDelayMs(listenAttempt));
            return;
          }
          if (
            churchBrandingRemintAttemptsRef.current <
            CHURCH_BRANDING_SHARED_TOKEN_REMINT_MAX
          ) {
            churchBrandingRemintAttemptsRef.current += 1;
            setSharedDataTokenRemintNonce((n) => n + 1);
            return;
          }
        }
        console.error("Could not subscribe to church branding:", error);
        setChurchBranding(emptyChurchBranding());
        setChurchBrandingStatus("ready");
      }
    );

    return () => {
      cancelled = true;
      if (permissionDeniedRetryTimeout) {
        clearTimeout(permissionDeniedRetryTimeout);
      }
      unsubscribe();
    };
  }, [
    churchId,
    firebaseDb,
    isSharedDataScopeReady,
    loginState,
    sharedDataSessionScope,
    sharedDataTokenRemintNonce,
    churchBrandingListenGeneration,
  ]);

  const refreshChurchIntegrationsSync = useCallback(() => {
    churchIntegrationsPermissionRetryRef.current = 0;
    churchIntegrationsRemintAttemptsRef.current = 0;
    setSharedDataTokenRemintNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (loginState !== "success" || !churchId) {
      churchIntegrationsHasLiveSnapshotRef.current = false;
      setChurchIntegrations(createDefaultChurchIntegrations());
      setChurchIntegrationsStatus("ready");
      return;
    }

    if (!firebaseDb || !isSharedDataScopeReady) {
      setChurchIntegrationsStatus("loading");
      return;
    }

    const integrationsGateKey = `${sharedDataSessionScope}|${sharedDataTokenRemintNonce}`;
    if (churchIntegrationsGateKeyRef.current !== integrationsGateKey) {
      churchIntegrationsGateKeyRef.current = integrationsGateKey;
      churchIntegrationsPermissionRetryRef.current = 0;
    }

    setChurchIntegrationsStatus("loading");
    let cancelled = false;
    let permissionDeniedRetryTimeout: ReturnType<typeof setTimeout> | undefined;

    const integrationsRef = ref(
      firebaseDb,
      getChurchDataPath(churchId, "integrations"),
    );
    const unsubscribe = onValue(
      integrationsRef,
      (snapshot) => {
        churchIntegrationsPermissionRetryRef.current = 0;
        churchIntegrationsRemintAttemptsRef.current = 0;
        churchIntegrationsSlowRecoveryAttemptRef.current = 0;
        churchIntegrationsHasLiveSnapshotRef.current = true;
        setChurchIntegrations(
          snapshot.exists()
            ? normalizeChurchIntegrations(snapshot.val())
            : createDefaultChurchIntegrations(),
        );
        setChurchIntegrationsStatus("ready");
      },
      (error) => {
        if (cancelled) return;
        if (isFirebasePermissionDenied(error)) {
          const listenAttempt = churchIntegrationsPermissionRetryRef.current;
          if (listenAttempt < CHURCH_BRANDING_PERMISSION_LISTEN_RETRY_MAX) {
            churchIntegrationsPermissionRetryRef.current += 1;
            permissionDeniedRetryTimeout = setTimeout(() => {
              if (!cancelled) {
                setChurchIntegrationsListenGeneration((g) => g + 1);
              }
            }, brandingListenRetryDelayMs(listenAttempt));
            return;
          }
          if (
            churchIntegrationsRemintAttemptsRef.current <
            CHURCH_BRANDING_SHARED_TOKEN_REMINT_MAX
          ) {
            churchIntegrationsRemintAttemptsRef.current += 1;
            setSharedDataTokenRemintNonce((n) => n + 1);
            return;
          }
        }
        console.error("Could not subscribe to church integrations:", error);
        // Do not wipe a previously good snapshot to defaults — that shows a long
        // false "Not connected" while Restream/YouTube may still be live via API.
        if (!churchIntegrationsHasLiveSnapshotRef.current) {
          setChurchIntegrations(createDefaultChurchIntegrations());
        }
        setChurchIntegrationsStatus("ready");
        churchIntegrationsPermissionRetryRef.current = 0;
        churchIntegrationsSlowRecoveryAttemptRef.current += 1;
        const recoveryAttempt = churchIntegrationsSlowRecoveryAttemptRef.current;
        const shouldRemint =
          recoveryAttempt % CHURCH_INTEGRATIONS_REMINT_EVERY_N_RECOVERIES === 0;
        permissionDeniedRetryTimeout = setTimeout(() => {
          if (cancelled) return;
          if (shouldRemint) {
            churchIntegrationsRemintAttemptsRef.current = 0;
            setSharedDataTokenRemintNonce((n) => n + 1);
            return;
          }
          setChurchIntegrationsListenGeneration((g) => g + 1);
        }, CHURCH_INTEGRATIONS_LISTEN_RECOVERY_MS);
      },
    );

    return () => {
      cancelled = true;
      if (permissionDeniedRetryTimeout) {
        clearTimeout(permissionDeniedRetryTimeout);
      }
      unsubscribe();
    };
  }, [
    churchId,
    firebaseDb,
    isSharedDataScopeReady,
    loginState,
    sharedDataSessionScope,
    sharedDataTokenRemintNonce,
    churchIntegrationsListenGeneration,
  ]);

  useEffect(() => {
    if (
      loginState !== "success" ||
      !churchId ||
      (sessionKind !== "human" && sessionKind !== "workstation")
    ) {
      setCurrentServiceWorkspace(createDefaultCurrentServiceWorkspace());
      setCurrentServiceWorkspaceStatus("ready");
      return;
    }

    if (!firebaseDb || !isSharedDataScopeReady) {
      setCurrentServiceWorkspaceStatus("loading");
      return;
    }

    setCurrentServiceWorkspace(createDefaultCurrentServiceWorkspace());
    setCurrentServiceWorkspaceStatus("loading");
    return subscribeWithPermissionRetry(
      firebaseDb,
      getChurchDataPath(churchId, "currentServiceWorkspace"),
      (snapshot) => {
        setCurrentServiceWorkspace(
          normalizeCurrentServiceWorkspace(snapshot.val()),
        );
        setCurrentServiceWorkspaceStatus("ready");
      },
      {
        label: "current service workspace settings",
        onError: (error) => {
          console.error(
            "Could not subscribe to Current Service Workspace settings:",
            error,
          );
          // Preserve the last known configuration on a transient listener
          // error so disabled tools do not suddenly reappear and initialize.
          setCurrentServiceWorkspaceStatus("ready");
        },
      },
    );
  }, [
    churchId,
    firebaseDb,
    isSharedDataScopeReady,
    loginState,
    sessionKind,
    sharedDataSessionScope,
    sharedDataTokenRemintNonce,
  ]);

  // Handle navigation away from the app - set up once when component mounts
  useEffect(() => {
    const handleBeforeUnload = () => {
      if (instanceRef.current) {
        void settleFirebaseWrite(set(instanceRef.current, null));
      }
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, []); // Empty dependency array means this only runs once on mount

  const login = useCallback(async ({
    method,
    email,
    password,
    interaction = "popup",
    redirectOnly = false,
  }: {
    method: HumanAuthMethod;
    email?: string;
    password?: string;
    interaction?: "popup" | "redirect";
    redirectOnly?: boolean;
  }) => {
    if (authServerStatus !== "online") {
      setAuthError(
        authServerStatus === "checking"
          ? "Connecting to WorshipSync..."
          : "Could not reach the server. Check the connection and try again."
      );
      setLoginState("idle");
      return {};
    }

    setLoginState("loading");
    setAuthError("");

    try {
      let authResult: HumanFirebaseAuthResult;
      try {
        authResult = await authenticateHumanWithFirebase({
          method,
          email,
          password,
          interaction,
          redirectOnly,
        });
      } catch (error) {
        const errorCode =
          typeof error === "object" &&
            error &&
            "code" in error &&
            typeof (error as { code?: unknown }).code === "string"
            ? String((error as { code: string }).code)
            : "";
        const shouldFallbackToRedirect =
          interaction === "popup" &&
          method !== "password" &&
          POPUP_REDIRECT_FALLBACK_ERROR_CODES.has(errorCode);

        if (!shouldFallbackToRedirect) {
          throw error;
        }

        setPendingProviderRedirectState({
          method,
          returnPath: getHumanPostAuthPath(location),
        });
        try {
          authResult = await authenticateHumanWithFirebase({
            method,
            email,
            password,
            interaction: "redirect",
          });
        } catch (redirectError) {
          setPendingProviderRedirectState(null);
          throw redirectError;
        }
      }

      if (authResult.status === "redirect-started") {
        setLoginState("idle");
        return { redirectStarted: true };
      }
      if (authResult.status === "redirect-not-completed") {
        setPendingProviderRedirectState(null);
        setAuthError(
          getSignInFlowErrorMessage(
            { code: "auth/redirect-cancelled-by-user" },
            { method },
          ),
        );
        setLoginState("error");
        return {};
      }
      if (authResult.status !== "success") {
        setLoginState("error");
        return {};
      }
      const pendingRedirect =
        interaction === "redirect" ? getPendingProviderRedirectState() : null;
      const idToken = await authResult.user.getIdToken(true);
      const response = await createHumanSession({
        idToken,
        deviceId: getOrCreateDeviceId(),
        clientType: getAuthClientType(),
        clientPlatform: getAuthClientPlatform(),
        userAgent: navigator.userAgent,
        platform: navigator.platform,
        deviceLabel: getTrustedDeviceLabel(),
        requestNewCode: true,
      });

      if (response.bootstrap) {
        setPendingProviderRedirectState(null);
        await finalizeHumanSignIn({
          bootstrap: response.bootstrap,
          method,
          humanApiToken: response.humanApiToken,
          postAuthPath: pendingRedirect?.returnPath,
        });
        return {};
      }

      if (response.requiresEmailCode && response.pendingAuthId) {
        setPendingEmailCodeSignInMethod(method);
        setPendingEmailVerificationId(response.pendingAuthId);
        setPendingEmailVerificationEmail(
          response.verificationEmail?.trim() || null,
        );
        setLoginState("idle");
        return {
          requiresEmailCode: true,
          pendingAuthId: response.pendingAuthId,
          verificationEmail: response.verificationEmail,
        };
      }

      setLoginState("error");
      setAuthError(SIGN_IN_UNEXPECTED_RESPONSE);
      return {};
    } catch (e) {
      setPendingProviderRedirectState(null);
      console.error("Sign-in error:", e);
      if (isReachabilityError(e)) {
        setAuthServerStatus("offline");
        setAuthError("Could not reach the server. Check the connection and try again.");
        setLoginState("idle");
        return {};
      }
      setAuthError(getSignInFlowErrorMessage(e, { method }));
      setLoginState("error");
      return {};
    }
  }, [
    authenticateHumanWithFirebase,
    authServerStatus,
    finalizeHumanSignIn,
    isReachabilityError,
    location,
  ]);

  const completeDesktopExchange = useCallback(
    async ({
      desktopAuthId,
      desktopAuthSecret,
      exchangeCode,
      method,
    }: {
      desktopAuthId: string;
      desktopAuthSecret: string;
      exchangeCode: string;
      method: Exclude<HumanAuthMethod, "password">;
    }) => {
      if (authServerStatus !== "online") {
        setAuthError(
          authServerStatus === "checking"
            ? "Connecting to WorshipSync..."
            : "Could not reach the server. Check the connection and try again.",
        );
        setLoginState("idle");
        return false;
      }

      setLoginState("loading");
      setAuthError("");
      try {
        const response = await exchangeDesktopAuthRequest({
          desktopAuthId,
          desktopAuthSecret,
          exchangeCode,
        });
        await finalizeHumanSignIn({
          bootstrap: response.bootstrap,
          method,
          humanApiToken: response.humanApiToken,
        });
        return true;
      } catch (error) {
        console.error("completeDesktopExchange error:", error);
        if (isReachabilityError(error)) {
          setAuthServerStatus("offline");
          setAuthError(
            "Could not reach the server. Check the connection and try again.",
          );
          setLoginState("idle");
          return false;
        }
        setAuthError(getDesktopSignInErrorMessage(error));
        setLoginState("error");
        return false;
      }
    },
    [authServerStatus, finalizeHumanSignIn, isReachabilityError],
  );

  const claimEmailVerificationChallenge = useCallback(
    (pendingAuthId: string) => {
      const normalizedPendingAuthId = pendingAuthId.trim();
      if (!normalizedPendingAuthId) {
        return;
      }

      const current = emailVerificationOwnerRef.current;
      if (current?.pendingAuthId === normalizedPendingAuthId) {
        return;
      }

      const generation = ++emailVerificationChallengeGenerationRef.current;
      emailVerificationOwnerRef.current = {
        pendingAuthId: normalizedPendingAuthId,
        generation,
      };
    },
    [],
  );

  const verifyEmailCode = useCallback(
    async ({
      pendingAuthId,
      code,
    }: {
      pendingAuthId: string;
      code: string;
    }) => {
      const normalizedPendingAuthId = pendingAuthId.trim();
      const ownerAtStart = emailVerificationOwnerRef.current;
      const challengeGeneration = ownerAtStart?.generation ?? 0;
      const requestGeneration =
        ++emailVerificationRequestGenerationRef.current;
      const previousRequest = emailVerificationRequestRef.current;
      const isCurrentAttempt = () =>
        requestGeneration === emailVerificationRequestGenerationRef.current &&
        challengeGeneration === emailVerificationChallengeGenerationRef.current &&
        (!ownerAtStart ||
          ownerAtStart.pendingAuthId === normalizedPendingAuthId);

      const clearStaleVerifiedSession = async (csrfToken?: string | null) => {
        if (csrfToken) {
          staleEmailVerificationSessionCsrfRef.current = csrfToken;
        }
        const staleCsrfToken = staleEmailVerificationSessionCsrfRef.current;
        if (!staleCsrfToken) {
          throw new Error("The earlier sign-in session could not be cleared.");
        }
        const result = await logoutSession(staleCsrfToken);
        if (result?.success === false) {
          throw new Error("The earlier sign-in session could not be cleared.");
        }
        staleEmailVerificationSessionCsrfRef.current = null;
        clearCsrfToken();
      };

      const requestPromise = (async () => {
        if (previousRequest) {
          try {
            await previousRequest;
          } catch {
            // A previous request owns its own error state and cleanup.
          }
        }
        if (!isCurrentAttempt()) {
          return false;
        }

        if (authServerStatus !== "online") {
          setAuthError("Could not reach the server. Check the connection and try again.");
          setLoginState("idle");
          return false;
        }

        setLoginState("loading");
        setAuthError("");
        try {
          if (staleEmailVerificationSessionCsrfRef.current) {
            try {
              await clearStaleVerifiedSession();
            } catch (cleanupError) {
              console.error("stale verifyEmailCode session cleanup error:", cleanupError);
              if (isReachabilityError(cleanupError)) {
                setAuthServerStatus("offline");
              }
              setAuthError(
                "Could not clear the earlier sign-in. Check your connection and try again.",
              );
              setLoginState("error");
              return false;
            }
          }
          if (!isCurrentAttempt()) {
            setLoginState("idle");
            return false;
          }

          const response = await verifyEmailCodeRequest({
            pendingAuthId: normalizedPendingAuthId,
            code,
            deviceId: getOrCreateDeviceId(),
            clientType: getAuthClientType(),
            clientPlatform: getAuthClientPlatform(),
            userAgent: navigator.userAgent,
            platform: navigator.platform,
            deviceLabel: getTrustedDeviceLabel(),
          });

          if (!isCurrentAttempt()) {
            try {
              await clearStaleVerifiedSession(response.bootstrap?.csrfToken);
            } catch (cleanupError) {
              console.error("stale verifyEmailCode session cleanup error:", cleanupError);
              if (isReachabilityError(cleanupError)) {
                setAuthServerStatus("offline");
              }
              setAuthError(
                "Could not clear the earlier sign-in. Check your connection and try again.",
              );
              setLoginState("error");
              return false;
            }
            setLoginState("idle");
            return false;
          }

          const completedMethod =
            consumePendingEmailCodeSignInMethod() ?? "password";
          const pendingRedirect = getPendingProviderRedirectState();
          setPendingProviderRedirectState(null);
          setPendingDesktopEmailResendState(null);
          if (isCapacitorNative()) await setNativePendingDesktopEmailResendState(null);
          await finalizeHumanSignIn({
            bootstrap: response.bootstrap,
            method: completedMethod,
            humanApiToken: response.humanApiToken,
            postAuthPath: pendingRedirect?.returnPath,
          });
          return true;
        } catch (error) {
          if (!isCurrentAttempt()) {
            setLoginState("idle");
            return false;
          }
          console.error("verifyEmailCode error:", error);
          if (isReachabilityError(error)) {
            setAuthServerStatus("offline");
            setAuthError("Could not reach the server. Check the connection and try again.");
            setLoginState("idle");
            return false;
          }
          setAuthError(getVerifyEmailCodeErrorMessage(error));
          setLoginState("error");
          return false;
        }
      })();

      emailVerificationRequestRef.current = requestPromise;
      try {
        return await requestPromise;
      } finally {
        if (emailVerificationRequestRef.current === requestPromise) {
          emailVerificationRequestRef.current = null;
        }
      }
    },
    [authServerStatus, finalizeHumanSignIn, isReachabilityError],
  );

  const resendEmailCode = useCallback(
    async ({ pendingAuthId }: { pendingAuthId: string }) => {
      if (authServerStatus !== "online") {
        setAuthError(
          authServerStatus === "checking"
            ? "Connecting to WorshipSync..."
            : "Could not reach the server. Check the connection and try again."
        );
        return {};
      }

      setAuthError("");
      const auth = getHumanAuth();
      const user = auth.currentUser;

      try {
        const desktopResend = !user
          ? isElectron()
            ? getPendingDesktopEmailResendState()
            : isCapacitorNative()
              ? await getNativePendingDesktopEmailResendState()
              : null
          : null;
        if (!user && !desktopResend) {
          setAuthError(AUTH_SIGN_IN_AGAIN_MESSAGE);
          return {};
        }

        const idToken = user ? await user.getIdToken(true) : undefined;
        const response = await resendEmailCodeRequest({
          ...(idToken ? { idToken } : {}),
          ...(desktopResend
            ? {
              desktopAuthId: desktopResend.desktopAuthId,
              desktopAuthSecret: desktopResend.desktopAuthSecret,
            }
            : {}),
          pendingAuthId,
          deviceId: getOrCreateDeviceId(),
          clientType: getAuthClientType(),
          clientPlatform: getAuthClientPlatform(),
          userAgent: navigator.userAgent,
          platform: navigator.platform,
          deviceLabel: getTrustedDeviceLabel(),
        });

        if (response.bootstrap) {
          const completedMethod =
            consumePendingEmailCodeSignInMethod() ?? "password";
          if (isCapacitorNative()) await setNativePendingDesktopEmailResendState(null);
          await finalizeHumanSignIn({
            bootstrap: response.bootstrap,
            method: completedMethod,
            humanApiToken: response.humanApiToken,
          });
          return {};
        }

        if (response.requiresEmailCode && response.pendingAuthId) {
          return {
            pendingAuthId: response.pendingAuthId,
            verificationEmail: response.verificationEmail,
          };
        }

        setAuthError("Could not resend the code. Try again.");
        return {};
      } catch (error) {
        console.error("resendEmailCode error:", error);
        if (isReachabilityError(error)) {
          setAuthServerStatus("offline");
          setAuthError(
            "Could not reach the server. Check the connection and try again."
          );
          return {};
        }
        setAuthError(getResendEmailCodeErrorMessage(error));
        return {};
      }
    },
    [authServerStatus, finalizeHumanSignIn, isReachabilityError]
  );

  const createChurchAccountHandler = useCallback(async ({
    method,
    churchName,
    adminName,
    adminEmail,
    password,
  }: {
    method: HumanAuthMethod;
    churchName: string;
    adminName: string;
    adminEmail?: string;
    password?: string;
  }) => {
    setLoginState("loading");
    setAuthError("");
    const auth = getHumanAuth();
    try {
      const authResult =
        method === "password"
          ? await (async () => {
            const email = String(adminEmail || "").trim();
            const signedInUser = auth.currentUser;
            if (signedInUser?.email?.trim().toLowerCase() === email.toLowerCase()) {
              return { status: "success" as const, user: signedInUser };
            }
            try {
              const credential = await createUserWithEmailAndPassword(
                auth,
                email,
                String(password || ""),
              );
              return { status: "success" as const, user: credential.user };
            } catch (error) {
              if ((error as { code?: string })?.code !== "auth/email-already-in-use") throw error;
              const credential = await signInWithEmailAndPassword(
                auth,
                email,
                String(password || ""),
              );
              return { status: "success" as const, user: credential.user };
            }
          })()
          : await authenticateHumanWithFirebase({
            method,
            email: adminEmail,
            password,
          });
      if (authResult.status !== "success") {
        setLoginState("error");
        return {};
      }
      const idToken = await authResult.user.getIdToken(true);
      const attemptEmail = authResult.user.email || adminEmail || "";
      const provisioningAttemptId = getOrCreateChurchCreationAttemptId(
        authResult.user.uid,
        attemptEmail,
      );
      const response = await createChurchAccount({
        idToken,
        churchName,
        adminName,
        provisioningAttemptId,
        deviceId: getOrCreateDeviceId(),
        clientType: getAuthClientType(),
        clientPlatform: getAuthClientPlatform(),
        userAgent: navigator.userAgent,
        platform: navigator.platform,
        deviceLabel: getTrustedDeviceLabel(),
      });
      clearChurchCreationAttemptId(authResult.user.uid, attemptEmail);
      if (response.requiresEmailCode && response.pendingAuthId) {
        setPendingEmailCodeSignInMethod(method);
      }
      setLoginState("idle");
      return {
        requiresEmailCode: response.requiresEmailCode,
        pendingAuthId: response.pendingAuthId,
        verificationEmail: response.verificationEmail,
      };
    } catch (error) {
      // The server may already have committed the church and membership even
      // when this request failed or its response was lost. Keep the Firebase
      // identity so a retry can resume as the same authorized owner.
      await signOutFirebaseAuth(auth);
      console.error("Create church error:", error);
      setAuthError(error instanceof Error ? error.message : "Could not create church");
      setLoginState("error");
      return {};
    }
  }, [authenticateHumanWithFirebase]);

  const forgotPassword = useCallback(async (email: string) => {
    if (authServerStatus !== "online") {
      setAuthError("Could not reach the server. Check the connection and try again.");
      throw new Error("Server unavailable");
    }

    setAuthError("");
    try {
      await forgotPasswordRequest(email);
    } catch (error) {
      if (isReachabilityError(error)) {
        setAuthServerStatus("offline");
      }
      setAuthError(getForgotPasswordErrorMessage(error));
      throw error;
    }
  }, [authServerStatus, isReachabilityError]);

  const updateSelfDisplayName = useCallback(async (displayName: string) => {
    const nextName = displayName.trim();
    if (!nextName) {
      setAuthError("Enter your name before saving.");
      return false;
    }
    try {
      await updateHumanProfile({ displayName: nextName });
      await refreshAuthBootstrap();
      return true;
    } catch (error) {
      setAuthError(
        error instanceof Error && error.message
          ? error.message
          : "Could not update your profile."
      );
      return false;
    }
  }, [refreshAuthBootstrap]);

  /**
   * Toggle one category. Optimistic, then reconciled by the bootstrap refresh.
   *
   * Only the changed category is sent: the endpoint preserves the rest, so a
   * client that does not know about a newer category cannot reset it.
   */
  const setNotificationPreference = useCallback(
    async (category: NotificationCategory, enabled: boolean) => {
      const next: NotificationPreference = enabled ? "on" : "off";
      const previous = notificationPreferences;
      setNotificationPreferences((current) => ({
        ...current,
        [category]: next,
      }));
      try {
        await updateHumanNotificationPreferences({ [category]: next });
        await refreshAuthBootstrap();
        return true;
      } catch (error) {
        setNotificationPreferences(previous);
        setAuthError(
          error instanceof Error && error.message
            ? error.message
            : "Could not update your notification settings."
        );
        return false;
      }
    },
    [notificationPreferences, refreshAuthBootstrap]
  );

  const acknowledgeFeatureHint = useCallback(async (featureId: string) => {
    const normalizedFeatureId = featureId.trim();
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*-v[1-9]\d*$/.test(normalizedFeatureId)) {
      return false;
    }
    const generation = getAuthenticatedSessionGeneration();
    setAcknowledgedFeatureHints((current) =>
      current.includes(normalizedFeatureId)
        ? current
        : [...current, normalizedFeatureId],
    );
    if (sessionKind !== "human") return true;
    try {
      const response = await acknowledgeHumanFeatureHint(normalizedFeatureId);
      if (generation === getAuthenticatedSessionGeneration()) {
        setAcknowledgedFeatureHints(response.acknowledgedFeatureHints);
      }
      return true;
    } catch {
      // The home screen keeps a local account-scoped fallback when offline.
      return false;
    }
  }, [sessionKind]);

  const setOperatorName = useCallback((value: string) => {
    setOperatorNameState(value);
    if (sessionKind === "workstation") {
      setWorkstationSessionOperatorName(value);
      clearLegacyWorkstationOperatorName();
      setUser(value);
      return;
    }
    setOperatorNameStorage(value);
  }, [sessionKind]);

  const endWorkstationOperatorSession = useCallback(async () => {
    if (sessionKind !== "workstation" || !device?.deviceId) {
      return;
    }
    const deviceId = device.deviceId;
    const token = getWorkstationToken();
    clearWorkstationSessionOperatorName();
    clearLegacyWorkstationOperatorName();
    setOperatorNameState("");
    const fallback = device.label?.trim() || "Operator";
    setUser(fallback);
    localStorage.setItem("user", fallback);
    globalFireDbInfo.user = fallback;
    navigate("/workstation/operator", { replace: true });
    try {
      await updateWorkstationOperator(deviceId, "", token);
    } catch (error) {
      console.error("Could not clear operator on server:", error);
    }
  }, [device, navigate, sessionKind]);

  const clearLocalSessionState = useCallback(async (
    nextPath: string,
    expectedSessionGeneration?: number,
  ) => {
    if (
      expectedSessionGeneration !== undefined &&
      expectedSessionGeneration !== getAuthenticatedSessionGeneration()
    ) return;
    invalidateAuthenticatedSessionGeneration();
    setAuthenticatedSessionExpected(false);
    dispatch({ type: "RESET" });
    dispatch(ActionCreators.clearHistory());
    applyBootstrap(null);
    setFirebaseDb(undefined);
    setIsSharedDataReady(false);
    setAuthenticatedSharedDataScope(null);
    setGlobalFirebaseDatabase(undefined);
    setGlobalFirebaseConnection(false);
    clearOperatorNameStorage();
    clearWorkstationSessionOperatorName();
    clearCsrfToken();
    if (sessionKind === "workstation") {
      clearWorkstationToken();
      // Same partition as projector/monitor/stream windows; do not leave a display token behind.
      clearDisplayToken();
    }
    if (sessionKind === "display") {
      clearDisplayToken();
    }
    const cleanupGeneration = getAuthenticatedSessionGeneration();
    const isCurrentCleanup = () => cleanupGeneration === getAuthenticatedSessionGeneration();
    try {
      await clearHumanApiToken({ isCurrent: isCurrentCleanup });
    } catch (error) {
      logAuthDiagnostic("error", "human_api_credential_clear_failed", {
        ...getAuthErrorDetails(error),
        sessionInvalidated: true,
      });
    }
    if (!isCurrentCleanup()) return;
    await signOutFirebaseAuth(getSharedDataAuth());
    if (!isCurrentCleanup()) return;
    setPendingEmailVerificationId(null);
    setPendingEmailVerificationEmail(null);
    setPendingEmailCodeSignInMethod(null);
    clearPendingLinkState();
    setAccess("full");
    reloadElectronDisplayWindows();
    navigate(nextPath, { replace: true });
  }, [applyBootstrap, clearPendingLinkState, dispatch, navigate, sessionKind]);

  const unlinkCurrentWorkstation = useCallback(async () => {
    if (sessionKind !== "workstation" || !device?.deviceId) {
      return;
    }
    invalidateAuthenticatedSessionGeneration();
    const unlinkGeneration = getAuthenticatedSessionGeneration();
    const token = getWorkstationToken();
    await unlinkWorkstationRequest(device.deviceId, token);
    if (unlinkGeneration !== getAuthenticatedSessionGeneration()) return;
    await signOutFirebaseAuth(getHumanAuth());
    if (unlinkGeneration !== getAuthenticatedSessionGeneration()) return;
    await clearLocalSessionState("/", unlinkGeneration);
  }, [clearLocalSessionState, device, sessionKind]);

  const logout = useCallback(async () => {
    invalidateAuthenticatedSessionGeneration();
    setAuthenticatedSessionExpected(false);
    const logoutGeneration = getAuthenticatedSessionGeneration();
    try {
      await logoutSession();
    } catch (error) {
      console.error("Sign-out error:", error);
    } finally {
      if (logoutGeneration !== getAuthenticatedSessionGeneration()) return;
      await signOutFirebaseAuth(getHumanAuth());
      if (logoutGeneration !== getAuthenticatedSessionGeneration()) return;
      await clearLocalSessionState("/login", logoutGeneration);
    }
  }, [clearLocalSessionState]);

  const value = useMemo(
    () => ({
      loginState,
      bootstrapStatus,
      authServerStatus,
      authServerRetryCount,
      sessionKind,
      userId,
      user,
      userEmail,
      linkedAuthMethods,
      pendingLinkState,
      clearPendingLinkState,
      authenticateHumanWithFirebase,
      database,
      uploadPreset,
      login,
      completeDesktopExchange,
      claimEmailVerificationChallenge,
      verifyEmailCode,
      resendEmailCode,
      createChurchAccount: createChurchAccountHandler,
      forgotPassword,
      enterGuestMode,
      exitGuestMode,
      setLoginState,
      logout,
      unlinkCurrentWorkstation,
      endWorkstationOperatorSession,
      firebaseDb,
      hostId,
      activeInstances,
      access,
      controllerAccess: access,
      permissions,
      canViewTeams,
      hasBroadTeamsReadAccess,
      canUseTeamsLiveSync,
      canEditTeams,
      canEditServices,
      canViewServices,
      canViewTeam,
      canEditTeam,
      churchId,
      churchName,
      churchStatus,
      recoveryEmail,
      churchBranding,
      churchBrandingStatus,
      churchIntegrations,
      churchIntegrationsStatus,
      currentServiceWorkspace,
      currentServiceWorkspaceStatus,
      refreshChurchIntegrationsSync,
      role,
      authError,
      clearAuthError,
      pendingEmailVerificationId,
      pendingEmailVerificationEmail,
      clearPendingEmailVerification,
      operatorName,
      device,
      setOperatorName,
      refreshAuthBootstrap,
      refreshPresentationListeners,
      updateSelfDisplayName,
      notificationCategories,
      notificationPreferences,
      setNotificationPreference,
      acknowledgedFeatureHints,
      acknowledgeFeatureHint,
      sharedDataReady: isSharedDataScopeReady,
      realtimeConnected,
      contentHiddenByOutput:
        contentHiddenStatusScopeRef.current === sharedDataSessionScope
          ? contentHiddenByOutput
          : {},
    }),
    [
      loginState,
      bootstrapStatus,
      authServerStatus,
      authServerRetryCount,
      sessionKind,
      userId,
      user,
      userEmail,
      linkedAuthMethods,
      pendingLinkState,
      clearPendingLinkState,
      authenticateHumanWithFirebase,
      database,
      uploadPreset,
      login,
      completeDesktopExchange,
      claimEmailVerificationChallenge,
      verifyEmailCode,
      resendEmailCode,
      createChurchAccountHandler,
      forgotPassword,
      enterGuestMode,
      exitGuestMode,
      setLoginState,
      logout,
      unlinkCurrentWorkstation,
      endWorkstationOperatorSession,
      firebaseDb,
      hostId,
      activeInstances,
      access,
      permissions,
      canViewTeams,
      hasBroadTeamsReadAccess,
      canUseTeamsLiveSync,
      canEditTeams,
      canEditServices,
      canViewServices,
      canViewTeam,
      canEditTeam,
      churchId,
      churchName,
      churchStatus,
      recoveryEmail,
      churchBranding,
      churchBrandingStatus,
      churchIntegrations,
      churchIntegrationsStatus,
      currentServiceWorkspace,
      currentServiceWorkspaceStatus,
      refreshChurchIntegrationsSync,
      role,
      authError,
      clearAuthError,
      pendingEmailVerificationId,
      pendingEmailVerificationEmail,
      clearPendingEmailVerification,
      operatorName,
      device,
      setOperatorName,
      refreshAuthBootstrap,
      refreshPresentationListeners,
      updateSelfDisplayName,
      notificationCategories,
      notificationPreferences,
      setNotificationPreference,
      acknowledgedFeatureHints,
      acknowledgeFeatureHint,
      isSharedDataScopeReady,
      realtimeConnected,
      contentHiddenByOutput,
      sharedDataSessionScope,
    ]
  );

  return (
    <GlobalInfoContext.Provider value={value}>
      {children}
    </GlobalInfoContext.Provider>
  );
};

export default GlobalInfoProvider;
