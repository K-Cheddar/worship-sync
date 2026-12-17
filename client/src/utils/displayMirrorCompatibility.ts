import type { DisplayOutput } from "./displayOutputs";
import { isPushOutputType } from "./displayOutputs";

export type DisplayMirrorCompatibilityStatus =
  | "supported"
  | "missing-destination"
  | "missing-source"
  | "self"
  | "disabled-destination"
  | "disabled-source"
  | "unsupported-type";

const isRoomDisplayType = (type: DisplayOutput["type"]) =>
  type === "projector" || type === "monitor";

/**
 * Rendering profiles that share the same safe presentation contract.
 * Projector and Monitor use FullscreenPresentation and can resolve one
 * another's profile. Stream keeps its own transparent overlay-lane contract;
 * cross-profile Stream rendering is intentionally unavailable until those
 * lanes and media ownership can be followed end to end.
 */
export const isSupportedDisplayMirrorTypePair = (
  destinationType: DisplayOutput["type"],
  sourceType: DisplayOutput["type"],
): boolean =>
  isPushOutputType(destinationType) &&
  isPushOutputType(sourceType) &&
  ((isRoomDisplayType(destinationType) && isRoomDisplayType(sourceType)) ||
    (destinationType === "stream" && sourceType === "stream"));

/** Shared validation for requested and synchronized mirror relationships. */
export const resolveDisplayMirrorCompatibility = (
  destination: DisplayOutput | undefined,
  source: DisplayOutput | undefined,
): DisplayMirrorCompatibilityStatus => {
  if (!destination) return "missing-destination";
  if (!source) return "missing-source";
  if (destination.id === source.id) return "self";
  if (!destination.enabled) return "disabled-destination";
  if (!source.enabled) return "disabled-source";
  if (!isSupportedDisplayMirrorTypePair(destination.type, source.type)) {
    return "unsupported-type";
  }
  return "supported";
};
