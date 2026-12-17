import React from "react";
import { createRoot } from "react-dom/client";
import "../src/index.css";
import ControllerLoadingOverlay from "../src/components/ControllerPageShell/ControllerLoadingOverlay";
import { ControllerInfoContext } from "../src/context/controllerInfo";

const params = new URLSearchParams(window.location.search);
const mode = params.get("mode") ?? "progress";
const stage = params.get("stage") ?? "checking";
const now = Date.now();
const contentDatabaseRecovery = mode === "banner"
  ? {
      status: "deferred" as const,
      savedContentAvailable: true,
      reason: "single-context-prerequisite" as const,
      message: "Save any open edits and close other WorshipSync tabs/windows using this same browser profile or Electron installation, then try again.",
      record: {
        status: "deferred" as const,
        originalMetrics: {
          documentCount: 12,
          metadataBytes: 8_322_999,
          maxMetadataBytesPerDocument: 8_322_999,
          nodeEntries: 136_916,
          maxNodeEntriesPerDocument: 136_916,
          uniqueRevisionCount: 2_418,
          duplicateNodeEntries: 134_498,
          maxDuplicateNodeEntriesPerDocument: 134_498,
          maxDuplicateRatioPerDocument: 134_498 / 136_916,
          leafEntries: 180,
          uniqueLeafCount: 180,
          duplicateLeafEntries: 0,
          complexDocumentCount: 1,
        },
      },
    }
  : {
      status: "optimizing" as const,
      progress: stage === "refreshing"
        ? { stage: "refreshing" as const, downloadedCount: 73 }
        : stage === "verifying"
          ? { stage: "verifying" as const, completed: 121, total: 180 }
          : { stage: "checking" as const, completed: 121, total: 180 },
    };

const controllerInfo = {
  contentDatabaseRecovery,
  retryContentDatabaseRecovery: async () => false,
};

function Preview() {
  return (
    <ControllerInfoContext.Provider value={controllerInfo as never}>
      <div className="dark flex h-dvh w-dvw flex-col overflow-hidden bg-homepage-canvas text-white">
        <ControllerLoadingOverlay
          dbProgress={null}
          connectionStatus={{ status: mode === "banner" ? "failed" : "connecting", retryCount: 0 }}
          startupInfo={{
            stage: mode === "banner" ? "completed" : "optimizing-offline-content",
            startedAt: now,
            lastMeaningfulActivityAt: now,
            failure: null,
          }}
        />
        <header className="flex h-12 shrink-0 items-center border-b border-gray-500 bg-homepage-canvas px-4 text-sm font-medium" data-testid="preview-toolbar">
          WorshipSync toolbar
        </header>
        <main className="min-h-0 flex-1 p-4">
          <section className="rounded-lg border border-gray-600 bg-gray-800 p-4">
            <h1 className="text-lg font-semibold">Saved content</h1>
            <p className="mt-2 text-sm text-gray-300">Your church's saved songs, outlines, and service plans appear here.</p>
          </section>
        </main>
      </div>
    </ControllerInfoContext.Provider>
  );
}

createRoot(document.getElementById("root")!).render(<Preview />);
