import test from "node:test";
import assert from "node:assert/strict";
import {
  addBoardPostToAlias,
  createAliasDoc,
  createBoardPostDoc,
} from "./boardService.js";
import { createBoardPostDatabaseLookup } from "./boardPostLookup.js";

const makeAlias = () => {
  const alias = createAliasDoc({
    aliasId: "sunday",
    title: "Sunday",
    database: "church-a",
    boardId: "board-1",
    timestamp: 1,
  });
  return {
    ...addBoardPostToAlias(alias, createBoardPostDoc({
      aliasId: "sunday",
      boardId: "board-1",
      database: "church-a",
      author: "Sam",
      authorId: "participant-1",
      text: "Question",
      postId: "post-1",
      timestamp: 2,
    })),
    _rev: "2-test",
  };
};

test("moderation lookup uses the supplied alias and avoids the all-alias scan", async () => {
  const alias = makeAlias();
  let aliasReads = 0;
  let documentReads = 0;
  let rangeReads = 0;
  const lookup = createBoardPostDatabaseLookup({
    getBoardDoc: async () => {
      documentReads += 1;
      return null;
    },
    getBoardAliasDoc: async (aliasId) => {
      aliasReads += 1;
      assert.equal(aliasId, "sunday");
      return alias;
    },
    getBoardDocsByRange: async () => {
      rangeReads += 1;
      return [];
    },
  });

  const found = await lookup("post:board-1:post-1", "church-a", "SUNDAY");

  assert.equal(found.aliasDoc, alias);
  assert.equal(found.postDoc.id, "post-1");
  assert.equal(aliasReads, 1);
  assert.equal(documentReads, 0);
  assert.equal(rangeReads, 0);
});

test("an invalid supplied alias hint fails closed without scanning other aliases", async () => {
  let rangeReads = 0;
  const lookup = createBoardPostDatabaseLookup({
    getBoardDoc: async () => null,
    getBoardAliasDoc: async () => ({ ...makeAlias(), database: "church-b" }),
    getBoardDocsByRange: async () => {
      rangeReads += 1;
      return [];
    },
  });

  assert.equal(await lookup("post:board-1:post-1", "church-a", "sunday"), null);
  assert.equal(rangeReads, 0);
});

test("legacy moderation callers without an alias hint retain the scan fallback", async () => {
  const alias = makeAlias();
  let rangeReads = 0;
  const lookup = createBoardPostDatabaseLookup({
    getBoardDoc: async () => null,
    getBoardAliasDoc: async () => alias,
    getBoardDocsByRange: async () => {
      rangeReads += 1;
      return [{ doc: { aliasId: "sunday", database: "church-a" } }];
    },
  });

  const found = await lookup("post:board-1:post-1", "church-a");

  assert.equal(found.postDoc.id, "post-1");
  assert.equal(rangeReads, 1);
});

test("a supplied alias retains direct lookup for pre-v2 standalone posts", async () => {
  const alias = { ...makeAlias(), schemaVersion: 1, sessions: undefined };
  const legacyPost = {
    _id: "post:board-1:post-1",
    docType: "board-post",
    aliasId: "sunday",
  };
  let rangeReads = 0;
  const lookup = createBoardPostDatabaseLookup({
    getBoardDoc: async (docId) => docId === legacyPost._id ? legacyPost : null,
    getBoardAliasDoc: async () => alias,
    getBoardDocsByRange: async () => {
      rangeReads += 1;
      return [];
    },
  });

  const found = await lookup(legacyPost._id, "church-a", "sunday");

  assert.equal(found.postDoc, legacyPost);
  assert.equal(found.aliasDoc, alias);
  assert.equal(rangeReads, 0);
});
