import type { ServiceTime } from "../types";
import {
  composeServiceTimes,
  getServiceTimeMutationDiff,
  projectLegacyDisplayServiceTimes,
  projectServiceDefinition,
  readLegacyServiceTimes,
  toServiceDefinitionRecord,
  toServicePlanningDetailsRecord,
  toServiceRuntimeRecord,
} from "./serviceTimesPersistence";

const service: ServiceTime = {
  id: "sunday",
  name: "Sunday Service",
  timerType: "countdown",
  reccurence: "weekly",
  time: "10:00",
  dayOfWeek: 0,
  serviceGroupId: "combined",
  positionRequirements: [{ positionId: "camera", count: 1 }],
  defaultPlanTemplateId: "template-a",
  planningCenterServiceTypeId: "pco-type-a",
  color: "#fff",
  background: "#111",
  position: "top-left",
  nameFontSize: 15,
  timeFontSize: 38,
  shouldShowName: false,
  overrideDateTimeISO: "2026-12-07T15:30:00.000Z",
  updatedAt: "2026-12-07T14:00:00.000Z",
};

describe("service time persistence adapter", () => {
  it("composes planning, restricted planning details, and runtime by stable service ID", () => {
    const definition = toServiceDefinitionRecord(service, {
      revision: 3,
      generation: 2,
      updatedAt: "2026-12-07T14:00:00.000Z",
    });
    const details = toServicePlanningDetailsRecord(service, {
      revision: 2,
      updatedAt: "2026-12-07T14:00:00.000Z",
    });
    const runtime = toServiceRuntimeRecord("sunday", service, {
      revision: 7,
      generation: 2,
      updatedAt: "2026-12-07T14:02:00.000Z",
    });

    expect(composeServiceTimes({
      definitions: { sunday: definition },
      planningDetails: { sunday: details },
      runtime: { sunday: runtime },
    })).toEqual([{ ...service, updatedAt: "2026-12-07T14:02:00.000Z" }]);
  });

  it("projects only operational schedule fields to presentation readers", () => {
    const definition = toServiceDefinitionRecord(service, {
      revision: 1,
      generation: 1,
      updatedAt: "2026-12-07T14:00:00.000Z",
    });

    expect(projectServiceDefinition(definition)).toEqual({
      id: "sunday",
      name: "Sunday Service",
      timerType: "countdown",
      reccurence: "weekly",
      time: "10:00",
      dayOfWeek: 0,
    });
    expect(projectServiceDefinition(definition)).not.toHaveProperty("positionRequirements");
    expect(projectServiceDefinition(definition)).not.toHaveProperty("serviceGroupId");
    expect(projectServiceDefinition(definition)).not.toHaveProperty("defaultPlanTemplateId");
    expect(projectServiceDefinition(definition)).not.toHaveProperty("planningCenterServiceTypeId");
  });

  it("bounds the pre-cutover legacy display model to schedule and countdown fields", () => {
    const [displayService] = projectLegacyDisplayServiceTimes([service]);
    expect(displayService).toMatchObject({
      id: "sunday",
      name: "Sunday Service",
      time: "10:00",
      color: "#fff",
      overrideDateTimeISO: service.overrideDateTimeISO,
    });
    expect(displayService).not.toHaveProperty("positionRequirements");
    expect(displayService).not.toHaveProperty("serviceGroupId");
    expect(displayService).not.toHaveProperty("defaultPlanTemplateId");
    expect(displayService).not.toHaveProperty("planningCenterServiceTypeId");
  });

  it("keeps appearance while discarding a live override from an older definition generation", () => {
    const definition = toServiceDefinitionRecord(service, {
      revision: 4,
      generation: 3,
      updatedAt: "2026-12-07T14:00:00.000Z",
    });
    const runtime = toServiceRuntimeRecord("sunday", service, {
      revision: 8,
      generation: 2,
      updatedAt: "2026-12-07T14:02:00.000Z",
    });

    expect(composeServiceTimes({
      definitions: { sunday: definition },
      runtime: { sunday: runtime },
    })).toEqual([{
      id: "sunday",
      name: "Sunday Service",
      timerType: "countdown",
      reccurence: "weekly",
      time: "10:00",
      dayOfWeek: 0,
      color: "#fff",
      background: "#111",
      position: "top-left",
      nameFontSize: 15,
      timeFontSize: 38,
      shouldShowName: false,
      updatedAt: "2026-12-07T14:02:00.000Z",
    }]);
  });

  it("omits tombstoned services and preserves legacy array and document shapes", () => {
    const deleted = toServiceDefinitionRecord(service, {
      revision: 5,
      generation: 4,
      updatedAt: "2026-12-07T14:00:00.000Z",
      deletedAt: "2026-12-07T14:00:01.000Z",
    });

    expect(composeServiceTimes({ definitions: { sunday: deleted } })).toEqual([]);
    expect(readLegacyServiceTimes([service])).toEqual([service]);
    expect(readLegacyServiceTimes({ list: [service] })).toEqual([service]);
    expect(readLegacyServiceTimes({ sunday: service })).toEqual([service]);
    expect(readLegacyServiceTimes(null)).toEqual([]);
  });

  it("classifies editor changes by actual field ownership and ignores the shared timestamp", () => {
    const next = {
      ...service,
      name: "Sunday Worship",
      defaultPlanTemplateId: "template-b",
      overrideDateTimeISO: undefined,
      color: "#f00",
      updatedAt: "2026-12-07T15:00:00.000Z",
    };

    const diff = getServiceTimeMutationDiff([service], [next]);
    expect(diff.definitionChanges.get("sunday")).toEqual({ name: "Sunday Worship" });
    expect(diff.planningDetailsChanges.get("sunday")).toEqual({ defaultPlanTemplateId: "template-b" });
    expect(diff.runtimeChanges.get("sunday")).toEqual({
      overrideDateTimeISO: undefined,
      color: "#f00",
    });
    expect(diff.unknownFields).toEqual(new Set());
  });

  it("classifies create and remove as planning operations unless runtime values were explicitly created", () => {
    const planOnly: ServiceTime = {
      id: "new",
      name: "New Service",
      timerType: "countdown",
      reccurence: "weekly",
      time: "09:00",
    };
    const planCreate = getServiceTimeMutationDiff([], [planOnly]);
    expect(planCreate.added.get("new")).toEqual(planOnly);
    expect(planCreate.runtimeChanges.size).toBe(0);

    const runtimeCreate = getServiceTimeMutationDiff([], [{ ...planOnly, color: "#fff" }]);
    expect(runtimeCreate.added.get("new")).toHaveProperty("color", "#fff");

    const deletion = getServiceTimeMutationDiff([service], []);
    expect(deletion.removed.has("sunday")).toBe(true);
  });

  it("flags unknown synchronized fields instead of assigning them to a storage domain", () => {
    const next = { ...service, leakedPlanningValue: "unexpected" } as ServiceTime;
    const diff = getServiceTimeMutationDiff([service], [next]);
    expect(diff.unknownFields).toEqual(new Set(["leakedPlanningValue"]));
  });
});
