import {
  getFirebaseWriteSessionRevision,
  notifyFirebaseWriteSessionChanged,
  subscribeToFirebaseWriteSession,
} from "./firebaseWriteSession";

it("advances a session fence and notifies current observers on every Firebase boundary change", () => {
  const listener = jest.fn();
  const unsubscribe = subscribeToFirebaseWriteSession(listener);
  const initial = getFirebaseWriteSessionRevision();

  notifyFirebaseWriteSessionChanged();
  notifyFirebaseWriteSessionChanged();

  expect(listener).toHaveBeenCalledTimes(2);
  expect(getFirebaseWriteSessionRevision()).toBe(initial + 2);
  unsubscribe();
  notifyFirebaseWriteSessionChanged();
  expect(listener).toHaveBeenCalledTimes(2);
});
