process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";

import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";

const {
  COLLECTIONS,
  deleteBoardPostOwnerCredential,
  getDoc,
  storeBoardPostOwnerCredential,
  verifyBoardPostOwnerCredential,
} = await import("../authService.js");
const {
  filterBoardPostsForViewer,
  getVerifiedBoardPostOwnerIds,
  parseBoardPostOwnerCredentials,
} = await import("./boardPostVisibility.js");

test("board post owner credentials are hashed and bound to one post, board, and participant", async () => {
  const aliasId = `credential-test-${randomUUID()}`;
  const boardId = "board-current";
  const postDocId = "post:board-current:one";
  const participantId = "participant-one";
  const credential = `bpo_${randomBytes(32).toString("base64url")}`;
  const id = await storeBoardPostOwnerCredential({
    aliasId,
    boardId,
    postDocId,
    participantId,
    credential,
    expiresAt: Date.now() + 60_000,
  });

  const record = await getDoc(COLLECTIONS.boardPostOwnerCredentials, id);
  assert.equal(record.credential, undefined);
  assert.notEqual(record.credentialHash, credential);
  assert.equal(await verifyBoardPostOwnerCredential({
    aliasId,
    boardId,
    postDocId,
    participantId,
    credential,
  }), true);

  assert.equal(await verifyBoardPostOwnerCredential({
    aliasId: `${aliasId}-other`, boardId, postDocId, participantId, credential,
  }), false);
  assert.equal(await verifyBoardPostOwnerCredential({
    aliasId, boardId: "board-other", postDocId, participantId, credential,
  }), false);
  assert.equal(await verifyBoardPostOwnerCredential({
    aliasId, boardId, postDocId: `${postDocId}-other`, participantId, credential,
  }), false);
  assert.equal(await verifyBoardPostOwnerCredential({
    aliasId, boardId, postDocId, participantId: "participant-other", credential,
  }), false);
  assert.equal(await verifyBoardPostOwnerCredential({
    aliasId, boardId, postDocId, participantId, credential: `bpo_${"x".repeat(43)}`,
  }), false);
  assert.equal(await verifyBoardPostOwnerCredential({
    aliasId, boardId, postDocId, participantId, credential, now: Date.now() + 60_001,
  }), false);

  await deleteBoardPostOwnerCredential({ aliasId, boardId, postDocId });
  assert.equal(await verifyBoardPostOwnerCredential({
    aliasId, boardId, postDocId, participantId, credential,
  }), false);
});

test("hidden posts require a verified owner credential and deleted posts remain private", async () => {
  const credential = `bpo_${"a".repeat(43)}`;
  const posts = [
    { _id: "post:board-a:visible", authorId: "participant-a", hidden: false },
    { _id: "post:board-a:hidden", authorId: "participant-a", hidden: true },
    { _id: "post:board-a:other", authorId: "participant-b", hidden: true },
    { _id: "post:board-a:deleted", authorId: "participant-a", hidden: true, deleted: true },
  ];
  const ownerCredentials = parseBoardPostOwnerCredentials({
    "post:board-a:hidden": credential,
    "post:board-a:other": credential,
    "post:board-a:deleted": credential,
  });
  const verified = await getVerifiedBoardPostOwnerIds({
    aliasId: "sunday",
    boardId: "board-a",
    posts,
    ownerCredentials,
    verifyOwnerCredential: async ({ postDocId, participantId, credential: candidate }) =>
      postDocId === "post:board-a:hidden" &&
      participantId === "participant-a" &&
      candidate === credential,
  });

  assert.deepEqual(filterBoardPostsForViewer(posts, verified).map((post) => post._id), [
    "post:board-a:visible",
    "post:board-a:hidden",
  ]);
  assert.deepEqual(parseBoardPostOwnerCredentials({ includeHidden: true }), new Map());
});
