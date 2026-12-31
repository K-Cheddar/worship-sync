import type { BrowserWindow, IpcMain, WebContents } from "electron";
import { isTrustedControllerIpcSender } from "./ipcSenderAuthorization";

const MAX_FIND_QUERY_LENGTH = 500;
const MAX_FIND_SESSION_LENGTH = 100;

type FindRequest = {
  query: string;
  sessionId: string;
  forward: boolean;
  findNext: boolean;
};

type FindResult = {
  activeMatchOrdinal: number;
  matches: number;
  finalUpdate: boolean;
};

type IpcEvent = { sender: Pick<WebContents, "id"> };

const isValidSessionId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= MAX_FIND_SESSION_LENGTH;

const parseFindRequest = (value: unknown): FindRequest | null => {
  if (!value || typeof value !== "object") return null;
  const request = value as Partial<FindRequest>;
  if (
    typeof request.query !== "string" ||
    request.query.length > MAX_FIND_QUERY_LENGTH ||
    !isValidSessionId(request.sessionId) ||
    typeof request.forward !== "boolean" ||
    typeof request.findNext !== "boolean"
  ) return null;
  return {
    query: request.query,
    sessionId: request.sessionId,
    forward: request.forward,
    findNext: request.findNext,
  };
};

export class ElectronFindInPageController {
  private activeSessionId: string | null = null;
  private readonly sessionsByRequestId = new Map<number, string>();
  private readonly onFoundInPage = (_event: unknown, result: FindResult & { requestId: number }) => {
    const sessionId = this.sessionsByRequestId.get(result.requestId);
    if (!sessionId || sessionId !== this.activeSessionId || this.webContents.isDestroyed()) return;
    this.webContents.send("find-in-page-result", {
      sessionId,
      activeMatchOrdinal: result.activeMatchOrdinal,
      matches: result.matches,
      finalUpdate: result.finalUpdate,
    });
    if (result.finalUpdate) this.sessionsByRequestId.delete(result.requestId);
  };

  constructor(private readonly webContents: WebContents) {
    webContents.on("found-in-page", this.onFoundInPage);
  }

  find(request: FindRequest): boolean {
    if (this.webContents.isDestroyed()) return false;
    this.activeSessionId = request.sessionId;
    this.sessionsByRequestId.clear();
    if (!request.query.trim()) {
      this.webContents.stopFindInPage("clearSelection");
      this.activeSessionId = null;
      return true;
    }
    const requestId = this.webContents.findInPage(request.query, {
      forward: request.forward,
      findNext: request.findNext,
    });
    this.sessionsByRequestId.set(requestId, request.sessionId);
    return true;
  }

  stop(sessionId: string): boolean {
    if (this.webContents.isDestroyed() || this.activeSessionId !== sessionId) return false;
    this.activeSessionId = null;
    this.sessionsByRequestId.clear();
    this.webContents.stopFindInPage("clearSelection");
    return true;
  }

  dispose(): void {
    if (!this.webContents.isDestroyed()) {
      this.webContents.removeListener("found-in-page", this.onFoundInPage);
      this.webContents.stopFindInPage("clearSelection");
    }
    this.activeSessionId = null;
    this.sessionsByRequestId.clear();
  }
}

export const registerElectronFindInPageIpc = (
  ipcMain: Pick<IpcMain, "handle">,
  getControllerWindow: () => BrowserWindow | null,
) => {
  const controllers = new WeakMap<WebContents, ElectronFindInPageController>();
  const getController = (event: IpcEvent) => {
    const window = getControllerWindow();
    if (!isTrustedControllerIpcSender(event.sender, window) || !window) return null;
    const webContents = window.webContents;
    let controller = controllers.get(webContents);
    if (!controller) {
      controller = new ElectronFindInPageController(webContents);
      controllers.set(webContents, controller);
      webContents.once("destroyed", () => controller?.dispose());
    }
    return controller;
  };

  ipcMain.handle("find-in-page", (event, rawRequest: unknown) => {
    const request = parseFindRequest(rawRequest);
    if (!request) return false;
    return getController(event)?.find(request) ?? false;
  });
  ipcMain.handle("stop-find-in-page", (event, rawSessionId: unknown) => {
    if (!isValidSessionId(rawSessionId)) return false;
    return getController(event)?.stop(rawSessionId) ?? false;
  });
};
