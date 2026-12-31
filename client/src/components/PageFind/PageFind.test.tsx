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
    jest.useRealTimers();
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

  it("normalizes leading and trailing whitespace and skips empty searches", async () => {
    jest.useFakeTimers();
    render(<FindHarness resetKey="service-a" />);
    fireEvent.click(screen.getByRole("button", { name: "Open find" }));
    const input = screen.getByRole("searchbox", { name: "Find on page" });
    act(() => jest.advanceTimersByTime(100));
    expect(api.findInPage).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "   " } });
    act(() => jest.advanceTimersByTime(100));
    expect(api.findInPage).not.toHaveBeenCalled();
    expect(screen.queryByText("Searching…")).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: "  worship cue  " } });
    act(() => jest.advanceTimersByTime(100));
    await waitFor(() => expect(api.findInPage).toHaveBeenCalledTimes(1));
    expect(api.findInPage.mock.calls[0][0]).toEqual(expect.objectContaining({ query: "worship cue" }));

    fireEvent.change(input, { target: { value: "worship cue " } });
    act(() => jest.advanceTimersByTime(150));
    expect(api.findInPage).toHaveBeenCalledTimes(1);
  });

  it("uses only the latest query after rapid changes and ignores results during its debounce", async () => {
    jest.useFakeTimers();
    render(<FindHarness resetKey="service-a" />);
    fireEvent.click(screen.getByRole("button", { name: "Open find" }));
    const input = screen.getByRole("searchbox", { name: "Find on page" });

    fireEvent.change(input, { target: { value: "first" } });
    act(() => jest.advanceTimersByTime(40));
    fireEvent.change(input, { target: { value: "second" } });
    act(() => jest.advanceTimersByTime(40));
    fireEvent.change(input, { target: { value: "  latest  " } });
    act(() => jest.advanceTimersByTime(99));
    expect(api.findInPage).not.toHaveBeenCalled();

    act(() => jest.advanceTimersByTime(1));
    expect(api.findInPage).toHaveBeenCalledTimes(1);
    expect(api.findInPage.mock.calls[0][0]).toEqual(expect.objectContaining({ query: "latest" }));
    const latestRequest = api.findInPage.mock.calls[0][0] as { sessionId: string };

    fireEvent.change(input, { target: { value: "new pending query" } });
    act(() => resultsListener?.({
      sessionId: latestRequest.sessionId,
      activeMatchOrdinal: 2,
      matches: 4,
      finalUpdate: true,
    }));
    expect(screen.queryByText("2 of 4")).not.toBeInTheDocument();
    act(() => jest.advanceTimersByTime(100));
    expect(api.findInPage).toHaveBeenCalledTimes(2);
  });

  it("starts Enter and Shift+Enter searches immediately before debounce without duplicate initial requests", async () => {
    jest.useFakeTimers();
    render(<FindHarness resetKey="service-a" />);
    fireEvent.click(screen.getByRole("button", { name: "Open find" }));
    const input = screen.getByRole("searchbox", { name: "Find on page" });

    fireEvent.change(input, { target: { value: "  next match  " } });
    fireEvent.keyDown(input, { key: "Enter", cancelable: true });
    expect(api.findInPage).toHaveBeenCalledTimes(1);
    expect(api.findInPage.mock.calls[0][0]).toEqual(expect.objectContaining({
      query: "next match",
      forward: true,
      findNext: true,
    }));

    fireEvent.change(input, { target: { value: "  previous match  " } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true, cancelable: true });
    expect(api.findInPage).toHaveBeenCalledTimes(2);
    expect(api.findInPage.mock.calls[1][0]).toEqual(expect.objectContaining({
      query: "previous match",
      forward: false,
      findNext: true,
    }));

    act(() => jest.advanceTimersByTime(200));
    expect(api.findInPage).toHaveBeenCalledTimes(2);
  });

  it("starts one fresh search after closing and reopening Find on Page", async () => {
    jest.useFakeTimers();
    render(<FindHarness resetKey="service-a" />);
    fireEvent.click(screen.getByRole("button", { name: "Open find" }));
    let input = screen.getByRole("searchbox", { name: "Find on page" });
    fireEvent.change(input, { target: { value: "first search" } });
    act(() => jest.advanceTimersByTime(100));
    await waitFor(() => expect(api.findInPage).toHaveBeenCalledTimes(1));
    const firstRequest = api.findInPage.mock.calls[0][0] as { sessionId: string };

    fireEvent.keyDown(input, { key: "Escape", cancelable: true });
    fireEvent.click(screen.getByRole("button", { name: "Open find" }));
    input = screen.getByRole("searchbox", { name: "Find on page" });
    fireEvent.change(input, { target: { value: "second search" } });
    act(() => jest.advanceTimersByTime(100));
    await waitFor(() => expect(api.findInPage).toHaveBeenCalledTimes(2));
    const secondRequest = api.findInPage.mock.calls[1][0] as { sessionId: string };

    act(() => resultsListener?.({
      sessionId: firstRequest.sessionId,
      activeMatchOrdinal: 3,
      matches: 7,
      finalUpdate: true,
    }));
    expect(screen.queryByText("3 of 7")).not.toBeInTheDocument();
    expect(secondRequest.sessionId).not.toBe(firstRequest.sessionId);
    expect(api.findInPage).toHaveBeenCalledTimes(2);
  });

  it("navigates after the initial search without scheduling a duplicate initial request", async () => {
    jest.useFakeTimers();
    render(<FindHarness resetKey="service-a" />);
    fireEvent.click(screen.getByRole("button", { name: "Open find" }));
    const input = screen.getByRole("searchbox", { name: "Find on page" });
    fireEvent.change(input, { target: { value: "three matches" } });
    act(() => jest.advanceTimersByTime(100));
    await waitFor(() => expect(api.findInPage).toHaveBeenCalledTimes(1));
    const initialRequest = api.findInPage.mock.calls[0][0] as { sessionId: string };
    expect(api.findInPage.mock.calls[0][0]).toEqual(expect.objectContaining({ findNext: true }));
    act(() => resultsListener?.({
      sessionId: initialRequest.sessionId,
      activeMatchOrdinal: 1,
      matches: 3,
      finalUpdate: true,
    }));

    fireEvent.click(screen.getByRole("button", { name: "Next match" }));
    await waitFor(() => expect(api.findInPage).toHaveBeenCalledTimes(2));
    expect(api.findInPage.mock.calls[1][0]).toEqual(expect.objectContaining({ findNext: false }));
    act(() => jest.advanceTimersByTime(200));
    expect(api.findInPage).toHaveBeenCalledTimes(2);
  });

  it("starts new Electron searches, navigates existing matches both ways, and wraps results", async () => {
    jest.useFakeTimers();
    render(<FindHarness resetKey="service-a" />);
    fireEvent.click(screen.getByRole("button", { name: "Open find" }));
    const input = screen.getByRole("searchbox", { name: "Find on page" });
    fireEvent.change(input, { target: { value: "three matches" } });
    act(() => jest.advanceTimersByTime(100));
    await waitFor(() => expect(api.findInPage).toHaveBeenCalledTimes(1));
    const initialRequest = api.findInPage.mock.calls[0][0] as { sessionId: string };
    expect(api.findInPage.mock.calls[0][0]).toEqual(expect.objectContaining({ findNext: true }));

    act(() => resultsListener?.({
      sessionId: initialRequest.sessionId,
      activeMatchOrdinal: 3,
      matches: 3,
      finalUpdate: true,
    }));
    expect(screen.getByText("3 of 3")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Next match" }));
    expect(api.findInPage.mock.calls[1][0]).toEqual(expect.objectContaining({
      query: "three matches",
      forward: true,
      findNext: false,
    }));
    const nextRequest = api.findInPage.mock.calls[1][0] as { sessionId: string };
    act(() => resultsListener?.({
      sessionId: nextRequest.sessionId,
      activeMatchOrdinal: 1,
      matches: 3,
      finalUpdate: true,
    }));
    expect(screen.getByText("1 of 3")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Previous match" }));
    expect(api.findInPage.mock.calls[2][0]).toEqual(expect.objectContaining({
      query: "three matches",
      forward: false,
      findNext: false,
    }));
    const previousRequest = api.findInPage.mock.calls[2][0] as { sessionId: string };
    act(() => resultsListener?.({
      sessionId: previousRequest.sessionId,
      activeMatchOrdinal: 3,
      matches: 3,
      finalUpdate: true,
    }));
    expect(screen.getByText("3 of 3")).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "updated query" } });
    expect(api.stopFindInPage).toHaveBeenCalledWith(previousRequest.sessionId);
    act(() => jest.advanceTimersByTime(100));
    expect(api.findInPage).toHaveBeenCalledTimes(4);
    expect(api.findInPage.mock.calls[3][0]).toEqual(expect.objectContaining({
      query: "updated query",
      findNext: true,
    }));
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
