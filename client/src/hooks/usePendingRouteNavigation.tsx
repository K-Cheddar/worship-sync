import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  forwardRef,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEventHandler,
  type ReactNode,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { LoaderCircle } from "lucide-react";
import {
  Link,
  resolvePath,
  useLocation,
  useNavigate,
  useNavigationType,
  type LinkProps,
  type NavigateOptions,
  type To,
} from "react-router-dom";

type PendingRouteNavigation = {
  pathname: string | null;
  request: (to: To, options?: NavigateOptions) => void | Promise<void>;
  complete: (pathname: string) => void;
  clear: () => void;
};

type PendingRoute = {
  pathname: string;
  sourceKey: string;
};

const PendingRouteNavigationContext =
  createContext<PendingRouteNavigation | null>(null);

/** Temporary route intent shared by navigation controls and route boundaries. */
export const PendingRouteNavigationProvider = ({
  children,
}: {
  children: ReactNode;
}) => {
  const location = useLocation();
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  const [pendingRoute, setPendingRoute] = useState<PendingRoute | null>(null);

  const clear = useCallback(() => setPendingRoute(null), []);

  const request = useCallback(
    (to: To, options?: NavigateOptions) => {
      const pathname = resolvePath(to, location.pathname).pathname;
      if (pathname !== location.pathname) {
        setPendingRoute({ pathname, sourceKey: location.key });
      } else {
        setPendingRoute(null);
      }
      return navigate(to, options);
    },
    [location.key, location.pathname, navigate],
  );

  const complete = useCallback((pathname: string) => {
    setPendingRoute((current) =>
      current?.pathname === pathname ? null : current,
    );
  }, []);

  useEffect(() => {
    window.addEventListener("popstate", clear);
    return () => window.removeEventListener("popstate", clear);
  }, [clear]);

  useEffect(() => {
    if (!pendingRoute || location.key === pendingRoute.sourceKey) return;
    if (
      navigationType === "POP" ||
      location.pathname !== pendingRoute.pathname
    ) {
      setPendingRoute(null);
    }
  }, [location.key, location.pathname, navigationType, pendingRoute]);

  const value = useMemo(
    () => ({
      pathname: pendingRoute?.pathname ?? null,
      request,
      complete,
      clear,
    }),
    [clear, complete, pendingRoute, request],
  );

  return (
    <PendingRouteNavigationContext.Provider value={value}>
      {children}
    </PendingRouteNavigationContext.Provider>
  );
};

export const usePendingRouteNavigation = () => {
  const context = useContext(PendingRouteNavigationContext);
  if (!context) {
    throw new Error(
      "usePendingRouteNavigation must be used within PendingRouteNavigationProvider.",
    );
  }
  return context;
};

export const isUnmodifiedLeftClick = (
  event: ReactMouseEvent<HTMLAnchorElement>,
) =>
  !event.defaultPrevented &&
  event.button === 0 &&
  !event.metaKey &&
  !event.altKey &&
  !event.ctrlKey &&
  !event.shiftKey;

type PendingNavigationLinkProps = Omit<LinkProps, "children" | "onClick"> & {
  children: ReactNode | ((pending: boolean) => ReactNode);
  pendingLabel: string;
  onClick?: MouseEventHandler<HTMLAnchorElement>;
  renderPendingIndicator?: (pending: boolean) => ReactNode;
};

/**
 * Internal route link that shows acceptance before starting navigation. It
 * leaves modified clicks to the browser and uses the nearest pending-route
 * provider when one exists, so redirects and route completion share its
 * lifecycle.
 */
export const PendingNavigationLink = forwardRef<HTMLAnchorElement, PendingNavigationLinkProps>(({
  pendingLabel,
  children,
  renderPendingIndicator,
  onClick,
  to,
  state,
  replace,
  relative,
  preventScrollReset,
  reloadDocument,
  viewTransition,
  ...linkProps
}, ref) => {
  const context = useContext(PendingRouteNavigationContext);
  const location = useLocation();
  const navigate = useNavigate();
  const [isPending, setIsPending] = useState(false);
  const pendingRef = useRef(false);
  const timeoutRef = useRef<number | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const sourceLocationKeyRef = useRef<string | null>(null);

  const clearPending = useCallback(() => {
    if (!pendingRef.current && timeoutRef.current === null && animationFrameRef.current === null) return;
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    if (animationFrameRef.current !== null) {
      window.cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
    pendingRef.current = false;
    sourceLocationKeyRef.current = null;
    setIsPending(false);
  }, []);

  useEffect(() => () => {
    if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
    if (animationFrameRef.current !== null) window.cancelAnimationFrame(animationFrameRef.current);
  }, []);

  useEffect(() => {
    const clearOnHistoryNavigation = () => clearPending();
    window.addEventListener("popstate", clearOnHistoryNavigation);
    return () => window.removeEventListener("popstate", clearOnHistoryNavigation);
  }, [clearPending]);

  useEffect(() => {
    if (isPending && sourceLocationKeyRef.current !== location.key) {
      clearPending();
    }
  }, [clearPending, isPending, location.key]);

  const handleClick: MouseEventHandler<HTMLAnchorElement> = (event) => {
    onClick?.(event);
    if (event.defaultPrevented || !isUnmodifiedLeftClick(event)) return;
    if (
      (event.currentTarget.target && event.currentTarget.target !== "_self") ||
      event.currentTarget.hasAttribute("download")
    ) return;
    if (reloadDocument) return;
    if (pendingRef.current) {
      event.preventDefault();
      return;
    }

    event.preventDefault();
    pendingRef.current = true;
    sourceLocationKeyRef.current = location.key;
    setIsPending(true);
    const startNavigation = () => {
      animationFrameRef.current = null;
      timeoutRef.current = null;
      if (!pendingRef.current) return;
      try {
        const options = {
          state,
          replace,
          relative,
          preventScrollReset,
          viewTransition,
        } satisfies NavigateOptions;
        const result = context
          ? context.request(to, options)
          : navigate(to, options);
        void Promise.resolve(result).catch(() => {
          clearPending();
          context?.clear();
        });
      } catch {
        clearPending();
        context?.clear();
      }
    };
    if (typeof window.requestAnimationFrame === "function") {
      animationFrameRef.current = window.requestAnimationFrame(startNavigation);
    } else {
      timeoutRef.current = window.setTimeout(startNavigation, 0);
    }
  };

  const indicator = renderPendingIndicator
    ? renderPendingIndicator(isPending)
    : isPending && typeof children !== "function"
      ? <LoaderCircle aria-hidden="true" className="size-4 shrink-0 animate-spin" />
      : null;

  return (
    <Link
      ref={ref}
      {...linkProps}
      to={to}
      state={state}
      replace={replace}
      relative={relative}
      preventScrollReset={preventScrollReset}
      reloadDocument={reloadDocument}
      viewTransition={viewTransition}
      aria-label={linkProps["aria-label"] ?? pendingLabel}
      aria-busy={isPending || undefined}
      aria-disabled={isPending || undefined}
      onClick={handleClick}
    >
      {indicator}
      {typeof children === "function" ? children(isPending) : children}
      {isPending ? (
        <span className="sr-only" role="status" aria-live="polite">
          Opening {pendingLabel}.
        </span>
      ) : null}
    </Link>
  );
});
PendingNavigationLink.displayName = "PendingNavigationLink";

export const PendingRouteReady = ({ routePath }: { routePath: string }) => {
  const { pathname, complete } = usePendingRouteNavigation();
  const location = useLocation();
  const routeIsReady = Boolean(
    pathname &&
    (pathname === routePath || pathname.startsWith(`${routePath}/`)) &&
    (location.pathname === routePath ||
      location.pathname.startsWith(`${routePath}/`)),
  );

  useLayoutEffect(() => {
    if (pathname && routeIsReady) complete(pathname);
  }, [complete, pathname, routeIsReady]);

  return null;
};
