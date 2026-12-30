import {
  getBoardPostOwnerCredential,
  getBoardPostOwnerCredentialsForBoard,
  removeBoardPostOwnerCredential,
  storeBoardPostOwnerCredential,
} from "./boardPostOwnerCredentials";

describe("board post owner credentials", () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it("stores credentials by alias, post, and board session", () => {
    const credential = `bpo_${"a".repeat(43)}`;
    expect(storeBoardPostOwnerCredential({
      aliasId: "sunday",
      postDocId: "post:board-a:one",
      boardId: "board-a",
      credential,
      expiresAt: Date.now() + 60_000,
    })).toBe(true);

    expect(getBoardPostOwnerCredential({
      aliasId: "sunday",
      postDocId: "post:board-a:one",
      boardId: "board-a",
    })).toBe(credential);
    expect(getBoardPostOwnerCredential({
      aliasId: "sunday",
      postDocId: "post:board-a:one",
      boardId: "board-b",
    })).toBe("");
    expect(getBoardPostOwnerCredentialsForBoard({
      aliasId: "sunday",
      boardId: "board-a",
    })).toEqual({ "post:board-a:one": credential });
    expect(getBoardPostOwnerCredentialsForBoard({
      aliasId: "other-board",
      boardId: "board-a",
    })).toEqual({});
  });

  it("rejects expired or malformed credentials and removes them after delete", () => {
    const key = "worshipsync_board_post_owner:sunday:expired";
    sessionStorage.setItem(key, JSON.stringify({
      boardId: "board-a",
      credential: `bpo_${"b".repeat(43)}`,
      expiresAt: Date.now() - 1,
    }));
    expect(getBoardPostOwnerCredential({
      aliasId: "sunday",
      postDocId: "expired",
      boardId: "board-a",
    })).toBe("");
    expect(sessionStorage.getItem(key)).toBeNull();

    storeBoardPostOwnerCredential({
      aliasId: "sunday",
      postDocId: "post-2",
      boardId: "board-a",
      credential: `bpo_${"c".repeat(43)}`,
      expiresAt: Date.now() + 60_000,
    });
    removeBoardPostOwnerCredential("sunday", "post-2");
    expect(getBoardPostOwnerCredential({
      aliasId: "sunday",
      postDocId: "post-2",
      boardId: "board-a",
    })).toBe("");
  });

  it("uses valid in-memory credentials for individual and board reads when sessionStorage throws", () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(window, "sessionStorage");
    const credential = `bpo_${"d".repeat(43)}`;
    Object.defineProperty(window, "sessionStorage", {
      configurable: true,
      get: () => { throw new Error("Storage is unavailable"); },
    });

    try {
      expect(storeBoardPostOwnerCredential({
        aliasId: "volatile-board",
        postDocId: "post:board-a:one",
        boardId: "board-a",
        credential,
        expiresAt: Date.now() + 60_000,
      })).toBe(true);

      expect(getBoardPostOwnerCredential({
        aliasId: "volatile-board",
        postDocId: "post:board-a:one",
        boardId: "board-a",
      })).toBe(credential);
      expect(getBoardPostOwnerCredentialsForBoard({
        aliasId: "volatile-board",
        boardId: "board-a",
      })).toEqual({ "post:board-a:one": credential });
      expect(getBoardPostOwnerCredentialsForBoard({
        aliasId: "another-board",
        boardId: "board-a",
      })).toEqual({});
      expect(getBoardPostOwnerCredentialsForBoard({
        aliasId: "volatile-board",
        boardId: "board-b",
      })).toEqual({});
      expect(getBoardPostOwnerCredentialsForBoard({
        aliasId: "volatile-board",
        boardId: "board-a",
        now: Date.now() + 60_001,
      })).toEqual({});
      expect(getBoardPostOwnerCredential({
        aliasId: "volatile-board",
        postDocId: "post:board-a:one",
        boardId: "board-a",
      })).toBe("");
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(window, "sessionStorage", originalDescriptor);
      } else {
        Reflect.deleteProperty(window, "sessionStorage");
      }
    }
  });
});
