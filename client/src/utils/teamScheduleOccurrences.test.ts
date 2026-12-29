import type { TeamScheduleOccurrence, TeamService } from "../api/authTypes";
import {
  oneTimeServiceInstant,
  oneTimeServiceLocalValue,
  findNextUpcomingOccurrenceId,
  formatOccurrenceRowLabel,
  formatOccurrenceTiming,
  filterServicesWithOccurrencesInRange,
  generateScheduleOccurrences,
  getOccurrenceDate,
  getSharedOccurrenceTiming,
  isOccurrenceOnCalendarDay,
  isOccurrenceToday,
  occurrenceIdsMatch,
  preserveStoredOccurrenceIds,
  resolveOccurrenceIdentity,
  resolveOccurrenceServiceDate,
  serviceDateTimeInTimeZone,
} from "./teamScheduleOccurrences";

const service = (overrides: Partial<TeamService>): TeamService => ({
  id: overrides.serviceId || "service",
  serviceId: overrides.serviceId || "service",
  churchId: "church-1",
  name: "Service",
  timerType: "countdown",
  reccurence: "weekly",
  dayOfWeek: 0,
  time: "10:00",
  ...overrides,
});

describe("one-time service persistence", () => {
  it.each(["2026-11-07T16:30", "2026-11-07T21:30:00.000Z", "2026-11-07T16:30:00-05:00"])("resolves %s in the church timezone", (value) => {
    expect(oneTimeServiceInstant(value, "America/New_York")?.toISOString()).toBe("2026-11-07T21:30:00.000Z");
    expect(oneTimeServiceLocalValue(value, "America/New_York")).toBe("2026-11-07T16:30");
  });

  it("resolves offset-less wall times that include seconds and milliseconds", () => {
    expect(oneTimeServiceInstant("2026-11-07T16:30:15.250", "America/New_York")?.toISOString())
      .toBe("2026-11-07T21:30:15.250Z");
  });

  it("uses church dates near midnight and keeps the existing DST rules", () => {
    expect(oneTimeServiceInstant("2026-11-07T00:30", "America/New_York")?.toISOString()).toBe("2026-11-07T05:30:00.000Z");
    expect(oneTimeServiceInstant("2026-03-08T02:30", "America/New_York")).toBeNull();
    expect(oneTimeServiceInstant("2026-11-01T01:30", "America/New_York")?.toISOString()).toBe("2026-11-01T05:30:00.000Z");
    expect(oneTimeServiceInstant("not-a-date", "America/New_York")).toBeNull();
    const legacy = service({ serviceId: "legacy-local", reccurence: "one_time", dateTimeISO: "2026-11-07T00:30" });
    expect(generateScheduleOccurrences({ services: [legacy], serviceIds: [legacy.serviceId], startDate: "2026-11-07", endDate: "2026-11-07", timeZone: "America/New_York" })).toEqual([
      expect.objectContaining({ occurrenceId: "legacy-local@2026-11-07", serviceDate: "2026-11-07", startsAt: "2026-11-07T05:30:00.000Z" }),
    ]);
  });
});

describe("findNextUpcomingOccurrenceId", () => {
  const occ = (
    occurrenceId: string,
    startsAt: string,
  ): TeamScheduleOccurrence => ({
    occurrenceId,
    serviceId: "s1",
    name: "Service",
    startsAt,
  });
  // Reference = noon on 2026-07-13.
  const ref = new Date("2026-07-13T12:00:00.000Z").getTime();

  it("picks the earliest occurrence on or after the reference time", () => {
    const occurrences = [
      occ("past", "2026-07-05T10:00:00.000Z"),
      occ("later", "2026-07-26T10:00:00.000Z"),
      occ("next", "2026-07-19T10:00:00.000Z"),
    ];
    expect(findNextUpcomingOccurrenceId(occurrences, ref)).toBe("next");
  });

  // Behavior change: the Up next badge now represents the next service that has
  // not started, rather than the earliest service on the current calendar day.
  // This prevents a finished Friday service from masking Sabbath service.
  it("skips a service that already started earlier the same day", () => {
    const occurrences = [occ("today", "2026-07-13T09:00:00.000Z")];
    expect(findNextUpcomingOccurrenceId(occurrences, ref)).toBeNull();
  });

  it("chooses Saturday service after Friday service has started", () => {
    const lateFriday = new Date("2026-07-17T23:59:00.000Z").getTime();
    const occurrences = [
      occ("friday", "2026-07-17T19:30:00.000Z"),
      occ("sabbath", "2026-07-18T10:00:00.000Z"),
    ];

    expect(findNextUpcomingOccurrenceId(occurrences, lateFriday)).toBe(
      "sabbath",
    );
  });

  it("returns null when every occurrence is in the past", () => {
    const occurrences = [
      occ("a", "2026-07-01T10:00:00.000Z"),
      occ("b", "2026-07-05T10:00:00.000Z"),
    ];
    expect(findNextUpcomingOccurrenceId(occurrences, ref)).toBeNull();
  });

  it("ignores unparseable dates", () => {
    const occurrences = [
      occ("bad", "not-a-date"),
      occ("next", "2026-07-14T10:00:00.000Z"),
    ];
    expect(findNextUpcomingOccurrenceId(occurrences, ref)).toBe("next");
  });
});

describe("generateScheduleOccurrences", () => {
  it("expands weekly services inside the schedule range", () => {
    const occurrences = generateScheduleOccurrences({
      services: [
        service({ serviceId: "sunday", name: "Sunday", dayOfWeek: 0 }),
      ],
      serviceIds: ["sunday"],
      startDate: "2026-07-01",
      endDate: "2026-07-31",
    });

    expect(occurrences.map((occurrence) => getOccurrenceDate(occurrence))).toEqual([
      "2026-07-05",
      "2026-07-12",
      "2026-07-19",
      "2026-07-26",
    ]);
  });

  it("keeps a recurring occurrence identity when its configured time changes", () => {
    const previous = generateScheduleOccurrences({
      services: [service({ serviceId: "sabbath", dayOfWeek: 6, time: "10:00" })],
      serviceIds: ["sabbath"],
      startDate: "2026-10-03",
      endDate: "2026-10-03",
      timeZone: "America/New_York",
    })[0];
    const updated = generateScheduleOccurrences({
      services: [service({ serviceId: "sabbath", dayOfWeek: 6, time: "11:00" })],
      serviceIds: ["sabbath"],
      startDate: "2026-10-03",
      endDate: "2026-10-03",
      timeZone: "America/New_York",
    })[0];

    expect(updated.logicalOccurrenceId).toBe(previous.logicalOccurrenceId);
    expect(updated.occurrenceId).toBe(previous.occurrenceId);
    expect(updated.startsAt).not.toBe(previous.startsAt);
  });

  it("keeps same-name, same-time services distinct by service ID", () => {
    const occurrences = generateScheduleOccurrences({
      services: [
        service({ serviceId: "service-one", name: "Worship", time: "10:00" }),
        service({ serviceId: "service-two", name: "Worship", time: "10:00" }),
      ],
      serviceIds: ["service-one", "service-two"],
      startDate: "2026-10-04",
      endDate: "2026-10-04",
      timeZone: "America/New_York",
    });

    expect(occurrences.map(({ occurrenceId }) => occurrenceId)).toEqual([
      "service-one@2026-10-04",
      "service-two@2026-10-04",
    ]);
  });

  it("keeps a one-time schedule occurrence on its configured date despite a countdown override", () => {
    const scheduled = service({
      serviceId: "special",
      reccurence: "one_time",
      dateTimeISO: "2026-11-01T14:00:00.000Z",
      overrideDateTimeISO: "2026-10-15T10:00:00.000Z",
    });
    const occurrences = generateScheduleOccurrences({
      services: [scheduled],
      serviceIds: [scheduled.serviceId],
      startDate: "2026-11-01",
      endDate: "2026-11-01",
      timeZone: "America/New_York",
    });

    expect(occurrences).toHaveLength(1);
    expect(occurrences[0]).toMatchObject({
      logicalOccurrenceId: "special@2026-11-01",
      serviceDate: "2026-11-01",
      startsAt: "2026-11-01T14:00:00.000Z",
    });
  });

  it("uses the church timezone when the operator is in a different timezone", () => {
    const occurrences = generateScheduleOccurrences({
      services: [
        service({
          serviceId: "late-service",
          dayOfWeek: 0,
          time: "22:30",
          serviceGroupId: "sunday-night",
        }),
        service({
          serviceId: "later-service",
          dayOfWeek: 0,
          time: "23:30",
          serviceGroupId: "sunday-night",
        }),
      ],
      serviceIds: ["late-service", "later-service"],
      startDate: "2026-10-04",
      endDate: "2026-10-04",
      timeZone: "America/New_York",
    });

    expect(occurrences).toHaveLength(1);
    expect(occurrences[0]).toMatchObject({
      occurrenceId: "group:sunday-night@2026-10-04",
      serviceDate: "2026-10-04",
      startsAt: "2026-10-05T02:30:00.000Z",
    });
    // The same instant is already Monday in UTC, while the service belongs to
    // Sunday in New York. The operator's calendar date must not define its key.
    expect(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: "UTC",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date(occurrences[0].startsAt)),
    ).toBe("2026-10-05");
  });

  it("omits a recurring service whose spring-forward wall time does not exist", () => {
    const occurrences = generateScheduleOccurrences({
      services: [service({ dayOfWeek: 0, time: "02:30" })],
      serviceIds: ["service"],
      startDate: "2026-03-08",
      endDate: "2026-03-08",
      timeZone: "America/New_York",
    });

    expect(occurrences).toEqual([]);
  });

  it("chooses the earlier instant for an ambiguous fall-back service time", () => {
    const [occurrence] = generateScheduleOccurrences({
      services: [service({ dayOfWeek: 0, time: "01:30" })],
      serviceIds: ["service"],
      startDate: "2026-11-01",
      endDate: "2026-11-01",
      timeZone: "America/New_York",
    });

    expect(occurrence).toMatchObject({
      serviceDate: "2026-11-01",
      startsAt: "2026-11-01T05:30:00.000Z",
    });
  });

  it("generates a large recurring schedule within a bounded time", () => {
    const services = Array.from({ length: 100 }, (_, index) =>
      service({
        serviceId: `service-${index}`,
        dayOfWeek: (index % 7) as NonNullable<TeamService["dayOfWeek"]>,
        time: `${String(6 + (index % 12)).padStart(2, "0")}:00`,
      }),
    );
    const startedAt = Date.now();
    const occurrences = generateScheduleOccurrences({
      services,
      serviceIds: services.map(({ serviceId }) => serviceId),
      startDate: "2026-01-01",
      endDate: "2035-12-31",
      timeZone: "America/New_York",
    });
    const elapsedMs = Date.now() - startedAt;

    if (process.env.WORSHIPSYNC_BENCHMARK_SCHEDULES === "1") {
      console.info(
        `Generated ${occurrences.length} occurrences for 100 services in ${elapsedMs} ms.`,
      );
    }
    expect(occurrences.length).toBeGreaterThan(50_000);
    expect(elapsedMs).toBeLessThan(5_000);
  });

  it("keeps historical occurrences for archived services and skips dates after archive", () => {
    const archivedService = service({
      serviceId: "retired",
      dayOfWeek: 0,
      // After the July 12 service local time in every timezone; before July 19.
      archivedAt: "2026-07-13T00:00:00.000Z",
    });

    const historical = generateScheduleOccurrences({
      services: [archivedService],
      serviceIds: ["retired"],
      startDate: "2026-07-01",
      endDate: "2026-07-12",
    });
    expect(historical.map((occurrence) => getOccurrenceDate(occurrence))).toEqual([
      "2026-07-05",
      "2026-07-12",
    ]);

    const future = generateScheduleOccurrences({
      services: [archivedService],
      serviceIds: ["retired"],
      startDate: "2026-07-13",
      endDate: "2026-07-31",
    });
    expect(future).toEqual([]);
  });

  it("snapshots standalone service position requirements onto each occurrence", () => {
    const positionRequirements = [
      { positionId: "camera", count: 2, minLevelId: "trained" },
    ];
    const occurrences = generateScheduleOccurrences({
      services: [
        service({
          serviceId: "sunday",
          name: "Sunday",
          dayOfWeek: 0,
          positionRequirements,
        }),
      ],
      serviceIds: ["sunday"],
      startDate: "2026-07-01",
      endDate: "2026-07-12",
    });

    expect(occurrences).toHaveLength(2);
    expect(
      occurrences.map((occurrence) => occurrence.positionRequirements),
    ).toEqual([positionRequirements, positionRequirements]);
    expect(occurrences[0].positionRequirements).not.toBe(positionRequirements);
  });

  it("honors multi-weekly service end dates", () => {
    const occurrences = generateScheduleOccurrences({
      services: [
        service({
          serviceId: "midweek",
          name: "Midweek",
          reccurence: "multi_weekly",
          daysOfWeek: [
            { day: 2, time: "18:30" },
            { day: 4, time: "18:30" },
          ],
          endDateISO: "2026-07-09",
        }),
      ],
      serviceIds: ["midweek"],
      startDate: "2026-07-01",
      endDate: "2026-07-31",
    });

    expect(occurrences.map((occurrence) => getOccurrenceDate(occurrence))).toEqual([
      "2026-07-02",
      "2026-07-07",
      "2026-07-09",
    ]);
  });

  it("honors weekly service start and end dates", () => {
    const occurrences = generateScheduleOccurrences({
      services: [
        service({
          serviceId: "summer",
          name: "Summer Series",
          reccurence: "weekly",
          dayOfWeek: 0,
          time: "10:00",
          startDateISO: "2026-07-12",
          endDateISO: "2026-07-26",
        }),
      ],
      serviceIds: ["summer"],
      startDate: "2026-07-01",
      endDate: "2026-07-31",
    });

    expect(occurrences.map((occurrence) => getOccurrenceDate(occurrence))).toEqual([
      "2026-07-12",
      "2026-07-19",
      "2026-07-26",
    ]);
  });

  it("honors monthly service start dates", () => {
    const occurrences = generateScheduleOccurrences({
      services: [
        service({
          serviceId: "prayer",
          name: "Prayer",
          reccurence: "monthly",
          ordinal: 1,
          weekday: 3,
          time: "19:00",
          startDateISO: "2026-08-01",
        }),
      ],
      serviceIds: ["prayer"],
      startDate: "2026-07-01",
      endDate: "2026-09-30",
    });

    expect(occurrences.map((occurrence) => getOccurrenceDate(occurrence))).toEqual([
      "2026-08-05",
      "2026-09-02",
    ]);
  });

  it("expands monthly last weekday services", () => {
    const occurrences = generateScheduleOccurrences({
      services: [
        service({
          serviceId: "prayer",
          name: "Prayer",
          reccurence: "monthly",
          ordinal: 5,
          weekday: 3,
          time: "19:00",
        }),
      ],
      serviceIds: ["prayer"],
      startDate: "2026-07-01",
      endDate: "2026-09-30",
    });

    expect(occurrences.map((occurrence) => getOccurrenceDate(occurrence))).toEqual([
      "2026-07-29",
      "2026-08-26",
      "2026-09-30",
    ]);
  });

  it("merges combined same-day services into one occurrence", () => {
    const occurrences = generateScheduleOccurrences({
      services: [
        service({
          serviceId: "first",
          name: "First Service",
          dayOfWeek: 0,
          time: "09:00",
          serviceGroupId: "sunday-am",
          positionRequirements: [{ positionId: "vocals", count: 2 }],
        }),
        service({
          serviceId: "second",
          name: "Second Service",
          dayOfWeek: 0,
          time: "11:00",
          serviceGroupId: "sunday-am",
          positionRequirements: [
            { positionId: "vocals", count: 3 },
            { positionId: "drums", count: 1 },
          ],
        }),
      ],
      serviceIds: ["first", "second"],
      startDate: "2026-07-05",
      endDate: "2026-07-05",
      timeZone: "America/New_York",
    });

    expect(occurrences).toHaveLength(1);
    const [combined] = occurrences;
    // Stable group-based id, earliest start, joined names, both services covered.
    expect(combined.occurrenceId).toBe("group:sunday-am@2026-07-05");
    expect(combined.groupId).toBe("sunday-am");
    expect(combined.serviceIds).toEqual(["first", "second"]);
    expect(combined.name).toBe("First Service & Second Service");
    expect(combined.startsAt).toBe(occurrences[0].startsAt);
    expect(combined.startsAt).toBe("2026-07-05T13:00:00.000Z");
    // Requirements are the union, keeping the larger count per position.
    expect(combined.positionRequirements).toEqual(
      expect.arrayContaining([
        { positionId: "vocals", count: 3 },
        { positionId: "drums", count: 1 },
      ]),
    );
  });

  it("does not mint a group id when only one combined service is present", () => {
    const occurrences = generateScheduleOccurrences({
      services: [
        service({
          serviceId: "first",
          name: "First Service",
          dayOfWeek: 0,
          time: "09:00",
          serviceGroupId: "sunday-am",
        }),
        service({
          serviceId: "second",
          name: "Second Service",
          dayOfWeek: 0,
          time: "11:00",
          serviceGroupId: "sunday-am",
        }),
      ],
      // Only one of the combined pair is on this schedule — nothing to merge.
      serviceIds: ["first"],
      startDate: "2026-07-05",
      endDate: "2026-07-05",
    });

    expect(occurrences).toHaveLength(1);
    expect(occurrences[0].occurrenceId).not.toContain("group:");
    expect(occurrences[0].groupId).toBeUndefined();
  });

  it("keeps ungrouped same-day services as separate occurrences", () => {
    const occurrences = generateScheduleOccurrences({
      services: [
        service({
          serviceId: "morning",
          name: "Morning",
          dayOfWeek: 0,
          time: "09:00",
          serviceGroupId: "sunday-am",
        }),
        service({
          serviceId: "evening",
          name: "Evening",
          dayOfWeek: 0,
          time: "18:00",
        }),
      ],
      serviceIds: ["morning", "evening"],
      startDate: "2026-07-05",
      endDate: "2026-07-05",
    });

    expect(occurrences.map((occurrence) => occurrence.name)).toEqual([
      "Morning",
      "Evening",
    ]);
    expect(occurrences[1].groupId).toBeUndefined();
  });

  it("filters one-time services outside the schedule range", () => {
    const occurrences = generateScheduleOccurrences({
      services: [
        service({
          serviceId: "retreat",
          name: "Retreat",
          reccurence: "one_time",
          dateTimeISO: "2026-08-01T10:00:00.000Z",
        }),
      ],
      serviceIds: ["retreat"],
      startDate: "2026-07-01",
      endDate: "2026-07-31",
    });

    expect(occurrences).toEqual([]);
  });
});

describe("legacy schedule occurrence compatibility", () => {
  it("resolves actual service dates from the church timezone at UTC month boundaries", () => {
    expect(resolveOccurrenceServiceDate({
      occurrenceId: "watch-night@2026-12-31",
      startsAt: "2027-01-01T04:30:00.000Z",
    }, "America/New_York")).toBe("2026-12-31");
    expect(resolveOccurrenceIdentity({
      occurrenceId: "watch-night@2026-12-31",
      serviceId: "watch-night",
      startsAt: "2027-01-01T04:30:00.000Z",
    }, "America/New_York")?.serviceDate).toBe("2026-12-31");
  });

  it("fails closed when a logical ID date disagrees with the church-local start date", () => {
    const inconsistent = {
      occurrenceId: "sabbath@2026-10-04",
      serviceId: "sabbath",
      startsAt: "2026-10-04T01:00:00.000Z",
    };
    expect(resolveOccurrenceServiceDate(inconsistent, "America/New_York")).toBe("");
    expect(resolveOccurrenceIdentity(inconsistent, "America/New_York")).toBeNull();
  });

  it("uses the actual date for display and preserves the original logical date for moved services", () => {
    const moved = {
      occurrenceId: "sabbath@2026-10-03",
      logicalOccurrenceId: "sabbath@2026-10-03",
      originalServiceDate: "2026-10-03",
      serviceId: "sabbath",
      startsAt: "2026-10-10T14:00:00.000Z",
      serviceDate: "2026-10-10",
    };
    expect(resolveOccurrenceServiceDate(moved, "America/New_York")).toBe("2026-10-10");
    expect(resolveOccurrenceIdentity(moved, "America/New_York")).toMatchObject({
      logicalOccurrenceId: "sabbath@2026-10-03",
      serviceDate: "2026-10-10",
    });
  });

  it("accepts a legacy moved record with an updated service date and unchanged occurrence ID", () => {
    const moved = {
      occurrenceId: "sabbath@2026-10-03",
      serviceId: "sabbath",
      startsAt: "2026-10-10T14:00:00.000Z",
      serviceDate: "2026-10-10",
    };
    expect(resolveOccurrenceServiceDate(moved, "America/New_York")).toBe("2026-10-10");
    expect(resolveOccurrenceIdentity(moved, "America/New_York")?.logicalOccurrenceId)
      .toBe("sabbath@2026-10-03");
  });

  it("rejects malformed explicit dates and retains a valid id-date-only legacy occurrence", () => {
    expect(resolveOccurrenceServiceDate({
      occurrenceId: "sabbath@2026-10-03",
      serviceDate: "2026-02-30",
    }, "America/New_York")).toBe("");
    expect(resolveOccurrenceServiceDate({
      occurrenceId: "sabbath@2026-10-03",
    }, "America/New_York")).toBe("2026-10-03");
  });

  it("requires serviceDate and startsAt to share the church-local date", () => {
    expect(resolveOccurrenceIdentity({
      occurrenceId: "sabbath@2026-10-03",
      logicalOccurrenceId: "sabbath@2026-10-03",
      serviceId: "sabbath",
      name: "Sabbath",
      startsAt: "2026-10-10T14:00:00.000Z",
      serviceDate: "2026-10-03",
    }, "America/New_York")).toBeNull();
  });

  it("preserves a persisted timestamp ID for the same service and local recurrence date", () => {
    const saved = {
      occurrenceId: "sabbath@2026-10-03T14:00:00.000Z",
      serviceId: "sabbath",
      name: "Sabbath",
      startsAt: "2026-10-03T14:00:00.000Z",
    } satisfies TeamScheduleOccurrence;
    const current = {
      occurrenceId: "sabbath@2026-10-03",
      logicalOccurrenceId: "sabbath@2026-10-03",
      serviceId: "sabbath",
      name: "Sabbath",
      startsAt: "2026-10-03T15:00:00.000Z",
      serviceDate: "2026-10-03",
    } satisfies TeamScheduleOccurrence;

    expect(preserveStoredOccurrenceIds([saved], [current], "America/New_York")?.[0].occurrenceId)
      .toBe(saved.occurrenceId);
  });

  it("refuses to rekey a saved group when its membership changes", () => {
    const saved = {
      occurrenceId: "group:combined@2026-10-03",
      serviceId: "school",
      serviceIds: ["school", "worship"],
      groupId: "combined",
      name: "School & Worship",
      startsAt: "2026-10-03T14:00:00.000Z",
      serviceDate: "2026-10-03",
    } satisfies TeamScheduleOccurrence;
    const current = {
      ...saved,
      serviceIds: ["school", "new-worship"],
    };

    expect(preserveStoredOccurrenceIds([saved], [current], "America/New_York")).toBeNull();
  });
});

describe("filterServicesWithOccurrencesInRange", () => {
  const sunday = service({ serviceId: "sunday", name: "Sunday", dayOfWeek: 0 });
  const pastRetreat = service({
    serviceId: "retreat",
    name: "Retreat",
    reccurence: "one_time",
    dateTimeISO: "2026-06-01T10:00:00.000Z",
  });
  const futureRetreat = service({
    serviceId: "future-retreat",
    name: "Future retreat",
    reccurence: "one_time",
    dateTimeISO: "2026-08-01T10:00:00.000Z",
  });

  it("returns services with occurrences in the range", () => {
    const filtered = filterServicesWithOccurrencesInRange({
      services: [sunday, pastRetreat, futureRetreat],
      startDate: "2026-07-01",
      endDate: "2026-08-31",
    });

    expect(filtered.map((item) => item.serviceId)).toEqual([
      "sunday",
      "future-retreat",
    ]);
  });

  it("uses a recurring service's own bounds instead of today's date", () => {
    const summerService = service({
      serviceId: "summer",
      name: "Summer Service",
      startDateISO: "2026-06-01",
      endDateISO: "2026-06-30",
    });

    expect(
      filterServicesWithOccurrencesInRange({
        services: [summerService],
        startDate: "2026-06-01",
        endDate: "2026-06-30",
      }).map((item) => item.serviceId),
    ).toEqual(["summer"]);
    expect(
      filterServicesWithOccurrencesInRange({
        services: [summerService],
        startDate: "2026-07-01",
        endDate: "2026-07-31",
      }),
    ).toEqual([]);
  });

  it("returns an empty list when the range is missing", () => {
    expect(
      filterServicesWithOccurrencesInRange({
        services: [sunday],
        startDate: "",
        endDate: "2026-08-31",
      }),
    ).toEqual([]);
  });
});

describe("getSharedOccurrenceTiming", () => {
  const sundayOccurrences: TeamScheduleOccurrence[] = [
    {
      occurrenceId: "sunday@1",
      serviceId: "sunday",
      name: "Sunday",
      startsAt: "2026-07-05T10:00:00.000Z",
    },
    {
      occurrenceId: "sunday@2",
      serviceId: "sunday",
      name: "Sunday",
      startsAt: "2026-07-12T10:00:00.000Z",
    },
  ];

  it("hoists matching weekday and time when a service has multiple occurrences", () => {
    const shared = getSharedOccurrenceTiming(sundayOccurrences, "UTC");

    expect(shared.sharedWeekday).toBe(
      new Date(sundayOccurrences[0].startsAt).toLocaleString(undefined, {
        timeZone: "UTC",
        weekday: "short",
      }),
    );
    expect(shared.sharedTime).toBe(
      new Date(sundayOccurrences[0].startsAt).toLocaleString(undefined, {
        timeZone: "UTC",
        hour: "numeric",
        minute: "2-digit",
      }),
    );
  });

  it("hoists timing for a single occurrence", () => {
    expect(getSharedOccurrenceTiming([sundayOccurrences[0]], "UTC")).toEqual({
      sharedWeekday: new Date(sundayOccurrences[0].startsAt).toLocaleString(
        undefined,
        { timeZone: "UTC", weekday: "short" },
      ),
      sharedTime: new Date(sundayOccurrences[0].startsAt).toLocaleString(
        undefined,
        { timeZone: "UTC", hour: "numeric", minute: "2-digit" },
      ),
    });
  });

  it("hoists timing for a monthly service with one occurrence in range", () => {
    const powerUpOccurrence: TeamScheduleOccurrence = {
      occurrenceId: "power-up@1",
      serviceId: "power-up",
      name: "Power Up",
      startsAt: "2026-06-03T19:00:00.000Z",
    };
    const shared = getSharedOccurrenceTiming([powerUpOccurrence], "UTC");

    expect(shared.sharedWeekday).toBe(
      new Date(powerUpOccurrence.startsAt).toLocaleString(undefined, {
        timeZone: "UTC",
        weekday: "short",
      }),
    );
    expect(shared.sharedTime).toBe(
      new Date(powerUpOccurrence.startsAt).toLocaleString(undefined, {
        timeZone: "UTC",
        hour: "numeric",
        minute: "2-digit",
      }),
    );
    expect(formatOccurrenceRowLabel(powerUpOccurrence, shared, "UTC")).not.toContain(
      shared.sharedWeekday as string,
    );
  });

  it("keeps varying weekdays in the row labels", () => {
    const shared = getSharedOccurrenceTiming([
      {
        occurrenceId: "midweek@1",
        serviceId: "midweek",
        name: "Midweek",
        startsAt: "2026-07-07T18:30:00.000Z",
      },
      {
        occurrenceId: "midweek@2",
        serviceId: "midweek",
        name: "Midweek",
        startsAt: "2026-07-09T18:30:00.000Z",
      },
    ]);

    expect(shared.sharedWeekday).toBeNull();
    expect(shared.sharedTime).not.toBeNull();
  });

  it("formats occurrences in the church zone even when their UTC date differs", () => {
    const lateSaturday = {
      occurrenceId: "late@2026-10-04T03:30:00.000Z",
      serviceId: "late",
      name: "Late service",
      startsAt: "2026-10-04T03:30:00.000Z",
      serviceDate: "2026-10-03",
    } satisfies TeamScheduleOccurrence;
    const label = formatOccurrenceTiming(lateSaturday, "America/New_York");
    expect(label).toContain("Sat");
    expect(label).toContain("Oct 3");
    expect(label).toContain("11:30 PM");
    expect(getOccurrenceDate(lateSaturday, "America/New_York")).toBe("2026-10-03");
  });
});

describe("serviceDateTimeInTimeZone", () => {
  it("omits spring-forward gaps and uses the earlier fall-back instant", () => {
    expect(serviceDateTimeInTimeZone("2026-03-08", "02:30", "America/New_York"))
      .toBeNull();
    expect(serviceDateTimeInTimeZone("2026-11-01", "01:30", "America/New_York")?.toISOString())
      .toBe("2026-11-01T05:30:00.000Z");
  });
});

describe("formatOccurrenceRowLabel", () => {
  it("omits shared weekday and time from repeated service rows", () => {
    const occurrences: TeamScheduleOccurrence[] = [
      {
        occurrenceId: "sunday@1",
        serviceId: "sunday",
        name: "Sunday",
        startsAt: "2026-07-05T10:00:00.000Z",
      },
      {
        occurrenceId: "sunday@2",
        serviceId: "sunday",
        name: "Sunday",
        startsAt: "2026-07-12T10:00:00.000Z",
      },
    ];
    const shared = getSharedOccurrenceTiming(occurrences);

    expect(formatOccurrenceRowLabel(occurrences[0], shared)).not.toContain(
      new Date(occurrences[0].startsAt).toLocaleString(undefined, {
        weekday: "short",
      }),
    );
    expect(formatOccurrenceRowLabel(occurrences[0], shared)).not.toContain(
      new Date(occurrences[0].startsAt).toLocaleString(undefined, {
        hour: "numeric",
        minute: "2-digit",
      }),
    );
  });

  it("falls back to the full timing label when nothing is shared", () => {
    const occurrence: TeamScheduleOccurrence = {
      occurrenceId: "sunday@1",
      serviceId: "sunday",
      name: "Sunday",
      startsAt: "2026-07-05T10:00:00.000Z",
    };

    expect(
      formatOccurrenceRowLabel(occurrence, {
        sharedWeekday: null,
        sharedTime: null,
      }),
    ).toBe(formatOccurrenceTiming(occurrence));
  });
});

describe("occurrenceIdsMatch", () => {
  const occ = (occurrenceId: string): TeamScheduleOccurrence => ({
    occurrenceId,
    serviceId: occurrenceId,
    name: occurrenceId,
    startsAt: "2026-07-05T10:00:00.000Z",
  });

  it("matches the same ids regardless of order", () => {
    expect(
      occurrenceIdsMatch(
        [occ("first@2026-07-05"), occ("second@2026-07-05")],
        [occ("second@2026-07-05"), occ("first@2026-07-05")],
      ),
    ).toBe(true);
  });

  it("flags drift when grouping changes the id shape", () => {
    expect(
      occurrenceIdsMatch(
        [occ("first@2026-07-05"), occ("second@2026-07-05")],
        [occ("group:sunday-am@2026-07-05")],
      ),
    ).toBe(false);
  });

  it("flags a differing count", () => {
    expect(occurrenceIdsMatch([occ("first@2026-07-05")], [])).toBe(false);
  });
});

describe("isOccurrenceOnCalendarDay", () => {
  const occurrence: TeamScheduleOccurrence = {
    occurrenceId: "svc@2026-07-28T14:00:00.000Z",
    serviceId: "svc",
    name: "Service",
    startsAt: "2026-07-28T14:00:00.000Z",
  };

  it("is true when the reference date is the same calendar day in the timezone", () => {
    expect(
      isOccurrenceOnCalendarDay(
        occurrence,
        "UTC",
        new Date("2026-07-28T08:00:00.000Z"),
      ),
    ).toBe(true);
  });

  it("is false on a different calendar day", () => {
    expect(
      isOccurrenceOnCalendarDay(
        occurrence,
        "UTC",
        new Date("2026-07-27T23:00:00.000Z"),
      ),
    ).toBe(false);
  });
});

describe("isOccurrenceToday", () => {
  const occurrence: TeamScheduleOccurrence = {
    occurrenceId: "svc@2026-07-28T18:00:00.000Z",
    serviceId: "svc",
    name: "Service",
    startsAt: "2026-07-28T18:00:00.000Z",
  };

  it("matches the local calendar day of the reference date", () => {
    expect(isOccurrenceToday(occurrence, "UTC", new Date("2026-07-28T12:00:00Z"))).toBe(
      true,
    );
  });

  it("is false for a different local calendar day", () => {
    expect(isOccurrenceToday(occurrence, "UTC", new Date("2026-07-27T12:00:00Z"))).toBe(
      false,
    );
  });

  it("uses the church day for Today badges across UTC midnight", () => {
    const occurrence = {
      occurrenceId: "svc@2026-10-04T03:30:00.000Z",
      serviceId: "svc",
      name: "Service",
      startsAt: "2026-10-04T03:30:00.000Z",
    } satisfies TeamScheduleOccurrence;
    expect(isOccurrenceToday(occurrence, "America/New_York", new Date("2026-10-04T05:00:00Z"))).toBe(false);
    expect(isOccurrenceToday(occurrence, "Pacific/Auckland", new Date("2026-10-04T05:00:00Z"))).toBe(true);
  });
});
