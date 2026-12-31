import { act, renderHook, waitFor } from "@testing-library/react";
import type { DBBoard, DBBoardAlias, DBBoardPost } from "../types";
import { getBoardAlias, getBoardPosts } from "./api";
import { useBoardData } from "./useBoardData";

jest.mock("./api", () => ({
  BoardRequestError: class BoardRequestError extends Error {
    constructor(message: string, readonly status: number) {
      super(message);
    }
  },
  getBoardAlias: jest.fn(),
  getBoardPosts: jest.fn(),
}));

const alias = (boardId: string): DBBoardAlias => ({
  _id: "alias:sunday",
  type: "alias",
  aliasId: "sunday",
  title: "Sunday",
  database: "church-a",
  currentBoardId: boardId,
  history: [],
  createdAt: 1,
  updatedAt: 1,
});

const aliasResponse = (
  boardId: string,
  options: { aliasId?: string; title?: string; churchLogoUrl?: string } = {},
) => {
  const aliasId = options.aliasId ?? "sunday";
  const board: DBBoard = {
    _id: `board:${boardId}`,
    type: "board",
    id: boardId,
    aliasId,
    database: "church-a",
    createdAt: 1,
    archived: false,
  };
  return {
    alias: { ...alias(boardId), aliasId, title: options.title ?? "Sunday" },
    board,
    ...(options.churchLogoUrl ? { churchLogoUrl: options.churchLogoUrl } : {}),
  };
};

const postsResponse = (boardId: string, posts: DBBoardPost[], aliasId = "sunday") => ({
  aliasId,
  boardId,
  posts,
});

const post = (id: string, boardId: string, patch: Partial<DBBoardPost> = {}): DBBoardPost => ({
  _id: `post:${boardId}:${id}`,
  type: "post",
  id,
  aliasId: "sunday",
  boardId,
  database: "church-a",
  text: id,
  author: "Attendee",
  authorId: "participant-1",
  timestamp: Number(id.replace(/\D/g, "")) || 1,
  hidden: false,
  highlighted: false,
  ...patch,
});

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

describe("useBoardData request reconciliation", () => {
  beforeEach(() => {
    jest.mocked(getBoardAlias).mockReset();
    jest.mocked(getBoardPosts).mockReset();
  });

  it("keeps an authoritative hard-reset refresh alive when an attendee creation response is delayed", async () => {
    const resetAlias = deferred<ReturnType<typeof aliasResponse>>();
    const resetPosts = deferred<ReturnType<typeof postsResponse>>();
    jest.mocked(getBoardAlias)
      .mockResolvedValueOnce(aliasResponse("board-a"))
      .mockReturnValueOnce(resetAlias.promise)
      .mockResolvedValueOnce(aliasResponse("board-b", { churchLogoUrl: " /new-logo.png " }));
    jest.mocked(getBoardPosts)
      .mockResolvedValueOnce(postsResponse("board-a", [post("1", "board-a")]))
      .mockReturnValueOnce(resetPosts.promise);

    const { result } = renderHook(() => useBoardData("sunday"));
    await waitFor(() => expect(result.current.alias?.currentBoardId).toBe("board-a"));

    const delayedCreateContext = result.current.beginPostCreation();
    let hardResetLoad!: Promise<void>;
    act(() => { hardResetLoad = result.current.loadBoard(); });
    await waitFor(() => expect(getBoardAlias).toHaveBeenCalledTimes(2));

    act(() => { result.current.reconcilePost(post("2", "board-a"), delayedCreateContext); });
    expect(result.current.posts.map(({ id }) => id)).toEqual(["1"]);

    await act(async () => {
      resetAlias.resolve(aliasResponse("board-b", { churchLogoUrl: " /new-logo.png " }));
      await Promise.resolve();
    });
    await waitFor(() => expect(getBoardPosts).toHaveBeenCalledTimes(2));
    await act(async () => {
      resetPosts.resolve(postsResponse("board-b", [post("3", "board-b")]));
      await hardResetLoad;
    });

    expect(result.current.alias?.currentBoardId).toBe("board-b");
    expect(result.current.churchLogoUrl).toBe("/new-logo.png");
    expect(result.current.posts.map(({ _id }) => _id)).toEqual(["post:board-b:3"]);
    expect(result.current.connectionStatus.status).toBe("connected");

    act(() => { result.current.reconcilePost(post("4", "board-a")); });
    expect(result.current.posts.map(({ _id }) => _id)).toEqual(["post:board-b:3"]);
  });

  it("does not let a delayed create acknowledgement outlive a full refresh that started before its posts read", async () => {
    const delayedAliasRead = deferred<ReturnType<typeof aliasResponse>>();
    jest.mocked(getBoardAlias)
      .mockResolvedValueOnce(aliasResponse("board-a"))
      .mockReturnValueOnce(delayedAliasRead.promise)
      .mockResolvedValueOnce(aliasResponse("board-a"));
    jest.mocked(getBoardPosts)
      .mockResolvedValueOnce(postsResponse("board-a", []))
      .mockResolvedValueOnce(postsResponse("board-a", []));

    const { result } = renderHook(() => useBoardData("sunday"));
    await waitFor(() => expect(result.current.alias?.currentBoardId).toBe("board-a"));
    const delayedCreateContext = result.current.beginPostCreation();
    let authoritativeRefresh!: Promise<void>;
    act(() => { authoritativeRefresh = result.current.loadBoard(); });
    await waitFor(() => expect(getBoardAlias).toHaveBeenCalledTimes(2));

    act(() => { result.current.reconcilePost(post("deleted-before-ack", "board-a"), delayedCreateContext); });
    expect(result.current.posts).toEqual([]);

    await act(async () => {
      delayedAliasRead.resolve(aliasResponse("board-a"));
      await authoritativeRefresh;
    });

    expect(getBoardAlias).toHaveBeenCalledTimes(3);
    expect(getBoardPosts).toHaveBeenCalledTimes(2);
    expect(result.current.posts).toEqual([]);
  });

  it("coalesces full refresh requests and commits alias metadata with that refresh's posts", async () => {
    const firstAlias = deferred<ReturnType<typeof aliasResponse>>();
    jest.mocked(getBoardAlias)
      .mockResolvedValueOnce(aliasResponse("board-a"))
      .mockReturnValueOnce(firstAlias.promise)
      .mockResolvedValueOnce(aliasResponse("board-b", { title: "Reset board" }));
    jest.mocked(getBoardPosts)
      .mockResolvedValueOnce(postsResponse("board-a", [post("1", "board-a")]))
      .mockResolvedValueOnce(postsResponse("board-b", [post("2", "board-b")]));

    const { result } = renderHook(() => useBoardData("sunday"));
    await waitFor(() => expect(result.current.alias?.currentBoardId).toBe("board-a"));

    let refresh!: Promise<void>;
    act(() => {
      refresh = result.current.loadBoard();
      void result.current.loadBoard();
      void result.current.loadBoard();
    });
    await waitFor(() => expect(getBoardAlias).toHaveBeenCalledTimes(2));

    await act(async () => {
      firstAlias.resolve(aliasResponse("board-a"));
      await refresh;
    });

    expect(getBoardAlias).toHaveBeenCalledTimes(3);
    expect(getBoardPosts).toHaveBeenCalledTimes(2);
    expect(result.current.alias?.title).toBe("Reset board");
    expect(result.current.alias?.currentBoardId).toBe("board-b");
    expect(result.current.posts.map(({ _id }) => _id)).toEqual(["post:board-b:2"]);
  });

  it("follows an in-flight refresh with the latest alias after the route changes", async () => {
    const oldAliasRead = deferred<ReturnType<typeof aliasResponse>>();
    jest.mocked(getBoardAlias)
      .mockResolvedValueOnce(aliasResponse("board-a"))
      .mockReturnValueOnce(oldAliasRead.promise)
      .mockResolvedValueOnce(aliasResponse("board-c", { aliasId: "monday" }));
    jest.mocked(getBoardPosts)
      .mockResolvedValueOnce(postsResponse("board-a", [post("1", "board-a")]))
      .mockResolvedValueOnce(postsResponse("board-c", [post("3", "board-c")], "monday"));

    const { result, rerender } = renderHook(
      ({ aliasId }: { aliasId: string }) => useBoardData(aliasId),
      { initialProps: { aliasId: "sunday" } },
    );
    await waitFor(() => expect(result.current.alias?.currentBoardId).toBe("board-a"));
    let refresh!: Promise<void>;
    act(() => { refresh = result.current.loadBoard(); });
    await waitFor(() => expect(getBoardAlias).toHaveBeenCalledTimes(2));

    rerender({ aliasId: "monday" });
    await act(async () => {
      oldAliasRead.resolve(aliasResponse("board-b"));
      await refresh;
    });

    await waitFor(() => expect(result.current.alias?.aliasId).toBe("monday"));
    expect(getBoardAlias).toHaveBeenNthCalledWith(3, "monday");
    expect(result.current.alias?.currentBoardId).toBe("board-c");
    await waitFor(() => expect(getBoardPosts).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.connectionStatus.status).toBe("connected"));
    expect(getBoardPosts).toHaveBeenNthCalledWith(2, "monday", { boardId: "board-c" });
    await waitFor(() => expect(result.current.posts.map(({ _id }) => _id)).toEqual(["post:board-c:3"]));
  });

  it("keeps simultaneous attendee posts and applies a later moderation snapshot after an older read", async () => {
    jest.mocked(getBoardAlias).mockResolvedValue(aliasResponse("board-a"));
    const initialPosts = [post("1", "board-a")];
    const delayedModerationRead = deferred<ReturnType<typeof postsResponse>>();
    jest.mocked(getBoardPosts)
      .mockResolvedValueOnce(postsResponse("board-a", initialPosts))
      .mockReturnValueOnce(delayedModerationRead.promise)
      .mockResolvedValueOnce(postsResponse("board-a", [
        post("1", "board-a", { hidden: true }),
        post("2", "board-a"),
        post("3", "board-a"),
      ]));

    const { result } = renderHook(() => useBoardData("sunday"));
    await waitFor(() => expect(result.current.posts).toHaveLength(1));
    let moderationRefresh!: Promise<void>;
    act(() => { moderationRefresh = result.current.loadPosts(); });
    await waitFor(() => expect(getBoardPosts).toHaveBeenCalledTimes(2));
    const simultaneousPostA = result.current.beginPostCreation();
    const simultaneousPostB = result.current.beginPostCreation();
    act(() => {
      result.current.reconcilePost(post("2", "board-a"), simultaneousPostA);
      result.current.reconcilePost(post("3", "board-a"), simultaneousPostB);
      void result.current.loadPosts();
    });
    expect(result.current.posts.map(({ id }) => id)).toEqual(["1", "2", "3"]);

    await act(async () => {
      delayedModerationRead.resolve(postsResponse("board-a", initialPosts));
      await moderationRefresh;
    });

    await waitFor(() => expect(getBoardPosts).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(result.current.posts.find(({ id }) => id === "1")?.hidden).toBe(true));
    expect(result.current.posts.map(({ id }) => id)).toEqual(["1", "2", "3"]);
  });
});
