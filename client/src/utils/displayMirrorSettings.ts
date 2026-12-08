import type { DisplayOutput } from "./displayOutputs";
import { isPushOutputType } from "./displayOutputs";
import {
  controllerOwnsOutput,
  type ControllerProfile,
} from "./controllerProfiles";
import { isSupportedDisplayMirrorTypePair } from "./displayMirrorCompatibility";

export type DisplayMirrorSetting = {
  /** False preserves a missing legacy record; true is an explicit saved choice. */
  configured: boolean;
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
  profiles: ControllerProfile[] = [],
  controllerId?: string,
  activeSourceId?: string,
): DisplayMirrorSetting => {
  const supported = outputs.filter(
    (source) =>
      source.id !== destination.id &&
      source.enabled &&
      isSupportedDisplayMirrorTypePair(destination.type, source.type),
  );
  if (!isRecord(raw) || raw.configured !== true) {
    // Before per-display mirror settings existed, only Aux controllers exposed
    // source previews, and only for compatible displays outside that
    // controller's assignments. Keep that default for legacy records. A
    // church can opt into same-controller or other-controller mirroring by
    // saving an explicit source list.
    const auxProfiles = profiles.filter(
      (profile) =>
        profile.enabled &&
        profile.type === "aux-presentation" &&
        controllerOwnsOutput(profile, destination.id),
    );
    const activeProfile = controllerId
      ? profiles.find((profile) => profile.id === controllerId)
      : undefined;
    const legacyProfiles = activeProfile
      ? activeProfile.enabled &&
        activeProfile.type === "aux-presentation" &&
        controllerOwnsOutput(activeProfile, destination.id)
        ? [activeProfile]
        : []
      : auxProfiles;
    // Do not automatically add newly supported cross-type sources to an old
    // church. Only an explicit saved configuration opts into them.
    const legacySourceIds = supported
      .filter((source) => source.type === destination.type)
      .filter((source) =>
        legacyProfiles.some(
          (profile) => !controllerOwnsOutput(profile, source.id),
        ),
      )
      .map((source) => source.id);
    const sourceId =
      (activeSourceId && legacySourceIds.includes(activeSourceId)
        ? activeSourceId
        : legacySourceIds[0]) ?? "";
    return {
      configured: false,
      sourceIds: sourceId ? [sourceId] : [],
      preferredSourceId: sourceId,
    };
  }
  const allowedIds = new Set(supported.map((source) => source.id));
  const validSourceIds = Array.isArray(raw.sourceIds)
    ? [...new Set(raw.sourceIds.filter((id): id is string => typeof id === "string" && allowedIds.has(id)))]
    : [];
  const preferredSourceId =
    typeof raw.preferredSourceId === "string" && validSourceIds.includes(raw.preferredSourceId)
      ? raw.preferredSourceId
      : "";
  const sourceId =
    (activeSourceId && validSourceIds.includes(activeSourceId)
      ? activeSourceId
      : preferredSourceId || validSourceIds[0]) ?? "";
  return {
    configured: true,
    sourceIds: sourceId ? [sourceId] : [],
    preferredSourceId: sourceId,
  };
};

export const normalizeDisplayMirrorSettings = (
  raw: unknown,
  outputs: DisplayOutput[],
  profiles: ControllerProfile[] = [],
): DisplayMirrorSettings => {
  const source = isRecord(raw) ? raw : {};
  return Object.fromEntries(
    outputs
      .filter((output) => isPushOutputType(output.type))
      .map((output) => [
        output.id,
        normalizeDisplayMirrorSetting(source[output.id], output, outputs, profiles),
      ]),
  );
};

export const isConfiguredMirrorSource = (
  settings: unknown,
  destination: DisplayOutput,
  sourceId: string,
  outputs: DisplayOutput[],
  profiles: ControllerProfile[] = [],
  controllerId?: string,
  activeSourceId?: string,
) => normalizeDisplayMirrorSetting(
  settings,
  destination,
  outputs,
  profiles,
  controllerId,
  activeSourceId ?? sourceId,
).sourceIds.includes(sourceId);
