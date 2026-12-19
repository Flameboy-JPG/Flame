import { expect, test } from "bun:test";
import { riskRef } from "./intelligence";
import { PERMISSIONS } from "./permissions";
import {
  allowGate,
  deviceKey,
  maskKey,
  maskRef,
  redactIps,
  riskBand,
  riskTier,
  shapeAllowValue,
  shapeDossier,
  shapeEvent,
  signalCodes,
  validAllowValue,
  type RawDossier,
  type RiskTier,
} from "./riskView";

const RAW_IP = "203.0.113.77";
const RAW_IP6 = "2001:db8:abcd:12::1";
const RAW_DID = "0190a3f2-7c1e-7a3b-9d11-5b6f0c2e8a41";
const RAW_HW = "Zq8VhR3n0aT5kLmP2xYd";
const RAW_FP = "9f2c41d07a6b3e58c1d4f0a92b7e6d35c8a1f4e07b2d9c63a5e8f1b4d7c0a926";
const RAW_EMAIL = "kid.name@lincoln.example.edu";
const NOW = Date.parse("2026-10-15T12:00:00.000Z");

function staff(permissions: number, extra: Partial<{ username: string; badges: string }> = {}) {
  return { id: "s", username: "staffer", badges: "[]", permissions, ...extra };
}

const raw: RawDossier = {
  user: {
    id: "u1",
    username: "evader",
    createdAt: "2026-10-14T08:00:00.000Z",
    banned: false,
    bannedUntil: null,
    watchedUntil: "2026-10-28T08:00:00.000Z",
    watchReason: {
      label: "Linked to a banned account",
      linkedUserIds: ["u9"],
      signals: ["linked_banned_hw_net", "tz_mismatch"],
    },
    probation: true,
    trust: null,
  },
  score: 62,
  signals: ["linked_banned_did", "linked_banned_net", "tz_mismatch", "fresh_did", "x_odd_signal"],
  devices: [
    {
      kind: "did", value: RAW_DID, firstSeen: "2026-10-14T08:00:00.000Z", lastSeen: "2026-10-15T09:00:00.000Z",
      accounts: 1, fleet: false, usable: true, banned: true, ageMs: 86_400_000, platform: "ChromeOS", browser: "Chrome 141",
    },
    {
      kind: "hw", value: RAW_HW, firstSeen: "2026-10-01T08:00:00.000Z", lastSeen: "2026-10-15T09:00:00.000Z",
      accounts: 263, fleet: true, usable: false, banned: false, ageMs: null, platform: "ChromeOS", browser: "Chrome 141",
    },
    {
      kind: "fp", value: RAW_FP, firstSeen: "2026-09-01T08:00:00.000Z", lastSeen: "2026-10-10T09:00:00.000Z",
      accounts: 3, fleet: false, usable: true, banned: false, ageMs: null, platform: null, browser: null,
    },
  ],
  networks: [
    {
      ip: RAW_IP, firstSeen: "2026-10-14T08:00:00.000Z", lastSeen: "2026-10-15T09:00:00.000Z", accounts: 12,
      asn: "AS64500", asnName: "Lincoln School District", asnType: "education", companyType: "education",
      country: "US", region: "Ohio", city: "Dayton", timezone: "America/New_York",
      privacy: { vpn: false, proxy: false, tor: false, relay: false, hosting: false }, school: true, shared: true,
    },
    {
      ip: RAW_IP6, firstSeen: "2026-10-14T08:00:00.000Z", lastSeen: "2026-10-15T09:00:00.000Z", accounts: 1,
      asn: "AS64501", asnName: "Example VPN Co", asnType: "hosting", companyType: "hosting",
      country: "NL", region: "North Holland", city: "Amsterdam", timezone: "Europe/Amsterdam",
      privacy: { vpn: true, proxy: false, tor: false, relay: false, hosting: true }, school: false, shared: false,
    },
  ],
  links: [
    { userId: "u2", username: "oldalt", strength: "definitive", kinds: ["did"], why: ["same browser id"], banned: true, lastSeen: "2026-10-13T00:00:00.000Z", cleared: false },
    { userId: "u3", username: "maybealt", strength: "medium", kinds: ["net"], why: ["same home network"], banned: false, lastSeen: null, cleared: false },
    { userId: "u4", username: "falsepositive", strength: "strong", kinds: ["hw_net"], why: ["same computer"], banned: false, lastSeen: null, cleared: true },
  ],
  events: [
    {
      id: 7, at: "2026-10-14T08:00:01.000Z", event: "register", action: "watch", score: 62, enforced: false,
      signals: ["linked_banned_did", "tz_mismatch"], ip: RAW_IP, did: RAW_DID, hw: RAW_HW, fp: RAW_FP, asn: "AS64500",
      detail: { ip: RAW_IP, note: `seen from ${RAW_IP}` },
    },
  ],
  email: RAW_EMAIL,
};

const shape = (tier: RiskTier) => shapeDossier(raw, tier, NOW)!;

test("tier follows the hierarchy first, then the bits", () => {
  expect(riskTier(staff(0))).toBe("none");
  expect(riskTier(staff(PERMISSIONS.WARN_MEMBERS | PERMISSIONS.MUTE_MEMBERS))).toBe("none");
  expect(riskTier(staff(PERMISSIONS.BAN_MEMBERS))).toBe("mod");
  expect(riskTier(staff(PERMISSIONS.VIEW_ALTS))).toBe("mod");
  expect(riskTier(staff(PERMISSIONS.VIEW_RISK))).toBe("admin");
  expect(riskTier(staff(PERMISSIONS.VIEW_RISK | PERMISSIONS.BAN_MEMBERS))).toBe("admin");
  expect(riskTier(staff(PERMISSIONS.MANAGE_ROLES))).toBe("manager");
  expect(riskTier(staff(PERMISSIONS.MANAGE_ROLES | PERMISSIONS.VIEW_RISK))).toBe("manager");
  expect(riskTier(staff(PERMISSIONS.ADMINISTRATOR))).toBe("owner");
  expect(riskTier(staff(0, { badges: '["OWNER"]' }))).toBe("owner");
  expect(riskTier(staff(0, { username: "rah" }))).toBe("none");
});

test("nobody below the owner gets a raw IP, device id, fingerprint or address", () => {
  for (const tier of ["mod", "admin", "manager"] as const) {
    const dossier = JSON.stringify(shape(tier));
    for (const secret of [RAW_IP, RAW_IP6, RAW_DID, RAW_HW, RAW_FP, RAW_EMAIL, "kid.name", "seen from"]) {
      expect(dossier).not.toContain(secret);
    }
    const event = JSON.stringify(shapeEvent(raw.events[0], tier));
    for (const secret of [RAW_IP, RAW_DID, RAW_HW, RAW_FP, "seen from"]) {
      expect(event).not.toContain(secret);
    }
  }
  const owner = JSON.stringify(shape("owner"));
  for (const secret of [RAW_IP, RAW_IP6, RAW_DID, RAW_HW, RAW_FP, RAW_EMAIL]) {
    expect(owner).toContain(secret);
  }
});

test("a tier of none gets nothing", () => {
  expect(shapeDossier(raw, "none", NOW)).toBeNull();
  expect(shapeEvent(raw.events[0], "none")).toBeNull();
});

test("a mod gets alt detection only: strong links, link signals, and the account's ban state", () => {
  expect(shape("mod")).toEqual({
    tier: "mod",
    user: {
      id: "u1",
      username: "evader",
      createdAt: "2026-10-14T08:00:00.000Z",
      banned: false,
      bannedUntil: null,
      watched: true,
      watchedUntil: null,
      watch: null,
      probation: false,
      trust: null,
    },
    score: null,
    band: null,
    signals: [{ label: "Same browser as a banned account" }],
    links: [{ userId: "u2", username: "oldalt", strength: "definitive", label: "Definitive match", banned: true }],
    devices: null,
    networks: null,
    networkSummary: { school: false, anonymiser: false },
    events: null,
    email: null,
  });
  // The cut is the mod's alone: an admin still reads the verdict.
  const admin = shape("admin");
  expect(admin.band).toBe("high");
  expect(admin.user).toMatchObject({ watchedUntil: raw.user.watchedUntil, probation: true });
  expect(admin.user.watch?.label).toBe("Linked to a banned account");
  expect(admin.networkSummary).toEqual({ school: true, anonymiser: true });
});

test("a link signal is only shown while a link the reader can see backs it", () => {
  const codes = (tier: RiskTier) => shape(tier).signals.map((s) => s.code ?? s.label);
  // The only network link is a possible match, which a mod never sees, so the
  // network tag would point at nothing above "No linked accounts found".
  expect(shape("mod").signals.map((s) => s.label)).not.toContain("Same home network as a banned account");
  expect(codes("admin")).toContain("linked_banned_net");

  // The hardware link is cleared, so below the owner it is gone and its signal with it.
  const watchCodes = (tier: RiskTier) => shape(tier).user.watch?.signals.map((s) => s.code);
  expect(watchCodes("admin")).toEqual(["tz_mismatch"]);
  expect(watchCodes("owner")).toEqual(["linked_banned_hw_net", "tz_mismatch"]);

  // A device that is itself banned is not a link, and no link is needed to say so.
  const banned = shapeDossier({ ...raw, signals: ["banned_device", "banned_hw"], links: [] }, "mod", NOW)!;
  expect(banned.signals.map((s) => s.label)).toEqual(["Device is banned", "Computer under an automatic ban"]);

  // No links at all: nothing left that claims one.
  const none = shapeDossier({ ...raw, links: [] }, "admin", NOW)!;
  expect(none.signals.map((s) => s.code)).toEqual(["tz_mismatch", "fresh_did", "x_odd_signal"]);

  const noGpu = shapeDossier({ ...raw, signals: ["no_gpu_accel"], links: [] }, "admin", NOW)!;
  expect(noGpu.signals).toEqual([{ code: "no_gpu_accel", label: "Signed up without GPU acceleration" }]);
});

test("the sign-up count tags say they are counts, not links", () => {
  // They stay when nothing is listed, so they must not read like a link claim.
  const d = shapeDossier({ ...raw, signals: ["high_activity_ip", "multi_account_did", "high_activity_hw"], links: [] }, "admin", NOW)!;
  expect(d.signals.map((s) => s.label)).toEqual([
    "Several sign-ups from one network in an hour",
    "Several sign-ups from one browser in a day",
    "Several sign-ups from one computer in a day",
  ]);
});

test("an admin gets the number, every signal, every link with reasons, and device classes without values", () => {
  const d = shape("admin");
  expect(d.score).toBe(62);
  expect(d.signals.map((s) => s.code)).toEqual([
    "linked_banned_did", "linked_banned_net", "tz_mismatch", "fresh_did", "x_odd_signal",
  ]);
  expect(d.signals[4].label).toBe("X odd signal");
  // The cleared link stays hidden below the owner.
  expect(d.links.map((l) => l.username)).toEqual(["oldalt", "maybealt"]);
  expect(d.links[0].why).toEqual(["same browser id"]);
  expect(d.links[1].label).toBe("Possible match");
  expect(d.links[0].cleared).toBeUndefined();

  // The ref is what the dossier's "Ban device" sends; still no IP refs.
  expect(d.devices).toEqual([
    { kind: "did", ageMs: 86_400_000, banned: true, class: "unique", platform: "ChromeOS", browser: "Chrome 141", ref: maskRef(RAW_DID, "did") },
    { kind: "hw", ageMs: null, banned: false, class: "fleet", platform: "ChromeOS", browser: "Chrome 141", ref: maskRef(RAW_HW, "hw") },
    { kind: "fp", ageMs: null, banned: false, class: "shared 3", platform: null, browser: null, ref: maskRef(RAW_FP, "fp") },
  ]);

  expect(d.networks?.[0]).toEqual({
    asn: "AS64500", asnName: "Lincoln School District", asnType: "education", companyType: "education",
    privacy: { vpn: false, proxy: false, tor: false, relay: false, hosting: false },
    school: true, shared: true, accounts: 12,
    firstSeen: "2026-10-14T08:00:00.000Z", lastSeen: "2026-10-15T09:00:00.000Z",
    country: "US", region: "Ohio",
  });
  expect(d.events?.[0]).toEqual({
    id: 7, ref: riskRef(7), at: "2026-10-14T08:00:01.000Z", event: "register", action: "watch", score: 62, enforced: false, asn: "AS64500",
  });
  expect(d.email).toBe("lincoln.example.edu");
});

test("a manager adds masked references, every device field but the value, signals on events, city and time zone", () => {
  const d = shape("manager");
  expect(d.devices?.map((x) => x.ref)).toEqual([
    maskRef(RAW_DID, "did"), maskRef(RAW_HW, "hw"), maskRef(RAW_FP, "fp"),
  ]);
  expect(d.devices?.[0].ref).toMatch(/^dev-[a-z2-7]{8}$/);
  expect(d.devices?.[1].ref).toMatch(/^hw-[a-z2-7]{8}$/);
  expect(d.devices?.[0].value).toBeUndefined();
  expect(d.devices?.[1]).toEqual({
    kind: "hw", ageMs: null, banned: false, class: "fleet", ref: maskRef(RAW_HW, "hw"),
    firstSeen: "2026-10-01T08:00:00.000Z", lastSeen: "2026-10-15T09:00:00.000Z",
    accounts: 263, fleet: true, usable: false, platform: "ChromeOS", browser: "Chrome 141",
  });
  expect(d.networks?.[0].ref).toBe(maskRef(RAW_IP, "ip"));
  expect(d.networks?.[0].ip).toBeUndefined();
  expect(d.networks?.[0].city).toBe("Dayton");
  expect(d.networks?.[0].timezone).toBe("America/New_York");
  expect(d.events?.[0].ipRef).toBe(maskRef(RAW_IP, "ip"));
  expect(d.events?.[0].didRef).toBe(maskRef(RAW_DID, "did"));
  expect(d.events?.[0].hwRef).toBe(maskRef(RAW_HW, "hw"));
  expect(d.events?.[0].signals?.map((s) => s.code)).toEqual(["linked_banned_did", "tz_mismatch"]);
  expect(d.events?.[0].detail).toBeUndefined();
  expect(d.email).toBe("lincoln.example.edu");
  expect(d.links).toHaveLength(2);
});

test("an owner gets the raw values, the refs beside them, and cleared links", () => {
  const d = shape("owner");
  expect(d.devices?.[0]).toMatchObject({ value: RAW_DID, ref: maskRef(RAW_DID, "did"), usable: true, platform: "ChromeOS" });
  expect(d.devices?.[1]).toMatchObject({ value: RAW_HW, fleet: true, accounts: 263 });
  expect(d.networks?.[0]).toMatchObject({ ip: RAW_IP, ref: maskRef(RAW_IP, "ip"), city: "Dayton" });
  expect(d.events?.[0]).toMatchObject({ ip: RAW_IP, did: RAW_DID, hw: RAW_HW, fp: RAW_FP, detail: raw.events[0].detail });
  expect(d.links.map((l) => [l.username, l.cleared])).toEqual([
    ["oldalt", false], ["maybealt", false], ["falsepositive", true],
  ]);
  expect(d.email).toBe(RAW_EMAIL);
});

test("watched reflects the expiry, and the band edges", () => {
  const expired = shapeDossier({ ...raw, user: { ...raw.user, watchedUntil: "2026-10-10T00:00:00.000Z" } }, "mod", NOW)!;
  expect(expired.user.watched).toBe(false);
  expect(shapeDossier({ ...raw, user: { ...raw.user, watchedUntil: null, watchReason: null } }, "mod", NOW)!.user.watch).toBeNull();
  expect([null, 0, 24, 25, 49, 50, 100].map((s) => riskBand(s))).toEqual([
    null, "low", "low", "medium", "medium", "high", "high",
  ]);
  expect(shapeDossier({ ...raw, score: null }, "admin", NOW)).toMatchObject({ score: null, band: null });
});

test("an email without a usable domain shows nothing below the owner", () => {
  for (const email of ["no-at-sign", "trailing@", "@leading"]) {
    expect(shapeDossier({ ...raw, email }, "admin", NOW)!.email).toBeNull();
  }
});

test("typed device keys mask to the same ref as their bare value", () => {
  expect(deviceKey(`did:${RAW_DID}`)).toEqual({ kind: "did", value: RAW_DID });
  expect(deviceKey(`hw:${RAW_HW}`)).toEqual({ kind: "hw", value: RAW_HW });
  expect(deviceKey(RAW_FP)).toEqual({ kind: "fp", value: RAW_FP });
  expect(maskKey(`did:${RAW_DID}`)).toBe(maskRef(RAW_DID, "did"));
  expect(maskKey(`hw:${RAW_HW}`)).toBe(maskRef(RAW_HW, "hw"));
  expect(maskKey(RAW_FP)).toBe(maskRef(RAW_FP, "fp"));
});

test("allowlist values: raw for the owner, ASNs from Admin up, refs otherwise", () => {
  for (const tier of ["mod", "admin", "manager"] as const) {
    expect(shapeAllowValue(RAW_IP, tier)).toBe(maskRef(RAW_IP, "ip"));
    expect(shapeAllowValue("198.51.100.0/24", tier)).toBe(maskRef("198.51.100.0/24", "ip"));
  }
  expect(shapeAllowValue("AS64500", "mod")).toBe(maskRef("AS64500", "ip"));
  expect(shapeAllowValue("AS64500", "admin")).toBe("AS64500");
  expect(shapeAllowValue(RAW_IP, "owner")).toBe(RAW_IP);
});

test("signal codes: a mod reads the link ones only", () => {
  const codes = ["linked_banned_did", "tz_mismatch", "banned_device"];
  expect(signalCodes(codes, "mod")).toEqual(["linked_banned_did", "banned_device"]);
  expect(signalCodes(codes, "admin")).toEqual(codes);
});

test("a feed event carries its ref and linked banned accounts from Admin up", () => {
  const linked = [{ id: "u9", username: "banned1" }];
  const e = shapeEvent({ ...raw.events[0], userId: "u1", username: "evader", linkedBanned: linked }, "admin")!;
  expect(e.ref).toBe(riskRef(7));
  expect(e.linkedBanned).toEqual(linked);
});

test("redactIps takes addresses and ranges out of staff notes", () => {
  expect(redactIps(`Lincoln HS ${RAW_IP} and 198.51.100.0/24`)).toBe("Lincoln HS [ip] and [ip]");
  expect(redactIps(`v6 ${RAW_IP6} or 2001:db8::/32 ok`)).toBe("v6 [ip] or [ip] ok");
  expect(redactIps("AS64500 school filter, 10:30 pickup")).toBe("AS64500 school filter, 10:30 pickup");
});

test("maskRef is stable, kind-separated, shaped and does not contain the value", () => {
  expect(maskRef(RAW_IP, "ip")).toBe(maskRef(RAW_IP, "ip"));
  expect(maskRef(RAW_IP, "ip")).toMatch(/^net-[a-z2-7]{8}$/);
  expect(maskRef(RAW_DID, "did")).toMatch(/^dev-[a-z2-7]{8}$/);
  expect(maskRef(RAW_HW, "hw")).toMatch(/^hw-[a-z2-7]{8}$/);
  expect(maskRef(RAW_FP, "fp")).toMatch(/^fp-[a-z2-7]{8}$/);
  // The same string under two kinds must not collide, apart from the prefix.
  expect(maskRef("same-value", "did").slice(4)).not.toBe(maskRef("same-value", "hw").slice(3));
  expect(maskRef("same-value", "ip").slice(4)).not.toBe(maskRef("same-value", "did").slice(4));
  expect(maskRef(RAW_IP, "ip")).not.toBe(maskRef("203.0.113.78", "ip"));
  expect(maskRef(RAW_IP, "ip")).not.toContain("203");
});

test("allowlist values: a short prefix or a stray value is refused, an ASN is upper-cased", () => {
  expect(validAllowValue("cidr", "0.0.0.0/0")).toBeNull();
  expect(validAllowValue("cidr", "10.0.0.0/7")).toBeNull();
  expect(validAllowValue("cidr", "10.0.0.0/8")).toBe("10.0.0.0/8");
  expect(validAllowValue("cidr", "::/0")).toBeNull();
  expect(validAllowValue("cidr", "2001:db8::/32")).toBe("2001:db8::/32");
  expect(validAllowValue("cidr", "10.0.0.0/8/1")).toBeNull();
  expect(validAllowValue("ip", "nope")).toBeNull();
  expect(validAllowValue("ip", RAW_IP)).toBe(RAW_IP);
  expect(validAllowValue("asn", "as64500")).toBe("AS64500");
  expect(validAllowValue("asn", "AS")).toBeNull();
});

test("allowlist gate: addresses are the owner's, providers a manager's", () => {
  for (const kind of ["ip", "cidr"] as const) {
    expect(allowGate(kind, "owner")).toBeNull();
    for (const tier of ["manager", "admin", "mod", "none"] as const) expect(allowGate(kind, tier)).toBe("Owner only");
  }
  expect(allowGate("asn", "manager")).toBeNull();
  expect(allowGate("asn", "owner")).toBeNull();
  expect(allowGate("asn", "admin")).toBe("Managers and up");
});
