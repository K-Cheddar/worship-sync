import type { SongLink, SongLinkSegment } from "../../types";
import { getYouTubeVideoReference } from "../../utils/youtube";

export type YouTubePlaybackSource = {
  kind: "youtube";
  videoId: string;
  ranges: Array<{ startSeconds?: number; endSeconds?: number }>;
  durationSeconds?: number;
  externalUrl?: string;
};

const isValidSegment = (segment: SongLinkSegment) =>
  Number.isSafeInteger(segment.startSeconds) &&
  segment.startSeconds >= 0 &&
  (segment.endSeconds === undefined ||
    (Number.isSafeInteger(segment.endSeconds) && segment.endSeconds > segment.startSeconds));

const getEffectiveDuration = (
  ranges: YouTubePlaybackSource["ranges"],
  videoDuration?: number,
) => {
  let total = 0;
  for (const range of ranges) {
    if (range.endSeconds !== undefined) {
      total += range.endSeconds - (range.startSeconds ?? 0);
    } else if (videoDuration !== undefined) {
      const remaining = videoDuration - (range.startSeconds ?? 0);
      if (remaining < 0) return undefined;
      total += remaining;
    } else {
      return undefined;
    }
  }
  return total;
};

/** Build playback ranges from one selected YouTube link and optional saved segment. */
export const buildYouTubePlaybackSource = (
  link: Pick<SongLink, "url" | "segments" | "durationSeconds">,
  options: { segmentId?: string | null; includeSavedSegments?: boolean } = {},
): YouTubePlaybackSource | null => {
  const video = getYouTubeVideoReference(link.url);
  if (!video) return null;

  const segments = (link.segments ?? []).filter(isValidSegment);
  const segment = options.segmentId
    ? segments.find((candidate) => candidate.id === options.segmentId)
    : undefined;
  if (options.segmentId && !segment) return null;

  let ranges: YouTubePlaybackSource["ranges"];
  if (segment) {
    ranges = [{ startSeconds: segment.startSeconds, ...(segment.endSeconds === undefined ? {} : { endSeconds: segment.endSeconds }) }];
  } else if (options.includeSavedSegments && segments.length) {
    ranges = segments.map(({ startSeconds, endSeconds }) => ({ startSeconds, ...(endSeconds === undefined ? {} : { endSeconds }) }));
  } else {
    ranges = [{ ...(video.startSeconds === undefined ? {} : { startSeconds: video.startSeconds }) }];
  }

  const durationSeconds = getEffectiveDuration(ranges, link.durationSeconds);
  return {
    kind: "youtube",
    videoId: video.videoId,
    ranges,
    ...(durationSeconds === undefined ? {} : { durationSeconds }),
    externalUrl: link.url,
  };
};
