import ProjectorPresentationPreview from "./ProjectorPresentationPreview";
import MonitorPresentationPreview from "./MonitorPresentationPreview";
import StreamPresentationPreview from "./StreamPresentationPreview";
import type { DisplayRenderMode } from "../../store/presentationSlice";
import type { DisplayOutput } from "../../utils/displayOutputs";

type MirrorDisplayPreviewProps = {
  output: DisplayOutput;
  name: string;
  renderMode: DisplayRenderMode;
  isMobile?: boolean;
  previewScale: number;
  isVisible: boolean;
};

/** Read-only source/staged preview with one bounded, shared layout for every profile. */
const MirrorDisplayPreview = ({
  output,
  name,
  renderMode,
  isMobile,
  previewScale,
  isVisible,
}: MirrorDisplayPreviewProps) => {
  const maxWidth = `${(isMobile ? 32 : 14) * previewScale}vw`;
  const commonProps = {
    outputId: output.id,
    name,
    readOnly: true,
    renderMode,
    quickLinks: [],
    toggleIsTransmitting: () => undefined,
    isMobile,
    previewScale,
    fillWidth: true,
    centerPreview: true,
    isVisible,
    previewHeaderClassName: "h-7 min-h-7",
  };

  return (
    <div
      className="mx-auto w-full min-w-0"
      style={{ maxWidth }}
      data-testid="mirror-preview-frame"
    >
      {output.type === "projector" ? (
        <ProjectorPresentationPreview {...commonProps} />
      ) : output.type === "monitor" ? (
        <MonitorPresentationPreview {...commonProps} />
      ) : (
        <StreamPresentationPreview
          {...commonProps}
          variant="default"
          showFocusedStreamControls={false}
        />
      )}
    </div>
  );
};

export default MirrorDisplayPreview;
