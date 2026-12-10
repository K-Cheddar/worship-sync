import { act, render, screen } from "@testing-library/react";
import AnimateCollapse, {
  ANIMATE_COLLAPSE_DURATION_MS,
} from "./AnimateCollapse";

describe("AnimateCollapse", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("animates a kept-mounted panel and hides its content after closing", () => {
    jest.useFakeTimers();
    const { rerender } = render(
      <AnimateCollapse open hideContentAfterClose>
        <button type="button">Controls</button>
      </AnimateCollapse>,
    );
    const control = screen.getByText("Controls");

    expect(control).toBeVisible();

    rerender(
      <AnimateCollapse open={false} hideContentAfterClose>
        <button type="button">Controls</button>
      </AnimateCollapse>,
    );

    expect(control).toBeVisible();

    act(() => {
      jest.advanceTimersByTime(ANIMATE_COLLAPSE_DURATION_MS);
    });
    expect(control).not.toBeVisible();

    rerender(
      <AnimateCollapse open hideContentAfterClose>
        <button type="button">Controls</button>
      </AnimateCollapse>,
    );
    expect(control).toBeVisible();
  });
});
