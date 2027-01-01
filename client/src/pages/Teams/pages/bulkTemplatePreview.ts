import type { TeamService } from "../../../api/authTypes";

export type BulkTemplatePreviewEntry = {
  planKey: string;
  serviceId: string;
};

/**
 * Preview the exact occurrence set that can be sent to the create-only API.
 * Default resolution deliberately follows the occurrence's primary service,
 * which is also the service the server uses for a combined occurrence.
 */
export const calculateBulkTemplatePreview = <T extends BulkTemplatePreviewEntry>({
  entries,
  existingPlanKeys,
  services,
  useServiceDefaults,
  templateId,
  availableTemplateIds,
  templatesReady,
}: {
  entries: T[];
  existingPlanKeys: ReadonlySet<string>;
  services: TeamService[];
  useServiceDefaults: boolean;
  templateId?: string;
  availableTemplateIds: ReadonlySet<string>;
  templatesReady: boolean;
}) => {
  const servicesById = new Map(services.map((service) => [service.serviceId, service]));
  const eligibleEntries: Array<T & { templateId: string }> = [];
  let existing = 0;
  let noDefault = 0;
  let unavailableDefault = 0;
  let awaitingTemplateList = 0;

  for (const entry of entries) {
    if (existingPlanKeys.has(entry.planKey)) {
      existing += 1;
      continue;
    }
    if (!templatesReady) {
      awaitingTemplateList += 1;
      continue;
    }

    if (useServiceDefaults) {
      const assignedTemplateId = servicesById.get(entry.serviceId)?.defaultPlanTemplateId?.trim();
      if (!assignedTemplateId) {
        noDefault += 1;
        continue;
      }
      if (!availableTemplateIds.has(assignedTemplateId)) {
        unavailableDefault += 1;
        continue;
      }
      eligibleEntries.push({ ...entry, templateId: assignedTemplateId });
      continue;
    }

    if (!templateId || !availableTemplateIds.has(templateId)) continue;
    eligibleEntries.push({ ...entry, templateId });
  }

  return {
    total: entries.length,
    existing,
    noDefault,
    unavailableDefault,
    awaitingTemplateList,
    eligibleEntries,
    willCreate: eligibleEntries.length,
  };
};
