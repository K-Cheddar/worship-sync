const listeners = new Set<() => void>();
let revision = 0;

/** Fence Firebase work when its connection, database, or write authority changes. */
export const getFirebaseWriteSessionRevision = () => revision;

export const subscribeToFirebaseWriteSession = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const notifyFirebaseWriteSessionChanged = () => {
  revision += 1;
  listeners.forEach((listener) => listener());
};
