export const registerLegacyCouchRoutes = (
  app,
  { requireAppSession, establishSharedCouchSession },
) => {
  app.use("/db", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    return res.status(410).json({
      error: "Direct database proxy access has been retired.",
    });
  });

  app.get(
    "/api/getDbSession",
    requireAppSession,
    establishSharedCouchSession,
  );
};
