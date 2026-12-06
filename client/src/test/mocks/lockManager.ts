type LockRequest = {
  name: string;
  mode: "shared" | "exclusive";
  callback: (lock: Lock | null) => unknown;
  signal?: AbortSignal;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  removeAbort?: () => void;
};

/** Small Web Locks implementation for tests that need real shared/exclusive ordering. */
export class TestLockManager {
  private active = new Map<string, { mode: "shared" | "exclusive"; count: number }>();
  private queue: LockRequest[] = [];

  request = (
    name: string,
    options: LockOptions,
    callback: (lock: Lock | null) => unknown,
  ) =>
    new Promise((resolve, reject) => {
      const request: LockRequest = {
        name,
        mode: options.mode ?? "exclusive",
        callback,
        signal: options.signal,
        resolve,
        reject,
      };
      if (request.signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      if (request.signal) {
        const abort = () => {
          this.queue = this.queue.filter((queued) => queued !== request);
          reject(new DOMException("Aborted", "AbortError"));
        };
        request.signal.addEventListener("abort", abort, { once: true });
        request.removeAbort = () => request.signal?.removeEventListener("abort", abort);
      }
      this.queue.push(request);
      this.pump();
    });

  private pump() {
    for (let index = 0; index < this.queue.length;) {
      const request = this.queue[index];
      const active = this.active.get(request.name);
      const canGrant = !active || (
        active.mode === "shared" && request.mode === "shared" &&
        !this.queue.slice(0, index).some((earlier) =>
          earlier.name === request.name && earlier.mode === "exclusive",
        )
      );
      if (!canGrant) {
        index += 1;
        continue;
      }
      this.queue.splice(index, 1);
      request.removeAbort?.();
      if (active) active.count += 1;
      else this.active.set(request.name, { mode: request.mode, count: 1 });
      let callbackResult: unknown;
      try {
        callbackResult = request.callback({
          name: request.name,
          mode: request.mode,
          clientId: "test",
        } as Lock);
      } catch (error) {
        callbackResult = Promise.reject(error);
      }
      Promise.resolve(callbackResult).then(request.resolve, request.reject).finally(() => {
        const granted = this.active.get(request.name);
        if (!granted) return;
        granted.count -= 1;
        if (granted.count === 0) this.active.delete(request.name);
        this.pump();
      });
      if (request.mode === "exclusive") return;
    }
  }
}

export const setTestLockManager = (locks: LockManager | undefined) => {
  if (locks) {
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: locks,
    });
  } else {
    delete (navigator as unknown as Record<string, unknown>).locks;
  }
};
