export const NATIVE_AUTH_CALLBACK_URL = "worshipsync://auth/callback";

/** The registered URI carries only an opaque broker request id, never a token or secret. */
export const buildNativeAuthCallbackUrl = (desktopAuthId: string): string =>
  `${NATIVE_AUTH_CALLBACK_URL}?desktopAuthId=${encodeURIComponent(desktopAuthId)}`;

export const parseNativeAuthCallbackUrl = (value: string): string | null => {
  try {
    const url = new URL(value);
    if (
      url.protocol !== "worshipsync:" ||
      url.hostname !== "auth" ||
      url.pathname !== "/callback" ||
      url.username ||
      url.password ||
      url.port ||
      url.hash ||
      [...url.searchParams.keys()].some((key) => key !== "desktopAuthId")
    ) return null;
    const ids = url.searchParams.getAll("desktopAuthId");
    const id = ids[0]?.trim() ?? "";
    return ids.length === 1 && id.length > 0 && id.length <= 200 ? id : null;
  } catch {
    return null;
  }
};
