import { render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import FullscreenPresentation from "./FullscreenPresentation";

let displayWindowProps: any = null;

jest.mock("../components/DisplayWindow/DisplayWindow", () => ({
  __esModule: true,
  default: (props: any) => {
    displayWindowProps = props;
    return <div data-testid="display-window-mock" />;
  },
}));

describe("FullscreenPresentation", () => {
  beforeEach(() => {
    displayWindowProps = null;
    (window as any).electronAPI = {
      isElectron: jest.fn().mockResolvedValue(true),
    };
  });

  afterEach(() => {
    delete (window as any).electronAPI;
  });

  it("uses full monitor layout for monitor screens", async () => {
    render(
      <MemoryRouter>
        <FullscreenPresentation
          displayInfo={{
            displayType: "monitor",
            slide: { boxes: [{ words: "Current" }] },
            nextSlide: { boxes: [{ words: "Next" }] },
            bibleInfoBox: { words: "Reference" },
            transitionDirection: "next",
          } as any}
          prevDisplayInfo={{
            displayType: "monitor",
            slide: { boxes: [{ words: "Previous" }] },
            nextSlide: { boxes: [{ words: "Prev Next" }] },
          } as any}
          timerInfo={{ id: "timer-1" } as any}
          prevTimerInfo={{ id: "timer-2" } as any}
        />
      </MemoryRouter>
    );

    await waitFor(() =>
      expect(displayWindowProps?.monitorLayoutMode).toBe("full-monitor")
    );
    expect(displayWindowProps.displayType).toBe("monitor");
    expect(displayWindowProps.nextBoxes).toEqual([{ words: "Next" }]);
    expect(displayWindowProps.prevNextBoxes).toEqual([{ words: "Prev Next" }]);
    expect(displayWindowProps.bibleInfoBox).toEqual({ words: "Reference" });
    expect(displayWindowProps.transitionDirection).toBe("next");
  });

  it("keeps projector screens on content-only layout", async () => {
    render(
      <MemoryRouter>
        <FullscreenPresentation
          displayInfo={{
            displayType: "projector",
            slide: { boxes: [{ words: "Projected" }] },
            time: 12345,
          } as any}
          prevDisplayInfo={{
            displayType: "projector",
            slide: { boxes: [{ words: "Projected Prev" }] },
            time: 12000,
          } as any}
        />
      </MemoryRouter>
    );

    await waitFor(() =>
      expect(displayWindowProps?.monitorLayoutMode).toBe("content-only")
    );
    expect(displayWindowProps.displayType).toBe("projector");
    expect(displayWindowProps.time).toBe(12345);
    expect(displayWindowProps.prevTime).toBe(12000);
  });

  it("keeps destination identity while using the mirrored Projector profile on a Monitor route", async () => {
    render(
      <MemoryRouter>
        <FullscreenPresentation
          outputId="monitor"
          displayInfo={{ displayType: "projector", slide: { boxes: [{ words: "Main" }] } } as any}
          prevDisplayInfo={{ displayType: "projector", slide: null } as any}
        />
      </MemoryRouter>,
    );

    await waitFor(() => expect(displayWindowProps?.displayType).toBe("projector"));
    expect(displayWindowProps.outputId).toBe("monitor");
    expect(displayWindowProps.monitorLayoutMode).toBe("content-only");
  });

  it("uses the Monitor profile and full layout on a Projector route", async () => {
    render(
      <MemoryRouter>
        <FullscreenPresentation
          outputId="projector"
          displayInfo={{
            displayType: "monitor",
            slide: { boxes: [{ words: "Stage" }] },
            nextSlide: { boxes: [{ words: "Next" }] },
          } as any}
          prevDisplayInfo={{ displayType: "monitor", slide: null } as any}
        />
      </MemoryRouter>,
    );

    await waitFor(() => expect(displayWindowProps?.displayType).toBe("monitor"));
    expect(displayWindowProps.outputId).toBe("projector");
    expect(displayWindowProps.monitorLayoutMode).toBe("full-monitor");
    expect(displayWindowProps.nextBoxes).toEqual([{ words: "Next" }]);
  });
});
