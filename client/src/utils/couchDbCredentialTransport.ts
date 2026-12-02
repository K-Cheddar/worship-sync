const EARLY_RENEWAL_MS = 45_000;
const RENEWAL_RETRY_MS = 30_000;
const REQUEST_RENEWAL_MARGIN_MS = 15_000;
const AUTH_RECOVERY_LIMIT = 1;
const CREDENTIAL_REQUEST_TIMEOUT_MS = 15_000;
export const BIBLE_DATABASE_NAME = "worship-sync-bibles";

export type CouchDbCredentialScope = {
  churchId: string;
  accountId: string;
  databaseKey: string;
};

type ScopedCredentialResponse = {
  database?: unknown;
  authorizedDatabases?: unknown;
  token?: unknown;
  expiresAt?: unknown;
};

type CachedCredential = {
  database: string;
  authorizedDatabases: string[];
  token: string;
  expiresAt: number;
  scopeId: string;
};

export type ScopedCouchDbCredentialUpdate = {
  scope: CouchDbCredentialScope;
  authorizedDatabases: string[];
  expiresAt: number;
  includeBoardDatabase: boolean;
};

type RequestFactory = (input: RequestInfo | URL, init?: RequestInit) => Request;

export class CouchDbCredentialScopeChangedError extends Error {
  constructor() {
    super("The active church changed while CouchDB credentials were being refreshed.");
    this.name = "CouchDbCredentialScopeChangedError";
  }
}

const normalizeDatabaseName = (databaseKey: string) => {
  const key = String(databaseKey || "").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,198}$/.test(key)) {
    throw new Error("The active content database is invalid.");
  }
  return key.startsWith("worship-sync-") ? key : `worship-sync-${key}`;
};

const boardDatabaseName = (databaseKey: string) => {
  const database = normalizeDatabaseName(databaseKey);
  return `worship-sync-$boards-${database.slice("worship-sync-".length)}`;
};

const getScopeId = (scope: CouchDbCredentialScope) => JSON.stringify([
  String(scope.churchId || "").trim(),
  String(scope.accountId || "").trim(),
  normalizeDatabaseName(scope.databaseKey),
]);

const abortError = (reason?: unknown) => {
  if (reason instanceof Error) return reason;
  if (typeof DOMException !== "undefined") return new DOMException("The operation was aborted.", "AbortError");
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
};

const throwIfAborted = (signal?: AbortSignal | null) => {
  if (signal?.aborted) throw abortError(signal.reason);
};

const waitForSignal = <T>(promise: Promise<T>, signal?: AbortSignal | null): Promise<T> => {
  throwIfAborted(signal);
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const onAbort = () => {
      cleanup();
      reject(abortError(signal.reason));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => { cleanup(); resolve(value); },
      (error) => { cleanup(); reject(error); },
    );
  });
};

const combineAbortSignals = (signals: Array<AbortSignal | null | undefined>) => {
  const controller = new AbortController();
  const listeners: Array<() => void> = [];
  for (const signal of signals.filter((value): value is AbortSignal => Boolean(value))) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      break;
    }
    const onAbort = () => controller.abort(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    listeners.push(() => signal.removeEventListener("abort", onAbort));
  }
  return {
    signal: controller.signal,
    cleanup: () => listeners.forEach((remove) => remove()),
  };
};

const validateCredential = (
  value: ScopedCredentialResponse,
  database: string,
  boardDatabase: string,
  now: number,
) => {
  const authorizedDatabases = Array.isArray(value?.authorizedDatabases)
    ? value.authorizedDatabases
    : [];
  const authorizationMatches = authorizedDatabases.every((authorized) => typeof authorized === "string") &&
    [
      [database],
      [database, BIBLE_DATABASE_NAME],
      [database, boardDatabase],
      [database, BIBLE_DATABASE_NAME, boardDatabase],
    ].some((expected) =>
      authorizedDatabases.length === expected.length &&
      expected.every((name) => authorizedDatabases.includes(name)),
    );
  const expiresAt = typeof value?.expiresAt === "string" ? Date.parse(value.expiresAt) : Number.NaN;
  if (
    value?.database !== database ||
    !authorizationMatches ||
    typeof value?.token !== "string" || !value.token ||
    !Number.isFinite(expiresAt) || expiresAt <= now ||
    expiresAt > now + 5 * 60_000 + 30_000
  ) {
    throw new Error("The scoped CouchDB credential response was invalid.");
  }
  return { database, authorizedDatabases: [...authorizedDatabases], token: value.token, expiresAt };
};

/**
 * Shared scoped credential lifecycle and fetch transport. The application
 * supplies its authenticated credential endpoint; integration tests inject a
 * local issuer and the same real CouchDB/PouchDB requests.
 */
export const createScopedCouchDbCredentialTransport = ({
  acquireCredential,
  fetchImpl = globalThis.fetch,
  RequestImpl = (input, init) => new globalThis.Request(input, init),
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  earlyRenewalMs = EARLY_RENEWAL_MS,
  renewalRetryMs = RENEWAL_RETRY_MS,
  requestRenewalMarginMs = REQUEST_RENEWAL_MARGIN_MS,
  requestTimeoutMs = CREDENTIAL_REQUEST_TIMEOUT_MS,
}: {
  acquireCredential: (scope: CouchDbCredentialScope, options: { signal: AbortSignal; includeBoardDatabase: boolean }) => Promise<ScopedCredentialResponse>;
  fetchImpl?: typeof fetch;
  RequestImpl?: RequestFactory;
  now?: () => number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  earlyRenewalMs?: number;
  renewalRetryMs?: number;
  requestRenewalMarginMs?: number;
  requestTimeoutMs?: number;
}) => {
  if (typeof acquireCredential !== "function") throw new TypeError("acquireCredential is required.");
  if (typeof fetchImpl !== "function" || typeof RequestImpl !== "function") {
    throw new TypeError("Fetch and Request implementations are required.");
  }

  let activeScopeId: string | null = null;
  let generation = 0;
  let activeScopeController: AbortController | null = null;
  let cachedCredential: CachedCredential | null = null;
  let refreshPromise: Promise<CachedCredential> | null = null;
  let refreshIncludesBoards = false;
  let boardAuthorizationRequested = false;
  let refreshController: AbortController | null = null;
  let renewalTimer: ReturnType<typeof setTimeout> | null = null;
  const credentialListeners = new Set<(update: ScopedCouchDbCredentialUpdate) => void>();

  const subscribe = (listener: (update: ScopedCouchDbCredentialUpdate) => void) => {
    credentialListeners.add(listener);
    return () => { credentialListeners.delete(listener); };
  };

  const clearRenewalTimer = () => {
    if (renewalTimer !== null) clearTimer(renewalTimer);
    renewalTimer = null;
  };

  const invalidateState = () => {
    generation += 1;
    cachedCredential = null;
    refreshPromise = null;
    refreshIncludesBoards = false;
    boardAuthorizationRequested = false;
    clearRenewalTimer();
    activeScopeController?.abort();
    activeScopeController = null;
    refreshController?.abort();
    refreshController = null;
  };

  const setScope = (scope: CouchDbCredentialScope | null) => {
    const nextScopeId = scope ? getScopeId(scope) : null;
    if (nextScopeId === activeScopeId) return;
    activeScopeId = nextScopeId;
    invalidateState();
    if (scope) activeScopeController = new AbortController();
  };

  const clearScope = () => {
    activeScopeId = null;
    invalidateState();
  };

  const assertCurrentScope = (scopeId: string, expectedGeneration: number) => {
    if (activeScopeId !== scopeId || generation !== expectedGeneration) {
      throw new CouchDbCredentialScopeChangedError();
    }
  };

  let requestCredential: (
    scope: CouchDbCredentialScope,
    scopeId: string,
    expectedGeneration: number,
    force: boolean,
    includeBoardDatabase?: boolean,
  ) => Promise<CachedCredential>;
  const scheduleRenewal = (
    scope: CouchDbCredentialScope,
    scopeId: string,
    expectedGeneration: number,
    credential: CachedCredential,
    delayMs: number,
  ) => {
    clearRenewalTimer();
    renewalTimer = setTimer(() => {
      renewalTimer = null;
      if (activeScopeId !== scopeId || generation !== expectedGeneration) return;
      void requestCredential(scope, scopeId, expectedGeneration, true).catch(() => {
        if (
          activeScopeId !== scopeId || generation !== expectedGeneration ||
          cachedCredential !== credential || now() >= credential.expiresAt
        ) return;
        const retryDelay = Math.min(renewalRetryMs, Math.max(1000, credential.expiresAt - now() - 1000));
        scheduleRenewal(scope, scopeId, expectedGeneration, credential, retryDelay);
      });
    }, Math.max(0, delayMs));
  };

  requestCredential = async (scope, scopeId, expectedGeneration, force, includeBoardDatabase = false) => {
    assertCurrentScope(scopeId, expectedGeneration);
    includeBoardDatabase = includeBoardDatabase || boardAuthorizationRequested;
    const expectedBoardDatabase = boardDatabaseName(scope.databaseKey);
    if (
      !force && cachedCredential?.scopeId === scopeId &&
      cachedCredential.expiresAt - now() > requestRenewalMarginMs &&
      (!includeBoardDatabase || cachedCredential.authorizedDatabases.includes(expectedBoardDatabase))
    ) return cachedCredential;
    if (refreshPromise) {
      const inFlight = refreshPromise;
      const canSatisfy = !includeBoardDatabase || refreshIncludesBoards;
      if (canSatisfy) return inFlight;
      try { await inFlight; } catch { /* A board-scoped refresh still gets its own attempt. */ }
      return requestCredential(scope, scopeId, expectedGeneration, force, includeBoardDatabase);
    }

    const controller = new AbortController();
    const timeoutId = setTimer(() => controller.abort(), requestTimeoutMs);
    refreshController = controller;
    refreshIncludesBoards = includeBoardDatabase;
    const promise = (async () => {
      let data: ScopedCredentialResponse;
      try {
        data = await acquireCredential(scope, { signal: controller.signal, includeBoardDatabase });
      } finally {
        clearTimer(timeoutId);
      }
      assertCurrentScope(scopeId, expectedGeneration);
      const credential = validateCredential(data, normalizeDatabaseName(scope.databaseKey), expectedBoardDatabase, now());
      const scopedCredential = { ...credential, scopeId };
      cachedCredential = scopedCredential;
      credentialListeners.forEach((listener) => {
        try {
          listener({
            scope: { ...scope },
            authorizedDatabases: [...scopedCredential.authorizedDatabases],
            expiresAt: scopedCredential.expiresAt,
            includeBoardDatabase,
          });
        } catch {
          // A UI observer must not fail credential acquisition or replication.
        }
      });
      const renewalDelay = scopedCredential.expiresAt - now() - earlyRenewalMs;
      scheduleRenewal(scope, scopeId, expectedGeneration, scopedCredential, renewalDelay);
      return scopedCredential;
    })();
    refreshPromise = promise;
    try {
      return await promise;
    } finally {
      if (refreshPromise === promise) refreshPromise = null;
      if (refreshController === controller) refreshController = null;
      if (!refreshPromise) refreshIncludesBoards = false;
    }
  };

  const currentCredential = async (
    scope: CouchDbCredentialScope,
    expectedGeneration: number,
    signal?: AbortSignal | null,
    force = false,
    includeBoardDatabase = false,
  ) => {
    const scopeId = getScopeId(scope);
    assertCurrentScope(scopeId, expectedGeneration);
    throwIfAborted(signal);
    const current = await waitForSignal(
      requestCredential(scope, scopeId, expectedGeneration, force, includeBoardDatabase),
      signal,
    );
    assertCurrentScope(scopeId, expectedGeneration);
    throwIfAborted(signal);
    return current;
  };

  const ensureCredential = async (scope: CouchDbCredentialScope) => {
    const scopeId = getScopeId(scope);
    assertCurrentScope(scopeId, generation);
    await requestCredential(scope, scopeId, generation, false);
  };

  const createFetch = (scope: CouchDbCredentialScope, baseUrl: string): typeof fetch => {
    const parsedBase = new URL(baseUrl);
    const localHttp = parsedBase.protocol === "http:" &&
      ["127.0.0.1", "localhost", "::1"].includes(parsedBase.hostname.replace(/^\[|\]$/g, ""));
    if (
      (parsedBase.protocol !== "https:" && !localHttp) ||
      parsedBase.username || parsedBase.password ||
      (parsedBase.pathname !== "/" && parsedBase.pathname !== "") ||
      parsedBase.search || parsedBase.hash
    ) {
      throw new Error("The configured CouchDB URL is invalid.");
    }
    const couchOrigin = parsedBase.origin;
    const database = normalizeDatabaseName(scope.databaseKey);
    const candidateDatabases = [database, BIBLE_DATABASE_NAME];
    const candidatePaths = new Map<string, string>();
    for (const name of [...candidateDatabases, boardDatabaseName(scope.databaseKey)]) {
      candidatePaths.set(`/${name}`, name);
      candidatePaths.set(`/${encodeURIComponent(name)}`, name);
    }
    const scopeId = getScopeId(scope);
    const handleGeneration = generation;

    return async (input: RequestInfo | URL, init: RequestInit = {}) => {
      assertCurrentScope(scopeId, handleGeneration);
      const requestUrl = typeof input === "object" && input !== null && "url" in input
        ? String(input.url)
        : String(input);
      const target = new URL(requestUrl, couchOrigin);
      const authorizedDatabase = [...candidatePaths.entries()].find(([databasePath]) =>
        target.pathname === databasePath || target.pathname.startsWith(`${databasePath}/`),
      )?.[1];
      if (target.origin !== couchOrigin || target.username || target.password || !authorizedDatabase) {
        throw new Error("CouchDB credentials cannot be sent outside the configured origin and authorized database paths.");
      }

        const template = RequestImpl(input, {
        ...init,
        credentials: "omit",
        redirect: "error",
      });
      const scopeSignal = activeScopeController?.signal;
      const waitSignal = combineAbortSignals([template.signal, scopeSignal]);
      try {
        const requiresBoardDatabase = authorizedDatabase === boardDatabaseName(scope.databaseKey);
        if (requiresBoardDatabase) boardAuthorizationRequested = true;
        let credential = await currentCredential(scope, handleGeneration, waitSignal.signal, false, requiresBoardDatabase);
        if (!credential.authorizedDatabases.includes(authorizedDatabase)) {
          const error = new Error("The scoped CouchDB credential does not authorize this database path.");
          Object.assign(error, { status: 403, name: "forbidden" });
          throw error;
        }
        const send = async (token: string) => {
          assertCurrentScope(scopeId, handleGeneration);
          throwIfAborted(waitSignal.signal);
          const combined = combineAbortSignals([template.signal, scopeSignal]);
          try {
            const request = RequestImpl(template.clone(), { signal: combined.signal });
            request.headers.delete("Cookie");
            request.headers.delete("Cookie2");
            request.headers.set("Authorization", `Bearer ${token}`);
            return await fetchImpl(request);
          } finally {
            combined.cleanup();
          }
        };

        let response = await send(credential.token);
        for (let attempt = 0; response.status === 401 && attempt < AUTH_RECOVERY_LIMIT; attempt += 1) {
          try { await response.body?.cancel(); } catch { /* Discard the unauthorized body before retry. */ }
          assertCurrentScope(scopeId, handleGeneration);
          const reusable = cachedCredential?.scopeId === scopeId &&
            cachedCredential.token !== credential.token &&
            cachedCredential.expiresAt - now() > requestRenewalMarginMs &&
            (!requiresBoardDatabase || cachedCredential.authorizedDatabases.includes(boardDatabaseName(scope.databaseKey)))
            ? cachedCredential
            : null;
          if (reusable) credential = reusable;
          else {
            if (cachedCredential?.token === credential.token) cachedCredential = null;
            credential = await currentCredential(scope, handleGeneration, waitSignal.signal, true, requiresBoardDatabase);
          }
          if (!credential.authorizedDatabases.includes(authorizedDatabase)) {
            const error = new Error("The refreshed scoped CouchDB credential no longer authorizes this database path.");
            Object.assign(error, { status: 403, name: "forbidden" });
            throw error;
          }
          response = await send(credential.token);
        }
        return response;
      } finally {
        waitSignal.cleanup();
      }
    };
  };

  return { setScope, clearScope, ensureCredential, createFetch, subscribe };
};
