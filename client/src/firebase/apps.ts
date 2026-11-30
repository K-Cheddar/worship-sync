import { FirebaseApp, getApp, getApps, initializeApp } from "firebase/app";
import {
  Auth,
  getAuth,
  inMemoryPersistence,
  initializeAuth,
  Persistence,
} from "firebase/auth";
import { Database, getDatabase } from "firebase/database";
import { isCapacitorNative } from "../utils/environment";
import {
  getNativeSecureString,
  initializeNativeSecureStorage,
  removeNativeSecureValue,
  setNativeSecureString,
} from "../utils/secureNativeStorage";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  databaseURL: import.meta.env.VITE_FIREBASE_DATABASE_URL,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

const getNamedApp = (name: string): FirebaseApp => {
  const existing = getApps().find((app) => app.name === name);
  if (existing) {
    return existing;
  }
  return initializeApp(firebaseConfig, name);
};

export const getHumanAuthApp = () => getNamedApp("worshipsync-human-auth");
const nativeFirebaseAuthPersistence = {
  type: "LOCAL" as const,
  _shouldAllowMigration: false,
  _isAvailable: async () => {
    await initializeNativeSecureStorage();
    return isCapacitorNative();
  },
  _set: async (key: string, value: unknown) =>
    setNativeSecureString(`firebase:${key}`, JSON.stringify(value)),
  _get: async <T,>(key: string): Promise<T | null> => {
    const value = await getNativeSecureString(`firebase:${key}`);
    if (value === null) return null;
    try {
      return JSON.parse(value) as T;
    } catch {
      return null;
    }
  },
  _remove: async (key: string) =>
    removeNativeSecureValue(`firebase:${key}`),
  // Native apps have one app auth instance. There is no cross-tab storage
  // event to subscribe to, and migrations from browser storage are disabled.
  _addListener: (_key: string, _listener: unknown) => undefined,
  _removeListener: (_key: string, _listener: unknown) => undefined,
};

export const getHumanAuth = (): Auth => {
  const app = getHumanAuthApp();
  if (isCapacitorNative()) {
    return initializeAuth(app, {
      persistence: nativeFirebaseAuthPersistence as unknown as Persistence,
    });
  }
  return getAuth(app);
};

export const getSharedDataApp = () => getNamedApp("worshipsync-shared-data");
/**
 * Shared-data credentials are short-lived custom tokens minted during each
 * renderer's bootstrap. Keep them renderer-local so a startup/sign-out in one
 * tab or Electron window cannot replace the RTDB identity in another.
 */
export const getSharedDataAuth = (): Auth =>
  initializeAuth(getSharedDataApp(), { persistence: inMemoryPersistence });
export const getSharedDataDatabase = (): Database =>
  getDatabase(getSharedDataApp());

export const getDefaultFirebaseApp = (): FirebaseApp => {
  if (getApps().length > 0) {
    return getApp();
  }
  return initializeApp(firebaseConfig);
};
