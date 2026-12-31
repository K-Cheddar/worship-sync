import { Suspense, useLayoutEffect } from "react";
import {
  BrowserRouter,
  Outlet,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { Provider } from "react-redux";
import ErrorBoundary from "../components/ErrorBoundary";
import GlobalInfoProvider from "../context/globalInfo";
import { ToastProvider } from "../context/toastContext";
import { useDocumentPageTitle } from "../hooks/useDocumentPageTitle";
import store from "../store/store";
import { lazyRoute } from "../utils/lazyRoute";
import { isTransparentDisplayRoute } from "../utils/displayRoutes";

/**
 * Lean shell for path-based public share links (`/services/...`, boards, etc.).
 * Uses BrowserRouter so crawlers and humans share the same URL shape. The
 * operator app stays on HashRouter (Electron `file://` + multi-window).
 */

const ServicePublic = lazyRoute(() => import("../pages/ServicePublic"), "public:service");
const ScheduleResponsePublic = lazyRoute(
  () => import("../pages/Teams/ScheduleResponsePublic"),
  "public:schedule-response",
);
const TeamIntakePublic = lazyRoute(
  () => import("../pages/Teams/TeamIntakePublic"),
  "public:team-intake",
);
const TeamSchedulePublic = lazyRoute(
  () => import("../pages/Teams/TeamSchedulePublic"),
  "public:team-schedule",
);
const BoardPage = lazyRoute(() => import("../pages/BoardPage"), "public:board-page");
const BoardPresent = lazyRoute(() => import("../pages/BoardPresent"), "public:board-present");
const InviteAccept = lazyRoute(() => import("../pages/InviteAccept"), "public:invite-accept");
const PrivacyPolicy = lazyRoute(() => import("../pages/Legal/PrivacyPolicy"), "public:privacy-policy");
const TermsOfService = lazyRoute(() => import("../pages/Legal/TermsOfService"), "public:terms-of-service");
const Support = lazyRoute(() => import("../pages/Support"), "public:support");
const SmsOptIn = lazyRoute(() => import("../pages/SmsOptIn"), "public:sms-opt-in");
const VolunteerPortal = lazyRoute(() => import("../pages/VolunteerPortal"), "public:volunteer-portal");

const PublicFallback = () => {
  const { pathname } = useLocation();
  if (isTransparentDisplayRoute(pathname)) return null;
  return (
    <div
      className="flex min-h-dvh items-center justify-center bg-neutral-950 text-sm text-neutral-300"
      aria-busy="true"
    >
      Loading…
    </div>
  );
};

/** Public routes that use current session information need GlobalInfo (+ Redux). */
const PublicSessionProviderLayout = () => (
  <Provider store={store}>
    <GlobalInfoProvider>
      <Outlet />
    </GlobalInfoProvider>
  </Provider>
);

/** Unknown path under the public shell → operator entry (HashRouter). */
const defaultLeaveToOperatorApp = (path: string) => {
  window.location.replace(path);
};

const LeaveToOperatorApp = ({
  onLeave,
}: {
  onLeave: (path: string) => void;
}) => {
  useLayoutEffect(() => {
    onLeave("/");
  }, [onLeave]);
  return <PublicFallback />;
};

const PublicDocumentTitle = () => {
  useDocumentPageTitle();
  return null;
};

const PublicApp = ({
  onLeaveToOperatorApp = defaultLeaveToOperatorApp,
}: {
  onLeaveToOperatorApp?: (path: string) => void;
}) => (
  <BrowserRouter>
    <PublicDocumentTitle />
    <ToastProvider>
      <ErrorBoundary>
        <Suspense fallback={<PublicFallback />}>
          <Routes>
            <Route path="/s" element={<Provider store={store}><VolunteerPortal /></Provider>} />
            <Route path="/sms-opt-in" element={<SmsOptIn />} />
            <Route path="/sms-opt-in/:churchId" element={<SmsOptIn />} />
            <Route path="/privacy" element={<PrivacyPolicy />} />
            <Route path="/terms" element={<TermsOfService />} />
            <Route element={<PublicSessionProviderLayout />}>
              <Route path="/support" element={<Support />} />
            </Route>
            <Route path="/services/:shareId" element={<ServicePublic />} />
            <Route
              path="/teams/schedule/:token"
              element={<TeamSchedulePublic />}
            />
            <Route path="/teams/intake/:token" element={<TeamIntakePublic />} />
            <Route path="/teams/intake" element={<TeamIntakePublic />} />
            <Route path="/a/:token" element={<TeamIntakePublic />} />
            <Route path="/boards/present/:aliasId" element={<BoardPresent />} />
            <Route path="/boards/:aliasId" element={<BoardPage />} />
            <Route element={<PublicSessionProviderLayout />}>
              <Route
                path="/schedule-response/:token"
                element={<ScheduleResponsePublic />}
              />
              <Route path="/invite" element={<InviteAccept />} />
            </Route>
            <Route
              path="*"
              element={<LeaveToOperatorApp onLeave={onLeaveToOperatorApp} />}
            />
          </Routes>
        </Suspense>
      </ErrorBoundary>
    </ToastProvider>
  </BrowserRouter>
);

export default PublicApp;
