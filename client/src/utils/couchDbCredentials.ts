import { authenticatedApiFetchWithRecovery } from "../api/auth";
import {
  CouchDbCredentialScopeChangedError,
  createScopedCouchDbCredentialTransport,
  BIBLE_DATABASE_NAME,
} from "./couchDbCredentialTransport";

export type CouchDbCredentialScope = {
  churchId: string;
  accountId: string;
  databaseKey: string;
};

/** Identity used by scoped CouchDB credentials and content ownership. */
export const getCouchDbAccountId = (session: {
  sessionKind?: "human" | "workstation" | "display" | null;
  userId?: string | null;
  deviceId?: string | null;
  isGuestSession?: boolean;
}) => {
  if (session.sessionKind === "workstation" && session.deviceId?.trim()) {
    return `workstation:${session.deviceId.trim()}`;
  }
  if (session.userId?.trim()) return session.userId.trim();
  return session.isGuestSession ? "guest" : "anonymous";
};

export { CouchDbCredentialScopeChangedError };
export { BIBLE_DATABASE_NAME };

const credentialTransport = createScopedCouchDbCredentialTransport({
  fetchImpl: (request) => globalThis.fetch(request),
  RequestImpl: (input, init) => {
    return new globalThis.Request(input, init);
  },
  acquireCredential: async (_scope, { signal, includeBoardDatabase }) => {
    const query = includeBoardDatabase ? "?includeBoardDatabase=true" : "";
    const response = await authenticatedApiFetchWithRecovery(
      `api/couchdb/credentials${query}`,
      { method: "GET", signal },
    );
    if (!response.ok) {
      throw new Error(`Scoped CouchDB credentials were rejected (${response.status}).`);
    }
    return response.json();
  },
});

/** Selects the only session identity allowed to hold an in-memory credential. */
export const setCouchDbCredentialScope = (scope: CouchDbCredentialScope | null) => {
  credentialTransport.setScope(scope);
};

/** Drops any credential and cancels a pending request on sign-out or teardown. */
export const clearCouchDbCredentialScope = () => {
  credentialTransport.clearScope();
};

export const ensureScopedCouchDbCredential = async (scope: CouchDbCredentialScope) => {
  await credentialTransport.ensureCredential(scope);
};

export const subscribeToCouchDbCredentialUpdates = (
  listener: Parameters<typeof credentialTransport.subscribe>[0],
) => credentialTransport.subscribe(listener);

export const createScopedCouchDbFetch = (
  scope: CouchDbCredentialScope,
  baseUrl = import.meta.env.VITE_COUCHDB_HOST as string,
) => credentialTransport.createFetch(scope, baseUrl);

export const isScopedCouchDbAuthEnabled = () =>
  import.meta.env.VITE_COUCHDB_AUTH_MODE === "scoped";

/** Test-only reset hook also used by application teardown. */
export const resetCouchDbCredentialManager = clearCouchDbCredentialScope;
