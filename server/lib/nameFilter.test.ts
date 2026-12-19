import { expect, test } from "bun:test";
import { compileNameRules, nameHitsRules } from "./nameFilter";
import type { FilterRule } from "./wordFilter";

const rule = (word: string, action: FilterRule["action"] = null): FilterRule => ({
  word,
  action,
  match: "auto",
});

test("longer words are caught glued inside a name", () => {
  const rules = compileNameRules([rule("badword")]);
  for (const name of ["xXbadwordXx", "badword123", "the_b4dw0rd", "Mr BadWord", "BADWORD"])
    expect(nameHitsRules(name, rules, "block")).toBe(true);
  expect(nameHitsRules("goodword", rules, "block")).toBe(false);
});

test("three-letter words only count as a whole word", () => {
  const rules = compileNameRules([rule("ass")]);
  for (const name of ["classic", "passion", "bass_player", "Glass"])
    expect(nameHitsRules(name, rules, "block")).toBe(false);
  for (const name of ["ass", "the_ass", "a$$"]) expect(nameHitsRules(name, rules, "block")).toBe(true);
});

test("phrases match with or without the space", () => {
  const rules = compileNameRules([rule("bad word")]);
  for (const name of ["Bad Word", "bad_word", "xbadwordx"])
    expect(nameHitsRules(name, rules, "block")).toBe(true);
});

test("flag-only words let a name through", () => {
  const rules = compileNameRules([rule("badword", "flag"), rule("worse", null)]);
  expect(nameHitsRules("badword", rules, "block")).toBe(false);
  expect(nameHitsRules("worse", rules, "flag")).toBe(false);
  expect(nameHitsRules("worse", rules, "censor")).toBe(true);
});
