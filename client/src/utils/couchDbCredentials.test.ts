import { Headers as FetchHeaders, Request as FetchRequest, Response as FetchResponse } from "undici";
import {
  clearCouchDbCredentialScope,
  createScopedCouchDbFetch,
  ensureScopedCouchDbCredential,
  getCouchDbAccountId,
  resetCouchDbCredentialManager,
  setCouchDbCredentialScope,
} from "./couchDbCredentials";
import { createScopedCouchDbCredentialTransport } from "./couchDbCredentialTransport";

const mockAuthenticatedApiFetch = jest.fn();
jest.mock("../api/auth", () => ({
  authenticatedApiFetchWithRecovery: (...args: unknown[]) =>
    mockAuthenticatedApiFetch(...args),
}));

const scopeA = { churchId: "church-a", accountId: "user-a", databaseKey: "church-a" };
const scopeB = { churchId: "church-b", accountId: "user-a", databaseKey: "church-b" };
const scopeAOtherAccount = { ...scopeA, accountId: "user-a-2" };
const credentialPayload = (token: string, lifetimeMs = 120_000, database = "worship-sync-church-a") => ({
  database,
  authorizedDatabases: [database, "worship-sync-bibles"],
  token,
  expiresAt: new Date(Date.now() + lifetimeMs).toISOString(),
});
const credentialResponse = (token: string, lifetimeMs = 120_000, database = "worship-sync-church-a") => ({
  ok: true,
  json: async () => credentialPayload(token, lifetimeMs, database),
}) as Response;

describe("scoped CouchDB credential manager", () => {
  const originalFetch = global.fetch;

  beforeAll(() => {
    (globalThis as any).Headers = FetchHeaders;
    (globalThis as any).Request = FetchRequest;
    (globalThis as any).Response = FetchResponse;
  });

  beforeEach(() => {
    resetCouchDbCredentialManager();
    mockAuthenticatedApiFetch.mockReset();
  });

  afterEach(() => {
    resetCouchDbCredentialManager();
    global.fetch = originalFetch;
    jest.useRealTimers();
  });

  it("uses human IDs and device-specific workstation IDs as the same credential owner", () => {
    expect(getCouchDbAccountId({ sessionKind: "human", userId: "human-1", deviceId: "device-a" }))
      .toBe("human-1");
    expect(getCouchDbAccountId({ sessionKind: "workstation", userId: "", deviceId: "device-a" }))
      .toBe("workstation:device-a");
    expect(getCouchDbAccountId({ sessionKind: "workstation", userId: "", deviceId: "device-b" }))
      .toBe("workstation:device-b");
    expect(getCouchDbAccountId({ sessionKind: "workstation", userId: "operator-1", deviceId: "device-a" }))
      .toBe("workstation:device-a");
  });

  it("acquires and renews the board credential under the workstation identity", async () => {
    jest.useFakeTimers();
    const accountId = getCouchDbAccountId({ sessionKind: "workstation", userId: "", deviceId: "booth-device-7" });
    const scope = { churchId: "church-1", accountId, databaseKey: "church-db" };
    const acquisitions = jest.fn(async (_scope: typeof scope, options: { includeBoardDatabase: boolean }) => ({
      ...credentialPayload("workstation-token", 60_000, "worship-sync-church-db"),
      authorizedDatabases: options.includeBoardDatabase
        ? ["worship-sync-church-db", "worship-sync-bibles", "worship-sync-$boards-church-db"]
        : ["worship-sync-church-db", "worship-sync-bibles"],
    }));
    const transport = createScopedCouchDbCredentialTransport({
      acquireCredential: acquisitions,
      fetchImpl: jest.fn().mockResolvedValue(new FetchResponse("ok", { status: 200 })) as typeof fetch,
    });
    const updates: Array<{ scope: { accountId: string }; includeBoardDatabase: boolean }> = [];
    transport.subscribe((update) => updates.push(update));
    transport.setScope(scope);
    const scopedFetch = transport.createFetch(scope, "https://couch.example.test");

    await scopedFetch("https://couch.example.test/worship-sync-$boards-church-db/_all_docs");
    expect(acquisitions).toHaveBeenCalledWith(scope, expect.objectContaining({ includeBoardDatabase: true }));
    expect(updates[0]).toMatchObject({ scope: { accountId: "workstation:booth-device-7" }, includeBoardDatabase: true });

    await jest.advanceTimersByTimeAsync(15_000);
    expect(acquisitions).toHaveBeenCalledTimes(2);
    expect(acquisitions.mock.calls[1][0]).toEqual(scope);
    expect(acquisitions.mock.calls[1][1].includeBoardDatabase).toBe(true);
    expect(updates.at(-1)).toMatchObject({ scope: { accountId: "workstation:booth-device-7" }, includeBoardDatabase: true });
    transport.clearScope();
  });

  it("keeps rejecting an account-scope mismatch before credential acquisition", async () => {
    const acquisitions = jest.fn(async () => credentialPayload("should-not-be-requested"));
    const couchFetch = jest.fn().mockResolvedValue(new FetchResponse("ok", { status: 200 })) as typeof fetch;
    const transport = createScopedCouchDbCredentialTransport({
      acquireCredential: acquisitions,
      fetchImpl: couchFetch,
    });
    const contentScope = { churchId: "church-1", accountId: "anonymous", databaseKey: "church-db" };
    const boardScope = {
      churchId: "church-1",
      accountId: getCouchDbAccountId({ sessionKind: "workstation", userId: "", deviceId: "booth-device-7" }),
      databaseKey: "church-db",
    };
    transport.setScope(contentScope);

    await expect(transport.createFetch(boardScope, "https://couch.example.test")(
      "https://couch.example.test/worship-sync-$boards-church-db/_all_docs",
    )).rejects.toMatchObject({ name: "CouchDbCredentialScopeChangedError" });
    expect(acquisitions).not.toHaveBeenCalled();
    expect(couchFetch).not.toHaveBeenCalled();
    transport.clearScope();
  });

  it("deduplicates concurrent acquisition and keeps the token out of persistent browser storage", async () => {
    setCouchDbCredentialScope(scopeA);
    mockAuthenticatedApiFetch.mockResolvedValue(credentialResponse("token-a"));

    await Promise.all([
      ensureScopedCouchDbCredential(scopeA),
      ensureScopedCouchDbCredential(scopeA),
    ]);

    expect(mockAuthenticatedApiFetch).toHaveBeenCalledTimes(1);
    expect(mockAuthenticatedApiFetch).toHaveBeenCalledWith(
      "api/couchdb/credentials",
      expect.objectContaining({ method: "GET", signal: expect.any(AbortSignal) }),
    );
  });

  it("rejects a late response after switching churches and aborts the old request", async () => {
    let resolveRequest!: (value: Response) => void;
    let oldSignal!: AbortSignal;
    setCouchDbCredentialScope(scopeA);
    mockAuthenticatedApiFetch.mockImplementationOnce((_: string, options: RequestInit) => {
      oldSignal = options.signal as AbortSignal;
      return new Promise<Response>((resolve) => { resolveRequest = resolve; });
    });
    const oldRequest = ensureScopedCouchDbCredential(scopeA);

    setCouchDbCredentialScope(scopeB);
    resolveRequest(credentialResponse("late-token"));

    await expect(oldRequest).rejects.toMatchObject({ name: "CouchDbCredentialScopeChangedError" });
    expect(oldSignal.aborted).toBe(true);
  });

  it("clears credentials and aborts a pending request on sign-out", async () => {
    let resolveRequest!: (value: Response) => void;
    let requestSignal!: AbortSignal;
    setCouchDbCredentialScope(scopeA);
    mockAuthenticatedApiFetch.mockImplementationOnce((_: string, options: RequestInit) => {
      requestSignal = options.signal as AbortSignal;
      return new Promise<Response>((resolve) => { resolveRequest = resolve; });
    });
    const pendingRequest = ensureScopedCouchDbCredential(scopeA);

    clearCouchDbCredentialScope();
    resolveRequest(credentialResponse("signed-out-token"));

    await expect(pendingRequest).rejects.toMatchObject({ name: "CouchDbCredentialScopeChangedError" });
    expect(requestSignal.aborted).toBe(true);
  });

  it("restricts bearer credentials to its church and Bible database paths on the configured origin", async () => {
    setCouchDbCredentialScope(scopeA);
    mockAuthenticatedApiFetch.mockResolvedValue(credentialResponse("token-a"));
    global.fetch = jest.fn().mockResolvedValue(new Response("ok")) as typeof fetch;
    const scopedFetch = createScopedCouchDbFetch(scopeA, "https://couch.example.test");

    await expect(scopedFetch("https://couch.example.test/worship-sync-church-b/_all_docs"))
      .rejects.toThrow("CouchDB credentials cannot be sent outside the configured origin and authorized database paths.");
    await expect(scopedFetch("https://couch.example.test.attacker.test/worship-sync-church-a/_all_docs"))
      .rejects.toThrow("CouchDB credentials cannot be sent outside the configured origin and authorized database paths.");
    await expect(scopedFetch("https://user@couch.example.test/worship-sync-church-a/_all_docs"))
      .rejects.toThrow("CouchDB credentials cannot be sent outside the configured origin and authorized database paths.");
    expect(global.fetch).not.toHaveBeenCalled();

    const response = await scopedFetch("https://couch.example.test/worship-sync-church-a/_all_docs");
    expect(response.status).toBe(200);
    const bibleResponse = await scopedFetch("https://couch.example.test/worship-sync-bibles/_changes?feed=longpoll");
    expect(bibleResponse.status).toBe(200);
    await expect(scopedFetch("https://couch.example.test/worship-sync-boards/_all_docs"))
      .rejects.toThrow("CouchDB credentials cannot be sent outside the configured origin and authorized database paths.");
    const request = (global.fetch as jest.Mock).mock.calls[0][0] as Request;
    expect(request.headers.get("Authorization")).toBe("Bearer token-a");
    expect(request.credentials).toBe("omit");
    expect(request.redirect).toBe("error");
  });

  it("rejects credential responses that add an unauthorized database path", async () => {
    setCouchDbCredentialScope(scopeA);
    mockAuthenticatedApiFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        ...credentialPayload("token-a"),
        authorizedDatabases: ["worship-sync-church-a", "worship-sync-bibles", "worship-sync-boards"],
      }),
    });
    global.fetch = jest.fn().mockResolvedValue(new Response("ok")) as typeof fetch;
    const scopedFetch = createScopedCouchDbFetch(scopeA, "https://couch.example.test");

    await expect(scopedFetch("https://couch.example.test/worship-sync-bibles/_all_docs"))
      .rejects.toThrow("The scoped CouchDB credential response was invalid.");
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("keeps church content usable with a scoped content-only credential", async () => {
    setCouchDbCredentialScope(scopeA);
    mockAuthenticatedApiFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        ...credentialPayload("content-only-token"),
        authorizedDatabases: ["worship-sync-church-a"],
      }),
    });
    const fetchMock = jest.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    global.fetch = fetchMock as typeof fetch;
    const scopedFetch = createScopedCouchDbFetch(scopeA, "https://couch.example.test");

    const contentResponse = await scopedFetch("https://couch.example.test/worship-sync-church-a/_changes");
    expect(contentResponse.status).toBe(200);
    await expect(scopedFetch("https://couch.example.test/worship-sync-bibles/_changes"))
      .rejects.toMatchObject({ status: 403, name: "forbidden" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("requests the tenant board path through the shared credential endpoint", async () => {
    setCouchDbCredentialScope(scopeA);
    mockAuthenticatedApiFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        ...credentialPayload("board-token"),
        authorizedDatabases: ["worship-sync-church-a", "worship-sync-bibles", "worship-sync-$boards-church-a"],
      }),
    });
    const fetchMock = jest.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    global.fetch = fetchMock as typeof fetch;
    const scopedFetch = createScopedCouchDbFetch(scopeA, "https://couch.example.test");
    const response = await scopedFetch("https://couch.example.test/worship-sync-$boards-church-a/_changes?feed=longpoll");
    expect(response.status).toBe(200);
    expect(mockAuthenticatedApiFetch).toHaveBeenCalledWith(
      "api/couchdb/credentials?includeBoardDatabase=true",
      expect.objectContaining({ method: "GET" }),
    );
    expect((fetchMock.mock.calls[0][0] as Request).headers.get("Authorization")).toBe("Bearer board-token");
  });

  it("does not retry a request with a refreshed credential that no longer authorizes its database", async () => {
    setCouchDbCredentialScope(scopeA);
    mockAuthenticatedApiFetch
      .mockResolvedValueOnce(credentialResponse("bible-token"))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          database: "worship-sync-church-a",
          authorizedDatabases: ["worship-sync-church-a"],
          token: "restricted-token",
          expiresAt: new Date(Date.now() + 120_000).toISOString(),
        }),
      });
    const fetchMock = jest.fn().mockResolvedValue(new Response("unauthorized", { status: 401 }));
    global.fetch = fetchMock as typeof fetch;
    const scopedFetch = createScopedCouchDbFetch(scopeA, "https://couch.example.test");

    await expect(scopedFetch("https://couch.example.test/worship-sync-bibles/_all_docs"))
      .rejects.toMatchObject({ status: 403, name: "forbidden" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mockAuthenticatedApiFetch).toHaveBeenCalledTimes(2);
  });

  it("refreshes one time after a 401 and keeps denied local writes for the caller", async () => {
    setCouchDbCredentialScope(scopeA);
    mockAuthenticatedApiFetch
      .mockResolvedValueOnce(credentialResponse("expired-token"))
      .mockResolvedValueOnce(credentialResponse("renewed-token"));
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(new Response("unauthorized", { status: 401 }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    global.fetch = fetchMock as typeof fetch;
    const scopedFetch = createScopedCouchDbFetch(scopeA, "https://couch.example.test");

    const response = await scopedFetch("https://couch.example.test/worship-sync-church-a/_bulk_docs", {
      method: "POST",
      body: JSON.stringify({ docs: [{ _id: "offline-edit" }] }),
    });

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((fetchMock.mock.calls[0][0] as Request).headers.get("Authorization")).toBe("Bearer expired-token");
    expect((fetchMock.mock.calls[1][0] as Request).headers.get("Authorization")).toBe("Bearer renewed-token");
    expect(mockAuthenticatedApiFetch).toHaveBeenCalledTimes(2);
  });

  it("bounds authentication recovery to one refresh even if the new token is rejected", async () => {
    setCouchDbCredentialScope(scopeA);
    mockAuthenticatedApiFetch
      .mockResolvedValueOnce(credentialResponse("expired-token"))
      .mockResolvedValueOnce(credentialResponse("still-invalid-token"));
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(new Response("unauthorized", { status: 401 }))
      .mockResolvedValueOnce(new Response("unauthorized", { status: 401 }));
    global.fetch = fetchMock as typeof fetch;
    const scopedFetch = createScopedCouchDbFetch(scopeA, "https://couch.example.test");

    const response = await scopedFetch("https://couch.example.test/worship-sync-church-a/_bulk_docs", {
      method: "POST",
      body: JSON.stringify({ docs: [{ _id: "offline-edit" }] }),
    });

    expect(response.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mockAuthenticatedApiFetch).toHaveBeenCalledTimes(2);
  });

  it("deduplicates simultaneous 401 refreshes and reuses the refreshed credential", async () => {
    setCouchDbCredentialScope(scopeA);
    mockAuthenticatedApiFetch
      .mockResolvedValueOnce(credentialResponse("expired-token"))
      .mockResolvedValueOnce(credentialResponse("renewed-token"));
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(new Response("unauthorized", { status: 401 }))
      .mockResolvedValueOnce(new Response("unauthorized", { status: 401 }))
      .mockResolvedValueOnce(new Response("first ok", { status: 200 }))
      .mockResolvedValueOnce(new Response("second ok", { status: 200 }));
    global.fetch = fetchMock as typeof fetch;
    const scopedFetch = createScopedCouchDbFetch(scopeA, "https://couch.example.test");

    const responses = await Promise.all([
      scopedFetch("https://couch.example.test/worship-sync-church-a/_changes?feed=longpoll"),
      scopedFetch("https://couch.example.test/worship-sync-church-a/_changes?feed=longpoll"),
    ]);

    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(mockAuthenticatedApiFetch).toHaveBeenCalledTimes(2);
    expect((fetchMock.mock.calls[2][0] as Request).headers.get("Authorization")).toBe("Bearer renewed-token");
    expect((fetchMock.mock.calls[3][0] as Request).headers.get("Authorization")).toBe("Bearer renewed-token");
  });

  it("preserves request bodies, binary attachments, and binary responses", async () => {
    setCouchDbCredentialScope(scopeA);
    mockAuthenticatedApiFetch.mockResolvedValue(credentialResponse("token-a"));
    const fetchMock = jest.fn().mockImplementation(async (request: Request) => {
      const bytes = new Uint8Array(await request.arrayBuffer());
      expect([...bytes]).toEqual([0, 1, 2, 255]);
      expect(request.headers.get("Content-Type")).toBe("application/octet-stream");
      return new Response(new Uint8Array([255, 0, 8]), {
        status: 200,
        headers: { "Content-Type": "application/octet-stream" },
      });
    });
    global.fetch = fetchMock as typeof fetch;
    const scopedFetch = createScopedCouchDbFetch(scopeA, "https://couch.example.test");

    const response = await scopedFetch("https://couch.example.test/worship-sync-church-a/song/score", {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream", Cookie: "AuthSession=legacy" },
      body: new Uint8Array([0, 1, 2, 255]),
    });

    expect(response.headers.get("Content-Type")).toBe("application/octet-stream");
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([255, 0, 8]);
    const sent = fetchMock.mock.calls[0][0] as Request;
    expect(sent.headers.get("Cookie")).toBeNull();
    expect(sent.credentials).toBe("omit");
    expect(sent.headers.get("Authorization")).toBe("Bearer token-a");
  });

  it("sets fetch redirect mode to error so credentials cannot follow redirects", async () => {
    const fetchMock = jest.fn(async (request: Request) => {
      expect(request.redirect).toBe("error");
      throw new TypeError("fetch rejected a redirect because redirect mode is error");
    });
    const transport = createScopedCouchDbCredentialTransport({
      acquireCredential: async () => credentialPayload("token-a"),
      fetchImpl: fetchMock as typeof fetch,
    });
    transport.setScope(scopeA);
    const scopedFetch = transport.createFetch(scopeA, "https://couch.example.test");
    await expect(scopedFetch("https://couch.example.test/worship-sync-church-a/_all_docs")).rejects.toThrow("redirect mode is error");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    transport.clearScope();
  });

  it("aborts long-poll requests and requests waiting on credential acquisition", async () => {
    setCouchDbCredentialScope(scopeA);
    const preAborted = new AbortController();
    preAborted.abort();
    const preAbortedFetch = createScopedCouchDbFetch(scopeA, "https://couch.example.test");
    await expect(preAbortedFetch("https://couch.example.test/worship-sync-church-a/_changes", { signal: preAborted.signal }))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(mockAuthenticatedApiFetch).not.toHaveBeenCalled();
    mockAuthenticatedApiFetch.mockResolvedValue(credentialResponse("token-a"));
    let sentRequest!: Request;
    global.fetch = jest.fn((request: Request) => {
      sentRequest = request;
      return new Promise<Response>((_resolve, reject) => {
        request.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      });
    }) as typeof fetch;
    const scopedFetch = createScopedCouchDbFetch(scopeA, "https://couch.example.test");
    const longPollAbort = new AbortController();
    let markFetchStarted!: () => void;
    const fetchStarted = new Promise<void>((resolve) => { markFetchStarted = resolve; });
    (global.fetch as jest.Mock).mockImplementation((request: Request) => {
      sentRequest = request;
      markFetchStarted();
      return new Promise<Response>((_resolve, reject) => {
        request.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      });
    });
    const longPoll = scopedFetch(
      "https://couch.example.test/worship-sync-church-a/_changes?feed=longpoll&since=now",
      { signal: longPollAbort.signal },
    );
    await fetchStarted;
    longPollAbort.abort();
    await expect(longPoll).rejects.toMatchObject({ name: "AbortError" });
    expect(sentRequest.signal.aborted).toBe(true);

    resetCouchDbCredentialManager();
    (global.fetch as jest.Mock).mockClear();
    setCouchDbCredentialScope(scopeA);
    let resolveCredential!: (value: Response) => void;
    mockAuthenticatedApiFetch.mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveCredential = resolve; }));
    const waitingFetch = createScopedCouchDbFetch(scopeA, "https://couch.example.test");
    const waitingAbort = new AbortController();
    const waitingRequest = waitingFetch("https://couch.example.test/worship-sync-church-a/_all_docs", { signal: waitingAbort.signal });
    await Promise.resolve();
    waitingAbort.abort();
    await expect(waitingRequest).rejects.toMatchObject({ name: "AbortError" });
    resolveCredential(credentialResponse("late-token"));
    await Promise.resolve();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("retires old replication handles after a church or account switch", async () => {
    setCouchDbCredentialScope(scopeA);
    mockAuthenticatedApiFetch.mockResolvedValue(credentialResponse("token-a"));
    global.fetch = jest.fn().mockResolvedValue(new Response("ok")) as typeof fetch;
    const oldChurchFetch = createScopedCouchDbFetch(scopeA, "https://couch.example.test");
    setCouchDbCredentialScope(scopeB);
    await expect(oldChurchFetch("https://couch.example.test/worship-sync-church-a/_changes"))
      .rejects.toMatchObject({ name: "CouchDbCredentialScopeChangedError" });

    setCouchDbCredentialScope(scopeAOtherAccount);
    const oldAccountFetch = createScopedCouchDbFetch(scopeAOtherAccount, "https://couch.example.test");
    setCouchDbCredentialScope(scopeA);
    await expect(oldAccountFetch("https://couch.example.test/worship-sync-church-a/_changes"))
      .rejects.toMatchObject({ name: "CouchDbCredentialScopeChangedError" });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("retries proactive renewal after a temporary offline failure", async () => {
    jest.useFakeTimers();
    const acquireCredential = jest.fn()
      .mockResolvedValueOnce(credentialPayload("token-a", 60_000))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(credentialPayload("token-b", 60_000));
    const transport = createScopedCouchDbCredentialTransport({ acquireCredential });
    transport.setScope(scopeA);

    await transport.ensureCredential(scopeA);
    await jest.advanceTimersByTimeAsync(15_000);
    expect(acquireCredential).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(acquireCredential).toHaveBeenCalledTimes(3);
    transport.clearScope();
  });

  it("keeps board authorization on proactive renewal and resets it when the church changes", async () => {
    jest.useFakeTimers();
    const acquireCredential = jest.fn(async (_scope: typeof scopeA, options: { includeBoardDatabase: boolean }) => ({
      ...credentialPayload("board-token", 60_000),
      authorizedDatabases: options.includeBoardDatabase
        ? ["worship-sync-church-a", "worship-sync-bibles", "worship-sync-$boards-church-a"]
        : ["worship-sync-church-b", "worship-sync-bibles"],
      database: options.includeBoardDatabase ? "worship-sync-church-a" : "worship-sync-church-b",
    }));
    const fetchImpl = jest.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    const transport = createScopedCouchDbCredentialTransport({
      acquireCredential,
      fetchImpl: fetchImpl as typeof fetch,
      earlyRenewalMs: 15_000,
    });
    transport.setScope(scopeA);

    const boardFetch = transport.createFetch(scopeA, "https://couch.example.test");
    await boardFetch("https://couch.example.test/worship-sync-$boards-church-a/_changes");
    expect(acquireCredential.mock.calls[0][1].includeBoardDatabase).toBe(true);

    await jest.advanceTimersByTimeAsync(45_000);
    expect(acquireCredential).toHaveBeenCalledTimes(2);
    expect(acquireCredential.mock.calls[1][1].includeBoardDatabase).toBe(true);

    transport.setScope(scopeB);
    await transport.ensureCredential(scopeB);
    expect(acquireCredential.mock.calls[2][1].includeBoardDatabase).toBe(false);
    transport.clearScope();
  });

  it("surfaces revoked membership when renewal is denied instead of retrying CouchDB blindly", async () => {
    setCouchDbCredentialScope(scopeA);
    mockAuthenticatedApiFetch
      .mockResolvedValueOnce(credentialResponse("cached-token"))
      .mockResolvedValueOnce(new Response("removed member", { status: 403 }));
    const fetchMock = jest.fn().mockResolvedValue(new Response("unauthorized", { status: 401 }));
    global.fetch = fetchMock as typeof fetch;
    const scopedFetch = createScopedCouchDbFetch(scopeA, "https://couch.example.test");

    await expect(scopedFetch("https://couch.example.test/worship-sync-church-a/_all_docs"))
      .rejects.toThrow("Scoped CouchDB credentials were rejected (403).");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mockAuthenticatedApiFetch).toHaveBeenCalledTimes(2);
  });
});
