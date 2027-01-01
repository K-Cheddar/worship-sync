import type { DBItem, SongAudio } from "../../types";
import { getServicePlanSongRefLabel } from "../../integrations/servicePlanning/formatSongTitleWithKey";
import { getYouTubeVideoReference } from "../../utils/youtube";
import type { ServicePlanSongReference } from "../../types/servicePlan";
import { buildYouTubePlaybackSource } from "./youtubePlaybackSource";

export type PlaybackRange = {
  startSeconds?: number;
  endSeconds?: number;
};

export type RehearsalPlaybackEntry = {
  entryKey: string;
  songId: string;
  title: string;
  artist?: string;
  effectiveKey?: string;
  source:
    | {
        kind: "youtube";
        videoId: string;
        ranges: PlaybackRange[];
        durationSeconds?: number;
        externalUrl?: string;
      }
    | {
        kind: "audio";
        audio: SongAudio;
        durationSeconds?: number;
      };
};

export const getRehearsalPlaybackEntryKey = (key: string, planKey?: string) =>
  planKey ? `${planKey}:${key}` : key;

type RehearsalSongInput = {
  key: string;
  songRef: ServicePlanSongReference;
  song?: DBItem;
};

const getYouTubeSource = (song?: DBItem): RehearsalPlaybackEntry["source"] | null => {
  const link = song?.songLinks?.find((candidate) =>
    getYouTubeVideoReference(candidate.url),
  );
  return link ? buildYouTubePlaybackSource(link, { includeSavedSegments: true }) : null;
};

/** YouTube stays the default rehearsal source; an explicit row MP3 request can override it. */
export const buildRehearsalPlaybackQueue = (
  entries: RehearsalSongInput[],
  audioEntryKey?: string,
  planKey?: string,
): RehearsalPlaybackEntry[] =>
  entries.flatMap(({ key, song, songRef }) => {
    if (!song) return [];
    const youtube = getYouTubeSource(song);
    const useAudio = key === audioEntryKey;
    const source = useAudio && song.songAudio
      ? { kind: "audio" as const, audio: song.songAudio }
      : youtube ?? (song.songAudio
          ? { kind: "audio" as const, audio: song.songAudio }
          : null);
    if (!source) return [];
    const effectiveKey = songRef.key?.trim() || song.songMetadata?.key?.trim() || "";
    return [{
      entryKey: getRehearsalPlaybackEntryKey(key, planKey),
      songId: song._id,
      title: songRef.kind === "pending"
        ? getServicePlanSongRefLabel(songRef) || song.name
        : song.name,
      ...(song.songMetadata?.artistName?.trim()
        ? { artist: song.songMetadata.artistName.trim() }
        : {}),
      ...(effectiveKey ? { effectiveKey } : {}),
      source,
    }];
  });
