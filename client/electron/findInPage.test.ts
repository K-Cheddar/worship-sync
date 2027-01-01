import { EventEmitter } from "node:events";
import type { BrowserWindow, WebContents } from "electron";
import {
  ElectronFindInPageController,
  registerElectronFindInPageIpc,
} from "./findInPage";

const makeWebContents = () => {
  const events = new EventEmitter();
  const webContents = Object.assign(events, {
    id: 7,
    isDestroyed: jest.fn(() => false),
    findInPage: jest.fn().mockReturnValueOnce(11).mockReturnValueOnce(12),
    stopFindInPage: jest.fn(),
    send: jest.fn(),
  }) as unknown as WebContents;
  return { events, webContents };
};

describe("ElectronFindInPageController", () => {
  it("delivers only current-session results and clears the active find", () => {
    const { events, webContents } = makeWebContents();
    const controller = new ElectronFindInPageController(webContents);
    controller.find({ query: "old cue", sessionId: "old", forward: true, findNext: false });
    controller.find({ query: "new cue", sessionId: "new", forward: true, findNext: false });

    events.emit("found-in-page", {}, {
      requestId: 11,
      activeMatchOrdinal: 1,
      matches: 3,
      finalUpdate: true,
    });
    expect(webContents.send).not.toHaveBeenCalled();

    events.emit("found-in-page", {}, {
      requestId: 12,
      activeMatchOrdinal: 2,
      matches: 4,
      finalUpdate: true,
    });
    expect(webContents.send).toHaveBeenCalledWith("find-in-page-result", {
      sessionId: "new",
      activeMatchOrdinal: 2,
      matches: 4,
      finalUpdate: true,
    });
    expect(controller.stop("old")).toBe(false);
    expect(controller.stop("new")).toBe(true);
    expect(webContents.stopFindInPage).toHaveBeenCalledWith("clearSelection");
  });

  it("passes Electron's start-search and existing-match navigation flags through", () => {
    const { webContents } = makeWebContents();
    const controller = new ElectronFindInPageController(webContents);

    controller.find({ query: "cue", sessionId: "search", forward: true, findNext: true });
    controller.find({ query: "cue", sessionId: "next", forward: true, findNext: false });
    controller.find({ query: "cue", sessionId: "previous", forward: false, findNext: false });

    expect(webContents.findInPage.mock.calls).toEqual([
      ["cue", { forward: true, findNext: true }],
      ["cue", { forward: true, findNext: false }],
      ["cue", { forward: false, findNext: false }],
    ]);
  });

  it("validates requests and authorizes IPC only for the controller renderer", () => {
    const { webContents } = makeWebContents();
    const controllerWindow = {
      isDestroyed: jest.fn(() => false),
      webContents,
    } as unknown as BrowserWindow;
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const ipcMain = {
      handle: jest.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
        handlers.set(channel, handler);
      }),
    };
    registerElectronFindInPageIpc(ipcMain as never, () => controllerWindow);
    const findHandler = handlers.get("find-in-page");

    expect(findHandler?.({ sender: { id: 8 } }, {
      query: "cue",
      sessionId: "session-a",
      forward: true,
      findNext: false,
    })).toBe(false);
    expect(findHandler?.({ sender: { id: webContents.id } }, {
      query: "x".repeat(501),
      sessionId: "session-a",
      forward: true,
      findNext: false,
    })).toBe(false);
    expect(findHandler?.({ sender: { id: webContents.id } }, {
      query: "cue",
      sessionId: "session-a",
      forward: true,
      findNext: false,
    })).toBe(true);
    expect(webContents.findInPage).toHaveBeenCalledTimes(1);
  });
});
