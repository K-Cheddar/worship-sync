import PouchDB from "pouchdb-browser";
import { signInWithEmailAndPassword, signInWithCustomToken } from "firebase/auth";
import { ref, set } from "firebase/database";
import { getHumanAuth, getSharedDataAuth, getSharedDataDatabase } from "../../src/firebase/apps";

type CriticalFixtureConfig = {
  email: string;
  password: string;
  churchId: string;
  databaseName: string;
  deviceId: string;
};

declare global {
  interface Window { __criticalFixtureConfig?: CriticalFixtureConfig; }
}

const root = document.getElementById("critical-fixture");
const setStatus = (state: "ready" | "error", text: string) => {
  if (!root) return;
  root.textContent = text;
  document.body.dataset[state] = "true";
};

async function seed() {
  if (!root || !["127.0.0.1", "localhost", "::1"].includes(location.hostname)) {
    throw new Error("Fixture page is restricted to loopback.");
  }
  const config = window.__criticalFixtureConfig;
  if (!config?.email || !config.password || !config.churchId || !config.databaseName || !config.deviceId) {
    throw new Error("Synthetic fixture configuration is incomplete.");
  }

  const human = await signInWithEmailAndPassword(getHumanAuth(), config.email, config.password);
  const sessionResponse = await fetch("/api/auth/session", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      idToken: await human.user.getIdToken(true),
      deviceId: config.deviceId,
      userAgent: navigator.userAgent,
      platform: navigator.platform,
      deviceLabel: "Critical E2E browser",
      requestNewCode: false,
    }),
  });
  const session = await sessionResponse.json();
  if (!sessionResponse.ok || session?.bootstrap?.authenticated !== true || session.bootstrap.churchId !== config.churchId) {
    throw new Error(`Local app authentication failed (HTTP ${sessionResponse.status}).`);
  }

  const tokenResponse = await fetch("/api/auth/shared-data-token", { credentials: "include" });
  const tokenPayload = await tokenResponse.json();
  if (!tokenResponse.ok || tokenPayload?.success !== true || typeof tokenPayload.token !== "string") {
    throw new Error(`Local shared-data authentication failed (HTTP ${tokenResponse.status}).`);
  }
  await signInWithCustomToken(getSharedDataAuth(), tokenPayload.token);
  const database = getSharedDataDatabase();
  await set(ref(database, `churches/${config.churchId}/data/monitorSettings`), {
    showClock: false,
    timerFontSize: 72,
    unrelatedDisplayField: { keep: true },
  });

  const list = { _id: "critical-e2e-outline", name: "Critical E2E Outline" };
  const songId = "critical-e2e-song";
  const slides = [
    { id: "critical-title", type: "Title", name: "Title", boxes: [{ id: "title-box", words: "Critical E2E Song", width: 1920, height: 1080, fontSize: 58, fontColor: "#ffffff", align: "center" }] },
    { id: "critical-verse", type: "Verse", name: "Verse 1", boxes: [{ id: "verse-box", words: "A verse reaches the projector", width: 1920, height: 1080, fontSize: 48, fontColor: "#ffffff", align: "center" }] },
    { id: "critical-chorus", type: "Chorus", name: "Chorus", boxes: [{ id: "chorus-box", words: "The chorus follows on screen", width: 1920, height: 1080, fontSize: 48, fontColor: "#ffffff", align: "center" }] },
  ];
  const docs = new PouchDB(`worship-sync-${config.databaseName}`);
  const fixtureDocs = [
    {
      _id: "ItemLists",
      docType: "itemLists",
      itemLists: [list],
      activeList: list,
    },
    {
      _id: list._id,
      docType: "itemListDetails",
      name: list.name,
      items: [{ _id: songId, name: "Critical E2E Song", type: "song", listId: "critical-e2e-entry" }],
      overlays: [],
    },
    {
      _id: songId,
      docType: "item",
      name: "Critical E2E Song",
      type: "song",
      selectedArrangement: 0,
      shouldSendTo: { projector: true, monitor: true, stream: true },
      arrangements: [{
        id: "critical-master",
        name: "Master",
        formattedLyrics: [],
        songOrder: slides.map(({ id, name }) => ({ id, name })),
        slides,
      }],
      slides: [],
    },
  ];
  await docs.bulkDocs(fixtureDocs as PouchDB.Core.PutDocument<{}>[]);
  await docs.close();
  setStatus("ready", "Synthetic fixture ready.");
}

void seed().catch((error) => {
  const name = error && typeof error === "object" && "name" in error ? String(error.name) : "Error";
  setStatus("error", `Fixture setup failed (${name}).`);
});
