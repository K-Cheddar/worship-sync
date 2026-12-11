import type { Arrangment, DBItem, SongMetadata } from "../types";
import { saveSong } from "./songPersistence";
import {
  restoreSongV2WriteError,
  resumeSongV2Write,
  SongV2WriteError,
  type SongV2WriteResumeRecord,
} from "./songV2Writer";

export type PendingSongV2EditRetry = {
  error: SongV2WriteError;
  intentSignature: string;
  baselineSignature: string;
  ownerIdentity?: string | null;
  database?: PouchDB.Database;
};

export const getSongLibraryEditIntentSignature = (intent: {
  arrangements: Arrangment[];
  selectedArrangement: number;
  songMetadata?: SongMetadata;
}) => JSON.stringify({
  arrangements: intent.arrangements,
  selectedArrangement: intent.selectedArrangement,
  songMetadata: intent.songMetadata ?? null,
});

/** Includes authored children as well as the root revision for fragmented songs. */
export const getSongLibraryBaselineSignature = (song: DBItem) => JSON.stringify({
  id: song._id,
  revision: song._rev ?? null,
  arrangements: song.arrangements,
  selectedArrangement: song.selectedArrangement,
  songMetadata: song.songMetadata ?? null,
});

export const hasSongV2PartialEditProgress = (error: unknown): error is SongV2WriteError =>
  error instanceof SongV2WriteError && error.status !== 409 &&
  error.progress.written.length + error.progress.created.length + error.progress.deleted.length > 0;

/** Resumes only acknowledged Song V2 steps; the Song V2 writer owns revision checks and conflict rules. */
export const saveSongLibraryEdit = async (args: {
  db: PouchDB.Database;
  desired: DBItem;
  baseline: DBItem;
  inMemoryRetry?: PendingSongV2EditRetry | null;
  recoveryRetry?: SongV2WriteResumeRecord;
}) => {
  const intentSignature = getSongLibraryEditIntentSignature({
    arrangements: args.desired.arrangements,
    selectedArrangement: args.desired.selectedArrangement,
    songMetadata: args.desired.songMetadata,
  });
  const baselineSignature = getSongLibraryBaselineSignature(args.baseline);
  if (args.recoveryRetry) {
    if (!args.recoveryRetry.editIntentSignature || !args.recoveryRetry.editBaselineSignature ||
      args.recoveryRetry.editIntentSignature !== intentSignature ||
      args.recoveryRetry.editBaselineSignature !== baselineSignature) {
      throw Object.assign(
        new Error("The interrupted song save belongs to a different draft or saved version. Review the current song before saving again."),
        { code: "SONG_V2_RECOVERY_INTENT_MISMATCH", status: 409 },
      );
    }
    const error = restoreSongV2WriteError(args.recoveryRetry);
    return (await resumeSongV2Write(args.db, error)).song;
  }
  if (args.inMemoryRetry && args.inMemoryRetry.baselineSignature === baselineSignature) {
    if (args.inMemoryRetry.intentSignature !== intentSignature) {
      throw args.inMemoryRetry.error;
    }
    return (await resumeSongV2Write(args.db, args.inMemoryRetry.error)).song;
  }
  return saveSong(args.db, args.desired, args.baseline);
};
