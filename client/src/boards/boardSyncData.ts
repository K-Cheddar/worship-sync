import type PouchDB from "pouchdb-browser";
import type { DBBoard, DBBoardAlias, DBBoardPost, DBBoardSession } from "../types";
import { allDocsByRangeBatched } from "../utils/nativeDatabaseQueries";
import { getBoardDocId, getBoardPostRange, sortBoardPostsAscending } from "./boardUtils";

type AllDocsResult<T> = {
  rows: Array<{ doc?: T }>;
};

/** Read one board's current local replica without making an HTTP request. */
export const getLocalBoardPosts = async (
  db: PouchDB.Database,
  boardId: string,
): Promise<DBBoardPost[]> => {
  const result = (await allDocsByRangeBatched<DBBoardPost>(db, {
    include_docs: true,
    ...getBoardPostRange(boardId),
  })) as AllDocsResult<DBBoardPost>;

  return sortBoardPostsAscending(
    result.rows.flatMap((row) => (row.doc ? [row.doc] : [])),
  );
};

export const getBoardPostsForSession = async (
  db: PouchDB.Database,
  alias: DBBoardAlias,
  boardId: string,
): Promise<DBBoardPost[]> => {
  if ((alias.schemaVersion ?? 1) >= 2 && Array.isArray(alias.sessions)) {
    const session = alias.sessions.find((candidate) => candidate.id === boardId);
    return sortBoardPostsAscending(session?.posts || []);
  }
  return getLocalBoardPosts(db, boardId);
};

export const getBoardSessionForId = async (
  db: PouchDB.Database,
  alias: DBBoardAlias,
  boardId: string,
): Promise<DBBoard | DBBoardSession> => {
  if ((alias.schemaVersion ?? 1) >= 2 && Array.isArray(alias.sessions)) {
    const session = alias.sessions.find((candidate) => candidate.id === boardId);
    if (session) return session;
    throw new Error("The discussion board session could not be found.");
  }
  return (await db.get(getBoardDocId(boardId))) as DBBoard;
};
