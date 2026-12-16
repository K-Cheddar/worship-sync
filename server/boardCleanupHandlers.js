import {
  filterBoardDocumentsForGenerations,
  inspectBoardBulkDeleteResults,
} from "./boardBulkDelete.js";
import { getBoardPostRange } from "./boardService.js";

const respondBoardDeletePartial = (res, summary, error, extra = {}) => res.status(207).json({
  success: false,
  error,
  deletedCount: summary.deletedCount,
  failedCount: summary.failedCount,
  failedDocumentIds: summary.failures.map((failure) => failure.id),
  ...extra,
});

const boardIdsForAlias = (aliasDoc) => Array.from(new Set([
  aliasDoc.currentBoardId,
  ...(Array.isArray(aliasDoc.history) ? aliasDoc.history : []),
].filter(Boolean)));

/** Express handlers for board cleanup. Dependencies keep route decisions testable against persisted stores. */
export const createBoardCleanupHandlers = ({
  authMode,
  useDurableAliasRegistry = authMode === "scoped",
  normalizeAliasId,
  getAliasDocId,
  getBoardAliasDoc,
  getBoardDoc,
  getBoardDocsByRange,
  bulkDeleteBoardDocs,
  requireBoardDatabaseAccess,
  registry,
  isBoardAliasReservationForGeneration,
  emitBoardEvent,
  invalidateBoardAliasIdsByDatabaseCache,
  closeBoardSseClients,
  onError = () => {},
}) => {
  const durableRegistryEnabled = useDurableAliasRegistry;
  const getLiveBoardDocumentsForAlias = async (aliasId, databaseKey) => {
    const [boardRows, postRows] = await Promise.all([
      getBoardDocsByRange({
        startkey: "board:",
        endkey: `board:${String.fromCharCode(0xfff0)}`,
        databaseKey,
      }),
      getBoardDocsByRange({
        startkey: "post:",
        endkey: `post:${String.fromCharCode(0xfff0)}`,
        databaseKey,
      }),
    ]);
    return [...boardRows, ...postRows]
      .flatMap((row) => row.doc ? [row.doc] : [])
      .filter((doc) => doc.aliasId === aliasId && doc.database === databaseKey);
  };

  const currentReservation = async (aliasId, database, reservationId, deletionId) => {
    const current = await registry.get(aliasId);
    if (!current || current.database !== database || current.reservationId !== reservationId ||
      current.state !== "deleting" || current.deletion?.id !== deletionId) return null;
    return current;
  };

  const mutationCount = async (aliasId, database, reservationId, deletionId) => {
    const current = await currentReservation(aliasId, database, reservationId, deletionId);
    if (!current) return null;
    return registry.getActiveMutationCount(aliasId, { database, expectedReservationId: reservationId });
  };

  const returnMutationPending = (res, deletionId, activeMutationCount) => res.status(207).json({
    success: false,
    error: "The board is still finishing a change. Continue cleanup to remove it.",
    deletedCount: 0,
    failedCount: 0,
    mutationInProgress: activeMutationCount > 0,
    cleanupPending: true,
    deletionId,
  });

  const softReset = async (req, res) => {
    try {
      const aliasId = normalizeAliasId(req.params.aliasId || "");
      const aliasDoc = await getBoardAliasDoc(aliasId);
      if (!aliasDoc) return res.status(404).json({ error: "Discussion board not found." });
      if (!requireBoardDatabaseAccess(req, res, aliasDoc.database)) return;
      const expectedCurrentBoardId = String(req.body?.expectedCurrentBoardId || "").trim();
      if (expectedCurrentBoardId && aliasDoc.currentBoardId !== expectedCurrentBoardId) {
        return res.status(409).json({
          error: "The discussion board session changed. Review it before clearing posts.",
        });
      }

      let mutation = null;
      let heartbeat = null;
      let renewal = Promise.resolve();
      if (durableRegistryEnabled) {
        const reservation = await registry.get(aliasId);
        if (reservation?.state !== "active" || reservation.database !== aliasDoc.database ||
          !reservation.reservationId || reservation.currentBoardId !== aliasDoc.currentBoardId) {
          return res.status(409).json({ error: "The board changed. Refresh the board list before clearing posts." });
        }
        mutation = await registry.beginMutation(aliasId, {
          database: aliasDoc.database,
          expectedReservationId: reservation.reservationId,
          currentBoardId: aliasDoc.currentBoardId,
          operation: "soft-reset",
        });
        if (!mutation.acquired) {
          return res.status(409).json({
            code: "BOARD_CLEANUP_IN_PROGRESS",
            error: "This board is being removed. Refresh the board list before clearing posts.",
          });
        }
        mutation = { ...mutation, reservationId: reservation.reservationId };
        heartbeat = setInterval(() => {
          renewal = renewal.then(() => registry.renewMutation(aliasId, {
            database: aliasDoc.database,
            expectedReservationId: reservation.reservationId,
            token: mutation.token,
          })).catch((error) => onError("Could not renew board post cleanup:", error));
        }, 30_000);
        heartbeat.unref?.();
      }

      try {

      const range = getBoardPostRange(aliasDoc.currentBoardId);
      const rows = await getBoardDocsByRange({ ...range, databaseKey: aliasDoc.database });
      const docs = rows.flatMap((row) => (row.doc ? [row.doc] : []));
      const deletion = await bulkDeleteBoardDocs(docs, aliasDoc.database);
      if (deletion.deletedCount) emitBoardEvent(aliasId, "board-soft-reset");

      const currentAlias = await getBoardAliasDoc(aliasId);
      if (!currentAlias || currentAlias.currentBoardId !== aliasDoc.currentBoardId) {
        return res.status(207).json({
          success: false,
          error: "The board session changed while posts were being cleared.",
          deletedCount: deletion.deletedCount,
          failedCount: 0,
          sessionChanged: true,
        });
      }

      const remainingRows = await getBoardDocsByRange({
        ...getBoardPostRange(aliasDoc.currentBoardId),
        databaseKey: aliasDoc.database,
      });
      const remainingPosts = remainingRows.flatMap((row) => row.doc ? [row.doc] : []);
      if (remainingPosts.length) {
        const remaining = inspectBoardBulkDeleteResults(remainingPosts, []);
        return respondBoardDeletePartial(
          res,
          remaining,
          "Some discussion posts could not be cleared.",
          { deletedCount: deletion.deletedCount, cleanupStage: "posts" },
        );
      }
      return res.json({ success: true, deletedCount: deletion.deletedCount });
      } finally {
        if (heartbeat) clearInterval(heartbeat);
        await renewal;
        if (mutation?.token) {
          await registry.finishMutation(aliasId, {
            database: aliasDoc.database,
            expectedReservationId: mutation.reservationId,
            token: mutation.token,
          }).catch((error) => onError("Could not finish board post cleanup:", error));
        }
      }
    } catch (error) {
      onError("Error soft resetting board:", error);
      return res.status(500).json({ error: "Could not clear posts." });
    }
  };

  const deleteAlias = async (req, res) => {
    try {
      const aliasId = normalizeAliasId(req.params.aliasId || "");
      const expectedCurrentBoardId = String(req.body?.expectedCurrentBoardId || "").trim();
      let aliasDoc = await getBoardAliasDoc(aliasId);
      let reservation = durableRegistryEnabled ? await registry.get(aliasId) : null;
      let deletionId;
      let database;

      if (aliasDoc) {
        database = aliasDoc.database;
        if (!requireBoardDatabaseAccess(req, res, database)) return;
        const deletingReservation = reservation?.state === "deleting" && reservation.deletion?.id &&
          (!expectedCurrentBoardId || reservation.deletion.expectedCurrentBoardId === expectedCurrentBoardId) &&
          (reservation.deletion.boardIds || []).includes(aliasDoc.currentBoardId);
        if (expectedCurrentBoardId && aliasDoc.currentBoardId !== expectedCurrentBoardId && !deletingReservation) {
          return res.status(409).json({
            code: "BOARD_ALIAS_GENERATION_CHANGED",
            error: "The board session changed. Review it before deleting the board.",
          });
        }

        if (durableRegistryEnabled) {
          if (!reservation && authMode !== "scoped") {
            const registered = await registry.registerExisting(aliasId, database, aliasDoc.currentBoardId);
            if (registered.conflict) return res.status(409).json({ error: "The board link changed. Refresh the board list before deleting it." });
            reservation = await registry.get(aliasId);
          }
          if (reservation?.state === "deleting" && reservation.database === database && reservation.deletion?.id && deletingReservation) {
            deletionId = reservation.deletion.id;
          } else if (reservation?.state !== "active" || reservation.database !== database || !reservation.reservationId) {
            return res.status(409).json({ error: "The board link changed. Refresh the board list before deleting it." });
          } else {
            const started = await registry.beginDeletion(aliasId, {
              database,
              expectedReservationId: reservation.reservationId,
              expectedCurrentBoardId: aliasDoc.currentBoardId,
              boardIds: boardIdsForAlias(aliasDoc),
              metadata: {
                aliasId,
                title: aliasDoc.title || "Discussion board",
                currentBoardId: aliasDoc.currentBoardId,
                history: Array.isArray(aliasDoc.history) ? aliasDoc.history : [],
                createdAt: aliasDoc.createdAt,
              },
            });
            if (!started.deletionId) {
              return res.status(409).json({
                code: "BOARD_ALIAS_GENERATION_CHANGED",
                error: "The board link changed while cleanup was starting. Refresh the board list before trying again.",
              });
            }
            deletionId = started.deletionId;
          }
          reservation = await currentReservation(aliasId, database, reservation.reservationId, deletionId);
          if (!reservation) {
            return res.status(409).json({ code: "BOARD_ALIAS_GENERATION_CHANGED", error: "The board link changed during cleanup." });
          }
        }
      } else if (durableRegistryEnabled) {
        database = reservation?.database;
        if (!database || !reservation?.reservationId) {
          if (!reservation && expectedCurrentBoardId) {
            return res.json({ deletedAliasId: aliasId, deletedCount: 0, alreadyDeleted: true });
          }
          return res.status(404).json({ error: "Discussion board not found." });
        }
        if (!requireBoardDatabaseAccess(req, res, database)) return;
        if (reservation.state === "deleting" && reservation.deletion?.id) {
          deletionId = reservation.deletion.id;
          if (expectedCurrentBoardId && expectedCurrentBoardId !== reservation.deletion.expectedCurrentBoardId) {
            return res.status(409).json({
              code: "BOARD_ALIAS_GENERATION_CHANGED",
              error: "The board link changed while cleanup was pending. Refresh the board list before continuing.",
            });
          }
        } else if (reservation.state === "active" && reservation.currentBoardId &&
          isBoardAliasReservationForGeneration(reservation, database, expectedCurrentBoardId)) {
          // Compatibility recovery for deletion records created before durable
          // cleanup stored the full session list. The exact reservation still
          // owns the alias, so collect only documents for this tenant and alias.
          const staleDocs = await getLiveBoardDocumentsForAlias(aliasId, database);
          const boardIds = new Set([reservation.currentBoardId]);
          staleDocs.forEach((doc) => boardIds.add(doc.docType === "board" || doc.type === "board" ? doc.id : doc.boardId));
          const started = await registry.beginDeletion(aliasId, {
            database,
            expectedReservationId: reservation.reservationId,
            expectedCurrentBoardId: reservation.currentBoardId,
            boardIds: [...boardIds],
            metadata: { aliasId, title: "Discussion board", currentBoardId: reservation.currentBoardId, history: [] },
          });
          if (!started.deletionId) return res.status(409).json({ code: "BOARD_ALIAS_GENERATION_CHANGED", error: "The board link changed during cleanup." });
          deletionId = started.deletionId;
          reservation = await currentReservation(aliasId, database, reservation.reservationId, deletionId);
        } else {
          return res.status(409).json({
            code: "BOARD_ALIAS_GENERATION_CHANGED",
            error: "The board link changed while cleanup was pending. Refresh the board list before continuing.",
          });
        }
      } else {
        return res.status(404).json({ error: "Discussion board not found." });
      }

      if (durableRegistryEnabled) {
        const activeCount = await mutationCount(aliasId, database, reservation.reservationId, deletionId);
        if (activeCount === null) {
          return res.status(409).json({ code: "BOARD_ALIAS_GENERATION_CHANGED", error: "The board link changed during cleanup." });
        }
        if (activeCount > 0) return returnMutationPending(res, deletionId, activeCount);

        const persistedAlias = await getBoardDoc(getAliasDocId(aliasId), database);
        if (persistedAlias) {
          if (persistedAlias.database !== database || normalizeAliasId(persistedAlias.aliasId || "") !== aliasId) {
            return res.status(409).json({ code: "BOARD_ALIAS_GENERATION_CHANGED", error: "The board link changed during cleanup." });
          }
          if (!(reservation.deletion?.boardIds || []).includes(persistedAlias.currentBoardId) &&
            reservation.currentBoardId !== persistedAlias.currentBoardId) {
            return res.status(207).json({
              success: false,
              error: "The board session changed while cleanup was pending. Review the board before continuing.",
              deletedCount: 0,
              failedCount: 0,
              generationChanged: true,
            });
          }
          const recorded = await registry.updateDeletion(aliasId, {
            database,
            expectedReservationId: reservation.reservationId,
            deletionId,
            boardIds: boardIdsForAlias(persistedAlias),
            metadata: {
              title: persistedAlias.title || reservation.deletion?.title || "Discussion board",
              currentBoardId: persistedAlias.currentBoardId,
              history: Array.isArray(persistedAlias.history) ? persistedAlias.history : [],
            },
          });
          if (!recorded) return res.status(409).json({ code: "BOARD_ALIAS_GENERATION_CHANGED", error: "The board link changed during cleanup." });
          reservation = await currentReservation(aliasId, database, reservation.reservationId, deletionId);
          if (!reservation) return res.status(409).json({ code: "BOARD_ALIAS_GENERATION_CHANGED", error: "The board link changed during cleanup." });
        }

        const authorizedBoardIds = reservation.deletion?.boardIds || [];
        const liveDocs = await getLiveBoardDocumentsForAlias(aliasId, database);
        const generationDocs = filterBoardDocumentsForGenerations(liveDocs, authorizedBoardIds);
        const unexpectedDocs = liveDocs.filter((doc) => !generationDocs.some((authorized) => authorized._id === doc._id));
        if (unexpectedDocs.length) {
          return respondBoardDeletePartial(
            res,
            inspectBoardBulkDeleteResults(unexpectedDocs, []),
            "New board data appeared while cleanup was pending. Refresh the board list before continuing.",
            { generationChanged: true, remainingDocumentIds: unexpectedDocs.map((doc) => doc._id) },
          );
        }

        const postDocs = generationDocs.filter((doc) => doc.type === "post" || doc.docType === "board-post");
        const postDeletion = await bulkDeleteBoardDocs(postDocs, database);
        if (postDeletion.failedCount) {
          return respondBoardDeletePartial(res, postDeletion, "Some discussion posts could not be deleted.", {
            cleanupPending: true,
            remainingDocumentIds: postDeletion.failures.map((failure) => failure.id),
          });
        }
        const afterPosts = await getLiveBoardDocumentsForAlias(aliasId, database);
        const remainingPosts = afterPosts.filter((doc) => (doc.type === "post" || doc.docType === "board-post") &&
          authorizedBoardIds.includes(doc.boardId));
        if (remainingPosts.length) {
          return respondBoardDeletePartial(res, inspectBoardBulkDeleteResults(remainingPosts, []), "Some discussion posts could not be confirmed deleted.", {
            cleanupPending: true,
            remainingDocumentIds: remainingPosts.map((doc) => doc._id),
          });
        }

        const aliasBeforeBoardDelete = await getBoardDoc(getAliasDocId(aliasId), database);
        if (aliasBeforeBoardDelete && !authorizedBoardIds.includes(aliasBeforeBoardDelete.currentBoardId)) {
          return res.status(207).json({
            success: false,
            error: "The board session changed while cleanup was pending. Review the board before continuing.",
            deletedCount: postDeletion.deletedCount,
            failedCount: 0,
            generationChanged: true,
          });
        }
        const boardDocs = afterPosts.filter((doc) => (doc.type === "board" || doc.docType === "board") &&
          authorizedBoardIds.includes(doc.id));
        const boardDeletion = await bulkDeleteBoardDocs(boardDocs, database);
        if (boardDeletion.failedCount) {
          return respondBoardDeletePartial(res, boardDeletion, "Some discussion sessions could not be deleted.", {
            deletedCount: postDeletion.deletedCount,
            cleanupPending: true,
            remainingDocumentIds: boardDeletion.failures.map((failure) => failure.id),
          });
        }

        const currentAlias = await getBoardDoc(getAliasDocId(aliasId), database);
        if (currentAlias) {
          if (currentAlias.database !== database || normalizeAliasId(currentAlias.aliasId || "") !== aliasId ||
            !authorizedBoardIds.includes(currentAlias.currentBoardId)) {
            return res.status(207).json({
              success: false,
              error: "The board session changed while cleanup was pending. Review the board before continuing.",
              deletedCount: postDeletion.deletedCount + boardDeletion.deletedCount,
              failedCount: 0,
              generationChanged: true,
            });
          }
          const aliasDeletion = await bulkDeleteBoardDocs([currentAlias], database);
          if (aliasDeletion.failedCount || await getBoardDoc(getAliasDocId(aliasId), database)) {
            return respondBoardDeletePartial(res, aliasDeletion.failedCount
              ? aliasDeletion
              : inspectBoardBulkDeleteResults([currentAlias], []), "The public board link could not be removed.", {
              deletedCount: postDeletion.deletedCount + boardDeletion.deletedCount,
              cleanupPending: true,
              remainingDocumentIds: [currentAlias._id],
            });
          }
        }

        const remainingDocs = await getLiveBoardDocumentsForAlias(aliasId, database);
        if (remainingDocs.length) {
          const authorizedRemaining = filterBoardDocumentsForGenerations(remainingDocs, authorizedBoardIds);
          const unknownRemaining = remainingDocs.filter((doc) => !authorizedRemaining.some((entry) => entry._id === doc._id));
          return respondBoardDeletePartial(
            res,
            inspectBoardBulkDeleteResults(remainingDocs, []),
            unknownRemaining.length
              ? "New board data appeared while cleanup was finishing. Refresh the board list before continuing."
              : "Some discussion board data could not be confirmed deleted.",
            {
              deletedCount: postDeletion.deletedCount + boardDeletion.deletedCount,
              cleanupPending: true,
              ...(unknownRemaining.length ? { generationChanged: true } : {}),
              remainingDocumentIds: remainingDocs.map((doc) => doc._id),
            },
          );
        }

        const released = await registry.release(aliasId, {
          database,
          expectedReservationId: reservation.reservationId,
          expectedDeletionId: deletionId,
        });
        if (!released) {
          return res.status(207).json({
            success: false,
            error: "The board was removed, but cleanup still needs confirmation.",
            deletedCount: postDeletion.deletedCount + boardDeletion.deletedCount,
            failedCount: 0,
            cleanupPending: true,
            registryReleasePending: true,
          });
        }
        emitBoardEvent(aliasId, "alias-deleted");
        invalidateBoardAliasIdsByDatabaseCache();
        closeBoardSseClients(aliasId);
        return res.json({
          deletedAliasId: aliasId,
          deletedCount: postDeletion.deletedCount + boardDeletion.deletedCount + (persistedAlias ? 1 : 0),
        });
      }

      // Legacy mode uses one shared board database and keeps its established
      // alias document behavior. Scoped mode above is coordinated by Firestore.
      const legacyAlias = aliasDoc;
      const boardIds = boardIdsForAlias(legacyAlias);
      const liveDocs = await getLiveBoardDocumentsForAlias(aliasId, legacyAlias.database);
      const generationDocs = filterBoardDocumentsForGenerations(liveDocs, boardIds);
      const unexpectedDocs = liveDocs.filter((doc) => !generationDocs.some((entry) => entry._id === doc._id));
      if (unexpectedDocs.length) {
        return respondBoardDeletePartial(res, inspectBoardBulkDeleteResults(unexpectedDocs, []), "New board data appeared while cleanup was pending.", {
          generationChanged: true,
          remainingDocumentIds: unexpectedDocs.map((doc) => doc._id),
        });
      }
      const postDocs = generationDocs.filter((doc) => doc.type === "post" || doc.docType === "board-post");
      const postDeletion = await bulkDeleteBoardDocs(postDocs, legacyAlias.database);
      if (postDeletion.failedCount) return respondBoardDeletePartial(res, postDeletion, "Some discussion posts could not be deleted.");
      const boardDocs = generationDocs.filter((doc) => doc.type === "board" || doc.docType === "board");
      const boardDeletion = await bulkDeleteBoardDocs(boardDocs, legacyAlias.database);
      if (boardDeletion.failedCount) return respondBoardDeletePartial(res, boardDeletion, "Some discussion sessions could not be deleted.");
      const currentAlias = await getBoardDoc(getAliasDocId(aliasId), legacyAlias.database);
      if (currentAlias && currentAlias.currentBoardId !== legacyAlias.currentBoardId) {
        return res.status(207).json({ success: false, error: "The board session changed while cleanup was pending.", generationChanged: true });
      }
      if (currentAlias) await bulkDeleteBoardDocs([currentAlias], legacyAlias.database);
      const remainingDocs = await getLiveBoardDocumentsForAlias(aliasId, legacyAlias.database);
      const remainingAlias = await getBoardDoc(getAliasDocId(aliasId), legacyAlias.database);
      if (remainingDocs.length || remainingAlias) {
        const remaining = [...remainingDocs, ...(remainingAlias ? [remainingAlias] : [])];
        return respondBoardDeletePartial(res, inspectBoardBulkDeleteResults(remaining, []), "Some discussion board data could not be confirmed deleted.", {
          remainingDocumentIds: remaining.map((doc) => doc._id),
        });
      }
      emitBoardEvent(aliasId, "alias-deleted");
      invalidateBoardAliasIdsByDatabaseCache();
      closeBoardSseClients(aliasId);
      return res.json({ deletedAliasId: aliasId, deletedCount: postDeletion.deletedCount + boardDeletion.deletedCount + (currentAlias ? 1 : 0) });
    } catch (error) {
      onError("Error deleting board alias:", error);
      return res.status(500).json({ error: "Could not delete discussion board." });
    }
  };

  const recoverPendingDeletions = async (database) => {
    if (!durableRegistryEnabled) return [];
    const pending = await registry.listByDatabase(database);
    const outcomes = [];
    for (const reservation of pending) {
      const response = {
        statusCode: 200,
        payload: null,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.payload = payload; return this; },
      };
      await deleteAlias({
        params: { aliasId: reservation.aliasId },
        body: { expectedCurrentBoardId: reservation.deletion?.expectedCurrentBoardId },
        appSession: { database },
      }, response);
      outcomes.push({ aliasId: reservation.aliasId, status: response.statusCode, payload: response.payload });
    }
    return outcomes;
  };

  return { softReset, deleteAlias, recoverPendingDeletions };
};
