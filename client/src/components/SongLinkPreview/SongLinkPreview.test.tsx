import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";

import { getRichLinkPreview } from "../../api/auth";
import { openExternalUrl } from "../../utils/openExternalUrl";
import { RehearsalPlaybackProvider, useRehearsalPlayback } from "../RehearsalPlayer/RehearsalPlaybackContext";
import SongLinkPreview from "./SongLinkPreview";

jest.mock("../../api/auth", () => ({
  getRichLinkPreview: jest.fn(),
}));
jest.mock("../../utils/openExternalUrl", () => ({ openExternalUrl: jest.fn() }));

const mockGetRichLinkPreview = jest.mocked(getRichLinkPreview);
const mockOpenExternalUrl = jest.mocked(openExternalUrl);

const CurrentPlayback = () => {
  const playback = useRehearsalPlayback();
  return <output data-testid="shared-playback-request">{JSON.stringify(playback.currentEntry)}</output>;
};

const renderWithPlayback = (content: ReactNode) => render(
  <RehearsalPlaybackProvider>
    {content}
    <CurrentPlayback />
  </RehearsalPlaybackProvider>,
);

describe("SongLinkPreview", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockOpenExternalUrl.mockResolvedValue(true);
  });

  it("shows rich YouTube details and plays inside the app", async () => {
    mockGetRichLinkPreview.mockResolvedValue({
      provider: "youtube",
      kind: "video",
      resourceId: "M7lc1UVf-VE",
      title: "YouTube player demo",
      creator: "YouTube Developers",
      thumbnailUrl: "https://i.ytimg.com/vi/M7lc1UVf-VE/hqdefault.jpg",
      thumbnailWidth: 480,
      thumbnailHeight: 360,
      canonicalUrl: "https://www.youtube.com/watch?v=M7lc1UVf-VE",
      embedUrl: "https://www.youtube-nocookie.com/embed/M7lc1UVf-VE",
      supportsSegments: true,
    });

    renderWithPlayback(
      <SongLinkPreview
        link={{
          id: "youtube-1",
          label: "Rehearsal",
          url: "https://youtu.be/M7lc1UVf-VE",
        }}
      />,
    );

    const playButton = await screen.findByRole("button", {
      name: "Play YouTube player demo in WorshipSync",
    });
    expect(screen.getByText("YouTube Developers")).toBeInTheDocument();
    expect(screen.getByRole("presentation")).toHaveAttribute(
      "src",
      "https://i.ytimg.com/vi/M7lc1UVf-VE/hqdefault.jpg",
    );

    fireEvent.click(playButton);

    expect(screen.getByTestId("shared-playback-request").textContent).toContain(
      '"videoId":"M7lc1UVf-VE"',
    );
    expect(screen.queryByTitle("YouTube player demo")).not.toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /Open on YouTube/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole("link", { name: /Open on YouTube/ }));
    expect(mockOpenExternalUrl).toHaveBeenCalledWith(
      "https://youtu.be/M7lc1UVf-VE",
      { allowArbitraryHttps: true },
    );
  });

  it("plays the exact selected link and replaces the current video", async () => {
    mockGetRichLinkPreview
      .mockResolvedValueOnce({
        provider: "youtube", kind: "video", resourceId: "aaaaaaaaaaa", title: "First video",
        canonicalUrl: "https://www.youtube.com/watch?v=aaaaaaaaaaa",
        embedUrl: "https://www.youtube-nocookie.com/embed/aaaaaaaaaaa", supportsSegments: true,
      })
      .mockResolvedValueOnce({
        provider: "youtube", kind: "video", resourceId: "bbbbbbbbbbb", title: "Second video",
        canonicalUrl: "https://www.youtube.com/watch?v=bbbbbbbbbbb",
        embedUrl: "https://www.youtube-nocookie.com/embed/bbbbbbbbbbb", supportsSegments: true,
      });

    renderWithPlayback(
      <>
        <SongLinkPreview songId="song-1" link={{ id: "first", url: "https://youtu.be/aaaaaaaaaaa?t=17" }} />
        <SongLinkPreview songId="song-1" link={{ id: "second", url: "https://youtu.be/bbbbbbbbbbb?t=42" }} />
      </>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Play First video in WorshipSync" }));
    expect(JSON.parse(screen.getByTestId("shared-playback-request").textContent || "null")).toMatchObject({
      songId: "song-1",
      title: "First video",
      source: { videoId: "aaaaaaaaaaa", ranges: [{ startSeconds: 17 }] },
    });

    fireEvent.click(await screen.findByRole("button", { name: "Play Second video in WorshipSync" }));
    expect(JSON.parse(screen.getByTestId("shared-playback-request").textContent || "null")).toMatchObject({
      songId: "song-1",
      title: "Second video",
      source: {
        videoId: "bbbbbbbbbbb",
        ranges: [{ startSeconds: 42 }],
        externalUrl: "https://youtu.be/bbbbbbbbbbb?t=42",
      },
    });
  });

  it("keeps the full-video action distinct from saved segment playback", async () => {
    mockGetRichLinkPreview.mockResolvedValue({
      provider: "youtube", kind: "video", resourceId: "ccccccccccc", title: "Service video",
      canonicalUrl: "https://www.youtube.com/watch?v=ccccccccccc",
      embedUrl: "https://www.youtube-nocookie.com/embed/ccccccccccc", supportsSegments: true,
    });

    renderWithPlayback(
      <SongLinkPreview
        link={{
          id: "service-link",
          url: "https://youtu.be/ccccccccccc?t=35",
          durationSeconds: 180,
          segments: [{ id: "chorus", startSeconds: 90, endSeconds: 120 }],
        }}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Play full video" }));
    expect(JSON.parse(screen.getByTestId("shared-playback-request").textContent || "null")).toMatchObject({
      source: { videoId: "ccccccccccc", ranges: [{ startSeconds: 35 }], durationSeconds: 145 },
    });
  });

  it("shows Spotify details and opens its player inside the app", async () => {
    mockGetRichLinkPreview.mockResolvedValue({
      provider: "spotify",
      kind: "track",
      resourceId: "6rqhFgbbKwnb9MLmUQDhG6",
      title: "Reference track",
      thumbnailUrl: "https://i.scdn.co/image/example",
      canonicalUrl:
        "https://open.spotify.com/track/6rqhFgbbKwnb9MLmUQDhG6",
      embedUrl:
        "https://open.spotify.com/embed/track/6rqhFgbbKwnb9MLmUQDhG6",
      embedHeight: 152,
      supportsSegments: false,
    });

    renderWithPlayback(
      <SongLinkPreview
        compact
        link={{
          id: "spotify-1",
          url: "https://open.spotify.com/track/6rqhFgbbKwnb9MLmUQDhG6",
        }}
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", {
        name: "Play Reference track in WorshipSync",
      }),
    );

    expect(screen.getByTitle("Reference track")).toHaveAttribute(
      "src",
      "https://open.spotify.com/embed/track/6rqhFgbbKwnb9MLmUQDhG6",
    );
    expect(screen.getByRole("link", { name: /Open on Spotify/ })).toHaveAttribute(
      "href",
      "https://open.spotify.com/track/6rqhFgbbKwnb9MLmUQDhG6",
    );
  });

  it("keeps unsupported resources as ordinary links", () => {
    renderWithPlayback(
      <SongLinkPreview
        link={{
          id: "chart-1",
          label: "Chord chart",
          url: "https://example.com/chart",
        }}
      />,
    );

    expect(screen.getByRole("link", { name: "Chord chart" })).toHaveAttribute(
      "href",
      "https://example.com/chart",
    );
    expect(mockGetRichLinkPreview).not.toHaveBeenCalled();
  });

  it("uses the URL when an ordinary link has no label", () => {
    renderWithPlayback(
      <SongLinkPreview
        link={{ id: "chart-2", url: "https://example.com/unlabelled" }}
      />,
    );

    expect(
      screen.getByRole("link", { name: "https://example.com/unlabelled" }),
    ).toHaveAttribute("href", "https://example.com/unlabelled");
  });

  it("plays saved YouTube segments using absolute start and end times", async () => {
    mockGetRichLinkPreview.mockResolvedValue({
      provider: "youtube",
      kind: "video",
      resourceId: "dQw4w9WgXcQ",
      title: "Service recording",
      creator: "Example channel",
      thumbnailUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
      canonicalUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      embedUrl: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
      supportsSegments: true,
    });

    renderWithPlayback(
      <SongLinkPreview
        compact
        link={{
          id: "youtube-segments",
          url: "https://youtu.be/dQw4w9WgXcQ",
          segments: [
            {
              id: "chorus",
              label: "Chorus",
              startSeconds: 90,
              endSeconds: 125,
            },
          ],
        }}
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", {
        name: "Play Service recording, Chorus · 1:30–2:05",
      }),
    );

    expect(screen.getByTestId("shared-playback-request").textContent).toContain(
      '"videoId":"dQw4w9WgXcQ"',
    );
    expect(screen.getByTestId("shared-playback-request").textContent).toContain(
      '"ranges":[{"startSeconds":90,"endSeconds":125}]',
    );
    expect(screen.queryByTitle("Service recording — Chorus")).not.toBeInTheDocument();
  });
});
