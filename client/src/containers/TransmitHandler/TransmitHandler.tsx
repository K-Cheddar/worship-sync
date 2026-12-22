import {
  Fragment,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import Toggle from "../../components/Toggle/Toggle";
import { useDispatch, useSelector } from "../../hooks";
import { shallowEqual } from "react-redux";
import {
  setTransmitToAll,
  clearStreamOverlaysOnly,
  setStreamItemContentBlocked,
  toggleOutputTransmitting,
  clearAll,
  clearStream,
  selectOutputSlot,
  selectOutputSlots,
  selectDisplayRenderIdentity,
  selectDisplayRenderSlot,
  selectOutputFollowingName,
} from "../../store/presentationSlice";
import Button from "../../components/Button/Button";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { GlobalInfoContext } from "../../context/globalInfo";
import ErrorBoundary from "../../components/ErrorBoundary/ErrorBoundary";
import cn from "classnames";
import {
  ChevronDown,
  MessagesSquare,
  MonitorUp,
  MonitorX,
} from "lucide-react";
import OverlappingDisplaysIcon from "../../components/QuickLink/OverlappingDisplaysIcon";
import QuickLink from "../../components/QuickLink/QuickLink";
import type { ContextualQuickLinkItem } from "../../components/QuickLink/ContextualQuickLink";
import { CLEAR_ACTION_ICON_COLOR } from "../../constants";
import ProjectorPresentationPreview from "./ProjectorPresentationPreview";
import MonitorPresentationPreview from "./MonitorPresentationPreview";
import StreamPresentationPreview from "./StreamPresentationPreview";
import MirrorDisplayPreview from "./MirrorDisplayPreview";
import BoardMonitorPreview from "./BoardMonitorPreview";
import { useResolvedBoardDisplayAlias } from "../../boards/useResolvedBoardDisplayAlias";
import {
  isPushOutputType,
  getBoardCapableOutputs,
} from "../../utils/displayOutputs";
import { getQuickLinksForOutput } from "../../utils/quickLinksForOutput";
import { QuickLinkType } from "../../types";
import { selectDisplayOutputs } from "../../store/displayOutputsSlice";
import { selectControllerProfiles } from "../../store/controllerProfilesSlice";
import { useActiveControllerProfile } from "../../context/activeController";
import { getControllerOutputs } from "../../utils/controllerProfiles";
import MirrorDisplayTile from "../../components/MirrorDisplay/MirrorDisplayTile";
import AnimateCollapse from "../../components/AnimateCollapse/AnimateCollapse";
import {
  selectDisplayMirrorSettingsChurchId,
  selectDisplayMirrorSettingsLoaded,
  selectDisplayMirrorSettingsRaw,
} from "../../store/displayMirrorSettingsSlice";
import { normalizeDisplayMirrorSetting } from "../../utils/displayMirrorSettings";

export type TransmitScreen = "projector" | "monitor" | "stream";

type TransmitPanelVisibility = {
  mirrorControlsOpenByOutputId: Record<string, boolean>;
  boardPanelVisible: boolean;
  boardSectionOpen: boolean;
};

const DEFAULT_TRANSMIT_PANEL_VISIBILITY: TransmitPanelVisibility = {
  mirrorControlsOpenByOutputId: {},
  boardPanelVisible: false,
  boardSectionOpen: false,
};

const getTransmitPanelVisibilityStorageKey = (
  churchId: string | undefined,
  controllerId: string,
) =>
  `worshipsync:transmit-panel-visibility:v1:${encodeURIComponent(churchId || "local")}:${encodeURIComponent(controllerId)}`;

const readTransmitPanelVisibility = (key: string): TransmitPanelVisibility => {
  try {
    if (typeof window === "undefined") return DEFAULT_TRANSMIT_PANEL_VISIBILITY;
    const storedValue = window.localStorage.getItem(key);
    if (!storedValue) return DEFAULT_TRANSMIT_PANEL_VISIBILITY;
    const parsed: unknown = JSON.parse(storedValue);
    if (!parsed || typeof parsed !== "object") {
      return DEFAULT_TRANSMIT_PANEL_VISIBILITY;
    }

    const storedMirrorControls = (
      parsed as Partial<TransmitPanelVisibility>
    ).mirrorControlsOpenByOutputId;
    const mirrorControlsOpenByOutputId: Record<string, boolean> = {};
    if (storedMirrorControls && typeof storedMirrorControls === "object") {
      for (const [outputId, isOpen] of Object.entries(storedMirrorControls)) {
        if (typeof isOpen === "boolean") {
          mirrorControlsOpenByOutputId[outputId] = isOpen;
        }
      }
    }

    const storedVisibility = parsed as Partial<TransmitPanelVisibility>;
    return {
      mirrorControlsOpenByOutputId,
      boardPanelVisible: storedVisibility.boardPanelVisible === true,
      boardSectionOpen:
        typeof storedVisibility.boardSectionOpen === "boolean"
          ? storedVisibility.boardSectionOpen
          : storedVisibility.boardPanelVisible === true,
    };
  } catch {
    return DEFAULT_TRANSMIT_PANEL_VISIBILITY;
  }
};

const writeTransmitPanelVisibility = (
  key: string,
  visibility: TransmitPanelVisibility,
) => {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(key, JSON.stringify(visibility));
    }
  } catch {
    // Storage may be unavailable in private browsing; the live UI still works.
  }
};

const DEFAULT_TRANSMIT_SCREENS: TransmitScreen[] = [
  "projector",
  "monitor",
  "stream",
];

type TransmitHandlerProps = {
  visibleScreens?: TransmitScreen[];
  /** DisplayWindow width multiplier (1 = default 14vw / 32vw mobile). */
  previewScale?: number;
  /**
   * Fill the parent width with true 16:9 stages (like ItemSlides). Prefer this
   * over a large previewScale when previews should use the full column.
   */
  fillWidth?: boolean;
  /** Arrange projector / monitor / stream previews in 1 or 2 columns. */
  columns?: 1 | 2;
  /** Renders live output previews without any transmit, clear, or quick-link controls. */
  readOnly?: boolean;
  variant?: "default" | "overlayStreamFocus";
  showStreamOverlayOnlyToggle?: boolean;
  showClearStreamOverlaysButton?: boolean;
  /** Legacy layout hint retained for caller compatibility; the compact rail owns capacity now. */
  maxQuickLinks?: number;
  /**
   * When false, presentation tiles stay mounted, pause file-video playback,
   * and skip animation/capture work. Used by Current Service while Displays is
   * CSS-hidden.
   */
  isPreviewActive?: boolean;
};

const TransmitHandler = ({
  visibleScreens = DEFAULT_TRANSMIT_SCREENS,
  previewScale = 1,
  fillWidth = false,
  columns = 1,
  readOnly = false,
  variant = "default",
  showStreamOverlayOnlyToggle = false,
  showClearStreamOverlaysButton = false,
  isPreviewActive = true,
}: TransmitHandlerProps) => {
  // Outputs this surface shows: the displays the active controller owns, then
  // narrowed to the render profiles the caller asked for. `visibleScreens` stays
  // a type filter, so the overlay controller keeps showing "the stream ones"
  // without naming them.
  //
  // The ownership narrowing is a no-op for the unscoped built-ins, and it is
  // what keeps an auxiliary controller from showing — or arming — a display
  // that belongs to someone else.
  const displayOutputs = useSelector(selectDisplayOutputs);
  const displayOutputsLoaded = useSelector((state) => state.displayOutputs?.isLoaded ?? false);
  const displayOutputsChurchId = useSelector((state) => state.displayOutputs?.syncedChurchId ?? null);
  const controllerProfiles = useSelector(selectControllerProfiles);
  const controllerProfilesLoaded = useSelector((state) => state.controllerProfiles?.isLoaded ?? false);
  const controllerProfilesChurchId = useSelector((state) => state.controllerProfiles?.syncedChurchId ?? null);
  const { churchId } = useContext(GlobalInfoContext) || {};
  const mirrorSettingsRaw = useSelector(selectDisplayMirrorSettingsRaw);
  const mirrorSettingsLoaded = useSelector(selectDisplayMirrorSettingsLoaded);
  const mirrorSettingsChurchId = useSelector(selectDisplayMirrorSettingsChurchId);
  const mirrorSettingsReady =
    mirrorSettingsLoaded &&
    (!churchId || mirrorSettingsChurchId === churchId) &&
    displayOutputsLoaded &&
    (!churchId || displayOutputsChurchId === churchId) &&
    controllerProfilesLoaded &&
    (!churchId || controllerProfilesChurchId === churchId);
  const controllerProfile = useActiveControllerProfile();
  const ownedOutputs = useMemo(
    () => getControllerOutputs(controllerProfile, displayOutputs),
    [controllerProfile, displayOutputs],
  );
  const visibleOutputs = useMemo(
    () =>
      ownedOutputs.filter(
        (output) =>
          isPushOutputType(output.type) &&
          visibleScreens.includes(output.type as TransmitScreen),
      ),
    [ownedOutputs, visibleScreens],
  );
  const followingOutputIdByOutputId = useSelector((state) => {
    const following: Record<string, string> = {};
    for (const slot of Object.values(selectOutputSlots(state))) {
      following[slot.id] = slot.followingOutputId;
    }
    return following;
  }, shallowEqual);
  const followingOutputNameByOutputId = useSelector((state) => {
    const followingNames: Record<string, string> = {};
    for (const output of visibleOutputs) {
      followingNames[output.id] = selectOutputFollowingName(state, output.id);
    }
    return followingNames;
  }, shallowEqual);
  const boardAliasIdByOutputId = useSelector((state) => {
    const aliases: Record<string, string> = {};
    for (const output of visibleOutputs) {
      if (output.type !== "projector" && output.type !== "monitor") continue;
      const renderIdentity = selectDisplayRenderIdentity(
        state,
        output.id,
        "effective",
        output.type,
      );
      aliases[output.id] =
        selectDisplayRenderSlot(state, renderIdentity, output.type).boardAliasId ?? "";
    }
    return aliases;
  }, shallowEqual);
  const mirrorSettingByOutputId = useMemo(() => {
    if (!mirrorSettingsReady) return {};
    const rawSettings =
      mirrorSettingsRaw && typeof mirrorSettingsRaw === "object"
        ? (mirrorSettingsRaw as Record<string, unknown>)
        : {};
    return Object.fromEntries(
      visibleOutputs.map((output) => [
        output.id,
        normalizeDisplayMirrorSetting(
          rawSettings[output.id],
          output,
          displayOutputs,
          controllerProfiles,
          controllerProfile.id,
          followingOutputIdByOutputId[output.id],
        ),
      ]),
    );
  }, [
    mirrorSettingsReady,
    mirrorSettingsRaw,
    visibleOutputs,
    displayOutputs,
    controllerProfiles,
    controllerProfile.id,
    followingOutputIdByOutputId,
  ]);
  // The overlay controller's focused header acts on the first stream output it
  // shows; per-stream control lives on each tile below it.
  const primaryStreamOutput = visibleOutputs.find(
    (output) => output.type === "stream",
  );
  const primaryStreamOutputId = primaryStreamOutput?.id ?? "stream";

  // The header acts on the primary stream, so it has to report that stream —
  // "any stream is live" would show Live on while the control below it turns
  // the primary on instead of off.
  const isStreamTransmitting = useSelector(
    (state) =>
      selectOutputSlot(state, primaryStreamOutputId, "stream").isTransmitting,
  );
  const streamItemContentBlocked = useSelector(
    (state) =>
      selectOutputSlot(state, primaryStreamOutputId, "stream")
        .itemContentBlocked,
  );

  const dispatch = useDispatch();

  const isMediaExpanded = useSelector(
    (state) => state.undoable.present.preferences.isMediaExpanded,
  );
  const quickLinks = useSelector(
    (state) => state.undoable.present.preferences.quickLinks,
  );
  const timers = useSelector((state) => state.timers.timers);
  const defaultQuickLinks = useSelector(
    (state) => state.undoable.present.preferences.defaultQuickLinks,
  );

  const { isMobile } = useContext(ControllerInfoContext) || {};

  const supportsDiscussionBoard = controllerProfile.type === "presentation";
  const boardCapableOutputs = useMemo(
    () => getBoardCapableOutputs(ownedOutputs),
    [ownedOutputs],
  );

  // Only the Presentation controller may discover or control its board hosts.
  const boardHostOutputId = useSelector((state) => {
    const outputSlots = selectOutputSlots(state);
    for (const output of boardCapableOutputs) {
      if (outputSlots[output.id]?.boardAliasId) return output.id;
    }
    return "";
  });
  const panelVisibilityStorageKey = getTransmitPanelVisibilityStorageKey(
    churchId,
    controllerProfile.id,
  );
  const [storedPanelVisibility, setStoredPanelVisibility] = useState(() => ({
    key: panelVisibilityStorageKey,
    value: readTransmitPanelVisibility(panelVisibilityStorageKey),
  }));
  const panelVisibility =
    storedPanelVisibility.key === panelVisibilityStorageKey
      ? storedPanelVisibility.value
      : readTransmitPanelVisibility(panelVisibilityStorageKey);
  const isMirrorControlsOpenByOutputId =
    panelVisibility.mirrorControlsOpenByOutputId;
  const isBoardPanelVisible = panelVisibility.boardPanelVisible;
  const isBoardSectionOpen = panelVisibility.boardSectionOpen;
  const savePanelVisibility = useCallback(
    (nextVisibility: TransmitPanelVisibility) => {
      writeTransmitPanelVisibility(panelVisibilityStorageKey, nextVisibility);
      setStoredPanelVisibility({
        key: panelVisibilityStorageKey,
        value: nextVisibility,
      });
    },
    [panelVisibilityStorageKey],
  );
  const toggleMirrorControls = useCallback((outputId: string) => {
    savePanelVisibility({
      ...panelVisibility,
      mirrorControlsOpenByOutputId: {
        ...panelVisibility.mirrorControlsOpenByOutputId,
        [outputId]: !panelVisibility.mirrorControlsOpenByOutputId[outputId],
      },
    });
  }, [panelVisibility, savePanelVisibility]);
  const toggleBoardPanel = useCallback(() => {
    savePanelVisibility({
      ...panelVisibility,
      boardPanelVisible: !panelVisibility.boardPanelVisible,
      boardSectionOpen: !panelVisibility.boardPanelVisible
        ? true
        : panelVisibility.boardSectionOpen,
    });
  }, [panelVisibility, savePanelVisibility]);
  const toggleBoardSection = useCallback(() => {
    savePanelVisibility({
      ...panelVisibility,
      boardSectionOpen: !panelVisibility.boardSectionOpen,
    });
  }, [panelVisibility, savePanelVisibility]);

  const liveByOutputId = useSelector((state) => {
    const map: Record<string, boolean> = {};
    for (const slot of Object.values(selectOutputSlots(state))) {
      map[slot.id] = slot.isTransmitting;
    }
    return map;
  }, shallowEqual);

  // Stable per-output callbacks; recreating these each render would defeat the
  // memo on the preview tiles during live use.
  const toggleByOutputId = useMemo(() => {
    const map: Record<string, () => void> = {};
    for (const output of visibleOutputs) {
      map[output.id] = () => dispatch(toggleOutputTransmitting(output.id));
    }
    return map;
  }, [visibleOutputs, dispatch]);

  // Derived from the displays actually on screen, not from the caller's type
  // filter. A controller that drives no monitor was still being offered the
  // discussion board and the bulk controls, because it "asked for" all three
  // types by default while owning only a projector.
  const hasOutputOfType = (type: TransmitScreen) =>
    visibleOutputs.some((output) => output.type === type);
  const showMonitor = hasOutputOfType("monitor");
  const showStream = hasOutputOfType("stream");

  // Discussion board → monitor: only relevant on the main controller. Resolve the
  // church's board from the server (not just this device's stored alias) so the
  // tile shows even on a device that has never opened the board. Collapsed by
  // default so it stays out of the way until needed.
  const boardAliasId = useResolvedBoardDisplayAlias({
    enabled:
      supportsDiscussionBoard && !readOnly && variant === "default" && showMonitor,
  });
  // A board that's already live on the monitor must always keep its section (and
  // its "off" switch) rendered, even if the inputs that normally reveal it — a
  // resolvable board alias or the monitor being visible — have since gone away.
  // Otherwise the control that turns the board off can unmount while the board
  // stays on the monitor, leaving no way to remove it.
  const isBoardLiveOnMonitor = boardHostOutputId !== "";
  const showBoardSection =
    supportsDiscussionBoard &&
    !readOnly &&
    variant === "default" &&
    (isBoardLiveOnMonitor || (showMonitor && Boolean(boardAliasId)));
  /**
   * The tile the discussion board belongs under.
   *
   * It follows whichever display is hosting the board, falling back to the
   * built-in monitor. Null when that display is not on screen, and the section
   * falls to the end so its off switch stays reachable.
   */
  const boardAnchorOutputId = useMemo(() => {
    if (!showBoardSection) return null;
    // Follow the display actually hosting the board; otherwise sit under the
    // built-in monitor, which is where it goes by default.
    const host = visibleOutputs.find(
      (output) => output.id === boardHostOutputId,
    );
    return (
      host?.id ??
      visibleOutputs.find((output) => output.id === "monitor")?.id ??
      null
    );
  }, [boardHostOutputId, showBoardSection, visibleOutputs]);

  const boardSection = showBoardSection ? (
    <AnimateCollapse
      open={isBoardPanelVisible}
      className="w-full shrink-0"
      unmountOnExit
    >
      <div
        data-testid="discussion-board-controls"
        className="relative w-full shrink-0 overflow-hidden rounded-sm border border-white/12 bg-black/30"
      >
        <button
          type="button"
          data-testid="discussion-board-header"
          onClick={toggleBoardSection}
          className={cn(
            "flex h-8 min-h-[32px] w-full cursor-pointer items-center justify-between gap-2 bg-black/25 px-2 text-xs font-semibold transition-colors",
            isMobile && "h-[44px] min-h-[44px]",
            isBoardSectionOpen && "border-b border-white/10",
            "hover:bg-black/40 active:bg-black/50",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-500/60",
          )}
          aria-expanded={isBoardSectionOpen}
          aria-controls="discussion-board-panel"
        >
          <span className="truncate min-w-0 text-left">Discussion Board</span>
          <ChevronDown
            className={cn(
              "size-3.5 shrink-0 transition-transform duration-200 ease-out motion-reduce:transition-none",
              isBoardSectionOpen ? "rotate-180" : "rotate-0",
            )}
            aria-hidden
          />
        </button>
        <div
          id="discussion-board-panel"
          className={cn(
            "grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none",
            isBoardSectionOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
          )}
        >
          <div
            className="min-h-0 overflow-hidden"
            inert={isBoardSectionOpen ? undefined : true}
          >
            <div className="pb-2 pr-2">
              <BoardMonitorPreview
                aliasId={boardAliasId}
                boardCapableOutputs={boardCapableOutputs}
                isOpen={isBoardPanelVisible && isBoardSectionOpen}
                isMobile={isMobile}
                previewScale={previewScale}
                fillWidth={fillWidth}
              />
            </div>
          </div>
        </div>
      </div>
    </AnimateCollapse>
  ) : null;

  const showBulkControls = !readOnly && visibleOutputs.length >= 2;
  const showFocusedStreamControls =
    !readOnly &&
    showStream &&
    (showStreamOverlayOnlyToggle || showClearStreamOverlaysButton);

  const isTransmitting =
    visibleOutputs.length > 0 &&
    visibleOutputs.every((output) => liveByOutputId[output.id]);

  const handleSetTransmitting = useCallback(() => {
    dispatch(
      setTransmitToAll({
        value: !isTransmitting,
        outputIds: visibleOutputs.map((output) => output.id),
      }),
    );
  }, [dispatch, isTransmitting, visibleOutputs]);

  // Clear All follows the same eligible display scope as this panel's Live All.
  const clearableOutputIds = useMemo(
    () => visibleOutputs.map((output) => output.id),
    [visibleOutputs],
  );

  const handleClearAll = useCallback(() => {
    dispatch(clearAll({ outputIds: clearableOutputIds }));
  }, [dispatch, clearableOutputIds]);

  const handleTogglePrimaryStream = useCallback(() => {
    if (!primaryStreamOutput) return;
    dispatch(toggleOutputTransmitting(primaryStreamOutput.id));
  }, [dispatch, primaryStreamOutput]);

  const handleClearStreamOverlays = useCallback(() => {
    dispatch(
      clearStreamOverlaysOnly(
        primaryStreamOutput
          ? { outputIds: [primaryStreamOutput.id] }
          : undefined,
      ),
    );
  }, [dispatch, primaryStreamOutput]);

  const allQuickLinks = useMemo(
    () => [...defaultQuickLinks, ...quickLinks],
    [defaultQuickLinks, quickLinks],
  );

  // Quick links belong to a display, not a display type, so two projectors can
  // carry different shortcuts. Resolved once per render rather than per tile.
  const quickLinksByOutputId = useMemo(() => {
    const map: Record<string, QuickLinkType[]> = {};
    for (const output of visibleOutputs) {
      map[output.id] = getQuickLinksForOutput(
        allQuickLinks,
        output,
      );
    }
    return map;
  }, [allQuickLinks, visibleOutputs]);

  return (
    <ErrorBoundary>
      <div
        className={cn(
          "transition-all relative flex flex-col min-h-0",
          !readOnly && isMediaExpanded
            ? "h-0 z-0 opacity-0 flex-none"
            : "flex-1 opacity-100",
        )}
        data-is-media-expanded={isMediaExpanded}
      >
        <section
          className={cn(
            "flex flex-col gap-2 w-full mx-auto h-full p-2",
            variant === "overlayStreamFocus" && "gap-3",
          )}
        >
          {showBulkControls && (
            <div
              data-testid="bulk-control-toolbar"
              className="w-full flex justify-center items-center gap-4"
            >
              <Button
                onClick={handleClearAll}
                className="text-sm"
                padding="py-1 px-2"
                svg={MonitorX}
                color={CLEAR_ACTION_ICON_COLOR}
              >
                Clear All
              </Button>
              <hr className="border-r border-gray-400 max-md:h-12 h-6" />
              <Toggle
                label="Live on All"
                icon={MonitorUp}
                value={isTransmitting}
                onChange={handleSetTransmitting}
                color="#22c55e"
              />
            </div>
          )}
          {showFocusedStreamControls && (
            <div
              className={cn(
                "rounded-md border border-white/12 bg-black/30 px-3 py-3",
                variant === "overlayStreamFocus"
                  ? "flex flex-col gap-4"
                  : "flex items-center gap-3",
              )}
            >
              {variant === "overlayStreamFocus" && (
                <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 border-b border-white/10 pb-4">
                  <Button
                    // Scoped like Hide Content and Clear Overlays beside it.
                    // Untargeted, this blanked every stream in the church.
                    onClick={() =>
                      dispatch(
                        clearStream(
                          primaryStreamOutput
                            ? { outputIds: [primaryStreamOutput.id] }
                            : undefined,
                        ),
                      )
                    }
                    className="text-sm shrink-0 justify-self-start"
                    padding="py-1 px-2"
                    svg={MonitorX}
                    color={CLEAR_ACTION_ICON_COLOR}
                  >
                    Clear Stream
                  </Button>
                  <div className="text-sm font-semibold text-white text-center">
                    Stream
                  </div>
                  <Toggle
                    label="Live"
                    icon={MonitorUp}
                    value={isStreamTransmitting}
                    onChange={handleTogglePrimaryStream}
                    color="#22c55e"
                    className="shrink-0 justify-self-end"
                  />
                </div>
              )}
              {(showStreamOverlayOnlyToggle ||
                showClearStreamOverlaysButton) && (
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    {showStreamOverlayOnlyToggle && (
                      <Toggle
                        label="Hide Content"
                        value={streamItemContentBlocked}
                        onChange={(value) =>
                          dispatch(
                            setStreamItemContentBlocked({
                              value,
                              outputIds: primaryStreamOutput
                                ? [primaryStreamOutput.id]
                                : undefined,
                            }),
                          )
                        }
                        color="#f59e0b"
                      />
                    )}
                    {showClearStreamOverlaysButton && (
                      <Button
                        onClick={handleClearStreamOverlays}
                        className="text-sm shrink-0"
                        variant="tertiary"
                        padding="py-1 px-3"
                      >
                        Clear Overlays
                      </Button>
                    )}
                  </div>
                )}
            </div>
          )}
          <div
            className={cn(
              "scrollbar-variable overflow-y-auto flex-1 min-h-0 gap-2",
              columns === 2
                ? "grid grid-cols-2 content-start"
                : "flex flex-col",
            )}
          >
            {/* Each assigned display is one consistent control surface. Mirror source
                previews stay out of this list; the active destination resolves its
                source directly and keeps its own Live and staged state. */}
            {visibleOutputs.map((output) => {
              const mirrorSetting = mirrorSettingByOutputId[output.id];
              const sourceOutputId = mirrorSetting?.sourceIds[0] ?? "";
              const sourceOutput = displayOutputs.find(
                (candidate) => candidate.id === sourceOutputId,
              );
              const followingOutputId =
                followingOutputIdByOutputId[output.id] ?? "";
              const followingSource = displayOutputs.find(
                (candidate) => candidate.id === followingOutputId,
              );
              const followingSourceName =
                followingSource?.name ||
                followingOutputNameByOutputId[output.id] ||
                followingOutputId;
              const isFollowing = Boolean(followingOutputId);
              const isHeldMirror =
                isFollowing &&
                (!followingSource?.enabled || followingOutputId !== sourceOutputId);
              const mirrorTooltip = isFollowing
                ? `Mirroring ${followingSourceName}${isHeldMirror ? " (source unavailable or no longer configured)" : ""}`
                : `Mirror ${sourceOutput?.name ?? "display"}`;
              const boardIsActive = Boolean(boardAliasIdByOutputId[output.id]);
              const mirrorControlsVisible =
                isMirrorControlsOpenByOutputId[output.id] ?? false;
              const contextualQuickLinksForOutput: ContextualQuickLinkItem[] = [];

              if (!readOnly && (sourceOutputId || isFollowing)) {
                contextualQuickLinksForOutput.push({
                  id: `mirroring-${output.id}`,
                  label: "Mirroring",
                  ariaLabel: "Mirroring",
                  tooltip: mirrorTooltip,
                  statusDescription: isFollowing
                    ? isHeldMirror
                      ? `Mirroring ${followingSourceName}; the source is unavailable or no longer configured.`
                      : `Currently mirroring ${followingSourceName}.`
                    : `Not currently mirroring. Configured source: ${sourceOutput?.name ?? "Unavailable display"}.`,
                  icon: OverlappingDisplaysIcon,
                  isExpanded: mirrorControlsVisible,
                  isActive: isFollowing && !isHeldMirror,
                  isWarning: isHeldMirror,
                  onClick: () => toggleMirrorControls(output.id),
                });
              }

              if (
                !readOnly &&
                showBoardSection &&
                output.id === boardAnchorOutputId
              ) {
                contextualQuickLinksForOutput.push({
                  id: `discussion-board-${output.id}`,
                  label: "Board",
                  ariaLabel: "Discussion Board",
                  tooltip: "Discussion Board",
                  statusDescription: boardIsActive
                    ? `Discussion Board is displayed on ${output.name}.`
                    : "Discussion Board is not currently displayed.",
                  icon: MessagesSquare,
                  isExpanded: isBoardPanelVisible,
                  isActive: boardIsActive,
                  onClick: toggleBoardPanel,
                });
              }

              const headerStatus = (
                <>
                  {isFollowing && (
                    <span
                      role="img"
                      aria-label={mirrorTooltip}
                      title={mirrorTooltip}
                      className={cn(
                        "inline-flex shrink-0 items-center",
                        isHeldMirror ? "text-amber-300" : "text-green-400",
                      )}
                    >
                      <OverlappingDisplaysIcon className="size-3.5" />
                    </span>
                  )}
                  {boardIsActive && (
                    <span
                      role="img"
                      aria-label={`Discussion Board displayed on ${output.name}`}
                      title="Discussion Board"
                      className="inline-flex shrink-0 items-center text-green-400"
                    >
                      <MessagesSquare
                        className="size-3.5"
                        strokeWidth={1.8}
                        aria-hidden="true"
                      />
                    </span>
                  )}
                </>
              );
              const sourcePreview =
                sourceOutput ? (
                  <MirrorDisplayPreview
                    output={sourceOutput}
                    name={`Mirror source: ${sourceOutput.name}`}
                    renderMode="effective"
                    isMobile={isMobile}
                    previewScale={previewScale}
                    isVisible={isPreviewActive && mirrorControlsVisible}
                  />
                ) : undefined;
              const stagedPreview = (
                <MirrorDisplayPreview
                  output={output}
                  name={`Staged for ${output.name}`}
                  renderMode="independent"
                  isMobile={isMobile}
                  previewScale={previewScale}
                  isVisible={isPreviewActive && mirrorControlsVisible}
                />
              );
              const displayFooter = !readOnly ? (
                <MirrorDisplayTile
                  outputId={output.id}
                  controllerId={controllerProfile.id}
                  sourceOutputId={sourceOutputId}
                  sourcePreview={sourcePreview}
                  stagedPreview={stagedPreview}
                  previewsActive={isPreviewActive && mirrorControlsVisible}
                  controlsVisible={mirrorControlsVisible}
                  isMobile={isMobile}
                />
              ) : undefined;
              const board = output.id === boardAnchorOutputId ? boardSection : null;
              const quickLinksForOutput = quickLinksByOutputId[output.id] ?? [];
              const overlayStreamQuickLinks = quickLinksForOutput.filter(
                (link) => link.action !== "clear",
              );

              if (output.type === "projector") {
                return (
                  <Fragment key={output.id}>
                    <ProjectorPresentationPreview
                      outputId={output.id}
                      name={output.name}
                      toggleIsTransmitting={toggleByOutputId[output.id]}
                      quickLinks={quickLinksForOutput}
                      contextualQuickLinks={contextualQuickLinksForOutput}
                      isMobile={isMobile}
                      previewScale={previewScale}
                      fillWidth={fillWidth}
                      readOnly={readOnly}
                      isVisible={isPreviewActive}
                      footerVisible={mirrorControlsVisible}
                      footer={displayFooter}
                      headerStatus={headerStatus}
                    />
                    {board}
                  </Fragment>
                );
              }

              if (output.type === "monitor") {
                return (
                  <Fragment key={output.id}>
                    <MonitorPresentationPreview
                      outputId={output.id}
                      name={output.name}
                      toggleIsTransmitting={toggleByOutputId[output.id]}
                      quickLinks={quickLinksForOutput}
                      contextualQuickLinks={contextualQuickLinksForOutput}
                      isMobile={isMobile}
                      previewScale={previewScale}
                      fillWidth={fillWidth}
                      readOnly={readOnly}
                      isVisible={isPreviewActive}
                      footerVisible={mirrorControlsVisible}
                      footer={displayFooter}
                      headerStatus={headerStatus}
                    />
                    {board}
                  </Fragment>
                );
              }

              return (
                <Fragment key={output.id}>
                  <StreamPresentationPreview
                    outputId={output.id}
                    name={output.name}
                    toggleIsTransmitting={toggleByOutputId[output.id]}
                    quickLinks={quickLinksForOutput}
                    contextualQuickLinks={contextualQuickLinksForOutput}
                    variant={variant}
                    showFocusedStreamControls={showFocusedStreamControls}
                    isMobile={isMobile}
                    previewScale={previewScale}
                    fillWidth={fillWidth}
                    readOnly={readOnly}
                    isVisible={isPreviewActive}
                    footerVisible={mirrorControlsVisible}
                    footer={displayFooter}
                    headerStatus={headerStatus}
                  />
                  {!readOnly &&
                    variant === "overlayStreamFocus" &&
                    overlayStreamQuickLinks.length > 0 && (
                      <ul
                        data-testid={`overlay-stream-quick-links-${output.id}`}
                        className="grid w-full shrink-0 grid-cols-2 gap-2 border-t border-white/12 py-1 pt-2 sm:grid-cols-3 lg:grid-cols-4"
                      >
                        {overlayStreamQuickLinks.map((link) => (
                          <QuickLink
                            key={link.id}
                            {...link}
                            outputId={output.id}
                            timers={timers}
                            displayType="stream"
                            isMobile={isMobile}
                            compact
                          />
                        ))}
                      </ul>
                    )}
                </Fragment>
              );
            })}
            {showBoardSection && !boardAnchorOutputId && boardSection}
          </div>
        </section>
      </div>
    </ErrorBoundary>
  );
};

export default TransmitHandler;
