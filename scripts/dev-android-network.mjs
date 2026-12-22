import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
dotenv.config({ path: path.join(ROOT_DIR, ".env"), override: false });
dotenv.config({ path: path.join(ROOT_DIR, "client", ".env.local"), override: false });
dotenv.config({ path: path.join(ROOT_DIR, "client", ".env"), override: false });

export const isAndroidNetworkingEnabled = (value = process.env.WORSHIPSYNC_ANDROID_NETWORKING) =>
  !["0", "false", "no", "off"].includes(String(value ?? "true").trim().toLowerCase());

const delayOrAbort = (signal, milliseconds) => new Promise((resolve) => {
  if (signal.aborted) return resolve();
  const timer = setTimeout(done, milliseconds);
  function done() {
    clearTimeout(timer);
    signal.removeEventListener("abort", done);
    resolve();
  }
  signal.addEventListener("abort", done, { once: true });
});

const run = async () => {
  if (!isAndroidNetworkingEnabled()) {
    console.log("[Android networking] Disabled by WORSHIPSYNC_ANDROID_NETWORKING.");
    return;
  }

  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  try {
    while (!controller.signal.aborted) {
      try {
        const { watchAndroidNetwork } = await import("../client/scripts/capacitor-android-network.mjs");
        await watchAndroidNetwork({ signal: controller.signal });
      } catch (error) {
        console.warn(`[Android networking] Watcher stopped unexpectedly (${error.message}); retrying while development continues.`);
        await delayOrAbort(controller.signal, 3000);
      }
    }
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await run();
}
