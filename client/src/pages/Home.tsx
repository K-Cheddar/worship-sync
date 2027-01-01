import { useContext } from "react";
import { LayoutDashboard } from "lucide-react";
import { useLocation } from "react-router-dom";
import { GlobalInfoContext } from "../context/globalInfo";
import Button from "../components/Button/Button";
import PrimaryNavigation from "../components/PrimaryNavigation/PrimaryNavigation";
import WorshipSyncWordmark from "../assets/WorshipSyncWordmark.png";
import AppToolbar from "../components/AppToolbar/AppToolbar";
import { useAppInstallChrome } from "../hooks/useAppInstallChrome";
import { cn } from "../utils/cnHelper";
import PersonalizedHomeDashboard from "./home/PersonalizedHomeDashboard";
import { PRIMARY_NAVIGATION_CLEARANCE_CLASS } from "../components/PrimaryNavigation/primaryNavigationShell";

const Welcome = () => {
  const location = useLocation();
  const globalInfo = useContext(GlobalInfoContext);
  const isGuest = globalInfo?.loginState === "guest";
  const isLoggedIn = globalInfo?.loginState === "success";
  const { installMenuItems, installHelpDialogs } = useAppInstallChrome();
  const platformNotice = (
    location.state as
      | { platformFeatureUnavailable?: { message?: unknown } }
      | null
  )?.platformFeatureUnavailable?.message;
  const platformNoticeMessage =
    typeof platformNotice === "string" ? platformNotice : null;

  return (
    <main className={cn(
      "flex h-dvh min-h-0 flex-col bg-homepage-canvas text-white",
      "overflow-hidden",
      PRIMARY_NAVIGATION_CLEARANCE_CLASS,
    )}>
      <AppToolbar
        title="Home"
        icon={LayoutDashboard}
        extraMenuItems={installMenuItems}
        centerBrand={(
          <span role="img" aria-label="WorshipSync" className="pointer-events-none hidden select-none items-center gap-2 lg:flex">
            <img src={`${import.meta.env.BASE_URL}logo192.png`} alt="" className="h-6 w-auto object-contain" />
            <img src={WorshipSyncWordmark} alt="" className="h-4 w-auto object-contain" width={1204} height={94} />
          </span>
        )}
        actions={!isLoggedIn ? (
          <Button variant="tertiary" component="link" pendingNavigation pendingLabel="Sign in" to="/login" padding="px-4 py-1">
            Sign in
          </Button>
        ) : null}
      />

      <div
        data-testid="home-content"
        className="safe-area-home-content safe-area-home-content-with-nav mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col gap-4 overflow-y-auto overscroll-y-contain pt-3 lg:pt-5"
      >
        <PersonalizedHomeDashboard platformNoticeMessage={platformNoticeMessage} />
        {isGuest ? (
          <section className="w-full rounded-lg border border-orange-400/25 bg-orange-500/5 px-3 py-2.5" aria-labelledby="guest-demo-heading">
            <h2 id="guest-demo-heading" className="text-sm font-semibold text-white">Offline demo</h2>
            <p className="mt-1 text-xs text-gray-300">This offline demo uses sample content, not your church library. Sign in to access your church content, service plans, schedules, and team tools.</p>
          </section>
        ) : null}

      </div>

      <PrimaryNavigation />



      {installHelpDialogs}
    </main>
  );
};

export default Welcome;
