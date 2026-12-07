import { type Database, ref, runTransaction } from "firebase/database";
import type { DisplayOutput } from "./displayOutputs";
import { isPushOutputType } from "./displayOutputs";
import { getChurchDataPath } from "./firebasePaths";
import { normalizeDisplayMirrorSetting } from "./displayMirrorSettings";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const toFirebaseValue = (value: unknown) =>
  JSON.parse(JSON.stringify(value, (_key, entry) => entry === undefined ? null : entry));

/**
 * Serialize active mirror changes against the current graph. The transaction
 * covers only the existing presentation/outputs node and changes just the
 * relation metadata, preserving each display's live and staged payload.
 */
export const writeActiveDisplayMirrorRelation = async (
  db: Database | null | undefined,
  churchId: string | null | undefined,
  destinationId: string,
  sourceId: string,
  outputs: DisplayOutput[],
  mirrorSettings: unknown,
  stagedState?: {
    info: unknown;
    prevInfo: unknown;
    boardAliasId?: string;
    itemContentBlocked?: boolean;
    itemContentBlockedTime?: number;
  },
): Promise<boolean> => {
  const path = getChurchDataPath(churchId, "presentation", "outputs");
  const destination = outputs.find((output) => output.id === destinationId);
  if (!db || !path || !destination || !isPushOutputType(destination.type)) {
    return false;
  }

  const source = sourceId
    ? outputs.find((output) => output.id === sourceId)
    : undefined;
  if (sourceId) {
    const allowed = normalizeDisplayMirrorSetting(
      isRecord(mirrorSettings) ? mirrorSettings[destinationId] : undefined,
      destination,
      outputs,
    ).sourceIds.includes(sourceId);
    if (
      !source ||
      source.id === destination.id ||
      !destination.enabled ||
      !source.enabled ||
      source.type !== destination.type ||
      !allowed
    ) {
      return false;
    }
  }

  try {
    const result = await runTransaction(ref(db, path), (current) => {
      const root = isRecord(current) ? current : {};
      const sourceState = sourceId && isRecord(root[sourceId])
        ? root[sourceId]
        : undefined;
      const sourceFollowing = sourceState?.followingOutputId;
      if (sourceId && typeof sourceFollowing === "string" && sourceFollowing) {
        return;
      }

      if (sourceId) {
        const destinationHasFollowers = Object.entries(root).some(
          ([candidateId, candidate]) =>
            candidateId !== destinationId &&
            isRecord(candidate) &&
            candidate.followingOutputId === destinationId,
        );
        if (destinationHasFollowers) return;
      }

      const previous = isRecord(root[destinationId])
        ? root[destinationId]
        : {};
      const nextDestination: Record<string, unknown> = {
        ...previous,
        type: destination.type,
        followingOutputId: sourceId,
        followingOutputName: source?.name ?? "",
        followingSnapshot: null,
      };
      // A transaction may race an older client replacing this node with a
      // partial payload. Keep the latest staged Redux frame available if the
      // remote destination has no staged copy yet.
      if (sourceId && stagedState && previous.stagedInfo == null) {
        nextDestination.stagedInfo = toFirebaseValue(stagedState.info);
        nextDestination.stagedPrevInfo = toFirebaseValue(stagedState.prevInfo);
        if (stagedState.boardAliasId !== undefined) {
          nextDestination.stagedBoardAliasId = stagedState.boardAliasId;
        }
        if (stagedState.itemContentBlocked !== undefined) {
          nextDestination.stagedItemContentBlocked = stagedState.itemContentBlocked;
          nextDestination.stagedItemContentBlockedTime =
            stagedState.itemContentBlockedTime ?? 0;
        }
      }
      return {
        ...root,
        [destinationId]: nextDestination,
      };
    });
    return result.committed;
  } catch {
    return false;
  }
};
