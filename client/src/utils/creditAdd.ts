import type PouchDB from "pouchdb-browser";
import type { CreditsInfo, DBCredit, DBCredits } from "../types";
import { getCreditDocId, getCreditsDocId } from "../types";
import { assertCreditDocumentIdentity, persistStarterCreditRows } from "./dbUtils";
import { saveCreditOrder } from "./saveCreditOrder";

export type CreditAddStatus = "saving" | "failed" | "added";

export type CreditAddRequest = {
  database: PouchDB.Database;
  session: symbol | null;
  outline: string;
  doc: DBCredit;
  anchorId: string;
  before: string[];
  after: string[];
  starter?: CreditsInfo[];
  status: CreditAddStatus;
  inFlight: boolean;
  listeners: Set<(status: CreditAddStatus) => void>;
};

type SessionRequests = Map<string, CreditAddRequest>;
const requests = new WeakMap<PouchDB.Database, Map<symbol | null, SessionRequests>>();

function scopeRequests(database: PouchDB.Database, session: symbol | null, create: boolean) {
  let sessions = requests.get(database);
  if (!sessions && create) {
    sessions = new Map();
    requests.set(database, sessions);
  }
  let scopes = sessions?.get(session);
  if (!scopes && create) {
    scopes = new Map();
    sessions?.set(session, scopes);
  }
  return scopes;
}

export function getCreditAddRequest(
  database: PouchDB.Database,
  session: symbol | null,
  outline: string,
) {
  const request = scopeRequests(database, session, false)?.get(outline);
  return request?.status === "added" ? undefined : request;
}

export function getOrCreateCreditAddRequest(
  database: PouchDB.Database,
  session: symbol | null,
  outline: string,
  before: string[],
  selectedCreditId: string,
  createId: () => string,
  starter?: CreditsInfo[],
): CreditAddRequest {
  const scopes = scopeRequests(database, session, true)!;
  const existing = scopes.get(outline);
  if (existing && existing.status !== "added") return existing;

  const id = createId();
  const after = [...before];
  const selected = before.indexOf(selectedCreditId);
  after.splice(selected < 0 ? before.length : selected + 1, 0, id);
  const now = new Date().toISOString();
  const request: CreditAddRequest = {
    database,
    session,
    outline,
    before: [...before],
    after,
    starter: starter ? [...starter] : undefined,
    doc: {
      _id: getCreditDocId(outline, id),
      outlineId: outline,
      id,
      heading: "",
      text: "",
      createdAt: now,
      updatedAt: now,
      docType: "credit",
    },
    anchorId: selectedCreditId,
    status: "failed",
    inFlight: false,
    listeners: new Set(),
  };
  scopes.set(outline, request);
  return request;
}

export function subscribeToCreditAddRequest(
  request: CreditAddRequest,
  listener: (status: CreditAddStatus) => void,
) {
  request.listeners.add(listener);
  return () => {
    request.listeners.delete(listener);
  };
}

function setStatus(request: CreditAddRequest, status: CreditAddStatus) {
  request.status = status;
  request.listeners.forEach(listener => listener(status));
}

function isNotFound(error: unknown) {
  return typeof error === "object" && error !== null && "status" in error && error.status === 404;
}

async function ensureCreditRow(request: CreditAddRequest, canCommit: () => boolean) {
  const { database, outline, doc } = request;
  if (!canCommit()) return undefined;
  try {
    const existing = await database.get<DBCredit>(doc._id);
    assertCreditDocumentIdentity(existing, outline, doc.id);
    return existing;
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }

  if (!canCommit()) return undefined;
  try {
    const result = await database.put(doc);
    return { ...doc, _rev: result.rev };
  } catch (writeError) {
    // A rejected response can follow a committed write. Adopt only after a
    // fresh read confirms the deterministic row ID still has the expected owner.
    try {
      const committed = await database.get<DBCredit>(doc._id);
      assertCreditDocumentIdentity(committed, outline, doc.id);
      return committed;
    } catch (readError) {
      if (!isNotFound(readError)) throw readError;
      throw writeError;
    }
  }
}

/** Persist a captured Add Credit request idempotently across uncertain acknowledgements. */
export async function persistCreditAddRequest(
  request: CreditAddRequest,
  canCommit: () => boolean,
  getLatestOrder?: () => string[] | undefined,
): Promise<{ doc: DBCredit; index?: DBCredits } | undefined> {
  if (request.inFlight) return undefined;
  request.inFlight = true;
  setStatus(request, "saving");
  try {
    const doc = await ensureCreditRow(request, canCommit);
    if (!doc || !canCommit()) {
      setStatus(request, "failed");
      return undefined;
    }
    if (request.starter?.length) {
      await persistStarterCreditRows(request.database, request.outline, request.starter, canCommit);
    }
    if (!canCommit()) {
      setStatus(request, "failed");
      return undefined;
    }
    const latestOrder = getLatestOrder?.();
    const before = latestOrder ? [...latestOrder] : request.before;
    let intended = request.after;
    if (latestOrder) {
      intended = [...before];
      if (!intended.includes(request.doc.id)) {
        const anchor = intended.indexOf(request.anchorId);
        intended.splice(anchor < 0 ? intended.length : anchor + 1, 0, request.doc.id);
      }
    }
    const index = await saveCreditOrder(
      request.database,
      request.outline,
      before,
      intended,
      !!request.starter,
      canCommit,
    );
    if (!canCommit()) {
      setStatus(request, "failed");
      return undefined;
    }
    const savedIndex = await request.database.get<DBCredits>(getCreditsDocId(request.outline));
    if (!canCommit()) {
      setStatus(request, "failed");
      return undefined;
    }
    if (!savedIndex.creditIds.includes(request.doc.id)) {
      throw new Error("The new credit was not added to the outline order.");
    }
    setStatus(request, "added");
    return { doc, index: index ?? savedIndex };
  } catch (error) {
    setStatus(request, "failed");
    throw error;
  } finally {
    request.inFlight = false;
  }
}
