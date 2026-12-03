import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import {
  getPlatformCapabilities,
  getPlatformRouteFallback,
  getRequiredCapabilityForPath,
} from "../../utils/platformCapabilities";

type PlatformCapabilityRouteGuardProps = {
  children: ReactNode;
};

const PlatformCapabilityRouteGuard = ({
  children,
}: PlatformCapabilityRouteGuardProps) => {
  const location = useLocation();
  const capability = getRequiredCapabilityForPath(location.pathname);
  const capabilities = getPlatformCapabilities();

  if (!capability || capabilities[capability]) return <>{children}</>;

  const fallback = getPlatformRouteFallback(location.pathname);
  const message =
    fallback === "/song-library"
      ? "Presentation controls aren't available in the mobile app. You can still browse and edit songs here."
      : "That feature isn't available in the mobile app. Use Home to open supported service and management tools.";

  return (
    <Navigate
      to={fallback}
      replace
      state={{
        platformFeatureUnavailable: {
          feature: capability,
          message,
        },
      }}
    />
  );
};

export default PlatformCapabilityRouteGuard;
