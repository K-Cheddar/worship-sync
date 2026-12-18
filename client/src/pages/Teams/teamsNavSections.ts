import {
  Award,
  CalendarDays,
  CalendarRange,
  ClipboardList,
  ContactRound,
  GraduationCap,
  Home,
  LayoutTemplate,
  Mic2,
  MessageSquareText,
  Settings2,
  ShieldCheck,
  UserRoundCog,
  Users,
} from "lucide-react";
import type { FunctionComponent, SVGProps } from "react";

export type TeamsNavDomain = "teams" | "services";

export type TeamsNavSection = {
  path: string;
  routePath: string;
  label: string;
  description: string;
  icon: FunctionComponent<SVGProps<SVGSVGElement>>;
  domain: TeamsNavDomain;
};

export const teamsNavSections: TeamsNavSection[] = [
  {
    path: "/teams-and-services/schedules",
    routePath: "schedules",
    label: "Schedules",
    description: "Assign people to services by position.",
    icon: CalendarDays,
    domain: "teams",
  },
  {
    path: "/teams-and-services/members",
    routePath: "members",
    label: "Members",
    description: "Keep roster details and availability current.",
    icon: ContactRound,
    domain: "teams",
  },
  {
    path: "/teams-and-services/positions",
    routePath: "positions",
    label: "Positions",
    description: "Define roles and position requirements.",
    icon: UserRoundCog,
    domain: "teams",
  },
  {
    path: "/teams-and-services/groups",
    routePath: "groups",
    label: "Teams",
    description: "Organize members into scheduling teams.",
    icon: Users,
    domain: "teams",
  },
  {
    path: "/teams-and-services/leadership",
    routePath: "leadership",
    label: "Leadership",
    description: "Review and assign team leaders.",
    icon: ShieldCheck,
    domain: "teams",
  },
  {
    path: "/teams-and-services/roles",
    routePath: "roles",
    label: "Team roles",
    description: "Define team roles for members.",
    icon: Award,
    domain: "teams",
  },
  {
    path: "/teams-and-services/qualifications",
    routePath: "qualifications",
    label: "Qualifications",
    description: "Define qualification areas and levels.",
    icon: GraduationCap,
    domain: "teams",
  },
  {
    path: "/teams-and-services/forms",
    routePath: "forms",
    label: "Forms",
    description: "Share intake forms and review submissions.",
    icon: ClipboardList,
    domain: "teams",
  },
  {
    path: "/teams-and-services/messages",
    routePath: "messages",
    label: "Messages",
    description: "Write volunteer texts and review message history.",
    icon: MessageSquareText,
    domain: "teams",
  },
];

/**
 * Services shares this same page/sidebar shell as a second "domain" (see
 * TeamsSidebarNav's Teams/Services switcher) — scheduling always happens for
 * a specific service, so keeping them together makes it easy to move between
 * "who's assigned" and "what's happening" for the same service.
 */
export const servicesNavSections: TeamsNavSection[] = [
  {
    path: "/teams-and-services/services",
    routePath: "services",
    label: "Services",
    description: "Open a dated service workspace and build its plan.",
    icon: CalendarRange,
    domain: "services",
  },
  {
    path: "/teams-and-services/templates",
    routePath: "templates",
    label: "Templates",
    description: "Build reusable orders of service to start plans from.",
    icon: LayoutTemplate,
    domain: "services",
  },
  {
    path: "/teams-and-services/microphones",
    routePath: "microphones",
    label: "Equipment",
    description: "Manage microphones, IEMs, and other service equipment.",
    icon: Mic2,
    domain: "services",
  },
  {
    path: "/teams-and-services/service-setup",
    routePath: "service-setup",
    label: "Service setup",
    description: "Manage service times and required positions.",
    icon: Settings2,
    domain: "services",
  },
];

const allTeamsNavSections = [...teamsNavSections, ...servicesNavSections];

export type TeamsNavCapabilities = {
  hasTeamsWorkspaceAccess: boolean;
  hasBroadTeamsReadAccess: boolean;
  canViewServices: boolean;
  canManageTeamAvailability?: boolean;
  canManageTeamLeadership?: boolean;
  scheduleReadOnly?: boolean;
};

/** One permission model for both navigation layouts and nested route guards. */
export const getAvailableTeamsNavSections = ({
  hasTeamsWorkspaceAccess,
  hasBroadTeamsReadAccess,
  canViewServices,
  canManageTeamAvailability = false,
  canManageTeamLeadership = false,
  scheduleReadOnly = false,
}: TeamsNavCapabilities): TeamsNavSection[] => {
  if (!hasTeamsWorkspaceAccess && !canViewServices) return [];

  if (scheduleReadOnly) {
    return [
      ...(hasTeamsWorkspaceAccess ? [teamsNavSections[0]] : []),
      ...(canViewServices ? servicesNavSections : []),
    ];
  }

  const availableTeamsSections = hasTeamsWorkspaceAccess
    ? teamsNavSections
        .filter((section) => section.routePath !== "leadership" || canManageTeamLeadership)
        .filter((section) =>
          hasBroadTeamsReadAccess ||
          ((section.routePath !== "messages" && section.routePath !== "forms") ||
            canManageTeamAvailability),
        )
        .map((section) =>
          section.routePath === "forms" &&
          !hasBroadTeamsReadAccess &&
          canManageTeamAvailability
            ? {
                ...section,
                label: "Availability",
                description: "Collect service-date availability from your team.",
              }
            : section,
        )
    : [];
  return [
    ...availableTeamsSections,
    ...(canViewServices ? servicesNavSections : []),
  ];
};

export const isTeamsNavPathAvailable = (
  pathname: string,
  availableSections: TeamsNavSection[],
) =>
  availableSections.some(
    (section) =>
      pathname === section.path || pathname.startsWith(`${section.path}/`),
  );

export const getFirstAvailableTeamsNavPath = (
  availableSections: TeamsNavSection[],
) => availableSections[0]?.path ?? teamsNavSections[0].path;

export const getActiveTeamsNavSection = (pathname: string) =>
  allTeamsNavSections.find(
    (section) =>
      pathname === section.path || pathname.startsWith(`${section.path}/`),
  ) || teamsNavSections[0];

/** Which domain's subsections the sidebar should show — defaults to "teams"
 * (e.g. at the bare /teams-and-services root, which redirects into the Teams
 * domain). */
export const getActiveDomain = (pathname: string): TeamsNavDomain =>
  getActiveTeamsNavSection(pathname)?.domain || "teams";

export const homeNavSection: TeamsNavSection = {
  path: "/home",
  routePath: "home",
  label: "Home",
  description: "Open Home.",
  icon: Home,
  domain: "teams",
};

/** Presentation groups do not change the existing permission domains. */
export const teamsNavGroups = [
  { label: "Services", icon: CalendarRange, routes: ["services", "templates", "microphones", "service-setup"] },
  { label: "Scheduling", icon: CalendarDays, routes: ["schedules", "forms", "messages"] },
  { label: "Teams", icon: Users, routes: ["groups", "members", "positions", "roles", "qualifications", "leadership"] },
];

export const matchesTeamsNavPath = (pathname: string, path: string) =>
  pathname === path || pathname.startsWith(`${path}/`);

export const getAvailableTeamsNavGroups = (availableSections: TeamsNavSection[]) =>
  teamsNavGroups.map((group) => ({
    ...group,
    sections: group.routes.flatMap((route) => {
      const section = availableSections.find((item) => item.routePath === route);
      return section ? [section] : [];
    }),
  })).filter((group) => group.sections.length > 0);
