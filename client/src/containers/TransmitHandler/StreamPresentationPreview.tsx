import { ComponentProps, memo, type ReactNode } from "react";
import {
  selectOutputSlot,
  selectDisplayRenderIdentity,
  selectDisplayRenderSlot,
  type DisplayRenderMode,
} from "../../store/presentationSlice";
import PresentationPreview from "../../components/Presentation/PresentationPreview";
import { useSelector } from "../../hooks";
import { GlobalInfoContext } from "../../context/globalInfo";
import { useContext } from "react";

type PresentationQuickLinks = ComponentProps<
  typeof PresentationPreview
>["quickLinks"];
type ContextualQuickLinks = ComponentProps<
  typeof PresentationPreview
>["contextualQuickLinks"];

type StreamPresentationPreviewProps = {
  quickLinks: PresentationQuickLinks;
  contextualQuickLinks?: ContextualQuickLinks;
  isMobile?: boolean;
  previewScale?: number;
  fillWidth?: boolean;
  centerPreview?: boolean;
  readOnly?: boolean;
  isVisible?: boolean;
  suspendPreviewMedia?: boolean;
  toggleIsTransmitting: () => void;
  /** Output this tile shows; defaults to the built-in surface. */
  outputId?: string;
  /** Operator-facing output name; defaults to the surface label. */
  name?: string;
  variant: "default" | "overlayStreamFocus";
  showFocusedStreamControls: boolean;
  /** Mirror / follower chrome for this display, shown inside the card. */
  footer?: ReactNode;
  footerVisible?: boolean;
  headerStatus?: ReactNode;
  previewHeaderClassName?: string;
  /** Render this display's staged slot instead of its mirrored source. */
  renderMode?: DisplayRenderMode;
};

const StreamPresentationPreview = memo(
  ({
    quickLinks,
    contextualQuickLinks,
    isMobile,
    previewScale,
    fillWidth,
    centerPreview,
    readOnly = false,
    isVisible = true,
    suspendPreviewMedia = false,
    toggleIsTransmitting,
    variant,
    showFocusedStreamControls,
    outputId = "stream",
    name = "Stream",
    footer,
    footerVisible,
    headerStatus,
    previewHeaderClassName,
    renderMode = "effective",
  }: StreamPresentationPreviewProps) => {
    const globalInfo = useContext(GlobalInfoContext);
    const renderIdentity = useSelector((state) =>
      selectDisplayRenderIdentity(state, outputId, renderMode, "stream"),
    );
    const contentStateOutputId = renderIdentity.renderingOutputId;
    const hiddenStatus = globalInfo?.contentHiddenByOutput?.[contentStateOutputId];
    const info = useSelector(
      (state) => selectDisplayRenderSlot(state, renderIdentity, "stream").info,
    );
    const prevInfo = useSelector(
      (state) => selectDisplayRenderSlot(state, renderIdentity, "stream").prevInfo,
    );
    const isTransmitting = useSelector(
      (state) => selectOutputSlot(state, outputId, "stream").isTransmitting,
    );
    const streamItemContentBlocked = useSelector(
      (state) =>
        selectDisplayRenderSlot(state, renderIdentity, "stream").itemContentBlocked,
    );
    const isContentHidden = streamItemContentBlocked;
    const timers = useSelector((state) => state.timers.timers);
    const timerInfo = useSelector((state) =>
      state.timers.timers.find((timer) => timer.id === info.timerId),
    );
    const prevTimerInfo = useSelector((state) =>
      state.timers.timers.find((timer) => timer.id === prevInfo.timerId),
    );

    return (
      <PresentationPreview
        timers={timers}
        name={name}
        previewHeaderClassName={previewHeaderClassName}
        outputId={outputId}
        renderIdentity={renderIdentity}
        prevInfo={prevInfo}
        timerInfo={timerInfo}
        prevTimerInfo={prevTimerInfo}
        info={info}
        isTransmitting={isTransmitting}
        toggleIsTransmitting={toggleIsTransmitting}
        quickLinks={quickLinks}
        contextualQuickLinks={contextualQuickLinks}
        hideQuickLinks={readOnly}
        hideContentQuickLinks={variant === "overlayStreamFocus"}
        hideHeader={variant === "overlayStreamFocus"}
        minimalHeader={
          readOnly ||
          (variant === "overlayStreamFocus" && showFocusedStreamControls)
        }
        isMobile={isMobile}
        // Redux reflects the operator's current toggle immediately. The
        // Firebase snapshot is confirmation metadata and may briefly lag it.
        streamItemContentBlocked={isContentHidden}
        showContentHiddenIndicator={isContentHidden}
        contentHiddenUnconfirmed={
          isContentHidden &&
          (!hiddenStatus?.hidden ||
            !hiddenStatus.confirmed ||
            !globalInfo?.realtimeConnected)
        }
        contentHiddenUnconfirmedLabel={
          globalInfo?.realtimeConnected ? "Syncing" : "Offline"
        }
        previewScale={previewScale}
        fillWidth={fillWidth}
        centerPreview={centerPreview ?? variant === "overlayStreamFocus"}
        footer={footer}
        footerVisible={footerVisible}
        headerStatus={headerStatus}
        isVisible={isVisible}
        suspendPreviewMedia={suspendPreviewMedia}
      />
    );
  },
);

export default StreamPresentationPreview;
