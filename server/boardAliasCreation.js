import { getBoardAliasIncarnationId } from "./boardService.js";

const isConflict = (error) => error?.response?.status === 409 || error?.status === 409;

const includesBoardLifetime = (aliasDoc, boardId) => Boolean(boardId && (
  getBoardAliasIncarnationId(aliasDoc) === boardId ||
  aliasDoc.currentBoardId === boardId ||
  aliasDoc.history?.includes?.(boardId) ||
  aliasDoc.sessions?.some?.((session) => session.id === boardId)
));

/** Complete a pending reservation using only the CouchDB revision captured by that reservation. */
export const createPendingBoardCreationCompleter = ({
  registry,
  normalizeAliasId,
  getAliasDocId,
  getBoardDoc,
  createAliasDoc,
  putBoardDoc,
  getBoardAliasIncarnationId: getIncarnationId = getBoardAliasIncarnationId,
  emitBoardEvent = () => {},
  invalidateBoardAliasIdsByDatabaseCache = () => {},
}) => async (reservation) => {
  const creation = reservation?.creation;
  if (reservation?.state !== "pending") return null;
  const aliasId = normalizeAliasId(reservation.aliasId || creation?.aliasId || "");
  const database = reservation.database;
  if (!aliasId || !database) return null;

  let aliasDoc = await getBoardDoc(getAliasDocId(aliasId), database);
  if (!creation?.boardId || !creation?.title) {
    if (!aliasDoc) return null;
    const linkedToReservation = aliasDoc.database === database &&
      normalizeAliasId(aliasDoc.aliasId || "") === aliasId &&
      (!reservation.currentBoardId || includesBoardLifetime(aliasDoc, reservation.currentBoardId));
    if (!linkedToReservation) return null;
    const recovered = await registry.recoverPending(
      aliasId,
      database,
      aliasDoc.currentBoardId,
      reservation.reservationId,
      { allowGenerationAdvance: aliasDoc.currentBoardId !== reservation.currentBoardId },
    );
    if (!recovered) return null;
    emitBoardEvent(aliasId, "alias-created");
    invalidateBoardAliasIdsByDatabaseCache();
    return aliasDoc;
  }

  if (!reservation.ownerToken) return null;
  if (!aliasDoc) {
    // Reservations created before the revision was captured may adopt an already-written alias,
    // but cannot create one from a newly observed tombstone.
    if (!Object.prototype.hasOwnProperty.call(creation, "baseAliasRevision")) return null;
    aliasDoc = createAliasDoc({
      aliasId,
      title: creation.title,
      database,
      boardId: creation.boardId,
      presentationFontScale: creation.presentationFontScale,
      timestamp: creation.timestamp,
    });
    if (creation.baseAliasRevision) aliasDoc._rev = creation.baseAliasRevision;
    try {
      const response = await putBoardDoc(aliasDoc, database);
      aliasDoc._rev = response.rev;
    } catch (error) {
      if (!isConflict(error)) throw error;
      aliasDoc = await getBoardDoc(getAliasDocId(aliasId), database);
    }
  }

  const ownsPersistedAlias = aliasDoc?.database === database &&
    normalizeAliasId(aliasDoc.aliasId || "") === aliasId;
  if (!ownsPersistedAlias || !includesBoardLifetime(aliasDoc, creation.boardId) ||
    getIncarnationId(aliasDoc) !== creation.boardId) return null;

  await registry.activate(aliasId, reservation.ownerToken, {
    currentBoardId: aliasDoc.currentBoardId,
  });
  const latest = await getBoardDoc(getAliasDocId(aliasId), database);
  if (latest?.database !== database || normalizeAliasId(latest.aliasId || "") !== aliasId ||
    !includesBoardLifetime(latest, creation.boardId) || getIncarnationId(latest) !== creation.boardId) return null;
  emitBoardEvent(aliasId, "alias-created");
  invalidateBoardAliasIdsByDatabaseCache();
  return latest;
};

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
    const aliasDocId = getAliasDocId(aliasId);
    const existingAlias = await getBoardDoc(aliasDocId, database);
    if (existingAlias) {
      const owner = durableRegistryEnabled ? await registry.get(aliasId) : null;
      if (owner?.state === "pending" && owner.database === database &&
        includesBoardLifetime(existingAlias, owner.creation?.boardId)) {
        const recoveredAlias = await completePendingBoardCreation(owner);
        if (recoveredAlias) {
          return res.status(200).json({
            alias: serializeBoardAlias(recoveredAlias),
            board: serializeBoardDoc(getBoardSessionFromAlias(recoveredAlias)),
          });
        }
        return res.status(503).json({
          success: false,
          outcome: "pending",
          error: "The board is still being confirmed. Refresh the board list shortly.",
        });
      }
      return res.status(409).json({ outcome: "conflict", error: "That link name is already in use." });
    }
    const baseAliasRevision = await getDeletedBoardAliasRevision(aliasId, database);
    const timestamp = now();
    const boardDoc = createBoardDoc({ aliasId, database, timestamp });
    let reservation = null;
    if (durableRegistryEnabled) {
      reservation = await registry.claim(aliasId, database, boardDoc.id, {
        creation: {
          aliasId,
          title,
          boardId: boardDoc.id,
          timestamp,
          baseAliasRevision,
        },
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

    const aliasDoc = createAliasDoc({ aliasId, title, database, boardId: boardDoc.id, timestamp });
    if (baseAliasRevision) aliasDoc._rev = baseAliasRevision;
    try {
      const response = await putBoardDoc(aliasDoc, database);
      aliasDoc._rev = response.rev;
      if (reservation) await registry.activate(aliasId, reservation.ownerToken);
    } catch (error) {
      const persistedAlias = await getBoardDoc(getAliasDocId(aliasId), database).catch(() => null);
      if (persistedAlias?.database === database && persistedAlias.aliasId === aliasId &&
        includesBoardLifetime(persistedAlias, boardDoc.id)) {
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
