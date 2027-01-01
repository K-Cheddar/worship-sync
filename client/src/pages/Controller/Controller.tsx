import ControllerItemInitialization from "./ControllerItemInitialization";
import { isControllerWorkspacePath } from "../../utils/controllerWorkspace";
import EditorButtons from "../../containers/PanelButtons/PanelButtons";
import Media from "../../containers/Media/Media";
import ServiceItems from "../../containers/ServiceItems/ServiceItems";
import TransmitHandler from "../../containers/TransmitHandler/TransmitHandler";

import LyricsEditor from "../../containers/ItemEditor/LyricsEditor";

import { useContext, useEffect, useRef } from "react";
import Overlays from "../../containers/Overlays/Overlays";
import Bible from "../../containers/Bible/Bible";
import { useDispatch, useSelector } from "../../hooks";
import Songs from "../../containers/Songs/Songs";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { ControllerInfoContext } from "../../context/controllerInfo";
import Item from "./Item";
import CreateItem from "../../containers/CreateItem/CreateItem";
import FreeForms from "../../containers/FreeForms/FreeForms";
import Timers from "../../containers/Timers/Timers";
import Preferences from "./Preferences";
import QuickLinks from "./QuickLinks";
import Displays from "./Displays";
import DisplayRegistry from "./DisplayRegistry";
import { GlobalInfoContext } from "../../context/globalInfo";
import { setIsLyricsEditorOpen } from "../../store/itemSlice";
import { setRequestOpenMediaPanel } from "../../store/preferencesSlice";
import { RootState } from "../../store/store";
import { useControllerPageLifecycle } from "./useControllerPageLifecycle";
import ControllerPageShell from "../../components/ControllerPageShell/ControllerPageShell";
import ControllerViewRouteGuard from "../../components/ControllerViewRouteGuard/ControllerViewRouteGuard";
import { useServicePlanningSyncRunner } from "./useServicePlanningSyncRunner";
import ServicePlanningSyncFloatingWindow from "./ServicePlanningSyncFloatingWindow";
import { ActiveControllerProvider } from "../../context/activeController";
import { PRESENTATION_CONTROLLER_ID } from "../../utils/controllerProfiles";
import { DndContext } from "@dnd-kit/core";
import { ItemSlidesDndContext } from "../../containers/ItemSlides/ItemSlides";
import { presentationCollisionDetection } from "../../utils/presentationDnd";
import { useSensors } from "../../utils/dndUtils";
import MediaDragOverlay from "../../containers/Media/MediaDragOverlay";
import { PresentationControllerModeProvider } from "../../context/presentationControllerMode";
import ControllerMediaPreparationPublisher from "../../containers/Media/ControllerMediaPreparationPublisher";
import ControllerPanelNavigation from "../../components/ControllerPanelNavigation/ControllerPanelNavigation";
import { useControllerPanelNavigation } from "../../components/ControllerPanelNavigation/useControllerPanelNavigation";

const Controller = () => {
  const dispatch = useDispatch();
  const location = useLocation();
  const { layoutRef } = useControllerPageLifecycle();
  useServicePlanningSyncRunner();

  const { dbProgress, connectionStatus, startupInfo, subscribeToStartupActivity } =
    useContext(ControllerInfoContext) || {};

  const { user, churchName } = useContext(GlobalInfoContext) || {};

  const isLyricsEditorOpen = useSelector(
    (state: RootState) => state.undoable.present.item.isLyricsEditorOpen
  );
  const scrollbarWidth = useSelector(
    (state) => state.undoable.present.preferences.scrollbarWidth
  );
  const requestOpenMediaPanel = useSelector(
    (state: RootState) => state.undoable.present.preferences.requestOpenMediaPanel
  );
  const { access } = useContext(GlobalInfoContext) || {};

  const syncStatus = useSelector((s: RootState) => s.servicePlanningImport.sync.status);
  const syncMode = useSelector((s: RootState) => s.servicePlanningImport.sync.mode);

  const {
    activePanel,
    setActivePanel,
    togglePanel,
    handleRootClick: handlePanelRootClick,
  } = useControllerPanelNavigation();
  const sensors = useSensors();

  const leftPanelRef = useRef<HTMLDivElement | null>(null);
  const rightPanelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (
      location.pathname === "/controller" ||
      location.pathname === "/controller/"
    ) {
      setActivePanel("left");
    }
    if (!isControllerWorkspacePath(location.pathname)) {
      dispatch(setIsLyricsEditorOpen(false));
    }
  }, [location.pathname, dispatch, setActivePanel]);

  useEffect(() => {
    if (!requestOpenMediaPanel) return;
    setActivePanel("right");
    dispatch(setRequestOpenMediaPanel(false));
  }, [requestOpenMediaPanel, dispatch, setActivePanel]);

  useEffect(() => {
    if (syncStatus === "running" && (syncMode === "outline" || syncMode === "both")) {
      setActivePanel("left");
    }
  }, [setActivePanel, syncStatus, syncMode]);

  const handleElementClick = (element: React.MouseEvent) => {
    handlePanelRootClick(element, {
      left: leftPanelRef,
      right: rightPanelRef,
    });
  };

  const panelNavigationItems = [
    { side: "left" as const, label: "Outline", panelId: "controller-left-panel" },
    ...(access === "full"
      ? [{ side: "right" as const, label: "Media", panelId: "controller-right-panel" }]
      : []),
  ];

  return (
    <ActiveControllerProvider profileId={PRESENTATION_CONTROLLER_ID}>
    <ItemSlidesDndContext.Provider value="ancestor">
    <DndContext sensors={sensors} collisionDetection={presentationCollisionDetection}>
    <PresentationControllerModeProvider>
    <ControllerPageShell
      user={user}
      churchName={churchName}
      dbProgress={dbProgress}
      connectionStatus={connectionStatus}
      startupInfo={startupInfo}
      subscribeToStartupActivity={subscribeToStartupActivity}
      scrollbarWidth={scrollbarWidth}
      hideToolbar={isLyricsEditorOpen}
      onRootClick={handleElementClick}
      layoutRef={layoutRef}
      mobilePanelNavigation={(contentReady) => (
        <ControllerPanelNavigation
          activePanel={activePanel}
          items={panelNavigationItems}
          onToggle={togglePanel}
          disabled={!contentReady}
        />
      )}
    >
      <ControllerItemInitialization />
      <ControllerMediaPreparationPublisher />
      <ServicePlanningSyncFloatingWindow />
      {(access === "full" || access === "music") && <LyricsEditor />}
      <div
        id="controller-left-panel"
        ref={leftPanelRef}
        className={`flex h-full min-h-0 min-w-0 flex-col border-r-2 border-gray-500 bg-homepage-canvas transition-all lg:w-[15%] max-lg:absolute max-lg:inset-y-0 max-lg:left-0 ${activePanel === "left" ? "w-[60%] max-lg:z-20" : "w-0 max-lg:z-[-1]"
          }`}
      >
        <EditorButtons access={access} />
        <ServiceItems />
      </div>
      <div className="relative flex h-full min-h-0 min-w-0 w-[60%] max-lg:w-full flex-1 flex-col overflow-hidden">
        <ControllerViewRouteGuard>
          <Routes>
            <Route path="/" element={<Item />} />
            <Route path="item/*" element={<Navigate to="/controller" replace />} />
            <Route path="overlays" element={<Overlays />} />
            <Route path="bible" element={<Bible />} />
            <Route path="songs" element={<Songs />} />
            <Route path="free" element={<FreeForms />} />
            <Route path="timers" element={<Timers />} />
            <Route path="create" element={<CreateItem />} />
            <Route path="preferences" element={<Preferences />} />
            <Route path="account" element={<Navigate to="/account" replace />} />
            <Route path="quick-links" element={<QuickLinks />} />
            <Route path="displays" element={<Displays />} />
            <Route path="display-registry" element={<DisplayRegistry />} />
            <Route
              path="monitor-settings"
              element={<Navigate to="/controller/displays" replace />}
            />
            <Route path="service-planning" element={<Navigate to="/controller" replace />} />
          </Routes>
        </ControllerViewRouteGuard>
      </div>

      {access === "full" && (
        <>
          <div
            id="controller-right-panel"
            ref={rightPanelRef}
            className={`flex h-full min-h-0 min-w-0 flex-col border-l-2 border-gray-500 bg-homepage-canvas transition-all lg:w-[25%] max-lg:absolute max-lg:inset-y-0 max-lg:right-0 ${activePanel === "right" ? "w-[65%] max-lg:z-20" : "w-0 max-lg:z-[-1]"
              }`}
          >
            <TransmitHandler maxQuickLinks={4} />
            <Media />
          </div>
        </>
      )}
    </ControllerPageShell>
    </PresentationControllerModeProvider>
    <MediaDragOverlay />
    </DndContext>
    </ItemSlidesDndContext.Provider>
    </ActiveControllerProvider>
  );
};

export default Controller;
