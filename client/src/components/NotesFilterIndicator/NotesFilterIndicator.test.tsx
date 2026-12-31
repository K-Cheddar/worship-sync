import { fireEvent, render, screen } from "@testing-library/react";
import NotesFilterIndicator from "./NotesFilterIndicator";

describe("NotesFilterIndicator", () => {
  it("opens the Notes controls and clears the filter through separate actions", () => {
    const onOpen = jest.fn();
    const onClear = jest.fn();
    render(
      <NotesFilterIndicator
        label="Notes: Media"
        description="Notes filtered by Media Team"
        onOpen={onOpen}
        onClear={onClear}
      />,
    );

    fireEvent.click(screen.getByRole("button", {
      name: "Open Notes filters: Notes filtered by Media Team",
    }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onClear).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", {
      name: "Clear Notes filter: Notes filtered by Media Team",
    }));
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("shows hidden state in its accessible label and retains the full role name as a tooltip", () => {
    render(
      <NotesFilterIndicator
        label="Notes hidden"
        description="Notes hidden"
        hidden
        onOpen={jest.fn()}
        onClear={jest.fn()}
      />,
    );

    expect(screen.getByRole("group", { name: "Active Notes filter: Notes hidden" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Notes filters: Notes hidden" })).toHaveAttribute("title", "Notes hidden");
    expect(screen.getByRole("button", { name: "Clear Notes filter: Notes hidden" })).toHaveAttribute("title", "Show all notes");
  });
});
