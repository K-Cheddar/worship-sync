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
const secureStorageMutations = new Map<string, Promise<void>>();

const serializeSecureMutation = <T>(key: string, mutation: () => Promise<T>) => {
  const previous = secureStorageMutations.get(key) ?? Promise.resolve();
  const operation = previous.catch(() => undefined).then(mutation);
  const settled = operation.then(() => undefined, () => undefined);
  secureStorageMutations.set(key, settled);
  void settled.then(() => {
    if (secureStorageMutations.get(key) === settled) secureStorageMutations.delete(key);
  });
  return operation;
};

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
  await secureStorageMutations.get(key)?.catch(() => undefined);
  const storage = await getSecureStorage();
  return storage.getItem(key);
};

export const setNativeSecureString = async (
  key: string,
  value: string,
): Promise<void> => {
  await serializeSecureMutation(key, async () => {
    const storage = await getSecureStorage();
    await storage.setItem(key, value);
  });
};

export const setNativeSecureStringIfCurrent = async (
  key: string,
  value: string,
  isCurrent: () => boolean,
): Promise<boolean> => serializeSecureMutation(key, async () => {
  if (!isCurrent()) return false;
  const storage = await getSecureStorage();
  if (!isCurrent()) return false;
  await storage.setItem(key, value);
  if (!isCurrent()) {
    if (await storage.getItem(key) === value) await storage.remove(key);
    return false;
  }
  return true;
});

export const removeNativeSecureValue = async (key: string): Promise<void> => {
  await serializeSecureMutation(key, async () => {
    const storage = await getSecureStorage();
    await storage.remove(key);
  });
};

/** Remove a value only if no newer credential has replaced it in secure storage. */
export const removeNativeSecureValueIf = async (
  key: string,
  expectedValue: string,
): Promise<boolean> => serializeSecureMutation(key, async () => {
  const storage = await getSecureStorage();
  if (await storage.getItem(key) !== expectedValue) return false;
  await storage.remove(key);
  return true;
});

export const removeNativeSecureValueIfCurrent = async (
  key: string,
  isCurrent: () => boolean,
): Promise<boolean> => serializeSecureMutation(key, async () => {
  if (!isCurrent()) return false;
  const storage = await getSecureStorage();
  if (!isCurrent()) return false;
  await storage.remove(key);
  return true;
});
