import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import TeamIntakePublic from "./TeamIntakePublic";
import { ToastProvider } from "../../context/toastContext";
import { getTeamIntakePreview, submitTeamIntake } from "../../api/auth";

jest.mock("../../api/auth", () => ({
  getTeamIntakePreview: jest.fn(),
  submitTeamIntake: jest.fn(),
}));

const mockGetPreview = jest.mocked(getTeamIntakePreview);
const mockSubmit = jest.mocked(submitTeamIntake);

const preview = {
  success: true,
  churchName: "Grace Chapel",
  form: {
    formId: "form_1",
    name: "Fall Volunteers",
    startDate: "2026-09-01",
    endDate: "2026-09-30",
    availabilityServices: [],
    availabilityOccurrences: [],
  },
  positions: [
    { positionId: "pos_1", teamId: "team_1", name: "Vocalist", icon: "mic" },
  ],
  teams: [{ teamId: "team_1", name: "Worship" }],
};

const availabilityOccurrences = [
  {
    occurrenceId: "service_1@2026-09-06T10:00:00.000Z",
    serviceId: "service_1",
    name: "Sunday service",
    startsAt: "2026-09-06T10:00:00.000Z",
  },
  {
    occurrenceId: "service_2@2026-09-13T10:00:00.000Z",
    serviceId: "service_2",
    name: "Evening service",
    startsAt: "2026-09-13T10:00:00.000Z",
  },
];

const dedicatedAvailabilityPreview = (overrides = {}) => ({
  ...preview,
  form: {
    ...preview.form,
    purpose: "team_availability",
    enabledFields: ["availability"],
    availabilityOccurrences,
    ...overrides,
  },
});

const renderPage = (path = "/team-intake/tok_123") =>
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/team-intake/:token" element={<TeamIntakePublic />} />
          <Route path="/a/:token" element={<TeamIntakePublic />} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  );

beforeEach(() => {
  jest.clearAllMocks();
});

test("renders the scoped form once the preview loads", async () => {
  mockGetPreview.mockResolvedValue(preview as never);
  renderPage();

  expect(await screen.findByText("Fall Volunteers")).toBeInTheDocument();
  // Only the position the server scoped into the preview is offered.
  expect(screen.getByText("Vocalist")).toBeInTheDocument();
  expect(mockGetPreview).toHaveBeenCalledWith("tok_123", {
    personalized: false,
  });
});

test("uses general welcome wording when no service availability dates are configured", async () => {
  mockGetPreview.mockResolvedValue(preview as never);
  renderPage();
  await screen.findByText("Fall Volunteers");

  expect(
    screen.getByText(/complete the fields requested below/i),
  ).toBeInTheDocument();
  expect(
    screen.getByText(/check the positions you can serve in/i),
  ).toBeInTheDocument();
});

test("renders the form creator's custom wording when provided", async () => {
  mockGetPreview.mockResolvedValue({
    ...preview,
    form: {
      ...preview.form,
      welcomeMessage: "Welcome to Worship sign-ups!",
      positionsMessage: "In which positions would you like to serve?",
    },
  } as never);
  renderPage();
  await screen.findByText("Fall Volunteers");

  expect(
    screen.getByText("Welcome to Worship sign-ups!"),
  ).toBeInTheDocument();
  expect(
    screen.getByText("In which positions would you like to serve?"),
  ).toBeInTheDocument();
  // The replaced default wording should no longer appear.
  expect(
    screen.queryByText(/check the positions you can serve in/i),
  ).not.toBeInTheDocument();
});

test("shows an error state when the preview cannot load", async () => {
  mockGetPreview.mockRejectedValue(new Error("This form is closed."));
  renderPage();

  expect(await screen.findByText("Form unavailable")).toBeInTheDocument();
  expect(screen.getByText("This form is closed.")).toBeInTheDocument();
});

test("blocks submission until a name is entered", async () => {
  mockGetPreview.mockResolvedValue(preview as never);
  mockSubmit.mockResolvedValue({ success: true, submissionId: "s1" });
  renderPage();
  await screen.findByText("Fall Volunteers");

  await userEvent.click(
    screen.getByRole("button", { name: /submit form/i }),
  );

  expect(mockSubmit).not.toHaveBeenCalled();
  expect(
    await screen.findByText(/first name.*last name.*email.*required/i),
  ).toBeInTheDocument();
});

test("submits the entered availability for the form token", async () => {
  mockGetPreview.mockResolvedValue(preview as never);
  mockSubmit.mockResolvedValue({ success: true, submissionId: "s1" });
  renderPage();
  await screen.findByText("Fall Volunteers");

  await userEvent.type(screen.getByLabelText(/first name/i), "Pat");
  await userEvent.type(screen.getByLabelText(/last name/i), "Reed");
  await userEvent.type(screen.getByLabelText(/email/i), "pat@example.com");
  await userEvent.click(
    screen.getByRole("button", { name: /submit form/i }),
  );

  await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(1));
  expect(mockSubmit).toHaveBeenCalledWith(
    "tok_123",
    expect.objectContaining({ firstName: "Pat", lastName: "Reed" }),
    { personalized: false },
  );
  expect(await screen.findByText(/thanks, pat/i)).toBeInTheDocument();
});

test("recipient availability submission carries its hidden occurrence revision", async () => {
  const availabilityRevision = { "service@2026-12-06T10:00:00.000Z": 7 };
  mockGetPreview.mockResolvedValue({
    ...preview,
    form: {
      ...preview.form,
      purpose: "team_availability",
      enabledFields: ["availability"],
      availabilityOccurrences: [{
        occurrenceId: "service@2026-12-06T10:00:00.000Z",
        serviceId: "service",
        name: "Sunday",
        startsAt: "2026-12-06T10:00:00.000Z",
      }],
    },
    recipient: { firstName: "Kevin", missingFields: [], availabilityRevision },
  } as never);
  mockSubmit.mockResolvedValue({ success: true, submissionId: "s1" });
  renderPage("/a/recipient-token");
  await screen.findByText("Fall Volunteers");
  await userEvent.click(screen.getByRole("checkbox", { name: /I'm not available for any of these dates/ }));
  await userEvent.click(screen.getByRole("button", { name: /submit availability/i }));

  await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(1));
  expect(mockSubmit).toHaveBeenCalledWith(
    "recipient-token",
    expect.objectContaining({
      occurrenceAvailability: { "service@2026-12-06T10:00:00.000Z": "unavailable" },
      availabilityRevision,
      availabilityOccurrenceIds: ["service@2026-12-06T10:00:00.000Z"],
    }),
    { personalized: true },
  );
});

test("opens a personalized /a/:token request without an authenticated app session", async () => {
  mockGetPreview.mockResolvedValue(preview as never);
  renderPage("/a/recipient-token");

  expect(await screen.findByText("Fall Volunteers")).toBeInTheDocument();
  expect(mockGetPreview).toHaveBeenCalledWith("recipient-token", { personalized: true });
});

test("personalizes an individual request without re-entering identity", async () => {
  mockGetPreview.mockResolvedValue({
    ...preview,
    recipient: { firstName: "Kevin", missingFields: [] },
    form: {
      ...preview.form,
      enabledFields: ["firstName", "lastName", "email", "title", "birthDate"],
    },
  } as never);
  mockSubmit.mockResolvedValue({ success: true, submissionId: "s1" });
  renderPage("/a/tok_123");

  expect(await screen.findByText(/hi kevin/i)).toBeInTheDocument();
  expect(screen.queryByLabelText(/first name/i)).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/last name/i)).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/email/i)).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/title/i)).not.toBeInTheDocument();
  expect(screen.queryByText(/birthday/i)).not.toBeInTheDocument();
  expect(
    screen.queryByRole("group", { name: /personal information/i }),
  ).not.toBeInTheDocument();

  await userEvent.click(
    screen.getByRole("button", { name: /submit response/i }),
  );

  await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(1));
  expect(mockSubmit).toHaveBeenCalledWith(
    "tok_123",
    expect.objectContaining({ firstName: "", lastName: "", email: "" }),
    { personalized: true },
  );
});

test("personalized forms show only enabled personal fields missing from the member", async () => {
  mockGetPreview.mockResolvedValue({
    ...preview,
    recipient: {
      firstName: "there",
      missingFields: ["firstName", "lastName", "email", "birthDate", "title"],
    },
    form: {
      ...preview.form,
      enabledFields: ["lastName", "email", "birthDate", "title"],
    },
  } as never);
  renderPage("/a/tok_123");

  await screen.findByText("Fall Volunteers");

  expect(screen.queryByLabelText(/first name/i)).not.toBeInTheDocument();
  expect(screen.getByLabelText(/last name/i)).toBeInTheDocument();
  expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
  expect(screen.getByText(/birthday/i)).toBeInTheDocument();
  expect(screen.getByLabelText(/title/i)).toBeInTheDocument();
  expect(
    screen.getByRole("group", { name: /personal information/i }),
  ).toBeInTheDocument();
});

test("personalized non-availability form asks volunteers to complete the form", async () => {
  mockGetPreview.mockResolvedValue({
    ...preview,
    recipient: { firstName: "Kevin" },
    form: {
      ...preview.form,
      enabledFields: ["firstName", "lastName", "email", "blockoutDates", "notes", "birthDate"],
      availabilityOccurrences: [],
    },
  } as never);
  renderPage("/a/tok_123");

  expect(await screen.findByText("Team intake")).toBeInTheDocument();
  expect(screen.getByText(/hi kevin/i)).toBeInTheDocument();
  expect(screen.getByText(/complete the fields requested below/i)).toBeInTheDocument();
  expect(screen.getByRole("group", { name: /blockout dates/i })).toBeInTheDocument();
  expect(screen.getByLabelText("Notes:")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /submit response/i })).toBeInTheDocument();
});

test("dedicated availability general links show purpose-specific copy and required identity", async () => {
  mockGetPreview.mockResolvedValue(dedicatedAvailabilityPreview() as never);
  renderPage();

  expect(await screen.findByText("Fall Volunteers")).toBeInTheDocument();
  expect(screen.getByText("Please let us know which upcoming services you're available to serve.")).toBeInTheDocument();
  expect(screen.getByRole("group", { name: /your information/i })).toBeInTheDocument();
  expect(screen.getByLabelText("First name:")).toBeRequired();
  expect(screen.getByLabelText("Last name:")).toBeRequired();
  expect(screen.getByLabelText("Email:")).not.toBeRequired();
  expect(screen.getByText("Select your available dates.")).toBeInTheDocument();
  expect(screen.getByText("Check all the dates you can serve. Leave dates you cannot serve unchecked.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Submit availability" })).toBeInTheDocument();
});

test("dedicated availability requires an explicit answer and submits every shown date", async () => {
  const user = userEvent.setup();
  mockGetPreview.mockResolvedValue(dedicatedAvailabilityPreview() as never);
  mockSubmit.mockResolvedValue({ success: true, submissionId: "s1" });
  renderPage();
  await screen.findByText("Fall Volunteers");

  await user.type(screen.getByLabelText("First name:"), "  Pat  ");
  await user.type(screen.getByLabelText("Last name:"), "  Reed  ");
  await user.click(screen.getByRole("button", { name: "Submit availability" }));
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(await screen.findByText("Select at least one service date or indicate that none work.")).toBeInTheDocument();

  await user.click(screen.getByRole("checkbox", { name: /Sunday service/ }));
  await user.click(screen.getByRole("button", { name: "Submit availability" }));
  await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(1));
  expect(mockSubmit).toHaveBeenCalledWith(
    "tok_123",
    expect.objectContaining({
      firstName: "Pat",
      lastName: "Reed",
      email: "",
      occurrenceAvailability: {
        [availabilityOccurrences[0].occurrenceId]: "available",
        [availabilityOccurrences[1].occurrenceId]: "unavailable",
      },
      availabilityOccurrenceIds: availabilityOccurrences.map(({ occurrenceId }) => occurrenceId),
    }),
    { personalized: false },
  );
  expect(await screen.findByText("Your availability was submitted. You can close this page.")).toBeInTheDocument();
});

test("date selection and explicit none are mutually exclusive, and select all covers every date", async () => {
  const user = userEvent.setup();
  mockGetPreview.mockResolvedValue(dedicatedAvailabilityPreview() as never);
  mockSubmit.mockResolvedValue({ success: true, submissionId: "s1" });
  renderPage();
  await screen.findByText("Fall Volunteers");

  const dates = screen.getByRole("group", { name: "Select your available dates." });
  const none = screen.getByRole("checkbox", { name: /I'm not available for any of these dates/ });
  await user.click(none);
  expect(none).toBeChecked();
  expect(within(dates).getByRole("checkbox", { name: /Sunday service/ })).not.toBeChecked();
  await user.click(within(dates).getByRole("checkbox", { name: /Sunday service/ }));
  expect(none).not.toBeChecked();
  await user.click(screen.getByRole("button", { name: "Select all" }));
  expect(within(dates).getByRole("checkbox", { name: /Sunday service/ })).toBeChecked();
  expect(within(dates).getByRole("checkbox", { name: /Evening service/ })).toBeChecked();
  await user.click(screen.getByRole("button", { name: "Clear all" }));
  await user.click(none);
  await user.type(screen.getByLabelText("First name:"), "Pat");
  await user.type(screen.getByLabelText("Last name:"), "Reed");
  await user.click(screen.getByRole("button", { name: "Submit availability" }));

  await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(1));
  expect(mockSubmit).toHaveBeenCalledWith(
    "tok_123",
    expect.objectContaining({
      occurrenceAvailability: Object.fromEntries(
        availabilityOccurrences.map(({ occurrenceId }) => [occurrenceId, "unavailable"]),
      ),
    }),
    { personalized: false },
  );
});

test("dedicated availability preserves custom welcome wording and checks an optional email", async () => {
  const user = userEvent.setup();
  mockGetPreview.mockResolvedValue(dedicatedAvailabilityPreview({
    welcomeMessage: "Please help with the October roster.",
  }) as never);
  mockSubmit.mockResolvedValue({ success: true, submissionId: "s1" });
  renderPage();
  await screen.findByText("Fall Volunteers");

  expect(screen.getByText("Please help with the October roster.")).toBeInTheDocument();
  expect(screen.queryByText(/Please let us know which upcoming services/)).not.toBeInTheDocument();
  await user.type(screen.getByLabelText("First name:"), "Pat");
  await user.type(screen.getByLabelText("Last name:"), "Reed");
  await user.type(screen.getByLabelText("Email:"), "not-an-email");
  await user.click(screen.getByRole("checkbox", { name: /Sunday service/ }));
  await user.click(screen.getByRole("button", { name: "Submit availability" }));

  expect(mockSubmit).not.toHaveBeenCalled();
  expect(await screen.findByRole("alert")).toHaveTextContent("Enter a valid email address.");
});

test("renders only the fields selected by the form owner", async () => {
  mockGetPreview.mockResolvedValue({
    ...preview,
    form: {
      ...preview.form,
      enabledFields: ["availability"],
      availabilityOccurrences: [availabilityOccurrences[0]],
    },
  } as never);
  mockSubmit.mockResolvedValue({ success: true, submissionId: "s1" });
  renderPage();
  await screen.findByText("Fall Volunteers");

  expect(screen.queryByLabelText(/first name/i)).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/email/i)).not.toBeInTheDocument();
  expect(screen.getByText("Service date availability")).toBeInTheDocument();

  await userEvent.click(screen.getByRole("checkbox", { name: /Sunday service/ }));
  await userEvent.click(screen.getByRole("button", { name: /submit form/i }));
  await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(1));
  expect(mockSubmit).toHaveBeenCalledWith(
    "tok_123",
    expect.objectContaining({
      occurrenceAvailability: {
        [availabilityOccurrences[0].occurrenceId]: "available",
      },
      availabilityOccurrenceIds: [availabilityOccurrences[0].occurrenceId],
    }),
    { personalized: false },
  );
});

test("blank personal values do not block a personalized availability response", async () => {
  mockGetPreview.mockResolvedValue({
    ...preview,
    recipient: {
      firstName: "Avery",
      missingFields: ["title", "firstName", "lastName", "birthDate", "email"],
    },
    form: {
      ...preview.form,
      purpose: "team_availability",
      enabledFields: ["availability"],
      availabilityOccurrences: [availabilityOccurrences[0]],
    },
  } as never);
  mockSubmit.mockResolvedValue({ success: true, submissionId: "s1" });
  renderPage("/a/tok_123");
  await screen.findByText("Fall Volunteers");

  expect(screen.getByText(/hi avery/i)).toBeInTheDocument();
  expect(screen.getByText("Please let us know which upcoming services you're available to serve.")).toBeInTheDocument();
  expect(screen.queryByText(/Please submit your availability/)).not.toBeInTheDocument();
  expect(
    screen.queryByRole("group", { name: /personal information/i }),
  ).not.toBeInTheDocument();
  await userEvent.click(
    screen.getByRole("checkbox", { name: /I'm not available for any of these dates/ }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: /submit availability/i }),
  );

  await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(1));
  expect(mockSubmit).toHaveBeenCalledWith(
    "tok_123",
    expect.objectContaining({ firstName: "", lastName: "", email: "" }),
    { personalized: true },
  );
  expect(mockSubmit).toHaveBeenCalledWith(
    "tok_123",
    expect.objectContaining({
      occurrenceAvailability: {
        [availabilityOccurrences[0].occurrenceId]: "unavailable",
      },
      availabilityOccurrenceIds: [availabilityOccurrences[0].occurrenceId],
    }),
    { personalized: true },
  );
  expect(await screen.findByText("Your availability was submitted. You can close this page.")).toBeInTheDocument();
});

test("shows the added profile and scheduling fields when selected", async () => {
  mockGetPreview.mockResolvedValue({
    ...preview,
    form: {
      ...preview.form,
      enabledFields: ["title", "birthDate", "schedulingPreferences"],
    },
  } as never);
  renderPage();
  await screen.findByText("Fall Volunteers");

  expect(screen.getByLabelText("Title:")).toBeInTheDocument();
  expect(screen.getByText(/Birthday/)).toBeInTheDocument();
  expect(screen.getByLabelText("Serving frequency:")).toBeInTheDocument();
  expect(screen.getByText("Weeks you can usually serve")).toBeInTheDocument();
});

test("can show scheduling preferences without scheduling frequency", async () => {
  mockGetPreview.mockResolvedValue({
    ...preview,
    form: {
      ...preview.form,
      enabledFields: ["recurringAvailability"],
    },
  } as never);
  renderPage();
  await screen.findByText("Fall Volunteers");

  expect(screen.getByText("Weeks you can usually serve")).toBeInTheDocument();
  expect(screen.queryByLabelText("Serving frequency:")).not.toBeInTheDocument();
});

test("can show scheduling frequency without scheduling preferences", async () => {
  mockGetPreview.mockResolvedValue({
    ...preview,
    form: {
      ...preview.form,
      enabledFields: ["schedulingFrequency"],
    },
  } as never);
  renderPage();
  await screen.findByText("Fall Volunteers");

  expect(screen.getByLabelText("Serving frequency:")).toBeInTheDocument();
  expect(
    screen.queryByText("Weeks you can usually serve"),
  ).not.toBeInTheDocument();
});

test("requires every selected member-detail field before submitting", async () => {
  mockGetPreview.mockResolvedValue({
    ...preview,
    form: {
      ...preview.form,
      enabledFields: ["title", "firstName", "lastName", "email", "birthDate"],
    },
  } as never);
  renderPage();
  await screen.findByText("Fall Volunteers");

  expect(screen.getByLabelText("Title:")).toBeRequired();
  expect(screen.getByLabelText("First name:")).toBeRequired();
  expect(screen.getByLabelText("Last name:")).toBeRequired();
  expect(screen.getByLabelText("Email:")).toBeRequired();
  expect(screen.getByRole("combobox", { name: /Month/ })).toHaveAttribute(
    "aria-required",
    "true",
  );

  await userEvent.click(screen.getByRole("button", { name: /submit form/i }));

  expect(mockSubmit).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Title:")).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByLabelText("First name:")).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByLabelText("Last name:")).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByLabelText("Email:")).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByRole("combobox", { name: /month/i })).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  expect(screen.getByText("Enter your title.")).toBeInTheDocument();
  expect(screen.getByText("Enter your first name.")).toBeInTheDocument();
  expect(screen.getByText("Enter your last name.")).toBeInTheDocument();
  expect(screen.getByText("Enter your birthday.")).toBeInTheDocument();
  expect(screen.getByText("Enter your email.")).toBeInTheDocument();
  expect(
    await screen.findByText(
      "Title, First name, Last name, Birthday and Email are required.",
    ),
  ).toBeInTheDocument();
});

test("keeps a partial birthday while editing and validates it on submit", async () => {
  const user = userEvent.setup();
  mockGetPreview.mockResolvedValue({
    ...preview,
    form: {
      ...preview.form,
      enabledFields: ["firstName", "lastName", "birthDate"],
    },
  } as never);
  renderPage();
  await screen.findByText("Fall Volunteers");

  await user.type(screen.getByLabelText(/first name/i), "Pat");
  await user.type(screen.getByLabelText(/last name/i), "Reed");
  await user.click(screen.getByRole("combobox", { name: /month/i }));
  await user.click(await screen.findByRole("option", { name: "January" }));
  const day = screen.getByLabelText(/day/i);
  await user.type(day, "12");
  await user.clear(day);

  expect(screen.getByRole("combobox", { name: /month/i })).toHaveTextContent("January");

  await user.click(screen.getByRole("button", { name: /submit form/i }));

  expect(mockSubmit).not.toHaveBeenCalled();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Birthday needs a valid month and day.",
  );
});

test.each([false, true])("availability-only public wording resolves saved or blank messages (custom=%s)", async (custom) => {
  mockGetPreview.mockResolvedValue({
    ...preview, form: { ...preview.form, purpose: "team_availability", enabledFields: ["availability"],
      welcomeMessage: custom ? "Saved church welcome" : "  ",
      availabilityMessage: custom ? "Saved church instructions" : "",
      availabilityServices: [{ serviceId: "service", name: "Sunday" }],
      availabilityOccurrences: [{ occurrenceId: "sunday", serviceId: "service", name: "Sunday", serviceDate: "2026-09-06", startsAt: "2026-09-06T10:00:00Z" }],
    },
  } as never);
  renderPage();
  await screen.findByText("Fall Volunteers");
  expect(screen.getByText(custom ? "Saved church welcome" : "Please let us know which upcoming services you're available to serve.")).toBeInTheDocument();
  expect(screen.getByText(custom ? "Saved church instructions" : "Check all the dates you can serve. Leave dates you cannot serve unchecked.")).toBeInTheDocument();
  expect(screen.getByRole("group", { name: /your information/i })).toBeInTheDocument();
  expect(screen.getByLabelText("First name:")).toBeRequired();
  expect(screen.getByLabelText("Last name:")).toBeRequired();
  expect(screen.getByLabelText("Email:")).not.toBeRequired();
  expect(screen.queryByText("Vocalist")).not.toBeInTheDocument();
});
