import { Database } from "firebase/database";
import { Cloudinary } from "@cloudinary/url-gen";
import type PouchDB from "pouchdb-browser";
import type { NotificationCategory, NotificationPreference } from "../api/authTypes";
import { emptyChurchBranding } from "../utils/churchBranding";
import { createDefaultChurchIntegrations } from "../types/integrations";
import { createDefaultCurrentServiceWorkspace } from "../utils/currentServiceWorkspace";

/** Mock EventTarget for testing (broadcast, updater, etc.) */
export class MockEventTarget implements EventTarget {
  private listeners: { [key: string]: EventListener[] } = {};

  addEventListener(type: string, listener: EventListener): void {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(listener);
  }

  removeEventListener(type: string, listener: EventListener): void {
    if (!this.listeners[type]) return;
    this.listeners[type] = this.listeners[type].filter((l) => l !== listener);
  }

  dispatchEvent(event: Event): boolean {
    (this.listeners[event.type] ?? []).forEach((l) => l(event));
    return true;
  }
}

/** Default PouchDB-shaped mock; override get/put as needed */
export function createMockPouchDB(
  overrides: Partial<Record<string, unknown>> = {},
): PouchDB.Database {
  return {
    get: jest.fn().mockResolvedValue({ _id: "credits", list: [] }),
    info: jest.fn().mockResolvedValue({ update_seq: 0 }),
    put: jest.fn(),
    find: jest.fn(),
    createIndex: jest.fn(),
    getIndexes: jest.fn(),
    deleteIndex: jest.fn(),
    ...overrides,
  } as unknown as PouchDB.Database;
}

/** Default Firebase Database-shaped mock */
export const mockFirebaseDb = {
  app: { name: "test" },
  type: "database",
  ref: jest.fn(),
  onValue: jest.fn(),
} as unknown as Database;

/** ControllerInfoContext value for tests */
export function createMockControllerContext(
  overrides: {
    db?: PouchDB.Database;
    dbProgress?: number | null;
    [key: string]: unknown;
  } = {},
) {
  const { db: overrideDb, ...rest } = overrides;
  return {
    db: overrideDb ?? createMockPouchDB(),
    dbProgress: 100,
    startupInfo: {
      stage: "completed" as const,
      startedAt: Date.now(),
      lastMeaningfulActivityAt: Date.now(),
      failure: null,
    },
    subscribeToStartupActivity: () => () => {},
    bootstrapReady: true,
    canCreateBootstrapDocuments: () => true,
    isGuestSession: false,
    setIsMobile: jest.fn(),
    updater: new MockEventTarget(),
    bibleDb: undefined,
    cloud: new Cloudinary({ cloud: { cloudName: "test" } }),
    isMobile: false,
    isPhone: false,
    bibleDbProgress: 100,
    bibleStartupFailure: null,
    setIsPhone: jest.fn(),
    logout: jest.fn(),
    login: jest.fn(),
    connectionStatus: { status: "connected" as const, retryCount: 0 },
    pullFromRemote: jest.fn(),
    ...rest,
  };
}

/** GlobalInfoContext value for tests */
export function createMockGlobalContext(
  overrides: Record<string, unknown> = {},
) {
  return {
    user: "test-user",
    userId: "test-user-id",
    userEmail: "",
    firebaseDb: mockFirebaseDb,
    authenticateHumanWithFirebase: jest.fn(),
    login: jest.fn(),
    claimEmailVerificationChallenge: jest.fn(),
    verifyEmailCode: jest.fn(),
    resendEmailCode: jest.fn(),
    createChurchAccount: jest.fn(),
    forgotPassword: jest.fn(),
    logout: jest.fn(),
    unlinkCurrentWorkstation: jest.fn(),
    enterGuestMode: jest.fn(),
    exitGuestMode: jest.fn(),
    loginState: "success" as const,
    bootstrapStatus: "ready" as const,
    authServerStatus: "online" as const,
    authServerRetryCount: 0,
    sessionKind: "human" as const,
    database: "test",
    setDatabase: jest.fn(),
    setUser: jest.fn(),
    uploadPreset: "",
    setLoginState: jest.fn(),
    sharedDataReady: true,
    hostId: "test-host",
    activeInstances: [],
    access: "full" as const,
    boardAccess: { moderate: true, administer: true },
    canModerateBoards: true,
    canAdministerBoards: true,
    permissions: { teams: "edit" as const },
    canViewTeams: true,
    hasBroadTeamsReadAccess: true,
    canUseTeamsLiveSync: true,
    canEditTeams: true,
    canEditServices: true,
    canViewServices: true,
    completeDesktopExchange: jest.fn(() => Promise.resolve(true)),
    canViewTeam: jest.fn(() => true),
    canEditTeam: jest.fn(() => true),
    churchId: "church-1",
    churchName: "",
    churchStatus: "active",
    recoveryEmail: "admin@example.com",
    churchBranding: emptyChurchBranding(),
    churchBrandingStatus: "ready" as const,
    churchIntegrations: createDefaultChurchIntegrations(),
    churchIntegrationsStatus: "ready" as const,
    currentServiceWorkspace: createDefaultCurrentServiceWorkspace(),
    currentServiceWorkspaceStatus: "ready" as const,
    refreshChurchIntegrationsSync: jest.fn(),
    role: "admin",
    authError: "",
    clearAuthError: jest.fn(),
    linkedAuthMethods: [],
    pendingLinkState: null,
    clearPendingLinkState: jest.fn(),
    pendingEmailVerificationId: null,
    pendingEmailVerificationEmail: null,
    clearPendingEmailVerification: jest.fn(),
    operatorName: "",
    device: null,
    setOperatorName: jest.fn(),
    refreshAuthBootstrap: jest.fn(() => Promise.resolve(true)),
    refreshPresentationListeners: jest.fn(),
    updateSelfDisplayName: jest.fn(() => Promise.resolve(true)),
    notificationCategories: [
      "scheduleAssignments",
      "scheduleReminders",
      "scheduleResponses",
      "intakeSubmissions",
    ] as NotificationCategory[],
    notificationPreferences: {
      scheduleAssignments: "default",
      scheduleReminders: "default",
      scheduleResponses: "default",
      intakeSubmissions: "default",
    } as Record<NotificationCategory, NotificationPreference>,
    setNotificationPreference: jest.fn(() => Promise.resolve(true)),
    endWorkstationOperatorSession: jest.fn(),
    ...overrides,
    controllerAccess:
      (overrides.controllerAccess as "none" | "view" | "music" | "full" | undefined) ??
      (overrides.access === "member"
        ? "none"
        : (overrides.access as "none" | "view" | "music" | "full" | undefined)) ??
      "full",
  };
}

/** GlobalInfoContext value for Credits page (uses database for paths) */
export function createMockGlobalInfo(overrides: Record<string, unknown> = {}) {
  return {
    user: "testUser",
    userId: "test-user-id",
    userEmail: "",
    firebaseDb: mockFirebaseDb,
    authenticateHumanWithFirebase: jest.fn(),
    login: jest.fn(),
    claimEmailVerificationChallenge: jest.fn(),
    verifyEmailCode: jest.fn(),
    resendEmailCode: jest.fn(),
    createChurchAccount: jest.fn(),
    forgotPassword: jest.fn(),
    logout: jest.fn(),
    unlinkCurrentWorkstation: jest.fn(),
    enterGuestMode: jest.fn(),
    exitGuestMode: jest.fn(),
    loginState: "success" as const,
    bootstrapStatus: "ready" as const,
    authServerStatus: "online" as const,
    authServerRetryCount: 0,
    sessionKind: "human" as const,
    database: "test-database",
    uploadPreset: "test-preset",
    setLoginState: jest.fn(),
    sharedDataReady: true,
    hostId: "test-host",
    activeInstances: [],
    access: "full" as const,
    permissions: { teams: "edit" as const },
    boardAccess: { moderate: true, administer: true },
    canModerateBoards: true,
    canAdministerBoards: true,
    canViewTeams: true,
    hasBroadTeamsReadAccess: true,
    canUseTeamsLiveSync: true,
    canEditTeams: true,
    canEditServices: true,
    canViewServices: true,
    completeDesktopExchange: jest.fn(() => Promise.resolve(true)),
    canViewTeam: jest.fn(() => true),
    canEditTeam: jest.fn(() => true),
    churchId: "church-1",
    churchName: "",
    churchStatus: "active",
    recoveryEmail: "admin@example.com",
    churchBranding: emptyChurchBranding(),
    churchBrandingStatus: "ready" as const,
    churchIntegrations: createDefaultChurchIntegrations(),
    churchIntegrationsStatus: "ready" as const,
    currentServiceWorkspace: createDefaultCurrentServiceWorkspace(),
    currentServiceWorkspaceStatus: "ready" as const,
    refreshChurchIntegrationsSync: jest.fn(),
    role: "admin",
    authError: "",
    clearAuthError: jest.fn(),
    linkedAuthMethods: [],
    pendingLinkState: null,
    clearPendingLinkState: jest.fn(),
    pendingEmailVerificationId: null,
    pendingEmailVerificationEmail: null,
    clearPendingEmailVerification: jest.fn(),
    operatorName: "",
    device: null,
    setOperatorName: jest.fn(),
    refreshAuthBootstrap: jest.fn(() => Promise.resolve(true)),
    refreshPresentationListeners: jest.fn(),
    updateSelfDisplayName: jest.fn(() => Promise.resolve(true)),
    notificationCategories: [
      "scheduleAssignments",
      "scheduleReminders",
      "scheduleResponses",
      "intakeSubmissions",
    ] as NotificationCategory[],
    notificationPreferences: {
      scheduleAssignments: "default",
      scheduleReminders: "default",
      scheduleResponses: "default",
      intakeSubmissions: "default",
    } as Record<NotificationCategory, NotificationPreference>,
    setNotificationPreference: jest.fn(() => Promise.resolve(true)),
    endWorkstationOperatorSession: jest.fn(() => Promise.resolve()),
    setUser: jest.fn(),
    setDatabase: jest.fn(),
    ...overrides,
    controllerAccess:
      (overrides.controllerAccess as "none" | "view" | "music" | "full" | undefined) ??
      (overrides.access === "member"
        ? "none"
        : (overrides.access as "none" | "view" | "music" | "full" | undefined)) ??
      "full",
  };
}

/** ResizeObserver mock for jsdom */
export const mockResizeObserver = {
  observe: jest.fn(),
  unobserve: jest.fn(),
  disconnect: jest.fn(),
};

/** IntersectionObserver mock for jsdom */
export class MockIntersectionObserver {
  observe = jest.fn();
  unobserve = jest.fn();
  disconnect = jest.fn();
  callback: IntersectionObserverCallback;
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
  }
}
