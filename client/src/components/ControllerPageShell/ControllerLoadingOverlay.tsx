import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import {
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
import { GlobalInfoContext } from "../../context/globalInfo";
import { getPlatformCapabilities } from "../../utils/platformCapabilities";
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

const StartupProgress = ({ progress }: { progress: number | null }) => {
  const isDeterminate = Number.isFinite(progress);
  const value = isDeterminate ? Math.max(0, Math.min(100, progress as number)) : undefined;

  return (
    <div className="w-full max-w-xs space-y-1.5" data-testid="startup-progress">
      <div
        role="progressbar"
        aria-label="Church content sync progress"
        aria-valuemin={isDeterminate ? 0 : undefined}
        aria-valuemax={isDeterminate ? 100 : undefined}
        aria-valuenow={value}
        aria-valuetext={isDeterminate ? `${value}% complete` : "Sync progress unavailable"}
        className="h-2 overflow-hidden rounded-full bg-white/20"
      >
        {isDeterminate ? (
          <div
            className="h-full rounded-full bg-orange-400 transition-[width] duration-300"
            style={{ width: `${value}%` }}
          />
        ) : (
          <div className="h-full w-1/3 rounded-full bg-orange-400 motion-safe:animate-pulse" />
        )}
      </div>
      <p className="text-xs text-gray-300">
        {isDeterminate ? `${value}% complete` : "Progress is still being measured"}
      </p>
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
  const globalInfo = useContext(GlobalInfoContext);
  const [retryingRecovery, setRetryingRecovery] = useState(false);
  const [retryingConnection, setRetryingConnection] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const signOutInFlightRef = useRef(false);
  const [retryFeedback, setRetryFeedback] = useState("");
  const [showRecoveryConfirmation, setShowRecoveryConfirmation] = useState(false);
  const [dismissedConnectionBanner, setDismissedConnectionBanner] = useState<string | null>(null);
  const [updateCheckStatus, setUpdateCheckStatus] = useState<"idle" | "checking" | "available" | "unavailable">("idle");
  const [startingUpdate, setStartingUpdate] = useState(false);
  const [connectionActionFeedback, setConnectionActionFeedback] = useState("");
  const desktopUpdates = getPlatformCapabilities().desktopUpdates;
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
  const isTerminalAuthenticationFailure = connectionStatus?.status === "failed" && (
    connectionStatus.failureReason
      ? connectionStatus.failureReason === "authentication"
      : failure?.kind === "authentication"
  );
  const shouldCheckForElectronUpdate = connectionStatus?.status === "failed" && (
    isTerminalAuthenticationFailure || connectionStatus.failureReason === "auth-mode"
  );
  const shouldShowConnectionBanner = Boolean(
    connectionStatus?.status !== "retrying" &&
    connectionStatus?.status !== "connected" &&
    (failure || connectionStatus?.status === "failed"),
  );
  const connectionBannerKey = JSON.stringify([
    connectionStatus?.status,
    connectionStatus?.failureReason,
    connectionStatus?.retryCount,
    failure?.kind,
    connectionStatus?.message ?? failure?.message,
  ]);
  const isWorkstationSession = globalInfo?.sessionKind === "workstation";
  const updateAvailable = shouldCheckForElectronUpdate && updateCheckStatus === "available";
  const canRecoverAuthentication = isTerminalAuthenticationFailure &&
    (isWorkstationSession
      ? Boolean(controllerInfo?.recoverContentReplication)
      : Boolean(globalInfo?.logout));
  const shouldShowStartupRecoveryActions = connectionStatus?.status === "failed" &&
    !isComplete &&
    (failure?.kind === "authentication" || failure?.kind === "server-connection");

  useEffect(() => {
    if (connectionStatus?.status === "connected") {
      setDismissedConnectionBanner(null);
      setConnectionActionFeedback("");
    }
  }, [connectionStatus?.status]);

  useEffect(() => {
    const checkForDesktopUpdate = window.electronAPI?.checkForUpdates;
    if (!shouldCheckForElectronUpdate || !desktopUpdates || !checkForDesktopUpdate) {
      setUpdateCheckStatus("idle");
      return undefined;
    }

    let cancelled = false;
    let updateFailed = false;
    const failUpdate = (message: string) => {
      updateFailed = true;
      if (!cancelled) {
        setUpdateCheckStatus("unavailable");
        setConnectionActionFeedback(message);
      }
    };
    const unsubAvailable = window.electronAPI?.onUpdateAvailable?.(() => {
      if (!cancelled) setUpdateCheckStatus("available");
    });
    const unsubDownloaded = window.electronAPI?.onUpdateDownloaded?.(() => {
      if (!cancelled) setUpdateCheckStatus("available");
    });
    const unsubError = window.electronAPI?.onUpdateError?.(() => {
      failUpdate("The Electron update failed. Sign in again or reconnect to continue.");
    });
    setUpdateCheckStatus("checking");
    setConnectionActionFeedback("");
    void checkForDesktopUpdate()
      .then((result) => {
        if (cancelled || updateFailed) return;
        if (result.error) {
          failUpdate("WorshipSync couldn't check for an Electron update. Sign in again or reconnect to continue.");
        } else {
          setUpdateCheckStatus((current) => current === "available" || result.available
            ? "available"
            : "unavailable");
        }
      })
      .catch(() => {
        failUpdate("WorshipSync couldn't check for an Electron update. Sign in again or reconnect to continue.");
      });
    return () => {
      cancelled = true;
      unsubAvailable?.();
      unsubDownloaded?.();
      unsubError?.();
    };
  }, [desktopUpdates, shouldCheckForElectronUpdate]);

  const retryConnection = async () => {
    if (retryingConnection || signingOut || startingUpdate) return;
    setConnectionActionFeedback("");
    setRetryingConnection(true);
    try {
      if (controllerInfo?.recoverContentReplication) {
        await controllerInfo.recoverContentReplication();
      } else {
        window.location.reload();
      }
    } catch {
      setConnectionActionFeedback("WorshipSync couldn't reconnect. Try again.");
    } finally {
      setRetryingConnection(false);
    }
  };

  const signInAgain = async () => {
    if (!globalInfo?.logout || signOutInFlightRef.current || retryingConnection || startingUpdate) return;
    signOutInFlightRef.current = true;
    setSigningOut(true);
    setConnectionActionFeedback("");
    try {
      await globalInfo.logout();
    } catch {
      setConnectionActionFeedback("WorshipSync couldn't open sign in. Try again.");
    } finally {
      signOutInFlightRef.current = false;
      setSigningOut(false);
    }
  };

  const recoverAuthentication = () => {
    if (isWorkstationSession) {
      void retryConnection();
      return;
    }
    void signInAgain();
  };

  const updateNow = async () => {
    if (!window.electronAPI?.installUpdate || startingUpdate || signingOut || retryingConnection) return;
    setStartingUpdate(true);
    setConnectionActionFeedback("");
    try {
      const result = await window.electronAPI.installUpdate();
      if (!result.ok) {
        setConnectionActionFeedback("WorshipSync couldn't start the update. Sign in again or reconnect to continue.");
      }
    } catch {
      setConnectionActionFeedback("WorshipSync couldn't start the update. Sign in again or reconnect to continue.");
    } finally {
      setStartingUpdate(false);
    }
  };
  const authenticationRecoveryButton = canRecoverAuthentication ? (
    <Button
      onClick={recoverAuthentication}
      disabled={startingUpdate || signingOut || (isWorkstationSession
        ? retryingConnection
        : !globalInfo?.logout)}
      isLoading={signingOut || (isWorkstationSession && retryingConnection)}
      variant="cta"
      padding="px-3 py-1"
    >
      {isWorkstationSession
        ? retryingConnection ? "Reconnecting…" : "Reconnect"
        : signingOut ? "Signing out…" : "Sign in again"}
    </Button>
  ) : null;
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
        className="absolute inset-0 z-[60] flex h-full min-h-0 w-full flex-col items-center justify-center gap-4 overflow-y-auto bg-homepage-canvas/85 px-4 text-center text-white backdrop-blur-[2px]"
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
            className="absolute inset-x-0 top-0 z-[60] flex w-full items-center gap-3 border-b border-yellow-400/40 bg-yellow-950 px-3 py-2 text-left text-white shadow-lg sm:px-4"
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
        className="absolute inset-0 z-[60] flex h-full min-h-0 w-full flex-col items-center justify-center gap-5 overflow-y-auto bg-homepage-canvas/90 px-4 text-center text-white backdrop-blur-[2px]"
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

  if (dbProgress === 100) {
    if (!shouldShowConnectionBanner || dismissedConnectionBanner === connectionBannerKey) return null;
    const message = connectionStatus?.message || failure?.message ||
      "WorshipSync couldn't sync your changes. Check your connection, then try again.";
    return (
      <div
        data-testid="database-connection-banner"
        role={connectionStatus?.status === "failed" ? "alert" : "status"}
        className={`absolute inset-x-0 top-0 z-[60] flex w-full flex-col gap-2 border-b px-3 py-2 text-left text-white sm:flex-row sm:items-center sm:gap-3 sm:px-4 ${connectionStatus?.status === "failed" ? "border-red-400/40 bg-red-950" : "border-yellow-400/40 bg-yellow-950"}`}
      >
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-sm leading-5">{message}</p>
          {updateCheckStatus === "checking" && shouldCheckForElectronUpdate ? (
            <p role="status" className="text-xs leading-4 text-red-100">Checking for an Electron update…</p>
          ) : null}
          {connectionActionFeedback ? (
            <p role="status" className="text-xs leading-4 text-red-100">{connectionActionFeedback}</p>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {updateAvailable ? (
            <Button
              onClick={() => void updateNow()}
              disabled={startingUpdate || signingOut || retryingConnection}
              isLoading={startingUpdate}
              variant="cta"
              padding="px-3 py-1"
            >
              {startingUpdate ? "Starting update…" : "Update now"}
            </Button>
          ) : canRecoverAuthentication ? (
            authenticationRecoveryButton
          ) : connectionStatus?.status === "failed" ? (
            <Button
              onClick={() => void retryConnection()}
              disabled={retryingConnection || startingUpdate || signingOut}
              isLoading={retryingConnection}
              variant="cta"
              padding="px-3 py-1"
            >
              {retryingConnection ? "Retrying…" : "Retry"}
            </Button>
          ) : null}
          {updateAvailable && canRecoverAuthentication ? authenticationRecoveryButton : null}
          <Button
            onClick={() => setDismissedConnectionBanner(connectionBannerKey)}
            variant="tertiary"
            padding="p-1"
            svg={X}
            aria-label="Dismiss sync message"
            disabled={startingUpdate || signingOut || retryingConnection}
            className="shrink-0"
          />
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="controller-loading-overlay"
      className="absolute inset-0 z-[60] flex h-full min-h-0 w-full flex-col items-center justify-center gap-5 overflow-y-auto bg-homepage-canvas/85 px-4 text-white backdrop-blur-[2px]"
      aria-busy={!failure}
    >
      <WorshipSyncLoadingContent>
        {failure ? (
          <>
            <DbStartupFailurePanel
              failure={failure}
              startupInfo={currentStartupInfo}
              dbProgress={dbProgress}
              connectionStatus={connectionStatus}
            />
            {connectionActionFeedback ? (
              <p role="status" className="max-w-lg text-center text-sm text-red-100">
                {connectionActionFeedback}
              </p>
            ) : null}
            {shouldShowStartupRecoveryActions && (
              <div className="flex flex-wrap items-center justify-center gap-2">
                {updateAvailable ? (
                  <Button
                    onClick={() => void updateNow()}
                    disabled={startingUpdate || signingOut || retryingConnection}
                    isLoading={startingUpdate}
                    variant="cta"
                    padding="px-3 py-1"
                  >
                    {startingUpdate ? "Starting update…" : "Update now"}
                  </Button>
                ) : null}
                {authenticationRecoveryButton}
                {!canRecoverAuthentication ? (
                  <Button
                    onClick={() => void retryConnection()}
                    disabled={retryingConnection || startingUpdate || signingOut}
                    isLoading={retryingConnection}
                    variant="cta"
                    padding="px-3 py-1"
                  >
                    {retryingConnection ? "Retrying…" : "Retry"}
                  </Button>
                ) : null}
              </div>
            )}
          </>
        ) : (
          <>
            <p data-testid="startup-stage" className="text-sm leading-5 text-gray-200">
              {getStartupStageLabel(currentStartupInfo.stage)}
            </p>
            {currentStartupInfo.stage !== "synchronizing-database-content" && (
              <p className="text-sm leading-5 text-gray-200">
                Syncing your church’s content…
              </p>
            )}
            <StartupProgress progress={dbProgress} />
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
