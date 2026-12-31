import { type Database, get, onValue, ref, runTransaction, set, update } from "firebase/database";
import {
  ControllerProfile,
  isBuiltInControllerId,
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

const getTransactionProfile = (
  current: unknown,
  profile: ControllerProfile,
): { raw: Record<string, unknown>; latest: ControllerProfile } | null => {
  const isBuiltIn = isBuiltInControllerId(profile.id);
  let raw: Record<string, unknown> | null = null;
  if (current && typeof current === "object" && !Array.isArray(current)) {
    raw = { ...(current as Record<string, unknown>), id: profile.id };
  } else if (isBuiltIn) {
    raw = serializeControllerProfiles([profile])[profile.id];
  }
  if (!raw) return null;

  let latest = normalizeControllerProfiles([raw]).find(
    (candidate) => candidate.id === profile.id,
  );
  if (!latest && isBuiltIn) latest = profile;
  return latest ? { raw, latest } : null;
};

type ProfileTransactionTarget = {
  target: ReturnType<typeof ref>;
  isRegistry: boolean;
  stopListening: () => void;
};

const getProfileRecord = (value: unknown, profileId: string) => {
  if (Array.isArray(value)) {
    const index = value.findIndex(
      (entry) => entry && typeof entry === "object" && (entry as { id?: unknown }).id === profileId,
    );
    return index < 0
      ? null
      : {
        raw: value[index] as Record<string, unknown>,
        replace: (next: Record<string, unknown>) => {
          const updated = [...value];
          updated[index] = next;
          return updated;
        },
      };
  }
  if (!value || typeof value !== "object") return null;
  const entries = Object.entries(value as Record<string, unknown>);
  const found = entries.find(([, entry]) =>
    entry && typeof entry === "object" && (entry as { id?: unknown }).id === profileId,
  );
  if (!found) return null;
  const [key, raw] = found;
  return {
    raw: raw as Record<string, unknown>,
    replace: (next: Record<string, unknown>) => ({
      ...(value as Record<string, unknown>),
      [key]: next,
    }),
  };
};

const getProfileTransactionTarget = async (
  db: Database,
  path: string,
  profile: ControllerProfile,
): Promise<ProfileTransactionTarget | null> => {
  const profileTarget = ref(db, `${path}/${profile.id}`);
  if (isBuiltInControllerId(profile.id)) {
    return { target: profileTarget, isRegistry: false, stopListening: () => undefined };
  }

  let target = profileTarget;
  let stopListening = onValue(target, () => undefined);
  try {
    const profileSnapshot = await get(target);
    if (profileSnapshot.exists()) {
      return { target, isRegistry: false, stopListening };
    }

    stopListening();
    // Some older clients persisted the registry as an array. Read and
    // transact at the parent so an existing profile in that format is not
    // mistaken for a deleted child.
    target = ref(db, path);
    stopListening = onValue(target, () => undefined);
    const registrySnapshot = await get(target);
    return getProfileRecord(registrySnapshot.val(), profile.id)
      ? { target, isRegistry: true, stopListening }
      : (stopListening(), null);
  } catch (error) {
    stopListening();
    throw error;
  }
};

const getProfileForTransaction = (
  current: unknown,
  profile: ControllerProfile,
  isRegistry: boolean,
) => {
  if (!isRegistry) {
    const transactionProfile = getTransactionProfile(current, profile);
    return transactionProfile
      ? { ...transactionProfile, replace: (next: Record<string, unknown>) => next }
      : null;
  }
  const storedProfile = getProfileRecord(current, profile.id);
  if (!storedProfile) return null;
  const transactionProfile = getTransactionProfile(storedProfile.raw, profile);
  return transactionProfile
    ? { ...transactionProfile, replace: storedProfile.replace }
    : null;
};

const getSavedTransactionProfile = (
  value: unknown,
  profile: ControllerProfile,
  isRegistry: boolean,
) => {
  const stored = isRegistry ? getProfileRecord(value, profile.id)?.raw : value;
  if (!stored || typeof stored !== "object") return null;
  return normalizeControllerProfiles([
    { ...(stored as Record<string, unknown>), id: profile.id },
  ]).find((candidate) => candidate.id === profile.id) ?? null;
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
  canCommit: () => boolean = () => true,
): Promise<ControllerProfile | null> => {
  const path = getChurchDataPath(churchId, "controllerProfiles");
  if (!db || !path || !canCommit()) return null;
  try {
    // Warm RTDB's cache before a custom-profile transaction, while retaining
    // compatibility with registries stored as arrays by older clients.
    const transactionTarget = await getProfileTransactionTarget(db, path, profile);
    if (!transactionTarget) return null;
    const { target, isRegistry, stopListening } = transactionTarget;
    try {
      const result = await runTransaction(target, (current) => {
        if (!canCommit()) return;
        const transactionProfile = getProfileForTransaction(current, profile, isRegistry);
        if (!transactionProfile) return;
        const { raw, latest, replace } = transactionProfile;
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
          return replace({
            ...raw,
            ...(outputIds.length !== latest.outputIds.length
              ? {
                  outputsConfigured: true,
                  outputIds: outputIds.length ? outputIds : null,
                }
              : {}),
            ...(defaultSendOutputIds.length !== latest.defaultSendOutputIds.length
              ? { defaultSendOutputIds: defaultSendOutputIds.length ? defaultSendOutputIds : null }
              : {}),
          });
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
        return replace({
          ...raw,
          outputsConfigured: true,
          outputIds: outputIds.length ? outputIds : null,
          defaultSendOutputIds: defaultSendOutputIds.length
            ? defaultSendOutputIds
            : null,
        });
      });
      if (!result.committed) return null;
      return getSavedTransactionProfile(result.snapshot.val(), profile, isRegistry);
    } finally {
      stopListening();
    }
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
    if (!canCommit()) return null;
    const transactionTarget = await getProfileTransactionTarget(db, path, profile);
    if (!transactionTarget) return null;
    const { target, isRegistry, stopListening } = transactionTarget;
    try {
      const result = await runTransaction(target, (current) => {
        // Rechecked on Firebase retries so stale intent is not reused after a
        // church, account, or permission context change.
        if (!canCommit()) return;
        const transactionProfile = getProfileForTransaction(current, profile, isRegistry);
        if (!transactionProfile) return;
        const { raw, latest, replace } = transactionProfile;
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
          return replace(raw);
        }
        return replace({
          ...raw,
          defaultSendOutputIds: defaultSendOutputIds.length
            ? defaultSendOutputIds
            : null,
        });
      });
      if (!result.committed) return null;
      return getSavedTransactionProfile(result.snapshot.val(), profile, isRegistry);
    } finally {
      stopListening();
    }
  } catch {
    return null;
  }
};
