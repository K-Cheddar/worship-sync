import { TEAM_CATEGORY_COLLECTION } from "./teamCategories.js";

/**
 * Apply one legacy position-to-category assignment atomically. The operation
 * is safe to retry: it creates the deterministic category only when missing,
 * preserves valid concurrent assignments, and rejects changed legacy labels.
 */
export const migrateLegacyPositionCategory = async ({
  db,
  churchId,
  teamId,
  candidate,
  plannedCategory,
}) => {
  let readDocuments = 0;
  const result = await db.runTransaction(async (transaction) => {
    const positionRef = db.collection("teamPositions").doc(candidate.id);
    const teamRef = db.collection("teams").doc(teamId);
    const churchRef = db.collection("churches").doc(churchId);
    const categoryRef = db.collection(TEAM_CATEGORY_COLLECTION).doc(plannedCategory.categoryId);
    const [positionSnapshot, teamSnapshot, churchSnapshot, categorySnapshot] = await Promise.all([
      transaction.get(positionRef),
      transaction.get(teamRef),
      transaction.get(churchRef),
      transaction.get(categoryRef),
    ]);
    readDocuments += 4;

    if (!positionSnapshot.exists || !teamSnapshot.exists || !churchSnapshot.exists) {
      return { status: "conflict", reason: "owner-deleted" };
    }
    const current = positionSnapshot.data();
    const currentTeam = teamSnapshot.data();
    const currentChurch = churchSnapshot.data();
    if (current.churchId !== churchId || current.teamId !== teamId ||
        (current.positionId && current.positionId !== positionSnapshot.id) ||
        currentTeam.churchId !== churchId ||
        (currentTeam.teamId && currentTeam.teamId !== teamId) ||
        currentTeam.archivedAt || currentChurch.status !== "active") {
      return { status: "conflict", reason: "owner-changed" };
    }
    if (current.categoryId != null) {
      const currentCategoryId = String(current.categoryId);
      const currentCategorySnapshot = currentCategoryId === plannedCategory.categoryId
        ? categorySnapshot
        : await transaction.get(db.collection(TEAM_CATEGORY_COLLECTION).doc(currentCategoryId));
      if (currentCategoryId !== plannedCategory.categoryId) readDocuments += 1;
      const currentCategory = currentCategorySnapshot.exists ? currentCategorySnapshot.data() : null;
      if (currentCategory && (!currentCategory.categoryId || currentCategory.categoryId === currentCategorySnapshot.id) &&
          currentCategory.churchId === churchId && currentCategory.teamId === teamId &&
          ["active", "archived"].includes(currentCategory.status)) {
        return { status: "unchanged" };
      }
      return { status: "conflict", reason: "invalid-existing-category" };
    }
    if (current.groupId !== candidate.groupId) {
      return { status: "conflict", reason: "legacy-label-changed" };
    }
    if (categorySnapshot.exists) {
      const existing = categorySnapshot.data();
      if ((existing.categoryId && existing.categoryId !== categorySnapshot.id) ||
          existing.churchId !== churchId || existing.teamId !== teamId ||
          existing.legacyGroupId !== plannedCategory.legacyGroupId || existing.status !== "active") {
        return { status: "conflict", reason: "deterministic-category-id-collision" };
      }
    } else {
      const now = new Date().toISOString();
      transaction.create(categoryRef, {
        categoryId: plannedCategory.categoryId,
        churchId,
        teamId,
        name: plannedCategory.name,
        order: plannedCategory.order,
        status: "active",
        archivedAt: null,
        revision: 1,
        source: "legacy-group-id",
        legacyGroupId: plannedCategory.legacyGroupId,
        reviewRequired: plannedCategory.reviewRequired,
        createdAt: now,
        createdByUid: "team-category-migration",
        updatedAt: now,
        updatedByUid: "team-category-migration",
      });
    }
    transaction.update(positionRef, {
      categoryId: plannedCategory.categoryId,
      categoryMigratedAt: new Date().toISOString(),
    });
    return { status: "migrated", writes: categorySnapshot.exists ? 1 : 2 };
  });
  return { ...result, readDocuments };
};
