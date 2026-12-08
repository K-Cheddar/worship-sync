import { type Database, ref, runTransaction, set, update } from "firebase/database";
import {
  ControllerProfile,
  getControllerOutputs,
  normalizeControllerProfiles,
  serializeControllerProfiles,
  toggleControllerOutput,
} from "./controllerProfiles";
import type { DisplayOutput } from "./displayOutputs";
import { getChurchDataPath } from "./firebasePaths";

/**
 * Serializes every controller-registry write on this client, whoever makes it.
 *
 * Same reasoning as the display output writer: the overlay-target migration and
 * an operator editing the Controllers panel can fire in the same tick, and a
 * whole-node `set` from one would silently drop the other's edit.
 */
let writeQueue: Promise<unknown> = Promise.resolve();

/**
 * Persist the controller profile registry for a church.
 *
 * Given the list the caller started from, this writes per-profile keys and nulls
 * the ones that went away, so two operators editing different controllers do
 * not overwrite each other. Without `previous` it writes whole, because it
 * cannot tell a removal from an absence.
 *
 * Returns false instead of throwing so callers can surface a next step rather
 * than breaking the surface the operator is working on.
 */
export const writeControllerProfiles = (
  db: Database | null | undefined,
  churchId: string | null | undefined,
  profiles: ControllerProfile[],
  previous?: ControllerProfile[],
): Promise<boolean> => {
  const run = writeQueue
    .catch(() => undefined)
    .then(() => performWrite(db, churchId, profiles, previous));
  writeQueue = run.catch(() => undefined);
  return run;
};

const performWrite = async (
  db: Database | null | undefined,
  churchId: string | null | undefined,
  profiles: ControllerProfile[],
  previous?: ControllerProfile[],
): Promise<boolean> => {
  const path = getChurchDataPath(churchId, "controllerProfiles");
  if (!db || !path) return false;
  try {
    const serialized = serializeControllerProfiles(profiles);
    if (!previous) {
      await set(ref(db, path), serialized);
      return true;
    }

    const previousSerialized = serializeControllerProfiles(previous);
    const updates: Record<string, unknown> = {};
    for (const [id, value] of Object.entries(serialized)) {
      const before = previousSerialized[id];
      if (!before) {
        updates[id] = value;
        continue;
      }
      const beforeRecord = before as unknown as Record<string, unknown>;
      for (const [key, nextValue] of Object.entries(value)) {
        if (JSON.stringify(beforeRecord[key]) !== JSON.stringify(nextValue)) {
          updates[`${id}/${key}`] = nextValue;
        }
      }
      for (const key of Object.keys(before)) {
        if (!Object.prototype.hasOwnProperty.call(value, key)) {
          updates[`${id}/${key}`] = null;
        }
      }
    }
    const kept = new Set(Object.keys(serialized));
    for (const profile of previous) {
      if (!kept.has(profile.id)) updates[profile.id] = null;
    }
    if (Object.keys(updates).length > 0) {
      await update(ref(db, path), updates);
    }
    return true;
  } catch {
    return false;
  }
};

/**
 * Persist one controller/display assignment against the latest profile value.
 * The transaction changes only output assignment fields, so a concurrent rename,
 * permission toggle, or icon/default edit is retained.
 */
export const writeControllerOutputAssignment = async (
  db: Database | null | undefined,
  churchId: string | null | undefined,
  profile: ControllerProfile,
  outputId: string,
  assigned: boolean,
  outputs: DisplayOutput[],
): Promise<ControllerProfile | null> => {
  const path = getChurchDataPath(churchId, "controllerProfiles");
  if (!db || !path) return null;
  try {
    const target = ref(db, `${path}/${profile.id}`);
    const result = await runTransaction(target, (current) => {
      const fallback = serializeControllerProfiles([profile])[profile.id];
      const raw =
        current && typeof current === "object"
          ? { ...(current as Record<string, unknown>), id: profile.id }
          : fallback;
      const latest =
        normalizeControllerProfiles([raw]).find(
          (candidate) => candidate.id === profile.id,
        ) ?? profile;
      const outputStillExists = outputs.some((output) => output.id === outputId);
      if (!outputStillExists) {
        const outputIds = latest.outputIds.filter((id) => id !== outputId);
        const defaultSendOutputIds = latest.defaultSendOutputIds.filter(
          (id) => id !== outputId,
        );
        if (
          outputIds.length === latest.outputIds.length &&
          defaultSendOutputIds.length === latest.defaultSendOutputIds.length
        ) return;
        return {
          ...raw,
          ...(outputIds.length !== latest.outputIds.length
            ? { outputIds: outputIds.length ? outputIds : null }
            : {}),
          ...(defaultSendOutputIds.length !== latest.defaultSendOutputIds.length
            ? { defaultSendOutputIds: defaultSendOutputIds.length ? defaultSendOutputIds : null }
            : {}),
        };
      }
      const outputIds = toggleControllerOutput(
        latest,
        outputs,
        outputId,
        assigned,
      );
      const defaultSendOutputIds = latest.defaultSendOutputIds.filter((id) =>
        outputIds.includes(id),
      );
      return {
        ...raw,
        outputsConfigured: true,
        outputIds: outputIds.length ? outputIds : null,
        defaultSendOutputIds: defaultSendOutputIds.length
          ? defaultSendOutputIds
          : null,
      };
    });
    if (!result.committed) return null;
    const saved = result.snapshot.val();
    if (!saved || typeof saved !== "object") return null;
    return (
      normalizeControllerProfiles([
        { ...(saved as Record<string, unknown>), id: profile.id },
      ]).find((candidate) => candidate.id === profile.id) ?? null
    );
  } catch {
    return null;
  }
};

/**
 * Persist one default-send selection against the latest controller profile.
 * The transaction touches only `defaultSendOutputIds`, preserving concurrent
 * profile edits and serializing safely with output assignment mutations.
 */
export const writeControllerDefaultSend = async (
  db: Database | null | undefined,
  churchId: string | null | undefined,
  profile: ControllerProfile,
  outputId: string,
  enabled: boolean,
  outputs: DisplayOutput[],
  canCommit: () => boolean = () => true,
): Promise<ControllerProfile | null> => {
  const path = getChurchDataPath(churchId, "controllerProfiles");
  if (!db || !path) return null;
  try {
    const target = ref(db, `${path}/${profile.id}`);
    const result = await runTransaction(target, (current) => {
      // Rechecked on Firebase retries so stale intent is not reused after a
      // church, account, or permission context change.
      if (!canCommit()) return;
      const fallback = serializeControllerProfiles([profile])[profile.id];
      const raw =
        current && typeof current === "object"
          ? { ...(current as Record<string, unknown>), id: profile.id }
          : fallback;
      const latest =
        normalizeControllerProfiles([raw]).find(
          (candidate) => candidate.id === profile.id,
        ) ?? profile;
      const isEligible = getControllerOutputs(latest, outputs).some(
        (output) => output.id === outputId,
      );
      const defaultSendOutputIds = latest.defaultSendOutputIds.filter(
        (id) => id !== outputId || (isEligible && enabled),
      );
      if (isEligible && enabled && !defaultSendOutputIds.includes(outputId)) {
        defaultSendOutputIds.push(outputId);
      }
      if (
        defaultSendOutputIds.length === latest.defaultSendOutputIds.length &&
        defaultSendOutputIds.every(
          (id, index) => id === latest.defaultSendOutputIds[index],
        )
      ) {
        return raw;
      }
      return {
        ...raw,
        defaultSendOutputIds: defaultSendOutputIds.length
          ? defaultSendOutputIds
          : null,
      };
    });
    if (!result.committed) return null;
    const saved = result.snapshot.val();
    if (!saved || typeof saved !== "object") return null;
    return (
      normalizeControllerProfiles([
        { ...(saved as Record<string, unknown>), id: profile.id },
      ]).find((candidate) => candidate.id === profile.id) ?? null
    );
  } catch {
    return null;
  }
};
