import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import RangeSelector from "./RangeSelector";
import type { RangePreset } from "../rangeSelection";

const renderFilter = (onPresetChange = jest.fn()) => render(
  <RangeSelector
    preset="upcoming"
    range={{ start: "2026-09-29", end: "2026-10-31" }}
    onPresetChange={onPresetChange}
    onCustomRangeChange={jest.fn()}
    onNavigate={jest.fn()}
    labelLayout="inline"
  />,
);

const dropdownOptions = () => within(screen.getByTestId("range-preset-dropdown-options"));
const widePresetButtons = () => within(screen.getByTestId("range-preset-buttons"));

describe("RangeSelector", () => {
  afterEach(cleanup);

  it("provides container-responsive preset buttons and an accessible narrow-container dropdown", async () => {
    const user = userEvent.setup();
    renderFilter();

    expect(screen.getByTestId("range-selector")).toHaveClass("flex-1");
    expect(screen.getByTestId("range-preset-buttons")).toHaveClass("flex-nowrap");
    expect(screen.getByRole("button", { name: "Range preset: Upcoming" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous period" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next period" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Range preset: Upcoming" }));
    expect(dropdownOptions().getByRole("button", { name: "Upcoming" })).toBeInTheDocument();
  });

  it("changes a preset from the narrow-container dropdown and closes it", async () => {
    const user = userEvent.setup();
    const onPresetChange = jest.fn();
    renderFilter(onPresetChange);

    await user.click(screen.getByRole("button", { name: "Range preset: Upcoming" }));
    await user.click(dropdownOptions().getByRole("button", { name: "This month" }));

    expect(onPresetChange).toHaveBeenCalledWith("thisMonth");
    expect(screen.getByRole("button", { name: "Range preset: Upcoming" })).toBeInTheDocument();
  });

  it("keeps a custom range field between its navigation buttons", async () => {
    const user = userEvent.setup();
    const ControlledFilter = () => {
      const [preset, setPreset] = useState<RangePreset>("upcoming");
      const [range, setRange] = useState({ start: "2026-09-29", end: "2026-10-31" });
      return (
        <RangeSelector
          preset={preset}
          range={range}
          onPresetChange={setPreset}
          onCustomRangeChange={({ startDate, endDate }) => setRange({ start: startDate, end: endDate })}
          onNavigate={() => {
            setPreset("custom");
            setRange({ start: "2026-09-01", end: "2026-09-30" });
          }}
        />
      );
    };
    render(<ControlledFilter />);

    await user.click(screen.getByRole("button", { name: "Range preset: Upcoming" }));
    await user.click(dropdownOptions().getByRole("button", { name: "Custom" }));
    const customRangeInput = screen.getByRole("textbox", { name: "Custom date range" });
    expect(screen.getAllByRole("textbox", { name: "Custom date range" })).toHaveLength(1);
    expect(customRangeInput).toHaveValue("09/29/2026 \u2013 10/31/2026");
    expect(screen.getByRole("button", { name: "Range preset: Custom" })).toBeInTheDocument();

    await user.click(customRangeInput);
    expect(await screen.findByRole("grid")).toBeInTheDocument();
  });

  it("keeps shifted pages custom and supports selecting Upcoming again", async () => {
    const user = userEvent.setup();
    const ControlledFilter = () => {
      const [preset, setPreset] = useState<RangePreset>("upcoming");
      const [range, setRange] = useState({ start: "2026-10-01", end: "2026-10-31" });
      return (
        <RangeSelector
          preset={preset}
          range={range}
          onPresetChange={(nextPreset) => {
            setPreset(nextPreset);
            if (nextPreset === "upcoming") setRange({ start: "2026-12-01", end: "2026-12-31" });
          }}
          onCustomRangeChange={jest.fn()}
          onNavigate={() => {
            setPreset("custom");
            setRange({ start: "2026-09-01", end: "2026-09-30" });
          }}
        />
      );
    };
    render(<ControlledFilter />);

    expect(widePresetButtons().getByRole("button", { name: "Upcoming" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Previous period" }));
    expect(widePresetButtons().getByRole("button", { name: "Custom" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("textbox", { name: "Custom date range" })).toHaveValue("09/01/2026 \u2013 09/30/2026");
    await user.click(widePresetButtons().getByRole("button", { name: "Upcoming" }));
    expect(screen.getByText("Dec 1, 2026 \u2013 Dec 31, 2026")).toBeInTheDocument();
  });

  it("keeps navigation and preset choices disabled during pending actions", () => {
    render(
      <RangeSelector
        preset="thisMonth"
        range={{ start: "2026-09-01", end: "2026-09-30" }}
        onPresetChange={jest.fn()}
        onCustomRangeChange={jest.fn()}
        onNavigate={jest.fn()}
        disabled
      />,
    );

    expect(screen.getByRole("button", { name: "Range preset: This month" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Previous period" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next period" })).toBeDisabled();
  });
});
