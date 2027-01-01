import { useContext, useEffect, useRef, useState } from "react";
import TransmitHandler from "../../containers/TransmitHandler/TransmitHandler";
import Media from "../../containers/Media/Media";
import Overlays from "../../containers/Overlays/Overlays";
import BoardStreamPanel from "./BoardStreamPanel";
import { GlobalInfoContext } from "../../context/globalInfo";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { useDispatch, useSelector } from "../../hooks";
import { setIsLyricsEditorOpen } from "../../store/itemSlice";
import { setOverlayControllerPanel } from "../../store/preferencesSlice";
import { useControllerPageLifecycle } from "../Controller/useControllerPageLifecycle";
import cn from "classnames";
import ControllerPageShell from "../../components/ControllerPageShell/ControllerPageShell";
import CreditsEditor from "../CreditsEditor/CreditsEditor";
import ServiceTimes from "../../containers/ServiceTimes/ServiceTimes";
import ServicePlanningSyncFloatingWindow from "../Controller/ServicePlanningSyncFloatingWindow";
import OverlaysAndPostsWorkspace from "./OverlaysAndPostsWorkspace";
import OverlayDisplaysPanel from "./OverlayDisplaysPanel";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { isViewOnlyAccess } from "../../utils/accessTiers";
import { ActiveControllerProvider } from "../../context/activeController";
import { OVERLAY_CONTROLLER_ID } from "../../utils/controllerProfiles";
import { useLocation } from "react-router-dom";
import BoardSyncProvider from "../../boards/BoardSyncContext";
import { PresentationControllerModeProvider } from "../../context/presentationControllerMode";
import ControllerPanelNavigation from "../../components/ControllerPanelNavigation/ControllerPanelNavigation";
import { useControllerPanelNavigation } from "../../components/ControllerPanelNavigation/useControllerPanelNavigation";

const OverlayControllerContent = () => {
  const dispatch = useDispatch();
  const location = useLocation();
  const { layoutRef } = useControllerPageLifecycle();
  const {
    activePanel: activeSidePanel,
    setActivePanel: setActiveSidePanel,
    togglePanel,
    handleRootClick: handlePanelRootClick,
  } = useControllerPanelNavigation();
  const rightPanelRef = useRef<HTMLDivElement | null>(null);

  const { dbProgress, connectionStatus, startupInfo, subscribeToStartupActivity } =
    useContext(ControllerInfoContext) || {};
  const { user, churchName, access } = useContext(GlobalInfoContext) || {};
  const { scrollbarWidth } = useSelector(
    (state) => state.undoable.present.preferences,
  );
  const overlayControllerPanel = useSelector(
    (state) => state.undoable.present.preferences.overlayControllerPanel,
  );
  const requestedPanel = new URLSearchParams(location.search).get("panel");
  const [routePanel, setRoutePanel] = useState<"displays" | null>(() =>
    requestedPanel === "displays" ? "displays" : null,
  );
  useEffect(() => {
    if (!routePanel || access !== "full") return;
    if (overlayControllerPanel === routePanel) {
      setRoutePanel(null);
      return;
    }
    dispatch(setOverlayControllerPanel(routePanel));
  }, [access, dispatch, overlayControllerPanel, routePanel]);
  const activePanel =
    routePanel && access === "full" ? routePanel : overlayControllerPanel;
  const isXlUp = useMediaQuery("(min-width: 1280px)");
  const isCombinedWorkspace =
    activePanel === "overlaysAndPosts" && isXlUp;
  const showOverlaysPanel =
    activePanel === "overlays" ||
    (activePanel === "overlaysAndPosts" && !isXlUp);
  const showPresentationPanel =
    activePanel === "overlays" ||
    activePanel === "boardPosts" ||
    activePanel === "overlaysAndPosts";
  useEffect(() => {
    dispatch(setIsLyricsEditorOpen(false));
  }, [dispatch]);

  useEffect(() => {
    if (activePanel === "overlaysAndPosts" && !isXlUp) {
      dispatch(setOverlayControllerPanel("overlays"));
    }
  }, [activePanel, dispatch, isXlUp]);

  useEffect(() => {
    return () => {
      dispatch(setOverlayControllerPanel("overlays"));
    };
  }, [dispatch]);

  const handleElementClick = (element: React.MouseEvent) =>
    handlePanelRootClick(element, { right: rightPanelRef });

  useEffect(() => {
    if (!showPresentationPanel || (access !== "full" && access !== "music")) {
      setActiveSidePanel(null);
    }
  }, [access, setActiveSidePanel, showPresentationPanel]);

  const panelNavigationItems =
    showPresentationPanel && (access === "full" || access === "music")
      ? [{ side: "right" as const, label: "Media", panelId: "overlay-right-panel" }]
      : [];

  return (
    <ActiveControllerProvider profileId={OVERLAY_CONTROLLER_ID}>
      <ControllerPageShell
        user={user}
        churchName={churchName}
        dbProgress={dbProgress}
        connectionStatus={connectionStatus}
        startupInfo={startupInfo}
        subscribeToStartupActivity={subscribeToStartupActivity}
        scrollbarWidth={scrollbarWidth}
        toolbarVariant="overlay"
        onRootClick={handleElementClick}
        layoutRef={layoutRef}
        mobilePanelNavigation={(contentReady) => (
          <ControllerPanelNavigation
            activePanel={activeSidePanel}
            items={panelNavigationItems}
            onToggle={togglePanel}
            disabled={!contentReady}
          />
        )}
      >
        {/*
        Stacked absolute layers share one box.
        Do not use `hidden` (display:none) on the inactive panel: descendants are not laid out,
        so credits TextArea autoResize (scrollHeight) stays ~0 until focus forces a reflow.
        Inactive panel: opacity-0 + pointer-events-none + z-0; active: z-10 + opacity-100.
      */}
        <div className="relative flex flex-3 min-h-0 h-full min-w-0 self-stretch overflow-hidden">
          {!isCombinedWorkspace && (
            <div
              className={cn(
                "absolute inset-0 flex min-h-0 min-w-0 flex-col overflow-hidden transition-none",
                showOverlaysPanel
                  ? "z-10 opacity-100"
                  : "pointer-events-none z-0 opacity-0",
              )}
              aria-hidden={!showOverlaysPanel}
            >
              <Overlays />
            </div>
          )}
          {access === "full" && !isCombinedWorkspace && (
            <div
              className={cn(
                "absolute inset-0 flex min-h-0 min-w-0 flex-col overflow-hidden transition-none",
                activePanel === "boardPosts"
                  ? "z-10 opacity-100"
                  : "pointer-events-none z-0 opacity-0",
              )}
              aria-hidden={activePanel !== "boardPosts"}
            >
              <BoardStreamPanel />
            </div>
          )}
          {access === "full" && isCombinedWorkspace && (
            <div className="absolute inset-0 z-10 flex min-h-0 min-w-0 overflow-hidden">
              <OverlaysAndPostsWorkspace />
            </div>
          )}
          {!isViewOnlyAccess(access) && (
            <div
              className={cn(
                "absolute inset-0 flex min-h-0 min-w-0 flex-col overflow-hidden transition-none",
                activePanel === "credits"
                  ? "z-10 opacity-100"
                  : "pointer-events-none z-0 opacity-0",
              )}
              aria-hidden={activePanel !== "credits"}
            >
              <CreditsEditor embeddedInOverlayController />
            </div>
          )}
          {!isViewOnlyAccess(access) && (
            <div
              className={cn(
                "absolute inset-0 flex min-h-0 min-w-0 flex-col overflow-hidden transition-none",
                activePanel === "serviceTimes"
                  ? "z-10 opacity-100"
                  : "pointer-events-none z-0 opacity-0",
              )}
              aria-hidden={activePanel !== "serviceTimes"}
            >
              <ServiceTimes />
            </div>
          )}
          {/* Mounted only while selected, unlike the other panels: this one
              embeds DisplayOutputsPanel, which is heavy and not needed until
              an operator opens Displays. */}
          {access === "full" && activePanel === "displays" && (
            <div className="absolute inset-0 z-10 flex min-h-0 min-w-0 flex-col overflow-hidden">
              <OverlayDisplaysPanel />
            </div>
          )}
        </div>
        {access === "full" && (
          <>
            <div
              id="overlay-right-panel"
              ref={rightPanelRef}
              className={cn(
                "flex h-full min-h-0 min-w-0 flex-2 flex-col border-l-2 border-gray-500 bg-homepage-canvas transition-all max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:flex-none",
                isCombinedWorkspace
                  ? "xl:flex-[0_0_25%] xl:w-1/4 xl:min-w-0"
                  : "lg:w-[min(46rem,46%)] lg:min-w-120",
                "shrink-0",
                activeSidePanel === "right"
                  ? "w-[65%] max-lg:z-20"
                  : "w-0 max-lg:z-[-1]",
                !showPresentationPanel && "hidden",
              )}
            >
              <div className="flex flex-col flex-1 min-h-0 h-full max-h-full overflow-hidden overflow-x-auto">
                <TransmitHandler
                  visibleScreens={["stream"]}
                  previewScale={1.875}
                  fillWidth={isCombinedWorkspace}
                  variant="overlayStreamFocus"
                  showStreamOverlayOnlyToggle
                  showClearStreamOverlaysButton
                />
                <Media variant="panel" pageMode="overlayController" />
              </div>
            </div>
          </>
        )}
        {access === "music" && (
          <div
            className={cn(
              "flex h-full min-h-0 min-w-0 shrink-0 flex-col border-l-2 border-gray-500 bg-homepage-canvas transition-all max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:flex-none lg:w-[min(46rem,46%)] lg:min-w-120",
              activeSidePanel === "right"
                ? "w-[65%] max-lg:z-20"
                : "w-0 max-lg:z-[-1]",
              !showPresentationPanel && "hidden",
            )}
            id="overlay-right-panel"
            ref={rightPanelRef}
          >
            <TransmitHandler
              visibleScreens={["stream"]}
              previewScale={1.875}
              variant="overlayStreamFocus"
              showStreamOverlayOnlyToggle
              showClearStreamOverlaysButton
            />
          </div>
        )}
        <ServicePlanningSyncFloatingWindow hideOutlineActions />
      </ControllerPageShell>
    </ActiveControllerProvider>
  );
};

const OverlayController = () => (
  <BoardSyncProvider>
    <PresentationControllerModeProvider>
      <OverlayControllerContent />
    </PresentationControllerModeProvider>
  </BoardSyncProvider>
);

export default OverlayController;
