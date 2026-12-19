// Minimal outbound-email adapter. Ships with a Resend HTTP backend (single
// env var, free tier is 100/day) and falls back to a noop logger so dev
// works without any provider configured. Swap in SES/SMTP later by adding
// another branch — the callers just want `sendMail`.

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Overrides MAIL_FROM, for the second brand's sender address. */
  from?: string;
}

const RESEND_API_KEY = process.env.RESEND_API_KEY;
const MAIL_FROM = process.env.MAIL_FROM ?? "Cherri <noreply@cherrion.top>";

/** Where a password-reset mail links to, what it calls the site, and who it
 * says it is from, for the site that asked. One backend and one mailbox serve
 * both: Fern's mail goes out from the same address under Fern's name (unless
 * FERN_MAIL_FROM gives it its own) and links to Fern, so nobody who asked on
 * one site is sent to the other. `from` is undefined for Cherri, which leaves
 * sendMail on MAIL_FROM. */
export function resetMailFor(
  fern: boolean,
  env: Record<string, string | undefined> = process.env,
): { name: string; appUrl: string; from: string | undefined } {
  if (!fern) return { name: "Cherri", appUrl: env.APP_URL ?? "https://cherrion.top", from: undefined };
  const shared = env.MAIL_FROM ?? "Cherri <noreply@cherrion.top>";
  return {
    name: "Fern",
    appUrl: env.FERN_APP_URL || "https://fern.best",
    // "Name <address>" keeps its address; a bare address has no name to swap.
    from: env.FERN_MAIL_FROM || shared.replace(/^[^<]*</, "Fern <"),
  };
}

export async function sendMail(msg: MailMessage): Promise<{ ok: boolean; error?: string }> {
  if (!msg.to || !msg.subject || !msg.text) {
    return { ok: false, error: "missing fields" };
  }
  if (RESEND_API_KEY) {
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${RESEND_API_KEY}`,
        },
        body: JSON.stringify({
          from: msg.from || MAIL_FROM,
          to: msg.to,
          subject: msg.subject,
          text: msg.text,
          html: msg.html,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        console.error("[mail] resend error", res.status, body.slice(0, 500));
        return { ok: false, error: `resend ${res.status}` };
      }
      return { ok: true };
    } catch (err) {
      console.error("[mail] resend threw", err);
      return { ok: false, error: "resend threw" };
    }
  }

  // No provider configured — dev-friendly logging only. Callers should NOT
  // treat this as a failure (would leak account existence in the reset flow).
  console.warn(
    `[mail] no provider configured; would send to=${msg.to} subject=${JSON.stringify(msg.subject)}\n${msg.text}`,
  );
  return { ok: true };
}
