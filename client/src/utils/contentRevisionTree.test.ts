import {
  isPathologicalRevisionTree,
  summarizeRevisionTree,
} from "./contentRevisionTree";

describe("content revision-tree inspection", () => {
  it("ignores a normal tree with conflicts and tombstones", () => {
    const metrics = summarizeRevisionTree("normal-doc", [
      { pos: 1, ids: ["root", {}, [["live", {}, []], ["deleted", { deleted: true }, []]]] },
    ], 240);

    expect(metrics).toMatchObject({
      nodeEntries: 3,
      uniqueRevisionCount: 3,
      duplicateNodeEntries: 0,
      leafEntries: 2,
      uniqueLeafCount: 2,
      duplicateLeafEntries: 0,
      maxPathDepth: 2,
    });
    expect(isPathologicalRevisionTree(metrics)).toBe(false);
  });

  it("detects substantial repeated nodes without relying on a document ID", () => {
    const repeatedBranch = {
      pos: 1,
      ids: ["root", {}, [["middle", {}, [["leaf", {}, []]]]]],
    };
    const metrics = summarizeRevisionTree(
      "synthetic-doc",
      Array.from({ length: 400 }, () => JSON.parse(JSON.stringify(repeatedBranch))),
      40_000,
    );

    expect(metrics.nodeEntries).toBe(1_200);
    expect(metrics.uniqueRevisionCount).toBe(3);
    expect(metrics.duplicateNodeEntries).toBe(1_197);
    expect(metrics.duplicateLeafEntries).toBe(399);
    expect(isPathologicalRevisionTree(metrics)).toBe(true);
  });

  it("does not classify a large but unique tree as duplicated", () => {
    const chain = ["root", {}, []] as [string, object, unknown[]];
    let current = chain;
    for (let index = 1; index < 1_200; index += 1) {
      const child = [`revision-${index}`, {}, []] as [string, object, unknown[]];
      current[2].push(child);
      current = child;
    }
    const metrics = summarizeRevisionTree("long-history", [{ pos: 1, ids: chain }], 64_000);

    expect(metrics.nodeEntries).toBe(1_200);
    expect(metrics.duplicateNodeEntries).toBe(0);
    expect(isPathologicalRevisionTree(metrics)).toBe(false);
  });

  it("rejects malformed tree metadata instead of treating it as healthy", () => {
    expect(() => summarizeRevisionTree("bad-doc", [{ pos: 0, ids: ["bad"] }], 1)).toThrow();
  });
});
