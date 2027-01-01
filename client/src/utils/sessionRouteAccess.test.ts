import {
  getAllowedRouteOrDefault,
  getDefaultRouteForSession,
  isRouteAllowedForSession,
} from "./sessionRouteAccess";
import * as platformCapabilities from "./platformCapabilities";

const mockGetPlatformCapabilities = jest.spyOn(
  platformCapabilities,
  "getPlatformCapabilities",
);

afterEach(() => {
  mockGetPlatformCapabilities.mockReturnValue(
    platformCapabilities.resolvePlatformCapabilities("desktop-browser"),
  );
});

describe("sessionRouteAccess", () => {
  it("allows native controller routes while keeping local display routes restricted", () => {
    mockGetPlatformCapabilities.mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("capacitor"),
    );
    const human = {
      sessionKind: "human" as const,
      loginState: "success" as const,
      access: "full" as const,
      permissions: { teams: "view" as const, services: "view" as const },
    };

    expect(isRouteAllowedForSession("/controller/outline", human)).toBe(true);
    expect(isRouteAllowedForSession("/projector", human)).toBe(false);
    expect(getAllowedRouteOrDefault("/controller/songs/create", human)).toBe(
      "/controller/songs/create",
    );
    expect(isRouteAllowedForSession("/song-library", human)).toBe(true);
    expect(isRouteAllowedForSession("/teams-and-services/plans", human)).toBe(true);
    expect(isRouteAllowedForSession("/boards/controller", human)).toBe(true);
  });

  it("allows projector for full human sessions", () => {
    expect(
      isRouteAllowedForSession("/projector", {
        sessionKind: "human",
        loginState: "success",
        access: "full",
      }),
    ).toBe(true);
  });

  it("blocks projector for view-only human sessions", () => {
    expect(
      isRouteAllowedForSession("/projector", {
        sessionKind: "human",
        loginState: "success",
        access: "view",
      }),
    ).toBe(false);
  });

  it("blocks board moderation for music-access human sessions", () => {
    expect(
      isRouteAllowedForSession("/boards/controller", {
        sessionKind: "human",
        loginState: "success",
        access: "music",
      }),
    ).toBe(false);
  });

  it("allows board moderation for full-access human sessions", () => {
    expect(
      isRouteAllowedForSession("/boards/controller", {
        sessionKind: "human",
        loginState: "success",
        access: "full",
      }),
    ).toBe(true);
  });

  it("allows current-service for human sessions with Teams view access", () => {
    expect(
      isRouteAllowedForSession("/current-service", {
        sessionKind: "human",
        loginState: "success",
        access: "full",
        permissions: { teams: "view" },
      }),
    ).toBe(true);
  });

  it("allows current-service for booth workstations with Teams view", () => {
    expect(
      isRouteAllowedForSession("/current-service", {
        sessionKind: "workstation",
        loginState: "success",
        access: "full",
        permissions: { teams: "view", services: "edit" },
      }),
    ).toBe(true);
  });

  it("blocks current-service for default workstations without Teams view", () => {
    expect(
      isRouteAllowedForSession("/current-service", {
        sessionKind: "workstation",
        loginState: "success",
        access: "full",
        permissions: { teams: "none", services: "view" },
      }),
    ).toBe(false);
  });

  it("allows the read-only current service viewer for default workstations", () => {
    expect(
      isRouteAllowedForSession("/current-service/view", {
        sessionKind: "workstation",
        loginState: "success",
        access: "full",
        permissions: { teams: "none", services: "view" },
      }),
    ).toBe(true);
  });

  it("allows the read-only current service viewer for service-plan viewers", () => {
    expect(
      isRouteAllowedForSession("/current-service/view", {
        sessionKind: "human",
        loginState: "success",
        access: "view",
        permissions: { teams: "none", services: "view" },
      }),
    ).toBe(true);
  });

  it("allows Services Edit to open the read-only service viewer without Controller or Teams access", () => {
    for (const sessionKind of ["human", "workstation"] as const) {
      expect(
        isRouteAllowedForSession("/current-service/view", {
          sessionKind,
          loginState: "success",
          access: "none",
          controllerAccess: "none",
          permissions: { teams: "none", services: "edit" },
        }),
      ).toBe(true);
    }
  });

  it("continues to deny the service viewer without Teams or Services access", () => {
    for (const sessionKind of ["human", "workstation"] as const) {
      expect(
        isRouteAllowedForSession("/current-service/view", {
          sessionKind,
          loginState: "success",
          access: "none",
          controllerAccess: "none",
          permissions: { teams: "none", services: "none" },
        }),
      ).toBe(false);
    }
  });

  it("blocks the read-only current service viewer without service-plan access", () => {
    expect(
      isRouteAllowedForSession("/current-service/view", {
        sessionKind: "workstation",
        loginState: "success",
        access: "full",
        permissions: { teams: "none", services: "none" },
      }),
    ).toBe(false);
  });

  it("blocks teams admin routes for booth workstations", () => {
    expect(
      isRouteAllowedForSession("/teams-and-services/plans", {
        sessionKind: "workstation",
        loginState: "success",
        access: "full",
        permissions: { teams: "view", services: "edit" },
      }),
    ).toBe(false);
  });

  it("allows teams routes for human sessions with Services edit access", () => {
    expect(
      isRouteAllowedForSession("/teams-and-services/plans", {
        sessionKind: "human",
        loginState: "success",
        access: "full",
        permissions: { teams: "none", services: "edit" },
      }),
    ).toBe(true);
  });

  it("allows teams routes for human sessions with scoped Teams access", () => {
    expect(
      isRouteAllowedForSession("/teams/schedules", {
        loginState: "success",
        sessionKind: "human",
        access: "view",
        role: "member",
        permissions: { teams: "none", teamScopes: { "team-1": "edit" } },
      }),
    ).toBe(true);
  });

  it.each(["member", "view", "music", "full"] as const)(
    "allows a %s human to attempt Teams without stored permission",
    (access) => {
      const context = {
        sessionKind: "human" as const,
        loginState: "success" as const,
        access,
        permissions: { teams: "none" as const, services: "none" as const, teamScopes: {} },
      };
      expect(isRouteAllowedForSession("/teams-and-services", context)).toBe(true);
      expect(
        isRouteAllowedForSession("/teams-and-services/schedules", context),
      ).toBe(true);
      expect(isRouteAllowedForSession("/teams-and-services-extra", context)).toBe(
        false,
      );
    },
  );

  it("keeps view and music restrictions outside the Teams workspace", () => {
    for (const access of ["view", "music"] as const) {
      expect(
        isRouteAllowedForSession("/boards/controller", {
          sessionKind: "human",
          loginState: "success",
          access,
          permissions: { teams: "none", services: "none", teamScopes: {} },
        }),
      ).toBe(false);
    }
    expect(
      isRouteAllowedForSession("/projector", {
        sessionKind: "human",
        loginState: "success",
        access: "view",
        permissions: { teams: "none", services: "none", teamScopes: {} },
      }),
    ).toBe(false);
  });

  it("blocks account for guest sessions and falls back to home", () => {
    expect(
      getAllowedRouteOrDefault("/account", {
        loginState: "guest",
      }),
    ).toBe("/home");
  });

  it("allows projector for workstation sessions with full access", () => {
    expect(
      getAllowedRouteOrDefault("/projector", {
        sessionKind: "workstation",
        loginState: "success",
        operatorName: "Alex",
        access: "full",
      }),
    ).toBe("/projector");
  });

  it("allows projector for workstation sessions without an operator name", () => {
    expect(
      isRouteAllowedForSession("/projector", {
        sessionKind: "workstation",
        loginState: "success",
        operatorName: "",
        access: "full",
      }),
    ).toBe(true);
  });

  it("uses the display home route for display sessions", () => {
    expect(
      getDefaultRouteForSession({
        sessionKind: "display",
        loginState: "success",
        displaySurfaceType: "monitor",
      }),
    ).toBe("/monitor");
  });

  it("binds displayOutputId onto the display home route", () => {
    expect(
      getDefaultRouteForSession({
        sessionKind: "display",
        loginState: "success",
        displaySurfaceType: "monitor",
        displayOutputId: "out_lobby",
      }),
    ).toBe("/monitor?output=out_lobby");
  });

  it("allows aux-controller paths for human and workstation sessions", () => {
    expect(
      isRouteAllowedForSession("/aux-controller/abc", {
        sessionKind: "human",
        access: "full",
      }),
    ).toBe(true);
    expect(
      isRouteAllowedForSession("/aux-controller/abc", {
        sessionKind: "workstation",
        loginState: "success",
        operatorName: "Alex",
        access: "full",
      }),
    ).toBe(true);
  });

  it("blocks empty pathname", () => {
    expect(
      isRouteAllowedForSession("", { sessionKind: "human", access: "full" }),
    ).toBe(false);
  });

  it("blocks root pathname /", () => {
    expect(
      isRouteAllowedForSession("/", { sessionKind: "human", access: "full" }),
    ).toBe(false);
  });

  it("allows /controller prefix for guest sessions", () => {
    expect(
      isRouteAllowedForSession("/controller/preferences", {
        loginState: "guest",
      }),
    ).toBe(true);
  });

  it("blocks unlisted path for guest sessions", () => {
    expect(
      isRouteAllowedForSession("/projector", { loginState: "guest" }),
    ).toBe(false);
  });

  it("blocks projector for view-only workstation sessions", () => {
    expect(
      isRouteAllowedForSession("/projector", {
        sessionKind: "workstation",
        access: "view",
      }),
    ).toBe(false);
  });

  it("blocks boards/controller for non-full workstation sessions", () => {
    expect(
      isRouteAllowedForSession("/boards/controller", {
        sessionKind: "workstation",
        access: "music",
      }),
    ).toBe(false);
  });

  it("allows display surface paths for display sessions", () => {
    expect(
      isRouteAllowedForSession("/projector", { sessionKind: "display" }),
    ).toBe(true);
    expect(
      isRouteAllowedForSession("/monitor", { sessionKind: "display" }),
    ).toBe(true);
  });

  it("blocks non-display paths for display sessions", () => {
    expect(
      isRouteAllowedForSession("/controller", { sessionKind: "display" }),
    ).toBe(false);
  });

  it("returns false for unknown session kind", () => {
    expect(isRouteAllowedForSession("/home", {})).toBe(false);
  });

  it("getDefaultRouteForSession returns / for unknown session", () => {
    expect(getDefaultRouteForSession({})).toBe("/");
  });

  it("getDefaultRouteForSession returns /home for guest", () => {
    expect(getDefaultRouteForSession({ loginState: "guest" })).toBe("/home");
  });

  it("getDefaultRouteForSession returns /workstation/operator when workstation has no operator name", () => {
    expect(
      getDefaultRouteForSession({
        sessionKind: "workstation",
        operatorName: "",
      }),
    ).toBe("/workstation/operator");
  });

  it("getDefaultRouteForSession returns /controller when workstation has operator name", () => {
    expect(
      getDefaultRouteForSession({
        sessionKind: "workstation",
        operatorName: "Alex",
      }),
    ).toBe("/controller");
  });

  it("getAllowedRouteOrDefault returns default when to is null", () => {
    expect(getAllowedRouteOrDefault(null, { loginState: "guest" })).toBe(
      "/home",
    );
  });

  it("getAllowedRouteOrDefault returns default when to is /", () => {
    expect(getAllowedRouteOrDefault("/", { loginState: "guest" })).toBe(
      "/home",
    );
  });

  it("getAllowedRouteOrDefault preserves query string when route is allowed", () => {
    const result = getAllowedRouteOrDefault("/home?tab=settings", {
      sessionKind: "human",
      access: "full",
    });
    expect(result).toBe("/home?tab=settings");
  });

  it("getAllowedRouteOrDefault strips query string before access check and returns default when blocked", () => {
    const result = getAllowedRouteOrDefault("/projector?screen=2", {
      sessionKind: "human",
      access: "view",
    });
    expect(result).toBe("/home");
  });
});

describe("route ownership with independent Controller access", () => {
  const noController = {
    loginState: "success",
    sessionKind: "human",
    controllerAccess: "none",
  } as const;

  it("allows personal routes and a server-authorized Teams attempt", () => {
    expect(isRouteAllowedForSession("/my-schedule", noController)).toBe(true);
    expect(isRouteAllowedForSession("/my-availability", noController)).toBe(true);
    expect(isRouteAllowedForSession("/home", noController)).toBe(true);
    expect(isRouteAllowedForSession("/teams-and-services", noController)).toBe(true);
    expect(
      isRouteAllowedForSession("/teams-and-services/schedules", noController),
    ).toBe(true);
    expect(isRouteAllowedForSession("/teams", noController)).toBe(true);
    expect(isRouteAllowedForSession("/resources", noController)).toBe(false);
  });

  it("refuses Controller and operator surfaces", () => {
    for (const path of [
      "/controller",
      "/aux-controller/abc",
      "/overlay-controller",
      "/boards/controller",
      "/credits-editor",
    ]) {
      expect(isRouteAllowedForSession(path, noController)).toBe(false);
    }
  });

  it("does not let Controller None suppress explicit Teams or Services access", () => {
    const scopedManager = {
      ...noController,
      permissions: {
        teams: "none" as const,
        services: "none" as const,
        teamScopes: { worship: "edit" as const },
      },
    };
    const servicePlanner = {
      ...noController,
      permissions: { teams: "none" as const, services: "edit" as const, teamScopes: {} },
    };
    expect(
      isRouteAllowedForSession("/teams-and-services/schedules", scopedManager),
    ).toBe(true);
    expect(isRouteAllowedForSession("/current-service", servicePlanner)).toBe(true);
    expect(isRouteAllowedForSession("/controller", servicePlanner)).toBe(false);
    expect(isRouteAllowedForSession("/resources", servicePlanner)).toBe(false);
  });

  it("keeps view, music, and full Controller behavior", () => {
    expect(isRouteAllowedForSession("/controller", { ...noController, controllerAccess: "view" })).toBe(true);
    expect(isRouteAllowedForSession("/resources", { ...noController, controllerAccess: "view" })).toBe(true);
    expect(isRouteAllowedForSession("/controller", { ...noController, controllerAccess: "music" })).toBe(true);
    expect(isRouteAllowedForSession("/resources", { ...noController, controllerAccess: "music" })).toBe(true);
    expect(isRouteAllowedForSession("/controller", { ...noController, controllerAccess: "full" })).toBe(true);
    expect(isRouteAllowedForSession("/resources", { ...noController, controllerAccess: "full" })).toBe(true);
  });

  it("keeps future routes closed", () => {
    expect(isRouteAllowedForSession("/some-future-operator-page", noController)).toBe(
      false,
    );
  });
});
