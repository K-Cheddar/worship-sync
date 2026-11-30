import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium, _electron } from "playwright";

const require = createRequire(import.meta.url);
const pouchSource = await readFile(require.resolve("pouchdb/dist/pouchdb.js"));
const renderer = `<!doctype html><title>Credits storage test</title>
<script src="/pouch.js"></script>
<script>
  window.db = new PouchDB("disposable-credits-storage-test");
  window.watchCredit = async () => {
    const info = await db.info();
    window.creditChange = new Promise((resolve, reject) => {
      const feed = db.changes({ since: info.update_seq, live: true, include_docs: true });
      feed.on("change", ({doc}) => {
        feed.cancel();
        resolve(doc);
      }).on("error", reject);
    });
  };
</script>`;
const server = createServer((req, res) => {
  if (req.url === "/pouch.js") {
    res.writeHead(200, { "Content-Type": "text/javascript" }).end(pouchSource);
  } else {
    res.writeHead(200, { "Content-Type": "text/html" }).end(renderer);
  }
});

async function checkSharedStorage(writer, reader, isolated, origin, label) {
  await Promise.all([writer.goto(origin), reader.goto(origin), isolated.goto(origin)]);
  await reader.evaluate(() => window.watchCredit());
  const id = "credits-outline-disposable-credit-band";
  const saved = await writer.evaluate((doc) => window.db.put(doc), {
    _id: id, id: "band", docType: "credit", text: label,
  });
  const observed = await Promise.race([
    reader.evaluate(() => window.creditChange),
    reader.waitForTimeout(5000).then(() => { throw new Error(`${label}: timed out waiting for the native changes feed`); }),
  ]);
  assert.equal(observed._rev, saved.rev);
  assert.equal(observed.text, label);
  assert.equal(await isolated.evaluate((docId) => window.db.get(docId).then(() => 200, error => error.status), id), 404);
  console.log(`${label}: shared contexts received the change and independent storage remained isolated`);
}

await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
try {
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    const shared = await browser.newContext();
    const separate = await browser.newContext();
    await checkSharedStorage(await shared.newPage(), await shared.newPage(), await separate.newPage(), origin, "Chromium tabs");
  } finally {
    await browser.close();
  }

  const directory = await mkdtemp(join(tmpdir(), "worshipsync-credits-electron-"));
  const main = join(directory, "main.cjs");
  await writeFile(main, `const { app, BrowserWindow } = require("electron");
    app.disableHardwareAcceleration();
    app.setPath("userData", ${JSON.stringify(directory)});
    app.whenReady().then(() => { global.windows = []; });`);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const desktop = await _electron.launch({ executablePath: require("electron"), args: [main, "--disable-gpu", "--disable-software-rasterizer"], env });
  try {
    async function newWindow(partition) {
      const windowEvent = desktop.waitForEvent("window");
      await desktop.evaluate(({ BrowserWindow }, selectedPartition) => {
        const window = new BrowserWindow({ show: false, webPreferences: { partition: selectedPartition } });
        global.windows.push(window);
        void window.loadURL("about:blank").catch(() => {});
      }, partition);
      return windowEvent;
    }
    await checkSharedStorage(
      await newWindow("persist:worshipsync"),
      await newWindow("persist:worshipsync"),
      await newWindow("persist:worshipsync-independent"),
      origin,
      "Electron controller partitions",
    );
  } finally {
    await desktop.close();
  }
} finally {
  server.close();
}
