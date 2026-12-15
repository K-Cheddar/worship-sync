import type { PlatformCapabilities } from "./platformCapabilities";
import { isNavigationPathEligible, type NavigationAccessContext } from "./navigationEligibility";
import type { LucideIcon } from "lucide-react";

export type PrimaryDestinationId = "home" | "plans" | "songs" | "schedule" | "more";

export type PrimaryNavigationAccess = NavigationAccessContext;

export type PrimaryDestination = {
  id: string;
  label: string;
  path: string;
  icon?: LucideIcon;
  /** Additional route prefixes that select this item, such as grouped sections. */
  activePaths?: readonly string[];
};

export type ContextualPrimaryNavigation = {
  destinations: readonly PrimaryDestination[];
  /** Route used to select an item while a workspace route is pending. */
  activePath?: string;
  pendingPath?: string | null;
  onNavigate?: (path: string) => void;
};

const DESTINATIONS: readonly PrimaryDestination[] = [
  { id: "home", label: "Home", path: "/home" },
  { id: "plans", label: "Services", path: "/teams-and-services/services" },
  { id: "songs", label: "Songs", path: "/song-library" },
  { id: "schedule", label: "My Schedule", path: "/my-schedule" },
  { id: "more", label: "More", path: "/more" },
];

export const getPrimaryNavigationDestinations = (
  access: PrimaryNavigationAccess,
  capabilities: PlatformCapabilities,
): PrimaryDestination[] => {
  return DESTINATIONS.filter((destination) =>
    isNavigationPathEligible(destination.path, access, capabilities),
  );
};

export const getActivePrimaryDestination = (
  pathname: string,
): PrimaryDestinationId => {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/home") return "home";
  if (path === "/song-library" || path.startsWith("/song-library/")) return "songs";
  if (path === "/my-schedule" || path.startsWith("/my-schedule/")) return "schedule";
  if (
    path === "/teams-and-services/services" ||
    path.startsWith("/teams-and-services/services/") ||
    path === "/teams-and-services/plans" ||
    path.startsWith("/teams-and-services/plans/")
  ) {
    return "plans";
  }
  if (path === "/more") return "more";
  return "more";
};

/** Routes that use ordinary application chrome and can show the mobile bar. */
export const isPrimaryNavigationRoute = (pathname: string): boolean => {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (
    path === "/home" ||
    path === "/more" ||
    path === "/my-schedule" ||
    path === "/resources" ||
    path === "/account" ||
    path.startsWith("/account/") ||
    path === "/teams-and-services" ||
    path.startsWith("/teams-and-services/")
  ) {
    return true;
  }
  if (path === "/song-library") return true;
  if (path.startsWith("/song-library/")) {
    return path !== "/song-library/create";
  }
  return false;
};
