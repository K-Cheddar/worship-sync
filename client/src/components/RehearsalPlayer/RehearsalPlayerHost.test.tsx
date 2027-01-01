import { fireEvent, render, screen } from "@testing-library/react";
import { Link, MemoryRouter, Navigate, Route, Routes } from "react-router-dom";

import { GlobalInfoContext } from "../../context/globalInfo";
import { RehearsalPlaybackProvider, useRehearsalPlayback } from "./RehearsalPlaybackContext";
import RehearsalPlayerHost from "./RehearsalPlayerHost";
import type { YouTubePlaylistPlayerHandle } from "../YouTubePlaylistPlayer/YouTubePlaylistPlayer";

jest.mock("../YouTubePlaylistPlayer/YouTubePlaylistPlayer", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  return {
    __esModule: true,
    default: React.forwardRef((_props: unknown, ref: React.ForwardedRef<YouTubePlaylistPlayerHandle>) => {
      React.useImperativeHandle(ref, () => ({
        playAll: jest.fn(), playEntry: jest.fn(), pause: jest.fn(), resume: jest.fn(),
        seekTo: jest.fn(), seekToPlaybackPosition: jest.fn(), setVolume: jest.fn(), stop: jest.fn(),
      }));
      return <div data-testid="youtube-engine" />;
    }),
  };
});

const StartPlayback = () => {
  const playback = useRehearsalPlayback();
  return <button onClick={() => playback.playQueue([{
    entryKey: "song-1", songId: "song-1", title: "Song One",
    source: { kind: "youtube", videoId: "aaaaaaaaaaa", ranges: [{}] },
  }])}>Start rehearsal</button>;
};

const renderHost = (
  path: string,
  session: { loginState: string; sessionKind: string } = { loginState: "success", sessionKind: "human" },
) => render(
  <GlobalInfoContext.Provider value={{ ...session, userId: "user-1", churchId: "church-1" } as never}>
    <RehearsalPlaybackProvider>
      <MemoryRouter initialEntries={[path]}>
        <Link to="/">Home</Link>
        <Link to="/controller">Presentation</Link>
        <Routes>
          <Route path="/" element={<Navigate to="/home" replace />} />
          <Route path="*" element={null} />
        </Routes>
        <Link to="/projector">Projector</Link>
        <Link to="/services/share-id">Public service</Link>
        <Link to="/auth/reset">Password reset</Link>
        <RehearsalPlayerHost />
        <StartPlayback />
      </MemoryRouter>
    </RehearsalPlaybackProvider>
  </GlobalInfoContext.Provider>,
);

describe("RehearsalPlayerHost", () => {
  it("keeps the media engine idle until a playback request exists", () => {
    renderHost("/home");
    expect(screen.queryByTestId("youtube-engine")).not.toBeInTheDocument();
    expect(screen.queryByText("Player")).not.toBeInTheDocument();
  });

  it.each([
    { loginState: "logged-out", sessionKind: "human" },
    { loginState: "success", sessionKind: "display" },
  ])("keeps playback hidden for ineligible sessions (%s)", (session) => {
    renderHost("/home", session);
    fireEvent.click(screen.getByRole("button", { name: "Start rehearsal" }));
    expect(screen.queryByTestId("youtube-engine")).not.toBeInTheDocument();
    expect(screen.queryByText("Player")).not.toBeInTheDocument();
  });

  it("stops playback when the active church changes", () => {
    const hostForChurch = (churchId: string) => (
      <GlobalInfoContext.Provider value={{ loginState: "success", sessionKind: "human", userId: "user-1", churchId } as never}>
        <RehearsalPlaybackProvider>
          <MemoryRouter initialEntries={["/home"]}>
            <Link to="/">Home</Link>
            <Link to="/settings">Settings</Link>
            <Link to="/privacy">Privacy</Link>
            <StartPlayback />
            <RehearsalPlayerHost />
          </MemoryRouter>
        </RehearsalPlaybackProvider>
      </GlobalInfoContext.Provider>
    );
    const view = render(hostForChurch("church-1"));
    fireEvent.click(screen.getByRole("button", { name: "Start rehearsal" }));
    expect(screen.getByText("Player")).toBeInTheDocument();

    view.rerender(hostForChurch("church-2"));
    expect(screen.queryByText("Player")).not.toBeInTheDocument();
    expect(screen.queryByTestId("youtube-engine")).not.toBeInTheDocument();
  });

  it("preserves the player and media engine through the Home redirect and another domain", () => {
    renderHost("/teams-and-services/services/plan-1");
    fireEvent.click(screen.getByRole("button", { name: "Start rehearsal" }));
    const engine = screen.getByTestId("youtube-engine");
    const progress = screen.getByRole("slider", { name: "Rehearsal progress" });

    fireEvent.click(screen.getByRole("link", { name: "Home" }));
    expect(screen.getByText("Song One")).toBeInTheDocument();
    expect(screen.getByTestId("youtube-engine")).toBe(engine);
    expect(screen.getByRole("slider", { name: "Rehearsal progress" })).toBe(progress);

    fireEvent.click(screen.getByRole("link", { name: "Presentation" }));
    expect(screen.getByText("Song One")).toBeInTheDocument();
    expect(screen.getByTestId("youtube-engine")).toBe(engine);
    expect(screen.getByRole("slider", { name: "Rehearsal progress" })).toBe(progress);
  });

  it.each([
    ["/projector", "Projector"],
    ["/services/share-id", "Public service"],
    ["/auth/reset", "Password reset"],
  ])("stops and hides the player on %s", (_path, linkName) => {
    renderHost("/home");
    fireEvent.click(screen.getByRole("button", { name: "Start rehearsal" }));
    expect(screen.getByText("Player")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: linkName }));
    expect(screen.queryByText("Player")).not.toBeInTheDocument();
    expect(screen.queryByTestId("youtube-engine")).not.toBeInTheDocument();
  });
});
