import { render, screen } from "@testing-library/react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "./Select";

describe("Select mobile touch sizing", () => {
  it.each(["default", "sm"] as const)("keeps the %s control within the shared density and touch sizing", (size) => {
    render(
      <Select>
        <SelectTrigger size={size} aria-label="Choose an option">
          Choose
        </SelectTrigger>
      </Select>,
    );

    const trigger = screen.getByRole("combobox", { name: "Choose an option" });
    expect(trigger).toHaveClass("h-auto", "min-h-[32px]", "max-md:min-h-[44px]");
  });

  it("gives menu options a mobile minimum without changing desktop padding", () => {
    render(
      <Select open>
        <SelectTrigger aria-label="Choose an option">Choose</SelectTrigger>
        <SelectContent>
          <SelectItem value="one">One</SelectItem>
        </SelectContent>
      </Select>,
    );

    expect(screen.getByRole("option", { name: "One" })).toHaveClass(
      "py-1.5",
      "min-h-[32px]",
      "max-md:min-h-[44px]",
    );
  });
});
