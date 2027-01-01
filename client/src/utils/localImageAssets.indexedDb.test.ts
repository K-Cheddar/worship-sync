import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import type { DBItem } from "../types";
import { isLocalImageUploadJobRunnable } from "./localImageUploadScheduling";
import {
  claimStagedLocalVideoThumbnailReference,
  claimLocalImageUploadJob,
  cleanupLocalImagesForDeletedItem,
  cleanupOrphanedLocalImages,
  deleteLocalImage,
  deleteLocalImageUploadJob,
  enqueueLocalImageCloudCleanup,
  enqueueLocalImageUploadJobAtomically,
  finishStagedLocalVideoThumbnailReferenceCheck,
  getLocalImage,
  getLocalImageThumbnail,
  getLocalImageUploadJob,
  listLocalImageUploadJobs,
  listLocalImagesForWorkspace,
  putLocalImageUploadJob,
  releaseLocalImageUploadJobLease,
  renewLocalImageUploadJobLease,
  retryLocalImageUploadJobAtomically,
  saveLocalImage,
  saveLocalImageThumbnail,
  stageLocalImageUploadCleanupJobAtomically,
  stageLocalVideoInputThumbnailUploadJobAtomically,
  subscribeLocalImageUploadJobChanges,
  updateLeasedLocalImageUploadJob,
  type LocalImageUploadJob,
} from "./localImageAssets";

const deleteAssetDatabase = () =>
  new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase("worshipsync-local-assets");
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () =>
      reject(new Error("Database deletion was blocked."));
  });

const storedImage = (id: string) => ({
  id,
  workspaceId: "church-1",
  blob: new Blob([id], { type: "image/png" }),
  fileName: `${id}.png`,
  contentType: "image/png",
  size: id.length,
  width: 100,
  height: 100,
  createdAt: "2020-01-01T00:00:00.000Z",
});

const itemWithAsset = (itemId: string, assetId: string): DBItem => ({
  _id: itemId,
  _rev: "1-test",
  name: itemId,
  type: "free",
  selectedArrangement: 0,
  arrangements: [],
  slides: [
    {
      id: `${itemId}-slide`,
      name: "Section 1",
      type: "Section",
      boxes: [
        {
          id: `${itemId}-box`,
          width: 100,
          height: 100,
          background: `local-image://${assetId}`,
          mediaInfo: {
            path: "",
            createdAt: "2020-01-01T00:00:00.000Z",
            updatedAt: "2020-01-01T00:00:00.000Z",
            format: "png",
            height: 100,
            width: 100,
            name: `${assetId}.png`,
            publicId: assetId,
            type: "image",
            id: assetId,
            background: `local-image://${assetId}`,
            thumbnail: `local-image://${assetId}`,
            source: "local",
            localImage: {
              id: assetId,
              ownerDeviceId: "device-1",
              ownerLabel: "Booth PC",
              fileName: `${assetId}.png`,
              contentType: "image/png",
              storagePolicy: "local-only",
            },
          },
        },
      ],
    },
  ],
  shouldSendTo: { projector: true, monitor: true, stream: true },
});

describe("localImageAssets IndexedDB lifecycle", () => {
  beforeEach(async () => {
    delete window.electronAPI;
    await deleteAssetDatabase();
  });
  afterAll(() => deleteAssetDatabase());

  it("keeps only metadata in IndexedDB when Electron owns the original", async () => {
    const importLocalAsset = jest.fn().mockResolvedValue({
      assetId: "native",
      url: "worshipsync-media://asset/native?v=hash",
    });
    const deleteLocalAsset = jest.fn().mockResolvedValue(true);
    window.electronAPI = {
      importLocalAsset,
      deleteLocalAsset,
    } as unknown as NonNullable<typeof window.electronAPI>;
    const file = new File(["native-image"], "native.png", {
      type: "image/png",
    });

    await saveLocalImage({
      ...storedImage("native"),
      blob: file,
      fileName: file.name,
      contentType: file.type,
      size: file.size,
    });

    expect(importLocalAsset).toHaveBeenCalledWith(
      file,
      expect.objectContaining({ assetId: "native", kind: "image" }),
    );
    await expect(listLocalImagesForWorkspace("church-1")).resolves.toEqual([
      expect.objectContaining({ id: "native", blob: undefined }),
    ]);
    await deleteLocalImage("native");
    expect(deleteLocalAsset).toHaveBeenCalledWith("native");
  });

  it("persists image bytes and upload jobs across independent opens", async () => {
    await saveLocalImage(storedImage("asset-1"));
    await saveLocalImageThumbnail({
      id: "asset-1",
      blob: new Blob(["small"], { type: "image/webp" }),
      width: 160,
      height: 90,
      createdAt: "2026-08-12T00:00:00.000Z",
    });
    const job: LocalImageUploadJob = {
      id: "asset-1",
      assetId: "asset-1",
      itemId: "item-1",
      workspaceId: "church-1",
      uploadPreset: "preset",
      mediaId: "media-1",
      status: "pending",
      localVideoInputThumbnail: {
        targetMediaId: "local_input_camera-1",
        previousAssetId: "previous-thumbnail",
        previousCloudPublicId: "previous-cloud-public-id",
      },
      attemptCount: 0,
      nextAttemptAt: 0,
      createdAt: "2026-08-12T00:00:00.000Z",
      updatedAt: "2026-08-12T00:00:00.000Z",
    };
    await putLocalImageUploadJob(job);

    await expect(getLocalImage("asset-1")).resolves.toEqual(
      expect.objectContaining({ id: "asset-1", workspaceId: "church-1" }),
    );
    await expect(getLocalImageThumbnail("asset-1")).resolves.toEqual(
      expect.objectContaining({ id: "asset-1", width: 160, height: 90 }),
    );
    await expect(getLocalImageUploadJob("asset-1")).resolves.toEqual(job);
    await expect(listLocalImageUploadJobs("church-1")).resolves.toEqual([job]);

    await deleteLocalImageUploadJob("asset-1");
    await expect(getLocalImageUploadJob("asset-1")).resolves.toBeUndefined();
    await expect(getLocalImage("asset-1")).resolves.toBeDefined();
  });

  it("durably stages thumbnail jobs without making them runnable before reference confirmation", async () => {
    await saveLocalImage(storedImage("staged-thumbnail"));
    const previousAssets = [{
      assetId: "previous-thumbnail",
      cloudPublicId: "previous-cloud-id",
      cloudCleanupComplete: true,
      localCleanupScheduled: true,
    }];
    const checkpoint: LocalImageUploadJob = {
      id: "staged-thumbnail",
      assetId: "staged-thumbnail",
      itemId: "",
      workspaceId: "church-1",
      uploadPreset: "preset",
      mediaId: "durable-cloud-media-id",
      status: "failed",
      phase: "failed",
      attemptCount: 2,
      nextAttemptAt: 0,
      providerUploadId: "durable-provider-intent",
      providerExpectedPublicId: "durable-public-id",
      cloudMedia: {
        id: "durable-cloud-media-id",
        publicId: "durable-public-id",
        background: "https://res.cloudinary.com/example/durable.webp",
        type: "image",
      } as LocalImageUploadJob["cloudMedia"],
      localVideoInputThumbnail: {
        targetMediaId: "local_input_camera-1",
        previousAssetId: "previous-thumbnail",
        previousAssets,
        staleCloudCleanupComplete: true,
      },
      createdAt: "2026-08-12T00:00:00.000Z",
      updatedAt: "2026-08-12T00:00:00.000Z",
    };
    await putLocalImageUploadJob(checkpoint);
    const candidate: LocalImageUploadJob = {
      ...checkpoint,
      mediaId: "new-candidate-media-id",
      status: "pending",
      localVideoInputThumbnail: {
        targetMediaId: "local_input_camera-1",
        targetSourceId: "camera-1",
      },
      cloudMedia: undefined,
      providerUploadId: undefined,
      providerExpectedPublicId: undefined,
    };

    const staged = await stageLocalVideoInputThumbnailUploadJobAtomically(
      candidate,
      10_000,
      "thumbnail-save-owner",
      5_000,
    );

    expect(staged).toEqual(expect.objectContaining({
      status: "failed",
      mediaId: "durable-cloud-media-id",
      providerUploadId: "durable-provider-intent",
      providerExpectedPublicId: "durable-public-id",
      cloudMedia: checkpoint.cloudMedia,
      thumbnailReferenceState: "staged",
      thumbnailReferenceOwnerId: "thumbnail-save-owner",
      localVideoInputThumbnail: expect.objectContaining({
        targetSourceId: "camera-1",
        previousAssetId: "previous-thumbnail",
        previousAssets,
        staleCloudCleanupComplete: true,
      }),
    }));
    await expect(getLocalImageUploadJob("staged-thumbnail")).resolves.toEqual(staged);
    expect(isLocalImageUploadJobRunnable(staged!, 10_001)).toBe(false);
    await expect(
      claimLocalImageUploadJob({
        assetId: "staged-thumbnail",
        leaseOwnerId: "upload-manager",
        now: 10_001,
        leaseDurationMs: 5_000,
      }),
    ).resolves.toBeUndefined();

    const claimedReference = await claimStagedLocalVideoThumbnailReference({
      assetId: "staged-thumbnail",
      ownerId: "recovery-manager",
      now: 15_001,
      leaseDurationMs: 5_000,
    });
    expect(claimedReference).toEqual(expect.objectContaining({
      thumbnailReferenceOwnerId: "recovery-manager",
    }));
    const confirmed = await finishStagedLocalVideoThumbnailReferenceCheck({
      assetId: "staged-thumbnail",
      ownerId: "recovery-manager",
      result: "confirmed",
      now: 15_002,
    });
    expect(confirmed).toEqual(expect.objectContaining({
      status: "uploaded",
      thumbnailReferenceState: "confirmed",
      providerUploadId: "durable-provider-intent",
      providerExpectedPublicId: "durable-public-id",
      cloudMedia: checkpoint.cloudMedia,
    }));
    expect(isLocalImageUploadJobRunnable(confirmed!, 15_003)).toBe(true);
    await expect(getLocalImageUploadJob("staged-thumbnail")).resolves.toEqual(confirmed);
  });

  it("does not restage a thumbnail job with an outstanding cancellation request", async () => {
    const cancelling: LocalImageUploadJob = {
      id: "cancelled-thumbnail-stage",
      assetId: "cancelled-thumbnail-stage",
      itemId: "",
      workspaceId: "church-1",
      uploadPreset: "preset",
      mediaId: "cloud-media-id",
      status: "failed",
      cancelRequested: true,
      attemptCount: 1,
      nextAttemptAt: 0,
      createdAt: "2026-08-12T00:00:00.000Z",
      updatedAt: "2026-08-12T00:00:00.000Z",
    };
    await putLocalImageUploadJob(cancelling);

    const result = await stageLocalVideoInputThumbnailUploadJobAtomically(
      {
        ...cancelling,
        cancelRequested: false,
        localVideoInputThumbnail: { targetMediaId: "local_input_camera-1" },
      },
      20_000,
      "new-owner",
      5_000,
    );

    expect(result).toEqual(cancelling);
    expect(result?.cancelRequested).toBe(true);
    expect(result?.thumbnailReferenceState).toBeUndefined();
  });

  it("allows only one controller tab to claim an upload job", async () => {
    const job: LocalImageUploadJob = {
      id: "claimed-asset",
      assetId: "claimed-asset",
      itemId: "item-1",
      workspaceId: "church-1",
      uploadPreset: "preset",
      mediaId: "media-1",
      status: "pending",
      attemptCount: 0,
      nextAttemptAt: 0,
      createdAt: "2026-08-13T00:00:00.000Z",
      updatedAt: "2026-08-13T00:00:00.000Z",
    };
    await putLocalImageUploadJob(job);

    const claims = await Promise.all([
      claimLocalImageUploadJob({
        assetId: job.assetId,
        leaseOwnerId: "tab-1",
        now: 10_000,
        leaseDurationMs: 5_000,
      }),
      claimLocalImageUploadJob({
        assetId: job.assetId,
        leaseOwnerId: "tab-2",
        now: 10_000,
        leaseDurationMs: 5_000,
      }),
    ]);

    const winners = claims.filter(Boolean);
    expect(winners).toHaveLength(1);
    expect(winners[0]?.leaseOwnerId).toBeDefined();
    const winningOwner = winners[0]?.leaseOwnerId ?? "";
    const losingOwner = winningOwner === "tab-1" ? "tab-2" : "tab-1";
    await expect(
      renewLocalImageUploadJobLease({
        assetId: job.assetId,
        leaseOwnerId: losingOwner,
        now: 11_000,
        leaseDurationMs: 5_000,
      }),
    ).resolves.toBe(false);
    await expect(
      renewLocalImageUploadJobLease({
        assetId: job.assetId,
        leaseOwnerId: winningOwner,
        now: 11_000,
        leaseDurationMs: 5_000,
      }),
    ).resolves.toBe(true);
    await expect(
      releaseLocalImageUploadJobLease(job.assetId, winningOwner),
    ).resolves.toBe(true);
    await expect(
      claimLocalImageUploadJob({
        assetId: job.assetId,
        leaseOwnerId: losingOwner,
        now: 11_001,
        leaseDurationMs: 5_000,
      }),
    ).resolves.toEqual(expect.objectContaining({ leaseOwnerId: losingOwner }));
  });

  it("does not overwrite an active lease when the same asset is enqueued again", async () => {
    const leased: LocalImageUploadJob = {
      id: "leased-enqueue",
      assetId: "leased-enqueue",
      itemId: "item-1",
      workspaceId: "church-1",
      uploadPreset: "preset",
      mediaId: "media-existing",
      status: "uploading",
      attemptCount: 1,
      nextAttemptAt: 0,
      leaseOwnerId: "tab-1",
      leaseExpiresAt: 20_000,
      createdAt: "2026-08-13T00:00:00.000Z",
      updatedAt: "2026-08-13T00:00:00.000Z",
    };
    await putLocalImageUploadJob(leased);

    await expect(
      enqueueLocalImageUploadJobAtomically(
        {
          ...leased,
          itemId: "item-2",
          mediaId: "media-new",
          status: "pending",
          attemptCount: 0,
          leaseOwnerId: undefined,
          leaseExpiresAt: undefined,
        },
        10_000,
      ),
    ).resolves.toEqual(leased);
    await expect(getLocalImageUploadJob(leased.assetId)).resolves.toEqual(
      leased,
    );
  });

  it("does not stage cleanup over an active upload lease or provider checkpoint", async () => {
    const active: LocalImageUploadJob = {
      id: "thumbnail-a",
      assetId: "thumbnail-a",
      itemId: "",
      workspaceId: "church-1",
      uploadPreset: "preset",
      mediaId: "thumbnail-a-cloud-media",
      status: "uploading",
      phase: "uploading",
      attemptCount: 1,
      nextAttemptAt: 0,
      providerUploadId: "upload-intent-a",
      providerExpectedPublicId: "thumbnail-a-public-id",
      leaseOwnerId: "tab-a",
      leaseExpiresAt: 20_000,
      createdAt: "2026-08-13T00:00:00.000Z",
      updatedAt: "2026-08-13T00:00:00.000Z",
    };
    await putLocalImageUploadJob(active);

    await expect(
      stageLocalImageUploadCleanupJobAtomically(
        {
          ...active,
          status: "failed",
          phase: "failed",
          cleanupOnly: true,
          cleanupReady: false,
          cleanupTargetMediaId: "local_input_camera-1",
          providerUploadId: undefined,
          providerExpectedPublicId: undefined,
          leaseOwnerId: undefined,
          leaseExpiresAt: undefined,
        },
        10_000,
      ),
    ).resolves.toBeUndefined();
    await expect(getLocalImageUploadJob(active.assetId)).resolves.toEqual(active);
  });

  it("durably queues a Cloudinary thumbnail cleanup for the upload manager", async () => {
    const queued = await enqueueLocalImageCloudCleanup({
      mediaId: "local_input_camera-1",
      workspaceId: "church-1",
      cloudPublicId: "thumbnails/camera-1",
    });

    expect(queued).toMatchObject({
      workspaceId: "church-1",
      cleanupOnly: true,
      cleanupReady: true,
      cleanupTargetMediaId: "local_input_camera-1",
      cleanupCloudPublicId: "thumbnails/camera-1",
      cleanupCloudComplete: false,
      status: "pending",
    });
    await expect(listLocalImageUploadJobs("church-1")).resolves.toContainEqual(queued);

    const repeated = await enqueueLocalImageCloudCleanup({
      mediaId: "local_input_camera-2",
      workspaceId: "church-1",
      cloudPublicId: "thumbnails/camera-1",
    });
    expect(repeated.assetId).toBe(queued.assetId);
    expect(repeated.cleanupTargetMediaId).toBe(queued.cleanupTargetMediaId);
  });

  it("preserves a manager lease claimed on the cleanup staging notification", async () => {
    const workspaceId = "church-1";
    const cloudPublicId = "thumbnails/claimed-immediately";
    const assetId = `thumbnail-cloud-cleanup-${encodeURIComponent(
      JSON.stringify([workspaceId, cloudPublicId]),
    )}`;
    let claimPromise: Promise<LocalImageUploadJob | undefined> | undefined;
    const unsubscribe = subscribeLocalImageUploadJobChanges((changedAssetId) => {
      if (changedAssetId !== assetId || claimPromise) return;
      claimPromise = claimLocalImageUploadJob({
        assetId,
        leaseOwnerId: "upload-manager-tab",
        now: Date.now(),
        leaseDurationMs: 60_000,
      });
    });

    try {
      await enqueueLocalImageCloudCleanup({
        mediaId: "local_input_camera-1",
        workspaceId,
        cloudPublicId,
      });
      await expect(claimPromise).resolves.toMatchObject({
        assetId,
        leaseOwnerId: "upload-manager-tab",
      });
      await expect(getLocalImageUploadJob(assetId)).resolves.toMatchObject({
        leaseOwnerId: "upload-manager-tab",
        cleanupReady: true,
      });
    } finally {
      unsubscribe();
    }
  });

  it("repairs a legacy unsigned ownership failure only on explicit retry", async () => {
    const uploaded: LocalImageUploadJob = {
      id: "uploaded-enqueue",
      assetId: "uploaded-enqueue",
      itemId: "item-1",
      workspaceId: "church-1",
      uploadPreset: "preset",
      mediaId: "media-existing",
      status: "failed",
      attemptCount: 1,
      nextAttemptAt: 0,
      lastError: "The image was not uploaded to this church's media folder.",
      cloudMedia: {
        id: "media-existing",
        type: "image",
        background: "https://res.cloudinary.com/example/image.png",
      } as LocalImageUploadJob["cloudMedia"],
      createdAt: "2026-08-13T00:00:00.000Z",
      updatedAt: "2026-08-13T00:00:00.000Z",
    };
    await putLocalImageUploadJob(uploaded);
    expect(isLocalImageUploadJobRunnable(uploaded, 20_000)).toBe(false);

    const enqueued = await enqueueLocalImageUploadJobAtomically(
      {
        ...uploaded,
        itemId: "item-2",
        mediaId: "media-new",
        status: "pending",
        attemptCount: 0,
        cloudMedia: undefined,
      },
      10_000,
    );
    const retried = await retryLocalImageUploadJobAtomically(
      uploaded.assetId,
      11_000,
    );

    expect(enqueued).toEqual(
      expect.objectContaining({
        itemId: "item-1",
        mediaId: "media-existing",
        status: "failed",
        lastError: "The image was not uploaded to this church's media folder.",
        cloudMedia: uploaded.cloudMedia,
      }),
    );
    expect(retried).toEqual(
      expect.objectContaining({
        status: "pending",
        phase: "queued",
      }),
    );
    expect(retried).not.toHaveProperty("cloudMedia");
  });

  it("uses the stable ownership code for legacy upload repair", async () => {
    const uploaded: LocalImageUploadJob = {
      id: "coded-legacy-upload",
      assetId: "coded-legacy-upload",
      itemId: "item-1",
      workspaceId: "church-1",
      uploadPreset: "preset",
      mediaId: "media-existing",
      status: "failed",
      attemptCount: 1,
      nextAttemptAt: 0,
      lastErrorCode: "CLOUDINARY_MEDIA_OWNERSHIP_MISMATCH",
      cloudMedia: { id: "media-existing", type: "image" } as LocalImageUploadJob["cloudMedia"],
      createdAt: "2026-08-13T00:00:00.000Z",
      updatedAt: "2026-08-13T00:00:00.000Z",
    };
    await putLocalImageUploadJob(uploaded);

    const retried = await retryLocalImageUploadJobAtomically(uploaded.assetId, 11_000);
    expect(retried).toEqual(expect.objectContaining({ status: "pending" }));
    expect(retried).not.toHaveProperty("cloudMedia");
  });

  it("preserves the signed intent when an uploaded checkpoint is explicitly re-enqueued", async () => {
    const uploaded: LocalImageUploadJob = {
      id: "signed-retry",
      assetId: "signed-retry",
      itemId: "item-1",
      workspaceId: "church-1",
      uploadPreset: "legacy-preset",
      mediaId: "media-1",
      status: "failed",
      attemptCount: 1,
      nextAttemptAt: 0,
      providerUploadId: "intent-1",
      providerExpectedPublicId: "image-1",
      cloudMedia: { id: "media-1", publicId: "image-1", type: "image" } as LocalImageUploadJob["cloudMedia"],
      createdAt: "2026-08-13T00:00:00.000Z",
      updatedAt: "2026-08-13T00:00:00.000Z",
    };
    await putLocalImageUploadJob(uploaded);
    await retryLocalImageUploadJobAtomically(uploaded.assetId, 10_000);
    const enqueued = await enqueueLocalImageUploadJobAtomically(
      { ...uploaded, status: "pending", cloudMedia: undefined },
      11_000,
    );
    expect(enqueued).toEqual(expect.objectContaining({
      providerUploadId: "intent-1",
      providerExpectedPublicId: "image-1",
      cloudMedia: uploaded.cloudMedia,
      status: "uploaded",
    }));
  });

  it("updates status without rolling back the latest owned lease", async () => {
    const job: LocalImageUploadJob = {
      id: "lease-status",
      assetId: "lease-status",
      itemId: "item-1",
      workspaceId: "church-1",
      uploadPreset: "preset",
      mediaId: "media-1",
      status: "uploading",
      attemptCount: 1,
      nextAttemptAt: 0,
      leaseOwnerId: "tab-1",
      leaseExpiresAt: 15_000,
      createdAt: "2026-08-13T00:00:00.000Z",
      updatedAt: "2026-08-13T00:00:00.000Z",
    };
    await putLocalImageUploadJob(job);
    await renewLocalImageUploadJobLease({
      assetId: job.assetId,
      leaseOwnerId: "tab-1",
      now: 12_000,
      leaseDurationMs: 10_000,
    });

    await expect(
      updateLeasedLocalImageUploadJob({
        assetId: job.assetId,
        leaseOwnerId: "tab-1",
        patch: { status: "uploaded" },
        now: 13_000,
        leaseDurationMs: 10_000,
      }),
    ).resolves.toEqual(
      expect.objectContaining({
        status: "uploaded",
        leaseOwnerId: "tab-1",
        leaseExpiresAt: 23_000,
      }),
    );
    await expect(
      updateLeasedLocalImageUploadJob({
        assetId: job.assetId,
        leaseOwnerId: "tab-2",
        patch: { status: "failed" },
        now: 14_000,
        leaseDurationMs: 10_000,
      }),
    ).resolves.toBeUndefined();
    await expect(getLocalImageUploadJob(job.assetId)).resolves.toEqual(
      expect.objectContaining({ status: "uploaded", leaseExpiresAt: 23_000 }),
    );
  });

  it("sweeps only old unreferenced assets in the active workspace", async () => {
    await saveLocalImage(storedImage("referenced"));
    await saveLocalImage(storedImage("orphaned"));
    await saveLocalImageThumbnail({
      id: "orphaned",
      blob: new Blob(["small"], { type: "image/webp" }),
      width: 160,
      height: 90,
      createdAt: "2020-01-01T00:00:00.000Z",
    });
    const db = {
      get: jest.fn().mockResolvedValue({ _id: "media-library-meta", schemaVersion: 2 }),
      allDocs: jest.fn().mockResolvedValue({
        rows: [{ doc: itemWithAsset("item-1", "referenced") }],
        update_seq: 1,
      }),
      info: jest.fn().mockResolvedValue({ update_seq: 1 }),
    } as unknown as PouchDB.Database;

    await expect(
      cleanupOrphanedLocalImages({ db, workspaceId: "church-1" }),
    ).resolves.toBe(1);
    await expect(getLocalImage("referenced")).resolves.toBeDefined();
    await expect(getLocalImage("orphaned")).resolves.toBeUndefined();
    await expect(getLocalImageThumbnail("orphaned")).resolves.toBeUndefined();
  });

  it("keeps local image assets referenced directly by v2 slide documents", async () => {
    await saveLocalImage(storedImage("v2-referenced"));
    const db = {
      get: jest.fn().mockResolvedValue({ _id: "media-library-meta", schemaVersion: 2 }),
      allDocs: jest.fn().mockResolvedValue({ rows: [{ doc: {
        _id: "song-v2:slide:song-1:arr-1:slide-1",
        docType: "song-v2-slide",
        songId: "song-1",
        arrangementId: "arr-1",
        id: "slide-1",
        boxes: [{ mediaInfo: { localImage: { id: "v2-referenced" } } }],
      } }], update_seq: 1 }),
      info: jest.fn().mockResolvedValue({ update_seq: 1 }),
    } as unknown as PouchDB.Database;

    await expect(cleanupOrphanedLocalImages({ db, workspaceId: "church-1", minimumAgeMs: 0 })).resolves.toBe(0);
    await expect(getLocalImage("v2-referenced")).resolves.toBeDefined();
  });

  it("does not treat the retained legacy media snapshot as a v2 local-image reference", async () => {
    await saveLocalImage(storedImage("legacy-only-reference"));
    const db = {
      get: jest.fn().mockResolvedValue({ _id: "media-library-meta", schemaVersion: 2 }),
      allDocs: jest.fn().mockResolvedValue({
        rows: [
          {
            doc: {
              _id: "media",
              list: [{ id: "old", localImage: { id: "legacy-only-reference" } }],
            },
          },
          { doc: { _id: "media-library-meta", schemaVersion: 2 } },
        ],
        update_seq: 1,
      }),
      info: jest.fn().mockResolvedValue({ update_seq: 1 }),
    } as unknown as PouchDB.Database;

    await expect(
      cleanupOrphanedLocalImages({ db, workspaceId: "church-1", minimumAgeMs: 0 }),
    ).resolves.toBe(1);
    await expect(getLocalImage("legacy-only-reference")).resolves.toBeUndefined();
  });

  it.each([
    ["missing marker", Object.assign(new Error("missing"), { status: 404, name: "not_found" })],
    ["schema v1", { _id: "media-library-meta", schemaVersion: 1 }],
    ["malformed marker", { _id: "media-library-meta", schemaVersion: "2" }],
    ["marker read failure", new Error("database unavailable")],
  ])("does not delete a legacy-only referenced asset with %s", async (_case, marker) => {
    await saveLocalImage(storedImage("legacy-only-reference"));
    const db = {
      get: marker instanceof Error
        ? jest.fn().mockRejectedValue(marker)
        : jest.fn().mockResolvedValue(marker),
      allDocs: jest.fn().mockResolvedValue({ rows: [{ doc: {
        _id: "media",
        list: [{ id: "old", localImage: { id: "legacy-only-reference" } }],
      } }], update_seq: 1 }),
      info: jest.fn().mockResolvedValue({ update_seq: 1 }),
    } as unknown as PouchDB.Database;

    await expect(cleanupOrphanedLocalImages({ db, workspaceId: "church-1", minimumAgeMs: 0 })).resolves.toBeNull();
    await expect(getLocalImage("legacy-only-reference")).resolves.toBeDefined();
  });

  it("keeps shared bytes when deleting one referencing item", async () => {
    await saveLocalImage(storedImage("shared"));
    await saveLocalImage(storedImage("only-deleted"));
    const deleted = itemWithAsset("deleted", "only-deleted");
    deleted.slides.push(itemWithAsset("deleted-2", "shared").slides[0]);
    const db = {
      allDocs: jest.fn().mockResolvedValue({
        rows: [{ doc: itemWithAsset("remaining", "shared") }],
        update_seq: 1,
      }),
      info: jest.fn().mockResolvedValue({ update_seq: 1 }),
    } as unknown as PouchDB.Database;
    const beforeDelete = jest.fn().mockResolvedValue(undefined);

    await expect(
      cleanupLocalImagesForDeletedItem({ db, item: deleted, beforeDelete }),
    ).resolves.toBe(1);
    expect(beforeDelete).toHaveBeenCalledTimes(1);
    expect(beforeDelete).toHaveBeenCalledWith("only-deleted");
    await expect(getLocalImage("shared")).resolves.toBeDefined();
    await expect(getLocalImage("only-deleted")).resolves.toBeUndefined();
  });

  it("preserves a referenced local image when its reference scan changes before cleanup", async () => {
    await saveLocalImage(storedImage("racing-reference"));
    const db = {
      get: jest.fn().mockResolvedValue({ _id: "media-library-meta", schemaVersion: 2 }),
      allDocs: jest.fn().mockResolvedValue({
        rows: [{ doc: itemWithAsset("item-before-scan", "racing-reference") }],
        update_seq: 1,
      }),
      info: jest.fn().mockResolvedValue({ update_seq: 2 }),
    } as unknown as PouchDB.Database;

    await expect(
      cleanupOrphanedLocalImages({ db, workspaceId: "church-1", minimumAgeMs: 0 }),
    ).resolves.toBeNull();
    await expect(getLocalImage("racing-reference")).resolves.toBeDefined();
  });

  it("keeps a deleted item's local image when a new reference appears at the deletion boundary", async () => {
    await saveLocalImage(storedImage("new-reference"));
    let updateSeq = 1;
    const db = {
      allDocs: jest.fn().mockResolvedValue({ rows: [], update_seq: 1 }),
      info: jest.fn(async () => ({ update_seq: updateSeq })),
    } as unknown as PouchDB.Database;
    const beforeDelete = jest.fn(async () => { updateSeq = 2; });

    await expect(cleanupLocalImagesForDeletedItem({
      db,
      item: itemWithAsset("deleted-item", "new-reference"),
      beforeDelete,
    })).resolves.toBe(0);
    await expect(getLocalImage("new-reference")).resolves.toBeDefined();
  });
});
