import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { chromium } from "@playwright/test";
import { compareLocalLeaves, readLocalAudit } from "./inspect-couchdb-recovery.mjs";

const browser = await chromium.launch({ headless: true });
const directory = await mkdtemp(path.join(os.tmpdir(), "worshipsync-leaf-audit-"));
const server = createServer((_request, response) => response.end("<!doctype html><html><body></body></html>"));
const page = await browser.newPage({ acceptDownloads: true });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("console", (message) => {
  if (message.type() === "error") errors.push(message.text());
});

try {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  await page.goto(`http://127.0.0.1:${address.port}`);
  const scriptPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "browser-local-leaf-audit.js");
  const script = await readFile(scriptPath, "utf8");
  const documentId = "credits-outline-祷告-🎵";
  const remoteDatabaseName = "worship-sync-audit-proof";
  const generations = [
    { indexedDbName: `_pouch_${remoteDatabaseName}`, localDatabaseName: remoteDatabaseName },
    { indexedDbName: `_pouch_${remoteDatabaseName}-recovery-abc123`, localDatabaseName: `${remoteDatabaseName}-recovery-abc123` },
  ];

  for (const [index, generation] of generations.entries()) {
    await page.evaluate(async ({ indexedDbName, documentId, index }) => {
      const database = await new Promise((resolve, reject) => {
        const request = indexedDB.open(indexedDbName, 1);
        request.onupgradeneeded = () => request.result.createObjectStore("document-store", { keyPath: "id" });
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise((resolve, reject) => {
        const transaction = database.transaction("document-store", "readwrite");
        transaction.objectStore("document-store").put({
          id: documentId,
          data: JSON.stringify({ rev_tree: [{ pos: 1, ids: [`leaf-${index}`, { status: "available" }, []] }] }),
        });
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
      });
      database.close();
    }, { ...generation, documentId, index });

    const downloadPath = path.join(directory, `generation-${index}.json`);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.addScriptTag({ content: script.replace(
        'const DATABASE_NAME = "_pouch_worship-sync-eliathah";',
        `const DATABASE_NAME = "${generation.indexedDbName}";`,
      ).replace(
        'const REMOTE_DATABASE_NAME = "worship-sync-eliathah";',
        `const REMOTE_DATABASE_NAME = "${remoteDatabaseName}";`,
      ) }),
    ]);
    await download.saveAs(downloadPath);
    const audit = await readLocalAudit(downloadPath, remoteDatabaseName);
    assert.equal(audit.format, "worship-sync-local-leaf-audit-v1");
    assert.equal(audit.indexedDbName, generation.indexedDbName);
    assert.equal(audit.localDatabaseName, generation.localDatabaseName);
    assert.equal(audit.remoteDatabaseName, remoteDatabaseName);
    assert.equal(audit.documents[0].documentId, documentId);

    const requested = [];
    const comparison = await compareLocalLeaves({
      host: new URL("https://couchdb.example/"),
      post: async (url, body) => {
        requested.push({ url: new URL(url), body });
        return {};
      },
    }, remoteDatabaseName, audit, 100, []);
    assert.equal(requested[0].url.pathname, `/${remoteDatabaseName}/_revs_diff`);
    assert.deepEqual(Object.keys(requested[0].body), [documentId]);
    assert.equal(comparison.input.localDatabaseName, generation.localDatabaseName);
  }

  assert.deepEqual(errors, []);
  console.log("Browser audit exports from original and recovered generations matched the reader and preserved Unicode IDs.");
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  await rm(directory, { recursive: true, force: true });
}
