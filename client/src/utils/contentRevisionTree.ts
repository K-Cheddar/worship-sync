export type RevisionTreeMetrics = {
  documentId: string;
  metadataBytes: number;
  nodeEntries: number;
  uniqueRevisionCount: number;
  duplicateNodeEntries: number;
  leafEntries: number;
  uniqueLeafCount: number;
  duplicateLeafEntries: number;
  maxPathDepth: number;
  leaves: Array<{ revisionId: string; deleted: boolean }>;
};

export type ContentRecoveryMetrics = {
  documentCount: number;
  metadataBytes: number;
  maxMetadataBytesPerDocument: number;
  nodeEntries: number;
  maxNodeEntriesPerDocument: number;
  uniqueRevisionCount: number;
  duplicateNodeEntries: number;
  maxDuplicateNodeEntriesPerDocument: number;
  maxDuplicateRatioPerDocument: number;
  leafEntries: number;
  uniqueLeafCount: number;
  duplicateLeafEntries: number;
  complexDocumentCount: number;
};

export type ContentDatabaseHealthClassification =
  | "healthy"
  | "unknown"
  | "abnormal-but-stable"
  | "recovery-required";

export const classifyContentDatabaseHealth = (
  metrics: ContentRecoveryMetrics,
): ContentDatabaseHealthClassification => {
  if (metrics.complexDocumentCount > 0) return "recovery-required";
  if (metrics.duplicateNodeEntries > 0) return "abnormal-but-stable";
  return "healthy";
};

export type LocalRevisionLeaf = {
  documentId: string;
  revisionId: string;
  deleted: boolean;
};

export const MAX_INSPECTION_DOCUMENTS = 100_000;
export const MAX_INSPECTION_NODE_ENTRIES = 1_000_000;
export const MAX_INSPECTION_LEAVES = 50_000;
export const MAX_INSPECTION_METADATA_BYTES = 256 * 1024 * 1024;
export const MAX_SINGLE_METADATA_BYTES = 16 * 1024 * 1024;

/**
 * A large conflict set can be legitimate. Recovery eligibility requires the
 * unusual repeated revision identities seen in the incident, or a very large
 * metadata record with substantial duplication.
 */
export const isPathologicalRevisionTree = (metrics: RevisionTreeMetrics) => {
  const duplicateRatio = metrics.nodeEntries > 0
    ? metrics.duplicateNodeEntries / metrics.nodeEntries
    : 0;
  return (
    metrics.nodeEntries >= 1_000 &&
    metrics.duplicateNodeEntries >= 256 &&
    duplicateRatio >= 0.2
  ) || (
    metrics.metadataBytes >= 2 * 1024 * 1024 &&
    metrics.duplicateNodeEntries >= 128 &&
    duplicateRatio >= 0.05
  );
};

export const summarizeRevisionTree = (
  documentId: string,
  tree: unknown,
  metadataBytes: number,
): RevisionTreeMetrics => {
  if (!Array.isArray(tree)) throw new Error("revision-tree-missing");
  let nodeEntries = 0;
  let maxPathDepth = 0;
  const revisions = new Set<string>();
  const leaves = new Map<string, boolean>();
  const stack: Array<{ position: number; node: unknown; depth: number }> = [];
  for (const branch of tree) {
    const candidate = branch as { pos?: unknown; ids?: unknown };
    if (!Number.isSafeInteger(candidate?.pos) || (candidate.pos as number) < 1 || !candidate.ids) {
      throw new Error("revision-tree-malformed-branch");
    }
    stack.push({ position: candidate.pos as number, node: candidate.ids, depth: 1 });
  }

  while (stack.length) {
    const current = stack.pop()!;
    if (!Array.isArray(current.node) || current.node.length < 3) {
      throw new Error("revision-tree-malformed-node");
    }
    const [hash, rawOptions, rawChildren] = current.node;
    if (typeof hash !== "string" || !hash || !Array.isArray(rawChildren)) {
      throw new Error("revision-tree-malformed-node");
    }
    const options = rawOptions && typeof rawOptions === "object" && !Array.isArray(rawOptions)
      ? rawOptions as { deleted?: unknown }
      : {};
    const revisionId = `${current.position}-${hash}`;
    nodeEntries += 1;
    revisions.add(revisionId);
    if (nodeEntries > MAX_INSPECTION_NODE_ENTRIES) throw new Error("revision-tree-bound-exceeded");
    if (rawChildren.length === 0) {
      const deleted = options.deleted === true;
      const previous = leaves.get(revisionId);
      if (previous !== undefined && previous !== deleted) {
        throw new Error("revision-tree-inconsistent-leaf-state");
      }
      leaves.set(revisionId, deleted);
      maxPathDepth = Math.max(maxPathDepth, current.depth);
      if (leaves.size > MAX_INSPECTION_LEAVES) throw new Error("revision-tree-bound-exceeded");
    } else {
      for (const child of rawChildren) {
        stack.push({
          position: current.position + 1,
          node: child,
          depth: current.depth + 1,
        });
      }
    }
  }

  const leafList = [...leaves].map(([revisionId, deleted]) => ({ revisionId, deleted }));
  return {
    documentId,
    metadataBytes,
    nodeEntries,
    uniqueRevisionCount: revisions.size,
    duplicateNodeEntries: nodeEntries - revisions.size,
    leafEntries: leafList.length + countRepeatedLeaves(tree),
    uniqueLeafCount: leafList.length,
    duplicateLeafEntries: countRepeatedLeaves(tree),
    maxPathDepth,
    leaves: leafList,
  };
};

const countRepeatedLeaves = (tree: unknown) => {
  const counts = new Map<string, number>();
  const stack: Array<{ position: number; node: unknown }> = [];
  for (const branch of tree as unknown[]) {
    const candidate = branch as { pos: number; ids: unknown };
    stack.push({ position: candidate.pos, node: candidate.ids });
  }
  while (stack.length) {
    const current = stack.pop()!;
    const [hash, , children] = current.node as [string, unknown, unknown[]];
    const revisionId = `${current.position}-${hash}`;
    if (children.length === 0) counts.set(revisionId, (counts.get(revisionId) ?? 0) + 1);
    else children.forEach((child) => stack.push({ position: current.position + 1, node: child }));
  }
  return [...counts.values()].reduce((total, count) => total + Math.max(0, count - 1), 0);
};

export const emptyContentRecoveryMetrics = (): ContentRecoveryMetrics => ({
  documentCount: 0,
  metadataBytes: 0,
  maxMetadataBytesPerDocument: 0,
  nodeEntries: 0,
  maxNodeEntriesPerDocument: 0,
  uniqueRevisionCount: 0,
  duplicateNodeEntries: 0,
  maxDuplicateNodeEntriesPerDocument: 0,
  maxDuplicateRatioPerDocument: 0,
  leafEntries: 0,
  uniqueLeafCount: 0,
  duplicateLeafEntries: 0,
  complexDocumentCount: 0,
});
