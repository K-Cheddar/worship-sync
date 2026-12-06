import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { DisplayOutputDirectory, getDisplayOutputLinks } from "./DisplayOutputDirectory";

const outputs = [{ id: "out_sanctuary", type: "projector" as const, name: "Sanctuary", order: 0 }];

describe("shared display output directory", () => {
  it("respects path availability and keeps both fullscreen and browser source actions", () => {
    expect(getDisplayOutputLinks(outputs, "fullscreen", (path) => path === "/projector?output=out_sanctuary")).toHaveLength(1);
    expect(getDisplayOutputLinks(outputs, "browser-source", () => false)).toEqual([]);

    render(
      <MemoryRouter>
        <DisplayOutputDirectory outputs={outputs} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "Open Sanctuary fullscreen link" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Sanctuary browser source link" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy Sanctuary browser source link" })).toBeInTheDocument();
  });

  it("copies the browser source URL and reports the result accessibly", async () => {
    const user = userEvent.setup();
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    try {
      render(
        <MemoryRouter>
          <DisplayOutputDirectory outputs={outputs} />
        </MemoryRouter>,
      );
      await user.click(screen.getByRole("button", { name: "Copy Sanctuary browser source link" }));
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining("#/projector-full?output=out_sanctuary"));
      expect(await screen.findByRole("status")).toHaveTextContent("Link copied for Sanctuary browser source.");
    } finally {
      if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });
});
