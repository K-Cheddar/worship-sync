import { authenticatedApiFetchWithRecovery } from "../api/auth";

export type CouchDbCredentialScope = {
  churchId: string;
  accountId: string;
  databaseKey: string;
};

type CouchDbCredentialResponse = {
  database?: unknown;
  token?: unknown;
  expiresAt?: unknown;
};

type CachedCredential = {
  scopeId: string;
  database: string;
  token: string;
  expiresAt: number;
};

export class CouchDbCredentialScopeChangedError extends Error {
  constructor() {
    super("The active church changed while CouchDB credentials were being refreshed.");
    this.name = "CouchDbCredentialScopeChangedError";
  }
}

const EARLY_RENEWAL_MS = 45_000;
const REQUEST_RENEWAL_MARGIN_MS = 15_000;
const AUTH_RECOVERY_LIMIT = 1;
const CREDENTIAL_REQUEST_TIMEOUT_MS = 15_000;

const normalizeDatabaseName = (databaseKey: string) => {
  const key = String(databaseKey || "").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,198}$/.test(key)) {
    throw new Error("The active content database is invalid.");
  }
  return key.startsWith("worship-sync-") ? key : `worship-sync-${key}`;
};

const getScopeId = (scope: CouchDbCredentialScope) =>
  JSON.stringify([
    String(scope.churchId || "").trim(),
    String(scope.accountId || "").trim(),
    normalizeDatabaseName(scope.databaseKey),
  ]);

let activeScopeId: string | null = null;
let generation = 0;
let cachedCredential: CachedCredential | null = null;
let refreshPromise: Promise<CachedCredential> | null = null;
let refreshController: AbortController | null = null;
let renewalTimer: ReturnType<typeof setTimeout> | null = null;

const clearRenewalTimer = () => {
  if (renewalTimer) clearTimeout(renewalTimer);
  renewalTimer = null;
};

const invalidateState = () => {
  generation += 1;
  cachedCredential = null;
  refreshPromise = null;
  clearRenewalTimer();
  refreshController?.abort();
  refreshController = null;
};

/** Selects the only session identity allowed to hold an in-memory credential. */
export const setCouchDbCredentialScope = (scope: CouchDbCredentialScope | null) => {
  const nextScopeId = scope ? getScopeId(scope) : null;
  if (nextScopeId === activeScopeId) return;
  activeScopeId = nextScopeId;
  invalidateState();
};

/** Drops any credential and cancels a pending request on sign-out or teardown. */
export const clearCouchDbCredentialScope = () => {
  activeScopeId = null;
  invalidateState();
};

const scheduleProactiveRenewal = (
  scope: CouchDbCredentialScope,
  scopeId: string,
  currentGeneration: number,
  credential: CachedCredential,
) => {
  clearRenewalTimer();
  const delayMs = Math.max(0, credential.expiresAt - Date.now() - EARLY_RENEWAL_MS);
  renewalTimer = setTimeout(() => {
    if (activeScopeId !== scopeId || generation !== currentGeneration) return;
    void requestCredential(scope, scopeId, currentGeneration, true).catch(() => undefined);
  }, delayMs);
};

const requestCredential = async (
  scope: CouchDbCredentialScope,
  scopeId: string,
  currentGeneration: number,
  force: boolean,
): Promise<CachedCredential> => {
  if (activeScopeId !== scopeId || generation !== currentGeneration) {
    throw new CouchDbCredentialScopeChangedError();
  }
  if (
    !force &&
    cachedCredential?.scopeId === scopeId &&
    cachedCredential.expiresAt - Date.now() > REQUEST_RENEWAL_MARGIN_MS
  ) {
    return cachedCredential;
  }
  if (refreshPromise) return refreshPromise;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), CREDENTIAL_REQUEST_TIMEOUT_MS);
  refreshController = controller;
  const promise = (async () => {
    let response: Response;
    try {
      response = await authenticatedApiFetchWithRecovery(
        "api/couchdb/credentials",
        { method: "GET", signal: controller.signal },
      );
    } finally {
      clearTimeout(timeoutId);
    }
    if (!response.ok) {
      throw new Error(`Scoped CouchDB credentials were rejected (${response.status}).`);
    }
    const data = (await response.json()) as CouchDbCredentialResponse;
    const database = normalizeDatabaseName(scope.databaseKey);
    const expiresAt = typeof data.expiresAt === "string" ? Date.parse(data.expiresAt) : Number.NaN;
    if (
      data.database !== database ||
      typeof data.token !== "string" ||
      !data.token ||
      !Number.isFinite(expiresAt) ||
      expiresAt <= Date.now() ||
      expiresAt > Date.now() + 5 * 60_000 + 30_000
    ) {
      throw new Error("The scoped CouchDB credential response was invalid.");
    }
    if (activeScopeId !== scopeId || generation !== currentGeneration) {
      throw new CouchDbCredentialScopeChangedError();
    }
    const credential = { scopeId, database, token: data.token, expiresAt };
    cachedCredential = credential;
    scheduleProactiveRenewal(scope, scopeId, currentGeneration, credential);
    return credential;
  })();
  refreshPromise = promise;
  try {
    return await promise;
  } finally {
    if (refreshPromise === promise) refreshPromise = null;
    if (refreshController === controller) refreshController = null;
  }
};

const currentCredential = async (
  scope: CouchDbCredentialScope,
  force = false,
) => {
  const scopeId = getScopeId(scope);
  if (activeScopeId !== scopeId) {
    throw new CouchDbCredentialScopeChangedError();
  }
  return requestCredential(scope, scopeId, generation, force);
};

export const ensureScopedCouchDbCredential = async (
  scope: CouchDbCredentialScope,
) => {
  await currentCredential(scope);
};

export const createScopedCouchDbFetch = (
  scope: CouchDbCredentialScope,
  baseUrl = import.meta.env.VITE_COUCHDB_HOST as string,
) => {
  const couchOrigin = new URL(baseUrl).origin;
  const database = normalizeDatabaseName(scope.databaseKey);
  const databasePath = `/${encodeURIComponent(database)}`;
  return async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const requestUrl = input instanceof Request ? input.url : String(input);
    const target = new URL(requestUrl, couchOrigin);
    if (
      target.origin !== couchOrigin ||
      target.username ||
      target.password ||
      (target.pathname !== databasePath && !target.pathname.startsWith(`${databasePath}/`))
    ) {
      throw new Error("CouchDB credentials cannot be sent to another origin.");
    }

    const template = new Request(input, {
      ...init,
      credentials: "omit",
      redirect: "error",
    });
    const send = async (token: string) => {
      const request = template.clone();
      request.headers.set("Authorization", `Bearer ${token}`);
      return fetch(request);
    };

    let credential = await currentCredential(scope);
    let response = await send(credential.token);
    for (let attempt = 0; response.status === 401 && attempt < AUTH_RECOVERY_LIMIT; attempt += 1) {
      if (cachedCredential?.token === credential.token) cachedCredential = null;
      credential = await currentCredential(scope, true);
      response = await send(credential.token);
    }
    return response;
  };
};

export const isScopedCouchDbAuthEnabled = () =>
  import.meta.env.VITE_COUCHDB_AUTH_MODE === "scoped";

/** Test-only reset hook also used by application teardown. */
export const resetCouchDbCredentialManager = clearCouchDbCredentialScope;
