import type { CapacitorConfig } from "@capacitor/cli";
import { resolveCapacitorWebDirectory } from "./scripts/capacitor-build-staging.mjs";

const config: CapacitorConfig = {
  appId: "net.worshipsync.app",
  appName: "WorshipSync",
  webDir: resolveCapacitorWebDirectory(),
  server: {
    // Android serves local assets from this same-site host. Sharing the
    // worshipsync.net site with the API and CouchDB allows their secure,
    // same-site cookies to work without enabling global third-party cookies.
    hostname: "app.worshipsync.net",
    androidScheme: "https",
  },
  plugins: {
    // Keep edge-to-edge content while exposing native inset values to the
    // shared CSS safe-area variables on Android WebViews before Chromium 140.
    SystemBars: {
      insetsHandling: "css",
      initialViewportFitValueHint: "cover",
    },
    CapacitorCookies: { enabled: true },
    // Keep WebView fetch semantics for PouchDB, Firebase, streaming and binary
    // consumers. Native HTTP replacement is intentionally not enabled.
    CapacitorHttp: { enabled: false },
  },
  // Cordova bridge calls can contain secure-storage values in their payloads.
  // Keep Capacitor and WebView console forwarding out of Logcat in every build.
  loggingBehavior: "none",
  android: { loggingBehavior: "none" },
};

export default config;
