import { Capacitor, registerPlugin } from "@capacitor/core";

type ExternalUrlPlugin = {
  openReleaseDownload(options: { url: string }): Promise<{ opened: boolean }>;
};

const ExternalUrl = registerPlugin<ExternalUrlPlugin>("ExternalUrl");

/** Opens a verified Android APK in the device's system browser or a regular browser tab. */
export const openAndroidReleaseDownload = async (url: string): Promise<void> => {
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android") {
    await ExternalUrl.openReleaseDownload({ url });
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
};
