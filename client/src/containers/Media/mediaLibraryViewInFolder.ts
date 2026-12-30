import type { MediaType } from "../../types";
import type { ViewMediaInFolderReference } from "../../types/mediaReveal";
import { getLocalMediaOwnerDeviceId } from "./mediaLibraryLocalAvailability";

const isHttpUrl = (value: string | undefined): value is string =>
  Boolean(value && /^https?:\/\//i.test(value));

/** Prefer this device's registered file, then a cache entry for the cloud source. */
export const getViewMediaInFolderReference = (
  media: MediaType,
  deviceId: string,
  cacheMap: Record<string, string>,
): ViewMediaInFolderReference | undefined => {
  const localAsset =
    media.type === "image" ? media.localImage : media.localVideoFile;
  if (
    localAsset?.id &&
    deviceId &&
    getLocalMediaOwnerDeviceId(media) === deviceId
  ) {
    return { kind: "local-asset", assetId: localAsset.id };
  }

  const cachedSources = [
    media.background,
    media.localImage?.cloudUrl,
    media.localVideoFile?.cloudUrl,
    media.type === "video" && media.source === "mux" && media.muxPlaybackId
      ? `https://stream.mux.com/${media.muxPlaybackId}/highest.mp4`
      : undefined,
  ];
  const sourceUrl = cachedSources.find(
    (candidate): candidate is string =>
      isHttpUrl(candidate) && Boolean(cacheMap[candidate]),
  );
  return sourceUrl ? { kind: "cached-media", sourceUrl } : undefined;
};
