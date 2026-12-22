import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import {
  Tabs,
  TabsList,
  TabsTrigger,
} from "../../../components/ui/tabs";
import { useTeamsPage } from "../TeamsPageContext";
import {
  usePendingTeamsNavigation,
  useTeamsNavigationGuard,
} from "../TeamsNavigationGuardContext";
import {
  getAvailableTeamsNavGroups,
  matchesTeamsNavPath,
} from "../teamsNavSections";

type TeamsMobileShortcutsProps = {
  secondary?: boolean;
  /** The layout's resolved route, including the saved default for its index route. */
  activePath?: string;
  children?: ReactNode;
};

const TeamsMobileShortcuts = ({
  secondary = false,
  activePath: resolvedActivePath,
  children,
}: TeamsMobileShortcutsProps) => {
  const { availableNavSections } = useTeamsPage();
  const location = useLocation();
  const { pathname: pendingPathname } = usePendingTeamsNavigation();
  const { requestNavigation } = useTeamsNavigationGuard();
  const activePath =
    resolvedActivePath || pendingPathname || location.pathname;
  const groups = getAvailableTeamsNavGroups(availableNavSections);
  const activeGroup = groups.find((group) =>
    group.sections.some((section) => matchesTeamsNavPath(activePath, section.path)),
  );
  const activeSection = activeGroup?.sections.find((section) =>
    matchesTeamsNavPath(activePath, section.path),
  );
  const tabsRef = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    // Scroll only the tab strip, never its page or ancestor scrollports.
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
    const observer = new ResizeObserver(revealSelected);
    observer.observe(shell);
    observer.observe(strip);
    const selected = strip.querySelector<HTMLElement>('[data-state="active"]');
    if (selected) observer.observe(selected);
    return () => observer.disconnect();
  }, [activePath, activeGroup?.label, activeSection?.path]);

  if (secondary) {
    if (!activeGroup || !activeSection) return <>{children}</>;

    return (
      <>
        <Tabs
          value={activeSection.path}
          onValueChange={requestNavigation}
          className="contents"
        >
          <nav
            ref={tabsRef}
            aria-label={`${activeGroup.label} pages`}
            className="shrink-0 bg-gray-950 lg:hidden"
          >
            <TabsList
              variant="navigation"
              aria-label={`${activeGroup.label} pages`}
            >
              {activeGroup.sections.map((section) => (
                <TabsTrigger
                  key={section.path}
                  value={section.path}
                  aria-busy={
                    pendingPathname &&
                    matchesTeamsNavPath(pendingPathname, section.path)
                      ? true
                      : undefined
                  }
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
  }
  return <>{children}</>;
};

export default TeamsMobileShortcuts;
