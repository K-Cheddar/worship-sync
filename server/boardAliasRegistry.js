import { createHash, randomUUID } from "node:crypto";

export const BOARD_ALIAS_REGISTRY_COLLECTION = "boardAliasRegistry";
const BOARD_MUTATION_LEASE_MS = 120_000;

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
  const setCurrentBoardId = (aliasId, { database, expectedReservationId, currentBoardId, mutationToken } = {}) =>
    serialize(docIdFor(aliasId), async () => {
      if (!database || !expectedReservationId || !currentBoardId) return false;
      const db = getFirestore?.();
      assertStoreAvailable();
      const documentId = docIdFor(aliasId);
      if (db) {
        const ref = db.collection(collection).doc(documentId);
        return db.runTransaction(async (transaction) => {
          const snapshot = await transaction.get(ref);
          const current = snapshot.exists ? snapshot.data() : null;
          const admittedWhileActive = current?.state === "active" && !current.deletion;
          const admittedBeforeDeletion = current?.state === "deleting" && mutationToken &&
            (current.mutationLeases || []).some((lease) => lease.token === mutationToken && lease.expiresAt > now());
          if (!current || (!admittedWhileActive && !admittedBeforeDeletion) || current.database !== database ||
            current.reservationId !== expectedReservationId) return false;
          if (current.currentBoardId === currentBoardId) {
            return true;
          }
          transaction.update(ref, {
            currentBoardId,
            ...(admittedBeforeDeletion ? {
              deletion: {
                ...current.deletion,
                currentBoardId,
                boardIds: [...new Set([...(current.deletion.boardIds || []), currentBoardId])],
              },
            } : {}),
            updatedAt: now(),
          });
          return true;
        });
      }
      const current = await get(aliasId);
      const admittedWhileActive = current?.state === "active" && !current.deletion;
      const admittedBeforeDeletion = current?.state === "deleting" && mutationToken &&
        (current.mutationLeases || []).some((lease) => lease.token === mutationToken && lease.expiresAt > now());
      if (!current || (!admittedWhileActive && !admittedBeforeDeletion) || current.database !== database ||
        current.reservationId !== expectedReservationId) return false;
      await setDoc(collection, documentId, {
        ...current,
        currentBoardId,
        ...(admittedBeforeDeletion ? {
          deletion: {
            ...current.deletion,
            currentBoardId,
            boardIds: [...new Set([...(current.deletion.boardIds || []), currentBoardId])],
          },
        } : {}),
        updatedAt: now(),
      });
      return true;
    });
  const beginMutation = (aliasId, {
    database,
    expectedReservationId,
    currentBoardId,
    operation = "board-write",
  } = {}) => serialize(docIdFor(aliasId), async () => {
    if (!database || !expectedReservationId || !currentBoardId) return { acquired: false };
    const db = getFirestore?.();
    assertStoreAvailable();
    const documentId = docIdFor(aliasId);
    const token = id();
    const expiresAt = now() + BOARD_MUTATION_LEASE_MS;
    const update = (current) => {
      const leases = (current.mutationLeases || []).filter((lease) => lease.expiresAt > now());
      if (!current || current.state !== "active" || current.deletion ||
        current.database !== database || current.reservationId !== expectedReservationId ||
        current.currentBoardId !== currentBoardId) return null;
      return [...leases, { token, operation, currentBoardId, expiresAt }];
    };
    if (db) {
      const ref = db.collection(collection).doc(documentId);
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const current = snapshot.exists ? snapshot.data() : null;
        const mutationLeases = current && update(current);
        if (!mutationLeases) return { acquired: false };
        transaction.update(ref, { mutationLeases, updatedAt: now() });
        return { acquired: true, token, expiresAt };
      });
    }
    const current = await get(aliasId);
    const mutationLeases = current && update(current);
    if (!mutationLeases) return { acquired: false };
    await setDoc(collection, documentId, { ...current, mutationLeases, updatedAt: now() });
    return { acquired: true, token, expiresAt };
  });
  const renewMutation = (aliasId, { database, expectedReservationId, token } = {}) =>
    serialize(docIdFor(aliasId), async () => {
      if (!database || !expectedReservationId || !token) return false;
      const db = getFirestore?.();
      assertStoreAvailable();
      const documentId = docIdFor(aliasId);
      const renew = async (current, write) => {
        if (!current || current.database !== database || current.reservationId !== expectedReservationId) return false;
        const leases = (current.mutationLeases || []).filter((lease) => lease.expiresAt > now());
        const lease = leases.find((entry) => entry.token === token);
        if (!lease) return false;
        const mutationLeases = leases.map((entry) => entry.token === token
          ? { ...entry, expiresAt: now() + BOARD_MUTATION_LEASE_MS }
          : entry);
        await write({ ...current, mutationLeases, updatedAt: now() });
        return true;
      };
      if (db) {
        const ref = db.collection(collection).doc(documentId);
        return db.runTransaction(async (transaction) => {
          const snapshot = await transaction.get(ref);
          return renew(snapshot.exists ? snapshot.data() : null, (next) => transaction.update(ref, next));
        });
      } else {
        const current = await get(aliasId);
        return renew(current, (next) => setDoc(collection, documentId, next));
      }
    });
  const finishMutation = (aliasId, { database, expectedReservationId, token } = {}) =>
    serialize(docIdFor(aliasId), async () => {
      if (!database || !expectedReservationId || !token) return false;
      const db = getFirestore?.();
      assertStoreAvailable();
      const documentId = docIdFor(aliasId);
      const finish = async (current, write) => {
        if (!current || current.database !== database || current.reservationId !== expectedReservationId) return false;
        const leases = (current.mutationLeases || []).filter((lease) => lease.token !== token && lease.expiresAt > now());
        if (!(current.mutationLeases || []).some((lease) => lease.token === token)) return false;
        await write({ ...current, mutationLeases: leases, updatedAt: now() });
        return true;
      };
      if (db) {
        const ref = db.collection(collection).doc(documentId);
        return db.runTransaction(async (transaction) => {
          const snapshot = await transaction.get(ref);
          return finish(snapshot.exists ? snapshot.data() : null, (next) => transaction.update(ref, next));
        });
      } else {
        const current = await get(aliasId);
        return finish(current, (next) => setDoc(collection, documentId, next));
      }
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
    const documentId = docIdFor(aliasId);
    const deletionId = id();
    const begin = async (current, write) => {
        if (!current || current.database !== database || current.reservationId !== expectedReservationId) return { started: false };
      if (current.state === "deleting" && current.deletion?.expectedCurrentBoardId === expectedCurrentBoardId) {
          return { started: false, deletionId: current.deletion.id, deletion: current.deletion };
      }
        if (current.state !== "active" || current.deletion || current.currentBoardId !== expectedCurrentBoardId) return { started: false };
      const deletion = {
        id: deletionId,
        database,
        reservationId: expectedReservationId,
        expectedCurrentBoardId,
        boardIds: [...new Set(boardIds.filter(Boolean))],
        ...metadata,
        startedAt: now(),
      };
      const mutationLeases = (current.mutationLeases || []).filter((lease) => lease.expiresAt > now());
      await write({ ...current, state: "deleting", deletion, mutationLeases, updatedAt: now() });
        return { started: true, deletionId, deletion, activeMutationCount: mutationLeases.length };
    };
    if (db) {
      const ref = db.collection(collection).doc(documentId);
        return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
          return begin(snapshot.exists ? snapshot.data() : null, (next) => transaction.update(ref, next));
      });
    } else {
      const current = await get(aliasId);
        return begin(current, (next) => setDoc(collection, documentId, next));
    }
  });
  const updateDeletion = (aliasId, {
    database,
    expectedReservationId,
    deletionId,
    boardIds = [],
    metadata = {},
  } = {}) => serialize(docIdFor(aliasId), async () => {
    if (!database || !expectedReservationId || !deletionId) return false;
    const db = getFirestore?.();
    assertStoreAvailable();
    const documentId = docIdFor(aliasId);
    const update = async (current, write) => {
      if (!current || current.state !== "deleting" || current.database !== database ||
          current.reservationId !== expectedReservationId || current.deletion?.id !== deletionId) return false;
      const deletion = current.deletion;
      const mergedBoardIds = [...new Set([...(deletion.boardIds || []), ...boardIds.filter(Boolean)])];
      await write({ ...current, deletion: { ...deletion, ...metadata, boardIds: mergedBoardIds }, updatedAt: now() });
        return true;
    };
    if (db) {
      const ref = db.collection(collection).doc(documentId);
        return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
          return update(snapshot.exists ? snapshot.data() : null, (next) => transaction.update(ref, next));
      });
    } else {
      const current = await get(aliasId);
        return update(current, (next) => setDoc(collection, documentId, next));
    }
  });
  const getActiveMutationCount = async (aliasId, { database, expectedReservationId } = {}) => {
    const current = await get(aliasId);
    if (!current || (database && current.database !== database) ||
      (expectedReservationId && current.reservationId !== expectedReservationId)) return null;
    return (current.mutationLeases || []).filter((lease) => lease.expiresAt > now()).length;
  };
  const listByDatabase = async (database) => {
    const db = getFirestore?.();
    assertStoreAvailable();
    if (!db) return [];
    const snapshot = await db.collection(collection).where("database", "==", database).get();
    return snapshot.docs.flatMap((document) => {
      const value = document.data();
      return value?.state === "deleting" ? [value] : [];
    });
  };
  const release = (aliasId, { ownerToken, database, expectedReservationId, expectedDeletionId } = {}) => serialize(docIdFor(aliasId), async () => {
    if (!expectedReservationId) return false;
    const db = getFirestore?.();
    assertStoreAvailable();
    const documentId = docIdFor(aliasId);
    if (db) {
      const ref = db.collection(collection).doc(documentId);
      return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const current = snapshot.exists ? snapshot.data() : null;
        if (!current || (ownerToken && current.ownerToken !== ownerToken) ||
          (database && current.database !== database) ||
          current.reservationId !== expectedReservationId ||
          (expectedDeletionId && (current.state !== "deleting" || current.deletion?.id !== expectedDeletionId ||
            (current.mutationLeases || []).some((lease) => lease.expiresAt > now())))) return false;
        transaction.delete(ref);
        return true;
      });
    }
    const current = await get(aliasId);
    if (!current || (ownerToken && current.ownerToken !== ownerToken) ||
      (database && current.database !== database) ||
      current.reservationId !== expectedReservationId ||
      (expectedDeletionId && (current.state !== "deleting" || current.deletion?.id !== expectedDeletionId ||
        (current.mutationLeases || []).some((lease) => lease.expiresAt > now())))) return false;
    await deleteDoc(collection, documentId);
    return true;
  });
  const registerExisting = async (aliasId, database, currentBoardId) => serialize(docIdFor(aliasId), async () => {
    const db = getFirestore?.();
    assertStoreAvailable();
    const documentId = docIdFor(aliasId);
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
      const ref = db.collection(collection).doc(documentId);
      try {
        await ref.create(record);
        return { registered: true };
      } catch (error) {
        if (!duplicateCode(error)) throw error;
        const existing = await get(aliasId);
        if (existing?.database === database && existing.state === "active") {
          if (!existing.currentBoardId && currentBoardId) {
            await db.runTransaction(async (transaction) => {
              const snapshot = await transaction.get(ref);
              const latest = snapshot.exists ? snapshot.data() : null;
              if (latest?.database === database && latest.state === "active" && !latest.currentBoardId) {
                transaction.update(ref, { currentBoardId, updatedAt: now() });
              }
            });
          }
          return { registered: false, existing: await get(aliasId) };
        }
        return { registered: false, conflict: true, existing };
      }
    }
    const existing = await get(aliasId);
    if (existing) {
      if (existing.database === database && existing.state === "active") {
        const next = !existing.currentBoardId && currentBoardId
          ? { ...existing, currentBoardId, updatedAt: now() }
          : existing;
        if (next !== existing) await setDoc(collection, documentId, next);
        return { registered: false, existing: next };
      }
      return existing
        ? { registered: false, conflict: true, existing }
        : { registered: false, conflict: true, existing };
    }
    await setDoc(collection, documentId, record);
    return { registered: true };
  });
  const resolve = async (aliasId) => {
    const owner = await get(aliasId);
    return owner?.state === "active" && owner?.database ? owner : null;
  };
  return {
    claim,
    activate,
    recoverPending,
    setCurrentBoardId,
    beginMutation,
    renewMutation,
    finishMutation,
    beginDeletion,
    updateDeletion,
    getActiveMutationCount,
    listByDatabase,
    release,
    registerExisting,
    resolve,
    get,
  };
};
