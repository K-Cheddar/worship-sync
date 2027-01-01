import {
  CSSProperties,
  MouseEventHandler,
  ReactNode,
  Ref,
  useContext,
  useCallback,
  useMemo,
  useState,
} from "react";
import Toolbar, {
  ToolbarVariant,
} from "../../containers/Toolbar/Toolbar";
import {
  ConnectionStatus,
  ControllerStartupInfo,
  StartupActivitySubscription,
} from "../../context/controllerInfo";
import ControllerLoadingOverlay from "./ControllerLoadingOverlay";
import { ThumbnailPreviewModeProvider } from "../../context/thumbnailPreviewMode";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { FocusedLyricsEditorContext } from "./FocusedLyricsEditorContext";

type ControllerPageShellProps = {
  children: ReactNode;
  user?: string;
  churchName?: string;
  dbProgress?: number | null;
  connectionStatus?: ConnectionStatus;
  startupInfo?: ControllerStartupInfo;
  subscribeToStartupActivity?: StartupActivitySubscription;
  scrollbarWidth?: string | number;
  toolbarVariant?: ToolbarVariant;
  hideToolbar?: boolean;
  onRootClick?: MouseEventHandler<HTMLDivElement>;
  mainClassName?: string;
  layoutRef?: Ref<HTMLDivElement>;
  mobilePanelNavigation?: ReactNode;
};

const ControllerPageShell = ({
  children,
  user,
  churchName,
  dbProgress,
  connectionStatus,
  startupInfo,
  subscribeToStartupActivity,
  scrollbarWidth,
  toolbarVariant = "default",
  hideToolbar = false,
  onRootClick,
  mainClassName = "flex flex-1 relative min-h-0 bg-homepage-canvas",
  layoutRef,
  mobilePanelNavigation,
}: ControllerPageShellProps) => {
  const controllerInfo = useContext(ControllerInfoContext);
  const recovery = controllerInfo?.contentDatabaseRecovery;
  const isStartupLoading =
    (dbProgress !== 100 && !recovery?.savedContentAvailable) ||
    (recovery?.status === "deferred" && !recovery.savedContentAvailable) ||
    startupInfo?.stage === "optimizing-offline-content";
  const [focusedLyricsEditors, setFocusedLyricsEditors] = useState<Set<string>>(
    () => new Set(),
  );
  const setEditorOpen = useCallback((editorId: string, open: boolean) => {
    setFocusedLyricsEditors((current) => {
      if (current.has(editorId) === open) return current;
      const next = new Set(current);
      if (open) next.add(editorId);
      else next.delete(editorId);
      return next;
    });
  }, []);
  const focusedLyricsEditorContextValue = useMemo(
    () => ({ setEditorOpen }),
    [setEditorOpen],
  );
  const toolbarIsHidden = hideToolbar || focusedLyricsEditors.size > 0;

  return (
    <ThumbnailPreviewModeProvider>
      <div
        data-testid="controller-page-shell-root"
        onClick={onRootClick}
        className="safe-area-controller-content dark bg-homepage-canvas flex h-dvh w-dvw list-none flex-col overflow-hidden text-white"
        style={
          {
            "--scrollbar-width": scrollbarWidth,
          } as CSSProperties
        }
      >
        <ControllerLoadingOverlay
          dbProgress={dbProgress}
          connectionStatus={connectionStatus}
          startupInfo={startupInfo}
          subscribeToStartupActivity={subscribeToStartupActivity}
          user={user}
          churchName={churchName}
        />
        <FocusedLyricsEditorContext.Provider value={focusedLyricsEditorContextValue}>
          <div
            data-testid="controller-interaction-layer"
            inert={isStartupLoading}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <div
              data-testid="controller-toolbar-region"
              aria-hidden={toolbarIsHidden || undefined}
              className={toolbarIsHidden ? "hidden" : undefined}
            >
              <Toolbar
                variant={toolbarVariant}
                className="flex shrink-0 overflow-y-hidden border-b-2 border-gray-500 bg-homepage-canvas text-sm"
              />
            </div>
            <div id="controller-main" className={mainClassName} ref={layoutRef}>
              {children}
            </div>
            {!toolbarIsHidden ? mobilePanelNavigation : null}
          </div>
        </FocusedLyricsEditorContext.Provider>
      </div>
    </ThumbnailPreviewModeProvider>
  );
};

export default ControllerPageShell;
