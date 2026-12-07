import { ComponentProps, memo, type ReactNode } from "react";
import {
  selectOutputSlot,
  selectResolvedOutputSlot,
} from "../../store/presentationSlice";
import PresentationPreview from "../../components/Presentation/PresentationPreview";
import { useSelector } from "../../hooks";
import { GlobalInfoContext } from "../../context/globalInfo";
import { useContext } from "react";

type PresentationQuickLinks = ComponentProps<
  typeof PresentationPreview
>["quickLinks"];

type StreamPresentationPreviewProps = {
  quickLinks: PresentationQuickLinks;
  isMobile?: boolean;
  previewScale?: number;
  fillWidth?: boolean;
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
  /** Render this display's staged slot instead of its mirrored source. */
  resolveOwnOutput?: boolean;
};

const StreamPresentationPreview = memo(
  ({
    quickLinks,
    isMobile,
    previewScale,
    fillWidth,
    readOnly = false,
    isVisible = true,
    suspendPreviewMedia = false,
    toggleIsTransmitting,
    variant,
    showFocusedStreamControls,
    outputId = "stream",
    name = "Stream",
    footer,
    resolveOwnOutput = false,
  }: StreamPresentationPreviewProps) => {
    const globalInfo = useContext(GlobalInfoContext);
    const contentStateOutputId = useSelector(
      (state) =>
        (resolveOwnOutput
          ? selectOutputSlot(state, outputId, "stream")
          : selectResolvedOutputSlot(state, outputId, "stream")
        ).id,
    );
    const hiddenStatus = globalInfo?.contentHiddenByOutput?.[contentStateOutputId];
    const info = useSelector(
      (state) => (resolveOwnOutput ? selectOutputSlot(state, outputId, "stream") : selectResolvedOutputSlot(state, outputId, "stream")).info,
    );
    const prevInfo = useSelector(
      (state) => (resolveOwnOutput ? selectOutputSlot(state, outputId, "stream") : selectResolvedOutputSlot(state, outputId, "stream")).prevInfo,
    );
    const isTransmitting = useSelector(
      (state) => selectOutputSlot(state, outputId, "stream").isTransmitting,
    );
    const streamItemContentBlocked = useSelector(
      (state) =>
        (resolveOwnOutput
          ? selectOutputSlot(state, outputId, "stream")
          : selectResolvedOutputSlot(state, outputId, "stream")
        ).itemContentBlocked,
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
        outputId={outputId}
        prevInfo={prevInfo}
        timerInfo={timerInfo}
        prevTimerInfo={prevTimerInfo}
        info={info}
        isTransmitting={isTransmitting}
        toggleIsTransmitting={toggleIsTransmitting}
        quickLinks={variant === "overlayStreamFocus" ? [] : quickLinks}
        hideQuickLinks={readOnly || variant === "overlayStreamFocus"}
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
        centerPreview={variant === "overlayStreamFocus"}
        footer={footer}
        isVisible={isVisible}
        suspendPreviewMedia={suspendPreviewMedia}
      />
    );
  },
);

export default StreamPresentationPreview;
