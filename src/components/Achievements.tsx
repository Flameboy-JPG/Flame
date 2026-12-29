import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { appRoot } from "../lib/app-root";
import { X } from "lucide-react";
import {
  ACHIEVEMENTS,
  SPECIAL_ACHIEVEMENTS,
  badgeUrl,
  closePopup,
  fetchAchievementsFor,
  nextPopup,
  remoteUnlockedFor,
  unlockedIdsFor,
  type AchievementDef,
} from "../lib/achievements";

function Bubble({ def, unlocked }: { def: AchievementDef; unlocked: boolean }) {
  return (
    <div
      className="flex w-full items-center gap-3 rounded-xl border border-(--border-4) bg-(--bg-1) px-3 py-2.5"
    >
      {unlocked ? (
        <img src={badgeUrl(def.id)} alt="" className="h-12 w-12 shrink-0 rounded-full" />
      ) : (
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-black text-xl font-bold text-white">
          ?
        </span>
      )}
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-(--bright-text)">{def.title}</span>
        <span className="block text-xs text-(--text-muted)">
          {def.description.replace(/^You /, "").replace(/^./, (c) => c.toUpperCase())}
        </span>
      </span>
    </div>
  );
}

export function AchievementsSection({ username }: { username: string }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const on = () => setTick((t) => t + 1);
    window.addEventListener("flame:achievements", on);
    window.addEventListener("flame:achievement-popup", on);
    window.addEventListener("storage", on);
    void fetchAchievementsFor(username);
    return () => {
      window.removeEventListener("flame:achievements", on);
      window.removeEventListener("flame:achievement-popup", on);
      window.removeEventListener("storage", on);
    };
  }, [username]);
  const unlocked = unlockedIdsFor(username);
  for (const id of remoteUnlockedFor(username) ?? []) unlocked.add(id);
  const count = ACHIEVEMENTS.filter((a) => unlocked.has(a.id)).length;
  const lower = username.toLowerCase();
  const special =
    lower === "flameboy"
      ? SPECIAL_ACHIEVEMENTS.filter((a) => a.id === "special-owner")
      : lower === "phantom"
        ? SPECIAL_ACHIEVEMENTS.filter((a) => a.id === "special-co-owner")
        : [];
  return (
    <>
      <section className="mt-10">
        <div className="mb-3 flex items-center justify-between px-0.5">
          <h2 className="text-sm font-semibold text-(--bright-text)">Achievements</h2>
          <span className="text-sm font-semibold text-(--bright-text)">{count}/50</span>
        </div>
        <div className="flex flex-col gap-2">
          {[...ACHIEVEMENTS]
            .sort((a, b) => Number(unlocked.has(b.id)) - Number(unlocked.has(a.id)))
            .map((def) => (
            <Bubble key={def.id} def={def} unlocked={unlocked.has(def.id)} />
          ))}
        </div>
      </section>
      {special.length > 0 && (
        <section className="mt-10">
          <div className="mb-3 px-0.5">
            <h2 className="text-sm font-semibold text-(--bright-text)">
              Special Achievements
            </h2>
          </div>
          <div className="flex flex-col gap-2">
            {special.map((def) => (
              <Bubble key={def.id} def={def} unlocked />
            ))}
          </div>
        </section>
      )}
    </>
  );
}

export function AchievementPopup() {
  const [current, setCurrent] = useState<AchievementDef | null>(null);
  useEffect(() => {
    const check = () => setCurrent((c) => c ?? nextPopup());
    check();
    window.addEventListener("flame:achievement-popup", check);
    return () => window.removeEventListener("flame:achievement-popup", check);
  }, []);
  if (!current) return null;
  const close = () => {
    setCurrent(null);
    closePopup();
  };
  // Portaled to the app root with inline centering: a transformed or
  // blurred shell ancestor re-anchors fixed positioning, which left the
  // popup off-center.
  return createPortal(
    <div
      className="fixed inset-0 flex items-center justify-center bg-black/60 p-4"
      style={{ position: "fixed", inset: 0, zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center" }}
      onClick={close}
    >
      <div
        className="relative w-full max-w-xs rounded-2xl border border-(--border-4) bg-(--bg-1) p-6 text-center"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          aria-label="Close"
          title="Close"
          onClick={close}
          className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-lg text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors"
        >
          <X size={16} />
        </button>
        <p className="text-lg font-bold text-(--bright-text)">Congratulations!</p>
        <img
          src={badgeUrl(current.id)}
          alt={current.title}
          className="mx-auto my-4 h-28 w-28 rounded-full"
          style={{ animation: "flame-badge-spin 2s ease-out" }}
        />
        <style>{"@keyframes flame-badge-spin{from{transform:rotateY(0)}to{transform:rotateY(720deg)}}"}</style>
        <p className="text-base font-semibold text-(--bright-text)">{current.title}</p>
        <p className="mt-1 text-sm text-(--text-muted)">{current.description}</p>
      </div>
    </div>,
    appRoot(),
  );
}
