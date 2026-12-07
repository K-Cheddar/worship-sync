import type { DisplayOutput } from "./displayOutputs";
import { isPushOutputType } from "./displayOutputs";

export type DisplayMirrorSetting = {
  /** True distinguishes an intentionally empty list from legacy absence. */
  configured: true;
  sourceIds: string[];
  preferredSourceId: string;
};

export type DisplayMirrorSettings = Record<string, DisplayMirrorSetting>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/**
 * Missing records retain the old same-type mirroring workflow. An explicit
 * configured record, including an empty sourceIds list, is authoritative.
 */
export const normalizeDisplayMirrorSetting = (
  raw: unknown,
  destination: DisplayOutput,
  outputs: DisplayOutput[],
): DisplayMirrorSetting => {
  const allowed = outputs.filter(
    (source) =>
      source.id !== destination.id &&
      source.enabled &&
      isPushOutputType(source.type) &&
      source.type === destination.type,
  );
  if (!isRecord(raw) || raw.configured !== true) {
    return {
      configured: true,
      sourceIds: allowed.map((source) => source.id),
      preferredSourceId: "",
    };
  }
  const allowedIds = new Set(allowed.map((source) => source.id));
  const sourceIds = Array.isArray(raw.sourceIds)
    ? [...new Set(raw.sourceIds.filter((id): id is string => typeof id === "string" && allowedIds.has(id)))]
    : [];
  const preferredSourceId =
    typeof raw.preferredSourceId === "string" && sourceIds.includes(raw.preferredSourceId)
      ? raw.preferredSourceId
      : "";
  return { configured: true, sourceIds, preferredSourceId };
};

export const normalizeDisplayMirrorSettings = (
  raw: unknown,
  outputs: DisplayOutput[],
): DisplayMirrorSettings => {
  const source = isRecord(raw) ? raw : {};
  return Object.fromEntries(
    outputs
      .filter((output) => isPushOutputType(output.type))
      .map((output) => [
        output.id,
        normalizeDisplayMirrorSetting(source[output.id], output, outputs),
      ]),
  );
};

export const isConfiguredMirrorSource = (
  settings: unknown,
  destination: DisplayOutput,
  sourceId: string,
  outputs: DisplayOutput[],
) => normalizeDisplayMirrorSetting(settings, destination, outputs).sourceIds.includes(sourceId);
