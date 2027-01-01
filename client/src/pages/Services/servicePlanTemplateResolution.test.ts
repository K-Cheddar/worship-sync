import type { ServicePlanTemplate } from "../../types/servicePlan";
import { resolvePrimaryServicePlanTemplate } from "./servicePlanTemplateResolution";

const template = (
  templateId: string,
  serviceId?: string,
): ServicePlanTemplate => ({
  templateId,
  churchId: "church-1",
  name: templateId,
  ...(serviceId ? { serviceId } : {}),
  sections: [],
});

describe("resolvePrimaryServicePlanTemplate", () => {
  it("uses an explicit default from another service before last-used history", () => {
    const result = resolvePrimaryServicePlanTemplate({
      templates: [template("default", "service-2"), template("last-used")],
      defaultTemplateId: "default",
      lastUsedTemplateId: "last-used",
    });

    expect(result?.templateId).toBe("default");
  });

  it("uses last-used history when there is no explicit default", () => {
    const result = resolvePrimaryServicePlanTemplate({
      templates: [template("first"), template("last-used")],
      lastUsedTemplateId: "last-used",
    });

    expect(result?.templateId).toBe("last-used");
  });

  it("uses last-used history when its template is associated with another service", () => {
    const result = resolvePrimaryServicePlanTemplate({
      templates: [template("first"), template("last-used", "service-2")],
      lastUsedTemplateId: "last-used",
    });

    expect(result?.templateId).toBe("last-used");
  });

  it("ignores missing history and falls back to the only church template", () => {
    const result = resolvePrimaryServicePlanTemplate({
      templates: [template("only", "service-2")],
      lastUsedTemplateId: "deleted",
    });

    expect(result?.templateId).toBe("only");
  });

  it("returns no primary when multiple applicable templates remain", () => {
    const result = resolvePrimaryServicePlanTemplate({
      templates: [template("one"), template("two")],
    });

    expect(result).toBeNull();
  });
});
