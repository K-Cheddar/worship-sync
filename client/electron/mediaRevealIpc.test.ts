import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerMediaRevealIpc } from "./mediaRevealIpc";

describe("show media in folder IPC", () => {
  let tempDir = "";

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "worshipsync-media-reveal-"));
  });

  afterEach(async () => {
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  const register = (options: {
    resolvePath?: jest.Mock;
    getLocalPath?: jest.Mock;
    assertControllerSender?: jest.Mock;
    showItemInFolder?: jest.Mock;
  } = {}) => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const assertControllerSender = options.assertControllerSender ?? jest.fn();
    const showItemInFolder = options.showItemInFolder ?? jest.fn();
    const resolvePath = options.resolvePath ?? jest.fn().mockResolvedValue(undefined);
    const getLocalPath = options.getLocalPath ?? jest.fn().mockReturnValue(null);
    registerMediaRevealIpc({
      ipcMain: {
        handle: (channel, handler) => handlers.set(channel, handler),
      } as unknown as IpcMain,
      assertControllerSender,
      getLocalAssetStore: () => ({ resolvePath }) as never,
      getMediaCacheManager: () => ({ getLocalPath }) as never,
      showItemInFolder,
    });
    const event = { sender: { id: 22 } } as unknown as IpcMainInvokeEvent;
    return {
      invoke: (input: unknown) =>
        handlers.get("show-media-in-folder")!(event, input),
      assertControllerSender,
      getLocalPath,
      resolvePath,
      showItemInFolder,
      sender: event.sender,
    };
  };

  it("resolves a downloaded managed asset by ID and reveals its actual file", async () => {
    const filePath = join(tempDir, "downloaded-video.mp4");
    await writeFile(filePath, "media");
    const resolvePath = jest.fn().mockResolvedValue({
      path: filePath,
      descriptor: { storageMode: "managed" },
    });
    const ipc = register({ resolvePath });

    await expect(
      ipc.invoke({ kind: "local-asset", assetId: "local_video_download_1" }),
    ).resolves.toEqual({ status: "revealed" });
    expect(resolvePath).toHaveBeenCalledWith("local_video_download_1");
    expect(ipc.showItemInFolder).toHaveBeenCalledWith(filePath);
    expect(ipc.getLocalPath).not.toHaveBeenCalled();
  });

  it("resolves a cached cloud image by its source URL without downloading", async () => {
    const filePath = join(tempDir, "cached-image.png");
    const sourceUrl = "https://media.example.test/image.png";
    await writeFile(filePath, "image");
    const getLocalPath = jest.fn().mockReturnValue(filePath);
    const ipc = register({ getLocalPath });

    await expect(
      ipc.invoke({ kind: "cached-media", sourceUrl }),
    ).resolves.toEqual({ status: "revealed" });
    expect(getLocalPath).toHaveBeenCalledWith(sourceUrl);
    expect(ipc.showItemInFolder).toHaveBeenCalledWith(filePath);
    expect(ipc.resolvePath).not.toHaveBeenCalled();
  });

  it("reports unavailable when local availability is stale or the file has moved", async () => {
    const filePath = join(tempDir, "removed.png");
    await writeFile(filePath, "image");
    await rm(filePath);
    const getLocalPath = jest.fn().mockReturnValue(filePath);
    const ipc = register({ getLocalPath });

    await expect(
      ipc.invoke({
        kind: "cached-media",
        sourceUrl: "https://media.example.test/removed.png",
      }),
    ).resolves.toEqual({ status: "unavailable" });
    expect(ipc.showItemInFolder).not.toHaveBeenCalled();
  });

  it("reports unavailable when an asset store no longer has the registered file", async () => {
    const ipc = register({ resolvePath: jest.fn().mockResolvedValue(undefined) });
    await expect(
      ipc.invoke({ kind: "local-asset", assetId: "linked-video-1" }),
    ).resolves.toEqual({ status: "unavailable" });
    expect(ipc.showItemInFolder).not.toHaveBeenCalled();
  });

  it("rejects arbitrary paths, malformed references, and unsupported URLs", async () => {
    const ipc = register();
    const invalidInputs = [
      { kind: "local-asset", assetId: "../private/file" },
      { kind: "local-asset", assetId: "safe-id", path: "C:\\private\\file" },
      { kind: "cached-media", sourceUrl: "file:///private/file" },
      { kind: "cached-media", sourceUrl: "https://user:pass@media.example.test/file" },
    ];

    for (const input of invalidInputs) {
      await expect(ipc.invoke(input)).resolves.toEqual({ status: "unsupported" });
    }
    expect(ipc.resolvePath).not.toHaveBeenCalled();
    expect(ipc.getLocalPath).not.toHaveBeenCalled();
    expect(ipc.showItemInFolder).not.toHaveBeenCalled();
  });

  it("checks the controller sender before resolving or revealing a file", async () => {
    const assertControllerSender = jest.fn(() => {
      throw new Error("controller only");
    });
    const resolvePath = jest.fn();
    const ipc = register({ assertControllerSender, resolvePath });

    await expect(
      Promise.resolve(
        ipc.invoke({ kind: "local-asset", assetId: "image-1" }),
      ),
    ).rejects.toThrow("controller only");
    expect(assertControllerSender).toHaveBeenCalledWith(ipc.sender);
    expect(resolvePath).not.toHaveBeenCalled();
    expect(ipc.showItemInFolder).not.toHaveBeenCalled();
  });

  it("returns a structured failure if the native shell cannot reveal the file", async () => {
    const filePath = join(tempDir, "managed.png");
    await writeFile(filePath, "image");
    const showItemInFolder = jest.fn(() => {
      throw new Error("shell unavailable");
    });
    const ipc = register({
      resolvePath: jest.fn().mockResolvedValue({ path: filePath }),
      showItemInFolder,
    });

    await expect(
      ipc.invoke({ kind: "local-asset", assetId: "managed-image-1" }),
    ).resolves.toEqual({ status: "failed" });
    expect(showItemInFolder).toHaveBeenCalledWith(filePath);
  });
});
