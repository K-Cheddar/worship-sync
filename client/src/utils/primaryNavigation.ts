import type { PlatformCapabilities } from "./platformCapabilities";
import { isNavigationPathEligible, type NavigationAccessContext } from "./navigationEligibility";
import type { LucideIcon } from "lucide-react";
import {
  getHomeShortcutCatalog,
  getHomeShortcutTitle,
  type HomeShortcutCatalogEntry,
} from "../pages/home/homeShortcutCatalog";

export type PrimaryDestinationId = string;

export type PrimaryNavigationAccess = NavigationAccessContext;

export type PrimaryDestination = {
  id: string;
  label: string;
  path: string;
  icon?: LucideIcon;
  accessibleLabel?: string;
  pending?: boolean;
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

const DEFAULT_NAVIGATION_IDS = ["service-plans", "song-library", "my-schedule"];
const COMPACT_LABELS: Record<string, string> = {
  "service-plans": "Services",
  "song-library": "Songs",
  "my-schedule": "My Schedule",
  "service-workspace": "Workspace",
  "service-viewer": "Viewer",
  administration: "Admin",
  "teams-and-services": "Teams",
  "manage-schedules": "Scheduling",
  "my-teams": "My Teams",
};

const destinationForEntry = (entry: HomeShortcutCatalogEntry): PrimaryDestination => {
  const fullLabel = getHomeShortcutTitle(entry);
  const compactLabel = COMPACT_LABELS[entry.id] ?? fullLabel;
  return {
  id: entry.id,
  label: compactLabel.length > 16 ? `${compactLabel.slice(0, 13).trimEnd()}…` : compactLabel,
  accessibleLabel: fullLabel,
  path: entry.to,
  icon: entry.icon,
  ...(entry.id === "service-plans" ? { activePaths: ["/teams-and-services/plans"] } : {}),
  };
};

export const getPrimaryNavigationDestinations = (
  access: PrimaryNavigationAccess,
  capabilities: PlatformCapabilities,
  catalog: readonly HomeShortcutCatalogEntry[] = getHomeShortcutCatalog(access, capabilities),
  selectedIds?: readonly string[],
  controllerProfilesReady = true,
): PrimaryDestination[] => {
  if (!isNavigationPathEligible("/home", access, capabilities) || !isNavigationPathEligible("/more", access, capabilities)) return [];
  const eligibleEntries = catalog.filter((entry) =>
    entry.includeInPrimaryNavigation && isNavigationPathEligible(entry.to, access, capabilities),
  );
  const entriesById = new Map(eligibleEntries.map((entry) => [entry.id, entry]));
  const middleIds = selectedIds ?? DEFAULT_NAVIGATION_IDS.filter((id) => entriesById.has(id));
  const middle = middleIds.flatMap((id) => {
    const entry = entriesById.get(id);
    if (entry) return [destinationForEntry(entry)];
    if (id.startsWith("controller:") && !controllerProfilesReady) {
      return [{ id, label: "Loading", accessibleLabel: "Loading saved destination", path: "", pending: true }];
    }
    return [];
  });
  return [
    { id: "home", label: "Home", path: "/home" },
    ...middle,
    { id: "more", label: "More", path: "/more" },
  ];
};

export const getRecommendedPrimaryNavigationIds = (
  access: PrimaryNavigationAccess,
  capabilities: PlatformCapabilities,
  catalog?: readonly HomeShortcutCatalogEntry[],
) => getPrimaryNavigationDestinations(access, capabilities, catalog)
  .slice(1, -1)
  .map((destination) => destination.id);

export const getActivePrimaryDestination = (
  pathname: string,
  destinations: readonly PrimaryDestination[] = [],
): PrimaryDestinationId => {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/home") return "home";
  if (destinations.length) {
    return destinations.find((destination) =>
      [destination.path, ...(destination.activePaths ?? [])].some((base) =>
        path === base || path.startsWith(`${base}/`),
      ),
    )?.id ?? "more";
  }
  if (path === "/home") return "home";
  if (path === "/song-library" || path.startsWith("/song-library/")) return "song-library";
  if (path === "/my-schedule" || path.startsWith("/my-schedule/")) return "my-schedule";
  if (path === "/teams-and-services/services" || path.startsWith("/teams-and-services/services/") || path === "/teams-and-services/plans" || path.startsWith("/teams-and-services/plans/")) return "service-plans";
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
