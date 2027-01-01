import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ControllerInfoContext } from "../context/controllerInfo";
import { GlobalInfoContext } from "../context/globalInfo";
import { useGlobalBroadcast } from "./useGlobalBroadcast";
import type {
  DBItem,
  DBItemListDetails,
  ItemLists,
  ItemSlideType,
  MediaType,
} from "../types";
import { getVideoBackgroundMediaKey } from "../utils/videoBackgroundPlayback";
import { allDocsByKeysBatched } from "../utils/nativeDatabaseQueries";
import {
  getVideoSourceKind,
  isHLSVideoSource,
} from "../utils/isInstantVideoSource";
import { isPlayableMediaSource } from "../utils/mediaSource";
import { parseLocalVideoFileAssetId, subscribeLocalVideoFileChanges } from "../utils/localVideoFileAssets";
import {
  acquireLocalVideoFileUrl,
  peekLocalVideoFileUrl,
} from "../utils/localVideoFileUrlCache";
import {
  resolveElectronMediaSurfaceBudget,
  selectElectronMediaSurfaceCandidates,
  type ElectronMediaSurfacePerformanceClass,
  type ElectronMediaSurfaceCandidate,
} from "../utils/electronMediaSurfacePool";
import {
  subscribeToElectronMediaSurfaceDiagnostics,
  type ElectronMediaCandidateSourceKind,
  type ElectronMediaCandidateCacheStatus,
  type ElectronMediaCandidateStatus,
  type ElectronMediaSurfaceCandidateDiagnostic,
  type ElectronMediaDiscovery,
  type ElectronMediaDiscoveryRenderer,
} from "../utils/electronMediaSurfaceDiagnostics";
import { isTransportSafeMediaUrl } from "../utils/mediaPreparationManifest";
import { getImageFromVideoUrl } from "../utils/generalUtils";
import { getActiveItemSlides } from "../utils/activeItemSlides";
import { classifySongV2RootState, getSongV2DocumentIdentity, getSongV2RootDocId, loadItemWithSongHydration } from "../utils/songPersistence";
import { chunkMediaCacheUrls } from "../utils/mediaCacheRequestPolicy";

type ServiceItemMedia = {
  itemId: string;
  itemName: string;
  itemIndex: number;
  candidates: ElectronMediaSurfaceCandidate[];
  diagnostics: ElectronMediaSurfaceCandidateDiagnostic[];
  posterUrls: string[];
};

type CacheRequestState = {
  requestId: number;
  source?: string;
  state:
    | "in-flight"
    | "succeeded"
    | "unavailable"
    | "retry-scheduled"
    | "retry-ready";
  attempt: number;
  lastResult: string;
  retryAt?: number;
};

const CACHE_RETRY_DELAYS_MS = [250, 500, 1000];
const MAX_CACHE_ATTEMPTS = CACHE_RETRY_DELAYS_MS.length;
const INVENTORY_RETRY_DELAYS_MS = [500, 1000, 2000, 4000, 8000];

export type ServiceVideoCandidateResult = {
  /** Every finite service candidate, before the caller's bounded selection. */
  allCandidates: ElectronMediaSurfaceCandidate[];
  /** Candidates selected by this hook's current-item and surface-budget hints. */
  candidates: ElectronMediaSurfaceCandidate[];
  diagnostics: ElectronMediaSurfaceCandidateDiagnostic[];
  discovery: ElectronMediaDiscovery;
  poolCapacity: number;
  performanceClass: ElectronMediaSurfacePerformanceClass;
  posterUrls: string[];
};

type PouchAllDocsResult = {
  rows?: Array<{
    id?: string;
    key?: string;
    error?: string;
    value?: { deleted?: boolean };
    doc?: unknown;
  }>;
};

type SlideBearingDocument = Pick<
  DBItem,
  "_id" | "name" | "type" | "slides" | "arrangements" | "selectedArrangement"
>;

const isSlideBearingDocument = (
  doc: unknown,
): doc is SlideBearingDocument => {
  if (!doc || typeof doc !== "object") return false;
  const candidate = doc as {
    _id?: unknown;
    name?: unknown;
    type?: unknown;
    slides?: unknown;
    arrangements?: unknown;
  };
  return (
    typeof candidate._id === "string" &&
    candidate._id.length > 0 &&
    typeof candidate.name === "string" &&
    candidate.type !== "heading" &&
    (candidate.type === "song"
      ? Array.isArray(candidate.arrangements)
      : Array.isArray(candidate.slides))
  );
};

const getSourceKind = (source: string): ElectronMediaCandidateSourceKind => {
  const kind = getVideoSourceKind(source);
  return kind === "network" ? "remote" : kind;
};

const isMuxVideoSource = (source: string): boolean => {
  try {
    return new URL(source).hostname === "stream.mux.com";
  } catch {
    return source.includes("stream.mux.com");
  }
};

const getCandidateState = (
  status: ElectronMediaCandidateStatus,
  cacheStatus: ElectronMediaCandidateCacheStatus,
  reason: string,
) => ({ status, cacheStatus, eligible: status === "eligible", reason });

const resolveFiniteSource = async (
  source: string,
  cacheMap?: Record<string, string>,
): Promise<string | undefined> => {
  const mappedSource = cacheMap?.[source];
  if (
    mappedSource &&
    !isHLSVideoSource(mappedSource) &&
    isPlayableMediaSource(mappedSource)
  ) {
    return mappedSource;
  }

  const localVideoAssetId = parseLocalVideoFileAssetId(source);
  if (localVideoAssetId) {
    const cachedSource = peekLocalVideoFileUrl(localVideoAssetId);
    if (cachedSource && isPlayableMediaSource(cachedSource)) return cachedSource;
    const lease = acquireLocalVideoFileUrl(localVideoAssetId);
    try {
      const resolved = await lease.url;
      return resolved && isPlayableMediaSource(resolved) ? resolved : undefined;
    } finally {
      lease.release();
    }
  }

  const sourceKind = getSourceKind(source);
  if (!isHLSVideoSource(source) && sourceKind !== "remote") {
    return isPlayableMediaSource(source) ? source : undefined;
  }

  const getLocalMediaPath = window.electronAPI?.getLocalMediaPath;
  if (!getLocalMediaPath) {
    return isHLSVideoSource(source) || !isPlayableMediaSource(source)
      ? undefined
      : source;
  }
  try {
    const localSource = await getLocalMediaPath(source);
    if (
      localSource &&
      !isHLSVideoSource(localSource) &&
      isPlayableMediaSource(localSource)
    ) {
      return localSource;
    }
    return isHLSVideoSource(source) || !isPlayableMediaSource(source)
      ? undefined
      : source;
  } catch {
    return undefined;
  }
};

const buildVideoDiscovery = async ({
  media,
  itemId,
  itemIndex,
  itemName,
  cacheMap,
  cacheRequests,
}: {
  media: MediaType | undefined;
  itemId: string;
  itemIndex: number;
  itemName: string;
  cacheMap?: Record<string, string>;
  cacheRequests?: Map<string, CacheRequestState>;
}): Promise<{
  candidate?: ElectronMediaSurfaceCandidate;
  diagnostic?: ElectronMediaSurfaceCandidateDiagnostic;
}> => {
  if (media?.localVideoInput) {
    return {
      diagnostic: {
        mediaKey: `local:${media.localVideoInput.sourceId}`,
        originalSource: media.localVideoInput.sourceId,
        sourceKind: "local-capture",
        ...getCandidateState(
          "excluded",
          "not-cacheable",
          "local capture input is not a finite file video",
        ),
        itemId,
        itemName,
        itemIndex,
      },
    };
  }
  if (media?.type !== "video" || !media.background) return {};
  const mediaKey = getVideoBackgroundMediaKey(media);
  if (!mediaKey) return {};

  const originalSource = media.background;
  const transportSource = isTransportSafeMediaUrl(media.localVideoFile?.cloudUrl)
    ? media.localVideoFile?.cloudUrl
    : undefined;
  const resolvedSource = await resolveFiniteSource(originalSource, cacheMap);
  if (!resolvedSource) {
    const isCacheableMux =
      isMuxVideoSource(originalSource) && isHLSVideoSource(originalSource);
    const cacheRequest = cacheRequests?.get(mediaKey);
    const state = !isCacheableMux
      ? getCandidateState(
          "excluded",
          "not-cacheable",
          "no finite/cacheable rendition",
        )
      : cacheRequest?.state === "unavailable"
        ? getCandidateState("excluded", "unavailable", cacheRequest.lastResult)
        : cacheRequest?.state === "retry-scheduled"
          ? getCandidateState(
              "pending-cache",
              "retry-scheduled",
              cacheRequest.lastResult,
            )
          : getCandidateState(
              "pending-cache",
              "cache-in-progress",
              cacheRequest
                ? `Mux finite rendition cache attempt ${cacheRequest.attempt}/${MAX_CACHE_ATTEMPTS} in progress`
                : "Mux finite rendition cache is being requested",
            );
    return {
      diagnostic: {
        mediaKey,
        originalSource,
        transportSource,
        sourceKind: getSourceKind(originalSource),
        ...state,
        itemId,
        itemName,
        itemIndex,
      },
    };
  }

  const sourceKind = getSourceKind(resolvedSource);
  const wasResolvedFromCache = resolvedSource !== originalSource;
  const cacheRequest = cacheRequests?.get(mediaKey);
  const shouldWarmRemoteCache =
    sourceKind === "remote" && !wasResolvedFromCache;
  const cacheStatus: ElectronMediaCandidateCacheStatus = wasResolvedFromCache
    ? "cached"
    : cacheRequest?.state === "unavailable"
      ? "unavailable"
      : cacheRequest?.state === "retry-scheduled"
        ? "retry-scheduled"
        : shouldWarmRemoteCache
          ? "pending"
          : "not-required";
  const state = getCandidateState(
    "eligible",
    cacheStatus,
    wasResolvedFromCache
      ? "cached finite MP4 available"
      : cacheRequest?.state === "unavailable"
        ? cacheRequest.lastResult
        : cacheRequest?.state === "retry-scheduled"
          ? cacheRequest.lastResult
      : shouldWarmRemoteCache
        ? "finite video source available; cache warmup queued"
        : "finite video source available",
  );
  const diagnostic: ElectronMediaSurfaceCandidateDiagnostic = {
    mediaKey,
    originalSource,
    transportSource,
    resolvedSource,
    sourceKind,
    ...state,
    itemId,
    itemName,
    itemIndex,
  };

  return {
    candidate: {
      mediaKey,
      source: resolvedSource,
      itemId,
      itemIndex,
      originalSource,
      sourceKind,
      reason: diagnostic.reason,
      itemName,
    },
    diagnostic,
  };
};

const buildCandidateDiscovery = async (
  candidate: ElectronMediaSurfaceCandidate,
  currentItemId: string | undefined,
  cacheMap?: Record<string, string>,
  cacheRequests?: Map<string, CacheRequestState>,
): Promise<{
  candidate?: ElectronMediaSurfaceCandidate;
  diagnostic: ElectronMediaSurfaceCandidateDiagnostic;
}> => {
  const resolvedSource = await resolveFiniteSource(candidate.source, cacheMap);
  if (!resolvedSource) {
    const isCacheableMux =
      isMuxVideoSource(candidate.source) && isHLSVideoSource(candidate.source);
    const cacheRequest = cacheRequests?.get(candidate.mediaKey);
    const state = !isCacheableMux
      ? getCandidateState(
          "excluded",
          "not-cacheable",
          "no finite/cacheable rendition",
        )
      : cacheRequest?.state === "unavailable"
        ? getCandidateState("excluded", "unavailable", cacheRequest.lastResult)
        : cacheRequest?.state === "retry-scheduled"
          ? getCandidateState(
              "pending-cache",
              "retry-scheduled",
              cacheRequest.lastResult,
            )
          : getCandidateState(
              "pending-cache",
              "cache-in-progress",
              cacheRequest
                ? `Mux finite rendition cache attempt ${cacheRequest.attempt}/${MAX_CACHE_ATTEMPTS} in progress`
                : "Mux finite rendition cache is being requested",
            );
    return {
      diagnostic: {
        mediaKey: candidate.mediaKey,
        originalSource: candidate.source,
        sourceKind: getSourceKind(candidate.source),
        ...state,
        itemId: candidate.itemId ?? currentItemId,
        itemIndex: candidate.itemIndex,
        isCurrentItem: candidate.itemId === currentItemId,
      },
    };
  }
  const reason =
    resolvedSource !== candidate.source
      ? "cached finite MP4 available"
      : "finite video source available";
  return {
    candidate: {
      ...candidate,
      source: resolvedSource,
      originalSource: candidate.originalSource ?? candidate.source,
      sourceKind: getSourceKind(resolvedSource),
      reason,
    },
    diagnostic: {
      mediaKey: candidate.mediaKey,
      originalSource: candidate.source,
      resolvedSource,
      sourceKind: getSourceKind(resolvedSource),
      ...getCandidateState(
        "eligible",
        resolvedSource !== candidate.source ? "cached" : "not-required",
        reason,
      ),
      itemId: candidate.itemId ?? currentItemId,
      itemIndex: candidate.itemIndex,
      isCurrentItem: candidate.itemId === currentItemId,
    },
  };
};

const getLocalCaptureDiagnostic = (
  slide: ItemSlideType,
  doc: SlideBearingDocument,
  itemIndex: number,
): ElectronMediaSurfaceCandidateDiagnostic | undefined => {
  const source = slide.mediaSource;
  if (!source || source.kind !== "local-video-input") return undefined;
  return {
    mediaKey: `local:${source.sourceId}`,
    originalSource: source.sourceId,
    sourceKind: "local-capture",
    ...getCandidateState(
      "excluded",
      "not-cacheable",
      "local capture input is not a finite file video",
    ),
    itemId: doc._id,
    itemName: doc.name,
    itemIndex,
  };
};

const getItemMedia = async (
  doc: unknown,
  itemIndex: number,
  cacheMap?: Record<string, string>,
  cacheRequests?: Map<string, CacheRequestState>,
): Promise<ServiceItemMedia | undefined> => {
  if (!isSlideBearingDocument(doc)) return undefined;
  const slides = getActiveItemSlides(doc);

  const discoveries = await Promise.all(
    slides.flatMap((slide) => {
      if (!slide || !Array.isArray(slide.boxes)) return [];
      return [
        ...slide.boxes.map((box) =>
          buildVideoDiscovery({
            media: box.mediaInfo,
            itemId: doc._id,
            itemIndex,
            itemName: doc.name,
            cacheMap,
            cacheRequests,
          }),
        ),
        Promise.resolve({
          candidate: undefined,
          diagnostic: getLocalCaptureDiagnostic(slide, doc, itemIndex),
        }),
      ];
    }),
  );
  const candidates = discoveries
    .map((discovery) => discovery.candidate)
    .filter((candidate): candidate is ElectronMediaSurfaceCandidate =>
      Boolean(candidate),
    );
  const diagnostics = discoveries
    .map((discovery) => discovery.diagnostic)
    .filter(
      (diagnostic): diagnostic is ElectronMediaSurfaceCandidateDiagnostic =>
      Boolean(diagnostic),
    );
  const posterUrls = Array.from(
    new Set(
      slides.flatMap((slide) =>
        Array.isArray(slide?.boxes)
          ? slide.boxes.flatMap((box) => {
              const media = box.mediaInfo;
              if (media?.type !== "video" || !media.background) return [];
              const poster =
                media.placeholderImage ||
                media.thumbnail ||
                getImageFromVideoUrl(media.background, {
                  width: 960,
                  height: 540,
                });
              return isTransportSafeMediaUrl(poster) ? [poster] : [];
            })
          : [],
      ),
    ),
  );
  return {
    itemId: doc._id,
    itemName: doc.name,
    itemIndex,
    candidates,
    diagnostics,
    posterUrls,
  };
};

const getChangedDocumentIds = (event: CustomEventInit): string[] => {
  const updates = event.detail;
  if (!Array.isArray(updates)) return [];
  return updates
    .map((update) =>
      update && typeof update._id === "string" ? update._id : "",
    )
    .filter(Boolean);
};

/**
 * Reads the active outline locally in each renderer. This is deliberately a
 * preparation input, not synchronized presentation state: a display may warm
 * its own cache-backed surfaces without changing what any other display shows.
 */
export const useServiceVideoCandidates = ({
  enabled,
  cacheMedia = true,
  outputId,
  currentItemId,
  currentMedia,
  outlineId,
  protectedMediaKeys,
  maxSurfaces,
  performanceClass = "normal",
  scope = "service",
  renderer = "projector",
  controllerProfileId,
  controllerProfileName,
  outlineScope,
  outlineName,
  contextSource,
}: {
  enabled: boolean;
  /** Discovery can be used by a controller manifest publisher without warming its own renderer cache. */
  cacheMedia?: boolean;
  outputId?: string;
  currentItemId?: string;
  currentMedia?: ElectronMediaSurfaceCandidate;
  /** Already-resolved outline for the output's controller scope. */
  outlineId?: string | null;
  protectedMediaKeys?: string[];
  maxSurfaces?: number;
  performanceClass?: ElectronMediaSurfacePerformanceClass;
  scope?: "service" | "current-item";
  renderer?: ElectronMediaDiscoveryRenderer;
  controllerProfileId?: string;
  controllerProfileName?: string;
  outlineScope?: string;
  outlineName?: string;
  contextSource?:
    | "local runtime selection"
    | "persisted ItemLists fallback"
    | "effective mirrored output source";
}): ServiceVideoCandidateResult => {
  const { db, updater } = useContext(ControllerInfoContext) || {};
  const { churchId } = useContext(GlobalInfoContext) || {};
  const [serviceMedia, setServiceMedia] = useState<ServiceItemMedia[]>([]);
  const [currentMediaDiscovery, setCurrentMediaDiscovery] = useState<{
    candidate?: ElectronMediaSurfaceCandidate;
    diagnostic?: ElectronMediaSurfaceCandidateDiagnostic;
  }>({});
  const loadGenerationRef = useRef(0);
  const cacheRequestsRef = useRef(new Map<string, CacheRequestState>());
  const cacheRequestIdRef = useRef(0);
  const hookMountedRef = useRef(true);
  const cacheMapRef = useRef<Record<string, string>>({});
  const [cacheRevision, setCacheRevision] = useState(0);
  const activeListIdRef = useRef<string | undefined>(undefined);
  const serviceItemIdsRef = useRef<Set<string>>(new Set());
  const retryTimerRef = useRef<number | undefined>(undefined);
  const cacheRetryTimersRef = useRef(new Map<string, number>());
  const serviceMediaRef = useRef<ServiceItemMedia[]>([]);
  const activeMediaTargetRef = useRef<string | undefined>(undefined);
  const loadServiceMediaRef = useRef<
    ((isRetry?: boolean) => Promise<void>) | undefined
  >(undefined);
  const outlineRetryAttemptRef = useRef(0);
  const lastLoadTargetRef = useRef<string | undefined>(undefined);
  const lastLoadDbRef = useRef<typeof db>(undefined);
  const lastMissingItemIdsRef = useRef<string[]>([]);
  useEffect(() => {
    hookMountedRef.current = true;
    return () => {
      hookMountedRef.current = false;
    };
  }, []);
  const [outlineLoad, setOutlineLoad] = useState<{
    targetOutlineId?: string | null;
    loadedOutlineId?: string;
    loadedOutlineName?: string;
    state: "loading" | "loaded" | "error" | "retrying";
    error?: string;
    retryAttempt: number;
    retryAt?: number;
    expectedItemCount?: number;
    inventoryState?: "complete" | "incomplete" | "invalid";
    missingItemIds?: string[];
    invalidItemIds?: string[];
  }>({ state: "loading", retryAttempt: 0 });
  const currentItemTargetId =
    scope === "current-item" ? currentItemId : undefined;

  useEffect(() => {
    let active = true;
    if (!currentMedia) {
      setCurrentMediaDiscovery({});
      return () => {
        active = false;
      };
    }
    void buildCandidateDiscovery(
      currentMedia,
      currentItemId,
      cacheMapRef.current,
      cacheRequestsRef.current,
    ).then((result) => {
      if (active) setCurrentMediaDiscovery(result);
    });
    return () => {
      active = false;
    };
  }, [cacheRevision, currentItemId, currentMedia]);

  const loadServiceMedia = useCallback(async (isRetry = false) => {
    const loadTarget = `${churchId ?? "no-church"}:${scope}:${outlineId === undefined ? "fallback" : outlineId ?? "none"}`;
    if (!isRetry && (lastLoadTargetRef.current !== loadTarget || lastLoadDbRef.current !== db)) {
      outlineRetryAttemptRef.current = 0;
      lastMissingItemIdsRef.current = [];
      lastLoadTargetRef.current = loadTarget;
      lastLoadDbRef.current = db;
      // Outline and church identity changes must not briefly publish the old
      // inventory while the replacement PouchDB read is still in flight.
      serviceMediaRef.current = [];
      setServiceMedia([]);
      activeMediaTargetRef.current = undefined;
      if (retryTimerRef.current !== undefined) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = undefined;
      }
      cacheRetryTimersRef.current.forEach((timer) => window.clearTimeout(timer));
      cacheRetryTimersRef.current.clear();
      cacheRequestsRef.current.forEach((request, key) => {
        if (request.state === "retry-scheduled") {
          cacheRequestsRef.current.set(key, { ...request, state: "unavailable" });
        }
      });
    }
    const generation = ++loadGenerationRef.current;
    const apply = (next: ServiceItemMedia[]) => {
      if (generation === loadGenerationRef.current) {
        serviceMediaRef.current = next;
        setServiceMedia(next);
      }
    };
    if (!enabled || !db) {
      outlineRetryAttemptRef.current = 0;
      lastMissingItemIdsRef.current = [];
      if (retryTimerRef.current !== undefined) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = undefined;
      }
      activeListIdRef.current = undefined;
      serviceItemIdsRef.current = new Set();
      apply([]);
      return;
    }

    if (scope === "current-item") {
      setOutlineLoad((current) => ({ ...current, state: "loading", error: undefined }));
      apply([]);
    } else {
      setOutlineLoad((current) => ({
        ...current,
        state: isRetry ? "retrying" : "loading",
        error: undefined,
        retryAt: undefined,
      }));
    }

    try {
      if (scope === "current-item") {
        if (!currentItemTargetId) {
          activeListIdRef.current = undefined;
          serviceItemIdsRef.current = new Set();
          apply([]);
          return;
        }
        const currentDoc = await loadItemWithSongHydration(db, currentItemTargetId);
        if (generation !== loadGenerationRef.current) return;
        activeListIdRef.current = undefined;
        serviceItemIdsRef.current = new Set([currentItemTargetId]);
        if (!isSlideBearingDocument(currentDoc)) {
          apply([]);
          return;
        }
        const currentItemMedia = await getItemMedia(
          currentDoc,
          0,
          cacheMapRef.current,
          cacheRequestsRef.current,
        );
        if (!currentItemMedia) {
          apply([]);
          return;
        }
        apply([currentItemMedia]);
        setOutlineLoad((current) => ({ ...current, state: "loaded", error: undefined }));
        return;
      }
      const lists =
        outlineId === undefined
          ? ((await db.get("ItemLists")) as ItemLists | undefined)
          : undefined;
      if (generation !== loadGenerationRef.current) return;
      // A display must warm the outline owned by its controller. The legacy
      // activeList is only the presentation fallback; using it for every
      // output leaks sanctuary media into auxiliary screens.
      const activeListId =
        outlineId === undefined ? lists?.activeList?._id : outlineId;
      if (activeMediaTargetRef.current && activeMediaTargetRef.current !== activeListId) {
        activeMediaTargetRef.current = undefined;
        serviceMediaRef.current = [];
        apply([]);
      }
      setOutlineLoad((current) => ({
        ...current,
        targetOutlineId: activeListId,
      }));
      if (!activeListId) {
        activeListIdRef.current = undefined;
        serviceItemIdsRef.current = new Set();
        apply([]);
        setOutlineLoad((current) => ({
          ...current,
          state: "loaded",
          loadedOutlineId: undefined,
          loadedOutlineName: undefined,
          error: undefined,
          inventoryState: "complete",
          missingItemIds: [],
          invalidItemIds: [],
        }));
        return;
      }

      const list = (await db.get(activeListId)) as DBItemListDetails;
      if (generation !== loadGenerationRef.current) return;
      if (!list || !Array.isArray(list.items)) {
        throw new Error("selected preparation outline is unavailable");
      }
      const itemIds = list.items
        .map((item) => item._id)
        .filter((itemId): itemId is string => Boolean(itemId));
      if (itemIds.length === 0) {
        activeListIdRef.current = activeListId;
        if (activeMediaTargetRef.current !== activeListId) {
          activeMediaTargetRef.current = activeListId;
          serviceMediaRef.current = [];
        }
        serviceItemIdsRef.current = new Set();
        apply([]);
        setOutlineLoad((current) => ({
          ...current,
          state: "loaded",
          loadedOutlineId: activeListId,
          loadedOutlineName: list.name,
          error: undefined,
          inventoryState: "complete",
          expectedItemCount: 0,
          missingItemIds: [],
          invalidItemIds: [],
        }));
        return;
      }

      const response = (await allDocsByKeysBatched<SlideBearingDocument>(db, itemIds, {
        include_docs: true,
      })) as PouchAllDocsResult;
      if (generation !== loadGenerationRef.current) return;
      const rowsById = new Map(
        (response.rows ?? []).map((row) => {
          const docId = row.doc && typeof row.doc === "object"
            ? (row.doc as { _id?: unknown })._id
            : undefined;
          return [row.key ?? row.id ?? (typeof docId === "string" ? docId : ""), row];
        }),
      );
      const docsById = new Map<string, SlideBearingDocument>();
      const missingItemIds: string[] = [];
      const invalidItemIds: string[] = [];
      for (const itemId of itemIds) {
        const row = rowsById.get(itemId);
        const isHeading = Boolean(
          row?.doc &&
          typeof row.doc === "object" &&
          (row.doc as { type?: unknown }).type === "heading",
        );
        if (row?.value?.deleted || isHeading) {
          continue;
        }
        if (!row || row.error === "not_found" || !row.doc) {
          missingItemIds.push(itemId);
          continue;
        }
        if (!isSlideBearingDocument(row.doc)) {
          invalidItemIds.push(itemId);
          continue;
        }
        docsById.set(itemId, row.doc);
      }
      // The logical row can be a stale pre-migration predecessor. Probe root
      // markers in one bulk read, then hydrate each activated song through the
      // authoritative V2 path before reading any media candidates.
      const uniqueItemIds = [...new Set(itemIds)];
      const rootsResponse = (await allDocsByKeysBatched(db, uniqueItemIds.map(getSongV2RootDocId), {
        include_docs: true,
      })) as PouchAllDocsResult;
      if (generation !== loadGenerationRef.current) return;
      const authoritativeSongIds = new Set<string>();
      const deletedRootSongIds = new Set<string>();
      const unknownRootSongIds = new Set<string>();
      const rootRowsById = new Map((rootsResponse.rows ?? []).map((row) => {
        const docId = row.doc && typeof row.doc === "object"
          ? (row.doc as { _id?: unknown })._id
          : undefined;
        const key = row.key ?? row.id ?? (typeof docId === "string" ? docId : "");
        return [key, row] as const;
      }));
      uniqueItemIds.forEach((songId) => {
        const key = getSongV2RootDocId(songId);
        const row = rootRowsById.get(key);
        if (!row) {
          unknownRootSongIds.add(songId);
          return;
        }
        const identity = getSongV2DocumentIdentity(key);
        if (identity?.kind !== "root") {
          unknownRootSongIds.add(songId);
          return;
        }
        const rootState = classifySongV2RootState(
          row.value?.deleted
            ? { kind: "deleted" }
            : row.error === "not_found"
              ? { kind: "missing" }
              : row.doc
                ? { kind: "found", root: row.doc }
                : { kind: "read-failed" },
        );
        if (rootState === "v2") authoritativeSongIds.add(identity.songId);
        else if (rootState === "unknown") unknownRootSongIds.add(identity.songId);
        else if (row.value?.deleted) deletedRootSongIds.add(identity.songId);
      });
      const v2SongIds = uniqueItemIds.filter(id => authoritativeSongIds.has(id) && !deletedRootSongIds.has(id));
      const v2HydrationErrors = new Set<string>(unknownRootSongIds);
      for (let start = 0; start < v2SongIds.length; start += 4) {
        const batch = v2SongIds.slice(start, start + 4);
        const hydrated = await Promise.all(batch.map(async (songId) => {
          try {
            return [songId, await loadItemWithSongHydration(db, songId)] as const;
          } catch {
            // Keep the activated root authoritative even while children are
            // replicating or the song is logically deleted. Never use its
            // legacy predecessor as a media fallback.
            v2HydrationErrors.add(songId);
            return [songId, undefined] as const;
          }
        }));
        if (generation !== loadGenerationRef.current) return;
        hydrated.forEach(([songId, doc]) => {
          if (doc && isSlideBearingDocument(doc)) {
            docsById.set(songId, doc);
            const missingIndex = missingItemIds.indexOf(songId);
            if (missingIndex >= 0) missingItemIds.splice(missingIndex, 1);
          } else docsById.delete(songId);
        });
      }
      v2HydrationErrors.forEach(songId => {
        docsById.delete(songId);
        if (!missingItemIds.includes(songId)) missingItemIds.push(songId);
      });
      const nextServiceMedia = (
        await Promise.all(
          itemIds.map(async (itemId, itemIndex) => {
            const doc = docsById.get(itemId);
            if (!doc) return undefined;
            return getItemMedia(
              doc,
              itemIndex,
              cacheMapRef.current,
              cacheRequestsRef.current,
            );
          }),
        )
      ).filter((media): media is ServiceItemMedia => Boolean(media));
      if (generation !== loadGenerationRef.current) return;
      activeListIdRef.current = activeListId;
      serviceItemIdsRef.current = new Set(itemIds);
      if (activeMediaTargetRef.current !== activeListId) {
        activeMediaTargetRef.current = activeListId;
        serviceMediaRef.current = [];
      }
      const discoveredById = new Map(nextServiceMedia.map((media) => [media.itemId, media]));
      if (missingItemIds.length > 0) {
        serviceMediaRef.current.forEach((media) => {
          if (authoritativeSongIds.has(media.itemId) || deletedRootSongIds.has(media.itemId)) return;
          if (!discoveredById.has(media.itemId) && !missingItemIds.includes(media.itemId)) return;
          if (!discoveredById.has(media.itemId)) discoveredById.set(media.itemId, media);
        });
      }
      const usableMedia = [...discoveredById.values()].sort((left, right) => left.itemIndex - right.itemIndex);
      apply(usableMedia);
      if (invalidItemIds.length > 0) {
        const message = `Some service items are invalid and could not be prepared (${invalidItemIds.length})`;
        setOutlineLoad((current) => ({
          ...current,
          expectedItemCount: itemIds.length,
          state: "error",
          inventoryState: "invalid",
          invalidItemIds,
          missingItemIds,
          error: message,
          retryAt: undefined,
        }));
        return;
      }
      if (missingItemIds.length > 0) {
        const previousMissing = lastMissingItemIdsRef.current;
        if (missingItemIds.length < previousMissing.length) {
          // A newly replicated document is meaningful progress. Give the
          // remaining missing rows a fresh bounded replication window.
          outlineRetryAttemptRef.current = 0;
          if (retryTimerRef.current !== undefined) {
            window.clearTimeout(retryTimerRef.current);
            retryTimerRef.current = undefined;
          }
        }
        lastMissingItemIdsRef.current = missingItemIds;
        const attemptsFired = outlineRetryAttemptRef.current;
        const retryDelay = INVENTORY_RETRY_DELAYS_MS[attemptsFired];
        if (retryDelay !== undefined) {
          const retryAt = Date.now() + retryDelay;
          setOutlineLoad((current) => ({
            ...current,
            expectedItemCount: itemIds.length,
            targetOutlineId: activeListId,
            state: "retrying",
            inventoryState: "incomplete",
            missingItemIds,
            invalidItemIds: [],
            error: `${missingItemIds.length} service item${missingItemIds.length === 1 ? " is" : "s are"} not available from local replication yet`,
            retryAttempt: attemptsFired + 1,
            retryAt,
          }));
          if (retryTimerRef.current === undefined) {
            const retryTarget = loadTarget;
            const retryDb = db;
            retryTimerRef.current = window.setTimeout(() => {
              retryTimerRef.current = undefined;
              if (lastLoadTargetRef.current !== retryTarget || lastLoadDbRef.current !== retryDb) return;
              outlineRetryAttemptRef.current += 1;
              void loadServiceMediaRef.current?.(true);
            }, retryDelay);
          }
        } else {
          setOutlineLoad((current) => ({
            ...current,
            expectedItemCount: itemIds.length,
            targetOutlineId: activeListId,
            state: "error",
            inventoryState: "incomplete",
            missingItemIds,
            error: `${missingItemIds.length} service item${missingItemIds.length === 1 ? " is" : "s are"} still missing after retries`,
            retryAttempt: attemptsFired,
            retryAt: undefined,
          }));
        }
        return;
      }
      setOutlineLoad((current) => ({
        ...current,
        expectedItemCount: itemIds.length,
        state: "loaded",
        loadedOutlineId: activeListId,
        loadedOutlineName: list.name,
        error: undefined,
        retryAttempt: 0,
        retryAt: undefined,
        inventoryState: "complete",
        missingItemIds: [],
        invalidItemIds: [],
      }));
      if (retryTimerRef.current !== undefined) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = undefined;
      }
      lastMissingItemIdsRef.current = [];
      outlineRetryAttemptRef.current = 0;
    } catch (error) {
      if (generation !== loadGenerationRef.current) return;
      if (scope === "current-item") {
        apply([]);
        setOutlineLoad((current) => ({
          ...current,
          state: "error",
          error: error instanceof Error ? error.message : String(error),
        }));
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      const attemptsFired = outlineRetryAttemptRef.current;
      const retryDelay = INVENTORY_RETRY_DELAYS_MS[attemptsFired];
      if (retryDelay !== undefined) {
        const retryAt = Date.now() + retryDelay;
        setOutlineLoad((current) => ({
          ...current,
          state: "retrying",
          inventoryState: scope === "service" ? "incomplete" : current.inventoryState,
          error: message,
          retryAttempt: attemptsFired + 1,
          retryAt,
        }));
        if (retryTimerRef.current === undefined) {
          const retryTarget = loadTarget;
          const retryDb = db;
          retryTimerRef.current = window.setTimeout(() => {
            retryTimerRef.current = undefined;
            if (lastLoadTargetRef.current !== retryTarget || lastLoadDbRef.current !== retryDb) return;
            outlineRetryAttemptRef.current += 1;
            void loadServiceMediaRef.current?.(true);
          }, retryDelay);
        }
      } else {
        setOutlineLoad((current) => ({
          ...current,
          state: "error",
          inventoryState: scope === "service" ? "incomplete" : current.inventoryState,
          error: message,
          retryAttempt: attemptsFired,
          retryAt: undefined,
        }));
      }
    }
  }, [churchId, currentItemTargetId, db, enabled, outlineId, scope]);

  loadServiceMediaRef.current = loadServiceMedia;

  useEffect(() => {
    void loadServiceMedia();
    const cacheRetryTimers = cacheRetryTimersRef.current;
    return () => {
      loadGenerationRef.current += 1;
      if (retryTimerRef.current !== undefined) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = undefined;
      }
      cacheRetryTimers.forEach((timer) => window.clearTimeout(timer));
      cacheRetryTimers.clear();
    };
  }, [loadServiceMedia]);

  useEffect(() => {
    if (!enabled || !cacheMedia || !window.electronAPI?.ensureMediaCached) return;
    const diagnosticsByKey = new Map<string, ElectronMediaSurfaceCandidateDiagnostic>();
    [
      ...serviceMedia.flatMap((item) => item.diagnostics),
      ...(currentMediaDiscovery.diagnostic
        ? [currentMediaDiscovery.diagnostic]
        : []),
    ].forEach((diagnostic) => {
      if (!diagnosticsByKey.has(diagnostic.mediaKey)) {
        diagnosticsByKey.set(diagnostic.mediaKey, diagnostic);
      }
    });
    const availableSources = new Map(
      [...diagnosticsByKey.values()].map((diagnostic) => [
        diagnostic.mediaKey,
        diagnostic.originalSource,
      ]),
    );
    const activeSourceUrls = new Set(
      [...availableSources.values()].filter((source): source is string => Boolean(source)),
    );
    cacheMapRef.current = Object.fromEntries(
      Object.entries(cacheMapRef.current).filter(([source]) => activeSourceUrls.has(source)),
    );
    const clearCacheRetryTimer = (mediaKey: string) => {
      const timer = cacheRetryTimersRef.current.get(mediaKey);
      if (timer === undefined) return;
      cacheRetryTimersRef.current.delete(mediaKey);
      if (![...cacheRetryTimersRef.current.values()].includes(timer)) {
        window.clearTimeout(timer);
      }
    };
    cacheRetryTimersRef.current.forEach((_, mediaKey) => {
      if (!availableSources.has(mediaKey)) {
        clearCacheRetryTimer(mediaKey);
        cacheRequestsRef.current.delete(mediaKey);
      }
    });
    cacheRequestsRef.current.forEach((request, mediaKey) => {
      if (!availableSources.has(mediaKey)) {
        cacheRequestsRef.current.delete(mediaKey);
        return;
      }
      const source = availableSources.get(mediaKey);
      if (source && request.source && request.source !== source) {
        clearCacheRetryTimer(mediaKey);
        cacheRequestsRef.current.delete(mediaKey);
      }
    });
    const currentServiceIndex = serviceMedia.find(
      (item) => item.itemId === currentItemId,
    )?.itemIndex;
    const orderedServiceMedia = [...serviceMedia].sort((left, right) => {
      const leftDistance =
        currentServiceIndex == null
          ? Number.MAX_SAFE_INTEGER
          : Math.abs(left.itemIndex - currentServiceIndex);
      const rightDistance =
        currentServiceIndex == null
          ? Number.MAX_SAFE_INTEGER
          : Math.abs(right.itemIndex - currentServiceIndex);
      return leftDistance - rightDistance || left.itemIndex - right.itemIndex;
    });
    const orderedKeys = [
      ...(currentMediaDiscovery.diagnostic
        ? [currentMediaDiscovery.diagnostic.mediaKey]
        : []),
      ...orderedServiceMedia.flatMap((item) =>
        item.diagnostics.map((diagnostic) => diagnostic.mediaKey),
      ),
    ];
    const pending = Array.from(new Set(orderedKeys))
      .map((mediaKey) => diagnosticsByKey.get(mediaKey))
      .filter(
        (diagnostic): diagnostic is ElectronMediaSurfaceCandidateDiagnostic =>
          Boolean(
            diagnostic &&
              (diagnostic.cacheStatus === "pending" ||
                diagnostic.cacheStatus === "cache-in-progress") &&
              (diagnostic.sourceKind === "hls" ||
                diagnostic.sourceKind === "remote"),
          ),
      );
    const requests = pending.filter(
      (
        diagnostic,
      ): diagnostic is ElectronMediaSurfaceCandidateDiagnostic & { originalSource: string } => {
        if (!diagnostic.originalSource) return false;
        const current = cacheRequestsRef.current.get(diagnostic.mediaKey);
        if (current?.state === "in-flight" || current?.state === "succeeded") {
          return false;
        }
        const attempt = (current?.attempt ?? 0) + 1;
        const requestId = ++cacheRequestIdRef.current;
        cacheRequestsRef.current.set(diagnostic.mediaKey, {
          requestId,
          state: "in-flight",
          source: diagnostic.originalSource,
          attempt,
          lastResult: `cache request in progress (attempt ${attempt}/${MAX_CACHE_ATTEMPTS})`,
        });
        return true;
      },
    );
    if (!requests.length) return;
    const requestIds = new Map(
      requests.map((request) => [
        request.mediaKey,
        cacheRequestsRef.current.get(request.mediaKey)!.requestId,
      ]),
    );
    const isCurrentRequest = (request: ElectronMediaSurfaceCandidateDiagnostic) => {
      const current = cacheRequestsRef.current.get(request.mediaKey);
      return current?.requestId === requestIds.get(request.mediaKey);
    };

    const ensureMediaCached = window.electronAPI.ensureMediaCached;
    const scheduleCacheRetry = (batchRequests: typeof requests) => {
      const retryRequests = batchRequests.filter((request) => {
        const current = cacheRequestsRef.current.get(request.mediaKey);
        return isCurrentRequest(request) && current?.state === "retry-scheduled";
      });
      if (!retryRequests.length) return false;
      const retryAt = Math.max(
        ...retryRequests.map(
          (request) =>
            cacheRequestsRef.current.get(request.mediaKey)?.retryAt ?? Date.now(),
        ),
      );
      const timer = window.setTimeout(() => {
        const readyRequests = retryRequests.filter((request) => {
          if (cacheRetryTimersRef.current.get(request.mediaKey) !== timer) return false;
          const current = cacheRequestsRef.current.get(request.mediaKey);
          if (
            !current ||
            current.requestId !== requestIds.get(request.mediaKey) ||
            current.state !== "retry-scheduled"
          ) return false;
          cacheRequestsRef.current.set(request.mediaKey, {
            ...current,
            state: "retry-ready",
          });
          return true;
        });
        retryRequests.forEach((request) => {
          if (cacheRetryTimersRef.current.get(request.mediaKey) === timer) {
            cacheRetryTimersRef.current.delete(request.mediaKey);
          }
        });
        if (readyRequests.length > 0) {
          void loadServiceMediaRef.current?.();
        }
      }, Math.max(0, retryAt - Date.now()));
      retryRequests.forEach((request) => {
        const previousTimer = cacheRetryTimersRef.current.get(request.mediaKey);
        if (previousTimer !== undefined && previousTimer !== timer) {
          clearCacheRetryTimer(request.mediaKey);
        }
        cacheRetryTimersRef.current.set(request.mediaKey, timer);
      });
      return true;
    };
    const publishBatchResult = (
      batch: string[],
      result: { cacheMap: Record<string, string> } | { error: string },
    ) => {
      const batchSources = new Set(batch);
      const batchRequests = requests.filter((request) => batchSources.has(request.originalSource));
      const ownedRequests = batchRequests.filter(isCurrentRequest);
      if (!ownedRequests.length) return;
      const resolvedBySource: Record<string, string> = {};
      const failedBySource = new Map<string, string>();
      if ("error" in result) {
        batch.forEach((source) => failedBySource.set(source, result.error));
      } else Object.assign(resolvedBySource, result.cacheMap);
      const ownedSources = new Set(ownedRequests.map((request) => request.originalSource));
      cacheMapRef.current = {
        ...cacheMapRef.current,
        ...Object.fromEntries(
          Object.entries(resolvedBySource).filter(([source]) => ownedSources.has(source)),
        ),
      };
      ownedRequests.forEach((request) => {
        const current = cacheRequestsRef.current.get(request.mediaKey);
        if (!isCurrentRequest(request) || !current || current.state !== "in-flight") return;
        const resolved = resolvedBySource[request.originalSource];
        if (resolved && isPlayableMediaSource(resolved) && !isHLSVideoSource(resolved)) {
          cacheRequestsRef.current.set(request.mediaKey, {
            requestId: current.requestId,
            state: "succeeded",
            source: request.originalSource,
            attempt: current.attempt,
            lastResult: "cached finite rendition available",
          });
          return;
        }
        const isMux =
          isMuxVideoSource(request.originalSource) &&
          isHLSVideoSource(request.originalSource);
        const attempt = current.attempt;
        const batchError = failedBySource.get(request.originalSource);
        if (isMux && attempt < MAX_CACHE_ATTEMPTS) {
          const retryAt = Date.now() + CACHE_RETRY_DELAYS_MS[attempt - 1];
          cacheRequestsRef.current.set(request.mediaKey, {
            requestId: current.requestId,
            state: "retry-scheduled",
            source: request.originalSource,
            attempt,
            retryAt,
            lastResult: batchError
              ? `cache request failed (${batchError}); retry ${attempt}/${MAX_CACHE_ATTEMPTS} scheduled`
              : `Mux finite rendition returned no cache entry; retry ${attempt}/${MAX_CACHE_ATTEMPTS} scheduled`,
          });
        } else {
          cacheRequestsRef.current.set(request.mediaKey, {
            requestId: current.requestId,
            state: "unavailable",
            source: request.originalSource,
            attempt,
            lastResult: batchError
              ? `cache unavailable (${batchError}); fallback-only`
              : isMux
                ? `Mux finite rendition unavailable after ${attempt}/${MAX_CACHE_ATTEMPTS} attempts; fallback-only`
                : "finite cache unavailable; fallback-only",
          });
        }
      });
      if (hookMountedRef.current && ownedRequests.some(isCurrentRequest)) {
        setCacheRevision((revision) => revision + 1);
        scheduleCacheRetry(ownedRequests);
        // The Electron result includes a fresh map; rerunning discovery makes
        // the cache-backed source visible to the pool without a page reload.
        void loadServiceMediaRef.current?.();
      }
    };
    chunkMediaCacheUrls([
      ...new Set(requests.map((diagnostic) => diagnostic.originalSource)),
    ]).forEach((batch) => {
      void Promise.resolve()
        .then(() => ensureMediaCached(batch))
        .then((result) => ({
          cacheMap: Object.fromEntries(
            batch.flatMap((source) => result.cacheMap[source]
              ? [[source, result.cacheMap[source]]]
              : []),
          ),
        }))
        .catch((error) => ({
          error: error instanceof Error ? error.message : String(error),
        }))
        .then((result) => publishBatchResult(batch, result));
    });
  }, [
    currentItemId,
    cacheMedia,
    currentMediaDiscovery.diagnostic,
    enabled,
    serviceMedia,
  ]);

  const handleUpdate = useCallback(
    (event: CustomEventInit) => {
      const ids = getChangedDocumentIds(event);
      if (
        ids.length === 0 ||
        ids.includes("ItemLists") ||
        ids.includes(activeListIdRef.current ?? "") ||
        ids.some((id) => serviceItemIdsRef.current.has(id) ||
          serviceItemIdsRef.current.has(getSongV2DocumentIdentity(id)?.songId ?? ""))
      ) {
        void loadServiceMedia();
      }
    },
    [loadServiceMedia],
  );

  useEffect(() => {
    if (!enabled || !updater) return;
    updater.addEventListener("update", handleUpdate);
    return () => updater.removeEventListener("update", handleUpdate);
  }, [enabled, handleUpdate, updater]);

  useGlobalBroadcast(handleUpdate);

  useEffect(() => {
    if (!enabled) return;
    return subscribeLocalVideoFileChanges((assetId) => {
      const prefix = `local-video:${assetId}:`;
      if (outlineLoad.state !== "loaded" || serviceMediaRef.current.length === 0 ||
          serviceMediaRef.current.some((item) => [...item.candidates, ...item.diagnostics].some((candidate) => candidate.mediaKey.startsWith(prefix)))) {
        void loadServiceMedia();
      }
    });
  }, [enabled, loadServiceMedia, outlineLoad.state]);

  useEffect(() => subscribeToElectronMediaSurfaceDiagnostics(
    () => undefined,
    undefined,
    (request) => {
      if (request.outputId !== outputId) return;
      const targetKeys = new Set(request.mediaKeys);
      cacheRequestsRef.current.forEach((requestState, mediaKey) => {
        if (
          (targetKeys.size === 0 || targetKeys.has(mediaKey)) &&
          requestState.state === "unavailable"
        ) {
          const timer = cacheRetryTimersRef.current.get(mediaKey);
          if (timer !== undefined) window.clearTimeout(timer);
          cacheRetryTimersRef.current.delete(mediaKey);
          cacheRequestsRef.current.delete(mediaKey);
        }
      });
      void loadServiceMediaRef.current?.();
    },
  ), [outputId]);

  useEffect(() => {
    const retryUnavailableMuxCaches = () => {
      if (document.visibilityState !== "visible") return;
      let resetAny = false;
      cacheRequestsRef.current.forEach((request, mediaKey) => {
        if (
          request.state === "unavailable" &&
          request.source &&
          isMuxVideoSource(request.source) &&
          isHLSVideoSource(request.source)
        ) {
          cacheRequestsRef.current.delete(mediaKey);
          resetAny = true;
        }
      });
      if (resetAny) void loadServiceMediaRef.current?.();
    };
    document.addEventListener("visibilitychange", retryUnavailableMuxCaches);
    return () => document.removeEventListener("visibilitychange", retryUnavailableMuxCaches);
  }, []);

  const posterUrls = useMemo(() => {
    const currentItemIndex = serviceMedia.find(
      (item) => item.itemId === currentItemId,
    )?.itemIndex;
    return Array.from(
      new Set(
        [...serviceMedia]
          .sort((left, right) => {
            if (currentItemIndex == null) {
              return left.itemIndex - right.itemIndex;
            }
            return (
              Math.abs(left.itemIndex - currentItemIndex) -
                Math.abs(right.itemIndex - currentItemIndex) ||
              left.itemIndex - right.itemIndex
            );
          })
          .flatMap((item) => item.posterUrls),
      ),
    ).slice(0, 8);
  }, [currentItemId, serviceMedia]);

  const candidateResult = useMemo(() => {
    const candidates = serviceMedia.flatMap((item) => item.candidates);
    const diagnostics: ElectronMediaSurfaceCandidateDiagnostic[] = serviceMedia
      .flatMap((item) => item.diagnostics)
      .map((diagnostic) => ({
        ...diagnostic,
        isCurrentItem:
          diagnostic.isCurrentItem ?? diagnostic.itemId === currentItemId,
      }));
    // Finite current media is already known from the live lane. Include it
    // synchronously so a transition cannot begin on the fallback while the
    // asynchronous local-path lookup is still settling.
    const immediateCurrentCandidate =
      currentMedia &&
      !isHLSVideoSource(currentMedia.source) &&
      isPlayableMediaSource(currentMedia.source)
        ? currentMedia
        : undefined;
    const currentCandidate =
      currentMediaDiscovery.candidate ?? immediateCurrentCandidate;
    if (currentCandidate) candidates.unshift(currentCandidate);
    if (currentMediaDiscovery.diagnostic) {
      diagnostics.unshift({
        ...currentMediaDiscovery.diagnostic,
        isCurrentItem:
          currentMediaDiscovery.diagnostic.isCurrentItem ??
          currentMediaDiscovery.diagnostic.itemId === currentItemId,
      });
    }
    const diagnosticsByKey = new Map<
      string,
      ElectronMediaSurfaceCandidateDiagnostic
    >();
    diagnostics.forEach((diagnostic) => {
      const previous = diagnosticsByKey.get(diagnostic.mediaKey);
      if (
        !previous ||
        (diagnostic.status === "eligible" && previous.status !== "eligible")
      ) {
        diagnosticsByKey.set(diagnostic.mediaKey, diagnostic);
      }
    });
    const selected = selectElectronMediaSurfaceCandidates({
      candidates,
      currentMediaKey: currentMedia?.mediaKey,
      currentItemId,
      protectedMediaKeys,
      maxSurfaces,
      performanceClass,
    });
    const discoveryItems = serviceMedia.map((item) => {
      const videos = new Map<string, ElectronMediaSurfaceCandidateDiagnostic>();
      item.diagnostics.forEach((diagnostic) => {
        const previous = videos.get(diagnostic.mediaKey);
        if (
          !previous ||
          (diagnostic.status === "eligible" && previous.status !== "eligible")
        ) {
          videos.set(diagnostic.mediaKey, diagnostic);
        }
      });
      return {
        itemIndex: item.itemIndex,
        itemId: item.itemId,
        itemName: item.itemName,
        videos: [...videos.values()].map((diagnostic) => ({
          mediaKey: diagnostic.mediaKey,
          source: diagnostic.resolvedSource ?? diagnostic.originalSource,
          originalSource: diagnostic.originalSource,
          transportSource: diagnostic.transportSource,
          resolvedSource: diagnostic.resolvedSource,
          sourceKind: diagnostic.sourceKind,
          status: diagnostic.status,
          cacheStatus: diagnostic.cacheStatus,
        })),
      };
    });
    const finiteVideoKeys = new Set(
      diagnostics
        .filter((diagnostic) => diagnostic.status === "eligible")
        .map((diagnostic) => diagnostic.mediaKey),
    );
    const discovery: ElectronMediaDiscovery = {
      renderer,
      outputId,
      controllerProfileId,
      controllerProfileName,
      outlineScope,
      outlineId: outlineLoad.loadedOutlineId,
      outlineName: outlineLoad.loadedOutlineName,
      targetOutlineId:
        outlineId === undefined ? outlineLoad.targetOutlineId : outlineId,
      targetOutlineName: outlineName,
      loadedOutlineId: outlineLoad.loadedOutlineId,
      loadedOutlineName: outlineLoad.loadedOutlineName,
      outlineLoadState: outlineLoad.state,
      outlineLoadError: outlineLoad.error,
      outlineRetryAttempt: outlineLoad.retryAttempt,
      outlineRetryAt: outlineLoad.retryAt,
      inventoryState: outlineLoad.inventoryState ?? "complete",
      missingItemIds: outlineLoad.missingItemIds ?? [],
      invalidItemIds: outlineLoad.invalidItemIds ?? [],
      contextSource,
      currentItemId,
      expectedItemCount: outlineLoad.expectedItemCount ?? serviceMedia.length,
      itemCount: serviceMedia.length,
      uniqueVideoInventoryCount: new Set(
        discoveryItems.flatMap((item) => item.videos.map((video) => video.mediaKey)),
      ).size,
      finitePlayableSourceCount: diagnosticsByKey.size === 0
        ? 0
        : new Set(
            [...diagnosticsByKey.values()]
              .filter((diagnostic) => diagnostic.status === "eligible")
              .map((diagnostic) => diagnostic.mediaKey),
          ).size,
      pendingHlsCacheCount: new Set(
        [...diagnosticsByKey.values()]
          .filter((diagnostic) => diagnostic.status === "pending-cache")
          .map((diagnostic) => diagnostic.mediaKey),
      ).size,
      intentionallyExcludedVideoCount: new Set(
        [...diagnosticsByKey.values()]
          .filter((diagnostic) => diagnostic.status === "excluded")
          .map((diagnostic) => diagnostic.mediaKey),
      ).size,
      uniqueFiniteVideoCount: finiteVideoKeys.size,
      items: discoveryItems,
    };
    return {
      allCandidates: candidates,
      candidates: selected,
      diagnostics: [...diagnosticsByKey.values()],
      discovery,
      poolCapacity: Math.max(
        0,
        resolveElectronMediaSurfaceBudget(performanceClass, maxSurfaces).budget,
      ),
      performanceClass,
      posterUrls,
    };
  }, [
    controllerProfileId,
    controllerProfileName,
    currentItemId,
    currentMedia,
    maxSurfaces,
    performanceClass,
    outlineId,
    outlineName,
    outlineLoad,
    contextSource,
    posterUrls,
    outlineScope,
    outputId,
    protectedMediaKeys,
    serviceMedia,
    currentMediaDiscovery,
    renderer,
  ]);

  return candidateResult;
};
