const BOARD_POST_OWNER_CREDENTIAL_PATTERN = /^bpo_[A-Za-z0-9_-]{43}$/;
const MAX_BOARD_POST_OWNER_CREDENTIALS_PER_REQUEST = 100;
const MAX_BOARD_POST_OWNER_CREDENTIALS_BYTES = 24_000;

export const parseBoardPostOwnerCredentials = (value) => {
  let parsed = value;
  if (typeof value === "string") {
    if (value.length > MAX_BOARD_POST_OWNER_CREDENTIALS_BYTES) return new Map();
    try {
      parsed = JSON.parse(value);
    } catch {
      return new Map();
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return new Map();
  return new Map(Object.entries(parsed)
    .filter(([postDocId, credential]) =>
      postDocId.length > 0 &&
      postDocId.length <= 240 &&
      typeof credential === "string" &&
      BOARD_POST_OWNER_CREDENTIAL_PATTERN.test(credential))
    .slice(0, MAX_BOARD_POST_OWNER_CREDENTIALS_PER_REQUEST));
};

export const getVerifiedBoardPostOwnerIds = async ({
  aliasId,
  boardId,
  posts,
  ownerCredentials,
  verifyOwnerCredential,
}) => {
  const verifiedOwnerPostIds = new Set();
  await Promise.all((Array.isArray(posts) ? posts : []).map(async (post) => {
    if (!post?._id || post.deleted) return;
    const credential = ownerCredentials?.get(post._id);
    if (!credential) return;
    const valid = await verifyOwnerCredential({
      aliasId,
      boardId,
      postDocId: post._id,
      participantId: post.authorId,
      credential,
    });
    if (valid) verifiedOwnerPostIds.add(post._id);
  }));
  return verifiedOwnerPostIds;
};

export const filterBoardPostsForViewer = (posts, verifiedOwnerPostIds = new Set()) =>
  (Array.isArray(posts) ? posts : []).filter((post) =>
    !post.deleted && (!post.hidden || verifiedOwnerPostIds.has(post._id)));
