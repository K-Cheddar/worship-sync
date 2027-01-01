import type { TeamService } from "../../../api/authTypes";
import { calculateBulkTemplatePreview } from "./bulkTemplatePreview";

const service = (serviceId: string, defaultPlanTemplateId?: string): TeamService => ({
  serviceId,
  id: serviceId,
  churchId: "church-1",
  name: serviceId,
  timerType: "countdown",
  reccurence: "weekly",
  dayOfWeek: 0,
  time: "10:00",
  ...(defaultPlanTemplateId ? { defaultPlanTemplateId } : {}),
});

const entries = [
  { planKey: "a@2026-10-04", serviceId: "a", occurrenceId: "a@2026-10-04" },
  { planKey: "b@2026-10-04", serviceId: "b", occurrenceId: "b@2026-10-04" },
];

const preview = (options: Partial<Parameters<typeof calculateBulkTemplatePreview>[0]> = {}) =>
  calculateBulkTemplatePreview({
    entries,
    existingPlanKeys: new Set(),
    services: [service("a", "template-a"), service("b", "template-b")],
    useServiceDefaults: true,
    availableTemplateIds: new Set(["template-a", "template-b"]),
    templatesReady: true,
    ...options,
  });

describe("calculateBulkTemplatePreview", () => {
  it("returns the exact eligible occurrences and resolved templates", () => {
    expect(preview().eligibleEntries).toEqual([
      { ...entries[0], templateId: "template-a" },
      { ...entries[1], templateId: "template-b" },
    ]);
    expect(preview().willCreate).toBe(2);
  });

  it("excludes existing plans, missing defaults, and deleted defaults", () => {
    expect(preview({
      existingPlanKeys: new Set(["a@2026-10-04"]),
      services: [service("a", "template-a"), service("b", "deleted-template")],
      availableTemplateIds: new Set(["template-a"]),
    })).toMatchObject({
      total: 2,
      existing: 1,
      unavailableDefault: 1,
      noDefault: 0,
      willCreate: 0,
      eligibleEntries: [],
    });
  });

  it("counts missing defaults only on unplanned occurrences", () => {
    expect(preview({
      existingPlanKeys: new Set(["a@2026-10-04"]),
      services: [service("a"), service("b")],
    })).toMatchObject({ existing: 1, noDefault: 1, willCreate: 0 });
  });

  it("waits for a confirmed template catalog before returning targets", () => {
    expect(preview({ templatesReady: false })).toMatchObject({
      awaitingTemplateList: 2,
      willCreate: 0,
      eligibleEntries: [],
    });
  });

  it("allows any available church template for each selected service", () => {
    expect(preview({
      useServiceDefaults: false,
      templateId: "template-a",
    })).toMatchObject({
      willCreate: 2,
      eligibleEntries: [
        { ...entries[0], templateId: "template-a" },
        { ...entries[1], templateId: "template-a" },
      ],
    });
  });

  it("uses the combined occurrence's primary service default", () => {
    const combined = { planKey: "group:g@2026-10-04", serviceId: "a", groupId: "g" };
    const result = preview({ entries: [combined] });
    expect(result.eligibleEntries).toEqual([{ ...combined, templateId: "template-a" }]);
  });

  it("does not consider a specific template that is absent from the catalog", () => {
    expect(preview({
      useServiceDefaults: false,
      templateId: "removed-template",
    })).toMatchObject({ willCreate: 0, eligibleEntries: [] });
  });
});
