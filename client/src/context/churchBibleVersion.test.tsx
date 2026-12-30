import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { GlobalInfoContext } from "./globalInfo";
import {
  ChurchBibleVersionProvider,
  useChurchBibleVersion,
} from "./churchBibleVersion";
import { getChurchDefaultBibleVersion } from "../api/auth";

jest.mock("../api/auth", () => ({
  getChurchDefaultBibleVersion: jest.fn(),
}));

const mockGetChurchDefaultBibleVersion = jest.mocked(
  getChurchDefaultBibleVersion,
);

const makeInfo = (churchId: string, userId = "admin-1") => ({
  churchId,
  loginState: "success",
  sessionKind: "human",
  userId,
  device: null,
}) as never;

const Probe = () => {
  const churchBibleVersion = useChurchBibleVersion();
  return (
    <>
      <output data-testid="version">{churchBibleVersion.defaultBibleVersion}</output>
      <output data-testid="status">{churchBibleVersion.status}</output>
      <button type="button" onClick={() => void churchBibleVersion.refresh()}>
        Refresh default
      </button>
    </>
  );
};

describe("ChurchBibleVersionProvider", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("deduplicates its initial read and retains the loaded default after an offline refresh", async () => {
    let resolveInitial!: (value: { success: true; defaultBibleVersion: string }) => void;
    mockGetChurchDefaultBibleVersion
      .mockImplementationOnce(() => new Promise((resolve) => { resolveInitial = resolve; }))
      .mockRejectedValueOnce(new Error("offline"));
    const info = makeInfo("church-a");
    const Wrapper = ({ children }: { children: React.ReactNode }) => (
      <GlobalInfoContext.Provider value={info}>
        <ChurchBibleVersionProvider>{children}</ChurchBibleVersionProvider>
      </GlobalInfoContext.Provider>
    );
    render(<Probe />, { wrapper: Wrapper });

    expect(mockGetChurchDefaultBibleVersion).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("version")).toHaveTextContent("nkjv");
    fireEvent.click(screen.getByRole("button", { name: "Refresh default" }));
    expect(mockGetChurchDefaultBibleVersion).toHaveBeenCalledTimes(1);
    resolveInitial({ success: true, defaultBibleVersion: "NLT" });
    await waitFor(() => expect(screen.getByTestId("version")).toHaveTextContent("nlt"));

    fireEvent.click(screen.getByRole("button", { name: "Refresh default" }));
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("error"));
    expect(screen.getByTestId("version")).toHaveTextContent("nlt");

  });

  it("ignores a late response from the previous church after switching churches", async () => {
    const requests = new Map<string, (value: { success: true; defaultBibleVersion: string }) => void>();
    mockGetChurchDefaultBibleVersion.mockImplementation((churchId) =>
      new Promise((resolve) => requests.set(churchId, resolve)),
    );
    let info = makeInfo("church-a");
    const Wrapper = ({ children }: { children: React.ReactNode }) => (
      <GlobalInfoContext.Provider value={info}>
        <ChurchBibleVersionProvider>{children}</ChurchBibleVersionProvider>
      </GlobalInfoContext.Provider>
    );
    const view = render(<Probe />, { wrapper: Wrapper });

    await waitFor(() => expect(requests.has("church-a")).toBe(true));
    info = makeInfo("church-b", "admin-2");
    view.rerender(<Probe />);
    await waitFor(() => expect(requests.has("church-b")).toBe(true));

    requests.get("church-a")?.({ success: true, defaultBibleVersion: "esv" });
    requests.get("church-b")?.({ success: true, defaultBibleVersion: "niv" });
    await waitFor(() => expect(screen.getByTestId("version")).toHaveTextContent("niv"));
  });
});
