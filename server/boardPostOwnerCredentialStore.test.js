process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
process.env.FIREBASE_PROJECT_ID = "";
process.env.FIREBASE_CLIENT_EMAIL = "";
process.env.FIREBASE_PRIVATE_KEY = "";

import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createBoardPostOwnerCredential } from "./boardService.js";

const {
  COLLECTIONS,
  deleteBoardPostOwnerCredential,
  queryDocs,
  storeBoardPostOwnerCredential,
  verifyBoardPostOwnerCredential,
} = await import("../authService.js");

test("owner credentials are hashed, scoped, expiring, and revocable", async () => {
  const input = {
    aliasId: `alias-${randomUUID()}`,
    boardId: "board-session-a",
    postDocId: `post:board-session-a:${randomUUID()}`,
    participantId: "participant-a",
    credential: createBoardPostOwnerCredential(),
  };
  try {
    await storeBoardPostOwnerCredential(input);
    const records = await queryDocs(COLLECTIONS.boardPostOwnerCredentials, [
      { field: "aliasId", value: input.aliasId },
    ]);
    assert.equal(records.length, 1);
    assert.notEqual(records[0].credentialHash, input.credential);
    assert.equal(records[0].credential, undefined);
    assert.equal(await verifyBoardPostOwnerCredential(input), true);
    assert.equal(
      await verifyBoardPostOwnerCredential({ ...input, participantId: "participant-b" }),
      false,
    );
    assert.equal(
      await verifyBoardPostOwnerCredential({ ...input, aliasId: `${input.aliasId}-other` }),
      false,
    );
    assert.equal(
      await verifyBoardPostOwnerCredential({ ...input, boardId: "board-session-b" }),
      false,
    );
    assert.equal(
      await verifyBoardPostOwnerCredential({ ...input, now: records[0].expiresAt }),
      false,
    );
    await deleteBoardPostOwnerCredential(input);
    assert.equal(await verifyBoardPostOwnerCredential(input), false);
  } finally {
    await deleteBoardPostOwnerCredential(input);
  }
});
