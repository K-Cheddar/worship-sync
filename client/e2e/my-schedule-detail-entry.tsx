import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import type { MyScheduleOccurrence } from "../src/api/auth";
import MySchedule from "../src/pages/MySchedule";
import type { MyScheduleOperations } from "../src/pages/myScheduleOperations";
import store from "../src/store/store";
import { ToastProvider } from "../src/context/toastContext";
import "../src/index.css";

const startsAt = "2099-12-19T15:00:00.000Z";
const serving: MyScheduleOccurrence["serving"] = [
  { memberId: "m-kevin", name: "Kevin Cheddar", isMe: true, scheduleId: "s-media", teamId: "media", teamName: "Media Team", positionId: "p-text", positionName: "Text Master", columnKey: "p-text::0", isPrimary: true, response: "pending" },
  { memberId: "m-ada", name: "Ada Rivera", isMe: false, scheduleId: "s-media", teamId: "media", teamName: "Media Team", positionId: "p-camera-1", positionName: "Camera – Stationary 1", columnKey: "p-camera-1::0", isPrimary: true },
  { memberId: "m-john", name: "John Montgomery-Smith", isMe: false, scheduleId: "s-media", teamId: "media", teamName: "Media Team", positionId: "p-camera-2", positionName: "Camera – Stationary 2", columnKey: "p-camera-2::0", isPrimary: true },
  { memberId: "m-mira", name: "Mira Longname", isMe: false, scheduleId: "s-worship", teamId: "worship", teamName: "Worship Team", positionId: "p-keys", positionName: "Keyboard player", columnKey: "p-keys::0", isPrimary: true },
  { memberId: "m-osha", name: "Oshaya Hernandez", isMe: false, scheduleId: "s-worship", teamId: "worship", teamName: "Worship Team", positionId: "p-vocal", positionName: "Lead vocalist", columnKey: "p-vocal::0", isPrimary: true },
  { memberId: "m-lin", name: "Lin Chen", isMe: false, scheduleId: "s-platform", teamId: "platform", teamName: "Platform Team", positionId: "p-host", positionName: "Welcome and platform host", columnKey: "p-host::0", isPrimary: true },
];

let occurrence: MyScheduleOccurrence = {
  occurrenceId: "sabbath@2099-12-19T15:00:00.000Z",
  serviceIds: ["sabbath"],
  name: "Sabbath Service & 2nd service",
  date: startsAt.slice(0, 10),
  startsAt,
  serving,
  plan: null,
};

const operations: MyScheduleOperations = {
  load: async () => ({
    success: true,
    serviceTimeZone: "America/New_York",
    churchName: "Northside",
    member: { memberId: "m-kevin", churchId: "fixture", firstName: "Kevin", lastName: "Cheddar", updatedAt: "fixture" },
    occurrences: [occurrence],
  }),
  respond: async ({ response }) => {
    occurrence = {
      ...occurrence,
      serving: occurrence.serving.map((person) => person.isMe ? { ...person, response } : person),
    };
    return { success: true, response };
  },
  saveBlockouts: async () => ({ success: true, member: { memberId: "m-kevin", churchId: "fixture", updatedAt: "fixture" } }),
  acceptUnanswered: async () => ({ success: true, results: [], newlyAccepted: 0, alreadyAccepted: 0, alreadyDeclined: 0, skipped: 0, failedScheduleCount: 0, schedules: [], authorizationChanged: false, hasMore: false }),
};

createRoot(document.getElementById("root")!).render(
  <Provider store={store}>
    <MemoryRouter initialEntries={["/my-schedule"]}>
      <ToastProvider>
        <MySchedule access={{ churchId: "fixture", memberId: "m-kevin", churchName: "Northside", operations }} />
      </ToastProvider>
    </MemoryRouter>
  </Provider>,
);
