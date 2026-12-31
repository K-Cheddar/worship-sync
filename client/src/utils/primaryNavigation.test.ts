import { resolvePlatformCapabilities } from "./platformCapabilities";
import {
  getActivePrimaryDestination,
  getPrimaryNavigationDestinations,
  isPrimaryNavigationRoute,
} from "./primaryNavigation";

const web = resolvePlatformCapabilities("mobile-browser");

describe("primary navigation destinations", () => {
  it("shows only supported, permission-aware destinations for a human account", () => {
    expect(getPrimaryNavigationDestinations({ loginState: "success", sessionKind: "human", access: "full", permissions: { teams: "view", services: "view" }, canViewServices: true }, web).map(({ id }) => id))
      .toEqual(["home", "service-plans", "song-library", "my-schedule", "more"]);
    expect(getPrimaryNavigationDestinations({ loginState: "success", sessionKind: "human", access: "full", permissions: { teams: "view", services: "view" }, canViewServices: true }, web).find(({ id }) => id === "my-schedule"))
      .toMatchObject({ label: "My Schedule", path: "/my-schedule" });
    expect(getPrimaryNavigationDestinations({ loginState: "success", sessionKind: "human", access: "full", permissions: { teams: "view", services: "none" }, canViewServices: false }, web).map(({ id }) => id))
      .toEqual(["home", "song-library", "my-schedule", "more"]);
  });

  it("keeps guests and workstations within their available workflows", () => {
    expect(getPrimaryNavigationDestinations({ loginState: "guest", sessionKind: null, canViewServices: false }, web).map(({ id }) => id))
      .toEqual(["home", "song-library", "more"]);
    expect(getPrimaryNavigationDestinations({ loginState: "success", sessionKind: "workstation", canViewServices: true }, web).map(({ id }) => id))
      .toEqual(["home", "song-library", "more"]);
    expect(getPrimaryNavigationDestinations({ loginState: "success", sessionKind: "display" }, web)).toEqual([]);
  });

  it("removes destinations when the platform does not provide them", () => {
    const native = resolvePlatformCapabilities("capacitor");
    expect(getPrimaryNavigationDestinations({ loginState: "success", sessionKind: "human", access: "full", permissions: { teams: "view", services: "view" }, canViewServices: true }, native).map(({ id }) => id))
      .toEqual(["home", "service-plans", "song-library", "my-schedule", "more"]);
  });

  it("keeps Home and More fixed while allowing an empty or customized eligible middle selection", () => {
    const access = {
      loginState: "success",
      sessionKind: "human",
      role: "admin",
      access: "full",
      controllerAccess: "full",
      permissions: { teams: "edit", services: "edit" },
      canViewTeams: true,
      canViewServices: true,
    } as const;
    expect(getPrimaryNavigationDestinations(access, web).map(({ id }) => id)).toEqual([
      "home", "service-plans", "song-library", "my-schedule", "more",
    ]);
    expect(getPrimaryNavigationDestinations(access, web, undefined, []).map(({ id }) => id))
      .toEqual(["home", "more"]);
    const custom = getPrimaryNavigationDestinations(access, web, undefined, ["resources", "manage-schedules"]);
    expect(custom.map(({ id }) => id)).toEqual(["home", "resources", "manage-schedules", "more"]);
    expect(getActivePrimaryDestination("/teams-and-services/schedules/availability", custom)).toBe("manage-schedules");
    expect(getActivePrimaryDestination("/home", custom)).toBe("home");
  });

  it("keeps shared section labels, direct paths, and active routes for the three management destinations", () => {
    const access = {
      loginState: "success",
      sessionKind: "human",
      role: "admin",
      access: "full",
      controllerAccess: "full",
      permissions: { teams: "edit", services: "edit" },
      canViewTeams: true,
      canViewServices: true,
    } as const;
    const destinations = getPrimaryNavigationDestinations(access, web, undefined, [
      "teams-and-services",
      "service-plans",
      "manage-schedules",
    ]);
    expect(destinations.slice(1, -1).map(({ label, accessibleLabel, path }) => ({ label, accessibleLabel, path }))).toEqual([
      { label: "Teams", accessibleLabel: "Teams", path: "/teams-and-services/members" },
      { label: "Services", accessibleLabel: "Services", path: "/teams-and-services/services" },
      { label: "Scheduling", accessibleLabel: "Scheduling", path: "/teams-and-services/schedules" },
    ]);
    expect(getActivePrimaryDestination("/teams-and-services/members", destinations)).toBe("teams-and-services");
    expect(getActivePrimaryDestination("/teams-and-services/templates", destinations)).toBe("service-plans");
    expect(getActivePrimaryDestination("/teams-and-services/messages", destinations)).toBe("manage-schedules");
    const teamsAndPersonal = getPrimaryNavigationDestinations(access, web, undefined, [
      "teams-and-services",
      "my-teams",
    ]);
    expect(getActivePrimaryDestination("/teams-and-services/groups", teamsAndPersonal)).toBe("my-teams");
  });

  it("does not let a saved but ineligible destination grant access", () => {
    const restricted = getPrimaryNavigationDestinations({
      loginState: "success",
      sessionKind: "human",
      role: "volunteer",
      access: "none",
      permissions: { teams: "none", services: "none" },
      canViewTeams: false,
      canViewServices: false,
    }, web, undefined, ["service-plans", "administration", "song-library"]);
    expect(restricted.map(({ id }) => id)).toEqual(["home", "more"]);
  });

  it("maps nested routes to the expected active destination and excludes focused surfaces", () => {
    expect(getActivePrimaryDestination("/teams-and-services/plans")).toBe("service-plans");
    expect(getActivePrimaryDestination("/teams-and-services/plans/templates")).toBe("service-plans");
    expect(getActivePrimaryDestination("/teams-and-services/groups")).toBe("my-teams");
    expect(getActivePrimaryDestination("/teams-and-services/positions")).toBe("teams-and-services");
    expect(getActivePrimaryDestination("/teams-and-services/forms/availability")).toBe("manage-schedules");
    expect(getActivePrimaryDestination("/my-schedule/blockouts")).toBe("my-schedule");
    expect(isPrimaryNavigationRoute("/song-library")).toBe(true);
    expect(isPrimaryNavigationRoute("/song-library/create")).toBe(false);
    expect(isPrimaryNavigationRoute("/controller")).toBe(false);
    expect(isPrimaryNavigationRoute("/projector-full")).toBe(false);
    expect(isPrimaryNavigationRoute("/services/public-share")).toBe(false);
    expect(isPrimaryNavigationRoute("/login")).toBe(false);
  });
});
