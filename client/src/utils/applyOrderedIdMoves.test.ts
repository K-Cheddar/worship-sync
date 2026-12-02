import { applyOrderedIdMutation } from "./applyOrderedIdMoves";

describe("applyOrderedIdMutation", () => {
  it("keeps independent peer additions when replaying an addition", () => {
    expect(applyOrderedIdMutation(["A", "B"], ["A", "B", "C"], ["A", "B", "D"]))
      .toEqual(["A", "B", "C", "D"]);
  });

  it("keeps independent removals when replaying a removal", () => {
    expect(applyOrderedIdMutation(["A", "B", "C"], ["B", "C"], ["A", "C"]))
      .toEqual(["C"]);
  });

  it("places a pending addition beside its surviving anchor after a peer reorder", () => {
    expect(applyOrderedIdMutation(["A", "B", "C"], ["A", "B", "C", "D"], ["C", "A", "B"]))
      .toEqual(["C", "D", "A", "B"]);
  });

  it("preserves a peer move while applying a pending removal", () => {
    expect(applyOrderedIdMutation(["A", "B", "C"], ["A", "C"], ["C", "A", "B"]))
      .toEqual(["C", "A"]);
  });

  it("does not restore peer-deleted membership for a stale reorder", () => {
    expect(applyOrderedIdMutation(["A", "B", "C"], ["C", "A", "B"], ["A", "C"]))
      .toEqual(["C", "A"]);
  });

  it("keeps duplicate notifications idempotent", () => {
    const once = applyOrderedIdMutation(["A", "B"], ["B"], ["A", "B", "C"]);
    expect(applyOrderedIdMutation(["A", "B", "C"], once, ["A", "B", "C"]))
      .toEqual(["B", "C"]);
  });
});
