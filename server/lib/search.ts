import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

/**
 * Case-insensitive "contains this substring" match, safe for needles that
 * contain LIKE metacharacters.
 *
 * This exists because escaping the needle and emitting the ESCAPE clause have
 * to happen together, and they kept getting separated. Three call sites built
 * a `%...%` pattern that backslash-escaped % and _ but then passed it to a
 * bare LIKE. SQLite only treats a backslash as an escape character when the
 * comparison says `ESCAPE '\'` — without it the backslash is just a literal,
 * so searching for a username containing an underscore looked for a name
 * with a literal `\_` in it and returned nothing at all.
 *
 * Build the condition through this helper rather than assembling a pattern by
 * hand, so the two halves cannot drift apart again.
 */
export function likeContains(expr: SQLWrapper, needle: string): SQL {
  // The backslash has to be escaped first, or escaping % and _ would go on to
  // escape the backslashes this pass just introduced.
  const pattern = `%${needle.toLowerCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  // The `\\` is a single backslash once the template literal is evaluated, so
  // SQLite sees `escape '\'`. Writing `'\'` here would emit an escaped quote
  // and SQLite would reject the empty escape expression.
  return sql`lower(${expr}) like ${pattern} escape '\\'`;
}
