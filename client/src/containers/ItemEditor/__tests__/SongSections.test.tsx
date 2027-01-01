import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SongOrder } from "../../../types";
import SongSections from "../SongSections";

const initialOrder: SongOrder[] = [
  { id: "verse", name: "Verse 1" },
  { id: "chorus-one", name: "Chorus" },
  { id: "chorus-two", name: "Chorus" },
  { id: "bridge", name: "Bridge" },
];

const SongSectionsHarness = () => {
  const [songOrder, setSongOrder] = useState(initialOrder);
  const [selectedIndex, setSelectedIndex] = useState(0);

  return (
    <>
      <output data-testid="row-order">
        {songOrder.map(({ id }) => id).join(",")}
      </output>
      <SongSections
        songOrder={songOrder}
        setSongOrder={setSongOrder}
        currentSections={[
          { value: "Verse 1", label: "Verse 1" },
          { value: "Chorus", label: "Chorus" },
          { value: "Bridge", label: "Bridge" },
        ]}
        selectedIndex={selectedIndex}
        onSelectedIndexChange={setSelectedIndex}
      />
    </>
  );
};

describe("SongSections sortable rows", () => {
  afterEach(() => jest.restoreAllMocks());

  it("keeps repeated occurrences distinct and removes only the requested occurrence", async () => {
    const user = userEvent.setup();
    render(<SongSectionsHarness />);

    expect(screen.queryByText(/occurrence \d+/)).not.toBeInTheDocument();
    const verseRow = screen.getByRole("button", {
      name: "Reorder Verse 1, occurrence 1",
    });
    await user.click(verseRow);

    const removeSecondChorus = screen.getByRole("button", {
      name: "Remove Chorus, occurrence 2 from song order",
    });
    fireEvent.mouseDown(removeSecondChorus, { button: 0, clientX: 50, clientY: 50 });
    fireEvent.mouseMove(document, { buttons: 1, clientX: 50, clientY: 90 });
    fireEvent.mouseUp(document, { button: 0, clientX: 50, clientY: 90 });
    await user.click(removeSecondChorus);

    expect(screen.getByTestId("row-order")).toHaveTextContent(
      "verse,chorus-one,bridge",
    );
    expect(
      screen.getByRole("button", { name: "Reorder Verse 1, occurrence 1" }),
    ).toHaveAttribute("aria-current", "step");
    expect(
      screen.queryByRole("button", {
        name: "Remove Chorus, occurrence 2 from song order",
      }),
    ).not.toBeInTheDocument();
  });

  it("supports keyboard sorting through the row's accessible sortable control", async () => {
    const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
    jest.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function mockRect(this: HTMLElement) {
      if (this.id === "song-sections-list") {
        return {
          x: 0, y: 0, top: 0, left: 0, right: 240, bottom: 300,
          width: 240, height: 300, toJSON: () => ({}),
        } as DOMRect;
      }
      const rowIndexMatch = /^song-section-(\d+)$/.exec(this.id);
      if (!rowIndexMatch) return originalGetBoundingClientRect.call(this);
      const rowIndex = Number(rowIndexMatch[1]);
      const top = rowIndex * 50;
      return {
        x: 0,
        y: top,
        top,
        left: 0,
        right: 220,
        bottom: top + 40,
        width: 220,
        height: 40,
        toJSON: () => ({}),
      } as DOMRect;
    });
    render(<SongSectionsHarness />);

    const chorusRow = screen.getByRole("button", {
      name: "Reorder Chorus, occurrence 2",
    });
    expect(chorusRow).toHaveAttribute("aria-roledescription", "sortable");
    expect(chorusRow).toHaveAttribute("tabindex", "0");
    expect(chorusRow).toHaveClass("touch-pan-y");

    chorusRow.focus();
    fireEvent.keyDown(chorusRow, { key: " ", code: "Space", keyCode: 32 });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    fireEvent.keyDown(document, { key: "ArrowDown", code: "ArrowDown", keyCode: 40 });
    fireEvent.keyDown(document, { key: " ", code: "Space", keyCode: 32 });

    expect(screen.getByTestId("row-order")).toHaveTextContent(
      "verse,chorus-one,bridge,chorus-two",
    );
    expect(
      screen.getByRole("button", { name: "Reorder Verse 1, occurrence 1" }),
    ).toHaveAttribute("aria-current", "step");
  });
});
