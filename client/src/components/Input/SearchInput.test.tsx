import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SearchInput from "./SearchInput";

const ControlledSearch = ({
  initialValue = "Jordan",
  disabled = false,
  readOnly = false,
  type,
}: {
  initialValue?: string;
  disabled?: boolean;
  readOnly?: boolean;
  type?: "search" | "text";
}) => {
  const [value, setValue] = useState(initialValue);
  const [teamFilter] = useState("Production");

  return (
    <>
      <SearchInput
        label="Search members"
        value={value}
        onChange={setValue}
        disabled={disabled}
        readOnly={readOnly}
        type={type}
      />
      <output aria-label="Results">{value ? `Matches for ${value}` : "All members"}</output>
      <output aria-label="Team filter">{teamFilter}</output>
    </>
  );
};

describe("SearchInput", () => {
  it("shows the clear button only for a nonempty value and clears controlled results", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<ControlledSearch key="empty" initialValue="" />);

    expect(screen.queryByRole("button", { name: "Clear search" })).not.toBeInTheDocument();
    rerender(<ControlledSearch key="filled" />);
    expect(screen.getByRole("button", { name: "Clear search" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear search" }));

    expect(screen.getByLabelText("Search members:")).toHaveValue("");
    expect(screen.getByLabelText("Results")).toHaveTextContent("All members");
    expect(screen.queryByRole("button", { name: "Clear search" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Team filter")).toHaveTextContent("Production");
  });

  it("supports keyboard activation and returns focus to the search field", async () => {
    const user = userEvent.setup();
    render(<ControlledSearch />);

    await user.tab();
    expect(screen.getByLabelText("Search members:")).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Clear search" })).toHaveFocus();
    await user.keyboard("{Enter}");

    expect(screen.getByLabelText("Search members:")).toHaveFocus();
    expect(screen.getByLabelText("Search members:")).toHaveValue("");
  });

  it.each([
    ["disabled", { disabled: true }],
    ["read-only", { readOnly: true }],
  ])("does not allow clearing a %s search", async (_state, props) => {
    const user = userEvent.setup();
    render(<ControlledSearch {...props} />);

    const clearButton = screen.getByRole("button", { name: "Clear search" });
    expect(clearButton).toBeDisabled();
    await user.click(clearButton);
    expect(screen.getByLabelText("Search members:")).toHaveValue("Jordan");
  });

  it("uses a text input for search fields to avoid a second native clear button", () => {
    render(<ControlledSearch type="search" />);

    expect(screen.getByLabelText("Search members:")).toHaveAttribute("type", "text");
  });

  it("reserves room for the 44px clear target and an optional trailing action", () => {
    const onChange = jest.fn();
    const { rerender } = render(
      <SearchInput label="Search members" value="Jordan" onChange={onChange} />,
    );

    expect(screen.getByLabelText("Search members:")).toHaveClass("pr-[50px]", "!pr-[50px]");

    rerender(
      <SearchInput
        label="Search members"
        value="Jordan"
        onChange={onChange}
        endAdornment={<button type="button" aria-label="Search members">Search</button>}
      />,
    );

    expect(screen.getByLabelText("Search members:")).toHaveClass("pr-[80px]", "!pr-[80px]");
  });

  it("sizes the compact field and clear action together", () => {
    render(
      <SearchInput
        label="Bible reference"
        value="John 3:16"
        density="compact"
        onChange={jest.fn()}
      />,
    );

    expect(screen.getByLabelText("Bible reference:")).toHaveClass(
      "h-[32px]",
      "max-md:min-h-[32px]",
      "pr-[42px]",
      "!pr-[42px]",
    );
    expect(screen.getByRole("button", { name: "Clear search" })).toHaveClass(
      "size-[32px]",
      "min-h-[32px]",
      "min-w-[32px]",
    );
  });
});
