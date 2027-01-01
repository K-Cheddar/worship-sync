import type { PresentationViewAction } from "./transferModel";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Activity, Minus, X } from "lucide-react";
import Button from "../components/Button/Button";
import Modal from "../components/Modal/Modal";
import { TransferProgress } from "../components/TransferProgress/TransferProgress";
import type { CanvaImportProgressEvent, CanvaImportResult } from "../api/canva";
import { formatCanvaImportError } from "../utils/canvaImportError";
import { getActivitySummary, getMediaTransferOverview, getTransferOverview, type Transfer } from "./transferModel";
import { uploadChurchResource } from "../api/auth";
import type { ChurchResource } from "../types/churchResource";
import type PouchDB from "pouchdb-browser";
import { ControllerInfoContext } from "./controllerInfo";
import { globalFireDbInfo, GlobalInfoContext } from "./globalInfo";
import { getContentDatabaseSessionToken } from "../utils/contentReplicationActivity";

type CanvaStatus = "queued" | "exporting" | "processing" | "finalizing" | "completed" | "partial" | "failed" | "cancelled";
type CanvaPageState = {
  status: "waiting" | "exporting" | "processing" | "saving" | "ready" | "error" | "cancelled";
  requested?: boolean;
  processed?: boolean;
  skipped?: boolean;
};
type CanvaTransferRuntime = {
  id: string;
  title: string;
  format: "png" | "mp4";
  pages: number[];
  status: CanvaStatus;
  lastProgress?: number;
  pageStatus: Record<number, CanvaPageState>;
  error?: string;
  importedCount?: number;
  viewPresentation?: PresentationViewAction;
  failedPages?: Array<{ page: number; error: string }>;
  customItemError?: string;
  customItemRetry?: () => Promise<PresentationViewAction | void>;
  customItemRetryPending?: boolean;
  cleanupRetry?: () => Promise<void>;
  cleanupRetryPending?: boolean;
  cleanupError?: string;
  dedupeKey?: string;
  controller?: AbortController;
  run: (signal: AbortSignal, onProgress: (event: CanvaImportProgressEvent) => void) => Promise<CanvaImportResult>;
  finalize: (result: CanvaImportResult, signal: AbortSignal, onPagesPersisted: (pages: number[]) => void) => Promise<{ importedCount: number; viewPresentation?: PresentationViewAction; failedPages?: CanvaImportResult["failedPages"]; customItemError?: string }>;
};

type ResourceUploadFile = {
  file: File;
  name: string;
  status: "queued" | "active" | "complete" | "failed";
  error?: string;
  progress: number | null;
};
type ResourceUploadRuntime = {
  id: string;
  churchId: string;
  files: ResourceUploadFile[];
  retryUnregister?: () => void;
  running: boolean;
};
export type ResourceUploadInput = {
  id: string;
  churchId: string;
  files: Array<{ file: File; name: string }>;
};

export type CanvaTransferInput = Omit<CanvaTransferRuntime, "status" | "lastProgress" | "pageStatus" | "controller" | "customItemRetryPending" | "cleanupRetryPending" | "cleanupError">;
export type ActiveTransferSummary = Pick<Transfer, "id" | "name" | "type" | "status" | "progress" | "phase" | "detail" | "error" | "result">;

export type MediaDeletionQueueControl = {
  isCancellationRequested: () => boolean;
  isCancellationAvailable: () => boolean;
  setCancellationAvailable: (available: boolean) => void;
};

export type MediaDeletionQueueScope = {
  churchId: string;
  databaseName: string | null;
};

export type MediaDeletionQueueTarget =
  | { kind: "folder"; folderId: string }
  | { kind: "items"; mediaIds: string[] };

export type MediaDeletionQueueJob = {
  id: string;
  target: MediaDeletionQueueTarget;
  scope: MediaDeletionQueueScope;
  transfer: Transfer;
  run: (control: MediaDeletionQueueControl) => Promise<void>;
  cancelQueued: () => void | Promise<void>;
  cancelRequested: () => void;
  cancelUnavailable: () => void;
};

type MediaDeletionQueueEntry = MediaDeletionQueueJob & {
  started: boolean;
  cancellationAvailable: boolean;
  cancellationRequested: boolean;
  unregisterCancel?: () => void;
};

const getMediaDeletionQueueEntryKey = (
  scope: MediaDeletionQueueScope,
  id: string,
) => JSON.stringify([scope.churchId, scope.databaseName, id]);

type TransferContextValue = {
  transfers: Transfer[];
  isMinimized: boolean;
  minimizeTransfers: () => void;
  restoreTransfers: () => void;
  registerActivityHost: () => () => void;
  startCanvaTransfer: (input: CanvaTransferInput) => string;
  startResourceUpload: (input: ResourceUploadInput) => string;
  registerResourceUploadListener: (id: string, listener: (resources: ChurchResource[]) => void) => () => void;
  updateTransfer: (transfer: Transfer) => void;
  removeTransfer: (id: string) => void;
  registerTransferAction: (id: string, key: string, handler: () => void | Promise<void>) => () => void;
  runTransferAction: (id: string, key: string) => Promise<void>;
  enqueueMediaDeletion: (job: MediaDeletionQueueJob) => MediaDeletionQueueControl | null;
};

export type DeletionSessionIdentity = {
  db: PouchDB.Database | undefined;
  database: string;
  churchId: string;
  userId: string;
  sessionKind: string | null;
  loginState: string;
  access: string;
  firebaseDb: typeof globalFireDbInfo.db;
  firebaseChurchId: string;
  canWriteTimers: boolean;
  contentSessionToken: symbol | null;
};

type TransferActionsValue = Omit<TransferContextValue, "transfers" | "isMinimized" | "minimizeTransfers" | "restoreTransfers" | "registerActivityHost"> & {
  getTransfer: (id: string) => Transfer | undefined;
  getCurrentDeletionSessionIdentity: () => DeletionSessionIdentity;
  updateDeletionSessionIdentity: (identity: Pick<DeletionSessionIdentity, "db" | "contentSessionToken">) => void;
};

const TransferContext = createContext<TransferContextValue | null>(null);
const TransferActionsContext = createContext<TransferActionsValue | null>(null);
export const useTransfers = () => {
  const context = useContext(TransferContext);
  if (!context) throw new Error("Transfer panel is unavailable.");
  return context;
};
export const useOptionalTransfers = () => useContext(TransferContext);
export const useTransferActions = () => {
  const context = useContext(TransferActionsContext);
  if (!context) throw new Error("Transfer actions are unavailable.");
  return context;
};
export const useOptionalTransferActions = () => useContext(TransferActionsContext);

const getCanvaProgress = (item: CanvaTransferRuntime) => {
  const pages = item.pages.filter((page) => !item.pageStatus[page]?.skipped);
  const requested = pages.filter((page) => item.pageStatus[page]?.requested).length;
  const processed = pages.filter((page) => item.pageStatus[page]?.processed).length;
  return { total: pages.length, requested, processed };
};

const toCanvaTransfer = (job: CanvaTransferRuntime): Transfer => {
  const { total, requested, processed } = getCanvaProgress(job);
  const processing = job.status === "processing" || Object.values(job.pageStatus).some((page) => ["processing", "saving"].includes(page.status) || (page.status === "ready" && !page.skipped));
  const terminal = ["completed", "partial", "failed", "cancelled"].includes(job.status);
  const status: Transfer["status"] = job.status === "queued" ? "queued"
    : job.status === "completed" ? "complete"
      : job.status === "partial" ? "partial"
      : job.status === "failed" ? "failed"
        : job.status === "cancelled" ? "cancelled" : "active";
  const calculatedProgress = status === "complete" ? 100 : total ? ((requested + processed) / (total * 2)) * 100 : 0;
  job.lastProgress = status === "complete" ? 100 : Math.max(job.lastProgress ?? 0, calculatedProgress);
  const progress = job.lastProgress;
  const currentWaiting = job.pages.find((page) => job.pageStatus[page]?.status === "waiting");
  const phase = status === "complete" || status === "partial"
    ? { key: status, label: status === "partial" ? "Import completed with some pages failed" : "Import complete" }
    : status === "failed"
      ? { key: "failed", label: "Import failed" }
      : status === "cancelled"
        ? { key: "cancelled", label: "Import cancelled" }
        : status === "queued"
          ? { key: "queued", label: "Queued for Canva" }
          : job.status === "finalizing"
            ? { key: "finalizing", label: "Saving presentation slides", current: processed, total }
            : processing
              ? { key: "processing", label: "Processing Canva pages", current: processed, total }
              : currentWaiting && requested === 0
                ? { key: "waiting", label: `Waiting for Canva to prepare export · page ${currentWaiting} of ${job.pages.length}` }
                : { key: "requesting", label: "Requesting Canva export", current: requested, total };
  const failedPageDetails = job.failedPages?.length
    ? job.failedPages.map(({ page, error }) => `Page ${page}: ${error}`).join(" ")
    : undefined;
  const errorMessage = job.cleanupError
    ? `Some unused Canva files still need cleanup. ${job.cleanupError}`
    : job.customItemError
      ? `Media was imported, but the custom item was not created. ${job.customItemError}`
      : job.error;
  const actions: NonNullable<Transfer["actions"]> = [];
  if (!terminal) actions.push({
    key: "cancel",
    label: `Cancel ${job.title}`,
    confirmation: {
      title: "Cancel this import?",
      description: `Cancel importing “${job.title}”? Pages already saved in Media will remain available.`,
      confirmLabel: "Cancel import",
    },
  });
  else actions.push({ key: "dismiss", label: "Dismiss" });
  if (job.cleanupError && job.cleanupRetry) actions.push({ key: "retry-cleanup", label: job.cleanupRetryPending ? "Cleaning up…" : "Retry cleanup", pending: job.cleanupRetryPending });
  if (job.customItemError && job.customItemRetry) actions.push({ key: "retry-custom-item", label: job.customItemRetryPending ? "Creating…" : "Retry custom item", pending: job.customItemRetryPending });
  const detail = job.importedCount !== undefined
    ? `${job.status === "partial" ? "Import completed with some pages failed · " : ""}${processed} of ${total} pages processed · ${job.importedCount} slides imported${failedPageDetails ? ` · ${failedPageDetails}` : ""}`
    : terminal ? `${processed} of ${total} pages processed${failedPageDetails ? ` · ${failedPageDetails}` : ""}` : failedPageDetails;
  return {
    id: job.id,
    type: "Canva",
    name: job.title,
    status,
    progress: Number.isFinite(progress) ? Math.max(0, Math.min(100, progress)) : null,
    phase,
    ...(detail ? { detail } : {}),
    ...(errorMessage ? { error: { message: errorMessage } } : {}),
    ...(job.viewPresentation ? { result: { label: "View presentation", ...job.viewPresentation } } : {}),
    canCancel: !terminal,
    blocksUnload: status === "queued" || status === "active",
    actions,
  };
};

const activityAccentClass = (accent: ReturnType<typeof getActivitySummary>["accent"]) =>
  accent === "attention" ? "text-amber-300" : accent === "active" ? "text-cyan-300" : "text-gray-400";

const TransferPanel = ({ transfers, isMinimized, hasLocalActivityHost, onMinimize, onRestore, runTransferAction }: {
  transfers: Transfer[];
  isMinimized: boolean;
  hasLocalActivityHost: boolean;
  onMinimize: () => void;
  onRestore: () => void;
  runTransferAction: TransferContextValue["runTransferAction"];
}) => {
  const [confirmation, setConfirmation] = useState<{ transfer: Transfer; action: NonNullable<Transfer["actions"]>[number] } | null>(null);
  const [isDismissingActivity, setIsDismissingActivity] = useState(false);
  const summary = getActivitySummary(transfers);
  if (!transfers.length) return null;
  const hasPendingActivityAction = transfers.some((transfer) => transfer.actions?.some((action) => action.pending));
  const canDismissActivity = summary.activeCount === 0 && !hasPendingActivityAction;
  const showFallback = isMinimized && !hasLocalActivityHost;
  const dismissActivity = async () => {
    if (isDismissingActivity) return;
    setIsDismissingActivity(true);
    try {
      await Promise.allSettled(transfers.map((transfer) => runTransferAction(transfer.id, "dismiss")));
    } finally {
      setIsDismissingActivity(false);
    }
  };
  return (
    <>
      {showFallback ? <button type="button" aria-label={`Show ${summary.label}`} data-testid="global-activity-fallback" onClick={onRestore} className="fixed bottom-[calc(1rem+var(--app-safe-area-bottom))] right-[calc(1rem+var(--app-safe-area-right))] z-[80] flex cursor-pointer items-center gap-2 rounded-lg border border-gray-600 bg-gray-900 px-3 py-2 text-sm font-semibold text-white shadow-2xl shadow-black/50 transition-colors duration-150 hover:bg-gray-800 motion-reduce:transition-none"><Activity size={16} aria-hidden data-testid="activity-icon" className={activityAccentClass(summary.accent)} />{summary.label}</button> : null}
      <aside aria-label="Activity" aria-hidden={isMinimized || undefined} data-testid="activity-panel" className={`fixed bottom-[calc(1rem+var(--app-safe-area-bottom))] right-[calc(1rem+var(--app-safe-area-right))] z-[80] origin-bottom-right transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none w-[min(24rem,calc(100vw-var(--app-safe-area-left)-var(--app-safe-area-right)-2rem))] overflow-hidden rounded-lg border border-gray-600 bg-gray-900 text-white shadow-2xl ${isMinimized ? "pointer-events-none scale-95 opacity-0" : "scale-100 opacity-100"}`}>
        <div className="flex items-center justify-between border-b border-gray-700 px-3 py-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold"><Activity size={16} aria-hidden data-testid="activity-icon" className={activityAccentClass(summary.accent)} />{summary.label}</h2>
          {canDismissActivity
            ? <Button variant="tertiary" svg={X} title={isDismissingActivity ? "Dismissing activity" : "Dismiss activity"} aria-label={isDismissingActivity ? "Dismissing activity" : "Dismiss activity"} aria-busy={isDismissingActivity} disabled={isDismissingActivity} onClick={() => void dismissActivity()} />
            : <Button variant="tertiary" svg={Minus} title="Minimize activity" aria-label="Minimize activity" onClick={onMinimize} />}
        </div>
        <ul className="max-h-[min(60vh,28rem)] space-y-2 overflow-y-auto p-2">
          {transfers.map((transfer) => {
            const actions = transfer.actions?.filter((action) => !canDismissActivity || action.key !== "dismiss");
            return <li key={transfer.id} className="rounded-md bg-gray-800 p-3">
              <TransferProgress transfer={transfer} variant="card" onResultAction={(key) => void runTransferAction(transfer.id, key)} />
              {actions?.length ? <div className="mt-2 flex flex-wrap gap-2">
                {actions.map((action) => <Button key={action.key} variant="tertiary" disabled={action.pending} onClick={() => {
                  if (action.confirmation) setConfirmation({ transfer, action });
                  else void runTransferAction(transfer.id, action.key);
                }}>{action.label}</Button>)}
              </div> : null}
            </li>;
          })}
        </ul>
      </aside>
      <Modal isOpen={Boolean(confirmation) && !isMinimized} onClose={() => setConfirmation(null)} title={confirmation?.action.confirmation?.title || "Confirm activity action"} description={confirmation?.action.confirmation?.description} size="sm">
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirmation(null)}>Keep importing</Button>
          <Button onClick={() => {
            if (confirmation) void runTransferAction(confirmation.transfer.id, confirmation.action.key);
            setConfirmation(null);
          }}>{confirmation?.action.confirmation?.confirmLabel || "Continue"}</Button>
        </div>
      </Modal>
    </>
  );
};

const TransferTaskbarProgress = ({ transfers }: { transfers: Transfer[] }) => {
  const overview = getMediaTransferOverview(transfers);
  useEffect(() => {
    const api = window.electronAPI;
    if (!api) return;
    const active = overview.activeCount > 0;
    api.setUploadInProgress(active);
    if (api.setTaskbarUploadProgress) {
      void api.setTaskbarUploadProgress(active && overview.progress !== null ? overview.progress / 100 : null);
    }
  }, [overview.activeCount, overview.progress]);
  useEffect(() => () => {
    const api = window.electronAPI;
    api?.setUploadInProgress(false);
    if (api?.setTaskbarUploadProgress) void api.setTaskbarUploadProgress(null);
  }, []);
  return null;
};

export const TransferProvider = ({ children }: { children: ReactNode }) => {
  const controllerInfo = useContext(ControllerInfoContext);
  const globalInfo = useContext(GlobalInfoContext);
  const deletionSessionIdentityRef = useRef<DeletionSessionIdentity>({
    db: undefined,
    database: "",
    churchId: "",
    userId: "",
    sessionKind: null,
    loginState: "idle",
    access: "none",
    firebaseDb: undefined,
    firebaseChurchId: "",
    canWriteTimers: false,
    contentSessionToken: null,
  });
  const databaseName = globalInfo?.database ?? "";
  const currentDeletionIdentity = deletionSessionIdentityRef.current;
  deletionSessionIdentityRef.current = {
    db: controllerInfo ? controllerInfo.db : currentDeletionIdentity.db,
    database: databaseName,
    churchId: globalInfo?.churchId ?? "",
    userId: globalInfo?.userId ?? "",
    sessionKind: globalInfo?.sessionKind ?? null,
    loginState: globalInfo?.loginState ?? "idle",
    access: globalInfo?.access ?? "none",
    firebaseDb: globalFireDbInfo.db,
    firebaseChurchId: globalFireDbInfo.churchId,
    canWriteTimers: globalFireDbInfo.writeCapabilities.timers,
    contentSessionToken: controllerInfo
      ? controllerInfo.db ? getContentDatabaseSessionToken(controllerInfo.db.name) : null
      : currentDeletionIdentity.contentSessionToken,
  };
  const getCurrentDeletionSessionIdentity = useCallback(
    () => ({
      ...deletionSessionIdentityRef.current,
      firebaseDb: globalFireDbInfo.db,
      firebaseChurchId: globalFireDbInfo.churchId,
      canWriteTimers: globalFireDbInfo.writeCapabilities.timers,
    }),
    [],
  );
  const updateDeletionSessionIdentity = useCallback(
    (identity: Pick<DeletionSessionIdentity, "db" | "contentSessionToken">) => {
      deletionSessionIdentityRef.current = {
        ...deletionSessionIdentityRef.current,
        ...identity,
      };
    },
    [],
  );
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const transfersRef = useRef(transfers);
  transfersRef.current = transfers;
  const [isMinimized, setIsMinimized] = useState(false);
  const activityHosts = useRef(new Set<symbol>());
  const [activityHostCount, setActivityHostCount] = useState(0);
  const canvaQueue = useRef(Promise.resolve());
  const jobs = useRef(new Map<string, CanvaTransferRuntime>());
  const resourceJobs = useRef(new Map<string, ResourceUploadRuntime>());
  const resourceUploadListeners = useRef(new Map<string, (resources: ChurchResource[]) => void>());
  const dedupeJobs = useRef(new Map<string, string>());
  const actionHandlers = useRef(new Map<string, Map<string, () => void | Promise<void>>>());
  const mediaDeletionQueue = useRef<{
    pending: MediaDeletionQueueEntry[];
    active: MediaDeletionQueueEntry | null;
    entries: Map<string, MediaDeletionQueueEntry>;
  }>({ pending: [], active: null, entries: new Map() });
  const drainMediaDeletionQueueRef = useRef<() => void>(() => undefined);
  const unregisterTransferActions = useCallback((id: string) => {
    actionHandlers.current.delete(id);
  }, []);
  const registerTransferAction = useCallback<TransferContextValue["registerTransferAction"]>((id, key, handler) => {
    const handlers = actionHandlers.current.get(id) ?? new Map();
    handlers.set(key, handler);
    actionHandlers.current.set(id, handlers);
    return () => {
      const current = actionHandlers.current.get(id);
      if (current?.get(key) !== handler) return;
      current.delete(key);
      if (!current.size) actionHandlers.current.delete(id);
    };
  }, []);
  const publishCanva = useCallback((job: CanvaTransferRuntime) => {
    const normalized = toCanvaTransfer(job);
    setTransfers((current) => [normalized, ...current.filter((transfer) => transfer.id !== job.id)]);
  }, []);

  const registerResourceUploadListener = useCallback<TransferContextValue["registerResourceUploadListener"]>((id, listener) => {
    resourceUploadListeners.current.set(id, listener);
    return () => {
      if (resourceUploadListeners.current.get(id) === listener) resourceUploadListeners.current.delete(id);
    };
  }, []);

  const startResourceUpload = useCallback<TransferContextValue["startResourceUpload"]>((input) => {
    const runtime: ResourceUploadRuntime = {
      id: input.id,
      churchId: input.churchId,
      files: input.files.map(({ file, name }) => ({ file, name, status: "queued", progress: null })),
      running: false,
    };
    resourceJobs.current.set(runtime.id, runtime);
    const publish = (status: Transfer["status"], phase: string) => {
      const complete = runtime.files.filter((file) => file.status === "complete").length;
      const total = runtime.files.length;
      const progress = total
        ? runtime.files.reduce((sum, file) => sum + (file.status === "complete" ? 100 : file.status === "active" ? file.progress || 0 : 0), 0) / total
        : 100;
      const failures = runtime.files.filter((file) => file.status === "failed");
      const files = runtime.files.map((file, index) => ({
        id: `${runtime.id}-${index}`,
        name: file.name,
        status: file.status === "complete" ? "complete" as const : file.status === "failed" ? "failed" as const : file.status === "active" ? "active" as const : "queued" as const,
        progress: file.progress,
        ...(file.error ? { error: file.error } : {}),
      }));
      const transfer: Transfer = {
        id: runtime.id,
        type: "Resource upload",
        name: total === 1 ? runtime.files[0].name : `${total} resources`,
        status,
        progress,
        phase: { key: phase, label: status === "active" ? phase : status === "complete" ? "Upload complete" : status === "partial" ? "Upload completed with errors" : "Upload failed", ...(status === "active" ? { current: complete + 1, total } : {}) },
        detail: status === "active" ? runtime.files.find((file) => file.status === "active")?.name : `${complete} of ${total} files uploaded`,
        ...(failures.length ? { error: { message: `${failures.length} ${failures.length === 1 ? "file" : "files"} failed to upload.` } } : {}),
        files,
        ...(failures.length ? { actions: [{ key: "retry-failed", label: "Retry failed files" }, { key: "dismiss", label: "Dismiss" }] } : status === "complete" ? { actions: [{ key: "dismiss", label: "Dismiss" }] } : {}),
        blocksUnload: status === "active",
      };
      setTransfers((current) => [transfer, ...current.filter((item) => item.id !== runtime.id)]);
    };
    const execute = async () => {
      if (runtime.running) return;
      runtime.running = true;
      runtime.files.forEach((file) => { if (file.status === "failed") file.status = "queued"; });
      publish("active", "Uploading resources");
      const uploaded: ChurchResource[] = [];
      try {
        for (const [index, pending] of runtime.files.entries()) {
          if (pending.status !== "queued") continue;
          pending.status = "active";
          pending.progress = 0;
          pending.error = undefined;
          publish("active", `Uploading ${index + 1} of ${runtime.files.length}`);
          try {
            const resource = await uploadChurchResource({
              churchId: runtime.churchId,
              file: pending.file,
              name: pending.name,
              onProgress: (progress) => {
                pending.progress = progress;
                publish("active", `Uploading ${index + 1} of ${runtime.files.length}`);
              },
            });
            pending.status = "complete";
            pending.progress = 100;
            uploaded.push(resource);
          } catch (uploadError) {
            pending.status = "failed";
            pending.error = uploadError instanceof Error ? uploadError.message : "Upload failed";
          }
          publish("active", `Uploading ${index + 1} of ${runtime.files.length}`);
        }
        if (uploaded.length) {
          try {
            resourceUploadListeners.current.get(runtime.id)?.(uploaded);
          } catch (error) {
            console.error("Uploaded resources could not be added to the open Resources view:", error);
          }
        }
        const failed = runtime.files.some((file) => file.status === "failed");
        if (failed) {
          runtime.retryUnregister?.();
          runtime.retryUnregister = registerTransferAction(runtime.id, "retry-failed", () => execute());
          publish(runtime.files.some((file) => file.status === "complete") ? "partial" : "failed", "Upload failed");
        } else {
          runtime.retryUnregister?.();
          runtime.retryUnregister = undefined;
          publish("complete", "Upload complete");
        }
      } finally {
        runtime.running = false;
      }
    };
    registerTransferAction(runtime.id, "dismiss", () => {
      runtime.retryUnregister?.();
      resourceJobs.current.delete(runtime.id);
      resourceUploadListeners.current.delete(runtime.id);
      unregisterTransferActions(runtime.id);
      setTransfers((current) => current.filter((item) => item.id !== runtime.id));
    });
    publish("active", "Uploading resources");
    void execute();
    return runtime.id;
  }, [registerTransferAction, unregisterTransferActions]);

  const startCanvaTransfer = useCallback<TransferContextValue["startCanvaTransfer"]>((input) => {
    if (input.dedupeKey) {
      const existingId = dedupeJobs.current.get(input.dedupeKey);
      if (existingId) return existingId;
    }
    const job: CanvaTransferRuntime = { ...input, status: "queued", pageStatus: {}, controller: new AbortController() };
    jobs.current.set(job.id, job);
    if (job.dedupeKey) dedupeJobs.current.set(job.dedupeKey, job.id);
    publishCanva(job);
    const update = (patch: Partial<CanvaTransferRuntime>) => {
      const current = jobs.current.get(job.id);
      if (!current) return;
      Object.assign(current, patch);
      publishCanva(current);
    };
    registerTransferAction(job.id, "dismiss", () => {
      jobs.current.delete(job.id);
      unregisterTransferActions(job.id);
      setTransfers((current) => current.filter((transfer) => transfer.id !== job.id));
    });
    registerTransferAction(job.id, "cancel", () => {
      job.controller?.abort();
      if (job.status === "queued") {
        job.status = "cancelled";
        if (job.dedupeKey && dedupeJobs.current.get(job.dedupeKey) === job.id) dedupeJobs.current.delete(job.dedupeKey);
        job.error = "Canva import cancelled before it started.";
        publishCanva(job);
      }
    });
    registerTransferAction(job.id, "retry-cleanup", async () => {
      if (!job.cleanupRetry) return;
      job.cleanupRetryPending = true;
      publishCanva(job);
      try {
        await job.cleanupRetry();
        job.cleanupError = undefined;
        job.cleanupRetry = undefined;
      } catch (error) {
        job.cleanupError = error instanceof Error ? error.message : "Some files could not be removed. Try again.";
      } finally {
        job.cleanupRetryPending = false;
        publishCanva(job);
      }
    });
    registerTransferAction(job.id, "retry-custom-item", async () => {
      if (!job.customItemRetry) return;
      job.customItemRetryPending = true;
      publishCanva(job);
      try {
        const viewPresentation = await job.customItemRetry();
        job.customItemError = undefined;
        if (viewPresentation) job.viewPresentation = viewPresentation;
        job.status = job.failedPages?.length ? "partial" : "completed";
      } catch (error) {
        job.customItemError = error instanceof Error ? error.message : "Try again.";
      } finally {
        job.customItemRetryPending = false;
        publishCanva(job);
      }
    });
    const execute = async () => {
      const persistedPages = new Set<number>();
      try {
        if (job.status === "cancelled" || job.controller?.signal.aborted) throw new Error("Canva import cancelled.");
        job.status = "exporting";
        publishCanva(job);
        const result = await job.run(job.controller?.signal ?? new AbortController().signal, (event) => {
          if (event.type === "started") {
            update({ status: "exporting", pageStatus: Object.fromEntries((event.pages || job.pages).map((page) => [page, { status: "waiting" }])) });
          } else if (event.type === "page-progress") {
            const item = jobs.current.get(job.id);
            if (!item) return;
            const skipped = item.pageStatus[event.page]?.skipped || event.skipped === true;
            const requested = item.pageStatus[event.page]?.requested || (!skipped && (event.status === "exporting" || event.status === "processing" || event.exported === true));
            const hasStartedProcessing = item.status === "processing" || item.status === "finalizing" || (!skipped && (event.status === "processing" || event.status === "saving" || event.exported === true));
            item.status = hasStartedProcessing ? "processing" : "exporting";
            item.pageStatus = { ...item.pageStatus, [event.page]: {
              ...item.pageStatus[event.page],
              status: event.status === "ready" && !event.skipped ? "saving" : event.status,
              requested,
              ...(skipped ? { skipped: true } : {}),
            } };
            publishCanva(item);
          } else if (event.type === "finalizing") update({ status: "finalizing" });
        });
        update({ status: "finalizing" });
        const completion = await job.finalize(result, job.controller?.signal ?? new AbortController().signal, (pages) => {
          pages.forEach((page) => persistedPages.add(page));
          const item = jobs.current.get(job.id);
          if (!item) return;
          item.pageStatus = { ...item.pageStatus, ...Object.fromEntries(pages.map((page) => [page, { ...item.pageStatus[page], status: "ready", ...(!item.pageStatus[page]?.skipped ? { requested: true, processed: true } : {}) }])) };
          publishCanva(item);
        });
        if (job.controller?.signal.aborted) {
          const savedPages = persistedPages.size;
          update({ status: "cancelled", ...completion, error: `Import cancelled after saving ${savedPages} ${savedPages === 1 ? "page" : "pages"}. Saved Media and custom items remain available.`, pageStatus: Object.fromEntries(job.pages.map((page) => [page, { status: persistedPages.has(page) ? "ready" : "cancelled", ...(persistedPages.has(page) ? { requested: true, processed: true } : {}) }])) });
          return;
        }
        update({ status: completion.failedPages?.length || completion.customItemError ? "partial" : "completed", ...completion });
      } catch (error) {
        if (job.controller?.signal.aborted) {
          const savedPages = persistedPages.size;
          const cleanupMessage = error instanceof Error && /could not be removed/i.test(error.message) ? error.message : "";
          const cancellationMessage = savedPages
            ? `Import cancelled after saving ${savedPages} ${savedPages === 1 ? "page" : "pages"}. Saved Media remains available.`
            : "Import cancelled before any pages were saved.";
          update({ status: "cancelled", error: `${cancellationMessage}${cleanupMessage && !job.cleanupRetry ? ` ${cleanupMessage}` : ""}`, ...(cleanupMessage && job.cleanupRetry ? { cleanupError: cleanupMessage } : {}), pageStatus: Object.fromEntries(job.pages.map((page) => [page, { status: persistedPages.has(page) ? "ready" : "cancelled", ...(persistedPages.has(page) ? { requested: true, processed: true } : {}) }])) });
          return;
        }
        const savedPages = persistedPages.size;
        const message = formatCanvaImportError(error, job.format);
        const rawError = error instanceof Error ? error.message : "";
        update({
          status: savedPages ? "partial" : "failed",
          error: message,
          ...(job.cleanupRetry && /could not be removed/i.test(rawError) ? { cleanupError: rawError } : {}),
          pageStatus: Object.fromEntries(job.pages.map((page) => [page, { status: persistedPages.has(page) ? "ready" : "error", ...(persistedPages.has(page) ? { requested: true, processed: true } : {}) }])),
          failedPages: job.pages.filter((page) => !persistedPages.has(page)).map((page) => ({ page, error: message })),
        });
      } finally {
        if (job.dedupeKey && dedupeJobs.current.get(job.dedupeKey) === job.id) dedupeJobs.current.delete(job.dedupeKey);
      }
    };
    canvaQueue.current = canvaQueue.current.then(execute, execute);
    return job.id;
  }, [publishCanva, registerTransferAction, unregisterTransferActions]);

  const updateTransfer = useCallback((transfer: Transfer) => {
    setTransfers((current) => [transfer, ...current.filter((item) => item.id !== transfer.id)]);
  }, []);
  const removeTransfer = useCallback((id: string) => {
    unregisterTransferActions(id);
    setTransfers((current) => current.filter((item) => item.id !== id));
  }, [unregisterTransferActions]);

  const drainMediaDeletionQueue = useCallback(() => {
    const queue = mediaDeletionQueue.current;
    if (queue.active || queue.pending.length === 0) return;
    const entry = queue.pending.shift()!;
    queue.active = entry;
    entry.started = true;
    const control: MediaDeletionQueueControl = {
      isCancellationRequested: () => entry.cancellationRequested,
      isCancellationAvailable: () => entry.cancellationAvailable,
      setCancellationAvailable: (available) => {
        entry.cancellationAvailable = available;
      },
    };
    void Promise.resolve()
      .then(() => entry.run(control))
      .catch((error: unknown) => {
        const current =
          transfersRef.current.find((transfer) => transfer.id === entry.id) ??
          entry.transfer;
        const message =
          error instanceof Error ? error.message : "Media deletion failed.";
        updateTransfer({
          ...current,
          status: "failed",
          progress: null,
          phase: { key: "failed", label: "Media deletion failed" },
          error: { message },
          canCancel: false,
          blocksUnload: false,
          actions: [{ key: "dismiss", label: "Dismiss" }],
        });
      })
      .finally(() => {
        entry.cancellationAvailable = false;
        entry.unregisterCancel?.();
        if (queue.active === entry) queue.active = null;
        queue.entries.delete(getMediaDeletionQueueEntryKey(entry.scope, entry.id));
        drainMediaDeletionQueueRef.current();
      });
  }, [updateTransfer]);
  drainMediaDeletionQueueRef.current = drainMediaDeletionQueue;

  const enqueueMediaDeletion = useCallback<
    TransferContextValue["enqueueMediaDeletion"]
  >(
    (job) => {
      const queue = mediaDeletionQueue.current;
      const activeOrQueued = [queue.active, ...queue.pending].filter(
        (entry): entry is MediaDeletionQueueEntry => Boolean(entry),
      );
      const queueEntryKey = getMediaDeletionQueueEntryKey(job.scope, job.id);
      const overlaps = (left: MediaDeletionQueueTarget, right: MediaDeletionQueueTarget) => {
        if (left.kind === "folder" && right.kind === "folder") return left.folderId === right.folderId;
        if (left.kind === "items" && right.kind === "items") {
          const rightIds = new Set(right.mediaIds);
          return left.mediaIds.some((mediaId) => rightIds.has(mediaId));
        }
        return false;
      };
      const duplicateTarget = activeOrQueued.some(
        (entry) => entry.scope.churchId === job.scope.churchId &&
          entry.scope.databaseName === job.scope.databaseName &&
          overlaps(entry.target, job.target),
      );
      if (queue.entries.has(queueEntryKey) || duplicateTarget || (job.target.kind === "items" && job.target.mediaIds.length === 0)) return null;

      const entry: MediaDeletionQueueEntry = {
        ...job,
        started: false,
        cancellationAvailable: true,
        cancellationRequested: false,
      };
      queue.entries.set(queueEntryKey, entry);
      queue.pending.push(entry);
      updateTransfer({
        ...job.transfer,
        status: "queued",
        phase: { key: "queued", label: "Waiting in deletion queue" },
        canCancel: true,
        blocksUnload: true,
        actions: [{ key: "cancel", label: `Cancel ${job.transfer.name}` }],
      });

      entry.unregisterCancel = registerTransferAction(
        entry.id,
        "cancel",
        async () => {
          if (entry.cancellationRequested) return;
          if (!entry.started) {
            const index = queue.pending.indexOf(entry);
            if (index < 0) return;
            queue.pending.splice(index, 1);
            entry.cancellationRequested = true;
            entry.cancellationAvailable = false;
            entry.unregisterCancel?.();
            entry.unregisterCancel = undefined;
            queue.entries.delete(queueEntryKey);
            try {
              await entry.cancelQueued();
            } catch (error) {
              const current =
                transfersRef.current.find(
                  (transfer) => transfer.id === entry.id,
                ) ?? entry.transfer;
              updateTransfer({
                ...current,
                status: "failed",
                phase: {
                  key: "failed",
                  label: "Could not cancel queued deletion",
                },
                error: {
                  message:
                    error instanceof Error
                      ? error.message
                      : "The queued deletion could not be cancelled.",
                },
                canCancel: false,
                blocksUnload: false,
                actions: [{ key: "dismiss", label: "Dismiss" }],
              });
            } finally {
              drainMediaDeletionQueueRef.current();
            }
            return;
          }
          if (queue.active !== entry) return;
          if (!entry.cancellationAvailable) {
            entry.cancelUnavailable();
            return;
          }
          entry.cancellationRequested = true;
          entry.cancelRequested();
        },
      );

      drainMediaDeletionQueueRef.current();
      return {
        isCancellationRequested: () => entry.cancellationRequested,
        isCancellationAvailable: () => entry.cancellationAvailable,
        setCancellationAvailable: (available) => {
          if (queue.active === entry) entry.cancellationAvailable = available;
        },
      };
    },
    [registerTransferAction, updateTransfer],
  );

  const runTransferAction = useCallback<
    TransferContextValue["runTransferAction"]
  >(
    async (id, key) => {
      const handler = actionHandlers.current.get(id)?.get(key);
      if (handler) {
        await handler();
      } else if (key === "dismiss") {
        removeTransfer(id);
      }
    },
    [removeTransfer],
  );

  useEffect(() => () => actionHandlers.current.clear(), []);

  useEffect(() => {
    const active = transfers.some((item) => item.blocksUnload);
    if (!active) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [transfers]);
  const minimizeTransfers = useCallback(() => setIsMinimized(true), []);
  const restoreTransfers = useCallback(() => setIsMinimized(false), []);
  const registerActivityHost = useCallback(() => {
    const hostId = Symbol("activity-host");
    activityHosts.current.add(hostId);
    setActivityHostCount(activityHosts.current.size);
    return () => {
      if (activityHosts.current.delete(hostId)) setActivityHostCount(activityHosts.current.size);
    };
  }, []);
  const value = useMemo(() => ({ transfers, isMinimized, minimizeTransfers, restoreTransfers, registerActivityHost, startCanvaTransfer, startResourceUpload, registerResourceUploadListener, updateTransfer, removeTransfer, registerTransferAction, runTransferAction, enqueueMediaDeletion }), [transfers, isMinimized, minimizeTransfers, restoreTransfers, registerActivityHost, startCanvaTransfer, startResourceUpload, registerResourceUploadListener, updateTransfer, removeTransfer, registerTransferAction, runTransferAction, enqueueMediaDeletion]);
  const actionValue = useMemo(() => ({
    startCanvaTransfer,
    startResourceUpload,
    registerResourceUploadListener,
    updateTransfer,
    removeTransfer,
    registerTransferAction,
    runTransferAction,
    enqueueMediaDeletion,
    getTransfer: (id: string) => transfersRef.current.find((transfer) => transfer.id === id),
    getCurrentDeletionSessionIdentity,
    updateDeletionSessionIdentity,
  }), [startCanvaTransfer, startResourceUpload, registerResourceUploadListener, updateTransfer, removeTransfer, registerTransferAction, runTransferAction, enqueueMediaDeletion, getCurrentDeletionSessionIdentity, updateDeletionSessionIdentity]);
  return <TransferActionsContext.Provider value={actionValue}><TransferContext.Provider value={value}>{children}<TransferTaskbarProgress transfers={transfers} /><TransferPanel transfers={transfers} isMinimized={isMinimized} hasLocalActivityHost={activityHostCount > 0} onMinimize={minimizeTransfers} onRestore={restoreTransfers} runTransferAction={runTransferAction} /></TransferContext.Provider></TransferActionsContext.Provider>;
};

export { getTransferOverview };
