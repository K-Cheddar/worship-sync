import React, { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import "../src/index.css";
// @ts-expect-error The screenshot runner materializes this baseline from HEAD before building.
import ServicePublicViewBaseline from "../src/pages/ServicePublicViewScreenshotBaseline";
import ServicePublicView from "../src/pages/ServicePublicView";
import type { PublicServiceFlowSnapshot } from "../src/services/serviceFlowTypes";

const startsAt = new Date(Date.now() + 60_000).toISOString();
const richText = (text: string) => ({
  blocks: [{ type: "paragraph" as const, spans: [{ text }] }],
});
const snapshot: PublicServiceFlowSnapshot = {
  success: true,
  churchName: "Grace Community Chapel",
  churchSecondaryColor: "#f59e0b",
  serverNowMs: Date.now(),
  roles: [
    { positionId: "worship-lead", label: "Worship lead", teamId: "worship", teamName: "Worship Team" },
    { positionId: "sound", label: "Sound operator", teamId: "production", teamName: "Production Team" },
    { positionId: "text-master", label: "Text Master", teamId: "media", teamName: "Media Team" },
  ],
  service: {
    shareId: "platform-ux-parity-screenshot-fixture",
    viewMode: "team",
    title: "Sunday Morning Service",
    startsAt,
    timezone: "UTC",
    revision: 1,
    sections: [{
      id: "worship",
      title: "Worship and Teaching",
      items: [{
        id: "welcome",
        title: "Welcome and Opening Prayer",
        durationSeconds: 300,
        creditName: "Jordan Lee",
        notes: richText("Service notes: welcome the congregation and confirm the opening cue."),
        teamNotes: [{
          label: "Worship lead",
          scope: "role",
          positionId: "worship-lead",
          teamId: "worship",
          teamName: "Worship Team",
          notes: richText("Role notes: begin when the room is settled."),
        }, {
          label: "Text Master",
          scope: "role",
          positionId: "text-master",
          teamId: "media",
          teamName: "Media Team",
          notes: richText("Role notes: check the lyrics and lower thirds."),
        }],
      }],
    }],
    live: { mode: "schedule" },
  },
};

const FixtureRoutes = () => {
  const navigate = useNavigate();
  useEffect(() => {
    window.setPlatformUxScreenshotRoute = (path) => navigate(path);
    return () => delete window.setPlatformUxScreenshotRoute;
  }, [navigate]);
  return (
    <Routes>
      <Route path="/before" element={<ServicePublicViewBaseline snapshot={snapshot} />} />
      <Route path="/after" element={<ServicePublicView snapshot={snapshot} />} />
    </Routes>
  );
};

declare global {
  interface Window {
    setPlatformUxScreenshotRoute?: (path: "/before" | "/after") => void;
  }
}

createRoot(document.getElementById("root")!).render(
  <MemoryRouter initialEntries={["/before"]}>
    <FixtureRoutes />
  </MemoryRouter>,
);
