import type { Arrangment, DBItem, SongMetadata } from "../types";
import type { ItemContentOwner } from "../types";
import isEqual from "lodash/isEqual";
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));

const getStableIdArray = (value: unknown): { id: string }[] | null => {
  if (!Array.isArray(value) || !value.every((entry) =>
    isRecord(entry) && typeof entry.id === "string" && entry.id.length > 0,
  )) return null;
  const entries = value as { id: string }[];
  return new Set(entries.map(({ id }) => id)).size === entries.length ? entries : null;
};

/** Applies edits made after a save snapshot on top of that save's authoritative result. */
export const rebaseSongEditorDraft = <T,>(
  submitted: T,
  latestDraft: T,
  authoritative: T,
): T => {
  if (isEqual(submitted, latestDraft)) return authoritative;

  const submittedIds = getStableIdArray(submitted);
  const latestIds = getStableIdArray(latestDraft);
  const authoritativeIds = getStableIdArray(authoritative);
  if (submittedIds && latestIds && authoritativeIds) {
    const submittedMap = new Map(submittedIds.map((entry) => [entry.id, entry]));
    const latestMap = new Map(latestIds.map((entry) => [entry.id, entry]));
    const authoritativeMap = new Map(authoritativeIds.map((entry) => [entry.id, entry]));
    const mergedMap = new Map(authoritativeMap);

    for (const submittedEntry of submittedIds) {
      const latestEntry = latestMap.get(submittedEntry.id);
      if (!latestEntry) {
        mergedMap.delete(submittedEntry.id);
      } else if (authoritativeMap.has(submittedEntry.id)) {
        mergedMap.set(submittedEntry.id, rebaseSongEditorDraft(
          submittedEntry,
          latestEntry,
          authoritativeMap.get(submittedEntry.id)!,
        ));
      } else if (!isEqual(submittedEntry, latestEntry)) {
        mergedMap.set(submittedEntry.id, latestEntry);
      }
    }
    for (const latestEntry of latestIds) {
      if (!submittedMap.has(latestEntry.id)) mergedMap.set(latestEntry.id, latestEntry);
    }

    const submittedOrder = submittedIds.map(({ id }) => id);
    const latestOrder = latestIds.map(({ id }) => id);
    const localStructureChanged = !isEqual(submittedOrder, latestOrder);
    const order = localStructureChanged
      ? [
        ...latestOrder,
        ...authoritativeIds.map(({ id }) => id).filter((id) => !latestMap.has(id)),
      ]
      : [
        ...authoritativeIds.map(({ id }) => id),
        ...latestOrder.filter((id) => !authoritativeMap.has(id)),
      ];
    return order.flatMap((id) => {
      const entry = mergedMap.get(id);
      return entry ? [entry] : [];
    }) as T;
  }

  if (isRecord(submitted) && isRecord(latestDraft) && isRecord(authoritative)) {
    const merged: Record<string, unknown> = { ...authoritative };
    const keys = new Set([...Object.keys(submitted), ...Object.keys(latestDraft)]);
    for (const key of keys) {
      const submittedHasKey = Object.prototype.hasOwnProperty.call(submitted, key);
      const latestHasKey = Object.prototype.hasOwnProperty.call(latestDraft, key);
      if (submittedHasKey === latestHasKey && isEqual(submitted[key], latestDraft[key])) continue;
      if (!latestHasKey) {
        delete merged[key];
      } else {
        merged[key] = rebaseSongEditorDraft(submitted[key], latestDraft[key], authoritative[key]);
      }
    }
    return merged as T;
  }

  return latestDraft;
};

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
