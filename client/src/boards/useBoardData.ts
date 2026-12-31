import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_INITIAL_SESSION_RETRIES } from "../constants";
import { DBBoardAlias, DBBoardPost } from "../types";
import { BoardRequestError, getBoardAlias, getBoardPosts } from "./api";

export type BoardConnectionStatus = {
  status: "connecting" | "retrying" | "failed" | "connected";
  retryCount: number;
};

const getRetryDelay = (attempt: number) => Math.min(30000, 5000 * 2 ** attempt);

type ConfirmedPost = { post: DBBoardPost; sequence: number };
export type BoardPostCreateContext = {
  aliasId: string;
  boardId: string;
  postRefreshSequence: number;
};

const sortPosts = (posts: DBBoardPost[]) =>
  posts.sort((a, b) => a.timestamp - b.timestamp || a._id.localeCompare(b._id));

export const useBoardData = (aliasId: string) => {
  const [alias, setAlias] = useState<DBBoardAlias | null>(null);
  const [churchLogoUrl, setChurchLogoUrl] = useState("");
  const [posts, setPosts] = useState<DBBoardPost[]>([]);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [error, setError] = useState("");
  const [connectionStatus, setConnectionStatus] =
    useState<BoardConnectionStatus>({
      status: "connecting",
      retryCount: 0,
    });

  const isMountedRef = useRef(true);
  const retryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryCountRef = useRef(0);
  const hasLoadedOnceRef = useRef(false);
  const requestIdRef = useRef(0);
  const postRequestIdRef = useRef(0);
  const aliasRef = useRef<DBBoardAlias | null>(null);
  const fullRefreshPromiseRef = useRef<Promise<void> | null>(null);
  const fullRefreshAgainRef = useRef(false);
  const postsRefreshPromiseRef = useRef<Promise<void> | null>(null);
  const postsRefreshAgainRef = useRef(false);
  const loadBoardRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const loadPostsRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const confirmedPostSequenceRef = useRef(0);
  const confirmedPostsByBoardRef = useRef(new Map<string, Map<string, ConfirmedPost>>());
  const postRefreshSequenceRef = useRef(0);

  const clearRetryTimeout = useCallback(() => {
    if (retryTimeoutRef.current) {
      clearTimeout(retryTimeoutRef.current);
      retryTimeoutRef.current = null;
    }
  }, []);

  const clearBoard = useCallback((message = "Discussion board not found.") => {
    requestIdRef.current += 1;
    postRequestIdRef.current += 1;
    clearRetryTimeout();
    aliasRef.current = null;
    confirmedPostsByBoardRef.current.clear();
    setAlias(null);
    setChurchLogoUrl("");
    setPosts([]);
    hasLoadedOnceRef.current = true;
    setHasLoadedOnce(true);
    retryCountRef.current = 0;
    setError(message);
    setConnectionStatus({ status: "failed", retryCount: 0 });
  }, [clearRetryTimeout]);

  const mergeConfirmedPosts = useCallback((
    boardId: string,
    authoritativePosts: DBBoardPost[],
    requestSequence: number,
  ) => {
    const mergedById = new Map(authoritativePosts.map((post) => [post._id, post]));
    const confirmed = confirmedPostsByBoardRef.current.get(boardId);
    if (confirmed) {
      for (const [postId, entry] of confirmed) {
        if (mergedById.has(postId) || entry.sequence <= requestSequence) {
          confirmed.delete(postId);
        } else {
          mergedById.set(postId, entry.post);
        }
      }
      if (confirmed.size === 0) confirmedPostsByBoardRef.current.delete(boardId);
    }
    return sortPosts([...mergedById.values()]);
  }, []);

  const finishSuccessfulLoad = useCallback(() => {
    clearRetryTimeout();
    retryCountRef.current = 0;
    hasLoadedOnceRef.current = true;
    setHasLoadedOnce(true);
    setError("");
    setConnectionStatus({ status: "connected", retryCount: 0 });
  }, [clearRetryTimeout]);

  const handleLoadError = useCallback((
    nextError: unknown,
    retry: () => Promise<void>,
  ) => {
    const nextMessage = nextError instanceof Error
      ? nextError.message
      : "Could not load discussion board.";
    setError(nextMessage);

    if (nextError instanceof BoardRequestError && nextError.status === 404) {
      clearBoard(nextMessage);
      return;
    }

    const nextRetryCount = retryCountRef.current + 1;
    retryCountRef.current = nextRetryCount;
    if (nextRetryCount > MAX_INITIAL_SESSION_RETRIES) {
      setConnectionStatus({
        status: "failed",
        retryCount: MAX_INITIAL_SESSION_RETRIES,
      });
      return;
    }

    setConnectionStatus({ status: "retrying", retryCount: nextRetryCount });
    clearRetryTimeout();
    retryTimeoutRef.current = setTimeout(() => {
      retryTimeoutRef.current = null;
      void retry();
    }, getRetryDelay(nextRetryCount));
  }, [clearBoard, clearRetryTimeout]);

  const loadBoard = useCallback((): Promise<void> => {
    if (!aliasId) return Promise.resolve();
    if (fullRefreshPromiseRef.current) {
      // A second authoritative request can represent a reset which happened
      // after the active request began. Run one follow-up after it settles.
      fullRefreshAgainRef.current = true;
      return fullRefreshPromiseRef.current;
    }

    clearRetryTimeout();
    const refresh = async () => {
      do {
        fullRefreshAgainRef.current = false;
        const requestId = ++requestIdRef.current;
        const requestSequence = confirmedPostSequenceRef.current;
        postRefreshSequenceRef.current += 1;
        try {
          if (!hasLoadedOnceRef.current) {
            setConnectionStatus({
              status: retryCountRef.current > 0 ? "retrying" : "connecting",
              retryCount: retryCountRef.current,
            });
          }

          // Fetch metadata and posts for the board identity returned by the
          // same alias read, then commit both together as one snapshot.
          const aliasResponse = await getBoardAlias(aliasId);
          if (!isMountedRef.current || requestId !== requestIdRef.current) return;
          if (fullRefreshAgainRef.current) continue;
          const boardId = aliasResponse.alias.currentBoardId;
          const postsResponse = await getBoardPosts(aliasId, { boardId });
          if (!isMountedRef.current || requestId !== requestIdRef.current) return;
          if (fullRefreshAgainRef.current) continue;

          const previousBoardId = aliasRef.current?.currentBoardId;
          if (previousBoardId && previousBoardId !== boardId) {
            confirmedPostsByBoardRef.current.delete(previousBoardId);
          }
          aliasRef.current = aliasResponse.alias;
          setAlias(aliasResponse.alias);
          setChurchLogoUrl(
            typeof aliasResponse.churchLogoUrl === "string"
              ? aliasResponse.churchLogoUrl.trim()
              : "",
          );
          setPosts(mergeConfirmedPosts(boardId, postsResponse.posts, requestSequence));
          finishSuccessfulLoad();
        } catch (nextError) {
          if (!isMountedRef.current || requestId !== requestIdRef.current) return;
          if (fullRefreshAgainRef.current) continue;
          handleLoadError(nextError, () => loadBoardRef.current());
        }
      } while (fullRefreshAgainRef.current && isMountedRef.current);
    };

    const promise = refresh();
    fullRefreshPromiseRef.current = promise;
    void promise.finally(() => {
      if (fullRefreshPromiseRef.current === promise) {
        fullRefreshPromiseRef.current = null;
        if (fullRefreshAgainRef.current && isMountedRef.current) {
          fullRefreshAgainRef.current = false;
          void loadBoardRef.current();
        }
      }
    });
    return promise;
  }, [aliasId, clearRetryTimeout, finishSuccessfulLoad, handleLoadError, mergeConfirmedPosts]);

  const loadPosts = useCallback((): Promise<void> => {
    if (!aliasId) return Promise.resolve();
    if (fullRefreshPromiseRef.current) {
      fullRefreshAgainRef.current = true;
      return fullRefreshPromiseRef.current;
    }
    if (postsRefreshPromiseRef.current) {
      postsRefreshAgainRef.current = true;
      return postsRefreshPromiseRef.current;
    }

    const startingAlias = aliasRef.current;
    const boardId = startingAlias?.currentBoardId;
    if (!startingAlias || !boardId) return loadBoard();

    clearRetryTimeout();
    const refresh = async () => {
      do {
        postsRefreshAgainRef.current = false;
        const requestId = requestIdRef.current;
        const postRequestId = ++postRequestIdRef.current;
        const requestSequence = confirmedPostSequenceRef.current;
        const requestBoardId = aliasRef.current?.currentBoardId;
        if (!requestBoardId) return;
        postRefreshSequenceRef.current += 1;
        try {
          const postsResponse = await getBoardPosts(aliasId, { boardId: requestBoardId });
          if (!isMountedRef.current || requestId !== requestIdRef.current ||
            postRequestId !== postRequestIdRef.current ||
            aliasRef.current?.currentBoardId !== requestBoardId) return;
          if (postsRefreshAgainRef.current) continue;
          setPosts(mergeConfirmedPosts(requestBoardId, postsResponse.posts, requestSequence));
          finishSuccessfulLoad();
        } catch (nextError) {
          if (!isMountedRef.current || requestId !== requestIdRef.current ||
            postRequestId !== postRequestIdRef.current ||
            aliasRef.current?.currentBoardId !== requestBoardId) return;
          if (postsRefreshAgainRef.current) continue;
          handleLoadError(nextError, () => loadPostsRef.current());
        }
      } while (postsRefreshAgainRef.current && isMountedRef.current);
    };

    const promise = refresh();
    postsRefreshPromiseRef.current = promise;
    void promise.finally(() => {
      if (postsRefreshPromiseRef.current === promise) {
        postsRefreshPromiseRef.current = null;
        if (postsRefreshAgainRef.current && isMountedRef.current) {
          postsRefreshAgainRef.current = false;
          void loadPostsRef.current();
        }
      }
    });
    return promise;
  }, [aliasId, clearRetryTimeout, finishSuccessfulLoad, handleLoadError, loadBoard, mergeConfirmedPosts]);

  loadBoardRef.current = loadBoard;
  loadPostsRef.current = loadPosts;

  const retryNow = useCallback(() => {
    clearRetryTimeout();
    retryCountRef.current = 0;
    setError("");
    setConnectionStatus({ status: "connecting", retryCount: 0 });
    void loadBoard();
  }, [clearRetryTimeout, loadBoard]);

  const beginPostCreation = useCallback((): BoardPostCreateContext | null => {
    const boardId = aliasRef.current?.currentBoardId;
    if (!boardId) return null;
    return {
      aliasId,
      boardId,
      postRefreshSequence: postRefreshSequenceRef.current,
    };
  }, [aliasId]);

  const updateAlias = useCallback(
    (
      updater:
        | Partial<DBBoardAlias>
        | ((current: DBBoardAlias | null) => DBBoardAlias | null),
    ) => {
      setAlias((currentAlias) => {
        if (typeof updater === "function") {
          const nextAlias = updater(currentAlias);
          aliasRef.current = nextAlias;
          return nextAlias;
        }

        if (!currentAlias) return currentAlias;
        const nextAlias = { ...currentAlias, ...updater };
        aliasRef.current = nextAlias;
        return nextAlias;
      });
    },
    [],
  );

  const reconcilePost = useCallback((post: DBBoardPost, createContext?: BoardPostCreateContext | null) => {
    const currentAlias = aliasRef.current;
    if (
      post.aliasId !== aliasId ||
      currentAlias?.aliasId !== aliasId ||
      currentAlias.currentBoardId !== post.boardId
    ) return;

    if (createContext && createContext.aliasId === aliasId && createContext.boardId === post.boardId &&
      createContext.postRefreshSequence < postRefreshSequenceRef.current) {
      // A board snapshot started after this create request and owns the newer
      // moderation/deletion state. Keep its result and ask for one fresh read
      // after any in-flight request settles instead of restoring the create ack.
      void loadPostsRef.current();
      return;
    }

    const sequence = ++confirmedPostSequenceRef.current;
    const confirmedForBoard = confirmedPostsByBoardRef.current.get(post.boardId) ?? new Map();
    confirmedForBoard.set(post._id, { post, sequence });
    confirmedPostsByBoardRef.current.set(post.boardId, confirmedForBoard);
    // This is a confirmed attendee write. Keep it visible immediately while
    // leaving authoritative reads and their retry lifecycle untouched.
    setPosts((current) => sortPosts([
      ...current.filter((candidate) => candidate._id !== post._id),
      post,
    ]));
  }, [aliasId]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      requestIdRef.current += 1;
      clearRetryTimeout();
    };
  }, [clearRetryTimeout]);

  useEffect(() => {
    clearRetryTimeout();
    retryCountRef.current = 0;
    hasLoadedOnceRef.current = false;
    requestIdRef.current += 1;
    postRequestIdRef.current += 1;
    fullRefreshAgainRef.current = false;
    postsRefreshAgainRef.current = false;
    confirmedPostSequenceRef.current = 0;
    confirmedPostsByBoardRef.current.clear();
    aliasRef.current = null;
    setAlias(null);
    setChurchLogoUrl("");
    setPosts([]);
    setHasLoadedOnce(false);
    setError("");
    setConnectionStatus({ status: "connecting", retryCount: 0 });

    if (aliasId) void loadBoard();
  }, [aliasId, clearRetryTimeout, loadBoard]);

  return {
    alias,
    churchLogoUrl,
    posts,
    hasLoadedOnce,
    error,
    connectionStatus,
    loadBoard,
    loadPosts,
    retryNow,
    updateAlias,
    beginPostCreation,
    reconcilePost,
    clearBoard,
  };
};
