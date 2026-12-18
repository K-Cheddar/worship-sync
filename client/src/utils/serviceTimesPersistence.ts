import isEqual from "lodash/isEqual";
import type { ServiceTime } from "../types";
import { sortServicesByScheduleOrder } from "./serviceTimes";

export type ServicePersistenceMode = "loading" | "legacy" | "split-v1";

export const SERVICE_PERSISTENCE_PROTOCOL_VERSION = 1;

export const SERVICE_DEFINITION_FIELDS = [
  "id",
  "name",
  "timerType",
  "reccurence",
  "time",
  "dateTimeISO",
  "dayOfWeek",
  "daysOfWeek",
  "startDateISO",
  "endDateISO",
  "ordinal",
  "weekday",
  "archivedAt",
  "createdAt",
] as const satisfies readonly (keyof ServiceTime)[];

export const SERVICE_PLANNING_DETAILS_FIELDS = [
  "positionRequirements",
  "defaultPlanTemplateId",
  "planningCenterServiceTypeId",
  "serviceGroupId",
] as const satisfies readonly (keyof ServiceTime)[];

export const SERVICE_RUNTIME_APPEARANCE_FIELDS = [
  "color",
  "background",
  "position",
  "nameFontSize",
  "timeFontSize",
  "shouldShowName",
] as const satisfies readonly (keyof ServiceTime)[];

export const SERVICE_RUNTIME_TIMING_FIELDS = [
  "overrideDateTimeISO",
] as const satisfies readonly (keyof ServiceTime)[];

export const SERVICE_RUNTIME_FIELDS = [
  ...SERVICE_RUNTIME_APPEARANCE_FIELDS,
  ...SERVICE_RUNTIME_TIMING_FIELDS,
] as const satisfies readonly (keyof ServiceTime)[];

export const SERVICE_TIME_FIELDS = new Set<string>([
  ...SERVICE_DEFINITION_FIELDS,
  ...SERVICE_PLANNING_DETAILS_FIELDS,
  ...SERVICE_RUNTIME_FIELDS,
  "updatedAt",
]);

export type ServiceDefinitionRecord = Pick<
  ServiceTime,
  (typeof SERVICE_DEFINITION_FIELDS)[number]
> & {
  revision: number;
  generation: number;
  updatedAt: string;
  deletedAt: string | null;
};

export type ServicePlanningDetailsRecord = Pick<
  ServiceTime,
  (typeof SERVICE_PLANNING_DETAILS_FIELDS)[number]
> & {
  id: string;
  revision: number;
  updatedAt: string;
};

export type ServiceRuntimeRecord = {
  serviceId: string;
  revision: number;
  updatedAt: string;
  appearance: Partial<Pick<ServiceTime, (typeof SERVICE_RUNTIME_APPEARANCE_FIELDS)[number]>>;
  timing: {
    overrideDateTimeISO: string | null;
    definitionGeneration: number;
  };
};

export type ServiceTimeRecords = {
  definitions: unknown;
  planningDetails?: unknown;
  runtime?: unknown;
};

export type ServiceTimeMutationDiff = {
  added: Map<string, ServiceTime>;
  removed: Set<string>;
  definitionChanges: Map<string, Partial<ServiceTime>>;
  planningDetailsChanges: Map<string, Partial<ServiceTime>>;
  runtimeChanges: Map<string, Partial<ServiceTime>>;
  unknownFields: Set<string>;
};

const objectRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;

const recordsById = (value: unknown): Record<string, Record<string, unknown>> => {
  const record = objectRecord(value);
  if (!record) return {};
  return Object.fromEntries(
    Object.entries(record).flatMap(([key, entry]) => {
      const item = objectRecord(entry);
      return item ? [[key, item]] : [];
    }),
  );
};

const pickFields = <T extends object>(
  source: T,
  fields: readonly (keyof T)[],
): Partial<T> => Object.fromEntries(
  fields
    .filter((field) => source[field] !== undefined)
    .map((field) => [field, source[field]]),
) as Partial<T>;

const newestTimestamp = (...values: Array<string | null | undefined>) =>
  values
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .sort((left, right) => Date.parse(right) - Date.parse(left))[0];

export const readLegacyServiceTimes = (value: unknown): ServiceTime[] => {
  if (Array.isArray(value)) {
    return value.filter(
      (entry): entry is ServiceTime => Boolean(entry) && typeof entry === "object",
    );
  }
  const record = objectRecord(value);
  if (!record) return [];
  if (Array.isArray(record.list)) {
    return record.list.filter(
      (entry): entry is ServiceTime => Boolean(entry) && typeof entry === "object",
    );
  }
  return Object.values(record).filter(
    (entry): entry is ServiceTime =>
      Boolean(entry) && typeof entry === "object" &&
      typeof (entry as ServiceTime).id === "string",
  );
};

/**
 * Bounds the legacy compatibility read used by paired displays before the
 * split protocol is enabled. The old array is still the authority during
 * that window, but the application model exposed to output code contains only
 * schedule and countdown fields.
 */
export const projectLegacyDisplayServiceTimes = (value: unknown): ServiceTime[] =>
  sortServicesByScheduleOrder(readLegacyServiceTimes(value).map((service) => ({
    ...pickFields(service, SERVICE_DEFINITION_FIELDS),
    ...pickFields(service, SERVICE_RUNTIME_FIELDS),
    ...(service.updatedAt ? { updatedAt: service.updatedAt } : {}),
  } as ServiceTime)));

export const projectServiceDefinition = (
  definition: Record<string, unknown>,
): Partial<ServiceTime> => pickFields(
  definition as Partial<ServiceTime>,
  SERVICE_DEFINITION_FIELDS,
);

export const composeServiceTimes = (records: ServiceTimeRecords): ServiceTime[] => {
  const definitions = recordsById(records.definitions);
  const planning = recordsById(records.planningDetails);
  const runtime = recordsById(records.runtime);

  const services = Object.entries(definitions).flatMap(([serviceId, rawDefinition]) => {
    if (rawDefinition.deletedAt != null) return [];
    const definition = projectServiceDefinition(rawDefinition);
    if (definition.id !== serviceId || typeof definition.id !== "string") return [];

    const planningRecord = planning[serviceId];
    const planningFields = planningRecord
      ? pickFields(
        planningRecord as Partial<ServiceTime>,
        SERVICE_PLANNING_DETAILS_FIELDS,
      )
      : {};
    const runtimeRecord = runtime[serviceId];
    const appearance = objectRecord(runtimeRecord?.appearance);
    const appearanceFields = appearance
      ? pickFields(appearance as Partial<ServiceTime>, SERVICE_RUNTIME_APPEARANCE_FIELDS)
      : {};
    const timing = objectRecord(runtimeRecord?.timing);
    const runtimeFields: Partial<ServiceTime> =
      timing !== null && timing.definitionGeneration === rawDefinition.generation &&
      typeof timing.overrideDateTimeISO === "string"
        ? { overrideDateTimeISO: timing.overrideDateTimeISO }
        : {};
    const updatedAt = newestTimestamp(
      typeof rawDefinition.updatedAt === "string" ? rawDefinition.updatedAt : undefined,
      typeof planningRecord?.updatedAt === "string" ? planningRecord.updatedAt : undefined,
      typeof runtimeRecord?.updatedAt === "string" ? runtimeRecord.updatedAt : undefined,
    );

    return [{
      ...definition,
      ...planningFields,
      ...appearanceFields,
      ...runtimeFields,
      ...(updatedAt ? { updatedAt } : {}),
    } as ServiceTime];
  });

  return sortServicesByScheduleOrder(services);
};

export const toServiceDefinitionRecord = (
  service: ServiceTime,
  options: { revision: number; generation: number; updatedAt: string; deletedAt?: string | null },
): ServiceDefinitionRecord => ({
  ...pickFields(service, SERVICE_DEFINITION_FIELDS),
  id: service.id,
  revision: options.revision,
  generation: options.generation,
  updatedAt: options.updatedAt,
  deletedAt: options.deletedAt ?? null,
}) as ServiceDefinitionRecord;

export const toServicePlanningDetailsRecord = (
  service: ServiceTime,
  options: { revision: number; updatedAt: string },
): ServicePlanningDetailsRecord => ({
  ...pickFields(service, SERVICE_PLANNING_DETAILS_FIELDS),
  id: service.id,
  revision: options.revision,
  updatedAt: options.updatedAt,
}) as ServicePlanningDetailsRecord;

export const toServiceRuntimeRecord = (
  serviceId: string,
  service: Partial<ServiceTime>,
  options: { revision: number; generation: number; updatedAt: string },
): ServiceRuntimeRecord => ({
  serviceId,
  revision: options.revision,
  updatedAt: options.updatedAt,
  appearance: pickFields(service, SERVICE_RUNTIME_APPEARANCE_FIELDS),
  timing: {
    overrideDateTimeISO: service.overrideDateTimeISO ?? null,
    definitionGeneration: options.generation,
  },
});

const changedFields = (
  before: Partial<ServiceTime>,
  after: Partial<ServiceTime>,
): Partial<ServiceTime> => Object.fromEntries(
  Object.entries(after).filter(([field, value]) =>
    field !== "updatedAt" && !isEqual(before[field as keyof ServiceTime], value),
  ),
) as Partial<ServiceTime>;

export const getServiceTimeMutationDiff = (
  before: ServiceTime[],
  after: ServiceTime[],
): ServiceTimeMutationDiff => {
  const beforeById = new Map(before.map((service) => [service.id, service]));
  const afterById = new Map(after.map((service) => [service.id, service]));
  const diff: ServiceTimeMutationDiff = {
    added: new Map(),
    removed: new Set(),
    definitionChanges: new Map(),
    planningDetailsChanges: new Map(),
    runtimeChanges: new Map(),
    unknownFields: new Set(),
  };

  for (const [serviceId, next] of afterById) {
    const previous = beforeById.get(serviceId);
    if (!previous) {
      diff.added.set(serviceId, next);
      Object.keys(next).forEach((field) => {
        if (!SERVICE_TIME_FIELDS.has(field)) diff.unknownFields.add(field);
      });
      continue;
    }

    const changes = changedFields(previous, next);
    for (const [field, value] of Object.entries(changes)) {
      if (!SERVICE_TIME_FIELDS.has(field)) {
        diff.unknownFields.add(field);
        continue;
      }
      if ((SERVICE_DEFINITION_FIELDS as readonly string[]).includes(field)) {
        const target = diff.definitionChanges.get(serviceId) ?? {};
        diff.definitionChanges.set(serviceId, { ...target, [field]: value });
      } else if ((SERVICE_PLANNING_DETAILS_FIELDS as readonly string[]).includes(field)) {
        const target = diff.planningDetailsChanges.get(serviceId) ?? {};
        diff.planningDetailsChanges.set(serviceId, { ...target, [field]: value });
      } else if ((SERVICE_RUNTIME_FIELDS as readonly string[]).includes(field)) {
        const target = diff.runtimeChanges.get(serviceId) ?? {};
        diff.runtimeChanges.set(serviceId, { ...target, [field]: value });
      }
    }
  }

  beforeById.forEach((_service, serviceId) => {
    if (!afterById.has(serviceId)) diff.removed.add(serviceId);
  });

  return diff;
};
