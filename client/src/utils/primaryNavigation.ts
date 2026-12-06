import type { PlatformCapabilities } from "./platformCapabilities";

export type PrimaryDestinationId = "home" | "plans" | "songs" | "schedule" | "more";

export type PrimaryNavigationAccess = {
  loginState?: string | null;
  sessionKind?: string | null;
  canViewServices?: boolean;
};

export type PrimaryDestination = {
  id: PrimaryDestinationId;
  label: string;
  path: string;
};

const DESTINATIONS: readonly PrimaryDestination[] = [
  { id: "home", label: "Home", path: "/home" },
  { id: "plans", label: "Plans", path: "/teams-and-services/plans" },
  { id: "songs", label: "Songs", path: "/song-library" },
  { id: "schedule", label: "Schedule", path: "/my-schedule" },
  { id: "more", label: "More", path: "/more" },
];

const hasApplicationSession = (access: PrimaryNavigationAccess) =>
  access.loginState === "guest" ||
  (access.loginState === "success" &&
    (access.sessionKind === "human" || access.sessionKind === "workstation"));

export const getPrimaryNavigationDestinations = (
  access: PrimaryNavigationAccess,
  capabilities: PlatformCapabilities,
): PrimaryDestination[] => {
  if (!hasApplicationSession(access)) return [];

  return DESTINATIONS.filter((destination) => {
    if (destination.id === "plans") {
      return access.sessionKind === "human" &&
        Boolean(access.canViewServices) &&
        capabilities.servicePlans;
    }
    if (destination.id === "songs") return capabilities.songLibrary;
    if (destination.id === "schedule") {
      return access.loginState === "success" &&
        access.sessionKind === "human" &&
        capabilities.scheduling;
    }
    return true;
  });
};

export const getActivePrimaryDestination = (
  pathname: string,
): PrimaryDestinationId => {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/home") return "home";
  if (path === "/song-library" || path.startsWith("/song-library/")) return "songs";
  if (path === "/my-schedule" || path.startsWith("/my-schedule/")) return "schedule";
  if (path === "/teams-and-services/plans" || path.startsWith("/teams-and-services/plans/")) {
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
