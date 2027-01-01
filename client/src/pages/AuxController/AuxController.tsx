import ControllerItemInitialization from "../Controller/ControllerItemInitialization";
import { isControllerWorkspacePath } from "../../utils/controllerWorkspace";
import { useContext, useEffect, useRef } from "react";
import {
  DndContext,
} from "@dnd-kit/core";
import {
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useParams,
} from "react-router-dom";
import ControllerPageShell from "../../components/ControllerPageShell/ControllerPageShell";
import ControllerPanelNavigation from "../../components/ControllerPanelNavigation/ControllerPanelNavigation";
import { useControllerPanelNavigation } from "../../components/ControllerPanelNavigation/useControllerPanelNavigation";
import ServiceItems from "../../containers/ServiceItems/ServiceItems";
import EditorButtons from "../../containers/PanelButtons/PanelButtons";
import Songs from "../../containers/Songs/Songs";
import Bible from "../../containers/Bible/Bible";
import FreeForms from "../../containers/FreeForms/FreeForms";
import Timers from "../../containers/Timers/Timers";
import CreateItem from "../../containers/CreateItem/CreateItem";
import Item from "../Controller/Item";
import { ItemSlidesDndContext } from "../../containers/ItemSlides/ItemSlides";
import Preferences from "../Controller/Preferences";
import QuickLinks from "../Controller/QuickLinks";
import Displays from "../Controller/Displays";
import Media from "../../containers/Media/Media";
import TransmitHandler from "../../containers/TransmitHandler/TransmitHandler";
import LyricsEditor from "../../containers/ItemEditor/LyricsEditor";
import { GlobalInfoContext } from "../../context/globalInfo";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { useDispatch, useSelector } from "../../hooks";
import { setIsLyricsEditorOpen } from "../../store/itemSlice";
import { selectControllerProfiles } from "../../store/controllerProfilesSlice";
import { useControllerPageLifecycle } from "../Controller/useControllerPageLifecycle";
import {
  ActiveControllerProvider,
  useControllerBasePath,
  useControllerProfileRegistry,
} from "../../context/activeController";
import {
  findControllerProfile,
  isKnownControllerProfile,
} from "../../utils/controllerProfiles";
import { isViewOnlyAccess } from "../../utils/accessTiers";
import { useSensors } from "../../utils/dndUtils";
import {
  presentationCollisionDetection,
} from "../../utils/presentationDnd";
import MediaDragOverlay from "../../containers/Media/MediaDragOverlay";
import { PresentationControllerModeProvider } from "../../context/presentationControllerMode";
import { useServicePlanningSyncRunner } from "../Controller/useServicePlanningSyncRunner";
import ServicePlanningSyncFloatingWindow from "../Controller/ServicePlanningSyncFloatingWindow";
import ControllerMediaPreparationPublisher from "../../containers/Media/ControllerMediaPreparationPublisher";

/**
 * Presentation controller for one auxiliary audience screen.
 *
 * Same outline, slides, tools, and display settings as the main controller,
 * scoped to this controller's outputs and route. Service Plans can populate
 * this controller's own outline; stream-only overlay sync remains on the main
 * controller surface.
 */
const AuxControllerBody = () => {
  const dispatch = useDispatch();
  const location = useLocation();
  const { layoutRef } = useControllerPageLifecycle();
  useServicePlanningSyncRunner({ allowOverlaySync: false });
  const { profile, profiles } = useControllerProfileRegistry();
  const controllerBasePath = useControllerBasePath();
  // False while the registry is still on its way; the profile is a stand-in
  // that drives nothing, so the page works but cannot reach a screen yet.
  const isProfileKnown = isKnownControllerProfile(profiles, profile);

  const { dbProgress, connectionStatus, startupInfo, subscribeToStartupActivity } =
    useContext(ControllerInfoContext) || {};
  const { user, churchName, access } = useContext(GlobalInfoContext) || {};
  const scrollbarWidth = useSelector(
    (state) => state.undoable.present.preferences.scrollbarWidth,
  );
  const isLyricsEditorOpen = useSelector(
    (state) => state.undoable.present.item.isLyricsEditorOpen,
  );

  const {
    activePanel,
    togglePanel,
    handleRootClick: handlePanelRootClick,
  } = useControllerPanelNavigation();
  const leftPanelRef = useRef<HTMLDivElement | null>(null);
  const rightPanelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isControllerWorkspacePath(location.pathname)) {
      dispatch(setIsLyricsEditorOpen(false));
    }
  }, [location.pathname, dispatch]);

  const handleElementClick = (element: React.MouseEvent) => {
    handlePanelRootClick(element, {
      left: leftPanelRef,
      right: rightPanelRef,
    });
  };

  const canDrive = !isViewOnlyAccess(access);
  const sensors = useSensors();
  const panelNavigationItems = [
    { side: "left" as const, label: "Outline", panelId: "aux-left-panel" },
    ...(canDrive
      ? [{ side: "right" as const, label: "Media", panelId: "aux-right-panel" }]
      : []),
  ];

  return (
    <ControllerPageShell
      user={user}
      churchName={churchName}
      dbProgress={dbProgress}
      connectionStatus={connectionStatus}
      startupInfo={startupInfo}
      subscribeToStartupActivity={subscribeToStartupActivity}
      scrollbarWidth={scrollbarWidth}
      toolbarVariant="aux"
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
      <ServicePlanningSyncFloatingWindow allowOverlaySync={false} />
      {(access === "full" || access === "music") && <LyricsEditor />}
      <div
        id="aux-left-panel"
        ref={leftPanelRef}
        className={`flex h-full min-h-0 min-w-0 flex-col border-r-2 border-gray-500 bg-homepage-canvas transition-all lg:w-[15%] max-lg:absolute max-lg:inset-y-0 max-lg:left-0 ${activePanel === "left" ? "w-[60%] max-lg:z-20" : "w-0 max-lg:z-[-1]"}`}
      >
        {/* Custom items first: this controller's content is usually its own,
            but the shared library stays reachable. Overlays are deliberately
            absent — they belong to the stream. */}
        <EditorButtons
          access={access}
          basePath={controllerBasePath}
          sections={["free", "create", "songs", "bible", "timers"]}
        />
        <ServiceItems />
      </div>

      <ItemSlidesDndContext.Provider value="ancestor">
        <DndContext
          sensors={sensors}
          collisionDetection={presentationCollisionDetection}
        >
          <div className="relative flex h-full min-h-0 w-[60%] max-lg:w-full flex-1 flex-col overflow-hidden">
            {!isProfileKnown && (
              <p className="border-b-2 border-gray-500 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
                Still loading this controller&rsquo;s settings, so it cannot
                send to a display yet. Your outline and slides are available.
              </p>
            )}
            <Routes>
              <Route path="/" element={<Item />} />
              <Route path="item/*" element={<Navigate to={controllerBasePath} replace />} />
              <Route path="free" element={<FreeForms />} />
              <Route path="create" element={<CreateItem />} />
              <Route path="songs" element={<Songs />} />
              <Route path="bible" element={<Bible />} />
              <Route path="timers" element={<Timers />} />
              <Route path="preferences" element={<Preferences />} />
              <Route path="quick-links" element={<QuickLinks />} />
              <Route path="displays" element={<Displays />} />
              <Route
                path="monitor-settings"
                element={
                  <Navigate to={`${controllerBasePath}/displays`} replace />
                }
              />
            </Routes>
          </div>

          {canDrive && (
            <>
              <div
                id="aux-right-panel"
                ref={rightPanelRef}
                className={`flex h-full min-h-0 min-w-0 flex-col border-l-2 border-gray-500 bg-homepage-canvas transition-all lg:w-[25%] max-lg:absolute max-lg:inset-y-0 max-lg:right-0 ${activePanel === "right" ? "w-[65%] max-lg:z-20" : "w-0 max-lg:z-[-1]"}`}
              >
                <TransmitHandler maxQuickLinks={4} />
                <Media variant="panel" />
              </div>
            </>
          )}
          <MediaDragOverlay />
        </DndContext>
      </ItemSlidesDndContext.Provider>
    </ControllerPageShell>
  );
};

/** Shown when the church's controller list has loaded and this one is not in it. */
const AuxControllerUnavailable = ({ profileId }: { profileId: string }) => (
  <div className="dark flex h-dvh w-dvw flex-col items-center justify-center gap-3 bg-homepage-canvas p-6 text-center text-white">
    <h1 className="text-xl font-bold">This controller is not available</h1>
    <p className="max-w-prose text-sm text-gray-300">
      It may have been retired or removed. An administrator can check the list
      under Account &rsaquo; Controllers.
    </p>
    <p className="font-mono text-xs text-gray-500">{profileId}</p>
    <Link
      to="/home"
      className="text-sm text-cyan-400 underline underline-offset-2 hover:text-cyan-300"
    >
      Back to home
    </Link>
  </div>
);

/**
 * Route entry.
 *
 * The controller's identity is in the URL, so the page renders straight away.
 * It does not wait on the church-wide controller registry: blocking the whole
 * surface on that fetch left an operator watching a spinner for settings the
 * page can do without, and never recovered if the fetch never landed.
 *
 * Until the registry arrives the controller stands in as one that drives no
 * displays, so nothing can reach a screen by accident — see
 * `resolveControllerProfile`. Its outlines still load, because the outline
 * scope is the id from the route.
 */
const AuxController = () => {
  const { profileId = "" } = useParams();
  const profiles = useSelector(selectControllerProfiles);
  const isLoaded = useSelector(
    (state) => state.controllerProfiles?.isLoaded ?? false,
  );
  const profile = findControllerProfile(profiles, profileId);

  // Only refuse once the registry has actually spoken.
  if (isLoaded && (!profile?.enabled || profile.type !== "aux-presentation")) {
    return <AuxControllerUnavailable profileId={profileId} />;
  }

  return (
    <ActiveControllerProvider profileId={profileId}>
      <PresentationControllerModeProvider>
        <AuxControllerBody />
      </PresentationControllerModeProvider>
    </ActiveControllerProvider>
  );
};

export default AuxController;
