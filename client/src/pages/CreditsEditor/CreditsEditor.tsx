import {
  useCallback,
  useContext,
  useEffect,

  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useNavigate } from "react-router-dom";
import Credits from "../../containers/Credits/Credits";
import { default as CreditsEditorContainer } from "../../containers/Credits/CreditsEditor";
import {
  ArrowLeft,
  Check,
  CircleAlert,
  History,
  Home,
  Layers,
  Menu as MenuIcon,

  PanelsTopLeft,
  Presentation,
  RefreshCcw,
  Settings,
} from "lucide-react";
import Icon from "../../components/Icon/Icon";
import { useDispatch, useSelector } from "../../hooks";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { DBItemListDetails, ItemLists } from "../../types";
import { getOverlaysByIds } from "../../utils/dbUtils";
import {
  initiateCreditsScene,
  initiateLiveCredits,
  initiateTransitionScene,
  initiateScheduleName,
} from "../../store/creditsSlice";
import {
  initiateItemLists,
  setInitialItemList,
  updateItemListsFromRemote,
} from "../../store/itemListsSlice";
import ControllerLoadingOverlay from "../../components/ControllerPageShell/ControllerLoadingOverlay";
import { GlobalInfoContext } from "../../context/globalInfo";
import Button from "../../components/Button/Button";
import {
  Tabs,
  TabsList,
  TabsTrigger,
  lineTabsListShellClassName,
  lineTabsTriggerClassName,
} from "@/components/ui/tabs";
import cn from "classnames";
import ActionBar, { type ActionBarItem as ActionBarItemDef } from "../../components/ActionBar/ActionBar";
import { onValue, ref } from "firebase/database";
import Menu from "../../components/Menu/Menu";
import Outlines from "../../containers/Toolbar/ToolbarElements/Outlines";
import UserSection from "../../containers/Toolbar/ToolbarElements/UserSection";
import Undo from "../../containers/Toolbar/ToolbarElements/Undo";
import { setItemListIsLoading } from "../../store/itemListSlice";
import { initiateOverlayList } from "../../store/overlaysSlice";
import { getChurchDataPath } from "../../utils/firebasePaths";
import { CREDITS_EDITOR_PAGE_READY, type RootState } from "../../store/store";
import CreditHistoryDrawer from "../../containers/Credits/CreditHistoryDrawer";
import CreditsSettingsDrawer from "../../containers/Credits/CreditsSettingsDrawer";
import { CreditsPreviewSkeleton } from "../../containers/Credits/CreditsEditorSkeleton";
import { useGenerateCreditsFromOverlays } from "../../hooks/useGenerateCreditsFromOverlays";
import { setOverlayCreditsSettingsDrawerOpen } from "../../store/preferencesSlice";
import {
  setServicePlanningFloatingWindowDismissed,
  setServicePlanningRestoredOutlineUnlessStale,
} from "../../store/servicePlanningImportSlice";
import ServicePlanningSyncFloatingWindow from "../Controller/ServicePlanningSyncFloatingWindow";
import GeneratedCreditsFloatingWindow from "./GeneratedCreditsFloatingWindow";
import { useAboutChangelogMenu } from "../../hooks/useAboutChangelogMenu";
import { useInterfaceZoom } from "../../hooks/useInterfaceZoom";
import { interfaceZoomMenuItem } from "../../components/InterfaceZoomMenuControl/InterfaceZoomMenuControl";
import { isViewOnlyAccess } from "../../utils/accessTiers";
import { getPlatformCapabilities } from "../../utils/platformCapabilities";
import { isControllerStartupBlockingContent } from "../../utils/controllerStartupReadiness";

export type CreditsEditorProps = {
  /** Render inside overlay controller shell (no duplicate menu, outlines, or full-page loading). */
  embeddedInOverlayController?: boolean;
};

const CreditsEditor = ({
  embeddedInOverlayController = false,
}: CreditsEditorProps) => {
  const navigate = useNavigate();
  const {
    aboutChangelogMenuItems,
    aboutChangelogModals,
    updateReadyVersion,
  } = useAboutChangelogMenu();
  useInterfaceZoom();
  const { list, isInitialized: creditsInitialized, isLoading: creditsLoading } =
    useSelector((state) => state.undoable.present.credits);
  /** Which outline's credits we edit (Outlines dropdown updates `selectedList`). */
  const outlineIdForCredits = useSelector(
    (state) =>
      state.undoable.present.itemLists.selectedList?._id ??
      state.undoable.present.itemLists.activeList?._id,
  );
  const itemListsReady = useSelector(
    (state) => state.undoable.present.itemLists.isInitialized,
  );
  const hasDispatchedPageReady = useRef(false);
  const {
    generateFromOverlays,
    isGenerating,
    justGenerated,
    hasOverlays,
  } = useGenerateCreditsFromOverlays();
  const scrollbarWidth = useSelector(
    (state: RootState) =>
      state.undoable.present.preferences?.scrollbarWidth ?? "thin",
  );

  const {
    db,
    dbProgress,
    connectionStatus,
    startupInfo,
    subscribeToStartupActivity,
    contentDatabaseRecovery,
  } = useContext(ControllerInfoContext) ?? {};
  const contentReady = !isControllerStartupBlockingContent({
    dbProgress,
    recovery: contentDatabaseRecovery,
    startupInfo,
  });
  const [isEditorMobile, setIsEditorMobile] = useState(false);

  const { churchId, firebaseDb, access } = useContext(GlobalInfoContext) || {};
  const canEditCredits = !isViewOnlyAccess(access);
  const dispatch = useDispatch();

  const overlayCreditsSettingsDrawerOpen = useSelector(
    (state: RootState) =>
      state.undoable.present.preferences.overlayCreditsSettingsDrawerOpen,
  );

  const serviceOutline = useSelector(
    (state: RootState) => state.servicePlanningImport?.serviceOutline,
  );
  const hasServicePlanningImportSlice = useSelector(
    (state: RootState) => Boolean(state.servicePlanningImport),
  );

  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [isSettingsDrawerOpen, setIsSettingsDrawerOpen] = useState(false);
  const [isHistoryDrawerOpen, setIsHistoryDrawerOpen] = useState(false);


  const actionBarItemDefs = useMemo((): ActionBarItemDef[] => {
    const items: ActionBarItemDef[] = [];
    if (canEditCredits) {
      items.push({
        id: "generate-credits",
        label: isGenerating ? "Generating..." : justGenerated ? "Generated." : "Generate Credits",
        disabled: !contentReady || !hasOverlays || isGenerating,
        renderButton: (isMeasure) => (
          <Button
            data-testid={isMeasure ? undefined : "generate-credits-button"}
            disabled={!contentReady || !hasOverlays || isGenerating}
            isLoading={isGenerating}
            tabIndex={isMeasure ? -1 : undefined}
            onClick={isMeasure || !contentReady ? undefined : () => generateFromOverlays()}
            color={justGenerated ? "#84cc16" : "#22d3ee"}
            svg={justGenerated ? Check : RefreshCcw}
          >
            {isGenerating ? "Generating..." : justGenerated ? "Generated." : "Generate Credits"}
          </Button>
        ),
        onOverflowSelect: () => { if (contentReady) generateFromOverlays(); },
        renderOverflowItem: () => (
          <span className="flex items-center gap-1.5">
            {justGenerated
              ? <Check className="size-3.5 shrink-0 text-[#84cc16]" aria-hidden />
              : <RefreshCcw className="size-3.5 shrink-0 text-cyan-400" aria-hidden />}
            {isGenerating ? "Generating..." : justGenerated ? "Generated." : "Generate Credits"}
          </span>
        ),
      });
    }
    items.push({
      id: "open-service-plan",
      label: "Open Service Plan",
      disabled: !contentReady || !serviceOutline,
      renderButton: (isMeasure) => (
        <Button
          variant="primary"
          color="#22d3ee"
          svg={PanelsTopLeft}
          disabled={!contentReady || !serviceOutline}
          tabIndex={isMeasure ? -1 : undefined}
          onClick={isMeasure || !contentReady ? undefined : () => dispatch(setServicePlanningFloatingWindowDismissed(false))}
        >
          Open Service Plan
        </Button>
      ),
      onOverflowSelect: () => { if (contentReady) dispatch(setServicePlanningFloatingWindowDismissed(false)); },
      renderOverflowItem: () => (
        <span className="flex items-center gap-1.5">
          <PanelsTopLeft className="size-3.5 shrink-0 text-cyan-400" aria-hidden />
          Open Service Plan
        </span>
      ),
    });
    return items;
  }, [canEditCredits, contentReady, dispatch, generateFromOverlays, hasOverlays, isGenerating, justGenerated, serviceOutline]);

  const mobileActionBarItemDefs = useMemo((): ActionBarItemDef[] => {
    const items: ActionBarItemDef[] = [];
    if (canEditCredits) {
      items.push({
        id: "generate-credits",
        label: isGenerating ? "Generating..." : justGenerated ? "Generated." : "Generate Credits",
        disabled: !contentReady || !hasOverlays || isGenerating,
        renderButton: (isMeasure) => (
          <Button
            disabled={!contentReady || !hasOverlays || isGenerating}
            isLoading={isGenerating}
            tabIndex={isMeasure ? -1 : undefined}
            onClick={isMeasure || !contentReady ? undefined : () => generateFromOverlays()}
            color={justGenerated ? "#84cc16" : "#22d3ee"}
            svg={justGenerated ? Check : RefreshCcw}
          >
            {isGenerating ? "Generating..." : justGenerated ? "Generated." : "Generate Credits"}
          </Button>
        ),
        onOverflowSelect: () => { if (contentReady) generateFromOverlays(); },
        renderOverflowItem: () => (
          <span className="flex items-center gap-1.5">
            {justGenerated
              ? <Check className="size-3.5 shrink-0 text-[#84cc16]" aria-hidden />
              : <RefreshCcw className="size-3.5 shrink-0 text-cyan-400" aria-hidden />}
            {isGenerating ? "Generating..." : justGenerated ? "Generated." : "Generate Credits"}
          </span>
        ),
      });
    }
    items.push({
      id: "open-service-plan",
      label: "Open Service Plan",
      disabled: !contentReady || !serviceOutline,
      renderButton: (isMeasure) => (
        <Button
          variant="secondary"
          svg={PanelsTopLeft}
          disabled={!contentReady || !serviceOutline}
          tabIndex={isMeasure ? -1 : undefined}
          onClick={isMeasure || !contentReady ? undefined : () => dispatch(setServicePlanningFloatingWindowDismissed(false))}
        >
          Open Service Plan
        </Button>
      ),
      onOverflowSelect: () => { if (contentReady) dispatch(setServicePlanningFloatingWindowDismissed(false)); },
      renderOverflowItem: () => (
        <span className="flex items-center gap-1.5">
          <PanelsTopLeft className="size-3.5 shrink-0 text-cyan-400" aria-hidden />
          Open Service Plan
        </span>
      ),
    });
    return items;
  }, [canEditCredits, contentReady, dispatch, generateFromOverlays, hasOverlays, isGenerating, justGenerated, serviceOutline]);

  const creditsSettingsDrawerOpen = embeddedInOverlayController
    ? overlayCreditsSettingsDrawerOpen
    : isSettingsDrawerOpen;

  const handleCloseCreditsSettingsDrawer = useCallback(() => {
    setIsSettingsDrawerOpen(false);
    if (embeddedInOverlayController) {
      dispatch(setOverlayCreditsSettingsDrawerOpen(false));
    }
  }, [dispatch, embeddedInOverlayController]);

  useEffect(() => {
    if (!db) return;
    (async () => {
      try {
        const response: ItemLists | undefined = await db.get("ItemLists");
        const lists = response?.itemLists ?? [];
        if (lists.length) {
          if (!itemListsReady) {
            dispatch(
              initiateItemLists({
                itemLists: lists,
              }),
            );
            if (response?.activeList) {
              dispatch(setInitialItemList(response.activeList._id));
            }
          } else {
            dispatch(
              updateItemListsFromRemote({
                itemLists: lists,
                activeListId: response?.activeList?._id,
              }),
            );
          }
        }
      } catch (e) {
        console.error(e);
      }
    })();
  }, [db, dispatch, itemListsReady]);

  useEffect(() => {
    if (!db || !outlineIdForCredits) return;
    dispatch(setItemListIsLoading(true));
    (async () => {
      try {
        const response: DBItemListDetails | undefined = await db.get(
          outlineIdForCredits,
        );
        const overlaysIds = response?.overlays || [];
        const formattedOverlays = await getOverlaysByIds(db, overlaysIds);
        dispatch(initiateOverlayList(formattedOverlays));
        dispatch(
          setServicePlanningRestoredOutlineUnlessStale(
            response?.serviceOutline ?? null,
          ),
        );
      } catch (e) {
        console.error(e);
      }
      dispatch(setItemListIsLoading(false));
    })();
  }, [db, outlineIdForCredits, dispatch]);

  useEffect(() => {
    if (creditsInitialized && !hasDispatchedPageReady.current) {
      hasDispatchedPageReady.current = true;
      dispatch({ type: CREDITS_EDITOR_PAGE_READY });
    }
  }, [creditsInitialized, dispatch]);

  useEffect(() => {
    if (!firebaseDb || !churchId) return;
    const creditsRef = (field: string) =>
      ref(firebaseDb, getChurchDataPath(churchId, "credits", field));
    const subscriptions = [
      onValue(creditsRef("transitionScene"), snapshot =>
        dispatch(initiateTransitionScene(snapshot.val() ?? ""))),
      onValue(creditsRef("creditsScene"), snapshot =>
        dispatch(initiateCreditsScene(snapshot.val() ?? ""))),
      onValue(creditsRef("scheduleName"), snapshot =>
        dispatch(initiateScheduleName(snapshot.val() ?? ""))),
      onValue(creditsRef("publishedList"), snapshot =>
        dispatch(initiateLiveCredits(snapshot.val() ?? []))),
    ];
    return () => subscriptions.forEach(unsubscribe => unsubscribe?.());
  }, [churchId, dispatch, firebaseDb]);

  const editorRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) {
        setIsEditorMobile(false);
        return;
      }
      const resizeObserver = new ResizeObserver((entries) => {
        const width = entries[0].borderBoxSize[0].inlineSize;
        // Keep this page's drawer sizing tied to the editor's 768px container width.
        if (width < 768) {
          setIsEditorMobile(true);
        } else {
          setIsEditorMobile(false);
        }
      });

      resizeObserver.observe(node);
      return () => {
        resizeObserver.disconnect();
      };
    },
    []
  );

  const handleBack = useCallback(() => {
    const historyIndex =
      typeof window.history.state?.idx === "number"
        ? window.history.state.idx
        : undefined;

    if ((historyIndex ?? 0) > 0 || window.history.length > 1) {
      navigate(-1);
      return;
    }

    navigate("/home");
  }, [navigate]);

  const creditsMenuItems = useMemo(
    () => {
      const capabilities = getPlatformCapabilities();
      return [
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
        onClick: () => navigate("/home"),
      },
      {
        element: (
          <div className="flex items-center gap-2 max-md:min-h-12">
            <Icon svg={Presentation} color="#d1d5dc" />
            Presentation Controller
          </div>
        ),
        to: "/controller",
      },
      {
        element: (
          <div className="flex items-center gap-2 max-md:min-h-12">
            <Icon svg={Layers} color="#d1d5dc" />
            Overlay Controller
          </div>
        ),
        to: "/overlay-controller",
      },
      ...aboutChangelogMenuItems,
      interfaceZoomMenuItem,
      ...(canEditCredits
        ? [
          {
            element: (
              <div className="flex items-center gap-2 max-md:min-h-12">
                <Icon svg={Settings} color="#d1d5dc" />
                Settings
              </div>
            ),
            onClick: () => setIsSettingsDrawerOpen(true),
          },
          {
            element: (
              <>
                <Icon svg={History} color="#d1d5dc" />
                History
              </>
            ),
            onClick: () => setIsHistoryDrawerOpen(true),
          },
        ]
        : []),
      ].filter((item) => {
        if (item.to === "/controller") return capabilities.presentationController;
        if (item.to === "/overlay-controller") return capabilities.overlayController;
        return true;
      });
    },
    [aboutChangelogMenuItems, handleBack, navigate, canEditCredits]
  );

  const mobileEditorPreviewTabs = (
    <Tabs
      value={isPreviewOpen ? "preview" : "editor"}
      onValueChange={(v) => setIsPreviewOpen(v === "preview")}
      className="w-full gap-0"
    >
      <TabsList variant="line" className={lineTabsListShellClassName}>
        <TabsTrigger value="editor" className={lineTabsTriggerClassName}>
          Editor
        </TabsTrigger>
        <TabsTrigger value="preview" className={lineTabsTriggerClassName}>
          Preview
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );

  return (
    <div
      ref={editorRef}
      className={cn(
        embeddedInOverlayController
          ? "flex min-h-0 flex-1 flex-col gap-2 overflow-hidden bg-homepage-canvas text-white"
          : "flex h-dvh w-dvw flex-col gap-2 overflow-hidden bg-homepage-canvas text-white",
      )}
      style={{ "--scrollbar-width": scrollbarWidth } as CSSProperties}
    >
      {!embeddedInOverlayController && (
        <div className="min-h-0">
          <div className="flex w-full flex-col gap-2 bg-gray-800 px-2 py-1 md:h-[48px] md:min-h-[48px] md:flex-row md:items-center md:gap-2 md:px-2 md:py-0">
            <div className="flex w-full min-w-0 items-center gap-2">
              <Menu
                menuItems={creditsMenuItems}
                align="start"
                TriggeringButton={
                  <Button
                    variant="tertiary"
                    className="w-fit"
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
              {canEditCredits && (
                <div className="border-l-2 border-gray-400 pl-4">
                  <Undo disabled={!contentReady} />
                </div>
              )}
              <div className="hidden min-w-0 flex-1 items-center gap-2 border-l-2 border-gray-400 pl-4 md:flex">
                <Outlines className="min-w-0 shrink" />
                {/* Action bar with overflow */}
                <ActionBar items={actionBarItemDefs} className="min-w-0 flex-1" gap={8} overflowMenuClassName="min-w-48" />
              </div>
              <div className="ml-auto shrink-0">
                <UserSection variant="compact" />
              </div>
            </div>
            {/* Mobile-only row: Outlines + buttons with overflow */}
            <div className="flex w-full min-w-0 items-center gap-2 border-t border-gray-600 pt-2 md:hidden">
              <Outlines className="min-w-0 shrink" />
              <ActionBar items={mobileActionBarItemDefs} className="min-w-0 flex-1" gap={8} overflowMenuClassName="min-w-48" />
            </div>
          </div>
          <div className="mt-2 px-4 md:hidden">{mobileEditorPreviewTabs}</div>
        </div>
      )}

      {embeddedInOverlayController && (
        <div className="flex shrink-0 flex-col gap-2 border-b border-gray-700 px-4 pb-3 pt-1 md:hidden">
          {mobileEditorPreviewTabs}
        </div>
      )}

      <div className="relative flex min-h-0 flex-1">
        {!embeddedInOverlayController && (
          <ControllerLoadingOverlay
            dbProgress={dbProgress}
            connectionStatus={connectionStatus}
            startupInfo={startupInfo}
            subscribeToStartupActivity={subscribeToStartupActivity}
          />
        )}
        <div
          data-testid="credits-editor-content"
          inert={!embeddedInOverlayController && !contentReady}
          className="flex min-h-0 flex-1 gap-2 px-4 pb-4"
        >
          <CreditsEditorContainer
            className={isPreviewOpen ? "max-md:hidden" : ""}
            isMobile={isEditorMobile}
          />

          <section
            data-testid="credits-preview-container"
            className={cn(
              "flex-1 text-center flex flex-col",
              !isPreviewOpen && "max-md:hidden"
            )}
          >
            <h2 className="text-lg font-semibold min-h-0">Preview</h2>
            {creditsLoading ? (
              <CreditsPreviewSkeleton />
            ) : (
              <Credits isPreview credits={list} />
            )}
          </section>
        </div>
      </div>
      <CreditsSettingsDrawer
        isOpen={creditsSettingsDrawerOpen}
        onClose={handleCloseCreditsSettingsDrawer}
        size={isEditorMobile ? "xl" : "md"}
        position={isEditorMobile ? "bottom" : "right"}
      />
      <CreditHistoryDrawer
        key={JSON.stringify([churchId, db?.name])}
        isOpen={isHistoryDrawerOpen}
        onClose={() => setIsHistoryDrawerOpen(false)}
        size={isEditorMobile ? "xl" : "lg"}
        position={isEditorMobile ? "bottom" : "right"}
      />
      {!embeddedInOverlayController && hasServicePlanningImportSlice && (
        <ServicePlanningSyncFloatingWindow hideOutlineActions />
      )}
      {!embeddedInOverlayController && <GeneratedCreditsFloatingWindow />}
      {!embeddedInOverlayController && aboutChangelogModals}
    </div>
  );
};

export default CreditsEditor;
