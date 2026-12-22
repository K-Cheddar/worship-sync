import { HOME_SHORTCUT_MAX_LIMIT } from "./homeShortcutCatalog";

export const moveHomeShortcut = (
  ids: readonly string[],
  activeId: string,
  overId: string,
): string[] => {
  const from = ids.indexOf(activeId);
  const to = ids.indexOf(overId);
  if (from < 0 || to < 0 || from === to) return [...ids];
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
};

export const mergeShortcutSelectionPreservingHidden = (
  originalIds: string[],
  selectedVisibleIds: string[],
  visibleCatalogIds: ReadonlySet<string>,
  preserveHidden = true,
  maxLimit = HOME_SHORTCUT_MAX_LIMIT,
): string[] => {
  const requestedIds = selectedVisibleIds.filter((id, index) =>
    visibleCatalogIds.has(id) && selectedVisibleIds.indexOf(id) === index,
  );
  const hiddenIds = preserveHidden
    ? originalIds.filter((id, index) => !visibleCatalogIds.has(id) && originalIds.indexOf(id) === index)
    : [];
  const result: string[] = [];
  let requestedIndex = 0;
  for (const existingId of originalIds) {
    if (!visibleCatalogIds.has(existingId)) {
      if (preserveHidden && hiddenIds.includes(existingId) && !result.includes(existingId)) result.push(existingId);
      continue;
    }
    if (requestedIndex < requestedIds.length) {
      result.push(requestedIds[requestedIndex]);
      requestedIndex += 1;
    }
  }
  result.push(...requestedIds.slice(requestedIndex));
  return result.slice(0, maxLimit);
};
