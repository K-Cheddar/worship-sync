import { act, render, screen, waitFor, cleanup } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { onValue } from "firebase/database";
import { GlobalInfoContext } from "./globalInfo";
import { ChurchServiceTimeZoneProvider } from "./churchServiceTimeZone";
import TimerDisplay from "../components/DisplayWindow/TimerDisplay";
import { createMockGlobalContext } from "../test/mocks";
import {
  toServiceDefinitionRecord,
  toServiceRuntimeRecord,
} from "../utils/serviceTimesPersistence";
import { setDisplayToken, setWorkstationToken } from "../utils/authStorage";
import { setServerTimeOffset } from "../utils/serverTime";
import { createServiceTime } from "../test/fixtures";
import type { ServiceTime } from "../types";

const mockConnectAuthenticatedSse = jest.fn();
jest.mock("../utils/authenticatedSse", () => ({
  connectAuthenticatedSse: (...args: unknown[]) =>
    mockConnectAuthenticatedSse(...args),
}));

jest.mock("firebase/database", () => ({
  ...jest.requireActual("firebase/database"),
  ref: jest.fn((_db, path) => path),
  onValue: jest.fn(),
}));

const service = createServiceTime({ id: "sunday", name: "Sunday", reccurence: "weekly", dayOfWeek: 0, time: "10:00" });

describe("paired output countdown production composition", () => {
  const fetchMock = jest.fn();
  const originalFetch = global.fetch;
  let configured = true;
  let zone = "America/New_York";
  let rejected = false;
  let revision = "revision-test";
  let realtimeServices: ServiceTime[] = [service];
  let streamConnections: Array<{
    path: string;
    handlers: { onMessage: (message: string) => void };
    extraHeaders?: Record<string, string>;
  }>;
  beforeEach(() => {
    configured = true; zone = "America/New_York"; rejected = false; revision = "revision-test";
    realtimeServices = [service];
    streamConnections = [];
    localStorage.clear();
    setDisplayToken("paired-display-credential");
    global.fetch = fetchMock;
    mockConnectAuthenticatedSse.mockReset().mockImplementation((
      path: string,
      handlers: { onMessage: (message: string) => void },
      extraHeaders?: Record<string, string>,
    ) => {
      streamConnections.push({ path, handlers, extraHeaders });
      return jest.fn();
    });
    fetchMock.mockReset().mockImplementation(async () => {
      const payload = rejected
        ? { error: "Server unavailable" }
        : {
            success: true,
            serviceTimeZone: configured ? zone : null,
            isConfigured: configured,
            serviceTimeZoneRevision: revision,
          };
      return new Response(JSON.stringify(payload), {
        status: rejected ? 503 : 200,
        headers: { "content-type": "application/json" },
      });
    });
    jest.mocked(onValue).mockImplementation((reference, callback) => {
      const path = String(reference);
      let value: unknown = null;
      if (path.endsWith("/servicePersistence/protocolVersion")) {
        value = 1;
      } else if (path.endsWith("/serviceDefinitions")) {
        value = Object.fromEntries(realtimeServices.map((entry) => [entry.id,
          toServiceDefinitionRecord(entry, {
            revision: 1, generation: 1,
            updatedAt: entry.updatedAt || "2026-12-07T00:00:00.000Z",
          }),
        ]));
      } else if (path.endsWith("/serviceRuntime")) {
        value = Object.fromEntries(realtimeServices.flatMap((entry) => {
          const hasRuntime = entry.overrideDateTimeISO || entry.color || entry.background ||
            entry.position || entry.nameFontSize || entry.timeFontSize || entry.shouldShowName !== undefined;
          return hasRuntime ? [[entry.id, toServiceRuntimeRecord(entry.id, entry, {
            revision: 1, generation: 1,
            updatedAt: entry.updatedAt || "2026-12-07T00:00:00.000Z",
          })]] : [];
        }));
      } else if (path.endsWith("/servicePlanningDetails")) {
        value = {};
      } else if (path.endsWith("/services")) {
        value = realtimeServices;
      }
      if (typeof callback === "function") callback({ val: () => value } as never);
      return jest.fn();
    });
  });
  afterEach(() => {
    cleanup(); setServerTimeOffset(0); localStorage.clear(); global.fetch = originalFetch; jest.restoreAllMocks();
  });
  const mount = (sessionKind: "human" | "workstation" | "display", surface: string, services: ServiceTime[] = [service]) => {
    realtimeServices = services;
    const initialState = { undoable: { present: { serviceTimes: { list: sessionKind === "display" ? [] : services, isInitialized: sessionKind !== "display" } } } };
    const store = configureStore({ reducer: (state = initialState) => state });
    const value = createMockGlobalContext({ churchId: "church-a", sessionKind, loginState: "success" });
    return render(<Provider store={store}>
      <GlobalInfoContext.Provider value={value as React.ContextType<typeof GlobalInfoContext>}>
        <ChurchServiceTimeZoneProvider>
          <div role="status" aria-label={surface}><TimerDisplay words="{{service-time}}" /></div>
        </ChurchServiceTimeZoneProvider>
      </GlobalInfoContext.Provider>
    </Provider>);
  };
  it.each(["2026-11-07T16:30", "2026-11-07T21:30:00.000Z"])("renders the same one-time countdown on every surface for %s", async (dateTimeISO) => {
    const oneTime = createServiceTime({ id: "book-launch", name: "Book Launch 2026", reccurence: "one_time", dateTimeISO });
    jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-07T20:30:00.000Z") - 30_000);
    setServerTimeOffset(30_000);
    realtimeServices = [oneTime];
    for (const [kind, surface] of [["human", "controller"], ["workstation", "workstation"], ["display", "monitor"], ["display", "projector"], ["display", "stream"], ["display", "aux"]] as const) {
      setDisplayToken(kind === "display" ? "paired-display-credential" : "");
      setWorkstationToken(kind === "workstation" ? "workstation-credential" : "");
      const view = mount(kind, surface, [oneTime]);
      await waitFor(() => expect(screen.getByRole("status", { name: surface })).toHaveTextContent("1:00:00"));
      view.unmount();
    }
  });
  it.each([
    ["2026-07-12T13:00:00Z", "2026-07-12T14:00:00Z"],
    ["2026-01-11T14:00:00Z", "2026-01-11T15:00:00Z"],
  ])("resolves weekly 10:00 New York consistently from %s to %s", async (now, target) => {
    jest.spyOn(Date, "now").mockReturnValue(Date.parse(now) - 30_000);
    setServerTimeOffset(30_000);
    for (const [kind, surface] of [["human", "controller"], ["workstation", "workstation"], ["display", "monitor"], ["display", "projector"], ["display", "stream"], ["display", "aux"]] as const) {
      setDisplayToken(kind === "display" ? "paired-display-credential" : "");
      setWorkstationToken(kind === "workstation" ? "workstation-credential" : "");
      const view = mount(kind, surface);
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(screen.getByRole("status", { name: surface })).toHaveTextContent("1:00:00");
      expect(new Date(target).getTime() - (Date.now() + 30_000)).toBe(3_600_000);
      view.unmount();
    }
    expect(mockConnectAuthenticatedSse).toHaveBeenCalledWith(
      "api/churches/church-a/service-time-zone/stream",
      expect.any(Object),
      { "x-display-token": "paired-display-credential" },
    );
    expect(onValue).toHaveBeenCalledWith("churches/church-a/data/servicePersistence/protocolVersion", expect.any(Function), expect.any(Function));
    expect(onValue).toHaveBeenCalledWith("churches/church-a/data/serviceDefinitions", expect.any(Function), expect.any(Function));
    expect(onValue).toHaveBeenCalledWith("churches/church-a/data/serviceRuntime", expect.any(Function), expect.any(Function));
  });
  it.each(["monitor", "projector", "stream", "aux"])(
    "%s display subscribes only to the operational service projection",
    async (surface) => {
      jest.mocked(onValue).mockClear();
      const view = mount("display", surface);
      await waitFor(() => expect(jest.mocked(onValue).mock.calls.some(([reference]) =>
        String(reference) === "churches/church-a/data/servicePersistence/protocolVersion",
      )).toBe(true));

      const subscribedPaths = jest.mocked(onValue).mock.calls.map(([reference]) => String(reference));
      expect(subscribedPaths).toContain("churches/church-a/data/servicePersistence/protocolVersion");
      expect(subscribedPaths).toContain("churches/church-a/data/serviceDefinitions");
      expect(subscribedPaths).toContain("churches/church-a/data/serviceRuntime");
      expect(subscribedPaths).not.toContain("churches/church-a/data/servicePlanningDetails");
      view.unmount();
    },
  );
  it("adopts revision events, retains the last zone after a read failure, and recovers on the next change", async () => {
    jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-07-12T13:00:00Z"));
    configured = false;
    mount("display", "monitor");
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByRole("status")).toHaveTextContent("--:--");

    configured = true;
    revision = "revision-new-york";
    await act(async () => {
      streamConnections[0].handlers.onMessage(JSON.stringify({
        type: "service-time-zone-revision",
        churchId: "church-a",
        serviceTimeZoneRevision: revision,
      }));
    });
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/^(?:1:00:00|59:59)$/));

    rejected = true;
    revision = "revision-failed-read";
    await act(async () => {
      streamConnections[0].handlers.onMessage(JSON.stringify({
        type: "service-time-zone-revision",
        churchId: "church-a",
        serviceTimeZoneRevision: revision,
      }));
      await Promise.resolve();
    });
    expect(screen.getByRole("status")).toHaveTextContent("1:00:00");

    rejected = false; zone = "America/Chicago";
    revision = "revision-chicago";
    await act(async () => {
      streamConnections[0].handlers.onMessage(JSON.stringify({
        type: "service-time-zone-revision",
        churchId: "church-a",
        serviceTimeZoneRevision: revision,
      }));
    });
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("2:00:00"));
  });
});
