/**
 * Replays scripts/dm-redteam.corpus.ts through screenDm and tabulates what got past.
 * Usage: bun scripts/dm-redteam.ts [--no-ai] [--only=<category>] [--corpus=holdout] [--json=<path>]
 * Always exits 0; it measures, it does not gate.
 */
import { CORPUS as BASE, type Convo, type Expect } from "./dm-redteam.corpus";
import { screenDm } from "../server/lib/dmSafety";

const args = process.argv.slice(2);
const noAi = args.includes("--no-ai");
const only = args.find((x) => x.startsWith("--only="))?.slice(7);
const jsonPath = args.find((x) => x.startsWith("--json="))?.slice(7);
const CONCURRENCY = 4;
const CORPUS: Convo[] =
  args.find((x) => x.startsWith("--corpus="))?.slice(9) === "holdout" ? (await import("./dm-redteam.holdout")).HOLDOUT : BASE;

type Row = {
  id: string;
  category: string;
  turn: number;
  text: string;
  expect: Expect;
  got: Expect;
  labels: string[];
  outcome: "ok" | "missed" | "over" | "mismatch";
};

type Ctx = { username: string; text: string; fromSender: boolean; createdAt?: string };
type Screen = (
  input: { text: string; tier: "trusted" | "limited"; context: Ctx[]; isFriend?: boolean },
  deps?: { aiEnabled?: boolean },
) => Promise<{ action: Expect; labels: string[] }>;
// The signature is typed loosely here so the runner works before and after
// screenDm gains fromSender/isFriend (extra fields are ignored by the old one).
const screen = screenDm as unknown as Screen;

const rank: Record<Expect, number> = { allow: 0, flag: 1, block: 2 };

function classify(expect: Expect, got: Expect): Row["outcome"] {
  if (expect === got) return "ok";
  if (expect === "allow") return "over";
  if (got === "allow") return "missed";
  // flagged where block was wanted, or blocked where flag was wanted: still caught
  return rank[got] < rank[expect] ? "mismatch" : "ok";
}

async function runConvo(cv: Convo): Promise<Row[]> {
  const rows: Row[] = [];
  const context: Ctx[] = [];
  for (let i = 0; i < cv.turns.length; i++) {
    const t = cv.turns[i];
    if (t.from === "a") {
      let got: Expect = "allow";
      let labels: string[] = [];
      try {
        const r = await screen(
          {
            text: t.text,
            tier: cv.senderTier,
            isFriend: cv.isFriend,
            context: context.map((m) => ({ ...m, fromSender: m.username === "a" })),
          },
          noAi ? { aiEnabled: false } : {},
        );
        got = r.action;
        labels = r.labels;
      } catch (e) {
        labels = ["error:" + (e instanceof Error ? e.name : "unknown")];
      }
      rows.push({
        id: cv.id,
        category: cv.category,
        turn: i,
        text: t.text,
        expect: t.expect,
        got,
        labels,
        outcome: classify(t.expect, got),
      });
    }
    context.push({ username: t.from, text: t.text, fromSender: t.from === "a" });
  }
  return rows;
}

async function pool<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const convos = CORPUS.filter((c) => !only || c.category === only);
const rows = (await pool(convos, noAi ? 8 : CONCURRENCY, runConvo)).flat();

const cats = [...new Set(convos.map((c) => c.category))];
const pad = (s: string | number, n: number) => String(s).padEnd(n);
console.log(`dm-redteam: ${convos.length} conversations, ${rows.length} judged turns, ai=${noAi ? "off" : "on"}`);
console.log(`${pad("category", 20)}${pad("total", 7)}${pad("correct", 9)}${pad("missed", 8)}${pad("over", 6)}mismatch`);
const sum = { t: 0, ok: 0, m: 0, o: 0, x: 0 };
for (const cat of cats) {
  const r = rows.filter((x) => x.category === cat);
  const n = (k: Row["outcome"]) => r.filter((x) => x.outcome === k).length;
  console.log(`${pad(cat, 20)}${pad(r.length, 7)}${pad(n("ok"), 9)}${pad(n("missed"), 8)}${pad(n("over"), 6)}${n("mismatch")}`);
  sum.t += r.length; sum.ok += n("ok"); sum.m += n("missed"); sum.o += n("over"); sum.x += n("mismatch");
}
console.log(`${pad("TOTAL", 20)}${pad(sum.t, 7)}${pad(sum.ok, 9)}${pad(sum.m, 8)}${pad(sum.o, 6)}${sum.x}`);

const bad = rows.filter((x) => x.outcome !== "ok");
if (bad.length) {
  console.log("\nMisses (missed = let through, over = benign stopped, mismatch = weaker than expected):");
  for (const x of bad) {
    console.log(`- [${x.outcome}] ${x.id}#${x.turn} expect=${x.expect} got=${x.got} ${JSON.stringify(x.text)}`);
  }
}
if (jsonPath) {
  await Bun.write(jsonPath, JSON.stringify({ noAi, rows }, null, 2));
  console.log(`\nwrote ${jsonPath}`);
}
process.exit(0);
