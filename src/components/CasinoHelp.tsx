import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { X } from "lucide-react";
import { appRoot } from "../lib/app-root";
import { casinoNet, type CasinoStats } from "../lib/casinoStats";
import { BTN_ICON, CARD, MODAL_BACKDROP, MODAL_PANEL } from "../lib/ui";

interface HelpRow {
  /** What lands in the composer when the row is picked. */
  cmd: string;
  usage: string;
  example: string;
  desc: string;
}

// Mirrors COMMANDS and the limits in server/lib/casino.ts. The server is the
// authority: a rule that drifts here only misleads, it never lets a bet through.
const CASINO_HELP: Array<{ title: string; rows: HelpRow[] }> = [
  {
    title: "Solo games",
    rows: [
      { cmd: "bj", usage: "/bj <bet>", example: "/bj 100", desc: "Blackjack. Hit, stand or double on your first two cards." },
      { cmd: "mines", usage: "/mines <bet> [mines]", example: "/mines 50 5", desc: "Uncover tiles on a 5×5 grid and cash out before you hit a mine. 1–24 mines, 3 if left out." },
      { cmd: "crash", usage: "/crash <bet> [auto]", example: "/crash 100 2x", desc: "Everyone shares one round. Cash out before it crashes, or set an automatic cash-out (1.01–1000)." },
      { cmd: "dice", usage: "/dice <bet> <over|under> <n>", example: "/dice 100 under 50", desc: "Roll 0–100 and land over or under your number. Win chance has to be 1–90%." },
      { cmd: "limbo", usage: "/limbo <bet> <target>", example: "/limbo 100 3", desc: "Pick a multiplier from 1.01 to 1000. Higher pays more and hits less often." },
      { cmd: "plinko", usage: "/plinko <bet> [low|med|high]", example: "/plinko 100 high", desc: "Drop a ball down 12 rows. Higher risk means bigger edges and a smaller middle." },
      { cmd: "roulette", usage: "/roulette <bet> <pick>", example: "/roulette 100 red", desc: "Bet on 0–36, red, black, odd, even, low, high, 1-12, 13-24, 25-36 or col1–col3." },
      { cmd: "hilo", usage: "/hilo <bet>", example: "/hilo 100", desc: "Call the next card higher or lower (the same rank wins either way), skip a card, or cash out after any right call." },
      { cmd: "keno", usage: "/keno <bet> [numbers]", example: "/keno 100 3,7,12,25", desc: "Pick up to 10 numbers from 1–40 and 10 are drawn. More hits pay more. Leave the numbers out for 5 quick picks." },
    ],
  },
  {
    title: "Play someone",
    rows: [
      { cmd: "c4", usage: "/c4 [@user] <bet>", example: "/c4 @friend 200", desc: "Connect 4." },
      { cmd: "ttt", usage: "/ttt [@user] <bet>", example: "/ttt 100", desc: "Tic-tac-toe." },
      { cmd: "rps", usage: "/rps [@user] <bet>", example: "/rps @friend 50", desc: "Rock paper scissors, first to two rounds." },
      { cmd: "duel", usage: "/duel [@user] <bet>", example: "/duel 500", desc: "A coin flip, winner takes the pot." },
      { cmd: "ms", usage: "/ms [@user] <bet>", example: "/ms @friend 200", desc: "Minesweeper race: you both get the same 9×9 board with 10 mines. First to clear it wins, a mine loses. Use Flag mode (or right-click) to flag." },
    ],
  },
  {
    title: "Other",
    rows: [
      { cmd: "bal", usage: "/bal", example: "/bal", desc: "Show how many coins you have." },
      { cmd: "stats", usage: "/stats [@user]", example: "/stats @friend", desc: "Games played, wins, net coins and biggest win." },
      { cmd: "casino", usage: "/casino", example: "/casino", desc: "Open this list." },
    ],
  },
];

export default function CasinoHelp({
  open,
  onClose,
  onPick,
  meId,
  authHeaders,
}: {
  open: boolean;
  onClose: () => void;
  /** A row was picked: put `/<cmd> ` in the composer. */
  onPick: (cmd: string) => void;
  meId?: string | null;
  authHeaders?: Record<string, string>;
}) {
  const [stats, setStats] = useState<CasinoStats | null>(null);
  // Fetched each time the list opens, so it shows the games played since last time.
  useEffect(() => {
    if (!open || !meId) return;
    let live = true;
    fetch(`/api/casino/stats/${encodeURIComponent(meId)}`, { headers: authHeaders })
      .then((r) => (r.ok ? r.json() : null))
      .then((s: CasinoStats | null) => {
        if (live && typeof s?.games === "number") setStats(s);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [open, meId, authHeaders]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          className={MODAL_BACKDROP}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        >
          <motion.div
            role="dialog"
            aria-label="Casino commands"
            onClick={(e) => e.stopPropagation()}
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.96 }}
            className={`${MODAL_PANEL.replace("max-w-md", "max-w-lg")} flex max-h-[85vh] flex-col overflow-hidden`}
          >
            <div className="flex items-center gap-2 border-b border-(--border-4) px-4 py-3">
              <h2 className="flex-1 text-base font-semibold text-(--bright-text)">Casino commands</h2>
              <button type="button" onClick={onClose} aria-label="Close" title="Close" className={BTN_ICON}>
                <X size={16} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3">
              {stats && stats.games > 0 && (
                <section className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {(
                    [
                      ["Games", stats.games.toLocaleString("en-US"), ""],
                      ["Wins", stats.wins.toLocaleString("en-US"), ""],
                      ["Net", casinoNet(stats.net), stats.net > 0 ? "text-emerald-400" : stats.net < 0 ? "text-rose-400" : ""],
                      ["Biggest win", casinoNet(stats.biggestWin), ""],
                    ] as const
                  ).map(([label, value, tone]) => (
                    <div key={label} className={CARD}>
                      <p className="text-[10px] uppercase tracking-wide text-(--text-muted)">{label}</p>
                      <p className={`text-sm font-semibold tabular-nums ${tone || "text-(--bright-text)"}`}>{value}</p>
                    </div>
                  ))}
                </section>
              )}
              {CASINO_HELP.map((group) => (
                <section key={group.title} className="mb-3 last:mb-0">
                  <h3 className="mb-1 px-2 text-[10px] uppercase tracking-wide text-(--text-muted)">
                    {group.title}
                  </h3>
                  {group.rows.map((r) => (
                    <button
                      key={r.cmd}
                      type="button"
                      onClick={() => onPick(r.cmd)}
                      className="flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-(--bg-3) transition-colors"
                    >
                      <span className="flex w-full flex-wrap items-baseline gap-x-2">
                        <code className="text-xs font-semibold text-(--bright-text)">{r.usage}</code>
                        <span className="text-[11px] text-(--text-muted)">e.g. {r.example}</span>
                      </span>
                      <span className="text-xs text-(--text)">{r.desc}</span>
                    </button>
                  ))}
                </section>
              ))}
            </div>
            <p className="border-t border-(--border-4) px-4 py-3 text-[11px] text-(--text-muted)">
              Bets are 10 to 5,000 coins, and one game pays at most 50,000. Leave out @user to let anyone accept.
              Every game keeps 10% of what is bet over time.
            </p>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    appRoot(),
  );
}
