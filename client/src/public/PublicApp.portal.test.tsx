import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import PublicApp from "./PublicApp";
import { clearVolunteerIngress, scrubVolunteerIngress } from "./volunteerIngress";
import type { VolunteerAvailabilityRequest } from "../pages/myScheduleOperations";

jest.mock("../firebase/apps", () => ({
  getHumanAuth: jest.fn(() => ({ currentUser: null })),
  getSharedDataAuth: jest.fn(() => ({ currentUser: null })),
  getSharedDataDatabase: jest.fn(() => ({})),
}));

jest.mock("firebase/auth", () => ({
  ...jest.requireActual("firebase/auth"),
  onAuthStateChanged: jest.fn((_auth: unknown, callback: (user: null) => void) => {
    Promise.resolve().then(() => callback(null));
    return jest.fn();
  }),
  signOut: jest.fn(async () => undefined),
}));

const slot = { memberId: "member", name: "Alex Volunteer", isMe: true, scheduleId: "schedule", teamId: "team", teamName: "Media",
  positionId: "camera", positionName: "Camera", columnKey: "camera::0", isPrimary: true, response: "pending" };
const assignment = { occurrenceId: "service@2099-11-01", serviceIds: ["service"], name: "Sunday Gathering", date: "2099-11-01",
  startsAt: "2099-11-01T14:00:00.000Z", serving: [slot], plan: { planId: "plan", name: "Sunday", published: false,
    sections: [{ name: "Welcome", elements: [{ type: "free", title: "Welcome everyone", startTime: "", durationSeconds: 60 }] }] } };
const originalFetch = global.fetch;
const requestPath = (path: string) => new URL(path, window.location.origin).pathname;
let fetchMock: jest.Mock;
let accepted: boolean;
let recovered: boolean;
let assignmentResponse: "pending" | "accepted" | "declined";
let availabilityRequest: VolunteerAvailabilityRequest | null;
let assignmentResponseSlots: Array<{
  occurrenceId: string;
  cellKey: string;
  serviceName: string;
  startsAt: string;
  positionName: string;
  response: "pending" | "accepted" | "declined";
}>;
let replacementResponse: "" | "accepted" | "declined";
let replacementResponsePosts: Array<{ token: string; response: "accepted" | "declined" }>;

// This suite exercises the real lazy public route. Load its chunk before the
// tests so a cold dynamic import cannot consume the Testing Library query
// window on slower full-suite runs; route behavior and assertions stay intact.
beforeAll(async () => {
  await import("../pages/VolunteerPortal");
});
beforeEach(() => {
  clearVolunteerIngress(); accepted = false; recovered = false; assignmentResponse = "pending"; availabilityRequest = null;
  replacementResponse = ""; replacementResponsePosts = [];
  assignmentResponseSlots = [
    { occurrenceId: "service-a", cellKey: "camera::0", serviceName: "Sunday Gathering",
      startsAt: "2099-09-06T15:00:00.000Z", positionName: "Camera", response: "pending" },
    { occurrenceId: "service-b", cellKey: "audio::0", serviceName: "Evening Gathering",
      startsAt: "2099-09-13T15:00:00.000Z", positionName: "Audio", response: "pending" },
    { occurrenceId: "service-c", cellKey: "lighting::0", serviceName: "Youth Gathering",
      startsAt: "2099-09-20T15:00:00.000Z", positionName: "Lighting", response: "pending" },
    { occurrenceId: "service-d", cellKey: "sound::0", serviceName: "Prayer Gathering",
      startsAt: "2099-09-27T15:00:00.000Z", positionName: "Sound", response: "pending" },
  ];
  window.history.replaceState({}, "", "/s");
  fetchMock = jest.fn(async (path: string, options: RequestInit = {}) => {
    let result: unknown = { success: true };
    let status = 200;
    let ok = true;
    const pathString = String(path);
    if (path.endsWith("/session")) result = { success: true, csrfToken: "csrf", churchId: "church", memberId: "member", expiresAt: 9e12 };
    if (requestPath(path).endsWith("/schedule")) result = { success: true, churchName: "Grace Chapel", serviceTimeZone: "America/New_York",
      member: { memberId: "member", firstName: "Alex", lastName: "Volunteer", updatedAt: "stamp", blockoutDates: [] },
      occurrences: [{ ...assignment, serving: [{ ...slot, response: assignmentResponse === "pending" && accepted ? "accepted" : assignmentResponse }] }] };
    if (String(path).includes("/availability") && options.method !== "POST") {
      const url = new URL(String(path), "http://localhost");
      const recipientId = url.searchParams.get("recipientId");
      const summary = url.searchParams.get("summary") === "1";
      const history = url.searchParams.get("history") === "1";
      const requestSummary = availabilityRequest ? {
        recipientId: availabilityRequest.recipientId,
        formId: availabilityRequest.formId,
        name: availabilityRequest.name,
        responseDeadline: availabilityRequest.responseDeadline,
        respondedAt: availabilityRequest.respondedAt,
        submissionId: availabilityRequest.submissionId,
        editable: availabilityRequest.editable,
      } : null;
      result = {
        success: true,
        serviceTimeZone: "America/New_York",
        requests: recipientId && availabilityRequest?.recipientId === recipientId ? [availabilityRequest] : [],
        ...(summary ? {
          requestSummaries: history || !requestSummary ? [] : [requestSummary],
          schedulingPreferences: null,
        } : {}),
      };
    }
    if (String(path).includes("/availability") && options.method === "POST") {
      const body = JSON.parse(String(options.body || "{}"));
      const answers = body.occurrenceAvailability || {};
      if (availabilityRequest) {
        availabilityRequest = {
          ...availabilityRequest,
          availability: answers,
          unansweredOccurrenceIds: availabilityRequest.occurrences
            .map(({ occurrenceId }) => occurrenceId)
            .filter((occurrenceId) => !Object.hasOwn(answers, occurrenceId)),
          availabilityRevision: Object.fromEntries(
            availabilityRequest.occurrences.map(({ occurrenceId }) => [occurrenceId, 1]),
          ),
          submissionId: "personal-availability-submission",
          respondedAt: "2099-10-20T12:00:00.000Z",
        };
      }
      result = { success: true, submissionId: "personal-availability-submission" };
    }
    if (path.endsWith("/respond")) {
      const body = JSON.parse(String(options.body || "{}"));
      assignmentResponse = body.response;
      result = { success: true, response: assignmentResponse };
    }
    if (path.endsWith("/accept-unanswered")) { accepted = true; result = { success: true, newlyAccepted: 1, alreadyAccepted: 0, alreadyDeclined: 0, skipped: 0, failedScheduleCount: 0, schedules: [], authorizationChanged: false, hasMore: false, nextCursor: null }; }
    if (path.endsWith("/recovery/start")) result = { success: true, challengeId: "challenge" };
    if (path.endsWith("/recovery/verify")) recovered = true;
    if (pathString.includes("/api/team-schedule-response?") && options.method !== "POST") {
      const token = new URL(pathString, "http://localhost").searchParams.get("token");
      if (token === "expired-token" || token === "invalid-token") {
        status = token === "expired-token" ? 410 : 404;
        ok = false;
        result = { errorMessage: token === "expired-token"
          ? "This link has expired. Ask your team lead."
          : "This link is invalid. Ask your team lead to resend it." };
      } else {
        result = { success: true, churchName: "Grace Chapel", serviceTimeZone: "America/New_York",
          firstName: "Alex", assignments: assignmentResponseSlots };
      }
    }
    if (pathString.endsWith("/api/team-schedule-response") && options.method === "POST") {
      const body = JSON.parse(String(options.body || "{}")) as {
        response: "accepted" | "declined";
        occurrenceId?: string;
        cellKey?: string;
      };
      let applied = 0;
      assignmentResponseSlots = assignmentResponseSlots.map((slot) => {
        const isTarget = body.occurrenceId
          ? slot.occurrenceId === body.occurrenceId && slot.cellKey === body.cellKey
          : slot.response === "pending";
        if (!isTarget) return slot;
        applied += 1;
        return { ...slot, response: body.response };
      });
      result = { success: true, response: body.response, applied, assignments: assignmentResponseSlots };
    }
    if (pathString.includes("/api/replacement-invitation-response?") && options.method !== "POST") {
      result = { success: true, state: replacementResponse || "awaiting_response", response: replacementResponse,
        expiresAt: "2099-11-01T12:00:00.000Z", churchName: "Grace Chapel", teamName: "Media",
        serviceName: "Sunday Gathering", startsAt: "2099-11-01T14:00:00.000Z", positionName: "Camera",
        serviceTimeZone: "America/New_York", firstName: "Alex" };
    }
    if (pathString.endsWith("/api/replacement-invitation-response") && options.method === "POST") {
      const body = JSON.parse(String(options.body || "{}")) as { token: string; response: "accepted" | "declined" };
      replacementResponsePosts.push(body);
      replacementResponse = body.response;
      result = { success: true, state: body.response, response: body.response };
    }
    return { ok, status, json: async () => result };
  });
  global.fetch = fetchMock;
});
afterEach(() => { global.fetch = originalFetch; clearVolunteerIngress(); });

it("opens the unified My Schedule from the accountless availability URL", async () => {
  window.history.replaceState({}, "", "/s?view=availability");
  render(<PublicApp />);

  await waitFor(() => expect(fetchMock.mock.calls.some(([path]) => String(path).endsWith("/session"))).toBe(true));
  expect(await screen.findByRole("heading", { name: "My schedule" })).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Availability requests" })).not.toBeInTheDocument();
  expect(await screen.findByRole("button", { name: /Open Sunday Gathering/i })).toBeInTheDocument();
  const availabilityRead = fetchMock.mock.calls.find(([path, options]) =>
    String(path).includes("/availability") && options.method !== "POST",
  )?.[0];
  expect(String(availabilityRead)).toContain("summary=1");
  expect(fetchMock.mock.calls.some(([path]) => String(path).endsWith("/schedule"))).toBe(true);
});

it("opens a direct accountless availability link without loading the schedule overview", async () => {
  availabilityRequest = {
    recipientId: "personal-recipient",
    formId: "personal-form",
    name: "November availability",
    responseDeadline: "2099-11-30",
    availabilityMessage: "Choose the services you can serve.",
    respondedAt: "",
    submissionId: "",
    editable: true,
    occurrences: [{
      occurrenceId: "service-a@2099-11-08",
      name: "Sunday 1",
      startsAt: "2099-11-08T14:00:00.000Z",
      serviceDate: "2099-11-08",
    }],
    availability: {},
    unansweredOccurrenceIds: ["service-a@2099-11-08"],
    availabilityRevision: { "service-a@2099-11-08": 0 },
  };
  window.history.replaceState({}, "", "/s?view=availability&availabilityRequest=personal-recipient");
  render(<PublicApp />);

  expect(await screen.findByRole("heading", { name: "November availability" })).toBeInTheDocument();
  const reads = fetchMock.mock.calls.filter(([path, options]) =>
    String(path).includes("/availability") && options.method !== "POST",
  );
  expect(reads.map(([path]) => new URL(String(path), "http://localhost").searchParams.get("recipientId")))
    .toEqual(["personal-recipient"]);
  expect(fetchMock.mock.calls.some(([path]) => String(path).endsWith("/schedule"))).toBe(false);
  expect(screen.queryByRole("region", { name: "Scheduling preferences" })).not.toBeInTheDocument();
});

it("opens the signed schedule-response route in the production public shell and persists individual and bulk answers", async () => {
  const user = userEvent.setup();
  const token = "controlled-signed-response-token";
  window.history.replaceState({}, "", `/schedule-response/${token}`);
  const view = render(<PublicApp />);

  expect(await screen.findByRole("heading", { name: "Can you serve at these services?" })).toBeInTheDocument();
  expect(screen.getByText(/Hi Alex,/)).toBeInTheDocument();
  expect(screen.getByText(/Grace Chapel has you on the schedule/)).toBeInTheDocument();
  expect(screen.getByText("Sunday Gathering")).toBeInTheDocument();
  expect(screen.getByText("Camera")).toBeInTheDocument();
  expect(screen.queryByText(/Blair|PRIVATE-|Admin tools/i)).not.toBeInTheDocument();
  expect(fetchMock.mock.calls.some(([path]) => String(path).includes(encodeURIComponent(token)))).toBe(true);

  await user.click(screen.getByRole("button", { name: "Accept Sunday Gathering" }));
  await screen.findAllByText("You said: Accepted");
  await user.click(screen.getByRole("button", { name: "Decline Evening Gathering" }));
  expect(await screen.findByText("You said: Declined")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Accept all" }));
  await waitFor(() => expect(screen.getAllByText("You said: Accepted")).toHaveLength(3));
  expect(screen.getAllByText("You said: Declined")).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Email me an invite" })).toBeInTheDocument();

  view.unmount();
  render(<PublicApp />);
  await screen.findAllByText("You said: Accepted");
  expect(screen.getAllByText("You said: Accepted")).toHaveLength(3);
  expect(screen.getAllByText("You said: Declined")).toHaveLength(1);
  expect(screen.queryByText(/Blair|PRIVATE-|Admin tools/i)).not.toBeInTheDocument();
});

it("opens a replacement invitation in the production public shell without responding until confirmation", async () => {
  const user = userEvent.setup();
  const token = "ri.replacement-invitation-v1.personal-token";
  window.history.replaceState({}, "", `/schedule-response/${token}?choice=accepted`);
  render(<PublicApp />);

  expect(await screen.findByRole("heading", { name: "Invitation to serve" })).toBeInTheDocument();
  expect(screen.getByText("Sunday Gathering")).toBeInTheDocument();
  expect(screen.getByText("Camera")).toBeInTheDocument();
  expect(screen.getByText(/This is an invitation, not an assignment/)).toBeInTheDocument();
  expect(screen.getByText(/Confirm below to send your response/)).toBeInTheDocument();
  expect(replacementResponsePosts).toEqual([]);
  expect(fetchMock.mock.calls.some(([path, options]) => String(path).includes("replacement-invitation-response") && options.method === "POST")).toBe(false);

  await user.click(screen.getByRole("button", { name: "Confirm acceptance" }));
  await screen.findByText("Your acceptance is recorded and the schedule has been updated.");
  expect(replacementResponsePosts).toEqual([{ token, response: "accepted" }]);
});

it.each([
  ["invalid-token", "This link is invalid. Ask your team lead to resend it."],
  ["expired-token", "This link has expired. Ask your team lead."],
])("shows the scoped error for a %s", async (token, message) => {
  window.history.replaceState({}, "", `/schedule-response/${token}`);
  render(<PublicApp />);

  expect(await screen.findByRole("heading", { name: "This link cannot be opened" })).toBeInTheDocument();
  expect(screen.getByText(message)).toBeInTheDocument();
  expect(screen.queryByText("Sunday Gathering")).not.toBeInTheDocument();
  expect(screen.queryByText(/Blair|PRIVATE-|Admin tools/i)).not.toBeInTheDocument();
});

it("submits a confirmed checkbox response through the accountless availability API", async () => {
  const user = userEvent.setup();
  const ids = ["service-a@2099-11-08", "service-b@2099-11-15"];
  availabilityRequest = {
    recipientId: "personal-recipient",
    formId: "personal-form",
    name: "November availability",
    responseDeadline: "2099-11-30",
    availabilityMessage: "Choose the services you can serve.",
    respondedAt: "",
    submissionId: "",
    editable: true,
    occurrences: ids.map((occurrenceId, index) => ({
      occurrenceId,
      name: `Sunday ${index + 1}`,
      startsAt: `2099-11-${String(8 + index * 7).padStart(2, "0")}T14:00:00.000Z`,
      serviceDate: `2099-11-${String(8 + index * 7).padStart(2, "0")}`,
    })),
    availability: {},
    unansweredOccurrenceIds: ids,
    availabilityRevision: Object.fromEntries(ids.map((id) => [id, 0])),
  };
  window.history.replaceState({}, "", "/s?view=availability");
  render(<PublicApp />);

  await user.click(await screen.findByRole("button", { name: "Respond November availability" }));
  expect(window.location.search).toContain("availabilityRequest=personal-recipient");
  await user.click(screen.getByRole("checkbox", { name: /Sunday 1/ }));
  await user.click(screen.getByRole("button", { name: "Review response" }));
  expect(screen.getByRole("dialog", { name: "Review your response" }))
    .toHaveTextContent("1 available, 1 unavailable");
  await user.click(screen.getByRole("button", { name: "Submit response" }));

  await waitFor(() => expect(fetchMock.mock.calls.some(([path, options]) =>
    String(path).endsWith("/availability") && options.method === "POST",
  )).toBe(true));
  const post = fetchMock.mock.calls.find(([path, options]) =>
    String(path).endsWith("/availability") && options.method === "POST",
  );
  expect(JSON.parse(post?.[1].body as string)).toEqual({
    recipientId: "personal-recipient",
    occurrenceAvailability: { [ids[0]]: "available", [ids[1]]: "unavailable" },
    availabilityRevision: { [ids[0]]: 0, [ids[1]]: 0 },
    clearOccurrenceIds: [],
  });
  const responseAction = await screen.findByRole("button", { name: "Change response November availability" });
  expect(responseAction).toHaveAttribute("data-variant", "presentSecondary");
  expect(screen.getByRole("group", { name: "November availability" }))
    .toHaveTextContent("Response submitted");
  expect(fetchMock.mock.calls.filter(([path]) => String(path).endsWith("/schedule"))).toHaveLength(1);
});

it("opens the same My Schedule through the real public providers, including deferred time off and plan views", async () => {
  const user = userEvent.setup();
  render(<PublicApp />);
  await screen.findByRole(
    "button",
    { name: "Accept remaining assignments" },
    { timeout: 10_000 },
  );
  expect(screen.queryByRole("button", { name: "Open menu" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /Time off/i }));
  expect(screen.getByRole("button", { name: /Add single day/i })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /Open Sunday Gathering/i }));
  await user.click(screen.getByRole("tab", { name: /Service plan/i }));
  expect(await screen.findByText("Welcome everyone")).toBeInTheDocument();
  expect(fetchMock.mock.calls.every(([path]) =>
    String(path).startsWith("/api/volunteer/") || String(path) === "/api/version",
  )).toBe(true);
  const operationCalls = fetchMock.mock.calls.filter(([path]) =>
    String(path).startsWith("/api/volunteer/") && !String(path).endsWith("/session"),
  );
  expect(operationCalls.every(([, options]) => options.credentials === "include" && options.cache === "no-store" && !options.headers.authorization)).toBe(true);
});

it("responds from a card before opening its service details", async () => {
  const user = userEvent.setup();
  render(<PublicApp />);
  await user.click(await screen.findByRole("button", { name: /Accept Camera . Media/i }));
  expect(await screen.findByText("Accepted")).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Sunday Gathering" })).not.toBeInTheDocument();
  const responseCall = fetchMock.mock.calls.find(([path]) => String(path).endsWith("/respond"));
  expect(JSON.parse(responseCall?.[1].body as string)).toEqual({
    scheduleId: "schedule", occurrenceId: "service@2099-11-01", cellKey: "camera::0", response: "accepted",
  });
});

it("cleans the fragment and completes expired-link verification before restoring the shared schedule", async () => {
  const user = userEvent.setup();
  const token = `v_${"x".repeat(32)}`;
  window.history.replaceState({}, "", `/s#${token}`); scrubVolunteerIngress();
  expect(window.location.hash).toBe("");
  const normal = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (path: string, options: RequestInit) => {
    if (path.endsWith("/redeem") && !recovered) return { ok: false, status: 410, json: async () => ({ accessStatus: "expired" }) };
    return normal(path, options);
  });
  render(<PublicApp />);
  await user.click(await screen.findByRole("button", { name: "Verify identity" }));
  await user.type(await screen.findByLabelText(/Verification code/i), "123456");
  await user.click(screen.getByRole("button", { name: "Verify and open My Schedule" }));
  expect(await screen.findByRole("button", { name: /Open Sunday Gathering/i })).toBeInTheDocument();
  const sent = fetchMock.mock.calls.find(([path]) => String(path).endsWith("/recovery/start"));
  expect(JSON.parse(sent?.[1].body as string).token).toBe(token);
});

it.each([401, 403])("keeps unsaved time off and gives personal-link guidance when access changes (HTTP %s)", async (status) => {
  const user = userEvent.setup();
  const normal = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (path: string, options: RequestInit) => {
    if (path.endsWith("/blockouts")) return { ok: false, status, json: async () => ({ errorMessage: "Open your personal link to continue." }) };
    return normal(path, options);
  });
  render(<PublicApp />);
  await user.click(await screen.findByRole("button", { name: /Time off/i }));
  await user.click(screen.getByRole("button", { name: /Add single day/i }));
  await user.type(screen.getByLabelText("Day you're away"), "2099-11-02");
  await user.type(screen.getByRole("textbox", { name: /Notes/i }), "Unsaved travel dates");
  await user.click(screen.getByRole("button", { name: "Save time off" }));
  expect(await screen.findByText("Open your personal link to continue.")).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: /Notes/i })).toHaveValue("Unsaved travel dates");
  expect(screen.queryByRole("button", { name: "Refresh page" })).not.toBeInTheDocument();
});


it.each([401, 403])("protects a conflicted draft through the public transport when refresh returns %s", async (status) => {
  const user = userEvent.setup();
  const normal = fetchMock.getMockImplementation()!;
  let conflicted = false;
  fetchMock.mockImplementation(async (path: string, options: RequestInit) => {
    if (path.endsWith("/blockouts")) {
      conflicted = true;
      return { ok: false, status: 409, json: async () => ({ errorMessage: "Your time off changed elsewhere." }) };
    }
    if (conflicted && requestPath(path).endsWith("/schedule")) {
      return { ok: false, status, json: async () => ({ errorMessage: "Open your personal link to continue." }) };
    }
    return normal(path, options);
  });
  render(<PublicApp />);
  await user.click(await screen.findByRole("button", { name: /Time off/i }));
  await user.click(screen.getByRole("button", { name: /Add single day/i }));
  await user.type(screen.getByLabelText("Day you're away"), "2099-11-02");
  await user.type(screen.getByRole("textbox", { name: /Notes/i }), "Preserved travel dates");
  await user.click(screen.getByRole("button", { name: "Save time off" }));
  expect(await screen.findByText("Open your personal link to continue.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Refresh page" })).not.toBeInTheDocument();
  expect(screen.queryByText("Review saved dates")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Discard changes" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Discard changes" }));
  expect(screen.getByRole("textbox", { name: /Notes/i })).toHaveValue("Preserved travel dates");
  expect(screen.getByRole("button", { name: "Save time off" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Retry loading saved dates" })).toBeEnabled();
});

it.each([429, 503])("retries first-link redemption after temporary HTTP %s without losing the link", async (status) => {
  const user = userEvent.setup();
  const token = "synthetic-retry-credential";
  window.history.replaceState({}, "", `/s#${token}`); scrubVolunteerIngress();
  const normal = fetchMock.getMockImplementation()!;
  let interrupted = true;
  fetchMock.mockImplementation(async (path: string, options: RequestInit) => {
    if (path.endsWith("/redeem") && interrupted) { interrupted = false;
      return { ok: false, status, json: async () => ({ errorMessage: "Temporary failure" }) };
    }
    return normal(path, options);
  });
  render(<PublicApp />);
  await user.click(await screen.findByRole("button", { name: "Retry opening My Schedule" }));
  expect(await screen.findByRole("button", { name: /Open Sunday Gathering/i })).toBeInTheDocument();
  expect(window.location.hash).toBe("");
  const redemptions = fetchMock.mock.calls.filter(([path]) => String(path).endsWith("/redeem"));
  expect(redemptions).toHaveLength(2);
  expect(redemptions.every(([, options]) => JSON.parse(options.body).token === token)).toBe(true);
});

it("retries initial schedule loading through the dedicated personal session", async () => {
  const user = userEvent.setup();
  const normal = fetchMock.getMockImplementation()!;
  let interrupted = true;
  fetchMock.mockImplementation(async (path: string, options: RequestInit) => {
    if (requestPath(path).endsWith("/schedule") && interrupted) { interrupted = false;
      return { ok: false, status: 503, json: async () => ({}) };
    }
    return normal(path, options);
  });
  render(<PublicApp />);
  await user.click(await screen.findByRole("button", { name: "Retry My Schedule" }));
  expect(await screen.findByRole("button", { name: /Open Sunday Gathering/i })).toBeInTheDocument();
  expect(fetchMock.mock.calls.every(([path]) =>
    String(path).startsWith("/api/volunteer/") || String(path) === "/api/version",
  )).toBe(true);
});

it("keeps time-off self-service available when the volunteer has no assignments", async () => {
  const user = userEvent.setup();
  const normal = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (path: string, options: RequestInit) => {
    if (requestPath(path).endsWith("/schedule")) return { ok: true, status: 200, json: async () => ({ success: true,
      member: { memberId: "member", updatedAt: "stamp", blockoutDates: [] }, occurrences: [] }) };
    return normal(path, options);
  });
  render(<PublicApp />);
  expect(await screen.findByText("No upcoming assignments were found.")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /Time off/i }));
  expect(screen.getByRole("button", { name: /Add single day/i })).toBeEnabled();
});

it("gives personal guidance if the member disappears between session and schedule reads", async () => {
  const normal = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (path: string, options: RequestInit) => {
    if (requestPath(path).endsWith("/schedule")) return { ok: true, status: 200,
      json: async () => ({ success: true, member: null, occurrences: [] }) };
    return normal(path, options);
  });
  render(<PublicApp />);
  expect(await screen.findByText(/Your volunteer record is no longer available/)).toBeInTheDocument();
  expect(screen.queryByText(/Your account is not linked/)).not.toBeInTheDocument();
});
