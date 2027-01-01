import "./instrument.js";
import { registerVolunteerRoutes } from "./server/volunteerRoutes.js";
import { setupExpressErrorHandler } from "@sentry/node";
import express from "express";
import cors from "cors";
import session from "express-session";
import path from "path";
import bodyParser from "body-parser";
import fsPromise from "fs/promises";
import fs from "fs";
import axios from "axios";
import dotenv from "dotenv";
import { readFileSync } from "node:fs";
import { v2 as cloudinary } from "cloudinary";
import Mux from "@mux/mux-node";
import https from "https";
import { randomBytes } from "node:crypto";
import {
  authHandlers,
  COLLECTIONS,
  deleteDoc,
  getServerFirestore,
  getServerRealtimeDatabase,
  authSessionConfig,
  getDoc,
  nowIso,
  queryDocs,
  readChurchPublicBoardHeaderLogoUrl,
  resolveRequestBootstrap,
  requireBroadTeamsViewSession,
  assertServerCsrf,
  startIntakeSubmissionDigestRecovery,
  startScheduleResponseDigestRecovery,
  startTeamSchedulePublicationEventRecovery,
  startScheduleInitialSmsBatchDispatcher,
  stopScheduleInitialSmsBatchDispatcher,
  setDoc,
  storeBoardPostOwnerCredential,
  verifyBoardPostOwnerCredential,
  deleteBoardPostOwnerCredential,
} from "./authService.js";
import { createAppSessionGuards } from "./server/appSessionGuards.js";
import {
  filterBoardPostsForViewer,
  getVerifiedBoardPostOwnerIds,
  parseBoardPostOwnerCredentials,
} from "./server/boardPostVisibility.js";
import { createLyricsImportService } from "./lyricsImport.js";
import {
  BOARD_DB_NAME,
  createAliasDoc,
  createBoardDoc,
  createBoardPostDoc,
  getAliasDocId,
  getBoardAliasIncarnationId,
  getBoardPostFromAlias,
  getBoardPostsFromAlias,
  getBoardSessionFromAlias,
  getBoardPostRange,
  addBoardPostToAlias,
  clearBoardSessionPosts,
  updateBoardPostInAlias,
  isBoardAuthorInUse,
  normalizeAliasId,
  normalizeBoardParticipantId,
  normalizeBoardTitle,
  rotateAliasDoc,
  updateAliasPresentationFontScale,
  isActiveBoardAliasDoc,
  assertAttendeeCanMutateBoardPost,
  validateAliasInput,
  validateBoardPostInput,
  validateBoardPostTextUpdate,
} from "./server/boardService.js";
import { getChurchIntegrationsPath } from "./server/churchIntegrations.js";
import {
  ensureWorshipSyncContentDatabase,
  ensureNewWorshipSyncContentDatabaseSecure,
} from "./server/couchContentDatabase.js";
import {
  issueCouchDbJwt,
} from "./server/couchDbJwt.js";
import { ensureWorshipSyncBibleDatabaseSecure } from "./server/couchBibleDatabase.js";
import {
  createCouchDbCredentialsHandler,
  setNoStoreHeaders,
} from "./server/couchDbCredentialApi.js";
import { createBoardAliasRegistry } from "./server/boardAliasRegistry.js";
import {
  createBoardAliasCreationHandler,
  createPendingBoardCreationCompleter,
} from "./server/boardAliasCreation.js";
import { createBoardAliasAggregateStore } from "./server/boardAliasAggregateStore.js";
import { ensureBoardAliasAggregate as migrateBoardAliasAggregate } from "./server/boardAliasMigration.js";
import { createBoardCleanupHandlers } from "./server/boardCleanupHandlers.js";
import { createBoardPostDatabaseLookup } from "./server/boardPostLookup.js";
import {
  inspectBoardBulkDeleteResults,
} from "./server/boardBulkDelete.js";
import { buildBoardServerHeaders } from "./server/couchBoardServerAuth.js";
import {
  getBoardDatabaseNameForMode,
  hasBoardDatabaseSessionAccess,
  resolveBoardAliasDocument,
} from "./server/boardRouting.js";
import {
  ensureNewWorshipSyncBoardDatabaseSecure,
  ensureWorshipSyncBoardDatabaseSecure,
} from "./server/couchBoardDatabase.js";
import { toWorshipSyncBoardsDbName } from "./server/couchDatabaseName.js";
import {
  createRestreamService,
  normalizeRestreamPostedAtMs,
} from "./server/restreamService.js";
import { createYouTubeLiveChatService } from "./server/youtubeLiveChatService.js";
import {
  YouTubeSearchInputError,
  YouTubeSearchNotConfiguredError,
  YouTubeSearchUpstreamError,
  createYouTubeSearchService,
} from "./server/youtubeSearchService.js";
import {
  createCanvaService,
} from "./server/canvaService.js";
import { createPlanningCenterService } from "./server/planningCenterService.js";
import { addTeamsSseClient, removeTeamsSseClient } from "./server/teamsSse.js";
import {
  SongAudioInputError,
  SongAudioStorageNotConfiguredError,
  createSongAudioStorage,
} from "./server/songAudioStorage.js";
import {
  createChurchResourceStorage,
  getChurchResourceMaxBytes,
} from "./server/churchResourceService.js";
import { createChurchResourceHandlers } from "./server/churchResourceApi.js";
import { createChurchResourceUploadGuard } from "./server/churchResourceUploadGuard.js";
import {
  createChurchStorageQuotaService,
} from "./server/churchStorageQuota.js";
import { createChurchR2UsageLoader } from "./server/churchR2Usage.js";
import { createProviderStorageService } from "./server/providerStorageService.js";
import { toWorshipSyncContentDbName } from "./server/couchContentDatabase.js";
import { createSongAudioUploadGuard } from "./server/songAudioUploadGuard.js";
import {
  RichLinkPreviewInputError,
  RichLinkPreviewUnavailableError,
  createRichLinkPreviewService,
} from "./server/richLinkPreview.js";
import {
  ExternalResourceError,
  createExternalResourceService,
} from "./server/externalResourceService.js";
import {
  buildPublicShareImageUrl,
  isLinkPreviewCrawler,
  matchPublicShareRoute,
  renderPublicShareHtml,
  resolvePublicShareMeta,
} from "./server/publicShareMeta.js";
import { createChatService } from "./server/chatService.js";
import { createChatHandlers } from "./server/chatApi.js";
import {
  CHAT_IMAGE_MAX_BYTES,
  createChatImageStorage,
} from "./server/chatImageStorage.js";
import {
  createChatImageFinalizeGuard,
  createChatImageUploadGuard,
} from "./server/chatImageUploadGuard.js";
import { resolveMinimumSupportedWebVersion } from "./server/webUpdatePolicy.js";
import { readReleaseNotes } from "./server/releaseNotes.js";
import { resolveCouchDbAuthMode } from "./server/couchDbAuthMode.js";
import { createAndroidReleaseService } from "./server/androidReleaseService.js";
import { createAndroidReleaseHandler } from "./server/androidReleaseApi.js";
import { normalizeCorsOrigin } from "./server/originPolicy.js";

const packageJson = JSON.parse(readFileSync("./package.json", "utf8"));

dotenv.config();

const androidReleaseService = createAndroidReleaseService({
  expectedCertificateFingerprint: process.env.VITE_ANDROID_RELEASE_CERT_SHA256 ?? "",
});
const androidReleaseHandler = createAndroidReleaseHandler(androidReleaseService);

// Compatibility mode is intentionally opt-in and is not a remediated state.
const couchDbAuthMode = resolveCouchDbAuthMode(process.env.COUCHDB_AUTH_MODE);
const serverTestNoListen = process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT === "1" &&
  process.env.WORSHIPSYNC_SERVER_TEST_NO_LISTEN === "1";

const minimumSupportedWebVersion = resolveMinimumSupportedWebVersion(
  process.env.MIN_SUPPORTED_WEB_VERSION,
  packageJson.version,
);

if (process.env.MIN_SUPPORTED_WEB_VERSION && !minimumSupportedWebVersion) {
  console.error(
    "Ignoring invalid MIN_SUPPORTED_WEB_VERSION; it must be a released version at or below this deployment.",
  );
}

// Validate required environment variables
const requiredEnvVars = [
  "AZURE_TENANT_ID",
  "AZURE_CLIENT_ID",
  "AZURE_CLIENT_SECRET",
  "COUCHDB_HOST",
  "COUCHDB_USER",
  "COUCHDB_PASSWORD",
];
const missingEnvVars = requiredEnvVars.filter((envVar) => !process.env[envVar]);

if (missingEnvVars.length > 0) {
  console.error("Missing required environment variables:", missingEnvVars);
  process.exit(1);
}

const app = express();
const dirname = import.meta.dirname;

const isDevelopment = process.env.NODE_ENV === "development";

const port = process.env.PORT || 5000;

/** Production browser origin derived from AUTH_APP_BASE_URL (canonical app URL). */
const resolveProductionFrontEndHost = () => {
  const raw = process.env.AUTH_APP_BASE_URL;
  if (!raw) {
    return "http://localhost:3000";
  }
  try {
    return new URL(raw).origin;
  } catch {
    return "http://localhost:3000";
  }
};

const frontEndHost = isDevelopment
  ? "https://local.worshipsync.net:3000"
  : resolveProductionFrontEndHost();

const APP_PUBLIC_BASE_URL =
  process.env.AUTH_APP_BASE_URL?.replace(/\/$/, "") ||
  "https://www.worshipsync.net";
const PUBLIC_SHARE_OG_IMAGE_URL = buildPublicShareImageUrl(APP_PUBLIC_BASE_URL);
/** Crawler OG title lookup only — keep share HTML responsive if CouchDB stalls. */
const BOARD_SHARE_PREVIEW_TIMEOUT_MS = 2000;

const withTimeout = async (promise, timeoutMs, timeoutMessage) => {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Path-based public share pages: crawlers get Open Graph HTML; browsers get the
 * SPA so {@link PublicApp} can mount on the same path (BrowserRouter).
 */
const sendPublicShareMetaPage = async (req, res, matched) => {
  let overrides = {};
  if (
    (matched.kind === "board" || matched.kind === "board-present") &&
    matched.param
  ) {
    try {
      const aliasId = normalizeAliasId(matched.param);
      if (aliasId) {
        const aliasDoc = await withTimeout(
          getBoardAliasDoc(aliasId),
          BOARD_SHARE_PREVIEW_TIMEOUT_MS,
          "Board share preview timed out",
        );
        const boardTitle = String(aliasDoc?.title || "").trim();
        if (boardTitle) {
          overrides = {
            title: `${boardTitle} | WorshipSync`,
            description:
              matched.kind === "board-present"
                ? `View the live presentation for ${boardTitle}.`
                : `Join the conversation on ${boardTitle}.`,
          };
        }
      }
    } catch (error) {
      console.error("Error loading board title for share preview:", error);
    }
  }

  const { title, description } = resolvePublicShareMeta(
    matched.kind,
    overrides,
  );
  const canonicalUrl = `${APP_PUBLIC_BASE_URL}${matched.canonicalPath}${
    matched.kind === "invite" && req.query?.token
      ? `?${new URLSearchParams({ token: String(req.query.token) }).toString()}`
      : ""
  }`;

  res
    .status(200)
    .setHeader("Content-Type", "text/html; charset=utf-8")
    .setHeader("Cache-Control", "public, max-age=300")
    .send(
      renderPublicShareHtml({
        title,
        description,
        canonicalUrl,
        imageUrl: PUBLIC_SHARE_OG_IMAGE_URL,
      }),
    );
};

// The public app is deployed on the `www` hostname, but people naturally type
// the apex domain. Normalize that hostname before any API or SPA handling so a
// manually entered `worshipsync.net` URL behaves exactly like the invite link.
// Keep the hash fragment client-side: it is not included in req.originalUrl,
// and the browser will preserve it when following this redirect.
if (!isDevelopment) {
  app.use((req, res, next) => {
    if (
      req.hostname === "worshipsync.net" &&
      (req.method === "GET" || req.method === "HEAD")
    ) {
      res.redirect(308, `${frontEndHost.replace(/\/$/, "")}${req.originalUrl}`);
      return;
    }
    next();
  });
}
const {
  getGeniusTrack,
  getLrclibRequestParams,
  getLrclibTrack,
  getLyricsOvhTrack,
  searchAllLyricsTracks,
  searchGeniusTracks,
  searchLrclibTracks,
} = createLyricsImportService({
  geniusAccessToken: process.env.GENIUS_ACCESS_TOKEN,
});
/** Set this flag to bypass Genius when its upstream service is unavailable. */
const skipGeniusLyricsImport = process.env.LYRICS_IMPORT_SKIP_GENIUS === "true";

const configuredAllowedOrigins = [
  frontEndHost,
  "https://app.worshipsync.net",
  "capacitor://app.worshipsync.net",
  "https://local.worshipsync.net:3000",
  "http://localhost:3000",
  process.env.AUTH_APP_BASE_URL,
  ...(process.env.AUTH_ALLOWED_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
];
/** Normalized browser origins allowed for credentialed CORS (see cors() below). */
const corsAllowedOrigins = Array.from(
  new Set(
    configuredAllowedOrigins
      .map((origin) => {
        return normalizeCorsOrigin(origin);
      })
      .filter(Boolean),
  ),
);

const {
  requireAppSession,
  requireMutationCsrf,
  requireFullAppAccess,
  requireChurchAdmin,
  requireSongAudioEditAccess,
  assertSongAudioChurchAccess,
  requireChurchResourceBrowseAccess,
  requireChurchResourceReferenceReadAccess,
  requireChurchResourceEditAccess,
} = createAppSessionGuards({
  resolveRequestBootstrap,
  assertRequestCsrf: assertServerCsrf,
});

const songAudioMaxBytes = (() => {
  const configured = Number(process.env.SONG_AUDIO_MAX_BYTES);
  return Number.isSafeInteger(configured) && configured > 0
    ? configured
    : 50 * 1024 * 1024;
})();
const parseSongAudioBytes = express.raw({
  type: ["audio/mpeg", "audio/mp3", "audio/x-mpeg"],
  limit: songAudioMaxBytes,
});
const parseChurchResourceBytes = express.raw({
  type: "*/*",
  limit: getChurchResourceMaxBytes(),
});
const guardSongAudioUpload = createSongAudioUploadGuard();
const guardChurchResourceUpload = createChurchResourceUploadGuard();
const chatImageMaxBytes = (() => {
  const configured = Number(process.env.CHAT_IMAGE_MAX_BYTES);
  return Number.isSafeInteger(configured) && configured > 0
    ? configured
    : CHAT_IMAGE_MAX_BYTES;
})();
const parseChatImageBytes = express.raw({
  type: ["image/jpeg", "image/png", "image/webp"],
  limit: chatImageMaxBytes,
});
const guardChatImageUpload = createChatImageUploadGuard();
const guardChatImageFinalize = createChatImageFinalizeGuard();
const richLinkPreviewService = createRichLinkPreviewService({
  httpClient: axios,
});
const externalResourceService = createExternalResourceService({
  httpClient: axios,
});
const youtubeSearchService = createYouTubeSearchService({
  httpClient: axios,
  apiKey: process.env.YOUTUBE_API_KEY,
});

let songAudioStorage;
const loadChurchR2Usage = createChurchR2UsageLoader({
  getFirestore: getServerFirestore,
  queryDocs,
  axios,
});
const churchStorageQuota = createChurchStorageQuotaService({
  getFirestore: getServerFirestore,
  getChurch: (churchId) => getDoc(COLLECTIONS.churches, churchId),
  providerQuotaEnforcementEnabled: () =>
    process.env.CHURCH_PROVIDER_STORAGE_QUOTAS_ENABLED === "true",
  loadR2Usage: loadChurchR2Usage,
});
const getSongAudioStorage = () => {
  if (!songAudioStorage) {
    songAudioStorage = createSongAudioStorage({ quota: churchStorageQuota });
  }
  return songAudioStorage;
};

const getStoredSongAudioSize = async (churchId, songId) => {
  if (!process.env.COUCHDB_HOST || !process.env.COUCHDB_USER || !process.env.COUCHDB_PASSWORD) return 0;
  const database = toWorshipSyncContentDbName(churchId);
  const url = `https://${process.env.COUCHDB_HOST}/${encodeURIComponent(database)}/${encodeURIComponent(songId)}`;
  try {
    const response = await axios.get(url, {
      headers: {
        Authorization: `Basic ${Buffer.from(`${process.env.COUCHDB_USER}:${process.env.COUCHDB_PASSWORD}`).toString("base64")}`,
      },
    });
    return Number(response.data?.songAudio?.sizeBytes) || 0;
  } catch (error) {
    if (error?.response?.status === 404) return 0;
    throw error;
  }
};

let churchResourceHandlers;
const getChurchResourceHandlers = () => {
  if (!churchResourceHandlers) {
    churchResourceHandlers = createChurchResourceHandlers({
      COLLECTIONS,
      deleteDoc,
      getDoc,
      nowIso,
      queryDocs,
      setDoc,
      storageFactory: () => createChurchResourceStorage(),
      quota: churchStorageQuota,
      externalResourceService,
    });
  }
  return churchResourceHandlers;
};

let chatImageStorage;
const getChatImageStorage = () => {
  if (!chatImageStorage) {
    chatImageStorage = createChatImageStorage({ quota: churchStorageQuota });
  }
  return chatImageStorage;
};

const respondSongAudioError = (res, context, error) => {
  if (error?.code === "CHURCH_STORAGE_QUOTA_EXCEEDED") {
    return res.status(413).json({
      success: false,
      error: error.message,
      code: error.code,
      quota: error.provider,
    });
  }
  if (error?.code === "CHURCH_STORAGE_MUTATION_IN_PROGRESS") {
    return res.status(409).json({
      success: false,
      error: error.message,
      code: error.code,
    });
  }
  if (error instanceof SongAudioInputError) {
    return res.status(400).json({ error: error.message });
  }
  if (error instanceof SongAudioStorageNotConfiguredError) {
    return res
      .status(503)
      .json({ error: "Song audio storage is not configured yet." });
  }
  if (error?.name === "NotFound" || error?.name === "NoSuchKey") {
    return res.status(404).json({
      error:
        "The uploaded MP3 was not found. Select the file and upload it again.",
    });
  }
  console.error(context, error);
  return res
    .status(502)
    .json({ error: "Song audio could not be completed. Try again." });
};

const requireBoardDatabaseAccess = (req, res, database) => {
  if (!hasBoardDatabaseSessionAccess(req.appSession, database)) {
    res.status(403).json({ error: "That discussion board is not available." });
    return false;
  }

  return true;
};

const buildCouchAdminHeaders = (contentType = "application/json") =>
  buildBoardServerHeaders({
    authMode: couchDbAuthMode,
    legacyUser: process.env.COUCHDB_USER,
    legacyPassword: process.env.COUCHDB_PASSWORD,
    provisionerUser: process.env.COUCHDB_PROVISIONER_USER,
    provisionerPassword: process.env.COUCHDB_PROVISIONER_PASSWORD,
    contentType,
  });

const boardAliasRegistry = createBoardAliasRegistry({
  getFirestore: getServerFirestore,
  getDoc,
  setDoc,
  deleteDoc,
  requireFirestore: couchDbAuthMode === "scoped",
});
const durableBoardAliasRegistryEnabled = couchDbAuthMode === "scoped" || (() => {
  try { return Boolean(getServerFirestore()); }
  catch { return false; }
})();

const getBoardDatabaseName = (databaseKey) =>
  getBoardDatabaseNameForMode(couchDbAuthMode, databaseKey);

const getBoardDbUrl = (databaseKey) =>
  `https://${process.env.COUCHDB_HOST}/${getBoardDatabaseName(databaseKey)}`;

const boardDbEnsurePromises = new Map();

const ensureBoardDbExists = async (databaseKey) => {
  if (couchDbAuthMode === "scoped") {
    const dbName = toWorshipSyncBoardsDbName(databaseKey);
    let promise = boardDbEnsurePromises.get(dbName);
    if (!promise) {
      promise = ensureNewWorshipSyncBoardDatabaseSecure(databaseKey, {
        host: process.env.COUCHDB_HOST,
        user: process.env.COUCHDB_PROVISIONER_USER,
        password: process.env.COUCHDB_PROVISIONER_PASSWORD,
      }).catch((error) => {
        boardDbEnsurePromises.delete(dbName);
        throw error;
      });
      boardDbEnsurePromises.set(dbName, promise);
    }
    await promise;
    return;
  }
  let promise = boardDbEnsurePromises.get(BOARD_DB_NAME);
  if (!promise) {
    promise = axios({
      method: "PUT",
      url: getBoardDbUrl(),
      headers: buildCouchAdminHeaders(),
    }).catch((error) => {
      if (error?.response?.status === 412) return;
      boardDbEnsurePromises.delete(BOARD_DB_NAME);
      throw error;
    });
    boardDbEnsurePromises.set(BOARD_DB_NAME, promise);
  }
  await promise;
};

const boardSseClients = new Map();

const addBoardSseClient = (aliasId, res) => {
  const clients = boardSseClients.get(aliasId);
  if (clients) {
    clients.add(res);
    return;
  }
  boardSseClients.set(aliasId, new Set([res]));
};

const removeBoardSseClient = (aliasId, res) => {
  const clients = boardSseClients.get(aliasId);
  if (!clients) return;
  clients.delete(res);
  if (clients.size === 0) {
    boardSseClients.delete(aliasId);
  }
};

const emitBoardEvent = (aliasId, type, payload = {}) => {
  const clients = boardSseClients.get(aliasId);
  if (!clients?.size) return;

  const event = JSON.stringify({
    type,
    aliasId,
    timestamp: Date.now(),
    ...payload,
  });

  clients.forEach((client) => {
    client.write(`data: ${event}\n\n`);
  });
};

const closeBoardSseClients = (aliasId) => {
  const clients = boardSseClients.get(aliasId);
  if (!clients?.size) return;

  clients.forEach((client) => {
    client.end();
  });
  boardSseClients.delete(aliasId);
};

const boardDbRequest = async ({ method, path = "", params, data, headers, databaseKey }) => {
  await ensureBoardDbExists(databaseKey);

  const response = await axios({
    method,
    url: `${getBoardDbUrl(databaseKey)}${path}`,
    params,
    data,
    headers: headers || buildCouchAdminHeaders(),
  });

  return response.data;
};

const getBoardDoc = async (docId, databaseKey) => {
  try {
    return await boardDbRequest({
      method: "GET",
      path: `/${encodeURIComponent(docId)}`,
      params: { conflicts: true },
      databaseKey,
    });
  } catch (error) {
    if (error?.response?.status === 404) return null;
    throw error;
  }
};

const getDeletedBoardAliasRevision = async (aliasId, databaseKey) => {
  let result;
  try {
    result = await boardDbRequest({
      method: "GET",
      path: `/${encodeURIComponent(getAliasDocId(aliasId))}?open_revs=all&revs=true`,
      databaseKey,
    });
  } catch (error) {
    if (error?.response?.status === 404) return "";
    throw error;
  }
  const leaves = Array.isArray(result)
    ? result.flatMap((entry) => entry?.ok ? [entry.ok] : [])
    : [];
  const liveLeaves = leaves.filter((document) => !document._deleted);
  if (liveLeaves.length) {
    throw new Error("The discussion board alias changed while it was being created.");
  }
  const deletedLeaves = leaves.filter((document) => document._deleted && document._rev);
  if (deletedLeaves.length > 1) {
    throw new Error("The deleted discussion board alias has conflicting tombstone revisions.");
  }
  return deletedLeaves[0]?._rev || "";
};

const putBoardDoc = (doc, databaseKey = doc?.database) =>
  boardDbRequest({
    method: "PUT",
    path: `/${encodeURIComponent(doc._id)}`,
    data: doc,
    databaseKey,
  });

const getBoardDocsByRange = async ({
  startkey,
  endkey,
  keys,
  includeDocs = true,
  conflicts = false,
  databaseKey,
}) => {
  if (keys) {
    const result = await boardDbRequest({
      method: "POST",
      path: "/_all_docs",
      params: { include_docs: includeDocs, conflicts: conflicts || undefined },
      data: { keys },
      databaseKey,
    });
    return result.rows ?? [];
  }

  const result = await boardDbRequest({
    method: "GET",
    path: "/_all_docs",
    params: {
      include_docs: includeDocs,
      conflicts: conflicts || undefined,
      startkey: JSON.stringify(startkey),
      endkey: JSON.stringify(endkey),
    },
    databaseKey,
  });
  return result.rows ?? [];
};

const bulkDeleteBoardDocs = async (docs, databaseKey = docs[0]?.database) => {
  if (!docs.length) return inspectBoardBulkDeleteResults([], []);

  const results = await boardDbRequest({
    method: "POST",
    path: "/_bulk_docs",
    data: {
      docs: docs.map((doc) => ({ ...doc, _deleted: true })),
    },
    databaseKey,
  });
  return inspectBoardBulkDeleteResults(docs, results);
};

const getAliasLegacyDocuments = async (aliasId, databaseKey) => {
  const [boardRows, postRows] = await Promise.all([
    getBoardDocsByRange({ startkey: "board:", endkey: `board:${String.fromCharCode(0xfff0)}`, conflicts: true, databaseKey }),
    getBoardDocsByRange({ startkey: "post:", endkey: `post:${String.fromCharCode(0xfff0)}`, conflicts: true, databaseKey }),
  ]);
  return [...boardRows, ...postRows]
    .flatMap((row) => row.doc ? [row.doc] : [])
    .filter((doc) => doc.aliasId === aliasId && doc.database === databaseKey);
};

const ensureBoardAliasAggregate = (aliasDoc) => migrateBoardAliasAggregate({
  aliasDoc,
  getAliasDoc: (aliasId, database) => getBoardDoc(getAliasDocId(aliasId), database),
  getLegacyDocuments: getAliasLegacyDocuments,
  putAliasDoc: putBoardDoc,
  deleteLegacyDocuments: bulkDeleteBoardDocs,
  createBoardDoc,
});

const boardAliasAggregateStore = createBoardAliasAggregateStore({
  getAliasDoc: (aliasId, database) => getBoardDoc(getAliasDocId(aliasId), database),
  putAliasDoc: putBoardDoc,
  deleteAliasDoc: (doc, database) => bulkDeleteBoardDocs([doc], database),
  ensureAggregate: ensureBoardAliasAggregate,
});
const updateBoardAliasAggregate = boardAliasAggregateStore.update;
const deleteBoardAliasAggregate = boardAliasAggregateStore.remove;

const getBoardSession = async (aliasDoc, boardId = aliasDoc.currentBoardId) => {
  if (aliasDoc.schemaVersion >= 2 && Array.isArray(aliasDoc.sessions)) {
    return getBoardSessionFromAlias(aliasDoc, boardId);
  }
  return getBoardDoc(`board:${boardId}`, aliasDoc.database);
};

const getBoardPosts = async (aliasDoc, boardId = aliasDoc.currentBoardId) => {
  if (aliasDoc.schemaVersion >= 2 && Array.isArray(aliasDoc.sessions)) {
    return getBoardPostsFromAlias(aliasDoc, boardId);
  }
  const rows = await getBoardDocsByRange({ ...getBoardPostRange(boardId), databaseKey: aliasDoc.database });
  return rows.flatMap((row) => row.doc ? [row.doc] : []);
};

const getBoardPostForAlias = async (aliasDoc, postDocId) => {
  if (aliasDoc.schemaVersion >= 2 && Array.isArray(aliasDoc.sessions)) {
    return getBoardPostFromAlias(aliasDoc, postDocId);
  }
  const post = await getBoardDoc(postDocId, aliasDoc.database);
  return post?.aliasId === aliasDoc.aliasId ? post : null;
};

const getBoardAliasDoc = async (aliasId) => {
  return resolveBoardAliasDocument({
    authMode: couchDbAuthMode,
    aliasId,
    registry: boardAliasRegistry,
    getBoardDoc,
    getAliasDocId,
    normalizeAliasId,
  });
};

const findBoardPostInDatabase = createBoardPostDatabaseLookup({
  getBoardDoc,
  getBoardAliasDoc,
  getBoardDocsByRange,
});

const RESTREAM_CLIENT_ERROR_MESSAGE =
  "Something went wrong. Try again in a moment.";
const YOUTUBE_CLIENT_ERROR_MESSAGE =
  "Something went wrong. Try again in a moment.";

const restreamParseReturnTo = (raw) => {
  if (raw === undefined || raw === null) {
    return "/account?tab=integrations";
  }
  const s = String(raw).trim();
  if (!s.startsWith("/") || s.length > 512) {
    return "/account?tab=integrations";
  }
  if (/^https?:\/\//i.test(s) || s.startsWith("//")) {
    return "/account?tab=integrations";
  }
  return s;
};

const youtubeParseReturnTo = restreamParseReturnTo;

const readRestreamConnectStatusBody = (body) => {
  const connectRequestId = body?.connectRequestId;
  const connectRequestSecret = body?.connectRequestSecret;
  if (typeof connectRequestId !== "string" || !connectRequestId.trim()) {
    const err = new Error("INVALID_REQUEST");
    err.statusCode = 400;
    throw err;
  }
  if (
    typeof connectRequestSecret !== "string" ||
    !connectRequestSecret.trim()
  ) {
    const err = new Error("INVALID_REQUEST");
    err.statusCode = 400;
    throw err;
  }
  return {
    connectRequestId: connectRequestId.trim(),
    connectRequestSecret: connectRequestSecret.trim(),
  };
};

const readYouTubeConnectStatusBody = readRestreamConnectStatusBody;

const isRestreamValidationError = (error) =>
  Boolean(error && error.statusCode === 400);

const isYouTubeValidationError = isRestreamValidationError;

const respondRestreamJsonError = (res, logLabel, error) => {
  console.error(logLabel, error);
  if (isRestreamValidationError(error)) {
    res.status(400).json({ error: "Invalid request." });
    return;
  }
  res.status(500).json({ error: RESTREAM_CLIENT_ERROR_MESSAGE });
};

const respondYouTubeJsonError = (res, logLabel, error) => {
  console.error(logLabel, error);
  if (isYouTubeValidationError(error)) {
    res.status(400).json({
      error:
        error instanceof Error &&
        error.message &&
        error.message !== "INVALID_REQUEST"
          ? error.message
          : "Invalid request.",
    });
    return;
  }
  res.status(500).json({ error: YOUTUBE_CLIENT_ERROR_MESSAGE });
};

const boardAliasIdsByDatabase = new Map();
const boardAliasCacheBuiltFor = new Set();

const rebuildBoardAliasIdsByDatabaseCache = async (database) => {
  const rows = await getBoardDocsByRange({
    startkey: "alias:",
    endkey: "alias:\ufff0",
    databaseKey: couchDbAuthMode === "scoped" ? database : undefined,
  });
  for (const row of rows) {
    const doc = row.doc;
    if (!isActiveBoardAliasDoc(doc) || !doc.database || !doc.aliasId) continue;
    if (database && doc.database !== database) continue;
    let set = boardAliasIdsByDatabase.get(doc.database);
    if (!set) {
      set = new Set();
      boardAliasIdsByDatabase.set(doc.database, set);
    }
    set.add(doc.aliasId);
  }
  boardAliasCacheBuiltFor.add(database || "legacy");
};

const invalidateBoardAliasIdsByDatabaseCache = () => {
  boardAliasCacheBuiltFor.clear();
  boardAliasIdsByDatabase.clear();
};

const emitBoardEventForDatabase = async (database, type, payload = {}) => {
  if (!database) return;
  const cacheKey = couchDbAuthMode === "scoped" ? database : "legacy";
  if (!boardAliasCacheBuiltFor.has(cacheKey)) {
    await rebuildBoardAliasIdsByDatabaseCache(couchDbAuthMode === "scoped" ? database : undefined);
  }
  const aliasIds = boardAliasIdsByDatabase.get(database);
  if (!aliasIds?.size) return;
  for (const aliasId of aliasIds) {
    emitBoardEvent(aliasId, type, payload);
  }
};

const restreamService = createRestreamService({
  getFirestore: getServerFirestore,
  getRealtimeDatabase: getServerRealtimeDatabase,
  getIntegrationsPath: getChurchIntegrationsPath,
  onBoardDisplayUpdate: (database) =>
    emitBoardEventForDatabase(database, "restream-session-updated"),
  redirectBaseUrl: frontEndHost,
});

const youtubeLiveChatService = createYouTubeLiveChatService({
  getFirestore: getServerFirestore,
  getRealtimeDatabase: getServerRealtimeDatabase,
  getIntegrationsPath: getChurchIntegrationsPath,
  redirectBaseUrl: frontEndHost,
});
let canvaService;
let planningCenterService;

const chatService = createChatService({
  getFirestore: getServerFirestore,
  getRealtimeDatabase: getServerRealtimeDatabase,
  onAttachmentRemoved: ({ churchId, attachment, expired }) =>
    expired
      ? getChatImageStorage().deleteExpiredAttachment({ churchId, attachment })
      : getChatImageStorage().deleteAttachment({ churchId, attachment }),
  onAttachmentAttached: ({ churchId, attachment }) =>
    getChatImageStorage().commitAttachment({ churchId, attachment }),
  onAttachmentAborted: ({ churchId, attachment }) =>
    getChatImageStorage().abortAttachment({ churchId, attachment }),
});
const chatHandlers = createChatHandlers({ chatService, getChatImageStorage });

const serializeBoardAlias = (aliasDoc) => ({
  _id: aliasDoc._id,
  _rev: aliasDoc._rev,
  type: aliasDoc.type,
  docType: aliasDoc.docType,
  aliasId: aliasDoc.aliasId,
  title: aliasDoc.title,
  database: aliasDoc.database,
  currentBoardId: aliasDoc.currentBoardId,
  history: aliasDoc.history || [],
  presentationFontScale:
    typeof aliasDoc.presentationFontScale === "number"
      ? aliasDoc.presentationFontScale
      : 1,
  createdAt: aliasDoc.createdAt,
  updatedAt: aliasDoc.updatedAt,
});

const serializeBoardDoc = (boardDoc) => ({
  _id: boardDoc._id,
  _rev: boardDoc._rev,
  type: boardDoc.type,
  docType: boardDoc.docType,
  id: boardDoc.id,
  aliasId: boardDoc.aliasId,
  database: boardDoc.database,
  createdAt: boardDoc.createdAt,
  archived: boardDoc.archived,
});

const serializeBoardPost = (postDoc) => ({
  _id: postDoc._id,
  _rev: postDoc._rev,
  type: postDoc.type,
  docType: postDoc.docType,
  id: postDoc.id,
  aliasId: postDoc.aliasId,
  boardId: postDoc.boardId,
  database: postDoc.database,
  text: postDoc.text,
  author: postDoc.author,
  authorId: postDoc.authorId || "",
  timestamp: postDoc.timestamp,
  hidden: Boolean(postDoc.hidden),
  highlighted: Boolean(postDoc.highlighted),
  deleted: Boolean(postDoc.deleted),
  ...(typeof postDoc.editedAt === "number"
    ? { editedAt: postDoc.editedAt }
    : {}),
  ...(typeof postDoc.deletedAt === "number"
    ? { deletedAt: postDoc.deletedAt }
    : {}),
});

const serializeRestreamMessage = (messageDoc) => ({
  id: messageDoc.id,
  churchId: messageDoc.churchId,
  database: messageDoc.database,
  sessionId: messageDoc.sessionId,
  platform: messageDoc.platform || "Restream",
  connectionIdentifier: messageDoc.connectionIdentifier || "",
  author: messageDoc.author || "Unknown author",
  authorAvatarUrl: messageDoc.authorAvatarUrl || "",
  text: messageDoc.text || "",
  postedAt:
    normalizeRestreamPostedAtMs(messageDoc.postedAt) ?? messageDoc.postedAt,
  receivedAt: messageDoc.receivedAt,
  rawEventType: messageDoc.rawEventType || "",
  kind:
    messageDoc.kind === "moderator_reply"
      ? "moderator_reply"
      : "viewer_message",
  isHighlighted: Boolean(messageDoc.isHighlighted),
  hidden: Boolean(messageDoc.hidden),
  ...(typeof messageDoc.highlightedAt === "number"
    ? { highlightedAt: messageDoc.highlightedAt }
    : {}),
  ...(typeof messageDoc.hiddenAt === "number"
    ? { hiddenAt: messageDoc.hiddenAt }
    : {}),
  ...(typeof messageDoc.clientReplyUuid === "string" &&
  messageDoc.clientReplyUuid.trim()
    ? { clientReplyUuid: messageDoc.clientReplyUuid.trim() }
    : {}),
  ...(typeof messageDoc.replyUuid === "string" && messageDoc.replyUuid.trim()
    ? { replyUuid: messageDoc.replyUuid.trim() }
    : {}),
  ...(typeof messageDoc.replyDeliveryStatus === "string" &&
  messageDoc.replyDeliveryStatus.trim()
    ? {
        replyDeliveryStatus: messageDoc.replyDeliveryStatus.trim(),
      }
    : {}),
  ...(typeof messageDoc.replyFailureReason === "string" &&
  messageDoc.replyFailureReason.trim()
    ? {
        replyFailureReason: messageDoc.replyFailureReason.trim(),
      }
    : {}),
  ...(typeof messageDoc.failedConnectionIdentifier === "string" &&
  messageDoc.failedConnectionIdentifier.trim()
    ? {
        failedConnectionIdentifier:
          messageDoc.failedConnectionIdentifier.trim(),
      }
    : {}),
});

const serializeBoardDisplayItem = (item) => ({
  id: item.id,
  source: item.source,
  sourceLabel: item.sourceLabel,
  author: item.author,
  text: item.text,
  timestamp: item.timestamp,
});

const BOARD_POST_OWNER_CREDENTIAL_PATTERN = /^bpo_[A-Za-z0-9_-]{43}$/;
const BOARD_POST_OWNER_CREDENTIAL_TTL_MS = 90 * 24 * 60 * 60 * 1000;

const serializeBoardPostForViewer = (postDoc, ownerCredentialValid) => {
  const normalizedPostAuthorId = normalizeBoardParticipantId(postDoc.authorId);

  return {
    ...serializeBoardPost(postDoc),
    authorId: ownerCredentialValid ? normalizedPostAuthorId : "",
  };
};

// Configure Cloudinary
cloudinary.config({
  cloud_name: "portable-media",
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

// Configure Mux
let mux;
if (process.env.MUX_TOKEN_ID && process.env.MUX_TOKEN_SECRET) {
  mux = new Mux({
    tokenId: process.env.MUX_TOKEN_ID,
    tokenSecret: process.env.MUX_TOKEN_SECRET,
  });
}

canvaService = createCanvaService({
  getFirestore: getServerFirestore,
  getRealtimeDatabase: getServerRealtimeDatabase,
  getIntegrationsPath: getChurchIntegrationsPath,
  redirectBaseUrl: frontEndHost,
  httpClient: axios,
  cloudinaryClient: cloudinary,
  getMuxClient: () => mux,
  storageQuota: churchStorageQuota,
});

const providerStorageService = createProviderStorageService({
  cloudinaryClient: cloudinary,
  cloudinaryApiSecret: process.env.CLOUDINARY_API_SECRET,
  getMuxClient: () => mux,
  storageQuota: churchStorageQuota,
});

planningCenterService = createPlanningCenterService({
  getFirestore: getServerFirestore,
  getRealtimeDatabase: getServerRealtimeDatabase,
  getIntegrationsPath: getChurchIntegrationsPath,
  redirectBaseUrl: frontEndHost,
  httpClient: axios,
});

app.post(
  "/api/webhooks/resend",
  express.raw({ type: "application/json", limit: "1mb" }),
  authHandlers.handleResendWebhook,
);

app.use(bodyParser.json({ limit: "10mb" }));
app.use(bodyParser.urlencoded({ limit: "10mb", extended: true }));
app.use(session(authSessionConfig));

app.use(
  cors({
    origin: (origin, callback) => {
      // No Origin: non-browser clients, Electron, curl, etc.
      if (!origin || origin === "null") {
        callback(null, true);
        return;
      }
      if (origin.startsWith("file://")) {
        callback(null, true);
        return;
      }
      if (corsAllowedOrigins.includes(origin)) {
        callback(null, true);
        return;
      }

      callback(new Error("Origin not allowed by CORS"));
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Origin",
      "X-Requested-With",
      "Content-Type",
      "Accept",
      "x-workstation-token",
      "x-display-token",
      "x-support-token",
      "x-csrf-token",
      "x-song-audio-id",
      "x-song-audio-key",
      "Authorization",
    ],
    credentials: true,
  }),
);

// API calls
app.get("/api/auth/me", authHandlers.getAuthMe);
app.get("/api/auth/shared-data-token", authHandlers.createSharedDataToken);
app.post("/api/auth/churches/create", authHandlers.createChurchAccount);
app.post("/api/auth/session", authHandlers.createHumanSession);
app.post("/api/auth/desktop/start", authHandlers.startDesktopAuth);
app.post("/api/auth/desktop/complete", authHandlers.completeDesktopAuth);
app.post("/api/auth/desktop/status", authHandlers.getDesktopAuthStatus);
app.post("/api/auth/desktop/exchange", authHandlers.exchangeDesktopAuth);
app.post("/api/device-pairing-requests/start", authHandlers.startDevicePairingRequest);
app.post("/api/device-pairing-requests/status", authHandlers.getDevicePairingRequestStatus);
app.get("/api/device-pairing-requests/:requestId", authHandlers.getDevicePairingRequest);
app.post("/api/auth/resend-email-code", authHandlers.resendEmailCode);
app.post("/api/auth/email-code-hint", authHandlers.getEmailCodeHint);
app.post("/api/auth/verify-email-code", authHandlers.verifyEmailCode);
app.post("/api/auth/logout", authHandlers.logout);
app.post("/api/auth/forgot-password", authHandlers.forgotPassword);
app.post("/api/support/contact", authHandlers.submitSupportContact);
app.post("/api/sms-consent", authHandlers.submitSmsConsent);
app.post("/api/sms-consent/verify", authHandlers.verifySmsConsent);
app.post("/api/sms-consent/:churchId", authHandlers.submitSmsConsent);
app.post("/api/sms-consent/:churchId/verify", authHandlers.verifySmsConsent);
app.post("/api/sms-consent/:churchId/cancel", authHandlers.cancelSmsConsent);
app.post("/api/sms-consent/:churchId/admin-record", authHandlers.recordMemberSmsConsent);
app.get("/api/churches/:churchId/messaging/status", authHandlers.getChurchSmsMessagingStatus);
// Twilio authenticates this endpoint with X-Twilio-Signature; it deliberately
// does not use browser session or CSRF authentication.
app.post(
  "/api/webhooks/twilio/sms-status",
  authHandlers.handleSmsStatusWebhook,
);
app.post(
  "/api/webhooks/twilio/sms-inbound",
  authHandlers.handleSmsInboundWebhook,
);
app.post("/api/auth/profile", authHandlers.updateOwnProfile);
app.post(
  "/api/auth/feature-hints/acknowledge",
  authHandlers.acknowledgeOwnFeatureHint,
);
app.post(
  "/api/auth/notification-preferences",
  authHandlers.updateOwnNotificationPreferences,
);
app.get("/api/devices/human", authHandlers.listTrustedHumanDevices);
app.post(
  "/api/devices/human/:deviceId/revoke",
  authHandlers.revokeTrustedHumanDevice,
);
app.get("/api/churches/:churchId/members", authHandlers.listChurchMembers);
app.get("/api/churches/:churchId/invites", authHandlers.listChurchInvites);
app.post(
  "/api/churches/:churchId/recovery-email",
  authHandlers.updateRecoveryEmail,
);
app.post("/api/churches/:churchId/branding", authHandlers.updateChurchBranding);
app.post(
  "/api/churches/:churchId/integrations",
  authHandlers.updateChurchIntegrations,
);
app.post(
  "/api/churches/:churchId/current-service-workspace",
  authHandlers.updateCurrentServiceWorkspace,
);

app.use("/api/churches/:churchId/chat", requireAppSession);
app.get("/api/churches/:churchId/chat/context", chatHandlers.getContext);
app.get("/api/churches/:churchId/chat/messages", chatHandlers.listMessages);
app.get("/api/churches/:churchId/chat/stream", chatHandlers.stream);
app.get(
  "/api/churches/:churchId/chat/messages/:messageId/image/:variant",
  chatHandlers.getImageUrl,
);
app.post(
  "/api/churches/:churchId/chat/typing",
  requireMutationCsrf,
  chatHandlers.updateTyping,
);
app.post(
  "/api/churches/:churchId/chat/images/upload",
  requireMutationCsrf,
  guardChatImageUpload,
  chatHandlers.createImageUpload,
);
app.post(
  "/api/churches/:churchId/chat/images/upload-from-app",
  requireMutationCsrf,
  guardChatImageUpload,
  parseChatImageBytes,
  chatHandlers.uploadImageFromApp,
);
app.post(
  "/api/churches/:churchId/chat/messages",
  requireMutationCsrf,
  guardChatImageFinalize,
  chatHandlers.createMessage,
);
app.patch(
  "/api/churches/:churchId/chat/messages/:messageId",
  requireMutationCsrf,
  chatHandlers.updateMessage,
);
app.delete(
  "/api/churches/:churchId/chat/messages/:messageId",
  requireMutationCsrf,
  chatHandlers.deleteMessage,
);
app.post(
  "/api/churches/:churchId/chat/messages/:messageId/reactions",
  requireMutationCsrf,
  chatHandlers.toggleReaction,
);

const respondRichLinkPreviewError = (res, error) => {
  if (error instanceof RichLinkPreviewInputError) {
    return res.status(400).json({ errorMessage: error.message });
  }
  if (error instanceof RichLinkPreviewUnavailableError) {
    return res.status(404).json({ errorMessage: error.message });
  }
  console.error("Error loading rich link preview:", error);
  return res.status(502).json({
    errorMessage:
      "Link details could not be loaded. You can still open the original link.",
  });
};

app.get("/api/link-previews", requireAppSession, async (req, res) => {
  try {
    const preview = await richLinkPreviewService.getPreview(req.query.url);
    return res.json({ preview });
  } catch (error) {
    return respondRichLinkPreviewError(res, error);
  }
});

app.get("/api/resources/resolve", requireAppSession, async (req, res) => {
  try {
    const descriptor = await externalResourceService.resolveRateLimited(
      req.query.url,
      req.appSession.actorId || req.ip || "unknown",
    );
    return res.json({ resource: descriptor });
  } catch (error) {
    if (error instanceof ExternalResourceError) {
      return res.status(error.statusCode).json({ error: error.message, code: error.code });
    }
    console.error("External resource resolution error:", error);
    return res.status(502).json({ error: "That resource could not be resolved." });
  }
});

// Media elements cannot attach the workstation/bearer headers used by the
// resolver request. Authorization therefore comes from the short-lived,
// target-bound capability issued only by authenticated /resolve requests; this
// is not an unrestricted URL proxy. It intentionally does not forward app
// cookies or third-party credentials to the upstream resource.
app.get("/api/resources/proxy", (req, res) => {
  void externalResourceService.handleProxy(req, res).catch((error) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (error instanceof ExternalResourceError) {
      res.status(error.statusCode).json({ error: error.message, code: error.code });
      return;
    }
    console.error("External resource proxy error:", error);
    res.status(502).json({ error: "That resource could not be loaded." });
  });
});

const respondYouTubeSearchError = (res, error) => {
  if (error instanceof YouTubeSearchInputError) {
    return res.status(400).json({ errorMessage: error.message });
  }
  if (error instanceof YouTubeSearchNotConfiguredError) {
    return res.status(503).json({
      errorMessage: "YouTube search is not configured on this server yet.",
    });
  }
  if (error instanceof YouTubeSearchUpstreamError) {
    console.error("Error searching YouTube:", error.cause);
  } else {
    console.error("Error searching YouTube:", error);
  }
  return res.status(502).json({
    errorMessage: "YouTube search is unavailable right now. Try again.",
  });
};

app.get("/api/youtube/search", requireAppSession, async (req, res) => {
  try {
    const result = await youtubeSearchService.search({
      title: req.query.title,
      artist: req.query.artist,
      album: req.query.album,
      query: req.query.query,
      forceRefresh:
        req.query.refresh === "true" || req.query.refresh === "1",
    });
    return res.json(result);
  } catch (error) {
    return respondYouTubeSearchError(res, error);
  }
});

// Kept for older clients while the provider-neutral endpoint rolls out.
app.get("/api/youtube/videos/:videoId", requireAppSession, async (req, res) => {
  try {
    const preview = await richLinkPreviewService.getPreview(
      `https://www.youtube.com/watch?v=${req.params.videoId}`,
    );
    return res.json({
      video: {
        videoId: preview.resourceId,
        title: preview.title,
        authorName: preview.creator || "",
        thumbnailUrl: preview.thumbnailUrl,
        thumbnailWidth: preview.thumbnailWidth,
        thumbnailHeight: preview.thumbnailHeight,
        watchUrl: preview.canonicalUrl,
        embedUrl: preview.embedUrl,
      },
    });
  } catch (error) {
    return respondRichLinkPreviewError(res, error);
  }
});
app.use("/api/churches/:churchId/song-audio", requireAppSession);

app.post(
  "/api/churches/:churchId/song-audio/:songId/upload",
  requireSongAudioEditAccess,
  guardSongAudioUpload,
  async (req, res) => {
    if (!assertSongAudioChurchAccess(req, res)) return;
    try {
      const result = await getSongAudioStorage().createUpload({
        churchId: req.params.churchId,
        songId: req.params.songId,
        upload: req.body,
      });
      res.json(result);
    } catch (error) {
      respondSongAudioError(res, "Error creating song audio upload:", error);
    }
  },
);

app.post(
  "/api/churches/:churchId/song-audio/:songId/complete",
  requireSongAudioEditAccess,
  async (req, res) => {
    if (!assertSongAudioChurchAccess(req, res)) return;
    try {
      const audio = await getSongAudioStorage().completeUpload({
        churchId: req.params.churchId,
        songId: req.params.songId,
        audio: req.body?.audio,
        previousAudio: req.body?.previousAudio,
      });
      res.json({ audio });
    } catch (error) {
      respondSongAudioError(res, "Error completing song audio upload:", error);
    }
  },
);

app.post(
  "/api/churches/:churchId/song-audio/:songId/upload-from-app",
  requireSongAudioEditAccess,
  // Reject over-quota uploads from Content-Length before express.raw allocates
  // and buffers as much as the full MP3 body.
  guardSongAudioUpload,
  parseSongAudioBytes,
  async (req, res) => {
    if (!assertSongAudioChurchAccess(req, res)) return;
    try {
      const audio = await getSongAudioStorage().uploadFromServer({
        churchId: req.params.churchId,
        songId: req.params.songId,
        upload: {
          fileName: req.query.fileName,
          contentType: req.get("content-type"),
        },
        body: req.body,
        audioId: req.get("x-song-audio-upload-id"),
        previousAudio:
          req.get("x-song-audio-id") || req.get("x-song-audio-key")
            ? {
                id: req.get("x-song-audio-id"),
                key: req.get("x-song-audio-key"),
              }
            : undefined,
      });
      res.json({ audio });
    } catch (error) {
      respondSongAudioError(res, "Error uploading song audio from app:", error);
    }
  },
);

app.get(
  "/api/churches/:churchId/song-audio/:songId/:audioId/url",
  async (req, res) => {
    if (!assertSongAudioChurchAccess(req, res)) return;
    try {
      const result = await getSongAudioStorage().createReadUrl({
        churchId: req.params.churchId,
        songId: req.params.songId,
        audio: {
          id: req.params.audioId,
          key: req.query.key,
          fileName: req.query.fileName,
        },
        disposition: req.query.disposition,
      });
      res.json(result);
    } catch (error) {
      respondSongAudioError(res, "Error creating song audio URL:", error);
    }
  },
);

app.delete(
  "/api/churches/:churchId/song-audio/:songId/:audioId",
  requireSongAudioEditAccess,
  async (req, res) => {
    if (!assertSongAudioChurchAccess(req, res)) return;
    try {
      await getSongAudioStorage().remove({
        churchId: req.params.churchId,
        songId: req.params.songId,
        getStoredSize: () => getStoredSongAudioSize(req.params.churchId, req.params.songId),
        audio: {
          id: req.params.audioId,
          key: req.body?.key,
        },
      });
      res.json({ success: true });
    } catch (error) {
      respondSongAudioError(res, "Error deleting song audio:", error);
    }
  },
);

app.use("/api/churches/:churchId/resources", requireAppSession);
app.get(
  "/api/churches/:churchId/storage-quota",
  requireAppSession,
  (req, res) => getChurchResourceHandlers().storageQuota(req, res),
);
app.get(
  "/api/churches/:churchId/resources",
  requireChurchResourceBrowseAccess,
  (req, res) => getChurchResourceHandlers().list(req, res),
);
app.get(
  "/api/churches/:churchId/resources/:resourceId",
  requireChurchResourceReferenceReadAccess,
  (req, res) => getChurchResourceHandlers().get(req, res),
);
app.post(
  "/api/churches/:churchId/resources/external",
  requireChurchResourceEditAccess,
  requireMutationCsrf,
  (req, res) => getChurchResourceHandlers().createExternal(req, res),
);
app.post(
  "/api/churches/:churchId/resources/upload",
  requireChurchResourceEditAccess,
  requireMutationCsrf,
  guardChurchResourceUpload,
  (req, res) => getChurchResourceHandlers().createUpload(req, res),
);
app.post(
  "/api/churches/:churchId/resources/:resourceId/complete",
  requireChurchResourceEditAccess,
  requireMutationCsrf,
  (req, res) => getChurchResourceHandlers().completeUpload(req, res),
);
app.post(
  "/api/churches/:churchId/resources/upload-from-app",
  requireChurchResourceEditAccess,
  requireMutationCsrf,
  // Apply the same quota before express.raw buffers the Electron fallback.
  guardChurchResourceUpload,
  parseChurchResourceBytes,
  (req, res) => getChurchResourceHandlers().uploadFromApp(req, res),
);
app.get(
  "/api/churches/:churchId/resources/:resourceId/url",
  requireChurchResourceReferenceReadAccess,
  (req, res) => getChurchResourceHandlers().createUrl(req, res),
);
app.patch(
  "/api/churches/:churchId/resources/:resourceId",
  requireChurchResourceEditAccess,
  requireMutationCsrf,
  (req, res) => getChurchResourceHandlers().update(req, res),
);
app.delete(
  "/api/churches/:churchId/resources/:resourceId",
  requireChurchResourceEditAccess,
  requireMutationCsrf,
  (req, res) => getChurchResourceHandlers().remove(req, res),
);
app.get(
  "/api/churches/:churchId/teams/bootstrap",
  authHandlers.getTeamsBootstrap,
);
app.get(
  "/api/churches/:churchId/team-intake/availability",
  authHandlers.getTeamAvailabilityManagementData,
);
app.get(
  "/api/churches/:churchId/service-time-zone",
  authHandlers.getChurchServiceTimeZone,
);
app.get(
  "/api/churches/:churchId/service-time-zone/stream",
  authHandlers.streamChurchServiceTimeZone,
);
app.post(
  "/api/churches/:churchId/service-time-zone",
  authHandlers.updateChurchServiceTimeZone,
);
app.get(
  "/api/churches/:churchId/default-bible-version",
  authHandlers.getChurchDefaultBibleVersion,
);
app.post(
  "/api/churches/:churchId/default-bible-version",
  authHandlers.updateChurchDefaultBibleVersion,
);
app.get(
  "/api/churches/:churchId/notification-intents",
  authHandlers.listIntents,
);
app.get(
  "/api/churches/:churchId/message-history",
  authHandlers.listMessageHistory,
);
app.post(
  "/api/churches/:churchId/notification-intents/:intentId/preview",
  authHandlers.getIntentPreview,
);
app.post(
  "/api/churches/:churchId/notification-intents/:intentId/send",
  authHandlers.sendIntent,
);
app.post(
  "/api/churches/:churchId/notification-batches/prepare",
  authHandlers.prepareAvailabilityBatch,
);
app.post(
  "/api/churches/:churchId/notification-batches/custom/prepare",
  authHandlers.prepareCustomBatch,
);
app.get(
  "/api/churches/:churchId/team-schedules/:scheduleId/initial-sms-recipients",
  authHandlers.getScheduleInitialSmsRecipients,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/initial-sms-batch",
  authHandlers.prepareScheduleInitialSmsBatch,
);
app.get(
  "/api/churches/:churchId/notification-batches/:batchId",
  authHandlers.getAvailabilityBatch,
);
app.post(
  "/api/churches/:churchId/notification-batches/:batchId/dispatch",
  authHandlers.dispatchAvailabilityBatch,
);
app.post(
  "/api/churches/:churchId/notification-batches/:batchId/abandon",
  authHandlers.abandonAvailabilityBatch,
);
app.post(
  "/api/churches/:churchId/notification-intents/replacement-invitation",
  authHandlers.prepareReplacementInvitation,
);
app.post(
  "/api/churches/:churchId/notification-intents/replacement-candidate-eligibility",
  authHandlers.getReplacementCandidateCommunicationEligibility,
);
app.post(
  "/api/churches/:churchId/notification-intents/:intentId/replacement-email-preview",
  authHandlers.getReplacementInvitationEmailPreview,
);
app.post(
  "/api/churches/:churchId/notification-intents/:intentId/replacement-email",
  authHandlers.sendReplacementInvitationEmail,
);
app.post(
  "/api/churches/:churchId/notification-intents/:intentId/resolve-replacement",
  authHandlers.resolveReplacementInvitation,
);
app.get(
  "/api/churches/:churchId/team-intake/forms/:formId/sms-attempts",
  authHandlers.getTeamIntakeSmsAttempts,
);
app.get("/api/churches/:churchId/team-intake/defaults", authHandlers.getIntakeFormDefaults);
app.post("/api/churches/:churchId/team-intake/defaults", authHandlers.saveIntakeFormDefaults);
app.post(
  "/api/churches/:churchId/team-intake/forms",
  authHandlers.createTeamIntakeForm,
);
app.post(
  "/api/churches/:churchId/team-intake/forms/:formId",
  authHandlers.updateTeamIntakeForm,
);
app.post(
  "/api/churches/:churchId/team-intake/forms/:formId/link",
  authHandlers.getTeamIntakeFormLink,
);
app.post(
  "/api/churches/:churchId/team-intake/forms/:formId/recipients",
  authHandlers.createTeamIntakeRecipients,
);
app.post(
  "/api/churches/:churchId/team-intake/recipients/:recipientId/link",
  authHandlers.getTeamIntakeRecipientLink,
);
app.post(
  "/api/churches/:churchId/team-intake/forms/:formId/recipients/:recipientId/sms-preview",
  authHandlers.prepareTeamIntakeRecipientSms,
);
app.post(
  "/api/churches/:churchId/team-intake/recipients/:recipientId/sms",
  authHandlers.sendTeamIntakeRecipientSms,
);
app.post(
  "/api/churches/:churchId/team-intake/recipients/:recipientId/revoke",
  authHandlers.revokeTeamIntakeRecipient,
);
app.post(
  "/api/churches/:churchId/team-intake/submissions/:submissionId",
  authHandlers.updateTeamIntakeSubmission,
);
app.get("/api/team-intake/preview", authHandlers.getTeamIntakePreview);
app.post("/api/team-intake/submit", authHandlers.submitTeamIntake);
app.get("/api/team-intake/recipient-preview", (req, res) => {
  req.teamIntakeRecipientOnly = true;
  return authHandlers.getTeamIntakePreview(req, res);
});
app.post("/api/team-intake/recipient-submit", (req, res) => {
  req.teamIntakeRecipientOnly = true;
  return authHandlers.submitTeamIntake(req, res);
});
app.post(
  "/api/churches/:churchId/team-roster-members",
  authHandlers.createTeamRosterMember,
);
app.post(
  "/api/churches/:churchId/team-roster-members/:memberId",
  authHandlers.updateTeamRosterMember,
);
app.get(
  "/api/churches/:churchId/team-roster-members/:memberId/service-availability",
  authHandlers.getTeamRosterMemberServiceAvailability,
);
app.patch(
  "/api/churches/:churchId/team-roster-members/:memberId/service-availability",
  authHandlers.updateTeamRosterMemberServiceAvailability,
);
app.post(
  "/api/churches/:churchId/team-roster-members/:memberId/archive",
  authHandlers.archiveTeamRosterMember,
);
app.post(
  "/api/churches/:churchId/team-roster-members/:memberId/delete",
  authHandlers.deleteTeamRosterMember,
);
app.get(
  "/api/churches/:churchId/teams/:teamId/roster-candidates",
  authHandlers.searchTeamRosterCandidates,
);
app.get(
  "/api/churches/:churchId/teams/:teamId/roster/:memberId/team-profile",
  authHandlers.getTeamRosterMemberProfile,
);
app.patch(
  "/api/churches/:churchId/teams/:teamId/roster/:memberId/team-profile",
  authHandlers.updateTeamRosterMemberProfile,
);
app.post(
  "/api/churches/:churchId/teams/:teamId/roster/:memberId",
  authHandlers.addTeamRosterMember,
);
app.delete(
  "/api/churches/:churchId/teams/:teamId/roster/:memberId",
  authHandlers.removeTeamRosterMember,
);
registerVolunteerRoutes(app, authHandlers);
app.post("/api/churches/:churchId/my-assignments/accept-pending", authHandlers.acceptPendingMyAssignments);
// Public and unauthenticated by design: volunteers often have no account, so a
// signed single-purpose token is the only way they can answer at all.
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/email-review",
  authHandlers.reviewTeamScheduleEmail,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/email-operations",
  authHandlers.authorizeTeamScheduleEmail,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/email-operations/recover",
  authHandlers.recoverTeamScheduleEmailOperation,
);
app.get(
  "/api/churches/:churchId/team-schedules/:scheduleId/communication-readiness",
  authHandlers.getTeamScheduleCommunicationReadiness,
);
app.get(
  "/api/churches/:churchId/team-schedules/:scheduleId/changes",
  authHandlers.getTeamScheduleChangeSummary,
);
app.get(
  "/api/churches/:churchId/team-schedules/:scheduleId/changes/details",
  authHandlers.getTeamScheduleChangeDetails,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/changes/review",
  authHandlers.prepareTeamScheduleChangeReview,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/changes/confirm",
  authHandlers.confirmTeamScheduleChangeReview,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/changes/operations/recover",
  authHandlers.recoverTeamScheduleChangeOperation,
);
app.get(
  "/api/churches/:churchId/team-schedules/:scheduleId/changes/operations",
  authHandlers.getTeamScheduleChangeOperations,
);
app.get(
  "/api/churches/:churchId/team-schedules/:scheduleId/changes/operations/:operationId",
  authHandlers.getTeamScheduleChangeOperation,
);
app.get(
  "/api/churches/:churchId/team-schedules/:scheduleId/email-operations",
  authHandlers.getTeamScheduleEmailOperations,
);
app.get(
  "/api/churches/:churchId/team-schedules/:scheduleId/email-operations/:operationId",
  authHandlers.getTeamScheduleEmailOperation,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/send",
  authHandlers.sendTeamSchedule,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/publish",
  authHandlers.publishTeamSchedule,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/unpublish",
  authHandlers.unpublishTeamSchedule,
);
app.get(
  "/api/replacement-invitation-response",
  authHandlers.getReplacementInvitationResponseContext,
);
app.post(
  "/api/replacement-invitation-response",
  authHandlers.respondToReplacementInvitationByToken,
);
app.get(
  "/api/team-schedule-response",
  authHandlers.getAssignmentResponseContext,
);
app.post(
  "/api/team-schedule-response",
  authHandlers.respondToAssignmentByToken,
);
// Sends mail, so it is rate limited harder than answering. The address comes
// from the roster record the token names, never from the request body.
app.post(
  "/api/team-schedule-response/invite",
  authHandlers.requestAccountFromAssignmentToken,
);
app.post(
  "/api/churches/:churchId/team-roster-members/:memberId/link",
  authHandlers.linkTeamRosterMember,
);
app.post(
  "/api/churches/:churchId/team-roster-members/:memberId/unlink",
  authHandlers.unlinkTeamRosterMember,
);
app.post(
  "/api/churches/:churchId/team-positions",
  authHandlers.createTeamPosition,
);
// Registered before the :positionId route so "reorder" is not read as a positionId.
app.post(
  "/api/churches/:churchId/team-positions/reorder",
  authHandlers.reorderTeamPositions,
);
app.post(
  "/api/churches/:churchId/team-positions/:positionId",
  authHandlers.updateTeamPosition,
);
app.post(
  "/api/churches/:churchId/team-positions/:positionId/archive",
  authHandlers.archiveTeamPosition,
);
app.post(
  "/api/churches/:churchId/team-positions/:positionId/delete",
  authHandlers.deleteTeamPosition,
);
app.post("/api/churches/:churchId/team-roles", authHandlers.createTeamRole);
app.post(
  "/api/churches/:churchId/team-roles/:roleId",
  authHandlers.updateTeamRole,
);
app.post(
  "/api/churches/:churchId/team-roles/:roleId/archive",
  authHandlers.archiveTeamRole,
);
app.post(
  "/api/churches/:churchId/team-roles/:roleId/delete",
  authHandlers.deleteTeamRole,
);
app.post(
  "/api/churches/:churchId/team-qualification-areas",
  authHandlers.createTeamQualificationArea,
);
app.post(
  "/api/churches/:churchId/team-qualification-areas/:areaId",
  authHandlers.updateTeamQualificationArea,
);
app.post(
  "/api/churches/:churchId/team-qualification-areas/:areaId/archive",
  authHandlers.archiveTeamQualificationArea,
);
app.post(
  "/api/churches/:churchId/team-qualification-areas/:areaId/delete",
  authHandlers.deleteTeamQualificationArea,
);
app.post(
  "/api/churches/:churchId/team-qualification-levels",
  authHandlers.createTeamQualificationLevel,
);
app.post(
  "/api/churches/:churchId/team-qualification-levels/:levelId",
  authHandlers.updateTeamQualificationLevel,
);
app.post(
  "/api/churches/:churchId/team-qualification-levels/:levelId/archive",
  authHandlers.archiveTeamQualificationLevel,
);
app.post(
  "/api/churches/:churchId/team-qualification-levels/:levelId/delete",
  authHandlers.deleteTeamQualificationLevel,
);
app.post("/api/churches/:churchId/teams", authHandlers.createTeam);
app.get(
  "/api/churches/:churchId/data-transfer/export/:type",
  authHandlers.exportPortableData,
);
app.post(
  "/api/churches/:churchId/data-transfer/inspect",
  authHandlers.inspectPortableImport,
);
app.post(
  "/api/churches/:churchId/data-transfer/preview",
  authHandlers.previewPortableImport,
);
app.post(
  "/api/churches/:churchId/data-transfer/commit",
  authHandlers.commitPortableImport,
);
app.post("/api/churches/:churchId/teams/:teamId", authHandlers.updateTeam);
app.post(
  "/api/churches/:churchId/teams/:teamId/archive",
  authHandlers.archiveTeam,
);
app.post(
  "/api/churches/:churchId/teams/:teamId/delete",
  authHandlers.deleteTeam,
);
app.get(
  "/api/churches/:churchId/team-schedules/:scheduleId",
  authHandlers.getTeamScheduleDetail,
);
app.post(
  "/api/churches/:churchId/team-schedules",
  authHandlers.createTeamSchedule,
);
app.post(
  "/api/churches/:churchId/team-schedules/ensure",
  authHandlers.ensureTeamScheduleForPeriod,
);
app.get(
  "/api/churches/:churchId/scheduling-automation",
  authHandlers.getSchedulingAutomation,
);
app.get(
  "/api/churches/:churchId/scheduling-automation/teams/:teamId/cycles/:periodId",
  authHandlers.getSchedulingCycle,
);
app.post(
  "/api/churches/:churchId/scheduling-automation/preview",
  authHandlers.previewSchedulingCycle,
);
app.post(
  "/api/churches/:churchId/scheduling-automation/defaults",
  authHandlers.saveChurchSchedulingDefaults,
);
app.post(
  "/api/churches/:churchId/scheduling-automation/activation",
  authHandlers.setAvailabilityAutomation,
);
app.post(
  "/api/churches/:churchId/scheduling-automation/email-delivery",
  authHandlers.setAvailabilityEmailDelivery,
);
app.post(
  "/api/churches/:churchId/scheduling-automation/published-schedule-notifications",
  authHandlers.setAutomaticPublishedScheduleNotifications,
);
app.post(
  "/api/churches/:churchId/scheduling-automation/sms-delivery",
  authHandlers.setAutomaticSmsDeliveryAuthorization,
);
app.post(
  "/api/churches/:churchId/scheduling-automation/assignment-confirmation-follow-ups",
  authHandlers.setAssignmentConfirmationFollowUps,
);
app.post(
  "/api/churches/:churchId/scheduling-automation/upcoming-service-reminders",
  authHandlers.setUpcomingServiceReminders,
);
app.post(
  "/api/churches/:churchId/scheduling-automation/draft-preparation",
  authHandlers.setAutomaticDraftPreparation,
);
app.post(
  "/api/churches/:churchId/scheduling-automation/teams/:teamId/actions/:actionId/catch-up",
  authHandlers.authorizeSchedulingEmailCatchUp,
);
app.post(
  "/api/churches/:churchId/scheduling-automation/teams/:teamId/actions/:actionId/authorize-preparation",
  authHandlers.authorizeSchedulingDraftPreparation,
);
app.post(
  "/api/churches/:churchId/scheduling-automation/teams/:teamId",
  authHandlers.saveTeamSchedulingOverride,
);
app.post(
  "/api/churches/:churchId/scheduling-automation/teams/:teamId/cycles/ensure",
  authHandlers.ensureSchedulingCycle,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId",
  authHandlers.updateTeamSchedule,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/archive",
  authHandlers.archiveTeamSchedule,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/delete",
  authHandlers.deleteTeamSchedule,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/assignments",
  authHandlers.updateTeamScheduleAssignment,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/guests/update",
  authHandlers.updateTeamScheduleGuest,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/guests/remove",
  authHandlers.removeTeamScheduleGuest,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/assignments/batch",
  authHandlers.updateTeamScheduleAssignmentsBatch,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/assignment-microphones",
  authHandlers.updateTeamScheduleAssignmentMicrophones,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/assignment-iems",
  authHandlers.updateTeamScheduleAssignmentIems,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/additional-position-slots",
  authHandlers.addTeamSchedulePositionSlot,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/additional-position-slots/remove",
  authHandlers.removeTeamSchedulePositionSlot,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/assignment-swaps",
  authHandlers.updateTeamScheduleAssignmentSwap,
);
app.post(
  "/api/churches/:churchId/team-schedules/:scheduleId/link",
  authHandlers.getTeamSchedulePublicLink,
);
app.get("/api/team-schedule/public", authHandlers.getPublicTeamSchedule);
app.get(
  "/api/churches/:churchId/services/stream",
  authHandlers.streamServicePlanUpdates,
);
app.get("/api/churches/:churchId/service-plans", authHandlers.listServicePlans);
app.get(
  "/api/churches/:churchId/service-plans/:planKey/assignments",
  authHandlers.getServicePlanAssignments,
);
app.get(
  "/api/churches/:churchId/service-plans/:planKey",
  authHandlers.getServicePlan,
);
app.get(
  "/api/churches/:churchId/service-plans/:planKey/public-snapshot",
  authHandlers.getServicePlanPublicSnapshot,
);
app.get(
  "/api/churches/:churchId/service-plans/:planKey/viewer",
  authHandlers.getServicePlanViewer,
);
app.post(
  "/api/churches/:churchId/service-plans/apply-template-bulk",
  authHandlers.applyServicePlanTemplateBulk,
);
app.post(
  "/api/churches/:churchId/service-plans/:planKey",
  authHandlers.saveServicePlan,
);
app.post(
  "/api/churches/:churchId/service-plans/:planKey/publish",
  authHandlers.publishServicePlan,
);
app.post(
  "/api/churches/:churchId/service-plans/:planKey/email",
  authHandlers.sendServicePlanShareEmail,
);
app.post(
  "/api/churches/:churchId/service-plans/:planKey/unpublish",
  authHandlers.unpublishServicePlan,
);
app.post(
  "/api/churches/:churchId/service-plans/:planKey/live",
  authHandlers.updateServicePlanPublicLive,
);
app.post(
  "/api/churches/:churchId/service-plans/:planKey/delete",
  authHandlers.deleteServicePlan,
);
app.get(
  "/api/churches/:churchId/service-plan-templates",
  authHandlers.listServicePlanTemplates,
);
app.post(
  "/api/churches/:churchId/service-plan-templates",
  authHandlers.saveServicePlanTemplate,
);
app.post(
  "/api/churches/:churchId/service-plan-templates/:templateId/delete",
  authHandlers.deleteServicePlanTemplate,
);
app.get(
  "/api/churches/:churchId/service-plan-assignment-history",
  authHandlers.getServicePlanAssignmentHistory,
);
app.post(
  "/api/churches/:churchId/service-plan-assignment-history",
  authHandlers.saveServicePlanAssignmentHistory,
);
app.get(
  "/api/churches/:churchId/service-plan-microphones",
  authHandlers.getServicePlanMicrophones,
);
app.post(
  "/api/churches/:churchId/service-plan-microphones",
  authHandlers.saveServicePlanMicrophones,
);
app.get("/api/churches/:churchId/service-equipment", authHandlers.getServiceEquipment);
app.post("/api/churches/:churchId/service-equipment", authHandlers.saveServiceEquipment);
app.get("/api/service-plan/public", authHandlers.getPublicServicePlan);
app.get(
  "/api/service-plan/public/stream",
  authHandlers.openPublicServicePlanStream,
);
app.post("/api/churches/:churchId/invites", authHandlers.createInvite);
app.post(
  "/api/churches/:churchId/invites/:inviteId/resend",
  authHandlers.resendChurchInvite,
);
app.post(
  "/api/churches/:churchId/invites/:inviteId/access",
  authHandlers.updateInviteAccess,
);
app.post(
  "/api/churches/:churchId/invites/:inviteId/revoke",
  authHandlers.revokeChurchInvite,
);
app.delete(
  "/api/churches/:churchId/invites/:inviteId",
  authHandlers.removeExpiredChurchInvite,
);
app.get("/api/invites/preview", authHandlers.getInvitePreview);
app.post("/api/invites/accept", authHandlers.acceptInvite);
app.post("/api/invites/sms-context", authHandlers.getInviteSmsContext);
app.post("/api/invites/sms-consent", authHandlers.submitInviteSmsConsent);
app.post("/api/invites/sms-consent/cancel", authHandlers.cancelInviteSmsConsent);
app.post("/api/invites/sms-consent/verify", authHandlers.verifyInviteSmsConsent);
app.post(
  "/api/churches/:churchId/members/:userId/make-admin",
  authHandlers.makeAdmin,
);
app.post(
  "/api/churches/:churchId/members/:userId/remove-admin",
  authHandlers.removeAdmin,
);
app.post(
  "/api/churches/:churchId/members/:userId/remove",
  authHandlers.removeMember,
);
app.post(
  "/api/churches/:churchId/members/:userId/access",
  authHandlers.updateMemberAccess,
);
app.post(
  "/api/churches/:churchId/request-admin-access",
  authHandlers.requestAdminAccess,
);
app.post("/api/recovery/confirm", authHandlers.confirmRecovery);
app.post(
  "/api/support/churches/:churchId/recover-admin",
  authHandlers.recoverAdmin,
);
app.post(
  "/api/churches/:churchId/workstation-pairings",
  authHandlers.createWorkstationPairing,
);
app.post(
  "/api/churches/:churchId/device-pairing-requests/:requestId/approve",
  authHandlers.approveDevicePairingRequest,
);
app.post(
  "/api/device-pairing-requests/exchange",
  authHandlers.exchangeDevicePairingRequest,
);
app.post(
  "/api/workstation-pairings/redeem",
  authHandlers.redeemWorkstationPairing,
);
app.get("/api/churches/:churchId/workstations", authHandlers.listWorkstations);
app.post(
  "/api/churches/:churchId/workstations/:deviceId/revoke",
  authHandlers.revokeWorkstation,
);
app.post(
  "/api/workstations/:deviceId/operator",
  authHandlers.updateWorkstationOperator,
);
app.post("/api/workstations/:deviceId/unlink", authHandlers.unlinkWorkstation);
app.post(
  "/api/churches/:churchId/display-pairings",
  authHandlers.createDisplayPairing,
);
app.post(
  "/api/churches/:churchId/pairing-code-email",
  authHandlers.sendPairingCodeEmail,
);
app.post("/api/display-pairings/redeem", authHandlers.redeemDisplayPairing);
app.get(
  "/api/churches/:churchId/display-devices",
  authHandlers.listDisplayDevices,
);
app.post(
  "/api/churches/:churchId/display-devices/:deviceId/settings",
  authHandlers.updateDisplayDeviceSettings,
);
app.post(
  "/api/churches/:churchId/display-devices/:deviceId/revoke",
  authHandlers.revokeDisplayDevice,
);
app.get("/api/restream/oauth/callback", async (req, res) => {
  try {
    const result = await restreamService.completeConnect({
      state: req.query.state,
      code: req.query.code,
      denied: !req.query.code,
    });
    const redirectParams = new URLSearchParams({
      status: "success",
      returnTo: result.returnTo || "/account?tab=integrations",
    });
    if (result.accountLabel) {
      redirectParams.set("accountLabel", result.accountLabel);
    }
    res.redirect(
      `${frontEndHost.replace(/\/$/, "")}/#/restream/connect-complete?${redirectParams.toString()}`,
    );
  } catch (error) {
    console.error("Error completing Restream connection:", error);
    const redirectParams = new URLSearchParams({
      status: "error",
      message:
        "The Restream connection did not finish. Return to WorshipSync and try again.",
      returnTo: "/account?tab=integrations",
    });
    res.redirect(
      `${frontEndHost.replace(/\/$/, "")}/#/restream/connect-complete?${redirectParams.toString()}`,
    );
  }
});
app.use(
  "/api/churches/:churchId/restream",
  requireAppSession,
  requireFullAppAccess,
);

app.get("/api/churches/:churchId/restream/connect", async (req, res) => {
  try {
    if (req.appSession.churchId !== req.params.churchId) {
      return res.status(403).json({ error: "That church is not available." });
    }

    const { authorizeUrl } = await restreamService.startConnect({
      churchId: req.params.churchId,
      database: req.appSession.database,
      userId: req.appSession.userId,
      returnTo: restreamParseReturnTo(req.query.returnTo),
    });
    res.redirect(authorizeUrl);
  } catch (error) {
    respondRestreamJsonError(res, "Error starting Restream connection:", error);
  }
});

app.get("/api/churches/:churchId/restream/connect-url", async (req, res) => {
  try {
    if (req.appSession.churchId !== req.params.churchId) {
      return res.status(403).json({ error: "That church is not available." });
    }

    const result = await restreamService.startConnect({
      churchId: req.params.churchId,
      database: req.appSession.database,
      userId: req.appSession.userId,
      returnTo: restreamParseReturnTo(req.query.returnTo),
    });
    res.json(result);
  } catch (error) {
    respondRestreamJsonError(
      res,
      "Error starting Restream connection URL request:",
      error,
    );
  }
});

app.post(
  "/api/churches/:churchId/restream/connect-status",
  async (req, res) => {
    try {
      if (req.appSession.churchId !== req.params.churchId) {
        return res.status(403).json({ error: "That church is not available." });
      }

      const { connectRequestId, connectRequestSecret } =
        readRestreamConnectStatusBody(req.body);
      const result = await restreamService.getConnectStatus({
        connectRequestId,
        connectRequestSecret,
      });
      res.json(result);
    } catch (error) {
      respondRestreamJsonError(
        res,
        "Error loading Restream connect status:",
        error,
      );
    }
  },
);

app.post("/api/churches/:churchId/restream/disconnect", async (req, res) => {
  try {
    if (req.appSession.churchId !== req.params.churchId) {
      return res.status(403).json({ error: "That church is not available." });
    }

    await restreamService.disconnect({
      churchId: req.params.churchId,
      database: req.appSession.database,
    });
    res.json({ success: true });
  } catch (error) {
    respondRestreamJsonError(res, "Error disconnecting Restream:", error);
  }
});

app.get("/api/churches/:churchId/restream/session", async (req, res) => {
  try {
    if (req.appSession.churchId !== req.params.churchId) {
      return res.status(403).json({ error: "That church is not available." });
    }

    const status = await restreamService.getStatusForChurch({
      churchId: req.params.churchId,
      database: req.appSession.database,
    });
    if (status.session.enabled) {
      void restreamService.ensureReceiver(req.params.churchId);
    }
    res.json(status);
  } catch (error) {
    respondRestreamJsonError(
      res,
      "Error loading Restream session status:",
      error,
    );
  }
});

app.get("/api/churches/:churchId/restream/messages", async (req, res) => {
  try {
    if (req.appSession.churchId !== req.params.churchId) {
      return res.status(403).json({ error: "That church is not available." });
    }

    const messages = await restreamService.listCurrentSessionMessages({
      churchId: req.params.churchId,
      database: req.appSession.database,
    });
    res.json({
      messages: messages.map(serializeRestreamMessage),
    });
  } catch (error) {
    respondRestreamJsonError(
      res,
      "Error loading Restream session messages:",
      error,
    );
  }
});

app.get("/api/churches/:churchId/restream/stream", async (req, res) => {
  if (req.appSession.churchId !== req.params.churchId) {
    return res.status(403).json({ error: "That church is not available." });
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();
  res.write(
    `data: ${JSON.stringify({
      type: "connected",
      churchId: req.params.churchId,
    })}\n\n`,
  );

  restreamService.addSseClient(req.params.churchId, res);

  const heartbeat = setInterval(() => {
    res.write(": keep-alive\n\n");
  }, 25000);

  req.on("close", () => {
    clearInterval(heartbeat);
    restreamService.removeSseClient(req.params.churchId, res);
    res.end();
  });
});

app.post(
  "/api/churches/:churchId/restream/messages/:messageId/hidden",
  async (req, res) => {
    try {
      if (req.appSession.churchId !== req.params.churchId) {
        return res.status(403).json({ error: "That church is not available." });
      }

      await restreamService.setMessageHidden({
        churchId: req.params.churchId,
        database: req.appSession.database,
        messageId: req.params.messageId,
        hidden: typeof req.body?.value === "boolean" ? req.body.value : true,
        actorName: req.appSession.username,
        actorId: req.appSession.userId,
      });

      const messages = await restreamService.listCurrentSessionMessages({
        churchId: req.params.churchId,
        database: req.appSession.database,
      });
      const updated = messages.find(
        (message) => message.id === req.params.messageId,
      );
      res.json({ message: updated ? serializeRestreamMessage(updated) : null });
    } catch (error) {
      respondRestreamJsonError(
        res,
        "Error updating Restream hidden state:",
        error,
      );
    }
  },
);

app.post(
  "/api/churches/:churchId/restream/messages/:messageId/highlighted",
  async (req, res) => {
    try {
      if (req.appSession.churchId !== req.params.churchId) {
        return res.status(403).json({ error: "That church is not available." });
      }

      await restreamService.setMessageHighlighted({
        churchId: req.params.churchId,
        database: req.appSession.database,
        messageId: req.params.messageId,
        highlighted:
          typeof req.body?.value === "boolean" ? req.body.value : true,
        actorName: req.appSession.username,
        actorId: req.appSession.userId,
      });

      const messages = await restreamService.listCurrentSessionMessages({
        churchId: req.params.churchId,
        database: req.appSession.database,
      });
      const updated = messages.find(
        (message) => message.id === req.params.messageId,
      );
      res.json({ message: updated ? serializeRestreamMessage(updated) : null });
    } catch (error) {
      respondRestreamJsonError(
        res,
        "Error updating Restream highlight state:",
        error,
      );
    }
  },
);

app.post("/api/churches/:churchId/restream/session/reset", async (req, res) => {
  try {
    if (req.appSession.churchId !== req.params.churchId) {
      return res.status(403).json({ error: "That church is not available." });
    }

    const expectedSession = req.body?.expectedSession;
    if (expectedSession?.sessionId) {
      const latest = await restreamService.getStatusForChurch({
        churchId: req.params.churchId,
        database: req.appSession.database,
      });
      const currentSession = latest.session;
      if (
        currentSession.sessionId !== expectedSession.sessionId ||
        currentSession.startedAt !== expectedSession.startedAt ||
        currentSession.lastEventAt !== expectedSession.lastEventAt ||
        currentSession.messageCount !== expectedSession.messageCount
      ) {
        return res.status(409).json({
          error: "The Restream session changed or has new activity. Review it before starting fresh.",
        });
      }
    }

    await restreamService.resetSession({
      churchId: req.params.churchId,
      database: req.appSession.database,
      reason: "manual_reset",
    });
    const status = await restreamService.getStatusForChurch({
      churchId: req.params.churchId,
      database: req.appSession.database,
    });
    res.json(status);
  } catch (error) {
    respondRestreamJsonError(res, "Error resetting Restream session:", error);
  }
});

app.post(
  "/api/churches/:churchId/restream/session/keep-current",
  async (req, res) => {
    try {
      if (req.appSession.churchId !== req.params.churchId) {
        return res.status(403).json({ error: "That church is not available." });
      }

      const status = await restreamService.dismissSessionSuggestion({
        churchId: req.params.churchId,
        database: req.appSession.database,
      });
      res.json(status);
    } catch (error) {
      respondRestreamJsonError(
        res,
        "Error keeping the current Restream session:",
        error,
      );
    }
  },
);

app.get("/api/youtube/oauth/callback", async (req, res) => {
  try {
    const result = await youtubeLiveChatService.completeConnect({
      state: req.query.state,
      code: req.query.code,
      denied: !req.query.code,
    });
    const redirectParams = new URLSearchParams({
      status: "success",
      returnTo: result.returnTo || "/account/integrations",
    });
    if (result.accountLabel) {
      redirectParams.set("accountLabel", result.accountLabel);
    }
    if (result.desktop) {
      redirectParams.set("desktop", "1");
    }
    res.redirect(
      `${frontEndHost.replace(/\/$/, "")}/#/youtube/connect-complete?${redirectParams.toString()}`,
    );
  } catch (error) {
    console.error("Error completing YouTube connection:", error);
    const redirectParams = new URLSearchParams({
      status: "error",
      message:
        "The YouTube connection did not finish. Return to WorshipSync and try again.",
      returnTo:
        typeof error?.returnTo === "string" && error.returnTo.startsWith("/")
          ? error.returnTo
          : "/account/integrations",
    });
    if (error?.desktop) {
      redirectParams.set("desktop", "1");
    }
    res.redirect(
      `${frontEndHost.replace(/\/$/, "")}/#/youtube/connect-complete?${redirectParams.toString()}`,
    );
  }
});

app.use(
  "/api/churches/:churchId/youtube",
  requireAppSession,
  requireFullAppAccess,
);

app.get("/api/churches/:churchId/youtube/connect-url", async (req, res) => {
  try {
    if (req.appSession.churchId !== req.params.churchId) {
      return res.status(403).json({ error: "That church is not available." });
    }

    const result = await youtubeLiveChatService.startConnect({
      churchId: req.params.churchId,
      database: req.appSession.database,
      userId: req.appSession.userId,
      returnTo: youtubeParseReturnTo(req.query.returnTo),
      desktop:
        req.query.desktop === "1" ||
        String(req.query.desktop || "").toLowerCase() === "true",
    });
    res.json(result);
  } catch (error) {
    respondYouTubeJsonError(
      res,
      "Error starting YouTube connection URL request:",
      error,
    );
  }
});

app.post("/api/churches/:churchId/youtube/connect-status", async (req, res) => {
  try {
    if (req.appSession.churchId !== req.params.churchId) {
      return res.status(403).json({ error: "That church is not available." });
    }

    const { connectRequestId, connectRequestSecret } =
      readYouTubeConnectStatusBody(req.body);
    const result = await youtubeLiveChatService.getConnectStatus({
      connectRequestId,
      connectRequestSecret,
    });
    res.json(result);
  } catch (error) {
    respondYouTubeJsonError(
      res,
      "Error loading YouTube connect status:",
      error,
    );
  }
});

app.post("/api/churches/:churchId/youtube/disconnect", async (req, res) => {
  try {
    if (req.appSession.churchId !== req.params.churchId) {
      return res.status(403).json({ error: "That church is not available." });
    }

    await youtubeLiveChatService.disconnect({
      churchId: req.params.churchId,
    });
    res.json({ success: true });
  } catch (error) {
    respondYouTubeJsonError(res, "Error disconnecting YouTube:", error);
  }
});

app.get("/api/churches/:churchId/youtube/status", async (req, res) => {
  try {
    if (req.appSession.churchId !== req.params.churchId) {
      return res.status(403).json({ error: "That church is not available." });
    }

    const status = await youtubeLiveChatService.getStatusForChurch({
      churchId: req.params.churchId,
    });
    res.json(status);
  } catch (error) {
    respondYouTubeJsonError(res, "Error loading YouTube status:", error);
  }
});

app.post(
  "/api/churches/:churchId/youtube/live-chat/messages",
  async (req, res) => {
    try {
      if (req.appSession.churchId !== req.params.churchId) {
        return res.status(403).json({ error: "That church is not available." });
      }

      const messageText =
        typeof req.body?.messageText === "string"
          ? req.body.messageText
          : typeof req.body?.text === "string"
            ? req.body.text
            : "";
      const videoIdOrUrl =
        typeof req.body?.videoId === "string"
          ? req.body.videoId
          : typeof req.body?.videoUrl === "string"
            ? req.body.videoUrl
            : "";

      const result = await youtubeLiveChatService.sendLiveChatMessage({
        churchId: req.params.churchId,
        messageText,
        videoIdOrUrl,
      });
      res.json(result);
    } catch (error) {
      respondYouTubeJsonError(
        res,
        "Error posting YouTube live chat message:",
        error,
      );
    }
  },
);

const respondCanvaError = (res, context, error) => {
  console.error(context, error);
  res.status(error?.statusCode || 500).json({
    error:
      error?.statusCode && error?.message
        ? error.message
        : "Canva could not complete that request. Try again.",
    ...(error?.code ? { code: error.code } : {}),
    ...(error?.provider ? { quota: error.provider } : {}),
  });
};

const getCanvaReplacementCandidates = async ({ churchId, designId, preferredMediaIds = [] }) => {
  if (!process.env.COUCHDB_HOST || !process.env.COUCHDB_USER || !process.env.COUCHDB_PASSWORD) {
    return [];
  }
  const database = toWorshipSyncContentDbName(churchId);
  const url = `https://${process.env.COUCHDB_HOST}/${encodeURIComponent(database)}/media`;
  let mediaDocument;
  try {
    const response = await axios.get(url, {
      auth: { username: process.env.COUCHDB_USER, password: process.env.COUCHDB_PASSWORD },
    });
    mediaDocument = response.data;
  } catch (error) {
    if (error?.response?.status === 404) return [];
    throw error;
  }
  const preferred = new Set(preferredMediaIds);
  return (Array.isArray(mediaDocument?.list) ? mediaDocument.list : [])
    .flatMap((media) => {
      const source = media?.canvaSource;
      if (source?.designId !== designId || !Array.isArray(source.pageNumbers)) return [];
      const provider = media?.providerStorage?.provider === "mux" || media?.source === "mux"
        ? "muxMinutes"
        : media?.providerStorage?.provider === "cloudinary" || media?.source === "cloudinary"
          ? "cloudinaryBytes"
          : "";
      const assetId = provider === "mux"
        ? media?.providerStorage?.assetId || media?.muxAssetId
        : provider === "cloudinary"
          ? media?.providerStorage?.publicId || media?.publicId
          : "";
      if (!provider || typeof assetId !== "string" || !assetId.trim()) return [];
      return [{
        provider,
        assetId: assetId.trim(),
        mediaId: String(media.id || ""),
        revision: Number(source.revision) || 0,
        pageNumbers: source.pageNumbers.map(Number).filter(Number.isInteger),
        preferred: preferred.has(String(media.id || "")),
      }];
    });
};

app.get("/api/canva/oauth/callback", async (req, res) => {
  try {
    const result = await canvaService.completeConnect({
      state: req.query.state,
      code: req.query.code,
      denied: Boolean(req.query.error) || !req.query.code,
    });
    const params = new URLSearchParams({
      status: "success",
      returnTo: result.returnTo || "/account/integrations",
      ...(result.accountLabel ? { accountLabel: result.accountLabel } : {}),
      ...(result.desktop ? { desktop: "1" } : {}),
    });
    res.redirect(
      `${frontEndHost.replace(/\/$/, "")}/#/canva/connect-complete?${params}`,
    );
  } catch (error) {
    console.error("Error completing Canva connection:", error);
    const params = new URLSearchParams({
      status: "error",
      message:
        "The Canva connection did not finish. Return to WorshipSync and try again.",
      returnTo:
        typeof error?.returnTo === "string" && error.returnTo.startsWith("/")
          ? error.returnTo
          : "/account/integrations",
      ...(error?.desktop ? { desktop: "1" } : {}),
    });
    res.redirect(
      `${frontEndHost.replace(/\/$/, "")}/#/canva/connect-complete?${params}`,
    );
  }
});

app.use(
  "/api/churches/:churchId/canva",
  requireAppSession,
  requireFullAppAccess,
  (req, res, next) =>
    req.appSession.churchId === req.params.churchId
      ? next()
      : res.status(403).json({ error: "That church is not available." }),
);

app.get("/api/churches/:churchId/canva/status", async (req, res) => {
  try {
    res.json(
      await canvaService.getStatusForChurch({ churchId: req.params.churchId }),
    );
  } catch (error) {
    respondCanvaError(res, "Error loading Canva status:", error);
  }
});

app.post(
  "/api/churches/:churchId/canva/connect-url",
  requireMutationCsrf,
  requireChurchAdmin,
  async (req, res) => {
    try {
      res.json(
        await canvaService.startConnect({
          churchId: req.params.churchId,
          userId: req.appSession.userId,
          returnTo: req.body?.returnTo,
          desktop: Boolean(req.body?.desktop),
        }),
      );
    } catch (error) {
      respondCanvaError(res, "Error starting Canva connection:", error);
    }
  },
);

app.post(
  "/api/churches/:churchId/canva/connect-status",
  requireMutationCsrf,
  requireChurchAdmin,
  async (req, res) => {
    try {
      res.json(
        await canvaService.getConnectStatus({
          churchId: req.params.churchId,
          connectRequestId: req.body?.connectRequestId,
          connectRequestSecret: req.body?.connectRequestSecret,
        }),
      );
    } catch (error) {
      respondCanvaError(res, "Error loading Canva connection status:", error);
    }
  },
);

app.post(
  "/api/churches/:churchId/canva/disconnect",
  requireMutationCsrf,
  requireChurchAdmin,
  async (req, res) => {
    try {
      await canvaService.disconnect({ churchId: req.params.churchId });
      res.json({ success: true });
    } catch (error) {
      respondCanvaError(res, "Error disconnecting Canva:", error);
    }
  },
);

app.get("/api/churches/:churchId/canva/designs", async (req, res) => {
  try {
    res.json(
      await canvaService.listDesigns({
        churchId: req.params.churchId,
        query: req.query.query,
        continuation: req.query.continuation,
      }),
    );
  } catch (error) {
    respondCanvaError(res, "Error listing Canva designs:", error);
  }
});

app.post(
  "/api/churches/:churchId/canva/resolve-design-link",
  requireMutationCsrf,
  async (req, res) => {
    try {
      res.json(
        await canvaService.resolveDesignLink({
          url: req.body?.url,
        }),
      );
    } catch (error) {
      respondCanvaError(res, "Error resolving Canva design link:", error);
    }
  },
);

app.get("/api/churches/:churchId/canva/designs/:designId", async (req, res) => {
  try {
    res.json(
      await canvaService.getDesign({
        churchId: req.params.churchId,
        designId: req.params.designId,
      }),
    );
  } catch (error) {
    respondCanvaError(res, "Error loading Canva design:", error);
  }
});

app.post(
  "/api/churches/:churchId/canva/imports",
  requireMutationCsrf,
  async (req, res) => {
    let streamStarted = false;
    let clientDisconnected = false;
    res.on("close", () => {
      if (!res.writableEnded) clientDisconnected = true;
    });
    res.on("error", () => {
      clientDisconnected = true;
    });
    const writeProgress = (event) => {
      if (clientDisconnected || res.writableEnded || res.destroyed) return;
      if (!streamStarted) {
        streamStarted = true;
        res.status(200);
        res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.setHeader("X-Accel-Buffering", "no");
      }
      try {
        res.write(`${JSON.stringify(event)}\n`);
      } catch {
        clientDisconnected = true;
      }
    };
    try {
      const requestedReplacementAssets = Array.isArray(req.body?.replacementAssets)
        ? req.body.replacementAssets
        : [];
      const replacementAssets = requestedReplacementAssets.length
        ? await getCanvaReplacementCandidates({
            churchId: req.params.churchId,
            designId: String(req.body?.designId || ""),
            preferredMediaIds: requestedReplacementAssets
              .filter((asset) => asset?.preferred === true && typeof asset.mediaId === "string")
              .map((asset) => asset.mediaId),
          })
        : [];
      const result = await canvaService.importDesign({
        churchId: req.params.churchId,
        designId: req.body?.designId,
        pages: req.body?.pages,
        format: req.body?.format,
        mp4ImportMode: req.body?.mp4ImportMode,
        existingImportKeys: req.body?.existingImportKeys,
        replacementAssets,
        onProgress: writeProgress,
        isCancelled: () => clientDisconnected,
      });
      if (streamStarted) {
        writeProgress({ type: "complete", result });
        if (!clientDisconnected && !res.writableEnded) res.end();
      } else {
        res.json(result);
      }
    } catch (error) {
      if (streamStarted) {
        writeProgress({
          type: "error",
          error:
            error?.message || "Canva could not complete that import. Try again.",
        });
        if (!clientDisconnected && !res.writableEnded) res.end();
      } else {
        respondCanvaError(res, "Error importing from Canva:", error);
      }
    }
  },
);

const respondPlanningCenterError = (res, context, error) => {
  console.error(context, error);
  res.status(error?.statusCode || 500).json({
    error:
      error?.statusCode && error?.message
        ? error.message
        : "Planning Center could not complete that request. Try again.",
  });
};

app.get("/api/planning-center/oauth/callback", async (req, res) => {
  try {
    const result = await planningCenterService.completeConnect({
      state: req.query.state,
      code: req.query.code,
      denied: Boolean(req.query.error) || !req.query.code,
    });
    const params = new URLSearchParams({
      status: "success",
      returnTo: result.returnTo || "/account/integrations",
      ...(result.accountLabel ? { accountLabel: result.accountLabel } : {}),
      ...(result.desktop ? { desktop: "1" } : {}),
    });
    res.redirect(
      `${frontEndHost.replace(/\/$/, "")}/#/planning-center/connect-complete?${params}`,
    );
  } catch (error) {
    console.error("Error completing Planning Center connection:", error);
    const params = new URLSearchParams({
      status: "error",
      message:
        "The Planning Center connection did not finish. Return to WorshipSync and try again.",
      returnTo:
        typeof error?.returnTo === "string" && error.returnTo.startsWith("/")
          ? error.returnTo
          : "/account/integrations",
      ...(error?.desktop ? { desktop: "1" } : {}),
    });
    res.redirect(
      `${frontEndHost.replace(/\/$/, "")}/#/planning-center/connect-complete?${params}`,
    );
  }
});

app.use(
  "/api/churches/:churchId/planning-center",
  requireAppSession,
  requireFullAppAccess,
  (req, res, next) =>
    req.appSession.churchId === req.params.churchId
      ? next()
      : res.status(403).json({ error: "That church is not available." }),
);

app.get("/api/churches/:churchId/planning-center/status", async (req, res) => {
  try {
    res.json(
      await planningCenterService.getStatusForChurch({
        churchId: req.params.churchId,
      }),
    );
  } catch (error) {
    respondPlanningCenterError(
      res,
      "Error loading Planning Center status:",
      error,
    );
  }
});

app.post(
  "/api/churches/:churchId/planning-center/connect-url",
  requireMutationCsrf,
  requireChurchAdmin,
  async (req, res) => {
    try {
      res.json(
        await planningCenterService.startConnect({
          churchId: req.params.churchId,
          userId: req.appSession.userId,
          returnTo: req.body?.returnTo,
          desktop: Boolean(req.body?.desktop),
        }),
      );
    } catch (error) {
      respondPlanningCenterError(
        res,
        "Error starting Planning Center connection:",
        error,
      );
    }
  },
);

app.post(
  "/api/churches/:churchId/planning-center/connect-status",
  requireMutationCsrf,
  requireChurchAdmin,
  async (req, res) => {
    try {
      res.json(
        await planningCenterService.getConnectStatus({
          churchId: req.params.churchId,
          connectRequestId: req.body?.connectRequestId,
          connectRequestSecret: req.body?.connectRequestSecret,
        }),
      );
    } catch (error) {
      respondPlanningCenterError(
        res,
        "Error loading Planning Center connection status:",
        error,
      );
    }
  },
);

app.post(
  "/api/churches/:churchId/planning-center/disconnect",
  requireMutationCsrf,
  requireChurchAdmin,
  async (req, res) => {
    try {
      await planningCenterService.disconnect({ churchId: req.params.churchId });
      res.json({ success: true });
    } catch (error) {
      respondPlanningCenterError(
        res,
        "Error disconnecting Planning Center:",
        error,
      );
    }
  },
);

app.get(
  "/api/churches/:churchId/planning-center/service-types",
  async (req, res) => {
    try {
      res.json(
        await planningCenterService.listServiceTypes({
          churchId: req.params.churchId,
        }),
      );
    } catch (error) {
      respondPlanningCenterError(
        res,
        "Error listing Planning Center service types:",
        error,
      );
    }
  },
);

app.get(
  "/api/churches/:churchId/planning-center/service-types/:serviceTypeId/plans",
  async (req, res) => {
    try {
      res.json(
        await planningCenterService.listPlans({
          churchId: req.params.churchId,
          serviceTypeId: req.params.serviceTypeId,
          filter: req.query.filter,
          date: req.query.date,
        }),
      );
    } catch (error) {
      respondPlanningCenterError(
        res,
        "Error listing Planning Center plans:",
        error,
      );
    }
  },
);

app.get(
  "/api/churches/:churchId/planning-center/service-types/:serviceTypeId/plans/:planId/import",
  async (req, res) => {
    try {
      res.json(
        await planningCenterService.getPlanImport({
          churchId: req.params.churchId,
          serviceTypeId: req.params.serviceTypeId,
          planId: req.params.planId,
        }),
      );
    } catch (error) {
      respondPlanningCenterError(
        res,
        "Error importing Planning Center plan:",
        error,
      );
    }
  },
);

app.use("/api/boards/admin", requireAppSession, requireFullAppAccess);

app.get("/api/boards/stream/:aliasId", (req, res) => {
  const aliasId = normalizeAliasId(req.params.aliasId || "");

  if (!aliasId) {
    res.status(400).json({ error: "Link name is required." });
    return;
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();
  res.write(`data: ${JSON.stringify({ type: "connected", aliasId })}\n\n`);

  addBoardSseClient(aliasId, res);

  const heartbeat = setInterval(() => {
    res.write(": keep-alive\n\n");
  }, 25000);

  req.on("close", () => {
    clearInterval(heartbeat);
    removeBoardSseClient(aliasId, res);
    res.end();
  });
});

// Live channel for the Teams scheduling grid. Schedule mutation handlers push
// the updated schedule doc to every other client viewing this church so the
// grid collaborates in real time (see server/teamsSse.js).
app.get(
  "/api/churches/:churchId/teams/stream",
  requireAppSession,
  async (req, res) => {
    const churchId = req.params.churchId;
    if (!churchId || req.appSession.churchId !== churchId) {
      res.status(403).json({ error: "That church is not available." });
      return;
    }

    // Full church-wide documents require broad access; scoped readers use REST.
    try {
      await requireBroadTeamsViewSession(req, churchId);
    } catch {
      res.status(403).json({ error: "Teams access required" });
      return;
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();
    res.write(`data: ${JSON.stringify({ type: "connected", churchId })}\n\n`);

    addTeamsSseClient(churchId, res);

    const heartbeat = setInterval(() => {
      res.write(": keep-alive\n\n");
    }, 25000);

    req.on("close", () => {
      clearInterval(heartbeat);
      removeTeamsSseClient(churchId, res);
      res.end();
    });
  },
);

app.get("/api/boards/admin/bootstrap", async (req, res) => {
  try {
    const database = req.appSession.database;
    await ensureBoardDbExists(database);
    if (durableBoardAliasRegistryEnabled) {
      try {
        if (await recoverPendingBoardOperations(database)) {
          console.info("Discussion board updates will continue in the background.");
          schedulePendingBoardDeletionRecovery(database);
        }
      } catch (error) {
        console.warn("Could not check pending discussion board cleanup:", error);
      }
    }
    res.json({ success: true });
  } catch (error) {
    console.error("Error bootstrapping board database:", error);
    res.status(500).json({ error: "Could not prepare discussion boards." });
  }
});

app.get("/api/boards/admin/aliases", async (req, res) => {
  try {
    const database = req.appSession.database;
    await ensureBoardDbExists(database);
    const rows = await getBoardDocsByRange({
      startkey: "alias:",
      endkey: `alias:${String.fromCharCode(0xfff0)}`,
      databaseKey: database,
    });
    const candidateAliases = rows
      .map((row) => row.doc)
      .filter((doc) => isActiveBoardAliasDoc(doc) && doc.database === database);
    const aliases = [];
    for (const doc of candidateAliases) {
      if (couchDbAuthMode !== "scoped") {
        aliases.push(doc);
        continue;
      }
      const resolved = await getBoardAliasDoc(doc.aliasId);
      if (resolved?.database === database) aliases.push(resolved);
    }
    const serializedAliases = aliases
      .sort((a, b) => String(a.title).localeCompare(String(b.title)))
      .map(serializeBoardAlias);
    res.json({ aliases: serializedAliases });
  } catch (error) {
    console.error("Error listing board aliases:", error);
    res.status(500).json({ error: "Could not load discussion boards." });
  }
});

const completePendingBoardCreation = createPendingBoardCreationCompleter({
  durableRegistryEnabled: durableBoardAliasRegistryEnabled,
  registry: boardAliasRegistry,
  normalizeAliasId,
  getAliasDocId,
  getBoardDoc,
  createAliasDoc,
  putBoardDoc,
  emitBoardEvent,
  invalidateBoardAliasIdsByDatabaseCache,
});

const boardAliasCreationHandler = createBoardAliasCreationHandler({
  durableRegistryEnabled: durableBoardAliasRegistryEnabled,
  registry: boardAliasRegistry,
  validateAliasInput,
  ensureBoardDbExists,
  createBoardDoc,
  createAliasDoc,
  getAliasDocId,
  getBoardDoc,
  getDeletedBoardAliasRevision,
  putBoardDoc,
  getBoardSessionFromAlias,
  serializeBoardAlias,
  serializeBoardDoc,
  completePendingBoardCreation,
  emitBoardEvent,
  invalidateBoardAliasIdsByDatabaseCache,
  onError: (message, error) => console.error(message, error),
});
app.post("/api/boards/admin/aliases", boardAliasCreationHandler);

const boardCleanupHandlers = createBoardCleanupHandlers({
  authMode: couchDbAuthMode,
  useDurableAliasRegistry: durableBoardAliasRegistryEnabled,
  normalizeAliasId,
  getAliasDocId,
  getBoardAliasDoc,
  getBoardDoc,
  getBoardDocsByRange,
  bulkDeleteBoardDocs,
  updateBoardAliasAggregate,
  deleteBoardAliasAggregate,
  requireBoardDatabaseAccess,
  registry: boardAliasRegistry,
  emitBoardEvent,
  invalidateBoardAliasIdsByDatabaseCache,
  closeBoardSseClients,
  onError: (message, error) => console.error(message, error),
});

const pendingBoardDeletionRecoveryTimers = new Map();
const recoverPendingBoardCreations = async (database) => {
  if (!durableBoardAliasRegistryEnabled) return false;
  let retryableFailure = false;
  const pending = await boardAliasRegistry.listPendingByDatabase(database);
  for (const reservation of pending) {
    try {
      await completePendingBoardCreation(reservation);
    } catch (error) {
      retryableFailure = true;
      console.warn("Could not resume a pending discussion board creation:", error);
    }
  }
  return retryableFailure;
};

const recoverPendingBoardOperations = async (database) => {
  const creationRetryable = durableBoardAliasRegistryEnabled
    ? await recoverPendingBoardCreations(database)
    : false;
  const deletionResults = await boardCleanupHandlers.recoverPendingDeletions(database);
  return creationRetryable || deletionResults.some((result) =>
    result.retryable && (result.outcome === "pending" || result.outcome === "unknown"),
  );
};

const schedulePendingBoardDeletionRecovery = (database) => {
  if (pendingBoardDeletionRecoveryTimers.has(database)) return;
  const timer = setTimeout(async () => {
    pendingBoardDeletionRecoveryTimers.delete(database);
    try {
      if (await recoverPendingBoardOperations(database)) {
        schedulePendingBoardDeletionRecovery(database);
      }
    } catch (error) {
      console.warn("Could not resume pending discussion board cleanup:", error);
      schedulePendingBoardDeletionRecovery(database);
    }
  }, 30_000);
  timer.unref?.();
  pendingBoardDeletionRecoveryTimers.set(database, timer);
};

// Recoverable operations continue after the initiating browser has closed.
const sweepPendingBoardOperations = async () => {
  try {
    if (!durableBoardAliasRegistryEnabled) {
      const deletionResults = await boardCleanupHandlers.recoverPendingDeletions();
      for (const result of deletionResults) {
        if (result.retryable && (result.outcome === "pending" || result.outcome === "unknown")) {
          schedulePendingBoardDeletionRecovery(result.database);
        }
      }
      return;
    }
    const recoverable = await boardAliasRegistry.listRecoverable();
    const databases = [...new Set(recoverable.map((record) => record.database).filter(Boolean))];
    for (const database of databases) {
      if (await recoverPendingBoardOperations(database)) schedulePendingBoardDeletionRecovery(database);
    }
  } catch (error) {
    console.warn("Could not check pending discussion board operations:", error);
  }
};
const boardRecoveryStartupTimer = setTimeout(() => void sweepPendingBoardOperations(), 10_000);
boardRecoveryStartupTimer.unref?.();
const boardRecoveryInterval = setInterval(() => void sweepPendingBoardOperations(), 60_000);
boardRecoveryInterval.unref?.();

app.post("/api/boards/admin/aliases/:aliasId/soft-reset", boardCleanupHandlers.softReset);

app.post("/api/boards/admin/aliases/:aliasId/hard-reset", async (req, res) => {
  try {
    const aliasId = normalizeAliasId(req.params.aliasId || "");
    const aliasDoc = await getBoardAliasDoc(aliasId);
    if (!aliasDoc) {
      return res.status(404).json({ error: "Discussion board not found." });
    }
    if (!requireBoardDatabaseAccess(req, res, aliasDoc.database)) return;
    const expectedCurrentBoardId = String(
      req.body?.expectedCurrentBoardId || "",
    ).trim();
    if (
      expectedCurrentBoardId &&
      aliasDoc.currentBoardId !== expectedCurrentBoardId
    ) {
      return res.status(409).json({
        error: "The discussion board session changed. Review it before starting fresh.",
      });
    }

    const result = await updateBoardAliasAggregate(
      aliasId,
      aliasDoc.database,
      (current) => rotateAliasDoc({
        aliasDoc: current,
        nextBoardId: createBoardDoc({ aliasId, database: current.database }).id,
      }),
      { expectedCurrentBoardId: expectedCurrentBoardId || aliasDoc.currentBoardId },
    );
    if (!result) return res.status(404).json({ error: "Discussion board not found." });
    const nextAliasDoc = result.aliasDoc;
    const nextBoardDoc = getBoardSessionFromAlias(nextAliasDoc);
    emitBoardEvent(aliasId, "board-hard-reset");
    res.json({ alias: serializeBoardAlias(nextAliasDoc), board: serializeBoardDoc(nextBoardDoc) });
  } catch (error) {
    console.error("Error rotating board:", error);
    res.status(error.statusCode || 500).json({
      outcome: error.statusCode === 409 ? "conflict" : "unknown",
      error: error.statusCode === 409
        ? "The discussion board changed. Refresh it before starting a new session."
        : "Could not confirm the new discussion session. Refresh the board before trying again.",
    });
  }
});

app.post("/api/boards/admin/aliases/:aliasId/title", async (req, res) => {
  try {
    const aliasId = normalizeAliasId(req.params.aliasId || "");
    const aliasDoc = await getBoardAliasDoc(aliasId);
    if (!aliasDoc) {
      return res.status(404).json({ error: "Discussion board not found." });
    }
    if (!requireBoardDatabaseAccess(req, res, aliasDoc.database)) return;
    const title = normalizeBoardTitle(req.body?.title);
    if (!title) {
      return res.status(400).json({ error: "Title is required." });
    }

    const expectedIncarnationId = getBoardAliasIncarnationId(aliasDoc);
    const result = await updateBoardAliasAggregate(aliasId, aliasDoc.database, (current) => ({
      ...current,
      title,
      updatedAt: Date.now(),
    }), { expectedIncarnationId });
    if (!result) return res.status(404).json({ error: "Discussion board not found." });
    emitBoardEvent(aliasId, "alias-updated");
    res.json({ alias: serializeBoardAlias(result.aliasDoc) });
  } catch (error) {
    console.error("Error renaming board alias:", error);
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : "Could not rename discussion board." });
  }
});

app.delete("/api/boards/admin/aliases/:aliasId", boardCleanupHandlers.deleteAlias);

app.post(
  "/api/boards/admin/aliases/:aliasId/presentation-font-scale",
  async (req, res) => {
    try {
      const aliasId = normalizeAliasId(req.params.aliasId || "");
      const aliasDoc = await getBoardAliasDoc(aliasId);
      if (!aliasDoc) {
        return res.status(404).json({ error: "Discussion board not found." });
      }
      if (!requireBoardDatabaseAccess(req, res, aliasDoc.database)) return;

      const expectedIncarnationId = getBoardAliasIncarnationId(aliasDoc);
      const result = await updateBoardAliasAggregate(aliasId, aliasDoc.database, (current) =>
        updateAliasPresentationFontScale({
          aliasDoc: current,
          presentationFontScale: Number(req.body?.value),
        }),
      { expectedIncarnationId },
      );
      if (!result) return res.status(404).json({ error: "Discussion board not found." });
      emitBoardEvent(aliasId, "board-presentation-updated", {
        presentationFontScale: result.aliasDoc.presentationFontScale,
      });
      res.json({ alias: serializeBoardAlias(result.aliasDoc) });
    } catch (error) {
      console.error("Error updating board presentation font scale:", error);
      res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : "Could not update presentation text size." });
    }
  },
);

app.post("/api/boards/admin/posts/:postId/hidden", async (req, res) => {
  try {
    const postId = req.params.postId;
    const found = await findBoardPostInDatabase(postId, req.appSession.database, req.body?.aliasId);
    if (!found) {
      return res.status(404).json({ error: "Post not found." });
    }
    const { postDoc, aliasDoc } = found;
    if (!requireBoardDatabaseAccess(req, res, postDoc.database)) return;
    const nextHidden =
      typeof req.body?.value === "boolean" ? req.body.value : !postDoc.hidden;
    const result = await updateBoardAliasAggregate(aliasDoc.aliasId, aliasDoc.database, (current) => {
      const latestPost = getBoardPostFromAlias(current, postDoc._id);
      if (!latestPost) return null;
      return updateBoardPostInAlias(current, {
        ...latestPost,
        hidden: nextHidden,
        highlighted: nextHidden ? false : Boolean(latestPost.highlighted),
      });
    });
    if (!result || result.unchanged) return res.status(404).json({ error: "Post not found." });
    const updatedPost = { ...getBoardPostFromAlias(result.aliasDoc, postDoc._id), _rev: result.aliasDoc._rev };
    emitBoardEvent(postDoc.aliasId, "post-updated");
    res.json({ post: serializeBoardPost(updatedPost) });
  } catch (error) {
    console.error("Error updating board post hidden state:", error);
    res.status(500).json({ error: "Could not update post." });
  }
});

app.post("/api/boards/admin/posts/:postId/highlighted", async (req, res) => {
  try {
    const postId = req.params.postId;
    const found = await findBoardPostInDatabase(postId, req.appSession.database, req.body?.aliasId);
    if (!found) {
      return res.status(404).json({ error: "Post not found." });
    }
    const { postDoc, aliasDoc } = found;
    if (!requireBoardDatabaseAccess(req, res, postDoc.database)) return;
    const nextHighlighted =
      typeof req.body?.value === "boolean"
        ? req.body.value
        : !postDoc.highlighted;
    const result = await updateBoardAliasAggregate(aliasDoc.aliasId, aliasDoc.database, (current) => {
      const latestPost = getBoardPostFromAlias(current, postDoc._id);
      if (!latestPost) return null;
      return updateBoardPostInAlias(current, {
        ...latestPost,
        highlighted: latestPost.hidden ? false : nextHighlighted,
      });
    });
    if (!result || result.unchanged) return res.status(404).json({ error: "Post not found." });
    const updatedPost = { ...getBoardPostFromAlias(result.aliasDoc, postDoc._id), _rev: result.aliasDoc._rev };
    emitBoardEvent(postDoc.aliasId, "post-updated");
    res.json({ post: serializeBoardPost(updatedPost) });
  } catch (error) {
    console.error("Error updating board post highlight state:", error);
    res.status(500).json({ error: "Could not update post." });
  }
});

const loadBoardPostsForViewer = async (aliasIdInput, boardIdInput, ownerCredentialsInput) => {
  const aliasId = normalizeAliasId(aliasIdInput || "");
  const aliasDoc = await getBoardAliasDoc(aliasId);
  if (!aliasDoc) {
    return { status: 404, payload: { error: "Discussion board not found." } };
  }
  const requestedBoardId = String(boardIdInput || aliasDoc.currentBoardId);
  const boardIds = new Set([
    aliasDoc.currentBoardId,
    ...(aliasDoc.history || []),
  ]);
  if (!boardIds.has(requestedBoardId)) {
    return { status: 404, payload: { error: "That session was not found for this board." } };
  }
  const storedPosts = await getBoardPosts(aliasDoc, requestedBoardId);
  const ownerCredentials = parseBoardPostOwnerCredentials(ownerCredentialsInput);
  const verifiedOwnerPostIds = await getVerifiedBoardPostOwnerIds({
    aliasId: aliasDoc.aliasId,
    boardId: requestedBoardId,
    posts: storedPosts,
    ownerCredentials,
    verifyOwnerCredential: async ({ participantId, ...binding }) =>
      verifyBoardPostOwnerCredential({
        ...binding,
        participantId: normalizeBoardParticipantId(participantId),
      }),
  });
  const posts = filterBoardPostsForViewer(storedPosts, verifiedOwnerPostIds)
    .map((post) => serializeBoardPostForViewer(
      post,
      verifiedOwnerPostIds.has(post._id),
    ))
    .sort((a, b) => {
      if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
      return a._id.localeCompare(b._id);
    });
  return {
    status: 200,
    payload: { aliasId: aliasDoc.aliasId, boardId: requestedBoardId, posts },
  };
};

app.get("/api/boards/:aliasId/posts", async (req, res) => {
  try {
    const result = await loadBoardPostsForViewer(
      req.params.aliasId,
      req.query.boardId,
      undefined,
    );
    res.status(result.status).json(result.payload);
  } catch (error) {
    console.error("Error loading board posts:", error);
    res.status(500).json({ error: "Could not load posts." });
  }
});

app.post("/api/boards/:aliasId/posts/query", async (req, res) => {
  try {
    const result = await loadBoardPostsForViewer(
      req.params.aliasId,
      req.body?.boardId,
      req.body?.ownerCredentials,
    );
    res.status(result.status).json(result.payload);
  } catch (error) {
    console.error("Error loading board posts:", error);
    res.status(500).json({ error: "Could not load posts." });
  }
});

app.get("/api/boards/:aliasId/display-items", async (req, res) => {
  try {
    const aliasId = normalizeAliasId(req.params.aliasId || "");
    const aliasDoc = await getBoardAliasDoc(aliasId);
    if (!aliasDoc) {
      return res.status(404).json({ error: "Discussion board not found." });
    }

    const currentPosts = await getBoardPosts(aliasDoc);
    const boardPosts = currentPosts
      .filter(
        (postDoc) =>
          !postDoc.hidden && !postDoc.deleted && Boolean(postDoc.highlighted),
      )
      .map((postDoc) =>
        serializeBoardDisplayItem({
          id: postDoc._id,
          source: "board",
          sourceLabel: "Board",
          author: postDoc.author,
          text: postDoc.text,
          timestamp: postDoc.timestamp,
        }),
      );

    const restreamMessages = (
      await restreamService.listHighlightedMessagesForDatabase(
        aliasDoc.database,
      )
    ).map((messageDoc) =>
      serializeBoardDisplayItem({
        id: messageDoc.id,
        source: "restream",
        sourceLabel: messageDoc.platform || "Restream",
        author: messageDoc.author,
        text: messageDoc.text,
        timestamp:
          normalizeRestreamPostedAtMs(messageDoc.postedAt) ??
          messageDoc.postedAt,
      }),
    );

    const items = [...boardPosts, ...restreamMessages].sort((a, b) => {
      if (a.timestamp !== b.timestamp) {
        return a.timestamp - b.timestamp;
      }
      return a.id.localeCompare(b.id);
    });

    res.json({ aliasId, items });
  } catch (error) {
    console.error("Error loading board display items:", error);
    res.status(500).json({ error: "Could not load presentation." });
  }
});

app.post("/api/boards/:aliasId/posts", async (req, res) => {
  try {
    const aliasId = normalizeAliasId(req.params.aliasId || "");
    const aliasDoc = await getBoardAliasDoc(aliasId);
    if (!aliasDoc) {
      return res.status(404).json({ error: "Discussion board not found." });
    }

    const expectedBoardId = String(req.body?.expectedBoardId || "").trim();
    if (expectedBoardId && aliasDoc.currentBoardId !== expectedBoardId) {
      return res.status(409).json({
        error: "The discussion board session changed. Refresh the board and try again.",
      });
    }

    const validation = validateBoardPostInput(req.body || {});
    if (!validation.ok) {
      return res.status(400).json({ error: validation.error });
    }

    const boardId = aliasDoc.currentBoardId;
    const postInput = {
      ...validation.value,
      authorId: validation.value.authorId || `participant_${randomBytes(24).toString("base64url")}`,
    };

    const postDoc = createBoardPostDoc({
      aliasId: aliasDoc.aliasId,
      boardId,
      database: aliasDoc.database,
      author: postInput.author,
      authorId: postInput.authorId,
      text: postInput.text,
    });
    const ownerCredential = `bpo_${randomBytes(32).toString("base64url")}`;
    const ownerCredentialExpiresAt = Date.now() + BOARD_POST_OWNER_CREDENTIAL_TTL_MS;
    const ownerCredentialBinding = {
      aliasId: aliasDoc.aliasId,
      boardId,
      postDocId: postDoc._id,
      participantId: postDoc.authorId,
    };
    await storeBoardPostOwnerCredential({
      ...ownerCredentialBinding,
      credential: ownerCredential,
      expiresAt: ownerCredentialExpiresAt,
    });
    let authorConflict = false;
    let result;
    try {
      result = await updateBoardAliasAggregate(aliasId, aliasDoc.database, (current) => {
        if (isBoardAuthorInUse(getBoardPostsFromAlias(current, boardId), postInput)) {
          authorConflict = true;
          return null;
        }
        return addBoardPostToAlias(current, postDoc);
      }, { expectedCurrentBoardId: boardId });
    } catch (error) {
      await deleteBoardPostOwnerCredential(ownerCredentialBinding).catch(() => {});
      throw error;
    }
    if (authorConflict) {
      await deleteBoardPostOwnerCredential(ownerCredentialBinding);
      return res.status(409).json({
        error: "That display name is already in use for this discussion board.",
      });
    }
    if (!result || result.unchanged) {
      await deleteBoardPostOwnerCredential(ownerCredentialBinding);
      return res.status(409).json({ error: "The discussion board changed. Refresh and try again." });
    }
    const savedPost = { ...getBoardPostFromAlias(result.aliasDoc, postDoc._id), _rev: result.aliasDoc._rev };
    emitBoardEvent(aliasId, "post-created");
    return res.status(201).json({
      post: serializeBoardPost(savedPost),
      ownerCredential,
      ownerCredentialExpiresAt,
    });
  } catch (error) {
    console.error("Error creating board post:", error);
    if (!res.headersSent) {
      res.status(error.statusCode || 500).json({
        outcome: error.statusCode === 409 ? "conflict" : "unknown",
        error: error.statusCode === 409 ? error.message : "Could not send post.",
      });
    }
  }
});

app.put("/api/boards/:aliasId/posts/:postDocId", async (req, res) => {
  try {
    const aliasId = normalizeAliasId(req.params.aliasId || "");
    const postDocId = decodeURIComponent(req.params.postDocId || "");
    const aliasDoc = await getBoardAliasDoc(aliasId);
    if (!aliasDoc) {
      return res.status(404).json({ error: "Discussion board not found." });
    }

    const postDoc = await getBoardPostForAlias(aliasDoc, postDocId);
    const ownerCredential = req.body?.ownerCredential;
    const ownerCredentialValid = Boolean(postDoc && await verifyBoardPostOwnerCredential({
      aliasId: aliasDoc.aliasId,
      boardId: postDoc.boardId,
      postDocId,
      participantId: normalizeBoardParticipantId(postDoc.authorId),
      credential: ownerCredential,
    }));
    const authz = assertAttendeeCanMutateBoardPost({
      aliasDoc,
      postDoc,
      ownerCredentialValid,
    });
    if (!authz.ok) {
      return res.status(authz.status).json({ error: authz.error });
    }

    const validation = validateBoardPostTextUpdate(req.body || {});
    if (!validation.ok) {
      return res.status(400).json({ error: validation.error });
    }

    const result = await updateBoardAliasAggregate(aliasId, aliasDoc.database, async (current) => {
      const latestPost = getBoardPostFromAlias(current, postDocId);
      const latestOwnerCredentialValid = Boolean(latestPost && await verifyBoardPostOwnerCredential({
        aliasId: current.aliasId,
        boardId: latestPost.boardId,
        postDocId,
        participantId: normalizeBoardParticipantId(latestPost.authorId),
        credential: ownerCredential,
      }));
      const latestAuthz = assertAttendeeCanMutateBoardPost({
        aliasDoc: current,
        postDoc: latestPost,
        ownerCredentialValid: latestOwnerCredentialValid,
      });
      if (!latestAuthz.ok) {
        const error = new Error(latestAuthz.error);
        error.statusCode = latestAuthz.status;
        throw error;
      }
      return updateBoardPostInAlias(current, {
        ...latestPost,
        text: validation.value.text,
        editedAt: Date.now(),
      });
    }, { expectedCurrentBoardId: postDoc.boardId });
    if (!result) return res.status(404).json({ error: "Discussion board not found." });
    const nextPost = { ...getBoardPostFromAlias(result.aliasDoc, postDocId), _rev: result.aliasDoc._rev };

    emitBoardEvent(aliasId, "post-updated");

    res.json({ post: serializeBoardPost(nextPost) });
  } catch (error) {
    console.error("Error updating board post:", error);
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : "Could not update post." });
  }
});

app.delete("/api/boards/:aliasId/posts/:postDocId", async (req, res) => {
  try {
    const aliasId = normalizeAliasId(req.params.aliasId || "");
    const postDocId = decodeURIComponent(req.params.postDocId || "");
    const aliasDoc = await getBoardAliasDoc(aliasId);
    if (!aliasDoc) {
      return res.status(404).json({ error: "Discussion board not found." });
    }

    const postDoc = await getBoardPostForAlias(aliasDoc, postDocId);
    if (!postDoc || postDoc.docType !== "board-post") {
      return res.status(404).json({ error: "Post not found." });
    }

    const ownerCredential = req.body?.ownerCredential;
    const ownerCredentialValid = await verifyBoardPostOwnerCredential({
      aliasId: aliasDoc.aliasId,
      boardId: postDoc.boardId,
      postDocId,
      participantId: normalizeBoardParticipantId(postDoc.authorId),
      credential: ownerCredential,
    });
    if (postDoc.deleted) {
      const sameAlias = postDoc.aliasId === aliasDoc.aliasId;
      const sameSession = postDoc.boardId === aliasDoc.currentBoardId;
      if (ownerCredentialValid && sameAlias && sameSession) {
        return res.json({ ok: true, post: serializeBoardPost(postDoc) });
      }
      return res.status(404).json({ error: "Post not found." });
    }

    const authz = assertAttendeeCanMutateBoardPost({
      aliasDoc,
      postDoc,
      ownerCredentialValid,
    });
    if (!authz.ok) {
      return res.status(authz.status).json({ error: authz.error });
    }

    const result = await updateBoardAliasAggregate(aliasId, aliasDoc.database, async (current) => {
      const latestPost = getBoardPostFromAlias(current, postDocId);
      const latestOwnerCredentialValid = Boolean(latestPost && await verifyBoardPostOwnerCredential({
        aliasId: current.aliasId,
        boardId: latestPost.boardId,
        postDocId,
        participantId: normalizeBoardParticipantId(latestPost.authorId),
        credential: ownerCredential,
      }));
      const latestAuthz = assertAttendeeCanMutateBoardPost({
        aliasDoc: current,
        postDoc: latestPost,
        ownerCredentialValid: latestOwnerCredentialValid,
      });
      if (!latestAuthz.ok) {
        const error = new Error(latestAuthz.error);
        error.statusCode = latestAuthz.status;
        throw error;
      }
      return updateBoardPostInAlias(current, {
        ...latestPost,
        deleted: true,
        deletedAt: Date.now(),
        highlighted: false,
      });
    }, { expectedCurrentBoardId: postDoc.boardId });
    if (!result) return res.status(404).json({ error: "Discussion board not found." });
    const nextPost = { ...getBoardPostFromAlias(result.aliasDoc, postDocId), _rev: result.aliasDoc._rev };

    emitBoardEvent(aliasId, "post-updated");

    res.json({ ok: true, post: serializeBoardPost(nextPost) });
  } catch (error) {
    console.error("Error deleting board post:", error);
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : "Could not delete post." });
  }
});

app.get("/api/boards/:aliasId", async (req, res) => {
  try {
    const aliasId = normalizeAliasId(req.params.aliasId || "");
    const aliasDoc = await getBoardAliasDoc(aliasId);
    if (!aliasDoc) {
      return res.status(404).json({ error: "Discussion board not found." });
    }

    const boardDoc = await getBoardSession(aliasDoc, aliasDoc.currentBoardId);
    if (!boardDoc) {
      return res.status(404).json({ error: "Current session was not found." });
    }

    const churchLogoUrl = await readChurchPublicBoardHeaderLogoUrl(
      aliasDoc.database,
    );

    res.json({
      alias: serializeBoardAlias(aliasDoc),
      board: serializeBoardDoc(boardDoc),
      ...(churchLogoUrl ? { churchLogoUrl } : {}),
    });
  } catch (error) {
    console.error("Error resolving board alias:", error);
    res.status(500).json({ error: "Could not load discussion board." });
  }
});

app.get("/api/hello", (req, res) => {
  res.send({ express: "Hello From Express" });
});

app.get("/api/version", (req, res) => {
  res.json({
    version: packageJson.version,
    minSupportedWebVersion: minimumSupportedWebVersion,
    couchDbAuthMode,
  });
});

app.get("/api/releases/android/latest", androidReleaseHandler);

app.post("/api/log", (req, res) => {
  const { level = "log", messages } = req.body || {};
  const prefix = `[client ${level}]`;
  if (Array.isArray(messages)) {
    console.log(prefix, ...messages);
  } else {
    console.log(prefix, messages);
  }
  res.status(204).send();
});

app.get("/api/bible", async (req, res) => {
  let book = req.query.book;
  let chapter = req.query.chapter;
  let version = req.query.version;

  let data = "";

  const url = `https://www.biblegateway.com/passage/?search=${book}%20${chapter}&version=${version}`;

  try {
    const response = await fetch(url);
    data = await response.text();
  } catch (error) {
    console.error("Error fetching Bible data:", error);
  }

  res.send(data);
});

app.get("/api/getEventDetails", async (req, res) => {
  const url = req.query.url;

  let data = "";

  try {
    const response = await fetch(url);
    data = await response.text();
  } catch (error) {
    console.error("Error fetching event details:", error);
  }

  res.send(data);
});

app.get("/api/lrclib/get", async (req, res) => {
  const params = getLrclibRequestParams(req);

  if (!params.track_name) {
    return res.status(400).json({ error: "trackName is required" });
  }

  if (!params.artist_name) {
    return res
      .status(400)
      .json({ error: "artistName is required for exact lyrics lookup" });
  }

  try {
    if (!skipGeniusLyricsImport) {
      try {
        const geniusTrack = await getGeniusTrack(params);

        if (geniusTrack) {
          return res.json(geniusTrack);
        }
      } catch (error) {
        console.warn("Genius lookup failed, falling back to LRCLIB:", {
          message: error.message,
          status: error.response?.status,
          code: error.code,
          trackName: params.track_name,
          artistName: params.artist_name,
        });
      }
    }

    const lrclibTrack = await getLrclibTrack(params);

    if (lrclibTrack) {
      return res.json(lrclibTrack);
    }

    try {
      const lyricsOvhTrack = await getLyricsOvhTrack(params);

      if (lyricsOvhTrack) {
        return res.json(lyricsOvhTrack);
      }
    } catch (error) {
      console.warn("lyrics.ovh lookup failed after other providers:", {
        message: error.message,
        status: error.response?.status,
        code: error.code,
        trackName: params.track_name,
        artistName: params.artist_name,
      });
    }

    return res.status(404).json({
      error:
        "No exact importable lyrics match for this title and artist (Genius, LRCLIB, and lyrics.ovh were checked).",
    });
  } catch (error) {
    if (error.response?.status === 404) {
      return res.status(404).json({
        error:
          "No exact importable lyrics match for this title and artist (Genius, LRCLIB, and lyrics.ovh were checked).",
      });
    }
    if (error.response?.status === 400) {
      return res.status(400).json({ error: "Invalid lyrics lookup query" });
    }

    console.error("Error fetching exact lyrics match:", {
      message: error.message,
      status: error.response?.status,
      code: error.code,
      trackName: params.track_name,
      artistName: params.artist_name,
      albumName: params.album_name,
    });
    res.status(502).json({ error: "Could not fetch lyrics." });
  }
});

app.get("/api/lrclib/search", async (req, res) => {
  const params = getLrclibRequestParams(req);
  const localGeniusClient = req.query.localGenius === "true";

  if (!params.track_name) {
    return res.status(400).json({ error: "trackName is required" });
  }

  try {
    res.json(
      await searchAllLyricsTracks(params, {
        includeGenius: !skipGeniusLyricsImport && !localGeniusClient,
        includeGeniusLyrics: !localGeniusClient,
      }),
    );
  } catch (error) {
    console.error("Error searching lyrics providers:", {
      message: error.message,
      status: error.response?.status,
      code: error.code,
      trackName: params.track_name,
      artistName: params.artist_name,
      albumName: params.album_name,
    });
    res.status(502).json({ error: "Could not search LRCLIB" });
  }
});

app.get("/bible", async (req, res) => {
  let version = req.query.version;

  const bible = await fsPromise.readFile(
    `./bibles/${version}.json`,
    "utf8",
    function (err, data) {
      if (err) throw err;
      return JSON.parse(data);
    },
  );

  res.send(bible);
});

app.use("/db", (_req, res) =>
  res.status(410).json({ error: "Legacy CouchDB access is disabled." }),
);

app.get("/api/changelog", async (req, res) => {
  try {
    const changelogPath = path.join(dirname, "CHANGELOG.md");
    const changelogContent = await fsPromise.readFile(changelogPath, "utf8");
    res.setHeader("Content-Type", "text/plain");
    res.send(changelogContent);
  } catch (error) {
    console.error("Error reading changelog:", error);
    res.status(500).json({ error: "Failed to load changelog" });
  }
});

app.get("/api/release-notes", async (req, res) => {
  try {
    const notes = await readReleaseNotes(path.join(dirname, "release-notes"));
    res.json({ notes });
  } catch (error) {
    console.error("Error reading release notes:", error);
    res.status(500).json({ error: "Failed to load release notes" });
  }
});

app.use(
  "/api/churches/:churchId/media-storage",
  requireAppSession,
  requireFullAppAccess,
  (req, res, next) =>
    req.appSession.churchId === req.params.churchId
      ? next()
      : res.status(403).json({ error: "That church is not available." }),
);
app.post(
  "/api/churches/:churchId/media-storage/cloudinary/uploads",
  requireMutationCsrf,
  async (req, res) => {
    try {
      res.json(await providerStorageService.createCloudinaryImageUpload({
        churchId: req.params.churchId,
        mediaId: req.body?.mediaId,
      }));
    } catch (error) {
      res.status(error?.statusCode || 500).json({
        error: error?.message || "Could not create the image upload.",
        ...(error?.code ? { code: error.code } : {}),
        ...(error?.provider ? { provider: error.provider } : {}),
      });
    }
  },
);
app.post(
  "/api/churches/:churchId/media-storage/cloudinary/uploads/:uploadId/cancel",
  requireMutationCsrf,
  async (req, res) => {
    try {
      res.json(await providerStorageService.cancelCloudinaryUpload({
        churchId: req.params.churchId,
        uploadId: req.params.uploadId,
      }));
    } catch (error) {
      res.status(error?.statusCode || 500).json({
        error: error?.message || "Could not clean up the image upload.",
        ...(error?.code ? { code: error.code } : {}),
        ...(error?.provider ? { provider: error.provider } : {}),
      });
    }
  },
);
app.post(
  "/api/churches/:churchId/media-storage/cloudinary/commit",
  requireMutationCsrf,
  async (req, res) => {
    try {
      const asset = await providerStorageService.commitCloudinaryImage({
        churchId: req.params.churchId,
        uploadId: req.body?.uploadId,
        publicId: req.body?.publicId,
      });
      res.json({ asset });
    } catch (error) {
      res.status(error?.statusCode || 500).json({
        error: error?.message || "Could not commit the image to Media.",
        ...(error?.code ? { code: error.code } : {}),
        ...(error?.provider ? { provider: error.provider } : {}),
      });
    }
  },
);
app.post(
  "/api/churches/:churchId/media-storage/cloudinary/delete",
  requireMutationCsrf,
  async (req, res) => {
    try {
      res.json(await providerStorageService.deleteCloudinaryImage({
        churchId: req.params.churchId,
        publicId: req.body?.publicId,
      }));
    } catch (error) {
      res.status(error?.statusCode || 500).json({
        error: error?.message || "Could not delete the image.",
      });
    }
  },
);

app.use(
  "/api/churches/:churchId/mux",
  requireAppSession,
  requireFullAppAccess,
  (req, res, next) =>
    req.appSession.churchId === req.params.churchId
      ? next()
      : res.status(403).json({ error: "That church is not available." }),
);
app.post(
  "/api/churches/:churchId/mux/uploads",
  requireMutationCsrf,
  async (req, res) => {
    try {
      res.json(await providerStorageService.createMuxUpload({
        churchId: req.params.churchId,
        mediaId: req.body?.mediaId,
        title: req.body?.title,
        corsOrigin: req.get("origin"),
        temporary: req.body?.temporary === true,
      }));
    } catch (error) {
      res.status(error?.statusCode || 500).json({
        error: error?.message || "Could not create the video upload.",
      });
    }
  },
);
app.post(
  "/api/churches/:churchId/mux/uploads/:uploadId/cancel",
  requireMutationCsrf,
  async (req, res) => {
    try {
      res.json(await providerStorageService.cancelMuxUpload({
        churchId: req.params.churchId,
        uploadId: req.params.uploadId,
      }));
    } catch (error) {
      res.status(error?.statusCode || 500).json({
        error: error?.message || "Could not cancel the video upload.",
      });
    }
  },
);
app.get(
  "/api/churches/:churchId/mux/uploads/:uploadId",
  async (req, res) => {
    try {
      res.json(await providerStorageService.getMuxUpload({
        churchId: req.params.churchId,
        uploadId: req.params.uploadId,
      }));
    } catch (error) {
      res.status(error?.statusCode || 500).json({
        error: error?.message || "Could not read the video upload.",
      });
    }
  },
);
app.get(
  "/api/churches/:churchId/mux/assets/:assetId",
  async (req, res) => {
    try {
      res.json(await providerStorageService.getMuxAsset({
        churchId: req.params.churchId,
        assetId: req.params.assetId,
      }));
    } catch (error) {
      res.status(error?.statusCode || 500).json({
        error: error?.message || "Could not read the video asset.",
        ...(error?.code ? { code: error.code } : {}),
        ...(error?.provider ? { provider: error.provider } : {}),
      });
    }
  },
);
app.post(
  "/api/churches/:churchId/mux/assets/:assetId/delete",
  requireMutationCsrf,
  async (req, res) => {
    try {
      res.json(await providerStorageService.deleteMuxAsset({
        churchId: req.params.churchId,
        assetId: req.params.assetId,
      }));
    } catch (error) {
      res.status(error?.statusCode || 500).json({
        error: error?.message || "Could not delete the video.",
      });
    }
  },
);

app.delete(
  "/api/cloudinary/delete",
  requireAppSession,
  requireFullAppAccess,
  requireMutationCsrf,
  async (req, res) => {
    try {
      const { publicId, resourceType } = req.body || {};
      if (!publicId) {
        return res.status(400).json({ error: "publicId is required" });
      }
      if (resourceType && resourceType !== "image") {
        return res.status(400).json({
          error: "Only Cloudinary images can be deleted here.",
        });
      }

      return res.json(await providerStorageService.deleteCloudinaryImage({
        churchId: req.appSession.churchId,
        publicId,
      }));
    } catch (error) {
      res.status(error?.statusCode || 500).json({
        error: error?.message || "Failed to delete image",
      });
    }
  },
);

app.all("/api/mux/*path", (_req, res) =>
  res.status(410).json({ error: "Sign in to upload and manage church videos." }),
);

// Database sessions are issued from server-side CouchDB credentials. Require
// an existing WorshipSync app session before setting the CouchDB cookie.
app.get(
  "/api/getDbSession",
  (_req, res, next) =>
    couchDbAuthMode === "scoped"
      ? res.status(410).json({ error: "Legacy CouchDB sessions are disabled." })
      : next(),
  requireAppSession,
  async (req, res) => {
  try {
    // New churches need an empty CouchDB content DB before the client can
    // finish initial replication. Ensure it here so already-created churches
    // without a remote DB recover on the next controller open.
    try {
      const bootstrap = await resolveRequestBootstrap(req);
      const contentDatabaseKey = String(bootstrap?.database || "").trim();
      if (contentDatabaseKey) {
        await ensureWorshipSyncContentDatabase(contentDatabaseKey);
      }
    } catch (provisionError) {
      console.error(
        "Error ensuring church content database:",
        provisionError?.message || provisionError,
      );
      // Still establish the CouchDB cookie below; replication may retry once
      // the DB exists. Creation failure is logged for ops.
    }

    const couchURL = `https://${process.env.COUCHDB_HOST}/_session`;

    const loginResp = await axios({
      method: "POST",
      url: couchURL,
      headers: {
        Authorization:
          "Basic " +
          Buffer.from(
            `${process.env.COUCHDB_USER}:${process.env.COUCHDB_PASSWORD}`,
          ).toString("base64"),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      data: `name=${process.env.COUCHDB_USER}&password=${process.env.COUCHDB_PASSWORD}`,
    });

    const cookies = loginResp.headers["set-cookie"];

    // Clear only the old CouchDB cookie at the domain/path where this route
    // issued it. Never expire Firebase or WorshipSync authentication cookies.
    const hasCouchDbCookie = (req.headers.cookie || "")
      .split(";")
      .some((cookie) => cookie.trim().split("=", 1)[0] === "AuthSession");
    if (hasCouchDbCookie) {
      res.append(
        "Set-Cookie",
        "AuthSession=; Path=/; Domain=.worshipsync.net; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; Secure; HttpOnly; SameSite=None",
      );
    }

    if (cookies?.length) {
      // Set the new one exactly as CouchDB gave it, adjusting attributes
      cookies.forEach((cookie) => {
        const updatedCookie = cookie.replace(
          /; HttpOnly/,
          "; HttpOnly; SameSite=None; Secure; Domain=.worshipsync.net; Path=/",
        );
        res.append("Set-Cookie", updatedCookie);
      });
    }

    res.json({
      success: true,
      message: "New session established",
    });
  } catch (error) {
    console.error("Error getting CouchDB session:", error);
    const isAuthenticationFailure =
      error?.response?.status === 401 || error?.response?.status === 403;
    res.status(500).json({
      success: false,
      message: "Failed to establish session",
      failureKind: isAuthenticationFailure ? "authentication" : "server-connection",
    });
  }
  },
);

app.get(
  "/api/couchdb/credentials",
  setNoStoreHeaders,
  (req, res, next) =>
    couchDbAuthMode === "scoped"
      ? next()
      : res.status(410).json({ error: "Scoped CouchDB authentication is not enabled." }),
  requireAppSession,
  createCouchDbCredentialsHandler({
    resolveRequestBootstrap,
    ensureDatabaseSecure: (database) =>
      ensureNewWorshipSyncContentDatabaseSecure(database, {
        host: process.env.COUCHDB_HOST,
        user: process.env.COUCHDB_PROVISIONER_USER,
        password: process.env.COUCHDB_PROVISIONER_PASSWORD,
      }),
    ensureBibleDatabaseSecure: () =>
      ensureWorshipSyncBibleDatabaseSecure({
        host: process.env.COUCHDB_HOST,
        user: process.env.COUCHDB_PROVISIONER_USER,
        password: process.env.COUCHDB_PROVISIONER_PASSWORD,
      }),
    ensureBoardDatabaseSecure: (database) =>
      ensureNewWorshipSyncBoardDatabaseSecure(database, {
        host: process.env.COUCHDB_HOST,
        user: process.env.COUCHDB_PROVISIONER_USER,
        password: process.env.COUCHDB_PROVISIONER_PASSWORD,
      }),
    issueCredential: issueCouchDbJwt,
  }),
);

setupExpressErrorHandler(app);

const HASHED_FILENAME = /-[A-Za-z0-9]{8,}\.(js|css|png|jpg|jpeg|svg|woff2?)$/;

const dist = path.join(dirname, "client/dist");

app.use(
  express.static(dist, {
    setHeaders(res, filePath) {
      const name = path.basename(filePath);

      if (filePath.endsWith("index.html")) {
        res.setHeader("Cache-Control", "no-store");
      } else if (filePath.endsWith("service-worker.js")) {
        res.setHeader("Cache-Control", "no-cache");
      } else if (HASHED_FILENAME.test(name)) {
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      } else {
        res.setHeader("Cache-Control", "no-cache");
      }
    },
  }),
);

// Express 5 / path-to-regexp v8+: bare "*" is invalid; use a named wildcard.
app.get("/{*path}", async (req, res) => {
  const pathname = req.path;

  // Don’t serve index.html for these
  if (
    pathname === "/service-worker.js" ||
    pathname === "/manifest.json" ||
    pathname === "/manifest.webmanifest"
  ) {
    res.status(404).end();
    return;
  }

  // If it looks like a file, let express.static handle it
  if (/\.[a-z0-9]+$/i.test(pathname)) {
    res.status(404).end();
    return;
  }

  const publicShare = matchPublicShareRoute(
    pathname,
    req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "",
  );
  if (publicShare && isLinkPreviewCrawler(req.get("user-agent") || "")) {
    await sendPublicShareMetaPage(req, res, publicShare);
    return;
  }

  // SPA index: public paths mount PublicApp; everything else uses HashRouter
  res.sendFile(path.join(dist, "index.html"));
});

if (!serverTestNoListen) void restreamService.initializeConnections();

let activeHttpServer = null;
let shutdownStarted = false;

const startServerBackgroundWork = () => {
  if (process.env.WORSHIPSYNC_DISABLE_BACKGROUND_WORKERS === "true") {
    console.log("Background recovery and schedule dispatch workers are disabled by WORSHIPSYNC_DISABLE_BACKGROUND_WORKERS.");
    return;
  }
  startIntakeSubmissionDigestRecovery();
  startScheduleResponseDigestRecovery();
  startTeamSchedulePublicationEventRecovery();
  startScheduleInitialSmsBatchDispatcher();
};

const shutdownWebProcess = async (signal) => {
  if (shutdownStarted) return;
  shutdownStarted = true;
  console.log(`Received ${signal}; stopping schedule SMS dispatch and closing the web server.`);
  const forcedExit = setTimeout(() => {
    console.error("Web process shutdown reached its 25-second deadline; persisted dispatcher leases will recover on another process.");
    process.exit(0);
  }, 25_000);
  forcedExit.unref?.();
  const serverClosed = activeHttpServer
    ? new Promise((resolve) => activeHttpServer.close(resolve))
    : Promise.resolve();
  let dispatcherStopped = false;
  try {
    dispatcherStopped = await stopScheduleInitialSmsBatchDispatcher({ timeoutMs: 20_000 });
  } catch (error) {
    console.error("Could not stop schedule SMS dispatch cleanly:", error?.code || error?.name || "shutdown_error");
  }
  activeHttpServer?.closeAllConnections?.();
  let serverStopped = false;
  let closeTimeout;
  await Promise.race([
    serverClosed.then(() => { serverStopped = true; }),
    new Promise((resolve) => { closeTimeout = setTimeout(resolve, 5_000); }),
  ]);
  if (closeTimeout) clearTimeout(closeTimeout);
  if (dispatcherStopped && serverStopped) clearTimeout(forcedExit);
};

if (!serverTestNoListen) {
  process.once("SIGTERM", () => void shutdownWebProcess("SIGTERM"));
  process.once("SIGINT", () => void shutdownWebProcess("SIGINT"));

  if (isDevelopment) {
    const options = {
      key: fs.readFileSync("./local.worshipsync.net-key.pem"),
      cert: fs.readFileSync("./local.worshipsync.net.pem"),
    };

    activeHttpServer = https.createServer(options, app);
    activeHttpServer.listen(5000, "local.worshipsync.net", () => {
      console.log("HTTPS server running at https://local.worshipsync.net:5000");
      startServerBackgroundWork();
    });
  } else {
    activeHttpServer = app.listen(port, () => {
      console.log(`Listening on port ${port}`);
      startServerBackgroundWork();
    });
  }
}

export { app as serverApp };
