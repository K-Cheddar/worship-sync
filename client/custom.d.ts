declare module "*.svg" {
  import * as React from "react";

  const ReactComponent: React.FunctionComponent<
    React.SVGProps<SVGSVGElement> & { title?: string }
  >;

  export default ReactComponent;
}

// Electron API Types
interface Display {
  id: number;
  bounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  workArea: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  scaleFactor: number;
  rotation: number;
  internal: boolean;
  label?: string;
}

/**
 * Key identifying a display window. Built-in surfaces keep "projector",
 * "monitor", and "board"; a window opened for a display output uses that
 * output id.
 */
type WindowType = string;

interface WindowState {
  displayId?: number;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  isFullScreen?: boolean;
}

interface WindowStatesInfo {
  /** Per-window state keyed by window key, each carrying whether it is open. */
  displays: Record<string, WindowState & { isOpen: boolean }>;
}

interface ElectronDesktopCaptureSource {
  id: string;
  name: string;
  thumbnailDataUrl?: string;
}

interface ElectronLocalAsset {
  /** Native base hash returned only for a staged relink. */
  previousContentHash?: string;
  assetId: string;
  workspaceId?: string;
  kind: "image" | "video" | "audio" | "pdf";
  fileName: string;
  contentType: string;
  contentHash?: string;
  storageMode?: "managed" | "linked";
  size: number;
  width?: number;
  height?: number;
  createdAt: string;
  updatedAt: string;
  url: string;
  savedFileName?: string;
}

interface PreparedVideoSourceInfo {
  source: string;
  sourceUrl: string;
  contentType?: string;
}

interface PreparedVideoMetricValue {
  status: "available" | "unsupported";
  value?: number;
  reason?: string;
}

interface PreparedVideoMetrics {
  status:
    | "available"
    | "ipc_unavailable"
    | "renderer_pid_not_matched"
    | "metric_unsupported"
    | "stale";
  timestamp?: number;
  rendererPid?: number;
  matchedPid?: number;
  processType?: string;
  memory: {
    private?: PreparedVideoMetricValue;
    workingSet?: PreparedVideoMetricValue;
  };
  cpu: PreparedVideoMetricValue;
  total?: {
    privateMemory: PreparedVideoMetricValue;
    workingSetMemory: PreparedVideoMetricValue;
    cpu: PreparedVideoMetricValue;
    processCount: number;
  };
  processes?: Array<{
    pid: number;
    processType: string;
    name?: string;
    serviceName?: string;
    labels: string[];
    memory: {
      private?: PreparedVideoMetricValue;
      workingSet?: PreparedVideoMetricValue;
    };
    cpu: PreparedVideoMetricValue;
  }>;
  reason?: string;
}

interface ResourcePolicy {
  mode: "auto" | "efficiency" | "maximum-performance";
  tier: 0 | 1 | 2 | 3 | 4;
  pressure: "healthy" | "elevated" | "constrained" | "critical" | "unknown";
  underSustainedPressure: boolean;
  metrics: "available" | "partial" | "unavailable" | "stale";
  recommendations: {
    optionalPreviewWork: "normal" | "reduced" | "minimal" | "paused";
    distantMediaPreparation: "normal" | "reduced" | "minimal" | "paused";
    backgroundWork: "normal" | "reduced" | "minimal" | "paused";
    operatorPreviewQuality: "normal" | "reduced" | "minimal" | "paused";
    captureQuality: "subsystem-controlled";
    audiencePlayback: "protected";
  };
}

interface ObsStudioAPI {
  setCurrentScene?: (sceneName: string) => void;
  getCurrentScene?: (callback: (scene: { name?: string }) => void) => void;
}

interface Window {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
  };
  sqlitePlugin?: {
    openDatabase: (options: {
      name: string;
      location?: string;
      iosDatabaseLocation?: string;
    }) => unknown;
  };
  obsstudio?: ObsStudioAPI;
}
