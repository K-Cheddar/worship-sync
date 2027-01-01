import {
  canReadCouchDbBoardDatabase,
  resolveCouchDbCapabilities,
} from "./couchDbJwt.js";
import { BIBLE_DATABASE_NAME } from "./couchDbConstants.js";
import { toWorshipSyncBoardsDbName } from "./couchDatabaseName.js";

export const setNoStoreHeaders = (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  next();
};

export const createCouchDbCredentialsHandler = ({
  resolveRequestBootstrap,
  ensureDatabaseSecure,
  ensureBibleDatabaseSecure,
  ensureBoardDatabaseSecure,
  issueCredential,
}) => async (req, res) => {
  try {
    const bootstrap = await resolveRequestBootstrap(req);
    const resolved = resolveCouchDbCapabilities(bootstrap);
    const includeBoardRequested = req.query?.includeBoardDatabase === "true";
    if (includeBoardRequested && !canReadCouchDbBoardDatabase(bootstrap)) {
      return res.status(403).json({ error: "Board synchronization is not available for this session." });
    }
    await ensureDatabaseSecure(resolved.database);
    const [includeBibleDatabase, includeBoardDatabase] = await Promise.all([
      (async () => {
        try {
          await ensureBibleDatabaseSecure();
          return true;
        } catch (error) {
          console.warn("Shared Bible authorization is unavailable; issuing credentials without Bible access.", {
            statusCode: Number.isInteger(error?.statusCode) ? error.statusCode : 0,
            reason: typeof error?.securityInspection?.reason === "string" ? error.securityInspection.reason : "",
          });
          return false;
        }
      })(),
      (async () => {
        if (!includeBoardRequested || typeof ensureBoardDatabaseSecure !== "function") return false;
        try {
          await ensureBoardDatabaseSecure(resolved.database);
          return true;
        } catch (error) {
          console.warn("Tenant board authorization is unavailable; issuing credentials without board access.", {
            statusCode: Number.isInteger(error?.statusCode) ? error.statusCode : 0,
            reason: typeof error?.securityInspection?.reason === "string" ? error.securityInspection.reason : "",
          });
          return false;
        }
      })(),
    ]);
    const credential = issueCredential({ bootstrap, includeBibleDatabase, includeBoardDatabase });
    const expectedDatabases = [
      resolved.database,
      ...(includeBibleDatabase ? [BIBLE_DATABASE_NAME] : []),
      ...(includeBoardDatabase ? [toWorshipSyncBoardsDbName(resolved.database)] : []),
    ];
    if (
      credential.database !== resolved.database ||
      !Array.isArray(credential.authorizedDatabases) ||
      credential.authorizedDatabases.length !== expectedDatabases.length ||
      expectedDatabases.some((database) => !credential.authorizedDatabases.includes(database))
    ) {
      return res.status(403).json({ error: "That content database is not available." });
    }
    return res.json({
      database: credential.database,
      authorizedDatabases: expectedDatabases,
      token: credential.token,
      expiresAt: credential.expiresAt,
    });
  } catch (error) {
    const statusCode = Number.isInteger(error?.statusCode)
      ? error.statusCode
      : 503;
    // Do not include tokens, private keys, or upstream response bodies in logs.
    console.error("Scoped CouchDB credential request failed:", {
      statusCode,
      code: error?.code || "",
    });
    return res.status(statusCode).json({
      error:
        statusCode === 401 || statusCode === 403
          ? error.message
          : "Scoped database synchronization is unavailable.",
    });
  }
};
