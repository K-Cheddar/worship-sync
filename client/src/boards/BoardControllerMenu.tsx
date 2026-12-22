import { CircleAlert, Home, Menu as MenuIcon, Presentation } from "lucide-react";
import Button from "../components/Button/Button";
import Icon from "../components/Icon/Icon";
import Menu from "../components/Menu/Menu";
import { interfaceZoomMenuItem } from "../components/InterfaceZoomMenuControl/InterfaceZoomMenuControl";
import { useAboutChangelogMenu } from "../hooks/useAboutChangelogMenu";
import { useElectronWindows } from "../hooks/useElectronWindows";
import { useIdentifyOnHover } from "../hooks/useIdentifyOnHover";
import { useInterfaceZoom } from "../hooks/useInterfaceZoom";
import { buildBoardDisplayRoute, buildBoardDisplayUrl } from "./boardUtils";
import { getDisplayLabel } from "../utils/displayUtils";
import { isElectronDisplayWindowOpen } from "../utils/isElectronDisplayWindowOpen";
import { getPlatformCapabilities } from "../utils/platformCapabilities";
import { useToast } from "../context/toastContext";
import { getWindowPlacementFailureMessage } from "../utils/windowPlacementFeedback";
import type { MenuItemType } from "../types";
import type { WindowType } from "../types/electron";

export type BoardControllerMenuProps = {
  canOpenBoard: boolean;
  prepareBoardDisplay: () => void;
};

export const BoardControllerMenu = ({
  canOpenBoard,
  prepareBoardDisplay,
}: BoardControllerMenuProps) => {
  const {
    aboutChangelogMenuItems,
    aboutChangelogModals,
    updateReadyVersion,
  } = useAboutChangelogMenu();
  useInterfaceZoom();
  const {
    isElectron,
    displays,
    displayDiscoveryStatus,
    windowStates,
    refreshDisplays,
    openWindow,
    closeWindow,
    openWindowOnDisplay: placeWindowOnDisplay,
    identifyDisplay,
    identifyDisplayForWindow,
    hideIdentifyDisplay,
    cancelIdentifyDisplay,
  } = useElectronWindows();
  const { showToast } = useToast();
  const {
    getHandlers: getIdentifyHoverHandlers,
    cancel: cancelIdentifyHover,
  } = useIdentifyOnHover({
    hide: hideIdentifyDisplay,
    cancel: cancelIdentifyDisplay,
  });

  const boardWindowOpen = isElectronDisplayWindowOpen(
    isElectron,
    windowStates,
    "board",
  );

  const openWindowOnLastUsedDisplay = async (windowType: WindowType) => {
    prepareBoardDisplay();
    try {
      if (isElectron) {
        const opened = await openWindow(windowType);
        if (!opened) {
          showToast(
            "The display window could not load. Choose Recover from the display menu to try again.",
            "error",
          );
        }
      } else {
        const webRoute =
          windowType === "board" ? buildBoardDisplayRoute() : "/projector";
        const webTarget = windowType === "board" ? "_board" : "_projector";
        const webUrl =
          windowType === "board" ? buildBoardDisplayUrl() : `#${webRoute}`;
        window.open(webUrl, webTarget, "width=1280,height=720");
      }
    } catch (error) {
      console.error(error);
      showToast("The display window could not open.", "error");
    }
  };

  const openWindowOnDisplay = async (
    windowType: WindowType,
    displayId: number,
  ) => {
    prepareBoardDisplay();
    try {
      if (!isElectron) {
        await openWindowOnLastUsedDisplay(windowType);
        return;
      }

      const result = await placeWindowOnDisplay(windowType, displayId);
      const errorMessage = getWindowPlacementFailureMessage(result);
      if (errorMessage) {
        showToast(errorMessage, "error");
      }
    } catch (error) {
      console.error(error);
      showToast("The window could not be opened on that display.", "error");
    }
  };

  const buildDisplaySubItems = (windowType: WindowType) => {
    const lastUsedDisplay = {
      text: "Last Used Display",
      onClick: () => openWindowOnLastUsedDisplay(windowType),
      ...getIdentifyHoverHandlers((generation) => {
        void identifyDisplayForWindow?.(windowType, generation);
      }),
    };
    if (displayDiscoveryStatus === "loading") {
      return [lastUsedDisplay, { text: "Finding displays…", disabled: true }];
    }
    if (displayDiscoveryStatus === "error") {
      return [
        lastUsedDisplay,
        { text: "Could not find displays", disabled: true },
        { text: "Try again", onClick: () => void refreshDisplays() },
      ];
    }
    return [
      lastUsedDisplay,
      ...displays.map((display, index) => ({
        text: getDisplayLabel(display, index),
        onClick: () => openWindowOnDisplay(windowType, display.id),
        ...getIdentifyHoverHandlers((generation) => {
          void identifyDisplay?.(display.id, generation);
        }),
      })),
    ];
  };

  const displayOutputsAvailable = getPlatformCapabilities().displayOutputs;
  const boardMenuItem: MenuItemType | null = !displayOutputsAvailable
    ? null
    : canOpenBoard || boardWindowOpen
    ? {
        text: boardWindowOpen ? "Close Board" : "Open Board",
        element: (
          <div className="flex items-center gap-2 max-md:min-h-12">
            <Icon svg={Presentation} color="#d1d5dc" />
            {boardWindowOpen ? "Close Board" : "Open Board"}
          </div>
        ),
        ...(boardWindowOpen
          ? {
              onClick: async () => {
                await closeWindow("board");
              },
            }
          : isElectron
            ? { subItems: buildDisplaySubItems("board") }
            : {
                onClick: async () => {
                  await openWindowOnLastUsedDisplay("board");
                },
              }),
      }
    : {
        text: "Open Board",
        element: (
          <div className="flex items-center gap-2 opacity-60 max-md:min-h-12">
            <Icon svg={Presentation} color="#d1d5dc" />
            Open Board
          </div>
        ),
        disabled: true,
      };

  const menuItems: MenuItemType[] = [
    {
      element: (
        <div className="flex items-center gap-2 max-md:min-h-12">
          <Icon svg={Home} color="#d1d5dc" />
          Home
        </div>
      ),
      to: "/",
    },
    ...(boardMenuItem ? [boardMenuItem] : []),
    ...aboutChangelogMenuItems,
    interfaceZoomMenuItem,
  ];

  return (
    <>
      <Menu
        menuItems={menuItems}
        align="start"
        onOpenChange={(open) => {
          if (open && isElectron) void refreshDisplays();
          if (!open) cancelIdentifyHover();
        }}
        TriggeringButton={
          <Button
            variant="tertiary"
            className="w-fit min-h-[44px] max-md:min-h-[44px]! xl:min-h-0"
            aria-label="Open menu"
            svg={MenuIcon}
            gap="gap-1.5"
          >
            Menu
            {updateReadyVersion ? (
              <Icon svg={CircleAlert} color="#f59e0b" size="sm" />
            ) : null}
          </Button>
        }
      />
      {aboutChangelogModals}
    </>
  );
};
