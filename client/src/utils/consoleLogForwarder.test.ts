import { initConsoleLogForwarder } from "./consoleLogForwarder";
import * as environment from "./environment";

describe("console log forwarder", () => {
  it("does not forward native console messages", () => {
    const originalWarn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const originalError = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const originalFetch = global.fetch;
    global.fetch = jest.fn() as jest.Mock;
    jest.spyOn(environment, "isCapacitorNative").mockReturnValue(true);

    try {
      initConsoleLogForwarder();
      console.error("Authorization: Bearer test-secret");

      expect(originalWarn).not.toHaveBeenCalled();
      expect(originalError).toHaveBeenCalled();
      expect(global.fetch).not.toHaveBeenCalled();
    } finally {
      global.fetch = originalFetch;
      jest.restoreAllMocks();
    }
  });
});
