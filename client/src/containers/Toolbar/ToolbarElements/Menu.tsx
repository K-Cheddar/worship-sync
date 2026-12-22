import Menu from "../../../components/Menu/Menu";
import Button from "../../../components/Button/Button";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  CircleAlert,
  Home,
  LogOut,
  Menu as MenuIcon,
  MessagesSquare,
  Monitor,
  SquarePen,
  Presentation,
  Radio,
} from "lucide-react";
import Icon from "../../../components/Icon/Icon";
import { interfaceZoomMenuItem } from "../../../components/InterfaceZoomMenuControl/InterfaceZoomMenuControl";
import { MenuItemType } from "../../../types";
import { useContext, useMemo } from "react";
import { useAboutChangelogMenu } from "../../../hooks/useAboutChangelogMenu";
import { useElectronWindows } from "../../../hooks/useElectronWindows";
import { useIdentifyOnHover } from "../../../hooks/useIdentifyOnHover";
import { useInterfaceZoom } from "../../../hooks/useInterfaceZoom";
import { GlobalInfoContext } from "../../../context/globalInfo";
import { useToast } from "../../../context/toastContext";
import { getDisplayLabel } from "../../../utils/displayUtils";
import {
  buildBoardDisplayUrl,
  setStoredBoardDisplayAliasId,
} from "../../../boards/boardUtils";
import { useResolvedBoardDisplayAlias } from "../../../boards/useResolvedBoardDisplayAlias";
import type { WindowType } from "../../../types/electron";
import { isElectronDisplayWindowOpen } from "../../../utils/isElectronDisplayWindowOpen";
import { useSelector } from "../../../hooks";
import { selectDisplayOutputs } from "../../../store/displayOutputsSlice";
import { useActiveControllerProfile } from "../../../context/activeController";
import { getControllerOutputs } from "../../../utils/controllerProfiles";
import {
  DisplayOutput,
  isPushOutputType,
} from "../../../utils/displayOutputs";
import { isViewOnlyAccess } from "../../../utils/accessTiers";
import { toolbarTabClassName } from "./ToolbarButton";
import cn from "classnames";
import { getPlatformCapabilities } from "../../../utils/platformCapabilities";
import { shouldExposeDisplayLaunchActions } from "./displayMenuCapabilities";
import { getWindowPlacementFailureMessage } from "../../../utils/windowPlacementFeedback";

const ToolbarMenu = ({
  variant = "default",
}: {
  variant?: "default" | "overlay";
}) => {
  const { access, loginState, exitGuestMode } = useContext(GlobalInfoContext) || {};
  const isGuest = loginState === "guest";
  const {
    aboutChangelogMenuItems,
    aboutChangelogModals,
    updateReadyVersion,
  } = useAboutChangelogMenu();
  // Keep zoom applied while the controller menu is mounted (shared across domains).
  useInterfaceZoom();
  const navigate = useNavigate();
  const { showToast } = useToast();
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
  const {
    getHandlers: getIdentifyHoverHandlers,
    cancel: cancelIdentifyHover,
  } = useIdentifyOnHover({
    hide: hideIdentifyDisplay,
    cancel: cancelIdentifyDisplay,
  });

  // Every display an operator configured, not just the original three. Window
  // keys are output ids, so open state and open/close both address them directly.
  const displayOutputs = useSelector(selectDisplayOutputs);
  // Only the displays this controller drives. Offering to open a screen it can
  // send nothing to is noise at best, and on an auxiliary controller it invites
  // an operator to open — and close — another operator's output.
  const controllerProfile = useActiveControllerProfile();
  const openableOutputs = useMemo(
    () =>
      getControllerOutputs(controllerProfile, displayOutputs).filter((output) =>
        isPushOutputType(output.type),
      ),
    [controllerProfile, displayOutputs],
  );

  const boardMenuOpen = isElectronDisplayWindowOpen(
    isElectron,
    windowStates,
    "board",
  );
  const boardWindowStatus = windowStates?.displays?.board?.status;

  // Native controllers can publish remote state while local display launch
  // remains disabled. Keep the toolbar's projector/monitor/stream and board
  // launch actions behind the display-output capability.
  const canExposeDisplayLaunchActions = shouldExposeDisplayLaunchActions(
    getPlatformCapabilities(),
    variant,
  );
  const canManageDisplays =
    canExposeDisplayLaunchActions &&
    !isViewOnlyAccess(access) &&
    access !== "music" &&
    !isGuest;

  // The board display renders one discussion board, identified by an alias id in
  // localStorage. That id used to be seeded only by visiting the Board Controller
  // page; the resolver fetches the church's boards and picks a default (remembered
  // board if it still exists, else the first) so the menu item can enable without a
  // prior open. Resolution is pure — the write happens only when the operator
  // explicitly opens the board (see openWindowOnLastUsedDisplay / openWindowOnDisplay),
  // so resolving on mount can never silently re-point an open board display.
  const resolvedBoardAliasId = useResolvedBoardDisplayAlias({
    enabled: canManageDisplays,
  });

  const handleBack = () => {
    const historyIndex =
      typeof window.history.state?.idx === "number"
        ? window.history.state.idx
        : undefined;

    if ((historyIndex ?? 0) > 0 || window.history.length > 1) {
      navigate(-1);
      return;
    }

    navigate("/");
  };

  // Persist the resolved board so the display window reads the right one. Done
  // here — at the moment of an explicit open — rather than during resolution, so
  // merely rendering the menu never re-points an already-open board display.
  const seedBoardDisplayAlias = (windowType: WindowType) => {
    if (windowType === "board" && resolvedBoardAliasId) {
      setStoredBoardDisplayAliasId(resolvedBoardAliasId);
    }
  };

  const openWindowOnLastUsedDisplay = async (
    windowType: WindowType,
    surface?: string,
  ) => {
    seedBoardDisplayAlias(windowType);
    try {
      if (isElectron) {
        // The main process builds the route from key plus surface. Without the
        // surface a custom display has no route and the window never opens.
        const opened = await openWindow(windowType, surface);
        if (!opened) {
          showToast(
            "The display window could not load. Choose Recover from the display menu to try again.",
            "error",
          );
        }
      } else if (windowType === "board") {
        window.open(buildBoardDisplayUrl(), "_board", "width=1280,height=720");
      } else {
        const base = surface === "monitor" ? "#/monitor" : surface === "stream" ? "#/stream" : "#/projector";
        const webRoute = `${base}?output=${encodeURIComponent(windowType)}`;
        window.open(webRoute, `_${windowType}`, "width=500,height=360");
      }
    } catch (err) {
      console.error(err);
      showToast("The display window could not open.", "error");
    }
  };

  const openWindowOnDisplay = async (
    windowType: WindowType,
    displayId: number,
    surface?: string,
  ) => {
    seedBoardDisplayAlias(windowType);
    try {
      if (!isElectron) {
        await openWindowOnLastUsedDisplay(windowType, surface);
        return;
      }

      const result = await placeWindowOnDisplay(
        windowType,
        displayId,
        surface as "projector" | "monitor" | "stream" | undefined,
      );
      const errorMessage = getWindowPlacementFailureMessage(result);
      if (errorMessage) {
        showToast(errorMessage, "error");
      }
    } catch (err) {
      console.error(err);
      showToast("The window could not be opened on that display.", "error");
    }
  };

  /**
   * One open/close entry for a display.
   *
   * The window key is the output id, so a second projector gets its own entry
   * and its own open state rather than sharing the built-in's.
   */
  const buildDisplayMenuItem = (output: DisplayOutput) => {
    const isOpen = isElectronDisplayWindowOpen(
      isElectron,
      windowStates,
      output.id,
    );
    const status = windowStates?.displays?.[output.id]?.status;
    const label =
      status === "loading"
        ? `Opening ${output.name}`
        : status === "failed"
          ? `Recover ${output.name}`
          : `${isOpen ? "Close" : "Open"} ${output.name}`;
    const icon =
      output.type === "monitor"
        ? Monitor
        : output.type === "stream"
          ? Radio
          : Presentation;

    return {
      text: label,
      element: (
        <div className="flex items-center gap-2 max-md:min-h-12">
          <Icon svg={icon} color="#d1d5dc" />
          {label}
        </div>
      ),
      ...(isOpen
        ? {
          onClick: async () => {
            await closeWindow(output.id);
          },
        }
        : isElectron
          ? { subItems: buildDisplaySubItems(output.id, output.type) }
          : {
            onClick: async () => {
              await openWindowOnLastUsedDisplay(output.id, output.type);
            },
          }),
    };
  };

  const buildDisplaySubItems = (windowType: WindowType, surface?: string) => {
    const lastUsedDisplay = {
      text: "Last Used Display",
      onClick: () => openWindowOnLastUsedDisplay(windowType, surface),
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
      onClick: () => openWindowOnDisplay(windowType, display.id, surface),
      ...getIdentifyHoverHandlers((generation) => {
        void identifyDisplay?.(display.id, generation);
      }),
      })),
    ];
  };

  const menuItems: MenuItemType[] = [
    {
      element: (
        <div className="flex items-center gap-2 max-md:min-h-12">
          <Icon svg={ArrowLeft} color="#d1d5dc" />
          Back
        </div>
      ),
      onClick: handleBack,
    },
    {
      element: (
        <div className="flex items-center gap-2 max-md:min-h-12">
          <Icon svg={Home} color="#d1d5dc" />
          Home
        </div>
      ),
      to: isGuest ? "/home" : "/",
    },
    ...(isGuest
      ? [
        {
          element: (
            <div className="flex items-center gap-2 max-md:min-h-12">
              <Icon svg={LogOut} color="#d1d5dc" />
              Return to start
            </div>
          ),
          onClick: () => {
            void exitGuestMode?.();
          },
        },
      ]
      : []),
    ...(access !== "music"
      ? [
        {
          element: (
            <div className="flex items-center gap-2 max-md:min-h-12">
              <Icon svg={SquarePen} color="#d1d5dc" />
              Credits Editor
            </div>
          ),
          to: "/credits-editor",
        },
      ]
      : []),
    ...(!canManageDisplays
      ? []
      : [
        ...openableOutputs.map((output) => buildDisplayMenuItem(output)),
        {
          text:
            boardWindowStatus === "loading"
              ? "Opening Discussion Board"
              : boardWindowStatus === "failed"
                ? "Recover Discussion Board"
                : boardMenuOpen
                  ? "Close Discussion Board"
                  : "Open Discussion Board",
          element: (
            <div
              className={`flex items-center gap-2 max-md:min-h-12${!boardMenuOpen && !resolvedBoardAliasId ? " opacity-60" : ""
                }`}
            >
              <Icon svg={MessagesSquare} color="#d1d5dc" />
              {boardWindowStatus === "loading"
                ? "Opening Discussion Board"
                : boardWindowStatus === "failed"
                  ? "Recover Discussion Board"
                  : boardMenuOpen
                    ? "Close Discussion Board"
                    : "Open Discussion Board"}
            </div>
          ),
          ...(boardMenuOpen
            ? {
              onClick: async () => {
                await closeWindow("board");
              },
            }
            : !resolvedBoardAliasId
              ? {
                disabled: true,
              }
              : isElectron
                ? {
                  subItems: buildDisplaySubItems("board"),
                }
                : {
                  onClick: async () => {
                    await openWindowOnLastUsedDisplay("board");
                  },
                }),
        },
      ]),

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
            className={cn(toolbarTabClassName(false, false), "w-fit")}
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

export default ToolbarMenu;
