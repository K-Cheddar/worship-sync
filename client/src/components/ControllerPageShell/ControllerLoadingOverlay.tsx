import { useContext, useEffect, useMemo, useRef, useState } from "react";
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
import ConfirmDialog from "../Modal/ConfirmDialog";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { getContentDatabaseRecoveryCopy } from "../../utils/contentDatabaseRecoveryUi";
import type {
  ConnectionStatus,
  ContentDatabaseRecoveryProgress,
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

const recoveryStageLabels: Record<ContentDatabaseRecoveryProgress["stage"], string> = {
  checking: "Checking saved content",
  refreshing: "Restoring saved content",
  verifying: "Checking restored content",
};

const RecoveryProgress = ({ progress }: { progress?: ContentDatabaseRecoveryProgress }) => {
  const stage = progress?.stage ?? "checking";
  const isDeterminate = Number.isFinite(progress?.completed) &&
    Number.isFinite(progress?.total) &&
    (progress?.total ?? 0) > 0;
  const completed = isDeterminate ? Math.min(progress?.completed ?? 0, progress?.total ?? 0) : 0;
  const total = isDeterminate ? progress?.total ?? 0 : 0;
  const activity = stage === "checking"
    ? "Checking saved content before restoring sync."
    : stage === "verifying"
      ? "Checking that restored content is ready to sync."
      : progress?.downloadedCount
        ? `Downloaded ${progress.downloadedCount} items so far.`
        : "Restoring saved content from the server.";

  return (
    <div className="w-full max-w-md space-y-2 text-left" data-testid="content-recovery-progress">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="font-semibold">{recoveryStageLabels[stage]}</span>
        {isDeterminate && <span className="shrink-0 text-gray-300">{completed} of {total}</span>}
      </div>
      <div
        role="progressbar"
        aria-label={recoveryStageLabels[stage]}
        aria-valuemin={isDeterminate ? 0 : undefined}
        aria-valuemax={isDeterminate ? total : undefined}
        aria-valuenow={isDeterminate ? completed : undefined}
        aria-valuetext={isDeterminate ? `${completed} of ${total}` : activity}
        className="h-2 overflow-hidden rounded-full bg-white/20"
      >
        {isDeterminate ? (
          <div className="h-full rounded-full bg-orange-400 transition-[width] duration-300" style={{ width: `${Math.round((completed / total) * 100)}%` }} />
        ) : (
          <div className="h-full w-1/3 rounded-full bg-orange-400 motion-safe:animate-pulse" />
        )}
      </div>
      <p className="text-sm leading-5 text-gray-200">{activity}</p>
    </div>
  );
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
  const [showRecoveryConfirmation, setShowRecoveryConfirmation] = useState(false);
  const [showRecoverySuccess, setShowRecoverySuccess] = useState(false);
  const lastRecoverySuccessShownRef = useRef<number | null>(null);
  const recovery = controllerInfo?.contentDatabaseRecovery;
  const recoveryCopy = recovery?.status === "deferred"
    ? getContentDatabaseRecoveryCopy(
        recovery.reason,
        {
          terminalRecoveryFailure: recovery.reason === "recovery-unsupported" &&
            recovery.record?.status === "complete",
          recoveryEnabled: controllerInfo?.isContentDatabaseRecoveryEnabled,
        },
      )
    : undefined;
  const confirmedRecoveryAt = recovery?.status === "complete" &&
    recovery.completedAt &&
    recovery.syncResumed &&
    dbProgress === 100 &&
    connectionStatus?.status === "connected"
      ? recovery.completedAt
      : null;
  useEffect(() => {
    if (!confirmedRecoveryAt) {
      setShowRecoverySuccess(false);
      return;
    }
    if (lastRecoverySuccessShownRef.current === confirmedRecoveryAt) return;
    lastRecoverySuccessShownRef.current = confirmedRecoveryAt;
    setShowRecoverySuccess(true);
    const timeout = window.setTimeout(() => setShowRecoverySuccess(false), 4500);
    return () => window.clearTimeout(timeout);
  }, [confirmedRecoveryAt]);
  const retryRecovery = async (safetyPrerequisiteAcknowledged = false) => {
    if (!controllerInfo?.retryContentDatabaseRecovery || retryingRecovery) return;
    setRetryFeedback("");
    setRetryingRecovery(true);
    let reloadStarting = false;
    try {
      const reloading = await controllerInfo.retryContentDatabaseRecovery(
        safetyPrerequisiteAcknowledged,
      );
      reloadStarting = reloading;
      const retryAfter = recovery?.record?.retryAfter;
      if (!reloading && retryAfter && retryAfter > Date.now()) {
        setRetryFeedback(`Try again after ${new Date(retryAfter).toLocaleTimeString()}.`);
      }
    } catch {
      setRetryFeedback("WorshipSync couldn't restart sync. Please try again.");
    } finally {
      if (!reloadStarting) setRetryingRecovery(false);
    }
  };
  const requestRecoveryRetry = () => {
    if (!recoveryCopy?.confirmation || retryingRecovery) return;
    setRetryFeedback("");
    setShowRecoveryConfirmation(true);
  };
  const confirmRecoveryRetry = () => {
    setShowRecoveryConfirmation(false);
    void retryRecovery(true);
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
        <WorshipSyncLoadingContent title="Restoring sync">
          <p className="max-w-lg text-sm leading-5 text-gray-200">
            WorshipSync is restoring saved content on this device so your changes can sync again.
          </p>
          <RecoveryProgress progress={recovery.progress} />
        </WorshipSyncLoadingContent>
      </div>
    );
  }

  if (recovery?.status === "deferred") {
    const copy = recoveryCopy!;
    const canRetryRecovery = Boolean(copy.actionLabel && controllerInfo?.retryContentDatabaseRecovery);
    if (recovery.savedContentAvailable) {
      return (
        <>
          <div
            data-testid="content-database-recovery-deferred-banner"
            role="alert"
            className="relative z-[60] flex w-full shrink-0 items-center gap-3 border-b border-yellow-400/40 bg-yellow-950 px-3 py-2 text-left text-white shadow-lg sm:px-4"
          >
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-sm font-semibold leading-5">{copy.title}</p>
              <p className="text-xs leading-4 text-yellow-100 sm:text-sm sm:leading-5">{copy.message}</p>
              {retryFeedback && <p role="status" className="mt-1 text-xs leading-4">{retryFeedback}</p>}
            </div>
            {canRetryRecovery && (
              <Button
                onClick={requestRecoveryRetry}
                disabled={retryingRecovery}
                variant="cta"
                padding="px-2 py-1"
                className="shrink-0"
              >
                {retryingRecovery ? "Restarting…" : copy.actionLabel}
              </Button>
            )}
          </div>
          {copy.confirmation && (
            <ConfirmDialog
              open={showRecoveryConfirmation}
              title={copy.confirmation.title}
              descriptionId="content-recovery-confirmation-copy"
              confirmLabel={copy.confirmation.confirmLabel}
              busy={retryingRecovery}
              onCancel={() => setShowRecoveryConfirmation(false)}
              onConfirm={confirmRecoveryRetry}
            >
              <div id="content-recovery-confirmation-copy" className="space-y-3 text-sm leading-5 text-gray-200">
                <p>{copy.confirmation.message}</p>
                <p>{copy.confirmation.safetyMessage}</p>
              </div>
            </ConfirmDialog>
          )}
        </>
      );
    }
    return (
      <div
        data-testid="content-database-recovery-deferred"
        className="fixed inset-0 z-[60] flex h-dvh min-h-0 w-full flex-col items-center justify-center gap-5 bg-homepage-canvas/90 px-4 text-center text-white backdrop-blur-[2px]"
      >
        <WorshipSyncLoadingContent title={copy.title}>
          <div role="alert" className="space-y-2">
            <p className="max-w-lg text-sm leading-5 text-gray-200">{copy.message}</p>
            {retryFeedback && <p role="status" className="max-w-lg text-sm leading-5 text-gray-200">{retryFeedback}</p>}
          </div>
          {canRetryRecovery && (
            <Button
              onClick={() => void retryRecovery()}
              disabled={retryingRecovery}
              variant="cta"
              padding="px-4 py-2"
            >
              {retryingRecovery ? "Restarting…" : copy.actionLabel}
            </Button>
          )}
        </WorshipSyncLoadingContent>
      </div>
    );
  }

  if (showRecoverySuccess && confirmedRecoveryAt) {
    return (
      <div role="status" aria-live="polite" className="relative z-[60] w-full shrink-0 border-b border-green-400/40 bg-green-950 px-4 py-2 text-center text-sm text-white shadow-lg">
        Sync restored. Your changes can sync again.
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
            ? "WorshipSync couldn't sync your changes. Check your connection, then reload to try again."
            : "WorshipSync is reconnecting. Your changes may not sync until the connection returns.")}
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
