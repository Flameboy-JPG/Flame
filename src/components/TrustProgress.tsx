import { useEffect, useState } from "react";
import { Check, Circle } from "lucide-react";
import { authHeaders, getSessionToken } from "../lib/session";

type Step = { have: number; need: number; met: boolean };

type Trust = {
  trusted: boolean;
  via: "staff" | "granted" | "earned" | null;
  override: "granted" | "revoked" | null;
  progress: { messages: Step; ageDays: Step; clean: { ok: boolean; days: number } };
};

const CHIP = "rounded-chip px-2 py-0.5 text-[10px] font-semibold";
// Image uploads have their own Plus check on the server, so don't promise
// them to everyone who gets trusted.
const UNLOCKS = "send GIFs, upload images (with Plus) and post in trusted-only channels";

function Requirement({
  met,
  label,
  value,
  step,
}: {
  met: boolean;
  label: string;
  value?: string;
  step?: Step;
}) {
  return (
    <li>
      <div className="flex items-center gap-2 text-xs">
        {met ? (
          <Check size={14} className="shrink-0 text-emerald-400" />
        ) : (
          <Circle size={14} className="shrink-0 text-(--text-muted)" />
        )}
        <span className={met ? "text-(--bright-text)" : "text-(--text)"}>{label}</span>
        {!met && value && <span className="ml-auto shrink-0 text-(--text-muted)">{value}</span>}
      </div>
      {!met && step && (
        <div
          // --bg-3, not the --bg-2 the Achievements bar uses: this row sits on
          // the page background, where an empty --bg-2 track can't be seen.
          className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-(--bg-3)"
          role="progressbar"
          aria-valuenow={Math.min(step.have, step.need)}
          aria-valuemin={0}
          aria-valuemax={step.need}
          aria-label={label}
        >
          <div
            className="h-full rounded-full bg-(--accent)"
            style={{ width: `${Math.min(100, Math.round((step.have / step.need) * 100))}%` }}
          />
        </div>
      )}
    </li>
  );
}

// A row on the profile's Account section, beside Account standing: that one
// says what is limiting the account, this one says what is still missing
// before images and the trusted-only channels open up.
export default function TrustProgressRow() {
  const [trust, setTrust] = useState<Trust | null>(null);

  useEffect(() => {
    if (!getSessionToken()) return;
    let cancelled = false;
    fetch("/api/me/trust", { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d) setTrust(d);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  if (!trust) return null;
  const { messages, ageDays, clean } = trust.progress;
  const done = [messages.met, ageDays.met, clean.ok].filter(Boolean).length;
  // A revocation beats an earned status, so the checklist would only mislead.
  const revoked = !trust.trusted && trust.override === "revoked";

  const chip = trust.trusted
    ? { label: "Trusted", className: `${CHIP} bg-emerald-500/15 text-emerald-400` }
    : revoked
      ? { label: "Turned off by staff", className: `${CHIP} bg-rose-500/15 text-rose-400` }
      : { label: `${done} of 3`, className: `${CHIP} bg-(--accent)/15 text-(--accent)` };

  const subtitle =
    trust.via === "staff"
      ? "Staff are always trusted."
      : trust.via === "granted"
        ? `Staff marked your account as trusted, so you can ${UNLOCKS}.`
        : trust.via === "earned"
          ? `You can ${UNLOCKS}.`
          : revoked
            ? "Staff have turned this off for your account."
            : `Trusted members can ${UNLOCKS}. You need all three:`;

  return (
    <div className="p-4">
      <p className="flex items-center gap-2 text-xs font-medium text-(--bright-text)">
        Trusted member <span className={chip.className}>{chip.label}</span>
      </p>
      <p className="text-xs text-(--text-muted) mt-0.5">{subtitle}</p>

      {!trust.trusted && !revoked && (
        <ul className="mt-3 space-y-2.5">
          <Requirement
            met={messages.met}
            label="Messages in channels (DMs don't count)"
            value={`${messages.have.toLocaleString()} / ${messages.need.toLocaleString()}`}
            step={messages}
          />
          <Requirement
            met={ageDays.met}
            label={`Account older than ${ageDays.need} days`}
            value={`${ageDays.have} / ${ageDays.need} days`}
            step={ageDays}
          />
          {/* ponytail: no "clean again in N days" countdown, the endpoint only
              sends ok and the window. Needs the last infraction date from
              getTrust() if members keep asking when. */}
          <Requirement
            met={clean.ok}
            label={`No infractions in the last ${clean.days} days`}
            value="See Account standing"
          />
        </ul>
      )}
    </div>
  );
}
