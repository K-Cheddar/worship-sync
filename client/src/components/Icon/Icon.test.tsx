import { render } from "@testing-library/react";
import { Check } from "lucide-react";
import Icon from "./Icon";

describe("Icon responsive sizing", () => {
  it("keeps requested compact dimensions on narrow screens", () => {
    const { container } = render(<Icon svg={Check} size="sm" />);
    // eslint-disable-next-line testing-library/no-container, testing-library/no-node-access
    const icon = container.querySelector("svg");

    expect(icon).toHaveClass("size-[16px]", "shrink-0");
    expect(icon).not.toHaveClass("max-md:min-h-6", "max-md:min-w-6");
  });

  it("keeps an explicit responsive size while preventing flex shrink", () => {
    const { container } = render(<Icon svg={Check} size="sm" mobileSize="lg" />);
    // eslint-disable-next-line testing-library/no-container, testing-library/no-node-access
    const icon = container.querySelector("svg");

    expect(icon).toHaveClass("size-[16px]", "max-md:size-[24px]", "shrink-0");
  });
});
