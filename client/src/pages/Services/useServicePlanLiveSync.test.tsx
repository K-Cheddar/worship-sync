import React from "react";
import { act, renderHook } from "@testing-library/react";
import { GlobalInfoContext } from "../../context/globalInfo";
import { createMockGlobalContext } from "../../test/mocks";
import type { AuthenticatedSseHandlers } from "../../utils/authenticatedSse";
import { useServicePlanLiveSync } from "./useServicePlanLiveSync";
import { isRestrictedAuthorizationLeaseFresh } from "../../utils/restrictedAuthorizationLease";

const mockConnections: Array<{
  path: string;
  handlers: AuthenticatedSseHandlers;
  close: jest.Mock;
}> = [];

const mockConnectAuthenticatedSse = jest.fn(
  (path: string, handlers: AuthenticatedSseHandlers) => {
    const close = jest.fn();
    mockConnections.push({ path, handlers, close });
    return close;
  },
);

jest.mock("../../utils/authenticatedSse", () => ({
  connectAuthenticatedSse: (...args: unknown[]) =>
    mockConnectAuthenticatedSse(...(args as [string, AuthenticatedSseHandlers])),
}));

const createWrapper = (
  getContext: () => ReturnType<typeof createMockGlobalContext>,
) =>
  ({ children }: React.PropsWithChildren) =>
    React.createElement(
      GlobalInfoContext.Provider,
      {
        value: getContext() as React.ContextType<typeof GlobalInfoContext>,
      },
      children,
    );

describe("useServicePlanLiveSync", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockConnections.length = 0;
    mockConnectAuthenticatedSse.mockClear();
  });

  it("renews the Services cache lease after a successful server authorization check", () => {
    renderHook(() => useServicePlanLiveSync("church-1", jest.fn(), true), {
      wrapper: createWrapper(() => createMockGlobalContext({ userId: "user-1" })),
    });
    const serverNow = Date.now();
    act(() => mockConnections[0].handlers.onMessage(JSON.stringify({
      type: "authorization-verified",
      churchId: "church-1",
      serverNow,
      leaseExpiresAt: serverNow + 24 * 60 * 60 * 1000,
    })));
    expect(isRestrictedAuthorizationLeaseFresh({
      capability: "services",
      churchId: "church-1",
      subjectId: "human:user-1",
    })).toBe(true);
  });

  it("opens the Services stream and forwards plan invalidations", async () => {
    const onMessage = jest.fn();
    const { result } = renderHook(() =>
      useServicePlanLiveSync("church-1", onMessage, true),
    );

    expect(mockConnections).toHaveLength(1);
    expect(mockConnections[0].path).toBe(
      "api/churches/church-1/services/stream",
    );
    expect(result.current.connectionState).toBe("connecting");

    const event = {
      type: "service-plan-updated",
      churchId: "church-1",
      planKey: "sunday@2026-11-01",
    };
    await act(async () => {
      mockConnections[0].handlers.onMessage(JSON.stringify(event));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onMessage).toHaveBeenCalledWith(event);
  });

  it("does not acknowledge a revision until refresh succeeds and ignores an unchanged checkpoint", async () => {
    const onMessage = jest.fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true);
    renderHook(() => useServicePlanLiveSync("church-1", onMessage, true));
    const snapshot = {
      type: "stream-revisions",
      revisions: { teams: 2, "service-plans": 7, templates: 1 },
      trusted: true,
      initial: true,
    };

    await act(async () => {
      mockConnections[0].handlers.onMessage(JSON.stringify(snapshot));
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      mockConnections[0].handlers.onMessage(JSON.stringify({ ...snapshot, initial: false }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onMessage).toHaveBeenCalledTimes(3);
    expect(onMessage).toHaveBeenNthCalledWith(3, {
      type: "service-plans-invalidated",
      revision: 7,
    });

    await act(async () => {
      mockConnections[0].handlers.onMessage(JSON.stringify({
        ...snapshot,
        initial: false,
        revisions: { ...snapshot.revisions, "service-plans": 8 },
      }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onMessage).toHaveBeenCalledTimes(4);
  });

  it.each([
    [{ kind: "permission", status: 403 } as const, "unavailable", "permission"],
    [{ kind: "network" } as const, "disconnected", "network"],
  ])("classifies %s stream failure as %s", (failure, state, kind) => {
    const { result } = renderHook(() =>
      useServicePlanLiveSync("church-1", jest.fn(), true),
    );

    act(() => mockConnections[0].handlers.onError(failure));
    expect(result.current.connectionState).toBe(state);
    expect(result.current.connectionFailure).toBe(kind);
  });

  it("does not connect without Services view access", () => {
    const { result } = renderHook(() =>
      useServicePlanLiveSync("church-1", jest.fn(), false),
    );

    expect(mockConnections).toHaveLength(0);
    expect(result.current.connectionState).toBe("unavailable");
  });

  it("replaces the stream when church or authenticated identity changes", () => {
    let context = createMockGlobalContext({ churchId: "church-1" });
    const { rerender } = renderHook(
      ({ churchId }: { churchId: string }) =>
        useServicePlanLiveSync(churchId, jest.fn(), true),
      {
        initialProps: { churchId: "church-1" },
        wrapper: createWrapper(() => context),
      },
    );
    const first = mockConnections[0];

    context = { ...context, userId: "different-human" };
    rerender({ churchId: "church-2" });

    expect(first.close).toHaveBeenCalledTimes(1);
    expect(mockConnections).toHaveLength(2);
    expect(mockConnections[1].path).toContain("church-2");
  });

  it("ignores queued stream callbacks after unmount", () => {
    const onMessage = jest.fn();
    const { unmount } = renderHook(() =>
      useServicePlanLiveSync("church-1", onMessage, true),
    );
    const connection = mockConnections[0];

    unmount();
    act(() => {
      connection.handlers.onMessage(JSON.stringify({ type: "connected" }));
      connection.handlers.onOpen();
    });

    expect(connection.close).toHaveBeenCalledTimes(1);
    expect(onMessage).not.toHaveBeenCalled();
  });

  it("routes confirmed access loss through the consumer cleanup callback", async () => {
    const onMessage = jest.fn();
    const { result } = renderHook(() =>
      useServicePlanLiveSync("church-1", onMessage, true),
    );
    await act(async () => {
      mockConnections[0].handlers.onMessage(JSON.stringify({ type: "access-revoked" }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onMessage).toHaveBeenCalledWith({ type: "access-revoked" });
    expect(result.current.connectionState).toBe("unavailable");
    expect(mockConnections[0].close).toHaveBeenCalledTimes(1);
  });
});
