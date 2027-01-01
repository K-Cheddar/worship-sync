import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type TransitionEvent, type UIEvent } from "react";
import { useLocation } from "react-router-dom";
import type { LucideIcon } from "lucide-react";
import AppToolbar from "../AppToolbar/AppToolbar";
import PrimaryNavigation from "../PrimaryNavigation/PrimaryNavigation";
import { cn } from "../../utils/cnHelper";
import { PRIMARY_NAVIGATION_CLEARANCE_CLASS } from "../PrimaryNavigation/primaryNavigationShell";
import type { MenuItemType } from "../../types";
import type { ChurchToolbarLogoUrls } from "../../utils/churchBranding";
import type { ContextualPrimaryNavigation } from "../../utils/primaryNavigation";

type AppWorkspaceShellProps = {
  title: string;
  mobileTitle?: string;
  centerTitleOnMobile?: boolean;
  icon: LucideIcon;
  iconColorClass?: string;
  toolbarLogos?: ChurchToolbarLogoUrls | null;
  churchName?: string | null;
  scrollbarWidth?: string | number;
  toolbarActions?: ReactNode;
  /** A lightweight navigation control for public workspaces without app menus. */
  toolbarNavigation?: ReactNode;
  /** Replaces the standard dropdown menu on narrow screens. */
  mobileNavigation?: (menuItems: MenuItemType[]) => ReactNode;
  workspaceNavigation?: (menuItems: MenuItemType[], updateReady: boolean) => ReactNode;
  collapseMobileHeader?: boolean;
  compactMobileToolbar?: boolean;
  /** Hide signed-in account controls on accountless public workspaces. */
  showUserSection?: boolean;
  showPrimaryNavigation?: boolean;
  /** Replaces global destinations with the current workspace's authorized groups. */
  contextualPrimaryNavigation?: ContextualPrimaryNavigation;
  className?: string;
  children: ReactNode;
};

type HeaderTransitionHandlers = {
  onTransitionRun: (event: TransitionEvent<HTMLElement>) => void;
  onTransitionEnd: (event: TransitionEvent<HTMLElement>) => void;
  onTransitionCancel: (event: TransitionEvent<HTMLElement>) => void;
};

type CollapsibleWorkspaceContentProps = {
  pathname: string;
  renderHeader: (collapsed: boolean, transitionHandlers: HeaderTransitionHandlers) => ReactNode;
  children: ReactNode;
  showPrimaryNavigation: boolean;
};

/** Owns scroll state and listeners only for shells that opt into header collapse. */
const CollapsibleWorkspaceContent = ({ pathname, renderHeader, children, showPrimaryNavigation }: CollapsibleWorkspaceContentProps) => {
  const [collapsedAtPath, setCollapsedAtPath] = useState<string | null>(null);
  const collapsed = collapsedAtPath === pathname;
  const contentRef = useRef<HTMLDivElement>(null);
  const scrollOwnerRef = useRef<HTMLElement | null>(null);
  const scrollPositionRef = useRef(0);
  const upwardScrollDistanceRef = useRef(0);
  const headerTransitioningRef = useRef(false);
  const transitionRebaseFrameRef = useRef<number | null>(null);
  const pointerDownRef = useRef(false);
  const pointerFocusRevealPendingRef = useRef(false);
  const pointerFocusFallbackRef = useRef<number | null>(null);
  const pointerFocusRevealFrameRef = useRef<number | null>(null);

  const resolveScrollOwner = (target: EventTarget | null) => {
    if (!(target instanceof Element)) return null;
    for (let current: Element | null = target; current && contentRef.current?.contains(current); current = current.parentElement) {
      if (!(current instanceof HTMLElement)) continue;
      const element = current;
      const ownerType = element.dataset.mobileHeaderScrollOwner;
      if (ownerType === "page" || ownerType === "workspace") return element;
      const overflowY = getComputedStyle(element).overflowY;
      if ((overflowY === "auto" || overflowY === "scroll") && element.scrollHeight > element.clientHeight) {
        return null;
      }
    }
    return null;
  };

  const noteScrollOwnerInteraction = (target: EventTarget | null, preservePosition = false) => {
    const owner = resolveScrollOwner(target);
    if (!owner) return;
    if (owner !== scrollOwnerRef.current) {
      scrollOwnerRef.current = owner;
      upwardScrollDistanceRef.current = 0;
    }
    if (!preservePosition) scrollPositionRef.current = owner.scrollTop;
  };

  const resetScrollTracking = useCallback(() => {
    if (transitionRebaseFrameRef.current !== null) {
      cancelAnimationFrame(transitionRebaseFrameRef.current);
      transitionRebaseFrameRef.current = null;
    }
    const owner = contentRef.current?.querySelector<HTMLElement>(
      '[data-mobile-header-scroll-owner="workspace"]',
    ) ?? null;
    scrollOwnerRef.current = owner;
    scrollPositionRef.current = owner?.scrollTop ?? 0;
    upwardScrollDistanceRef.current = 0;
    headerTransitioningRef.current = false;
    pointerDownRef.current = false;
    pointerFocusRevealPendingRef.current = false;
    if (pointerFocusFallbackRef.current !== null) {
      window.clearTimeout(pointerFocusFallbackRef.current);
      pointerFocusFallbackRef.current = null;
    }
    if (pointerFocusRevealFrameRef.current !== null) {
      cancelAnimationFrame(pointerFocusRevealFrameRef.current);
      pointerFocusRevealFrameRef.current = null;
    }
  }, []);

  useLayoutEffect(() => {
    setCollapsedAtPath(null);
    resetScrollTracking();
  }, [pathname, resetScrollTracking]);

  useLayoutEffect(() => () => {
    if (transitionRebaseFrameRef.current !== null) {
      cancelAnimationFrame(transitionRebaseFrameRef.current);
    }
  }, []);

  useEffect(() => {
    const finishPointerInteraction = () => {
      pointerDownRef.current = false;
      if (!pointerFocusRevealPendingRef.current) return;
      if (pointerFocusFallbackRef.current !== null) {
        window.clearTimeout(pointerFocusFallbackRef.current);
      }
      pointerFocusFallbackRef.current = window.setTimeout(() => {
        pointerFocusFallbackRef.current = null;
        if (!pointerFocusRevealPendingRef.current) return;
        pointerFocusRevealPendingRef.current = false;
        setCollapsedAtPath(null);
      }, 120);
    };
    window.addEventListener("pointerup", finishPointerInteraction, true);
    window.addEventListener("pointercancel", finishPointerInteraction, true);
    return () => {
      window.removeEventListener("pointerup", finishPointerInteraction, true);
      window.removeEventListener("pointercancel", finishPointerInteraction, true);
      if (pointerFocusFallbackRef.current !== null) window.clearTimeout(pointerFocusFallbackRef.current);
      if (pointerFocusRevealFrameRef.current !== null) cancelAnimationFrame(pointerFocusRevealFrameRef.current);
    };
  }, []);

  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!window.matchMedia("(max-width: 1023px)").matches || !(target instanceof HTMLElement) || target.scrollHeight <= target.clientHeight) return;
    if (target !== scrollOwnerRef.current) {
      if (target.dataset.mobileHeaderScrollOwner !== "page") return;
      scrollOwnerRef.current = target;
      scrollPositionRef.current = target.scrollTop;
      upwardScrollDistanceRef.current = 0;
      return;
    }
    const next = Math.max(0, target.scrollTop);
    const previous = scrollPositionRef.current;
    scrollPositionRef.current = next;
    if (headerTransitioningRef.current) {
      upwardScrollDistanceRef.current = 0;
      return;
    }
    if (document.activeElement?.matches('input, textarea, select, [contenteditable="true"]') ||
      document.querySelector('[role="dialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]')) {
      upwardScrollDistanceRef.current = 0;
      return;
    }
    const delta = next - previous;
    if (delta < 0) {
      upwardScrollDistanceRef.current += Math.abs(delta);
      if (next <= 0 || upwardScrollDistanceRef.current >= 48) {
        upwardScrollDistanceRef.current = 0;
        setCollapsedAtPath(null);
      }
    } else if (delta > 0) {
      upwardScrollDistanceRef.current = 0;
      if (next > 64) setCollapsedAtPath(pathname);
    }
  };

  const handleHeaderTransition = (event: TransitionEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget || event.propertyName !== "grid-template-rows") return;
    upwardScrollDistanceRef.current = 0;
    if (event.type === "transitionrun") {
      if (transitionRebaseFrameRef.current !== null) {
        cancelAnimationFrame(transitionRebaseFrameRef.current);
        transitionRebaseFrameRef.current = null;
      }
      headerTransitioningRef.current = true;
      scrollPositionRef.current = scrollOwnerRef.current?.scrollTop ?? 0;
      return;
    }
    if (event.type === "transitioncancel") {
      if (transitionRebaseFrameRef.current !== null) {
        cancelAnimationFrame(transitionRebaseFrameRef.current);
        transitionRebaseFrameRef.current = null;
      }
      scrollPositionRef.current = scrollOwnerRef.current?.scrollTop ?? 0;
      headerTransitioningRef.current = false;
      return;
    }
    headerTransitioningRef.current = true;
    let stableFrames = 0;
    let previousScrollTop = scrollOwnerRef.current?.scrollTop ?? 0;
    const rebaseWhenStable = () => {
      const nextScrollTop = scrollOwnerRef.current?.scrollTop ?? 0;
      if (nextScrollTop === previousScrollTop) stableFrames += 1;
      else {
        previousScrollTop = nextScrollTop;
        stableFrames = 0;
      }
      scrollPositionRef.current = nextScrollTop;
      if (stableFrames >= 2) {
        transitionRebaseFrameRef.current = null;
        headerTransitioningRef.current = false;
        return;
      }
      transitionRebaseFrameRef.current = requestAnimationFrame(rebaseWhenStable);
    };
    transitionRebaseFrameRef.current = requestAnimationFrame(rebaseWhenStable);
  };

  return (
    <div
      ref={contentRef}
      className="mx-auto flex min-h-0 w-full flex-1 flex-col"
      onScrollCapture={handleScroll}
      onWheelCapture={(event) => noteScrollOwnerInteraction(event.target, true)}
      onTouchStartCapture={(event) => noteScrollOwnerInteraction(event.target)}
      onKeyDownCapture={(event) => noteScrollOwnerInteraction(event.target)}
      onPointerMoveCapture={(event) => noteScrollOwnerInteraction(event.target)}
      onPointerDownCapture={(event) => {
        pointerDownRef.current = true;
        noteScrollOwnerInteraction(event.target);
      }}
      onFocusCapture={() => {
        if (pointerDownRef.current) {
          pointerFocusRevealPendingRef.current = true;
          return;
        }
        setCollapsedAtPath(null);
      }}
      onClickCapture={() => {
        if (!pointerFocusRevealPendingRef.current) return;
        pointerFocusRevealPendingRef.current = false;
        if (pointerFocusFallbackRef.current !== null) {
          window.clearTimeout(pointerFocusFallbackRef.current);
          pointerFocusFallbackRef.current = null;
        }
        pointerFocusRevealFrameRef.current = requestAnimationFrame(() => {
          pointerFocusRevealFrameRef.current = null;
          setCollapsedAtPath(null);
        });
      }}
    >
      {renderHeader(collapsed, {
        onTransitionRun: handleHeaderTransition,
        onTransitionEnd: handleHeaderTransition,
        onTransitionCancel: handleHeaderTransition,
      })}
      <div className={cn("safe-area-workspace-body flex min-h-0 flex-1 flex-col", showPrimaryNavigation && "safe-area-workspace-body-with-nav")}>
        {children}
      </div>
    </div>
  );
};

/** Shared full-window shell for pages with a fixed toolbar and workspace body. */
const AppWorkspaceShell = ({
  title,
  mobileTitle,
  centerTitleOnMobile = false,
  icon,
  iconColorClass = "text-orange-400",
  toolbarLogos,
  churchName,
  scrollbarWidth,
  toolbarActions,
  toolbarNavigation,
  mobileNavigation,
  workspaceNavigation,
  collapseMobileHeader = false,
  compactMobileToolbar = false,
  showUserSection = true,
  showPrimaryNavigation = false,
  contextualPrimaryNavigation,
  className,
  children,
}: AppWorkspaceShellProps) => {
  const { pathname } = useLocation();
  const renderHeader = (
    collapsed: boolean,
    transitionHandlers?: HeaderTransitionHandlers,
  ) => (
    <div
      {...transitionHandlers}
      data-testid="workspace-header-region"
      className={cn(
        collapseMobileHeader
          ? "grid shrink-0 grid-rows-[1fr] transition-[grid-template-rows] duration-200 motion-reduce:transition-none"
          : "contents",
        collapsed && "max-lg:grid-rows-[0fr]",
      )}
    >
      <div className={collapseMobileHeader ? "min-h-0 overflow-hidden" : "contents"}>
        <AppToolbar
          title={title}
          mobileTitle={mobileTitle}
          icon={icon}
          iconColorClass={iconColorClass}
          toolbarLogos={toolbarLogos}
          churchName={churchName}
          actions={toolbarActions}
          navigation={toolbarNavigation}
          mobileNavigation={mobileNavigation}
          workspaceNavigation={workspaceNavigation}
          compactOnMobile={compactMobileToolbar}
          centerTitleOnMobile={centerTitleOnMobile}
          showAccount={showUserSection}
        />
      </div>
    </div>
  );

  return (
    <main
      className={cn(
        "flex h-dvh min-h-0 flex-col overflow-hidden bg-homepage-canvas text-white",
        showPrimaryNavigation && PRIMARY_NAVIGATION_CLEARANCE_CLASS,
        className,
      )}
      style={{ "--scrollbar-width": scrollbarWidth } as CSSProperties}
    >
      {collapseMobileHeader ? (
        <CollapsibleWorkspaceContent pathname={pathname} renderHeader={renderHeader} showPrimaryNavigation={showPrimaryNavigation}>
          {children}
        </CollapsibleWorkspaceContent>
      ) : (
        <div className="mx-auto flex min-h-0 w-full flex-1 flex-col">
          {renderHeader(false)}
          <div className={cn("safe-area-workspace-body flex min-h-0 flex-1 flex-col", showPrimaryNavigation && "safe-area-workspace-body-with-nav")}>
            {children}
          </div>
        </div>
      )}
      {showPrimaryNavigation ? (
        <PrimaryNavigation contextual={contextualPrimaryNavigation} />
      ) : null}
    </main>
  );
};

export default AppWorkspaceShell;
