import { type Database, ref, set, update } from "firebase/database";
import { DisplayOutput, serializeDisplayOutputs } from "./displayOutputs";
import { getChurchDataPath } from "./firebasePaths";

/**
 * Persist the display output registry for a church.
 *
 * Given the list the caller started from, this writes per-output keys and nulls
 * the ones that went away. A whole-node `set` made every edit last-writer-wins,
 * so two operators on the Displays tab would silently undo each other; keyed
 * writes narrow that to the same display being edited twice at once.
 *
 * Without `previous` it still writes whole, because it cannot tell a removal
 * from an absence and a partial write would strand a deleted display.
 *
 * Returns false instead of throwing so callers can surface a next step to the
 * operator rather than breaking the surface they are working on.
 */
/**
 * Serializes every registry write on this client, whoever makes it.
 *
 * The Displays panel had its own queue, so a write from elsewhere — the legacy
 * settings migration, for one — could interleave with an operator's edit and
 * land out of order. Keeping the queue here means a new caller is ordered by
 * construction rather than by remembering to opt in.
 */
let writeQueue: Promise<unknown> = Promise.resolve();

export const writeDisplayOutputs = (
  db: Database | null | undefined,
  churchId: string | null | undefined,
  outputs: DisplayOutput[],
  previous?: DisplayOutput[],
): Promise<boolean> => {
  const run = writeQueue
    .catch(() => undefined)
    .then(() => performWrite(db, churchId, outputs, previous));
  writeQueue = run.catch(() => undefined);
  return run;
};

const appendObjectFieldUpdates = (
  updates: Record<string, unknown>,
  prefix: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
) => {
  for (const [key, value] of Object.entries(after)) {
    if (JSON.stringify(before[key]) !== JSON.stringify(value)) {
      updates[`${prefix}/${key}`] = value;
    }
  }
  for (const key of Object.keys(before)) {
    if (!Object.prototype.hasOwnProperty.call(after, key)) {
      updates[`${prefix}/${key}`] = null;
    }
  }
};

const performWrite = async (
  db: Database | null | undefined,
  churchId: string | null | undefined,
  outputs: DisplayOutput[],
  previous?: DisplayOutput[],
): Promise<boolean> => {
  const path = getChurchDataPath(churchId, "displayOutputs");
  if (!db || !path) return false;
  try {
    const serialized = serializeDisplayOutputs(outputs);
    if (!previous) {
      await set(ref(db, path), serialized);
      return true;
    }

    const previousSerialized = serializeDisplayOutputs(previous) as Record<
      string,
      Record<string, unknown>
    >;
    const updates: Record<string, unknown> = {};
    for (const [id, value] of Object.entries(serialized)) {
      const before = previousSerialized[id];
      if (!before) {
        updates[id] = value;
        continue;
      }
      for (const [key, nextValue] of Object.entries(value)) {
        const previousValue = before[key];
        if (key === "settings" && nextValue && typeof nextValue === "object" && !Array.isArray(nextValue) &&
            previousValue && typeof previousValue === "object" && !Array.isArray(previousValue)) {
          appendObjectFieldUpdates(
            updates,
            `${id}/settings`,
            previousValue as Record<string, unknown>,
            nextValue as Record<string, unknown>,
          );
        } else if (JSON.stringify(previousValue) !== JSON.stringify(nextValue)) {
          updates[`${id}/${key}`] = nextValue;
        }
      }
      for (const key of Object.keys(before)) {
        if (!Object.prototype.hasOwnProperty.call(value, key)) updates[`${id}/${key}`] = null;
      }
    }
    const kept = new Set(Object.keys(serialized));
    for (const output of previous) {
      if (!kept.has(output.id)) updates[output.id] = null;
    }
    if (Object.keys(updates).length > 0) {
      await update(ref(db, path), updates);
    }
    return true;
  } catch {
    return false;
  }
};
