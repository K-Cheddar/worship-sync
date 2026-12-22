import {
  buildNativeAuthCallbackUrl,
  parseNativeAuthCallbackUrl,
} from "./nativeAuthCallback";

describe("native authentication callback", () => {
  it("round trips only the opaque desktop broker request id", () => {
    const url = buildNativeAuthCallbackUrl("desktop_auth_abc-123");
    expect(url).toBe("worshipsync://auth/callback?desktopAuthId=desktop_auth_abc-123");
    expect(parseNativeAuthCallbackUrl(url)).toBe("desktop_auth_abc-123");
  });

  it.each([
    "https://worshipsync.net/auth/callback?desktopAuthId=request",
    "worshipsync://auth/other?desktopAuthId=request",
    "worshipsync://other/callback?desktopAuthId=request",
    "worshipsync://auth/callback?desktopAuthId=request&token=secret",
    "worshipsync://auth/callback?desktopAuthId=one&desktopAuthId=two",
    "worshipsync://auth/callback?desktopAuthId=",
  ])("rejects an unexpected callback URL (%s)", (url) => {
    expect(parseNativeAuthCallbackUrl(url)).toBeNull();
  });
});
