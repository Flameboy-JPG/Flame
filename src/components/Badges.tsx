import {
  type LucideIcon,
  Sparkles,
  Star,
  Crown,
  Trophy,
  Award,
  Gem,
  Rocket,
  Zap,
  Flame,
  Heart,
  ShieldCheck,
  Wrench,
  Code2,
  TestTube,
  Bug,
  Ghost,
  PartyPopper,
  BadgeCheck,
} from "lucide-react";
import { NAME } from "../lib/brand";

export type CustomBadgeRef = {
  custom: true;
  id: number;
  title: string;
  icon: string | null;
  color: string | null;
};
export type BadgeEntry = string | CustomBadgeRef;

export function readableTextColor(hex: string): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return "#000";
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.6 ? "#000" : "#fff";
}

// Curated so the badge-creation picker stays small — keep in sync with
// ALLOWED_BADGE_ICONS in server/routes/customBadges.ts.
export const BADGE_ICON_OPTIONS: Record<string, LucideIcon> = {
  Sparkles,
  Star,
  Crown,
  Trophy,
  Award,
  Gem,
  Rocket,
  Zap,
  Flame,
  Heart,
  ShieldCheck,
  Wrench,
  Code2,
  TestTube,
  Bug,
  Ghost,
  PartyPopper,
  BadgeCheck,
};

const ROLE_BADGES: Record<string, { label: string; colorClass: string }> = {
  OWNER: { label: "Owner", colorClass: "bg-red-500 text-white" },
  "CO-OWNER": { label: "Co-Owner", colorClass: "bg-orange-500 text-white" },
  // Synthesized by the server for MANAGE_ROLES holders, never stored.
  MANAGER: { label: "Manager", colorClass: "bg-orange-500 text-white" },
  PREMIUM: { label: "Premium", colorClass: "bg-fuchsia-500 text-white" },
  PLUS: { label: "Plus", colorClass: "bg-fuchsia-500 text-white" },
  "FLAME+": { label: `${NAME}+`, colorClass: "bg-fuchsia-500 text-white" },
  MODERATOR: { label: "Moderator", colorClass: "bg-blue-500 text-white" },
  ADMIN: { label: "Admin", colorClass: "bg-yellow-400 text-black" },
  DEVELOPER: { label: "Developer", colorClass: "bg-violet-500 text-white" },
  DEV: { label: "Dev", colorClass: "bg-violet-500 text-white" },
  STAFF: { label: "Staff", colorClass: "bg-cyan-500 text-black" },
  SUPPORT: { label: "Support", colorClass: "bg-cyan-500 text-black" },
  VERIFIED: { label: "Verified", colorClass: "bg-sky-500 text-white" },
  BETA: { label: "Beta", colorClass: "bg-emerald-500 text-white" },
  VIP: { label: "VIP", colorClass: "bg-amber-400 text-black" },
  BANNED: { label: "Banned", colorClass: "bg-rose-600 text-white" },
  // Flamebot only — marks a message as machine-sent, not a person talking.
  BOT: { label: "Bot", colorClass: "bg-indigo-500 text-white" },
};

const CUSTOM_BADGE_CLASS = "bg-(--bg-3) text-(--bright-text) border border-(--border-4)";

interface BadgesProps {
  roles?: BadgeEntry[];
  showLabel?: boolean;
  /** Role chips only: no custom tags, granted directly or through a role. */
  rolesOnly?: boolean;
  className?: string;
}

const isTrusted = (r: BadgeEntry) => typeof r === "string" && r.toUpperCase() === "TRUSTED";

/**
 * The checkmark a trusted member wears. TRUSTED arrives in the badge list
 * (synthesized by server/lib/trust.ts, never stored) but is not drawn with
 * the chips: a name row puts name tags and role chips in its own order, and
 * the mark belongs to the name, so each row places this right after it.
 */
export function TrustedMark({
  roles,
  size = 16,
  className = "",
}: {
  roles?: BadgeEntry[] | null;
  size?: number;
  className?: string;
}) {
  if (!roles?.some(isTrusted)) return null;
  return (
    <BadgeCheck
      size={size}
      role="img"
      aria-label="Trusted member"
      // Filled, with the tick cut out in black as for any text on --accent:
      // an outline read as a stray icon beside the solid chips. The tick is
      // the icon's second path; the title below is why it is not :last-child.
      className={`shrink-0 fill-(--accent) stroke-(--accent) [&>path:last-of-type]:stroke-black ${className}`}
    >
      <title>Trusted member</title>
    </BadgeCheck>
  );
}

export default function Badges({ roles = [], rolesOnly = false, className = "" }: BadgesProps) {
  // TRUSTED is TrustedMark's. Dropped here, before the empty check, so a row
  // whose only badge it is does not keep an empty box and its gap.
  const normalized = roles.filter((r) =>
    typeof r === "string" ? r.trim() && !isTrusted(r) : !rolesOnly,
  );

  if (normalized.length === 0) return null;

  return (
    <div className={`flex flex-wrap items-center gap-1 ${className}`}>
      {normalized.map((entry, i) => {
        if (typeof entry !== "string") {
          const Icon = entry.icon ? BADGE_ICON_OPTIONS[entry.icon] : undefined;
          return (
            <span
              key={`custom-${entry.id}-${i}`}
              className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold tracking-[0.06em] ${
                entry.color ? "" : CUSTOM_BADGE_CLASS
              }`}
              style={
                entry.color
                  ? { background: entry.color, color: readableTextColor(entry.color) }
                  : undefined
              }
            >
              {Icon && <Icon size={11} className="shrink-0" />}
              {entry.title}
            </span>
          );
        }
        const key = entry.toUpperCase();
        const badge = ROLE_BADGES[key];
        const label = badge?.label ?? entry;
        const colorClass = badge?.colorClass ?? "bg-(--bg-3) text-(--text)";

        return (
          <span
            key={entry}
            className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.06em] ${colorClass}`}
          >
            {label}
          </span>
        );
      })}
    </div>
  );
}
