import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Loader2, Sparkles, X } from "lucide-react";
import { checklistDialog } from "../lib/dialog";
import { offerAltBans } from "../lib/modPrompts";
import {
  describe,
  planSteps,
  type AssistPerms,
  type Assistant,
  type Recommendation,
  type StepId,
} from "../lib/reportAssistant";

const VIA = "report_assistant";
// Each request waits up to 80 s server-side before answering 202. Six of
// those covers the slowest primary plus fallback with time to spare.
const MAX_POLLS = 6;

const VERDICT: Record<Recommendation["verdict"], { label: string; className: string }> = {
  violation: { label: "violation", className: "bg-rose-500/20 text-rose-400" },
  no_violation: { label: "no violation", className: "bg-emerald-500/20 text-emerald-400" },
  unclear: { label: "needs a human", className: "bg-amber-500/20 text-amber-400" },
};

const SKIPPED: Record<Exclude<Extract<Assistant, { status: "skipped" }>["reason"], "disabled">, string> = {
  dm: "DM report, not sent to the assistant.",
  nothing_to_judge: "Nothing for the assistant to judge.",
};

export type AppliedReport = {
  id: string;
  status: "resolved" | "dismissed";
  resolvedBy: string | null;
  resolvedAt: string;
};

interface Props {
  report: {
    id: string;
    messageId: number;
    status: string;
    conversationId: string | null;
    reported: { id: string; username: string } | null;
    assistant: Assistant | null;
  };
  /** Ids still pending in the list, so Apply never touches a handled report. */
  pendingIds: Set<string>;
  perms: AssistPerms;
  authHeaders: Record<string, string>;
  onApplied: (reports: AppliedReport[]) => void;
}

type Result = { label: string; ok: boolean; error?: string };

/** The suggestion for one report, waiting through the server's 202s. */
async function fetchAssistant(
  id: string,
  fresh: boolean,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<Assistant> {
  for (let i = 0; i < MAX_POLLS; i++) {
    // Only the first request may start a new run; the rest wait on it.
    const qs = fresh && i === 0 ? "?fresh=1" : "";
    const res = await fetch(`/api/mod/reports/${id}/assist${qs}`, { method: "POST", headers, signal });
    if (res.status === 202) continue;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "The report assistant couldn't answer.");
    return data.assistant;
  }
  throw new Error("The assistant is still thinking. Try again in a minute.");
}

export default function ReportAssistant({ report, pendingIds, perms, authHeaders, onApplied }: Props) {
  const [assistant, setAssistant] = useState<Assistant | null>(report.assistant);
  // A report filed moments ago may still be thinking: the mount effect asks.
  const [loading, setLoading] = useState(!report.assistant && report.status === "pending");
  const [error, setError] = useState("");
  /** Why Apply has nothing to do for this staff member. */
  const [note, setNote] = useState("");
  const [open, setOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const [results, setResults] = useState<Result[] | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Settles one fetchAssistant call. State is set only in the callbacks, so
  // the mount effect may start one; a newer call aborts the older one.
  const run = useCallback(
    (fresh: boolean) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      void fetchAssistant(report.id, fresh, authHeaders, ctrl.signal).then(
        (next) => {
          if (ctrl.signal.aborted) return;
          setAssistant(next);
          setLoading(false);
        },
        (e) => {
          if (ctrl.signal.aborted) return;
          setError(e instanceof Error ? e.message : "The report assistant couldn't answer.");
          setLoading(false);
        },
      );
    },
    [report.id, authHeaders],
  );

  const ask = (fresh: boolean) => {
    setLoading(true);
    setError("");
    setNote("");
    run(fresh);
  };

  useEffect(() => {
    if (!report.assistant && report.status === "pending") run(false);
    return () => abortRef.current?.abort();
    // Mount only: re-asking on every parent render would re-poll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const apply = async (rec: Recommendation, otherReportIds: string[]) => {
    const target = report.reported;
    if (!target) return;
    const others = otherReportIds.filter((id) => id !== report.id && pendingIds.has(id));
    const { steps, notes } = planSteps(rec, { username: target.username, perms, otherReportIds: others });
    if (!steps.length) {
      setNote(notes.join(" ") || "Nothing to apply.");
      return;
    }
    const picked = await checklistDialog({
      title: "Apply suggestion",
      message: [rec.summary, "", ...rec.why.map((w) => `• ${w}`), ...(notes.length ? ["", ...notes] : [])].join(
        "\n",
      ),
      options: steps.map((s) => ({ value: s.id, label: s.label, sub: s.sub })),
      confirmText: "Apply",
    });
    if (!picked?.length) return;

    setApplying(true);
    setError("");
    const out: Result[] = [];
    const ran: StepId[] = [];
    const applied: AppliedReport[] = [];
    const room = report.conversationId;
    const jsonHeaders = { ...authHeaders, "Content-Type": "application/json" };
    const fail = async (res: Response) => {
      const data = await res.json().catch(() => ({}));
      return new Error(data.error || "Failed");
    };
    // Resolve and dismiss take no body; `via` rides in the query string.
    const close = async (id: string, action: "resolve" | "dismiss") => {
      const res = await fetch(`/api/mod/reports/${id}/${action}?via=${VIA}`, {
        method: "POST",
        headers: authHeaders,
      });
      if (!res.ok) throw await fail(res);
      const data = await res.json().catch(() => ({}));
      applied.push({
        id,
        status: action === "resolve" ? "resolved" : "dismissed",
        resolvedBy: data.resolvedBy ?? null,
        resolvedAt: data.resolvedAt ?? new Date().toISOString(),
      });
    };
    let alts: { id: string; username: string; display?: string | null }[] | undefined;

    for (const step of steps.filter((s) => picked.includes(s.id))) {
      try {
        if (step.id === "punish" && rec.action.kind !== "none") {
          const a = rec.action;
          const body =
            a.kind === "warn"
              ? { userId: target.id, reason: a.reason, room, via: VIA }
              : a.kind === "timeout"
                ? { userId: target.id, minutes: a.minutes, reason: a.reason, room, via: VIA }
                : { userId: target.id, days: a.days, reason: a.reason, noAppeal: a.noAppeal, room, via: VIA };
          const kind = a.kind === "timeout" ? "mute" : a.kind;
          const res = await fetch(`/api/mod/${kind}`, {
            method: "POST",
            headers: jsonHeaders,
            body: JSON.stringify(body),
          });
          if (!res.ok) throw await fail(res);
          if (a.kind === "ban") alts = (await res.json().catch(() => ({}))).altSuggestions;
        } else if (step.id === "delete") {
          const res = await fetch(`/api/chat/messages/${report.messageId}?via=${VIA}`, {
            method: "DELETE",
            headers: authHeaders,
          });
          // Already gone is what this step wanted.
          if (!res.ok && res.status !== 404) throw await fail(res);
        } else if (step.id === "report" && rec.report !== "leave_open") {
          await close(report.id, rec.report);
        } else if (step.id === "others") {
          for (const id of others) await close(id, "resolve");
        }
        out.push({ label: step.label, ok: true });
        ran.push(step.id);
      } catch (e) {
        // Stop here: a report closed after its punishment failed would hide
        // that nothing happened.
        out.push({ label: step.label, ok: false, error: e instanceof Error ? e.message : "Failed" });
        break;
      }
    }
    setResults(out);
    setApplying(false);
    if (applied.length) onApplied(applied);
    // The one entry that says what was suggested and what this staff member
    // actually did with it; the server describes the suggestion itself.
    void fetch(`/api/mod/reports/${report.id}/assist/applied`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ offered: steps.map((s) => s.id), picked, ran }),
    }).catch(() => {});
    if (rec.action.kind === "ban" && alts?.length)
      await offerAltBans(
        target.username,
        {
          days: rec.action.days || undefined,
          reason: rec.action.reason,
          noAppeal: rec.action.noAppeal,
          show: { announce: true, audit: true },
        },
        alts,
        authHeaders,
        room,
        VIA,
      );
  };

  if (results)
    return (
      <ul className="mt-2 space-y-1 rounded-lg border border-(--border-4) bg-(--bg-1) p-2 text-xs">
        {results.map((r) => (
          <li key={r.label} className="flex items-start gap-2">
            {r.ok ? (
              <Check size={14} className="mt-px shrink-0 text-emerald-400" />
            ) : (
              <X size={14} className="mt-px shrink-0 text-rose-400" />
            )}
            <span className="min-w-0 text-(--text)">
              {r.label}
              {r.error && <span className="text-rose-400"> · {r.error}</span>}
            </span>
          </li>
        ))}
        <li className="text-[10px] text-(--text-muted)">Applied via Report assistant</li>
      </ul>
    );

  if (report.status !== "pending") return null;

  if (applying || loading)
    return (
      <div className="mt-2 flex items-center gap-2 rounded-lg border border-(--border-4) bg-(--bg-1) p-2 text-xs text-(--text-muted)">
        <Loader2 size={14} className="animate-spin" />
        {applying ? "Applying…" : "Assistant is reading this…"}
      </div>
    );

  if (assistant?.status !== "ready" && (error || assistant?.status === "failed"))
    return (
      <div className="mt-2 flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
        <span className="min-w-0 flex-1">{error || "The assistant couldn't answer."}</span>
        <button
          type="button"
          onClick={() => ask(assistant?.status === "failed")}
          className="shrink-0 font-medium hover:text-rose-200 transition-colors"
        >
          Try again
        </button>
      </div>
    );

  if (!assistant) return null;
  if (assistant.status === "skipped")
    return assistant.reason === "disabled" ? null : (
      <p className="mt-2 text-[11px] text-(--text-muted)">{SKIPPED[assistant.reason]}</p>
    );

  const { rec, model, otherReportIds } = assistant;
  const verdict = VERDICT[rec.verdict];
  const canApply = rec.verdict !== "unclear" && !!report.reported;
  return (
    <div className="mt-2 rounded-lg border border-(--border-4) bg-(--bg-1) p-2 text-xs">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="flex items-center gap-1 rounded bg-(--accent)/15 px-1.5 py-0.5 text-[10px] font-semibold text-(--accent)">
          <Sparkles size={12} /> Assistant
        </span>
        <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${verdict.className}`}>
          {verdict.label}
        </span>
        <span className="min-w-0 flex-1 text-(--bright-text)">
          {rec.verdict === "unclear" ? rec.summary : describe(rec)}
        </span>
        <span className="text-[10px] uppercase tracking-wide text-(--text-muted)">{rec.confidence}</span>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1 text-[11px] text-(--text-muted) hover:text-(--bright-text) transition-colors"
        >
          Why <ChevronDown size={12} className={open ? "rotate-180" : ""} />
        </button>
        {canApply && (
          <button
            type="button"
            onClick={() => void apply(rec, otherReportIds)}
            className={
              // A low-confidence suggestion shouldn't look like the obvious click.
              rec.confidence === "low"
                ? "h-8 px-3 rounded-lg bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors disabled:opacity-50 disabled:pointer-events-none"
                : "h-8 px-3 rounded-lg bg-(--accent) text-xs font-semibold text-black hover:brightness-110 transition disabled:opacity-50 disabled:pointer-events-none"
            }
          >
            Apply
          </button>
        )}
      </div>
      {(note || error) && (
        <p className={`mt-1.5 text-[11px] ${error ? "text-rose-400" : "text-amber-400"}`}>{error || note}</p>
      )}
      {open && (
        <div className="mt-2 border-t border-(--border-4) pt-2 text-(--text)">
          <p className="text-sm text-(--bright-text)">{rec.summary}</p>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-4 marker:text-(--text-muted)">
            {rec.why.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
          {rec.action.kind !== "none" && (
            <p className="mt-1.5 text-[11px] text-(--text-muted)">Reason shown to them: “{rec.action.reason}”</p>
          )}
          <p className="mt-1.5 flex items-center gap-1.5 text-[10px] text-(--text-muted)">
            <span className="truncate">{model}</span>
            <span>·</span>
            <button
              type="button"
              onClick={() => ask(true)}
              className="shrink-0 hover:text-(--bright-text) transition-colors"
            >
              Ask again
            </button>
          </p>
        </div>
      )}
    </div>
  );
}
