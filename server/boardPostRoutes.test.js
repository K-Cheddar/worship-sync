import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { timingSafeEqual } from "node:crypto";
import {
  createAliasDoc,
  createBoardDoc,
  createBoardPostDoc,
  createBoardPostOwnerCredential,
  getAliasDocId,
  getBoardPostRange,
  hashBoardPostOwnerCredential,
  isBoardAuthorInUse,
  normalizeAliasId,
  normalizeBoardParticipantId,
  validateBoardPostInput,
  validateBoardPostTextUpdate,
  assertAttendeeCanMutateBoardPost,
} from "./boardService.js";
import { createBoardPostRouter } from "./boardPostRoutes.js";
import { createAppSessionGuards } from "./appSessionGuards.js";

const boardFetch = (url, options = {}) => {
  const headers = new Headers(options.headers || {});
  if (!headers.has("origin")) headers.set("origin", "https://www.worshipsync.net");
  if (options.method && options.method !== "GET" && !headers.has("x-board-csrf")) {
    headers.set("x-board-csrf", "valid");
  }
  return fetch(url, { ...options, headers });
};

const serializeBoardPost = (post) => ({
  _id: post._id,
  _rev: post._rev,
  type: post.type,
  docType: post.docType,
  id: post.id,
  aliasId: post.aliasId,
  boardId: post.boardId,
  database: post.database,
  author: post.author,
  authorId: post.authorId || "",
  text: post.text,
  timestamp: post.timestamp,
  hidden: Boolean(post.hidden),
  highlighted: Boolean(post.highlighted),
  deleted: Boolean(post.deleted),
});

const serializeBoardPostForViewer = (post, viewerAuthorId) => ({
  ...serializeBoardPost(post),
  authorId: viewerAuthorId && post.authorId === viewerAuthorId ? post.authorId : "",
});

const serializeBoardDisplayItem = (item) => ({
  id: item.id,
  source: item.source,
  sourceLabel: item.sourceLabel,
  author: item.author,
  text: item.text,
  timestamp: item.timestamp,
});

const createFixture = () => {
  const docs = new Map();
  const ownerCredentials = new Map();
  const events = [];
  const rateLimitCalls = [];
  const alias = createAliasDoc({
    aliasId: "sunday",
    title: "Sunday Board",
    database: "church-a",
    boardId: "board-a",
  });
  docs.set(alias._id, alias);
  docs.set(
    "board:board-a",
    createBoardDoc({ aliasId: "sunday", database: "church-a", boardId: "board-a" }),
  );

  const { requireChurchAdmin } = createAppSessionGuards({
    resolveRequestBootstrap: async () => ({}),
  });

  const dependencies = {
    getBoardDoc: async (id) => docs.get(id) || null,
    getBoardDocsByRange: async ({ startkey, endkey }) =>
      [...docs.values()]
        .filter((doc) => doc._id >= startkey && doc._id <= endkey)
        .map((doc) => ({ doc })),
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
    normalizeRestreamPostedAtMs: (value) => Number(value) || null,
    listHighlightedMessagesForDatabase: async () => [],
    putBoardDoc: async (doc) => {
      const current = docs.get(doc._id);
      const next = { ...doc, _rev: `rev-${Number(current?._rev?.slice(4) || 0) + 1}` };
      docs.set(doc._id, next);
      return { rev: next._rev };
    },
    runExclusiveBoardPostCreate: async (_boardId, operation) => operation(),
    emitBoardEvent: (aliasId, type, payload = {}) => events.push({ aliasId, type, payload }),
    storeBoardPostOwnerCredential: async (record) => {
      const id = `${record.aliasId}:${record.boardId}:${record.postDocId}`;
      const expiresAt = Date.now() + 90 * 24 * 60 * 60 * 1000;
      ownerCredentials.set(id, {
        aliasId: record.aliasId,
        boardId: record.boardId,
        postDocId: record.postDocId,
        participantId: record.participantId,
        credentialHash: hashBoardPostOwnerCredential(record.credential),
        expiresAt,
      });
      return { expiresAt };
    },
    verifyBoardPostOwnerCredential: async (record) => {
      if (typeof record.credential !== "string") return false;
      const id = `${record.aliasId}:${record.boardId}:${record.postDocId}`;
      const saved = ownerCredentials.get(id);
      if (!saved || saved.participantId !== record.participantId || saved.expiresAt <= Date.now()) return false;
      const expected = Buffer.from(saved.credentialHash, "hex");
      const supplied = Buffer.from(hashBoardPostOwnerCredential(record.credential), "hex");
      return expected.length === supplied.length && timingSafeEqual(expected, supplied);
    },
    deleteBoardPostOwnerCredential: async ({ aliasId, boardId, postDocId }) => {
      ownerCredentials.delete(`${aliasId}:${boardId}:${postDocId}`);
    },
    enforcePublicBoardRateLimit: (_req, input) => rateLimitCalls.push(input),
    requireAppSession: (req, res, next) => {
      const actor = req.get("x-board-actor");
      if (!actor) return res.status(401).json({ error: "Sign in required." });
      req.appSession = {
        userId: actor,
        sessionKind: req.get("x-board-session-kind") || "human",
        database: req.get("x-board-database") || "church-a",
        full: req.get("x-board-full") !== "false",
        role: req.get("x-board-role") || "admin",
      };
      return next();
    },
    requireBoardModeration: (req, res, next) =>
      req.appSession?.role === "admin" ||
      req.appSession?.full ||
      req.get("x-board-moderate") === "true"
        ? next()
        : res.status(403).json({ error: "Board moderation access is required." }),
    requireMutationCsrf: (req, res, next) =>
      req.get("x-board-csrf") === "valid"
        ? next()
        : res.status(403).json({ error: "Invalid CSRF token." }),
    requirePublicBoardMutationOrigin: (req, res, next) =>
      req.get("origin") === "https://www.worshipsync.net"
        ? next()
        : res.status(403).json({ error: "Unapproved origin." }),
    requireFullAppAccess: (req, res, next) =>
      req.appSession?.full
        ? next()
        : res.status(403).json({ error: "Full access required." }),
    requireChurchAdmin,
    requireBoardDatabaseAccess: (req, res, database) => {
      if (!database || req.appSession?.database !== database) {
        res.status(403).json({ error: "That discussion board is not available." });
        return false;
      }
      return true;
    },
  };
  const app = express();
  const requestBodies = [];
  app.use(express.json());
  app.use("/api/boards", (req, res, next) => {
    res.on("finish", () => requestBodies.push(req.body));
    next();
  });
  app.use("/api/boards", createBoardPostRouter(express, dependencies));
  const server = app.listen(0);
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/boards`;
  return {
    app,
    baseUrl,
    docs,
    events,
    ownerCredentials,
    rateLimitCalls,
    requestBodies,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
};

const postFixture = (overrides = {}) => ({
  ...createBoardPostDoc({
    aliasId: "sunday",
    boardId: "board-a",
    database: "church-a",
    author: "Taylor",
    authorId: "participant-1",
    text: "Please pray for our team.",
    postId: "post-1",
  }),
  _rev: "rev-1",
  ...overrides,
});

test("public lists ignore includeHidden and omit private Couch fields", async (t) => {
  const fixture = createFixture();
  t.after(fixture.close);
  fixture.docs.set(postFixture()._id, postFixture({ ownerCredentialHash: "private-hash" }));
  fixture.docs.set("post:board-a:hidden", postFixture({
    _id: "post:board-a:hidden",
    id: "hidden",
    hidden: true,
    ownerCredentialHash: "another-private-hash",
  }));

  const response = await boardFetch(`${fixture.baseUrl}/sunday/posts?includeHidden=true&viewerAuthorId=participant-1`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.posts.length, 1);
  assert.equal(body.posts[0].hidden, false);
  assert.equal(body.posts[0].ownerCredentialHash, undefined);
  assert.equal(body.posts[0].ownerCredential, undefined);
});

test("participant IDs cannot mutate posts; owner credentials are scoped and support legitimate edits", async (t) => {
  const fixture = createFixture();
  t.after(fixture.close);
  const post = postFixture();
  fixture.docs.set(post._id, post);
  const credential = createBoardPostOwnerCredential();
  await fixture.ownerCredentials.set("sunday:board-a:post:board-a:post-1", {
    aliasId: "sunday",
    boardId: "board-a",
    postDocId: post._id,
    participantId: post.authorId,
    credentialHash: hashBoardPostOwnerCredential(credential),
    expiresAt: Date.now() + 90 * 24 * 60 * 60 * 1000,
  });

  const participantIdOnly = await boardFetch(`${fixture.baseUrl}/sunday/posts/${encodeURIComponent(post._id)}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ authorId: "participant-1", text: "Forged edit." }),
  });
  assert.equal(participantIdOnly.status, 403);
  assert.equal(fixture.docs.get(post._id).text, post.text);

  const wrongBoardAlias = createAliasDoc({
    aliasId: "sunday-two",
    title: "Other board",
    database: "church-a",
    boardId: "board-two",
  });
  fixture.docs.set(wrongBoardAlias._id, wrongBoardAlias);
  fixture.docs.set(
    "board:board-two",
    createBoardDoc({ aliasId: "sunday-two", database: "church-a", boardId: "board-two" }),
  );
  const crossAlias = await boardFetch(`${fixture.baseUrl}/sunday-two/posts/${encodeURIComponent(post._id)}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ownerCredential: credential, text: "Cross board edit." }),
  });
  assert.equal(crossAlias.status, 403);

  const validEdit = await boardFetch(`${fixture.baseUrl}/sunday/posts/${encodeURIComponent(post._id)}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ownerCredential: credential, text: "Updated safely." }),
  });
  assert.equal(validEdit.status, 200);
  const edited = await validEdit.json();
  assert.equal(edited.post.text, "Updated safely.");
  assert.equal(edited.ownerCredential, undefined);
  assert.equal(fixture.requestBodies.at(-1)?.ownerCredential, undefined);
  assert.equal(fixture.events.some((event) => JSON.stringify(event).includes(credential)), false);
  assert.ok(fixture.rateLimitCalls.some((call) => call.scope === "public-board-owner-credential-failure"));

  const deleteByIdentity = await boardFetch(`${fixture.baseUrl}/sunday/posts/${encodeURIComponent(post._id)}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ authorId: "participant-1" }),
  });
  assert.equal(deleteByIdentity.status, 403);
  const validDelete = await boardFetch(`${fixture.baseUrl}/sunday/posts/${encodeURIComponent(post._id)}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ownerCredential: credential }),
  });
  assert.equal(validDelete.status, 200);
  assert.equal(fixture.docs.get(post._id).deleted, true);
  const repeatedDelete = await boardFetch(`${fixture.baseUrl}/sunday/posts/${encodeURIComponent(post._id)}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ownerCredential: credential }),
  });
  assert.equal(repeatedDelete.status, 200);
});

test("owner credentials expire with the board session, and delete is owner-only", async (t) => {
  const fixture = createFixture();
  t.after(fixture.close);
  const post = postFixture();
  fixture.docs.set(post._id, post);
  const credential = createBoardPostOwnerCredential();
  fixture.ownerCredentials.set("sunday:board-a:post:board-a:post-1", {
    aliasId: "sunday",
    boardId: "board-a",
    postDocId: post._id,
    participantId: post.authorId,
    credentialHash: hashBoardPostOwnerCredential(credential),
    expiresAt: Date.now() + 90 * 24 * 60 * 60 * 1000,
  });
  const alias = fixture.docs.get("alias:sunday");
  fixture.docs.set("alias:sunday", { ...alias, currentBoardId: "board-b" });

  const staleSessionDelete = await boardFetch(`${fixture.baseUrl}/sunday/posts/${encodeURIComponent(post._id)}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ownerCredential: credential }),
  });
  assert.equal(staleSessionDelete.status, 410);
  assert.equal(fixture.docs.get(post._id).deleted, false);
});

test("effective moderators can read and manage hidden posts only in their church database", async (t) => {
  const fixture = createFixture();
  t.after(fixture.close);
  const hidden = postFixture({ hidden: true, highlighted: false });
  fixture.docs.set(hidden._id, hidden);
  const highlighted = postFixture({
    _id: "post:board-a:highlighted",
    id: "highlighted",
    hidden: false,
    highlighted: true,
  });
  fixture.docs.set(highlighted._id, highlighted);

  const anonymous = await boardFetch(`${fixture.baseUrl}/admin/aliases/sunday/posts`);
  assert.equal(anonymous.status, 401);
  const wrongChurch = await boardFetch(`${fixture.baseUrl}/admin/aliases/sunday/posts`, {
    headers: { "x-board-actor": "moderator", "x-board-database": "church-b" },
  });
  assert.equal(wrongChurch.status, 403);
  const fullAccessMember = await boardFetch(`${fixture.baseUrl}/admin/aliases/sunday/posts`, {
    headers: {
      "x-board-actor": "full-access-member",
      "x-board-database": "church-a",
      "x-board-full": "true",
      "x-board-role": "member",
    },
  });
  assert.equal(fullAccessMember.status, 200);
  const workstation = await boardFetch(`${fixture.baseUrl}/admin/aliases/sunday/posts`, {
    headers: {
      "x-board-actor": "device-admin-claim",
      "x-board-database": "church-a",
      "x-board-full": "true",
      "x-board-role": "admin",
      "x-board-session-kind": "workstation",
    },
  });
  assert.equal(workstation.status, 200);

  const boardOnlyModerator = await boardFetch(`${fixture.baseUrl}/admin/aliases/sunday/posts`, {
    headers: {
      "x-board-actor": "board-only",
      "x-board-database": "church-a",
      "x-board-full": "false",
      "x-board-role": "member",
      "x-board-moderate": "true",
    },
  });
  assert.equal(boardOnlyModerator.status, 200);

  const authorized = await boardFetch(`${fixture.baseUrl}/admin/aliases/sunday/posts`, {
    headers: { "x-board-actor": "moderator", "x-board-database": "church-a" },
  });
  assert.equal(authorized.status, 200);
  assert.equal((await authorized.json()).posts.some((post) => post.hidden), true);

  const aliasBefore = structuredClone(fixture.docs.get(getAliasDocId("sunday")));
  const aliasModeration = await boardFetch(
    `${fixture.baseUrl}/admin/posts/${encodeURIComponent(getAliasDocId("sunday"))}/hidden`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-board-actor": "moderator",
        "x-board-database": "church-a",
      },
      body: JSON.stringify({ value: true }),
    },
  );
  assert.equal(aliasModeration.status, 404);
  assert.deepEqual(fixture.docs.get(getAliasDocId("sunday")), aliasBefore);

  const hiddenUrl = `${fixture.baseUrl}/admin/posts/${encodeURIComponent(hidden._id)}/hidden`;
  const missingCsrf = await fetch(hiddenUrl, {
    method: "POST",
    headers: {
      origin: "https://www.worshipsync.net",
      "content-type": "application/json",
      "x-board-actor": "moderator",
      "x-board-database": "church-a",
    },
    body: JSON.stringify({ value: false }),
  });
  assert.equal(missingCsrf.status, 403);
  const invalidCsrf = await boardFetch(hiddenUrl, {
    method: "POST",
    headers: {
      "x-board-actor": "moderator",
      "x-board-database": "church-a",
      "x-board-csrf": "invalid",
    },
    body: JSON.stringify({ value: false }),
  });
  assert.equal(invalidCsrf.status, 403);
  const invalidOrigin = await boardFetch(hiddenUrl, {
    method: "POST",
    headers: {
      "x-board-actor": "moderator",
      "x-board-database": "church-a",
      origin: "https://attacker.example",
    },
    body: JSON.stringify({ value: false }),
  });
  assert.equal(invalidOrigin.status, 403);

  const unhide = await boardFetch(`${fixture.baseUrl}/admin/posts/${encodeURIComponent(hidden._id)}/hidden`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-board-actor": "moderator",
      "x-board-database": "church-a",
    },
    body: JSON.stringify({ value: false }),
  });
  assert.equal(unhide.status, 200);
  assert.equal(fixture.docs.get(hidden._id).hidden, false);

  const hiddenAgain = await boardFetch(`${fixture.baseUrl}/admin/posts/${encodeURIComponent(hidden._id)}/hidden`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-board-actor": "moderator",
      "x-board-database": "church-b",
    },
    body: JSON.stringify({ value: true }),
  });
  assert.equal(hiddenAgain.status, 403);
  const publicDisplay = await boardFetch(`${fixture.baseUrl}/sunday/display-items`);
  const publicDisplayBody = await publicDisplay.json();
  assert.equal(publicDisplayBody.items.length, 1);
  assert.equal(publicDisplayBody.items[0]?.ownerCredentialHash, undefined);
});

test("new public submissions return a raw owner credential once and store only its hash", async (t) => {
  const fixture = createFixture();
  t.after(fixture.close);
  const missingOrigin = await fetch(`${fixture.baseUrl}/sunday/posts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ author: "Taylor", authorId: "participant-1", text: "No browser origin." }),
  });
  assert.equal(missingOrigin.status, 403);
  const response = await boardFetch(`${fixture.baseUrl}/sunday/posts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      author: "Taylor",
      authorId: "participant-1",
      text: "New secure post.",
      expectedBoardId: "board-a",
    }),
  });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json();
  assert.match(body.ownerCredential, /^bpo_[A-Za-z0-9_-]{43}$/);
  assert.equal(body.post.ownerCredential, undefined);
  assert.equal(body.ownerCredentialExpiresAt > Date.now(), true);
  const record = [...fixture.ownerCredentials.values()][0];
  assert.equal(record.credential, undefined);
  assert.notEqual(record.credentialHash, body.ownerCredential);
  assert.equal(record.participantId, "participant-1");

  const listed = await boardFetch(`${fixture.baseUrl}/sunday/posts?includeHidden=true`);
  const listBody = await listed.json();
  assert.equal(listBody.posts[0].ownerCredential, undefined);
  assert.equal(listBody.posts[0].ownerCredentialHash, undefined);
  assert.equal(fixture.events.some((event) => JSON.stringify(event).includes(body.ownerCredential)), false);
});
