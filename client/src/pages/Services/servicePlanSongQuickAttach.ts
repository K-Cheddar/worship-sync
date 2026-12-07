import {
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

export type ServicePlanSongAttachmentIntent = {
  churchId: string;
  planKey: string;
  sectionId: string;
  elementId: string;
  referenceId: string;
  operationId: string;
};

export const createServicePlanSongAttachmentIntent = (
  churchId: string,
  planKey: string,
  sectionId: string,
  createId: () => string,
): ServicePlanSongAttachmentIntent => ({
  churchId,
  planKey,
  sectionId: sectionId || `section-${createId()}`,
  elementId: `song-item-${createId()}`,
  referenceId: `song-ref-${createId()}`,
  operationId: `song-attach-${createId()}`,
});

export type ServicePlanSongQuickAttachDependencies = {
  loadPlan: typeof getServicePlan;
  savePlan: typeof saveServicePlan;
  isOwnerCurrent: () => boolean;
};

const getPlan = async (
  churchId: string,
  planKey: string,
  dependencies: ServicePlanSongQuickAttachDependencies,
) => {
  if (!dependencies.isOwnerCurrent()) {
    throw new Error("Your account or church changed. Reopen the song to attach it.");
  }
  const result = await dependencies.loadPlan(churchId, planKey);
  if (!dependencies.isOwnerCurrent()) {
    throw new Error("Your account or church changed. Reopen the song to attach it.");
  }
  const plan = result.servicePlan;
  if (!plan || plan.planKey !== planKey || plan.churchId !== churchId) {
    throw new Error("This service plan is no longer available. Choose another plan.");
  }
  return plan;
};

const hasAttachment = (
  plan: ServicePlan,
  songId: string,
  referenceId: string,
) => plan.sections.some((section) => section.elements.some((element) =>
  getServicePlanElementSongRefs(element).some((reference) =>
    reference.kind === "library" &&
    reference.songId === songId &&
    reference.id === referenceId,
  ),
));

const isRevisionConflict = (error: unknown) =>
  Boolean(error && typeof error === "object" && "status" in error && error.status === 409);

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
  sectionId: string,
  song: DBItem,
  referenceId: string,
  elementId: string,
): ServicePlanSection[] => {
  const songReference: ServicePlanSongReference = {
    ...libraryServicePlanSongRef(song),
    id: referenceId,
  };
  const emptySongElement = createEmptyServicePlanElement("song");
  const newElement = {
    ...emptySongElement,
    id: elementId,
    title: plainTextToRichText(song.name),
    ...getServicePlanSongReferencesUpdate(
      emptySongElement,
      [songReference],
    ),
  };

  if (!plan.sections.length) {
    const section = {
      ...createEmptyServicePlanSection("Service"),
      id: sectionId,
      elements: [newElement],
    };
    return [section];
  }

  let sectionFound = false;
  const sections = plan.sections.map((section) => {
    if (section.id !== sectionId) return section;
    sectionFound = true;
    return { ...section, elements: [...section.elements, newElement] };
  });
  if (!sectionFound) {
    throw new Error("This section changed while you were choosing a destination. Review the plan and try again.");
  }
  return sections;
};

/**
 * Add one library song as a new plan item. Each retry uses the same occurrence
 * IDs, so an acknowledged-but-lost response cannot create a duplicate. A
 * revision conflict reloads the full plan and reapplies the local addition,
 * preserving unrelated changes made by another editor.
 */
export const attachSongToServicePlan = async (
  song: DBItem,
  intent: ServicePlanSongAttachmentIntent,
  dependencies: ServicePlanSongQuickAttachDependencies = {
    loadPlan: getServicePlan,
    savePlan: saveServicePlan,
    isOwnerCurrent: () => true,
  },
): Promise<ServicePlan> => {
  if (song.type !== "song" || !song.name.trim()) {
    throw new Error("Choose a saved song before attaching it.");
  }
  let plan = await getPlan(intent.churchId, intent.planKey, dependencies);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (hasAttachment(plan, song._id, intent.referenceId)) return plan;
    const sections = appendSongToSection(
      plan,
      intent.sectionId,
      song,
      intent.referenceId,
      intent.elementId,
    );
    const baseRevision = Number.isSafeInteger(plan.revision) && (plan.revision ?? 0) >= 0
      ? plan.revision ?? 0
      : 0;

    if (!dependencies.isOwnerCurrent()) {
      throw new Error("Your account or church changed. Reopen the song to attach it.");
    }
    try {
      const response = await dependencies.savePlan(
        intent.churchId,
        intent.planKey,
        { ...toPayload(plan, sections), baseRevision, saveOperationId: intent.operationId },
      );
      if (!dependencies.isOwnerCurrent()) {
        throw new Error("The plan was saved, but your account or church changed before confirmation.");
      }
      if (hasAttachment(response.servicePlan, song._id, intent.referenceId)) {
        return response.servicePlan;
      }
      throw new Error("The plan save completed without confirming the song. Reopen the plan to review it.");
    } catch (saveError) {
      const latest = await getPlan(intent.churchId, intent.planKey, dependencies);
      if (hasAttachment(latest, song._id, intent.referenceId)) return latest;
      if (!isRevisionConflict(saveError) || attempt > 0) throw saveError;
      plan = latest;
    }
  }

  throw new Error("The plan changed while saving. Review the current plan and try again.");
};
