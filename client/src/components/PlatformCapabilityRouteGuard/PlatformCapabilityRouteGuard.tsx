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
  const message = capability === "displayOutputs"
    ? "This app can control presentations and remote display outputs, but it can't render dedicated display pages. Open this link in a browser or desktop app. Home lists supported controller tools."
    : fallback === "/song-library"
      ? "Presentation controls aren't available here. You can still browse songs in the Song Library."
      : "That feature isn't available here. Use Home to open the tools supported on this device.";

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
