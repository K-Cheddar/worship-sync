import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { manageVolunteerPersonalAccess } from "../../../api/auth";
import { volunteerRequestKey } from "../../../api/volunteer";
import VolunteerPersonalAccessControls from "./VolunteerPersonalAccessControls";

jest.mock("../../../api/auth", () => ({ manageVolunteerPersonalAccess: jest.fn() }));
jest.mock("../../../api/volunteer", () => ({ volunteerRequestKey: jest.fn() }));
jest.mock("../../../context/toastContext", () => ({ useToast: () => ({ showToast: jest.fn() }) }));
jest.mock("../../../utils/apiErrorToast", () => ({ showApiErrorToast: jest.fn() }));

beforeEach(() => { jest.resetAllMocks(); sessionStorage.clear(); });
afterEach(() => { sessionStorage.clear(); });

it("retains the replacement request after lost success and retires it only after confirmation", async () => {
  const api = jest.mocked(manageVolunteerPersonalAccess);
  api.mockResolvedValueOnce({ success: true, status: "active" });
  jest.mocked(volunteerRequestKey).mockReturnValueOnce("replacement-request-one")
    .mockReturnValueOnce("unused-contact-completion-key").mockReturnValueOnce("replacement-request-two");
  const user = userEvent.setup();
  render(<VolunteerPersonalAccessControls churchId="church" memberId="member" />);
  await user.click(await screen.findByText("Personal My Schedule access"));
  api.mockRejectedValueOnce(new Error("Response lost"));
  await user.click(screen.getByRole("button", { name: "Replace personal link" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Replace personal link" })).toBeEnabled());
  api.mockResolvedValueOnce({ success: true, url: "https://example.test/s#synthetic" });
  await user.click(screen.getByRole("button", { name: "Replace personal link" }));
  await screen.findByRole("link", { name: "https://example.test/s#synthetic" });
  api.mockResolvedValueOnce({ success: true });
  await user.click(screen.getByRole("button", { name: "Replace personal link" }));
  const replacements = api.mock.calls.filter((call) => call[2] === "replace");
  expect(replacements.map((call) => call[3])).toEqual([
    expect.objectContaining({ requestKey: "replacement-request-one" }),
    expect.objectContaining({ requestKey: "replacement-request-one" }),
    expect.objectContaining({ requestKey: "replacement-request-two" }),
  ]);
});


it("reuses the persisted non-secret operation ID after the editor reloads", async () => {
  const api = jest.mocked(manageVolunteerPersonalAccess);
  api.mockResolvedValueOnce({ success: true, status: "active" });
  jest.mocked(volunteerRequestKey).mockReturnValueOnce("replacement-reload-key")
    .mockReturnValueOnce("first-completion-key").mockReturnValueOnce("second-completion-key");
  const user = userEvent.setup();
  const view = render(<VolunteerPersonalAccessControls churchId="church" memberId="member" />);
  await user.click(await screen.findByText("Personal My Schedule access"));
  api.mockRejectedValueOnce(new Error("Response lost"));
  await user.click(screen.getByRole("button", { name: "Replace personal link" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Replace personal link" })).toBeEnabled());
  view.unmount();
  api.mockResolvedValueOnce({ success: true, status: "active" });
  render(<VolunteerPersonalAccessControls churchId="church" memberId="member" />);
  await user.click(await screen.findByText("Personal My Schedule access"));
  api.mockResolvedValueOnce({ success: true });
  await user.click(screen.getByRole("button", { name: "Replace personal link" }));
  const replacements = api.mock.calls.filter((call) => call[2] === "replace");
  expect(replacements).toHaveLength(2);
  expect(replacements.map((call) => call[3])).toEqual([
    expect.objectContaining({ requestKey: "replacement-reload-key" }),
    expect.objectContaining({ requestKey: "replacement-reload-key" }),
  ]);
  expect(sessionStorage.length).toBe(0);
});


it("does not send a replacement when its retry ID cannot be retained", async () => {
  const api = jest.mocked(manageVolunteerPersonalAccess);
  api.mockResolvedValueOnce({ success: true, status: "active" });
  jest.mocked(volunteerRequestKey).mockReturnValueOnce("unsent-key").mockReturnValueOnce("retained-key")
    .mockReturnValueOnce("completion-key");
  const user = userEvent.setup();
  render(<VolunteerPersonalAccessControls churchId="church" memberId="member" />);
  await user.click(await screen.findByText("Personal My Schedule access"));
  const storage = jest.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new Error("Storage unavailable"); });
  try {
    await user.click(screen.getByRole("button", { name: "Replace personal link" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Replace personal link" })).toBeEnabled());
    expect(api.mock.calls.filter((call) => call[2] === "replace")).toHaveLength(0);
    api.mockResolvedValueOnce({ success: true });
    await user.click(screen.getByRole("button", { name: "Replace personal link" }));
    expect(api).toHaveBeenLastCalledWith("church", "member", "replace", expect.objectContaining({ requestKey: "retained-key" }));
  } finally { storage.mockRestore(); }
});

it("prepares and copies a reusable personal link without activation metadata", async () => {
  const user = userEvent.setup();
  const api = jest.mocked(manageVolunteerPersonalAccess);
  api.mockResolvedValueOnce({ success: true, status: "none" })
    .mockResolvedValueOnce({ success: true, url: "https://example.test/s#synthetic-personal" });
  render(<VolunteerPersonalAccessControls churchId="church" memberId="member" />);
  await user.click(screen.getByText("Personal My Schedule access"));
  await waitFor(() => expect(screen.getByRole("button", { name: "Prepare personal link" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Prepare personal link" }));
  await user.click(await screen.findByRole("button", { name: "Copy personal link" }));
  expect(await navigator.clipboard.readText()).toBe("https://example.test/s#synthetic-personal");
  expect(screen.getByRole("group"))
    .toHaveAttribute("data-sentry-block", "true");
  expect(api.mock.calls.map((call) => call[2])).toEqual(["status", "prepare"]);
});

it("keeps configuration failures visible instead of hiding administrator controls", async () => {
  jest.mocked(manageVolunteerPersonalAccess).mockRejectedValueOnce(new Error("Missing security configuration"));
  const user = userEvent.setup();
  render(<VolunteerPersonalAccessControls churchId="church" memberId="member" />);
  await user.click(screen.getByText("Personal My Schedule access"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Check the server configuration");
  expect(screen.getByRole("button", { name: "Prepare personal link" })).toBeDisabled();
});

it("offers one-time-code autofill for contact verification", async () => {
  const api = jest.mocked(manageVolunteerPersonalAccess);
  api.mockResolvedValueOnce({ success: true, status: "none" });
  api.mockResolvedValueOnce({ success: true, challengeId: "challenge" });
  jest.mocked(volunteerRequestKey).mockReturnValueOnce("verification-request-key")
    .mockReturnValueOnce("verification-completion-key");
  const user = userEvent.setup();

  render(<VolunteerPersonalAccessControls churchId="church" memberId="member" />);
  await user.click(await screen.findByText("Personal My Schedule access"));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Send contact verification code" })).toBeEnabled(),
  );
  await user.click(screen.getByRole("button", { name: "Send contact verification code" }));

  const codeInput = await screen.findByLabelText(/Contact verification code/);
  expect(codeInput).toHaveAttribute("autocomplete", "one-time-code");
  expect(codeInput).toHaveAttribute("inputmode", "numeric");
  expect(codeInput).toHaveAttribute("maxlength", "6");
});
