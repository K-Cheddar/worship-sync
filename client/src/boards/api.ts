import {
  getApiUrl,
  usesHumanBearerAuthentication,
} from "../utils/environment";
import { authenticatedApiFetchWithRecovery } from "../api/auth";
import {
  BoardDisplayItem,
  DBBoard,
  DBBoardAlias,
  DBBoardPost,
  RestreamMessage,
  RestreamSession,
} from "../types";
import { getHumanApiToken, getWorkstationToken } from "../utils/authStorage";
import { debugBoardSync } from "./boardSyncDebug";
import {
  getBoardPostOwnerCredential,
  getBoardPostOwnerCredentialsForBoard,
  removeBoardPostOwnerCredential,
} from "./boardPostOwnerCredentials";

type JsonRequestInit = Omit<RequestInit, "body"> & {
  body?: Record<string, unknown> | string;
};

const BOARD_REQUEST_TIMEOUT_MS = 15000;

export class BoardRequestError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "BoardRequestError";
    this.status = status;
  }
}

export type BoardCleanupErrorOutcome = "definitive-failure" | "pending" | "uncertain";

export class BoardCleanupError extends Error {
  outcome: BoardCleanupErrorOutcome;
  status?: number;
  details?: unknown;

  constructor(message: string, outcome: BoardCleanupErrorOutcome, status?: number, details?: unknown) {
    super(message);
    this.name = "BoardCleanupError";
    this.outcome = outcome;
    this.status = status;
    this.details = details;
  }
}

export type BoardMutationOutcome = "conflict" | "pending" | "unknown";

export class BoardMutationError extends Error {
  outcome: BoardMutationOutcome;
  status?: number;
  details?: unknown;

  constructor(message: string, outcome: BoardMutationOutcome, status?: number, details?: unknown) {
    super(message);
    this.name = "BoardMutationError";
    this.outcome = outcome;
    this.status = status;
    this.details = details;
  }
}

export type BoardCleanupResult<T> = {
  outcome: "complete";
  status: number;
  data: T;
};

export const createBoardRequestHeaders = (initHeaders?: HeadersInit) => {
  const headers = new Headers(initHeaders ?? {});
  const workstationToken = getWorkstationToken();
  if (workstationToken) {
    headers.set("x-workstation-token", workstationToken);
  }
  const humanApiToken = getHumanApiToken();
  if (usesHumanBearerAuthentication() && humanApiToken) {
    headers.set("Authorization", `Bearer ${humanApiToken}`);
  }
  return headers;
};

export type BoardAliasResponse = {
  alias: DBBoardAlias;
  board: DBBoard;
  /** Set on public GET alias for attendee / presentation headers. */
  churchLogoUrl?: string;
};

export type BoardPostsResponse = {
  aliasId: string;
  boardId: string;
  posts: DBBoardPost[];
};

export type BoardDisplayItemsResponse = {
  aliasId: string;
  items: BoardDisplayItem[];
};

export type RestreamSessionStatusResponse = {
  oauthConfigured: boolean;
  bestEffortOnly: boolean;
  session: RestreamSession;
};

export type RestreamMessagesResponse = {
  messages: RestreamMessage[];
};

export type RestreamConnectUrlResponse = {
  authorizeUrl: string;
  connectRequestId: string;
  connectRequestSecret: string;
  expiresAt: number;
  pollIntervalMs: number;
};

export type RestreamConnectStatusResponse = {
  status: "pending" | "completed" | "failed" | "expired";
  errorMessage: string;
  completedAt?: number;
  expiresAt?: number;
  accountLabel?: string;
};

export const buildRestreamConnectUrl = (
  churchId: string,
  returnTo = "/boards/controller",
): string =>
  getApiUrl(`api/churches/${encodeURIComponent(
    churchId,
  )}/restream/connect?returnTo=${encodeURIComponent(returnTo)}`);

const fetchResponseJson = async <T>(
  path: string,
  init?: JsonRequestInit,
): Promise<{ response: Response; data: T }> => {
  const headers = createBoardRequestHeaders(init?.headers);
  let body = init?.body as BodyInit | undefined;
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    BOARD_REQUEST_TIMEOUT_MS,
  );

  if (init?.body && typeof init.body !== "string") {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(init.body);
  }

  let response: Response;

  try {
    response = await authenticatedApiFetchWithRecovery(path, {
      ...init,
      credentials: "include",
      headers,
      body,
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timeoutId);
    if (
      error instanceof Error &&
      (error.name === "AbortError" || error.name === "TypeError")
    ) {
      throw new Error("Could not connect. Check the server and try again.");
    }
    throw error;
  }

  clearTimeout(timeoutId);

  const data = (await response.json().catch(() => ({}))) as {
    error?: string;
    [key: string]: unknown;
  };

  return { response, data: data as T };
};

const fetchJson = async <T>(path: string, init?: JsonRequestInit): Promise<T> => {
  const { response, data } = await fetchResponseJson<T>(path, init);
  const detail = data as { error?: unknown; outcome?: unknown; success?: unknown } | null;
  if (response.status === 207 && detail?.outcome !== "complete" && detail?.success !== true) {
    throw new Error(
      typeof detail?.error === "string"
        ? detail.error
        : "The board update is still being confirmed. Refresh the board before trying again.",
    );
  }
  if (!response.ok) {
    throw new BoardRequestError(
      typeof detail?.error === "string" ? detail.error : "Request failed.",
      response.status,
    );
  }
  return data;
};

const fetchBoardCleanup = async <T>(path: string, init: JsonRequestInit): Promise<BoardCleanupResult<T>> => {
  let response: Response;
  let data: T;
  try {
    ({ response, data } = await fetchResponseJson<T>(path, init));
  } catch (error) {
    throw new BoardCleanupError(
      error instanceof Error ? error.message : "Could not confirm the board cleanup result. Refresh the board and try again.",
      "uncertain",
    );
  }
  if (!response.ok) {
    const detail = data as { error?: unknown; errorMessage?: unknown; outcome?: unknown } | null;
    const message = typeof detail?.errorMessage === "string"
      ? detail.errorMessage
      : typeof detail?.error === "string"
        ? detail.error
        : "Could not complete the board cleanup.";
    throw new BoardCleanupError(
      message,
      detail?.outcome === "pending"
        ? "pending"
        : response.status >= 500 || detail?.outcome === "unknown"
          ? "uncertain"
          : "definitive-failure",
      response.status,
      data,
    );
  }
  const detail = data as { outcome?: unknown; error?: unknown } | null;
  if (detail?.outcome === "pending" || response.status === 207) {
    throw new BoardCleanupError(
      typeof detail?.error === "string" ? detail.error : "The board update is still being confirmed. Refresh shortly.",
      "pending",
      response.status,
      data,
    );
  }
  if (detail?.outcome === "conflict") {
    throw new BoardCleanupError(
      typeof detail.error === "string" ? detail.error : "The board changed. Review it before trying again.",
      "definitive-failure",
      response.status,
      data,
    );
  }
  return {
    outcome: "complete",
    status: response.status,
    data,
  };
};

export type BoardAliasesResponse = {
  aliases: DBBoardAlias[];
};

export const getBoardAliases = () =>
  fetchJson<BoardAliasesResponse>("api/boards/admin/aliases");

export const getBoardAlias = (aliasId: string) =>
  fetchJson<BoardAliasResponse>(`api/boards/${encodeURIComponent(aliasId)}`);

export const getBoardPosts = (
  aliasId: string,
  options: {
    boardId?: string;
    ownerCredentials?: Record<string, string>;
  } = {},
) => {
  const params = new URLSearchParams();
  if (options.boardId) params.set("boardId", options.boardId);
  const ownerCredentials = options.ownerCredentials || (options.boardId
    ? getBoardPostOwnerCredentialsForBoard({ aliasId, boardId: options.boardId })
    : {});
  if (Object.keys(ownerCredentials).length) {
    return fetchJson<BoardPostsResponse>(
      `api/boards/${encodeURIComponent(aliasId)}/posts/query`,
      {
        method: "POST",
        body: {
          ...(options.boardId ? { boardId: options.boardId } : {}),
          ownerCredentials,
        },
      },
    );
  }
  const suffix = params.toString();
  return fetchJson<BoardPostsResponse>(
    `api/boards/${encodeURIComponent(aliasId)}/posts${suffix ? `?${suffix}` : ""}`,
  );
};

export const getBoardDisplayItems = (aliasId: string) =>
  fetchJson<BoardDisplayItemsResponse>(
    `api/boards/${encodeURIComponent(aliasId)}/display-items`,
  );

export const createBoardPost = (
  aliasId: string,
  payload: { author: string; authorId: string; text: string; expectedBoardId?: string },
) =>
  fetchJson<{
    post: DBBoardPost;
    ownerCredential: string;
    ownerCredentialExpiresAt: number;
  }>(
    `api/boards/${encodeURIComponent(aliasId)}/posts`,
    {
      method: "POST",
      body: payload,
    },
  );

export const updateOwnBoardPost = (
  aliasId: string,
  postDocId: string,
  payload: { boardId: string; text: string },
) => {
  const ownerCredential = getBoardPostOwnerCredential({
    aliasId,
    postDocId,
    boardId: payload.boardId,
  });
  if (!ownerCredential) {
    throw new BoardRequestError("This post can only be changed from the device that submitted it.", 403);
  }
  return fetchJson<{ post: DBBoardPost }>(
    `api/boards/${encodeURIComponent(aliasId)}/posts/${encodeURIComponent(postDocId)}`,
    {
      method: "PUT",
      body: { ownerCredential, text: payload.text },
    },
  );
};

export const deleteOwnBoardPost = (
  aliasId: string,
  postDocId: string,
  payload: { boardId: string },
) => {
  const ownerCredential = getBoardPostOwnerCredential({
    aliasId,
    postDocId,
    boardId: payload.boardId,
  });
  if (!ownerCredential) {
    throw new BoardRequestError("This post can only be changed from the device that submitted it.", 403);
  }
  return fetchJson<{ ok: boolean; post?: DBBoardPost }>(
    `api/boards/${encodeURIComponent(aliasId)}/posts/${encodeURIComponent(postDocId)}`,
    {
      method: "DELETE",
      body: { ownerCredential },
    },
  ).then((result) => {
    removeBoardPostOwnerCredential(aliasId, postDocId);
    return result;
  });
};

export const createBoardAlias = (payload: {
  aliasId: string;
  title: string;
  database: string;
}) =>
  fetchJson<BoardAliasResponse>("api/boards/admin/aliases", {
    method: "POST",
    body: payload,
  });

export const softResetBoardAlias = (aliasId: string, expectedCurrentBoardId?: string) =>
  fetchBoardCleanup<{
    success?: boolean;
    deletedCount: number;
    failedCount?: number;
    failedDocumentIds?: string[];
    sessionChanged?: boolean;
  }>(
    `api/boards/admin/aliases/${encodeURIComponent(aliasId)}/soft-reset`,
    {
      method: "POST",
      ...(expectedCurrentBoardId ? { body: { expectedCurrentBoardId } } : {}),
    },
  );

export const hardResetBoardAlias = (aliasId: string, expectedCurrentBoardId?: string) =>
  (async () => {
    let response: Response;
    let data: BoardAliasResponse & { outcome?: string; error?: string; success?: boolean };
    try {
      ({ response, data } = await fetchResponseJson<BoardAliasResponse & {
        outcome?: string;
        error?: string;
        success?: boolean;
      }>(`api/boards/admin/aliases/${encodeURIComponent(aliasId)}/hard-reset`, {
        method: "POST",
        ...(expectedCurrentBoardId ? { body: { expectedCurrentBoardId } } : {}),
      }));
    } catch (error) {
      throw new BoardMutationError(
        "Could not confirm the new session. Refresh the board and review its current session before trying again.",
        "unknown",
      );
    }
    if (!response.ok) {
      throw new BoardMutationError(
        data.error || "Could not start a new discussion session.",
        data.outcome === "conflict" || response.status === 409 ? "conflict" : "unknown",
        response.status,
        data,
      );
    }
    if (data.outcome === "pending" || (response.status === 207 && data.success !== true)) {
      throw new BoardMutationError(
        data.error || "The new session is still being confirmed. Refresh the board before trying again.",
        "pending",
        response.status,
        data,
      );
    }
    return data;
  })();

export const updateBoardAliasTitle = (aliasId: string, title: string) =>
  fetchJson<{ alias: DBBoardAlias }>(
    `api/boards/admin/aliases/${encodeURIComponent(aliasId)}/title`,
    {
      method: "POST",
      body: { title },
    },
  );

export const deleteBoardAlias = (aliasId: string, expectedCurrentBoardId?: string) =>
  fetchBoardCleanup<{
    deletedAliasId?: string;
    deletedCount?: number;
    failedCount?: number;
    failedDocumentIds?: string[];
    registryReleasePending?: boolean;
    sessionChanged?: boolean;
    generationChanged?: boolean;
  }>(
    `api/boards/admin/aliases/${encodeURIComponent(aliasId)}`,
    {
      method: "DELETE",
      ...(expectedCurrentBoardId ? { body: { expectedCurrentBoardId } } : {}),
    },
  );

export const updateBoardPresentationFontScale = (
  aliasId: string,
  value: number,
) =>
  fetchJson<{ alias: DBBoardAlias }>(
    `api/boards/admin/aliases/${encodeURIComponent(aliasId)}/presentation-font-scale`,
    {
      method: "POST",
      body: { value },
    },
  );

const updateBoardPostFlag = (
  postId: string,
  field: "hidden" | "highlighted",
  value?: boolean,
  aliasId?: string,
) => {
  const startedAt = Date.now();
  if (field === "highlighted") {
    debugBoardSync("highlight-request-initiated", { postId, value });
  }

  return fetchJson<{ post: DBBoardPost }>(
    `api/boards/admin/posts/${encodeURIComponent(postId)}/${field}`,
    {
      method: "POST",
      body: {
        ...(value === undefined ? {} : { value }),
        ...(aliasId ? { aliasId } : {}),
      },
    },
  ).then(
    (response) => {
      if (field === "highlighted") {
        debugBoardSync("highlight-request-response", {
          postId,
          value,
          elapsedMs: Date.now() - startedAt,
        });
      }
      return response;
    },
    (error: unknown) => {
      if (field === "highlighted") {
        debugBoardSync("highlight-request-failed", {
          postId,
          value,
          elapsedMs: Date.now() - startedAt,
        });
      }
      throw error;
    },
  );
};

export const updateBoardPostHidden = (
  postId: string,
  value?: boolean,
  aliasId?: string,
) => updateBoardPostFlag(postId, "hidden", value, aliasId);

export const updateBoardPostHighlighted = (
  postId: string,
  value?: boolean,
  aliasId?: string,
) => updateBoardPostFlag(postId, "highlighted", value, aliasId);

export const getRestreamSessionStatus = (churchId: string) =>
  fetchJson<RestreamSessionStatusResponse>(
    `api/churches/${encodeURIComponent(churchId)}/restream/session`,
  );

export const getRestreamConnectAuthorizeUrl = (
  churchId: string,
  returnTo = "/boards/controller",
) =>
  fetchJson<RestreamConnectUrlResponse>(
    `api/churches/${encodeURIComponent(churchId)}/restream/connect-url?returnTo=${encodeURIComponent(returnTo)}`,
  );

export const getRestreamConnectStatus = (
  churchId: string,
  payload: { connectRequestId: string; connectRequestSecret: string },
) =>
  fetchJson<RestreamConnectStatusResponse>(
    `api/churches/${encodeURIComponent(churchId)}/restream/connect-status`,
    {
      method: "POST",
      body: payload,
    },
  );

export const getRestreamMessages = (churchId: string) =>
  fetchJson<RestreamMessagesResponse>(
    `api/churches/${encodeURIComponent(churchId)}/restream/messages`,
  );

const updateRestreamMessageFlag = (
  churchId: string,
  messageId: string,
  field: "hidden" | "highlighted",
  value?: boolean,
) =>
  fetchJson<{ message: RestreamMessage | null }>(
    `api/churches/${encodeURIComponent(churchId)}/restream/messages/${encodeURIComponent(messageId)}/${field}`,
    {
      method: "POST",
      body: value === undefined ? {} : { value },
    },
  );

export const updateRestreamMessageHidden = (
  churchId: string,
  messageId: string,
  value?: boolean,
) => updateRestreamMessageFlag(churchId, messageId, "hidden", value);

export const updateRestreamMessageHighlighted = (
  churchId: string,
  messageId: string,
  value?: boolean,
) => updateRestreamMessageFlag(churchId, messageId, "highlighted", value);

export const resetRestreamSession = (
  churchId: string,
  expectedSession?: {
    sessionId: string;
    startedAt?: number;
    lastEventAt?: number;
    messageCount: number;
  },
) =>
  fetchJson<RestreamSessionStatusResponse>(
    `api/churches/${encodeURIComponent(churchId)}/restream/session/reset`,
    {
      method: "POST",
      body: expectedSession ? { expectedSession } : {},
    },
  );

export const keepCurrentRestreamSession = (churchId: string) =>
  fetchJson<RestreamSessionStatusResponse>(
    `api/churches/${encodeURIComponent(churchId)}/restream/session/keep-current`,
    {
      method: "POST",
      body: {},
    },
  );

export const disconnectRestream = (churchId: string) =>
  fetchJson<{ success: boolean }>(
    `api/churches/${encodeURIComponent(churchId)}/restream/disconnect`,
    {
      method: "POST",
      body: {},
    },
  );

export type YouTubeStatusResponse = {
  oauthConfigured: boolean;
  enabled: boolean;
  connected: boolean;
  accountLabel: string;
  lastError: string;
};

export type YouTubeConnectUrlResponse = {
  authorizeUrl: string;
  connectRequestId: string;
  connectRequestSecret: string;
  expiresAt: number;
  pollIntervalMs: number;
};

export type YouTubeConnectStatusResponse = {
  status: "pending" | "completed" | "failed" | "expired";
  errorMessage: string;
  completedAt?: number;
  expiresAt?: number;
  accountLabel?: string;
};

export type YouTubeLiveChatSendResponse = {
  success: boolean;
  messageId: string;
  liveChatId: string;
  videoId: string;
  broadcastTitle: string;
  accountLabel: string;
};

export const getYouTubeStatus = (churchId: string) =>
  fetchJson<YouTubeStatusResponse>(
    `api/churches/${encodeURIComponent(churchId)}/youtube/status`,
  );

export const getYouTubeConnectAuthorizeUrl = (
  churchId: string,
  returnTo = "/account/integrations",
  options?: { desktop?: boolean },
) => {
  const params = new URLSearchParams({ returnTo });
  if (options?.desktop) {
    params.set("desktop", "1");
  }
  return fetchJson<YouTubeConnectUrlResponse>(
    `api/churches/${encodeURIComponent(churchId)}/youtube/connect-url?${params.toString()}`,
  );
};

export const getYouTubeConnectStatus = (
  churchId: string,
  payload: { connectRequestId: string; connectRequestSecret: string },
) =>
  fetchJson<YouTubeConnectStatusResponse>(
    `api/churches/${encodeURIComponent(churchId)}/youtube/connect-status`,
    {
      method: "POST",
      body: payload,
    },
  );

export const disconnectYouTube = (churchId: string) =>
  fetchJson<{ success: boolean }>(
    `api/churches/${encodeURIComponent(churchId)}/youtube/disconnect`,
    {
      method: "POST",
      body: {},
    },
  );

export const sendYouTubeLiveChatMessage = (
  churchId: string,
  payload: { messageText: string; videoId?: string; videoUrl?: string },
) =>
  fetchJson<YouTubeLiveChatSendResponse>(
    `api/churches/${encodeURIComponent(churchId)}/youtube/live-chat/messages`,
    {
      method: "POST",
      body: payload,
    },
  );
