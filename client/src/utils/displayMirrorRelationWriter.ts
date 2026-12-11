import { type Database, get, ref, runTransaction } from "firebase/database";
import {
  controllerOwnsOutput,
  normalizeControllerProfiles,
} from "./controllerProfiles";
import {
  isPushOutputType,
  normalizeDisplayOutputs,
  type PushOutputType,
} from "./displayOutputs";
import { getChurchDataPath } from "./firebasePaths";
import type { MirrorRenderSettings } from "./displaySettings";
import { serverNow } from "./serverTime";
import { normalizeDisplayMirrorSetting } from "./displayMirrorSettings";
import {
  isSupportedDisplayMirrorTypePair,
  resolveDisplayMirrorCompatibility,
} from "./displayMirrorCompatibility";

const MIRROR_OPERATION_TIMEOUT_MS = 8_000;
let operationSequence = 0;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const toFirebaseValue = (value: unknown) =>
  JSON.parse(JSON.stringify(value, (_key, entry) => entry === undefined ? null : entry));

const revisionOf = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : 0;

const newOperationId = () => {
  operationSequence += 1;
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);
  return `${Date.now().toString(36)}-${operationSequence.toString(36)}-${random}`;
};

const withDeadline = <T>(promise: Promise<T>, deadline: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      reject(new Error("Mirror operation timed out"));
      return;
    }
    const timer = setTimeout(
      () => reject(new Error("Mirror operation timed out")),
      remaining,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

const isAuthoritativelyAllowed = async (
  db: Database,
  churchId: string,
  destinationId: string,
  sourceId: string,
  controllerId: string | undefined,
  deadline: number,
  establishedSourceId?: string,
): Promise<boolean> => {
  const outputsPath = getChurchDataPath(churchId, "displayOutputs");
  const profilesPath = getChurchDataPath(churchId, "controllerProfiles");
  const mirrorSettingsPath = getChurchDataPath(churchId, "displayMirrorSettings");
  if (!outputsPath || !profilesPath || !mirrorSettingsPath) return false;

  const [outputsSnapshot, profilesSnapshot, mirrorSettingsSnapshot] =
    await withDeadline(
      Promise.all([
        get(ref(db, outputsPath)),
        get(ref(db, profilesPath)),
        get(ref(db, mirrorSettingsPath)),
      ]),
      deadline,
    );
  const outputs = normalizeDisplayOutputs(outputsSnapshot.val());
  const profiles = normalizeControllerProfiles(profilesSnapshot.val());
  const destination = outputs.find((output) => output.id === destinationId);
  const source = sourceId
    ? outputs.find((output) => output.id === sourceId)
    : undefined;
  if (!destination || !isPushOutputType(destination.type) || !destination.enabled) {
    return false;
  }
  if (
    sourceId &&
    resolveDisplayMirrorCompatibility(destination, source) !== "supported"
  ) return false;

  if (controllerId) {
    const controller = profiles.find((profile) => profile.id === controllerId);
    if (
      !controller ||
      !controller.enabled ||
      !controllerOwnsOutput(controller, destinationId)
    ) return false;
  }

  if (!sourceId) return true;

  const settings = mirrorSettingsSnapshot.val();
  const raw = isRecord(settings) ? settings[destinationId] : undefined;
  return normalizeDisplayMirrorSetting(
    raw,
    destination,
    outputs,
    profiles,
    controllerId,
    establishedSourceId,
  ).sourceIds.includes(sourceId);
};

const isDestinationRegistered = async (
  db: Database,
  churchId: string,
  destinationId: string,
  deadline: number,
): Promise<boolean | null> => {
  const path = getChurchDataPath(churchId, "displayOutputs");
  if (!path) return null;
  try {
    const snapshot = await withDeadline(get(ref(db, path)), deadline);
    return normalizeDisplayOutputs(snapshot.val()).some(
      (output) => output.id === destinationId,
    );
  } catch {
    return null;
  }
};

export type ActiveMirrorRelationResult =
  | { status: "committed"; operationId: string; revision: number }
  | { status: "rejected"; operationId: string }
  | { status: "unconfirmed"; operationId: string; revision?: number };

export type RemoteMirrorRelation = {
  followingOutputId: string;
  followingOutputName: string;
  followingSnapshot?: unknown;
  revision: number;
  operationId: string;
  output: Record<string, unknown>;
};

/** Read the current relationship token after a content publication failure. */
export const readActiveDisplayMirrorRelation = async (
  db: Database | null | undefined,
  churchId: string | null | undefined,
  destinationId: string,
): Promise<RemoteMirrorRelation | null> => {
  const path = getChurchDataPath(churchId, "presentation", "outputs");
  if (!db || !path || !destinationId) return null;
  try {
    const snapshot = await withDeadline(
      get(ref(db, path)),
      Date.now() + MIRROR_OPERATION_TIMEOUT_MS,
    );
    const root = snapshot.val();
    const output = isRecord(root) && isRecord(root[destinationId])
      ? root[destinationId]
      : undefined;
    if (!output) return null;
    return {
      followingOutputId: typeof output.followingOutputId === "string"
        ? output.followingOutputId
        : "",
      followingOutputName: typeof output.followingOutputName === "string"
        ? output.followingOutputName
        : "",
      followingSnapshot: output.followingSnapshot,
      revision: revisionOf(output.followingRevision),
      operationId: typeof output.followingOperationId === "string"
        ? output.followingOperationId
        : "",
      output,
    };
  } catch {
    return null;
  }
};

/**
 * The sole writer for active mirror relationship metadata. The transaction
 * serializes against the current presentation graph; authoritative registry,
 * controller, and mirror settings are checked before and after it because
 * Realtime Database rules are managed outside this checkout and the settings
 * live at a separate node.
 */
export const writeActiveDisplayMirrorRelation = async (
  db: Database | null | undefined,
  churchId: string | null | undefined,
  destinationId: string,
  sourceId: string,
  expectedFollowingOutputId: string,
  controllerId?: string,
  sourceName?: string,
  stagedState?: {
    info: unknown;
    prevInfo: unknown;
    boardAliasId?: string;
    itemContentBlocked?: boolean;
    itemContentBlockedTime?: number;
  },
): Promise<ActiveMirrorRelationResult> => {
  const operationId = newOperationId();
  const path = getChurchDataPath(churchId, "presentation", "outputs");
  if (!db || !churchId || !path || !destinationId) {
    return { status: "rejected", operationId };
  }

  const deadline = Date.now() + MIRROR_OPERATION_TIMEOUT_MS;
  const establishedSourceId =
    sourceId && expectedFollowingOutputId === sourceId ? sourceId : undefined;
  let previousFollowingId = expectedFollowingOutputId;
  let previousFollowingName = "";
  let previousFollowingSnapshot: unknown = null;
  let firstRevision: number | undefined;

  const perform = async (): Promise<ActiveMirrorRelationResult> => {
    const allowedBeforeWrite = await isAuthoritativelyAllowed(
      db,
      churchId,
      destinationId,
      sourceId,
      controllerId,
      deadline,
      establishedSourceId,
    );
    if (!allowedBeforeWrite) return { status: "rejected", operationId };

    const transaction = runTransaction(ref(db, path), (current) => {
      if (Date.now() >= deadline) return;
      const root = isRecord(current) ? current : {};
      const previous = isRecord(root[destinationId])
        ? root[destinationId]
        : {};
      const currentFollowingId = typeof previous.followingOutputId === "string"
        ? previous.followingOutputId
        : "";
      const currentRevision = revisionOf(previous.followingRevision);
      if (firstRevision === undefined) firstRevision = currentRevision;
      if (currentFollowingId !== expectedFollowingOutputId) return;
      previousFollowingId = currentFollowingId;
      previousFollowingName = typeof previous.followingOutputName === "string"
        ? previous.followingOutputName
        : "";
      previousFollowingSnapshot = previous.followingSnapshot ?? null;

      const sourceState = sourceId && isRecord(root[sourceId])
        ? root[sourceId]
        : undefined;
      if (sourceId && typeof sourceState?.followingOutputId === "string" && sourceState.followingOutputId) return;
      if (sourceId) {
        const destinationHasFollowers = Object.entries(root).some(
          ([candidateId, candidate]) =>
            candidateId !== destinationId &&
            isRecord(candidate) &&
            candidate.followingOutputId === destinationId,
        );
        if (destinationHasFollowers) return;
      }

      const destination = root[destinationId];
      const nextDestination: Record<string, unknown> = {
        ...previous,
        followingOutputId: sourceId,
        followingOutputName: sourceName ?? "",
        followingSnapshot: null,
        followingRevision: currentRevision + 1,
        followingOperationId: operationId,
      };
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
      if (!destination && !sourceId) {
        // A stop may arrive after a display was removed. Retire the empty node
        // rather than recreating a deleted output in the presentation map.
        return {
          ...root,
          [destinationId]: null,
        };
      }
      return { ...root, [destinationId]: nextDestination };
    });

    let result: Awaited<typeof transaction>;
    try {
      result = await withDeadline(transaction, deadline);
    } catch {
      // An acknowledgement can be lost after Firebase committed. Read the
      // operation token before deciding whether the optimistic local state can
      // be restored. If the read also fails, leave the relationship unconfirmed
      // and let the normal listener reconcile it on reconnect.
      try {
        const snapshot = await get(ref(db, path));
        const remote = snapshot.val();
        const destination = isRecord(remote) && isRecord(remote[destinationId])
          ? remote[destinationId]
          : undefined;
        if (destination?.followingOperationId === operationId) {
          const revision = revisionOf(destination.followingRevision);
          return await verifyCommittedRelation(revision);
        }
        if (
          firstRevision !== undefined &&
          revisionOf(destination?.followingRevision) === firstRevision &&
          (typeof destination?.followingOutputId === "string"
            ? destination.followingOutputId
            : "") === expectedFollowingOutputId
        ) return { status: "rejected", operationId };
      } catch {
        // The remote result remains unknown until the scoped listener recovers.
      }
      return { status: "unconfirmed", operationId };
    }

    if (!result.committed) {
      const current = result.snapshot.val();
      const destination = isRecord(current) && isRecord(current[destinationId])
        ? current[destinationId]
        : undefined;
      const actualFollowingId = typeof destination?.followingOutputId === "string"
        ? destination.followingOutputId
        : "";
      if (actualFollowingId === sourceId) {
        return verifyCommittedRelation(revisionOf(destination?.followingRevision));
      }
      return { status: "rejected", operationId };
    }
    const committed = result.snapshot.val();
    const committedDestination = isRecord(committed) && isRecord(committed[destinationId])
      ? committed[destinationId]
      : undefined;
    if (committedDestination?.followingOperationId !== operationId) {
      const actualFollowingId = typeof committedDestination?.followingOutputId === "string"
        ? committedDestination.followingOutputId
        : "";
      if (actualFollowingId === sourceId) {
        return verifyCommittedRelation(revisionOf(committedDestination?.followingRevision));
      }
      return { status: "unconfirmed", operationId };
    }
    return verifyCommittedRelation(revisionOf(committedDestination.followingRevision));
  };

  const verifyCommittedRelation = async (
    revision: number,
  ): Promise<ActiveMirrorRelationResult> => {
    let allowedAfterWrite: boolean;
    try {
      allowedAfterWrite = await isAuthoritativelyAllowed(
        db,
        churchId,
        destinationId,
        sourceId,
        controllerId,
        deadline,
        establishedSourceId,
      );
    } catch {
      return { status: "unconfirmed", operationId, revision };
    }
    if (allowedAfterWrite) return { status: "committed", operationId, revision };

    const compensationDeadline = Date.now() + MIRROR_OPERATION_TIMEOUT_MS;
    const destinationStillRegistered = await isDestinationRegistered(
      db,
      churchId,
      destinationId,
      compensationDeadline,
    );
    try {
      const compensation = await withDeadline(
        runTransaction(ref(db, path), (current) => {
          if (Date.now() >= compensationDeadline) return;
          const root = isRecord(current) ? current : {};
          const currentDestination = root[destinationId];
          if (
            !isRecord(currentDestination) ||
            currentDestination.followingOperationId !== operationId
          ) return;
          if (destinationStillRegistered === false) {
            return { ...root, [destinationId]: null };
          }
          const nextDestination = {
            ...currentDestination,
            followingOutputId: previousFollowingId,
            followingOutputName: previousFollowingName,
            followingSnapshot: toFirebaseValue(previousFollowingSnapshot),
            followingRevision: revisionOf(currentDestination.followingRevision) + 1,
            followingOperationId: `${operationId}:reconciled`,
          };
          return { ...root, [destinationId]: nextDestination };
        }),
        compensationDeadline,
      );
      if (compensation.committed) return { status: "rejected", operationId };
    } catch {
      // Keep the durable commit visible as uncertain; a later configuration
      // snapshot runs the same hold/reconciliation path in the store.
    }
    return { status: "unconfirmed", operationId, revision };
  };

  try {
    return await withDeadline(perform(), deadline);
  } catch {
    return { status: "unconfirmed", operationId };
  }
};

/** Persist a frozen source frame without changing who the destination follows. */
export const writeDisplayMirrorHoldSnapshot = async (
  db: Database | null | undefined,
  churchId: string | null | undefined,
  destinationId: string,
  sourceId: string,
  snapshot: unknown | null,
  followingOutputName?: string,
): Promise<boolean> => {
  const path = getChurchDataPath(churchId, "presentation", "outputs");
  if (!db || !path || !destinationId || !sourceId) return false;
  const scopedChurchId = churchId as string;
  const deadline = Date.now() + MIRROR_OPERATION_TIMEOUT_MS;
  const operationId = newOperationId();
  const expectedAllowed = snapshot === null;
  const snapshotForWrite = snapshot == null
    ? null
    : {
        ...(isRecord(snapshot) ? snapshot : {}),
        capturedAt:
          isRecord(snapshot) && typeof snapshot.capturedAt === "number"
            ? snapshot.capturedAt
            : serverNow(),
      };
  const incomingCapturedAt = isRecord(snapshotForWrite)
    ? snapshotForWrite.capturedAt as number
    : undefined;
  try {
    if (
      await isAuthoritativelyAllowed(
        db,
        scopedChurchId,
        destinationId,
        sourceId,
        undefined,
        deadline,
        sourceId,
      ) !== expectedAllowed
    ) return false;
    let previousSnapshot: unknown = null;
    let previousName = "";
    const result = await withDeadline(
      runTransaction(ref(db, path), (current) => {
        if (Date.now() >= deadline) return;
        const root = isRecord(current) ? current : {};
        const destination = root[destinationId];
        if (!isRecord(destination) || destination.followingOutputId !== sourceId) return;
        if (incomingCapturedAt !== undefined) {
          const currentSnapshot = destination.followingSnapshot;
          const currentCapturedAt = isRecord(currentSnapshot) &&
            typeof currentSnapshot.capturedAt === "number"
            ? currentSnapshot.capturedAt
            : undefined;
          if (currentCapturedAt !== undefined && currentCapturedAt >= incomingCapturedAt) {
            return;
          }
        }
        previousSnapshot = destination.followingSnapshot ?? null;
        previousName = typeof destination.followingOutputName === "string"
          ? destination.followingOutputName
          : "";
        return {
          ...root,
          [destinationId]: {
            ...destination,
            followingOutputName:
              followingOutputName ?? destination.followingOutputName ?? "",
            followingSnapshot: snapshotForWrite == null ? null : toFirebaseValue(snapshotForWrite),
            followingHoldRevision: revisionOf(destination.followingHoldRevision) + 1,
            followingHoldOperationId: operationId,
          },
        };
      }),
      deadline,
    );
    if (!result.committed) {
      const current = result.snapshot.val();
      const destination = isRecord(current) && isRecord(current[destinationId])
        ? current[destinationId]
        : undefined;
      const currentSnapshot = destination?.followingSnapshot;
      const currentCapturedAt = isRecord(currentSnapshot) &&
        typeof currentSnapshot.capturedAt === "number"
        ? currentSnapshot.capturedAt
        : undefined;
      return Boolean(
        incomingCapturedAt !== undefined &&
          destination?.followingOutputId === sourceId &&
          currentCapturedAt !== undefined &&
          currentCapturedAt >= incomingCapturedAt,
      );
    }
    const committed = result.snapshot.val();
    const committedDestination = isRecord(committed) && isRecord(committed[destinationId])
      ? committed[destinationId]
      : undefined;
    if (committedDestination?.followingHoldOperationId !== operationId) {
      const currentSnapshot = committedDestination?.followingSnapshot;
      const currentCapturedAt = isRecord(currentSnapshot) &&
        typeof currentSnapshot.capturedAt === "number"
        ? currentSnapshot.capturedAt
        : undefined;
      return Boolean(
        incomingCapturedAt !== undefined &&
          committedDestination?.followingOutputId === sourceId &&
          currentCapturedAt !== undefined &&
          currentCapturedAt >= incomingCapturedAt,
      );
    }
    const allowedAfterWrite = await isAuthoritativelyAllowed(
      db,
      scopedChurchId,
      destinationId,
      sourceId,
      undefined,
      deadline,
      sourceId,
    );
    if (allowedAfterWrite === expectedAllowed) return true;

    const compensationDeadline = Date.now() + MIRROR_OPERATION_TIMEOUT_MS;
    await withDeadline(
      runTransaction(ref(db, path), (current) => {
        if (Date.now() >= compensationDeadline) return;
        const root = isRecord(current) ? current : {};
        const destination = root[destinationId];
        if (
          !isRecord(destination) ||
          destination.followingOutputId !== sourceId ||
          destination.followingHoldOperationId !== operationId
        ) return;
        return {
          ...root,
          [destinationId]: {
            ...destination,
            followingOutputName: previousName,
            followingSnapshot: toFirebaseValue(previousSnapshot),
            followingHoldRevision: revisionOf(destination.followingHoldRevision) + 1,
            followingHoldOperationId: `${operationId}:reconciled`,
          },
        };
      }),
      compensationDeadline,
    );
    return false;
  } catch {
    return false;
  }
};

/** Freeze active followers before deleting a custom source output's frame. */
export const clearRemoteOutputAndHoldFollowers = async (
  db: Database | null | undefined,
  churchId: string | null | undefined,
  outputId: string,
  renderSettings?: MirrorRenderSettings,
): Promise<boolean> => {
  const path = getChurchDataPath(churchId, "presentation", "outputs");
  if (!db || !path || !outputId) return false;
  const deadline = Date.now() + MIRROR_OPERATION_TIMEOUT_MS;
  try {
    const result = await withDeadline(
      runTransaction(ref(db, path), (current) => {
        if (Date.now() >= deadline) return;
        const root = isRecord(current) ? current : {};
        const source = isRecord(root[outputId]) ? root[outputId] : undefined;
        const next = { ...root };
        for (const [destinationId, destination] of Object.entries(root)) {
          if (
            destinationId === outputId ||
            !isRecord(destination) ||
            destination.followingOutputId !== outputId ||
            destination.followingSnapshot
          ) continue;
          const destinationType = destination.type;
          const sourceType = source?.type;
          const isPushType = (value: unknown): value is PushOutputType =>
            value === "projector" || value === "monitor" || value === "stream";
          const type: PushOutputType =
            isPushType(sourceType) &&
            isPushType(destinationType) &&
            isSupportedDisplayMirrorTypePair(destinationType, sourceType)
              ? sourceType
              : isPushType(destinationType)
                ? destinationType
                : "projector";
          const sourceInfo = source && isRecord(source.info)
            ? source.info
            : { type: "", name: "", slide: null, displayType: type };
          const sourcePreviousInfo = source && isRecord(source.prevInfo)
            ? source.prevInfo
            : sourceInfo;
          next[destinationId] = {
            ...destination,
            followingSnapshot: {
              id: outputId,
              type,
              info: sourceInfo,
              prevInfo: sourcePreviousInfo,
              ...(typeof source?.itemContentBlocked === "boolean"
                ? { itemContentBlocked: source.itemContentBlocked }
                : {}),
              ...(typeof source?.itemContentBlockedTime === "number"
                ? { itemContentBlockedTime: source.itemContentBlockedTime }
                : {}),
              ...(typeof source?.boardAliasId === "string"
                ? { boardAliasId: source.boardAliasId }
                : {}),
              ...(renderSettings ? { renderSettings } : {}),
              capturedAt: serverNow(),
            },
          };
        }
        delete next[outputId];
        return next;
      }),
      deadline,
    );
    return result.committed;
  } catch {
    return false;
  }
};
