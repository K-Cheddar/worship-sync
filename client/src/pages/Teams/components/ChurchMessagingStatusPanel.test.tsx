import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { getChurchMessagingStatus, type ChurchMessagingStatusResponse } from "../../../api/auth";
import ChurchMessagingStatusPanel from "./ChurchMessagingStatusPanel";

jest.mock("../../../api/auth", () => ({
  getChurchMessagingStatus: jest.fn(),
}));

const status = (overrides: Partial<ChurchMessagingStatusResponse["messaging"]> = {}) => ({
  success: true,
  messaging: {
    churchId: "church-1",
    setupStatus: "disabled" as const,
    senderPhoneNumber: "+12025550123",
    registrationStatus: "approved" as const,
    configurationVerificationStatus: "verified" as const,
    providerReady: true,
    manualSmsEnabled: false,
    manualSmsAvailable: false,
    automaticSmsAuthorized: true,
    automaticSmsServerGateEnabled: true,
    automaticSmsAvailable: true,
    automaticSmsReadinessMessage: "",
    revision: 3,
    updatedAt: "2026-12-01T10:00:00.000Z",
    problems: [],
    ...overrides,
  },
});

const renderPanel = () => render(
  <MemoryRouter>
    <ChurchMessagingStatusPanel churchId="church-1" />
  </MemoryRouter>,
);

describe("ChurchMessagingStatusPanel", () => {
  beforeEach(() => jest.clearAllMocks());

  it("shows separate provider, manual, and automatic text readiness with consent links", async () => {
    jest.mocked(getChurchMessagingStatus).mockResolvedValue(status());
    renderPanel();

    expect(screen.getByRole("status")).toHaveTextContent("Loading text message setup");
    expect(await screen.findByText("Manual texting is off")).toBeInTheDocument();
    expect(screen.getByText("Server and church authorization ready")).toBeInTheDocument();
    expect(screen.getByText("Verified")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Automatic text settings" })).toHaveAttribute("href", "/teams-and-services/schedules");
    expect(screen.getByRole("link", { name: "Member text consent" })).toHaveAttribute("href", "/teams-and-services/members");
    expect(screen.getByText(/each volunteer needs current text consent/)).toBeInTheDocument();
    expect(getChurchMessagingStatus).toHaveBeenCalledWith("church-1");
  });

  it("shows setup problems and retries after a failed request", async () => {
    jest.mocked(getChurchMessagingStatus)
      .mockRejectedValueOnce(new Error("internal failure"))
      .mockResolvedValueOnce(status({
        setupStatus: "setup_pending",
        providerReady: false,
        manualSmsAvailable: false,
        automaticSmsAuthorized: false,
        automaticSmsServerGateEnabled: false,
        automaticSmsAvailable: false,
        problems: ["The Twilio account, service, and sender relationship needs verification."],
      }));
    renderPanel();

    expect(await screen.findByRole("alert")).toHaveTextContent("Text message setup could not be loaded");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Provider verification needed")).toBeInTheDocument();
    expect(screen.getByText(/relationship needs verification/)).toBeInTheDocument();
    expect(getChurchMessagingStatus).toHaveBeenCalledTimes(2);
  });

  it("ignores a stale response after the church identity changes", async () => {
    let resolveFirst!: (response: ChurchMessagingStatusResponse) => void;
    jest.mocked(getChurchMessagingStatus)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockResolvedValueOnce(status({ churchId: "church-2", setupStatus: "ready" }));
    const { rerender } = render(
      <MemoryRouter>
        <ChurchMessagingStatusPanel churchId="church-1" />
      </MemoryRouter>,
    );
    rerender(
      <MemoryRouter>
        <ChurchMessagingStatusPanel churchId="church-2" />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Ready")).toBeInTheDocument();
    resolveFirst(status({ setupStatus: "needs_attention", problems: ["Stale church response"] }));
    await waitFor(() => expect(screen.queryByText("Stale church response")).not.toBeInTheDocument());
    expect(screen.queryByText("Needs attention")).not.toBeInTheDocument();
  });
});
