import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";

export type NativePageFindProvider = "android-webview" | "ios-wkwebview" | "unsupported";

export type NativePageFindResult = {
  sessionId: string;
  activeMatchOrdinal: number;
  matches: number;
  finalUpdate: boolean;
};

type NativePageFindPlugin = {
  getCapabilities: () => Promise<{
    supported: boolean;
    provider: NativePageFindProvider;
  }>;
  find: (request: { query: string; sessionId: string }) => Promise<void>;
  findNext: (request?: { sessionId: string; forward: boolean }) => Promise<void>;
  clear: (request: { sessionId: string }) => Promise<void>;
  presentFind: () => Promise<void>;
  dismissFind: () => Promise<void>;
  findPrevious: () => Promise<void>;
  addListener: (
    eventName: "results",
    listener: (result: NativePageFindResult) => void,
  ) => Promise<PluginListenerHandle>;
};

export const NativePageFind = registerPlugin<NativePageFindPlugin>("NativePageFind");
