import "./App.css";
import { isTransparentDisplayRoute } from "./utils/displayRoutes";
import { HashRouter as Router, Routes, Route, Navigate } from "react-router-dom";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { ScrollToPlugin } from "gsap/ScrollToPlugin";
import Home from "./pages/Home";
import AppEntry from "./pages/AppEntry";
import { Provider, useSelector } from "react-redux";
import store from "./store/store";
import type { RootState } from "./store/store";
import Login from "./pages/Login";
import ControllerContextWrapper from "./ControllerContextWrapper";
import GlobalInfoProvider from "./context/globalInfo";
import { ChurchServiceTimeZoneProvider } from "./context/churchServiceTimeZone";
import { ChurchBibleVersionProvider } from "./context/churchBibleVersion";
import { ToastProvider } from "./context/toastContext";
import TimerManager from "./components/TimerManager/TimerManager";
import RoutePersistence from "./components/RoutePersistence/RoutePersistence";
import DisplayOutputsSync from "./components/DisplayOutputsSync/DisplayOutputsSync";
import ControllerProfilesSync from "./components/ControllerProfilesSync/ControllerProfilesSync";
import {
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useLocation } from "react-router-dom";
import { delay } from "./utils/generalUtils";
import ErrorBoundary from "./components/ErrorBoundary";
import { FloatingWindowZIndexProvider } from "./components/FloatingWindow/FloatingWindowZIndexContext";
import AuthGate from "./components/AuthGate";
import AuthScreenMain from "./components/AuthScreenMain";
import BootstrapLoadingScreen, {
  WorshipSyncLoadingLogo,
} from "./components/BootstrapLoadingScreen";
import ViewAccessBlockedRedirect from "./components/ViewAccessBlockedRedirect/ViewAccessBlockedRedirect";
import { GlobalInfoContext } from "./context/globalInfo";
import { getAuthBootstrapOfflineDescription } from "./utils/authUserMessages";
import TeamsAccessGuard from "./components/TeamsAccessGuard";
import { lazyRoute } from "./utils/lazyRoute";
import { ChatProvider } from "./chat/ChatContext";
import ChatWindowHost from "./chat/ChatWindowHost";
import { useDocumentPageTitle } from "./hooks/useDocumentPageTitle";
import {
  PendingRouteNavigationProvider,
  PendingRouteReady,
} from "./hooks/usePendingRouteNavigation";
import WebUpdateCoordinator from "./components/WebUpdateCoordinator/WebUpdateCoordinator";
import { RehearsalPlaybackProvider } from "./components/RehearsalPlayer/RehearsalPlaybackContext";
import StartupDiagnosticsPanel from "./components/StartupDiagnosticsPanel";
import PlatformCapabilityRouteGuard from "./components/PlatformCapabilityRouteGuard/PlatformCapabilityRouteGuard";
import {
  getStartupDiagnosticMode,
  recordStartupDiagnostic,
  shouldShowStartupDiagnosticsPanel,
} from "./utils/startupDiagnostics";
import RehearsalPlayerHost from "./components/RehearsalPlayer/RehearsalPlayerHost";
import {
  getPlatformCapabilities,
  shouldKeepTimerMaintenanceForActiveTimer,
  shouldInitializePresentationRuntime,
} from "./utils/platformCapabilities";

/**
 * Route-level code splitting.
 *
 * The presentation surfaces pull in the heavy rendering stack (DisplayWindow,
 * hls.js, tiptap, jspdf). Someone opening a service plan or practice playlist on
 * a phone should not download that first, so each route below is its own chunk.
 * `Home`, `AppEntry`, and `Login` stay eager: they are the common landing
 * surfaces and a chunk hop there would show a blank frame on first paint.
 *
 * The grouping is the presentation/operator vs planning/people line, so this is
 * also the seam to split on if these ever become two apps.
 *
 * `lazyRoute` (not bare `lazy`) recovers from stale chunk names after a deploy.
 */

// Presentation / operator
const Controller = lazyRoute(() => import("./pages/Controller/Controller"));
const CurrentServiceWorkspace = lazyRoute(
  () => import("./pages/Controller/CurrentServiceWorkspace"),
);
const CurrentServiceViewer = lazyRoute(
  () => import("./pages/CurrentServiceViewer"),
);
const OverlayController = lazyRoute(
  () => import("./pages/OverlayController/OverlayController"),
);
const AuxController = lazyRoute(
  () => import("./pages/AuxController/AuxController"),
);
const Projector = lazyRoute(() => import("./pages/Projector"));
const ProjectorFull = lazyRoute(() => import("./pages/ProjectorFull"));
const Monitor = lazyRoute(() => import("./pages/Monitor"));
const Stream = lazyRoute(() => import("./pages/Stream"));
const StreamInfo = lazyRoute(() => import("./pages/StreamInfo"));
const Credits = lazyRoute(() => import("./pages/Credits"));
const CreditsEditor = lazyRoute(
  () => import("./pages/CreditsEditor/CreditsEditor"),
);
const BoardController = lazyRoute(() => import("./pages/BoardController"));
const BoardDisplay = lazyRoute(() => import("./pages/BoardDisplay"));
const BoardPage = lazyRoute(() => import("./pages/BoardPage"));
const BoardPresent = lazyRoute(() => import("./pages/BoardPresent"));
const LocalVideoCaptureHost = lazyRoute(
  () => import("./pages/LocalVideoCaptureHost"),
);
const PreparedVideoSurfaces = lazyRoute(
  () => import("./pages/PreparedVideoSurfaces"),
);
const NativeStorageDiagnostics = lazyRoute(
  () => import("./pages/NativeStorageDiagnostics"),
);
const SongLibrary = lazyRoute(() => import("./pages/SongLibrary"));

// Planning / people
const MySchedule = lazyRoute(() => import("./pages/MySchedule"));
const More = lazyRoute(() => import("./pages/More"));
const Account = lazyRoute(() => import("./pages/Account"));
const Resources = lazyRoute(() => import("./pages/Resources"));
const TeamsAndServices = lazyRoute(
  () => import("./pages/Teams/TeamsAndServices"),
);
const ScheduleResponsePublic = lazyRoute(
  () => import("./pages/Teams/ScheduleResponsePublic"),
);
const TeamIntakePublic = lazyRoute(
  () => import("./pages/Teams/TeamIntakePublic"),
);
const TeamSchedulePublic = lazyRoute(
  () => import("./pages/Teams/TeamSchedulePublic"),
);
const ServicePublic = lazyRoute(() => import("./pages/ServicePublic"));

// Auth / pairing side trips
const DesktopSsoComplete = lazyRoute(() => import("./pages/DesktopSsoComplete"));
const RestreamConnectComplete = lazyRoute(
  () => import("./pages/RestreamConnectComplete"),
);
const YouTubeConnectComplete = lazyRoute(
  () => import("./pages/YouTubeConnectComplete"),
);
const CanvaConnectComplete = lazyRoute(
  () => import("./pages/CanvaConnectComplete"),
);
const PlanningCenterConnectComplete = lazyRoute(
  () => import("./pages/PlanningCenterConnectComplete"),
);
const WorkstationPair = lazyRoute(() => import("./pages/WorkstationPair"));
const DevicePairingApprove = lazyRoute(() => import("./pages/DevicePairingApprove"));
const WorkstationOperator = lazyRoute(
  () => import("./pages/WorkstationOperator"),
);
const InviteAccept = lazyRoute(() => import("./pages/InviteAccept"));
const PasswordReset = lazyRoute(() => import("./pages/PasswordReset"));
const RecoveryConfirm = lazyRoute(() => import("./pages/RecoveryConfirm"));
const PrivacyPolicy = lazyRoute(() => import("./pages/Legal/PrivacyPolicy"));
const TermsOfService = lazyRoute(() => import("./pages/Legal/TermsOfService"));
const Support = lazyRoute(() => import("./pages/Support"));

gsap.registerPlugin(useGSAP, ScrollToPlugin);
gsap.ticker.lagSmoothing(0);

/** Startup presentation on app routes; display windows stay blank until ready. */
const isTeamsAdminRoute = (pathname: string) => {
  if (pathname === "/teams-and-services") return true;
  return [
    "/teams-and-services/schedules",
    "/teams-and-services/members",
    "/teams-and-services/positions",
    "/teams-and-services/groups",
    "/teams-and-services/forms",
    "/teams-and-services/plans",
    "/teams-and-services/templates",
    "/teams-and-services/service-settings",
  ].some(
    (adminPath) =>
      pathname === adminPath || pathname.startsWith(`${adminPath}/`),
  );
};

const isBootstrapSplashRoute = (pathname: string) => {
  /** Root entry: avoid flashing the entry screen before Navigate (e.g. workstation → operator). */
  if (pathname === "/" || pathname === "") return true;
  if (pathname === "/home") return true;
  if (pathname === "/current-service") return true;
  if (pathname === "/current-service/view") return true;
  if (pathname.startsWith("/controller")) return true;
  if (pathname.startsWith("/aux-controller")) return true;
  if (pathname === "/overlay-controller") return true;
  if (pathname === "/boards/controller") return true;
  if (pathname === "/boards/display") return true;
  if (pathname === "/credits-editor") return true;
  if (isTeamsAdminRoute(pathname)) return true;
  if (pathname === "/workstation/pair" || pathname === "/workstation/operator") {
    return true;
  }
  return false;
};

const HOMEPAGE_CANVAS_COLOR = "#2b3544";

const getStartupDiagnosticRoute = (pathname: string) => {
  const [section, subsection] = pathname.split("/").filter(Boolean);
  if (section === "home") return "home";
  if (section === "controller") return "presentation-controller";
  if (section === "current-service") {
    return subsection === "view" ? "current-service-viewer" : "current-service";
  }
  if (section === "workstation" && subsection === "pair") return "workstation-pairing";
  if (section === "workstation" && subsection === "operator") return "operator-selection";
  return "other";
};

/** Compat redirect: the admin shell used to live at "/teams" (renamed to
 * "/teams-and-services" since it covers both roster/scheduling and service
 * planning now) — old bookmarks/links still land on the right page. Public
 * links under "/teams/intake" and "/teams/schedule" are unaffected; they're
 * registered as their own routes and unrelated to this admin shell. */
const RedirectLegacyTeamsPath = () => {
  const location = useLocation();
  return (
    <Navigate
      to={`/teams-and-services${location.pathname.slice("/teams".length)}${location.search}`}
      replace
    />
  );
};

const BootstrapSplash = () => {
  const context = useContext(GlobalInfoContext);
  if (context?.authServerStatus !== "offline") {
    return <BootstrapLoadingScreen />;
  }

  const description = getAuthBootstrapOfflineDescription({
    retryCount: context.authServerRetryCount ?? 0,
  });
  return (
    <AuthScreenMain>
      <div className="flex max-w-md flex-col items-center gap-6">
        <WorshipSyncLoadingLogo alt="" />
        <p
          className="text-center text-sm leading-relaxed text-gray-200"
          aria-live="polite"
        >
          {description}
        </p>
      </div>
    </AuthScreenMain>
  );
};

/** Shared loading presentation while a lazy route chunk loads. */
const RouteChunkSplash = ({
  initialStartup,
  onInitialFallbackShown,
  onInitialRouteReady,
}: {
  initialStartup: boolean;
  onInitialFallbackShown: () => void;
  onInitialRouteReady: () => void;
}) => {
  const [isInitialStartup] = useState(initialStartup);
  const mountedRef = useRef(false);

  useLayoutEffect(() => {
    if (isInitialStartup) onInitialFallbackShown();
  }, [isInitialStartup, onInitialFallbackShown]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (!isInitialStartup) return;

      // React Strict Mode replays effects on mount. Wait until that replay has
      // finished before treating fallback removal as the first route loading.
      queueMicrotask(() => {
        if (!mountedRef.current) onInitialRouteReady();
      });
    };
  }, [isInitialStartup, onInitialRouteReady]);

  return (
    <div
      className={`route-chunk-splash${isInitialStartup ? " route-chunk-splash--initial" : ""}`}
      data-testid="route-chunk-splash"
    >
      <BootstrapLoadingScreen />
    </div>
  );
};

export const AppRoutes = () => {
  const context = useContext(GlobalInfoContext);
  const location = useLocation();
  const initialRoutePendingRef = useRef(true);
  const initialRouteFallbackShownRef = useRef(false);

  const markInitialFallbackShown = useCallback(() => {
    initialRouteFallbackShownRef.current = true;
  }, []);
  const markInitialRouteReady = useCallback(() => {
    initialRoutePendingRef.current = false;
  }, []);

  useDocumentPageTitle();

  useEffect(() => {
    recordStartupDiagnostic("route", "changed", {
      route: getStartupDiagnosticRoute(location.pathname),
    });
  }, [location.pathname]);

  useLayoutEffect(() => {
    const routeNeedsTransparentCanvas = isTransparentDisplayRoute(location.pathname);
    const canvasColor = routeNeedsTransparentCanvas
      ? "transparent"
      : HOMEPAGE_CANVAS_COLOR;
    const root = document.getElementById("root");

    document.body.style.backgroundColor = canvasColor;
    if (root) {
      root.style.backgroundColor = canvasColor;
    }
  }, [location.pathname]);

  const showBootstrapSplash =
    context?.bootstrapStatus === "loading" &&
    !isTransparentDisplayRoute(location.pathname) &&
    isBootstrapSplashRoute(location.pathname);

  useEffect(() => {
    if (!showBootstrapSplash && !initialRouteFallbackShownRef.current) {
      // Eager routes never mount a chunk fallback, so the first normal
      // navigation can use the usual anti-flash delay.
      initialRoutePendingRef.current = false;
    }
  }, [showBootstrapSplash]);

  if (showBootstrapSplash) {
    return <BootstrapSplash />;
  }

  // Display surfaces stay blank (and transparent — the stream composites over
  // it) while their chunk loads. A splash there would flash on the projector or
  // into a live stream.
  const chunkFallback = isTransparentDisplayRoute(location.pathname) ? null : (
    <RouteChunkSplash
      initialStartup={initialRoutePendingRef.current}
      onInitialFallbackShown={markInitialFallbackShown}
      onInitialRouteReady={markInitialRouteReady}
    />
  );

  if (shouldShowStartupDiagnosticsPanel(
    getStartupDiagnosticMode(),
    location.pathname,
  )) {
    if (isTransparentDisplayRoute(location.pathname)) {
      return (
        <div
          aria-hidden="true"
          className="min-h-dvh w-full bg-transparent"
          data-testid="startup-diagnostics-display-lock"
        />
      );
    }
    return (
      <ErrorBoundary>
        <ControllerContextWrapper>
          <StartupDiagnosticsPanel />
        </ControllerContextWrapper>
      </ErrorBoundary>
    );
  }

  return (
    <PendingRouteNavigationProvider>
      <PendingRouteReady routePath={location.pathname} />
      <WebUpdateCoordinator
        isTransparentRoute={isTransparentDisplayRoute(location.pathname)}
      />
      <ErrorBoundary>
        <Suspense fallback={chunkFallback}>
          <Routes>
            <Route element={<ControllerContextWrapper />}>
              <Route path="/" element={<AppEntry />} />
              <Route
                path="/home"
                element={
                  <AuthGate allowedKinds={["human", "workstation"]} allowGuest>
                    <Home />
                  </AuthGate>
                }
              />
              <Route
                path="/more"
                element={
                  <AuthGate allowedKinds={["human", "workstation"]} allowGuest>
                    <More />
                  </AuthGate>
                }
              />
              <Route
                path="/controller/*"
                element={
                  <AuthGate allowedKinds={["human", "workstation"]} allowGuest>
                    <PlatformCapabilityRouteGuard>
                      <Controller />
                    </PlatformCapabilityRouteGuard>
                  </AuthGate>
                }
              />
              <Route
                path="/song-library/*"
                element={
                  <AuthGate allowedKinds={["human", "workstation"]} allowGuest>
                    <PlatformCapabilityRouteGuard>
                      <SongLibrary />
                    </PlatformCapabilityRouteGuard>
                  </AuthGate>
                }
              />
              <Route
                path="/current-service"
                element={
                  <AuthGate allowedKinds={["human", "workstation"]}>
                    <TeamsAccessGuard>
                      <CurrentServiceWorkspace />
                    </TeamsAccessGuard>
                  </AuthGate>
                }
              />
              <Route
                path="/current-service/view"
                element={
                  <AuthGate allowedKinds={["human", "workstation"]}>
                    <CurrentServiceViewer />
                  </AuthGate>
                }
              />
              <Route
                path="/overlay-controller"
                element={
                  <AuthGate allowedKinds={["human", "workstation"]} allowGuest>
                    <PlatformCapabilityRouteGuard>
                      <OverlayController />
                    </PlatformCapabilityRouteGuard>
                  </AuthGate>
                }
              />
              <Route
                path="/aux-controller/:profileId/*"
                element={
                  <AuthGate allowedKinds={["human", "workstation"]} allowGuest>
                    <PlatformCapabilityRouteGuard>
                      <AuxController />
                    </PlatformCapabilityRouteGuard>
                  </AuthGate>
                }
              />
              <Route path="/login" element={<Login />} />
              <Route path="/privacy" element={<PrivacyPolicy />} />
              <Route path="/terms" element={<TermsOfService />} />
              <Route path="/support" element={<Support />} />
              <Route
                path="/login/desktop-sso-complete"
                element={<DesktopSsoComplete />}
              />
              <Route
                path="/restream/connect-complete"
                element={<RestreamConnectComplete />}
              />
              <Route
                path="/youtube/connect-complete"
                element={<YouTubeConnectComplete />}
              />
              <Route
                path="/canva/connect-complete"
                element={<CanvaConnectComplete />}
              />
              <Route
                path="/planning-center/connect-complete"
                element={<PlanningCenterConnectComplete />}
              />
              <Route path="/invite" element={<InviteAccept />} />
              <Route path="/auth/reset" element={<PasswordReset />} />
              <Route path="/recovery/confirm" element={<RecoveryConfirm />} />
              <Route
                path="/workstation/pair"
                element={
                  <PlatformCapabilityRouteGuard>
                    <WorkstationPair lockedPairType="workstation" />
                  </PlatformCapabilityRouteGuard>
                }
              />
              <Route
                path="/display/pair"
                element={
                  <PlatformCapabilityRouteGuard>
                    <WorkstationPair lockedPairType="display" />
                  </PlatformCapabilityRouteGuard>
                }
              />
              <Route
                path="/device-pairing/approve/:requestId"
                element={<AuthGate allowedKinds={["human"]}><DevicePairingApprove /></AuthGate>}
              />
              {/* The one Teams surface reachable with `teams: "none"`, so it is
              gated on being signed in rather than on a teams permission. */}
              <Route
                path="/my-schedule"
                element={
                  <AuthGate allowedKinds={["human"]}>
                    <MySchedule />
                  </AuthGate>
                }
              />
              <Route
                path="/account/*"
                element={
                  <AuthGate allowedKinds={["human"]}>
                    <Account />
                  </AuthGate>
                }
              />
              <Route
                path="/resources"
                element={
                  <AuthGate allowedKinds={["human"]}>
                    <Resources />
                  </AuthGate>
                }
              />
              <Route
                path="/teams-and-services/*"
                element={
                  <AuthGate allowedKinds={["human"]}>
                    <TeamsAccessGuard allowMembershipDerivedAccess>
                      <TeamsAndServices />
                    </TeamsAccessGuard>
                  </AuthGate>
                }
              />
              <Route
                path="/teams/intake/:token"
                element={<TeamIntakePublic />}
              />
              <Route path="/a/:token" element={<TeamIntakePublic />} />
              <Route
                path="/teams/intake"
                element={<TeamIntakePublic />}
              />
              <Route
                path="/schedule-response/:token"
                element={<ScheduleResponsePublic />}
              />
              <Route
                path="/teams/schedule/:token"
                element={<TeamSchedulePublic />}
              />
              <Route path="/teams/*" element={<RedirectLegacyTeamsPath />} />
              <Route path="/services/:shareId" element={<ServicePublic />} />
              <Route
                path="/workstation/operator"
                element={
                  <PlatformCapabilityRouteGuard>
                    <WorkstationOperator />
                  </PlatformCapabilityRouteGuard>
                }
              />
              <Route
                path="/credits-editor"
                element={
                  <AuthGate allowedKinds={["human", "workstation"]} allowGuest>
                    <PlatformCapabilityRouteGuard>
                      <CreditsEditor />
                    </PlatformCapabilityRouteGuard>
                  </AuthGate>
                }
              />
              <Route
                path="/boards/controller"
                element={
                  <AuthGate allowedKinds={["human", "workstation"]}>
                    <PlatformCapabilityRouteGuard>
                      <ViewAccessBlockedRedirect>
                        <BoardController />
                      </ViewAccessBlockedRedirect>
                    </PlatformCapabilityRouteGuard>
                  </AuthGate>
                }
              />
            </Route>
            <Route
              path="/boards/display"
              element={
                <AuthGate allowedKinds={["human", "display", "workstation"]}>
                  <PlatformCapabilityRouteGuard>
                    <ViewAccessBlockedRedirect>
                      <BoardDisplay />
                    </ViewAccessBlockedRedirect>
                  </PlatformCapabilityRouteGuard>
                </AuthGate>
              }
            />
            {/* Public share links (buildBoardPublicUrl) — no WorshipSync session required */}
            <Route path="/boards/:aliasId" element={<BoardPage />} />
            <Route
              path="/boards/present/:aliasId"
              element={
                <PlatformCapabilityRouteGuard>
                  <BoardPresent />
                </PlatformCapabilityRouteGuard>
              }
            />
            <Route
              path="/projector"
              element={
                <AuthGate allowedKinds={["human", "display", "workstation"]}>
                  <PlatformCapabilityRouteGuard>
                    <ViewAccessBlockedRedirect>
                      <Projector />
                    </ViewAccessBlockedRedirect>
                  </PlatformCapabilityRouteGuard>
                </AuthGate>
              }
            />
            <Route
              path="/projector-full"
              element={
                <AuthGate allowedKinds={["human", "display", "workstation"]}>
                  <PlatformCapabilityRouteGuard>
                    <ViewAccessBlockedRedirect>
                      <ProjectorFull />
                    </ViewAccessBlockedRedirect>
                  </PlatformCapabilityRouteGuard>
                </AuthGate>
              }
            />
            <Route
              path="/monitor"
              element={
                <AuthGate allowedKinds={["human", "display", "workstation"]}>
                  <PlatformCapabilityRouteGuard>
                    <ViewAccessBlockedRedirect>
                      <Monitor />
                    </ViewAccessBlockedRedirect>
                  </PlatformCapabilityRouteGuard>
                </AuthGate>
              }
            />
            <Route
              path="/stream"
              element={
                <AuthGate allowedKinds={["human", "display", "workstation"]}>
                  <PlatformCapabilityRouteGuard>
                    <ViewAccessBlockedRedirect>
                      <Stream />
                    </ViewAccessBlockedRedirect>
                  </PlatformCapabilityRouteGuard>
                </AuthGate>
              }
            />
            <Route
              path="/stream-info"
              element={
                <AuthGate allowedKinds={["human", "display", "workstation"]}>
                  <PlatformCapabilityRouteGuard>
                    <ViewAccessBlockedRedirect>
                      <StreamInfo />
                    </ViewAccessBlockedRedirect>
                  </PlatformCapabilityRouteGuard>
                </AuthGate>
              }
            />
            <Route
              path="/credits"
              element={
                <AuthGate allowedKinds={["human", "display", "workstation"]}>
                  <PlatformCapabilityRouteGuard>
                    <ViewAccessBlockedRedirect>
                      <Credits />
                    </ViewAccessBlockedRedirect>
                  </PlatformCapabilityRouteGuard>
                </AuthGate>
              }
            />
            <Route
              path="/local-video-capture-host"
              element={<LocalVideoCaptureHost />}
            />
            {import.meta.env.DEV || import.meta.env.MODE === "capacitor-development" ? (
              <Route path="/dev/prepared-video-surfaces" element={<PreparedVideoSurfaces />} />
            ) : null}
            {(import.meta.env.DEV || import.meta.env.MODE === "capacitor-development") && getPlatformCapabilities().nativeAppInfo ? (
              <Route
                path="/dev/native-storage"
                element={<NativeStorageDiagnostics />}
              />
            ) : null}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </ErrorBoundary>
    </PendingRouteNavigationProvider>
  );
};

const AppGlobalManagers: React.FC<{
  capabilities: ReturnType<typeof getPlatformCapabilities>;
}> = ({ capabilities }) => {
  const location = useLocation();
  const startsPresentationRuntime = shouldInitializePresentationRuntime(
    location.pathname,
    capabilities,
  );
  const syncControllerProfiles =
    capabilities.presentationController ||
    capabilities.overlayController ||
    capabilities.auxiliaryControllers;
  const syncDisplayOutputMetadata = capabilities.displayOutputMetadata;
  const hasRunningTimer = useSelector((state: RootState) =>
    state.timers.timers.some(
      (timer) => timer.isActive && timer.status === "running",
    ),
  );
  const keepTimerManagerForActiveTimer = shouldKeepTimerMaintenanceForActiveTimer(
    hasRunningTimer,
    capabilities,
  );

  useEffect(() => {
    recordStartupDiagnostic("manager", "app-global-managers.mounted", {
      chat: true,
      chatWindowHost: true,
      routePersistence: true,
      displayOutputsSync: syncDisplayOutputMetadata,
      controllerProfilesSync: syncControllerProfiles,
      timerManager: startsPresentationRuntime || keepTimerManagerForActiveTimer,
      rehearsalPlaybackProvider: true,
      rehearsalPlayerHost: capabilities.surface !== "capacitor",
    });
  }, [
    capabilities.surface,
    startsPresentationRuntime,
    keepTimerManagerForActiveTimer,
    syncControllerProfiles,
    syncDisplayOutputMetadata,
  ]);

  return (
    <>
      <RoutePersistence />
      {syncDisplayOutputMetadata ? <DisplayOutputsSync /> : null}
      {syncControllerProfiles ? <ControllerProfilesSync /> : null}
      {startsPresentationRuntime || keepTimerManagerForActiveTimer ? (
        <TimerManager />
      ) : null}
      <AppRoutes />
      <ChatWindowHost />
    </>
  );
};

const App: React.FC = () => {
  const isReplicationOnlyDiagnosticMode =
    getStartupDiagnosticMode() === "replication-only";
  const isElectronCaptureHost =
    Boolean(window.__ELECTRON__) &&
    window.location.hash.startsWith("#/local-video-capture-host");
  const skipGlobalManagers =
    isReplicationOnlyDiagnosticMode && !isElectronCaptureHost;
  const capabilities = getPlatformCapabilities();

  useEffect(() => {
    if (!skipGlobalManagers) return;
    recordStartupDiagnostic(
      "manager",
      "app-global-managers.skipped",
      {
        chat: !skipGlobalManagers,
        chatWindowHost: !skipGlobalManagers,
        routePersistence: !skipGlobalManagers,
        displayOutputsSync: false,
        controllerProfilesSync: false,
        timerManager: false,
        rehearsalPlaybackProvider: !skipGlobalManagers,
        rehearsalPlayerHost: !skipGlobalManagers,
      },
    );
  }, [skipGlobalManagers]);

  useEffect(() => {
    const url = new URL(window.location.href);
    delay(1000);

    if (url.searchParams.has("cacheBust")) {
      // Remove the param
      url.searchParams.delete("cacheBust");

      // Replace the current history entry without reloading
      window.history.replaceState({}, document.title, url.toString());
    }
  }, []);
  const isNativeMobile = capabilities.nativeAppInfo;
  if (skipGlobalManagers) {
    return (
      <Provider store={store}>
        <Router>
          <GlobalInfoProvider>
            <FloatingWindowZIndexProvider>
              <ToastProvider>
                <AppRoutes />
              </ToastProvider>
            </FloatingWindowZIndexProvider>
          </GlobalInfoProvider>
        </Router>
      </Provider>
    );
  }

  return (
    <Provider store={store}>
      <Router>
        <GlobalInfoProvider>
          <ChurchServiceTimeZoneProvider>
          <ChurchBibleVersionProvider>
            {isElectronCaptureHost ? (
              <Suspense fallback={null}>
                <LocalVideoCaptureHost />
              </Suspense>
            ) : (
              <FloatingWindowZIndexProvider>
                <RehearsalPlaybackProvider>
                  <ToastProvider>
                    <ChatProvider>
                      <AppGlobalManagers capabilities={capabilities} />
                      {!isNativeMobile ? <RehearsalPlayerHost /> : null}
                    </ChatProvider>
                  </ToastProvider>
                </RehearsalPlaybackProvider>
              </FloatingWindowZIndexProvider>
            )}
          </ChurchBibleVersionProvider>
          </ChurchServiceTimeZoneProvider>
        </GlobalInfoProvider>
      </Router>
    </Provider>
  );
};

export default App;
