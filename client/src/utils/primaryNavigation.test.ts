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
      .toEqual(["home", "plans", "songs", "schedule", "more"]);
    expect(getPrimaryNavigationDestinations({ loginState: "success", sessionKind: "human", access: "full", permissions: { teams: "view", services: "view" }, canViewServices: true }, web).find(({ id }) => id === "schedule"))
      .toMatchObject({ label: "My Schedule", path: "/my-schedule" });
    expect(getPrimaryNavigationDestinations({ loginState: "success", sessionKind: "human", access: "full", permissions: { teams: "view", services: "none" }, canViewServices: false }, web).map(({ id }) => id))
      .toEqual(["home", "songs", "schedule", "more"]);
  });

  it("keeps guests and workstations within their available workflows", () => {
    expect(getPrimaryNavigationDestinations({ loginState: "guest", sessionKind: null, canViewServices: false }, web).map(({ id }) => id))
      .toEqual(["home", "songs", "more"]);
    expect(getPrimaryNavigationDestinations({ loginState: "success", sessionKind: "workstation", canViewServices: true }, web).map(({ id }) => id))
      .toEqual(["home", "songs", "more"]);
    expect(getPrimaryNavigationDestinations({ loginState: "success", sessionKind: "display" }, web)).toEqual([]);
  });

  it("removes destinations when the platform does not provide them", () => {
    const native = resolvePlatformCapabilities("capacitor");
    expect(getPrimaryNavigationDestinations({ loginState: "success", sessionKind: "human", access: "full", permissions: { teams: "view", services: "view" }, canViewServices: true }, native).map(({ id }) => id))
      .toEqual(["home", "plans", "songs", "schedule", "more"]);
  });

  it("maps nested routes to the expected active destination and excludes focused surfaces", () => {
    expect(getActivePrimaryDestination("/teams-and-services/plans")).toBe("plans");
    expect(getActivePrimaryDestination("/teams-and-services/plans/templates")).toBe("plans");
    expect(getActivePrimaryDestination("/my-schedule/blockouts")).toBe("schedule");
    expect(isPrimaryNavigationRoute("/song-library")).toBe(true);
    expect(isPrimaryNavigationRoute("/song-library/create")).toBe(false);
    expect(isPrimaryNavigationRoute("/controller")).toBe(false);
    expect(isPrimaryNavigationRoute("/projector-full")).toBe(false);
    expect(isPrimaryNavigationRoute("/services/public-share")).toBe(false);
    expect(isPrimaryNavigationRoute("/login")).toBe(false);
  });
});
