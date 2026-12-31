import { render, screen } from "@testing-library/react";
import { Check } from "lucide-react";
import Button from "./Button";

describe("Button mobile touch sizing", () => {
  it("gives ordinary buttons a 44px mobile touch target", () => {
    render(<Button>Save</Button>);

    expect(screen.getByRole("button", { name: "Save" })).toHaveClass(
      "min-h-[32px]",
      "min-w-[32px]",
      "max-md:min-h-[44px]",
      "max-md:min-w-[44px]",
    );
  });

  it("provides a named prominent desktop size while keeping the mobile target", () => {
    render(<Button controlSize="prominent">Continue</Button>);

    expect(screen.getByRole("button", { name: "Continue" })).toHaveClass(
      "min-h-[44px]",
      "max-md:min-h-[44px]",
    );
  });

  it("supports an explicit 32px compact control on narrow screens", () => {
    render(<Button controlSize="compact">Compact Bible control</Button>);

    expect(
      screen.getByRole("button", { name: "Compact Bible control" }),
    ).toHaveClass("min-h-[32px]", "max-md:min-h-[32px]", "max-md:min-w-[32px]");
  });

  it("preserves text-link and explicit compact sizing", () => {
    render(
      <>
        <Button variant="textLink">Help</Button>
        <Button className="max-md:min-h-0">Compact</Button>
      </>,
    );

    expect(screen.getByRole("button", { name: "Help" })).toHaveClass(
      "max-md:min-h-0",
    );
    expect(screen.getByRole("button", { name: "Help" })).not.toHaveClass(
      "max-md:min-h-[44px]",
    );
    expect(screen.getByRole("button", { name: "Compact" })).toHaveClass(
      "max-md:min-h-0",
    );
  });

  it("uses a compact default icon and preserves explicit icon sizes", () => {
    const { container } = render(
      <>
        <Button svg={Check}>Default</Button>
        <Button svg={Check} iconSize="lg">Explicit</Button>
      </>,
    );

    // eslint-disable-next-line testing-library/no-container, testing-library/no-node-access
    const icons = container.querySelectorAll("svg");
    expect(icons[0]).toHaveClass("size-[16px]", "shrink-0");
    expect(icons[0]).not.toHaveClass("max-md:size-8", "max-md:min-w-6");
    expect(icons[1]).toHaveClass("size-[24px]", "shrink-0");
  });
});

describe("Button text wrapping", () => {
  it("keeps default buttons on one line and allows wrapping when requested", () => {
    render(
      <>
        <Button>Toolbar action</Button>
        <Button wrap>Long outline item name</Button>
      </>,
    );

    expect(screen.getByRole("button", { name: "Toolbar action" })).toHaveClass(
      "whitespace-nowrap",
    );
    expect(
      screen.getByRole("button", { name: "Long outline item name" }),
    ).toHaveClass("text-wrap", "whitespace-normal", "break-words");
    expect(
      screen.getByRole("button", { name: "Long outline item name" }),
    ).not.toHaveClass("whitespace-nowrap");
  });
});
