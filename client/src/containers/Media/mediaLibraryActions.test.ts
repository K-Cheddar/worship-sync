import { waitFor } from "@testing-library/react";
import {
  buildMediaActionRouteFlags,
  buildMediaLibraryBarActions,
} from "./mediaLibraryActions";
import { getViewMediaInFolderReference } from "./mediaLibraryViewInFolder";
import type { MediaType } from "../../types";
import type { ViewMediaInFolderReference } from "../../types/mediaReveal";

const makeMedia = (overrides: Partial<MediaType> = {}) =>
  ({
    path: "",
    createdAt: "",
    updatedAt: "",
    format: "",
    height: 0,
    width: 0,
    name: "Media",
    publicId: "media-1",
    type: "image",
    id: "media-1",
    background: "https://media.example.test/image.png",
    thumbnail: "",
    ...overrides,
  }) as MediaType;

const buildActions = (
  primaryMedia: MediaType,
  options: {
    cacheMap?: Record<string, string>;
    deviceId?: string;
    hasMultipleSelection?: boolean;
    dispatch?: jest.Mock;
    notify?: jest.Mock;
  } = {},
) =>
  buildMediaLibraryBarActions({
    flags: {
      itemSlides: false,
      overlayImage: false,
      preferenceBackground: false,
      quickLinkMedia: false,
    },
    db: null,
    isLoading: false,
    selectedPreference: null,
    selectedQuickLink: null,
    selectedOverlay: null,
    primaryMedia,
    hasMultipleSelection: options.hasMultipleSelection ?? false,
    selectedCount: options.hasMultipleSelection ? 2 : 1,
    dispatch: (options.dispatch ?? jest.fn()) as never,
    onDeleteSingle: jest.fn(),
    onDeleteMultiple: jest.fn(),
    deviceId: options.deviceId ?? "device-1",
    mediaCacheMap: options.cacheMap ?? {},
    notify: options.notify,
  });

const setElectronApi = (
  showMediaInFolder?: (
    reference: ViewMediaInFolderReference,
  ) => Promise<{ status: "revealed" | "unavailable" | "unsupported" | "failed" }>,
) => {
  Object.defineProperty(window, "__ELECTRON__", {
    configurable: true,
    value: true,
  });
  Object.defineProperty(window, "electronAPI", {
    configurable: true,
    value: showMediaInFolder ? { showMediaInFolder } : {},
  });
};

describe("View in folder media action", () => {
  afterEach(() => {
    delete (window as { __ELECTRON__?: unknown }).__ELECTRON__;
    delete (window as { electronAPI?: unknown }).electronAPI;
    delete (window as { Capacitor?: unknown }).Capacitor;
  });

  it.each([
    {
      label: "managed image",
      media: makeMedia({ localImage: { id: "image-1", ownerDeviceId: "device-1" } as never }),
    },
    {
      label: "managed video",
      media: makeMedia({ type: "video", localVideoFile: { id: "managed-video-1", storageMode: "managed", ownerDeviceId: "device-1" } as never }),
    },
    {
      label: "linked video",
      media: makeMedia({ type: "video", localVideoFile: { id: "linked-video-1", storageMode: "linked", ownerDeviceId: "device-1" } as never }),
    },
    {
      label: "downloaded video",
      media: makeMedia({ type: "video", localVideoFile: { id: "local_video_download_1", storageMode: "managed", ownerDeviceId: "device-1" } as never }),
    },
  ])("shows for a current-device $label", ({ media }) => {
    setElectronApi(jest.fn().mockResolvedValue({ status: "revealed" }));
    expect((window as { __ELECTRON__?: boolean }).__ELECTRON__).toBe(true);
    expect(window.electronAPI?.showMediaInFolder).toBeDefined();
    expect(getViewMediaInFolderReference(media, "device-1", {})).toBeDefined();
    const action = buildActions(media).find((entry) => entry.id === "view-in-folder");
    expect(action).toMatchObject({
      label: "View in folder",
      overflowOnly: true,
      closeOnSelect: true,
    });
  });

  it("uses the authoritative local asset when a cloud copy is also cached", () => {
    const media = makeMedia({
      background: "https://media.example.test/cloud.png",
      localImage: {
        id: "image-1",
        ownerDeviceId: "device-1",
        cloudUrl: "https://media.example.test/cloud.png",
      } as never,
    });
    expect(
      getViewMediaInFolderReference(media, "device-1", {
        [media.background]: "media-cache://cloud.png",
      }),
    ).toEqual({ kind: "local-asset", assetId: "image-1" });
  });

  it("shows for cloud media with a local cache entry", () => {
    const media = makeMedia({
      type: "video",
      source: "mux",
      muxPlaybackId: "playback-1",
      background: "https://stream.mux.com/playback-1.m3u8",
    });
    const sourceUrl = "https://stream.mux.com/playback-1/highest.mp4";
    setElectronApi(jest.fn().mockResolvedValue({ status: "revealed" }));
    expect(
      buildActions(media, { cacheMap: { [sourceUrl]: "media-cache://local.mp4" } })
        .find((entry) => entry.id === "view-in-folder"),
    ).toBeDefined();
    expect(getViewMediaInFolderReference(media, "device-1", {
      [sourceUrl]: "media-cache://local.mp4",
    })).toEqual({ kind: "cached-media", sourceUrl });
  });

  it("shows for a cached cloud image", () => {
    const media = makeMedia({
      background: "https://media.example.test/cached-image.png",
    });
    const sourceUrl = media.background;
    setElectronApi(jest.fn().mockResolvedValue({ status: "revealed" }));

    expect(
      buildActions(media, {
        cacheMap: { [sourceUrl]: "media-cache://cached-image.png" },
      }).some((entry) => entry.id === "view-in-folder"),
    ).toBe(true);
  });

  it("hides for cloud-only media without a local cache", () => {
    setElectronApi(jest.fn().mockResolvedValue({ status: "revealed" }));
    expect(
      buildActions(makeMedia()).some((entry) => entry.id === "view-in-folder"),
    ).toBe(false);
  });

  it("hides in browser, PWA, Capacitor, and older Electron runtimes", () => {
    const media = makeMedia({
      localImage: { id: "image-1", ownerDeviceId: "device-1" } as never,
    });
    const show = jest.fn().mockResolvedValue({ status: "revealed" });

    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: { showMediaInFolder: show },
    });
    expect(buildActions(media).some((entry) => entry.id === "view-in-folder")).toBe(false);

    Object.defineProperty(window, "Capacitor", {
      configurable: true,
      value: { isNativePlatform: () => true, getPlatform: () => "ios" },
    });
    expect(buildActions(media).some((entry) => entry.id === "view-in-folder")).toBe(false);

    setElectronApi();
    expect(buildActions(media).some((entry) => entry.id === "view-in-folder")).toBe(false);
  });

  it("hides for multiple selection and media owned by another device", () => {
    setElectronApi(jest.fn().mockResolvedValue({ status: "revealed" }));
    const media = makeMedia({
      localImage: { id: "image-1", ownerDeviceId: "other-device" } as never,
    });
    expect(
      buildActions(media, { hasMultipleSelection: true }).some(
        (entry) => entry.id === "view-in-folder",
      ),
    ).toBe(false);
    expect(buildActions(media).some((entry) => entry.id === "view-in-folder")).toBe(false);
  });

  it("passes only the local reference to Electron and reports stale availability", async () => {
    const showMediaInFolder = jest
      .fn()
      .mockResolvedValue({ status: "unavailable" });
    const notify = jest.fn();
    setElectronApi(showMediaInFolder);
    const media = makeMedia({
      type: "video",
      localVideoFile: {
        id: "linked-video-1",
        storageMode: "linked",
        ownerDeviceId: "device-1",
      } as never,
    });
    const action = buildActions(media, { notify }).find(
      (entry) => entry.id === "view-in-folder",
    );

    action?.onClick?.();
    await waitFor(() => expect(showMediaInFolder).toHaveBeenCalledWith({
      kind: "local-asset",
      assetId: "linked-video-1",
    }));
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(
        "This media file could not be found on this computer. Open the item to relink it.",
        "error",
      ),
    );
  });

  it("only reveals the existing file and does not dispatch or download media", async () => {
    const showMediaInFolder = jest
      .fn()
      .mockResolvedValue({ status: "revealed" });
    const downloadMedia = jest.fn();
    const dispatch = jest.fn();
    Object.defineProperty(window, "__ELECTRON__", {
      configurable: true,
      value: true,
    });
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: { showMediaInFolder, downloadMedia },
    });
    const media = makeMedia({
      localImage: { id: "image-1", ownerDeviceId: "device-1" } as never,
    });
    const action = buildActions(media, { dispatch }).find(
      (entry) => entry.id === "view-in-folder",
    );

    action?.onClick?.();
    await waitFor(() =>
      expect(showMediaInFolder).toHaveBeenCalledWith({
        kind: "local-asset",
        assetId: "image-1",
      }),
    );
    expect(dispatch).not.toHaveBeenCalled();
    expect(downloadMedia).not.toHaveBeenCalled();
  });
});

it.each(["/controller", "/controller/", "/aux-controller/lobby"])("offers item slide actions at workspace %s", (path) => {
  expect(buildMediaActionRouteFlags(path, "default", null, null, null).itemSlides).toBe(true);
});
it.each(["/controller/songs", "/controller/bible", "/controller/timers", "/aux-controller/lobby/free", "/controller/item/old/link"])("keeps item actions out of section/legacy route %s", (path) => {
  expect(buildMediaActionRouteFlags(path, "default", null, null, null).itemSlides).toBe(false);
});
