import { render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import userEvent from "@testing-library/user-event";
import ServicePlanScripturePopover from "./ServicePlanScripturePopover";
import { GlobalInfoContext } from "../../context/globalInfo";
import { ChurchBibleVersionProvider } from "../../context/churchBibleVersion";
import { ToastProvider } from "../../context/toastContext";
import {
  getChurchDefaultBibleVersion,
  updateChurchDefaultBibleVersion,
} from "../../api/auth";

jest.mock("../../api/auth", () => ({
  ...jest.requireActual("../../api/auth"),
  getChurchDefaultBibleVersion: jest.fn(),
  updateChurchDefaultBibleVersion: jest.fn(),
}));

const mockGetChurchDefaultBibleVersion = jest.mocked(getChurchDefaultBibleVersion);
const mockUpdateChurchDefaultBibleVersion = jest.mocked(updateChurchDefaultBibleVersion);

const renderWithPermissions = (
  element: ReactElement,
  permissions: Record<string, unknown>,
) =>
  render(
    <GlobalInfoContext.Provider value={{
      churchId: "church-1",
      loginState: "success",
      sessionKind: "human",
      userId: "admin-1",
      role: "member",
      controllerAccess: "none",
      access: "none",
      canEditServices: false,
      device: null,
      ...permissions,
    } as never}>
      <ChurchBibleVersionProvider>
        <ToastProvider>{element}</ToastProvider>
      </ChurchBibleVersionProvider>
    </GlobalInfoContext.Provider>,
  );

const renderAsChurchAdmin = (element: ReactElement) =>
  renderWithPermissions(element, {
    role: "admin",
    controllerAccess: "full",
    access: "full",
    canEditServices: true,
  });

describe("ServicePlanScripturePopover", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetChurchDefaultBibleVersion.mockResolvedValue({
      success: true,
      defaultBibleVersion: "nlt",
    });
  });

  it("attaches a parsed scripture reference", async () => {
    const user = userEvent.setup();
    const onSelect = jest.fn();
    render(<ServicePlanScripturePopover onSelect={onSelect} />);

    await user.click(screen.getByRole("button", { name: /Add scripture/i }));
    await user.type(screen.getByLabelText(/Scripture reference/i), "John 3:16-18");

    expect(within(screen.getByRole("group", { name: "book" })).getByRole("button", { name: "John" })).toHaveClass("bg-gray-900");
    expect(within(screen.getByRole("group", { name: "chapter" })).getByRole("button", { name: "3" })).toHaveClass("bg-gray-900");
    expect(within(screen.getByRole("group", { name: "Start" })).getByRole("button", { name: "16" })).toHaveClass("bg-gray-900");
    expect(within(screen.getByRole("group", { name: "End" })).getByRole("button", { name: "18" })).toHaveClass("bg-gray-900");
    await user.click(screen.getByRole("button", { name: /Attach scripture/i }));

    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({
        book: "John",
        chapter: "3",
        verseRange: "16-18",
      }),
    );
    expect(screen.getByRole("button", { name: /Add scripture/i })).toBeInTheDocument();
  });

  it("shows an attaching state and prevents duplicate submissions", async () => {
    const user = userEvent.setup();
    let resolveAttach: (() => void) | undefined;
    const onSelect = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveAttach = resolve;
        }),
    );
    render(<ServicePlanScripturePopover onSelect={onSelect} />);

    await user.click(screen.getByRole("button", { name: /Add scripture/i }));
    await user.type(screen.getByLabelText(/Scripture reference/i), "John 3:16");
    await user.click(screen.getByRole("button", { name: /Attach scripture/i }));

    const pendingButton = screen.getByRole("button", {
      name: /Attaching scripture\.\.\./i,
    });
    expect(pendingButton).toBeDisabled();
    expect(pendingButton).toHaveAttribute("aria-busy", "true");

    await user.click(pendingButton);
    expect(onSelect).toHaveBeenCalledTimes(1);

    resolveAttach?.();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Add scripture/i })).toBeInTheDocument();
    });
  });

  it("won't attach text that isn't a scripture reference", async () => {
    const user = userEvent.setup();
    const onSelect = jest.fn();
    render(<ServicePlanScripturePopover onSelect={onSelect} />);

    await user.click(screen.getByRole("button", { name: /Add scripture/i }));
    await user.type(screen.getByLabelText(/Scripture reference/i), "not a reference");

    expect(
      await screen.findByText(/doesn't look like a scripture reference/i, {}, { timeout: 5_000 }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Attach scripture/i })).toBeDisabled();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("builds a scripture reference from the controller passage picker", async () => {
    const user = userEvent.setup();
    const onSelect = jest.fn();
    render(<ServicePlanScripturePopover onSelect={onSelect} />);

    await user.click(screen.getByRole("button", { name: /Add scripture/i }));
    await user.click(within(screen.getByRole("group", { name: "book" })).getByRole("button", { name: "John" }));
    await user.click(within(screen.getByRole("group", { name: "Start" })).getByRole("button", { name: "16" }));
    await user.click(within(screen.getByRole("group", { name: "End" })).getByRole("button", { name: "18" }));
    await user.click(screen.getByRole("button", { name: /Attach scripture/i }));

    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({
        book: "John",
        chapter: "1",
        verseRange: "16-18",
      }),
    );
  });

  it("can be cancelled without attaching", async () => {
    const user = userEvent.setup();
    const onSelect = jest.fn();
    render(<ServicePlanScripturePopover onSelect={onSelect} />);

    await user.click(screen.getByRole("button", { name: /Add scripture/i }));
    await user.type(screen.getByLabelText(/Scripture reference/i), "John 3:16");
    await user.keyboard("{Escape}");

    expect(screen.getByRole("button", { name: /Add scripture/i })).toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("shows church default settings only for church edit permissions", async () => {
    const user = userEvent.setup();
    const permissionCases = [
      { role: "admin", controllerAccess: "full", allowed: true },
      { controllerAccess: "music", allowed: true },
      { controllerAccess: "full", allowed: true },
      { canEditServices: true, allowed: true },
      { sessionKind: "workstation", role: null, controllerAccess: "music", allowed: true },
      { sessionKind: "workstation", role: null, controllerAccess: "full", allowed: true },
      { sessionKind: "workstation", role: null, canEditServices: true, allowed: true },
      { controllerAccess: "view", allowed: false },
      { permissions: { services: "view" }, allowed: false },
      { controllerAccess: "none", allowed: false },
      { sessionKind: "display", role: "admin", controllerAccess: "full", canEditServices: true, allowed: false },
      { controllerAccess: "full", loginState: "guest", allowed: false },
    ];
    for (const permissionCase of permissionCases) {
      const { allowed, ...permissions } = permissionCase;
      const { unmount } = renderWithPermissions(
        <ServicePlanScripturePopover onSelect={jest.fn()} />,
        permissions,
      );
      await user.click(screen.getByRole("button", { name: /Add scripture/i }));
      const settings = screen.queryByRole("button", {
        name: "Set default Bible version",
      });
      expect(Boolean(settings)).toBe(allowed);
      unmount();
    }
  });

  it("uses the church default and keeps the draft while its default dialog opens and closes", async () => {
    const user = userEvent.setup();
    const onSelect = jest.fn();
    renderAsChurchAdmin(<ServicePlanScripturePopover onSelect={onSelect} />);

    await user.click(screen.getByRole("button", { name: /Add scripture/i }));
    const versionSelect = await screen.findByLabelText("Version:");
    await waitFor(() => expect(versionSelect).toHaveTextContent("New Living Translation"));
    await user.type(screen.getByLabelText(/Scripture reference/i), "John 3:16");
    await user.click(screen.getByRole("button", { name: "Set default Bible version" }));

    expect(await screen.findByRole("heading", { name: "Default Bible version" })).toBeInTheDocument();
    expect(screen.getByText("Choose the default Bible version for your church.")).toBeInTheDocument();
    expect(screen.getByLabelText(/Scripture reference/i)).toHaveValue("John 3:16");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Default Bible version" })).not.toBeInTheDocument());

    expect(screen.getByLabelText(/Scripture reference/i)).toHaveValue("John 3:16");
    await user.click(screen.getByRole("button", { name: /Attach scripture/i }));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({
      book: "John",
      chapter: "3",
      verseRange: "16",
      version: "NLT",
      label: "John 3:16 NLT",
    }));
  });

  it("applies a church default that finishes loading after an unversioned reference is typed", async () => {
    const user = userEvent.setup();
    let resolveDefault!: (value: { success: true; defaultBibleVersion: string }) => void;
    mockGetChurchDefaultBibleVersion.mockImplementationOnce(
      () => new Promise((resolve) => { resolveDefault = resolve; }),
    );
    const onSelect = jest.fn();
    renderAsChurchAdmin(<ServicePlanScripturePopover onSelect={onSelect} />);

    await user.click(screen.getByRole("button", { name: /Add scripture/i }));
    await user.type(screen.getByLabelText(/Scripture reference/i), "John 3:16");
    await user.click(screen.getByRole("button", { name: /Attach scripture/i }));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Attaching scripture/i })).toBeDisabled();

    resolveDefault({ success: true, defaultBibleVersion: "nlt" });
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ version: "NLT" })));
  });

  it("lets the version dropdown override a translation pasted in the reference", async () => {
    const user = userEvent.setup();
    const onSelect = jest.fn();
    renderAsChurchAdmin(<ServicePlanScripturePopover onSelect={onSelect} />);

    await user.click(screen.getByRole("button", { name: /Add scripture/i }));
    await user.type(screen.getByLabelText(/Scripture reference/i), "John 3:16 NLT");
    const versionSelect = await screen.findByLabelText("Version:");
    await waitFor(() => expect(versionSelect).toHaveTextContent("New Living Translation"));
    await user.click(versionSelect);
    await user.click(await screen.findByRole("option", { name: "English Standard Version" }));
    await user.click(screen.getByRole("button", { name: /Attach scripture/i }));

    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({
      book: "John",
      chapter: "3",
      verseRange: "16",
      version: "ESV",
      label: "John 3:16 ESV",
    }));
  });

  it("keeps an edited scripture attachment on its saved version", async () => {
    const user = userEvent.setup();
    const onSelect = jest.fn();
    renderAsChurchAdmin(
      <ServicePlanScripturePopover
        initialScriptureRef={{
          label: "John 3:16 ESV",
          book: "John",
          chapter: "3",
          verseRange: "16",
          version: "ESV",
        }}
        onSelect={onSelect}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Add scripture/i }));
    const versionSelect = await screen.findByLabelText("Version:");
    await waitFor(() => expect(versionSelect).toHaveTextContent("English Standard Version"));
    await user.click(screen.getByRole("button", { name: /Update scripture/i }));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ version: "ESV" }));
    expect(mockUpdateChurchDefaultBibleVersion).not.toHaveBeenCalled();
  });

  it("shows the same settings action in the inline picker", async () => {
    const user = userEvent.setup();
    renderAsChurchAdmin(
      <ServicePlanScripturePopover inline open onOpenChange={jest.fn()} onSelect={jest.fn()} />,
    );
    await user.click(await screen.findByRole("button", { name: "Set default Bible version" }));
    expect(await screen.findByRole("heading", { name: "Default Bible version" })).toBeInTheDocument();
  });

  it("keeps the current church default when saving the dialog fails", async () => {
    const user = userEvent.setup();
    mockUpdateChurchDefaultBibleVersion.mockRejectedValue(new Error("offline"));
    renderAsChurchAdmin(<ServicePlanScripturePopover onSelect={jest.fn()} />);

    await user.click(screen.getByRole("button", { name: /Add scripture/i }));
    await user.click(await screen.findByRole("button", { name: "Set default Bible version" }));
    await user.click(screen.getByLabelText("Bible version:"));
    await user.click(await screen.findByRole("option", { name: "English Standard Version" }));
    await user.click(screen.getByRole("button", { name: "Save default" }));

    expect(await screen.findByText("offline")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Default Bible version" })).toBeInTheDocument();
    expect(mockUpdateChurchDefaultBibleVersion).toHaveBeenCalledWith("church-1", "esv");
  });

  it("adopts a successful save immediately for the open Scripture picker", async () => {
    const user = userEvent.setup();
    mockUpdateChurchDefaultBibleVersion.mockResolvedValue({
      success: true,
      defaultBibleVersion: "esv",
    });
    renderAsChurchAdmin(<ServicePlanScripturePopover onSelect={jest.fn()} />);

    await user.click(screen.getByRole("button", { name: /Add scripture/i }));
    await user.click(await screen.findByRole("button", { name: "Set default Bible version" }));
    await user.click(screen.getByLabelText("Bible version:"));
    await user.click(await screen.findByRole("option", { name: "English Standard Version" }));
    await user.click(screen.getByRole("button", { name: "Save default" }));

    await waitFor(() => expect(screen.queryByRole("heading", { name: "Default Bible version" })).not.toBeInTheDocument());
    expect(screen.getByLabelText("Version:")).toHaveTextContent("English Standard Version");
    expect(mockUpdateChurchDefaultBibleVersion).toHaveBeenCalledWith("church-1", "esv");
  });
});
