/* eslint-disable testing-library/no-node-access -- Verify the shared countdown face styles from the Redux page. */
import { render, screen } from "@testing-library/react";
import StreamInfo from "./StreamInfo";

const mockDispatch = jest.fn();
let mockState: any;

jest.mock("../hooks", () => ({
  useDispatch: () => mockDispatch,
  useSelector: (selector: (state: unknown) => unknown) => selector(mockState),
}));

jest.mock("../hooks/useDisplayedUpcomingService", () => ({
  __esModule: true,
  default: (services: Array<{ id: string; name: string }>) =>
    services[0]
      ? {
          service: services[0],
          nextAt: new Date("2026-05-15T10:00:00.000Z"),
        }
      : null,
}));

jest.mock("../hooks/useNextServiceCountdownText", () => ({
  __esModule: true,
  default: () => "1:00",
}));

describe("StreamInfo page", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockState = {
      undoable: {
        present: {
          serviceTimes: {
            list: [],
          },
        },
      },
    };
  });

  it("renders and updates countdown appearance from shared redux service times", () => {
    mockState.undoable.present.serviceTimes.list = [
      {
        id: "service-1",
        name: "Sunday 9 AM",
        timerType: "countdown",
        reccurence: "one_time",
        dateTimeISO: "2026-05-15T10:00:00.000Z",
      },
    ];

    const view = render(<StreamInfo />);

    const initialFace = screen.getByText("Sunday 9 AM begins in").parentElement;
    expect(initialFace?.style.color).toBe("rgb(255, 255, 255)");
    expect(initialFace?.style.backgroundColor).toContain("rgba(0, 0, 0");

    // A remote service-times sync updates the Redux list that this already-open
    // page reads, so the countdown appearance changes without a page reload.
    mockState.undoable.present.serviceTimes.list[0] = {
      ...mockState.undoable.present.serviceTimes.list[0],
      color: "#2864c8",
      background: "transparent",
      shouldShowName: false,
    };
    view.rerender(<StreamInfo />);

    const updatedFace = screen.getByText("1:00").parentElement;
    expect(updatedFace?.style.color).toBe("rgb(40, 100, 200)");
    expect(updatedFace?.style.backgroundColor).toBe("transparent");
    expect(screen.queryByText("Sunday 9 AM begins in")).not.toBeInTheDocument();
  });

  it("does not mutate expired overrides from a display surface", () => {
    mockState.undoable.present.serviceTimes.list = [
      {
        id: "service-2",
        name: "Override Service",
        timerType: "countdown",
        reccurence: "one_time",
        dateTimeISO: "2026-05-15T11:00:00.000Z",
        overrideDateTimeISO: "2026-05-15T09:00:00.000Z",
      },
    ];

    render(<StreamInfo />);

    expect(mockDispatch).not.toHaveBeenCalled();
  });
});
