import { useState } from "react";
import { createRoot } from "react-dom/client";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { HashRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import Home from "../src/pages/Home";
import More from "../src/pages/More";
import AppEntry from "../src/pages/AppEntry";
import Login from "../src/pages/Login";
import PrimaryNavigation from "../src/components/PrimaryNavigation/PrimaryNavigation";
import { GlobalInfoContext } from "../src/context/globalInfo";
import { controllerProfilesSlice, setControllerProfilesForChurch } from "../src/store/controllerProfilesSlice";
import { displayOutputsSlice, setDisplayOutputsForChurch } from "../src/store/displayOutputsSlice";
import { getDefaultControllerProfiles } from "../src/utils/controllerProfiles";
import { getDefaultDisplayOutputs } from "../src/utils/displayOutputs";
import "../src/index.css";

const query = new URLSearchParams(window.location.search);
const initialMode = query.get("mode") || "admin";
const delayControllerRegistry = query.get("delayRegistry") === "1";
const initialGuest = initialMode === "guest";
const churchId = "home-launcher-smoke-church";
const serviceStartsAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
const store = configureStore({
  reducer: {
    controllerProfiles: controllerProfilesSlice.reducer,
    displayOutputs: displayOutputsSlice.reducer,
      undoable: (state = { present: {
        preferences: { scrollbarWidth: "thin" },
        serviceTimes: {
          list: [{
            id: "service-1",
            name: "Sunday Worship",
            timerType: "countdown",
            reccurence: "one_time",
            dateTimeISO: serviceStartsAt,
          }],
          isInitialized: true,
        },
      } }) => state,
  },
});

const defaultProfiles = getDefaultControllerProfiles();
const loadControllerProfiles = () => store.dispatch(setControllerProfilesForChurch({
  churchId,
  data: initialGuest ? defaultProfiles : [
    { ...defaultProfiles[0], name: "Text Master", order: 0 },
    { ...defaultProfiles[1], name: "Overlays", order: 1 },
    {
      id: "ctrl_lobby",
      type: "aux-presentation",
      name: "Lobby Screens",
      description: "",
      order: 2,
      enabled: true,
      icon: "monitor",
      iconColor: "cyan",
      outputIds: [],
      outputsConfigured: true,
      defaultSendOutputIds: [],
      outlineScope: "ctrl_lobby",
    },
  ],
}));

if (delayControllerRegistry) window.setTimeout(loadControllerProfiles, 1_500);
else loadControllerProfiles();

store.dispatch(setDisplayOutputsForChurch({
  churchId,
  data: [
    ...getDefaultDisplayOutputs(),
    {
      id: "out_sanctuary",
      type: "projector",
      name: "Sanctuary",
      order: 5,
      enabled: true,
    },
  ],
}));

const AppFixture = () => {
  const navigate = useNavigate();
  const [mode, setMode] = useState(initialMode);
  const isGuest = mode === "guest";
  const isEntry = mode === "entry";
  const isVolunteer = mode === "volunteer";
  const globalInfo = {
    churchId: isGuest || isEntry ? "" : churchId,
    churchName: "Grace Community Church",
    user: isGuest || isEntry ? "" : isVolunteer ? "Fixture Volunteer" : "Fixture Administrator",
    userId: isGuest || isEntry ? "" : isVolunteer ? "fixture-volunteer" : "fixture-admin",
    loginState: isEntry ? "idle" : isGuest ? "guest" : "success",
    bootstrapStatus: "ready",
    authServerStatus: "online",
    authServerRetryCount: 0,
    authError: null,
    pendingEmailVerificationId: null,
    pendingEmailVerificationEmail: "",
    pendingLinkState: null,
    linkedAuthMethods: [],
    role: isEntry || isGuest ? "" : isVolunteer ? "volunteer" : "admin",
    access: isVolunteer ? "none" : "full",
    sessionKind: isEntry || isGuest ? null : "human",
    canViewTeams: !isGuest && !isEntry && !isVolunteer,
    canViewServices: !isGuest && !isEntry && !isVolunteer,
    enterGuestMode: (nextPath = "/home") => {
      setMode("guest");
      navigate(nextPath, { replace: true });
    },
  };

  return (
    <GlobalInfoContext.Provider value={globalInfo as never}>
      <Routes>
        <Route path="/" element={<AppEntry />} />
        <Route path="/login" element={<Login />} />
        <Route path="/home" element={<Home />} />
        <Route path="/more" element={<More />} />
        <Route path="/teams-and-services/services" element={<ServicePlanFixture />} />
        <Route path="/teams-and-services/plans" element={<FixtureRoute testId="fixture-plans" title="Service Plans" />} />
        <Route path="/song-library" element={<FixtureRoute testId="fixture-songs" title="Song Library" />} />
        <Route path="/my-schedule" element={<FixtureRoute testId="fixture-schedule" title="My Schedule" />} />
        <Route path="/controller" element={<main>Presentation controller route</main>} />
        <Route path="/overlay-controller" element={<main>Overlay controller route</main>} />
        <Route path="/current-service" element={<main>Service workspace route</main>} />
        <Route path="/current-service/view" element={<main>Current service viewer route</main>} />
      </Routes>
    </GlobalInfoContext.Provider>
  );
};

const ServicePlanFixture = () => {
  const location = useLocation();
  const planKey = (location.state as { openServicePlan?: { planKey?: string } } | null)?.openServicePlan?.planKey;
  return (
    <main data-testid="fixture-plans" className="min-h-dvh bg-homepage-canvas p-4 text-white">
      <h1>Service Plans</h1>
      <p data-testid="opened-service-plan">{planKey || "No specific plan selected"}</p>
      <PrimaryNavigation />
    </main>
  );
};

const FixtureRoute = ({ testId, title }: { testId: string; title: string }) => (
  <main data-testid={testId} className="min-h-dvh bg-homepage-canvas p-4 text-white">
    <h1>{title}</h1>
    <PrimaryNavigation />
  </main>
);

const root = createRoot(document.getElementById("root")!);
root.render(
  <Provider store={store}>
    <HashRouter><AppFixture /></HashRouter>
  </Provider>,
);
