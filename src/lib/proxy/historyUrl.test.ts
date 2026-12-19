import { describe, expect, test } from "bun:test";
import { fillHistoryUrl } from "./historyUrl";

const HERE = "https://aether.ist/app?x=1";

describe("fillHistoryUrl", () => {
  test("fills a missing url with the current href", () => {
    expect(fillHistoryUrl([{ a: 1 }, ""], HERE)).toEqual([{ a: 1 }, "", HERE]);
  });

  test("fills a null url with the current href", () => {
    expect(fillHistoryUrl([null, "", null], HERE)).toEqual([null, "", HERE]);
  });

  test("defaults a missing title", () => {
    expect(fillHistoryUrl([null], HERE)).toEqual([null, "", HERE]);
  });

  test("keeps an explicit url, including an empty string", () => {
    expect(fillHistoryUrl([null, "", "/next"], HERE)).toEqual([null, "", "/next"]);
    expect(fillHistoryUrl([null, "", ""], HERE)).toEqual([null, "", ""]);
  });
});
