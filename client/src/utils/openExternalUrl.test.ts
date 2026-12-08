import { openExternalUrl } from "./openExternalUrl";
import { Browser } from "@capacitor/browser";

jest.mock("@capacitor/browser", () => ({
  Browser: { open: jest.fn(async () => undefined) },
}));

describe("openExternalUrl", () => {
  const originalElectronFlag = window.__ELECTRON__;
  const originalElectronApi = window.electronAPI;
  const originalCapacitor = window.Capacitor;

  afterEach(() => {
    window.__ELECTRON__ = originalElectronFlag;
    window.electronAPI = originalElectronApi;
    window.Capacitor = originalCapacitor;
    jest.restoreAllMocks();
  });

  it("opens safe browser links in a new tab", async () => {
    const open = jest
      .spyOn(window, "open")
      .mockReturnValue({} as Window & typeof globalThis);

    await expect(openExternalUrl("https://example.test/resource")).resolves.toBe(
      true,
    );

    expect(open).toHaveBeenCalledWith(
      "https://example.test/resource",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("rejects unsafe schemes without opening the current page", async () => {
    const open = jest.spyOn(window, "open");
    const unsafeUrl = ["java", "script:alert(1)"].join("");

    await expect(openExternalUrl(unsafeUrl)).resolves.toBe(false);

    expect(open).not.toHaveBeenCalled();
  });

  it("uses the Electron external-link bridge for preview links", async () => {
    const openExternal = jest.fn().mockResolvedValue(true);
    window.__ELECTRON__ = true;
    window.electronAPI = {
      ...(originalElectronApi ?? {}),
      openExternalUrl: openExternal,
    } as typeof window.electronAPI;

    await expect(
      openExternalUrl("https://resource.example/file.pdf", {
        allowArbitraryHttps: true,
      }),
    ).resolves.toBe(true);

    expect(openExternal).toHaveBeenCalledWith(
      "https://resource.example/file.pdf",
      { allowArbitraryHttps: true },
    );
  });

  it("opens native preview links in the system browser", async () => {
    window.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => "android",
    } as typeof window.Capacitor;
    const open = jest.spyOn(window, "open");
    const browserOpen = jest.mocked(Browser.open);

    await expect(openExternalUrl("https://resource.example/song.pdf", {
      allowArbitraryHttps: true,
    })).resolves.toBe(true);

    expect(browserOpen).toHaveBeenCalledWith({ url: "https://resource.example/song.pdf" });
    expect(open).not.toHaveBeenCalled();
  });
});
