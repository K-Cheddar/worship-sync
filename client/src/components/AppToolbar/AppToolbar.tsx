import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import type { MenuItemType } from "../../types";
import { GlobalInfoContext } from "../../context/globalInfo";
import { resolveChurchToolbarLogoUrls, type ChurchToolbarLogoUrls } from "../../utils/churchBranding";
import { cn } from "../../utils/cnHelper";
import { useContext } from "react";
import UserSection from "../../containers/Toolbar/ToolbarElements/UserSection";
import { ChurchLogoImg } from "../ChurchLogoImg";
import HomeToolbarMenu from "../HomeToolbarMenu/HomeToolbarMenu";
import Icon from "../Icon/Icon";

type AppToolbarProps = {
  title: ReactNode;
  icon?: LucideIcon;
  iconColorClass?: string;
  description?: string;
  toolbarLogos?: ChurchToolbarLogoUrls | null;
  churchName?: string | null;
  actions?: ReactNode;
  navigation?: ReactNode;
  centerBrand?: ReactNode;
  extraMenuItems?: MenuItemType[];
  mobileNavigation?: (menuItems: MenuItemType[]) => ReactNode;
  workspaceNavigation?: (menuItems: MenuItemType[], updateReady: boolean) => ReactNode;
  mobileTitle?: string;
  compactOnMobile?: boolean;
  centerTitleOnMobile?: boolean;
  showNavigation?: boolean;
  showAccount?: boolean;
};

/** The one application header for ordinary signed-in pages. */
const AppToolbar = ({
  title,
  icon,
  iconColorClass = "text-orange-400",
  description,
  toolbarLogos,
  churchName,
  actions,
  navigation,
  centerBrand,
  extraMenuItems,
  mobileNavigation,
  workspaceNavigation,
  mobileTitle,
  compactOnMobile = false,
  centerTitleOnMobile = false,
  showNavigation = true,
  showAccount = true,
}: AppToolbarProps) => {
  const globalInfo = useContext(GlobalInfoContext);
  const logos = toolbarLogos ?? resolveChurchToolbarLogoUrls(globalInfo?.churchBranding);
  const church = churchName ?? globalInfo?.churchName;
  const compactLogoUrl = logos?.compact?.trim() || "";
  const expandedLogoUrl = logos?.expanded?.trim() || compactLogoUrl;
  const hasDistinctExpandedLogo = Boolean(compactLogoUrl) && compactLogoUrl !== expandedLogoUrl;
  const logoAlt = church?.trim() ? `${church.trim()} logo` : "Church logo";

  return (
    <header
      aria-label="Application header"
      data-app-toolbar
      data-testid="app-toolbar"
      className={cn(
        "relative grid h-[calc(48px+var(--app-safe-area-top))] min-h-[calc(48px+var(--app-safe-area-top))] w-full shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b border-gray-700 pt-[var(--app-safe-area-top)] pb-0 text-base app-toolbar-safe-padding",
        compactOnMobile
          ? "sm:grid-cols-[minmax(0,1fr)_auto] sm:text-base lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] lg:gap-4 lg:text-lg"
          : "app-toolbar-safe-padding-regular sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:gap-4 sm:text-lg",
      )}
    >
      <div className="flex min-w-0 items-center gap-1 justify-self-start sm:gap-3">
        {navigation !== undefined ? navigation : showNavigation ? (
          <HomeToolbarMenu
            extraMenuItems={extraMenuItems}
            mobileMenuRenderer={mobileNavigation}
            menuRenderer={workspaceNavigation}
          />
        ) : null}
        <div
          role="heading"
          aria-level={1}
          aria-label={typeof title === "string" ? title : undefined}
          data-testid="app-toolbar-title"
          className={cn(
            "flex min-w-0 items-center gap-1 truncate text-sm font-semibold sm:gap-2 sm:text-lg",
            compactOnMobile && "hidden lg:flex",
            centerTitleOnMobile && "max-sm:absolute max-sm:left-1/2 max-sm:max-w-[45vw] max-sm:-translate-x-1/2",
          )}
        >
          {icon ? <Icon svg={icon} size="sm" className={cn("shrink-0 sm:size-5", iconColorClass)} /> : null}
          {typeof title === "string" ? (
            <>
              <span className="truncate sm:hidden">{mobileTitle ?? title}</span>
              <span className="hidden truncate sm:inline">{title}</span>
            </>
          ) : <span className="min-w-0 truncate">{title}</span>}
        </div>
        {description ? <p className="hidden min-w-0 truncate text-xs text-gray-400 sm:block">{description}</p> : null}
      </div>

      <div className={cn(
        "hidden max-w-[min(26rem,calc(100vw-10rem))] justify-center justify-self-center px-1",
        compactOnMobile ? "lg:flex" : "sm:flex",
      )}>
        <div className="flex min-w-0 items-center justify-center gap-2">
          {centerBrand}
          {compactLogoUrl ? (
            hasDistinctExpandedLogo ? (
              <>
                <ChurchLogoImg src={compactLogoUrl} alt={logoAlt} variant="account-header" className="lg:hidden" />
                <ChurchLogoImg src={expandedLogoUrl} alt={logoAlt} variant="account-header" className="hidden lg:block" />
              </>
            ) : <ChurchLogoImg src={compactLogoUrl} alt={logoAlt} variant="account-header" />
          ) : null}
        </div>
      </div>

      <div className="flex min-w-0 flex-nowrap items-center justify-end justify-self-end gap-2 lg:gap-4">
        {actions}
        {showAccount ? <UserSection variant="toolbarCompact" /> : null}
      </div>
    </header>
  );
};

export default AppToolbar;
