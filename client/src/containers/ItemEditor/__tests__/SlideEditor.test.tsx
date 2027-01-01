import type { ReactNode } from "react";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import SlideEditor from "../SlideEditor";
import * as authApi from "../../../api/auth";
import { broadcastItemUpdate } from "../../../store/store";
import userEvent from "@testing-library/user-event";
import { ToastContext } from "../../../context/toastContext";
import { PresentationControllerModeProvider } from "../../../context/presentationControllerMode";
import { ControllerInfoContext } from "../../../context/controllerInfo";
import { GlobalInfoContext } from "../../../context/globalInfo";
import { setActiveContentDatabase } from "../../../store/deferredItemMutations";
import {
  createMockControllerContext,
  createMockGlobalContext,
  createMockPouchDB,
} from "../../../test/mocks";
import { VideoInputMediaWriteOutcomeUnknownError } from "../../../hooks/useLocalVideoInputThumbnailPersistence";

const mockDispatch = jest.fn();
let mockState: any;
let mockActiveControllerType = "presentation";
let mockUseRealPanels = false;
let mockLocalVideoInputPickerProps: Record<string, any> | undefined;
const mockPersistVideoInputMediaPatch = jest.fn().mockResolvedValue(undefined);
const mockSaveVideoInputThumbnail = jest.fn().mockResolvedValue("Saved.");
const mockRemoveVideoInputThumbnail = jest.fn().mockResolvedValue(undefined);

const mockSetIsLyricsEditorOpen = jest.fn((value: boolean) => ({
  type: "item/setIsLyricsEditorOpen",
  payload: value,
}));
const mockUpdateSlides = jest.fn((payload: any) => ({
  type: "item/updateSlides",
  payload,
}));
const mockUpdateBoxes = jest.fn((payload: any) => ({
  type: "item/updateBoxes",
  payload,
}));
const mockUpdateArrangements = jest.fn((payload: any) => ({
  type: "item/updateArrangements",
  payload,
}));
const mockApplyOwnedContentMutation = jest.fn((payload: any) => ({
  type: "item/applyOwnedContentMutation",
  payload,
}));
const mockDiscardPendingRemoteItem = jest.fn(() => ({
  type: "item/discardPendingRemoteItem",
}));
const mockApplyPendingRemoteItem = jest.fn(() => ({
  type: "item/applyPendingRemoteItem",
}));
const mockSetShouldShowItemEditor = jest.fn((value: boolean) => ({
  type: "preferences/setShouldShowItemEditor",
  payload: value,
}));
let mockShowToast = jest.fn<any, any[]>(() => "toast-1");
let mockRemoveToast = jest.fn();

const mockFormatFree = jest.fn((item: any) => item);
const mockFormatBible = jest.fn((item: any) => item);
const mockFormatSong = jest.fn((item: any) => item);

const createDeferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};

jest.mock("../../../hooks", () => ({
  useDispatch: () => mockDispatch,
  useSelector: (selector: (state: unknown) => unknown) => selector(mockState),
  useCurrentItem: () => mockState.undoable.present.item,
}));

jest.mock("react-redux", () => ({
  ...jest.requireActual("react-redux"),
  useStore: () => ({ getState: () => mockState }),
}));

jest.mock("../../../context/activeController", () => ({
  useActiveControllerProfile: () => ({
    id: "presentation",
    name: "Presentation",
    type: mockActiveControllerType,
    outlineScope: "presentation",
  }),
}));

jest.mock("../../../store/itemSlice", () => ({
  setHasPendingUpdate: (payload: boolean) => ({ type: "item/setHasPendingUpdate", payload }),
  setSelectedBox: jest.fn((value: number) => ({
    type: "item/setSelectedBox",
    payload: value,
  })),
  setSelectedSlide: jest.fn((value: number) => ({
    type: "item/setSelectedSlide",
    payload: value,
  })),
  setIsLyricsEditorOpen: (value: boolean) => mockSetIsLyricsEditorOpen(value),
  setSongMetadata: jest.fn((payload: unknown) => ({
    type: "item/setSongMetadata",
    payload,
  })),
  setSongLinks: jest.fn((payload: unknown) => ({
    type: "item/setSongLinks",
    payload,
  })),
  applyPersistedSongAudio: jest.fn((payload: unknown) => ({
    type: "item/applyPersistedSongAudio",
    payload,
  })),
  updateArrangements: (payload: any) => mockUpdateArrangements(payload),
  updateSlides: (payload: any) => mockUpdateSlides(payload),
  applyOwnedContentMutation: (payload: any) =>
    mockApplyOwnedContentMutation(payload),
  setName: jest.fn((payload: any) => ({ type: "item/setName", payload })),
  updateBoxes: (payload: any) => mockUpdateBoxes(payload),
  discardPendingRemoteItem: () => mockDiscardPendingRemoteItem(),
  applyPendingRemoteItem: () => mockApplyPendingRemoteItem(),
  retryItemSave: () => ({ type: "item/retryItemSave" }),
  setRestoreFocusToBox: jest.fn((payload: any) => ({
    type: "item/setRestoreFocusToBox",
    payload,
  })),
}));

// SlideEditor imports runtime `broadcastItemUpdate` from store. Loading the real
// store against the partial itemSlice mock above fails (`itemSlice.actions`).
jest.mock("../../../store/store", () => ({
  broadcastItemUpdate: jest.fn(),
}));

jest.mock("../../../store/allDocsSlice", () => ({
  applyItemDocumentChange: jest.fn((payload: unknown) => ({
    type: "allDocs/applyItemDocumentChange",
    payload,
  })),
}));

jest.mock("../../../store/preferencesSlice", () => ({
  setShouldShowItemEditor: (value: boolean) => mockSetShouldShowItemEditor(value),
  setFocusMediaId: (value: string) => ({ type: "preferences/setFocusMediaId", payload: value }),
  setIsMediaExpanded: (value: boolean) => ({ type: "preferences/setIsMediaExpanded", payload: value }),
  setRequestOpenMediaPanel: (value: boolean) => ({ type: "preferences/setRequestOpenMediaPanel", payload: value }),
}));

jest.mock("../../../store/mediaSlice", () => ({
  addItemToMediaList: jest.fn((payload: unknown) => ({
    type: "media/addItemToMediaList",
    payload,
  })),
  updateMediaItemFields: jest.fn((payload: unknown) => ({
    type: "media/updateMediaItemFields",
    payload,
  })),
}));

jest.mock("../../../utils/authStorage", () => ({
  getOrCreateDeviceId: () => "device-1",
}));

jest.mock("../../../utils/deviceInfo", () => ({
  getTrustedDeviceLabel: () => "Booth PC",
}));

jest.mock("../../../utils/localVideoInput", () => {
  const actual = jest.requireActual("../../../utils/localVideoInput");
  return {
    ...actual,
    buildLocalVideoInputPresentation: jest.fn((source: any) => ({
      sourceId: source.sourceId,
      deviceLabel: source.label,
      ownerDeviceId: "device-1",
      ownerLabel: "Booth PC",
      captureKind: source.captureKind,
      fit: source.fit,
      audioEnabled: source.audioEnabled,
    })),
  };
});

jest.mock("../../../components/SongAudioPlayer/SongAudioPlayer", () => ({
  __esModule: true,
  default: () => <div data-testid="song-audio-player" />,
}));

jest.mock("../../../utils/overflow", () => ({
  formatBible: (item: any) => mockFormatBible(item),
  formatFree: (item: any) => mockFormatFree(item),
  formatSong: (item: any) => mockFormatSong(item),
}));

jest.mock("../../../components/ErrorBoundary/ErrorBoundary", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const displayWindowCapture: {
  className: string | undefined;
  showBorder: boolean | undefined;
  onChange: ((info: any) => void) | null;
  videoPlayback: unknown;
  localVideoInput: unknown;
  canCaptureLocalVideo: boolean | undefined;
  selectedBox: number | undefined;
  selectBox: ((index: number) => void) | undefined;
} = {
  className: undefined,
  showBorder: undefined,
  onChange: null,
  videoPlayback: undefined,
  localVideoInput: undefined,
  canCaptureLocalVideo: undefined,
  selectedBox: undefined,
  selectBox: undefined,
};

jest.mock("../../../components/DisplayWindow/DisplayWindow", () => ({
  __esModule: true,
  default: (props: {
    className?: string;
    disabled?: boolean;
    showBorder?: boolean;
    onChange?: (info: any) => void;
    videoPlayback?: unknown;
    localVideoInput?: unknown;
    canCaptureLocalVideo?: boolean;
    selectedBox?: number;
    selectBox?: (index: number) => void;
  }) => {
    displayWindowCapture.selectedBox = props.selectedBox;
    displayWindowCapture.selectBox = props.selectBox;
    displayWindowCapture.className = props.className;
    displayWindowCapture.showBorder = props.showBorder;
    if (props.onChange) displayWindowCapture.onChange = props.onChange;
    displayWindowCapture.videoPlayback = props.videoPlayback;
    displayWindowCapture.localVideoInput = props.localVideoInput;
    displayWindowCapture.canCaptureLocalVideo = props.canCaptureLocalVideo;
    return (
      <div
        data-testid="display-window"
        data-class-name={props.className}
        data-disabled={props.disabled ? "true" : "false"}
        data-has-video-playback={props.videoPlayback ? "true" : "false"}
        data-has-local-video={props.localVideoInput ? "true" : "false"}
        data-can-capture={props.canCaptureLocalVideo ? "true" : "false"}
      />
    );
  },
}));

jest.mock("../../../components/SectionTextEditor/SectionTextEditor", () => ({
  __esModule: true,
  default: (props: { disabled?: boolean; sectionName: string; value: string; onChange: (v: string, cursor?: number) => void }) => {
    if (mockUseRealPanels) {
      const Actual = jest.requireActual("../../../components/SectionTextEditor/SectionTextEditor").default;
      return <Actual {...props} />;
    }
    return (
      <div data-testid="section-text-editor" data-disabled={props.disabled ? "true" : "false"}>
        <span>{props.sectionName}</span><span>{props.value}</span>
        <button type="button" onClick={() => props.onChange("Updated section text", 3)} disabled={props.disabled}>trigger-section-change</button>
      </div>
    );
  },
}));

jest.mock("../../../components/SlideBoxes/SlideBoxes", () => ({
  __esModule: true,
  default: (props: any) => {
    if (mockUseRealPanels) {
      const Actual = jest.requireActual("../../../components/SlideBoxes/SlideBoxes").default;
      return <Actual {...props} />;
    }
    return <div data-testid="slide-boxes" />;
  },
}));

jest.mock("../../../components/LocalVideoInputDetails/LocalVideoInputDetails", () => ({
  __esModule: true,
  default: ({
    source,
    canEdit,
    onEdit,
  }: {
    source: { label: string };
    canEdit: boolean;
    onEdit?: () => void;
  }) => (
    <div data-testid="local-video-input-details">
      <span>{source.label}</span>
      {canEdit ? (
        <button type="button" onClick={onEdit}>
          Edit
        </button>
      ) : null}
    </div>
  ),
}));

jest.mock("../../../components/LocalVideoInputPicker/LocalVideoInputPicker", () => ({
  __esModule: true,
  default: (props: Record<string, any>) => {
    mockLocalVideoInputPickerProps = props;
    return <div data-testid="local-video-input-picker" />;
  },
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
      removeOptimisticVideoInputMediaRow: jest.fn(),
      saveVideoInputThumbnail: (...args: unknown[]) =>
        mockSaveVideoInputThumbnail(...args),
      removeVideoInputThumbnail: (...args: unknown[]) =>
        mockRemoveVideoInputThumbnail(...args),
    }),
  };
});

jest.mock("../BibleItemActions", () => ({
  __esModule: true,
  default: () => <div data-testid="bible-actions" />,
}));

const makeBaseState = (overrides: Partial<any> = {}) => {
  const base = {
    undoable: {
      present: {
        item: {
          _id: "default-item",
          contentOwner: {
            scopeId: "test-church/test-db",
            databaseKey: "test-db",
            churchId: "test-church",
          },
          name: "Sample Item",
          type: "free",
          arrangements: [],
          selectedArrangement: 0,
          selectedSlide: 0,
          selectedBox: 1,
          slides: [
            {
              id: "s1",
              type: "Media",
              name: "Section 1A",
              boxes: [
                { width: 100, height: 100, words: "BG", x: 0, y: 0 },
                { width: 100, height: 100, words: "Hello", x: 0, y: 0 },
              ],
            },
          ],
          formattedSections: [{ sectionNum: 1, words: "Hello", slideSpan: 1 }],
          songLinks: [],
          songAudio: undefined,
          isLoading: false,
          isSectionLoading: false,
        },
        preferences: {
          shouldShowItemEditor: true,
          toolbarSection: "settings",
        },
        itemLists: {
          currentLists: [],
          selectedIdByScope: {},
          scope: "presentation",
          selectedList: null,
        },
      },
    },
    presentation: {
      outputs: {},
    },
    timers: {
      timers: [],
    },
    media: {
      list: [],
    },
  };
  return {
    ...base,
    ...overrides,
    media: {
      ...base.media,
      ...((overrides as any).media || {}),
    },
    presentation: {
      ...base.presentation,
      ...((overrides as any).presentation || {}),
      outputs: {
        ...base.presentation.outputs,
        ...((overrides as any).presentation?.outputs || {}),
      },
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
        preferences: {
          ...base.undoable.present.preferences,
          ...((overrides as any).undoable?.present?.preferences || {}),
        },
      },
    },
  };
};

const makeStateWithItem = (item: Partial<any>) =>
  makeBaseState({ undoable: { present: { item } } });

const makeOnChangePayload = (overrides: Partial<{
  index: number;
  value: string;
  box: Record<string, unknown>;
  cursorPosition: number;
  lastKeyPressed: string | null;
  commitMode: "typing" | "flush" | "immediate";
}> = {}) => {
  const box = {
    width: 100,
    height: 100,
    words: "text",
    x: 0,
    y: 0,
    excludeFromOverflow: false,
    ...overrides.box,
  };
  return {
    index: 1,
    value: "Hello",
    box,
    cursorPosition: 5,
    lastKeyPressed: null as string | null,
    commitMode: "typing" as const,
    ...overrides,
  };
};

const invokeDisplayOnChange = (payload: ReturnType<typeof makeOnChangePayload>) => {
  if (!displayWindowCapture.onChange) throw new Error("DisplayWindow onChange was not captured");
  act(() => {
    displayWindowCapture.onChange!(payload);
  });
};

const renderWithToastContext = () =>
  render(
    <ToastContext.Provider
      value={{
        showToast: mockShowToast,
        updateToast: jest.fn(),
        removeToast: mockRemoveToast,
      }}
    >
      <SlideEditor access="full" />
    </ToastContext.Provider>
  );

const renderWithControllerContexts = () =>
  render(
    <ControllerInfoContext.Provider
      value={createMockControllerContext({ db: createMockPouchDB() }) as never}
    >
      <GlobalInfoContext.Provider
        value={createMockGlobalContext({ access: "full", churchId: "church-1" }) as never}
      >
        <SlideEditor access="full" />
      </GlobalInfoContext.Provider>
    </ControllerInfoContext.Provider>,
  );

describe("SlideEditor", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.localStorage.removeItem("worshipsync_local_video_inputs");
    mockDispatch.mockImplementation((action: any) =>
      action?.type === "item/applyOwnedContentMutation"
        ? { unwrap: async () => true }
        : undefined,
    );
    mockActiveControllerType = "presentation";
    mockUseRealPanels = false;
    mockLocalVideoInputPickerProps = undefined;
    mockPersistVideoInputMediaPatch.mockClear();
    mockPersistVideoInputMediaPatch.mockResolvedValue(undefined);
    mockSaveVideoInputThumbnail.mockClear();
    mockSaveVideoInputThumbnail.mockResolvedValue("Saved.");
    mockRemoveVideoInputThumbnail.mockClear();
    mockRemoveVideoInputThumbnail.mockResolvedValue(undefined);
    displayWindowCapture.className = undefined;
    displayWindowCapture.showBorder = undefined;
    displayWindowCapture.onChange = null;
    displayWindowCapture.videoPlayback = undefined;
    displayWindowCapture.localVideoInput = undefined;
    displayWindowCapture.canCaptureLocalVideo = undefined;
    mockState = makeBaseState();
    mockShowToast = jest.fn<any, any[]>(() => "toast-1");
    mockRemoveToast = jest.fn();
  });

  afterEach(() => {
    setActiveContentDatabase(null);
    jest.restoreAllMocks();
  });

  it("switches panels, keeps the view across slides, and resets it for each item", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<SlideEditor access="full" />);
    expect(screen.getByRole("button", { name: "Text" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("group", { name: "Slide editor view" })).toHaveClass("bg-gray-900", "p-0.5", "w-full");
    expect(screen.getByRole("button", { name: "Text" })).toHaveClass("bg-cyan-600", "flex-1");
    expect(screen.getByRole("button", { name: "Boxes" })).toHaveClass("flex-1");
    expect(screen.getByTestId("section-text-editor")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Boxes" }));
    expect(screen.getByTestId("slide-boxes")).toBeVisible();
    expect(screen.getByTestId("section-text-editor")).not.toBeVisible();
    mockState.undoable.present.item.slides.push({ ...mockState.undoable.present.item.slides[0], id: "s2" });
    mockState.undoable.present.item.selectedSlide = 1;
    rerender(<SlideEditor access="full" />);
    expect(screen.getByRole("button", { name: "Boxes" })).toHaveAttribute("aria-pressed", "true");
    mockState.undoable.present.item._id = "another-item";
    rerender(<SlideEditor access="full" />);
    expect(screen.getByRole("button", { name: "Text" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("section-text-editor")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Boxes" }));
    await user.click(screen.getByRole("button", { name: "Text" }));
    expect(screen.getByTestId("section-text-editor")).toBeVisible();
  });

  it("uses the section name in the mobile toggle without repeating the heading", () => {
    mockUseRealPanels = true;
    render(
      <ControllerInfoContext.Provider value={createMockControllerContext({ isMobile: true }) as never}>
        <SlideEditor access="full" />
      </ControllerInfoContext.Provider>,
    );
    expect(screen.getByRole("button", { name: "Section 1" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText("Section 1", { selector: "p" })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /Section Text/ })).toBeVisible();
  });

  it("keeps a text draft mounted and shares box selection with the display", async () => {
    mockUseRealPanels = true;
    mockState.undoable.present.item.slides[0].boxes[0].id = "background";
    mockState.undoable.present.item.slides[0].boxes[1].id = "text";
    const user = userEvent.setup();
    const { rerender } = render(<SlideEditor access="full" />);
    const text = screen.getByRole("textbox", { name: /Section Text/ });
    fireEvent.change(text, { target: { value: "A pending draft" } });
    await user.click(screen.getByRole("button", { name: "Boxes" }));
    expect(text).not.toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "BG" }));
    expect(mockDispatch).toHaveBeenCalledWith({ type: "item/setSelectedBox", payload: 0 });
    mockState.undoable.present.item.selectedBox = 0;
    rerender(<SlideEditor access="full" />);
    expect(displayWindowCapture.selectedBox).toBe(0);
    expect(screen.getByRole("button", { name: "BG" })).toHaveAttribute("aria-pressed", "true");
    act(() => displayWindowCapture.selectBox?.(1));
    expect(mockDispatch).toHaveBeenCalledWith({ type: "item/setSelectedBox", payload: 1 });
    mockState.undoable.present.item.selectedBox = 1;
    rerender(<SlideEditor access="full" />);
    expect(screen.getByRole("button", { name: "Hello" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Text" }));
    expect(text).toBeVisible();
    expect(text).toHaveValue("A pending draft");
    expect(mockApplyOwnedContentMutation).toHaveBeenCalledWith(expect.objectContaining({ mutation: expect.objectContaining({ kind: "sectionTextDraft", value: "A pending draft" }) }));
  });

  it.each(["song", "church", "unmount"])("keeps a deferred MP3 upload on its original database after %s changes", async (transition) => {
    const ownerA = {
      scopeId: "church-a/account-a/content-db-a",
      databaseKey: "content-db-a",
      churchId: "church-a",
      accountId: "account-a",
    };
    const ownerB = {
      scopeId: "church-b/account-a/content-db-b",
      databaseKey: "content-db-b",
      churchId: "church-b",
      accountId: "account-a",
    };
    const original = {
      ...makeBaseState().undoable.present.item,
      _id: "song-A",
      type: "song",
      _rev: "1-original",
      contentOwner: ownerA,
    };
    mockState = makeStateWithItem(original);
    const dbA = createMockPouchDB({
      get: jest.fn(async (id: string) => {
        if (id === original._id) return original;
        throw Object.assign(new Error(`missing ${id}`), { status: 404, name: "not_found" });
      }),
      put: jest.fn().mockResolvedValue({ rev: "2-audio" }),
    });
    const dbAPut = dbA.put as unknown as jest.Mock;
    const dbB = createMockPouchDB();
    setActiveContentDatabase(ownerA, dbA as never);
    let resolveUpload!: (value: Awaited<ReturnType<typeof authApi.uploadSongAudio>>) => void;
    const upload = new Promise<Awaited<ReturnType<typeof authApi.uploadSongAudio>>>((resolve) => { resolveUpload = resolve; });
    const uploadMock = jest.spyOn(authApi, "uploadSongAudio").mockReturnValue(upload);
    const cleanupMock = jest.spyOn(authApi, "deleteSongAudioWithRetry").mockResolvedValue(undefined as never);
    const view = (churchId: string, db: typeof dbA) => (
      <ControllerInfoContext.Provider value={createMockControllerContext({ db }) as never}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({ churchId, access: "full" }) as never}>
          <SlideEditor access="full" />
        </GlobalInfoContext.Provider>
      </ControllerInfoContext.Provider>
    );
    const { rerender, unmount } = render(view("church-a", dbA));
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Song details" }));
    await user.click(screen.getByRole("button", { name: "Edit details" }));
    await user.upload(screen.getByLabelText("Choose MP3"), new File(["mp3"], "reference.mp3", { type: "audio/mpeg" }));
    expect(screen.getByLabelText("Choose MP3")).toBeDisabled();
    expect(uploadMock).toHaveBeenCalledWith(expect.objectContaining({ churchId: "church-a", songId: "song-A" }));
    if (transition === "unmount") unmount();
    if (transition === "song") {
      mockState = makeStateWithItem({ ...original, _id: "song-B" });
      rerender(view("church-a", dbA));
    }
    if (transition === "church") {
      setActiveContentDatabase(ownerB, dbB as never);
      rerender(view("church-b", dbB));
    }
    mockDispatch.mockClear();
    await act(async () => {
      resolveUpload({ id: "audio", key: "churches/church-a/songs/song-A/audio.mp3", contentType: "audio/mpeg", fileName: "reference.mp3", sizeBytes: 3, uploadedAt: "2026-10-14T00:00:00Z" });
    });
    expect(dbA.get).toHaveBeenCalledWith("song-A");
    expect(dbAPut).toHaveBeenCalledTimes(transition === "church" ? 0 : 1);
    expect(dbAPut.mock.calls[0]?.[0]).toEqual(
      transition === "church"
        ? undefined
        : expect.objectContaining({ _id: "song-A", name: original.name, _rev: "1-original" }),
    );
    expect(cleanupMock).toHaveBeenCalledTimes(transition === "church" ? 1 : 0);
    expect(cleanupMock.mock.calls[0]?.[0]).toEqual(
      transition === "church"
        ? expect.objectContaining({ churchId: "church-a", songId: "song-A" })
        : undefined,
    );
    expect(dbB.get).not.toHaveBeenCalled();
    expect(dbB.put).not.toHaveBeenCalled();
    expect(mockDispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "item/applyPersistedSongAudio" }));
    const publicationCount = transition === "song" ? 1 : 0;
    expect(broadcastItemUpdate).toHaveBeenCalledTimes(publicationCount);
    uploadMock.mockRestore();
    cleanupMock.mockRestore();
  });

  it("uses the larger present preview without an outer gray border", () => {
    render(<SlideEditor access="full" presentationMode="present" />);

    expect(displayWindowCapture.className).toContain("lg:max-h-[36vh]");
    expect(displayWindowCapture.className).toContain("max-lg:max-h-[30vh]");
    expect(displayWindowCapture.showBorder).toBeUndefined();
  });

  it("keeps the edit preview free of an outer gray border", () => {
    render(<SlideEditor access="full" />);

    expect(displayWindowCapture.className).toContain("lg:max-h-[42vh]");
    expect(displayWindowCapture.showBorder).toBeUndefined();
  });

  it.each([
    ["timer", "hh:mm:ss"],
    ["countdown", "Countdown To"],
  ] as const)(
    "shows the %s time input with playback controls in Present mode",
    (timerType, inputLabel) => {
      mockState = makeBaseState({
        undoable: {
          present: {
            item: {
              _id: "timer-1",
              type: "timer",
              slides: [
                {
                  id: "timer-slide",
                  type: "Media",
                  name: "Timer",
                  boxes: [
                    { width: 100, height: 100, words: "BG", x: 0, y: 0 },
                    { width: 100, height: 100, words: "00:00", x: 0, y: 0 },
                  ],
                },
              ],
            },
          },
        },
        timers: {
          timers: [
            {
              id: "timer-1",
              timerType,
              duration: 300,
              countdownTime: "19:30",
              status: "stopped",
              showMinutesOnly: false,
            },
          ],
        },
      });

      render(
        <GlobalInfoContext.Provider
          value={{ access: "full", hostId: "host-1" } as any}
        >
          <SlideEditor access="full" presentationMode="present" />
        </GlobalInfoContext.Provider>,
      );

      expect(screen.getByRole("combobox", { name: inputLabel })).toBeInTheDocument();
      expect(screen.getByTitle("Play")).toBeInTheDocument();
      expect(screen.getByTitle("Pause")).toBeInTheDocument();
      expect(screen.getByTitle("Stop")).toBeInTheDocument();
      expect(screen.getByTitle("Reset")).toBeInTheDocument();
      expect(screen.queryByText("Full timer")).not.toBeInTheDocument();
      expect(screen.queryByText("Minutes only")).not.toBeInTheDocument();
    },
  );

  it("keeps the full timer settings in Edit mode", () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            _id: "timer-1",
            type: "timer",
            slides: [
              {
                id: "timer-slide",
                type: "Media",
                name: "Timer",
                boxes: [
                  { width: 100, height: 100, words: "BG", x: 0, y: 0 },
                  { width: 100, height: 100, words: "00:00", x: 0, y: 0 },
                ],
              },
            ],
          },
        },
        timers: {
          timers: [
            {
              id: "timer-1",
              timerType: "timer",
              duration: 300,
              countdownTime: "19:30",
              status: "stopped",
              showMinutesOnly: false,
            },
          ],
        },
      },
    });

    render(
      <GlobalInfoContext.Provider
        value={{ access: "full", hostId: "host-1" } as any}
      >
        <SlideEditor access="full" presentationMode="edit" />
      </GlobalInfoContext.Provider>,
    );

    expect(screen.getByRole("combobox", { name: "hh:mm:ss" })).toBeInTheDocument();
    expect(screen.getByText("Full timer:")).toBeInTheDocument();
    expect(screen.getByText("Minutes only:")).toBeInTheDocument();
  });

  it("uses a preview-only Present skeleton with Present sizing while loading", () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: { isLoading: true },
        },
      },
    });

    render(<SlideEditor access="full" presentationMode="present" />);

    expect(screen.getByTestId("slide-editor-skeleton")).toBeInTheDocument();
    expect(screen.queryByTestId("slide-editor-skeleton-text-column")).not.toBeInTheDocument();
    const preview = screen.getByTestId("slide-editor-skeleton-preview");
    expect(preview.className).toContain("lg:max-h-[36vh]");
    expect(preview.className).toContain("max-lg:max-h-[30vh]");
  });

  it("keeps the Edit skeleton text column and Edit sizing while loading", () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: { isLoading: true },
        },
      },
    });

    render(<SlideEditor access="full" presentationMode="edit" />);

    expect(screen.getByTestId("slide-editor-skeleton")).toBeInTheDocument();
    expect(screen.getByTestId("slide-editor-skeleton-text-column")).toBeInTheDocument();
    const preview = screen.getByTestId("slide-editor-skeleton-preview");
    expect(preview.className).toContain("lg:max-h-[42vh]");
    expect(preview.className).toContain("max-lg:max-h-[30vh]");
  });

  it("renders empty state when no slide is selected", () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            slides: [],
          },
        },
      },
    });

    render(<SlideEditor access="full" />);
    expect(screen.getByText("No slide selected")).toBeInTheDocument();
  });

  it("shows a video input banner on the editor preview", () => {
    window.localStorage.setItem("worshipsync_local_video_inputs", JSON.stringify([
      { sourceId: "local_video_1", deviceId: "camera-device-1", deviceLabel: "Booth camera" },
    ]));
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            slides: [
              {
                id: "s1",
                type: "Section",
                name: "Section 1",
                mediaSource: {
                  kind: "local-video-input",
                  sourceId: "local_video_1",
                  label: "Booth camera",
                },
                boxes: [
                  { width: 100, height: 100, words: "", x: 0, y: 0 },
                  { width: 100, height: 100, words: "Hello", x: 0, y: 0 },
                ],
              },
            ],
          },
        },
      },
    });

    render(<SlideEditor access="full" />);
    expect(
      screen.getByLabelText("Video input: Booth camera"),
    ).toBeInTheDocument();
  });

  it("lets an auxiliary controller relink a video input in present mode", () => {
    mockActiveControllerType = "aux-presentation";
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            slides: [
              {
                id: "s1",
                type: "Section",
                name: "Window share",
                mediaSource: {
                  kind: "local-video-input",
                  sourceId: "local_video_1",
                  label: "Window share",
                  captureKind: "window",
                },
                boxes: [
                  { width: 100, height: 100, words: "", x: 0, y: 0 },
                ],
              },
            ],
          },
        },
      },
    });

    render(<SlideEditor access="full" presentationMode="present" />);

    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
  });

  it("lets the main Presentation controller relink a video input in present mode", () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            slides: [
              {
                id: "s1",
                type: "Section",
                name: "Window share",
                mediaSource: {
                  kind: "local-video-input",
                  sourceId: "local_video_1",
                  label: "Window share",
                  captureKind: "window",
                },
                boxes: [
                  { width: 100, height: 100, words: "", x: 0, y: 0 },
                ],
              },
            ],
          },
        },
      },
    });

    render(<SlideEditor access="full" presentationMode="present" />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByTestId("local-video-input-picker")).toBeInTheDocument();
  });

  it("keeps a relink operation attached to the slide where the operator opened the picker", async () => {
    const sourceA = {
      kind: "local-video-input" as const,
      sourceId: "local-video-a",
      label: "Camera A",
    };
    const sourceB = {
      kind: "local-video-input" as const,
      sourceId: "local-video-b",
      label: "Camera B",
    };
    const slideA = {
      id: "slide-a",
      type: "Section" as const,
      name: "Camera A",
      mediaSource: sourceA,
      boxes: [{ width: 100, height: 100, words: "", x: 0, y: 0 }],
    };
    const slideB = {
      id: "slide-b",
      type: "Section" as const,
      name: "Camera B",
      mediaSource: sourceB,
      boxes: [{ width: 100, height: 100, words: "", x: 0, y: 0 }],
    };
    mockState = makeBaseState({
      media: {
        list: [
          { id: "local_input_local-video-a", name: "Camera A", type: "video", localVideoInput: sourceA },
          { id: "local_input_local-video-b", name: "Camera B", type: "video", localVideoInput: sourceB },
        ],
        folders: [],
      },
      undoable: {
        present: {
          item: { selectedSlide: 0, slides: [slideA, slideB] },
        },
      },
    });

    render(<SlideEditor access="full" presentationMode="present" />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const linkTargetCallback = mockLocalVideoInputPickerProps?.onLinked;

    mockState = {
      ...mockState,
      undoable: {
        ...mockState.undoable,
        present: {
          ...mockState.undoable.present,
          item: { ...mockState.undoable.present.item, selectedSlide: 1 },
        },
      },
    };
    await act(async () => {
      await linkTargetCallback({ ...sourceA, label: "Relinked camera" });
    });

    expect(mockPersistVideoInputMediaPatch).toHaveBeenCalledWith(
      "local_input_local-video-a",
      sourceA.sourceId,
      expect.objectContaining({ name: "Relinked camera" }),
      false,
    );
    expect(mockUpdateSlides).toHaveBeenCalledWith(expect.objectContaining({
      slides: [
        expect.objectContaining({ id: "slide-a", mediaSource: expect.objectContaining({ label: "Relinked camera" }) }),
        expect.objectContaining({ id: "slide-b", mediaSource: sourceB }),
      ],
    }));
  });

  it("rejects a relink when the active item changes while the picker is open", async () => {
    const source = {
      kind: "local-video-input" as const,
      sourceId: "local-video-a",
      label: "Camera A",
    };
    const slide = {
      id: "slide-a",
      type: "Section" as const,
      name: "Camera A",
      mediaSource: source,
      boxes: [{ width: 100, height: 100, words: "", x: 0, y: 0 }],
    };
    mockState = makeBaseState({
      media: {
        list: [{ id: "local_input_local-video-a", name: "Camera A", type: "video", localVideoInput: source }],
        folders: [],
      },
      undoable: {
        present: {
          item: { selectedSlide: 0, slides: [slide] },
        },
      },
    });

    render(<SlideEditor access="full" presentationMode="present" />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const linkTargetCallback = mockLocalVideoInputPickerProps?.onLinked;
    const originalItem = mockState.undoable.present.item;
    mockState = {
      ...mockState,
      undoable: {
        ...mockState.undoable,
        present: {
          ...mockState.undoable.present,
          item: { ...originalItem, _id: "different-active-item" },
        },
      },
    };

    if (!linkTargetCallback) throw new Error("The relink picker callback was not rendered.");
    await expect(linkTargetCallback({ ...source, label: "Relinked camera" })).rejects.toThrow(
      "The active item changed while the video input was opening.",
    );
    expect(mockPersistVideoInputMediaPatch).not.toHaveBeenCalled();
  });

  it("waits for Media before updating a relinked slide and exposes thumbnail controls", async () => {
    const source = {
      kind: "local-video-input" as const,
      sourceId: "local_video_1",
      label: "Booth camera",
    };
    const mediaId = "local_input_local_video_1";
    mockState = makeBaseState({
      media: {
        list: [
          {
            id: mediaId,
            name: "Original camera name",
            createdAt: "created-before-relink",
            updatedAt: "updated-before-relink",
            format: "live",
            height: 1080,
            width: 1920,
            publicId: mediaId,
            type: "video",
            background: "local-video-input://local_video_1",
            thumbnail: "https://images.example.com/original.jpg",
            localImage: {
              id: "existing-image",
              ownerDeviceId: "device-owner",
              ownerLabel: "Owner",
              fileName: "original.jpg",
              contentType: "image/jpeg",
              storagePolicy: "local-only",
            },
            folderId: "existing-folder",
            localVideoInput: source,
            customField: "preserved",
          },
        ],
        folders: [{ id: "existing-folder", name: "Existing", parentId: null }],
      },
      undoable: {
        present: {
          item: {
            slides: [
              {
                id: "s1",
                type: "Section",
                name: "Booth camera",
                mediaSource: source,
                boxes: [{ width: 100, height: 100, words: "", x: 0, y: 0 }],
              },
            ],
          },
        },
      },
    });
    const frame = {
      blob: new Blob(["new frame"], { type: "image/webp" }),
      width: 640,
      height: 360,
    };
    mockSaveVideoInputThumbnail
      .mockRejectedValueOnce(
        new VideoInputMediaWriteOutcomeUnknownError(
          "The thumbnail could not be saved to Media. Try again.",
        ),
      )
      .mockResolvedValueOnce("Thumbnail saved.");

    render(<SlideEditor access="full" presentationMode="present" />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    expect(mockLocalVideoInputPickerProps?.hasThumbnail).toBe(true);
    expect(mockLocalVideoInputPickerProps?.onSaveThumbnail).toEqual(
      expect.any(Function),
    );
    expect(mockLocalVideoInputPickerProps?.onRemoveThumbnail).toEqual(
      expect.any(Function),
    );
    await act(async () => {
      await expect(
        mockLocalVideoInputPickerProps?.onLinked(
          { ...source, label: "Relinked camera" },
          frame,
        ),
      ).rejects.toBeInstanceOf(VideoInputMediaWriteOutcomeUnknownError);
    });

    expect(mockUpdateSlides).not.toHaveBeenCalled();
    expect(mockUpdateArrangements).not.toHaveBeenCalled();
    expect(mockLocalVideoInputPickerProps?.open).toBe(true);

    await act(async () => {
      await mockLocalVideoInputPickerProps?.onLinked(
        { ...source, label: "Relinked camera" },
        frame,
      );
    });

    expect(mockPersistVideoInputMediaPatch).not.toHaveBeenCalled();
    expect(mockSaveVideoInputThumbnail).toHaveBeenCalledTimes(2);
    expect(mockSaveVideoInputThumbnail).toHaveBeenCalledWith(
      mediaId,
      frame,
      expect.objectContaining({
        mediaPatch: expect.objectContaining({
          name: "Relinked camera",
          localVideoInput: expect.objectContaining({
            sourceId: source.sourceId,
            label: "Relinked camera",
          }),
        }),
        allowCreate: false,
      }),
    );
    expect(mockDispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "media/updateMediaItemFields" }),
    );
    expect(mockDispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "media/addItemToMediaList" }),
    );
    expect(mockUpdateSlides).toHaveBeenCalledWith(expect.objectContaining({
      slides: [expect.objectContaining({
        mediaSource: expect.objectContaining({
          sourceId: source.sourceId,
          label: "Relinked camera",
        }),
      })],
      expectedOwner: expect.objectContaining({ itemId: "default-item" }),
    }));
  });

  it("applies the relink to the latest slides after another slide changes during Media save", async () => {
    const source = {
      kind: "local-video-input" as const,
      sourceId: "local_video_a",
      label: "Camera A",
    };
    const mediaId = "local_input_local_video_a";
    const slideA = {
      id: "slide-a",
      type: "Section" as const,
      name: "Camera A",
      mediaSource: source,
      boxes: [{ width: 100, height: 100, words: "", x: 0, y: 0 }],
    };
    const slideB = {
      id: "slide-b",
      type: "Section" as const,
      name: "Slide B",
      boxes: [],
    };
    mockState = makeBaseState({
      media: {
        list: [{ id: mediaId, name: "Camera A", type: "video", localVideoInput: source }],
        folders: [],
      },
      undoable: {
        present: {
          item: { selectedSlide: 0, slides: [slideA, slideB] },
        },
      },
    });
    const save = createDeferred<string>();
    mockSaveVideoInputThumbnail.mockReturnValueOnce(save.promise);
    const frame = {
      blob: new Blob(["frame"], { type: "image/webp" }),
      width: 640,
      height: 360,
    };

    render(<SlideEditor access="full" presentationMode="present" />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    let saving!: Promise<void>;
    act(() => {
      saving = mockLocalVideoInputPickerProps?.onLinked(
        { ...source, label: "Relinked camera" },
        frame,
      );
    });
    expect(mockSaveVideoInputThumbnail).toHaveBeenCalledTimes(1);
    expect(mockUpdateSlides).not.toHaveBeenCalled();

    const startItem = mockState.undoable.present.item;
    mockState = {
      ...mockState,
      undoable: {
        ...mockState.undoable,
        present: {
          ...mockState.undoable.present,
          item: {
            ...startItem,
            slides: [slideA, { ...slideB, name: "Edited while saving" }],
          },
        },
      },
    };

    await act(async () => {
      save.resolve("Thumbnail saved.");
      await saving;
    });

    const update = mockUpdateSlides.mock.calls[0][0];
    expect(update.slides).toEqual([
      expect.objectContaining({
        id: "slide-a",
        mediaSource: expect.objectContaining({
          sourceId: source.sourceId,
          label: "Relinked camera",
        }),
      }),
      expect.objectContaining({ id: "slide-b", name: "Edited while saving" }),
    ]);
    expect(update.expectedOwner).toEqual(
      expect.objectContaining({ itemId: "default-item" }),
    );
  });

  it.each(["active item", "target slide source"] as const)(
    "does not apply a pending relink after the %s changes",
    async (changedTarget) => {
      const source = {
        kind: "local-video-input" as const,
        sourceId: "local_video_a",
        label: "Camera A",
      };
      const mediaId = "local_input_local_video_a";
      const slideA = {
        id: "slide-a",
        type: "Section" as const,
        name: "Camera A",
        mediaSource: source,
        boxes: [{ width: 100, height: 100, words: "", x: 0, y: 0 }],
      };
      mockState = makeBaseState({
        media: {
          list: [{ id: mediaId, name: "Camera A", type: "video", localVideoInput: source }],
          folders: [],
        },
        undoable: {
          present: {
            item: { selectedSlide: 0, slides: [slideA] },
          },
        },
      });
      const save = createDeferred<string>();
      mockSaveVideoInputThumbnail.mockReturnValueOnce(save.promise);
      const frame = {
        blob: new Blob(["frame"], { type: "image/webp" }),
        width: 640,
        height: 360,
      };

      render(<SlideEditor access="full" presentationMode="present" />);
      fireEvent.click(screen.getByRole("button", { name: "Edit" }));
      let saving!: Promise<void>;
      act(() => {
        saving = mockLocalVideoInputPickerProps?.onLinked(
          { ...source, label: "Relinked camera" },
          frame,
        );
      });

      const startItem = mockState.undoable.present.item;
      const changedItem = changedTarget === "active item"
        ? { ...startItem, _id: "different-active-item" }
        : {
            ...startItem,
            slides: [{
              ...slideA,
              mediaSource: { ...source, deviceId: "different-camera" },
            }],
          };
      mockState = {
        ...mockState,
        undoable: {
          ...mockState.undoable,
          present: {
            ...mockState.undoable.present,
            item: changedItem,
          },
        },
      };
      await act(async () => {
        save.resolve("Thumbnail saved.");
        await expect(saving).rejects.toThrow(
          changedTarget === "active item"
            ? "The active item changed"
            : "The target slide changed",
        );
      });

      expect(mockUpdateSlides).not.toHaveBeenCalled();
      expect(mockUpdateArrangements).not.toHaveBeenCalled();
    },
  );

  it("shows video input details left of the preview instead of section text", () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            slides: [
              {
                id: "s1",
                type: "Section",
                name: "Booth camera",
                mediaSource: {
                  kind: "local-video-input",
                  sourceId: "local_video_1",
                  label: "Booth camera",
                  fit: "cover",
                },
                boxes: [
                  { width: 100, height: 100, words: "", x: 0, y: 0 },
                  { width: 100, height: 100, words: "", x: 0, y: 0 },
                ],
              },
            ],
          },
        },
      },
    });

    render(<SlideEditor access="full" />);
    expect(screen.getByTestId("local-video-input-details")).toBeInTheDocument();
    expect(screen.queryByTestId("section-text-editor")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
  });

  it("passes a capturable local video input into the editor preview", () => {
    window.localStorage.setItem("worshipsync_local_video_inputs", JSON.stringify([
      { sourceId: "local_video_1", deviceId: "camera-device-1", deviceLabel: "Booth camera" },
    ]));
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            slides: [
              {
                id: "s1",
                type: "Section",
                name: "Booth camera",
                mediaSource: {
                  kind: "local-video-input",
                  sourceId: "local_video_1",
                  label: "Booth camera",
                  fit: "contain",
                },
                boxes: [
                  { width: 100, height: 100, words: "", x: 0, y: 0 },
                  { width: 100, height: 100, words: "", x: 0, y: 0 },
                ],
              },
            ],
          },
        },
      },
    });

    render(<SlideEditor access="full" />);
    expect(screen.getByTestId("display-window")).toHaveAttribute(
      "data-has-local-video",
      "true",
    );
    expect(screen.getByTestId("display-window")).toHaveAttribute(
      "data-can-capture",
      "true",
    );
    expect(displayWindowCapture.localVideoInput).toEqual(
      expect.objectContaining({
        sourceId: "local_video_1",
        deviceLabel: "Booth camera",
      }),
    );
  });

  it("passes the live video playback cue into the editor preview", () => {
    const liveCue = {
      mediaKey: "remote:video-1",
      positionSeconds: 4,
      paused: false,
      atServerMs: 1_000_000,
      generation: 9,
      applySeek: false,
    };
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            slides: [
              {
                id: "s1",
                type: "Media",
                name: "Verse 1",
                boxes: [
                  {
                    width: 100,
                    height: 100,
                    words: "",
                    x: 0,
                    y: 0,
                    background: "https://cdn.example/loop.mp4",
                    mediaInfo: {
                      type: "video",
                      id: "video-1",
                      background: "https://cdn.example/loop.mp4",
                      placeholderImage: "https://cdn.example/poster.jpg",
                    },
                  },
                  { width: 100, height: 100, words: "Hello", x: 0, y: 0 },
                ],
              },
            ],
          },
        },
      },
      presentation: {
        outputs: {
          projector: {
            isTransmitting: true,
            info: {
              slide: {
                id: "s1",
                type: "Media",
                name: "Verse 1",
                boxes: [
                  {
                    width: 100,
                    height: 100,
                    words: "",
                    x: 0,
                    y: 0,
                    background: "https://cdn.example/loop.mp4",
                    mediaInfo: {
                      type: "video",
                      id: "video-1",
                      background: "https://cdn.example/loop.mp4",
                    },
                  },
                ],
              },
              videoPlayback: liveCue,
            },
          },
        },
      },
    });

    render(<SlideEditor access="full" />);

    expect(screen.getByTestId("display-window")).toHaveAttribute(
      "data-has-video-playback",
      "true",
    );
    expect(displayWindowCapture.videoPlayback).toEqual(liveCue);
  });

  it("leaves non-live editor video preview locally controlled", () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            slides: [
              {
                id: "s1",
                type: "Media",
                name: "Verse 1",
                boxes: [
                  {
                    width: 100,
                    height: 100,
                    words: "",
                    x: 0,
                    y: 0,
                    background: "https://cdn.example/loop.mp4",
                    mediaInfo: {
                      type: "video",
                      id: "video-1",
                      background: "https://cdn.example/loop.mp4",
                    },
                  },
                  { width: 100, height: 100, words: "Hello", x: 0, y: 0 },
                ],
              },
            ],
          },
        },
      },
      presentation: {
        outputs: {
          projector: {
            isTransmitting: true,
            info: {
              slide: {
                id: "other-slide",
                type: "Media",
                name: "Chorus",
                boxes: [
                  {
                    width: 100,
                    height: 100,
                    words: "",
                    x: 0,
                    y: 0,
                    mediaInfo: {
                      type: "video",
                      id: "video-1",
                      background: "https://cdn.example/loop.mp4",
                    },
                  },
                ],
              },
              videoPlayback: {
                mediaKey: "remote:video-1",
                positionSeconds: 4,
                paused: false,
                atServerMs: 1_000_000,
                generation: 9,
                applySeek: false,
              },
            },
          },
        },
      },
    });

    render(<SlideEditor access="full" />);

    expect(screen.getByTestId("display-window")).toHaveAttribute(
      "data-has-video-playback",
      "false",
    );
    expect(displayWindowCapture.videoPlayback).toBeUndefined();
  });

  it("does not use the obsolete toolbar section to open boxes", () => {
    mockState = makeBaseState({ undoable: { present: { preferences: { toolbarSection: "box-tools" } } } });
    render(<SlideEditor access="full" />);
    expect(screen.queryByTestId("slide-boxes")).not.toBeInTheDocument();
    expect(screen.getByTestId("section-text-editor")).toBeVisible();
  });

  it("dispatches edit-mode action when song Edit Lyrics is clicked", async () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            type: "song",
            arrangements: [{ name: "Default", slides: [], formattedLyrics: [] }],
          },
        },
      },
    });

    render(<SlideEditor access="full" />);
    fireEvent.click(screen.getByRole("button", { name: /edit lyrics/i }));

    await waitFor(() => {
      expect(mockSetIsLyricsEditorOpen).toHaveBeenCalledWith(true);
    });
    expect(mockDispatch).toHaveBeenCalledWith({
      type: "item/setIsLyricsEditorOpen",
      payload: true,
    });
  });

  it("shows Edit Lyrics and the continuous-mode toggle in Present mode", () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            type: "song",
            arrangements: [{ name: "Default", slides: [], formattedLyrics: [] }],
          },
        },
      },
    });
    window.localStorage.setItem("worshipsync_presentation_controller_mode", "present");

    render(
      <PresentationControllerModeProvider>
        <SlideEditor access="full" />
      </PresentationControllerModeProvider>,
    );

    expect(screen.getByRole("button", { name: /edit lyrics/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Collapse item editor" }));
    expect(mockSetShouldShowItemEditor).toHaveBeenCalledWith(false);
  });

  it("opens song details read-only and enters metadata editing intentionally", async () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            type: "song",
            arrangements: [{ name: "Default", slides: [], formattedLyrics: [] }],
          },
        },
      },
    });

    renderWithControllerContexts();
    fireEvent.click(screen.getByRole("button", { name: /song details/i }));

    expect(screen.getByRole("heading", { name: "Song details — Sample Item" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Song name:")).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Edit details" }));
    expect(screen.getByLabelText("Song name:")).toBeInTheDocument();
  });

  it("lets view-only users open Song details from Present mode", async () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            _id: "view-song",
            name: "View only song",
            type: "song",
            arrangements: [{ name: "Default", slides: [], formattedLyrics: [] }],
          },
        },
      },
    });
    const db = createMockPouchDB();
    render(
      <ControllerInfoContext.Provider value={createMockControllerContext({ db }) as never}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({ access: "view" }) as never}>
          <SlideEditor access="view" presentationMode="present" />
        </GlobalInfoContext.Provider>
      </ControllerInfoContext.Provider>,
    );

    await userEvent.setup().click(screen.getByRole("button", { name: "Song details" }));

    expect(screen.getByRole("heading", { name: "Song details — View only song" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit lyrics" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit details" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Song name/i)).not.toBeInTheDocument();
  });

  it("uses the controller lyrics editor from Song details and returns to the same arrangement", async () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            _id: "song-lyrics-return",
            name: "Living Hope",
            type: "song",
            selectedArrangement: 1,
            arrangements: [
              { name: "Default", slides: [], formattedLyrics: [] },
              { name: "Acoustic", slides: [], formattedLyrics: [] },
            ],
            isLyricsEditorOpen: false,
          },
        },
      },
    });
    const db = createMockPouchDB();
    const renderEditor = () => (
      <ControllerInfoContext.Provider value={createMockControllerContext({ db }) as never}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({ access: "full" }) as never}>
          <SlideEditor access="full" />
        </GlobalInfoContext.Provider>
      </ControllerInfoContext.Provider>
    );
    const view = render(renderEditor());
    await userEvent.setup().click(screen.getByRole("button", { name: "Song details" }));
    await userEvent.setup().click(screen.getByRole("button", { name: "Edit lyrics" }));

    await waitFor(() => expect(mockSetIsLyricsEditorOpen).toHaveBeenCalledWith(true));
    expect(screen.queryByRole("heading", { name: "Song details — Living Hope" })).not.toBeInTheDocument();
    expect(mockDispatch).toHaveBeenCalledWith({
      type: "item/setIsLyricsEditorOpen",
      payload: true,
    });

    mockState.undoable.present.item.isLyricsEditorOpen = true;
    view.rerender(renderEditor());
    mockState.undoable.present.item.isLyricsEditorOpen = false;
    view.rerender(renderEditor());

    expect(await screen.findByRole("heading", { name: "Song details — Living Hope" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /Arrangement/ })).toHaveTextContent("Acoustic");
  });

  it("closes controller item details after Redux accepts the updated name", async () => {
    mockState = makeBaseState({
      undoable: { present: { item: { _id: "item-1", name: "Sample Item", type: "free" } } },
    });
    mockDispatch.mockImplementation((action: any) => {
      if (action?.type === "item/setName") {
        mockState.undoable.present.item.name = action.payload.name;
      }
      return action;
    });

    renderWithControllerContexts();
    fireEvent.click(screen.getByRole("button", { name: "Item details" }));
    fireEvent.change(screen.getByLabelText(/Item name/i), {
      target: { value: "Updated item" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(mockDispatch).toHaveBeenCalledWith({
        type: "item/setName",
        payload: { name: "Updated item" },
      }),
    );
    expect(screen.queryByLabelText(/Item name/i)).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Updated item" })).toBeInTheDocument();
  });

  it("returns to read-only details after an accepted save and reopens with current state", async () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            _id: "song-1",
            name: "Living Hope",
            type: "song",
            selectedArrangement: 1,
            selectedSlide: 2,
            songMetadata: {
              source: "manual",
              trackName: "Living Hope",
              artistName: "Phil Wickham",
              importedAt: "2026-08-06T12:00:00.000Z",
            },
            arrangements: [
              { name: "Original", slides: [], formattedLyrics: [] },
              { name: "Acoustic", slides: [], formattedLyrics: [] },
            ],
          },
        },
      },
    });
    mockDispatch.mockImplementation((action: any) => {
      if (action?.type === "item/setName") {
        mockState.undoable.present.item.name = action.payload.name;
      }
      if (action?.type === "item/setSongMetadata") {
        mockState.undoable.present.item.songMetadata = action.payload;
      }
      return action;
    });

    const view = renderWithControllerContexts();
    fireEvent.click(screen.getByRole("button", { name: "Song details" }));
    expect(screen.getByRole("button", { name: "Edit details" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
    fireEvent.change(screen.getByLabelText(/Song name/i), {
      target: { value: "Living Hope (Acoustic)" },
    });
    fireEvent.change(screen.getByLabelText(/Artist/i), {
      target: { value: "Phil Wickham and team" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(mockDispatch).toHaveBeenCalledWith({
        type: "item/setName",
        payload: { name: "Living Hope (Acoustic)" },
      }),
    );
    view.rerender(
      <ControllerInfoContext.Provider
        value={createMockControllerContext({ db: createMockPouchDB() }) as never}
      >
        <GlobalInfoContext.Provider
          value={createMockGlobalContext({ access: "full", churchId: "church-1" }) as never}
        >
          <SlideEditor access="full" />
        </GlobalInfoContext.Provider>
      </ControllerInfoContext.Provider>,
    );
    expect(screen.queryByLabelText(/Song name/i)).not.toBeInTheDocument();
    expect(mockState.undoable.present.item).toEqual(
      expect.objectContaining({
        _id: "song-1",
        name: "Living Hope (Acoustic)",
        selectedArrangement: 1,
        selectedSlide: 2,
        songMetadata: expect.objectContaining({
          artistName: "Phil Wickham and team",
        }),
      }),
    );

    expect(screen.getByRole("heading", { name: "Song details — Living Hope (Acoustic)" })).toBeInTheDocument();
    expect(screen.getByText("Phil Wickham and team")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit details" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close drawer" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Song details" }));
    expect(await screen.findByRole("heading", { name: "Song details — Living Hope (Acoustic)" })).toBeInTheDocument();
    expect(screen.queryByLabelText(/Song name/i)).not.toBeInTheDocument();
  });

  it("keeps controller metadata editing open and preserves the draft after a failed save", async () => {
    mockState = makeBaseState({
      undoable: { present: { item: { _id: "song-1", name: "Living Hope", type: "song" } } },
    });

    renderWithControllerContexts();
    fireEvent.click(screen.getByRole("button", { name: "Song details" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
    fireEvent.change(screen.getByLabelText(/Song name/i), {
      target: { value: "Living Hope (Acoustic)" },
    });
    mockDispatch.mockImplementation(() => {
      throw new Error("The song library is not available. Try again.");
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The song library is not available. Try again.",
    );
    expect(screen.getByLabelText(/Song name/i)).toHaveValue(
      "Living Hope (Acoustic)",
    );
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("offers toast actions for remote updates outside lyrics edit mode", async () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            hasRemoteUpdate: true,
            hasPendingUpdate: true,
            isLyricsEditorOpen: false,
          },
        },
      },
    });

    renderWithToastContext();

    expect(mockShowToast).toHaveBeenCalled();

    const firstToastCall = mockShowToast.mock.calls[0]?.[0];
    expect(firstToastCall).toBeDefined();
    const { children: renderToastChildren } = firstToastCall as {
      children: (toastId: string) => ReactNode;
    };
    render(<>{renderToastChildren("toast-1")}</>);

    fireEvent.click(screen.getByRole("button", { name: "Use Their Changes" }));

    expect(mockApplyPendingRemoteItem).toHaveBeenCalled();
    expect(mockDispatch).toHaveBeenCalledWith({
      type: "item/applyPendingRemoteItem",
    });
    expect(mockRemoveToast).toHaveBeenCalledWith("toast-1");
  });

  it("waits for a confirmed saved-content overlap before prompting on a dirty Song v2 draft", () => {
    mockState = makeStateWithItem({
      type: "song",
      docType: "song-v2-root",
      hasRemoteUpdate: true,
      hasPendingUpdate: true,
      isLyricsEditorOpen: false,
      remoteUpdateReason: null,
    });

    renderWithToastContext();

    expect(mockShowToast).not.toHaveBeenCalled();
    expect(mockApplyPendingRemoteItem).not.toHaveBeenCalled();
  });

  it("keeps a dirty Song v2 draft actionable when a newer saved snapshot arrives", () => {
    mockState = makeStateWithItem({
      type: "song",
      docType: "song-v2-root",
      hasRemoteUpdate: true,
      hasPendingUpdate: true,
      isLyricsEditorOpen: false,
      remoteUpdateReason: "song-content-conflict",
      pendingRemoteItem: { _id: "default-item", type: "song", docType: "song-v2-root" },
    });

    renderWithToastContext();

    expect(mockShowToast).toHaveBeenCalledWith(expect.objectContaining({
      message: "Someone else updated this song.",
      persist: true,
      showCloseButton: false,
    }));
    const { children } = mockShowToast.mock.calls[0][0];
    render(<>{children("toast-1")}</>);

    fireEvent.click(screen.getByRole("button", { name: "Use Their Changes" }));

    expect(mockApplyPendingRemoteItem).toHaveBeenCalled();
    expect(mockRemoveToast).toHaveBeenCalledWith("toast-1");
  });

  it("shows a recoverable item-save error and retries the retained draft", () => {
    mockState = makeStateWithItem({
      hasPendingUpdate: true,
      itemPersistenceError: 7,
    });

    renderWithToastContext();

    expect(mockShowToast).toHaveBeenCalledWith(expect.objectContaining({
      message: "Couldn't save your changes. Your draft is still open.",
      variant: "error",
      persist: true,
    }));
    const { children } = mockShowToast.mock.calls[0][0];
    render(<>{children("toast-1")}</>);
    fireEvent.click(screen.getByRole("button", { name: "Retry save" }));

    expect(mockDispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "item/retryItemSave" }));
    expect(mockRemoveToast).toHaveBeenCalledWith("toast-1");
  });

  it("explains when a Song v2 recovery discard fails and keeps retry available", () => {
    mockState = makeStateWithItem({
      type: "song",
      docType: "song-v2-root",
      hasRemoteUpdate: true,
      hasPendingUpdate: false,
      isLyricsEditorOpen: false,
      remoteUpdateReason: "song-recovery-discard-failed",
      pendingRemoteItem: { _id: "default-item", type: "song", docType: "song-v2-root" },
    });

    renderWithToastContext();

    expect(mockShowToast).toHaveBeenCalledWith(expect.objectContaining({
      message: "We couldn't save that choice. Your song draft is still safe; try again.",
      variant: "error",
      persist: true,
    }));
    const { children } = mockShowToast.mock.calls[0][0];
    render(<>{children("toast-1")}</>);
    fireEvent.click(screen.getByRole("button", { name: "Use Their Changes" }));
    expect(mockApplyPendingRemoteItem).toHaveBeenCalled();
  });

  it("still shows the Song v2 migration decision for a dirty draft", () => {
    mockState = makeStateWithItem({
      type: "song",
      docType: "song",
      hasRemoteUpdate: true,
      hasPendingUpdate: true,
      isLyricsEditorOpen: false,
      remoteUpdateReason: "song-version-transition",
    });

    renderWithToastContext();

    expect(mockShowToast).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining("migrated while it was open"),
      persist: true,
    }));
  });

  it("applies a buffered remote update immediately when the item is not dirty", () => {
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            hasRemoteUpdate: true,
            hasPendingUpdate: false,
            isLyricsEditorOpen: false,
          },
        },
      },
    });

    renderWithToastContext();

    expect(mockApplyPendingRemoteItem).toHaveBeenCalled();
    expect(mockDispatch).toHaveBeenCalledWith({
      type: "item/applyPendingRemoteItem",
    });
    expect(mockShowToast).not.toHaveBeenCalled();
  });

  it("keeps a valid saved song editable when historical branches exist", () => {
    const slide = {
      id: "song-slide",
      type: "Verse",
      name: "Verse 1",
      boxes: [
        { id: "box-0", width: 100, height: 100, words: "" },
        { id: "box-1", width: 100, height: 100, words: "Saved lyrics" },
      ],
    };
    mockState = makeStateWithItem({
      type: "song",
      arrangements: [{
        id: "arr-1",
        name: "Master",
        formattedLyrics: [{ id: "lyric-1", name: "Verse 1", words: "Saved lyrics" }],
        songOrder: [{ name: "Verse 1" }],
        slides: [slide],
      }],
    });

    renderWithToastContext();

    expect(screen.getByRole("button", { name: "Edit Lyrics" })).toBeEnabled();
    expect(screen.getByTestId("section-text-editor")).toHaveAttribute("data-disabled", "false");
    expect(mockShowToast).not.toHaveBeenCalled();
  });

  it("dispatches owner-bound free section text and reformat mutations", () => {
    jest.useFakeTimers();
    mockFormatFree.mockImplementation((item) => ({
      ...item,
      slides: [{ ...item.slides[0], name: "Section 1A (formatted)" }],
      formattedSections: item.formattedSections,
    }));

    render(<SlideEditor access="full" />);
    fireEvent.click(screen.getByRole("button", { name: "trigger-section-change" }));

    expect(mockApplyOwnedContentMutation).toHaveBeenCalledWith({
      owner: expect.objectContaining({
        scopeId: "test-church/test-db",
        itemId: "default-item",
        itemType: "free",
      }),
      mutation: {
        kind: "sectionTextDraft",
        sectionNum: 1,
        value: "Updated section text",
      },
    });

    act(() => {
      jest.advanceTimersByTime(300);
    });

    expect(mockApplyOwnedContentMutation).toHaveBeenLastCalledWith({
      owner: expect.objectContaining({ itemId: "default-item", itemType: "free" }),
      mutation: {
        kind: "sectionText",
        sectionNum: 1,
        value: "Updated section text",
      },
    });

    jest.useRealTimers();
  });

  it("updates renamed free headings across section slides, clearing, and reload", () => {
    const slides = ["Section 4", "Section 4A", "Section 4B"].map(
      (name, index) => ({
        id: `section-4-${index}`,
        type: "Media",
        name,
        boxes: [
          { width: 100, height: 100, words: "BG", x: 0, y: 0 },
          { width: 100, height: 100, words: "Section text", x: 0, y: 0 },
        ],
      }),
    );
    let item: any = {
      selectedSlide: 0,
      slides,
      formattedSections: [
        { sectionNum: 4, words: "Section text", slideSpan: 3 },
      ],
    };
    mockState = makeStateWithItem(item);
    const { rerender, unmount } = render(<SlideEditor access="full" />);
    expect(screen.getByTestId("section-text-editor")).toHaveTextContent(
      "Section 4",
    );

    item = {
      ...item,
      formattedSections: [
        {
          sectionNum: 4,
          name: "First",
          words: "Section text",
          slideSpan: 3,
        },
      ],
    };
    mockState = makeStateWithItem(item);
    rerender(<SlideEditor access="full" />);
    expect(screen.getByTestId("section-text-editor")).toHaveTextContent("First");

    for (const selectedSlide of [1, 2]) {
      mockState = makeStateWithItem({ ...item, selectedSlide });
      rerender(<SlideEditor access="full" />);
      expect(screen.getByTestId("section-text-editor")).toHaveTextContent("First");
    }

    const renamedSection = item.formattedSections[0];
    item = {
      ...item,
      formattedSections: [
        { sectionNum: 4, words: renamedSection.words, slideSpan: 3 },
      ],
    };
    mockState = makeStateWithItem(item);
    rerender(<SlideEditor access="full" />);
    expect(screen.getByTestId("section-text-editor")).toHaveTextContent("Section 4");

    fireEvent.click(screen.getByRole("button", { name: "trigger-section-change" }));
    expect(mockApplyOwnedContentMutation).toHaveBeenLastCalledWith({
      owner: expect.objectContaining({ itemId: "default-item", itemType: "free" }),
      mutation: {
        kind: "sectionTextDraft",
        sectionNum: 4,
        value: "Updated section text",
      },
    });

    // Reopening the editor with the saved item shape keeps the custom name.
    unmount();
    mockState = makeStateWithItem({
      ...item,
      formattedSections: [
        { ...renamedSection, name: "First" },
      ],
    });
    render(<SlideEditor access="full" />);
    expect(screen.getByTestId("section-text-editor")).toHaveTextContent("First");
  });

  it("keeps song and Bible section headings unchanged", () => {
    const songSlides = [
      {
        id: "song-slide",
        type: "Media",
        name: "Verse 1A",
        boxes: [
          { width: 100, height: 100, words: "BG", x: 0, y: 0 },
          { width: 100, height: 100, words: "Lyrics", x: 0, y: 0 },
        ],
      },
    ];
    mockState = makeStateWithItem({
      type: "song",
      slides: songSlides,
      arrangements: [
        {
          name: "Default",
          slides: songSlides,
          formattedLyrics: [{ name: "Verse 1", words: "Lyrics" }],
          songOrder: [{ name: "Verse 1" }],
        },
      ],
      selectedArrangement: 0,
      selectedSlide: 0,
    });
    const { rerender } = render(<SlideEditor access="full" />);
    expect(screen.getByTestId("section-text-editor")).toHaveTextContent("Verse 1");

    mockState = makeStateWithItem({
      type: "bible",
      selectedSlide: 0,
      slides: [
        {
          id: "bible-slide",
          type: "Media",
          name: "Psalm 23",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            { width: 100, height: 100, words: "Psalm text", x: 0, y: 0 },
          ],
        },
      ],
    });
    rerender(<SlideEditor access="full" />);
    expect(screen.getByTestId("section-text-editor")).toHaveTextContent("Psalm 23");
  });

  it("sends a stable section intent after a debounced text reformat", () => {
    jest.useFakeTimers();
    mockFormatFree.mockImplementation((item: any) => item);

    const initialStyle = {
      backgroundColor: "#111111",
      textColor: "#ffffff",
      fontSize: 1.5,
      paddingX: 2,
      paddingY: 1,
      align: "left",
      isBold: false,
      isItalic: false,
    };
    const updatedStyle = {
      ...initialStyle,
      backgroundColor: "#222222",
    };

    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            type: "free",
            selectedSlide: 0,
            slides: [
              {
                id: "s1",
                type: "Media",
                name: "Section 1A",
                boxes: [
                  { width: 100, height: 100, words: "BG", x: 0, y: 0 },
                  { width: 100, height: 100, words: "Hello", x: 0, y: 0 },
                ],
                formattedTextDisplayInfo: initialStyle,
              },
            ],
            formattedSections: [{ sectionNum: 1, words: "Hello", slideSpan: 1 }],
          },
        },
      },
    });

    const { rerender } = render(<SlideEditor access="full" />);
    fireEvent.click(screen.getByRole("button", { name: "trigger-section-change" }));

    mockApplyOwnedContentMutation.mockClear();

    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            type: "free",
            selectedSlide: 0,
            slides: [
              {
                id: "s1",
                type: "Media",
                name: "Section 1A",
                boxes: [
                  { width: 100, height: 100, words: "BG", x: 0, y: 0 },
                  { width: 100, height: 100, words: "Hello", x: 0, y: 0 },
                ],
                formattedTextDisplayInfo: updatedStyle,
              },
            ],
            formattedSections: [
              { sectionNum: 1, words: "Updated section text", slideSpan: 1 },
            ],
          },
        },
      },
    });
    rerender(<SlideEditor access="full" />);

    try {
      act(() => {
        jest.advanceTimersByTime(300);
      });

      expect(mockApplyOwnedContentMutation).toHaveBeenLastCalledWith({
        owner: expect.objectContaining({ itemId: "default-item", itemType: "free" }),
        mutation: {
          kind: "sectionText",
          sectionNum: 1,
          value: "Updated section text",
        },
      });
      expect(mockUpdateSlides).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("cancels pending debounced free box edit when item identity changes before timeout", () => {
    jest.useFakeTimers();
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            _id: "item-a",
          },
        },
      },
    });

    const { rerender } = render(<SlideEditor access="full" />);
    invokeDisplayOnChange(
      makeOnChangePayload({ value: "Stale typing", commitMode: "typing" })
    );
    expect(mockUpdateSlides).not.toHaveBeenCalled();

    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            _id: "item-b",
            name: "Other item",
            slides: [
              {
                id: "s-other",
                type: "Media",
                name: "Section 1A",
                boxes: [
                  { width: 100, height: 100, words: "BG", x: 0, y: 0 },
                  { width: 100, height: 100, words: "Untouched", x: 0, y: 0 },
                ],
              },
            ],
            formattedSections: [
              { sectionNum: 1, words: "Untouched", slideSpan: 1 },
            ],
          },
        },
      },
    });
    rerender(<SlideEditor access="full" />);

    act(() => {
      jest.advanceTimersByTime(300);
    });

    expect(mockUpdateSlides).not.toHaveBeenCalled();

    jest.useRealTimers();
  });

  it("cancels pending debounced free box edit when selected slide changes before timeout", () => {
    jest.useFakeTimers();
    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            slides: [
              {
                id: "s1",
                type: "Media",
                name: "Section 1A",
                boxes: [
                  { width: 100, height: 100, words: "BG", x: 0, y: 0 },
                  { width: 100, height: 100, words: "A", x: 0, y: 0 },
                ],
              },
              {
                id: "s2",
                type: "Media",
                name: "Section 1B",
                boxes: [
                  { width: 100, height: 100, words: "BG", x: 0, y: 0 },
                  { width: 100, height: 100, words: "B", x: 0, y: 0 },
                ],
              },
            ],
            formattedSections: [
              { sectionNum: 1, words: "A\nB", slideSpan: 2 },
            ],
            selectedSlide: 0,
          },
        },
      },
    });

    const { rerender } = render(<SlideEditor access="full" />);
    invokeDisplayOnChange(
      makeOnChangePayload({ value: "Stale typing", commitMode: "typing" })
    );
    expect(mockUpdateSlides).not.toHaveBeenCalled();

    mockState = makeBaseState({
      undoable: {
        present: {
          item: {
            slides: mockState.undoable.present.item.slides,
            formattedSections: mockState.undoable.present.item.formattedSections,
            selectedSlide: 1,
          },
        },
      },
    });
    rerender(<SlideEditor access="full" />);

    act(() => {
      jest.advanceTimersByTime(300);
    });

    expect(mockUpdateSlides).not.toHaveBeenCalled();

    jest.useRealTimers();
  });

  describe("collapsed item editor", () => {
    it("shows timer control strip when timer item and editor is collapsed", () => {
      mockState = makeBaseState({
        undoable: {
          present: {
            item: {
              type: "timer",
              slides: [
                {
                  id: "t1",
                  type: "Media",
                  name: "Timer",
                  boxes: [
                    { width: 100, height: 100, words: "BG", x: 0, y: 0 },
                    { width: 100, height: 100, words: "00:00", x: 0, y: 0 },
                  ],
                },
              ],
            },
            preferences: {
              shouldShowItemEditor: false,
              toolbarSection: "settings",
            },
          },
        },
      });

      renderWithToastContext();
      expect(
        screen.getByTestId("timer-item-editor-collapsed-controls"),
      ).toBeInTheDocument();
      expect(screen.queryByTestId("display-window")).not.toBeInTheDocument();
      expect(screen.getByRole("combobox", { name: "hh:mm:ss" })).toBeInTheDocument();
      expect(
        screen.getByTestId("timer-time-input-container"),
      ).toHaveClass("hidden", "lg:block");
      expect(screen.getByTitle("Play")).toBeInTheDocument();
    });

    it("keeps hidden editor mounted when collapsed for non-timer items", () => {
      mockState = makeBaseState({
        undoable: {
          present: {
            preferences: {
              shouldShowItemEditor: false,
              toolbarSection: "settings",
            },
          },
        },
      });

      renderWithToastContext();
      expect(
        screen.queryByTestId("timer-item-editor-collapsed-controls"),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId("display-window")).toBeInTheDocument();
    });

    it("shows Bible actions when Bible item and editor is collapsed", () => {
      mockState = makeBaseState({
        undoable: {
          present: {
            item: {
              type: "bible",
              bibleInfo: {
                book: "Genesis",
                chapter: "1",
                version: "nkjv",
              },
            },
            preferences: {
              shouldShowItemEditor: false,
              toolbarSection: "settings",
            },
          },
        },
      });

      renderWithToastContext();

      expect(
        screen.getByTestId("bible-item-editor-collapsed-controls"),
      ).toBeInTheDocument();
      expect(screen.getByTestId("bible-actions")).toBeInTheDocument();
      expect(screen.queryByTestId("display-window")).not.toBeInTheDocument();
    });
  });

  describe("onChange (display editor)", () => {
    it("dispatches updateBoxes when type is timer", () => {
      mockState = makeBaseState({
        undoable: {
          present: {
            item: {
              type: "timer",
              slides: [
                {
                  id: "t1",
                  type: "Media",
                  name: "Timer",
                  boxes: [
                    { width: 100, height: 100, words: "BG", x: 0, y: 0 },
                    { width: 100, height: 100, words: "00:00", x: 0, y: 0 },
                  ],
                },
              ],
            },
          },
        },
      });

      render(<SlideEditor access="full" />);
      invokeDisplayOnChange(
        makeOnChangePayload({
          index: 1,
          value: "01:00",
          box: { width: 100, height: 100, words: "01:00", x: 0, y: 0 },
        })
      );

      expect(mockUpdateBoxes).toHaveBeenCalledWith(
        expect.objectContaining({
          boxes: expect.arrayContaining([
            expect.objectContaining({ words: "01:00" }),
          ]),
        })
      );
    });

    it("dispatches formatBible and updateSlides when type is bible and value changes", () => {
      const slides = [
        {
          id: "b1",
          type: "Media",
          name: "Verse 1",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            { width: 100, height: 100, words: "First", x: 0, y: 0 },
          ],
        },
      ];
      mockFormatBible.mockReturnValue({
        ...mockState.undoable.present.item,
        slides: [{ ...slides[0], boxes: expect.any(Array) }],
      });

      mockState = makeBaseState({
        undoable: {
          present: {
            item: {
              type: "bible",
              slides,
              bibleInfo: { fontMode: "separate" },
            },
          },
        },
      });

      render(<SlideEditor access="full" />);
      invokeDisplayOnChange(
        makeOnChangePayload({
          index: 1,
          value: "Updated verse",
          box: { width: 100, height: 100, words: "Updated verse", x: 0, y: 0 },
        })
      );

      expect(mockFormatBible).toHaveBeenCalled();
      expect(mockUpdateSlides).toHaveBeenCalledWith(
        expect.objectContaining({
          slides: expect.any(Array),
        })
      );
    });

    it("dispatches updateSlides with one fewer slide when bible and Backspace with empty value", () => {
      const slides = [
        {
          id: "b1",
          type: "Media",
          name: "Verse 1",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            { width: 100, height: 100, words: "", x: 0, y: 0 },
          ],
        },
        {
          id: "b2",
          type: "Media",
          name: "Verse 2",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            { width: 100, height: 100, words: "Second", x: 0, y: 0 },
          ],
        },
      ];
      mockState = makeBaseState({
        undoable: {
          present: {
            item: {
              type: "bible",
              selectedSlide: 0,
              slides,
              bibleInfo: { fontMode: "separate" },
            },
          },
        },
      });
      mockFormatBible.mockImplementation((opts: any) => ({
        ...opts.item,
        slides: opts.item.slides,
      }));

      render(<SlideEditor access="full" />);
      invokeDisplayOnChange(
        makeOnChangePayload({
          index: 1,
          value: "",
          lastKeyPressed: "Backspace",
          box: { width: 100, height: 100, words: "", x: 0, y: 0 },
        })
      );

      expect(mockFormatBible).toHaveBeenCalledWith(
        expect.objectContaining({
          item: expect.objectContaining({
            slides: expect.arrayContaining([
              expect.objectContaining({ name: "Verse 2" }),
            ]),
          }),
        })
      );
      const updateSlidesPayload = mockUpdateSlides.mock.calls[0]?.[0];
      expect(updateSlidesPayload.slides).toHaveLength(1);
    });

    it("keeps free slides when Backspace clears all text instead of deleting the slide", () => {
      // Contract change: clearing text on a custom (free) item used to remove the
      // slide on empty Backspace; empty slides are kept so operators can keep
      // editing structure without losing the slide.
      jest.useFakeTimers();
      mockFormatFree.mockImplementation((item: any) => ({
        ...item,
        slides: item.slides,
        formattedSections: item.formattedSections,
      }));

      const slides = [
        {
          id: "s1",
          type: "Media",
          name: "Section 1",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            { width: 100, height: 100, words: "Hi", x: 0, y: 0 },
          ],
        },
      ];
      mockState = makeBaseState({
        undoable: {
          present: {
            item: {
              type: "free",
              selectedSlide: 0,
              slides,
              formattedSections: [
                { sectionNum: 1, words: "Hi", slideSpan: 1 },
              ],
            },
          },
        },
      });

      render(<SlideEditor access="full" />);
      invokeDisplayOnChange(
        makeOnChangePayload({
          index: 1,
          value: "",
          lastKeyPressed: "Backspace",
          box: { width: 100, height: 100, words: "", x: 0, y: 0 },
        })
      );

      expect(mockFormatFree).not.toHaveBeenCalled();
      expect(mockUpdateSlides).not.toHaveBeenCalled();

      act(() => {
        jest.advanceTimersByTime(200);
      });

      expect(mockFormatFree).toHaveBeenCalled();
      expect(mockUpdateSlides).toHaveBeenCalledWith(
        expect.objectContaining({
          slides: expect.any(Array),
          formattedSections: expect.any(Array),
        })
      );
      expect(mockUpdateSlides.mock.calls[0][0].slides).toHaveLength(1);

      jest.useRealTimers();
    });

    it("dispatches formatFree and updateSlides when type is free and value changes", () => {
      jest.useFakeTimers();
      mockFormatFree.mockImplementation((item: any) => ({
        ...item,
        slides: item.slides,
        formattedSections: item.formattedSections,
      }));

      mockState = makeBaseState({
        undoable: {
          present: {
            item: {
              type: "free",
              selectedSlide: 0,
              slides: [
                {
                  id: "s1",
                  type: "Media",
                  name: "Section 1A",
                  boxes: [
                    { width: 100, height: 100, words: "BG", x: 0, y: 0 },
                    { width: 100, height: 100, words: "Hello", x: 0, y: 0 },
                  ],
                },
              ],
              formattedSections: [{ sectionNum: 1, words: "Hello", slideSpan: 1 }],
            },
          },
        },
      });

      render(<SlideEditor access="full" />);
      invokeDisplayOnChange(
        makeOnChangePayload({
          index: 1,
          value: "New text",
          box: { width: 100, height: 100, words: "New text", x: 0, y: 0 },
        })
      );

      expect(mockFormatFree).not.toHaveBeenCalled();
      expect(mockUpdateSlides).not.toHaveBeenCalled();

      act(() => {
        jest.advanceTimersByTime(200);
      });

      expect(mockFormatFree).toHaveBeenCalled();
      expect(mockUpdateSlides).toHaveBeenCalledWith(
        expect.objectContaining({
          slides: expect.any(Array),
          formattedSections: expect.any(Array),
        })
      );

      jest.useRealTimers();
    });

    it("dispatches updateBoxes for song when on title slide (selectedSlide 0)", () => {
      const slides = [
        {
          id: "title",
          type: "Media",
          name: "Title",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            { width: 100, height: 100, words: "Song Title", x: 0, y: 0 },
          ],
        },
        {
          id: "v1",
          type: "Media",
          name: "Verse 1",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            {
              width: 100,
              height: 100,
              words: "Verse",
              x: 0,
              y: 0,
              slideIndex: 0,
            },
          ],
        },
      ];
      mockState = makeBaseState({
        undoable: {
          present: {
            item: {
              type: "song",
              selectedSlide: 0,
              selectedArrangement: 0,
              arrangements: [
                {
                  name: "Default",
                  slides,
                  formattedLyrics: [
                    { name: "Verse 1", words: "Verse", slideSpan: 1 },
                  ],
                  songOrder: [{ name: "Verse 1" }],
                },
              ],
              slides,
            },
          },
        },
      });

      render(<SlideEditor access="full" />);
      invokeDisplayOnChange(
        makeOnChangePayload({
          index: 1,
          value: "New Title",
          box: { width: 100, height: 100, words: "New Title", x: 0, y: 0 },
        })
      );

      expect(mockUpdateBoxes).toHaveBeenCalled();
      expect(mockUpdateArrangements).not.toHaveBeenCalled();
    });

    it("dispatches updateArrangements for song when on overflow slide and value changes", () => {
      jest.useFakeTimers();
      const slides = [
        {
          id: "title",
          type: "Media",
          name: "Title",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            { width: 100, height: 100, words: "Title", x: 0, y: 0 },
          ],
        },
        {
          id: "v1",
          type: "Media",
          name: "Verse 1",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            {
              width: 100,
              height: 100,
              words: "Line one",
              x: 0,
              y: 0,
              slideIndex: 0,
            },
          ],
        },
        {
          id: "blank",
          type: "Media",
          name: "Blank",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            { width: 100, height: 100, words: "", x: 0, y: 0 },
          ],
        },
      ];
      mockFormatSong.mockImplementation((item: any) => item);

      mockState = makeBaseState({
        undoable: {
          present: {
            item: {
              type: "song",
              selectedSlide: 1,
              selectedArrangement: 0,
              arrangements: [
                {
                  name: "Default",
                  slides,
                  formattedLyrics: [
                    { name: "Verse 1", words: "Line one", slideSpan: 1 },
                  ],
                  songOrder: [{ name: "Verse 1" }],
                },
              ],
              slides,
            },
          },
        },
      });

      render(<SlideEditor access="full" />);
      invokeDisplayOnChange(
        makeOnChangePayload({
          index: 1,
          value: "Line one updated",
          box: {
            width: 100,
            height: 100,
            words: "Line one updated",
            x: 0,
            y: 0,
            slideIndex: 0,
          },
        })
      );

      expect(mockFormatSong).not.toHaveBeenCalled();
      expect(mockUpdateArrangements).not.toHaveBeenCalled();
      expect(mockDispatch).toHaveBeenCalledWith({ type: "item/setHasPendingUpdate", payload: true });

      act(() => {
        jest.advanceTimersByTime(200);
      });

      expect(mockFormatSong).toHaveBeenCalled();
      expect(mockUpdateArrangements).toHaveBeenCalledWith(
        expect.objectContaining({
          arrangements: expect.any(Array),
        })
      );

      jest.useRealTimers();
    });

    it("reformats song overflow edits immediately when Enter is pressed", () => {
      jest.useFakeTimers();
      const slides = [
        {
          id: "title",
          type: "Media",
          name: "Title",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            { width: 100, height: 100, words: "Title", x: 0, y: 0 },
          ],
        },
        {
          id: "v1",
          type: "Media",
          name: "Verse 1",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            {
              width: 100,
              height: 100,
              words: "Line one",
              x: 0,
              y: 0,
              slideIndex: 0,
            },
          ],
        },
        {
          id: "blank",
          type: "Media",
          name: "Blank",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            { width: 100, height: 100, words: "", x: 0, y: 0 },
          ],
        },
      ];
      mockFormatSong.mockImplementation((item: any) => item);

      mockState = makeBaseState({
        undoable: {
          present: {
            item: {
              type: "song",
              selectedSlide: 1,
              selectedArrangement: 0,
              arrangements: [
                {
                  name: "Default",
                  slides,
                  formattedLyrics: [
                    { name: "Verse 1", words: "Line one", slideSpan: 1 },
                  ],
                  songOrder: [{ name: "Verse 1" }],
                },
              ],
              slides,
            },
          },
        },
      });

      render(<SlideEditor access="full" />);
      invokeDisplayOnChange(
        makeOnChangePayload({
          index: 1,
          value: "Line one\nLine two",
          lastKeyPressed: "Enter",
          box: {
            width: 100,
            height: 100,
            words: "Line one\nLine two",
            x: 0,
            y: 0,
            slideIndex: 0,
          },
        })
      );

      expect(mockFormatSong).toHaveBeenCalled();
      expect(mockUpdateArrangements).toHaveBeenCalledWith(
        expect.objectContaining({
          arrangements: expect.any(Array),
        })
      );

      jest.useRealTimers();
    });

    it("dispatches updateArrangements with fewer slides when song and Backspace with empty value", () => {
      const slides = [
        {
          id: "title",
          type: "Media",
          name: "Title",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            { width: 100, height: 100, words: "Title", x: 0, y: 0 },
          ],
        },
        {
          id: "v1",
          type: "Media",
          name: "Verse 1",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            {
              width: 100,
              height: 100,
              words: "",
              x: 0,
              y: 0,
              slideIndex: 0,
            },
          ],
        },
        {
          id: "blank",
          type: "Media",
          name: "Blank",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            { width: 100, height: 100, words: "", x: 0, y: 0 },
          ],
        },
      ];
      mockFormatSong.mockImplementation((item: any) => ({
        ...item,
        arrangements: item.arrangements.map((arr: any, i: number) =>
          i === 0 ? { ...arr, slides: arr.slides.slice(0, -1) } : arr
        ),
      }));

      mockState = makeBaseState({
        undoable: {
          present: {
            item: {
              type: "song",
              selectedSlide: 1,
              selectedArrangement: 0,
              arrangements: [
                {
                  name: "Default",
                  slides,
                  formattedLyrics: [
                    { name: "Verse 1", words: "", slideSpan: 1 },
                  ],
                  songOrder: [{ name: "Verse 1" }],
                },
              ],
              slides,
            },
          },
        },
      });

      render(<SlideEditor access="full" />);
      invokeDisplayOnChange(
        makeOnChangePayload({
          index: 1,
          value: "",
          lastKeyPressed: "Backspace",
          box: { width: 100, height: 100, words: "", x: 0, y: 0, slideIndex: 0 },
        })
      );

      expect(mockFormatSong).toHaveBeenCalled();
      expect(mockUpdateArrangements).toHaveBeenCalledWith(
        expect.objectContaining({
          arrangements: expect.any(Array),
        })
      );
    });

    it("does not dispatch for song when on last slide", () => {
      const slides = [
        {
          id: "title",
          type: "Media",
          name: "Title",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            { width: 100, height: 100, words: "T", x: 0, y: 0 },
          ],
        },
        {
          id: "blank",
          type: "Media",
          name: "Blank",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            { width: 100, height: 100, words: "", x: 0, y: 0 },
          ],
        },
      ];
      mockState = makeBaseState({
        undoable: {
          present: {
            item: {
              type: "song",
              selectedSlide: 1,
              selectedArrangement: 0,
              arrangements: [
                {
                  name: "Default",
                  slides,
                  formattedLyrics: [],
                  songOrder: [],
                },
              ],
              slides,
            },
          },
        },
      });

      render(<SlideEditor access="full" />);
      invokeDisplayOnChange(
        makeOnChangePayload({
          index: 1,
          value: "x",
          box: { width: 100, height: 100, words: "x", x: 0, y: 0 },
        })
      );

      expect(mockUpdateBoxes).not.toHaveBeenCalled();
      expect(mockUpdateArrangements).not.toHaveBeenCalled();
    });

    it("does not dispatch for song when arrangement has no slides", () => {
      mockState = makeBaseState({
        undoable: {
          present: {
            item: {
              type: "song",
              selectedSlide: 0,
              selectedArrangement: 0,
              arrangements: [
                {
                  name: "Default",
                  slides: undefined as any,
                  formattedLyrics: [],
                  songOrder: [],
                },
              ],
              slides: [],
            },
          },
        },
      });

      render(<SlideEditor access="full" />);
      expect(displayWindowCapture.onChange).toBeNull();

      expect(mockUpdateBoxes).not.toHaveBeenCalled();
      expect(mockUpdateArrangements).not.toHaveBeenCalled();
    });

    it("dispatches updateBoxes for song when box has excludeFromOverflow", () => {
      const slides = [
        {
          id: "title",
          type: "Media",
          name: "Title",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            { width: 100, height: 100, words: "T", x: 0, y: 0 },
          ],
        },
        {
          id: "v1",
          type: "Media",
          name: "Verse 1",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            {
              width: 100,
              height: 100,
              words: "Verse",
              x: 0,
              y: 0,
              slideIndex: 0,
              excludeFromOverflow: true,
            },
          ],
        },
        {
          id: "blank",
          type: "Media",
          name: "Blank",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            { width: 100, height: 100, words: "", x: 0, y: 0 },
          ],
        },
      ];
      mockState = makeBaseState({
        undoable: {
          present: {
            item: {
              type: "song",
              selectedSlide: 1,
              selectedArrangement: 0,
              arrangements: [
                {
                  name: "Default",
                  slides,
                  formattedLyrics: [{ name: "Verse 1", words: "Verse", slideSpan: 1 }],
                  songOrder: [{ name: "Verse 1" }],
                },
              ],
              slides,
            },
          },
        },
      });

      render(<SlideEditor access="full" />);
      invokeDisplayOnChange(
        makeOnChangePayload({
          index: 1,
          value: "Updated",
          box: {
            width: 100,
            height: 100,
            words: "Updated",
            x: 0,
            y: 0,
            excludeFromOverflow: true,
          },
        })
      );

      expect(mockUpdateBoxes).toHaveBeenCalled();
      expect(mockUpdateArrangements).not.toHaveBeenCalled();
    });

    it("dispatches updateBoxes for song when no formatted lyric matches current slide", () => {
      const slides = [
        {
          id: "title",
          type: "Media",
          name: "Title",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            { width: 100, height: 100, words: "T", x: 0, y: 0 },
          ],
        },
        {
          id: "v1",
          type: "Media",
          name: "Verse 1",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            {
              width: 100,
              height: 100,
              words: "Text",
              x: 0,
              y: 0,
              slideIndex: 0,
            },
          ],
        },
        {
          id: "blank",
          type: "Media",
          name: "Blank",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            { width: 100, height: 100, words: "", x: 0, y: 0 },
          ],
        },
      ];
      mockState = makeBaseState({
        undoable: {
          present: {
            item: {
              type: "song",
              selectedSlide: 1,
              selectedArrangement: 0,
              arrangements: [
                {
                  name: "Default",
                  slides,
                  formattedLyrics: [
                    { name: "Chorus", words: "Chorus", slideSpan: 1 },
                  ],
                  songOrder: [{ name: "Chorus" }],
                },
              ],
              slides,
            },
          },
        },
      });

      render(<SlideEditor access="full" />);
      invokeDisplayOnChange(
        makeOnChangePayload({
          index: 1,
          value: "New",
          box: {
            width: 100,
            height: 100,
            words: "New",
            x: 0,
            y: 0,
            slideIndex: 0,
          },
        })
      );

      expect(mockUpdateBoxes).toHaveBeenCalled();
      expect(mockUpdateArrangements).not.toHaveBeenCalled();
    });

    it("dispatches formatFree and updateSlides when free section slide not found in section (fallback)", () => {
      jest.useFakeTimers();
      mockFormatFree.mockImplementation((item: any) => ({
        ...item,
        slides: item.slides,
        formattedSections: item.formattedSections || [],
      }));

      mockState = makeBaseState({
        undoable: {
          present: {
            item: {
              type: "free",
              selectedSlide: 0,
              slides: [
                {
                  id: "s1",
                  type: "Media",
                  name: "Section 2A",
                  boxes: [
                    { width: 100, height: 100, words: "BG", x: 0, y: 0 },
                    { width: 100, height: 100, words: "Only", x: 0, y: 0 },
                  ],
                },
              ],
              formattedSections: [{ sectionNum: 2, words: "Only", slideSpan: 1 }],
            },
          },
        },
      });

      render(<SlideEditor access="full" />);
      invokeDisplayOnChange(
        makeOnChangePayload({
          index: 1,
          value: "Updated",
          box: { width: 100, height: 100, words: "Updated", x: 0, y: 0 },
        })
      );

      expect(mockFormatFree).not.toHaveBeenCalled();
      expect(mockUpdateSlides).not.toHaveBeenCalled();

      act(() => {
        jest.advanceTimersByTime(200);
      });

      expect(mockFormatFree).toHaveBeenCalledWith(
        expect.objectContaining({
          slides: expect.any(Array),
        })
      );
      expect(mockUpdateSlides).toHaveBeenCalledWith(
        expect.objectContaining({
          slides: expect.any(Array),
        })
      );

      jest.useRealTimers();
    });

    it("dispatches formatFree with combined section words when free has multiple slides in section", () => {
      jest.useFakeTimers();
      mockFormatFree.mockImplementation((item: any) => ({
        ...item,
        slides: item.slides,
        formattedSections: item.formattedSections,
      }));

      const slides = [
        {
          id: "s1",
          type: "Media",
          name: "Section 1A",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            { width: 100, height: 100, words: "First", x: 0, y: 0 },
          ],
        },
        {
          id: "s2",
          type: "Media",
          name: "Section 1B",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            { width: 100, height: 100, words: "Second", x: 0, y: 0 },
          ],
        },
      ];
      mockState = makeBaseState({
        undoable: {
          present: {
            item: {
              type: "free",
              selectedSlide: 0,
              slides,
              formattedSections: [
                { sectionNum: 1, words: "First\nSecond", slideSpan: 2 },
              ],
            },
          },
        },
      });

      render(<SlideEditor access="full" />);
      invokeDisplayOnChange(
        makeOnChangePayload({
          index: 1,
          value: "First updated",
          box: { width: 100, height: 100, words: "First updated", x: 0, y: 0 },
        })
      );

      expect(mockFormatFree).not.toHaveBeenCalled();
      expect(mockUpdateSlides).not.toHaveBeenCalled();

      act(() => {
        jest.advanceTimersByTime(200);
      });

      expect(mockFormatFree).toHaveBeenCalled();
      const formatFreeArg = mockFormatFree.mock.calls[0][0];
      expect(formatFreeArg.formattedSections).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sectionNum: 1,
            words: "First updated\nSecond",
          }),
        ])
      );
      expect(mockUpdateSlides).toHaveBeenCalled();

      jest.useRealTimers();
    });

    it("keeps free slides when Delete clears all text instead of deleting the slide", () => {
      // Same contract as Backspace: empty Delete on free items must not remove the slide.
      jest.useFakeTimers();
      mockFormatFree.mockImplementation((item: any) => ({
        ...item,
        slides: item.slides,
        formattedSections: item.formattedSections,
      }));

      const slides = [
        {
          id: "s1",
          type: "Media",
          name: "Section 1",
          boxes: [
            { width: 100, height: 100, words: "BG", x: 0, y: 0 },
            { width: 100, height: 100, words: "Hi", x: 0, y: 0 },
          ],
        },
      ];
      mockState = makeBaseState({
        undoable: {
          present: {
            item: {
              type: "free",
              selectedSlide: 0,
              slides,
              formattedSections: [
                { sectionNum: 1, words: "Hi", slideSpan: 1 },
              ],
            },
          },
        },
      });

      render(<SlideEditor access="full" />);
      invokeDisplayOnChange(
        makeOnChangePayload({
          index: 1,
          value: "",
          lastKeyPressed: "Delete",
          box: { width: 100, height: 100, words: "", x: 0, y: 0 },
        })
      );

      expect(mockFormatFree).not.toHaveBeenCalled();
      expect(mockUpdateSlides).not.toHaveBeenCalled();

      act(() => {
        jest.advanceTimersByTime(200);
      });

      expect(mockFormatFree).toHaveBeenCalled();
      expect(mockUpdateSlides).toHaveBeenCalledWith(
        expect.objectContaining({
          slides: expect.any(Array),
          formattedSections: expect.any(Array),
        })
      );
      expect(mockUpdateSlides.mock.calls[0][0].slides).toHaveLength(1);

      jest.useRealTimers();
    });

    it("does not dispatch when canEdit is false (access read)", () => {
      mockState = makeBaseState({
        undoable: {
          present: {
            item: {
              type: "free",
              slides: [
                {
                  id: "s1",
                  type: "Media",
                  name: "Section 1A",
                  boxes: [
                    { width: 100, height: 100, words: "BG", x: 0, y: 0 },
                    { width: 100, height: 100, words: "Hello", x: 0, y: 0 },
                  ],
                },
              ],
            },
          },
        },
      });

      render(<SlideEditor access="view" />);
      invokeDisplayOnChange(
        makeOnChangePayload({
          index: 1,
          value: "Hacked",
          box: { width: 100, height: 100, words: "Hacked", x: 0, y: 0 },
        })
      );

      expect(mockUpdateSlides).not.toHaveBeenCalled();
      expect(mockUpdateBoxes).not.toHaveBeenCalled();
      expect(mockUpdateArrangements).not.toHaveBeenCalled();
      expect(mockFormatFree).not.toHaveBeenCalled();
    });
  });
});
