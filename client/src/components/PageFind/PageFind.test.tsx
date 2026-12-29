import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as platform from "../../utils/platform";
import type { ElectronFindInPageResult } from "../../types/electron";
import { usePageFind } from "./PageFind";

const FindHarness = ({ resetKey }: { resetKey: string }) => {
  const pageFind = usePageFind(resetKey);
  return (
    <>
      <button type="button" onClick={pageFind.openFind}>Open find</button>
      {pageFind.overlay}
    </>
  );
};

describe("usePageFind", () => {
  const originalElectronApi = Object.getOwnPropertyDescriptor(window, "electronAPI");
  let resultsListener: ((result: ElectronFindInPageResult) => void) | undefined;
  let api: {
    findInPage: jest.Mock;
    stopFindInPage: jest.Mock;
    onFindInPageResults: jest.Mock;
  };

  beforeEach(() => {
    resultsListener = undefined;
    api = {
      findInPage: jest.fn().mockResolvedValue(true),
      stopFindInPage: jest.fn().mockResolvedValue(true),
      onFindInPageResults: jest.fn((listener: (result: ElectronFindInPageResult) => void) => {
        resultsListener = listener;
        return jest.fn();
      }),
    };
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: api as unknown as NonNullable<Window["electronAPI"]>,
    });
    jest.spyOn(platform, "getAppRuntime").mockReturnValue("electron");
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalElectronApi) {
      Object.defineProperty(window, "electronAPI", originalElectronApi);
    } else {
      Reflect.deleteProperty(window, "electronAPI");
    }
  });

  it("searches rendered page text, drops stale results, and clears the active session on Escape", async () => {
    const user = userEvent.setup();
    render(<FindHarness resetKey="service-a" />);

    fireEvent.keyDown(window, { key: "f", ctrlKey: true, cancelable: true });
    const input = screen.getByRole("searchbox", { name: "Find on page" });
    await user.type(input, "worship cue");
    await waitFor(() => expect(api.findInPage).toHaveBeenCalledTimes(1));
    const firstRequest = api.findInPage.mock.calls[0][0] as { sessionId: string };

    act(() => resultsListener?.({
      sessionId: firstRequest.sessionId,
      activeMatchOrdinal: 2,
      matches: 5,
      finalUpdate: true,
    }));
    expect(screen.getByText("2 of 5")).toBeInTheDocument();

    await user.clear(input);
    await user.type(input, "new cue");
    await waitFor(() => expect(api.findInPage).toHaveBeenCalledTimes(2));
    const secondRequest = api.findInPage.mock.calls[1][0] as { sessionId: string };

    act(() => resultsListener?.({
      sessionId: firstRequest.sessionId,
      activeMatchOrdinal: 4,
      matches: 9,
      finalUpdate: true,
    }));
    expect(screen.queryByText("4 of 9")).not.toBeInTheDocument();

    act(() => resultsListener?.({
      sessionId: secondRequest.sessionId,
      activeMatchOrdinal: 1,
      matches: 2,
      finalUpdate: true,
    }));
    expect(screen.getByText("1 of 2")).toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Escape", cancelable: true });
    expect(screen.queryByRole("search", { name: "Find on page" })).not.toBeInTheDocument();
    expect(api.stopFindInPage).toHaveBeenCalledWith(secondRequest.sessionId);
  });

  it("invalidates the prior session as soon as the query changes, before debounce", async () => {
    const user = userEvent.setup();
    render(<FindHarness resetKey="service-a" />);
    fireEvent.keyDown(window, { key: "f", ctrlKey: true, cancelable: true });
    const input = screen.getByRole("searchbox", { name: "Find on page" });
    await user.type(input, "welcome");
    await waitFor(() => expect(api.findInPage).toHaveBeenCalledTimes(1));
    const firstRequest = api.findInPage.mock.calls[0][0] as { sessionId: string };
    act(() => resultsListener?.({
      sessionId: firstRequest.sessionId,
      activeMatchOrdinal: 2,
      matches: 5,
      finalUpdate: true,
    }));
    expect(screen.getByText("2 of 5")).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "song" } });
    expect(api.stopFindInPage).toHaveBeenCalledWith(firstRequest.sessionId);
    expect(screen.getByText("Searching…")).toBeInTheDocument();
    act(() => resultsListener?.({
      sessionId: firstRequest.sessionId,
      activeMatchOrdinal: 4,
      matches: 9,
      finalUpdate: true,
    }));
    expect(screen.queryByText("4 of 9")).not.toBeInTheDocument();
    expect(screen.queryByText("2 of 5")).not.toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Enter", cancelable: true });
    await waitFor(() => expect(api.findInPage).toHaveBeenCalledTimes(2));
    expect(api.findInPage.mock.calls[1][0]).toEqual(expect.objectContaining({ query: "song" }));
    expect(api.findInPage.mock.calls[1][0].sessionId).not.toBe(firstRequest.sessionId);
  });

  it("keeps browser and PWA search shortcuts browser-owned", () => {
    jest.spyOn(platform, "getAppRuntime").mockReturnValue("web");
    render(<FindHarness resetKey="page" />);

    const event = new KeyboardEvent("keydown", {
      key: "f",
      ctrlKey: true,
      cancelable: true,
    });
    window.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(screen.queryByRole("search", { name: "Find on page" })).not.toBeInTheDocument();
  });

  it("does not take Ctrl+F away from an editable field", () => {
    render(
      <>
        <input aria-label="Editor field" />
        <FindHarness resetKey="editor" />
      </>,
    );

    const event = new KeyboardEvent("keydown", {
      key: "f",
      ctrlKey: true,
      cancelable: true,
      bubbles: true,
    });
    screen.getByRole("textbox", { name: "Editor field" }).dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(screen.queryByRole("search", { name: "Find on page" })).not.toBeInTheDocument();
  });

  it("closes and clears the current search when the service identity changes", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<FindHarness resetKey="service-a" />);
    fireEvent.keyDown(window, { key: "f", ctrlKey: true, cancelable: true });
    await user.type(screen.getByRole("searchbox", { name: "Find on page" }), "cue");
    await waitFor(() => expect(api.findInPage).toHaveBeenCalledTimes(1));
    const request = api.findInPage.mock.calls[0][0] as { sessionId: string };

    rerender(<FindHarness resetKey="service-b" />);

    expect(screen.queryByRole("search", { name: "Find on page" })).not.toBeInTheDocument();
    expect(api.stopFindInPage).toHaveBeenCalledWith(request.sessionId);
  });
});
