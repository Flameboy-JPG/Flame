import { lazy, Suspense, useEffect, useState } from "react";
import { Fingerprint, Radar } from "lucide-react";
import { mediaUrl } from "../lib/assetUrl";
import { relTime } from "../lib/duration";
import { getModAccess } from "../lib/me";
import { personLabel } from "../lib/reports";

// Only staff with a risk tier open it, so it stays out of every host's chunk.
const RiskDossier = lazy(() => import("./RiskDossier"));

interface Alt {
  id: string;
  username: string;
  display: string;
  pfp: string;
  createdAt: string;
  banned: boolean;
  timedOut: boolean;
  sharedDevices: number;
  crowdedDevices: number;
  lastSeen: string;
}

// Accounts that logged in from a device this one used. Loaded on demand: it
// is a lookup staff make on purpose, not something every profile open should
// pay for.
export default function AltAccounts({
  userId,
  authHeaders,
  onOpenUser,
  buttonClassName,
}: {
  userId: string;
  authHeaders: Record<string, string>;
  onOpenUser: (username: string) => void;
  /** The host's own button style, so this sits flush with the buttons beside it. */
  buttonClassName: string;
}) {
  const [result, setResult] = useState<{ devices: number; accounts: Alt[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // Staff with a risk tier get the dossier in place of the device lookup.
  const [risk, setRisk] = useState(false);
  // The server shapes a mod's dossier down to alt detection; the button says so.
  const [altOnly, setAltOnly] = useState(false);
  const [dossier, setDossier] = useState(false);

  useEffect(() => {
    let stale = false;
    getModAccess()
      .then((access) => {
        if (stale) return;
        setRisk(!!access?.risk);
        setAltOnly(access?.riskTier === "mod");
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, []);

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/mod/alts/${encodeURIComponent(userId)}`, {
        headers: authHeaders,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't check devices");
      setResult(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't check devices");
    } finally {
      setLoading(false);
    }
  };

  if (risk)
    return dossier ? (
      <Suspense fallback={<p className="text-xs text-(--text-muted)">Loading risk dossier…</p>}>
        <RiskDossier userId={userId} authHeaders={authHeaders} onOpenUser={onOpenUser} />
      </Suspense>
    ) : (
      <button type="button" onClick={() => setDossier(true)} className={buttonClassName}>
        <Radar size={12} className="shrink-0" /> {altOnly ? "Alt detection" : "Risk dossier"}
      </button>
    );

  if (!result)
    return (
      <div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className={buttonClassName}
        >
          <Fingerprint size={12} className="shrink-0" /> {loading ? "Checking…" : "Accounts on this device"}
        </button>
        {error && <p className="mt-1 text-[11px] text-rose-400">{error}</p>}
      </div>
    );

  if (result.devices === 0)
    return <p className="text-xs text-(--text-muted)">No device on record for this account.</p>;
  if (result.accounts.length === 0)
    return (
      <p className="text-xs text-(--text-muted)">
        No other accounts on {result.devices === 1 ? "its device" : `its ${result.devices} devices`}.
      </p>
    );

  return (
    <ul className="space-y-1">
      {result.accounts.map((a) => {
        const crowdedOnly = a.crowdedDevices === a.sharedDevices;
        return (
          <li key={a.id}>
            <button
              type="button"
              onClick={() => onOpenUser(a.username)}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-(--text) hover:bg-(--bg-3) hover:text-(--bright-text)"
            >
              <img
                src={mediaUrl(a.pfp)}
                loading="lazy"
                decoding="async"
                alt=""
                className="h-6 w-6 shrink-0 rounded-full object-cover"
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{personLabel(a)}</span>
                <span className="block truncate text-[11px] text-(--text-muted)">
                  {a.sharedDevices === 1 ? "1 shared device" : `${a.sharedDevices} shared devices`}
                  {" · "}last seen {relTime(a.lastSeen)} ago
                </span>
                {crowdedOnly && (
                  <span className="block text-[11px] text-amber-400">
                    That device is on many accounts, likely identical school laptops. A hint only.
                  </span>
                )}
              </span>
              {a.banned && (
                <span className="shrink-0 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-rose-400">
                  Banned
                </span>
              )}
              {!a.banned && a.timedOut && (
                <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-400">
                  Timed out
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
