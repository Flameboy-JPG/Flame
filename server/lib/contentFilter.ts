/**
 * Hard-block content filter for chatrooms.
 *
 * It *refuses* the send — the message never lands. Reserved for content the
 * room shouldn't carry at all (sexual roleplay / cybersex, explicit
 * solicitation), not for judging intent.
 *
 * Written to be over-specific on purpose. General mentions of sex, sexuality,
 * dating, LGBTQ+ identity, sex ed, or venting must pass. What gets blocked is
 * the shape of the thing — action-asterisks in a sexual register, direct
 * solicitation of ERP/sexting, explicit sexual acts targeted at "you".
 */

export type ContentBlockReason = "sexual_roleplay" | "sexual_solicitation";

const NEAR = "[^.?!\\n]{0,30}";

// Words that only really appear in an ERP / sexting register. Not a slur or
// profanity list — those don't belong in a block filter.
const EROTIC_ACTIONS =
  "moan|moans|moaning|orgasm|climax|climaxes|cum|cums|cumming|jerk\\s*off|" +
  "undress|undresses|strip|strips|stripping|thrust|thrusts|thrusting|" +
  "grind|grinds|grinding|ride|rides|riding|lick|licks|licking|suck|sucks|sucking|" +
  "finger|fingers|fingering|penetrat\\w+|deepthroat\\w*|blowjob|handjob|" +
  "spread\\s+(?:your|ur|my)\\s+legs|bend\\s+(?:you|u)\\s+over|" +
  "eat\\s+(?:you|u)\\s+out|cream\\s?pie";

const EROTIC_BODY =
  "pussy|clit|cock|dick|cocks|boobs|tits|nipples?|asshole|butthole";

const PATTERNS: Array<{ reason: ContentBlockReason; re: RegExp; label: string }> = [
  // Direct solicitation — these are the phrases you use when you're asking
  // for it, not describing it. Almost no legitimate false positives.
  {
    reason: "sexual_solicitation",
    label: "erp_request",
    re: new RegExp(
      "\\b(?:wanna|want\\s+to|want\\s+a|down\\s+to|dtf)\\s+" +
        "(?:erp|rp|sext|cyber|cybersex|fuck|hookup)\\b" +
        // Ends on a word boundary so "sextortion", "cyberbullying" and
        // "cybersecurity" are not read as asking for it.
        "|\\b(?:e[-\\s]?sex|e[-\\s]?rp|cyber(?:sex)?|sext(?:ing)?|phone\\s+sex)\\b\\s*\\??" +
        "|\\bsext\\s+me\\b" +
        "|\\blet'?s\\s+(?:erp|rp|sext|cyber|fuck)\\b" +
        "|\\brp\\s+(?:as|smth|something)\\s+sexual\\b",
      "i",
    ),
  },

  // Asterisk-wrapped erotic actions: the tell-tale ERP style. `*moans*`,
  // `*undresses you*`, `*grinds against you*`. Non-erotic action-emote uses
  // ("*shrugs*", "*hides face*") don't match this list at all.
  {
    reason: "sexual_roleplay",
    label: "action_emote_erotic",
    re: new RegExp(
      "(?:\\*|_)\\s*(?:" + EROTIC_ACTIONS + ")" + NEAR + "(?:\\*|_)",
      "i",
    ),
  },

  // Explicit sexual acts described toward the other party. Second-person
  // targeting is what makes this ERP rather than someone venting or joking.
  {
    reason: "sexual_roleplay",
    label: "explicit_second_person",
    re: new RegExp(
      "\\b(?:" + EROTIC_ACTIONS + ")\\b" + NEAR +
        "\\b(?:you|u|ur|your)\\b" +
        "|\\b(?:cum|nut)\\s+(?:on|in|inside)\\s+(?:you|u|ur|your)\\b" +
        "|\\b(?:eat|suck|lick|ride|finger|touch)\\s+(?:your|ur)\\s+(?:" + EROTIC_BODY + ")\\b" +
        "|\\b(?:show|send)\\s+me\\s+(?:your|ur)\\s+(?:" + EROTIC_BODY + ")\\b",
      "i",
    ),
  },

  // Explicit body-part descriptions in first person aimed at another user.
  {
    reason: "sexual_roleplay",
    label: "explicit_first_person",
    re: new RegExp(
      "\\bmy\\s+(?:hard\\s+)?(?:" + EROTIC_BODY + ")\\s+" +
        "(?:is|feels|throb\\w*|drip\\w*|wet|hard|swollen|inside|in\\s+(?:you|u|ur))\\b" +
        "|\\bi'?m\\s+(?:so\\s+)?(?:hard|wet|horny|dripping)\\b",
      "i",
    ),
  },
];

/**
 * Returns null if the text is fine, or a reason/label if it must be refused.
 * Intended to run cheaply on every message. Failure mode is fail-open — if
 * something throws, the message goes through rather than blocking indefinitely.
 */
export function checkForbiddenContent(text: string | null | undefined): {
  reason: ContentBlockReason;
  label: string;
} | null {
  if (!text) return null;
  try {
    for (const p of PATTERNS) {
      if (p.re.test(text)) return { reason: p.reason, label: p.label };
    }
  } catch {
    /* fail open */
  }
  return null;
}

/* -------------------------------------------------------- AI suspicion --- */

// Lighter list — signals that *might* be sexual roleplay but aren't
// conclusive on their own. Matching here doesn't block; it only earns a call
// to the classifier. Kept short: adding a term here means paying to classify
// every message that mentions it.
// Every term here costs a blocking model call on any message containing it, so
// the bar is "this word is almost never used outside a sexual register".
//
// An earlier version included `hot`, `rp`, `kiss`, `touch`, `whisper`, `bite`
// and — worst of all — a bare `*text*` / `_text_` alternative, which is just
// markdown. That matched a large fraction of ordinary chat and put a gpt-4o
// call in front of it. Do not re-add a term without checking how often it
// appears in normal conversation first.
const SUSPICION_RE = new RegExp(
  "\\b(?:horny|slutty|nudes?|sext\\w*|cybersex|erp|smut|lewd|nsfw|" +
    EROTIC_BODY +
    ")\\b" +
    // Asterisk-wrapped actions only when the verb inside is already erotic —
    // plain markdown emphasis and ordinary action emotes must not match.
    "|(?:\\*|_)[^*_\\n]{0,30}\\b(?:" +
    EROTIC_ACTIONS +
    ")\\b[^*_\\n]{0,30}(?:\\*|_)",
  "i",
);

const SUSPICION_LEN_MAX = 1200;

/** Returns true if the message has any sexual/roleplay signal worth asking
 * the model about. Very fast; the actual AI call happens in the caller. */
export function hasSuspicionSignal(text: string | null | undefined): boolean {
  if (!text || text.length > SUSPICION_LEN_MAX) return false;
  try {
    return SUSPICION_RE.test(text);
  } catch {
    return false;
  }
}

/** User-facing copy shown when a send is refused. Deliberately non-shaming;
 * doesn't accuse, doesn't repeat the tripped phrase, doesn't invite negotiation. */
export function refusalMessage(reason: ContentBlockReason): string {
  if (reason === "sexual_solicitation") {
    return "This site doesn't allow sexual roleplay or hookup requests. Try somewhere else.";
  }
  return "That reads as sexual roleplay, which isn't allowed here. Message not sent.";
}
