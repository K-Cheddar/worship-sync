import { ComponentProps, memo, type ReactNode } from "react";
import {
  selectOutputSlot,
  selectDisplayRenderIdentity,
  selectDisplayRenderSlot,
  type DisplayRenderMode,
} from "../../store/presentationSlice";
import PresentationPreview from "../../components/Presentation/PresentationPreview";
import ScaledBoardPreview from "../../boards/ScaledBoardPreview";
import { useSelector } from "../../hooks";

type PresentationQuickLinks = ComponentProps<
  typeof PresentationPreview
>["quickLinks"];
type ContextualQuickLinks = ComponentProps<
  typeof PresentationPreview
>["contextualQuickLinks"];

type MonitorPresentationPreviewProps = {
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
  /** Mirror / follower chrome for this display, shown inside the card. */
  footer?: ReactNode;
  footerVisible?: boolean;
  headerStatus?: ReactNode;
  previewHeaderClassName?: string;
  /** Which content owner this preview represents. */
  renderMode?: DisplayRenderMode;
};

const MonitorPresentationPreview = memo(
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
    outputId = "monitor",
    name = "Monitor",
    footer,
    footerVisible,
    headerStatus,
    previewHeaderClassName,
    renderMode = "effective",
  }: MonitorPresentationPreviewProps) => {
    const renderIdentity = useSelector((state) =>
      selectDisplayRenderIdentity(state, outputId, renderMode, "monitor"),
    );
    const { info, prevInfo, boardAliasId: monitorBoardAliasId } = useSelector(
      (state) => selectDisplayRenderSlot(state, renderIdentity, "monitor"),
    );
    const isTransmitting = useSelector(
      (state) => selectOutputSlot(state, outputId, "monitor").isTransmitting,
    );
    const timers = useSelector((state) => state.timers.timers);
    const timerInfo = useSelector((state) =>
      state.timers.timers.find((timer) => timer.id === info.timerId),
    );
    const prevTimerInfo = useSelector((state) =>
      state.timers.timers.find((timer) => timer.id === prevInfo.timerId),
    );
    // When the monitor is swapped to a discussion board, the preview should show
    // the board too so it matches what's actually on the monitor.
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
        minimalHeader={readOnly}
        isMobile={isMobile}
        showClockTimer
        previewScale={previewScale}
        fillWidth={fillWidth}
        centerPreview={centerPreview}
        footer={footer}
        footerVisible={footerVisible}
        headerStatus={headerStatus}
        isVisible={isVisible}
        suspendPreviewMedia={suspendPreviewMedia}
        previewOverride={
          monitorBoardAliasId ? (
            <ScaledBoardPreview
              aliasId={monitorBoardAliasId}
              outputId={outputId}
              renderIdentity={renderIdentity}
            />
          ) : undefined
        }
      />
    );
  },
);

export default MonitorPresentationPreview;
