import { useEffect, useState } from "react";
import { Swords } from "lucide-react";
import type { PlayStat } from "../../lib/play";
import { playGame } from "../../lib/playGames";

/** A person's Playables record on their profile. Draws nothing until they have one. */
export default function PlayStats({ username }: { username: string }) {
  const [games, setGames] = useState<PlayStat[]>([]);

  useEffect(() => {
    let live = true;
    void fetch(`/api/play/stats/${encodeURIComponent(username)}`)
      .then((res) => (res.ok ? res.json() : { games: [] }))
      .then((data: { games?: PlayStat[] }) => live && setGames(data.games ?? []))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [username]);

  if (!games.length) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-(--text-muted)">
      <Swords size={11} className="text-(--accent)" aria-label="Playables record" />
      {games.map((g) => (
        <span key={g.game}>
          <span className="text-(--text)">{playGame(g.game)?.title ?? g.game}</span>
          {g.rated && ` ${g.rating}`} · {g.wins}-{g.losses}
          {g.draws > 0 && `-${g.draws}`}
        </span>
      ))}
    </div>
  );
}
