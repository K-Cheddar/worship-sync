import { getDisplayHomePath } from "./displaySurface";
import { hasControllerAccess, isControllerViewOnly } from "./accessTiers";
import {
  getPlatformRouteFallback,
  isPlatformPathAvailable,
  type PlatformCapabilities,
} from "./platformCapabilities";

type LoginState =
  | "idle"
  | "loading"
  | "error"
  | "success"
  | "guest"
  | null
  | undefined;

type SessionKind = "human" | "workstation" | "display" | null | undefined;
// `member` is accepted only as a legacy access alias; new callers send controllerAccess.
type Access = "none" | "full" | "music" | "view" | "member" | null | undefined;
type TeamsPermission = "none" | "view" | "edit" | null | undefined;
type TeamScopedPermission = "view" | "edit";
type ServicesPermission = "none" | "view" | "edit" | null | undefined;

export type RouteSessionContext = {
  loginState?: LoginState;
  sessionKind?: SessionKind;
  access?: Access;
  controllerAccess?: Exclude<Access, "member">;
  role?: string | null;
  permissions?: {
    teams?: TeamsPermission;
    services?: ServicesPermission;
    teamScopes?: Record<string, TeamScopedPermission>;
  } | null;
  canViewTeams?: boolean;
  canViewServices?: boolean;
  operatorName?: string | null;
  displaySurfaceType?: string | null;
  displayOutputId?: string | null;
};

// Controller/operator routes have their own access axis. Dynamic auxiliary
// controllers are matched by prefix.
const GUEST_ALLOWED_PREFIXES = ["/controller", "/aux-controller"];
const GUEST_ALLOWED_EXACT = new Set([
  "/home",
  "/more",
  "/song-library",
  "/overlay-controller",
  "/credits-editor",
]);

/** Teams workspace is safe to attempt for any human; bootstrap is authoritative. */
export const isTeamsWorkspacePath = (pathname: string): boolean =>
  pathname === "/teams" ||
  pathname.startsWith("/teams/") ||
  pathname === "/teams-and-services" ||
  pathname.startsWith("/teams-and-services/");

const CONTROLLER_ALLOWED_PREFIXES = [
  "/controller",
  "/aux-controller",
  "/song-library",
];
const CONTROLLER_ALLOWED_EXACT = new Set([
  "/overlay-controller",
  "/credits-editor",
  "/boards/controller",
]);
export const isControllerSurfacePath = (pathname: string): boolean =>
  matchesAllowedRoute(pathname, CONTROLLER_ALLOWED_EXACT, CONTROLLER_ALLOWED_PREFIXES);

const HUMAN_ALLOWED_PREFIXES = [
  "/controller",
  "/account",
  "/aux-controller",
  "/song-library",
];
const HUMAN_ALLOWED_EXACT = new Set([
  "/home",
  "/more",
  "/resources",
  // Reachable by every authenticated human: an admin who is also
  // on a roster uses it, and omitting it made Electron route restore fall back
  // to /home.
  "/my-schedule",
  "/my-availability",
  "/overlay-controller",
  "/workstation/pair",
  "/display/pair",
  "/credits-editor",
  "/boards/controller",
  "/boards/display",
  "/projector",
  "/projector-full",
  "/monitor",
  "/stream",
  "/stream-info",
  "/credits",
]);

// "/teams" is kept alongside the current "/teams-and-services" prefix so the
// compat redirect (old bookmarks/links) still renders instead of being
// access-blocked before it can redirect.
const TEAMS_ALLOWED_PREFIXES = ["/teams", "/teams-and-services"];

const WORKSTATION_ALLOWED_PREFIXES = [
  "/controller",
  "/aux-controller",
  "/song-library",
];

/** Output / audience surfaces a workstation may open before an operator name is set. */
export const WORKSTATION_DISPLAY_SURFACE_EXACT = new Set([
  "/projector",
  "/projector-full",
  "/monitor",
  "/stream",
  "/stream-info",
  "/credits",
  "/boards/display",
]);

export const isWorkstationDisplaySurfacePath = (pathname: string): boolean =>
  WORKSTATION_DISPLAY_SURFACE_EXACT.has(pathname);

const WORKSTATION_ALLOWED_EXACT = new Set([
  "/home",
  "/more",
  "/overlay-controller",
  "/credits-editor",
  "/boards/controller",
  "/workstation/operator",
  "/workstation/pair",
  ...WORKSTATION_DISPLAY_SURFACE_EXACT,
]);

/** Live service plan workspace — Teams viewers (human or booth workstation). */
const CURRENT_SERVICE_PATH = "/current-service";
const CURRENT_SERVICE_VIEW_PATH = "/current-service/view";

/**
 * Display-linked sessions: allowed output URLs after pairing.
 *
 * Pairing `surfaceType` (see `getDisplayHomePath`) only chooses the **default** route after
 * link (e.g. `/credits` vs `/monitor`). It does **not** restrict navigation: any path in this
 * set remains allowed for `sessionKind === "display"`.
 *
 * **Intended behavior:** outputs are read-only; one display credential on a machine may open
 * projector, monitor, stream, credits, board display, etc. on that same device without
 * re-pairing each URL. Do not tighten routing to a single surface unless product explicitly
 * requires device-locked surfaces.
 */
const DISPLAY_ALLOWED_EXACT = new Set([
  "/projector",
  "/projector-full",
  "/monitor",
  "/stream",
  "/stream-info",
  "/credits",
  "/boards/display",
  "/display/pair",
]);

const VIEW_BLOCKED_EXACT = new Set([
  "/boards/controller",
  "/boards/display",
  "/projector",
  "/projector-full",
  "/monitor",
  "/stream",
  "/stream-info",
  "/credits",
]);

/** Paths that require Full Controller access (human / workstation). */
export const FULL_ACCESS_ONLY_EXACT = new Set(["/boards/controller"]);

const matchesAllowedRoute = (
  pathname: string,
  exactPaths: Set<string>,
  prefixes: string[] = [],
) =>
  exactPaths.has(pathname) ||
  prefixes.some((prefix) => pathname.startsWith(prefix));

const hasTeamsViewAccess = (context: RouteSessionContext) =>
  context.role === "admin" ||
  context.permissions?.teams === "view" ||
  context.permissions?.teams === "edit" ||
  Object.keys(context.permissions?.teamScopes || {}).length > 0;

const hasServicesWorkspaceAccess = (context: RouteSessionContext) =>
  context.role === "admin" ||
  context.permissions?.services === "view" ||
  context.permissions?.services === "edit";

const hasServicePlansViewAccess = (context: RouteSessionContext) =>
  hasTeamsViewAccess(context) ||
  context.permissions?.services === "view" ||
  context.permissions?.services === "edit";

export const isRouteAllowedForSession = (
  pathname: string,
  context: RouteSessionContext,
  capabilities?: PlatformCapabilities,
): boolean => {
  if (!isPlatformPathAvailable(pathname, capabilities)) return false;
  if (!pathname || pathname === "/") {
    return false;
  }

  if (context.loginState === "guest") {
    return matchesAllowedRoute(
      pathname,
      GUEST_ALLOWED_EXACT,
      GUEST_ALLOWED_PREFIXES,
    );
  }

  if (context.sessionKind === "human") {
    const controllerAccess = context.controllerAccess ?? context.access;
    if (isControllerSurfacePath(pathname) && !hasControllerAccess(controllerAccess)) {
      return false;
    }
    if (pathname === "/resources" && !hasControllerAccess(controllerAccess)) {
      return false;
    }
    if (
      !matchesAllowedRoute(
        pathname,
        HUMAN_ALLOWED_EXACT,
        HUMAN_ALLOWED_PREFIXES,
      ) &&
      !isTeamsWorkspacePath(pathname) &&
      !(
        (pathname === CURRENT_SERVICE_PATH &&
          (hasTeamsViewAccess(context) || hasServicesWorkspaceAccess(context))) ||
        (pathname === CURRENT_SERVICE_VIEW_PATH &&
          hasServicePlansViewAccess(context)) ||
        (hasTeamsViewAccess(context) &&
          matchesAllowedRoute(pathname, new Set(), TEAMS_ALLOWED_PREFIXES))
      )
    ) {
      return false;
    }
    if (isControllerViewOnly(controllerAccess) && VIEW_BLOCKED_EXACT.has(pathname)) {
      return false;
    }
    if (controllerAccess !== "full" && FULL_ACCESS_ONLY_EXACT.has(pathname)) {
      return false;
    }
    return true;
  }

  if (context.sessionKind === "workstation") {
    if (
      pathname === CURRENT_SERVICE_VIEW_PATH &&
      hasServicePlansViewAccess(context)
    ) {
      return true;
    }
    if (pathname === CURRENT_SERVICE_PATH && hasTeamsViewAccess(context)) {
      // Booth workstations only — default pairing has services:view / teams:none.
      return !(
        isControllerViewOnly(context.controllerAccess ?? context.access) && VIEW_BLOCKED_EXACT.has(pathname)
      );
    }
    if (
      !matchesAllowedRoute(
        pathname,
        WORKSTATION_ALLOWED_EXACT,
        WORKSTATION_ALLOWED_PREFIXES,
      )
    ) {
      return false;
    }
    if (isControllerViewOnly(context.controllerAccess ?? context.access) && VIEW_BLOCKED_EXACT.has(pathname)) {
      return false;
    }
    if ((context.controllerAccess ?? context.access) !== "full" && FULL_ACCESS_ONLY_EXACT.has(pathname)) {
      return false;
    }
    return true;
  }

  // Display: see DISPLAY_ALLOWED_EXACT — all listed surfaces allowed; surfaceType is default only.
  if (context.sessionKind === "display") {
    return matchesAllowedRoute(pathname, DISPLAY_ALLOWED_EXACT);
  }

  return false;
};

export const getDefaultRouteForSession = (
  context: RouteSessionContext,
): string => {
  if (context.loginState === "guest") {
    return "/home";
  }
  if (context.sessionKind === "human") {
    return "/home";
  }
  if (context.sessionKind === "workstation") {
    return context.operatorName?.trim()
      ? "/controller"
      : "/workstation/operator";
  }
  if (context.sessionKind === "display") {
    return getDisplayHomePath(
      context.displaySurfaceType || undefined,
      context.displayOutputId || undefined,
    );
  }
  return "/";
};

export const getAllowedRouteOrDefault = (
  to: string | null | undefined,
  context: RouteSessionContext,
  capabilities?: PlatformCapabilities,
): string => {
  if (!to || to === "/") {
    return getDefaultRouteForSession(context);
  }
  const hashIndex = to.indexOf("#");
  const beforeHash = hashIndex === -1 ? to : to.slice(0, hashIndex);
  const searchIndex = beforeHash.indexOf("?");
  const destinationPath = searchIndex === -1 ? beforeHash : beforeHash.slice(0, searchIndex);
  const searchSuffix = searchIndex === -1 ? "" : beforeHash.slice(searchIndex);
  const hashSuffix = hashIndex === -1 ? "" : to.slice(hashIndex);
  if (!isPlatformPathAvailable(destinationPath, capabilities)) {
    return getPlatformRouteFallback(destinationPath);
  }
  if (isRouteAllowedForSession(destinationPath, context, capabilities)) {
    return `${destinationPath}${searchSuffix}${hashSuffix}`;
  }
  return getDefaultRouteForSession(context);
};
