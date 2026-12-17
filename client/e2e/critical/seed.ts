import PouchDB from "pouchdb-browser";
import { signInWithEmailAndPassword, signInWithCustomToken } from "firebase/auth";
import { get, ref, set } from "firebase/database";
import { getHumanAuth, getSharedDataAuth, getSharedDataDatabase } from "../../src/firebase/apps";
import { createServiceItem } from "../../src/test/fixtures";
import { preferencesClusterLoadFallback } from "../../src/store/preferencesSlice";
import { getDefaultControllerProfiles } from "../../src/utils/controllerProfiles";
import { getDefaultDisplayOutputs } from "../../src/utils/displayOutputs";
import { serializeSongToV2Documents } from "../../src/utils/songPersistence";
import {
  MONITOR_SETTINGS_POUCH_ID,
  PREFERENCES_POUCH_ID,
  QUICK_LINKS_POUCH_ID,
  type DBBibleChapter,
  type ItemSlideType,
} from "../../src/types";

type CriticalFixtureConfig = {
  email: string;
  password: string;
  churchId: string;
  databaseName: string;
  deviceId: string;
  seedFixture?: boolean;
};

declare global {
  interface Window { __criticalFixtureConfig?: CriticalFixtureConfig; }
}

const root = document.getElementById("critical-fixture");
let stage = "loopback fixture validation";
const setStatus = (state: "ready" | "error", text: string) => {
  if (!root) return;
  root.textContent = text;
  document.body.dataset[state] = "true";
};

async function seed() {
  const startedAt = performance.now();
  if (!root || !["127.0.0.1", "localhost", "::1"].includes(location.hostname)) {
    throw new Error("Fixture page is restricted to loopback.");
  }
  const config = window.__criticalFixtureConfig;
  if (!config?.email || !config.password || !config.churchId || !config.databaseName || !config.deviceId) {
    throw new Error("Synthetic fixture configuration is incomplete.");
  }

  stage = "synthetic human authentication";
  const human = await signInWithEmailAndPassword(getHumanAuth(), config.email, config.password);
  stage = "local trusted-device session";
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

  stage = "shared-data token exchange";
  const tokenResponse = await fetch("/api/auth/shared-data-token", { credentials: "include" });
  const tokenPayload = await tokenResponse.json();
  if (!tokenResponse.ok || tokenPayload?.success !== true || typeof tokenPayload.token !== "string") {
    throw new Error(`Local shared-data authentication failed (HTTP ${tokenResponse.status}).`);
  }
  stage = "shared-data Firebase sign-in";
  await signInWithCustomToken(getSharedDataAuth(), tokenPayload.token);
  if (config.seedFixture) {
    stage = "content database fixture write and verification";
    const database = getSharedDataDatabase();
    const list = { _id: "critical-e2e-outline", name: "Critical E2E Outline" };
    const songId = "critical-e2e-song";
    const now = new Date().toISOString();
    const slides: ItemSlideType[] = [
      { id: "critical-title", type: "Title", name: "Title", boxes: [{ id: "title-box", words: "Critical E2E Song", width: 1920, height: 1080, fontSize: 58, fontColor: "#ffffff", align: "center" }] },
      { id: "critical-verse", type: "Verse", name: "Verse 1", boxes: [{ id: "verse-box", words: "A verse reaches the projector", width: 1920, height: 1080, fontSize: 48, fontColor: "#ffffff", align: "center" }] },
      { id: "critical-chorus", type: "Chorus", name: "Chorus", boxes: [{ id: "chorus-box", words: "The chorus follows on screen", width: 1920, height: 1080, fontSize: 48, fontColor: "#ffffff", align: "center" }] },
    ];
    const song = serializeSongToV2Documents({
      _id: songId,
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
    } as Parameters<typeof serializeSongToV2Documents>[0]);
    const songReference = createServiceItem({ _id: songId, name: "Critical E2E Song", listId: "critical-e2e-entry" });
    const bibleChapterId = "nkjv-Genesis-1";
    const fixtureDocs = [
      {
        _id: "ItemLists",
        docType: "itemLists",
        itemLists: [list],
        activeList: list,
        createdAt: now,
        updatedAt: now,
      },
      {
        _id: list._id,
        docType: "itemListDetails",
        name: list.name,
        items: [songReference],
        overlays: [],
        createdAt: now,
        updatedAt: now,
      },
      {
        _id: "allItems",
        docType: "allItems",
        items: [songReference],
        createdAt: now,
        updatedAt: now,
      },
      song.root,
      ...song.arrangements,
      ...song.slides,
      {
        _id: PREFERENCES_POUCH_ID,
        docType: "preferences",
        preferences: preferencesClusterLoadFallback.preferences,
        createdAt: now,
        updatedAt: now,
      },
      {
        _id: QUICK_LINKS_POUCH_ID,
        docType: "quickLinks",
        quickLinks: preferencesClusterLoadFallback.quickLinks,
        createdAt: now,
        updatedAt: now,
      },
      {
        _id: MONITOR_SETTINGS_POUCH_ID,
        docType: "monitorSettings",
        monitorSettings: preferencesClusterLoadFallback.monitorSettings,
        createdAt: now,
        updatedAt: now,
      },
    ];
    const remoteContent = new PouchDB(`${import.meta.env.VITE_COUCHDB_HOST}/worship-sync-${config.databaseName}`, {
      fetch: (url, options) => fetch(url, { ...options, credentials: "include" }),
    });
    try {
      const contentResults = await remoteContent.bulkDocs(fixtureDocs as PouchDB.Core.PutDocument<{}>[]);
      assertBulkDocsSucceeded(contentResults, fixtureDocs.map(({ _id }) => _id), "content");
      await verifyRemoteDocuments(remoteContent, fixtureDocs, "content");
    } finally {
      await remoteContent.close();
    }

    stage = "Bible database fixture write and verification";
    const bibleChapter: Omit<DBBibleChapter, "_rev"> = {
      _id: bibleChapterId,
      key: bibleChapterId,
      version: "nkjv",
      book: "Genesis",
      name: "1",
      index: 0,
      verses: [{ index: 0, name: "1", text: "Critical E2E Bible fixture." }],
      lastUpdated: now,
      isFromBibleGateway: false,
      createdAt: now,
      updatedAt: now,
    };
    const remoteBible = new PouchDB(`${import.meta.env.VITE_COUCHDB_HOST}/worship-sync-bibles`, {
      fetch: (url, options) => fetch(url, { ...options, credentials: "include" }),
    });
    try {
      const bibleResults = await remoteBible.bulkDocs([bibleChapter as PouchDB.Core.PutDocument<{}>]);
      assertBulkDocsSucceeded(bibleResults, [bibleChapterId], "Bible");
      const persistedBibleChapter = await remoteBible.get<DBBibleChapter>(bibleChapterId);
      if (persistedBibleChapter._id !== bibleChapterId || persistedBibleChapter.book !== "Genesis" || persistedBibleChapter.version !== "nkjv") {
        throw new Error("Synthetic Bible fixture did not persist with the expected identity.");
      }
    } finally {
      await remoteBible.close();
    }

    stage = "Firebase registry fixture write and verification";
    await set(ref(database, `churches/${config.churchId}/data`), {
      displayOutputs: getDefaultDisplayOutputs(),
      controllerProfiles: getDefaultControllerProfiles(),
      monitorSettings: {
        ...preferencesClusterLoadFallback.monitorSettings,
        showClock: false,
        timerFontSize: 72,
        unrelatedDisplayField: { keep: true },
        __worshipSyncPublicationSequence: 0,
        __worshipSyncPublishedSequence: 0,
      },
    });
    const persistedFirebaseSeed = (await get(ref(database, `churches/${config.churchId}/data`))).val();
    const persistedOutputs = persistedFirebaseSeed?.displayOutputs;
    if (!Array.isArray(persistedOutputs) || !persistedOutputs.some((output) => output?.id === "monitor") || !Array.isArray(persistedFirebaseSeed?.controllerProfiles)) {
      throw new Error("Synthetic Firebase registry fixture did not persist with the expected identities.");
    }
  }
  document.body.dataset.fixtureProvisioningMs = String(Math.round(performance.now() - startedAt));
  setStatus("ready", "Synthetic fixture ready.");
}

async function verifyRemoteDocuments(
  database: PouchDB.Database,
  expectedDocuments: Array<Record<string, unknown> & { _id: string }>,
  name: string,
) {
  for (const expected of expectedDocuments) {
    let actual: Record<string, unknown>;
    try {
      actual = await database.get<Record<string, unknown>>(expected._id);
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error ? ` (HTTP ${String(error.status)})` : "";
      throw new Error(`Synthetic ${name} fixture document ${expected._id} was not readable after write${status}.`);
    }
    if (actual._id !== expected._id || (expected.docType && actual.docType !== expected.docType)) {
      throw new Error(`Synthetic ${name} fixture identity mismatch for ${expected._id}.`);
    }
  }
}

function assertBulkDocsSucceeded(
  results: Array<PouchDB.Core.Response | PouchDB.Core.Error>,
  expectedIds: string[],
  database: string,
) {
  const failures = results.filter((result): result is PouchDB.Core.Error => !("ok" in result));
  if (results.length !== expectedIds.length || failures.length) {
    const failedIds = failures.map(({ id, reason, message }) => id || reason || message || "unknown document");
    throw new Error(`Synthetic ${database} fixture write failed for ${failedIds.join(", ") || "an unknown document"}.`);
  }
  const writtenIds = new Set(results.filter((result): result is PouchDB.Core.Response => "ok" in result && result.ok).map(({ id }) => id));
  const missingIds = expectedIds.filter((id) => !writtenIds.has(id));
  if (missingIds.length) {
    throw new Error(`Synthetic ${database} fixture write omitted ${missingIds.join(", ")}.`);
  }
}

void seed().catch((error) => {
  const detail = error && typeof error === "object" && "message" in error ? String(error.message) : String(error);
  setStatus("error", `Fixture setup failed at ${stage}: ${detail.slice(0, 300)}.`);
});
