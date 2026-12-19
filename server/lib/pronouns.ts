import { MAX_PRONOUNS_LENGTH } from "../config/constants";

/**
 * Cleans what someone typed into the pronouns field. Null is "cleared".
 * Control and format characters are dropped and runs of whitespace collapsed:
 * the text renders inline beside the name, so a newline or an invisible
 * character would break the row or hide what it says. `tooLong` is checked
 * after cleaning, so padding can't push a short value over.
 */
export function cleanPronouns(raw: string): { value: string | null } | { tooLong: true } {
  const value = raw.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
  if (value.length > MAX_PRONOUNS_LENGTH) return { tooLong: true };
  return { value: value || null };
}
