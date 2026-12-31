import type { ServicePlanTemplate } from "../../types/servicePlan";

export const resolvePrimaryServicePlanTemplate = ({
  templates,
  defaultTemplateId,
  lastUsedTemplateId,
}: {
  templates: ServicePlanTemplate[];
  defaultTemplateId?: string;
  lastUsedTemplateId?: string;
}): ServicePlanTemplate | null => {
  const defaultId = defaultTemplateId?.trim();
  const lastUsedId = lastUsedTemplateId?.trim();

  return (
    (defaultId
      ? templates.find((template) => template.templateId === defaultId)
      : undefined) ||
    (lastUsedId
      ? templates.find((template) => template.templateId === lastUsedId)
      : undefined) ||
    (templates.length === 1 ? templates[0] : null)
  );
};
