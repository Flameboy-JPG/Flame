import { useState } from "react";
import { Check, Eye, EyeOff } from "lucide-react";
import { ACCENT_TAG, BTN_PRIMARY, CARD, btnCta } from "../../lib/ui";
import type { BoardProps } from "./boards";

type Move = { t: string; seat?: number; word?: string };
type Reveal = { spy: number; winner: "spy" | "others"; accused: number | null; guessed: string | null; votes: (number | null)[] };

const ROW =
  "flex min-h-11 w-full items-center gap-2 rounded-xl border bg-(--bg-2) px-3 text-left text-sm text-(--bright-text) transition-colors hover:bg-(--bg-3) disabled:pointer-events-none disabled:opacity-50";

/** Hidden until tapped, because people play side by side. The hidden card reads the same
 * for the spy and everyone else, so a glance at a neighbour's screen tells nothing. */
function SecretCard({ word, category, spy }: { word: string | null; category: string; spy: boolean }) {
  const [shown, setShown] = useState(false);
  return (
    <button
      type="button"
      onClick={() => setShown((v) => !v)}
      aria-expanded={shown}
      className={`${CARD} flex min-h-44 w-full flex-col items-center justify-center gap-2 text-center transition-colors hover:bg-(--bg-3)`}
    >
      {shown ? (
        <>
          {spy ? (
            <span className="text-2xl font-bold text-(--bright-text)">You are the spy</span>
          ) : (
            <>
              <span className="text-[10px] uppercase tracking-wide text-(--text-muted)">Secret word</span>
              <span className="max-w-full break-words text-3xl font-bold text-(--bright-text)">{word}</span>
            </>
          )}
          <span className="text-xs text-(--text)">Category: {category}</span>
          {spy && <span className="text-xs text-(--text-muted)">Work out the word without giving yourself away.</span>}
          <span className="mt-1 flex items-center gap-1 text-[11px] text-(--text-muted)">
            <EyeOff size={12} aria-hidden="true" />
            Tap to hide
          </span>
        </>
      ) : (
        <>
          <Eye size={24} className="text-(--text-muted)" aria-hidden="true" />
          <span className="text-sm font-semibold text-(--bright-text)">Tap to peek at your card</span>
          <span className="text-[11px] text-(--text-muted)">Keep it hidden from the people next to you</span>
        </>
      )}
    </button>
  );
}

function why(r: Reveal, word: string, name: (seat: number) => string, left: number[], seats: number): string {
  const spy = name(r.spy);
  if (r.winner === "spy") {
    if (r.guessed !== null) return `${spy} was caught, but guessed the word.`;
    if (r.accused !== null) return `${name(r.accused)} was accused, and it wasn't the spy.`;
    if (seats - left.length < 3) return "Too many players left for the others to carry on.";
    return "The vote was tied, so nobody was caught.";
  }
  if (r.guessed !== null) return `${spy} was caught and guessed ${r.guessed}, not ${word}.`;
  if (left.includes(r.spy)) return `${spy} left the game.`;
  return `${spy} was caught and ran out of time to guess.`;
}

export default function WordSpyBoard({ match, view, act }: BoardProps) {
  const phase = view.phase as "talk" | "vote" | "guess" | "over";
  const category = view.category as string;
  const word = view.word as string | null;
  const youSpy = view.youSpy as boolean;
  const gone = view.gone as number[];
  const readyCount = view.ready as number;
  const youReady = view.youReady as boolean;
  const voted = view.voted as number;
  const myVote = view.myVote as number | null;
  const reveal = view.reveal as Reveal | null;
  const legal = view.legal as Move[];

  const live = match.status === "active";
  const seated = match.you !== null;
  const players = match.seats.length - gone.length;
  const name = (seat: number) => match.seats[seat]?.name ?? "";
  const canReady = legal.some((m) => m.t === "ready");
  const voteSeats = new Set(legal.filter((m) => m.t === "vote").map((m) => m.seat));
  const guesses = legal.filter((m) => m.t === "guess");

  let headline = "This game was called off";
  if (live && phase === "talk") headline = seated ? (youReady ? "You're ready. Waiting for the others" : "Give hints without saying the word") : "The players are talking";
  else if (live && phase === "vote")
    headline = !seated ? "The players are voting" : myVote === null ? "Vote for who you think the spy is" : `You voted for ${name(myVote)}. You can change it`;
  else if (live && phase === "guess")
    headline = youSpy ? "You were caught. Pick the secret word" : "The spy was caught and gets one guess at the word";

  return (
    <div className="flex w-full max-w-md flex-col gap-3">
      {/* The room's result card already says who won. */}
      {!reveal && (
        <p className="text-center text-sm font-semibold text-(--bright-text)" aria-live="polite">
          {headline}
        </p>
      )}

      {reveal && (
        <div className={`${CARD} flex flex-col gap-3`}>
          <p className="text-center text-sm text-(--text)">{why(reveal, word ?? "", name, gone, match.seats.length)}</p>
          <dl className="grid grid-cols-2 gap-2 text-center">
            <div className="min-w-0 rounded-lg bg-(--bg-3) p-2">
              <dt className="text-[10px] uppercase tracking-wide text-(--text-muted)">The spy</dt>
              <dd className="truncate text-sm font-semibold text-(--bright-text)">{name(reveal.spy)}</dd>
            </div>
            <div className="min-w-0 rounded-lg bg-(--bg-3) p-2">
              <dt className="text-[10px] uppercase tracking-wide text-(--text-muted)">The word</dt>
              <dd className="truncate text-sm font-semibold text-(--bright-text)">{word}</dd>
              <dd className="truncate text-[11px] text-(--text-muted)">{category}</dd>
            </div>
          </dl>
          <ul className="flex flex-col gap-1" aria-label="Votes">
            {match.seats.map((s) => {
              const v = reveal.votes[s.seat];
              return (
                <li key={s.seat} className="flex items-center gap-2 text-xs">
                  <span className="min-w-0 truncate text-(--bright-text)">{s.name}</span>
                  {s.seat === reveal.spy && <span className={`${ACCENT_TAG} shrink-0`}>Spy</span>}
                  <span className="ml-auto shrink-0 text-(--text-muted)">
                    {gone.includes(s.seat) ? "left" : v === null ? "didn't vote" : `voted for ${name(v)}`}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {!reveal && live && (
        <>
          {seated ? (
            <SecretCard word={word} category={category} spy={youSpy} />
          ) : (
            <div className={`${CARD} text-center`}>
              <p className="text-[10px] uppercase tracking-wide text-(--text-muted)">Category</p>
              <p className="text-base font-semibold text-(--bright-text)">{category}</p>
            </div>
          )}

          {phase === "talk" && (
            <>
              <p className="text-center text-xs text-(--text-muted)">Talk it over out loud, or in the thread.</p>
              {seated && (
                <button
                  type="button"
                  disabled={!canReady}
                  onClick={() => act({ t: "ready" })}
                  className={`${btnCta(BTN_PRIMARY)} flex w-full items-center justify-center gap-1.5`}
                >
                  {youReady ? (
                    <>
                      <Check size={16} aria-hidden="true" />
                      Ready
                    </>
                  ) : (
                    "Ready to vote"
                  )}
                </button>
              )}
              <p className="text-center text-[11px] text-(--text-muted)">
                {readyCount} of {players} ready. Voting starts when more than half are.
              </p>
            </>
          )}

          {phase === "vote" && (
            <>
              {seated && (
                <ul className="flex flex-col gap-1.5" aria-label="Players to vote for">
                  {match.seats
                    .filter((s) => s.seat !== match.you)
                    .map((s) => (
                      <li key={s.seat}>
                        <button
                          type="button"
                          disabled={!voteSeats.has(s.seat)}
                          onClick={() => act({ t: "vote", seat: s.seat })}
                          aria-label={`Vote for ${s.name}`}
                          aria-pressed={myVote === s.seat}
                          className={`${ROW} ${myVote === s.seat ? "border-(--accent)" : "border-(--border-4)"}`}
                        >
                          <span className="min-w-0 flex-1 truncate">{s.name}</span>
                          {gone.includes(s.seat) && <span className="shrink-0 text-[11px] text-(--text-muted)">left</span>}
                          {myVote === s.seat && <Check size={16} className="shrink-0 text-(--accent)" aria-hidden="true" />}
                        </button>
                      </li>
                    ))}
                </ul>
              )}
              <p className="text-center text-[11px] text-(--text-muted)">
                {voted} of {players} have voted. Nobody sees who anyone voted for.
              </p>
            </>
          )}

          {phase === "guess" && guesses.length > 0 && (
            <div className="grid grid-cols-2 gap-2" role="group" aria-label="Guess the word">
              {guesses.map((m) => (
                <button
                  key={m.word}
                  type="button"
                  onClick={() => act(m)}
                  aria-label={`Guess ${m.word}`}
                  className={`${ROW} justify-center border-(--border-4) text-center`}
                >
                  <span className="min-w-0 break-words">{m.word}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
