import { Link, useLocation } from "react-router-dom";
import { useContext, useEffect, useState } from "react";
import { GlobalInfoContext } from "../../context/globalInfo";
import { getPlatformCapabilities } from "../../utils/platformCapabilities";
import { getHomeShortcutCatalog } from "../../pages/home/homeShortcutCatalog";
import { HOME_PREFERENCES_CHANGED_EVENT, readHomeNavigationPreference } from "../../pages/home/homeShortcutPreference";
import {
  selectControllerProfiles,
  selectControllerProfilesChurchId,
  selectControllerProfilesLoaded,
} from "../../store/controllerProfilesSlice";
import { useSelector } from "../../hooks";
import {
  getActivePrimaryDestination,
  getPrimaryNavigationDestinations,
  isPrimaryNavigationRoute,
  type ContextualPrimaryNavigation,
} from "../../utils/primaryNavigation";
import { cn } from "../../utils/cnHelper";
import { PRIMARY_NAVIGATION_HEIGHT_STYLE } from "./primaryNavigationShell";
import {
  getPrimaryNavigationItemToneClassName,
  PRIMARY_NAVIGATION_ITEM_CLASS,
  PrimaryNavigationItemContent,
} from "./PrimaryNavigationItem";
import {
  isUnmodifiedLeftClick,
  PendingNavigationLink,
} from "../../hooks/usePendingRouteNavigation";

const matchesDestinationPath = (pathname: string, path: string) =>
  pathname === path || pathname.startsWith(`${path}/`);

const PrimaryNavigation = ({
  hidden = false,
  contextual,
}: {
  hidden?: boolean;
  contextual?: ContextualPrimaryNavigation;
}) => {
  const { pathname } = useLocation();
  const context = useContext(GlobalInfoContext);
  const capabilities = getPlatformCapabilities();
  const profiles = useSelector(selectControllerProfiles);
  const profilesLoaded = useSelector(selectControllerProfilesLoaded);
  const profilesChurchId = useSelector(selectControllerProfilesChurchId);
  const [, setPreferenceRevision] = useState(0);
  const profileRegistryReady = !capabilities.presentationController || !context?.churchId ||
    (profilesLoaded && profilesChurchId === context.churchId);
  const catalog = getHomeShortcutCatalog(context || {}, capabilities, {
    controllerProfiles: profiles,
    controllerProfilesReady: profileRegistryReady,
  });
  useEffect(() => {
    const refresh = () => setPreferenceRevision((revision) => revision + 1);
    window.addEventListener(HOME_PREFERENCES_CHANGED_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(HOME_PREFERENCES_CHANGED_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  const preference = readHomeNavigationPreference({
    loginState: context?.loginState,
    sessionKind: context?.sessionKind,
    churchId: context?.churchId,
    userId: context?.userId,
    hostId: context?.hostId,
  });
  const destinations = contextual?.destinations ?? getPrimaryNavigationDestinations(
    context || {}, capabilities, catalog,
    preference.initialized ? preference.selectedIds : undefined,
    profileRegistryReady,
  );
  const [hasModalDialog, setHasModalDialog] = useState(() =>
    typeof document !== "undefined" && Boolean(document.querySelector('[role="dialog"][aria-modal="true"]')),
  );

  useEffect(() => {
    if (typeof MutationObserver === "undefined") return undefined;
    const update = () => setHasModalDialog(Boolean(document.querySelector('[role="dialog"][aria-modal="true"]')));
    const observer = new MutationObserver(update);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["role", "aria-modal"] });
    update();
    return () => observer.disconnect();
  }, []);

  if (
    hidden ||
    hasModalDialog ||
    !isPrimaryNavigationRoute(pathname) ||
    destinations.length === 0
  ) {
    return null;
  }

  const activePath = contextual?.activePath ?? pathname;
  const activeDestination = contextual
    ? destinations.find((destination) =>
        [destination.path, ...(destination.activePaths ?? [])].some((path) =>
          matchesDestinationPath(activePath, path),
        ),
      )?.id
    : getActivePrimaryDestination(pathname, destinations);

  return (
    <nav
      aria-label="Primary navigation"
      data-testid="primary-navigation"
      className="fixed inset-x-0 bottom-0 z-40 grid items-stretch border-t border-gray-700/80 bg-gray-950/95 px-[max(0.25rem,env(safe-area-inset-left))] pb-[env(safe-area-inset-bottom)] pr-[max(0.25rem,env(safe-area-inset-right))] pt-1 backdrop-blur lg:hidden"
      style={{
        height: PRIMARY_NAVIGATION_HEIGHT_STYLE,
        gridTemplateColumns: `repeat(${destinations.length}, minmax(0, 1fr))`,
      }}
    >
      {destinations.map((destination) => {
        const active = destination.id === activeDestination;
        const pending = Boolean(
          contextual?.pendingPath &&
            [destination.path, ...(destination.activePaths ?? [])].some((path) =>
              matchesDestinationPath(contextual.pendingPath!, path),
            ),
        );
        const linkClassName = PRIMARY_NAVIGATION_ITEM_CLASS;
        if (destination.pending) {
          return (
            <div key={destination.id} role="status" aria-label={destination.accessibleLabel} className={cn(linkClassName, "text-gray-500")}>
              <span aria-hidden="true" className="flex size-7 animate-pulse items-center justify-center rounded-full bg-gray-800" />
              <span data-primary-navigation-label className="text-center text-[10px]">{destination.label}</span>
            </div>
          );
        }
        return (
          contextual?.onNavigate ? (
            <Link
              key={destination.id}
              to={destination.path}
              aria-label={destination.accessibleLabel ?? destination.label}
              aria-current={active ? "page" : undefined}
              aria-busy={pending || undefined}
              aria-disabled={pending || undefined}
              onClick={(event) => {
                if (!isUnmodifiedLeftClick(event)) return;
                event.preventDefault();
                if (!pending) contextual.onNavigate?.(destination.path);
              }}
              className={cn(linkClassName, getPrimaryNavigationItemToneClassName(active))}
            >
              <PrimaryNavigationItemContent destination={destination} active={active} pending={pending} />
              {pending ? <span className="sr-only" role="status" aria-live="polite">Opening {destination.label}.</span> : null}
            </Link>
          ) : (
            <PendingNavigationLink
              key={destination.id}
              to={destination.path}
              pendingLabel={destination.label}
              aria-label={destination.accessibleLabel ?? destination.label}
              aria-current={active ? "page" : undefined}
              className={cn(linkClassName, getPrimaryNavigationItemToneClassName(active))}
            >
              {(isPending) => (
                <PrimaryNavigationItemContent
                  destination={destination}
                  active={active}
                  pending={isPending}
                />
              )}
            </PendingNavigationLink>
          )
        );
      })}
    </nav>
  );
};

export default PrimaryNavigation;
