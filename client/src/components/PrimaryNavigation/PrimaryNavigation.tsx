import { CalendarDays, ClipboardList, Home as HomeIcon, LoaderCircle, MoreHorizontal, Music2 } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { useContext, useEffect, useState } from "react";
import { GlobalInfoContext } from "../../context/globalInfo";
import { getPlatformCapabilities } from "../../utils/platformCapabilities";
import {
  getActivePrimaryDestination,
  getPrimaryNavigationDestinations,
  isPrimaryNavigationRoute,
  type PrimaryDestinationId,
  type ContextualPrimaryNavigation,
} from "../../utils/primaryNavigation";
import Icon from "../Icon/Icon";
import { cn } from "../../utils/cnHelper";
import { PRIMARY_NAVIGATION_HEIGHT_STYLE } from "./primaryNavigationShell";
import {
  isUnmodifiedLeftClick,
  PendingNavigationLink,
} from "../../hooks/usePendingRouteNavigation";

const icons = {
  home: HomeIcon,
  plans: ClipboardList,
  songs: Music2,
  schedule: CalendarDays,
  more: MoreHorizontal,
} satisfies Record<PrimaryDestinationId, typeof HomeIcon>;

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
  const destinations = contextual?.destinations ?? getPrimaryNavigationDestinations(
    context || {},
    getPlatformCapabilities(),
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
    : getActivePrimaryDestination(pathname);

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
        const DestinationIcon = destination.icon ?? icons[destination.id as PrimaryDestinationId] ?? MoreHorizontal;
        const pending = Boolean(
          contextual?.pendingPath &&
            [destination.path, ...(destination.activePaths ?? [])].some((path) =>
              matchesDestinationPath(contextual.pendingPath!, path),
            ),
        );
        const content = (isPending: boolean) => (
          <>
            <span
              aria-hidden="true"
              className={cn(
                "flex size-7 items-center justify-center rounded-full transition-colors",
                active ? "bg-cyan-500/15 text-cyan-300" : "text-gray-400",
              )}
            >
              {isPending ? <LoaderCircle className="size-4 animate-spin" /> : <Icon svg={DestinationIcon} size="sm" />}
            </span>
            <span data-primary-navigation-label className="max-w-full whitespace-normal break-words text-center text-[10px] leading-[1.05] md:text-[11px]">{destination.label}</span>
          </>
        );
        const linkClassName = "flex min-h-11 min-w-0 flex-col items-center justify-center gap-0.5 rounded-md px-1 text-[11px] leading-tight transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-300";
        return (
          contextual?.onNavigate ? (
            <Link
              key={destination.id}
              to={destination.path}
              aria-label={destination.label}
              aria-current={active ? "page" : undefined}
              aria-busy={pending || undefined}
              aria-disabled={pending || undefined}
              onClick={(event) => {
                if (!isUnmodifiedLeftClick(event)) return;
                event.preventDefault();
                if (!pending) contextual.onNavigate?.(destination.path);
              }}
              className={cn(linkClassName, active ? "font-semibold text-white" : "font-medium text-gray-400 hover:text-gray-200")}
            >
              {content(pending)}
              {pending ? <span className="sr-only" role="status" aria-live="polite">Opening {destination.label}.</span> : null}
            </Link>
          ) : (
            <PendingNavigationLink
              key={destination.id}
              to={destination.path}
              pendingLabel={destination.label}
              aria-label={destination.label}
              aria-current={active ? "page" : undefined}
              className={cn(linkClassName, active ? "font-semibold text-white" : "font-medium text-gray-400 hover:text-gray-200")}
            >
              {content}
            </PendingNavigationLink>
          )
        );
      })}
    </nav>
  );
};

export default PrimaryNavigation;
