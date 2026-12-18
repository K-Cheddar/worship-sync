import type { Arrangment, DBItem, SongMetadata } from "../types";
import type { ItemContentOwner } from "../types";
import { getAuthenticatedSessionGeneration } from "../api/authErrorBus";
import {
  getActiveContentDatabaseOwner,
  getContentDatabaseForOwner,
} from "../store/deferredItemMutations";
import { saveSong } from "./songPersistence";
import {
  restoreSongV2WriteError,
  resumeSongV2Write,
  SongV2WriteError,
  type SongV2MutationGuard,
  type SongV2WriteResumeRecord,
} from "./songV2Writer";

export type PendingSongV2EditRetry = {
  error: SongV2WriteError;
  intentSignature: string;
  baselineSignature: string;
  ownerIdentity?: string | null;
  database?: PouchDB.Database;
};

export const getSongLibraryEditOwnerIdentity = (owner: ItemContentOwner | null | undefined) => owner
  ? JSON.stringify([owner.scopeId, owner.databaseKey, owner.churchId, owner.accountId ?? null])
  : null;

const sameContentOwner = (left: ItemContentOwner | null, right: ItemContentOwner | null) =>
  Boolean(left && right && left.scopeId === right.scopeId &&
    left.databaseKey === right.databaseKey && left.churchId === right.churchId &&
    left.accountId === right.accountId);

/** Captures the authorization and active content owner for one local save attempt. */
export const createSongLibraryEditMutationGuard = (args: {
  db: PouchDB.Database;
  owner: ItemContentOwner | null;
  isAuthorized: () => boolean;
  authorizationGeneration: number;
  getAuthorizationGeneration: () => number;
}): SongV2MutationGuard => {
  const sessionGeneration = getAuthenticatedSessionGeneration();
  const ownerIdentity = getSongLibraryEditOwnerIdentity(args.owner);
  return () => {
    if (!args.owner || !ownerIdentity || !args.isAuthorized() ||
      args.authorizationGeneration !== args.getAuthorizationGeneration() ||
      sessionGeneration !== getAuthenticatedSessionGeneration()) return false;
    const currentOwner = getActiveContentDatabaseOwner();
    return sameContentOwner(args.owner, currentOwner) &&
      getSongLibraryEditOwnerIdentity(currentOwner) === ownerIdentity &&
      getContentDatabaseForOwner(args.owner) === args.db;
  };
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
  error.progress.written.length + error.progress.created.length + error.progress.deleted.length +
    (error.progress.uncertain?.length ?? 0) > 0;

/** Resumes only acknowledged Song V2 steps; the Song V2 writer owns revision checks and conflict rules. */
export const saveSongLibraryEdit = async (args: {
  db: PouchDB.Database;
  desired: DBItem;
  baseline: DBItem;
  mutationGuard: SongV2MutationGuard;
  ownerIdentity?: string | null;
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
    if (args.recoveryRetry.ownerIdentity != null &&
      args.recoveryRetry.ownerIdentity !== args.ownerIdentity) {
      throw Object.assign(
        new Error("The interrupted song save belongs to a different account or song library. Review it in its original workspace."),
        { code: "SONG_V2_RECOVERY_OWNER_MISMATCH", status: 409 },
      );
    }
    if (!args.recoveryRetry.editIntentSignature || !args.recoveryRetry.editBaselineSignature ||
      args.recoveryRetry.editIntentSignature !== intentSignature ||
      args.recoveryRetry.editBaselineSignature !== baselineSignature) {
      throw Object.assign(
        new Error("The interrupted song save belongs to a different draft or saved version. Review the current song before saving again."),
        { code: "SONG_V2_RECOVERY_INTENT_MISMATCH", status: 409 },
      );
    }
    const error = restoreSongV2WriteError(args.recoveryRetry);
    return (await resumeSongV2Write(args.db, error, args.mutationGuard)).song;
  }
  if (args.inMemoryRetry) {
    if (args.inMemoryRetry.database !== args.db ||
      args.inMemoryRetry.ownerIdentity !== args.ownerIdentity) {
      throw Object.assign(
        new Error("The interrupted song save belongs to a different account or song library. Review it in its original workspace."),
        { code: "SONG_V2_RECOVERY_OWNER_MISMATCH", status: 409 },
      );
    }
    if (args.inMemoryRetry.baselineSignature !== baselineSignature) {
      throw Object.assign(
        new Error("The saved song changed after this interrupted write. Review the current song before saving again."),
        { code: "SONG_V2_RECOVERY_BASELINE_MISMATCH", status: 409 },
      );
    }
    if (args.inMemoryRetry.intentSignature !== intentSignature) {
      throw args.inMemoryRetry.error;
    }
    return (await resumeSongV2Write(args.db, args.inMemoryRetry.error, args.mutationGuard)).song;
  }
  return saveSong(args.db, args.desired, args.baseline, undefined, undefined, args.mutationGuard);
};
