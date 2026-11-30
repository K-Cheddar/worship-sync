import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "net.worshipsync.app",
  appName: "WorshipSync",
  webDir: "dist-capacitor",
  server: {
    // Android serves local assets from this same-site host. Sharing the
    // worshipsync.net site with the API and CouchDB allows their secure,
    // same-site cookies to work without enabling global third-party cookies.
    hostname: "app.worshipsync.net",
    androidScheme: "https",
  },
  plugins: {
    CapacitorCookies: { enabled: true },
    // Keep WebView fetch semantics for PouchDB, Firebase, streaming and binary
    // consumers. Native HTTP replacement is intentionally not enabled.
    CapacitorHttp: { enabled: false },
  },
};

export default config;
