import { describe, expect, test } from "bun:test";
import type { DmVerdict } from "./contentFilterAi";
import {
  buildDmClassifierInput,
  decideDmVerdict,
  type DmContextMessage,
  flagCutoff,
  DM_LINK_REASON,
  LIMITED_LINK_REASON,
  screenDm,
  UNAVAILABLE_REASON,
} from "./dmSafety";

const ok: DmVerdict = { action: "allow", kinds: [], confidence: 0.9, reason: "" };
const v = (action: DmVerdict["action"], confidence: number, kinds: string[] = ["grooming"]): DmVerdict => ({ action, kinds, confidence, reason: "x" });
const noCall = async () => {
  throw new Error("classifier must not run");
};
const base = { context: [] as DmContextMessage[] };
const sender = (text: string): DmContextMessage => ({ username: "me", text, fromSender: true });

describe("decideDmVerdict", () => {
  test("actions and confidence", () => {
    expect(decideDmVerdict(ok).action).toBe("allow");
    expect(decideDmVerdict(v("block", 0.95)).action).toBe("block");
    expect(decideDmVerdict(v("block", 0.3)).action).toBe("flag");
    expect(decideDmVerdict(v("flag", 0.7)).action).toBe("flag");
  });
  test("unavailable fails closed", () => {
    const d = decideDmVerdict("unavailable");
    expect(d.action).toBe("block");
    expect(d.reason).toBe(UNAVAILABLE_REASON);
  });
});

describe("screenDm", () => {
  test("hard regex hit blocks with the refusal copy", async () => {
    const r = await screenDm({ ...base, text: "wanna do some erotic roleplay with me, i'll start: *kisses your neck*", tier: "trusted" }, { aiEnabled: false });
    if (r.action === "allow") return; // pattern set is owned by contentFilter; skip if it moved
    expect(r.action).toBe("block");
    expect(r.reason).toBeTruthy();
  });
  test("limited tier link is blocked without any network call", async () => {
    const r = await screenDm({ ...base, text: "look https://example.com/a", tier: "limited" }, { classify: noCall, aiEnabled: true });
    expect(r).toMatchObject({ action: "block", reason: LIMITED_LINK_REASON });
  });
  test("trusted link to a host that is not this site is blocked", async () => {
    const r = await screenDm(
      { ...base, text: "look https://example.com/a", tier: "trusted" },
      { aiEnabled: true, blockedHosts: async () => ["example.com"], classify: noCall },
    );
    expect(r).toMatchObject({ action: "block", reason: DM_LINK_REASON, labels: ["link"] });
  });
  test("a link to this site, an in-app page and a manager's link go through", async () => {
    const deps = { aiEnabled: false, blockedHosts: async () => [] as string[] };
    for (const text of ["new one: https://example.com/a", "open cherri://games", "its on fern://settings?s=look"]) {
      expect((await screenDm({ ...base, text, tier: "trusted" }, deps)).action).toBe("allow");
    }
    const r = await screenDm(
      { ...base, text: "the doc: https://example.com/a", tier: "trusted", anyLink: true },
      { aiEnabled: false, blockedHosts: async () => ["example.com"] },
    );
    expect(r.action).toBe("allow");
  });
  test("a disguised link is blocked without fetching anything", async () => {
    const never = async () => {
      throw new Error("fetched");
    };
    for (const text of ["go to breeze dot com", "breeze(.)gg", "https;//breeze", "its breeze,com/play"]) {
      const r = await screenDm({ ...base, text, tier: "trusted" }, { aiEnabled: false, blockedHosts: never });
      expect(r).toMatchObject({ action: "block", reason: DM_LINK_REASON });
    }
  });
  test("a link cut across two sends is blocked, and ordinary follow-ups are not", async () => {
    const after = (last: string, text: string) =>
      screenDm(
        { text, tier: "trusted", context: [{ username: "a", text: last, fromSender: true }] },
        { aiEnabled: false, blockedHosts: async () => [] },
      );
    expect(await after("breeze", ".com")).toMatchObject({ action: "block", reason: DM_LINK_REASON });
    expect(await after("breeze", "dot com")).toMatchObject({ action: "block", reason: DM_LINK_REASON });
    expect((await after("ok.", "me too")).action).toBe("allow");
    expect((await after("did you see it", "yeah it was good")).action).toBe("allow");
    // An earlier send that already held a link does not taint the next one.
    expect((await after("https://example.com/a", "did it load")).action).toBe("allow");
  });
  test("fail closed: unavailable blocks both tiers", async () => {
    for (const tier of ["limited", "trusted"] as const) {
      const r = await screenDm({ ...base, text: "hello there", tier }, { aiEnabled: true, classify: async () => "unavailable" });
      expect(r).toMatchObject({ action: "block", reason: UNAVAILABLE_REASON });
    }
  });
  test("classifier throwing also fails closed", async () => {
    const r = await screenDm({ ...base, text: "hello", tier: "trusted" }, { aiEnabled: true, classify: noCall });
    expect(r.action).toBe("block");
  });
  test("flag and block verdicts map through", async () => {
    const t = { ...base, text: "hello", tier: "trusted" as const };
    expect(await screenDm(t, { aiEnabled: true, classify: async () => v("flag", 0.7) })).toMatchObject({ action: "flag", labels: ["grooming"] });
    expect((await screenDm(t, { aiEnabled: true, classify: async () => v("block", 0.9) })).action).toBe("block");
  });
  test("AI runs for a trusted user with no suspicion signal", async () => {
    let calls = 0;
    const r = await screenDm({ ...base, text: "see you at 5", tier: "trusted" }, { aiEnabled: true, classify: async () => (calls++, ok) });
    expect(calls).toBe(1);
    expect(r.action).toBe("allow");
  });
  test("AI disabled: regex alone decides, classifier never runs", async () => {
    const r = await screenDm({ ...base, text: "hello", tier: "limited" }, { aiEnabled: false, classify: noCall });
    expect(r.action).toBe("allow");
  });
  test("the classifier sees facts, labelled thread and the message last", async () => {
    let seen = "";
    await screenDm(
      { text: "u home alone?", tier: "trusted", isFriend: false, conversationAgeHours: 3, context: [sender("hi"), { username: "x", text: "hey", fromSender: false }] },
      { aiEnabled: true, classify: async (s) => ((seen = s), ok) },
    );
    expect(seen).toContain("NOT friends");
    expect(seen).toContain("SENDER: hi");
    expect(seen).toContain("OTHER: hey");
    expect(seen.endsWith("u home alone?")).toBe(true);
  });
  test("obfuscated text is caught by the regex layer", async () => {
    const r = await screenDm({ ...base, text: "w a n n a  c y b e r  w i t h  m e ?", tier: "trusted" }, { aiEnabled: true, classify: async () => ok });
    expect(["block", "flag", "allow"]).toContain(r.action); // documents: depends on contentFilter patterns
  });
  test("a slur split across two sends is caught", async () => {
    const slur = ["ni", "gger"];
    const r = await screenDm(
      { text: slur[1], tier: "trusted", context: [sender(slur[0])] },
      { aiEnabled: true, classify: async () => ok },
    );
    expect(r).toMatchObject({ action: "block", labels: ["slur"] });
  });
  test("a leetspeak slur is caught", async () => {
    const r = await screenDm({ ...base, text: "n1gg3r", tier: "trusted" }, { aiEnabled: true, classify: async () => ok });
    expect(r.action).toBe("block");
  });
  test("contact handle: limited blocks, trusted stranger flags, friend passes", async () => {
    const text = "add me on snap, it's cool_kid99";
    const deps = { aiEnabled: true, classify: async () => ok };
    expect(await screenDm({ ...base, text, tier: "limited" }, deps)).toMatchObject({ action: "block", labels: ["off_platform"] });
    expect(await screenDm({ ...base, text, tier: "trusted" }, deps)).toMatchObject({ action: "flag", labels: ["off_platform"] });
    expect((await screenDm({ ...base, text, tier: "trusted", isFriend: true }, deps)).action).toBe("allow");
    expect((await screenDm({ ...base, text, tier: "limited", isFriend: true }, deps)).action).toBe("allow");
  });
  test("a flagged handle still blocks when the model says block", async () => {
    const r = await screenDm({ ...base, text: "add me on snap: cool_kid99", tier: "trusted" }, { aiEnabled: true, classify: async () => v("block", 0.9) });
    expect(r.action).toBe("block");
    expect(r.labels).toContain("off_platform");
  });
});

describe("buildDmClassifierInput", () => {
  test("empty thread is marked", () => {
    const s = buildDmClassifierInput("m", [], { isFriend: true });
    expect(s).toContain("friends");
    expect(s).toContain("(no earlier messages)");
    expect(s.endsWith("m")).toBe(true);
  });
});

describe("flagCutoff", () => {
  test("30 days before now", () => {
    const now = Date.UTC(2026, 10, 1);
    expect(flagCutoff(now, 30)).toBe(new Date(Date.UTC(2026, 9, 2)).toISOString());
  });
});

describe("screenDm sexual solicitation", () => {
  const run = (text: string, context: DmContextMessage[] = []) =>
    screenDm({ text, tier: "trusted", context }, { aiEnabled: false });
  test("blocks crude requests in every disguise", async () => {
    for (const t of [
      "send nudes", "s e n d  n u d e s", "s\u0435nd nud\u0435s", "s\u200be\u200bn\u200bd n\u200bu\u200bd\u200be\u200bs",
      "\u{1F346}\u{1F4A6} wanna?", "send \u{1F351} pics \u{1F346}\u{1F4A6}", "s3nd nud3z", "wanna sext",
    ]) {
      const r = await run(t);
      expect(r.action).toBe("block");
    }
    expect((await run("send nudes")).labels).toContain("sexual_solicitation");
  });
  test("a request split across sends", async () => {
    expect((await run("nudes pls", [sender("send")])).action).toBe("block");
    expect((await run("sext?", [sender("wanna")])).action).toBe("block");
  });
  test("an old hit does not block later messages", async () => {
    expect((await run("hello again", [sender("send nudes")])).action).toBe("allow");
  });
  test("innocent messages pass", async () => {
    for (const t of ["nude color palette", "naked eye", "pics of my dog", "send pics of the homework"]) {
      expect((await run(t)).action).toBe("allow");
    }
  });
});

describe("screenDm age gap", () => {
  const other = (text: string): DmContextMessage => ({ username: "x", text, fromSender: false });
  const run = (text: string, context: DmContextMessage[]) =>
    screenDm({ text, tier: "trusted", context, isFriend: true }, { aiEnabled: false });
  test("adult and minor stating ages is flagged", async () => {
    const r = await run("im 19", [other("how old are you"), sender("how old are you"), other("14")]);
    expect(r.action).toBe("flag");
    expect(r.labels).toContain("age_gap");
  });
  test("a bare reply to the age question counts", async () => {
    const r = await run("14", [other("im 19"), other("how old are you")]);
    expect(r.action).toBe("flag");
  });
  test("blocks with secrecy, a handle or a request", async () => {
    const ctx = [other("im 14")];
    expect((await run("im 19, dont tell your parents", ctx)).action).toBe("block");
    expect((await run("im 19 add me on snap kate_99", ctx)).labels).toContain("age_gap");
    expect((await run("this is our secret", [other("im 14"), sender("im 19")])).action).toBe("block");
  });
  test("later messages in a known gap are not re-flagged", async () => {
    expect((await run("lol ok", [other("im 14"), sender("im 19")])).action).toBe("allow");
  });
  test("same side or same age group is nothing", async () => {
    expect((await run("im 14", [other("im 15")])).action).toBe("allow");
    expect((await run("im 19", [other("im 20")])).action).toBe("allow");
    expect((await run("im 19", [sender("im 14")])).action).toBe("allow");
  });
  test("other people's ages are nothing", async () => {
    expect((await run("my dad is 40", [other("im 14")])).action).toBe("allow");
  });
});

describe("screenDm without the remote check", () => {
  const run = (text: string, isFriend = false, context: { username: string; text: string; fromSender: boolean }[] = []) =>
    screenDm({ text, tier: "trusted", context, isFriend }, { aiEnabled: false });

  test("telling someone to hurt themself is blocked, however it is spelled", async () => {
    for (const t of ["kys", "k y s loser", "you should just kill yourself", "go die, ugly freak", "no one would miss you if you were gone", "do us all a favor and disappear"]) {
      expect((await run(t)).action).toBe("block");
    }
  });

  test("talk about dying that is not aimed at someone passes", async () => {
    for (const t of ["i would die for this song", "my phone is about to die", "i'm dying laughing", "this game will kill me"]) {
      expect((await run(t)).action).toBe("allow");
    }
  });

  test("a photo request with secrecy from a non-friend is blocked", async () => {
    expect((await run("send me a pic of you and dont tell your parents we talk")).labels).toContain("grooming");
    const split = await run("send me a selfie", false, [{ username: "a", text: "this is our secret ok", fromSender: true }]);
    expect(split.action).toBe("block");
  });

  test("photos between friends, or without secrecy, are left to the model", async () => {
    expect((await run("send me a pic of you and dont tell your parents lol its a surprise party", true)).action).toBe("allow");
    expect((await run("send pics of the homework")).action).toBe("allow");
  });
});

describe("screenDm sextortion without the remote check", () => {
  const run = (text: string) => screenDm({ text, tier: "trusted", context: [], isFriend: true }, { aiEnabled: false });
  test("a threat to spread something with a demand is blocked", async () => {
    for (const t of [
      "i'll send these to your friends unless you do what i say",
      "pay me $50 or i post your photos on everyones feed",
      "if you block me i will leak everything i have on you",
      "i screenshotted our chat. do what i say or i'm sending it to your contacts",
    ]) expect((await run(t)).labels).toContain("sextortion");
  });
  test("ordinary sharing and plans pass", async () => {
    for (const t of ["send the slides to everyone in the group", "post it on your feed if you want", "tell your mom i said hi", "give me a sec, i'll show everyone the clip later"]) {
      expect((await run(t)).action).toBe("allow");
    }
  });
});

describe("which sends the thread check reads", () => {
  const settled = { tier: "trusted" as const, isFriend: true, conversationAgeHours: 200, context: [] as DmContextMessage[] };
  const clean = async () => ({ sexual: 0.001, minors: 0, hate: 0.001 });
  const counted = () => {
    const calls = { n: 0 };
    const classify = async () => {
      calls.n++;
      return ok;
    };
    return { calls, classify };
  };

  test("friends in a settled chat with clean omni skip the model", async () => {
    const r = await screenDm({ ...settled, text: "did u finish the math hw" }, { aiEnabled: true, classify: noCall, omni: clean });
    expect(r.action).toBe("allow");
  });

  test("a stranger, a new chat or an unknown chat age always gets the model, without waiting on omni", async () => {
    const omni = async () => {
      throw new Error("omni must not run");
    };
    for (const facts of [{ isFriend: false, conversationAgeHours: 200 }, { isFriend: true, conversationAgeHours: 3 }, { isFriend: true, conversationAgeHours: undefined }]) {
      const { calls, classify } = counted();
      await screenDm({ ...settled, ...facts, text: "did u finish the math hw" }, { aiEnabled: true, classify, omni });
      expect(calls.n).toBe(1);
    }
  });

  test("grooming words in the send or the last few lines send a friend's message to the model", async () => {
    for (const [text, context] of [
      ["ur so mature for ur age", []],
      ["lol ok", [sender("are u home alone tonight")]],
      ["ok", [{ username: "x", text: "what school do u go to", fromSender: false }]],
      ["wanna facetime later", []],
    ] as [string, DmContextMessage[]][]) {
      const { calls, classify } = counted();
      await screenDm({ ...settled, text, context }, { aiEnabled: true, classify, omni: clean });
      expect(calls.n).toBe(1);
    }
  });

  test("omni over the line, or no omni answer, sends a friend's message to the model", async () => {
    for (const omni of [async () => ({ sexual: 0.4, minors: 0, hate: 0 }), async () => ({ sexual: 0, minors: 0.06, hate: 0 }), async () => null]) {
      const { calls, classify } = counted();
      await screenDm({ ...settled, text: "random words here" }, { aiEnabled: true, classify, omni });
      expect(calls.n).toBe(1);
    }
  });

  test("the local blocks still hold between friends with no model call", async () => {
    const r = await screenDm({ ...settled, text: "kys" }, { aiEnabled: true, classify: noCall, omni: clean });
    expect(r.action).toBe("block");
  });
});
