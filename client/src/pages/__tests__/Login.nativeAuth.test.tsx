import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import * as authApi from "../../api/auth";
import { GlobalInfoContext } from "../../context/globalInfo";
import { createMockGlobalContext } from "../../test/mocks";
import * as secureNativeStorage from "../../utils/secureNativeStorage";
import Login from "../Login";

jest.mock("@capacitor/app", () => {
  const listeners = new Map<string, (payload: unknown) => void>();
  return {
    App: {
      addListener: jest.fn(async (event: string, listener: (payload: unknown) => void) => {
        listeners.set(event, listener);
        return { remove: jest.fn(() => listeners.delete(event)) };
      }),
      getLaunchUrl: jest.fn(async () => null),
      __listeners: listeners,
    },
  };
});

jest.mock("@capacitor/browser", () => ({
  Browser: { open: jest.fn(async () => undefined), close: jest.fn(async () => undefined) },
}));

jest.mock("../../utils/secureNativeStorage", () => {
  const values = new Map<string, string>();
  return {
    __values: values,
    initializeNativeSecureStorage: jest.fn(async () => undefined),
    getNativeSecureString: jest.fn(async (key: string) => values.get(key) ?? null),
    setNativeSecureString: jest.fn(async (key: string, value: string) => { values.set(key, value); }),
    removeNativeSecureValue: jest.fn(async (key: string) => { values.delete(key); }),
  };
});

const nativeValues = (secureNativeStorage as unknown as { __values: Map<string, string> }).__values;
const appListeners = (App as typeof App & { __listeners: Map<string, (payload: unknown) => void> }).__listeners;
const completeDesktopExchange = jest.fn(async () => true);

const ContextProvider = ({ children }: { children: ReactNode }) => {
  const context = createMockGlobalContext({
    loginState: "idle",
    sessionKind: null,
    user: "",
    userId: "",
    completeDesktopExchange,
  });
  return <GlobalInfoContext.Provider value={context as never}>{children}</GlobalInfoContext.Provider>;
};

describe("native browser sign-in handoff", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    nativeValues.clear();
    appListeners.clear();
    localStorage.clear();
    sessionStorage.clear();
    completeDesktopExchange.mockClear().mockResolvedValue(true);
    Object.defineProperty(window, "Capacitor", {
      configurable: true,
      value: { isNativePlatform: () => true, getPlatform: () => "android" },
    });
    jest.spyOn(authApi, "startDesktopAuth").mockResolvedValue({
      success: true,
      clientType: "capacitor",
      desktopAuthId: "native-request-1",
      desktopAuthSecret: "native-request-secret",
      browserUrl: "https://www.worshipsync.net/login?desktopAuthId=native-request-1&provider=google",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      pollIntervalMs: 60_000,
    });
    jest.spyOn(authApi, "getDesktopAuthStatus").mockResolvedValue({
      success: true,
      status: "pending",
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete (window as Window & { Capacitor?: unknown }).Capacitor;
  });

  it("opens the system browser and completes only the matching native callback", async () => {
    render(
      <MemoryRouter initialEntries={["/login"]}>
        <ContextProvider><Login /></ContextProvider>
      </MemoryRouter>,
    );

    await userEvent.click(await screen.findByRole("button", { name: "Continue with Google" }));
    await waitFor(() => expect(Browser.open).toHaveBeenCalledWith({
      url: "https://www.worshipsync.net/login?desktopAuthId=native-request-1&provider=google",
    }));

    const savedEntry = [...nativeValues.entries()].find(([key]) => key.includes("pending_desktop_auth"));
    expect(savedEntry).toBeDefined();
    expect(savedEntry?.[1]).toContain("native-request-secret");
    expect(localStorage.getItem("worshipsync_native_pending_desktop_auth")).toBeNull();
    expect(sessionStorage.getItem("worshipsync_native_pending_desktop_auth")).toBeNull();

    const getStatus = jest.mocked(authApi.getDesktopAuthStatus);
    const callsBeforeMismatchedCallback = getStatus.mock.calls.length;
    await waitFor(() => expect(appListeners.has("appUrlOpen")).toBe(true));
    await act(async () => {
      appListeners.get("appUrlOpen")?.({ url: "worshipsync://auth/callback?desktopAuthId=another-request" });
    });
    expect(getStatus).toHaveBeenCalledTimes(callsBeforeMismatchedCallback);
    expect(Browser.close).not.toHaveBeenCalled();

    getStatus.mockResolvedValueOnce({ success: true, status: "awaiting_exchange", exchangeCode: "one-time-code" });
    await act(async () => {
      appListeners.get("appUrlOpen")?.({ url: "worshipsync://auth/callback?desktopAuthId=native-request-1" });
    });

    await waitFor(() => expect(completeDesktopExchange).toHaveBeenCalledWith({
      desktopAuthId: "native-request-1",
      desktopAuthSecret: "native-request-secret",
      exchangeCode: "one-time-code",
      method: "google",
    }));
    expect(Browser.close).toHaveBeenCalled();
    await waitFor(() => expect(nativeValues.has("worshipsync_native_pending_desktop_auth")).toBe(false));
  });

  it("restores the secure request and completes a matching cold-launch callback", async () => {
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    nativeValues.set("worshipsync_native_pending_desktop_auth", JSON.stringify({
      desktopAuthId: "cold-request-1",
      desktopAuthSecret: "cold-request-secret",
      provider: "microsoft",
      browserUrl: "https://www.worshipsync.net/login?desktopAuthId=cold-request-1&provider=microsoft",
      expiresAt,
      pollIntervalMs: 60_000,
    }));
    jest.mocked(App.getLaunchUrl).mockResolvedValue({
      url: "worshipsync://auth/callback?desktopAuthId=cold-request-1",
    });
    jest.spyOn(authApi, "getDesktopAuthStatus").mockResolvedValue({
      success: true,
      status: "awaiting_exchange",
      exchangeCode: "cold-one-time-code",
    });

    render(
      <MemoryRouter initialEntries={["/login"]}>
        <ContextProvider><Login /></ContextProvider>
      </MemoryRouter>,
    );

    await waitFor(() => expect(completeDesktopExchange).toHaveBeenCalledWith({
      desktopAuthId: "cold-request-1",
      desktopAuthSecret: "cold-request-secret",
      exchangeCode: "cold-one-time-code",
      method: "microsoft",
    }));
    expect(jest.mocked(authApi.getDesktopAuthStatus)).toHaveBeenCalledWith({
      desktopAuthId: "cold-request-1",
      desktopAuthSecret: "cold-request-secret",
    });
    expect(Browser.close).toHaveBeenCalled();
    await waitFor(() => expect(nativeValues.has("worshipsync_native_pending_desktop_auth")).toBe(false));
  });
});
