import {
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useLocation } from "react-router-dom";
import {
  CircleAlert,
  Home as HomeIcon,
  LogOut,
  Maximize2,
  Menu as MenuIcon,
  Minimize2,
  SlidersHorizontal,
} from "lucide-react";
import Button from "../Button/Button";
import Icon from "../Icon/Icon";
import Menu from "../Menu/Menu";
import Modal from "../Modal/Modal";
import { interfaceZoomMenuItem } from "../InterfaceZoomMenuControl/InterfaceZoomMenuControl";
import { useAboutChangelogMenu } from "../../hooks/useAboutChangelogMenu";
import { useInterfaceZoom } from "../../hooks/useInterfaceZoom";
import { GlobalInfoContext } from "../../context/globalInfo";
import type { MenuItemType } from "../../types";
import { getPlatformCapabilities } from "../../utils/platformCapabilities";
import InterfaceZoomMenuControl from "../InterfaceZoomMenuControl/InterfaceZoomMenuControl";

export type HomeToolbarMenuProps = {
  /** Inserted after optional Home, before Changelog and About */
  extraMenuItems?: MenuItemType[];
  /** Replaces the dropdown trigger and content on narrow screens. */
  mobileMenuRenderer?: (menuItems: MenuItemType[]) => ReactNode;
  /** Workspace shells may use the same complete drawer at every width. */
  menuRenderer?: (menuItems: MenuItemType[], updateReady: boolean) => ReactNode;
};

const HomeToolbarMenu = ({
  extraMenuItems,
  mobileMenuRenderer,
  menuRenderer,
}: HomeToolbarMenuProps = {}) => {
  const { pathname } = useLocation();
  const capabilities = getPlatformCapabilities();
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const hideHomeMenuItem = pathname === "/home";
  const { loginState, sessionKind, exitGuestMode } =
    useContext(GlobalInfoContext) || {};
  const isGuest = loginState === "guest";
  const mayOpenHomeDirectly =
    isGuest ||
    (loginState === "success" &&
      (sessionKind === "human" || sessionKind === "workstation"));
  const { aboutChangelogMenuItems, aboutChangelogModals, updateReadyVersion } =
    useAboutChangelogMenu();
  useInterfaceZoom();

  const nativePreferencesMenuItem = useMemo<MenuItemType>(
    () => ({
      element: (
        <div className="flex items-center gap-2 max-md:min-h-12">
          <Icon svg={SlidersHorizontal} color="#d1d5dc" />
          Preferences
        </div>
      ),
      onClick: () => setPreferencesOpen(true),
    }),
    [],
  );

  const homeMenuItem = useMemo((): MenuItemType => {
    return {
      element: (
        <div className="flex items-center gap-2 max-md:min-h-12">
          <Icon svg={HomeIcon} color="#d1d5dc" />
          Home
        </div>
      ),
      to: mayOpenHomeDirectly ? "/home" : "/",
    };
  }, [mayOpenHomeDirectly]);

  const exitDemoMenuItem = useMemo((): MenuItemType | null => {
    if (!isGuest) {
      return null;
    }
    return {
      element: (
        <div className="flex items-center gap-2 max-md:min-h-12">
          <Icon svg={LogOut} color="#d1d5dc" />
          Return to start
        </div>
      ),
      onClick: () => {
        void exitGuestMode?.();
      },
    };
  }, [exitGuestMode, isGuest]);

  const [isFullscreen, setIsFullscreen] = useState(() =>
    Boolean(document.fullscreenElement),
  );
  useEffect(() => {
    const updateFullscreen = () =>
      setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", updateFullscreen);
    return () =>
      document.removeEventListener("fullscreenchange", updateFullscreen);
  }, []);

  const canFullscreen = Boolean(
    document.fullscreenEnabled &&
    typeof document.documentElement.requestFullscreen === "function" &&
    typeof document.exitFullscreen === "function",
  );
  const fullscreenMenuItem = useMemo((): MenuItemType | null => {
    if (!canFullscreen && !isFullscreen) return null;
    return {
      element: (
        <div className="flex items-center gap-2 max-md:min-h-12">
          <Icon svg={isFullscreen ? Minimize2 : Maximize2} color="#d1d5dc" />
          {isFullscreen ? "Exit full screen" : "Enter full screen"}
        </div>
      ),
      onClick: () => {
        const transition = document.fullscreenElement
          ? document.exitFullscreen()
          : document.documentElement.requestFullscreen();
        void transition.catch(() => undefined);
      },
    };
  }, [canFullscreen, isFullscreen]);

  const menuItems = useMemo(() => {
    const trailing = [
      ...(exitDemoMenuItem ? [exitDemoMenuItem] : []),
      ...(extraMenuItems ?? []),
      ...aboutChangelogMenuItems,
      capabilities.surface === "capacitor"
        ? nativePreferencesMenuItem
        : interfaceZoomMenuItem,
      interfaceZoomMenuItem,
      ...(fullscreenMenuItem ? [fullscreenMenuItem] : []),
    ];
    if (hideHomeMenuItem) {
      return trailing;
    }
    return [homeMenuItem, ...trailing];
  }, [
    aboutChangelogMenuItems,
    capabilities.surface,
    exitDemoMenuItem,
    extraMenuItems,
    fullscreenMenuItem,
    hideHomeMenuItem,
    homeMenuItem,
    nativePreferencesMenuItem,
  ]);

  return (
    <>
      {menuRenderer ? (
        menuRenderer(menuItems, Boolean(updateReadyVersion))
      ) : (
        <>
          <div className={mobileMenuRenderer ? "hidden sm:block" : undefined}>
            <Menu
              menuItems={menuItems}
              align="start"
              TriggeringButton={
                <Button
                  variant="tertiary"
                  className="w-fit max-md:min-h-[44px] max-md:min-w-[44px] max-md:p-2"
                  aria-label="Open menu"
                  svg={MenuIcon}
                  iconSize="md"
                  gap="gap-1.5"
                >
                  Menu
                  {updateReadyVersion ? (
                    <Icon svg={CircleAlert} color="#f59e0b" size="sm" />
                  ) : null}
                </Button>
              }
            />
          </div>
          {mobileMenuRenderer ? (
            <div className="sm:hidden">{mobileMenuRenderer(menuItems)}</div>
          ) : null}
        </>
      )}
      {aboutChangelogModals}
      {capabilities.surface === "capacitor" ? (
        <Modal
          isOpen={preferencesOpen}
          onClose={() => setPreferencesOpen(false)}
          title="Preferences"
          description="Adjust the interface size for this device."
          size="sm"
        >
          <h2 className="mb-2 text-sm font-semibold text-white">Appearance</h2>
          <InterfaceZoomMenuControl />
        </Modal>
      ) : null}
    </>
  );
};

export default HomeToolbarMenu;
