import { useEffect, useRef, useState } from "react";
import { Music, Gamepad2, Film, Tv, Circle } from "lucide-react";
import { fetchActivities, useActivity, type ActivityKind } from "../lib/activity";
import ListenAlong from "./ListenAlong";
import { safeArtworkUrl } from "../lib/artwork";
import { useVisiblePoll } from "../hooks/useVisiblePoll";

const KIND_ICON: Record<ActivityKind, typeof Music> = {
  music: Music,
  game: Gamepad2,
  movie: Film,
  youtube: Tv,
  page: Circle,
};

const KIND_LABEL: Record<ActivityKind, string> = {
  music: "Listening to",
  game: "Playing",
  movie: "Watching",
  youtube: "Watching",
  page: "Active in",
};

export function KindIcon({ kind }: { kind: ActivityKind }) {
  const Icon = KIND_ICON[kind] ?? Circle;
  return <Icon size={12} className="shrink-0 text-(--accent)" />;
}

function formatElapsed(sinceMs: number, now: number): string {
  const s = Math.max(0, Math.floor((now - sinceMs) / 1000));
  const m = Math.floor(s / 60);
  const sec = s % 60;
  if (m >= 60) {
    const h = Math.floor(m / 60);
    const rem = m % 60;
    return `${h}h ${rem}m`;
  }
  return `${m}:${sec.toString().padStart(2, "0")}`;
}

export function ActivityInline({
  userId,
  sessionToken,
  listenAlong,
  listenClassName,
}: {
  userId: string;
  sessionToken?: string | null;
  /** On roomier surfaces (member cards, the chat profile card), render music
   * as a small player you can click to hear the same song. Left off in dense
   * lists, where the extra height would wreck the row. */
  listenAlong?: boolean;
  listenClassName?: string;
}) {
  const activity = useActivity(userId);
  useEffect(() => {
    if (!sessionToken) return;
    void fetchActivities(sessionToken, [userId]);
  }, [sessionToken, userId]);
  if (!activity) return null;
  if (listenAlong && activity.kind === "music" && activity.track) {
    return <ListenAlong track={activity.track} className={listenClassName} />;
  }
  const Icon = KIND_ICON[activity.kind];
  const summary = activity.subtitle
    ? `${activity.title} — ${activity.subtitle}`
    : activity.title;
  return (
    // min-w-0 on the text is what actually makes truncate work: flex items
    // default to min-width:auto and refuse to shrink below their content, so
    // long titles pushed straight out of the card instead of ellipsising.
    // `truncate` on the flex container itself does nothing.
    <span className="flex min-w-0 max-w-full items-center gap-1 text-[11px] text-(--text-muted)">
      <Icon size={10} className="shrink-0 text-(--accent)" />
      <span className="min-w-0 truncate">{summary}</span>
    </span>
  );
}

interface Props {
  userId: string;
  sessionToken?: string | null;
  compact?: boolean;
}

export default function ActivityBadge({ userId, sessionToken, compact }: Props) {
  const activity = useActivity(userId);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!sessionToken) return;
    void fetchActivities(sessionToken, [userId]);
  }, [sessionToken, userId]);

  // A hidden shell tab keeps its React root running, so a bare setInterval
  // here would re-render the clock every second from the background.
  const rootRef = useRef<HTMLDivElement>(null);
  useVisiblePoll(() => setNow(Date.now()), activity ? 1000 : null, rootRef);

  if (!activity) return null;
  const Icon = KIND_ICON[activity.kind];
  const label = KIND_LABEL[activity.kind];

  return (
    <div
      ref={rootRef}
      className={`flex items-center gap-3 rounded-xl border border-(--border-4) bg-(--bg-1) ${
        compact ? "p-2" : "p-3"
      }`}
    >
      {safeArtworkUrl(activity.artwork) ? (
        <img
          src={safeArtworkUrl(activity.artwork)}
          alt=""
          className={`shrink-0 rounded-lg object-cover ${compact ? "w-9 h-9" : "w-12 h-12"}`}
        />
      ) : (
        <div
          className={`shrink-0 rounded-lg bg-(--bg-2) flex items-center justify-center ${
            compact ? "w-9 h-9" : "w-12 h-12"
          }`}
        >
          <Icon size={compact ? 16 : 20} className="text-(--text-muted)" />
        </div>
      )}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-(--text-muted)">
          <Icon size={10} />
          <span>{label}</span>
        </div>
        <div className="text-sm font-medium text-(--bright-text) truncate">
          {activity.title}
        </div>
        {activity.subtitle ? (
          <div className="text-xs text-(--text-muted) truncate">{activity.subtitle}</div>
        ) : null}
        <div className="text-[10px] font-mono text-(--text-muted) mt-0.5">
          {formatElapsed(activity.since, now)} elapsed
        </div>
      </div>
    </div>
  );
}
