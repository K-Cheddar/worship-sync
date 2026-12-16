import {
  filterBoardDocumentsForGeneration,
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

/** Express handlers for board cleanup. Dependencies keep route decisions testable against persisted stores. */
export const createBoardCleanupHandlers = ({
  authMode,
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
      .filter((doc) => doc.aliasId === aliasId);
  };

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
    } catch (error) {
      onError("Error soft resetting board:", error);
      return res.status(500).json({ error: "Could not clear posts." });
    }
  };

  const deleteAlias = async (req, res) => {
    try {
      const aliasId = normalizeAliasId(req.params.aliasId || "");
      const aliasDoc = await getBoardAliasDoc(aliasId);
      if (!aliasDoc) {
        if (authMode === "scoped") {
          const reservation = await registry.get(aliasId);
          const database = reservation?.database;
          if (reservation?.state === "active" && database && reservation.reservationId) {
            if (!requireBoardDatabaseAccess(req, res, database)) return;
            const expectedCurrentBoardId = String(req.body?.expectedCurrentBoardId || "").trim();
            if (!isBoardAliasReservationForGeneration(reservation, database, expectedCurrentBoardId)) {
              return res.status(409).json({
                code: "BOARD_ALIAS_GENERATION_CHANGED",
                error: "The board link changed while cleanup was pending. Refresh the board list before continuing.",
              });
            }

            // The alias response may have been lost after its document was removed.
            // Fence repair to the generation recorded by the exact reservation.
            const staleDocs = await getLiveBoardDocumentsForAlias(aliasId, database);
            const generationDocs = filterBoardDocumentsForGeneration(staleDocs, expectedCurrentBoardId);
            const deletion = await bulkDeleteBoardDocs(generationDocs, database);
            if (deletion.failedCount) {
              return respondBoardDeletePartial(res, deletion, "Some discussion board data could not be cleared.");
            }
            const remainingDocs = await getLiveBoardDocumentsForAlias(aliasId, database);
            if (remainingDocs.length) {
              const remaining = inspectBoardBulkDeleteResults(remainingDocs, []);
              const remainingGenerationDocs = filterBoardDocumentsForGeneration(
                remainingDocs,
                expectedCurrentBoardId,
              );
              return respondBoardDeletePartial(
                res,
                remaining,
                "Some discussion board data could not be confirmed deleted.",
                {
                  deletedCount: deletion.deletedCount,
                  ...(remainingGenerationDocs.length < remainingDocs.length
                    ? { generationChanged: true }
                    : {}),
                },
              );
            }
            const released = await registry.release(aliasId, {
              database,
              expectedReservationId: reservation.reservationId,
            });
            if (!released) {
              return res.status(207).json({
                success: false,
                error: "The public link was deleted, but its reservation still needs recovery.",
                deletedCount: deletion.deletedCount,
                failedCount: 0,
                registryReleasePending: true,
              });
            }
            emitBoardEvent(aliasId, "alias-deleted");
            invalidateBoardAliasIdsByDatabaseCache();
            closeBoardSseClients(aliasId);
            return res.json({ deletedAliasId: aliasId, deletedCount: deletion.deletedCount });
          }
          // A fully removed alias is safe to report complete on a retry whose
          // request still carries the original board generation.
          if (!reservation && String(req.body?.expectedCurrentBoardId || "").trim()) {
            return res.json({ deletedAliasId: aliasId, deletedCount: 0, alreadyDeleted: true });
          }
        }
        return res.status(404).json({ error: "Discussion board not found." });
      }

      if (!requireBoardDatabaseAccess(req, res, aliasDoc.database)) return;
      const expectedCurrentBoardId = String(req.body?.expectedCurrentBoardId || "").trim();
      if (expectedCurrentBoardId && aliasDoc.currentBoardId !== expectedCurrentBoardId) {
        return res.status(409).json({
          error: "The discussion board session changed. Reload the board before deleting it.",
        });
      }
      const aliasReservation = authMode === "scoped" ? await registry.get(aliasId) : null;
      if (authMode === "scoped" && (
        aliasReservation?.state !== "active" ||
        aliasReservation.database !== aliasDoc.database ||
        !aliasReservation.reservationId
      )) {
        return res.status(409).json({ error: "The public link reservation changed. Reload the board before deleting it." });
      }
      if (authMode === "scoped") {
        const generationRecorded = await registry.setCurrentBoardId(aliasId, {
          database: aliasDoc.database,
          expectedReservationId: aliasReservation.reservationId,
          currentBoardId: aliasDoc.currentBoardId,
        });
        if (!generationRecorded) {
          return res.status(409).json({
            code: "BOARD_ALIAS_GENERATION_CHANGED",
            error: "The board link changed while deletion was starting. Reload the board before trying again.",
          });
        }
      }

      const boardIds = Array.from(new Set([aliasDoc.currentBoardId, ...(aliasDoc.history || [])]));
      const boardRows = await getBoardDocsByRange({
        keys: boardIds.map((boardId) => `board:${boardId}`),
        databaseKey: aliasDoc.database,
      });
      const boardDocs = boardRows.flatMap((row) => (row.doc ? [row.doc] : []));
      const postRowsByBoard = await Promise.all(boardIds.map((boardId) =>
        getBoardDocsByRange({ ...getBoardPostRange(boardId), databaseKey: aliasDoc.database }),
      ));
      const postDocs = postRowsByBoard.flatMap((rows) => rows.flatMap((row) => (row.doc ? [row.doc] : [])));

      let deletedCount = 0;
      const postDeletion = await bulkDeleteBoardDocs(postDocs, aliasDoc.database);
      deletedCount += postDeletion.deletedCount;
      if (postDeletion.failedCount) {
        if (postDeletion.deletedCount) emitBoardEvent(aliasId, "alias-deletion-partial");
        return respondBoardDeletePartial(res, postDeletion, "Some discussion posts could not be deleted.");
      }

      const boardDeletion = await bulkDeleteBoardDocs(boardDocs, aliasDoc.database);
      deletedCount += boardDeletion.deletedCount;
      if (boardDeletion.failedCount) {
        if (deletedCount) emitBoardEvent(aliasId, "alias-deletion-partial");
        return respondBoardDeletePartial(
          res,
          boardDeletion,
          "Some discussion board sessions could not be deleted.",
          { deletedCount },
        );
      }

      const aliasDeletion = await bulkDeleteBoardDocs([aliasDoc], aliasDoc.database);
      deletedCount += aliasDeletion.deletedCount;
      const persistedAlias = await getBoardDoc(getAliasDocId(aliasId), aliasDoc.database);
      if (persistedAlias) {
        const aliasFailure = aliasDeletion.failedCount
          ? aliasDeletion
          : inspectBoardBulkDeleteResults([aliasDoc], []);
        if (deletedCount) emitBoardEvent(aliasId, "alias-deletion-partial");
        return respondBoardDeletePartial(res, aliasFailure, "The public link could not be deleted.", { deletedCount });
      }

      if (authMode === "scoped") {
        const released = await registry.release(aliasId, {
          database: aliasDoc.database,
          expectedReservationId: aliasReservation?.reservationId,
        });
        if (!released) {
          return res.status(207).json({
            success: false,
            error: "The public link was deleted, but its reservation still needs recovery.",
            deletedCount,
            failedCount: 0,
            registryReleasePending: true,
          });
        }
      }
      emitBoardEvent(aliasId, "alias-deleted");
      invalidateBoardAliasIdsByDatabaseCache();
      closeBoardSseClients(aliasId);
      return res.json({ deletedAliasId: aliasId, deletedCount });
    } catch (error) {
      onError("Error deleting board alias:", error);
      return res.status(500).json({ error: "Could not delete discussion board." });
    }
  };

  return { softReset, deleteAlias };
};
