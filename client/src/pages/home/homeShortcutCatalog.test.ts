import { getDefaultControllerProfiles } from "../../utils/controllerProfiles";
import { resolvePlatformCapabilities } from "../../utils/platformCapabilities";
import type { NavigationAccessContext } from "../../utils/navigationEligibility";
import {
  getHomeShortcutCatalog,
  getRecommendedHomeShortcutIds,
} from "./homeShortcutCatalog";

const web = resolvePlatformCapabilities("mobile-browser");
const desktop = resolvePlatformCapabilities("desktop-browser");
const profiles = getDefaultControllerProfiles();
const PERSONAL_HOME_DEFAULTS = [
  "resources",
  "administration",
  "teams-and-services",
  "service-workspace",
  "service-viewer",
  "my-schedule",
];

const catalogFor = (context: NavigationAccessContext, ready = true) => getHomeShortcutCatalog(context, web, {
  controllerProfiles: profiles,
  controllerProfilesReady: ready,
});

describe("Home shortcut catalog", () => {
  it("uses the requested six-item Home order for an administrator", () => {
    const context: NavigationAccessContext = {
      loginState: "success",
      sessionKind: "human",
      role: "admin",
      access: "full",
      controllerAccess: "full",
      canViewTeams: true,
      canViewServices: true,
      permissions: { teams: "edit", services: "edit" },
    };
    const catalog = catalogFor(context);
    expect(getRecommendedHomeShortcutIds(context, catalog)).toEqual(PERSONAL_HOME_DEFAULTS);
  });

  it("uses the existing shortcut IDs for distinct Teams, Services, and Scheduling destinations", () => {
    const context: NavigationAccessContext = {
      loginState: "success",
      sessionKind: "human",
      role: "admin",
      access: "full",
      controllerAccess: "full",
      canViewTeams: true,
      canViewServices: true,
      permissions: { teams: "edit", services: "edit" },
    };
    const catalog = catalogFor(context);
    const destinations = catalog.filter((entry) =>
      ["teams-and-services", "service-plans", "manage-schedules"].includes(entry.id),
    );

    expect(destinations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "teams-and-services",
        title: "Teams",
        to: "/teams-and-services/members",
        description: "Manage teams, members, positions and responsibilities.",
      }),
      expect.objectContaining({
        id: "service-plans",
        title: "Services",
        to: "/teams-and-services/services",
        description: "Manage services and prepare service plans.",
      }),
      expect.objectContaining({
        id: "manage-schedules",
        title: "Scheduling",
        to: "/teams-and-services/schedules",
        description: "Manage volunteer schedules, forms and messages.",
      }),
    ]));
    expect(destinations.every((entry) => entry.includeInQuickAccess && entry.includeInMore && entry.includeInPrimaryNavigation)).toBe(true);
    expect(new Set(catalog.map((entry) => entry.id)).size).toBe(catalog.length);
    expect(catalog.some((entry) => entry.id === "my-teams" && entry.to === "/teams-and-services/groups")).toBe(true);
    expect(catalog.some((entry) => entry.id === "my-schedule" && entry.to === "/my-schedule")).toBe(true);
  });

  it("evaluates Teams, Services, and Scheduling access independently", () => {
    const baseContext: NavigationAccessContext = {
      loginState: "success",
      sessionKind: "human",
      role: "member",
      access: "full",
      controllerAccess: "full",
    };
    const teamsOnly = catalogFor({
      ...baseContext,
      canViewTeams: true,
      canViewServices: false,
      permissions: { teams: "view", services: "none" },
    });
    expect(teamsOnly.some((entry) => entry.id === "teams-and-services")).toBe(true);
    expect(teamsOnly.some((entry) => entry.id === "service-plans")).toBe(false);
    expect(teamsOnly.some((entry) => entry.id === "manage-schedules")).toBe(false);

    const servicesOnly = catalogFor({
      ...baseContext,
      canViewTeams: false,
      canViewServices: true,
      permissions: { teams: "none", services: "view" },
    });
    expect(servicesOnly.some((entry) => entry.id === "teams-and-services")).toBe(false);
    expect(servicesOnly.some((entry) => entry.id === "service-plans")).toBe(true);
    expect(servicesOnly.some((entry) => entry.id === "manage-schedules")).toBe(false);
    expect(servicesOnly.some((entry) => entry.id === "my-teams")).toBe(true);

    const teamManager = catalogFor({
      ...baseContext,
      canViewTeams: true,
      canViewServices: false,
      permissions: { teams: "edit", services: "none" },
    });
    expect(teamManager.some((entry) => entry.id === "teams-and-services")).toBe(true);
    expect(teamManager.some((entry) => entry.id === "manage-schedules")).toBe(true);
    expect(teamManager.some((entry) => entry.id === "service-plans")).toBe(false);

    const withoutTeamManagement = getHomeShortcutCatalog({
      ...baseContext,
      canViewTeams: true,
      canViewServices: true,
      permissions: { teams: "edit", services: "view" },
    }, { ...web, teamManagement: false });
    expect(withoutTeamManagement.some((entry) => entry.id === "teams-and-services")).toBe(false);
    expect(withoutTeamManagement.some((entry) => entry.id === "manage-schedules")).toBe(false);
    expect(withoutTeamManagement.some((entry) => entry.id === "service-plans")).toBe(true);

    const withoutServicePlans = getHomeShortcutCatalog({
      ...baseContext,
      canViewTeams: true,
      canViewServices: true,
      permissions: { teams: "edit", services: "view" },
    }, { ...web, servicePlans: false });
    expect(withoutServicePlans.some((entry) => entry.id === "teams-and-services")).toBe(true);
    expect(withoutServicePlans.some((entry) => entry.id === "manage-schedules")).toBe(true);
    expect(withoutServicePlans.some((entry) => entry.id === "service-plans")).toBe(false);
  });

  it("filters the requested defaults by service-planner and presentation permissions", () => {
    const servicePlanner: NavigationAccessContext = {
      loginState: "success",
      sessionKind: "human",
      role: "member",
      access: "full",
      controllerAccess: "full",
      canViewTeams: true,
      canViewServices: true,
      permissions: { teams: "view", services: "edit" },
    };
    const plannerCatalog = catalogFor(servicePlanner);
    const plannerEligible = new Set(plannerCatalog.map((entry) => entry.id));
    expect(getRecommendedHomeShortcutIds(servicePlanner, plannerCatalog)).toEqual(
      PERSONAL_HOME_DEFAULTS.filter((id) => plannerEligible.has(id)),
    );

    const operator: NavigationAccessContext = {
      ...servicePlanner,
      permissions: { teams: "view", services: "view" },
    };
    const operatorCatalog = catalogFor(operator);
    const operatorEligible = new Set(operatorCatalog.map((entry) => entry.id));
    expect(getRecommendedHomeShortcutIds(operator, operatorCatalog)).toEqual(
      PERSONAL_HOME_DEFAULTS.filter((id) => operatorEligible.has(id)),
    );
  });

  it("filters the requested defaults for music, volunteer, and team-leader permissions", () => {
    const music: NavigationAccessContext = {
      loginState: "success",
      sessionKind: "human",
      role: "member",
      access: "music",
      controllerAccess: "music",
      canViewTeams: false,
      canViewServices: true,
      permissions: { teams: "none", services: "view" },
    };
    const musicCatalog = catalogFor(music);
    const musicEligible = new Set(musicCatalog.map((entry) => entry.id));
    expect(getRecommendedHomeShortcutIds(music, musicCatalog)).toEqual(
      PERSONAL_HOME_DEFAULTS.filter((id) => musicEligible.has(id)),
    );
    expect(catalogFor(music).map((entry) => entry.id)).not.toContain("controller:overlay");

    const volunteer: NavigationAccessContext = {
      loginState: "success",
      sessionKind: "human",
      role: "volunteer",
      access: "none",
      controllerAccess: "none",
      canViewTeams: false,
      canViewServices: true,
      permissions: { teams: "none", services: "view" },
    };
    const volunteerCatalog = catalogFor(volunteer);
    const volunteerEligible = new Set(volunteerCatalog.map((entry) => entry.id));
    expect(getRecommendedHomeShortcutIds(volunteer, volunteerCatalog)).toEqual(
      PERSONAL_HOME_DEFAULTS.filter((id) => volunteerEligible.has(id)),
    );

    const leader: NavigationAccessContext = {
      ...volunteer,
      access: "full",
      controllerAccess: "full",
      canViewTeams: true,
      permissions: { teams: "edit", services: "view" },
    };
    const leaderCatalog = catalogFor(leader);
    const leaderEligible = new Set(leaderCatalog.map((entry) => entry.id));
    expect(getRecommendedHomeShortcutIds(leader, leaderCatalog)).toEqual(
      PERSONAL_HOME_DEFAULTS.filter((id) => leaderEligible.has(id)),
    );
  });

  it("uses configured workstation order, retains custom controller names, and excludes cross-church registry data", () => {
    const workstation: NavigationAccessContext = {
      loginState: "success",
      sessionKind: "workstation",
      role: "admin",
      access: "full",
      controllerAccess: "full",
      canViewTeams: true,
      canViewServices: true,
    };
    const configuredProfiles = [
      { ...profiles[0], id: "aux-room", type: "aux-presentation" as const, name: "Studio displays", order: 0 },
      { ...profiles[1], name: "Overlay station", order: 1 },
    ];
    const catalog = getHomeShortcutCatalog(workstation, desktop, { controllerProfiles: configuredProfiles, controllerProfilesReady: true });
    expect(catalog.find((entry) => entry.id === "controller:aux-room")).toMatchObject({ title: "Studio displays" });
    expect(getRecommendedHomeShortcutIds(workstation, catalog)).toEqual(["controller:overlay", "controller:aux-room"]);
    expect(getHomeShortcutCatalog(workstation, desktop, { controllerProfiles: configuredProfiles, controllerProfilesReady: false })
      .some((entry) => entry.id.startsWith("controller:"))).toBe(false);
  });

  it("uses only eligible demo destinations and lets users explicitly choose primary-navigation entries", () => {
    const demo: NavigationAccessContext = { loginState: "guest", sessionKind: null, access: "full", controllerAccess: "full" };
    const catalog = catalogFor(demo);
    const recommendations = getRecommendedHomeShortcutIds(demo, catalog);
    const eligibleIds = new Set(catalog.map((entry) => entry.id));
    expect(recommendations.every((id) => eligibleIds.has(id))).toBe(true);
    expect(recommendations.some((id) => ["home", "more", "service-plans", "song-library", "my-schedule"].includes(id))).toBe(false);
    expect(catalog.some((entry) => entry.id === "home" && entry.includeInQuickAccess)).toBe(true);
  });
});
