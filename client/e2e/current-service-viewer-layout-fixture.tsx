import React, { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import "../src/index.css";
import ServicePublicView from "../src/pages/ServicePublicView";
import type { PublicServiceFlowSnapshot } from "../src/services/serviceFlowTypes";

const startsAt = new Date(Date.now() + 60_000).toISOString();
const notes = (text: string) => ({
  blocks: [{ type: "paragraph" as const, spans: [{ text }] }],
});
const microphones = ["Blue", "Red", "Green", "Spare"];
const participants = "Alex Morgan, Chris O'Connell, Jordan Lee, and Avery Stone";

const baseSnapshot: PublicServiceFlowSnapshot = {
  success: true,
  churchName: "Grace Community Chapel",
  churchSecondaryColor: "#f59e0b",
  serverNowMs: Date.now(),
  roles: [
    { positionId: "worship-lead", label: "Worship lead", teamId: "worship", teamName: "Worship Team" },
    { positionId: "sound", label: "Sound operator", teamId: "production", teamName: "Production Team" },
  ],
  service: {
    shareId: "current-viewer-layout-fixture",
    viewMode: "team",
    title: "Sunday Morning Service",
    startsAt,
    timezone: "UTC",
    revision: 1,
    sections: [{
      id: "worship",
      title: "Worship and Teaching",
      items: [
        {
          id: "lesson-study",
          title: "Sabbath School Lesson Study",
          durationSeconds: 900,
          creditName: participants,
          notes: notes("Shared notes: begin with the welcome, then leave a brief pause before the discussion."),
          teamNotes: [
            {
              label: "Worship lead",
              scope: "role",
              positionId: "worship-lead",
              teamId: "worship",
              teamName: "Worship Team",
              notes: notes("Role-specific notes: confirm the opening cue with the piano player."),
            },
          ],
          microphoneAssignments: microphones.map((name, index) => ({
            microphone: { id: `mic-${index}`, name: `Microphone ${name}`, type: "Handheld", color: ["#2563eb", "#dc2626", "#16a34a", "#9333ea"][index] },
            audiences: [{ positionId: "worship-lead", roleName: "Worship lead", teamId: "worship", teamName: "Worship Team" }],
            holderName: ["Alexandria Montgomery", "Christopher O'Connell", "Penelope Fitzgerald", "Jordan With an Unusually Long Surname"][index],
          })),
          resources: [
            { type: "song", title: "Come Thou Fount of Every Blessing" },
            { type: "scripture", title: "Psalm 100:1-5" },
          ],
        },
        {
          id: "long-title",
          title: "A Very Long Service Item Title That Should Wrap Naturally Without Pushing the Leader or Notes Beyond the Page Boundary",
          durationSeconds: 600,
          creditName: "Avery Volunteer With A Very Long UnbrokenLastNameThatMustWrapWithoutOverflow",
          notes: notes("Shared notes include a long uninterrupted token: UnusuallyLongSharedNoteTextThatMustWrapWithoutCausingHorizontalOverflow."),
          teamNotes: [{
            label: "Sound operator",
            scope: "role",
            positionId: "sound",
            teamId: "production",
            teamName: "Production Team",
            notes: notes("Role-specific notes: keep the room microphones muted during the video."),
          }],
          microphoneAssignments: microphones.slice(0, 2).map((name, index) => ({
            microphone: { id: `spare-mic-${index}`, name: `Spare ${name}`, type: "Lapel", color: "#0ea5e9" },
            audiences: [{ positionId: "sound", roleName: "Sound operator", teamId: "production", teamName: "Production Team" }],
            holderName: "Taylor Volunteer",
          })),
        },
        {
          id: "closing-prayer",
          title: "Closing Prayer",
          durationSeconds: 300,
          creditName: "Morgan Reed",
          notes: notes("Shared notes: close with the final prayer."),
        },
      ],
    }],
    live: { mode: "schedule" },
  },
};

const teamSnapshot: PublicServiceFlowSnapshot = {
  ...baseSnapshot,
  servingTeams: [{
    teamId: "worship",
    teamName: "Worship Team",
    members: [{
      positionId: "worship-lead",
      positionName: "Worship lead",
      memberName: "Alexandria Montgomery",
      microphones: [{ id: "mic-blue", name: "Microphone Blue", type: "Handheld", color: "#2563eb" }],
    }],
  }],
};

const FixtureRoutes = () => {
  const navigate = useNavigate();
  useEffect(() => {
    window.setCurrentViewerLayoutRoute = (path) => navigate(path);
    return () => delete window.setCurrentViewerLayoutRoute;
  }, [navigate]);

  return (
    <Routes>
      <Route path="/before" element={<ServicePublicView snapshot={baseSnapshot} />} />
      <Route path="/after" element={<ServicePublicView snapshot={baseSnapshot} layoutVariant="current-service-viewer" />} />
      <Route path="/teams" element={<ServicePublicView snapshot={teamSnapshot} layoutVariant="current-service-viewer" />} />
      <Route path="/embedded" element={(
        <main className="mx-auto min-h-screen bg-gray-950 text-white" style={{ width: 680, maxWidth: "100%", boxSizing: "border-box", padding: 16 }}>
          <h1>Embedded controller parent</h1>
          <ServicePublicView snapshot={baseSnapshot} layoutVariant="current-service-viewer" embedded hideServiceIdentity />
        </main>
      )} />
    </Routes>
  );
};

declare global {
  interface Window {
    setCurrentViewerLayoutRoute?: (path: "/before" | "/after" | "/teams" | "/embedded") => void;
  }
}

createRoot(document.getElementById("root")!).render(
  <MemoryRouter initialEntries={["/before"]}>
    <FixtureRoutes />
  </MemoryRouter>,
);
