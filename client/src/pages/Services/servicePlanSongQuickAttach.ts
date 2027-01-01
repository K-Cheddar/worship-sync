import {
  AuthApiError,
  getServicePlan,
  saveServicePlan,
} from "../../api/auth";
import type { DBItem } from "../../types";
import { plainTextToRichText } from "../../types/richText";
import {
  getServicePlanElementSongRefs,
  type ServicePlan,
  type ServicePlanPayload,
  type ServicePlanSection,
  type ServicePlanSongReference,
} from "../../types/servicePlan";
import { libraryServicePlanSongRef } from "../../integrations/servicePlanning/formatSongTitleWithKey";
import {
  createEmptyServicePlanElement,
  createEmptyServicePlanSection,
} from "./servicePlanDraftUtils";
import { getServicePlanSongReferencesUpdate } from "./servicePlanSongAttachmentUtils";

export type ServicePlanSongAttachmentDestination =
  | { kind: "existing-section"; sectionId: string }
  | { kind: "initially-empty-plan"; sectionId: string };

export type ServicePlanSongAttachmentIntent = {
  ownerKey: string;
  churchId: string;
  planKey: string;
  songId: string;
  destination: ServicePlanSongAttachmentDestination;
  /** Materialized section ID, including the generated ID for an empty plan. */
  sectionId: string;
  elementId: string;
  referenceId: string;
  operationId: string;
  /** Identity of the saved plan selected when this durable intent was created. */
  expectedPlanInstanceId?: string | null;
  expectedPlanCreatedAt?: string | null;
};

export const createServicePlanSongAttachmentIntent = (
  ownerKey: string,
  churchId: string,
  planKey: string,
  songId: string,
  destination: ServicePlanSongAttachmentDestination,
  createId: () => string,
  planIdentity?: { planInstanceId?: string | null; createdAt?: string },
): ServicePlanSongAttachmentIntent => {
  const sectionId = destination.kind === "initially-empty-plan"
    ? `section-${createId()}`
    : destination.sectionId;
  return {
    ownerKey,
    churchId,
    planKey,
    songId,
    destination: { ...destination, sectionId },
    sectionId,
    elementId: `song-item-${createId()}`,
    referenceId: `song-ref-${createId()}`,
    operationId: `song-attach-${createId()}`,
    expectedPlanInstanceId: planIdentity?.planInstanceId ?? null,
    expectedPlanCreatedAt: planIdentity?.createdAt ?? null,
  };
};

export type ServicePlanSongAttachmentErrorOutcome =
  | "not-attempted"
  | "pre-commit-failure"
  | "uncertain"
  | "destination-invalidated"
  | "owner-retired";

export class ServicePlanSongAttachmentError extends Error {
  outcome: ServicePlanSongAttachmentErrorOutcome;

  constructor(message: string, outcome: ServicePlanSongAttachmentErrorOutcome) {
    super(message);
    this.name = "ServicePlanSongAttachmentError";
    this.outcome = outcome;
  }
}

export type ServicePlanSongQuickAttachDependencies = {
  loadPlan: typeof getServicePlan;
  savePlan: typeof saveServicePlan;
  isOwnerCurrent: (intent: ServicePlanSongAttachmentIntent) => boolean;
  beforeSave?: () => void | Promise<void>;
};

export type ServicePlanSongAttachmentLocation = {
  referenceId: string;
  sectionId: string;
  sectionName: string;
};

export const findServicePlanSongAttachment = (
  plan: ServicePlan,
  songId: string,
  referenceIds: string[],
): ServicePlanSongAttachmentLocation | null => {
  const referenceIdSet = new Set(referenceIds);
  for (const section of plan.sections) {
    for (const element of section.elements) {
      const reference = getServicePlanElementSongRefs(element).find((candidate) =>
        candidate.kind === "library" && candidate.songId === songId &&
        Boolean(candidate.id && referenceIdSet.has(candidate.id)),
      );
      if (reference?.id) {
        return {
          referenceId: reference.id,
          sectionId: section.id,
          sectionName: section.name,
        };
      }
    }
  }
  return null;
};

const getPlan = async (
  intent: ServicePlanSongAttachmentIntent,
  dependencies: ServicePlanSongQuickAttachDependencies,
  afterWriteAttempt: boolean,
) => {
  const failureOutcome = afterWriteAttempt ? "uncertain" : "not-attempted";
  if (!dependencies.isOwnerCurrent(intent)) {
    throw new ServicePlanSongAttachmentError(
      "Your account or church changed. Reopen the song to attach it.",
      "owner-retired",
    );
  }

  let result;
  try {
    result = await dependencies.loadPlan(intent.churchId, intent.planKey);
  } catch (error) {
    throw new ServicePlanSongAttachmentError(
      error instanceof Error ? error.message : "This service plan could not be loaded.",
      !dependencies.isOwnerCurrent(intent)
        ? "owner-retired"
        : error instanceof AuthApiError && error.status === 404
          ? "destination-invalidated"
          : failureOutcome,
    );
  }

  if (!dependencies.isOwnerCurrent(intent)) {
    throw new ServicePlanSongAttachmentError(
      "Your account or church changed. Reopen the song to attach it.",
      "owner-retired",
    );
  }

  const plan = result.servicePlan;
  if (!plan || plan.planKey !== intent.planKey || plan.churchId !== intent.churchId) {
    throw new ServicePlanSongAttachmentError(
      "This service plan is no longer available. Choose another plan.",
      "destination-invalidated",
    );
  }
  return plan;
};

const isRevisionConflict = (error: unknown) =>
  Boolean(error && typeof error === "object" && "status" in error && error.status === 409);

const isDestinationInvalidatedError = (error: unknown) =>
  error instanceof AuthApiError && error.code === "SERVICE_PLAN_DESTINATION_INVALIDATED";

const isConfirmedPreCommitFailure = (error: unknown) =>
  error instanceof AuthApiError && [400, 401, 403, 404, 409, 422].includes(error.status ?? 0);

const assertDestinationIsCurrent = (
  plan: ServicePlan,
  intent: ServicePlanSongAttachmentIntent,
) => {
  if (intent.destination.kind === "initially-empty-plan") {
    if (plan.sections.length === 0) return;
    throw new ServicePlanSongAttachmentError(
      "This plan now has sections. Choose a section before attaching the song.",
      "destination-invalidated",
    );
  }
  if (plan.sections.some((section) => section.id === intent.destination.sectionId)) return;
  throw new ServicePlanSongAttachmentError(
    "The selected section was removed. Choose a current section before attaching the song.",
    "destination-invalidated",
  );
};

const toPayload = (
  plan: ServicePlan,
  sections: ServicePlanSection[],
): ServicePlanPayload => ({
  serviceId: plan.serviceId,
  ...(plan.serviceIds?.length ? { serviceIds: plan.serviceIds } : {}),
  ...(plan.groupId ? { groupId: plan.groupId } : {}),
  date: plan.date,
  name: plan.name,
  ...(plan.startsAt ? { startsAt: plan.startsAt } : {}),
  ...(plan.timezone ? { timezone: plan.timezone } : {}),
  sections,
  ...(plan.sourceImport ? { sourceImport: plan.sourceImport } : {}),
  ...(plan.clonedFromPlanKey ? { clonedFromPlanKey: plan.clonedFromPlanKey } : {}),
});

const appendSongToSection = (
  plan: ServicePlan,
  intent: ServicePlanSongAttachmentIntent,
  song: DBItem,
) => {
  const songReference: ServicePlanSongReference = {
    ...libraryServicePlanSongRef(song),
    id: intent.referenceId,
  };
  const emptySongElement = createEmptyServicePlanElement("song");
  const newElement = {
    ...emptySongElement,
    id: intent.elementId,
    title: plainTextToRichText(song.name),
    ...getServicePlanSongReferencesUpdate(
      emptySongElement,
      [songReference],
    ),
  };

  if (intent.destination.kind === "initially-empty-plan") {
    return [{
      ...createEmptyServicePlanSection("Service"),
      id: intent.sectionId,
      elements: [newElement],
    }];
  }

  return plan.sections.map((section) => section.id === intent.destination.sectionId
    ? { ...section, elements: [...section.elements, newElement] }
    : section);
};

/**
 * Add one library song as a new plan item. A retry reuses the same intent and
 * checks the original and superseded reference IDs before writing. Revision
 * conflicts rebase onto the latest plan while preserving unrelated edits.
 */
export const attachSongToServicePlan = async (
  song: DBItem,
  intent: ServicePlanSongAttachmentIntent,
  dependencies: ServicePlanSongQuickAttachDependencies = {
    loadPlan: getServicePlan,
    savePlan: saveServicePlan,
    isOwnerCurrent: () => true,
  },
  options: { priorReferenceIds?: string[] } = {},
): Promise<ServicePlan> => {
  if (song.type !== "song" || !song.name.trim() || song._id !== intent.songId) {
    throw new ServicePlanSongAttachmentError(
      "Choose the saved song this attachment was started for.",
      "not-attempted",
    );
  }

  const referenceIds = [intent.referenceId, ...(options.priorReferenceIds ?? [])];
  let plan = await getPlan(intent, dependencies, false);
  if (!Object.prototype.hasOwnProperty.call(intent, "expectedPlanInstanceId") ||
    !Object.prototype.hasOwnProperty.call(intent, "expectedPlanCreatedAt")) {
    throw new ServicePlanSongAttachmentError(
      "This saved attachment needs review. Choose a current plan before attaching the song again.",
      "destination-invalidated",
    );
  }
  const selectedPlanStillMatches = (candidate: ServicePlan) =>
    (candidate.planInstanceId ?? null) === intent.expectedPlanInstanceId &&
    (candidate.createdAt ?? null) === intent.expectedPlanCreatedAt;
  if (!selectedPlanStillMatches(plan)) {
    throw new ServicePlanSongAttachmentError(
      "This service plan was replaced. Choose a current destination before attaching the song.",
      "destination-invalidated",
    );
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (findServicePlanSongAttachment(plan, song._id, referenceIds)) return plan;
    assertDestinationIsCurrent(plan, intent);

    const baseRevision = Number.isSafeInteger(plan.revision) && (plan.revision ?? 0) >= 0
      ? plan.revision ?? 0
      : 0;

    if (!dependencies.isOwnerCurrent(intent)) {
      throw new ServicePlanSongAttachmentError(
        "Your account or church changed. Reopen the song to attach it.",
        "owner-retired",
      );
    }

    try {
      await dependencies.beforeSave?.();
    } catch (error) {
      throw new ServicePlanSongAttachmentError(
        error instanceof Error ? error.message : "Could not save attachment recovery details.",
        "not-attempted",
      );
    }

    // Recovery persistence can wait on IndexedDB or another window's lock.
    // Revalidate the originating dialog/session after that checkpoint so a
    // retired owner cannot start a new plan mutation.
    if (!dependencies.isOwnerCurrent(intent)) {
      throw new ServicePlanSongAttachmentError(
        "Your account or church changed. Reopen the song to attach it.",
        "owner-retired",
      );
    }

    let response;
    try {
      response = await dependencies.savePlan(
        intent.churchId,
        intent.planKey,
        {
          ...toPayload(plan, appendSongToSection(plan, intent, song)),
          baseRevision,
          expectedPlanInstanceId: intent.expectedPlanInstanceId,
          expectedPlanCreatedAt: intent.expectedPlanCreatedAt,
          saveOperationId: intent.operationId,
        },
      );
    } catch (saveError) {
      if (isDestinationInvalidatedError(saveError)) {
        throw new ServicePlanSongAttachmentError(
          "This service plan changed or was deleted. Choose a current plan before attaching the song.",
          "destination-invalidated",
        );
      }
      let latest: ServicePlan | null = null;
      try {
        latest = await getPlan(intent, dependencies, true);
      } catch (readError) {
        if (readError instanceof ServicePlanSongAttachmentError && readError.outcome === "owner-retired") {
          throw readError;
        }
        if (readError instanceof ServicePlanSongAttachmentError && readError.outcome === "destination-invalidated") {
          throw readError;
        }
        if (!isConfirmedPreCommitFailure(saveError)) {
          throw new ServicePlanSongAttachmentError(
            saveError instanceof Error ? saveError.message : "The attachment result is still being checked.",
            "uncertain",
          );
        }
      }

      if (latest && !selectedPlanStillMatches(latest)) {
        throw new ServicePlanSongAttachmentError(
          "This service plan was replaced. Choose a current destination before attaching the song.",
          "destination-invalidated",
        );
      }

      if (latest && findServicePlanSongAttachment(latest, song._id, referenceIds)) return latest;

      if (isRevisionConflict(saveError) && latest) {
        try {
          assertDestinationIsCurrent(latest, intent);
        } catch (error) {
          throw error;
        }
        if (attempt === 0) {
          plan = latest;
          continue;
        }
      }

      if (isConfirmedPreCommitFailure(saveError)) {
        throw new ServicePlanSongAttachmentError(
          saveError instanceof Error ? saveError.message : "The plan was not changed. You can retry the attachment.",
          "pre-commit-failure",
        );
      }

      throw new ServicePlanSongAttachmentError(
        saveError instanceof Error ? saveError.message : "The attachment result is uncertain. Reload the plan before trying again.",
        "uncertain",
      );
    }

    if (!dependencies.isOwnerCurrent(intent)) {
      throw new ServicePlanSongAttachmentError(
        "The plan save may have completed, but this dialog session has ended. Reopen the song to check the saved plan.",
        "owner-retired",
      );
    }

    if (findServicePlanSongAttachment(response.servicePlan, song._id, referenceIds)) {
      return response.servicePlan;
    }

    const latest = await getPlan(intent, dependencies, true);
    if (findServicePlanSongAttachment(latest, song._id, referenceIds)) return latest;
    throw new ServicePlanSongAttachmentError(
      "The plan save completed without confirming the song. Reload the plan before trying again.",
      "uncertain",
    );
  }

  throw new ServicePlanSongAttachmentError(
    "The plan changed while saving. Review the current plan and try again.",
    "pre-commit-failure",
  );
};
