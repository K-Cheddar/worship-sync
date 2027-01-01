import type PouchDB from "pouchdb-browser";
import {
  acknowledgePreferenceMutations,
  enqueuePreferenceMutation,
  getPendingPreferenceMutations,
  setPreferenceFirebasePublicationSequence,
} from "./preferenceMutationQueue";

it("keeps nullable Firebase work pending until that section is acknowledged", () => {
  const db = {} as PouchDB.Database;
  const session = Symbol("settings-session");
  const sequence = enqueuePreferenceMutation(db, session, "church-a", {
    monitorSettings: { timerId: null },
    monitorSettingsFirebase: { timerId: null },
  });
  setPreferenceFirebasePublicationSequence(db, session, "church-a", sequence, 11);

  acknowledgePreferenceMutations(db, session, "church-a", [sequence], "monitorSettings");
  expect(getPendingPreferenceMutations(db, session, "church-a")).toEqual([
    expect.objectContaining({
      sequence,
      values: { monitorSettingsFirebase: { timerId: null } },
      pendingSections: ["monitorSettingsFirebase"],
      firebasePublicationSequence: 11,
    }),
  ]);

  acknowledgePreferenceMutations(db, session, "church-a", [sequence], "monitorSettingsFirebase");
  expect(getPendingPreferenceMutations(db, session, "church-a")).toEqual([]);
});
