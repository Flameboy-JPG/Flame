import { Fragment, useEffect, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { describeBanUntil, relTime } from "../lib/duration";
import { getMyPermissions } from "../lib/me";
import { PERMISSIONS, can } from "../lib/permissions";
import { BTN_DANGER, BTN_SECONDARY, CARD, ERROR_BANNER, FIELD_LABEL, btnDense } from "../lib/ui";
import { askBanDevice, askClearWatch, askUndoAutoban, askWatch, errorText, riskFetch } from "./risk/riskActions";
import {
  BAND_TAG,
  STRENGTH,
  TAG_AMBER,
  TAG_EMERALD,
  TAG_MUTED,
  TAG_ROSE,
  actionLabel,
  ageLabel,
  atLeast,
  bandOf,
  deviceClassLabel,
  deviceKindLabel,
  dossierSummary,
  eventLabel,
  eventRefs,
  geoLabel,
  networkTypeLabel,
  privacyTags,
  scoreText,
  type ShapedDossier,
  type ShapedEvent,
} from "./risk/riskLabels";

const SECONDARY = btnDense(BTN_SECONDARY);
const DANGER = btnDense(BTN_DANGER);
const ROW = "rounded-xl border border-(--border-4) bg-(--bg-2) px-3 py-2";
const MUTED = "text-[11px] text-(--text-muted)";
const MONO = "break-all font-mono text-[11px] text-(--text-muted)";

const day = (iso: string) => new Date(iso).toLocaleDateString();
const stamp = (iso: string) => new Date(iso).toLocaleString();

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <span className={FIELD_LABEL}>{title}</span>
      {children}
    </section>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="text-xs text-(--text-muted)">{children}</p>;

// Hides a raw IP behind a click-to-reveal spoiler so opening technical details
// during a screen share or beside someone does not flash addresses immediately.
// The hidden placeholder uses monospace zeros of the same length so there is no
// layout shift on reveal and the raw address stays out of the DOM until clicked.
function IpSpoiler({ value }: { value: string }) {
  const [shown, setShown] = useState(false);
  if (shown) return <span className="rounded bg-(--bg-3)/60 px-1 py-0.5 text-(--text)">{value}</span>;
  return (
    <button
      type="button"
      onClick={() => setShown(true)}
      aria-label="Reveal IP address"
      title="Click to reveal IP"
      className="cursor-pointer select-none rounded bg-(--bg-4) px-1 py-0.5 text-left text-transparent transition-colors hover:bg-(--bg-3)"
    >
      <span aria-hidden="true">{"0".repeat(value.length)}</span>
    </button>
  );
}

// Everything the risk engine knows about one account, cut down by the server
// to what the viewer's tier may see: a mod gets alt detection only (the strong
// links and why they tie to a banned account); the verdict, devices, networks
// and the timeline start at admin.
export default function RiskDossier({
  userId,
  authHeaders,
  onOpenUser,
}: {
  userId: string;
  authHeaders: Record<string, string>;
  onOpenUser: (username: string) => void;
}) {
  const [dossier, setDossier] = useState<ShapedDossier | null>(null);
  const [autoban, setAutoban] = useState<{ eventId: number } | null>(null);
  const [canBan, setCanBan] = useState(false);
  const [canDeny, setCanDeny] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // Bumped after an action so the dossier re-reads the server.
  const [version, setVersion] = useState(0);
  const [older, setOlder] = useState<ShapedEvent[]>([]);
  const [olderDone, setOlderDone] = useState(false);
  // Closed on every open: most staff only need the answer above it.
  const [technical, setTechnical] = useState(false);

  useEffect(() => {
    let stale = false;
    const id = encodeURIComponent(userId);
    riskFetch<ShapedDossier>(`/api/mod/risk/user/${id}`, authHeaders)
      .then((data) => {
        if (stale) return;
        setDossier(data);
        setError("");
      })
      .catch((e) => {
        if (!stale) setError(errorText(e));
      });
    // The dossier has no autoban field; the status answer names the one to undo.
    riskFetch<{ autoban?: { eventId: number } | null }>(`/api/mod/status/${id}`, authHeaders)
      .then((s) => {
        if (!stale) setAutoban(s.autoban ?? null);
      })
      .catch(() => {});
    getMyPermissions()
      .then((p) => {
        if (stale) return;
        setCanBan(!!p && can(p.permissions, PERMISSIONS.BAN_MEMBERS));
        // Same pair the server asks for: a device ban, chosen from risk data.
        setCanDeny(!!p && can(p.permissions, PERMISSIONS.BAN_MEMBERS) && can(p.permissions, PERMISSIONS.VIEW_RISK));
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [userId, authHeaders, version]);

  const run = async (action: () => Promise<boolean>) => {
    setBusy(true);
    try {
      if (await action()) {
        setOlder([]);
        setOlderDone(false);
        setVersion((v) => v + 1);
      }
      setError("");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (!dossier)
    return error ? (
      <div className={ERROR_BANNER}>{error}</div>
    ) : (
      <p className="text-xs text-(--text-muted)">Loading risk dossier…</p>
    );

  const u = dossier.user;
  const band = bandOf(dossier.score, dossier.band);
  const events = dossier.events ? [...dossier.events, ...older] : null;
  const name = u.username;
  const accountMeta = [
    u.trust ? `Trust ${u.trust}` : null,
    dossier.email,
    !u.watched && u.watchedUntil
      ? `Watch ended ${day(u.watchedUntil)}${u.watch?.label ? ` (${u.watch.label})` : ""}`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const loadOlder = async () => {
    const last = events?.[events.length - 1];
    if (!last) return;
    setBusy(true);
    try {
      const page = await riskFetch<ShapedDossier>(
        `/api/mod/risk/user/${encodeURIComponent(userId)}?before=${last.id}`,
        authHeaders,
      );
      // Only what is older than the last row: a server that ignores `before`
      // answers the first page again, which must not show twice.
      const next = (page.events ?? []).filter((e) => e.id < last.id);
      if (next.length) setOlder((prev) => [...prev, ...next]);
      else setOlderDone(true);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const signalTags = dossier.signals.length > 0 && (
    <div className="flex flex-wrap gap-1">
      {dossier.signals.map((s) => (
        <span key={s.code ?? s.label} className={TAG_MUTED} title={s.code}>
          {s.label}
        </span>
      ))}
    </div>
  );

  const actions = canBan && (
    <div className="flex flex-wrap gap-1.5">
      {u.watched ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void run(() => askClearWatch(u.id, name, authHeaders))}
          className={SECONDARY}
        >
          Clear watch
        </button>
      ) : (
        <button
          type="button"
          disabled={busy}
          onClick={() => void run(() => askWatch(u.id, name, authHeaders))}
          className={SECONDARY}
        >
          Watch
        </button>
      )}
      {autoban && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void run(() => askUndoAutoban(autoban.eventId, name, authHeaders))}
          className={SECONDARY}
        >
          Undo automatic ban
        </button>
      )}
    </div>
  );

  const linkList = (
    <ul className="space-y-1.5">
      {dossier.links.map((l) => {
        const strength = STRENGTH[l.strength] ?? { label: l.label, tag: TAG_MUTED };
        const meta = [
          // "Same browser" is often both the tag and the reason; say it once.
          l.why?.filter((w) => w.toLowerCase() !== strength.label.toLowerCase()).join(", "),
          l.lastSeen ? `last seen ${relTime(l.lastSeen)} ago` : null,
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <li key={l.userId} className={ROW}>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => onOpenUser(l.username)}
                className="min-w-0 break-all text-left font-medium text-(--bright-text) hover:underline"
              >
                @{l.username}
              </button>
              <span className={strength.tag} title={l.label}>
                {strength.label}
              </span>
              {l.banned && <span className={TAG_ROSE}>Banned</span>}
              {l.cleared && <span className={TAG_MUTED}>Cleared</span>}
            </div>
            {meta && <p className={`mt-0.5 ${MUTED}`}>{meta}</p>}
          </li>
        );
      })}
    </ul>
  );

  if (dossier.tier === "mod")
    return (
      <div className="space-y-3 text-xs text-(--text)">
        {error && <div className={ERROR_BANNER}>{error}</div>}
        <Section title="Alt detection">
          <div className="space-y-2">
            {signalTags}
            {dossier.links.length === 0 ? <Empty>No linked accounts found.</Empty> : linkList}
            {actions}
          </div>
        </Section>
      </div>
    );

  return (
    <div className="space-y-3 text-xs text-(--text)">
      {error && <div className={ERROR_BANNER}>{error}</div>}

      <div className={`${CARD} space-y-2`}>
        <p className="text-sm font-medium text-(--bright-text)">{dossierSummary(dossier.links)}</p>
        <div className="flex flex-wrap items-center gap-1.5">
          {band && (
            <span className={BAND_TAG[band]} title={dossier.score != null ? `Score ${dossier.score}` : undefined}>
              {scoreText(null, band)}
            </span>
          )}
          {u.banned && <span className={TAG_ROSE}>{describeBanUntil(u.bannedUntil)}</span>}
          {u.watched && (
            <span className={TAG_AMBER}>
              {[u.watchedUntil ? `Watched until ${day(u.watchedUntil)}` : "Watched", u.watch?.label]
                .filter(Boolean)
                .join(" · ")}
            </span>
          )}
          {u.probation && <span className={TAG_AMBER}>Probation</span>}
          <span className={MUTED}>Joined {relTime(u.createdAt)} ago</span>
        </div>
        {signalTags}
        {actions}
      </div>

      {dossier.links.length > 0 && <Section title="Linked accounts">{linkList}</Section>}

      <div className="space-y-3">
        <button
          type="button"
          aria-expanded={technical}
          onClick={() => setTechnical((t) => !t)}
          className={`${ROW} flex w-full items-center gap-1.5 text-left font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors`}
        >
          {technical ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          Technical details
        </button>
        {technical && (
          <>
            {accountMeta && <p className={MUTED}>{accountMeta}</p>}

            {dossier.tier === "owner" && <BrowserCheck userId={userId} authHeaders={authHeaders} onOpenUser={onOpenUser} />}

            {dossier.devices && (
              <Section title={`Devices (${dossier.devices.length})`}>
                {dossier.devices.length === 0 ? (
                  <Empty>No devices on record.</Empty>
                ) : (
                  <ul className="space-y-1.5">
                    {dossier.devices.map((d, i) => {
                      const age = ageLabel(d.ageMs);
                      const seen = d.lastSeen ? `last seen ${relTime(d.lastSeen)} ago` : null;
                      const meta = [d.platform, d.browser, age, seen].filter(Boolean).join(" · ");
                      const key = d.value ?? d.ref;
                      // A fleet or crowded hardware hash is refused by the server:
                      // a ban on it lands on a classroom.
                      const bannable =
                        canDeny &&
                        atLeast(dossier.tier, "admin") &&
                        (d.kind === "did" || d.kind === "hw") &&
                        !!key &&
                        !d.banned &&
                        d.class !== "fleet" &&
                        d.usable !== false;
                      return (
                        <li key={d.value ?? d.ref ?? i} className={ROW}>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-(--bright-text)">{deviceKindLabel(d.kind)}</span>
                            <span
                              className={d.class === "fleet" ? TAG_AMBER : TAG_MUTED}
                              title={
                                d.class === "fleet"
                                  ? "Identical laptops share this, likely a school's. It never links, scores or bans."
                                  : undefined
                              }
                            >
                              {deviceClassLabel(d.class)}
                            </span>
                            {d.banned && <span className={TAG_ROSE}>Banned</span>}
                          </div>
                          {meta && <p className={`mt-0.5 ${MUTED}`}>{meta}</p>}
                          {key && <p className={`mt-0.5 ${MONO}`}>{key}</p>}
                          {bannable && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void run(() => askBanDevice(u.id, d.kind as "did" | "hw", key, authHeaders))}
                              className={`mt-1.5 ${DANGER}`}
                            >
                              Ban device
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Section>
            )}

            <Section title={dossier.networks ? `Networks (${dossier.networks.length})` : "Networks"}>
              {!dossier.networks ? (
                dossier.networkSummary.school || dossier.networkSummary.anonymiser ? (
                  <div className="flex flex-wrap gap-1">
                    {dossier.networkSummary.school && <span className={TAG_MUTED}>School network</span>}
                    {dossier.networkSummary.anonymiser && <span className={TAG_AMBER}>VPN or proxy</span>}
                  </div>
                ) : (
                  <Empty>Nothing unusual about their networks.</Empty>
                )
              ) : dossier.networks.length === 0 ? (
                <Empty>No networks on record.</Empty>
              ) : (
                <ul className="space-y-1.5">
                  {dossier.networks.map((n, i) => {
                    const type = networkTypeLabel(n);
                    const geo = geoLabel(n);
                    const meta = [
                      geo,
                      n.accounts === 1 ? "1 account" : `${n.accounts} accounts`,
                      `last seen ${relTime(n.lastSeen)} ago`,
                    ]
                      .filter(Boolean)
                      .join(" · ");
                    return (
                      <li key={n.ip ?? n.ref ?? i} className={ROW}>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="min-w-0 break-words font-medium text-(--bright-text)">
                            {n.asnName || n.asn || "Unknown provider"}
                          </span>
                          {n.asnName && n.asn && <span className={MUTED}>{n.asn}</span>}
                          {type && <span className={type === "Hosting" ? TAG_AMBER : TAG_MUTED}>{type}</span>}
                          {n.shared && !n.school && <span className={TAG_MUTED}>Shared</span>}
                          {privacyTags(n.privacy).map((t) => (
                            <span key={t} className={TAG_AMBER}>
                              {t}
                            </span>
                          ))}
                        </div>
                        <p className={`mt-0.5 ${MUTED}`}>{meta}</p>
                        {n.ip ? (
                          <p className={`mt-0.5 ${MONO}`}>
                            <IpSpoiler key={`${userId}:${n.ip}`} value={n.ip} />
                          </p>
                        ) : (
                          n.ref && <p className={`mt-0.5 ${MONO}`}>{n.ref}</p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </Section>

            {events && (
              <Section title="Timeline">
                {events.length === 0 ? (
                  <Empty>No risk events yet.</Empty>
                ) : (
                  <>
                    <ul className="space-y-1.5">
                      {events.map((e) => {
                        const refs = eventRefs(e);
                        return (
                          <li key={e.id} className={ROW}>
                            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                              <span className="font-medium text-(--bright-text)">{eventLabel(e.event)}</span>
                              <span className={e.enforced ? "text-(--text)" : "text-(--text-muted)"}>
                                {actionLabel(e.action, e.enforced)}
                              </span>
                              {e.score !== null && <span className={MUTED}>score {e.score}</span>}
                              <span className={`ml-auto shrink-0 ${MUTED}`} title={stamp(e.at)}>
                                {relTime(e.at)} ago
                              </span>
                            </div>
                            {e.signals && e.signals.length > 0 && (
                              <div className="mt-1 flex flex-wrap gap-1">
                                {e.signals.map((s) => (
                                  <span key={s.code ?? s.label} className={TAG_MUTED} title={s.code}>
                                    {s.label}
                                  </span>
                                ))}
                              </div>
                            )}
                            {refs.length > 0 && (
                              <p className={`mt-1 ${MONO}`}>
                                {refs.map((r, i) => (
                                  <Fragment key={i}>
                                    {i > 0 && " · "}
                                    {e.ip && i === 0 ? <IpSpoiler key={`${userId}:${e.id}:${e.ip}`} value={e.ip} /> : r}
                                  </Fragment>
                                ))}
                              </p>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                    <button
                      type="button"
                      disabled={busy || olderDone}
                      onClick={() => void loadOlder()}
                      className={`mt-1.5 ${SECONDARY}`}
                    >
                      {olderDone ? "No older events" : "More"}
                    </button>
                  </>
                )}
              </Section>
            )}
          </>
        )}
      </div>
    </div>
  );
}

interface StoredCheck {
  at: number;
  firstAt: number;
  times: number;
  purpose: string;
  ok: boolean;
  bot: string[];
  devtools: boolean;
  fingerprint: string;
  gpu: string;
  captcha: string | null;
  profile: string;
  network: {
    provider?: string | null;
    type?: string | null;
    school?: boolean;
    hosting?: boolean;
    vpn?: boolean;
    proxy?: boolean;
    tor?: boolean;
    city?: string | null;
    region?: string | null;
    country?: string | null;
  } | null;
  scanned: boolean;
  extensions: { id: string; name: string; kind: "extension" | "filter" | "hidden" }[];
}
interface CheckData {
  on: boolean;
  checks: StoredCheck[];
  sameProfile: { crowded: boolean; users: { id: string; username: string; banned: boolean }[] };
}

const PURPOSE: Record<string, string> = { signup: "Sign-up", login: "Sign-in", sync: "Daily report", daily: "Daily puzzle" };
const EXT_TAG = { extension: TAG_MUTED, filter: TAG_AMBER, hidden: TAG_MUTED } as const;
const EXT_TITLE = {
  extension: undefined,
  filter: "A school filter or classroom tool: installed by the school, the same on every laptop it manages.",
  hidden: "Found by timing, not seen directly: likely, not certain.",
} as const;

// What the browser check stored: one row per browser profile the account was
// seen on, newest first. The server sends it to owners only.
function BrowserCheck({
  userId,
  authHeaders,
  onOpenUser,
}: {
  userId: string;
  authHeaders: Record<string, string>;
  onOpenUser: (username: string) => void;
}) {
  const [data, setData] = useState<CheckData | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let stale = false;
    riskFetch<CheckData>(`/api/mod/risk/user/${encodeURIComponent(userId)}/check`, authHeaders)
      .then((d) => {
        if (!stale) setData(d);
      })
      .catch((e) => {
        if (!stale) setError(errorText(e));
      });
    return () => {
      stale = true;
    };
  }, [userId, authHeaders]);

  if (error) return <div className={ERROR_BANNER}>{error}</div>;
  if (!data) return null;
  const others = data.sameProfile.users;
  return (
    <Section title={`Browser check (${data.checks.length})`}>
      {!data.on ? (
        <Empty>The browser check is off on this server.</Empty>
      ) : data.checks.length === 0 ? (
        <Empty>No check on record yet.</Empty>
      ) : (
        <ul className="space-y-1.5">
          {data.checks.map((c) => (
            <li key={`${c.profile}|${c.firstAt}`} className={ROW}>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium text-(--bright-text)">{PURPOSE[c.purpose] ?? c.purpose}</span>
                <span className={c.ok ? TAG_EMERALD : TAG_ROSE}>{c.ok ? "Passed" : "Failed"}</span>
                {c.captcha && <span className={TAG_MUTED}>Captcha: {c.captcha}</span>}
                {c.devtools && <span className={TAG_AMBER}>Dev tools open</span>}
                {c.bot.map((b) => (
                  <span key={b} className={TAG_ROSE}>
                    {b}
                  </span>
                ))}
              </div>
              <p className={`mt-0.5 ${MUTED}`}>
                {[`last ${stamp(new Date(c.at).toISOString())}`, `first ${day(new Date(c.firstAt).toISOString())}`, `${c.times} ${c.times === 1 ? "report" : "reports"}`, c.gpu]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {c.fingerprint && <p className={`mt-0.5 ${MONO}`}>{c.fingerprint}</p>}
              {c.network && (
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <span className={MUTED}>
                    {[c.network.provider, c.network.type, [c.network.city, c.network.region, c.network.country].filter(Boolean).join(", ")]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {c.network.school && <span className={TAG_EMERALD}>School</span>}
                  {c.network.hosting && <span className={TAG_AMBER}>Hosting</span>}
                  {c.network.vpn && <span className={TAG_AMBER}>VPN</span>}
                  {c.network.proxy && <span className={TAG_AMBER}>Proxy</span>}
                  {c.network.tor && <span className={TAG_ROSE}>Tor</span>}
                </div>
              )}
              {c.extensions.length === 0 ? (
                <p className={`mt-1 ${MUTED}`}>{c.scanned ? "No extensions found." : "Extensions not scanned on this browser."}</p>
              ) : (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {c.extensions.map((x) => (
                    <span key={x.id} className={EXT_TAG[x.kind]} title={EXT_TITLE[x.kind] ?? x.id}>
                      {x.name}
                      {x.kind === "hidden" ? " ?" : ""}
                    </span>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {(others.length > 0 || data.sameProfile.crowded) && (
        <div className={`mt-1.5 ${ROW}`}>
          <p className="font-medium text-(--bright-text)">Same fingerprint and extensions</p>
          {data.sameProfile.crowded ? (
            <p className={`mt-0.5 ${MUTED}`}>Too many accounts share this profile for it to mean one person.</p>
          ) : (
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              {others.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  onClick={() => onOpenUser(o.username)}
                  className="text-xs font-medium text-(--bright-text) hover:underline"
                >
                  @{o.username}
                  {o.banned && <span className={`ml-1 ${TAG_ROSE}`}>Banned</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </Section>
  );
}
