/* eslint-disable testing-library/no-node-access -- The countdown's own style is on the shared face wrapper. */
import { render, screen } from "@testing-library/react";
import type { ServiceTime } from "../../types";
import StreamInfo from "../../components/StreamInfo/StreamInfo";
import ServiceTimeCountdownFace, {
  serviceTimeStreamInfoFaceLayoutProps,
} from "./ServiceTimeCountdownFace";
import StreamPreview from "./StreamPreview";
import NextServiceLiveCountdown from "./NextServiceLiveCountdown";
import { resolveServiceTimeCountdownAppearance } from "./serviceTimeCountdownAppearance";

jest.mock("../../hooks/useNextServiceCountdownText", () => ({
  __esModule: true,
  default: () => "12:34",
}));

const baseService = {
  id: "service-1",
  name: "Sunday Worship",
  timerType: "countdown" as const,
  reccurence: "weekly" as const,
};

describe("service time countdown appearance", () => {
  it("resolves all legacy missing and null appearance values to the shared defaults", () => {
    expect(resolveServiceTimeCountdownAppearance({
      color: null,
      background: null,
      position: null,
      nameFontSize: null,
      timeFontSize: null,
      shouldShowName: null,
    } as unknown as Partial<ServiceTime>)).toEqual({
      color: "#ffffff",
      background: "#000000a1",
      position: "top-right",
      nameFontSize: 12,
      timeFontSize: 35,
      shouldShowName: true,
    });
  });

  it.each(["light", "dark"])(
    "renders default colors independent of the surrounding %s theme",
    (theme) => {
      render(
        <div className={theme}>
          <ServiceTimeCountdownFace
            {...serviceTimeStreamInfoFaceLayoutProps}
            service={baseService}
            timeText="1:23"
          />
        </div>,
      );

      const face = screen.getByText("1:23").parentElement;
      expect(face?.style.color).toBe("rgb(255, 255, 255)");
      expect(face?.style.backgroundColor).toContain("rgba(0, 0, 0");
    },
  );

  it("preserves transparent backgrounds, custom text colors, and hidden names", () => {
    render(
      <ServiceTimeCountdownFace
        {...serviceTimeStreamInfoFaceLayoutProps}
        service={{
          ...baseService,
          color: "#121212",
          background: "transparent",
          shouldShowName: false,
        }}
        timeText="1:23"
      />,
    );

    const face = screen.getByText("1:23").parentElement;
    expect(face?.style.color).toBe("rgb(18, 18, 18)");
    expect(face?.style.backgroundColor).toBe("transparent");
    expect(screen.queryByText("Sunday Worship begins in")).not.toBeInTheDocument();
  });

  it("uses the same effective colors in the preview and Stream Info for a legacy service", () => {
    const { unmount } = render(
      <StreamInfo upcomingService={baseService} timeText="1:23" />,
    );
    const streamFace = screen.getByText("Sunday Worship begins in").parentElement;
    expect(streamFace?.style.color).toBe("rgb(255, 255, 255)");
    expect(streamFace?.style.backgroundColor).toContain("rgba(0, 0, 0");
    const streamColor = streamFace?.style.color;
    const streamBackground = streamFace?.style.backgroundColor;
    unmount();

    render(
      <StreamPreview
        name="Sunday Worship"
        color={undefined as unknown as string}
        background={undefined as unknown as string}
        nameSize={12}
        timeSize={35}
        shouldShowName={true}
      />,
    );
    const previewFace = screen.getByText("Sunday Worship begins in").parentElement;
    expect(previewFace?.style.color).toBe(streamColor);
    expect(previewFace?.style.backgroundColor).toBe(streamBackground);
  });

  it("uses the same effective appearance in the Upcoming Service live countdown", () => {
    render(
      <NextServiceLiveCountdown
        service={baseService}
        targetIso="2026-05-15T10:00:00.000Z"
      />,
    );

    const face = screen.getByText("Sunday Worship begins in").parentElement;
    expect(face?.style.color).toBe("rgb(255, 255, 255)");
    expect(face?.style.backgroundColor).toContain("rgba(0, 0, 0");
  });

  it("colors the completion dots and glow with the effective service text color", () => {
    window.matchMedia = jest.fn().mockReturnValue({ matches: true });
    render(
      <ServiceTimeCountdownFace
        {...serviceTimeStreamInfoFaceLayoutProps}
        service={{ ...baseService, color: "#2864c8", background: "transparent" }}
        timeText="0"
        timeDisplay="livePulseAtZero"
      />,
    );

    const dots = screen.getByLabelText("Service is starting").querySelectorAll("span");
    expect(dots).toHaveLength(3);
    dots.forEach((dot) => {
      expect((dot as HTMLElement).style.backgroundColor).toBe("rgb(40, 100, 200)");
      expect((dot as HTMLElement).style.boxShadow).toContain("#2864c8");
    });
  });
});
