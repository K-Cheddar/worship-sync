import type {
  ContentDatabaseRecoveryUi,
  ControllerStartupInfo,
} from "../context/controllerInfo";

export const isControllerStartupBlockingContent = ({
  dbProgress,
  recovery,
  startupInfo,
}: {
  dbProgress?: number | null;
  recovery?: Pick<ContentDatabaseRecoveryUi, "savedContentAvailable" | "status">;
  startupInfo?: Pick<ControllerStartupInfo, "stage">;
}) =>
  (dbProgress !== 100 && !recovery?.savedContentAvailable) ||
  (recovery?.status === "deferred" && !recovery.savedContentAvailable) ||
  recovery?.status === "optimizing" ||
  startupInfo?.stage === "optimizing-offline-content";
