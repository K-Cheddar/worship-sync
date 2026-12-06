import {
  getApiBasePath,
  isPackagedElectronRenderer,
} from "../utils/environment";
import {
  BoardDisplayItem,
  DBBoard,
  DBBoardAlias,
  DBBoardPost,
  RestreamMessage,
  RestreamSession,
} from "../types";
import { getHumanApiToken, loadHumanApiToken, getWorkstationToken } from "../utils/authStorage";
import { debugBoardSync } from "./boardSyncDebug";
import { getRecentHumanActivityHeaders } from "../api/auth";

type JsonRequestInit = Omit<RequestInit, "body"> & {
  body?: Record<string, unknown> | string;
};

const BOARD_REQUEST_TIMEOUT_MS = 15000;

export const createBoardRequestHeaders = async (
  path = "",
  initHeaders?: HeadersInit,
) => {
  const headers = new Headers(initHeaders ?? {});
  Object.entries(getRecentHumanActivityHeaders(path)).forEach(([name, value]) =>
    headers.set(name, value),
  );
  const workstationToken = getWorkstationToken();
  if (workstationToken) {
    headers.set("x-workstation-token", workstationToken);
  }
  if (isPackagedElectronRenderer()) {
    headers.set("x-worshipsync-client", "electron");
    const humanApiToken = await loadHumanApiToken() || getHumanApiToken();
    if (humanApiToken) headers.set("Authorization", `Bearer ${humanApiToken}`);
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
  `${getApiBasePath()}api/churches/${encodeURIComponent(
    churchId,
  )}/restream/connect?returnTo=${encodeURIComponent(returnTo)}`;

const fetchJson = async <T>(
  path: string,
  init?: JsonRequestInit,
): Promise<T> => {
  const headers = await createBoardRequestHeaders(path, init?.headers);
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
    response = await fetch(`${getApiBasePath()}${path}`, {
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

  if (!response.ok) {
    throw new Error(
      typeof data.error === "string" ? data.error : "Request failed.",
    );
  }

  return data as T;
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
    includeHidden?: boolean;
    viewerAuthorId?: string;
  } = {},
) => {
  const params = new URLSearchParams();
  if (options.boardId) params.set("boardId", options.boardId);
  if (options.includeHidden) params.set("includeHidden", "true");
  if (options.viewerAuthorId) {
    params.set("viewerAuthorId", options.viewerAuthorId);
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
  payload: { ownerCredential: string; text: string },
) =>
  fetchJson<{ post: DBBoardPost }>(
    `api/boards/${encodeURIComponent(aliasId)}/posts/${encodeURIComponent(postDocId)}`,
    {
      method: "PUT",
      body: payload,
    },
  );

export const deleteOwnBoardPost = (
  aliasId: string,
  postDocId: string,
  payload: { ownerCredential: string },
) =>
  fetchJson<{ ok: boolean; post?: DBBoardPost }>(
    `api/boards/${encodeURIComponent(aliasId)}/posts/${encodeURIComponent(postDocId)}`,
    {
      method: "DELETE",
      body: payload,
    },
  );

export const createBoardAlias = (payload: {
  aliasId: string;
  title: string;
  database: string;
}) =>
  fetchJson<BoardAliasResponse>("api/boards/admin/aliases", {
    method: "POST",
    body: payload,
  });

export const softResetBoardAlias = (aliasId: string) =>
  fetchJson<{ deletedCount: number }>(
    `api/boards/admin/aliases/${encodeURIComponent(aliasId)}/soft-reset`,
    { method: "POST" },
  );

export const hardResetBoardAlias = (aliasId: string, expectedCurrentBoardId?: string) =>
  fetchJson<BoardAliasResponse>(
    `api/boards/admin/aliases/${encodeURIComponent(aliasId)}/hard-reset`,
    {
      method: "POST",
      ...(expectedCurrentBoardId ? { body: { expectedCurrentBoardId } } : {}),
    },
  );

export const updateBoardAliasTitle = (aliasId: string, title: string) =>
  fetchJson<{ alias: DBBoardAlias }>(
    `api/boards/admin/aliases/${encodeURIComponent(aliasId)}/title`,
    {
      method: "POST",
      body: { title },
    },
  );

export const deleteBoardAlias = (aliasId: string) =>
  fetchJson<{ deletedAliasId: string }>(
    `api/boards/admin/aliases/${encodeURIComponent(aliasId)}`,
    {
      method: "DELETE",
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
) => {
  const startedAt = Date.now();
  if (field === "highlighted") {
    debugBoardSync("highlight-request-initiated", { postId, value });
  }

  return fetchJson<{ post: DBBoardPost }>(
    `api/boards/admin/posts/${encodeURIComponent(postId)}/${field}`,
    {
      method: "POST",
      body: value === undefined ? {} : { value },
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

export const updateBoardPostHidden = (postId: string, value?: boolean) =>
  updateBoardPostFlag(postId, "hidden", value);

export const updateBoardPostHighlighted = (postId: string, value?: boolean) =>
  updateBoardPostFlag(postId, "highlighted", value);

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
