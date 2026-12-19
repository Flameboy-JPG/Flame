import { describe, expect, test } from "bun:test";
import {
  actionLabel,
  atLeast,
  autobanKindLabel,
  bandOf,
  deviceClassLabel,
  dossierSummary,
  eventRefs,
  groupByAsn,
  groupLabel,
  keepIfSame,
  networkTypeLabel,
  privacyTags,
  scoreText,
  type LinkStrength,
  type ShapedEvent,
  type ShapedLink,
} from "./riskLabels";

const ev = (id: number, asn: string | null, at = "2026-10-15T10:00:00Z"): ShapedEvent => ({
  id,
  at,
  event: "register_blocked",
  action: "block",
  score: 80,
  enforced: true,
  asn,
});

describe("risk labels", () => {
  test("tiers rank, and none or unknown sees nothing", () => {
    expect(atLeast("owner", "manager")).toBe(true);
    expect(atLeast("admin", "manager")).toBe(false);
    expect(atLeast("none", "mod")).toBe(false);
    expect(atLeast(undefined, "mod")).toBe(false);
  });

  test("band follows the server's lines, a sent band wins", () => {
    expect(bandOf(50)).toBe("high");
    expect(bandOf(25)).toBe("medium");
    expect(bandOf(24)).toBe("low");
    expect(bandOf(null)).toBe(null);
    expect(bandOf(null, "high")).toBe("high");
    expect(scoreText(null, "medium")).toBe("Medium risk");
    expect(scoreText(62, null)).toBe("Score 62 · high");
    expect(scoreText(null, null)).toBe("No score yet");
  });

  test("a log-mode action says it was only logged", () => {
    expect(actionLabel("block", false)).toBe("Block · logged only");
    expect(actionLabel("block", true)).toBe("Block");
    expect(actionLabel("allow", false)).toBe("Allow");
  });

  test("an autoban with no kind, or one this client does not know, still has a label", () => {
    expect(autobanKindLabel("llm")).toBe("AI check");
    expect(autobanKindLabel("slur")).toBe("Slur filter");
    expect(autobanKindLabel("omni_sexual")).toBe("Omni sexual");
    expect(autobanKindLabel(null)).toBe("Automatic");
    expect(autobanKindLabel(undefined)).toBe("Automatic");
    expect(autobanKindLabel("")).toBe("Automatic");
  });

  test("device classes and network types", () => {
    expect(deviceClassLabel("shared 4")).toBe("Shared by 4");
    expect(deviceClassLabel("fleet")).toBe("Fleet");
    expect(networkTypeLabel({ school: false, asnType: "isp", companyType: null })).toBe("ISP");
    expect(networkTypeLabel({ school: true, asnType: "hosting", companyType: null })).toBe("School");
    expect(networkTypeLabel({ school: false, asnType: null, companyType: null })).toBe(null);
    expect(privacyTags({ vpn: true, proxy: false, tor: false, relay: true, hosting: false })).toEqual(["VPN", "Relay"]);
    expect(privacyTags(null)).toEqual([]);
  });

  test("an owner sees raw identifiers, a manager refs", () => {
    expect(eventRefs({ ...ev(1, null), ip: "1.2.3.4", ipRef: "net-aaaa" })).toEqual(["1.2.3.4"]);
    expect(eventRefs({ ...ev(1, null), ipRef: "net-aaaa", hwRef: "hw-bbbb" })).toEqual(["net-aaaa", "hw-bbbb"]);
    expect(eventRefs(ev(1, null))).toEqual([]);
  });

  test("only consecutive rows from one ASN group", () => {
    const items = groupByAsn([
      ev(5, "AS1", "2026-10-15T10:40:00Z"),
      ev(4, "AS1", "2026-10-15T10:20:00Z"),
      ev(3, "AS1", "2026-10-15T10:00:00Z"),
      ev(2, "AS2"),
      ev(1, "AS1"),
      ev(0, null),
      ev(-1, null),
    ]);
    expect(items.map((i) => (i.kind === "group" ? `${i.asn}x${i.rows.length}` : i.row.id))).toEqual([
      "AS1x3",
      2,
      1,
      0,
      -1,
    ]);
    const group = items[0];
    if (group.kind !== "group") throw new Error("expected a group");
    expect(groupLabel(group)).toBe("3 from AS1 over 40m");
  });

  test("the summary answers from the links, ignoring cleared ones", () => {
    const link = (username: string, strength: LinkStrength, banned: boolean, cleared?: boolean): ShapedLink => ({
      userId: username,
      username,
      strength,
      label: "",
      banned,
      cleared,
    });
    expect(dossierSummary([])).toBe("No sign of other accounts.");
    expect(dossierSummary([link("x", "strong", true), link("y", "medium", true)])).toBe(
      "Probably the same person as @x, who is banned.",
    );
    expect(dossierSummary([link("x", "definitive", true), link("z", "strong", true)])).toBe(
      "Probably the same person as @x and 1 other banned account.",
    );
    expect(dossierSummary([link("a", "definitive", false), link("b", "medium", false)])).toBe(
      "Linked to 2 accounts. None are banned.",
    );
    expect(dossierSummary([link("a", "medium", false)])).toBe("Linked to 1 account. It is not banned.");
    expect(dossierSummary([link("a", "medium", true), link("b", "strong", false), link("c", "medium", false)])).toBe(
      "Linked to 3 accounts. 1 is banned.",
    );
    expect(dossierSummary([link("x", "definitive", true, true)])).toBe("No sign of other accounts.");
  });

  test("a poll answer equal to the last keeps the old object", () => {
    const prev = { rows: [1, 2] };
    expect(keepIfSame(prev, { rows: [1, 2] })).toBe(prev);
    const next = { rows: [1, 3] };
    expect(keepIfSame(prev, next)).toBe(next);
    expect(keepIfSame<{ rows: number[] } | null>(null, next)).toBe(next);
  });
});
