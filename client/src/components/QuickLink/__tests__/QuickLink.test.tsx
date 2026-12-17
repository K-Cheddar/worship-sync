import { fireEvent, render, screen } from "@testing-library/react";
import QuickLink from "../QuickLink";
import type { Presentation } from "../../../types";

const mockDispatch = jest.fn();
const mockClearOutput = jest.fn((outputId: string) => ({
  type: "presentation/clearOutput",
  payload: outputId,
}));
const mockUpdateProjector = jest.fn((payload: any) => ({
  type: "presentation/updateProjector",
  payload,
}));
const mockUpdateMonitor = jest.fn((payload: any) => ({
  type: "presentation/updateMonitor",
  payload,
}));
const mockUpdateStream = jest.fn((payload: any) => ({
  type: "presentation/updateStream",
  payload,
}));
const mockUpdateBibleDisplayInfo = jest.fn((payload: any) => ({
  type: "presentation/updateBibleDisplayInfo",
  payload,
}));
const mockUpdateParticipantOverlayInfo = jest.fn((payload: any) => ({
  type: "presentation/updateParticipantOverlayInfo",
  payload,
}));
const mockUpdateStbOverlayInfo = jest.fn((payload: any) => ({
  type: "presentation/updateStbOverlayInfo",
  payload,
}));
const mockUpdateImageOverlayInfo = jest.fn((payload: any) => ({
  type: "presentation/updateImageOverlayInfo",
  payload,
}));
const mockUpdateQrCodeOverlayInfo = jest.fn((payload: any) => ({
  type: "presentation/updateQrCodeOverlayInfo",
  payload,
}));
const mockSetMonitorTimerId = jest.fn((payload: string | null) => ({
  type: "preferences/setMonitorTimerId",
  payload,
}));

const mockOverlaysState = {
  undoable: { present: { overlays: { list: [] as { id: string }[] } } },
};

jest.mock("../../../hooks", () => ({
  useDispatch: () => mockDispatch,
  useSelector: (selector: (state: typeof mockOverlaysState) => unknown) =>
    selector(mockOverlaysState),
}));

jest.mock("../../../store/presentationSlice", () => ({
  clearOutput: (outputId: string) => mockClearOutput(outputId),
  selectDisplayRenderIdentity: jest.fn(() => undefined),
  updateProjector: (payload: any) => mockUpdateProjector(payload),
  updateMonitor: (payload: any) => mockUpdateMonitor(payload),
  updateStream: (payload: any) => mockUpdateStream(payload),
  updateBibleDisplayInfo: (payload: any) => mockUpdateBibleDisplayInfo(payload),
  updateParticipantOverlayInfo: (payload: any) =>
    mockUpdateParticipantOverlayInfo(payload),
  updateStbOverlayInfo: (payload: any) => mockUpdateStbOverlayInfo(payload),
  updateImageOverlayInfo: (payload: any) => mockUpdateImageOverlayInfo(payload),
  updateQrCodeOverlayInfo: (payload: any) =>
    mockUpdateQrCodeOverlayInfo(payload),
}));

jest.mock("../../../store/preferencesSlice", () => ({
  setMonitorTimerId: (payload: string | null) => mockSetMonitorTimerId(payload),
}));

jest.mock("../../DisplayWindow/DisplayWindow", () => ({
  __esModule: true,
  default: () => <div data-testid="quick-link-preview" />,
}));

const quickLinkBase = { id: "ql-test", canDelete: false };

describe("QuickLink", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("keeps the standard Quick Link label sizing outside compact previews", () => {
    const presentationInfo: Presentation = {
      type: "slide",
      name: "Standard Link",
      timerId: undefined,
      slide: null,
      displayType: "projector",
    };
    render(
      <QuickLink
        {...quickLinkBase}
        label="Standard Link"
        displayType="projector"
        presentationInfo={presentationInfo}
        timers={[]}
      />,
    );

    const label = screen.getByText("Standard Link");
    expect(label).toHaveClass("max-h-10", "overflow-clip", "text-ellipsis");
    expect(label).not.toHaveClass("line-clamp-2");
    expect(label).toHaveStyle({
      fontSize: "clamp(0.5rem, 0.6vw, 0.7rem)",
    });
  });

  it("sets monitor timerId when clicking a timer quick link", () => {
    const presentationInfo: Presentation = {
      type: "slide",
      name: "Main Timer",
      timerId: "timer-1",
      slide: null,
      displayType: "monitor",
    };

    render(
      <QuickLink
        {...quickLinkBase}
        label="Timer Link"
        displayType="monitor"
        presentationInfo={presentationInfo}
        timers={[]}
      />,
    );

    fireEvent.click(screen.getByRole("button"));

    expect(mockUpdateMonitor).toHaveBeenCalledWith(presentationInfo);
    expect(mockSetMonitorTimerId).toHaveBeenCalledWith("timer-1");
    expect(mockDispatch).toHaveBeenCalledWith({
      type: "preferences/setMonitorTimerId",
      payload: "timer-1",
    });
  });

  it("clears the monitor timer when clicking a service-time quick link", () => {
    const presentationInfo: Presentation = {
      type: "service-time",
      name: "Upcoming Service",
      timerId: undefined,
      slide: null,
      displayType: "monitor",
    };

    render(
      <QuickLink
        {...quickLinkBase}
        label="Service Time Link"
        displayType="monitor"
        presentationInfo={presentationInfo}
        timers={[]}
      />,
    );

    fireEvent.click(screen.getByRole("button"));

    expect(mockUpdateMonitor).toHaveBeenCalledWith(presentationInfo);
    expect(mockSetMonitorTimerId).toHaveBeenCalledWith(null);
  });

  it("returns null when there is no presentationInfo and no action", () => {
    const { container } = render(
      <QuickLink
        {...quickLinkBase}
        label="Empty"
        displayType="stream"
        timers={[]}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("clears only the display the tile belongs to", () => {
    render(
      <QuickLink
        {...quickLinkBase}
        label="Clear lobby"
        displayType="projector"
        outputId="out_lobby"
        action="clear"
        timers={[]}
      />,
    );
    fireEvent.click(screen.getByRole("button"));
    // The per-surface clears iterate every slot of a type, so a Lobby tile must
    // not blank Main.
    expect(mockClearOutput).toHaveBeenCalledWith("out_lobby");
  });

  it("updates projector presentation payload", () => {
    const presentationInfo = {
      type: "song",
      name: "Projected Song",
      slide: { id: "s1", boxes: [] },
      displayType: "projector",
    } as any;
    render(
      <QuickLink
        {...quickLinkBase}
        label="Projector Link"
        displayType="projector"
        presentationInfo={presentationInfo}
        timers={[]}
      />,
    );
    fireEvent.click(screen.getByRole("button"));
    expect(mockUpdateProjector).toHaveBeenCalledWith(presentationInfo);
  });

  it("updates stream and applies bible payload precedence", () => {
    const presentationInfo = {
      type: "stream",
      name: "Stream Bible",
      slide: { id: "s1", boxes: [] },
      displayType: "stream",
      bibleDisplayInfo: { title: "John 3", text: "For God so loved" },
      imageOverlayInfo: { id: "img-1", imageUrl: "https://img.jpg" },
    } as any;
    render(
      <QuickLink
        {...quickLinkBase}
        label="Stream Link"
        displayType="stream"
        presentationInfo={presentationInfo}
        timers={[]}
      />,
    );
    fireEvent.click(screen.getByRole("button"));
    expect(mockUpdateStream).toHaveBeenCalledWith(presentationInfo);
    expect(mockUpdateBibleDisplayInfo).toHaveBeenCalledWith(
      presentationInfo.bibleDisplayInfo,
    );
    expect(mockUpdateImageOverlayInfo).not.toHaveBeenCalled();
  });

  it("does not clear the stream item when an overlay quick link has no slide", () => {
    const presentationInfo = {
      type: "participant",
      name: "No slide",
      slide: null,
      displayType: "stream",
      participantOverlayInfo: { id: "p1", name: "Alex" },
    } as any;
    render(
      <QuickLink
        {...quickLinkBase}
        label="Stream no slide"
        displayType="stream"
        presentationInfo={presentationInfo}
        timers={[]}
      />,
    );
    fireEvent.click(screen.getByRole("button"));
    expect(mockUpdateStream).not.toHaveBeenCalled();
    expect(mockUpdateParticipantOverlayInfo).toHaveBeenCalledWith(
      presentationInfo.participantOverlayInfo,
    );
  });
});
