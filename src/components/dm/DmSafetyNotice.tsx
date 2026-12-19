import { ShieldAlert, ShieldCheck, X } from "lucide-react";
import { BTN_SECONDARY, btnDense } from "../../lib/ui";
import type { DmSafetyKind } from "../../lib/dms";

const SAFETY_TEXT: Record<DmSafetyKind, string> = {
  grooming: "This conversation has signs of someone trying to gain your trust in an unsafe way.",
  off_platform: "This person is asking to move to another app. People sometimes do this to avoid safety tools.",
  age_gap: "This person said they're an adult. Adults asking minors to keep secrets or meet up isn't okay.",
  personal_info: "Be careful sharing where you live or go to school.",
  sextortion: "If someone is threatening you, don't pay or send anything. Block, report, and tell an adult you trust.",
};

const LINK = "font-medium text-(--bright-text) underline-offset-2 hover:underline";

/** Slim one-liner for a 1:1 with someone who isn't a friend. */
export function NonFriendNotice({
  name,
  onBlock,
  onReport,
  onDismiss,
  className = "",
}: {
  name: string;
  onBlock: () => void;
  onReport?: () => void;
  onDismiss?: () => void;
  className?: string;
}) {
  return (
    <div className={`flex items-start gap-2 rounded-lg bg-(--bg-2) px-3 py-1.5 text-[11px] text-(--text-muted) ${className}`}>
      <ShieldCheck size={12} className="mt-0.5 shrink-0" />
      <span className="min-w-0 flex-1">
        You're not friends with @{name}. Never share where you live, your school, or photos — and you can{" "}
        <button type="button" onClick={onBlock} className={LINK}>
          Block
        </button>
        {onReport && (
          <>
            {" "}or{" "}
            <button type="button" onClick={onReport} className={LINK}>
              Report
            </button>
          </>
        )}{" "}
        anytime.
      </span>
      {onDismiss && (
        <button type="button" onClick={onDismiss} aria-label="Dismiss" title="Dismiss" className="shrink-0 hover:text-(--bright-text)">
          <X size={12} />
        </button>
      )}
    </div>
  );
}

/** Calm amber card shown when the server flagged the thread. */
export function FlaggedNotice({
  kind,
  onBlock,
  onReport,
  onOkay,
}: {
  kind: DmSafetyKind;
  onBlock: () => void;
  onReport: () => void;
  onOkay: () => void;
}) {
  return (
    <div role="status" className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3">
      <div className="flex items-start gap-2.5">
        <ShieldAlert size={16} className="mt-0.5 shrink-0 text-amber-400" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold text-amber-400">{SAFETY_TEXT[kind]}</p>
          <p className="mt-1 text-[11px] text-(--text-muted)">Talking to someone you trust helps.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className={btnDense(BTN_SECONDARY)} onClick={onBlock}>
              Block
            </button>
            <button type="button" className={btnDense(BTN_SECONDARY)} onClick={onReport}>
              Report
            </button>
            <button type="button" className={btnDense(BTN_SECONDARY)} onClick={onOkay}>
              I'm okay
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
