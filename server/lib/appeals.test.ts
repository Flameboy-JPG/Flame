import { expect, test } from "bun:test";
import { accountBanKey, deviceBanKey } from "./appeals";

test("a new ban on the same account or device is a different key", () => {
  expect(accountBanKey("u1", "2026-11-01T00:00:00.000Z")).not.toBe(
    accountBanKey("u1", "2026-12-01T00:00:00.000Z"),
  );
  expect(accountBanKey("u1", "x")).not.toBe(accountBanKey("u2", "x"));
  expect(deviceBanKey("fp", "2026-10-01")).not.toBe(deviceBanKey("fp", "2026-10-02"));
  expect(accountBanKey("a", "b")).not.toBe(deviceBanKey("a", "b"));
});
