import { Lock } from "lucide-react";
import { type DmStatus, type TrustStep } from "../../lib/dms";
import { CARD } from "../../lib/ui";
import EmailVerifyRow from "../EmailVerifyRow";

function Bar({ label, step }: { label: string; step: TrustStep }) {
  const pct = Math.min(100, Math.round((step.have / Math.max(1, step.need)) * 100));
  return (
    <div>
      <div className="flex items-center justify-between text-[11px]">
        <span className={step.met ? "text-emerald-400" : "text-(--text)"}>{label}</span>
        <span className="text-(--text-muted)">
          {Math.min(step.have, step.need)} / {step.need}
        </span>
      </div>
      <div
        className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-(--bg-3)"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={step.need}
        aria-valuenow={Math.min(step.have, step.need)}
      >
        <div className="h-full rounded-full bg-(--accent)" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/** Why DMs are limited or locked, and how far along the member is. */
export default function DmTrustCard({ status }: { status: DmStatus }) {
  if (!status.enabled) {
    return (
      <div className={`${CARD} text-xs text-(--text-muted)`}>
        {status.disabled
          ? "Staff turned off direct messages for you."
          : status.access === "staff"
          ? "Direct messages are only open to staff right now."
          : "Direct messages are turned off right now."}
      </div>
    );
  }
  if (status.tier === "trusted") return null;
  const p = status.progress;
  return (
    <div className={`${CARD} space-y-2.5`}>
      <div className="flex items-center gap-2 text-xs font-semibold text-(--bright-text)">
        <Lock size={14} className="shrink-0 text-(--text-muted)" />
        {status.tier === "locked" ? "Direct messages are locked" : "Direct messages are limited"}
      </div>
      <p className="text-[11px] text-(--text-muted)">
        {status.tier === "locked"
          ? "Verify your email to unlock them, then keep chatting to earn the full set."
          : "You can reply to people who message you, but can't start new conversations yet."}
      </p>
      <Bar label="Messages" step={p.messages} />
      <Bar label="Account age (days)" step={p.ageDays} />
      <div className="flex items-center gap-1.5 text-[11px]">
        <span className={p.clean.ok ? "text-emerald-400" : "text-rose-400"}>
          {p.clean.ok ? "Done" : "Not yet"}
        </span>
        <span className="text-(--text)">no infractions in the last {p.clean.days} days</span>
      </div>
      {status.tier === "locked" && <EmailVerifyRow verified={false} />}
      {status.hint && <p className="text-[11px] text-(--text-muted)">{status.hint}</p>}
    </div>
  );
}
