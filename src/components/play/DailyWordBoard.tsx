import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Delete, Share2 } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { deepActiveElement } from "../../lib/app-root";
import { BTN_SECONDARY, btnDense } from "../../lib/ui";
import type { BoardProps } from "./boards";

const LEN = 5;
const ROWS = 6;
const KEY_ROWS = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];
/** A held Enter, or a double tap, would send the same word twice. */
const SEND_GAP_MS = 600;

type Row = { word: string; feedback: number[] };

// Indexed by the engine's feedback: 0 not in the word, 1 in it elsewhere, 2 right place.
const TILE = ["bg-(--bg-4) text-(--text-muted)", "bg-amber-500 text-black", "bg-emerald-500 text-black"];
const SQUARE = ["⬛", "🟨", "🟩"];
const MEANING = ["not in the word", "in the word, wrong place", "right place"];
const KEY_IDLE = "border border-(--border-4) bg-(--bg-2) text-(--bright-text) hover:bg-(--bg-3)";
const KEY_BASE = "flex h-12 min-w-0 touch-manipulation select-none items-center justify-center rounded-lg font-semibold uppercase transition-colors";

export default function DailyWordBoard({ match, view, act }: BoardProps) {
  const still = useReducedMotion();
  const rows = view.guesses as Row[];
  const answer = view.answer as string | null;
  const day = view.day as string;
  const count = rows.length;
  const live = match.status === "active" && view.legal.length > 0;
  const over = match.status !== "active";
  const won = count > 0 && rows[count - 1].feedback.every((f) => f === 2);

  // Rows that were already there when the board opened don't flip again.
  const [seen] = useState(count);
  const [draft, setDraft] = useState({ rows: 0, text: "" });
  const [short, setShort] = useState(false);
  const [copied, setCopied] = useState<"ok" | "fail" | null>(null);
  const lastSend = useRef(0);
  // A draft belongs to the row it was typed on, so an accepted guess clears it by itself.
  const typed = live && draft.rows === count ? draft.text : "";

  const press = useCallback(
    (key: string) => {
      if (key === "Enter") {
        if (typed.length < LEN) {
          setShort(true);
          return;
        }
        const now = Date.now();
        if (now - lastSend.current < SEND_GAP_MS) return;
        lastSend.current = now;
        act({ guess: typed });
        return;
      }
      setShort(false);
      if (key === "Backspace") setDraft({ rows: count, text: typed.slice(0, -1) });
      else if (typed.length < LEN) setDraft({ rows: count, text: typed + key });
    },
    [act, count, typed],
  );

  useEffect(() => {
    if (!live) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const focus = deepActiveElement();
      if (focus instanceof HTMLElement && (focus.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(focus.tagName))) return;
      const key = e.key === "Enter" || e.key === "Backspace" ? e.key : /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : "";
      if (!key) return;
      // Stops Enter from also pressing whichever on-screen key was tapped last.
      e.preventDefault();
      press(key);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [live, press]);

  const known = new Map<string, number>();
  for (const row of rows)
    for (let c = 0; c < LEN; c++) {
      const letter = row.word[c];
      if (letter) known.set(letter, Math.max(known.get(letter) ?? 0, row.feedback[c]));
    }

  const share = async () => {
    const lines = rows.map((r) => r.feedback.map((f) => SQUARE[f]).join("")).join("\n");
    try {
      await navigator.clipboard.writeText(`Daily Word ${day} ${won ? count : "X"}/${ROWS}\n${lines}`);
      setCopied("ok");
    } catch {
      setCopied("fail");
    }
    setTimeout(() => setCopied(null), 1500);
  };

  const status = over
    ? won
      ? `Solved in ${count} ${count === 1 ? "guess" : "guesses"}`
      : answer
        ? `The word was ${answer.toUpperCase()}`
        : "That run didn't get the word"
    : !live
      ? `${match.seats[0]?.name ?? "They"} is on guess ${count + 1} of ${ROWS}`
      : short
        ? "Not enough letters"
        : `Guess ${count + 1} of ${ROWS}`;

  const keyButton = (k: string) => (
    <button
      key={k}
      type="button"
      onClick={() => press(k)}
      aria-label={`Letter ${k.toUpperCase()}`}
      className={`${KEY_BASE} flex-1 text-sm ${known.has(k) ? TILE[known.get(k)!] : KEY_IDLE}`}
    >
      {k}
    </button>
  );

  return (
    <div className="flex w-full max-w-md flex-col items-center gap-3">
      <p className="min-h-5 text-center text-sm text-(--text)" aria-live="polite">
        {status}
      </p>

      <div className="grid w-full max-w-[16rem] grid-cols-5 gap-1 sm:max-w-xs" aria-label="Guesses">
        {Array.from({ length: ROWS * LEN }, (_, i) => {
          const r = Math.floor(i / LEN);
          const c = i % LEN;
          const tile = "flex aspect-square items-center justify-center rounded-lg text-xl font-bold uppercase";
          if (r < count) {
            const f = rows[r].feedback[c];
            const letter = rows[r].word[c];
            return (
              <motion.span
                key={i}
                role="img"
                aria-label={letter ? `${letter.toUpperCase()}, ${MEANING[f]}` : MEANING[f]}
                initial={r >= seen && !still ? { rotateX: 90 } : false}
                animate={{ rotateX: 0 }}
                transition={{ duration: 0.25, delay: c * 0.1 }}
                className={`${tile} ${TILE[f]}`}
              >
                {letter}
              </motion.span>
            );
          }
          if (r === count && live)
            return (
              <span key={i} aria-hidden="true" className={`${tile} border-2 ${typed[c] ? "border-(--border-2)" : "border-(--border-4)"} bg-(--bg-2) text-(--bright-text)`}>
                {typed[c]}
              </span>
            );
          return <span key={i} aria-hidden="true" className={`${tile} border-2 border-(--border-4) bg-(--bg-2)`} />;
        })}
      </div>

      {live && (
        <div className="flex w-full max-w-md flex-col gap-1.5">
          {KEY_ROWS.map((letters, i) => (
            <div key={letters} className={`flex gap-1 ${i === 1 ? "px-[5%]" : ""}`}>
              {i === 2 && (
                <button type="button" onClick={() => press("Enter")} aria-label="Submit guess" title="Submit guess" className={`${KEY_BASE} flex-[1.5] text-xs ${KEY_IDLE}`}>
                  Enter
                </button>
              )}
              {[...letters].map(keyButton)}
              {i === 2 && (
                <button type="button" onClick={() => press("Backspace")} aria-label="Delete letter" title="Delete letter" className={`${KEY_BASE} flex-[1.5] ${KEY_IDLE}`}>
                  <Delete size={16} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {over && match.you === 0 && count > 0 && (
        <button type="button" onClick={() => void share()} className={`${btnDense(BTN_SECONDARY)} flex items-center gap-1.5`}>
          {copied === "ok" ? <Check size={14} /> : <Share2 size={14} />}
          {copied === "ok" ? "Copied" : copied === "fail" ? "Couldn't copy" : "Share"}
        </button>
      )}
    </div>
  );
}
