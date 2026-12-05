import type { AppSurface } from "./platform";

export type LocalDatabaseOperation = "open" | "prepare" | "verify";

const operationCopy: Record<LocalDatabaseOperation, string> = {
  open: "open the local database",
  prepare: "prepare the local workspace",
  verify: "verify the local database",
};

export const getLocalDatabaseFailureMessage = (
  operation: LocalDatabaseOperation,
  surface: AppSurface,
): string => {
  const failure = `WorshipSync couldn't ${operationCopy[operation]}`;
  if (surface === "capacitor") {
    return `${failure}. Close and reopen the app, then try again.`;
  }
  if (surface === "electron") {
    return `${failure}. Close and reopen the desktop app, then try again.`;
  }
  return `${failure}. Check that browser storage is available, then reload WorshipSync.`;
};
