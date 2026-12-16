import { render, screen } from "@testing-library/react";
import Button from "./Button";

describe("UI Button mobile touch sizing", () => {
  it("keeps the desktop default height and adds a 44px mobile minimum", () => {
    render(<Button>Save</Button>);

    expect(screen.getByRole("button", { name: "Save" })).toHaveClass(
      "h-[32px]",
      "max-md:h-[44px]",
    );
  });
});
