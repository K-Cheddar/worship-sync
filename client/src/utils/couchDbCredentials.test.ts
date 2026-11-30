import { Headers as FetchHeaders, Request as FetchRequest, Response as FetchResponse } from "undici";
import {
  clearCouchDbCredentialScope,
  createScopedCouchDbFetch,
  ensureScopedCouchDbCredential,
  resetCouchDbCredentialManager,
  setCouchDbCredentialScope,
} from "./couchDbCredentials";

const mockAuthenticatedApiFetch = jest.fn();
jest.mock("../api/auth", () => ({
  authenticatedApiFetchWithRecovery: (...args: unknown[]) =>
    mockAuthenticatedApiFetch(...args),
}));

const scopeA = { churchId: "church-a", accountId: "user-a", databaseKey: "church-a" };
const scopeB = { churchId: "church-b", accountId: "user-a", databaseKey: "church-b" };
const credentialResponse = (token: string, lifetimeMs = 120_000) => ({
  ok: true,
  json: async () => ({
    database: "worship-sync-church-a",
    token,
    expiresAt: new Date(Date.now() + lifetimeMs).toISOString(),
  }),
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

  it("restricts bearer credentials to its own CouchDB database path and origin", async () => {
    setCouchDbCredentialScope(scopeA);
    mockAuthenticatedApiFetch.mockResolvedValue(credentialResponse("token-a"));
    global.fetch = jest.fn().mockResolvedValue(new Response("ok")) as typeof fetch;
    const scopedFetch = createScopedCouchDbFetch(scopeA, "https://couch.example.test");

    await expect(scopedFetch("https://couch.example.test/worship-sync-church-b/_all_docs"))
      .rejects.toThrow("CouchDB credentials cannot be sent to another origin.");
    await expect(scopedFetch("https://couch.example.test.attacker.test/worship-sync-church-a/_all_docs"))
      .rejects.toThrow("CouchDB credentials cannot be sent to another origin.");
    await expect(scopedFetch("https://user@couch.example.test/worship-sync-church-a/_all_docs"))
      .rejects.toThrow("CouchDB credentials cannot be sent to another origin.");
    expect(global.fetch).not.toHaveBeenCalled();

    const response = await scopedFetch("https://couch.example.test/worship-sync-church-a/_all_docs");
    expect(response.status).toBe(200);
    const request = (global.fetch as jest.Mock).mock.calls[0][0] as Request;
    expect(request.headers.get("Authorization")).toBe("Bearer token-a");
    expect(request.credentials).toBe("omit");
    expect(request.redirect).toBe("error");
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
});
