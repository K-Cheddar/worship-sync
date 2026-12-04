const mockAuthenticatedStreamFetch = jest.fn();

jest.mock("../api/auth", () => ({
  authenticatedStreamFetch: (...args: unknown[]) =>
    mockAuthenticatedStreamFetch(...args),
}));

// Imports follow the mock so the stream client uses the controlled stream request.
// eslint-disable-next-line import/first
import {
  connectAuthenticatedSse,
  type AuthenticatedSseHandlers,
} from "./authenticatedSse";

const flushMicrotasks = async () => {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
};

const openResponse = (body: ReadableStream<Uint8Array>) =>
  new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });

const emptyHandlers = (): AuthenticatedSseHandlers => ({
  onOpen: jest.fn(),
  onMessage: jest.fn(),
  onError: jest.fn(),
});

describe("connectAuthenticatedSse", () => {
  beforeEach(() => {
    jest.useRealTimers();
    mockAuthenticatedStreamFetch.mockReset();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("opens with event-stream headers and dispatches messages across chunks", async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(": keep-alive\n\ndata: {\"type\":\"connected\","));
        controller.enqueue(encoder.encode("\"churchId\":\"church-1\"}\n\n"));
        controller.close();
      },
    });
    mockAuthenticatedStreamFetch.mockResolvedValue(openResponse(body));
    const handlers = emptyHandlers();

    const close = connectAuthenticatedSse(
      "api/churches/church-1/teams/stream",
      handlers,
    );
    await flushMicrotasks();

    expect(mockAuthenticatedStreamFetch).toHaveBeenCalledWith(
      "api/churches/church-1/teams/stream",
      expect.objectContaining({
        method: "GET",
        headers: { Accept: "text/event-stream" },
        signal: expect.any(AbortSignal),
      }),
      undefined,
    );
    expect(handlers.onOpen).toHaveBeenCalledTimes(1);
    expect(handlers.onMessage).toHaveBeenCalledWith(
      '{"type":"connected","churchId":"church-1"}',
    );
    close();
  });

  it("forwards optional display credentials without replacing SSE headers", async () => {
    mockAuthenticatedStreamFetch.mockResolvedValue(
      openResponse(new ReadableStream<Uint8Array>({ start() {} })),
    );
    const handlers = emptyHandlers();
    const close = connectAuthenticatedSse(
      "api/churches/church-1/service-time-zone/stream",
      handlers,
      { "x-display-token": "display-credential" },
    );
    await flushMicrotasks();

    expect(mockAuthenticatedStreamFetch).toHaveBeenCalledWith(
      "api/churches/church-1/service-time-zone/stream",
      expect.objectContaining({
        method: "GET",
        headers: { Accept: "text/event-stream" },
        signal: expect.any(AbortSignal),
      }),
      { "x-display-token": "display-credential" },
    );
    close();
  });

  it.each([
    [401, "authentication"],
    [403, "permission"],
  ] as const)(
    "stops retrying after %i %s responses",
    async (status, kind) => {
      jest.useFakeTimers();
      mockAuthenticatedStreamFetch.mockResolvedValue(
        new Response("denied", { status }),
      );
      const handlers = emptyHandlers();

      connectAuthenticatedSse("api/churches/church-1/restream/stream", handlers);
      await flushMicrotasks();

      expect(handlers.onError).toHaveBeenCalledWith({ kind, status });
      await jest.advanceTimersByTimeAsync(60000);
      expect(mockAuthenticatedStreamFetch).toHaveBeenCalledTimes(1);
    },
  );

  it("retries temporary server failures with a delay", async () => {
    jest.useFakeTimers();
    mockAuthenticatedStreamFetch
      .mockResolvedValueOnce(new Response("busy", { status: 503 }))
      .mockResolvedValueOnce(
        openResponse(new ReadableStream<Uint8Array>({ start() {} })),
      );
    const handlers = emptyHandlers();
    const close = connectAuthenticatedSse(
      "api/churches/church-1/restream/stream",
      handlers,
    );
    await flushMicrotasks();

    expect(handlers.onError).toHaveBeenCalledWith({
      kind: "http",
      status: 503,
      retryable: true,
    });
    expect(mockAuthenticatedStreamFetch).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(499);
    expect(mockAuthenticatedStreamFetch).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(mockAuthenticatedStreamFetch).toHaveBeenCalledTimes(2);
    expect(handlers.onOpen).toHaveBeenCalledTimes(1);

    close();
  });

  it("retries network interruptions and aborts the active request on cleanup", async () => {
    jest.useFakeTimers();
    mockAuthenticatedStreamFetch
      .mockRejectedValueOnce(new TypeError("network unavailable"))
      .mockImplementationOnce((_path: string, options: RequestInit) =>
        new Promise((_resolve, reject) => {
          options.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
      );
    const handlers = emptyHandlers();
    const close = connectAuthenticatedSse(
      "api/churches/church-1/teams/stream",
      handlers,
    );
    await flushMicrotasks();
    expect(handlers.onError).toHaveBeenCalledWith({ kind: "network" });

    await jest.advanceTimersByTimeAsync(500);
    expect(mockAuthenticatedStreamFetch).toHaveBeenCalledTimes(2);
    const [, options] = mockAuthenticatedStreamFetch.mock.calls[1];
    close();
    expect(options.signal.aborted).toBe(true);
    await flushMicrotasks();
    expect(handlers.onError).toHaveBeenCalledTimes(1);
  });
});
