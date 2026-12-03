const BOARD_MUTATION_LIMIT = 300;
const BOARD_MUTATION_WINDOW_MS = 10 * 60 * 1000;

const boardRouteError = (res, error, fallback) => {
  const status = Number(error?.statusCode) || 500;
  return res.status(status).json({
    error: status < 500 && error?.message ? error.message : fallback,
  });
};

const boardPostsFromRows = (rows) =>
  rows.flatMap((row) => (row.doc ? [row.doc] : []));

const sortPosts = (posts) =>
  posts.sort((left, right) => {
    if (left.timestamp !== right.timestamp) {
      return left.timestamp - right.timestamp;
    }
    return String(left._id || left.id || "").localeCompare(
      String(right._id || right.id || ""),
    );
  });

const allowedBoardIds = (aliasDoc) =>
  new Set([aliasDoc.currentBoardId, ...(aliasDoc.history || [])]);

export const createBoardPostRouter = (express, dependencies) => {
  const router = express.Router();
  const {
    getBoardDoc,
    getBoardDocsByRange,
    getAliasDocId,
    getBoardPostRange,
    normalizeAliasId,
    normalizeBoardParticipantId,
    validateBoardPostInput,
    validateBoardPostTextUpdate,
    createBoardPostDoc,
    createBoardPostOwnerCredential,
    isBoardAuthorInUse,
    assertAttendeeCanMutateBoardPost,
    serializeBoardPost,
    serializeBoardPostForViewer,
    serializeBoardDisplayItem,
    normalizeRestreamPostedAtMs,
    listHighlightedMessagesForDatabase,
    putBoardDoc,
    runExclusiveBoardPostCreate,
    emitBoardEvent,
    storeBoardPostOwnerCredential,
    verifyBoardPostOwnerCredential,
    enforcePublicBoardRateLimit,
    requireAppSession,
    requireBoardModeration,
    requireMutationCsrf,
    requirePublicBoardMutationOrigin,
    requireBoardDatabaseAccess,
  } = dependencies;

  const enforceMutationLimit = (req, aliasId, postDocId = "new") =>
    enforcePublicBoardRateLimit(req, {
      scope: "public-board-mutation",
      key: `${aliasId}:${postDocId}`,
      limit: BOARD_MUTATION_LIMIT,
      windowMs: BOARD_MUTATION_WINDOW_MS,
      blockMs: BOARD_MUTATION_WINDOW_MS,
    });

  const rejectCredentialAttempt = (req, aliasId, postDocId) =>
    enforcePublicBoardRateLimit(req, {
      scope: "public-board-owner-credential-failure",
      key: `${aliasId}:${postDocId}`,
      limit: 60,
      windowMs: BOARD_MUTATION_WINDOW_MS,
      blockMs: 60 * 1000,
    });

  const verifyPostOwner = async ({ req, res, aliasId, postDoc, credential }) => {
    const valid = await verifyBoardPostOwnerCredential({
      aliasId,
      boardId: postDoc.boardId,
      postDocId: postDoc._id,
      participantId: postDoc.authorId,
      credential,
    });
    if (valid) return true;
    try {
      rejectCredentialAttempt(req, aliasId, postDoc._id);
    } catch (error) {
      boardRouteError(res, error, "Too many attempts. Wait a moment and try again.");
      return false;
    }
    res.status(403).json({
      error: "This post can only be changed from the device that submitted it.",
    });
    return false;
  };

  router.get("/admin/aliases/:aliasId/posts", requireAppSession, requireBoardModeration, async (req, res) => {
    try {
      const aliasId = normalizeAliasId(req.params.aliasId || "");
      const aliasDoc = await getBoardDoc(getAliasDocId(aliasId));
      if (!aliasDoc) {
        return res.status(404).json({ error: "Discussion board not found." });
      }
      if (!requireBoardDatabaseAccess(req, res, aliasDoc.database)) return;

      const boardId = String(req.query.boardId || aliasDoc.currentBoardId);
      if (!allowedBoardIds(aliasDoc).has(boardId)) {
        return res.status(404).json({ error: "That session was not found for this board." });
      }
      const posts = sortPosts(
        boardPostsFromRows(await getBoardDocsByRange(getBoardPostRange(boardId)))
          .filter((post) => !post.deleted)
          .map(serializeBoardPost),
      );
      return res.json({ aliasId: aliasDoc.aliasId, boardId, posts });
    } catch (error) {
      return boardRouteError(res, error, "Could not load moderated posts.");
    }
  });

  router.post("/admin/posts/:postId/hidden", requireAppSession, requireBoardModeration, requireMutationCsrf, requirePublicBoardMutationOrigin, async (req, res) => {
    try {
      const postDoc = await getBoardDoc(req.params.postId);
      if (!postDoc) return res.status(404).json({ error: "Post not found." });
      if (postDoc.docType !== "board-post") {
        return res.status(404).json({ error: "Post not found." });
      }
      if (!requireBoardDatabaseAccess(req, res, postDoc.database)) return;

      const hidden = typeof req.body?.value === "boolean" ? req.body.value : !postDoc.hidden;
      const nextPost = {
        ...postDoc,
        hidden,
        highlighted: hidden ? false : Boolean(postDoc.highlighted),
      };
      const response = await putBoardDoc(nextPost);
      nextPost._rev = response.rev;
      emitBoardEvent(postDoc.aliasId, "post-updated");
      return res.json({ post: serializeBoardPost(nextPost) });
    } catch (error) {
      return boardRouteError(res, error, "Could not update post.");
    }
  });

  router.post("/admin/posts/:postId/highlighted", requireAppSession, requireBoardModeration, requireMutationCsrf, requirePublicBoardMutationOrigin, async (req, res) => {
    try {
      const postDoc = await getBoardDoc(req.params.postId);
      if (!postDoc) return res.status(404).json({ error: "Post not found." });
      if (postDoc.docType !== "board-post") {
        return res.status(404).json({ error: "Post not found." });
      }
      if (!requireBoardDatabaseAccess(req, res, postDoc.database)) return;

      const highlighted = typeof req.body?.value === "boolean" ? req.body.value : !postDoc.highlighted;
      const nextPost = {
        ...postDoc,
        highlighted: postDoc.hidden ? false : highlighted,
      };
      const response = await putBoardDoc(nextPost);
      nextPost._rev = response.rev;
      emitBoardEvent(postDoc.aliasId, "post-updated");
      return res.json({ post: serializeBoardPost(nextPost) });
    } catch (error) {
      return boardRouteError(res, error, "Could not update post.");
    }
  });

  router.get("/:aliasId/posts", async (req, res) => {
    try {
      const aliasId = normalizeAliasId(req.params.aliasId || "");
      const aliasDoc = await getBoardDoc(getAliasDocId(aliasId));
      if (!aliasDoc) {
        return res.status(404).json({ error: "Discussion board not found." });
      }
      const boardId = String(req.query.boardId || aliasDoc.currentBoardId);
      if (!allowedBoardIds(aliasDoc).has(boardId)) {
        return res.status(404).json({ error: "That session was not found for this board." });
      }
      const viewerAuthorId = normalizeBoardParticipantId(req.query.viewerAuthorId);
      const posts = sortPosts(
        boardPostsFromRows(await getBoardDocsByRange(getBoardPostRange(boardId)))
          .filter((post) => !post.deleted && !post.hidden)
          .map((post) => serializeBoardPostForViewer(post, viewerAuthorId)),
      );
      return res.json({ aliasId: aliasDoc.aliasId, boardId, posts });
    } catch (error) {
      return boardRouteError(res, error, "Could not load posts.");
    }
  });

  router.get("/:aliasId/display-items", async (req, res) => {
    try {
      const aliasId = normalizeAliasId(req.params.aliasId || "");
      const aliasDoc = await getBoardDoc(getAliasDocId(aliasId));
      if (!aliasDoc) {
        return res.status(404).json({ error: "Discussion board not found." });
      }
      const boardPosts = boardPostsFromRows(
        await getBoardDocsByRange(getBoardPostRange(aliasDoc.currentBoardId)),
      )
        .filter((post) => !post.hidden && !post.deleted && Boolean(post.highlighted))
        .map((post) => serializeBoardDisplayItem({
          id: post._id,
          source: "board",
          sourceLabel: "Board",
          author: post.author,
          text: post.text,
          timestamp: post.timestamp,
        }));
      const restreamMessages = (
        await listHighlightedMessagesForDatabase(aliasDoc.database)
      ).map((message) => serializeBoardDisplayItem({
        id: message.id,
        source: "restream",
        sourceLabel: message.platform || "Restream",
        author: message.author,
        text: message.text,
        timestamp: normalizeRestreamPostedAtMs(message.postedAt) ?? message.postedAt,
      }));
      return res.json({
        aliasId,
        items: sortPosts([...boardPosts, ...restreamMessages]),
      });
    } catch (error) {
      return boardRouteError(res, error, "Could not load presentation.");
    }
  });

  router.post("/:aliasId/posts", requirePublicBoardMutationOrigin, async (req, res) => {
    const aliasId = normalizeAliasId(req.params.aliasId || "");
    try {
      enforceMutationLimit(req, aliasId);
      const aliasDoc = await getBoardDoc(getAliasDocId(aliasId));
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
      if (!validation.ok) return res.status(400).json({ error: validation.error });

      const boardId = aliasDoc.currentBoardId;
      const outcome = await runExclusiveBoardPostCreate(boardId, async () => {
        const existingPosts = boardPostsFromRows(
          await getBoardDocsByRange(getBoardPostRange(boardId)),
        );
        if (isBoardAuthorInUse(existingPosts, validation.value)) {
          return { kind: "conflict" };
        }
        const postDoc = createBoardPostDoc({
          aliasId: aliasDoc.aliasId,
          boardId,
          database: aliasDoc.database,
          author: validation.value.author,
          authorId: validation.value.authorId,
          text: validation.value.text,
        });
        const ownerCredential = createBoardPostOwnerCredential();
        const ownerCredentialRecord = await storeBoardPostOwnerCredential({
          aliasId: aliasDoc.aliasId,
          boardId,
          postDocId: postDoc._id,
          participantId: postDoc.authorId,
          credential: ownerCredential,
        });
        try {
          const response = await putBoardDoc(postDoc);
          postDoc._rev = response.rev;
        } catch (error) {
          await dependencies.deleteBoardPostOwnerCredential({
            aliasId: aliasDoc.aliasId,
            boardId,
            postDocId: postDoc._id,
          }).catch(() => {});
          throw error;
        }
        emitBoardEvent(aliasId, "post-created");
        return {
          kind: "created",
          post: serializeBoardPost(postDoc),
          ownerCredential,
          ownerCredentialExpiresAt: ownerCredentialRecord.expiresAt,
        };
      });
      if (outcome.kind === "conflict") {
        return res.status(409).json({
          error: "That display name is already in use for this discussion board.",
        });
      }
      res.setHeader("Cache-Control", "no-store");
      return res.status(201).json({
        post: outcome.post,
        ownerCredential: outcome.ownerCredential,
        ownerCredentialExpiresAt: outcome.ownerCredentialExpiresAt,
      });
    } catch (error) {
      return boardRouteError(res, error, "Could not send post.");
    }
  });

  router.put("/:aliasId/posts/:postDocId", requirePublicBoardMutationOrigin, async (req, res) => {
    const aliasId = normalizeAliasId(req.params.aliasId || "");
    const postDocId = req.params.postDocId || "";
    try {
      enforceMutationLimit(req, aliasId, postDocId);
      const aliasDoc = await getBoardDoc(getAliasDocId(aliasId));
      if (!aliasDoc) {
        return res.status(404).json({ error: "Discussion board not found." });
      }
      const ownerCredential = req.body?.ownerCredential;
      if (req.body && typeof req.body === "object") {
        delete req.body.ownerCredential;
      }
      const postDoc = await getBoardDoc(postDocId);
      const ownerCredentialValid = postDoc
        ? await verifyPostOwner({ req, res, aliasId, postDoc, credential: ownerCredential })
        : false;
      if (res.headersSent) return;
      const authorization = assertAttendeeCanMutateBoardPost({
        aliasDoc,
        postDoc,
        ownerCredentialValid,
      });
      if (!authorization.ok) {
        return res.status(authorization.status).json({ error: authorization.error });
      }
      const validation = validateBoardPostTextUpdate(req.body || {});
      if (!validation.ok) return res.status(400).json({ error: validation.error });
      const nextPost = { ...postDoc, text: validation.value.text, editedAt: Date.now() };
      try {
        const response = await putBoardDoc(nextPost);
        nextPost._rev = response.rev;
      } catch (error) {
        if (error?.response?.status === 409) {
          return res.status(409).json({
            error: "This post was updated elsewhere. Refresh and try again.",
          });
        }
        throw error;
      }
      emitBoardEvent(aliasId, "post-updated");
      return res.json({ post: serializeBoardPost(nextPost) });
    } catch (error) {
      return boardRouteError(res, error, "Could not update post.");
    }
  });

  router.delete("/:aliasId/posts/:postDocId", requirePublicBoardMutationOrigin, async (req, res) => {
    const aliasId = normalizeAliasId(req.params.aliasId || "");
    const postDocId = req.params.postDocId || "";
    try {
      enforceMutationLimit(req, aliasId, postDocId);
      const aliasDoc = await getBoardDoc(getAliasDocId(aliasId));
      if (!aliasDoc) {
        return res.status(404).json({ error: "Discussion board not found." });
      }
      const postDoc = await getBoardDoc(postDocId);
      if (!postDoc || postDoc.docType !== "board-post") {
        return res.status(404).json({ error: "Post not found." });
      }
      const ownerCredential = req.body?.ownerCredential;
      if (req.body && typeof req.body === "object") {
        delete req.body.ownerCredential;
      }
      const ownerCredentialValid = await verifyPostOwner({ req, res, aliasId, postDoc, credential: ownerCredential });
      if (res.headersSent) return;
      if (postDoc.deleted) {
        const sameAlias = postDoc.aliasId === aliasDoc.aliasId;
        const sameSession = postDoc.boardId === aliasDoc.currentBoardId;
        if (ownerCredentialValid && sameAlias && sameSession) {
          return res.json({ ok: true, post: serializeBoardPost(postDoc) });
        }
      }
      const authorization = assertAttendeeCanMutateBoardPost({
        aliasDoc,
        postDoc,
        ownerCredentialValid,
      });
      if (!authorization.ok) {
        return res.status(authorization.status).json({ error: authorization.error });
      }
      const nextPost = {
        ...postDoc,
        deleted: true,
        deletedAt: Date.now(),
        highlighted: false,
      };
      try {
        const response = await putBoardDoc(nextPost);
        nextPost._rev = response.rev;
      } catch (error) {
        if (error?.response?.status === 409) {
          return res.status(409).json({
            error: "This post was updated elsewhere. Refresh and try again.",
          });
        }
        throw error;
      }
      emitBoardEvent(aliasId, "post-updated");
      return res.json({ ok: true, post: serializeBoardPost(nextPost) });
    } catch (error) {
      return boardRouteError(res, error, "Could not delete post.");
    }
  });

  return router;
};
