import { FirebaseApp, getApp, getApps, initializeApp } from "firebase/app";
import {
  Auth,
  getAuth,
  inMemoryPersistence,
  initializeAuth,
  connectAuthEmulator,
} from "firebase/auth";
import { connectDatabaseEmulator, Database, getDatabase } from "firebase/database";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  databaseURL: import.meta.env.VITE_FIREBASE_DATABASE_URL,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

const authEmulatorConnections = new WeakSet<Auth>();
const databaseEmulatorConnections = new WeakSet<Database>();
const localFirebaseEmulatorHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Connect only explicitly configured, loopback Firebase Auth emulators. */
export const connectFirebaseAuthEmulator = (
  auth: Auth,
  address = import.meta.env.VITE_FIREBASE_AUTH_EMULATOR_HOST?.trim(),
) => {
  if (!address || authEmulatorConnections.has(auth)) return auth;

  let url: URL;
  try {
    url = new URL(address.includes("://") ? address : `http://${address}`);
  } catch {
    throw new Error("VITE_FIREBASE_AUTH_EMULATOR_HOST must be a local host and port.");
  }
  if (
    url.protocol !== "http:" ||
    !localFirebaseEmulatorHosts.has(url.hostname.toLowerCase()) ||
    !url.port ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("Firebase Auth emulator configuration must target a loopback HTTP host and port.");
  }

  connectAuthEmulator(auth, url.origin, { disableWarnings: true });
  authEmulatorConnections.add(auth);
  return auth;
};

/** Connect only explicitly configured loopback Realtime Database emulators. */
export const connectFirebaseDatabaseEmulator = (
  database: Database,
  address = import.meta.env.VITE_FIREBASE_DATABASE_EMULATOR_HOST?.trim(),
) => {
  if (!address || databaseEmulatorConnections.has(database)) return database;

  let url: URL;
  try {
    url = new URL(address.includes("://") ? address : `http://${address}`);
  } catch {
    throw new Error("VITE_FIREBASE_DATABASE_EMULATOR_HOST must be a local host and port.");
  }
  if (
    url.protocol !== "http:" ||
    !localFirebaseEmulatorHosts.has(url.hostname.toLowerCase()) ||
    !url.port ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("Firebase Realtime Database emulator configuration must target a loopback HTTP host and port.");
  }

  connectDatabaseEmulator(database, url.hostname.replace(/^\[|\]$/g, ""), Number(url.port));
  databaseEmulatorConnections.add(database);
  return database;
};

const getNamedApp = (name: string): FirebaseApp => {
  const existing = getApps().find((app) => app.name === name);
  if (existing) {
    return existing;
  }
  return initializeApp(firebaseConfig, name);
};

export const getHumanAuthApp = () => getNamedApp("worshipsync-human-auth");
export const getHumanAuth = (): Auth =>
  connectFirebaseAuthEmulator(getAuth(getHumanAuthApp()));

export const getSharedDataApp = () => getNamedApp("worshipsync-shared-data");
/**
 * Shared-data credentials are short-lived custom tokens minted during each
 * renderer's bootstrap. Keep them renderer-local so a startup/sign-out in one
 * tab or Electron window cannot replace the RTDB identity in another.
 */
export const getSharedDataAuth = (): Auth =>
  connectFirebaseAuthEmulator(
    initializeAuth(getSharedDataApp(), { persistence: inMemoryPersistence }),
  );
export const getSharedDataDatabase = (): Database =>
  connectFirebaseDatabaseEmulator(getDatabase(getSharedDataApp()));

export const getDefaultFirebaseApp = (): FirebaseApp => {
  if (getApps().length > 0) {
    return getApp();
  }
  return initializeApp(firebaseConfig);
};
