import { expect, test } from "bun:test";
import { checkPlan } from "./checkPlan";

const DAY = 24 * 60 * 60_000;
const NOW = 1_800_000_000_000;
const site = { portable: false, storage: true, fromTimer: false };
const copy = { ...site, portable: true };
const at = (who: string, ago: number, version = 1) => `${version}:${who}:${NOW - ago}`;

test("a site runs the deep report out of sight for every browser, daily", () => {
  expect(checkPlan("", "", NOW, site)).toBe("quiet");
  expect(checkPlan(at("", 1000), "", NOW, site)).toBe("skip");
  expect(checkPlan(at("", DAY + 1), "", NOW, site)).toBe("quiet");
  // Signed out with no storage: every load would be a first one.
  expect(checkPlan("", "", NOW, { ...site, storage: false })).toBe("skip");
  expect(checkPlan("", "u1", NOW, site)).toBe("quiet");
  expect(checkPlan(at("u1", DAY + 1), "u1", NOW, site)).toBe("quiet");
  expect(checkPlan(at("u1", 1000), "u1", NOW, site)).toBe("skip");
  expect(checkPlan(at("u2", 1000), "u1", NOW, site)).toBe("quiet");
  expect(checkPlan(at("u1", 1000, 0), "u1", NOW, site)).toBe("quiet");
});

test("a CDN copy leaves signed-out visitors alone and shows it once per account", () => {
  expect(checkPlan("", "", NOW, copy)).toBe("skip");
  expect(checkPlan("", "u1", NOW, copy)).toBe("shown");
  expect(checkPlan(at("u1", DAY + 1), "u1", NOW, copy)).toBe("quiet");
  expect(checkPlan(at("u2", 1000), "u1", NOW, copy)).toBe("shown");
  expect(checkPlan(at("u1", 1000, 0), "u1", NOW, copy)).toBe("shown");
});

test("a tab's own timer and a browser without storage stay quiet", () => {
  expect(checkPlan(at("u1", DAY + 1), "u1", NOW, { ...copy, fromTimer: true })).toBe("quiet");
  expect(checkPlan("", "u1", NOW, { ...copy, storage: false })).toBe("quiet");
});
