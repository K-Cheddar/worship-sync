import { setActiveContentDatabase } from "../../../store/deferredItemMutations";
import { renderHook } from "@testing-library/react";
import { useMediaLibraryController } from "../useMediaLibraryController";
import { itemSlice } from "../../../store/itemSlice";
import { itemListSlice } from "../../../store/itemListSlice";
import type { PresentationViewAction } from "../../../context/transferModel";
import { allDocsSlice } from "../../../store/allDocsSlice";
import React from "react";
import { getCanvaStatus } from "../../../api/canva";
import { fromLegacyPresentationShape } from "../../../store/presentationSlice";
import { addItemToItemList } from "../../../store/itemListSlice";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  act,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Media, { getMediaPanelClassName } from "../Media";
import * as localMediaImport from "../localMediaImport";
import { ControllerInfoContext, setGlobalContentDatabase } from "../../../context/controllerInfo";
import { GlobalInfoContext, globalFireDbInfo } from "../../../context/globalInfo";
import { createNewFreeForm } from "../../../utils/itemUtil";
import { claimMediaUpload } from "../../../utils/mediaOperationClaims";
import * as localImageAssets from "../../../utils/localImageAssets";
import { MEDIA_LIBRARY_ROOT_VIEW } from "../../../utils/mediaFolderMutations";
import { VideoInputMediaWriteOutcomeUnknownError } from "../../../hooks/useLocalVideoInputThumbnailPersistence";

const mockDispatch = jest.fn();
const mockPersistVideoInputMediaPatch = jest.fn();
const mockSaveVideoInputThumbnail = jest.fn();
const mockRemoveOptimisticVideoInputMediaRow = jest.fn();
const mockRemoveVideoInputThumbnail = jest.fn();
const mockDeleteMediaItemsFromPouch = jest.fn();
const mockDeleteMediaItemAtRevisionFromPouch = jest.fn();
const mockReadMediaItemForDeletion = jest.fn();
const mockLoadMediaLibrary = jest.fn();
let mockActivityAvailable = true;
const mockSweepMediaReferencesBeforeDelete = jest.fn();
const mockHasMediaReferencesToDeletedRows = jest.fn();
const mockDeleteCloudinaryMediaAsset = jest.fn();
const mockDeleteMuxAsset = jest.fn();
const mockCreateNewFreeForm = jest.fn();
const mockUseLocation = jest.fn();
const mockOpenModal = jest.fn();
const mockSelectionHandleClick = jest.fn();
const mockClearSelection = jest.fn();
const mockUseGlobalBroadcast = jest.fn();
const mockSetSelectedQuickLinkImage = jest.fn((payload: any) => ({
  type: "preferences/setSelectedQuickLinkImage",
  payload,
}));
const mockSetDefaultPreferences = jest.fn((payload: any) => ({
  type: "preferences/setDefaultPreferences",
  payload,
}));
const mockUpdateOverlay = jest.fn((payload: any) => ({
  type: "overlay/updateOverlay",
  payload,
}));
const mockUpdateOverlayInList = jest.fn((payload: any) => ({
  type: "overlays/updateOverlayInList",
  payload,
}));
const mockTransfers = new Map<string, any>();
const mockUpdateTransfer = jest.fn((transfer: { id: string }) => mockTransfers.set(transfer.id, transfer));
const mockGetTransfer = jest.fn((id: string) => mockTransfers.get(id));
const mockTransferActionHandlers = new Map<string, () => void | Promise<void>>();
const mockRegisterTransferAction = jest.fn((
  transferId: string,
  key: string,
  handler: () => void | Promise<void>,
) => {
  const actionKey = `${transferId}:${key}`;
  mockTransferActionHandlers.set(actionKey, handler);
  return () => mockTransferActionHandlers.delete(actionKey);
});
let mockMediaDeletionQueue: Array<{ id: string; target: { kind: "folder"; folderId: string } | { kind: "items"; mediaIds: string[] }; scope: { churchId: string; databaseName: string | null }; run: (control: any) => Promise<void>; cancelQueued: () => void | Promise<void>; cancelRequested: () => void; cancelUnavailable: () => void; transfer: any; started: boolean; cancellationAvailable: boolean; cancellationRequested: boolean; unregisterCancel?: () => void }> = [];
let mockActiveMediaDeletion: (typeof mockMediaDeletionQueue)[number] | null = null;
const drainMockFolderDeletionQueue = () => {
  if (mockActiveMediaDeletion || mockMediaDeletionQueue.length === 0) return;
  const entry = mockMediaDeletionQueue.shift()!;
  entry.started = true;
  mockActiveMediaDeletion = entry;
  const control = {
    isCancellationRequested: () => entry.cancellationRequested,
    isCancellationAvailable: () => entry.cancellationAvailable,
    setCancellationAvailable: (available: boolean) => { entry.cancellationAvailable = available; },
  };
  void Promise.resolve().then(() => entry.run(control)).catch(() => undefined).finally(() => {
    entry.unregisterCancel?.();
    if (mockActiveMediaDeletion === entry) mockActiveMediaDeletion = null;
    drainMockFolderDeletionQueue();
  });
};
const mockEnqueueMediaDeletion = jest.fn((job: any) => {
  const existing = [mockActiveMediaDeletion, ...mockMediaDeletionQueue].filter(Boolean) as typeof mockMediaDeletionQueue;
  const overlaps = (left: typeof job.target, right: typeof job.target) => {
    if (left.kind === "folder" && right.kind === "folder") return left.folderId === right.folderId;
    if (left.kind === "items" && right.kind === "items") return left.mediaIds.some((id: string) => right.mediaIds.includes(id));
    return false;
  };
  if (existing.some((entry) => entry.scope.churchId === job.scope.churchId && entry.scope.databaseName === job.scope.databaseName && overlaps(entry.target, job.target))) return null;
  const entry = { ...job, started: false, cancellationAvailable: true, cancellationRequested: false };
  mockMediaDeletionQueue.push(entry);
  mockUpdateTransfer({ ...job.transfer, status: "queued", phase: { key: "queued", label: "Waiting in deletion queue" }, canCancel: true, blocksUnload: true, actions: [{ key: "cancel", label: `Cancel ${job.transfer.name}` }] });
  entry.unregisterCancel = mockRegisterTransferAction(job.id, "cancel", async () => {
    if (entry.cancellationRequested) return;
    if (!entry.started) {
      const index = mockMediaDeletionQueue.indexOf(entry);
      if (index < 0) return;
      mockMediaDeletionQueue.splice(index, 1);
      entry.cancellationRequested = true;
      entry.cancellationAvailable = false;
      entry.unregisterCancel?.();
      await entry.cancelQueued();
      drainMockFolderDeletionQueue();
      return;
    }
    if (!entry.cancellationAvailable) {
      entry.cancelUnavailable();
      return;
    }
    entry.cancellationRequested = true;
    entry.cancelRequested();
  });
  drainMockFolderDeletionQueue();
  return {
    isCancellationRequested: () => entry.cancellationRequested,
    isCancellationAvailable: () => entry.cancellationAvailable,
    setCancellationAvailable: (available: boolean) => { entry.cancellationAvailable = available; },
  };
});
const mockRemoveTransfer = jest.fn((id: string) => {
  mockTransfers.delete(id);
  for (const key of mockTransferActionHandlers.keys()) {
    if (key.startsWith(`${id}:`)) mockTransferActionHandlers.delete(key);
  }
});
const mockUpdateSlideBackground = jest.fn((payload: any) => ({
  type: "item/updateSlideBackground",
  payload,
}));
const mockRepairPersistedMediaRouteFolders = jest.fn();
const mockBroadcastRouteFolderDocs = jest.fn();
let mockBroadcastTarget: { postMessage: jest.Mock } = { postMessage: jest.fn() };

let mockState: any;

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

const mockInitiateMediaList = jest.fn((payload: any) => ({
  type: "media/initiateMediaList",
  payload,
}));
const mockSetMediaItems = jest.fn((payload: number) => ({
  type: "preferences/setMediaItems",
  payload,
}));

const emptySelectedMedia = {
  id: "",
  background: "",
  type: "image" as const,
  path: "",
  createdAt: "",
  updatedAt: "",
  format: "",
  height: 0,
  width: 0,
  publicId: "",
  name: "",
  thumbnail: "",
  placeholderImage: "",
  source: "cloudinary" as const,
};

let mockSelectedMedia: typeof emptySelectedMedia = emptySelectedMedia;
let mockSelectedMediaIds = new Set<string>();

jest.mock("../../../context/transferContext", () => ({
  useTransferActions: () => ({ startCanvaTransfer: jest.fn() }),
  useTransfers: () => ({
    transfers: [],
    startCanvaTransfer: jest.fn(),
    updateTransfer: jest.fn(),
    removeTransfer: jest.fn(),
    runTransferAction: jest.fn(),
  }),
  useOptionalTransfers: () => null,
  useOptionalTransferActions: () => mockActivityAvailable ? ({
    updateTransfer: mockUpdateTransfer,
    getTransfer: mockGetTransfer,
    registerTransferAction: mockRegisterTransferAction,
    removeTransfer: mockRemoveTransfer,
    enqueueMediaDeletion: mockEnqueueMediaDeletion,
  }) : null,
  getTransferOverview: () => ({
    progress: null,
    activeCount: 0,
    transfers: [],
  }),
}));

jest.mock("react-redux", () => ({
  ...jest.requireActual("react-redux"),
  useStore: () => ({
    getState: () => mockState,
    dispatch: mockDispatch,
    subscribe: () => () => undefined,
  }),
}));

jest.mock("../../../hooks", () => ({
  useDispatch: () => mockDispatch,
  useSelector: (selector: (state: unknown) => unknown) => selector(mockState),
  useMediaSelection: () => ({
    selectedMedia: mockSelectedMedia,
    selectedMediaIds: mockSelectedMediaIds,
    previewMedia: null,
    mediaMultiSelectMode: false,
    setPreviewMedia: jest.fn(),
    setSelectedMediaIds: jest.fn(),
    handleMediaClick: mockSelectionHandleClick,
    enterMediaMultiSelectMode: jest.fn(),
    clearSelection: mockClearSelection,
    reconcileSelectionWithMediaList: jest.fn(),
  }),
}));

jest.mock("../../../hooks/useGlobalBroadcast", () => ({
  useGlobalBroadcast: (cb: (...args: unknown[]) => unknown) =>
    mockUseGlobalBroadcast(cb),
}));

const mockNavigate = jest.fn();
const mockShowToast = jest.fn();
const mockUpdateToast = jest.fn();
var mockFlushMediaLibraryDocToPouch = jest.fn();

jest.mock("../../../context/toastContext", () => ({
  useToast: () => ({
    showToast: mockShowToast,
    updateToast: mockUpdateToast,
    removeToast: jest.fn(),
  }),
}));

jest.mock("react-router-dom", () => ({
  ...jest.requireActual("react-router-dom"),
  useLocation: () => mockUseLocation(),
  useNavigate: () => mockNavigate,
}));

jest.mock("../../../store/mediaSlice", () => ({
  initiateMediaList: (payload: any) => mockInitiateMediaList(payload),
  syncMediaFromRemote: jest.fn((payload: any) => ({
    type: "media/syncMediaFromRemote",
    payload,
  })),
  setMediaListAndFolders: jest.fn((payload: any) => ({
    type: "media/setMediaListAndFolders",
    payload,
  })),
  removeMediaItemFromRemote: jest.fn((payload: string) => ({
    type: "media/removeMediaItemFromRemote",
    payload,
  })),
  removeItemFromMediaList: jest.fn((payload: string) => ({
    type: "media/removeItemFromMediaList",
    payload,
  })),
  updateMediaList: jest.fn((payload: any) => ({
    type: "media/updateMediaList",
    payload,
  })),
  updateMediaListFromRemote: jest.fn((payload: any) => ({
    type: "media/updateMediaListFromRemote",
    payload,
  })),
  addItemToMediaList: jest.fn((payload: any) => ({
    type: "media/addItemToMediaList",
    payload,
  })),
  updateMediaItemFields: jest.fn((payload: any) => ({
    type: "media/updateMediaItemFields",
    payload,
  })),
}));

jest.mock("../../../hooks/useLocalVideoInputThumbnailPersistence", () => {
  const actual = jest.requireActual(
    "../../../hooks/useLocalVideoInputThumbnailPersistence",
  ) as Record<string, unknown>;
  return {
    ...actual,
    useLocalVideoInputThumbnailPersistence: () => ({
      persistVideoInputMediaPatch: (...args: unknown[]) =>
        mockPersistVideoInputMediaPatch(...args),
      removeOptimisticVideoInputMediaRow: (...args: unknown[]) =>
        mockRemoveOptimisticVideoInputMediaRow(...args),
      saveVideoInputThumbnail: (...args: unknown[]) =>
        mockSaveVideoInputThumbnail(...args),
      removeVideoInputThumbnail: (...args: unknown[]) =>
        mockRemoveVideoInputThumbnail(...args),
    }),
  };
});

jest.mock("../../../components/LocalVideoInputPicker/LocalVideoInputPicker", () => ({
  __esModule: true,
  default: (props: Record<string, any>) =>
    props.open ? (
      <button
        type="button"
        onClick={() =>
          void props.onLinked(
            {
              kind: "local-video-input",
              sourceId: "initial-camera",
              deviceId: "camera-device",
              label: "Initial camera",
            },
            {
              blob: new Blob(["frame"], { type: "image/webp" }),
              width: 640,
              height: 360,
            },
          ).catch(() => undefined)
        }
      >
        Link mock video input
      </button>
    ) : null,
}));

jest.mock("../../../store/preferencesSlice", () => ({
  setDefaultPreferences: (payload: any) => mockSetDefaultPreferences(payload),
  setIsMediaExpanded: jest.fn((payload: boolean) => ({
    type: "preferences/setIsMediaExpanded",
    payload,
  })),
  setMediaItems: (payload: number) => mockSetMediaItems(payload),
  setSelectedQuickLinkImage: (payload: any) =>
    mockSetSelectedQuickLinkImage(payload),
  setMediaRouteFolder: jest.fn((payload: any) => ({
    type: "preferences/setMediaRouteFolder",
    payload,
  })),
  repairActiveMediaRouteFolders: jest.fn((payload: any) => ({
    type: "preferences/repairActiveMediaRouteFolders",
    payload,
  })),
}));

jest.mock("../../../store/itemSlice", () => ({
  ...jest.requireActual("../../../store/itemSlice"),
  updateAllSlideBackgrounds: jest.fn((payload: any) => ({
    type: "item/updateAllSlideBackgrounds",
    payload,
  })),
  updateSlideBackground: (payload: any) => mockUpdateSlideBackground(payload),
  setActiveItem: jest.fn((payload: any) => ({
    type: "item/setActiveItem",
    payload,
  })),
}));

jest.mock("../../../store/overlaysSlice", () => ({
  updateOverlayInList: (payload: any) => mockUpdateOverlayInList(payload),
}));

jest.mock("../../../store/overlaySlice", () => ({
  updateOverlay: (payload: any) => mockUpdateOverlay(payload),
}));

jest.mock("../../../utils/cloudinaryUtils", () => ({
  deleteFromCloudinary: jest.fn().mockResolvedValue(true),
  extractPublicId: jest.fn(() => "mock-public-id"),
}));

jest.mock("../../../components/ErrorBoundary/ErrorBoundary", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

jest.mock("../MediaTypeBadge", () => ({
  __esModule: true,
  default: () => <span data-testid="media-type-badge" />,
}));

jest.mock("../../../components/Modal/DeleteModal", () => ({
  __esModule: true,
  default: ({
    isOpen,
    onClose,
    onConfirm,
  }: {
    isOpen: boolean;
    onClose: () => void;
    onConfirm: () => void;
  }) =>
    isOpen ? (
      <div role="dialog" aria-label="Delete Media">
        <button type="button" onClick={onClose}>Cancel</button>
        <button type="button" onClick={onConfirm}>confirm-delete</button>
      </div>
    ) : null,
}));

jest.mock("../MediaModal", () => ({
  __esModule: true,
  default: ({ selectedMedia, onRelinkLocalVideoFile }: any) =>
    selectedMedia?.localVideoFile?.storageMode === "linked" && onRelinkLocalVideoFile
      ? (
          <button
            type="button"
            onClick={() => onRelinkLocalVideoFile(selectedMedia)}
          >
            test-relink-file
          </button>
        )
      : null,
}));

jest.mock("../../../utils/mediaReferenceSweep", () => ({
  sweepMediaReferencesBeforeDelete: (...args: unknown[]) =>
    mockSweepMediaReferencesBeforeDelete(...args),
  hasMediaReferencesToDeletedRows: (...args: unknown[]) =>
    mockHasMediaReferencesToDeletedRows(...args),
  hasSupersededMediaReferences: jest.fn().mockResolvedValue(false),
  replaceMediaReferencesForReplacement: jest.fn().mockResolvedValue({
    ok: true,
    failedDocIds: [],
    rollback: jest.fn().mockResolvedValue("complete"),
  }),
}));

jest.mock("../../../utils/controllerMediaRouteFolders", () => ({
  repairPersistedMediaRouteFolders: (...args: unknown[]) =>
    mockRepairPersistedMediaRouteFolders(...args),
  broadcastControllerMediaRouteFoldersUpdate: (
    docs: unknown[],
    publishIfCurrent: () => boolean = () => true,
  ) => {
    mockBroadcastRouteFolderDocs(docs, publishIfCurrent);
    if (publishIfCurrent()) {
      mockBroadcastTarget.postMessage({ type: "update", data: { docs } });
    }
  },
}));

jest.mock("../../../utils/flushMediaLibraryDoc", () => ({
  deleteMediaItemAtRevisionFromPouch: (...args: unknown[]) =>
    mockDeleteMediaItemAtRevisionFromPouch(...args),
  deleteMediaItemsFromPouch: (...args: unknown[]) =>
    mockDeleteMediaItemsFromPouch(...args),
  flushMediaLibraryDocToPouch: (...args: unknown[]) =>
    mockFlushMediaLibraryDocToPouch(...args),
}));

jest.mock("../../../utils/mediaDocUtils", () => ({
  ...jest.requireActual("../../../utils/mediaDocUtils"),
  loadMediaLibrary: (...args: unknown[]) => mockLoadMediaLibrary(...args),
  readMediaItemForDeletion: (...args: unknown[]) =>
    mockReadMediaItemForDeletion(...args),
}));

jest.mock("../../../api/providerStorage", () => ({
  deleteCloudinaryMediaAsset: (...args: unknown[]) =>
    mockDeleteCloudinaryMediaAsset(...args),
  deleteChurchMuxAsset: (...args: unknown[]) => mockDeleteMuxAsset(...args),
}));

jest.mock("../../../utils/itemUtil", () => ({
  ...jest.requireActual("../../../utils/itemUtil"),
  createNewFreeForm: (...args: unknown[]) => mockCreateNewFreeForm(...args),
}));

jest.mock("../../../api/canva", () => ({
  getCanvaStatus: jest.fn(),
}));

jest.mock("../../../context/globalInfo", () => {
  const ReactLib = require("react") as typeof React;
  return {
    GlobalInfoContext: ReactLib.createContext({
      churchId: "church-1",
    }),
    globalFireDbInfo: {
      db: undefined,
      database: "church-1",
      churchId: "church-1",
    },
  };
});

const mockGetCanvaStatus = getCanvaStatus as jest.MockedFunction<
  typeof getCanvaStatus
>;

jest.mock("../MediaUploadInput", () => {
  const ReactLib = require("react") as typeof React;
  return {
    __esModule: true,
    default: ReactLib.forwardRef(
      (
        props: Record<string, any>,
        ref: React.Ref<{ openModal: () => void; openModalWithFiles: (files: File[]) => void }>,
      ) => {
        ReactLib.useImperativeHandle(ref, () => ({
          openModal: mockOpenModal,
          openModalWithFiles: mockOpenModal,
        }));
        return props.onLinkVideo ? (
          <button
            type="button"
            onClick={() => void props.onLinkVideo(new File(["video"], "sermon.mp4", { type: "video/mp4" }), "sermon.mp4")}
          >
            test-link-selected-video
          </button>
        ) : null;
      },
    ),
  };
});

const makeBaseState = (overrides: Partial<any> = {}) => {
  const base = {
    presentation: fromLegacyPresentationShape({
      isProjectorTransmitting: false,
    }),
    allDocs: allDocsSlice.getInitialState(),

    media: {
      list: [
        {
          id: "media-1",
          name: "Sunrise Image",
          type: "image",
          thumbnail: "https://example.com/thumb.jpg",
          background: "https://example.com/bg.jpg",
          source: "cloudinary",
          format: "",
          path: "",
          createdAt: "",
          updatedAt: "",
          height: 0,
          width: 0,
          publicId: "",
        },
      ],
      folders: [],
      isInitialized: true,
      loadStatus: "ready",
    },
    undoable: {
      present: {
        item: {
          isLoading: false,
          type: "song",
          selectedArrangement: 0,
          selectedSlide: 0,
          arrangements: [],
          slides: [
            {
              id: "slide-1",
              type: "Verse",
              name: "V1",
              boxes: [],
            },
          ],
          backgroundTargetSlideIds: [],
          backgroundTargetRangeAnchorId: null,
          mobileBackgroundTargetSelectMode: false,
        },
        overlay: {
          selectedOverlay: null,
        },
        preferences: {
          isMediaExpanded: true,
          mediaItemsPerRow: 4,
          selectedPreference: null,
          selectedQuickLink: null,
          mediaRouteFolders: {},
          preferences: {
            defaultFreeFormBackgroundBrightness: 100,
            defaultFreeFormFontMode: "separate",
          },
        },
      },
    },
  };

  return {
    ...base,
    ...overrides,
    presentation: {
      ...base.presentation,
      ...((overrides as any).presentation || {}),
    },

    media: {
      ...base.media,
      ...(overrides as any).media,
    },
    undoable: {
      ...base.undoable,
      ...(overrides as any).undoable,
      present: {
        ...base.undoable.present,
        ...((overrides as any).undoable?.present || {}),
        item: {
          ...base.undoable.present.item,
          ...((overrides as any).undoable?.present?.item || {}),
        },
        overlay: {
          ...base.undoable.present.overlay,
          ...((overrides as any).undoable?.present?.overlay || {}),
        },
        preferences: {
          ...base.undoable.present.preferences,
          ...((overrides as any).undoable?.present?.preferences || {}),
        },
      },
    },
  };
};

/** In jsdom the action row is often too narrow, so route actions sit in the overflow menu. */
async function clickMediaLibraryRouteAction(name: RegExp) {
  const user = userEvent.setup();
  const more = screen.queryByRole("button", { name: /More actions/i });
  if (more) {
    await user.click(more);
    const item = await screen.findByRole("menuitem", { name });
    await user.click(item);
    return;
  }
  await user.click(screen.getByRole("button", { name }));
}

const renderMedia = async ({
  isMobile = false,
  isGuestSession = false,
  churchId = "church-1",
  dbOverride,
}: {
  isMobile?: boolean;
  isGuestSession?: boolean;
  churchId?: string;
  dbOverride?: Record<string, unknown>;
} = {}) => {
  const db = dbOverride ?? {
    get: jest.fn().mockResolvedValue({ list: [], folders: [] }),
    allDocs: jest.fn().mockResolvedValue({ rows: [] }),
  };
  const cloud = { image: jest.fn(), video: jest.fn() };
  const updater = new EventTarget();

  const renderAtScope = (scopeDb: Record<string, unknown>, scopeChurchId: string) => (
    <ControllerInfoContext.Provider
      value={
        {
          db: scopeDb,
          cloud,
          updater,
          isMobile,
          isGuestSession,
        } as any
      }
    >
      <GlobalInfoContext.Provider value={{ churchId: scopeChurchId } as any}>
        <Media />
      </GlobalInfoContext.Provider>
    </ControllerInfoContext.Provider>
  );
  const view = render(renderAtScope(db, churchId));

  await waitFor(() => {
    expect(mockGetCanvaStatus).toHaveBeenCalled();
  });
  const statusResult = mockGetCanvaStatus.mock.results.at(-1)?.value;
  if (statusResult) {
    await act(async () => {
      await statusResult.catch(() => undefined);
    });
  }

  return {
    db,
    view,
    rerenderScope: (scopeDb: Record<string, unknown>, scopeChurchId: string) =>
      view.rerender(renderAtScope(scopeDb, scopeChurchId)),
  };
};

describe("Media", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPersistVideoInputMediaPatch.mockResolvedValue(undefined);
    mockSaveVideoInputThumbnail.mockResolvedValue("Thumbnail saved.");
    mockRemoveOptimisticVideoInputMediaRow.mockReset();
    mockRemoveVideoInputThumbnail.mockResolvedValue(undefined);
    setActiveContentDatabase(null);
    mockUpdateTransfer.mockClear();
    mockTransfers.clear();
    mockTransferActionHandlers.clear();
    mockMediaDeletionQueue = [];
    mockActivityAvailable = true;
    mockLoadMediaLibrary.mockReset();
    mockLoadMediaLibrary.mockImplementation(async () => ({ list: mockState.media.list, folders: mockState.media.folders }));
    mockActiveMediaDeletion = null;
    mockEnqueueMediaDeletion.mockClear();
    mockFlushMediaLibraryDocToPouch.mockResolvedValue({ ok: true });
    mockRepairPersistedMediaRouteFolders.mockResolvedValue([]);
    mockBroadcastRouteFolderDocs.mockClear();
    mockBroadcastTarget = { postMessage: jest.fn() };
    mockDeleteMediaItemsFromPouch.mockImplementation(async (_db, ids: string[]) => ({
      deletedIds: ids,
      failed: [],
    }));
    mockDeleteMediaItemAtRevisionFromPouch.mockResolvedValue("deleted");
    mockSweepMediaReferencesBeforeDelete.mockResolvedValue({
      ok: true,
      failedDocIds: [],
      rollback: jest.fn().mockResolvedValue("complete"),
    });
    mockHasMediaReferencesToDeletedRows.mockResolvedValue(false);
    mockReadMediaItemForDeletion.mockImplementation(async (_db, id: string) => {
      const item = mockState.media.list.find((row: { id: string }) => row.id === id);
      return item ? {
        item,
        doc: { ...item, _id: `media-item:${id}`, _rev: "1-current", docType: "mediaItem" },
      } : null;
    });
    mockDeleteCloudinaryMediaAsset.mockResolvedValue(undefined);
    mockDeleteMuxAsset.mockResolvedValue(undefined);
    mockShowToast.mockReturnValue("delete-toast");
    mockSelectedMediaIds = new Set();
    mockNavigate.mockClear();
    mockShowToast.mockClear();
    mockUseLocation.mockReturnValue({ pathname: "/controller" });
    mockState = makeBaseState();
    mockSelectedMedia = { ...emptySelectedMedia };
    mockSelectedMediaIds = new Set();
    mockGetCanvaStatus.mockResolvedValue({
      oauthConfigured: true,
      connected: true,
      accountLabel: "Church Canva",
    });
  });

  it("keeps panel sizing tied to the expanded state", () => {
    const collapsedClassName = getMediaPanelClassName({
      isPanelVariant: true,
      isMediaExpanded: false,
    });
    const expandedClassName = getMediaPanelClassName({
      isPanelVariant: true,
      isMediaExpanded: true,
    });

    expect(collapsedClassName).toContain("shrink-0");
    expect(collapsedClassName).toContain("mt-auto");
    expect(collapsedClassName).not.toContain("h-full");
    expect(expandedClassName).toContain("flex-1");
    expect(expandedClassName).not.toContain("h-full");
    expect(
      getMediaPanelClassName({
        isPanelVariant: false,
        isMediaExpanded: false,
      }),
    ).toBe("contents");
  });

  it("renders media from store and sets media items per row", async () => {
    await renderMedia({ isMobile: false });

    expect(
      screen.getByRole("heading", { name: "Sources" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Collapse Sources" }),
    ).toHaveAttribute("title", "Collapse Sources");
    await waitFor(() => {
      expect(mockSetMediaItems).toHaveBeenCalledWith(4);
    });
    expect(mockDispatch).toHaveBeenCalledWith({
      type: "preferences/setMediaItems",
      payload: 4,
    });
    expect(screen.getByText("All media")).toBeInTheDocument();
  });

  it("uses mobile media grid defaults when running on mobile", async () => {
    await renderMedia({ isMobile: true });

    expect(mockSetMediaItems).toHaveBeenCalledWith(3);
    expect(mockDispatch).toHaveBeenCalledWith({
      type: "preferences/setMediaItems",
      payload: 3,
    });
  });

  it("offers a source filter for every supported origin", async () => {
    const user = userEvent.setup();
    await renderMedia();

    const sourceFilter = screen.getByRole("combobox", { name: /source/i });
    expect(sourceFilter).toHaveTextContent("All sources");

    await user.click(sourceFilter);
    expect(
      await screen.findByRole("option", { name: "Local" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Video inputs" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Canva" })).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Uploaded" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("switch", { name: /Other devices/i }),
    ).not.toBeInTheDocument();
  });

  it("registers a media-created presentation in the Custom library", async () => {
    const mediaItem = makeBaseState().media.list[0];
    mockSelectedMediaIds = new Set([mediaItem.id]);
    mockSelectedMedia = { ...mediaItem, source: "cloudinary" as const };
    mockCreateNewFreeForm.mockResolvedValue({
      _id: "media-presentation",
      name: "Sunrise Image",
      type: "free",
      background: "https://example.com/bg.jpg",
      slides: [],
      arrangements: [],
      selectedArrangement: 0,
      selectedSlide: 0,
      selectedBox: 1,
      shouldSendTo: { projector: true, monitor: true, stream: true },
    } as Awaited<ReturnType<typeof createNewFreeForm>>);
    await renderMedia();

    await clickMediaLibraryRouteAction(/Create custom item/i);

    await waitFor(() => {
      expect(mockDispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: addItemToItemList.type, payload: expect.objectContaining({
          _id: "media-presentation",
          name: "Sunrise Image",
          type: "free",
          background: "https://example.com/bg.jpg",
          listId: expect.any(String),
        }) }),
      );
    });
  });

  it("retains Canva View selection after Media unmounts and after destination teardown, but rejects a retired church session", async () => {
    const db = { get: jest.fn(), allDocs: jest.fn() };
    const created = { ...itemSlice.getInitialState(), _id: "canva-deck", name: "Deck", type: "free" as const };
    mockCreateNewFreeForm.mockResolvedValue(created);
    mockState.undoable.present.itemList = { ...itemListSlice.getInitialState(), list: [{ _id: created._id, name: created.name, type: "free", listId: "deck-occurrence" }] };
    const { result: controller, unmount } = renderHook(() => useMediaLibraryController(), { wrapper: ({ children }) => <ControllerInfoContext.Provider value={{ db } as never}><GlobalInfoContext.Provider value={{ churchId: "church-1" } as never}>{children}</GlobalInfoContext.Provider></ControllerInfoContext.Provider> });
    let view!: PresentationViewAction;
    await act(async () => { view = await controller.current.createCanvaDeckItemFromMedia(mockState.media.list, "Deck", { navigateToItem: false }); });
    unmount();
    mockState = { ...mockState, allDocs: { ...mockState.allDocs, allFreeFormDocs: [{ ...created, name: "Newest cached deck" }] } };
    mockDispatch.mockImplementation((action) => {
      if (typeof action === "function") return action(mockDispatch, () => mockState);
      mockState.undoable.present.item = itemSlice.reducer(mockState.undoable.present.item, action);
      mockState.undoable.present.itemList = itemListSlice.reducer(mockState.undoable.present.itemList, action);
      return action;
    });
    mockNavigate.mockImplementation(() => { mockState.undoable.present.item = itemSlice.getInitialState(); });
    const event = { preventDefault: jest.fn() } as unknown as React.MouseEvent;
    act(() => view.onClick(event));
    expect(mockState.undoable.present.item).toMatchObject({ _id: "canva-deck", listId: "deck-occurrence", name: "Newest cached deck" });
    expect(mockNavigate).toHaveBeenCalledWith("/controller");
    mockNavigate.mockClear();
    mockDispatch.mockClear();
    setActiveContentDatabase({ scopeId: "another-db", databaseKey: "another", churchId: "another-church" });
    act(() => view.onClick(event));
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(mockDispatch).not.toHaveBeenCalled();
    setActiveContentDatabase(null);
    mockState.allDocs.session += 1;
    mockNavigate.mockClear();
    mockDispatch.mockClear();
    act(() => view.onClick(event));
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(mockDispatch).not.toHaveBeenCalled();
    mockDispatch.mockReset();
    mockNavigate.mockReset();
  });

  it("hides other-device local files until Other devices is turned on", async () => {
    mockState = makeBaseState({
      media: {
        list: [
          {
            id: "media-1",
            name: "Sunrise Image",
            type: "image",
            thumbnail: "https://example.com/thumb.jpg",
            background: "https://example.com/bg.jpg",
            source: "cloudinary",
            format: "",
            path: "",
            createdAt: "",
            updatedAt: "",
            height: 0,
            width: 0,
            publicId: "",
          },
          {
            id: "remote-local",
            name: "Booth slide",
            type: "image",
            thumbnail: "",
            background: "local-image://remote-local",
            source: "local",
            format: "png",
            path: "",
            createdAt: "",
            updatedAt: "",
            height: 1080,
            width: 1920,
            publicId: "remote-local",
            localImage: {
              id: "remote-local",
              ownerDeviceId: "other-device",
              ownerLabel: "Booth PC",
              fileName: "Booth slide.png",
              contentType: "image/png",
              storagePolicy: "local-only",
            },
          },
        ],
        folders: [],
        isInitialized: true,
        loadStatus: "ready",
      },
    });
    const user = userEvent.setup();
    await renderMedia();

    const toggle = screen.getByRole("switch", { name: /Other devices/i });
    expect(toggle).not.toBeChecked();

    await user.click(toggle);
    expect(toggle).toBeChecked();
  });

  it("opens the add-media menu and adds files from this device", async () => {
    const user = userEvent.setup();
    await renderMedia();

    await user.click(screen.getByTitle("Add Media"));
    await waitFor(() => {
      expect(
        screen.getByRole("menuitem", { name: /import from canva/i }),
      ).toBeInTheDocument();
    });
    expect(
      screen.getByRole("menuitem", { name: /Add files/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: /add video input/i }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: /Add files/i }));
    expect(mockOpenModal).toHaveBeenCalledTimes(1);
  });

  it("keeps an uncertain initial video add in Media so the thumbnail save can be retried", async () => {
    mockState = makeBaseState({ media: { list: [], folders: [] } });
    mockSaveVideoInputThumbnail.mockRejectedValueOnce(
      new VideoInputMediaWriteOutcomeUnknownError(
        "The thumbnail could not be saved to Media. Try again.",
      ),
    );
    const user = userEvent.setup();
    await renderMedia();

    await user.click(screen.getByTitle("Add Media"));
    await user.click(screen.getByRole("menuitem", { name: /add video input/i }));
    const linkButton = await screen.findByRole("button", {
      name: "Link mock video input",
    });
    await user.click(linkButton);
    await waitFor(() =>
      expect(mockSaveVideoInputThumbnail).toHaveBeenCalledTimes(1),
    );

    expect(mockRemoveOptimisticVideoInputMediaRow).not.toHaveBeenCalled();
    const mediaId = "local_input_initial-camera";
    mockState.media.list.push({
      id: mediaId,
      name: "Initial camera",
      localVideoInput: { sourceId: "initial-camera" },
    });

    await user.click(linkButton);
    await waitFor(() =>
      expect(mockSaveVideoInputThumbnail).toHaveBeenCalledTimes(2),
    );
    expect(mockSaveVideoInputThumbnail.mock.calls[1][0]).toBe(mediaId);
    expect(mockSaveVideoInputThumbnail.mock.calls[1][2]).toEqual(
      expect.objectContaining({ allowCreate: true }),
    );
    expect(mockRemoveOptimisticVideoInputMediaRow).not.toHaveBeenCalled();
  });

  it("hides Canva import when Canva OAuth is not configured", async () => {
    mockGetCanvaStatus.mockResolvedValue({
      oauthConfigured: false,
      connected: false,
      accountLabel: "",
    });
    const user = userEvent.setup();
    await renderMedia();

    await user.click(screen.getByTitle("Add Media"));
    expect(
      screen.getByRole("menuitem", { name: /Add files/i }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(mockGetCanvaStatus).toHaveBeenCalled();
    });
    expect(
      screen.queryByRole("menuitem", { name: /import from canva/i }),
    ).not.toBeInTheDocument();
  });

  it("logs a failed Canva status request while keeping import hidden", async () => {
    const error = new Error("Request failed");
    const warn = jest
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    mockGetCanvaStatus.mockRejectedValue(error);

    await renderMedia();

    expect(warn).toHaveBeenCalledWith("Could not load Canva status.", error);
    expect(
      screen.queryByRole("menuitem", { name: /import from canva/i }),
    ).not.toBeInTheDocument();
    warn.mockRestore();
  });

  it("does not allow guests to open Canva import from the panel menu", async () => {
    const user = userEvent.setup();
    await renderMedia({ isGuestSession: true });

    await user.click(screen.getByTitle("Add Media"));
    const importItem = await screen.findByRole("menuitem", {
      name: /import from canva/i,
    });
    expect(importItem).toHaveAttribute("data-disabled");
    await user.click(importItem);
    expect(
      screen.queryByRole("heading", { name: /import from canva/i }),
    ).not.toBeInTheDocument();
  });

  it.each(["loading", "waiting"] as const)(
    "disables media entry points until the library is initialized (%s)",
    async (loadStatus) => {
      mockState = makeBaseState({
        media: {
          list: [],
          folders: [],
          isInitialized: false,
          loadStatus,
        },
      });
      await renderMedia();

      expect(screen.getByTitle("Add Media")).toBeDisabled();
      expect(screen.getByTitle("Fullscreen")).toBeDisabled();
      expect(
        screen.getByText(
          loadStatus === "waiting" ? "Preparing media library..." : "Loading media...",
        ),
      ).toBeInTheDocument();
      fireEvent.click(screen.getByTitle("Add Media"));
      expect(mockOpenModal).not.toHaveBeenCalled();
    },
  );

  it("keeps media read-only and shows recovery guidance after a load error", async () => {
    mockState = makeBaseState({
      media: {
        list: [],
        folders: [],
        isInitialized: false,
        loadStatus: "error",
      },
    });
    await renderMedia();

    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("Media is unavailable.")).toBeInTheDocument();
    expect(
      screen.getByText("Reload the page before making media changes."),
    ).toBeInTheDocument();
    expect(screen.getByTitle("Add Media")).toBeDisabled();
    expect(screen.getByTitle("Fullscreen")).toBeDisabled();
    expect(screen.queryByText("Loading media...")).not.toBeInTheDocument();
  });

  it("does not clear selection when opening the More actions overflow menu", async () => {
    mockUseLocation.mockReturnValue({ pathname: "/preferences/quick-links" });
    mockState = makeBaseState({
      undoable: {
        present: {
          preferences: {
            selectedQuickLink: { linkType: "media" },
          },
        },
      },
    });
    const listItem = makeBaseState().media.list[0];
    mockSelectedMediaIds = new Set(["media-1"]);
    mockSelectedMedia = { ...listItem, source: "cloudinary" as const };
    await renderMedia();

    const more = screen.queryByRole("button", { name: /More actions/i });
    if (!more) {
      // Wide layout: actions are inline, no overflow trigger.
      return;
    }

    const user = userEvent.setup();
    await user.click(more);

    expect(mockClearSelection).not.toHaveBeenCalled();
  });

  it("keeps the rename popover open from the action menu", async () => {
    const listItem = makeBaseState().media.list[0];
    mockSelectedMediaIds = new Set(["media-1"]);
    mockSelectedMedia = { ...listItem, source: "cloudinary" as const };
    await renderMedia();

    const user = userEvent.setup();
    const more = screen.queryByRole("button", { name: /More actions/i });
    if (more) {
      await user.click(more);
      await user.click(
        await screen.findByRole("menuitem", { name: /Rename/i }),
      );
    } else {
      await user.click(screen.getByRole("button", { name: /^Rename$/i }));
    }

    const renameInput = await screen.findByLabelText(/Display name/i);
    await waitFor(() => expect(renameInput).toBeVisible());

    await user.type(renameInput, " updated");

    expect(renameInput).toHaveValue("Sunrise Image updated");
  });

  it("dispatches quick-link media background action from action bar", async () => {
    mockUseLocation.mockReturnValue({ pathname: "/preferences/quick-links" });
    mockState = makeBaseState({
      undoable: {
        present: {
          preferences: {
            selectedQuickLink: { linkType: "media" },
          },
        },
      },
    });
    const listItem = makeBaseState().media.list[0];
    mockSelectedMediaIds = new Set(["media-1"]);
    mockSelectedMedia = { ...listItem, source: "cloudinary" as const };
    await renderMedia();

    await clickMediaLibraryRouteAction(/Set Quick Link Background/i);

    expect(mockSetSelectedQuickLinkImage).toHaveBeenCalled();
    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "preferences/setSelectedQuickLinkImage",
      }),
    );
    expect(mockShowToast).toHaveBeenCalledWith(
      'Set quick link background to "Sunrise Image".',
      "success",
    );
  });

  it("dispatches overlay image actions from overlays route action bar", async () => {
    mockUseLocation.mockReturnValue({ pathname: "/overlays" });
    mockState = makeBaseState({
      undoable: {
        present: {
          overlay: {
            selectedOverlay: { id: "overlay-1", type: "image" },
          },
        },
      },
    });
    const listItem = makeBaseState().media.list[0];
    mockSelectedMediaIds = new Set(["media-1"]);
    mockSelectedMedia = { ...listItem, source: "cloudinary" as const };
    await renderMedia();

    await clickMediaLibraryRouteAction(/Set Image Overlay/i);

    expect(mockUpdateOverlay).toHaveBeenCalledWith(
      expect.objectContaining({ id: "overlay-1" }),
    );
    expect(mockUpdateOverlayInList).toHaveBeenCalledWith(
      expect.objectContaining({ id: "overlay-1" }),
    );
    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "overlay/updateOverlay" }),
    );
    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "overlays/updateOverlayInList" }),
    );
    expect(mockShowToast).toHaveBeenCalledWith(
      'Set overlay image to "Sunrise Image".',
      "success",
    );
  });

  it("dispatches projector update when Send to projector is used and transmitting is on", async () => {
    mockState = makeBaseState({
      presentation: fromLegacyPresentationShape({
        isProjectorTransmitting: true,
      }),
    });
    const listItem = makeBaseState().media.list[0];
    mockSelectedMediaIds = new Set(["media-1"]);
    mockSelectedMedia = { ...listItem, source: "cloudinary" as const };
    await renderMedia();

    await clickMediaLibraryRouteAction(/Send to projector/i);

    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "presentation/updateProjector",
        payload: expect.objectContaining({
          type: "free",
          name: "Sunrise Image",
          // Named explicitly: an unnamed send falls back to the built-in
          // projector, which put auxiliary-controller media on the sanctuary
          // screen.
          outputIds: ["projector"],
          slide: expect.objectContaining({
            type: "Section",
            name: "Section 1",
          }),
        }),
      }),
    );
    // The display's own name, not the word "projector" — a controller whose
    // screen is called "TVs" should say so.
    expect(mockShowToast).toHaveBeenCalledWith(
      'Sent "Sunrise Image" to Projector.',
      "success",
    );
  });

  it("persists an item tombstone before provider cleanup and keeps library deletion on provider failure", async () => {
    mockState = makeBaseState();
    mockSelectedMediaIds = new Set(["media-1"]);
    mockSelectedMedia = {
      ...mockState.media.list[0],
      source: "cloudinary" as const,
    };
    mockDeleteCloudinaryMediaAsset.mockRejectedValueOnce(new Error("provider unavailable"));
    await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await userEvent.click(
      screen.getByRole("button", { name: "confirm-delete" }),
    );

    expect(mockEnqueueMediaDeletion).toHaveBeenCalledWith(expect.objectContaining({
      target: { kind: "items", mediaIds: ["media-1"] },
    }));
    await waitFor(() => expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalled());
    expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ _id: "media-item:media-1", _rev: "1-current" }),
    );
    expect(mockDeleteMediaItemAtRevisionFromPouch.mock.invocationCallOrder[0]).toBeLessThan(
      mockDeleteCloudinaryMediaAsset.mock.invocationCallOrder[0],
    );
    expect(mockDispatch).toHaveBeenCalledWith({
      type: "media/removeMediaItemFromRemote",
      payload: "media-1",
    });
    await waitFor(() => expect(mockUpdateTransfer).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "Media deletion",
        status: "partial",
        detail: "1 of 1 removed · 1 need attention",
        files: expect.arrayContaining([
          expect.objectContaining({ id: "media-1", status: "complete", progress: 100, phase: "Cloud cleanup failed" }),
        ]),
        actions: expect.arrayContaining([expect.objectContaining({ key: "retry-cleanup" })]),
      }),
    ));
    const activityId = mockUpdateTransfer.mock.calls.at(-1)?.[0]?.id;
    const retryCleanup = mockTransferActionHandlers.get(`${activityId}:retry-cleanup`);
    expect(retryCleanup).toBeDefined();
    await act(async () => { await retryCleanup?.(); });
    await waitFor(() => {
      const activity = mockUpdateTransfer.mock.calls
        .map(([transfer]) => transfer)
        .filter((transfer) => transfer.id === activityId)
        .at(-1);
      expect(activity).toEqual(expect.objectContaining({ type: "Media deletion", status: "complete" }));
    });
  });

  it("stops Media removal when a saved reference remains after the sweep", async () => {
    mockState = makeBaseState();
    mockSelectedMediaIds = new Set(["media-1"]);
    mockSelectedMedia = { ...mockState.media.list[0], source: "cloudinary" as const };
    const rollback = jest.fn().mockResolvedValue("complete");
    mockSweepMediaReferencesBeforeDelete.mockResolvedValue({
      ok: true,
      failedDocIds: [],
      rollback,
    });
    mockHasMediaReferencesToDeletedRows.mockResolvedValue(true);
    await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await userEvent.click(screen.getByRole("button", { name: "confirm-delete" }));

    await waitFor(() => expect(mockHasMediaReferencesToDeletedRows).toHaveBeenCalled());
    expect(mockDeleteMediaItemAtRevisionFromPouch).not.toHaveBeenCalled();
    expect(mockDeleteCloudinaryMediaAsset).not.toHaveBeenCalled();
    expect(mockDispatch).not.toHaveBeenCalledWith({
      type: "media/removeMediaItemFromRemote",
      payload: "media-1",
    });
    expect(rollback).toHaveBeenCalledTimes(1);
  });

  it("stops an item deletion before another mutation after the church session changes", async () => {
    mockState = makeBaseState();
    mockState.media.list[0] = { ...mockState.media.list[0], publicId: "church-a-asset" };
    mockSelectedMediaIds = new Set(["media-1"]);
    mockSelectedMedia = { ...mockState.media.list[0], source: "cloudinary" as const };
    let resolveTombstone!: (result: "deleted") => void;
    mockDeleteMediaItemAtRevisionFromPouch.mockReturnValueOnce(new Promise((resolve) => { resolveTombstone = resolve; }));
    const { db: dbA, view } = await renderMedia({ churchId: "church-A" });

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await userEvent.click(screen.getByRole("button", { name: "confirm-delete" }));
    await waitFor(() => expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalledWith(
      dbA,
      expect.objectContaining({ id: "media-1", publicId: "church-a-asset" }),
    ));
    const activityId = mockUpdateTransfer.mock.calls.at(-1)![0].id;

    const churchBMedia = {
      ...makeBaseState().media.list[0],
      id: "media-1",
      name: "Church B image",
      publicId: "church-b-asset",
    };
    mockState = makeBaseState({
      media: { list: [churchBMedia], folders: [] },
      allDocs: { ...mockState.allDocs, session: mockState.allDocs.session + 1 },
    });
    const dbB = {
      get: jest.fn().mockResolvedValue({ list: [], folders: [] }),
      allDocs: jest.fn().mockResolvedValue({ rows: [] }),
    };
    view.rerender(
      <ControllerInfoContext.Provider value={{
        db: dbB,
        cloud: { image: jest.fn(), video: jest.fn() },
        updater: new EventTarget(),
        isMobile: false,
        isGuestSession: false,
      } as any}>
        <GlobalInfoContext.Provider value={{ churchId: "church-B" } as any}>
          <Media />
        </GlobalInfoContext.Provider>
      </ControllerInfoContext.Provider>,
    );
    const dispatchCountBeforeCommit = mockDispatch.mock.calls.length;

    await act(async () => { resolveTombstone("deleted"); });

    await waitFor(() => expect(mockActiveMediaDeletion).toBeNull());
    expect(mockDeleteCloudinaryMediaAsset).not.toHaveBeenCalled();
    expect(mockRemoveTransfer).toHaveBeenCalledWith(activityId);
    expect(mockSweepMediaReferencesBeforeDelete.mock.results[0]?.value).toBeDefined();
    const sweep = await mockSweepMediaReferencesBeforeDelete.mock.results[0]!.value;
    expect(sweep.rollback).not.toHaveBeenCalled();
    expect(mockDispatch.mock.calls.slice(dispatchCountBeforeCommit)).not.toContainEqual([
      { type: "media/removeMediaItemFromRemote", payload: "media-1" },
    ]);
    expect(mockGetTransfer(activityId)).toBeUndefined();
  });

  it("uses the authoritative persisted row when the delete modal target is stale", async () => {
    mockState = makeBaseState();
    const staleRow = { ...mockState.media.list[0], publicId: "old-provider-id" };
    const persistedRow = { ...staleRow, name: "Latest", publicId: "latest-provider-id" };
    mockState.media.list = [staleRow];
    mockSelectedMediaIds = new Set([staleRow.id]);
    mockSelectedMedia = { ...staleRow, source: "cloudinary" as const };
    await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    mockReadMediaItemForDeletion.mockResolvedValueOnce({
      item: persistedRow,
      doc: {
        ...persistedRow,
        _id: `media-item:${persistedRow.id}`,
        _rev: "2-latest",
        docType: "mediaItem",
      },
    });
    await userEvent.click(screen.getByRole("button", { name: "confirm-delete" }));

    await waitFor(() => expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalledWith(
      expect.anything(),
      "latest-provider-id",
    ));
    expect(mockDeleteCloudinaryMediaAsset).not.toHaveBeenCalledWith(
      expect.anything(),
      "old-provider-id",
    );
    expect(mockSweepMediaReferencesBeforeDelete).toHaveBeenCalledWith(
      expect.anything(),
      new Set([persistedRow.id]),
      [persistedRow],
    );
    expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ _rev: "2-latest", publicId: "latest-provider-id" }),
    );
  });

  it("rolls back a successful sweep before retrying a revision conflict", async () => {
    mockState = makeBaseState();
    const revisionA = { ...mockState.media.list[0], background: "https://cdn/a.png", publicId: "provider-a" };
    const revisionB = { ...revisionA, background: "https://cdn/b.png", publicId: "provider-b" };
    mockState.media.list = [revisionA];
    mockSelectedMediaIds = new Set([revisionA.id]);
    mockSelectedMedia = { ...revisionA, source: "cloudinary" as const };
    const rollback = jest.fn().mockResolvedValue("complete");
    mockReadMediaItemForDeletion
      .mockResolvedValueOnce({ item: revisionA, doc: { ...revisionA, _id: `media-item:${revisionA.id}`, _rev: "4-a", docType: "mediaItem" } })
      .mockResolvedValueOnce({ item: revisionB, doc: { ...revisionB, _id: `media-item:${revisionB.id}`, _rev: "5-b", docType: "mediaItem" } });
    mockSweepMediaReferencesBeforeDelete
      .mockResolvedValueOnce({ ok: true, failedDocIds: [], rollback })
      .mockResolvedValueOnce({ ok: true, failedDocIds: [], rollback: jest.fn().mockResolvedValue("complete") });
    mockDeleteMediaItemAtRevisionFromPouch
      .mockRejectedValueOnce(Object.assign(new Error("conflict"), { status: 409 }))
      .mockResolvedValueOnce("deleted");
    await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await userEvent.click(screen.getByRole("button", { name: "confirm-delete" }));

    await waitFor(() => expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalledWith(
      expect.anything(),
      "provider-b",
    ));
    expect(rollback).toHaveBeenCalledTimes(1);
    expect(mockSweepMediaReferencesBeforeDelete.mock.calls.map(([, , rows]) => rows[0].publicId))
      .toEqual(["provider-a", "provider-b"]);
    expect(mockDeleteMediaItemAtRevisionFromPouch.mock.calls.map(([, doc]) => doc._rev))
      .toEqual(["4-a", "5-b"]);
    expect(rollback.mock.invocationCallOrder[0]).toBeLessThan(
      mockReadMediaItemForDeletion.mock.invocationCallOrder[1],
    );
  });

  it("does not remove provider assets or Redux rows when an item tombstone fails", async () => {
    mockState = makeBaseState();
    mockSelectedMediaIds = new Set(["media-1"]);
    mockSelectedMedia = { ...mockState.media.list[0], source: "cloudinary" as const };
    mockDeleteMediaItemAtRevisionFromPouch.mockRejectedValue(new Error("disk unavailable"));
    const rollback = jest.fn().mockResolvedValue("complete");
    mockSweepMediaReferencesBeforeDelete.mockResolvedValue({
      ok: true,
      failedDocIds: [],
      rollback,
    });
    await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await userEvent.click(screen.getByRole("button", { name: "confirm-delete" }));

    await waitFor(() => expect(mockUpdateTransfer).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "Media deletion",
        status: "failed",
        files: expect.arrayContaining([
          expect.objectContaining({ id: "media-1", status: "failed", phase: "Media removal failed" }),
        ]),
        actions: expect.arrayContaining([expect.objectContaining({ key: "retry-delete" })]),
      }),
    ));
    expect(mockDeleteCloudinaryMediaAsset).not.toHaveBeenCalled();
    expect(rollback).toHaveBeenCalledTimes(1);
    expect(mockDispatch).not.toHaveBeenCalledWith({
      type: "media/removeMediaItemFromRemote",
      payload: "media-1",
    });
  });

  it("keeps deletion recovery in Activity after Media unmounts during a failed tombstone", async () => {
    mockState = makeBaseState();
    mockSelectedMediaIds = new Set(["media-1"]);
    mockSelectedMedia = { ...mockState.media.list[0], source: "cloudinary" as const };
    let rejectDelete!: (error: Error) => void;
    mockDeleteMediaItemAtRevisionFromPouch.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectDelete = reject; }));
    const user = userEvent.setup();
    const { view } = await renderMedia();

    await user.click(screen.getByRole("button", { name: "Delete" }));
    await user.click(screen.getByRole("button", { name: "confirm-delete" }));
    await waitFor(() => expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalled());
    const transferId = mockUpdateTransfer.mock.calls[0]?.[0]?.id ?? "";
    expect(transferId).toBeTruthy();

    view.unmount();
    expect(mockGetTransfer(transferId).status).toBe("active");

    await act(async () => { rejectDelete(new Error("disk unavailable after unmount")); });
    expect(mockDeleteCloudinaryMediaAsset).not.toHaveBeenCalled();
    await waitFor(() => expect(mockGetTransfer(transferId).actions).toEqual(expect.arrayContaining([
      { key: "retry-delete", label: "Retry deletion" },
    ])));
    await waitFor(() => expect(mockActiveMediaDeletion).toBeNull());

    await act(async () => { await mockTransferActionHandlers.get(`${transferId}:retry-delete`)?.(); });
    await waitFor(() => expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mockGetTransfer(transferId).status).toBe("complete"));
    expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalled();
    expect(mockTransferActionHandlers.has(`${transferId}:dismiss`)).toBe(true);
    await act(async () => { await mockTransferActionHandlers.get(`${transferId}:dismiss`)?.(); });
    expect(mockRemoveTransfer).toHaveBeenCalledWith(transferId);
  });

  it("publishes deletion success and keeps Dismiss after Media unmounts during provider cleanup", async () => {
    mockState = makeBaseState();
    mockState.media.list[0] = { ...mockState.media.list[0], publicId: "sunrise-image" };
    mockSelectedMediaIds = new Set(["media-1"]);
    mockSelectedMedia = { ...mockState.media.list[0], source: "cloudinary" as const };
    let resolveProviderCleanup!: () => void;
    mockDeleteCloudinaryMediaAsset.mockReturnValueOnce(new Promise<void>((resolve) => { resolveProviderCleanup = resolve; }));
    const { view } = await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await userEvent.click(screen.getByRole("button", { name: "confirm-delete" }));
    await waitFor(() => expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalledWith("church-1", "sunrise-image"));
    const activityId = mockUpdateTransfer.mock.calls.at(-1)![0].id;
    view.unmount();
    const dispatchCountAfterUnmount = mockDispatch.mock.calls.length;

    await act(async () => { resolveProviderCleanup(); });

    expect(mockGetTransfer(activityId)).toEqual(expect.objectContaining({
      status: "complete",
      phase: expect.objectContaining({ label: "Deletion complete" }),
      actions: [{ key: "dismiss", label: "Dismiss" }],
    }));
    expect(mockDispatch).toHaveBeenCalledTimes(dispatchCountAfterUnmount);
    expect(mockTransferActionHandlers.has(`${activityId}:dismiss`)).toBe(true);
    await act(async () => { await mockTransferActionHandlers.get(`${activityId}:dismiss`)?.(); });
    expect(mockRemoveTransfer).toHaveBeenCalledWith(activityId);
  });

  it("retires an item deletion before reference cleanup when the church session changes", async () => {
    mockState = makeBaseState();
    mockSelectedMediaIds = new Set(["media-1"]);
    mockSelectedMedia = { ...mockState.media.list[0], source: "cloudinary" as const };
    const uploadCleanup = deferred<void>();
    const upload = claimMediaUpload("media-1")!;
    upload.setCancel(() => uploadCleanup.promise.then(() => upload.release()));
    const user = userEvent.setup();
    const { view } = await renderMedia();

    await user.click(screen.getByRole("button", { name: "Delete" }));
    await user.click(screen.getByRole("button", { name: "confirm-delete" }));
    await waitFor(() => expect(mockActiveMediaDeletion?.target).toEqual({ kind: "items", mediaIds: ["media-1"] }));
    const activityId = mockEnqueueMediaDeletion.mock.calls[0][0].id;
    mockState = { ...mockState, allDocs: { ...mockState.allDocs, session: mockState.allDocs.session + 1 } };
    view.unmount();
    await act(async () => { uploadCleanup.resolve(); });

    await waitFor(() => expect(mockActiveMediaDeletion).toBeNull());
    expect(mockGetTransfer(activityId)).toBeUndefined();
    expect(mockSweepMediaReferencesBeforeDelete).not.toHaveBeenCalled();
    expect(mockDeleteMediaItemAtRevisionFromPouch).not.toHaveBeenCalled();
    expect(mockDeleteCloudinaryMediaAsset).not.toHaveBeenCalled();
  });

  it("keeps running Activity visible until provider cleanup settles", async () => {
    mockState = makeBaseState();
    mockState.media.list[0] = { ...mockState.media.list[0], publicId: "sunrise-image" };
    mockSelectedMediaIds = new Set(["media-1"]);
    mockSelectedMedia = { ...mockState.media.list[0], source: "cloudinary" as const };
    let resolveProviderCleanup!: () => void;
    mockDeleteCloudinaryMediaAsset.mockReturnValueOnce(new Promise<void>((resolve) => { resolveProviderCleanup = resolve; }));
    const { view } = await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await userEvent.click(screen.getByRole("button", { name: "confirm-delete" }));
    await waitFor(() => expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalledWith("church-1", "sunrise-image"));
    const activityId = mockUpdateTransfer.mock.calls.at(-1)![0].id;
    view.unmount();
    const dismiss = mockTransferActionHandlers.get(`${activityId}:dismiss`);
    expect(dismiss).toBeDefined();
    await act(async () => { await dismiss?.(); });
    expect(mockGetTransfer(activityId)).toEqual(expect.objectContaining({ status: "active", blocksUnload: true }));

    await act(async () => { resolveProviderCleanup(); });

    await waitFor(() => expect(mockGetTransfer(activityId)).toEqual(expect.objectContaining({ status: "complete" })));
    await act(async () => { await mockTransferActionHandlers.get(`${activityId}:dismiss`)?.(); });
    expect(mockGetTransfer(activityId)).toBeUndefined();
    expect(mockTransferActionHandlers.has(`${activityId}:dismiss`)).toBe(false);
    expect(mockTransferActionHandlers.has(`${activityId}:retry-cleanup`)).toBe(false);
  });

  it("makes late provider cleanup failure retryable after Media unmounts", async () => {
    mockState = makeBaseState();
    mockState.media.list[0] = { ...mockState.media.list[0], publicId: "sunrise-image" };
    mockSelectedMediaIds = new Set(["media-1"]);
    mockSelectedMedia = { ...mockState.media.list[0], source: "cloudinary" as const };
    let rejectProviderCleanup!: (error: Error) => void;
    mockDeleteCloudinaryMediaAsset
      .mockReturnValueOnce(new Promise<void>((_resolve, reject) => { rejectProviderCleanup = reject; }))
      .mockResolvedValueOnce(undefined);
    mockDeleteMediaItemAtRevisionFromPouch.mockImplementationOnce(async (_db, doc: { id: string }) => {
      mockState.media.list = mockState.media.list.filter((row: { id: string }) => row.id !== doc.id);
      return "deleted";
    });
    const { view } = await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await userEvent.click(screen.getByRole("button", { name: "confirm-delete" }));
    await waitFor(() => expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalledWith("church-1", "sunrise-image"));
    expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalledTimes(1);
    const activityId = mockUpdateTransfer.mock.calls.at(-1)![0].id;
    view.unmount();
    const dispatchCountAfterUnmount = mockDispatch.mock.calls.length;

    await act(async () => { rejectProviderCleanup(new Error("provider unavailable")); });
    await waitFor(() => expect(mockGetTransfer(activityId)).toEqual(expect.objectContaining({
      status: "partial",
      phase: expect.objectContaining({ label: "Media removed; cloud cleanup needs attention" }),
      actions: expect.arrayContaining([
        { key: "retry-cleanup", label: "Retry cleanup" },
        { key: "dismiss", label: "Dismiss" },
      ]),
    })));
    expect(mockTransferActionHandlers.has(`${activityId}:retry-delete`)).toBe(false);
    expect(mockTransferActionHandlers.has(`${activityId}:retry-cleanup`)).toBe(true);

    await act(async () => { await mockTransferActionHandlers.get(`${activityId}:retry-cleanup`)?.(); });

    expect(mockDeleteCloudinaryMediaAsset).toHaveBeenLastCalledWith("church-1", "sunrise-image");
    expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalledTimes(1);
    expect(mockGetTransfer(activityId)).toEqual(expect.objectContaining({
      status: "complete",
      actions: [{ key: "dismiss", label: "Dismiss" }],
    }));
    expect(mockDispatch).toHaveBeenCalledTimes(dispatchCountAfterUnmount);
    expect(mockNavigate).not.toHaveBeenCalled();
    await act(async () => { await mockTransferActionHandlers.get(`${activityId}:dismiss`)?.(); });
    expect(mockRemoveTransfer).toHaveBeenCalledWith(activityId);
  });

  it("keeps cleanup recovery available until provider cleanup succeeds", async () => {
    mockState = makeBaseState();
    mockState.media.list[0] = { ...mockState.media.list[0], publicId: "sunrise-image" };
    mockSelectedMediaIds = new Set(["media-1"]);
    mockSelectedMedia = { ...mockState.media.list[0], source: "cloudinary" as const };
    let rejectProviderCleanup!: (error: Error) => void;
    mockDeleteCloudinaryMediaAsset
      .mockReturnValueOnce(new Promise<void>((_resolve, reject) => { rejectProviderCleanup = reject; }))
      .mockResolvedValueOnce(undefined);
    mockDeleteMediaItemAtRevisionFromPouch.mockImplementationOnce(async (_db, doc: { id: string }) => {
      mockState.media.list = mockState.media.list.filter((row: { id: string }) => row.id !== doc.id);
      return "deleted";
    });
    const { view } = await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await userEvent.click(screen.getByRole("button", { name: "confirm-delete" }));
    await waitFor(() => expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalledWith("church-1", "sunrise-image"));
    const activityId = mockUpdateTransfer.mock.calls.at(-1)![0].id;
    view.unmount();

    await act(async () => { rejectProviderCleanup(new Error("provider unavailable")); });
    await waitFor(() => expect(mockGetTransfer(activityId)).toEqual(expect.objectContaining({
      status: "partial",
      actions: [
        { key: "retry-cleanup", label: "Retry cleanup" },
        { key: "dismiss", label: "Dismiss" },
      ],
    })));
    const retryCleanup = mockTransferActionHandlers.get(`${activityId}:retry-cleanup`);
    expect(retryCleanup).toBeDefined();
    await act(async () => { await retryCleanup?.(); });
    expect(mockDeleteCloudinaryMediaAsset).toHaveBeenLastCalledWith("church-1", "sunrise-image");
    expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalledTimes(1);
    expect(mockGetTransfer(activityId)).toEqual(expect.objectContaining({
      status: "complete",
      actions: [{ key: "dismiss", label: "Dismiss" }],
    }));

    const dismissAgain = mockTransferActionHandlers.get(`${activityId}:dismiss`);
    expect(dismissAgain).toBeDefined();
    await act(async () => { await dismissAgain?.(); });
    expect(mockGetTransfer(activityId)).toBeUndefined();
    expect(mockTransferActionHandlers.has(`${activityId}:dismiss`)).toBe(false);
    expect(mockTransferActionHandlers.has(`${activityId}:retry-cleanup`)).toBe(false);
  });

  it("exposes late folder provider cleanup failure through detached Activity retry", async () => {
    const mediaRow = {
      ...makeBaseState().media.list[0],
      id: "folder-cloud-media",
      name: "Folder image",
      folderId: "folder-1",
      source: "cloudinary" as const,
      publicId: "folder-cloud-asset",
    };
    mockState = makeBaseState({
      media: { list: [mediaRow], folders: [{ id: "folder-1", name: "Sermon slides", parentId: null }] },
    });
    mockState.undoable.present.preferences.mediaRouteFolders = { "controller-item-song": "folder-1" };
    mockState.undoable.present.preferences.mediaRouteFoldersControllerProfileId = "presentation";
    let rejectProviderCleanup!: (error: Error) => void;
    mockDeleteCloudinaryMediaAsset
      .mockReturnValueOnce(new Promise<void>((_resolve, reject) => { rejectProviderCleanup = reject; }))
      .mockResolvedValueOnce(undefined);
    mockDeleteMediaItemAtRevisionFromPouch.mockImplementationOnce(async (_db, doc: { id: string }) => {
      mockState.media.list = mockState.media.list.filter((row: { id: string }) => row.id !== doc.id);
      return "deleted";
    });
    const { view } = await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete folder" }));
    await userEvent.click(screen.getByRole("radio", { name: "Delete folder and contents" }));
    await userEvent.click(screen.getByRole("button", { name: /^Delete$/ }));
    await waitFor(() => expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalledWith("church-1", "folder-cloud-asset"));
    expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalledTimes(1);
    const activityId = mockUpdateTransfer.mock.calls.at(-1)![0].id;
    view.unmount();
    const dispatchCountAfterUnmount = mockDispatch.mock.calls.length;

    await act(async () => { rejectProviderCleanup(new Error("provider unavailable")); });
    await waitFor(() => expect(mockGetTransfer(activityId)?.actions).toEqual(expect.arrayContaining([
      { key: "retry-cleanup", label: "Retry cleanup" },
      { key: "dismiss", label: "Dismiss" },
    ])));
    await act(async () => { await mockTransferActionHandlers.get(`${activityId}:retry-cleanup`)?.(); });

    expect(mockDeleteCloudinaryMediaAsset).toHaveBeenLastCalledWith("church-1", "folder-cloud-asset");
    expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalledTimes(1);
    expect(mockGetTransfer(activityId)).toEqual(expect.objectContaining({
      status: "complete",
      actions: [{ key: "dismiss", label: "Dismiss" }],
    }));
    expect(mockFlushMediaLibraryDocToPouch).toHaveBeenCalled();
    expect(mockDispatch).toHaveBeenCalledTimes(dispatchCountAfterUnmount);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it("cancels an active folder deletion after upload cleanup settles but before reference changes begin", async () => {
    const mediaRow = {
      ...makeBaseState().media.list[0],
      id: "cancel-before-sweep",
      name: "Pending image",
      folderId: "folder-1",
      source: "cloudinary" as const,
      publicId: "pending-image",
    };
    mockState = makeBaseState({ media: { list: [mediaRow], folders: [{ id: "folder-1", name: "Sermon slides", parentId: null }] } });
    mockState.undoable.present.preferences.mediaRouteFolders = { "controller-item-song": "folder-1" };
    mockState.undoable.present.preferences.mediaRouteFoldersControllerProfileId = "presentation";
    const upload = claimMediaUpload(mediaRow.id)!;
    const uploadStop = deferred<void>();
    upload.setCancel(async () => {
      await uploadStop.promise;
      upload.release();
    });
    await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete folder" }));
    await userEvent.click(screen.getByRole("radio", { name: "Delete folder and contents" }));
    await userEvent.click(screen.getByRole("button", { name: /^Delete$/ }));
    await waitFor(() => expect(mockUpdateTransfer).toHaveBeenCalledWith(expect.objectContaining({
      type: "Media deletion",
      status: "active",
      phase: expect.objectContaining({ label: "Stopping cloud uploads for folder items" }),
      canCancel: true,
    })));
    const activityId = mockUpdateTransfer.mock.calls
      .map(([transfer]) => transfer as { id: string; status?: string })
      .find((transfer) => transfer.status === "active")!.id;
    await act(async () => { await mockTransferActionHandlers.get(`${activityId}:cancel`)?.(); });
    expect(mockGetTransfer(activityId)?.phase?.label).toBe("Cancelling safely");

    await act(async () => {
      uploadStop.resolve();
      await uploadStop.promise;
    });
    await waitFor(() => expect(mockGetTransfer(activityId)).toEqual(expect.objectContaining({
      status: "cancelled",
      phase: expect.objectContaining({ label: "Deletion cancelled" }),
      files: [expect.objectContaining({ id: mediaRow.id, status: "cancelled" })],
    })));
    expect(mockSweepMediaReferencesBeforeDelete).not.toHaveBeenCalled();
    expect(mockDeleteMediaItemAtRevisionFromPouch).not.toHaveBeenCalled();
    expect(mockDeleteCloudinaryMediaAsset).not.toHaveBeenCalled();
    expect(mockFlushMediaLibraryDocToPouch).not.toHaveBeenCalled();
  });

  it("removes the Cancel action once the first authoritative media removal is underway", async () => {
    const mediaRow = {
      ...makeBaseState().media.list[0],
      id: "cancel-after-tombstone",
      folderId: "folder-1",
      source: "cloudinary" as const,
      publicId: "committed-image",
    };
    mockState = makeBaseState({ media: { list: [mediaRow], folders: [{ id: "folder-1", name: "Sermon slides", parentId: null }] } });
    mockState.undoable.present.preferences.mediaRouteFolders = { "controller-item-song": "folder-1" };
    mockState.undoable.present.preferences.mediaRouteFoldersControllerProfileId = "presentation";
    const cleanup = deferred<void>();
    mockDeleteCloudinaryMediaAsset.mockReturnValueOnce(cleanup.promise);
    mockDeleteMediaItemAtRevisionFromPouch.mockImplementationOnce(async (_db, doc: { id: string }) => {
      mockState.media.list = mockState.media.list.filter((row: { id: string }) => row.id !== doc.id);
      return "deleted";
    });
    await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete folder" }));
    await userEvent.click(screen.getByRole("radio", { name: "Delete folder and contents" }));
    await userEvent.click(screen.getByRole("button", { name: /^Delete$/ }));
    await waitFor(() => expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalledWith("church-1", "committed-image"));
    const activityId = mockUpdateTransfer.mock.calls.at(-1)![0].id;
    expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalledTimes(1);
    expect(mockDeleteMediaItemAtRevisionFromPouch.mock.invocationCallOrder[0]).toBeLessThan(
      mockDeleteCloudinaryMediaAsset.mock.invocationCallOrder[0],
    );
    expect(mockGetTransfer(activityId)).toEqual(expect.objectContaining({ canCancel: false }));
    expect(mockGetTransfer(activityId)?.actions).not.toEqual(expect.arrayContaining([expect.objectContaining({ key: "cancel" })]));

    await act(async () => { await mockTransferActionHandlers.get(`${activityId}:cancel`)?.(); });
    expect(mockGetTransfer(activityId)?.phase?.label).toBe("Cancellation unavailable");
    await act(async () => {
      cleanup.resolve();
      await cleanup.promise;
    });
    await waitFor(() => expect(mockGetTransfer(activityId)?.status).toBe("complete"));
    expect(mockFlushMediaLibraryDocToPouch).toHaveBeenCalledWith(
      expect.anything(), [], [], expect.any(Function), expect.anything(), expect.anything(),
    );
  });

  it("stops keep-contents persistence for A after switching to B", async () => {
    const mediaA = { ...makeBaseState().media.list[0], id: "same-media", name: "A image", folderId: "same-folder" };
    const foldersA = [{ id: "same-folder", name: "A folder", parentId: null }];
    mockState = makeBaseState({ media: { list: [mediaA], folders: foldersA } });
    mockState.undoable.present.preferences.mediaRouteFolders = { "controller-item-song": "same-folder" };
    mockState.undoable.present.preferences.mediaRouteFoldersControllerProfileId = "presentation";
    const repair = deferred<any[]>();
    mockRepairPersistedMediaRouteFolders.mockReturnValueOnce(repair.promise);
    const { db: dbA, rerenderScope } = await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete folder" }));
    await userEvent.click(screen.getByRole("radio", { name: "Delete folder but keep contents" }));
    await userEvent.click(screen.getByRole("button", { name: /^Delete$/ }));
    await waitFor(() => expect(mockRepairPersistedMediaRouteFolders).toHaveBeenCalledWith(dbA, new Set(["same-folder"]), MEDIA_LIBRARY_ROOT_VIEW, expect.any(Function)));
    const activityId = mockUpdateTransfer.mock.calls.at(-1)![0].id;

    const mediaB = { ...mediaA, name: "B image" };
    const foldersB = [{ id: "same-folder", name: "B folder", parentId: null }];
    mockState = makeBaseState({ media: { list: [mediaB], folders: foldersB } });
    const dbB = { allDocs: jest.fn(), put: jest.fn() };
    mockBroadcastTarget = { postMessage: jest.fn() };
    rerenderScope(dbB, "church-2");
    const dispatchCountAtB = mockDispatch.mock.calls.length;
    const navigationCountAtB = mockNavigate.mock.calls.length;

    await act(async () => {
      repair.resolve([{ _id: "mediaRouteFolders:presentation", mediaRouteFolders: { "controller-item-song": "root" } }]);
      await repair.promise;
    });

    expect(mockBroadcastTarget.postMessage).not.toHaveBeenCalled();
    expect(mockDispatch.mock.calls.slice(dispatchCountAtB).map(([action]) => action.type)).not.toContain("preferences/repairActiveMediaRouteFolders");
    expect(mockDispatch.mock.calls.slice(dispatchCountAtB).map(([action]) => action.type)).not.toContain("preferences/setMediaRouteFolder");
    expect(mockDispatch.mock.calls.slice(dispatchCountAtB).map(([action]) => action.payload)).not.toContainEqual(expect.objectContaining({
      list: expect.arrayContaining([expect.objectContaining({ name: "A image" })]),
    }));
    expect(mockNavigate).toHaveBeenCalledTimes(navigationCountAtB);
    expect(mockFlushMediaLibraryDocToPouch).not.toHaveBeenCalled();
    expect(mockGetTransfer(activityId)).toBeUndefined();
    expect(dbA.allDocs).not.toHaveBeenCalled();
    expect(dbB.allDocs).not.toHaveBeenCalled();
    expect(dbB.put).not.toHaveBeenCalled();
  });

  it("retries Keep Contents from Activity after saved route repair partially fails", async () => {
    const media = { ...makeBaseState().media.list[0], id: "kept-media", folderId: "folder-1" };
    const folders = [{ id: "folder-1", name: "Sermon slides", parentId: null }];
    mockState = makeBaseState({ media: { list: [media], folders } });
    mockState.undoable.present.preferences.mediaRouteFolders = { "controller-item-song": "folder-1" };
    mockState.undoable.present.preferences.mediaRouteFoldersControllerProfileId = "presentation";
    mockRepairPersistedMediaRouteFolders.mockRejectedValueOnce(new Error("route write failed"));
    const { view } = await renderMedia();
    const deleteFolder = async () => {
      await userEvent.click(screen.getByRole("button", { name: "Delete folder" }));
      await userEvent.click(screen.getByRole("radio", { name: "Delete folder but keep contents" }));
      await userEvent.click(screen.getByRole("button", { name: /^Delete$/ }));
    };
    await deleteFolder();
    await waitFor(() => expect(mockUpdateTransfer).toHaveBeenCalledWith(expect.objectContaining({
      status: "failed",
      phase: expect.objectContaining({ label: "Folder changes need attention" }),
      actions: expect.arrayContaining([{ key: "retry-delete", label: "Retry deletion" }]),
    })));
    const activityId = mockUpdateTransfer.mock.calls.at(-1)![0].id;
    expect(mockFlushMediaLibraryDocToPouch).not.toHaveBeenCalled();
    expect(mockDispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "media/setMediaListAndFolders" }));
    await waitFor(() => expect(mockActiveMediaDeletion).toBeNull());
    view.unmount();
    const retry = mockTransferActionHandlers.get(`${activityId}:retry-delete`);
    expect(retry).toBeDefined();
    await act(async () => { await retry?.(); });
    await waitFor(() => expect(mockGetTransfer(activityId)).toEqual(expect.objectContaining({ status: "complete", phase: expect.objectContaining({ label: "Folder deletion complete" }) })));
    expect(mockRepairPersistedMediaRouteFolders).toHaveBeenCalledTimes(2);
    expect(mockFlushMediaLibraryDocToPouch).toHaveBeenCalledTimes(1);
  });

  it("retries saved route repair from Activity after the folder deletion is already persisted", async () => {
    const media = { ...makeBaseState().media.list[0], id: "deleted-media", folderId: "folder-1" };
    const folders = [
      { id: "parent-folder", name: "Programs", parentId: null },
      { id: "folder-1", name: "Sermon slides", parentId: "parent-folder" },
    ];
    mockState = makeBaseState({ media: { list: [media], folders } });
    mockState.undoable.present.preferences.mediaRouteFolders = { "controller-item-song": "folder-1" };
    mockState.undoable.present.preferences.mediaRouteFoldersControllerProfileId = "presentation";
    mockRepairPersistedMediaRouteFolders.mockRejectedValueOnce(new Error("route write failed"));
    mockDeleteMediaItemAtRevisionFromPouch.mockImplementationOnce(async (_db, doc: { id: string }) => {
      mockState.media.list = mockState.media.list.filter((row: { id: string }) => row.id !== doc.id);
      return "deleted";
    });
    mockFlushMediaLibraryDocToPouch.mockImplementationOnce(async (_db, list, persistedFolders) => {
      mockState.media.list = list;
      mockState.media.folders = persistedFolders;
      return { ok: true };
    });
    const { view } = await renderMedia();
    const deleteFolder = async () => {
      await userEvent.click(screen.getByRole("button", { name: "Delete folder" }));
      await userEvent.click(screen.getByRole("radio", { name: "Delete folder and contents" }));
      await userEvent.click(screen.getByRole("button", { name: /^Delete$/ }));
    };
    await deleteFolder();
    await waitFor(() => expect(mockUpdateTransfer).toHaveBeenCalledWith(expect.objectContaining({
      status: "partial",
      phase: expect.objectContaining({ label: "Folder finalization needs attention" }),
      actions: expect.arrayContaining([{ key: "retry-cleanup", label: "Retry folder finalization" }]),
    })));
    const activityId = mockUpdateTransfer.mock.calls.at(-1)![0].id;
    expect(mockFlushMediaLibraryDocToPouch).toHaveBeenCalledTimes(1);
    expect(mockState.media.folders).toEqual([folders[0]]);
    expect(mockState.media.list).toEqual([]);
    await waitFor(() => expect(mockActiveMediaDeletion).toBeNull());
    view.unmount();
    const retry = mockTransferActionHandlers.get(`${activityId}:retry-cleanup`);
    expect(retry).toBeDefined();
    await act(async () => { await retry?.(); });
    await waitFor(() => expect(mockGetTransfer(activityId)).toEqual(expect.objectContaining({ status: "complete", phase: expect.objectContaining({ label: "Folder deletion complete" }) })));
    expect(mockRepairPersistedMediaRouteFolders).toHaveBeenCalledTimes(2);
    expect(mockRepairPersistedMediaRouteFolders).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      new Set(["folder-1"]),
      "parent-folder",
      expect.any(Function),
    );
    expect(mockFlushMediaLibraryDocToPouch).toHaveBeenCalledTimes(1);
    expect(mockState.media.folders).toEqual([folders[0]]);
    expect(mockState.media.list).toEqual([]);
  });

  it("does not retry a detached folder deletion after the session changes", async () => {
    const media = { ...makeBaseState().media.list[0], id: "folder-media", folderId: "folder-1" };
    mockState = makeBaseState({ media: { list: [media], folders: [{ id: "folder-1", name: "Folder", parentId: null }] } });
    mockState.undoable.present.preferences.mediaRouteFolders = { "controller-item-song": "folder-1" };
    mockState.undoable.present.preferences.mediaRouteFoldersControllerProfileId = "presentation";
    mockDeleteMediaItemAtRevisionFromPouch.mockRejectedValueOnce(new Error("disk unavailable"));
    const { view } = await renderMedia();
    await userEvent.click(screen.getByRole("button", { name: "Delete folder" }));
    await userEvent.click(screen.getByRole("radio", { name: "Delete folder and contents" }));
    await userEvent.click(screen.getByRole("button", { name: /^Delete$/ }));
    await waitFor(() => expect(mockUpdateTransfer).toHaveBeenCalledWith(expect.objectContaining({ status: "failed", actions: expect.arrayContaining([expect.objectContaining({ key: "retry-delete" })]) })));
    const id = mockUpdateTransfer.mock.calls.at(-1)![0].id;
    view.unmount();
    const retry = mockTransferActionHandlers.get(`${id}:retry-delete`);
    expect(retry).toBeDefined();
    mockState = { ...mockState, allDocs: { ...mockState.allDocs, session: mockState.allDocs.session + 1 } };
    await act(async () => { await retry?.(); });
    expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalledTimes(1);
    expect(mockEnqueueMediaDeletion).toHaveBeenCalledTimes(1);
  });

  it("keeps same-church keep-contents Redux, route broadcast, and persistence behavior", async () => {
    const media = { ...makeBaseState().media.list[0], id: "kept-media", folderId: "folder-1" };
    const folders = [{ id: "folder-1", name: "Sermon slides", parentId: null }];
    mockState = makeBaseState({ media: { list: [media], folders } });
    mockState.undoable.present.preferences.mediaRouteFolders = { "controller-item-song": "folder-1" };
    mockState.undoable.present.preferences.mediaRouteFoldersControllerProfileId = "presentation";
    const docs = [{ _id: "mediaRouteFolders:presentation", controllerProfileId: "presentation", mediaRouteFolders: { "controller-item-song": MEDIA_LIBRARY_ROOT_VIEW } }];
    mockRepairPersistedMediaRouteFolders.mockResolvedValueOnce(docs);
    const { db } = await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete folder" }));
    await userEvent.click(screen.getByRole("radio", { name: "Delete folder but keep contents" }));
    await userEvent.click(screen.getByRole("button", { name: /^Delete$/ }));

    await waitFor(() => expect(mockFlushMediaLibraryDocToPouch).toHaveBeenCalledWith(
      db,
      [expect.objectContaining({ id: "kept-media", folderId: null })],
      [],
      expect.any(Function),
      expect.objectContaining({ list: [media], folders }),
      expect.objectContaining({ allowOriginalOwnerPersistenceAfterScopeChange: true }),
    ));
    expect(mockDispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: "media/setMediaListAndFolders",
      payload: expect.objectContaining({
        list: [expect.objectContaining({ id: "kept-media", folderId: null })],
        folders: [],
      }),
    }));
    expect(mockBroadcastTarget.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: "update",
      data: expect.objectContaining({ docs }),
    }));
  });

  it("keeps concurrent media changes when keep-contents finalization resumes", async () => {
    const baseMedia = makeBaseState().media.list[0];
    const original = { ...baseMedia, id: "kept-media", name: "Original name", folderId: "folder-1" };
    const removedBeforeFinalize = { ...baseMedia, id: "removed-before-finalize", folderId: null };
    const folders = [{ id: "folder-1", name: "Sermon slides", parentId: null }];
    mockState = makeBaseState({ media: { list: [original, removedBeforeFinalize], folders } });
    mockState.undoable.present.preferences.mediaRouteFolders = { "controller-item-song": "folder-1" };
    mockState.undoable.present.preferences.mediaRouteFoldersControllerProfileId = "presentation";
    const repair = deferred<any[]>();
    mockRepairPersistedMediaRouteFolders.mockReturnValueOnce(repair.promise);
    const { db } = await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete folder" }));
    await userEvent.click(screen.getByRole("radio", { name: "Delete folder but keep contents" }));
    await userEvent.click(screen.getByRole("button", { name: /^Delete$/ }));
    await waitFor(() => expect(mockRepairPersistedMediaRouteFolders).toHaveBeenCalledWith(
      db, new Set(["folder-1"]), MEDIA_LIBRARY_ROOT_VIEW, expect.any(Function),
    ));
    expect(screen.queryByRole("dialog", { name: 'Delete folder: "Sermon slides"' })).not.toBeInTheDocument();

    const renamed = { ...original, name: "Concurrent rename" };
    const addedDuringRepair = { ...baseMedia, id: "added-during-repair", name: "Concurrent addition", folderId: "folder-1" };
    const outsideEdit = { ...baseMedia, id: "outside", name: "Edited outside item" };
    const concurrentState = makeBaseState({ media: { list: [renamed, addedDuringRepair, outsideEdit], folders } });
    mockState = {
      ...concurrentState,
      allDocs: { ...concurrentState.allDocs, session: mockState.allDocs.session },
    };
    await act(async () => {
      repair.resolve([]);
      await repair.promise;
    });

    const finalAction = mockDispatch.mock.calls.map(([action]) => action)
      .filter((action) => action.type === "media/setMediaListAndFolders").at(-1);
    expect(finalAction.payload).toEqual({
      list: [
        expect.objectContaining({ id: "kept-media", name: "Concurrent rename", folderId: null }),
        expect.objectContaining({ id: "added-during-repair", name: "Concurrent addition", folderId: null }),
        expect.objectContaining({ id: "outside", name: "Edited outside item" }),
      ],
      folders: [],
    });
    expect(finalAction.payload.list).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "removed-before-finalize" }),
    ]));
    expect(mockFlushMediaLibraryDocToPouch).toHaveBeenCalledWith(
      db,
      finalAction.payload.list,
      [],
      expect.any(Function),
      expect.objectContaining({ list: [original, removedBeforeFinalize], folders }),
      expect.objectContaining({ publishIfCurrent: expect.any(Function) }),
    );
  });

  it("keeps newly added subtree media recoverable and retries it before finalizing", async () => {
    const baseMedia = makeBaseState().media.list[0];
    const target = { ...baseMedia, id: "subtree-target", name: "Target", folderId: "parent", publicId: "target-asset" };
    const editedOutside = { ...baseMedia, id: "outside-edited", name: "Before", folderId: "outside-folder" };
    const removedOutside = { ...baseMedia, id: "outside-removed", folderId: null };
    const folders = [
      { id: "parent", name: "Parent", parentId: null },
      { id: "child", name: "Child", parentId: "parent" },
      { id: "outside-folder", name: "Outside", parentId: null },
    ];
    mockState = makeBaseState({ media: { list: [target, editedOutside, removedOutside], folders } });
    mockState.undoable.present.preferences.mediaRouteFolders = { "controller-item-song": "parent" };
    mockState.undoable.present.preferences.mediaRouteFoldersControllerProfileId = "presentation";
    const cleanup = deferred<void>();
    mockDeleteCloudinaryMediaAsset.mockReturnValueOnce(cleanup.promise);
    await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete folder" }));
    await userEvent.click(screen.getByRole("radio", { name: "Delete folder and contents" }));
    await userEvent.click(screen.getByRole("button", { name: /^Delete$/ }));
    await waitFor(() => expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalled());

    const renamedOutside = { ...editedOutside, name: "Changed while cleaning" };
    const addedOutside = { ...baseMedia, id: "added-outside", name: "New outside item", folderId: "outside-folder" };
    const addedInside = { ...baseMedia, id: "added-inside", name: "New item in deleted folder", folderId: "child" };
    const concurrentState = makeBaseState({ media: { list: [renamedOutside, addedOutside, addedInside], folders } });
    mockState = {
      ...concurrentState,
      allDocs: { ...concurrentState.allDocs, session: mockState.allDocs.session },
    };

    await act(async () => {
      cleanup.resolve();
      await cleanup.promise;
    });

    const activityId = mockUpdateTransfer.mock.calls.at(-1)![0].id;
    expect(mockGetTransfer(activityId)).toEqual(expect.objectContaining({
      status: "partial",
      phase: expect.objectContaining({ label: "Some media could not be removed" }),
      actions: expect.arrayContaining([{ key: "retry-delete", label: "Retry deletion" }]),
      files: expect.arrayContaining([
        expect.objectContaining({ id: "added-inside", status: "failed" }),
      ]),
    }));
    expect(mockDispatch.mock.calls.map(([action]) => action)
      .some((action) => action.type === "media/setMediaListAndFolders")).toBe(false);
    expect(mockState.media.list).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "added-inside", folderId: "child" }),
      expect.objectContaining({ id: "outside-edited", name: "Changed while cleaning", folderId: "outside-folder" }),
      expect.objectContaining({ id: "added-outside", folderId: "outside-folder" }),
    ]));

    mockDeleteMediaItemAtRevisionFromPouch.mockImplementationOnce(async (_db, doc: { id: string }) => {
      mockState.media.list = mockState.media.list.filter((row: { id: string }) => row.id !== doc.id);
      return "deleted";
    });
    await act(async () => {
      await mockTransferActionHandlers.get(`${activityId}:retry-delete`)?.();
    });

    expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "added-inside" }),
    );
    const finalAction = mockDispatch.mock.calls.map(([action]) => action)
      .filter((action) => action.type === "media/setMediaListAndFolders").at(-1);
    expect(finalAction.payload.list).toEqual([
      expect.objectContaining({ id: "outside-edited", name: "Changed while cleaning", folderId: "outside-folder" }),
      expect.objectContaining({ id: "added-outside", name: "New outside item", folderId: "outside-folder" }),
    ]);
    expect(finalAction.payload.folders).toEqual([
      expect.objectContaining({ id: "outside-folder", parentId: null }),
    ]);
    expect(mockGetTransfer(activityId)).toEqual(expect.objectContaining({
      status: "complete",
      phase: expect.objectContaining({ label: "Folder deletion complete" }),
    }));
  });

  it("stops subtree finalization in A after the church session changes", async () => {
    const mediaA = {
      ...makeBaseState().media.list[0],
      id: "same-media",
      name: "A image",
      folderId: "same-folder",
      source: "cloudinary" as const,
      publicId: "a-asset",
    };
    const foldersA = [{ id: "same-folder", name: "A folder", parentId: null }];
    mockState = makeBaseState({ media: { list: [mediaA], folders: foldersA } });
    mockState.undoable.present.preferences.mediaRouteFolders = { "controller-item-song": "same-folder" };
    mockState.undoable.present.preferences.mediaRouteFoldersControllerProfileId = "presentation";
    const dbA = { allDocs: jest.fn().mockResolvedValue({ rows: [] }), put: jest.fn() };
    setActiveContentDatabase({ scopeId: "church-1-db-a", databaseKey: "a", churchId: "church-1" }, dbA as never);
    const cleanup = deferred<void>();
    mockDeleteCloudinaryMediaAsset.mockReturnValueOnce(cleanup.promise);
    const { view, rerenderScope } = await renderMedia({ dbOverride: dbA });

    await userEvent.click(screen.getByRole("button", { name: "Delete folder" }));
    await userEvent.click(screen.getByRole("radio", { name: "Delete folder and contents" }));
    await userEvent.click(screen.getByRole("button", { name: /^Delete$/ }));
    await waitFor(() => expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalled());
    await waitFor(() => expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalledWith("church-1", "a-asset"));
    const activityId = mockUpdateTransfer.mock.calls.at(-1)![0].id;

    const dbB = { allDocs: jest.fn(), put: jest.fn() };
    const sessionAtStart = mockState.allDocs.session;
    const stateB = makeBaseState({ media: { list: [{ ...mediaA, name: "B image" }], folders: [{ ...foldersA[0], name: "B folder" }] } });
    mockState = { ...stateB, allDocs: { ...stateB.allDocs, session: sessionAtStart } };
    setActiveContentDatabase({ scopeId: "church-2-db-b", databaseKey: "b", churchId: "church-2" }, dbB as never);
    mockBroadcastTarget = { postMessage: jest.fn() };
    rerenderScope(dbB, "church-2");
    const dispatchCountAtB = mockDispatch.mock.calls.length;
    const navigationCountAtB = mockNavigate.mock.calls.length;

    await act(async () => {
      cleanup.resolve();
      await cleanup.promise;
    });
    await waitFor(() => expect(mockGetTransfer(activityId)).toBeUndefined());
    expect(mockFlushMediaLibraryDocToPouch).not.toHaveBeenCalled();
    expect(mockRepairPersistedMediaRouteFolders).not.toHaveBeenCalled();
    expect(mockBroadcastTarget.postMessage).not.toHaveBeenCalled();
    expect(mockDispatch.mock.calls.slice(dispatchCountAtB).map(([action]) => action.type)).not.toContain("preferences/repairActiveMediaRouteFolders");
    expect(mockDispatch.mock.calls.slice(dispatchCountAtB).map(([action]) => action.type)).not.toContain("media/setMediaListAndFolders");
    expect(mockNavigate).toHaveBeenCalledTimes(navigationCountAtB);

    expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalledTimes(1);
    expect(dbB.allDocs).not.toHaveBeenCalled();
    expect(dbB.put).not.toHaveBeenCalled();
    expect(view.container).toBeInTheDocument();
  });

  it("retires detached folder deletion when the church session changes during cleanup", async () => {
    const mediaA = {
      ...makeBaseState().media.list[0],
      id: "same-media",
      folderId: "same-folder",
      source: "cloudinary" as const,
      publicId: "a-asset",
    };
    const foldersA = [{ id: "same-folder", name: "A folder", parentId: null }];
    mockState = makeBaseState({ media: { list: [mediaA], folders: foldersA } });
    mockState.undoable.present.preferences.mediaRouteFolders = { "controller-item-song": "same-folder" };
    mockState.undoable.present.preferences.mediaRouteFoldersControllerProfileId = "presentation";
    const dbA = { allDocs: jest.fn().mockResolvedValue({ rows: [] }), put: jest.fn() };
    const { rerenderScope } = await renderMedia({ dbOverride: dbA });
    const cleanup = deferred<void>();
    mockDeleteCloudinaryMediaAsset.mockReturnValueOnce(cleanup.promise);

    await userEvent.click(screen.getByRole("button", { name: "Delete folder" }));
    await userEvent.click(screen.getByRole("radio", { name: "Delete folder and contents" }));
    await userEvent.click(screen.getByRole("button", { name: /^Delete$/ }));
    await waitFor(() => expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalled());
    await waitFor(() => expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalled());
    const dbB = { allDocs: jest.fn(), put: jest.fn() };
    const stateB = makeBaseState({ media: { list: [mediaA], folders: foldersA } });
    mockState = { ...stateB, allDocs: { ...stateB.allDocs, session: mockState.allDocs.session + 1 } };
    mockBroadcastTarget = { postMessage: jest.fn() };
    rerenderScope(dbB, "church-2");
    const dispatchCountAtB = mockDispatch.mock.calls.length;
    const navigationCountAtB = mockNavigate.mock.calls.length;
    await act(async () => {
      cleanup.resolve();
      await cleanup.promise;
    });

    const activityId = mockUpdateTransfer.mock.calls.at(-1)![0].id;
    await waitFor(() => expect(mockGetTransfer(activityId)).toBeUndefined());
    expect(mockFlushMediaLibraryDocToPouch).not.toHaveBeenCalled();
    expect(mockRepairPersistedMediaRouteFolders).not.toHaveBeenCalled();
    expect(mockBroadcastTarget.postMessage).not.toHaveBeenCalled();
    expect(dbB.allDocs).not.toHaveBeenCalled();
    expect(dbB.put).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(mockDispatch.mock.calls.slice(dispatchCountAtB).map(([action]) => action.type)).not.toContain("media/setMediaListAndFolders");
    expect(mockNavigate).toHaveBeenCalledTimes(navigationCountAtB);
  });

  it("registers detached cleanup retry when upload cleanup failure settles after unmount", async () => {
    mockState = makeBaseState();
    mockSelectedMediaIds = new Set(["media-1"]);
    mockSelectedMedia = { ...mockState.media.list[0], source: "cloudinary" as const };
    let rejectCancel!: (error: Error) => void;
    const retryUploadCleanup = jest.fn().mockResolvedValue(undefined);
    const uploadClaim = claimMediaUpload("media-1")!;
    uploadClaim.setCancel(() => new Promise<void>((_resolve, reject) => { rejectCancel = reject; }));
    uploadClaim.failCleanup(new Error("upload cleanup failed"), retryUploadCleanup);
    const { view } = await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await userEvent.click(screen.getByRole("button", { name: "confirm-delete" }));
    await waitFor(() => expect(rejectCancel).toBeDefined());
    const activityId = mockUpdateTransfer.mock.calls.at(-1)![0].id;
    view.unmount();
    await act(async () => {
      rejectCancel(new Error("cancel cleanup unavailable"));
      uploadClaim.release();
    });
    await waitFor(() => expect(mockGetTransfer(activityId)?.actions).toEqual(expect.arrayContaining([
      { key: "retry-cleanup", label: "Retry cleanup" },
      { key: "dismiss", label: "Dismiss" },
    ])));

    await act(async () => { await mockTransferActionHandlers.get(`${activityId}:retry-cleanup`)?.(); });

    expect(retryUploadCleanup).toHaveBeenCalledTimes(1);
    expect(mockDeleteMediaItemAtRevisionFromPouch).not.toHaveBeenCalled();
    expect(mockGetTransfer(activityId)).toEqual(expect.objectContaining({
      status: "failed",
      phase: expect.objectContaining({ label: "Upload cleanup complete; deletion was not resumed" }),
      actions: [{ key: "dismiss", label: "Dismiss" }],
    }));
  });

  it("does not tombstone or clean up a provider when reference cleanup fails", async () => {
    mockState = makeBaseState();
    mockSelectedMediaIds = new Set(["media-1"]);
    mockSelectedMedia = { ...mockState.media.list[0], source: "cloudinary" as const };
    mockSweepMediaReferencesBeforeDelete.mockResolvedValue({
      ok: false,
      failedDocIds: ["quick-links"],
      rollbackStatus: "complete",
    });
    await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await userEvent.click(screen.getByRole("button", { name: "confirm-delete" }));

    await waitFor(() => expect(mockUpdateTransfer).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "Media deletion",
        status: "failed",
        files: expect.arrayContaining([
          expect.objectContaining({ id: "media-1", status: "failed", phase: "References kept" }),
        ]),
        actions: expect.arrayContaining([expect.objectContaining({ key: "retry-delete" })]),
      }),
    ));
    expect(mockDeleteMediaItemAtRevisionFromPouch).not.toHaveBeenCalled();
    expect(mockDeleteCloudinaryMediaAsset).not.toHaveBeenCalled();
    expect(mockDispatch).not.toHaveBeenCalledWith({
      type: "media/removeMediaItemFromRemote",
      payload: "media-1",
    });
  });

  it.each(["single", "multiple"] as const)(
    "closes the %s media confirmation before its tombstone finishes",
    async (selection) => {
      const first = makeBaseState().media.list[0];
      const rows = selection === "multiple"
        ? [first, { ...first, id: "media-2", name: "Second image" }]
        : [first];
      mockState = makeBaseState({ media: { list: rows, folders: [] } });
      mockSelectedMedia = { ...rows[0], source: "uploaded" };
      mockSelectedMediaIds = new Set(rows.map((row) => row.id));
      const tombstone = deferred<"deleted">();
      mockDeleteMediaItemAtRevisionFromPouch.mockReturnValueOnce(tombstone.promise);
      await renderMedia();

      await userEvent.click(screen.getByRole("button", {
        name: selection === "multiple" ? "Delete 2 items" : "Delete",
      }));
      const confirm = screen.getByRole("button", { name: "confirm-delete" });
      fireEvent.click(confirm);
      fireEvent.click(confirm);

      await waitFor(() => expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole("button", { name: "confirm-delete" })).not.toBeInTheDocument();
      await act(async () => { tombstone.resolve("deleted"); await tombstone.promise; });
    },
  );

  it("tracks deleting a folder subtree in Activity", async () => {
    const mediaRow = {
      ...makeBaseState().media.list[0],
      id: "folder-media",
      name: "Folder image",
      folderId: "folder-1",
      source: "uploaded",
    };
    mockState = makeBaseState({
      media: {
        list: [mediaRow],
        folders: [{ id: "folder-1", name: "Sermon slides", parentId: null }],
      },
    });
    mockState.undoable.present.preferences.mediaRouteFolders = {
      "controller-item-song": "folder-1",
    };
    mockState.undoable.present.preferences.mediaRouteFoldersControllerProfileId = "presentation";
    mockDeleteMediaItemAtRevisionFromPouch.mockImplementationOnce(async (_db, doc: { id: string }) => {
      mockState.media.list = mockState.media.list.filter((row: { id: string }) => row.id !== doc.id);
      return "deleted";
    });
    const { view } = await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete folder" }));
    await userEvent.click(screen.getByRole("radio", { name: "Delete folder and contents" }));
    await userEvent.click(screen.getByRole("button", { name: /^Delete$/ }));

    await waitFor(() => {
      const activity = mockUpdateTransfer.mock.calls.map(([transfer]) => transfer).at(-1);
      expect(activity).toEqual(expect.objectContaining({
        type: "Media deletion",
        status: "complete",
        name: "Delete folder Sermon slides",
        files: expect.arrayContaining([
          expect.objectContaining({ id: "folder-media", status: "complete", phase: "Removed from Media" }),
        ]),
      }));
    });
    expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalled();
    const folderTransferId = mockUpdateTransfer.mock.calls.at(-1)![0].id;
    expect(mockGetTransfer(folderTransferId).actions).toEqual([{ key: "dismiss", label: "Dismiss" }]);
    view.unmount();
    expect(mockGetTransfer(folderTransferId).actions).toEqual([{ key: "dismiss", label: "Dismiss" }]);
    expect(mockTransferActionHandlers.has(`${folderTransferId}:dismiss`)).toBe(true);
    await act(async () => { await mockTransferActionHandlers.get(`${folderTransferId}:dismiss`)?.(); });
    expect(mockRemoveTransfer).toHaveBeenCalledWith(folderTransferId);
  });

  it("keeps folder deletion tracked and prevents dismissing it while Media unmounts", async () => {
    const mediaRow = {
      ...makeBaseState().media.list[0],
      id: "pending-folder-media",
      name: "Folder image",
      folderId: "folder-1",
      source: "uploaded",
    };
    mockState = makeBaseState({
      media: {
        list: [mediaRow],
        folders: [{ id: "folder-1", name: "Sermon slides", parentId: null }],
      },
    });
    mockState.undoable.present.preferences.mediaRouteFolders = { "controller-item-song": "folder-1" };
    mockState.undoable.present.preferences.mediaRouteFoldersControllerProfileId = "presentation";
    let rejectDelete!: (error: Error) => void;
    mockDeleteMediaItemAtRevisionFromPouch.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectDelete = reject; }));
    const user = userEvent.setup();
    const { view } = await renderMedia();

    await user.click(screen.getByRole("button", { name: "Delete folder" }));
    await user.click(screen.getByRole("radio", { name: "Delete folder and contents" }));
    await user.click(screen.getByRole("button", { name: /^Delete$/ }));
    await waitFor(() => expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalled());
    const folderTransferId = mockUpdateTransfer.mock.calls.at(-1)![0].id;

    view.unmount();
    expect(mockGetTransfer(folderTransferId)).toEqual(expect.objectContaining({ status: "active" }));
    expect(mockGetTransfer(folderTransferId).actions).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "dismiss" }),
    ]));
    expect(mockTransferActionHandlers.has(`${folderTransferId}:retry-delete`)).toBe(false);
    await act(async () => { await mockTransferActionHandlers.get(`${folderTransferId}:dismiss`)?.(); });
    expect(mockRemoveTransfer).not.toHaveBeenCalledWith(folderTransferId);
    expect(mockGetTransfer(folderTransferId)).toBeDefined();
    await act(async () => { rejectDelete(new Error("disk unavailable after unmount")); });
    await waitFor(() => expect(mockGetTransfer(folderTransferId)).toEqual(expect.objectContaining({ status: "failed" })));
    expect(mockGetTransfer(folderTransferId).actions).toEqual([
      { key: "retry-delete", label: "Retry deletion" },
      { key: "dismiss", label: "Dismiss" },
    ]);
    const dispatchCount = mockDispatch.mock.calls.length;
    const retryTombstone = deferred<"deleted">();
    mockDeleteMediaItemAtRevisionFromPouch.mockImplementationOnce(async (_db, doc: { id: string }) => {
      await retryTombstone.promise;
      mockState.media.list = mockState.media.list.filter((row: { id: string }) => row.id !== doc.id);
      return "deleted";
    });
    const retry = mockTransferActionHandlers.get(`${folderTransferId}:retry-delete`);
    await act(async () => { await retry?.(); await retry?.(); });
    await waitFor(() => expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalledTimes(2));
    await act(async () => { retryTombstone.resolve("deleted"); await retryTombstone.promise; });
    await waitFor(() => expect(mockGetTransfer(folderTransferId).status).toBe("complete"));
    expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalledTimes(2);
    expect(mockDispatch.mock.calls.slice(dispatchCount).map(([action]) => action.type)).toEqual([]);
    expect(mockGetTransfer(folderTransferId).phase.label).toBe("Folder deletion complete");
    await act(async () => { await mockTransferActionHandlers.get(`${folderTransferId}:dismiss`)?.(); });
    expect(mockRemoveTransfer).toHaveBeenCalledWith(folderTransferId);
    expect(mockGetTransfer(folderTransferId)).toBeUndefined();
  });

  it("closes an accepted folder confirmation immediately and ignores repeated confirmation clicks", async () => {
    const mediaRow = {
      ...makeBaseState().media.list[0],
      id: "pending-folder-media",
      name: "Folder image",
      folderId: "folder-1",
      source: "uploaded",
    };
    mockState = makeBaseState({
      media: {
        list: [mediaRow],
        folders: [{ id: "folder-1", name: "Sermon slides", parentId: null }],
      },
    });
    mockState.undoable.present.preferences.mediaRouteFolders = { "controller-item-song": "folder-1" };
    mockState.undoable.present.preferences.mediaRouteFoldersControllerProfileId = "presentation";
    const tombstone = deferred<"deleted">();
    mockDeleteMediaItemAtRevisionFromPouch.mockReturnValueOnce(tombstone.promise);
    await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete folder" }));
    await userEvent.click(screen.getByRole("radio", { name: "Delete folder and contents" }));
    const confirm = screen.getByRole("button", { name: /^Delete$/ });
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    await waitFor(() => expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog", { name: 'Delete folder: "Sermon slides"' })).not.toBeInTheDocument();
    await act(async () => { tombstone.resolve("deleted"); await tombstone.promise; });
  });

  it("deletes each selected row by its known item id", async () => {
    const original = makeBaseState().media.list[0];
    const rows = ["media-a", "media-b", "media-c"].map((id) => ({
      ...original,
      id,
      name: id,
      source: "uploaded",
    }));
    mockState = makeBaseState({ media: { list: rows, folders: [] } });
    mockSelectedMediaIds = new Set(rows.map((row) => row.id));
    await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete 3 items" }));
    await userEvent.click(screen.getByRole("button", { name: "confirm-delete" }));

    expect(mockEnqueueMediaDeletion).toHaveBeenCalledWith(expect.objectContaining({
      target: { kind: "items", mediaIds: ["media-a", "media-b", "media-c"] },
    }));
    await waitFor(() => expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalledTimes(3));
    expect(mockDeleteCloudinaryMediaAsset).not.toHaveBeenCalled();
  });

  it("keeps the media delete dialog and both actions available when an item request is rejected", async () => {
    mockSelectedMediaIds = new Set(["media-1"]);
    mockEnqueueMediaDeletion.mockReturnValueOnce(null);
    await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await userEvent.click(screen.getByRole("button", { name: "confirm-delete" }));

    expect(screen.getByRole("dialog", { name: "Delete Media" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "confirm-delete" })).toBeEnabled();
    expect(mockShowToast).toHaveBeenCalledWith("Some selected media already has a deletion queued or running.", "error");
    expect(mockClearSelection).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Delete Media" })).not.toBeInTheDocument();
  });

  it("retires an item job queued in the previous church session before it mutates", async () => {
    mockState = makeBaseState();
    mockSelectedMediaIds = new Set(["media-1"]);
    const firstGate = deferred<void>();
    mockEnqueueMediaDeletion({
      id: "held-first-job",
      target: { kind: "items", mediaIds: ["held-media"] },
      scope: { churchId: "church-1", databaseName: null },
      transfer: {
        id: "held-first-job",
        type: "Media deletion",
        name: "Delete held media",
        status: "queued",
        progress: null,
        phase: { key: "queued", label: "Waiting in deletion queue" },
      },
      run: async () => { await firstGate.promise; },
      cancelQueued: () => undefined,
      cancelRequested: () => undefined,
      cancelUnavailable: () => undefined,
    });
    await waitFor(() => expect(mockActiveMediaDeletion?.id).toBe("held-first-job"));
    await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await userEvent.click(screen.getByRole("button", { name: "confirm-delete" }));
    const queuedActivityId = mockEnqueueMediaDeletion.mock.calls[1][0].id;
    expect(mockMediaDeletionQueue).toHaveLength(1);

    mockState = {
      ...mockState,
      allDocs: { ...mockState.allDocs, session: mockState.allDocs.session + 1 },
    };
    await act(async () => { firstGate.resolve(); });

    await waitFor(() => expect(mockActiveMediaDeletion).toBeNull());
    expect(mockReadMediaItemForDeletion).not.toHaveBeenCalled();
    expect(mockDeleteMediaItemAtRevisionFromPouch).not.toHaveBeenCalled();
    expect(mockRemoveTransfer).toHaveBeenCalledWith(queuedActivityId);
  });

  it("keeps a later multi-delete row intact when its exact tombstone keeps conflicting", async () => {
    const rows = [
      { ...makeBaseState().media.list[0], id: "row-a", source: "cloudinary", publicId: "asset-a" },
      { ...makeBaseState().media.list[0], id: "row-b", source: "cloudinary", publicId: "asset-b" },
    ];
    mockState = makeBaseState({ media: { list: rows, folders: [] } });
    mockSelectedMediaIds = new Set(rows.map((row) => row.id));
    mockReadMediaItemForDeletion.mockImplementation(async (_db, id: string) => {
      const item = rows.find((row) => row.id === id)!;
      return { item, doc: { ...item, _id: `media-item:${id}`, _rev: `1-${id}`, docType: "mediaItem" } };
    });
    const rollbacks = [jest.fn().mockResolvedValue("complete"),
      jest.fn().mockResolvedValue("complete"), jest.fn().mockResolvedValue("complete")];
    mockSweepMediaReferencesBeforeDelete
      .mockResolvedValueOnce({ ok: true, failedDocIds: [], rollback: jest.fn().mockResolvedValue("complete") })
      .mockResolvedValueOnce({ ok: true, failedDocIds: [], rollback: rollbacks[0] })
      .mockResolvedValueOnce({ ok: true, failedDocIds: [], rollback: rollbacks[1] })
      .mockResolvedValueOnce({ ok: true, failedDocIds: [], rollback: rollbacks[2] });
    mockDeleteMediaItemAtRevisionFromPouch
      .mockResolvedValueOnce("deleted")
      .mockRejectedValue(Object.assign(new Error("conflict"), { status: 409 }));
    await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete 2 items" }));
    await userEvent.click(screen.getByRole("button", { name: "confirm-delete" }));

    await waitFor(() => expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalledWith(
      "church-1",
      "asset-a",
    ));
    expect(mockDeleteCloudinaryMediaAsset).not.toHaveBeenCalledWith("church-1", "asset-b");
    expect(mockDispatch).toHaveBeenCalledWith({
      type: "media/removeMediaItemFromRemote",
      payload: "row-a",
    });
    expect(mockDispatch).not.toHaveBeenCalledWith({
      type: "media/removeMediaItemFromRemote",
      payload: "row-b",
    });
    expect(rollbacks.every((rollback) => rollback.mock.calls.length === 1)).toBe(true);
    expect(mockSweepMediaReferencesBeforeDelete.mock.calls.map(([, ids]) => [...ids]))
      .toEqual([["row-a"], ["row-b"], ["row-b"], ["row-b"]]);
  });

  it("tombstones Mux video media before attempting Mux cleanup", async () => {
    const video = {
      ...makeBaseState().media.list[0],
      id: "mux-video",
      type: "video",
      source: "mux",
      muxAssetId: "mux-asset-1",
    };
    mockState = makeBaseState({ media: { list: [video], folders: [] } });
    mockSelectedMedia = video as typeof emptySelectedMedia;
    mockSelectedMediaIds = new Set([video.id]);
    await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await userEvent.click(screen.getByRole("button", { name: "confirm-delete" }));

    await waitFor(() => expect(mockDeleteMuxAsset).toHaveBeenCalledWith(
      "church-1",
      "mux-asset-1",
    ));
    expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ _id: "media-item:mux-video", _rev: "1-current" }),
    );
    expect(mockDeleteMediaItemAtRevisionFromPouch.mock.invocationCallOrder[0]).toBeLessThan(
      mockDeleteMuxAsset.mock.invocationCallOrder[0],
    );
  });

  it("deletes a Cloudinary thumbnail independently from its Mux video asset", async () => {
    const video = {
      ...makeBaseState().media.list[0],
      id: "local-input-with-mux-thumbnail",
      type: "video",
      source: "local",
      background: "https://stream.mux.com/playback-id.m3u8",
      thumbnail: "https://res.cloudinary.com/demo/image/upload/thumb-asset.webp",
      localVideoInput: {
        kind: "local-video-input",
        sourceId: "camera-source",
        label: "Booth camera",
      },
      localImage: {
        id: "local-thumb",
        ownerDeviceId: "device-a",
        ownerLabel: "Camera owner",
        fileName: "thumbnail.webp",
        contentType: "image/webp",
        storagePolicy: "local-and-cloud",
        cloudPublicId: "thumb-asset",
        cloudUrl: "https://res.cloudinary.com/demo/image/upload/thumb-asset.webp",
      },
      providerStorage: {
        provider: "mux",
        assetId: "mux-asset-1",
        churchId: "church-1",
        permanent: true,
      },
    };
    mockState = makeBaseState({ media: { list: [video], folders: [] } });
    mockSelectedMedia = video as typeof emptySelectedMedia;
    mockSelectedMediaIds = new Set([video.id]);
    await renderMedia();

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await userEvent.click(screen.getByRole("button", { name: "confirm-delete" }));

    await waitFor(() =>
      expect(mockDeleteMuxAsset).toHaveBeenCalledWith("church-1", "mux-asset-1"),
    );
    await waitFor(() =>
      expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalledWith("church-1", "thumb-asset"),
    );
    expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalledTimes(1);
  });

  it("queues a legacy local video thumbnail by its Cloudinary provider without deleting a Mux parent", async () => {
    const row = {
      ...makeBaseState().media.list[0],
      id: "legacy-local-input",
      type: "video",
      source: "local",
      background: "local-video-input://camera-source",
      thumbnail: "https://res.cloudinary.com/demo/image/upload/v123/thumbnails/camera.webp",
      localVideoInput: {
        kind: "local-video-input",
        sourceId: "camera-source",
        label: "Booth camera",
      },
      providerStorage: {
        provider: "mux",
        assetId: "mux-parent-asset",
        churchId: "church-1",
        permanent: true,
      },
    };
    mockState = makeBaseState({ media: { list: [row], folders: [] } });
    mockSelectedMedia = row as typeof emptySelectedMedia;
    mockSelectedMediaIds = new Set([row.id]);
    const enqueue = jest.spyOn(localImageAssets, "enqueueLocalImageCloudCleanup").mockResolvedValue({
      assetId: "cleanup-job",
    } as Awaited<ReturnType<typeof localImageAssets.enqueueLocalImageCloudCleanup>>);
    try {
      await renderMedia();
      await userEvent.click(screen.getByRole("button", { name: "Delete" }));
      await userEvent.click(screen.getByRole("button", { name: "confirm-delete" }));

      await waitFor(() => expect(enqueue).toHaveBeenCalledWith({
        mediaId: "legacy-local-input",
        workspaceId: "church-1",
        cloudPublicId: "mock-public-id",
      }));
      expect(enqueue.mock.invocationCallOrder[0]).toBeLessThan(
        mockDeleteMuxAsset.mock.invocationCallOrder[0],
      );
      expect(mockDeleteCloudinaryMediaAsset).not.toHaveBeenCalled();
      expect(mockDeleteMuxAsset).toHaveBeenCalledWith("church-1", "mux-parent-asset");
      expect(mockDeleteMuxAsset).toHaveBeenCalledTimes(1);
    } finally {
      enqueue.mockRestore();
    }
  });

  it("does not guess a thumbnail provider from an unrecognized URL", async () => {
    const row = {
      ...makeBaseState().media.list[0],
      id: "legacy-local-input-ambiguous",
      type: "video",
      source: "local",
      background: "local-video-input://camera-source",
      thumbnail: "https://images.example.com/camera.jpg",
      localVideoInput: {
        kind: "local-video-input",
        sourceId: "camera-source",
        label: "Booth camera",
      },
      providerStorage: {
        provider: "mux",
        assetId: "explicit-mux-parent",
        churchId: "church-1",
        permanent: true,
      },
    };
    mockState = makeBaseState({ media: { list: [row], folders: [] } });
    mockSelectedMedia = row as typeof emptySelectedMedia;
    mockSelectedMediaIds = new Set([row.id]);
    const extraction = jest.requireMock("../../../utils/cloudinaryUtils") as {
      extractPublicId: jest.Mock;
    };
    extraction.extractPublicId.mockReturnValueOnce(null);
    const enqueue = jest.spyOn(localImageAssets, "enqueueLocalImageCloudCleanup").mockResolvedValue({
      assetId: "unused-cleanup-job",
    } as Awaited<ReturnType<typeof localImageAssets.enqueueLocalImageCloudCleanup>>);
    try {
      await renderMedia();
      await userEvent.click(screen.getByRole("button", { name: "Delete" }));
      await userEvent.click(screen.getByRole("button", { name: "confirm-delete" }));

      await waitFor(() => expect(mockDeleteMuxAsset).toHaveBeenCalledWith(
        "church-1",
        "explicit-mux-parent",
      ));
      expect(enqueue).not.toHaveBeenCalled();
      expect(mockDeleteCloudinaryMediaAsset).not.toHaveBeenCalled();
    } finally {
      enqueue.mockRestore();
    }
  });

  const mountFolderQueue = () => {
    const base = makeBaseState().media.list[0];
    const persisted = {
      list: [
        { ...base, id: "a-item", folderId: "a", publicId: "asset-a" },
        { ...base, id: "moved", folderId: "b", publicId: "asset-moved" },
        { ...base, id: "stays", folderId: "b", publicId: "asset-stays" },
      ],
      folders: [
        { id: "a", name: "A", parentId: null as string | null },
        { id: "b", name: "B", parentId: null as string | null },
        { id: "outside", name: "Outside", parentId: null as string | null },
      ],
    };
    // Redux deliberately remains at request-time membership. Only Pouch changes.
    mockState = makeBaseState({ media: {
      list: persisted.list.map((row) => ({ ...row })),
      folders: persisted.folders.map((folder) => ({ ...folder })),
    } });
    const db = {
      name: "originating-db",
      get: jest.fn(async (id: string) => {
        if (id === "media-library-meta") return { schemaVersion: 2 };
        if (id === "media-folders") return { folders: persisted.folders.map((folder) => ({ ...folder })) };
        throw new Error(`Unexpected document ${id}`);
      }),
      allDocs: jest.fn(async () => ({ rows: persisted.list.map((item) => ({ doc: { ...item, _id: `media-item:${item.id}`, docType: "mediaItem" } })) })),
    };
    mockLoadMediaLibrary.mockImplementation(jest.requireActual("../../../utils/mediaDocUtils").loadMediaLibrary);
    mockReadMediaItemForDeletion.mockImplementation(async (_db, id: string) => {
      const item = persisted.list.find((row) => row.id === id);
      return item ? { item, doc: { ...item, _id: `media-item:${id}`, _rev: "1-current", docType: "mediaItem" } } : null;
    });
    mockDeleteMediaItemAtRevisionFromPouch.mockImplementation(async (_db, doc) => {
      persisted.list = persisted.list.filter((row) => row.id !== doc.id);
      return "deleted";
    });
    const view = renderHook(() => useMediaLibraryController(), {
      wrapper: ({ children }) => <ControllerInfoContext.Provider value={{ db } as never}><GlobalInfoContext.Provider value={{ churchId: "church-1" } as never}>{children}</GlobalInfoContext.Provider></ControllerInfoContext.Provider>,
    });
    return { ...view, persisted, db };
  };

  it.each([["delete", true], ["keep", true], ["keep", false]] as const)("reads persisted B membership for queued %s (navigate=%s)", async (mode, navigateAway) => {
    const { result, unmount, persisted, db } = mountFolderQueue();
    const holdA = deferred<void>();
    mockDeleteCloudinaryMediaAsset.mockReturnValueOnce(holdA.promise);
    await act(async () => { await result.current.handleDeleteFolderSubtree("a"); });
    await waitFor(() => expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalledWith("church-1", "asset-a"));
    await act(async () => {
      if (mode === "delete") await result.current.handleDeleteFolderSubtree("b");
      else await result.current.handleDeleteFolderKeepContents("b");
    });
    const bId = mockEnqueueMediaDeletion.mock.calls[1][0].id;
    persisted.list = persisted.list.map((row) => row.id === "moved" ? { ...row, folderId: "outside" } : row);
    persisted.folders = persisted.folders.map((folder) => folder.id === "b" ? { ...folder, parentId: "outside" } : folder);
    const readsBeforeB = db.allDocs.mock.calls.length;
    if (navigateAway) unmount();
    await act(async () => { holdA.resolve(); });
    await waitFor(() => expect(mockGetTransfer(bId)?.status).toBe("complete"));
    expect(db.allDocs.mock.calls.length).toBeGreaterThan(readsBeforeB);
    expect(mockLoadMediaLibrary).toHaveBeenLastCalledWith(db);
    expect(persisted.list).toContainEqual(expect.objectContaining({ id: "moved", folderId: "outside" }));
    expect(mockReadMediaItemForDeletion.mock.calls.map(([, id]) => id)).not.toContain("moved");
    expect(mockSweepMediaReferencesBeforeDelete.mock.calls.flatMap(([, ids]) => [...ids])).not.toContain("moved");
    expect(mockDeleteCloudinaryMediaAsset).not.toHaveBeenCalledWith("church-1", "asset-moved");
    expect(mockRepairPersistedMediaRouteFolders).toHaveBeenCalledWith(db, new Set(["b"]), "outside", expect.any(Function));
    expect(mockFlushMediaLibraryDocToPouch.mock.calls.at(-1)?.[4]).toMatchObject({ list: expect.arrayContaining([expect.objectContaining({ id: "moved", folderId: "outside" })]) });
    expect(mockFlushMediaLibraryDocToPouch.mock.calls.at(-1)?.[1]).toContainEqual(expect.objectContaining({ id: "moved", folderId: "outside" }));
    expect(mockGetTransfer(bId).files ?? []).not.toContainEqual(expect.objectContaining({ id: "moved" }));
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it("keeps a folder when a new member appears during deletion and retries that member", async () => {
    const { result, persisted } = mountFolderQueue();
    const heldProviderDelete = deferred<void>();
    mockDeleteCloudinaryMediaAsset.mockReturnValueOnce(heldProviderDelete.promise);

    await act(async () => { await result.current.handleDeleteFolderSubtree("a"); });
    await waitFor(() => expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalledWith("church-1", "asset-a"));
    const lateMember = { ...persisted.list[0], id: "late-member", folderId: "a", publicId: "asset-late" };
    persisted.list.push(lateMember);

    await act(async () => { heldProviderDelete.resolve(); });
    const id = mockEnqueueMediaDeletion.mock.calls[0][0].id;
    await waitFor(() => expect(mockGetTransfer(id)).toMatchObject({
      status: "partial",
      actions: expect.arrayContaining([{ key: "retry-delete", label: "Retry deletion" }]),
    }));
    expect(persisted.folders).toContainEqual(expect.objectContaining({ id: "a" }));
    expect(persisted.list).toContainEqual(expect.objectContaining({ id: "late-member", folderId: "a" }));
    expect(mockGetTransfer(id)?.files).toContainEqual(expect.objectContaining({
      id: "late-member",
      status: "failed",
    }));

    await act(async () => { await mockTransferActionHandlers.get(`${id}:retry-delete`)?.(); });
    await waitFor(() => expect(mockGetTransfer(id)?.status).toBe("complete"));
    expect(persisted.list).not.toContainEqual(expect.objectContaining({ id: "late-member" }));
    expect(mockFlushMediaLibraryDocToPouch.mock.calls.at(-1)?.[2]).not.toContainEqual(
      expect.objectContaining({ id: "a" }),
    );
  });

  it.each(["delete", "keep"])("skips a removed folder after navigation for %s", async (mode) => {
    const { result, unmount, persisted } = mountFolderQueue();
    const read = deferred<void>();
    mockLoadMediaLibrary.mockImplementationOnce(async (db) => {
      await read.promise;
      return jest.requireActual("../../../utils/mediaDocUtils").loadMediaLibrary(db);
    });
    await act(async () => {
      if (mode === "delete") await result.current.handleDeleteFolderSubtree("b");
      else await result.current.handleDeleteFolderKeepContents("b");
    });
    const bRow = { ...makeBaseState().media.list[0], id: "orphan", folderId: "b" };
    persisted.list = [bRow];
    persisted.folders = persisted.folders.filter((folder) => folder.id !== "b");
    unmount();
    await act(async () => { read.resolve(); });
    const id = mockEnqueueMediaDeletion.mock.calls.at(-1)?.[0].id;
    await waitFor(() => expect(mockGetTransfer(id)?.phase.label).toBe("Folder already removed"));
    expect(persisted.list).toEqual([bRow]);
    expect(mockSweepMediaReferencesBeforeDelete).not.toHaveBeenCalled();
    expect(mockDeleteCloudinaryMediaAsset).not.toHaveBeenCalled();
    expect(mockFlushMediaLibraryDocToPouch).not.toHaveBeenCalled();
  });

  it("keeps persisted membership while merging newer UI edits during Keep Contents route repair", async () => {
    const { result, persisted } = mountFolderQueue();
    persisted.list = persisted.list.map((row) => row.id === "moved" ? { ...row, folderId: "outside" } : row);
    persisted.folders = persisted.folders.map((folder) => folder.id === "b" ? { ...folder, parentId: "outside" } : folder);
    const repair = deferred<unknown[]>();
    mockRepairPersistedMediaRouteFolders.mockReturnValueOnce(repair.promise);
    await act(async () => { await result.current.handleDeleteFolderKeepContents("b"); });
    await waitFor(() => expect(mockRepairPersistedMediaRouteFolders).toHaveBeenCalled());
    mockState = { ...mockState, media: {
      ...mockState.media,
      list: mockState.media.list.map((row: { id: string; name: string }) => row.id === "stays" ? { ...row, name: "New UI name" } : row),
    } };
    await act(async () => { repair.resolve([]); });
    const id = mockEnqueueMediaDeletion.mock.calls[0][0].id;
    await waitFor(() => expect(mockGetTransfer(id)?.status).toBe("complete"));
    expect(mockFlushMediaLibraryDocToPouch.mock.calls.at(-1)?.[1]).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "moved", folderId: "outside" }),
      expect.objectContaining({ id: "stays", folderId: "outside", name: "New UI name" }),
    ]));
    expect(mockSweepMediaReferencesBeforeDelete).not.toHaveBeenCalled();
    expect(mockDeleteCloudinaryMediaAsset).not.toHaveBeenCalled();
  });

  it.each(["delete", "keep"])("fails safely when the authoritative %s read fails", async (mode) => {
    const { result, unmount, db } = mountFolderQueue();
    db.allDocs.mockRejectedValueOnce(new Error("persisted membership unavailable"));
    await act(async () => {
      if (mode === "delete") await result.current.handleDeleteFolderSubtree("b");
      else await result.current.handleDeleteFolderKeepContents("b");
      unmount();
    });
    const id = mockEnqueueMediaDeletion.mock.calls[0][0].id;
    await waitFor(() => expect(mockGetTransfer(id)).toMatchObject({
      status: "failed",
      canCancel: false,
      blocksUnload: false,
      actions: expect.arrayContaining([{ key: "retry-delete", label: "Retry deletion" }]),
    }));
    expect(mockSweepMediaReferencesBeforeDelete).not.toHaveBeenCalled();
    expect(mockDeleteMediaItemAtRevisionFromPouch).not.toHaveBeenCalled();
    expect(mockDeleteCloudinaryMediaAsset).not.toHaveBeenCalled();
    expect(mockFlushMediaLibraryDocToPouch).not.toHaveBeenCalled();
    const retry = mockTransferActionHandlers.get(`${id}:retry-delete`);
    expect(retry).toBeDefined();
    await act(async () => { await retry?.(); });
    await waitFor(() => expect(mockGetTransfer(id)?.status).toBe("complete"));
    expect(db.allDocs.mock.calls.length).toBeGreaterThan(1);
    expect({ completedDurableStep: mode === "delete"
      ? mockDeleteMediaItemAtRevisionFromPouch.mock.calls.length > 0
      : mockRepairPersistedMediaRouteFolders.mock.calls.length > 0 && mockFlushMediaLibraryDocToPouch.mock.calls.length > 0,
    }).toEqual({ completedDurableStep: true });
  });

  it.each(["run", "cancel"])("removes old-session retry Activity at its queued %s boundary", async (boundary) => {
    const { result, unmount } = mountFolderQueue();
    mockDeleteMediaItemAtRevisionFromPouch.mockRejectedValueOnce(new Error("write failed"));
    await act(async () => { await result.current.handleDeleteFolderSubtree("b"); });
    const bId = mockEnqueueMediaDeletion.mock.calls[0][0].id;
    await waitFor(() => expect(mockGetTransfer(bId)?.actions).toContainEqual({ key: "retry-delete", label: "Retry deletion" }));
    await waitFor(() => expect(mockActiveMediaDeletion).toBeNull());
    const holdA = deferred<void>();
    mockDeleteCloudinaryMediaAsset.mockReturnValueOnce(holdA.promise);
    await act(async () => { await result.current.handleDeleteFolderSubtree("a"); });
    await waitFor(() => expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalledWith("church-1", "asset-a"));
    const retry = mockTransferActionHandlers.get(`${bId}:retry-delete`)!;
    await act(async () => { await retry(); });
    expect(mockGetTransfer(bId)?.status).toBe("queued");
    const attempts = mockDeleteMediaItemAtRevisionFromPouch.mock.calls.length;
    mockState = { ...mockState, allDocs: { ...mockState.allDocs, session: mockState.allDocs.session + 1 } };
    await act(async () => {
      if (boundary === "cancel") await mockTransferActionHandlers.get(`${bId}:cancel`)?.();
    });
    unmount();
    await act(async () => { holdA.resolve(); });
    await waitFor(() => expect(mockActiveMediaDeletion).toBeNull());
    expect(mockGetTransfer(bId)).toBeUndefined();
    expect(mockTransferActionHandlers.has(`${bId}:cancel`)).toBe(false);
    expect(mockTransferActionHandlers.has(`${bId}:retry-delete`)).toBe(false);
    await act(async () => { await retry(); });
    expect(mockDeleteMediaItemAtRevisionFromPouch).toHaveBeenCalledTimes(attempts);
    expect(mockEnqueueMediaDeletion).toHaveBeenCalledTimes(3);
  });

  it("retires a queued Keep Contents retry when its church session changes", async () => {
    const { result, unmount } = mountFolderQueue();
    mockRepairPersistedMediaRouteFolders.mockRejectedValueOnce(new Error("route write failed"));
    await act(async () => { await result.current.handleDeleteFolderKeepContents("b"); });
    const bId = mockEnqueueMediaDeletion.mock.calls[0][0].id;
    await waitFor(() => expect(mockGetTransfer(bId)?.actions).toContainEqual({ key: "retry-delete", label: "Retry deletion" }));
    await waitFor(() => expect(mockActiveMediaDeletion).toBeNull());

    const holdA = deferred<void>();
    mockDeleteCloudinaryMediaAsset.mockReturnValueOnce(holdA.promise);
    await act(async () => { await result.current.handleDeleteFolderSubtree("a"); });
    await waitFor(() => expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalledWith("church-1", "asset-a"));
    const retry = mockTransferActionHandlers.get(`${bId}:retry-delete`)!;
    await act(async () => { await retry(); });
    expect(mockGetTransfer(bId)?.status).toBe("queued");

    mockState = { ...mockState, allDocs: { ...mockState.allDocs, session: mockState.allDocs.session + 1 } };
    unmount();
    await act(async () => { holdA.resolve(); });
    await waitFor(() => expect(mockActiveMediaDeletion).toBeNull());
    expect(mockGetTransfer(bId)).toBeUndefined();
    expect(mockTransferActionHandlers.has(`${bId}:retry-delete`)).toBe(false);
    expect(mockRepairPersistedMediaRouteFolders).toHaveBeenCalledTimes(1);
    expect(mockFlushMediaLibraryDocToPouch).not.toHaveBeenCalled();
  });

  it.each(["delete", "keep"])("rejects %s accurately without the Activity provider", async (mode) => {
    mockActivityAvailable = false;
    const { result, unmount } = mountFolderQueue();
    let accepted;
    await act(async () => {
      accepted = mode === "delete"
        ? await result.current.handleDeleteFolderSubtree("b")
        : await result.current.handleDeleteFolderKeepContents("b");
    });
    unmount();
    expect(accepted).toBe(false);
    expect(mockShowToast).toHaveBeenCalledWith("Activity service is unavailable. Reopen the controller and try again.", "error");
    expect(mockRegisterTransferAction).not.toHaveBeenCalled();
    expect(mockEnqueueMediaDeletion).not.toHaveBeenCalled();
    expect(mockLoadMediaLibrary).not.toHaveBeenCalled();
  });

  it.each(["delete", "keep"])("cleans up rejected %s handoffs and retains duplicate-folder feedback", async (mode) => {
    const { result, unmount } = mountFolderQueue();
    mockEnqueueMediaDeletion.mockReturnValueOnce(null);
    let accepted;
    await act(async () => {
      accepted = mode === "delete"
        ? await result.current.handleDeleteFolderSubtree("b")
        : await result.current.handleDeleteFolderKeepContents("b");
    });
    unmount();
    expect(accepted).toBe(false);
    expect(mockShowToast).toHaveBeenCalledWith("This folder already has a deletion queued or running.", "error");
    expect(mockTransferActionHandlers.size).toBe(0);
    expect(mockTransfers.size).toBe(0);
    expect(mockLoadMediaLibrary).not.toHaveBeenCalled();
  });

  it.each(["delete", "keep"])("stops queued %s after the church session changes during the authoritative read", async (mode) => {
    const { result, unmount } = mountFolderQueue();
    const read = deferred<void>();
    mockLoadMediaLibrary.mockImplementationOnce(async (db) => {
      await read.promise;
      return jest.requireActual("../../../utils/mediaDocUtils").loadMediaLibrary(db);
    });
    await act(async () => {
      if (mode === "delete") await result.current.handleDeleteFolderSubtree("b");
      else await result.current.handleDeleteFolderKeepContents("b");
    });
    const id = mockEnqueueMediaDeletion.mock.calls[0][0].id;
    mockState = { ...mockState, allDocs: { ...mockState.allDocs, session: mockState.allDocs.session + 1 } };
    unmount();
    await act(async () => { read.resolve(); });
    await waitFor(() => expect(mockActiveMediaDeletion).toBeNull());
    expect(mockGetTransfer(id)).toBeUndefined();
    expect(mockTransferActionHandlers.has(`${id}:cancel`)).toBe(false);
    expect(mockSweepMediaReferencesBeforeDelete).not.toHaveBeenCalled();
    expect(mockDeleteMediaItemAtRevisionFromPouch).not.toHaveBeenCalled();
    expect(mockRepairPersistedMediaRouteFolders).not.toHaveBeenCalled();
    expect(mockFlushMediaLibraryDocToPouch).not.toHaveBeenCalled();
  });

  it("rechecks persisted membership after upload cleanup and keeps an item moved out during the wait", async () => {
    const { result, persisted, db } = mountFolderQueue();
    const uploadCleanup = deferred<void>();
    const upload = claimMediaUpload("moved")!;
    const cancelUpload = jest.fn(() => uploadCleanup.promise.then(() => upload.release()));
    upload.setCancel(cancelUpload);

    await act(async () => { await result.current.handleDeleteFolderSubtree("b"); });
    await waitFor(() => expect(cancelUpload).toHaveBeenCalled());
    persisted.list = persisted.list.map((row) => row.id === "moved" ? { ...row, folderId: "outside" } : row);

    await act(async () => { uploadCleanup.resolve(); });
    const id = mockEnqueueMediaDeletion.mock.calls[0][0].id;
    await waitFor(() => expect(mockGetTransfer(id)?.status).toBe("complete"));
    expect(mockLoadMediaLibrary.mock.calls.filter(([database]) => database === db).length).toBeGreaterThan(1);
    expect(mockReadMediaItemForDeletion.mock.calls.map(([, mediaId]) => mediaId)).not.toContain("moved");
    expect(mockSweepMediaReferencesBeforeDelete.mock.calls.flatMap(([, ids]) => [...ids])).not.toContain("moved");
    expect(mockDeleteCloudinaryMediaAsset).not.toHaveBeenCalledWith("church-1", "asset-moved");
    expect(persisted.list).toContainEqual(expect.objectContaining({ id: "moved", folderId: "outside" }));
    expect(mockGetTransfer(id)?.files).not.toContainEqual(expect.objectContaining({ id: "moved" }));
  });

  it("retires active deletion when the church session changes while waiting for an upload", async () => {
    const { result, unmount } = mountFolderQueue();
    const uploadCleanup = deferred<void>();
    const upload = claimMediaUpload("moved")!;
    upload.setCancel(() => uploadCleanup.promise.then(() => upload.release()));

    await act(async () => { await result.current.handleDeleteFolderSubtree("b"); });
    await waitFor(() => expect(mockActiveMediaDeletion?.target).toEqual({ kind: "folder", folderId: "b" }));
    mockState = { ...mockState, allDocs: { ...mockState.allDocs, session: mockState.allDocs.session + 1 } };
    unmount();
    await act(async () => { uploadCleanup.resolve(); });

    const id = mockEnqueueMediaDeletion.mock.calls[0][0].id;
    await waitFor(() => expect(mockActiveMediaDeletion).toBeNull());
    expect(mockGetTransfer(id)).toBeUndefined();
    expect(mockSweepMediaReferencesBeforeDelete).not.toHaveBeenCalled();
    expect(mockDeleteMediaItemAtRevisionFromPouch).not.toHaveBeenCalled();
    expect(mockRepairPersistedMediaRouteFolders).not.toHaveBeenCalled();
    expect(mockFlushMediaLibraryDocToPouch).not.toHaveBeenCalled();
  });

  it("stops Keep Contents after route repair if the church session retires", async () => {
    const { result, unmount } = mountFolderQueue();
    const routeRepair = deferred<unknown[]>();
    mockRepairPersistedMediaRouteFolders.mockReturnValueOnce(routeRepair.promise);
    await act(async () => { await result.current.handleDeleteFolderKeepContents("b"); });
    await waitFor(() => expect(mockRepairPersistedMediaRouteFolders).toHaveBeenCalled());
    mockState = { ...mockState, allDocs: { ...mockState.allDocs, session: mockState.allDocs.session + 1 } };
    unmount();
    await act(async () => { routeRepair.resolve([]); });

    const id = mockEnqueueMediaDeletion.mock.calls[0][0].id;
    await waitFor(() => expect(mockActiveMediaDeletion).toBeNull());
    expect(mockGetTransfer(id)).toBeUndefined();
    expect(mockFlushMediaLibraryDocToPouch).not.toHaveBeenCalled();
    expect(mockBroadcastRouteFolderDocs).not.toHaveBeenCalled();
  });

  it("restores the previous failure and executable recovery when a same-session queued retry is cancelled", async () => {
    const { result } = mountFolderQueue();
    mockDeleteMediaItemAtRevisionFromPouch.mockRejectedValueOnce(new Error("write failed"));
    await act(async () => { await result.current.handleDeleteFolderSubtree("b"); });
    const bId = mockEnqueueMediaDeletion.mock.calls[0][0].id;
    await waitFor(() => expect(mockGetTransfer(bId)?.status).toBe("partial"));
    await waitFor(() => expect(mockActiveMediaDeletion).toBeNull());
    const recovery = mockGetTransfer(bId);
    const holdA = deferred<void>();
    mockDeleteCloudinaryMediaAsset.mockReturnValueOnce(holdA.promise);
    await act(async () => { await result.current.handleDeleteFolderSubtree("a"); });
    await waitFor(() => expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalledWith("church-1", "asset-a"));
    await act(async () => { await mockTransferActionHandlers.get(`${bId}:retry-delete`)?.(); });
    expect(mockGetTransfer(bId)).toMatchObject({ status: "queued", canCancel: true, blocksUnload: true });
    await act(async () => { await mockTransferActionHandlers.get(`${bId}:cancel`)?.(); });
    expect(mockGetTransfer(bId)).toMatchObject({
      ...recovery,
      detail: expect.stringContaining("Retry cancelled; no additional cleanup work was started."),
      canCancel: false,
      blocksUnload: false,
    });
    await act(async () => { holdA.resolve(); });
    await waitFor(() => expect(mockActiveMediaDeletion).toBeNull());
    await act(async () => { await mockTransferActionHandlers.get(`${bId}:retry-delete`)?.(); });
    await waitFor(() => expect(mockGetTransfer(bId)?.status).toBe("complete"));
  });

  it("refreshes membership again when a deletion retry waits behind another folder", async () => {
    const { result, unmount, persisted } = mountFolderQueue();
    mockDeleteMediaItemAtRevisionFromPouch.mockRejectedValueOnce(new Error("write failed"));
    await act(async () => { await result.current.handleDeleteFolderSubtree("b"); });
    const bId = mockEnqueueMediaDeletion.mock.calls[0][0].id;
    await waitFor(() => expect(mockGetTransfer(bId)?.status).toBe("partial"));
    await waitFor(() => expect(mockActiveMediaDeletion).toBeNull());
    const holdA = deferred<void>();
    mockDeleteCloudinaryMediaAsset.mockReturnValueOnce(holdA.promise);
    await act(async () => { await result.current.handleDeleteFolderSubtree("a"); });
    await waitFor(() => expect(mockDeleteCloudinaryMediaAsset).toHaveBeenCalledWith("church-1", "asset-a"));
    await act(async () => { await mockTransferActionHandlers.get(`${bId}:retry-delete`)?.(); });
    persisted.list = persisted.list.map((row) => row.id === "moved" ? { ...row, folderId: "outside" } : row);
    const sweeps = mockSweepMediaReferencesBeforeDelete.mock.calls.length;
    unmount();
    await act(async () => { holdA.resolve(); });
    await waitFor(() => expect(mockGetTransfer(bId)?.status).toBe("complete"));
    expect(mockSweepMediaReferencesBeforeDelete).toHaveBeenCalledTimes(sweeps);
    expect(mockDeleteCloudinaryMediaAsset).not.toHaveBeenCalledWith("church-1", "asset-moved");
    expect(persisted.list).toContainEqual(expect.objectContaining({ id: "moved", folderId: "outside" }));
    expect(mockGetTransfer(bId)?.files).not.toContainEqual(expect.objectContaining({ id: "moved" }));
  });

  it("keeps deletion recovery after upload cleanup succeeds but its fresh membership read fails", async () => {
    const { result } = mountFolderQueue();
    const upload = claimMediaUpload("moved")!;
    const retryCleanup = jest.fn().mockResolvedValue(undefined);
    upload.setCancel(() => upload.release());
    upload.failCleanup(new Error("upload cleanup failed"), retryCleanup);
    await act(async () => { await result.current.handleDeleteFolderSubtree("b"); });
    const id = mockEnqueueMediaDeletion.mock.calls[0][0].id;
    await waitFor(() => expect(mockGetTransfer(id)?.actions).toContainEqual({ key: "retry-cleanup", label: "Retry cleanup" }));
    await waitFor(() => expect(mockActiveMediaDeletion).toBeNull());
    mockLoadMediaLibrary.mockRejectedValueOnce(new Error("membership read failed"));
    await act(async () => { await mockTransferActionHandlers.get(`${id}:retry-cleanup`)?.(); });
    await waitFor(() => expect(mockGetTransfer(id)).toMatchObject({
      status: "failed",
      actions: expect.arrayContaining([{ key: "retry-delete", label: "Retry deletion" }]),
    }));
    expect(retryCleanup).toHaveBeenCalledTimes(1);
    expect(mockDeleteMediaItemAtRevisionFromPouch).not.toHaveBeenCalled();
    await waitFor(() => expect(mockActiveMediaDeletion).toBeNull());
    await act(async () => { await mockTransferActionHandlers.get(`${id}:retry-delete`)?.(); });
    await waitFor(() => expect(mockGetTransfer(id)?.status).toBe("complete"));
    expect(retryCleanup).toHaveBeenCalledTimes(1);
  });

  it("sends media-library videos with the custom-item non-looping default", async () => {
    mockState = makeBaseState({ presentation: fromLegacyPresentationShape({ isProjectorTransmitting: true }) });
    const clip = { ...mockState.media.list[0], type: "video", format: "mp4", background: "https://cdn.example/once.mp4", duration: 40 };
    mockState.media.list = [clip];
    mockSelectedMediaIds = new Set(["media-1"]);
    mockSelectedMedia = { ...clip, source: "cloudinary" as const };
    await renderMedia();
    await clickMediaLibraryRouteAction(/Send to projector/i);
    expect(mockDispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: "presentation/updateProjector",
      payload: expect.objectContaining({ type: "free", videoPlayback: expect.objectContaining({ loop: false, positionSeconds: 0 }) }),
    }));
  });

  it("preserves the original video and metadata when replacement validation fails", async () => {
    const media = {
      ...makeBaseState().media.list[0],
      type: "video",
      localVideoFile: {
        id: "linked-video-1",
        ownerDeviceId: "device-1",
        storageMode: "linked",
        contentHash: "a".repeat(64),
        contentRevision: "a".repeat(64),
        fileName: "sermon.mp4",
        contentType: "video/mp4",
        storagePolicy: "local-only",
      },
    } as any;
    mockState.media.list = [media];
    mockSelectedMedia = media;
    mockSelectedMediaIds = new Set([media.id]);
    const deleteLocalAsset = jest.fn().mockResolvedValue(true);
    const relinkLocalVideoFile = jest.fn().mockResolvedValue({
      assetId: "linked-video-candidate",
      workspaceId: "church-1",
      kind: "video",
      storageMode: "linked",
      size: 100,
      contentHash: "b".repeat(64),
      fileName: "replacement.mp4",
      contentType: "video/mp4",
      url: "worshipsync-media://asset/linked-video-1?v=hash",
    });
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: { relinkLocalVideoFile, deleteLocalAsset },
    });
    globalFireDbInfo.churchId = "church-1";
    const validation = deferred<any>();
    const mediaImportSpy = jest
      .spyOn(localMediaImport, "createLocalMediaFromLinkedVideo")
      .mockReturnValue(validation.promise);

    try {
      await renderMedia();
      await userEvent.setup().click(
        screen.getByRole("button", { name: "test-relink-file" }),
      );
      expect(await screen.findByText(/validating replacement video/i)).toHaveAttribute("role", "status");
      await act(async () => { validation.reject(new Error("The selected video cannot be played.")); });

      await waitFor(() => expect(mockShowToast).toHaveBeenCalledWith("The selected video cannot be played.", "error"));
      expect(screen.queryByText(/validating replacement video/i)).not.toBeInTheDocument();
      expect(deleteLocalAsset).not.toHaveBeenCalledWith("linked-video-1");
      expect(mockState.media.list).toEqual([media]);
      expect(mockDispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "media/updateMediaItemFields" }));
      expect(relinkLocalVideoFile).toHaveBeenCalledWith("linked-video-1");
      expect(mockShowToast).toHaveBeenCalledWith(
        "The selected video cannot be played.",
        "error",
      );
    } finally {
      mediaImportSpy.mockRestore();
      delete (window as any).electronAPI;
    }
  });

  it("does not add a selected linked video to the church activated while it is being checked", async () => {
    let selected!: (value: { assetId: string } | undefined) => void;
    const linkSelectedLocalVideoFile = jest.fn(() => new Promise((resolve) => { selected = resolve; }));
    const deleteLocalAsset = jest.fn(async () => true);
    Object.defineProperty(window, "electronAPI", { configurable: true, value: { linkSelectedLocalVideoFile, deleteLocalAsset } });
    const create = jest.spyOn(localMediaImport, "createLocalMediaFromLinkedVideo");
    globalFireDbInfo.churchId = "church-1";
    try {
      await renderMedia();
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "Add media" }));
      await user.click(screen.getByRole("menuitem", { name: "Add files" }));
      expect(mockOpenModal).toHaveBeenCalled();
      await user.click(screen.getByRole("button", { name: "test-link-selected-video" }));
      expect(screen.getByText(/checking video file/i)).toHaveAttribute("role", "status");
      globalFireDbInfo.churchId = "church-2";
      await act(async () => { selected({ assetId: "unadopted-native-selection" }); });
      await waitFor(() => expect(deleteLocalAsset).toHaveBeenCalledWith("unadopted-native-selection"));
      expect(screen.queryByText(/checking video file/i)).not.toBeInTheDocument();
      expect(create).not.toHaveBeenCalled();
      expect(mockDispatch).not.toHaveBeenCalledWith(expect.objectContaining({ payload: expect.objectContaining({ id: "unadopted-native-selection" }) }));
    } finally {
      create.mockRestore(); globalFireDbInfo.churchId = "church-1";
      delete (window as { electronAPI?: unknown }).electronAPI;
    }
  });

  it("finishes a confirmed linked-video operation against its original library after route unmount", async () => {
    let selected!: (value: any) => void;
    const asset = {
      assetId: "linked-video-after-unmount",
      kind: "video",
      storageMode: "linked",
      fileName: "sermon.mp4",
      contentType: "video/mp4",
      size: 100,
      contentHash: "a".repeat(64),
      createdAt: "2026-11-17T12:00:00.000Z",
      updatedAt: "2026-11-17T12:00:00.000Z",
      url: "worshipsync-media://asset/linked-video-after-unmount",
    };
    const media = {
      ...makeBaseState().media.list[0],
      id: asset.assetId,
      publicId: asset.assetId,
      name: "sermon.mp4",
      type: "video",
      localVideoFile: {
        id: asset.assetId,
        ownerDeviceId: "device-1",
        ownerLabel: "Booth PC",
        fileName: asset.fileName,
        contentType: asset.contentType,
        storagePolicy: "local-only",
        storageMode: "linked",
      },
    } as any;
    const persistence = deferred<{ ok: true }>();
    const linkSelectedLocalVideoFile = jest.fn(() => new Promise((resolve) => { selected = resolve; }));
    const deleteLocalAsset = jest.fn(async () => true);
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: { linkSelectedLocalVideoFile, deleteLocalAsset },
    });
    const mediaImportSpy = jest.spyOn(localMediaImport, "createLocalMediaFromLinkedVideo")
      .mockResolvedValue(media);
    mockLoadMediaLibrary.mockResolvedValue({ list: [media], folders: [] });
    mockFlushMediaLibraryDocToPouch.mockReturnValueOnce(persistence.promise);
    const originalDb = { name: "church-1" } as unknown as PouchDB.Database;
    mockDispatch.mockImplementation((action: any) => {
      if (action?.type === "media/addItemToMediaList") {
        mockState = { ...mockState, media: { ...mockState.media, list: [...mockState.media.list, action.payload] } };
      }
      return action;
    });
    globalFireDbInfo.churchId = "church-1";
    try {
      const { view } = await renderMedia({ dbOverride: originalDb as unknown as Record<string, unknown> });
      setGlobalContentDatabase(originalDb, { databaseKey: "link-unmount", churchId: "church-1" });
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "Add media" }));
      await user.click(screen.getByRole("menuitem", { name: "Add files" }));
      await user.click(screen.getByRole("button", { name: "test-link-selected-video" }));
      view.unmount();

      await act(async () => { selected(asset); });
      await waitFor(() => expect(mockFlushMediaLibraryDocToPouch).toHaveBeenCalledWith(
        originalDb,
        expect.arrayContaining([expect.objectContaining({ id: asset.assetId })]),
        expect.any(Array),
        expect.any(Function),
        expect.any(Object),
        expect.objectContaining({ canPersist: expect.any(Function) }),
      ));
      await act(async () => { persistence.resolve({ ok: true }); });

      await waitFor(() => expect(mockLoadMediaLibrary).toHaveBeenCalledWith(originalDb));
      expect(deleteLocalAsset).not.toHaveBeenCalled();
      expect(mockShowToast).not.toHaveBeenCalledWith(expect.anything(), "success");
    } finally {
      setGlobalContentDatabase(undefined);
      globalFireDbInfo.churchId = "church-1";
      mockDispatch.mockReset();
      mediaImportSpy.mockRestore();
      delete (window as { electronAPI?: unknown }).electronAPI;
    }
  });

  it("shows linking progress through validation and confirmed Media Library persistence from Add files", async () => {
    let selected!: (value: any) => void;
    const asset = {
      assetId: "linked-video-progress",
      kind: "video",
      fileName: "sermon.mp4",
      contentType: "video/mp4",
      size: 100,
      width: 1920,
      height: 1080,
      createdAt: "2026-11-17T12:00:00.000Z",
      updatedAt: "2026-11-17T12:00:00.000Z",
      url: "worshipsync-media://asset/linked-video-progress",
    };
    const media = {
      ...makeBaseState().media.list[0],
      id: asset.assetId,
      publicId: asset.assetId,
      name: "sermon.mp4",
      type: "video",
      localVideoFile: {
        id: asset.assetId,
        ownerDeviceId: "device-1",
        ownerLabel: "Booth PC",
        fileName: asset.fileName,
        contentType: asset.contentType,
        storagePolicy: "local-only",
      },
    } as any;
    const validation = deferred<typeof media>();
    const persistence = deferred<{ ok: true }>();
    const linkSelectedLocalVideoFile = jest.fn(() => new Promise((resolve) => { selected = resolve; }));
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: { linkSelectedLocalVideoFile, deleteLocalAsset: jest.fn(async () => true) },
    });
    const mediaImportSpy = jest.spyOn(localMediaImport, "createLocalMediaFromLinkedVideo")
      .mockReturnValue(validation.promise as never);
    mockFlushMediaLibraryDocToPouch.mockReturnValueOnce(persistence.promise);
    const originalDb = { name: "church-1" } as unknown as PouchDB.Database;
    mockDispatch.mockImplementation((action: any) => {
      if (action?.type === "media/addItemToMediaList") {
        mockState = { ...mockState, media: { ...mockState.media, list: [...mockState.media.list, action.payload] } };
      }
      return action;
    });
    globalFireDbInfo.churchId = "church-1";
    try {
      await renderMedia({ dbOverride: originalDb as unknown as Record<string, unknown> });
      setGlobalContentDatabase(originalDb, { databaseKey: "link-progress", churchId: "church-1" });
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "Add media" }));
      await user.click(screen.getByRole("menuitem", { name: "Add files" }));
      await user.click(screen.getByRole("button", { name: "test-link-selected-video" }));
      expect(linkSelectedLocalVideoFile).toHaveBeenCalledWith("church-1", expect.any(File));
      await act(async () => { selected(asset); });
      expect(await screen.findByText(/validating playback/i)).toHaveAttribute("aria-busy", "true");

      await act(async () => { validation.resolve(media); });
      expect(await screen.findByText(/completing media library registration/i)).toHaveAttribute("aria-busy", "true");
      expect(mockFlushMediaLibraryDocToPouch).toHaveBeenCalledWith(
        originalDb,
        expect.arrayContaining([expect.objectContaining({ id: asset.assetId })]),
        expect.any(Array),
        expect.any(Function),
        expect.objectContaining({ list: expect.any(Array), folders: expect.any(Array) }),
        expect.objectContaining({ canPersist: expect.any(Function) }),
      );
      await act(async () => { persistence.resolve({ ok: true }); });
      await waitFor(() => expect(mockShowToast).toHaveBeenCalledWith("Video added to the Media Library.", "success"));
      expect(screen.queryByText(/completing media library registration/i)).not.toBeInTheDocument();
    } finally {
      setGlobalContentDatabase(undefined);
      globalFireDbInfo.churchId = "church-1";
      mockDispatch.mockReset();
      mediaImportSpy.mockRestore();
      delete (window as { electronAPI?: unknown }).electronAPI;
    }
  });

});
