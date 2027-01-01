import { hasControllerAccess } from "./accessTiers";
import {
  isRouteAllowedForSession,
  type RouteSessionContext,
} from "./sessionRouteAccess";
import {
  getPlatformCapabilities,
  type PlatformCapabilities,
} from "./platformCapabilities";

export type NavigationAccessContext = RouteSessionContext;

const PUBLIC_INFORMATION_PATHS = new Set([
  "/support",
  "/privacy",
  "/terms",
]);

const isOrdinaryAppSession = (context: NavigationAccessContext) =>
  context.loginState === "guest" ||
  (context.loginState === "success" &&
    (context.sessionKind === "human" || context.sessionKind === "workstation"));

const hasTeamsView = (context: NavigationAccessContext) => {
  if (typeof context.canViewTeams === "boolean") return context.canViewTeams;
  return context.role === "admin" ||
    context.permissions?.teams === "view" ||
    context.permissions?.teams === "edit" ||
    Object.keys(context.permissions?.teamScopes || {}).length > 0;
};

const hasServicesView = (context: NavigationAccessContext) => {
  if (typeof context.canViewServices === "boolean") return context.canViewServices;
  return context.role === "admin" ||
    context.permissions?.services === "view" ||
    context.permissions?.services === "edit";
};

const routePath = (path: string) => path.split(/[?#]/, 1)[0].replace(/\/+$/, "") || "/";

const isServiceSectionPath = (path: string) =>
  path === "/teams-and-services/services" ||
  path.startsWith("/teams-and-services/services/") ||
  path === "/teams-and-services/plans" ||
  path.startsWith("/teams-and-services/plans/") ||
  [
    "/teams-and-services/templates",
    "/teams-and-services/microphones",
    "/teams-and-services/service-setup",
  ].some((section) => path === section || path.startsWith(`${section}/`));

const isTeamSectionPath = (path: string) =>
  [
    "/teams-and-services/schedules",
    "/teams-and-services/members",
    "/teams-and-services/positions",
    "/teams-and-services/groups",
    "/teams-and-services/roles",
    "/teams-and-services/qualifications",
    "/teams-and-services/forms",
    "/teams-and-services/messages",
  ].some((section) => path === section || path.startsWith(`${section}/`));

const isControllerToolPath = (path: string) =>
  path === "/controller" ||
  path.startsWith("/controller/") ||
  path === "/overlay-controller" ||
  path === "/aux-controller" ||
  path.startsWith("/aux-controller/") ||
  path === "/credits-editor" ||
  path === "/boards/controller";

/**
 * Navigation is visible only when the session route, platform, and the
 * destination's existing page-level access checks all permit the workflow.
 * The helper mirrors those checks; it does not grant access or change a route
 * policy.
 */
export const isNavigationPathEligible = (
  destination: string,
  context: NavigationAccessContext,
  capabilities: PlatformCapabilities = getPlatformCapabilities(),
): boolean => {
  const path = routePath(destination);

  if (PUBLIC_INFORMATION_PATHS.has(path)) return isOrdinaryAppSession(context);
  if (!isRouteAllowedForSession(path, context, capabilities)) return false;

  if (path === "/account" || path.startsWith("/account/")) {
    return context.loginState === "success" &&
      context.sessionKind === "human" &&
      context.role === "admin";
  }

  if (path === "/resources") {
    return hasControllerAccess(context.controllerAccess ?? context.access);
  }

  if (isControllerToolPath(path)) {
    const controllerAccess = context.controllerAccess ?? context.access;
    if (!hasControllerAccess(controllerAccess)) return false;
    if (controllerAccess === "music" && path !== "/controller") return false;
    if (
      path === "/boards/controller" &&
      (context.loginState !== "success" ||
        context.sessionKind !== "human" ||
        controllerAccess !== "full")
    ) {
      return false;
    }
    return true;
  }

  // These pages add their own access checks after the session route gate.
  if (path === "/current-service") return hasTeamsView(context);
  if (path === "/current-service/view") {
    return capabilities.servicePlans && hasServicesView(context);
  }

  if (isServiceSectionPath(path)) {
    return capabilities.servicePlans && hasServicesView(context);
  }

  if (isTeamSectionPath(path)) {
    if (path === "/teams-and-services/groups" || path.startsWith("/teams-and-services/groups/")) {
      // The Teams shell admits a signed-in human while it resolves existing
      // membership-derived access, so Home can offer My Teams without granting
      // broad roster access.
      return context.loginState === "success" && context.sessionKind === "human";
    }
    return hasTeamsView(context);
  }

  if (path === "/teams-and-services") {
    return hasTeamsView(context) || hasServicesView(context);
  }

  return true;
};
