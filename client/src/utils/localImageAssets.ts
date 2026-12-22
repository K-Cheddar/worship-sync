import type {
  LocalAssetStoragePolicy,
  LocalImageAssetReference,
  ItemSlideType,
  Arrangment,
  DBItem,
  MediaType,
} from "../types";
import { normalizeItemSlides, normalizeSongForPersistence } from "./activeItemSlides";
import { getOrCreateDeviceId } from "./authStorage";
import { applyPouchAudit } from "./pouchAudit";
import { isLocalImageUploadJobRunnable } from "./localImageUploadScheduling";
import { isRecognizedImageFile } from "./mediaFileTypes";
import { isMediaLibraryV2 } from "./mediaDocUtils";
import { isPouchNotFoundError, loadSong, saveSong } from "./songPersistence";
import { allDocsByRangeBatched, isDatabaseSnapshotCurrent } from "./nativeDatabaseQueries";

const DB_NAME = "worshipsync-local-assets";
const DB_VERSION = 4;
const STORE_NAME = "images";
export const LOCAL_VIDEO_STORE_NAME = "videos";
export const THUMBNAIL_STORE_NAME = "imageThumbnails";
const UPLOAD_JOB_STORE_NAME = "uploadJobs";
const WORKSPACE_INDEX_NAME = "workspaceId";
const POLICY_KEY_PREFIX = "worshipsync_local_media_upload_policy_v2";
const LOCAL_IMAGE_URL_PREFIX = "local-image://";
const MAX_LOCAL_IMAGE_BYTES = 25 * 1024 * 1024;
const THUMBNAIL_MAX_WIDTH = 160;
const THUMBNAIL_MAX_HEIGHT = 90;
const THUMBNAIL_QUALITY = 0.78;
const normalizeCloudinaryUrl = (value: string) => {
  if (!value) return "";
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "res.cloudinary.com"
      ? url.toString()
      : "";
  } catch {
    return "";
  }
};

export type StoredLocalImage = {
  id: string;
  /** Added in v2. Legacy records without it are retained and never swept automatically. */
  workspaceId?: string;
  blob: Blob;
  fileName: string;
  contentType: string;
  size: number;
  width: number;
  height: number;
  createdAt: string;
};

export type StoredLocalImageThumbnail = {
  id: string;
  /** Browser storage keeps the original. Electron stores only this record. */
  blob?: Blob;
  width: number;
  height: number;
  createdAt: string;
  /** Present only when this shared thumbnail belongs to a local video file. */
  videoThumbnail?: {
    source: "generated" | "supplied";
    contentRevision: string;
    generatorVersion?: number;
  };
};

export type LocalImageUploadJobStatus =
  | "pending"
  | "uploading"
  | "failed"
  | "uploaded"
  | "complete"
  | "cancelled";

export type LocalImageUploadJob = {
  id: string;
  assetId: string;
  itemId: string;
  workspaceId: string;
  uploadPreset: string;
  mediaId: string;
  status: LocalImageUploadJobStatus;
  phase?: "queued" | "uploading" | "committing" | "finalizing" | "complete" | "failed" | "cancelled" | "stopping";
  progress?: number | null;
  cancelRequested?: boolean;
  attemptCount: number;
  nextAttemptAt: number;
  lastError?: string;
  lastErrorCode?: string;
  providerUploadId?: string;
  providerExpectedPublicId?: string;
  cloudMedia?: MediaType;
  /** Upload this image as a thumbnail on an existing local video-input row. */
  localVideoInputThumbnail?: {
    targetMediaId: string;
    targetSourceId?: string;
    previousAssetId?: string;
    previousCloudPublicId?: string;
    previousAssets?: Array<{
      assetId: string;
      cloudPublicId?: string;
      cloudCleanupComplete?: boolean;
      cloudCleanupScheduled?: boolean;
      localCleanupScheduled?: boolean;
    }>;
    previousLocalCleanupComplete?: boolean;
    previousLocalCleanupScheduled?: boolean;
    previousCloudCleanupComplete?: boolean;
    previousCloudCleanupScheduled?: boolean;
    staleLocalCleanupComplete?: boolean;
    staleCloudCleanupComplete?: boolean;
  };
  /**
   * Cloud-backed video thumbnails are staged before their Media write. Missing
   * state on older jobs means they already follow the normal upload lifecycle.
   */
  thumbnailReferenceState?: "staged" | "confirmed" | "abandoned";
  /** Separate from the upload lease so reconciliation never steals upload ownership. */
  thumbnailReferenceOwnerId?: string;
  thumbnailReferenceLeaseExpiresAt?: number;
  /** Delete an old image after a thumbnail is removed; never uploads its bytes. */
  cleanupOnly?: boolean;
  cleanupReady?: boolean;
  cleanupTargetMediaId?: string;
  cleanupCloudPublicId?: string;
  cleanupCloudComplete?: boolean;
  /** Cross-tab owner of the current processing attempt. */
  leaseOwnerId?: string;
  /** Epoch milliseconds after which another tab may recover this job. */
  leaseExpiresAt?: number;
  createdAt: string;
  updatedAt: string;
};

const isLegacyUnsignedCloudinaryOwnershipFailure = (
  job: LocalImageUploadJob,
) =>
  !job.providerUploadId &&
  Boolean(job.cloudMedia) &&
  (job.lastErrorCode === "CLOUDINARY_MEDIA_OWNERSHIP_MISMATCH" ||
    job.lastError === "The image was not uploaded to this church's media folder.");

export type LocalImageReferencePatch = {
  reference?: Partial<
    Pick<
      LocalImageAssetReference,
      | "ownerDeviceId"
      | "ownerLabel"
      | "contentRevision"
      | "fileName"
      | "contentType"
      | "storagePolicy"
      | "cloudUrl"
      | "cloudMediaId"
      | "cloudPublicId"
    >
  >;
  media?: Partial<Pick<MediaType, "name" | "format" | "width" | "height">>;
};

const LOCAL_IMAGE_CHANGE_EVENT = "worshipsync-local-image-change";
const LOCAL_IMAGE_THUMBNAIL_CHANGE_EVENT =
  "worshipsync-local-image-thumbnail-change";
const LOCAL_IMAGE_UPLOAD_JOB_CHANGE_EVENT =
  "worshipsync-local-image-upload-job-change";
const LOCAL_IMAGE_BROADCAST_CHANNEL = "worshipsync-local-image-assets-v1";
let localImageBroadcastChannel: BroadcastChannel | undefined;

const getLocalImageBroadcastChannel = () => {
  if (typeof BroadcastChannel === "undefined") return undefined;
  if (!localImageBroadcastChannel) {
    localImageBroadcastChannel = new BroadcastChannel(
      LOCAL_IMAGE_BROADCAST_CHANNEL,
    );
  }
  return localImageBroadcastChannel;
};

type LocalImageChangeKind = "asset" | "thumbnail" | "upload-job";

const getLocalImageChangeEvent = (kind: LocalImageChangeKind) => {
  if (kind === "asset") return LOCAL_IMAGE_CHANGE_EVENT;
  if (kind === "thumbnail") return LOCAL_IMAGE_THUMBNAIL_CHANGE_EVENT;
  return LOCAL_IMAGE_UPLOAD_JOB_CHANGE_EVENT;
};

const notifyLocalImageChange = (
  assetId: string,
  kind: LocalImageChangeKind,
) => {
  const eventName = getLocalImageChangeEvent(kind);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(eventName, { detail: { assetId } }));
  }
  getLocalImageBroadcastChannel()?.postMessage({ assetId, kind });
};

const subscribeLocalImageChangeKind = (
  kind: LocalImageChangeKind,
  listener: (assetId: string) => void,
) => {
  const eventName = getLocalImageChangeEvent(kind);
  const onLocalChange = (event: Event) => {
    const assetId = (event as CustomEvent<{ assetId?: unknown }>).detail
      ?.assetId;
    if (typeof assetId === "string" && assetId) listener(assetId);
  };
  const onBroadcastChange = (event: MessageEvent<unknown>) => {
    const data = event.data as {
      assetId?: unknown;
      kind?: unknown;
    } | null;
    if (data?.kind !== kind) return;
    const assetId = data.assetId;
    if (typeof assetId === "string" && assetId) listener(assetId);
  };
  window.addEventListener(eventName, onLocalChange);
  const channel = getLocalImageBroadcastChannel();
  channel?.addEventListener("message", onBroadcastChange);
  return () => {
    window.removeEventListener(eventName, onLocalChange);
    channel?.removeEventListener("message", onBroadcastChange);
  };
};

export const subscribeLocalImageChanges = (
  listener: (assetId: string) => void,
) => subscribeLocalImageChangeKind("asset", listener);

export const subscribeLocalImageThumbnailChanges = (
  listener: (assetId: string) => void,
) => subscribeLocalImageChangeKind("thumbnail", listener);

export const subscribeLocalImageUploadJobChanges = (
  listener: (assetId: string) => void,
) => subscribeLocalImageChangeKind("upload-job", listener);

export const openLocalAssetDb = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(
        new Error("Local image storage is not available in this browser."),
      );
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      const transaction = request.transaction;
      const imageStore = db.objectStoreNames.contains(STORE_NAME)
        ? transaction?.objectStore(STORE_NAME)
        : db.createObjectStore(STORE_NAME, { keyPath: "id" });
      if (imageStore && !imageStore.indexNames.contains(WORKSPACE_INDEX_NAME)) {
        imageStore.createIndex(WORKSPACE_INDEX_NAME, WORKSPACE_INDEX_NAME, {
          unique: false,
        });
      }
      if (!db.objectStoreNames.contains(UPLOAD_JOB_STORE_NAME)) {
        const jobStore = db.createObjectStore(UPLOAD_JOB_STORE_NAME, {
          keyPath: "id",
        });
        jobStore.createIndex(WORKSPACE_INDEX_NAME, WORKSPACE_INDEX_NAME, {
          unique: false,
        });
      }
      if (!db.objectStoreNames.contains(THUMBNAIL_STORE_NAME)) {
        db.createObjectStore(THUMBNAIL_STORE_NAME, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(LOCAL_VIDEO_STORE_NAME)) {
        const videoStore = db.createObjectStore(LOCAL_VIDEO_STORE_NAME, {
          keyPath: "id",
        });
        videoStore.createIndex(WORKSPACE_INDEX_NAME, WORKSPACE_INDEX_NAME, {
          unique: false,
        });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(
        request.error ?? new Error("Local image storage could not be opened."),
      );
    request.onblocked = () =>
      reject(new Error("Close other WorshipSync windows, then try again."));
  });

export const buildLocalImageUrl = (assetId: string) =>
  `${LOCAL_IMAGE_URL_PREFIX}${encodeURIComponent(assetId)}`;

export const isLocalImageUrl = (value: string | undefined) =>
  Boolean(value?.startsWith(LOCAL_IMAGE_URL_PREFIX));

export const parseLocalImageAssetId = (value: string | undefined) => {
  if (!isLocalImageUrl(value) || !value) return null;
  try {
    return decodeURIComponent(value.slice(LOCAL_IMAGE_URL_PREFIX.length));
  } catch {
    return value.slice(LOCAL_IMAGE_URL_PREFIX.length) || null;
  }
};

export const validateLocalImageFile = (file: File): string | null => {
  if (!isRecognizedImageFile(file)) {
    return "Choose a supported image file.";
  }
  if (file.size <= 0) return "Choose an image that is not empty.";
  if (!window.electronAPI && file.size > MAX_LOCAL_IMAGE_BYTES) {
    return "Choose an image smaller than 25 MB.";
  }
  return null;
};

export const readImageDimensions = (file: File) =>
  new Promise<{ width: number; height: number }>((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
        resolve({ width: image.naturalWidth, height: image.naturalHeight });
        return;
      }
      reject(new Error("The selected image has invalid dimensions."));
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("The selected image could not be read."));
    };
    image.src = url;
  });

export const getLocalAssetThumbnailDimensions = (
  width: number,
  height: number,
) => {
  const scale = Math.min(
    THUMBNAIL_MAX_WIDTH / width,
    THUMBNAIL_MAX_HEIGHT / height,
    1,
  );
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
};

export const encodeLocalAssetThumbnailBlob = async (
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
): Promise<{ blob: Blob; width: number; height: number } | undefined> => {
  if (
    typeof document === "undefined" ||
    sourceWidth <= 0 ||
    sourceHeight <= 0
  ) {
    return undefined;
  }
  const { width, height } = getLocalAssetThumbnailDimensions(
    sourceWidth,
    sourceHeight,
  );
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { alpha: true });
  if (!context) return undefined;
  context.drawImage(source, 0, 0, width, height);
  const blob = await new Promise<Blob | undefined>((resolve) => {
    canvas.toBlob(
      (value) => resolve(value ?? undefined),
      "image/webp",
      THUMBNAIL_QUALITY,
    );
  });
  if (!blob) return undefined;
  return { blob, width, height };
};

const createLocalImageThumbnail = async (
  image: StoredLocalImage,
): Promise<StoredLocalImageThumbnail | undefined> => {
  if (
    !image.blob ||
    typeof createImageBitmap !== "function" ||
    image.width <= 0 ||
    image.height <= 0
  ) {
    return undefined;
  }
  const bitmap = await createImageBitmap(image.blob);
  try {
    const encoded = await encodeLocalAssetThumbnailBlob(
      bitmap,
      image.width,
      image.height,
    );
    if (!encoded) return undefined;
    return { id: image.id, createdAt: image.createdAt, ...encoded };
  } finally {
    bitmap.close();
  }
};

export const saveLocalImageThumbnail = async (
  thumbnail: StoredLocalImageThumbnail,
) => {
  const db = await openLocalAssetDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(THUMBNAIL_STORE_NAME, "readwrite");
      transaction.objectStore(THUMBNAIL_STORE_NAME).put(thumbnail);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(
          transaction.error ??
            new Error("The local image thumbnail could not be saved."),
        );
      transaction.onabort = transaction.onerror;
    });
  } finally {
    db.close();
  }
  notifyLocalImageChange(thumbnail.id, "thumbnail");
};

/** Save a video still atomically with a check that its owning video still exists. */
export const saveLocalVideoThumbnail = async (
  thumbnail: StoredLocalImageThumbnail,
  expectedContentHash?: string,
  expectedContentRevision?: string,
  allowReplaceExisting = false,
) => {
  const db = await openLocalAssetDb();
  let saved = false;
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(
        [LOCAL_VIDEO_STORE_NAME, THUMBNAIL_STORE_NAME],
        "readwrite",
      );
      const videoRequest = transaction
        .objectStore(LOCAL_VIDEO_STORE_NAME)
        .get(thumbnail.id);
      videoRequest.onsuccess = () => {
        const video = videoRequest.result as
          | {
              contentHash?: string;
              contentRevision?: string;
              createdAt?: string;
              size?: number;
            }
          | undefined;
        if (!video || video.contentHash !== expectedContentHash) return;
        const contentRevision =
          video.contentHash ||
          video.contentRevision ||
          `${video.createdAt ?? "legacy"}:${video.size ?? 0}`;
        if (
          expectedContentRevision &&
          contentRevision !== expectedContentRevision
        ) {
          return;
        }
        const thumbnailStore = transaction.objectStore(THUMBNAIL_STORE_NAME);
        const existingRequest = thumbnailStore.get(thumbnail.id);
        existingRequest.onsuccess = () => {
          const existing = existingRequest.result as
            | StoredLocalImageThumbnail
            | undefined;
          if (existing) {
            const existingVideoThumbnail = existing.videoThumbnail;
            // Pre-provenance records may be user-supplied posters. Preserve
            // them, and never replace a current supplied poster with a frame.
            if (!existingVideoThumbnail) return;
            if (
              existingVideoThumbnail.source === "supplied" &&
              existingVideoThumbnail.contentRevision === contentRevision
            ) {
              return;
            }
            if (!allowReplaceExisting) return;
          }
          thumbnailStore.put(thumbnail);
          saved = true;
        };
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(
          transaction.error ??
            new Error("The local video thumbnail could not be saved."),
        );
      transaction.onabort = transaction.onerror;
    });
  } finally {
    db.close();
  }
  if (saved) notifyLocalImageChange(thumbnail.id, "thumbnail");
  return saved;
};

export const getLocalImageThumbnail = async (
  assetId: string,
): Promise<StoredLocalImageThumbnail | undefined> => {
  const db = await openLocalAssetDb();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(THUMBNAIL_STORE_NAME, "readonly");
      const request = transaction
        .objectStore(THUMBNAIL_STORE_NAME)
        .get(assetId);
      request.onsuccess = () =>
        resolve(request.result as StoredLocalImageThumbnail | undefined);
      request.onerror = () =>
        reject(
          request.error ??
            new Error("The local image thumbnail could not be read."),
        );
    });
  } finally {
    db.close();
  }
};

export const saveLocalImage = async (image: StoredLocalImage) => {
  const thumbnail = await createLocalImageThumbnail(image).catch(
    () => undefined,
  );
  const useElectronStore =
    Boolean(window.electronAPI?.importLocalAsset) && image.blob instanceof File;
  if (useElectronStore) {
    await window.electronAPI!.importLocalAsset(image.blob as File, {
      assetId: image.id,
      workspaceId: image.workspaceId,
      kind: "image",
      fileName: image.fileName,
      contentType: image.contentType,
      width: image.width,
      height: image.height,
    });
  }
  const storedImage = useElectronStore ? { ...image, blob: undefined } : image;
  const db = await openLocalAssetDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(
        [STORE_NAME, THUMBNAIL_STORE_NAME],
        "readwrite",
      );
      transaction.objectStore(STORE_NAME).put(storedImage);
      if (thumbnail) {
        transaction.objectStore(THUMBNAIL_STORE_NAME).put(thumbnail);
      } else {
        transaction.objectStore(THUMBNAIL_STORE_NAME).delete(image.id);
      }
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(
          transaction.error ??
            new Error("The image could not be saved locally."),
        );
      transaction.onabort = () =>
        reject(
          transaction.error ??
            new Error("The image could not be saved locally."),
        );
    });
    try {
      await navigator.storage?.persist?.();
    } catch {
      // Best effort. The durable IndexedDB copy is still valid without this hint.
    }
  } finally {
    db.close();
  }
  notifyLocalImageChange(image.id, "asset");
  notifyLocalImageChange(image.id, "thumbnail");
};

export const getLocalImage = async (
  assetId: string,
): Promise<StoredLocalImage | undefined> => {
  const db = await openLocalAssetDb();
  try {
    const stored = await new Promise<StoredLocalImage | undefined>(
      (resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, "readonly");
        const request = transaction.objectStore(STORE_NAME).get(assetId);
        request.onsuccess = () =>
          resolve(request.result as StoredLocalImage | undefined);
        request.onerror = () =>
          reject(
            request.error ?? new Error("The local image could not be read."),
          );
      },
    );
    if (!stored || stored.blob || !window.electronAPI?.getLocalAsset) {
      return stored;
    }
    const localAsset = await window.electronAPI.getLocalAsset(assetId);
    if (!localAsset) return undefined;
    const response = await fetch(localAsset.url, { cache: "no-store" });
    if (!response.ok) return undefined;
    return { ...stored, blob: await response.blob() };
  } finally {
    db.close();
  }
};

const pendingThumbnailBackfills = new Map<
  string,
  Promise<StoredLocalImageThumbnail | undefined>
>();
let thumbnailBackfillQueue: Promise<void> = Promise.resolve();

/**
 * Legacy assets do not have the v3 thumbnail record. Generate at most one at a
 * time so an unvirtualized outline can never decode every original in parallel.
 */
export const getOrCreateLocalImageThumbnail = async (assetId: string) => {
  const existing = await getLocalImageThumbnail(assetId);
  if (existing) return existing;
  const pending = pendingThumbnailBackfills.get(assetId);
  if (pending) return pending;

  let resolveBackfill:
    | ((value: StoredLocalImageThumbnail | undefined) => void)
    | undefined;
  const backfill = new Promise<StoredLocalImageThumbnail | undefined>(
    (resolve) => {
      resolveBackfill = resolve;
    },
  );
  pendingThumbnailBackfills.set(assetId, backfill);
  thumbnailBackfillQueue = thumbnailBackfillQueue
    .catch(() => undefined)
    .then(async () => {
      try {
        const current = await getLocalImageThumbnail(assetId);
        if (current) {
          resolveBackfill?.(current);
          return;
        }
        const image = await getLocalImage(assetId);
        const thumbnail = image
          ? await createLocalImageThumbnail(image).catch(() => undefined)
          : undefined;
        if (thumbnail) await saveLocalImageThumbnail(thumbnail);
        resolveBackfill?.(thumbnail);
      } catch {
        resolveBackfill?.(undefined);
      } finally {
        pendingThumbnailBackfills.delete(assetId);
      }
    });
  return backfill;
};

export const deleteLocalImage = async (assetId: string) => {
  if (window.electronAPI?.deleteLocalAsset) {
    await window.electronAPI.deleteLocalAsset(assetId);
  }
  const db = await openLocalAssetDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(
        [STORE_NAME, THUMBNAIL_STORE_NAME, UPLOAD_JOB_STORE_NAME],
        "readwrite",
      );
      transaction.objectStore(STORE_NAME).delete(assetId);
      transaction.objectStore(THUMBNAIL_STORE_NAME).delete(assetId);
      transaction.objectStore(UPLOAD_JOB_STORE_NAME).delete(assetId);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(
          transaction.error ??
            new Error("The local image could not be removed."),
        );
      transaction.onabort = transaction.onerror;
    });
  } finally {
    db.close();
  }
  notifyLocalImageChange(assetId, "asset");
  notifyLocalImageChange(assetId, "thumbnail");
  notifyLocalImageChange(assetId, "upload-job");
};

const getAllFromIndex = <T>(
  store: IDBObjectStore,
  workspaceId: string,
): Promise<T[]> =>
  new Promise((resolve, reject) => {
    const request = store.index(WORKSPACE_INDEX_NAME).getAll(workspaceId);
    request.onsuccess = () => resolve(request.result as T[]);
    request.onerror = () =>
      reject(
        request.error ?? new Error("Local image storage could not be read."),
      );
  });

export const listLocalImagesForWorkspace = async (workspaceId: string) => {
  const db = await openLocalAssetDb();
  try {
    const transaction = db.transaction(STORE_NAME, "readonly");
    return await getAllFromIndex<StoredLocalImage>(
      transaction.objectStore(STORE_NAME),
      workspaceId,
    );
  } finally {
    db.close();
  }
};

export const putLocalImageUploadJob = async (job: LocalImageUploadJob) => {
  const db = await openLocalAssetDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(UPLOAD_JOB_STORE_NAME, "readwrite");
      transaction.objectStore(UPLOAD_JOB_STORE_NAME).put(job);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(
          transaction.error ??
            new Error("The image upload could not be queued."),
        );
      transaction.onabort = transaction.onerror;
    });
  } finally {
    db.close();
  }
  notifyLocalImageChange(job.assetId, "upload-job");
};

export const getLocalImageUploadJob = async (
  assetId: string,
): Promise<LocalImageUploadJob | undefined> => {
  const db = await openLocalAssetDb();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(UPLOAD_JOB_STORE_NAME, "readonly");
      const request = transaction
        .objectStore(UPLOAD_JOB_STORE_NAME)
        .get(assetId);
      request.onsuccess = () =>
        resolve(request.result as LocalImageUploadJob | undefined);
      request.onerror = () =>
        reject(
          request.error ?? new Error("The image upload could not be read."),
        );
    });
  } finally {
    db.close();
  }
};

const mutateLocalImageUploadJob = async (
  assetId: string,
  mutation: (
    current: LocalImageUploadJob | undefined,
  ) => LocalImageUploadJob | undefined,
) => {
  const db = await openLocalAssetDb();
  let result: LocalImageUploadJob | undefined;
  let changed = false;
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(UPLOAD_JOB_STORE_NAME, "readwrite");
      const store = transaction.objectStore(UPLOAD_JOB_STORE_NAME);
      const request = store.get(assetId);
      request.onsuccess = () => {
        const current = request.result as LocalImageUploadJob | undefined;
        result = mutation(current);
        if (!result || result === current) return;
        store.put(result);
        changed = true;
      };
      request.onerror = () =>
        reject(request.error ?? new Error("The upload job could not be read."));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(
          transaction.error ??
            new Error("The upload job could not be updated."),
        );
      transaction.onabort = transaction.onerror;
    });
  } finally {
    db.close();
  }
  if (changed) notifyLocalImageChange(assetId, "upload-job");
  return result;
};

/** Stage cleanup only when no upload/reconciliation work still owns this asset. */
export const stageLocalImageUploadCleanupJobAtomically = async (
  candidate: LocalImageUploadJob,
  now: number,
) => {
  let previous: LocalImageUploadJob | undefined;
  let staged = false;
  const job = await mutateLocalImageUploadJob(candidate.assetId, (current) => {
    if (
      current &&
      current.status !== "complete" &&
      current.status !== "cancelled"
    ) {
      return current;
    }
    previous = current;
    staged = true;
    return {
      ...candidate,
      createdAt: current?.createdAt ?? candidate.createdAt,
      updatedAt: new Date(now).toISOString(),
    };
  });
  return staged && job ? { job, previous } : undefined;
};

/** Activate a staged cleanup only while the exact staged snapshot still owns the job. */
export const activateStagedLocalImageUploadCleanupJobAtomically = async (
  staged: LocalImageUploadJob,
  now: number,
) =>
  mutateLocalImageUploadJob(staged.assetId, (current) => {
    if (
      !current ||
      current.updatedAt !== staged.updatedAt ||
      !current.cleanupOnly ||
      current.cleanupReady !== false ||
      current.cleanupTargetMediaId !== staged.cleanupTargetMediaId ||
      current.cleanupCloudPublicId !== staged.cleanupCloudPublicId
    ) return current;
    return {
      ...current,
      status: "pending",
      phase: "queued",
      cleanupReady: true,
      nextAttemptAt: 0,
      updatedAt: new Date(now).toISOString(),
    };
  });

/** Queue a Cloudinary image cleanup for the upload manager's authoritative reference checks. */
export const enqueueLocalImageCloudCleanup = async ({
  mediaId,
  workspaceId,
  cloudPublicId,
}: {
  mediaId: string;
  workspaceId: string;
  cloudPublicId: string;
}) => {
  const existingJobs = await listLocalImageUploadJobs(workspaceId);
  const existing = existingJobs.find((job) =>
    job.cleanupOnly &&
    job.workspaceId === workspaceId &&
    job.cleanupCloudPublicId === cloudPublicId &&
    job.status !== "complete" &&
    job.status !== "cancelled"
  );
  if (existing) return existing;

  const assetId = `thumbnail-cloud-cleanup-${encodeURIComponent(JSON.stringify([workspaceId, cloudPublicId]))}`;
  const now = new Date().toISOString();
  const candidate: LocalImageUploadJob = {
    id: assetId,
    assetId,
    itemId: "",
    workspaceId,
    uploadPreset: "bpqu4ma5",
    mediaId: assetId,
    status: "pending",
    phase: "queued",
    progress: null,
    cancelRequested: false,
    attemptCount: 0,
    nextAttemptAt: 0,
    cleanupOnly: true,
    cleanupReady: true,
    cleanupTargetMediaId: mediaId,
    cleanupCloudPublicId: cloudPublicId,
    cleanupCloudComplete: false,
    createdAt: now,
    updatedAt: now,
  };
  const staged = await stageLocalImageUploadCleanupJobAtomically(candidate, Date.now());
  if (!staged) {
    const current = await getLocalImageUploadJob(assetId);
    if (
      current?.cleanupOnly &&
      current.workspaceId === workspaceId &&
      current.cleanupCloudPublicId === cloudPublicId &&
      current.status !== "complete" &&
      current.status !== "cancelled"
    ) return current;
    throw new Error("The Cloudinary thumbnail cleanup could not be queued.");
  }
  return staged.job;
};

export const LOCAL_IMAGE_CLOUD_CLEANUP_COMPLETE_EVENT =
  "worshipsync:local-image-cloud-cleanup-complete";

export const notifyLocalImageCloudCleanupComplete = (workspaceId: string) => {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(LOCAL_IMAGE_CLOUD_CLEANUP_COMPLETE_EVENT, {
    detail: { workspaceId },
  }));
};

/** Restore or discard a staged cleanup only while that exact staged job still owns the slot. */
export const restoreStagedLocalImageUploadCleanupJob = async (
  staged: LocalImageUploadJob,
  previous?: LocalImageUploadJob,
) => {
  const db = await openLocalAssetDb();
  let restored = false;
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(UPLOAD_JOB_STORE_NAME, "readwrite");
      const store = transaction.objectStore(UPLOAD_JOB_STORE_NAME);
      const request = store.get(staged.assetId);
      request.onsuccess = () => {
        const current = request.result as LocalImageUploadJob | undefined;
        if (
          !current ||
          current.updatedAt !== staged.updatedAt ||
          !current.cleanupOnly ||
          current.cleanupReady !== false ||
          current.cleanupTargetMediaId !== staged.cleanupTargetMediaId ||
          current.cleanupCloudPublicId !== staged.cleanupCloudPublicId
        ) return;
        if (previous) store.put(previous);
        else store.delete(staged.assetId);
        restored = true;
      };
      request.onerror = () =>
        reject(request.error ?? new Error("The upload job could not be read."));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(transaction.error ?? new Error("The upload job could not be restored."));
      transaction.onabort = transaction.onerror;
    });
  } finally {
    db.close();
  }
  if (restored) notifyLocalImageChange(staged.assetId, "upload-job");
  return restored;
};

export const enqueueLocalImageUploadJobAtomically = async (
  candidate: LocalImageUploadJob,
  now: number,
) =>
  mutateLocalImageUploadJob(candidate.assetId, (current) => {
    if (current?.leaseOwnerId && (current.leaseExpiresAt ?? 0) > now) {
      return current;
    }
    if (
      current?.workspaceId !== undefined &&
      current.workspaceId !== candidate.workspaceId
    ) return current;
    if (current?.status === "complete") return current;
    if (current?.cleanupOnly || current?.cancelRequested) return current;
    if (current?.status === "failed" && isLegacyUnsignedCloudinaryOwnershipFailure(current)) {
      return current;
    }
    return {
      ...candidate,
      ...(current ?? {}),
      id: candidate.id,
      assetId: candidate.assetId,
      itemId: current?.providerUploadId || current?.cloudMedia
        ? current.itemId
        : candidate.itemId,
      workspaceId: current?.workspaceId ?? candidate.workspaceId,
      mediaId: current?.providerUploadId || current?.cloudMedia
        ? current.mediaId
        : candidate.mediaId,
      localVideoInputThumbnail: mergeThumbnailUploadMetadata(
        current?.localVideoInputThumbnail,
        candidate.localVideoInputThumbnail,
      ),
      ...(current?.providerUploadId ? { providerUploadId: current.providerUploadId } : {}),
      ...(current?.providerExpectedPublicId
        ? { providerExpectedPublicId: current.providerExpectedPublicId }
        : {}),
      status: current?.cloudMedia ? "uploaded" : "pending",
      phase: current?.cloudMedia ? "committing" : "queued",
      progress: current?.cloudMedia ? 90 : 0,
      attemptCount: current?.attemptCount ?? candidate.attemptCount,
      nextAttemptAt: 0,
      lastError: undefined,
      cancelRequested: current?.cancelRequested ?? false,
      cloudMedia: current?.cloudMedia,
      createdAt: current?.createdAt ?? candidate.createdAt,
    };
  });

const mergeThumbnailUploadMetadata = (
  current: LocalImageUploadJob["localVideoInputThumbnail"],
  candidate: LocalImageUploadJob["localVideoInputThumbnail"],
) => {
  if (!current) return candidate;
  if (!candidate) return current;
  const previousAssets = new Map<string, NonNullable<typeof candidate.previousAssets>[number]>();
  for (const previous of current.previousAssets ?? []) previousAssets.set(previous.assetId, previous);
  for (const previous of candidate.previousAssets ?? []) {
    const existing = previousAssets.get(previous.assetId);
    previousAssets.set(previous.assetId, {
      ...existing,
      ...previous,
      cloudCleanupComplete: existing?.cloudCleanupComplete || previous.cloudCleanupComplete,
      cloudCleanupScheduled: existing?.cloudCleanupScheduled || previous.cloudCleanupScheduled,
      localCleanupScheduled: existing?.localCleanupScheduled || previous.localCleanupScheduled,
    });
  }
  return {
    ...current,
    ...candidate,
    previousAssets: previousAssets.size ? [...previousAssets.values()] : undefined,
    previousLocalCleanupComplete:
      current.previousLocalCleanupComplete || candidate.previousLocalCleanupComplete,
    previousLocalCleanupScheduled:
      current.previousLocalCleanupScheduled || candidate.previousLocalCleanupScheduled,
    previousCloudCleanupComplete:
      current.previousCloudCleanupComplete || candidate.previousCloudCleanupComplete,
    previousCloudCleanupScheduled:
      current.previousCloudCleanupScheduled || candidate.previousCloudCleanupScheduled,
    staleLocalCleanupComplete:
      current.staleLocalCleanupComplete || candidate.staleLocalCleanupComplete,
    staleCloudCleanupComplete:
      current.staleCloudCleanupComplete || candidate.staleCloudCleanupComplete,
  };
};

/** Persist a non-runnable thumbnail upload intent before its Media reference is written. */
export const stageLocalVideoInputThumbnailUploadJobAtomically = async (
  candidate: LocalImageUploadJob,
  now: number,
  ownerId: string,
  leaseDurationMs: number,
) =>
  mutateLocalImageUploadJob(candidate.assetId, (current) => {
    if (
      current &&
      (current.workspaceId !== candidate.workspaceId ||
        current.cleanupOnly ||
        current.status === "complete" ||
        current.status === "cancelled" ||
        current.cancelRequested ||
        current.thumbnailReferenceState === "confirmed" ||
        (current.leaseOwnerId && (current.leaseExpiresAt ?? 0) > now) ||
        (current.thumbnailReferenceOwnerId &&
          (current.thumbnailReferenceLeaseExpiresAt ?? 0) > now))
    ) {
      return current;
    }

    const next: LocalImageUploadJob = {
      ...(current ?? candidate),
      ...candidate,
      // An existing job owns its upload identity, leases, provider result, and
      // cleanup checkpoints. Staging only adds the pending Media-reference gate.
      ...(current ?? {}),
      id: candidate.id,
      assetId: candidate.assetId,
      localVideoInputThumbnail: mergeThumbnailUploadMetadata(
        current?.localVideoInputThumbnail,
        candidate.localVideoInputThumbnail,
      ),
      thumbnailReferenceState: "staged",
      thumbnailReferenceOwnerId: ownerId,
      thumbnailReferenceLeaseExpiresAt: now + leaseDurationMs,
      updatedAt: new Date(now).toISOString(),
    };
    return next;
  });

/** Extend the save attempt's reference lease while its PouchDB write is active. */
export const renewStagedLocalVideoThumbnailReferenceLease = async (
  assetId: string,
  ownerId: string,
  now: number,
  leaseDurationMs: number,
) =>
  mutateLocalImageUploadJob(assetId, (current) => {
    if (
      !current ||
      current.thumbnailReferenceState !== "staged" ||
      current.thumbnailReferenceOwnerId !== ownerId
    ) return current;
    return {
      ...current,
      thumbnailReferenceLeaseExpiresAt: now + leaseDurationMs,
      updatedAt: new Date(now).toISOString(),
    };
  });

/** Claim an expired staged reference for one upload-manager reconciliation pass. */
export const claimStagedLocalVideoThumbnailReference = async ({
  assetId,
  ownerId,
  now,
  leaseDurationMs,
}: {
  assetId: string;
  ownerId: string;
  now: number;
  leaseDurationMs: number;
}) =>
  mutateLocalImageUploadJob(assetId, (current) => {
    if (
      !current ||
      current.thumbnailReferenceState !== "staged" ||
      current.nextAttemptAt > now ||
      (current.leaseOwnerId && (current.leaseExpiresAt ?? 0) > now) ||
      (current.thumbnailReferenceOwnerId &&
        (current.thumbnailReferenceLeaseExpiresAt ?? 0) > now)
    ) return undefined;
    return {
      ...current,
      thumbnailReferenceOwnerId: ownerId,
      thumbnailReferenceLeaseExpiresAt: now + leaseDurationMs,
      updatedAt: new Date(now).toISOString(),
    };
  });

/** Complete or defer a claimed reference check without replacing upload checkpoints. */
export const finishStagedLocalVideoThumbnailReferenceCheck = async ({
  assetId,
  ownerId,
  result,
  now,
  retryAt = 0,
  lastError,
}: {
  assetId: string;
  ownerId: string;
  result: "confirmed" | "abandoned" | "retry";
  now: number;
  retryAt?: number;
  lastError?: string;
}) =>
  mutateLocalImageUploadJob(assetId, (current) => {
    if (
      !current ||
      current.thumbnailReferenceState !== "staged" ||
      current.thumbnailReferenceOwnerId !== ownerId
    ) return current;
    const next: LocalImageUploadJob = { ...current };
    delete next.thumbnailReferenceOwnerId;
    delete next.thumbnailReferenceLeaseExpiresAt;
    if (result === "retry") {
      next.nextAttemptAt = retryAt;
      next.lastError = lastError;
    } else {
      next.thumbnailReferenceState = result;
      next.nextAttemptAt = 0;
      if (!current.cancelRequested && !current.cleanupOnly) {
        next.status = current.cloudMedia ? "uploaded" : "pending";
        next.phase = current.cloudMedia ? "finalizing" : "queued";
        next.progress = current.cloudMedia ? 95 : 0;
        next.lastError = undefined;
      }
    }
    next.updatedAt = new Date(now).toISOString();
    return next;
  });

/** Recover an upload intent after its staged job was removed by a late reference cleanup. */
export const restoreCommittedLocalVideoThumbnailUploadJobAtomically = async (
  candidate: LocalImageUploadJob,
  now: number,
) =>
  mutateLocalImageUploadJob(candidate.assetId, (current) => {
    if (current) {
      if (
        !current.localVideoInputThumbnail ||
        current.localVideoInputThumbnail.targetMediaId !==
          candidate.localVideoInputThumbnail?.targetMediaId ||
        current.localVideoInputThumbnail.targetSourceId !==
          candidate.localVideoInputThumbnail?.targetSourceId ||
        current.cleanupOnly ||
        current.status === "complete" ||
        (current.leaseOwnerId && (current.leaseExpiresAt ?? 0) > now) ||
        (current.thumbnailReferenceOwnerId &&
          (current.thumbnailReferenceLeaseExpiresAt ?? 0) > now)
      ) return current;
      if (current.thumbnailReferenceState === "confirmed") return current;

      const next: LocalImageUploadJob = {
        ...current,
        localVideoInputThumbnail: mergeThumbnailUploadMetadata(
          current.localVideoInputThumbnail,
          candidate.localVideoInputThumbnail,
        ),
        thumbnailReferenceState: "confirmed",
        status: current.cloudMedia ? "uploaded" : "pending",
        phase: current.cloudMedia ? "finalizing" : "queued",
        progress: current.cloudMedia ? 95 : 0,
        cancelRequested: false,
        nextAttemptAt: 0,
        lastError: undefined,
        updatedAt: new Date(now).toISOString(),
      };
      delete next.thumbnailReferenceOwnerId;
      delete next.thumbnailReferenceLeaseExpiresAt;
      delete next.leaseOwnerId;
      delete next.leaseExpiresAt;
      return next;
    }

    const restored: LocalImageUploadJob = {
      ...candidate,
      thumbnailReferenceState: "confirmed",
      status: candidate.cloudMedia ? "uploaded" : "pending",
      phase: candidate.cloudMedia ? "finalizing" : "queued",
      progress: candidate.cloudMedia ? 95 : 0,
      cancelRequested: false,
      nextAttemptAt: 0,
      lastError: undefined,
      updatedAt: new Date(now).toISOString(),
    };
    delete restored.thumbnailReferenceOwnerId;
    delete restored.thumbnailReferenceLeaseExpiresAt;
    delete restored.leaseOwnerId;
    delete restored.leaseExpiresAt;
    return restored;
  });

export const retryLocalImageUploadJobAtomically = async (
  assetId: string,
  now: number,
) =>
  mutateLocalImageUploadJob(assetId, (current) => {
    if (!current) return undefined;
    if (current.leaseOwnerId && (current.leaseExpiresAt ?? 0) > now) {
      return current;
    }
    const isLegacyOwnershipMismatch =
      isLegacyUnsignedCloudinaryOwnershipFailure(current);
    const next: LocalImageUploadJob = {
      ...current,
      status: current.cloudMedia && !isLegacyOwnershipMismatch ? "uploaded" : "pending",
      phase: current.cloudMedia && !isLegacyOwnershipMismatch ? "committing" : "queued",
      progress: current.cloudMedia && !isLegacyOwnershipMismatch ? 90 : 0,
      nextAttemptAt: 0,
      lastError: undefined,
      lastErrorCode: undefined,
      cancelRequested: false,
      updatedAt: new Date(now).toISOString(),
    };
    if (isLegacyOwnershipMismatch) delete next.cloudMedia;
    if (isLegacyOwnershipMismatch) delete next.providerExpectedPublicId;
    delete next.leaseOwnerId;
    delete next.leaseExpiresAt;
    return next;
  });

export const requestLocalImageUploadCancellationAtomically = (
  assetId: string,
  now: number,
) =>
  mutateLocalImageUploadJob(assetId, (current) => {
    if (!current || current.status === "complete" || current.status === "cancelled") {
      return current;
    }
    const leaseIsActive = Boolean(
      current.leaseOwnerId && (current.leaseExpiresAt ?? 0) > now,
    );
    const next: LocalImageUploadJob = {
      ...current,
      ...(leaseIsActive ? {} : { status: "pending" as const }),
      phase: "stopping",
      progress: null,
      cancelRequested: true,
      nextAttemptAt: 0,
      updatedAt: new Date(now).toISOString(),
    };
    if (!leaseIsActive) {
      delete next.leaseOwnerId;
      delete next.leaseExpiresAt;
    }
    return next;
  });

type LeasedLocalImageUploadJobPatch = Partial<
  Pick<
    LocalImageUploadJob,
    | "status"
    | "phase"
    | "progress"
    | "cancelRequested"
    | "attemptCount"
    | "nextAttemptAt"
    | "lastError"
    | "lastErrorCode"
    | "localVideoInputThumbnail"
    | "cleanupOnly"
    | "cleanupReady"
    | "cleanupTargetMediaId"
    | "cleanupCloudPublicId"
    | "cleanupCloudComplete"
    | "thumbnailReferenceState"
  > & {
    cloudMedia?: MediaType | null;
    providerUploadId?: string | null;
    providerExpectedPublicId?: string | null;
  }>;

export const updateLeasedLocalImageUploadJob = async ({
  assetId,
  leaseOwnerId,
  patch,
  now,
  leaseDurationMs,
}: {
  assetId: string;
  leaseOwnerId: string;
  patch: LeasedLocalImageUploadJobPatch;
  now: number;
  leaseDurationMs: number;
}) =>
  mutateLocalImageUploadJob(assetId, (current) => {
    if (!current || current.leaseOwnerId !== leaseOwnerId) return undefined;
    const {
      cloudMedia,
      providerUploadId,
      providerExpectedPublicId,
      ...fields
    } = patch;
    const next: LocalImageUploadJob = {
      ...current,
      ...fields,
      leaseOwnerId,
      leaseExpiresAt: now + leaseDurationMs,
      updatedAt: new Date(now).toISOString(),
    };
    if (cloudMedia === null) delete next.cloudMedia;
    else if (cloudMedia) next.cloudMedia = cloudMedia;
    if (providerUploadId === null) delete next.providerUploadId;
    else if (providerUploadId) next.providerUploadId = providerUploadId;
    if (providerExpectedPublicId === null) delete next.providerExpectedPublicId;
    else if (providerExpectedPublicId) next.providerExpectedPublicId = providerExpectedPublicId;
    return next;
  });

/**
 * Atomically claim a durable upload job. IndexedDB serializes read-write
 * transactions for this store, so concurrent controller tabs cannot both win.
 */
export const finishLocalImageUploadCancellationAtomically = (
  assetId: string,
  now: number,
) =>
  mutateLocalImageUploadJob(assetId, (current) => {
    if (!current || !current.cancelRequested) return current;
    if (current.leaseOwnerId && (current.leaseExpiresAt ?? 0) > now) return current;
    const next: LocalImageUploadJob = {
      ...current,
      status: "cancelled",
      phase: "cancelled",
      progress: null,
      cancelRequested: true,
      nextAttemptAt: 0,
      lastError: undefined,
      updatedAt: new Date(now).toISOString(),
    };
    delete next.cloudMedia;
    delete next.providerUploadId;
    delete next.providerExpectedPublicId;
    delete next.leaseOwnerId;
    delete next.leaseExpiresAt;
    return next;
  });

export const claimLocalImageUploadJob = async ({
  assetId,
  leaseOwnerId,
  now,
  leaseDurationMs,
}: {
  assetId: string;
  leaseOwnerId: string;
  now: number;
  leaseDurationMs: number;
}): Promise<LocalImageUploadJob | undefined> => {
  const db = await openLocalAssetDb();
  let claimed: LocalImageUploadJob | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(UPLOAD_JOB_STORE_NAME, "readwrite");
      const store = transaction.objectStore(UPLOAD_JOB_STORE_NAME);
      const request = store.get(assetId);
      request.onsuccess = () => {
        const current = request.result as LocalImageUploadJob | undefined;
        if (!current || !isLocalImageUploadJobRunnable(current, now)) return;
        claimed = {
          ...current,
          leaseOwnerId,
          leaseExpiresAt: now + leaseDurationMs,
          updatedAt: new Date(now).toISOString(),
        };
        store.put(claimed);
      };
      request.onerror = () =>
        reject(
          request.error ?? new Error("The upload job could not be claimed."),
        );
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(
          transaction.error ??
            new Error("The upload job could not be claimed."),
        );
      transaction.onabort = transaction.onerror;
    });
  } finally {
    db.close();
  }
  return claimed;
};

export const renewLocalImageUploadJobLease = async ({
  assetId,
  leaseOwnerId,
  now,
  leaseDurationMs,
}: {
  assetId: string;
  leaseOwnerId: string;
  now: number;
  leaseDurationMs: number;
}) => {
  const db = await openLocalAssetDb();
  let renewed = false;
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(UPLOAD_JOB_STORE_NAME, "readwrite");
      const store = transaction.objectStore(UPLOAD_JOB_STORE_NAME);
      const request = store.get(assetId);
      request.onsuccess = () => {
        const current = request.result as LocalImageUploadJob | undefined;
        if (!current || current.leaseOwnerId !== leaseOwnerId) return;
        store.put({
          ...current,
          leaseExpiresAt: now + leaseDurationMs,
          updatedAt: new Date(now).toISOString(),
        });
        renewed = true;
      };
      request.onerror = () =>
        reject(
          request.error ?? new Error("The upload lease could not be renewed."),
        );
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(
          transaction.error ??
            new Error("The upload lease could not be renewed."),
        );
      transaction.onabort = transaction.onerror;
    });
  } finally {
    db.close();
  }
  return renewed;
};

export const releaseLocalImageUploadJobLease = async (
  assetId: string,
  leaseOwnerId: string,
) => {
  const db = await openLocalAssetDb();
  let released = false;
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(UPLOAD_JOB_STORE_NAME, "readwrite");
      const store = transaction.objectStore(UPLOAD_JOB_STORE_NAME);
      const request = store.get(assetId);
      request.onsuccess = () => {
        const current = request.result as LocalImageUploadJob | undefined;
        if (!current || current.leaseOwnerId !== leaseOwnerId) return;
        const next = { ...current };
        delete next.leaseOwnerId;
        delete next.leaseExpiresAt;
        next.updatedAt = new Date().toISOString();
        store.put(next);
        released = true;
      };
      request.onerror = () =>
        reject(
          request.error ?? new Error("The upload lease could not be released."),
        );
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(
          transaction.error ??
            new Error("The upload lease could not be released."),
        );
      transaction.onabort = transaction.onerror;
    });
  } finally {
    db.close();
  }
  if (released) notifyLocalImageChange(assetId, "upload-job");
  return released;
};

export const listLocalImageUploadJobs = async (workspaceId: string) => {
  const db = await openLocalAssetDb();
  try {
    const transaction = db.transaction(UPLOAD_JOB_STORE_NAME, "readonly");
    return await getAllFromIndex<LocalImageUploadJob>(
      transaction.objectStore(UPLOAD_JOB_STORE_NAME),
      workspaceId,
    );
  } finally {
    db.close();
  }
};

export const deleteLocalImageUploadJob = async (assetId: string) => {
  const db = await openLocalAssetDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(UPLOAD_JOB_STORE_NAME, "readwrite");
      transaction.objectStore(UPLOAD_JOB_STORE_NAME).delete(assetId);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(
          transaction.error ??
            new Error("The image upload could not be removed."),
        );
      transaction.onabort = transaction.onerror;
    });
  } finally {
    db.close();
  }
  notifyLocalImageChange(assetId, "upload-job");
};

const getPolicyStorageKey = (deviceId: string) =>
  `${POLICY_KEY_PREFIX}:${encodeURIComponent(deviceId.trim() || "default")}`;

const resolvePolicyDeviceId = (deviceId?: string) =>
  deviceId?.trim() || getOrCreateDeviceId();

/** Default is cloud upload; per-device preference is saved when the operator changes it. */
export const getRememberedLocalImagePolicy = (
  deviceId?: string,
): LocalAssetStoragePolicy => {
  if (typeof window === "undefined") return "local-and-cloud";
  try {
    const value = localStorage.getItem(
      getPolicyStorageKey(resolvePolicyDeviceId(deviceId)),
    );
    return value === "local-only" ? value : "local-and-cloud";
  } catch {
    return "local-and-cloud";
  }
};

export const rememberLocalImagePolicy = (
  policy: LocalAssetStoragePolicy,
  deviceId?: string,
) => {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(
      getPolicyStorageKey(resolvePolicyDeviceId(deviceId)),
      policy,
    );
  } catch {
    // Private mode or quota errors should not block creating the item.
  }
};

export const attachCloudCopyToLocalImage = (
  media: MediaType,
  cloudCopy: { mediaId: string; url: string },
): MediaType => {
  if (!media.localImage) return media;
  return {
    ...media,
    updatedAt: new Date().toISOString(),
    localImage: {
      ...media.localImage,
      storagePolicy: "local-and-cloud",
      cloudMediaId: cloudCopy.mediaId,
      cloudUrl: cloudCopy.url,
    },
  };
};

export const attachCloudCopyToLocalImageItem = <
  T extends {
    slides: ItemSlideType[];
    arrangements: Arrangment[];
  },
>(
  item: T,
  assetId: string,
  cloudCopy: { mediaId: string; url: string },
): T => {
  const patchSlides = (slides: ItemSlideType[]) =>
    slides.map((slide) => ({
      ...slide,
      boxes: (slide.boxes ?? []).map((box) =>
        box.mediaInfo?.localImage?.id === assetId
          ? {
              ...box,
              mediaInfo: attachCloudCopyToLocalImage(box.mediaInfo, cloudCopy),
            }
          : box,
      ),
    }));

  return normalizeItemSlides({
    ...item,
    slides: patchSlides(item.slides ?? []),
    arrangements: (item.arrangements ?? []).map((arrangement) => ({
      ...arrangement,
      slides: patchSlides(arrangement.slides ?? []),
    })),
  }) as T;
};

export const updateLocalImageReferenceInItem = <
  T extends {
    slides: ItemSlideType[];
    arrangements: Arrangment[];
  },
>(
  item: T,
  assetId: string,
  patch: LocalImageReferencePatch,
): T => {
  const patchSlides = (slides: ItemSlideType[]) =>
    slides.map((slide) => ({
      ...slide,
      boxes: (slide.boxes ?? []).map((box) => {
        if (box.mediaInfo?.localImage?.id !== assetId) return box;
        return {
          ...box,
          mediaInfo: {
            ...box.mediaInfo,
            ...patch.media,
            updatedAt: new Date().toISOString(),
            localImage: {
              ...box.mediaInfo.localImage,
              ...patch.reference,
              id: assetId,
            },
          },
        };
      }),
    }));

  return normalizeItemSlides({
    ...item,
    slides: patchSlides(item.slides ?? []),
    arrangements: (item.arrangements ?? []).map((arrangement) => ({
      ...arrangement,
      slides: patchSlides(arrangement.slides ?? []),
    })),
  }) as T;
};

export const persistLocalImageReferencePatch = async ({
  db,
  itemId,
  assetId,
  patch,
}: {
  db: PouchDB.Database;
  itemId: string;
  assetId: string;
  patch: LocalImageReferencePatch;
}): Promise<DBItem> => {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      let current: DBItem;
      try {
        current = await db.get(itemId) as DBItem;
      } catch (error) {
        if (!isPouchNotFoundError(error)) throw error;
        current = await loadSong(db, itemId);
      }
      if (current.type === "song" || current.docType === "song-v2-root") {
        current = current.docType === "song-v2-root" ? current : await loadSong(db, itemId);
        const patched = updateLocalImageReferenceInItem(current, assetId, patch);
        return await saveSong(db, patched, current);
      }
      const patched = updateLocalImageReferenceInItem(current, assetId, patch);
      const next = applyPouchAudit(
        current,
        { ...normalizeSongForPersistence(patched), updatedAt: new Date().toISOString() },
        { isNew: false },
      );
      const response = await db.put(next);
      return { ...next, _rev: response.rev };
    } catch (error) {
      lastError = error;
      if ((error as { status?: number })?.status !== 409) break;
    }
  }
  throw lastError ?? new Error("The outline item could not be updated.");
};

export const persistLocalImageCloudCopy = async ({
  db,
  itemId,
  assetId,
  mediaId,
  url,
}: {
  db: PouchDB.Database;
  itemId: string;
  assetId: string;
  mediaId: string;
  url: string;
}): Promise<DBItem> => {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      let current: DBItem;
      try {
        current = await db.get(itemId) as DBItem;
      } catch (error) {
        if (!isPouchNotFoundError(error)) throw error;
        current = await loadSong(db, itemId);
      }
      if (current.type === "song" || current.docType === "song-v2-root") {
        current = current.docType === "song-v2-root" ? current : await loadSong(db, itemId);
        const patched = attachCloudCopyToLocalImageItem(current, assetId, { mediaId, url });
        return await saveSong(db, patched, current);
      }
      const patched = attachCloudCopyToLocalImageItem(current, assetId, {
        mediaId,
        url,
      });
      const next = applyPouchAudit(
        current,
        { ...normalizeSongForPersistence(patched), updatedAt: new Date().toISOString() },
        { isNew: false },
      );
      const response = await db.put(next);
      return { ...next, _rev: response.rev };
    } catch (error) {
      lastError = error;
      if ((error as { status?: number })?.status !== 409) break;
    }
  }
  throw lastError ?? new Error("The outline item could not be updated.");
};

export const collectLocalImageAssetIds = (
  item: Pick<DBItem, "slides" | "arrangements" | "type">,
) => {
  const ids = new Set<string>();
  const collect = (slides: ItemSlideType[]) => {
    slides.forEach((slide) =>
      (slide.boxes ?? []).forEach((box) => {
        const id = box.mediaInfo?.localImage?.id;
        if (id) ids.add(id);
      }),
    );
  };
  if (item.type === "song") {
    item.arrangements?.forEach((arrangement) =>
      collect(arrangement.slides ?? []),
    );
  } else {
    collect(item.slides ?? []);
  }
  return ids;
};

const isPersistedItem = (value: unknown): value is DBItem => {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<DBItem>;
  return (
    typeof candidate._id === "string" &&
    (Array.isArray(candidate.slides) || Array.isArray(candidate.arrangements))
  );
};

export const cleanupOrphanedLocalImages = async ({
  db,
  workspaceId,
  minimumAgeMs = 30 * 24 * 60 * 60 * 1000,
}: {
  db: PouchDB.Database;
  workspaceId: string;
  minimumAgeMs?: number;
}) => {
  if (!workspaceId) return 0;
  try {
    if (!(await isMediaLibraryV2(db))) return null;
  } catch {
    return null;
  }
  const [storedImages, allDocs] = await Promise.all([
    listLocalImagesForWorkspace(workspaceId),
    allDocsByRangeBatched(db, { include_docs: true, update_seq: true }),
  ]);
  if (!allDocs.scan_consistent || !(await isDatabaseSnapshotCurrent(db, allDocs))) {
    return null;
  }
  const referenced = new Set<string>();
  allDocs.rows.forEach((row) => {
    const v2Slide = row.doc as { docType?: string; boxes?: ItemSlideType["boxes"] } | undefined;
    if (v2Slide?.docType === "song-v2-slide") {
      collectLocalImageAssetIds({ type: "free", arrangements: [], slides: [{ boxes: v2Slide.boxes } as ItemSlideType] }).forEach((id) => referenced.add(id));
    }
    const mediaItem = row.doc as (MediaType & { docType?: string }) | undefined;
    if (mediaItem?.docType === "mediaItem" && mediaItem.localImage?.id) {
      referenced.add(mediaItem.localImage.id);
    }
    if (!isPersistedItem(row.doc)) return;
    collectLocalImageAssetIds(row.doc).forEach((id) => referenced.add(id));
  });
  const cutoff = Date.now() - minimumAgeMs;
  const orphaned = storedImages.filter(
    (image) =>
      !referenced.has(image.id) &&
      Number.isFinite(Date.parse(image.createdAt)) &&
      Date.parse(image.createdAt) <= cutoff,
  );
  if (orphaned.length && !(await isDatabaseSnapshotCurrent(db, allDocs))) return null;
  await Promise.all(orphaned.map((image) => deleteLocalImage(image.id)));
  return orphaned.length;
};

export const cleanupLocalImagesForDeletedItem = async ({
  db,
  item,
  beforeDelete,
}: {
  db: PouchDB.Database;
  item: DBItem;
  beforeDelete?: (assetId: string) => Promise<void>;
}) => {
  const candidateIds = collectLocalImageAssetIds(item);
  if (candidateIds.size === 0) return 0;
  const allDocs = await allDocsByRangeBatched(db, { include_docs: true, update_seq: true });
  if (!allDocs.scan_consistent) return 0;
  allDocs.rows.forEach((row) => {
    if (!isPersistedItem(row.doc)) return;
    collectLocalImageAssetIds(row.doc).forEach((id) => candidateIds.delete(id));
  });
  const orphanedIds = [...candidateIds];
  for (const id of orphanedIds) await beforeDelete?.(id);
  if (orphanedIds.length && !(await isDatabaseSnapshotCurrent(db, allDocs))) return 0;
  await Promise.all(orphanedIds.map((id) => deleteLocalImage(id)));
  return candidateIds.size;
};

export const normalizeLocalImageReference = (
  value: unknown,
): LocalImageAssetReference | undefined => {
  if (!value || typeof value !== "object") return undefined;
  const candidate = value as Record<string, unknown>;
  const clean = (field: string, max = 512) =>
    typeof candidate[field] === "string"
      ? candidate[field].trim().slice(0, max)
      : "";
  const id = clean("id");
  const ownerDeviceId = clean("ownerDeviceId");
  if (!id || !ownerDeviceId) return undefined;
  const storagePolicy =
    candidate.storagePolicy === "local-and-cloud"
      ? "local-and-cloud"
      : "local-only";
  const cloudUrl = normalizeCloudinaryUrl(clean("cloudUrl", 2048));
  return {
    id,
    ...(clean("contentRevision")
      ? { contentRevision: clean("contentRevision") }
      : {}),
    ownerDeviceId,
    ownerLabel: clean("ownerLabel", 120) || "source device",
    fileName: clean("fileName", 255) || "Local image",
    contentType: clean("contentType", 120) || "image/jpeg",
    storagePolicy,
    ...(cloudUrl ? { cloudUrl } : {}),
    ...(clean("cloudMediaId") ? { cloudMediaId: clean("cloudMediaId") } : {}),
    ...(clean("cloudPublicId") ? { cloudPublicId: clean("cloudPublicId") } : {}),
  };
};
