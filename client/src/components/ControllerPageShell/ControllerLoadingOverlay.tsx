import { useContext, useMemo, useState } from "react";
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
} from "./DbStartupStatusUi";
import Button from "../Button/Button";
import { ControllerInfoContext } from "../../context/controllerInfo";
import type {
  ConnectionStatus,
  ControllerStartupInfo,
  StartupActivitySubscription,
  StartupFailure,
} from "../../context/controllerInfo";

type ControllerLoadingOverlayProps = {
  dbProgress?: number | null;
  connectionStatus?: ConnectionStatus;
  startupInfo?: ControllerStartupInfo;
  subscribeToStartupActivity?: StartupActivitySubscription;
  user?: string;
  churchName?: string;
};

const ControllerLoadingOverlay = ({
  dbProgress = null,
  connectionStatus,
  startupInfo,
  subscribeToStartupActivity,
}: ControllerLoadingOverlayProps) => {
  const controllerInfo = useContext(ControllerInfoContext);
  const [retryingRecovery, setRetryingRecovery] = useState(false);
  const [retryFeedback, setRetryFeedback] = useState("");
  const recovery = controllerInfo?.contentDatabaseRecovery;
  const retryRecovery = async () => {
    if (!controllerInfo?.retryContentDatabaseRecovery || retryingRecovery) return;
    setRetryFeedback("");
    setRetryingRecovery(true);
    let reloadStarting = false;
    try {
      const reloading = await controllerInfo.retryContentDatabaseRecovery();
      reloadStarting = reloading;
      const retryAfter = recovery?.record?.retryAfter;
      if (!reloading && retryAfter && retryAfter > Date.now()) {
        setRetryFeedback(`Recovery is temporarily paused. Try again after ${new Date(retryAfter).toLocaleTimeString()}.`);
      }
    } catch {
      setRetryFeedback("WorshipSync couldn't start the recovery retry. Please try again.");
    } finally {
      if (!reloadStarting) setRetryingRecovery(false);
    }
  };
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

  if (recovery?.status === "optimizing") {
    return (
      <div
        data-testid="content-database-recovery-overlay"
        role="status"
        aria-live="polite"
        aria-busy="true"
        className="fixed inset-0 z-[60] flex h-dvh min-h-0 w-full flex-col items-center justify-center gap-4 bg-homepage-canvas/85 px-4 text-center text-white backdrop-blur-[2px]"
      >
        <WorshipSyncLoadingContent>
          <p className="text-base font-semibold">Optimizing offline content</p>
          <p className="max-w-lg text-sm leading-5 text-gray-200">
            WorshipSync is refreshing your local content database to improve performance.
          </p>
        </WorshipSyncLoadingContent>
      </div>
    );
  }

  if (recovery?.status === "deferred") {
    const message = recovery.message ||
      "WorshipSync couldn't safely refresh the local content database. Your original local content is still in place.";
    const canRetryRecovery = recovery.reason !== "replacement-missing-after-cutover" &&
      !(recovery.reason === "recovery-unsupported" && recovery.record?.status === "complete");
    if (dbProgress === 100) {
      return (
        <div
          role="alert"
          className="fixed top-0 inset-x-0 z-[60] flex flex-wrap items-center justify-center gap-3 border-b border-yellow-400/40 bg-yellow-950 px-4 py-2 text-center text-sm text-white shadow-lg"
        >
          <span>{message}</span>
          {retryFeedback && <span role="status">{retryFeedback}</span>}
          {canRetryRecovery && controllerInfo?.retryContentDatabaseRecovery && (
            <Button
              onClick={() => void retryRecovery()}
              disabled={retryingRecovery}
              variant="cta"
              padding="px-3 py-1"
            >
              {retryingRecovery ? "Preparing retry…" : "Retry recovery"}
            </Button>
          )}
        </div>
      );
    }
    return (
      <div
        data-testid="content-database-recovery-deferred"
        className="fixed inset-0 z-[60] flex h-dvh min-h-0 w-full flex-col items-center justify-center gap-5 bg-homepage-canvas/90 px-4 text-center text-white backdrop-blur-[2px]"
      >
        <WorshipSyncLoadingContent>
          <div role="alert" className="space-y-2">
            <p className="text-base font-semibold">Recovery paused</p>
            <p className="max-w-lg text-sm leading-5 text-gray-200">{message}</p>
            {retryFeedback && <p role="status" className="max-w-lg text-sm leading-5 text-gray-200">{retryFeedback}</p>}
          </div>
          {canRetryRecovery && controllerInfo?.retryContentDatabaseRecovery && (
            <Button
              onClick={() => void retryRecovery()}
              disabled={retryingRecovery}
              variant="cta"
              padding="px-4 py-2"
            >
              {retryingRecovery ? "Preparing retry…" : "Retry recovery"}
            </Button>
          )}
        </WorshipSyncLoadingContent>
      </div>
    );
  }

  if (dbProgress === 100) {
    if (!failure && connectionStatus?.status !== "retrying" && connectionStatus?.status !== "failed") return null;
    return (
      <div
        role={connectionStatus?.status === "failed" ? "alert" : "status"}
        className={`fixed top-0 inset-x-0 z-[60] border-b px-4 py-2 text-center text-sm text-white shadow-lg ${connectionStatus?.status === "failed" ? "border-red-400/40 bg-red-950" : "border-yellow-400/40 bg-yellow-950"}`}
      >
        {connectionStatus?.message ||
          (connectionStatus?.status === "failed"
            ? "Sync stopped. Check your connection and reload to try again."
            : "Sync is reconnecting. New changes may be delayed.")}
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
            {dbProgress !== null && dbProgress < 100 && (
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
