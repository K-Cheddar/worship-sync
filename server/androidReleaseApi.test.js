import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import cors from "cors";
import { createAndroidReleaseHandler } from "./androidReleaseApi.js";
import { normalizeCorsOrigin } from "./originPolicy.js";

const createServer = async (service) => {
  const app = express();
  const allowedOrigins = new Set([
    "https://app.worshipsync.net",
    normalizeCorsOrigin("capacitor://app.worshipsync.net"),
  ]);
  app.use(cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.has(origin)) callback(null, true);
      else callback(new Error("Origin not allowed by CORS"));
    },
    credentials: true,
  }));
  app.get("/api/releases/android/latest", createAndroidReleaseHandler(service));
  const server = await new Promise((resolve) => {
    const listeningServer = app.listen(0, "127.0.0.1", () => resolve(listeningServer));
  });
  const address = server.address();
  return {
    url: `http://127.0.0.1:${address.port}/api/releases/android/latest`,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
};

test("serves an unauthenticated read-only Android release lookup and keeps native CORS working", async () => {
  const service = {
    lookup: async () => ({
      status: "available",
      release: {
        versionName: "2.60.1",
        versionCode: 2_060_001,
        apkUrl: "https://github.com/K-Cheddar/worship-sync/releases/download/v2.60.1/WorshipSync-Android-2.60.1.apk",
        sha256: "a5ab94d796a2d3b7283396ff3c0cf6610612dba195980c6cce7f79504f3b708e",
        signingCertificateSha256: "55fd98d2c9132b541ac7db42d94540d25edc8b318f273baa63406ff5b0584903",
      },
    }),
  };
  const server = await createServer(service);
  try {
    const response = await fetch(server.url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), await service.lookup());

    const nativeResponse = await fetch(server.url, {
      headers: { Origin: "capacitor://app.worshipsync.net" },
    });
    assert.equal(nativeResponse.status, 200);
    assert.equal(nativeResponse.headers.get("access-control-allow-origin"), "capacitor://app.worshipsync.net");
  } finally {
    await server.close();
  }
});

