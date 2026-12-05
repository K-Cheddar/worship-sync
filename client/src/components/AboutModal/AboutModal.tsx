import { useState, useEffect, useCallback } from "react";
import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import Modal from "../Modal/Modal";
import Button from "../Button/Button";
import { getAppVersion, getDevelopmentApiSummary } from "../../utils/environment";
import {
  getBuildTimeVersion,
  getServerVersion,
  isNewerVersion,
} from "../../utils/versionUtils";
import * as serviceWorkerRegistration from "../../serviceWorkerRegistration";
import { Download, RefreshCw, RotateCw } from "lucide-react";
import { humanizeUpdateError } from "./updateMessages";
import { getPlatformCapabilities } from "../../utils/platformCapabilities";
import {
  fetchLatestAndroidRelease,
  isAndroidUpdateAvailable,
  type AndroidReleaseInfo,
} from "../../utils/githubRelease";
import { openAndroidReleaseDownload } from "../../utils/androidExternalBrowser";

type UpdateStatus =
  | "idle"
  | "checking"
  | "upToDate"
  | "downloading"
  | "updateDownloaded"
  | "error";

type DesktopUpdateCaps = {
  autoUpdate: boolean;
  manualReleaseDownload: boolean;
};

type AndroidReleaseStatus =
  | "idle"
  | "checking"
  | "available"
  | "current"
  | "notPublished"
  | "unavailable";

interface AboutModalProps {
  isOpen: boolean;
  onClose: () => void;
  updateReadyVersion?: string;
}

const AboutModal = ({
  isOpen,
  onClose,
  updateReadyVersion = "",
}: AboutModalProps) => {
  const capabilities = getPlatformCapabilities();
  const developmentApiSummary = capabilities.nativeAppInfo
    ? getDevelopmentApiSummary()
    : null;
  const [version, setVersion] = useState<string>("");
  const [nativeBuildNumber, setNativeBuildNumber] = useState("");
  const [backendVersion, setBackendVersion] = useState<string | null>(null);
  const [latestVersion, setLatestVersion] = useState<string | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>("idle");
  const [updateError, setUpdateError] = useState<string>("");
  const [updateVersion, setUpdateVersion] = useState<string>("");
  const [downloadPercent, setDownloadPercent] = useState<number>(0);
  const [updateMessage, setUpdateMessage] = useState<string>("");
  const [isGettingLatestVersion, setIsGettingLatestVersion] =
    useState<boolean>(false);
  const [reloadMessage, setReloadMessage] = useState<string>("");
  const [updateCaps, setUpdateCaps] = useState<DesktopUpdateCaps | null>(null);
  const [isRestartingInstall, setIsRestartingInstall] = useState(false);
  const [isOpeningReleaseDownload, setIsOpeningReleaseDownload] =
    useState(false);
  const [androidReleaseStatus, setAndroidReleaseStatus] =
    useState<AndroidReleaseStatus>("idle");
  const [latestAndroidRelease, setLatestAndroidRelease] =
    useState<AndroidReleaseInfo | null>(null);
  const [isOpeningAndroidDownload, setIsOpeningAndroidDownload] =
    useState(false);
  const [androidDownloadError, setAndroidDownloadError] = useState("");

  useEffect(() => {
    if (!isOpen) {
      setUpdateStatus("idle");
      setUpdateError("");
      setUpdateMessage("");
      setLatestVersion(null);
      setNativeBuildNumber("");
      setBackendVersion(null);
      setReloadMessage("");
      setIsGettingLatestVersion(false);
      setUpdateCaps(null);
      setIsRestartingInstall(false);
      setIsOpeningReleaseDownload(false);
      setAndroidReleaseStatus("idle");
      setLatestAndroidRelease(null);
      setIsOpeningAndroidDownload(false);
      setAndroidDownloadError("");
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;
    let cancelled = false;

    const fetchVersion = async () => {
      if (capabilities.nativeAppInfo) {
        try {
          const info = await App.getInfo();
          if (!cancelled) {
            setVersion(info.version || "");
            setNativeBuildNumber(info.build || "");
          }
          if (Capacitor.getPlatform() === "android") {
            const installedVersionCode = Number(info.build);
            if (
              !Number.isSafeInteger(installedVersionCode) ||
              installedVersionCode < 1
            ) {
              if (!cancelled) setAndroidReleaseStatus("unavailable");
            } else {
              if (!cancelled) setAndroidReleaseStatus("checking");
              const result = await fetchLatestAndroidRelease();
              if (!cancelled) {
                if (result.status === "unavailable") {
                  setAndroidReleaseStatus("unavailable");
                } else if (result.status === "none") {
                  setAndroidReleaseStatus("notPublished");
                } else {
                  setLatestAndroidRelease(result.release);
                  setAndroidReleaseStatus(
                    isAndroidUpdateAvailable(
                      installedVersionCode,
                      result.release,
                    )
                      ? "available"
                      : "current",
                  );
                }
              }
            }
          }
        } catch {
          if (!cancelled) {
            setVersion("");
            setNativeBuildNumber("");
            if (Capacitor.getPlatform() === "android") {
              setAndroidReleaseStatus("unavailable");
            }
          }
        }
        const serverVersion = await getServerVersion();
        if (!cancelled) setBackendVersion(serverVersion);
        return;
      }

      if (capabilities.desktopUpdates) {
        const electronVersion = await getAppVersion();
        if (!cancelled) setVersion(electronVersion || "");
        return;
      }

      const buildVersion = getBuildTimeVersion();
      setVersion(buildVersion);
      const serverVersion = await getServerVersion();
      if (cancelled || !serverVersion) return;
      setLatestVersion(serverVersion);
      if (serverVersion === buildVersion) setVersion(serverVersion);
    };

    void fetchVersion();
    return () => {
      cancelled = true;
    };
  }, [capabilities.desktopUpdates, capabilities.nativeAppInfo, isOpen]);

  const handleOpenAndroidReleaseDownload = useCallback(async () => {
    if (
      !capabilities.nativeAppInfo ||
      Capacitor.getPlatform() !== "android" ||
      androidReleaseStatus !== "available" ||
      !latestAndroidRelease
    ) return;
    setIsOpeningAndroidDownload(true);
    setAndroidDownloadError("");
    try {
      await openAndroidReleaseDownload(latestAndroidRelease.apkUrl);
    } catch {
      setAndroidDownloadError("Could not open the Android download. Try again.");
    } finally {
      setIsOpeningAndroidDownload(false);
    }
  }, [androidReleaseStatus, capabilities.nativeAppInfo, latestAndroidRelease]);

  useEffect(() => {
    if (!isOpen || !updateReadyVersion || capabilities.nativeAppInfo) {
      return;
    }

    setUpdateVersion(updateReadyVersion);
    setUpdateStatus("updateDownloaded");
    setDownloadPercent(100);
  }, [capabilities.nativeAppInfo, isOpen, updateReadyVersion]);

  useEffect(() => {
    if (
      !isOpen ||
      !capabilities.desktopUpdates ||
      !window.electronAPI?.getDesktopUpdateCapabilities
    ) {
      return;
    }
    let cancelled = false;
    void window.electronAPI
      .getDesktopUpdateCapabilities()
      .then((c) => {
        if (!cancelled) {
          setUpdateCaps(c);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setUpdateCaps({ autoUpdate: true, manualReleaseDownload: false });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [capabilities.desktopUpdates, isOpen]);

  const handleCheckForUpdates = useCallback(async () => {
    if (!capabilities.desktopUpdates || !window.electronAPI?.checkForUpdates) return;
    setUpdateStatus("checking");
    setUpdateError("");
    try {
      const result = await window.electronAPI.checkForUpdates();
      if (result.error) {
        setUpdateStatus("error");
        setUpdateError(humanizeUpdateError(result.error));
      } else if (result.message) {
        setUpdateStatus("upToDate");
        setUpdateMessage(result.message);
      } else if (result.available && result.updateInfo?.version) {
        const newVer = result.updateInfo.version;
        const current = version || (await getAppVersion()) || "";
        if (isNewerVersion(newVer, current)) {
          setUpdateVersion(newVer);
          // autoDownload is on in main: progress events may arrive before this IPC
          // returns. Never downgrade downloading / downloaded back to "available".
          setUpdateStatus((prev) => {
            if (prev === "updateDownloaded") return prev;
            if (prev === "downloading") return prev;
            return "downloading";
          });
          setDownloadPercent((p) => (p > 0 ? p : 0));
        } else {
          setUpdateStatus("upToDate");
        }
      } else {
        setUpdateStatus("upToDate");
      }
    } catch {
      setUpdateStatus("error");
      setUpdateError(
        humanizeUpdateError(
          "Could not check for updates. Check your connection and try again.",
        ),
      );
    }
  }, [capabilities.desktopUpdates, version]);

  const handleRestartToInstall = useCallback(async () => {
    if (!capabilities.desktopUpdates || !window.electronAPI?.installUpdate) return;
    setIsRestartingInstall(true);
    setUpdateError("");
    try {
      const result = await window.electronAPI.installUpdate();
      if (!result.ok) {
        setUpdateStatus("error");
        const raw = result.error || "Could not restart to install.";
        setUpdateError(humanizeUpdateError(raw));
      }
    } catch {
      setUpdateStatus("error");
      setUpdateError(
        humanizeUpdateError("Could not restart to install. Try again."),
      );
    } finally {
      setIsRestartingInstall(false);
    }
  }, [capabilities.desktopUpdates]);

  const handleOpenDesktopReleaseDownload = useCallback(async () => {
    if (!capabilities.desktopUpdates || !window.electronAPI?.openDesktopReleaseDownload) {
      return;
    }
    setIsOpeningReleaseDownload(true);
    setUpdateError("");
    try {
      const res = await window.electronAPI.openDesktopReleaseDownload();
      if (!res.ok) {
        setUpdateError(
          humanizeUpdateError(
            res.error || "Could not open the download page.",
          ),
        );
      }
    } catch {
      setUpdateError(
        humanizeUpdateError("Could not open the download page."),
      );
    } finally {
      setIsOpeningReleaseDownload(false);
    }
  }, [capabilities.desktopUpdates]);

  const handleGetLatestVersion = useCallback(async () => {
    if (!capabilities.webUpdates) return;
    setIsGettingLatestVersion(true);
    setReloadMessage("");
    try {
      if (navigator.serviceWorker?.controller) {
        const result = await serviceWorkerRegistration.checkForUpdate();
        if (result === "upToDate") {
          setReloadMessage("You're on the latest version.");
        } else if (result === "restartRequired") {
          setReloadMessage("Refreshing to apply the latest version…");
          window.setTimeout(() => {
            serviceWorkerRegistration.reloadPage();
          }, 150);
        } else if (result === "unavailable") {
          setReloadMessage("Could not check for update.");
        }
      } else {
        window.location.reload();
      }
    } catch {
      setReloadMessage("Could not check for update.");
    } finally {
      setIsGettingLatestVersion(false);
    }
  }, [capabilities.webUpdates]);

  useEffect(() => {
    if (
      !isOpen ||
      !capabilities.desktopUpdates ||
      !window.electronAPI ||
      !updateCaps?.autoUpdate
    ) {
      return;
    }
    const unsubAvailable = window.electronAPI.onUpdateAvailable?.((info) => {
      getAppVersion().then((current) => {
        if (current && isNewerVersion(info.version, current)) {
          setUpdateVersion(info.version);
          setUpdateStatus((prev) => {
            if (prev === "updateDownloaded") return prev;
            return "downloading";
          });
          setDownloadPercent((p) => (p > 0 ? p : 0));
        }
      });
    });
    const unsubNotAvailable = window.electronAPI.onUpdateNotAvailable?.(() => {
      setUpdateStatus((prev) => {
        if (prev === "downloading" || prev === "updateDownloaded") return prev;
        if (prev === "error") return prev;
        return "upToDate";
      });
    });
    const unsubDownloaded = window.electronAPI.onUpdateDownloaded?.((info) => {
      setUpdateVersion(info.version);
      setUpdateStatus("updateDownloaded");
      setDownloadPercent(100);
    });
    const unsubProgress = window.electronAPI.onUpdateDownloadProgress?.((progress) => {
      setUpdateStatus("downloading");
      setDownloadPercent(progress.percent);
    });
    const unsubError = window.electronAPI.onUpdateError?.((error) => {
      setUpdateStatus("error");
      setUpdateError(humanizeUpdateError(error.message));
    });
    return () => {
      unsubAvailable?.();
      unsubNotAvailable?.();
      unsubDownloaded?.();
      unsubProgress?.();
      unsubError?.();
    };
  }, [capabilities.desktopUpdates, isOpen, updateCaps?.autoUpdate]);

  const showDesktopUpdateSection =
    capabilities.desktopUpdates &&
    updateCaps != null &&
    (updateCaps.autoUpdate || updateCaps.manualReleaseDownload);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="About WorshipSync" size="sm">
      <div className="text-center py-4">
        <h3 className="text-2xl font-bold text-white mb-2">WorshipSync</h3>
        <p className="text-gray-300 mb-2">
          Version {version || "information unavailable"}
        </p>
        {capabilities.nativeAppInfo && nativeBuildNumber ? (
          <p className="text-gray-400 mb-2 text-sm">Build {nativeBuildNumber}</p>
        ) : null}
        {developmentApiSummary ? (
          <p className="text-gray-400 mb-2 text-sm">{developmentApiSummary}</p>
        ) : null}
        {capabilities.nativeAppInfo && backendVersion ? (
          <p className="text-gray-400 mb-4 text-sm">Backend version {backendVersion}</p>
        ) : null}
        {capabilities.nativeAppInfo && Capacitor.getPlatform() === "android" ? (
          <section className="border-t border-gray-700 pt-4 mt-4 w-full space-y-3" aria-live="polite">
            <h4 className="text-sm font-semibold text-white">Android app</h4>
            {androidReleaseStatus === "checking" ? (
              <p className="text-sm text-gray-400">Checking for an Android update…</p>
            ) : null}
            {androidReleaseStatus === "available" && latestAndroidRelease ? (
              <>
                <p className="text-sm text-gray-300">
                  Android version {latestAndroidRelease.versionName} is available. Opening the download will not install it; open the downloaded APK to apply the update.
                </p>
                {androidDownloadError ? <p className="text-sm text-red-400">{androidDownloadError}</p> : null}
                <Button
                  variant="cta"
                  onClick={() => void handleOpenAndroidReleaseDownload()}
                  svg={Download}
                  className="w-full justify-center gap-2"
                  isLoading={isOpeningAndroidDownload}
                  disabled={isOpeningAndroidDownload}
                >
                  Download update
                </Button>
              </>
            ) : null}
            {androidReleaseStatus === "current" && latestAndroidRelease ? (
              <p className="text-sm text-gray-400">
                Latest official Android version: {latestAndroidRelease.versionName}. No newer APK is available for this installation.
              </p>
            ) : null}
            {androidReleaseStatus === "notPublished" ? (
              <p className="text-sm text-gray-400">No Android APK is available in an official release yet.</p>
            ) : null}
            {androidReleaseStatus === "unavailable" ? (
              <p className="text-sm text-gray-400">Could not check Android releases. Check your connection and open About again to retry.</p>
            ) : null}
          </section>
        ) : null}
        {capabilities.webUpdates &&
          latestVersion &&
          latestVersion !== version &&
          isNewerVersion(latestVersion, version) && (
            <p className="text-gray-400 text-sm mb-4">
              Latest version: {latestVersion}
            </p>
          )}
        <p className="text-gray-400 text-sm mb-4">
          From planning to presentation - worship in sync
        </p>
        {capabilities.webUpdates &&
          latestVersion &&
          isNewerVersion(latestVersion, version) && (
            <div className="border-t border-gray-700 pt-4 mt-4 w-full flex flex-col gap-2 items-center">
              {reloadMessage && (
                <p className="text-sm text-gray-400">{reloadMessage}</p>
              )}
              <Button
                onClick={handleGetLatestVersion}
                svg={RefreshCw}
                isLoading={isGettingLatestVersion}
                disabled={isGettingLatestVersion}
              >
                {isGettingLatestVersion
                  ? "Checking for update…"
                  : "Get latest version"}
              </Button>
            </div>
          )}
        {showDesktopUpdateSection && (
          <div className="border-t border-gray-700 pt-4 mt-4 space-y-3 w-full flex flex-col gap-2 items-center">
            {updateCaps?.manualReleaseDownload && (
              <div className="w-full flex flex-col gap-2 items-center">
                <p className="text-sm text-gray-400 max-w-sm">
                  macOS builds install from the disk image on GitHub. Your
                  browser will download the latest release.
                </p>
                {updateError && !updateCaps?.autoUpdate ? (
                  <p className="text-sm text-red-400">{updateError}</p>
                ) : null}
                <Button
                  variant="cta"
                  onClick={() => void handleOpenDesktopReleaseDownload()}
                  svg={Download}
                  className="w-full justify-center gap-2"
                  isLoading={isOpeningReleaseDownload}
                  disabled={isOpeningReleaseDownload}
                >
                  Download latest version
                </Button>
              </div>
            )}
            {updateCaps?.autoUpdate && (
              <>
                <div className="min-h-5 w-full" aria-live="polite">
                  {updateStatus === "error" && (
                    <p className="text-sm text-red-400">{updateError}</p>
                  )}
                  {updateStatus === "upToDate" && (
                    <p className="text-sm text-gray-400">
                      {updateMessage || "You're up to date."}
                    </p>
                  )}
                  {updateStatus === "downloading" && (
                    <p className="text-sm text-gray-300">
                      {downloadPercent > 0
                        ? `Downloading update ${updateVersion}… ${Math.round(downloadPercent)}%`
                        : `Downloading update ${updateVersion}…`}
                    </p>
                  )}
                </div>
                {updateStatus === "updateDownloaded" && (
                  <>
                    <p className="text-sm text-gray-300">
                      Update {updateVersion} ready to install.
                    </p>
                    <Button
                      variant="cta"
                      onClick={() => void handleRestartToInstall()}
                      svg={RotateCw}
                      className="w-full justify-center gap-2"
                      isLoading={isRestartingInstall}
                      disabled={isRestartingInstall}
                    >
                      Restart to install
                    </Button>
                  </>
                )}
                {updateStatus !== "updateDownloaded" && (
                  <Button
                    onClick={handleCheckForUpdates}
                    svg={RefreshCw}
                    className="w-full justify-center gap-2"
                    isLoading={updateStatus === "checking"}
                    disabled={
                      updateStatus === "checking" ||
                      updateStatus === "downloading"
                    }
                    aria-label={
                      updateStatus === "downloading"
                        ? "Update download in progress"
                        : undefined
                    }
                  >
                    {updateStatus === "checking"
                      ? "Checking…"
                      : "Check for updates"}
                  </Button>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
};

export default AboutModal;
