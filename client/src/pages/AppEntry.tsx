import { useContext, useMemo, useState } from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import {
  ArrowLeft,
  Building2,
  KeyRound,
  Layers,
  MessagesSquare,
  Music2,
  ScrollText,
  Presentation,
  type LucideIcon,
} from "lucide-react";
import WorshipSyncWordmark from "../assets/WorshipSyncWordmark.png";
import AuthScreenMain from "../components/AuthScreenMain";
import Button from "../components/Button/Button";
import Icon from "../components/Icon/Icon";
import { GlobalInfoContext } from "../context/globalInfo";
import { useAppInstallChrome } from "../hooks/useAppInstallChrome";
import { getAuthRedirectToFromState } from "../utils/authRedirectPath";
import { getStoredServerSessionHint } from "../utils/authStorage";
import { isCreateChurchUiEnabled } from "../utils/devFeatures";
import { getAllowedRouteOrDefault } from "../utils/sessionRouteAccess";
import { getPlatformCapabilities } from "../utils/platformCapabilities";

type EntryStep = "landing" | "link";

type ProductHighlight = {
  title: string;
  description: string;
  icon: LucideIcon;
};

const productHighlights: ProductHighlight[] = [
  {
    title: "Live presentation",
    description:
      "Run slides and media from one controller and send them to projectors, monitors, and streams.",
    icon: Presentation,
  },
  {
    title: "Song library",
    description: "Browse songs, then create and edit according to your access.",
    icon: Music2,
  },
  {
    title: "Overlays and timers",
    description: "Send lower thirds, service timers, and credits while you present.",
    icon: Layers,
  },
  {
    title: "Service plans and scheduling",
    description: "Prepare services, assign roles, and keep schedules current.",
    icon: ScrollText,
  },
  {
    title: "Teams and resources",
    description: "Coordinate with your team and manage shared church resources.",
    icon: Building2,
  },
  {
    title: "Boards and chat",
    description: "Moderate audience posts and stay in touch with your team.",
    icon: MessagesSquare,
  },
];

const AppEntry = () => {
  const location = useLocation();
  const context = useContext(GlobalInfoContext);
  const capabilities = getPlatformCapabilities();
  const canCreateChurch = isCreateChurchUiEnabled();
  const hasLinkAction = capabilities.displayOutputs;
  const setupActionCount = Number(hasLinkAction) + Number(canCreateChurch);
  const [entryStep, setEntryStep] = useState<EntryStep>("landing");
  const [isRetryingAuthConnection, setIsRetryingAuthConnection] =
    useState(false);
  const requestedTo = getAuthRedirectToFromState(location.state) ?? "";
  const requestedPathname = requestedTo.split(/[?#]/, 1)[0];
  const authServerStatus = context?.authServerStatus;
  const isAuthConnectionNoticeVisible =
    authServerStatus === "offline" || authServerStatus === "checking";
  const isServerBackedModeDisabled = authServerStatus === "offline";
  const storedServerSessionHint = getStoredServerSessionHint();
  const hasStoredServerSession = storedServerSessionHint !== null;
  const isStoredServerSessionBlocked =
    isServerBackedModeDisabled && hasStoredServerSession;
  const requestedFrom =
    typeof location.state === "object" &&
    location.state !== null &&
    "from" in location.state
      ? location.state.from
      : null;

  const nextState = useMemo(
    () => ({
      from: requestedTo && requestedTo !== "/" ? requestedFrom : location,
    }),
    [location, requestedFrom, requestedTo],
  );

  const guestDestination =
    requestedPathname && requestedPathname !== "/"
      ? requestedPathname
      : "/home";
  const { installMenuItems, installHelpDialogs } = useAppInstallChrome();

  const handleRetryAuthConnection = async () => {
    if (!context || isRetryingAuthConnection) {
      return;
    }

    setIsRetryingAuthConnection(true);
    try {
      await context.refreshAuthBootstrap();
    } finally {
      setIsRetryingAuthConnection(false);
    }
  };

  if (context?.sessionKind === "human") {
    return (
      <Navigate
        to={requestedTo && requestedTo !== "/" ? requestedTo : "/home"}
        replace
      />
    );
  }

  if (context?.loginState === "guest") {
    const nextPath = getAllowedRouteOrDefault(guestDestination, {
      loginState: context.loginState,
      sessionKind: context.sessionKind,
      access: context.access,
      operatorName: context.operatorName,
      displaySurfaceType: context.device?.surfaceType,
      displayOutputId: context.device?.outputId,
    });
    return <Navigate to={nextPath} replace />;
  }

  if (context?.sessionKind === "workstation") {
    const routeContext = {
      loginState: context.loginState,
      sessionKind: context.sessionKind,
      access: context.access,
      role: context.role,
      permissions: context.permissions,
      operatorName: context.operatorName,
      displaySurfaceType: context.device?.surfaceType,
      displayOutputId: context.device?.outputId,
    };
    const nextPath =
      requestedTo && requestedTo !== "/"
        ? getAllowedRouteOrDefault(requestedTo, routeContext)
        : "/home";
    return <Navigate to={nextPath} replace />;
  }

  if (context?.sessionKind === "display") {
    const nextPath = getAllowedRouteOrDefault(requestedTo, {
      loginState: context.loginState,
      sessionKind: context.sessionKind,
      access: context.access,
      operatorName: context.operatorName,
      displaySurfaceType: context.device?.surfaceType,
      displayOutputId: context.device?.outputId,
    });
    return <Navigate to={nextPath} replace />;
  }

  const connectionNoticeTitle =
    authServerStatus === "checking"
      ? "Connecting to WorshipSync..."
      : isStoredServerSessionBlocked
        ? "Could not verify this device."
        : "Could not reach WorshipSync.";

  const connectionNoticeMessage =
    authServerStatus === "checking"
      ? null
      : isStoredServerSessionBlocked
        ? "WorshipSync can't verify this device with your church right now. You can retry or use the offline demo on this device."
        : "Sign-in and device linking need a connection. You can still use the offline demo on this device.";

  const connectionNotice = isAuthConnectionNoticeVisible ? (
    <div
      className="rounded-lg border border-yellow-400/40 bg-yellow-500/10 p-3 text-sm text-yellow-50"
      role="status"
    >
      <p className="font-semibold">{connectionNoticeTitle}</p>
      {connectionNoticeMessage ? (
        <p className="mt-1 text-yellow-100/90">{connectionNoticeMessage}</p>
      ) : null}
      {authServerStatus === "offline" ? (
        <Button
          type="button"
          variant="tertiary"
          className="mt-3 border border-yellow-300/40 bg-yellow-400/10 text-yellow-50 hover:bg-yellow-400/20"
          onClick={() => {
            void handleRetryAuthConnection();
          }}
          disabled={isRetryingAuthConnection}
          isLoading={isRetryingAuthConnection}
        >
          {isRetryingAuthConnection ? "Trying again..." : "Try again"}
        </Button>
      ) : null}
    </div>
  ) : null;

  return (
    <AuthScreenMain extraMenuItems={installMenuItems}>
      <div className="flex w-full max-w-3xl flex-col rounded-2xl border border-gray-500 bg-gray-800 p-5 sm:p-8">
        {entryStep === "link" ? (
          <section aria-labelledby="entry-link-heading">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2
                id="entry-link-heading"
                className="text-xs font-semibold uppercase tracking-wide text-gray-400"
              >
                Link with a code (no personal account)
              </h2>
              <Button
                component="button"
                type="button"
                variant="textLink"
                svg={ArrowLeft}
                iconSize="sm"
                gap="gap-1.5"
                className="shrink-0"
                onClick={() => {
                  setEntryStep("landing");
                }}
              >
                Back
              </Button>
            </div>
            <p className="mt-1 text-sm text-gray-300">
              Shared controller for the live presentation, or a linked display
              for the audience (room screens, stream, credits, or discussion
              board). Enter the code from account settings. There is no mode
              switch on the next screen.
            </p>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <Button
                component="link"
                to="/workstation/pair"
                variant="tertiary"
                className="min-h-22 flex-col items-start justify-center gap-2 rounded-xl border border-gray-500 bg-gray-900/50 p-4 text-left sm:min-h-24"
                state={nextState}
                disabled={isServerBackedModeDisabled}
                wrap
              >
                <span className="text-lg font-semibold">
                  Link as workstation
                </span>
                <span className="text-sm font-normal text-gray-200">
                  Shared computer for the full live controller with no personal
                  sign-in. You can also open audience outputs on this device, or
                  use a linked display on another machine.
                </span>
              </Button>
              <Button
                component="link"
                to="/display/pair"
                variant="tertiary"
                className="min-h-22 flex-col items-start justify-center gap-2 rounded-xl border border-gray-500 bg-gray-900/50 p-4 text-left sm:min-h-24"
                state={nextState}
                disabled={isServerBackedModeDisabled}
                wrap
              >
                <span className="text-lg font-semibold">Link as display</span>
                <span className="text-sm font-normal text-gray-200">
                  Room screens, stream, credits, or discussion board content
                  your team presents from WorshipSync.
                </span>
              </Button>
            </div>
            {connectionNotice ? (
              <div className="mt-3">{connectionNotice}</div>
            ) : null}
          </section>
        ) : (
          <>
            <div className="mt-6 flex flex-col items-center text-center">
              <div
                role="img"
                aria-label="WorshipSync"
                className="mx-auto flex w-48 max-w-[72%] flex-col items-center gap-2 sm:w-[220px] sm:max-w-[36%]"
              >
                <img
                  src={`${import.meta.env.BASE_URL}logo192.png`}
                  alt=""
                  className="aspect-square w-3/4 object-contain mb-4"
                  width={192}
                  height={192}
                  loading="eager"
                />
                <img
                  src={WorshipSyncWordmark}
                  alt=""
                  className="h-auto w-full object-contain"
                  width={1204}
                  height={94}
                  loading="eager"
                />
              </div>
              <h1 className="mt-4 text-2xl font-semibold sm:mt-5 sm:text-3xl">
                {isStoredServerSessionBlocked
                  ? "Reconnect to continue"
                  : "Keep every part of worship in sync"}
              </h1>
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-gray-200 sm:text-base">
                {isStoredServerSessionBlocked
                  ? "This device has a saved sign-in or link."
                  : "Prepare songs and services, run presentations, and keep your team connected."}
              </p>
              <div className="mt-5 flex w-full max-w-sm flex-col gap-2 sm:max-w-md sm:flex-row sm:justify-center">
                <Button
                  component="link"
                  to="/login"
                  variant="cta"
                  className="min-h-12 justify-center sm:min-w-36"
                  state={nextState}
                  disabled={isServerBackedModeDisabled}
                >
                  Sign in
                </Button>
                <Button
                  component="button"
                  type="button"
                  variant="tertiary"
                  className="min-h-12 justify-center border border-gray-500 sm:min-w-44"
                  onClick={() => context?.enterGuestMode(guestDestination)}
                >
                  Explore the demo
                </Button>
              </div>
            </div>

            <section
              aria-labelledby="entry-product-heading"
              className="mt-6 hidden border-t border-gray-600/80 pt-6 sm:mt-8 sm:block"
            >
              <h2
                id="entry-product-heading"
                className="text-xs font-semibold uppercase tracking-wide text-gray-400"
              >
                What you can do
              </h2>
              <ul className="mt-4 grid gap-4 sm:grid-cols-2">
                {productHighlights.map((highlight) => (
                  <li key={highlight.title} className="flex gap-3 text-left">
                    <span
                      aria-hidden
                      className="mt-0.5 shrink-0 text-orange-400"
                    >
                      <Icon
                        svg={highlight.icon}
                        size="md"
                        className="text-orange-400"
                        svgClassName="text-orange-400"
                      />
                    </span>
                    <div className="min-w-0">
                      <p className="font-semibold text-white">
                        {highlight.title}
                      </p>
                      <p className="mt-1 text-sm text-gray-300">
                        {highlight.description}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>

            <section
              aria-labelledby="entry-more-setup-heading"
              className="mt-8 border-t border-gray-600/80 pt-6"
            >
              <h2
                id="entry-more-setup-heading"
                className="text-xs font-semibold uppercase tracking-wide text-gray-400"
              >
                More ways to get started
              </h2>
              {setupActionCount > 0 ? (
                <div
                  data-testid="setup-actions"
                  className={`mt-3 grid grid-cols-1 gap-3 ${setupActionCount > 1 ? "sm:grid-cols-2" : "sm:grid-cols-1"}`}
                >
                  {hasLinkAction ? (
                    <Button
                      component="button"
                      type="button"
                      variant="secondary"
                      svg={KeyRound}
                      iconSize="sm"
                      gap="gap-2"
                      className="w-full justify-center"
                      disabled={isServerBackedModeDisabled}
                      onClick={() => {
                        setEntryStep("link");
                      }}
                    >
                      Link with code
                    </Button>
                  ) : null}
                  {canCreateChurch ? (
                    <Button
                      component="link"
                      to="/login?createChurch=1"
                      variant="secondary"
                      svg={Building2}
                      iconSize="sm"
                      gap="gap-2"
                      className="w-full justify-center"
                      state={nextState}
                      disabled={isServerBackedModeDisabled}
                    >
                      Create church
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {connectionNotice ? (
                <div className="mt-3">{connectionNotice}</div>
              ) : null}
            </section>
          </>
        )}

        <footer className="mt-8 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-t border-gray-600/80 pt-5 text-sm text-gray-300">
          <Link
            to="/support"
            className="cursor-pointer underline underline-offset-2 hover:text-white"
          >
            Support
          </Link>
          <span aria-hidden className="text-gray-600">
            ·
          </span>
          <Link
            to="/privacy"
            className="cursor-pointer underline underline-offset-2 hover:text-white"
          >
            Privacy Policy
          </Link>
          <span aria-hidden className="text-gray-600">
            ·
          </span>
          <Link
            to="/terms"
            className="cursor-pointer underline underline-offset-2 hover:text-white"
          >
            Terms of Service
          </Link>
        </footer>
      </div>
      {installHelpDialogs}
    </AuthScreenMain>
  );
};

export default AppEntry;
