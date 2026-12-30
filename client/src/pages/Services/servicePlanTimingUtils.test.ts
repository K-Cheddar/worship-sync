import {
  applyDurationChange,
  applyElementDurationChange,
  applyElementDurationSecondsChange,
  applyElementRemoval,
  applyElementStartTimeChange,
  applyPlanAnchorStartTime,
  applyStartTimeChange,
  recomputeStartTimesFromAnchor,
} from "./servicePlanTimingUtils";
import type { ServicePlanSection } from "../../types/servicePlan";
import { EMPTY_RICH_TEXT } from "../../types/richText";

type Item = {
  id: string;
  startTime?: string;
  durationMinutes?: number;
  durationSeconds?: number;
};

const items = (rows: Item[]): Item[] => rows;

describe("recomputeStartTimesFromAnchor", () => {
  it("chains each item's start from the previous item's start + duration", () => {
    const result = recomputeStartTimesFromAnchor(
      items([
        { id: "a", durationMinutes: 10 },
        { id: "b", durationMinutes: 30 },
        { id: "c", durationMinutes: 5 },
      ]),
      "09:00",
    );
    expect(result.map((i) => i.startTime)).toEqual(["09:00", "09:10", "09:40"]);
  });

  it("treats a missing duration as zero", () => {
    const result = recomputeStartTimesFromAnchor(
      items([{ id: "a" }, { id: "b", durationMinutes: 15 }]),
      "10:00",
    );
    expect(result.map((i) => i.startTime)).toEqual(["10:00", "10:00"]);
  });

  it("is a no-op when the anchor isn't a valid HH:mm time", () => {
    const original = items([{ id: "a", durationMinutes: 10 }]);
    expect(recomputeStartTimesFromAnchor(original, "not-a-time")).toBe(original);
  });

  it("preserves unchanged item references and the original array when nothing changes", () => {
    const original = items([
      { id: "a", startTime: "09:00", durationMinutes: 10 },
      { id: "b", startTime: "09:10", durationMinutes: 5 },
    ]);
    expect(recomputeStartTimesFromAnchor(original, "09:00")).toBe(original);

    const partlyChanged = items([
      { id: "a", startTime: "09:00", durationMinutes: 10 },
      { id: "b", startTime: "09:12", durationMinutes: 5 },
    ]);
    const result = recomputeStartTimesFromAnchor(partlyChanged, "09:00");
    expect(result).not.toBe(partlyChanged);
    expect(result[0]).toBe(partlyChanged[0]);
    expect(result[1]).not.toBe(partlyChanged[1]);
  });
});

describe("applyDurationChange (duration drives time)", () => {
  it("shifts every later item's start time when an earlier item's duration changes", () => {
    const start = recomputeStartTimesFromAnchor(
      items([
        { id: "a", durationMinutes: 10 },
        { id: "b", durationMinutes: 30 },
        { id: "c", durationMinutes: 5 },
      ]),
      "09:00",
    );
    const result = applyDurationChange(start, 0, 20);
    expect(result.map((i) => ({ id: i.id, startTime: i.startTime, durationMinutes: i.durationMinutes }))).toEqual([
      { id: "a", startTime: "09:00", durationMinutes: 20 },
      { id: "b", startTime: "09:20", durationMinutes: 30 },
      { id: "c", startTime: "09:50", durationMinutes: 5 },
    ]);
  });

  it("leaves earlier items untouched", () => {
    const start = recomputeStartTimesFromAnchor(
      items([
        { id: "a", durationMinutes: 10 },
        { id: "b", durationMinutes: 30 },
      ]),
      "09:00",
    );
    const result = applyDurationChange(start, 1, 5);
    expect(result[0]).toEqual(start[0]);
  });

  it("clamps a negative duration to zero", () => {
    const start = recomputeStartTimesFromAnchor(items([{ id: "a", durationMinutes: 10 }]), "09:00");
    const result = applyDurationChange(start, 0, -5);
    expect(result[0].durationMinutes).toBe(0);
  });
});

describe("applyStartTimeChange (time drives duration)", () => {
  it("stretches the previous item's duration so it ends exactly at the new start time", () => {
    const start = recomputeStartTimesFromAnchor(
      items([
        { id: "a", durationMinutes: 10 },
        { id: "b", durationMinutes: 30 },
        { id: "c", durationMinutes: 5 },
      ]),
      "09:00",
    );
    // Push item b's start from 09:10 to 09:15 -> item a's duration grows to 15.
    const result = applyStartTimeChange(start, 1, "09:15");
    expect(result.map((i) => ({ id: i.id, startTime: i.startTime, durationMinutes: i.durationMinutes }))).toEqual([
      { id: "a", startTime: "09:00", durationMinutes: 15 },
      { id: "b", startTime: "09:15", durationMinutes: 30 },
      { id: "c", startTime: "09:45", durationMinutes: 5 },
    ]);
  });

  it("rewrites durationSeconds too, so later start times use the new duration", () => {
    // Regression: the duration UI always writes durationSeconds, and the
    // recompute prefers it. Updating only durationMinutes left the recompute
    // chaining off the stale seconds, so every later start time was wrong.
    const start = recomputeStartTimesFromAnchor(
      items([
        { id: "a", durationMinutes: 10, durationSeconds: 600 },
        { id: "b", durationMinutes: 30, durationSeconds: 1_800 },
        { id: "c", durationMinutes: 5, durationSeconds: 300 },
      ]),
      "09:00",
    );

    const result = applyStartTimeChange(start, 1, "09:15");

    expect(result[0].durationMinutes).toBe(15);
    expect(result[0].durationSeconds).toBe(900);
    // c must follow b's real end (09:15 + 30m), not the pre-edit chain.
    expect(result.map((i) => i.startTime)).toEqual(["09:00", "09:15", "09:45"]);
  });

  it("moves the whole plan's anchor when the first item's start time changes, without touching durations", () => {
    const start = recomputeStartTimesFromAnchor(
      items([
        { id: "a", durationMinutes: 10 },
        { id: "b", durationMinutes: 30 },
      ]),
      "09:00",
    );
    const result = applyStartTimeChange(start, 0, "10:00");
    expect(result.map((i) => i.startTime)).toEqual(["10:00", "10:10"]);
    expect(result.map((i) => i.durationMinutes)).toEqual([10, 30]);
  });

  it("clamps to a zero-length previous item rather than going negative", () => {
    const start = recomputeStartTimesFromAnchor(
      items([
        { id: "a", durationMinutes: 10 },
        { id: "b", durationMinutes: 30 },
      ]),
      "09:00",
    );
    // Try to move item b's start earlier than item a even starts.
    const result = applyStartTimeChange(start, 1, "08:00");
    expect(result[0].durationMinutes).toBe(0);
  });

  it("keeps the canonical seconds duration when a minute-granular time is unchanged", () => {
    const original = items([
      { id: "a", startTime: "09:00", durationMinutes: 3.08, durationSeconds: 185 },
      { id: "b", startTime: "09:03", durationMinutes: 5, durationSeconds: 300 },
    ]);
    expect(applyStartTimeChange(original, 1, "09:03")).toBe(original);
    expect(original[0].durationSeconds).toBe(185);
  });

  it("uses the next-day boundary when moving an already-after-midnight item", () => {
    const result = applyStartTimeChange(
      items([
        { id: "a", startTime: "23:50", durationMinutes: 20, durationSeconds: 1_200 },
        { id: "b", startTime: "00:10", durationMinutes: 5, durationSeconds: 300 },
        { id: "c", startTime: "00:15", durationMinutes: 5, durationSeconds: 300 },
      ]),
      1,
      "00:15",
    );
    expect(result[0]).toMatchObject({ durationMinutes: 25, durationSeconds: 1_500 });
    expect(result.map((item) => item.startTime)).toEqual(["23:50", "00:15", "00:20"]);
  });
});

describe("section-aware wrappers", () => {
  const section = (id: string, elements: Item[]): ServicePlanSection => ({
    id,
    name: id,
    elements: elements.map((item) => ({
      id: item.id,
      type: "song",
      title: EMPTY_RICH_TEXT,
      startTime: item.startTime,
      durationMinutes: item.durationMinutes,
    })),
  });

  it("chains timing continuously across section boundaries", () => {
    const sections = [
      section("s1", [{ id: "a", durationMinutes: 10 }]),
      section("s2", [{ id: "b", durationMinutes: 20 }]),
    ];
    const withAnchor = applyPlanAnchorStartTime(sections, "09:00");
    expect(withAnchor[0].elements[0].startTime).toBe("09:00");
    expect(withAnchor[1].elements[0].startTime).toBe("09:10");
  });

  it("applyElementDurationChange finds the element across sections and shifts everything after it", () => {
    const sections = applyPlanAnchorStartTime(
      [
        section("s1", [{ id: "a", durationMinutes: 10 }]),
        section("s2", [{ id: "b", durationMinutes: 20 }]),
      ],
      "09:00",
    );
    const result = applyElementDurationChange(sections, "a", 15);
    expect(result[0].elements[0].durationMinutes).toBe(15);
    expect(result[1].elements[0].startTime).toBe("09:15");
  });

  it("keeps a canonical seconds duration while shifting later items", () => {
    const sections = applyPlanAnchorStartTime(
      [
        section("s1", [{ id: "a", durationMinutes: 10 }]),
        section("s2", [{ id: "b", durationMinutes: 20 }]),
      ],
      "09:00",
    );
    const result = applyElementDurationSecondsChange(sections, "a", 90);
    expect(result[0].elements[0]).toMatchObject({ durationSeconds: 90, durationMinutes: 1.5 });
    expect(result[1].elements[0].startTime).toBe("09:01");
  });

  it("applyElementStartTimeChange finds the element across sections and resizes the previous item", () => {
    const sections = applyPlanAnchorStartTime(
      [
        section("s1", [{ id: "a", durationMinutes: 10 }]),
        section("s2", [{ id: "b", durationMinutes: 20 }]),
      ],
      "09:00",
    );
    const result = applyElementStartTimeChange(sections, "b", "09:20");
    expect(result[0].elements[0].durationMinutes).toBe(20);
    expect(result[0].elements[0].durationSeconds).toBe(1200);
    expect(result[1].elements[0].startTime).toBe("09:20");
  });

  it("removes an element and shifts later items to close the timing gap", () => {
    const sections = applyPlanAnchorStartTime(
      [
        section("s1", [
          { id: "a", durationMinutes: 10 },
          { id: "b", durationMinutes: 20 },
        ]),
        section("s2", [{ id: "c", durationMinutes: 5 }]),
      ],
      "09:00",
    );

    const result = applyElementRemoval(sections, "b");

    expect(result.flatMap((section) => section.elements).map((element) => ({
      id: element.id,
      startTime: element.startTime,
    }))).toEqual([
      { id: "a", startTime: "09:00" },
      { id: "c", startTime: "09:10" },
    ]);
  });

  it("returns the same sections when the element id can't be found", () => {
    const sections = [section("s1", [{ id: "a", durationMinutes: 10 }])];
    expect(applyElementDurationChange(sections, "missing", 5)).toBe(sections);
    expect(applyElementStartTimeChange(sections, "missing", "09:00")).toBe(sections);
  });

  it("preserves section and element-array references when timing stays unchanged", () => {
    const sections = applyPlanAnchorStartTime(
      [
        section("s1", [{ id: "a", durationMinutes: 10 }]),
        section("s2", [{ id: "b", durationMinutes: 20 }]),
      ],
      "09:00",
    );
    const firstElements = sections[0].elements;
    const secondElements = sections[1].elements;

    expect(applyPlanAnchorStartTime(sections, "09:00")).toBe(sections);
    expect(applyElementDurationSecondsChange(sections, "a", 600)).toBe(sections);
    expect(applyElementStartTimeChange(sections, "b", "09:10")).toBe(sections);
    expect(sections[0].elements).toBe(firstElements);
    expect(sections[1].elements).toBe(secondElements);
  });

  it("retains unaffected sections while cascading real changes across section boundaries", () => {
    const sections = applyPlanAnchorStartTime(
      [
        section("s1", [{ id: "a", durationMinutes: 10 }]),
        section("s2", [{ id: "b", durationMinutes: 20 }]),
        section("s3", [{ id: "c", durationMinutes: 5 }]),
      ],
      "09:00",
    );
    const result = applyElementDurationSecondsChange(sections, "b", 1_500);

    expect(result).not.toBe(sections);
    expect(result[0]).toBe(sections[0]);
    expect(result[0].elements).toBe(sections[0].elements);
    expect(result[1]).not.toBe(sections[1]);
    expect(result[2]).not.toBe(sections[2]);
    expect(result[2].elements[0].startTime).toBe("09:35");
  });

  it("preserves unaffected sections when an element is removed", () => {
    const first = section("s1", [{ id: "a", durationMinutes: 10 }]);
    const second = section("s2", [{ id: "b", durationMinutes: 20 }]);
    const sections = applyPlanAnchorStartTime([first, second], "09:00");
    const result = applyElementRemoval(sections, "b");
    expect(result[0]).toBe(sections[0]);
    expect(result[0].elements).toBe(sections[0].elements);
    expect(result[1]).not.toBe(sections[1]);
    expect(result[1].elements).toEqual([]);
  });
});
