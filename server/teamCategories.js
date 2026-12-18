import { createHash } from "node:crypto";

export const TEAM_CATEGORY_COLLECTION = "teamCategories";

const hash = (value) => createHash("sha256").update(value).digest("hex");

export const normalizeLegacyCategoryLabel = (value) =>
  String(value || "")
    .normalize("NFKC")
    .trim()
    .replace(/\s+/gu, " ")
    .toLocaleLowerCase("en-US");

export const legacyTeamCategoryId = ({ churchId, teamId, groupId }) =>
  `legacy_${hash(`${churchId}\0${teamId}\0${groupId}`).slice(0, 40)}`;

const validLegacyGroup = (value) =>
  typeof value === "string" && value.trim().length > 0 && value.length <= 120;

const positionOrder = (position, index) =>
  Number.isSafeInteger(position?.order) && position.order >= 0 ? position.order : index;

/**
 * Plan a conservative conversion of legacy position labels. Exact labels are
 * stable identities inside a team. Normalization is used only to detect likely
 * variants; it never merges them.
 */
export const planLegacyTeamCategories = ({ churchId, teamId, positions = [], categories = [] }) => {
  const malformed = [];
  const categoryById = new Map();
  const categoryByDocumentId = new Map();
  categories.forEach((category) => {
    const categoryId = category?.categoryId || category?.id;
    if (category?.id) categoryByDocumentId.set(category.id, category);
    if (category?.categoryId && category?.id && category.categoryId !== category.id) {
      malformed.push({ categoryId: category.id, reason: "category-id-mismatch" });
      return;
    }
    if (categoryId) categoryById.set(categoryId, { ...category, categoryId });
  });
  const groups = new Map();
  const alreadyAssigned = [];
  const unassigned = [];
  const observedLegacyLabels = new Set();
  const legacyOrderByLabel = new Map();

  positions.forEach((position, index) => {
    if (!position || position.churchId !== churchId || position.teamId !== teamId ||
        (position.id && position.positionId && position.positionId !== position.id)) {
      malformed.push({ positionId: position?.positionId || position?.id || "", reason: "position-owner-mismatch" });
      return;
    }
    const label = position.groupId;
    const hasLegacyLabel = label != null && !(typeof label === "string" && label.trim() === "");
    const validLabel = !hasLegacyLabel || validLegacyGroup(label);
    const order = positionOrder(position, index);
    if (hasLegacyLabel && validLabel) {
      observedLegacyLabels.add(label);
      legacyOrderByLabel.set(label, Math.min(legacyOrderByLabel.get(label) ?? order, order));
    }
    if (hasLegacyLabel && !validLabel) {
      malformed.push({ positionId: position.positionId || position.id || "", reason: "malformed-legacy-group" });
    }
    if (position.categoryId != null) {
      const category = typeof position.categoryId === "string"
        ? categoryById.get(position.categoryId)
        : null;
      if (!category || category.churchId !== churchId || category.teamId !== teamId ||
          !["active", "archived"].includes(category.status)) {
        malformed.push({ positionId: position.positionId || position.id || "", reason: "invalid-category-reference" });
      } else {
        alreadyAssigned.push({ positionId: position.positionId || position.id || "", categoryId: category.categoryId });
      }
      return;
    }
    if (label == null || (typeof label === "string" && label.trim() === "")) {
      unassigned.push(position.positionId || position.id || "");
      return;
    }
    if (!validLabel) return;
    const rows = groups.get(label) || [];
    rows.push({ positionId: position.positionId || position.id || "", order });
    groups.set(label, rows);
  });

  const variantsByNormalizedLabel = new Map();
  for (const label of observedLegacyLabels) {
    const normalized = normalizeLegacyCategoryLabel(label);
    if (!normalized) continue;
    const variants = variantsByNormalizedLabel.get(normalized) || [];
    variants.push(label);
    variantsByNormalizedLabel.set(normalized, variants);
  }

  const ambiguous = [...variantsByNormalizedLabel.entries()]
    .filter(([, variants]) => variants.length > 1)
    .map(([normalized, variants]) => ({ normalized, labels: variants.sort((a, b) => a.localeCompare(b)) }));
  const labelsNeedingReview = new Set(ambiguous.flatMap(({ labels }) => labels));
  const orderedLabels = [...observedLegacyLabels]
    .sort((left, right) => legacyOrderByLabel.get(left) - legacyOrderByLabel.get(right) || left.localeCompare(right));
  const legacyLabelOrder = new Map(orderedLabels.map((label, index) => [label, index]));
  const manualCategories = categories.filter((category) =>
    category?.source !== "legacy-group-id" || !category.legacyGroupId,
  );
  const existingLegacyBaseOrders = categories.flatMap((category) => {
    if (category?.source !== "legacy-group-id" || !legacyLabelOrder.has(category.legacyGroupId) ||
        !Number.isSafeInteger(category.order) || category.order < 0) return [];
    return [category.order - legacyLabelOrder.get(category.legacyGroupId)];
  });
  const baseOrder = Math.max(
    manualCategories.reduce((maximum, category) =>
      Number.isSafeInteger(category?.order) && category.order >= 0
        ? Math.max(maximum, category.order + 1)
        : maximum, 0),
    ...existingLegacyBaseOrders,
    0,
  );
  const orderedGroups = [...groups.entries()]
    .map(([name, rows]) => ({ name, rows }))
    .sort((left, right) => legacyLabelOrder.get(left.name) - legacyLabelOrder.get(right.name) || left.name.localeCompare(right.name));
  const categoriesToCreate = orderedGroups.map(({ name, rows }) => {
    const categoryId = legacyTeamCategoryId({ churchId, teamId, groupId: name });
    const existing = categoryById.get(categoryId) || categoryByDocumentId.get(categoryId);
    const hasMatchingExisting = existing && existing.churchId === churchId &&
      existing.teamId === teamId && existing.legacyGroupId === name && existing.status === "active";
    const order = hasMatchingExisting && Number.isSafeInteger(existing.order) && existing.order >= 0
      ? existing.order
      : baseOrder + (legacyLabelOrder.get(name) || 0);
    return {
      categoryId,
      churchId,
      teamId,
      name,
      order,
      status: "active",
      revision: 1,
      source: "legacy-group-id",
      legacyGroupId: name,
      reviewRequired: labelsNeedingReview.has(name),
      positionIds: rows.map((row) => row.positionId),
    };
  });

  const conflicts = categoriesToCreate.filter((category) => {
    const existing = categoryById.get(category.categoryId) || categoryByDocumentId.get(category.categoryId);
    return existing && (existing.churchId !== churchId || existing.teamId !== teamId ||
      existing.categoryId && existing.categoryId !== category.categoryId ||
      existing.legacyGroupId !== category.legacyGroupId || existing.status !== "active");
  }).map((category) => ({ categoryId: category.categoryId, name: category.name }));

  return { categoriesToCreate, alreadyAssigned, unassigned, ambiguous, malformed, conflicts };
};
