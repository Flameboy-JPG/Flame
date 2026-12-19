/**
 * Look up a user's Cherri+ entitlement and the Stripe subscription behind it.
 *
 *   bun run scripts/find-sub.ts --user x8r2
 *   bun run scripts/find-sub.ts --user someone@example.com
 *   bun run scripts/find-sub.ts --user cus_QabcXYZ        # Stripe customer id
 *   bun run scripts/find-sub.ts --user sub_1QabcXYZ       # Stripe subscription id
 *   bun run scripts/find-sub.ts --plus                    # every entitled account
 *   bun run scripts/find-sub.ts --broken                  # paid but NOT entitled
 *   bun run scripts/find-sub.ts --user x8r2 --db /path/to/cherri.db
 *
 * --user matches a username, user id, email, account number, Stripe customer
 * id or Stripe subscription id, so a support ticket can be answered from
 * whatever identifier the customer happened to quote.
 *
 * Read-only: this opens the database readonly and never writes. Safe to run
 * against a live server.
 *
 * PLUS NOW is the same rule the server enforces in hasPlusEntitlement — a
 * badge, an unexpired day-pass, or a live subscription (status active or
 * trialing, with a period end that is either in the future or absent). Role
 * granted Plus is not checked here; it needs a join the support case rarely
 * cares about, and WHY reports the sources this script can see.
 *
 * --broken is the one to reach for on "I paid and got nothing": it lists
 * accounts carrying a Stripe customer id whose entitlement is nonetheless
 * dead, which is what a missed webhook or a lapsed card looks like.
 */
import { Database } from "bun:sqlite";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const argOf = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const USER = argOf("--user");
const ALL_PLUS = args.includes("--plus");
const BROKEN = args.includes("--broken");
const DB_PATH = resolve(argOf("--db") ?? "./server/data/db/cherri.db");

if (!USER && !ALL_PLUS && !BROKEN) {
  console.error("Pass --user <name|email|id|cus_…|sub_…>, or --plus, or --broken.");
  process.exit(1);
}

const db = new Database(DB_PATH, { readonly: true });
const now = new Date().toISOString();

// Mirrors stripeGrantIsLive in server/lib/permissions.ts: status is the gate,
// and a missing period end must not read as expired.
const SUB_LIVE = `stripe_status in ('active','trialing')
  and (stripe_period_end is null or stripe_period_end = '' or stripe_period_end > $now)`;
const PASS_LIVE = `plus_until is not null and plus_until > $now`;
const BADGE_PLUS = `upper(coalesce(badges,'')) like '%PLUS%'
  or upper(coalesce(badges,'')) like '%PREMIUM%'
  or upper(coalesce(badges,'')) like '%CHERRI+%'
  or upper(coalesce(badges,'')) like '%OWNER%'`;

const select = `
  select id, username, email, badges, plus_until,
         stripe_customer_id, stripe_subscription_id,
         stripe_status, stripe_period_end,
         case when (${SUB_LIVE}) or (${PASS_LIVE}) or (${BADGE_PLUS}) then 1 else 0 end as entitled,
         case when ${SUB_LIVE} then 1 else 0 end as sub_live,
         case when ${PASS_LIVE} then 1 else 0 end as pass_live,
         case when ${BADGE_PLUS} then 1 else 0 end as badge_plus
  from users`;

let rows: Record<string, unknown>[];
if (USER) {
  rows = db
    .query(
      `${select}
       where lower(username) = lower($exact)
          or lower(coalesce(email,'')) = lower($exact)
          or id = $exact
          or cast(account_number as text) = $exact
          or stripe_customer_id = $exact
          or stripe_subscription_id = $exact
          or lower(username) like lower($fuzzy)
       order by (lower(username) = lower($exact)) desc
       limit 25`,
    )
    .all({ $now: now, $exact: USER, $fuzzy: `%${USER}%` }) as Record<string, unknown>[];
} else if (BROKEN) {
  rows = db
    .query(
      `${select}
       where stripe_customer_id is not null
         and not ((${SUB_LIVE}) or (${PASS_LIVE}) or (${BADGE_PLUS}))
       order by stripe_period_end desc
       limit 100`,
    )
    .all({ $now: now }) as Record<string, unknown>[];
} else {
  rows = db
    .query(
      `${select} where (${SUB_LIVE}) or (${PASS_LIVE}) or (${BADGE_PLUS})
       order by stripe_period_end desc limit 200`,
    )
    .all({ $now: now }) as Record<string, unknown>[];
}

if (!rows.length) {
  console.log("No match.");
  process.exit(0);
}

console.log(`db: ${DB_PATH}`);
console.log(`now: ${now}\n`);

for (const r of rows) {
  const why = [
    r.sub_live ? "stripe" : null,
    r.pass_live ? "day-pass" : null,
    r.badge_plus ? "badge" : null,
  ].filter(Boolean);
  console.log(`${r.username}  <${r.email ?? "no email"}>  id=${r.id}`);
  console.log(`  PLUS NOW    : ${r.entitled ? "YES" : "no"}${why.length ? `  (via ${why.join(", ")})` : ""}`);
  console.log(`  stripe      : status=${r.stripe_status ?? "-"}  period_end=${r.stripe_period_end ?? "-"}`);
  console.log(`  stripe ids  : customer=${r.stripe_customer_id ?? "-"}  sub=${r.stripe_subscription_id ?? "-"}`);
  console.log(`  day-pass    : ${r.plus_until ?? "-"}`);
  console.log(`  badges      : ${r.badges ?? "-"}`);

  if (r.stripe_customer_id && !r.entitled) {
    console.log(
      `  ⚠ has a Stripe customer id but no live entitlement — check the webhook, or\n` +
        `    open https://dashboard.stripe.com/customers/${r.stripe_customer_id}`,
    );
  }
  if (r.stripe_status && !r.stripe_period_end) {
    console.log(`  ⚠ status set but no period end — Stripe API version mismatch (see periodEndOf)`);
  }
  console.log();
}
console.log(`${rows.length} row(s).`);
