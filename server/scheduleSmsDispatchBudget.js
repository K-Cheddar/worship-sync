const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/** Reserve a bounded amount of automatic schedule SMS work for one processor run. */
export const createScheduleSmsRunBudget = ({ maxRecipients = 10, maxSegments = maxRecipients * 3 } = {}) => {
  const recipientLimit = Math.max(0, Math.floor(Number(maxRecipients) || 0));
  const segmentLimit = Math.max(0, Math.floor(Number(maxSegments) || 0));
  let reservedRecipients = 0;
  let reservedSegments = 0;

  return {
    reserve(segmentCount) {
      const segments = Math.max(0, Math.floor(Number(segmentCount) || 0));
      if (reservedRecipients >= recipientLimit || reservedSegments + segments > segmentLimit) return false;
      reservedRecipients += 1;
      reservedSegments += segments;
      return true;
    },
    snapshot() {
      return { reservedRecipients, reservedSegments, recipientLimit, segmentLimit };
    },
  };
};

/** Share provider concurrency and segment pacing across overlapping local runs. */
export const createScheduleSmsProviderGovernor = ({
  maxConcurrentProviderRequests = 1,
  segmentsPerSecond = 0,
} = {}) => {
  const concurrency = Math.max(1, Math.floor(Number(maxConcurrentProviderRequests) || 1));
  const rate = Math.max(0, Number(segmentsPerSecond) || 0);
  let activeRequests = 0;
  let nextProviderStartAt = 0;
  let admissionTail = Promise.resolve();
  const slotWaiters = [];

  const acquire = async (segmentCount) => {
    let releaseAdmission;
    const previousAdmission = admissionTail;
    admissionTail = new Promise((resolve) => { releaseAdmission = resolve; });
    await previousAdmission;
    try {
      while (true) {
        const pacingWait = nextProviderStartAt - Date.now();
        if (pacingWait > 0) await wait(pacingWait);
        if (activeRequests < concurrency) break;
        await new Promise((resolve) => slotWaiters.push(resolve));
      }
      activeRequests += 1;
      nextProviderStartAt = rate > 0
        ? Date.now() + (Math.max(1, Number(segmentCount) || 1) / rate) * 1000
        : Date.now();
    } finally {
      releaseAdmission();
    }

    let released = false;
    return () => {
      if (released) return;
      released = true;
      activeRequests = Math.max(0, activeRequests - 1);
      slotWaiters.shift()?.();
    };
  };

  return {
    async run({ segmentCount, operation }) {
      const release = await acquire(segmentCount);
      try {
        return await operation();
      } finally {
        release();
      }
    },
    snapshot() {
      return { activeRequests, concurrency, segmentsPerSecond: rate, nextProviderStartAt };
    },
  };
};
