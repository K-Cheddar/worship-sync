import { getYouTubeVideoReference } from "../../utils/youtube";
import type { DBItem } from "../../types";
import { buildYouTubePlaybackSource } from "../RehearsalPlayer/youtubePlaybackSource";

export type YouTubePlaybackRange = {
  startSeconds?: number;
  endSeconds?: number;
};

export type YouTubePlaylistEntry = {
  entryKey: string;
  songId: string;
  title: string;
  artist: string;
  videoId: string;
  playbackRanges: YouTubePlaybackRange[];
  durationSeconds?: number;
};

export const getFirstYouTubeLink = (song?: DBItem) =>
  song?.songLinks?.find((link) => getYouTubeVideoReference(link.url)) ?? null;

export const buildYouTubePlaylistQueue = (
  entries: Array<{ key: string; song?: DBItem }>,
): YouTubePlaylistEntry[] =>
  entries.flatMap(({ key, song }) => {
    if (!song) return [];
    const link = getFirstYouTubeLink(song);
    const source = link ? buildYouTubePlaybackSource(link, { includeSavedSegments: true }) : null;
    if (!link || !source) return [];
    return [
      {
        entryKey: key,
        songId: song._id,
        title: song.name,
        artist: song.songMetadata?.artistName?.trim() || "",
        videoId: source.videoId,
        playbackRanges: source.ranges,
        ...(source.durationSeconds === undefined
          ? {}
          : { durationSeconds: source.durationSeconds }),
      },
    ];
  });

export const findAvailablePlaylistIndex = (
  queue: YouTubePlaylistEntry[],
  failedKeys: ReadonlySet<string>,
  start: number,
  direction: 1 | -1,
) => {
  for (let index = start; index >= 0 && index < queue.length; index += direction) {
    if (!failedKeys.has(queue[index].entryKey)) return index;
  }
  return null;
};
