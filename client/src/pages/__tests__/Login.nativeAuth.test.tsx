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
import { setHumanApiToken } from "../../utils/authStorage";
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
    setNativeSecureStringIfCurrent: jest.fn(async (key: string, value: string, isCurrent: () => boolean) => {
      if (!isCurrent()) return false;
      values.set(key, value);
      if (!isCurrent()) {
        if (values.get(key) === value) values.delete(key);
        return false;
      }
      return true;
    }),
    removeNativeSecureValue: jest.fn(async (key: string) => { values.delete(key); }),
    removeNativeSecureValueIf: jest.fn(async (key: string, expectedValue: string) => {
      if (values.get(key) !== expectedValue) return false;
      values.delete(key);
      return true;
    }),
  };
});

const nativeValues = (secureNativeStorage as unknown as { __values: Map<string, string> }).__values;
const appListeners = (App as typeof App & { __listeners: Map<string, (payload: unknown) => void> }).__listeners;
const completeDesktopExchange = jest.fn(async () => true);
const resendEmailCode = jest.fn(async () => ({}));

const ContextProvider = ({
  children,
  overrides = {},
}: {
  children: ReactNode;
  overrides?: Parameters<typeof createMockGlobalContext>[0];
}) => {
  const context = createMockGlobalContext({
    loginState: "idle",
    sessionKind: null,
    user: "",
    userId: "",
    completeDesktopExchange,
    resendEmailCode,
    ...overrides,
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
    resendEmailCode.mockClear().mockResolvedValue({});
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

  it("ignores a callback for a canceled request after a replacement starts", async () => {
    jest.mocked(authApi.startDesktopAuth)
      .mockResolvedValueOnce({
        success: true,
        clientType: "capacitor",
        desktopAuthId: "old-request",
        desktopAuthSecret: "old-secret",
        browserUrl: "https://www.worshipsync.net/login?desktopAuthId=old-request&provider=google",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        pollIntervalMs: 60_000,
      })
      .mockResolvedValueOnce({
        success: true,
        clientType: "capacitor",
        desktopAuthId: "new-request",
        desktopAuthSecret: "new-secret",
        browserUrl: "https://www.worshipsync.net/login?desktopAuthId=new-request&provider=microsoft",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        pollIntervalMs: 60_000,
      });

    render(
      <MemoryRouter initialEntries={["/login"]}>
        <ContextProvider><Login /></ContextProvider>
      </MemoryRouter>,
    );

    await userEvent.click(await screen.findByRole("button", { name: "Continue with Google" }));
    await waitFor(() => expect(authApi.getDesktopAuthStatus).toHaveBeenCalledWith(expect.objectContaining({ desktopAuthId: "old-request" })));
    await screen.findByRole("button", { name: "Cancel" });
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await userEvent.click(await screen.findByRole("button", { name: "Continue with Microsoft" }));

    const getStatus = jest.mocked(authApi.getDesktopAuthStatus);
    await waitFor(() => expect(getStatus).toHaveBeenCalledWith(expect.objectContaining({ desktopAuthId: "new-request" })));
    const callsBeforeLateCallback = getStatus.mock.calls.length;
    await act(async () => {
      appListeners.get("appUrlOpen")?.({ url: "worshipsync://auth/callback?desktopAuthId=old-request" });
    });

    expect(getStatus).toHaveBeenCalledTimes(callsBeforeLateCallback);
    expect(await secureNativeStorage.getNativeSecureString("worshipsync_native_pending_desktop_auth")).toContain("new-request");
    expect(Browser.close).not.toHaveBeenCalled();
  });

  it("lets the user retry after native secure storage cannot restore a saved request", async () => {
    jest.mocked(secureNativeStorage.getNativeSecureString).mockRejectedValueOnce(new Error("Keychain unavailable"));

    render(
      <MemoryRouter initialEntries={["/login"]}>
        <ContextProvider><Login /></ContextProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Secure device storage is unavailable/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Continue with Google" }));

    await waitFor(() => expect(Browser.open).toHaveBeenCalled());
    expect(await secureNativeStorage.getNativeSecureString("worshipsync_native_pending_desktop_auth")).toContain("native-request-1");
  });

  it("transfers a required email-code challenge to the secure resend flow", async () => {
    jest.mocked(authApi.getDesktopAuthStatus)
      .mockResolvedValueOnce({ success: true, status: "pending" })
      .mockResolvedValueOnce({
        success: true,
        status: "requires_email_code",
        pendingAuthId: "native-email-challenge",
        verificationEmail: "person@example.com",
      });

    render(
      <MemoryRouter initialEntries={["/login"]}>
        <ContextProvider><Login /></ContextProvider>
      </MemoryRouter>,
    );

    await userEvent.click(await screen.findByRole("button", { name: "Continue with Google" }));
    await waitFor(() => expect(authApi.getDesktopAuthStatus).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(appListeners.has("appUrlOpen")).toBe(true));
    await act(async () => {
      appListeners.get("appUrlOpen")?.({ url: "worshipsync://auth/callback?desktopAuthId=native-request-1" });
    });

    expect(await screen.findByRole("heading", { name: "Check your email" })).toBeInTheDocument();
    expect(screen.getByText("person@example.com")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Verify device" })).toBeInTheDocument();
    await waitFor(() => expect(nativeValues.has("worshipsync_native_pending_desktop_auth")).toBe(false));
    const resendEntry = [...nativeValues.entries()].find(([key]) => key.includes("native_desktop_email_resend"));
    expect(resendEntry?.[1]).toContain("native-request-1");
    expect(resendEntry?.[1]).toContain("native-request-secret");
    expect(resendEmailCode).not.toHaveBeenCalled();
  });

  it("does not open the browser when saving the pending request to secure storage fails", async () => {
    jest.mocked(secureNativeStorage.setNativeSecureString).mockRejectedValueOnce(new Error("Keychain write failed"));

    render(
      <MemoryRouter initialEntries={["/login"]}>
        <ContextProvider><Login /></ContextProvider>
      </MemoryRouter>,
    );

    await userEvent.click(await screen.findByRole("button", { name: "Continue with Google" }));

    expect(await screen.findByText("Keychain write failed")).toBeInTheDocument();
    expect(Browser.open).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeEnabled();
  });

  it("retires a completed broker request after restart when this device has no usable session", async () => {
    nativeValues.set("worshipsync_native_pending_desktop_auth", JSON.stringify({
      desktopAuthId: "native-request-1",
      desktopAuthSecret: "native-request-secret",
      provider: "google",
      browserUrl: "https://www.worshipsync.net/login?desktopAuthId=native-request-1&provider=google",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      pollIntervalMs: 60_000,
    }));
    jest.mocked(authApi.getDesktopAuthStatus).mockResolvedValue({ success: true, status: "completed" });

    render(
      <MemoryRouter initialEntries={["/login"]}>
        <ContextProvider><Login /></ContextProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/could not restore a usable session on this device/)).toBeInTheDocument();
    await waitFor(() => expect(nativeValues.has("worshipsync_native_pending_desktop_auth")).toBe(false));
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeEnabled();
    expect(completeDesktopExchange).not.toHaveBeenCalled();
  });

  it("does not accept a restored session for a different account than the completed broker request", async () => {
    nativeValues.set("worshipsync_native_pending_desktop_auth", JSON.stringify({
      desktopAuthId: "native-request-1",
      desktopAuthSecret: "native-request-secret",
      provider: "google",
      browserUrl: "https://www.worshipsync.net/login?desktopAuthId=native-request-1&provider=google",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      pollIntervalMs: 60_000,
    }));
    await setHumanApiToken("previous-account-token");
    jest.mocked(authApi.getDesktopAuthStatus).mockResolvedValue({
      success: true,
      status: "completed",
      userId: "broker-account",
    });

    render(
      <MemoryRouter initialEntries={["/login"]}>
        <ContextProvider overrides={{
          loginState: "success",
          sessionKind: "human",
          userId: "previous-account",
        }}><Login /></ContextProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/different account than the one currently on this device/i)).toBeInTheDocument();
    await waitFor(() => expect(nativeValues.has("worshipsync_native_pending_desktop_auth")).toBe(false));
    expect(completeDesktopExchange).not.toHaveBeenCalled();
  });

  it("clears the matching secure request if exchange finalization finishes after Login unmounts", async () => {
    let resolveExchange!: (result: boolean) => void;
    completeDesktopExchange.mockImplementationOnce(() => new Promise((resolve) => { resolveExchange = resolve; }));
    jest.mocked(authApi.getDesktopAuthStatus)
      .mockResolvedValueOnce({ success: true, status: "pending" })
      .mockResolvedValueOnce({ success: true, status: "awaiting_exchange", exchangeCode: "deferred-code" });
    const view = render(
      <MemoryRouter initialEntries={["/login"]}>
        <ContextProvider><Login /></ContextProvider>
      </MemoryRouter>,
    );

    await userEvent.click(await screen.findByRole("button", { name: "Continue with Google" }));
    await waitFor(() => expect(appListeners.has("appUrlOpen")).toBe(true));
    await act(async () => {
      appListeners.get("appUrlOpen")?.({ url: "worshipsync://auth/callback?desktopAuthId=native-request-1" });
    });
    await waitFor(() => expect(resolveExchange).toBeDefined());
    view.unmount();
    await act(async () => { resolveExchange(true); });

    await waitFor(() => expect(nativeValues.has("worshipsync_native_pending_desktop_auth")).toBe(false));
  });
});
