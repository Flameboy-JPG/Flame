import { useState } from "react";
import { Plus, X } from "lucide-react";

export interface PollDraft {
  question: string;
  options: string[];
}

// Mirrors the server's limits in server/routes/polls.ts. Kept in sync by hand:
// the client copy exists to give immediate feedback, and the server rejects
// anything that slips past it regardless.
const MAX_QUESTION_LEN = 200;
const MAX_OPTION_LEN = 80;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 10;

/**
 * Builds a poll to attach to the next message. Starts with two blank options
 * because a poll with fewer is not a poll, and the empty rows double as the
 * prompt for what to fill in.
 */
export default function PollComposer({
  onCancel,
  onSubmit,
}: {
  onCancel: () => void;
  onSubmit: (draft: PollDraft) => void;
}) {
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState<string[]>(["", ""]);

  const setOption = (i: number, value: string) =>
    setOptions((prev) => prev.map((o, idx) => (idx === i ? value : o)));

  const addOption = () =>
    setOptions((prev) =>
      prev.length >= MAX_OPTIONS ? prev : [...prev, ""],
    );

  const removeOption = (i: number) =>
    setOptions((prev) =>
      prev.length <= MIN_OPTIONS ? prev : prev.filter((_, idx) => idx !== i),
    );

  const filled = options.map((o) => o.trim()).filter(Boolean);
  const distinct = new Set(filled.map((o) => o.toLowerCase())).size;
  // Duplicates are dropped server-side, so a poll that looks like it has three
  // options would silently post with two. Better to say so before sending.
  const hasDupes = distinct !== filled.length;
  const valid =
    question.trim().length > 0 && filled.length >= MIN_OPTIONS && !hasDupes;

  return (
    <div className="mb-2 rounded-xl border border-(--border-4) bg-(--bg-1) p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-sm font-semibold text-(--bright-text)">
          New poll
        </span>
        <button
          type="button"
          onClick={onCancel}
          aria-label="Cancel poll"
          title="Cancel poll"
          className="rounded-md p-1 text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text)"
        >
          <X size={13} />
        </button>
      </div>

      <input
        value={question}
        onChange={(e) => setQuestion(e.target.value.slice(0, MAX_QUESTION_LEN))}
        placeholder="Ask something…"
        className="mb-2 w-full rounded-lg border border-(--border-4) bg-(--bg-2) px-2.5 py-1.5 text-sm text-(--bright-text) outline-none focus:border-(--accent)/50"
      />

      <div className="flex max-h-[40dvh] flex-col gap-1.5 overflow-y-auto">
        {options.map((opt, i) => (
          <div key={i} className="flex items-center gap-1.5">
            <input
              value={opt}
              onChange={(e) =>
                setOption(i, e.target.value.slice(0, MAX_OPTION_LEN))
              }
              placeholder={`Option ${i + 1}`}
              className="w-full rounded-lg border border-(--border-4) bg-(--bg-2) px-2.5 py-1.5 text-xs text-(--bright-text) outline-none focus:border-(--accent)/50"
            />
            {options.length > MIN_OPTIONS && (
              <button
                type="button"
                onClick={() => removeOption(i)}
                aria-label={`Remove option ${i + 1}`}
                title={`Remove option ${i + 1}`}
                className="shrink-0 rounded-md p-1 text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text)"
              >
                <X size={12} />
              </button>
            )}
          </div>
        ))}
      </div>

      {options.length < MAX_OPTIONS && (
        <button
          type="button"
          onClick={addOption}
          className="mt-1.5 flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text)"
        >
          <Plus size={12} /> Add option
        </button>
      )}

      {hasDupes && (
        <p className="mt-1.5 text-[11px] text-amber-400">
          Two options are the same — duplicates get merged.
        </p>
      )}

      <div className="mt-2 flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg px-2.5 py-1 text-xs text-(--text-muted) hover:text-(--bright-text)"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={!valid}
          onClick={() => onSubmit({ question: question.trim(), options: filled })}
          className="rounded-lg bg-(--accent) px-2.5 py-1 text-xs font-medium text-black disabled:opacity-50 disabled:pointer-events-none"
        >
          Post poll
        </button>
      </div>
    </div>
  );
}
