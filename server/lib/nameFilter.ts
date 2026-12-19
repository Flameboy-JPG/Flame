import { getLockdown } from "./siteSettings";
import {
  compileFilterWords,
  evaluateFilter,
  loadFilterRules,
  type CompiledRule,
  type FilterAction,
  type FilterRule,
} from "./wordFilter";

export const NAME_NOT_ALLOWED = "That name isn't allowed.";

// Names are short and people glue words together ("xXwordXx", "word123"),
// so a rule of this many letters or more matches anywhere in a name.
// Shorter rules stay whole-word, or a three-letter rule would refuse names
// like "classic".
export const NAME_ANYWHERE_MIN_LETTERS = 4;

// Spaces are dropped from both sides, so "bad word" catches "Bad Word",
// "bad_word" and "BadWord" alike.
export function compileNameRules(rules: FilterRule[]): CompiledRule[] {
  return compileFilterWords(
    rules.map((r) => ({ ...r, word: r.word.replace(/\s+/g, "") })),
    {
      match: (r) =>
        [...r.word].filter((ch) => /[\p{L}\p{N}]/u.test(ch)).length >= NAME_ANYWHERE_MIN_LETTERS
          ? "anywhere"
          : "word",
    },
  );
}

// Words set to `flag` let a message through, so they let a name through too.
export function nameHitsRules(
  name: string,
  rules: CompiledRule[],
  defaultAction: FilterAction,
): boolean {
  const verdict = evaluateFilter(name.replace(/\s+/g, ""), rules, defaultAction);
  return !!verdict && verdict.action !== "flag";
}

// Rebuilt whenever the word list's cache hands back a new array, i.e. after
// any edit to the list.
let compiled: { source: FilterRule[]; rules: CompiledRule[] } | null = null;

/** Whether a username or display name the user picked hits the chat word
 * list. False while the filter is switched off, and on any failure: a
 * broken lookup must not stop people signing up. */
export async function nameBlocked(name: string): Promise<boolean> {
  try {
    const settings = await getLockdown();
    if (!settings.wordFilterEnabled) return false;
    const source = await loadFilterRules();
    if (compiled?.source !== source) compiled = { source, rules: compileNameRules(source) };
    return nameHitsRules(name, compiled.rules, settings.wordFilterAction);
  } catch (err) {
    console.error("[filter] name check failed", err);
    return false;
  }
}
