import type { LucideIcon } from "lucide-react";
import {
  CalendarClock,
  CalendarDays,
  CircleHelp,
  ExternalLink,
  Home as HomeIcon,
  Music2,
} from "lucide-react";
import type { EntityIcon } from "../../components/icons/iconTypes";
import type { ControllerProfile } from "../../utils/controllerProfiles";
import { getControllerNavigationItem } from "../../utils/controllerNavigation";
import { getControllerProfilesInNavigationOrder } from "../../utils/controllerProfiles";
import { PAGE_APPEARANCES } from "../pageAppearances";
import { hasControllerAccess } from "../../utils/accessTiers";
import {
  isNavigationPathEligible,
  type NavigationAccessContext,
} from "../../utils/navigationEligibility";
import {
  getPlatformCapabilities,
  type PlatformCapabilities,
} from "../../utils/platformCapabilities";

export type HomeShortcutGroup =
  | "service-preparation"
  | "presentation"
  | "teams"
  | "administration"
  | "music"
  | "primary"
  | "help";

export type HomeShortcutDefinition = {
  id: string;
  title: string;
  desktopTitle?: string;
  moreLabel?: string;
  to: string;
  icon: LucideIcon;
  iconColorClass: string;
  iconRef?: EntityIcon;
  description: string;
  group: HomeShortcutGroup;
  moreSection?: "Management" | "Personal and service tools" | "Controllers" | "Help and information";
  includeInQuickAccess: boolean;
  includeInMore: boolean;
  includeInPrimaryNavigation?: boolean;
};

const HOME_SHORTCUT_DEFINITIONS: readonly HomeShortcutDefinition[] = [
  {
    id: "service-workspace",
    title: "Current Service Workspace",
    desktopTitle: "Service Workspace",
    to: "/current-service",
    ...PAGE_APPEARANCES.serviceWorkspace,
    description: "Prepare and manage the service plan.",
    group: "service-preparation",
    moreSection: "Personal and service tools",
    includeInQuickAccess: true,
    includeInMore: true,
    includeInPrimaryNavigation: true,
  },
  {
    id: "service-viewer",
    title: "Current Service Viewer",
    desktopTitle: "Current Service",
    to: "/current-service/view",
    ...PAGE_APPEARANCES.currentServiceViewer,
    description: "Follow the current order of service.",
    group: "service-preparation",
    moreSection: "Personal and service tools",
    includeInQuickAccess: true,
    includeInMore: true,
    includeInPrimaryNavigation: true,
  },
  {
    id: "presentation-credits",
    title: "Credits Editor",
    to: "/credits-editor",
    ...PAGE_APPEARANCES.creditsEditor,
    description: "Prepare and run service credits.",
    group: "presentation",
    moreSection: "Controllers",
    includeInQuickAccess: true,
    includeInMore: true,
  },
  {
    id: "board-moderation",
    title: "Board moderation",
    to: "/boards/controller",
    ...PAGE_APPEARANCES.boardModeration,
    description: "Review and present audience posts.",
    group: "presentation",
    moreSection: "Controllers",
    includeInQuickAccess: true,
    includeInMore: true,
  },
  {
    id: "resources",
    title: "Resources",
    to: "/resources",
    ...PAGE_APPEARANCES.resources,
    description: "Access shared files and church resources.",
    group: "teams",
    moreSection: "Management",
    includeInQuickAccess: true,
    includeInMore: true,
    includeInPrimaryNavigation: true,
  },
  {
    id: "administration",
    title: "Administration",
    desktopTitle: "Administration",
    to: "/account",
    ...PAGE_APPEARANCES.churchAdministration,
    description: "Manage settings, devices, and access.",
    group: "administration",
    moreSection: "Management",
    includeInQuickAccess: true,
    includeInMore: true,
    includeInPrimaryNavigation: true,
  },
  {
    id: "teams-and-services",
    title: "Teams",
    to: "/teams-and-services/groups",
    ...PAGE_APPEARANCES.teamsAndServices,
    description: "Manage teams, members, positions and responsibilities.",
    group: "teams",
    moreSection: "Management",
    includeInQuickAccess: true,
    includeInMore: true,
    includeInPrimaryNavigation: true,
  },
  {
    id: "manage-schedules",
    title: "Scheduling",
    to: "/teams-and-services/schedules",
    icon: CalendarDays,
    iconColorClass: "text-blue-300",
    description: "Manage volunteer schedules, forms and messages.",
    group: "teams",
    includeInQuickAccess: true,
    moreSection: "Management",
    includeInMore: true,
    includeInPrimaryNavigation: true,
  },
  {
    id: "my-teams",
    title: "My Teams",
    desktopTitle: "My teams",
    to: "/teams-and-services/groups",
    ...PAGE_APPEARANCES.myTeams,
    description: "See your teams and responsibilities.",
    group: "teams",
    moreSection: "Personal and service tools",
    includeInQuickAccess: true,
    includeInMore: true,
    includeInPrimaryNavigation: true,
  },
  {
    id: "song-library",
    title: "Song Library",
    to: "/song-library",
    icon: Music2,
    iconColorClass: "text-cyan-300",
    description: "Browse songs. Editing depends on your access.",
    group: "music",
    includeInQuickAccess: true,
    moreSection: "Personal and service tools",
    includeInMore: true,
    includeInPrimaryNavigation: true,
  },
  {
    id: "create-song",
    title: "Create song",
    to: "/song-library/create",
    icon: Music2,
    iconColorClass: "text-cyan-300",
    description: "Add a song to the church library.",
    group: "music",
    moreSection: "Personal and service tools",
    includeInQuickAccess: true,
    includeInMore: true,
  },
  {
    id: "service-plans",
    title: "Services",
    desktopTitle: "Services",
    to: "/teams-and-services/services",
    icon: CalendarClock,
    iconColorClass: "text-blue-300",
    description: "Manage services and prepare service plans.",
    group: "service-preparation",
    moreSection: "Personal and service tools",
    includeInQuickAccess: true,
    includeInMore: true,
    includeInPrimaryNavigation: true,
  },
  {
    id: "my-schedule",
    title: "My Schedule",
    desktopTitle: "My schedule",
    to: "/my-schedule",
    ...PAGE_APPEARANCES.mySchedule,
    description: "View assignments and availability.",
    group: "teams",
    moreSection: "Personal and service tools",
    includeInQuickAccess: true,
    includeInMore: true,
    includeInPrimaryNavigation: true,
  },
  {
    id: "home",
    title: "Home",
    to: "/home",
    icon: HomeIcon,
    iconColorClass: "text-cyan-300",
    description: "Return to your Home dashboard.",
    group: "primary",
    includeInQuickAccess: true,
    includeInMore: false,
  },
  {
    id: "more",
    title: "More",
    to: "/more",
    icon: CircleHelp,
    iconColorClass: "text-cyan-300",
    description: "Open other tools and information.",
    group: "primary",
    includeInQuickAccess: true,
    includeInMore: false,
  },
  {
    id: "support",
    title: "Support",
    to: "/support",
    icon: CircleHelp,
    iconColorClass: "text-cyan-300",
    description: "Get help using WorshipSync.",
    group: "help",
    moreSection: "Help and information",
    includeInQuickAccess: false,
    includeInMore: true,
  },
  {
    id: "privacy",
    title: "Privacy policy",
    to: "/privacy",
    icon: ExternalLink,
    iconColorClass: "text-gray-300",
    description: "Read how WorshipSync handles information.",
    group: "help",
    moreSection: "Help and information",
    includeInQuickAccess: false,
    includeInMore: true,
  },
  {
    id: "terms",
    title: "Terms of service",
    to: "/terms",
    icon: ExternalLink,
    iconColorClass: "text-gray-300",
    description: "Review the WorshipSync service terms.",
    group: "help",
    moreSection: "Help and information",
    includeInQuickAccess: false,
    includeInMore: true,
  },
];

export const getHomeShortcutDefinition = (id: string): HomeShortcutDefinition | undefined =>
  HOME_SHORTCUT_DEFINITIONS.find((definition) => definition.id === id);

export const getHomeShortcutDefinitions = () => HOME_SHORTCUT_DEFINITIONS;

export type HomeShortcutCatalogOptions = {
  controllerProfiles?: readonly ControllerProfile[];
  controllerProfilesReady?: boolean;
};

export type HomeShortcutCatalogEntry = HomeShortcutDefinition & {
  controllerProfileId?: string;
  controllerProfileType?: ControllerProfile["type"];
};

const canManageSchedules = (context: NavigationAccessContext) =>
  context.role === "admin" ||
  context.permissions?.teams === "edit" ||
  Object.values(context.permissions?.teamScopes ?? {}).some((scope) => scope === "edit");

export const isHomeShortcutDefinitionEligible = (
  definition: Pick<HomeShortcutDefinition, "id" | "to">,
  context: NavigationAccessContext,
  capabilities: PlatformCapabilities = getPlatformCapabilities(),
) => {
  // Keep the main Teams shortcut's original broad roster permission boundary.
  // The Groups destination can also be reached by membership-derived access,
  // which is exposed separately as the My Teams shortcut.
  const accessPath = definition.id === "teams-and-services"
    ? "/teams-and-services/members"
    : definition.to;
  return isNavigationPathEligible(accessPath, context, capabilities) &&
    (definition.id !== "manage-schedules" || canManageSchedules(context));
};

export const getHomeShortcutCatalog = (
  context: NavigationAccessContext,
  capabilities: PlatformCapabilities = getPlatformCapabilities(),
  options: HomeShortcutCatalogOptions = {},
): HomeShortcutCatalogEntry[] => {
  const staticEntries = HOME_SHORTCUT_DEFINITIONS
    .filter((definition) => isHomeShortcutDefinitionEligible(definition, context, capabilities))
    .map((definition) => ({ ...definition }));
  const controllerAccess = context.controllerAccess ?? context.access;
  const controllerEntries = options.controllerProfilesReady === true &&
      hasControllerAccess(controllerAccess)
    ? getControllerProfilesInNavigationOrder([...(options.controllerProfiles ?? [])])
      .filter((profile) => profile.enabled)
      .filter((profile) => controllerAccess !== "music" || profile.id === "presentation")
      .map((profile) => {
        const item = getControllerNavigationItem(profile);
        return {
          id: `controller:${profile.id}`,
          title: item.title,
          to: item.to,
          icon: item.icon,
          iconColorClass: item.iconColorClass,
          iconRef: item.iconRef,
          description: item.description,
          group: "presentation" as const,
          moreSection: "Controllers" as const,
          includeInQuickAccess: true,
          includeInMore: true,
          includeInPrimaryNavigation: true,
          controllerProfileId: profile.id,
          controllerProfileType: profile.type,
        } satisfies HomeShortcutCatalogEntry;
      })
      .filter((entry) => isNavigationPathEligible(entry.to, context, capabilities))
    : [];

  return [...controllerEntries, ...staticEntries];
};

export const HOME_SHORTCUT_DEFAULT_LIMIT = 6;
export const HOME_WORKSTATION_SHORTCUT_DEFAULT_LIMIT = 4;
export const HOME_SHORTCUT_MAX_LIMIT = 8;
export const PRIMARY_NAVIGATION_MAX_CUSTOM_LIMIT = 3;

export const getRecommendedHomeShortcutIds = (
  context: NavigationAccessContext,
  catalog: readonly HomeShortcutCatalogEntry[],
): string[] => {
  const entriesById = new Map(catalog.map((entry) => [entry.id, entry]));
  const controllerEntries = catalog.filter((entry) => entry.controllerProfileId);
  let preferredIds: string[];

  if (context.sessionKind === "workstation") {
    preferredIds = [
      ...controllerEntries.map((entry) => entry.id),
    ];
  } else if (context.loginState === "guest") {
    preferredIds = ["song-library", "service-viewer", "my-teams", "resources"];
  } else {
    preferredIds = [
      "resources",
      "administration",
      "teams-and-services",
      "service-workspace",
      "service-viewer",
      "my-schedule",
    ];
  }

  // Users explicitly asked to keep My Schedule in the recommended Home set,
  // even though it also appears in primary navigation. Other primary routes
  // remain available for explicit selection from Customize.
  const primaryNavigationIds = new Set(["home", "more", "service-plans", "song-library"]);
  const candidates = preferredIds
    .filter((id, index) => preferredIds.indexOf(id) === index)
    .filter((id) => !primaryNavigationIds.has(id));
  const eligible = candidates.filter((id) => {
    const entry = entriesById.get(id);
    return Boolean(entry?.includeInQuickAccess);
  });

  if (context.sessionKind === "workstation") return eligible.slice(0, HOME_WORKSTATION_SHORTCUT_DEFAULT_LIMIT);

  return eligible.slice(0, HOME_SHORTCUT_DEFAULT_LIMIT);
};

export const getHomeShortcutTitle = (
  entry: HomeShortcutDefinition,
  surface: "desktop" | "quickAccess" | "more" = "quickAccess",
) => surface === "desktop"
  ? entry.desktopTitle ?? entry.title
  : surface === "more"
    ? entry.moreLabel ?? entry.title
    : entry.title;
