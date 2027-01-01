import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Credit, { dismissCreditDraft, getUnlistedCreditDrafts } from "../Credit";
import { CreditDraftConflict, putCreditDoc } from "../../../utils/dbUtils";
import { ControllerInfoContext } from "../../../context/controllerInfo";
import { broadcastCreditsUpdate } from "../../../store/store";
import { getCreditsDocId } from "../../../types";
import { flushCreditsHistoryFromSavedRow } from "../../../utils/creditsHistoryFlush";

jest.mock("../../../store/store", () => ({
  __esModule: true,
  default: { getState: jest.fn(() => ({})) },
  broadcastCreditsUpdate: jest.fn(),
}));

jest.mock("../../../utils/dbUtils", () => ({
  CreditDraftConflict: class CreditDraftConflict extends Error {},
  putCreditDoc: jest.fn(),
}));

jest.mock("../../../utils/creditsHistoryFlush", () => ({
  flushCreditsHistoryFromLatestList: jest.fn().mockResolvedValue(undefined),
  flushCreditsHistoryFromSavedRow: jest.fn().mockResolvedValue(undefined),
}));

const mockDispatch = jest.fn();
let mockDatabase: { name: string; get: jest.Mock; put: jest.Mock };
let mockGlobalDb: PouchDB.Database | undefined;
jest.mock("../../../hooks", () => ({
  useDispatch: () => mockDispatch,
}));

jest.mock("../../../context/controllerInfo", () => ({
  ControllerInfoContext: React.createContext<unknown>(null),
  get globalDb() { return mockGlobalDb; },
}));

jest.mock("@gsap/react", () => ({ useGSAP: jest.fn() }));
jest.mock("gsap", () => ({
  __esModule: true,
  default: { timeline: () => ({ fromTo: jest.fn() }) },
}));

jest.mock("@dnd-kit/sortable", () => ({
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: jest.fn(),
    transform: null,
    transition: undefined,
  }),
}));
jest.mock("@dnd-kit/utilities", () => ({
  CSS: { Transform: { toString: () => undefined } },
}));

jest.mock("../../../components/Button/Button", () => ({
  __esModule: true,
  default: ({ onClick, children }: { onClick?: () => void; children?: React.ReactNode }) => (
    <button type="button" onClick={onClick}>{children}</button>
  ),
}));

jest.mock("../../../components/Input/Input", () => ({
  __esModule: true,
  default: ({
    value,
    onChange,
    onFocus,
    onBlur,
  }: {
    value: string;
    onChange: (v: string) => void;
    onFocus?: () => void;
    onBlur?: () => void;
  }) => (
    <input
      aria-label="Heading"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onFocus={onFocus}
      onBlur={onBlur}
    />
  ),
}));

jest.mock("../CreditHistoryTextArea", () => ({
  __esModule: true,
  default: ({
    value,
    onChange,
    onFieldFocus,
    onFieldBlur,
  }: {
    value: string;
    onChange: (v: string) => void;
    onFieldFocus?: () => void;
    onFieldBlur?: () => void;
  }) => (
    <textarea
      aria-label="Text"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onFocus={onFieldFocus}
      onBlur={onFieldBlur}
    />
  ),
}));

const baseProps = {
  id: "credit-1",
  outlineId: "outline-1",
  initialList: [],
  onSelectCredit: jest.fn(),
  selectedCreditId: "",
  historyLines: [],
};

const renderCredit = (overrides: Partial<React.ComponentProps<typeof Credit>> = {}) =>
  render(<Credit {...baseProps} heading="Band" text="Original" {...overrides} />, {
    wrapper: ({ children }) => (
      <ControllerInfoContext.Provider value={{ db: mockDatabase } as never}>
        {children}
      </ControllerInfoContext.Provider>
    ),
  });

describe("Credit row sync guards", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDatabase = {
      name: `editing-church-${Date.now()}-${Math.random()}`,
      get: jest.fn(),
      put: jest.fn(),
    };
    mockGlobalDb = mockDatabase as unknown as PouchDB.Database;
    jest.mocked(putCreditDoc).mockImplementation(async (_db, _outlineId, patch, options) => {
      options?.onWritten?.();
      return {
        _id: "credits-outline-1-credit-credit-1",
        outlineId: "outline-1",
        heading: "Band",
        text: "Original",
        hidden: false,
        updatedAt: "2026-08-18T10:00:05.000Z",
        ...patch,
      };
    });
  });

  it("does not overwrite text the operator is typing when a sync update arrives", async () => {
    const user = userEvent.setup();
    const { rerender } = renderCredit();

    const textField = screen.getByLabelText("Text");
    await user.click(textField);
    await user.type(textField, "!");

    // A remote revision lands mid-edit (replication, broadcast, or reconnect pull).
    rerender(
      <Credit {...baseProps} heading="Band" text="Stale from another surface" />,
    );

    expect(screen.getByLabelText("Text")).toHaveValue("Original!");
  });

  it("does not overwrite a focused field even before the operator types", async () => {
    const user = userEvent.setup();
    const { rerender } = renderCredit();

    await user.click(screen.getByLabelText("Text"));
    rerender(<Credit {...baseProps} heading="Band" text="Arrived while focused" />);

    expect(screen.getByLabelText("Text")).toHaveValue("Original");
  });

  it("adopts held-back values on blur when nothing was typed, without saving over them", async () => {
    const user = userEvent.setup();
    const { rerender } = renderCredit();

    await user.click(screen.getByLabelText("Text"));
    rerender(<Credit {...baseProps} heading="Band" text="Edit from another operator" />);
    await user.tab();

    await waitFor(() =>
      expect(screen.getByLabelText("Text")).toHaveValue("Edit from another operator"),
    );
    expect(putCreditDoc).not.toHaveBeenCalled();
  });

  it("applies remote updates to an idle row", () => {
    const { rerender } = renderCredit();

    rerender(<Credit {...baseProps} heading="Band" text="Updated remotely" />);

    expect(screen.getByLabelText("Text")).toHaveValue("Updated remotely");
  });

  it("adopts values when a different credit takes over the row", async () => {
    const user = userEvent.setup();
    const { rerender } = renderCredit();

    const textField = screen.getByLabelText("Text");
    await user.click(textField);
    await user.type(textField, "!");

    rerender(
      <Credit {...baseProps} id="credit-2" heading="Praise Team" text="Different credit" />,
    );

    expect(screen.getByLabelText("Text")).toHaveValue("Different credit");
  });

  it("saves typed text on blur", async () => {
    const user = userEvent.setup();
    renderCredit();

    const textField = screen.getByLabelText("Text");
    await user.clear(textField);
    await user.type(textField, "Typed by operator");
    await user.tab();

    await waitFor(() => expect(putCreditDoc).toHaveBeenCalled());
    const [, , payload] = (putCreditDoc as jest.Mock).mock.calls.at(-1);
    expect(payload).toMatchObject({ id: "credit-1", text: "Typed by operator" });
    await waitFor(() => expect(flushCreditsHistoryFromSavedRow).toHaveBeenCalledWith(
      mockDispatch,
      expect.any(Function),
      mockDatabase,
      "outline-1",
      expect.objectContaining({ outlineId: "outline-1", text: "Typed by operator" }),
      expect.any(Function),
    ));
  });

  it("autosaves through multiple pauses without history, then records only the completed name", async () => {
    jest.useFakeTimers();
    try {
      renderCredit();
      const field = screen.getByLabelText("Text");
      fireEvent.focus(field);
      fireEvent.change(field, { target: { value: "Alex" } });
      await act(async () => {
        jest.advanceTimersByTime(201);
        await Promise.resolve();
      });

      expect(putCreditDoc).toHaveBeenCalledTimes(1);
      expect(flushCreditsHistoryFromSavedRow).not.toHaveBeenCalled();

      fireEvent.change(field, { target: { value: "Alex Morgan" } });
      await act(async () => {
        jest.advanceTimersByTime(201);
        await Promise.resolve();
      });

      expect(putCreditDoc).toHaveBeenCalledTimes(2);
      expect(flushCreditsHistoryFromSavedRow).not.toHaveBeenCalled();
      fireEvent.blur(field);

      expect(putCreditDoc).toHaveBeenCalledTimes(2);
      expect(flushCreditsHistoryFromSavedRow).toHaveBeenCalledTimes(1);
      expect(flushCreditsHistoryFromSavedRow).toHaveBeenCalledWith(
        mockDispatch,
        expect.any(Function),
        mockDatabase,
        "outline-1",
        expect.objectContaining({ text: "Alex Morgan" }),
        expect.any(Function),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it("waits for the in-flight credit save when the edited field blurs", async () => {
    let completeSave!: () => void;
    jest.mocked(putCreditDoc).mockImplementation((_db, _outlineId, patch, options) =>
      new Promise((resolve) => {
        completeSave = () => {
          options?.onWritten?.();
          resolve({
            _id: "credits-outline-1-credit-credit-1",
            outlineId: "outline-1",
            heading: "Band",
            text: "Completed name",
            hidden: false,
            ...patch,
          });
        };
      }),
    );
    renderCredit();
    const field = screen.getByLabelText("Text");
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "Completed name" } });
    fireEvent.blur(field);

    expect(putCreditDoc).toHaveBeenCalledTimes(1);
    expect(flushCreditsHistoryFromSavedRow).not.toHaveBeenCalled();
    await act(async () => {
      completeSave();
      await Promise.resolve();
    });

    expect(flushCreditsHistoryFromSavedRow).toHaveBeenCalledWith(
      mockDispatch,
      expect.any(Function),
      mockDatabase,
      "outline-1",
      expect.objectContaining({ text: "Completed name" }),
      expect.any(Function),
    );
  });

  it("does not append an older in-flight draft after a newer edit completes", async () => {
    const completes: Array<() => void> = [];
    jest.mocked(putCreditDoc).mockImplementation((_db, _outlineId, patch, options) =>
      new Promise((resolve) => {
        completes.push(() => {
          options?.onWritten?.();
          resolve({
            _id: "credits-outline-1-credit-credit-1",
            outlineId: "outline-1",
            heading: "Band",
            text: "",
            hidden: false,
            ...patch,
          });
        });
      }),
    );
    renderCredit();
    const field = screen.getByLabelText("Text");
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "Alex" } });
    fireEvent.blur(field);
    expect(completes).toHaveLength(1);

    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "Alex Morgan" } });
    fireEvent.blur(field);
    expect(flushCreditsHistoryFromSavedRow).not.toHaveBeenCalled();

    await act(async () => {
      completes[0]();
      await Promise.resolve();
    });
    expect(completes).toHaveLength(2);
    expect(flushCreditsHistoryFromSavedRow).not.toHaveBeenCalled();

    await act(async () => {
      completes[1]();
      await Promise.resolve();
    });
    expect(flushCreditsHistoryFromSavedRow).toHaveBeenCalledTimes(1);
    expect(flushCreditsHistoryFromSavedRow).toHaveBeenCalledWith(
      mockDispatch,
      expect.any(Function),
      mockDatabase,
      "outline-1",
      expect.objectContaining({ text: "Alex Morgan" }),
      expect.any(Function),
    );
  });

  it("does not write or collect history when an unchanged field loses focus", () => {
    renderCredit();
    const field = screen.getByLabelText("Text");
    fireEvent.focus(field);
    fireEvent.blur(field);

    expect(putCreditDoc).not.toHaveBeenCalled();
    expect(flushCreditsHistoryFromSavedRow).not.toHaveBeenCalled();
  });

  it("does not create suggestions from a visibility-only save", async () => {
    jest.useFakeTimers();
    try {
      renderCredit();
      fireEvent.click(screen.getAllByRole("button")[1]);
      await act(async () => {
        jest.advanceTimersByTime(201);
        await Promise.resolve();
      });

      expect(putCreditDoc).toHaveBeenCalledWith(
        mockDatabase,
        "outline-1",
        { id: "credit-1", hidden: true },
        expect.any(Object),
      );
      expect(flushCreditsHistoryFromSavedRow).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("keeps read-only changes from committing an in-progress edit", async () => {
    jest.useFakeTimers();
    try {
      const view = renderCredit();
      const field = screen.getByLabelText("Text");
      fireEvent.focus(field);
      fireEvent.change(field, { target: { value: "Not saved" } });
      view.rerender(
        <Credit {...baseProps} heading="Band" text="Original" readOnly />,
      );
      await act(async () => {
        jest.advanceTimersByTime(201);
        await Promise.resolve();
      });
      fireEvent.blur(field);

      expect(putCreditDoc).not.toHaveBeenCalled();
      expect(flushCreditsHistoryFromSavedRow).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("flushes a committed credit edit when navigation unmounts the row during save", async () => {
    const user = userEvent.setup();
    let releaseSave!: (row: ReturnType<typeof savedCredit>) => void;
    let markWritten!: () => void;
    const savedCredit = () => ({
      _id: "credits-outline-1-credit-credit-1",
      outlineId: "outline-1",
      id: "credit-1",
      heading: "Band",
      text: "Saved singers",
      hidden: false,
    });
    jest.mocked(putCreditDoc).mockImplementation((_db, _outlineId, _patch, options) => new Promise((resolve) => {
      markWritten = options?.onWritten ?? (() => undefined);
      releaseSave = resolve;
    }));
    const view = renderCredit();
    await user.clear(screen.getByLabelText("Text"));
    await user.type(screen.getByLabelText("Text"), "Saved singers");
    view.unmount();
    await waitFor(() => expect(releaseSave).toBeDefined());

    await act(async () => {
      markWritten();
      releaseSave(savedCredit());
      await Promise.resolve();
    });

    await waitFor(() => expect(flushCreditsHistoryFromSavedRow).toHaveBeenCalledWith(
      mockDispatch,
      expect.any(Function),
      mockDatabase,
      "outline-1",
      expect.objectContaining({ heading: "Band", text: "Saved singers" }),
      expect.any(Function),
    ));
  });

  it("does not add history after a failed save and retries only the finalized value", async () => {
    const user = userEvent.setup();
    jest.mocked(putCreditDoc).mockRejectedValueOnce(new Error("temporary Pouch failure"));
    renderCredit();
    await user.clear(screen.getByLabelText("Text"));
    await user.type(screen.getByLabelText("Text"), "Unsaved singers");
    await user.tab();

    await screen.findByText("Could not save this credit. Your edit is still here.");
    expect(putCreditDoc).toHaveBeenCalledTimes(1);
    expect(flushCreditsHistoryFromSavedRow).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(flushCreditsHistoryFromSavedRow).toHaveBeenCalledWith(
      mockDispatch,
      expect.any(Function),
      mockDatabase,
      "outline-1",
      expect.objectContaining({ text: "Unsaved singers" }),
      expect.any(Function),
    ));
    expect(putCreditDoc).toHaveBeenCalledTimes(2);
  });

  it("saves a concurrent heading edit without writing its stale text draft", async () => {
    const user = userEvent.setup();
    const { rerender } = renderCredit();

    const headingField = screen.getByLabelText("Heading");
    await user.clear(headingField);
    await user.type(headingField, "Updated heading");

    // Generate Credits updates the record while the heading draft is still active.
    rerender(<Credit {...baseProps} heading="Band" text="Generated participant" />);
    await user.tab();

    await waitFor(() => expect(putCreditDoc).toHaveBeenCalled());
    const [, , payload] = (putCreditDoc as jest.Mock).mock.calls.at(-1);
    expect(payload).toEqual({ id: "credit-1", heading: "Updated heading" });
  });

  it("keeps an incompatible draft and retries only after the operator confirms it", async () => {
    const user = userEvent.setup();
    jest.mocked(putCreditDoc).mockRejectedValueOnce(new CreditDraftConflict());
    renderCredit();
    const field = screen.getByLabelText("Text");
    await user.type(field, "!");
    await user.tab();
    const retry = await screen.findByRole("button", { name: "Save my edit" });
    expect(field).toHaveValue("Original!");
    expect(putCreditDoc).toHaveBeenCalledTimes(1);
    await user.click(retry);
    expect(putCreditDoc).toHaveBeenLastCalledWith(
      mockDatabase, "outline-1", { id: "credit-1", text: "Original!" },
      expect.objectContaining({ baseline: undefined }),
    );
  });

  it("keeps the draft available to copy after the winning index removes the row", async () => {
    const user = userEvent.setup();
    jest.mocked(putCreditDoc).mockResolvedValue(null);
    const view = renderCredit();
    await user.type(screen.getByLabelText("Text"), " draft");
    await act(async () => view.unmount());
    expect(getUnlistedCreditDrafts(mockGlobalDb, baseProps.outlineId, [])).toEqual([
      expect.objectContaining({ id: baseProps.id, text: "Original draft" }),
    ]);
    dismissCreditDraft(mockGlobalDb, baseProps.outlineId, baseProps.id);
  });

  it("broadcasts a committed same-db delete after unmount but suppresses its late component commit", async () => {
    const db = {
      name: "church-A",
      get: jest.fn().mockResolvedValue({
        _id: "credits-outline-1",
        _rev: "1-current",
        creditIds: ["credit-1"],
      }),
      put: jest.fn().mockResolvedValue({ rev: "2-saved" }),
    };
    mockGlobalDb = db as unknown as PouchDB.Database;
    const view = render(
      <ControllerInfoContext.Provider value={{ db } as never}>
        <Credit {...baseProps} heading="Band" text="Original" />
      </ControllerInfoContext.Provider>,
    );

    fireEvent.click(screen.getAllByRole("button").at(-1)!);
    view.unmount();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)); });

    expect(db.get).toHaveBeenCalledWith(getCreditsDocId("outline-1"));
    expect(db.put).toHaveBeenCalledWith(expect.objectContaining({ creditIds: [] }));
    expect(mockDispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "credits/removeSavedCredit" }));
    expect(broadcastCreditsUpdate).toHaveBeenCalledWith([expect.objectContaining({ creditIds: [] })]);
  });
});
