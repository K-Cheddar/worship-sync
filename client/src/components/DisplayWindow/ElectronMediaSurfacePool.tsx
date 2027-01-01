import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  advancePreparedVideoSurface,
  beginPreparedVideoSurface,
  disposePreparedVideoSurface,
  getPreparedVideoSurfaceErrorMessage,
  initialPreparedVideoSurfaceState,
  type PreparedVideoSurfaceState,
} from "../../utils/preparedVideoSurfaceState";
import {
  type ElectronMediaSurfaceCandidate,
  type ElectronMediaSurfacePerformanceClass,
  type ElectronMediaSurfaceView,
} from "../../utils/electronMediaSurfacePool";
import {
  publishElectronMediaSurfaceDiagnostics,
  subscribeToElectronMediaSurfaceDiagnostics,
  summarizeElectronMediaSurfaceDiagnostics,
  type ElectronMediaSurfaceCandidateDiagnostic,
  type ElectronMediaSurfaceDiagnostic,
  type ElectronMediaDiscovery,
  type ElectronMediaDiscoveryRenderer,
  type VideoTransitionPath,
} from "../../utils/electronMediaSurfaceDiagnostics";
import {
  createVideoPreviewReporter,
  isVideoPlaybackComplete,
  subscribeVideoPreviewCommands,
  resolveVideoCueDrift,
  resolveVideoCueCorrection,
  resolveVideoPlaybackPosition,
  VIDEO_CUE_DRIFT_TOLERANCE_SECONDS,
  VIDEO_CUE_RATE_CORRECTION_MAX_DURATION_MS,
} from "../../utils/videoBackgroundPlayback";
import { isHLSVideoSource } from "../../utils/isInstantVideoSource";
import {
  assignPlayableVideoSource,
  areEquivalentMediaSources,
  isPlayableMediaSource,
} from "../../utils/mediaSource";
import { parseLocalVideoFileAssetId } from "../../utils/localVideoFileAssets";
import { acquireLocalVideoFileUrl } from "../../utils/localVideoFileUrlCache";
import {
  isAdvancingMediaFrame,
  type MediaSurfaceFrameMetadata,
  type MediaSurfaceLifecyclePhase,
  type MediaSurfaceStatus,
} from "../../utils/mediaSurfaceLifecycle";

type SurfaceDiagnostic = ElectronMediaSurfaceDiagnostic;

type ElectronMediaSurfacePoolProps = {
  enabled: boolean;
  candidates: ElectronMediaSurfaceCandidate[];
  candidateDiagnostics?: ElectronMediaSurfaceCandidateDiagnostic[];
  views: ElectronMediaSurfaceView[];
  /** One authoritative lifecycle event stream shared by output and editor preview. */
  onStatusChange?: (status: MediaSurfaceStatus) => void;
  route?: string;
  role?: string;
  outlineId?: string | null;
  onReadyChange?: (mediaKey: string, ready: boolean) => void;
  onGeometryReadyChange?: (mediaKey: string, ready: boolean) => void;
  onFirstAdvancingFrameChange?: (mediaKey: string, observed: boolean) => void;
  onPreparationFailure?: (mediaKey: string, reason: string) => void;
  onSurfaceElement?: (mediaKey: string, element: HTMLDivElement | null) => void;
  onDiagnosticChange?: (diagnostic: SurfaceDiagnostic) => void;
  transitionStart?: { mediaKey: string; timestamp: number };
  transitionComplete?: { mediaKey: string; timestamp: number };
  lastSendPath?: VideoTransitionPath;
  lastMediaKey?: string;
  posterShown?: boolean;
  outputId?: string;
  windowRole?: string;
  transitionDurationMs?: number;
  preparationSource?: "local-pouchdb" | "server-manifest" | "cached-manifest" | "local-fallback";
  manifestRevision?: number;
  manifestOutlineId?: string | null;
  manifestOutlineName?: string;
  manifestPublishedAt?: number;
  discovery?: ElectronMediaDiscovery;
  poolCapacity?: number;
  performanceClass?: ElectronMediaSurfacePerformanceClass;
};

const PRESENTED_FRAME_TIMEOUT_MS = 5000;
const PREPARATION_WATCHDOG_MS = PRESENTED_FRAME_TIMEOUT_MS;

const NOOP = () => undefined;

const rendererForWindowRole = (
  windowRole: string | undefined,
): ElectronMediaDiscoveryRenderer =>
  windowRole === "editor" || windowRole === "local-preparation"
    ? "editor"
    : "projector";

type SurfaceRect = { x: number; y: number; width: number; height: number };

const snapshotRect = (element: Element | null): SurfaceRect | undefined => {
  if (!element) return undefined;
  const rect = element.getBoundingClientRect();
  return {
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
  };
};

const surfaceStateForPhase = (
  phase: PreparedVideoSurfaceState["phase"],
): SurfaceDiagnostic["surfaceState"] => {
  if (phase === "ready") return "READY";
  if (phase === "playing") return "ACTIVE";
  if (["loading", "preparing", "resetting"].includes(phase)) {
    return "PREPARING";
  }
  return "COLD";
};

const surfaceStateForLifecycle = (
  phase: MediaSurfaceLifecyclePhase,
): SurfaceDiagnostic["surfaceState"] => {
  if (phase === "active-playing") return "ACTIVE";
  if (phase === "ready-paused") return "READY";
  if (phase === "candidate" || phase === "error" || phase === "disposed") return "COLD";
  return "PREPARING";
};

const isImmediateSurfaceSource = (source: string): boolean =>
  source.startsWith("media-cache://") ||
  source.startsWith("worshipsync-media://");

type CancellableWait<T> = {
  promise: Promise<T>;
  cancel: (reason?: Error) => void;
};

const waitForVideoEvent = (
  video: HTMLVideoElement,
  event: "loadedmetadata" | "seeked",
): CancellableWait<void> => {
  let cancelWait: (reason?: Error) => void = () => undefined;
  const promise = new Promise<void>((resolve, reject) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const failed = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("video element error"));
    };
    const cancelled = (reason: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(reason);
    };
    const cleanup = () => {
      video.removeEventListener(event, done);
      video.removeEventListener("error", failed);
    };
    cancelWait = (reason = new Error(`${event} wait cancelled`)) => cancelled(reason);
    video.addEventListener(event, done, { once: true });
    video.addEventListener("error", failed, { once: true });
  });
  return { promise, cancel: (reason) => cancelWait(reason) };
};

const waitForPresentedFrame = (
  video: HTMLVideoElement,
): CancellableWait<void> => {
  const frameVideo = video as VideoWithFrameMetadata;
  let frameRequest: number | undefined;
  let animationFrames: number[] = [];
  let cancelWait: (reason?: Error) => void = () => undefined;
  const promise = new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      if (frameRequest != null) frameVideo.cancelVideoFrameCallback?.(frameRequest);
      frameRequest = undefined;
      animationFrames.forEach((id) => window.cancelAnimationFrame(id));
      animationFrames = [];
    };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    cancelWait = (reason = new Error("presented-frame wait cancelled")) => finish(reason);
    if (frameVideo.requestVideoFrameCallback) {
      frameRequest = frameVideo.requestVideoFrameCallback(() => finish());
      return;
    }
    const requestNext = () => {
      const id = window.requestAnimationFrame(() => {
        animationFrames = animationFrames.filter((frameId) => frameId !== id);
        if (settled) return;
        // Match the previous two-frame paint fallback, while keeping both
        // handles owned so cancellation can release either queued callback.
        if (animationFrames.length === 0 && !presentedFallbackStarted) {
          presentedFallbackStarted = true;
          requestNext();
        } else {
          finish();
        }
      });
      animationFrames.push(id);
    };
    let presentedFallbackStarted = false;
    requestNext();
  });
  return { promise, cancel: (reason) => cancelWait(reason) };
};

type VideoWithFrameMetadata = HTMLVideoElement & {
  requestVideoFrameCallback?: (
    callback: (now: number, metadata: VideoFrameCallbackMetadata) => void,
  ) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
  getVideoPlaybackQuality?: () => { totalVideoFrames?: number };
};

const readFrameMetadata = (
  video: HTMLVideoElement,
  metadata?: Partial<VideoFrameCallbackMetadata>,
): MediaSurfaceFrameMetadata => {
  const quality = (video as VideoWithFrameMetadata).getVideoPlaybackQuality?.();
  return {
    mediaTime: metadata?.mediaTime,
    expectedDisplayTime: metadata?.expectedDisplayTime,
    presentedFrames:
      metadata?.presentedFrames ?? quality?.totalVideoFrames,
    currentTime: Number.isFinite(video.currentTime)
      ? video.currentTime
      : undefined,
  };
};

/** A frame callback alone is not evidence that playback advanced. */
const waitForAdvancingFrame = (
  video: HTMLVideoElement,
): Promise<MediaSurfaceFrameMetadata> =>
  new Promise((resolve, reject) => {
    const frameVideo = video as VideoWithFrameMetadata;
    const baseline = readFrameMetadata(video);
    let settled = false;
    let frameRequest: number | undefined;
    let animationFrame: number | undefined;
    const cleanup = () => {
      if (frameRequest != null) frameVideo.cancelVideoFrameCallback?.(frameRequest);
      frameRequest = undefined;
      if (animationFrame != null) window.cancelAnimationFrame(animationFrame);
      animationFrame = undefined;
      video.removeEventListener("ended", handleEnded);
    };
    const timeoutId = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("advancing-frame timeout"));
    }, PRESENTED_FRAME_TIMEOUT_MS);

    const finish = (metadata: MediaSurfaceFrameMetadata) => {
      if (settled || (!isAdvancingMediaFrame(baseline, metadata) &&
        !isVideoPlaybackComplete(video.loop, video.currentTime, video.duration))) return false;
      settled = true;
      window.clearTimeout(timeoutId);
      cleanup();
      resolve(metadata);
      return true;
    };

    const handleEnded = () => { finish(readFrameMetadata(video)); };
    video.addEventListener("ended", handleEnded);

    const requestNext = () => {
      if (settled) return;
      if (frameVideo.requestVideoFrameCallback) {
        frameRequest = frameVideo.requestVideoFrameCallback((_now, metadata) => {
          if (!finish(readFrameMetadata(video, metadata))) requestNext();
        });
        return;
      }
      const check = () => {
        if (!finish(readFrameMetadata(video)) && !settled) {
          animationFrame = window.requestAnimationFrame(check);
        }
      };
      animationFrame = window.requestAnimationFrame(check);
    };

    requestNext();
  });

const seekToBeginning = async (video: HTMLVideoElement): Promise<void> => {
  if (video.currentTime !== 0) {
    const seeked = waitForVideoEvent(video, "seeked");
    video.currentTime = 0;
    await withPreparationWatchdog(seeked, "playback");
  }
};

/**
 * Establishes the frame that READY promises to retain. The seek, decode, and
 * presentation all happen before the pause; pausing and then seeking again
 * would invalidate the exact frame used to establish readiness.
 */
const settlePreparedStartingFrame = async (
  video: HTMLVideoElement,
): Promise<void> => {
  await seekToBeginning(video);
  await withPreparationWatchdog(
    Promise.resolve(video.play()),
    "presented-frame",
  );
  await withPreparationWatchdog(waitForPresentedFrame(video), "presented-frame");
  video.pause();
};

const resolveSurfaceSource = async (
  source: string,
): Promise<{ source?: string; sourceKind: "cache" | "local" | "remote" }> => {
  const localAssetId = parseLocalVideoFileAssetId(source);
  if (localAssetId) {
    const lease = acquireLocalVideoFileUrl(localAssetId);
    try {
      const localSource = await withPreparationWatchdog(lease.url, "source");
      return localSource && isPlayableMediaSource(localSource)
        ? { source: localSource, sourceKind: "local" }
        : { sourceKind: "local" };
    } finally {
      lease.release();
    }
  }
  if (isImmediateSurfaceSource(source)) {
    if (isHLSVideoSource(source)) return { sourceKind: "cache" };
    return {
      source,
      sourceKind: source.startsWith("media-cache://") ? "cache" : "local",
    };
  }
  if (!isPlayableMediaSource(source)) return { sourceKind: "remote" };
  if (!window.electronAPI?.getLocalMediaPath) {
    return isHLSVideoSource(source)
      ? { sourceKind: "remote" }
      : { source, sourceKind: "remote" };
  }
  const localSource = await withPreparationWatchdog(
    window.electronAPI.getLocalMediaPath(source),
    "source",
  );
  if (!localSource) {
    return isHLSVideoSource(source)
      ? { sourceKind: "remote" }
      : { source, sourceKind: "remote" };
  }
  if (isHLSVideoSource(localSource) || !isPlayableMediaSource(localSource)) {
    return { sourceKind: "remote" };
  }
  return {
    source: localSource,
    sourceKind: localSource.startsWith("media-cache://") ? "cache" : "local",
  };
};

const withPreparationWatchdog = async <T,>(
  operation: Promise<T> | CancellableWait<T>,
  stage: "source" | "metadata" | "playback" | "presented-frame",
): Promise<T> => {
  const isWait = (value: Promise<T> | CancellableWait<T>): value is CancellableWait<T> =>
    typeof (value as CancellableWait<T>).cancel === "function";
  const wait = isWait(operation) ? operation : undefined;
  const promise = wait?.promise ?? operation as Promise<T>;
  return new Promise<T>((resolve, reject) => {
    const timeoutId = window.setTimeout(
      () => {
        const error = new Error(`${stage} preparation watchdog timeout`);
        wait?.cancel(error);
        reject(error);
      },
      PREPARATION_WATCHDOG_MS,
    );
    promise.then(
      (value) => {
        window.clearTimeout(timeoutId);
        resolve(value);
      },
      (error) => {
        window.clearTimeout(timeoutId);
        reject(error);
      },
    );
  });
};

const PreparedSurface = ({
  candidate,
  view: incomingView,
  enabled,
  onStatusChange,
  route,
  role,
  outlineId,
  onReadyChange,
  onGeometryReadyChange,
  onFirstAdvancingFrameChange,
  onPreparationFailure,
  onSurfaceElement,
  onDiagnosticChange,
  retrySignal = 0,
  stageRect,
}: {
  candidate: ElectronMediaSurfaceCandidate;
  view?: ElectronMediaSurfaceView;
  enabled: boolean;
  onStatusChange?: (status: MediaSurfaceStatus) => void;
  route: string;
  role: string;
  outlineId?: string | null;
  onReadyChange: (mediaKey: string, ready: boolean) => void;
  onGeometryReadyChange: (mediaKey: string, ready: boolean) => void;
  onFirstAdvancingFrameChange: (mediaKey: string, observed: boolean) => void;
  onPreparationFailure?: (mediaKey: string, reason: string) => void;
  onSurfaceElement: (mediaKey: string, element: HTMLDivElement | null) => void;
  onDiagnosticChange?: (diagnostic: SurfaceDiagnostic) => void;
  retrySignal?: number;
  stageRect?: SurfaceRect;
}) => {
  const view = useMemo(() => incomingView?.playback?.loopOnly && !incomingView.playback.preserveOutputPosition
    ? { ...incomingView, loop: incomingView.playback.loop, playback: undefined }
    : incomingView, [incomingView]);
  const videoRef = useRef<HTMLVideoElement>(null);
  const stateRef = useRef(initialPreparedVideoSurfaceState);
  const [state, setState] = useState(initialPreparedVideoSurfaceState);
  const [framePresentedReady, setFramePresentedReady] = useState(false);
  const [retrySequence, setRetrySequence] = useState(0);
  const [resolvedSource, setResolvedSource] = useState<string | undefined>(
    undefined,
  );
  const [sourceKind, setSourceKind] = useState<"cache" | "local" | "remote">(
    "remote",
  );
  const sourceKindRef = useRef<"cache" | "local" | "remote">("remote");
  const generationRef = useRef(0);
  const lifecycleGenerationRef = useRef(0);
  const lifecycleSourceRef = useRef(candidate.source);
  const lifecyclePhaseRef = useRef<MediaSurfaceLifecyclePhase>("candidate");
  const geometryReadyRef = useRef(false);
  const advancingFrameRef = useRef(false);
  const frameMetadataRef = useRef<MediaSurfaceFrameMetadata | undefined>(
    undefined,
  );
  const preparationStartedAtRef = useRef<number | undefined>(undefined);
  const playingGenerationRef = useRef<number | undefined>(undefined);
  const playbackAttemptRef = useRef(0);
  const preparationRetryAttemptRef = useRef(0);
  const preparationRetryTimerRef = useRef<number | undefined>(undefined);
  const playbackInFlightRef = useRef(false);
  const resetInFlightRef = useRef(false);
  const lastCueGenerationRef = useRef<number | undefined>(undefined);
  const correctionStartedAtRef = useRef<number | undefined>(undefined);
  const mountedRef = useRef(true);
  const surfaceElementRef = useRef<HTMLDivElement>(null);
  const resolvedSourceRef = useRef<string | undefined>(undefined);
  const preparedResolutionRef = useRef<string | undefined>(undefined);
  const frozenSourceRef = useRef<string | undefined>(undefined);
  const frozenSourceKindRef = useRef<
    ElectronMediaSurfaceCandidate["sourceKind"]
  >(undefined);
  const sourceAliasRef = useRef(candidate.originalSource ?? candidate.source);
  const pendingSourceRef = useRef<string | undefined>(undefined);
  const shouldPlayRef = useRef(view?.shouldPlay);
  const viewRef = useRef(view);
  shouldPlayRef.current = view?.shouldPlay;
  viewRef.current = view;
  const onReadyChangeRef = useRef(onReadyChange);
  const onGeometryReadyChangeRef = useRef(onGeometryReadyChange);
  const onFirstAdvancingFrameChangeRef = useRef(onFirstAdvancingFrameChange);
  const onPreparationFailureRef = useRef(onPreparationFailure);
  const onDiagnosticChangeRef = useRef(onDiagnosticChange);
  const onStatusChangeRef = useRef(onStatusChange);
  onReadyChangeRef.current = onReadyChange;
  onGeometryReadyChangeRef.current = onGeometryReadyChange;
  onFirstAdvancingFrameChangeRef.current = onFirstAdvancingFrameChange;
  onPreparationFailureRef.current = onPreparationFailure;
  onDiagnosticChangeRef.current = onDiagnosticChange;
  onStatusChangeRef.current = onStatusChange;

  const retryPreparation = useCallback(() => {
    if (!mountedRef.current || viewRef.current) return;
    if (preparationRetryTimerRef.current !== undefined) {
      window.clearTimeout(preparationRetryTimerRef.current);
      preparationRetryTimerRef.current = undefined;
    }
    frozenSourceRef.current = undefined;
    preparedResolutionRef.current = undefined;
    setResolvedSource(undefined);
    setRetrySequence((sequence) => sequence + 1);
  }, []);

  const schedulePreparationRetry = useCallback(() => {
    const retryDelaysMs = [1000, 3000, 8000];
    const view = viewRef.current;
    if (isHLSVideoSource(resolvedSourceRef.current ?? candidate.source)) return;
    // A surface with a display view may be part of an outgoing or active
    // transition. Keep its ownership stable and let the normal fallback paint.
    if (view || preparationRetryAttemptRef.current >= retryDelaysMs.length) return;
    preparationRetryAttemptRef.current += 1;
    const delay = retryDelaysMs[preparationRetryAttemptRef.current - 1];
    if (preparationRetryTimerRef.current !== undefined) {
      window.clearTimeout(preparationRetryTimerRef.current);
    }
    preparationRetryTimerRef.current = window.setTimeout(() => {
      preparationRetryTimerRef.current = undefined;
      retryPreparation();
    }, delay);
  }, [candidate.source, retryPreparation]);

  useEffect(() => {
    preparationRetryAttemptRef.current = 0;
    return () => {
      if (preparationRetryTimerRef.current !== undefined) {
        window.clearTimeout(preparationRetryTimerRef.current);
        preparationRetryTimerRef.current = undefined;
      }
    };
  }, [candidate.mediaKey, candidate.source, outlineId]);

  useEffect(() => {
    if (state.phase === "error" && !view) schedulePreparationRetry();
  }, [schedulePreparationRetry, state.phase, view]);

  useEffect(() => {
    if (retrySignal > 0 && stateRef.current.phase === "error" && !view) {
      preparationRetryAttemptRef.current = 0;
      retryPreparation();
    }
  }, [retryPreparation, retrySignal, view]);

  useEffect(() => {
    const retryWhenVisible = () => {
      if (document.visibilityState === "visible" && stateRef.current.phase === "error") {
        preparationRetryAttemptRef.current = 0;
        schedulePreparationRetry();
      }
    };
    document.addEventListener("visibilitychange", retryWhenVisible);
    return () => document.removeEventListener("visibilitychange", retryWhenVisible);
  }, [schedulePreparationRetry]);

  useEffect(() => {
    if (
      !enabled ||
      route !== "editor" ||
      role !== "editor-preview" ||
      !view?.reportsEditorTransport ||
      view.opacity !== 1 ||
      view.mediaKey !== candidate.mediaKey
    ) {
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    const reporter = createVideoPreviewReporter(candidate.mediaKey);
    const report = () => {
      reporter.report({
        mediaKey: candidate.mediaKey,
        currentTime: video.currentTime || 0,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        paused: video.paused,
      });
    };
    const events = [
      "timeupdate",
      "play",
      "pause",
      "seeked",
      "loadedmetadata",
      "durationchange",
      "ended",
    ] as const;
    events.forEach((event) => video.addEventListener(event, report));
    report();
    return () => {
      events.forEach((event) => video.removeEventListener(event, report));
      reporter.clear();
    };
  }, [
    candidate.mediaKey,
    enabled,
    role,
    route,
    view?.mediaKey,
    view?.opacity,
    view?.reportsEditorTransport,
  ]);
  sourceKindRef.current = sourceKind;
  resolvedSourceRef.current = resolvedSource;

  const isSameMediaCachePromotion = useCallback(
    (
      nextSource: string,
      nextSourceKind: ElectronMediaSurfaceCandidate["sourceKind"],
      nextOriginalSource: string | undefined,
    ) => {
      if (
        nextSourceKind !== "cache" ||
        !nextOriginalSource ||
        !areEquivalentMediaSources(
          nextOriginalSource,
          sourceAliasRef.current,
        )
      ) {
        return false;
      }
      // A changed cached representation is a real source change once the
      // current surface is already backed by cached bytes. Keep the existing
      // surface only for the first remote -> cache promotion.
      return (
        frozenSourceKindRef.current !== "cache" ||
        areEquivalentMediaSources(nextSource, frozenSourceRef.current)
      );
    },
    [],
  );

  const publishLifecycleStatus = useCallback(
    (
      phase: MediaSurfaceLifecyclePhase,
      extra: Partial<Pick<MediaSurfaceStatus, "geometryReady" | "advancingFrame" | "frame" | "error">> = {},
    ) => {
      lifecyclePhaseRef.current = phase;
      onStatusChangeRef.current?.({
        mediaKey: candidate.mediaKey,
        sourceIdentity: lifecycleSourceRef.current,
        route,
        role,
        outlineId,
        generation: lifecycleGenerationRef.current,
        phase,
        geometryReady: geometryReadyRef.current,
        advancingFrame: advancingFrameRef.current,
        frame: frameMetadataRef.current,
        timestamp: performance.now(),
        ...extra,
      });
      onDiagnosticChangeRef.current?.({
        mediaKey: candidate.mediaKey,
        source: lifecycleSourceRef.current,
        phase: stateRef.current.phase,
        sourceKind: sourceKindRef.current,
        surfaceState: surfaceStateForLifecycle(phase),
        lifecyclePhase: phase,
        lifecycleRoute: route,
        lifecycleRole: role,
        lifecycleOutlineId: outlineId,
        lifecycleGeneration: lifecycleGenerationRef.current,
        lifecycleFrame: frameMetadataRef.current,
        error: extra.error,
      });
    },
    [
      candidate.mediaKey,
      outlineId,
      role,
      route,
    ],
  );

  const update = useCallback(
    (next: PreparedVideoSurfaceState) => {
      stateRef.current = next;
      if (mountedRef.current) setState(next);
      onDiagnosticChangeRef.current?.({
        mediaKey: candidate.mediaKey,
        source: resolvedSourceRef.current ?? candidate.source,
        phase: next.phase,
        sourceKind: sourceKindRef.current,
        surfaceState: surfaceStateForPhase(next.phase),
        error: next.error,
      });
    },
    [candidate.mediaKey, candidate.source],
  );

  const publishReady = useCallback(
    (extra: Partial<SurfaceDiagnostic> = {}) => {
      onDiagnosticChangeRef.current?.({
        mediaKey: candidate.mediaKey,
        source: resolvedSourceRef.current ?? candidate.source,
        phase: stateRef.current.phase,
        sourceKind: sourceKindRef.current,
        surfaceState: surfaceStateForPhase(stateRef.current.phase),
        ...extra,
      });
    },
    [candidate.mediaKey, candidate.source],
  );

  const prepare = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !resolvedSource || !enabled) return;
    if (isHLSVideoSource(resolvedSource)) {
      const message = "HLS source is not a finite prepared video";
      const failed = advancePreparedVideoSurface(
        stateRef.current,
        stateRef.current.generation,
        "error",
        message,
      );
      update(failed);
      onReadyChange(candidate.mediaKey, false);
      publishLifecycleStatus("error", { error: message });
      onPreparationFailure?.(candidate.mediaKey, message);
      return;
    }
    const loading = beginPreparedVideoSurface(stateRef.current);
    generationRef.current = loading.generation;
    lifecycleGenerationRef.current = loading.generation;
    lifecycleSourceRef.current = resolvedSource;
    geometryReadyRef.current = false;
    advancingFrameRef.current = false;
    frameMetadataRef.current = undefined;
    preparationStartedAtRef.current = performance.now();
    playingGenerationRef.current = undefined;
    playbackInFlightRef.current = false;
    onReadyChange(candidate.mediaKey, false);
    setFramePresentedReady(false);
    onFirstAdvancingFrameChange(candidate.mediaKey, false);
    publishLifecycleStatus("preparing");
    update(loading);

    let stage: "metadata" | "playback" | "presented-frame" = "metadata";
    try {
      video.pause();
      video.currentTime = 0;
      if (
        !assignPlayableVideoSource(video, resolvedSource, {
          mediaKey: candidate.mediaKey,
          renderer: "electron-media-surface-pool",
          path: "PreparedSurface.prepare",
        })
      ) {
        throw new Error("opaque media source rejected");
      }
      video.load();
      await withPreparationWatchdog(
        waitForVideoEvent(video, "loadedmetadata"),
        "metadata",
      );
      if (stateRef.current.generation !== loading.generation) return;
      update(
        advancePreparedVideoSurface(loading, loading.generation, "preparing"),
      );
      stage = "presented-frame";
      await settlePreparedStartingFrame(video);
      if (stateRef.current.generation !== loading.generation) {
        return;
      }
      const ready = advancePreparedVideoSurface(
        stateRef.current,
        loading.generation,
        "ready",
      );
      update(ready);
      setFramePresentedReady(true);
      // The presented starting frame establishes the source identity. A
      // cache promotion for this media key must not reprepare a valid surface
      // while the display stage owns it.
      frozenSourceRef.current = resolvedSource;
      frozenSourceKindRef.current = sourceKindRef.current;
      sourceAliasRef.current = candidate.originalSource ?? candidate.source;
      pendingSourceRef.current = undefined;
      onReadyChange(candidate.mediaKey, true);
      publishLifecycleStatus("ready-paused", { geometryReady: geometryReadyRef.current });
      publishReady({
        prepareToFrameReadyMs:
          performance.now() -
          (preparationStartedAtRef.current ?? performance.now()),
      });
      preparationRetryAttemptRef.current = 0;
      if (preparationRetryTimerRef.current !== undefined) {
        window.clearTimeout(preparationRetryTimerRef.current);
        preparationRetryTimerRef.current = undefined;
      }
    } catch (error) {
      if (stateRef.current.generation !== loading.generation) return;
      // A timed-out, hidden preparation must not keep decoding while the
      // bounded retry waits. A newer generation or a live view owns the
      // element and is therefore never paused by this attempt's cleanup.
      if (
        generationRef.current === loading.generation &&
        !viewRef.current &&
        lifecyclePhaseRef.current !== "active-playing"
      ) {
        video.pause();
      }
      const message = getPreparedVideoSurfaceErrorMessage(stage, error);
      onReadyChange(candidate.mediaKey, false);
      frozenSourceRef.current = undefined;
      publishLifecycleStatus("error", { error: message });
      setFramePresentedReady(false);
      onPreparationFailure?.(candidate.mediaKey, message);
      update(
        advancePreparedVideoSurface(
          stateRef.current,
          loading.generation,
          "error",
          message,
        ),
      );
    }
  }, [
    candidate.mediaKey,
    candidate.originalSource,
    candidate.source,
    onPreparationFailure,
    enabled,
    onFirstAdvancingFrameChange,
    onReadyChange,
    publishReady,
    publishLifecycleStatus,
    resolvedSource,
    update,
  ]);

  const reset = useCallback(async () => {
    const video = videoRef.current;
    if (
      !video ||
      stateRef.current.phase === "disposed" ||
      resetInFlightRef.current
    ) {
      return;
    }
    resetInFlightRef.current = true;
    const resetAttempt = ++playbackAttemptRef.current;
    const generation = stateRef.current.generation;
    update(
      advancePreparedVideoSurface(stateRef.current, generation, "resetting"),
    );
    publishLifecycleStatus("retiring/resetting");
    geometryReadyRef.current = false;
    advancingFrameRef.current = false;
    frameMetadataRef.current = undefined;
    onFirstAdvancingFrameChange(candidate.mediaKey, false);
    setFramePresentedReady(false);
    onReadyChange(candidate.mediaKey, false);
    playingGenerationRef.current = undefined;
    playbackInFlightRef.current = false;
    correctionStartedAtRef.current = undefined;
    preparationStartedAtRef.current = performance.now();
    video.pause();
    try {
      await settlePreparedStartingFrame(video);
      if (stateRef.current.generation !== generation) return;
      update(
        advancePreparedVideoSurface(stateRef.current, generation, "ready"),
      );
      setFramePresentedReady(true);
      onReadyChange(candidate.mediaKey, true);
      publishLifecycleStatus("ready-paused");
      publishReady({
        prepareToFrameReadyMs:
          performance.now() -
          (preparationStartedAtRef.current ?? performance.now()),
      });
    } catch (error) {
      if (
        stateRef.current.generation !== generation ||
        playbackAttemptRef.current !== resetAttempt
      ) return;
      // Reset failure leaves the surface unusable. Pause only while this
      // reset still owns the element; a later play/reset generation wins.
      video.pause();
      const message = getPreparedVideoSurfaceErrorMessage(
        "presented-frame",
        error,
      );
      update(
        advancePreparedVideoSurface(
          stateRef.current,
          generation,
          "error",
          message,
        ),
      );
      onReadyChange(candidate.mediaKey, false);
      publishLifecycleStatus("error", { error: message });
      onPreparationFailure?.(candidate.mediaKey, message);
    } finally {
      resetInFlightRef.current = false;
    }
  }, [
    candidate.mediaKey,
    onFirstAdvancingFrameChange,
    onPreparationFailure,
    onReadyChange,
    publishReady,
    publishLifecycleStatus,
    update,
  ]);

  const restoreAfterAbortedPlay = useCallback(
    (generation: number, playbackAttempt: number, requiresReset: boolean) => {
      if (
        stateRef.current.generation !== generation ||
        playbackAttemptRef.current !== playbackAttempt
      ) {
        return;
      }
      playbackInFlightRef.current = false;
      playingGenerationRef.current = undefined;
      advancingFrameRef.current = false;
      onFirstAdvancingFrameChange(candidate.mediaKey, false);
      videoRef.current?.pause();
      if (requiresReset || !framePresentedReady) {
        void reset();
        return;
      }
      update(
        advancePreparedVideoSurface(
          stateRef.current,
          generation,
          "ready",
        ),
      );
      publishLifecycleStatus("ready-paused", {
        geometryReady: geometryReadyRef.current,
        advancingFrame: false,
      });
    },
    [
      candidate.mediaKey,
      framePresentedReady,
      onFirstAdvancingFrameChange,
      publishLifecycleStatus,
      reset,
      update,
    ],
  );

  const play = useCallback(async () => {
    const video = videoRef.current;
    const phase = stateRef.current.phase;
    if (
      !video ||
      (phase !== "ready" && phase !== "playing") ||
      !shouldPlayRef.current
    ) {
      return;
    }
    const cue = viewRef.current?.playback;
    const holdsFinalFrame = !cue?.preserveOutputPosition && cue?.mediaKey === candidate.mediaKey &&
      isVideoPlaybackComplete(false, resolveVideoPlaybackPosition(cue, video.duration), video.duration);
    if (cue?.mediaKey === candidate.mediaKey && cue.paused && !holdsFinalFrame) return;
    if (
      playingGenerationRef.current === stateRef.current.generation &&
      (!video.paused || playbackInFlightRef.current)
    ) {
      return;
    }
    const generation = stateRef.current.generation;
    const playbackAttempt = ++playbackAttemptRef.current;
    let playheadChanged = false;
    playbackInFlightRef.current = true;
    const stateBeforeSend: SurfaceDiagnostic["sendStateBeforeRequest"] =
      phase === "ready" ? "READY" : "PREPARING";
    const sendRequestedAt = performance.now();
    const sendBufferedRanges: Array<[number, number]> = Array.from(
      { length: video.buffered.length },
      (_, index) => [video.buffered.start(index), video.buffered.end(index)],
    );
    playingGenerationRef.current = generation;
    frozenSourceRef.current = resolvedSourceRef.current;
    pendingSourceRef.current = undefined;
    update(
      advancePreparedVideoSurface(stateRef.current, generation, "playing"),
    );
    publishLifecycleStatus("activation-requested");
    onFirstAdvancingFrameChange(candidate.mediaKey, false);
    try {
      // A prepared surface starts at its retained first frame. If the shared
      // cue has moved far ahead while this surface was activating, reconcile
      // the playhead while the surface is still hidden. The advancing-frame
      // check below then proves the sought frame can paint before adoption.
      if (cue?.mediaKey === candidate.mediaKey && !cue.preserveOutputPosition) {
        const duration = Number.isFinite(video.duration)
          ? video.duration
          : undefined;
        const drift = holdsFinalFrame
          ? resolveVideoPlaybackPosition(cue, duration) - video.currentTime
          : resolveVideoCueDrift(cue, video.currentTime, duration);
        if (!Number.isFinite(drift) ||
            Math.abs(drift) > VIDEO_CUE_DRIFT_TOLERANCE_SECONDS) {
          const target = resolveVideoPlaybackPosition(cue, duration);
          const seeked = waitForVideoEvent(video, "seeked");
          playheadChanged = true;
          video.currentTime = target;
          await withPreparationWatchdog(seeked, "playback");
        }
      }
      if (
        playbackAttemptRef.current !== playbackAttempt ||
        !shouldPlayRef.current ||
        (viewRef.current?.playback?.mediaKey === candidate.mediaKey &&
          viewRef.current.playback.paused && !holdsFinalFrame)
      ) {
        restoreAfterAbortedPlay(generation, playbackAttempt, playheadChanged);
        return;
      }
      publishReady({
        sendRequestTimestamp: sendRequestedAt,
        sendTimestamp: sendRequestedAt,
        wasReadyBeforeSend: stateBeforeSend === "READY",
        sendStateBeforeRequest: stateBeforeSend,
        sendCurrentTime: video.currentTime,
        sendReadyState: video.readyState,
        sendPaused: video.paused,
        sendSeeking: video.seeking,
        sendBufferedRanges,
      });
      const playCalledAt = performance.now();
      publishReady({
        playCalledTimestamp: playCalledAt,
        playRequestTimestamp: playCalledAt,
      });
      if (holdsFinalFrame) video.pause();
      else await withPreparationWatchdog(
        Promise.resolve(video.play()),
        "presented-frame",
      );
      if (
        playbackAttemptRef.current !== playbackAttempt ||
        !shouldPlayRef.current ||
        (viewRef.current?.playback?.mediaKey === candidate.mediaKey &&
          viewRef.current.playback.paused && !holdsFinalFrame)
      ) {
        restoreAfterAbortedPlay(generation, playbackAttempt, playheadChanged);
        return;
      }
      const playResolvedAt = performance.now();
      publishReady({
        playResolvedTimestamp: playResolvedAt,
        sendToPlayRequestMs: playCalledAt - sendRequestedAt,
        sendToPlayResolvedMs: playResolvedAt - sendRequestedAt,
      });
      // A late-joining output can arrive after completion. Present the sought
      // final frame without calling play(), which would restart an ended clip.
      if (holdsFinalFrame) {
        await withPreparationWatchdog(waitForPresentedFrame(video), "presented-frame");
      }
      const frame = holdsFinalFrame ? readFrameMetadata(video) : await waitForAdvancingFrame(video);
      if (
        stateRef.current.generation !== generation ||
        playbackAttemptRef.current !== playbackAttempt ||
        !shouldPlayRef.current ||
        (viewRef.current?.playback?.mediaKey === candidate.mediaKey &&
          viewRef.current.playback.paused && !holdsFinalFrame)
      ) {
        restoreAfterAbortedPlay(generation, playbackAttempt, playheadChanged);
        return;
      }
      playbackInFlightRef.current = false;
      const firstAdvancingFrameAt = performance.now();
      frameMetadataRef.current = frame;
      advancingFrameRef.current = true;
      onFirstAdvancingFrameChange(candidate.mediaKey, true);
      publishReady({
        firstAdvancingFrameTimestamp: firstAdvancingFrameAt,
        sendToFirstAdvancingFrameMs: firstAdvancingFrameAt - sendRequestedAt,
      });
      if (geometryReadyRef.current) publishLifecycleStatus("active-playing", { frame });
      publishReady({
        lastUsedAt: Date.now(),
      });
    } catch (error) {
      if (stateRef.current.generation !== generation ||
        playbackAttemptRef.current !== playbackAttempt) return;
      playbackInFlightRef.current = false;
      const message = getPreparedVideoSurfaceErrorMessage("playback", error);
      if (
        !shouldPlayRef.current ||
        playbackAttemptRef.current !== playbackAttempt
      ) {
        restoreAfterAbortedPlay(generation, playbackAttempt, playheadChanged);
        return;
      }
      // A failed activation cannot remain an invisible decoder after fallback
      // takes over. Attempt and generation checks above keep newer playback
      // owners untouched.
      video.pause();
      playingGenerationRef.current = undefined;
      update(
        advancePreparedVideoSurface(
          stateRef.current,
          generation,
          "error",
          message,
        ),
      );
      onFirstAdvancingFrameChange(candidate.mediaKey, false);
      publishLifecycleStatus("error", { error: message });
      onPreparationFailure?.(candidate.mediaKey, message);
    }
  }, [
    candidate.mediaKey,
    onPreparationFailure,
    onFirstAdvancingFrameChange,
    publishReady,
    publishLifecycleStatus,
    restoreAfterAbortedPlay,
    update,
  ]);

  useEffect(() => {
    mountedRef.current = true;
    let active = true;
    if (frozenSourceRef.current) {
      if (
        candidate.source !== frozenSourceRef.current &&
        !isSameMediaCachePromotion(
          candidate.source,
          candidate.sourceKind,
          candidate.originalSource,
        )
      ) {
        pendingSourceRef.current = candidate.source;
      }
      return () => {
        active = false;
      };
    }
    publishLifecycleStatus("candidate");
    const loading = beginPreparedVideoSurface(stateRef.current);
    generationRef.current = loading.generation;
    lifecycleGenerationRef.current = loading.generation;
    lifecycleSourceRef.current = candidate.source;
    lifecyclePhaseRef.current = "preparing";
    geometryReadyRef.current = false;
    advancingFrameRef.current = false;
    frameMetadataRef.current = undefined;
    stateRef.current = loading;
    setState(loading);
    onReadyChangeRef.current(candidate.mediaKey, false);
    onGeometryReadyChangeRef.current(candidate.mediaKey, false);
    setFramePresentedReady(false);
    onFirstAdvancingFrameChangeRef.current(candidate.mediaKey, false);
    publishLifecycleStatus("preparing");
    playingGenerationRef.current = undefined;
    setResolvedSource(undefined);
    void resolveSurfaceSource(candidate.source).then((result) => {
      if (!active) return;
      setSourceKind(result.sourceKind);
      lifecycleSourceRef.current = result.source ?? candidate.source;
      setResolvedSource(result.source);
      if (!result.source) {
        const error = isHLSVideoSource(candidate.source)
          ? "HLS source is not a finite prepared video"
          : "local/cache source unavailable";
        const failed = advancePreparedVideoSurface(
          stateRef.current,
          stateRef.current.generation,
          "error",
          error,
        );
        stateRef.current = failed;
        if (mountedRef.current) setState(failed);
        onDiagnosticChangeRef.current?.({
          mediaKey: candidate.mediaKey,
          source: candidate.source,
          phase: failed.phase,
          sourceKind: result.sourceKind,
          error,
        });
        onPreparationFailureRef.current?.(candidate.mediaKey, error);
        frozenSourceRef.current = undefined;
        publishLifecycleStatus("error", { error });
      }
    }, (error) => {
      if (!active) return;
      const message = error instanceof Error ? error.message : String(error);
      const failed = advancePreparedVideoSurface(
        stateRef.current,
        stateRef.current.generation,
        "error",
        message,
      );
      stateRef.current = failed;
      if (mountedRef.current) setState(failed);
      onDiagnosticChangeRef.current?.({
        mediaKey: candidate.mediaKey,
        source: candidate.source,
        phase: failed.phase,
        sourceKind: sourceKindRef.current,
        error: message,
      });
      onPreparationFailureRef.current?.(candidate.mediaKey, message);
      publishLifecycleStatus("error", { error: message });
    });
    return () => {
      active = false;
    };
  }, [
    candidate.mediaKey,
    candidate.originalSource,
    candidate.source,
    candidate.sourceKind,
    isSameMediaCachePromotion,
    publishLifecycleStatus,
    retrySequence,
    schedulePreparationRetry,
  ]);

  useEffect(() => {
    if (
      !enabled ||
      !resolvedSource ||
      frozenSourceRef.current ||
      preparedResolutionRef.current === resolvedSource
    ) {
      return;
    }
    preparedResolutionRef.current = resolvedSource;
    void prepare();
  }, [enabled, prepare, resolvedSource]);

  useEffect(() => {
    if (view?.shouldPlay) return;
    const pendingSource =
      pendingSourceRef.current ??
      (!isSameMediaCachePromotion(
        candidate.source,
        candidate.sourceKind,
        candidate.originalSource,
      ) &&
      candidate.source !== lifecycleSourceRef.current
        ? candidate.source
        : undefined);
    if (!pendingSource) return;
    frozenSourceRef.current = undefined;
    pendingSourceRef.current = undefined;
    let active = true;
    void resolveSurfaceSource(pendingSource).then((result) => {
      if (!active) return;
      setSourceKind(result.sourceKind);
      setResolvedSource(result.source);
    });
    return () => {
      active = false;
    };
  }, [
    candidate.originalSource,
    candidate.source,
    candidate.sourceKind,
    isSameMediaCachePromotion,
    view?.shouldPlay,
  ]);

  const hasView = view !== undefined;

  useLayoutEffect(() => {
    const surface = surfaceElementRef.current;
    const video = videoRef.current;
    const surfaceRect = snapshotRect(surface);
    const videoRect = snapshotRect(video);
    const surfaceStyles = surface
      ? window.getComputedStyle(surface)
      : undefined;
    const videoStyles = video ? window.getComputedStyle(video) : undefined;
    const actualCurrentSrc = video?.currentSrc || video?.src || undefined;
    const canonicalSourceMatch = areEquivalentMediaSources(
      resolvedSource,
      actualCurrentSrc,
    );
    const sourceUnchanged = Boolean(
      !resolvedSource || !actualCurrentSrc || canonicalSourceMatch,
    );
    const stageHasLayout = Boolean(stageRect?.width && stageRect?.height);
    const surfaceMatchesStage =
      !stageHasLayout ||
      (Boolean(surfaceRect?.width && surfaceRect?.height) &&
        Math.abs((surfaceRect?.width ?? 0) - (stageRect?.width ?? 0)) <= 1 &&
        Math.abs((surfaceRect?.height ?? 0) - (stageRect?.height ?? 0)) <= 1);
    const hasObservableLayout = Boolean(
      surfaceRect?.width ||
        surfaceRect?.height ||
        videoRect?.width ||
        videoRect?.height ||
        video?.videoWidth ||
        video?.videoHeight,
    );
    const connected = Boolean(surface?.isConnected && video?.isConnected);
    const hidden = Boolean(
      surfaceStyles?.display === "none" ||
        surfaceStyles?.visibility === "hidden" ||
        videoStyles?.display === "none" ||
        videoStyles?.visibility === "hidden",
    );
    const surfaceSizeReady = Boolean(
      !hasObservableLayout ||
        (surfaceRect?.width && surfaceRect?.height),
    );
    const videoSizeReady = Boolean(
      !hasObservableLayout || (videoRect?.width && videoRect?.height),
    );
    const geometryReady = Boolean(
      connected &&
        !hidden &&
        sourceUnchanged &&
        framePresentedReady &&
        surfaceMatchesStage &&
        surfaceSizeReady &&
        videoSizeReady,
    );
    geometryReadyRef.current = geometryReady;
    const geometryReason = geometryReady
      ? undefined
      : !connected
        ? "disconnected"
        : hidden
          ? "hidden"
          : !sourceUnchanged
            ? "source-mismatch"
            : !framePresentedReady
              ? "no-presented-frame"
              : !surfaceSizeReady
                ? "surface-size-zero"
                : !videoSizeReady
                  ? "video-size-zero"
                  : !surfaceMatchesStage
                    ? "stage-size-mismatch"
                    : undefined;
    onGeometryReadyChange(candidate.mediaKey, geometryReady);
    if (advancingFrameRef.current) {
      publishLifecycleStatus(
        geometryReady ? "active-playing" : "activation-requested",
        { geometryReady },
      );
    } else if (
      framePresentedReady &&
      lifecyclePhaseRef.current !== "activation-requested" &&
      lifecyclePhaseRef.current !== "active-playing" &&
      lifecyclePhaseRef.current !== "retiring/resetting"
    ) {
      publishLifecycleStatus("ready-paused", { geometryReady });
    }
    onDiagnosticChange?.({
      mediaKey: candidate.mediaKey,
      source: resolvedSource ?? candidate.source,
      phase: stateRef.current.phase,
      sourceKind,
      geometryReady,
      geometryReason,
      framePresentedReady,
      expectedSource: resolvedSource,
      actualCurrentSrc,
      canonicalSourceMatch,
      surfaceRect,
      videoRect,
      intrinsicVideoSize: {
        width: video?.videoWidth ?? 0,
        height: video?.videoHeight ?? 0,
      },
      objectFit: videoStyles?.objectFit,
      sourceUnchanged,
    });
  }, [
    candidate.mediaKey,
    candidate.source,
    onDiagnosticChange,
    onGeometryReadyChange,
    publishLifecycleStatus,
    resolvedSource,
    sourceKind,
    stageRect,
    state.phase,
    framePresentedReady,
    view?.videoBox,
  ]);

  useLayoutEffect(() => {
    if (!enabled || !view?.shouldPlay) {
      if (
        stateRef.current.phase === "playing" ||
        (stateRef.current.phase === "error" && hasView)
      ) {
        void reset();
      }
      return;
    }
    if (stateRef.current.phase === "ready") {
      const cue = view?.playback;
      if (cue?.mediaKey === candidate.mediaKey && cue.paused &&
        !cue.preserveOutputPosition &&
        !isVideoPlaybackComplete(false, resolveVideoPlaybackPosition(cue, videoRef.current?.duration), videoRef.current?.duration)) return;
      if (cue?.mediaKey === candidate.mediaKey) {
        lastCueGenerationRef.current = cue.generation;
      }
      void play();
    }
  }, [
    candidate.mediaKey,
    enabled,
    hasView,
    play,
    reset,
    state.phase,
    view?.playback,
    view?.shouldPlay,
  ]);

  useEffect(() => {
    const video = videoRef.current;
    const cue = view?.playback;
    if (!video || !cue || cue.mediaKey !== candidate.mediaKey) return;
    if (lastCueGenerationRef.current === cue.generation) return;
    lastCueGenerationRef.current = cue.generation;
    const supersedesActivation = playbackInFlightRef.current && cue.applySeek && !cue.paused;
    if (supersedesActivation) {
      // Operator transport supersedes an activation still waiting on a seek
      // or frame. Its late completion must not pause/reset the newer request.
      playbackAttemptRef.current += 1;
      playbackInFlightRef.current = false;
      playingGenerationRef.current = undefined;
    }
    // READY retains its prepared frame until activation. Active transport must
    // apply explicit seeks immediately, including replay after completion.
    if (!cue.preserveOutputPosition && (cue.applySeek || cue.paused) &&
      (stateRef.current.phase === "idle" || stateRef.current.phase === "playing")) {
      const target = resolveVideoPlaybackPosition(
        cue,
        Number.isFinite(video.duration) ? video.duration : undefined,
      );
      if (Math.abs(video.currentTime - target) > 0.05) video.currentTime = target;
    }
    if (cue.paused) {
      video.pause();
      correctionStartedAtRef.current = undefined;
      return;
    }
    if (isVideoPlaybackComplete(video.loop, video.currentTime, video.duration)) return;
    if (
      view.shouldPlay &&
      (video.paused || supersedesActivation) &&
      stateRef.current.phase === "playing"
    ) {
      void play();
    }
  }, [candidate.mediaKey, play, view?.playback, view?.shouldPlay]);

  useEffect(() => {
    if (!view?.reportsEditorTransport || view.playback) return;
    return subscribeVideoPreviewCommands(candidate.mediaKey, (command) => {
      const video = videoRef.current;
      if (!video) return;
      video.playbackRate = 1;
      correctionStartedAtRef.current = undefined;
      if (command.type === "pause") {
        video.pause();
        return;
      }
      if (command.type === "seek" || command.type === "restart") {
        video.currentTime = command.type === "restart" ? 0 : command.positionSeconds;
      }
      if (command.type !== "seek") void play();
    });
  }, [candidate.mediaKey, play, view?.playback, view?.reportsEditorTransport]);

  useEffect(() => {
    if (!view?.shouldPlay || state.phase !== "playing") return;
    const video = videoRef.current;
    if (!video) return;
    const intervalId = window.setInterval(() => {
      const cue = view.playback;
      if (
        !cue ||
        cue.mediaKey !== candidate.mediaKey ||
        cue.preserveOutputPosition ||
        cue.paused ||
        (!video.loop && (video.ended || isVideoPlaybackComplete(false, video.currentTime, video.duration))) ||
        video.paused
      ) {
        video.playbackRate = 1;
        correctionStartedAtRef.current = undefined;
        return;
      }
      const drift = resolveVideoCueDrift(
        cue,
        video.currentTime,
        Number.isFinite(video.duration) ? video.duration : undefined,
      );
      let correction = resolveVideoCueCorrection(drift, video.playbackRate);
      if (
        correction.correction === "speed up" ||
        correction.correction === "slow down"
      ) {
        const now = Date.now();
        const startedAt = correctionStartedAtRef.current ?? now;
        correctionStartedAtRef.current = startedAt;
        if (now - startedAt >= VIDEO_CUE_RATE_CORRECTION_MAX_DURATION_MS) {
          correction = {
            correction: "hard seek",
            playbackRate: 1,
            shouldSeek: true,
          };
        }
      } else {
        correctionStartedAtRef.current = undefined;
      }
      video.playbackRate = correction.playbackRate;
      if (correction.shouldSeek) {
        video.currentTime = resolveVideoPlaybackPosition(
          cue,
          Number.isFinite(video.duration) ? video.duration : undefined,
        );
      }
    }, 500);
    return () => window.clearInterval(intervalId);
  }, [candidate.mediaKey, state.phase, view]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = view?.volume ?? 1;
  }, [view?.volume]);

  useEffect(() => {
    const video = videoRef.current;
    return () => {
      mountedRef.current = false;
      publishLifecycleStatus("disposed");
      onReadyChange(candidate.mediaKey, false);
      onGeometryReadyChange(candidate.mediaKey, false);
      onFirstAdvancingFrameChange(candidate.mediaKey, false);
      if (video) {
        video.pause();
        video.removeAttribute("src");
        video.load();
      }
      stateRef.current = disposePreparedVideoSurface(stateRef.current);
    };
  }, [
    candidate.mediaKey,
    onFirstAdvancingFrameChange,
    onGeometryReadyChange,
    onReadyChange,
    publishLifecycleStatus,
  ]);

  const videoBox = view?.videoBox;
  const opacityStyle: { opacity?: number } = {};
  if (view === undefined) {
    opacityStyle.opacity = 0;
  } else if (view.opacity !== undefined) {
    opacityStyle.opacity = view.opacity;
  }
  const surfaceRef = useCallback(
    (element: HTMLDivElement | null) => {
      surfaceElementRef.current = element;
      onSurfaceElement(candidate.mediaKey, element);
    },
    [candidate.mediaKey, onSurfaceElement],
  );
  return (
    <div
      ref={surfaceRef}
      className="pointer-events-none absolute inset-0"
      data-testid={`electron-media-surface-${candidate.mediaKey}`}
      data-media-key={candidate.mediaKey}
      data-prepared-state={state.phase}
      data-media-lifecycle={lifecyclePhaseRef.current}
      data-source-kind={sourceKind}
      style={{
        ...opacityStyle,
        zIndex: view?.zIndex ?? 0,
        willChange: "opacity",
      }}
    >
      <video
        ref={videoRef}
        muted={view?.muted ?? true}
        playsInline
        preload="auto"
        loop={view?.playback?.loop ?? view?.loop ?? true}
        data-testid={`electron-media-surface-video-${candidate.mediaKey}`}
        className={`absolute inset-0 h-full w-full ${
          videoBox?.shouldKeepAspectRatio ? "object-contain" : "object-cover"
        }`}
        style={{
          filter: videoBox?.brightness
            ? `brightness(${videoBox.brightness}%)`
            : undefined,
        }}
      />
    </div>
  );
};

const ElectronMediaSurfacePool = ({
  enabled,
  candidates,
  candidateDiagnostics,
  views,
  onStatusChange,
  route,
  role,
  outlineId,
  onReadyChange = NOOP,
  onGeometryReadyChange = NOOP,
  onFirstAdvancingFrameChange = NOOP,
  onPreparationFailure,
  onSurfaceElement = NOOP,
  onDiagnosticChange,
  transitionStart,
  transitionComplete,
  lastSendPath,
  lastMediaKey,
  posterShown,
  outputId,
  windowRole,
  transitionDurationMs,
  preparationSource,
  manifestRevision,
  manifestOutlineId,
  manifestOutlineName,
  manifestPublishedAt,
  discovery,
  poolCapacity,
  performanceClass,
}: ElectronMediaSurfacePoolProps) => {
  const lifecycleRoute = route ?? "display-window";
  const lifecycleRole = role ?? windowRole ?? "output";
  const [diagnostics, setDiagnostics] = useState<
    Record<string, SurfaceDiagnostic>
  >({});
  const diagnosticsRef = useRef(diagnostics);
  diagnosticsRef.current = diagnostics;
  const [retrySignals, setRetrySignals] = useState<Record<string, number>>({});
  const [detailedDiagnosticsRequested, setDetailedDiagnosticsRequested] = useState(false);
  const detailRequestTimeoutRef = useRef<number | undefined>(undefined);
  const [mountedSurfaceKeys, setMountedSurfaceKeys] = useState<string[]>([]);
  const poolElementRef = useRef<HTMLDivElement>(null);
  const [stageRect, setStageRect] = useState<SurfaceRect | undefined>();
  const latestDiagnosticsRef = useRef<
    ReturnType<typeof summarizeElectronMediaSurfaceDiagnostics> | undefined
  >(undefined);
  const previousKeysRef = useRef<string[]>([]);
  const previousCandidatesRef = useRef(
    new Map<string, ElectronMediaSurfaceCandidate>(),
  );
  const previousDiscoveryRef = useRef<ElectronMediaDiscovery | undefined>(
    undefined,
  );
  const evictionHistoryRef = useRef<string[]>([]);
  const candidateKeys = useMemo(
    () => candidates.map((candidate) => candidate.mediaKey),
    [candidates],
  );
  const candidateKeySignature = candidateKeys.join("\u0000");
  const candidateSignature = useMemo(
    () =>
      candidates
        .map((candidate) => `${candidate.mediaKey}\u0000${candidate.source}`)
        .join("\u0001"),
    [candidates],
  );
  const candidateKeysRef = useRef(candidateKeys);
  const candidatesRef = useRef(candidates);
  candidateKeysRef.current = candidateKeys;
  candidatesRef.current = candidates;
  const viewsByKey = useMemo(
    () => new Map(views.map((view) => [view.mediaKey, view])),
    [views],
  );
  const mountedKeySet = useMemo(
    () => new Set(mountedSurfaceKeys),
    [mountedSurfaceKeys],
  );

  useLayoutEffect(() => {
    const element = poolElementRef.current;
    if (!element) return;
    const updateRect = () => {
      const next = snapshotRect(element);
      setStageRect((current) => {
        if (
          current?.x === next?.x &&
          current?.y === next?.y &&
          current?.width === next?.width &&
          current?.height === next?.height
        ) {
          return current;
        }
        return next;
      });
    };
    updateRect();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateRect);
    observer.observe(element);
    return () => observer.disconnect();
  }, [candidateKeySignature]);
  const handleDiagnosticChange = useCallback(
    (diagnostic: SurfaceDiagnostic) => {
      const withRenderer = {
        ...diagnostic,
        renderer: rendererForWindowRole(windowRole),
      };
      setDiagnostics((current) => ({
        ...current,
        [withRenderer.mediaKey]: {
          ...current[withRenderer.mediaKey],
          ...withRenderer,
        },
      }));
      onDiagnosticChange?.(withRenderer);
    },
    [onDiagnosticChange, windowRole],
  );

  const handleSurfaceElement = useCallback(
    (mediaKey: string, element: HTMLDivElement | null) => {
      onSurfaceElement(mediaKey, element);
      setMountedSurfaceKeys((current) => {
        const next = new Set(current);
        if (element) next.add(mediaKey);
        else next.delete(mediaKey);
        const nextKeys = [...next].sort();
        return current.length === nextKeys.length &&
          current.every((key, index) => key === nextKeys[index])
          ? current
          : nextKeys;
      });
    },
    [onSurfaceElement],
  );

  useEffect(() => {
    const nextKeys = new Set(candidateKeysRef.current);
    const previousCandidates = previousCandidatesRef.current;
    const evicted = previousKeysRef.current.filter(
      (mediaKey) => !nextKeys.has(mediaKey),
    );
    previousKeysRef.current = candidateKeysRef.current;
    if (evicted.length > 0) {
      const detailsByKey = new Map(
        (candidateDiagnostics ?? []).map((detail) => [detail.mediaKey, detail]),
      );
      const outlineChanged =
        previousDiscoveryRef.current?.outlineId !== discovery?.outlineId;
      evictionHistoryRef.current = [
        ...evictionHistoryRef.current,
        ...evicted.map((mediaKey) => {
          const detail = detailsByKey.get(mediaKey);
          const previous = previousCandidates.get(mediaKey);
          const reason = outlineChanged
            ? "outline switched"
            : !detail
              ? "service removed"
            : detail?.status === "eligible" || detail?.status === "pending-cache"
              ? "resource-budget eviction"
              : previous?.source !== detail?.resolvedSource
                ? "media identity/source changed"
                : "service removed";
          return `${mediaKey} (${reason})`;
        }),
      ].slice(-64);
    }
    previousDiscoveryRef.current = discovery;
    previousCandidatesRef.current = new Map(
      candidatesRef.current.map((candidate) => [candidate.mediaKey, candidate]),
    );
    setDiagnostics((current) => {
      const candidateSet = new Set(candidateKeysRef.current);
      const next = Object.fromEntries(
        Object.entries(current).filter(([mediaKey]) =>
          candidateSet.has(mediaKey),
        ),
      );
      return Object.keys(next).length === Object.keys(current).length
        ? current
        : next;
    });
    setRetrySignals((current) => {
      const candidateSet = new Set(candidateKeysRef.current);
      const next = Object.fromEntries(
        Object.entries(current).filter(([mediaKey]) => candidateSet.has(mediaKey)),
      );
      return Object.keys(next).length === Object.keys(current).length
        ? current
        : next;
    });
  }, [candidateDiagnostics, candidateKeySignature, discovery]);

  useEffect(() => {
    if (!transitionStart) return;
    setDiagnostics((current) => {
      const diagnostic = current[transitionStart.mediaKey] ?? {
        mediaKey: transitionStart.mediaKey,
        source: "",
        phase: "idle" as const,
        sourceKind: "remote" as const,
      };
      return {
        ...current,
        [transitionStart.mediaKey]: {
          ...diagnostic,
          transitionStartTimestamp: transitionStart.timestamp,
          sendToTransitionStartMs:
            diagnostic.sendRequestTimestamp == null
              ? undefined
              : transitionStart.timestamp - diagnostic.sendRequestTimestamp,
        },
      };
    });
  }, [transitionStart]);

  useEffect(() => {
    if (!transitionComplete) return;
    setDiagnostics((current) => {
      const diagnostic = current[transitionComplete.mediaKey] ?? {
        mediaKey: transitionComplete.mediaKey,
        source: "",
        phase: "idle" as const,
        sourceKind: "remote" as const,
      };
      return {
        ...current,
        [transitionComplete.mediaKey]: {
          ...diagnostic,
          transitionCompleteTimestamp: transitionComplete.timestamp,
        },
      };
    });
  }, [transitionComplete]);

  useEffect(() => {
    if (!enabled || !windowRole) return;
    if (!detailedDiagnosticsRequested) {
      const currentCandidates = candidatesRef.current;
      const compactSurfaces = currentCandidates
        .filter((candidate) => {
          const phase = diagnosticsRef.current[candidate.mediaKey]?.phase;
          return phase === "error" || phase === "playing" || phase === "ready";
        })
        .map((candidate) => {
          const diagnostic = diagnosticsRef.current[candidate.mediaKey];
          return {
            mediaKey: candidate.mediaKey,
            source: "",
            phase: diagnostic?.phase ?? ("idle" as const),
            sourceKind: diagnostic?.sourceKind ?? ("remote" as const),
            renderer: diagnostic?.renderer ?? rendererForWindowRole(windowRole),
            error: diagnostic?.error,
          };
        });
      const mountedPhases = currentCandidates
        .filter((candidate) => mountedKeySet.has(candidate.mediaKey))
        .map((candidate) => diagnosticsRef.current[candidate.mediaKey]?.phase ?? "idle");
      const compactDiscovery = discovery
        ? { ...discovery, items: [], missingItemIds: undefined, invalidItemIds: undefined }
        : undefined;
      const value = summarizeElectronMediaSurfaceDiagnostics({
        outputId,
        windowRole,
        transitionDurationMs,
        preparationSource,
        manifestRevision,
        manifestOutlineId,
        manifestOutlineName,
        manifestPublishedAt,
        candidateCount: currentCandidates.length,
        discoveredCount: discovery?.uniqueVideoInventoryCount ?? currentCandidates.length,
        pendingCacheCount: discovery?.pendingHlsCacheCount ?? 0,
        evictions: [],
        surfaces: compactSurfaces,
        renderPath: lastSendPath,
        lastSendPath,
        lastMediaKey,
        posterShown,
        discovery: compactDiscovery,
        finiteVideoCount: discovery?.finitePlayableSourceCount ?? currentCandidates.length,
        serviceItemCount: discovery?.itemCount,
        currentItemId: discovery?.currentItemId,
        currentItemReadyCount: currentCandidates.filter((candidate) =>
          candidate.itemId === discovery?.currentItemId &&
          ["ready", "playing"].includes(diagnosticsRef.current[candidate.mediaKey]?.phase ?? ""),
        ).length,
        poolCapacity,
        performanceClass,
        surfaceCount: mountedKeySet.size,
        readyCount: mountedPhases.filter((phase) => phase === "ready").length,
        preparingCount: mountedPhases.filter((phase) => phase === "loading" || phase === "preparing").length,
        playingCount: mountedPhases.filter((phase) => phase === "playing").length,
        resettingCount: mountedPhases.filter((phase) => phase === "resetting").length,
        errorCount: mountedPhases.filter((phase) => phase === "error").length,
      });
      latestDiagnosticsRef.current = value;
      (window as Window & { __wsMediaSurfacePoolDiagnostics?: unknown }).__wsMediaSurfacePoolDiagnostics = value;
      publishElectronMediaSurfaceDiagnostics(value);
      return () => {
        const target = window as Window & { __wsMediaSurfacePoolDiagnostics?: unknown };
        if (target.__wsMediaSurfacePoolDiagnostics === value) {
          delete target.__wsMediaSurfacePoolDiagnostics;
        }
      };
    }
    const currentCandidates = candidatesRef.current;
    const detailsByKey = new Map(
      (candidateDiagnostics ?? []).map((detail) => [detail.mediaKey, detail]),
    );
    currentCandidates.forEach((candidate) => {
      const discovered = detailsByKey.get(candidate.mediaKey);
      const pendingCache = isHLSVideoSource(candidate.source);
      const eligible = isPlayableMediaSource(candidate.source) && !pendingCache;
      detailsByKey.set(candidate.mediaKey, {
        ...discovered,
        mediaKey: candidate.mediaKey,
        originalSource: discovered?.originalSource ?? candidate.originalSource ?? candidate.source,
        resolvedSource: discovered?.resolvedSource ?? candidate.source,
        sourceKind: discovered?.sourceKind ?? candidate.sourceKind ?? ("unknown" as const),
        status: discovered?.status ?? (eligible ? ("eligible" as const) : pendingCache ? ("pending-cache" as const) : ("excluded" as const)),
        cacheStatus: discovered?.cacheStatus ?? (pendingCache ? ("pending" as const) : eligible && candidate.sourceKind === "cache" ? ("cached" as const) : eligible ? ("not-required" as const) : ("not-cacheable" as const)),
        eligible: discovered?.eligible ?? eligible,
        reason: discovered?.reason ?? candidate.reason ?? "selected for preparation",
        itemId: discovered?.itemId ?? candidate.itemId,
        itemName: discovered?.itemName ?? candidate.itemName,
        itemIndex: discovered?.itemIndex ?? candidate.itemIndex,
        isCurrentItem: discovered?.isCurrentItem ?? (candidate.itemId != null && candidate.itemId === discovery?.currentItemId),
      });
    });
    const details = [...detailsByKey.values()];
    const candidateByKey = new Map(
      currentCandidates.map((candidate) => [candidate.mediaKey, candidate]),
    );
    const detailsWithSurfaceState = details.map((detail) => {
      const candidate = candidateByKey.get(detail.mediaKey);
      const surface = diagnostics[detail.mediaKey];
      return {
        ...detail,
        selected: Boolean(candidate),
        priority: candidate?.priority,
        protected: candidate?.protected,
        surfaceState: surface?.surfaceState,
      };
    });
    const surfaceDiagnostics = currentCandidates
      .filter((candidate) => mountedKeySet.has(candidate.mediaKey))
      .map((candidate, index) => {
        const diagnostic = diagnostics[candidate.mediaKey];
        return {
          mediaKey: candidate.mediaKey,
          source: diagnostic?.source || candidate.source,
          phase: diagnostic?.phase ?? ("idle" as const),
          sourceKind: diagnostic?.sourceKind ?? ("remote" as const),
          renderer: diagnostic?.renderer ?? rendererForWindowRole(windowRole),
          geometryReady: diagnostic?.geometryReady,
          geometryReason: diagnostic?.geometryReason,
          framePresentedReady: diagnostic?.framePresentedReady,
          expectedSource: diagnostic?.expectedSource,
          actualCurrentSrc: diagnostic?.actualCurrentSrc,
          canonicalSourceMatch: diagnostic?.canonicalSourceMatch,
          surfaceRect: diagnostic?.surfaceRect,
          videoRect: diagnostic?.videoRect,
          intrinsicVideoSize: diagnostic?.intrinsicVideoSize,
          objectFit: diagnostic?.objectFit,
          sourceUnchanged: diagnostic?.sourceUnchanged,
          priority: diagnostic?.priority ?? candidate.priority ?? index,
          protected: diagnostic?.protected ?? candidate.protected,
          prepareToFrameReadyMs: diagnostic?.prepareToFrameReadyMs,
          surfaceState: diagnostic?.surfaceState,
          lifecyclePhase: diagnostic?.lifecyclePhase,
          lifecycleRoute: diagnostic?.lifecycleRoute,
          lifecycleRole: diagnostic?.lifecycleRole,
          lifecycleOutlineId: diagnostic?.lifecycleOutlineId,
          lifecycleGeneration: diagnostic?.lifecycleGeneration,
          lifecycleFrame: diagnostic?.lifecycleFrame,
          sendStateBeforeRequest: diagnostic?.sendStateBeforeRequest,
          sendCurrentTime: diagnostic?.sendCurrentTime,
          sendReadyState: diagnostic?.sendReadyState,
          sendPaused: diagnostic?.sendPaused,
          sendSeeking: diagnostic?.sendSeeking,
          sendBufferedRanges: diagnostic?.sendBufferedRanges,
          sendRequestTimestamp: diagnostic?.sendRequestTimestamp,
          sendTimestamp: diagnostic?.sendTimestamp,
          wasReadyBeforeSend: diagnostic?.wasReadyBeforeSend,
          playCalledTimestamp: diagnostic?.playCalledTimestamp,
          playRequestTimestamp: diagnostic?.playRequestTimestamp,
          playResolvedTimestamp: diagnostic?.playResolvedTimestamp,
          transitionStartTimestamp: diagnostic?.transitionStartTimestamp,
          firstAdvancingFrameTimestamp:
            diagnostic?.firstAdvancingFrameTimestamp,
          transitionCompleteTimestamp: diagnostic?.transitionCompleteTimestamp,
          sendToTransitionStartMs: diagnostic?.sendToTransitionStartMs,
          sendToPlayRequestMs: diagnostic?.sendToPlayRequestMs,
          sendToPlayResolvedMs: diagnostic?.sendToPlayResolvedMs,
          sendToFirstAdvancingFrameMs:
            diagnostic?.sendToFirstAdvancingFrameMs,
          lastUsedAt: diagnostic?.lastUsedAt,
          error: diagnostic?.error,
        };
      });
    const value = summarizeElectronMediaSurfaceDiagnostics({
      outputId,
      windowRole,
      transitionDurationMs,
      preparationSource,
      manifestRevision,
      manifestOutlineId,
      manifestOutlineName,
      manifestPublishedAt,
      candidateCount: currentCandidates.length,
      discoveredCount: details.length,
      pendingCacheCount: details.filter(
        (detail) =>
          detail.cacheStatus === "pending" ||
          detail.cacheStatus === "cache-in-progress" ||
          detail.cacheStatus === "retry-scheduled",
      ).length,
      candidateDetails: detailsWithSurfaceState,
      evictions: evictionHistoryRef.current,
      surfaces: surfaceDiagnostics,
      renderPath: lastSendPath,
      lastSendPath,
      lastMediaKey,
      posterShown,
      discovery,
      finiteVideoCount:
        discovery?.uniqueFiniteVideoCount ??
        new Set(
          details
            .filter((detail) => detail.status !== "excluded")
            .map((detail) => detail.mediaKey),
        ).size,
      serviceItemCount: discovery?.itemCount,
      currentItemId: discovery?.currentItemId,
      currentItemVideoCount: new Set(
        details
          .filter(
            (detail) =>
              detail.isCurrentItem && detail.status !== "excluded",
          )
          .map((detail) => detail.mediaKey),
      ).size,
      currentItemReadyCount: new Set(
        surfaceDiagnostics
          .filter(
            (surface) =>
                details.find((detail) => detail.mediaKey === surface.mediaKey)
                ?.isCurrentItem &&
                (surface.phase === "ready" || surface.phase === "playing"),
          )
          .map((surface) => surface.mediaKey),
      ).size,
      poolCapacity,
      performanceClass,
    });
    latestDiagnosticsRef.current = value;
    (
      window as Window & { __wsMediaSurfacePoolDiagnostics?: unknown }
    ).__wsMediaSurfacePoolDiagnostics = value;
    publishElectronMediaSurfaceDiagnostics(value);
    return () => {
      const target = window as Window & {
        __wsMediaSurfacePoolDiagnostics?: unknown;
      };
      if (target.__wsMediaSurfacePoolDiagnostics === value) {
        delete target.__wsMediaSurfacePoolDiagnostics;
      }
    };
  }, [
    candidateSignature,
    candidateDiagnostics,
    diagnostics,
    enabled,
    lastMediaKey,
    lastSendPath,
    mountedKeySet,
    outputId,
    poolCapacity,
    performanceClass,
    posterShown,
    transitionComplete,
    transitionStart,
    transitionDurationMs,
    preparationSource,
    manifestRevision,
    manifestOutlineId,
    manifestOutlineName,
    manifestPublishedAt,
    windowRole,
    discovery,
    detailedDiagnosticsRequested,
  ]);

  useEffect(() => {
    if (!enabled || !windowRole) return;
    return subscribeToElectronMediaSurfaceDiagnostics(
      () => undefined,
      () => {
        setDetailedDiagnosticsRequested(true);
        if (detailRequestTimeoutRef.current) window.clearTimeout(detailRequestTimeoutRef.current);
        detailRequestTimeoutRef.current = window.setTimeout(() => setDetailedDiagnosticsRequested(false), 12_000);
        if (latestDiagnosticsRef.current) {
          publishElectronMediaSurfaceDiagnostics(latestDiagnosticsRef.current);
        }
      },
      (request) => {
        if (request.outputId !== outputId) return;
        const targets = request.mediaKeys.length > 0
          ? request.mediaKeys
          : candidates
              .filter((candidate) => diagnosticsRef.current[candidate.mediaKey]?.phase === "error")
              .map((candidate) => candidate.mediaKey);
        setRetrySignals((current) => {
          const next = { ...current };
          targets.forEach((mediaKey) => { next[mediaKey] = (next[mediaKey] ?? 0) + 1; });
          return next;
        });
      },
      () => {
        if (detailRequestTimeoutRef.current) window.clearTimeout(detailRequestTimeoutRef.current);
        setDetailedDiagnosticsRequested(false);
      },
    );
  }, [candidates, enabled, outputId, windowRole]);

  useEffect(() => () => {
    if (detailRequestTimeoutRef.current) window.clearTimeout(detailRequestTimeoutRef.current);
  }, []);

  if (!enabled) return null;
  return (
    <div
      ref={poolElementRef}
      className="pointer-events-none absolute inset-0"
      data-testid="electron-media-surface-pool"
    >
      {candidates.map((candidate) => (
        <PreparedSurface
          key={`${lifecycleRoute}:${lifecycleRole}:${candidate.mediaKey}`}
          candidate={candidate}
          view={viewsByKey.get(candidate.mediaKey)}
          enabled={enabled}
          onStatusChange={onStatusChange}
          route={lifecycleRoute}
          role={lifecycleRole}
          outlineId={outlineId}
          onReadyChange={onReadyChange}
          onGeometryReadyChange={onGeometryReadyChange}
          onFirstAdvancingFrameChange={onFirstAdvancingFrameChange}
          onPreparationFailure={onPreparationFailure}
          onSurfaceElement={handleSurfaceElement}
          onDiagnosticChange={handleDiagnosticChange}
          retrySignal={retrySignals[candidate.mediaKey] ?? 0}
          stageRect={stageRect}
        />
      ))}
    </div>
  );
};

export default ElectronMediaSurfacePool;
