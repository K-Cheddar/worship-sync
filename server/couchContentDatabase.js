import axios from "axios";

/**
 * Content libraries (songs, overlays, etc.) live in CouchDB as
 * `worship-sync-<contentDatabaseKey>`. Church create previously only wrote the
 * Firestore church doc, so new churches pointed at a missing remote DB and the
 * controller never finished initial replication.
 */

const CONTENT_DATABASE_KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,198}$/;

export const toWorshipSyncContentDbName = (contentDatabaseKey) => {
  // The controller lowercases the active content database key before adding
  // the same prefix. Keep every server-side caller on that canonical name.
  const key = String(contentDatabaseKey || "").trim().toLowerCase();
  if (!CONTENT_DATABASE_KEY_PATTERN.test(key)) {
    const error = new Error("Invalid content database key.");
    error.statusCode = 400;
    throw error;
  }
  return key.startsWith("worship-sync-") ? key : `worship-sync-${key}`;
};

const couchAuthHeader = ({ user, password }) =>
  `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;

const initialDocumentMatches = (current, expected) =>
  Object.entries(expected).every(([key, value]) => {
    // A request retry may create a fresh timestamp. The initial documents are
    // immutable defaults, so timestamps do not distinguish a completed
    // provisioning step from the same step requested again.
    if (key === "createdAt" || key === "updatedAt") return true;
    return JSON.stringify(current?.[key]) === JSON.stringify(value);
  });

/**
 * PUT the church content database. Idempotent: already-exists (412) is success.
 * @returns {Promise<{ dbName: string, created: boolean }>}
 */
export const ensureWorshipSyncContentDatabase = async (
  contentDatabaseKey,
  {
    host = process.env.COUCHDB_HOST,
    user = process.env.COUCHDB_USER,
    password = process.env.COUCHDB_PASSWORD,
    request = axios,
  } = {},
) => {
  const dbName = toWorshipSyncContentDbName(contentDatabaseKey);
  if (!host || !user || !password) {
    const error = new Error("CouchDB is not configured.");
    error.statusCode = 503;
    throw error;
  }

  const url = `https://${host}/${encodeURIComponent(dbName)}`;
  try {
    const response = await request({
      method: "PUT",
      url,
      headers: {
        Authorization: couchAuthHeader({ user, password }),
        "Content-Type": "application/json",
      },
      // Empty body is fine for CouchDB create-db.
      data: {},
      validateStatus: (status) =>
        status === 201 || status === 200 || status === 412,
    });
    return {
      dbName,
      created: response.status === 201 || response.status === 200,
    };
  } catch (error) {
    const status = error?.response?.status;
    if (status === 412) {
      return { dbName, created: false };
    }
    const wrapped = new Error(
      error?.response?.data?.reason ||
        error?.message ||
        "Could not create church content database.",
    );
    wrapped.statusCode = status || 502;
    wrapped.cause = error;
    throw wrapped;
  }
};

/** Provision the initial church outline before the church becomes available to
 * controllers. Retrying after a partial request verifies completed documents
 * and creates only the missing one. */
export const provisionInitialOutlineDocuments = async (
  contentDatabaseKey,
  {
    host = process.env.COUCHDB_HOST,
    user = process.env.COUCHDB_USER,
    password = process.env.COUCHDB_PASSWORD,
    request = axios,
    createdAt = new Date().toISOString(),
  } = {},
) => {
  const dbName = toWorshipSyncContentDbName(contentDatabaseKey);
  if (!host || !user || !password) {
    const error = new Error("CouchDB is not configured.");
    error.statusCode = 503;
    throw error;
  }

  const baseUrl = `https://${host}/${encodeURIComponent(dbName)}`;
  const headers = {
    Authorization: couchAuthHeader({ user, password }),
    "Content-Type": "application/json",
  };
  const outline = { _id: "New Outline", name: "New Outline" };
  const docs = [
    {
      _id: outline._id,
      name: outline.name,
      items: [],
      overlays: [],
      createdAt,
      updatedAt: createdAt,
      docType: "itemListDetails",
    },
    {
      _id: "ItemLists",
      itemLists: [outline],
      activeList: outline,
      createdAt,
      updatedAt: createdAt,
      docType: "itemLists",
    },
  ];

  for (const doc of docs) {
    const docUrl = `${baseUrl}/${encodeURIComponent(doc._id)}`;
    const current = await request({
      method: "GET",
      url: docUrl,
      headers,
      validateStatus: (status) => status === 200 || status === 404,
    });
    if (current.status === 200) {
      if (initialDocumentMatches(current.data, doc)) continue;
      const error = new Error(`The initial outline document ${doc._id} already exists with different content.`);
      error.statusCode = 409;
      throw error;
    }

    const created = await request({
      method: "PUT",
      url: docUrl,
      headers: { ...headers, "If-None-Match": "*" },
      data: doc,
      validateStatus: (status) => status === 201 || status === 202 || status === 409 || status === 412,
    });
    if (created.status === 201 || created.status === 202) continue;

    const raced = await request({
      method: "GET",
      url: docUrl,
      headers,
      validateStatus: (status) => status === 200 || status === 404,
    });
    const matches = raced.status === 200 && initialDocumentMatches(raced.data, doc);
    if (!matches) {
      const error = new Error(`Could not verify the initial outline document ${doc._id}.`);
      error.statusCode = 409;
      throw error;
    }
  }

  return { dbName, docs };
};
