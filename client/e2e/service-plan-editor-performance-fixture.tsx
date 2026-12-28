import React, { Profiler } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import ServicePlanEditor from "../src/pages/Services/ServicePlanEditor";
import { GlobalInfoContext } from "../src/context/globalInfo";
import { ControllerInfoContext } from "../src/context/controllerInfo";
import { ToastProvider } from "../src/context/toastContext";
import { RehearsalPlaybackProvider } from "../src/components/RehearsalPlayer/RehearsalPlaybackContext";
import { plainTextToRichText } from "../src/types/richText";
import "../src/index.css";

declare global {
  interface Window {
    __servicePlanProfileEvents: Array<{
      phase: string;
      actualDuration: number;
      baseDuration: number;
      startTime: number;
      commitTime: number;
    }>;
    __servicePlanTransitionStarts: Array<{ mode: string; at: number }>;
    __servicePlanLongTasks: Array<{ startTime: number; duration: number }>;
    __servicePlanFixturePlan: Record<string, unknown>;
    __servicePlanLongTaskObserver?: PerformanceObserver;
  }
}

const count = Math.max(1, Number(new URLSearchParams(location.search).get("items")) || 12);
const sectionCount = Math.max(1, Math.ceil(count / 10));
const microphoneIds = Array.from({ length: 14 }, (_, index) => "mic-" + index);
const iemIds = Array.from({ length: 12 }, (_, index) => "iem-" + index);
const microphones = microphoneIds.map((id, index) => ({
  id,
  name: "Mic " + (index + 1),
  type: index % 2 ? "Headset" : "Handheld",
  color: index % 2 ? "#60a5fa" : "#f472b6",
}));
const equipment = iemIds.map((id, index) => ({
  id,
  category: "iem",
  subtype: index % 2 ? "beltpack" : "earpiece",
  name: "IEM " + (index + 1),
  color: "#a78bfa",
}));
const positions = Array.from({ length: 12 }, (_, index) => ({
  churchId: "performance-church",
  teamId: "team-" + (index % 3),
  positionId: "position-" + index,
  name: ["Keys", "Vocal", "Camera", "Audio"][index % 4] + " " + (index + 1),
}));
const teams = Array.from({ length: 3 }, (_, index) => ({
  churchId: "performance-church",
  teamId: "team-" + index,
  name: ["Band", "Production", "Worship"][index],
  memberIds: [],
}));

let cursor = 10 * 60;
const elements = Array.from({ length: count }, (_, index) => {
  const minutes = Math.floor(cursor);
  const hh = String(Math.floor((minutes % 1440) / 60)).padStart(2, "0");
  const mm = String(minutes % 60).padStart(2, "0");
  const seconds = [75, 120, 185, 240][index % 4];
  cursor += seconds / 60;
  const id = "item-" + index;
  const assignee = {
    id: "assignee-" + index,
    name: "Volunteer " + ((index % 12) + 1),
    memberId: "member-" + (index % 12),
    microphoneIds: [microphoneIds[index % microphoneIds.length]],
    iemIds: [iemIds[index % iemIds.length]],
  };
  return {
    id,
    type: index % 8 === 0 ? "song" : index % 9 === 0 ? "bible" : "free",
    title: plainTextToRichText(
      index % 8 === 0 ? "Song " + (index + 1) : "Plan item " + (index + 1),
    ),
    notes: plainTextToRichText("General notes for item " + (index + 1)),
    teamNotes: [
      {
        id: "team-note-" + index,
        scope: "team",
        teamId: teams[index % teams.length].teamId,
        label: teams[index % teams.length].name,
        note: plainTextToRichText("Team cue for item " + (index + 1)),
      },
      {
        id: "role-note-" + index,
        scope: "role",
        positionId: positions[index % positions.length].positionId,
        label: positions[index % positions.length].name,
        note: plainTextToRichText("Role cue for item " + (index + 1)),
      },
    ],
    startTime: hh + ":" + mm,
    durationSeconds: seconds,
    durationMinutes: seconds / 60,
    assignees: [assignee],
    scheduledPositionIds: [positions[index % positions.length].positionId],
    songRefs: index % 8 === 0
      ? [{ id: "song-ref-" + index, kind: "library", songId: "song-" + index, songName: "Song " + (index + 1) }]
      : undefined,
    scriptureRefs: index % 9 === 0
      ? [{ id: "scripture-ref-" + index, label: "John 3:16 (NIV)", book: "John", chapter: "3", verseRange: "16", version: "NIV" }]
      : undefined,
    resources: [
      { id: "document-" + index, type: "document", title: "Run of show " + (index + 1) },
      { id: "link-" + index, type: "url", title: "Reference " + (index + 1), url: "https://example.invalid/reference" },
    ],
  };
});

const sections = Array.from({ length: sectionCount }, (_, index) => ({
  id: "section-" + index,
  name: ["Gathering", "Worship", "Word", "Response", "Sending"][index % 5] + " " + (index + 1),
  phase: index === 0 ? "pre" : index === sectionCount - 1 ? "post" : "main",
  elements: elements.slice(index * 10, Math.min((index + 1) * 10, count)),
}));

const plan = {
  planId: "performance-church::service-1@2026-07-26",
  churchId: "performance-church",
  planKey: "service-1@2026-07-26",
  serviceId: "service-1",
  date: "2026-07-26",
  startsAt: "2026-07-26T14:00:00.000Z",
  timezone: "America/New_York",
  name: "Performance Fixture Service",
  revision: 1,
  sections,
};

const initialState = {
  allDocs: { allSongDocs: [], allFreeFormDocs: [], songLibraryDiagnostics: [], isInitialized: true },
  undoable: { present: { preferences: { scrollbarWidth: "thin" } } },
};
const store = configureStore({ reducer: (state = initialState) => state });
const globalInfo = {
  churchId: "performance-church",
  userId: "performance-user",
  loginState: "success",
  sessionKind: "human",
  canUseTeamsLiveSync: false,
  access: {},
  churchBranding: null,
  churchIntegrations: { planningCenter: { enabled: false, connected: false } },
};

window.__servicePlanProfileEvents = [];
window.__servicePlanTransitionStarts = [];
window.__servicePlanLongTasks = [];
if (PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
  window.__servicePlanLongTaskObserver = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      window.__servicePlanLongTasks.push({
        startTime: entry.startTime,
        duration: entry.duration,
      });
    }
  });
  window.__servicePlanLongTaskObserver.observe({ type: "longtask", buffered: true });
}
window.__servicePlanFixturePlan = plan;
document.addEventListener("click", (event) => {
  const button = (event.target as Element | null)?.closest("button");
  const mode = button?.textContent?.trim();
  if (mode === "Edit" || mode === "Done") {
    window.__servicePlanTransitionStarts.push({ mode, at: performance.now() });
  }
}, true);

const onProfileRender: React.ProfilerOnRenderCallback = (
  _id,
  phase,
  actualDuration,
  baseDuration,
  startTime,
  commitTime,
) => {
  window.__servicePlanProfileEvents.push({
    phase,
    actualDuration,
    baseDuration,
    startTime,
    commitTime,
  });
};

const root = createRoot(document.getElementById("root")!);
root.render(
  <Provider store={store as never}>
    <GlobalInfoContext.Provider value={globalInfo as never}>
      <ControllerInfoContext.Provider value={null}>
        <ToastProvider>
          <RehearsalPlaybackProvider>
            <Profiler id="service-plan-editor" onRender={onProfileRender}>
              <ServicePlanEditor
                service={{
                  id: "service-1",
                  serviceId: "service-1",
                  churchId: "performance-church",
                  name: "Performance Fixture Service",
                  timerType: "countdown",
                  reccurence: "one_time",
                  dateTimeISO: "2026-07-26T14:00:00.000Z",
                } as never}
                occurrence={{
                  occurrenceId: "service-1@2026-07-26T14:00:00.000Z",
                  serviceId: "service-1",
                  name: "Performance Fixture Service",
                  startsAt: "2026-07-26T14:00:00.000Z",
                } as never}
                members={[]}
                positions={positions as never}
                teams={teams as never}
                scheduledEquipmentHolders={new Map()}
                scheduledEquipmentStatus="ready"
                canEdit
              />
            </Profiler>
          </RehearsalPlaybackProvider>
        </ToastProvider>
      </ControllerInfoContext.Provider>
    </GlobalInfoContext.Provider>
  </Provider>,
);
