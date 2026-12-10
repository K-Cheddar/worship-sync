/*
 * Read-only export of unique local PouchDB leaf revision IDs for _revs_diff.
 * Set DATABASE_NAME to the physical IndexedDB name, REMOTE_DATABASE_NAME to
 * the CouchDB name, then paste this file in the affected profile's DevTools
 * Console after content sync and application edits have been quiesced.
 */
(async () => {
  const DATABASE_NAME = "_pouch_worship-sync-eliathah";
  const REMOTE_DATABASE_NAME = "worship-sync-eliathah";
  const fail = (message) => {
    throw new Error(`[local leaf audit] ${message}`);
  };
  if (!DATABASE_NAME || DATABASE_NAME.includes("REPLACE_WITH")) {
    fail("Set DATABASE_NAME to the exact local content database name first.");
  }
  if (!REMOTE_DATABASE_NAME || REMOTE_DATABASE_NAME.includes("REPLACE_WITH")) {
    fail("Set REMOTE_DATABASE_NAME to the exact CouchDB content database name.");
  }
  if (typeof indexedDB.databases !== "function") {
    fail(
      "This Chrome version does not expose indexedDB.databases(); no database was opened.",
    );
  }

  const names = await indexedDB.databases();
  if (!names.some((entry) => entry.name === DATABASE_NAME)) {
    fail(
      `Database ${DATABASE_NAME} is not present. Existing names: ${
        names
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
    const documents = [];
    const excluded = [];
    let metadataRowsRead = 0;
    let localUniqueLeafRevisionCount = 0;
    let duplicateLeafEntryCount = 0;
    let metadataAvailableTrue = 0;
    let metadataAvailableFalse = 0;
    let metadataAvailabilityUnknown = 0;

    const acceptRow = (row) => {
      metadataRowsRead += 1;
      const id = typeof row?.id === "string" ? row.id : "";
      let metadata;
      try {
        metadata =
          typeof row?.data === "string" ? JSON.parse(row.data) : row?.data;
      } catch {
        excluded.push({
          documentId: id || null,
          reason: "invalid-metadata-json",
        });
        return;
      }
      if (!id) {
        excluded.push({
          documentId: null,
          reason: "metadata-row-has-no-document-id",
        });
        return;
      }
      if (id.startsWith("_local/")) {
        excluded.push({
          documentId: id,
          reason: "pouch-local-document-not-a-replicated-revision",
        });
        return;
      }
      if (!Array.isArray(metadata?.rev_tree)) {
        excluded.push({ documentId: id, reason: "no-revision-tree" });
        return;
      }

      const leafMap = new Map();
      let leafEntries = 0;
      let invalidNodeEntries = 0;
      const visit = (pos, node) => {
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
        if (!children.length) {
          leafEntries += 1;
          const rev = `${pos}-${hash}`;
          const leaf = leafMap.get(rev) ?? {
            rev,
            deletedStates: new Set(),
            metadataAvailability: new Set(),
          };
          leaf.deletedStates.add(options.deleted === true ? "deleted" : "live");
          if (Object.hasOwn(options, "available")) {
            leaf.metadataAvailability.add(
              options.available === true ? "available" : "unavailable",
            );
          } else if (Object.hasOwn(options, "status")) {
            leaf.metadataAvailability.add(String(options.status));
          } else {
            leaf.metadataAvailability.add("unknown");
          }
          leafMap.set(rev, leaf);
          return;
        }
        for (const child of children) visit(pos + 1, child);
      };
      for (const branch of metadata.rev_tree) {
        if (Number.isInteger(branch?.pos) && branch.ids)
          visit(branch.pos, branch.ids);
        else invalidNodeEntries += 1;
      }
      if (invalidNodeEntries) {
        excluded.push({
          documentId: id,
          reason: "malformed-revision-tree-node",
          invalidNodeEntries,
        });
        return;
      }
      if (!leafMap.size) {
        excluded.push({
          documentId: id,
          reason: "revision-tree-has-no-leaves",
        });
        return;
      }

      const leaves = [...leafMap.values()].map((leaf) => {
        const states = [...leaf.metadataAvailability].sort();
        const metadataAvailability =
          states.length === 1 ? states[0] : "inconsistent";
        const deleted =
          leaf.deletedStates.size === 1
            ? leaf.deletedStates.has("deleted")
            : null;
        if (metadataAvailability === "available") metadataAvailableTrue += 1;
        else if (metadataAvailability === "unavailable")
          metadataAvailableFalse += 1;
        else metadataAvailabilityUnknown += 1;
        return {
          rev: leaf.rev,
          deleted,
          inconsistentDeletedState: leaf.deletedStates.size > 1,
          metadataAvailability,
        };
      });
      localUniqueLeafRevisionCount += leaves.length;
      duplicateLeafEntryCount += Math.max(0, leafEntries - leaves.length);
      documents.push({ documentId: id, leaves });
    };

    await new Promise((resolve, reject) => {
      const cursorRequest = tx.objectStore("document-store").openCursor();
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor) return;
        try {
          acceptRow(cursor.value);
          cursor.continue();
        } catch (error) {
          reject(error);
        }
      };
      cursorRequest.onerror = () =>
        reject(cursorRequest.error ?? new Error("Metadata scan failed."));
      tx.oncomplete = resolve;
      tx.onabort = () =>
        reject(tx.error ?? new Error("Metadata transaction aborted."));
    });

    documents.sort((left, right) =>
      left.documentId.localeCompare(right.documentId),
    );
    excluded.sort((left, right) =>
      String(left.documentId).localeCompare(String(right.documentId)),
    );
    const exportData = {
      format: "worship-sync-local-leaf-audit-v1",
      capturedAt: new Date().toISOString(),
      readOnly: true,
      indexedDbName: DATABASE_NAME,
      localDatabaseName: DATABASE_NAME.replace(/^_pouch_/, ""),
      remoteDatabaseName: REMOTE_DATABASE_NAME,
      snapshot:
        "One IndexedDB readonly transaction over document-store; excludes application memory, queued writes, and drafts.",
      summary: {
        metadataRowsRead,
        documentsWithRevisionTrees: documents.length,
        localUniqueLeafRevisionCount,
        duplicateLeafEntryCount,
        metadataAvailableTrue,
        metadataAvailableFalse,
        metadataAvailabilityUnknown,
        excludedRows: excluded.length,
      },
      documents,
      exclusions: excluded,
      bodyAvailability:
        "not-confirmed; available/unavailable values are PouchDB metadata flags, not body reads",
    };

    const payload = JSON.stringify(exportData);
    const blobUrl = URL.createObjectURL(
      new Blob([payload], { type: "application/json" }),
    );
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = `worship-sync-local-leaves-${exportData.localDatabaseName}-${new Date().toISOString().replaceAll(":", "-")}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
    console.log(
      JSON.stringify(
        {
          ...exportData.summary,
          indexedDbName: DATABASE_NAME,
          localDatabaseName: exportData.localDatabaseName,
          remoteDatabaseName: REMOTE_DATABASE_NAME,
          downloadedFile: link.download,
          readOnly: true,
        },
        null,
        2,
      ),
    );
    return exportData.summary;
  } finally {
    database.close();
  }
})().catch((error) => console.error(error));
