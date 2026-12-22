import { isNavigationPathEligible } from "./navigationEligibility";
import { resolvePlatformCapabilities } from "./platformCapabilities";
import { isRouteAllowedForSession } from "./sessionRouteAccess";

const web = resolvePlatformCapabilities("mobile-browser");

describe("shared navigation eligibility", () => {
  it("keeps service-only and teams-only destinations within their page access", () => {
    const servicesOnly = {
      loginState: "success",
      sessionKind: "human",
      role: "member",
      access: "none",
      permissions: { teams: "none", services: "view" },
      canViewTeams: false,
      canViewServices: true,
    } as const;
    expect(isNavigationPathEligible("/teams-and-services/services", servicesOnly, web)).toBe(true);
    expect(isNavigationPathEligible("/current-service/view", servicesOnly, web)).toBe(true);
    expect(isNavigationPathEligible("/current-service", servicesOnly, web)).toBe(false);
    expect(isNavigationPathEligible("/resources", servicesOnly, web)).toBe(false);

    const teamsOnly = {
      ...servicesOnly,
      permissions: { teams: "view", services: "none" },
      canViewTeams: true,
      canViewServices: false,
    } as const;
    expect(isNavigationPathEligible("/teams-and-services", teamsOnly, web)).toBe(true);
    expect(isNavigationPathEligible("/current-service", teamsOnly, web)).toBe(true);
    expect(isNavigationPathEligible("/current-service/view", teamsOnly, web)).toBe(false);
  });

  it("matches administrator, read-only, and music-only controller access", () => {
    const administrator = {
      loginState: "success",
      sessionKind: "human",
      role: "admin",
      access: "full",
      controllerAccess: "full",
      permissions: { teams: "edit", services: "edit" },
      canViewTeams: true,
      canViewServices: true,
    } as const;
    expect(isNavigationPathEligible("/account", administrator, web)).toBe(true);
    expect(isNavigationPathEligible("/resources", administrator, web)).toBe(true);
    expect(isNavigationPathEligible("/boards/controller", administrator, web)).toBe(true);

    const readOnly = { ...administrator, role: "member", access: "view", controllerAccess: "view" } as const;
    expect(isNavigationPathEligible("/controller", readOnly, web)).toBe(true);
    expect(isNavigationPathEligible("/credits-editor", readOnly, web)).toBe(true);
    expect(isNavigationPathEligible("/resources", readOnly, web)).toBe(true);
    expect(isNavigationPathEligible("/boards/controller", readOnly, web)).toBe(false);

    const musicOnly = { ...administrator, role: "member", access: "music", controllerAccess: "music" } as const;
    expect(isNavigationPathEligible("/controller", musicOnly, web)).toBe(true);
    expect(isNavigationPathEligible("/song-library", musicOnly, web)).toBe(true);
    expect(isNavigationPathEligible("/overlay-controller", musicOnly, web)).toBe(false);
    expect(isNavigationPathEligible("/aux-controller/aux-stage", musicOnly, web)).toBe(false);
    expect(isNavigationPathEligible("/credits-editor", musicOnly, web)).toBe(false);
  });

  it("keeps workstations on their service viewer flow and guests on demo routes", () => {
    const workstation = {
      loginState: "success",
      sessionKind: "workstation",
      role: "member",
      access: "none",
      permissions: { teams: "none", services: "view" },
      canViewTeams: false,
      canViewServices: true,
    } as const;
    expect(isNavigationPathEligible("/current-service/view", workstation, web)).toBe(true);
    expect(isNavigationPathEligible("/current-service", workstation, web)).toBe(false);
    expect(isNavigationPathEligible("/my-schedule", workstation, web)).toBe(false);
    expect(isNavigationPathEligible("/account", { ...workstation, role: "admin" }, web)).toBe(false);

    const guest = { loginState: "guest", sessionKind: null, access: "none" } as const;
    expect(isNavigationPathEligible("/song-library", guest, web)).toBe(true);
    expect(isNavigationPathEligible("/support", guest, web)).toBe(true);
    expect(isNavigationPathEligible("/resources", guest, web)).toBe(false);
    expect(isNavigationPathEligible("/teams-and-services", guest, web)).toBe(false);
  });

  it("combines route authorization and platform capability checks without changing route policy", () => {
    const viewOnly = {
      loginState: "success",
      sessionKind: "human",
      role: "member",
      access: "view",
      controllerAccess: "view",
      permissions: { teams: "none", services: "none" },
      canViewTeams: false,
      canViewServices: false,
    } as const;
    expect(isRouteAllowedForSession("/boards/controller", viewOnly)).toBe(false);
    expect(isNavigationPathEligible("/boards/controller", viewOnly, web)).toBe(false);

    const withoutResources = { ...web, resourceManagement: false };
    expect(isNavigationPathEligible("/resources", {
      loginState: "success",
      sessionKind: "human",
      role: "admin",
      access: "full",
      controllerAccess: "full",
    }, withoutResources)).toBe(false);
    expect(isNavigationPathEligible("/projector", {
      loginState: "success",
      sessionKind: "human",
      access: "full",
      controllerAccess: "full",
    }, resolvePlatformCapabilities("capacitor"))).toBe(false);
  });
});
