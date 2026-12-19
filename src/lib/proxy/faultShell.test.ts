import { describe, expect, test } from "bun:test";
import { FAULTS } from "./faultCodes";
import { classifyError } from "./faults";
import { faultShellData, renderEngineErrorPage } from "./faultShell";

// What the page does with the data, as the page does it.
function classifyLikeThePage(text: string, e: { kind?: string; status?: number } = {}): string {
  const d = faultShellData();
  if (e.kind === "timeout" || e.status === 504) return "TO01";
  for (const [src, flags, code] of d.rules) if (new RegExp(src, flags).test(text)) return code;
  return "ST05";
}

describe("the engine's error page", () => {
  test("carries every text and every rule", () => {
    const d = faultShellData();
    expect(Object.keys(d.faults).sort()).toEqual(Object.keys(FAULTS).sort());
    expect(d.rules.length).toBeGreaterThan(10);
  });

  test("its rules, rebuilt from data, find the cause faults.ts finds", () => {
    const samples = [
      'hyper(Connect, WebSocketConnectFailed("websocket did not open"))',
      "Stream creation failed due to invalid information",
      "InvalidCertificate(ExpiredContext { time: 1 })",
      "InvalidCertificate(UnknownIssuer)",
      "Stream creation failed due to destination refusing connection",
      'Io(Custom { kind: UnexpectedEof, error: "tls handshake eof" })',
      "hyper::Error(IncompleteMessage)",
    ];
    for (const s of samples) expect(classifyLikeThePage(s)).toBe(classifyError(new Error(s)).code === "IN01" ? "ST05" : classifyError(new Error(s)).code);
  });

  test("the engine's own timeout is TO01, and an unknown failure is its own code", () => {
    expect(classifyLikeThePage("anything", { kind: "timeout" })).toBe("TO01");
    expect(classifyLikeThePage("anything", { status: 504 })).toBe("TO01");
    expect(classifyLikeThePage("something nobody has seen")).toBe("ST05");
  });

  test("is one document with no outside file and nothing breaking out of its data", () => {
    const html = renderEngineErrorPage();
    expect(html).toStartWith("<!doctype html>");
    expect(html).not.toMatch(/<script[^>]+src=|<link[^>]+href=/i);
    const data = html.match(/<script id="d" type="application\/json">([\s\S]*?)<\/script>/)![1];
    expect(data).not.toContain("<");
    expect(() => JSON.parse(data)).not.toThrow();
    for (const word of ["scramjet", "libcurl"]) expect(html.toLowerCase()).not.toContain(word);
  });
});
