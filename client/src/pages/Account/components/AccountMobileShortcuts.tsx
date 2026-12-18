import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { Tabs, TabsList, TabsTrigger } from "../../../components/ui/tabs";
import {
  getActiveAccountNavGroup,
  getActiveAccountSection,
  getVisibleAccountNavGroups,
} from "../accountConstants";
import {
  usePendingRouteNavigation,
} from "../../../hooks/usePendingRouteNavigation";

type AccountMobileShortcutsProps = {
  children?: ReactNode;
};

/** Mobile group shortcuts and route tabs, kept outside the administration scrollport. */
const AccountMobileShortcuts = ({ children }: AccountMobileShortcutsProps) => {
  const { pathname } = useLocation();
  const { pathname: pendingPathname, request } = usePendingRouteNavigation();
  const groups = getVisibleAccountNavGroups();
  const activePath = pendingPathname || pathname;
  const activeGroup = getActiveAccountNavGroup(activePath, groups);
  const activeSection = getActiveAccountSection(activePath, groups);
  const tabsRef = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const shell = tabsRef.current;
    const strip = shell?.querySelector<HTMLElement>('[role="tablist"]');
    if (!shell || !strip) return;

    const revealSelected = () => {
      const selected = strip.querySelector<HTMLElement>('[data-state="active"]');
      if (!selected) return;
      const tab = selected.getBoundingClientRect();
      const viewport = shell.getBoundingClientRect();
      if (tab.left < viewport.left) strip.scrollLeft += tab.left - viewport.left;
      else if (tab.right > viewport.right) strip.scrollLeft += tab.right - viewport.right;
    };

    revealSelected();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(revealSelected);
    observer.observe(shell);
    observer.observe(strip);
    const selected = strip.querySelector<HTMLElement>('[data-state="active"]');
    if (selected) observer.observe(selected);
    return () => observer.disconnect();
  }, [activePath, activeGroup.id, activeSection.path]);

  return (
    <>
      <Tabs
        value={activeSection.path}
        onValueChange={request}
        className="contents"
      >
        <nav
          ref={tabsRef}
          aria-label={`${activeGroup.label} pages`}
          className="shrink-0 bg-gray-950 lg:hidden"
        >
          <TabsList variant="navigation" aria-label={`${activeGroup.label} pages`}>
            {activeGroup.sections.map((section) => (
              <TabsTrigger
                key={section.path}
                value={section.path}
                aria-busy={pendingPathname && activeSection.id === section.id ? true : undefined}
              >
                {section.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </nav>
      </Tabs>
      {children}
    </>
  );
};

export default AccountMobileShortcuts;
