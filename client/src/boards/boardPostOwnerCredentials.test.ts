import {
  getBoardPostOwnerCredential,
  removeBoardPostOwnerCredential,
  storeBoardPostOwnerCredential,
} from "./boardPostOwnerCredentials";

describe("board post owner credentials", () => {
  const input = {
    aliasId: "sunday",
    postDocId: "post:board-a:post-1",
    boardId: "board-a",
    credential: `bpo_${"a".repeat(43)}`,
    expiresAt: Date.now() + 60_000,
  };

  beforeEach(() => sessionStorage.clear());

  it("keeps the credential in this tab and binds it to the board session", () => {
    expect(storeBoardPostOwnerCredential(input)).toBe(true);
    expect(getBoardPostOwnerCredential(input)).toBe(input.credential);
    expect(getBoardPostOwnerCredential({ ...input, boardId: "board-b" })).toBe("");
    expect(getBoardPostOwnerCredential({ ...input, aliasId: "other-board" })).toBe("");
  });

  it("rejects expired credentials and removes their tab record", () => {
    storeBoardPostOwnerCredential(input);
    expect(getBoardPostOwnerCredential({ ...input, now: input.expiresAt })).toBe("");
    expect(sessionStorage.length).toBe(0);
  });

  it("removes credentials after a confirmed delete and rejects malformed tokens", () => {
    expect(storeBoardPostOwnerCredential({ ...input, credential: "participant-id" })).toBe(false);
    storeBoardPostOwnerCredential(input);
    removeBoardPostOwnerCredential(input.aliasId, input.postDocId);
    expect(getBoardPostOwnerCredential(input)).toBe("");
  });
});
