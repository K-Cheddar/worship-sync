import { Capacitor } from "@capacitor/core";
import { isCapacitorNative } from "./environment";

const STORAGE_PREFIX = "worshipsync_";
const isNativeStorageDiagnosticsEnabled =
  import.meta.env?.DEV || import.meta.env?.MODE === "capacitor-development";
type SecureStorageMethods = Pick<
  typeof import("@aparajita/capacitor-secure-storage").SecureStorage,
  "getItem" | "setItem" | "remove"
>;

let secureStoragePromise: Promise<SecureStorageMethods> | null = null;

const getSecureStorage = async (): Promise<SecureStorageMethods> => {
  if (!isCapacitorNative()) {
    throw new Error("Secure native storage is available only in Capacitor.");
  }
  if (!secureStoragePromise) {
    let initializationStage = "load plugin";
    secureStoragePromise = (async () => {
      const { SecureStorage, KeychainAccess } = await import(
        "@aparajita/capacitor-secure-storage"
      );
      initializationStage = "set key prefix";
      await SecureStorage.setKeyPrefix(STORAGE_PREFIX);
      initializationStage = "disable keychain synchronization";
      await SecureStorage.setSynchronize(false);
      initializationStage = "set keychain accessibility";
      await SecureStorage.setDefaultKeychainAccess(
        KeychainAccess.whenUnlockedThisDeviceOnly,
      );
      initializationStage = "ready";

      // Capacitor plugin proxies expose synthetic native methods through property
      // access, including `then`. Resolving a promise with the proxy makes the
      // promise machinery treat it as a thenable and call SecureStorage.then().
      // Resolve only with this plain adapter so the proxy never crosses a promise
      // boundary.
      return {
        getItem: (key: string) => SecureStorage.getItem(key),
        setItem: (key: string, value: string) =>
          SecureStorage.setItem(key, value),
        remove: (key: string) => SecureStorage.remove(key),
      };
    })().then(
      (storage) => {
        if (isNativeStorageDiagnosticsEnabled) {
          console.info("[native-storage] Secure storage initialized", {
            platform: Capacitor.getPlatform(),
          });
        }
        return storage;
      },
      (error: unknown) => {
        if (isNativeStorageDiagnosticsEnabled) {
          console.warn("[native-storage] Secure storage initialization failed", {
            platform: Capacitor.getPlatform(),
            stage: initializationStage,
            errorType: error instanceof Error ? error.name : typeof error,
          });
        }
        secureStoragePromise = null;
        throw error;
      },
    );
  }
  return secureStoragePromise;
};

export const initializeNativeSecureStorage = async (): Promise<void> => {
  if (isCapacitorNative()) await getSecureStorage();
};

export const getNativeSecureString = async (
  key: string,
): Promise<string | null> => {
  const storage = await getSecureStorage();
  return storage.getItem(key);
};

export const setNativeSecureString = async (
  key: string,
  value: string,
): Promise<void> => {
  const storage = await getSecureStorage();
  await storage.setItem(key, value);
};

export const removeNativeSecureValue = async (key: string): Promise<void> => {
  const storage = await getSecureStorage();
  await storage.remove(key);
};
