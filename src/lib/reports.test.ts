import { expect, test } from "bun:test";
import { personLabel, reportedLine } from "./reports";

const line = (id: number, content: string, reported = false) => ({
  id,
  sentAt: "",
  fromUserId: "u",
  username: "sam",
  content,
  imageUrl: null,
  reported,
});

test("names show the display name only when it differs", () => {
  expect(personLabel({ username: "sam", display: "Sammy" })).toBe("Sammy (@sam)");
  expect(personLabel({ username: "sam", display: "sam" })).toBe("@sam");
  expect(personLabel({ username: "sam", display: "  " })).toBe("@sam");
});

test("a deleted message still shows from the snapshot", () => {
  const snapshot = [line(1, "before"), line(2, "the bad one", true), line(3, "after")];
  expect(reportedLine({ snapshot, message: null })).toEqual({
    username: "sam",
    content: "the bad one",
    imageUrl: null,
    editedSince: false,
  });
});

test("the snapshot wins over a later edit, and says so", () => {
  const snapshot = [line(2, "the bad one", true)];
  const r = reportedLine({ snapshot, message: { username: "sam", content: "nothing here" } });
  expect(r?.content).toBe("the bad one");
  expect(r?.editedSince).toBe(true);
});

test("old reports without a snapshot fall back to the live row, or nothing", () => {
  expect(reportedLine({ snapshot: [], message: { username: "sam", content: "hi" } })?.content).toBe(
    "hi",
  );
  expect(reportedLine({ snapshot: [], message: null })).toBeNull();
});
