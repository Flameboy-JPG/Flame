import { beforeEach, describe, expect, test } from "bun:test";
import { FAULT_CODES } from "../../src/lib/proxy/faultCodes";
import { _resetNetDiag, netDiagSummary, parseNetReport, recordNetReport } from "./netDiag";

const ok = { code: "RL02", ref: "a1b2c3", transport: "epoxy", ticket: "attached" };

beforeEach(_resetNetDiag);

describe("parseNetReport", () => {
  test("takes a report the client sends", () => {
    expect(parseNetReport(ok)).toEqual(ok as never);
    expect(parseNetReport({ code: "NT04", ref: "000000", transport: "", ticket: "" })).not.toBeNull();
  });

  test("takes every code the client has", () => {
    for (const code of FAULT_CODES) expect(parseNetReport({ ...ok, code })).not.toBeNull();
  });

  test("refuses anything that is not one of ours", () => {
    expect(parseNetReport(null)).toBeNull();
    expect(parseNetReport("RL02")).toBeNull();
    expect(parseNetReport({ ...ok, code: "XX99" })).toBeNull();
    expect(parseNetReport({ ...ok, code: "__proto__" })).toBeNull();
    expect(parseNetReport({ ...ok, ref: "zzzzzz" })).toBeNull();
    expect(parseNetReport({ ...ok, ref: "a1b2c3\n[fake] line" })).toBeNull();
    expect(parseNetReport({ ...ok, transport: "something else" })).toBeNull();
    expect(parseNetReport({ ...ok, ticket: "x".repeat(500) })).toBeNull();
  });

  test("carries nothing but the four fields", () => {
    const parsed = parseNetReport({ ...ok, url: "https://example.com/secret", detail: "stack trace" });
    expect(Object.keys(parsed!).sort()).toEqual(["code", "ref", "ticket", "transport"]);
  });
});

describe("recordNetReport", () => {
  test("writes one line without an address or a message", () => {
    const lines: string[] = [];
    recordNetReport(parseNetReport(ok)!, 1_000_000, (l) => lines.push(l));
    expect(lines).toEqual(["[net-diag] CH-RL02 ref=a1b2c3 stage=relay transport=epoxy ticket=attached"]);
  });

  test("a code that repeats is counted every time and logged once an interval", () => {
    const lines: string[] = [];
    const r = parseNetReport(ok)!;
    recordNetReport(r, 1_000_000, (l) => lines.push(l));
    recordNetReport(r, 1_003_000, (l) => lines.push(l));
    recordNetReport({ ...r, code: "RL03" }, 1_003_500, (l) => lines.push(l));
    recordNetReport(r, 1_011_000, (l) => lines.push(l));
    expect(lines).toHaveLength(3);
    const sum = netDiagSummary();
    expect(sum.total).toBe(4);
    expect(sum.counts).toEqual({ "CH-RL02": 3, "CH-RL03": 1 });
  });

  test("keeps only the last fifty", () => {
    const r = parseNetReport(ok)!;
    for (let i = 0; i < 60; i++) recordNetReport(r, 1_000_000 + i, () => {});
    expect(netDiagSummary().recent).toHaveLength(50);
  });
});
