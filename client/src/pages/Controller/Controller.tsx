import ControllerItemInitialization from "./ControllerItemInitialization";
import { isControllerWorkspacePath } from "../../utils/controllerWorkspace";
// import { Resizable } from "re-resizable";
import { ArrowRightFromLine, ArrowLeftFromLine } from "lucide-react";
import EditorButtons from "../../containers/PanelButtons/PanelButtons";
import Media from "../../containers/Media/Media";
import ServiceItems from "../../containers/ServiceItems/ServiceItems";
import TransmitHandler from "../../containers/TransmitHandler/TransmitHandler";

import LyricsEditor from "../../containers/ItemEditor/LyricsEditor";

import { useContext, useEffect, useRef, useState } from "react";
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
import Button from "../../components/Button/Button";
import { GlobalInfoContext } from "../../context/globalInfo";
import { setIsLyricsEditorOpen } from "../../store/itemSlice";
import { setRequestOpenMediaPanel } from "../../store/preferencesSlice";
import cn from "classnames";
import { RootState } from "../../store/store";
import { useControllerPageLifecycle } from "./useControllerPageLifecycle";
import ControllerPageShell from "../../components/ControllerPageShell/ControllerPageShell";
import ControllerViewRouteGuard from "../../components/ControllerViewRouteGuard/ControllerViewRouteGuard";
import { sidePanelInteractionShouldRemainOpen } from "../../utils/sidePanelDismiss";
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

  const [isLeftPanelOpen, setIsLeftPanelOpen] = useState(false);
  const [isRightPanelOpen, setIsRightPanelOpen] = useState(false);
  const sensors = useSensors();

  const leftPanelRef = useRef<HTMLDivElement | null>(null);
  const rightPanelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (
      location.pathname === "/controller" ||
      location.pathname === "/controller/"
    ) {
      setIsLeftPanelOpen(true);
    }
    if (!isControllerWorkspacePath(location.pathname)) {
      dispatch(setIsLyricsEditorOpen(false));
    }
  }, [location.pathname, dispatch]);

  useEffect(() => {
    if (!requestOpenMediaPanel) return;
    setIsRightPanelOpen(true);
    dispatch(setRequestOpenMediaPanel(false));
  }, [requestOpenMediaPanel, dispatch]);

  useEffect(() => {
    if (syncStatus === "running" && (syncMode === "outline" || syncMode === "both")) {
      setIsLeftPanelOpen(true);
    }
  }, [syncStatus, syncMode]);

  const handleElementClick = (element: React.MouseEvent) => {
    if (
      !sidePanelInteractionShouldRemainOpen(leftPanelRef, element) &&
      isLeftPanelOpen
    ) {
      setIsLeftPanelOpen(false);
    }

    if (
      !sidePanelInteractionShouldRemainOpen(rightPanelRef, element) &&
      isRightPanelOpen
    ) {
      setIsRightPanelOpen(false);
    }
  };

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
    >
      <ControllerItemInitialization />
      <ControllerMediaPreparationPublisher />
      <ServicePlanningSyncFloatingWindow />
      {(access === "full" || access === "music") && <LyricsEditor />}
      <Button
        className={cn("lg:hidden mr-1 size-[44px] min-h-[44px] min-w-[44px] shrink-0 self-center p-1 z-10", isLyricsEditorOpen && "hidden")}
        svg={isLeftPanelOpen ? ArrowLeftFromLine : ArrowRightFromLine}
        iconSize="sm"
        aria-label={isLeftPanelOpen ? "Close outline panel" : "Open outline panel"}
        aria-expanded={isLeftPanelOpen}
        aria-controls="controller-left-panel"
        onClick={() => setIsLeftPanelOpen(!isLeftPanelOpen)}
      />
      <div
        id="controller-left-panel"
        className={`flex flex-col border-r-2 border-gray-500 bg-homepage-canvas h-full lg:w-[15%] max-lg:absolute max-lg:left-0 transition-all ${isLeftPanelOpen ? "w-[60%] max-lg:z-10" : "w-0 max-lg:z-[-1]"
          }`}
        ref={leftPanelRef}
      >
        <Button
          className="lg:hidden text-sm mb-2 justify-center"
          svg={isLeftPanelOpen ? ArrowLeftFromLine : ArrowRightFromLine}
          onClick={() => setIsLeftPanelOpen(!isLeftPanelOpen)}
        >
          Close Panel
        </Button>
        <EditorButtons access={access} />
        <ServiceItems />
      </div>
      <div className="relative flex h-full min-h-0 min-w-0 w-[60%] flex-1 flex-col overflow-hidden">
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
          <Button
            className={cn(
              "lg:hidden ml-1 size-[44px] min-h-[44px] min-w-[44px] shrink-0 self-center p-1 z-10",
              isLyricsEditorOpen && "hidden"
            )}
            svg={isRightPanelOpen ? ArrowRightFromLine : ArrowLeftFromLine}
            iconSize="sm"
            aria-label={isRightPanelOpen ? "Close media panel" : "Open media panel"}
            aria-expanded={isRightPanelOpen}
            aria-controls="controller-right-panel"
            onClick={() => setIsRightPanelOpen(!isRightPanelOpen)}
          />
          <div
            id="controller-right-panel"
            className={`flex flex-col h-full lg:w-[25%] bg-homepage-canvas border-gray-500 transition-all border-l-2 max-lg:right-0 max-lg:absolute ${isRightPanelOpen ? "w-[65%] max-lg:z-10" : "w-0 max-lg:z-[-1]"
              }`}
            ref={rightPanelRef}
          >
            <Button
              className="lg:hidden text-sm mb-2 justify-center"
              svg={
                isRightPanelOpen ? ArrowRightFromLine : ArrowLeftFromLine
              }
              iconSize="sm"
              onClick={() => setIsRightPanelOpen(!isRightPanelOpen)}
            >
              Close Panel
            </Button>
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
