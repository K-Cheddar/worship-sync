import { render, screen } from "@testing-library/react";
import {
  createOutputSlot,
  fromLegacyPresentationShape,
} from "../../store/presentationSlice";
import ProjectorPresentationPreview from "./ProjectorPresentationPreview";
import MonitorPresentationPreview from "./MonitorPresentationPreview";
import StreamPresentationPreview from "./StreamPresentationPreview";
import { GlobalInfoContext } from "../../context/globalInfo";

const mockState = {
  presentation: fromLegacyPresentationShape({
    projectorInfo: {
      type: "",
      name: "Proj Song",
      displayType: "projector",
      slide: null,
    },
    prevProjectorInfo: { type: "", name: "", slide: null },
    isProjectorTransmitting: true,
    monitorInfo: {
      type: "",
      name: "Mon Song",
      displayType: "monitor",
      slide: null,
    },
    prevMonitorInfo: { type: "", name: "", slide: null },
    isMonitorTransmitting: false,
    monitorBoardAliasId: "",
    streamInfo: {
      type: "",
      name: "Stream Song",
      displayType: "stream",
      slide: null,
      participantOverlayInfo: { id: "p1", name: "Alex", time: 1 },
    },
    prevStreamInfo: { type: "", name: "", slide: null },
    isStreamTransmitting: true,
    streamItemContentBlocked: true,
  }),
  timers: { timers: [] },
};

let lastPreviewProps: Record<string, unknown> | null = null;

jest.mock("../../hooks", () => ({
  useSelector: (selector: (state: typeof mockState) => unknown) =>
    selector(mockState),
  useDispatch: () => jest.fn(),
}));

jest.mock("../../components/Presentation/PresentationPreview", () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => {
    lastPreviewProps = props;
    return (
      <div
        data-testid={`presentation-preview-${String(props.name).toLowerCase()}`}
        data-transmitting={props.isTransmitting ? "true" : "false"}
        data-hide-quick-links={props.hideQuickLinks ? "true" : "false"}
        data-item-blocked={props.streamItemContentBlocked ? "true" : "false"}
        data-show-clock-timer={props.showClockTimer ? "true" : "false"}
      />
    );
  },
}));

jest.mock("../../boards/ScaledBoardPreview", () => ({
  __esModule: true,
  default: () => <div data-testid="scaled-board-preview-mock" />,
}));

describe("TransmitHandler surface previews", () => {
  const toggle = jest.fn();

  beforeEach(() => {
    lastPreviewProps = null;
    toggle.mockReset();
    mockState.presentation.outputs.monitor.boardAliasId = "";
    mockState.presentation.outputs.stream.itemContentBlocked = true;
    mockState.presentation.outputs.stream.followingOutputId = "";
    delete mockState.presentation.outputs.out_stream;
  });

  it("wires projector Redux state into PresentationPreview", () => {
    render(
      <ProjectorPresentationPreview
        quickLinks={[]}
        toggleIsTransmitting={toggle}
      />,
    );

    expect(
      screen.getByTestId("presentation-preview-projector"),
    ).toHaveAttribute("data-transmitting", "true");
    expect(lastPreviewProps?.info).toEqual(
      mockState.presentation.outputs.projector.info,
    );
    expect(lastPreviewProps?.name).toBe("Projector");
    expect(
      screen.queryByRole("button", { name: /video input/i }),
    ).not.toBeInTheDocument();
  });

  it("forwards external preview suspension requests", () => {
    render(
      <ProjectorPresentationPreview
        quickLinks={[]}
        toggleIsTransmitting={toggle}
        suspendPreviewMedia
      />,
    );

    expect(lastPreviewProps?.suspendPreviewMedia).toBe(true);
  });

  it("wires monitor Redux state and shows monitor clock/timer band flag", () => {
    render(
      <MonitorPresentationPreview
        quickLinks={[]}
        toggleIsTransmitting={toggle}
        readOnly
      />,
    );

    const preview = screen.getByTestId("presentation-preview-monitor");
    expect(preview).toHaveAttribute("data-transmitting", "false");
    expect(preview).toHaveAttribute("data-show-clock-timer", "true");
    expect(preview).toHaveAttribute("data-hide-quick-links", "true");
    expect(lastPreviewProps?.info).toEqual(
      mockState.presentation.outputs.monitor.info,
    );
  });

  it("forwards the shared centered layout to Monitor and Stream secondary previews", () => {
    const { rerender } = render(
      <MonitorPresentationPreview
        quickLinks={[]}
        toggleIsTransmitting={toggle}
        readOnly
        centerPreview
        fillWidth
        previewScale={1.5}
      />,
    );

    expect(lastPreviewProps).toMatchObject({
      centerPreview: true,
      fillWidth: true,
      previewScale: 1.5,
      minimalHeader: true,
    });

    rerender(
      <StreamPresentationPreview
        quickLinks={[]}
        toggleIsTransmitting={toggle}
        variant="default"
        showFocusedStreamControls={false}
        readOnly
        centerPreview
        fillWidth
        previewScale={1.5}
      />,
    );

    expect(lastPreviewProps).toMatchObject({
      centerPreview: true,
      fillWidth: true,
      previewScale: 1.5,
      minimalHeader: true,
    });
  });

  it("keeps the Quick Links rail available in overlay focus", () => {
    render(
      <StreamPresentationPreview
        quickLinks={[{ id: "q1", label: "Link", action: "slide" } as never]}
        toggleIsTransmitting={toggle}
        variant="overlayStreamFocus"
        showFocusedStreamControls
      />,
    );

    const preview = screen.getByTestId("presentation-preview-stream");
    expect(preview).toHaveAttribute("data-transmitting", "true");
    expect(preview).toHaveAttribute("data-item-blocked", "true");
    expect(preview).toHaveAttribute("data-hide-quick-links", "false");
    expect(lastPreviewProps?.quickLinks).toHaveLength(1);
    expect(lastPreviewProps?.info).toEqual(
      mockState.presentation.outputs.stream.info,
    );
    expect(lastPreviewProps?.centerPreview).toBe(true);
  });

  it("uses the current toggle while Firebase confirmation is stale", () => {
    mockState.presentation.outputs.stream.itemContentBlocked = false;

    render(
      <GlobalInfoContext.Provider
        value={
          {
            contentHiddenByOutput: {
              stream: { hidden: true, confirmed: true },
            },
            realtimeConnected: true,
          } as never
        }
      >
        <StreamPresentationPreview
          quickLinks={[]}
          toggleIsTransmitting={toggle}
          variant="overlayStreamFocus"
          showFocusedStreamControls
        />
      </GlobalInfoContext.Provider>,
    );

    expect(lastPreviewProps?.streamItemContentBlocked).toBe(false);
    expect(lastPreviewProps?.showContentHiddenIndicator).toBe(false);
  });

  it("keeps content hidden while Firebase still reports it as visible", () => {
    render(
      <GlobalInfoContext.Provider
        value={
          {
            contentHiddenByOutput: {
              stream: { hidden: false, confirmed: true },
            },
            realtimeConnected: true,
          } as never
        }
      >
        <StreamPresentationPreview
          quickLinks={[]}
          toggleIsTransmitting={toggle}
          variant="overlayStreamFocus"
          showFocusedStreamControls
        />
      </GlobalInfoContext.Provider>,
    );

    expect(lastPreviewProps?.streamItemContentBlocked).toBe(true);
    expect(lastPreviewProps?.showContentHiddenIndicator).toBe(true);
    expect(lastPreviewProps?.contentHiddenUnconfirmed).toBe(true);
  });

  it("previews the source's stream content blocking while its staged preview keeps destination state", () => {
    const source = createOutputSlot("out_stream", "stream");
    source.itemContentBlocked = false;
    mockState.presentation.outputs.out_stream = source;
    mockState.presentation.outputs.stream.followingOutputId = "out_stream";

    const { rerender } = render(
      <StreamPresentationPreview
        quickLinks={[]}
        toggleIsTransmitting={toggle}
        variant="default"
        showFocusedStreamControls={false}
      />,
    );

    expect(lastPreviewProps?.streamItemContentBlocked).toBe(false);

    rerender(
      <StreamPresentationPreview
        quickLinks={[]}
        toggleIsTransmitting={toggle}
        variant="default"
        showFocusedStreamControls={false}
        renderMode="independent"
      />,
    );

    expect(lastPreviewProps?.streamItemContentBlocked).toBe(true);
  });

  it("uses the same explicit rendering identity for live and independently staged previews", () => {
    const source = createOutputSlot("out_projector", "projector");
    source.info.name = "Projector source";
    mockState.presentation.outputs.out_projector = source;
    mockState.presentation.outputs.monitor.followingOutputId = source.id;

    const { rerender } = render(
      <MonitorPresentationPreview
        quickLinks={[]}
        toggleIsTransmitting={toggle}
      />,
    );

    expect(lastPreviewProps?.info).toEqual(source.info);
    expect(lastPreviewProps?.renderIdentity).toMatchObject({
      destinationOutputId: "monitor",
      renderingOutputId: "out_projector",
      mode: "effective",
    });

    rerender(
      <MonitorPresentationPreview
        quickLinks={[]}
        toggleIsTransmitting={toggle}
        renderMode="independent"
      />,
    );

    expect(lastPreviewProps?.info).toEqual(mockState.presentation.outputs.monitor.info);
    expect(lastPreviewProps?.renderIdentity).toMatchObject({
      destinationOutputId: "monitor",
      renderingOutputId: "monitor",
      mode: "independent",
    });
    delete mockState.presentation.outputs.out_projector;
    mockState.presentation.outputs.monitor.followingOutputId = "";
  });
});
