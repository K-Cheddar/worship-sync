import { isCapacitorNative } from "./environment";

const STORAGE_PREFIX = "worshipsync_";
let secureStoragePromise: Promise<typeof import("@aparajita/capacitor-secure-storage").SecureStorage> | null = null;

const getSecureStorage = async () => {
  if (!isCapacitorNative()) {
    throw new Error("Secure native storage is available only in Capacitor.");
  }
  if (!secureStoragePromise) {
    secureStoragePromise = (async () => {
      const { SecureStorage, KeychainAccess } = await import(
        "@aparajita/capacitor-secure-storage"
      );
      await SecureStorage.setKeyPrefix(STORAGE_PREFIX);
      await SecureStorage.setSynchronize(false);
      await SecureStorage.setDefaultKeychainAccess(
        KeychainAccess.whenUnlockedThisDeviceOnly,
      );
      return SecureStorage;
    })().catch((error: unknown) => {
      secureStoragePromise = null;
      throw error;
    });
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
