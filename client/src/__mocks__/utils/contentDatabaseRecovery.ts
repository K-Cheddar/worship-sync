export const acquireContentSessionLock = jest.fn().mockResolvedValue(null);
export const cleanupRetainedContentDatabase = jest.fn().mockResolvedValue("not-due");
export const getPersistedContentDatabaseRecovery = jest.fn().mockResolvedValue(undefined);
export const isContentRecoveryEnabledForTenant = jest.fn(() => false);
export const prepareContentDatabaseRecovery = jest.fn();
export const retryContentDatabaseRecovery = jest.fn();
export const runContentDatabaseRecovery = jest.fn();
export const setContentDatabaseRecoveryDeferred = jest.fn();
export const tryAcquireContentRecoveryLock = jest.fn().mockResolvedValue(null);
