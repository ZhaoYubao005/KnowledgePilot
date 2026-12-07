import { beforeEach, expect, test } from "vitest";
import { loadSessions, saveSessions } from "./session-list";
beforeEach(() => localStorage.clear());
test("stores IDs and titles, never message content or extra credentials", () => {
  saveSessions([{ id: "a".repeat(43), title: "会话", createdAt: 1 }]);
  expect(loadSessions()).toEqual([
    { id: "a".repeat(43), title: "会话", createdAt: 1 },
  ]);
  expect(
    Object.keys(JSON.parse(localStorage.getItem("kp.sessions.v1")!)[0]),
  ).toEqual(["id", "title", "createdAt"]);
});
test("corrupt and invalid persisted data cannot crash app or supply paths", () => {
  localStorage.setItem("kp.sessions.v1", "{broken");
  expect(loadSessions()).toEqual([]);
  localStorage.setItem(
    "kp.sessions.v1",
    JSON.stringify([{ id: "../secret", title: "x", createdAt: 1 }]),
  );
  expect(loadSessions()).toEqual([]);
});
