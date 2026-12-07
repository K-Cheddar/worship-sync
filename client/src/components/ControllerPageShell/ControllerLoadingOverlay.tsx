import { useMemo } from "react";
import {
  BOOTSTRAP_LOADING_MESSAGES,
  RotatingLoadingMessage,
  WorshipSyncLoadingContent,
} from "../LoadingScreenPresentation";
import { useSlowStartupMessage } from "../../hooks/useSlowStartupMessage";
import {
  DbStartupLoadingDetails,
  DbStartupFailurePanel,
  getStartupStageLabel,
  isRecoveryStartupStage,
} from "./DbStartupStatusUi";
import Button from "../Button/Button";
import type {
  ConnectionStatus,
  ControllerStartupInfo,
  StartupActivitySubscription,
  StartupFailure,
} from "../../context/controllerInfo";

type ControllerLoadingOverlayProps = {
  dbProgress?: number | null;
  savedContentAvailable?: boolean;
  connectionStatus?: ConnectionStatus;
  startupInfo?: ControllerStartupInfo;
  subscribeToStartupActivity?: StartupActivitySubscription;
  user?: string;
  churchName?: string;
};

const ControllerLoadingOverlay = ({
  dbProgress = null,
  savedContentAvailable = false,
  connectionStatus,
  startupInfo,
  subscribeToStartupActivity,
}: ControllerLoadingOverlayProps) => {
  const fallbackStartupInfo = useMemo(() => {
    const now = Date.now();
    return {
      stage: "connecting-to-server" as const,
      startedAt: now,
      lastMeaningfulActivityAt: now,
      failure: null,
    };
  }, []);
  const currentStartupInfo = startupInfo ?? fallbackStartupInfo;
  const isComplete = dbProgress === 100 || currentStartupInfo.stage === "completed";
  const fallbackFailure: StartupFailure | null =
    connectionStatus?.status === "failed" && !isComplete
      ? {
          kind: "server-connection",
          message:
            connectionStatus.message ||
            "Check your network connection, then reload WorshipSync to try again.",
        }
      : null;
  const failure = currentStartupInfo.failure ?? fallbackFailure;
  const showSlowStartupMessage = useSlowStartupMessage(
    currentStartupInfo.lastMeaningfulActivityAt,
    isComplete || Boolean(failure),
    subscribeToStartupActivity,
  );

  if (dbProgress === 100) {
    if (!failure && connectionStatus?.status !== "retrying" && connectionStatus?.status !== "failed") return null;
    const isFailure = Boolean(failure) || connectionStatus?.status === "failed";
    return (
      <div
        role={isFailure ? "alert" : "status"}
        className={`fixed top-0 inset-x-0 z-[60] border-b px-4 py-2 text-center text-sm text-white shadow-lg ${isFailure ? "border-red-400/40 bg-red-950" : "border-yellow-400/40 bg-yellow-950"}`}
      >
        {(connectionStatus?.status === "failed" && connectionStatus.message) ||
          failure?.message || connectionStatus?.message ||
          (connectionStatus?.status === "failed"
            ? "Sync stopped. Check your connection and reload to try again."
            : "Sync is reconnecting. New changes may be delayed.")}
      </div>
    );
  }

  if (savedContentAvailable) {
    if (failure) {
      return (
        <div
          role="alert"
          data-testid="saved-content-startup-status"
          className="fixed inset-x-0 top-0 z-[60] flex items-center justify-center gap-3 border-b border-red-400/40 bg-red-950 px-4 py-2 text-sm text-white shadow-lg"
        >
          <span>{failure.message}</span>
          <Button
            onClick={() => window.location.reload()}
            variant="cta"
            padding="px-3 py-1"
          >
            Reload WorshipSync
          </Button>
        </div>
      );
    }

    return (
      <div
        role="status"
        data-testid="saved-content-startup-status"
        className="fixed inset-x-0 top-0 z-[60] flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-yellow-400/40 bg-yellow-950 px-4 py-2 text-center text-sm text-white shadow-lg"
      >
        <span>Saved content is available while WorshipSync finishes startup.</span>
        {currentStartupInfo.stage === "synchronizing-database-content" &&
          dbProgress !== null && (
            <span>Database sync: {dbProgress}%</span>
          )}
        {currentStartupInfo.stage === "processing-content-locally" && (
          <span>Processing incoming database content locally.</span>
        )}
        {isRecoveryStartupStage(currentStartupInfo.stage) && (
          <span>{getStartupStageLabel(currentStartupInfo.stage)}.</span>
        )}
        {connectionStatus?.status === "retrying" && (
          <span>Reconnecting to the server. WorshipSync will automatically try again.</span>
        )}
        {showSlowStartupMessage && connectionStatus?.status !== "retrying" && (
          <>
            <span>WorshipSync hasn&apos;t reported progress for a while. You can retry startup.</span>
            <Button
              onClick={() => window.location.reload()}
              variant="cta"
              padding="px-3 py-1"
            >
              Retry startup
            </Button>
          </>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="controller-loading-overlay"
      className="fixed inset-0 z-[60] flex h-dvh min-h-0 w-full flex-col items-center justify-center gap-6 bg-homepage-canvas/85 px-4 text-white backdrop-blur-[2px]"
      aria-busy={!failure}
    >
      <WorshipSyncLoadingContent>
        {failure ? (
          <DbStartupFailurePanel
            failure={failure}
            startupInfo={currentStartupInfo}
            dbProgress={dbProgress}
            connectionStatus={connectionStatus}
          />
        ) : (
          <>
            <p data-testid="startup-stage" className="text-sm leading-5 text-gray-200">
              {getStartupStageLabel(currentStartupInfo.stage)}
            </p>
            <RotatingLoadingMessage messages={BOOTSTRAP_LOADING_MESSAGES} />
            {connectionStatus?.status === "retrying" && (
              <p role="status" className="text-sm text-yellow-300">
                Reconnecting to the server… WorshipSync will automatically try again.
              </p>
            )}
            {dbProgress !== null && dbProgress < 100 &&
              currentStartupInfo.stage === "processing-content-locally" && (
              <p role="status" className="text-xs text-gray-300">
                Processing incoming database content locally.
              </p>
            )}
            {isRecoveryStartupStage(currentStartupInfo.stage) && (
              <p role="status" className="text-xs text-gray-300">
                {getStartupStageLabel(currentStartupInfo.stage)}.
              </p>
            )}
            {dbProgress !== null && dbProgress < 100 &&
              currentStartupInfo.stage !== "processing-content-locally" &&
              !isRecoveryStartupStage(currentStartupInfo.stage) && (
              <p className="text-xs text-gray-400">
                Database sync: {dbProgress}%
              </p>
            )}
            {showSlowStartupMessage && connectionStatus?.status !== "retrying" && (
              <div className="flex flex-col items-center gap-3">
                <p role="status" aria-live="polite" className="max-w-lg text-center text-sm">
                  WorshipSync hasn’t reported progress for a while. If startup seems stuck, you can retry.
                </p>
                <Button
                  onClick={() => window.location.reload()}
                  variant="cta"
                  padding="px-4 py-2"
                >
                  Retry startup
                </Button>
              </div>
            )}
            <DbStartupLoadingDetails
              startupInfo={currentStartupInfo}
              dbProgress={dbProgress}
              connectionStatus={connectionStatus}
            />
          </>
        )}
      </WorshipSyncLoadingContent>
    </div>
  );
};

export default ControllerLoadingOverlay;
