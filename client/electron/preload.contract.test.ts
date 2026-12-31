import { contextBridge, ipcRenderer } from "electron";
import "./preload";
import type {
  ViewMediaInFolderReference,
  ViewMediaInFolderResult,
} from "../src/types/mediaReveal";

jest.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: jest.fn() },
  ipcRenderer: {
    invoke: jest.fn().mockResolvedValue({ status: "revealed" }),
    on: jest.fn(),
    removeListener: jest.fn(),
  },
  webUtils: { getPathForFile: jest.fn() },
}));

describe("preload View in folder capability", () => {
  const getExposedApi = () => {
    const expose = contextBridge.exposeInMainWorld as unknown as jest.Mock;
    const apiCall = expose.mock.calls.find(([key]) => key === "electronAPI");
    return apiCall?.[1] as {
      showMediaInFolder?: (
        reference: ViewMediaInFolderReference,
      ) => Promise<ViewMediaInFolderResult>;
    } | undefined;
  };

  it("exposes the typed native reveal method through a single renderer capability", async () => {
    const reference: ViewMediaInFolderReference = {
      kind: "local-asset",
      assetId: "local_image_1",
    };
    const api = getExposedApi();

    expect(typeof api?.showMediaInFolder).toBe("function");
    await api?.showMediaInFolder?.(reference);
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      "show-media-in-folder",
      reference,
    );
  });
});
