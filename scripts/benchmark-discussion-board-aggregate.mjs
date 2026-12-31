import { performance } from "node:perf_hooks";
import {
  addBoardPostToAlias,
  createAliasDoc,
  createBoardPostDoc,
  getBoardPostFromAlias,
  rotateAliasDoc,
  updateBoardPostInAlias,
} from "../server/boardService.js";

const representativeText = "A representative discussion question about this week's Scripture and how we can apply it in daily life.";
const maximumText = "x".repeat(800);
const scenarios = [
  { name: "new board", sessions: 1, postsPerSession: 0, postText: representativeText },
  { name: "normal single service", sessions: 1, postsPerSession: 40, postText: representativeText },
  { name: "50 posts/week x 1 year", sessions: 52, postsPerSession: 50, postText: representativeText },
  { name: "100 posts/week x 1 year", sessions: 52, postsPerSession: 100, postText: representativeText },
  { name: "100 posts/week x 3 years", sessions: 156, postsPerSession: 100, postText: representativeText },
  { name: "large: 250 posts/week x 3 years", sessions: 156, postsPerSession: 250, postText: representativeText },
  { name: "100 posts/week x 1 year, 800-char posts", sessions: 52, postsPerSession: 100, postText: maximumText },
  { name: "100 posts/week x 3 years, 800-char posts", sessions: 156, postsPerSession: 100, postText: maximumText },
];

const bodyBytes = (document) => Buffer.byteLength(JSON.stringify(document));
const median = (values) => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];
const syntheticPostText = (length, sequence) => `Question ${sequence}: `.padEnd(length, "x");

const buildAggregate = ({ sessions, postsPerSession, postText }) => {
  const database = "church-benchmark";
  const aliasId = "benchmark-board";
  let aliasDoc = {
    ...createAliasDoc({ aliasId, title: "Weekly Discussion", database, boardId: "session-000", timestamp: 1_700_000_000_000 }),
    _rev: "1-benchmark",
  };
  for (let sessionIndex = 0; sessionIndex < sessions; sessionIndex += 1) {
    const boardId = `session-${String(sessionIndex).padStart(3, "0")}`;
    if (sessionIndex > 0) {
      aliasDoc = rotateAliasDoc({ aliasDoc, nextBoardId: boardId, timestamp: 1_700_000_000_000 + sessionIndex * 604_800_000 });
    }
    for (let postIndex = 0; postIndex < postsPerSession; postIndex += 1) {
      const sequence = sessionIndex * postsPerSession + postIndex;
      const post = createBoardPostDoc({
        aliasId,
        boardId,
        database,
        author: `Participant ${sequence % 73}`,
        authorId: `participant-${String(sequence % 73).padStart(3, "0")}`,
        text: syntheticPostText(postText.length, sequence),
        postId: `post-${String(sequence).padStart(7, "0")}`,
        timestamp: 1_700_000_000_000 + sequence * 1_000,
      });
      aliasDoc = addBoardPostToAlias(aliasDoc, {
        ...post,
        hidden: sequence % 97 === 0,
        highlighted: sequence % 211 === 0,
        deleted: sequence % 313 === 0,
        ...(sequence % 11 === 0 ? { editedAt: 1_700_000_000_000 + sequence * 1_000 + 60_000 } : {}),
      }, 1_700_000_000_000 + sequence * 1_000);
    }
  }
  return aliasDoc;
};

const measure = (scenario) => {
  if (global.gc) global.gc();
  const heapBefore = process.memoryUsage().heapUsed;
  const buildStartedAt = performance.now();
  const aliasDoc = buildAggregate(scenario);
  const buildMs = performance.now() - buildStartedAt;
  if (global.gc) global.gc();
  const heapAfter = process.memoryUsage().heapUsed;
  const baseBytes = bodyBytes(aliasDoc);
  const currentSession = aliasDoc.currentBoardId;
  const currentPosts = aliasDoc.sessions.find((session) => session.id === currentSession)?.posts || [];
  const lastPost = currentPosts.at(-1);
  const timingSamples = { createMs: [], moderationMs: [], rotationMs: [], lookupMs: [] };

  for (let sample = 0; sample < 5; sample += 1) {
    const newPost = createBoardPostDoc({
      aliasId: aliasDoc.aliasId,
      boardId: aliasDoc.currentBoardId,
      database: aliasDoc.database,
      author: "New participant",
      authorId: "new-participant",
      text: syntheticPostText(scenario.postText.length, `new-${sample}`),
      postId: `new-post-${sample}`,
      timestamp: 1_800_000_000_000 + sample,
    });
    let startedAt = performance.now();
    const created = addBoardPostToAlias(aliasDoc, newPost, 1_800_000_000_000 + sample);
    bodyBytes({ ...created, _rev: `2-${sample}` });
    timingSamples.createMs.push(performance.now() - startedAt);

    startedAt = performance.now();
    const found = lastPost ? getBoardPostFromAlias(aliasDoc, lastPost._id) : null;
    if (found) {
      const updated = updateBoardPostInAlias(aliasDoc, { ...found, hidden: !found.hidden }, 1_800_000_000_010 + sample);
      bodyBytes({ ...updated, _rev: `2-${sample}` });
    }
    timingSamples.moderationMs.push(performance.now() - startedAt);

    startedAt = performance.now();
    const rotated = rotateAliasDoc({ aliasDoc, nextBoardId: `next-${sample}`, timestamp: 1_800_000_000_020 + sample });
    bodyBytes({ ...rotated, _rev: `2-${sample}` });
    timingSamples.rotationMs.push(performance.now() - startedAt);

    startedAt = performance.now();
    if (lastPost) getBoardPostFromAlias(aliasDoc, lastPost._id);
    timingSamples.lookupMs.push(performance.now() - startedAt);
  }

  return {
    scenario: scenario.name,
    sessions: scenario.sessions,
    posts: scenario.sessions * scenario.postsPerSession,
    postTextChars: scenario.postText.length,
    jsonDocumentBytes: baseBytes,
    jsonDocumentMiB: Number((baseBytes / 1_048_576).toFixed(2)),
    uncompressedFullRevisionBodyProxyBytes: baseBytes,
    retainedNodeHeapDeltaMiB: Number(((heapAfter - heapBefore) / 1_048_576).toFixed(2)),
    syntheticBuildMs: Number(buildMs.toFixed(1)),
    medianPostCreateAndSerializeMs: Number(median(timingSamples.createMs).toFixed(2)),
    medianModerationLookupUpdateAndSerializeMs: lastPost
      ? Number(median(timingSamples.moderationMs).toFixed(2))
      : null,
    medianSessionRotationAndSerializeMs: Number(median(timingSamples.rotationMs).toFixed(2)),
    medianModerationLookupOnlyMs: lastPost
      ? Number(median(timingSamples.lookupMs).toFixed(2))
      : null,
  };
};

const results = scenarios.map(measure);
process.stdout.write(`${JSON.stringify({
  node: process.version,
  platform: `${process.platform}/${process.arch}`,
  gcExposed: Boolean(global.gc),
  methodology: "Production boardService transforms; five warm samples per operation; JSON.stringify byte count for full alias PUT body; local Node process only. Replication payload fields are uncompressed document-body proxies, not captured wire traffic.",
  results,
}, null, 2)}\n`);
