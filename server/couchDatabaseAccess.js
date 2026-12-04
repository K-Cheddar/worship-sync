/** Restrict the legacy CouchDB HTTP bridge to the caller's own content DB. */
export const createCouchDatabasePathGuard = (toContentDatabaseName) =>
  (req, res, next) => {
    let requestedDatabase = "";
    try {
      const pathname = new URL(req.originalUrl || req.url || "/", "https://local.invalid").pathname;
      requestedDatabase = decodeURIComponent(pathname.split("/")[2] || "");
    } catch {
      return res.status(400).send({ error: "Invalid database path." });
    }

    let allowedDatabase = "";
    try {
      allowedDatabase = toContentDatabaseName(req.appSession?.database);
    } catch {
      return res.status(403).send({ error: "That database is not available." });
    }

    if (!requestedDatabase || requestedDatabase !== allowedDatabase) {
      return res.status(403).send({ error: "That database is not available." });
    }
    return next();
  };
