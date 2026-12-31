import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { Smartphone } from "lucide-react";
import Button from "../components/Button/Button";
import Icon from "../components/Icon/Icon";
import Modal from "../components/Modal/Modal";
import { usePwaInstallPrompt } from "./usePwaInstallPrompt";
import type { MenuItemType } from "../types";
import { getBrowserFamily } from "../utils/browserFamily";
import {
  fetchLatestAndroidRelease,
  fetchLatestLinuxInstallerUrl,
  fetchLatestMacInstallerUrl,
  fetchLatestWindowsInstallerUrl,
  getLatestReleaseUrl,
  type AndroidReleaseInfo,
} from "../utils/githubRelease";
import { getAppOs } from "../utils/platform";
import { getPlatformCapabilities } from "../utils/platformCapabilities";
import { getPwaInstallGuidance } from "../utils/pwaInstallGuidance";

type DesktopOs = "windows" | "mac" | "linux";

type DesktopDownloadHelpProps = {
  os: DesktopOs;
  onTryAgain: () => void;
  /** When false, omit the inline heading (e.g. when DialogTitle is used). */
  showHeading?: boolean;
};

const getDesktopDownloadButtonLabel = (os: DesktopOs) => {
  if (os === "windows") return "Download Windows app";
  if (os === "mac") return "Download Mac app";
  return "Download Linux app";
};

const getDesktopDownloadHelpTitle = (os: DesktopOs) => {
  if (os === "windows") return "Download for Windows";
  if (os === "mac") return "Download for Mac";
  return "Download for Linux";
};

const DesktopDownloadHelp = ({
  os,
  onTryAgain,
  showHeading = true,
}: DesktopDownloadHelpProps) => {
  const releaseLink = (
    <a
      href={getLatestReleaseUrl()}
      target="_blank"
      rel="noopener noreferrer"
      className="font-semibold text-gray-100 underline underline-offset-2 hover:text-white"
    >
      release page
    </a>
  );

  let body: ReactNode;
  if (os === "windows") {
    body = (
      <>
        Your download should begin automatically. If it does not, try again or
        open the {releaseLink} and choose the Windows installer from Assets.
      </>
    );
  } else if (os === "mac") {
    body = (
      <>
        Your download should begin automatically. If it does not, try again or
        open the {releaseLink} and choose the Mac disk image (.dmg) from Assets.
        If macOS warns that the app cannot be checked for malicious software,
        Control-click WorshipSync in Finder, choose Open, then confirm.
      </>
    );
  } else {
    body = (
      <>
        Your download should begin automatically. If it does not, try again or
        open the {releaseLink} and choose the Linux AppImage or .deb from
        Assets. AppImage runs without installing a package; use the .deb if you
        prefer a system package.
      </>
    );
  }

  return (
    <>
      {showHeading ? (
        <p className="text-sm font-semibold text-white">
          {getDesktopDownloadHelpTitle(os)}
        </p>
      ) : null}
      <p className={showHeading ? "mt-2 text-sm" : "text-sm"}>{body}</p>

      <div className="mt-3 flex flex-col gap-2">
        <Button
          component="button"
          variant="tertiary"
          className="w-full"
          onClick={onTryAgain}
        >
          Download again
        </Button>
      </div>
    </>
  );
};

const AndroidDownloadHelp = ({ onTryAgain }: { onTryAgain: () => void }) => (
  <>
    <p className="text-sm text-gray-200">
      Download the APK, then open it to install WorshipSync. Android may ask you
      to allow your browser to install apps from this source.
    </p>
    <Button
      component="button"
      variant="tertiary"
      className="mt-3 w-full"
      onClick={onTryAgain}
    >
      Download again
    </Button>
  </>
);

export type AppInstallChrome = {
  installMenuItems: MenuItemType[];
  installHelpDialogs: ReactNode;
};

/**
 * Shared Install menu + help dialogs used on Home and App Entry (and any
 * other surface that should offer desktop download / PWA install).
 */
export const useAppInstallChrome = (): AppInstallChrome => {
  const capabilities = getPlatformCapabilities();
  const { canShowInstall, installPwa, isStandalone } = usePwaInstallPrompt(
    capabilities.pwaInstallationPrompt,
  );
  const desktopOs = useMemo((): DesktopOs | null => {
    if (!capabilities.desktopInstallerDownloads) return null;
    // `getAppOs` resolves ios/android first, so an iPad — which reports a
    // desktop "Macintosh" user agent — no longer falls through to "mac" and
    // gets offered a Mac installer it cannot run.
    const os = getAppOs();
    if (os === "windows" || os === "mac" || os === "linux") return os;
    return null;
  }, [capabilities.desktopInstallerDownloads]);

  const [installerHref, setInstallerHref] = useState(() =>
    capabilities.desktopInstallerDownloads ? getLatestReleaseUrl() : "",
  );
  const [desktopInstallHelpDialogOpen, setDesktopInstallHelpDialogOpen] =
    useState(false);
  const [mobileInstallHelpDialogOpen, setMobileInstallHelpDialogOpen] =
    useState(false);
  const isMobileWeb = capabilities.surface === "mobile-browser";
  const isAndroidMobileWeb = isMobileWeb && getAppOs() === "android";
  const [androidRelease, setAndroidRelease] = useState<AndroidReleaseInfo | null>(null);
  const [androidInstallHelpDialogOpen, setAndroidInstallHelpDialogOpen] = useState(false);
  const mobileInstallGuidance = useMemo(
    () =>
      getPwaInstallGuidance({
        os: getAppOs(),
        browser: getBrowserFamily(),
      }),
    [],
  );

  useEffect(() => {
    if (!capabilities.desktopInstallerDownloads || !desktopOs) return;
    let cancelled = false;
    let fetcher: () => Promise<string | null>;
    if (desktopOs === "windows") {
      fetcher = fetchLatestWindowsInstallerUrl;
    } else if (desktopOs === "mac") {
      fetcher = fetchLatestMacInstallerUrl;
    } else {
      fetcher = fetchLatestLinuxInstallerUrl;
    }
    void fetcher().then((directUrl) => {
      if (!cancelled && directUrl) {
        setInstallerHref(directUrl);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [capabilities.desktopInstallerDownloads, desktopOs]);

  useEffect(() => {
    if (!isAndroidMobileWeb) return;
    let cancelled = false;
    void fetchLatestAndroidRelease().then((result) => {
      if (!cancelled) {
        setAndroidRelease(result.status === "available" ? result.release : null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isAndroidMobileWeb]);

  const openInstallerDownload = useCallback(() => {
    window.open(installerHref, "_blank", "noopener,noreferrer");
  }, [installerHref]);

  const handleDownloadInstallerClick = () => {
    openInstallerDownload();
  };

  /** One desktop web entry point avoids a toolbar flash when `beforeinstallprompt` arrives after first paint. */
  const showDesktopAppMenu = capabilities.browserInstallation &&
    capabilities.desktopInstallerDownloads && desktopOs !== null && !isStandalone;
  const showMobileInstallButton = capabilities.browserInstallation &&
    isMobileWeb && !desktopOs && !isStandalone;

  const installMenuItems = useMemo((): MenuItemType[] => {
    const items: MenuItemType[] = [];
    if (showDesktopAppMenu && desktopOs) {
      items.push({
        element: (
          <div className="flex items-center gap-2 max-md:min-h-12">
            <Icon svg={Smartphone} color="#d1d5dc" />
            Install
          </div>
        ),
        subItems: [
          ...(canShowInstall
            ? [
              {
                text: "Install app",
                onClick: () => {
                  void installPwa();
                },
              },
            ]
            : []),
          {
            text: getDesktopDownloadButtonLabel(desktopOs),
            onClick: () => {
              openInstallerDownload();
              setDesktopInstallHelpDialogOpen(true);
            },
          },
        ],
      });
    } else if (showMobileInstallButton) {
      const installWebApp = () => {
        if (canShowInstall) void installPwa();
        else setMobileInstallHelpDialogOpen(true);
      };
      items.push(androidRelease ? {
        element: (
          <div className="flex items-center gap-2 max-md:min-h-12">
            <Icon svg={Smartphone} color="#d1d5dc" />
            Install
          </div>
        ),
        subItems: [
          { text: "Install web app", onClick: installWebApp },
          {
            text: "Download Android app",
            onClick: () => {
              window.open(androidRelease.apkUrl, "_blank", "noopener,noreferrer");
              setAndroidInstallHelpDialogOpen(true);
            },
          },
        ],
      } : {
        element: (
          <div className="flex items-center gap-2 max-md:min-h-12">
            <Icon svg={Smartphone} color="#d1d5dc" />
            Install
          </div>
        ),
        onClick: installWebApp,
      });
    }
    return items;
  }, [
    canShowInstall,
    androidRelease,
    desktopOs,
    installPwa,
    openInstallerDownload,
    showDesktopAppMenu,
    showMobileInstallButton,
  ]);

  const installHelpDialogs = capabilities.browserInstallation ? (
    <>
      {desktopOs ? (
        <Modal
          isOpen={desktopInstallHelpDialogOpen}
          onClose={() => setDesktopInstallHelpDialogOpen(false)}
          title={getDesktopDownloadHelpTitle(desktopOs)}
          ariaLabel={getDesktopDownloadHelpTitle(desktopOs)}
          description="Download the app or open the release page for help."
          size="sm"
        >
            <DesktopDownloadHelp
              os={desktopOs}
              onTryAgain={handleDownloadInstallerClick}
              showHeading={false}
            />
        </Modal>
      ) : null}

      {isAndroidMobileWeb && androidRelease ? (
        <Modal
          isOpen={androidInstallHelpDialogOpen}
          onClose={() => setAndroidInstallHelpDialogOpen(false)}
          title="Download Android app"
          description="Install the WorshipSync Android app from the downloaded APK."
          size="sm"
        >
          <AndroidDownloadHelp
            onTryAgain={() => window.open(androidRelease.apkUrl, "_blank", "noopener,noreferrer")}
          />
        </Modal>
      ) : null}

      <Modal
        isOpen={mobileInstallHelpDialogOpen}
        onClose={() => setMobileInstallHelpDialogOpen(false)}
        title={mobileInstallGuidance.title}
        description="Follow these steps to install WorshipSync."
        size="sm"
      >
          <p className="text-sm text-gray-200">
            {mobileInstallGuidance.segments.map((segment, index) =>
              segment.type === "emphasis" ? (
                <span key={index} className="font-semibold text-white">
                  {segment.value}
                </span>
              ) : (
                <span key={index}>{segment.value}</span>
              ),
            )}
          </p>
      </Modal>
    </>
  ) : null;

  return { installMenuItems, installHelpDialogs };
};
