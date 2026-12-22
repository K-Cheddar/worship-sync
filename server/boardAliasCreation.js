import { randomUUID } from "node:crypto";
import {
  createPendingBoardAliasLifecycleDoc,
  getBoardAliasIncarnationId,
  isActiveBoardAliasDoc,
  isBoardAliasLifecycleDoc,
} from "./boardService.js";

const isConflict = (error) => error?.response?.status === 409 || error?.status === 409;

const includesBoardLifetime = (aliasDoc, boardId) => Boolean(boardId && (
  getBoardAliasIncarnationId(aliasDoc) === boardId ||
  aliasDoc.currentBoardId === boardId ||
  aliasDoc.history?.includes?.(boardId) ||
  aliasDoc.sessions?.some?.((session) => session.id === boardId)
));

const isPendingMarkerFor = (document, reservation, database, aliasId) =>
  isBoardAliasLifecycleDoc(document) && document.lifecycleState === "creating" &&
  document.database === database && document._id === `alias:${aliasId}` &&
  document.boardId === reservation?.creation?.boardId &&
  document.reservationId === reservation?.reservationId;

const isAliasForCreation = (document, reservation, database, aliasId) => {
  const creation = reservation?.creation;
  if (!isActiveBoardAliasDoc(document) || document.database !== database ||
    document.aliasId !== aliasId || !includesBoardLifetime(document, creation?.boardId) ||
    getBoardAliasIncarnationId(document) !== creation?.boardId) return false;
  if (!creation?.lifecycleRevision) return true;
  return document.creationReservationId === reservation.reservationId &&
    document.creationLifecycleRevision === creation.lifecycleRevision;
};

const creationReservationFromMarker = (marker) => ({
  aliasId: marker._id.slice("alias:".length),
  database: marker.database,
  currentBoardId: marker.boardId,
  ownerToken: marker.reservationId,
  reservationId: marker.reservationId,
  state: "pending",
  creation: {
    aliasId: marker._id.slice("alias:".length),
    title: marker.title,
    boardId: marker.boardId,
    timestamp: marker.timestamp,
    presentationFontScale: marker.presentationFontScale,
  },
});

/**
 * Finish a durable create reservation. A revisionless CouchDB write can create
 * only a hidden lifecycle marker. Publishing the board always advances the
 * exact marker revision bound to this reservation and board incarnation.
 */
export const createPendingBoardCreationCompleter = ({
  durableRegistryEnabled = true,
  registry,
  normalizeAliasId,
  getAliasDocId,
  getBoardDoc,
  createAliasDoc,
  putBoardDoc,
  createLifecycleDoc = createPendingBoardAliasLifecycleDoc,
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
    if (!isActiveBoardAliasDoc(aliasDoc)) return null;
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

  if (durableRegistryEnabled && (!reservation.ownerToken || !reservation.reservationId)) return null;

  if (isAliasForCreation(aliasDoc, reservation, database, aliasId)) {
    if (aliasDoc.deletionPending) return null;
    if (durableRegistryEnabled) {
      await registry.activate(aliasId, reservation.ownerToken, {
        currentBoardId: aliasDoc.currentBoardId,
        lifecycleRevision: creation.lifecycleRevision || aliasDoc.creationLifecycleRevision,
      });
    }
    const latest = await getBoardDoc(getAliasDocId(aliasId), database);
    if (!isAliasForCreation(latest, reservation, database, aliasId) || latest.deletionPending) return null;
    emitBoardEvent(aliasId, "alias-created");
    invalidateBoardAliasIdsByDatabaseCache();
    return latest;
  }

  let lifecycleDoc;
  if (isPendingMarkerFor(aliasDoc, reservation, database, aliasId)) {
    lifecycleDoc = aliasDoc;
    if (creation.lifecycleRevision && creation.lifecycleRevision !== lifecycleDoc._rev) return null;
  } else {
    // A retired marker can be reused only from the exact revision captured by
    // this reservation. An empty base never adopts a later retirement fence.
    const baseAliasRevision = creation.baseAliasRevision;
    const isCapturedRetirement = isBoardAliasLifecycleDoc(aliasDoc) &&
      aliasDoc.lifecycleState === "retired" && Boolean(baseAliasRevision) &&
      aliasDoc._rev === baseAliasRevision;
    const isMissing = !aliasDoc && Object.prototype.hasOwnProperty.call(creation, "baseAliasRevision");
    if (!isCapturedRetirement && !isMissing) return null;

    lifecycleDoc = createLifecycleDoc({
      aliasId,
      database,
      boardId: creation.boardId,
      reservationId: reservation.reservationId,
      title: creation.title,
      presentationFontScale: creation.presentationFontScale,
      timestamp: creation.timestamp,
    });
    if (baseAliasRevision) lifecycleDoc._rev = baseAliasRevision;
    try {
      const response = await putBoardDoc(lifecycleDoc, database);
      lifecycleDoc._rev = response.rev;
    } catch (error) {
      // A lost acknowledgement is not proof the write failed. Adopt only the
      // exact marker created for this reservation, never a newer lifecycle.
      const latest = await getBoardDoc(getAliasDocId(aliasId), database).catch(() => null);
      if (isPendingMarkerFor(latest, reservation, database, aliasId)) {
        lifecycleDoc = latest;
      } else if (isConflict(error)) {
        return null;
      } else {
        throw error;
      }
    }
  }

  if (!isPendingMarkerFor(lifecycleDoc, reservation, database, aliasId) || !lifecycleDoc._rev) return null;
  if (durableRegistryEnabled) {
    const bound = await registry.bindCreationLifecycle(aliasId, reservation.ownerToken, {
      boardId: creation.boardId,
      lifecycleRevision: lifecycleDoc._rev,
    });
    if (!bound) return null;
    creation.lifecycleRevision = lifecycleDoc._rev;
  }

  const nextAlias = createAliasDoc({
    aliasId,
    title: creation.title,
    database,
    boardId: creation.boardId,
    presentationFontScale: creation.presentationFontScale,
    timestamp: creation.timestamp,
  });
  // No board content is sent without the revision of this operation's marker.
  nextAlias._rev = lifecycleDoc._rev;
  nextAlias.creationReservationId = reservation.reservationId;
  nextAlias.creationLifecycleRevision = lifecycleDoc._rev;

  let savedAlias = nextAlias;
  try {
    const response = await putBoardDoc(nextAlias, database);
    savedAlias._rev = response.rev;
  } catch (error) {
    const latest = await getBoardDoc(getAliasDocId(aliasId), database).catch(() => null);
    if (isAliasForCreation(latest, reservation, database, aliasId)) {
      savedAlias = latest;
    } else if (isConflict(error)) {
      return null;
    } else {
      throw error;
    }
  }

  if (!isAliasForCreation(savedAlias, reservation, database, aliasId)) return null;
  if (durableRegistryEnabled) {
    await registry.activate(aliasId, reservation.ownerToken, {
      currentBoardId: savedAlias.currentBoardId,
      lifecycleRevision: lifecycleDoc._rev,
    });
  }
  const latest = await getBoardDoc(getAliasDocId(aliasId), database);
  if (!isAliasForCreation(latest, reservation, database, aliasId) || latest.deletionPending) return null;
  emitBoardEvent(aliasId, "alias-created");
  invalidateBoardAliasIdsByDatabaseCache();
  return latest;
};

/** Create or recover one CouchDB-owned alias aggregate, with an optional global reservation. */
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
  createId = randomUUID,
  now = Date.now,
  onError = () => {},
}) => async (req, res) => {
  const respondWithAlias = (aliasDoc, status) => res.status(status).json({
    alias: serializeBoardAlias(aliasDoc),
    board: serializeBoardDoc(getBoardSessionFromAlias(aliasDoc)),
  });
  const respondPending = () => res.status(503).json({
    success: false,
    outcome: "pending",
    error: "The board is still being confirmed. Refresh the board list shortly.",
  });
  try {
    const database = req.appSession.database;
    const validation = validateAliasInput({ ...(req.body || {}), database });
    if (!validation.ok) return res.status(400).json({ error: validation.error });

    const { aliasId, title } = validation.value;
    await ensureBoardDbExists(database);
    const aliasDocId = getAliasDocId(aliasId);
    const existingAlias = await getBoardDoc(aliasDocId, database);

    if (isActiveBoardAliasDoc(existingAlias)) {
      const owner = durableRegistryEnabled ? await registry.get(aliasId) : null;
      if (owner?.state === "pending" && owner.database === database &&
        includesBoardLifetime(existingAlias, owner.creation?.boardId)) {
        const recoveredAlias = await completePendingBoardCreation(owner);
        if (recoveredAlias) return respondWithAlias(recoveredAlias, 200);
        return respondPending();
      }
      return res.status(409).json({ outcome: "conflict", error: "That link name is already in use." });
    }

    if (isBoardAliasLifecycleDoc(existingAlias) && existingAlias.lifecycleState === "creating") {
      if (durableRegistryEnabled) {
        const owner = await registry.get(aliasId);
        if (owner?.state === "pending" && owner.database === database &&
          owner.reservationId === existingAlias.reservationId &&
          owner.creation?.boardId === existingAlias.boardId) {
          const recoveredAlias = await completePendingBoardCreation(owner);
          if (recoveredAlias) return respondWithAlias(recoveredAlias, 200);
        }
      } else if (existingAlias.database === database && existingAlias.boardId && existingAlias.reservationId) {
        const recoveredAlias = await completePendingBoardCreation(creationReservationFromMarker(existingAlias));
        if (recoveredAlias) return respondWithAlias(recoveredAlias, 200);
      }
      return respondPending();
    }

    if (existingAlias && !(
      isBoardAliasLifecycleDoc(existingAlias) && existingAlias.lifecycleState === "retired"
    )) {
      return res.status(409).json({ outcome: "conflict", error: "That link name is already in use." });
    }

    const baseAliasRevision = existingAlias?._rev || await getDeletedBoardAliasRevision(aliasId, database);
    const timestamp = now();
    const boardDoc = createBoardDoc({ aliasId, database, timestamp });
    let reservation;
    if (durableRegistryEnabled) {
      const claimed = await registry.claim(aliasId, database, boardDoc.id, {
        creation: {
          aliasId,
          title,
          boardId: boardDoc.id,
          timestamp,
          baseAliasRevision,
        },
      });
      if (!claimed.claimed) {
        const owner = claimed.owner;
        if (owner?.state === "pending" && owner.database === database) {
          const recoveredAlias = await completePendingBoardCreation(owner);
          if (recoveredAlias) return respondWithAlias(recoveredAlias, 200);
          return respondPending();
        }
        return res.status(409).json({
          outcome: owner?.state === "deleting" ? "pending" : "conflict",
          error: owner?.state === "deleting"
            ? "This link is still being removed. Refresh the board list and try again shortly."
            : "That link name is already in use.",
        });
      }
      reservation = {
        aliasId,
        database,
        currentBoardId: boardDoc.id,
        ownerToken: claimed.ownerToken,
        reservationId: claimed.ownerToken,
        state: "pending",
        creation: {
          aliasId,
          title,
          boardId: boardDoc.id,
          timestamp,
          baseAliasRevision,
        },
      };
    } else {
      const reservationId = createId();
      reservation = {
        aliasId,
        database,
        currentBoardId: boardDoc.id,
        ownerToken: reservationId,
        reservationId,
        state: "pending",
        creation: {
          aliasId,
          title,
          boardId: boardDoc.id,
          timestamp,
          baseAliasRevision,
        },
      };
    }

    let createdAlias;
    try {
      createdAlias = await completePendingBoardCreation(reservation);
    } catch (error) {
      const persisted = await getBoardDoc(aliasDocId, database).catch(() => null);
      if (isPendingMarkerFor(persisted, reservation, database, aliasId) ||
        isAliasForCreation(persisted, reservation, database, aliasId)) {
        onError("Discussion board creation is pending confirmation:", error);
        return respondPending();
      }
      if (durableRegistryEnabled) {
        const current = await registry.get(aliasId).catch(() => null);
        if (current?.state === "pending" && current.reservationId === reservation.reservationId) {
          onError("Discussion board creation is pending confirmation:", error);
          return respondPending();
        }
      }
      throw error;
    }
    if (createdAlias) {
      return respondWithAlias(createdAlias, 201);
    }

    const persisted = await getBoardDoc(aliasDocId, database).catch(() => null);
    const pendingOwned = isPendingMarkerFor(persisted, reservation, database, aliasId) ||
      isAliasForCreation(persisted, reservation, database, aliasId);
    if (pendingOwned || persisted?.deletionPending) return respondPending();
    if (durableRegistryEnabled) {
      await registry.release(aliasId, {
        ownerToken: reservation.ownerToken,
        database,
        expectedReservationId: reservation.reservationId,
      }).catch(() => false);
    }
    return res.status(409).json({ outcome: "conflict", error: "That link name is already in use." });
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
