import { createHash, randomUUID } from "node:crypto";

export const BOARD_ALIAS_REGISTRY_COLLECTION = "boardAliasRegistry";

const registryId = (aliasId) => createHash("sha256").update(String(aliasId)).digest("hex");
const duplicateCode = (error) => [6, "6", "already-exists", "ALREADY_EXISTS"].includes(error?.code) ||
  /already exists/i.test(String(error?.message || ""));

/** Firestore reserves/routes stable aliases; CouchDB remains authoritative for sessions and posts. */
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
  const docIdFor = registryId;
  const get = (aliasId) => {
    assertStoreAvailable();
    return getDoc(collection, docIdFor(aliasId));
  };

  const claim = (aliasId, database, currentBoardId, metadata = {}) => serialize(docIdFor(aliasId), async () => {
    const ownerToken = id();
    const record = {
      aliasId,
      database,
      ...(currentBoardId ? { currentBoardId } : {}),
      ...(metadata.creation ? { creation: metadata.creation } : {}),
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

  const activate = (aliasId, ownerToken, { currentBoardId, lifecycleRevision } = {}) => serialize(docIdFor(aliasId), async () => {
    const db = getFirestore?.();
    assertStoreAvailable();
    const matchesCreation = (current) => {
      const creation = current?.creation;
      if (!creation?.boardId) return true;
      const effectiveBoardId = currentBoardId || creation.boardId;
      return creation.boardId === effectiveBoardId &&
        (!creation.lifecycleRevision || creation.lifecycleRevision === lifecycleRevision);
    };
    if (db) {
      const ref = db.collection(collection).doc(docIdFor(aliasId));
      await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const current = snapshot.exists ? snapshot.data() : null;
        if (!current || current.ownerToken !== ownerToken || current.state !== "pending") {
          if (current?.state === "active" && current.database && current.reservationId === ownerToken &&
            (!currentBoardId || current.currentBoardId === currentBoardId) && matchesCreation(current)) return;
          throw new Error("Board alias reservation changed before activation.");
        }
        if (!matchesCreation(current)) throw new Error("Board alias lifecycle changed before activation.");
        transaction.update(ref, {
          state: "active",
          ownerToken: "",
          ...((currentBoardId || current.creation?.boardId)
            ? { currentBoardId: currentBoardId || current.creation.boardId }
            : {}),
          updatedAt: now(),
        });
      });
      return true;
    }
    const current = await get(aliasId);
    if (!current || current.ownerToken !== ownerToken || current.state !== "pending" || !matchesCreation(current)) {
      throw new Error("Board alias reservation changed before activation.");
    }
    await setDoc(collection, docIdFor(aliasId), {
      ...current,
      state: "active",
      ownerToken: "",
      ...((currentBoardId || current.creation?.boardId)
        ? { currentBoardId: currentBoardId || current.creation.boardId }
        : {}),
      updatedAt: now(),
    });
    return true;
  });

  const bindCreationLifecycle = (aliasId, ownerToken, { boardId, lifecycleRevision } = {}) =>
    serialize(docIdFor(aliasId), async () => {
      const db = getFirestore?.();
      assertStoreAvailable();
      if (!boardId || !lifecycleRevision) return false;
      const bind = (current) => {
        if (!current || current.ownerToken !== ownerToken || current.state !== "pending" ||
          current.creation?.boardId !== boardId) return null;
        if (current.creation.lifecycleRevision) {
          return current.creation.lifecycleRevision === lifecycleRevision ? current : null;
        }
        return {
          ...current,
          creation: { ...current.creation, lifecycleRevision },
          updatedAt: now(),
        };
      };
      if (db) {
        const ref = db.collection(collection).doc(docIdFor(aliasId));
        return db.runTransaction(async (transaction) => {
          const snapshot = await transaction.get(ref);
          const current = snapshot.exists ? snapshot.data() : null;
          const next = bind(current);
          if (!next) return false;
          if (next !== current) transaction.update(ref, { creation: next.creation, updatedAt: next.updatedAt });
          return true;
        });
      }
      const current = await get(aliasId);
      const next = bind(current);
      if (!next) return false;
      if (next !== current) await setDoc(collection, docIdFor(aliasId), next);
      return true;
    });

  const recoverPending = (aliasId, database, currentBoardId, expectedReservationId, {
    allowGenerationAdvance = false,
    lifecycleRevision,
  } = {}) => serialize(docIdFor(aliasId), async () => {
    const db = getFirestore?.();
    assertStoreAvailable();
    const recover = (current) => Boolean(current && current.state === "pending" && current.database === database &&
      (!expectedReservationId || current.reservationId === expectedReservationId) &&
      (!current.creation?.boardId || (current.creation.boardId === currentBoardId &&
        (!current.creation.lifecycleRevision || current.creation.lifecycleRevision === lifecycleRevision))) &&
      (!current.currentBoardId || current.currentBoardId === currentBoardId || allowGenerationAdvance));
    if (db) {
      const ref = db.collection(collection).doc(docIdFor(aliasId));
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const current = snapshot.exists ? snapshot.data() : null;
        if (!recover(current)) return false;
        transaction.update(ref, {
          state: "active",
          ownerToken: "",
          ...(currentBoardId ? { currentBoardId } : {}),
          updatedAt: now(),
        });
        return true;
      });
    }
    const current = await get(aliasId);
    if (!recover(current)) return false;
    await setDoc(collection, docIdFor(aliasId), {
      ...current,
      state: "active",
      ownerToken: "",
      ...(currentBoardId ? { currentBoardId } : {}),
      updatedAt: now(),
    });
    return true;
  });

  const beginDeletion = (aliasId, {
    database,
    expectedReservationId,
    expectedCurrentBoardId,
    boardIds = [],
    metadata = {},
  } = {}) => serialize(docIdFor(aliasId), async () => {
    if (!database || !expectedReservationId || !expectedCurrentBoardId) return { started: false };
    const db = getFirestore?.();
    assertStoreAvailable();
    const deletionId = id();
    const begin = async (current, write) => {
      if (!current || current.database !== database || current.reservationId !== expectedReservationId) return { started: false };
      if (current.state === "deleting" && current.deletion?.expectedCurrentBoardId === expectedCurrentBoardId) {
        return { started: false, deletionId: current.deletion.id, deletion: current.deletion };
      }
      if (current.state !== "active" || current.deletion) return { started: false };
      const deletion = {
        id: deletionId,
        database,
        reservationId: expectedReservationId,
        expectedCurrentBoardId,
        boardIds: [...new Set(boardIds.filter(Boolean))],
        retryable: true,
        ...metadata,
        startedAt: now(),
      };
      await write({
        ...current,
        state: "deleting",
        currentBoardId: expectedCurrentBoardId,
        deletion,
        updatedAt: now(),
      });
      return { started: true, deletionId, deletion };
    };
    if (db) {
      const ref = db.collection(collection).doc(docIdFor(aliasId));
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        return begin(snapshot.exists ? snapshot.data() : null, (next) => transaction.update(ref, next));
      });
    }
    const current = await get(aliasId);
    return begin(current, (next) => setDoc(collection, docIdFor(aliasId), next));
  });

  const release = (aliasId, { ownerToken, database, expectedReservationId, expectedDeletionId } = {}) =>
    serialize(docIdFor(aliasId), async () => {
      if (!expectedReservationId) return false;
      const db = getFirestore?.();
      assertStoreAvailable();
      const matches = (current) => Boolean(current &&
        (!ownerToken || current.ownerToken === ownerToken) &&
        (!database || current.database === database) &&
        current.reservationId === expectedReservationId &&
        (!expectedDeletionId || (current.state === "deleting" && current.deletion?.id === expectedDeletionId)));
      if (db) {
        const ref = db.collection(collection).doc(docIdFor(aliasId));
        return db.runTransaction(async (transaction) => {
          const snapshot = await transaction.get(ref);
          const current = snapshot.exists ? snapshot.data() : null;
          if (!matches(current)) return false;
          transaction.delete(ref);
          return true;
        });
      }
      const current = await get(aliasId);
      if (!matches(current)) return false;
      await deleteDoc(collection, docIdFor(aliasId));
      return true;
    });

  const registerExisting = async (aliasId, database, currentBoardId) => serialize(docIdFor(aliasId), async () => {
    const db = getFirestore?.();
    assertStoreAvailable();
    const record = {
      aliasId,
      database,
      ...(currentBoardId ? { currentBoardId } : {}),
      state: "active",
      ownerToken: "",
      reservationId: id(),
      updatedAt: now(),
    };
    if (db) {
      const ref = db.collection(collection).doc(docIdFor(aliasId));
      try {
        await ref.create(record);
        return { registered: true };
      } catch (error) {
        if (!duplicateCode(error)) throw error;
        const existing = await get(aliasId);
        return existing?.database === database && existing.state === "active"
          ? { registered: false, existing }
          : { registered: false, conflict: true, existing };
      }
    }
    const existing = await get(aliasId);
    if (existing) return existing.database === database && existing.state === "active"
      ? { registered: false, existing }
      : { registered: false, conflict: true, existing };
    await setDoc(collection, docIdFor(aliasId), record);
    return { registered: true };
  });

  const listByDatabaseAndState = async (database, states) => {
    const db = getFirestore?.();
    assertStoreAvailable();
    if (!db) return [];
    const snapshot = await db.collection(collection).where("database", "==", database).get();
    return snapshot.docs.flatMap((document) => {
      const value = document.data();
      return states.includes(value?.state) && value?.deletion?.retryable !== false ? [value] : [];
    });
  };
  const listByDatabase = (database) => listByDatabaseAndState(database, ["deleting"]);
  const listPendingByDatabase = (database) => listByDatabaseAndState(database, ["pending"]);
  const listRecoverable = async () => {
    const db = getFirestore?.();
    assertStoreAvailable();
    if (!db) return [];
    const snapshot = await db.collection(collection).where("state", "in", ["pending", "deleting"]).get();
    return snapshot.docs.map((document) => document.data()).filter((record) =>
      record.state === "pending" || record.deletion?.retryable !== false,
    );
  };

  const setDeletionRetryable = (aliasId, {
    database,
    expectedReservationId,
    deletionId,
    retryable,
  } = {}) => serialize(docIdFor(aliasId), async () => {
    const db = getFirestore?.();
    assertStoreAvailable();
    const update = (current) => Boolean(current && current.database === database &&
      current.reservationId === expectedReservationId && current.state === "deleting" &&
      current.deletion?.id === deletionId);
    if (db) {
      const ref = db.collection(collection).doc(docIdFor(aliasId));
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const current = snapshot.exists ? snapshot.data() : null;
        if (!update(current)) return false;
        transaction.update(ref, {
          deletion: { ...current.deletion, retryable: Boolean(retryable) },
          updatedAt: now(),
        });
        return true;
      });
    }
    const current = await get(aliasId);
    if (!update(current)) return false;
    await setDoc(collection, docIdFor(aliasId), {
      ...current,
      deletion: { ...current.deletion, retryable: Boolean(retryable) },
      updatedAt: now(),
    });
    return true;
  });

  const cancelDeletion = (aliasId, {
    database,
    expectedReservationId,
    deletionId,
    currentBoardId,
  } = {}) => serialize(docIdFor(aliasId), async () => {
    const db = getFirestore?.();
    assertStoreAvailable();
    const matches = (current) => Boolean(current && current.database === database &&
      current.reservationId === expectedReservationId && current.state === "deleting" &&
      current.deletion?.id === deletionId && currentBoardId);
    const restore = (current) => {
      const next = { ...current, state: "active", currentBoardId, updatedAt: now() };
      delete next.deletion;
      return next;
    };
    if (db) {
      const ref = db.collection(collection).doc(docIdFor(aliasId));
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const current = snapshot.exists ? snapshot.data() : null;
        if (!matches(current)) return false;
        transaction.set(ref, restore(current));
        return true;
      });
    }
    const current = await get(aliasId);
    if (!matches(current)) return false;
    await setDoc(collection, docIdFor(aliasId), restore(current));
    return true;
  });

  const resolve = async (aliasId) => {
    const owner = await get(aliasId);
    return owner?.state === "active" && owner?.database ? owner : null;
  };

  return {
    claim,
    activate,
    bindCreationLifecycle,
    recoverPending,
    beginDeletion,
    setDeletionRetryable,
    cancelDeletion,
    listByDatabase,
    listPendingByDatabase,
    listRecoverable,
    release,
    registerExisting,
    resolve,
    get,
  };
};
