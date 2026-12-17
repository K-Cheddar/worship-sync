/*
 * Read-only Chromium DevTools diagnostic for one PouchDB IndexedDB document.
 * Set DATABASE_NAME and DOCUMENT_ID, then paste this whole file in the page's
 * DevTools Console in each Chrome profile being compared.
 */
(async () => {
  const DATABASE_NAME = "_pouch_worship-sync-eliathah";
  const DOCUMENT_ID = "credits-outline-Item%20List%2028";

  const fail = (message) => {
    throw new Error(`[revision-tree diagnostic] ${message}`);
  };
  if (!DATABASE_NAME || DATABASE_NAME.includes("REPLACE_WITH")) {
    fail("Set DATABASE_NAME to the exact local content database name first.");
  }
  if (!DOCUMENT_ID || DOCUMENT_ID.includes("REPLACE_WITH")) {
    fail("Set DOCUMENT_ID to the exact credits document ID first.");
  }
  if (typeof indexedDB.databases !== "function") {
    fail(
      "This Chrome version does not expose indexedDB.databases(); no database was opened.",
    );
  }

  const existing = (await indexedDB.databases()).find(
    (entry) => entry.name === DATABASE_NAME,
  );
  if (!existing) {
    fail(
      `Database ${DATABASE_NAME} is not present. Existing names: ${
        (await indexedDB.databases())
          .map((entry) => entry.name)
          .filter(Boolean)
          .join(", ") || "none"
      }`,
    );
  }

  const openRequest = indexedDB.open(DATABASE_NAME);
  const database = await new Promise((resolve, reject) => {
    openRequest.onsuccess = () => resolve(openRequest.result);
    openRequest.onerror = () =>
      reject(openRequest.error ?? new Error("IndexedDB open failed."));
    openRequest.onblocked = () =>
      reject(new Error("IndexedDB open was blocked by another tab."));
  });

  try {
    if (!database.objectStoreNames.contains("document-store")) {
      fail(`Database ${DATABASE_NAME} has no PouchDB document-store.`);
    }
    const tx = database.transaction("document-store", "readonly");
    const store = tx.objectStore("document-store");
    if (store.keyPath !== "id")
      fail(
        "Unexpected PouchDB document-store key path; no record was scanned.",
      );
    const row = await new Promise((resolve, reject) => {
      const request = store.get(DOCUMENT_ID);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error("Metadata read failed."));
      tx.onabort = () =>
        reject(tx.error ?? new Error("Metadata transaction aborted."));
    });
    if (!row)
      fail(`Document ${DOCUMENT_ID} was not found in ${DATABASE_NAME}.`);

    const metadataText =
      typeof row.data === "string" ? row.data : JSON.stringify(row.data);
    const metadata =
      typeof row.data === "string" ? JSON.parse(row.data) : row.data;
    if (!Array.isArray(metadata?.rev_tree))
      fail("Document metadata has no rev_tree array.");

    const revisions = new Map();
    const leaves = new Map();
    let nodeEntries = 0;
    let leafEntries = 0;
    let maxStoredAncestryDepth = 0;
    let invalidNodeEntries = 0;

    const visit = (pos, node, parentPath) => {
      if (!Array.isArray(node) || typeof node[0] !== "string") {
        invalidNodeEntries += 1;
        return;
      }
      const [hash, options = {}, children = []] = node;
      if (
        !options ||
        typeof options !== "object" ||
        Array.isArray(options) ||
        !Array.isArray(children)
      ) {
        invalidNodeEntries += 1;
        return;
      }
      const rev = `${pos}-${hash}`;
      const path = [...parentPath, rev];
      nodeEntries += 1;
      const revision = revisions.get(rev) ?? {
        entries: 0,
        availability: new Set(),
        deleted: new Set(),
      };
      revision.entries += 1;
      if (Object.hasOwn(options, "available")) {
        revision.availability.add(
          options.available === true ? "available" : "unavailable",
        );
      }
      if (Object.hasOwn(options, "status"))
        revision.availability.add(String(options.status));
      if (Object.hasOwn(options, "deleted"))
        revision.deleted.add(String(options.deleted === true));
      revisions.set(rev, revision);

      if (!children.length) {
        leafEntries += 1;
        maxStoredAncestryDepth = Math.max(maxStoredAncestryDepth, path.length);
        const leaf = leaves.get(rev) ?? {
          rev,
          deleted: options.deleted === true,
          occurrences: 0,
          minStoredAncestryDepth: path.length,
          maxStoredAncestryDepth: path.length,
          paths: new Set(),
          availability: new Set(),
        };
        leaf.occurrences += 1;
        leaf.minStoredAncestryDepth = Math.min(
          leaf.minStoredAncestryDepth,
          path.length,
        );
        leaf.maxStoredAncestryDepth = Math.max(
          leaf.maxStoredAncestryDepth,
          path.length,
        );
        leaf.paths.add(path.join("/"));
        if (Object.hasOwn(options, "available")) {
          leaf.availability.add(
            options.available === true ? "available" : "unavailable",
          );
        }
        if (Object.hasOwn(options, "status"))
          leaf.availability.add(String(options.status));
        leaves.set(rev, leaf);
        return;
      }
      for (const child of children) visit(pos + 1, child, path);
    };

    for (const branch of metadata.rev_tree) {
      if (Number.isInteger(branch?.pos) && branch.ids)
        visit(branch.pos, branch.ids, []);
      else invalidNodeEntries += 1;
    }

    const duplicateNodes = [...revisions.entries()]
      .filter(([, value]) => value.entries > 1)
      .sort((left, right) => right[1].entries - left[1].entries)
      .slice(0, 40)
      .map(([rev, value]) => ({
        rev,
        entries: value.entries,
        duplicateEntries: value.entries - 1,
      }));
    const duplicateLeaves = [...leaves.values()]
      .filter((leaf) => leaf.occurrences > 1)
      .sort((left, right) => right.occurrences - left.occurrences)
      .slice(0, 40)
      .map((leaf) => ({
        rev: leaf.rev,
        entries: leaf.occurrences,
        duplicateEntries: leaf.occurrences - 1,
        ancestryDepthRange: [
          leaf.minStoredAncestryDepth,
          leaf.maxStoredAncestryDepth,
        ],
        distinctStoredPaths: leaf.paths.size,
        deleted: leaf.deleted,
      }));

    const output = {
      capturedAt: new Date().toISOString(),
      readOnly: true,
      databaseName: DATABASE_NAME,
      documentId: DOCUMENT_ID,
      winningRev: metadata.winningRev ?? null,
      metadata: {
        serializedMetadataBytes: new TextEncoder().encode(metadataText)
          .byteLength,
        serializedRevTreeBytes: new TextEncoder().encode(
          JSON.stringify(metadata.rev_tree),
        ).byteLength,
        rootBranchCount: metadata.rev_tree.length,
      },
      revisionTree: {
        nodeEntries,
        invalidNodeEntries,
        uniqueRevisionIds: revisions.size,
        duplicateNodeEntries: nodeEntries - revisions.size,
        revisionIdsRepeated: [...revisions.values()].filter(
          (value) => value.entries > 1,
        ).length,
        leafEntries,
        uniqueLeafRevisions: leaves.size,
        duplicateLeafEntries: leafEntries - leaves.size,
        liveUniqueLeaves: [...leaves.values()].filter((leaf) => !leaf.deleted)
          .length,
        deletedUniqueLeaves: [...leaves.values()].filter((leaf) => leaf.deleted)
          .length,
        maxStoredAncestryDepth,
        leafAncestryDepthRange: [...leaves.values()].length
          ? [
              Math.min(
                ...[...leaves.values()].map(
                  (leaf) => leaf.minStoredAncestryDepth,
                ),
              ),
              Math.max(
                ...[...leaves.values()].map(
                  (leaf) => leaf.maxStoredAncestryDepth,
                ),
              ),
            ]
          : [null, null],
      },
      uniqueLeaves: [...leaves.values()].map((leaf) => ({
        rev: leaf.rev,
        deleted: leaf.deleted,
        occurrences: leaf.occurrences,
        storedAncestryDepthRange: [
          leaf.minStoredAncestryDepth,
          leaf.maxStoredAncestryDepth,
        ],
        distinctStoredPaths: leaf.paths.size,
        metadataAvailability: [...leaf.availability].sort(),
      })),
      repeatedRevisionIds: duplicateNodes,
      repeatedLeafRevisionIds: duplicateLeaves,
      note: "Metadata availability flags are reported only as stored; this diagnostic does not read or confirm revision bodies.",
    };
    console.log(JSON.stringify(output, null, 2));
    return output;
  } finally {
    database.close();
  }
})().catch((error) => console.error(error));
