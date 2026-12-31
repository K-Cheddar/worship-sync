export const acquireContentSessionLock = jest.fn().mockResolvedValue(null);
export const cleanupRetainedContentDatabase = jest.fn().mockResolvedValue("not-due");
export const getPersistedContentDatabaseRecovery = jest.fn().mockResolvedValue(undefined);
export const prepareContentDatabaseRecovery = jest.fn(async ({ baseDatabaseName }: { baseDatabaseName: string }) => ({
  enabled: true,
  selectedDatabaseName: baseDatabaseName,
  status: "healthy" as const,
}));
export const retryContentDatabaseRecovery = jest.fn();
export const runContentDatabaseRecovery = jest.fn();
export const setContentDatabaseRecoveryDeferred = jest.fn();
export const supportsContentDatabaseStructuralRecovery = (adapter: string) => adapter === "idb";
export const tryAcquireContentRecoveryLock = jest.fn().mockResolvedValue(null);
