import { useEffect, useState } from "react";
import ElasticSlider from "../ElasticSlider";
import { CARD, ERROR_BANNER } from "../../lib/ui";

type Access = "off" | "staff" | "everyone";

const OPTIONS = [
  { id: "off", label: "Off" },
  { id: "staff", label: "Staff only" },
  { id: "everyone", label: "Everyone" },
] as const;

const DM_HINTS: Record<Access, string> = {
  off: "Nobody can send or read direct messages. Staff review tools still work.",
  staff: "Only staff can use direct messages, and only with other staff.",
  everyone: "Direct messages follow the usual trust rules for each account.",
};

const PLAY_HINTS: Record<Access, string> = {
  off: "Playables is closed. Games already running stop answering.",
  staff: "Only signed-in staff can see and play Playables.",
  everyone: "Anyone can play, including guests with a code.",
};

/** Owner-only: a site-wide switch for who may use something. */
function AccessCard({
  authHeaders,
  title,
  endpoint,
  hints,
}: {
  authHeaders: Record<string, string>;
  title: string;
  endpoint: string;
  hints: Record<Access, string>;
}) {
  const [access, setAccess] = useState<Access | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    fetch(endpoint, { headers: authHeaders })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Failed to load ${title} access.`);
        if (live) setAccess(data.access as Access);
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : `Failed to load ${title} access.`));
    return () => {
      live = false;
    };
  }, [authHeaders, endpoint, title]);

  const change = async (next: Access) => {
    if (saving || next === access) return;
    const previous = access;
    setAccess(next);
    setSaving(true);
    setError("");
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ access: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Failed to change ${title} access.`);
      setAccess(data.access as Access);
    } catch (e) {
      setAccess(previous);
      setError(e instanceof Error ? e.message : `Failed to change ${title} access.`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={`${CARD} m-3 space-y-2`}>
      <div className="text-sm font-semibold text-(--bright-text)">{title}</div>
      <ElasticSlider
        label={`${title} access`}
        options={OPTIONS}
        value={access}
        onChange={(id) => void change(id)}
        locked={saving}
      />
      {access && <p className="text-[11px] text-(--text-muted)">{hints[access]}</p>}
      {error && <div className={ERROR_BANNER}>{error}</div>}
    </div>
  );
}

export default function DmAccessCard({ authHeaders }: { authHeaders: Record<string, string> }) {
  return <AccessCard authHeaders={authHeaders} title="Direct messages" endpoint="/api/mod/dm-access" hints={DM_HINTS} />;
}

export function PlayAccessCard({ authHeaders }: { authHeaders: Record<string, string> }) {
  return <AccessCard authHeaders={authHeaders} title="Playables" endpoint="/api/mod/play-access" hints={PLAY_HINTS} />;
}
