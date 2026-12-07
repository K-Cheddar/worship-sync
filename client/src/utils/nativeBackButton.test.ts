import { dispatchNativeBackAsEscape } from "./nativeBackButton";

describe("dispatchNativeBackAsEscape", () => {
  it("dispatches one bubbling Escape event from the focused element", () => {
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    const handler = jest.fn((event: KeyboardEvent) => event.preventDefault());
    input.addEventListener("keydown", handler);

    const event = dispatchNativeBackAsEscape();

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0][0]).toMatchObject({ key: "Escape", bubbles: true });
    expect(event.defaultPrevented).toBe(true);
    input.remove();
  });
});
