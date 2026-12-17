const isConflict = (error) => error?.response?.status === 409 || error?.status === 409;

/** Create one CouchDB-owned alias aggregate, with an optional global reservation. */
export const createBoardAliasCreationHandler = ({
  durableRegistryEnabled,
  registry,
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
  now = Date.now,
  onError = () => {},
}) => async (req, res) => {
  try {
    const database = req.appSession.database;
    const validation = validateAliasInput({ ...(req.body || {}), database });
    if (!validation.ok) return res.status(400).json({ error: validation.error });

    const { aliasId, title } = validation.value;
    await ensureBoardDbExists(database);
    const timestamp = now();
    const boardDoc = createBoardDoc({ aliasId, database, timestamp });
    let reservation = null;
    if (durableRegistryEnabled) {
      reservation = await registry.claim(aliasId, database, boardDoc.id, {
        creation: { aliasId, title, boardId: boardDoc.id, timestamp },
      });
      if (!reservation.claimed) {
        const owner = reservation.owner;
        if (owner?.state === "pending" && owner.database === database) {
          const recoveredAlias = await completePendingBoardCreation(owner);
          if (recoveredAlias) {
            return res.status(200).json({
              alias: serializeBoardAlias(recoveredAlias),
              board: serializeBoardDoc(getBoardSessionFromAlias(recoveredAlias)),
            });
          }
        }
        return res.status(409).json({
          outcome: owner?.state === "deleting" ? "pending" : "conflict",
          error: owner?.state === "deleting"
            ? "This link is still being removed. Refresh the board list and try again shortly."
            : "That link name is already in use.",
        });
      }
    }

    const existingAlias = await getBoardDoc(getAliasDocId(aliasId), database);
    if (existingAlias) {
      if (reservation) {
        await registry.release(aliasId, {
          ownerToken: reservation.ownerToken,
          database,
          expectedReservationId: reservation.ownerToken,
        });
      }
      return res.status(409).json({ outcome: "conflict", error: "That link name is already in use." });
    }

    const aliasDoc = createAliasDoc({ aliasId, title, database, boardId: boardDoc.id, timestamp });
    try {
      const deletedAliasRevision = await getDeletedBoardAliasRevision(aliasId, database);
      if (deletedAliasRevision) aliasDoc._rev = deletedAliasRevision;
      const response = await putBoardDoc(aliasDoc, database);
      aliasDoc._rev = response.rev;
      if (reservation) await registry.activate(aliasId, reservation.ownerToken);
    } catch (error) {
      const persistedAlias = await getBoardDoc(getAliasDocId(aliasId), database).catch(() => null);
      if (persistedAlias?.database === database && persistedAlias.aliasId === aliasId &&
        persistedAlias.currentBoardId === boardDoc.id) {
        return res.status(503).json({
          success: false,
          outcome: "pending",
          error: "The board was saved but could not be confirmed yet. Refresh the board list shortly.",
        });
      }
      if (reservation && isConflict(error)) {
        await registry.release(aliasId, {
          ownerToken: reservation.ownerToken,
          database,
          expectedReservationId: reservation.ownerToken,
        });
        return res.status(409).json({ outcome: "conflict", error: "That link name is already in use." });
      }
      throw error;
    }

    emitBoardEvent(aliasId, "alias-created");
    invalidateBoardAliasIdsByDatabaseCache();
    return res.status(201).json({
      alias: serializeBoardAlias(aliasDoc),
      board: serializeBoardDoc(getBoardSessionFromAlias(aliasDoc)),
    });
  } catch (error) {
    onError("Error creating board alias:", error);
    if (isConflict(error) || error.statusCode === 409) {
      return res.status(409).json({ outcome: "conflict", error: "That link name is already in use." });
    }
    return res.status(error.statusCode || 500).json({
      outcome: "unknown",
      error: "Could not create discussion board.",
    });
  }
};
