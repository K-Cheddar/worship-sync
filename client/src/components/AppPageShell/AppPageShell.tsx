import type { CSSProperties, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import AppToolbar from "../AppToolbar/AppToolbar";
import PrimaryNavigation from "../PrimaryNavigation/PrimaryNavigation";
import { useSelector } from "../../hooks";
import type { RootState } from "../../store/store";
import { cn } from "../../utils/cnHelper";
import { PRIMARY_NAVIGATION_CLEARANCE_CLASS } from "../PrimaryNavigation/primaryNavigationShell";

/**
 * Chrome for a signed-in, full-page product surface: the app menu, a title, and
 * the user popover, over a scrolling body.
 *
 * Distinct from `AuthScreenMain`, which is the pre-app shell (sign in, invite,
 * password reset, bootstrap splash) and deliberately has no navigation. A
 * product page rendered in that shell strands the reader with no way back.
 *
 * Scrolling lives on the inner section, not the page: `html` / `body` / `#root`
 * are `overflow: hidden`, and the outer `main` is a bounded `h-dvh` so the
 * header stays put while the body scrolls under it.
 *
 * All ordinary signed-in pages use AppToolbar for their application header.
 */
const AppPageShell = ({
  title,
  icon,
  iconColorClass = "text-orange-300",
  description,
  children,
  showAccountNavigation = true,
  showPrimaryNavigation = false,
  contentClassName,
}: {
  title: string;
  icon?: LucideIcon;
  iconColorClass?: string;
  description?: string;
  children: ReactNode;
  showAccountNavigation?: boolean;
  showPrimaryNavigation?: boolean;
  contentClassName?: string;
}) => {
  const scrollbarWidth = useSelector(
    (state: RootState) => state.undoable.present.preferences.scrollbarWidth,
  );

  return (
    <main
      className={cn(
        "flex h-dvh min-h-0 flex-col overflow-hidden bg-homepage-canvas text-white",
        showPrimaryNavigation && PRIMARY_NAVIGATION_CLEARANCE_CLASS,
      )}
      style={{ "--scrollbar-width": scrollbarWidth } as CSSProperties}
    >
      <div className="mx-auto flex min-h-0 w-full flex-1 flex-col">
        <AppToolbar
          title={title}
          icon={icon}
          iconColorClass={iconColorClass}
          description={description}
          showNavigation={showAccountNavigation}
          showAccount={showAccountNavigation}
        />

        <section
          className={cn(
            "safe-area-app-page-content mx-auto mt-3 flex min-h-0 w-full flex-1 flex-col overflow-y-auto overscroll-y-contain lg:mt-4",
            showPrimaryNavigation && "safe-area-app-page-content-with-nav",
            contentClassName,
          )}
        >
          {children}
        </section>
      </div>
      {showPrimaryNavigation ? <PrimaryNavigation /> : null}
    </main>
  );
};

export default AppPageShell;
