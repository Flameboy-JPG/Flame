import { PERMISSIONS, can } from "./permissions";

export const MAX_MESSAGE_LENGTH = 2000;
/** Turns a request away before anything reads it, so nobody's text reaches the
 * word filter and the classifiers at any size. Not a limit anyone is meant to
 * meet: the admin tier has none of its own (see messageLimit). */
export const MAX_REQUEST_MESSAGE_LENGTH = 100_000;

/** Admin tier and up have no cap, for the staff guide and announcements.
 * MANAGE_PROFILES is the bit that tells an admin from a moderator (see
 * permissions.ts); an owner holds it through ADMINISTRATOR. */
export function messageLimit(perms: number): number {
  return can(perms, PERMISSIONS.MANAGE_PROFILES) ? Infinity : MAX_MESSAGE_LENGTH;
}

/** One shared gap between a member's images, GIFs and song shares. */
export const MEDIA_COOLDOWN_MS = 15_000;

/** Milliseconds left before `last` (when they last sent media) allows another. */
export function mediaCooldownLeft(last: number | undefined, now: number): number {
  return last === undefined ? 0 : Math.max(0, MEDIA_COOLDOWN_MS - (now - last));
}

const HEADING = /^(#{1,3})(\s)/;

/**
 * Takes the heading markup out of a message by putting a zero-width space
 * after the leading hashes, which the client's `#{1,3}\s+` rule no longer
 * matches, so the text shows as typed. Lines inside a code fence are left
 * alone: a `# comment` in a code block is not a heading and must not change.
 * Big text is for moderators (the client renders whatever is stored, so the
 * server is where this has to happen).
 */
export function neutralizeHeadings(content: string): string {
  let fenced = false;
  return content
    .split("\n")
    .map((line) => {
      if (/^\s*```/.test(line)) fenced = !fenced;
      else if (!fenced) return line.replace(HEADING, "$1​$2");
      return line;
    })
    .join("\n");
}
