import { randomUUID } from "node:crypto";
import { inspectBoardBulkDeleteResults } from "./boardBulkDelete.js";
import {
  clearBoardSessionPosts,
  isActiveBoardAliasDoc,
  isRetiredBoardAliasLifecycleDoc,
  getBoardPostsFromAlias,
  hasBoardRevisionConflicts,
} from "./boardService.js";

const boardIdsForAlias = (aliasDoc) => Array.from(new Set([
  aliasDoc.currentBoardId,
  ...(Array.isArray(aliasDoc.history) ? aliasDoc.history : []),
].filter(Boolean)));

const respondOutcome = (res, outcome, payload, statusCode) =>
  res.status(statusCode).json({ success: outcome === "complete", outcome, ...payload });

/** Routes that mutate/delete alias content use the CouchDB alias revision as their fence. */
export const createBoardCleanupHandlers = ({
  authMode,
  useDurableAliasRegistry = authMode === "scoped",
  normalizeAliasId,
  getAliasDocId,
  getBoardAliasDoc,
  getBoardDoc,
  getBoardDocsByRange,
  bulkDeleteBoardDocs,
  updateBoardAliasAggregate,
  deleteBoardAliasAggregate,
  requireBoardDatabaseAccess,
  registry,
  emitBoardEvent,
  invalidateBoardAliasIdsByDatabaseCache,
  closeBoardSseClients,
  onError = () => {},
}) => {
  const durableRegistryEnabled = useDurableAliasRegistry;

  const getLegacyDocumentsForAlias = async (aliasId, database) => {
    const [boardRows, postRows] = await Promise.all([
      getBoardDocsByRange({ startkey: "board:", endkey: `board:${String.fromCharCode(0xfff0)}`, conflicts: true, databaseKey: database }),
      getBoardDocsByRange({ startkey: "post:", endkey: `post:${String.fromCharCode(0xfff0)}`, conflicts: true, databaseKey: database }),
    ]);
    return [...boardRows, ...postRows]
      .flatMap((row) => row.doc ? [row.doc] : [])
      .filter((doc) => doc.aliasId === aliasId && doc.database === database);
  };

  const setDeletionRetryable = async (aliasId, database, reservation, deletionId, retryable) => {
    if (deletionId && reservation) {
      return registry.setDeletionRetryable(aliasId, {
        database,
        expectedReservationId: reservation.reservationId,
        deletionId,
        retryable,
      });
    }
    const aliasDoc = await getBoardDoc(getAliasDocId(aliasId), database);
    if (!aliasDoc?.deletionPending) return false;
    await updateBoardAliasAggregate(aliasId, database, (current) => ({
      ...current,
      deletionRetryable: Boolean(retryable),
    }), {
      expectedCurrentBoardId: aliasDoc.currentBoardId,
      allowDeletionPending: true,
    });
    return true;
  };

  const cleanLegacyChildrenBeforeAliasRemoval = async (aliasId, database, reservation, deletionId) => {
    const childDocs = await getLegacyDocumentsForAlias(aliasId, database);
    const conflicts = childDocs.filter(hasBoardRevisionConflicts);
    if (conflicts.length) {
      if (deletionId && reservation) {
        await setDeletionRetryable(aliasId, database, reservation, deletionId, false);
      }
      return { complete: false, deletedCount: 0, failedCount: conflicts.length, retryable: false, conflict: true };
    }
    if (!childDocs.length) return { complete: true, deletedCount: 0 };
    const deletion = await bulkDeleteBoardDocs(childDocs, database);
    const remaining = await getLegacyDocumentsForAlias(aliasId, database);
    if (!remaining.length) return { complete: true, deletedCount: deletion.deletedCount };
    const permanentFailure = deletion.failures?.some((failure) =>
      ["forbidden", "unauthorized", "unauthorized_db"].includes(String(failure.error).toLowerCase()),
    );
    if (permanentFailure) await setDeletionRetryable(aliasId, database, reservation, deletionId, false);
    return {
      complete: false,
      retryable: !permanentFailure,
      deletedCount: deletion.deletedCount,
      failedCount: remaining.length,
    };
  };

  const finishDeletion = async (aliasId, database, reservation, deletionId, aliasDeleted) => {
    if (deletionId) {
      const lifecycleDoc = await getBoardDoc(getAliasDocId(aliasId), database);
      if (!isRetiredBoardAliasLifecycleDoc(lifecycleDoc) ||
        lifecycleDoc.database !== database || lifecycleDoc.retirementId !== deletionId) {
        return { outcome: "conflict", deletedCount: 0 };
      }
    }
    const childDocs = await getLegacyDocumentsForAlias(aliasId, database);
    const conflicts = childDocs.filter(hasBoardRevisionConflicts);
    if (conflicts.length) {
      if (deletionId && reservation) {
        await registry.setDeletionRetryable(aliasId, {
          database,
          expectedReservationId: reservation.reservationId,
          deletionId,
          retryable: false,
        });
      }
      return { outcome: "pending", retryable: false, deletedCount: 0, failedCount: conflicts.length, conflict: true };
    }
    if (childDocs.length) {
      const deletion = await bulkDeleteBoardDocs(childDocs, database);
      if (deletion.failedCount) {
        const permanentFailure = deletion.failures?.some((failure) =>
          ["forbidden", "unauthorized", "unauthorized_db"].includes(String(failure.error).toLowerCase()),
        );
        if (permanentFailure && deletionId && reservation) {
          await registry.setDeletionRetryable(aliasId, {
            database,
            expectedReservationId: reservation.reservationId,
            deletionId,
            retryable: false,
          });
        }
        return {
          outcome: "pending",
          retryable: !permanentFailure,
          deletedCount: deletion.deletedCount,
          failedCount: deletion.failedCount,
        };
      }
    }
    const remaining = await getLegacyDocumentsForAlias(aliasId, database);
    if (remaining.length) return { outcome: "pending", retryable: true, deletedCount: 0, failedCount: remaining.length };
    if (deletionId) {
      const lifecycleDoc = await getBoardDoc(getAliasDocId(aliasId), database);
      if (!isRetiredBoardAliasLifecycleDoc(lifecycleDoc) ||
        lifecycleDoc.database !== database || lifecycleDoc.retirementId !== deletionId) {
        return { outcome: "conflict", deletedCount: 0 };
      }
    }
    emitBoardEvent(aliasId, "alias-deleted");
    invalidateBoardAliasIdsByDatabaseCache();
    closeBoardSseClients(aliasId);
    if (deletionId && reservation) {
      const released = await registry.release(aliasId, {
        database,
        expectedReservationId: reservation.reservationId,
        expectedDeletionId: deletionId,
      });
      if (!released) {
        const current = await registry.get(aliasId);
        if (!current) return { outcome: "complete", deletedCount: childDocs.length + (aliasDeleted ? 1 : 0) };
        if (current.database !== database || current.reservationId !== reservation.reservationId ||
          current.state !== "deleting" || current.deletion?.id !== deletionId) {
          return { outcome: "conflict", deletedCount: 0 };
        }
        return { outcome: "pending", retryable: true, deletedCount: 0, registryReleasePending: true };
      }
    }
    return { outcome: "complete", deletedCount: childDocs.length + (aliasDeleted ? 1 : 0) };
  };

  const softReset = async (req, res) => {
    try {
      const aliasId = normalizeAliasId(req.params.aliasId || "");
      const aliasDoc = await getBoardAliasDoc(aliasId);
      if (!aliasDoc) return res.status(404).json({ error: "Discussion board not found." });
      if (!requireBoardDatabaseAccess(req, res, aliasDoc.database)) return;
      const expectedBoardId = String(req.body?.expectedCurrentBoardId || "").trim();
      if (expectedBoardId && expectedBoardId !== aliasDoc.currentBoardId) {
        return respondOutcome(res, "conflict", {
          error: "The discussion board session changed. Review it before clearing posts.",
          sessionChanged: true,
        }, 409);
      }
      let deletedCount = 0;
      const result = await updateBoardAliasAggregate(
        aliasId,
        aliasDoc.database,
        (current) => {
          deletedCount = getBoardPostsFromAlias(current).length;
          return clearBoardSessionPosts(current, current.currentBoardId);
        },
        { expectedCurrentBoardId: expectedBoardId || aliasDoc.currentBoardId },
      );
      if (!result) return res.status(404).json({ error: "Discussion board not found." });
      emitBoardEvent(aliasId, "board-soft-reset");
      return respondOutcome(res, "complete", {
        deletedCount,
      }, 200);
    } catch (error) {
      onError("Error soft resetting board:", error);
      if (error.statusCode === 409) {
        return respondOutcome(res, "conflict", { error: "The discussion board changed. Refresh it before clearing posts." }, 409);
      }
      return respondOutcome(res, "unknown", { retryable: true, error: "Could not confirm that posts were cleared. Refresh the board and try again." }, 503);
    }
  };

  const deleteAlias = async (req, res) => {
    try {
      const aliasId = normalizeAliasId(req.params.aliasId || "");
      let expectedBoardId = String(req.body?.expectedCurrentBoardId || "").trim();
      let reservation = durableRegistryEnabled ? await registry.get(aliasId) : null;
      let database = reservation?.database || req.appSession?.database;
      if (!database) return res.status(404).json({ error: "Discussion board not found." });
      if (!requireBoardDatabaseAccess(req, res, database)) return;

      let aliasDoc = await getBoardDoc(getAliasDocId(aliasId), database);
      if (isRetiredBoardAliasLifecycleDoc(aliasDoc)) {
        if (aliasDoc.database !== database) {
          return res.status(404).json({ error: "Discussion board not found." });
        }
        if (durableRegistryEnabled && reservation &&
          (reservation.state !== "deleting" || reservation.deletion?.id !== aliasDoc.retirementId ||
            reservation.database !== database)) {
          return respondOutcome(res, "conflict", {
            error: "The board link changed. Refresh the board list before continuing removal.",
          }, 409);
        }
        const completed = await finishDeletion(
          aliasId,
          database,
          reservation?.state === "deleting" ? reservation : null,
          aliasDoc.retirementId || "",
          false,
        );
        if (completed.outcome === "pending") {
          return respondOutcome(res, "pending", {
            retryable: completed.retryable === true,
            cleanupPending: true,
            registryReleasePending: Boolean(completed.registryReleasePending),
            error: "The board is still being removed. Refresh shortly to check its status.",
          }, 207);
        }
        if (completed.outcome === "conflict") {
          return respondOutcome(res, "conflict", { error: "The board link changed. Refresh the board list." }, 409);
        }
        return res.json({
          success: true,
          outcome: "complete",
          deletedAliasId: aliasId,
          deletedCount: completed.deletedCount,
          alreadyDeleted: true,
        });
      }
      if (aliasDoc && !isActiveBoardAliasDoc(aliasDoc)) {
        return res.status(404).json({ error: "Discussion board not found." });
      }
      if (aliasDoc && hasBoardRevisionConflicts(aliasDoc)) {
        return respondOutcome(res, "conflict", {
          error: "This board has conflicting saved versions and needs administrator review.",
        }, 409);
      }
      const existingChildren = await getLegacyDocumentsForAlias(aliasId, database);
      if (existingChildren.some(hasBoardRevisionConflicts)) {
        return respondOutcome(res, "conflict", {
          error: "This board has conflicting saved versions and needs administrator review.",
        }, 409);
      }
      if (aliasDoc && (aliasDoc.database !== req.appSession?.database ||
        normalizeAliasId(aliasDoc.aliasId || "") !== aliasId)) {
        return res.status(404).json({ error: "Discussion board not found." });
      }
      let deletionId = durableRegistryEnabled ? "" : randomUUID();
      let authorizedBoardIds = [];
      if (aliasDoc && !expectedBoardId) {
        expectedBoardId = reservation?.deletion?.expectedCurrentBoardId ||
          aliasDoc.deletionCurrentBoardId || "";
      }
      if (aliasDoc && !expectedBoardId) {
        return respondOutcome(res, "conflict", {
          error: "Refresh the board list before deleting this discussion board.",
        }, 409);
      }

      if (durableRegistryEnabled) {
        if (!reservation && aliasDoc && authMode !== "scoped") {
          if (expectedBoardId !== aliasDoc.currentBoardId) {
            return respondOutcome(res, "conflict", {
              error: "The board session changed. Review it before deleting the board.",
            }, 409);
          }
          const registered = await registry.registerExisting(aliasId, database, aliasDoc.currentBoardId);
          if (registered.conflict) {
            return respondOutcome(res, "conflict", { error: "The board link changed. Refresh the board list before deleting it." }, 409);
          }
          reservation = await registry.get(aliasId);
        }
        if (!reservation) {
          if (aliasDoc) {
            return respondOutcome(res, "conflict", { error: "The board link could not be verified. Refresh the board list before deleting it." }, 409);
          }
          authorizedBoardIds = [];
        } else if (reservation.database !== database) {
          return respondOutcome(res, "conflict", { error: "The board link changed. Refresh the board list before deleting it." }, 409);
        } else if (reservation.state === "pending") {
          return respondOutcome(res, "pending", { retryable: true, error: "The board is still being created. Refresh the board list before deleting it." }, 207);
        } else if (reservation.state === "active") {
          if (!aliasDoc) {
            authorizedBoardIds = [reservation.currentBoardId].filter(Boolean);
            const deletion = await registry.beginDeletion(aliasId, {
              database,
              expectedReservationId: reservation.reservationId,
              expectedCurrentBoardId: reservation.currentBoardId,
              boardIds: authorizedBoardIds,
              metadata: { aliasId },
            });
            if (!deletion.deletionId) {
              return respondOutcome(res, "conflict", { error: "The board link changed. Refresh the board list before deleting it." }, 409);
            }
            deletionId = deletion.deletionId;
            reservation = await registry.get(aliasId);
          } else {
            if (reservation.database !== aliasDoc.database || aliasDoc.aliasId !== aliasId) {
              return respondOutcome(res, "conflict", { error: "The board link changed. Refresh the board list before deleting it." }, 409);
            }
            if (expectedBoardId && aliasDoc.currentBoardId !== expectedBoardId) {
              return respondOutcome(res, "conflict", { error: "The board session changed. Review it before deleting the board." }, 409);
            }
            const begun = await registry.beginDeletion(aliasId, {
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
            if (!begun.deletionId) {
              return respondOutcome(res, "conflict", { error: "The board link changed while deletion was starting." }, 409);
            }
            deletionId = begun.deletionId;
            reservation = await registry.get(aliasId);
          }
        } else if (reservation.state === "deleting" && reservation.deletion?.id) {
          deletionId = reservation.deletion.id;
          const recordedExpected = reservation.deletion.expectedCurrentBoardId;
          if (aliasDoc && recordedExpected && aliasDoc.currentBoardId !== recordedExpected) {
            if (aliasDoc.deletionPending) {
              await updateBoardAliasAggregate(aliasId, database, (current) => {
                const restored = { ...current };
                delete restored.deletionPending;
                delete restored.deletionCurrentBoardId;
                delete restored.deletionRetryable;
                delete restored.deletionStartedAt;
                return restored;
              }, { expectedCurrentBoardId: aliasDoc.currentBoardId, allowDeletionPending: true });
            }
            await registry.cancelDeletion(aliasId, {
              database,
              expectedReservationId: reservation.reservationId,
              deletionId,
              currentBoardId: aliasDoc.currentBoardId,
            });
            return respondOutcome(res, "conflict", {
              code: "BOARD_ALIAS_GENERATION_CHANGED",
              error: "The board session changed. The current board was left untouched.",
              generationChanged: true,
            }, 409);
          }
          if (expectedBoardId && recordedExpected && expectedBoardId !== recordedExpected) {
            return respondOutcome(res, "conflict", { error: "The board link changed while deletion was pending. Refresh the board list." }, 409);
          }
          authorizedBoardIds = [...new Set([
            recordedExpected,
            ...(reservation.deletion.boardIds || []),
          ].filter(Boolean))];
        } else {
          return respondOutcome(res, "conflict", { error: "The board link changed. Refresh the board list before deleting it." }, 409);
        }
        if (reservation && !authorizedBoardIds.length) {
          authorizedBoardIds = [...new Set([
            reservation?.deletion?.expectedCurrentBoardId,
            ...(reservation?.deletion?.boardIds || []),
          ].filter(Boolean))];
        }
      } else if (aliasDoc) {
        if (!requireBoardDatabaseAccess(req, res, aliasDoc.database)) return;
        if (expectedBoardId && aliasDoc.currentBoardId !== expectedBoardId) {
          return respondOutcome(res, "conflict", { error: "The board session changed. Review it before deleting the board." }, 409);
        }
        authorizedBoardIds = boardIdsForAlias(aliasDoc);
      } else {
        authorizedBoardIds = [];
      }

      if (aliasDoc) {
        let marked;
        try {
          marked = await updateBoardAliasAggregate(aliasId, database, (current) => {
            if (current.deletionPending && current.deletionCurrentBoardId !== current.currentBoardId) {
              const error = new Error("The discussion board session changed before deletion could start.");
              error.statusCode = 409;
              throw error;
            }
            if (current.deletionPending) {
              return current.deletionRetryable === false
                ? { ...current, deletionRetryable: true }
                : null;
            }
            return {
              ...current,
              deletionPending: true,
              deletionCurrentBoardId: current.currentBoardId,
              deletionRetryable: true,
              deletionStartedAt: Date.now(),
            };
          }, {
            expectedCurrentBoardId: aliasDoc.currentBoardId,
            allowDeletionPending: true,
            ensureAggregateBeforeWrite: false,
          });
        } catch (error) {
          if (error.statusCode === 409) {
            const latestAlias = await getBoardDoc(getAliasDocId(aliasId), database);
            const generationChanged = latestAlias?.database === database && latestAlias.aliasId === aliasId &&
              (latestAlias.currentBoardId !== aliasDoc.currentBoardId ||
                (latestAlias.deletionPending && latestAlias.deletionCurrentBoardId !== latestAlias.currentBoardId));
            if (generationChanged) {
              if (latestAlias.deletionPending && latestAlias.deletionCurrentBoardId !== latestAlias.currentBoardId) {
                await updateBoardAliasAggregate(aliasId, database, (current) => {
                  const restored = { ...current };
                  delete restored.deletionPending;
                  delete restored.deletionCurrentBoardId;
                  delete restored.deletionRetryable;
                  delete restored.deletionStartedAt;
                  return restored;
                }, { expectedCurrentBoardId: latestAlias.currentBoardId, allowDeletionPending: true });
              }
              if (deletionId && reservation) {
                await registry.cancelDeletion(aliasId, {
                  database,
                  expectedReservationId: reservation.reservationId,
                  deletionId,
                  currentBoardId: latestAlias.currentBoardId,
                });
              }
              return respondOutcome(res, "conflict", {
                code: "BOARD_ALIAS_GENERATION_CHANGED",
                error: "The board session changed. The current board was left untouched.",
                generationChanged: true,
              }, 409);
            }
          }
          throw error;
        }
        if (marked?.aliasDoc) aliasDoc = marked.aliasDoc;
        else if (!marked) {
          aliasDoc = await getBoardDoc(getAliasDocId(aliasId), database);
        }
        if (aliasDoc) {
          const aggregate = await updateBoardAliasAggregate(aliasId, database, () => null, {
            expectedCurrentBoardId: aliasDoc.currentBoardId,
            allowDeletionPending: true,
          });
          aliasDoc = aggregate?.aliasDoc || null;
        }
      }

      const legacyCleanup = await cleanLegacyChildrenBeforeAliasRemoval(
        aliasId,
        database,
        reservation,
        deletionId,
      );
      if (!legacyCleanup.complete) {
        return respondOutcome(res, "pending", {
          retryable: legacyCleanup.retryable,
          cleanupPending: true,
          deletedCount: legacyCleanup.deletedCount,
          failedCount: legacyCleanup.failedCount,
          error: legacyCleanup.conflict
            ? "The board has conflicting saved versions and needs administrator review before removal can finish."
            : "The board is still being removed. Refresh to check its status.",
        }, 207);
      }

      if (!durableRegistryEnabled && !aliasDoc) {
        const latestAlias = await getBoardDoc(getAliasDocId(aliasId), database);
        if (latestAlias) {
          return respondOutcome(res, "conflict", {
            code: "BOARD_ALIAS_GENERATION_CHANGED",
            error: "A new board is using this link. Review it before continuing cleanup.",
            generationChanged: true,
          }, 409);
        }
        deletionId ||= randomUUID();
        const retirement = await deleteBoardAliasAggregate(aliasId, database, {
          authorizedBoardIds: [],
          retirementId: deletionId,
          allowMissing: true,
        });
        if (retirement.conflict || retirement.pending) {
          return respondOutcome(res, retirement.conflict ? "conflict" : "pending", {
            retryable: retirement.retryable === true,
            error: "The board link changed while removal was starting. Refresh the board list.",
          }, retirement.conflict ? 409 : 207);
        }
        const completed = await finishDeletion(aliasId, database, null, deletionId, retirement.deleted);
        if (completed.outcome !== "complete") {
          return respondOutcome(res, "conflict", { error: "The board link changed while removal was finishing." }, 409);
        }
        return res.json({
          success: true,
          outcome: "complete",
          deletedAliasId: aliasId,
          deletedCount: completed.deletedCount,
          alreadyDeleted: true,
        });
      }

      deletionId ||= randomUUID();
      const removal = await deleteBoardAliasAggregate(aliasId, database, {
        authorizedBoardIds,
        retirementId: deletionId,
        allowMissing: true,
      });
      if (removal.conflict) {
        const generationChanged = removal.reason === "generation-changed";
        if (deletionId && generationChanged) {
          const latestAlias = await getBoardDoc(getAliasDocId(aliasId), database);
          if (latestAlias?.database === database && latestAlias.aliasId === aliasId) {
            await registry.cancelDeletion(aliasId, {
              database,
              expectedReservationId: reservation.reservationId,
              deletionId,
              currentBoardId: latestAlias.currentBoardId,
            });
          }
        } else if (deletionId) {
          await registry.release(aliasId, {
            database,
            expectedReservationId: reservation.reservationId,
            expectedDeletionId: deletionId,
          });
        }
        return respondOutcome(res, "conflict", {
          code: "BOARD_ALIAS_GENERATION_CHANGED",
          error: generationChanged
            ? "The board session changed. The current board was left untouched."
            : "The board link now belongs to another board. The current board was left untouched.",
          generationChanged,
        }, 409);
      }
      if (removal.pending) {
        if (removal.retryable === false && deletionId && reservation) {
          await registry.setDeletionRetryable(aliasId, {
            database,
            expectedReservationId: reservation.reservationId,
            deletionId,
            retryable: false,
          });
        }
        return respondOutcome(res, "pending", {
          retryable: removal.retryable === true,
          error: "The board is still being removed. Refresh to check its status.",
        }, 207);
      }

      const result = await finishDeletion(aliasId, database, reservation, deletionId, removal.deleted);
      if (result.outcome === "conflict") {
        return respondOutcome(res, "conflict", {
          error: "The board link changed while deletion was finishing. Refresh the board list before continuing.",
        }, 409);
      }
      if (result.outcome === "pending") {
        return respondOutcome(res, "pending", {
          retryable: result.retryable === true,
          cleanupPending: true,
          deletedCount: result.deletedCount || 0,
          registryReleasePending: Boolean(result.registryReleasePending),
          error: result.conflict
            ? "The board has conflicting saved versions and needs administrator review before removal can finish."
            : result.registryReleasePending
            ? "The board was removed, but its removal is still being confirmed. Refresh shortly."
            : "The board is still being removed. Refresh shortly to check its status.",
        }, 207);
      }
      return res.json({
        success: true,
        outcome: "complete",
        deletedAliasId: aliasId,
        deletedCount: result.deletedCount,
        ...(removal.alreadyDeleted ? { alreadyDeleted: true } : {}),
      });
    } catch (error) {
      onError("Error deleting board alias:", error);
      return respondOutcome(res, "unknown", {
        retryable: true,
        error: "Could not confirm that the board was removed. Refresh the board list and try again.",
      }, 503);
    }
  };

  const recoverPendingDeletions = async (database) => {
    const aliasRows = await getBoardDocsByRange({
      startkey: "alias:",
      endkey: `alias:${String.fromCharCode(0xfff0)}`,
      databaseKey: database,
    });
    const aliasDocs = aliasRows.flatMap((row) => row.doc ? [row.doc] : []).filter((aliasDoc) =>
      isActiveBoardAliasDoc(aliasDoc) && (!database || aliasDoc.database === database),
    );
    const migrationCleanup = aliasDocs.filter((aliasDoc) =>
      aliasDoc.legacyCleanupPending === true && aliasDoc.deletionPending !== true,
    );
    const outcomes = [];
    for (const aliasDoc of migrationCleanup) {
      try {
        const result = await updateBoardAliasAggregate(aliasDoc.aliasId, aliasDoc.database, () => null);
        outcomes.push({
          aliasId: aliasDoc.aliasId,
          database: aliasDoc.database,
          operation: "migration-cleanup",
          outcome: result ? "complete" : "conflict",
          retryable: false,
          status: result ? 200 : 409,
        });
      } catch (error) {
        outcomes.push({
          aliasId: aliasDoc.aliasId,
          database: aliasDoc.database,
          operation: "migration-cleanup",
          outcome: "unknown",
          retryable: true,
          status: error.statusCode || 503,
        });
      }
    }

    const pending = durableRegistryEnabled
      ? await registry.listByDatabase(database)
      : aliasDocs.filter((aliasDoc) =>
        aliasDoc.deletionPending === true && aliasDoc.deletionRetryable !== false,
      );
    for (const reservation of pending) {
      const targetDatabase = reservation.database || database;
      const response = {
        statusCode: 200,
        payload: null,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.payload = payload; return this; },
      };
      await deleteAlias({
        params: { aliasId: reservation.aliasId },
        body: { expectedCurrentBoardId: durableRegistryEnabled
          ? reservation.deletion?.expectedCurrentBoardId
          : reservation.deletionCurrentBoardId },
        appSession: { database: targetDatabase },
      }, response);
      outcomes.push({
        aliasId: reservation.aliasId,
        database: targetDatabase,
        outcome: response.payload?.outcome || "unknown",
        retryable: response.payload?.retryable === true,
        status: response.statusCode,
        payload: response.payload,
      });
    }
    return outcomes;
  };

  return { softReset, deleteAlias, recoverPendingDeletions };
};
