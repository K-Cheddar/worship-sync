import { countDistinctScheduledPeople } from "./scheduleRoster";

describe("countDistinctScheduledPeople", () => {
  it("counts primary, shadow, and reverse-shadow training assignments once per person", () => {
    expect(countDistinctScheduledPeople({
      "sunday-1": {
        worship: {
          primaryMemberId: "member-1",
          shadows: [
            { memberId: "trainee-1", kind: "shadow" },
            { memberId: "member-2", kind: "reverse_shadow" },
          ],
        },
        "sound-1": {
          primaryMemberId: "member-1",
          shadows: [{ memberId: "trainee-1", kind: "shadow" }],
        },
      },
    })).toBe(3);
  });

  it("returns zero when the schedule has no assignments", () => {
    expect(countDistinctScheduledPeople(undefined)).toBe(0);
    expect(countDistinctScheduledPeople({})).toBe(0);
  });
});
