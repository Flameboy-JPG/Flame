// The command palette's catalog and its search. The palette itself
// (src/components/CommandPalette.tsx) only draws what rankCommands returns;
// what a feature can do from Ctrl+K is registered here, so a new feature adds
// its commands with registerCommands() instead of editing the palette.

import type { LucideIcon } from "lucide-react";

export interface Command {
  /** Unique across the palette; also what recent picks are remembered by. */
  id: string;
  title: string;
  /** Shown muted after the title: a URL, a shortcut, what it does. */
  hint?: string;
  /** Heading it is grouped under while nothing is typed. */
  group: string;
  icon?: LucideIcon;
  /** Extra words it should be found by. */
  keywords?: string[];
  run: () => void;
}

/** Builds the commands a feature offers right now. Called each time the
 * palette opens and on every keystroke, so it reads live state. */
export type CommandProvider = (query: string) => Command[];

const providers = new Set<CommandProvider>();

export function registerCommands(provider: CommandProvider): () => void {
  providers.add(provider);
  return () => {
    providers.delete(provider);
  };
}

export function registeredCommands(query: string): Command[] {
  return [...providers].flatMap((p) => p(query));
}

/**
 * How well `query` matches `text`, 0 for no match. Every query character has
 * to appear in order (so "gm" finds "Games"); a match at the start, at the
 * start of a word, or in one unbroken run scores higher, so the obvious result
 * is first without the list needing any per-command weights.
 */
export function matchScore(query: string, text: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const t = text.toLowerCase();
  if (t === q) return 1000;
  if (t.startsWith(q)) return 800 - t.length;
  const at = t.indexOf(q);
  if (at >= 0) return (/[\s\-/.:]/.test(t[at - 1] ?? " ") ? 600 : 400) - at;
  let score = 0;
  let from = 0;
  let prev = -2;
  for (const ch of q) {
    const i = t.indexOf(ch, from);
    if (i < 0) return 0;
    score += i === prev + 1 ? 6 : /[\s\-/.:]/.test(t[i - 1] ?? " ") ? 4 : 1;
    prev = i;
    from = i + 1;
  }
  return score;
}

function commandScore(query: string, c: Command): number {
  const title = matchScore(query, c.title);
  const words = Math.max(0, ...(c.keywords ?? []).map((k) => matchScore(query, k) * 0.8));
  const hint = c.hint ? matchScore(query, c.hint) * 0.5 : 0;
  return Math.max(title, words, hint);
}

/**
 * The commands to show for `query`, best first. With nothing typed it keeps
 * the given order (each group as the caller listed it), with recent picks
 * moved to the top.
 */
export function rankCommands(query: string, commands: Command[], recent: string[] = []): Command[] {
  if (!query.trim()) {
    const byId = new Map(commands.map((c) => [c.id, c]));
    const first = recent.map((id) => byId.get(id)).filter((c): c is Command => !!c);
    const seen = new Set(first.map((c) => c.id));
    return [...first, ...commands.filter((c) => !seen.has(c.id))];
  }
  return commands
    .map((c, i) => ({ c, i, s: commandScore(query, c) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.c);
}

/** Picks kept for the empty palette, newest first, at most `max`. */
export function rememberPick(recent: string[], id: string, max = 5): string[] {
  return [id, ...recent.filter((r) => r !== id)].slice(0, max);
}
