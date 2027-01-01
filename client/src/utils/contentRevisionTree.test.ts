import {
  classifyContentDatabaseHealth,
  emptyContentRecoveryMetrics,
  isPathologicalRevisionTree,
  summarizeRevisionTree,
} from "./contentRevisionTree";

const classifyTree = (
  metrics: ReturnType<typeof summarizeRevisionTree>,
  complexDocumentCount: number,
) => classifyContentDatabaseHealth({
  ...emptyContentRecoveryMetrics(),
  documentCount: 1,
  metadataBytes: metrics.metadataBytes,
  maxMetadataBytesPerDocument: metrics.metadataBytes,
  nodeEntries: metrics.nodeEntries,
  maxNodeEntriesPerDocument: metrics.nodeEntries,
  uniqueRevisionCount: metrics.uniqueRevisionCount,
  duplicateNodeEntries: metrics.duplicateNodeEntries,
  maxDuplicateNodeEntriesPerDocument: metrics.duplicateNodeEntries,
  maxDuplicateRatioPerDocument: metrics.nodeEntries > 0 ? metrics.duplicateNodeEntries / metrics.nodeEntries : 0,
  leafEntries: metrics.leafEntries,
  uniqueLeafCount: metrics.uniqueLeafCount,
  duplicateLeafEntries: metrics.duplicateLeafEntries,
  complexDocumentCount,
});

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
    expect(classifyTree(metrics, 0)).toBe("healthy");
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
    expect(classifyTree(metrics, 1)).toBe("recovery-required");
  });

  it("allows low-level repeated metadata to continue quietly while marking it abnormal", () => {
    const repeatedBranch = {
      pos: 1,
      ids: ["root", {}, [["leaf", {}, []]]],
    };
    const metrics = summarizeRevisionTree(
      "small-repeated-tree",
      [repeatedBranch, JSON.parse(JSON.stringify(repeatedBranch))],
      256,
    );

    expect(metrics.duplicateNodeEntries).toBeGreaterThan(0);
    expect(isPathologicalRevisionTree(metrics)).toBe(false);
    expect(classifyTree(metrics, 0)).toBe("abnormal-but-stable");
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
