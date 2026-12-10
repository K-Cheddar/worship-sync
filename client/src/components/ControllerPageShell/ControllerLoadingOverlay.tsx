import { useContext, useEffect, useMemo, useState } from "react";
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
import { getContentDatabaseRecoveryAction } from "../../utils/contentDatabaseRecoveryUi";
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
  refreshing: "Refreshing saved content",
  verifying: "Verifying everything is ready",
};

const RecoveryProgress = ({ progress }: { progress?: ContentDatabaseRecoveryProgress }) => {
  const stage = progress?.stage ?? "checking";
  const isDeterminate = Number.isFinite(progress?.completed) &&
    Number.isFinite(progress?.total) &&
    (progress?.total ?? 0) > 0;
  const completed = isDeterminate ? Math.min(progress?.completed ?? 0, progress?.total ?? 0) : 0;
  const total = isDeterminate ? progress?.total ?? 0 : 0;
  const activity = stage === "checking"
    ? "Comparing saved versions already on this device."
    : stage === "verifying"
      ? "Checking the refreshed items and attachments."
      : progress?.downloadedCount
        ? `Downloaded ${progress.downloadedCount} items from the server.`
        : "Refreshing saved content on this device.";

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
        aria-valuetext={isDeterminate ? `${completed} of ${total} saved versions` : activity}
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
  const [showRecoverySuccess, setShowRecoverySuccess] = useState(false);
  const recovery = controllerInfo?.contentDatabaseRecovery;
  useEffect(() => {
    if (!recovery?.completedAt || recovery.status !== "complete") return;
    setShowRecoverySuccess(true);
    const timeout = window.setTimeout(() => setShowRecoverySuccess(false), 4500);
    return () => window.clearTimeout(timeout);
  }, [recovery?.completedAt, recovery?.status]);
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
        setRetryFeedback(`Try again after ${new Date(retryAfter).toLocaleTimeString()}.`);
      }
    } catch {
      setRetryFeedback("WorshipSync couldn't start refreshing saved content. Please try again.");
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
          <p className="text-base font-semibold">Getting saved content ready</p>
          <p className="max-w-lg text-sm leading-5 text-gray-200">
            Your saved content stays safely on this device while WorshipSync works. Other church devices can keep working normally.
          </p>
          <RecoveryProgress progress={recovery.progress} />
        </WorshipSyncLoadingContent>
      </div>
    );
  }

  if (recovery?.status === "deferred") {
    const missingSelectedReplacement = recovery.reason === "replacement-missing-after-cutover" ||
      (recovery.reason === "recovery-unsupported" && recovery.record?.status === "complete");
    let message = "WorshipSync couldn't confirm saved content on this device yet. This screen will stay open until it can verify a saved copy. Check your connection, then try again or contact support. Other church devices can keep working normally.";
    if (recovery.savedContentAvailable) {
      message = recovery.message || "WorshipSync couldn't safely refresh saved content. Your saved content on this device remains available. Try again or contact support.";
    } else if (missingSelectedReplacement && recovery.message) {
      message = recovery.message;
    }
    const metrics = recovery.record?.lastInspectedMetrics ?? recovery.record?.originalMetrics;
    const maxNodes = metrics?.maxNodeEntriesPerDocument ?? metrics?.nodeEntries;
    const maxDuplicates = metrics?.maxDuplicateNodeEntriesPerDocument ?? metrics?.duplicateNodeEntries;
    const maxMetadataBytes = metrics?.maxMetadataBytesPerDocument ?? metrics?.metadataBytes;
    const hasPerDocumentMetrics = typeof metrics?.maxNodeEntriesPerDocument === "number";
    const measuredRatio = metrics
      ? (hasPerDocumentMetrics
        ? metrics.maxDuplicateRatioPerDocument
        : metrics.nodeEntries > 0 ? metrics.duplicateNodeEntries / metrics.nodeEntries : 0)
      : null;
    const duplicateRatio = measuredRatio !== null
      ? `${(measuredRatio * 100).toFixed(1)}%`
      : null;
    const healthClassification = recovery.record?.healthClassification ?? (
      (metrics?.complexDocumentCount ?? 0) > 0
        ? "recovery-required"
        : metrics && metrics.duplicateNodeEntries > 0
          ? "abnormal-but-stable"
          : "unknown"
    );
    const healthFinding = healthClassification === "recovery-required"
      ? "Recovery required"
      : healthClassification === "abnormal-but-stable"
        ? "Repeated entries below recovery criteria"
        : healthClassification === "healthy"
          ? "No repeated revision-tree entries found"
          : "Health could not be confirmed";
    const canRetryRecovery = recovery.reason !== "replacement-missing-after-cutover" &&
      !(recovery.reason === "recovery-unsupported" && recovery.record?.status === "complete");
    if (recovery.savedContentAvailable) {
      return (
        <div
          data-testid="content-database-recovery-deferred-banner"
          role="alert"
          className="relative z-[60] grid w-full shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 border-b border-yellow-400/40 bg-yellow-950 px-3 py-2 text-left text-xs leading-4 text-white shadow-lg sm:px-4 sm:text-sm sm:leading-5"
        >
          <div className="min-w-0">
            <p>
              <strong>Saved content needs attention.</strong>{" "}
              {getContentDatabaseRecoveryAction(recovery.reason)}
            </p>
            <p className="mt-0.5 text-[11px] leading-4 text-yellow-100 sm:text-xs">
              Changes here are paused; other church devices can keep working normally.
            </p>
            {retryFeedback && <p role="status" className="mt-0.5">{retryFeedback}</p>}
          </div>
          {canRetryRecovery && controllerInfo?.retryContentDatabaseRecovery && (
            <Button
              onClick={() => void retryRecovery()}
              disabled={retryingRecovery}
              variant="cta"
              padding="px-2 py-1"
            >
              {retryingRecovery ? "Getting ready…" : "Refresh content"}
            </Button>
          )}
          <details className="col-span-2 text-xs text-gray-200">
            <summary className="cursor-pointer text-left underline underline-offset-2">More details</summary>
            <div className="mt-1 space-y-1 rounded border border-yellow-400/30 bg-black/20 p-2">
              <p>{message}</p>
              <p>Health finding: {healthFinding}. Status reason: <code>{recovery.reason ?? "not recorded"}</code></p>
              {metrics && (
                <p>
                  {hasPerDocumentMetrics ? "Most affected item" : "Last check total"}: {(maxNodes ?? 0).toLocaleString()} saved version entries;{" "}
                  {(maxDuplicates ?? 0).toLocaleString()} repeated entries ({duplicateRatio});{" "}
                  {((maxMetadataBytes ?? 0) / (1024 * 1024)).toFixed(2)} MB of revision metadata. Across{" "}
                  {" "}{metrics.documentCount.toLocaleString()} items, {metrics.complexDocumentCount} met recovery criteria.
                </p>
              )}
            </div>
          </details>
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
            <p className="text-base font-semibold">Saved content refresh paused</p>
            <p className="max-w-lg text-sm leading-5 text-gray-200">{message}</p>
            {!recovery.savedContentAvailable && !missingSelectedReplacement && (
              <p className="max-w-lg text-sm leading-5 text-gray-200">
                {getContentDatabaseRecoveryAction(recovery.reason)}
              </p>
            )}
            {retryFeedback && <p role="status" className="max-w-lg text-sm leading-5 text-gray-200">{retryFeedback}</p>}
            <details className="mx-auto max-w-lg text-left text-xs text-gray-300">
              <summary className="cursor-pointer underline underline-offset-2">Show technical details</summary>
              <div className="mt-1 space-y-1 rounded border border-gray-600 bg-black/20 p-2">
                <p>Status reason: <code>{recovery.reason ?? "not recorded"}</code></p>
                {metrics && (
                  <p>
                    {(hasPerDocumentMetrics ? "Most affected item" : "Last check total")}: {(maxNodes ?? 0).toLocaleString()} version entries,{" "}
                    {(maxDuplicates ?? 0).toLocaleString()} repeated ({duplicateRatio}),{" "}
                    {((maxMetadataBytes ?? 0) / (1024 * 1024)).toFixed(2)} MB metadata;{" "}
                    {metrics.complexDocumentCount} items met recovery criteria.
                  </p>
                )}
              </div>
            </details>
          </div>
          {canRetryRecovery && controllerInfo?.retryContentDatabaseRecovery && (
            <Button
              onClick={() => void retryRecovery()}
              disabled={retryingRecovery}
              variant="cta"
              padding="px-4 py-2"
            >
              {retryingRecovery ? "Getting ready…" : "Try again"}
            </Button>
          )}
        </WorshipSyncLoadingContent>
      </div>
    );
  }

  if (showRecoverySuccess && recovery?.status === "complete") {
    return (
      <div role="status" aria-live="polite" className="relative z-[60] w-full shrink-0 border-b border-green-400/40 bg-green-950 px-4 py-2 text-center text-sm text-white shadow-lg">
        Saved content is ready. WorshipSync is starting sync again.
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
            ? "Saved content on this device is available, but changes aren't syncing right now. Check your connection, then try again."
            : "Saved content on this device is available. WorshipSync is reconnecting; recent changes may not be syncing yet.")}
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
