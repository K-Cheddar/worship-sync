import type { IpcMain, IpcMainInvokeEvent, WebContents } from "electron";
import { constants as fsConstants } from "node:fs";
import { access, lstat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { MediaCacheManager } from "./mediaCache";
import type { LocalAssetStore } from "./localAssetStore";
import type {
  ViewMediaInFolderReference,
  ViewMediaInFolderResult,
} from "../src/types/mediaReveal";

type Dependencies = {
  ipcMain: Pick<IpcMain, "handle">;
  assertControllerSender: (sender: WebContents) => void;
  getLocalAssetStore: () => Pick<LocalAssetStore, "resolvePath"> | null;
  getMediaCacheManager: () => Pick<MediaCacheManager, "getLocalPath"> | null;
  showItemInFolder: (path: string) => void;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));

const isHttpSourceUrl = (value: unknown): value is string => {
  if (typeof value !== "string" || value.length > 8192) return false;
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      Boolean(url.hostname) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
};

const parseReference = (value: unknown): ViewMediaInFolderReference | undefined => {
  if (!isRecord(value)) return undefined;
  if (
    value.kind === "local-asset" &&
    Object.keys(value).every((key) => key === "kind" || key === "assetId") &&
    typeof value.assetId === "string" &&
    /^[A-Za-z0-9_-]{1,160}$/.test(value.assetId)
  ) {
    return { kind: "local-asset", assetId: value.assetId };
  }
  if (
    value.kind === "cached-media" &&
    Object.keys(value).every((key) => key === "kind" || key === "sourceUrl") &&
    isHttpSourceUrl(value.sourceUrl)
  ) {
    return { kind: "cached-media", sourceUrl: value.sourceUrl };
  }
  return undefined;
};

const isReadableRegularFile = async (path: string): Promise<boolean> => {
  if (!isAbsolute(path)) return false;
  try {
    await access(path, fsConstants.R_OK);
    return (await lstat(path)).isFile();
  } catch {
    return false;
  }
};

export const registerMediaRevealIpc = ({
  ipcMain,
  assertControllerSender,
  getLocalAssetStore,
  getMediaCacheManager,
  showItemInFolder,
}: Dependencies) => {
  ipcMain.handle(
    "show-media-in-folder",
    async (
      event: IpcMainInvokeEvent,
      input: unknown,
    ): Promise<ViewMediaInFolderResult> => {
      assertControllerSender(event.sender);
      const reference = parseReference(input);
      if (!reference) return { status: "unsupported" };

      let path: string | undefined;
      try {
        if (reference.kind === "local-asset") {
          const store = getLocalAssetStore();
          if (!store) return { status: "unavailable" };
          path = (await store.resolvePath(reference.assetId))?.path;
        } else {
          const cache = getMediaCacheManager();
          if (!cache) return { status: "unavailable" };
          path = cache.getLocalPath(reference.sourceUrl) ?? undefined;
        }
      } catch {
        return { status: "failed" };
      }

      if (!path || !(await isReadableRegularFile(path))) {
        return { status: "unavailable" };
      }

      try {
        showItemInFolder(path);
        return { status: "revealed" };
      } catch {
        return { status: "failed" };
      }
    },
  );
};
