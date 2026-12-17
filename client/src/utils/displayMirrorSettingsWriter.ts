import { type Database, ref, runTransaction } from "firebase/database";
import type { DisplayOutput } from "./displayOutputs";
import { getChurchDataPath } from "./firebasePaths";
import type { DisplayMirrorSetting } from "./displayMirrorSettings";
import { resolveDisplayMirrorCompatibility } from "./displayMirrorCompatibility";

const emptySetting = (): DisplayMirrorSetting => ({
  configured: true,
  sourceIds: [],
  preferredSourceId: "",
});

/** Replace the saved mirror choice atomically; this never starts mirroring. */
export const writeDisplayMirrorSelection = async (
  db: Database | null | undefined,
  churchId: string | null | undefined,
  destination: DisplayOutput,
  sourceId: string,
  outputs: DisplayOutput[],
): Promise<DisplayMirrorSetting | null> => {
  const path = getChurchDataPath(churchId, "displayMirrorSettings");
  if (!db || !path) return null;
  try {
    const target = ref(db, `${path}/${destination.id}`);
    const result = await runTransaction(target, () => {
      if (sourceId) {
        const source = outputs.find((output) => output.id === sourceId);
        if (
          !source ||
          resolveDisplayMirrorCompatibility(destination, source) !== "supported"
        ) return;
      }
      return {
        configured: true,
        sourceIds: sourceId ? [sourceId] : [],
        preferredSourceId: sourceId,
      };
    });
    if (!result.committed) return null;
    return {
      configured: true,
      sourceIds: sourceId ? [sourceId] : [],
      preferredSourceId: sourceId,
    };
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
