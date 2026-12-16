import { createHash, randomUUID } from "node:crypto";

export const BOARD_ALIAS_REGISTRY_COLLECTION = "boardAliasRegistry";

const registryId = (aliasId) => createHash("sha256").update(String(aliasId)).digest("hex");
const duplicateCode = (error) => [6, "6", "already-exists", "ALREADY_EXISTS"].includes(error?.code) ||
  /already exists/i.test(String(error?.message || ""));

/**
 * Server-only index from the stable public alias to its owning content DB key.
 * Firestore rules deny client access to this collection; Firestore create and
 * compare-before-delete transactions preserve global alias uniqueness.
 */
export const createBoardAliasRegistry = ({
  getFirestore,
  getDoc,
  setDoc,
  deleteDoc,
  collection = BOARD_ALIAS_REGISTRY_COLLECTION,
  requireFirestore = false,
  now = Date.now,
  id = randomUUID,
} = {}) => {
  if (typeof getDoc !== "function" || typeof setDoc !== "function" || typeof deleteDoc !== "function") {
    throw new TypeError("Board alias registry document helpers are required.");
  }
  const inFlight = new Map();
  const serialize = async (key, operation) => {
    const previous = inFlight.get(key) || Promise.resolve();
    const current = previous.catch(() => {}).then(operation);
    inFlight.set(key, current);
    try { return await current; }
    finally { if (inFlight.get(key) === current) inFlight.delete(key); }
  };
  const assertStoreAvailable = () => {
    if (requireFirestore && !getFirestore?.()) {
      throw new Error("Firestore is required for the server-only global discussion-board alias registry.");
    }
  };
  const docIdFor = (aliasId) => registryId(aliasId);
  const get = (aliasId) => {
    assertStoreAvailable();
    return getDoc(collection, docIdFor(aliasId));
  };
  const claim = (aliasId, database, currentBoardId) => serialize(docIdFor(aliasId), async () => {
    const ownerToken = id();
    const record = {
      aliasId,
      database,
      ...(currentBoardId ? { currentBoardId } : {}),
      ownerToken,
      reservationId: ownerToken,
      state: "pending",
      updatedAt: now(),
    };
    const db = getFirestore?.();
    assertStoreAvailable();
    if (db) {
      const ref = db.collection(collection).doc(docIdFor(aliasId));
      try {
        await ref.create(record);
        return { claimed: true, ownerToken };
      } catch (error) {
        if (!duplicateCode(error)) throw error;
        return { claimed: false, owner: await get(aliasId) };
      }
    }
    const existing = await get(aliasId);
    if (existing) return { claimed: false, owner: existing };
    await setDoc(collection, docIdFor(aliasId), record);
    return { claimed: true, ownerToken };
  });
  const activate = (aliasId, ownerToken) => serialize(docIdFor(aliasId), async () => {
    const db = getFirestore?.();
    assertStoreAvailable();
    const documentId = docIdFor(aliasId);
    if (db) {
      const ref = db.collection(collection).doc(documentId);
      await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const current = snapshot.exists ? snapshot.data() : null;
        if (!current || current.ownerToken !== ownerToken) {
          throw new Error("Board alias reservation changed before activation.");
        }
        transaction.update(ref, { state: "active", ownerToken: "", updatedAt: now() });
      });
      return true;
    }
    const current = await get(aliasId);
    if (!current || current.ownerToken !== ownerToken) throw new Error("Board alias reservation changed before activation.");
    await setDoc(collection, documentId, { ...current, state: "active", ownerToken: "", updatedAt: now() });
    return true;
  });
  const recoverPending = (aliasId, database, currentBoardId, expectedReservationId) => serialize(docIdFor(aliasId), async () => {
    const db = getFirestore?.();
    assertStoreAvailable();
    const documentId = docIdFor(aliasId);
    if (db) {
      const ref = db.collection(collection).doc(documentId);
      let recovered = false;
      await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const current = snapshot.exists ? snapshot.data() : null;
        if (!current || current.state !== "pending" || current.database !== database ||
          (expectedReservationId && current.reservationId !== expectedReservationId) ||
          (current.currentBoardId && current.currentBoardId !== currentBoardId)) return;
        transaction.update(ref, {
          state: "active",
          ownerToken: "",
          ...(currentBoardId ? { currentBoardId } : {}),
          updatedAt: now(),
        });
        recovered = true;
      });
      return recovered;
    }
    const current = await get(aliasId);
    if (!current || current.state !== "pending" || current.database !== database ||
      (expectedReservationId && current.reservationId !== expectedReservationId) ||
      (current.currentBoardId && current.currentBoardId !== currentBoardId)) return false;
    await setDoc(collection, documentId, {
      ...current,
      state: "active",
      ownerToken: "",
      ...(currentBoardId ? { currentBoardId } : {}),
      updatedAt: now(),
    });
    return true;
  });
  const setCurrentBoardId = (aliasId, { database, expectedReservationId, currentBoardId } = {}) =>
    serialize(docIdFor(aliasId), async () => {
      if (!database || !expectedReservationId || !currentBoardId) return false;
      const db = getFirestore?.();
      assertStoreAvailable();
      const documentId = docIdFor(aliasId);
      if (db) {
        const ref = db.collection(collection).doc(documentId);
        let updated = false;
        await db.runTransaction(async (transaction) => {
          const snapshot = await transaction.get(ref);
          const current = snapshot.exists ? snapshot.data() : null;
          if (!current || current.state !== "active" || current.database !== database ||
            current.reservationId !== expectedReservationId) return;
          if (current.currentBoardId === currentBoardId) {
            updated = true;
            return;
          }
          transaction.update(ref, { currentBoardId, updatedAt: now() });
          updated = true;
        });
        return updated;
      }
      const current = await get(aliasId);
      if (!current || current.state !== "active" || current.database !== database ||
        current.reservationId !== expectedReservationId) return false;
      await setDoc(collection, documentId, { ...current, currentBoardId, updatedAt: now() });
      return true;
    });
  const release = (aliasId, { ownerToken, database, expectedReservationId } = {}) => serialize(docIdFor(aliasId), async () => {
    if (!expectedReservationId) return false;
    const db = getFirestore?.();
    assertStoreAvailable();
    const documentId = docIdFor(aliasId);
    if (db) {
      const ref = db.collection(collection).doc(documentId);
      let released = false;
      await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const current = snapshot.exists ? snapshot.data() : null;
        if (!current || (ownerToken && current.ownerToken !== ownerToken) ||
          (database && current.database !== database) ||
          current.reservationId !== expectedReservationId) return;
        transaction.delete(ref);
        released = true;
      });
      return released;
    }
    const current = await get(aliasId);
    if (!current || (ownerToken && current.ownerToken !== ownerToken) ||
      (database && current.database !== database) ||
      current.reservationId !== expectedReservationId) return false;
    await deleteDoc(collection, documentId);
    return true;
  });
  const registerExisting = async (aliasId, database) => serialize(docIdFor(aliasId), async () => {
    const db = getFirestore?.();
    assertStoreAvailable();
    const documentId = docIdFor(aliasId);
    const record = { aliasId, database, state: "active", ownerToken: "", reservationId: id(), updatedAt: now() };
    if (db) {
      const ref = db.collection(collection).doc(documentId);
      try {
        await ref.create(record);
        return { registered: true };
      } catch (error) {
        if (!duplicateCode(error)) throw error;
        const existing = await get(aliasId);
        if (existing?.database === database && existing.state === "active") return { registered: false, existing };
        return { registered: false, conflict: true, existing };
      }
    }
    const existing = await get(aliasId);
    if (existing) {
      return existing.database === database && existing.state === "active"
        ? { registered: false, existing }
        : { registered: false, conflict: true, existing };
    }
    await setDoc(collection, documentId, record);
    return { registered: true };
  });
  const resolve = async (aliasId) => {
    const owner = await get(aliasId);
    return owner?.state === "active" && owner?.database ? owner : null;
  };
  return { claim, activate, recoverPending, setCurrentBoardId, release, registerExisting, resolve, get };
};
