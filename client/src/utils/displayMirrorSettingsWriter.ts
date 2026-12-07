import { type Database, ref, runTransaction } from "firebase/database";
import type { DisplayOutput } from "./displayOutputs";
import type { ControllerProfile } from "./controllerProfiles";
import { getChurchDataPath } from "./firebasePaths";
import {
  normalizeDisplayMirrorSetting,
  type DisplayMirrorSetting,
} from "./displayMirrorSettings";
import {
  isSupportedDisplayMirrorTypePair,
  resolveDisplayMirrorCompatibility,
} from "./displayMirrorCompatibility";

const emptySetting = (): DisplayMirrorSetting => ({
  configured: true,
  sourceIds: [],
  preferredSourceId: "",
});

const normalizeForWrite = (
  raw: unknown,
  destination: DisplayOutput,
  outputs: DisplayOutput[],
  profiles: ControllerProfile[],
): DisplayMirrorSetting => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || (raw as Record<string, unknown>).configured !== true) {
    return normalizeDisplayMirrorSetting(undefined, destination, outputs, profiles);
  }
  const record = raw as Record<string, unknown>;
  const compatibleIds = new Set(
    outputs
      .filter((output) =>
        output.id !== destination.id &&
        output.enabled &&
        isSupportedDisplayMirrorTypePair(destination.type, output.type),
      )
      .map((output) => output.id),
  );
  const sourceIds = Array.isArray(record.sourceIds)
    ? [...new Set(record.sourceIds.filter((id): id is string => typeof id === "string" && compatibleIds.has(id)))]
    : [];
  const preferredSourceId = typeof record.preferredSourceId === "string" && sourceIds.includes(record.preferredSourceId)
    ? record.preferredSourceId
    : "";
  return { configured: true, sourceIds, preferredSourceId };
};

export const writeDisplayMirrorSource = async (
  db: Database | null | undefined,
  churchId: string | null | undefined,
  destination: DisplayOutput,
  sourceId: string,
  allowed: boolean,
  outputs: DisplayOutput[],
  profiles: ControllerProfile[] = [],
): Promise<DisplayMirrorSetting | null> => {
  const path = getChurchDataPath(churchId, "displayMirrorSettings");
  if (!db || !path) return null;
  try {
    const target = ref(db, `${path}/${destination.id}`);
    const result = await runTransaction(target, (current) => {
      const source = outputs.find((output) => output.id === sourceId);
      if (
        !source ||
        resolveDisplayMirrorCompatibility(destination, source) !== "supported"
      ) return;
      const before = normalizeForWrite(current, destination, outputs, profiles);
      const sourceIds = allowed
        ? [...new Set([...before.sourceIds, sourceId])]
        : before.sourceIds.filter((id) => id !== sourceId);
      return {
        configured: true,
        sourceIds,
        preferredSourceId: sourceIds.includes(before.preferredSourceId)
          ? before.preferredSourceId
          : "",
      };
    });
    if (!result.committed) return null;
    return normalizeDisplayMirrorSetting(result.snapshot.val(), destination, outputs, profiles);
  } catch {
    return null;
  }
};

export const writePreferredMirrorSource = async (
  db: Database | null | undefined,
  churchId: string | null | undefined,
  destination: DisplayOutput,
  sourceId: string,
  outputs: DisplayOutput[],
  profiles: ControllerProfile[] = [],
): Promise<DisplayMirrorSetting | null> => {
  const path = getChurchDataPath(churchId, "displayMirrorSettings");
  if (!db || !path) return null;
  try {
    const result = await runTransaction(ref(db, `${path}/${destination.id}`), (current) => {
      const before = normalizeForWrite(current, destination, outputs, profiles);
      const source = outputs.find((output) => output.id === sourceId);
      if (
        sourceId &&
        (!source ||
          resolveDisplayMirrorCompatibility(destination, source) !== "supported" ||
          !before.sourceIds.includes(sourceId))
      ) return;
      if (sourceId && !before.sourceIds.includes(sourceId)) return;
      return { ...before, configured: true, preferredSourceId: sourceId };
    });
    if (!result.committed) return null;
    return normalizeDisplayMirrorSetting(result.snapshot.val(), destination, outputs, profiles);
  } catch {
    return null;
  }
};

/** Remove a deleted output as both a destination and a source in one update. */
export const removeDisplayMirrorOutputReferences = async (
  db: Database | null | undefined,
  churchId: string | null | undefined,
  outputId: string,
  outputs: DisplayOutput[],
): Promise<boolean> => {
  const path = getChurchDataPath(churchId, "displayMirrorSettings");
  if (!db || !path) return false;
  try {
    const result = await runTransaction(ref(db, path), (current) => {
      if (!current || typeof current !== "object") return current;
      const next = { ...(current as Record<string, unknown>) };
      delete next[outputId];
      for (const output of outputs) {
        if (output.id === outputId) continue;
        const raw = next[output.id];
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        const record = raw as Record<string, unknown>;
        next[output.id] = {
          ...record,
          ...(Array.isArray(record.sourceIds)
            ? { sourceIds: record.sourceIds.filter((id) => id !== outputId) }
            : {}),
          ...(record.preferredSourceId === outputId ? { preferredSourceId: "" } : {}),
        };
      }
      return next;
    });
    return result.committed;
  } catch {
    return false;
  }
};

export const createExplicitEmptyMirrorSetting = () => emptySetting();

export const writeExplicitEmptyDisplayMirrorSetting = async (
  db: Database | null | undefined,
  churchId: string | null | undefined,
  outputId: string,
): Promise<boolean> => {
  const path = getChurchDataPath(churchId, "displayMirrorSettings");
  if (!db || !path) return false;
  try {
    const result = await runTransaction(ref(db, `${path}/${outputId}`), (current) =>
      current ?? emptySetting(),
    );
    return result.committed;
  } catch {
    return false;
  }
};
