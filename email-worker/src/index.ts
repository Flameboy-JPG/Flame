/**
 * Cloudflare Email Worker — cherrion.top catch-all
 *
 * Receives every email sent to any @cherrion.top address, parses it with
 * postal-mime, and POSTs the result to the Cherri backend which relays it
 * to malq for the RaccoonGame account-creation flow.
 *
 * Secrets (set via `wrangler secret put`):
 *   INBOUND_SECRET  — must match MALQ_INBOUND_SECRET on the backend
 *   BACKEND_URL     — e.g. https://kristenblackburnvolleyballcamps.com
 */

import PostalMime from "postal-mime";

interface Env {
  INBOUND_SECRET: string;
  BACKEND_URL: string;
}

export default {
  async email(message: ForwardableEmailMessage, env: Env, ctx: ExecutionContext): Promise<void> {
    // Buffer the raw stream — it's single-use.
    const raw = await new Response(message.raw).arrayBuffer();
    const parsed = await PostalMime.parse(raw);

    const payload = {
      from: message.from,
      to: message.to,
      subject: parsed.subject ?? message.headers.get("subject") ?? "",
      // Prefer plain text; fall back to HTML stripped of tags.
      body: parsed.text ?? parsed.html?.replace(/<[^>]+>/g, " ") ?? "",
    };

    ctx.waitUntil(
      fetch(`${env.BACKEND_URL}/api/malq-inbound`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-malq-secret": env.INBOUND_SECRET,
        },
        body: JSON.stringify(payload),
      }).then(async (res) => {
        if (!res.ok) {
          console.error(`[email-worker] relay failed ${res.status}: ${await res.text()}`);
        }
      }).catch((e) => {
        console.error("[email-worker] relay error:", e);
      })
    );
  },
} satisfies ExportedHandler<Env>;
