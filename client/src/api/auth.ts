import {
  getApiUrl,
  isPackagedElectronRenderer,
  usesHumanBearerAuthentication,
} from "../utils/environment";
import type {
  VolunteerAvailabilityRead,
  VolunteerAvailabilityReadOptions,
  VolunteerAvailabilityRequest,
  VolunteerAvailabilitySaveResult,
  VolunteerBulkResult,
  VolunteerSchedulingPreferencesSave,
  VolunteerSchedulingPreferences,
  MyScheduleMember,
} from "../pages/myScheduleOperations";
import {
  getCsrfToken,
  getHumanApiToken,
  getWorkstationToken,
  getDisplayToken,
} from "../utils/authStorage";
import {
  getAuthenticatedSessionOwner,
  getAuthenticatedSessionGeneration,
  isAuthenticatedSessionExpected,
  notifyAuthError,
  requestAuthRecovery,
} from "./authErrorBus";
import { logAuthDiagnostic } from "../utils/authDiagnostics";
import type { ChurchIntegrations } from "../types/integrations";
import type {
  ServicePlan,
  ServicePlanPayload,
  ServicePlanSummary,
  ServicePlanTemplate,
  ServicePlanTemplatePayload,
  ServicePlanMicrophone,
  ServicePlanMicrophoneAudience,
  ServiceEquipment,
  ServicePlanParticipantOverlayProjection,
} from "../types/servicePlan";
import type { ServicePlanningTeamAssignment } from "../types/servicePlanningImport";
import type {
  ControllerAccess,
  AuthBootstrap,
  ChurchBranding,
  ChurchStorageQuotaUsage,
  ChurchInviteRow,
  ChurchMemberRow,
  CurrentServiceWorkspaceConfig,
  CurrentServiceWorkspaceSectionPatch,
  EmailCodeChallengeFields,
  MemberNotifications,
  NotificationIntent,
  ReplacementCandidateCommunicationEligibility,
  NotificationIntentType,
  NotificationIntentStatus,
  SmsDeliveryAttemptStatus,
  NotificationBatch,
  ScheduleInitialSmsRecipient,
  ScheduleInitialSmsBatchHistoryEntry,
  MemberPermissions,
  NotificationCategory,
  NotificationPreference,
  DesktopAuthCompleteResponse,
  DesktopAuthProvider,
  DesktopAuthStartResponse,
  DesktopAuthStatusResponse,
  DevicePairingKind,
  DevicePairingRequestPreview,
  DevicePairingRequestStartResponse,
  DevicePairingRequestStatusResponse,
  DisplayDeviceClient,
  PairingClient,
  RedeemDisplayPairingResponse,
  RedeemWorkstationPairingResponse,
  TeamRecord,
  TeamPosition,
  TeamQualificationArea,
  TeamQualificationLevel,
  TeamRole,
  TeamIntakeForm,
  TeamAvailabilityManagementData,
  TeamIntakePreview,
  TeamIntakeRecipient,
  SmsDeliveryAttempt,
  SmsMemberEligibility,
  SmsMemberEligibilityStatus,
  TeamIntakeSubmission,
  TeamRosterMember,
  TeamRosterCandidate,
  TeamMemberQualification,
  TeamSchedule,
  TeamScheduleAssignments,
  TeamScheduleCellAssignment,
  TeamScheduleChangeDetail,
  TeamScheduleChangeProposal,
  TeamScheduleChangeBlocked,
  TeamScheduleChangeAddressed,
  TeamScheduleChangePreparedReview,
  TeamScheduleChangeSummary,
  TeamScheduleGuest,
  TeamSchedulePublicSnapshot,
  TeamScheduleShadowKind,
  SchedulingAutomationSettings,
  PublishedScheduleNotificationStatus,
  TeamSchedulePublicationOutcome,
  SchedulingCycleAction,
  SchedulingCycleRecord,
  SchedulingEffectiveSettings,
  SchedulingSettingsRecord,
  TeamsBootstrap,
  PortableDataType,
  PortableImportRow,
  PortableImportResolution,
  PortablePositionAction,
  PortableTeamAction,
  TrustedHumanDeviceListItem,
  WorkstationDeviceClient,
} from "./authTypes";
import type { SongAudio } from "../types";
import type { ChurchResource } from "../types/churchResource";
import type { PublicServiceFlowSnapshot } from "../services/serviceFlowTypes";
import type { ExternalResourceResolution } from "./externalResource";

export type { TeamRosterCandidate };

export type RichLinkPreview = {
  provider: "youtube" | "spotify";
  kind:
    | "video"
    | "track"
    | "album"
    | "artist"
    | "playlist"
    | "show"
    | "episode"
    | "audiobook"
    | "unknown";
  resourceId: string;
  title: string;
  creator?: string;
  thumbnailUrl?: string;
  thumbnailWidth?: number;
  thumbnailHeight?: number;
  canonicalUrl: string;
  embedUrl: string;
  embedWidth?: number;
  embedHeight?: number;
  supportsSegments: boolean;
};

export type YouTubeSearchResult = {
  videoId: string;
  title: string;
  channelName: string;
  thumbnail: string;
  description: string;
  publishedAt?: string;
  durationSeconds?: number;
  embeddable?: boolean;
  watchUrl: string;
};

export type { AuthBootstrap, ChurchStatus, SessionKind } from "./authTypes";

export class AuthApiError extends Error {
  status?: number;
  code?: string;
  isReachabilityError: boolean;
  details?: unknown;

  constructor(
    message: string,
    options: {
      status?: number;
      code?: string;
      isReachabilityError?: boolean;
      details?: unknown;
    } = {},
  ) {
    super(message);
    this.name = "AuthApiError";
    this.status = options.status;
    this.code = options.code;
    this.isReachabilityError = Boolean(options.isReachabilityError);
    this.details = options.details;
  }
}

type JsonBody = Record<string, unknown>;
type ApiFetchConfig = {
  authRecovery?: boolean;
  notifyAuthError?: boolean;
};

const readJsonResponse = async <T>(response: Response) => {
  try {
    return (await response.json()) as T & {
      errorMessage?: string;
      error?: string;
      code?: string;
    };
  } catch {
    throw new AuthApiError("Received an invalid server response.", {
      status: response.status,
      isReachabilityError: true,
    });
  }
};

/** Adds the credentials shared by authenticated WorshipSync API requests. */
export const authenticatedApiFetch = (
  path: string,
  options: RequestInit = {},
  extraHeaders?: Record<string, string>,
) => {
  const workstationToken = getWorkstationToken();
  const humanToken = getHumanApiToken();
  const csrfToken = getCsrfToken();
  const headers: Record<string, string> = {};
  const setHeader = (name: string, value: string) => {
    const existingName = Object.keys(headers).find(
      (headerName) => headerName.toLowerCase() === name.toLowerCase(),
    );
    headers[existingName || name] = value;
  };
  const mergeHeaders = (source?: HeadersInit) => {
    if (source && !Array.isArray(source) && !(source instanceof Headers)) {
      Object.entries(source).forEach(([name, value]) => setHeader(name, value));
      return;
    }
    new Headers(source).forEach((value, name) => setHeader(name, value));
  };
  setHeader("Content-Type", "application/json");
  mergeHeaders(options.headers);
  mergeHeaders(extraHeaders);
  if (usesHumanBearerAuthentication() && humanToken) {
    setHeader("Authorization", `Bearer ${humanToken}`);
  }
  if (workstationToken) setHeader("x-workstation-token", workstationToken);
  if ((options.method || "GET").toUpperCase() !== "GET" && csrfToken) {
    setHeader("x-csrf-token", csrfToken);
  }

  return fetch(getApiUrl(path), {
    credentials: "include",
    ...options,
    headers,
  });
};

/** Retry a direct authenticated API request after refreshing a native bearer. */
export const authenticatedApiFetchWithRecovery = async (
  path: string,
  options: RequestInit = {},
  extraHeaders?: Record<string, string>,
): Promise<Response> => {
  const sessionOwner = getAuthenticatedSessionOwner();
  const sessionGeneration = getAuthenticatedSessionGeneration();
  const response = await authenticatedApiFetch(path, options, extraHeaders);
  if (
    response.status !== 401 ||
    !usesHumanBearerAuthentication() ||
    !isAuthenticatedSessionExpected() ||
    getAuthenticatedSessionGeneration() !== sessionGeneration
  ) {
    return response;
  }
  if (!(await requestAuthRecovery(sessionOwner, sessionGeneration))) return response;
  if (
    getAuthenticatedSessionOwner() !== sessionOwner ||
    getAuthenticatedSessionGeneration() !== sessionGeneration
  ) return response;
  return authenticatedApiFetch(path, options, extraHeaders);
};

const performApiRequest = async <T>(
  path: string,
  options: RequestInit = {},
  extraHeaders?: Record<string, string>,
) => {
  try {
    const response = await authenticatedApiFetch(path, options, extraHeaders);
    return { response, data: await readJsonResponse<T>(response) };
  } catch (error) {
    if (error instanceof AuthApiError) throw error;
    throw new AuthApiError("Could not reach the server.", {
      isReachabilityError: true,
    });
  }
};

type SessionVerification = "authenticated" | "unauthenticated" | "unknown";

/** A final endpoint 401 is not proof that the current app session is gone. */
const verifyCurrentAppSession = async (): Promise<SessionVerification> => {
  try {
    const { response, data } = await performApiRequest<AuthBootstrap>(
      "api/auth/me",
      { method: "GET" },
    );
    if (!response.ok) return "unknown";
    return data.authenticated ? "authenticated" : "unauthenticated";
  } catch {
    // Network/server uncertainty must not be presented as a sign-in failure.
    return "unknown";
  }
};

export const apiFetch = async <T>(
  path: string,
  options: RequestInit = {},
  extraHeaders?: Record<string, string>,
  config: ApiFetchConfig = {},
) => {
  const sessionOwner = getAuthenticatedSessionOwner();
  const sessionGeneration = getAuthenticatedSessionGeneration();
  const authenticatedSessionExpected = isAuthenticatedSessionExpected();
  const runFetch = () => performApiRequest<T>(path, options, extraHeaders);

  let { response, data } = await runFetch();

  let recoveryAttempted = false;
  let recoverySucceeded = false;
  let sessionVerification: SessionVerification | "not_attempted" =
    "not_attempted";
  if (
    !response.ok &&
    response.status === 401 &&
    config.authRecovery !== false &&
    authenticatedSessionExpected &&
    getAuthenticatedSessionGeneration() === sessionGeneration
  ) {
    recoveryAttempted = true;
    recoverySucceeded = await requestAuthRecovery(sessionOwner, sessionGeneration);
    if (
      recoverySucceeded &&
      getAuthenticatedSessionOwner() === sessionOwner &&
      getAuthenticatedSessionGeneration() === sessionGeneration
    ) {
      ({ response, data } = await runFetch());
    } else {
      recoverySucceeded = false;
    }
  }

  const method = String(options.method || "GET").toUpperCase();
  const isMutatingRequest = method !== "GET";
  const hasWorkstationToken = Boolean(getWorkstationToken());
  const csrfRecoveryContext = {
    path: path.split("?")[0],
    method,
    sessionKind: hasWorkstationToken
      ? "workstation"
      : getHumanApiToken()
        ? "human"
        : "unknown",
    hasWorkstationToken,
  };
  if (
    !response.ok &&
    response.status === 403 &&
    data?.code === "AUTH_CSRF_MISMATCH" &&
    isMutatingRequest &&
    config.authRecovery !== false &&
    authenticatedSessionExpected &&
    getAuthenticatedSessionGeneration() === sessionGeneration
  ) {
    logAuthDiagnostic("warn", "auth_api_csrf_recovery_attempted", {
      ...csrfRecoveryContext,
    });
    const recovered = await requestAuthRecovery(sessionOwner, sessionGeneration);
    if (
      recovered &&
      getAuthenticatedSessionOwner() === sessionOwner &&
      getAuthenticatedSessionGeneration() === sessionGeneration
    ) {
      try {
        ({ response, data } = await runFetch());
      } catch (error) {
        logAuthDiagnostic("error", "auth_api_csrf_recovery_failed", {
          ...csrfRecoveryContext,
          reason: "retry_request_failed",
        });
        throw error;
      }
      if (response.ok) {
        logAuthDiagnostic("debug", "auth_api_csrf_recovery_succeeded", {
          ...csrfRecoveryContext,
        });
      } else {
        logAuthDiagnostic("error", "auth_api_csrf_recovery_failed", {
          ...csrfRecoveryContext,
          reason:
            response.status === 403 && data?.code === "AUTH_CSRF_MISMATCH"
              ? "csrf_mismatch_after_retry"
              : "retry_request_rejected",
          retryStatus: response.status,
        });
      }
    } else {
      logAuthDiagnostic("error", "auth_api_csrf_recovery_failed", {
        ...csrfRecoveryContext,
        reason: "auth_recovery_failed",
      });
    }
  }

  if (
    !response.ok &&
    response.status === 401 &&
    config.notifyAuthError !== false &&
    authenticatedSessionExpected &&
    getAuthenticatedSessionOwner() === sessionOwner &&
    getAuthenticatedSessionGeneration() === sessionGeneration
  ) {
    sessionVerification = await verifyCurrentAppSession();
  }

  if (!response.ok) {
    if (response.status === 401 && config.notifyAuthError !== false) {
      const promptConfirmed =
        isAuthenticatedSessionExpected() &&
        getAuthenticatedSessionOwner() === sessionOwner &&
        getAuthenticatedSessionGeneration() === sessionGeneration &&
        sessionVerification === "unauthenticated";
      logAuthDiagnostic(
        promptConfirmed ? "error" : "warn",
        promptConfirmed
          ? "auth_api_unauthorized"
          : "auth_api_unauthorized_prompt_suppressed",
        {
          path,
          recoveryAttempted,
          recoverySucceeded,
          sessionVerification,
          authenticatedSessionExpected,
          authenticatedSessionExpectedNow: isAuthenticatedSessionExpected(),
          responseMessage: data?.errorMessage || data?.error || "",
          hasWorkstationToken: Boolean(getWorkstationToken()),
          hasDisplayToken: Boolean(getDisplayToken()),
          hasHumanApiToken: Boolean(getHumanApiToken()),
        },
      );
      if (promptConfirmed) notifyAuthError();
    }
    throw new AuthApiError(
      data?.errorMessage || data?.error || "Request failed",
      {
        status: response.status,
        code: data?.code,
        details: data,
      },
    );
  }

  return data;
};

const apiFetchWithoutAuthRecovery = async <T>(
  path: string,
  options: RequestInit = {},
  config: Pick<ApiFetchConfig, "notifyAuthError"> = {},
) =>
  apiFetch<T>(path, options, undefined, {
    authRecovery: false,
    ...config,
  });

type SongAudioUploadIntent = {
  audio: Pick<
    SongAudio,
    "id" | "key" | "fileName" | "contentType" | "sizeBytes"
  >;
  uploadUrl: string;
  expiresAt: string;
};

const songAudioPath = (churchId: string, songId: string) =>
  `api/churches/${encodeURIComponent(churchId)}/song-audio/${encodeURIComponent(songId)}`;

export const getRichLinkPreview = async (url: string) => {
  const result = await apiFetch<{ preview: RichLinkPreview }>(
    `api/link-previews?${new URLSearchParams({ url }).toString()}`,
  );
  return result.preview;
};

export const getExternalResourceResolution = async (url: string) => {
  const result = await apiFetch<{ resource: ExternalResourceResolution }>(
    `api/resources/resolve?${new URLSearchParams({ url }).toString()}`,
  );
  return result.resource;
};

export const searchYouTubeVideos = async ({
  title,
  artist,
  album,
  query,
  forceRefresh = false,
}: {
  title?: string;
  artist?: string;
  album?: string;
  query?: string;
  forceRefresh?: boolean;
}) => {
  const params = new URLSearchParams();
  if (title?.trim()) params.set("title", title.trim());
  if (artist?.trim()) params.set("artist", artist.trim());
  if (album?.trim()) params.set("album", album.trim());
  if (query?.trim()) params.set("query", query.trim());
  if (forceRefresh) params.set("refresh", "true");
  return apiFetch<{
    query: string;
    results: YouTubeSearchResult[];
    cached: boolean;
  }>(`api/youtube/search?${params.toString()}`);
};

const uploadSongAudioFromPackagedElectron = async ({
  churchId,
  songId,
  file,
  contentType,
  previousAudio,
}: {
  churchId: string;
  songId: string;
  file: File;
  contentType: string;
  previousAudio?: SongAudio;
}): Promise<SongAudio> => {
  const uploadId = globalThis.crypto.randomUUID();
  const request = {
    method: "POST",
    headers: {
      "Content-Type": contentType,
      "x-song-audio-upload-id": uploadId,
      ...(previousAudio
        ? {
            "x-song-audio-id": previousAudio.id,
            "x-song-audio-key": previousAudio.key,
          }
        : {}),
    },
    body: file,
  } satisfies RequestInit;
  const path = `${songAudioPath(churchId, songId)}/upload-from-app?${new URLSearchParams({ fileName: file.name }).toString()}`;
  let response: Response | undefined;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      response = await authenticatedApiFetch(path, request);
      if (response.ok || response.status < 500 || attempt === 1) break;
    } catch {
      if (attempt === 1) {
        throw new AuthApiError(
          "Could not upload the MP3. Check the connection and try again.",
          { isReachabilityError: true },
        );
      }
    }
  }
  if (!response) {
    throw new AuthApiError(
      "Could not upload the MP3. Check the connection and try again.",
      {
        isReachabilityError: true,
      },
    );
  }

  const data = (await response.json().catch(() => ({}))) as {
    audio?: SongAudio;
    error?: string;
  };
  if (!response.ok || !data.audio) {
    throw new AuthApiError(
      data.error || "The MP3 upload was not accepted. Try again.",
      {
        status: response.status,
      },
    );
  }
  return data.audio;
};

/** Uploads directly to private R2 storage, then verifies it through the API. */
export const uploadSongAudio = async ({
  churchId,
  songId,
  file,
  previousAudio,
}: {
  churchId: string;
  songId: string;
  file: File;
  previousAudio?: SongAudio;
}): Promise<SongAudio> => {
  const contentType = file.type || "audio/mpeg";
  if (isPackagedElectronRenderer()) {
    return uploadSongAudioFromPackagedElectron({
      churchId,
      songId,
      file,
      contentType,
      previousAudio,
    });
  }
  const intent = await apiFetch<SongAudioUploadIntent>(
    `${songAudioPath(churchId, songId)}/upload`,
    {
      method: "POST",
      body: JSON.stringify({
        fileName: file.name,
        contentType,
        sizeBytes: file.size,
      }),
    },
  );

  let uploadResponse: Response;
  try {
    uploadResponse = await fetch(intent.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": intent.audio.contentType },
      body: file,
    });
  } catch {
    throw new AuthApiError(
      "Could not upload the MP3. Check the connection and try again.",
      {
        isReachabilityError: true,
      },
    );
  }

  if (!uploadResponse.ok) {
    throw new AuthApiError("The MP3 upload was not accepted. Try again.", {
      status: uploadResponse.status,
    });
  }

  const completed = await apiFetch<{ audio: SongAudio }>(
    `${songAudioPath(churchId, songId)}/complete`,
    {
      method: "POST",
      body: JSON.stringify({ audio: intent.audio, previousAudio }),
    },
  );
  return completed.audio;
};

export const getSongAudioUrl = async ({
  churchId,
  songId,
  audio,
  disposition,
}: {
  churchId: string;
  songId: string;
  audio: SongAudio;
  disposition: "inline" | "attachment";
}) => {
  const query = new URLSearchParams({
    key: audio.key,
    fileName: audio.fileName,
    disposition,
  });
  return apiFetch<{ url: string; expiresAt: string }>(
    `${songAudioPath(churchId, songId)}/${encodeURIComponent(audio.id)}/url?${query.toString()}`,
  );
};

export const deleteSongAudio = async ({
  churchId,
  songId,
  audio,
}: {
  churchId: string;
  songId: string;
  audio: SongAudio;
}) =>
  apiFetch<{ success: true }>(
    `${songAudioPath(churchId, songId)}/${encodeURIComponent(audio.id)}`,
    {
      method: "DELETE",
      body: JSON.stringify({ key: audio.key }),
    },
  );

export const deleteSongAudioWithRetry = async (
  args: Parameters<typeof deleteSongAudio>[0],
) => {
  try {
    return await deleteSongAudio(args);
  } catch (error) {
    if (error instanceof AuthApiError && error.status === 404) {
      return { success: true as const };
    }
    const canRetry =
      !(error instanceof AuthApiError) ||
      error.isReachabilityError ||
      !error.status ||
      error.status === 429 ||
      error.status >= 500;
    if (!canRetry) throw error;
    return deleteSongAudio(args);
  }
};

type ChurchResourceUploadIntent = {
  resourceUpload: {
    id: string;
    key: string;
    fileName: string;
    contentType: string;
    sizeBytes: number;
    kind: ChurchResource["kind"];
  };
  uploadUrl: string;
  expiresAt: string;
};

export type ChurchResourceUploadInput = {
  churchId: string;
  file: File;
  name?: string;
  description?: string;
  onProgress?: (progress: number) => void;
};

const churchResourcesPath = (churchId: string) =>
  `api/churches/${encodeURIComponent(churchId)}/resources`;

const uploadChurchResourceFromPackagedElectron = async ({
  churchId,
  file,
  name,
  description,
}: {
  churchId: string;
  file: File;
  name?: string;
  description?: string;
}): Promise<ChurchResource> => {
  let response: Response;
  try {
    response = await authenticatedApiFetch(
      `${churchResourcesPath(churchId)}/upload-from-app?${new URLSearchParams({ fileName: file.name }).toString()}`,
      {
        method: "POST",
        headers: {
          "Content-Type": file.type || "application/octet-stream",
          ...(name?.trim() ? { "x-resource-name": name.trim() } : {}),
          ...(description?.trim()
            ? { "x-resource-description": description.trim() }
            : {}),
        },
        body: file,
      },
    );
  } catch {
    throw new AuthApiError(
      "Could not upload this file. Check the connection and try again.",
      { isReachabilityError: true },
    );
  }
  const data = (await response.json().catch(() => ({}))) as {
    resource?: ChurchResource;
    error?: string;
    errorMessage?: string;
  };
  if (!response.ok || !data.resource) {
    throw new AuthApiError(
      data.errorMessage ||
        data.error ||
        "The file upload was not accepted. Try again.",
      { status: response.status },
    );
  }
  return data.resource;
};

export const listChurchResources = async (churchId: string) =>
  apiFetch<{ success: boolean; resources: ChurchResource[] }>(
    churchResourcesPath(churchId),
  );

export const getChurchStorageQuota = async (churchId: string) =>
  apiFetch<{ success: boolean; quotas: ChurchStorageQuotaUsage }>(
    `api/churches/${encodeURIComponent(churchId)}/storage-quota`,
  );

export const getChurchResource = async (churchId: string, resourceId: string) =>
  apiFetch<{ success: boolean; resource: ChurchResource }>(
    `${churchResourcesPath(churchId)}/${encodeURIComponent(resourceId)}`,
  );

export const createExternalChurchResource = async ({
  churchId,
  url,
  name,
  description,
}: {
  churchId: string;
  url: string;
  name?: string;
  description?: string;
}): Promise<ChurchResource> => {
  const result = await apiFetch<{ success: boolean; resource: ChurchResource }>(
    `${churchResourcesPath(churchId)}/external`,
    { method: "POST", body: JSON.stringify({ url, name, description }) },
  );
  return result.resource;
};

export const uploadChurchResource = async ({
  churchId,
  file,
  name,
  description,
  onProgress,
}: ChurchResourceUploadInput): Promise<ChurchResource> => {
  if (isPackagedElectronRenderer()) {
    return uploadChurchResourceFromPackagedElectron({
      churchId,
      file,
      name,
      description,
    });
  }
  const intent = await apiFetch<ChurchResourceUploadIntent>(
    `${churchResourcesPath(churchId)}/upload`,
    {
      method: "POST",
      body: JSON.stringify({
        fileName: file.name,
        contentType: file.type || "application/octet-stream",
        sizeBytes: file.size,
      }),
    },
  );
  await new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("PUT", intent.uploadUrl);
    request.setRequestHeader("Content-Type", intent.resourceUpload.contentType);
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable)
        onProgress?.((event.loaded / event.total) * 100);
    });
    request.addEventListener("load", () => {
      if (request.status >= 200 && request.status < 300) {
        onProgress?.(100);
        resolve();
        return;
      }
      reject(
        new AuthApiError("The file upload was not accepted. Try again.", {
          status: request.status,
        }),
      );
    });
    request.addEventListener("error", () =>
      reject(
        new AuthApiError(
          "Could not upload this file. Check the connection and try again.",
          { isReachabilityError: true },
        ),
      ),
    );
    request.addEventListener("abort", () =>
      reject(new AuthApiError("The file upload was cancelled.")),
    );
    request.send(file);
  });
  const completed = await apiFetch<{
    success: boolean;
    resource: ChurchResource;
  }>(
    `${churchResourcesPath(churchId)}/${encodeURIComponent(intent.resourceUpload.id)}/complete`,
    {
      method: "POST",
      body: JSON.stringify({
        resourceUpload: intent.resourceUpload,
        name: name?.trim() || file.name,
        description: description?.trim() || undefined,
      }),
    },
  );
  return completed.resource;
};

export const getChurchResourceUrl = async ({
  churchId,
  resourceId,
  disposition = "inline",
}: {
  churchId: string;
  resourceId: string;
  disposition?: "inline" | "attachment";
}) =>
  apiFetch<{ url: string; expiresAt: string }>(
    `${churchResourcesPath(churchId)}/${encodeURIComponent(resourceId)}/url?${new URLSearchParams({ disposition }).toString()}`,
  );

export const updateChurchResource = async ({
  churchId,
  resourceId,
  name,
  description,
  tags,
}: {
  churchId: string;
  resourceId: string;
  name: string;
  description?: string;
  tags?: string[];
}) =>
  apiFetch<{ success: boolean; resource: ChurchResource }>(
    `${churchResourcesPath(churchId)}/${encodeURIComponent(resourceId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ name, description, tags }),
    },
  );

export const deleteChurchResource = async ({
  churchId,
  resourceId,
}: {
  churchId: string;
  resourceId: string;
}) =>
  apiFetch<{ success: true }>(
    `${churchResourcesPath(churchId)}/${encodeURIComponent(resourceId)}`,
    { method: "DELETE", body: JSON.stringify({}) },
  );

export const getAuthBootstrap = async ({
  workstationToken,
  displayToken,
  authRecovery = true,
}: {
  workstationToken?: string;
  displayToken?: string;
  authRecovery?: boolean;
}) =>
  apiFetch<AuthBootstrap>(
    "api/auth/me",
    { method: "GET" },
    {
      ...(workstationToken ? { "x-workstation-token": workstationToken } : {}),
      ...(displayToken ? { "x-display-token": displayToken } : {}),
    },
    { authRecovery, notifyAuthError: authRecovery },
  );

export const createHumanSession = async (
  body: JsonBody,
  config: Pick<ApiFetchConfig, "notifyAuthError"> = {},
) =>
  apiFetchWithoutAuthRecovery<
    {
      success: boolean;
      bootstrap?: AuthBootstrap;
      humanApiToken?: string;
    } & EmailCodeChallengeFields
  >(
    "api/auth/session",
    {
      method: "POST",
      body: JSON.stringify(body),
    },
    config,
  );

export const startDesktopAuth = async (body: {
  provider: DesktopAuthProvider;
  clientType?: "electron" | "capacitor";
  clientPlatform?: "android" | "ios" | null;
  deviceId: string;
  userAgent: string;
  platform: string;
  deviceLabel?: string;
  requestedPath?: string;
}) =>
  apiFetch<DesktopAuthStartResponse>("api/auth/desktop/start", {
    method: "POST",
    body: JSON.stringify(body),
  });

export const completeDesktopAuth = async (body: {
  desktopAuthId: string;
  idToken: string;
}) =>
  apiFetch<DesktopAuthCompleteResponse>("api/auth/desktop/complete", {
    method: "POST",
    body: JSON.stringify(body),
  });

export const getDesktopAuthStatus = async (body: {
  desktopAuthId: string;
  desktopAuthSecret: string;
}) =>
  apiFetch<DesktopAuthStatusResponse>("api/auth/desktop/status", {
    method: "POST",
    body: JSON.stringify(body),
  });

export const exchangeDesktopAuth = async (body: {
  desktopAuthId: string;
  desktopAuthSecret: string;
  exchangeCode: string;
}) =>
  apiFetch<{
    success: boolean;
    bootstrap: AuthBootstrap;
    humanApiToken?: string;
  }>("api/auth/desktop/exchange", {
    method: "POST",
    body: JSON.stringify(body),
  });

export const resendEmailCode = async (body: JsonBody) =>
  apiFetch<
    {
      success: boolean;
      bootstrap?: AuthBootstrap;
      humanApiToken?: string;
    } & EmailCodeChallengeFields
  >("api/auth/resend-email-code", {
    method: "POST",
    body: JSON.stringify(body),
  });

export const getEmailCodeHint = async (body: { pendingAuthId: string }) =>
  apiFetch<{
    success: boolean;
    verificationEmail: string;
  }>("api/auth/email-code-hint", {
    method: "POST",
    body: JSON.stringify(body),
  });

export const verifyEmailCode = async (body: JsonBody) =>
  apiFetch<{
    success: boolean;
    bootstrap: AuthBootstrap;
    humanApiToken?: string;
  }>("api/auth/verify-email-code", {
    method: "POST",
    body: JSON.stringify(body),
  });

export const createChurchAccount = async (body: JsonBody) =>
  apiFetch<{
    success: boolean;
    churchId: string;
    requiresEmailCode: boolean;
    pendingAuthId: string;
    verificationEmail?: string;
  }>("api/auth/churches/create", {
    method: "POST",
    body: JSON.stringify(body),
  });

export const logoutSession = async (csrfToken?: string) =>
  apiFetch<{ success: boolean }>("api/auth/logout", {
    method: "POST",
    body: JSON.stringify({}),
  }, csrfToken ? { "x-csrf-token": csrfToken } : undefined);

export const forgotPassword = async (email: string) =>
  apiFetch<{ success: boolean }>("api/auth/forgot-password", {
    method: "POST",
    body: JSON.stringify({ email }),
  });

export const submitSupportContact = async (body: {
  name: string;
  email: string;
  churchName?: string;
  message: string;
  /** Honeypot — leave empty. */
  company?: string;
}) =>
  apiFetchWithoutAuthRecovery<{ success: boolean }>("api/support/contact", {
    method: "POST",
    body: JSON.stringify(body),
  });

export const submitSmsConsent = async (
  churchId: string,
  body: {
    phoneNumber: string;
    consent: boolean;
    challengeId: string;
    cancellationToken: string;
  },
) =>
  apiFetchWithoutAuthRecovery<{
    success: boolean;
    verificationRequired: boolean;
    challengeId: string;
    cancellationToken: string;
  }>(`api/sms-consent/${encodeURIComponent(churchId)}`, {
    method: "POST",
    body: JSON.stringify(body),
  });

export const verifySmsConsent = async (
  churchId: string,
  body: {
    phoneNumber: string;
    code: string;
    challengeId: string;
  },
) =>
  apiFetchWithoutAuthRecovery<{ success: boolean }>(
    `api/sms-consent/${encodeURIComponent(churchId)}/verify`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const cancelSmsConsent = async (
  churchId: string,
  body: {
    phoneNumber: string;
    challengeId: string;
    cancellationToken: string;
  },
) =>
  apiFetchWithoutAuthRecovery<{ success: boolean; cancelled: boolean }>(
    `api/sms-consent/${encodeURIComponent(churchId)}/cancel`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const recordMemberSmsConsent = async (
  churchId: string,
  body: { memberId: string; phoneNumberSnapshot: string; source: "admin_verbal" | "admin_signed_form"; consentedAt: string; confirmed: true },
) =>
  apiFetch<{ success: boolean; eligibility: SmsMemberEligibility }>(
    `api/sms-consent/${encodeURIComponent(churchId)}/admin-record`,
    { method: "POST", body: JSON.stringify(body) },
  );

export const updateHumanProfile = async (body: { displayName: string }) =>
  apiFetch<{
    success: boolean;
    user: { uid: string; email: string; displayName: string };
  }>("api/auth/profile", {
    method: "POST",
    body: JSON.stringify(body),
  });

export const acknowledgeHumanFeatureHint = async (featureId: string) =>
  apiFetch<{
    success: boolean;
    acknowledgedFeatureHints: string[];
  }>("api/auth/feature-hints/acknowledge", {
    method: "POST",
    body: JSON.stringify({ featureId }),
  });

/**
 * Saves a subset of notification categories. The server preserves the ones not
 * sent, so a client that does not know about a newer category cannot reset it.
 */
export const updateHumanNotificationPreferences = async (
  body: Partial<Record<NotificationCategory, NotificationPreference>>,
) =>
  apiFetch<{
    success: boolean;
    notifications: MemberNotifications;
  }>("api/auth/notification-preferences", {
    method: "POST",
    body: JSON.stringify(body),
  });

export const getSharedDataToken = async ({
  workstationToken,
  displayToken,
}: {
  workstationToken?: string;
  displayToken?: string;
} = {}) =>
  apiFetch<{ success: boolean; token: string; database: string }>(
    "api/auth/shared-data-token",
    { method: "GET" },
    {
      ...(workstationToken ? { "x-workstation-token": workstationToken } : {}),
      ...(displayToken ? { "x-display-token": displayToken } : {}),
    },
  );

export const listTrustedDevices = async () =>
  apiFetch<{ success: boolean; devices: TrustedHumanDeviceListItem[] }>(
    "api/devices/human",
  );

export const revokeTrustedDevice = async (deviceId: string) =>
  apiFetch<{ success: boolean }>(`api/devices/human/${deviceId}/revoke`, {
    method: "POST",
    body: JSON.stringify({}),
  });

export const listChurchMembers = async (churchId: string) =>
  apiFetch<{ success: boolean; members: ChurchMemberRow[] }>(
    `api/churches/${churchId}/members`,
  );

export type ChurchServiceTimeZoneResponse = {
  success: boolean;
  serviceTimeZone: string | null;
  isConfigured: boolean;
  serviceTimeZoneRevision: string;
  legacyTimeZoneSuggestion?: string | null;
};

export type ConfiguredChurchServiceTimeZoneResponse =
  ChurchServiceTimeZoneResponse & {
    serviceTimeZone: string;
    isConfigured: true;
  };

export const getChurchServiceTimeZone = async (churchId: string) =>
  apiFetch<ChurchServiceTimeZoneResponse>(
    `api/churches/${churchId}/service-time-zone`,
    { method: "GET", cache: "no-store" },
    getDisplayToken() ? { "x-display-token": getDisplayToken() } : undefined,
  );

export const updateChurchServiceTimeZone = async (
  churchId: string,
  serviceTimeZone: string,
) =>
  apiFetch<ConfiguredChurchServiceTimeZoneResponse>(
    `api/churches/${churchId}/service-time-zone`,
    { method: "POST", body: JSON.stringify({ serviceTimeZone }) },
  );

export type ChurchDefaultBibleVersionResponse = {
  success: boolean;
  defaultBibleVersion: string;
};

export const getChurchDefaultBibleVersion = async (churchId: string) =>
  apiFetch<ChurchDefaultBibleVersionResponse>(
    `api/churches/${encodeURIComponent(churchId)}/default-bible-version`,
    { method: "GET", cache: "no-store" },
    getDisplayToken() ? { "x-display-token": getDisplayToken() } : undefined,
  );

export const updateChurchDefaultBibleVersion = async (
  churchId: string,
  defaultBibleVersion: string,
) =>
  apiFetch<ChurchDefaultBibleVersionResponse>(
    `api/churches/${encodeURIComponent(churchId)}/default-bible-version`,
    { method: "POST", body: JSON.stringify({ defaultBibleVersion }) },
  );

export const listChurchInvites = async (churchId: string) =>
  apiFetch<{ success: boolean; invites: ChurchInviteRow[] }>(
    `api/churches/${churchId}/invites`,
  );

export const updateRecoveryEmail = async (
  churchId: string,
  recoveryEmail: string,
) =>
  apiFetch<{
    success: boolean;
    church: { churchId: string; recoveryEmail: string };
  }>(`api/churches/${churchId}/recovery-email`, {
    method: "POST",
    body: JSON.stringify({ recoveryEmail }),
  });

export const updateChurchBranding = async (
  churchId: string,
  branding: ChurchBranding,
) =>
  apiFetch<{
    success: boolean;
    branding: ChurchBranding;
  }>(`api/churches/${churchId}/branding`, {
    method: "POST",
    body: JSON.stringify(branding),
  });

export const updateChurchIntegrations = async (
  churchId: string,
  integrations: ChurchIntegrations,
) =>
  apiFetch<{
    success: boolean;
    integrations: ChurchIntegrations;
  }>(`api/churches/${churchId}/integrations`, {
    method: "POST",
    body: JSON.stringify(integrations),
  });

export const startDevicePairingRequest = async (body: {
  kind: DevicePairingKind;
  platformType?: "electron" | "web";
}) =>
  apiFetchWithoutAuthRecovery<DevicePairingRequestStartResponse>(
    "api/device-pairing-requests/start",
    { method: "POST", body: JSON.stringify(body) },
  );

export const getDevicePairingRequestStatus = async (body: {
  requestId: string;
  requestSecret: string;
}) =>
  apiFetchWithoutAuthRecovery<DevicePairingRequestStatusResponse>(
    "api/device-pairing-requests/status",
    { method: "POST", body: JSON.stringify(body) },
  );

export const exchangeDevicePairingRequest = async (body: {
  requestId: string;
  requestSecret: string;
  platformType?: "electron" | "web";
}) =>
  apiFetchWithoutAuthRecovery<
    RedeemWorkstationPairingResponse | RedeemDisplayPairingResponse
  >("api/device-pairing-requests/exchange", {
    method: "POST",
    body: JSON.stringify(body),
  });

export const getDevicePairingRequest = async (requestId: string) =>
  apiFetch<{ success: boolean; request: DevicePairingRequestPreview }>(
    `api/device-pairing-requests/${requestId}`,
  );

export const approveDevicePairingRequest = async (
  churchId: string,
  requestId: string,
  body: JsonBody,
) =>
  apiFetch<{
    success: boolean;
    request: Pick<DevicePairingRequestPreview, "requestId" | "kind" | "status">;
  }>(`api/churches/${churchId}/device-pairing-requests/${requestId}/approve`, {
    method: "POST",
    body: JSON.stringify(body),
  });

export const updateCurrentServiceWorkspace = async (
  churchId: string,
  settings: CurrentServiceWorkspaceSectionPatch,
) => {
  const { outputPreviewIds, ...sections } = settings;
  return apiFetch<{
    success: boolean;
    currentServiceWorkspace: CurrentServiceWorkspaceConfig;
  }>(`api/churches/${churchId}/current-service-workspace`, {
    method: "POST",
    body: JSON.stringify({
      sections,
      ...(outputPreviewIds !== undefined ? { outputPreviewIds } : {}),
    }),
  });
};

export type TeamRosterMemberPayload = {
  /** Revision the member editor loaded; protects roster and time-off edits from stale saves. */
  expectedUpdatedAt?: string;
  title?: string;
  firstName: string;
  lastName: string;
  /** Omit to leave an existing address untouched; send "" to clear it. */
  email?: string;
  /** Omit to leave an existing number untouched; send "" to clear it. */
  phoneNumber?: string;
  birthDate?: import("./authTypes").BirthDate | null;
  isMinor?: boolean;
  servingFrequency?: TeamRosterMember["servingFrequency"];
  recurringAvailability?: TeamRosterMember["recurringAvailability"];
  positionIds: string[];
  desiredPositionIds?: string[];
  /**
   * Rosters this member should belong to. Membership is stored on
   * `team.memberIds`, so this is a desired-state instruction, not a member
   * field — the server reconciles both directions and unions in the teams that
   * own `positionIds`. Omit it entirely to leave membership alone.
   */
  teamIds?: string[];
  /** Baseline for applying only this editor's membership changes. */
  baseTeamIds?: string[];
  serviceAvailability?: TeamRosterMember["serviceAvailability"];
  teamMemberships?: TeamRosterMember["teamMemberships"];
  qualifications?: TeamRosterMember["qualifications"];
  blockoutDates: TeamRosterMember["blockoutDates"];
  notes?: string;
  profileImageUrl?: string;
  profileImagePublicId?: string;
};

export type TeamRosterMemberServiceAvailabilityChange = {
  occurrenceId: string;
  logicalOccurrenceId: string;
  serviceId: string;
  serviceIds: string[];
  groupId?: string;
  serviceDate: string;
  startsAt: string;
  status: "available" | "unavailable" | null;
  /** Older keys that resolve to this same logical occurrence and should be removed. */
  removeOccurrenceIds?: string[];
};

export type TeamRosterMemberServiceAvailabilityResponse = {
  success: boolean;
  serviceAvailability: TeamRosterMember["serviceAvailability"];
  updatedAt?: string;
};

export const getTeamRosterMemberServiceAvailability = async (
  churchId: string,
  memberId: string,
) =>
  apiFetch<TeamRosterMemberServiceAvailabilityResponse>(
    `api/churches/${churchId}/team-roster-members/${memberId}/service-availability`,
  );

export const updateTeamRosterMemberServiceAvailability = async (
  churchId: string,
  memberId: string,
  body: {
    expectedUpdatedAt: string;
    changes: TeamRosterMemberServiceAvailabilityChange[];
  },
) =>
  apiFetch<TeamRosterMemberServiceAvailabilityResponse>(
    `api/churches/${churchId}/team-roster-members/${memberId}/service-availability`,
    { method: "PATCH", body: JSON.stringify(body) },
  );

export type TeamPositionPayload = {
  name: string;
  description?: string;
  icon?: import("../components/icons/iconTypes").PositionIcon;
  groupId?: string;
  qualificationAreaId?: string;
  defaultMicrophoneId?: string;
  defaultIemId?: string;
  teamId: string;
};

export type TeamPayload = {
  name: string;
  description?: string;
  icon?: import("../components/icons/iconTypes").EntityIcon;
  memberIds: string[];
  usesMicrophoneAssignments?: boolean;
  usesIemAssignments?: boolean;
};

export type TeamUpdatePayload = Omit<TeamPayload, "memberIds"> & {
  memberIds?: string[];
  /** Baseline used to merge explicit roster changes with the current roster. */
  baseMemberIds?: string[];
};

export type TeamRolePayload = {
  teamId: string;
  name: string;
  description?: string;
  icon?: import("../components/icons/iconTypes").EntityIcon;
};

export type TeamQualificationAreaPayload = {
  teamId: string;
  name: string;
  description?: string;
  icon?: import("../components/icons/iconTypes").EntityIcon;
};

export type TeamQualificationLevelPayload = {
  areaId: string;
  name: string;
  description?: string;
  rank: number;
};

export type TeamSchedulePayload = {
  name: string;
  description?: string;
  teamId: string;
  startDate?: string;
  endDate?: string;
  serviceIds: string[];
  occurrences?: TeamSchedule["occurrences"];
  assignments?: TeamScheduleAssignments;
  guests?: TeamScheduleGuest[];
  microphoneAssignments?: TeamSchedule["microphoneAssignments"];
  iemAssignments?: TeamSchedule["iemAssignments"];
  additionalPositionSlots?: TeamSchedule["additionalPositionSlots"];
  confirmedOccurrenceConflictFingerprint?: string;
};

export type EnsureTeamScheduleForPeriodPayload = TeamSchedulePayload & {
  /** IANA zone used to validate each generated service occurrence. */
  timeZone: string;
  /** Current calendar period used to resolve the default period schedule. */
  visibleStartDate?: string;
  visibleEndDate?: string;
  /** A schedule deliberately chosen in the current period picker. */
  operatorSelectedScheduleId?: string;
  /** @deprecated Older clients may still send an internally retained schedule ID. */
  preferredScheduleId?: string;
  /** Occurrences currently visible in the selected range. */
  visibleOccurrenceIds?: string[];
};

export type TeamIntakeFormPayload = {
  name: string;
  startDate: string;
  endDate: string;
  responseDeadline?: string;
  availabilityServices: TeamIntakeForm["availabilityServices"];
  availabilityOccurrences: TeamIntakeForm["availabilityOccurrences"];
  teamIds: string[];
  purpose?: TeamIntakeForm["purpose"];
  active: boolean;
  enabledFields?: TeamIntakeForm["enabledFields"];
  requireEmail?: boolean;
  welcomeMessage?: string;
  positionsMessage?: string;
  availabilityMessage?: string;
  notesMessage?: string;
};

export type TeamIntakeSubmissionPayload = {
  firstName: string;
  lastName: string;
  /** Optional server-side; forms may opt into requiring it. */
  email?: string;
  title?: string;
  birthDate?: import("./authTypes").BirthDate | null;
  positionIds: string[];
  occurrenceAvailability: NonNullable<TeamIntakeSubmission["occurrenceAvailability"]>;
  /** Server-issued per-occurrence revisions from a recipient preview. */
  availabilityRevision?: Record<string, number>;
  /** Current public clients bind complete answers to the dates shown. */
  availabilityOccurrenceIds?: string[];
  blockoutRanges: NonNullable<TeamIntakeSubmission["blockoutRanges"]>;
  notes?: string;
  servingFrequency?: TeamIntakeSubmission["servingFrequency"];
  recurringAvailability?: TeamIntakeSubmission["recurringAvailability"];
};

/**
 * Loads the Teams dataset. Requests schedule summaries (plus a hydrated window
 * around today) so the payload does not grow with every month of history; the
 * schedule the operator opens is hydrated on demand via
 * `getTeamScheduleDetail`.
 */
export const getTeamsBootstrap = async (churchId: string) =>
  apiFetch<TeamsBootstrap>(
    `api/churches/${churchId}/teams/bootstrap?schedules=summary`,
  );

export const getTeamAvailabilityManagementData = async (churchId: string) =>
  apiFetch<TeamAvailabilityManagementData & { success: boolean }>(
    `api/churches/${churchId}/team-intake/availability`,
  );

export const getNotificationIntents = async (
  churchId: string,
  filter: {
    formId?: string;
    scheduleId?: string;
    memberId?: string;
    intentType?: "replacement_request";
    limit?: number;
    cursor?: string;
    includeCoverage?: boolean;
    includeReplacementClaims?: boolean;
  } = {},
) => {
  const query = new URLSearchParams();
  if (filter.formId) query.set("formId", filter.formId);
  if (filter.scheduleId) query.set("scheduleId", filter.scheduleId);
  if (filter.memberId) query.set("memberId", filter.memberId);
  if (filter.intentType) query.set("intentType", filter.intentType);
  if (filter.limit) query.set("limit", String(filter.limit));
  if (filter.cursor) query.set("cursor", filter.cursor);
  if (filter.includeCoverage) query.set("includeCoverage", "true");
  if (filter.includeReplacementClaims === false) query.set("includeReplacementClaims", "false");
  return apiFetch<{
    success: boolean;
    intents: NotificationIntent[];
    nextCursor: string;
    limit: number;
    scheduleCoverage?: import("./authTypes").ScheduleCommunicationCoverage;
    publishedScheduleNotification?: PublishedScheduleNotificationStatus;
  }>(
    `api/churches/${churchId}/notification-intents${query.size ? `?${query.toString()}` : ""}`,
  );
};

export type MessageHistoryEntry = {
  historyId: string;
  messageType: NotificationIntentType;
  createdAt: string;
  summary: string;
  recipientCount: number;
  status: "accepted" | "delivered" | "failed" | "unconfirmed" | "sending" | "not_sent";
  recipients: {
    memberId: string;
    memberName: string;
    status: NotificationIntentStatus;
    deliveryStatus: SmsDeliveryAttemptStatus | "";
    outcome: string;
    failureMessage: string;
  }[];
};

export const getMessageHistory = async (churchId: string, cursor = "") =>
  apiFetch<{ success: boolean; entries: MessageHistoryEntry[]; nextCursor: string }>(
    `api/churches/${churchId}/message-history${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
  );

export const prepareCustomMessage = async (churchId: string, body: {
  memberIds: string[]; message: string; requestKey: string;
}) => apiFetch<{ success: boolean; batch: NotificationBatch }>(
  `api/churches/${churchId}/notification-batches/custom/prepare`,
  { method: "POST", body: JSON.stringify(body) },
);

export const getNotificationIntentPreview = async (
  churchId: string,
  intentId: string,
) =>
  apiFetch<{
    success: boolean;
    preview: {
      intentId: string;
      intentType: NotificationIntentType;
      memberId: string;
      message: string;
      approvalVersion: string;
      expiresAt: number;
      eligible: boolean;
      eligibilityStatus: SmsMemberEligibilityStatus;
      phoneNumberSnapshot: string;
      characterCount: number;
      segmentCount: number;
      maskedPhoneNumber: string;
    };
  }>(
    `api/churches/${churchId}/notification-intents/${encodeURIComponent(intentId)}/preview`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const prepareTeamIntakeRecipientSms = async (
  churchId: string,
  formId: string,
  recipientId: string,
) =>
  apiFetch<{
    success: boolean;
    recipient: TeamIntakeRecipient;
    preview: {
      intentId: string;
      intentType: NotificationIntentType;
      memberId: string;
      message: string;
      approvalVersion: string;
      expiresAt: number;
      eligible: boolean;
      eligibilityStatus: SmsMemberEligibilityStatus;
      phoneNumberSnapshot: string;
      characterCount: number;
      segmentCount: number;
      maskedPhoneNumber: string;
    };
  }>(
    `api/churches/${churchId}/team-intake/forms/${encodeURIComponent(formId)}/recipients/${encodeURIComponent(recipientId)}/sms-preview`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const prepareReplacementNotificationIntent = async (
  churchId: string,
  body: {
    scheduleId: string;
    occurrenceId: string;
    cellKey: string;
    memberId: string;
    channel?: "sms" | "email";
  },
) =>
  apiFetch<{ success: boolean; intent: NotificationIntent }>(
    `api/churches/${churchId}/notification-intents/replacement-invitation`,
    { method: "POST", body: JSON.stringify(body) },
  );

export const getReplacementCandidateCommunicationEligibility = async (
  churchId: string,
  body: { scheduleId: string; occurrenceId: string; cellKey: string; memberIds: string[] },
) => apiFetch<{
  success: boolean;
  checkedAt: string;
  invitationsByMemberId: Record<string, ReplacementCandidateCommunicationEligibility>;
}>(
  `api/churches/${churchId}/notification-intents/replacement-candidate-eligibility`,
  { method: "POST", body: JSON.stringify(body) },
);

export type ReplacementInvitationEmailPreview = {
  intentId: string;
  channel: "email";
  recipientEmail: string;
  subject: string;
  text: string;
  html: string;
  previewVersion: string;
  expiresAt: string;
};

export const getReplacementInvitationEmailPreview = async (churchId: string, intentId: string) =>
  apiFetch<{ success: boolean; preview: ReplacementInvitationEmailPreview }>(
    `api/churches/${churchId}/notification-intents/${encodeURIComponent(intentId)}/replacement-email-preview`,
    { method: "POST", body: JSON.stringify({}) },
  );

export const sendReplacementInvitationEmail = async (churchId: string, intentId: string, previewVersion: string) =>
  apiFetch<{ success: boolean; alreadySent?: boolean; intentId: string; deliveryStatus?: string; replacementState?: string; expiresAt?: string }>(
    `api/churches/${churchId}/notification-intents/${encodeURIComponent(intentId)}/replacement-email`,
    { method: "POST", body: JSON.stringify({ previewVersion }) },
  );

export const resolveReplacementNotificationIntent = async (
  churchId: string,
  intentId: string,
) =>
  apiFetch<{ success: boolean; intent: NotificationIntent }>(
    `api/churches/${churchId}/notification-intents/${encodeURIComponent(intentId)}/resolve-replacement`,
    { method: "POST", body: JSON.stringify({}) },
  );

export const prepareAvailabilityNotificationBatch = async (
  churchId: string,
  body: {
    intentType: Extract<
      NotificationIntentType,
      "availability_request" | "availability_reminder"
    >;
      audienceType?: "not_contacted" | "nonresponders" | "specific" | "first" | "reminder";
    formId: string;
    memberIds: string[];
    requestKey: string;
  },
) =>
  apiFetch<{ success: boolean; batch: NotificationBatch }>(
    `api/churches/${churchId}/notification-batches/prepare`,
    { method: "POST", body: JSON.stringify(body) },
  );

export const getScheduleInitialSmsRecipients = async (
  churchId: string,
  scheduleId: string,
) => apiFetch<{
  success: boolean;
  historyComplete: boolean;
  dispatchEnabled: boolean;
  dispatchReadinessMessage: string;
  privacySafe: boolean;
  hasPreparedSelection: boolean;
  currentBatch?: NotificationBatch | null;
  recentBatches?: ScheduleInitialSmsBatchHistoryEntry[];
  scheduleId: string;
  published: boolean;
  batchId: string;
  selectedMemberIds: string[];
  recipients: ScheduleInitialSmsRecipient[];
  summary: {
    assigned: number;
    total: number;
    eligible: number;
    alreadySent: number;
    failed: number;
    uncertain: number;
    missingConsent: number;
    optedOut: number;
    missingPhone: number;
    ineligible: number;
  };
}>(`api/churches/${churchId}/team-schedules/${encodeURIComponent(scheduleId)}/initial-sms-recipients`);

export const prepareScheduleInitialSmsBatch = async (
  churchId: string,
  scheduleId: string,
  memberIds: string[],
) => apiFetch<{ success: boolean; batch: NotificationBatch; privacySafe: boolean }>(
  `api/churches/${churchId}/team-schedules/${encodeURIComponent(scheduleId)}/initial-sms-batch`,
  { method: "POST", body: JSON.stringify({ memberIds }) },
);

export const getAvailabilityNotificationBatch = async (
  churchId: string,
  batchId: string,
) =>
  apiFetch<{ success: boolean; batch: NotificationBatch }>(
    `api/churches/${churchId}/notification-batches/${encodeURIComponent(batchId)}`,
  );

export const dispatchAvailabilityNotificationBatch = async (
  churchId: string,
  batchId: string,
  approvalVersion: string,
  acknowledgedUncertainMemberIds: string[] = [],
) =>
  apiFetch<{ success: boolean; batch: NotificationBatch }>(
    `api/churches/${churchId}/notification-batches/${encodeURIComponent(batchId)}/dispatch`,
    {
      method: "POST",
        body: JSON.stringify({ confirmed: true, approvalVersion, acknowledgedUncertainMemberIds }),
    },
  );

export const abandonPreparedAvailabilityBatch = async (
  churchId: string,
  batchId: string,
) =>
  apiFetch<{ success: boolean; batch: NotificationBatch }>(
    `api/churches/${churchId}/notification-batches/${encodeURIComponent(batchId)}/abandon`,
    { method: "POST", body: JSON.stringify({}) },
  );

export const sendNotificationIntent = async (
  churchId: string,
  intentId: string,
  approvalVersion: string,
) =>
  apiFetch<{
    success: boolean;
    intent?: NotificationIntent;
    attempt?: SmsDeliveryAttempt;
    outcome?: "failed" | "unknown";
    errorMessage?: string;
  }>(`api/churches/${churchId}/notification-intents/${intentId}/send`, {
    method: "POST",
    body: JSON.stringify({ confirmed: true, approvalVersion }),
  });

export const getTeamIntakeSmsAttempts = async (
  churchId: string,
  formId: string,
) =>
  apiFetch<{
    success: boolean;
    attempts: SmsDeliveryAttempt[];
  }>(`api/churches/${churchId}/team-intake/forms/${formId}/sms-attempts`);

/**
 * Hydrates one schedule plus the other teams' schedules overlapping its dates —
 * the latter back the "also scheduled on <team>" warning in the grid.
 */
export const getTeamScheduleDetail = async (
  churchId: string,
  scheduleId: string,
) =>
  apiFetch<{
    success: boolean;
    schedule: TeamSchedule;
    relatedSchedules: TeamSchedule[];
  }>(`api/churches/${churchId}/team-schedules/${scheduleId}`);

export const getTeamScheduleChangeSummary = async (churchId: string, scheduleId: string) =>
  apiFetch<{
    success: boolean;
    scheduleId: string;
    scheduleRevision: string;
    state: "ready" | "not_published" | "tracking_unavailable";
    summary: TeamScheduleChangeSummary | null;
    initialized?: boolean;
    trackingUnavailableReason?: string;
  }>(`api/churches/${encodeURIComponent(churchId)}/team-schedules/${encodeURIComponent(scheduleId)}/changes`);

export const getTeamScheduleChangeDetails = async (churchId: string, scheduleId: string) =>
  apiFetch<{
    success: boolean;
    scheduleId: string;
    scheduleRevision: string;
    state: "ready" | "not_published" | "tracking_unavailable";
    summary: TeamScheduleChangeSummary | null;
    details: TeamScheduleChangeDetail[];
    proposals: TeamScheduleChangeProposal[];
    blocked: TeamScheduleChangeBlocked[];
    addressed: TeamScheduleChangeAddressed[];
    proposalCount: number;
    reviewUnavailableReason: string;
    reviewContextFingerprint: string;
    trackingUnavailableReason?: string;
    communicationEvidenceComplete: boolean;
    initialized?: boolean;
  }>(`api/churches/${encodeURIComponent(churchId)}/team-schedules/${encodeURIComponent(scheduleId)}/changes/details`);

export const prepareTeamScheduleChangeReview = async (
  churchId: string,
  scheduleId: string,
  body: { channel: "email" | "sms"; memberIds: string[]; reviewContextFingerprint: string },
) => apiFetch<TeamScheduleChangePreparedReview>(
  `api/churches/${encodeURIComponent(churchId)}/team-schedules/${encodeURIComponent(scheduleId)}/changes/review`,
  { method: "POST", body: JSON.stringify(body) },
);

export const confirmTeamScheduleChangeReview = async (churchId: string, scheduleId: string, reviewToken: string) =>
  apiFetch<{ success: boolean; operation: ScheduleEmailOperationStatus }>(
    `api/churches/${encodeURIComponent(churchId)}/team-schedules/${encodeURIComponent(scheduleId)}/changes/confirm`,
    { method: "POST", body: JSON.stringify({ reviewToken }) },
  );

export const recoverTeamScheduleChangeOperation = async (churchId: string, scheduleId: string, reviewToken: string) =>
  apiFetch<{ success: boolean; found: boolean; operation?: ScheduleEmailOperationStatus }>(
    `api/churches/${encodeURIComponent(churchId)}/team-schedules/${encodeURIComponent(scheduleId)}/changes/operations/recover`,
    { method: "POST", body: JSON.stringify({ reviewToken }) },
  );

export const getTeamScheduleChangeOperations = async (churchId: string, scheduleId: string,
  options: { group?: ScheduleEmailOperationPage["group"]; cursor?: string } = {}) => {
  const params = new URLSearchParams();
  if (options.group) params.set("group", options.group);
  if (options.cursor) params.set("cursor", options.cursor);
  const query = params.toString();
  return apiFetch<{ success: boolean; operations: ScheduleEmailOperationStatus[];
    pages?: Partial<Record<ScheduleEmailOperationPage["group"], Omit<ScheduleEmailOperationPage, "group">>> }>(
    `api/churches/${encodeURIComponent(churchId)}/team-schedules/${encodeURIComponent(scheduleId)}/changes/operations${query ? `?${query}` : ""}`,
  );
};

export const getTeamScheduleChangeOperation = async (churchId: string, scheduleId: string, operationId: string,
  refresh = false) => apiFetch<{ success: boolean; operation: ScheduleEmailOperationStatus }>(
    `api/churches/${encodeURIComponent(churchId)}/team-schedules/${encodeURIComponent(scheduleId)}/changes/operations/${encodeURIComponent(operationId)}${refresh ? "?refresh=true" : ""}`,
  );

export const createTeamIntakeForm = async (
  churchId: string,
  body: TeamIntakeFormPayload,
) =>
  apiFetch<{
    success: boolean;
    form: TeamIntakeForm;
    publicToken?: string;
    publicUrl?: string;
  }>(`api/churches/${churchId}/team-intake/forms`, {
    method: "POST",
    body: JSON.stringify(body),
  });

export const updateTeamIntakeForm = async (
  churchId: string,
  formId: string,
  body: Partial<TeamIntakeFormPayload>,
) =>
  apiFetch<{ success: boolean; form: TeamIntakeForm }>(
    `api/churches/${churchId}/team-intake/forms/${formId}`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const getTeamIntakeFormLink = async (churchId: string, formId: string) =>
  apiFetch<{
    success: boolean;
    form: TeamIntakeForm;
    publicToken: string;
    publicUrl: string;
  }>(`api/churches/${churchId}/team-intake/forms/${formId}/link`, {
    method: "POST",
    body: JSON.stringify({}),
  });

export const createTeamIntakeRecipients = async (
  churchId: string,
  formId: string,
  memberIds: string[],
) =>
  apiFetch<{
    success: boolean;
    recipients: TeamIntakeRecipient[];
  }>(`api/churches/${churchId}/team-intake/forms/${formId}/recipients`, {
    method: "POST",
    body: JSON.stringify({ memberIds }),
  });

export const getTeamIntakeRecipientLink = async (
  churchId: string,
  recipientId: string,
  { markCopied = false }: { markCopied?: boolean } = {},
) =>
  apiFetch<{
    success: boolean;
    recipient: TeamIntakeRecipient;
    publicUrl: string;
  }>(`api/churches/${churchId}/team-intake/recipients/${recipientId}/link`, {
    method: "POST",
    body: JSON.stringify({ markCopied }),
  });

export const revokeTeamIntakeRecipient = async (
  churchId: string,
  recipientId: string,
) =>
  apiFetch<{ success: boolean; recipient: TeamIntakeRecipient }>(
    `api/churches/${churchId}/team-intake/recipients/${recipientId}/revoke`,
    { method: "POST", body: JSON.stringify({}) },
  );

export const sendTeamIntakeRecipientSms = async (
  churchId: string,
  recipientId: string,
  approvalVersion: string,
) =>
  apiFetch<{
    success: boolean;
    recipient?: TeamIntakeRecipient;
    attempt: SmsDeliveryAttempt;
    message: {
      encoding: "gsm7" | "ucs2";
      characterCount: number;
      unitCount: number;
      segmentCount: number;
    };
  }>(`api/churches/${churchId}/team-intake/recipients/${recipientId}/sms`, {
    method: "POST",
    body: JSON.stringify({ confirmed: true, approvalVersion }),
  });

export const applyTeamIntakeSubmission = async (
  churchId: string,
  submissionId: string,
  body: {
    action: "new" | "reviewed" | "applied" | "dismissed";
    memberId?: string;
    createMember?: boolean;
  },
) =>
  apiFetch<{
    success: boolean;
    submission: TeamIntakeSubmission;
    member?: TeamRosterMember;
    /** Teams whose rosters changed (member added), for an immediate local refresh. */
    teams?: TeamRecord[];
  }>(`api/churches/${churchId}/team-intake/submissions/${submissionId}`, {
    method: "POST",
    body: JSON.stringify(body),
  });

export const getTeamIntakePreview = async (
  token: string,
  { personalized = false }: { personalized?: boolean } = {},
) =>
  apiFetch<TeamIntakePreview>(
    `api/team-intake/${personalized ? "recipient-preview" : "preview"}?token=${encodeURIComponent(token)}`,
  );

export const getTeamSchedulePublicLink = async (
  churchId: string,
  scheduleId: string,
) =>
  apiFetch<{ success: boolean; publicToken: string }>(
    `api/churches/${churchId}/team-schedules/${scheduleId}/link`,
    { method: "POST", body: JSON.stringify({}) },
  );

export const getPublicTeamSchedule = async (token: string) =>
  apiFetch<TeamSchedulePublicSnapshot>(
    `api/team-schedule/public?token=${encodeURIComponent(token)}`,
  );

export const submitTeamIntake = async (
  token: string,
  body: TeamIntakeSubmissionPayload,
  { personalized = false }: { personalized?: boolean } = {},
) =>
  apiFetch<{ success: boolean; submissionId: string }>(
    `api/team-intake/${personalized ? "recipient-submit" : "submit"}?token=${encodeURIComponent(token)}`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

/**
 * Saving positions also joins the member to those positions' teams on the
 * server, so both member endpoints hand back the rosters they changed for an
 * immediate local refresh (same contract as `applyTeamIntakeSubmission`).
 */
type TeamRosterMemberSaveResponse = {
  success: boolean;
  member: TeamRosterMember;
  /** Teams whose rosters changed (member added). Absent when none did. */
  teams?: TeamRecord[];
  /** Current roster memberships after an explicit membership edit. */
  membershipTeamIds?: string[];
};

export const createTeamRosterMember = async (
  churchId: string,
  body: TeamRosterMemberPayload,
) =>
  apiFetch<TeamRosterMemberSaveResponse>(
    `api/churches/${churchId}/team-roster-members`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const updateTeamRosterMember = async (
  churchId: string,
  memberId: string,
  body: TeamRosterMemberPayload,
) =>
  apiFetch<TeamRosterMemberSaveResponse>(
    `api/churches/${churchId}/team-roster-members/${memberId}`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const archiveTeamRosterMember = async (
  churchId: string,
  memberId: string,
) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/team-roster-members/${memberId}/archive`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const deleteTeamRosterMember = async (
  churchId: string,
  memberId: string,
) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/team-roster-members/${memberId}/delete`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

type SafeTeamRosterMemberProjection = TeamRosterCandidate & Pick<TeamRosterMember, "churchId">;

export const addTeamRosterMemberToTeam = async (
  churchId: string,
  teamId: string,
  memberId: string,
) => apiFetch<{ success: boolean; team: TeamRecord; member: SafeTeamRosterMemberProjection }>(
  `api/churches/${churchId}/teams/${teamId}/roster/${memberId}`,
  { method: "POST", body: JSON.stringify({}) },
);

export const removeTeamRosterMemberFromTeam = async (
  churchId: string,
  teamId: string,
  memberId: string,
) => apiFetch<{
  success: boolean;
  team: TeamRecord;
  member: SafeTeamRosterMemberProjection;
  preservedAssignmentCount: number;
}>(
  `api/churches/${churchId}/teams/${teamId}/roster/${memberId}`,
  { method: "DELETE" },
);

export type TeamMemberProfile = Pick<
  TeamRosterMember,
  "memberId" | "title" | "firstName" | "lastName" | "profileImageUrl"
>;
export type TeamMemberTeamProfile = {
  teamId: string;
  positionIds: string[];
  desiredPositionIds: string[];
  membership: { roleId?: string; isTeamLead: boolean };
  qualifications: TeamMemberQualification[];
};
export type TeamMemberTeamProfileChanges = Partial<
  Pick<TeamMemberTeamProfile, "positionIds" | "desiredPositionIds" | "qualifications">
> & { membership?: { roleId?: string | null; isTeamLead?: boolean } };
export type TeamMemberTeamProfilePatch = TeamMemberTeamProfileChanges & {
  baseProfile: TeamMemberTeamProfileChanges;
};
export type TeamMemberTeamProfileResponse = {
  member: TeamMemberProfile;
  teamProfile: TeamMemberTeamProfile;
};

export const getTeamRosterMemberProfile = async (
  churchId: string,
  teamId: string,
  memberId: string,
) => apiFetch<TeamMemberTeamProfileResponse>(
  `api/churches/${churchId}/teams/${teamId}/roster/${memberId}/team-profile`,
);

export const updateTeamRosterMemberProfile = async (
  churchId: string,
  teamId: string,
  memberId: string,
  body: TeamMemberTeamProfilePatch,
) => apiFetch<{ success: boolean } & TeamMemberTeamProfileResponse>(
  `api/churches/${churchId}/teams/${teamId}/roster/${memberId}/team-profile`,
  { method: "PATCH", body: JSON.stringify(body) },
);

export type MyScheduleServing = {
  /** Set only for this person's own rows; others are name-only by design. */
  memberId: string;
  /** Their own full name; everyone else uses the public first-name convention. */
  name: string;
  isMe: boolean;
  scheduleId: string;
  teamId: string;
  teamName: string;
  positionId: string;
  positionName: string;
  columnKey: string;
  /** False when shadowing the slot rather than holding it. */
  isPrimary: boolean;
  /**
   * Present only on this person's own primary rows. A teammate's answer is the
   * owner's business, not a co-volunteer's, so it is never sent here.
   */
  response?: "pending" | "accepted" | "declined";
  respondedAt?: string;
};

export type MySchedulePlanElement = {
  type: string;
  title: string;
  startTime: string;
  durationSeconds?: number;
};

export type MySchedulePlan = {
  planId: string;
  /** Service whose saved plan belongs to this occurrence date. */
  serviceId?: string;
  name: string;
  /** True when share links have been enabled for this plan. */
  published?: boolean;
  /** Present only when published — team (detailed) and optional general (simple). */
  publicUrls?: {
    team: string;
    general?: string;
  };
  sections: { name: string; elements: MySchedulePlanElement[] }[];
};

export type MyScheduleOccurrence = {
  occurrenceId: string;
  logicalOccurrenceId?: string;
  originalServiceDate?: string;
  /**
   * Service name, or "A & B" when services are combined. Empty when older
   * schedules never stored one.
   */
  name: string;
  /** Every service this occurrence covers; more than one when combined. */
  serviceIds: string[];
  /** Scheduled church date (YYYY-MM-DD). A moved service can keep its original plan key. */
  date: string;
  /** ISO start of the service; "" when the id carries no timestamp. */
  startsAt: string;
  /** Everyone on this service, this person included and flagged `isMe`. */
  serving: MyScheduleServing[];
  /**
   * Order of service for this date, or null when no plan exists yet.
   * Assigned volunteers can see the projected content without public sharing.
   * Only signed-in readers receive existing published URLs.
   */
  plan: MySchedulePlan | null;
  /** Summary response hint, resolved without returning plan sections. */
  hasPlan?: boolean;
  /** All saved plans matched to a combined occurrence; absent on older servers. */
  plans?: MySchedulePlan[];
};

/**
 * The signed-in person's services: when they serve, in what capacity, who else
 * is on with them, and what is planned.
 *
 * Self-scoped server-side — only occurrences this person is assigned to are
 * returned — so it needs church membership and no teams permission. Co-serving
 * names use the same convention as the public schedule link.
 *
 * `member` is null when this account has claimed no roster record.
 */
export const getMyTeamAssignments = async (
  churchId: string,
  options: { start?: string; end?: string; occurrenceId?: string; summary?: boolean; upcoming?: boolean;
    detail?: "roster" | "plan"; includePlanAvailability?: boolean; search?: string;
    scheduleId?: string; verificationCellKey?: string } = {},
) => {
  const query = new URLSearchParams();
  if (options.start) query.set("start", options.start);
  if (options.end) query.set("end", options.end);
  if (options.occurrenceId) query.set("occurrenceId", options.occurrenceId);
  if (options.scheduleId) query.set("scheduleId", options.scheduleId);
  if (options.verificationCellKey) query.set("verificationCellKey", options.verificationCellKey);
  if (options.summary) query.set("summary", "true");
  if (options.upcoming) query.set("upcoming", "true");
  if (options.detail) query.set("detail", options.detail);
  if (options.includePlanAvailability) query.set("includePlanAvailability", "true");
  if (options.search?.trim()) query.set("search", options.search.trim().slice(0, 120));
  const suffix = query.size ? `?${query.toString()}` : "";
  return apiFetch<{
    success: boolean;
    serviceTimeZone?: string;
    range?: { start: string; end: string } | null;
    member: TeamRosterMember | null;
    occurrences: MyScheduleOccurrence[];
    assignmentVerification?: {
      status: "assigned" | "removed" | "reassigned" | "unavailable";
      response?: "pending" | "accepted" | "declined";
      scheduleId?: string;
    };
  }>(`api/churches/${churchId}/my-team-assignments${suffix}`);
};

/**
 * Answer an assignment from an emailed link, with no session.
 *
 * Public by design: volunteers routinely have no account. Authority is the
 * signed token, which covers exactly one slot. The answer is chosen here rather
 * than baked into the link, so a forwarded URL cannot answer for someone.
 */
export type AssignmentResponseSlot = {
  occurrenceId: string;
  cellKey: string;
  serviceName: string;
  startsAt: string;
  positionName: string;
  response: "pending" | "accepted" | "declined";
  respondedAt?: string;
};

/**
 * What an emailed link is asking about: this person's slots on one schedule,
 * with service names and dates. Without it the page can only say "Can you
 * serve?" and name nothing.
 */
export const getAssignmentResponseContext = async (token: string) =>
  apiFetch<{
    success: boolean;
    churchName: string;
    serviceTimeZone?: string;
    firstName: string;
    assignments: AssignmentResponseSlot[];
  }>(`api/team-schedule-response?${new URLSearchParams({ token }).toString()}`);

export type ReplacementInvitationResponseContext = {
  success: boolean;
  state: "preparation" | "not_sent" | "awaiting_response" | "accepted" | "declined" | "expired" | "canceled" | "obsolete" | "delivery_review_required";
  response: "accepted" | "declined" | "";
  expiresAt: string;
  churchName: string;
  teamName: string;
  serviceName: string;
  startsAt: string;
  positionName: string;
  serviceTimeZone: string;
  firstName: string;
};

export const getReplacementInvitationResponseContext = async (token: string) =>
  apiFetch<ReplacementInvitationResponseContext>(
    `api/replacement-invitation-response?${new URLSearchParams({ token }).toString()}`,
  );

export const respondToReplacementInvitationByToken = async (body: { token: string; response: "accepted" | "declined" }) =>
  apiFetch<{ success: boolean; state: string; response: "accepted" | "declined" }>(
    "api/replacement-invitation-response",
    { method: "POST", body: JSON.stringify(body) },
  );

/**
 * Answer from an emailed link. Omit `occurrenceId`/`cellKey` to answer every
 * slot the link covers — answering four services should not need four links.
 */
export const respondToAssignmentByToken = async (body: {
  token: string;
  response: "accepted" | "declined";
  occurrenceId?: string;
  cellKey?: string;
}) =>
  apiFetch<{
    success: boolean;
    response: "accepted" | "declined";
    applied: number;
    assignments: AssignmentResponseSlot[];
  }>("api/team-schedule-response", {
    method: "POST",
    body: JSON.stringify(body),
  });

/**
 * Ask for an account from the emailed response page.
 *
 * Takes nothing but the token. The invite is addressed to the email already on
 * the roster record — deliberately not something this call can influence, or a
 * public endpoint would become a way to send WorshipSync-branded mail anywhere.
 * The address comes back only so the page can say which inbox to check.
 */
export const requestAccountFromAssignmentToken = async (token: string) =>
  apiFetch<{ success: boolean; email: string }>(
    "api/team-schedule-response/invite",
    {
      method: "POST",
      body: JSON.stringify({ token }),
    },
  );

/**
 * Sends a schedule to everyone on it.
 *
 * Separate from saving on purpose: an owner shuffles a grid for a while, and
 * mailing on every save would train volunteers to ignore the emails. Idempotent
 * per person per service, so pressing send again only mails newly added slots.
 */
export type ScheduleEmailReview = {
  success: boolean;
  channelAvailable: boolean;
  unavailableReason: string;
  recipients: Array<{
    memberId: string;
    memberName: string;
    eligible: boolean;
    reason: string;
    assignmentCount: number;
    totalAssignmentCount: number;
    responseSummary: { accepted: number; pending: number; declined: number };
    assignments: Array<{ occurrenceId: string; serviceName: string; startsAt: string; positionName: string }>;
  }>;
  selectedMemberIds: string[];
  counts: { assigned: number; eligible: number; selected: number; selectedAssignments: number; alreadyCovered: number; emailUnavailable: number; excluded: number };
  reviewToken: string;
  reviewExpiresAt: string;
  preview: { recipientMemberId: string; recipientName: string; subject: string; text: string; assignmentCount: number } | null;
  maxRecipientsPerAction: number;
};

export type ScheduleEmailOperationRecipientStatus = {
  memberId: string;
  memberName: string;
  status: "accepted" | "alreadyCovered" | "queued" | "processing" | "waitingToRetry" | "suppressed" | "failed" | "needsReview";
  reason?: string;
  approvedAssignmentCount?: number;
  alreadyCoveredAssignmentCount?: number;
  deliveryAssignmentCount?: number;
  acceptedAssignmentCount?: number;
  suppressedAssignmentCount?: number;
  uncertainAssignmentCount?: number;
};

export type ScheduleEmailOperationStatus = {
  operationId: string;
  state: string;
  authorizedAt: string;
  updatedAt: string;
  completedAt: string;
  retryAt: string;
  message?: string;
  progress: { total: number; accepted: number; alreadyCovered: number; queued: number; processing: number;
    waitingToRetry: number; suppressed: number; failed: number; needsReview: number };
  recipients: ScheduleEmailOperationRecipientStatus[];
};

export type ScheduleEmailOperationPage = {
  group: "active" | "review" | "completed";
  hasMore: boolean;
  nextCursor: string;
};

export type ScheduleCommunicationReadiness = {
  email: { status: "available" | "temporarily_unavailable"; message: string;
    processorMode: "live-required"; automaticSettingsRequired: false };
  sms: { status: "available" | "requires_setup" | "temporarily_unavailable"; message: string;
    automaticSettingsRequired: false };
};

export const getTeamScheduleCommunicationReadiness = async (churchId: string, scheduleId: string) =>
  apiFetch<{ success: boolean; scheduleId: string; email: ScheduleCommunicationReadiness["email"];
    sms: ScheduleCommunicationReadiness["sms"] }>(
    `api/churches/${churchId}/team-schedules/${encodeURIComponent(scheduleId)}/communication-readiness`,
  );

export const reviewTeamScheduleEmail = async (
  churchId: string,
  scheduleId: string,
  memberIds: string[] = [],
  previewMemberId = "",
) => apiFetch<ScheduleEmailReview>(
  `api/churches/${churchId}/team-schedules/${scheduleId}/email-review`,
  { method: "POST", body: JSON.stringify({ memberIds, previewMemberId }) },
);

export const authorizeTeamScheduleEmail = async (churchId: string, scheduleId: string, reviewToken: string) =>
  apiFetch<{ success: boolean; operation: ScheduleEmailOperationStatus }>(
    `api/churches/${churchId}/team-schedules/${scheduleId}/email-operations`,
    { method: "POST", body: JSON.stringify({ reviewToken }) },
  );

export const recoverTeamScheduleEmailOperation = async (churchId: string, scheduleId: string, reviewToken: string) =>
  apiFetch<{ success: boolean; found: boolean; operation?: ScheduleEmailOperationStatus }>(
    `api/churches/${churchId}/team-schedules/${scheduleId}/email-operations/recover`,
    { method: "POST", body: JSON.stringify({ reviewToken }) },
  );

export const getTeamScheduleEmailOperations = async (churchId: string, scheduleId: string,
  options: { group?: ScheduleEmailOperationPage["group"]; cursor?: string } = {}) => {
  const params = new URLSearchParams();
  if (options.group) params.set("group", options.group);
  if (options.cursor) params.set("cursor", options.cursor);
  const query = params.toString();
  return apiFetch<{ success: boolean; operations: ScheduleEmailOperationStatus[];
    pages?: Partial<Record<ScheduleEmailOperationPage["group"], Omit<ScheduleEmailOperationPage, "group">>> }>(
    `api/churches/${churchId}/team-schedules/${scheduleId}/email-operations${query ? `?${query}` : ""}`,
  );
};

export const getTeamScheduleEmailOperation = async (churchId: string, scheduleId: string, operationId: string,
  refresh = false) => apiFetch<{ success: boolean; operation: ScheduleEmailOperationStatus }>(
    `api/churches/${churchId}/team-schedules/${scheduleId}/email-operations/${operationId}${refresh ? "?refresh=true" : ""}`,
  );

export const sendTeamSchedule = async (churchId: string, scheduleId: string, reviewToken?: string) =>
  apiFetch<{
    success: boolean;
    sentAt: string;
    notified: number;
    alreadyNotified: number;
    alreadyNotifiedRecipientCount?: number;
    eligibleRecipientCount?: number;
    preferenceSkippedRecipientCount?: number;
    unreachableRecipientCount?: number;
    pendingCount?: number;
    reviewRequiredCount?: number;
    failedCount?: number;
    manualDeliveryReconciliationRequired?: boolean;
    /** Members with no address and no linked account — nobody told them. */
    unreachableMemberIds: string[];
  }>(`api/churches/${churchId}/team-schedules/${scheduleId}/send`, {
    method: "POST",
    body: JSON.stringify(reviewToken ? { reviewToken } : {}),
  });

/**
 * Accept or decline one of the signed-in person's own assignments.
 *
 * Self-scoped server-side: the slot must be held by the member linked to this
 * account, so this cannot answer for anyone else. Writes only the response —
 * declining never removes them from the schedule, because who covers the slot
 * is the owner's call.
 *
 * Returns 409 when the slot moved to someone else between loading the page and
 * answering; refetch rather than retrying.
 */
export const respondToMyAssignment = async (
  churchId: string,
  body: {
    scheduleId: string;
    occurrenceId: string;
    cellKey: string;
    response: "accepted" | "declined";
  },
) =>
  apiFetch<{ success: boolean; response: "accepted" | "declined" }>(
    `api/churches/${churchId}/my-assignments/respond`,
    { method: "POST", body: JSON.stringify(body) },
  );

export type AcceptPendingAssignmentsResponse = {
  success: boolean;
  newlyAccepted: number;
  alreadyAccepted: number;
  alreadyDeclined: number;
  skipped: number;
  failedScheduleCount: number;
  schedules: Array<{
    scheduleId: string;
    status: "updated" | "unchanged" | "skipped" | "failed";
    newlyAccepted: number;
    alreadyAccepted: number;
    alreadyDeclined: number;
    skipped: number;
    errorCode?: string;
  }>;
  authorizationChanged: boolean;
  hasMore: boolean;
  nextCursor: string | null;
};

/**
 * Accepts only unanswered upcoming assignments across all published schedules.
 * The cursor pages server-discovered schedule groups; it never selects an
 * owner, member, or schedule target for the operation.
 */
export const acceptPendingMyAssignments = async (
  churchId: string,
  afterScheduleId?: string | null,
  dateRange?: { start: string; end: string },
) =>
  apiFetch<AcceptPendingAssignmentsResponse>(
    `api/churches/${churchId}/my-assignments/accept-pending`,
    {
      method: "POST",
      body: JSON.stringify({
        ...(afterScheduleId ? { afterScheduleId } : {}),
        ...(dateRange ? { dateRange } : {}),
      }),
    },
  );
export const acceptMyUnansweredAssignments = (churchId: string, afterScheduleId?: string) => apiFetch<VolunteerBulkResult>(
  `api/churches/${churchId}/my-assignments/accept-unanswered`, { method: "POST", body: JSON.stringify(afterScheduleId ? { afterScheduleId } : {}) },
);
export const getMyVolunteerAvailability = (
  churchId: string,
  options: VolunteerAvailabilityReadOptions = {},
) => {
  const query = new URLSearchParams();
  if (options.summary) query.set("summary", "1");
  if (options.includeMemberSnapshot) query.set("includeMemberSnapshot", "1");
  if (options.history) query.set("history", "1");
  if (options.recipientId) query.set("recipientId", options.recipientId);
  const search = query.toString();
  const suffix = search ? `?${search}` : "";
  return apiFetch<VolunteerAvailabilityRead>(
    `api/churches/${churchId}/my-availability${suffix}`,
  );
};
export const submitMyVolunteerAvailability = (
  churchId: string,
  recipientId: string,
  occurrenceAvailability: VolunteerAvailabilityRequest["availability"],
  availabilityRevision: VolunteerAvailabilityRequest["availabilityRevision"],
  clearOccurrenceIds: string[] = [],
) => apiFetch<VolunteerAvailabilitySaveResult>(
  `api/churches/${churchId}/my-availability`, {
    method: "POST",
    body: JSON.stringify({ recipientId, occurrenceAvailability, availabilityRevision, clearOccurrenceIds }),
  },
);
export const updateMySchedulingPreferences = (
  churchId: string,
  preferences: VolunteerSchedulingPreferencesSave,
) => apiFetch<{
  success: boolean;
  schedulingPreferences: VolunteerSchedulingPreferences;
  memberSnapshot: MyScheduleMember;
}>(`api/churches/${churchId}/my-scheduling-preferences`, {
  method: "POST",
  body: JSON.stringify(preferences),
});

export const manageVolunteerPersonalAccess = (churchId: string, memberId: string,
  action: "status" | "prepare" | "replace" | "revoke" | "restore" | "verify-contact/start" | "verify-contact/complete", body: unknown = {}) => apiFetch<{
    success: boolean; status?: string; expiresAt?: number; url?: string; challengeId?: string;
  }>(`api/churches/${churchId}/team-roster-members/${memberId}/personal-access/${action}`,
    action === "status" ? {} : { method: "POST", body: JSON.stringify(body) });

/**
 * Replaces the signed-in person's own blockout dates.
 *
 * Self-scoped server-side — the record written is the one linked to this
 * account — so a schedule-only volunteer can keep their availability current
 * without any teams permission. Only `blockoutDates` is written; nothing else
 * on the member record is touched.
 *
 * Dates they are already scheduled for are accepted. The conflict is surfaced
 * to the volunteer here and to owners in the schedule grid, rather than being
 * refused.
 *
 * `expectedUpdatedAt` is the `updatedAt` of the member record this edit started
 * from, and is required: the write replaces the whole array, so without it an
 * admin's concurrent edit is silently discarded. A mismatch returns 409.
 */
export const updateMyBlockoutDates = async (
  churchId: string,
  blockoutDates: TeamRosterMember["blockoutDates"],
  expectedUpdatedAt: string,
) =>
  apiFetch<{ success: boolean; member: TeamRosterMember; memberSnapshot: MyScheduleMember }>(
    `api/churches/${churchId}/my-blockout-dates`,
    {
      method: "POST",
      body: JSON.stringify({ blockoutDates, expectedUpdatedAt }),
    },
  );

/**
 * Links a member record to an account.
 *
 * Omit `userId` to claim the record for the signed-in account. Pass one to link
 * someone else — the server requires that account to hold an active membership
 * in this church.
 *
 * Links are never inferred from a matching email; addresses are shared between
 * people. This is also the path for anyone who already belongs to the church,
 * since the invite flow rejects an existing member.
 */
export const linkTeamRosterMember = async (
  churchId: string,
  memberId: string,
  userId?: string,
) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/team-roster-members/${memberId}/link`,
    {
      method: "POST",
      body: JSON.stringify(userId ? { userId } : {}),
    },
  );

export const unlinkTeamRosterMember = async (
  churchId: string,
  memberId: string,
) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/team-roster-members/${memberId}/unlink`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const createTeamPosition = async (
  churchId: string,
  body: TeamPositionPayload,
) =>
  apiFetch<{ success: boolean; position: TeamPosition }>(
    `api/churches/${churchId}/team-positions`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const updateTeamPosition = async (
  churchId: string,
  positionId: string,
  body: TeamPositionPayload,
) =>
  apiFetch<{ success: boolean; position: TeamPosition }>(
    `api/churches/${churchId}/team-positions/${positionId}`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const reorderTeamPositions = async (
  churchId: string,
  body: { teamId: string; positionIds: string[] },
) =>
  apiFetch<{ success: boolean; positions: TeamPosition[] }>(
    `api/churches/${churchId}/team-positions/reorder`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const archiveTeamPosition = async (
  churchId: string,
  positionId: string,
) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/team-positions/${positionId}/archive`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const deleteTeamPosition = async (
  churchId: string,
  positionId: string,
) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/team-positions/${positionId}/delete`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const createTeamRole = async (churchId: string, body: TeamRolePayload) =>
  apiFetch<{ success: boolean; role: TeamRole }>(
    `api/churches/${churchId}/team-roles`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const updateTeamRole = async (
  churchId: string,
  roleId: string,
  body: TeamRolePayload,
) =>
  apiFetch<{ success: boolean; role: TeamRole }>(
    `api/churches/${churchId}/team-roles/${roleId}`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const archiveTeamRole = async (churchId: string, roleId: string) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/team-roles/${roleId}/archive`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const deleteTeamRole = async (churchId: string, roleId: string) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/team-roles/${roleId}/delete`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const createTeamQualificationArea = async (
  churchId: string,
  body: TeamQualificationAreaPayload,
) =>
  apiFetch<{ success: boolean; area: TeamQualificationArea }>(
    `api/churches/${churchId}/team-qualification-areas`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const updateTeamQualificationArea = async (
  churchId: string,
  areaId: string,
  body: TeamQualificationAreaPayload,
) =>
  apiFetch<{ success: boolean; area: TeamQualificationArea }>(
    `api/churches/${churchId}/team-qualification-areas/${areaId}`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const archiveTeamQualificationArea = async (
  churchId: string,
  areaId: string,
) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/team-qualification-areas/${areaId}/archive`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const deleteTeamQualificationArea = async (
  churchId: string,
  areaId: string,
) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/team-qualification-areas/${areaId}/delete`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const createTeamQualificationLevel = async (
  churchId: string,
  body: TeamQualificationLevelPayload,
) =>
  apiFetch<{ success: boolean; level: TeamQualificationLevel }>(
    `api/churches/${churchId}/team-qualification-levels`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const updateTeamQualificationLevel = async (
  churchId: string,
  levelId: string,
  body: TeamQualificationLevelPayload,
) =>
  apiFetch<{ success: boolean; level: TeamQualificationLevel }>(
    `api/churches/${churchId}/team-qualification-levels/${levelId}`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const archiveTeamQualificationLevel = async (
  churchId: string,
  levelId: string,
) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/team-qualification-levels/${levelId}/archive`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const deleteTeamQualificationLevel = async (
  churchId: string,
  levelId: string,
) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/team-qualification-levels/${levelId}/delete`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const createTeam = async (churchId: string, body: TeamPayload) =>
  apiFetch<{ success: boolean; team: TeamRecord }>(
    `api/churches/${churchId}/teams`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const updateTeam = async (
  churchId: string,
  teamId: string,
  body: TeamUpdatePayload,
) =>
  apiFetch<{ success: boolean; team: TeamRecord }>(
    `api/churches/${churchId}/teams/${teamId}`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const archiveTeam = async (churchId: string, teamId: string) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/teams/${teamId}/archive`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const deleteTeam = async (churchId: string, teamId: string) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/teams/${teamId}/delete`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const createTeamSchedule = async (
  churchId: string,
  body: TeamSchedulePayload,
) =>
  apiFetch<{ success: boolean; schedule: TeamSchedule }>(
    `api/churches/${churchId}/team-schedules`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const ensureTeamScheduleForPeriod = async (
  churchId: string,
  body: EnsureTeamScheduleForPeriodPayload,
) =>
  apiFetch<{ success: boolean; schedule: TeamSchedule; created: boolean; updated?: boolean }>(
    `api/churches/${churchId}/team-schedules/ensure`,
    { method: "POST", body: JSON.stringify(body) },
  );

export type SchedulingAutomationResponse = {
  success: boolean;
  churchId: string;
  team: { teamId: string; name: string } | null;
  serviceTimeZone: string | null;
  defaults: SchedulingSettingsRecord;
  override: SchedulingSettingsRecord | null;
  effective: SchedulingEffectiveSettings;
  availabilityNotificationChannels?: {
    availabilityRequest: "off" | "email" | "sms" | "both";
    availabilityFollowUp: "off" | "email" | "sms" | "both";
  };
  assignmentNotificationChannels?: {
    assignmentConfirmationFollowUp: "off" | "email" | "sms" | "both";
    upcomingServiceReminder: "off" | "email" | "sms" | "both";
  };
  smsMessagingReady?: boolean;
  smsMessagingReadinessMessage?: string;
  smsServerGateEnabled?: boolean;
  smsServerGateReadinessMessage?: string;
  savedCycle: SchedulingCycleRecord | null;
  savedActions: SchedulingCycleAction[];
  upcomingServiceReminderSummary?: {
    windowDays: number;
    truncated: boolean;
    nextDueAt: string | null;
    queuedMessageCount: number;
    queuedRecipientCount: number;
    queuedAssignmentCount: number;
    providerAcceptedMessageCount: number;
    providerAcceptedAssignmentCount: number;
    suppressedMessageCount: number;
    suppressedAssignmentCount: number;
    retryableMessageCount: number;
    uncertainMessageCount: number;
    commonReasons: { reason: string; count: number }[];
  };
};

export type ChurchMessagingStatusResponse = {
  success: boolean;
  messaging: {
    churchId: string;
    setupStatus: "not_configured" | "setup_pending" | "registration_pending" | "needs_attention" | "ready" | "disabled";
    senderPhoneNumber: string;
    registrationStatus: "not_configured" | "pending" | "approved" | "blocked";
    configurationVerificationStatus: "verified" | "not_verified";
    providerReady: boolean;
    manualSmsEnabled: boolean;
    manualSmsAvailable: boolean;
    automaticSmsAuthorized: boolean;
    automaticSmsServerGateEnabled: boolean;
    automaticSmsAvailable: boolean;
    automaticSmsReadinessMessage: string;
    revision: number;
    updatedAt: string;
    problems: string[];
  };
};

export const getChurchMessagingStatus = async (churchId: string) =>
  apiFetch<ChurchMessagingStatusResponse>(
    `api/churches/${encodeURIComponent(churchId)}/messaging/status`,
  );

export const getSchedulingAutomation = async (
  churchId: string,
  { teamId, periodId, includeActivity }: { teamId?: string; periodId?: string; includeActivity?: boolean } = {},
) => {
  const query = new URLSearchParams();
  if (teamId) query.set("teamId", teamId);
  if (periodId) query.set("period", periodId);
  if (includeActivity !== undefined) query.set("includeActivity", String(includeActivity));
  const suffix = query.toString();
  return apiFetch<SchedulingAutomationResponse>(
    `api/churches/${encodeURIComponent(churchId)}/scheduling-automation${suffix ? `?${suffix}` : ""}`,
  );
};

export const getSchedulingCycle = async (
  churchId: string,
  teamId: string,
  periodId: string,
) => apiFetch<{
  success: boolean;
  savedCycle: SchedulingCycleRecord | null;
  savedActions: SchedulingCycleAction[];
}>(`api/churches/${encodeURIComponent(churchId)}/scheduling-automation/teams/${encodeURIComponent(teamId)}/cycles/${encodeURIComponent(periodId)}`);

export const previewSchedulingCycle = async (
  churchId: string,
  body: {
    teamId: string;
    periodId: string;
    draftDefaults?: SchedulingAutomationSettings;
    draftOverride?: { mode: "inherit" | "customize" | "disabled"; settings?: SchedulingAutomationSettings | null };
  },
) => apiFetch<{
  success: boolean;
  preview: {
    cycle: SchedulingCycleRecord;
    actions: SchedulingCycleAction[];
    requestTiming: { eligible: boolean; status: string; reason: string | null } | null;
  };
  savedCycle: SchedulingCycleRecord | null;
  isUnsavedPreview: boolean;
}>(`api/churches/${encodeURIComponent(churchId)}/scheduling-automation/preview`, {
  method: "POST",
  body: JSON.stringify(body),
});

export const saveChurchSchedulingDefaults = async (
  churchId: string,
  body: {
    settings: SchedulingAutomationSettings;
    revision: number;
    availabilityRequestNotificationChannel?: "off" | "email" | "sms" | "both";
    availabilityFollowUpNotificationChannel?: "off" | "email" | "sms" | "both";
    assignmentConfirmationFollowUpNotificationChannel?: "off" | "email" | "sms" | "both";
    upcomingServiceReminderNotificationChannel?: "off" | "email" | "sms" | "both";
  },
) => apiFetch<{ success: boolean; defaults: SchedulingSettingsRecord }>(
  `api/churches/${encodeURIComponent(churchId)}/scheduling-automation/defaults`,
  { method: "POST", body: JSON.stringify(body) },
);

export const setAvailabilityAutomation = async (
  churchId: string,
  body: {
    enabled: boolean;
    formCreationEnabled: boolean;
    revision: number;
    teamId?: string;
    periodId?: string;
    confirmAlreadyStarted: boolean;
  },
) => apiFetch<{
  success: boolean;
  defaults: import("./authTypes").SchedulingSettingsRecord;
  activationImpact: {
    churchWide: boolean;
    selectedTeamId: string | null;
    selectedPeriodId: string | null;
    selectedPeriodStarted: boolean;
    upcomingActions: import("./authTypes").SchedulingCycleAction[];
    notificationDeliveryEnabled: boolean;
  };
}>(`api/churches/${encodeURIComponent(churchId)}/scheduling-automation/activation`, {
  method: "POST",
  body: JSON.stringify(body),
});

export const setAvailabilityEmailDelivery = async (
  churchId: string,
  body: { enabled: boolean; revision: number; confirmed: boolean },
) => apiFetch<{
  success: boolean;
  defaults: import("./authTypes").SchedulingSettingsRecord;
  availabilitySmsDeliveryEnabled: false;
}>(`api/churches/${encodeURIComponent(churchId)}/scheduling-automation/email-delivery`, {
  method: "POST",
  body: JSON.stringify(body),
});

export const setAutomaticPublishedScheduleNotifications = async (
  churchId: string,
  body: { channel?: "off" | "email" | "sms" | "both"; enabled?: boolean; revision: number; confirmed: boolean },
) => apiFetch<{
  success: boolean;
  defaults: import("./authTypes").SchedulingSettingsRecord;
  availabilitySmsDeliveryEnabled: false;
}>(`api/churches/${encodeURIComponent(churchId)}/scheduling-automation/published-schedule-notifications`, {
  method: "POST",
  body: JSON.stringify(body),
});

export const setAutomaticSmsDeliveryAuthorization = async (
  churchId: string,
  body: { enabled: boolean; revision: number; confirmed: boolean },
) => apiFetch<{
  success: boolean;
  defaults: import("./authTypes").SchedulingSettingsRecord;
}>("api/churches/" + encodeURIComponent(churchId) + "/scheduling-automation/sms-delivery", {
  method: "POST",
  body: JSON.stringify(body),
});

export const setAutomaticDraftPreparation = async (
  churchId: string,
  body: { enabled: boolean; revision: number },
) => apiFetch<{
  success: boolean;
  defaults: import("./authTypes").SchedulingSettingsRecord;
}>(`api/churches/${encodeURIComponent(churchId)}/scheduling-automation/draft-preparation`, {
  method: "POST",
  body: JSON.stringify(body),
});

export const authorizeSchedulingEmailCatchUp = async (
  churchId: string,
  teamId: string,
  actionId: string,
) => apiFetch<{
  success: boolean;
  action: SchedulingCycleAction;
}>(`api/churches/${encodeURIComponent(churchId)}/scheduling-automation/teams/${encodeURIComponent(teamId)}/actions/${encodeURIComponent(actionId)}/catch-up`, {
  method: "POST",
  body: JSON.stringify({ confirmed: true }),
});

export const authorizeSchedulingDraftPreparation = async (
  churchId: string,
  teamId: string,
  actionId: string,
) => apiFetch<{
  success: boolean;
  action: SchedulingCycleAction;
}>(`api/churches/${encodeURIComponent(churchId)}/scheduling-automation/teams/${encodeURIComponent(teamId)}/actions/${encodeURIComponent(actionId)}/authorize-preparation`, {
  method: "POST",
  body: JSON.stringify({ confirmed: true }),
});

export const saveTeamSchedulingOverride = async (
  churchId: string,
  teamId: string,
  body: {
    mode: "inherit" | "customize" | "disabled";
    settings?: SchedulingAutomationSettings | null;
    automaticDraftPreparationMode?: "inherit" | "disabled";
    automaticPublishedScheduleNotificationsMode?: "inherit" | "disabled";
    publishedScheduleNotificationChannelMode?: "inherit" | "override";
    publishedScheduleNotificationChannel?: "off" | "email" | "sms" | "both" | null;
    availabilityRequestNotificationChannelMode?: "inherit" | "override";
    availabilityRequestNotificationChannel?: "off" | "email" | "sms" | "both" | null;
    availabilityFollowUpNotificationChannelMode?: "inherit" | "override";
    availabilityFollowUpNotificationChannel?: "off" | "email" | "sms" | "both" | null;
    assignmentConfirmationFollowUpNotificationChannelMode?: "inherit" | "override";
    assignmentConfirmationFollowUpNotificationChannel?: "off" | "email" | "sms" | "both" | null;
    upcomingServiceReminderNotificationChannelMode?: "inherit" | "override";
    upcomingServiceReminderNotificationChannel?: "off" | "email" | "sms" | "both" | null;
    automaticAssignmentConfirmationFollowUpsMode?: "inherit" | "customize" | "disabled";
    automaticAssignmentConfirmationFollowUpAfterDays?: number | null;
    automaticUpcomingServiceRemindersMode?: "inherit" | "customize" | "disabled";
    automaticUpcomingServiceReminderAfterDays?: number | null;
    revision: number;
  },
) => apiFetch<{ success: boolean; override: SchedulingSettingsRecord }>(
  `api/churches/${encodeURIComponent(churchId)}/scheduling-automation/teams/${encodeURIComponent(teamId)}`,
  { method: "POST", body: JSON.stringify(body) },
);

export const setAssignmentConfirmationFollowUps = async (
  churchId: string,
  body: { enabled: boolean; revision: number; confirmed: boolean },
) => apiFetch<{
  success: boolean;
  defaults: import("./authTypes").SchedulingSettingsRecord;
}>(`api/churches/${encodeURIComponent(churchId)}/scheduling-automation/assignment-confirmation-follow-ups`, {
  method: "POST",
  body: JSON.stringify(body),
});

export const setUpcomingServiceReminders = async (
  churchId: string,
  body: { enabled: boolean; revision: number; confirmed: boolean },
) => apiFetch<{
  success: boolean;
  defaults: import("./authTypes").SchedulingSettingsRecord;
}>(`api/churches/${encodeURIComponent(churchId)}/scheduling-automation/upcoming-service-reminders`, {
  method: "POST",
  body: JSON.stringify(body),
});

export const ensureSchedulingCycle = async (
  churchId: string,
  teamId: string,
  periodId: string,
) => apiFetch<{
  success: boolean;
  cycle: SchedulingCycleRecord;
  actionsCreated: boolean;
}>(`api/churches/${encodeURIComponent(churchId)}/scheduling-automation/teams/${encodeURIComponent(teamId)}/cycles/ensure`, {
  method: "POST",
  body: JSON.stringify({ periodId }),
});

export const updateTeamSchedule = async (
  churchId: string,
  scheduleId: string,
  body: TeamSchedulePayload,
) =>
  apiFetch<{ success: boolean; schedule: TeamSchedule }>(
    `api/churches/${churchId}/team-schedules/${scheduleId}`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const publishTeamSchedule = async (
  churchId: string,
  scheduleId: string,
  publicationReviewRevision?: NonNullable<PublishedScheduleNotificationStatus["publicationReviewRevision"]>,
) =>
  apiFetch<{
    success: boolean;
    schedule: TeamSchedule;
    publicationOutcome?: TeamSchedulePublicationOutcome;
  }>(
    `api/churches/${churchId}/team-schedules/${encodeURIComponent(scheduleId)}/publish`,
    { method: "POST", body: JSON.stringify({ ...(publicationReviewRevision ? { publicationReviewRevision } : {}) }) },
  );

export const unpublishTeamSchedule = async (churchId: string, scheduleId: string) =>
  apiFetch<{ success: boolean; schedule: TeamSchedule }>(
    `api/churches/${churchId}/team-schedules/${encodeURIComponent(scheduleId)}/unpublish`,
    { method: "POST", body: JSON.stringify({}) },
  );

export const archiveTeamSchedule = async (
  churchId: string,
  scheduleId: string,
) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/team-schedules/${scheduleId}/archive`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const deleteTeamSchedule = async (
  churchId: string,
  scheduleId: string,
) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/team-schedules/${scheduleId}/delete`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const updateTeamScheduleAssignment = async (
  churchId: string,
  scheduleId: string,
  body: {
    serviceId: string;
    positionSlotKey: string;
    memberId: string | null;
    guest?: Omit<TeamScheduleGuest, "guestId"> & { guestId?: string };
    serviceDate?: string;
    sourceServiceId?: string;
    sourcePositionSlotKey?: string;
    shadowAction?: "add" | "remove";
    shadowKind?: TeamScheduleShadowKind;
    /** Explicit acknowledgement that the member's blockout overlaps this service. */
    allowBlockout?: boolean;
    /** Explicit acknowledgement that recurring availability excludes this service. */
    allowRecurringAvailability?: boolean;
    /** A server-issued fingerprint for the exact occurrence conflicts reviewed by the operator. */
    confirmedOccurrenceConflictFingerprint?: string;
    /** Restricts a recommendation-based replacement to the same declined primary holder. */
    expectedDeclinedAssignment?: {
      occurrenceId: string;
      cellKey: string;
      originalMemberId: string;
    };
  },
) =>
  apiFetch<{ success: boolean; schedule: TeamSchedule }>(
    `api/churches/${churchId}/team-schedules/${scheduleId}/assignments`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const updateTeamScheduleGuest = async (
  churchId: string,
  scheduleId: string,
  guest: TeamScheduleGuest,
) =>
  apiFetch<{ success: boolean; schedule: TeamSchedule }>(
    `api/churches/${churchId}/team-schedules/${scheduleId}/guests/update`,
    { method: "POST", body: JSON.stringify({ guest }) },
  );

export const removeTeamScheduleGuest = async (
  churchId: string,
  scheduleId: string,
  guestId: string,
) =>
  apiFetch<{ success: boolean; schedule: TeamSchedule }>(
    `api/churches/${churchId}/team-schedules/${scheduleId}/guests/remove`,
    { method: "POST", body: JSON.stringify({ guestId }) },
  );

export const updateTeamScheduleAssignmentsBatch = async (
  churchId: string,
  scheduleId: string,
  body: {
    changes: Array<{
      serviceId: string;
      positionSlotKey: string;
      serviceDate: string;
      expectedCell: TeamScheduleCellAssignment | "";
      assignment: TeamScheduleCellAssignment | "";
    }>;
    skipChangedCells?: boolean;
    confirmedOccurrenceConflictFingerprint?: string;
    operationId?: string;
  },
) =>
  apiFetch<{
    success: boolean;
    schedule: TeamSchedule;
    accepted: Array<{ serviceId: string; positionSlotKey: string }>;
    skipped: Array<{ serviceId: string; positionSlotKey: string }>;
    replayed?: boolean;
  }>(
    `api/churches/${churchId}/team-schedules/${scheduleId}/assignments/batch`,
    { method: "POST", body: JSON.stringify(body) },
  );

export const updateTeamScheduleAssignmentMicrophones = async (
  churchId: string,
  scheduleId: string,
  body: {
    serviceId: string;
    positionSlotKey: string;
    microphoneIds: string[];
  },
) =>
  apiFetch<{ success: boolean; schedule: TeamSchedule }>(
    `api/churches/${churchId}/team-schedules/${scheduleId}/assignment-microphones`,
    { method: "POST", body: JSON.stringify(body) },
  );

export const updateTeamScheduleAssignmentIems = async (
  churchId: string,
  scheduleId: string,
  body: { serviceId: string; positionSlotKey: string; iemIds: string[] },
) =>
  apiFetch<{ success: boolean; schedule: TeamSchedule }>(
    `api/churches/${churchId}/team-schedules/${scheduleId}/assignment-iems`,
    { method: "POST", body: JSON.stringify(body) },
  );

export const addTeamSchedulePositionSlot = async (
  churchId: string,
  scheduleId: string,
  body: { serviceId: string; positionSlotKey: string },
) =>
  apiFetch<{ success: boolean; schedule: TeamSchedule }>(
    `api/churches/${churchId}/team-schedules/${scheduleId}/additional-position-slots`,
    { method: "POST", body: JSON.stringify(body) },
  );

export const removeTeamSchedulePositionSlot = async (
  churchId: string,
  scheduleId: string,
  body: { serviceId: string; positionSlotKey: string },
) =>
  apiFetch<{ success: boolean; schedule: TeamSchedule }>(
    `api/churches/${churchId}/team-schedules/${scheduleId}/additional-position-slots/remove`,
    { method: "POST", body: JSON.stringify(body) },
  );

export const updateTeamScheduleAssignmentSwap = async (
  churchId: string,
  scheduleId: string,
  body: {
    serviceId: string;
    targetPositionSlotKey: string;
    sourcePositionSlotKey: string;
    currentMemberId: string;
    candidateMemberId: string;
    serviceDate?: string;
    /** A server-issued fingerprint for the exact occurrence conflicts reviewed by the operator. */
    confirmedOccurrenceConflictFingerprint?: string;
  },
) =>
  apiFetch<{ success: boolean; schedule: TeamSchedule }>(
    `api/churches/${churchId}/team-schedules/${scheduleId}/assignment-swaps`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const listServicePlans = async (churchId: string) =>
  apiFetch<{ success: boolean; servicePlans: ServicePlanSummary[] }>(
    `api/churches/${churchId}/service-plans`,
    { method: "GET" },
  );

/** Share links come back for an already-published plan so reopening the editor
 * restores them without needing to publish again. */
export type ServicePlanPublicUrls = {
  team: string;
  general?: string;
  currentTeam?: string;
  currentGeneral?: string;
};

export const getServicePlan = async (churchId: string, planKey: string) =>
  apiFetch<{
    success: boolean;
    servicePlan: ServicePlan | null;
    publicUrls?: ServicePlanPublicUrls;
  }>(`api/churches/${churchId}/service-plans/${encodeURIComponent(planKey)}`, {
    method: "GET",
  });

export const getServicePlanPublicSnapshot = async (
  churchId: string,
  planKey: string,
) =>
  apiFetch<{
    success: boolean;
    snapshot: PublicServiceFlowSnapshot | null;
  }>(
    `api/churches/${churchId}/service-plans/${encodeURIComponent(planKey)}/public-snapshot`,
    { method: "GET" },
  );

export const getServicePlanViewer = async (churchId: string, planKey: string) =>
  apiFetch<{
    success: boolean;
    plan: ServicePlan | null;
    snapshot: PublicServiceFlowSnapshot | null;
  }>(
    `api/churches/${churchId}/service-plans/${encodeURIComponent(planKey)}/viewer`,
    { method: "GET" },
  );

export const getServicePlanAssignments = async (
  churchId: string,
  planKey: string,
) =>
  apiFetch<{
    success: boolean;
    assignments: ServicePlanningTeamAssignment[];
    participantOverlay?: ServicePlanParticipantOverlayProjection;
  }>(
    `api/churches/${churchId}/service-plans/${encodeURIComponent(planKey)}/assignments`,
    { method: "GET" },
  );

export const saveServicePlan = async (
  churchId: string,
  planKey: string,
  body: ServicePlanPayload & { saveOperationId?: string },
) =>
  apiFetch<{ success: boolean; servicePlan: ServicePlan }>(
    `api/churches/${churchId}/service-plans/${encodeURIComponent(planKey)}`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export type BulkServicePlanTarget = {
  serviceId: string;
  serviceIds: string[];
  groupId?: string;
  logicalOccurrenceId?: string;
  occurrenceId: string;
  startsAt: string;
  date: string;
};

export const applyServicePlanTemplateBulk = async (
  churchId: string,
  body: {
    templateId?: string;
    useServiceDefaults?: boolean;
    timeZone: string;
    targets: BulkServicePlanTarget[];
    existingPlanMode: "skip";
  },
) =>
  apiFetch<{
    success: boolean;
    created: string[];
    skippedExisting: string[];
    skippedNoTemplate: string[];
    failed: { planKey: string; error: string }[];
  }>(`api/churches/${churchId}/service-plans/apply-template-bulk`, {
    method: "POST",
    body: JSON.stringify(body),
  });

export const publishServicePlan = async (churchId: string, planKey: string) =>
  apiFetch<{
    success: boolean;
    servicePlan: ServicePlan;
    /** Legacy alias for the serving/team link. */
    publicUrl: string;
    teamPublicUrl?: string;
    generalPublicUrl?: string;
    currentTeamPublicUrl?: string;
    currentGeneralPublicUrl?: string;
  }>(
    `api/churches/${churchId}/service-plans/${encodeURIComponent(planKey)}/publish`,
    { method: "POST", body: JSON.stringify({}) },
  );

export type ServicePlanShareVersion = "detailed" | "simple";

export type ServicePlanShareEmailPayload = {
  recipients: string[];
  subject: string;
  message: string;
  shareVersion: ServicePlanShareVersion;
};

export type ServicePlanShareEmailResult = {
  success: boolean;
  sent: number;
  failed: number;
  failedRecipients: string[];
};

export const sendServicePlanShareEmail = async (
  churchId: string,
  planKey: string,
  body: ServicePlanShareEmailPayload,
) =>
  apiFetch<ServicePlanShareEmailResult>(
    `api/churches/${churchId}/service-plans/${encodeURIComponent(planKey)}/email`,
    { method: "POST", body: JSON.stringify(body) },
  );

export const unpublishServicePlan = async (churchId: string, planKey: string) =>
  apiFetch<{ success: boolean; servicePlan: ServicePlan }>(
    `api/churches/${churchId}/service-plans/${encodeURIComponent(planKey)}/unpublish`,
    { method: "POST", body: JSON.stringify({}) },
  );

export const updateServicePlanPublicLive = async (
  churchId: string,
  planKey: string,
  body:
    | { mode: "schedule" }
    | { mode: "manual"; currentElementId: string }
    | { mode: "anchored"; currentElementId: string },
) =>
  apiFetch<{ success: boolean; servicePlan: ServicePlan }>(
    `api/churches/${churchId}/service-plans/${encodeURIComponent(planKey)}/live`,
    { method: "POST", body: JSON.stringify(body) },
  );

export const deleteServicePlan = async (churchId: string, planKey: string) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/service-plans/${encodeURIComponent(planKey)}/delete`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const listServicePlanTemplates = async (churchId: string) =>
  apiFetch<{ success: boolean; templates: ServicePlanTemplate[] }>(
    `api/churches/${churchId}/service-plan-templates`,
    { method: "GET" },
  );

/**
 * Upsert: omit `templateId` to create, pass it to overwrite an existing one.
 * `baseRevision` opts into conflict detection — the server answers 409 (with
 * the latest template in the body) rather than overwriting another editor.
 */
export const saveServicePlanTemplate = async (
  churchId: string,
  body: ServicePlanTemplatePayload & {
    templateId?: string;
    baseRevision?: number;
  },
) =>
  apiFetch<{ success: boolean; template: ServicePlanTemplate }>(
    `api/churches/${churchId}/service-plan-templates`,
    { method: "POST", body: JSON.stringify(body) },
  );

export const deleteServicePlanTemplate = async (
  churchId: string,
  templateId: string,
) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/service-plan-templates/${encodeURIComponent(templateId)}/delete`,
    { method: "POST", body: JSON.stringify({}) },
  );

/** Free-text "Assigned to" values remembered per church, for suggestions —
 * same members+history pattern as Overlays/Credits (see HistorySuggestField). */
export const getServicePlanAssignmentHistory = async (churchId: string) =>
  apiFetch<{ success: boolean; values: string[] }>(
    `api/churches/${churchId}/service-plan-assignment-history`,
    { method: "GET" },
  );

export const saveServicePlanAssignmentHistory = async (
  churchId: string,
  values: string[],
) =>
  apiFetch<{ success: boolean; values: string[] }>(
    `api/churches/${churchId}/service-plan-assignment-history`,
    { method: "POST", body: JSON.stringify({ values }) },
  );

/** Church-wide microphone catalog used by every service plan. */
export const getServicePlanMicrophones = async (churchId: string) =>
  apiFetch<{
    success: boolean;
    microphones: ServicePlanMicrophone[];
    audiences?: ServicePlanMicrophoneAudience[];
  }>(`api/churches/${churchId}/service-plan-microphones`, { method: "GET" });

export const saveServicePlanMicrophones = async (
  churchId: string,
  microphones: ServicePlanMicrophone[],
  audiences: ServicePlanMicrophoneAudience[],
) =>
  apiFetch<{
    success: boolean;
    microphones: ServicePlanMicrophone[];
    audiences?: ServicePlanMicrophoneAudience[];
  }>(`api/churches/${churchId}/service-plan-microphones`, {
    method: "POST",
    body: JSON.stringify({ microphones, audiences }),
  });

/** New equipment catalog; existing microphones remain in their legacy API. */
export const getServiceEquipment = async (churchId: string) =>
  apiFetch<{ success: boolean; equipment: ServiceEquipment[] }>(
    `api/churches/${churchId}/service-equipment`,
    { method: "GET" },
  );

export const saveServiceEquipment = async (
  churchId: string,
  equipment: ServiceEquipment[],
) =>
  apiFetch<{ success: boolean; equipment: ServiceEquipment[] }>(
    `api/churches/${churchId}/service-equipment`,
    { method: "POST", body: JSON.stringify({ equipment }) },
  );

export const createAdminInvite = async (churchId: string, body: JsonBody) =>
  apiFetch<{ success: boolean; invite: ChurchInviteRow }>(
    `api/churches/${churchId}/invites`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

/**
 * Invites a roster member to create an account, binding the invite to their
 * member record so accepting it establishes the link.
 *
 * Access is deliberately minimal and set here rather than by the caller: the
 * generic invite endpoint defaults to `admin` / `full`, which would hand a band
 * member the whole console. A volunteer needs an identity, not permissions —
 * their own schedule becomes visible with the member self-service scope.
 *
 * Requires an admin session server-side, so a teams-editor who is not an admin
 * will be refused.
 */
export const inviteTeamRosterMember = async (
  churchId: string,
  { email, memberId }: { email: string; memberId: string },
) =>
  createAdminInvite(churchId, {
    email,
    memberId,
    role: "member",
    // No Controller access; roster-derived Teams reads remain independent.
    controllerAccess: "none",
    appAccess: "member",
    permissions: { teams: "none", services: "none" },
  });

export const updateChurchInviteAccess = async (
  churchId: string,
  inviteId: string,
  body: JsonBody,
) =>
  apiFetch<{ success: boolean; invite: ChurchInviteRow }>(
    `api/churches/${churchId}/invites/${encodeURIComponent(inviteId)}/access`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const revokeChurchInvite = async (churchId: string, inviteId: string) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/invites/${encodeURIComponent(inviteId)}/revoke`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const removeExpiredChurchInvite = async (
  churchId: string,
  inviteId: string,
) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/invites/${encodeURIComponent(inviteId)}`,
    {
      method: "DELETE",
    },
  );

export const resendChurchInvite = async (churchId: string, inviteId: string) =>
  apiFetch<{ success: boolean; invite: ChurchInviteRow }>(
    `api/churches/${churchId}/invites/${encodeURIComponent(inviteId)}/resend`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const fetchInvitePreview = async (token: string) =>
  apiFetch<{
    success: boolean;
    churchName?: string;
    smsInviteConsentEnabled?: boolean;
  }>(
    `api/invites/preview?${new URLSearchParams({ token }).toString()}`,
    { method: "GET" },
  );

export const fetchInviteSmsContext = async (body: { inviteToken: string; idToken: string }) =>
  apiFetchWithoutAuthRecovery<{
    success: boolean;
    smsInviteConsentEnabled: boolean;
    rosterPhoneNumber?: string;
    smsConsentStatus: "none" | "pending" | "opted_in" | "opted_out";
  }>("api/invites/sms-context", {
    method: "POST",
    body: JSON.stringify(body),
  });

export const acceptInvite = async (body: JsonBody) =>
  apiFetch<{ success: boolean; email?: string; churchId?: string }>(
    "api/invites/accept",
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export type InviteSmsConsentRequest = {
  inviteToken: string;
  idToken: string;
  phoneNumber: string;
  expectedRosterPhoneNumber: string;
  consent: true;
  challengeId: string;
  cancellationToken: string;
};

export const submitInviteSmsConsent = async (
  body: InviteSmsConsentRequest,
) =>
  apiFetchWithoutAuthRecovery<{
    success: boolean;
    outcome:
      | "verification_required"
      | "already_opted_in"
      | "opted_out"
      | "verification_pending"
      | "delivery_uncertain";
    deliveryStatus?: "sending" | "sent" | "failed" | "unknown";
    challengeId?: string;
    cancellationToken?: string;
  }>("api/invites/sms-consent", {
    method: "POST",
    body: JSON.stringify(body),
  });

export const verifyInviteSmsConsent = async (
  body: {
    inviteToken: string;
    idToken: string;
    phoneNumber: string;
    expectedRosterPhoneNumber: string;
    code: string;
    challengeId: string;
  },
) =>
  apiFetchWithoutAuthRecovery<{ success: boolean }>(
    "api/invites/sms-consent/verify",
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const cancelInviteSmsConsent = async (body: {
  inviteToken: string;
  idToken: string;
  phoneNumber: string;
  expectedRosterPhoneNumber: string;
  challengeId: string;
  cancellationToken: string;
}) =>
  apiFetchWithoutAuthRecovery<{ success: boolean; cancelled: boolean }>(
    "api/invites/sms-consent/cancel",
    { method: "POST", body: JSON.stringify(body) },
  );

export const makeAdmin = async (churchId: string, userId: string) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/members/${userId}/make-admin`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const removeAdmin = async (churchId: string, userId: string) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/members/${userId}/remove-admin`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const removeChurchMember = async (churchId: string, userId: string) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/members/${userId}/remove`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const updateChurchMemberAccess = async (
  churchId: string,
  userId: string,
  controllerAccess: ControllerAccess,
  permissions: MemberPermissions,
  accessRevision?: string,
) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/members/${userId}/access`,
    {
      method: "POST",
      body: JSON.stringify({
        controllerAccess,
        appAccess: controllerAccess === "none" ? "member" : controllerAccess,
        permissions,
        ...(accessRevision ? { accessRevision } : {}),
      }),
    },
  );

export const requestAdminAccess = async (churchId: string) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/request-admin-access`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const createWorkstationPairing = async (
  churchId: string,
  body: JsonBody,
) =>
  apiFetch<{ success: boolean; pairing: PairingClient }>(
    `api/churches/${churchId}/workstation-pairings`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const redeemWorkstationPairing = async (body: JsonBody) =>
  apiFetch<RedeemWorkstationPairingResponse>(
    "api/workstation-pairings/redeem",
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const listWorkstations = async (churchId: string) =>
  apiFetch<{ success: boolean; workstations: WorkstationDeviceClient[] }>(
    `api/churches/${churchId}/workstations`,
  );

export const revokeWorkstation = async (churchId: string, deviceId: string) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/workstations/${deviceId}/revoke`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const updateWorkstationOperator = async (
  deviceId: string,
  operatorName: string,
  workstationToken?: string,
) =>
  apiFetch<{ success: boolean; workstation: WorkstationDeviceClient }>(
    `api/workstations/${deviceId}/operator`,
    {
      method: "POST",
      body: JSON.stringify({ operatorName }),
    },
    {
      ...(workstationToken ? { "x-workstation-token": workstationToken } : {}),
    },
  );

export const unlinkWorkstation = async (
  deviceId: string,
  workstationToken?: string,
) =>
  apiFetch<{ success: boolean }>(
    `api/workstations/${deviceId}/unlink`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
    {
      ...(workstationToken ? { "x-workstation-token": workstationToken } : {}),
    },
  );

export const createDisplayPairing = async (churchId: string, body: JsonBody) =>
  apiFetch<{ success: boolean; pairing: PairingClient }>(
    `api/churches/${churchId}/display-pairings`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const sendPairingCodeEmail = async (
  churchId: string,
  body: { kind: "workstation" | "display"; token: string; to: string },
) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/pairing-code-email`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

export const redeemDisplayPairing = async (body: JsonBody) =>
  apiFetch<RedeemDisplayPairingResponse>("api/display-pairings/redeem", {
    method: "POST",
    body: JSON.stringify(body),
  });

export const listDisplayDevices = async (churchId: string) =>
  apiFetch<{ success: boolean; displayDevices: DisplayDeviceClient[] }>(
    `api/churches/${churchId}/display-devices`,
  );

/** Per-screen setting overrides for one paired display, edited from a controller. */
export const updateDisplayDeviceSettings = async (
  churchId: string,
  deviceId: string,
  settings: Record<string, unknown> | null,
) =>
  apiFetch<{ success: boolean; settings: Record<string, unknown> | null }>(
    `api/churches/${churchId}/display-devices/${deviceId}/settings`,
    {
      method: "POST",
      body: JSON.stringify({ settings }),
    },
  );

export const revokeDisplayDevice = async (churchId: string, deviceId: string) =>
  apiFetch<{ success: boolean }>(
    `api/churches/${churchId}/display-devices/${deviceId}/revoke`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );

export const confirmRecoveryRequest = async (token: string) =>
  apiFetch<{ success: boolean; churchId?: string }>("api/recovery/confirm", {
    method: "POST",
    body: JSON.stringify({ token }),
  });

export const inspectPortableImport = async (
  churchId: string,
  type: PortableDataType,
  csv: string,
) =>
  apiFetch<{
    success: boolean;
    headers: string[];
    rowCount: number;
    columnCount: number;
    issues: Array<{ row: number; code: string; message: string }>;
    mapping: Record<string, string>;
    sampleRows: Array<Record<string, string>>;
    columnStats: Record<string, { nonBlank: number; blank: number }>;
  }>(`api/churches/${churchId}/data-transfer/inspect`, {
    method: "POST",
    body: JSON.stringify({ type, csv }),
  });

export const previewPortableImport = async (
  churchId: string,
  type: PortableDataType,
  csv: string,
  mapping: Record<string, string>,
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  options: { destinationTeamId?: string; updateMode?: "merge" | "replace"; clearBlankScalars?: boolean; positionActions?: PortablePositionAction[]; teamActions?: PortableTeamAction[]; memberMatches?: Record<number, string> } = {},
) =>
  apiFetch<{
    success: boolean;
    rows: PortableImportRow[];
    issues: Array<{ row: number; code: string; message: string }>;
    summary: {
      total: number;
      create: number;
      update: number;
      review: number;
      invalid: number;
    };
    previewToken?: string;
    previewCsvHash?: string;
  }>(`api/churches/${churchId}/data-transfer/preview`, {
    method: "POST",
    body: JSON.stringify({ type, csv, mapping, timeZone, ...options }),
  });

export const commitPortableImport = async (
  churchId: string,
  type: PortableDataType,
  approvedRows: Array<{
    row: number;
    action: "create" | "update";
    recordId?: string;
    record: Record<string, string>;
    resolutions?: PortableImportResolution[];
    expectedStateHash?: string;
  }>,
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  options: { destinationTeamId?: string; updateMode?: "merge" | "replace"; clearBlankScalars?: boolean; previewToken?: string; previewCsvHash?: string; mapping?: Record<string, string>; positionActions?: PortablePositionAction[]; teamActions?: PortableTeamAction[]; memberMatches?: Record<number, string> } = {},
) =>
  apiFetch<{
    success: boolean;
    status?: "complete" | "partial" | "failed";
    results: Array<{
      row: number;
      status: "created" | "updated" | "unchanged" | "failed";
      id?: string;
      code?: string;
      message?: string;
    }>;
    summary: { created: number; updated: number; unchanged?: number; failed: number; positionsCreated?: number; teamsCreated?: number };
  }>(`api/churches/${churchId}/data-transfer/commit`, {
    method: "POST",
    body: JSON.stringify({ type, approvedRows, timeZone, ...options }),
  });

export const downloadPortableData = async (
  churchId: string,
  type: PortableDataType | "all",
  template = false,
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
) => {
  const query = new URLSearchParams({
    timeZone,
    ...(template ? { template: "true" } : {}),
  });
  const response = await authenticatedApiFetch(
    `api/churches/${encodeURIComponent(churchId)}/data-transfer/export/${type}?${query.toString()}`,
  );
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as {
      errorMessage?: string;
    } | null;
    throw new Error(
      payload?.errorMessage ||
        "Could not download this file. Check the connection and try again.",
    );
  }
  const disposition = response.headers.get("content-disposition") || "";
  const filename =
    disposition.match(/filename="?([^";]+)"?/i)?.[1] ||
    `${type}${type === "all" ? ".zip" : ".csv"}`;
  return { blob: await response.blob(), filename };
};

export const getIntakeFormDefaults = (churchId: string) =>
  apiFetch<import("./authTypes").IntakeFormDefaultsResponse>(`api/churches/${churchId}/team-intake/defaults`);

export const saveIntakeFormDefaults = (
  churchId: string,
  body: { purpose: "general_intake"; settings: NonNullable<import("./authTypes").IntakeFormDefaults["general_intake"]>; revision: string }
    | { purpose: "team_availability"; settings: NonNullable<import("./authTypes").IntakeFormDefaults["team_availability"]>; revision: string },
) => apiFetch<import("./authTypes").IntakeFormDefaultsResponse>(`api/churches/${churchId}/team-intake/defaults`, {
  method: "POST", body: JSON.stringify(body),
});
