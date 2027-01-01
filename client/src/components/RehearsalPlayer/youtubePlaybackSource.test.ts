import { buildYouTubePlaybackSource } from "./youtubePlaybackSource";

describe("buildYouTubePlaybackSource", () => {
  it("preserves the selected link timestamp and uses its known effective duration", () => {
    expect(buildYouTubePlaybackSource({
      url: "https://youtu.be/aaaaaaaaaaa?t=1m20s",
      durationSeconds: 300,
    })).toEqual({
      kind: "youtube",
      videoId: "aaaaaaaaaaa",
      ranges: [{ startSeconds: 80 }],
      durationSeconds: 220,
      externalUrl: "https://youtu.be/aaaaaaaaaaa?t=1m20s",
    });
  });

  it("plays the selected segment as one absolute range", () => {
    expect(buildYouTubePlaybackSource({
      url: "https://youtu.be/aaaaaaaaaaa?t=15",
      durationSeconds: 300,
      segments: [
        { id: "verse", label: "Verse", startSeconds: 90, endSeconds: 125 },
        { id: "chorus", startSeconds: 150, endSeconds: 190 },
      ],
    }, { segmentId: "chorus" })).toMatchObject({
      videoId: "aaaaaaaaaaa",
      ranges: [{ startSeconds: 150, endSeconds: 190 }],
      durationSeconds: 40,
    });
  });

  it("preserves full-video playback when saved segments are present", () => {
    expect(buildYouTubePlaybackSource({
      url: "https://youtu.be/aaaaaaaaaaa?t=25",
      durationSeconds: 180,
      segments: [{ id: "chorus", startSeconds: 90, endSeconds: 120 }],
    })).toMatchObject({
      videoId: "aaaaaaaaaaa",
      ranges: [{ startSeconds: 25 }],
      durationSeconds: 155,
    });
  });

  it("uses saved ranges for the Rehearse queue", () => {
    expect(buildYouTubePlaybackSource({
      url: "https://youtu.be/aaaaaaaaaaa?t=25",
      durationSeconds: 180,
      segments: [
        { id: "verse", startSeconds: 10, endSeconds: 35 },
        { id: "chorus", startSeconds: 90, endSeconds: 120 },
      ],
    }, { includeSavedSegments: true })).toMatchObject({
      ranges: [
        { startSeconds: 10, endSeconds: 35 },
        { startSeconds: 90, endSeconds: 120 },
      ],
      durationSeconds: 55,
    });
  });
});
