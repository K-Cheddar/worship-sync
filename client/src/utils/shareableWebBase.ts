const DEFAULT_PRODUCTION_WEB_BASE = "https://www.worshipsync.net";

export const resolveCapacitorShareableWebBase = (
  configuredWebBase?: string,
): string => {
  if (configuredWebBase) {
    try {
      const parsed = new URL(configuredWebBase);
      if (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        !parsed.username &&
        !parsed.password
      ) {
        return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
      }
    } catch {
      // Invalid optional configuration falls back to the build's public default.
    }
  }

  // Dev and staging share URLs must be explicit so a local WebView build does
  // not accidentally hand recipients a host-only development address.
  return DEFAULT_PRODUCTION_WEB_BASE;
};
