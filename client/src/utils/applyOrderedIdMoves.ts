const longestCommonSubsequenceIds = (left: string[], right: string[]) => {
  const lengths = Array.from({ length: left.length + 1 }, () =>
    Array<number>(right.length + 1).fill(0),
  );
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      lengths[i][j] = left[i] === right[j]
        ? lengths[i + 1][j + 1] + 1
        : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const result = new Set<string>();
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      result.add(left[i]);
      i += 1;
      j += 1;
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return result;
};

/** Place locally moved or added IDs relative to surviving anchors in the latest list. */
export function applyOrderedIdMoves(baseOrder: string[], desiredOrder: string[], latestIds: string[]) {
  const before = new Set(baseOrder);
  const after = new Set(desiredOrder);
  const retained = new Set(latestIds);
  const latestOrder = [...latestIds];
  const desiredExisting = desiredOrder.filter((id) => before.has(id));
  const baseKept = baseOrder.filter((id) => after.has(id));
  const stableIds = longestCommonSubsequenceIds(baseKept, desiredExisting);
  const localMovedOrAdded = new Set(
    desiredOrder.filter((id) => !before.has(id) || !stableIds.has(id)),
  );

  const moveGroups: Array<{ ids: string[]; start: number; end: number }> = [];
  let currentGroup: { ids: string[]; start: number; end: number } | null = null;
  desiredOrder.forEach((id, index) => {
    if (localMovedOrAdded.has(id) && retained.has(id)) {
      if (!currentGroup) {
        currentGroup = { ids: [], start: index, end: index };
        moveGroups.push(currentGroup);
      }
      currentGroup.ids.push(id);
      currentGroup.end = index;
      return;
    }
    currentGroup = null;
  });

  const movingIds = new Set(moveGroups.flatMap((group) => group.ids));
  for (const id of movingIds) {
    const existingIndex = latestOrder.indexOf(id);
    if (existingIndex >= 0) latestOrder.splice(existingIndex, 1);
  }

  const insertGroup = (group: typeof moveGroups[number]) => {
    const nextAnchor = desiredOrder
      .slice(group.end + 1)
      .find((candidate) => stableIds.has(candidate) && latestOrder.includes(candidate));
    if (nextAnchor) {
      latestOrder.splice(latestOrder.indexOf(nextAnchor), 0, ...group.ids);
      return;
    }
    const previousAnchor = desiredOrder
      .slice(0, group.start)
      .reverse()
      .find((candidate) => stableIds.has(candidate) && latestOrder.includes(candidate));
    if (previousAnchor) {
      latestOrder.splice(latestOrder.indexOf(previousAnchor) + 1, 0, ...group.ids);
      return;
    }
    latestOrder.push(...group.ids);
  };

  // Inserting right-to-left preserves the order of separate groups that share a fixed anchor.
  for (const group of [...moveGroups].reverse()) insertGroup(group);

  return latestOrder;
}

/** Replay one pending membership and ordering edit onto the latest saved IDs.
 * Explicit removals apply to the winner, local additions keep their requested
 * position, and a stale order cannot restore IDs that the winner removed. */
export function applyOrderedIdMutation(
  baseOrder: string[],
  desiredOrder: string[],
  latestIds: string[],
) {
  const desired = new Set(desiredOrder);
  const removed = new Set(baseOrder.filter((id) => !desired.has(id)));
  const latest = latestIds.filter((id) => !removed.has(id));

  desiredOrder.forEach((id, index) => {
    // A missing baseline member was deleted by the winner. Only genuinely new
    // local members may be inserted; a stale order cannot restore a deletion.
    if (baseOrder.includes(id) || latest.includes(id)) return;
    const nextAnchor = desiredOrder
      .slice(index + 1)
      .find((candidate) => latest.includes(candidate));
    if (nextAnchor) {
      latest.splice(latest.indexOf(nextAnchor), 0, id);
      return;
    }
    const previousAnchor = desiredOrder
      .slice(0, index)
      .reverse()
      .find((candidate) => latest.includes(candidate));
    if (previousAnchor) {
      latest.splice(latest.indexOf(previousAnchor) + 1, 0, id);
      return;
    }
    latest.push(id);
  });

  return applyOrderedIdMoves(baseOrder, desiredOrder, latest);
}
