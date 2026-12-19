import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { motion } from "motion/react";
import { X } from "lucide-react";
import { appRoot } from "../lib/app-root";
import {
  HAS_KINDS,
  emptyFilters,
  parseMessageQuery,
  serializeMessageQuery,
  type HasKind,
} from "../lib/messageQuery";

const LABEL = "mb-1 block text-[10px] uppercase tracking-wide text-(--text-muted)";
const HINT = "mb-1.5 block text-[11px] text-(--text-muted)";
const FIELD =
  "w-full h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-sm text-(--bright-text) placeholder:text-(--text-muted) outline-none transition-colors focus:border-(--accent)";
const HAS_LABELS: Record<HasKind, string> = {
  link: "Link",
  image: "Image",
  gif: "GIF",
  poll: "Poll",
  music: "Music",
};

type DateMode = "any" | "during" | "before" | "after";
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const names = (raw: string) =>
  raw
    .split(/[\s,]+/)
    .map((n) => n.replace(/^@/, ""))
    .filter(Boolean);

// The staff "More filters" form. It edits the search text rather than holding
// its own state: it opens with that text parsed and applies by writing the
// filters back into it, so the box always shows what will be searched.
export default function SearchFiltersModal({
  value,
  channels,
  onApply,
  onClose,
}: {
  value: string;
  channels: string[];
  onApply: (text: string) => void;
  onClose: () => void;
}) {
  const [initial] = useState(() => parseMessageQuery(value));
  const [from, setFrom] = useState(initial.from.map((u) => `@${u}`).join(" "));
  const [mentions, setMentions] = useState(initial.mentions.map((u) => `@${u}`).join(" "));
  const [has, setHas] = useState<HasKind[]>(initial.has);
  const [dateMode, setDateMode] = useState<DateMode>(
    initial.during ? "during" : initial.before ? "before" : initial.after ? "after" : "any",
  );
  const [date, setDate] = useState(() => {
    const d = initial.during ?? initial.before ?? initial.after ?? "";
    return DAY_RE.test(d) ? d : "";
  });
  const [author, setAuthor] = useState(initial.author ?? "");
  const [room, setRoom] = useState(initial.in ?? "");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const apply = () => {
    const f = {
      ...emptyFilters(),
      words: initial.words,
      from: names(from),
      mentions: names(mentions),
      has,
      author: author === "bot" ? ("bot" as const) : author === "user" ? ("user" as const) : undefined,
      in: room || undefined,
    };
    // One date row edits one bound; a second bound typed into the box (a
    // before: with an after:) is kept rather than silently dropped.
    if (dateMode === "during" && date) f.during = date;
    if (dateMode === "before" && date) Object.assign(f, { before: date, after: initial.after });
    if (dateMode === "after" && date) Object.assign(f, { after: date, before: initial.before });
    onApply(serializeMessageQuery(f));
  };

  return createPortal(
    <motion.div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={onClose}
    >
      <motion.div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-full w-full max-w-md flex-col rounded-2xl border border-(--border-4) bg-(--bg-1) shadow-2xl"
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.96 }}
      >
        <div className="flex items-center justify-between border-b border-(--border-4) px-4 py-3">
          <h2 className="text-base font-semibold text-(--bright-text)">Filters</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            title="Close"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors"
          >
            <X size={16} />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          <label className="block">
            <span className={LABEL}>From</span>
            <span className={HINT}>Sent by any of these users</span>
            <input value={from} onChange={(e) => setFrom(e.target.value)} placeholder="ex. @rah" className={FIELD} />
          </label>

          <div>
            <span className={LABEL}>Has</span>
            <span className={HINT}>Includes any of these</span>
            <div className="flex flex-wrap gap-1.5">
              {HAS_KINDS.map((kind) => {
                const on = has.includes(kind);
                return (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={on}
                    onClick={() =>
                      setHas((cur) => (on ? cur.filter((k) => k !== kind) : [...cur, kind]))
                    }
                    className={`h-8 rounded-lg border px-3 text-xs font-medium transition-colors ${
                      on
                        ? "border-(--accent) bg-(--accent)/15 text-(--accent)"
                        : "border-(--border-4) bg-(--bg-2) text-(--text) hover:bg-(--bg-3)"
                    }`}
                  >
                    {HAS_LABELS[kind]}
                  </button>
                );
              })}
            </div>
          </div>

          <label className="block">
            <span className={LABEL}>Mentions</span>
            <span className={HINT}>Mentions any of these users</span>
            <input
              value={mentions}
              onChange={(e) => setMentions(e.target.value)}
              placeholder="ex. @rah"
              className={FIELD}
            />
          </label>

          <div>
            <span className={LABEL}>Date</span>
            <span className={HINT}>When the message was sent</span>
            <div className="flex gap-2">
              <select
                value={dateMode}
                onChange={(e) => setDateMode(e.target.value as DateMode)}
                aria-label="Date filter"
                className={`${FIELD} w-32 shrink-0`}
              >
                <option value="any">Any time</option>
                <option value="during">On</option>
                <option value="before">Before</option>
                <option value="after">After</option>
              </select>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                disabled={dateMode === "any"}
                aria-label="Date"
                className={`${FIELD} disabled:opacity-50 disabled:pointer-events-none`}
              />
            </div>
          </div>

          <label className="block">
            <span className={LABEL}>Author type</span>
            <span className={HINT}>Sent by a member or by Cherribot</span>
            <select value={author} onChange={(e) => setAuthor(e.target.value)} className={FIELD}>
              <option value="">Anyone</option>
              <option value="user">Members</option>
              <option value="bot">Bots</option>
            </select>
          </label>

          <label className="block">
            <span className={LABEL}>In</span>
            <span className={HINT}>Where to look</span>
            <select value={room} onChange={(e) => setRoom(e.target.value)} className={FIELD}>
              <option value="">This channel</option>
              <option value="all">All channels</option>
              {channels.map((c) => (
                <option key={c} value={c}>
                  #{c}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex items-center gap-2 border-t border-(--border-4) px-4 py-3">
          <button
            type="button"
            onClick={() => onApply(serializeMessageQuery({ ...emptyFilters(), words: initial.words }))}
            className="mr-auto text-xs font-medium text-(--accent) hover:underline"
          >
            Clear filters
          </button>
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors disabled:opacity-50 disabled:pointer-events-none"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={apply}
            className="h-9 px-3 rounded-xl bg-(--accent) text-xs font-semibold text-black hover:brightness-110 transition disabled:opacity-50 disabled:pointer-events-none"
          >
            Apply filters
          </button>
        </div>
      </motion.div>
    </motion.div>,
    appRoot(),
  );
}
