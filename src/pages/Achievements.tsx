import { useCallback, useEffect, useMemo, useState } from "react";
import { Trophy, Check, Lock, Coins, Clock } from "lucide-react";
import { authHeaders } from "../lib/session";

interface Achievement {
  code: string;
  title: string;
  description: string;
  hint: string;
  coinReward: number;
  comingSoon?: boolean;
  unlocked: boolean;
}

interface Wallet {
  coins: number;
  earnedToday: number;
  dailyCap: number;
}

export default function Achievements() {
  const [items, setItems] = useState<Achievement[]>([]);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [achRes, walletRes] = await Promise.all([
        fetch("/api/me/achievements", { headers: authHeaders(true) }),
        fetch("/api/me/wallet", { headers: authHeaders(true) }),
      ]);
      if (!achRes.ok) throw new Error("Failed to load achievements");
      setItems(await achRes.json());
      if (walletRes.ok) setWallet(await walletRes.json());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Actionable things first — the point of this page is telling you what to do
  // next. Unlocked ones stay visible below as a record, and the ones with no
  // trigger wired up sink to the bottom where they can't be mistaken for a goal.
  const ordered = useMemo(() => {
    const rank = (a: Achievement) =>
      a.comingSoon ? 2 : a.unlocked ? 1 : 0;
    return [...items].sort((a, b) => rank(a) - rank(b));
  }, [items]);

  const unlockedCount = items.filter((a) => a.unlocked).length;
  const earnable = items.filter((a) => !a.comingSoon).length;

  const earned = wallet?.earnedToday ?? 0;
  const cap = wallet?.dailyCap ?? 0;
  const pct = cap > 0 ? Math.min(100, Math.round((earned / cap) * 100)) : 0;

  return (
    <div className="h-full overflow-y-auto bg-(--bg) text-(--text)">
      <div className="mx-auto max-w-5xl px-6 pt-8 pb-16">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold text-(--bright-text)">
              Achievements
            </h1>
            <p className="mt-1 text-sm text-(--text-muted)">
              One-off rewards for getting stuck in. Each one pays out once.
            </p>
          </div>
          <div className="flex items-center gap-2 rounded-xl border border-(--border-4) bg-(--bg-1) px-4 py-2">
            <Trophy size={16} className="text-(--accent)" />
            <span className="text-sm font-semibold text-(--bright-text)">
              {unlockedCount} / {earnable}
            </span>
            <span className="text-xs text-(--text-muted)">unlocked</span>
          </div>
        </header>

        {wallet && cap > 0 && (
          <div className="mb-6 rounded-xl border border-(--border-4) bg-(--bg-1) px-4 py-3">
            <div className="mb-2 flex items-center justify-between gap-3">
              <span className="flex items-center gap-2 text-sm font-medium text-(--bright-text)">
                <Coins size={14} className="text-(--accent)" />
                Today&rsquo;s earnings
              </span>
              <span className="text-sm text-(--text-muted)">
                <span className="font-semibold text-(--bright-text)">
                  {earned.toLocaleString()}
                </span>{" "}
                / {cap.toLocaleString()}
              </span>
            </div>
            <div
              className="h-1.5 w-full overflow-hidden rounded-full bg-(--bg-2)"
              role="progressbar"
              aria-valuenow={earned}
              aria-valuemin={0}
              aria-valuemax={cap}
              aria-label="Credits earned today"
            >
              <div
                className="h-full rounded-full bg-(--accent) transition-[width] duration-300"
                style={{ width: `${pct}%` }}
              />
            </div>
            <p className="mt-2 text-xs text-(--text-muted)">
              {earned >= cap
                ? "You've hit today's limit. It resets at midnight UTC."
                : `${(cap - earned).toLocaleString()} left today — resets at midnight UTC.`}
            </p>
          </div>
        )}

        {error && (
          <div className="mb-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}

        {loading && (
          <p className="py-16 text-center text-sm text-(--text-muted)">
            Loading achievements…
          </p>
        )}

        {!loading && (
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {ordered.map((a) => {
              const muted = a.comingSoon;
              return (
                <div
                  key={a.code}
                  className={`flex gap-3 rounded-xl border p-3 ${
                    a.unlocked
                      ? "border-(--accent)/40 bg-(--accent)/5"
                      : "border-(--border-4) bg-(--bg-1)"
                  } ${muted ? "opacity-60" : ""}`}
                >
                  <div
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                      a.unlocked
                        ? "bg-(--accent)/15 text-(--accent)"
                        : "bg-(--bg-2) text-(--text-muted)"
                    }`}
                  >
                    {a.unlocked ? (
                      <Check size={16} />
                    ) : muted ? (
                      <Clock size={16} />
                    ) : (
                      <Lock size={14} />
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <h3 className="truncate text-sm font-semibold text-(--bright-text)">
                        {a.title}
                      </h3>
                      <span
                        className={`shrink-0 text-xs font-medium ${
                          a.unlocked
                            ? "text-(--accent)"
                            : "text-(--text-muted)"
                        }`}
                      >
                        {a.coinReward > 0 ? `+${a.coinReward}` : ""}
                      </span>
                    </div>

                    <p className="mt-0.5 text-xs text-(--text-muted)">
                      {a.unlocked ? a.description : a.hint}
                    </p>

                    {muted && (
                      <span className="mt-2 inline-block rounded-md bg-(--bg-2) px-1.5 py-0.5 text-[10px] font-medium text-(--text-muted)">
                        Not available yet
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
